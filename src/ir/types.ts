/**
 * Canonical Aside schema intermediate representation.
 *
 * Every parser emits this shape. Enrichers, the diff engine, and renderers only
 * consume this IR, which keeps parser-specific ASTs out of the rest of the
 * codebase and makes the core reusable as a library.
 */

export const SCHEMA_IR_VERSION = "1.0" as const;

export type SchemaSourceType =
  | "prisma"
  | "drizzle"
  | "sql-migrations"
  | "sanity"
  | "contentful"
  | "dbt"
  | "snowflake";

export const SCHEMA_SOURCE_TYPES: SchemaSourceType[] = [
  "prisma",
  "drizzle",
  "sql-migrations",
  "sanity",
  "contentful",
  "dbt",
  "snowflake",
];

export type EntityKind =
  | "table"
  | "view"
  | "materialized_view"
  | "dbt_model"
  | "dbt_source"
  | "document"
  | "object"
  | "content_type";

export interface LineageEdge {
  upstream: {
    repo?: string;
    sourceType: SchemaSourceType;
    entity: string;
    column?: string;
  };
  downstream: {
    repo?: string;
    sourceType: SchemaSourceType;
    entity: string;
    column?: string;
  };
  kind: "dbt_source" | "dbt_ref" | "etl_sync" | "sql_view";
  sourceFile?: string;
  sourceLine?: number;
}

export interface UsageStats {
  queriesLast30d: number;
  distinctUsersLast30d: number;
  lastQueriedAt?: string;
  isZombie: boolean;
  popularityRank?: number;
}

export type Materialization = "table" | "view" | "incremental" | "ephemeral";

export const PII_CATEGORIES = [
  "email",
  "phone",
  "name",
  "address",
  "dob",
  "gov_id",
  "financial",
  "ip_or_device",
  "credential",
  "health",
  "other_pii",
] as const;

export type PiiCategory = (typeof PII_CATEGORIES)[number];

export function isPiiCategory(value: string): value is PiiCategory {
  return (PII_CATEGORIES as readonly string[]).includes(value);
}

export interface PiiClassification {
  category: PiiCategory;
  confidence: "high" | "medium";
  source: "rule" | "llm" | "manual";
  /** True when the classification is acknowledged in aside.config.json. */
  classified: boolean;
}

export interface SchemaIR {
  version: typeof SCHEMA_IR_VERSION;
  generatedAt: string;
  /** All sources parsed for this repository, e.g. ["drizzle", "sanity"]. */
  sources: SchemaSourceType[];
  commitSha?: string;
  enums: EnumDef[];
  /** Database tables and CMS document/object/content types. */
  tables: TableDef[];
}

export interface EnumDef {
  name: string;
  /** "public" for Postgres, "sanity" or "contentful" for CMS enums. */
  schema: string;
  values: string[];
  sourceFile: string;
  sourceLine?: number;
}

export interface TableDef {
  name: string;
  /** "public" for Postgres, or "sanity" / "contentful" for CMS entities. */
  schema: string;
  kind: EntityKind;
  sourceType: SchemaSourceType;
  sourceFile: string;
  sourceLine?: number;
  description?: string;
  owner?: string;
  lastModifiedAt?: string;
  columns: ColumnDef[];
  foreignKeys: ForeignKeyDef[];
  indexes: IndexDef[];
  codeReferences: CodeReference[];
  lineage?: LineageEdge[];
  usage?: UsageStats;
  materialization?: Materialization;
}

export interface ColumnDef {
  name: string;
  /** Normalized DB type or CMS field type (e.g. "uuid", "text", "symbol"). */
  type: string;
  nullable: boolean;
  isPrimaryKey: boolean;
  isUnique: boolean;
  defaultValue?: string;
  enumName?: string;
  pii?: PiiClassification;
  description?: string;
  sourceFile?: string;
  sourceLine?: number;
}

export interface ForeignKeyDef {
  columns: string[];
  referencedTable: string;
  referencedColumns: string[];
  onDelete?: string;
}

export interface IndexDef {
  name?: string;
  columns: string[];
  unique: boolean;
}

export type CodeReferenceKind = "read" | "write" | "type" | "webhook" | "unknown";

export interface CodeReference {
  file: string;
  line: number;
  columnName?: string;
  /** Single trimmed line, max 160 chars. */
  snippet: string;
  kind: CodeReferenceKind;
}

export function emptySchemaIR(
  sources: SchemaSourceType[] = [],
  generatedAt = new Date().toISOString(),
): SchemaIR {
  return {
    version: SCHEMA_IR_VERSION,
    generatedAt,
    sources: [...new Set(sources)],
    enums: [],
    tables: [],
  };
}

/** Stable, human-readable table key used in messages and config overrides. */
export function tableKey(table: Pick<TableDef, "schema" | "name">): string {
  return table.schema === "public" ? table.name : `${table.schema}.${table.name}`;
}

/** Stable table.column key used in messages and config overrides. */
export function columnKey(
  table: Pick<TableDef, "schema" | "name">,
  column: Pick<ColumnDef, "name">,
): string {
  return `${tableKey(table)}.${column.name}`;
}

export function countPii(ir: SchemaIR): { total: number; unclassified: number } {
  let total = 0;
  let unclassified = 0;
  for (const table of ir.tables) {
    for (const column of table.columns) {
      if (!column.pii) continue;
      total += 1;
      if (!column.pii.classified) unclassified += 1;
    }
  }
  return { total, unclassified };
}

export function entityKindLabel(kind: EntityKind): string {
  switch (kind) {
    case "table":
      return "table";
    case "document":
      return "document";
    case "object":
      return "object";
    case "content_type":
      return "content type";
    case "view":
      return "view";
    case "materialized_view":
      return "materialized view";
    case "dbt_model":
      return "dbt model";
    case "dbt_source":
      return "dbt source";
  }
}

/** Fully qualified entity name used in lineage edges (always schema.name). */
export function lineageEntity(table: Pick<TableDef, "schema" | "name">): string {
  return `${table.schema}.${table.name}`;
}
