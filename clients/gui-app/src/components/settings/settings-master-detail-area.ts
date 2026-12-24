import { useEffect, useLayoutEffect } from "react";
import { PANEL_PANE_SELECTOR } from "@/components/settings/use-settings-anchor-reveal";
import type { SettingsSectionId } from "@/lib/settings-sections";
import {
  useSettingsSearchStore,
  type SettingsRevealRequest,
} from "@/stores/settings/settings-search-store";

/**
 * The behaviour a master-detail settings page (`settings-master-detail.tsx`)
 * needs once it draws one AREA at a time: a landing has to pick its area
 * before its target can be seen, and a newly picked area starts at its top.
 */

/**
 * Marks the scroll box of one area of a master-detail page - the element
 * `useSettingsAreaStartsAtTop` rewinds. Spread onto the area's body.
 */
export const SETTINGS_AREA_BODY_PROPS = {
  "data-settings-area-body": "",
} as const;

/**
 * A landing on a master-detail page, taken to its area.
 *
 * Whoever lands it (`useSettingsAnchorReveal` for a row or the page,
 * `useLayoutRegionLanding` for a place) waits until it can be seen, and only
 * the picked area is visible, so this picks it, and picks it again if the page
 * is put back to another one while the landing still waits. A pick by hand ends
 * the landing first. `areaForLanding` answers `null` for a landing that is on
 * no area, or not this page's; it is an effect dependency, so pass a
 * module-level function.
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
 * A newly picked area starts at its top, as a newly picked provider does.
 *
 * Each area keeps its own scroll box while hidden, so without this one left
 * scrolled far down would come back there. From `md` up that box scrolls;
 * below `md` the settings pane around the page does, so both are rewound. A
 * layout effect, so it runs before a landing scrolls either to a row.
 */
export function useSettingsAreaStartsAtTop(
  root: { current: HTMLDivElement | null },
  area: string,
): void {
  useLayoutEffect(() => {
    if (root.current === null) return;
    const bodies = root.current.querySelectorAll("[data-settings-area-body]");
    // An area can sit inside a panel that is itself hidden, so its own panel
    // being open does not make it the one on screen.
    const shown = [...bodies].find((body) => body.closest("[hidden]") === null);
    const pane = root.current.closest(PANEL_PANE_SELECTOR);
    for (const box of [shown, pane]) {
      if (box !== undefined && box !== null) box.scrollTop = 0;
    }
  }, [root, area]);
}
