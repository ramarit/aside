import { lineageEntity, type LineageEdge, type SchemaIR, type TableDef } from "../ir/types.js";

export interface ImpactedEntity {
  entity: string;
  column?: string;
  kind: LineageEdge["kind"];
  sourceFile?: string;
  sourceLine?: number;
  owner?: string;
  viaEntity: string;
  viaColumn?: string;
}

interface QueueItem {
  entity: string;
  column?: string;
}

/**
 * Traverse dbt/Snowflake lineage from an entity or column. Used by the diff
 * engine for downstream dbt impact and by the hosted cross-repo impact layer.
 */
export function computeDownstreamImpact(
  ir: SchemaIR,
  entity: string,
  column?: string,
): ImpactedEntity[] {
  const tables = new Map(ir.tables.map((table) => [lineageEntity(table), table]));
  const edges = ir.tables.flatMap((table) => table.lineage ?? []);
  const queue: QueueItem[] = [{ entity, column }];
  const visited = new Set<string>([`${entity}.${column ?? ""}`]);
  const impacts = new Map<string, ImpactedEntity>();

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of edges) {
      if (edge.upstream.entity !== current.entity) continue;
      if (current.column && edge.upstream.column && edge.upstream.column !== current.column) {
        continue;
      }
      if (
        current.column &&
        !edge.upstream.column &&
        !edge.downstream.entity.startsWith("exposure.")
      ) {
        continue;
      }

      const downstreamTable = tables.get(edge.downstream.entity);
      const downstreamColumn = downstreamTable && edge.downstream.column
        ? downstreamTable.columns.find((candidate) => candidate.name === edge.downstream.column)
        : undefined;

      const impact: ImpactedEntity = {
        entity: edge.downstream.entity,
        column: edge.downstream.column,
        kind: edge.kind,
        sourceFile:
          downstreamColumn?.sourceFile ?? downstreamTable?.sourceFile ?? edge.sourceFile,
        sourceLine:
          downstreamColumn?.sourceLine ?? downstreamTable?.sourceLine ?? edge.sourceLine,
        owner: downstreamTable?.owner,
        viaEntity: current.entity,
        viaColumn: current.column,
      };
      const key = `${impact.entity}.${impact.column ?? ""}`;
      if (!impacts.has(key)) impacts.set(key, impact);

      const nextColumn = edge.downstream.column;
      const nextKey = `${edge.downstream.entity}.${nextColumn ?? ""}`;
      if (!visited.has(nextKey)) {
        visited.add(nextKey);
        queue.push({ entity: edge.downstream.entity, column: nextColumn });
      }
    }
  }

  return [...impacts.values()].sort(
    (a, b) =>
      a.entity.localeCompare(b.entity) ||
      (a.column ?? "").localeCompare(b.column ?? ""),
  );
}

export function tableEntity(table: Pick<TableDef, "schema" | "name">): string {
  return lineageEntity(table);
}
