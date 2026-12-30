import { useMemo } from "react";
import {
  useCommGraphComposition,
  type CommGraphComposition,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import type {
  CommGraphHeldEnd,
  CommGraphHeldFeed,
  StretchChat,
} from "@/lib/comm-graph/held-feed";
import {
  stretchChat,
  stretchEnd,
  stretchIndexAt,
  type HeldStretch,
} from "@/lib/comm-graph/held-stretch";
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
    hasReadFailure,
    replayDisconnected,
    arrival,
    hosts,
    pendingEdges,
    selectionScope,
  } = graph;
  const attachments = useMemo(() => {
    const stretches = new Map<string | null, HeldStretch>();
    if (picture?.person) stretches.set(null, picture.person);
    for (const { environmentId, stretch } of picture?.arms ?? []) {
      stretches.set(environmentId, stretch);
    }
    return {
      endOf(
        event: CommGraphEvent,
        end: "sender" | "receiver",
      ): CommGraphHeldEnd {
        const feed = event.environmentId ?? null;
        const stretch = stretches.get(feed);
        const row =
          stretch === undefined || event.eventId === undefined
            ? undefined
            : stretch.rows[
                stretchIndexAt(stretch, {
                  capturedAt: event.timestamp,
                  eventId: event.eventId,
                })
              ];
        return stretch === undefined ||
          row === undefined ||
          row.eventId !== event.eventId
          ? {
              isInOtherTask: event.peerEpicId === null ? false : null,
              chat: null,
            }
          : stretchEnd(stretch, row, end);
      },
      chatOf(taskId: string, chatId: string) {
        let unknown: StretchChat | null = null;
        for (const stretch of stretches.values()) {
          const chat = stretchChat(stretch, taskId, chatId);
          if (chat?.result === "card") return chat;
          if (unknown === null) unknown = chat;
        }
        return unknown;
      },
    };
  }, [picture]);

  const range = picture?.range;
  return useMemo(
    () => ({
      position: picture?.position ?? null,
      events: range?.rows ?? NO_EVENTS,
      older: pendingEdges?.older ?? range?.older.kind ?? "end",
      newer: pendingEdges?.newer ?? range?.newer.kind ?? "end",
      state,
      isMissingArms,
      hasReadFailure,
      replayDisconnected,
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
      hasReadFailure,
      replayDisconnected,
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
