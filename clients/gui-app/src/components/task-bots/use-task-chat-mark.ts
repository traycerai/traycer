import { use, useCallback, useSyncExternalStore } from "react";
import type {
  ChatAppearance,
  ChatAppearanceMark,
} from "@traycer/protocol/host/epic/chat-appearance";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  taskChatMarkKind,
  type TaskChatMarkState,
  type TaskChatTabIdentity,
} from "@/components/task-bots/task-chat-mark";
import { classifiableChat, settledTaskChatRole } from "@/lib/bots-in-tasks";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/**
 * The resolved mark for a chat of an open task, carrying a bot's saved
 * appearance so rendering needs no further store read.
 */
export type ResolvedTaskChatMark =
  | {
      readonly kind: "bot";
      readonly chatId: string;
      readonly appearance: ChatAppearance | null;
    }
  | { readonly kind: "thread" }
  | { readonly kind: "agent" };

const THREAD_MARK: ResolvedTaskChatMark = { kind: "thread" };
const AGENT_MARK: ResolvedTaskChatMark = { kind: "agent" };

function resolveTaskChatMark(
  state: TaskChatMarkState,
  chat: TaskChatTabIdentity,
): ResolvedTaskChatMark | null {
  const kind = taskChatMarkKind(state, chat);
  if (kind === null) return null;
  if (kind === "thread") return THREAD_MARK;
  if (kind === "agent") return AGENT_MARK;
  return {
    kind: "bot",
    chatId: chat.chatId,
    appearance: chatRow(state.chats.byId, chat.chatId)?.appearance ?? null,
  };
}

function chatAppearancesEqual(
  a: ChatAppearance | null,
  b: ChatAppearance | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    chatAppearanceMarksEqual(a.mark, b.mark) &&
    a.color === b.color &&
    (a.eyewear ?? null) === (b.eyewear ?? null) &&
    (a.accessory ?? null) === (b.accessory ?? null) &&
    (a.createdColor ?? null) === (b.createdColor ?? null)
  );
}

function chatAppearanceMarksEqual(
  a: ChatAppearanceMark | null,
  b: ChatAppearanceMark | null,
): boolean {
  return a === b || (a !== null && b !== null && a.shape === b.shape);
}

function resolvedTaskChatMarksEqual(
  a: ResolvedTaskChatMark | null,
  b: ResolvedTaskChatMark | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (a.kind !== b.kind) return false;
  if (a.kind === "bot" && b.kind === "bot") {
    return (
      a.chatId === b.chatId && chatAppearancesEqual(a.appearance, b.appearance)
    );
  }
  return true;
}

function chatMarkKey(
  chatId: string,
  ownerUserId: string | null,
  hostId: string | null,
): string {
  return JSON.stringify([chatId, ownerUserId, hostId]);
}

type OpenEpicStore = OpenEpicStoreHandle["store"];

/**
 * A task bot's host and saved mascot appearance, read in bulk by whole-floor
 * surfaces such as the office canvas so they share one store subscription.
 */
export interface TaskBotAppearanceEntry {
  readonly hostId: string | null;
  readonly appearance: ChatAppearance | null;
}

const EMPTY_BOT_APPEARANCES: ReadonlyMap<string, TaskBotAppearanceEntry> =
  new Map();

function resolveTaskBotAppearances(
  state: TaskChatMarkState,
): ReadonlyMap<string, TaskBotAppearanceEntry> {
  const chats = Object.values(state.chats.byId);
  if (chats.length === 0) return EMPTY_BOT_APPEARANCES;
  const census = taskChatCensus(state);
  const result = new Map<string, TaskBotAppearanceEntry>();
  for (const chat of chats) {
    if (settledTaskChatRole(classifiableChat(chat), census) !== "bot") {
      continue;
    }
    result.set(chat.id, {
      hostId: chat.hostId,
      appearance: chat.appearance ?? null,
    });
  }
  return result.size === 0 ? EMPTY_BOT_APPEARANCES : result;
}

function botAppearanceMapsEqual(
  a: ReadonlyMap<string, TaskBotAppearanceEntry>,
  b: ReadonlyMap<string, TaskBotAppearanceEntry>,
): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [id, entry] of a) {
    const other = b.get(id);
    if (other === undefined) return false;
    if (
      entry.hostId !== other.hostId ||
      !chatAppearancesEqual(entry.appearance, other.appearance)
    ) {
      return false;
    }
  }
  return true;
}

interface ObservedChatMarkEntry {
  readonly chat: TaskChatTabIdentity;
  mark: ResolvedTaskChatMark | null;
  readonly listeners: Set<() => void>;
}

interface SharedStoreMarkObserver {
  readonly byKey: Map<string, ObservedChatMarkEntry>;
  readonly previewByKey: Map<string, ResolvedTaskChatMark | null>;
  botMap: ReadonlyMap<string, TaskBotAppearanceEntry> | null;
  previewBotMap: ReadonlyMap<string, TaskBotAppearanceEntry> | null;
  readonly botMapListeners: Set<() => void>;
  lastChats: OpenEpicState["chats"] | undefined;
  lastArtifacts: OpenEpicState["artifacts"] | undefined;
  lastDeletedArtifacts: OpenEpicState["deletedArtifacts"] | undefined;
  lastChatMigration: OpenEpicState["chatMigration"] | undefined;
  previewChats: OpenEpicState["chats"] | undefined;
  previewArtifacts: OpenEpicState["artifacts"] | undefined;
  previewDeletedArtifacts: OpenEpicState["deletedArtifacts"] | undefined;
  previewChatMigration: OpenEpicState["chatMigration"] | undefined;
  unsubscribe: (() => void) | null;
}

/**
 * One store listener shared across every mark and bulk bot-appearance reader
 * on an open task store. Unrelated state updates skip resolution in O(1) by
 * comparing the four slices `taskChatMarkKind` reads; relevant updates notify
 * only readers whose resolved kind or saved appearance actually changed.
 */
const STORE_MARK_OBSERVERS = new WeakMap<
  OpenEpicStore,
  SharedStoreMarkObserver
>();

function storeObserverFor(store: OpenEpicStore): SharedStoreMarkObserver {
  let observer = STORE_MARK_OBSERVERS.get(store);
  if (observer === undefined) {
    observer = {
      byKey: new Map(),
      previewByKey: new Map(),
      botMap: null,
      previewBotMap: null,
      botMapListeners: new Set(),
      lastChats: undefined,
      lastArtifacts: undefined,
      lastDeletedArtifacts: undefined,
      lastChatMigration: undefined,
      previewChats: undefined,
      previewArtifacts: undefined,
      previewDeletedArtifacts: undefined,
      previewChatMigration: undefined,
      unsubscribe: null,
    };
    STORE_MARK_OBSERVERS.set(store, observer);
  }
  return observer;
}

function syncPreviewSlices(
  observer: SharedStoreMarkObserver,
  state: OpenEpicState,
): void {
  if (
    observer.previewChats === state.chats &&
    observer.previewArtifacts === state.artifacts &&
    observer.previewDeletedArtifacts === state.deletedArtifacts &&
    observer.previewChatMigration === state.chatMigration
  ) {
    return;
  }
  observer.previewByKey.clear();
  observer.previewBotMap = null;
  observer.previewChats = state.chats;
  observer.previewArtifacts = state.artifacts;
  observer.previewDeletedArtifacts = state.deletedArtifacts;
  observer.previewChatMigration = state.chatMigration;
}

function ensureStoreObserverSubscribed(
  store: OpenEpicStore,
  observer: SharedStoreMarkObserver,
): void {
  if (observer.unsubscribe !== null) return;
  const initial = store.getState();
  observer.lastChats = initial.chats;
  observer.lastArtifacts = initial.artifacts;
  observer.lastDeletedArtifacts = initial.deletedArtifacts;
  observer.lastChatMigration = initial.chatMigration;
  observer.unsubscribe = store.subscribe(() => {
    const next = store.getState();
    if (
      next.chats === observer.lastChats &&
      next.artifacts === observer.lastArtifacts &&
      next.deletedArtifacts === observer.lastDeletedArtifacts &&
      next.chatMigration === observer.lastChatMigration
    ) {
      return;
    }
    observer.lastChats = next.chats;
    observer.lastArtifacts = next.artifacts;
    observer.lastDeletedArtifacts = next.deletedArtifacts;
    observer.lastChatMigration = next.chatMigration;
    for (const watched of Array.from(observer.byKey.values())) {
      const resolved = resolveTaskChatMark(next, watched.chat);
      if (resolvedTaskChatMarksEqual(watched.mark, resolved)) continue;
      watched.mark = resolved;
      for (const notify of Array.from(watched.listeners)) {
        notify();
      }
    }
    if (observer.botMapListeners.size > 0) {
      const nextBotMap = resolveTaskBotAppearances(next);
      if (
        observer.botMap === null ||
        !botAppearanceMapsEqual(observer.botMap, nextBotMap)
      ) {
        observer.botMap = nextBotMap;
        for (const notify of Array.from(observer.botMapListeners)) {
          notify();
        }
      }
    }
  });
}

function releaseStoreObserverIfIdle(observer: SharedStoreMarkObserver): void {
  if (
    observer.byKey.size > 0 ||
    observer.botMapListeners.size > 0 ||
    observer.unsubscribe === null
  ) {
    return;
  }
  const stop = observer.unsubscribe;
  observer.unsubscribe = null;
  observer.botMap = null;
  observer.previewBotMap = null;
  observer.lastChats = undefined;
  observer.lastArtifacts = undefined;
  observer.lastDeletedArtifacts = undefined;
  observer.lastChatMigration = undefined;
  observer.previewByKey.clear();
  observer.previewChats = undefined;
  observer.previewArtifacts = undefined;
  observer.previewDeletedArtifacts = undefined;
  observer.previewChatMigration = undefined;
  stop();
}

function readStoreChatMark(
  store: OpenEpicStore,
  key: string,
  chat: TaskChatTabIdentity,
): ResolvedTaskChatMark | null {
  const observer = storeObserverFor(store);
  const entry = observer.byKey.get(key);
  if (entry !== undefined) return entry.mark;
  const state = store.getState();
  syncPreviewSlices(observer, state);
  if (observer.previewByKey.has(key)) {
    return observer.previewByKey.get(key) ?? null;
  }
  const resolved = resolveTaskChatMark(state, chat);
  observer.previewByKey.set(key, resolved);
  return resolved;
}

function subscribeStoreChatMark(
  store: OpenEpicStore,
  key: string,
  chat: TaskChatTabIdentity,
  listener: () => void,
): () => void {
  const observer = storeObserverFor(store);
  let entry = observer.byKey.get(key);
  if (entry === undefined) {
    const state = store.getState();
    const previewValid =
      observer.previewChats === state.chats &&
      observer.previewArtifacts === state.artifacts &&
      observer.previewDeletedArtifacts === state.deletedArtifacts &&
      observer.previewChatMigration === state.chatMigration;
    const mark =
      previewValid && observer.previewByKey.has(key)
        ? (observer.previewByKey.get(key) ?? null)
        : resolveTaskChatMark(state, chat);
    observer.previewByKey.delete(key);
    entry = { chat, mark, listeners: new Set() };
    observer.byKey.set(key, entry);
  }
  entry.listeners.add(listener);
  ensureStoreObserverSubscribed(store, observer);
  return () => {
    const current = observer.byKey.get(key);
    if (current === undefined) return;
    current.listeners.delete(listener);
    if (current.listeners.size === 0) {
      observer.byKey.delete(key);
    }
    releaseStoreObserverIfIdle(observer);
  };
}

function readStoreBotAppearances(
  store: OpenEpicStore,
): ReadonlyMap<string, TaskBotAppearanceEntry> {
  const observer = storeObserverFor(store);
  if (observer.botMap !== null) return observer.botMap;
  const state = store.getState();
  syncPreviewSlices(observer, state);
  if (observer.previewBotMap === null) {
    observer.previewBotMap = resolveTaskBotAppearances(state);
  }
  return observer.previewBotMap;
}

function subscribeStoreBotAppearances(
  store: OpenEpicStore,
  listener: () => void,
): () => void {
  const observer = storeObserverFor(store);
  if (observer.botMap === null) {
    const state = store.getState();
    const previewValid =
      observer.previewChats === state.chats &&
      observer.previewArtifacts === state.artifacts &&
      observer.previewDeletedArtifacts === state.deletedArtifacts &&
      observer.previewChatMigration === state.chatMigration;
    observer.botMap =
      previewValid && observer.previewBotMap !== null
        ? observer.previewBotMap
        : resolveTaskBotAppearances(state);
    observer.previewBotMap = null;
  }
  observer.botMapListeners.add(listener);
  ensureStoreObserverSubscribed(store, observer);
  return () => {
    observer.botMapListeners.delete(listener);
    if (observer.botMapListeners.size === 0) {
      observer.botMap = null;
    }
    releaseStoreObserverIfIdle(observer);
  };
}

function readEmptyBotAppearances(): ReadonlyMap<
  string,
  TaskBotAppearanceEntry
> {
  return EMPTY_BOT_APPEARANCES;
}

/**
 * Every bot in the surrounding open task with its saved mascot appearance,
 * sharing the open task store's single mark observer (zero per-row listeners).
 * Threads and workers are omitted; outside an open task, returns a stable
 * empty map.
 */
export function useTaskBotAppearances(): ReadonlyMap<
  string,
  TaskBotAppearanceEntry
> {
  const handle = useMaybeOpenEpicHandle();
  const store = handle === null ? null : handle.store;
  const subscribe = useCallback(
    (onChange: () => void) =>
      store === null
        ? noopSubscribe()
        : subscribeStoreBotAppearances(store, onChange),
    [store],
  );
  const read = useCallback(
    () =>
      store === null ? EMPTY_BOT_APPEARANCES : readStoreBotAppearances(store),
    [store],
  );
  return useSyncExternalStore(
    store === null ? noopSubscribe : subscribe,
    store === null ? readEmptyBotAppearances : read,
    readEmptyBotAppearances,
  );
}

function readNullMark(): ResolvedTaskChatMark | null {
  return null;
}

/**
 * The resolved mark (kind and bot appearance) for `chat` in `handle`, sharing
 * one store listener per open task store across all readers.
 */
export function useResolvedTaskChatMark(
  handle: OpenEpicStoreHandle | null,
  chat: TaskChatTabIdentity,
): ResolvedTaskChatMark | null {
  const store = handle === null ? null : handle.store;
  const { chatId, ownerUserId, hostId } = chat;
  const key = chatMarkKey(chatId, ownerUserId, hostId);
  const subscribe = useCallback(
    (onChange: () => void) =>
      store === null
        ? noopSubscribe()
        : subscribeStoreChatMark(
            store,
            key,
            { chatId, ownerUserId, hostId },
            onChange,
          ),
    [store, key, chatId, ownerUserId, hostId],
  );
  const read = useCallback(
    () =>
      store === null
        ? null
        : readStoreChatMark(store, key, { chatId, ownerUserId, hostId }),
    [store, key, chatId, ownerUserId, hostId],
  );
  return useSyncExternalStore(
    store === null ? noopSubscribe : subscribe,
    store === null ? readNullMark : read,
    readNullMark,
  );
}

interface ForeignTaskEntry {
  handle: OpenEpicStoreHandle | null;
  readonly listeners: Set<() => void>;
}

interface SharedRegistryObserver {
  readonly byEpic: Map<string, ForeignTaskEntry>;
  unsubscribe: (() => void) | null;
}

/**
 * One registry listener shared across every mark watching a foreign task,
 * keyed by registry instance so test registries stay isolated. Each registry
 * emission peeks each watched task once and notifies its marks only when that
 * task's handle opens, closes, or is replaced.
 */
const REGISTRY_OBSERVERS = new WeakMap<
  OpenEpicSessionRegistry,
  SharedRegistryObserver
>();

function observerFor(
  registry: OpenEpicSessionRegistry,
): SharedRegistryObserver {
  let observer = REGISTRY_OBSERVERS.get(registry);
  if (observer === undefined) {
    observer = { byEpic: new Map(), unsubscribe: null };
    REGISTRY_OBSERVERS.set(registry, observer);
  }
  return observer;
}

function subscribeForeignTaskHandle(
  epicId: string,
  listener: () => void,
): () => void {
  const registry = getOpenEpicRegistry();
  const observer = observerFor(registry);
  let entry = observer.byEpic.get(epicId);
  if (entry === undefined) {
    entry = {
      handle: registry.peek(epicId),
      listeners: new Set(),
    };
    observer.byEpic.set(epicId, entry);
  }
  entry.listeners.add(listener);
  if (observer.unsubscribe === null) {
    observer.unsubscribe = registry.subscribe(() => {
      for (const [watchedId, watched] of Array.from(
        observer.byEpic.entries(),
      )) {
        const next = registry.peek(watchedId);
        if (next === watched.handle) continue;
        watched.handle = next;
        for (const notify of Array.from(watched.listeners)) {
          notify();
        }
      }
    });
  }
  return () => {
    const current = observer.byEpic.get(epicId);
    if (current === undefined) return;
    current.listeners.delete(listener);
    if (current.listeners.size === 0) {
      observer.byEpic.delete(epicId);
    }
    if (observer.byEpic.size === 0 && observer.unsubscribe !== null) {
      const stop = observer.unsubscribe;
      observer.unsubscribe = null;
      stop();
    }
  };
}

function noopSubscribe(): () => void {
  return () => undefined;
}

function readNullHandle(): OpenEpicStoreHandle | null {
  return null;
}

/**
 * The live session of task `epicId` in this window, or `null`. Registers no
 * listener when `epicId` is `null`; multiple readers for the same foreign
 * task share one registry subscription and one peek per emission.
 */
export function useOpenTaskHandle(
  epicId: string | null,
): OpenEpicStoreHandle | null {
  const subscribe = useCallback(
    (onChange: () => void) =>
      epicId === null
        ? noopSubscribe()
        : subscribeForeignTaskHandle(epicId, onChange),
    [epicId],
  );
  const read = useCallback(() => {
    if (epicId === null) return null;
    const registry = getOpenEpicRegistry();
    const entry = REGISTRY_OBSERVERS.get(registry)?.byEpic.get(epicId);
    return entry === undefined ? registry.peek(epicId) : entry.handle;
  }, [epicId]);
  return useSyncExternalStore(
    epicId === null ? noopSubscribe : subscribe,
    epicId === null ? readNullHandle : read,
    readNullHandle,
  );
}

/**
 * The live session of task `epicId`: the surrounding `EpicSessionContext`
 * without a registry subscription when `epicId` matches it, else the shared
 * foreign-task handle.
 */
export function useOpenTaskSessionHandle(
  epicId: string | null,
): OpenEpicStoreHandle | null {
  const current = use(EpicSessionContext);
  const sameCurrent =
    epicId !== null && current !== null && current.epicId === epicId;
  const registered = useOpenTaskHandle(sameCurrent ? null : epicId);
  return sameCurrent ? current : registered;
}
