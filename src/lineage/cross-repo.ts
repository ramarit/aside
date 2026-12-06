import { lineageEntity, type SchemaIR, type TableDef } from "../ir/types.js";
import { computeDownstreamImpact, type ImpactedEntity } from "./impact.js";

export interface EntityMapping {
  /** App DB entity, e.g. "public.organizations". */
  from: string;
  /** Warehouse/dbt source entity, e.g. "raw_app.public.organizations". */
  to: string;
}

/**
 * Cross-repo impact helper used by the hosted Aside Cloud layer. Given an app
 * repo IR and a dbt/warehouse IR, return downstream models, marts, and
 * exposures affected by a dropped/renamed app column.
 */
export function computeCrossRepoImpact(
  appTable: Pick<TableDef, "schema" | "name"> | string,
  warehouseIR: SchemaIR,
  column?: string,
  mappings: EntityMapping[] = [],
): ImpactedEntity[] {
  const appEntity =
    typeof appTable === "string" ? appTable : lineageEntity(appTable);
  const mapping = mappings.find((candidate) => candidate.from === appEntity);
  return computeDownstreamImpact(warehouseIR, mapping?.to ?? appEntity, column);
}

export type { ImpactedEntity };
