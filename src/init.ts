import { join } from "node:path";
import { z } from "zod";
import {
  defaultConfig,
  saveConfig,
  type AsideConfig,
  type LoadedConfig,
  loadConfig,
} from "./config.js";
import { detectSources, type SourceCandidate } from "./detect.js";
import type { SchemaSourceType } from "./ir/types.js";
import {
  findContentfulFiles,
  findDbtFiles,
  findDrizzleSchemaFiles,
  findMigrationFiles,
  findPrismaSchemaFiles,
  findSanitySchemaFiles,
} from "./parsers/resolve.js";
import { syncRepository, type SyncResult } from "./sync.js";
import { pathExists, readTextFile, relativePosix, writeFileAtomic } from "./util/fs.js";
import { resolveInside } from "./util/paths.js";
import type { Logger } from "./util/logger.js";
import { silentLogger } from "./util/logger.js";

const sourceSchema = z.enum(["prisma", "drizzle", "sql-migrations", "sanity", "contentful", "dbt"]);

export interface InitOptions {
  rootDir?: string;
  configPath?: string;
  source?: string;
  yes?: boolean;
  force?: boolean;
  noLlm?: boolean;
  contentfulLive?: boolean;
  writeDbtDescriptions?: boolean;
  interactive?: boolean;
  logger?: Logger;
  env?: NodeJS.ProcessEnv;
}

export interface InitResult {
  sync: SyncResult;
  loadedConfig: LoadedConfig;
  candidate: SourceCandidate;
  /** Every source detected (or explicitly selected) for auto mode. */
  sources: SchemaSourceType[];
  configCreated: boolean;
}

export async function initRepository(options: InitOptions = {}): Promise<InitResult> {
  const logger = options.logger ?? silentLogger;
  const rootDir = options.rootDir ?? process.cwd();
  const configPath = options.configPath ?? "aside.config.json";
  const configPathAbsolute = resolveInside(rootDir, configPath, "Config path");
  const configExists = await pathExists(configPathAbsolute);

  let loadedConfig: LoadedConfig | undefined;
  if (configExists && !options.force) {
    loadedConfig = await loadConfig({ rootDir, configPath, required: true, logger });
  }

  const detected = await detectSources(rootDir);
  if (options.contentfulLive && !detected.some((candidate) => candidate.source === "contentful")) {
    detected.push({
      source: "contentful",
      files: [],
      pathHints: {},
      evidence: "Contentful live API",
    });
  }
  let chosen: SourceCandidate[];
  let explicitSource: SchemaSourceType | undefined;

  if (options.source) {
    const parsed = sourceSchema.safeParse(options.source);
    if (!parsed.success) {
      throw new Error(
        `Unknown source "${options.source}". Expected prisma, drizzle, sql-migrations, sanity, or contentful.`,
      );
    }
    explicitSource = parsed.data;
    const detectedMatch = detected.find((candidate) => candidate.source === explicitSource);
    if (detectedMatch) {
      chosen = [detectedMatch];
    } else {
      const files = await filesForExplicitSource(rootDir, explicitSource);
      if (files.length === 0) {
        throw new Error(`No files found for source "${explicitSource}".`);
      }
      chosen = [candidateFromFiles(rootDir, explicitSource, files)];
    }
  } else if (loadedConfig) {
    chosen =
      loadedConfig.config.source === "auto"
        ? selectAutoCandidates(detected)
        : detected.filter((candidate) => candidate.source === loadedConfig!.config.source);
    if (chosen.length === 0) {
      chosen = [
        {
          source:
            loadedConfig.config.source === "auto" ? "prisma" : loadedConfig.config.source,
          files: [],
          pathHints: {},
          evidence: configPath,
        },
      ];
    }
  } else {
    if (detected.length === 0) {
      if (!options.contentfulLive) {
        throw new Error(
          "No schema source found. Looked for prisma/schema.prisma, drizzle.config.*, supabase/migrations, migrations, db/migrations, sanity/schemaTypes, Contentful exports/migrations, and dbt_project.yml.",
        );
      }
      chosen = [
        {
          source: "contentful",
          files: [],
          pathHints: {},
          evidence: "Contentful live API",
        },
      ];
    } else {
      chosen = selectAutoCandidates(detected);
    }
  }

  if (!loadedConfig) {
    const config: AsideConfig = {
      ...defaultConfig(),
      source:
        explicitSource ?? (chosen.length === 1 ? chosen[0]!.source : "auto"),
      paths: {
        ...defaultConfig().paths,
        ...Object.assign({}, ...chosen.map((candidate) => candidate.pathHints)),
      },
    };
    await saveConfig(config, configPathAbsolute);
    await ensureCacheIgnored(rootDir);
    loadedConfig = {
      rootDir,
      config,
      configPath: configPathAbsolute,
      exists: true,
    };
    logger.info(
      `Created ${configPath} for ${chosen.map((candidate) => candidate.source).join(" + ")}.`,
    );
  }

  const sync = await syncRepository({
    rootDir,
    configPath,
    noLlm: options.noLlm,
    contentfulLive: options.contentfulLive,
    writeDbtDescriptions: options.writeDbtDescriptions,
    logger,
    env: options.env,
  });

  return {
    sync,
    loadedConfig,
    candidate: chosen[0]!,
    sources: chosen.map((candidate) => candidate.source),
    configCreated: !configExists || Boolean(options.force),
  };
}

function selectAutoCandidates(candidates: SourceCandidate[]): SourceCandidate[] {
  const dbSources = new Set(["prisma", "drizzle", "sql-migrations"]);
  let dbSelected = false;
  const selected: SourceCandidate[] = [];
  for (const candidate of candidates) {
    if (dbSources.has(candidate.source)) {
      if (dbSelected) continue;
      dbSelected = true;
    }
    selected.push(candidate);
  }
  return selected;
}

function candidateFromFiles(
  rootDir: string,
  source: SchemaSourceType,
  files: string[],
): SourceCandidate {
  const first = relativePosix(rootDir, files[0]!);
  const directory = first.includes("/") ? first.slice(0, first.lastIndexOf("/")) : ".";
  const pathHints: SourceCandidate["pathHints"] = {};
  if (source === "prisma") pathHints.prisma = files.length === 1 ? first : "**/schema.prisma";
  if (source === "drizzle") pathHints.drizzle = files.length === 1 ? first : "**/schema.ts";
  if (source === "sql-migrations") pathHints.migrations = directory;
  if (source === "sanity") pathHints.sanity = directory;
  if (source === "contentful") {
    pathHints.contentful = first.endsWith(".json") ? first : directory;
  }
  if (source === "dbt") pathHints.dbt = first;
  return { source, files, pathHints, evidence: first };
}

async function filesForExplicitSource(
  rootDir: string,
  source: SchemaSourceType,
): Promise<string[]> {
  switch (source) {
    case "prisma":
      return findPrismaSchemaFiles(rootDir);
    case "drizzle":
      return findDrizzleSchemaFiles(rootDir);
    case "sql-migrations":
      return findMigrationFiles(rootDir);
    case "sanity":
      return findSanitySchemaFiles(rootDir);
    case "contentful":
      return findContentfulFiles(rootDir);
    case "dbt":
      return findDbtFiles(rootDir);
    case "snowflake":
      return [];
  }
}

async function ensureCacheIgnored(rootDir: string): Promise<void> {
  const gitignorePath = join(rootDir, ".gitignore");
  const entry = ".aside/cache.json";
  let text = "";
  if (await pathExists(gitignorePath)) {
    text = await readTextFile(gitignorePath);
    if (text.split(/\r?\n/).some((line) => line.trim() === entry)) return;
  }

  const prefix = text.length === 0 || text.endsWith("\n") ? "" : "\n";
  const block = text.length === 0
    ? `${entry}\n`
    : `${prefix}\n# Aside machine-local LLM cache\n${entry}\n`;
  await writeFileAtomic(gitignorePath, `${text}${block}`);
}
