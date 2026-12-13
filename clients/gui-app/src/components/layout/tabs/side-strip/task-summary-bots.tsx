import { useSyncExternalStore, type ReactNode } from "react";
import {
  botSlotState,
  type TaskBotSummary,
} from "@/components/task-bots/task-panel/task-bots-model";
import { botStateParts } from "@/components/task-bots/task-panel/task-thread-state";
import { TaskChatIndicatorScope } from "@/components/task-bots/task-panel/task-chat-indicator-scope";
import {
  useOpenTaskBots,
  useOpenTaskChatRows,
  useOpenTaskFailed,
} from "@/components/task-bots/task-panel/use-task-bots";
import { useCompactRelativeTime, useSampledNow } from "@/lib/relative-time";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { TASK_ROW_STATE_WORD_CLASS } from "./side-strip-tokens";
import { FailedIcon } from "./task-list-row";

/**
 * The selected task's words while nothing needs the person and nothing runs:
 * the panel's line for the bot that moved last, so the row and the panel say
 * the same thing; on a narrow row its time alone. Without an open session or
 * a bot, how long ago the task last moved.
 */
export function TaskSummaryIdleLine(props: {
  readonly taskId: string;
  /** When the task last moved, as the list read it; 0 when unknown. */
  readonly fallbackAt: number;
}): ReactNode {
  const handle = useOpenTaskHandle(props.taskId);
  if (handle === null) return <FallbackLine at={props.fallbackAt} />;
  return (
    <EpicSessionContext.Provider value={handle}>
      <ScopedBotLine taskId={props.taskId} fallbackAt={props.fallbackAt} />
    </EpicSessionContext.Provider>
  );
}

/** {@link BotLine} under the notification indicators of the task's chats. */
function ScopedBotLine(props: {
  readonly taskId: string;
  readonly fallbackAt: number;
}): ReactNode {
  const chats = useOpenTaskChatRows();
  return (
    <TaskChatIndicatorScope epicId={props.taskId} chats={chats}>
      <BotLine taskId={props.taskId} fallbackAt={props.fallbackAt} />
    </TaskChatIndicatorScope>
  );
}

function BotLine(props: {
  readonly taskId: string;
  readonly fallbackAt: number;
}): ReactNode {
  const bots = useOpenTaskBots(props.taskId);
  const byChatId = useThreadReadStore((state) => state.byChatId);
  const now = useSampledNow();
  const bot = lastMoved(bots);
  if (bot === null) return <FallbackLine at={props.fallbackAt} />;
  // A task row reads one winner, in the order it always has.
  const slot = botSlotState(bot.state);
  const { word, detail } = botStateParts(slot, bot.chat, { byChatId }, now);
  if (slot.kind === "failed") {
    return (
      <span className="inline-flex items-center gap-1.5 text-destructive">
        <FailedIcon />
        {word}
      </span>
    );
  }
  return (
    <span className="tabular-nums">
      {detail === null ? (
        word
      ) : (
        <>
          <span className={TASK_ROW_STATE_WORD_CLASS}>{`${word} · `}</span>
          {detail}
        </>
      )}
    </span>
  );
}

/**
 * Whether anything in a task shows an unread failure, for `children` to
 * draw: a bot, a thread or a worker, read per chat as its Bots panel reads
 * them (`useOpenTaskFailed`), under the notification indicators of the
 * task's chats. Only a task open in this window has its chats here; any
 * other gets `fallback`.
 */
export function TaskFailedRead(props: {
  readonly taskId: string;
  readonly fallback: boolean;
  readonly children: (failed: boolean) => ReactNode;
}): ReactNode {
  const handle = useOpenTaskHandle(props.taskId);
  if (handle === null) return props.children(props.fallback);
  return (
    <EpicSessionContext.Provider value={handle}>
      <ScopedFailedRead taskId={props.taskId}>
        {props.children}
      </ScopedFailedRead>
    </EpicSessionContext.Provider>
  );
}

function ScopedFailedRead(props: {
  readonly taskId: string;
  readonly children: (failed: boolean) => ReactNode;
}): ReactNode {
  const chats = useOpenTaskChatRows();
  return (
    <TaskChatIndicatorScope epicId={props.taskId} chats={chats}>
      <FailedRead taskId={props.taskId}>{props.children}</FailedRead>
    </TaskChatIndicatorScope>
  );
}

function FailedRead(props: {
  readonly taskId: string;
  readonly children: (failed: boolean) => ReactNode;
}): ReactNode {
  return props.children(useOpenTaskFailed(props.taskId));
}

function lastMoved(bots: ReadonlyArray<TaskBotSummary>): TaskBotSummary | null {
  let latest: TaskBotSummary | null = null;
  for (const bot of bots) {
    if (latest === null || bot.chat.updatedAt > latest.chat.updatedAt) {
      latest = bot;
    }
  }
  return latest;
}

/**
 * How long ago the task moved, as an unselected row says it. No bot line is
 * there to name what moved, so it claims no reply.
 */
function FallbackLine(props: { readonly at: number }): ReactNode {
  const label = useCompactRelativeTime(props.at);
  if (props.at <= 0) return null;
  return <span className="tabular-nums">{label}</span>;
}

function useOpenTaskHandle(taskId: string): OpenEpicStoreHandle | null {
  const registry = getOpenEpicRegistry();
  return useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.peek(taskId),
    () => null,
  );
}
