import { useMemo } from "react";
import {
  useCommGraphComposition,
  type CommGraphComposition,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import type { CommGraphPairSource } from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  mergeHeldRanges,
  type HeldRange,
} from "@/lib/comm-graph/held-feed-merge";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldEnd,
  type CommGraphHeldFeed,
} from "@/lib/comm-graph/held-feed";
import { stretchChat, stretchEnd } from "@/lib/comm-graph/held-stretch";
import { commGraphCursorForEvent } from "@/lib/comm-graph/comm-graph-timeline";

const NO_EVENTS: ReadonlyArray<CommGraphEvent> = [];
const EMPTY_RANGE: Pick<CommGraphHeldFeed, "events" | "older" | "newer"> = {
  events: NO_EVENTS,
  older: "end",
  newer: "end",
};

export interface CommGraphTileFeed
  extends CommGraphHeldFeed, Pick<CommGraphComposition, "readDetails"> {
  readonly pairSource: CommGraphPairSource | null;
}

/** The graph and office share one bounded person window and the team arms. */
export function useCommGraphHeldFeed(
  epicId: string,
  hostIds: ReadonlyArray<string>,
  tabHostId: string | null,
): CommGraphTileFeed {
  const {
    window,
    arms,
    lastArrival,
    hosts,
    state,
    onlyArms,
    isMissingArms,
    asked,
    retry,
    readDetails,
    readPairPage,
    readScope,
  } = useCommGraphComposition(epicId, hostIds, tabHostId);
  const stretch = window?.stretch;
  const range = useMemo(() => {
    if (stretch === undefined && !onlyArms) return EMPTY_RANGE;
    const ranges: HeldRange[] = stretch === undefined ? [] : [stretch];
    if (arms.length > 0)
      ranges.push({
        rows: arms,
        older: { kind: "end" },
        newer: { kind: "end" },
      });
    return mergeHeldRanges(ranges);
  }, [arms, onlyArms, stretch]);

  const shown = window === null && onlyArms ? asked : (window?.asked ?? null);
  const first =
    shown === COMM_GRAPH_FIRST_POSITION ? range.events.at(0) : undefined;
  const position = useMemo(() => {
    if (shown !== COMM_GRAPH_FIRST_POSITION) return shown;
    return first === undefined ? null : commGraphCursorForEvent(first);
  }, [first, shown]);
  const attachments = useMemo(() => {
    const rows = new Map(stretch?.rows.map((row) => [row.eventId, row]));
    return {
      endOf(
        event: CommGraphEvent,
        end: "sender" | "receiver",
      ): CommGraphHeldEnd {
        const row =
          event.eventId === undefined ? undefined : rows.get(event.eventId);
        return stretch === undefined || row === undefined
          ? {
              isInOtherTask: event.peerEpicId === null ? false : null,
              chat: null,
            }
          : stretchEnd(stretch, row, end);
      },
      chatOf(taskId: string, chatId: string) {
        return stretch === undefined
          ? null
          : stretchChat(stretch, taskId, chatId);
      },
    };
  }, [stretch]);

  const pairSource = useMemo(
    () =>
      stretch === undefined || readScope === null
        ? null
        : { scope: readScope, read: readPairPage, own: stretch, team: arms },
    [arms, readPairPage, readScope, stretch],
  );

  return useMemo(
    () => ({
      position,
      ...range,
      state,
      isMissingArms,
      opened: window !== null || onlyArms,
      lastArrival,
      hosts,
      retry,
      readDetails,
      pairSource,
      ...attachments,
    }),
    [
      attachments,
      hosts,
      isMissingArms,
      lastArrival,
      onlyArms,
      pairSource,
      position,
      range,
      readDetails,
      retry,
      state,
      window,
    ],
  );
}
