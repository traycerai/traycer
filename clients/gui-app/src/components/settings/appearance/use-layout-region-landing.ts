import { useEffect } from "react";
import { focusSortableRowGrab } from "@/components/layout-editor/inspector/first-row-focus";
import type { LayoutAreaId } from "@/components/layout-editor/inspector/layout-areas";
import { useLayoutUsage } from "@/components/layout-editor/inspector/use-layout-usage";
import { layoutRegionRowSelector } from "@/components/layout-editor/layout-search.definitions";
import { LAYOUT_REGIONS } from "@/components/layout-editor/regions/layout-regions";
import { useTabSurfaceActivity } from "@/components/layout/tab-surface-activity-hooks";
import {
  canLandIn,
  isVisible,
  landOnSettingsRow,
  PANEL_PANE_SELECTOR,
} from "@/components/settings/use-settings-anchor-reveal";
import {
  useSettingsSearchStore,
  type LayoutLandingTarget,
} from "@/stores/settings/settings-search-store";

// Under LayoutUsageProvider, keep the request in the store across navigation
// and the commits that select the area and open the region. Only then can
// the row exist. Wait without a timeout for visibility, modal handoff and,
// for provider rows, the host's list. Fall back to the region when the list
// is unavailable or lacks the provider. A newer request, manual area change
// or leaving the page ends the wait. Once ready, consume even a missing
// target so an unrelated keystroke cannot trigger a late scroll.
export function useLayoutRegionLanding(input: {
  /** Scopes the row to this page: the editor draws the same row ids. */
  readonly rootRef: { current: HTMLDivElement | null };
  /** The area on screen, or `null` while the page shows another tab. */
  readonly area: LayoutAreaId | null;
  readonly openRows: ReadonlyArray<string>;
  readonly setOpenRows: (
    update: (current: ReadonlyArray<string>) => ReadonlyArray<string>,
  ) => void;
}): void {
  const { rootRef, area, openRows, setOpenRows } = input;
  const pending = useSettingsSearchStore((state) => state.pendingReveal);
  const clearReveal = useSettingsSearchStore((state) => state.clearReveal);
  const handoffPending = useSettingsSearchStore(
    (state) => state.handoffPending,
  );
  const { providerList } = useLayoutUsage();
  const { visible } = useTabSurfaceActivity();

  useEffect(() => {
    const root = rootRef.current;
    if (root === null || pending === null || pending.place === null) return;
    const { place } = pending;
    const landable = canLandIn(root.closest(PANEL_PANE_SELECTOR) ?? root);
    if (area !== layoutAreaForPlace(place)) return;
    if (place.kind === "area") {
      if (landable) clearReveal(pending);
      return;
    }
    const { regionId } = place;
    const closed = !openRows.includes(regionId);
    if (closed) setOpenRows((current) => [...current, regionId]);
    if (closed || !landable) return;
    if (landOnPlace(root, place, providerList)) clearReveal(pending);
  }, [
    pending,
    area,
    openRows,
    setOpenRows,
    rootRef,
    providerList,
    visible,
    handoffPending,
    clearReveal,
  ]);
}

export function layoutAreaForPlace(place: LayoutLandingTarget): LayoutAreaId {
  if (place.kind === "area") return place.area ?? "presets";
  return LAYOUT_REGIONS[place.regionId].surface;
}

/**
 * Lands on the row `place` names, on a page already showing its area with the
 * region open. `false` when it could not be answered yet.
 */
function landOnPlace(
  root: Element,
  place: Exclude<LayoutLandingTarget, { readonly kind: "area" }>,
  providerList: "loading" | "read" | "unavailable",
): boolean {
  const region = root.querySelector(layoutRegionRowSelector(place.regionId));
  let row = region;
  if (place.kind === "region-row" && region !== null) {
    if (providerList === "loading") return false;
    // A list that cannot be read is still drawn as it last was, so its row
    // being there says nothing about the provider now.
    if (providerList === "read") {
      row = region.querySelector(`[data-sortable-id="${place.row}"]`) ?? region;
    }
  }
  if (!isVisible(row ?? root)) return false;
  if (row === null) return true;
  landOnSettingsRow(row);
  // Focus the row for keyboard use unless search needs to keep receiving
  // typing and arrow keys.
  const searching = document.activeElement?.closest(
    "[data-settings-search-box]",
  );
  if (!searching) focusSortableRowGrab(row);
  return true;
}
