/**
 * Continues a chat on another host from a surface that sits beside its tile
 * rather than inside it: the composer's sandbox refusal and a bound send's
 * pending row. The chat's own tile registers its opener while mounted - the
 * chat's fork dialog on the whole chat, which copies the composer's draft to
 * the clone once the clone exists - and those surfaces call it by chat id.
 *
 * A stack per chat, like the active model picker's: a second pane on the same
 * chat answers while it is mounted and hands back to the first when it goes.
 */
import { useSyncExternalStore } from "react";

interface CloneSource {
  readonly epicId: string;
  readonly chatId: string;
  readonly sourceHostId: string;
  readonly sourceTileInstanceId?: string | undefined;
}

// A Change host dialog must stay with its original pane even if another
// view of this chat mounts later. Never fall back to the chat-wide stack.
function openerKey(target: string | CloneSource): string {
  if (typeof target === "string") return JSON.stringify([target]);
  return JSON.stringify([
    target.epicId,
    target.sourceHostId,
    target.chatId,
    target.sourceTileInstanceId,
  ]);
}

const openersByKey = new Map<string, Array<() => void>>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function registerChatCloneOpener(
  target: string | (CloneSource & { readonly sourceTileInstanceId: string }),
  open: () => void,
): () => void {
  const key = openerKey(target);
  const openers = openersByKey.get(key) ?? [];
  openersByKey.set(key, [...openers, open]);
  notify();
  return () => {
    const current = openersByKey.get(key) ?? [];
    const remaining = current.filter((entry) => entry !== open);
    if (remaining.length === 0) openersByKey.delete(key);
    else openersByKey.set(key, remaining);
    notify();
  };
}

/** Returns false when the requested chat or pane has no opener. */
export function openChatClone(target: string | CloneSource): boolean {
  const openers = openersByKey.get(openerKey(target));
  if (openers === undefined) return false;
  openers[openers.length - 1]();
  return true;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Offer the action only while the requested chat or pane can handle it. */
export function useChatCloneAvailable(target: string | CloneSource): boolean {
  const key = openerKey(target);
  const read = (): boolean => openersByKey.has(key);
  return useSyncExternalStore(subscribe, read, read);
}
