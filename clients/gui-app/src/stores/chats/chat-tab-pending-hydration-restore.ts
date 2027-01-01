import {
  chatTabPersistenceTabKey,
  type ChatTabPersistenceIdentity,
} from "@/stores/chats/chat-tab-persistence-key";
import type { SavedChatTabScrollState } from "@/stores/chats/chat-tab-state-cache";

const MAX_PENDING_HYDRATION_RESTORES = 100;

/**
 * Restoring to a missing part's owner can overwrite the ordinary cache.
 * Keep the original anchor across remounts so backfill can still restore
 * the part. Navigation or catch-up clears it. The cap evicts the oldest
 * saved entries first so abandoned tabs cannot grow the map indefinitely.
 */
const pendingHydrationRestoreByTabKey = new Map<
  string,
  SavedChatTabScrollState
>();

export function rememberPendingHydrationRestore(
  identity: ChatTabPersistenceIdentity,
  saved: SavedChatTabScrollState,
): void {
  const key = chatTabPersistenceTabKey(identity);
  pendingHydrationRestoreByTabKey.delete(key);
  pendingHydrationRestoreByTabKey.set(key, saved);
  const oldestKey = pendingHydrationRestoreByTabKey.keys().next().value;
  if (
    pendingHydrationRestoreByTabKey.size > MAX_PENDING_HYDRATION_RESTORES &&
    oldestKey !== undefined
  ) {
    pendingHydrationRestoreByTabKey.delete(oldestKey);
  }
}

export function pendingHydrationRestore(
  identity: ChatTabPersistenceIdentity,
): SavedChatTabScrollState | null {
  return (
    pendingHydrationRestoreByTabKey.get(chatTabPersistenceTabKey(identity)) ??
    null
  );
}

export function forgetPendingHydrationRestore(
  identity: ChatTabPersistenceIdentity,
): void {
  pendingHydrationRestoreByTabKey.delete(chatTabPersistenceTabKey(identity));
}

export function evictPendingHydrationRestores(
  tileInstanceIds: readonly string[],
): void {
  const removed = new Set(tileInstanceIds);
  for (const key of pendingHydrationRestoreByTabKey.keys()) {
    if (removed.has(key)) {
      pendingHydrationRestoreByTabKey.delete(key);
    }
  }
}

/** Reset between tests that reuse tile ids. Ordinary cache resets leave
 *  this module's pending entries intact. */
export function resetPendingHydrationRestoreForTesting(): void {
  pendingHydrationRestoreByTabKey.clear();
}
