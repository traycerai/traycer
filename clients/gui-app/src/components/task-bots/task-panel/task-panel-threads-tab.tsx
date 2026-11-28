import type { ReactNode } from "react";
import {
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { openThread } from "@/lib/bots-in-tasks";
import { displayTitle } from "@/lib/display-title";
import { useSampledNow } from "@/lib/relative-time";
import {
  useTaskPanelStore,
  type TaskThreadFilter,
} from "@/stores/task-bots/task-panel-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import type { TaskBotSummary } from "./task-bots-model";
import { PanelEmpty, PanelGroupHeading, PanelRow } from "./task-panel-parts";
import { inMyThreads, panelTimeLabel, threadUnread } from "./task-thread-state";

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
  readonly bots: ReadonlyArray<TaskBotSummary>;
}): ReactNode {
  const filter = useTaskPanelStore((state) => state.threadFilter);
  const setThreadFilter = useTaskPanelStore((state) => state.setThreadFilter);
  const byChatId = useThreadReadStore((state) => state.byChatId);
  const readState = { byChatId };
  const now = useSampledNow();
  const groups = props.bots
    .map((bot) => ({
      bot,
      threads:
        filter === "mine"
          ? bot.threads.filter((thread) => inMyThreads(readState, thread, now))
          : bot.threads,
    }))
    .filter((group) => group.threads.length > 0);
  return (
    <div className="flex flex-col" data-testid="task-panel-threads">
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
              <PanelRow
                key={thread.chat.id}
                testId="task-panel-threads-row"
                lead={
                  <BotMascot
                    chatId={bot.chat.id}
                    appearance={bot.chat.appearance ?? null}
                    size="xs"
                  />
                }
                title={
                  thread.chat.title.length > 0
                    ? thread.chat.title
                    : "Untitled thread"
                }
                bold={threadUnread(readState, thread)}
                subtitle={null}
                right={
                  <>
                    {thread.working ? <WorkingDots /> : null}
                    {thread.needsYou ? <NeedsYouDot /> : null}
                    <span>{panelTimeLabel(thread.chat.updatedAt, now)}</span>
                  </>
                }
                active={false}
                onClick={() => {
                  openThread(props.epicId, thread.chat.id);
                }}
              />
            ))}
          </div>
        ))
      )}
    </div>
  );
}
