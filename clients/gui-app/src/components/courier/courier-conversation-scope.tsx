import { useMemo, type ReactNode } from "react";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import { usePublishCourierThreadSummary } from "@/components/courier/courier-thread-summary";
import { CourierThreadStart } from "@/components/courier/courier-thread-start";
import { useCourierChatScopeValue } from "@/components/courier/use-courier-chat-scope";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * Around a bot chat's or thread's conversation: the bot its bubbles act for
 * and, in a thread, how the thread started at the top of the list and its
 * chip kept in step with what is drawn here.
 */
export function CourierConversationScope(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly sessionHostId: string | null;
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly children: ReactNode;
}): ReactNode {
  const { taskId, chatId, sessionHostId } = props;
  const scope = useCourierChatScopeValue(taskId, chatId, sessionHostId);
  const isThread = scope !== null && scope.botChatId !== chatId;
  usePublishCourierThreadSummary(chatId, props.messages, isThread);
  // One element per thread, so the list header is not rebuilt per message.
  const threadStart = useMemo(
    () =>
      isThread ? (
        <CourierThreadStart
          taskId={taskId}
          chatId={chatId}
          sessionHostId={sessionHostId}
        />
      ) : null,
    [chatId, isThread, sessionHostId, taskId],
  );
  return (
    <CourierChatScopeContext value={scope}>
      <ChatTimelineHeaderContext value={threadStart}>
        {props.children}
      </ChatTimelineHeaderContext>
    </CourierChatScopeContext>
  );
}
