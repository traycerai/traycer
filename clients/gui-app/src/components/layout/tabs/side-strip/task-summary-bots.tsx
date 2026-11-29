import { useSyncExternalStore, type ReactNode } from "react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import type { TaskBotSummary } from "@/components/task-bots/task-panel/task-bots-model";
import { botStateLine } from "@/components/task-bots/task-panel/task-thread-state";
import { useOpenTaskBots } from "@/components/task-bots/task-panel/use-task-bots";
import { useCompactRelativeTime, useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";

/** The most mascots the selected row's summary draws. */
const SUMMARY_MASCOT_LIMIT = 4;

/**
 * The selected task's bots as a row of mascots, read from its open session;
 * nothing while the session is not open yet.
 */
export function TaskSummaryMascots(props: {
  readonly taskId: string;
}): ReactNode {
  const handle = useOpenTaskHandle(props.taskId);
  if (handle === null) return null;
  return (
    <EpicSessionContext.Provider value={handle}>
      <MascotRow taskId={props.taskId} />
    </EpicSessionContext.Provider>
  );
}

function MascotRow(props: { readonly taskId: string }): ReactNode {
  const bots = useOpenTaskBots(props.taskId);
  if (bots.length === 0) return null;
  return (
    <span className="flex shrink-0 items-center gap-0.5" aria-hidden>
      {bots.slice(0, SUMMARY_MASCOT_LIMIT).map((bot) => (
        <BotMascot
          key={bot.chat.id}
          chatId={bot.chat.id}
          appearance={bot.chat.appearance ?? null}
          size="xs"
        />
      ))}
    </span>
  );
}

/**
 * The selected task's line while nothing needs the person and nothing runs:
 * the line the task panel shows for the bot that moved last, so the row and
 * the panel say the same thing. Without an open session or a bot, how long
 * ago the task last moved.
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
      <BotLine taskId={props.taskId} fallbackAt={props.fallbackAt} />
    </EpicSessionContext.Provider>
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
  return (
    <span
      className={cn(
        "min-w-0 truncate",
        bot.state.kind === "stopped" && "text-destructive",
      )}
    >
      {botStateLine(bot.state, bot.chat, { byChatId }, now)}
    </span>
  );
}

/**
 * The selected task's line while something runs, in the panel's words: its
 * bots' running agents counted, a bot or a thread running its own turn not.
 * Without an open session there is nothing to tell them apart, so it counts
 * none.
 */
export function TaskSummaryWorkingLine(props: {
  readonly taskId: string;
}): ReactNode {
  const handle = useOpenTaskHandle(props.taskId);
  if (handle === null) return <span className="min-w-0 truncate">Working</span>;
  return (
    <EpicSessionContext.Provider value={handle}>
      <WorkingBotsLine taskId={props.taskId} />
    </EpicSessionContext.Provider>
  );
}

function WorkingBotsLine(props: { readonly taskId: string }): ReactNode {
  const bots = useOpenTaskBots(props.taskId);
  const byChatId = useThreadReadStore((state) => state.byChatId);
  const now = useSampledNow();
  let agents = 0;
  let working: TaskBotSummary | null = null;
  for (const bot of bots) {
    if (bot.state.kind !== "working") continue;
    agents += bot.state.agents;
    working ??= bot;
  }
  if (working === null)
    return <span className="min-w-0 truncate">Working</span>;
  return (
    <span className="min-w-0 truncate">
      {botStateLine(
        { kind: "working", agents },
        working.chat,
        { byChatId },
        now,
      )}
    </span>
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
  return <span className="min-w-0 truncate tabular-nums">{label}</span>;
}

function useOpenTaskHandle(taskId: string): OpenEpicStoreHandle | null {
  const registry = getOpenEpicRegistry();
  return useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.peek(taskId),
    () => null,
  );
}
