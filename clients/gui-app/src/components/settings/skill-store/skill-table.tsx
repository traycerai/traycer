import { useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ArrowDown, ArrowUp, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { A_CHANGE_IS_WAITING } from "@/lib/skill-store/skill-store-words";
import { cn } from "@/lib/utils";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import { RowsNearScreen } from "./rows-near-screen";
import { SkillColumnFilter } from "./skill-column-filter";
import type { ListRow } from "./skill-list-model";
import type {
  ChangeSkillListView,
  Folding,
  SkillListView,
  SkillSort,
  ValueColumn,
} from "./skill-list-view";
import type { OpenOverList } from "./skill-open-selection";
import {
  COLUMN_NAMES,
  SORT_WORDS,
  groupedRows,
  isFolded,
  matchingRows,
  nextSort,
  secondColumn,
  sortedRows,
  type RowGroup,
  type TableContents,
} from "./skill-table-model";
import {
  TableBox,
  TableHeads,
  TableSpan,
  type TableColumns,
} from "./skill-table-parts";
import { SkillTableRow, type SkillRowOverrides } from "./skill-table-row";
import { SkillValueMark } from "./skill-value-mark";
import { SkillWaitingDot } from "./skill-waiting-dot";

const COLUMNS: TableColumns = {
  grid: "@xl/skills:grid-cols-[minmax(0,1.8fr)_minmax(0,1.35fr)_minmax(0,1fr)_minmax(6.5rem,0.5fr)]",
  count: 4,
};

/** The first row under the column heads, which are the table's first. */
const FIRST_INDEX = 2;

/** The skills of the environment, or of one bot, one row each, as the search, the ticks, the sort and the grouping leave them. */
export function SkillTable(props: {
  readonly table: TableContents;
  /** The rows the search and the ticks leave. */
  readonly matching: readonly ListRow[];
  /** Its ticks are ones the table has (`ticksInTable`). */
  readonly view: SkillListView;
  readonly onView: ChangeSkillListView;
  /** Empties the search and the ticks. */
  readonly onClear: () => void;
  readonly rowOverrides: SkillRowOverrides;
  readonly onOpen: (selection: OpenOverList) => void;
}): ReactNode {
  const { table, view, onView } = props;
  const { search, ticks, sort, groupBy } = view;
  const second = secondColumn(table);
  const rows = sortedRows(table, props.matching, sort);
  const justAdded = useJustAddedSkillStore((state) => state.skillIds);
  const firstAdded = rows.find(
    ({ skill }) => skill !== null && justAdded.has(skill.skillId),
  );
  const groups =
    groupBy === null
      ? null
      : listedGroups(groupedRows(table, rows, groupBy, ticks), groupBy, view);
  const lastGroup = groups?.at(-1);
  const drawn = (
    listed: readonly ListRow[],
    heading: string | null,
    firstIndex: number,
  ) => (
    <RowsNearScreen
      always={listed.findIndex((row) => row === firstAdded)}
      rows={listed.map((row, position) => (
        <SkillTableRow
          key={row.key}
          columns={COLUMNS}
          environment={table.environment}
          bot={table.bot}
          row={row}
          rowIndex={firstIndex + position}
          under={
            groupBy === null || heading === null
              ? null
              : { column: groupBy, key: heading }
          }
          added={row === firstAdded}
          overrides={props.rowOverrides}
          onOpen={() => props.onOpen(row.opens)}
        />
      ))}
    />
  );
  const filter = (column: ValueColumn) => (
    <SkillColumnFilter
      table={table}
      column={column}
      ticked={ticks[column]}
      counted={matchingRows(table, search, ticks, column)}
      onTicks={(change) =>
        onView((set) => ({
          ...set,
          ticks: { ...set.ticks, [column]: change(set.ticks[column]) },
        }))
      }
    />
  );
  const onSort = (column: SkillSort["column"]) =>
    onView((set) => ({ ...set, sort: nextSort(table, set.sort, column) }));
  return (
    <TableBox
      label="Skills"
      rowCount={
        lastGroup === undefined
          ? 1 + Math.max(1, rows.length)
          : lastIndexOf(lastGroup)
      }
    >
      <TableHeads columns={COLUMNS}>
        <ColumnHead column="name" sort={sort} onSort={onSort} filter={null} />
        <ColumnHead
          column={second}
          sort={sort}
          onSort={onSort}
          filter={filter(second)}
        />
        <ColumnHead
          column="source"
          sort={sort}
          onSort={onSort}
          filter={filter("source")}
        />
        <ColumnHead
          column="changed"
          sort={sort}
          onSort={onSort}
          filter={null}
        />
      </TableHeads>
      {rows.length === 0 ? (
        <TableSpan
          columns={COLUMNS}
          rowIndex={FIRST_INDEX}
          className="px-3 py-6"
        >
          <NoRows anySkill={table.rows.length > 0} onClear={props.onClear} />
        </TableSpan>
      ) : null}
      {groups === null
        ? drawn(rows, null, FIRST_INDEX)
        : groups.map(({ group, folded, rowIndex }) => (
            <div key={group.value.key} role="rowgroup">
              <GroupHeading
                group={group}
                folded={folded}
                rowIndex={rowIndex}
                onToggle={() =>
                  onView((set) => ({
                    ...set,
                    folding: withFold(set.folding, group, !folded),
                  }))
                }
              />
              {folded ? null : drawn(group.rows, group.value.key, rowIndex + 1)}
            </div>
          ))}
    </TableBox>
  );
}

/** A heading as the table lists it, and which of the table's rows it is. */
interface ListedGroup {
  readonly group: RowGroup;
  readonly folded: boolean;
  readonly rowIndex: number;
}

function listedGroups(
  groups: readonly RowGroup[],
  column: ValueColumn,
  view: SkillListView,
): readonly ListedGroup[] {
  let rowIndex = FIRST_INDEX;
  return groups.map((group) => {
    const listed = { group, folded: isFolded(group, column, view), rowIndex };
    rowIndex = lastIndexOf(listed) + 1;
    return listed;
  });
}

function lastIndexOf({ group, folded, rowIndex }: ListedGroup): number {
  return folded ? rowIndex : rowIndex + group.rows.length;
}

function withFold(
  folding: Folding,
  { value }: RowGroup,
  folded: boolean,
): Folding {
  const pressed = new Map(folding.pressed);
  pressed.set(value.key, folded ? "folded" : "open");
  return { ...folding, pressed };
}

/** A column's name, which sorts by it, and its filter. */
function ColumnHead(props: {
  readonly column: SkillSort["column"];
  readonly sort: SkillSort;
  readonly onSort: (column: SkillSort["column"]) => void;
  readonly filter: ReactNode;
}): ReactNode {
  const { column, sort } = props;
  const sorted = sort.column === column;
  const reversed = sorted && sort.reversed;
  // Newest first runs down the calendar; every other column's own order runs up.
  const direction =
    (column === "changed") === reversed ? "ascending" : "descending";
  const Arrow = direction === "ascending" ? ArrowUp : ArrowDown;
  // Held here, because a head that is not sorted has no order to name. Without
  // its tooltip the button would be another element, and lose the keyboard.
  const [hovered, setHovered] = useState(false);
  const saysOrder = sorted && hovered;
  return (
    <div
      role="columnheader"
      aria-sort={sorted ? direction : "none"}
      className="flex min-w-0 items-center"
    >
      <TooltipWrapper
        label={SORT_WORDS[column][reversed ? 1 : 0]}
        side="top"
        sideOffset={undefined}
        align="start"
        open={saysOrder}
        onOpenChange={setHovered}
      >
        <Button
          type="button"
          variant="muted"
          size="xs"
          className="-ms-2"
          onClick={() => props.onSort(column)}
        >
          {COLUMN_NAMES[column]}
          {sorted ? <Arrow aria-hidden data-icon="inline-end" /> : null}
        </Button>
      </TooltipWrapper>
      {props.filter}
    </div>
  );
}

/** A heading over the rows with one value. It stays in view over them, and folds them. */
function GroupHeading(props: {
  readonly group: RowGroup;
  readonly folded: boolean;
  readonly rowIndex: number;
  readonly onToggle: () => void;
}): ReactNode {
  const { value, rows, how } = props.group;
  return (
    <TableSpan
      columns={COLUMNS}
      rowIndex={props.rowIndex}
      className="sticky top-0 z-10 bg-background"
    >
      <button
        type="button"
        aria-expanded={!props.folded}
        onClick={({ currentTarget }) => {
          flushSync(props.onToggle);
          // A long group folded from its middle ends above the view, and its
          // heading with it.
          currentTarget.scrollIntoView({ block: "nearest" });
        }}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left text-ui-sm outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform",
            !props.folded && "rotate-90",
          )}
        />
        {value.mark === null ? null : <SkillValueMark mark={value.mark} />}
        <span className="min-w-0 truncate font-medium">{value.label}</span>
        {rows.some((row) => row.waiting.length > 0) ? (
          <span className="flex shrink-0">
            <SkillWaitingDot words={A_CHANGE_IS_WAITING} />
          </span>
        ) : null}
        <span className="ms-auto flex shrink-0 gap-3 text-ui-xs text-muted-foreground">
          {how === null ? null : <span>{how}</span>}
          <span className="tabular-nums">{rows.length}</span>
        </span>
      </button>
    </TableSpan>
  );
}

/** In place of rows: the search and the ticks leave none, or there is no skill at all. */
function NoRows(props: {
  readonly anySkill: boolean;
  readonly onClear: () => void;
}): ReactNode {
  if (!props.anySkill)
    return (
      <p className="text-ui-sm text-muted-foreground">Nothing here yet.</p>
    );
  return (
    <div className="flex flex-col items-center gap-2.5">
      <p role="status" className="text-ui-sm text-muted-foreground">
        No skills match.
      </p>
      <Button type="button" variant="outline" size="sm" onClick={props.onClear}>
        Clear
      </Button>
    </div>
  );
}
