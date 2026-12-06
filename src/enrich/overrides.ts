import type { AsideConfig } from "../config.js";
import type { SchemaIR } from "../ir/types.js";
import { columnKey, tableKey } from "../ir/types.js";
import type { Logger } from "../util/logger.js";
import { silentLogger } from "../util/logger.js";

export interface OverrideStats {
  tables: number;
  columns: number;
  unmatched: string[];
}

/**
 * Apply manual overrides last so `withaside sync` never overwrites a user's
 * descriptions, owners, or acknowledged PII classifications.
 */
export function applyOverrides(
  ir: SchemaIR,
  config: AsideConfig,
  logger: Logger = silentLogger,
): OverrideStats {
  const stats: OverrideStats = { tables: 0, columns: 0, unmatched: [] };
  const tableEntries = Object.entries(config.overrides.tables);
  const columnEntries = Object.entries(config.overrides.columns);

  for (const [key, override] of tableEntries) {
    const table = ir.tables.find((candidate) => tableKey(candidate) === key || candidate.name === key);
    if (!table) {
      stats.unmatched.push(`tables.${key}`);
      continue;
    }
    if (override.owner !== undefined) table.owner = override.owner;
    if (override.description !== undefined) table.description = override.description;
    stats.tables += 1;
  }

  for (const [key, override] of columnEntries) {
    const match = findColumn(ir, key);
    if (!match) {
      stats.unmatched.push(`columns.${key}`);
      continue;
    }
    if (override.description !== undefined) match.column.description = override.description;
    if (override.pii) {
      match.column.pii = {
        category: override.pii.category,
        confidence: "high",
        source: "manual",
        classified: override.pii.classified ?? true,
      };
    }
    stats.columns += 1;
  }

  if (stats.unmatched.length > 0) {
    logger.warn(
      `Unmatched aside.config.json override${stats.unmatched.length === 1 ? "" : "s"}: ${stats.unmatched.join(", ")}`,
    );
  }

  return stats;
}

function findColumn(ir: SchemaIR, key: string) {
  for (const table of ir.tables) {
    const candidates = [
      `${tableKey(table)}.`,
      `${table.name}.`,
    ];
    for (const prefix of candidates) {
      if (!key.startsWith(prefix)) continue;
      const columnName = key.slice(prefix.length);
      const column = table.columns.find((candidate) => candidate.name === columnName);
      if (column) return { table, column, key: columnKey(table, column) };
    }
  }
  return undefined;
}
