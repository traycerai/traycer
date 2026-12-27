import { useMemo } from "react";
import type { StoreApi } from "zustand/vanilla";
import {
  foldOutsideActivity,
  type FoldedOutsideRows,
} from "./courier-outside-folds";
import type { OutsideTurnEvents } from "./outside-events";
import { useOpenActivity } from "./outside-fold-open";
import type { ActivityGroupOpenState } from "@/stores/chats/activity-group-open-store-context";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

export function useFoldedOutsideRows(input: {
  readonly enabled: boolean;
  readonly rows: readonly TranscriptListRow[];
  readonly turnEvents: OutsideTurnEvents;
  readonly skeleton: TranscriptWindow["skeleton"] | undefined;
  readonly openStore: StoreApi<ActivityGroupOpenState>;
}): FoldedOutsideRows {
  const { enabled, rows, turnEvents, skeleton, openStore } = input;
  const opened = useOpenActivity(openStore);
  return useMemo(
    () =>
      enabled
        ? foldOutsideActivity({
            rows,
            turnEvents,
            skeleton: skeleton ?? [],
            opened: new Set(opened),
          })
        : {
            rows,
            pieces: new Map(),
            closedOver: new Map(),
            targets: new Map(),
            lines: new Map(),
          },
    [enabled, rows, turnEvents, skeleton, opened],
  );
}
