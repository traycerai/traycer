import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { isUnstoredLocalSend } from "@/stores/composer/chat-store";

/**
 * Where an old chat's view divides its rows: the conversation from before
 * bots in tasks, drawn in the classic view, and the conversation since, drawn
 * as bubbles.
 *
 * - `whole`: nothing has been sent since, so every row is the old
 *   conversation.
 * - `fold`: every row created before `before` is the old conversation, which
 *   the list folds into one block; every later row is the conversation.
 */
export type OldHistoryCut =
  | { readonly kind: "whole" }
  | { readonly kind: "fold"; readonly before: number };

/**
 * The cut for a chat's recorded old history, or `null` for a chat that has
 * none.
 *
 * Folded, the cut is the person's first new message: its row once one exists,
 * and the host's accept time while it does not (still queued, or rewound
 * away). Rows are ordered by `createdAt` on both sides, so the row's own time
 * puts a row that started after the accept but ahead of hers, such as an
 * agent's reply that jumped the queue, in the old part with everything else
 * before her message.
 */
export function oldHistoryCut(input: {
  readonly oldHistory: ChatOldHistory | null;
  readonly messages: readonly ChatMessage[];
  readonly window: TranscriptWindow | null;
}): OldHistoryCut | null {
  const { oldHistory } = input;
  if (
    oldHistory === null ||
    oldHistory.state === "new" ||
    oldHistory.state === "unavailable"
  ) {
    return null;
  }
  if (oldHistory.state === "unfolded") return { kind: "whole" };
  const { messageId, at } = oldHistory;
  const held = input.messages.find(
    (message) => message.id === messageId && !isPendingSend(message),
  );
  if (held !== undefined) return { kind: "fold", before: held.createdAt };
  const placed = input.window?.skeleton.find(
    (entry) => entry?.rowId === messageId,
  );
  return { kind: "fold", before: placed?.createdAt ?? at };
}

/**
 * Whether a row belongs to the old conversation. A send still on its way
 * carries this device's clock, not the host's, so it is never old: it is the
 * person's newest message.
 */
export function isOldHistoryRow(
  cut: OldHistoryCut,
  message: ChatMessage,
): boolean {
  if (cut.kind === "whole") return true;
  return !isPendingSend(message) && message.createdAt < cut.before;
}

/**
 * How many leading ordinals the fold holds: every ordinal up to the last one
 * known to be old. An ordinal nothing has described yet is decided by the next
 * row that is known, since rows are ordered by `createdAt`; holes after the
 * last known old row are left out of the fold rather than guessed into it.
 */
export function oldHistoryOrdinalEnd(input: {
  readonly cut: OldHistoryCut;
  readonly window: TranscriptWindow;
  readonly createdAtOf: (ordinal: number) => number | null;
}): number {
  const { cut, window } = input;
  if (cut.kind === "whole") return window.rowCount;
  let end = 0;
  for (let ordinal = 0; ordinal < window.rowCount; ordinal += 1) {
    const createdAt = input.createdAtOf(ordinal);
    if (createdAt === null) continue;
    if (createdAt >= cut.before) break;
    end = ordinal + 1;
  }
  return end;
}

/** A chat's closed fold: its cut, and the rows it is read against. */
export interface ClosedOldHistoryFold {
  readonly cut: OldHistoryCut & { readonly kind: "fold" };
  readonly messages: readonly ChatMessage[];
  readonly window: TranscriptWindow | null;
}

/**
 * Whether a closed fold holds the row named `rowId`: a held row of the old
 * conversation, or one only the skeleton describes, made before the cut.
 */
export function foldHoldsRowId(
  fold: ClosedOldHistoryFold,
  rowId: string,
): boolean {
  const held = fold.messages.find((message) => message.id === rowId);
  if (held !== undefined) return isOldHistoryRow(fold.cut, held);
  const placed = fold.window?.skeleton.find((entry) => entry?.rowId === rowId);
  return placed !== undefined && placed.createdAt < fold.cut.before;
}

function isPendingSend(message: ChatMessage): boolean {
  return isUnstoredLocalSend(message);
}
