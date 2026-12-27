import { useRef, type ReactNode } from "react";
import { isSandboxHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { ArrowUpDown, ChevronRight } from "lucide-react";
import { useEnvironmentOverrideHosts } from "@/components/settings/environment/environment-host-controls-model";
import { Button } from "@/components/ui/button";
import { useHostOverridesSummaryReadQuery } from "@/hooks/environment/use-host-overrides-summary-query";
import { useIsTeamTask } from "@/hooks/epic/use-is-team-task";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import type {
  SkillWithCopy,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  runsOnYourOwn,
  type BotPlace,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import type { ListRow } from "./skill-list-model";
import { SkillListRead } from "./skill-list-read";
import {
  NO_TICKS,
  type ChangeSkillListView,
  type SkillListView,
} from "./skill-list-view";
import type { OpenOverList } from "./skill-open-selection";
import { SkillTable } from "./skill-table";
import { SkillValueMark } from "./skill-value-mark";
import {
  botTableContents,
  filterColumns,
  matchingRows,
  placeValue,
  sortChoices,
  tableContents,
  ticksInTable,
} from "./skill-table-model";
import { TableFilter, TableFilterChips } from "./table-filter";
import { TableChoice } from "./table-choice";
import { TableGroupBy } from "./table-group-by";
import { TableSearch, TableTally, TableToolbar } from "./table-tools";
import { ALL_OPEN, foldingOnSearch } from "./table-values";
import { useHeldRows } from "./use-held-rows";

/** A bot whose table shows. */
export interface TableBot extends BotPlace {
  readonly taskId: string;
  /** The computer it runs on, null where its task names none. */
  readonly hostId: string | null;
}

interface SkillListTabProps {
  readonly environment: SkillsPickEnvironment;
  /** The environment's; undefined until the list has answered. */
  readonly rows: readonly ListRow[] | undefined;
  /** The list could not be read; said beside the last list, or alone with none. */
  readonly failed: boolean;
  readonly onRetry: () => void;
  /** Whose skills the table holds; null for the whole list. */
  readonly bot: TableBot | null;
  /** Goes back from a bot's table to the whole list. */
  readonly onWholeList: () => void;
  /** The shown table's. */
  readonly view: SkillListView;
  readonly onView: ChangeSkillListView;
  readonly onOpen: (selection: OpenOverList) => void;
  /** Opens a change that has to be decided on before the skill's mode can be set. */
  readonly onReview: (skill: SkillWithCopy, change: WaitingChange) => void;
}

/** The Shared tab: the skills of the environment, or of one bot, in one table, with its search, its filter, its grouping and its sort over it. */
export function SkillListTab(props: SkillListTabProps): ReactNode {
  const { environment, bot, rows } = props;
  const list = (
    <SkillListRead
      environmentName={environment.name}
      failed={props.failed}
      onRetry={props.onRetry}
    >
      {rows === undefined ? null : <SkillList {...props} rows={rows} />}
    </SkillListRead>
  );
  if (bot === null) return list;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <BotCrumb
          environment={environment}
          bot={bot}
          onWholeList={props.onWholeList}
        />
        {environment.personal ? (
          <RunsOnLine bot={bot} personalId={environment.environmentId} />
        ) : null}
      </div>
      {list}
    </div>
  );
}

/** Over a bot's table: whose it is, after the way back to the whole list. */
function BotCrumb(props: {
  readonly environment: SkillsPickEnvironment;
  readonly bot: BotPlace;
  readonly onWholeList: () => void;
}): ReactNode {
  const { environment, bot } = props;
  const { mark, label } = placeValue(environment, bot);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-ui-sm text-muted-foreground">
      <Button
        type="button"
        variant="plain-link"
        size="inline"
        className="max-w-full min-w-0 shrink"
        onClick={props.onWholeList}
      >
        <span className="truncate">Skills in {environment.name}</span>
      </Button>
      <ChevronRight aria-hidden className="size-3.5 shrink-0" />
      <span className="flex min-w-0 items-center gap-1.5">
        {mark === null ? null : <SkillValueMark mark={mark} />}
        <span className="truncate font-medium text-foreground">{label}</span>
      </span>
    </div>
  );
}

/**
 * Why a bot that works in a team's task has the person's own skills. Nothing
 * for a computer the person's list no longer has, such as a destroyed sandbox.
 */
function RunsOnLine(props: {
  readonly bot: TableBot;
  readonly personalId: string;
}): ReactNode {
  const { taskId, hostId } = props.bot;
  const teamTask = useIsTeamTask(taskId, props.personalId);
  const computer = useHostDirectoryEntry(hostId);
  if (!teamTask || computer === null) return null;
  return (
    <p className="text-ui-sm text-muted-foreground">
      {runsOnYourOwn(isSandboxHostDirectoryEntry(computer))}
    </p>
  );
}

function SkillList(
  props: SkillListTabProps & { readonly rows: readonly ListRow[] },
): ReactNode {
  const { environment, bot, onView } = props;
  const table =
    bot === null
      ? tableContents(environment, props.rows)
      : botTableContents(environment, bot, props.rows);
  const view = { ...props.view, ticks: ticksInTable(table, props.view.ticks) };
  const listed = useHeldRows(
    table.rows,
    matchingRows(table, view.search, view.ticks, null),
    props.view,
  );
  const searchField = useRef<HTMLInputElement>(null);
  const hosts = useEnvironmentOverrideHosts();
  const summary = useHostOverridesSummaryReadQuery({
    environmentId: environment.environmentId,
    enabled: true,
  });
  const filters = filterColumns(table, view, onView);
  const clear = () =>
    onView((set) => ({ ...set, search: "", ticks: NO_TICKS }));
  // What was pressed goes with what it cleared, so the keyboard goes on from
  // the search. On a touch screen that would open the keyboard over the list.
  const focusSearch = () => {
    if (!isCoarsePointer()) searchField.current?.focus();
  };
  return (
    <>
      <TableToolbar>
        <TableSearch
          field={searchField}
          label="Search skills"
          beside={34.25}
          value={view.search}
          onChange={(search) =>
            onView((set) => ({
              ...set,
              search,
              folding: foldingOnSearch(set.folding, search),
            }))
          }
        />
        <TableFilter columns={filters} />
        <TableGroupBy
          columns={filters.map(({ id, label }) => ({ id, label }))}
          groupBy={view.groupBy}
          onGroupBy={(groupBy) =>
            onView((set) => ({ ...set, groupBy, folding: ALL_OPEN }))
          }
          onFold={(folding) => onView((set) => ({ ...set, folding }))}
        />
        <TableChoice
          icon={ArrowUpDown}
          label="Sort by"
          options={sortChoices(table)}
          value={view.sort.column}
          onChoose={(column) =>
            onView((set) => ({ ...set, sort: { column, reversed: false } }))
          }
        >
          {null}
        </TableChoice>
        <TableTally
          shown={listed.length}
          all={table.rows.length}
          as={{ one: "skill", many: "skills" }}
        />
      </TableToolbar>
      <TableFilterChips
        columns={filters}
        onClear={() => onView((set) => ({ ...set, ticks: NO_TICKS }))}
        onFocusSearch={focusSearch}
      />
      <SkillTable
        table={table}
        listed={listed}
        view={view}
        onView={onView}
        onClear={() => {
          clear();
          focusSearch();
        }}
        rowOverrides={{ hosts, summary: summary.data }}
        onOpen={(row) => props.onOpen(row.opens)}
        onReview={props.onReview}
      />
    </>
  );
}
