#!/usr/bin/env node
import { metadataFromDiff, readDiffFile } from "./diff-metadata.mjs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function evaluateGuardrails(diff, options = {}) {
  const metadata = metadataFromDiff(diff);
  const failures = [];

  if (options.failOnBreaking && metadata.breakingChanges > 0) {
    failures.push(
      `${metadata.breakingChanges} breaking schema change${
        metadata.breakingChanges === 1 ? "" : "s"
      }`,
    );
  }
  if (options.failOnUnclassifiedPii && metadata.unclassifiedPii > 0) {
    failures.push(
      `${metadata.unclassifiedPii} new unclassified PII column${
        metadata.unclassifiedPii === 1 ? "" : "s"
      }`,
    );
  }

  return failures;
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
    console.error("Usage: node enforce.mjs <diff.json>");
    process.exit(2);
  }

  try {
    const diff = readDiffFile(path);
    const failures = evaluateGuardrails(diff, {
      failOnBreaking: process.env.FAIL_ON_BREAKING === "true",
      failOnUnclassifiedPii: process.env.FAIL_ON_PII === "true",
    });

    if (failures.length > 0) {
      console.error(`Aside schema guardrail failed: ${failures.join("; ")}.`);
      process.exit(1);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Could not evaluate Aside diff JSON: ${message}`);
    process.exit(2);
  }
}
