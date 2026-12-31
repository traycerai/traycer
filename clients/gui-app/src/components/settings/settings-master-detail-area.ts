import { useEffect, useLayoutEffect } from "react";
import {
  PANEL_PANE_SELECTOR,
  shownAreaBody,
} from "@/components/settings/use-settings-anchor-reveal";
import type { SettingsSectionId } from "@/lib/settings-sections";
import {
  useSettingsSearchStore,
  type SettingsRevealRequest,
} from "@/stores/settings/settings-search-store";

/**
 * Marks the scroll box of one area of a master-detail page - the element
 * `useSettingsAreaStartsAtTop` rewinds. Spread onto the area's body.
 */
export const SETTINGS_AREA_BODY_PROPS = {
  "data-settings-area-body": "",
} as const;

/**
 * Keep selecting the target area while a landing waits for its row or
 * region to become visible. Manual picks end the landing first. Pass a
 * stable areaForLanding function as an effect dependency and return null
 * for targets outside the page's areas.
 */
export function useSettingsLandingArea<Area extends string>(
  section: SettingsSectionId,
  areaForLanding: (landing: SettingsRevealRequest) => Area | null,
  area: Area,
  landOnArea: (landing: SettingsRevealRequest, area: Area) => void,
): void {
  const pendingReveal = useSettingsSearchStore((state) => state.pendingReveal);
  useEffect(() => {
    if (pendingReveal === null || pendingReveal.section !== section) return;
    const target = areaForLanding(pendingReveal);
    if (target !== null && target !== area) landOnArea(pendingReveal, target);
  }, [pendingReveal, section, areaForLanding, area, landOnArea]);
}

/**
 * Hidden areas retain their scroll position. Reset both the area and the
 * surrounding pane because narrow layouts scroll the pane instead. Run
 * before a landing scrolls to its target.
 */
export function useSettingsAreaStartsAtTop(
  root: { current: HTMLDivElement | null },
  area: string,
): void {
  useLayoutEffect(() => {
    if (root.current === null) return;
    const pane = root.current.closest(PANEL_PANE_SELECTOR);
    for (const box of [shownAreaBody(root.current), pane]) {
      if (box !== null) box.scrollTop = 0;
    }
  }, [root, area]);
}
