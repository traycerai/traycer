import type { ReactNode } from "react";
import { ChatIndicatorHostScopes } from "@/components/notifications/chat-indicator-host-scopes";
import type { TaskChatRow } from "./task-bots-model";
import { useTaskChatIndicatorHostScopes } from "./task-chat-indicator-host-scopes";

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
