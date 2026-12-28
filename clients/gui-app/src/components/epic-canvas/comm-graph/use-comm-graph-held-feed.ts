import { useMemo, useState } from "react";
import {
  useCommGraphComposition,
  type CommGraphArmWindow,
  type CommGraphComposition,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import type { CommGraphPairSource } from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import {
  mergeHeldRanges,
  type HeldRange,
} from "@/lib/comm-graph/held-feed-merge";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldEnd,
  type CommGraphHeldFeed,
} from "@/lib/comm-graph/held-feed";
import {
  stretchChat,
  stretchEnd,
  withDeletedBelow,
  type HeldStretch,
} from "@/lib/comm-graph/held-stretch";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphCursorForEvent,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";

const NO_EVENTS: ReadonlyArray<CommGraphEvent> = [];

interface CombinedPicture {
  readonly position: CommGraphTimeCursor | null;
  readonly person: HeldStretch | null;
  readonly arms: ReadonlyArray<CommGraphArmWindow>;
  readonly feedScope: object | null;
  readonly asked: CommGraphTimeCursor | null;
  readonly range: HeldRange;
}

function pictureOf(input: Omit<CombinedPicture, "range">): CombinedPicture {
  const { person, arms } = input;
  const ranges = arms.map(({ range }) => range);
  if (person !== null) ranges.unshift(person);
  const range = mergeHeldRanges(ranges);
  let position = input.position;
  if (position === COMM_GRAPH_FIRST_POSITION) {
    const first = range.rows.at(0);
    position = first === undefined ? null : commGraphCursorForEvent(first);
  }
  return { ...input, position, range };
}

/** Withdrawals still apply while the next complete picture is being read. */
function keepPicture(
  previous: CombinedPicture | null,
  arms: ReadonlyArray<CommGraphArmWindow>,
  feedScope: object | null,
  deletedBelow: number,
): CombinedPicture | null {
  if (previous === null) return null;
  const keys = new Set(arms.map(({ key }) => key));
  const armsKept = previous.arms.filter(({ key }) => keys.has(key));
  const person =
    previous.feedScope !== feedScope || previous.person === null
      ? null
      : withDeletedBelow(previous.person, deletedBelow);
  if (armsKept.length === previous.arms.length && previous.person === person)
    return previous;
  if (person === null && armsKept.length === 0) return null;
  return pictureOf({ ...previous, person, arms: armsKept, feedScope });
}

export interface CommGraphTileFeed
  extends CommGraphHeldFeed, Pick<CommGraphComposition, "readDetails"> {
  readonly pairSource: CommGraphPairSource | null;
}

/** Publishes one complete picture for the graph and office. */
export function useCommGraphHeldFeed(
  epicId: string,
  hostIds: ReadonlyArray<string>,
  tabHostId: string | null,
): CommGraphTileFeed {
  const {
    window,
    arms,
    feedScope,
    deletedBelow,
    pendingEdges,
    lastArrival,
    hosts,
    state,
    onlyArms,
    isMissingArms,
    asked,
    retry,
    readDetails,
    readPairPage,
    pairScope,
  } = useCommGraphComposition(epicId, hostIds, tabHostId);

  const [last, setLast] = useState<CombinedPicture | null>(null);
  const person = window?.stretch ?? null;
  const ready = state === "ready" && (onlyArms || window?.asked === asked);
  const next = useMemo(() => {
    if (!ready) return null;
    if (
      last?.asked === asked &&
      last.feedScope === feedScope &&
      last.person === person &&
      last.arms.length === arms.length &&
      last.arms.every(
        (arm, index) =>
          arm.key === arms[index].key && arm.source === arms[index].source,
      )
    )
      return last;
    return pictureOf({ position: asked, person, arms, feedScope, asked });
  }, [arms, asked, feedScope, last, person, ready]);
  const picture = next ?? keepPicture(last, arms, feedScope, deletedBelow);
  if (picture !== last) setLast(picture);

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
  const pairSource = useMemo(
    () =>
      range === undefined || pairScope === null
        ? null
        : { scope: pairScope, read: readPairPage, own: range },
    [pairScope, range, readPairPage],
  );

  return useMemo(
    () => ({
      position: picture?.position ?? null,
      events: range?.rows ?? NO_EVENTS,
      older: range?.older.kind ?? pendingEdges?.older ?? "end",
      newer: range?.newer.kind ?? pendingEdges?.newer ?? "end",
      state,
      isMissingArms,
      opened: picture !== null,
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
      picture,
      pendingEdges,
      pairSource,
      range,
      readDetails,
      retry,
      state,
    ],
  );
}
