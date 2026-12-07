import { z } from "zod";
import type { AsideConfig } from "../config.js";
import {
  isPiiCategory,
  tableKey,
  type SchemaIR,
  type TableDef,
} from "../ir/types.js";
import { LlmCache, cachePathForOutput, makeCacheKey } from "./cache.js";
import type { Logger } from "../util/logger.js";
import { silentLogger } from "../util/logger.js";
import { stableStringify, truncate } from "../util/strings.js";
import { assertRealPathInside } from "../util/paths.js";
import { resolveLlmProvider, type LlmProviderId, type ResolvedLlmProvider } from "./providers.js";

export interface LlmClientOptions {
  config: AsideConfig;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

export interface LlmClient {
  provider: LlmProviderId;
  model: string;
  generate(system: string, prompt: string): Promise<string>;
}

export interface LlmEnrichmentOptions extends LlmClientOptions {
  rootDir: string;
  noLlm?: boolean;
  logger?: Logger;
  commitMessages?: Map<string, string>;
}

export interface LlmEnrichmentStats {
  enabled: boolean;
  provider?: string;
  model?: string;
  calls: number;
  cacheHits: number;
  tablesEnriched: number;
  skippedReason?: string;
}

const llmResultSchema = z.object({
  tableDescription: z.string().optional(),
  columns: z
    .record(
      z.string(),
      z
        .object({
          description: z.string().optional(),
          pii: z
            .object({
              category: z.string(),
              confidence: z.enum(["high", "medium"]).optional(),
            })
            .nullable()
            .optional(),
        })
        .nullable(),
    )
    .optional(),
});

type LlmResult = z.infer<typeof llmResultSchema>;

const SYSTEM_PROMPT = `You are Aside, a concise database documentation assistant.
Return ONLY strict JSON. Do not wrap it in markdown. Never invent tables or columns.
Descriptions must be one sentence, concrete, and at most 140 characters.
Only suggest PII when the column data itself identifies or relates to a person.
Never suggest PII for primary keys, foreign keys, timestamps, counters, booleans, configuration, or status fields.
PII categories: email, phone, name, address, dob, gov_id, financial, ip_or_device, credential, health, other_pii.`;

export async function createLlmClient(options: LlmClientOptions): Promise<LlmClient | undefined> {
  if (!options.config.llm.enabled) return undefined;
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const resolved = resolveLlmProvider(
    options.config.llm.provider,
    options.config.llm.model,
    env,
  );
  if (!resolved) return undefined;

  return {
    provider: resolved.definition.id,
    model: resolved.model,
    async generate(system: string, prompt: string): Promise<string> {
      return callProvider(resolved, system, prompt, fetchImpl);
    },
  };
}

export async function enrichWithLlm(
  ir: SchemaIR,
  options: LlmEnrichmentOptions,
): Promise<LlmEnrichmentStats> {
  const logger = options.logger ?? silentLogger;
  const stats: LlmEnrichmentStats = {
    enabled: false,
    calls: 0,
    cacheHits: 0,
    tablesEnriched: 0,
  };

  if (options.noLlm) {
    stats.skippedReason = "disabled with --no-llm";
    return stats;
  }

  const client = await createLlmClient(options);
  if (!client) {
    stats.skippedReason = options.config.llm.enabled
      ? options.config.llm.provider === "auto"
        ? "no usable LLM provider configured (check API keys or ASIDE_LLM_PROVIDER)"
        : `provider "${options.config.llm.provider}" is not configured (check its API key, base URL, or model)`
      : "disabled in aside.config.json";
    logger.debug(`LLM enrichment skipped: ${stats.skippedReason}.`);
    return stats;
  }

  stats.enabled = true;
  stats.provider = client.provider;
  stats.model = client.model;

  const cache = await LlmCache.load(
    cachePathForOutput(options.rootDir, options.config.output.json),
    logger,
  );

  for (const table of ir.tables) {
    const work = tableWork(table);
    if (!work.needsWork) continue;

    const key = makeCacheKey(tableKey(table), canonicalSpec(table, ir), table.codeReferences);
    const cached = cache.get(key);
    if (cached) {
      stats.cacheHits += 1;
      applyResult(table, cached);
      stats.tablesEnriched += 1;
      continue;
    }

    try {
      const prompt = buildPrompt(table, ir, work, options.commitMessages);
      const raw = await client.generate(SYSTEM_PROMPT, prompt);
      const parsed = parseLlmJson(raw);
      if (!parsed) {
        logger.warn(`LLM returned invalid JSON for ${tableKey(table)}; keeping deterministic metadata.`);
        continue;
      }
      cache.set(key, tableKey(table), parsed);
      stats.calls += 1;
      applyResult(table, parsed);
      stats.tablesEnriched += 1;
    } catch (error) {
      logger.warn(
        `LLM enrichment failed for ${tableKey(table)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  await assertRealPathInside(options.rootDir, cache.path);
  await cache.save();
  logger.debug(
    `LLM: ${stats.calls} call(s), ${stats.cacheHits} cache hit(s), ${stats.tablesEnriched} table(s) enriched.`,
  );
  return stats;
}

function tableWork(table: TableDef): {
  needsWork: boolean;
  tableDescription: boolean;
  columns: string[];
} {
  const columns = table.columns
    .filter((column) => !column.description || !column.pii)
    .map((column) => column.name);
  return {
    needsWork: !table.description || columns.length > 0,
    tableDescription: !table.description,
    columns,
  };
}

function canonicalSpec(table: TableDef, ir: SchemaIR): string {
  const usedEnums = new Set(table.columns.map((column) => column.enumName).filter(Boolean));
  return stableStringify({
    name: table.name,
    schema: table.schema,
    columns: table.columns.map((column) => ({
      name: column.name,
      type: column.type,
      nullable: column.nullable,
      isPrimaryKey: column.isPrimaryKey,
      isUnique: column.isUnique,
      defaultValue: column.defaultValue,
      enumName: column.enumName,
      piiCategory: column.pii?.category,
    })),
    foreignKeys: table.foreignKeys,
    enums: ir.enums
      .filter((value) => usedEnums.has(value.name))
      .map((value) => ({ name: value.name, values: value.values })),
  });
}

function buildPrompt(
  table: TableDef,
  ir: SchemaIR,
  work: { tableDescription: boolean; columns: string[] },
  commitMessages?: Map<string, string>,
): string {
  const usedEnums = new Set(table.columns.map((column) => column.enumName).filter(Boolean));
  const input = {
    table: {
      name: table.name,
      schema: table.schema,
      description: table.description,
      columns: table.columns.map((column) => ({
        name: column.name,
        type: column.type,
        nullable: column.nullable,
        primaryKey: column.isPrimaryKey,
        unique: column.isUnique,
        default: column.defaultValue,
        enum: column.enumName,
        pii: column.pii?.category,
        description: column.description,
      })),
      foreignKeys: table.foreignKeys,
      enums: ir.enums
        .filter((value) => usedEnums.has(value.name))
        .map((value) => ({ name: value.name, values: value.values })),
      recentCommit: commitMessages?.get(tableKey(table)),
      codeSnippets: table.codeReferences.slice(0, 3).map((reference) => ({
        file: reference.file,
        line: reference.line,
        snippet: reference.snippet,
      })),
    },
    needs: {
      tableDescription: work.tableDescription,
      columns: work.columns,
    },
  };

  return [
    "Document this table using the provided schema and code context.",
    "Return JSON in exactly this shape:",
    '{"tableDescription":"...","columns":{"column_name":{"description":"...","pii":{"category":"email","confidence":"medium"}}}}',
    'Omit "tableDescription" if needs.tableDescription is false. Only include columns listed in needs.columns.',
    'For a column with no PII evidence, set "pii" to null. Descriptions are at most 140 characters.',
    "",
    JSON.stringify(input),
  ].join("\n");
}

function parseLlmJson(raw: string): LlmResult | undefined {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return undefined;

  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
    const result = llmResultSchema.safeParse(parsed);
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

function applyResult(table: TableDef, result: LlmResult): void {
  if (!table.description && result.tableDescription?.trim()) {
    table.description = truncate(result.tableDescription.trim(), 140);
  }

  for (const [name, update] of Object.entries(result.columns ?? {})) {
    if (!update) continue;
    const column = table.columns.find((candidate) => candidate.name === name);
    if (!column) continue;

    if (!column.description && update.description?.trim()) {
      column.description = truncate(update.description.trim(), 140);
    }

    if (!column.pii && update.pii?.category && isPiiCategory(update.pii.category)) {
      if (column.isPrimaryKey) continue;
      if (/(^|_)(id|uuid|created_at|updated_at|deleted_at)$/i.test(column.name)) continue;
      column.pii = {
        category: update.pii.category,
        confidence: "medium",
        source: "llm",
        classified: false,
      };
    }
  }
}

async function callProvider(
  resolved: ResolvedLlmProvider,
  system: string,
  prompt: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  const { definition, key, baseUrl, model } = resolved;
  const signal = AbortSignal.timeout(120_000);

  if (definition.api === "anthropic") {
    const response = await fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal,
      headers: {
        "x-api-key": key ?? "",
        ...definition.headers,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        max_tokens: 2048,
        temperature: 0,
        system,
        messages: [{ role: "user", content: prompt }],
      }),
    });
    const body = await readJsonResponse(response, definition.label);
    return body.content?.map((part: { text?: string }) => part.text ?? "").join("") ?? "";
  }

  if (definition.api === "gemini") {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key ?? "")}`;
    const response = await fetchImpl(url, {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
          maxOutputTokens: 2048,
        },
      }),
    });
    const body = await readJsonResponse(response, definition.label);
    return (
      body.candidates?.[0]?.content?.parts
        ?.map((part: { text?: string }) => part.text ?? "")
        .join("") ?? ""
    );
  }

  if (!baseUrl) {
    throw new Error(`${definition.label} requires a base URL.`);
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...definition.headers,
  };
  if (key) headers.Authorization = `Bearer ${key}`;

  const requestBody: Record<string, unknown> = {
    model,
    temperature: 0,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: system },
      { role: "user", content: prompt },
    ],
  };

  let response = await fetchImpl(`${baseUrl}/chat/completions`, {
    method: "POST",
    signal,
    headers,
    body: JSON.stringify(requestBody),
  });

  // A few local/OpenAI-compatible servers reject response_format. Retry the
  // same prompt without it; the system prompt already requires JSON.
  if (response.status === 400) {
    delete requestBody.response_format;
    response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      signal,
      headers,
      body: JSON.stringify(requestBody),
    });
  }

  const body = await readJsonResponse(response, definition.label);
  return body.choices?.[0]?.message?.content ?? "";
}

async function readJsonResponse(response: Response, provider: string): Promise<any> {
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${provider} returned HTTP ${response.status}: ${truncate(text, 300)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${provider} returned a non-JSON response.`);
  }
}
