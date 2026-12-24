import { QueryClientContext } from "@tanstack/react-query";
import { use, useCallback } from "react";
import { readCachedEpicChatTitle } from "@/hooks/chats/use-epic-chat-title-query";
import { useTaskRecordRequester } from "@/hooks/epic/use-task-record-requester";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { useOptionalHostClient } from "@/lib/host";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { titleOrUntitled } from "@/markdown/components/agent-chip-label";
import type { ReferenceChipLabels } from "@/markdown/drawn-markdown";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { resolveAgentReference } from "./agent-reference-resolution";
import { readCachedTaskOrLocatedAgentLabel } from "./task-reference-resolution";
import { listedChatRowsOf } from "./use-listed-chat-rows";

/**
 * Reads the labels the chips in a reply show from what the window holds at the
 * call: no host is asked, and the caller does not draw again when a title
 * changes.
 */
export function useReferenceChipLabels(): () => ReferenceChipLabels {
  const queryClient = use(QueryClientContext);
  const windowClient = useOptionalHostClient();
  // The peer the chips ask (Traycer cloud when it serves), so their answers
  // are read under the key they were cached by.
  const hostClient = useTaskRecordRequester(windowClient);
  const openTask = useMaybeOpenEpicHandle();
  return useCallback(() => {
    const chats =
      openTask === null ? [] : listedChatRowsOf(openTask.store.getState());
    return {
      ofReference: (referenceId, display) => {
        const resolution = resolveAgentReference({ referenceId, chats });
        switch (resolution.kind) {
          case "listed-chat":
            return resolution.label;
          case "tie":
          case "pending-move":
            return null;
          case "none":
            return queryClient === undefined || hostClient === null
              ? null
              : readCachedTaskOrLocatedAgentLabel({
                  queryClient,
                  hostClient,
                  openTaskId: openTask?.epicId ?? null,
                  referenceId,
                  display,
                });
        }
      },
      ofChat: (taskId, chatId) => {
        const state = getOpenEpicRegistry().peek(taskId)?.store.getState();
        if (state !== undefined && Object.hasOwn(state.chats.byId, chatId)) {
          return titleOrUntitled(
            state.chats.byId[chatId].title,
            chatTitleKindIn(state, chatId),
          );
        }
        if (queryClient === undefined || windowClient === null) return null;
        const chat = readCachedEpicChatTitle({
          queryClient,
          client: windowClient,
          taskId,
          chatId,
        });
        return chat === undefined || chat === null
          ? null
          : titleOrUntitled(chat.title, "chat");
      },
    };
  }, [hostClient, openTask, queryClient, windowClient]);
}
