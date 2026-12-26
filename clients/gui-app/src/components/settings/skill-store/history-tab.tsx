import { useEffect, useState, type ReactNode } from "react";
import { useSkillSeenMutation } from "@/hooks/skill-store/use-skill-seen-mutation";
import { useSkillActivityQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { endsRemoved, whatHappened } from "@/lib/skill-store/skill-activity";
import type { ActivitySkill } from "@/lib/skill-store/skill-store-answers";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import {
  HistoryChangeDialog,
  type ViewedChange,
} from "./history-change-dialog";
import {
  BY_DAY,
  HISTORY_FILTERS,
  historyEntries,
  historyGroupings,
  wordsOf,
  type HistoryEntry,
} from "./history-entries";
import { HistoryRow } from "./history-row";
import type {
  DeletedRow,
  DeletedSkillsView,
  ListRow,
} from "./skill-list-model";
import { SkillListRead } from "./skill-list-read";
import type { OpenOverList } from "./skill-open-selection";
import { TableBox, TableHeads, type TableColumns } from "./skill-table-parts";
import { TableRowsBody, TableRowsTools } from "./table-rows";
import { useTableRows } from "./use-table-rows";

const NONE_DELETED: readonly DeletedRow[] = [];

/**
 * The History tab: a row for each thing that happened to the environment's
 * skills in the last 30 days, newest first: a change to a skill, whoever made
 * it, one an admin accepted or declined, and a pull request raised, changed,
 * merged or closed. A skill that is still deleted is there however long ago
 * that was, and opened, the row has what brings it back.
 */
export function HistoryTab(props: {
  readonly environment: SkillsPickEnvironment;
  /** The list's rows, for what Open skill opens; undefined until read. */
  readonly rows: readonly ListRow[] | undefined;
  readonly deleted: DeletedSkillsView;
  readonly onRetryDeleted: () => void;
  readonly onOpen: (selection: OpenOverList) => void;
}): ReactNode {
  const { deleted } = props;
  const { environmentId, name } = props.environment;
  const read = useSkillActivityQuery(environmentId);
  const shown = read.data ?? null;
  // What is on screen has been looked at, which clears the bell's line about it.
  const { mutate: markSeen } = useSkillSeenMutation("activity");
  const readAt = shown?.readAt ?? null;
  useEffect(() => {
    if (readAt !== null) markSeen({ environmentId, upTo: readAt });
  }, [environmentId, markSeen, readAt]);
  const [viewing, setViewing] = useState<ViewedChange | null>(null);
  const deletedRows = deleted.rows ?? NONE_DELETED;
  return (
    <SkillListRead
      environmentName={name}
      failed={read.data === null || read.isError || deleted.failed}
      onRetry={() => {
        void read.refetch();
        if (deleted.failed) props.onRetryDeleted();
      }}
    >
      {shown === null ? null : (
        <>
          <HistoryTable
            environment={props.environment}
            now={shown.readAt}
            entries={historyEntries(whatHappened(shown), deletedRows)}
            onView={setViewing}
          />
          {viewing === null ? null : (
            <HistoryChangeDialog
              environmentId={environmentId}
              viewed={viewing}
              stillDeleted={
                // Not one that was deleted anew meanwhile: Restore would then
                // undo a deletion that is not the one on screen.
                deletedRows.find(
                  ({ skill }) =>
                    skill.skillId === viewing.skill.skillId &&
                    skill.deleted.version === viewing.deletion,
                ) ?? null
              }
              opens={listedOpens(
                props.rows ?? [],
                shown.skills,
                viewing.skill.skillId,
              )}
              onOpen={props.onOpen}
              onClose={() => setViewing(null)}
            />
          )}
        </>
      )}
    </SkillListRead>
  );
}

/**
 * What Open skill opens: the skill's row in Shared. A listing read before a
 * deletion can still hold the skill, so one that history leaves deleted opens
 * nothing.
 */
function listedOpens(
  rows: readonly ListRow[],
  changed: readonly ActivitySkill[],
  skillId: string,
): OpenOverList | null {
  if (changed.some((skill) => skill.skillId === skillId && endsRemoved(skill)))
    return null;
  return rows.find(({ skill }) => skill?.skillId === skillId)?.opens ?? null;
}

// What happened and when have room for the words they mostly hold, and a row is
// one line: longer words give up their lead or are cut, and the names share the
// rest. The skill's has more of it than who did it.
const COLUMNS: TableColumns = {
  grid: "@xl/skills:grid-cols-[minmax(0,1.35fr)_minmax(8.25rem,1.1fr)_minmax(0,1fr)_minmax(2.25rem,0.15fr)]",
  count: 4,
};

const HEADS = ["Skill", "What happened", "Who", "When"];

function HistoryTable(props: {
  readonly environment: SkillsPickEnvironment;
  /** When it was read: what "Today" is. */
  readonly now: number;
  readonly entries: readonly HistoryEntry[];
  readonly onView: (viewed: ViewedChange) => void;
}): ReactNode {
  const table = useTableRows({
    rows: props.entries,
    wordsOf,
    filterBy: HISTORY_FILTERS,
    groupings: historyGroupings(props.now),
    opensGroupedBy: BY_DAY,
  });
  if (table.all === 0)
    return (
      <p className="text-ui-sm text-muted-foreground">
        No changes in the last 30 days.
      </p>
    );
  return (
    <>
      <TableRowsTools
        table={table}
        searchLabel="Search history"
        countedAs={{ one: "entry", many: "entries" }}
        before={null}
        after={null}
      />
      <TableBox label="History" rowCount={table.rowCount}>
        <div className="@max-xl/skills:sr-only">
          <TableHeads columns={COLUMNS}>
            {HEADS.map((head) => (
              <span key={head} role="columnheader">
                {head}
              </span>
            ))}
          </TableHeads>
        </div>
        {/* Narrow, only a screen reader has the heads, so the line over what comes first goes under the box's own. */}
        <div className="@max-xl/skills:-mt-px">
          <TableRowsBody
            table={table}
            columns={COLUMNS}
            noneMatch="Nothing matches."
            renderRow={(entry, rowIndex) => (
              <HistoryRow
                key={entry.key}
                columns={COLUMNS}
                environment={props.environment}
                entry={entry}
                rowIndex={rowIndex}
                onView={props.onView}
              />
            )}
          />
        </div>
      </TableBox>
      <p className="text-ui-xs text-muted-foreground">
        Goes back 30 days. A deleted skill stays longer, so you can restore it.
      </p>
    </>
  );
}
