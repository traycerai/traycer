import {
  use,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useSyncExternalStore,
} from "react";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import type {
  ChatAppearance,
  ChatAppearanceMark,
} from "@traycer/protocol/host/epic/chat-appearance";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useHoldChatForSession } from "@/hooks/chats/use-chat-lookups";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  sameTaskChatHost,
  taskChatMarkKind,
  type TaskChatMarkKind,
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
  makeBotAndThreadReader,
  type BotAndThreadReader,
} from "@/lib/bots-in-tasks/bot-and-thread-reader";
import { spritesEqual } from "@/lib/task-bots/sprite-sheet";
import {
  getChatLiveMove,
  subscribeChatLiveMoves,
} from "@/lib/chats/chat-live-move-state";
import {
  findCachedCloudChatRowForHost,
  isConcreteChatHostId,
} from "@/lib/chats/chat-tab-ownership";
import {
  matchesCloudChatTaskQueryKey,
  readCachedCloudChatsForTask,
} from "@/lib/chats/cloud-chat-list-cache";
import { cloudRowIsViewersOwn } from "@/lib/chats/unified-chat-list";
import {
  EpicSessionContext,
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import { saveChatTileMark } from "@/stores/epics/canvas/store";
import type { ChatTileMark } from "@/stores/epics/canvas/tile-schema/chat-tile-mark";
import {
  isChatTabTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { chatRetractionReason } from "@/stores/epics/open-epic/chat-retraction";
import {
  drawsChatsAhead,
  taskAsDrawn,
} from "@/stores/epics/open-epic/chats-ahead";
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

interface ChatMarkAnswer {
  readonly mark: ResolvedTaskChatMark | null;
  /**
   * Whether nothing is still to come. A bot is unsettled while its look is
   * only unstated: a cloud row carries none, and a row from before the record
   * list may lack it. No mark is unsettled until the lists have answered.
   */
  readonly settled: boolean;
}

const NOT_ANSWERED: ChatMarkAnswer = { mark: null, settled: false };
const NO_MARK: ChatMarkAnswer = { mark: null, settled: true };
const THREAD_ANSWER: ChatMarkAnswer = { mark: THREAD_MARK, settled: true };
const AGENT_ANSWER: ChatMarkAnswer = { mark: AGENT_MARK, settled: true };

function recordAnswer(
  state: OpenEpicState,
  kind: TaskChatMarkKind,
  record: ChatProjection,
): ChatMarkAnswer {
  if (kind === "thread") return THREAD_ANSWER;
  if (kind === "agent") return AGENT_ANSWER;
  return {
    mark: {
      kind: "bot",
      chatId: record.id,
      appearance: record.appearance ?? null,
    },
    settled:
      record.appearance !== undefined || state.chatRecordListAuthoritative,
  };
}

function resolveTaskChatMark(
  state: OpenEpicState,
  chat: TaskChatTabIdentity,
): ChatMarkAnswer {
  const kind = taskChatMarkKind(state, chat);
  const record = chatRow(state.chats.byId, chat.chatId);
  // Another list may still name the chat, so this one never settles on none.
  if (kind === null || record === null) return NOT_ANSWERED;
  return recordAnswer(state, kind, record);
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
    (a.createdColor ?? null) === (b.createdColor ?? null) &&
    spritesEqual(a.sprite, b.sprite)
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

function chatMarkAnswersEqual(a: ChatMarkAnswer, b: ChatMarkAnswer): boolean {
  return a.settled === b.settled && resolvedTaskChatMarksEqual(a.mark, b.mark);
}

/**
 * The mark `answer` gives a reader that remembers `remembered`, `null` once it
 * is settled that the remembered chat has none, or `undefined` while the
 * answer decides nothing. A bot whose look is unstated keeps the remembered
 * one.
 */
function answeredMark(
  answer: ChatMarkAnswer,
  remembered: ResolvedTaskChatMark | null,
): ResolvedTaskChatMark | null | undefined {
  const { mark, settled } = answer;
  if (mark === null) {
    return settled && remembered !== null ? null : undefined;
  }
  const keepsRemembered = settled
    ? resolvedTaskChatMarksEqual(mark, remembered)
    : remembered?.kind === mark.kind;
  return keepsRemembered ? remembered : mark;
}

/**
 * Gives a watched chat its new answer and tells its readers. An equal mark
 * keeps its object, so an answer that only settles renders no reader again.
 */
function updateWatchedAnswer(
  watched: ObservedChatMarkEntry | ObservedMovedMarkEntry,
  next: ChatMarkAnswer,
): void {
  const { mark, settled } = watched.answer;
  const drawsTheSame = resolvedTaskChatMarksEqual(mark, next.mark);
  if (drawsTheSame && settled === next.settled) return;
  watched.answer = drawsTheSame ? { mark, settled: next.settled } : next;
  for (const notify of Array.from(watched.listeners)) {
    notify();
  }
}

type ChatMarkInputs = Pick<
  OpenEpicState,
  "chats" | "chatRecordListAuthoritative" | "chatRetractions"
> & { readonly census: TaskChatCensus };

function chatMarkInputs(state: OpenEpicState): ChatMarkInputs {
  return {
    chats: state.chats,
    chatRecordListAuthoritative: state.chatRecordListAuthoritative,
    chatRetractions: state.chatRetractions,
    census: taskChatCensus(state),
  };
}

function sameChatMarkInputs(
  a: ChatMarkInputs | null,
  b: ChatMarkInputs,
): boolean {
  return (
    a !== null &&
    a.chats === b.chats &&
    a.chatRecordListAuthoritative === b.chatRecordListAuthoritative &&
    a.chatRetractions === b.chatRetractions &&
    a.census === b.census
  );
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
  readBotsAndThreads: BotAndThreadReader,
): ReadonlyMap<string, TaskBotAppearanceEntry> {
  const chats = readBotsAndThreads(state);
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
  answer: ChatMarkAnswer;
  readonly listeners: Set<() => void>;
}

interface SharedStoreMarkObserver {
  readonly byKey: Map<string, ObservedChatMarkEntry>;
  readonly previewByKey: Map<string, ChatMarkAnswer>;
  botMap: ReadonlyMap<string, TaskBotAppearanceEntry> | null;
  previewBotMap: ReadonlyMap<string, TaskBotAppearanceEntry> | null;
  readonly botMapListeners: Set<() => void>;
  /**
   * The chats that can be a bot, kept apart from a task's many workers. It
   * holds every chat's place in the list, so it goes with its last reader.
   */
  readBotsAndThreads: BotAndThreadReader | null;
  last: ChatMarkInputs | null;
  preview: ChatMarkInputs | null;
  unsubscribe: (() => void) | null;
}

/**
 * One store listener shared across every mark and bulk bot-appearance reader
 * on an open task store. The {@link ChatMarkInputs} identify when to resolve
 * again. Only readers whose answer changes receive a notification.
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
      readBotsAndThreads: null,
      last: null,
      preview: null,
      unsubscribe: null,
    };
    STORE_MARK_OBSERVERS.set(store, observer);
  }
  return observer;
}

function resolveObservedAppearances(
  observer: SharedStoreMarkObserver,
  state: OpenEpicState,
): ReadonlyMap<string, TaskBotAppearanceEntry> {
  observer.readBotsAndThreads ??= makeBotAndThreadReader("infer");
  return resolveTaskBotAppearances(state, observer.readBotsAndThreads);
}

function dropAppearances(observer: SharedStoreMarkObserver): void {
  observer.botMap = null;
  observer.previewBotMap = null;
  observer.readBotsAndThreads = null;
}

function syncPreviewSlices(
  observer: SharedStoreMarkObserver,
  state: OpenEpicState,
): void {
  const inputs = chatMarkInputs(state);
  if (sameChatMarkInputs(observer.preview, inputs)) return;
  observer.previewByKey.clear();
  observer.previewBotMap = null;
  observer.preview = inputs;
}

function ensureStoreObserverSubscribed(
  store: OpenEpicStore,
  observer: SharedStoreMarkObserver,
): void {
  if (observer.unsubscribe !== null) return;
  observer.last = chatMarkInputs(taskAsDrawn(store.getState()));
  observer.unsubscribe = store.subscribe(() => {
    const next = taskAsDrawn(store.getState());
    const inputs = chatMarkInputs(next);
    if (sameChatMarkInputs(observer.last, inputs)) return;
    observer.last = inputs;
    for (const watched of Array.from(observer.byKey.values())) {
      updateWatchedAnswer(watched, resolveTaskChatMark(next, watched.chat));
    }
    if (observer.botMapListeners.size > 0) {
      const nextBotMap = resolveObservedAppearances(observer, next);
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
  dropAppearances(observer);
  observer.last = null;
  observer.previewByKey.clear();
  observer.preview = null;
  stop();
}

function readStoreChatMark(
  store: OpenEpicStore,
  key: string,
  chat: TaskChatTabIdentity,
): ChatMarkAnswer {
  const observer = storeObserverFor(store);
  const entry = observer.byKey.get(key);
  if (entry !== undefined) return entry.answer;
  const state = taskAsDrawn(store.getState());
  syncPreviewSlices(observer, state);
  const previewed = observer.previewByKey.get(key);
  if (previewed !== undefined) return previewed;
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
    const state = taskAsDrawn(store.getState());
    syncPreviewSlices(observer, state);
    const answer =
      observer.previewByKey.get(key) ?? resolveTaskChatMark(state, chat);
    observer.previewByKey.delete(key);
    entry = { chat, answer, listeners: new Set() };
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
  const state = taskAsDrawn(store.getState());
  syncPreviewSlices(observer, state);
  if (observer.previewBotMap === null) {
    observer.previewBotMap = resolveObservedAppearances(observer, state);
  }
  return observer.previewBotMap;
}

function subscribeStoreBotAppearances(
  store: OpenEpicStore,
  listener: () => void,
): () => void {
  const observer = storeObserverFor(store);
  if (observer.botMap === null) {
    const state = taskAsDrawn(store.getState());
    syncPreviewSlices(observer, state);
    observer.botMap =
      observer.previewBotMap ?? resolveObservedAppearances(observer, state);
    observer.previewBotMap = null;
  }
  observer.botMapListeners.add(listener);
  ensureStoreObserverSubscribed(store, observer);
  return () => {
    observer.botMapListeners.delete(listener);
    if (observer.botMapListeners.size === 0) dropAppearances(observer);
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

function readNoMark(): undefined {
  return undefined;
}

function resolveCloudRowTaskChatMark(
  state: OpenEpicState,
  chatId: string,
  cloudRow: CloudChatSummaryV16,
): ChatMarkAnswer {
  if (cloudRow.chatKind === "bot") return cloudBotAnswer(chatId);
  if (cloudRow.chatKind === "thread" || cloudRow.threadOf !== undefined) {
    return THREAD_ANSWER;
  }
  if (cloudRow.chatKind === "agent") {
    return AGENT_ANSWER;
  }
  if (cloudRow.parentChatId === null) return cloudBotAnswer(chatId);
  // A parent that is not one of the task's chats (an artifact, or a chat not
  // held) gives no mark; the observers watch chats and the census, not artifacts.
  if (Object.hasOwn(state.chats.byId, cloudRow.parentChatId)) {
    return AGENT_ANSWER;
  }
  return NOT_ANSWERED;
}

/** A cloud row says that a chat is a bot, never how it looks. */
function cloudBotAnswer(chatId: string): ChatMarkAnswer {
  return { mark: { kind: "bot", chatId, appearance: null }, settled: false };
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

/**
 * Whether a cloud list of the task is being read again, waits for the network
 * to be, or failed to be: the query keeps its earlier rows in all three.
 */
function cloudListMayBeOutdated(
  queryClient: QueryClient,
  epicId: string,
): boolean {
  return queryClient
    .getQueryCache()
    .getAll()
    .some(
      ({ queryKey, state }) =>
        (state.fetchStatus !== "idle" || state.isInvalidated) &&
        matchesCloudChatTaskQueryKey(queryKey, epicId, ""),
    );
}

/**
 * The answer where no row places `chat` on its host: settled once the task
 * retracted it, or once both lists that could name it have arrived without
 * it. A cloud list that failed, is disabled or still loads says nothing, so
 * one kept from an earlier visit waits for a refetch. A list that names it
 * without placing it has not decided its mark: it moved to another computer,
 * and its tab is about to follow, or its parent is not listed yet.
 */
function unplacedChatAnswer(
  handle: OpenEpicStoreHandle,
  queryClient: QueryClient | null,
  chat: TaskChatTabIdentity & { readonly hostId: string },
): ChatMarkAnswer {
  const state = handle.store.getState();
  if (chatRetractionReason(state, chat) !== null) return NO_MARK;
  if (!state.chatRecordListAuthoritative || queryClient === null) {
    return NOT_ANSWERED;
  }
  const namesOwner = (userId: string | null): boolean =>
    chat.ownerUserId === null || userId === chat.ownerUserId;
  const record = chatRow(state.chats.byId, chat.chatId);
  if (record !== null && namesOwner(record.userId)) return NOT_ANSWERED;
  const cloudChats = readCachedCloudChatsForTask(
    queryClient,
    handle.epicId,
    getEpicSessionHandleHostId(handle),
  );
  if (
    cloudChats === undefined ||
    cloudListMayBeOutdated(queryClient, handle.epicId)
  ) {
    return NOT_ANSWERED;
  }
  const named = cloudChats.some(
    (row) =>
      row.identity.chatId === chat.chatId &&
      namesOwner(row.identity.ownerUserId),
  );
  return named ? NOT_ANSWERED : NO_MARK;
}

/**
 * Resolves a task chat mark when the tab's bound host differs from the task
 * session's local projection (e.g. a bot moved to another computer while the
 * epic session still holds its pre-move record on the old host).
 *
 * Only resolves when an active live move or cached `epic.listCloudChats` row
 * positively confirms `chat.hostId` as the bot's current owning host, so an
 * unrelated clone on another host still wears no mark.
 */
function resolveMovedTaskChatMark(
  handle: OpenEpicStoreHandle,
  queryClient: QueryClient | null,
  chat: TaskChatTabIdentity,
): ChatMarkAnswer {
  const hostId = chat.hostId;
  if (!isConcreteChatHostId(hostId)) return NOT_ANSWERED;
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
  if (!liveMoveMatches && cloudRow === null) {
    return unplacedChatAnswer(handle, queryClient, { ...chat, hostId });
  }

  return placedChatAnswer(handle.store.getState(), {
    chat,
    cloudRow,
    sourceHostId: liveMove?.sourceHostId ?? null,
  });
}

/** The answer of the moved chat's own record, else of its cloud row. */
function placedChatAnswer(
  state: OpenEpicState,
  move: {
    readonly chat: TaskChatTabIdentity;
    readonly cloudRow: CloudChatSummaryV16 | null;
    readonly sourceHostId: string | null;
  },
): ChatMarkAnswer {
  const { chat, cloudRow } = move;
  const record = chatRow(state.chats.byId, chat.chatId);
  if (record !== null && recordIsMovedChat({ record, ...move })) {
    // Read on the host the record names, which is the one the chat left.
    const kind = taskChatMarkKind(state, { ...chat, hostId: record.hostId });
    return kind === null ? NOT_ANSWERED : recordAnswer(state, kind, record);
  }
  return cloudRow === null
    ? NOT_ANSWERED
    : resolveCloudRowTaskChatMark(state, chat.chatId, cloudRow);
}

interface ObservedMovedMarkEntry {
  readonly chat: TaskChatTabIdentity;
  readonly queryClient: QueryClient | null;
  answer: ChatMarkAnswer;
  readonly listeners: Set<() => void>;
}

interface SharedMovedMarkObserver {
  readonly byKey: Map<string, ObservedMovedMarkEntry>;
  readonly previewByKey: Map<string, ChatMarkAnswer>;
  readonly queryWatchers: Map<
    QueryClient,
    { count: number; unsubscribe: () => void }
  >;
  last: ChatMarkInputs | null;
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
      last: null,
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
    updateWatchedAnswer(
      watched,
      resolveMovedTaskChatMark(handle, watched.queryClient, watched.chat),
    );
  }
}

function attachMovedMarkWatchers(
  handle: OpenEpicStoreHandle,
  observer: SharedMovedMarkObserver,
  queryClient: QueryClient | null,
): void {
  if (observer.stopStore === null) {
    observer.last = chatMarkInputs(handle.store.getState());
    observer.stopStore = handle.store.subscribe(() => {
      const inputs = chatMarkInputs(handle.store.getState());
      if (sameChatMarkInputs(observer.last, inputs)) return;
      observer.last = inputs;
      recomputeMovedMarks(handle, observer);
    });
  }
  if (observer.stopLiveMoves === null) {
    observer.stopLiveMoves = subscribeChatLiveMoves(handle.epicId, null, () => {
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
  observer.last = null;
  observer.previewByKey.clear();
}

function readMovedStoreChatMark(
  handle: OpenEpicStoreHandle,
  queryClient: QueryClient | null,
  chat: TaskChatTabIdentity,
): ChatMarkAnswer {
  const key = chatMarkKey(chat.chatId, chat.ownerUserId, chat.hostId);
  const observer = movedMarkObserverFor(handle.store);
  const entry = observer.byKey.get(key);
  if (entry !== undefined) return entry.answer;
  const resolved = resolveMovedTaskChatMark(handle, queryClient, chat);
  const previous = observer.previewByKey.get(key);
  if (previous !== undefined && chatMarkAnswersEqual(previous, resolved)) {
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
    const answer = resolveMovedTaskChatMark(handle, queryClient, chat);
    observer.previewByKey.delete(key);
    entry = { chat, queryClient, answer, listeners: new Set() };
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
  remembered: ResolvedTaskChatMark | null,
  enabled: boolean,
): ResolvedTaskChatMark | null | undefined {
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
        ? answeredMark(
            readMovedStoreChatMark(handle, queryClient, {
              chatId,
              ownerUserId,
              hostId,
            }),
            remembered,
          )
        : undefined,
    [active, handle, queryClient, chatId, ownerUserId, hostId, remembered],
  );
  return useSyncExternalStore(
    active ? subscribe : noopSubscribe,
    active ? read : readNoMark,
    readNoMark,
  );
}

/**
 * The mark (kind and bot appearance) the task gives `chat` by
 * {@link answeredMark}, sharing one store listener per open task store across
 * all readers.
 */
function useAnsweredTaskChatMark(
  handle: OpenEpicStoreHandle | null,
  chat: TaskChatTabIdentity,
  remembered: ResolvedTaskChatMark | null,
): ResolvedTaskChatMark | null | undefined {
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
        ? undefined
        : answeredMark(
            readStoreChatMark(store, key, { chatId, ownerUserId, hostId }),
            remembered,
          ),
    [store, key, chatId, ownerUserId, hostId, remembered],
  );
  const directMark = useSyncExternalStore(
    store === null ? noopSubscribe : subscribe,
    store === null ? readNoMark : read,
    readNoMark,
  );
  const movedMark = useMovedTaskChatMark(
    handle,
    chat,
    remembered,
    directMark === undefined,
  );
  const listedRole =
    directMark?.kind === "bot" || directMark?.kind === "thread";
  useHoldChatForSession(
    handle,
    listedRole || chatId.length === 0 ? null : chatId,
    hostId ?? handle?.hostId ?? null,
  );
  return directMark ?? movedMark;
}

export function useResolvedTaskChatMark(
  handle: OpenEpicStoreHandle | null,
  chat: TaskChatTabIdentity,
): ResolvedTaskChatMark | null {
  return useAnsweredTaskChatMark(handle, chat, null) ?? null;
}

/**
 * The mark the tab of `tile` draws: the one it last wore, from its first
 * frame, until the task says otherwise, which `tile` then remembers. With no
 * `tile`, the mark the task gives `chat`.
 *
 * Only a picture. Whatever acts on what a chat is reads
 * {@link useResolvedTaskChatMark}, which knows no remembered mark.
 */
export function useTabChatMark(
  handle: OpenEpicStoreHandle | null,
  chat: TaskChatTabIdentity,
  tile: EpicCanvasTileRef | undefined,
): ResolvedTaskChatMark | null {
  const { chatId } = chat;
  const chatTile = tile !== undefined && isChatTabTileRef(tile) ? tile : null;
  const saved = chatTile?.chatMark;
  const remembered = useMemo(
    () => (saved === undefined ? null : wornMark(saved, chatId)),
    [saved, chatId],
  );
  const answered = useAnsweredTaskChatMark(handle, chat, remembered);
  const mark = answered === undefined ? remembered : answered;
  const learnt = !resolvedTaskChatMarksEqual(mark, remembered);
  const [listed, noteListed] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (chatTile === null || !learnt) return undefined;
    // The tab keeps only what the task's own list says of the chat.
    if (handle !== null && drawsChatsAhead(handle.store.getState())) {
      return handle.store.subscribe((state) => {
        if (!drawsChatsAhead(state)) noteListed();
      });
    }
    saveChatTileMark(chatTile, mark === null ? null : tileMark(mark));
    return undefined;
  }, [chatTile, handle, learnt, listed, mark]);
  return mark;
}

function wornMark(saved: ChatTileMark, chatId: string): ResolvedTaskChatMark {
  return saved.kind === "bot"
    ? { kind: "bot", chatId, appearance: saved.appearance }
    : saved;
}

function tileMark(mark: ResolvedTaskChatMark): ChatTileMark {
  return mark.kind === "bot"
    ? { kind: "bot", appearance: mark.appearance }
    : mark;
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
