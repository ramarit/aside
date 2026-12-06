import {
  lineageEntity,
  tableKey,
  type ColumnDef,
  type PiiCategory,
  type SchemaIR,
  type TableDef,
} from "../ir/types.js";
import { computeDownstreamImpact, type ImpactedEntity } from "../lineage/impact.js";

export interface EntityContext {
  entity: string;
  name: string;
  schema: string;
  kind: TableDef["kind"];
  sourceType: TableDef["sourceType"];
  description?: string;
  owner?: string;
  materialization?: TableDef["materialization"];
  columns: Array<{
    name: string;
    type: string;
    nullable: boolean;
    description?: string;
    enumName?: string;
    pii?: ColumnDef["pii"];
  }>;
  upstream: string[];
  usage?: TableDef["usage"];
}

export interface SourceOfTruthCandidate {
  entity: string;
  score: number;
  description?: string;
  owner?: string;
  usage?: TableDef["usage"];
}

export interface PiiColumnRecord {
  entity: string;
  column: string;
  category: PiiCategory;
  classified: boolean;
  description?: string;
}

/** MCP tool: get_entity_context(name). */
export function getEntityContext(ir: SchemaIR, name: string): EntityContext | undefined {
  const table = findEntity(ir, name);
  if (!table) return undefined;
  return {
    entity: lineageEntity(table),
    name: table.name,
    schema: table.schema,
    kind: table.kind,
    sourceType: table.sourceType,
    description: table.description,
    owner: table.owner,
    materialization: table.materialization,
    columns: table.columns.map((column) => ({
      name: column.name,
      type: column.type,
      nullable: column.nullable,
      description: column.description,
      enumName: column.enumName,
      pii: column.pii,
    })),
    upstream: [
      ...new Set(
        (table.lineage ?? [])
          .filter((edge) => edge.downstream.entity === lineageEntity(table))
          .map((edge) => edge.upstream.entity),
      ),
    ].sort(),
    usage: table.usage,
  };
}

/** MCP tool: get_downstream_impact(entity, column). */
export function getDownstreamImpactForEntity(
  ir: SchemaIR,
  name: string,
  column?: string,
): ImpactedEntity[] {
  const table = findEntity(ir, name);
  return computeDownstreamImpact(ir, table ? lineageEntity(table) : name, column);
}

/** MCP tool: list_pii_columns(filter). */
export function listPiiColumns(
  ir: SchemaIR,
  filter: { table?: string; category?: PiiCategory; unclassifiedOnly?: boolean } = {},
): PiiColumnRecord[] {
  const records: PiiColumnRecord[] = [];
  for (const table of ir.tables) {
    if (filter.table && !matchesEntity(table, filter.table)) continue;
    for (const column of table.columns) {
      if (!column.pii) continue;
      if (filter.category && column.pii.category !== filter.category) continue;
      if (filter.unclassifiedOnly && column.pii.classified) continue;
      records.push({
        entity: lineageEntity(table),
        column: column.name,
        category: column.pii.category,
        classified: column.pii.classified,
        description: column.description,
      });
    }
  }
  return records.sort(
    (a, b) => a.entity.localeCompare(b.entity) || a.column.localeCompare(b.column),
  );
}

/**
 * MCP tool: find_source_of_truth(query). Ranks candidates by documentation
 * completeness and Snowflake usage popularity, penalizing zombie tables.
 */
export function findSourceOfTruth(
  ir: SchemaIR,
  query: string,
  limit = 5,
): SourceOfTruthCandidate[] {
  const needle = query.trim().toLowerCase();
  return ir.tables
    .filter((table) => {
      if (!needle) return true;
      return (
        table.name.toLowerCase().includes(needle) ||
        table.schema.toLowerCase().includes(needle) ||
        (table.description ?? "").toLowerCase().includes(needle) ||
        table.columns.some((column) => column.name.toLowerCase().includes(needle))
      );
    })
    .map((table) => ({
      entity: lineageEntity(table),
      score: scoreTable(table),
      description: table.description,
      owner: table.owner,
      usage: table.usage,
    }))
    .sort((a, b) => b.score - a.score || a.entity.localeCompare(b.entity))
    .slice(0, limit);
}

function scoreTable(table: TableDef): number {
  const describedColumns = table.columns.filter((column) => column.description).length;
  const documentedRatio = table.columns.length === 0 ? 0 : describedColumns / table.columns.length;
  const piiColumns = table.columns.filter((column) => column.pii);
  const classifiedRatio =
    piiColumns.length === 0
      ? 1
      : piiColumns.filter((column) => column.pii?.classified).length / piiColumns.length;

  let score = 0;
  if (table.description) score += 2;
  score += documentedRatio * 3;
  if (table.owner) score += 1;
  score += classifiedRatio;
  if (table.usage) {
    score += Math.min(4, Math.log10(table.usage.queriesLast30d + 1));
    if (table.usage.popularityRank) score += Math.max(0, 2 - table.usage.popularityRank * 0.1);
    if (table.usage.isZombie) score -= 5;
  }
  return Math.round(score * 100) / 100;
}

function findEntity(ir: SchemaIR, name: string): TableDef | undefined {
  return ir.tables.find((table) => matchesEntity(table, name));
}

function matchesEntity(table: TableDef, name: string): boolean {
  const needle = name.trim().toLowerCase();
  return (
    table.name.toLowerCase() === needle ||
    tableKey(table).toLowerCase() === needle ||
    lineageEntity(table).toLowerCase() === needle
  );
}
