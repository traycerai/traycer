import { useId, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { openThread, threadTitleFromText } from "@/lib/bots-in-tasks";
import { displayTitle } from "@/lib/display-title";
import { useSampledNow } from "@/lib/relative-time";
import {
  useTaskPanelStore,
  useTaskThreadFilter,
  type TaskThreadFilter,
} from "@/stores/task-bots/task-panel-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  useCourierThreadSummary,
  type CourierThreadNewest,
} from "@/stores/courier/courier-thread-summary-store";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { TaskBotSummary, TaskThreadSummary } from "./task-bots-model";
import {
  PanelEmpty,
  PanelGroupHeading,
  PanelNeedsYouDot,
  PanelRow,
} from "./task-panel-parts";
import {
  inMyThreads,
  panelTimeLabel,
  threadUnread,
  unreadFirst,
} from "./task-thread-state";
import { usePanelNodeReveal } from "./use-panel-node-reveal";
import { useTaskPanelChatDrag } from "./use-task-panel-chat-drag";
import { useInFrontOnCanvas } from "./use-task-bots";
import { useThreadDisplayTitle } from "./use-thread-display-title";

const FILTER_LABELS: Readonly<Record<TaskThreadFilter, string>> = {
  mine: "My threads",
  all: "All threads",
};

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
  const listId = useId();
  return (
    <div
      ref={region}
      className="flex flex-col"
      data-testid="task-panel-threads"
    >
      <div
        role="group"
        aria-label="Which threads"
        className="flex gap-1.5 px-2"
      >
        {(["mine", "all"] as const).map((value) => (
          <Button
            key={value}
            type="button"
            variant="muted-outline"
            size="pill"
            aria-pressed={filter === value}
            aria-controls={listId}
            onClick={() => {
              setThreadFilter(props.tabId, value);
            }}
          >
            {FILTER_LABELS[value]}
          </Button>
        ))}
      </div>
      <div id={listId} className="flex flex-col">
        {groups.length === 0 ? (
          <PanelEmpty
            text={
              props.bots.some((bot) => bot.threads.length > 0)
                ? "You don't follow any threads in this task. All threads shows the rest."
                : "No threads yet. Start one with + Thread on a bot, or hover a message and choose Create thread."
            }
            action={null}
          />
        ) : (
          groups.map(({ bot, threads }) => (
            <div key={bot.chat.id} className="flex flex-col">
              <PanelGroupHeading
                label={displayTitle(bot.chat.title, "bot")}
                count={threads.length}
                add={null}
                end={null}
              />
              {threads.map((thread) => (
                <ThreadRow
                  key={thread.chat.id}
                  epicId={props.epicId}
                  tabId={props.tabId}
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
    </div>
  );
}

function ThreadRow(props: {
  readonly epicId: string;
  readonly tabId: string;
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
  const inFront = useInFrontOnCanvas([thread.chat.id]);
  const drag = useTaskPanelChatDrag({
    epicId: props.epicId,
    viewTabId: props.tabId,
    sessionHostId,
    chat: thread.chat,
    rowKind: "thread",
    label: title,
  });
  return (
    <PanelRow
      drag={drag}
      testId="task-panel-threads-row"
      nodeId={thread.chat.id}
      lead={null}
      title={title}
      bold={props.unread}
      subtitle={newest === null ? null : newestLine(newest, bot.chat.title)}
      right={
        <>
          {thread.needsYou ? <PanelNeedsYouDot /> : null}
          <span>{props.time}</span>
        </>
      }
      active={inFront}
      onClick={() => {
        openThread(props.epicId, thread.chat.id);
      }}
    />
  );
}

/**
 * The newest message, credited to whoever the summary knows wrote it: the
 * person, or the bot. A teammate's message carries no name, rather than the
 * bot's.
 */
function newestLine(newest: CourierThreadNewest, botTitle: string): string {
  const text = threadTitleFromText(newest.text);
  if (newest.author === "you") return `You: ${text}`;
  if (newest.author === "bot")
    return `${displayTitle(botTitle, "bot")}: ${text}`;
  return text;
}
