import { useMemo, type ReactNode } from "react";
import { ChatIndicatorHostScopes } from "@/components/notifications/chat-indicator-host-scopes";
import type { ChatIndicatorHostScopesProps } from "@/components/notifications/use-chat-indicator-host-scopes";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import {
  chatIndicatorHostScopes,
  type ChatIndicatorHostScope,
} from "@/lib/notifications/chat-indicator-scopes";
import type { TaskChatRow } from "./task-bots-model";

/**
 * The notification indicators of a task's chats, each asked of the host that
 * serves it, for the bot surfaces below to read: the same per-host answers a
 * classic chat row or tab reads its failure from. A chat with no host is not
 * asked about.
 */
export function TaskChatIndicatorScope(props: {
  readonly epicId: string;
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly children: ReactNode;
}): ReactNode {
  const scope = useTaskChatIndicatorHostScopes(props.epicId, props.chats);
  return (
    <ChatIndicatorHostScopes
      freshnessMode={scope.freshnessMode}
      scopes={scope.scopes}
      chatEpicIds={scope.chatEpicIds}
    >
      {props.children}
    </ChatIndicatorHostScopes>
  );
}

/**
 * What {@link TaskChatIndicatorScope} asks each host about `chats`, for a
 * surface that folds the answers itself.
 */
export function useTaskChatIndicatorHostScopes(
  epicId: string,
  chats: ReadonlyArray<TaskChatRow>,
): ChatIndicatorHostScopesProps {
  const scopes = useStableValue(
    useMemo(
      () =>
        chatIndicatorHostScopes(
          chats.flatMap((chat) =>
            chat.hostId === null
              ? []
              : [{ hostId: chat.hostId, chatId: chat.id }],
          ),
        ),
      [chats],
    ),
    sameScopes,
  );
  // Every chat here is the task's, which lets each host answer for its exact
  // part of the task.
  const chatEpicIds = useMemo<Readonly<Record<string, string>>>(
    () =>
      Object.fromEntries(
        scopes.flatMap((scope) =>
          scope.chatIds.map((chatId): readonly [string, string] => [
            chatId,
            epicId,
          ]),
        ),
      ),
    [scopes, epicId],
  );
  return useMemo(
    () => ({ freshnessMode: "base", scopes, chatEpicIds }),
    [scopes, chatEpicIds],
  );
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
