import { useState } from "react";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  useCloudChatList,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { cloudRowIsViewersOwn } from "@/lib/chats/unified-chat-list";

/**
 * The cloud list's row of another person's chat, which says what the chat is
 * and its history: the task keeps records of the viewer's own chats only.
 */
export function useColleaguesChatRow(chat: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly ownerUserId: string | undefined;
  readonly recorded: boolean;
  readonly snapshotLoaded: boolean;
}): {
  readonly row: CloudChatSummaryV16 | undefined;
  /** The list's first answer is on its way, and may say how to draw the chat. */
  readonly awaited: boolean;
  /** The transcript was drawn before a row was known: the list failed or was late. */
  readonly drawnBefore: boolean;
} {
  const { chatId, hostId, ownerUserId, recorded, snapshotLoaded } = chat;
  const viewerUserId = useCloudChatViewerId();
  const list = useCloudChatList({
    client: useEpicSessionHostClient(),
    taskId: chat.epicId,
    enabled: !recorded,
  });
  const listed = list.data?.chats.find(
    (row) =>
      row.identity.chatId === chatId &&
      row.ownerHostId === hostId &&
      !cloudRowIsViewersOwn(row),
  );
  // Stands in while the list has no answer: it starts over when another
  // computer serves the task, and the chat must not change its view meanwhile.
  const [firstSeen, setFirstSeen] = useState(listed);
  if (firstSeen === undefined && listed !== undefined) setFirstSeen(listed);
  const row = recorded ? undefined : (listed ?? firstSeen);
  const awaited =
    row === undefined &&
    ownerUserId !== undefined &&
    ownerUserId !== viewerUserId &&
    list.isLoading &&
    list.failureCount === 0;
  const [drawnBefore, setDrawnBefore] = useState(false);
  if (
    !drawnBefore &&
    !recorded &&
    snapshotLoaded &&
    row === undefined &&
    !awaited
  )
    setDrawnBefore(true);
  return { row, awaited: awaited && !drawnBefore, drawnBefore };
}
