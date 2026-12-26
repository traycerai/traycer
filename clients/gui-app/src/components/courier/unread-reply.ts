import { chatTimelineRowKeyForBlock } from "@/components/chat/chat-messages-scroll-helpers";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type {
  ChatLocateRowArgs,
  ChatReadPeer,
} from "@/hooks/chats/use-chat-locate-row";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

export interface UnreadSource extends Omit<ChatLocateRowArgs, "target"> {
  readonly stream: number;
  readonly skeleton: TranscriptWindow["skeleton"];
}

/** Only the peer currently serving this live window can locate a reply. */
export function unreadSource({
  bot,
  transcript,
  currentSnapshot,
  canAskHost,
  live,
  peer,
  ...identity
}: Pick<UnreadSource, "client" | "chatId" | "epicId" | "focused" | "stream"> & {
  readonly bot: boolean;
  readonly transcript: TranscriptWindow | null;
  readonly currentSnapshot: boolean;
  readonly canAskHost: boolean;
  readonly live: boolean;
  readonly peer: ChatReadPeer;
}): UnreadSource | "pending" | null {
  if (!bot || !live || !transcript) return null;
  // Reconnect can retain the tail while replacing its subscription. A
  // missing baseline says nothing about the replacement host's capabilities.
  if (!currentSnapshot) return "pending";
  if (!canAskHost) return null;
  return {
    ...identity,
    ...(peer.servingHostId === undefined
      ? {}
      : { servingHostId: peer.servingHostId }),
    ...(peer.poolStream === undefined ? {} : { poolStream: peer.poolStream }),
    epoch: transcript.epoch,
    skeleton: transcript.skeleton,
  };
}

export interface UnreadAnswer {
  readonly count: number;
  readonly firstRowId: string | null;
  readonly firstBlockId: string | null;
  readonly ordinal: number | null;
}

// An older host can still use the loaded transcript. A pending read may
// accept a press but must not take it to a provisional row.
export type UnreadResult = UnreadAnswer | "pending" | "unknown" | null;

/** The host names a durable row. Long turns can have several list keys,
 * so use the block to select the part the current view actually draws. */
export function unreadMarks(
  answer: UnreadAnswer,
  rows: readonly TranscriptListRow[],
) {
  const { firstRowId, firstBlockId } = answer;
  const row =
    firstRowId === null
      ? undefined
      : rows.find((candidate) => candidate.key === firstRowId);
  const unreadFrom =
    row?.kind === "hydrated" && row.part !== null
      ? chatTimelineRowKeyForBlock(
          [row.model],
          row.model.id,
          firstBlockId,
          true,
        )
      : firstRowId;
  return { unreadFrom, unreadCount: answer.count, unreadMore: false };
}
