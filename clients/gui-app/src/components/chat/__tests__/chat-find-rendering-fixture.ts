import type { buildChatFindRows } from "@/components/chat/chat-find";
import { proposedEventLabel } from "@/components/chat/segments/trigger-proposal-policy";
import type { ReferenceChipLabels } from "@/markdown/drawn-markdown";
import { DrawnMarkdownTexts } from "@/markdown/drawn-markdown-text";

/** A window that holds no title for any id. */
export const NO_CHIP_LABELS: ReferenceChipLabels = {
  ofReference: () => null,
  ofChat: () => null,
};

/** All of the text find reads of `markdown`: every block may hold no words. */
export function drawnMarkdownText(markdown: string): string {
  return new DrawnMarkdownTexts().forSearch("", NO_CHIP_LABELS)(markdown);
}

/** A transcript drawn with no setting that changes what find reads. */
export const PLAIN_FIND_RENDERING: Parameters<typeof buildChatFindRows>[3] = {
  hideReasoning: false,
  queuePauseReasonProtocolSupported: null,
  splitLongTurns: true,
  drawnReplyQuote: null,
  isBotConversationRow: () => false,
  markdownText: drawnMarkdownText,
  shownPath: (path) => path,
  eventLabel: (proposal) => proposedEventLabel(proposal, undefined),
  courierNames: {
    ofChat: (chatId) => chatId,
    ofDocument: (document) => document.title ?? "",
    threadsFrom: () => [],
  },
};
