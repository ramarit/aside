import { basename, dirname, join } from "node:path";
import fg from "fast-glob";
import { parse as parseYaml } from "yaml";
import type { AsideConfig } from "../config.js";
import {
  type ColumnDef,
  type EnumDef,
  type LineageEdge,
  type Materialization,
  type TableDef,
} from "../ir/types.js";
import { readTextFileCapped, relativePosix } from "../util/fs.js";
import { assertRealFileInside, isPathInside } from "../util/paths.js";
import type { Logger } from "../util/logger.js";
import { silentLogger } from "../util/logger.js";
import { stripOuterQuotes, toSnakeCase } from "../util/strings.js";
import type { ParserResult } from "./types.js";

export interface DbtParseOptions {
  rootDir: string;
  files: string[];
  config: AsideConfig;
  logger?: Logger;
}

type Dict = Record<string, unknown>;

interface DbtColumnMeta {
  name: string;
  description?: string;
  dataType?: string;
  nullable?: boolean;
  isUnique?: boolean;
  enumValues: string[];
  sourceLine?: number;
}

interface DbtSourceDef {
  sourceName: string;
  tableName: string;
  identifier: string;
  schema: string;
  description?: string;
  columns: DbtColumnMeta[];
  sourceFile: string;
  sourceLine?: number;
  entity: string;
}

interface DbtModelMeta {
  name: string;
  description?: string;
  columns: DbtColumnMeta[];
  config: Dict;
  sourceFile: string;
  sourceLine?: number;
}

interface DbtRef {
  kind: "dbt_source" | "dbt_ref";
  sourceName?: string;
  name: string;
  line?: number;
}

interface ProjectionRef {
  table?: string;
  column: string;
}

interface DbtProjection {
  outputName?: string;
  expression: string;
  refs: ProjectionRef[];
  starTable?: string;
  star: boolean;
}

interface DbtModel {
  name: string;
  alias: string;
  schema: string;
  materialization: Materialization;
  description?: string;
  metaColumns: DbtColumnMeta[];
  sourceFile: string;
  sourceLine?: number;
  refs: DbtRef[];
  projections: DbtProjection[];
  aliases: Array<{ alias: string; table: string }>;
  dependsOn: string[];
  entity: string;
}

const SQL_KEYWORDS = new Set([
  "select", "from", "where", "and", "or", "as", "on", "join", "left", "right", "inner", "outer",
  "full", "cross", "group", "by", "order", "having", "limit", "offset", "case", "when", "then",
  "else", "end", "distinct", "null", "not", "in", "is", "between", "like", "ilike", "true",
  "false", "union", "all", "with", "over", "partition", "row_number", "coalesce", "cast",
  "sum", "count", "avg", "min", "max", "lower", "upper", "date_trunc", "current_timestamp",
  "current_date", "interval", "desc", "asc", "using", "extract",
]);

export async function parseDbt(options: DbtParseOptions): Promise<ParserResult> {
  const logger = options.logger ?? silentLogger;
  const projectFile = options.files.find((file) => file.endsWith("dbt_project.yml")) ?? options.files[0];
  if (!projectFile) return { enums: [], tables: [] };

  const projectDir = dirname(projectFile);
  const projectText = await readTextFileCapped(projectFile, 5 * 1024 * 1024);
  if (!projectText) return { enums: [], tables: [] };
  const project = parseYamlDocument(projectText, projectFile, logger);
  if (!project) return { enums: [], tables: [] };

  const projectName = stringValue(project.name) ?? "dbt";
  const modelPaths = stringArray(project["model-paths"] ?? project["source-paths"] ?? ["models"]);
  const targetPath = stringValue(project["target-path"]) ?? "target";
  for (const modelPath of modelPaths) {
    if (!isPathInside(options.rootDir, join(projectDir, modelPath))) {
      throw new Error(`dbt model path must stay inside the repository: ${modelPath}`);
    }
  }
  if (!isPathInside(options.rootDir, join(projectDir, targetPath))) {
    throw new Error(`dbt target path must stay inside the repository: ${targetPath}`);
  }
  const projectModelConfig = asRecord(asRecord(project.models)?.[projectName]);
  const projectSchema = findDeepString(projectModelConfig, "+schema") ?? "dbt";
  const projectMaterialization =
    normalizeMaterialization(findDeepString(projectModelConfig, "+materialized")) ?? "view";

  const filePatterns = modelPaths.flatMap((path) => [
    `${path}/**/*.sql`,
    `${path}/**/*.yml`,
    `${path}/**/*.yaml`,
  ]);
  const files = await fg(filePatterns, {
    cwd: projectDir,
    absolute: true,
    onlyFiles: true,
    followSymbolicLinks: false,
    ignore: [
      "**/node_modules/**",
      "**/target/**",
      "**/dbt_packages/**",
      "**/.git/**",
    ],
  });

  const sources: DbtSourceDef[] = [];
  const modelMeta = new Map<string, DbtModelMeta>();
  const exposures: Array<{
    name: string;
    dependsOn: string[];
    description?: string;
    sourceFile: string;
    sourceLine?: number;
  }> = [];

  for (const file of files.filter((candidate) => /\.(?:yml|yaml)$/.test(candidate)).sort()) {
    const text = await readTextFileCapped(file, 5 * 1024 * 1024);
    if (!text) {
      logger.warn(`Skipping oversized or unreadable dbt YAML ${relativePosix(options.rootDir, file)}.`);
      continue;
    }
    const document = parseYamlDocument(text, file, logger);
    if (!document) continue;
    const sourceFile = relativePosix(options.rootDir, file);

    for (const rawSource of arrayValue(document.sources)) {
      const source = asRecord(rawSource);
      if (!source) continue;
      const sourceName = stringValue(source.name);
      if (!sourceName) continue;
      const schema = stringValue(source.schema) ?? sourceName;
      const sourceDescription = stringValue(source.description);
      const sourceLine = findLine(text, `name: ${sourceName}`);
      for (const rawTable of arrayValue(source.tables)) {
        const table = asRecord(rawTable);
        if (!table) continue;
        const tableName = stringValue(table.name);
        if (!tableName) continue;
        const identifier = stringValue(table.identifier) ?? tableName;
        sources.push({
          sourceName,
          tableName,
          identifier,
          schema,
          description: stringValue(table.description) ?? sourceDescription,
          columns: readColumnMeta(table.columns, text),
          sourceFile,
          sourceLine: findLine(text, `name: ${tableName}`) ?? sourceLine,
          entity: `${schema}.${identifier}`,
        });
      }
    }

    for (const rawModel of arrayValue(document.models)) {
      const model = asRecord(rawModel);
      if (!model) continue;
      const name = stringValue(model.name);
      if (!name) continue;
      modelMeta.set(name, {
        name,
        description: stringValue(model.description),
        columns: readColumnMeta(model.columns, text),
        config: asRecord(model.config) ?? {},
        sourceFile,
        sourceLine: findLine(text, `name: ${name}`),
      });
    }

    for (const rawExposure of arrayValue(document.exposures)) {
      const exposure = asRecord(rawExposure);
      if (!exposure) continue;
      const name = stringValue(exposure.name);
      if (!name) continue;
      exposures.push({
        name,
        description: stringValue(exposure.description),
        dependsOn: stringArray(exposure.depends_on).flatMap((dependency) => {
          const match = dependency.match(/ref\(\s*['"]([^'"]+)['"]\s*\)/);
          return match?.[1] ? [match[1]] : [];
        }),
        sourceFile,
        sourceLine: findLine(text, `name: ${name}`),
      });
    }
  }

  const models: DbtModel[] = [];
  for (const file of files.filter((candidate) => candidate.endsWith(".sql")).sort()) {
    const name = basename(file, ".sql");
    const sql = await readTextFileCapped(file, 10 * 1024 * 1024);
    if (!sql) {
      logger.warn(`Skipping oversized or unreadable dbt model ${relativePosix(options.rootDir, file)}.`);
      continue;
    }
    const meta = modelMeta.get(name);
    const config = extractDbtConfig(sql);
    const schema = stringValue(config.schema) ?? stringValue(meta?.config.schema) ?? projectSchema;
    const alias = stringValue(config.alias) ?? stringValue(meta?.config.alias) ?? name;
    const materialization =
      normalizeMaterialization(stringValue(config.materialized)) ??
      normalizeMaterialization(stringValue(meta?.config.materialized)) ??
      projectMaterialization;
    const { refs, cleaned } = extractMacros(sql);
    models.push({
      name,
      alias,
      schema,
      materialization,
      description: meta?.description,
      metaColumns: meta?.columns ?? [],
      sourceFile: relativePosix(options.rootDir, file),
      sourceLine: lastSelectLine(sql),
      refs,
      projections: extractProjections(cleaned),
      aliases: extractAliases(cleaned),
      dependsOn: refs.filter((ref) => ref.kind === "dbt_ref").map((ref) => ref.name),
      entity: `${schema}.${alias}`,
    });
  }

  await applyManifest(options.rootDir, projectDir, targetPath, models, exposures, logger);

  const modelEntityMap = new Map(models.map((model) => [model.name, model.entity]));
  const sourceEntityMap = new Map(
    sources.map((source) => [`${source.sourceName}.${source.tableName}`, source.entity]),
  );
  const sourceEntitySet = new Set(sources.map((source) => source.entity));
  const enums: EnumDef[] = [];
  const tables: TableDef[] = [];

  for (const source of sources) {
    const table: TableDef = {
      name: source.identifier,
      schema: source.schema,
      kind: "dbt_source",
      sourceType: "dbt",
      sourceFile: source.sourceFile,
      sourceLine: source.sourceLine,
      description: source.description,
      materialization: "table",
      columns: source.columns.map((column) =>
        columnFromMeta(column, source.sourceFile, source.schema, source.identifier, enums),
      ),
      foreignKeys: [],
      indexes: [],
      codeReferences: [],
    };
    tables.push(table);
  }

  const tableByEntity = new Map(tables.map((table) => [`${table.schema}.${table.name}`, table]));
  const modelByName = new Map(models.map((model) => [model.name, model]));
  const ordered = topologicalModels(models);
  for (const model of ordered) {
    const table: TableDef = {
      name: model.alias,
      schema: model.schema,
      kind: "dbt_model",
      sourceType: "dbt",
      sourceFile: model.sourceFile,
      sourceLine: model.sourceLine,
      description: model.description,
      materialization: model.materialization,
      columns: model.metaColumns.map((column) =>
        columnFromMeta(column, model.sourceFile, model.schema, model.alias, enums),
      ),
      foreignKeys: [],
      indexes: [],
      codeReferences: [],
      lineage: [],
    };

    const tableLevelEdges = new Map<string, LineageEdge>();
    for (const ref of model.refs) {
      const upstreamEntity = resolveRefEntity(ref, sourceEntityMap, modelEntityMap);
      if (!upstreamEntity) continue;
      const key = `${ref.kind}:${upstreamEntity}`;
      if (!tableLevelEdges.has(key)) {
        tableLevelEdges.set(key, {
          upstream: { sourceType: "dbt", entity: upstreamEntity },
          downstream: { sourceType: "dbt", entity: model.entity },
          kind: ref.kind,
        });
      }
    }
    table.lineage!.push(...tableLevelEdges.values());

    for (const projection of model.projections) {
      if (projection.star) {
        const entities = projection.starTable
          ? [resolveAliasEntity(projection.starTable, model, sourceEntityMap, modelEntityMap)].filter(
              (value): value is string => value !== undefined,
            )
          : resolveAllUpstreamEntities(model, sourceEntityMap, modelEntityMap);
        for (const entity of entities) {
          const upstreamTable = tableByEntity.get(entity);
          if (!upstreamTable) continue;
          for (const upstreamColumn of upstreamTable.columns) {
            const existing = table.columns.find((column) => column.name === upstreamColumn.name);
            if (!existing) {
              table.columns.push({
                name: upstreamColumn.name,
                type: upstreamColumn.type,
                nullable: upstreamColumn.nullable,
                isPrimaryKey: false,
                isUnique: false,
                enumName: upstreamColumn.enumName,
                pii: upstreamColumn.pii,
                description: upstreamColumn.description,
                sourceFile: model.sourceFile,
                sourceLine: model.sourceLine,
              });
            }
            table.lineage!.push({
              upstream: { sourceType: "dbt", entity, column: upstreamColumn.name },
              downstream: { sourceType: "dbt", entity: model.entity, column: upstreamColumn.name },
              kind: sourceEntitySet.has(entity) ? "dbt_source" : "dbt_ref",
            });
          }
        }
        continue;
      }

      if (!projection.outputName) continue;
      const refs = projection.refs
        .map((ref) => {
          const entity = resolveProjectionRef(ref, projection, model, sourceEntityMap, modelEntityMap);
          return entity ? { entity, column: ref.column } : undefined;
        })
        .filter((value): value is { entity: string; column: string } => value !== undefined);

      const existingMeta = table.columns.find((column) => column.name === projection.outputName);
      const simpleReference = /^[`"\w.]+$/.test(projection.expression.trim());
      const upstreamColumn =
        simpleReference && refs.length === 1
          ? tableByEntity
              .get(refs[0]!.entity)
              ?.columns.find((column) => column.name === refs[0]!.column)
          : undefined;

      if (existingMeta && upstreamColumn) {
        if (existingMeta.type === "unknown") existingMeta.type = upstreamColumn.type;
        if (existingMeta.nullable === undefined) existingMeta.nullable = upstreamColumn.nullable;
        if (!existingMeta.enumName && upstreamColumn.enumName) {
          existingMeta.enumName = upstreamColumn.enumName;
        }
      }

      if (!existingMeta) {
        table.columns.push({
          name: projection.outputName,
          type: upstreamColumn?.type ?? "unknown",
          nullable: upstreamColumn?.nullable ?? true,
          isPrimaryKey: false,
          isUnique: false,
          enumName: upstreamColumn?.enumName,
          description: upstreamColumn?.description,
          sourceFile: model.sourceFile,
          sourceLine: model.sourceLine,
        });
      }

      for (const ref of refs) {
        table.lineage!.push({
          upstream: { sourceType: "dbt", entity: ref.entity, column: ref.column },
          downstream: { sourceType: "dbt", entity: model.entity, column: projection.outputName },
          kind: sourceEntitySet.has(ref.entity) ? "dbt_source" : "dbt_ref",
        });
      }
    }

    // Deduplicate edges (star expansion and repeated projections can overlap).
    table.lineage = dedupeLineage(table.lineage ?? []);
    tables.push(table);
    tableByEntity.set(model.entity, table);
  }

  // Exposures are represented as downstream entities on the model that feeds them.
  for (const exposure of exposures) {
    for (const dependency of exposure.dependsOn) {
      const model = modelByName.get(dependency);
      if (!model) continue;
      const table = tableByEntity.get(model.entity);
      if (!table) continue;
      table.lineage = dedupeLineage([
        ...(table.lineage ?? []),
        {
          upstream: { sourceType: "dbt", entity: model.entity },
          downstream: { sourceType: "dbt", entity: `exposure.${exposure.name}` },
          kind: "dbt_ref",
          sourceFile: exposure.sourceFile,
          sourceLine: exposure.sourceLine,
        },
      ]);
    }
  }

  return { enums, tables };
}

async function applyManifest(
  rootDir: string,
  projectDir: string,
  targetPath: string,
  models: DbtModel[],
  exposures: Array<{ name: string; dependsOn: string[]; description?: string; sourceFile: string }>,
  logger: Logger,
): Promise<void> {
  let text: string;
  const manifestPath = join(projectDir, targetPath, "manifest.json");
  try {
    await assertRealFileInside(rootDir, manifestPath);
    const manifestText = await readTextFileCapped(manifestPath, 50 * 1024 * 1024);
    if (!manifestText) return;
    text = manifestText;
  } catch {
    return;
  }

  let manifest: Dict;
  try {
    const parsed = JSON.parse(text) as unknown;
    const record = asRecord(parsed);
    if (!record) return;
    manifest = record;
  } catch (error) {
    logger.warn(`Could not parse dbt manifest.json: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  const nodes = asRecord(manifest.nodes) ?? {};
  const byPath = new Map<string, Dict>();
  for (const rawNode of Object.values(nodes)) {
    const node = asRecord(rawNode);
    if (!node || node.resource_type !== "model") continue;
    const path = stringValue(node.original_file_path);
    if (path) byPath.set(path, node);
  }

  for (const model of models) {
    const node = byPath.get(model.sourceFile);
    if (!node) continue;
    const dependencies = stringArray(asRecord(node.depends_on)?.nodes);
    for (const dependency of dependencies) {
      const parts = dependency.split(".");
      if (parts[0] === "model" && parts[parts.length - 1]) {
        const name = parts[parts.length - 1]!;
        if (!model.refs.some((ref) => ref.kind === "dbt_ref" && ref.name === name)) {
          model.refs.push({ kind: "dbt_ref", name });
        }
      } else if (parts[0] === "source" && parts.length >= 4) {
        const sourceName = parts[2]!;
        const tableName = parts[3]!;
        if (
          !model.refs.some(
            (ref) =>
              ref.kind === "dbt_source" &&
              ref.sourceName === sourceName &&
              ref.name === tableName,
          )
        ) {
          model.refs.push({ kind: "dbt_source", sourceName, name: tableName });
        }
      }
    }

    const config = asRecord(node.config);
    const materialized = normalizeMaterialization(stringValue(config?.materialized));
    if (materialized) model.materialization = materialized;
    if (model.schema === "dbt" && stringValue(node.schema)) {
      model.schema = stringValue(node.schema)!;
      model.entity = `${model.schema}.${model.alias}`;
    }
  }

  const manifestExposures = asRecord(manifest.exposures) ?? {};
  for (const rawExposure of Object.values(manifestExposures)) {
    const exposure = asRecord(rawExposure);
    if (!exposure) continue;
    const name = stringValue(exposure.name);
    if (!name) continue;
    const dependencies = stringArray(asRecord(exposure.depends_on)?.nodes);
    const modelDependencies = dependencies
      .filter((dependency) => dependency.startsWith("model."))
      .map((dependency) => dependency.split(".").pop())
      .filter((value): value is string => value !== undefined);
    if (exposures.some((candidate) => candidate.name === name)) continue;
    exposures.push({
      name,
      description: stringValue(exposure.description),
      dependsOn: modelDependencies,
      sourceFile: relativePosix(rootDir, join(projectDir, targetPath, "manifest.json")),
    });
  }
}

function topologicalModels(models: DbtModel[]): DbtModel[] {
  const byName = new Map(models.map((model) => [model.name, model]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const output: DbtModel[] = [];

  const visit = (model: DbtModel) => {
    if (visited.has(model.name)) return;
    if (visiting.has(model.name)) return;
    visiting.add(model.name);
    for (const dependency of model.dependsOn) {
      const next = byName.get(dependency);
      if (next) visit(next);
    }
    visiting.delete(model.name);
    visited.add(model.name);
    output.push(model);
  };

  for (const model of [...models].sort((a, b) => a.name.localeCompare(b.name))) visit(model);
  return [...output, ...models.filter((model) => !visited.has(model.name))];
}

function resolveRefEntity(
  ref: DbtRef,
  sourceEntityMap: Map<string, string>,
  modelEntityMap: Map<string, string>,
): string | undefined {
  if (ref.kind === "dbt_source" && ref.sourceName) {
    return sourceEntityMap.get(`${ref.sourceName}.${ref.name}`);
  }
  return modelEntityMap.get(ref.name) ?? `dbt.${ref.name}`;
}

function resolveAliasEntity(
  alias: string,
  model: DbtModel,
  sourceEntityMap: Map<string, string>,
  modelEntityMap: Map<string, string>,
): string | undefined {
  const clean = stripOuterQuotes(alias);
  const aliasTarget =
    model.aliases.find((entry) => entry.alias === clean || entry.table === clean)?.table ?? clean;

  if (aliasTarget.startsWith("__dbt_src_")) {
    const ref = model.refs.find(
      (candidate) => sourcePlaceholder(candidate.sourceName ?? "", candidate.name) === aliasTarget,
    );
    return ref ? resolveRefEntity(ref, sourceEntityMap, modelEntityMap) : undefined;
  }
  if (aliasTarget.startsWith("__dbt_ref_")) {
    const ref = model.refs.find((candidate) => refPlaceholder(candidate.name) === aliasTarget);
    return ref ? resolveRefEntity(ref, sourceEntityMap, modelEntityMap) : undefined;
  }

  const ref = model.refs.find((candidate) => candidate.name === aliasTarget);
  if (ref) return resolveRefEntity(ref, sourceEntityMap, modelEntityMap);

  // A CTE name is not a model ref; when the model has one upstream we can
  // safely route bare CTE columns to it. Ambiguous multi-source CTEs are left
  // without column-level lineage.
  if (model.refs.length === 1) {
    return resolveRefEntity(model.refs[0]!, sourceEntityMap, modelEntityMap);
  }
  return undefined;
}

function resolveAllUpstreamEntities(
  model: DbtModel,
  sourceEntityMap: Map<string, string>,
  modelEntityMap: Map<string, string>,
): string[] {
  return [
    ...new Set(
      model.refs
        .map((ref) => resolveRefEntity(ref, sourceEntityMap, modelEntityMap))
        .filter((value): value is string => value !== undefined),
    ),
  ];
}

function resolveProjectionRef(
  ref: ProjectionRef,
  projection: DbtProjection,
  model: DbtModel,
  sourceEntityMap: Map<string, string>,
  modelEntityMap: Map<string, string>,
): string | undefined {
  if (ref.table) {
    return resolveAliasEntity(ref.table, model, sourceEntityMap, modelEntityMap);
  }
  if (projection.starTable) {
    return resolveAliasEntity(projection.starTable, model, sourceEntityMap, modelEntityMap);
  }
  const entities = resolveAllUpstreamEntities(model, sourceEntityMap, modelEntityMap);
  return entities.length === 1 ? entities[0] : undefined;
}

function extractMacros(sql: string): { refs: DbtRef[]; cleaned: string } {
  const refs: DbtRef[] = [];
  let cleaned = sql.replace(/\{#[\s\S]*?#\}/g, "");
  cleaned = cleaned.replace(/\{\{\s*config\s*\([\s\S]*?\)\s*\}\}/g, "");

  cleaned = cleaned.replace(
    /\{\{\s*ref\(\s*(?:['"][^'"]+['"]\s*,\s*)?['"]([^'"]+)['"]\s*\)\s*\}\}/g,
    (match, name: string) => {
      refs.push({ kind: "dbt_ref", name, line: lineAt(sql, match) });
      return refPlaceholder(name);
    },
  );

  cleaned = cleaned.replace(
    /\{\{\s*source\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)\s*\}\}/g,
    (match, sourceName: string, tableName: string) => {
      refs.push({ kind: "dbt_source", sourceName, name: tableName, line: lineAt(sql, match) });
      return sourcePlaceholder(sourceName, tableName);
    },
  );

  cleaned = cleaned.replace(/\{\{[\s\S]*?\}\}/g, "NULL");
  cleaned = cleaned.replace(/\{%[\s\S]*?%\}/g, "");
  return { refs, cleaned };
}

function extractDbtConfig(sql: string): Dict {
  const match = sql.match(/\{\{\s*config\s*\(([\s\S]*?)\)\s*\}\}/);
  if (!match?.[1]) return {};
  const config: Dict = {};
  for (const name of ["materialized", "schema", "alias"]) {
    const value = match[1].match(new RegExp(`${name}\\s*=\\s*['"]([^'"]+)['"]`));
    if (value?.[1]) config[name] = value[1];
  }
  return config;
}

function extractAliases(sql: string): Array<{ alias: string; table: string }> {
  const aliases: Array<{ alias: string; table: string }> = [];
  for (const match of sql.matchAll(/\b(?:from|join)\s+([`"\w.]+)(?:\s+(?:as\s+)?([`"\w]+))?/gi)) {
    const table = stripOuterQuotes(match[1]!);
    const possibleAlias = match[2] ? stripOuterQuotes(match[2]) : undefined;
    const alias = possibleAlias && !SQL_KEYWORDS.has(possibleAlias.toLowerCase()) ? possibleAlias : table;
    aliases.push({ alias, table });
    if (alias !== table) aliases.push({ alias: table, table });
  }
  return aliases;
}

function extractProjections(sql: string): DbtProjection[] {
  const matches = [...sql.matchAll(/\bselect\b([\s\S]*?)\bfrom\b/gi)];
  const last = matches[matches.length - 1];
  if (!last?.[1]) return [];
  const projectionText = last[1].replace(/^\s*distinct\s+/i, "");
  return splitTopLevel(projectionText).flatMap((part) => parseProjection(part));
}

function parseProjection(raw: string): DbtProjection[] {
  let expression = raw.trim();
  if (expression.length === 0) return [];

  let outputName: string | undefined;
  const asMatch = expression.match(/^(.*?)\s+as\s+[`"]?([A-Za-z_][\w]*)[`"]?$/is);
  if (asMatch) {
    expression = asMatch[1]!.trim();
    outputName = asMatch[2]!;
  }

  const star = expression.match(/^(?:([`"\w]+)\.)?\*$/);
  if (star) {
    return [{ expression, refs: [], star: true, starTable: star[1] }];
  }

  const simple = expression.match(/^(?:([`"\w]+)\.)?([`"]?[A-Za-z_][\w]*[`"]?)$/);
  if (simple) {
    const column = stripOuterQuotes(simple[2]!);
    return [{
      expression,
      refs: [{ table: simple[1], column }],
      star: false,
      outputName: outputName ?? column,
    }];
  }

  const refs = extractColumnRefs(expression);
  return [{
    expression,
    refs,
    star: false,
    outputName,
  }];
}

function extractColumnRefs(expression: string): ProjectionRef[] {
  const searchable = expression.replace(/'[^']*'/g, "''").replace(/\b\d+\b/g, "0");
  const refs: ProjectionRef[] = [];
  for (const match of searchable.matchAll(/([`"]?[A-Za-z_][\w]*[`"]?)\.([`"]?[A-Za-z_][\w]*[`"]?)/g)) {
    const table = stripOuterQuotes(match[1]!);
    const column = stripOuterQuotes(match[2]!);
    if (!SQL_KEYWORDS.has(table.toLowerCase()) && !SQL_KEYWORDS.has(column.toLowerCase())) {
      refs.push({ table, column });
    }
  }
  if (refs.length === 0) {
    for (const match of searchable.matchAll(/\b([A-Za-z_][\w]*)\b/g)) {
      const column = match[1]!;
      if (SQL_KEYWORDS.has(column.toLowerCase())) continue;
      refs.push({ column });
    }
  }
  return refs;
}

function readColumnMeta(rawColumns: unknown, text: string): DbtColumnMeta[] {
  const columns: DbtColumnMeta[] = [];
  for (const rawColumn of arrayValue(rawColumns)) {
    const column = asRecord(rawColumn);
    if (!column) continue;
    const name = stringValue(column.name);
    if (!name) continue;
    const tests = [...arrayValue(column.tests), ...arrayValue(column.data_tests)];
    let nullable: boolean | undefined;
    let isUnique: boolean | undefined;
    const enumValues: string[] = [];
    for (const test of tests) {
      if (typeof test === "string") {
        if (test === "not_null") nullable = false;
        if (test === "unique") isUnique = true;
        continue;
      }
      const record = asRecord(test);
      if (!record) continue;
      if (record.not_null !== undefined) nullable = false;
      if (record.unique !== undefined) isUnique = true;
      const accepted = asRecord(record.accepted_values);
      if (accepted) {
        for (const value of arrayValue(accepted.values)) {
          if (typeof value === "string") enumValues.push(value);
        }
      }
    }
    columns.push({
      name,
      description: stringValue(column.description),
      dataType: stringValue(column.data_type),
      nullable,
      isUnique,
      enumValues,
      sourceLine: findLine(text, `name: ${name}`),
    });
  }
  return columns;
}

function columnFromMeta(
  meta: DbtColumnMeta,
  sourceFile: string,
  tableSchema: string,
  tableName: string,
  enums: EnumDef[],
): ColumnDef {
  let enumName: string | undefined;
  if (meta.enumValues.length > 0) {
    enumName = `${tableName}_${meta.name}`;
    enums.push({
      name: enumName,
      schema: tableSchema,
      values: [...new Set(meta.enumValues)],
      sourceFile,
      sourceLine: meta.sourceLine,
    });
  }
  return {
    name: meta.name,
    type: meta.dataType ?? "unknown",
    nullable: meta.nullable ?? true,
    isPrimaryKey: false,
    isUnique: meta.isUnique ?? false,
    enumName,
    description: meta.description,
    sourceFile,
    sourceLine: meta.sourceLine,
  };
}

function splitTopLevel(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | undefined;
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!;
    if (quote) {
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(value.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(value.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

function parseYamlDocument(text: string, file: string, logger: Logger): Dict | undefined {
  try {
    const parsed = parseYaml(text, { logLevel: "silent", maxAliasCount: 100 }) as unknown;
    return asRecord(parsed);
  } catch (error) {
    logger.warn(
      `Could not parse dbt YAML ${file}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

function normalizeMaterialization(value: string | undefined): Materialization | undefined {
  if (value === "table" || value === "view" || value === "incremental" || value === "ephemeral") {
    return value;
  }
  return undefined;
}

function sourcePlaceholder(sourceName: string, tableName: string): string {
  return `__dbt_src_${toSnakeCase(sourceName)}__${toSnakeCase(tableName)}`;
}

function refPlaceholder(name: string): string {
  return `__dbt_ref_${toSnakeCase(name)}`;
}

function lineAt(text: string, needle: string): number {
  const index = text.indexOf(needle);
  if (index === -1) return 1;
  return lineForIndex(text, index);
}

function lineForIndex(text: string, index: number): number {
  return text.slice(0, Math.max(0, index)).split("\n").length;
}

function lastSelectLine(sql: string): number {
  const matches = [...sql.matchAll(/\bselect\b/gi)];
  const last = matches[matches.length - 1];
  return last?.index !== undefined ? lineForIndex(sql, last.index) : 1;
}

function findLine(text: string, needle: string): number | undefined {
  const index = text.indexOf(needle);
  if (index === -1) return undefined;
  return text.slice(0, index).split("\n").length;
}

function dedupeLineage(edges: LineageEdge[]): LineageEdge[] {
  const seen = new Set<string>();
  return edges.filter((edge) => {
    const key = `${edge.kind}|${edge.upstream.entity}|${edge.upstream.column ?? ""}|${edge.downstream.entity}|${edge.downstream.column ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function asRecord(value: unknown): Dict | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Dict;
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function stringArray(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return arrayValue(value).filter((item): item is string => typeof item === "string");
}

function findDeepString(value: unknown, key: string): string | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const direct = stringValue(record[key]);
  if (direct !== undefined) return direct;
  for (const child of Object.values(record)) {
    const found = findDeepString(child, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

