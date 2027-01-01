import { useEffect } from "react";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  hasWholeChatList,
  useRequireWholeChatList,
} from "@/hooks/chats/use-whole-chat-list-demand";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import {
  EMPTY_CHATS_SLICE,
  type ChatsSlice,
} from "@/stores/epics/open-epic/types";

/** The last whole list of each session with an open lesson. */
const lastWholeLists = new WeakMap<OpenEpicStoreHandle, ChatsSlice>();

/**
 * The task's chats while the list is whole, else `null`: its last answer
 * succeeded, was taken in full, and was asked for under the task's state now.
 */
export function wholeChatList(state: OpenEpicState): ChatsSlice | null {
  return hasWholeChatList(state) ? state.chats : null;
}

export function keepLessonRows(
  handle: OpenEpicStoreHandle,
  rows: ChatsSlice,
): void {
  lastWholeLists.set(handle, rows);
}

export function forgetLessonRows(handle: OpenEpicStoreHandle): void {
  lastWholeLists.delete(handle);
}

/**
 * The chats the open lesson shows. While the list is read again they are the
 * ones of the last whole list, and `areWhole` is false.
 */
export function useLessonRows(): {
  readonly rows: ChatsSlice;
  readonly areWhole: boolean;
} {
  useRequireWholeChatList(true);
  const handle = useOpenEpicHandle();
  const whole = useEpicStore(wholeChatList);
  useEffect(() => {
    if (whole !== null) keepLessonRows(handle, whole);
  }, [handle, whole]);
  return {
    rows: whole ?? lastWholeLists.get(handle) ?? EMPTY_CHATS_SLICE,
    areWhole: whole !== null,
  };
}
