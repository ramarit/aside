import { describe, expect, it } from "vitest";
import { renderSchemaMarkdown } from "../src/render/schema-md.js";
import {
  createSnowflakeSdkRunner,
  diffSnowflakeAgainstSnapshot,
  fetchSnowflakeMetadata,
  type SnowflakeQueryRunner,
  type SnowflakeRow,
} from "../src/connectors/snowflake.js";

const TABLES: SnowflakeRow[] = [
  { TABLE_SCHEMA: "ANALYTICS", TABLE_NAME: "ORDERS", TABLE_TYPE: "BASE TABLE" },
  { TABLE_SCHEMA: "ANALYTICS", TABLE_NAME: "ORDERS_VIEW", TABLE_TYPE: "VIEW" },
  { TABLE_SCHEMA: "ANALYTICS", TABLE_NAME: "OLD_TABLE", TABLE_TYPE: "BASE TABLE" },
];

const COLUMNS: SnowflakeRow[] = [
  { TABLE_SCHEMA: "ANALYTICS", TABLE_NAME: "ORDERS", COLUMN_NAME: "ID", DATA_TYPE: "NUMBER", IS_NULLABLE: "NO" },
  { TABLE_SCHEMA: "ANALYTICS", TABLE_NAME: "ORDERS", COLUMN_NAME: "EMAIL", DATA_TYPE: "VARCHAR", IS_NULLABLE: "YES" },
  { TABLE_SCHEMA: "ANALYTICS", TABLE_NAME: "ORDERS", COLUMN_NAME: "CREATED_AT", DATA_TYPE: "TIMESTAMP_NTZ", IS_NULLABLE: "NO" },
  { TABLE_SCHEMA: "ANALYTICS", TABLE_NAME: "ORDERS_VIEW", COLUMN_NAME: "ID", DATA_TYPE: "NUMBER", IS_NULLABLE: "YES" },
  { TABLE_SCHEMA: "ANALYTICS", TABLE_NAME: "OLD_TABLE", COLUMN_NAME: "ID", DATA_TYPE: "NUMBER", IS_NULLABLE: "YES" },
];

function fakeRunner(): { query: SnowflakeQueryRunner; queries: string[] } {
  const queries: string[] = [];
  const query: SnowflakeQueryRunner = async (sql) => {
    queries.push(sql);
    if (sql.includes("INFORMATION_SCHEMA.TABLES")) return TABLES;
    if (sql.includes("INFORMATION_SCHEMA.COLUMNS")) return COLUMNS;
    if (sql.includes("-30")) {
      return [
        {
          OBJECT_NAME: "MYDB.ANALYTICS.ORDERS",
          QUERIES_LAST_30D: 120,
          DISTINCT_USERS_LAST_30D: 8,
          LAST_QUERIED_AT: "2026-11-30T10:00:00.000Z",
        },
        {
          OBJECT_NAME: "MYDB.ANALYTICS.ORDERS_VIEW",
          QUERIES_LAST_30D: 12,
          DISTINCT_USERS_LAST_30D: 2,
          LAST_QUERIED_AT: "2026-11-29T10:00:00.000Z",
        },
      ];
    }
    if (sql.includes("-90")) {
      return [
        { OBJECT_NAME: "MYDB.ANALYTICS.ORDERS", LAST_QUERIED_AT: "2026-11-30T10:00:00.000Z" },
        { OBJECT_NAME: "MYDB.ANALYTICS.ORDERS_VIEW", LAST_QUERIED_AT: "2026-11-29T10:00:00.000Z" },
        { OBJECT_NAME: "MYDB.ANALYTICS.OLD_TABLE", LAST_QUERIED_AT: "2026-06-01T10:00:00.000Z" },
      ];
    }
    return [];
  };
  return { query, queries };
}

describe("Snowflake read-only metadata connector", () => {
  it("queries only metadata schemas and attaches usage/zombie stats", async () => {
    const fake = fakeRunner();
    const ir = await fetchSnowflakeMetadata({ database: "MYDB", query: fake.query });

    expect(ir.sources).toEqual(["snowflake"]);
    expect(ir.tables.map((table) => `${table.schema}.${table.name}`)).toEqual([
      "ANALYTICS.OLD_TABLE",
      "ANALYTICS.ORDERS",
      "ANALYTICS.ORDERS_VIEW",
    ]);
    expect(ir.tables.find((table) => table.name === "ORDERS_VIEW")?.kind).toBe("view");
    expect(ir.tables.find((table) => table.name === "ORDERS")?.columns.find((column) => column.name === "CREATED_AT")?.type).toBe("timestamp");

    const orders = ir.tables.find((table) => table.name === "ORDERS")!;
    expect(orders.usage).toMatchObject({
      queriesLast30d: 120,
      distinctUsersLast30d: 8,
      isZombie: false,
      popularityRank: 1,
    });
    expect(orders.usage?.lastQueriedAt).toBe("2026-11-30T10:00:00.000Z");
    expect(ir.tables.find((table) => table.name === "OLD_TABLE")?.usage).toMatchObject({
      queriesLast30d: 0,
      isZombie: false,
    });

    const markdown = renderSchemaMarkdown(ir);
    expect(markdown).toContain("**Usage:** 120 queries / 30d");
    expect(markdown).toContain("popularity #1");

    expect(fake.queries).toHaveLength(4);
    expect(
      fake.queries.every(
        (sql) =>
          sql.includes("INFORMATION_SCHEMA") || sql.includes("SNOWFLAKE.ACCOUNT_USAGE"),
      ),
    ).toBe(true);
    expect(fake.queries.some((sql) => /select\s+\*\s+from/i.test(sql))).toBe(false);
  });

  it("flags tables with no queries in 90 days as zombies", async () => {
    const fake = fakeRunner();
    const query: SnowflakeQueryRunner = async (sql) => {
      if (sql.includes("-90")) {
        return [{ OBJECT_NAME: "MYDB.ANALYTICS.ORDERS", LAST_QUERIED_AT: "2026-11-30T10:00:00.000Z" }];
      }
      return fake.query(sql);
    };
    const ir = await fetchSnowflakeMetadata({ database: "MYDB", query });
    expect(ir.tables.find((table) => table.name === "OLD_TABLE")?.usage?.isZombie).toBe(true);
  });

  it("diffs live Snowflake metadata against a committed snapshot", async () => {
    const fake = fakeRunner();
    const committed = await fetchSnowflakeMetadata({ database: "MYDB", query: fake.query });
    const live = structuredClone(committed);
    const orders = live.tables.find((table) => table.name === "ORDERS")!;
    orders.columns = orders.columns.filter((column) => column.name !== "EMAIL");
    const diff = diffSnowflakeAgainstSnapshot(committed, live);
    expect(diff.changes).toEqual([
      expect.objectContaining({
        kind: "column-dropped",
        severity: "breaking",
        table: "ANALYTICS.ORDERS",
        column: "EMAIL",
      }),
    ]);
  });

  it("adapts the Snowflake SDK callback API", async () => {
    const runner = createSnowflakeSdkRunner({
      execute({ sqlText, complete }) {
        complete(undefined, {}, [{ SQL: sqlText }]);
      },
    });
    await expect(runner("SELECT 1")).resolves.toEqual([{ SQL: "SELECT 1" }]);
  });
});
