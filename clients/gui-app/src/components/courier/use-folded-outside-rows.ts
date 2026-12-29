import { useMemo } from "react";
import type { StoreApi } from "zustand/vanilla";
import {
  createActivityProjection,
  type FoldedOutsideRows,
} from "./courier-outside-folds";
import type { OutsideTurnEvents } from "./outside-events";
import { useOpenActivity } from "./outside-fold-open";
import type { ActivityGroupOpenState } from "@/stores/chats/activity-group-open-store-context";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

export function useFoldedOutsideRows(input: {
  readonly view: "focused" | "worker" | undefined;
  readonly rows: readonly TranscriptListRow[];
  readonly turnEvents: OutsideTurnEvents;
  readonly activityReplies?: TranscriptWindow["activityReplies"];
  readonly skeleton: TranscriptWindow["skeleton"] | undefined;
  readonly carried?: TranscriptWindow["skeleton"];
  readonly awaitingIndex?: boolean;
  readonly openStore: StoreApi<ActivityGroupOpenState>;
}): FoldedOutsideRows {
  const {
    view,
    rows,
    turnEvents,
    activityReplies,
    skeleton,
    openStore,
    carried,
    awaitingIndex,
  } = input;
  const project = useMemo(() => createActivityProjection(), []);
  const opened = useOpenActivity(openStore);
  return useMemo(
    () =>
      view
        ? project({
            focused: view === "focused",
            rows,
            turnEvents,
            activityReplies,
            skeleton: skeleton ?? [],
            carried,
            awaitingIndex,
            opened: new Set(opened),
          })
        : {
            rows,
            pieces: new Map(),
            closedOver: new Map(),
            targets: new Map(),
            lines: new Map(),
          },
    [
      view,
      rows,
      turnEvents,
      activityReplies,
      skeleton,
      opened,
      project,
      carried,
      awaitingIndex,
    ],
  );
}
