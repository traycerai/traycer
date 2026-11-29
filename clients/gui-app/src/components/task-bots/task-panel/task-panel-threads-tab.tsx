import type { ReactNode } from "react";
import {
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { openThread, threadTitleFromText } from "@/lib/bots-in-tasks";
import { displayTitle } from "@/lib/display-title";
import { useSampledNow } from "@/lib/relative-time";
import {
  useTaskPanelStore,
  useTaskThreadFilter,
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
import { useThreadDisplayTitle } from "./use-thread-display-title";

const FILTER_LABELS: Readonly<Record<TaskThreadFilter, string>> = {
  mine: "My threads",
  all: "All threads",
};

function isThreadFilter(value: string): value is TaskThreadFilter {
  return value === "mine" || value === "all";
}

/** The task's threads, grouped by the bot each branched from. */
export function TaskPanelThreadsTab(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
}): ReactNode {
  const filter = useTaskThreadFilter(props.tabId);
  const setThreadFilter = useTaskPanelStore((state) => state.setThreadFilter);
  const byChatId = useThreadReadStore((state) => state.byChatId);
  const readState = { byChatId };
  const now = useSampledNow();
  const groups = props.bots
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
      className="flex flex-col"
      data-testid="task-panel-threads"
    >
      <Tabs
        value={filter}
        onValueChange={(value) => {
          if (isThreadFilter(value)) setThreadFilter(props.tabId, value);
        }}
        className="px-2"
      >
        <TabsList variant="pill" aria-label="Which threads">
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
              add={null}
              end={null}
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
      lead={null}
      title={title}
      bold={props.unread}
      subtitle={
        newest === null
          ? null
          : `${newest.mine ? "You" : displayTitle(bot.chat.title, "agent")}: ${threadTitleFromText(newest.text)}`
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
