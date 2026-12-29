import { useLayoutEffect, type RefObject } from "react";
import { useRowsOfOpenTask } from "@/hooks/epic/use-chats-ahead";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import type { ChatOpeningTranscript } from "@/stores/chats/opening-transcript";
import { useNotePainted } from "./use-note-painted";

/**
 * Shows the task's chats beside `text`, the chat ahead of its snapshot that a
 * visible tile draws, from the paint it is first drawn in. They go when the
 * chat's own stream ends them, whether this tile is still there or not.
 */
export function useShowChatsAhead(
  handle: ChatSessionStoreHandle,
  text: ChatOpeningTranscript | null,
  tile: RefObject<HTMLElement | null>,
): void {
  const task = useMaybeOpenEpicHandle();
  const rows = text?.frame.taskChats ?? null;
  const ahead = useRowsOfOpenTask(rows, true, handle.servingHostId);
  const { store } = handle;
  useLayoutEffect(() => {
    if (task === null || ahead === null) return;
    task.store.getState().showChatsAhead(ahead, {
      word: () => {
        const { openingTaskChats, openingTakenBack } = store.getState();
        if (openingTaskChats?.rows === rows) return openingTaskChats.word;
        return openingTakenBack ?? "lost";
      },
      subscribe: store.subscribe,
    });
  }, [ahead, rows, store, task]);
  useNotePainted(
    task !== null && ahead !== null ? rows : null,
    tile,
    "beside it",
  );
}
