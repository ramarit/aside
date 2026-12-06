import { dirname, join } from "node:path";
import type { CodeReference } from "../ir/types.js";
import { sha256, stableStringify } from "../util/strings.js";
import { readJsonFile, writeFileAtomic } from "../util/fs.js";
import { resolveInside } from "../util/paths.js";
import type { Logger } from "../util/logger.js";
import { silentLogger } from "../util/logger.js";

export interface LlmColumnResult {
  description?: string;
  pii?: {
    category: string;
    confidence?: "high" | "medium";
  } | null;
}

export interface LlmTableResult {
  tableDescription?: string;
  columns?: Record<string, LlmColumnResult | null>;
}

interface CacheEntry {
  table: string;
  result: LlmTableResult;
}

interface CacheFile {
  version: "1.0";
  entries: Record<string, CacheEntry>;
}

export class LlmCache {
  readonly path: string;
  private entries: Record<string, CacheEntry>;
  private dirty = false;
  hits = 0;

  private constructor(path: string, entries: Record<string, CacheEntry>) {
    this.path = path;
    this.entries = entries;
  }

  static async load(path: string, logger: Logger = silentLogger): Promise<LlmCache> {
    const raw = await readJsonFile<unknown>(path);
    if (!raw) return new LlmCache(path, {});
    if (!isCacheFile(raw)) {
      logger.warn(`Ignoring malformed Aside LLM cache at ${path}.`);
      return new LlmCache(path, {});
    }
    return new LlmCache(path, raw.entries);
  }

  get(key: string): LlmTableResult | undefined {
    const entry = this.entries[key];
    if (!entry) return undefined;
    this.hits += 1;
    return entry.result;
  }

  set(key: string, table: string, result: LlmTableResult): void {
    this.entries[key] = { table, result };
    this.dirty = true;
  }

  get size(): number {
    return Object.keys(this.entries).length;
  }

  async save(): Promise<void> {
    if (!this.dirty) return;
    const file: CacheFile = {
      version: "1.0",
      entries: this.entries,
    };
    await writeFileAtomic(this.path, `${stableStringify(file, 2)}\n`);
    this.dirty = false;
  }
}

export function cachePathForOutput(rootDir: string, outputJson: string): string {
  return resolveInside(rootDir, join(dirname(outputJson), "cache.json"), "LLM cache path");
}

export function makeCacheKey(
  tableName: string,
  canonicalSpec: string,
  references: CodeReference[],
): string {
  const snippetHash = sha256(
    references
      .slice(0, 3)
      .map((reference) => `${reference.file}:${reference.line}:${reference.snippet}`)
      .join("\n"),
  );
  return sha256(`${tableName}\0${canonicalSpec}\0${snippetHash}`);
}

function isCacheFile(value: unknown): value is CacheFile {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (record.version !== "1.0") return false;
  if (!record.entries || typeof record.entries !== "object" || Array.isArray(record.entries)) {
    return false;
  }
  for (const entry of Object.values(record.entries as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object") return false;
    const candidate = entry as Record<string, unknown>;
    if (typeof candidate.table !== "string") return false;
    if (!candidate.result || typeof candidate.result !== "object") return false;
  }
  return true;
}
