import { describe, expect, it } from "vitest";
import { diffSchemas } from "../src/diff/engine.js";
import {
  emptySchemaIR,
  type CodeReference,
  type ColumnDef,
  type EnumDef,
  type SchemaIR,
  type TableDef,
} from "../src/ir/types.js";
import { renderPrComment } from "../src/render/pr-comment.js";

function column(name: string, type: string, options: Partial<ColumnDef> = {}): ColumnDef {
  return {
    name,
    type,
    nullable: false,
    isPrimaryKey: false,
    isUnique: false,
    ...options,
  };
}

function table(name: string, columns: ColumnDef[], options: Partial<TableDef> = {}): TableDef {
  return {
    name,
    schema: "public",
    kind: "table",
    sourceType: "prisma",
    sourceFile: "schema.prisma",
    columns,
    foreignKeys: [],
    indexes: [],
    codeReferences: [],
    ...options,
  };
}

function ir(tables: TableDef[], enums: EnumDef[] = []): SchemaIR {
  return {
    ...emptySchemaIR(["prisma"], "2026-01-01T00:00:00.000Z"),
    tables,
    enums,
  };
}

function changesOf(diff: ReturnType<typeof diffSchemas>) {
  return diff.changes.map((change) => ({
    kind: change.kind,
    severity: change.severity,
    table: change.table,
    column: change.column,
  }));
}

describe("deterministic diff", () => {
  it("detects a column rename without a separate drop/add", () => {
    const base = ir([table("users", [column("id", "uuid", { isPrimaryKey: true }), column("email", "text")])]);
    const head = ir([table("users", [column("id", "uuid", { isPrimaryKey: true }), column("email_address", "text")])]);
    const diff = diffSchemas(base, head);
    expect(changesOf(diff)).toEqual([
      { kind: "column-renamed", severity: "breaking", table: "users", column: "email_address" },
    ]);
    expect(diff.changes[0]?.message).toBe("Column renamed from email to email_address (text)");
  });

  it("classifies incompatible and compatible type changes", () => {
    const base = ir([
      table("users", [column("age", "text"), column("code", "varchar(50)")]),
    ]);
    const head = ir([
      table("users", [column("age", "int4"), column("code", "varchar(100)")]),
    ]);
    const diff = diffSchemas(base, head);
    expect(diff.changes.find((change) => change.column === "age")).toMatchObject({
      kind: "column-type-changed",
      severity: "breaking",
    });
    expect(diff.changes.find((change) => change.column === "code")).toMatchObject({
      kind: "column-type-changed-compatibly",
      severity: "info",
    });
  });

  it("flags tightening nullability only when there is no default", () => {
    const base = ir([
      table("users", [column("a", "text", { nullable: true }), column("b", "text", { nullable: true })]),
    ]);
    const head = ir([
      table("users", [
        column("a", "text", { nullable: false }),
        column("b", "text", { nullable: false, defaultValue: "''" }),
      ]),
    ]);
    const diff = diffSchemas(base, head);
    expect(diff.changes.find((change) => change.column === "a")).toMatchObject({
      kind: "column-nullability-tightened",
      severity: "breaking",
    });
    expect(diff.changes.find((change) => change.column === "b")).toMatchObject({
      kind: "column-nullability-tightened",
      severity: "warning",
    });
  });

  it("classifies new columns by nullability and default", () => {
    const base = ir([table("users", [column("id", "uuid")])]);
    const head = ir([
      table("users", [
        column("id", "uuid"),
        column("safe", "text", { nullable: true }),
        column("defaulted", "text", { nullable: false, defaultValue: "''" }),
        column("dangerous", "text", { nullable: false }),
      ]),
    ]);
    const diff = diffSchemas(base, head);
    expect(diff.changes.find((change) => change.column === "safe")?.severity).toBe("info");
    expect(diff.changes.find((change) => change.column === "defaulted")).toMatchObject({
      kind: "column-added-not-null-with-default",
      severity: "warning",
    });
    expect(diff.changes.find((change) => change.column === "dangerous")).toMatchObject({
      kind: "column-added-not-null",
      severity: "breaking",
    });
  });

  it("detects enum value removals as breaking and additions as info", () => {
    const baseEnum: EnumDef = {
      name: "plan_tier",
      schema: "public",
      values: ["FREE", "PRO", "ENTERPRISE"],
      sourceFile: "schema.prisma",
    };
    const headEnum: EnumDef = {
      ...baseEnum,
      values: ["FREE", "PRO", "SCALE"],
    };
    const diff = diffSchemas(ir([], [baseEnum]), ir([], [headEnum]));
    expect(diff.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "enum-value-removed", severity: "breaking", before: "ENTERPRISE" }),
        expect.objectContaining({ kind: "enum-value-added", severity: "info", after: "SCALE" }),
      ]),
    );
  });

  it("warns on new unclassified PII and respects acknowledgements", () => {
    const base = ir([table("users", [column("email", "text")])]);
    const head = ir([
      table("users", [
        column("email", "text", {
          pii: {
            category: "email",
            confidence: "high",
            source: "rule",
            classified: false,
          },
        }),
      ]),
    ]);
    expect(diffSchemas(base, head).changes).toEqual([
      expect.objectContaining({
        kind: "pii-added",
        severity: "warning",
        pii: expect.objectContaining({ category: "email" }),
      }),
    ]);

    const classified = ir([
      table("users", [
        column("email", "text", {
          pii: {
            category: "email",
            confidence: "high",
            source: "manual",
            classified: true,
          },
        }),
      ]),
    ]);
    expect(diffSchemas(base, classified).changes).toEqual([]);
  });

  it("warns about new PII on a newly added table", () => {
    const base = ir([]);
    const head = ir([
      table("contacts", [
        column("email", "text", {
          pii: {
            category: "email",
            confidence: "high",
            source: "rule",
            classified: false,
          },
        }),
      ]),
    ]);
    const diff = diffSchemas(base, head);
    expect(diff.changes.map((change) => change.kind)).toEqual(["pii-added", "table-added"]);
    expect(diff.unclassifiedPii).toBe(1);
  });

  it("attaches only matching code references to breaking changes", () => {
    const references: CodeReference[] = [
      { file: "src/api/users.ts", line: 10, columnName: "email", snippet: "select email", kind: "read" },
      { file: "src/api/users.ts", line: 20, columnName: "legacy", snippet: "select legacy", kind: "read" },
      { file: "src/api/users.ts", line: 30, snippet: "select * from users", kind: "read" },
    ];
    const base = ir([table("users", [column("email", "text"), column("legacy", "text")], { codeReferences: references })]);
    const head = ir([table("users", [column("email", "int4")], { codeReferences: references })]);
    const diff = diffSchemas(base, head);
    const typeChange = diff.changes.find((change) => change.kind === "column-type-changed")!;
    const dropped = diff.changes.find((change) => change.kind === "column-dropped")!;
    expect(typeChange.codeReferences.map((reference) => reference.line)).toEqual([10]);
    expect(dropped.codeReferences.map((reference) => reference.line)).toEqual([20]);
  });

  it("adds breaking, warning, and info changes with stable ordering", () => {
    const base = ir([
      table("a", [column("id", "uuid")]),
      table("users", [column("id", "uuid"), column("legacy", "text")]),
    ]);
    const head = ir([
      table("a", [column("id", "uuid"), column("value", "text", { nullable: true })]),
      table("users", [
        column("id", "uuid"),
        column("email", "varchar", {
          nullable: true,
          pii: {
            category: "email",
            confidence: "high",
            source: "rule",
            classified: false,
          },
        }),
      ]),
      table("new_table", [column("id", "uuid")]),
    ]);
    const diff = diffSchemas(base, head);
    expect(diff.summary.breaking).toBe(1);
    expect(diff.summary.warning).toBe(1);
    expect(diff.summary.info).toBe(3);
    expect(diff.changes.map((change) => change.severity)).toEqual([
      "breaking",
      "warning",
      "info",
      "info",
      "info",
    ]);
  });
});

describe("PR comment renderer", () => {
  it("returns an empty string when nothing changed", () => {
    const empty = diffSchemas(ir([]), ir([]));
    expect(renderPrComment(empty)).toBe("");
  });

  it("renders an idempotent marker, breaking changes, and PII", () => {
    const base = ir([table("users", [column("legacy", "text")])]);
    const head = ir([
      table("users", [
        column("phone_number", "varchar", {
          nullable: true,
          pii: {
            category: "phone",
            confidence: "high",
            source: "rule",
            classified: false,
          },
        }),
      ]),
    ]);
    const comment = renderPrComment(diffSchemas(base, head));
    expect(comment).toContain("<!-- aside-schema-diff -->");
    expect(comment).toContain("### Breaking Changes (1)");
    expect(comment).toContain("users.legacy");
    expect(comment).toContain("### New PII Detected (1)");
    expect(comment).toContain("(varchar, nullable)");
    expect(comment).toContain("classified as `phone`");
    expect(comment).toContain("`npx withaside sync`");
  });
});
