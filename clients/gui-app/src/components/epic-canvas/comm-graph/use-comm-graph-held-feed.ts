import { useMemo } from "react";
import {
  useCommGraphComposition,
  type CommGraphComposition,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldEnd,
  type CommGraphHeldFeed,
  type CommGraphHeldState,
} from "@/lib/comm-graph/held-feed";
import { commGraphCursorForEvent } from "@/lib/comm-graph/comm-graph-timeline";
import { useCommGraphCursor } from "@/stores/epics/comm-graph-timeline-store";

/** The task's messages, held whole, at the position asked for. */
export function useCommGraphHeldFeed(
  epicId: string,
  hostIds: ReadonlyArray<string>,
  tabHostId: string | null,
): CommGraphHeldFeed {
  const { history, isComplete, isMissingArms, isWhole, snapshot } =
    useCommGraphComposition(epicId, hostIds, tabHostId);
  const asked = useCommGraphCursor(epicId);
  const opened = snapshot.initialHistoryCaughtUp || isWhole;
  const first = snapshot.events.at(0);
  const position = useMemo(
    () =>
      asked === COMM_GRAPH_FIRST_POSITION && first !== undefined
        ? commGraphCursorForEvent(first)
        : asked,
    [asked, first],
  );
  return useMemo(
    () => ({
      position,
      events: snapshot.events,
      older: "end",
      newer: "end",
      wholeSnapshot: { isComplete, isWhole },
      state: heldState({ history, isMissingArms, isWhole }),
      opened,
      lastArrival: snapshot.lastArrival,
      hosts: snapshot.hosts,
      retry,
      endOf,
      chatOf,
    }),
    [history, isComplete, isMissingArms, isWhole, opened, position, snapshot],
  );
}

/** Once read to its end the history is held, whatever a new connection reads. */
function heldState({
  history,
  isMissingArms,
  isWhole,
}: Pick<
  CommGraphComposition,
  "history" | "isMissingArms" | "isWhole"
>): CommGraphHeldState {
  if (isWhole) return isMissingArms ? "unavailable" : "ready";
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
