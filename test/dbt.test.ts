import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { diffSchemas } from "../src/diff/engine.js";
import { classifyIrPii, propagateLineagePii } from "../src/enrich/pii.js";
import { computeDownstreamImpact } from "../src/lineage/impact.js";
import { computeCrossRepoImpact } from "../src/lineage/cross-repo.js";
import { syncDbtDescriptions } from "../src/dbt/schema-sync.js";
import { parseSchema } from "../src/parsers/index.js";
import { renderPrComment } from "../src/render/pr-comment.js";
import type { SchemaIR } from "../src/ir/types.js";
import { cleanup, copyFixture, fixturePath } from "./helpers.js";

async function parseDbtFixture(): Promise<SchemaIR> {
  const rootDir = fixturePath("dbt-app");
  const { config } = await loadConfig({ rootDir });
  const ir = await parseSchema({ rootDir, config });
  classifyIrPii(ir);
  propagateLineagePii(ir);
  return ir;
}

describe("Git-native dbt parser", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => cleanup(directory)));
  });

  it("parses sources, models, tests, enums, and lineage", async () => {
    const ir = await parseDbtFixture();
    expect(ir.sources).toEqual(["dbt"]);
    expect(ir.tables.map((table) => `${table.schema}.${table.name}`)).toEqual([
      "analytics.dim_organizations",
      "analytics.fct_mrr",
      "analytics.stg_organizations",
      "analytics.stg_users",
      "public.organizations",
      "public.users",
    ]);

    const source = ir.tables.find((table) => table.name === "organizations")!;
    expect(source).toMatchObject({ kind: "dbt_source", sourceType: "dbt", schema: "public" });
    expect(source.columns.find((column) => column.name === "plan_tier")?.enumName).toBe(
      "organizations_plan_tier",
    );

    const staging = ir.tables.find((table) => table.name === "stg_organizations")!;
    expect(staging).toMatchObject({
      kind: "dbt_model",
      materialization: "view",
      description: "Staged organizations.",
    });
    expect(staging.columns.find((column) => column.name === "plan_tier")).toMatchObject({
      type: "text",
      description: "Billing tier.",
      enumName: "organizations_plan_tier",
    });
    expect(staging.lineage).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          upstream: expect.objectContaining({ entity: "public.organizations" }),
          downstream: expect.objectContaining({ entity: "analytics.stg_organizations" }),
          kind: "dbt_source",
        }),
      ]),
    );
  });

  it("propagates PII through renamed ref() columns", async () => {
    const ir = await parseDbtFixture();
    const staging = ir.tables.find((table) => table.name === "stg_organizations")!;
    const dimension = ir.tables.find((table) => table.name === "dim_organizations")!;
    expect(staging.columns.find((column) => column.name === "billing_email")?.pii?.category).toBe(
      "email",
    );
    expect(dimension.columns.find((column) => column.name === "customer_contact")?.pii?.category).toBe(
      "email",
    );
  });

  it("traverses downstream marts and exposures", async () => {
    const ir = await parseDbtFixture();
    const impacts = computeDownstreamImpact(ir, "analytics.stg_organizations", "plan_tier");
    expect(impacts.map((impact) => `${impact.entity}.${impact.column ?? ""}`)).toEqual(
      expect.arrayContaining([
        "analytics.dim_organizations.plan_tier",
        "analytics.fct_mrr.plan_tier",
        "exposure.mrr_dashboard.",
      ]),
    );
  });

  it("computes cross-repo app-to-warehouse impact", async () => {
    const ir = await parseDbtFixture();
    const impacts = computeCrossRepoImpact("public.organizations", ir, "plan_tier");
    expect(impacts.some((impact) => impact.entity === "analytics.fct_mrr")).toBe(true);
    const mapped = computeCrossRepoImpact("public.organizations", ir, "plan_tier", [
      { from: "public.organizations", to: "public.organizations" },
    ]);
    expect(mapped.some((impact) => impact.entity === "exposure.mrr_dashboard")).toBe(true);
  });

  it("links an app database table to downstream dbt models in the same repo", async () => {
    const rootDir = await copyFixture("dbt-app");
    directories.push(rootDir);
    await writeFile(
      join(rootDir, "drizzle.config.ts"),
      'export default { schema: "./src/db/schema.ts", dialect: "postgresql" };',
      "utf8",
    );
    await mkdir(join(rootDir, "src", "db"), { recursive: true });
    await writeFile(
      join(rootDir, "src", "db", "schema.ts"),
      `import { pgTable, text, uuid } from "drizzle-orm/pg-core";
export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey(),
  planTier: text("plan_tier").notNull(),
  billingEmail: text("billing_email"),
});
`,
      "utf8",
    );

    const { config } = await loadConfig({ rootDir });
    const ir = await parseSchema({ rootDir, config });
    classifyIrPii(ir);
    propagateLineagePii(ir);
    expect(ir.sources).toEqual(["drizzle", "dbt"]);
    const organizations = ir.tables.find(
      (table) => table.schema === "public" && table.name === "organizations",
    )!;
    expect(organizations.sourceType).toBe("drizzle");
    expect(ir.tables.filter((table) => table.name === "organizations")).toHaveLength(1);
    expect(ir.tables.find((table) => table.name === "stg_organizations")?.columns.find((column) => column.name === "billing_email")?.pii?.category).toBe("email");

    const head = structuredClone(ir);
    head.tables.find((table) => table.schema === "public" && table.name === "organizations")!.columns =
      head.tables
        .find((table) => table.schema === "public" && table.name === "organizations")!
        .columns.filter((column) => column.name !== "plan_tier");
    const diff = diffSchemas(ir, head);
    const dropped = diff.changes.find((change) => change.kind === "column-dropped")!;
    expect(dropped.downstreamImpact?.some((impact) => impact.entity === "analytics.stg_organizations")).toBe(true);
    expect(renderPrComment(diff)).toContain("Downstream Warehouse Impact");
  });

  it("consumes manifest.json for extra refs and exposures", async () => {
    const rootDir = await copyFixture("dbt-app");
    directories.push(rootDir);
    await mkdir(join(rootDir, "target"), { recursive: true });
    await writeFile(
      join(rootDir, "target", "manifest.json"),
      JSON.stringify({
        nodes: {
          "model.analytics.fct_mrr": {
            resource_type: "model",
            name: "fct_mrr",
            original_file_path: "models/marts/fct_mrr.sql",
            depends_on: { nodes: ["model.analytics.dim_organizations", "model.analytics.stg_organizations"] },
            config: { materialized: "table" },
          },
        },
        exposures: {
          "exposure.analytics.manifest_dashboard": {
            name: "manifest_dashboard",
            description: "From manifest.",
            depends_on: { nodes: ["model.analytics.fct_mrr"] },
          },
        },
      }),
      "utf8",
    );
    const { config } = await loadConfig({ rootDir });
    const ir = await parseSchema({ rootDir, config });
    const fct = ir.tables.find((table) => table.name === "fct_mrr")!;
    expect(fct.lineage).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          upstream: expect.objectContaining({ entity: "analytics.stg_organizations" }),
          downstream: expect.objectContaining({ entity: "analytics.fct_mrr" }),
        }),
        expect.objectContaining({
          upstream: expect.objectContaining({ entity: "analytics.fct_mrr" }),
          downstream: expect.objectContaining({ entity: "exposure.manifest_dashboard" }),
        }),
      ]),
    );
  });

  it("writes missing dbt schema.yml descriptions without overwriting existing ones", async () => {
    const rootDir = await copyFixture("dbt-app");
    directories.push(rootDir);
    const schemaPath = join(rootDir, "models", "schema.yml");
    const original = await readFile(schemaPath, "utf8");
    await writeFile(
      schemaPath,
      original
        .replace("    description: Staged organizations.\n", "")
        .replace("        description: Billing tier.\n", ""),
      "utf8",
    );

    const { config } = await loadConfig({ rootDir });
    const ir = await parseSchema({ rootDir, config });
    const staging = ir.tables.find((table) => table.name === "stg_organizations")!;
    staging.description = "Generated staging description.";
    staging.columns.find((column) => column.name === "plan_tier")!.description =
      "Generated plan tier description.";

    const result = await syncDbtDescriptions(ir, { rootDir });
    expect(result.descriptionsAdded).toBe(2);
    expect(result.filesChanged).toBe(1);
    const updated = await readFile(schemaPath, "utf8");
    expect(updated).toContain("description: Generated staging description.");
    expect(updated).toContain("description: Generated plan tier description.");
    expect(updated).toContain("description: Organization dimension.");
    expect(updated).toContain("description: MRR mart.");
  });

  it("adds downstream impact to breaking diffs and PR comments", async () => {
    const base = await parseDbtFixture();
    const head = structuredClone(base);
    const staging = head.tables.find((table) => table.name === "stg_organizations")!;
    staging.columns = staging.columns.filter((column) => column.name !== "plan_tier");
    const diff = diffSchemas(base, head);
    const dropped = diff.changes.find(
      (change) => change.kind === "column-dropped" && change.column === "plan_tier",
    )!;
    expect(dropped.downstreamImpact).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entity: "analytics.dim_organizations", column: "plan_tier" }),
        expect.objectContaining({ entity: "analytics.fct_mrr", column: "plan_tier" }),
      ]),
    );
    const comment = renderPrComment(diff);
    expect(comment).toContain("### Downstream Warehouse Impact");
    expect(comment).toContain("analytics.dim_organizations.plan_tier");
  });
});
