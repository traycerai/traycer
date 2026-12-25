import { useLayoutEffect, useMemo, useRef } from "react";
import type { StoreApi } from "zustand/vanilla";
import {
  foldOutsideExchanges,
  unfoldedOutsideRows,
  type DrawnIssues,
  type FoldedOutsideRows,
} from "@/components/courier/courier-outside-folds";
import type { OutsideTurnEvents } from "@/components/courier/outside-events";
import { useChosenOutsideEvents } from "@/components/courier/outside-fold-open";
import type { ActivityGroupOpenState } from "@/stores/chats/activity-group-open-store-context";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";

/**
 * `rows` with the finished outside exchanges folded, for the bot's conversation
 * (`folds`). An issue on the screen as it would fold stays open, which only the
 * last committed draw and its layout can tell: both are read while rendering,
 * once for each change of the rows, and the draw is written on commit.
 */
export function useFoldedOutsideRows(input: {
  readonly folds: boolean;
  readonly rows: ReadonlyArray<TranscriptListRow>;
  readonly turnEvents: OutsideTurnEvents;
  readonly waitingEvents: ReadonlySet<string>;
  readonly openStore: StoreApi<ActivityGroupOpenState>;
  readonly isOnScreen: (rowKey: string) => boolean;
}): FoldedOutsideRows {
  const { folds, rows, turnEvents, waitingEvents, openStore, isOnScreen } =
    input;
  const opened = useChosenOutsideEvents(openStore, "openIds");
  const closed = useChosenOutsideEvents(openStore, "closedIds");
  const drawnRef = useRef<DrawnIssues | null>(null);
  const folded = useMemo(
    () =>
      folds
        ? foldOutsideExchanges({
            rows,
            turnEvents,
            waitingEvents,
            openEvents: new Set(opened),
            closedEvents: new Set(closed),
            before: drawnRef.current,
            isOnScreen,
          })
        : unfoldedOutsideRows(rows),
    [closed, folds, isOnScreen, opened, rows, turnEvents, waitingEvents],
  );
  useLayoutEffect(() => {
    drawnRef.current = folded.drawnIssues;
  }, [folded]);
  return folded;
}
