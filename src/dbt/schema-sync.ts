import fg from "fast-glob";
import { parseDocument } from "yaml";
import type { SchemaIR, TableDef } from "../ir/types.js";
import { readTextFileCapped, writeFileAtomic } from "../util/fs.js";
import { assertRealPathInside } from "../util/paths.js";
import type { Logger } from "../util/logger.js";
import { silentLogger } from "../util/logger.js";

export interface DbtDescriptionSyncOptions {
  rootDir: string;
  logger?: Logger;
}

export interface DbtDescriptionSyncResult {
  filesChanged: number;
  descriptionsAdded: number;
}

/**
 * Fill missing dbt schema.yml model/column descriptions from the generated IR.
 * Existing descriptions are never overwritten. Uses YAML documents so comments
 * and unrelated formatting are preserved.
 */
export async function syncDbtDescriptions(
  ir: SchemaIR,
  options: DbtDescriptionSyncOptions,
): Promise<DbtDescriptionSyncResult> {
  const logger = options.logger ?? silentLogger;
  const files = await fg(["models/**/*.{yml,yaml}", "**/schema.yml", "**/sources.yml"], {
    cwd: options.rootDir,
    absolute: true,
    onlyFiles: true,
    followSymbolicLinks: false,
    ignore: ["**/node_modules/**", "**/target/**", "**/dbt_packages/**", "**/.git/**"],
  });

  const dbtTables = ir.tables.filter((table) => table.sourceType === "dbt");
  let filesChanged = 0;
  let descriptionsAdded = 0;

  for (const file of [...new Set(files)].sort()) {
    const text = await readTextFileCapped(file, 5 * 1024 * 1024);
    if (!text) {
      logger.warn(`Skipping oversized or unreadable dbt YAML ${file}.`);
      continue;
    }
    const document = parseDocument(text);
    const data = document.toJS({ maxAliasCount: 100 }) as unknown;
    if (!isRecord(data)) continue;
    let changed = false;

    const models = Array.isArray(data.models) ? data.models : [];
    for (let index = 0; index < models.length; index += 1) {
      const model = models[index];
      if (!isRecord(model) || typeof model.name !== "string") continue;
      const table = findModelTable(dbtTables, model.name, model.config);
      if (!table) continue;
      if (isBlank(model.description) && table.description) {
        document.setIn(["models", index, "description"], table.description);
        descriptionsAdded += 1;
        changed = true;
      }
      if (Array.isArray(model.columns)) {
        for (let columnIndex = 0; columnIndex < model.columns.length; columnIndex += 1) {
          const column = model.columns[columnIndex];
          if (!isRecord(column) || typeof column.name !== "string") continue;
          const irColumn = table.columns.find((candidate) => candidate.name === column.name);
          if (!irColumn || !isBlank(column.description) || !irColumn.description) continue;
          document.setIn(["models", index, "columns", columnIndex, "description"], irColumn.description);
          descriptionsAdded += 1;
          changed = true;
        }
      }
    }

    const sources = Array.isArray(data.sources) ? data.sources : [];
    for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex += 1) {
      const source = sources[sourceIndex];
      if (!isRecord(source) || !Array.isArray(source.tables)) continue;
      for (let tableIndex = 0; tableIndex < source.tables.length; tableIndex += 1) {
        const sourceTable = source.tables[tableIndex];
        if (!isRecord(sourceTable) || typeof sourceTable.name !== "string") continue;
        const table = dbtTables.find(
          (candidate) =>
            candidate.kind === "dbt_source" &&
            candidate.name === (typeof sourceTable.identifier === "string" ? sourceTable.identifier : sourceTable.name),
        );
        if (!table) continue;
        if (isBlank(sourceTable.description) && table.description) {
          document.setIn(["sources", sourceIndex, "tables", tableIndex, "description"], table.description);
          descriptionsAdded += 1;
          changed = true;
        }
        if (Array.isArray(sourceTable.columns)) {
          for (let columnIndex = 0; columnIndex < sourceTable.columns.length; columnIndex += 1) {
            const column = sourceTable.columns[columnIndex];
            if (!isRecord(column) || typeof column.name !== "string") continue;
            const irColumn = table.columns.find((candidate) => candidate.name === column.name);
            if (!irColumn || !isBlank(column.description) || !irColumn.description) continue;
            document.setIn(
              ["sources", sourceIndex, "tables", tableIndex, "columns", columnIndex, "description"],
              irColumn.description,
            );
            descriptionsAdded += 1;
            changed = true;
          }
        }
      }
    }

    if (changed) {
      await assertRealPathInside(options.rootDir, file);
      await writeFileAtomic(file, document.toString({ lineWidth: 0 }));
      filesChanged += 1;
      logger.debug(`Updated dbt descriptions in ${file}.`);
    }
  }

  return { filesChanged, descriptionsAdded };
}

function findModelTable(
  tables: TableDef[],
  name: string,
  config: unknown,
): TableDef | undefined {
  const configuredAlias =
    isRecord(config) && typeof config.alias === "string" ? config.alias : undefined;
  return tables.find(
    (table) =>
      table.kind === "dbt_model" &&
      (table.name === name || table.name === configuredAlias),
  );
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
