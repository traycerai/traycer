import { create } from "zustand";
import type { SurfaceGroupId } from "@/components/layout-editor/regions/region-grammar";
import type { RegionId } from "@/lib/layout/region-id";
import type { SettingsSectionId } from "@/lib/settings-sections";

/**
 * A place on Appearance & layout's Layout tab that no search anchor names: a
 * region's row, a list row inside a region's own section by its
 * `data-sortable-id` (a provider in Usage limits' Profiles list), or an area,
 * where `null` is Layout presets.
 */
export type LayoutLandingTarget =
  | { readonly kind: "region"; readonly regionId: RegionId }
  | {
      readonly kind: "region-row";
      readonly regionId: RegionId;
      readonly row: string;
    }
  | { readonly kind: "area"; readonly area: SurfaceGroupId | null };

/** Where the retired Layout page opened, and every plain way in to it lands. */
export const LAYOUT_PRESETS: LayoutLandingTarget = { kind: "area", area: null };

/**
 * One pending "scroll here and say so" request, handed from the search result
 * or link that was clicked to the panel that has not mounted yet.
 *
 * A result click does two things that cannot happen in the same frame: it
 * navigates to a section, and it asks for an element INSIDE that section's
 * panel. The panel is the thing that renders the element, and it renders after
 * the navigation — often several frames after, because most panels wait on a
 * host RPC. So the request has to outlive the click, and the clicker and the
 * revealer are far enough apart in the tree (the sidebar and whatever the
 * outlet holds) that passing it down as a prop would thread it through every
 * panel. A store is the seam.
 *
 * It holds ONE request, whatever kind it is. A second click before the first
 * resolves means the user changed their mind, and the newer request is the one
 * they are waiting on.
 */
export interface SettingsRevealRequest {
  readonly section: SettingsSectionId;
  /**
   * The `data-settings-anchor` token to scroll to and flash, or `null` for a
   * page result: scroll that section's pane back to its top and mark nothing.
   * A page result still needs a request — when the section is already on
   * screen, navigating to it moves nothing. Always `null` beside a `place`.
   */
  readonly anchor: string | null;
  /**
   * A target no anchor names, which the page itself lands on
   * (`useLayoutRegionLanding`), or `null` for an anchor or a page result.
   */
  readonly place: LayoutLandingTarget | null;
  /**
   * Distinguishes two consecutive requests for the SAME anchor, which is what
   * clicking one result twice produces. Without it the second click is a no-op
   * — the store's value is unchanged, so nothing re-runs and the user, who
   * clicked precisely because they wanted to be shown again, sees nothing.
   *
   * It is also an anchor request's age: the revealer gives up a fixed time
   * after THIS, not after whenever it happened to start looking, so a request
   * that outlives its panel cannot fire when a panel mounts again later.
   */
  readonly requestedAt: number;
}

interface SettingsSearchState {
  /**
   * The rail's search query. Held here rather than in the rail because the
   * modal frame around the rail has to know whether a search is running: its
   * Escape handler clears the search instead of closing the modal. The rail
   * clears it when it unmounts, so a query never greets the next visit.
   */
  readonly query: string;
  readonly setQuery: (query: string) => void;
  readonly pendingReveal: SettingsRevealRequest | null;
  /** Both answer the request they made, for `clearReveal`. */
  readonly requestReveal: (
    section: SettingsSectionId,
    anchor: string | null,
  ) => SettingsRevealRequest;
  readonly requestPlace: (
    section: SettingsSectionId,
    place: LayoutLandingTarget,
  ) => SettingsRevealRequest;
  /**
   * Called once a landing has scrolled, has given up, or was refused or
   * replaced by a pick. All are the same outcome for this store: the request
   * is spent, and it must not fire again on the next unrelated re-render of
   * the panel.
   *
   * It names the request it ends, and leaves any other in place: a surface
   * that closes, or a navigation that falls through, learns of it late, when
   * the slot can already hold what the person asked for next.
   */
  readonly clearReveal: (request: SettingsRevealRequest) => void;
  /**
   * The request is changing surfaces: the phone's Settings page is becoming
   * the modal on a widened window. That unmounts the page's watcher and the
   * modal mounts its own only afterwards — possibly well after a closing
   * watcher's deferred clear would have run — so the closing watcher must
   * leave the request alone. The next watcher to mount ends the handoff.
   */
  readonly handoffPending: boolean;
  readonly beginRevealHandoff: () => void;
  readonly endRevealHandoff: () => void;
}

export const useSettingsSearchStore = create<SettingsSearchState>((set) => {
  const request = (
    pendingReveal: SettingsRevealRequest,
  ): SettingsRevealRequest => {
    set({ pendingReveal });
    return pendingReveal;
  };
  return {
    query: "",
    setQuery: (query) => set({ query }),
    pendingReveal: null,
    requestReveal: (section, anchor) =>
      request({ section, anchor, place: null, requestedAt: Date.now() }),
    requestPlace: (section, place) =>
      request({ section, anchor: null, place, requestedAt: Date.now() }),
    clearReveal: (spent) =>
      set((state) =>
        state.pendingReveal === spent ? { pendingReveal: null } : state,
      ),
    handoffPending: false,
    beginRevealHandoff: () => set({ handoffPending: true }),
    endRevealHandoff: () => set({ handoffPending: false }),
  };
});
