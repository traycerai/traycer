import { use, useState } from "react";
import { useStore } from "zustand";
import { ActivityGroupOpenStoreContext } from "@/stores/chats/activity-group-open-store-context";
import { createActivityGroupOpenStore } from "@/stores/chats/activity-group-open-store-core";

/**
 * Whether the reader opened the thing `key` names in a conversation, and how
 * to open or close it. Kept in the chat tab's open-choices store, as an
 * activity group's is, so it survives the list unmounting the row while it
 * scrolls out of view, and is drawn open again at the row's first render,
 * before the list measures it. Outside a conversation it is the component's
 * own.
 */
export function useCourierDisclosure(
  key: string,
): readonly [boolean, (open: boolean) => void] {
  return useCourierDisclosureFrom(key, false);
}

/** The same for a thing drawn `openAtFirst` until the reader chooses. */
export function useCourierDisclosureFrom(
  key: string,
  openAtFirst: boolean,
): readonly [boolean, (open: boolean) => void] {
  const shared = use(ActivityGroupOpenStoreContext);
  const [own] = useState(() => createActivityGroupOpenStore(null));
  const store = shared ?? own;
  const open = useStore(
    store,
    (state) =>
      state.openIds.has(key) || (openAtFirst && !state.closedIds.has(key)),
  );
  return [open, (next) => store.getState().setOpen(key, next)];
}
