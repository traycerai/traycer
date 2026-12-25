import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { StoreApi } from "zustand/vanilla";
import type { ActivityGroupOpenState } from "@/stores/chats/activity-group-open-store-context";

const OPEN_ID_PREFIX = "outside-exchange:";

/** The id the reader's choice to open the fold over an outside message is kept under. */
export function outsideFoldOpenId(eventId: string): string {
  return `${OPEN_ID_PREFIX}${eventId}`;
}

/** The outside messages whose folds the reader opened, or closed, by id. */
export function useChosenOutsideEvents(
  store: StoreApi<ActivityGroupOpenState>,
  choice: "openIds" | "closedIds",
): ReadonlyArray<string> {
  return useStore(
    store,
    useShallow((state) =>
      [...state[choice]]
        .filter((id) => id.startsWith(OPEN_ID_PREFIX))
        .map((id) => id.slice(OPEN_ID_PREFIX.length)),
    ),
  );
}
