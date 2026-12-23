import type { BrowserOpenedTab } from "@traycer/protocol/host/browser/contracts";
import type {
  BrowserSessionsState,
  PendingBrowserTabPresentation,
  PreparedBrowserTabOpen,
} from "../sessions/browser-sessions-coordinator";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { makePendingBrowserSessionTileRef } from "@/stores/epics/canvas/tile-schema/browser-tile";

/**
 * Opens a tab directly, asking for native placement on an accepted remote
 * window. A named session that no window can draw (a headless one, or an
 * agent's) takes the tab where it runs, as it does on any other device.
 */
export async function openBrowserTabFromSessions(
  sessions: BrowserSessionsState,
  sessionId: string | null,
  url: string,
): Promise<BrowserOpenedTab> {
  const acceptance = sessions.remoteDesktopAcceptance ?? null;
  if (acceptance?.accepted === true) {
    const outcome = await sessions.openTabOnWindow(
      sessionId,
      null,
      url,
      acceptance.desktopWindowId,
    );
    if (outcome.ok) return outcome;
    if (outcome.placement !== "session_not_native") {
      throw new Error(outcome.reason);
    }
  }
  return sessions.openTab(sessionId, url);
}

/** Observe the canvas, not component unmount: panes can move or be retained. */
export function preparePendingBrowserTile(
  sessions: BrowserSessionsState,
  url: string,
) {
  let unsubscribe: (() => void) | null = null;
  const stopObserving = () => {
    unsubscribe?.();
    unsubscribe = null;
  };
  const presentation: PendingBrowserTabPresentation = {
    rebind: (opened) => {
      stopObserving();
      return useEpicCanvasStore
        .getState()
        .rebindPendingBrowserTile(request.requestId, opened);
    },
    remove: () => {
      stopObserving();
      const state = useEpicCanvasStore.getState();
      for (const [viewTabId, canvas] of Object.entries(state.canvasByTabId)) {
        if (canvas === undefined) continue;
        for (const pane of collectPanes(canvas.root)) {
          for (const instanceId of pane.tabInstanceIds) {
            const ref = canvas.tilesByInstanceId[instanceId];
            if (
              ref?.type !== "browser-session" ||
              ref.pending?.requestId !== request.requestId
            )
              continue;
            state.closeCanvasTab(viewTabId, pane.id, instanceId);
          }
        }
      }
    },
  };
  const acceptance = sessions.remoteDesktopAcceptance ?? null;
  const request: PreparedBrowserTabOpen =
    acceptance?.accepted === true
      ? sessions.prepareOpenTabOnWindow(
          null,
          url,
          acceptance.desktopWindowId,
          presentation,
        )
      : sessions.prepareOpenTab(url, presentation);
  const node = makePendingBrowserSessionTileRef(request);
  const observe = () => {
    const check = () => {
      const state = useEpicCanvasStore.getState();
      const present = Object.values(state.canvasByTabId).some(
        (canvas) =>
          canvas !== undefined &&
          Object.values(canvas.tilesByInstanceId).some(
            (ref) =>
              ref?.type === "browser-session" &&
              ref.pending?.requestId === request.requestId,
          ),
      );
      if (!present) request.dismiss();
      return present;
    };
    unsubscribe = useEpicCanvasStore.subscribe(check);
    return check();
  };
  return { node, request, observe };
}
