import {
  Node,
  SyntaxKind,
  type CallExpression,
  type Expression,
  type ObjectLiteralExpression,
  type SourceFile,
} from "ts-morph";
import type { AsideConfig } from "../config.js";
import {
  type ColumnDef,
  type EnumDef,
  type TableDef,
} from "../ir/types.js";
import type { Logger } from "../util/logger.js";
import { silentLogger } from "../util/logger.js";
import { relativePosix } from "../util/fs.js";
import { stripOuterQuotes } from "../util/strings.js";
import type { ParserResult } from "./types.js";
import { loadTsProject } from "./ts-project.js";

export interface SanityParseOptions {
  rootDir: string;
  files: string[];
  config: AsideConfig;
  logger?: Logger;
}

interface SanityField {
  name: string;
  description?: string;
  type: string;
  required: boolean;
  listValues: string[];
  references: string[];
  sourceFile: string;
  sourceLine?: number;
}

interface ParseContext {
  rootDir: string;
  variables: Map<string, Expression>;
  logger: Logger;
}

export async function parseSanity(options: SanityParseOptions): Promise<ParserResult> {
  const logger = options.logger ?? silentLogger;
  const project = await loadTsProject(options.files, options.rootDir);
  const variables = collectVariables(project.getSourceFiles());
  const context: ParseContext = { rootDir: options.rootDir, variables, logger };
  const enums: EnumDef[] = [];
  const tables: TableDef[] = [];

  for (const sourceFile of project.getSourceFiles()) {
    for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (calleeName(call) !== "defineType") continue;
      const config = resolveObject(callArgs(call)[0], context);
      if (!config) continue;

      const type = resolveString(property(config, "type"), context);
      if (type !== "document" && type !== "object") {
        logger.debug(`Skipping Sanity type "${type ?? "unknown"}" (not document/object).`);
        continue;
      }
      const name = resolveString(property(config, "name"), context);
      if (!name) continue;

      const table: TableDef = {
        name,
        schema: "sanity",
        kind: type,
        sourceType: "sanity",
        sourceFile: relativePosix(options.rootDir, sourceFile.getFilePath()),
        sourceLine: call.getStartLineNumber(),
        description:
          resolveString(property(config, "description"), context) ??
          resolveString(property(config, "title"), context),
        columns: [],
        foreignKeys: [],
        indexes: [],
        codeReferences: [],
      };

      const fieldsExpression = resolveArray(property(config, "fields"), context);
      for (const fieldExpression of fieldsExpression) {
        const field = readField(fieldExpression, context);
        if (!field) continue;
        if (table.columns.some((column) => column.name === field.name)) {
          logger.warn(`Sanity type ${name} defines field "${field.name}" more than once; keeping the first.`);
          continue;
        }

        let enumName: string | undefined;
        if (field.listValues.length > 0) {
          enumName = `${name}_${field.name}`;
          enums.push({
            name: enumName,
            schema: "sanity",
            values: [...new Set(field.listValues)],
            sourceFile: field.sourceFile,
            sourceLine: field.sourceLine,
          });
        }

        const column: ColumnDef = {
          name: field.name,
          type: field.type,
          nullable: !field.required,
          isPrimaryKey: false,
          isUnique: false,
          enumName,
          description: field.description,
          sourceFile: field.sourceFile,
          sourceLine: field.sourceLine,
        };
        table.columns.push(column);

        for (const target of field.references) {
          table.foreignKeys.push({
            columns: [field.name],
            referencedTable: `sanity.${target}`,
            referencedColumns: ["_id"],
          });
        }
      }

      tables.push(table);
    }
  }

  return { enums, tables };
}

function readField(expression: Expression | undefined, context: ParseContext): SanityField | undefined {
  const object = resolveObject(expression, context);
  if (!object) return undefined;

  const name = resolveString(property(object, "name"), context);
  if (!name) return undefined;

  const fieldType = resolveString(property(object, "type"), context) ?? "unknown";
  const validation = property(object, "validation")?.getText() ?? "";
  const required = /\.required\s*\(/.test(validation);
  const description =
    resolveString(property(object, "description"), context) ??
    resolveString(property(object, "title"), context);

  const options = resolveObject(property(object, "options"), context);
  const listValues = options ? readListValues(property(options, "list"), context) : [];
  const references = collectReferenceTargets(object, context);

  const node = object;
  return {
    name,
    description,
    type: fieldType === "array" ? arrayTypeLabel(object, context) : fieldType,
    required,
    listValues,
    references,
    sourceFile: relativePosix(context.rootDir, node.getSourceFile().getFilePath()),
    sourceLine: node.getStartLineNumber(),
  };
}

function arrayTypeLabel(object: ObjectLiteralExpression, context: ParseContext): string {
  const members = resolveArray(property(object, "of"), context);
  const types: string[] = [];
  for (const member of members) {
    const memberObject = resolveObject(member, context);
    if (!memberObject) continue;
    const type = resolveString(property(memberObject, "type"), context);
    if (type) types.push(type);
  }
  return types.length > 0 ? `array<${[...new Set(types)].join(" | ")}>` : "array";
}

function collectReferenceTargets(
  object: ObjectLiteralExpression,
  context: ParseContext,
): string[] {
  const targets = new Set<string>();
  const type = resolveString(property(object, "type"), context);

  if (type === "reference") {
    for (const target of readToTargets(property(object, "to"), context)) targets.add(target);
  }

  if (type === "array") {
    for (const member of resolveArray(property(object, "of"), context)) {
      const memberObject = resolveObject(member, context);
      if (!memberObject) continue;
      for (const target of collectReferenceTargets(memberObject, context)) targets.add(target);
    }
  }

  return [...targets];
}

function readToTargets(expression: Expression | undefined, context: ParseContext): string[] {
  const values: string[] = [];
  for (const item of resolveArray(expression, context)) {
    const itemObject = resolveObject(item, context);
    if (itemObject) {
      const type = resolveString(property(itemObject, "type"), context);
      if (type) values.push(type);
    } else {
      const value = resolveString(item, context);
      if (value) values.push(value);
    }
  }
  return values;
}

function readListValues(expression: Expression | undefined, context: ParseContext): string[] {
  const values: string[] = [];
  for (const item of resolveArray(expression, context)) {
    const itemObject = resolveObject(item, context);
    if (itemObject) {
      const value = property(itemObject, "value");
      const resolved = resolvePrimitive(value, context);
      if (resolved !== undefined) values.push(String(resolved));
      continue;
    }
    const resolved = resolvePrimitive(item, context);
    if (resolved !== undefined) values.push(String(resolved));
  }
  return values;
}

function collectVariables(sourceFiles: SourceFile[]): Map<string, Expression> {
  const variables = new Map<string, Expression>();
  for (const sourceFile of sourceFiles) {
    for (const declaration of sourceFile.getVariableDeclarations()) {
      const initializer = declaration.getInitializer();
      if (initializer) variables.set(declaration.getName(), initializer);
    }
  }
  return variables;
}

function resolveObject(
  expression: Expression | undefined,
  context: ParseContext,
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

function resolveArray(expression: Expression | undefined, context: ParseContext): Expression[] {
  const resolved = resolveExpression(expression, context);
  if (!resolved) return [];
  if (Node.isArrayLiteralExpression(resolved)) return resolved.getElements();
  if (Node.isCallExpression(resolved)) {
    const first = callArgs(resolved)[0];
    if (first) return resolveArray(first, context);
  }
  return [];
}

function resolveString(expression: Expression | undefined, context: ParseContext): string | undefined {
  const value = resolvePrimitive(expression, context);
  return typeof value === "string" ? value : undefined;
}

function resolvePrimitive(
  expression: Expression | undefined,
  context: ParseContext,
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

function resolveExpression(
  expression: Expression | undefined,
  context: ParseContext,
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

function property(
  object: ObjectLiteralExpression,
  name: string,
): Expression | undefined {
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
      Node.isParenthesizedExpression(current)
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

