import { useState, type ReactNode } from "react";
import type {
  SkillWithCopy,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { useSkillBulkChange } from "@/hooks/skill-store/use-skill-bulk-change";
import { needsApproval } from "@/lib/skill-store/skill-store-words";
import { cn } from "@/lib/utils";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import { RowsNearScreen } from "./rows-near-screen";
import type { ListRow } from "./skill-list-model";
import type { ChangeSkillListView, SkillListView } from "./skill-list-view";
import { SkillSelectionActions } from "./skill-selection-actions";
import {
  COLUMN_NAMES,
  SORT_WORDS,
  groupedRows,
  openingSort,
  secondColumn,
  sortedRows,
  type RowGroup,
  type SortedColumn,
  type TableContents,
} from "./skill-table-model";
import {
  TableGroupHeading,
  TableSpan,
  TickableTable,
  type TableColumns,
} from "./skill-table-parts";
import { SkillTableRow, type SkillRowOverrides } from "./skill-table-row";
import { SkillValueMark } from "./skill-value-mark";
import { SkillWaitingDot } from "./skill-waiting-dot";
import { sortAfterPress } from "./table-sort";
import { TableSortHead } from "./table-sort-head";
import { NothingMatches } from "./table-tools";
import { isFolded, withFold, type Folding } from "./table-values";
import { useSkillTicks } from "./use-skill-ticks";

const COLUMNS: TableColumns = {
  grid: cn(
    // At medium width the names keep their room, and descriptions end earlier.
    "@xl/skills:gap-x-3 @xl/skills:grid-cols-[1rem_minmax(0,1.2fr)_minmax(0,1.1fr)_minmax(0,1.1fr)_8.25rem_4.25rem]",
    "@3xl/skills:gap-x-4 @3xl/skills:grid-cols-[1rem_minmax(0,1.9fr)_minmax(0,1.1fr)_minmax(0,1fr)_minmax(8.5rem,0.7fr)_4.25rem]",
  ),
  count: 6,
};

/** The first row under the column heads, which are the table's first. */
const FIRST_INDEX = 2;

/** The skills of the environment, or of one bot, one row each, as the search, the ticks, the sort and the grouping leave them. */
export function SkillTable(props: {
  readonly table: TableContents;
  /** The rows the search and the ticks leave, and the held ones (`useHeldRows`). */
  readonly listed: readonly ListRow[];
  /** Its ticks are ones the table has (`ticksInTable`). */
  readonly view: SkillListView;
  readonly onView: ChangeSkillListView;
  /** Empties the search and the ticks. */
  readonly onClear: () => void;
  readonly rowOverrides: SkillRowOverrides;
  readonly onOpen: (row: ListRow) => void;
  readonly onReview: (skill: SkillWithCopy, change: WaitingChange) => void;
}): ReactNode {
  const { table, view, onView } = props;
  const { ticks, sort, groupBy } = view;
  const { environment } = table;
  const second = secondColumn(table);
  const rows = sortedRows(table, props.listed, sort);
  const justAdded = useJustAddedSkillStore((state) => state.skillIds);
  const firstAdded = rows.find(
    ({ skill }) => skill !== null && justAdded.has(skill.skillId),
  );
  // The window of the one opened last gives the keyboard back to its row,
  // which can be far from the screen by then: a change there puts it first.
  const [opened, setOpened] = useState<string | null>(null);
  const always = new Set(
    [firstAdded?.key ?? null, opened].filter((key) => key !== null),
  );
  const groups =
    groupBy === null
      ? null
      : listedGroups(groupedRows(table, rows, groupBy, ticks), view.folding);
  const change = useSkillBulkChange(environment.environmentId);
  const under = (some: readonly ListedGroup[]) =>
    new Set(some.flatMap(({ group }) => group.rows));
  const grouped = groups === null ? null : under(groups);
  const selection = useSkillTicks({
    // One that somebody gave to others meanwhile can stand under no heading.
    listed: grouped === null ? rows : rows.filter((row) => grouped.has(row)),
    unfolded:
      groups === null
        ? rows
        : [...under(groups.filter(({ folded }) => !folded))],
  });
  const lastGroup = groups?.at(-1);
  const drawn = (
    listed: readonly ListRow[],
    heading: string | null,
    firstIndex: number,
  ) => (
    <RowsNearScreen
      always={always}
      rows={listed.map((row, position) => (
        <SkillTableRow
          key={row.key}
          columns={COLUMNS}
          environment={environment}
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
          tick={selection.tickOf(row)}
          onOpen={() => {
            setOpened(row.key);
            props.onOpen(row);
          }}
          onReview={props.onReview}
        />
      ))}
    />
  );
  const head = (column: SortedColumn, label: string, className: string) => (
    <TableSortHead
      column={column}
      label={label}
      words={SORT_WORDS[column]}
      runsDown={false}
      sort={sort}
      align="start"
      // Narrow, "Sort by" over the table has the others.
      shownNarrow={column === "name"}
      className={className}
      onSort={(pressed) =>
        onView((set) => ({
          ...set,
          sort: sortAfterPress(set.sort, pressed, openingSort(table)),
        }))
      }
    />
  );
  return (
    <TickableTable
      label="Skills"
      rowCount={
        lastGroup === undefined
          ? 1 + Math.max(1, rows.length)
          : lastIndexOf(lastGroup)
      }
      columns={COLUMNS}
      tickAll={selection.tickAll}
      heads={
        <>
          {head("name", "Skill", "")}
          {head(second, COLUMN_NAMES[second], "")}
          {head("source", COLUMN_NAMES.source, "")}
          {head("mode", COLUMN_NAMES.mode, "@xl/skills:ps-2.5")}
          <span role="columnheader" className="sr-only">
            On or off, and delete
          </span>
        </>
      }
      actions={
        <SkillSelectionActions
          environment={environment}
          bot={table.bot}
          chosen={selection.chosen}
          change={change}
          onChanged={selection.untick}
        />
      }
    >
      {rows.length === 0 ? (
        <TableSpan
          columns={COLUMNS}
          rowIndex={FIRST_INDEX}
          className="px-3 py-6"
        >
          {table.rows.length === 0 ? (
            <p className="text-ui-sm text-muted-foreground">
              Nothing here yet.
            </p>
          ) : (
            <NothingMatches words="No skills match." onClear={props.onClear} />
          )}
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
                    folding: withFold(set.folding, group.value.key, !folded),
                  }))
                }
              />
              {folded ? null : drawn(group.rows, group.value.key, rowIndex + 1)}
            </div>
          ))}
    </TickableTable>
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
  folding: Folding,
): readonly ListedGroup[] {
  let rowIndex = FIRST_INDEX;
  return groups.map((group) => {
    const folded = isFolded(folding, group.value.key);
    const listed = { group, folded, rowIndex };
    rowIndex = lastIndexOf(listed) + 1;
    return listed;
  });
}

function lastIndexOf({ group, folded, rowIndex }: ListedGroup): number {
  return folded ? rowIndex : rowIndex + group.rows.length;
}

/** A heading over the rows with one value, which it folds. */
function GroupHeading(props: {
  readonly group: RowGroup;
  readonly folded: boolean;
  readonly rowIndex: number;
  readonly onToggle: () => void;
}): ReactNode {
  const { value, rows, how } = props.group;
  const changes = rows.flatMap(({ waiting }) => waiting).length;
  return (
    <TableGroupHeading
      columns={COLUMNS}
      rowIndex={props.rowIndex}
      fold={{ folded: props.folded, onToggle: props.onToggle }}
      mark={value.mark === null ? null : <SkillValueMark mark={value.mark} />}
      label={value.label}
      aside={
        <>
          {changes === 0 ? null : (
            <span className="flex shrink-0">
              <SkillWaitingDot words={needsApproval(changes)} />
            </span>
          )}
          <span className="ms-auto flex shrink-0 gap-3 text-ui-xs text-muted-foreground">
            {how === null ? null : <span>{how}</span>}
            <span className="tabular-nums">{rows.length}</span>
          </span>
        </>
      }
    />
  );
}
