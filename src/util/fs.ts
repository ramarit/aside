import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { toPosixPath } from "./strings.js";

export async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export async function readTextFile(path: string): Promise<string> {
  return readFile(path, "utf8");
}

/** Read a source file only when it is below a defensive size ceiling. */
export async function readTextFileCapped(
  path: string,
  maxBytes = 5 * 1024 * 1024,
): Promise<string | undefined> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > maxBytes) return undefined;
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

export async function readJsonFile<T>(path: string): Promise<T | undefined> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > 20 * 1024 * 1024) {
      throw new Error("JSON file is too large to parse safely.");
    }
    const raw = await readFile(path, "utf8");
    return JSON.parse(raw) as T;
  } catch (error) {
    if (isNotFoundError(error)) return undefined;
    throw new Error(`Could not read JSON at ${path}: ${errorMessage(error)}`);
  }
}

export async function writeFileEnsured(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, "utf8");
}

/** Atomic write so interrupted runs never leave a truncated schema.json. */
export async function writeFileAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temporary, content, "utf8");
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export function relativePosix(rootDir: string, filePath: string): string {
  return toPosixPath(relative(rootDir, filePath));
}

export function resolveFrom(rootDir: string, maybeRelative: string): string {
  return isAbsolute(maybeRelative) ? maybeRelative : resolve(rootDir, maybeRelative);
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function isNotFoundError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "ENOENT";
}
