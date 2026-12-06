import { type AsideConfig, loadConfig } from "./config.js";
import { diffSchemas, type SchemaDiff } from "./diff/engine.js";
import { classifyIrPii, propagateLineagePii } from "./enrich/pii.js";
import { enrichCodeReferences } from "./enrich/code-refs.js";
import { applyOverrides } from "./enrich/overrides.js";
import { emptySchemaIR, type SchemaIR } from "./ir/types.js";
import { parseSchema } from "./parsers/index.js";
import { materializeGitRef } from "./util/git-refs.js";
import { errorMessage } from "./util/fs.js";
import type { Logger } from "./util/logger.js";
import { silentLogger } from "./util/logger.js";

export interface DiffRepositoryOptions {
  rootDir?: string;
  configPath?: string;
  baseRef?: string;
  /** Omit, or use "WORKTREE"/"HEAD", to compare against the current checkout. */
  headRef?: string;
  /** Treat a missing schema source as an empty IR (used by live CMS checks). */
  allowMissingSources?: boolean;
  logger?: Logger;
}

export interface RepositoryDiff {
  rootDir: string;
  config: AsideConfig;
  base: SchemaIR;
  head: SchemaIR;
  diff: SchemaDiff;
}

export async function diffRepository(options: DiffRepositoryOptions = {}): Promise<RepositoryDiff> {
  const logger = options.logger ?? silentLogger;
  const loadedConfig = await loadConfig({
    rootDir: options.rootDir,
    configPath: options.configPath,
    required: Boolean(options.configPath),
    logger,
  });
  const { rootDir, config } = loadedConfig;
  const baseRef = options.baseRef ?? "origin/main";
  const headRef = options.headRef;

  const baseMaterialized = await materializeGitRef(rootDir, baseRef);
  let headMaterialized: Awaited<ReturnType<typeof materializeGitRef>> | undefined;

  try {
    const base = await buildDiffSide(baseMaterialized.rootDir, config, baseMaterialized.commitSha, logger, true);
    let head: SchemaIR;
    if (!headRef || headRef === "WORKTREE" || headRef === "HEAD") {
      head = await buildDiffSide(
        rootDir,
        config,
        undefined,
        logger,
        options.allowMissingSources ?? false,
      );
    } else {
      headMaterialized = await materializeGitRef(rootDir, headRef);
      head = await buildDiffSide(
        headMaterialized.rootDir,
        config,
        headMaterialized.commitSha,
        logger,
        true,
      );
    }

    const diff = diffSchemas(base, head, { baseRef, headRef: headRef ?? "worktree" });
    return { rootDir, config, base, head, diff };
  } finally {
    if (headMaterialized) await headMaterialized.cleanup();
    await baseMaterialized.cleanup();
  }
}

async function buildDiffSide(
  rootDir: string,
  config: AsideConfig,
  commitSha: string | undefined,
  logger: Logger,
  allowMissing: boolean,
): Promise<SchemaIR> {
  let ir: SchemaIR;
  try {
    ir = await parseSchema({ rootDir, config, logger, commitSha, contentfulLive: false });
  } catch (error) {
    if (allowMissing && isMissingSourceError(error)) {
      return emptySchemaIR([]);
    }
    throw error;
  }

  await enrichCodeReferences(ir, { rootDir, config, logger });
  classifyIrPii(ir);
  propagateLineagePii(ir);
  applyOverrides(ir, config, logger);
  return ir;
}

function isMissingSourceError(error: unknown): boolean {
  const message = errorMessage(error);
  return (
    message.includes("No schema source found") ||
    message.includes("No files found for source") ||
    message.includes("contains no schema source")
  );
}
