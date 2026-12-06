const SIMPLE_ALIASES: Record<string, string> = {
  int: "int4",
  integer: "int4",
  int4: "int4",
  smallint: "int2",
  int2: "int2",
  bigint: "int8",
  int8: "int8",
  bool: "bool",
  boolean: "bool",
  real: "float4",
  float4: "float4",
  "double precision": "float8",
  float8: "float8",
  decimal: "numeric",
  numeric: "numeric",
  text: "text",
  uuid: "uuid",
  json: "json",
  jsonb: "jsonb",
  bytea: "bytea",
  date: "date",
  inet: "inet",
  cidr: "cidr",
  macaddr: "macaddr",
  interval: "interval",
  citext: "citext",
  money: "money",
  "time without time zone": "time",
  time: "time",
  "time with time zone": "timetz",
  timetz: "timetz",
  "timestamp without time zone": "timestamp",
  timestamp: "timestamp",
  "timestamp with time zone": "timestamptz",
  timestamptz: "timestamptz",
  serial: "int4",
  serial4: "int4",
  smallserial: "int2",
  serial2: "int2",
  bigserial: "int8",
  serial8: "int8",
  "character varying": "varchar",
  varchar: "varchar",
  character: "char",
  char: "char",
  bpchar: "char",
  "bit varying": "varbit",
  varbit: "varbit",
  bit: "bit",
};

export function isSerialType(typeName: string): boolean {
  const normalized = typeName.trim().toLowerCase();
  return ["serial", "serial4", "smallserial", "serial2", "bigserial", "serial8"].includes(normalized);
}

/**
 * Normalize a Postgres type name to Aside's compact IR representation.
 * Precision is preserved only where it affects compatibility (varchar, char,
 * numeric); timestamp precision is intentionally dropped.
 */
export function normalizePostgresType(
  rawName: string,
  config: Array<string | number> = [],
): string {
  let name = rawName.trim().toLowerCase().replaceAll('"', "");
  if (name.startsWith("pg_catalog.")) name = name.slice("pg_catalog.".length);

  let schemaPrefix: string | undefined;
  const dot = name.indexOf(".");
  if (dot !== -1) {
    schemaPrefix = name.slice(0, dot);
    name = name.slice(dot + 1);
  }

  const alias = SIMPLE_ALIASES[name];
  if (alias) {
    if ((alias === "varchar" || alias === "char") && config.length > 0) {
      return `${alias}(${config[0]})`;
    }
    if (alias === "numeric" && config.length > 0) {
      return `numeric(${config.join(",")})`;
    }
    return alias;
  }

  // Unknown types are enums or user-defined composites. Keep their casing and
  // schema qualification when it is not the default schema.
  const original = rawName.trim().replaceAll('"', "");
  if (schemaPrefix && schemaPrefix !== "public") return original;
  if (dot !== -1) return original.slice(original.indexOf(".") + 1);
  return original;
}

export function normalizeOnDelete(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return value.trim().toLowerCase().replaceAll("_", " ");
}
