import { cn } from "@/lib/utils";
import type { TableColumns } from "./skill-table-parts";

/** The columns while headings stand over the rows: rows and heads then start under a heading's words, past its arrow. */
export function underHeadings(columns: TableColumns): TableColumns {
  return { ...columns, grid: cn(columns.grid, "ps-8.5") };
}
