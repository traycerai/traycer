/**
 * The browser coordinator receives host pushes outside React, so it opens
 * tiles with the active consumer's router commit. Gate agent tabs and PiP
 * here and leave placement to the resolver.
 */
import type { BrowserTabOpenedSource } from "@traycer/protocol/host/browser/contracts";
import { isMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { openTileWithNavigation } from "@/lib/canvas/tile-open/open-tile";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { makeBrowserSessionTileRef } from "@/stores/epics/canvas/tile-schema/browser-tile";
import {
  isBrowserSessionTileRef,
  type EpicCanvasState,
} from "@/stores/epics/canvas/types";
import {
  tilePlacementForCategory,
  useSettingsStore,
  type AgentTabSurfacing,
  type BrowserTilePlacement,
} from "@/stores/settings/settings-store";
import { getPipSnapshot } from "../pip/pip-store";

export type HostTabSuppressReason =
  | "mode-off"
  | "manual-pip-active"
  | "pip-epic-hidden";

/**
 * Turning surfacing off hides agent opens but preserves page popups.
 * The host still creates the tab. Gate PiP by effective placement to
 * protect manual floats and avoid invisible ones. Layout changes can
 * still land in hidden epics.
 */
export function hostOpenedTabSuppressReason(input: {
  readonly source: BrowserTabOpenedSource;
  readonly surfacing: AgentTabSurfacing;
  readonly browserPlacement: BrowserTilePlacement;
  readonly epicVisible: boolean;
  readonly manualPipActive: boolean;
}): HostTabSuppressReason | null {
  if (input.source === "agent" && input.surfacing === "off") return "mode-off";
  if (input.browserPlacement !== "pip") return null;
  if (input.manualPipActive) return "manual-pip-active";
  if (!input.epicVisible) return "pip-epic-hidden";
  return null;
}

/**
 * Grouping and single-tile viewports turn configured PiP into a tab.
 * Applying float suppression to those tabs would lose them.
 */
function effectiveBrowserPlacement(input: {
  readonly configured: BrowserTilePlacement;
  readonly grouped: boolean;
}): BrowserTilePlacement {
  if (input.configured !== "pip") return input.configured;
  if (input.grouped) return "tab";
  return isMobileViewport() ? "tab" : "pip";
}

/**
 * Per-window registry of which epic surfaces are currently visible. Epic
 * surfaces stay mounted (retained) while their route is inactive, so mount
 * state alone cannot answer visibility; `EpicSurface` reports its
 * `activity.visible` here instead. The view id is part of the key because
 * duplicated header views of one Epic have independent visibility lifetimes.
 */
const visibleEpicSurfaces = new Map<string, Set<string>>();

/**
 * Notify only when visibility changes for the epic. Hiding one of two
 * visible views must leave the parking debounce alone.
 */
const epicSurfaceVisibilityListeners = new Set<(epicId: string) => void>();

export function subscribeEpicSurfaceVisibility(
  listener: (epicId: string) => void,
): () => void {
  epicSurfaceVisibilityListeners.add(listener);
  return () => {
    epicSurfaceVisibilityListeners.delete(listener);
  };
}

/**
 * Track foreground panes within this renderer even when minimized.
 * PiP suppression counts as handled without retry, so hiding a pane on
 * minimize would discard floats that should appear on restore.
 * Parking and cross-window reporting check document visibility separately
 * to start the hidden timer and stop claiming epics in hidden windows.
 */
export function setEpicSurfaceVisibility(
  epicId: string,
  viewTabId: string,
  visible: boolean,
): void {
  const wasVisible = isEpicSurfaceVisible(epicId);
  const visibleViews = visibleEpicSurfaces.get(epicId);
  if (visible) {
    if (visibleViews === undefined) {
      const created = new Set<string>([viewTabId]);
      visibleEpicSurfaces.set(epicId, created);
    } else {
      visibleViews.add(viewTabId);
    }
  } else if (visibleViews !== undefined) {
    visibleViews.delete(viewTabId);
    if (visibleViews.size === 0) visibleEpicSurfaces.delete(epicId);
  }
  if (isEpicSurfaceVisible(epicId) === wasVisible) return;
  for (const listener of Array.from(epicSurfaceVisibilityListeners)) {
    listener(epicId);
  }
}

export function isEpicSurfaceVisible(epicId: string): boolean {
  return (visibleEpicSurfaces.get(epicId)?.size ?? 0) > 0;
}

/**
 * Main needs the whole set per window for cross-window reports.
 * The map already drops empty buckets.
 */
export function visibleEpicIds(): readonly string[] {
  return Array.from(visibleEpicSurfaces.keys());
}

/** A manual (user-initiated) conversion must never be stomped by the agent. */
export function isManualPipActive(epicId: string): boolean {
  const snapshot = getPipSnapshot(epicId);
  return (
    snapshot.target?.origin === "manual" ||
    snapshot.pendingTarget?.origin === "manual"
  );
}

/**
 * The pane already hosting a canvas tile of `sessionId`. The resolver's own
 * affinity groups by CATEGORY, which would drop a popup into whichever browser
 * pane was last active; a tab of this session belongs beside its siblings, so
 * the lookup stays here and travels as an explicit placement.
 */
function findPaneIdHostingSessionTile(
  canvas: EpicCanvasState,
  sessionId: string,
): string | null {
  for (const pane of collectPanes(canvas.root)) {
    for (const instanceId of pane.tabInstanceIds) {
      const tile = canvas.tilesByInstanceId[instanceId];
      if (tile === undefined || !isBrowserSessionTileRef(tile)) continue;
      if (tile.sessionId === sessionId) return pane.id;
    }
  }
  return null;
}

function trackAgentTabSurfaced(
  browserPlacement: BrowserTilePlacement,
  reason: HostTabSuppressReason | null,
): void {
  const placedAs = browserPlacement === "pip" ? "float" : "tile";
  Analytics.getInstance().track(AnalyticsEvent.AgentTabSurfaced, {
    disposition: reason !== null ? "suppress" : placedAs,
    disposition_reason: reason,
  });
}

export interface HostOpenedTabSurfacing {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly hostId: string;
  readonly sessionId: string;
  readonly tabId: string;
  readonly source: BrowserTabOpenedSource;
  readonly navigateNested: NavigateNestedFocus;
}

/**
 * Returns false only when the selected view no longer exists for this Epic.
 * Suppression is a handled outcome, so the coordinator does not retry another
 * presenter and accidentally duplicate an intentional no-op.
 */
export function surfaceHostOpenedTab(input: HostOpenedTabSurfacing): boolean {
  const settings = useSettingsStore.getState();
  const store = useEpicCanvasStore.getState();
  const viewTab = store.tabsById[input.viewTabId];
  // The presenter was selected from a retained React consumer, but closing a
  // header tab and releasing that consumer are separate commits. Revalidate
  // its exact identity at command time so a frame in that gap cannot mutate a
  // preserved, closed canvas or a recycled id from another Epic.
  if (
    viewTab?.epicId !== input.epicId ||
    !store.openTabOrder.includes(input.viewTabId)
  ) {
    return false;
  }
  const canvas = store.canvasByTabId[input.viewTabId];
  const groupedPaneId =
    canvas === undefined
      ? null
      : findPaneIdHostingSessionTile(canvas, input.sessionId);

  const browserPlacement = effectiveBrowserPlacement({
    configured: tilePlacementForCategory(settings.tilePlacement, "browser"),
    grouped: groupedPaneId !== null,
  });
  const reason = hostOpenedTabSuppressReason({
    source: input.source,
    surfacing: settings.agentTabSurfacing,
    browserPlacement,
    epicVisible: isEpicSurfaceVisible(input.epicId),
    manualPipActive: isManualPipActive(input.epicId),
  });
  if (input.source === "agent") trackAgentTabSurfaced(browserPlacement, reason);
  if (reason !== null) return true;

  // Agent and page pushes have automatic provenance. Treating them as
  // clicks at the nested focus boundary can retire the user's artifact.
  openTileWithNavigation(
    {
      node: makeBrowserSessionTileRef({
        hostId: input.hostId,
        sessionId: input.sessionId,
        tabId: input.tabId,
      }),
      // The coordinator selected the presenting retained surface. Never
      // re-resolve this through the legacy active/MRU compatibility fields:
      // two top-level views of one Epic have independent canvases.
      target: { tabId: input.viewTabId },
      // Use explicit disposition because host pushes carry none. Headless
      // cannot detect it and Electron sends it via browserViewOpenTileRequest.
      gesture: "explicit",
      modifiers: null,
      placement:
        groupedPaneId === null
          ? null
          : { kind: "tab", paneId: groupedPaneId, index: null },
      dedupe: true,
      // AnalyticsSource lacks host pushes. This placeholder is inert while
      // trackOpenedCanvasTile skips browser sessions.
      source: "direct_ui",
    },
    input.navigateNested,
    {
      createTab: false,
      pipOrigin: "agent",
      provenance: "automatic",
      mobileTarget: null,
    },
  );
  return true;
}
