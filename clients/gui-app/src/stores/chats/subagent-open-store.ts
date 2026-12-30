import { create } from "zustand";
import { useLayoutEffect } from "react";
import {
  scopedChatOpenId,
  useChatOpenStoreScope,
} from "@/stores/chats/open-store-scope";
import { createChatDurableCache } from "@/stores/chats/chat-durable-cache";
import { readScopedIds } from "@/stores/chats/chat-scoped-open-store-dual-key";
import type { ChatTabPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";

interface SubagentOpenState {
  readonly openIds: ReadonlySet<string>;
  readonly saveAs: ReadonlyMap<string, string>;
  setOpen: (scope: string, segmentId: string, open: boolean) => void;
  reset: (scope: string) => void;
}

export const useSubagentOpenStore = create<SubagentOpenState>((set) => ({
  openIds: new Set(),
  saveAs: new Map(),
  setOpen: (scope, segmentId, open) =>
    set((state) => {
      const scopedId = scopedChatOpenId(scope, segmentId);
      const wasOpen = state.openIds.has(scopedId);
      if (wasOpen === open) return state;
      const next = new Set(state.openIds);
      if (open) {
        next.add(scopedId);
        return { openIds: next };
      }
      next.delete(scopedId);
      const saveAs = new Map(state.saveAs);
      saveAs.delete(scopedId);
      return { openIds: next, saveAs };
    }),
  reset: (scope) =>
    set((state) => {
      const prefix = `${scope}\0`;
      const next = new Set(
        Array.from(state.openIds).filter((id) => !id.startsWith(prefix)),
      );
      if (next.size === state.openIds.size) return state;
      const saveAs = new Map(state.saveAs);
      for (const key of saveAs.keys())
        if (key.startsWith(prefix)) saveAs.delete(key);
      return { openIds: next, saveAs };
    }),
}));

// The first mounted card consumes a bare preference once. Its live key
// never changes when another record with the same block enters or leaves.
// Remember the bare name until collapse or tab close, even off screen.
export function useSubagentOpenPreference(
  id: string,
  savedId: string | undefined,
): void {
  const scope = useChatOpenStoreScope();
  const live = scopedChatOpenId(scope, id);
  const pending = scopedChatOpenId(scope, savedId ?? id);
  const bind = useSubagentOpenStore(
    (state) =>
      live !== pending &&
      (state.openIds.has(pending) ||
        (state.openIds.has(live) && !state.saveAs.has(live))),
  );
  useLayoutEffect(() => {
    if (!bind || savedId === undefined) return;
    useSubagentOpenStore.setState((state) => {
      // Other mounted siblings may have observed the same pending restore.
      if (!state.openIds.has(pending) && !state.openIds.has(live)) return state;
      const openIds = new Set(state.openIds);
      openIds.delete(pending);
      openIds.add(live);
      return { openIds, saveAs: new Map(state.saveAs).set(live, savedId) };
    });
  }, [bind, live, pending, savedId]);
}

// Durable chat-key mirror of each tab's open
// subagent segment ids - survives the tab-key entries being reset on close,
// so a reopened chat's expanded subagent cards come back.
export const subagentOpenDurableCache =
  createChatDurableCache<ReadonlySet<string>>(200);

// See `toolOpenInitializedScopes`'s twin comment
// in tool-open-store.ts.
export const subagentOpenInitializedScopes = new Set<string>();

/** See `promoteToolOpenToDurable`'s twin comment
 *  in tool-open-store.ts. */
export function promoteSubagentOpenToDurable(
  identity: ChatTabPersistenceIdentity,
): void {
  if (!subagentOpenInitializedScopes.has(identity.tileInstanceId)) return;
  const prefix = `${identity.tileInstanceId}\0`;
  const { openIds, saveAs } = useSubagentOpenStore.getState();
  const scoped = readScopedIds(openIds, prefix);
  const durable = new Set<string>();
  for (const id of scoped) {
    const saved = saveAs.get(prefix + id);
    if (saved !== undefined) durable.add(saved);
    else if (!id.startsWith('part:["') && !id.startsWith('promoted:part:["'))
      durable.add(id);
  }
  subagentOpenDurableCache.set(identity, durable);
}

/** Drops the durable chat-key entry - called when the CHAT itself is
 *  deleted, not on an ordinary tab close. */
export function evictSubagentOpenStoreForChat(
  identity: Pick<ChatTabPersistenceIdentity, "epicId" | "chatId">,
): void {
  subagentOpenDurableCache.deleteChat(identity);
}

/** Drops every durable chat-key entry belonging to a deleted/access-lost
 *  epic. */
export function evictSubagentOpenStoresForEpic(epicId: string): void {
  subagentOpenDurableCache.deleteEpic(epicId);
}
