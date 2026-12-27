import { useLayoutEffect } from "react";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";

// Some fields belong only to the mounted control. Count them per chat so
// clearing one split cannot unprotect another. Never store their values.
const counts = new Map<string, number>();
const listeners = new Set<() => void>();

export function useLocalChatInput(
  address: ChatDraftAddress | null,
  writing: boolean,
): void {
  const key = address && writing ? chatDraftKey(address) : null;
  useLayoutEffect(() => {
    if (!key) return;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return () => {
      const left = (counts.get(key) ?? 1) - 1;
      if (left) counts.set(key, left);
      else {
        counts.delete(key);
        for (const notify of listeners) notify();
      }
    };
  }, [key]);
}
export function hasLocalChatInput(address: ChatDraftAddress) {
  return counts.has(chatDraftKey(address));
}
export function subscribeLocalChatInput(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
