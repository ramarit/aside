import type { AsideConfig } from "./config.js";
import type { SchemaSourceType } from "./ir/types.js";
import {
  findContentfulFiles,
  findDbtFiles,
  findDrizzleConfig,
  findDrizzleSchemaFiles,
  findMigrationFiles,
  findPrismaSchemaFiles,
  findSanityConfig,
  findSanitySchemaFiles,
  readDrizzleSchemaPatterns,
} from "./parsers/resolve.js";
import { relativePosix } from "./util/fs.js";

export interface SourceCandidate {
  source: SchemaSourceType;
  files: string[];
  /** Suggested values for aside.config.json paths. */
  pathHints: Partial<AsideConfig["paths"]>;
  evidence: string;
}

export const SOURCE_PRIORITY: SchemaSourceType[] = [
  "prisma",
  "drizzle",
  "sql-migrations",
  "sanity",
  "contentful",
  "dbt",
];

export async function detectSources(rootDir: string): Promise<SourceCandidate[]> {
  const candidates: SourceCandidate[] = [];

  const prismaFiles = await findPrismaSchemaFiles(rootDir);
  if (prismaFiles.length > 0) {
    candidates.push({
      source: "prisma",
      files: prismaFiles,
      pathHints: {
        prisma:
          prismaFiles.length === 1
            ? relativePosix(rootDir, prismaFiles[0]!)
            : "**/schema.prisma",
      },
      evidence: relativePosix(rootDir, prismaFiles[0]!),
    });
  }

  const drizzleConfig = await findDrizzleConfig(rootDir);
  const drizzlePatterns = await readDrizzleSchemaPatterns(rootDir, drizzleConfig);
  const drizzleFiles = await findDrizzleSchemaFiles(rootDir);
  if (drizzleFiles.length > 0) {
    candidates.push({
      source: "drizzle",
      files: drizzleFiles,
      pathHints: {
        drizzle:
          drizzlePatterns.length === 1
            ? drizzlePatterns[0]!
            : drizzleFiles.length === 1
              ? relativePosix(rootDir, drizzleFiles[0]!)
              : "**/schema.ts",
      },
      evidence: drizzleConfig
        ? relativePosix(rootDir, drizzleConfig)
        : relativePosix(rootDir, drizzleFiles[0]!),
    });
  }

  const sanityFiles = await findSanitySchemaFiles(rootDir);
  if (sanityFiles.length > 0) {
    const sanityConfig = await findSanityConfig(rootDir);
    const first = relativePosix(rootDir, sanityFiles[0]!);
    candidates.push({
      source: "sanity",
      files: sanityFiles,
      pathHints: {
        sanity: first.includes("/") ? first.slice(0, first.lastIndexOf("/")) : ".",
      },
      evidence: sanityConfig ? relativePosix(rootDir, sanityConfig) : first,
    });
  }

  const contentfulFiles = await findContentfulFiles(rootDir);
  if (contentfulFiles.length > 0) {
    const first = relativePosix(rootDir, contentfulFiles[0]!);
    const jsonFile = contentfulFiles.find((file) => file.endsWith(".json"));
    candidates.push({
      source: "contentful",
      files: contentfulFiles,
      pathHints: {
        contentful: jsonFile
          ? relativePosix(rootDir, jsonFile)
          : first.includes("/")
            ? first.slice(0, first.lastIndexOf("/"))
            : ".",
      },
      evidence: jsonFile
        ? relativePosix(rootDir, jsonFile)
        : `${first.slice(0, Math.max(0, first.lastIndexOf("/")))}/ (${contentfulFiles.length} migration${
            contentfulFiles.length === 1 ? "" : "s"
          })`,
    });
  }

  const dbtFiles = await findDbtFiles(rootDir);
  if (dbtFiles.length > 0) {
    candidates.push({
      source: "dbt",
      files: dbtFiles,
      pathHints: { dbt: relativePosix(rootDir, dbtFiles[0]!) },
      evidence: relativePosix(rootDir, dbtFiles[0]!),
    });
  }

  const migrationFiles = await findMigrationFiles(rootDir);
  if (migrationFiles.length > 0) {
    const first = migrationFiles[0]!;
    const firstRelative = relativePosix(rootDir, first);
    const directory = firstRelative.includes("/")
      ? firstRelative.slice(0, firstRelative.lastIndexOf("/"))
      : ".";
    candidates.push({
      source: "sql-migrations",
      files: migrationFiles,
      pathHints: { migrations: directory },
      evidence: `${directory}/ (${migrationFiles.length} migration${migrationFiles.length === 1 ? "" : "s"})`,
    });
  }

  return candidates.sort(
    (a, b) => SOURCE_PRIORITY.indexOf(a.source) - SOURCE_PRIORITY.indexOf(b.source),
  );
}

export function pickSourceCandidate(
  candidates: SourceCandidate[],
  preferred: AsideConfig["source"],
): SourceCandidate | undefined {
  if (preferred !== "auto") {
    const explicit = candidates.find((candidate) => candidate.source === preferred);
    if (explicit) return explicit;
  }
  return candidates[0];
}

export function describeCandidates(
  candidates: SourceCandidate[],
  rootDir = process.cwd(),
): string[] {
  return candidates.map((candidate, index) => {
    const relativeFiles = candidate.files.map((file) => relativePosix(rootDir, file));
    const sample = relativeFiles.slice(0, 3).join(", ");
    const more = relativeFiles.length > 3 ? `, +${relativeFiles.length - 3} more` : "";
    return `${index + 1}. ${candidate.source} — ${sample}${more}`;
  });
}
