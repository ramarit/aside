import { createHash } from "node:crypto";

export function toPosixPath(value: string): string {
  return value.replaceAll("\\", "/");
}

export function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'") || (first === "`" && last === "`")) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

export function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  if (max <= 1) return value.slice(0, max);
  return `${value.slice(0, max - 1)}…`;
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Deterministic JSON used for cache keys and output files. */
export function stableStringify(value: unknown, space?: number): string {
  return JSON.stringify(sortValue(value), null, space);
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(record).sort()) {
      const next = record[key];
      if (next !== undefined) sorted[key] = sortValue(next);
    }
    return sorted;
  }
  return value;
}

export function toSnakeCase(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

export function toCamelCase(value: string): string {
  const snake = toSnakeCase(value);
  return snake.replace(/_([a-z0-9])/g, (_, char: string) => char.toUpperCase());
}

export function toPascalCase(value: string): string {
  const camel = toCamelCase(value);
  return camel.length === 0 ? camel : `${camel[0]!.toUpperCase()}${camel.slice(1)}`;
}

export function singularize(value: string): string {
  if (value.endsWith("ies") && value.length > 3) return `${value.slice(0, -3)}y`;
  if (value.endsWith("sses") || value.endsWith("shes") || value.endsWith("ches") || value.endsWith("xes")) {
    return value.slice(0, -2);
  }
  if (value.endsWith("s") && !value.endsWith("ss") && value.length > 1) return value.slice(0, -1);
  return value;
}

export function escapeMarkdownText(value: string): string {
  return value.replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\n", " ").trim();
}

export function escapeMarkdownTableCell(value: string): string {
  return escapeMarkdownText(value).replaceAll("|", "\\|");
}

export function escapeMarkdownInline(value: string): string {
  return value.replaceAll("`", "\\`").replaceAll("\n", " ").trim();
}

export function uniqueBy<T>(values: T[], key: (value: T) => string): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const value of values) {
    const nextKey = key(value);
    if (seen.has(nextKey)) continue;
    seen.add(nextKey);
    result.push(value);
  }
  return result;
}

export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
