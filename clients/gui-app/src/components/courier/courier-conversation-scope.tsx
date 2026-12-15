import { CourierReserveActions } from "./use-courier-touch-line";
import {
  isNewTaskBotPending,
  useNewTaskBotsVersion,
} from "@/lib/bots-in-tasks/new-task-bot";
import { useMemo, type ReactNode } from "react";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import { useCourierJudgingApprovals } from "@/components/courier/courier-skin-context";
import { usePublishCourierThreadSummary } from "@/components/courier/courier-thread-summary";
import { CourierThreadStart } from "@/components/courier/courier-thread-start";
import { courierHasMessages } from "@/components/courier/use-courier-chat";
import { useCourierChatScopeValue } from "@/components/courier/use-courier-chat-scope";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

/**
 * Around a bot chat's or thread's conversation: the bot its bubbles act for
 * and, in a thread, how the thread started at the top of the list and its
 * chip kept in step with what is drawn here.
 */
export function CourierConversationScope(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly sessionHostId: string | null;
  /** Whether this chat's message box takes a person's message. */
  readonly messageInput: boolean;
  readonly loaded: boolean;
  readonly messages: ReadonlyArray<ChatMessage>;
  /** `null` off the windowed line, where `messages` is the whole transcript. */
  readonly transcriptWindow: TranscriptWindow | null;
  readonly children: ReactNode;
}): ReactNode {
  const { taskId, chatId, sessionHostId, transcriptWindow } = props;
  const scope = useCourierChatScopeValue(
    taskId,
    chatId,
    sessionHostId,
    props.messageInput,
  );
  useNewTaskBotsVersion();
  const reserve =
    scope === null && isNewTaskBotPending(sessionHostId, taskId, chatId);
  const isThread = scope !== null && scope.botChatId !== chatId;
  const ownerHostId = useEpicStore((s) =>
    Object.hasOwn(s.chats.byId, chatId) ? s.chats.byId[chatId].hostId : null,
  );
  const threadHostId = ownerHostId ?? sessionHostId;
  const summaryKey = useMemo(
    () => (isThread ? { hostId: threadHostId, chatId } : null),
    [chatId, isThread, threadHostId],
  );
  const judgingApprovalIds = useCourierJudgingApprovals();
  usePublishCourierThreadSummary({
    key: summaryKey,
    loaded: props.loaded,
    messages: props.messages,
    judgingApprovalIds,
    transcriptWindow,
  });
  const hasMessages = courierHasMessages(props.messages, transcriptWindow);
  // One element per thread, so the list header is not rebuilt per message.
  const threadStart = useMemo(
    () =>
      isThread ? (
        <CourierThreadStart
          taskId={taskId}
          chatId={chatId}
          sessionHostId={sessionHostId}
          hasMessages={hasMessages}
        />
      ) : null,
    [chatId, hasMessages, isThread, sessionHostId, taskId],
  );
  return (
    <CourierReserveActions value={reserve}>
      <CourierChatScopeContext value={scope}>
        <ChatTimelineHeaderContext value={threadStart}>
          {props.children}
        </ChatTimelineHeaderContext>
      </CourierChatScopeContext>
    </CourierReserveActions>
  );
}
