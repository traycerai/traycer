import { useRef, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { SKILLS } from "@/components/settings/panels/skills.definitions";
import { skillRepositoriesReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { useSettingsRowDescriptionId } from "@/components/settings/settings-row-description";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  useBuiltInSkillsChange,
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
import { useSettingsDensity } from "@/providers/settings-density-context";
import { AdminOnly } from "./admin-only";
import { focusOpenTab } from "./focus-open-tab";
import { NewSkillsStart } from "./new-skills-start";
import { RepositorySources } from "./repository-sources";
import { TRAYCER_SOURCE } from "./skill-list-model";
import { SkillListRead } from "./skill-list-read";

/**
 * The Sources tab: where the environment's skills come from, agents, GitHub
 * and Traycer, and what a new one from each starts as.
 */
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
          <Sources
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

/** Says that the repositories cannot be read, until they are. Without any read before, how a new skill starts and the repositories are missing below. */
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

function Sources(props: {
  readonly environment: SkillsPickEnvironment;
  readonly list: SkillList;
  /** Null while they cannot be read: what depends on them is not shown, and the rest stays. */
  readonly repositories: readonly SkillRepository[] | null;
  readonly onShowSkills: (sources: readonly string[]) => void;
}): ReactNode {
  const { environment, list, repositories } = props;
  const { environmentId } = environment;
  const { reviewer, skillsOn } = list;
  const gap = useSettingsDensity() === "compact" ? "gap-3.5" : "gap-5";
  return (
    <div className={cn("flex flex-col", gap)}>
      <p className="max-w-[72ch] text-ui-sm text-pretty text-muted-foreground">
        Where skills come from, and what a new one starts as. A skill keeps its
        mode until it is changed on the skill itself, in Shared.
      </p>
      <SettingsGroup
        group={SKILLS.definitions.agents}
        showTitle
        tone="default"
        dataTestId="skill-sources-agents"
        fill={false}
      >
        <SettingsRow
          row={SKILLS.definitions.skillsOn}
          control={
            <SkillsSwitch
              environmentId={environmentId}
              reviewer={reviewer}
              on={skillsOn}
            />
          }
          details={
            !skillsOn || repositories === null ? null : (
              <NewSkillsStart
                environment={environment}
                list={list}
                repositories={repositories}
              />
            )
          }
        />
      </SettingsGroup>
      {repositories === null ? null : (
        <div inert={!skillsOn} className={cn(!skillsOn && "opacity-60")}>
          <RepositorySources
            environment={environment}
            list={list}
            repositories={repositories}
            onShowSkills={props.onShowSkills}
          />
        </div>
      )}
      {/* Agents use these also while they use none of the others. */}
      <BuiltInSkills
        environmentId={environmentId}
        list={list}
        onShow={() => props.onShowSkills([TRAYCER_SOURCE])}
      />
    </div>
  );
}

function SkillsSwitch(props: {
  readonly environmentId: string;
  readonly reviewer: boolean;
  readonly on: boolean;
}): ReactNode {
  const turn = useSkillsSwitch(props.environmentId);
  return (
    <SourceSwitch
      label={SKILLS.definitions.skillsOn.label}
      reviewer={props.reviewer}
      saving={turn.isPending}
      on={turn.isPending ? turn.variables : props.on}
      onTurn={(on) => turn.mutate(on)}
    />
  );
}

/** Traycer's own skills: how many are here, and whether a new one is used as soon as the app brings it. */
function BuiltInSkills(props: {
  readonly environmentId: string;
  readonly list: SkillList;
  readonly onShow: () => void;
}): ReactNode {
  const { list } = props;
  const { traycerSkills } = list;
  const change = useBuiltInSkillsChange(props.environmentId);
  const on = change.isPending ? change.variables : list.laterTraycerSkillsOn;
  const used = traycerSkills.filter(({ off }) => off === null).length;
  return (
    <SettingsGroup
      group={SKILLS.definitions.traycer}
      showTitle
      tone="default"
      dataTestId="skill-sources-traycer"
      fill={false}
    >
      <SettingsRow
        row={SKILLS.definitions.builtInSkills}
        status={
          <>
            <Button
              type="button"
              variant="underlined"
              size="inline"
              onClick={props.onShow}
            >
              {traycerSkills.length === 1
                ? "1 skill"
                : `${String(traycerSkills.length)} skills`}
            </Button>
            {` · ${String(used)} on · `}
            {on
              ? "Agents use a new one as soon as the app brings it."
              : "A new one is listed in Shared, off, until you turn it on."}
          </>
        }
        control={
          <SourceSwitch
            label={SKILLS.definitions.builtInSkills.label}
            reviewer={list.reviewer}
            saving={change.isPending}
            on={on}
            onTurn={(next) => change.mutate(next)}
          />
        }
      />
    </SettingsGroup>
  );
}

/** A switch only an admin may use, at the end of its row. */
function SourceSwitch(props: {
  readonly label: string;
  readonly reviewer: boolean;
  readonly saving: boolean;
  readonly on: boolean;
  readonly onTurn: (on: boolean) => void;
}): ReactNode {
  const describedById = useSettingsRowDescriptionId();
  return (
    <span className="inline-flex items-center gap-2">
      {props.saving ? <MutedAgentSpinner /> : null}
      <AdminOnly reviewer={props.reviewer}>
        <Switch
          aria-label={props.label}
          aria-describedby={describedById}
          checked={props.on}
          disabled={!props.reviewer}
          onCheckedChange={props.onTurn}
        />
      </AdminOnly>
    </span>
  );
}
