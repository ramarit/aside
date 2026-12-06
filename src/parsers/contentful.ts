import {
  Node,
  SyntaxKind,
  type CallExpression,
  type Expression,
  type ObjectLiteralExpression,
} from "ts-morph";
import type { AsideConfig } from "../config.js";
import {
  type ColumnDef,
  type EnumDef,
  type ForeignKeyDef,
  type TableDef,
} from "../ir/types.js";
import { readTextFileCapped, relativePosix } from "../util/fs.js";
import type { Logger } from "../util/logger.js";
import { silentLogger } from "../util/logger.js";
import { stripOuterQuotes } from "../util/strings.js";
import type { ParserResult } from "./types.js";
import { loadTsProject } from "./ts-project.js";

export interface ContentfulParseOptions {
  rootDir: string;
  files: string[];
  config: AsideConfig;
  logger?: Logger;
  live?: boolean;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  spaceId?: string;
  token?: string;
}

interface ContentfulValidation {
  in?: unknown[];
  linkContentType?: string[];
}

interface ContentfulItems {
  type?: string;
  linkType?: string;
  validations?: ContentfulValidation[];
}

interface ContentfulFieldState {
  id: string;
  name?: string;
  type: string;
  required: boolean;
  validations: ContentfulValidation[];
  items?: ContentfulItems;
  linkType?: string;
  sourceFile: string;
  sourceLine?: number;
}

interface ContentfulTypeState {
  id: string;
  name?: string;
  description?: string;
  fields: Map<string, ContentfulFieldState>;
  sourceFile: string;
  sourceLine?: number;
}

interface ContentfulState {
  types: Map<string, ContentfulTypeState>;
}

interface MigrationContext {
  rootDir: string;
  state: ContentfulState;
  variables: Map<string, Expression>;
  variableTypes: Map<string, string>;
  variableFields: Map<string, { typeId: string; fieldId: string }>;
  sourceFile: string;
  logger: Logger;
}

export async function parseContentful(options: ContentfulParseOptions): Promise<ParserResult> {
  const logger = options.logger ?? silentLogger;
  const state: ContentfulState = { types: new Map() };

  if (options.live) {
    const items = await fetchContentfulContentTypes(options);
    applyContentTypeItems(items, state, "contentful-live", undefined, logger);
    return contentfulStateToResult(state);
  }

  const jsonFiles = options.files.filter((file) => file.endsWith(".json")).sort();
  const scriptFiles = options.files
    .filter((file) => /\.(?:[cm]?[jt]s)$/.test(file))
    .sort();

  for (const file of jsonFiles) {
    const text = await readTextFileCapped(file, 20 * 1024 * 1024);
    if (!text) {
      logger.warn(`Skipping oversized or unreadable Contentful export ${relativePosix(options.rootDir, file)}.`);
      continue;
    }
    const raw = JSON.parse(text) as unknown;
    const sourceFile = relativePosix(options.rootDir, file);
    const items = extractContentTypeItems(raw);
    applyContentTypeItems(items, state, sourceFile, undefined, logger);
  }

  if (scriptFiles.length > 0) {
    await parseContentfulMigrations(scriptFiles, options.rootDir, state, logger);
  }

  return contentfulStateToResult(state);
}

export async function fetchContentfulContentTypes(
  options: Pick<ContentfulParseOptions, "env" | "fetchImpl" | "spaceId" | "token">,
): Promise<unknown[]> {
  const env = options.env ?? process.env;
  const spaceId = options.spaceId ?? env.CONTENTFUL_SPACE_ID;
  const environment = env.CONTENTFUL_ENVIRONMENT ?? "master";
  const managementToken = options.token ?? env.CONTENTFUL_MANAGEMENT_TOKEN;
  const deliveryToken = env.CONTENTFUL_DELIVERY_TOKEN ?? env.CONTENTFUL_ACCESS_TOKEN;
  const token = managementToken ?? deliveryToken;

  if (!spaceId || !token) {
    throw new Error(
      "Contentful live mode requires CONTENTFUL_SPACE_ID and a read-only CONTENTFUL_MANAGEMENT_TOKEN or CONTENTFUL_DELIVERY_TOKEN.",
    );
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const base = managementToken
    ? `https://api.contentful.com/spaces/${encodeURIComponent(spaceId)}/environments/${encodeURIComponent(environment)}/content_types`
    : `https://cdn.contentful.com/spaces/${encodeURIComponent(spaceId)}/environments/${encodeURIComponent(environment)}/content_types`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (managementToken) headers.Authorization = `Bearer ${managementToken}`;

  const items: unknown[] = [];
  let skip = 0;
  const limit = 1000;
  for (let page = 0; page < 100; page += 1) {
    const url = new URL(base);
    url.searchParams.set("limit", String(limit));
    url.searchParams.set("skip", String(skip));
    if (!managementToken && token) url.searchParams.set("access_token", token);

    const response = await fetchImpl(url.toString(), {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(45_000),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Contentful API returned HTTP ${response.status}: ${text.slice(0, 300)}`);
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error("Contentful API returned a non-JSON response.");
    }
    const record = asRecord(body);
    const pageItems = Array.isArray(record?.items)
      ? record.items
      : Array.isArray(record?.contentTypes)
        ? record.contentTypes
        : [];
    items.push(...pageItems);
    const total = typeof record?.total === "number" ? record.total : undefined;
    skip += pageItems.length;
    if (pageItems.length < limit || (total !== undefined && items.length >= total)) break;
  }

  return items;
}

function applyContentTypeItems(
  rawItems: unknown[],
  state: ContentfulState,
  sourceFile: string,
  sourceLine: number | undefined,
  logger: Logger,
): void {
  for (const rawItem of rawItems) {
    const item = asRecord(rawItem);
    if (!item) continue;
    const id = stringValue(asRecord(item.sys)?.id) ?? stringValue(item.id) ?? stringValue(item.name);
    if (!id) continue;

    let contentType = state.types.get(id);
    if (!contentType) {
      contentType = {
        id,
        name: stringValue(item.name),
        description: stringValue(item.description),
        fields: new Map(),
        sourceFile,
        sourceLine,
      };
      state.types.set(id, contentType);
    } else {
      contentType.name = stringValue(item.name) ?? contentType.name;
      contentType.description = stringValue(item.description) ?? contentType.description;
    }

    const fields = Array.isArray(item.fields) ? item.fields : [];
    for (const rawField of fields) {
      const field = readJsonField(rawField, sourceFile, sourceLine);
      if (!field) continue;
      contentType.fields.set(field.id, field);
    }

    if (fields.length === 0) {
      logger.debug(`Contentful content type "${id}" has no fields.`);
    }
  }
}

function readJsonField(
  rawField: unknown,
  sourceFile: string,
  sourceLine: number | undefined,
): ContentfulFieldState | undefined {
  const field = asRecord(rawField);
  if (!field) return undefined;
  const id = stringValue(field.id) ?? stringValue(field.name);
  if (!id) return undefined;
  return {
    id,
    name: stringValue(field.name),
    type: stringValue(field.type) ?? "Symbol",
    required: field.required === true,
    validations: readValidations(field.validations),
    items: readItems(field.items),
    linkType: stringValue(field.linkType),
    sourceFile,
    sourceLine,
  };
}

async function parseContentfulMigrations(
  files: string[],
  rootDir: string,
  state: ContentfulState,
  logger: Logger,
): Promise<void> {
  const project = await loadTsProject(files, rootDir);
  const sourceFiles = project
    .getSourceFiles()
    .sort((a, b) => a.getFilePath().localeCompare(b.getFilePath()));

  const variables = new Map<string, Expression>();
  for (const sourceFile of sourceFiles) {
    for (const declaration of sourceFile.getVariableDeclarations()) {
      const initializer = declaration.getInitializer();
      if (initializer) variables.set(declaration.getName(), initializer);
    }
  }

  const variableTypes = new Map<string, string>();
  const variableFields = new Map<string, { typeId: string; fieldId: string }>();

  for (const sourceFile of sourceFiles) {
    const context: MigrationContext = {
      rootDir,
      state,
      variables,
      variableTypes,
      variableFields,
      sourceFile: relativePosix(rootDir, sourceFile.getFilePath()),
      logger,
    };

    const calls = sourceFile
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .sort((a, b) => a.getStart() - b.getStart());

    // First pass: content-type lifecycle and variable bindings.
    for (const call of calls) {
      const name = calleeName(call);
      if (name === "createContentType") {
        const args = callArgs(call);
        const id = resolveString(args[0], context);
        if (!id) continue;
        const options = resolveObject(args[1], context);
        const contentType = ensureType(id, context, call.getStartLineNumber());
        if (options) {
          contentType.name = resolveString(property(options, "name"), context) ?? contentType.name;
          contentType.description =
            resolveString(property(options, "description"), context) ?? contentType.description;
        }
        bindVariableType(call, id, context);
        applyTypeChain(call, contentType, context);
      } else if (name === "editContentType") {
        const args = callArgs(call);
        const id = resolveString(args[0], context);
        if (!id) continue;
        const contentType = ensureType(id, context, call.getStartLineNumber());
        bindVariableType(call, id, context);
        applyTypeChain(call, contentType, context);
      } else if (name === "deleteContentType") {
        const id = resolveString(callArgs(call)[0], context);
        if (id) state.types.delete(id);
      }
    }

    // Second pass: fields.
    for (const call of calls) {
      const name = calleeName(call);
      if (name === "createField" || name === "editField") {
        const args = callArgs(call);
        const callee = call.getExpression();
        if (!Node.isPropertyAccessExpression(callee)) continue;
        const typeId = resolveTypeId(callee.getExpression(), context);
        const fieldId = resolveString(args[0], context);
        if (!typeId || !fieldId) continue;
        const contentType = ensureType(typeId, context, call.getStartLineNumber());
        let field = contentType.fields.get(fieldId);
        if (!field) {
          field = {
            id: fieldId,
            type: "Symbol",
            required: false,
            validations: [],
            sourceFile: context.sourceFile,
            sourceLine: call.getStartLineNumber(),
          };
          contentType.fields.set(fieldId, field);
        }
        bindVariableField(call, typeId, fieldId, context);
        applyFieldChain(call, field, context);
      } else if (name === "deleteField") {
        const callee = call.getExpression();
        if (!Node.isPropertyAccessExpression(callee)) continue;
        const typeId = resolveTypeId(callee.getExpression(), context);
        const fieldId = resolveString(callArgs(call)[0], context);
        if (typeId && fieldId) state.types.get(typeId)?.fields.delete(fieldId);
      }
    }
  }
}

function ensureType(
  id: string,
  context: MigrationContext,
  sourceLine: number,
): ContentfulTypeState {
  let contentType = context.state.types.get(id);
  if (!contentType) {
    contentType = {
      id,
      fields: new Map(),
      sourceFile: context.sourceFile,
      sourceLine,
    };
    context.state.types.set(id, contentType);
  }
  return contentType;
}

function applyTypeChain(
  call: CallExpression,
  contentType: ContentfulTypeState,
  context: MigrationContext,
): void {
  for (const method of methodChain(call)) {
    if (method.name === "name") {
      contentType.name = resolveString(method.args[0], context) ?? contentType.name;
    } else if (method.name === "description") {
      contentType.description =
        resolveString(method.args[0], context) ?? contentType.description;
    }
  }
}

function applyFieldChain(
  call: CallExpression,
  field: ContentfulFieldState,
  context: MigrationContext,
): void {
  for (const method of methodChain(call)) {
    if (method.name === "name") {
      field.name = resolveString(method.args[0], context) ?? field.name;
    } else if (method.name === "type") {
      field.type = resolveString(method.args[0], context) ?? field.type;
    } else if (method.name === "required") {
      const value = method.args[0] ? resolvePrimitive(method.args[0], context) : true;
      field.required = value !== false;
    } else if (method.name === "validations") {
      const array = resolveArray(method.args[0], context);
      field.validations = readValidationsFromExpressions(array, context);
    } else if (method.name === "linkType") {
      field.linkType = resolveString(method.args[0], context) ?? field.linkType;
    } else if (method.name === "items") {
      const object = resolveObject(method.args[0], context);
      if (object) field.items = readMigrationItems(object, context);
    }
  }
}

function readMigrationValidation(
  object: ObjectLiteralExpression,
  context: MigrationContext,
): ContentfulValidation {
  const result: ContentfulValidation = {};
  const inValues = property(object, "in");
  if (inValues) result.in = resolveArray(inValues, context).map((item) => resolvePrimitive(item, context));
  const link = property(object, "linkContentType");
  if (link) {
    result.linkContentType = resolveArray(link, context)
      .map((item) => resolveString(item, context))
      .filter((value): value is string => value !== undefined);
  }
  return result;
}

function readMigrationItems(
  object: ObjectLiteralExpression,
  context: MigrationContext,
): ContentfulItems {
  return {
    type: resolveString(property(object, "type"), context),
    linkType: resolveString(property(object, "linkType"), context),
    validations: readValidationsFromExpressions(
      resolveArray(property(object, "validations"), context),
      context,
    ),
  };
}

function readValidationsFromExpressions(
  expressions: Expression[],
  context: MigrationContext,
): ContentfulValidation[] {
  return expressions
    .map((expression) => resolveObject(expression, context))
    .filter((object): object is ObjectLiteralExpression => object !== undefined)
    .map((object) => readMigrationValidation(object, context));
}

function bindVariableType(
  call: CallExpression,
  typeId: string,
  context: MigrationContext,
): void {
  const declaration = call.getFirstAncestorByKind(SyntaxKind.VariableDeclaration);
  if (declaration) context.variableTypes.set(declaration.getName(), typeId);
}

function bindVariableField(
  call: CallExpression,
  typeId: string,
  fieldId: string,
  context: MigrationContext,
): void {
  const declaration = call.getFirstAncestorByKind(SyntaxKind.VariableDeclaration);
  if (declaration) context.variableFields.set(declaration.getName(), { typeId, fieldId });
}

function resolveTypeId(expression: Expression, context: MigrationContext): string | undefined {
  const resolved = unwrapExpression(expression);
  if (!resolved) return undefined;
  if (Node.isIdentifier(resolved)) {
    return context.variableTypes.get(resolved.getText());
  }
  if (Node.isCallExpression(resolved)) {
    const name = calleeName(resolved);
    if (name === "createContentType" || name === "editContentType") {
      return resolveString(callArgs(resolved)[0], context);
    }
    const callee = resolved.getExpression();
    if (Node.isPropertyAccessExpression(callee)) {
      return resolveTypeId(callee.getExpression(), context);
    }
  }
  return undefined;
}

function contentfulStateToResult(state: ContentfulState): ParserResult {
  const enums: EnumDef[] = [];
  const tables: TableDef[] = [];

  for (const contentType of [...state.types.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    const columns: ColumnDef[] = [];
    const foreignKeys: ForeignKeyDef[] = [];

    for (const field of contentType.fields.values()) {
      const enumValues = enumValuesForField(field);
      const enumName = enumValues.length > 0 ? `${contentType.id}_${field.id}` : undefined;
      if (enumName) {
        enums.push({
          name: enumName,
          schema: "contentful",
          values: [...new Set(enumValues)],
          sourceFile: field.sourceFile,
          sourceLine: field.sourceLine,
        });
      }

      columns.push({
        name: field.id,
        type: contentfulTypeLabel(field),
        nullable: !field.required,
        isPrimaryKey: false,
        isUnique: false,
        enumName,
        description: field.name,
        sourceFile: field.sourceFile,
        sourceLine: field.sourceLine,
      });

      for (const target of linkTargets(field)) {
        foreignKeys.push({
          columns: [field.id],
          referencedTable: `contentful.${target}`,
          referencedColumns: ["sys.id"],
        });
      }
    }

    tables.push({
      name: contentType.id,
      schema: "contentful",
      kind: "content_type",
      sourceType: "contentful",
      sourceFile: contentType.sourceFile,
      sourceLine: contentType.sourceLine,
      description: contentType.description ?? contentType.name,
      columns,
      foreignKeys: dedupeForeignKeys(foreignKeys),
      indexes: [],
      codeReferences: [],
    });
  }

  return { enums, tables };
}

function enumValuesForField(field: ContentfulFieldState): string[] {
  const values: string[] = [];
  for (const validation of field.validations) {
    for (const value of validation.in ?? []) {
      if (value === undefined || value === null) continue;
      values.push(String(value));
    }
  }
  return values;
}

function linkTargets(field: ContentfulFieldState): string[] {
  const targets = new Set<string>();
  for (const validation of field.validations) {
    for (const target of validation.linkContentType ?? []) targets.add(target);
  }
  for (const validation of field.items?.validations ?? []) {
    for (const target of validation.linkContentType ?? []) targets.add(target);
  }
  return [...targets];
}

function contentfulTypeLabel(field: ContentfulFieldState): string {
  const type = field.type.toLowerCase();
  if (type === "link") {
    return field.linkType ? `link<${field.linkType.toLowerCase()}>` : "link";
  }
  if (type === "array") {
    const itemType = field.items?.type;
    return itemType ? `array<${itemType.toLowerCase()}>` : "array";
  }
  return type;
}

function extractContentTypeItems(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  const record = asRecord(raw);
  if (!record) return [];
  if (Array.isArray(record.contentTypes)) return record.contentTypes;
  if (Array.isArray(record.items)) return record.items;
  return [];
}

function readValidations(value: unknown): ContentfulValidation[] {
  if (!Array.isArray(value)) return [];
  const result: ContentfulValidation[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record) continue;
    const validation: ContentfulValidation = {};
    if (Array.isArray(record.in)) validation.in = record.in;
    if (Array.isArray(record.linkContentType)) {
      validation.linkContentType = record.linkContentType.filter(
        (target): target is string => typeof target === "string",
      );
    }
    result.push(validation);
  }
  return result;
}

function readItems(value: unknown): ContentfulItems | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  return {
    type: typeof record.type === "string" ? record.type : undefined,
    linkType: typeof record.linkType === "string" ? record.linkType : undefined,
    validations: readValidations(record.validations),
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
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

// ---------------------------------------------------------------------------
// ts-morph helpers for contentful-migration scripts
// ---------------------------------------------------------------------------

function methodChain(call: CallExpression): Array<{ name: string; args: Expression[] }> {
  const methods: Array<{ name: string; args: Expression[] }> = [];
  let current: CallExpression = call;
  for (let depth = 0; depth < 10; depth += 1) {
    const property = current.getParent();
    if (!property || !Node.isPropertyAccessExpression(property)) break;
    if (property.getExpression() !== current) break;
    const parent = property.getParent();
    if (!parent || !Node.isCallExpression(parent)) break;
    if (parent.getExpression() !== property) break;
    methods.push({ name: property.getName(), args: callArgs(parent) });
    current = parent;
  }
  return methods;
}

function resolveString(expression: Expression | undefined, context: MigrationContext): string | undefined {
  const value = resolvePrimitive(expression, context);
  return typeof value === "string" ? value : undefined;
}

function resolvePrimitive(
  expression: Expression | undefined,
  context: MigrationContext,
): string | number | boolean | undefined {
  const resolved = resolveExpression(expression, context);
  if (!resolved) return undefined;
  if (Node.isStringLiteral(resolved) || Node.isNoSubstitutionTemplateLiteral(resolved)) {
    return resolved.getLiteralText();
  }
  if (Node.isNumericLiteral(resolved)) return Number(resolved.getLiteralText());
  if (resolved.getKind() === SyntaxKind.TrueKeyword) return true;
  if (resolved.getKind() === SyntaxKind.FalseKeyword) return false;
  return undefined;
}

function resolveObject(
  expression: Expression | undefined,
  context: MigrationContext,
): ObjectLiteralExpression | undefined {
  const resolved = resolveExpression(expression, context);
  if (!resolved) return undefined;
  if (Node.isObjectLiteralExpression(resolved)) return resolved;
  if (Node.isCallExpression(resolved)) {
    const first = callArgs(resolved)[0];
    if (first) return resolveObject(first, context);
  }
  return undefined;
}

function resolveArray(expression: Expression | undefined, context: MigrationContext): Expression[] {
  const resolved = resolveExpression(expression, context);
  if (!resolved) return [];
  if (Node.isArrayLiteralExpression(resolved)) return resolved.getElements();
  return [];
}

function resolveExpression(
  expression: Expression | undefined,
  context: MigrationContext,
): Expression | undefined {
  let current = unwrapExpression(expression);
  for (let depth = 0; current && depth < 8; depth += 1) {
    if (!Node.isIdentifier(current)) return current;
    const next = context.variables.get(current.getText());
    if (!next) return current;
    current = unwrapExpression(next);
  }
  return current;
}

function property(object: ObjectLiteralExpression, name: string): Expression | undefined {
  for (const item of object.getProperties()) {
    if (!Node.isPropertyAssignment(item)) continue;
    if (stripOuterQuotes(item.getName()) !== name) continue;
    return unwrapExpression(item.getInitializer());
  }
  return undefined;
}

function unwrapExpression(expression: Expression | undefined): Expression | undefined {
  let current = expression;
  while (current) {
    if (
      Node.isAsExpression(current) ||
      Node.isSatisfiesExpression(current) ||
      Node.isNonNullExpression(current) ||
      Node.isParenthesizedExpression(current) ||
      Node.isAwaitExpression(current)
    ) {
      current = current.getExpression();
      continue;
    }
    break;
  }
  return current;
}

function calleeName(call: CallExpression): string {
  const callee = call.getExpression();
  if (Node.isIdentifier(callee)) return callee.getText();
  if (Node.isPropertyAccessExpression(callee)) return callee.getName();
  return callee.getText();
}

function callArgs(call: CallExpression): Expression[] {
  return call.getArguments().filter(Node.isExpression);
}

