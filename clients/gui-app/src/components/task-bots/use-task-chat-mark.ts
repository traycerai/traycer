import { use, useCallback, useSyncExternalStore } from "react";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import type {
  ChatAppearance,
  ChatAppearanceMark,
} from "@traycer/protocol/host/epic/chat-appearance";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  sameTaskChatHost,
  taskChatMarkKind,
  type TaskChatMarkState,
  type TaskChatTabIdentity,
} from "@/components/task-bots/task-chat-mark";
import {
  classifiableChat,
  settledTaskChatRole,
  type TaskChatCensus,
} from "@/lib/bots-in-tasks";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import {
  getChatLiveMove,
  subscribeChatLiveMoves,
} from "@/lib/chats/chat-live-move-state";
import {
  findCachedCloudChatRowForHost,
  isConcreteChatHostId,
  matchesCloudChatTaskQueryKey,
} from "@/lib/chats/chat-tab-ownership";
import { cloudRowIsViewersOwn } from "@/lib/chats/unified-chat-list";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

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
  lastCensus: TaskChatCensus | undefined;
  previewChats: OpenEpicState["chats"] | undefined;
  previewCensus: TaskChatCensus | undefined;
  unsubscribe: (() => void) | null;
}

/**
 * One store listener shared across every mark and bulk bot-appearance reader
 * on an open task store. The chat slice and shared census identify when
 * to resolve again. Only readers whose kind or saved appearance changes
 * receive a notification.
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
      lastCensus: undefined,
      previewChats: undefined,
      previewCensus: undefined,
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
  const census = taskChatCensus(state);
  if (
    observer.previewChats === state.chats &&
    observer.previewCensus === census
  ) {
    return;
  }
  observer.previewByKey.clear();
  observer.previewBotMap = null;
  observer.previewChats = state.chats;
  observer.previewCensus = census;
}

function ensureStoreObserverSubscribed(
  store: OpenEpicStore,
  observer: SharedStoreMarkObserver,
): void {
  if (observer.unsubscribe !== null) return;
  const initial = store.getState();
  observer.lastChats = initial.chats;
  observer.lastCensus = taskChatCensus(initial);
  observer.unsubscribe = store.subscribe(() => {
    const next = store.getState();
    const census = taskChatCensus(next);
    if (next.chats === observer.lastChats && census === observer.lastCensus) {
      return;
    }
    observer.lastChats = next.chats;
    observer.lastCensus = census;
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
  observer.lastCensus = undefined;
  observer.previewByKey.clear();
  observer.previewChats = undefined;
  observer.previewCensus = undefined;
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
    syncPreviewSlices(observer, state);
    const mark = observer.previewByKey.has(key)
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
    syncPreviewSlices(observer, state);
    observer.botMap =
      observer.previewBotMap !== null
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

function resolveCloudRowTaskChatMark(
  state: OpenEpicState,
  chatId: string,
  cloudRow: CloudChatSummaryV16,
): ResolvedTaskChatMark | null {
  if (cloudRow.chatKind === "bot") {
    return { kind: "bot", chatId, appearance: null };
  }
  if (cloudRow.chatKind === "thread" || cloudRow.threadOf !== undefined) {
    return THREAD_MARK;
  }
  if (cloudRow.chatKind === "agent") {
    return AGENT_MARK;
  }
  if (cloudRow.parentChatId === null) {
    return { kind: "bot", chatId, appearance: null };
  }
  // A parent that is not one of the task's chats (an artifact, or a chat not
  // held) gives no mark; the observers watch chats and the census, not artifacts.
  if (Object.hasOwn(state.chats.byId, cloudRow.parentChatId)) {
    return AGENT_MARK;
  }
  return null;
}

/**
 * Whether the task's `record` is the chat that moved, not a clone or a
 * collaborator's chat sharing its id.
 */
function recordIsMovedChat(input: {
  readonly record: ChatProjection;
  readonly chat: TaskChatTabIdentity;
  readonly cloudRow: CloudChatSummaryV16 | null;
  readonly sourceHostId: string | null;
}): boolean {
  const { record, chat, cloudRow, sourceHostId } = input;
  if (chat.ownerUserId !== null && record.userId !== chat.ownerUserId) {
    return false;
  }
  if (cloudRow === null) {
    return sameTaskChatHost(sourceHostId, record.hostId);
  }
  return (
    record.userId === null ||
    record.userId === cloudRow.identity.ownerUserId ||
    (cloudRowIsViewersOwn(cloudRow) && record.ownedByViewer)
  );
}

/** The mark of the task's own record, read on the host that record names. */
function recordedTaskChatMark(
  state: OpenEpicState,
  chat: TaskChatTabIdentity,
  record: ChatProjection,
): ResolvedTaskChatMark | null {
  const kind = taskChatMarkKind(state, { ...chat, hostId: record.hostId });
  if (kind === null) return null;
  if (kind === "thread") return THREAD_MARK;
  if (kind === "agent") return AGENT_MARK;
  return {
    kind: "bot",
    chatId: chat.chatId,
    appearance: record.appearance ?? null,
  };
}

/**
 * Resolves a task chat mark when the tab's bound host differs from the task
 * session's local projection (e.g. a bot moved to another computer while the
 * epic session still holds its pre-move record on the old host).
 *
 * Only resolves when an active live move or cached `epic.listCloudChats` row
 * positively confirms `chat.hostId` as the bot's current owning host, so an
 * unrelated clone on another host still falls back to `null`.
 */
function resolveMovedTaskChatMark(
  handle: OpenEpicStoreHandle,
  queryClient: QueryClient | null,
  chat: TaskChatTabIdentity,
): ResolvedTaskChatMark | null {
  const hostId = chat.hostId;
  if (!isConcreteChatHostId(hostId)) return null;
  const liveMove = getChatLiveMove(handle.epicId, chat.chatId);
  const liveMoveMatches =
    liveMove?.phase === "moving" && liveMove.targetHostId === hostId;
  const viewerUserId = useAuthStore.getState().profile?.userId ?? null;
  const cloudRow =
    queryClient === null
      ? null
      : findCachedCloudChatRowForHost({
          queryClient,
          epicId: handle.epicId,
          chatId: chat.chatId,
          hostId,
          ownerUserId: chat.ownerUserId,
          viewerUserId,
        });
  if (!liveMoveMatches && cloudRow === null) return null;

  const state = handle.store.getState();
  const record = chatRow(state.chats.byId, chat.chatId);
  if (
    record !== null &&
    recordIsMovedChat({
      record,
      chat,
      cloudRow,
      sourceHostId: liveMove?.sourceHostId ?? null,
    })
  ) {
    return recordedTaskChatMark(state, chat, record);
  }
  return cloudRow === null
    ? null
    : resolveCloudRowTaskChatMark(state, chat.chatId, cloudRow);
}

interface ObservedMovedMarkEntry {
  readonly chat: TaskChatTabIdentity;
  readonly queryClient: QueryClient | null;
  mark: ResolvedTaskChatMark | null;
  readonly listeners: Set<() => void>;
}

interface SharedMovedMarkObserver {
  readonly byKey: Map<string, ObservedMovedMarkEntry>;
  readonly previewByKey: Map<string, ResolvedTaskChatMark | null>;
  readonly queryWatchers: Map<
    QueryClient,
    { count: number; unsubscribe: () => void }
  >;
  lastChats: OpenEpicState["chats"] | undefined;
  lastCensus: TaskChatCensus | undefined;
  stopStore: (() => void) | null;
  stopLiveMoves: (() => void) | null;
}

const MOVED_MARK_OBSERVERS = new WeakMap<
  OpenEpicStore,
  SharedMovedMarkObserver
>();

function movedMarkObserverFor(store: OpenEpicStore): SharedMovedMarkObserver {
  let observer = MOVED_MARK_OBSERVERS.get(store);
  if (observer === undefined) {
    observer = {
      byKey: new Map(),
      previewByKey: new Map(),
      queryWatchers: new Map(),
      lastChats: undefined,
      lastCensus: undefined,
      stopStore: null,
      stopLiveMoves: null,
    };
    MOVED_MARK_OBSERVERS.set(store, observer);
  }
  return observer;
}

function recomputeMovedMarks(
  handle: OpenEpicStoreHandle,
  observer: SharedMovedMarkObserver,
): void {
  observer.previewByKey.clear();
  for (const watched of Array.from(observer.byKey.values())) {
    const resolved = resolveMovedTaskChatMark(
      handle,
      watched.queryClient,
      watched.chat,
    );
    if (resolvedTaskChatMarksEqual(watched.mark, resolved)) continue;
    watched.mark = resolved;
    for (const notify of Array.from(watched.listeners)) {
      notify();
    }
  }
}

function attachMovedMarkWatchers(
  handle: OpenEpicStoreHandle,
  observer: SharedMovedMarkObserver,
  queryClient: QueryClient | null,
): void {
  if (observer.stopStore === null) {
    const initial = handle.store.getState();
    observer.lastChats = initial.chats;
    observer.lastCensus = taskChatCensus(initial);
    observer.stopStore = handle.store.subscribe(() => {
      const next = handle.store.getState();
      const census = taskChatCensus(next);
      if (next.chats === observer.lastChats && census === observer.lastCensus) {
        return;
      }
      observer.lastChats = next.chats;
      observer.lastCensus = census;
      recomputeMovedMarks(handle, observer);
    });
  }
  if (observer.stopLiveMoves === null) {
    observer.stopLiveMoves = subscribeChatLiveMoves(() => {
      recomputeMovedMarks(handle, observer);
    });
  }
  if (queryClient !== null) {
    const existing = observer.queryWatchers.get(queryClient);
    if (existing !== undefined) {
      existing.count += 1;
    } else {
      const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
        if (
          event.type !== "added" &&
          event.type !== "updated" &&
          event.type !== "removed"
        ) {
          return;
        }
        // The cache's queries are untyped, so their keys are `any`.
        const queryKey: unknown = event.query.queryKey;
        if (
          !Array.isArray(queryKey) ||
          !matchesCloudChatTaskQueryKey(queryKey, handle.epicId, "")
        ) {
          return;
        }
        recomputeMovedMarks(handle, observer);
      });
      observer.queryWatchers.set(queryClient, { count: 1, unsubscribe });
    }
  }
}

function detachMovedMarkWatchers(
  observer: SharedMovedMarkObserver,
  queryClient: QueryClient | null,
): void {
  if (queryClient !== null) {
    const watcher = observer.queryWatchers.get(queryClient);
    if (watcher !== undefined) {
      watcher.count -= 1;
      if (watcher.count <= 0) {
        observer.queryWatchers.delete(queryClient);
        watcher.unsubscribe();
      }
    }
  }
  if (observer.byKey.size > 0) return;
  observer.stopStore?.();
  observer.stopStore = null;
  observer.stopLiveMoves?.();
  observer.stopLiveMoves = null;
  observer.lastChats = undefined;
  observer.lastCensus = undefined;
  observer.previewByKey.clear();
}

function readMovedStoreChatMark(
  handle: OpenEpicStoreHandle,
  queryClient: QueryClient | null,
  chat: TaskChatTabIdentity,
): ResolvedTaskChatMark | null {
  const key = chatMarkKey(chat.chatId, chat.ownerUserId, chat.hostId);
  const observer = movedMarkObserverFor(handle.store);
  const entry = observer.byKey.get(key);
  if (entry !== undefined) return entry.mark;
  const resolved = resolveMovedTaskChatMark(handle, queryClient, chat);
  const previous = observer.previewByKey.get(key);
  if (
    previous !== undefined &&
    resolvedTaskChatMarksEqual(previous, resolved)
  ) {
    return previous;
  }
  observer.previewByKey.set(key, resolved);
  return resolved;
}

function subscribeMovedStoreChatMark(
  handle: OpenEpicStoreHandle,
  queryClient: QueryClient | null,
  chat: TaskChatTabIdentity,
  listener: () => void,
): () => void {
  const key = chatMarkKey(chat.chatId, chat.ownerUserId, chat.hostId);
  const observer = movedMarkObserverFor(handle.store);
  let entry = observer.byKey.get(key);
  if (entry === undefined) {
    const mark = resolveMovedTaskChatMark(handle, queryClient, chat);
    observer.previewByKey.delete(key);
    entry = { chat, queryClient, mark, listeners: new Set() };
    observer.byKey.set(key, entry);
    attachMovedMarkWatchers(handle, observer, queryClient);
  }
  entry.listeners.add(listener);
  return () => {
    const current = observer.byKey.get(key);
    if (current === undefined) return;
    current.listeners.delete(listener);
    if (current.listeners.size === 0) {
      observer.byKey.delete(key);
      detachMovedMarkWatchers(observer, current.queryClient);
    }
  };
}

function useMovedTaskChatMark(
  handle: OpenEpicStoreHandle | null,
  chat: TaskChatTabIdentity,
  enabled: boolean,
): ResolvedTaskChatMark | null {
  const queryClient = use(QueryClientContext) ?? null;
  const { chatId, ownerUserId, hostId } = chat;
  const active = enabled && handle !== null && isConcreteChatHostId(hostId);
  const subscribe = useCallback(
    (onChange: () => void) =>
      active
        ? subscribeMovedStoreChatMark(
            handle,
            queryClient,
            { chatId, ownerUserId, hostId },
            onChange,
          )
        : noopSubscribe(),
    [active, handle, queryClient, chatId, ownerUserId, hostId],
  );
  const read = useCallback(
    () =>
      active
        ? readMovedStoreChatMark(handle, queryClient, {
            chatId,
            ownerUserId,
            hostId,
          })
        : null,
    [active, handle, queryClient, chatId, ownerUserId, hostId],
  );
  return useSyncExternalStore(
    active ? subscribe : noopSubscribe,
    active ? read : readNullMark,
    readNullMark,
  );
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
  const directMark = useSyncExternalStore(
    store === null ? noopSubscribe : subscribe,
    store === null ? readNullMark : read,
    readNullMark,
  );
  const movedMark = useMovedTaskChatMark(handle, chat, directMark === null);
  return directMark ?? movedMark;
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
