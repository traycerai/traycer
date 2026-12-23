import { useMemo } from "react";
import type { ChatIndicatorHostScopesProps } from "@/components/notifications/use-chat-indicator-host-scopes";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import {
  chatIndicatorHostScopes,
  type ChatIndicatorHostScope,
} from "@/lib/notifications/chat-indicator-scopes";
import type { TaskChatRow } from "./task-bots-model";

/**
 * What `TaskChatIndicatorScope` asks each host about `chats`, for a
 * surface that folds the answers itself.
 */
export function useTaskChatIndicatorHostScopes(
  epicId: string,
  chats: ReadonlyArray<TaskChatRow>,
): ChatIndicatorHostScopesProps {
  const scopes = useStableValue(taskChatScopes(chats), sameScopes);
  // Every chat here is the task's, which lets each host answer for its exact
  // part of the task.
  const chatEpicIds = useMemo(
    () => taskChatEpicIds(scopes, epicId),
    [scopes, epicId],
  );
  return useMemo(
    () => ({ freshnessMode: "base", scopes, chatEpicIds }),
    [scopes, chatEpicIds],
  );
}

/**
 * Each chat list's scopes and each scope list's owners, built once and shared
 * by every surface that asks about the same chats: a panel opened again asks
 * what it asked before.
 */
const scopesByChats = new WeakMap<
  ReadonlyArray<TaskChatRow>,
  ReadonlyArray<ChatIndicatorHostScope>
>();
const chatEpicIdsByScopes = new WeakMap<
  ReadonlyArray<ChatIndicatorHostScope>,
  Map<string, Readonly<Record<string, string>>>
>();

function taskChatScopes(
  chats: ReadonlyArray<TaskChatRow>,
): ReadonlyArray<ChatIndicatorHostScope> {
  const cached = scopesByChats.get(chats);
  if (cached !== undefined) return cached;
  const scopes = chatIndicatorHostScopes(
    chats.flatMap((chat) =>
      chat.hostId === null ? [] : [{ hostId: chat.hostId, chatId: chat.id }],
    ),
  );
  scopesByChats.set(chats, scopes);
  return scopes;
}

function taskChatEpicIds(
  scopes: ReadonlyArray<ChatIndicatorHostScope>,
  epicId: string,
): Readonly<Record<string, string>> {
  let byTask = chatEpicIdsByScopes.get(scopes);
  if (byTask === undefined) {
    byTask = new Map();
    chatEpicIdsByScopes.set(scopes, byTask);
  }
  const cached = byTask.get(epicId);
  if (cached !== undefined) return cached;
  const chatEpicIds = Object.fromEntries(
    scopes.flatMap((scope) =>
      scope.chatIds.map((chatId): readonly [string, string] => [
        chatId,
        epicId,
      ]),
    ),
  );
  byTask.set(epicId, chatEpicIds);
  return chatEpicIds;
}

function sameScopes(
  left: ReadonlyArray<ChatIndicatorHostScope>,
  right: ReadonlyArray<ChatIndicatorHostScope>,
): boolean {
  return (
    left.length === right.length &&
    left.every((scope, index) => {
      const other = right.at(index);
      return (
        other !== undefined &&
        scope.hostId === other.hostId &&
        scope.chatIds.length === other.chatIds.length &&
        scope.chatIds.every((chatId, at) => other.chatIds.at(at) === chatId)
      );
    })
  );
}
