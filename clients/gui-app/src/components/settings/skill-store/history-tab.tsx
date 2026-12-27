import { useEffect, useState, type ReactNode } from "react";
import { useSkillSeenMutation } from "@/hooks/skill-store/use-skill-seen-mutation";
import { useSkillLogQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { useOpenLink } from "@/lib/links/open-link";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { HistoryChangeDialog } from "./history-change-dialog";
import {
  BY_SKILL,
  HISTORY_FILTERS,
  entriesBySkill,
  historyEntries,
  historyGroupings,
  isAlone,
  withNothingGone,
  wordsOf,
  type HistoryEntry,
  type HistoryItem,
} from "./history-entries";
import { HistoryRow } from "./history-row";
import type { ListRow } from "./skill-list-model";
import { SkillListRead } from "./skill-list-read";
import type { OpenOverList } from "./skill-open-selection";
import {
  TableBox,
  TableHeads,
  type OpenRow,
  type TableColumns,
} from "./skill-table-parts";
import { TableRowsBody, TableRowsTools } from "./table-rows";
import { underHeadings } from "./under-headings";
import { useTableRows, type KeptRowsView } from "./use-table-rows";

/**
 * The History tab: a row for each press that did something to the environment's
 * skills or to a setting in Sources in the last 30 days, newest first, whoever
 * made it. A skill that is still deleted is there however long ago that was. A
 * row opens what it stands for: the change, the skills it was about, the skill,
 * its pull request, or Sources.
 */
export function HistoryTab(props: {
  readonly environment: SkillsPickEnvironment;
  /** The list's rows, for the skills that can be opened; undefined until read. */
  readonly rows: readonly ListRow[] | undefined;
  readonly onOpen: (selection: OpenOverList) => void;
  readonly onSources: () => void;
  readonly kept: KeptRowsView;
}): ReactNode {
  const { rows, onOpen } = props;
  const { environmentId, name } = props.environment;
  const read = useSkillLogQuery(environmentId);
  const shown = read.data ?? null;
  // What is on screen has been looked at, which clears the bell's line about it.
  const { mutate: markSeen } = useSkillSeenMutation("activity");
  const readAt = shown?.readAt ?? null;
  useEffect(() => {
    if (readAt !== null) markSeen({ environmentId, upTo: readAt });
  }, [environmentId, markSeen, readAt]);
  const openLink = useOpenLink();
  const [pressed, setPressed] = useState<HistoryEntry | null>(null);
  const entries = historyEntries(shown?.entries ?? [], name);
  // As it is by now: one that was restored has no Restore any more. A deletion
  // older than the 30 days is no longer listed then.
  const opened =
    pressed === null
      ? null
      : ([...entries, ...entriesBySkill(entries)].find(
          ({ key }) => key === pressed.key,
        ) ?? withNothingGone(pressed));
  const openerOf = (item: HistoryItem): (() => void) | null => {
    const opens = rows?.find(({ skill, name: listed }) =>
      item.skill === null
        ? skill === null && listed === item.name
        : skill?.skillId === item.skill.skillId,
    )?.opens;
    if (opens === undefined) return null;
    return () => {
      setPressed(null);
      onOpen(opens);
    };
  };
  const opens = (entry: HistoryEntry): OpenRow | null => {
    if (entry.items.length === 0) return props.onSources;
    const [item] = entry.items;
    if (!isAlone(entry) || item.change !== null) return () => setPressed(entry);
    const { pullRequest } = item;
    return pullRequest === null
      ? openerOf(item)
      : (press) => void openLink(pullRequest.url, "github", press);
  };
  return (
    <SkillListRead
      environmentName={name}
      failed={read.data === null || read.isError}
      onRetry={() => void read.refetch()}
    >
      {shown === null ? null : (
        <>
          <HistoryTable
            now={shown.readAt}
            entries={entries}
            opens={opens}
            kept={props.kept}
          />
          {opened === null ? null : (
            <HistoryChangeDialog
              environmentId={environmentId}
              entry={opened}
              openerOf={openerOf}
              onClose={() => setPressed(null)}
            />
          )}
        </>
      )}
    </SkillListRead>
  );
}

const COLUMNS: TableColumns = {
  grid: "@xl/skills:grid-cols-[minmax(0,1.1fr)_minmax(0,1.6fr)_minmax(0,1fr)_2.5rem]",
  count: 4,
};

const HEADS = ["Skill", "What happened", "Who", "When"];

function HistoryTable(props: {
  /** When it was read: what "Today" is. */
  readonly now: number;
  readonly entries: readonly HistoryEntry[];
  /** What a press on the row does; null where there is nothing to open. */
  readonly opens: (entry: HistoryEntry) => OpenRow | null;
  readonly kept: KeptRowsView;
}): ReactNode {
  const { entries } = props;
  const table = useTableRows({
    rows: (groupBy) =>
      groupBy === BY_SKILL ? entriesBySkill(entries) : entries,
    wordsOf,
    filterBy: HISTORY_FILTERS,
    groupings: historyGroupings(props.now),
    kept: props.kept,
  });
  const columns = table.groupBy === null ? COLUMNS : underHeadings(COLUMNS);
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
        beside={19.5}
        countedAs={{ one: "entry", many: "entries" }}
        after={null}
      />
      <TableBox label="History" rowCount={table.rowCount}>
        <div className="@max-xl/skills:sr-only">
          <TableHeads columns={columns}>
            {HEADS.map((head) => (
              <span key={head} role="columnheader" className="last:text-end">
                {head}
              </span>
            ))}
          </TableHeads>
        </div>
        {/* Narrow, only a screen reader has the heads, so the line over what comes first goes under the box's own. */}
        <div className="@max-xl/skills:-mt-px">
          <TableRowsBody
            table={table}
            columns={columns}
            noneMatch="Nothing matches."
            renderRow={(entry, rowIndex) => (
              <HistoryRow
                key={entry.key}
                columns={columns}
                entry={entry}
                search={table.search}
                rowIndex={rowIndex}
                onOpen={props.opens(entry)}
              />
            )}
          />
        </div>
      </TableBox>
      <p className="text-ui-xs text-muted-foreground">
        Shows 30 days. Deleted skills can still be restored.
      </p>
    </>
  );
}
