import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli.js";
import { runGit } from "../src/util/git.js";
import { cleanup, copyFixture } from "./helpers.js";

async function committedFixture(): Promise<string> {
  const rootDir = await copyFixture("supabase-app");
  await runGit(rootDir, ["init"]);
  await runGit(rootDir, ["config", "user.name", "Test User"]);
  await runGit(rootDir, ["config", "user.email", "test@example.com"]);
  await runGit(rootDir, ["add", "."]);
  await runGit(rootDir, ["commit", "-m", "initial schema"]);
  return rootDir;
}

async function withCwd<T>(directory: string, run: () => Promise<T>): Promise<T> {
  const previous = process.cwd();
  process.chdir(directory);
  try {
    return await run();
  } finally {
    process.chdir(previous);
  }
}

describe("CLI guardrails", () => {
  const directories: string[] = [];
  let stderrWrite: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    stderrWrite = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  afterEach(async () => {
    stderrWrite.mockRestore();
    await Promise.all(directories.splice(0).map((directory) => cleanup(directory)));
  });

  it("returns 0 when a check has no schema changes", async () => {
    const rootDir = await committedFixture();
    directories.push(rootDir);

    const code = await withCwd(rootDir, () =>
      main(["node", "withaside", "check", "--base", "HEAD", "--quiet"]),
    );
    expect(code).toBe(0);
  });

  it("returns 1 for a breaking change when --fail-on-breaking is set", async () => {
    const rootDir = await committedFixture();
    directories.push(rootDir);
    await writeFile(
      join(rootDir, "supabase", "migrations", "20260101000001_drop_phone.sql"),
      "ALTER TABLE users DROP COLUMN phone_number;\n",
      "utf8",
    );

    const code = await withCwd(rootDir, () =>
      main([
        "node",
        "withaside",
        "check",
        "--base",
        "HEAD",
        "--fail-on-breaking",
        "--quiet",
      ]),
    );
    expect(code).toBe(1);
  });

  it("returns 0 for a breaking change when the guardrail is not enabled", async () => {
    const rootDir = await committedFixture();
    directories.push(rootDir);
    await writeFile(
      join(rootDir, "supabase", "migrations", "20260101000001_drop_phone.sql"),
      "ALTER TABLE users DROP COLUMN phone_number;\n",
      "utf8",
    );

    const code = await withCwd(rootDir, () =>
      main(["node", "withaside", "check", "--base", "HEAD", "--quiet"]),
    );
    expect(code).toBe(0);
  });

  it("returns 1 for new unclassified PII when enabled", async () => {
    const rootDir = await committedFixture();
    directories.push(rootDir);
    await writeFile(
      join(rootDir, "supabase", "migrations", "20260101000001_add_last_ip.sql"),
      "ALTER TABLE users ADD COLUMN last_ip inet;\n",
      "utf8",
    );

    const code = await withCwd(rootDir, () =>
      main([
        "node",
        "withaside",
        "check",
        "--base",
        "HEAD",
        "--fail-on-unclassified-pii",
        "--quiet",
      ]),
    );
    expect(code).toBe(1);
  });

  it("returns 2 for an invalid diff format", async () => {
    const rootDir = await committedFixture();
    directories.push(rootDir);

    const code = await withCwd(rootDir, () =>
      main(["node", "withaside", "diff", "--base", "HEAD", "--format", "nope", "--quiet"]),
    );
    expect(code).toBe(2);
  });
});
