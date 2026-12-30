import { useLayoutEffect, useState } from "react";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import {
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import type {
  BotPick,
  SkillsPickEnvironment,
} from "@/lib/skill-store/skills-pick";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  armSkillPageOpenIntent,
  armSkillReviewOpenIntent,
  type SkillOpened,
} from "@/stores/tabs/settings-open-intent-store";

/** The sidebar's Environment pick that shows `environment`. */
export function environmentPickFor(
  environment: SkillsPickEnvironment,
): EnvironmentPick {
  return environment.personal
    ? PERSONAL_PICK
    : { kind: "team", environmentId: environment.environmentId };
}

/**
 * The cloud environment a sidebar pick shows on the Skills page, Personal for a
 * Local computer, or `null` while the pick or its environment is not known.
 */
export function environmentShownBy(
  sidebarPick: EnvironmentPick,
  personalId: string | null,
  environments: EnvironmentListResponseV11["environments"] | undefined,
): SkillsPickEnvironment | null {
  if (sidebarPick.kind === "unresolved") {
    return null;
  }
  if (sidebarPick.kind === "team") {
    const team = environments?.find(
      (environment) =>
        environment.ownerKind === "organization" &&
        environment.environmentId === sidebarPick.environmentId,
    );
    return team === undefined
      ? null
      : {
          environmentId: team.environmentId,
          name: team.label,
          personal: false,
        };
  }
  return personalId === null
    ? null
    : { environmentId: personalId, name: "Personal", personal: true };
}

interface WaitingOpen {
  readonly act: number;
  readonly open: () => void;
}

// The editor must hear the request before changing the sidebar pick unmounts it.
// Keep the destination in that visit so an unanswered question dies with it.
let askEditor: ((request: WaitingOpen) => void) | null = null;

export function useSkillOpenGuard(dirty: boolean, discard: () => void) {
  const [waiting, setWaiting] = useState<WaitingOpen | null>(null);
  const act = useSettingsEnvironmentPickStore((state) => state.acts);
  useLayoutEffect(() => {
    if (!dirty) return;
    askEditor = setWaiting;
    return () => {
      if (askEditor === setWaiting) askEditor = null;
    };
  }, [dirty]);

  if (waiting === null) return null;
  if (!dirty || waiting.act !== act) {
    setWaiting(null);
    return null;
  }
  return {
    cancel: () => setWaiting(null),
    discard: () => {
      if (waiting.act !== useSettingsEnvironmentPickStore.getState().acts)
        return;
      setWaiting(null);
      discard();
      waiting.open();
    },
  };
}

function openSkillsPage(
  environment: SkillsPickEnvironment,
  arm: () => void,
): void {
  const open = () => {
    useSettingsEnvironmentPickStore
      .getState()
      .setPick(environmentPickFor(environment));
    navigateToSettingsSection("skills");
    arm();
  };
  if (askEditor === null) open();
  else
    askEditor({
      act: useSettingsEnvironmentPickStore.getState().startFollow(),
      open,
    });
}

/** Opens the Skills page of the bot's environment on the bot's own skills. `hostId` is the computer it runs on, null where its task names none. */
export function openBotSkills(bot: BotPick, hostId: string | null): void {
  openSkillsPage(bot.environment, () =>
    armSkillPageOpenIntent({
      environmentId: bot.environment.environmentId,
      opens: { skillsOf: bot, hostId },
    }),
  );
}

/**
 * Opens an environment's Skills page from anywhere with `opens` over it: the
 * skill as a click on its row opens it, a waiting change's review as the
 * bell's Review does, or the skill's History at the change that a chat's card
 * or the bell's line stands for. The page opens it from the list it holds, else once its own read
 * shows it, and its own History where that change can't be opened.
 */
export function openSkill(
  environment: SkillsPickEnvironment,
  skillId: string,
  opens: SkillOpened,
): void {
  openSkillsPage(environment, () =>
    armSkillReviewOpenIntent({
      environmentId: environment.environmentId,
      skillId,
      opens,
    }),
  );
}

/**
 * Opens an environment's Skills page on its History tab, as the bell's
 * changed-without-approval line about several skills does. The tab's opening
 * marks it read.
 */
export function openSkillActivity(environment: SkillsPickEnvironment): void {
  openSkillsPage(environment, () =>
    armSkillPageOpenIntent({
      environmentId: environment.environmentId,
      opens: "activity",
    }),
  );
}

/**
 * Opens an environment's Skills page on its Needs approval tab with nothing
 * open over it, as the bell's row for several skills waiting there does.
 */
export function openSkillsNeedsApproval(
  environment: SkillsPickEnvironment,
): void {
  openSkillsPage(environment, () =>
    armSkillPageOpenIntent({
      environmentId: environment.environmentId,
      opens: "needs approval",
    }),
  );
}
