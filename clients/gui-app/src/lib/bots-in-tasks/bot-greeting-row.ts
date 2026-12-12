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
