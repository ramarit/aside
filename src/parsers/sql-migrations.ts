import {
  parse,
  type AlterEnumType,
  type AlterTableStatement,
  type ColumnConstraint,
  type CommentStatement,
  type CreateColumnDef,
  type CreateEnumType,
  type CreateIndexStatement,
  type CreateTableStatement,
  type DataTypeDef,
  type DropStatement,
  type Expr,
  type QColumn,
  type QName,
  type Statement,
  type TableConstraint,
} from "pgsql-ast-parser";
import type { AsideConfig } from "../config.js";
import {
  type ColumnDef,
  type EnumDef,
  type ForeignKeyDef,
  type IndexDef,
  type TableDef,
} from "../ir/types.js";
import { readTextFileCapped, relativePosix } from "../util/fs.js";
import type { Logger } from "../util/logger.js";
import { silentLogger } from "../util/logger.js";
import { buildLineStarts, lineAtOffset } from "../util/source.js";
import { isSerialType, normalizePostgresType } from "../util/sql-types.js";
import type { ParserResult } from "./types.js";
import { splitSqlStatements } from "./sql-split.js";

export interface SqlParseOptions {
  rootDir: string;
  files: string[];
  config: AsideConfig;
  logger?: Logger;
}

interface TableState {
  schema: string;
  name: string;
  sourceFile: string;
  sourceLine?: number;
  description?: string;
  columns: ColumnDef[];
  foreignKeys: ForeignKeyDef[];
  indexes: IndexDef[];
  constraints: Map<string, ConstraintRecord>;
}

type ConstraintRecord =
  | { kind: "primary key"; columns: string[] }
  | { kind: "unique"; columns: string[]; indexName?: string }
  | { kind: "foreign key"; foreignKey: ForeignKeyDef }
  | { kind: "check" };

interface EnumState {
  schema: string;
  name: string;
  values: string[];
  sourceFile: string;
  sourceLine?: number;
}

interface DbState {
  tables: Map<string, TableState>;
  enums: Map<string, EnumState>;
}

interface FileContext {
  rootDir: string;
  sourceFile: string;
  text: string;
  lineStarts: number[];
  chunkStart: number;
  state: DbState;
  logger: Logger;
}

export async function parseSqlMigrations(options: SqlParseOptions): Promise<ParserResult> {
  const logger = options.logger ?? silentLogger;
  const state: DbState = { tables: new Map(), enums: new Map() };

  for (const file of options.files) {
    const text = await readTextFileCapped(file, 20 * 1024 * 1024);
    if (!text) {
      logger.warn(`Skipping oversized or unreadable SQL migration ${relativePosix(options.rootDir, file)}.`);
      continue;
    }
    const lineStarts = buildLineStarts(text);
    const chunks = splitSqlStatements(text);
    for (const chunk of chunks) {
      let statements: Statement[];
      try {
        statements = parse(chunk.text, { locationTracking: true });
      } catch (error) {
        const line = lineAtOffset(lineStarts, chunk.start);
        logger.debug(
          `Skipping unsupported SQL in ${relativePosix(options.rootDir, file)}:${line}: ${
            error instanceof Error ? error.message.split("\n")[0] : String(error)
          }`,
        );
        continue;
      }

      for (const statement of statements) {
        const context: FileContext = {
          rootDir: options.rootDir,
          sourceFile: relativePosix(options.rootDir, file),
          text,
          lineStarts,
          chunkStart: chunk.start,
          state,
          logger,
        };
        try {
          applyStatement(statement, context);
        } catch (error) {
          context.logger.debug(
            `Skipping unsupported ${statement.type} statement in ${context.sourceFile}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    }
  }

  return {
    enums: [...state.enums.values()]
      .map<EnumDef>((value) => ({
        name: value.name,
        schema: value.schema,
        values: [...value.values],
        sourceFile: value.sourceFile,
        sourceLine: value.sourceLine,
      }))
      .sort((a, b) => `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`)),
    tables: [...state.tables.values()]
      .map<TableDef>((table) => ({
        name: table.name,
        schema: table.schema,
        kind: "table",
        sourceType: "sql-migrations",
        sourceFile: table.sourceFile,
        sourceLine: table.sourceLine,
        description: table.description,
        columns: table.columns,
        foreignKeys: dedupeForeignKeys(table.foreignKeys),
        indexes: dedupeIndexes(table.indexes),
        codeReferences: [],
      }))
      .sort((a, b) => `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`)),
  };
}

function applyStatement(statement: Statement, context: FileContext): void {
  switch (statement.type) {
    case "create enum":
      applyCreateEnum(statement, context);
      return;
    case "alter enum":
      applyAlterEnum(statement, context);
      return;
    case "create table":
      applyCreateTable(statement, context);
      return;
    case "alter table":
      applyAlterTable(statement, context);
      return;
    case "create index":
      applyCreateIndex(statement, context);
      return;
    case "comment":
      applyComment(statement, context);
      return;
    case "drop table":
    case "drop index":
    case "drop type":
      applyDrop(statement, context);
      return;
    case "create schema":
    case "begin":
    case "commit":
    case "rollback":
    case "start transaction":
    case "set":
    case "set timezone":
    case "set names":
    case "insert":
    case "update":
    case "delete":
    case "select":
    case "union":
    case "union all":
    case "truncate table":
    case "create extension":
    case "create sequence":
    case "alter sequence":
    case "create view":
    case "create materialized view":
    case "refresh materialized view":
    case "create function":
    case "drop function":
    case "do":
    case "raise":
      context.logger.debug(`Ignoring non-schema SQL statement "${statement.type}".`);
      return;
    default:
      context.logger.debug(`Ignoring unsupported SQL statement "${(statement as Statement).type}".`);
  }
}

function applyCreateEnum(statement: CreateEnumType, context: FileContext): void {
  const { schema, name } = qname(statement.name);
  const key = tableMapKey(schema, name);
  if (context.state.enums.has(key)) {
    context.logger.debug(`Enum ${displayName(schema, name)} is created more than once; keeping the first.`);
    return;
  }
  const enumState: EnumState = {
    schema,
    name,
    values: statement.values.map((value) => value.value),
    sourceFile: context.sourceFile,
    sourceLine: lineFor(statement, context),
  };
  context.state.enums.set(key, enumState);
  linkEnumToColumns(context.state, enumState);
}

function applyAlterEnum(statement: AlterEnumType, context: FileContext): void {
  const { schema, name } = qname(statement.name);
  const key = tableMapKey(schema, name);
  const enumState = context.state.enums.get(key);
  if (!enumState) {
    context.logger.debug(`ALTER TYPE ${displayName(schema, name)} targets an unknown enum.`);
    return;
  }

  if (statement.change.type === "add value") {
    const value = statement.change.add.value;
    if (!enumState.values.includes(value)) enumState.values.push(value);
    return;
  }

  if (statement.change.type === "rename") {
    const next = qname(statement.change.to);
    context.state.enums.delete(key);
    const oldDisplay = displayName(schema, name);
    enumState.name = next.name;
    enumState.schema = next.schema;
    context.state.enums.set(tableMapKey(next.schema, next.name), enumState);
    for (const table of context.state.tables.values()) {
      for (const column of table.columns) {
        if (column.enumName === oldDisplay || column.enumName === name) {
          column.enumName = next.name;
          column.type = next.name;
        }
      }
    }
    linkEnumToColumns(context.state, enumState);
  }
}

function applyCreateTable(statement: CreateTableStatement, context: FileContext): void {
  const { schema, name } = qname(statement.name);
  const key = tableMapKey(schema, name);
  if (statement.ifNotExists && context.state.tables.has(key)) return;

  const table: TableState = {
    schema,
    name,
    sourceFile: context.sourceFile,
    sourceLine: lineFor(statement, context),
    columns: [],
    foreignKeys: [],
    indexes: [],
    constraints: new Map(),
  };

  for (const definition of statement.columns) {
    if (definition.kind !== "column") {
      context.logger.debug(`Skipping ${definition.kind} in CREATE TABLE ${displayName(schema, name)}.`);
      continue;
    }
    const { column, foreignKeys, constraints } = createColumn(definition, table, context);
    table.columns.push(column);
    table.foreignKeys.push(...foreignKeys);
    for (const [constraintName, record] of constraints) {
      table.constraints.set(constraintName, record);
    }
  }

  for (const constraint of statement.constraints ?? []) {
    applyTableConstraint(table, constraint, context);
  }

  context.state.tables.set(key, table);
  linkEnumsForTable(context.state, table);
}

function createColumn(
  definition: CreateColumnDef,
  table: TableState,
  context: FileContext,
): { column: ColumnDef; foreignKeys: ForeignKeyDef[]; constraints: Map<string, ConstraintRecord> } {
  const type = dataTypeToString(definition.dataType);
  const column: ColumnDef = {
    name: definition.name.name,
    type,
    nullable: true,
    isPrimaryKey: false,
    isUnique: false,
    sourceFile: context.sourceFile,
    sourceLine: lineFor(definition, context),
  };

  const foreignKeys: ForeignKeyDef[] = [];
  const constraints = new Map<string, ConstraintRecord>();

  for (const constraint of definition.constraints ?? []) {
    switch (constraint.type) {
      case "not null":
        column.nullable = false;
        break;
      case "null":
        column.nullable = true;
        break;
      case "primary key":
        column.isPrimaryKey = true;
        column.nullable = false;
        addConstraintRecord(constraints, constraint.constraintName?.name, {
          kind: "primary key",
          columns: [column.name],
        });
        break;
      case "unique":
        column.isUnique = true;
        addConstraintRecord(constraints, constraint.constraintName?.name, {
          kind: "unique",
          columns: [column.name],
        });
        break;
      case "default":
        column.defaultValue = renderExpr(constraint.default);
        break;
      case "reference": {
        const foreignKey = makeForeignKey(
          [column.name],
          constraint.foreignTable,
          constraint.foreignColumns,
          constraint.onDelete,
          context.state,
          context.logger,
        );
        if (foreignKey) {
          foreignKeys.push(foreignKey);
          addConstraintRecord(constraints, constraint.constraintName?.name, {
            kind: "foreign key",
            foreignKey,
          });
        }
        break;
      }
      case "add generated":
        column.defaultValue = "autoincrement()";
        break;
      case "check":
        break;
      default:
        context.logger.debug(
          `Ignoring unsupported column constraint "${(constraint as ColumnConstraint).type}" on ${table.name}.${column.name}.`,
        );
    }
  }

  if (isSerialType(definition.dataType.kind === "array" ? "" : definition.dataType.name)) {
    column.defaultValue = "autoincrement()";
  }

  return { column, foreignKeys, constraints };
}

function applyTableConstraint(
  table: TableState,
  constraint: TableConstraint,
  context: FileContext,
): void {
  if (constraint.type === "check") return;

  if (constraint.type === "primary key") {
    const columns = constraint.columns.map((column) => column.name);
    for (const columnName of columns) {
      const column = findColumn(table, columnName);
      if (column) {
        column.isPrimaryKey = true;
        column.nullable = false;
      }
    }
    addConstraintRecord(table.constraints, constraint.constraintName?.name, {
      kind: "primary key",
      columns,
    });
    return;
  }

  if (constraint.type === "unique") {
    const columns = constraint.columns.map((column) => column.name);
    if (columns.length === 1) {
      const column = findColumn(table, columns[0]!);
      if (column) column.isUnique = true;
      addConstraintRecord(table.constraints, constraint.constraintName?.name, {
        kind: "unique",
        columns,
      });
    } else {
      const index: IndexDef = {
        name: constraint.constraintName?.name,
        columns,
        unique: true,
      };
      table.indexes.push(index);
      addConstraintRecord(table.constraints, constraint.constraintName?.name, {
        kind: "unique",
        columns,
        indexName: index.name,
      });
    }
    return;
  }

  if (constraint.type === "foreign key") {
    const localColumns = constraint.localColumns.map((column) => column.name);
    const foreignKey = makeForeignKey(
      localColumns,
      constraint.foreignTable,
      constraint.foreignColumns,
      constraint.onDelete,
      context.state,
      context.logger,
    );
    if (foreignKey) {
      table.foreignKeys.push(foreignKey);
      addConstraintRecord(table.constraints, constraint.constraintName?.name, {
        kind: "foreign key",
        foreignKey,
      });
    }
  }
}

function applyAlterTable(statement: AlterTableStatement, context: FileContext): void {
  const { schema, name } = qname(statement.table);
  const key = tableMapKey(schema, name);
  const table = context.state.tables.get(key);
  if (!table) {
    if (!statement.ifExists) {
      context.logger.debug(`ALTER TABLE ${displayName(schema, name)} targets an unknown table.`);
    }
    return;
  }

  for (const change of statement.changes) {
    switch (change.type) {
      case "rename": {
        const oldKey = tableMapKey(table.schema, table.name);
        const oldDisplay = displayName(table.schema, table.name);
        context.state.tables.delete(oldKey);
        const nextName = change.to.name;
        table.name = nextName;
        context.state.tables.set(tableMapKey(table.schema, table.name), table);
        const nextDisplay = displayName(table.schema, table.name);
        for (const candidate of context.state.tables.values()) {
          for (const foreignKey of candidate.foreignKeys) {
            if (foreignKey.referencedTable === oldDisplay) {
              foreignKey.referencedTable = nextDisplay;
            }
          }
        }
        break;
      }
      case "rename column": {
        const column = findColumn(table, change.column.name);
        if (!column) break;
        const oldName = column.name;
        const newName = change.to.name;
        column.name = newName;
        for (const foreignKey of table.foreignKeys) {
          foreignKey.columns = foreignKey.columns.map((value) => (value === oldName ? newName : value));
        }
        for (const index of table.indexes) {
          index.columns = index.columns.map((value) => (value === oldName ? newName : value));
        }
        for (const record of table.constraints.values()) {
          if (record.kind === "primary key" || record.kind === "unique") {
            record.columns = record.columns.map((value) => (value === oldName ? newName : value));
          }
        }
        break;
      }
      case "rename constraint": {
        const record = table.constraints.get(change.constraint.name);
        if (!record) break;
        table.constraints.delete(change.constraint.name);
        table.constraints.set(change.to.name, record);
        if (record.kind === "unique" && record.indexName) {
          const index = table.indexes.find((candidate) => candidate.name === record.indexName);
          if (index) index.name = change.to.name;
        }
        break;
      }
      case "add column": {
        if (change.ifNotExists && findColumn(table, change.column.name.name)) break;
        const { column, foreignKeys, constraints } = createColumn(change.column, table, context);
        table.columns.push(column);
        table.foreignKeys.push(...foreignKeys);
        for (const [constraintName, record] of constraints) {
          table.constraints.set(constraintName, record);
        }
        linkEnumsForTable(context.state, table);
        break;
      }
      case "drop column": {
        const columnName = change.column.name;
        const index = table.columns.findIndex((column) => column.name === columnName);
        if (index === -1) break;
        table.columns.splice(index, 1);
        table.foreignKeys = table.foreignKeys.filter((foreignKey) => !foreignKey.columns.includes(columnName));
        table.indexes = table.indexes.filter((candidate) => !candidate.columns.includes(columnName));
        for (const [constraintName, record] of table.constraints) {
          if (record.kind === "primary key" || record.kind === "unique") {
            record.columns = record.columns.filter((value) => value !== columnName);
            if (record.columns.length === 0) table.constraints.delete(constraintName);
          } else if (record.kind === "foreign key" && record.foreignKey.columns.includes(columnName)) {
            table.constraints.delete(constraintName);
          }
        }
        break;
      }
      case "alter column": {
        const column = findColumn(table, change.column.name);
        if (!column) break;
        const alter = change.alter;
        if (alter.type === "set type") {
          column.type = dataTypeToString(alter.dataType);
          const enumState = findEnumForType(context.state, alter.dataType);
          column.enumName = enumState?.name;
          if (enumState) column.type = enumState.name;
          column.sourceFile = context.sourceFile;
          column.sourceLine = lineFor(change, context);
        } else if (alter.type === "set default") {
          column.defaultValue = renderExpr(alter.default);
        } else if (alter.type === "drop default") {
          column.defaultValue = undefined;
        } else if (alter.type === "set not null") {
          column.nullable = false;
        } else if (alter.type === "drop not null") {
          column.nullable = true;
        } else if (alter.type === "add generated") {
          column.defaultValue = "autoincrement()";
        }
        break;
      }
      case "add constraint":
        applyTableConstraint(table, change.constraint, context);
        break;
      case "drop constraint": {
        const constraintName = change.constraint.name;
        const record = table.constraints.get(constraintName);
        if (!record) {
          context.logger.debug(
            `DROP CONSTRAINT ${constraintName} on ${displayName(table.schema, table.name)} could not be matched to a parsed constraint.`,
          );
          break;
        }
        table.constraints.delete(constraintName);
        if (record.kind === "foreign key") {
          table.foreignKeys = table.foreignKeys.filter((candidate) => candidate !== record.foreignKey);
        } else if (record.kind === "unique") {
          if (record.indexName) {
            table.indexes = table.indexes.filter((candidate) => candidate.name !== record.indexName);
          } else {
            for (const columnName of record.columns) {
              const column = findColumn(table, columnName);
              if (column) column.isUnique = false;
            }
          }
        } else if (record.kind === "primary key") {
          for (const columnName of record.columns) {
            const column = findColumn(table, columnName);
            if (column) column.isPrimaryKey = false;
          }
        }
        break;
      }
      case "owner":
        break;
      default:
        context.logger.debug(
          `Ignoring unsupported ALTER TABLE action "${(change as { type: string }).type}".`,
        );
    }
  }
}

function applyCreateIndex(statement: CreateIndexStatement, context: FileContext): void {
  const { schema, name } = qname(statement.table);
  const table = context.state.tables.get(tableMapKey(schema, name));
  if (!table) {
    context.logger.debug(`CREATE INDEX targets unknown table ${displayName(schema, name)}.`);
    return;
  }

  const columns: string[] = [];
  for (const expression of statement.expressions) {
    const expr = expression.expression;
    if (expr.type !== "ref" || expr.name === "*") {
      context.logger.debug(`Skipping expression index on ${displayName(schema, name)}.`);
      return;
    }
    columns.push(expr.name);
  }
  if (columns.length === 0) return;

  table.indexes.push({
    name: statement.indexName?.name,
    columns,
    unique: statement.unique === true,
  });
}

function applyComment(statement: CommentStatement, context: FileContext): void {
  const target = statement.on;
  if (target.type === "table") {
    const { schema, name } = qname(target.name);
    const table = context.state.tables.get(tableMapKey(schema, name));
    if (!table) {
      context.logger.debug(`COMMENT ON TABLE targets unknown table ${displayName(schema, name)}.`);
      return;
    }
    table.description = (statement.comment ?? "").trim() || undefined;
    return;
  }

  if (target.type === "column") {
    const columnTarget: QColumn = target.column;
    const schema = columnTarget.schema ?? "public";
    const table = context.state.tables.get(tableMapKey(schema, columnTarget.table));
    const column = table ? findColumn(table, columnTarget.column) : undefined;
    if (!column) {
      context.logger.debug(
        `COMMENT ON COLUMN targets unknown column ${displayName(schema, columnTarget.table)}.${columnTarget.column}.`,
      );
      return;
    }
    column.description = (statement.comment ?? "").trim() || undefined;
  }
}

function applyDrop(statement: DropStatement, context: FileContext): void {
  if (statement.type === "drop table") {
    const dropped = new Set<string>();
    for (const name of statement.names) {
      const { schema, name: tableName } = qname(name);
      const key = tableMapKey(schema, tableName);
      if (!context.state.tables.has(key) && !statement.ifExists) {
        context.logger.debug(`DROP TABLE targets unknown table ${displayName(schema, tableName)}.`);
      }
      context.state.tables.delete(key);
      dropped.add(displayName(schema, tableName));
    }
    for (const table of context.state.tables.values()) {
      table.foreignKeys = table.foreignKeys.filter(
        (foreignKey) => !dropped.has(foreignKey.referencedTable),
      );
    }
    return;
  }

  if (statement.type === "drop index") {
    for (const name of statement.names) {
      const schema = name.schema;
      const indexName = name.name;
      for (const table of context.state.tables.values()) {
        if (schema && table.schema !== schema) continue;
        table.indexes = table.indexes.filter((index) => index.name !== indexName);
      }
    }
    return;
  }

  if (statement.type === "drop type") {
    for (const name of statement.names) {
      const { schema, name: enumName } = qname(name);
      context.state.enums.delete(tableMapKey(schema, enumName));
    }
  }
}

function makeForeignKey(
  localColumns: string[],
  foreignTable: QName,
  foreignColumns: QName[],
  onDelete: string | undefined,
  state: DbState,
  logger: Logger,
): ForeignKeyDef | undefined {
  const target = qname(foreignTable);
  const targetTable = state.tables.get(tableMapKey(target.schema, target.name));
  let referencedColumns = foreignColumns.map((column) => column.name);
  if (referencedColumns.length === 0 && targetTable) {
    referencedColumns = targetTable.columns.filter((column) => column.isPrimaryKey).map((column) => column.name);
  }
  if (referencedColumns.length === 0) {
    logger.debug(`Could not resolve referenced columns for ${displayName(target.schema, target.name)}.`);
    return undefined;
  }
  return {
    columns: localColumns,
    referencedTable: displayName(target.schema, target.name),
    referencedColumns,
    onDelete,
  };
}

function linkEnumsForTable(state: DbState, table: TableState): void {
  for (const column of table.columns) {
    if (column.enumName) continue;
    const enumState = findEnumForTypeName(state, table.schema, column.type);
    if (enumState) {
      column.enumName = enumState.name;
      column.type = enumState.name;
    }
  }
}

function linkEnumToColumns(state: DbState, enumState: EnumState): void {
  for (const table of state.tables.values()) {
    for (const column of table.columns) {
      if (column.type === enumState.name || column.type === displayName(enumState.schema, enumState.name)) {
        column.enumName = enumState.name;
        column.type = enumState.name;
      }
    }
  }
}

function findEnumForType(state: DbState, dataType: DataTypeDef): EnumState | undefined {
  if (dataType.kind === "array") return findEnumForType(state, dataType.arrayOf);
  return findEnumForTypeName(state, dataType.schema ?? "public", dataType.name);
}

function findEnumForTypeName(state: DbState, schema: string, name: string): EnumState | undefined {
  const direct = state.enums.get(tableMapKey(schema, name));
  if (direct) return direct;
  if (schema === "public") {
    for (const enumState of state.enums.values()) {
      if (enumState.name === name) return enumState;
    }
  }
  return undefined;
}

function dataTypeToString(dataType: DataTypeDef): string {
  if (dataType.kind === "array") return `${dataTypeToString(dataType.arrayOf)}[]`;
  return normalizePostgresType(dataType.name, dataType.config ?? []);
}

function findColumn(table: TableState, name: string): ColumnDef | undefined {
  return table.columns.find((column) => column.name === name);
}

function addConstraintRecord(
  constraints: Map<string, ConstraintRecord>,
  name: string | undefined,
  record: ConstraintRecord,
): void {
  if (name) constraints.set(name, record);
}

function dedupeForeignKeys(values: ForeignKeyDef[]): ForeignKeyDef[] {
  const seen = new Set<string>();
  const output: ForeignKeyDef[] = [];
  for (const value of values) {
    const key = `${value.columns.join(",")}->${value.referencedTable}.${value.referencedColumns.join(",")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(value);
  }
  return output;
}

function dedupeIndexes(values: IndexDef[]): IndexDef[] {
  const seen = new Set<string>();
  const output: IndexDef[] = [];
  for (const value of values) {
    const key = `${value.name ?? ""}|${value.columns.join(",")}|${value.unique ? "u" : "n"}`;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(value);
  }
  return output;
}

function qname(value: QName): { schema: string; name: string } {
  return { schema: value.schema ?? "public", name: value.name };
}

function tableMapKey(schema: string, name: string): string {
  return `${schema}\0${name}`;
}

function displayName(schema: string, name: string): string {
  return schema === "public" ? name : `${schema}.${name}`;
}

function lineFor(node: { _location?: { start: number } }, context: FileContext): number | undefined {
  const offset = node._location?.start;
  if (offset === undefined) return undefined;
  return lineAtOffset(context.lineStarts, context.chunkStart + offset);
}

function renderExpr(expression: Expr): string {
  switch (expression.type) {
    case "string":
      return `'${expression.value.replaceAll("'", "''")}'`;
    case "integer":
      return String(expression.value);
    case "numeric":
      return String(expression.value);
    case "boolean":
      return expression.value ? "true" : "false";
    case "null":
      return "null";
    case "ref":
      return expression.name;
    case "keyword":
      return expression.keyword;
    case "parameter":
      return expression.name;
    case "call": {
      const args = expression.args.map(renderExpr).join(", ");
      return `${expression.function.name}(${args})`;
    }
    case "cast":
      return `(${renderExpr(expression.operand)})::${dataTypeToString(expression.to)}`;
    case "unary":
      return `${expression.op} ${renderExpr(expression.operand)}`;
    case "binary":
      return `${renderExpr(expression.left)} ${expression.op} ${renderExpr(expression.right)}`;
    case "list":
    case "array":
      return `(${expression.expressions.map(renderExpr).join(", ")})`;
    case "member":
      return `${renderExpr(expression.operand)}${expression.op}${String(expression.member)}`;
    case "arrayIndex":
      return `${renderExpr(expression.array)}[${renderExpr(expression.index)}]`;
    case "ternary":
      return `${renderExpr(expression.value)} ${expression.op} ${renderExpr(expression.lo)} AND ${renderExpr(expression.hi)}`;
    case "constant":
      return String(expression.value);
    case "default":
      return "default";
    case "extract":
      return `extract(${expression.field.name} from ${renderExpr(expression.from)})`;
    default:
      return "/* expression */";
  }
}
