import { useLayoutEffect, useMemo, useRef } from "react";
import type { StoreApi } from "zustand/vanilla";
import {
  foldOutsideExchanges,
  foldWorkerRequests,
  unfoldedOutsideRows,
  type DrawnIssues,
  type FoldedOutsideRows,
} from "@/components/courier/courier-outside-folds";
import type { OutsideTurnEvents } from "@/components/courier/outside-events";
import { useChosenOutsideEvents } from "@/components/courier/outside-fold-open";
import type { ActivityGroupOpenState } from "@/stores/chats/activity-group-open-store-context";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";

/**
 * What a chat folds: a bot's conversation each finished outside `exchanges`, a
 * worker's chat a webhook's finished `requests` alone, any other `nothing`.
 */
export type OutsideFolds = "exchanges" | "requests" | "nothing";

/**
 * `rows` with what the chat `folds` folded. An issue on the screen as it would
 * fold stays open, which only the last committed draw and its layout can tell:
 * both are read while rendering, once for each change of the rows, and the draw
 * is written on commit. A tab left by a reader who had scrolled up counts as
 * showing what it showed then.
 */
export function useFoldedOutsideRows(input: {
  readonly folds: OutsideFolds;
  readonly rows: ReadonlyArray<TranscriptListRow>;
  readonly turnEvents: OutsideTurnEvents;
  readonly waitingEvents: ReadonlySet<string>;
  readonly openStore: StoreApi<ActivityGroupOpenState>;
  readonly visible: boolean;
  readonly isOnScreen: (rowKey: string) => boolean;
  readonly followsEnd: () => boolean;
}): FoldedOutsideRows {
  const { folds, rows, turnEvents, waitingEvents, openStore } = input;
  const { visible, isOnScreen, followsEnd } = input;
  const opened = useChosenOutsideEvents(openStore, "openIds");
  const closed = useChosenOutsideEvents(openStore, "closedIds");
  const drawnRef = useRef<DrawnIssues | null>(null);
  // Read as the tab is left, before that commit can collapse its box.
  const leftOnScreen = useMemo((): ReadonlySet<string> | null => {
    if (visible) return null;
    const drawn = followsEnd() ? null : drawnRef.current;
    return new Set(
      [...(drawn?.rowKeys.values() ?? [])].flat().filter(isOnScreen),
    );
  }, [followsEnd, isOnScreen, visible]);
  const leftRef = useRef(leftOnScreen);
  const folded = useMemo(() => {
    if (folds === "nothing") return unfoldedOutsideRows(rows);
    const openEvents = new Set(opened);
    if (folds === "requests") {
      return foldWorkerRequests({ rows, turnEvents, openEvents });
    }
    return foldOutsideExchanges({
      rows,
      turnEvents,
      waitingEvents,
      openEvents,
      closedEvents: new Set(closed),
      before: drawnRef.current,
      // As the tab is shown again, its box may still be collapsed.
      isOnScreen: (rowKey) =>
        (leftOnScreen ?? leftRef.current)?.has(rowKey) ?? isOnScreen(rowKey),
      followsEnd: followsEnd(),
    });
  }, [
    closed,
    folds,
    followsEnd,
    isOnScreen,
    leftOnScreen,
    opened,
    rows,
    turnEvents,
    waitingEvents,
  ]);
  useLayoutEffect(() => {
    drawnRef.current = folded.drawnIssues;
    leftRef.current = leftOnScreen;
  }, [folded, leftOnScreen]);
  return folded;
}
