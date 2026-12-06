import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import fg from "fast-glob";
import ignore from "ignore";
import type { AsideConfig } from "../config.js";
import type { CodeReference, CodeReferenceKind, SchemaIR } from "../ir/types.js";
import type { Logger } from "../util/logger.js";
import { silentLogger } from "../util/logger.js";
import { toCamelCase, toPascalCase, truncate, toPosixPath, singularize } from "../util/strings.js";

const CODE_GLOBS = ["**/*.{ts,tsx,js,jsx,sql,graphql,gql}"];

const DEFAULT_SKIP_GLOBS = [
  "**/node_modules/**",
  "**/.git/**",
  "**/dist/**",
  "**/build/**",
  "**/.next/**",
  "**/.astro/**",
  "**/coverage/**",
  "**/.turbo/**",
  "**/.vercel/**",
  "**/.output/**",
  "**/.aside/**",
  "**/migrations/**",
  "**/supabase/migrations/**",
];

const GENERIC_COLUMNS = new Set([
  "id",
  "created_at",
  "updated_at",
  "deleted_at",
  "created_by",
  "updated_by",
  "type",
  "status",
  "name",
  "description",
  "data",
  "value",
  "values",
  "metadata",
  "settings",
  "enabled",
  "active",
]);

const MAX_REFERENCES_PER_TABLE = 10;
const MAX_SNIPPET_LENGTH = 160;

export interface CodeReferenceOptions {
  rootDir: string;
  config: AsideConfig;
  logger?: Logger;
}

interface TokenTarget {
  tableIndex: number;
  columnName?: string;
  token: string;
}

interface Match {
  token: string;
  targets: TokenTarget[];
}

export interface CodeReferenceStats {
  scannedFiles: number;
  references: number;
}

export async function enrichCodeReferences(
  ir: SchemaIR,
  options: CodeReferenceOptions,
): Promise<CodeReferenceStats> {
  const logger = options.logger ?? silentLogger;
  if (ir.tables.length === 0) return { scannedFiles: 0, references: 0 };

  const tokenMap = buildTokenMap(ir);
  if (tokenMap.size === 0) return { scannedFiles: 0, references: 0 };

  const matcher = await buildGitignoreMatcher(options.rootDir);
  const files = await fg(CODE_GLOBS, {
    cwd: options.rootDir,
    absolute: false,
    onlyFiles: true,
    dot: false,
    followSymbolicLinks: false,
    ignore: DEFAULT_SKIP_GLOBS,
  });

  const tokenRegex = buildTokenRegex(tokenMap);
  const referencesByTable = ir.tables.map<CodeReference[]>(() => []);
  const schemaFiles = new Set([
    ...ir.tables.map((table) => table.sourceFile),
    ...ir.enums.map((value) => value.sourceFile),
  ]);
  let scannedFiles = 0;

  for (const relativeFile of files.sort()) {
    const posixFile = toPosixPath(relativeFile);
    if (isDefaultSkipped(posixFile)) continue;
    if (schemaFiles.has(posixFile)) continue;
    if (matcher.ignores(posixFile)) continue;
    if (posixFile.endsWith(".d.ts")) {
      // Type declarations are useful, but they are not runtime access.
      // Keep scanning them; they rank below application code.
    }

    let text: string;
    try {
      const info = await stat(join(options.rootDir, posixFile));
      if (!info.isFile() || info.size > 2 * 1024 * 1024) continue;
      text = await readFile(join(options.rootDir, posixFile), "utf8");
    } catch {
      continue;
    }
    scannedFiles += 1;
    const lines = text.split(/\r?\n/);
    const graphql = /\.(?:graphql|gql)$/i.test(posixFile);
    let inGroq = false;

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      if (line.length === 0 || line.length > 2000) continue;
      if (isCommentLine(line)) continue;
      const startsGroq = /\bgroq\s*`/.test(line);
      if (startsGroq) inGroq = true;
      const groqLine = inGroq || graphql;

      const matches: Match[] = [];
      tokenRegex.lastIndex = 0;
      for (const match of line.matchAll(tokenRegex)) {
        const token = match[1]!;
        const targets = tokenMap.get(token.toLowerCase());
        if (!targets) continue;
        matches.push({ token, targets });
      }
      if (matches.length === 0) continue;

      const grouped = groupMatchesByTable(matches);
      const kind = inferKind(line, posixFile, groqLine);
      for (const [tableIndex, best] of grouped) {
        referencesByTable[tableIndex]!.push({
          file: posixFile,
          line: index + 1,
          columnName: best.columnName,
          snippet: truncate(line.trim(), MAX_SNIPPET_LENGTH),
          kind,
        });
      }
      if (inGroq && /`/.test(line)) inGroq = false;
    }
  }

  let total = 0;
  for (let tableIndex = 0; tableIndex < ir.tables.length; tableIndex += 1) {
    const table = ir.tables[tableIndex]!;
    const references = dedupeReferences(referencesByTable[tableIndex]!)
      .sort((a, b) => compareReferences(a, b))
      .slice(0, MAX_REFERENCES_PER_TABLE);
    table.codeReferences = references;
    total += references.length;
  }

  logger.debug(`Scanned ${scannedFiles} source files; kept ${total} code references.`);
  return { scannedFiles, references: total };
}

function buildTokenMap(ir: SchemaIR): Map<string, TokenTarget[]> {
  const map = new Map<string, TokenTarget[]>();

  const add = (token: string, target: TokenTarget) => {
    const normalized = token.trim();
    if (normalized.length < 2) return;
    const entries = map.get(normalized.toLowerCase()) ?? [];
    if (
      entries.some(
        (entry) =>
          entry.tableIndex === target.tableIndex && entry.columnName === target.columnName,
      )
    ) {
      return;
    }
    entries.push(target);
    map.set(normalized.toLowerCase(), entries);
  };

  for (let tableIndex = 0; tableIndex < ir.tables.length; tableIndex += 1) {
    const table = ir.tables[tableIndex]!;
    const tableTokens = new Set([
      table.name,
      toCamelCase(table.name),
      singularize(table.name),
      toCamelCase(singularize(table.name)),
      toPascalCase(singularize(table.name)),
    ]);
    if (table.sourceType === "contentful") {
      tableTokens.add(`${table.name}Collection`);
    }
    for (const token of tableTokens) {
      add(token, { tableIndex, token });
    }

    for (const column of table.columns) {
      if (
        table.sourceType !== "sanity" &&
        table.sourceType !== "contentful" &&
        GENERIC_COLUMNS.has(column.name)
      ) {
        continue;
      }
      const columnTokens = new Set([
        column.name,
        toCamelCase(column.name),
        toPascalCase(column.name),
      ]);
      for (const token of columnTokens) {
        add(token, { tableIndex, columnName: column.name, token });
      }
    }
  }

  return map;
}

function buildTokenRegex(tokenMap: Map<string, TokenTarget[]>): RegExp {
  const tokens = [...tokenMap.keys()].sort((a, b) => b.length - a.length || a.localeCompare(b));
  const pattern = tokens.map(escapeRegExp).join("|");
  return new RegExp(`(?<![A-Za-z0-9_$])(${pattern})(?![A-Za-z0-9_$])`, "gi");
}

function groupMatchesByTable(matches: Match[]): Map<number, { columnName?: string; token: string }> {
  const grouped = new Map<number, { columnName?: string; token: string; columnTokenLength: number }>();

  for (const match of matches) {
    for (const target of match.targets) {
      const current = grouped.get(target.tableIndex);
      const candidate = {
        columnName: target.columnName,
        token: target.token,
        columnTokenLength: target.columnName ? match.token.length : 0,
      };
      if (!current) {
        grouped.set(target.tableIndex, candidate);
        continue;
      }
      if (candidate.columnTokenLength > current.columnTokenLength) {
        grouped.set(target.tableIndex, candidate);
      }
    }
  }

  return new Map(
    [...grouped.entries()].map(([tableIndex, value]) => [
      tableIndex,
      { columnName: value.columnName, token: value.token },
    ]),
  );
}

function inferKind(line: string, file: string, forceRead = false): CodeReferenceKind {
  const lower = line.toLowerCase();
  const lowerFile = file.toLowerCase();

  if (forceRead) return "read";
  if (lowerFile.includes("webhook") || lower.includes("webhook")) return "webhook";

  if (lower.includes("groq") || lower.includes("_type")) return "read";

  if (
    /\b(insert|update|delete|upsert|create|save|write|patch)\b/.test(lower) ||
    /\.(insert|update|delete|upsert|save|create)\s*\(/.test(lower) ||
    /\b(insert\s+into|update\s+\w+\s+set|delete\s+from)\b/.test(lower)
  ) {
    return "write";
  }

  if (
    /\b(select|find|fetch|get|query|read|load|list)\b/.test(lower) ||
    /\bfrom\s+[a-z_"`[\].]+/i.test(lower)
  ) {
    return "read";
  }

  if (
    /^\s*(import|export)\b/.test(lower) ||
    /\b(type|interface|schema|table<|typeof)\b/.test(lower)
  ) {
    return "type";
  }

  return "unknown";
}

function compareReferences(a: CodeReference, b: CodeReference): number {
  const score = referenceScore(a) - referenceScore(b);
  if (score !== 0) return score;
  return `${a.file}:${String(a.line).padStart(8, "0")}`.localeCompare(
    `${b.file}:${String(b.line).padStart(8, "0")}`,
  );
}

function referenceScore(reference: CodeReference): number {
  const path = reference.file.toLowerCase();
  const segments = path.split("/");
  const depth = segments.length;

  const test = /(^|\/)(__tests__|tests?|specs?)\/|\.(test|spec)\./.test(path);
  const api = segments.includes("api") || segments.includes("webhooks");
  const service = segments.some((segment) =>
    ["services", "routes", "server", "actions", "handlers", "controllers"].includes(segment),
  );
  const lib = segments.some((segment) => ["lib", "utils", "helpers"].includes(segment));
  const components = segments.includes("components");

  let score = 5;
  if (test) score = 20;
  else if (api) score = 0;
  else if (service) score = 1;
  else if (lib) score = 3;
  else if (components) score = 4;

  const kindScore: Record<CodeReferenceKind, number> = {
    webhook: 0,
    write: 0,
    read: 0,
    type: 1,
    unknown: 2,
  };

  return score + kindScore[reference.kind] + (reference.columnName ? 0 : 1) + depth / 100;
}

function dedupeReferences(references: CodeReference[]): CodeReference[] {
  const seen = new Set<string>();
  return references.filter((reference) => {
    const key = `${reference.file}:${reference.line}:${reference.columnName ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function buildGitignoreMatcher(rootDir: string) {
  const matcher = ignore();
  const files = await fg("**/.gitignore", {
    cwd: rootDir,
    absolute: false,
    dot: true,
    onlyFiles: true,
    followSymbolicLinks: false,
    ignore: ["**/node_modules/**", "**/.git/**"],
  });

  files.sort((a, b) => {
    const depth = a.split("/").length - b.split("/").length;
    return depth !== 0 ? depth : a.localeCompare(b);
  });

  for (const relativeFile of files) {
    const posixFile = toPosixPath(relativeFile);
    const dir = dirname(posixFile);
    let text: string;
    try {
      text = await readFile(join(rootDir, posixFile), "utf8");
    } catch {
      continue;
    }

    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
      const negative = trimmed.startsWith("!");
      let pattern = negative ? trimmed.slice(1) : trimmed;
      if (pattern.startsWith("/")) pattern = pattern.slice(1);
      if (pattern.length === 0) continue;

      const patterns =
        dir === "."
          ? [pattern]
          : pattern.includes("/")
            ? [`${dir}/${pattern}`]
            : [`${dir}/${pattern}`, `${dir}/**/${pattern}`];

      for (const candidate of patterns) {
        matcher.add(negative ? `!${candidate}` : candidate);
      }
    }
  }

  return matcher;
}

function isDefaultSkipped(file: string): boolean {
  const basename = file.split("/").pop() ?? file;
  if (/^(?:sanity|drizzle)\.config\.[cm]?[jt]s$/.test(basename)) return true;
  const segments = file.split("/");
  return segments.some((segment) =>
    [
      "node_modules",
      "dist",
      "build",
      ".next",
      ".astro",
      "coverage",
      ".turbo",
      ".vercel",
      ".output",
      ".aside",
      "migrations",
    ].includes(segment),
  );
}

function isCommentLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed.startsWith("//") ||
    trimmed.startsWith("/*") ||
    (trimmed.startsWith("*") && !trimmed.startsWith("*[")) ||
    trimmed.startsWith("--") ||
    trimmed.startsWith("#")
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
