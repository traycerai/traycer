import { attachPrQuote } from "@/lib/composer/attached-pr-quotes";
import { appendBlocks } from "@/lib/composer/composer-blocks";
import type { JsonContent } from "@traycer/protocol/common/registry";

import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { changeHeldComposerDraft } from "@/stores/composer/held-composer-draft";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  createEmptyNewConversationContent,
  recordNewChatAuthoredEdit,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";

/** Selection text already extracted from the DOM. */
export interface QuoteTextSnapshot {
  readonly text: string;
  readonly fenceLanguage: string | null;
}

const LINE_BREAK_REGEX = /\r\n?|\n/;

/**
 * Builds the `blockquote` node inserted into the composer for a quoted
 * selection. Plain text becomes one paragraph per line; a selection wholly
 * inside a code block becomes a single `codeBlock` child instead, keeping the
 * raw (untrimmed) lines - the host flattens either shape to plain text inside
 * `<user_quoted_section>`, so fence fidelity here is a client-visual concern.
 */
export function buildQuoteBlockquote(snapshot: QuoteTextSnapshot): JsonContent {
  if (snapshot.fenceLanguage !== null) {
    return {
      type: "blockquote",
      content: [quoteCodeBlockNode(snapshot.text, snapshot.fenceLanguage)],
    };
  }
  return {
    type: "blockquote",
    content: normalizedQuoteLines(snapshot.text).map(quoteParagraphNode),
  };
}

export { appendBlocks };
/**
 * Single reusable action for quoting into a chat tab's draft - a future
 * keybinding or command-palette entry calls this same function. Riding
 * `replaceDraft(address, next, null)` moves the target composer's caret to the
 * end and focuses it only when that composer is already active in a focused
 * pane; cross-tile quotes update an inactive or split-partner draft silently
 * without stealing focus.
 */
export function appendQuoteToDraft(
  address: ChatDraftAddress,
  blockquoteNode: JsonContent,
): void {
  appendBlocksToChatDraft(address, [blockquoteNode, { type: "paragraph" }]);
}

export function appendBlocksToChatDraft(
  address: ChatDraftAddress,
  blocks: ReadonlyArray<JsonContent>,
): void {
  changeChatDraft(address, (content) => appendBlocks(content, blocks));
}

/** Attaches a pull request's quote to a chat's draft, above its text. */
export function attachPrQuoteToChatDraft(
  address: ChatDraftAddress,
  quote: JsonContent,
): void {
  changeChatDraft(address, (content) => attachPrQuote(content, quote));
}

function changeChatDraft(
  address: ChatDraftAddress,
  change: (content: JsonContent) => JsonContent,
): void {
  if (changeHeldComposerDraft(address, change)) return;
  const draft = readComposerDraftSnapshot(address);
  useComposerDraftStore
    .getState()
    .replaceDraft(address, change(draft.content), null);
}

/**
 * Appends `blocks` to the new-conversation modal's draft for the task: the
 * quote path for a chat that does not exist yet. The modal seeds its composer
 * from this draft as it mounts, so write it BEFORE opening the modal, or the
 * composer opens empty.
 *
 * The caret is dropped rather than moved: the composer's `autofocus: "end"`
 * then puts the person straight after what was added. A remembered caret
 * would drop them wherever they last were in an older draft, above the quote
 * they just took.
 */
export function appendBlocksToNewConversationDraft(
  epicId: string,
  blocks: ReadonlyArray<JsonContent>,
): void {
  changeNewConversationDraft(epicId, (content) =>
    appendBlocks(content, blocks),
  );
}

/** As {@link attachPrQuoteToChatDraft}, for a chat that does not exist yet. */
export function attachPrQuoteToNewConversationDraft(
  epicId: string,
  quote: JsonContent,
): void {
  changeNewConversationDraft(epicId, (content) =>
    attachPrQuote(content, quote),
  );
}

function changeNewConversationDraft(
  epicId: string,
  change: (content: JsonContent) => JsonContent,
): void {
  const store = useNewConversationModalStore.getState();
  const current =
    store.draftPatchesByEpicId[epicId]?.content ??
    createEmptyNewConversationContent();
  store.setContent(epicId, change(current));
  store.clearSelection(epicId);
  recordNewChatAuthoredEdit(epicId);
}

function quoteCodeBlockNode(text: string, language: string): JsonContent {
  // Raw lines: only the line-ending style is normalized (CRLF/CR -> LF), so
  // indentation and trailing whitespace inside the code stay byte-for-byte.
  const code = text.split(LINE_BREAK_REGEX).join("\n");
  return {
    type: "codeBlock",
    attrs: { language },
    content: code.length === 0 ? [] : [{ type: "text", text: code }],
  };
}

// A triple-click's captured `Selection.toString()` carries trailing
// block-boundary blank lines the browser synthesizes at the selection's end
// (one exact-last-paragraph triple-click observed 2 trailing LFs in real
// Chromium). Left alone, each becomes a real empty paragraph inside the
// blockquote - visible blank rows the user never selected. Internal blank
// lines (between two real lines) stay: they're deliberate paragraph spacing.
export function normalizedQuoteLines(text: string): string[] {
  const lines = text
    .split(LINE_BREAK_REGEX)
    .map((line) => line.replace(/\s+$/, ""));
  return withoutTrailingEmptyLines(lines);
}

function withoutTrailingEmptyLines(lines: string[]): string[] {
  let end = lines.length;
  while (end > 1 && lines[end - 1].length === 0) end -= 1;
  return lines.slice(0, end);
}

export function quoteParagraphNode(line: string): JsonContent {
  return line.length === 0
    ? { type: "paragraph" }
    : { type: "paragraph", content: [{ type: "text", text: line }] };
}

/** Below anything already typed, with a blank line between. */
export function appendBelow(
  content: JsonContent,
  paragraphs: ReadonlyArray<JsonContent>,
): JsonContent {
  const existing = (content.content ?? []).filter(
    (block) =>
      !(block.type === "paragraph" && (block.content ?? []).length === 0),
  );
  const separator: ReadonlyArray<JsonContent> =
    existing.length === 0 ? [] : [{ type: "paragraph" }];
  return appendBlocks(content, [...separator, ...paragraphs]);
}
