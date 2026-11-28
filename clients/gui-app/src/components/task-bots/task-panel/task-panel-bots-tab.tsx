import type { ReactNode } from "react";
import { Plus, Settings } from "lucide-react";
import {
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { openThread } from "@/lib/bots-in-tasks";
import { useSampledNow } from "@/lib/relative-time";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import type { TaskBotSummary, TaskThreadSummary } from "./task-bots-model";
import { openBotAgents, openBotTab } from "./task-panel-open";
import {
  PanelEmpty,
  PanelGroupHeading,
  PanelIconButton,
  TaskBotAvatar,
} from "./task-panel-parts";
import { botStateLine, inMyThreads, threadUnread } from "./task-thread-state";

export interface TaskBotActions {
  readonly startFreshThread:
    | ((taskId: string, botChatId: string) => void)
    | null;
  readonly openBotSettings:
    | ((taskId: string, botChatId: string) => void)
    | null;
  readonly addBot: ((taskId: string) => void) | null;
}

/** Each bot with the threads the person follows nested under it. */
export function TaskPanelBotsTab(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
  readonly actions: TaskBotActions;
}): ReactNode {
  const { epicId, actions } = props;
  const addBot = actions.addBot;
  return (
    <div className="flex flex-col" data-testid="task-panel-bots">
      <PanelGroupHeading
        label="Bots"
        count={props.bots.length}
        action={
          addBot === null ? null : (
            <PanelIconButton
              label="Add a bot"
              onClick={() => {
                addBot(epicId);
              }}
            >
              <Plus />
            </PanelIconButton>
          )
        }
      />
      {props.bots.length === 0 ? (
        <PanelEmpty text="No bots in this task yet." />
      ) : (
        props.bots.map((bot) => (
          <TaskBotBlock
            key={bot.chat.id}
            epicId={epicId}
            sessionHostId={props.sessionHostId}
            bot={bot}
            front={bot.chat.id === props.frontBotId}
            actions={actions}
          />
        ))
      )}
    </div>
  );
}

function TaskBotBlock(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bot: TaskBotSummary;
  readonly front: boolean;
  readonly actions: TaskBotActions;
}): ReactNode {
  const { epicId, bot, actions } = props;
  const now = useSampledNow();
  const byChatId = useThreadReadStore((state) => state.byChatId);
  const readState = { byChatId };
  const threads = bot.threads.filter((thread) =>
    inMyThreads(readState, thread, now),
  );
  const startFreshThread = actions.startFreshThread;
  const openBotSettings = actions.openBotSettings;
  const hasHoverActions = startFreshThread !== null || openBotSettings !== null;
  const line = botStateLine(bot.state, bot.chat, readState, now);
  return (
    <div className="flex flex-col">
      <div
        data-testid="task-panel-bot-row"
        data-chat-id={bot.chat.id}
        className={cn(
          "group/bot relative flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-foreground/6",
          props.front && "bg-foreground/6",
        )}
      >
        <TaskBotAvatar
          chatId={bot.chat.id}
          appearance={bot.chat.appearance}
          size="sm"
        />
        <div
          className={cn(
            "flex min-w-0 flex-1 flex-col gap-px",
            hasHoverActions &&
              "group-hover/bot:pe-14 group-focus-within/bot:pe-14",
          )}
        >
          <button
            type="button"
            className="min-w-0 truncate rounded-sm text-start text-ui-sm text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            onClick={() => {
              openBotTab(epicId, bot.chat, props.sessionHostId);
            }}
          >
            {bot.chat.title.length > 0 ? bot.chat.title : "Untitled bot"}
          </button>
          {bot.state.kind === "working" ? (
            <TooltipWrapper
              label="Show these agents"
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <button
                type="button"
                aria-label={`${line}: show these agents`}
                className="-mx-1 flex w-fit max-w-full min-w-0 items-center gap-1.5 truncate rounded-sm px-1 text-start text-ui-xs text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                onClick={() => {
                  openBotAgents(epicId, bot.chat, props.sessionHostId);
                }}
              >
                <WorkingDots />
                <span className="truncate">{line}</span>
              </button>
            </TooltipWrapper>
          ) : (
            <span
              className={cn(
                "flex min-w-0 items-center gap-1.5 truncate text-ui-xs",
                bot.state.kind === "needs-you"
                  ? "text-warning-foreground"
                  : "text-muted-foreground",
              )}
            >
              {bot.state.kind === "needs-you" ? <NeedsYouDot /> : null}
              <span className="truncate">{line}</span>
            </span>
          )}
        </div>
        {hasHoverActions ? (
          <span className="absolute end-1.5 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 group-focus-within/bot:flex group-hover/bot:flex">
            {openBotSettings === null ? null : (
              <PanelIconButton
                label="Bot settings"
                onClick={() => {
                  openBotSettings(epicId, bot.chat.id);
                }}
              >
                <Settings />
              </PanelIconButton>
            )}
            {startFreshThread === null ? null : (
              <PanelIconButton
                label="New thread"
                onClick={() => {
                  startFreshThread(epicId, bot.chat.id);
                }}
              >
                <Plus />
              </PanelIconButton>
            )}
          </span>
        ) : null}
      </div>
      {threads.length === 0 ? null : (
        <div className="ms-6 mb-1 flex flex-col">
          {threads.map((thread) => (
            <TaskThreadRow
              key={thread.chat.id}
              epicId={epicId}
              thread={thread}
              unread={threadUnread(readState, thread)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function TaskThreadRow(props: {
  readonly epicId: string;
  readonly thread: TaskThreadSummary;
  readonly unread: boolean;
}): ReactNode {
  const { thread } = props;
  return (
    <button
      type="button"
      data-testid="task-panel-thread-row"
      className="flex min-h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 py-0.5 text-start text-ui-sm text-foreground outline-none hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50"
      onClick={() => {
        openThread(props.epicId, thread.chat.id);
      }}
    >
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          props.unread && "font-semibold",
        )}
      >
        {thread.chat.title.length > 0 ? thread.chat.title : "Untitled thread"}
      </span>
      {thread.working ? <WorkingDots /> : null}
      {thread.needsYou ? <NeedsYouDot /> : null}
    </button>
  );
}
