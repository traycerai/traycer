import {
  environmentPageSection,
  pickForConfiguration,
  type ConfigurationId,
  type EnvironmentPageAddress,
} from "@/lib/settings-environment-pages";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  armSkillReviewOpenIntent,
  type SkillReviewAsked,
} from "@/stores/tabs/settings-open-intent-store";

/**
 * Opens an Environment page by its address: picks the configuration in the
 * Environment dropdown, then moves Settings to the page's section.
 */
export function openEnvironmentPage(address: EnvironmentPageAddress): void {
  useSettingsEnvironmentPickStore
    .getState()
    .setPick(pickForConfiguration(address.configurationId));
  navigateToSettingsSection(environmentPageSection(address.pageId));
}

/**
 * Opens a configuration's Skills page with a waiting change's review over it,
 * as the bell's Review does: from anywhere, Settings already open included.
 * The page opens the review once its own list confirms it still waits.
 */
export function openSkillReview(
  configurationId: ConfigurationId,
  review: SkillReviewAsked,
): void {
  openEnvironmentPage({ configurationId, pageId: "skills" });
  armSkillReviewOpenIntent(review);
}

/**
 * Opens a configuration's Skills page with a skill open over it, as a click
 * on the skill's row does: from anywhere, as {@link openSkillReview} does.
 */
export function openSkill(
  configurationId: ConfigurationId,
  skill: { readonly environmentId: string; readonly skillId: string },
): void {
  openSkillReview(configurationId, { ...skill, version: null });
}
