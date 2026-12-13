import { use, useCallback, useSyncExternalStore, type ReactNode } from "react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import type { BotMascotSize } from "@/components/task-bots/bot-mascot-frame";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  taskChatMarkKind,
  type TaskChatMarkKind,
  type TaskChatTabIdentity,
} from "@/components/task-bots/task-chat-mark";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { useEpicStore, useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/**
 * What a chat of the open task wears, by {@link taskChatMarkKind}. `null`
 * outside a task.
 */
function useTaskChatMarkKind(
  chat: TaskChatTabIdentity,
): TaskChatMarkKind | null {
  return useMaybeEpicStore((state) => taskChatMarkKind(state, chat), null);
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
}): ReactNode {
  switch (useTaskChatMarkKind(props.tab)) {
    case "thread":
      return <ThreadMark className="size-3.5" />;
    case "bot":
      return <OwnBotMascot chatId={props.tab.chatId} size="xs" />;
    case "agent":
      return props.worker;
    case null:
      return props.fallback;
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
  switch (useTaskChatMarkKind(props.chat)) {
    case "thread":
      return <ThreadMark className={props.className} />;
    case "bot":
      return (
        <OwnBotMascot
          chatId={props.chat.chatId}
          size={props.mascotSize ?? "xs"}
        />
      );
    case "agent":
      return <WorkerMark className={props.className} />;
    case null:
      return props.fallback;
  }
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
  const current = use(EpicSessionContext);
  const sameCurrent =
    props.epicId !== null &&
    current !== null &&
    current.epicId === props.epicId;
  const registered = useOpenTaskHandle(sameCurrent ? null : props.epicId);
  const handle = sameCurrent ? current : registered;
  if (handle === null) return props.fallback;
  if (sameCurrent) {
    return (
      <TaskChatMark
        chat={props.chat}
        className={props.className}
        fallback={props.fallback}
        mascotSize={props.mascotSize}
      />
    );
  }
  return (
    <EpicSessionContext value={handle}>
      <TaskChatMark
        chat={props.chat}
        className={props.className}
        fallback={props.fallback}
        mascotSize={props.mascotSize}
      />
    </EpicSessionContext>
  );
}

/** A bot's own mascot, in its own look. */
function OwnBotMascot(props: {
  readonly chatId: string;
  readonly size: BotMascotSize;
}): ReactNode {
  const appearance = useEpicStore(
    (state) => chatRow(state.chats.byId, props.chatId)?.appearance ?? null,
  );
  return (
    <BotMascot
      chatId={props.chatId}
      appearance={appearance}
      size={props.size}
    />
  );
}
