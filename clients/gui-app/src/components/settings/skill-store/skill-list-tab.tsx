import { useRef, type ReactNode, type Ref } from "react";
import { isSandboxHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { ChevronRight, Search } from "lucide-react";
import { useEnvironmentOverrideHosts } from "@/components/settings/environment/environment-host-controls-model";
import { ClearFiltersButton } from "@/components/home/toolbar/clear-filters-button";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { useHostOverridesSummaryReadQuery } from "@/hooks/environment/use-host-overrides-summary-query";
import { useIsTeamTask } from "@/hooks/epic/use-is-team-task";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import {
  runsOnYourOwn,
  type BotPlace,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { SkillGroupByMenu } from "./skill-group-by-menu";
import type { ListRow } from "./skill-list-model";
import { SkillListRead } from "./skill-list-read";
import {
  AS_GROUPED,
  NO_TICKS,
  type ChangeSkillListView,
  type SkillListView,
} from "./skill-list-view";
import type { OpenOverList } from "./skill-open-selection";
import { SkillTable } from "./skill-table";
import {
  botTableContents,
  matchingRows,
  placeValue,
  secondColumn,
  tableContents,
  ticksInTable,
} from "./skill-table-model";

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
}

/** The Skills tab: the skills of the environment, or of one bot, in one table, with its search and its grouping over it. */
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
        <BotMascot
          chatId={bot.chatId}
          appearance={bot.appearance}
          taskId={bot.taskId}
          size="xs"
        />
        <span className="truncate font-medium text-foreground">
          {placeValue(environment, bot).label}
        </span>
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
  const matching = matchingRows(table, view.search, view.ticks, null);
  const searchField = useRef<HTMLInputElement>(null);
  // "Clear" goes with what it cleared, so the keyboard goes on from the
  // search. On a touch screen that would open the keyboard over the list.
  const clear: ChangeSkillListView = (change) => {
    onView(change);
    if (!isCoarsePointer()) searchField.current?.focus();
  };
  const hosts = useEnvironmentOverrideHosts();
  const summary = useHostOverridesSummaryReadQuery({
    environmentId: environment.environmentId,
    enabled: true,
  });
  const narrowed =
    view.groupBy !== null ||
    Object.values(view.ticks).some((ticked) => ticked.size > 0);
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <SkillSearch
          field={searchField}
          value={view.search}
          onChange={(search) => onView((set) => ({ ...set, search }))}
        />
        <SkillGroupByMenu
          columns={[secondColumn(table), "source"]}
          groupBy={view.groupBy}
          onGroupBy={(groupBy) =>
            onView((set) => ({ ...set, groupBy, folding: AS_GROUPED }))
          }
          onFold={(folding) => onView((set) => ({ ...set, folding }))}
        />
        {narrowed ? (
          <ClearFiltersButton
            onClick={() =>
              clear((set) => ({
                ...set,
                ticks: NO_TICKS,
                groupBy: null,
                folding: AS_GROUPED,
              }))
            }
          />
        ) : null}
        <span className="ms-auto shrink-0 text-ui-xs whitespace-nowrap text-muted-foreground tabular-nums">
          {countWords(matching.length, table.rows.length)}
        </span>
      </div>
      <SkillTable
        table={table}
        matching={matching}
        view={view}
        onView={onView}
        onClear={() =>
          clear((set) => ({ ...set, search: "", ticks: NO_TICKS }))
        }
        rowOverrides={{ hosts, summary: summary.data }}
        onOpen={props.onOpen}
      />
    </>
  );
}

/** "168 skills", or "3 of 168" while a search or a tick leaves some out. */
function countWords(shown: number, all: number): string {
  if (shown < all)
    return `${shown.toLocaleString()} of ${all.toLocaleString()}`;
  return all === 1 ? "1 skill" : `${all.toLocaleString()} skills`;
}

function SkillSearch(props: {
  readonly field: Ref<HTMLInputElement>;
  readonly value: string;
  readonly onChange: (value: string) => void;
}): ReactNode {
  const { field, value, onChange } = props;
  return (
    <InputGroup className="h-8 w-full sm:max-w-60">
      <InputGroupAddon align="inline-start">
        <Search className="size-3.5" aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        ref={field}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Search skills"
        aria-label="Search skills"
        autoComplete="off"
        spellCheck={false}
      />
    </InputGroup>
  );
}
