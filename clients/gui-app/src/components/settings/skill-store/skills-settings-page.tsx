import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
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
import { CloudPageFrame } from "@/components/settings/personal/personal-page-frame";
import { AddSkillButton } from "./add-skill-button";
import { InfoTip } from "./info-tip";
import { chooseSkillsPick, environmentPickFor } from "./open-skills-page";
import { SkillsForPick } from "./skills-for-pick";
import { SkillsPageMenu } from "./skills-page-menu";
import { SkillsPicker } from "./skills-picker";

/**
 * Settings ▸ Skills, under Account: the skills of an environment, a task or a
 * bot, picked in the page's own picker. It opens on the last pick, and on
 * Personal before the first. It reads the skill store as the person, so it
 * needs no computer, and a computer outside Personal shows it as any other.
 */
export function SkillsSettingsPage(): ReactNode {
  const stored = useSkillsPickStore((state) => state.pick);
  const personal = usePersonalEnvironment(stored === null);
  if (stored !== null) return <PickedSkillsPage pick={stored} />;
  if (personal.environmentId !== null)
    return (
      <PickedSkillsPage
        pick={environmentPick({
          environmentId: personal.environmentId,
          name: "Personal",
          personal: true,
        })}
      />
    );
  return (
    <SkillsPageShell pick={null}>
      {personal.resolved ? (
        <TeamReadFailed
          message="Couldn't read Personal's skills."
          onRetry={personal.retry}
        />
      ) : (
        <AgentSpinningDots
          className={undefined}
          testId="skills-page-loading"
          variant={undefined}
          tone="muted"
        />
      )}
    </SkillsPageShell>
  );
}

/**
 * The page for a pick. The heading and the picker stay whatever the pick's
 * environment answers, so another pick is always one press away; the list is
 * read from the cloud behind that environment's boundary, as every page of an
 * environment's settings is, keyed by it so a pick elsewhere starts afresh.
 */
function PickedSkillsPage(props: { readonly pick: SkillsPick }): ReactNode {
  const { environment } = props.pick;
  useSidebarFollowsPick(props.pick);
  return (
    <SkillsPageShell pick={props.pick}>
      <SkillsPicker pick={props.pick} onPick={chooseSkillsPick} />
      <CloudPageFrame
        key={environment.environmentId}
        section="skills"
        pick={environmentPickFor(environment)}
        target={
          environment.personal
            ? { kind: "personal" }
            : { kind: "team", environmentId: environment.environmentId }
        }
      >
        <SkillsForPick pick={props.pick} onPick={chooseSkillsPick} />
      </CloudPageFrame>
    </SkillsPageShell>
  );
}

function SkillsPageShell(props: {
  readonly pick: SkillsPick | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <SettingsPanelShell
      title="Skills"
      titleInfo={
        <InfoTip
          label="Instructions agents follow for a kind of task."
          mark="info"
          side="bottom"
        />
      }
      headerAction={
        props.pick === null ? undefined : (
          <div className="flex items-center gap-2">
            <SkillsPageMenu />
            <AddSkillButton />
          </div>
        )
      }
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className="flex flex-col gap-4">{props.children}</div>
    </SettingsPanelShell>
  );
}

/**
 * The sidebar's Environment picker and the page's follow each other, judged
 * by the environment each shows. When they differ, whichever moved since they
 * last agreed leads: the sidebar's choice moves the page to that environment
 * once the environment is known (a Local row, a computer whose settings have
 * not moved, shows Personal); otherwise the page's pick moves the sidebar,
 * as on opening the page or a pick restored for the account. The person's
 * own picks on the page move both at once (`chooseSkillsPick`).
 */
function useSidebarFollowsPick(pick: SkillsPick): void {
  const sidebarPick = useEnvironmentPick();
  const sidebarValue = environmentPickValue(sidebarPick);
  const environments = useEnvironmentListQuery(true).data?.environments;
  const personalId = usePersonalEnvironment(true).environmentId;
  const pickedId = pick.environment.environmentId;
  // The sidebar value the page last agreed with; null before the first run.
  const agreedSidebar = useRef<string | null>(null);
  const follow = useEffectEvent(() => {
    const shown = environmentShownBy(sidebarPick, personalId, environments);
    if (shown?.environmentId === pickedId) {
      agreedSidebar.current = sidebarValue;
      return;
    }
    if (
      agreedSidebar.current !== null &&
      agreedSidebar.current !== sidebarValue
    ) {
      if (shown === null) return;
      agreedSidebar.current = sidebarValue;
      useSkillsPickStore.getState().setPick(environmentPick(shown));
      return;
    }
    const led = environmentPickFor(pick.environment);
    agreedSidebar.current = environmentPickValue(led);
    useSettingsEnvironmentPickStore.getState().setPickUnprompted(led);
  });
  useEffect(() => {
    follow();
  }, [sidebarValue, pickedId, personalId, environments]);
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
