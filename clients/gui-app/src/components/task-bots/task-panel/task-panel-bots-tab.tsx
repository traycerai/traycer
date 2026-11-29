import type { ReactNode } from "react";
import { Plus, Settings } from "lucide-react";
import {
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { SIDEBAR_REVEAL_HIGHLIGHT_CLASS } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { openBotSettings } from "@/components/task-bots/bot-settings-dialog-store";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { FactoryPocMarker } from "@/components/task-bots/factory-badge";
import { useFactoryContactChatId } from "@/components/task-bots/listed-task";
import {
  addBotAction,
  botStartsThreads,
} from "@/components/task-bots/task-panel-actions";
import { openThread, startFreshThread } from "@/lib/bots-in-tasks";
import { useSampledNow } from "@/lib/relative-time";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { useThreadReads } from "@/stores/task-bots/thread-read-store";
import type {
  TaskBotSummary,
  TaskChatRow,
  TaskThreadSummary,
} from "./task-bots-model";
import { openBotAgents, openBotTab } from "./task-panel-open";
import {
  PanelEmpty,
  PanelGroupHeading,
  PanelIconButton,
} from "./task-panel-parts";
import {
  botStateLine,
  inMyThreads,
  threadUnread,
  unreadFirst,
} from "./task-thread-state";
import { usePanelNodeReveal } from "./use-panel-node-reveal";
import { useThreadDisplayTitle } from "./use-thread-display-title";

/** Each bot with the threads the person follows nested under it. */
export function TaskPanelBotsTab(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
}): ReactNode {
  const { epicId } = props;
  const addBot = addBotAction;
  const region = usePanelNodeReveal<HTMLDivElement>(props.bots);
  const contactChatId = useFactoryContactChatId(epicId);
  return (
    <div ref={region} className="flex flex-col" data-testid="task-panel-bots">
      <PanelGroupHeading
        label="Bots"
        count={props.bots.length}
        end={null}
        add={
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
            contact={bot.chat.id === contactChatId}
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
  /** The bot a factory's people talk to. */
  readonly contact: boolean;
}): ReactNode {
  const { epicId, bot } = props;
  const now = useSampledNow();
  const byChatId = useThreadReads([
    bot.chat.id,
    ...bot.threads.map((thread) => thread.chat.id),
  ]);
  const readState = { byChatId };
  const threads = unreadFirst(
    readState,
    bot.threads.filter((thread) => inMyThreads(readState, thread)),
  );
  const startsThreads = botStartsThreads(bot.chat.hostId, props.sessionHostId);
  const line = botStateLine(bot.state, bot.chat, readState, now);
  return (
    <div className="flex flex-col">
      <div
        data-testid="task-panel-bot-row"
        data-chat-id={bot.chat.id}
        data-sidebar-node-id={bot.chat.id}
        className={cn(
          "group/bot relative flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-foreground/6",
          SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
          props.front && "bg-foreground/6",
        )}
      >
        <BotMascot
          chatId={bot.chat.id}
          appearance={bot.chat.appearance ?? null}
          size="sm"
        />
        <div
          className={cn(
            "flex min-w-0 flex-1 flex-col gap-px",
            startsThreads
              ? "group-focus-within/bot:pe-14 group-hover/bot:pe-14"
              : "group-focus-within/bot:pe-7 group-hover/bot:pe-7",
          )}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              className="min-w-0 truncate rounded-sm text-start text-ui-sm text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              onClick={() => {
                openBotTab(epicId, bot.chat, props.sessionHostId);
              }}
            >
              {bot.chat.title.length > 0 ? bot.chat.title : "Untitled bot"}
            </button>
            {props.contact ? <FactoryPocMarker /> : null}
          </div>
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
        <span className="absolute end-1.5 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 group-focus-within/bot:flex group-hover/bot:flex">
          <PanelIconButton
            label="Bot settings"
            onClick={() => {
              openBotSettings(epicId, bot.chat.id);
            }}
          >
            <Settings />
          </PanelIconButton>
          {startsThreads && bot.settled ? (
            <TooltipWrapper
              label="New thread"
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <Button
                type="button"
                variant="secondary"
                size="icon-xs"
                aria-label="New thread"
                onClick={(event) => {
                  event.stopPropagation();
                  startFreshThread(epicId, bot.chat.id);
                }}
              >
                <Plus />
              </Button>
            </TooltipWrapper>
          ) : null}
        </span>
      </div>
      {threads.length === 0 ? null : (
        <div className="ms-5.5 mb-1 flex flex-col">
          {threads.map((thread) => (
            <TaskThreadRow
              key={thread.chat.id}
              epicId={epicId}
              sessionHostId={props.sessionHostId}
              bot={bot.chat}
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
  readonly sessionHostId: string;
  readonly bot: TaskChatRow;
  readonly thread: TaskThreadSummary;
  readonly unread: boolean;
}): ReactNode {
  const { thread } = props;
  const title = useThreadDisplayTitle({
    epicId: props.epicId,
    thread: thread.chat,
    bot: props.bot,
    sessionHostId: props.sessionHostId,
  });
  return (
    <button
      type="button"
      data-testid="task-panel-thread-row"
      className={cn(
        "relative ms-3 flex min-h-7 min-w-0 items-center gap-2 rounded-md px-2 py-0.5 text-start text-ui-sm outline-none hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50",
        // The elbow from the bot down to this thread: the first one starts
        // at the bot's row, each later one runs on from the thread above.
        "before:pointer-events-none before:absolute before:-start-3 before:-top-4 before:h-[calc(50%+1rem)] before:w-2.25 before:rounded-es-md before:border-s-[1.5px] before:border-b-[1.5px] before:border-border first:before:-top-0.75 first:before:h-[calc(50%+0.1875rem)]",
        props.unread ? "font-semibold text-foreground" : "text-foreground/75",
      )}
      onClick={() => {
        openThread(props.epicId, thread.chat.id);
      }}
    >
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {thread.working ? <WorkingDots /> : null}
      {thread.needsYou ? <NeedsYouDot /> : null}
    </button>
  );
}
