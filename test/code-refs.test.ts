import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { enrichCodeReferences } from "../src/enrich/code-refs.js";
import type { SchemaIR } from "../src/ir/types.js";
import { fixturePath, makeTempDir, cleanup } from "./helpers.js";

function irWithUsers(): SchemaIR {
  return {
    version: "1.0",
    generatedAt: new Date().toISOString(),
    sources: ["prisma"],
    enums: [],
    tables: [
      {
        name: "users",
        schema: "public",
        kind: "table",
        sourceType: "prisma",
        sourceFile: "schema.prisma",
        columns: [
          {
            name: "email",
            type: "text",
            nullable: false,
            isPrimaryKey: false,
            isUnique: false,
          },
        ],
        foreignKeys: [],
        indexes: [],
        codeReferences: [],
      },
    ],
  };
}

describe("code reference finder", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => cleanup(directory)));
  });

  it("finds application references in the Drizzle fixture and caps them", async () => {
    const rootDir = fixturePath("drizzle-app");
    const { loadConfig } = await import("../src/config.js");
    const { parseSchema } = await import("../src/parsers/index.js");
    const { config } = await loadConfig({ rootDir });
    const ir = await parseSchema({ rootDir, config });
    const stats = await enrichCodeReferences(ir, { rootDir, config });

    expect(stats.scannedFiles).toBeGreaterThan(0);
    const organizations = ir.tables.find((table) => table.name === "organizations")!;
    const users = ir.tables.find((table) => table.name === "users")!;
    expect(organizations.codeReferences.length).toBeGreaterThan(0);
    expect(users.codeReferences.length).toBeGreaterThan(0);
    expect(organizations.codeReferences.length).toBeLessThanOrEqual(10);
    expect(users.codeReferences.length).toBeLessThanOrEqual(10);
    expect(
      organizations.codeReferences.some((reference) =>
        reference.file.includes("src/services/billing.ts"),
      ),
    ).toBe(true);
    expect(organizations.codeReferences.every((reference) => reference.snippet.length <= 160)).toBe(true);
  });

  it("respects .gitignore", async () => {
    const rootDir = await makeTempDir();
    directories.push(rootDir);
    await writeFile(
      join(rootDir, ".gitignore"),
      "ignored.ts\nignored-dir/\n",
      "utf8",
    );
    await writeFile(join(rootDir, "ignored.ts"), "export const email = users.email;\n", "utf8");
    await mkdir(join(rootDir, "ignored-dir"), { recursive: true });
    await writeFile(
      join(rootDir, "ignored-dir", "also.ts"),
      "export const email = users.email;\n",
      "utf8",
    );
    await mkdir(join(rootDir, "api"), { recursive: true });
    await writeFile(
      join(rootDir, "api", "users.ts"),
      "export async function load() { return db.select({ email: users.email }); }\n",
      "utf8",
    );

    const ir = irWithUsers();
    const stats = await enrichCodeReferences(ir, { rootDir, config: defaultConfig() });
    expect(stats.references).toBeGreaterThan(0);
    expect(ir.tables[0]!.codeReferences.map((reference) => reference.file)).toEqual(["api/users.ts"]);
  });


  it("scans GROQ queries for Sanity field references", async () => {
    const rootDir = fixturePath("sanity-app");
    const { loadConfig } = await import("../src/config.js");
    const { parseSchema } = await import("../src/parsers/index.js");
    const { config } = await loadConfig({ rootDir });
    const ir = await parseSchema({ rootDir, config });
    await enrichCodeReferences(ir, { rootDir, config });

    const post = ir.tables.find((table) => table.name === "post")!;
    const author = ir.tables.find((table) => table.name === "author")!;
    expect(post.codeReferences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          file: "src/lib/posts.ts",
          line: 4,
          columnName: "status",
          kind: "read",
        }),
        expect.objectContaining({
          file: "src/lib/posts.ts",
          line: 6,
          columnName: "author",
          kind: "read",
        }),
      ]),
    );
    expect(author.codeReferences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          file: "src/lib/posts.ts",
          line: 6,
          columnName: "name",
          kind: "read",
        }),
      ]),
    );
    expect(post.codeReferences.every((reference) => !reference.file.startsWith("sanity/"))).toBe(true);
  });

  it("scans GraphQL queries for Contentful content types and fields", async () => {
    const rootDir = fixturePath("contentful-app");
    const { loadConfig } = await import("../src/config.js");
    const { parseSchema } = await import("../src/parsers/index.js");
    const { config } = await loadConfig({ rootDir });
    const ir = await parseSchema({ rootDir, config });
    await enrichCodeReferences(ir, { rootDir, config });

    const post = ir.tables.find((table) => table.name === "blogPost")!;
    expect(post.codeReferences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          file: "src/graphql/blog.graphql",
          line: 2,
          columnName: undefined,
          kind: "read",
        }),
        expect.objectContaining({
          file: "src/graphql/blog.graphql",
          line: 4,
          columnName: "title",
          kind: "read",
        }),
      ]),
    );
  });

  it("skips migration directories", async () => {
    const rootDir = await makeTempDir();
    directories.push(rootDir);
    await mkdir(join(rootDir, "migrations"), { recursive: true });
    await writeFile(
      join(rootDir, "migrations", "001.sql"),
      "SELECT email FROM users;\n",
      "utf8",
    );

    const ir = irWithUsers();
    await enrichCodeReferences(ir, { rootDir, config: defaultConfig() });
    expect(ir.tables[0]!.codeReferences).toEqual([]);
  });

  it("caps references at ten per table", async () => {
    const rootDir = await makeTempDir();
    directories.push(rootDir);
    await mkdir(join(rootDir, "api"), { recursive: true });
    for (let index = 0; index < 15; index += 1) {
      await writeFile(
        join(rootDir, "api", `file-${index}.ts`),
        `export const email${index} = users.email;\n`,
        "utf8",
      );
    }

    const ir = irWithUsers();
    await enrichCodeReferences(ir, { rootDir, config: defaultConfig() });
    expect(ir.tables[0]!.codeReferences).toHaveLength(10);
  });
});
