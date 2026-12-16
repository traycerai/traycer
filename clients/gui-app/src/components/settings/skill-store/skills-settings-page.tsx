import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useSkillListQuery } from "@/hooks/skill-store/use-skill-store-reads";
import {
  environmentPickValue,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import {
  environmentPick,
  type SkillsPick,
  type SkillsPickEnvironment,
} from "@/lib/skill-store/skills-pick";
import {
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import { AddSkillButton } from "./add-skill-button";
import { InfoTip } from "./info-tip";
import { chooseSkillsPick, environmentPickFor } from "./open-skills-page";
import { SkillsForPick } from "./skills-for-pick";
import { SkillsPageMenu } from "./skills-page-menu";

/**
 * Settings ▸ Skills, under Account: the skills of an environment, a task or a
 * bot, picked in the page's own picker. It opens on the last pick, and on
 * Personal before the first. It reads the skill store as the person, so it
 * needs no computer, and a computer outside Personal shows it as any other.
 */
export function SkillsSettingsPage(): ReactNode {
  const stored = useSkillsPickStore((state) => state.pick);
  const personal = usePersonalEnvironment(stored === null);
  const shell = (children: ReactNode, pick: SkillsPick | null): ReactNode => (
    <SettingsPanelShell
      title="Skills"
      titleInfo={
        <InfoTip
          label="Instructions agents follow for a kind of task."
          mark="info"
          side="bottom"
        />
      }
      headerAction={pick === null ? undefined : <SkillsPageActions pick={pick} />}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      {children}
    </SettingsPanelShell>
  );
  if (stored !== null) return shell(<PickedSkills pick={stored} />, stored);
  if (personal.environmentId !== null) {
    const pick = environmentPick({
      environmentId: personal.environmentId,
      name: "Personal",
      personal: true,
    });
    return shell(<PickedSkills pick={pick} />, pick);
  }
  if (!personal.resolved)
    return shell(
      <AgentSpinningDots
        className={undefined}
        testId="skills-page-loading"
        variant={undefined}
        tone="muted"
      />,
      null,
    );
  return shell(
    <TeamReadFailed
      message="Couldn't read Personal's skills."
      onRetry={personal.retry}
    />,
    null,
  );
}

function SkillsPageActions(props: { readonly pick: SkillsPick }): ReactNode {
  const list = useSkillListQuery(props.pick.environment.environmentId);
  return (
    <div className="flex items-center gap-2">
      <SkillsPageMenu environment={props.pick.environment} list={list} />
      <AddSkillButton pick={props.pick} />
    </div>
  );
}

function PickedSkills(props: { readonly pick: SkillsPick }): ReactNode {
  useSidebarFollowsPick(props.pick);
  return (
    <div className="flex flex-col gap-4">
      {/* Keyed by the environment, so a pick in another one drops the
          list's filter and search. */}
      <SkillsForPick
        key={props.pick.environment.environmentId}
        pick={props.pick}
        onPick={chooseSkillsPick}
      />
    </div>
  );
}

/**
 * The sidebar's Environment picker and the page's follow each other. Opening
 * the page moves the sidebar to the pick's environment, as the person's
 * picks on the page do (`chooseSkillsPick`); after that, a choice in the
 * sidebar moves the page to that environment. A Local row, a computer whose
 * settings have not moved, shows Personal's skills.
 */
function useSidebarFollowsPick(pick: SkillsPick): void {
  const sidebarPick = useEnvironmentPick();
  const sidebarValue = environmentPickValue(sidebarPick);
  const environments = useEnvironmentListQuery(true).data?.environments;
  const personal = usePersonalEnvironment(true);
  const sidebarSeen = useRef<string | null>(null);
  const pickValue = environmentPickValue(environmentPickFor(pick.environment));
  const sidebarMoved = useEffectEvent((value: string) => {
    if (sidebarSeen.current === null) {
      sidebarSeen.current = value;
      if (value !== pickValue)
        useSettingsEnvironmentPickStore
          .getState()
          .setPickUnprompted(environmentPickFor(pick.environment));
      return;
    }
    if (sidebarSeen.current === value) return;
    sidebarSeen.current = value;
    const followed = environmentShownBy(
      sidebarPick,
      personal.environmentId,
      environments,
    );
    if (
      followed !== null &&
      followed.environmentId !== pick.environment.environmentId
    )
      useSkillsPickStore.getState().setPick(environmentPick(followed));
  });
  useEffect(() => {
    sidebarMoved(sidebarValue);
  }, [sidebarValue]);
}

/**
 * The environment a sidebar pick shows on the Skills page, once the list of
 * environments names it.
 */
function environmentShownBy(
  sidebarPick: EnvironmentPick,
  personalId: string | null,
  environments:
    | ReadonlyArray<{
        readonly environmentId: string;
        readonly label: string;
      }>
    | undefined,
): SkillsPickEnvironment | null {
  if (sidebarPick.kind === "unresolved") return null;
  if (sidebarPick.kind === "team") {
    const team = environments?.find(
      (environment) => environment.environmentId === sidebarPick.environmentId,
    );
    return team === undefined
      ? null
      : { environmentId: team.environmentId, name: team.label, personal: false };
  }
  return personalId === null
    ? null
    : { environmentId: personalId, name: "Personal", personal: true };
}
