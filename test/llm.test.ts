import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { createLlmClient, enrichWithLlm } from "../src/llm/client.js";
import { cachePathForOutput } from "../src/llm/cache.js";
import type { SchemaIR } from "../src/ir/types.js";
import { cleanup, makeTempDir } from "./helpers.js";

function llmIr(): SchemaIR {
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
          {
            name: "phone",
            type: "text",
            nullable: true,
            isPrimaryKey: false,
            isUnique: false,
          },
        ],
        foreignKeys: [],
        indexes: [],
        codeReferences: [
          {
            file: "src/api/users.ts",
            line: 4,
            columnName: "email",
            snippet: "select email from users",
            kind: "read",
          },
        ],
      },
    ],
  };
}

function fakeOpenAi(content: unknown): { fetchImpl: typeof fetch; calls: () => number } {
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(content) } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  return { fetchImpl, calls: () => calls };
}

describe("LLM enrichment", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => cleanup(directory)));
  });

  it("is disabled without an API key", async () => {
    const client = await createLlmClient({
      config: defaultConfig(),
      env: {},
    });
    expect(client).toBeUndefined();
  });

  it("caches by content hash and makes zero calls when unchanged", async () => {
    const rootDir = await makeTempDir();
    directories.push(rootDir);
    const config = defaultConfig();
    const ir = llmIr();
    const fake = fakeOpenAi({
      tableDescription: "Authenticated application users.",
      columns: {
        email: { description: "Primary login email.", pii: { category: "email", confidence: "medium" } },
        phone: { description: "Optional contact phone.", pii: { category: "phone", confidence: "medium" } },
      },
    });

    const first = await enrichWithLlm(ir, {
      rootDir,
      config,
      env: { OPENAI_API_KEY: "test-key" },
      fetchImpl: fake.fetchImpl,
    });
    expect(first).toMatchObject({ enabled: true, provider: "openai", calls: 1, cacheHits: 0 });
    expect(ir.tables[0]!.description).toBe("Authenticated application users.");
    expect(ir.tables[0]!.columns[0]!.description).toBe("Primary login email.");
    expect(ir.tables[0]!.columns[0]!.pii).toMatchObject({
      category: "email",
      source: "llm",
      classified: false,
    });

    const cacheFile = cachePathForOutput(rootDir, config.output.json);
    const cache = JSON.parse(await readFile(cacheFile, "utf8")) as { entries: Record<string, unknown> };
    expect(Object.keys(cache.entries)).toHaveLength(1);

    const secondIr = llmIr();
    let calls = 0;
    const second = await enrichWithLlm(secondIr, {
      rootDir,
      config,
      env: { OPENAI_API_KEY: "test-key" },
      fetchImpl: (async () => {
        calls += 1;
        throw new Error("cache should prevent this call");
      }) as typeof fetch,
    });
    expect(calls).toBe(0);
    expect(second.cacheHits).toBe(1);
    expect(second.calls).toBe(0);
    expect(secondIr.tables[0]!.description).toBe("Authenticated application users.");
    expect(secondIr.tables[0]!.columns[1]!.pii?.category).toBe("phone");
  });

  it("does not call the LLM with --no-llm", async () => {
    const rootDir = await makeTempDir();
    directories.push(rootDir);
    const fake = fakeOpenAi({ tableDescription: "Should not apply." });
    const ir = llmIr();
    const result = await enrichWithLlm(ir, {
      rootDir,
      config: defaultConfig(),
      noLlm: true,
      env: { OPENAI_API_KEY: "test-key" },
      fetchImpl: fake.fetchImpl,
    });
    expect(result).toMatchObject({ enabled: false, calls: 0 });
    expect(fake.calls()).toBe(0);
    expect(ir.tables[0]!.description).toBeUndefined();
  });

  it("invalidates the cache when the table definition changes", async () => {
    const rootDir = await makeTempDir();
    directories.push(rootDir);
    const config = defaultConfig();
    const firstFake = fakeOpenAi({
      tableDescription: "Users.",
      columns: { email: { description: "Email." } },
    });
    const firstIr = llmIr();
    await enrichWithLlm(firstIr, {
      rootDir,
      config,
      env: { OPENAI_API_KEY: "test-key" },
      fetchImpl: firstFake.fetchImpl,
    });
    expect(firstFake.calls()).toBe(1);

    const secondIr = llmIr();
    secondIr.tables[0]!.columns[0]!.type = "varchar(320)";
    const secondFake = fakeOpenAi({
      tableDescription: "Users with a wider email.",
      columns: { email: { description: "Email." } },
    });
    const second = await enrichWithLlm(secondIr, {
      rootDir,
      config,
      env: { OPENAI_API_KEY: "test-key" },
      fetchImpl: secondFake.fetchImpl,
    });
    expect(secondFake.calls()).toBe(1);
    expect(second.cacheHits).toBe(0);
  });
});
