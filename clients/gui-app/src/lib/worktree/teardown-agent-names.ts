import { useMemo, useSyncExternalStore } from "react";
import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import { useHoldRegisteredChats } from "@/hooks/chats/use-chat-lookups";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { subscribeToRegisteredEpics } from "@/lib/registries/subscribe-to-registered-epics";
import {
  decodeStringMapSnapshot,
  encodeStringMapSnapshot,
} from "@/lib/string-map-snapshot";

const EMPTY_NAMES: ReadonlyMap<string, string> = new Map();

/**
 * Resolves holder `ownerRef`s to the live chat titles the GUI
 * already shows in the tab strip. Open epic sessions are the source;
 * unnamed owners stay absent so the formatter falls back to "This agent"
 * instead of a hold-kind label.
 *
 * Subscribes to the registry AND each open epic's session store so a rename
 * under an open dialog updates the actor row. `registry.size()` alone misses
 * title changes in an already-open epic.
 */
export function useTeardownAgentNames(
  holders: readonly WorktreeBusyHolder[],
): ReadonlyMap<string, string> {
  const refs = useMemo(
    () =>
      holders.flatMap(({ ownerRef }) =>
        ownerRef.ownerKind === "chat"
          ? [{ epicId: ownerRef.epicId, agentId: ownerRef.ownerId }]
          : [],
      ),
    [holders],
  );
  useHoldRegisteredChats(refs);
  const titlesRevision = useSyncExternalStore(
    (listener) => subscribeTeardownAgentNames(holders, listener),
    () => teardownAgentNamesSnapshot(holders),
  );
  return useMemo(() => {
    const names = decodeStringMapSnapshot(titlesRevision);
    return names.size === 0 ? EMPTY_NAMES : names;
  }, [titlesRevision]);
}

function subscribeTeardownAgentNames(
  holders: readonly WorktreeBusyHolder[],
  listener: () => void,
): () => void {
  return subscribeToRegisteredEpics(
    getOpenEpicRegistry(),
    holders.map((holder) => holder.ownerRef.epicId),
    listener,
  );
}

function teardownAgentNamesSnapshot(
  holders: readonly WorktreeBusyHolder[],
): string {
  return encodeStringMapSnapshot(collectTeardownAgentNames(holders));
}

export function collectTeardownAgentNames(
  holders: readonly WorktreeBusyHolder[],
): ReadonlyMap<string, string> {
  if (holders.length === 0) return EMPTY_NAMES;
  const names = new Map<string, string>();
  const registry = getOpenEpicRegistry();
  const seenEpics = new Set<string>();
  for (const holder of holders) {
    const epicId = holder.ownerRef.epicId;
    if (seenEpics.has(epicId)) continue;
    seenEpics.add(epicId);
    const handle = registry.peek(epicId);
    if (handle === null) continue;
    const state = handle.store.getState();
    for (const chatId of state.chats.allIds) {
      const chat = Object.hasOwn(state.chats.byId, chatId)
        ? state.chats.byId[chatId]
        : undefined;
      if (chat === undefined || chat.title.length === 0) continue;
      names.set(`chat:${chat.id}`, chat.title);
    }
  }
  return names.size === 0 ? EMPTY_NAMES : names;
}
