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

/**
 * Landing on a `place` of the layout form: a region's row (A.5 gap 1), a list
 * row inside a region, or an area. Under the tab's `LayoutUsageProvider`.
 *
 * The request OUTLIVES the call that made it, because the page mounts after
 * the navigation commits - so it is read from the store's one slot, and
 * clearing the slot is what ends it.
 *
 * **The request survives the renders that make the row exist** (5.9). Two
 * writes can be what puts the row on the page - picking its section, which the
 * page does (`useSettingsLandingArea`), and opening the row's own disclosure,
 * which this does - and both of them re-render, so the row does not exist until
 * React has committed them. The effect therefore RETURNS, leaving the request
 * in the slot; it runs again in the commit they produce, where the page is in
 * the state the row needs and the DOM is laid out.
 *
 * **Two things can hold it longer, and each re-runs the effect when it ends.**
 * The surface can have nothing land in it: hidden behind another tab
 * (`visible`), or handing over to the modal it becomes (`handoffPending`). And
 * a provider's row is drawn only once the watched host has listed its
 * providers (`providerList`). Neither has a deadline: a newer request, an area
 * picked by hand and leaving the page each end the wait. Where the list lacks
 * the provider, or cannot be read, the region's own row stands in, so the link
 * still lands somewhere.
 *
 * Once it could be answered the request is spent, whether or not a row was
 * there to answer with: a landing that fired later, on an unrelated keystroke,
 * would be a scroll nobody asked for.
 */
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

/** The area `place` is in, which the page picks. */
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
  // The scroll is for the eye; the focus is for the hands. A keyboard user
  // would otherwise land with focus wherever navigation had left it, looking
  // at a flash they could not act on. Not from the search box, which keeps its
  // focus for every result so typing and the arrows go on working in it.
  const searching = document.activeElement?.closest(
    "[data-settings-search-box]",
  );
  if (!searching) focusSortableRowGrab(row);
  return true;
}
