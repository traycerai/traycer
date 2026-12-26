import { useMemo } from "react";
import {
  useCommGraphComposition,
  type CommGraphHistoryState,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type {
  CommGraphHeldEnd,
  CommGraphHeldFeed,
  CommGraphHeldState,
} from "@/lib/comm-graph/held-feed";
import { useCommGraphCursor } from "@/stores/epics/comm-graph-timeline-store";

/** The task's messages, held whole, at the position asked for. */
export function useCommGraphHeldFeed(
  epicId: string,
  hostIds: ReadonlyArray<string>,
  tabHostId: string | null,
): CommGraphHeldFeed {
  const { history, snapshot } = useCommGraphComposition(
    epicId,
    hostIds,
    tabHostId,
  );
  const position = useCommGraphCursor(epicId);
  return useMemo(
    () => ({
      position,
      events: snapshot.events,
      older: "end",
      newer: "end",
      state: heldState(snapshot.initialHistoryCaughtUp, history),
      opened: snapshot.initialHistoryCaughtUp,
      lastArrival: snapshot.lastArrival,
      hosts: snapshot.hosts,
      retry,
      endOf,
      chatOf,
    }),
    [history, position, snapshot],
  );
}

function heldState(
  opened: boolean,
  history: CommGraphHistoryState,
): CommGraphHeldState {
  if (opened) return "ready";
  return history === "unavailable" ? "unavailable" : "loading";
}

/** The feed asks again by itself. */
function retry(): void {}

/** The feed does not say which end is in another task, and brings no cards. */
function endOf(event: CommGraphEvent): CommGraphHeldEnd {
  return {
    isInOtherTask: event.peerEpicId === null ? false : null,
    chat: null,
  };
}

function chatOf(): null {
  return null;
}
