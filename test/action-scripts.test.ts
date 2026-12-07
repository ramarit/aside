import { execFileSync, spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, makeTempDir } from "./helpers.js";

const metadataScript = fileURLToPath(
  new URL("../action/scripts/diff-metadata.mjs", import.meta.url),
);
const enforceScript = fileURLToPath(
  new URL("../action/scripts/enforce.mjs", import.meta.url),
);

describe("GitHub Action scripts", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => cleanup(directory)));
  });

  async function writeDiff(diff: unknown): Promise<string> {
    const directory = await makeTempDir("aside-action-");
    directories.push(directory);
    const path = join(directory, "diff.json");
    await writeFile(path, JSON.stringify(diff), "utf8");
    return path;
  }

  function metadataFor(path: string): string {
    return execFileSync(process.execPath, [metadataScript, path], {
      encoding: "utf8",
    });
  }

  function enforce(path: string, env: NodeJS.ProcessEnv = {}) {
    return spawnSync(process.execPath, [enforceScript, path], {
      encoding: "utf8",
      env: { ...process.env, ...env },
    });
  }

  it("writes the GitHub output values from the diff summary", async () => {
    const path = await writeDiff({
      summary: { total: 3, breaking: 2, warning: 1, info: 0 },
      unclassifiedPii: 4,
      changes: [],
    });

    expect(metadataFor(path)).toBe(
      "has-changes=true\nbreaking-changes=2\nunclassified-pii=4\n",
    );
  });

  it("falls back to change counts when summary fields are absent", async () => {
    const path = await writeDiff({
      changes: [
        { kind: "column-added", severity: "info" },
        { kind: "pii-added", severity: "warning" },
      ],
    });

    expect(metadataFor(path)).toBe(
      "has-changes=true\nbreaking-changes=0\nunclassified-pii=1\n",
    );
  });

  it("reports no changes for an empty diff", async () => {
    const path = await writeDiff({
      summary: { total: 0, breaking: 0, warning: 0, info: 0 },
      changes: [],
    });

    expect(metadataFor(path)).toBe(
      "has-changes=false\nbreaking-changes=0\nunclassified-pii=0\n",
    );
  });

  it("does not fail when guardrails are disabled", async () => {
    const path = await writeDiff({
      summary: { total: 1, breaking: 1, warning: 0, info: 0 },
      unclassifiedPii: 1,
      changes: [],
    });

    const result = enforce(path);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });

  it("fails on breaking changes when enabled", async () => {
    const path = await writeDiff({
      summary: { total: 2, breaking: 2, warning: 0, info: 0 },
      unclassifiedPii: 0,
      changes: [],
    });

    const result = enforce(path, { FAIL_ON_BREAKING: "true" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("2 breaking schema changes");
  });

  it("fails on new unclassified PII when enabled", async () => {
    const path = await writeDiff({
      summary: { total: 1, breaking: 0, warning: 1, info: 0 },
      unclassifiedPii: 2,
      changes: [],
    });

    const result = enforce(path, { FAIL_ON_PII: "true" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("2 new unclassified PII columns");
  });

  it("reports both guardrail failures together", async () => {
    const path = await writeDiff({
      summary: { total: 2, breaking: 1, warning: 1, info: 0 },
      unclassifiedPii: 1,
      changes: [],
    });

    const result = enforce(path, { FAIL_ON_BREAKING: "true", FAIL_ON_PII: "true" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("1 breaking schema change;");
    expect(result.stderr).toContain("1 new unclassified PII column.");
  });

  it("exits 2 for malformed diff JSON", async () => {
    const directory = await makeTempDir("aside-action-");
    directories.push(directory);
    const path = join(directory, "diff.json");
    await writeFile(path, "{not json", "utf8");

    const result = enforce(path);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Could not evaluate Aside diff JSON");
  });
});
