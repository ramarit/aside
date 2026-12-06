import {
  Node,
  SyntaxKind,
  type CallExpression,
  type Expression,
  type ObjectLiteralExpression,
  type PropertyAssignment,
  type SourceFile,
  type VariableDeclaration,
} from "ts-morph";
import type { AsideConfig } from "../config.js";
import {
  type ColumnDef,
  type EnumDef,
  type ForeignKeyDef,
  type IndexDef,
  type TableDef,
} from "../ir/types.js";
import type { Logger } from "../util/logger.js";
import { silentLogger } from "../util/logger.js";
import { relativePosix } from "../util/fs.js";
import { stripOuterQuotes } from "../util/strings.js";
import type { ParserResult } from "./types.js";
import { loadTsProject } from "./ts-project.js";

export interface DrizzleParseOptions {
  rootDir: string;
  files: string[];
  config: AsideConfig;
  logger?: Logger;
}

interface DrizzleEnumInfo {
  name: string;
  schema: string;
  values: string[];
  variableName?: string;
  sourceFile: string;
  sourceLine?: number;
}

interface RawColumn {
  codeName: string;
  name: string;
  type: string;
  nullable: boolean;
  isPrimaryKey: boolean;
  isUnique: boolean;
  defaultValue?: string;
  enumName?: string;
  description?: string;
  sourceFile: string;
  sourceLine?: number;
}

interface RawForeignKey {
  localColumns: string[];
  targetVariable?: string;
  targetTableName?: string;
  targetProperties: string[];
  onDelete?: string;
}

interface RawTable {
  variableName?: string;
  name: string;
  schema: string;
  sourceFile: string;
  sourceLine?: number;
  description?: string;
  columns: RawColumn[];
  foreignKeys: RawForeignKey[];
  indexes: IndexDef[];
}

interface CallChain {
  base?: CallExpression;
  methods: Array<{ name: string; call: CallExpression }>;
}

export async function parseDrizzle(options: DrizzleParseOptions): Promise<ParserResult> {
  const logger = options.logger ?? silentLogger;
  const project = await loadTsProject(options.files, options.rootDir);
  const enumMap = new Map<string, DrizzleEnumInfo>();
  const enums: EnumDef[] = [];

  for (const sourceFile of project.getSourceFiles()) {
    for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (calleeName(call) !== "pgEnum") continue;
      const info = readEnum(call, sourceFile, options.rootDir);
      if (!info) continue;
      const existing = enumMap.get(info.name);
      if (existing) {
        logger.warn(`Duplicate Drizzle enum "${info.name}" in ${info.sourceFile}; keeping the first.`);
        continue;
      }
      enumMap.set(info.name, info);
      if (info.variableName) enumMap.set(info.variableName, info);
      enums.push({
        name: info.name,
        schema: info.schema,
        values: info.values,
        sourceFile: info.sourceFile,
        sourceLine: info.sourceLine,
      });
    }
  }

  const rawTables: RawTable[] = [];
  for (const sourceFile of project.getSourceFiles()) {
    for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = calleeName(call);
      if (callee !== "pgTable" && !(isSchemaTableCall(call) && tableSchema(call) !== undefined)) {
        continue;
      }
      const table = readTable(call, sourceFile, options.rootDir, enumMap, logger);
      if (table) rawTables.push(table);
    }
  }

  const variableTableMap = new Map<string, RawTable>();
  for (const table of rawTables) {
    if (table.variableName && !variableTableMap.has(table.variableName)) {
      variableTableMap.set(table.variableName, table);
    }
  }

  // Drizzle's relations() helper is a common way to declare relationships
  // without repeating .references() on the column. Merge those FKs too.
  for (const sourceFile of project.getSourceFiles()) {
    for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (calleeName(call) !== "relations") continue;
      readRelations(call, variableTableMap, logger);
    }
  }

  const tables: TableDef[] = [];
  const seenTables = new Set<string>();
  for (const raw of rawTables) {
    const key = `${raw.schema}.${raw.name}`;
    if (seenTables.has(key)) {
      logger.warn(`Duplicate Drizzle table "${key}" in ${raw.sourceFile}; keeping the first.`);
      continue;
    }
    seenTables.add(key);

    const columns: ColumnDef[] = raw.columns.map((column) => ({
      name: column.name,
      type: column.type,
      nullable: column.nullable,
      isPrimaryKey: column.isPrimaryKey,
      isUnique: column.isUnique,
      defaultValue: column.defaultValue,
      enumName: column.enumName,
      description: column.description,
      sourceFile: column.sourceFile,
      sourceLine: column.sourceLine,
    }));

    const foreignKeys: ForeignKeyDef[] = [];
    for (const fk of raw.foreignKeys) {
      const target = fk.targetVariable
        ? variableTableMap.get(fk.targetVariable)
        : fk.targetTableName
          ? rawTables.find((candidate) => candidate.name === fk.targetTableName)
          : undefined;
      if (!target) {
        logger.debug(
          `Drizzle table ${raw.name} has a relation to an unresolved table; skipping FK.`,
        );
        continue;
      }
      const targetColumns = fk.targetProperties
        .map((property) => target.columns.find((column) => column.codeName === property))
        .map((column) => column?.name)
        .filter((name): name is string => name !== undefined);
      if (targetColumns.length !== fk.targetProperties.length) {
        logger.debug(`Drizzle relation ${raw.name} -> ${target.name} has unresolved columns; skipping FK.`);
        continue;
      }
      foreignKeys.push({
        columns: fk.localColumns,
        referencedTable: target.schema === "public" ? target.name : `${target.schema}.${target.name}`,
        referencedColumns: targetColumns,
        onDelete: fk.onDelete ? fk.onDelete.toLowerCase() : undefined,
      });
    }

    tables.push({
      name: raw.name,
      schema: raw.schema,
      kind: "table",
      sourceType: "drizzle",
      sourceFile: raw.sourceFile,
      sourceLine: raw.sourceLine,
      description: raw.description,
      columns,
      foreignKeys: dedupeForeignKeys(foreignKeys),
      indexes: dedupeIndexes(raw.indexes),
      codeReferences: [],
    });
  }

  return { enums, tables };
}

function readEnum(call: CallExpression, sourceFile: SourceFile, rootDir: string): DrizzleEnumInfo | undefined {
  const args = callArgs(call);
  const name = resolveString(args[0]);
  if (!name) return undefined;
  const values = resolveStringArray(args[1]);
  const variableName = call.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getName();
  return {
    name,
    schema: "public",
    values,
    variableName,
    sourceFile: relativePosix(rootDir, sourceFile.getFilePath()),
    sourceLine: call.getStartLineNumber(),
  };
}

function readTable(
  call: CallExpression,
  sourceFile: SourceFile,
  rootDir: string,
  enumMap: Map<string, DrizzleEnumInfo>,
  logger: Logger,
): RawTable | undefined {
  const args = callArgs(call);
  const name = resolveString(args[0]);
  if (!name) {
    logger.debug(`Unable to resolve Drizzle table name in ${sourceFile.getFilePath()}.`);
    return undefined;
  }

  const columnsExpression = unwrapExpression(args[1]);
  if (!columnsExpression || !Node.isObjectLiteralExpression(columnsExpression)) {
    logger.debug(`Drizzle table ${name} does not use an object literal for columns; skipping.`);
    return undefined;
  }

  const variableDeclaration = call.getFirstAncestorByKind(SyntaxKind.VariableDeclaration);
  const variableName = variableDeclaration?.getName();
  const description = variableDescription(variableDeclaration);
  const schema = tableSchema(call) ?? "public";
  const raw: RawTable = {
    variableName,
    name,
    schema,
    sourceFile: relativePosix(rootDir, sourceFile.getFilePath()),
    sourceLine: call.getStartLineNumber(),
    description,
    columns: [],
    foreignKeys: [],
    indexes: [],
  };

  for (const property of columnsExpression.getProperties()) {
    if (!Node.isPropertyAssignment(property)) continue;
    const column = readColumn(property, sourceFile, rootDir, enumMap);
    if (!column) continue;
    raw.columns.push(column.column);
    if (column.foreignKey) raw.foreignKeys.push(column.foreignKey);
  }

  const extra = args[2];
  if (extra) {
    readTableExtras(raw, extra, logger);
  }

  return raw;
}

function readColumn(
  property: PropertyAssignment,
  sourceFile: SourceFile,
  rootDir: string,
  enumMap: Map<string, DrizzleEnumInfo>,
): { column: RawColumn; foreignKey?: RawForeignKey } | undefined {
  const codeName = propertyName(property.getName());
  const initializer = unwrapExpression(property.getInitializer());
  if (!initializer) return undefined;
  const chain = flattenCallChain(initializer);
  if (!chain.base) return undefined;

  const baseName = calleeName(chain.base);
  const args = callArgs(chain.base);
  const columnName = resolveString(args[0]) ?? codeName;
  const options = readColumnOptions(args[1]);

  const enumInfo = enumMap.get(baseName);
  const type = enumInfo
    ? enumInfo.name
    : drizzleType(baseName, options);
  if (!type) return undefined;

  let nullable = true;
  let isPrimaryKey = false;
  let isUnique = false;
  let array = false;
  let defaultValue = isSerialName(baseName) ? "autoincrement()" : undefined;
  let onDelete: string | undefined;
  let foreignKey: RawForeignKey | undefined;

  for (const method of chain.methods) {
    const methodArgs = callArgs(method.call);
    switch (method.name) {
      case "array":
        array = true;
        break;
      case "notNull":
        nullable = false;
        break;
      case "primaryKey":
        isPrimaryKey = true;
        nullable = false;
        break;
      case "unique":
        isUnique = true;
        break;
      case "default":
        defaultValue = renderDefaultValue(methodArgs[0]);
        break;
      case "defaultNow":
        defaultValue = "now()";
        break;
      case "defaultRandom":
        defaultValue = "gen_random_uuid()";
        break;
      case "generatedAlwaysAsIdentity":
      case "generatedByDefaultAsIdentity":
        defaultValue = "autoincrement()";
        break;
      case "references": {
        const reference = readReference(methodArgs[0]);
        if (reference) {
          foreignKey = {
            localColumns: [columnName],
            targetVariable: reference.variable,
            targetProperties: reference.properties,
            onDelete: readOnDelete(methodArgs[1]),
          };
        }
        break;
      }
      case "onDelete":
        onDelete = resolveString(methodArgs[0]) ?? onDelete;
        break;
      default:
        break;
    }
  }

  if (foreignKey) foreignKey.onDelete = onDelete ?? foreignKey.onDelete;

  return {
    column: {
      codeName,
      name: columnName,
      type: array ? `${type}[]` : type,
      nullable,
      isPrimaryKey,
      isUnique,
      defaultValue,
      enumName: enumInfo?.name,
      description: leadingDescription(property),
      sourceFile: relativePosix(rootDir, sourceFile.getFilePath()),
      sourceLine: property.getStartLineNumber(),
    },
    foreignKey,
  };
}

function readRelations(
  call: CallExpression,
  variableTableMap: Map<string, RawTable>,
  logger: Logger,
): void {
  const args = callArgs(call);
  const sourceVariable = args[0] && Node.isIdentifier(args[0]) ? args[0].getText() : undefined;
  const sourceTable = sourceVariable ? variableTableMap.get(sourceVariable) : undefined;
  if (!sourceTable) return;

  const callback = unwrapExpression(args[1]);
  if (!callback || (!Node.isArrowFunction(callback) && !Node.isFunctionExpression(callback))) {
    return;
  }

  let body: Expression | undefined;
  const rawBody = callback.getBody();
  if (Node.isBlock(rawBody)) {
    const returnStatement = rawBody
      .getDescendantsOfKind(SyntaxKind.ReturnStatement)
      .find((statement) => statement.getExpression() !== undefined);
    body = unwrapExpression(returnStatement?.getExpression());
  } else if (Node.isExpression(rawBody)) {
    body = unwrapExpression(rawBody);
  }
  if (!body || !Node.isObjectLiteralExpression(body)) return;

  for (const property of body.getProperties()) {
    if (!Node.isPropertyAssignment(property)) continue;
    const value = unwrapExpression(property.getInitializer());
    if (!value || !Node.isCallExpression(value) || calleeName(value) !== "one") continue;
    const oneArgs = callArgs(value);
    const targetArgument = unwrapExpression(oneArgs[0]);
    const targetVariable =
      targetArgument && Node.isIdentifier(targetArgument) ? targetArgument.getText() : undefined;
    const options = unwrapExpression(oneArgs[1]);
    if (!options || !Node.isObjectLiteralExpression(options)) continue;

    const fields = readPropertyAccessList(arrayElements(objectPropertyExpression(options, "fields")));
    const references = readPropertyAccessList(
      arrayElements(objectPropertyExpression(options, "references")),
    );
    if (!fields || !references) continue;
    if (fields.variable !== sourceVariable) continue;

    const target = variableTableMap.get(references.variable) ?? (targetVariable ? variableTableMap.get(targetVariable) : undefined);
    if (!target) {
      logger.debug(`Drizzle relation on ${sourceTable.name} targets an unresolved table.`);
      continue;
    }

    const localColumns = fields.properties
      .map((property) => sourceTable.columns.find((column) => column.codeName === property))
      .map((column) => column?.name)
      .filter((name): name is string => name !== undefined);
    if (localColumns.length !== fields.properties.length) continue;

    sourceTable.foreignKeys.push({
      localColumns,
      targetVariable: references.variable,
      targetProperties: references.properties,
    });
  }
}

function readTableExtras(
  table: RawTable,
  extra: Expression,
  logger: Logger,
): void {
  const unwrapped = unwrapExpression(extra);
  if (!unwrapped) return;

  let tableParamName: string | undefined;
  let body: Expression | undefined;

  if (Node.isArrowFunction(unwrapped)) {
    tableParamName = unwrapped.getParameters()[0]?.getName();
    const rawBody = unwrapped.getBody();
    if (Node.isBlock(rawBody)) {
      const returnStatement = rawBody
        .getDescendantsOfKind(SyntaxKind.ReturnStatement)
        .find((statement) => statement.getExpression() !== undefined);
      body = returnStatement?.getExpression();
    } else if (Node.isExpression(rawBody)) {
      body = rawBody;
    }
  } else if (Node.isFunctionExpression(unwrapped)) {
    tableParamName = unwrapped.getParameters()[0]?.getName();
    const returnStatement = unwrapped
      .getDescendantsOfKind(SyntaxKind.ReturnStatement)
      .find((statement) => statement.getExpression() !== undefined);
    body = returnStatement?.getExpression();
  } else {
    body = unwrapped;
  }

  if (!body) return;
  body = unwrapExpression(body);
  if (!body) return;

  const expressions: Expression[] = [];
  if (Node.isArrayLiteralExpression(body)) {
    expressions.push(...body.getElements());
  } else if (Node.isObjectLiteralExpression(body)) {
    for (const property of body.getProperties()) {
      if (Node.isPropertyAssignment(property)) {
        const value = unwrapExpression(property.getInitializer());
        if (value) expressions.push(value);
      }
    }
  } else {
    expressions.push(body);
  }

  for (const expression of expressions) {
    const chain = flattenCallChain(unwrapExpression(expression));
    if (!chain.base) continue;
    const name = calleeName(chain.base);
    const baseArgs = callArgs(chain.base);

    if (name === "index" || name === "uniqueIndex") {
      const indexName = resolveString(baseArgs[0]);
      let columns: string[] = [];
      for (const method of chain.methods) {
        if (method.name !== "on") continue;
        columns = callArgs(method.call)
          .map((argument) => resolveLocalColumn(argument, tableParamName))
          .filter((column): column is string => column !== undefined);
      }
      if (columns.length === 0) continue;
      table.indexes.push({
        name: indexName,
        columns: columns.map((column) => sqlColumnName(table, column)),
        unique: name === "uniqueIndex",
      });
      continue;
    }

    if (name === "primaryKey") {
      const config = unwrapExpression(baseArgs[0]);
      if (!config || !Node.isObjectLiteralExpression(config)) continue;
      const columns = objectPropertyExpression(config, "columns");
      for (const argument of arrayElements(columns)) {
        const column = resolveLocalColumn(argument, tableParamName);
        const target = table.columns.find((candidate) => candidate.codeName === column);
        if (target) {
          target.isPrimaryKey = true;
          target.nullable = false;
        }
      }
      continue;
    }

    if (name === "unique") {
      let columns: string[] = [];
      for (const method of chain.methods) {
        if (method.name !== "on") continue;
        columns = callArgs(method.call)
          .map((argument) => resolveLocalColumn(argument, tableParamName))
          .filter((column): column is string => column !== undefined);
      }
      if (columns.length === 1) {
        const target = table.columns.find((candidate) => candidate.codeName === columns[0]);
        if (target) target.isUnique = true;
      } else if (columns.length > 1) {
        table.indexes.push({
          name: undefined,
          columns: columns.map((column) => sqlColumnName(table, column)),
          unique: true,
        });
      }
      continue;
    }

    if (name === "foreignKey") {
      const config = unwrapExpression(baseArgs[0]);
      if (!config || !Node.isObjectLiteralExpression(config)) continue;
      const localExpressions = arrayElements(objectPropertyExpression(config, "columns"));
      const foreignExpressions = arrayElements(objectPropertyExpression(config, "foreignColumns"));
      const localColumns = localExpressions
        .map((argument) => resolveLocalColumn(argument, tableParamName))
        .filter((column): column is string => column !== undefined)
        .map((column) => sqlColumnName(table, column));
      const foreign = readPropertyAccessList(foreignExpressions);
      if (localColumns.length === 0 || !foreign) continue;
      const onDelete = chain.methods
        .filter((method) => method.name === "onDelete")
        .map((method) => resolveString(callArgs(method.call)[0]))
        .find((value): value is string => value !== undefined);
      table.foreignKeys.push({
        localColumns,
        targetVariable: foreign.variable,
        targetProperties: foreign.properties,
        onDelete,
      });
      continue;
    }

    if (name === "check") continue;
    logger.debug(`Ignoring unsupported Drizzle table extra "${name}" on ${table.name}.`);
  }

}

function sqlColumnName(table: RawTable, codeName: string): string {
  return table.columns.find((column) => column.codeName === codeName)?.name ?? codeName;
}

function resolveLocalColumn(expression: Expression, tableParamName: string | undefined): string | undefined {
  const unwrapped = unwrapExpression(expression);
  if (!unwrapped) return undefined;
  if (Node.isCallExpression(unwrapped)) {
    const callee = unwrapped.getExpression();
    if (Node.isPropertyAccessExpression(callee)) {
      return resolveLocalColumn(callee.getExpression(), tableParamName);
    }
    return undefined;
  }
  if (!Node.isPropertyAccessExpression(unwrapped)) return undefined;
  const object = unwrapped.getExpression();
  if (!tableParamName || !Node.isIdentifier(object) || object.getText() !== tableParamName) {
    return undefined;
  }
  return propertyName(unwrapped.getName());
}

function readPropertyAccessList(
  expressions: Expression[],
): { variable: string; properties: string[] } | undefined {
  if (expressions.length === 0) return undefined;
  const first = unwrapExpression(expressions[0]);
  if (!first || !Node.isPropertyAccessExpression(first)) return undefined;
  const object = first.getExpression();
  if (!Node.isIdentifier(object)) return undefined;
  const variable = object.getText();
  const properties = expressions
    .map((expression) => {
      const unwrapped = unwrapExpression(expression);
      if (!unwrapped || !Node.isPropertyAccessExpression(unwrapped)) return undefined;
      const target = unwrapped.getExpression();
      if (!Node.isIdentifier(target) || target.getText() !== variable) return undefined;
      return propertyName(unwrapped.getName());
    })
    .filter((property): property is string => property !== undefined);
  if (properties.length !== expressions.length) return undefined;
  return { variable, properties };
}

function readReference(expression: Expression | undefined): { variable: string; properties: string[] } | undefined {
  const unwrapped = unwrapExpression(expression);
  if (!unwrapped || !Node.isArrowFunction(unwrapped)) return undefined;
  const rawBody = unwrapped.getBody();
  let body: Expression | undefined;
  if (Node.isBlock(rawBody)) {
    const returnStatement = rawBody.getDescendantsOfKind(SyntaxKind.ReturnStatement)[0];
    body = unwrapExpression(returnStatement?.getExpression());
  } else if (Node.isExpression(rawBody)) {
    body = unwrapExpression(rawBody);
  }
  if (!body || !Node.isPropertyAccessExpression(body)) return undefined;
  const object = body.getExpression();
  if (!Node.isIdentifier(object)) return undefined;
  return { variable: object.getText(), properties: [propertyName(body.getName())] };
}

function readOnDelete(expression: Expression | undefined): string | undefined {
  const unwrapped = unwrapExpression(expression);
  if (!unwrapped || !Node.isObjectLiteralExpression(unwrapped)) return undefined;
  const value = objectPropertyExpression(unwrapped, "onDelete");
  return value ? resolveString(value) : undefined;
}

function tableSchema(call: CallExpression): string | undefined {
  const callee = call.getExpression();
  if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== "table") return undefined;
  const target = unwrapExpression(callee.getExpression());
  if (!target) return undefined;
  if (Node.isCallExpression(target) && calleeName(target) === "pgSchema") {
    return resolveString(callArgs(target)[0]);
  }
  if (Node.isIdentifier(target)) {
    const declaration = findVariable(target);
    if (declaration) {
      const initializer = unwrapExpression(declaration.getInitializer());
      if (initializer && Node.isCallExpression(initializer) && calleeName(initializer) === "pgSchema") {
        return resolveString(callArgs(initializer)[0]);
      }
    }
  }
  return undefined;
}

function isSchemaTableCall(call: CallExpression): boolean {
  const callee = call.getExpression();
  return Node.isPropertyAccessExpression(callee) && callee.getName() === "table";
}

function drizzleType(name: string, options: ColumnOptions): string | undefined {
  switch (name) {
    case "text":
      return "text";
    case "varchar":
      return options.length !== undefined ? `varchar(${options.length})` : "varchar";
    case "char":
      return options.length !== undefined ? `char(${options.length})` : "char";
    case "uuid":
      return "uuid";
    case "integer":
    case "int":
      return "int4";
    case "smallint":
      return "int2";
    case "bigint":
      return "int8";
    case "serial":
      return "int4";
    case "smallserial":
      return "int2";
    case "bigserial":
      return "int8";
    case "boolean":
      return "bool";
    case "timestamp":
    case "datetime":
      return options.withTimezone ? "timestamptz" : "timestamp";
    case "time":
      return options.withTimezone ? "timetz" : "time";
    case "date":
      return "date";
    case "numeric":
    case "decimal":
      return options.precision !== undefined
        ? `numeric(${options.precision}${options.scale !== undefined ? `,${options.scale}` : ""})`
        : "numeric";
    case "real":
      return "float4";
    case "doublePrecision":
      return "float8";
    case "json":
      return "json";
    case "jsonb":
      return "jsonb";
    case "bytea":
      return "bytea";
    case "inet":
      return "inet";
    case "cidr":
      return "cidr";
    case "macaddr":
      return "macaddr";
    case "interval":
      return "interval";
    case "citext":
      return "citext";
    default:
      return name.toLowerCase();
  }
}

function isSerialName(name: string): boolean {
  return ["serial", "smallserial", "bigserial"].includes(name);
}

interface ColumnOptions {
  length?: number;
  precision?: number;
  scale?: number;
  withTimezone?: boolean;
}

function readColumnOptions(expression: Expression | undefined): ColumnOptions {
  const unwrapped = unwrapExpression(expression);
  if (!unwrapped || !Node.isObjectLiteralExpression(unwrapped)) return {};
  const result: ColumnOptions = {};
  const length = objectPropertyExpression(unwrapped, "length");
  if (length) result.length = resolveNumber(length);
  const precision = objectPropertyExpression(unwrapped, "precision");
  if (precision) result.precision = resolveNumber(precision);
  const scale = objectPropertyExpression(unwrapped, "scale");
  if (scale) result.scale = resolveNumber(scale);
  const withTimezone = objectPropertyExpression(unwrapped, "withTimezone");
  if (withTimezone) result.withTimezone = resolveBoolean(withTimezone);
  return result;
}

function renderDefaultValue(expression: Expression | undefined): string | undefined {
  const unwrapped = unwrapExpression(expression);
  if (!unwrapped) return undefined;
  if (Node.isStringLiteral(unwrapped) || Node.isNoSubstitutionTemplateLiteral(unwrapped)) {
    return `'${unwrapped.getLiteralText().replaceAll("'", "''")}'`;
  }
  if (Node.isNumericLiteral(unwrapped)) return unwrapped.getLiteralText();
  if (unwrapped.getKind() === SyntaxKind.TrueKeyword) return "true";
  if (unwrapped.getKind() === SyntaxKind.FalseKeyword) return "false";
  if (Node.isNullLiteral(unwrapped)) return "null";
  if (Node.isIdentifier(unwrapped) && unwrapped.getText() === "undefined") return undefined;
  if (Node.isTaggedTemplateExpression(unwrapped)) {
    return templateText(unwrapped.getTemplate());
  }
  if (Node.isCallExpression(unwrapped)) {
    const name = calleeName(unwrapped);
    if (name === "sql") {
      const first = callArgs(unwrapped)[0];
      if (first && Node.isTaggedTemplateExpression(first)) {
        return templateText(first.getTemplate());
      }
    }
    return `${name}()`;
  }
  return unwrapped.getText();
}

function templateText(template: Node): string {
  if (Node.isNoSubstitutionTemplateLiteral(template)) return template.getLiteralText().trim();
  return template.getText().replace(/^`/, "").replace(/`$/, "").trim();
}

function callArgs(call: CallExpression): Expression[] {
  return call.getArguments().filter(Node.isExpression);
}

function flattenCallChain(expression: Expression | undefined): CallChain {
  const unwrapped = unwrapExpression(expression);
  if (!unwrapped || !Node.isCallExpression(unwrapped)) return { methods: [] };
  const callee = unwrapped.getExpression();
  if (Node.isPropertyAccessExpression(callee)) {
    const target = unwrapExpression(callee.getExpression());
    if (target && Node.isCallExpression(target)) {
      const inner = flattenCallChain(target);
      return {
        base: inner.base,
        methods: [...inner.methods, { name: propertyName(callee.getName()), call: unwrapped }],
      };
    }
  }
  return { base: unwrapped, methods: [] };
}

function calleeName(call: CallExpression): string {
  const callee = call.getExpression();
  if (Node.isIdentifier(callee)) return callee.getText();
  if (Node.isPropertyAccessExpression(callee)) return callee.getName();
  return callee.getText();
}

function unwrapExpression(expression: Expression | undefined): Expression | undefined {
  let current = expression;
  while (current) {
    if (
      Node.isAsExpression(current) ||
      Node.isSatisfiesExpression(current) ||
      Node.isNonNullExpression(current) ||
      Node.isParenthesizedExpression(current)
    ) {
      current = current.getExpression();
      continue;
    }
    break;
  }
  return current;
}

function resolveString(expression: Expression | undefined): string | undefined {
  const unwrapped = unwrapExpression(expression);
  if (!unwrapped) return undefined;
  if (Node.isStringLiteral(unwrapped) || Node.isNoSubstitutionTemplateLiteral(unwrapped)) {
    return unwrapped.getLiteralText();
  }
  if (Node.isIdentifier(unwrapped)) {
    const declaration = findVariable(unwrapped);
    if (declaration) return resolveString(declaration.getInitializer());
  }
  return undefined;
}

function resolveStringArray(expression: Expression | undefined): string[] {
  const unwrapped = unwrapExpression(expression);
  if (!unwrapped) return [];
  if (Node.isArrayLiteralExpression(unwrapped)) {
    return unwrapped
      .getElements()
      .map((element) => resolveString(element))
      .filter((value): value is string => value !== undefined);
  }
  if (Node.isIdentifier(unwrapped)) {
    const declaration = findVariable(unwrapped);
    if (declaration) return resolveStringArray(declaration.getInitializer());
  }
  return [];
}

function resolveNumber(expression: Expression | undefined): number | undefined {
  const unwrapped = unwrapExpression(expression);
  if (!unwrapped) return undefined;
  if (Node.isNumericLiteral(unwrapped)) return Number(unwrapped.getLiteralText());
  if (Node.isIdentifier(unwrapped)) {
    const declaration = findVariable(unwrapped);
    if (declaration) return resolveNumber(declaration.getInitializer());
  }
  return undefined;
}

function resolveBoolean(expression: Expression | undefined): boolean | undefined {
  const unwrapped = unwrapExpression(expression);
  if (!unwrapped) return undefined;
  if (unwrapped.getKind() === SyntaxKind.TrueKeyword) return true;
  if (unwrapped.getKind() === SyntaxKind.FalseKeyword) return false;
  if (Node.isIdentifier(unwrapped)) {
    const declaration = findVariable(unwrapped);
    if (declaration) return resolveBoolean(declaration.getInitializer());
  }
  return undefined;
}

function findVariable(identifier: Node): VariableDeclaration | undefined {
  const sourceFile = identifier.getSourceFile();
  const local = sourceFile.getVariableDeclaration(identifier.getText());
  if (local) return local;
  for (const candidate of identifier.getProject().getSourceFiles()) {
    const declaration = candidate.getVariableDeclaration(identifier.getText());
    if (declaration) return declaration;
  }
  return undefined;
}

function objectPropertyExpression(
  object: ObjectLiteralExpression,
  name: string,
): Expression | undefined {
  for (const property of object.getProperties()) {
    if (!Node.isPropertyAssignment(property)) continue;
    if (property.getName() !== name) continue;
    return unwrapExpression(property.getInitializer());
  }
  return undefined;
}

function arrayElements(expression: Expression | undefined): Expression[] {
  const unwrapped = unwrapExpression(expression);
  if (!unwrapped || !Node.isArrayLiteralExpression(unwrapped)) return [];
  return unwrapped.getElements();
}

function variableDescription(declaration: VariableDeclaration | undefined): string | undefined {
  if (!declaration) return undefined;
  const statement = declaration.getVariableStatement();
  return leadingDescription(statement) ?? leadingDescription(declaration);
}

function leadingDescription(node: Node | undefined): string | undefined {
  if (!node) return undefined;
  const jsDocs = (node as unknown as { getJsDocs?: () => Array<{ getDescription?: () => string }> }).getJsDocs?.();
  if (jsDocs && jsDocs.length > 0) {
    const description = jsDocs
      .map((doc) => doc.getDescription?.() ?? "")
      .join(" ")
      .trim();
    if (description) return description;
  }
  const ranges = node.getLeadingCommentRanges();
  for (const range of [...ranges].reverse()) {
    const text = range.getText();
    if (!text.startsWith("/**")) continue;
    const clean = text
      .replace(/^\/\*\*?/, "")
      .replace(/\*\/$/, "")
      .split("\n")
      .map((line) => line.replace(/^\s*\*\s?/, "").trim())
      .filter(Boolean)
      .join(" ")
      .trim();
    if (clean) return clean;
  }
  return undefined;
}

function propertyName(name: string): string {
  return stripOuterQuotes(name);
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

