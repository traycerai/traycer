import type { ReactElement, ReactNode } from "react";
import { RowsNearScreen } from "./rows-near-screen";
import {
  TableGroupHeading,
  TableSpan,
  type TableColumns,
} from "./skill-table-parts";
import { SkillValueMark } from "./skill-value-mark";
import { TableFilter, TableFilterChips } from "./table-filter";
import { TableGroupBy } from "./table-group-by";
import {
  NothingMatches,
  TableSearch,
  TableTally,
  TableToolbar,
  type CountedAs,
} from "./table-tools";
import { FIRST_ROW_INDEX, type TableRows } from "./use-table-rows";

/** Over a table: its search, filter and grouping, with a chip for each tick under them. */
export function TableRowsTools<Row>(props: {
  readonly table: TableRows<Row>;
  readonly searchLabel: string;
  /** As `TableSearch` has it. */
  readonly beside: number;
  readonly countedAs: CountedAs;
  /** What stands in the right corner, after the count; null for nothing. */
  readonly after: ReactNode;
}): ReactNode {
  const { table } = props;
  return (
    <>
      <TableToolbar>
        <TableSearch
          field={table.searchField}
          label={props.searchLabel}
          beside={props.beside}
          value={table.search}
          onChange={table.onSearch}
        />
        <TableFilter columns={table.filters} />
        <TableGroupBy
          columns={table.groupings}
          groupBy={table.groupBy}
          onGroupBy={table.onGroupBy}
          onFold={table.onFold}
        />
        <TableTally
          shown={table.shown.length}
          all={table.all}
          as={props.countedAs}
        />
        {props.after}
      </TableToolbar>
      <TableFilterChips
        columns={table.filters}
        onClear={table.onClearTicks}
        onFocusSearch={table.onFocusSearch}
      />
    </>
  );
}

const NONE_ALWAYS: ReadonlySet<string> = new Set();

/** A table's rows, under their headings while it is grouped, or that none match. */
export function TableRowsBody<Row>(props: {
  readonly table: TableRows<Row>;
  readonly columns: TableColumns;
  /** Said when the search and the ticks leave none: "No skills match." */
  readonly noneMatch: string;
  /** One row, with a key of its own. */
  readonly renderRow: (row: Row, rowIndex: number) => ReactElement;
}): ReactNode {
  const { table, columns, renderRow } = props;
  const drawn = (rows: readonly Row[], firstIndex: number) => (
    <RowsNearScreen
      always={NONE_ALWAYS}
      rows={rows.map((row, position) => renderRow(row, firstIndex + position))}
    />
  );
  if (table.shown.length === 0)
    return (
      <TableSpan
        columns={columns}
        rowIndex={FIRST_ROW_INDEX}
        className="px-3 py-6"
      >
        <NothingMatches words={props.noneMatch} onClear={table.onClear} />
      </TableSpan>
    );
  if (table.groups === null) return drawn(table.shown, FIRST_ROW_INDEX);
  return table.groups.map((group) => (
    <div key={group.value.key} role="rowgroup">
      <TableGroupHeading
        columns={columns}
        rowIndex={group.rowIndex}
        fold={{
          folded: group.folded,
          onToggle: () => table.onToggleGroup(group),
        }}
        mark={
          group.value.mark === null ? null : (
            <SkillValueMark mark={group.value.mark} />
          )
        }
        label={group.value.label}
        aside={
          <span className="ms-auto shrink-0 text-ui-xs text-muted-foreground tabular-nums">
            {group.rows.length}
          </span>
        }
      />
      {group.folded ? null : drawn(group.rows, group.rowIndex + 1)}
    </div>
  ));
}
