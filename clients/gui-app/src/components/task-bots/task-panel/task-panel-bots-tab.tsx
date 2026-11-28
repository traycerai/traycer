import type { ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { MoreHorizontal, Plus, Settings } from "lucide-react";
import {
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { SIDEBAR_REVEAL_HIGHLIGHT_CLASS } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import type { LeftPanelSlotProps } from "@/components/epic-canvas/sidebar/left-panel-registry";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { openBotSettings } from "@/components/task-bots/bot-settings-dialog-store";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { FactoryPocMarker } from "@/components/task-bots/factory-badge";
import { useFactoryContactChatId } from "@/components/task-bots/listed-task";
import {
  addBotAction,
  botStartsThreads,
} from "@/components/task-bots/task-panel-actions";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SET_CHAT_ARCHIVED_METHOD } from "@/hooks/epic/use-chat-archive-support";
import { useEpicArchiveChats } from "@/hooks/epic/use-epic-chat-mutations";
import { useRecordWriteServingHostId } from "@/hooks/epic/use-epic-record-mutation-client";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { openThread, startFreshThread } from "@/lib/bots-in-tasks";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { epicMutationKeys } from "@/lib/query-keys";
import { useSampledNow } from "@/lib/relative-time";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useChatArchiveVisibility,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useThreadReads } from "@/stores/task-bots/thread-read-store";
import type {
  ArchivedTaskBot,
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
import {
  useArchivedTaskBots,
  useFrontBotChatId,
  useOpenTaskBots,
} from "./use-task-bots";
import { useThreadDisplayTitle } from "./use-thread-display-title";

/**
 * The Bots panel: each bot with the threads the person follows nested under
 * it, and the removed bots when the task's archive view asks for them.
 */
export function BotsPanelBody(props: LeftPanelSlotProps): ReactNode {
  const { epicId } = props;
  const sessionHostId = useOpenEpicHandle().hostId;
  const bots = useOpenTaskBots(epicId);
  const frontBotId = useFrontBotChatId(props.tabId);
  const region = usePanelNodeReveal<HTMLDivElement>(bots);
  const contactChatId = useFactoryContactChatId(epicId);
  const archiveVisibility = useChatArchiveVisibility(epicId);
  const showActive = archiveVisibility !== CHAT_ARCHIVE_VISIBILITY.Archived;
  const showArchived = archiveVisibility !== CHAT_ARCHIVE_VISIBILITY.Unarchived;
  return (
    <div
      ref={region}
      className="flex flex-col px-1.5 pb-2"
      data-testid="task-panel-bots"
    >
      {showActive && bots.length === 0 ? (
        <PanelEmpty text="No bots in this task yet." />
      ) : null}
      {showActive
        ? bots.map((bot) => (
            <TaskBotBlock
              key={bot.chat.id}
              epicId={epicId}
              sessionHostId={sessionHostId}
              bot={bot}
              front={bot.chat.id === frontBotId}
              contact={bot.chat.id === contactChatId}
            />
          ))
        : null}
      {showArchived ? (
        <ArchivedBots epicId={epicId} sessionHostId={sessionHostId} />
      ) : null}
    </div>
  );
}

/** The Bots panel's header actions: the archive view and a new bot. */
export function BotsPanelActions(props: LeftPanelSlotProps): ReactNode {
  const addBot = addBotAction;
  return (
    <div className="flex items-center gap-0.5">
      <BotsMoreMenu epicId={props.epicId} />
      {addBot === null ? null : (
        <PanelIconButton
          label="Add a bot"
          onClick={() => {
            addBot(props.epicId);
          }}
        >
          <Plus />
        </PanelIconButton>
      )}
    </div>
  );
}

/**
 * The header's More menu, drawn while there is an archived bot to show or the
 * archive view is on. It shares the task's archive view with the agent tree.
 */
function BotsMoreMenu(props: { readonly epicId: string }): ReactNode {
  const { epicId } = props;
  const archiveVisibility = useChatArchiveVisibility(epicId);
  const archivedCount = useArchivedTaskBots().length;
  const placement = useColumnOverlayPlacement("row");
  const showing = archiveVisibility !== CHAT_ARCHIVE_VISIBILITY.Unarchived;
  if (!showing && archivedCount === 0) return null;
  return (
    <DropdownMenu>
      <TooltipWrapper
        label="More bot actions"
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label="More bot actions"
            data-testid="task-panel-bots-more"
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent
        side={placement?.side ?? "bottom"}
        align={placement?.align ?? "end"}
        sideOffset={8}
      >
        <DropdownMenuCheckboxItem
          checked={showing}
          onCheckedChange={(checked) => {
            useLeftPanelStore
              .getState()
              .setChatArchiveVisibility(
                epicId,
                
                checked
                  ? CHAT_ARCHIVE_VISIBILITY.Archived
                  : CHAT_ARCHIVE_VISIBILITY.Unarchived,
              );
          }}
        >
          Show archived bots
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ArchivedBots(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
}): ReactNode {
  const archived = useArchivedTaskBots();
  return (
    <>
      <PanelGroupHeading
        label="Archived"
        count={archived.length}
        action={null}
      />
      {archived.length === 0 ? (
        <PanelEmpty text="No archived bots." />
      ) : (
        archived.map((bot) => (
          <ArchivedBotRow
            key={bot.chat.id}
            epicId={props.epicId}
            sessionHostId={props.sessionHostId}
            bot={bot}
          />
        ))
      )}
    </>
  );
}

/**
 * A removed bot, with Restore: the bot first, then its archived threads, the
 * reverse of Remove bot's order, so a thread never comes back without its bot.
 */
function ArchivedBotRow(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bot: ArchivedTaskBot;
}): ReactNode {
  const { epicId, sessionHostId, bot } = props;
  const hostId = bot.chat.hostId ?? sessionHostId;
  const servingHostId = useRecordWriteServingHostId(
    hostId,
    "epic.setChatArchived",
  );
  const supported = useHostSupportsMethod(
    servingHostId,
    SET_CHAT_ARCHIVED_METHOD,
  );
  const canEdit = isEditableRole(useEpicPermissionRole());
  const archiveChats = useEpicArchiveChats();
  const restore = useMutation<void>({
    mutationKey: epicMutationKeys.restoreBot(),
    mutationFn: async () => {
      const target = (chatId: string) => ({
        chatId,
        hostId,
        selectedRows: 1,
        coveredRows: () => 1,
      });
      const [restored] = await archiveChats.mutateAsync({
        epicId,
        archived: false,
        chats: [target(bot.chat.id)],
      });
      if (restored.status !== "fulfilled" || bot.threadIds.length === 0) {
        return;
      }
      await archiveChats.mutateAsync({
        epicId,
        archived: false,
        chats: bot.threadIds.map(target),
      });
    },
  });
  const threads = bot.threadIds.length;
  return (
    <div
      data-testid="task-panel-archived-bot-row"
      data-chat-id={bot.chat.id}
      className="flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5"
    >
      <BotMascot
        chatId={bot.chat.id}
        appearance={bot.chat.appearance ?? null}
        size="sm"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="truncate text-ui-sm text-muted-foreground">
          {bot.chat.title.length > 0 ? bot.chat.title : "Untitled bot"}
        </span>
        <span className="truncate text-ui-xs text-muted-foreground">
          {threads === 1 ? "1 thread" : `${String(threads)} threads`}
        </span>
      </div>
      {canEdit && supported ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={restore.isPending}
          onClick={() => {
            restore.mutate();
          }}
        >
          Restore
          {restore.isPending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
        </Button>
      ) : null}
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
            <PanelIconButton
              label="New thread"
              onClick={() => {
                startFreshThread(epicId, bot.chat.id);
              }}
            >
              <Plus />
            </PanelIconButton>
          ) : null}
        </span>
      </div>
      {threads.length === 0 ? null : (
        <div className="ms-6 mb-1 flex flex-col">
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
        {title}
      </span>
      {thread.working ? <WorkingDots /> : null}
      {thread.needsYou ? <NeedsYouDot /> : null}
    </button>
  );
}
