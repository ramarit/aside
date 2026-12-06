import { diffSchemas, type SchemaDiff } from "../diff/engine.js";
import {
  emptySchemaIR,
  type ColumnDef,
  type SchemaIR,
  type TableDef,
  type UsageStats,
} from "../ir/types.js";
import type { Logger } from "../util/logger.js";
import { silentLogger } from "../util/logger.js";

export type SnowflakeRow = Record<string, unknown>;
export type SnowflakeQueryRunner = (sql: string) => Promise<SnowflakeRow[]>;

export interface SnowflakeSdkConnection {
  execute(options: {
    sqlText: string;
    complete: (error: Error | undefined, statement: unknown, rows?: SnowflakeRow[]) => void;
  }): void;
}

export interface SnowflakeMetadataOptions {
  database: string;
  query: SnowflakeQueryRunner;
  schemas?: string[];
  logger?: Logger;
  now?: Date;
}

interface UsageRecord {
  objectName: string;
  queriesLast30d: number;
  distinctUsersLast30d: number;
  lastQueriedAt?: string;
  queriedLast90d: boolean;
}

const INFORMATION_SCHEMA_TABLES = `
SELECT TABLE_CATALOG, TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE
FROM {database}.INFORMATION_SCHEMA.TABLES
WHERE TABLE_SCHEMA <> 'INFORMATION_SCHEMA'
ORDER BY TABLE_SCHEMA, TABLE_NAME
`.trim();

const INFORMATION_SCHEMA_COLUMNS = `
SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME, DATA_TYPE, IS_NULLABLE,
       COLUMN_DEFAULT, ORDINAL_POSITION
FROM {database}.INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA <> 'INFORMATION_SCHEMA'
ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION
`.trim();

const USAGE_30D = `
SELECT f.value:objectName::string AS OBJECT_NAME,
       COUNT(DISTINCT QUERY_ID) AS QUERIES_LAST_30D,
       COUNT(DISTINCT USER_NAME) AS DISTINCT_USERS_LAST_30D,
       MAX(QUERY_START_TIME) AS LAST_QUERIED_AT
FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY,
     LATERAL FLATTEN(input => BASE_OBJECTS_ACCESSED) f
WHERE QUERY_START_TIME >= DATEADD(day, -30, CURRENT_TIMESTAMP())
GROUP BY 1
`.trim();

const USAGE_90D = `
SELECT f.value:objectName::string AS OBJECT_NAME,
       MAX(QUERY_START_TIME) AS LAST_QUERIED_AT
FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY,
     LATERAL FLATTEN(input => BASE_OBJECTS_ACCESSED) f
WHERE QUERY_START_TIME >= DATEADD(day, -90, CURRENT_TIMESTAMP())
GROUP BY 1
`.trim();

/**
 * Read-only Snowflake metadata connector. It only queries INFORMATION_SCHEMA
 * and SNOWFLAKE.ACCOUNT_USAGE; no customer rows are read.
 */
export async function fetchSnowflakeMetadata(
  options: SnowflakeMetadataOptions,
): Promise<SchemaIR> {
  const logger = options.logger ?? silentLogger;
  const database = options.database;
  if (!database) throw new Error("Snowflake database name is required.");

  const tablesSql = INFORMATION_SCHEMA_TABLES.replaceAll("{database}", quoteIdentifier(database));
  const columnsSql = INFORMATION_SCHEMA_COLUMNS.replaceAll("{database}", quoteIdentifier(database));
  const [tableRows, columnRows, usageRows, usage90Rows] = await Promise.all([
    options.query(tablesSql),
    options.query(columnsSql),
    options.query(USAGE_30D),
    options.query(USAGE_90D),
  ]);

  const allowedSchemas = options.schemas ? new Set(options.schemas) : undefined;
  const usage = new Map<string, UsageRecord>();
  for (const row of usageRows) {
    const record = readUsageRow(row, true);
    if (record) usage.set(record.objectName.toLowerCase(), record);
  }
  for (const row of usage90Rows) {
    const record = readUsageRow(row, false);
    if (!record) continue;
    const key = record.objectName.toLowerCase();
    const existing = usage.get(key);
    if (existing) {
      existing.queriedLast90d = true;
      if (!existing.lastQueriedAt && record.lastQueriedAt) {
        existing.lastQueriedAt = record.lastQueriedAt;
      }
    } else {
      usage.set(key, { ...record, queriedLast90d: true });
    }
  }

  const tables: TableDef[] = [];
  const tableByName = new Map<string, TableDef>();
  for (const row of tableRows) {
    const schema = stringValue(row.TABLE_SCHEMA);
    const name = stringValue(row.TABLE_NAME);
    if (!schema || !name) continue;
    if (allowedSchemas && !allowedSchemas.has(schema)) continue;
    const tableType = stringValue(row.TABLE_TYPE) ?? "BASE TABLE";
    const table: TableDef = {
      name,
      schema,
      kind:
        tableType.toUpperCase() === "VIEW"
          ? "view"
          : tableType.toUpperCase().includes("MATERIALIZED")
            ? "materialized_view"
            : "table",
      sourceType: "snowflake",
      sourceFile: "snowflake",
      materialization: tableType.toUpperCase() === "VIEW" ? "view" : "table",
      columns: [],
      foreignKeys: [],
      indexes: [],
      codeReferences: [],
    };
    tables.push(table);
    tableByName.set(`${schema}.${name}`.toLowerCase(), table);
    tableByName.set(`${database}.${schema}.${name}`.toLowerCase(), table);
  }

  for (const row of columnRows) {
    const schema = stringValue(row.TABLE_SCHEMA);
    const tableName = stringValue(row.TABLE_NAME);
    const columnName = stringValue(row.COLUMN_NAME);
    if (!schema || !tableName || !columnName) continue;
    const table = tableByName.get(`${schema}.${tableName}`.toLowerCase());
    if (!table) continue;
    const column: ColumnDef = {
      name: columnName,
      type: normalizeSnowflakeType(stringValue(row.DATA_TYPE) ?? "unknown"),
      nullable: stringValue(row.IS_NULLABLE)?.toUpperCase() !== "NO",
      isPrimaryKey: false,
      isUnique: false,
      defaultValue: stringValue(row.COLUMN_DEFAULT),
      sourceFile: "snowflake",
    };
    table.columns.push(column);
  }

  // Popularity rank is per schema, 1 = most queried.
  const bySchema = new Map<string, TableDef[]>();
  for (const table of tables) {
    const list = bySchema.get(table.schema) ?? [];
    list.push(table);
    bySchema.set(table.schema, list);
  }
  for (const list of bySchema.values()) {
    const ranked = [...list].sort(
      (a, b) =>
        usageFor(usage, database, b)?.queriesLast30d ?? 0 -
        (usageFor(usage, database, a)?.queriesLast30d ?? 0),
    );
    ranked.forEach((table, index) => {
      const record = usageFor(usage, database, table);
      const stats: UsageStats = {
        queriesLast30d: record?.queriesLast30d ?? 0,
        distinctUsersLast30d: record?.distinctUsersLast30d ?? 0,
        lastQueriedAt: record?.lastQueriedAt,
        isZombie: !(record?.queriedLast90d ?? false),
        popularityRank: index + 1,
      };
      table.usage = stats;
    });
  }

  logger.debug(`Snowflake metadata: ${tables.length} tables, ${tables.reduce((sum, table) => sum + table.columns.length, 0)} columns.`);

  return {
    ...emptySchemaIR(["snowflake"], options.now?.toISOString()),
    tables: tables.sort((a, b) => `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`)),
  };
}

export function diffSnowflakeAgainstSnapshot(
  committed: SchemaIR,
  live: SchemaIR,
): SchemaDiff {
  const base = emptySchemaIR(["snowflake"], committed.generatedAt);
  base.tables = committed.tables.filter(
    (table) => table.sourceType === "snowflake" || table.schema === "snowflake",
  );
  base.enums = committed.enums.filter((value) => value.schema === "snowflake");
  return diffSchemas(base, live, {
    baseRef: "committed snapshot",
    headRef: "snowflake-live",
  });
}

export function createSnowflakeSdkRunner(
  connection: SnowflakeSdkConnection,
): SnowflakeQueryRunner {
  return (sql: string) =>
    new Promise<SnowflakeRow[]>((resolve, reject) => {
      connection.execute({
        sqlText: sql,
        complete(error, _statement, rows) {
          if (error) reject(error);
          else resolve(rows ?? []);
        },
      });
    });
}

function readUsageRow(row: SnowflakeRow, withCounts: boolean): UsageRecord | undefined {
  const objectName = stringValue(row.OBJECT_NAME);
  if (!objectName) return undefined;
  return {
    objectName,
    queriesLast30d: withCounts ? numberValue(row.QUERIES_LAST_30D) : 0,
    distinctUsersLast30d: withCounts ? numberValue(row.DISTINCT_USERS_LAST_30D) : 0,
    lastQueriedAt: dateValue(row.LAST_QUERIED_AT),
    queriedLast90d: true,
  };
}

function usageFor(
  usage: Map<string, UsageRecord>,
  database: string,
  table: TableDef,
): UsageRecord | undefined {
  return (
    usage.get(`${database}.${table.schema}.${table.name}`.toLowerCase()) ??
    usage.get(`${table.schema}.${table.name}`.toLowerCase())
  );
}

function normalizeSnowflakeType(type: string): string {
  const value = type.trim().toUpperCase();
  if (value === "VARCHAR" || value === "STRING" || value === "CHAR" || value === "TEXT") return "text";
  if (value === "NUMBER" || value === "NUMERIC" || value === "DECIMAL" || value === "INT") return "numeric";
  if (value.startsWith("TIMESTAMP_NTZ") || value === "DATETIME") return "timestamp";
  if (value.startsWith("TIMESTAMP_TZ") || value.startsWith("TIMESTAMP_LTZ")) return "timestamptz";
  if (value === "BOOLEAN") return "bool";
  if (value === "DATE") return "date";
  if (value === "TIME") return "time";
  if (value === "VARIANT") return "variant";
  if (value === "OBJECT") return "object";
  if (value === "ARRAY") return "array";
  if (value === "BINARY" || value === "VARBINARY") return "binary";
  return value.toLowerCase();
}

function quoteIdentifier(value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_$]*$/.test(value)) {
    throw new Error(`Unsafe Snowflake database identifier: ${value}`);
  }
  return value;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function numberValue(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") return Number(value) || 0;
  return 0;
}

function dateValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  return undefined;
}
