import { useChatRowMove } from "@/hooks/chats/use-chat-row-move";
import { useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { LayoutList, SquareTerminal, X } from "lucide-react";
import { MobileNewTerminalDialog } from "@/components/epic-canvas/mobile/mobile-new-terminal-dialog";
import { ChatsAheadScope } from "@/components/epic-canvas/chats-ahead-scope";
import { MobileTileLabel } from "@/components/epic-canvas/mobile/mobile-tile-label";
import {
  tileChatHostId,
  tileChatId,
  type MobileEpicTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { useMobileEpicTiles } from "@/components/epic-canvas/mobile/use-mobile-epic-tiles";
import {
  FailedIcon,
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { isTaskBotOrThread } from "@/components/task-bots/chat-rows";
import { botActivityParts } from "@/components/task-bots/task-panel/task-thread-state";
import {
  BotNameBesideMarks,
  BotStateMarks,
} from "@/components/task-bots/task-panel/bot-state-marks";
import type {
  TaskBotState,
  TaskBotSummary,
  TaskChatRow,
  TaskThreadSummary,
} from "@/components/task-bots/task-panel/task-bots-model";
import { TaskChatIndicatorScope } from "@/components/task-bots/task-panel/task-chat-indicator-scope";
import {
  useOpenTaskBots,
  useOpenTaskChatRows,
} from "@/components/task-bots/task-panel/use-task-bots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { usePausedService } from "@/stores/task-bots/paused-services-store";
import { closeTaskTile } from "@/lib/bots-in-tasks/open-task-pane";
import { useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { useUnreadReply } from "@/components/notifications/notification-indicator-context";

/** Who opens the open-tabs menu, where its trigger does not on its own. */
export interface OpenTabsMenuControl {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * The task's open tabs, listed from the name of the tab in front: the bots and
 * threads open in the task with their states, each with its close, then what
 * is open beside them and a new terminal, then the task's panel. `trigger` is
 * the name. `control` is `null` for a menu its trigger opens on a press.
 */
export function MobileOpenTabsMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly trigger: ReactNode;
  readonly control: OpenTabsMenuControl | null;
}): ReactNode {
  const { epicId, tabId, control } = props;
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [panelChosen, setPanelChosen] = useState(false);
  return (
    <>
      <DropdownMenu open={control?.open} onOpenChange={control?.onOpenChange}>
        <DropdownMenuTrigger asChild>{props.trigger}</DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          data-testid="mobile-open-tabs"
          className="w-[min(var(--container-sm),calc(var(--spacing-safe-dvw)-1rem))]"
          onCloseAutoFocus={(event) => {
            // The terminal picker or the panel takes the focus the menu would
            // hand back.
            if (terminalOpen || panelChosen) event.preventDefault();
            setPanelChosen(false);
          }}
        >
          <ChatsAheadScope>
            <OpenTabsList
              epicId={epicId}
              tabId={tabId}
              onNewTerminal={() => {
                setTerminalOpen(true);
              }}
              onPanel={() => {
                setPanelChosen(true);
                useMobileTaskPanelStore.getState().setOpen(tabId, true);
              }}
            />
          </ChatsAheadScope>
        </DropdownMenuContent>
      </DropdownMenu>
      <MobileNewTerminalDialog
        epicId={epicId}
        tabId={tabId}
        open={terminalOpen}
        onOpenChange={setTerminalOpen}
        onLaunched={null}
      />
    </>
  );
}

/**
 * Mounted with the open menu, so the task's bots are read only while it is,
 * under the notification indicators of the task's chats.
 */
function OpenTabsList(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly onNewTerminal: () => void;
  readonly onPanel: () => void;
}): ReactNode {
  const chats = useOpenTaskChatRows();
  return (
    <TaskChatIndicatorScope epicId={props.epicId} chats={chats}>
      <OpenTabsListBody {...props} />
    </TaskChatIndicatorScope>
  );
}

function OpenTabsListBody(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly onNewTerminal: () => void;
  readonly onPanel: () => void;
}): ReactNode {
  const { epicId, tabId } = props;
  const { tiles, currentInstanceId, selectTile } = useMobileEpicTiles(tabId);
  const bots = useOpenTaskBots(epicId);
  // A bot's or a thread's chat, by tile; `null` for every other tile. A
  // tile is that chat only on the host that serves it: another host's chat
  // of the same id is another chat.
  const taskChatIds = useEpicStore(
    useShallow((state) =>
      tiles.map((tile) => {
        const chatId = tileChatId(tile.ref);
        if (chatId === null) return null;
        if (!isTaskBotOrThread(state, chatId)) return null;
        const chat = Object.hasOwn(state.chats.byId, chatId)
          ? state.chats.byId[chatId]
          : undefined;
        return chat !== undefined &&
          servedBy(chat.hostId, tileChatHostId(tile.ref))
          ? chatId
          : null;
      }),
    ),
  );
  const inTask = tiles.flatMap((tile, index) => {
    const chatId = taskChatIds[index];
    return chatId === null
      ? []
      : [{ tile, chatId, hostId: tileChatHostId(tile.ref) }];
  });
  const beside = tiles.filter((_, index) => taskChatIds[index] === null);
  const select = (value: string) => {
    const tile = tiles.find((candidate) => candidate.instanceId === value);
    if (tile !== undefined) selectTile(tile.paneId, tile.instanceId);
  };
  const close = (tile: MobileEpicTile) => {
    closeTaskTile(epicId, tabId, tile.instanceId);
  };
  return (
    <>
      {inTask.length === 0 ? null : (
        <>
          <DropdownMenuLabel>
            Open in this task
            <span className="ml-1.5 tabular-nums">{inTask.length}</span>
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={currentInstanceId ?? ""}
            onValueChange={select}
          >
            {inTask.map(({ tile, chatId, hostId }) => (
              <TaskTabRow
                key={tile.instanceId}
                epicId={epicId}
                tile={tile}
                chatId={chatId}
                state={tabState(bots, chatId, hostId)}
                onClose={close}
              />
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuLabel>Open beside</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={currentInstanceId ?? ""}
        onValueChange={select}
      >
        {beside.map((tile) => (
          <MobileTileLabel
            key={tile.instanceId}
            epicId={epicId}
            tile={tile.ref}
          >
            {(label) => (
              <DropdownMenuRadioItem value={tile.instanceId}>
                {label.icon}
                <span className="min-w-0 flex-1 truncate">{label.title}</span>
                {label.detail === null ? null : (
                  <span className="max-w-[46%] shrink-0 truncate text-ui-xs text-muted-foreground">
                    {label.detail}
                  </span>
                )}
              </DropdownMenuRadioItem>
            )}
          </MobileTileLabel>
        ))}
      </DropdownMenuRadioGroup>
      <DropdownMenuItem onSelect={props.onNewTerminal}>
        <SquareTerminal aria-hidden />
        New terminal
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={props.onPanel}>
        <LayoutList aria-hidden />
        Everything in this task
      </DropdownMenuItem>
    </>
  );
}

/** A bot's or a thread's tab: its mark, its name, its state and its close. */
function TaskTabRow(props: {
  readonly chatId: string;
  readonly epicId: string;
  readonly tile: MobileEpicTile;
  /** What the tile's bot or thread is doing, read for the tile's host. */
  readonly state: TabState | null;
  readonly onClose: (tile: MobileEpicTile) => void;
}): ReactNode {
  const { tile } = props;
  return (
    <MobileTileLabel epicId={props.epicId} tile={tile.ref}>
      {(label) => (
        <div className="flex items-center gap-1">
          <DropdownMenuRadioItem
            value={tile.instanceId}
            className="min-w-0 flex-1 gap-2"
          >
            {label.icon}
            {props.state?.kind === "bot" ? (
              <BotNameBesideMarks title={label.title} className={undefined} />
            ) : (
              <span className="min-w-0 flex-1 truncate">{label.title}</span>
            )}
            <TaskTabState
              chatId={props.chatId}
              state={props.state}
              epicId={props.epicId}
            />
          </DropdownMenuRadioItem>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm-touch"
            aria-label={`Close ${label.title}`}
            className="shrink-0"
            onClick={() => {
              props.onClose(tile);
            }}
          >
            <X aria-hidden />
          </Button>
        </div>
      )}
    </MobileTileLabel>
  );
}

/**
 * A bot's marks as its row in the Bots panel draws them (what it is doing,
 * then Needs you, a paused service and Failed), or whether a thread failed,
 * needs the person, is working or waiting; nothing for a thread at rest.
 */
function TaskTabState(props: {
  readonly chatId: string;
  readonly epicId: string;
  readonly state: TabState | null;
}): ReactNode {
  const bot = props.state?.kind === "bot" ? props.state.bot : null;
  const unread = useUnreadReply(
    { epicId: props.epicId, chatId: bot?.id },
    bot?.hostId ?? null,
  );
  const pausedService = usePausedService(props.epicId, bot?.id ?? null);
  const now = useSampledNow();
  const { state } = props;
  const move = useChatRowMove(props.epicId, props.chatId);
  if (state?.kind === "bot") {
    return (
      <BotStateMarks
        state={move?.state ?? state.state}
        activity={
          move?.activity ??
          botActivityParts(state.state, state.bot, unread, now)
        }
        pausedService={pausedService}
        className="flex-1 justify-end"
      />
    );
  }
  return <ThreadTabState state={state} moving={move?.activity.word ?? null} />;
}

function ThreadTabState(props: {
  readonly state: Exclude<TabState, { kind: "bot" }> | null;
  readonly moving: string | null;
}): ReactNode {
  const state = props.moving ? { kind: "working" } : props.state;
  if (state === null) return null;
  if (state.kind === "failed") {
    return (
      <StateText tone="destructive">
        <FailedIcon />
        Failed
      </StateText>
    );
  }
  if (state.kind === "needs-you") {
    return (
      <StateText tone="warning">
        <NeedsYouDot />
        Needs you
      </StateText>
    );
  }
  if (state.kind === "waiting") {
    return <StateText tone="muted">Waiting</StateText>;
  }
  return (
    <StateText tone="muted">
      <WorkingDots />
      {props.moving ?? "Working"}
    </StateText>
  );
}

const STATE_TEXT_TONE = {
  destructive: "text-destructive",
  warning: "text-warning-foreground",
  muted: "text-muted-foreground",
} as const;

function StateText(props: {
  readonly tone: keyof typeof STATE_TEXT_TONE;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-1.5 text-ui-xs",
        STATE_TEXT_TONE[props.tone],
      )}
    >
      {props.children}
    </span>
  );
}

type TabState =
  | { readonly kind: "failed" }
  | { readonly kind: "needs-you" }
  | { readonly kind: "working" }
  | { readonly kind: "waiting" }
  | {
      readonly kind: "bot";
      readonly state: TaskBotState;
      readonly bot: TaskChatRow;
    };

/**
 * A bot's state as a tile on `hostId` shows it: Failed only for a failure
 * filed under that host, of the bot's own chat when it is served there or of a
 * direct worker served there, whatever the bot is doing. A chat whose host is
 * not known adds no failure to a tile whose host is.
 */
function stateOnHost(bot: TaskBotSummary, hostId: string | null): TaskBotState {
  if (!bot.state.failed || hostId === null) return bot.state;
  return bot.failedHostIds.includes(hostId)
    ? bot.state
    : { ...bot.state, failed: false };
}

/**
 * Whether a task chat on `chatHostId` is the chat a tile on `tileHostId`
 * shows; a chat whose host is not known is not told apart.
 */
function servedBy(
  chatHostId: string | null,
  tileHostId: string | null,
): boolean {
  return chatHostId === null || chatHostId === tileHostId;
}

function tabState(
  bots: ReadonlyArray<TaskBotSummary>,
  chatId: string,
  hostId: string | null,
): TabState | null {
  for (const bot of bots) {
    if (bot.chat.id === chatId && servedBy(bot.chat.hostId, hostId)) {
      return {
        kind: "bot",
        state: stateOnHost(bot, hostId),
        bot: bot.chat,
      };
    }
    const thread = bot.threads.find(
      (entry) =>
        entry.chat.id === chatId && servedBy(entry.chat.hostId, hostId),
    );
    if (thread === undefined) continue;
    if (threadFailedOnHost(thread, hostId)) return { kind: "failed" };
    if (thread.needsYou !== null) return { kind: "needs-you" };
    if (thread.activity === "working") return { kind: "working" };
    return thread.activity === "waiting" ? { kind: "waiting" } : null;
  }
  return null;
}

function threadFailedOnHost(
  thread: TaskThreadSummary,
  hostId: string | null,
): boolean {
  if (!thread.failed) return false;
  return hostId === null || thread.failedHostIds.includes(hostId);
}
