import { cp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { diffSchemas } from "../src/diff/engine.js";
import { syncRepository } from "../src/sync.js";
import { emptySchemaIR, type SchemaIR } from "../src/ir/types.js";
import { parseSchema } from "../src/parsers/index.js";
import { renderPrComment } from "../src/render/pr-comment.js";
import { stableStringify } from "../src/util/strings.js";
import { cleanup, fixturePath, makeTempDir } from "./helpers.js";

async function copyFixtureTo(parent: string, name: string): Promise<string> {
  const root = join(parent, "repo");
  await cp(fixturePath(name), root, { recursive: true });
  return root;
}

describe("security hardening", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => cleanup(directory)));
  });

  it("rejects config paths outside the repository", async () => {
    const rootDir = await makeTempDir();
    directories.push(rootDir);
    await expect(
      loadConfig({ rootDir, configPath: "../outside.json" }),
    ).rejects.toThrow(/inside the repository/);
  });

  it("rejects output paths outside the repository", async () => {
    const parent = await makeTempDir();
    directories.push(parent);
    const rootDir = await copyFixtureTo(parent, "prisma-app");
    await writeFile(
      join(rootDir, "aside.config.json"),
      JSON.stringify({
        source: "prisma",
        output: { markdown: "../escaped.md", json: ".aside/schema.json" },
      }),
      "utf8",
    );
    await expect(syncRepository({ rootDir, noLlm: true })).rejects.toThrow(/inside the repository/);
    await expect(readFile(join(parent, "escaped.md"), "utf8")).rejects.toThrow();
  });

  it("rejects schema paths outside the repository", async () => {
    const parent = await makeTempDir();
    directories.push(parent);
    const rootDir = await copyFixtureTo(parent, "prisma-app");
    await writeFile(
      join(rootDir, "aside.config.json"),
      JSON.stringify({
        source: "prisma",
        paths: { prisma: "../outside.prisma" },
      }),
      "utf8",
    );
    await expect(syncRepository({ rootDir, noLlm: true })).rejects.toThrow(/inside the repository/);
  });

  it("rejects dbt model paths outside the repository", async () => {
    const rootDir = await makeTempDir();
    directories.push(rootDir);
    await cp(fixturePath("dbt-app"), rootDir, { recursive: true });
    await writeFile(
      join(rootDir, "dbt_project.yml"),
      'name: analytics\nmodel-paths: ["../outside"]\ntarget-path: "target"\n',
      "utf8",
    );
    const { config } = await loadConfig({ rootDir });
    await expect(parseSchema({ rootDir, config })).rejects.toThrow(/dbt model path/);
  });

  it("rejects writes through a symlinked output directory", async () => {
    const parent = await makeTempDir();
    directories.push(parent);
    const rootDir = await copyFixtureTo(parent, "prisma-app");
    const outside = join(parent, "outside");
    await mkdir(outside, { recursive: true });
    await symlink(outside, join(rootDir, ".aside"));
    await expect(syncRepository({ rootDir, noLlm: true })).rejects.toThrow(/outside the repository/);
    await expect(readFile(join(outside, "schema.json"), "utf8")).rejects.toThrow();
  });

  it("escapes HTML from schema names and change messages in PR comments", () => {
    const base = emptySchemaIR(["prisma"]);
    base.tables = [
      {
        name: "users<script>",
        schema: "public",
        kind: "table",
        sourceType: "prisma",
        sourceFile: "schema.prisma",
        columns: [],
        foreignKeys: [],
        indexes: [],
        codeReferences: [],
      },
    ];
    const head: SchemaIR = {
      ...emptySchemaIR(["prisma"]),
      tables: [
        {
          name: "users<script>",
          schema: "public",
          kind: "table",
          sourceType: "prisma",
          sourceFile: "schema.prisma",
          columns: [
            {
              name: "email<img>",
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
    const comment = renderPrComment(diffSchemas(base, head));
    expect(comment).not.toContain("<script>");
    expect(comment).not.toContain("<img>");
    expect(comment).toContain("&lt;script&gt;");
    expect(comment).toContain("&lt;img&gt;");
  });

  it("does not prototype-pollute through stableStringify", () => {
    const payload = JSON.parse('{"__proto__":{"polluted":"yes"},"safe":1}') as unknown;
    stableStringify(payload);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
