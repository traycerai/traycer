import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import type { MentionAttachment } from "@/lib/composer/types";

/**
 * A chip waiting to be added to one chat's message box, left by an action in
 * another chat ("Message <bot>" on a worker's bar) that then opens this one.
 * The chat's own message box takes it once it shows and can be written in
 * (`useChatComposerDraft`): it adds the chip at the end of its draft as an
 * edit of its own. A chat that shows no message box the person can write in
 * never takes it, and it lapses after {@link COMPOSER_MENTION_LIFETIME_MS}.
 * One waits per chat; a newer one replaces it.
 */
export const COMPOSER_MENTION_LIFETIME_MS = 10_000;

interface PendingMention {
  readonly mention: MentionAttachment;
  readonly expiresAt: number;
}

const pending = new Map<string, PendingMention>();
const listeners = new Map<string, Set<() => void>>();

/** Leaves `mention` for the message box of `address` to take. */
export function requestComposerMention(
  address: ChatDraftAddress,
  mention: MentionAttachment,
): void {
  const now = Date.now();
  for (const [key, item] of pending) {
    if (item.expiresAt < now) pending.delete(key);
  }
  const key = chatDraftKey(address);
  pending.set(key, { mention, expiresAt: now + COMPOSER_MENTION_LIFETIME_MS });
  for (const listener of listeners.get(key) ?? []) listener();
}

/**
 * The chip waiting for the message box of `address`, handed over once: it is
 * no longer waiting after this. `null` when none waits or it lapsed.
 */
export function takeComposerMention(
  address: ChatDraftAddress,
): MentionAttachment | null {
  const key = chatDraftKey(address);
  const item = pending.get(key);
  if (item === undefined) return null;
  pending.delete(key);
  return Date.now() <= item.expiresAt ? item.mention : null;
}

/** Calls `listener` whenever a chip is left for `address`. */
export function subscribeComposerMentions(
  address: ChatDraftAddress,
  listener: () => void,
): () => void {
  const key = chatDraftKey(address);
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
