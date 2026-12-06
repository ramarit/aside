import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const temp = await mkdtemp(join(tmpdir(), "aside-package-smoke-"));
let tarballPath;

try {
  const tarball = execFileSync("npm", ["pack", "--silent"], { cwd: root, encoding: "utf8" })
    .trim()
    .split("\n")
    .pop();
  if (!tarball) throw new Error("npm pack did not produce a tarball");
  tarballPath = join(root, tarball);

  const project = join(temp, "project");
  await cp(join(root, "test", "fixtures", "prisma-app"), project, { recursive: true });
  execFileSync("npm", ["init", "-y"], { cwd: project, stdio: "ignore" });
  execFileSync("npm", ["install", "--silent", tarballPath], { cwd: project });

  const bin = join(
    project,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "withaside.cmd" : "withaside",
  );
  const version = execFileSync(bin, ["--version"], { cwd: project, encoding: "utf8" }).trim();
  if (!/^\d+\.\d+\.\d+/.test(version)) throw new Error(`Unexpected version: ${version}`);

  execFileSync(bin, ["init", "--yes", "--no-llm"], { cwd: project });
  const schema = JSON.parse(await readFile(join(project, ".aside", "schema.json"), "utf8"));
  if (!Array.isArray(schema.tables) || schema.tables.length === 0) {
    throw new Error("Packed CLI did not generate schema tables");
  }

  console.log(`package smoke ok (${version}, ${schema.tables.length} tables)`);
} finally {
  await rm(temp, { recursive: true, force: true });
  if (tarballPath) await rm(tarballPath, { force: true });
}
