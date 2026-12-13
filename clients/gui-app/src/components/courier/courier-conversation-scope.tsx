import { use, useMemo, type ReactNode } from "react";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import { useCourierJudgingApprovals } from "@/components/courier/courier-skin-context";
import { usePublishCourierThreadSummary } from "@/components/courier/courier-thread-summary";
import { CourierThreadStart } from "@/components/courier/courier-thread-start";
import { useCourierChatScopeValue } from "@/components/courier/use-courier-chat-scope";
import {
  courierHasMessages,
  hasThreadHeader,
  holdsTileChat,
  TileChatOwnerContext,
} from "@/components/courier/use-courier-chat";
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
  const localScope = useCourierChatScopeValue(
    taskId,
    chatId,
    sessionHostId,
    props.messageInput,
  );
  // The task's chat under this id is the tile's chat only when its owner
  // matches whose chat the tile shows. Another owner's copy reads none of the
  // task's own bot or thread: no bot name or face, no thread chip, start line
  // or summary.
  const owner = use(TileChatOwnerContext);
  const heldHere = useEpicStore((s) => holdsTileChat(s, chatId, owner));
  const threadHere = useEpicStore((s) => hasThreadHeader(s, chatId, owner));
  const scope = heldHere ? localScope : null;
  const isThread = threadHere && scope !== null && scope.botChatId !== chatId;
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
  // Any other chat keeps the header its tile gives, if any: a published
  // copy's line for a thread this task does not hold as its own.
  const outerHeader = use(ChatTimelineHeaderContext);
  return (
    <CourierChatScopeContext value={scope}>
      <ChatTimelineHeaderContext value={isThread ? threadStart : outerHeader}>
        {props.children}
      </ChatTimelineHeaderContext>
    </CourierChatScopeContext>
  );
}
