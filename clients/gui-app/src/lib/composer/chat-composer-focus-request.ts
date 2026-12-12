import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";

/**
 * A one-shot ask to put the caret in one chat's message box, made by an
 * action that has just written that chat's draft and brought its tab forward
 * ("Message <bot>" on a worker's bar). The chat's composer may not exist yet
 * (its tab mounts after the open) or may be hidden for a moment (a menu still
 * closing), so the ask waits for the composer of that chat to take it.
 *
 * An ask left untaken lapses after {@link FOCUS_REQUEST_LIFETIME_MS}, so a
 * composer that mounts much later, after the person has moved on, does not
 * pull focus.
 */
export const FOCUS_REQUEST_LIFETIME_MS = 2000;

const requests = new Map<string, number>();
const listeners = new Set<() => void>();

function requestKey(address: ChatDraftAddress): string {
  return `${address.epicId}\u0000${address.chatId}`;
}

/** Asks the composer of `address` to take focus, with the caret at its end. */
export function requestChatComposerFocus(address: ChatDraftAddress): void {
  requests.set(requestKey(address), Date.now() + FOCUS_REQUEST_LIFETIME_MS);
  for (const listener of listeners) listener();
}

/** Whether an ask for `address` is waiting and has not lapsed. */
export function chatComposerFocusRequested(address: ChatDraftAddress): boolean {
  const key = requestKey(address);
  const expiresAt = requests.get(key);
  if (expiresAt === undefined) return false;
  if (Date.now() <= expiresAt) return true;
  requests.delete(key);
  return false;
}

/** Settles the ask for `address`: its composer took focus. */
export function settleChatComposerFocusRequest(
  address: ChatDraftAddress,
): void {
  requests.delete(requestKey(address));
}

/** Calls `listener` on every new ask. */
export function subscribeChatComposerFocusRequests(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
