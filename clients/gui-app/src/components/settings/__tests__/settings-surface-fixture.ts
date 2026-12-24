import type { SettingsSectionId } from "@/lib/settings-sections";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

/**
 * The Settings modal already up, as its host publishes it: moving to a section
 * calls `setSection`. Taken down with `setSystemTabModalApi(null)`.
 */
export function publishSettingsSurface(
  setSection: (section: SettingsSectionId) => void,
): void {
  setSystemTabModalApi({
    active: null,
    openSettings: () => undefined,
    openHistory: () => undefined,
    close: () => undefined,
    setSection,
    isOverlayActive: () => true,
  });
}

/** A closed panel, or a tab the app keeps mounted while another is in front. */
const OFF_SCREEN = '[hidden], [data-visible="false"]';

/**
 * The section Appearance & layout has on screen, by the label its panel wears,
 * or `null` while the page is not up. Read off the attributes rather than by
 * role: the page is large, and a role query works out the name of all of it.
 */
export function openAppearanceSection(): string | null {
  return (
    [...document.querySelectorAll('[role="tabpanel"][aria-label]')]
      .find((panel) => panel.closest(OFF_SCREEN) === null)
      ?.getAttribute("aria-label") ?? null
  );
}

/** jsdom has no `checkVisibility`, and without it no landing ends. Delete it after. */
export function letLandingsEnd(): void {
  Object.defineProperty(Element.prototype, "checkVisibility", {
    configurable: true,
    value: function checkVisibility(this: Element): boolean {
      return this.closest(OFF_SCREEN) === null;
    },
  });
}
