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
  armSkillActivityOpenIntent,
  armSkillReviewOpenIntent,
  type SkillReviewAsked,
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
 * Opens an environment's Skills page with a waiting change's review over it,
 * as the bell's Review does. The page opens the review once its own list
 * confirms it still waits.
 */
export function openSkillReview(
  environment: SkillsPickEnvironment,
  review: SkillReviewAsked,
): void {
  openSkillsPage(environmentPick(environment));
  armSkillReviewOpenIntent(review);
}

/**
 * Opens an environment's Skills page with a skill open over it, as a click on
 * the skill's row does: from anywhere, as {@link openSkillReview} does.
 */
export function openSkill(
  environment: SkillsPickEnvironment,
  skill: { readonly environmentId: string; readonly skillId: string },
): void {
  openSkillReview(environment, { ...skill, version: null });
}

/**
 * Opens an environment's Skills page on its Activity tab, as the bell's
 * changed-without-approval line does. The tab's opening marks it read.
 */
export function openSkillActivity(environment: SkillsPickEnvironment): void {
  openSkillsPage(environmentPick(environment));
  armSkillActivityOpenIntent({ environmentId: environment.environmentId });
}
