import type { CodeReference } from "../ir/types.js";
import { escapeMarkdownInline, escapeMarkdownText } from "../util/strings.js";
import type { ImpactedEntity } from "../lineage/impact.js";
import type { SchemaChange, SchemaDiff } from "../diff/engine.js";

export interface PrCommentOptions {
  /** Maximum code references shown per breaking change. Defaults to 4. */
  referenceLimit?: number;
}

export const PR_COMMENT_MARKER = "<!-- aside-schema-diff -->";

export function renderPrComment(diff: SchemaDiff, options: PrCommentOptions = {}): string {
  if (diff.summary.total === 0) return "";

  const referenceLimit = options.referenceLimit ?? 4;
  const lines: string[] = [PR_COMMENT_MARKER];
  const files = formatChangedFiles(diff.schemaFiles);
  lines.push(`## Aside · Schema Diff${files ? ` (${files})` : ""}`, "");

  const breaking = diff.changes.filter((change) => change.severity === "breaking");
  const pii = diff.changes.filter((change) => change.kind === "pii-added");
  const warnings = diff.changes.filter(
    (change) => change.severity === "warning" && change.kind !== "pii-added",
  );
  const info = diff.changes.filter((change) => change.severity === "info");
  const downstream = collectDownstreamImpact(diff);

  if (breaking.length > 0) {
    lines.push(`### Breaking Changes (${breaking.length})`, "");
    for (const change of breaking) {
      lines.push(`- ${formatChange(change)}${formatReferences(change.codeReferences, referenceLimit)}`);
    }
    lines.push("");
  }

  if (pii.length > 0) {
    lines.push(`### New PII Detected (${pii.length})`, "");
    for (const change of pii) {
      const category = change.pii?.category ?? change.after ?? "unknown";
      const subject = changeSubject(change);
      const shape =
        change.columnType !== undefined
          ? ` (${change.columnType}, ${change.nullable ? "nullable" : "not nullable"})`
          : "";
      lines.push(
        `- ${subject}${shape} — classified as \`${category}\` (unclassified in \`aside.config.json\`)`,
      );
    }
    lines.push("");
  }

  if (downstream.length > 0) {
    lines.push(`### Downstream Warehouse Impact (${downstream.length})`, "");
    for (const impact of downstream) {
      lines.push(`- ${formatImpact(impact)}`);
    }
    lines.push("");
  }

  if (warnings.length > 0) {
    lines.push(`### Warnings (${warnings.length})`, "");
    for (const change of warnings) {
      lines.push(`- ${formatChange(change)}`);
    }
    lines.push("");
  }

  if (info.length > 0) {
    lines.push("<details>");
    lines.push(`<summary>Other changes (${info.length})</summary>`, "");
    for (const change of info) {
      lines.push(`- ${formatChange(change)}`);
    }
    lines.push("", "</details>", "");
  }

  lines.push("### Context Sync", "");
  lines.push(
    "Run `npx withaside sync` and commit the updated `SCHEMA.md` and `.aside/schema.json`.",
    "",
  );

  return lines.join("\n").trimEnd() + "\n";
}

function formatChange(change: SchemaChange): string {
  const subject = changeSubject(change);
  const detail = escapeMarkdownText(change.message.trim());
  if (!detail) return subject;
  return `${subject} — ${detail}`;
}

function changeSubject(change: SchemaChange): string {
  if (change.table && change.column) {
    return `**${escapeMarkdownText(`${change.table}.${change.column}`)}**`;
  }
  if (change.table) return `**${escapeMarkdownText(change.table)}**`;
  if (change.enumName) return `**enum ${escapeMarkdownText(change.enumName)}**`;
  return "**schema**";
}

function collectDownstreamImpact(diff: SchemaDiff): ImpactedEntity[] {
  const impacts = new Map<string, ImpactedEntity>();
  for (const change of diff.changes) {
    for (const impact of change.downstreamImpact ?? []) {
      const key = `${impact.entity}.${impact.column ?? ""}`;
      if (!impacts.has(key)) impacts.set(key, impact);
    }
  }
  return [...impacts.values()].sort(
    (a, b) =>
      a.entity.localeCompare(b.entity) ||
      (a.column ?? "").localeCompare(b.column ?? ""),
  );
}

function formatImpact(impact: ImpactedEntity): string {
  const subject = impact.column
    ? `\`${escapeMarkdownInline(`${impact.entity}.${impact.column}`)}\``
    : `\`${escapeMarkdownInline(impact.entity)}\``;
  const location = impact.sourceFile
    ? ` (\`${escapeMarkdownInline(`${impact.sourceFile}${impact.sourceLine ? `:${impact.sourceLine}` : ""}`)}\`)`
    : "";
  const via = impact.viaColumn
    ? ` — via \`${escapeMarkdownInline(`${impact.viaEntity}.${impact.viaColumn}`)}\``
    : ` — via \`${escapeMarkdownInline(impact.viaEntity)}\``;
  return `${subject}${location}${via}`;
}

function formatReferences(references: CodeReference[], limit: number): string {
  if (references.length === 0) return "";
  const files = [...new Set(references.map((reference) => reference.file))];
  const shown = references
    .slice(0, limit)
    .map((reference) => `\`${escapeMarkdownInline(`${reference.file}:${reference.line}`)}\``);
  const more = references.length > limit ? `, +${references.length - limit} more` : "";
  return ` — referenced in ${files.length} file${files.length === 1 ? "" : "s"} (${shown.join(", ")}${more})`;
}

function formatChangedFiles(files: string[]): string {
  if (files.length === 0) return "";
  const names = files.map((file) => {
    const parts = file.split("/");
    return parts[parts.length - 1] ?? file;
  });
  const safeNames = names.map((name) => `\`${escapeMarkdownInline(name)}\``);
  const shown = safeNames.slice(0, 2).join(", ");
  return safeNames.length > 2 ? `${shown}, +${safeNames.length - 2} more` : shown;
}
