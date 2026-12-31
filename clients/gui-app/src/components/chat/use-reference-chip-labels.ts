import { QueryClientContext } from "@tanstack/react-query";
import { use, useCallback } from "react";
import { chatRow } from "@/components/task-bots/chat-rows";
import { readCachedEpicChatTitle } from "@/hooks/chats/use-epic-chat-title-query";
import { useTaskRecordRequester } from "@/hooks/epic/use-task-record-requester";
import { useOptionalHostClient } from "@/lib/host";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { chatChipLabel } from "@/markdown/components/agent-chip-label";
import type { ReferenceChipLabels } from "@/markdown/drawn-markdown";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { taskAsDrawn } from "@/stores/epics/open-epic/chats-ahead";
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
        const task = getOpenEpicRegistry().peek(taskId);
        const live =
          task === null
            ? null
            : chatRow(taskAsDrawn(task.store.getState()).chats.byId, chatId);
        const lookedUp =
          queryClient === undefined || windowClient === null
            ? null
            : readCachedEpicChatTitle(queryClient, {
                client: windowClient,
                taskId,
                chatId,
              });
        return chatChipLabel({ taskId, chatId, live, lookedUp });
      },
    };
  }, [hostClient, openTask, queryClient, windowClient]);
}
