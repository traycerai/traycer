import { useRef, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { skillRepositoriesReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Switch } from "@/components/ui/switch";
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
import { ADDED_SKILL_ON_OR_OFF } from "./skill-starts";
import { focusOpenTab } from "./focus-open-tab";
import { NewSkillsFromAgents } from "./new-skills-from-agents";
import { PausedMark } from "./paused-mark";
import { RepositoryRow } from "./repository-row";
import { LOCK_TOOLTIP_MEMBER } from "./skill-dialog-words";
import { listRows, sourceKey, type ListRow } from "./skill-list-model";
import { skillCount } from "./skill-count";
import { SkillListRead } from "./skill-list-read";
import { TRAYCER } from "./skill-table-model";
import { TableBox } from "./skill-table-parts";
import { ItWhenAdded, SkillsFrom, SourceHeads, SourceRow } from "./source-row";
import { unavailableAria } from "./unavailable-aria";

/** The Sources tab: where the environment's skills come from, a row for each source, and what becomes of a skill that is added there. */
export function SourcesTab(props: {
  readonly environment: SkillsPickEnvironment;
  /** The page's list could not be read, or not again. */
  readonly failed: boolean;
  readonly onRetry: () => void;
  /** Shows the skills from these sources in Shared, by the keys of `sourceKey`. */
  readonly onShowSkills: (sources: readonly string[]) => void;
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
          <Agents
            environmentId={environment.environmentId}
            list={list}
            repositories={repositories.data ?? null}
          />
          <SourcesTable
            environment={environment}
            list={list}
            repositories={repositories.data ?? null}
            onShowSkills={props.onShowSkills}
          />
        </>
      )}
    </SkillListRead>
  );
}

/** Says that the repositories cannot be read, until they are. Without any read before, their rows and how agents' new skills start are missing. */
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

/** What agents may do, and how the skills start that they add. It stands over the table, since neither is about one source. */
function Agents(props: {
  readonly environmentId: string;
  readonly list: SkillList;
  /** Null while they cannot be read, and with them how new skills start. */
  readonly repositories: readonly SkillRepository[] | null;
}): ReactNode {
  const { environmentId, list, repositories } = props;
  const turn = useSkillsSwitch(environmentId);
  const on = turn.isPending ? turn.variables : list.agentsChangeSkills;
  return (
    <div className="flex flex-col gap-1">
      <AgentsSwitch
        reviewer={list.reviewer}
        on={on}
        isPending={turn.isPending}
        onTurn={(next) => turn.mutate(next)}
      />
      {repositories === null ? null : (
        <NewSkillsFromAgents
          environmentId={environmentId}
          list={list}
          repositories={repositories}
          agentsAdd={on}
        />
      )}
    </div>
  );
}

function AgentsSwitch(props: {
  readonly reviewer: boolean;
  readonly on: boolean;
  readonly isPending: boolean;
  readonly onTurn: (on: boolean) => void;
}): ReactNode {
  const { on, isPending } = props;
  return (
    <div className="flex items-center justify-between text-ui-sm">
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
        {/* Its room is always there, or the longer one would wrap anew as it comes. */}
        <span className="flex w-4 justify-end">
          {isPending ? <MutedAgentSpinner /> : null}
        </span>
        <AdminOnly reviewer={props.reviewer}>
          <Switch
            aria-label={AGENTS_CHANGE}
            checked={on}
            // Not `disabled`: the keyboard stays on it while its press is on its way.
            aria-disabled={isPending || undefined}
            {...unavailableAria(props.reviewer ? null : LOCK_TOOLTIP_MEMBER)}
            onCheckedChange={(next) => {
              if (props.reviewer && !isPending) props.onTurn(next);
            }}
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
}): ReactNode {
  const { environment, list, onShowSkills } = props;
  const rows = listRows(environment, list);
  const repositories = props.repositories ?? [];
  return (
    <TableBox label="Sources" rowCount={repositories.length + 2}>
      <SourceHeads />
      {/* Without titles over it, the line over the first row goes under the box's own. */}
      <div role="rowgroup" className="@max-xl/skills:-mt-px">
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
        <TraycerRow
          rowIndex={repositories.length + 2}
          environmentId={environment.environmentId}
          list={list}
          rows={rows.filter(({ skill }) => skill === null)}
          onShow={() => onShowSkills([TRAYCER.key])}
        />
      </div>
    </TableBox>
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
      whenAdded={
        <>
          <ItWhenAdded does={on ? "is" : "stays"} />
          <ChoiceSelect
            look="word"
            label="What becomes of new skills from Traycer"
            value={on ? "on" : "off"}
            choices={ADDED_SKILL_ON_OR_OFF}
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
