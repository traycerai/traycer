import {
  isBotGreetingMessage,
  isBotGreetingMessageId,
} from "@traycer/protocol/host/courier/constants";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

/** Whether `row` is a new bot's greeting: the reserved id, sent by Traycer. */
export function isBotGreetingRow(
  row: Pick<ChatMessage, "id" | "role" | "agentSenderInfo">,
): boolean {
  return (
    row.role === "user" &&
    isBotGreetingMessage({
      messageId: row.id,
      senderAgentId: row.agentSenderInfo?.agentId ?? null,
    })
  );
}

/**
 * How a transcript opens: with no row (`empty`), with a greeting row
 * (`greeting`), with any other row (`other`), or with a first row not
 * delivered yet (`unknown`). A windowed transcript is read from its first
 * ordinal, so a slice that starts later never stands for the opening.
 */
export type TranscriptOpening = "empty" | "greeting" | "other" | "unknown";

export function transcriptOpening(
  messages: ReadonlyArray<Pick<ChatMessage, "id" | "role" | "agentSenderInfo">>,
  transcriptWindow: Pick<TranscriptWindow, "rowCount" | "skeleton"> | null,
): TranscriptOpening {
  if (transcriptWindow !== null && transcriptWindow.rowCount > 0) {
    const opening = transcriptWindow.skeleton.at(0);
    if (opening === undefined) return "unknown";
    return isBotGreetingMessageId(opening.rowId) ? "greeting" : "other";
  }
  const first = messages.at(0);
  if (first === undefined) return "empty";
  return isBotGreetingRow(first) ? "greeting" : "other";
}

/**
 * The row that ends a new bot's greeting turn in an index that opens with the
 * greeting instruction: the first user row after it, whoever sent it, or
 * `null`. The bots view's projection (`projectCourierTranscript`) ends the
 * greeting treatment at the first user row it reads, so this row must load
 * before the rows after it are drawn right, even when the bot view never draws
 * it: a person's reaction included, which is never drawn but still ends a
 * turn.
 */
export function courierGreetingEndRowId(
  window: Pick<
    TranscriptWindow,
    "skeleton" | "carriedSkeleton" | "rowCount"
  > | null,
): string | null {
  if (window === null || window.rowCount === 0) return null;
  // Match the list's entry at each position during a partial rebuild.
  const { skeleton, carriedSkeleton, rowCount } = window;
  const opening = skeleton[0] ?? carriedSkeleton[0];
  if (opening === undefined || !isBotGreetingMessageId(opening.rowId)) {
    return null;
  }
  const end = Math.min(
    rowCount,
    Math.max(skeleton.length, carriedSkeleton.length),
  );
  for (let ordinal = 1; ordinal < end; ordinal += 1) {
    const entry = skeleton[ordinal] ?? carriedSkeleton[ordinal];
    if (entry?.role === "user") return entry.rowId;
  }
  return null;
}
