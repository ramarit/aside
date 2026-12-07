#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function metadataFromDiff(diff) {
  const summary = diff && typeof diff === "object" && diff.summary ? diff.summary : {};
  const changes = Array.isArray(diff?.changes) ? diff.changes : [];
  const total = Number.isFinite(summary.total) ? summary.total : changes.length;
  const breaking = Number.isFinite(summary.breaking)
    ? summary.breaking
    : changes.filter((change) => change?.severity === "breaking").length;
  const unclassifiedPii = Number.isFinite(diff?.unclassifiedPii)
    ? diff.unclassifiedPii
    : changes.filter((change) => change?.kind === "pii-added").length;

  return {
    hasChanges: total > 0,
    breakingChanges: breaking,
    unclassifiedPii,
  };
}

export function formatGithubOutputs(metadata) {
  return [
    `has-changes=${metadata.hasChanges}`,
    `breaking-changes=${metadata.breakingChanges}`,
    `unclassified-pii=${metadata.unclassifiedPii}`,
  ].join("\n");
}

export function readDiffFile(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function isMain() {
  return Boolean(
    process.argv[1] &&
      resolve(process.argv[1]) === fileURLToPath(import.meta.url),
  );
}

if (isMain()) {
  const path = process.argv[2] ?? process.env.DIFF_JSON;
  if (!path) {
    console.error("Usage: node diff-metadata.mjs <diff.json>");
    process.exit(2);
  }

  try {
    const metadata = metadataFromDiff(readDiffFile(path));
    process.stdout.write(`${formatGithubOutputs(metadata)}\n`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Could not read Aside diff JSON: ${message}`);
    process.exit(2);
  }
}
