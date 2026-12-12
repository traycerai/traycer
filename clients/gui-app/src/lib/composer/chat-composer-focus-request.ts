import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";

/**
 * A one-shot ask to put the caret in one chat's message box, made by an
 * action that has just written that chat's draft and brought its tab forward
 * ("Message <bot>" on a worker's bar). The chat's composer may not exist yet
 * (its tab mounts after the open), so the ask waits for the composer of that
 * chat to take it.
 *
 * It never takes focus from where the person has gone since: the person's
 * next key or press anywhere drops every waiting ask, and an ask left
 * untaken lapses after {@link FOCUS_REQUEST_LIFETIME_MS}.
 */
export const FOCUS_REQUEST_LIFETIME_MS = 2000;

const requests = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();
let personActionWatch: (() => void) | null = null;

function requestKey(address: ChatDraftAddress): string {
  return `${address.epicId}\u0000${address.chatId}`;
}

/** Asks the composer of `address` to take focus, with the caret at its end. */
export function requestChatComposerFocus(address: ChatDraftAddress): void {
  const key = requestKey(address);
  requests.set(key, Date.now() + FOCUS_REQUEST_LIFETIME_MS);
  watchPersonActions();
  for (const listener of listeners.get(key) ?? []) listener();
}

/** Whether an ask for `address` is waiting and has not lapsed. */
export function chatComposerFocusRequested(address: ChatDraftAddress): boolean {
  const key = requestKey(address);
  const expiresAt = requests.get(key);
  if (expiresAt === undefined) return false;
  if (Date.now() <= expiresAt) return true;
  dropRequest(key);
  return false;
}

/** Settles the ask for `address`: its composer took focus. */
export function settleChatComposerFocusRequest(
  address: ChatDraftAddress,
): void {
  dropRequest(requestKey(address));
}

/** Calls `listener` on every new ask for `address`. */
export function subscribeChatComposerFocusRequests(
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

function dropRequest(key: string): void {
  requests.delete(key);
  if (requests.size === 0) stopWatchingPersonActions();
}

/**
 * While an ask waits, the person's own key or press (to another input, a
 * menu, anywhere) means they have moved on: every ask is dropped.
 */
function watchPersonActions(): void {
  if (personActionWatch !== null) return;
  const dropAll = (): void => {
    requests.clear();
    stopWatchingPersonActions();
  };
  window.addEventListener("pointerdown", dropAll, true);
  window.addEventListener("keydown", dropAll, true);
  personActionWatch = () => {
    window.removeEventListener("pointerdown", dropAll, true);
    window.removeEventListener("keydown", dropAll, true);
  };
}

function stopWatchingPersonActions(): void {
  personActionWatch?.();
  personActionWatch = null;
}
