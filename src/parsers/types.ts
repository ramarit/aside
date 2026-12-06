import type { EnumDef, TableDef } from "../ir/types.js";

export interface ParserResult {
  enums: EnumDef[];
  tables: TableDef[];
}
