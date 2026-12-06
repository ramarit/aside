import { loadConfig, type AsideConfig } from "./config.js";
import { diffSchemas, type SchemaDiff } from "./diff/engine.js";
import { enrichCodeReferences } from "./enrich/code-refs.js";
import { applyOverrides } from "./enrich/overrides.js";
import { classifyIrPii, propagateLineagePii } from "./enrich/pii.js";
import { emptySchemaIR, type SchemaIR } from "./ir/types.js";
import { parseContentful } from "./parsers/contentful.js";
import { readJsonFile } from "./util/fs.js";
import { assertRealFileInside, resolveInside } from "./util/paths.js";
import type { Logger } from "./util/logger.js";
import { silentLogger } from "./util/logger.js";

export interface ContentfulDriftOptions {
  rootDir?: string;
  configPath?: string;
  logger?: Logger;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  contentfulSpaceId?: string;
  contentfulToken?: string;
}

export interface ContentfulDriftResult {
  rootDir: string;
  config: AsideConfig;
  committed: SchemaIR;
  live: SchemaIR;
  diff: SchemaDiff;
}

/**
 * Compare the live Contentful content model with the last committed
 * `.aside/schema.json` snapshot. This catches editor changes made in the
 * Contentful UI before they break a production build.
 */
export async function checkContentfulDrift(
  options: ContentfulDriftOptions = {},
): Promise<ContentfulDriftResult> {
  const logger = options.logger ?? silentLogger;
  const loaded = await loadConfig({
    rootDir: options.rootDir,
    configPath: options.configPath,
    required: Boolean(options.configPath),
    logger,
  });
  const { rootDir, config } = loaded;

  const snapshotPath = resolveInside(rootDir, config.output.json, "output.json");
  await assertRealFileInside(rootDir, snapshotPath);
  const snapshot = await readJsonFile<SchemaIR>(snapshotPath);
  if (!snapshot) {
    throw new Error(
      `No committed schema snapshot found at ${config.output.json}. Run \`withaside sync\` before using --contentful-live.`,
    );
  }

  const committed = emptySchemaIR(["contentful"], snapshot.generatedAt);
  committed.enums = snapshot.enums.filter((value) => value.schema === "contentful");
  committed.tables = snapshot.tables.filter(
    (table) => table.sourceType === "contentful" || table.schema === "contentful",
  );

  const live = emptySchemaIR(["contentful"]);
  const parsed = await parseContentful({
    rootDir,
    files: [],
    config,
    logger,
    live: true,
    env: options.env,
    fetchImpl: options.fetchImpl,
    spaceId: options.contentfulSpaceId,
    token: options.contentfulToken,
  });
  live.enums = parsed.enums;
  live.tables = parsed.tables;

  await enrichCodeReferences(live, { rootDir, config, logger });
  classifyIrPii(live);
  propagateLineagePii(live);
  applyOverrides(live, config, logger);

  return {
    rootDir,
    config,
    committed,
    live,
    diff: diffSchemas(committed, live, {
      baseRef: "committed schema",
      headRef: "contentful-live",
    }),
  };
}
