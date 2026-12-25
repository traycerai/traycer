import { useUnlistedTaskBot } from "@/lib/bots-in-tasks/new-task-bot";
import { useNewTaskHandoff } from "@/stores/epics/use-new-task-handoff";
import type { ReactNode } from "react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import type { BotMascotSize } from "@/components/task-bots/bot-mascot-frame";
import type { TaskChatTabIdentity } from "@/components/task-bots/task-chat-mark";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import {
  useOpenTaskSessionHandle,
  useResolvedTaskChatMark,
  useTabChatMark,
  type ResolvedTaskChatMark,
} from "@/components/task-bots/use-task-chat-mark";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/**
 * Pure mark renderer for surfaces that already resolved the mark from a shared
 * projection or observer, adding no store subscription of its own.
 */
export function ResolvedTaskChatMarkIcon(props: {
  readonly mark: ResolvedTaskChatMark | null;
  /** The chat's task where the caller knows it; `null` takes the surrounding open task's. */
  readonly taskId: string | null;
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
          taskId={props.taskId}
          size={props.mascotSize ?? "xs"}
        />
      );
    case "agent":
      return <WorkerMark className={props.className} />;
  }
}

/**
 * A chat tab's icon in every tab surface: the canvas tab strip and the
 * phone's front tab, tile bar and open-tabs menu. `thread` is the surface's
 * live status icon with the thread mark at rest (`null` for the plain thread
 * mark); `worker` is the surface's own status icon with the worker mark at
 * rest, for an agent; `fallback` is the surface's ordinary icon, for a tab no
 * mark decides. `tile` is the saved tab it is drawn for, which remembers its
 * mark until the task has answered; the communication graph draws no tab.
 */
export function TaskChatTabIcon(props: {
  readonly epicId?: string;
  readonly tab: TaskChatTabIdentity;
  readonly tile?: EpicCanvasTileRef;
  readonly thread: ReactNode | null;
  readonly worker: ReactNode;
  readonly fallback: ReactNode;
  /**
   * Bot mascot box size; defaults to `"xs"` (16px). Pass `14` or `12` when a
   * tab-icon surface has a smaller existing icon slot.
   */
  readonly mascotSize?: BotMascotSize;
}): ReactNode {
  const handle = useMaybeOpenEpicHandle();
  const mark = useTabChatMark(handle, props.tab, props.tile);
  const first = useNewTaskHandoff(props.epicId ?? null);
  const unlisted = useUnlistedTaskBot(props.tab.hostId, props.epicId ?? "");
  const mascotSize = props.mascotSize ?? "xs";
  if (mark === null) {
    if (isOpeningTaskBot(props.tab, first, unlisted?.chatId ?? null)) {
      return (
        <BotMascot
          chatId={props.tab.chatId}
          appearance={null}
          taskId={props.epicId ?? null}
          size={mascotSize}
        />
      );
    }
    return props.fallback;
  }
  switch (mark.kind) {
    case "thread":
      return props.thread ?? <ThreadMark className="size-3.5" />;
    case "bot":
      return (
        <BotMascot
          chatId={mark.chatId}
          appearance={mark.appearance}
          taskId={props.epicId ?? null}
          size={mascotSize}
        />
      );
    case "agent":
      return props.worker;
  }
}

function isOpeningTaskBot(
  tab: TaskChatTabIdentity,
  first: {
    readonly chatId: string | null;
    readonly hostId: string | null;
  } | null,
  unlistedChatId: string | null,
): boolean {
  if (tab.ownerUserId !== null) return false;
  return (
    (first?.chatId === tab.chatId && first.hostId === tab.hostId) ||
    unlistedChatId === tab.chatId
  );
}

/**
 * A chat of the open task where a list or a chip names it (the @-menu, a
 * mention chip, a tab's drag chip, the phone's last open tile): a bot's
 * mascot, a thread's mark, an agent's worker mark, the marks its tab wears
 * without the tab's live status. `fallback` is the
 * surface's own icon, for a chat the task does not place or with no task open.
 * `tile` is the saved tab, where the surface names one, as in
 * {@link TaskChatTabIcon}.
 */
export function TaskChatMark(props: {
  readonly chat: TaskChatTabIdentity;
  readonly tile?: EpicCanvasTileRef;
  readonly className: string;
  readonly fallback: ReactNode;
  /**
   * Bot mascot box size; defaults to `"xs"` (16px). Pass `14` or `12` so a
   * bot's mascot stays at the slot's existing size without growing it.
   */
  readonly mascotSize?: BotMascotSize;
}): ReactNode {
  const handle = useMaybeOpenEpicHandle();
  const mark = useTabChatMark(handle, props.chat, props.tile);
  return (
    <ResolvedTaskChatMarkIcon
      mark={mark}
      taskId={null}
      className={props.className}
      fallback={props.fallback}
      mascotSize={props.mascotSize}
    />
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
  const handle = useOpenTaskSessionHandle(props.epicId);
  const mark = useResolvedTaskChatMark(handle, props.chat);
  return (
    <ResolvedTaskChatMarkIcon
      mark={mark}
      taskId={props.epicId}
      className={props.className}
      fallback={props.fallback}
      mascotSize={props.mascotSize}
    />
  );
}
