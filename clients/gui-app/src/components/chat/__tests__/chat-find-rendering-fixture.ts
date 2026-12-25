import type { buildChatFindRows } from "@/components/chat/chat-find";
import { drawnMarkdownText } from "@/markdown/drawn-markdown-text";

/** A transcript drawn with no setting that changes what find reads. */
export const PLAIN_FIND_RENDERING: Parameters<typeof buildChatFindRows>[3] = {
  hideReasoning: false,
  queuePauseReasonProtocolSupported: null,
  splitLongTurns: true,
  drawnReplyQuote: null,
  isBotConversationRow: () => false,
  markdownText: drawnMarkdownText,
};
