import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { classifyIrPii } from "../src/enrich/pii.js";
import { parseSchema } from "../src/parsers/index.js";
import type { SchemaIR } from "../src/ir/types.js";
import { fixturePath } from "./helpers.js";

async function parseFixture(name: string): Promise<SchemaIR> {
  const rootDir = fixturePath(name);
  const { config } = await loadConfig({ rootDir });
  const ir = await parseSchema({ rootDir, config });
  classifyIrPii(ir);
  return ir;
}

function comparable(ir: SchemaIR) {
  return {
    enums: ir.enums
      .map((value) => ({
        name: value.name,
        schema: value.schema,
        values: value.values,
      }))
      .sort((a, b) => `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`)),
    tables: ir.tables
      .map((table) => ({
        name: table.name,
        schema: table.schema,
        description: table.description,
        columns: table.columns.map((column) => ({
          name: column.name,
          type: column.type,
          nullable: column.nullable,
          isPrimaryKey: column.isPrimaryKey,
          isUnique: column.isUnique,
          defaultValue: column.defaultValue,
          enumName: column.enumName,
          pii: column.pii?.category,
        })),
        foreignKeys: table.foreignKeys
          .map((foreignKey) => ({
            columns: foreignKey.columns,
            referencedTable: foreignKey.referencedTable,
            referencedColumns: foreignKey.referencedColumns,
            onDelete: foreignKey.onDelete,
          }))
          .sort((a, b) => a.columns.join(",").localeCompare(b.columns.join(","))),
        indexes: table.indexes
          .map((index) => ({
            name: index.name,
            columns: index.columns,
            unique: index.unique,
          }))
          .sort((a, b) => `${a.name}.${a.columns.join(",")}`.localeCompare(`${b.name}.${b.columns.join(",")}`)),
      }))
      .sort((a, b) => `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`)),
  };
}

describe("parsers", () => {
  it("parses Prisma with mapped tables, columns, enums, FKs, and defaults", async () => {
    const ir = await parseFixture("prisma-app");
    expect(ir.sources).toEqual(["prisma"]);
    expect(ir.tables.map((table) => table.name)).toEqual(["organizations", "users"]);
    expect(ir.enums).toEqual([
      {
        name: "plan_tier",
        schema: "public",
        values: ["FREE", "PRO", "ENTERPRISE"],
        sourceFile: "prisma/schema.prisma",
        sourceLine: 1,
      },
    ]);

    const organizations = ir.tables.find((table) => table.name === "organizations")!;
    expect(organizations.description).toBe("Core tenant workspace entity.");
    expect(organizations.columns.map((column) => column.name)).toEqual([
      "id",
      "name",
      "plan_tier",
      "billing_email",
      "created_at",
    ]);
    expect(organizations.columns[2]).toMatchObject({
      type: "plan_tier",
      enumName: "plan_tier",
      defaultValue: "'FREE'",
      nullable: false,
    });

    const users = ir.tables.find((table) => table.name === "users")!;
    expect(users.columns.find((column) => column.name === "email")).toMatchObject({
      isUnique: true,
      type: "text",
    });
    expect(users.columns.find((column) => column.name === "organization_id")).toMatchObject({
      type: "uuid",
      nullable: false,
    });
    expect(users.foreignKeys).toEqual([
      {
        columns: ["organization_id"],
        referencedTable: "organizations",
        referencedColumns: ["id"],
        onDelete: "cascade",
      },
    ]);
    expect(users.indexes).toEqual([
      {
        name: "users_organization_id_idx",
        columns: ["organization_id"],
        unique: false,
      },
    ]);
  });

  it("parses Drizzle chains and table-level index callbacks", async () => {
    const ir = await parseFixture("drizzle-app");
    expect(ir.sources).toEqual(["drizzle"]);
    expect(ir.tables.map((table) => table.name)).toEqual(["organizations", "users"]);
    const users = ir.tables.find((table) => table.name === "users")!;
    expect(users.columns.map((column) => column.name)).toEqual([
      "id",
      "organization_id",
      "email",
      "phone_number",
      "created_at",
    ]);
    expect(users.columns.find((column) => column.name === "organization_id")).toMatchObject({
      type: "uuid",
      nullable: false,
    });
    expect(users.foreignKeys[0]).toMatchObject({
      columns: ["organization_id"],
      referencedTable: "organizations",
      referencedColumns: ["id"],
      onDelete: "cascade",
    });
    expect(users.indexes[0]).toMatchObject({
      name: "users_organization_id_idx",
      columns: ["organization_id"],
      unique: false,
    });
  });

  it("parses SQL migrations in order, including alters and comments", async () => {
    const ir = await parseFixture("supabase-app");
    expect(ir.sources).toEqual(["sql-migrations"]);
    expect(ir.tables.map((table) => table.name)).toEqual(["organizations", "users"]);
    const users = ir.tables.find((table) => table.name === "users")!;
    expect(users.columns.find((column) => column.name === "email")).toMatchObject({
      isUnique: true,
      nullable: false,
    });
    expect(users.foreignKeys[0]).toMatchObject({
      columns: ["organization_id"],
      referencedTable: "organizations",
      referencedColumns: ["id"],
      onDelete: "cascade",
    });
    expect(users.indexes[0]).toMatchObject({
      name: "users_organization_id_idx",
      columns: ["organization_id"],
      unique: false,
    });
  });

  it("parses a Prisma schema folder with sibling .prisma files", async () => {
    const ir = await parseFixture("prisma-folder-app");
    expect(ir.sources).toEqual(["prisma"]);
    expect(ir.tables).toHaveLength(1);
    expect(ir.tables[0]).toMatchObject({ name: "users", schema: "public", kind: "table" });
    expect(ir.tables[0]!.columns.map((column) => column.name)).toEqual(["id", "email"]);
  });

  it("produces equivalent normalized IR for equivalent Prisma, Drizzle, and SQL schemas", async () => {
    const [prisma, drizzle, sql] = await Promise.all([
      parseFixture("prisma-app"),
      parseFixture("drizzle-app"),
      parseFixture("supabase-app"),
    ]);
    expect(comparable(prisma)).toEqual(comparable(drizzle));
    expect(comparable(prisma)).toEqual(comparable(sql));
  });

  it("applies SQL rename/add/drop/enum operations and survives unsupported statements", async () => {
    const ir = await parseFixture("sql-alter-app");
    const users = ir.tables.find((table) => table.name === "users")!;
    expect(users.description).toBe("Application users.");
    expect(users.columns.map((column) => column.name)).toEqual([
      "id",
      "email_address",
      "phone_number",
      "status",
      "ignored",
    ]);
    expect(users.columns.find((column) => column.name === "email_address")).toMatchObject({
      type: "text",
      nullable: false,
    });
    expect(users.columns.find((column) => column.name === "status")).toMatchObject({
      type: "status",
      enumName: "status",
      defaultValue: "'active'",
    });
    expect(users.columns.find((column) => column.name === "phone_number")?.type).toBe("text");
    expect(users.indexes).toEqual([
      {
        name: "users_email_idx",
        columns: ["email_address"],
        unique: true,
      },
    ]);
    expect(ir.enums.find((value) => value.name === "status")?.values).toEqual([
      "active",
      "disabled",
      "invited",
    ]);
  });

  it("reads Drizzle relations() helper foreign keys", async () => {
    const ir = await parseFixture("drizzle-relations-app");
    const posts = ir.tables.find((table) => table.name === "posts")!;
    expect(posts.foreignKeys).toEqual([
      {
        columns: ["author_id"],
        referencedTable: "users",
        referencedColumns: ["id"],
        onDelete: undefined,
      },
    ]);
  });


  it("parses Sanity documents, object fields, references, and option enums", async () => {
    const ir = await parseFixture("sanity-app");
    expect(ir.sources).toEqual(["sanity"]);
    const post = ir.tables.find((table) => table.name === "post")!;
    expect(post).toMatchObject({
      schema: "sanity",
      kind: "document",
      sourceType: "sanity",
      description: "Editorial blog post.",
    });
    expect(post.columns.find((column) => column.name === "title")).toMatchObject({
      type: "string",
      nullable: false,
      description: "Title",
    });
    expect(post.columns.find((column) => column.name === "status")).toMatchObject({
      enumName: "post_status",
      nullable: true,
    });
    expect(post.columns.find((column) => column.name === "author")).toMatchObject({
      type: "reference",
    });
    expect(post.columns.find((column) => column.name === "email")?.pii?.category).toBe("email");
    expect(post.foreignKeys).toEqual([
      {
        columns: ["author"],
        referencedTable: "sanity.author",
        referencedColumns: ["_id"],
      },
    ]);
    expect(ir.enums).toEqual([
      {
        name: "post_status",
        schema: "sanity",
        values: ["draft", "published", "archived"],
        sourceFile: "sanity/schemaTypes/post.ts",
        sourceLine: 20,
      },
    ]);
  });

  it("parses Contentful JSON exports, links, arrays, and validation enums", async () => {
    const ir = await parseFixture("contentful-app");
    expect(ir.sources).toEqual(["contentful"]);
    const post = ir.tables.find((table) => table.name === "blogPost")!;
    expect(post).toMatchObject({
      schema: "contentful",
      kind: "content_type",
      sourceType: "contentful",
      description: "Editorial content.",
    });
    expect(post.columns.find((column) => column.name === "title")).toMatchObject({
      type: "symbol",
      nullable: false,
    });
    expect(post.columns.find((column) => column.name === "body")?.type).toBe("richtext");
    expect(post.columns.find((column) => column.name === "tags")?.type).toBe("array<symbol>");
    expect(post.columns.find((column) => column.name === "related")?.type).toBe("array<link>");
    expect(post.columns.find((column) => column.name === "status")?.enumName).toBe("blogPost_status");
    expect(post.foreignKeys).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          columns: ["author"],
          referencedTable: "contentful.author",
          referencedColumns: ["sys.id"],
        }),
        expect.objectContaining({
          columns: ["related"],
          referencedTable: "contentful.blogPost",
          referencedColumns: ["sys.id"],
        }),
      ]),
    );
    expect(ir.tables.find((table) => table.name === "author")?.columns.find((column) => column.name === "email")?.pii?.category).toBe("email");
  });

  it("parses contentful-migration scripts", async () => {
    const ir = await parseFixture("contentful-migration-app");
    expect(ir.sources).toEqual(["contentful"]);
    const post = ir.tables.find((table) => table.name === "blogPost")!;
    expect(post.description).toBe("Editorial content.");
    expect(post.columns.find((column) => column.name === "title")).toMatchObject({
      type: "symbol",
      nullable: false,
      description: "Title",
    });
    expect(post.columns.find((column) => column.name === "status")).toMatchObject({
      enumName: "blogPost_status",
    });
    expect(post.columns.find((column) => column.name === "author")).toMatchObject({
      type: "link<entry>",
    });
    expect(post.foreignKeys).toEqual([
      {
        columns: ["author"],
        referencedTable: "contentful.author",
        referencedColumns: ["sys.id"],
      },
    ]);
  });

  it("merges CMS sources with a single primary database source", async () => {
    const ir = await parseFixture("multi-source-app");
    expect(ir.sources).toEqual(["drizzle", "sanity", "contentful"]);
    expect(ir.tables.map((table) => `${table.schema}.${table.name}`)).toEqual([
      "contentful.callout",
      "public.users",
      "sanity.note",
    ]);
    expect(ir.tables.find((table) => table.name === "users")?.sourceType).toBe("drizzle");
    expect(ir.tables.find((table) => table.name === "note")?.kind).toBe("document");
    expect(ir.tables.find((table) => table.name === "callout")?.kind).toBe("content_type");
  });

  it("detects deterministic PII in all three parsers", async () => {
    for (const name of ["prisma-app", "drizzle-app", "supabase-app"]) {
      const ir = await parseFixture(name);
      const columns = ir.tables.flatMap((table) =>
        table.columns.map((column) => [column.name, column.pii?.category]),
      );
      expect(Object.fromEntries(columns)).toMatchObject({
        billing_email: "email",
        email: "email",
        phone_number: "phone",
      });
    }
  });
});
