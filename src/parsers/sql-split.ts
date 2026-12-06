export interface SqlStatementChunk {
  text: string;
  /** Offset of `text` in the original file. */
  start: number;
}

/**
 * Split a migration file on top-level semicolons while respecting strings,
 * dollar-quoted function bodies, and comments. This lets us parse each
 * statement independently so one unsupported statement cannot abort a file.
 */
export function splitSqlStatements(text: string): SqlStatementChunk[] {
  const chunks: SqlStatementChunk[] = [];
  let start = 0;
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let blockCommentDepth = 0;
  let dollarTag: string | undefined;

  while (i < text.length) {
    const char = text[i]!;
    const next = text[i + 1];

    if (inLineComment) {
      if (char === "\n") inLineComment = false;
      i += 1;
      continue;
    }

    if (blockCommentDepth > 0) {
      if (char === "/" && next === "*") {
        blockCommentDepth += 1;
        i += 2;
        continue;
      }
      if (char === "*" && next === "/") {
        blockCommentDepth -= 1;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    if (dollarTag) {
      if (text.startsWith(dollarTag, i)) {
        i += dollarTag.length;
        dollarTag = undefined;
        continue;
      }
      i += 1;
      continue;
    }

    if (inSingle) {
      if (char === "'" && next === "'") {
        i += 2;
        continue;
      }
      if (char === "'") inSingle = false;
      i += 1;
      continue;
    }

    if (inDouble) {
      if (char === '"' && next === '"') {
        i += 2;
        continue;
      }
      if (char === '"') inDouble = false;
      i += 1;
      continue;
    }

    if (char === "-" && next === "-") {
      inLineComment = true;
      i += 2;
      continue;
    }

    if (char === "/" && next === "*") {
      blockCommentDepth = 1;
      i += 2;
      continue;
    }

    if (char === "'") {
      inSingle = true;
      i += 1;
      continue;
    }

    if (char === '"') {
      inDouble = true;
      i += 1;
      continue;
    }

    if (char === "$") {
      const tag = matchDollarTag(text, i);
      if (tag) {
        dollarTag = tag;
        i += tag.length;
        continue;
      }
    }

    if (char === ";") {
      chunks.push({ text: text.slice(start, i + 1), start });
      start = i + 1;
    }

    i += 1;
  }

  if (start < text.length) {
    chunks.push({ text: text.slice(start), start });
  }

  return chunks.filter((chunk) => chunk.text.trim().length > 0);
}

function matchDollarTag(text: string, offset: number): string | undefined {
  if (text[offset] !== "$") return undefined;
  const end = text.indexOf("$", offset + 1);
  if (end === -1) return undefined;
  const tag = text.slice(offset, end + 1);
  if (tag === "$$") return tag;
  if (/^\$[A-Za-z_][A-Za-z0-9_]*\$$/.test(tag)) return tag;
  return undefined;
}
