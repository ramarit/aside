import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { classifyIrPii, propagateLineagePii } from "../src/enrich/pii.js";
import {
  findSourceOfTruth,
  getDownstreamImpactForEntity,
  getEntityContext,
  listPiiColumns,
} from "../src/mcp/tools.js";
import { parseSchema } from "../src/parsers/index.js";
import { fixturePath } from "./helpers.js";

async function dbtIr() {
  const rootDir = fixturePath("dbt-app");
  const { config } = await loadConfig({ rootDir });
  const ir = await parseSchema({ rootDir, config });
  classifyIrPii(ir);
  propagateLineagePii(ir);
  return ir;
}

describe("MCP tool helpers", () => {
  it("returns entity context with columns, PII, upstream, and usage", async () => {
    const ir = await dbtIr();
    const context = getEntityContext(ir, "analytics.dim_organizations")!;
    expect(context).toMatchObject({
      entity: "analytics.dim_organizations",
      kind: "dbt_model",
      sourceType: "dbt",
      description: "Organization dimension.",
    });
    expect(context.columns.find((column) => column.name === "customer_contact")?.pii?.category).toBe(
      "email",
    );
    expect(context.upstream).toEqual(
      expect.arrayContaining(["analytics.stg_organizations", "analytics.stg_users"]),
    );
  });

  it("returns downstream impact by entity name", async () => {
    const ir = await dbtIr();
    const impacts = getDownstreamImpactForEntity(ir, "stg_organizations", "plan_tier");
    expect(impacts.map((impact) => impact.entity)).toEqual(
      expect.arrayContaining(["analytics.dim_organizations", "analytics.fct_mrr", "exposure.mrr_dashboard"]),
    );
  });

  it("lists and filters PII columns", async () => {
    const ir = await dbtIr();
    const all = listPiiColumns(ir);
    expect(all.some((record) => record.column === "billing_email")).toBe(true);
    expect(all.some((record) => record.column === "customer_contact")).toBe(true);
    const filtered = listPiiColumns(ir, { table: "dim_organizations", category: "email" });
    expect(filtered).toEqual([
      expect.objectContaining({ entity: "analytics.dim_organizations", column: "customer_contact" }),
    ]);
  });

  it("ranks source-of-truth candidates by documentation and usage", async () => {
    const ir = await dbtIr();
    const ranked = findSourceOfTruth(ir, "organizations");
    expect(ranked.length).toBeGreaterThan(0);
    expect(ranked[0]!.entity).toContain("organizations");
    expect(ranked[0]!.score).toBeGreaterThan(0);
  });
});
