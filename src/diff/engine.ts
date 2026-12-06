import {
  tableKey,
  type CodeReference,
  type ColumnDef,
  type EnumDef,
  type ForeignKeyDef,
  type IndexDef,
  type PiiClassification,
  type SchemaIR,
  type TableDef,
} from "../ir/types.js";
import { compareStrings } from "../util/strings.js";
import { computeDownstreamImpact, type ImpactedEntity } from "../lineage/impact.js";

export type ChangeSeverity = "breaking" | "warning" | "info";

export type ChangeKind =
  | "table-dropped"
  | "table-added"
  | "table-description-changed"
  | "column-dropped"
  | "column-added"
  | "column-added-not-null"
  | "column-added-not-null-with-default"
  | "column-renamed"
  | "column-type-changed"
  | "column-type-changed-compatibly"
  | "column-nullability-tightened"
  | "column-nullability-loosened"
  | "column-default-changed"
  | "column-primary-key-changed"
  | "column-unique-changed"
  | "column-description-changed"
  | "pii-added"
  | "foreign-key-added"
  | "foreign-key-removed"
  | "foreign-key-action-changed"
  | "index-added"
  | "index-removed"
  | "unique-index-added"
  | "index-renamed"
  | "enum-added"
  | "enum-dropped"
  | "enum-value-added"
  | "enum-value-removed";

export interface SchemaChange {
  id: string;
  severity: ChangeSeverity;
  kind: ChangeKind;
  table?: string;
  column?: string;
  enumName?: string;
  message: string;
  before?: string;
  after?: string;
  pii?: PiiClassification;
  columnType?: string;
  nullable?: boolean;
  downstreamImpact?: ImpactedEntity[];
  codeReferences: CodeReference[];
  /** Source file responsible for this change, used in PR comment headers. */
  sourceFile?: string;
}

export interface DiffSummary {
  breaking: number;
  warning: number;
  info: number;
  total: number;
}

export interface SchemaDiff {
  baseRef?: string;
  headRef?: string;
  changes: SchemaChange[];
  summary: DiffSummary;
  unclassifiedPii: number;
  schemaFiles: string[];
}

type ChangeDraft = Omit<SchemaChange, "id">;

export interface DiffOptions {
  baseRef?: string;
  headRef?: string;
}

export function diffSchemas(
  base: SchemaIR,
  head: SchemaIR,
  options: DiffOptions = {},
): SchemaDiff {
  const changes: ChangeDraft[] = [];
  const baseTables = new Map(base.tables.map((table) => [irTableKey(table), table]));
  const headTables = new Map(head.tables.map((table) => [irTableKey(table), table]));

  for (const [key, baseTable] of baseTables) {
    if (headTables.has(key)) continue;
    changes.push({
      severity: "breaking",
      kind: "table-dropped",
      table: tableKey(baseTable),
      message: "Table dropped",
      before: tableKey(baseTable),
      codeReferences: referencesForTable([head, base], key),
      sourceFile: baseTable.sourceFile,
    });
  }

  for (const [key, headTable] of headTables) {
    const baseTable = baseTables.get(key);
    if (!baseTable) {
      changes.push({
        severity: "info",
        kind: "table-added",
        table: tableKey(headTable),
        message: "Table added",
        after: tableKey(headTable),
        codeReferences: referencesForTable([head], key),
        sourceFile: headTable.sourceFile,
      });
      for (const column of headTable.columns) {
        maybeAddPiiChange(
          changes,
          headTable,
          tableKey(headTable),
          undefined,
          column,
          [head],
          key,
          headTable.sourceFile,
        );
      }
      continue;
    }
    diffTable(baseTable, headTable, key, base, head, changes);
  }

  diffEnums(base.enums, head.enums, base, head, changes);

  for (const change of changes) {
    if (change.severity !== "breaking" && change.kind !== "pii-added") continue;
    const table =
      findTableForChange(head, change.table) ?? findTableForChange(base, change.table);
    if (!table) continue;
    const entity = `${table.schema}.${table.name}`;
    const headImpacts = computeDownstreamImpact(head, entity, change.column);
    const impacts = headImpacts.length > 0
      ? headImpacts
      : computeDownstreamImpact(base, entity, change.column);
    if (impacts.length > 0) change.downstreamImpact = impacts;
  }

  const sorted = changes.sort(compareChanges);
  const idCounts = new Map<string, number>();
  const withIds = sorted.map<SchemaChange>((change) => {
    const baseId = [
      change.kind,
      change.table ?? change.enumName ?? "",
      change.column ?? "",
      change.before ?? "",
      change.after ?? "",
    ]
      .filter(Boolean)
      .join(":");
    const count = (idCounts.get(baseId) ?? 0) + 1;
    idCounts.set(baseId, count);
    return { ...change, id: count === 1 ? baseId : `${baseId}#${count}` };
  });

  const summary: DiffSummary = {
    breaking: withIds.filter((change) => change.severity === "breaking").length,
    warning: withIds.filter((change) => change.severity === "warning").length,
    info: withIds.filter((change) => change.severity === "info").length,
    total: withIds.length,
  };

  return {
    baseRef: options.baseRef,
    headRef: options.headRef,
    changes: withIds,
    summary,
    unclassifiedPii: withIds.filter((change) => change.kind === "pii-added").length,
    schemaFiles: [...new Set(withIds.map((change) => change.sourceFile).filter(Boolean) as string[])].sort(),
  };
}

function diffTable(
  baseTable: TableDef,
  headTable: TableDef,
  key: string,
  base: SchemaIR,
  head: SchemaIR,
  changes: ChangeDraft[],
): void {
  const table = tableKey(headTable);

  if ((baseTable.description ?? "") !== (headTable.description ?? "")) {
    changes.push({
      severity: "info",
      kind: "table-description-changed",
      table,
      message: "Table description updated",
      before: baseTable.description,
      after: headTable.description,
      codeReferences: [],
      sourceFile: headTable.sourceFile,
    });
  }

  diffColumns(baseTable, headTable, key, base, head, changes);
  diffForeignKeys(baseTable, headTable, changes);
  diffIndexes(baseTable, headTable, changes);
}

function diffColumns(
  baseTable: TableDef,
  headTable: TableDef,
  key: string,
  base: SchemaIR,
  head: SchemaIR,
  changes: ChangeDraft[],
): void {
  const table = tableKey(headTable);
  const baseColumns = new Map(baseTable.columns.map((column) => [column.name, column]));
  const headColumns = new Map(headTable.columns.map((column) => [column.name, column]));

  const dropped = [...baseColumns.values()].filter((column) => !headColumns.has(column.name));
  const added = [...headColumns.values()].filter((column) => !baseColumns.has(column.name));

  const addedByType = new Map<string, ColumnDef[]>();
  for (const column of added) {
    const list = addedByType.get(column.type) ?? [];
    list.push(column);
    addedByType.set(column.type, list);
  }

  const pairedDrops = new Set<string>();
  const pairedAdds = new Set<string>();
  const renames: Array<{ before: ColumnDef; after: ColumnDef }> = [];

  for (const droppedColumn of dropped) {
    const candidates = (addedByType.get(droppedColumn.type) ?? []).filter(
      (candidate) => !pairedAdds.has(candidate.name),
    );
    if (candidates.length !== 1) continue;
    const renamedTo = candidates[0]!;
    pairedDrops.add(droppedColumn.name);
    pairedAdds.add(renamedTo.name);
    renames.push({ before: droppedColumn, after: renamedTo });
  }

  for (const rename of renames) {
    changes.push({
      severity: "breaking",
      kind: "column-renamed",
      table,
      column: rename.after.name,
      message: `Column renamed from ${rename.before.name} to ${rename.after.name} (${rename.after.type})`,
      before: rename.before.name,
      after: rename.after.name,
      codeReferences: referencesForColumns([head, base], key, [
        rename.before.name,
        rename.after.name,
      ]),
      sourceFile: rename.after.sourceFile ?? headTable.sourceFile,
    });
    maybeAddPiiChange(
      changes,
      headTable,
      table,
      rename.before,
      rename.after,
      [head, base],
      key,
      headTable.sourceFile,
    );
  }

  for (const column of dropped) {
    if (pairedDrops.has(column.name)) continue;
    changes.push({
      severity: "breaking",
      kind: "column-dropped",
      table,
      column: column.name,
      message: `Column dropped (${column.type})`,
      before: column.type,
      codeReferences: referencesForColumns([head, base], key, [column.name]),
      sourceFile: column.sourceFile ?? headTable.sourceFile,
    });
  }

  for (const column of added) {
    if (pairedAdds.has(column.name)) continue;
    if (!column.nullable && !column.defaultValue) {
      changes.push({
        severity: "breaking",
        kind: "column-added-not-null",
        table,
        column: column.name,
        message: `New NOT NULL column without a default (${column.type})`,
        after: column.type,
        codeReferences: referencesForColumns([head], key, [column.name]),
        sourceFile: column.sourceFile ?? headTable.sourceFile,
      });
    } else if (!column.nullable) {
      changes.push({
        severity: "warning",
        kind: "column-added-not-null-with-default",
        table,
        column: column.name,
        message: `New NOT NULL column with a default (${column.type})`,
        after: column.type,
        codeReferences: referencesForColumns([head], key, [column.name]),
        sourceFile: column.sourceFile ?? headTable.sourceFile,
      });
    } else {
      changes.push({
        severity: "info",
        kind: "column-added",
        table,
        column: column.name,
        message: `New nullable column (${column.type})`,
        after: column.type,
        codeReferences: referencesForColumns([head], key, [column.name]),
        sourceFile: column.sourceFile ?? headTable.sourceFile,
      });
    }
    maybeAddPiiChange(
      changes,
      headTable,
      table,
      undefined,
      column,
      [head],
      key,
      headTable.sourceFile,
    );
  }

  for (const [name, headColumn] of headColumns) {
    if (pairedAdds.has(name)) continue;
    const baseColumn = baseColumns.get(name);
    if (!baseColumn) continue;

    if (baseColumn.type !== headColumn.type) {
      const compatible = compatibleTypeChange(baseColumn.type, headColumn.type);
      changes.push({
        severity: compatible ? "info" : "breaking",
        kind: compatible ? "column-type-changed-compatibly" : "column-type-changed",
        table,
        column: name,
        message: compatible
          ? `Type changed compatibly (${baseColumn.type} → ${headColumn.type})`
          : `Type changed (${baseColumn.type} → ${headColumn.type})`,
        before: baseColumn.type,
        after: headColumn.type,
        codeReferences: compatible
          ? []
          : referencesForColumns([head, base], key, [name]),
        sourceFile: headColumn.sourceFile ?? headTable.sourceFile,
      });
    }

    if (baseColumn.nullable !== headColumn.nullable) {
      if (baseColumn.nullable && !headColumn.nullable) {
        const hasDefault = headColumn.defaultValue !== undefined;
        changes.push({
          severity: hasDefault ? "warning" : "breaking",
          kind: "column-nullability-tightened",
          table,
          column: name,
          message: hasDefault
            ? "Column made NOT NULL with a default"
            : "Column made NOT NULL without a default",
          before: "nullable",
          after: "not null",
          codeReferences: hasDefault
            ? []
            : referencesForColumns([head, base], key, [name]),
          sourceFile: headColumn.sourceFile ?? headTable.sourceFile,
        });
      } else {
        changes.push({
          severity: "info",
          kind: "column-nullability-loosened",
          table,
          column: name,
          message: "Column made nullable",
          before: "not null",
          after: "nullable",
          codeReferences: [],
          sourceFile: headColumn.sourceFile ?? headTable.sourceFile,
        });
      }
    }

    if ((baseColumn.defaultValue ?? "") !== (headColumn.defaultValue ?? "")) {
      changes.push({
        severity: "info",
        kind: "column-default-changed",
        table,
        column: name,
        message: "Default changed",
        before: baseColumn.defaultValue,
        after: headColumn.defaultValue,
        codeReferences: [],
        sourceFile: headColumn.sourceFile ?? headTable.sourceFile,
      });
    }

    if (baseColumn.isPrimaryKey !== headColumn.isPrimaryKey) {
      changes.push({
        severity: "warning",
        kind: "column-primary-key-changed",
        table,
        column: name,
        message: headColumn.isPrimaryKey ? "Primary key added" : "Primary key removed",
        codeReferences: [],
        sourceFile: headColumn.sourceFile ?? headTable.sourceFile,
      });
    }

    if (baseColumn.isUnique !== headColumn.isUnique) {
      changes.push({
        severity: headColumn.isUnique ? "warning" : "info",
        kind: "column-unique-changed",
        table,
        column: name,
        message: headColumn.isUnique ? "Unique constraint added" : "Unique constraint removed",
        codeReferences: [],
        sourceFile: headColumn.sourceFile ?? headTable.sourceFile,
      });
    }

    if ((baseColumn.description ?? "") !== (headColumn.description ?? "")) {
      changes.push({
        severity: "info",
        kind: "column-description-changed",
        table,
        column: name,
        message: "Column description updated",
        before: baseColumn.description,
        after: headColumn.description,
        codeReferences: [],
        sourceFile: headColumn.sourceFile ?? headTable.sourceFile,
      });
    }

    maybeAddPiiChange(
      changes,
      headTable,
      table,
      baseColumn,
      headColumn,
      [head, base],
      key,
      headTable.sourceFile,
    );
  }
}

function maybeAddPiiChange(
  changes: ChangeDraft[],
  headTable: TableDef,
  table: string,
  baseColumn: ColumnDef | undefined,
  headColumn: ColumnDef,
  irs: SchemaIR[],
  key: string,
  sourceFile: string,
): void {
  if (!headColumn.pii || headColumn.pii.classified) return;
  if (baseColumn?.pii && baseColumn.pii.category === headColumn.pii.category) return;

  changes.push({
    severity: "warning",
    kind: "pii-added",
    table,
    column: headColumn.name,
    message: `PII detected: ${headColumn.pii.category}`,
    after: headColumn.pii.category,
    pii: headColumn.pii,
    columnType: headColumn.type,
    nullable: headColumn.nullable,
    codeReferences: referencesForColumns(irs, key, [headColumn.name]),
    sourceFile: headColumn.sourceFile ?? sourceFile,
  });

  void headTable;
}

function diffForeignKeys(
  baseTable: TableDef,
  headTable: TableDef,
  changes: ChangeDraft[],
): void {
  const table = tableKey(headTable);
  const baseKeys = new Map(baseTable.foreignKeys.map((foreignKey) => [foreignKeyKey(foreignKey), foreignKey]));
  const headKeys = new Map(headTable.foreignKeys.map((foreignKey) => [foreignKeyKey(foreignKey), foreignKey]));

  for (const [foreignKey, value] of headKeys) {
    const base = baseKeys.get(foreignKey);
    if (!base) {
      changes.push({
        severity: "warning",
        kind: "foreign-key-added",
        table,
        message: `Foreign key added (${describeForeignKey(value)})`,
        after: describeForeignKey(value),
        codeReferences: [],
        sourceFile: headTable.sourceFile,
      });
    } else if ((base.onDelete ?? "") !== (value.onDelete ?? "")) {
      changes.push({
        severity: "warning",
        kind: "foreign-key-action-changed",
        table,
        message: `Foreign key ON DELETE changed (${base.onDelete ?? "no action"} → ${value.onDelete ?? "no action"})`,
        before: base.onDelete,
        after: value.onDelete,
        codeReferences: [],
        sourceFile: headTable.sourceFile,
      });
    }
  }

  for (const [foreignKey, value] of baseKeys) {
    if (headKeys.has(foreignKey)) continue;
    changes.push({
      severity: "warning",
      kind: "foreign-key-removed",
      table,
      message: `Foreign key removed (${describeForeignKey(value)})`,
      before: describeForeignKey(value),
      codeReferences: [],
      sourceFile: headTable.sourceFile,
    });
  }
}

function diffIndexes(
  baseTable: TableDef,
  headTable: TableDef,
  changes: ChangeDraft[],
): void {
  const table = tableKey(headTable);
  const baseIndexes = new Map(baseTable.indexes.map((index) => [indexSemanticKey(index), index]));
  const headIndexes = new Map(headTable.indexes.map((index) => [indexSemanticKey(index), index]));

  for (const [semanticKey, index] of headIndexes) {
    const base = baseIndexes.get(semanticKey);
    if (!base) {
      changes.push({
        severity: index.unique ? "warning" : "info",
        kind: index.unique ? "unique-index-added" : "index-added",
        table,
        message: `${index.unique ? "Unique index" : "Index"} added (${describeIndex(index)})`,
        after: describeIndex(index),
        codeReferences: [],
        sourceFile: headTable.sourceFile,
      });
    } else if ((base.name ?? "") !== (index.name ?? "")) {
      changes.push({
        severity: "info",
        kind: "index-renamed",
        table,
        message: `Index renamed (${base.name ?? "unnamed"} → ${index.name ?? "unnamed"})`,
        before: base.name,
        after: index.name,
        codeReferences: [],
        sourceFile: headTable.sourceFile,
      });
    }
  }

  for (const [semanticKey, index] of baseIndexes) {
    if (headIndexes.has(semanticKey)) continue;
    changes.push({
      severity: "info",
      kind: "index-removed",
      table,
      message: `Index removed (${describeIndex(index)})`,
      before: describeIndex(index),
      codeReferences: [],
      sourceFile: headTable.sourceFile,
    });
  }
}

function diffEnums(
  baseEnums: EnumDef[],
  headEnums: EnumDef[],
  base: SchemaIR,
  head: SchemaIR,
  changes: ChangeDraft[],
): void {
  const baseMap = new Map(baseEnums.map((value) => [irEnumKey(value), value]));
  const headMap = new Map(headEnums.map((value) => [irEnumKey(value), value]));

  for (const [key, value] of baseMap) {
    if (headMap.has(key)) continue;
    changes.push({
      severity: "breaking",
      kind: "enum-dropped",
      enumName: enumDisplay(value),
      message: "Enum dropped",
      before: enumDisplay(value),
      codeReferences: referencesForEnum([head, base], value),
      sourceFile: value.sourceFile,
    });
  }

  for (const [key, value] of headMap) {
    const baseEnum = baseMap.get(key);
    if (!baseEnum) {
      changes.push({
        severity: "info",
        kind: "enum-added",
        enumName: enumDisplay(value),
        message: "Enum added",
        after: enumDisplay(value),
        codeReferences: referencesForEnum([head], value),
        sourceFile: value.sourceFile,
      });
      continue;
    }

    const baseValues = new Set(baseEnum.values);
    const headValues = new Set(value.values);
    for (const enumValue of value.values) {
      if (baseValues.has(enumValue)) continue;
      changes.push({
        severity: "info",
        kind: "enum-value-added",
        enumName: enumDisplay(value),
        message: `Enum value added: ${enumValue}`,
        after: enumValue,
        codeReferences: referencesForEnum([head], value),
        sourceFile: value.sourceFile,
      });
    }
    for (const enumValue of baseEnum.values) {
      if (headValues.has(enumValue)) continue;
      changes.push({
        severity: "breaking",
        kind: "enum-value-removed",
        enumName: enumDisplay(value),
        message: `Enum value removed: ${enumValue}`,
        before: enumValue,
        codeReferences: referencesForEnum([head, base], value),
        sourceFile: value.sourceFile,
      });
    }
  }
}

function referencesForTable(irs: SchemaIR[], tableMapKey: string): CodeReference[] {
  const references: CodeReference[] = [];
  for (const ir of irs) {
    const table = ir.tables.find((candidate) => irTableKey(candidate) === tableMapKey);
    if (table) references.push(...table.codeReferences);
  }
  return dedupeReferences(references);
}

function referencesForColumns(
  irs: SchemaIR[],
  tableMapKey: string,
  columnNames: string[],
): CodeReference[] {
  const names = new Set(columnNames);
  const references: CodeReference[] = [];
  for (const ir of irs) {
    const table = ir.tables.find((candidate) => irTableKey(candidate) === tableMapKey);
    if (!table) continue;
    references.push(
      ...table.codeReferences.filter((reference) => reference.columnName && names.has(reference.columnName)),
    );
  }
  if (references.length === 0) {
    for (const ir of irs) {
      const table = ir.tables.find((candidate) => irTableKey(candidate) === tableMapKey);
      if (table) {
        references.push(...table.codeReferences.filter((reference) => !reference.columnName));
      }
    }
  }
  return dedupeReferences(references);
}

function referencesForEnum(irs: SchemaIR[], enumDef: EnumDef): CodeReference[] {
  const references: CodeReference[] = [];
  for (const ir of irs) {
    for (const table of ir.tables) {
      const usesEnum = table.columns.some(
        (column) => column.enumName === enumDef.name || column.type === enumDef.name,
      );
      if (!usesEnum) continue;
      references.push(...table.codeReferences);
    }
  }
  return dedupeReferences(references);
}

function dedupeReferences(references: CodeReference[]): CodeReference[] {
  const seen = new Set<string>();
  return references
    .filter((reference) => {
      const key = `${reference.file}:${reference.line}:${reference.columnName ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 10);
}

function compatibleTypeChange(before: string, after: string): boolean {
  if (before === after) return true;

  const beforeArray = before.endsWith("[]");
  const afterArray = after.endsWith("[]");
  if (beforeArray || afterArray) {
    if (!beforeArray || !afterArray) return false;
    return compatibleTypeChange(before.slice(0, -2), after.slice(0, -2));
  }

  const beforeText = textType(before);
  const afterText = textType(after);
  if (beforeText && afterText) {
    if (beforeText.kind === "text" || afterText.kind === "text") {
      return afterText.kind === "text" || beforeText.kind === "char";
    }
    if (beforeText.kind === "varchar" && afterText.kind === "varchar") {
      if (afterText.length === undefined) return true;
      if (beforeText.length === undefined) return false;
      return afterText.length >= beforeText.length;
    }
    if (beforeText.kind === "char" && afterText.kind === "char") {
      return (afterText.length ?? 1) >= (beforeText.length ?? 1);
    }
    if (beforeText.kind === "varchar" && afterText.kind === "char") return false;
    if (beforeText.kind === "char" && afterText.kind === "varchar") return true;
  }

  const integers = new Map([
    ["int2", 2],
    ["int4", 4],
    ["int8", 8],
  ]);
  if (integers.has(before) && integers.has(after)) {
    return integers.get(after)! >= integers.get(before)!;
  }

  if (before === "float4" && after === "float8") return true;
  if (before === "json" && after === "jsonb") return true;

  const beforeNumeric = numericType(before);
  const afterNumeric = numericType(after);
  if (beforeNumeric && afterNumeric) {
    if (afterNumeric.precision === undefined) return true;
    if (beforeNumeric.precision === undefined) return false;
    const beforeScale = beforeNumeric.scale ?? 0;
    const afterScale = afterNumeric.scale ?? 0;
    return (
      afterNumeric.precision - afterScale >= beforeNumeric.precision - beforeScale &&
      afterScale >= beforeScale
    );
  }

  return false;
}

function textType(type: string): { kind: "text" | "varchar" | "char"; length?: number } | undefined {
  if (type === "text") return { kind: "text" };
  const match = type.match(/^(varchar|char)(?:\((\d+)\))?$/);
  if (!match) return undefined;
  return {
    kind: match[1] as "varchar" | "char",
    length: match[2] ? Number(match[2]) : undefined,
  };
}

function numericType(type: string): { precision?: number; scale?: number } | undefined {
  if (type === "numeric") return {};
  const match = type.match(/^numeric\((\d+)(?:,(\d+))?\)$/);
  if (!match) return undefined;
  return {
    precision: Number(match[1]),
    scale: match[2] ? Number(match[2]) : 0,
  };
}

function compareChanges(a: ChangeDraft, b: ChangeDraft): number {
  const severityOrder: Record<ChangeSeverity, number> = { breaking: 0, warning: 1, info: 2 };
  return (
    severityOrder[a.severity] - severityOrder[b.severity] ||
    compareStrings(a.table ?? a.enumName ?? "", b.table ?? b.enumName ?? "") ||
    compareStrings(a.column ?? "", b.column ?? "") ||
    compareStrings(a.kind, b.kind) ||
    compareStrings(a.message, b.message)
  );
}

function irTableKey(table: TableDef): string {
  return `${table.schema}.${table.name}`;
}

function findTableForChange(ir: SchemaIR, display: string | undefined): TableDef | undefined {
  if (!display) return undefined;
  return ir.tables.find((table) => tableKey(table) === display);
}

function irEnumKey(value: EnumDef): string {
  return `${value.schema}.${value.name}`;
}

function enumDisplay(value: EnumDef): string {
  return value.schema === "public" ? value.name : `${value.schema}.${value.name}`;
}

function foreignKeyKey(value: ForeignKeyDef): string {
  return `${value.columns.join(",")}->${value.referencedTable}.${value.referencedColumns.join(",")}`;
}

function describeForeignKey(value: ForeignKeyDef): string {
  return `${value.columns.join(",")} → ${value.referencedTable}.${value.referencedColumns.join(",")}`;
}

function indexSemanticKey(value: IndexDef): string {
  return `${value.columns.join(",")}|${value.unique ? "u" : "n"}`;
}

function describeIndex(value: IndexDef): string {
  return `${value.unique ? "unique " : ""}${value.columns.join(", ")}`;
}
