import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initRepository } from "../src/init.js";
import { syncRepository } from "../src/sync.js";
import { diffRepository } from "../src/diff-repo.js";
import { runGit } from "../src/util/git.js";
import { cleanup, copyFixture, makeTempDir } from "./helpers.js";

const MIGRATION = `CREATE TYPE plan_tier AS ENUM ('FREE', 'PRO', 'ENTERPRISE');

CREATE TABLE organizations (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  plan_tier plan_tier NOT NULL DEFAULT 'FREE',
  billing_email text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email text NOT NULL UNIQUE,
  phone_number text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX users_organization_id_idx ON users (organization_id);
`;

describe("sync pipeline", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => cleanup(directory)));
  });

  it("writes SCHEMA.md and .aside/schema.json and avoids metadata churn", async () => {
    const rootDir = await copyFixture("supabase-app");
    directories.push(rootDir);
    const first = await syncRepository({ rootDir, noLlm: true });
    const markdown = await readFile(join(rootDir, "SCHEMA.md"), "utf8");
    const schemaJson = await readFile(join(rootDir, ".aside/schema.json"), "utf8");
    expect(markdown).toContain("# Database Schema");
    expect(markdown).toContain("## users");
    expect(markdown).toContain("PII Columns: 3");
    expect(JSON.parse(schemaJson).tables).toHaveLength(2);

    const second = await syncRepository({ rootDir, noLlm: true });
    const secondSchemaJson = await readFile(join(rootDir, ".aside/schema.json"), "utf8");
    expect(secondSchemaJson).toBe(schemaJson);
    expect(second.ir.generatedAt).toBe(first.ir.generatedAt);
  });

  it("initializes a repo with config, outputs, and a cache ignore rule", async () => {
    const rootDir = await copyFixture("prisma-app");
    directories.push(rootDir);
    const result = await initRepository({
      rootDir,
      yes: true,
      noLlm: true,
      interactive: false,
    });
    expect(result.configCreated).toBe(true);
    const config = JSON.parse(await readFile(join(rootDir, "aside.config.json"), "utf8"));
    expect(config.source).toBe("prisma");
    expect(config.paths.prisma).toBe("prisma/schema.prisma");
    expect(config.overrides).toEqual({ tables: {}, columns: {} });
    const gitignore = await readFile(join(rootDir, ".gitignore"), "utf8");
    expect(gitignore).toContain(".aside/cache.json");
    const markdown = await readFile(join(rootDir, "SCHEMA.md"), "utf8");
    expect(markdown).toContain("## organizations");
    expect(await readFile(join(rootDir, ".aside/schema.json"), "utf8")).toContain(
      '"sources": [',
    );
  });

  it("initializes multi-source repos with auto mode and all CMS path hints", async () => {
    const rootDir = await copyFixture("multi-source-app");
    directories.push(rootDir);
    const result = await initRepository({
      rootDir,
      yes: true,
      noLlm: true,
      interactive: false,
    });
    expect(result.sources).toEqual(["drizzle", "sanity", "contentful"]);
    const config = JSON.parse(await readFile(join(rootDir, "aside.config.json"), "utf8"));
    expect(config.source).toBe("auto");
    expect(config.paths.sanity).toBe("sanity/schemaTypes");
    expect(config.paths.contentful).toBe("contentful/schema.json");
    const schema = JSON.parse(await readFile(join(rootDir, ".aside/schema.json"), "utf8"));
    expect(schema.sources).toEqual(["drizzle", "sanity", "contentful"]);
    const markdown = await readFile(join(rootDir, "SCHEMA.md"), "utf8");
    expect(markdown).toContain("Sources:");
    expect(markdown).toContain("Sanity");
    expect(markdown).toContain("Contentful");
    expect(markdown).toContain("## sanity.note");
    expect(markdown).toContain("## contentful.callout");
  });

  it("does not overwrite an existing config without --force", async () => {
    const rootDir = await copyFixture("prisma-app");
    directories.push(rootDir);
    await writeFile(
      join(rootDir, "aside.config.json"),
      JSON.stringify({ source: "prisma", llm: { enabled: false } }),
      "utf8",
    );
    const result = await initRepository({ rootDir, yes: true, noLlm: true, interactive: false });
    expect(result.configCreated).toBe(false);
    const config = JSON.parse(await readFile(join(rootDir, "aside.config.json"), "utf8"));
    expect(config.llm.enabled).toBe(false);
  });
});

describe("diff pipeline", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => cleanup(directory)));
  });

  it("compares a git base ref against the working tree", async () => {
    const rootDir = await makeTempDir("aside-diff-");
    directories.push(rootDir);
    await mkdir(join(rootDir, "supabase", "migrations"), { recursive: true });
    await writeFile(join(rootDir, "supabase", "migrations", "001_init.sql"), MIGRATION, "utf8");
    await runGit(rootDir, ["init"]);
    await runGit(rootDir, ["config", "user.name", "Test User"]);
    await runGit(rootDir, ["config", "user.email", "test@example.com"]);
    await runGit(rootDir, ["add", "."]);
    await runGit(rootDir, ["commit", "-m", "initial schema"]);

    await writeFile(
      join(rootDir, "supabase", "migrations", "002_add_last_ip.sql"),
      "ALTER TABLE users ADD COLUMN last_ip inet;\n",
      "utf8",
    );
    await mkdir(join(rootDir, "src", "api"), { recursive: true });
    await writeFile(
      join(rootDir, "src", "api", "users.ts"),
      "export const lastIp = users.last_ip;\n",
      "utf8",
    );

    const result = await diffRepository({ rootDir, baseRef: "HEAD", headRef: undefined });
    expect(result.diff.summary.breaking).toBe(0);
    expect(result.diff.changes.map((change) => change.kind)).toEqual(["pii-added", "column-added"]);
    expect(result.diff.unclassifiedPii).toBe(1);
    expect(result.diff.schemaFiles).toEqual(["supabase/migrations/002_add_last_ip.sql"]);
    const pii = result.diff.changes.find((change) => change.kind === "pii-added")!;
    expect(pii).toMatchObject({
      table: "users",
      column: "last_ip",
      pii: { category: "ip_or_device" },
    });
    expect(pii.codeReferences.some((reference) => reference.file === "src/api/users.ts")).toBe(true);
  });
});
