import { buildDraftInitialRoute } from "../ipc/ipc-parsers";
import type { PerWindowSnapshot } from "../../ipc-contracts/window-types";
import type { PerWindowState } from "../windows/per-window-state";
import { isLandingDraftOpenHere } from "../windows/landing-layout";

/**
 * The route a restored window opens on, from the snapshot its renderer is
 * given. A saved draft route can be shown while its row is held.
 */
export function initialRouteForRestoredWindow(
  windows: Pick<PerWindowState, "landingProjection">,
  windowId: string,
): string {
  return initialRouteForWindowSnapshot(windows.landingProjection(windowId));
}

export function initialRouteForWindowSnapshot(
  snapshot: PerWindowSnapshot,
): string {
  if (snapshot.landingRoutePending === true) return "/";
  if (snapshot.pendingLandingDraftId !== undefined)
    return buildDraftInitialRoute(snapshot.pendingLandingDraftId);
  const activeTab =
    snapshot.activeTabId === null
      ? null
      : (snapshot.epicTabs.find((tab) => tab.id === snapshot.activeTabId) ??
        null);
  const activeDraft =
    snapshot.activeLandingDraftId === null
      ? null
      : (snapshot.landingDrafts.find(
          (draft) => draft.id === snapshot.activeLandingDraftId,
        ) ?? null);

  // Non-draft surface activation clears the active draft. A valid active draft
  // therefore denotes the visible restore surface, while activeTabId tracks the
  // last active epic tab inside the canvas.
  if (activeDraft !== null && isLandingDraftOpenHere(activeDraft)) {
    return buildDraftInitialRoute(activeDraft.id);
  }

  if (activeTab !== null) {
    return `/epics/${encodeURIComponent(activeTab.epicId)}/${encodeURIComponent(
      activeTab.id,
    )}`;
  }

  return "/";
}
