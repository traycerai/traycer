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
 *
 * The row is kept once known. The list starts over when another computer
 * serves the task, and a bot's conversation must not turn into the full
 * transcript until it has answered again.
 */
export function useColleaguesChatRow(chat: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  /** The owner the chat's tab names, if it names one. */
  readonly ownerUserId: string | undefined;
  readonly recorded: boolean;
}): {
  readonly row: CloudChatSummaryV16 | undefined;
  /** Another person's chat whose row the list's first answer may still bring. */
  readonly awaited: boolean;
} {
  const { chatId, hostId, ownerUserId, recorded } = chat;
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
  const [known, setKnown] = useState(listed);
  if (listed !== undefined && listed !== known) setKnown(listed);
  const row = recorded ? undefined : (listed ?? known);
  return {
    row,
    awaited:
      row === undefined &&
      ownerUserId !== undefined &&
      ownerUserId !== viewerUserId &&
      list.isLoading &&
      list.failureCount === 0,
  };
}
