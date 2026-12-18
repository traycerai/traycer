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
 * The person picks what Settings ▸ Skills shows: the page remembers it, and
 * the sidebar's Environment picker moves to its environment, so the sections
 * under it are that environment's.
 */
export function chooseSkillsPick(pick: SkillsPick): void {
  useSkillsPickStore.getState().setPick(pick);
  useSettingsEnvironmentPickStore
    .getState()
    .setPick(environmentPickFor(pick.environment));
}

/** Opens Settings ▸ Skills on `pick`, from anywhere: a bot's settings, the bell. */
export function openSkillsPage(pick: SkillsPick): void {
  chooseSkillsPick(pick);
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
