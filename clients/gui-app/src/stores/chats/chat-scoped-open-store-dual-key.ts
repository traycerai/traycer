import { useEffect } from "react";
import type { ChatDurableCache } from "@/stores/chats/chat-durable-cache";
import type { ChatTabPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";

interface ScopedOpenState {
  readonly setOpen: (scope: string, segmentId: string, open: boolean) => void;
}

interface ScopedOpenStoreApi {
  readonly getState: () => ScopedOpenState;
}

export function readScopedIds(
  openIds: ReadonlySet<string>,
  prefix: string,
): ReadonlySet<string> {
  const scoped = new Set<string>();
  for (const scopedId of openIds) {
    if (scopedId.startsWith(prefix)) scoped.add(scopedId.slice(prefix.length));
  }
  return scoped;
}

/**
 * Seeds a global scope-prefixed open store (tool-open-store.ts /
 * subagent-open-store.ts - one flat `Set<"scope\0segmentId">` shared by
 * every open chat tab) from its durable chat-key snapshot, exactly once per
 * tab.
 *
 * The canvas close sweep saves openIds before reset, skipping uninitialized
 * scopes so a never-mounted tab cannot overwrite a durable snapshot.
 * This effect only restores. Registries track initializedScopes because
 * an empty scope can be a legitimate, already-initialized state (a chat
 * reopened with everything genuinely collapsed) and must not be re-seeded
 * from a stale durable snapshot just because it reads as empty.
 * Marking BEFORE reading avoids re-seeding when React re-invokes effects
 * on the same mount. The canvas sweep clears the tab’s entry from this
 * set once the tab actually closes, so the set cannot grow unbounded.
 */
export function useChatScopedOpenStoreDualKeySeed(
  store: ScopedOpenStoreApi,
  identity: ChatTabPersistenceIdentity,
  durableCache: ChatDurableCache<ReadonlySet<string>>,
  initializedScopes: Set<string>,
): void {
  useEffect(() => {
    const tabKey = identity.tileInstanceId;
    if (initializedScopes.has(tabKey)) return;
    initializedScopes.add(tabKey);
    const durable = durableCache.get(identity);
    if (durable === undefined) return;
    for (const segmentId of durable) {
      store.getState().setOpen(tabKey, segmentId, true);
    }
  }, [store, identity, durableCache, initializedScopes]);
}
