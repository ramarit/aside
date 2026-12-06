import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { checkContentfulDrift } from "../src/contentful-drift.js";
import { parseContentful } from "../src/parsers/contentful.js";
import type { SchemaIR } from "../src/ir/types.js";
import { isContentfulLiveEnabled } from "../src/util/contentful.js";
import { cleanup, makeTempDir } from "./helpers.js";

const LIVE_ITEMS = [
  {
    sys: { id: "blogPost" },
    name: "Blog Post",
    fields: [
      { id: "title", name: "Title", type: "Symbol", required: true },
      { id: "subtitle", name: "Subtitle", type: "Symbol" },
    ],
  },
];

function fakeResponse(items: unknown[] = LIVE_ITEMS): { fetchImpl: typeof fetch; calls: () => number } {
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ items, total: items.length, skip: 0, limit: 1000 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return { fetchImpl, calls: () => calls };
}

function committedSnapshot(): SchemaIR {
  return {
    version: "1.0",
    generatedAt: "2026-01-01T00:00:00.000Z",
    sources: ["contentful"],
    enums: [],
    tables: [
      {
        name: "blogPost",
        schema: "contentful",
        kind: "content_type",
        sourceType: "contentful",
        sourceFile: "contentful/schema.json",
        description: "Editorial content.",
        columns: [
          {
            name: "title",
            type: "symbol",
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

describe("Contentful live mode", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => cleanup(directory)));
  });

  it("fetches content types from the read-only Space API", async () => {
    const fake = fakeResponse();
    const result = await parseContentful({
      rootDir: "/tmp",
      files: [],
      config: defaultConfig(),
      live: true,
      env: {
        CONTENTFUL_SPACE_ID: "space-id",
        CONTENTFUL_MANAGEMENT_TOKEN: "read-only-token",
      },
      fetchImpl: fake.fetchImpl,
    });
    expect(fake.calls()).toBe(1);
    expect(result.tables).toHaveLength(1);
    expect(result.tables[0]).toMatchObject({
      name: "blogPost",
      schema: "contentful",
      kind: "content_type",
      sourceType: "contentful",
      sourceFile: "contentful-live",
    });
    expect(result.tables[0]!.columns.map((column) => column.name)).toEqual(["title", "subtitle"]);
  });

  it("requires credentials for live mode", async () => {
    await expect(
      parseContentful({
        rootDir: "/tmp",
        files: [],
        config: defaultConfig(),
        live: true,
        env: {},
        fetchImpl: fakeResponse().fetchImpl,
      }),
    ).rejects.toThrow(/CONTENTFUL_SPACE_ID/);
  });

  it("diffs the live model against the committed snapshot", async () => {
    const rootDir = await makeTempDir("aside-contentful-");
    directories.push(rootDir);
    await mkdir(join(rootDir, ".aside"), { recursive: true });
    await writeFile(
      join(rootDir, ".aside", "schema.json"),
      `${JSON.stringify(committedSnapshot(), null, 2)}\n`,
      "utf8",
    );
    await mkdir(join(rootDir, "src", "graphql"), { recursive: true });
    await writeFile(
      join(rootDir, "src", "graphql", "blog.graphql"),
      "query { blogPostCollection { items { subtitle } } }\n",
      "utf8",
    );

    const fake = fakeResponse();
    const drift = await checkContentfulDrift({
      rootDir,
      env: {
        CONTENTFUL_SPACE_ID: "space-id",
        CONTENTFUL_DELIVERY_TOKEN: "delivery-token",
      },
      fetchImpl: fake.fetchImpl,
    });

    expect(fake.calls()).toBe(1);
    expect(drift.live.tables[0]!.columns.map((column) => column.name)).toEqual(["title", "subtitle"]);
    const added = drift.diff.changes.find(
      (change) => change.kind === "column-added" && change.column === "subtitle",
    );
    expect(added).toMatchObject({
      severity: "info",
      table: "contentful.blogPost",
    });
    expect(added?.codeReferences.some((reference) => reference.file === "src/graphql/blog.graphql")).toBe(
      true,
    );
  });

  it("recognizes flag and environment opt-in", () => {
    expect(isContentfulLiveEnabled(true, {})).toBe(true);
    expect(isContentfulLiveEnabled(undefined, { CONTENTFUL_LIVE: "true" })).toBe(true);
    expect(isContentfulLiveEnabled(undefined, { CONTENTFUL_LIVE: "0" })).toBe(false);
    expect(isContentfulLiveEnabled(false, { CONTENTFUL_LIVE: "true" })).toBe(false);
  });
});
