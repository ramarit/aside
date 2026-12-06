import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { syncRepository } from "../dist/index.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const fixturePaths = [
  "prisma-app",
  "drizzle-app",
  "supabase-app",
  "sanity-app",
  "contentful-app",
  "multi-source-app",
  "dbt-app",
];
const extraPaths = process.argv.slice(2);

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

async function benchSync(path, iterations = 3) {
  const timings = [];
  let tables = 0;
  for (let index = 0; index < iterations; index += 1) {
    const start = performance.now();
    const result = await syncRepository({ rootDir: path, write: false, noLlm: true });
    timings.push(performance.now() - start);
    tables = result.ir.tables.length;
  }
  return { median: median(timings), tables };
}

function benchCliStartup(iterations = 8) {
  const timings = [];
  for (let index = 0; index < iterations; index += 1) {
    const start = performance.now();
    execFileSync(process.execPath, [resolve(root, "dist", "cli.js"), "--version"], {
      stdio: "ignore",
    });
    timings.push(performance.now() - start);
  }
  return median(timings);
}

const startup = benchCliStartup();
console.log(`CLI cold start: ${startup.toFixed(1)} ms (median)\n`);
console.log("fixture                 entities   sync median");
console.log("------------------------------------------------");
for (const fixture of fixturePaths) {
  const result = await benchSync(resolve(root, "test", "fixtures", fixture));
  console.log(
    `${fixture.padEnd(23)} ${String(result.tables).padStart(8)} ${result.median.toFixed(1).padStart(12)} ms`,
  );
}

for (const path of extraPaths) {
  const result = await benchSync(resolve(path), 2);
  console.log(
    `${path.split("/").pop().padEnd(23)} ${String(result.tables).padStart(8)} ${result.median.toFixed(1).padStart(12)} ms`,
  );
}
