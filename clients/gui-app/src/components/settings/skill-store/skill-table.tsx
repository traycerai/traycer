import type { ReactNode } from "react";
import type {
  SkillWithCopy,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { A_CHANGE_IS_WAITING } from "@/lib/skill-store/skill-store-words";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import { RowsNearScreen } from "./rows-near-screen";
import type { ListRow } from "./skill-list-model";
import type {
  ChangeSkillListView,
  SkillListView,
  ValueColumn,
} from "./skill-list-view";
import { SkillSelectionActions } from "./skill-selection-actions";
import {
  COLUMN_NAMES,
  SORT_WORDS,
  groupedRows,
  isFolded,
  openingSort,
  secondColumn,
  sortedRows,
  type RowGroup,
  type SortedColumn,
  type TableContents,
} from "./skill-table-model";
import {
  TableBox,
  TableGroupHeading,
  TableSpan,
  TickableTableHeads,
  type TableColumns,
} from "./skill-table-parts";
import { SkillTableRow, type SkillRowOverrides } from "./skill-table-row";
import { SkillValueMark } from "./skill-value-mark";
import { SkillWaitingDot } from "./skill-waiting-dot";
import { sortAfterPress } from "./table-sort";
import { TableSortHead } from "./table-sort-head";
import { NothingMatches } from "./table-tools";
import { withFold } from "./table-values";
import { useSkillTicks } from "./use-skill-ticks";

const COLUMNS: TableColumns = {
  grid: "@xl/skills:grid-cols-[1rem_minmax(0,1.9fr)_minmax(0,1.1fr)_minmax(0,1fr)_minmax(8.5rem,0.7fr)_4.25rem]",
  count: 6,
};

/** The last column's, whose controls say the rest. */
const ON_OFF_AND_DELETE = "On or off, and delete";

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
  const groups =
    groupBy === null
      ? null
      : listedGroups(groupedRows(table, rows, groupBy, ticks), groupBy, view);
  const selection = useSkillTicks(
    rows,
    groups === null
      ? rows
      : groups.flatMap(({ group, folded }) => (folded ? [] : group.rows)),
  );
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
          onOpen={() => props.onOpen(row)}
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
    <TableBox
      label="Skills"
      rowCount={
        lastGroup === undefined
          ? 1 + Math.max(1, rows.length)
          : lastIndexOf(lastGroup)
      }
    >
      <TickableTableHeads
        columns={COLUMNS}
        tickAll={selection.tickAll}
        names={[
          "Skill",
          COLUMN_NAMES[second],
          COLUMN_NAMES.source,
          COLUMN_NAMES.mode,
          ON_OFF_AND_DELETE,
        ]}
        actions={
          <SkillSelectionActions
            environment={environment}
            chosen={selection.chosen}
            onChanged={selection.keepOnly}
          />
        }
      >
        {head("name", "Skill", "")}
        {head(second, COLUMN_NAMES[second], "")}
        {head("source", COLUMN_NAMES.source, "")}
        {head("mode", COLUMN_NAMES.mode, "@xl/skills:ps-2.5")}
        <span role="columnheader" className="sr-only">
          {ON_OFF_AND_DELETE}
        </span>
      </TickableTableHeads>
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

/** A heading over the rows with one value, which it folds. */
function GroupHeading(props: {
  readonly group: RowGroup;
  readonly folded: boolean;
  readonly rowIndex: number;
  readonly onToggle: () => void;
}): ReactNode {
  const { value, rows, how } = props.group;
  return (
    <TableGroupHeading
      columns={COLUMNS}
      rowIndex={props.rowIndex}
      fold={{ folded: props.folded, onToggle: props.onToggle }}
      mark={value.mark === null ? null : <SkillValueMark mark={value.mark} />}
      label={value.label}
      aside={
        <>
          {rows.some((row) => row.waiting.length > 0) ? (
            <span className="flex shrink-0">
              <SkillWaitingDot words={A_CHANGE_IS_WAITING} />
            </span>
          ) : null}
          <span className="ms-auto flex shrink-0 gap-3 text-ui-xs text-muted-foreground">
            {how === null ? null : <span>{how}</span>}
            <span className="tabular-nums">{rows.length}</span>
          </span>
        </>
      }
    />
  );
}
