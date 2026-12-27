import { useState } from "react";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useIsCourierChat } from "@/components/courier/use-courier-chat";
import {
  useCloudChatList,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useLoadDeadline } from "@/hooks/host/use-load-deadline";
import { CHAT_ANSWER_WAIT_MS } from "@/lib/chats/chat-answer-wait";
import {
  useCourierViewChoice,
  useDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { chatOldHistoryKey } from "@/stores/epics/open-epic/projection-helpers";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** What a chat is and what its history holds. */
export type StatedChat = Pick<
  CloudChatSummaryV16,
  "chatKind" | "threadOf" | "oldHistory"
>;

interface OpenChat {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  /** `undefined` until the chat's tab or its session names the owner. */
  readonly ownerUserId: string | undefined;
  /** The task's own, `null` for none. */
  readonly record: ChatProjection | null;
  readonly snapshotLoaded: boolean;
}

/**
 * What a chat is while the task has no record of it, which says so otherwise.
 * The task keeps records of the viewer's own chats only, and of a team's not
 * always, so for a colleague's or a team's chat the cloud's list says it.
 */
export function useUnrecordedChat(chat: OpenChat): {
  /** `undefined` while nothing has said it, and with a record. */
  readonly stated: StatedChat | undefined;
  /** An answer that may say how to draw the chat is on its way. */
  readonly awaited: boolean;
  /** The transcript was drawn before anything said it: the list failed or was late. */
  readonly drawnBefore: boolean;
} {
  const { chatId, ownerUserId, record, snapshotLoaded } = chat;
  const viewerUserId = useCloudChatViewerId();
  const { stated, asking } = useStatedChat(chat, viewerUserId);
  const conversationWanted = useConversationWanted(chatId);
  const [drawn, setDrawn] = useState(false);
  const colleague = isOthers(ownerUserId, viewerUserId);
  const asked =
    asking &&
    // What is on screen stays there, also when the chat's record goes.
    !drawn &&
    conversationWanted &&
    colleague;
  const late = useLoadDeadline(
    asked && snapshotLoaded ? chatId : null,
    CHAT_ANSWER_WAIT_MS,
  );
  const awaited = asked && !late;
  const drawnNow = snapshotLoaded && !awaited;
  if (drawnNow && !drawn) setDrawn(true);
  const drawnBefore = useDrawnBeforeStatement(drawnNow, record, stated);
  // A colleague's first visible rows already determine the fallback view.
  // Our own chat can still gain a task record and open as a conversation.
  return {
    stated,
    awaited,
    drawnBefore: drawnBefore && (stated !== undefined || colleague),
  };
}

function useDrawnBeforeStatement(
  drawnNow: boolean,
  record: ChatProjection | null,
  stated: StatedChat | undefined,
): boolean {
  const [drawnBefore, setDrawnBefore] = useState(false);
  const drawnUnstated = drawnNow && record === null && stated === undefined;
  if (drawnUnstated && !drawnBefore) setDrawnBefore(true);
  // A record draws the chat as what it is, whatever was drawn until then.
  if (record !== null && drawnBefore) setDrawnBefore(false);
  return drawnBefore;
}

function isOthers(
  ownerUserId: string | undefined,
  viewerUserId: string,
): boolean {
  return ownerUserId !== undefined && ownerUserId !== viewerUserId;
}

/**
 * Whether this person would see the chat as a conversation if it is a bot's.
 * One who sees every bot in full is shown the same transcript whatever the
 * list says, so has nothing to wait for.
 */
function useConversationWanted(chatId: string): boolean {
  const detailedByDefault = useDefaultDetailedView();
  const choice = useCourierViewChoice(chatId);
  return choice === null ? !detailedByDefault : choice === "conversation";
}

function useStatedChat(
  chat: OpenChat,
  viewerUserId: string,
): {
  readonly stated: StatedChat | undefined;
  /** Nothing has said it yet, and a read of the list that may has not failed so far. */
  readonly asking: boolean;
} {
  const { chatId, hostId, record } = chat;
  const list = useCloudChatList({
    client: useEpicSessionHostClient(),
    taskId: chat.epicId,
    enabled: record === null,
  });
  const recorded = useRecordedConversation(chatId, record);
  const row = list.data?.chats.find(
    ({ identity, ownerHostId, chatKind, threadOf }) =>
      identity.chatId === chatId &&
      ownerHostId === hostId &&
      identity.ownerUserId !== viewerUserId &&
      // A team's own list names its chats without saying what they are.
      (chatKind !== undefined || threadOf !== undefined),
  );
  const now = record === null ? row : recorded;
  // Stands in while nothing says it any more, so the chat keeps its view: the
  // list starts over when another computer serves the task, and the record of
  // a bot just started on a team's computer goes once the team's list names it.
  const [held, setHeld] = useState(now);
  const changed = now !== undefined && !sameStatement(now, held);
  if (changed) setHeld(now);
  const last = changed ? now : held;
  return {
    stated: record === null ? last : undefined,
    asking:
      record === null &&
      last === undefined &&
      list.isFetching &&
      list.failureCount === 0,
  };
}

/** What a recorded chat drawn as a conversation is, whether or not its record names a kind yet. */
function useRecordedConversation(
  chatId: string,
  record: ChatProjection | null,
): StatedChat | undefined {
  const conversation = useIsCourierChat(chatId);
  if (record === null || !conversation) return undefined;
  const { threadOf, oldHistory } = record;
  return {
    chatKind: threadOf === undefined ? "bot" : "thread",
    threadOf,
    oldHistory,
  };
}

function sameStatement(a: StatedChat, b: StatedChat | undefined): boolean {
  return (
    a.chatKind === b?.chatKind &&
    a.threadOf === b?.threadOf &&
    chatOldHistoryKey(a.oldHistory) === chatOldHistoryKey(b?.oldHistory)
  );
}
