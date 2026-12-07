import { execFileSync, spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { metadataFromDiff } from "../action/scripts/diff-metadata.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const cli = join(root, "dist", "cli.js");
const metadataScript = join(root, "action", "scripts", "diff-metadata.mjs");
const enforceScript = join(root, "action", "scripts", "enforce.mjs");
const temp = await mkdtemp(join(tmpdir(), "aside-action-smoke-"));

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: temp,
    encoding: "utf8",
    ...options,
  });
}

function runOrThrow(command, args) {
  const result = run(command, args);
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.status}): ${result.stderr || result.stdout}`,
    );
  }
  return result;
}

function runAsides(args, env = {}) {
  return run(process.execPath, [cli, ...args], {
    env: { ...process.env, ...env },
  });
}

function parseOutputs(raw) {
  return Object.fromEntries(
    raw
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const separator = line.indexOf("=");
        return [line.slice(0, separator), line.slice(separator + 1)];
      }),
  );
}

try {
  await cp(join(root, "test", "fixtures", "supabase-app"), temp, { recursive: true });
  runOrThrow("git", ["init"]);
  runOrThrow("git", ["config", "user.name", "Aside Smoke Test"]);
  runOrThrow("git", ["config", "user.email", "smoke@example.com"]);
  runOrThrow("git", ["add", "."]);
  runOrThrow("git", ["commit", "-m", "initial schema"]);

  const commentPath = join(temp, "comment.md");
  const diffPath = join(temp, "diff.json");

  const clean = runAsides([
    "diff",
    "--base",
    "HEAD",
    "--format",
    "pr-comment",
    "--output",
    commentPath,
    "--json-output",
    diffPath,
    "--quiet",
  ]);
  if (clean.status !== 0) {
    throw new Error(`clean diff failed (${clean.status}): ${clean.stderr}`);
  }

  const cleanDiff = JSON.parse(await readFile(diffPath, "utf8"));
  if (cleanDiff.summary.total !== 0) {
    throw new Error(`expected no schema changes, got ${cleanDiff.summary.total}`);
  }
  if ((await readFile(commentPath, "utf8")).trim() !== "") {
    throw new Error("expected no PR comment for a clean diff");
  }

  const cleanMetadata = parseOutputs(
    runOrThrow(process.execPath, [metadataScript, diffPath]).stdout,
  );
  if (cleanMetadata["has-changes"] !== "false") {
    throw new Error(`expected has-changes=false, got ${cleanMetadata["has-changes"]}`);
  }
  const cleanEnforce = run(process.execPath, [enforceScript, diffPath], {
    env: { ...process.env, FAIL_ON_BREAKING: "true", FAIL_ON_PII: "true" },
  });
  if (cleanEnforce.status !== 0) {
    throw new Error(`clean guardrail failed: ${cleanEnforce.stderr}`);
  }

  await writeFile(
    join(temp, "supabase", "migrations", "20260101000001_breaking.sql"),
    [
      "ALTER TABLE users DROP COLUMN phone_number;",
      "ALTER TABLE users ADD COLUMN last_ip inet;",
      "",
    ].join("\n"),
    "utf8",
  );

  const changed = runAsides([
    "diff",
    "--base",
    "HEAD",
    "--format",
    "pr-comment",
    "--output",
    commentPath,
    "--json-output",
    diffPath,
    "--quiet",
  ]);
  if (changed.status !== 0) {
    throw new Error(`changed diff failed (${changed.status}): ${changed.stderr}`);
  }

  const diff = JSON.parse(await readFile(diffPath, "utf8"));
  const metadata = metadataFromDiff(diff);
  if (!metadata.hasChanges || metadata.breakingChanges < 1 || metadata.unclassifiedPii < 1) {
    throw new Error(
      `expected breaking + PII changes, got ${JSON.stringify(metadata)}`,
    );
  }

  const comment = await readFile(commentPath, "utf8");
  for (const expected of ["<!-- aside-schema-diff -->", "Breaking Changes", "New PII Detected"]) {
    if (!comment.includes(expected)) {
      throw new Error(`expected PR comment to include ${JSON.stringify(expected)}`);
    }
  }

  const changedMetadata = parseOutputs(
    runOrThrow(process.execPath, [metadataScript, diffPath]).stdout,
  );
  if (changedMetadata["has-changes"] !== "true") {
    throw new Error("expected has-changes=true for a changed diff");
  }
  if (Number(changedMetadata["breaking-changes"]) < 1) {
    throw new Error("expected at least one breaking change");
  }

  const advisory = run(process.execPath, [enforceScript, diffPath], {
    env: { ...process.env, FAIL_ON_BREAKING: "false", FAIL_ON_PII: "false" },
  });
  if (advisory.status !== 0) {
    throw new Error(`advisory guardrail should pass: ${advisory.stderr}`);
  }

  for (const env of [
    { FAIL_ON_BREAKING: "true", FAIL_ON_PII: "false" },
    { FAIL_ON_BREAKING: "false", FAIL_ON_PII: "true" },
  ]) {
    const guarded = run(process.execPath, [enforceScript, diffPath], {
      env: { ...process.env, ...env },
    });
    if (guarded.status !== 1) {
      throw new Error(`expected guardrail exit 1 for ${JSON.stringify(env)}, got ${guarded.status}`);
    }
  }

  console.log(
    `action smoke ok (${metadata.breakingChanges} breaking, ${metadata.unclassifiedPii} unclassified PII)`,
  );
} finally {
  await rm(temp, { recursive: true, force: true });
}
