import { useRef, useState, type RefObject } from "react";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import {
  ALL_OPEN,
  foldingOnSearch,
  isFolded,
  plainValue,
  withFold,
  type ColumnValue,
  type FilterColumn,
  type Folding,
} from "./table-values";

/** A column that a table can be filtered or grouped by. */
export interface RowColumn<Row> {
  readonly id: string;
  readonly label: string;
  /** What the row has in it; it passes on any one, and stands under each. */
  readonly valuesOf: (row: Row) => readonly ColumnValue[];
  /** Compares two values by their keys, for the order they stand in; null for as the rows first have them. */
  readonly inOrder: ((a: string, b: string) => number) | null;
}

/** The rows under one heading, and which of the table's rows the heading is. */
export interface RowsUnder<Row> {
  readonly value: ColumnValue;
  readonly rows: readonly Row[];
  readonly folded: boolean;
  readonly rowIndex: number;
}

/** A table's rows as its search, its ticks and its grouping leave them, and what changes these. */
export interface TableRows<Row> {
  readonly search: string;
  readonly onSearch: (search: string) => void;
  readonly filters: readonly FilterColumn<string>[];
  readonly groupings: readonly RowColumn<Row>[];
  readonly groupBy: string | null;
  readonly onGroupBy: (id: string | null) => void;
  readonly onFold: (folding: Folding) => void;
  readonly onToggleGroup: (group: RowsUnder<Row>) => void;
  /** How many rows there are with nothing searched or ticked. */
  readonly all: number;
  readonly shown: readonly Row[];
  /** Those of `shown` that no folded heading hides. */
  readonly unfolded: readonly Row[];
  /** Null while the rows stand under no headings. */
  readonly groups: readonly RowsUnder<Row>[] | null;
  /** The table's rows, its heads' and its headings' too. */
  readonly rowCount: number;
  readonly searchField: RefObject<HTMLInputElement | null>;
  readonly onFocusSearch: () => void;
  readonly onClearTicks: () => void;
  /** Empties the search and the ticks, for a button that goes with them: the keyboard goes on from the search. */
  readonly onClear: () => void;
}

/** The first row under a table's heads, which are its first. */
export const FIRST_ROW_INDEX = 2;

/** What the person set on a table. */
interface RowsView {
  readonly search: string;
  /** What is ticked in each column, by its id. */
  readonly ticks: ReadonlyMap<string, ReadonlySet<string>>;
  readonly groupBy: string | null;
  readonly folding: Folding;
}

/** A {@link RowsView}, held over the table so that it stands when the table shows again. */
export interface KeptRowsView {
  readonly view: RowsView;
  readonly onView: (change: (view: RowsView) => RowsView) => void;
  /** Back to how the table first opened. */
  readonly onReset: () => void;
}

const NOTHING_TICKED: ReadonlyMap<string, ReadonlySet<string>> = new Map();

export function useKeptRowsView(opensGroupedBy: string | null): KeptRowsView {
  const opening: RowsView = {
    search: "",
    ticks: NOTHING_TICKED,
    groupBy: opensGroupedBy,
    folding: ALL_OPEN,
  };
  const [view, onView] = useState(opening);
  return { view, onView, onReset: () => onView(opening) };
}

/** `rows` in the order they are to stand, and what the person set on them. */
export function useTableRows<Row>(input: {
  /** Or what they are under a grouping, by its id, where one row can be several. */
  readonly rows: readonly Row[] | ((groupBy: string | null) => readonly Row[]);
  /** The words of a row that the search looks in. */
  readonly wordsOf: (row: Row) => string;
  readonly filterBy: readonly RowColumn<Row>[];
  readonly groupings: readonly RowColumn<Row>[];
  readonly kept: KeptRowsView;
}): TableRows<Row> {
  const { wordsOf, groupings } = input;
  const { view, onView: setView } = input.kept;
  const rows =
    typeof input.rows === "function" ? input.rows(view.groupBy) : input.rows;
  const searchField = useRef<HTMLInputElement>(null);
  const focusSearch = () => {
    // On a touch screen this would open the keyboard over the table.
    if (!isCoarsePointer()) searchField.current?.focus();
  };
  const needle = view.search.trim().toLowerCase();
  const columns = input.filterBy.map((column) => {
    const values = distinctValues(rows, column);
    const known = new Set(values.map(({ key }) => key));
    // A tick on a value that has gone since would hide rows and show no chip.
    const ticked = new Set(
      [...(view.ticks.get(column.id) ?? [])].filter((key) => known.has(key)),
    );
    return { column, values, ticked };
  });
  const rowsLeft = (except: RowColumn<Row> | null) =>
    rows.filter(
      (row) =>
        wordsOf(row).toLowerCase().includes(needle) &&
        columns.every(
          ({ column, ticked }) =>
            column === except ||
            ticked.size === 0 ||
            column.valuesOf(row).some(({ key }) => ticked.has(key)),
        ),
    );
  const shown = rowsLeft(null);
  const grouping = groupings.find(({ id }) => id === view.groupBy);
  const tickedInGrouping =
    columns.find(({ column }) => column.id === grouping?.id)?.ticked ??
    new Set<string>();
  const groups =
    grouping === undefined
      ? null
      : groupsUnder(shown, grouping, tickedInGrouping, view.folding);
  const lastGroup = groups?.at(-1);
  return {
    search: view.search,
    onSearch: (search) =>
      setView((set) => ({
        ...set,
        search,
        folding: foldingOnSearch(set.folding, search),
      })),
    filters: columns.map(({ column, values, ticked }) => ({
      id: column.id,
      label: column.label,
      values: values.map(plainValue),
      ticked,
      countOf: ({ key }) =>
        rowsLeft(column).filter((row) => hasValue(column, row, key)).length,
      onTicks: (change) =>
        setView((set) => ({
          ...set,
          ticks: new Map(set.ticks).set(
            column.id,
            change(set.ticks.get(column.id) ?? new Set()),
          ),
        })),
    })),
    groupings,
    groupBy: grouping?.id ?? null,
    onGroupBy: (groupBy) =>
      setView((set) => ({ ...set, groupBy, folding: ALL_OPEN })),
    onFold: (folding) => setView((set) => ({ ...set, folding })),
    onToggleGroup: ({ value, folded }) =>
      setView((set) => ({
        ...set,
        folding: withFold(set.folding, value.key, !folded),
      })),
    all: rows.length,
    shown,
    unfolded:
      groups === null
        ? shown
        : shown.filter((row) =>
            groups.some(
              ({ folded, rows: under }) => !folded && under.includes(row),
            ),
          ),
    groups,
    rowCount:
      lastGroup === undefined
        ? 1 + Math.max(1, shown.length)
        : lastIndexOf(lastGroup),
    searchField,
    onFocusSearch: focusSearch,
    onClearTicks: () => setView((set) => ({ ...set, ticks: NOTHING_TICKED })),
    onClear: () => {
      setView((set) => ({ ...set, search: "", ticks: NOTHING_TICKED }));
      focusSearch();
    },
  };
}

/** A column's values that some of the rows have, in the column's order. */
function distinctValues<Row>(
  rows: readonly Row[],
  column: RowColumn<Row>,
): readonly ColumnValue[] {
  const first = new Map<string, ColumnValue>();
  for (const value of rows.flatMap((row) => column.valuesOf(row)))
    if (!first.has(value.key)) first.set(value.key, value);
  const { inOrder } = column;
  return inOrder === null
    ? [...first.values()]
    : [...first.values()].sort((a, b) => inOrder(a.key, b.key));
}

function hasValue<Row>(column: RowColumn<Row>, row: Row, key: string): boolean {
  return column.valuesOf(row).some((value) => value.key === key);
}

/**
 * The headings over `rows`. While some of the column's values are ticked, a row
 * stands only under those: its others are not what was asked for.
 */
function groupsUnder<Row>(
  rows: readonly Row[],
  column: RowColumn<Row>,
  ticked: ReadonlySet<string>,
  folding: Folding,
): readonly RowsUnder<Row>[] {
  let rowIndex = FIRST_ROW_INDEX;
  const values = distinctValues(rows, column).filter(
    ({ key }) => ticked.size === 0 || ticked.has(key),
  );
  return values.map((value) => {
    const group = {
      value,
      rows: rows.filter((row) => hasValue(column, row, value.key)),
      folded: isFolded(folding, value.key),
      rowIndex,
    };
    rowIndex = lastIndexOf(group) + 1;
    return group;
  });
}

function lastIndexOf<Row>({ rows, folded, rowIndex }: RowsUnder<Row>): number {
  return folded ? rowIndex : rowIndex + rows.length;
}
