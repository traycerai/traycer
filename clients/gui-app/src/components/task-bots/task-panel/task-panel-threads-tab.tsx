import type { ReactNode } from "react";
import {
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import type { LeftPanelSlotProps } from "@/components/epic-canvas/sidebar/left-panel-registry";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { openThread, threadTitleFromText } from "@/lib/bots-in-tasks";
import { displayTitle } from "@/lib/display-title";
import { useSampledNow } from "@/lib/relative-time";
import {
  useTaskPanelStore,
  type TaskThreadFilter,
} from "@/stores/task-bots/task-panel-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { useCourierThreadSummary } from "@/stores/courier/courier-thread-summary-store";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { TaskBotSummary, TaskThreadSummary } from "./task-bots-model";
import { PanelEmpty, PanelGroupHeading, PanelRow } from "./task-panel-parts";
import {
  inMyThreads,
  panelTimeLabel,
  threadUnread,
  unreadFirst,
} from "./task-thread-state";
import { usePanelNodeReveal } from "./use-panel-node-reveal";
import { useOpenTaskBots } from "./use-task-bots";
import { useThreadDisplayTitle } from "./use-thread-display-title";

const FILTER_LABELS: Readonly<Record<TaskThreadFilter, string>> = {
  mine: "My threads",
  all: "All threads",
};

function isThreadFilter(value: string): value is TaskThreadFilter {
  return value === "mine" || value === "all";
}

/** The Threads panel: the task's threads, grouped by the bot each branched from. */
export function ThreadsPanelBody(props: LeftPanelSlotProps): ReactNode {
  const bots = useOpenTaskBots(props.epicId);
  const filter = useTaskPanelStore((state) => state.threadFilter);
  const setThreadFilter = useTaskPanelStore((state) => state.setThreadFilter);
  const byChatId = useThreadReadStore((state) => state.byChatId);
  const readState = { byChatId };
  const now = useSampledNow();
  const groups = bots
    .map((bot) => ({
      bot,
      threads: unreadFirst(
        readState,
        filter === "mine"
          ? bot.threads.filter((thread) => inMyThreads(readState, thread))
          : bot.threads,
      ),
    }))
    .filter((group) => group.threads.length > 0);
  const region = usePanelNodeReveal<HTMLDivElement>(groups);
  return (
    <div
      ref={region}
      className="flex flex-col px-1.5 pb-2"
      data-testid="task-panel-threads"
    >
      <Tabs
        value={filter}
        onValueChange={(value) => {
          if (isThreadFilter(value)) setThreadFilter(value);
        }}
        className="px-2 pt-2"
      >
        <TabsList size="sm" aria-label="Which threads">
          {(["mine", "all"] as const).map((value) => (
            <TabsTrigger key={value} value={value}>
              {FILTER_LABELS[value]}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {groups.length === 0 ? (
        <PanelEmpty
          text={
            filter === "mine"
              ? "No threads you follow right now."
              : "No threads in this task yet."
          }
        />
      ) : (
        groups.map(({ bot, threads }) => (
          <div key={bot.chat.id} className="flex flex-col">
            <PanelGroupHeading
              label={displayTitle(bot.chat.title, "agent")}
              count={threads.length}
              action={null}
            />
            {threads.map((thread) => (
              <ThreadRow
                key={thread.chat.id}
                epicId={props.epicId}
                bot={bot}
                thread={thread}
                unread={threadUnread(readState, thread)}
                time={panelTimeLabel(thread.chat.updatedAt, now)}
              />
            ))}
          </div>
        ))
      )}
    </div>
  );
}

function ThreadRow(props: {
  readonly epicId: string;
  readonly bot: TaskBotSummary;
  readonly thread: TaskThreadSummary;
  readonly unread: boolean;
  readonly time: string;
}): ReactNode {
  const { bot, thread } = props;
  // A row that names no owner is the session's, as its conversation keys it.
  const sessionHostId = useOpenEpicHandle().hostId;
  const title = useThreadDisplayTitle({
    epicId: props.epicId,
    thread: thread.chat,
    bot: bot.chat,
    sessionHostId,
  });
  // Known only for a thread drawn in this window; nothing shows until then.
  const newest =
    useCourierThreadSummary({
      hostId: thread.chat.hostId ?? sessionHostId,
      chatId: thread.chat.id,
    })?.newest ?? null;
  return (
    <PanelRow
      testId="task-panel-threads-row"
      nodeId={thread.chat.id}
      lead={
        <BotMascot
          chatId={bot.chat.id}
          appearance={bot.chat.appearance ?? null}
          size="xs"
        />
      }
      title={title}
      bold={props.unread}
      subtitle={
        newest === null ? null : (
          <span className="min-w-0 truncate">
            <span className="font-semibold text-foreground">
              {newest.mine ? "You" : displayTitle(bot.chat.title, "agent")}:
            </span>{" "}
            {threadTitleFromText(newest.text)}
          </span>
        )
      }
      right={
        <>
          {thread.working ? <WorkingDots /> : null}
          {thread.needsYou ? <NeedsYouDot /> : null}
          <span>{props.time}</span>
        </>
      }
      active={false}
      onClick={() => {
        openThread(props.epicId, thread.chat.id);
      }}
    />
  );
}
