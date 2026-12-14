import { use, useCallback, useSyncExternalStore, type ReactNode } from "react";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import type { BotMascotSize } from "@/components/task-bots/bot-mascot-frame";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  taskChatMarkKind,
  type TaskChatMarkState,
  type TaskChatTabIdentity,
} from "@/components/task-bots/task-chat-mark";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { WorkerMark } from "@/components/task-bots/worker-mark";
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

function chatMarksEqual(
  a: ChatAppearance["mark"],
  b: ChatAppearance["mark"],
): boolean {
  return a === b || (a !== null && b !== null && a.shape === b.shape);
}

function chatAppearancesEqual(
  a: ChatAppearance | null,
  b: ChatAppearance | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    chatMarksEqual(a.mark, b.mark) &&
    a.color === b.color &&
    (a.eyewear ?? null) === (b.eyewear ?? null) &&
    (a.accessory ?? null) === (b.accessory ?? null) &&
    (a.createdColor ?? null) === (b.createdColor ?? null)
  );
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

interface ObservedChatMarkEntry {
  readonly chat: TaskChatTabIdentity;
  mark: ResolvedTaskChatMark | null;
  readonly listeners: Set<() => void>;
}

interface SharedStoreMarkObserver {
  readonly byKey: Map<string, ObservedChatMarkEntry>;
  readonly previewByKey: Map<string, ResolvedTaskChatMark | null>;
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
 * One store listener shared across every mark reading an open task store.
 * Unrelated state updates skip mark resolution in O(1) by comparing the four
 * slices `taskChatMarkKind` reads; relevant updates recompute each watched
 * identity once and notify only the marks whose kind or appearance changed.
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

function readStoreChatMark(
  store: OpenEpicStore,
  key: string,
  chat: TaskChatTabIdentity,
): ResolvedTaskChatMark | null {
  const observer = storeObserverFor(store);
  const entry = observer.byKey.get(key);
  if (entry !== undefined) return entry.mark;
  const state = store.getState();
  if (
    observer.previewChats !== state.chats ||
    observer.previewArtifacts !== state.artifacts ||
    observer.previewDeletedArtifacts !== state.deletedArtifacts ||
    observer.previewChatMigration !== state.chatMigration
  ) {
    observer.previewByKey.clear();
    observer.previewChats = state.chats;
    observer.previewArtifacts = state.artifacts;
    observer.previewDeletedArtifacts = state.deletedArtifacts;
    observer.previewChatMigration = state.chatMigration;
  }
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
  if (observer.unsubscribe === null) {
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
    });
  }
  return () => {
    const current = observer.byKey.get(key);
    if (current === undefined) return;
    current.listeners.delete(listener);
    if (current.listeners.size === 0) {
      observer.byKey.delete(key);
    }
    if (observer.byKey.size === 0 && observer.unsubscribe !== null) {
      const stop = observer.unsubscribe;
      observer.unsubscribe = null;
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
  };
}

function readNullMark(): ResolvedTaskChatMark | null {
  return null;
}

/**
 * The resolved mark (kind and bot appearance) for `chat` in `handle`, sharing
 * one store listener per open task store across all readers.
 */
// eslint-disable-next-line react-refresh/only-export-components -- shares this module's store and registry observers with the marks beside it, and suites mock the module as one unit.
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

/**
 * Pure mark renderer for surfaces that already resolved the mark from a shared
 * projection or observer, adding no store subscription of its own.
 */
export function ResolvedTaskChatMarkIcon(props: {
  readonly mark: ResolvedTaskChatMark | null;
  readonly className: string;
  readonly fallback: ReactNode;
  readonly mascotSize?: BotMascotSize;
}): ReactNode {
  const { mark } = props;
  if (mark === null) return props.fallback;
  switch (mark.kind) {
    case "thread":
      return <ThreadMark className={props.className} />;
    case "bot":
      return (
        <BotMascot
          chatId={mark.chatId}
          appearance={mark.appearance}
          size={props.mascotSize ?? "xs"}
        />
      );
    case "agent":
      return <WorkerMark className={props.className} />;
  }
}

/**
 * A chat tab's icon in every tab surface: the canvas tab strip and the
 * phone's front tab, tile bar and open-tabs menu. `worker` is the surface's
 * own status icon with the worker mark at rest, for an agent; `fallback` is
 * the surface's ordinary icon, for a tab no mark decides.
 */
export function TaskChatTabIcon(props: {
  readonly tab: TaskChatTabIdentity;
  readonly worker: ReactNode;
  readonly fallback: ReactNode;
  /**
   * Bot mascot box size; defaults to `"xs"` (16px). Pass `14` or `12` when a
   * tab-icon surface has a smaller existing icon slot.
   */
  readonly mascotSize?: BotMascotSize;
}): ReactNode {
  const handle = useMaybeOpenEpicHandle();
  const mark = useResolvedTaskChatMark(handle, props.tab);
  if (mark === null) return props.fallback;
  switch (mark.kind) {
    case "thread":
      return <ThreadMark className="size-3.5" />;
    case "bot":
      return (
        <BotMascot
          chatId={mark.chatId}
          appearance={mark.appearance}
          size={props.mascotSize ?? "xs"}
        />
      );
    case "agent":
      return props.worker;
  }
}

/**
 * A chat of the open task where a list or a chip names it (the @-menu, a
 * mention chip, the Send to agent roster, a tab's drag chip, the phone's last
 * open tile): a bot's mascot, a thread's mark, an agent's worker mark, the
 * marks its tab wears without the tab's live status. `fallback` is the
 * surface's own icon, for a chat the task does not place or with no task open.
 */
export function TaskChatMark(props: {
  readonly chat: TaskChatTabIdentity;
  readonly className: string;
  readonly fallback: ReactNode;
  /**
   * Bot mascot box size; defaults to `"xs"` (16px). Pass `14` or `12` so a
   * bot's mascot stays at the slot's existing size without growing it.
   */
  readonly mascotSize?: BotMascotSize;
}): ReactNode {
  const handle = useMaybeOpenEpicHandle();
  const mark = useResolvedTaskChatMark(handle, props.chat);
  return (
    <ResolvedTaskChatMarkIcon
      mark={mark}
      className={props.className}
      fallback={props.fallback}
      mascotSize={props.mascotSize}
    />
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
// eslint-disable-next-line react-refresh/only-export-components -- shares this module's store and registry observers with the marks beside it, and suites mock the module as one unit.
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
// eslint-disable-next-line react-refresh/only-export-components -- shares this module's store and registry observers with the marks beside it, and suites mock the module as one unit.
export function useOpenTaskSessionHandle(
  epicId: string | null,
): OpenEpicStoreHandle | null {
  const current = use(EpicSessionContext);
  const sameCurrent =
    epicId !== null && current !== null && current.epicId === epicId;
  const registered = useOpenTaskHandle(sameCurrent ? null : epicId);
  return sameCurrent ? current : registered;
}

/**
 * A chat's mark in task `epicId`, whether `epicId` is the surrounding task
 * session or another task open in this window. Renders `fallback` when no
 * open session holds `epicId` or the task does not place the chat.
 */
export function OpenTaskChatMark(props: {
  readonly epicId: string | null;
  readonly chat: TaskChatTabIdentity;
  readonly className: string;
  readonly fallback: ReactNode;
  readonly mascotSize?: BotMascotSize;
}): ReactNode {
  const handle = useOpenTaskSessionHandle(props.epicId);
  const mark = useResolvedTaskChatMark(handle, props.chat);
  return (
    <ResolvedTaskChatMarkIcon
      mark={mark}
      className={props.className}
      fallback={props.fallback}
      mascotSize={props.mascotSize}
    />
  );
}
