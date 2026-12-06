import { getSchema } from "@mrleebo/prisma-ast";
import type {
  Attribute,
  BlockAttribute,
  Enum as PrismaEnum,
  Field,
  KeyValue,
  Model,
  Schema,
  Value,
} from "@mrleebo/prisma-ast";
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
import { readTextFileCapped, relativePosix } from "../util/fs.js";
import { stripOuterQuotes } from "../util/strings.js";
import { normalizeOnDelete } from "../util/sql-types.js";
import type { ParserResult } from "./types.js";

export interface PrismaParseOptions {
  rootDir: string;
  files: string[];
  config: AsideConfig;
  logger?: Logger;
}

interface PrismaEnumInfo {
  prismaName: string;
  dbName: string;
  schema: string;
  values: string[];
  sourceFile: string;
  sourceLine?: number;
}

interface PrismaModelInfo {
  prismaName: string;
  dbName: string;
  schema: string;
  sourceFile: string;
  sourceLine?: number;
  description?: string;
  model: Model;
  fieldLines: Map<string, { line: number; description?: string }>;
}

interface DocIndex {
  models: Map<string, { line: number; description?: string }>;
  enums: Map<string, { line: number; description?: string }>;
  fields: Map<string, Map<string, { line: number; description?: string }>>;
}

export async function parsePrisma(options: PrismaParseOptions): Promise<ParserResult> {
  const logger = options.logger ?? silentLogger;
  const enums: EnumDef[] = [];
  const enumInfo = new Map<string, PrismaEnumInfo>();
  const models: PrismaModelInfo[] = [];

  for (const file of options.files) {
    const text = await readTextFileCapped(file, 10 * 1024 * 1024);
    if (!text) {
      logger.warn(`Skipping oversized or unreadable Prisma schema ${relativePosix(options.rootDir, file)}.`);
      continue;
    }
    let schema: Schema;
    try {
      schema = getSchema(text);
    } catch (error) {
      throw new Error(
        `Could not parse Prisma schema ${relativePosix(options.rootDir, file)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    const sourceFile = relativePosix(options.rootDir, file);
    const docs = scanPrismaDocs(text);

    for (const block of schema.list) {
      if (block.type === "enum") {
        const info = buildEnumInfo(block, sourceFile, docs);
        enumInfo.set(info.prismaName, info);
        enums.push({
          name: info.dbName,
          schema: info.schema,
          values: info.values,
          sourceFile: info.sourceFile,
          sourceLine: info.sourceLine,
        });
      } else if (block.type === "model") {
        const blockAttrs = block.properties.filter(isBlockAttribute);
        if (blockAttrs.some((attribute) => attribute.name === "ignore")) {
          logger.debug(`Skipping ignored Prisma model ${block.name}.`);
          continue;
        }
        const map = blockAttrs.find((attribute) => attribute.name === "map");
        const schemaAttr = blockAttrs.find((attribute) => attribute.name === "schema");
        const doc = docs.models.get(block.name);
        models.push({
          prismaName: block.name,
          dbName: attrString(map) ?? block.name,
          schema: attrString(schemaAttr) ?? "public",
          sourceFile,
          sourceLine: doc?.line ?? block.location?.startLine,
          description: doc?.description,
          model: block,
          fieldLines: docs.fields.get(block.name) ?? new Map(),
        });
      } else if (block.type === "view" || block.type === "type") {
        logger.debug(`Skipping unsupported Prisma block "${block.type}" ${block.name}.`);
      }
    }
  }

  const modelByPrismaName = new Map(models.map((model) => [model.prismaName, model]));
  const tables: TableDef[] = [];

  for (const info of models) {
    const table = buildTable(info, modelByPrismaName, enumInfo, logger);
    tables.push(table);
  }

  return { enums, tables };
}

function buildTable(
  info: PrismaModelInfo,
  modelByPrismaName: Map<string, PrismaModelInfo>,
  enumInfo: Map<string, PrismaEnumInfo>,
  logger: Logger,
): TableDef {
  const fields = info.model.properties.filter(isField);
  const blockAttrs = info.model.properties.filter(isBlockAttribute);
  const fieldByName = new Map(fields.map((field) => [field.name, field]));

  const idArray = blockAttrArray(blockAttrs.find((attribute) => attribute.name === "id"));
  const compositePk = new Set(idArray);

  const columns: ColumnDef[] = [];
  const columnNames = new Set<string>();

  for (const field of fields) {
    // Prisma relation fields are virtual; the scalar FK column is a separate
    // field. Never emit the relation field itself as a database column.
    if (isModelType(field, modelByPrismaName)) continue;

    const columnName = fieldAttributeString(field, "map") ?? field.name;
    if (columnNames.has(columnName)) {
      logger.warn(
        `Prisma model ${info.prismaName} maps more than one field to column "${columnName}"; keeping the first.`,
      );
      continue;
    }
    columnNames.add(columnName);

    const enumType = enumInfo.get(fieldTypeName(field));
    const native = nativeAttribute(field);
    const type = enumType
      ? enumType.dbName
      : mapPrismaType(field, native, enumInfo, modelByPrismaName);

    const line = info.fieldLines.get(field.name);
    columns.push({
      name: columnName,
      type: field.array ? `${type}[]` : type,
      nullable: field.optional === true && field.array !== true,
      isPrimaryKey: hasFieldAttribute(field, "id") || compositePk.has(field.name),
      isUnique: hasFieldAttribute(field, "unique"),
      defaultValue: fieldDefault(field),
      enumName: enumType?.dbName,
      description: line?.description ?? field.comment?.replace(/^\/\/\/?\s*/, "").trim(),
      sourceFile: info.sourceFile,
      sourceLine: line?.line ?? field.location?.startLine,
    });
  }

  const foreignKeys: ForeignKeyDef[] = [];
  for (const field of fields) {
    const relationAttribute = fieldAttribute(field, "relation");
    if (!relationAttribute) continue;
    const relation = relationKeyValues(relationAttribute);
    const localFieldNames = relation.fields;
    const referencedFieldNames = relation.references;
    if (!localFieldNames || localFieldNames.length === 0) continue;

    const referencedModelName = fieldTypeName(field);
    const referencedModel = modelByPrismaName.get(referencedModelName);
    if (!referencedModel) {
      logger.debug(
        `Prisma relation ${info.prismaName}.${field.name} references unknown model ${referencedModelName}; skipping FK.`,
      );
      continue;
    }

    const referencedFieldByName = new Map(
      referencedModel.model.properties.filter(isField).map((candidate) => [candidate.name, candidate]),
    );
    const localColumns = localFieldNames
      .map((name) => fieldByName.get(name))
      .map((local) => (local ? fieldAttributeString(local, "map") ?? local.name : undefined))
      .filter((name): name is string => name !== undefined);
    const foreignColumns = (referencedFieldNames ?? ["id"])
      .map((name) => referencedFieldByName.get(name))
      .map((foreign) => (foreign ? fieldAttributeString(foreign, "map") ?? foreign.name : undefined))
      .filter((name): name is string => name !== undefined);

    if (localColumns.length === 0 || foreignColumns.length === 0) continue;
    foreignKeys.push({
      columns: localColumns,
      referencedTable: referencedModel.schema === "public"
        ? referencedModel.dbName
        : `${referencedModel.schema}.${referencedModel.dbName}`,
      referencedColumns: foreignColumns,
      onDelete: normalizeOnDelete(relation.onDelete),
    });
  }

  const indexes: IndexDef[] = [];
  for (const attribute of blockAttrs) {
    if (attribute.name === "index") {
      const mappedColumns = blockAttrArray(attribute)
        .map((name) => fieldByName.get(name))
        .map((field) => (field ? fieldAttributeString(field, "map") ?? field.name : undefined))
        .filter((name): name is string => name !== undefined);
      if (mappedColumns.length === 0) continue;
      indexes.push({
        name: blockAttrString(attribute, "map"),
        columns: mappedColumns,
        unique: false,
      });
    } else if (attribute.name === "unique") {
      const mappedColumns = blockAttrArray(attribute)
        .map((name) => fieldByName.get(name))
        .map((field) => (field ? fieldAttributeString(field, "map") ?? field.name : undefined))
        .filter((name): name is string => name !== undefined);
      if (mappedColumns.length === 0) continue;
      if (mappedColumns.length === 1) {
        const columnDef = columns.find((candidate) => candidate.name === mappedColumns[0]);
        if (columnDef) columnDef.isUnique = true;
      } else {
        indexes.push({
          name: blockAttrString(attribute, "map"),
          columns: mappedColumns,
          unique: true,
        });
      }
    }
  }

  return {
    name: info.dbName,
    schema: info.schema,
    kind: "table",
    sourceType: "prisma",
    sourceFile: info.sourceFile,
    sourceLine: info.sourceLine,
    description: info.description,
    columns,
    foreignKeys: dedupeForeignKeys(foreignKeys),
    indexes: dedupeIndexes(indexes),
    codeReferences: [],
  };
}

function buildEnumInfo(block: PrismaEnum, sourceFile: string, docs: DocIndex): PrismaEnumInfo {
  const attrs = block.enumerators.filter(isBlockAttribute);
  const map = attrs.find((attribute) => attribute.name === "map");
  const schemaAttr = attrs.find((attribute) => attribute.name === "schema");
  const doc = docs.enums.get(block.name);
  return {
    prismaName: block.name,
    dbName: attrString(map) ?? block.name,
    schema: attrString(schemaAttr) ?? "public",
    values: block.enumerators
      .filter((enumerator) => enumerator.type === "enumerator")
      .map((enumerator) => enumerator.name),
    sourceFile,
    sourceLine: doc?.line ?? block.location?.startLine,
  };
}

function mapPrismaType(
  field: Field,
  native: Attribute | undefined,
  enumInfo: Map<string, PrismaEnumInfo>,
  modelByPrismaName: Map<string, PrismaModelInfo>,
): string {
  const typeName = fieldTypeName(field);
  if (enumInfo.has(typeName)) return enumInfo.get(typeName)!.dbName;
  if (modelByPrismaName.has(typeName)) return typeName;
  if (field.fieldType && typeof field.fieldType === "object") return "unsupported";

  const nativeName = native?.name;
  const nativeArgs = (native?.args ?? [])
    .map((argument) => valueToNumberOrString(argument.value))
    .filter((value): value is number | string => value !== undefined);

  switch (nativeName) {
    case "Uuid":
      return "uuid";
    case "VarChar":
      return nativeArgs[0] !== undefined ? `varchar(${nativeArgs[0]})` : "varchar";
    case "Char":
      return nativeArgs[0] !== undefined ? `char(${nativeArgs[0]})` : "char";
    case "Text":
      return "text";
    case "Citext":
      return "citext";
    case "SmallInt":
      return "int2";
    case "Integer":
      return "int4";
    case "BigInt":
      return "int8";
    case "Real":
      return "float4";
    case "DoublePrecision":
      return "float8";
    case "Decimal":
      return nativeArgs.length > 0 ? `numeric(${nativeArgs.join(",")})` : "numeric";
    case "Money":
      return "money";
    case "Timestamp":
      return "timestamp";
    case "Timestamptz":
      return "timestamptz";
    case "Date":
      return "date";
    case "Time":
      return "time";
    case "Json":
      return "json";
    case "JsonB":
      return "jsonb";
    case "ByteA":
      return "bytea";
    case "Inet":
      return "inet";
    case "Bit":
      return "bit";
    case "VarBit":
      return "varbit";
    default:
      break;
  }

  switch (typeName) {
    case "String":
      return "text";
    case "Int":
      return "int4";
    case "BigInt":
      return "int8";
    case "Float":
      return "float8";
    case "Decimal":
      return "numeric";
    case "Boolean":
      return "bool";
    case "DateTime":
      return "timestamp";
    case "Json":
      return "jsonb";
    case "Bytes":
      return "bytea";
    default:
      return typeName.toLowerCase();
  }
}

function fieldDefault(field: Field): string | undefined {
  const attribute = fieldAttribute(field, "default");
  if (!attribute) return undefined;
  const value = attribute.args?.[0]?.value;
  if (value === undefined) return undefined;
  return renderPrismaValue(value);
}

function renderPrismaValue(value: Value | KeyValue): string {
  if (value === null) return "null";
  if (typeof value === "string") {
    const unquoted = stripOuterQuotes(value);
    return `'${unquoted.replaceAll("'", "''")}'`;
  }
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return `[${value.map(renderPrismaValue).join(",")}]`;
  if (isKeyValue(value)) return `${value.key}: ${renderPrismaValue(value.value)}`;
  if (isPrismaFunction(value)) {
    if (value.name === "dbgenerated") {
      const first = value.params?.[0];
      return first !== undefined ? stripOuterQuotes(String(first)) : "dbgenerated()";
    }
    const params = (value.params ?? []).map((param) => String(param)).join(", ");
    return `${value.name}(${params})`;
  }
  if (isRelationArray(value)) return `[${value.args.map(renderPrismaValue).join(",")}]`;
  if ((value as { type?: string }).type === "object") {
    const objectValue = value as unknown as PrismaObjectValue;
    return `{ ${objectValue.properties.map((property) => `${property.key}: ${renderPrismaValue(property.value)}`).join(", ")} }`;
  }
  return String(value);
}

function valueToNumberOrString(value: Value | KeyValue): number | string | undefined {
  if (typeof value === "number") return value;
  if (typeof value === "string") return stripOuterQuotes(value);
  if (isKeyValue(value)) return valueToNumberOrString(value.value);
  if (isPrismaFunction(value)) return value.name;
  return undefined;
}

function isKeyValue(value: unknown): value is KeyValue {
  return Boolean(value) && typeof value === "object" && (value as { type?: string }).type === "keyValue";
}

interface PrismaFunctionValue {
  type: "function";
  name: string;
  params?: Value[];
}

interface PrismaRelationArrayValue {
  type: "array";
  args: Value[];
}

interface PrismaObjectValue {
  type: "object";
  properties: KeyValue[];
}

function isPrismaFunction(value: unknown): value is PrismaFunctionValue {
  return Boolean(value) && typeof value === "object" && (value as { type?: string }).type === "function";
}

function isRelationArray(value: unknown): value is PrismaRelationArrayValue {
  return Boolean(value) && typeof value === "object" && (value as { type?: string }).type === "array";
}


function scanPrismaDocs(text: string): DocIndex {
  const index: DocIndex = { models: new Map(), enums: new Map(), fields: new Map() };
  const lines = text.split(/\r?\n/);
  let pendingDoc: string[] = [];
  let current: { kind: "model" | "enum"; name: string } | undefined;

  for (let i = 0; i < lines.length; i += 1) {
    const lineNumber = i + 1;
    const raw = lines[i] ?? "";
    const trimmed = raw.trim();

    if (trimmed.length === 0) {
      pendingDoc = [];
      continue;
    }

    if (trimmed.startsWith("///")) {
      pendingDoc.push(trimmed.replace(/^\/\/\/\s?/, ""));
      continue;
    }

    if (trimmed.startsWith("//")) {
      pendingDoc = [];
      continue;
    }

    const blockMatch = trimmed.match(/^(model|enum)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/);
    if (blockMatch) {
      const kind = blockMatch[1] as "model" | "enum";
      const name = blockMatch[2]!;
      const description = pendingDoc.join(" ").trim();
      current = { kind, name };
      pendingDoc = [];
      if (kind === "model") {
        index.models.set(name, { line: lineNumber, description: description || undefined });
      } else {
        index.enums.set(name, { line: lineNumber, description: description || undefined });
      }
      continue;
    }

    if (trimmed === "}") {
      current = undefined;
      pendingDoc = [];
      continue;
    }

    if (current?.kind === "model" && !trimmed.startsWith("@@")) {
      const fieldMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+/);
      if (fieldMatch) {
        const fieldName = fieldMatch[1]!;
        const description = pendingDoc.join(" ").trim();
        let fields = index.fields.get(current.name);
        if (!fields) {
          fields = new Map();
          index.fields.set(current.name, fields);
        }
        fields.set(fieldName, { line: lineNumber, description: description || undefined });
        pendingDoc = [];
        continue;
      }
    }

    pendingDoc = [];
  }

  return index;
}

function isField(value: unknown): value is Field {
  return Boolean(value) && typeof value === "object" && (value as { type?: string }).type === "field";
}

function isBlockAttribute(value: unknown): value is BlockAttribute {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    (value as { type?: string }).type === "attribute" &&
    (value as { kind?: string }).kind === "object"
  );
}

function isModelType(field: Field, modelByPrismaName: Map<string, PrismaModelInfo>): boolean {
  return modelByPrismaName.has(fieldTypeName(field));
}

function fieldTypeName(field: Field): string {
  if (typeof field.fieldType === "string") return field.fieldType;
  return field.fieldType.name;
}

function fieldAttribute(field: Field, name: string): Attribute | undefined {
  return field.attributes?.find(
    (attribute) => attribute.name === name && attribute.group === undefined,
  );
}

function nativeAttribute(field: Field): Attribute | undefined {
  return field.attributes?.find((attribute) => attribute.group === "db");
}

function hasFieldAttribute(field: Field, name: string): boolean {
  return field.attributes?.some((attribute) => attribute.name === name) ?? false;
}

function fieldAttributeString(field: Field, name: string): string | undefined {
  return attrString(fieldAttribute(field, name));
}

function attrString(attribute: Attribute | BlockAttribute | undefined): string | undefined {
  const value = attribute?.args?.[0]?.value;
  return typeof value === "string" ? stripOuterQuotes(value) : undefined;
}

function blockAttrString(attribute: BlockAttribute, key: string): string | undefined {
  for (const argument of attribute.args ?? []) {
    if (!isKeyValue(argument.value) || argument.value.key !== key) continue;
    return typeof argument.value.value === "string"
      ? stripOuterQuotes(argument.value.value)
      : undefined;
  }
  return undefined;
}

function blockAttrArray(attribute: BlockAttribute | undefined): string[] {
  const value = attribute?.args?.[0]?.value;
  if (!isRelationArray(value)) return [];
  return value.args
    .map((item) => (typeof item === "string" ? item : undefined))
    .filter((item): item is string => item !== undefined);
}

interface RelationKeyValues {
  fields?: string[];
  references?: string[];
  onDelete?: string;
}

function relationKeyValues(attribute: Attribute | undefined): RelationKeyValues {
  const values: RelationKeyValues = {};
  for (const argument of attribute?.args ?? []) {
    if (!isKeyValue(argument.value)) continue;
    const key = argument.value.key;
    if (key === "onDelete" && typeof argument.value.value === "string") {
      values.onDelete = stripOuterQuotes(argument.value.value);
      continue;
    }
    if (isRelationArray(argument.value.value)) {
      values[key as "fields" | "references"] = argument.value.value.args
        .map((item) => (typeof item === "string" ? item : undefined))
        .filter((item): item is string => item !== undefined);
    }
  }
  return values;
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
