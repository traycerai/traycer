import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { callSessions } from "./bridge";
import type { SessionsFacts } from "./protocol";

const unavailable = () =>
  Promise.reject(new Error("This page does not open or move tabs."));

const calls: Pick<
  BrowserSessionsState,
  "setViewport" | "reportViewport" | "retryCrashedTab"
> = {
  setViewport: (...args) => callSessions({ method: "setViewport", args }),
  reportViewport: (...args) => {
    void callSessions({ method: "reportViewport", args }).catch(
      () => undefined,
    );
  },
  retryCrashedTab: (...args) =>
    callSessions({ method: "retryCrashedTab", args }),
};

let last: {
  readonly facts: SessionsFacts;
  readonly state: BrowserSessionsState;
} | null = null;

/** The app's sessions inventory as the tile reads it, for this tab alone. */
export function sessionsState(
  facts: SessionsFacts | null,
): BrowserSessionsState | null {
  if (facts === null) return null;
  if (last?.facts === facts) return last.state;
  const { session, viewport, canReopenHere, ...plain } = facts;
  const state: BrowserSessionsState = {
    ...plain,
    ...calls,
    items: session === null ? [] : [session],
    viewports: viewport === null ? {} : { [viewport.tabId]: viewport },
    canMaterializeElectron: false,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    // The app itself reopens the tab; the tile only asks whether it can.
    reopenTabHere: canReopenHere ? unavailable : null,
    retry: () => undefined,
    openTab: unavailable,
    openTabOnWindow: unavailable,
    prepareOpenTab: () => {
      throw new Error("This page does not open tabs.");
    },
    prepareOpenTabOnWindow: () => {
      throw new Error("This page does not open tabs.");
    },
    closeTab: unavailable,
    attachTab: unavailable,
    moveTab: unavailable,
  };
  last = { facts, state };
  return state;
}
