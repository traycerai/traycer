import { useMemo } from "react";
import {
  useCommGraphComposition,
  type CommGraphComposition,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import type {
  CommGraphHeldEnd,
  CommGraphHeldFeed,
} from "@/lib/comm-graph/held-feed";
import { stretchChat, stretchEnd } from "@/lib/comm-graph/held-stretch";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";

const NO_EVENTS: ReadonlyArray<CommGraphEvent> = [];

export interface CommGraphTileFeed
  extends
    CommGraphHeldFeed,
    Pick<CommGraphComposition, "pairSource" | "readDetails"> {
  readonly selectionScope: object | null;
}

/** Publishes one complete picture for the graph and office. */
export function useCommGraphHeldFeed(
  epicId: string,
  hostIds: ReadonlyArray<string>,
  tabHostId: string | null,
): CommGraphTileFeed {
  const { graph, retry, readDetails, pairSource } = useCommGraphComposition(
    epicId,
    hostIds,
    tabHostId,
  );
  const {
    picture,
    state,
    isMissingArms,
    arrival,
    hosts,
    pendingEdges,
    selectionScope,
  } = graph;
  const stretch = picture?.person ?? null;
  const attachments = useMemo(() => {
    const rows = new Map(stretch?.rows.map((row) => [row.eventId, row]));
    return {
      endOf(
        event: CommGraphEvent,
        end: "sender" | "receiver",
      ): CommGraphHeldEnd {
        const row =
          event.eventId === undefined ? undefined : rows.get(event.eventId);
        return stretch === null || row === undefined
          ? {
              isInOtherTask: event.peerEpicId === null ? false : null,
              chat: null,
            }
          : stretchEnd(stretch, row, end);
      },
      chatOf(taskId: string, chatId: string) {
        return stretch === null ? null : stretchChat(stretch, taskId, chatId);
      },
    };
  }, [stretch]);

  const range = picture?.range;
  return useMemo(
    () => ({
      position: picture?.position ?? null,
      events: range?.rows ?? NO_EVENTS,
      older: range?.older.kind ?? pendingEdges?.older ?? "end",
      newer: range?.newer.kind ?? pendingEdges?.newer ?? "end",
      state,
      isMissingArms,
      opened: picture !== null,
      lastArrival: arrival?.event ?? null,
      hosts,
      retry,
      readDetails,
      pairSource,
      selectionScope,
      ...attachments,
    }),
    [
      attachments,
      hosts,
      isMissingArms,
      arrival,
      picture,
      pendingEdges,
      selectionScope,
      pairSource,
      range,
      readDetails,
      retry,
      state,
    ],
  );
}
