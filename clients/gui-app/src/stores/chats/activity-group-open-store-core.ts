import { createStore, type StoreApi } from "zustand/vanilla";
import { addWithFifoEviction } from "@/lib/bounded-set";
import {
  MAX_ACTIVITY_GROUP_OPEN_IDS,
  type ActivityGroupOpenChoices,
  type ActivityGroupOpenState,
} from "./activity-group-open-store-context";
import { createChatDurableCache } from "@/stores/chats/chat-durable-cache";
import {
  chatTabPersistenceTabKey,
  type ChatTabPersistenceIdentity,
} from "@/stores/chats/chat-tab-persistence-key";

export function createActivityGroupOpenStore(
  initialChoices: ActivityGroupOpenChoices | null,
): StoreApi<ActivityGroupOpenState> {
  return createStore<ActivityGroupOpenState>((set) => ({
    openIds: initialChoices?.openIds ?? new Set<string>(),
    closedIds: initialChoices?.closedIds ?? new Set<string>(),
    setOpen: (groupId, open) =>
      set((state) => {
        const chosen = open ? state.openIds : state.closedIds;
        const other = open ? state.closedIds : state.openIds;
        if (chosen.has(groupId) && !other.has(groupId)) return state;
        const nextChosen = new Set(chosen);
        addWithFifoEviction(nextChosen, groupId, MAX_ACTIVITY_GROUP_OPEN_IDS);
        const nextOther = new Set(other);
        nextOther.delete(groupId);
        return open
          ? { openIds: nextChosen, closedIds: nextOther }
          : { openIds: nextOther, closedIds: nextChosen };
      }),
    // Deliberately NOT seeded from the durable mirror, and entries are never
    // deleted or evicted once added.
    // It is a one-way record for as long as the tab lives: nothing that happens
    // to a group can un-show a header it already showed. Reopening a closed chat
    // is a fresh read, so starting empty there is right - the trace has not
    // vanished from under anyone.
    headedIds: new Set<string>(),
    markHeaded: (segmentIds) =>
      set((state) => {
        if (segmentIds.every((id) => state.headedIds.has(id))) return state;
        // Keep headedIds uncapped. Eviction could hide a header and unfold
        // a completed trace on remount.
        //
        // The growth is bounded by "reasoning blocks in this tab that have shown
        // a header", which is proportional to the transcript the tab is already
        // holding in memory, and each entry is one short id.
        const next = new Set(state.headedIds);
        for (const id of segmentIds) next.add(id);
        return { headedIds: next };
      }),
  }));
}

// The SAME tile instance still fully remounts - evicted past its
// pane's chat retention cap, evicted with its owning top-level surface, or
// losing and regaining hosted eligibility (see
// `stores/epics/canvas/retained-pane-chats.ts`). A close is different:
// it evicts this entry outright, and a reopen mints a fresh `tileInstanceId`.
// Retaining the same store instance across a same-instance remount (instead of
// always creating a fresh one) is what makes expanded activity groups survive
// it. Keyed by tile
// instance id, at module scope so it outlives the React tree; evicted only
// when a tab permanently closes (see the canvas store's tile-removal
// subscriber in `stores/epics/canvas/store.ts`), never on a mere remount.
const activityGroupOpenStoreRegistry = new Map<
  string,
  StoreApi<ActivityGroupOpenState>
>();

// Durable chat-key mirror - survives the tab-key
// store being evicted on close, so a reopened chat's expanded activity
// groups come back. Last-writer-wins across multiple open views of the same
// chat.
//
// Promoted explicitly from the canvas close
// sweep's choke point (store.ts) - see the matching comment in
// a2a-open-store-context.ts for why (covers active AND inactive/
// never-mounted views alike).
const durableActivityGroupOpenCache =
  createChatDurableCache<ActivityGroupOpenChoices>(200);

export function getOrCreateActivityGroupOpenStore(
  identity: ChatTabPersistenceIdentity,
): StoreApi<ActivityGroupOpenState> {
  const tabKey = chatTabPersistenceTabKey(identity);
  const existing = activityGroupOpenStoreRegistry.get(tabKey);
  if (existing !== undefined) return existing;
  const store = createActivityGroupOpenStore(
    durableActivityGroupOpenCache.get(identity) ?? null,
  );
  activityGroupOpenStoreRegistry.set(tabKey, store);
  return store;
}

export function readActivityGroupChoices(
  key: string,
): ActivityGroupOpenChoices | undefined {
  const state = activityGroupOpenStoreRegistry.get(key)?.getState();
  if (!state) return;
  const { openIds, closedIds } = state;
  return { openIds, closedIds };
}

export function restoreActivityGroupChoices(
  key: string,
  choices: ActivityGroupOpenChoices,
): void {
  activityGroupOpenStoreRegistry.set(
    key,
    createActivityGroupOpenStore(choices),
  );
}

export function evictActivityGroupOpenStores(
  tileInstanceIds: ReadonlyArray<string>,
): void {
  tileInstanceIds.forEach((id) => activityGroupOpenStoreRegistry.delete(id));
}

/** The canvas close sweep saves a tab’s choices before registry eviction.
 *  Skip tabs that have no store. */
export function promoteActivityGroupOpenStoreToDurable(
  identity: ChatTabPersistenceIdentity,
): void {
  const choices = readActivityGroupChoices(chatTabPersistenceTabKey(identity));
  if (choices) durableActivityGroupOpenCache.set(identity, choices);
}

/** Called on chat deletion. Ordinary tab closes preserve durable choices. */
export function evictActivityGroupOpenStoreForChat(
  identity: Pick<ChatTabPersistenceIdentity, "epicId" | "chatId">,
): void {
  durableActivityGroupOpenCache.deleteChat(identity);
}

/** Called on epic deletion or loss of access. */
export function evictActivityGroupOpenStoresForEpic(epicId: string): void {
  durableActivityGroupOpenCache.deleteEpic(epicId);
}
