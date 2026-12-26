import { useRef, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { skillRepositoriesReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  useLaterTraycerSkillsChange,
  useSkillsSwitch,
} from "@/hooks/skill-store/use-skill-settings-mutations";
import {
  useSkillListQuery,
  useSkillRepositoriesQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import type {
  SkillList,
  SkillRepository,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { AdminOnly } from "./admin-only";
import { ChoiceSelect } from "./choice-select";
import { LATER_SKILLS_ON_OR_OFF } from "./skill-starts";
import { focusOpenTab } from "./focus-open-tab";
import { MadeHereRow } from "./made-here-row";
import { PausedMark } from "./paused-mark";
import { RepositoryRow } from "./repository-row";
import { LOCK_TOOLTIP_MEMBER } from "./skill-dialog-words";
import { listRows, sourceKey, type ListRow } from "./skill-list-model";
import { skillCount } from "./skill-count";
import { SkillListRead } from "./skill-list-read";
import { MADE_HERE, TRAYCER } from "./skill-table-model";
import { TableBox } from "./skill-table-parts";
import { Fact, SkillsFrom, SourceRow } from "./source-row";
import { unavailableAria } from "./unavailable-aria";
import { useViewerLock } from "./viewer-lock";

/** The Sources tab: where the environment's skills come from, a row for each source, and how new ones from there start. */
export function SourcesTab(props: {
  readonly environment: SkillsPickEnvironment;
  /** The page's list could not be read, or not again. */
  readonly failed: boolean;
  readonly onRetry: () => void;
  /** Shows the skills from these sources in Shared, by the keys of `sourceKey`. */
  readonly onShowSkills: (sources: readonly string[]) => void;
  readonly canAdd: boolean;
  /** Opens Add skill. */
  readonly onAdd: () => void;
}): ReactNode {
  const { environment, failed, onRetry } = props;
  const list = useSkillListQuery(environment.environmentId).data ?? null;
  const repositories = useSkillRepositoriesQuery(environment.environmentId);
  return (
    <SkillListRead
      environmentName={environment.name}
      failed={failed}
      onRetry={() => {
        onRetry();
        void repositories.refetch();
      }}
    >
      {list === null || !repositories.isFetched ? null : (
        <>
          {failed ? null : (
            <RepositoriesRead
              environmentName={environment.name}
              repositories={repositories}
            />
          )}
          <AgentsSwitch
            environmentId={environment.environmentId}
            reviewer={list.reviewer}
            on={list.agentsChangeSkills}
          />
          <SourcesTable
            environment={environment}
            list={list}
            repositories={repositories.data ?? null}
            onShowSkills={props.onShowSkills}
            canAdd={props.canAdd}
            onAdd={props.onAdd}
          />
        </>
      )}
    </SkillListRead>
  );
}

/** Says that the repositories cannot be read, until they are. Without any read before, their rows and how agents' new skills start are missing below. */
function RepositoriesRead(props: {
  readonly environmentName: string;
  readonly repositories: UseQueryResult<readonly SkillRepository[]>;
}): ReactNode {
  const { data, isError, isFetching, refetch } = props.repositories;
  const line = useRef<HTMLDivElement>(null);
  if (!isError && data !== undefined) return null;
  return (
    <div
      ref={line}
      aria-busy={isFetching}
      className="flex flex-wrap items-center gap-x-1.5"
    >
      <TeamReadFailed
        message={skillRepositoriesReadFailed(props.environmentName)}
        onRetry={() => {
          void refetch({ cancelRefetch: false });
          // This line goes once they are read.
          focusOpenTab(line.current);
        }}
      />
      {isFetching ? <MutedAgentSpinner /> : null}
    </div>
  );
}

const AGENTS_CHANGE = "Agents can add and edit skills";

/** Whether agents may change skills. It stands over the table, since it is about all skills and not about one source. */
function AgentsSwitch(props: {
  readonly environmentId: string;
  readonly reviewer: boolean;
  readonly on: boolean;
}): ReactNode {
  const turn = useSkillsSwitch(props.environmentId);
  const on = turn.isPending ? turn.variables : props.on;
  return (
    <div className="flex items-center justify-between gap-4 text-ui-sm">
      {/* Both take the same place, so what is under them stays where it is also where the longer one wraps. */}
      <p role="status" className="grid min-w-0 items-center *:[grid-area:1/1]">
        <span
          aria-hidden={!on}
          className={cn("font-medium", !on && "invisible")}
        >
          {AGENTS_CHANGE}
        </span>
        <span
          aria-hidden={on}
          className={cn(
            "inline-flex items-center gap-2 text-muted-foreground",
            on && "invisible",
          )}
        >
          <PausedMark hangs={false} />
          Agents can use skills, but not add or edit them.
        </span>
      </p>
      <span className="inline-flex shrink-0 items-center gap-2">
        {turn.isPending ? <MutedAgentSpinner /> : null}
        <AdminOnly reviewer={props.reviewer}>
          <Switch
            aria-label={AGENTS_CHANGE}
            checked={on}
            disabled={!props.reviewer}
            onCheckedChange={(next) => turn.mutate(next)}
          />
        </AdminOnly>
      </span>
    </div>
  );
}

function SourcesTable(props: {
  readonly environment: SkillsPickEnvironment;
  readonly list: SkillList;
  /** Null while they cannot be read: what depends on them is not shown, and the rest stays. */
  readonly repositories: readonly SkillRepository[] | null;
  readonly onShowSkills: (sources: readonly string[]) => void;
  readonly canAdd: boolean;
  readonly onAdd: () => void;
}): ReactNode {
  const { environment, list, onShowSkills } = props;
  const rows = listRows(environment, list);
  const rowsOf = (source: string): readonly ListRow[] =>
    rows.filter((row) => sourceKey(environment, row) === source);
  const repositories = props.repositories ?? [];
  const noneYet = props.repositories !== null && repositories.length === 0;
  const others = noneYet ? 1 : repositories.length;
  return (
    <TableBox label="Sources" rowCount={others + 2}>
      {/* The line over the first row goes under the box's own. */}
      <div role="rowgroup" className="-mt-px">
        <MadeHereRow
          environmentId={environment.environmentId}
          list={list}
          repositories={props.repositories}
          rows={rowsOf(MADE_HERE.key)}
          onShow={() => onShowSkills([MADE_HERE.key])}
        />
        {repositories.map((repository, index) => {
          const theirs = rows.filter(({ skill }) =>
            repository.skills.some(({ skillId }) => skillId === skill?.skillId),
          );
          return (
            <RepositoryRow
              key={repository.sourceId}
              rowIndex={index + 2}
              environment={environment}
              repository={repository}
              repositories={repositories}
              reviewer={list.reviewer}
              newSkillsIn={list.newSkillsIn}
              rows={theirs}
              onShow={() =>
                onShowSkills([
                  ...new Set(theirs.map((row) => sourceKey(environment, row))),
                ])
              }
            />
          );
        })}
        {noneYet ? (
          <NoRepositoryRow canAdd={props.canAdd} onAdd={props.onAdd} />
        ) : null}
        <TraycerRow
          rowIndex={others + 2}
          environmentId={environment.environmentId}
          list={list}
          rows={rowsOf(TRAYCER.key)}
          onShow={() => onShowSkills([TRAYCER.key])}
        />
      </div>
    </TableBox>
  );
}

function NoRepositoryRow(props: {
  readonly canAdd: boolean;
  readonly onAdd: () => void;
}): ReactNode {
  const locked = useViewerLock();
  return (
    <SourceRow
      rowIndex={2}
      mark={{ kind: "repository" }}
      name="GitHub"
      facts={<Fact>No repository yet</Fact>}
      newSkills={null}
      end={
        <TooltipWrapper
          label={locked}
          side="bottom"
          sideOffset={undefined}
          align="end"
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={locked === null && !props.canAdd}
            {...unavailableAria(locked)}
            className="aria-disabled:opacity-50"
            onClick={() => {
              if (locked === null) props.onAdd();
            }}
          >
            Add repository
          </Button>
        </TooltipWrapper>
      }
    />
  );
}

/** Traycer's own skills, and whether one that the app brings later comes in on. */
function TraycerRow(props: {
  readonly rowIndex: number;
  readonly environmentId: string;
  readonly list: SkillList;
  readonly rows: readonly ListRow[];
  readonly onShow: () => void;
}): ReactNode {
  const { list, rows } = props;
  const change = useLaterTraycerSkillsChange(props.environmentId);
  const on = change.isPending ? change.variables : list.laterTraycerSkillsOn;
  return (
    <SourceRow
      rowIndex={props.rowIndex}
      mark={{ kind: "traycer" }}
      name={TRAYCER.label}
      facts={
        <SkillsFrom
          rows={rows}
          words={skillCount(rows.length)}
          onShow={props.onShow}
        />
      }
      newSkills={
        <>
          {on ? "New skills are " : "New skills stay "}
          <ChoiceSelect
            look="word"
            label="What becomes of new built-in skills"
            value={on ? "on" : "off"}
            choices={LATER_SKILLS_ON_OR_OFF}
            locked={list.reviewer ? null : LOCK_TOOLTIP_MEMBER}
            disabled={false}
            onPick={(picked) => change.mutate(picked === "on")}
          />
        </>
      }
      end={change.isPending ? <MutedAgentSpinner /> : null}
    />
  );
}
