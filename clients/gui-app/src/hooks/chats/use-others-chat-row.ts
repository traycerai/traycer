import { useState } from "react";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  useCloudChatList,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useLoadDeadline } from "@/hooks/host/use-load-deadline";
import {
  useCourierViewChoice,
  useDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";

/**
 * The most a loaded transcript waits for the list's first answer. Short, since
 * a later answer moves nothing on screen.
 */
const FIRST_ANSWER_WAIT_MS = 2_000;

interface UnrecordedChat {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  /** `undefined` until the chat's tab or its session names the owner. */
  readonly ownerUserId: string | undefined;
  readonly recorded: boolean;
  readonly snapshotLoaded: boolean;
}

/**
 * The cloud list's row of a colleague's or a team's chat, which says what the
 * chat is and its history. The task keeps records of the viewer's own chats
 * only, and of a team's not always.
 */
export function useOthersChatRow(chat: UnrecordedChat): {
  readonly row: CloudChatSummaryV16 | undefined;
  /** The list's first answer is on its way, and may say how to draw the chat. */
  readonly awaited: boolean;
  /** The transcript was drawn before a row was known: the list failed or was late. */
  readonly drawnBefore: boolean;
} {
  const { ownerUserId, recorded, snapshotLoaded } = chat;
  const viewerUserId = useCloudChatViewerId();
  const { row, asking } = useListedRow(chat, viewerUserId);
  const conversationWanted = useConversationWanted(chat.chatId);
  const asked =
    asking &&
    conversationWanted &&
    ownerUserId !== undefined &&
    ownerUserId !== viewerUserId;
  const late = useLoadDeadline(
    asked && snapshotLoaded ? chat.chatId : null,
    FIRST_ANSWER_WAIT_MS,
  );
  const awaited = asked && !late;
  const [drawnBefore, setDrawnBefore] = useState(false);
  const drawnWithout = snapshotLoaded && row === undefined && !awaited;
  if (drawnWithout && !recorded && !drawnBefore) setDrawnBefore(true);
  return { row, awaited: awaited && !drawnBefore, drawnBefore };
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

function useListedRow(
  chat: UnrecordedChat,
  viewerUserId: string,
): {
  readonly row: CloudChatSummaryV16 | undefined;
  /** No row yet, and the first read of the list has not failed so far. */
  readonly asking: boolean;
} {
  const { chatId, hostId, recorded } = chat;
  const list = useCloudChatList({
    client: useEpicSessionHostClient(),
    taskId: chat.epicId,
    enabled: !recorded,
  });
  const listed = list.data?.chats.find(
    ({ identity, ownerHostId }) =>
      identity.chatId === chatId &&
      ownerHostId === hostId &&
      identity.ownerUserId !== viewerUserId,
  );
  // Stands in while the list has no answer: it starts over when another
  // computer serves the task, and the chat must not change its view meanwhile.
  const [firstSeen, setFirstSeen] = useState(listed);
  if (firstSeen === undefined && listed !== undefined) setFirstSeen(listed);
  const row = recorded ? undefined : (listed ?? firstSeen);
  return {
    row,
    asking: row === undefined && list.isLoading && list.failureCount === 0,
  };
}
