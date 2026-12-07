import { resolve } from "node:path";
import { z } from "zod";
import { PII_CATEGORIES, type PiiCategory, type SchemaSourceType } from "./ir/types.js";
import { LLM_PROVIDER_IDS, type LlmProviderId } from "./llm/providers.js";
import { pathExists, readJsonFile, writeFileAtomic } from "./util/fs.js";
import { assertRealFileInside, resolveInside } from "./util/paths.js";
import type { Logger } from "./util/logger.js";
import { silentLogger } from "./util/logger.js";

export const CONFIG_SCHEMA_URL =
  "https://raw.githubusercontent.com/ramarit/aside/main/schema/config.v1.json";

export type LlmProvider = "auto" | LlmProviderId;

const LLM_PROVIDER_VALUES = ["auto", ...LLM_PROVIDER_IDS] as const;

export interface TableOverride {
  owner?: string;
  description?: string;
}

export interface PiiOverride {
  category: PiiCategory;
  classified?: boolean;
}

export interface ColumnOverride {
  description?: string;
  pii?: PiiOverride;
}

export interface AsideConfig {
  source: "auto" | SchemaSourceType;
  paths: {
    prisma: string;
    drizzle: string;
    migrations: string;
    sanity: string;
    contentful: string;
    dbt: string;
  };
  output: {
    markdown: string;
    json: string;
  };
  llm: {
    enabled: boolean;
    provider: LlmProvider;
    model: string;
  };
  overrides: {
    tables: Record<string, TableOverride>;
    columns: Record<string, ColumnOverride>;
  };
}

const tableOverrideSchema = z.object({
  owner: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
});

const piiOverrideSchema = z.object({
  category: z.enum(PII_CATEGORIES),
  classified: z.boolean().optional(),
});

const columnOverrideSchema = z.object({
  description: z.string().min(1).optional(),
  pii: piiOverrideSchema.optional(),
});

const rawConfigSchema = z.object({
  $schema: z.string().optional(),
  source: z.enum(["auto", "prisma", "drizzle", "sql-migrations", "sanity", "contentful", "dbt", "snowflake"]).optional(),
  paths: z
    .object({
      prisma: z.string().min(1).optional(),
      drizzle: z.string().min(1).optional(),
      migrations: z.string().min(1).optional(),
      sanity: z.string().min(1).optional(),
      contentful: z.string().min(1).optional(),
      dbt: z.string().min(1).optional(),
    })
    .optional(),
  output: z
    .object({
      markdown: z.string().min(1).optional(),
      json: z.string().min(1).optional(),
    })
    .optional(),
  llm: z
    .object({
      enabled: z.boolean().optional(),
      provider: z.enum(LLM_PROVIDER_VALUES).optional(),
      model: z.string().min(1).optional(),
    })
    .optional(),
  overrides: z
    .object({
      tables: z.record(z.string(), tableOverrideSchema).optional(),
      columns: z.record(z.string(), columnOverrideSchema).optional(),
    })
    .optional(),
});

export interface LoadedConfig {
  rootDir: string;
  config: AsideConfig;
  configPath?: string;
  exists: boolean;
}

export function defaultConfig(): AsideConfig {
  return {
    source: "auto",
    paths: {
      prisma: "prisma/schema.prisma",
      drizzle: "src/db/schema.ts",
      migrations: "supabase/migrations",
      sanity: "sanity/schemaTypes",
      contentful: "contentful/schema.json",
      dbt: "dbt_project.yml",
    },
    output: {
      markdown: "SCHEMA.md",
      json: ".aside/schema.json",
    },
    llm: {
      enabled: true,
      provider: "auto",
      model: "auto",
    },
    overrides: {
      tables: {},
      columns: {},
    },
  };
}

export function normalizeConfig(raw: z.infer<typeof rawConfigSchema>): AsideConfig {
  const defaults = defaultConfig();
  return {
    source: raw.source ?? defaults.source,
    paths: {
      prisma: raw.paths?.prisma ?? defaults.paths.prisma,
      drizzle: raw.paths?.drizzle ?? defaults.paths.drizzle,
      migrations: raw.paths?.migrations ?? defaults.paths.migrations,
      sanity: raw.paths?.sanity ?? defaults.paths.sanity,
      contentful: raw.paths?.contentful ?? defaults.paths.contentful,
      dbt: raw.paths?.dbt ?? defaults.paths.dbt,
    },
    output: {
      markdown: raw.output?.markdown ?? defaults.output.markdown,
      json: raw.output?.json ?? defaults.output.json,
    },
    llm: {
      enabled: raw.llm?.enabled ?? defaults.llm.enabled,
      provider: raw.llm?.provider ?? defaults.llm.provider,
      model: raw.llm?.model ?? defaults.llm.model,
    },
    overrides: {
      tables: raw.overrides?.tables ?? {},
      columns: raw.overrides?.columns ?? {},
    },
  };
}

export interface LoadConfigOptions {
  rootDir?: string;
  configPath?: string;
  /** Set when the user explicitly passed --config; a missing file is then an error. */
  required?: boolean;
  logger?: Logger;
}

export async function loadConfig(options: LoadConfigOptions = {}): Promise<LoadedConfig> {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const logger = options.logger ?? silentLogger;
  const configPath = resolveInside(rootDir, options.configPath ?? "aside.config.json", "Config path");
  const exists = await pathExists(configPath);

  if (!exists) {
    if (options.required) throw new Error(`Config file not found: ${configPath}`);
    logger.debug(`No aside.config.json found at ${configPath}; using defaults.`);
    return { rootDir, config: defaultConfig(), exists: false };
  }

  await assertRealFileInside(rootDir, configPath);
  const raw = await readJsonFile<unknown>(configPath);
  const parsed = rawConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid Aside config at ${configPath}: ${details}`);
  }

  return {
    rootDir,
    config: normalizeConfig(parsed.data),
    configPath,
    exists: true,
  };
}

export async function saveConfig(
  config: AsideConfig,
  configPath: string,
): Promise<void> {
  const output = {
    $schema: CONFIG_SCHEMA_URL,
    source: config.source,
    paths: config.paths,
    output: config.output,
    llm: config.llm,
    overrides: config.overrides,
  };
  await writeFileAtomic(configPath, `${JSON.stringify(output, null, 2)}\n`);
}

export function configToRaw(config: AsideConfig): z.infer<typeof rawConfigSchema> {
  return {
    $schema: CONFIG_SCHEMA_URL,
    source: config.source,
    paths: { ...config.paths },
    output: { ...config.output },
    llm: { ...config.llm },
    overrides: {
      tables: { ...config.overrides.tables },
      columns: { ...config.overrides.columns },
    },
  };
}
