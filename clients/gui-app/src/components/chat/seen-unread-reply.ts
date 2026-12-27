import type { CourierUnreadLine } from "@/components/courier/courier-thread-provider";
import { assistantTurnPartSegments } from "@/stores/chats/assistant-turn-parts";
import { segmentContainsBlockId } from "@/stores/chats/segment-block-ids";
import type {
  BotSend,
  TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";

interface SeenUnreadReply {
  /** The reply, and every other one the closed fold it was seen at holds. */
  readonly blockIds: ReadonlyArray<string | null>;
  /** `null` once the host named the reply: no unread reply is before it. */
  readonly loaded: BotSend | null;
}

/**
 * The first unread reply the reader has had in view. By the showing, since
 * Focused and Detailed each mount their own list over it, and draw one reply in
 * rows of different keys.
 */
const seenUnreadReplies = new WeakMap<
  CourierUnreadLine["showing"],
  SeenUnreadReply
>();

/**
 * Whether the reader has had the reply this line stands at in view, or the
 * line stands at a later one while the row of the one they had is unloaded.
 */
export function isUnreadLineSeen(
  line: CourierUnreadLine,
  rows: readonly TranscriptListRow[],
): boolean {
  const seen = seenUnreadReplies.get(line.showing);
  if (seen === undefined) return false;
  if (line.target !== null)
    return seen.blockIds.includes(line.target.firstBlockId);
  if (seen.loaded === null) return true;
  if (line.loadedReply === null) return false;
  return (
    seen.blockIds.includes(line.loadedReply.blockId) ||
    isLaterReply(line.loadedReply, seen.loaded, rows)
  );
}

/**
 * By their places among the rows, which also list the unloaded ones. Send
 * times cannot tell: two replies can share one, and a subagent's stands in its
 * card, before replies sent sooner. Where a fold hides one of the rows, or both
 * are of one row, the order is unknown and the chip has to stay.
 */
function isLaterReply(
  reply: BotSend,
  than: BotSend,
  rows: readonly TranscriptListRow[],
): boolean {
  const thanPlace = rows.findIndex((row) => row.key === than.rowKey);
  return (
    thanPlace !== -1 &&
    rows.findIndex((row) => row.key === reply.rowKey) > thanPlace
  );
}

export function markUnreadLineSeen(
  line: CourierUnreadLine,
  rows: readonly TranscriptListRow[],
): void {
  const { target, loadedReply } = line;
  if (target === null && loadedReply === null) return;
  const row = rows.find(({ key }) => key === line.rowKey);
  const folded = closedFoldSends(row) ?? [];
  seenUnreadReplies.set(line.showing, {
    blockIds: [
      target === null ? loadedReplyBlockId(line) : target.firstBlockId,
      ...folded.map((send) => send.blockId),
    ],
    loaded: target === null ? loadedReply : null,
  });
}

/** The replies under a closed fold's divider; `null` for any other row. */
function closedFoldSends(
  row: TranscriptListRow | undefined,
): ReadonlyArray<BotSend> | null {
  if (row?.kind !== "hydrated") return null;
  const head = row.outsideFold?.head ?? null;
  return head === null || head.open ? null : head.sends;
}

export function loadedReplyBlockId(line: CourierUnreadLine): string | null {
  return line.loadedReply?.blockId ?? null;
}

/**
 * The row that draws the reply a provisional line stands for. In Detailed the
 * line stands over its whole turn, which can open with rows of work alone.
 */
export function loadedUnreadReplyRowKey(
  line: CourierUnreadLine,
  rows: readonly TranscriptListRow[],
): string | null {
  const blockId = loadedReplyBlockId(line);
  const from = rows.findIndex((row) => row.key === line.rowKey);
  if (blockId === null || from === -1) return null;
  const first = rows[from];
  if (first.kind !== "hydrated") return null;
  const folded = closedFoldSends(first);
  if (folded !== null)
    return folded.some((send) => send.blockId === blockId) ? first.key : null;
  for (let at = from; at < rows.length; at++) {
    const row = rows[at];
    if (row.kind !== "hydrated" || row.model.id !== first.model.id) return null;
    if (
      assistantTurnPartSegments(row.model.segments, row.part).some((segment) =>
        segmentContainsBlockId(segment, blockId),
      )
    )
      return row.key;
  }
  return null;
}

/**
 * Whether seeing the line is seeing its reply: it stands at the reply, or over
 * work that opens the turn of a reply already in view (`passedBlockId`).
 */
export function lineStandsAtReply(
  line: CourierUnreadLine,
  rows: readonly TranscriptListRow[],
  passedBlockId: string | null,
): boolean {
  return (
    line.target !== null ||
    (passedBlockId !== null && loadedReplyBlockId(line) === passedBlockId) ||
    loadedUnreadReplyRowKey(line, rows) === line.rowKey
  );
}

/** Whether a line that moved within its showing may bring the chip back. */
export function unreadLineRearmsChip(
  previous: CourierUnreadLine,
  line: CourierUnreadLine,
  rows: readonly TranscriptListRow[],
): boolean {
  // Only the line has been in view, not the reply the host now names.
  if (line.target !== null)
    return previous.target?.firstBlockId !== line.target.firstBlockId;
  if (previous.rowKey === line.rowKey) return false;
  const was = rows.findIndex((row) => row.key === previous.rowKey);
  const now = rows.findIndex((row) => row.key === line.rowKey);
  return now >= 0 && (was < 0 || now < was);
}
