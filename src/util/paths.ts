import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";

export function isPathInside(rootDir: string, candidate: string): boolean {
  const root = resolve(rootDir);
  const absolute = isAbsolute(candidate) ? resolve(candidate) : resolve(root, candidate);
  const rel = relative(root, absolute);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function resolveInside(rootDir: string, candidate: string, label: string): string {
  const root = resolve(rootDir);
  const absolute = isAbsolute(candidate) ? resolve(candidate) : resolve(root, candidate);
  if (!isPathInside(root, absolute)) {
    throw new Error(`${label} must stay inside the repository: ${candidate}`);
  }
  return absolute;
}

/**
 * Reject write targets whose nearest existing ancestor resolves outside the
 * repository. This catches symlinked output directories checked in by a
 * malicious PR while still allowing not-yet-created output folders.
 */
export async function assertRealFileInside(rootDir: string, target: string): Promise<void> {
  try {
    const root = await realpath(resolve(rootDir));
    const real = await realpath(resolve(target));
    if (!isPathInside(root, real)) {
      throw new Error(`Refusing to read outside the repository through ${target}`);
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Refusing")) throw error;
    // Missing files are handled by the caller.
  }
  await assertRealPathInside(rootDir, target);
}

export async function assertRealPathInside(rootDir: string, target: string): Promise<void> {
  const root = await realpath(resolve(rootDir));
  let current = dirname(resolve(target));

  for (let depth = 0; depth < 100; depth += 1) {
    try {
      const info = await stat(current);
      if (!info.isDirectory()) {
        current = dirname(current);
        continue;
      }
      const real = await realpath(current);
      const rel = relative(root, real);
      if (rel !== "" && (rel.startsWith("..") || isAbsolute(rel))) {
        throw new Error(`Refusing to write outside the repository through ${current}`);
      }
      return;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Refusing")) throw error;
      const parent = dirname(current);
      if (parent === current) return;
      current = parent;
    }
  }
}
