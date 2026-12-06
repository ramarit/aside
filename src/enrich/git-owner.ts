import type { SchemaIR } from "../ir/types.js";
import { tableKey } from "../ir/types.js";
import { getFileHistory, isGitRepository } from "../util/git.js";
import type { Logger } from "../util/logger.js";
import { silentLogger } from "../util/logger.js";
import { toSnakeCase } from "../util/strings.js";

export interface GitOwnerOptions {
  rootDir: string;
  logger?: Logger;
}

export interface GitEnrichment {
  tablesWithOwner: number;
  commitMessages: Map<string, string>;
}

interface AuthorTally {
  name: string;
  email: string;
  count: number;
  firstIndex: number;
}

/**
 * Infer a table owner from the last few commits touching its source file. Uses
 * execFile, never a shell, and degrades to `owner: undefined` outside git or in
 * shallow clones.
 */
export async function enrichGitOwnership(
  ir: SchemaIR,
  options: GitOwnerOptions,
): Promise<GitEnrichment> {
  const logger = options.logger ?? silentLogger;
  const commitMessages = new Map<string, string>();
  if (ir.tables.length === 0) return { tablesWithOwner: 0, commitMessages };

  if (!(await isGitRepository(options.rootDir))) {
    logger.debug("Not inside a git repository; skipping git ownership enrichment.");
    return { tablesWithOwner: 0, commitMessages };
  }

  const historyCache = new Map<string, Awaited<ReturnType<typeof getFileHistory>>>();
  let tablesWithOwner = 0;

  for (const table of ir.tables) {
    let history = historyCache.get(table.sourceFile);
    if (!history) {
      history = await getFileHistory(options.rootDir, table.sourceFile, 5);
      historyCache.set(table.sourceFile, history);
    }
    if (history.length === 0) continue;

    const authors = new Map<string, AuthorTally>();
    history.forEach((commit, index) => {
      const key = commit.authorEmail || commit.authorName;
      if (!key) return;
      const existing = authors.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        authors.set(key, {
          name: commit.authorName,
          email: commit.authorEmail,
          count: 1,
          firstIndex: index,
        });
      }
    });

    const best = [...authors.values()].sort(
      (a, b) => b.count - a.count || a.firstIndex - b.firstIndex,
    )[0];
    if (!best) continue;

    table.owner = ownerFromAuthor(best.name, best.email);
    table.lastModifiedAt = history[0]?.authoredAt;
    if (history[0]?.subject) {
      commitMessages.set(tableKey(table), history[0].subject);
    }
    tablesWithOwner += 1;
  }

  logger.debug(`Inferred owners for ${tablesWithOwner} table(s).`);
  return { tablesWithOwner, commitMessages };
}

export function ownerFromAuthor(name: string, email: string): string {
  const github = email.match(/^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/i);
  if (github?.[1]) return `@${github[1]}`;

  if (name.trim().length > 0) {
    const slug = toSnakeCase(name).replaceAll("_", "-");
    if (slug.length > 0) return `@${slug}`;
  }

  return email || name;
}
