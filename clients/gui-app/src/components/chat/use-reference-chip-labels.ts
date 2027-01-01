import { canMatchLocalChatPrefix } from "@/lib/chats/short-chat-list-membership";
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
import { readCachedLocatedAgentLabel } from "@/hooks/agent/use-agent-reference-query";
import {
  isExactChatReference,
  resolveAgentReference,
} from "./agent-reference-resolution";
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
    const openState = openTask?.store.getState();
    const chats = openState === undefined ? [] : listedChatRowsOf(openState);
    return {
      ofReference: (referenceId, display) => {
        const resolution = resolveAgentReference({ referenceId, chats });
        switch (resolution.kind) {
          case "listed-chat":
            if (
              (openState !== undefined && canMatchLocalChatPrefix(openState)) ||
              isExactChatReference(referenceId, resolution.chat)
            ) {
              return resolution.label;
            }
            if (queryClient === undefined || hostClient === null) return null;
            return readCachedLocatedAgentLabel({
              queryClient,
              client: hostClient,
              taskId: openTask?.epicId ?? null,
              text: referenceId,
            });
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
