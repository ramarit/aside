import { realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import fg from "fast-glob";
import { isDirectory, pathExists, readTextFileCapped } from "../util/fs.js";
import { assertRealFileInside, isPathInside } from "../util/paths.js";
import { toPosixPath } from "../util/strings.js";

export const PARSE_IGNORE_GLOBS = [
  "**/node_modules/**",
  "**/.git/**",
  "**/dist/**",
  "**/build/**",
  "**/.next/**",
  "**/.astro/**",
  "**/coverage/**",
  "**/.aside/**",
];

const DRIZZLE_CONFIG_NAMES = [
  "drizzle.config.ts",
  "drizzle.config.js",
  "drizzle.config.mjs",
  "drizzle.config.cjs",
];

const SANITY_CONFIG_NAMES = [
  "sanity.config.ts",
  "sanity.config.js",
  "sanity.config.mjs",
];

export function absolutePattern(rootDir: string, pattern: string): string {
  const absolute = toPosixPath(isAbsolute(pattern) ? pattern : resolve(rootDir, pattern));
  if (!isPathInside(rootDir, absolute)) {
    throw new Error(`Schema path must stay inside the repository: ${pattern}`);
  }
  return absolute;
}

export async function expandFilePathPattern(
  rootDir: string,
  pattern: string,
  options: { extension?: string; extensions?: string[] } = {},
): Promise<string[]> {
  const absolute = absolutePattern(rootDir, pattern);
  if (await pathExists(absolute)) {
    if (await isDirectory(absolute)) {
      const extensions = options.extensions?.length
        ? options.extensions
        : [options.extension ?? "*"];
      const glob = extensions.length === 1
        ? `${toPosixPath(absolute)}/**/*.${extensions[0]}`
        : `${toPosixPath(absolute)}/**/*.{${extensions.join(",")}}`;
      const matches = await fg(glob, {
        absolute: true,
        onlyFiles: true,
        followSymbolicLinks: false,
        ignore: PARSE_IGNORE_GLOBS,
      });
      return filterRealFiles(rootDir, matches);
    }
    return [absolute];
  }

  const matches = await fg(absolute, {
    absolute: true,
    onlyFiles: true,
    followSymbolicLinks: false,
    ignore: PARSE_IGNORE_GLOBS,
  });
  return filterRealFiles(rootDir, matches);
}

async function filterRealFiles(rootDir: string, files: string[]): Promise<string[]> {
  const root = await realpath(rootDir);
  const output: string[] = [];
  for (const file of files) {
    try {
      const real = await realpath(file);
      if (isPathInside(root, real)) output.push(file);
    } catch {
      // Skip broken or unreadable links.
    }
  }
  return output.sort();
}

export async function findPrismaSchemaFiles(
  rootDir: string,
  configuredPath = "prisma/schema.prisma",
): Promise<string[]> {
  const direct = await expandFilePathPattern(rootDir, configuredPath, { extension: "prisma" });
  if (direct.length > 0) return expandPrismaFolderFiles(direct, rootDir);

  // A configured non-default path that does not exist should be an explicit
  // miss, not a silent fallback to some unrelated schema.
  if (configuredPath !== "prisma/schema.prisma") return [];

  const matches = await fg("**/schema.prisma", {
    cwd: rootDir,
    absolute: true,
    onlyFiles: true,
    followSymbolicLinks: false,
    ignore: PARSE_IGNORE_GLOBS,
  });
  return expandPrismaFolderFiles(await filterRealFiles(rootDir, matches), rootDir);
}

/** Prisma supports a folder of .prisma files alongside schema.prisma. */
async function expandPrismaFolderFiles(files: string[], rootDir: string): Promise<string[]> {
  const all = new Set<string>(files);
  for (const file of files) {
    const directory = file.slice(0, Math.max(0, file.lastIndexOf("/")));
    const matches = await fg(`${toPosixPath(directory)}/*.prisma`, {
      absolute: true,
      onlyFiles: true,
      followSymbolicLinks: false,
      ignore: PARSE_IGNORE_GLOBS,
    });
    for (const match of matches) all.add(match);
  }
  return filterRealFiles(rootDir, [...all]);
}

export async function findDrizzleConfig(rootDir: string): Promise<string | undefined> {
  for (const name of DRIZZLE_CONFIG_NAMES) {
    const candidate = join(rootDir, name);
    if (await pathExists(candidate)) return candidate;
  }
  return undefined;
}

export async function readDrizzleSchemaPatterns(
  rootDir: string,
  configFile?: string,
): Promise<string[]> {
  const file = configFile ?? (await findDrizzleConfig(rootDir));
  if (!file) return [];
  await assertRealFileInside(rootDir, file);
  const text = await readTextFileCapped(file, 5 * 1024 * 1024);
  if (!text) return [];
  const match = text.match(/schema\s*:\s*(\[[\s\S]*?\]|["'`][^"'`]+["'`])/);
  if (!match?.[1]) return [];
  return [...match[1].matchAll(/["'`]([^"'`]+)["'`]/g)].map((item) => item[1]!);
}

export async function findDrizzleSchemaFiles(
  rootDir: string,
  configuredPath = "src/db/schema.ts",
): Promise<string[]> {
  const direct = await expandFilePathPattern(rootDir, configuredPath, { extension: "ts" });
  if (direct.length > 0) return direct;

  const patterns = await readDrizzleSchemaPatterns(rootDir);
  const fromConfig: string[] = [];
  for (const pattern of patterns) {
    fromConfig.push(...(await expandFilePathPattern(rootDir, pattern, { extension: "ts" })));
  }
  if (fromConfig.length > 0) return [...new Set(fromConfig)].sort();

  // Common drizzle-kit layouts when no readable config exists.
  for (const fallback of [
    "src/db/schema",
    "src/db/schema.ts",
    "src/schema.ts",
    "db/schema.ts",
    "drizzle/schema.ts",
  ]) {
    const matches = await expandFilePathPattern(rootDir, fallback, { extension: "ts" });
    if (matches.length > 0) return matches;
  }
  return [];
}

export async function findMigrationFiles(
  rootDir: string,
  configuredPath = "supabase/migrations",
): Promise<string[]> {
  const direct = await expandFilePathPattern(rootDir, configuredPath, { extension: "sql" });
  if (direct.length > 0) return direct.filter((file) => file.endsWith(".sql")).sort();

  if (configuredPath === "supabase/migrations") {
    for (const fallback of ["migrations", "db/migrations"]) {
      const matches = await expandFilePathPattern(rootDir, fallback, { extension: "sql" });
      const sql = matches.filter((file) => file.endsWith(".sql")).sort();
      if (sql.length > 0) return sql;
    }
  }
  return [];
}

export async function findDrizzleConfigCandidate(rootDir: string): Promise<string | undefined> {
  return findDrizzleConfig(rootDir);
}

export async function listCandidateMigrationDirs(rootDir: string): Promise<string[]> {
  const dirs: string[] = [];
  for (const candidate of ["supabase/migrations", "migrations", "db/migrations"]) {
    const absolute = resolve(rootDir, candidate);
    if (await isDirectory(absolute)) {
      const files = await fg(`${toPosixPath(absolute)}/**/*.sql`, {
        absolute: true,
        onlyFiles: true,
        ignore: PARSE_IGNORE_GLOBS,
      });
      if (files.length > 0) dirs.push(candidate);
    }
  }
  return dirs;
}

export async function findSanityConfig(rootDir: string): Promise<string | undefined> {
  for (const name of SANITY_CONFIG_NAMES) {
    const candidate = join(rootDir, name);
    if (await pathExists(candidate)) return candidate;
  }
  return undefined;
}

export async function findSanitySchemaFiles(
  rootDir: string,
  configuredPath = "sanity/schemaTypes",
): Promise<string[]> {
  const direct = await expandFilePathPattern(rootDir, configuredPath, {
    extensions: ["ts", "js"],
  });
  if (direct.length > 0) return direct;

  for (const fallback of ["sanity/schemaTypes", "schemaTypes"]) {
    const matches = await expandFilePathPattern(rootDir, fallback, {
      extensions: ["ts", "js"],
    });
    if (matches.length > 0) return matches;
  }

  const config = await findSanityConfig(rootDir);
  if (config) {
    const configDir = config.slice(0, Math.max(0, config.lastIndexOf("/")));
    for (const candidate of [`${configDir}/schemaTypes`, `${configDir}/schemas`]) {
      const matches = await expandFilePathPattern(rootDir, candidate, {
        extensions: ["ts", "js"],
      });
      if (matches.length > 0) return matches;
    }

    // Follow relative imports from sanity.config.*; schema types are often
    // re-exported from a non-standard directory.
    const { loadTsProject } = await import("./ts-project.js");
    const project = await loadTsProject([config], rootDir);
    const imported = project
      .getSourceFiles()
      .filter((sourceFile) => /\bdefine(?:Type|Field)\s*\(/.test(sourceFile.getText()))
      .map((sourceFile) => sourceFile.getFilePath())
      .sort();
    if (imported.length > 0) return imported;
  }

  const matches = await fg("**/schemaTypes/**/*.{ts,js}", {
    cwd: rootDir,
    absolute: true,
    onlyFiles: true,
    followSymbolicLinks: false,
    ignore: PARSE_IGNORE_GLOBS,
  });
  return filterRealFiles(rootDir, matches);
}

export async function findDbtFiles(
  rootDir: string,
  configuredPath = "dbt_project.yml",
): Promise<string[]> {
  const direct = await expandFilePathPattern(rootDir, configuredPath);
  if (direct.length > 0) return direct;

  for (const fallback of ["dbt_project.yml", "**/dbt_project.yml"]) {
    const matches = await expandFilePathPattern(rootDir, fallback);
    if (matches.length > 0) return matches;
  }
  return [];
}

export async function findContentfulFiles(
  rootDir: string,
  configuredPath = "contentful/schema.json",
): Promise<string[]> {
  const direct = await expandFilePathPattern(rootDir, configuredPath, {
    extensions: ["json", "ts", "js", "mjs", "cjs"],
  });
  if (direct.length > 0) return direct;

  const candidates = new Set<string>();
  for (const path of [
    "contentful/schema.json",
    "contentful-export*.json",
    "contentful/migrations",
  ]) {
    const matches = await expandFilePathPattern(rootDir, path, {
      extensions: ["json", "ts", "js", "mjs", "cjs"],
    });
    for (const match of matches) candidates.add(match);
  }
  return filterRealFiles(rootDir, [...candidates]);
}
