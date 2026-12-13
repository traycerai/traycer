import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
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
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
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
      return <OwnBotMascot chatId={props.tab.chatId} />;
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
}): ReactNode {
  switch (useTaskChatMarkKind(props.chat)) {
    case "thread":
      return <ThreadMark className={props.className} />;
    case "bot":
      return <OwnBotMascot chatId={props.chat.chatId} />;
    case "agent":
      return <WorkerMark className={props.className} />;
    case null:
      return props.fallback;
  }
}

/**
 * The live session of task `epicId` in this window, or `null`.
 */
function useOpenTaskHandle(epicId: string | null): OpenEpicStoreHandle | null {
  const subscribe = useCallback(
    (onChange: () => void) => getOpenEpicRegistry().subscribe(onChange),
    [],
  );
  const read = useCallback(
    () => (epicId === null ? null : getOpenEpicRegistry().peek(epicId)),
    [epicId],
  );
  return useSyncExternalStore(subscribe, read, read);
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
}): ReactNode {
  const current = useMaybeOpenEpicHandle();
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
      />
    );
  }
  return (
    <EpicSessionContext value={handle}>
      <TaskChatMark
        chat={props.chat}
        className={props.className}
        fallback={props.fallback}
      />
    </EpicSessionContext>
  );
}

/** A bot's own mascot, in its own look. */
function OwnBotMascot(props: { readonly chatId: string }): ReactNode {
  const appearance = useEpicStore(
    (state) => chatRow(state.chats.byId, props.chatId)?.appearance ?? null,
  );
  return <BotMascot chatId={props.chatId} appearance={appearance} />;
}
