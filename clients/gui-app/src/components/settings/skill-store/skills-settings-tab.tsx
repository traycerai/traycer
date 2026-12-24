import { useRef, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { SKILLS } from "@/components/settings/panels/skills.definitions";
import { SettingsSegmentedControl } from "@/components/settings/controls/settings-segmented-control";
import { skillRepositoriesReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { useSettingsRowDescriptionId } from "@/components/settings/settings-row-description";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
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
import { useSettingsDensity } from "@/providers/settings-density-context";
import { AdminOnly } from "./admin-only";
import { focusOpenTab } from "./focus-open-tab";
import { NewSkillsSettings } from "./new-skills-settings";
import { SkillListRead } from "./skill-list-read";
import { SkillRepositoriesSettings } from "./skill-repositories-settings";

/**
 * The Settings tab: whether the environment uses skills at all, and under that
 * switch, locked while it is off, how new skills start, Traycer's skills and
 * the repositories skills come from.
 */
export function SkillsSettingsTab(
  props: SkillsSettingsActions & {
    readonly environment: SkillsPickEnvironment;
    /** The page's list could not be read, or not again. */
    readonly failed: boolean;
    readonly onRetry: () => void;
  },
): ReactNode {
  const { environment, failed, onRetry, ...actions } = props;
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
          <SkillsSettings
            {...actions}
            environmentId={environment.environmentId}
            list={list}
            repositories={repositories.data ?? null}
          />
        </>
      )}
    </SkillListRead>
  );
}

/** Says that the repositories cannot be read, until they are. Without any read before, "New skills" and "Repositories" are missing below. */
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

/** What the tab opens elsewhere on the page. */
interface SkillsSettingsActions {
  readonly onShowTraycerSkills: () => void;
  /** Opens Add skill on a repository, by its link. */
  readonly onImportMore: ((repositoryLink: string) => void) | null;
}

function SkillsSettings(
  props: SkillsSettingsActions & {
    readonly environmentId: string;
    readonly list: SkillList;
    /** Null while they cannot be read: what depends on them is not shown, and the rest stays. */
    readonly repositories: readonly SkillRepository[] | null;
  },
): ReactNode {
  const { environmentId, list, repositories } = props;
  const { reviewer, skillsOn } = list;
  const gap = useSettingsDensity() === "compact" ? "gap-3.5" : "gap-5";
  return (
    <div className={cn("flex flex-col", gap)}>
      <SettingsGroup
        group={SKILLS.definitions.use}
        showTitle={false}
        tone="default"
        dataTestId="skills-settings-switch"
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
        />
      </SettingsGroup>
      <div
        inert={!skillsOn}
        className={cn("flex flex-col", gap, !skillsOn && "opacity-60")}
      >
        {repositories === null ? null : (
          <NewSkillsSettings
            environmentId={environmentId}
            list={list}
            repositories={repositories}
          />
        )}
        <SettingsGroup
          group={SKILLS.definitions.traycerSkills}
          showTitle
          titleStatus={
            <TraycerSkillsOn list={list} onShow={props.onShowTraycerSkills} />
          }
          tone="default"
          dataTestId="skills-settings-traycer"
          fill={false}
        >
          <SettingsRow
            row={SKILLS.definitions.laterTraycerSkills}
            control={
              <LaterTraycerSkills
                environmentId={environmentId}
                reviewer={reviewer}
                on={list.laterTraycerSkillsOn}
              />
            }
          />
        </SettingsGroup>
        {repositories === null || repositories.length === 0 ? null : (
          <SkillRepositoriesSettings
            environmentId={environmentId}
            list={list}
            repositories={repositories}
            onImportMore={props.onImportMore}
          />
        )}
      </div>
    </div>
  );
}

function SkillsSwitch(props: {
  readonly environmentId: string;
  readonly reviewer: boolean;
  readonly on: boolean;
}): ReactNode {
  const turn = useSkillsSwitch(props.environmentId);
  const describedById = useSettingsRowDescriptionId();
  return (
    <span className="inline-flex items-center gap-2">
      {turn.isPending ? <MutedAgentSpinner /> : null}
      <AdminOnly reviewer={props.reviewer}>
        <Switch
          aria-label={SKILLS.definitions.skillsOn.label}
          aria-describedby={describedById}
          checked={turn.isPending ? turn.variables : props.on}
          disabled={!props.reviewer}
          onCheckedChange={(on) => turn.mutate(on)}
        />
      </AdminOnly>
    </span>
  );
}

/** At the end of the heading's line: how many of Traycer's skills are on here, and the way to them. */
function TraycerSkillsOn(props: {
  readonly list: SkillList;
  readonly onShow: () => void;
}): ReactNode {
  const on = props.list.traycerSkills.filter(({ off }) => off === null);
  return (
    <span className="ml-auto inline-flex items-center gap-1 font-normal tabular-nums">
      {String(on.length)} on ·
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        aria-label="Show Traycer's skills"
        onClick={props.onShow}
      >
        Show
      </Button>
    </span>
  );
}

const LATER_TRAYCER_SKILLS = [
  { value: "on", label: "Turn it on" },
  { value: "off", label: "Leave it off" },
] as const;

function LaterTraycerSkills(props: {
  readonly environmentId: string;
  readonly reviewer: boolean;
  readonly on: boolean;
}): ReactNode {
  const change = useLaterTraycerSkillsChange(props.environmentId);
  const on = change.isPending ? change.variables : props.on;
  return (
    <span className="inline-flex items-center gap-2">
      {change.isPending ? <MutedAgentSpinner /> : null}
      <AdminOnly reviewer={props.reviewer}>
        <SettingsSegmentedControl
          value={on ? "on" : "off"}
          options={LATER_TRAYCER_SKILLS}
          ariaLabel={SKILLS.definitions.laterTraycerSkills.label}
          disabled={!props.reviewer}
          onChange={(value) => change.mutate(value === "on")}
        />
      </AdminOnly>
    </span>
  );
}
