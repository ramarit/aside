import { type AsideConfig, type LoadedConfig, loadConfig } from "./config.js";
import { classifyIrPii, propagateLineagePii } from "./enrich/pii.js";
import { enrichCodeReferences } from "./enrich/code-refs.js";
import { enrichGitOwnership, type GitEnrichment } from "./enrich/git-owner.js";
import { applyOverrides, type OverrideStats } from "./enrich/overrides.js";
import { enrichWithLlm, type LlmEnrichmentStats } from "./llm/client.js";
import { parseSchema } from "./parsers/index.js";
import { renderSchemaMarkdown } from "./render/schema-md.js";
import { syncDbtDescriptions, type DbtDescriptionSyncResult } from "./dbt/schema-sync.js";
import type { SchemaIR } from "./ir/types.js";
import { getHeadSha } from "./util/git.js";
import { pathExists, readJsonFile, writeFileAtomic } from "./util/fs.js";
import { assertRealFileInside, assertRealPathInside, resolveInside } from "./util/paths.js";
import type { Logger } from "./util/logger.js";
import { silentLogger } from "./util/logger.js";
import { stableStringify } from "./util/strings.js";

export interface SyncOptions {
  rootDir?: string;
  configPath?: string;
  noLlm?: boolean;
  contentfulLive?: boolean;
  writeDbtDescriptions?: boolean;
  logger?: Logger;
  env?: NodeJS.ProcessEnv;
  /** When false, compute outputs without writing them. */
  write?: boolean;
}

export interface SyncResult {
  rootDir: string;
  loadedConfig: LoadedConfig;
  config: AsideConfig;
  ir: SchemaIR;
  markdown: string;
  json: string;
  codeReferenceStats: { scannedFiles: number; references: number };
  gitStats: GitEnrichment;
  llmStats: LlmEnrichmentStats;
  overrideStats: OverrideStats;
  dbtDescriptions?: DbtDescriptionSyncResult;
  piiDetected: number;
  piiPropagated: number;
  outputs: {
    markdownPath: string;
    jsonPath: string;
    written: boolean;
  };
}

export async function syncRepository(options: SyncOptions = {}): Promise<SyncResult> {
  const logger = options.logger ?? silentLogger;
  const loadedConfig = await loadConfig({
    rootDir: options.rootDir,
    configPath: options.configPath,
    required: Boolean(options.configPath),
    logger,
  });
  const { rootDir, config } = loadedConfig;
  const markdownPath = resolveInside(rootDir, config.output.markdown, "output.markdown");
  const jsonPath = resolveInside(rootDir, config.output.json, "output.json");

  const commitSha = await getHeadSha(rootDir);
  const ir = await parseSchema({
    rootDir,
    config,
    logger,
    commitSha,
    contentfulLive: options.contentfulLive,
    env: options.env,
  });

  const codeReferenceStats = await enrichCodeReferences(ir, { rootDir, config, logger });
  const gitStats = await enrichGitOwnership(ir, { rootDir, logger });
  const piiDetected = classifyIrPii(ir);
  const piiPropagated = propagateLineagePii(ir);
  const llmStats = await enrichWithLlm(ir, {
    rootDir,
    config,
    noLlm: options.noLlm,
    logger,
    env: options.env,
    commitMessages: gitStats.commitMessages,
  });
  const overrideStats = applyOverrides(ir, config, logger);
  const dbtDescriptions: DbtDescriptionSyncResult | undefined = options.writeDbtDescriptions
    ? await syncDbtDescriptions(ir, { rootDir, logger })
    : undefined;

  const markdown = renderSchemaMarkdown(ir);

  let json = "";
  if (options.write !== false) {
    await assertRealFileInside(rootDir, jsonPath);
    const existing = await readJsonFile<SchemaIR>(jsonPath);
    preserveMetadataIfUnchanged(ir, existing);
    json = `${stableStringify(ir, 2)}\n`;
    await assertRealPathInside(rootDir, jsonPath);
    await assertRealPathInside(rootDir, markdownPath);
    await writeFileAtomic(jsonPath, json);
    await writeFileAtomic(markdownPath, markdown);
  } else {
    json = `${stableStringify(ir, 2)}\n`;
  }

  if (llmStats.skippedReason) logger.debug(`LLM enrichment skipped: ${llmStats.skippedReason}.`);

  return {
    rootDir,
    loadedConfig,
    config,
    ir,
    markdown,
    json,
    codeReferenceStats,
    gitStats,
    llmStats,
    overrideStats,
    dbtDescriptions,
    piiDetected,
    piiPropagated,
    outputs: {
      markdownPath,
      jsonPath,
      written: options.write !== false,
    },
  };
}

function preserveMetadataIfUnchanged(ir: SchemaIR, existing: SchemaIR | undefined): void {
  if (!existing || existing.version !== ir.version) return;
  const same =
    stableStringify(existing.sources) === stableStringify(ir.sources) &&
    stableStringify(existing.tables) === stableStringify(ir.tables) &&
    stableStringify(existing.enums) === stableStringify(ir.enums);
  if (!same) return;

  // Avoid metadata-only churn when a sync finds no schema changes.
  ir.generatedAt = existing.generatedAt;
  ir.commitSha = existing.commitSha;
}

export async function configExists(rootDir: string, configPath = "aside.config.json"): Promise<boolean> {
  return pathExists(resolveInside(rootDir, configPath, "Config path"));
}
