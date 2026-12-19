import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import {
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import {
  environmentPick,
  type SkillsPick,
  type SkillsPickEnvironment,
} from "@/lib/skill-store/skills-pick";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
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
 * The cloud environment a sidebar pick shows on the Skills page, or `null` when
 * the pick is unresolved, a Local computer (which shows local provider-folder
 * skills instead of Personal's cloud store), or not yet resolved in the list.
 */
export function environmentShownBy(
  sidebarPick: EnvironmentPick,
  personalId: string | null,
  environments: EnvironmentListResponseV11["environments"] | undefined,
): SkillsPickEnvironment | null {
  if (sidebarPick.kind === "unresolved" || sidebarPick.kind === "local") {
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

/**
 * The person picks what Settings ▸ Skills shows within the active environment
 * (the environment itself, or one of its tasks or bots). Picking inside Skills
 * never switches the sidebar's active environment.
 */
export function chooseSkillsPick(pick: SkillsPick): void {
  useSkillsPickStore.getState().setPick(pick);
}

/**
 * Opens Settings ▸ Skills on `pick`, from anywhere (a bot's settings, a chat
 * card, the bell), switching the sidebar's active environment to match `pick`.
 */
export function openSkillsPage(pick: SkillsPick): void {
  useSkillsPickStore.getState().setPick(pick);
  useSettingsEnvironmentPickStore
    .getState()
    .setPick(environmentPickFor(pick.environment));
  navigateToSettingsSection("skills");
}

/**
 * Opens an environment's Skills page from anywhere with `opens` over it: the
 * skill as a click on its row opens it, a waiting change's review as the
 * bell's Review does, or the skill's History at the change a chat's card
 * stands for. The page opens it once its own list confirms it.
 */
export function openSkill(
  environment: SkillsPickEnvironment,
  skillId: string,
  opens: SkillOpened,
): void {
  openSkillsPage(environmentPick(environment));
  armSkillReviewOpenIntent({
    environmentId: environment.environmentId,
    skillId,
    opens,
  });
}

/**
 * Opens an environment's Skills page on its Activity tab, as the bell's
 * changed-without-approval line does. The tab's opening marks it read.
 */
export function openSkillActivity(environment: SkillsPickEnvironment): void {
  openSkillsPage(environmentPick(environment));
  armSkillPageOpenIntent({
    environmentId: environment.environmentId,
    opens: "activity",
  });
}

/**
 * Opens an environment's Skills page on its Skills tab with nothing open over
 * it, where Needs approval leads, as the bell's row for several skills waiting
 * there does.
 */
export function openSkillsNeedsApproval(
  environment: SkillsPickEnvironment,
): void {
  openSkillsPage(environmentPick(environment));
  armSkillPageOpenIntent({
    environmentId: environment.environmentId,
    opens: "needs approval",
  });
}
