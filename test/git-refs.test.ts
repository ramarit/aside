import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { diffRepository } from "../src/diff-repo.js";
import { runGit } from "../src/util/git.js";
import { cleanup, copyFixture, makeTempDir } from "./helpers.js";

async function commitFixture(name: string): Promise<string> {
  const rootDir = await copyFixture(name);
  await runGit(rootDir, ["init"]);
  await runGit(rootDir, ["config", "user.name", "Test User"]);
  await runGit(rootDir, ["config", "user.email", "test@example.com"]);
  await runGit(rootDir, ["add", "."]);
  await runGit(rootDir, ["commit", "-m", "initial schema"]);
  return rootDir;
}

const PII_MIGRATION = "ALTER TABLE users ADD COLUMN last_ip inet;\n";

describe("git refs and checkout shapes", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => cleanup(directory)));
  });

  it("diffs against a detached HEAD checkout", async () => {
    const rootDir = await commitFixture("supabase-app");
    directories.push(rootDir);
    await runGit(rootDir, ["checkout", "--detach", "HEAD"]);
    await writeFile(
      join(rootDir, "supabase", "migrations", "20260101000001_add_last_ip.sql"),
      PII_MIGRATION,
      "utf8",
    );

    const result = await diffRepository({ rootDir, baseRef: "HEAD" });
    expect(result.diff.changes.some((change) => change.kind === "pii-added")).toBe(true);
    expect(result.diff.unclassifiedPii).toBe(1);
  });

  it("diffs from a shallow clone with the base commit present", async () => {
    const origin = await commitFixture("supabase-app");
    directories.push(origin);
    const parent = await makeTempDir("aside-shallow-");
    directories.push(parent);
    const clone = join(parent, "clone");
    execFileSync("git", ["clone", "--depth", "1", `file://${origin}`, clone], {
      stdio: "ignore",
    });
    await writeFile(
      join(clone, "supabase", "migrations", "20260101000001_add_last_ip.sql"),
      PII_MIGRATION,
      "utf8",
    );

    const result = await diffRepository({ rootDir: clone, baseRef: "HEAD" });
    expect(result.diff.changes.some((change) => change.kind === "pii-added")).toBe(true);
    expect(result.diff.unclassifiedPii).toBe(1);
  });

  it("reports an unresolvable base ref clearly", async () => {
    const rootDir = await commitFixture("supabase-app");
    directories.push(rootDir);

    await expect(
      diffRepository({ rootDir, baseRef: "origin/does-not-exist" }),
    ).rejects.toThrow(/Could not resolve git ref/);
  });

  it("does not interpret a ref beginning with dashes as a git option", async () => {
    const rootDir = await commitFixture("supabase-app");
    directories.push(rootDir);

    await expect(diffRepository({ rootDir, baseRef: "--help" })).rejects.toThrow(
      /Could not resolve git ref/,
    );
  });

  it("handles a repository with no commits without creating a worktree", async () => {
    const rootDir = await makeTempDir("aside-empty-git-");
    directories.push(rootDir);
    await mkdir(rootDir, { recursive: true });
    await runGit(rootDir, ["init"]);

    await expect(diffRepository({ rootDir, baseRef: "HEAD" })).rejects.toThrow(
      /Could not resolve git ref/,
    );
  });
});
