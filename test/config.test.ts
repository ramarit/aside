import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultConfig, loadConfig, saveConfig } from "../src/config.js";
import { detectSources } from "../src/detect.js";
import { applyOverrides } from "../src/enrich/overrides.js";
import type { SchemaIR } from "../src/ir/types.js";
import { cleanup, fixturePath, makeTempDir } from "./helpers.js";

function usersIr(): SchemaIR {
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
        description: "Parser description.",
        columns: [
          {
            name: "email",
            type: "text",
            nullable: false,
            isPrimaryKey: false,
            isUnique: false,
            description: "Parser email.",
          },
          {
            name: "phone_number",
            type: "text",
            nullable: true,
            isPrimaryKey: false,
            isUnique: false,
            pii: {
              category: "phone",
              confidence: "high",
              source: "rule",
              classified: false,
            },
          },
        ],
        foreignKeys: [],
        indexes: [],
        codeReferences: [],
      },
    ],
  };
}

describe("config", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => cleanup(directory)));
  });

  it("returns defaults when aside.config.json is absent", async () => {
    const rootDir = await makeTempDir();
    directories.push(rootDir);
    const loaded = await loadConfig({ rootDir });
    expect(loaded.exists).toBe(false);
    expect(loaded.config).toEqual(defaultConfig());
  });

  it("loads and validates overrides", async () => {
    const rootDir = await makeTempDir();
    directories.push(rootDir);
    await writeFile(
      join(rootDir, "aside.config.json"),
      JSON.stringify({
        $schema: "https://raw.githubusercontent.com/ramarit/aside/main/schema/config.v1.json",
        source: "prisma",
        paths: { prisma: "db/schema.prisma" },
        output: { markdown: "docs/SCHEMA.md", json: ".aside/schema.json" },
        llm: { enabled: false, provider: "openai", model: "gpt-test" },
        overrides: {
          tables: { users: { owner: "@platform-team", description: "Core accounts." } },
          columns: {
            "users.phone_number": { pii: { category: "phone", classified: true } },
          },
        },
      }),
      "utf8",
    );
    const loaded = await loadConfig({ rootDir });
    expect(loaded.exists).toBe(true);
    expect(loaded.config.source).toBe("prisma");
    expect(loaded.config.paths.prisma).toBe("db/schema.prisma");
    expect(loaded.config.paths.drizzle).toBe("src/db/schema.ts");
    expect(loaded.config.output.markdown).toBe("docs/SCHEMA.md");
    expect(loaded.config.llm).toEqual({ enabled: false, provider: "openai", model: "gpt-test" });
    expect(loaded.config.overrides.tables.users?.owner).toBe("@platform-team");
  });

  it("accepts expanded and local LLM providers", async () => {
    const rootDir = await makeTempDir();
    directories.push(rootDir);
    await writeFile(
      join(rootDir, "aside.config.json"),
      JSON.stringify({ llm: { provider: "ollama", model: "qwen2.5-coder:7b" } }),
      "utf8",
    );
    const loaded = await loadConfig({ rootDir });
    expect(loaded.config.llm.provider).toBe("ollama");
    expect(loaded.config.llm.model).toBe("qwen2.5-coder:7b");
  });

  it("reports invalid config values", async () => {
    const rootDir = await makeTempDir();
    directories.push(rootDir);
    await writeFile(
      join(rootDir, "aside.config.json"),
      JSON.stringify({ source: "mysql", overrides: { columns: { x: { pii: { category: "nope" } } } } }),
      "utf8",
    );
    await expect(loadConfig({ rootDir })).rejects.toThrow(/Invalid Aside config/);
  });

  it("round-trips through saveConfig", async () => {
    const rootDir = await makeTempDir();
    directories.push(rootDir);
    const config = defaultConfig();
    config.source = "drizzle";
    config.overrides.tables.users = { owner: "@team" };
    await saveConfig(config, join(rootDir, "aside.config.json"));
    const loaded = await loadConfig({ rootDir });
    expect(loaded.config).toEqual(config);
  });

  it("detects sources in priority order", async () => {
    const prisma = await detectSources(fixturePath("prisma-app"));
    expect(prisma.map((candidate) => candidate.source)).toEqual(["prisma"]);
    const drizzle = await detectSources(fixturePath("drizzle-app"));
    expect(drizzle.map((candidate) => candidate.source)).toEqual(["drizzle"]);
    const sql = await detectSources(fixturePath("supabase-app"));
    expect(sql.map((candidate) => candidate.source)).toEqual(["sql-migrations"]);
    const sanity = await detectSources(fixturePath("sanity-app"));
    expect(sanity.map((candidate) => candidate.source)).toEqual(["sanity"]);
    const contentful = await detectSources(fixturePath("contentful-app"));
    expect(contentful.map((candidate) => candidate.source)).toEqual(["contentful"]);
    const dbt = await detectSources(fixturePath("dbt-app"));
    expect(dbt.map((candidate) => candidate.source)).toEqual(["dbt"]);
    const multi = await detectSources(fixturePath("multi-source-app"));
    expect(multi.map((candidate) => candidate.source)).toEqual([
      "drizzle",
      "sql-migrations",
      "sanity",
      "contentful",
    ]);
  });
});

describe("manual overrides", () => {
  it("applies table and column overrides last", () => {
    const ir = usersIr();
    const config = defaultConfig();
    config.overrides.tables.users = {
      owner: "@platform-team",
      description: "Core accounts.",
    };
    config.overrides.columns["users.email"] = { description: "Login email." };
    config.overrides.columns["users.phone_number"] = {
      pii: { category: "phone", classified: true },
    };
    const stats = applyOverrides(ir, config);
    expect(stats).toMatchObject({ tables: 1, columns: 2, unmatched: [] });
    const table = ir.tables[0]!;
    expect(table.owner).toBe("@platform-team");
    expect(table.description).toBe("Core accounts.");
    expect(table.columns[0]!.description).toBe("Login email.");
    expect(table.columns[1]!.pii).toEqual({
      category: "phone",
      confidence: "high",
      source: "manual",
      classified: true,
    });
  });
});
