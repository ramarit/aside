#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Command, CommanderError } from "commander";
import { countPii } from "./ir/types.js";
import type { SyncResult } from "./sync.js";
import { isContentfulLiveEnabled } from "./util/contentful.js";
import { createLogger, type Logger } from "./util/logger.js";
import { errorMessage, relativePosix, writeFileAtomic } from "./util/fs.js";
import { stableStringify } from "./util/strings.js";

const require = createRequire(import.meta.url);
const packageJson = require("../package.json") as { version?: string };

let commandExitCode = 0;

export async function main(argv: string[] = process.argv): Promise<number> {
  commandExitCode = 0;
  const program = buildProgram();
  try {
    await program.parseAsync(argv);
    return commandExitCode;
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode;
    process.stderr.write(`aside error ${errorMessage(error)}\n`);
    return 2;
  }
}

function buildProgram(): Command {
  const program = new Command();
  program
    .name("withaside")
    .description(
      "Git-native schema guardrails and self-updating metadata for app databases, CMS models, dbt, and Snowflake.",
    )
    .version(packageJson.version ?? "0.1.0")
    .showHelpAfterError();

  program
    .command("init")
    .description("Detect your schema source, write aside.config.json, and run the first sync.")
    .option("--source <source>", "prisma, drizzle, or sql-migrations")
    .option("--config <path>", "config file path", "aside.config.json")
    .option("--yes", "accept auto-detection without prompting")
    .option("--force", "overwrite an existing aside.config.json")
    .option("--contentful-live", "use the read-only Contentful Space API instead of Git exports")
    .option("--dbt-descriptions", "write missing dbt schema.yml descriptions")
    .option("--no-llm", "skip optional LLM enrichment")
    .option("--debug", "show debug logs")
    .option("--quiet", "suppress status output")
    .action(async (options: Record<string, unknown>) => {
      const logger = loggerFor(options);
      const { initRepository } = await import("./init.js");
      const result = await initRepository({
        rootDir: process.cwd(),
        configPath: String(options.config ?? "aside.config.json"),
        source: options.source as string | undefined,
        yes: Boolean(options.yes),
        force: Boolean(options.force),
        noLlm: options.llm === false,
        contentfulLive: options.contentfulLive ? true : undefined,
        writeDbtDescriptions: Boolean(options.dbtDescriptions),
        logger,
      });
      printSyncSummary(result.sync, logger, Boolean(options.quiet));
      logger.info(
        `Schema source: ${result.sources.join(" + ")}${
          result.candidate.evidence ? ` (${result.candidate.evidence})` : ""
        }`,
      );
    });

  program
    .command("sync")
    .description("Re-parse the current checkout, enrich metadata, and update SCHEMA.md + .aside/schema.json.")
    .option("--config <path>", "config file path")
    .option("--contentful-live", "use the read-only Contentful Space API")
    .option("--dbt-descriptions", "write missing dbt schema.yml descriptions from the generated metadata")
    .option("--no-llm", "skip optional LLM enrichment")
    .option("--debug", "show debug logs")
    .option("--quiet", "suppress status output")
    .action(async (options: Record<string, unknown>) => {
      const logger = loggerFor(options);
      const { syncRepository } = await import("./sync.js");
      const result = await syncRepository({
        rootDir: process.cwd(),
        configPath: options.config as string | undefined,
        noLlm: options.llm === false,
        contentfulLive: options.contentfulLive ? true : undefined,
        writeDbtDescriptions: Boolean(options.dbtDescriptions),
        logger,
      });
      printSyncSummary(result, logger, Boolean(options.quiet));
    });

  program
    .command("diff")
    .description("Compare the schema at --base with the working tree or --head.")
    .option("--base <ref>", "base git ref", "origin/main")
    .option("--head <ref>", "head git ref (default: working tree)")
    .option("--format <format>", "md, json, or pr-comment", "md")
    .option("--output <path>", "write output to a file instead of stdout")
    .option("--json-output <path>", "also write machine-readable diff JSON")
    .option("--debug", "show debug logs")
    .option("--quiet", "suppress status output")
    .action(async (options: Record<string, unknown>) => {
      const logger = loggerFor(options);
      const { diffRepository } = await import("./diff-repo.js");
      const { renderPrComment } = await import("./render/pr-comment.js");
      const result = await diffRepository({
        rootDir: process.cwd(),
        configPath: options.config as string | undefined,
        baseRef: String(options.base ?? "origin/main"),
        headRef: options.head as string | undefined,
        logger,
      });
      printDiffSummary(result.diff.summary, result.diff.unclassifiedPii, logger, Boolean(options.quiet));

      const format = String(options.format ?? "md");
      if (!["md", "json", "pr-comment"].includes(format)) {
        throw new Error(`Unknown diff format "${format}". Expected md, json, or pr-comment.`);
      }
      const content =
        format === "json"
          ? `${stableStringify(result.diff, 2)}\n`
          : renderPrComment(result.diff);

      if (options.jsonOutput) {
        await writeFileAtomic(String(options.jsonOutput), `${stableStringify(result.diff, 2)}\n`);
      }

      if (options.output) {
        await writeFileAtomic(String(options.output), content);
      } else if (content.length > 0) {
        process.stdout.write(content.endsWith("\n") ? content : `${content}\n`);
      }
    });

  program
    .command("check")
    .description("Run a diff and fail CI when the selected guardrails trigger.")
    .option("--base <ref>", "base git ref", "origin/main")
    .option("--head <ref>", "head git ref (default: working tree)")
    .option("--fail-on-breaking", "exit 1 when breaking schema changes are found")
    .option("--fail-on-unclassified-pii", "exit 1 when new unclassified PII is found")
    .option("--contentful-live", "also check live Contentful drift against the committed snapshot")
    .option("--fail-on-contentful-drift", "exit 1 when live Contentful drift is found")
    .option("--config <path>", "config file path")
    .option("--debug", "show debug logs")
    .option("--quiet", "suppress status output")
    .action(async (options: Record<string, unknown>) => {
      const logger = loggerFor(options);
      const live = isContentfulLiveEnabled(
        options.contentfulLive || options.failOnContentfulDrift ? true : undefined,
        process.env,
      );
      const { diffRepository } = await import("./diff-repo.js");
      const result = await diffRepository({
        rootDir: process.cwd(),
        configPath: options.config as string | undefined,
        baseRef: String(options.base ?? "origin/main"),
        headRef: options.head as string | undefined,
        allowMissingSources: live,
        logger,
      });
      const { summary, unclassifiedPii } = result.diff;
      printDiffSummary(summary, unclassifiedPii, logger, Boolean(options.quiet));

      const failures: string[] = [];
      if (options.failOnBreaking && summary.breaking > 0) {
        failures.push(`${summary.breaking} breaking schema change${summary.breaking === 1 ? "" : "s"}`);
      }
      if (options.failOnUnclassifiedPii && unclassifiedPii > 0) {
        failures.push(`${unclassifiedPii} new unclassified PII column${unclassifiedPii === 1 ? "" : "s"}`);
      }

      if (live) {
        const { checkContentfulDrift } = await import("./contentful-drift.js");
        const drift = await checkContentfulDrift({
          rootDir: process.cwd(),
          configPath: options.config as string | undefined,
          logger,
        });
        if (drift.diff.summary.total === 0) {
          logger.info("Contentful live model matches the committed snapshot.");
        } else {
          logger.info(
            `Contentful live drift: ${drift.diff.summary.breaking} breaking, ${drift.diff.summary.warning} warning, ${drift.diff.summary.info} info.`,
          );
          if (options.failOnContentfulDrift) {
            failures.push(
              `${drift.diff.summary.total} live Contentful drift change${drift.diff.summary.total === 1 ? "" : "s"}`,
            );
          }
        }
      }

      if (failures.length > 0) {
        logger.error(`Schema guardrail failed: ${failures.join("; ")}.`);
        commandExitCode = 1;
      }
    });

  return program;
}

function isExecutedDirectly(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

function loggerFor(options: Record<string, unknown>): Logger {
  return createLogger({
    debug: Boolean(options.debug),
    quiet: Boolean(options.quiet),
  });
}

function printSyncSummary(result: SyncResult, logger: Logger, quiet: boolean): void {
  if (quiet) return;
  const pii = countPii(result.ir);
  logger.info(
    `Sources: ${result.ir.sources.join(" + ") || "none"} · Parsed ${result.ir.tables.length} ${
      result.ir.tables.length === 1 ? "entity" : "entities"
    } · ${pii.total} PII column${pii.total === 1 ? "" : "s"}${
      pii.unclassified > 0 ? ` (${pii.unclassified} unclassified)` : ""
    }.`,
  );
  if (result.llmStats.enabled) {
    logger.info(
      `LLM: ${result.llmStats.calls} call${result.llmStats.calls === 1 ? "" : "s"}, ${
        result.llmStats.cacheHits
      } cache hit${result.llmStats.cacheHits === 1 ? "" : "s"}.`,
    );
  }
  if (result.outputs.written) {
    logger.info(
      `Wrote ${relativePosix(result.rootDir, result.outputs.markdownPath)} and ${relativePosix(
        result.rootDir,
        result.outputs.jsonPath,
      )}.`,
    );
  }
  if (result.dbtDescriptions) {
    logger.info(
      `dbt schema.yml: ${result.dbtDescriptions.descriptionsAdded} description${
        result.dbtDescriptions.descriptionsAdded === 1 ? "" : "s"
      } added across ${result.dbtDescriptions.filesChanged} file${
        result.dbtDescriptions.filesChanged === 1 ? "" : "s"
      }.`,
    );
  }
  if (result.overrideStats.tables > 0 || result.overrideStats.columns > 0) {
    logger.info(
      `Applied ${result.overrideStats.tables} table override${result.overrideStats.tables === 1 ? "" : "s"} and ${
        result.overrideStats.columns
      } column override${result.overrideStats.columns === 1 ? "" : "s"}.`,
    );
  }
}

function printDiffSummary(
  summary: { breaking: number; warning: number; info: number; total: number },
  unclassifiedPii: number,
  logger: Logger,
  quiet: boolean,
): void {
  if (quiet) return;
  if (summary.total === 0) {
    logger.info("No schema changes.");
    return;
  }
  logger.info(
    `${summary.breaking} breaking, ${summary.warning} warning${summary.warning === 1 ? "" : "s"}, ${
      summary.info
    } info (${unclassifiedPii} new unclassified PII).`,
  );
}

if (isExecutedDirectly()) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(`aside error ${errorMessage(error)}\n`);
      process.exitCode = 2;
    });
}
