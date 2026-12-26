import { chatTimelineRowKeyForBlock } from "@/components/chat/chat-messages-scroll-helpers";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type {
  ChatLocateRowArgs,
  ChatReadPeer,
} from "@/hooks/chats/use-chat-locate-row";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

export interface UnreadSource extends Omit<ChatLocateRowArgs, "target"> {
  readonly stream: number;
  readonly transcript?: TranscriptWindow;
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
    transcript,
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

/** The loaded row that draws the reply. A closed fold can cover several
 * events, and only the first event's row carries the shared divider. */
export function loadedUnreadKey(
  rowId: string,
  blockId: string | null,
  rows: readonly TranscriptListRow[],
  closedOver: ReadonlyMap<string, string> | undefined,
): string | null {
  const event = closedOver?.get(rowId);
  if (event !== undefined) {
    const header = rows.find(
      (row) =>
        row.kind === "hydrated" &&
        row.outsideFold?.head?.events.includes(event),
    );
    return header?.key ?? null;
  }
  const row = rows.find((candidate) => candidate.key === rowId);
  if (row?.kind !== "hydrated") return null;
  return chatTimelineRowKeyForBlock(
    [row.model],
    row.model.id,
    blockId,
    row.part !== null,
  );
}

export function unreadMarks(
  answer: Omit<UnreadAnswer, "ordinal">,
  rows: readonly TranscriptListRow[],
  closedOver: ReadonlyMap<string, string> | undefined,
) {
  const { firstRowId, firstBlockId } = answer;
  const unreadFrom =
    firstRowId === null
      ? null
      : (loadedUnreadKey(firstRowId, firstBlockId, rows, closedOver) ??
        firstRowId);
  return { unreadFrom, unreadCount: answer.count, unreadMore: false };
}
