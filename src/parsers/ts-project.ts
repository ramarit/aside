import { realpath, stat } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { Project, type SourceFile } from "ts-morph";
import { toPosixPath } from "../util/strings.js";
import { isPathInside } from "../util/paths.js";

/**
 * Load a set of TypeScript/JavaScript entry files plus their relative imports.
 * Shared by the Drizzle and Sanity parsers; no type checking, just syntax.
 */
export async function loadTsProject(entryFiles: string[], rootDir?: string): Promise<Project> {
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    compilerOptions: { allowJs: true },
  });
  const added = new Set<string>();
  const queue = [...entryFiles].sort();
  const realRoot = rootDir ? await realpath(resolve(rootDir)) : undefined;

  while (queue.length > 0) {
    const file = queue.shift()!;
    const absolute = resolve(file);
    if (rootDir && !isPathInside(rootDir, absolute)) continue;
    if (realRoot) {
      try {
        if (!isPathInside(realRoot, await realpath(absolute))) continue;
      } catch {
        continue;
      }
    }
    if (added.has(absolute)) continue;
    added.add(absolute);
    let sourceFile: SourceFile;
    try {
      sourceFile = project.addSourceFileAtPath(absolute);
    } catch {
      continue;
    }

    for (const declaration of sourceFile.getImportDeclarations()) {
      const specifier = declaration.getModuleSpecifierValue();
      if (!specifier.startsWith(".")) continue;
      const imported = await resolveLocalImport(absolute, specifier, rootDir, realRoot);
      if (imported && !added.has(imported)) queue.push(imported);
    }
  }

  return project;
}

async function resolveLocalImport(
  fromFile: string,
  specifier: string,
  rootDir?: string,
  realRoot?: string,
): Promise<string | undefined> {
  const base = resolve(fromFile, "..", specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    `${base}.mjs`,
    `${base}.cjs`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
    join(base, "index.js"),
  ];

  // NodeNext-style imports reference .js while the source is .ts.
  const extension = extname(base);
  if (extension === ".js") {
    candidates.unshift(base.slice(0, -3) + ".ts", base.slice(0, -3) + ".tsx");
  }

  for (const candidate of candidates) {
    if (rootDir && !isPathInside(rootDir, candidate)) continue;
    try {
      if (realRoot && !isPathInside(realRoot, await realpath(candidate))) continue;
      if ((await stat(candidate)).isFile()) return toPosixPath(candidate);
    } catch {
      // Try the next candidate.
    }
  }
  return undefined;
}
