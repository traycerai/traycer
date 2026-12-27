import { useMemo, type ReactNode } from "react";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import {
  CourierSiblingThreadsContext,
  useCourierSiblingThreadsValue,
} from "@/components/courier/courier-sibling-threads";
import { useCourierJudgingApprovals } from "@/components/courier/courier-skin-context";
import { usePublishCourierThreadSummary } from "@/components/courier/courier-thread-summary";
import { CourierThreadStart } from "@/components/courier/courier-thread-start";
import { threadOpenerOf } from "@/components/courier/thread-starter";
import { courierHasMessages } from "@/components/courier/use-courier-chat";
import { useCourierChatScopeValue } from "@/components/courier/use-courier-chat-scope";
import { chatRowUntold } from "@/lib/chats/chat-row-untold";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

/**
 * Around a bot chat's or thread's conversation: the bot its bubbles act for
 * and, in a thread, how the thread started at the top of the list, its chip
 * kept in step with what is drawn here, and where a thread started from one of
 * its bubbles is forked.
 */
export function CourierConversationScope(props: {
  readonly enabled?: boolean;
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
  const active = props.enabled !== false;
  const scope = useCourierChatScopeValue(
    taskId,
    active ? chatId : null,
    sessionHostId,
    props.messageInput,
  );
  const awaitingBot = useMaybeEpicStore(
    (s) =>
      active &&
      props.messageInput &&
      scope === null &&
      s.chatRecordListReaders > 0 &&
      chatRowUntold(s, chatId),
    false,
  );
  const isThread = scope !== null && scope.botChatId !== chatId;
  const ownerHostId = useMaybeEpicStore(
    (s) =>
      isThread && Object.hasOwn(s.chats.byId, chatId)
        ? s.chats.byId[chatId].hostId
        : null,
    null,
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
  const { messages } = props;
  const read = useMemo(
    () => (isThread ? threadOpenerOf(messages, transcriptWindow) : null),
    [isThread, messages, transcriptWindow],
  );
  const openerKind = read?.kind ?? null;
  const openerValue = read?.value ?? null;
  // One element per thread, so the list header is not rebuilt per message.
  const threadStart = useMemo(
    () =>
      isThread ? (
        <CourierThreadStart
          taskId={taskId}
          chatId={chatId}
          sessionHostId={sessionHostId}
          hasMessages={hasMessages}
          opener={
            openerKind === null
              ? null
              : { kind: openerKind, value: openerValue }
          }
        />
      ) : null,
    [
      chatId,
      hasMessages,
      isThread,
      openerKind,
      openerValue,
      sessionHostId,
      taskId,
    ],
  );
  const siblingThreads = useCourierSiblingThreadsValue({
    taskId,
    chatId,
    sessionHostId,
    isThread,
    messages: props.messages,
  });
  return (
    <CourierChatScopeContext value={awaitingBot ? undefined : scope}>
      <CourierSiblingThreadsContext value={siblingThreads}>
        <ChatTimelineHeaderContext value={threadStart}>
          {props.children}
        </ChatTimelineHeaderContext>
      </CourierSiblingThreadsContext>
    </CourierChatScopeContext>
  );
}
