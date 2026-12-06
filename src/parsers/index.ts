import type { AsideConfig } from "../config.js";
import { detectSources } from "../detect.js";
import {
  emptySchemaIR,
  type SchemaIR,
  type SchemaSourceType,
  SCHEMA_IR_VERSION,
} from "../ir/types.js";
import type { Logger } from "../util/logger.js";
import { isContentfulLiveEnabled } from "../util/contentful.js";
import { silentLogger } from "../util/logger.js";
import { parseContentful } from "./contentful.js";
import { parseDbt } from "./dbt.js";
import { parseDrizzle } from "./drizzle.js";
import { parsePrisma } from "./prisma.js";
import {
  findContentfulFiles,
  findDbtFiles,
  findDrizzleSchemaFiles,
  findMigrationFiles,
  findPrismaSchemaFiles,
  findSanitySchemaFiles,
} from "./resolve.js";
import { parseSanity } from "./sanity.js";
import { parseSqlMigrations } from "./sql-migrations.js";
import type { ParserResult } from "./types.js";

export interface ParseSchemaOptions {
  rootDir: string;
  config: AsideConfig;
  logger?: Logger;
  commitSha?: string;
  generatedAt?: string;
  /** Opt into Contentful Space API read-only drift/live parsing. */
  contentfulLive?: boolean;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  contentfulSpaceId?: string;
  contentfulToken?: string;
}

export interface ResolvedSchemaSource {
  sourceType: SchemaSourceType;
  files: string[];
}

const DB_SOURCES: SchemaSourceType[] = ["prisma", "drizzle", "sql-migrations"];
const CMS_SOURCES: SchemaSourceType[] = ["sanity", "contentful"];
const WAREHOUSE_SOURCES: SchemaSourceType[] = ["dbt"];

/**
 * Resolve every source that should contribute to this IR.
 *
 * Database representations are mutually exclusive: if a repo has both a
 * Prisma schema and SQL migrations, they describe the same database, so the
 * highest-priority representation (Prisma) wins. CMS sources are additive, so
 * a Drizzle + Sanity repository yields ["drizzle", "sanity"].
 */
export async function resolveSchemaSources(
  rootDir: string,
  config: AsideConfig,
  logger: Logger = silentLogger,
  options: Pick<ParseSchemaOptions, "contentfulLive"> = {},
): Promise<ResolvedSchemaSource[]> {
  if (config.source !== "auto") {
    const files = await filesForSource(rootDir, config, config.source);
    if (files.length === 0 && !(config.source === "contentful" && options.contentfulLive)) {
      throw new Error(`No files found for source "${config.source}". Check paths in aside.config.json.`);
    }
    const resolved: ResolvedSchemaSource[] = [{ sourceType: config.source, files }];
    if (options.contentfulLive && config.source !== "contentful") {
      resolved.push({ sourceType: "contentful", files: [] });
    }
    return resolved;
  }

  const resolved: ResolvedSchemaSource[] = [];

  for (const sourceType of DB_SOURCES) {
    const files = await filesForSource(rootDir, config, sourceType);
    if (files.length > 0) {
      resolved.push({ sourceType, files });
      break;
    }
  }

  for (const sourceType of CMS_SOURCES) {
    const files = await filesForSource(rootDir, config, sourceType);
    if (files.length > 0) {
      resolved.push({ sourceType, files });
    } else if (sourceType === "contentful" && options.contentfulLive) {
      resolved.push({ sourceType, files: [] });
    }
  }

  for (const sourceType of WAREHOUSE_SOURCES) {
    const files = await filesForSource(rootDir, config, sourceType);
    if (files.length > 0) resolved.push({ sourceType, files });
  }

  if (resolved.length > 0) return resolved;

  // Custom paths may not match the conventional locations; fall back to
  // detection so auto mode still works in unusual layouts.
  const candidates = await detectSources(rootDir);
  if (candidates.length > 0) {
    logger.debug(
      `Using detected source(s): ${candidates.map((candidate) => candidate.source).join(", ")}.`,
    );
    const selected: ResolvedSchemaSource[] = [];
    let dbSelected = false;
    for (const candidate of candidates) {
      const isDb = DB_SOURCES.includes(candidate.source);
      if (isDb && dbSelected) continue;
      if (isDb) dbSelected = true;
      selected.push({ sourceType: candidate.source, files: candidate.files });
    }
    return selected;
  }

  if (options.contentfulLive) {
    return [{ sourceType: "contentful", files: [] }];
  }

  throw new Error(
    "No schema source found. Looked for prisma/schema.prisma, drizzle.config.*, supabase/migrations, migrations, db/migrations, sanity/schemaTypes, Contentful exports/migrations, and dbt_project.yml. Run `withaside init` in your repository root.",
  );
}

async function filesForSource(
  rootDir: string,
  config: AsideConfig,
  sourceType: SchemaSourceType,
): Promise<string[]> {
  switch (sourceType) {
    case "prisma":
      return findPrismaSchemaFiles(rootDir, config.paths.prisma);
    case "drizzle":
      return findDrizzleSchemaFiles(rootDir, config.paths.drizzle);
    case "sql-migrations":
      return findMigrationFiles(rootDir, config.paths.migrations);
    case "sanity":
      return findSanitySchemaFiles(rootDir, config.paths.sanity);
    case "contentful":
      return findContentfulFiles(rootDir, config.paths.contentful);
    case "dbt":
      return findDbtFiles(rootDir, config.paths.dbt);
    case "snowflake":
      return [];
  }
}

export async function parseSchema(options: ParseSchemaOptions): Promise<SchemaIR> {
  const logger = options.logger ?? silentLogger;
  const contentfulLive = isContentfulLiveEnabled(options.contentfulLive, options.env);
  const resolved = await resolveSchemaSources(options.rootDir, options.config, logger, {
    contentfulLive,
  });
  logger.debug(
    `Parsing ${resolved.map((source) => `${source.sourceType} (${source.files.length})`).join(", ")}.`,
  );

  const results: ParserResult[] = [];
  for (const source of resolved) {
    switch (source.sourceType) {
      case "prisma":
        results.push(
          await parsePrisma({
            rootDir: options.rootDir,
            files: source.files,
            config: options.config,
            logger,
          }),
        );
        break;
      case "drizzle":
        results.push(
          await parseDrizzle({
            rootDir: options.rootDir,
            files: source.files,
            config: options.config,
            logger,
          }),
        );
        break;
      case "sql-migrations":
        results.push(
          await parseSqlMigrations({
            rootDir: options.rootDir,
            files: source.files,
            config: options.config,
            logger,
          }),
        );
        break;
      case "sanity":
        results.push(
          await parseSanity({
            rootDir: options.rootDir,
            files: source.files,
            config: options.config,
            logger,
          }),
        );
        break;
      case "contentful":
        results.push(
          await parseContentful({
            rootDir: options.rootDir,
            files: source.files,
            config: options.config,
            logger,
            live: contentfulLive,
            env: options.env,
            fetchImpl: options.fetchImpl,
            spaceId: options.contentfulSpaceId,
            token: options.contentfulToken,
          }),
        );
        break;
      case "dbt":
        results.push(
          await parseDbt({
            rootDir: options.rootDir,
            files: source.files,
            config: options.config,
            logger,
          }),
        );
        break;
      case "snowflake":
        throw new Error(
          "Snowflake is a read-only live connector. Use the Snowflake metadata connector instead of Git parsing.",
        );
    }
  }

  const tables = normalizeTables(results.flatMap((result) => result.tables), logger);
  normalizeLineageSourceTypes(tables);
  const ir: SchemaIR = {
    ...emptySchemaIR(
      resolved.map((source) => source.sourceType),
      options.generatedAt ?? new Date().toISOString(),
    ),
    version: SCHEMA_IR_VERSION,
    commitSha: options.commitSha,
    enums: normalizeEnums(results.flatMap((result) => result.enums)),
    tables,
  };
  return ir;
}

function normalizeLineageSourceTypes(tables: ParserResult["tables"]): void {
  const sourceTypes = new Map(
    tables.map((table) => [`${table.schema}.${table.name}`, table.sourceType]),
  );
  for (const table of tables) {
    for (const edge of table.lineage ?? []) {
      const upstream = sourceTypes.get(edge.upstream.entity);
      if (upstream) edge.upstream.sourceType = upstream;
      const downstream = sourceTypes.get(edge.downstream.entity);
      if (downstream) edge.downstream.sourceType = downstream;
    }
  }
}

function normalizeEnums(enums: ParserResult["enums"]): ParserResult["enums"] {
  const seen = new Set<string>();
  return enums
    .filter((value) => {
      const key = `${value.schema}.${value.name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((value) => ({
      ...value,
      values: [...new Set(value.values)],
    }))
    .sort((a, b) => `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`));
}

function normalizeTables(tables: ParserResult["tables"], logger: Logger): ParserResult["tables"] {
  const seen = new Map<string, ParserResult["tables"][number]>();
  const output: ParserResult["tables"] = [];
  for (const table of tables) {
    const key = `${table.schema}.${table.name}`;
    const existing = seen.get(key);
    if (existing) {
      if (existing.sourceType !== "dbt" && table.sourceType === "dbt") {
        // dbt sources intentionally mirror upstream app tables in the same repo.
        logger.debug(`dbt source ${key} overlaps the app schema; using the app table.`);
      } else {
        logger.warn(`Duplicate table ${key}; keeping the first occurrence.`);
      }
      continue;
    }
    seen.set(key, table);

    const columnNames = new Set<string>();
    const columns = table.columns.filter((column) => {
      if (columnNames.has(column.name)) {
        logger.warn(`Duplicate column ${key}.${column.name}; keeping the first occurrence.`);
        return false;
      }
      columnNames.add(column.name);
      return true;
    });

    output.push({
      ...table,
      description: table.description?.trim() || undefined,
      columns: columns.map((column) => ({
        ...column,
        description: column.description?.trim() || undefined,
      })),
      foreignKeys: dedupeForeignKeys(table.foreignKeys).sort((a, b) =>
        `${a.columns.join(",")}:${a.referencedTable}.${a.referencedColumns.join(",")}`.localeCompare(
          `${b.columns.join(",")}:${b.referencedTable}.${b.referencedColumns.join(",")}`,
        ),
      ),
      indexes: dedupeIndexes(table.indexes).sort((a, b) =>
        `${a.name ?? ""}:${a.columns.join(",")}`.localeCompare(`${b.name ?? ""}:${b.columns.join(",")}`),
      ),
      codeReferences: table.codeReferences,
    });
  }

  return output.sort((a, b) => `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`));
}

function dedupeForeignKeys(values: ParserResult["tables"][number]["foreignKeys"]) {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = `${value.columns.join(",")}->${value.referencedTable}.${value.referencedColumns.join(",")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function dedupeIndexes(values: ParserResult["tables"][number]["indexes"]) {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = `${value.name ?? ""}|${value.columns.join(",")}|${value.unique ? "u" : "n"}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export { parsePrisma, parseDrizzle, parseSqlMigrations, parseSanity, parseContentful, parseDbt };
export type { ParserResult } from "./types.js";
