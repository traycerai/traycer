import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";

/**
 * A chip waiting to be added to one chat's message box, left by an action in
 * another chat ("Message <bot>" on a worker's bar) that then opens this one.
 * The chat's own message box takes it once it shows and can be written in
 * (`useChatComposerDraft`): it adds the chip at the end of its draft, puts
 * the caret after it and takes focus. A chat that shows no message box the
 * person can write in never takes it, and it lapses after
 * {@link COMPOSER_MENTION_LIFETIME_MS}. One waits per chat; a newer one
 * replaces it.
 *
 * Once taken, the item stays for {@link COMPOSER_MENTION_FOCUS_MS} with no
 * chip, saying the box should hold the focus: an editor of that chat built
 * again in that time (its tab settling as the one before it goes) takes the
 * focus too, while nothing else holds it.
 */
export const COMPOSER_MENTION_LIFETIME_MS = 10_000;

/** How long after its chip was taken a chat's message box still takes the focus. */
export const COMPOSER_MENTION_FOCUS_MS = 2000;

interface PendingMention {
  /** `null` once taken. */
  readonly mention: JsonContent | null;
  readonly expiresAt: number;
}

const pending = new Map<string, PendingMention>();
const listeners = new Map<string, Set<() => void>>();

function requestKey(address: ChatDraftAddress): string {
  return `${address.epicId}\u0000${address.chatId}`;
}

/** Leaves `mention` for the message box of `address` to take. */
export function requestComposerMention(
  address: ChatDraftAddress,
  mention: JsonContent,
): void {
  const key = requestKey(address);
  pending.set(key, {
    mention,
    expiresAt: Date.now() + COMPOSER_MENTION_LIFETIME_MS,
  });
  for (const listener of listeners.get(key) ?? []) listener();
}

/** The item waiting for `address`, dropped once it has lapsed. */
function liveItem(key: string): PendingMention | null {
  const item = pending.get(key);
  if (item === undefined) return null;
  if (Date.now() <= item.expiresAt) return item;
  pending.delete(key);
  return null;
}

/**
 * The chip waiting for the message box of `address`, handed over once: it is
 * no longer waiting after this, and the box should hold the focus for
 * {@link COMPOSER_MENTION_FOCUS_MS}. `null` when none waits or it lapsed.
 */
export function takeComposerMention(
  address: ChatDraftAddress,
): JsonContent | null {
  const key = requestKey(address);
  const item = liveItem(key);
  if (item?.mention === undefined || item.mention === null) return null;
  pending.set(key, {
    mention: null,
    expiresAt: Date.now() + COMPOSER_MENTION_FOCUS_MS,
  });
  return item.mention;
}

/** Whether the message box of `address` took a chip and should hold the focus. */
export function composerMentionWantsFocus(address: ChatDraftAddress): boolean {
  return liveItem(requestKey(address))?.mention === null;
}

/** Calls `listener` whenever a chip is left for `address`. */
export function subscribeComposerMentions(
  address: ChatDraftAddress,
  listener: () => void,
): () => void {
  const key = requestKey(address);
  let forKey = listeners.get(key);
  if (forKey === undefined) {
    forKey = new Set();
    listeners.set(key, forKey);
  }
  forKey.add(listener);
  return () => {
    forKey.delete(listener);
    if (forKey.size === 0) listeners.delete(key);
  };
}

const SPACE: JsonContent = { type: "text", text: " " };

/**
 * `content` with `mention` and a space after it at its end: in its last
 * paragraph, a space apart from the word before it, or in a new paragraph
 * after a quote or a code block. `null` when the draft already ends with the
 * same chat's chip, so a second press adds nothing.
 */
export function appendMentionToDraftContent(
  content: JsonContent,
  mention: JsonContent,
): JsonContent | null {
  const blocks = content.content ?? [];
  const last = blocks.at(-1);
  if (last?.type !== "paragraph") {
    return {
      ...content,
      content: [...blocks, { type: "paragraph", content: [mention, SPACE] }],
    };
  }
  const inline = last.content ?? [];
  const trimmed = withoutTrailingBlankText(inline);
  const end = trimmed.at(-1);
  if (end !== undefined && sameChatMention(end, mention)) return null;
  const gap = needsGapBefore(inline) ? [SPACE] : [];
  return {
    ...content,
    content: [
      ...blocks.slice(0, -1),
      { ...last, content: [...inline, ...gap, mention, SPACE] },
    ],
  };
}

/**
 * The caret at the end of `content`'s last paragraph, as editor positions: a
 * draft written with it opens with the caret after what was appended, also
 * where nothing focuses the editor and moves the caret there.
 */
export function draftEndSelection(content: JsonContent): {
  readonly from: number;
  readonly to: number;
} {
  const size = (content.content ?? []).reduce(
    (sum, node) => sum + editorNodeSize(node),
    0,
  );
  const end = Math.max(0, size - 1);
  return { from: end, to: end };
}

/**
 * The composer's blocks that hold content even when they hold none yet. Any
 * other node without content is a leaf (a chip, a line break, an attachment).
 */
const CONTAINER_NODES: ReadonlySet<string> = new Set([
  "paragraph",
  "blockquote",
  "sourcedQuote",
  "codeBlock",
  "bulletList",
  "orderedList",
  "listItem",
  "attachmentGroup",
]);

function editorNodeSize(node: JsonContent): number {
  if (node.type === "text") return (node.text ?? "").length;
  const children = node.content;
  if (children === undefined || children.length === 0) {
    return CONTAINER_NODES.has(node.type ?? "") ? 2 : 1;
  }
  return 2 + children.reduce((sum, child) => sum + editorNodeSize(child), 0);
}

function withoutTrailingBlankText(
  inline: ReadonlyArray<JsonContent>,
): ReadonlyArray<JsonContent> {
  let end = inline.length;
  while (end > 0 && isBlankText(inline[end - 1])) end -= 1;
  return inline.slice(0, end);
}

function isBlankText(node: JsonContent): boolean {
  return node.type === "text" && (node.text ?? "").trim().length === 0;
}

/** Whether the line's last word would touch a chip put right after it. */
function needsGapBefore(inline: ReadonlyArray<JsonContent>): boolean {
  const end = inline.at(-1);
  if (end === undefined || end.type === "hardBreak") return false;
  if (end.type !== "text") return true;
  return !/\s$/.test(end.text ?? "");
}

function sameChatMention(node: JsonContent, mention: JsonContent): boolean {
  if (node.type !== "mention") return false;
  const left = node.attrs ?? {};
  const right = mention.attrs ?? {};
  return (
    left.contextType === right.contextType &&
    left.epicId === right.epicId &&
    left.chatId === right.chatId
  );
}
