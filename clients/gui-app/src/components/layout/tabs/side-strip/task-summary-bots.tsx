import {
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  botSlotState,
  type TaskBotSummary,
} from "@/components/task-bots/task-panel/task-bots-model";
import { botStateParts } from "@/components/task-bots/task-panel/task-thread-state";
import { TaskChatIndicatorScope } from "@/components/task-bots/task-panel/task-chat-indicator-scope";
import { ChatIndicatorFreshHostsContext } from "@/components/notifications/chat-indicator-fresh-hosts-context";
import { ChatIndicatorHostScopes } from "@/components/notifications/chat-indicator-host-scopes";
import { chatIndicatorHostScopes } from "@/lib/notifications/chat-indicator-scopes";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  useOpenTaskBots,
  useOpenTaskChatRows,
  useOpenTaskFailedCount,
} from "@/components/task-bots/task-panel/use-task-bots";
import { useCompactRelativeTime, useSampledNow } from "@/lib/relative-time";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
  useLiveChatEpicIdsForEpics,
  useLiveChatHostIdsForEpics,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { HeaderTab } from "@/stores/tabs/types";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { TASK_ROW_STATE_WORD_CLASS } from "./side-strip-tokens";
import { FLAGGED_FAILURE, type TaskFailures } from "./task-failures";
import { FailedIcon } from "./task-list-row";
import { useStripDiscoveryDemand } from "./use-strip-discovery-demand";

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
 * The indicators of every open task's chats, each asked of the host it is
 * served from, one batch per host, for the rows below to read their Failed
 * from (`TaskFailedRead`). It adds to the strip's own scope, which asks the
 * tabs' hosts: where a chat's host is its tab's, the two ask the same
 * question once. No row asks for itself. While the rows list live agents, it
 * registers each of `tabs`' tasks, so a task's archived agents are looked for
 * on every host that could light them.
 */
export function TaskListChatIndicatorScope(props: {
  readonly epicIds: ReadonlyArray<string>;
  readonly tabs: ReadonlyArray<HeaderTab>;
  readonly children: ReactNode;
}): ReactNode {
  useStripDiscoveryDemand(props.tabs);
  const chatEpicIds = useLiveChatEpicIdsForEpics(props.epicIds);
  const chatHostIds = useLiveChatHostIdsForEpics(props.epicIds);
  const scopes = useMemo(
    () =>
      chatIndicatorHostScopes(
        Object.entries(chatHostIds).map(([chatId, hostId]) => ({
          hostId,
          chatId,
        })),
      ),
    [chatHostIds],
  );
  return (
    <ChatIndicatorHostScopes
      freshnessMode="base"
      scopes={scopes}
      chatEpicIds={chatEpicIds}
    >
      {props.children}
    </ChatIndicatorHostScopes>
  );
}

/**
 * Whether anything in a task shows an unread failure, for `children` to
 * draw. A task open in this window reads each of its chats as its Bots panel
 * does (`useOpenTaskFailedCount`), from the list's indicators
 * (`TaskListChatIndicatorScope`), which ask each chat's own host. Until that answer is known (its chat list
 * still arriving, or a host of its chats not yet answered) a `fallback` that
 * says Failed still shows, so an unread failure does not drop out while the
 * task opens. A task with no session gets `fallback`. An open task counts its
 * failed bots once its reading is settled; until then any failure, its own
 * or the `fallback`, is a flag: one, saying "Failed", so the digit and its
 * words always agree.
 */
export function TaskFailedRead(props: {
  readonly taskId: string;
  readonly fallback: boolean;
  readonly children: (failed: TaskFailures | null) => ReactNode;
}): ReactNode {
  const handle = useOpenTaskHandle(props.taskId);
  // The same two elements whether or not a session is open, so what
  // `children` draws keeps its place, and its focus, when one arrives.
  return (
    <EpicSessionContext.Provider value={handle}>
      <FailedRead
        taskId={props.taskId}
        open={handle !== null}
        fallback={props.fallback}
      >
        {props.children}
      </FailedRead>
    </EpicSessionContext.Provider>
  );
}

function FailedRead(props: {
  readonly taskId: string;
  /** A session is open for the task, which the hooks below read. */
  readonly open: boolean;
  readonly fallback: boolean;
  readonly children: (failed: TaskFailures | null) => ReactNode;
}): ReactNode {
  const count = useOpenTaskFailedCount(props.taskId);
  const known = useOpenTaskFailureKnown();
  if (!props.open) {
    return props.children(props.fallback ? FLAGGED_FAILURE : null);
  }
  // Unsettled, the count may still grow: it says only that something failed.
  if (!known) {
    return props.children(count > 0 || props.fallback ? FLAGGED_FAILURE : null);
  }
  return props.children(count > 0 ? { count, counted: true } : null);
}

/**
 * Whether the open task's per-chat failure reading is settled: its chat list
 * is complete and every host its chats are served from has answered.
 */
function useOpenTaskFailureKnown(): boolean {
  const listed = useMaybeEpicStore(
    (state) => state.chatRecordListAuthoritative,
    false,
  );
  const rows = useOpenTaskChatRows();
  const freshHosts = useContext(ChatIndicatorFreshHostsContext);
  if (!listed) return false;
  return rows.every(
    (row) =>
      row.hostId === null ||
      (Object.hasOwn(freshHosts, row.hostId) && freshHosts[row.hostId]),
  );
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
