import { useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { LayoutList, SquareTerminal, X } from "lucide-react";
import { MobileNewTerminalDialog } from "@/components/epic-canvas/mobile/mobile-new-terminal-dialog";
import { MobileTileLabel } from "@/components/epic-canvas/mobile/mobile-tile-label";
import {
  tileChatHostId,
  tileChatId,
  tileChatIdentity,
  type MobileEpicTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { useMobileEpicTiles } from "@/components/epic-canvas/mobile/use-mobile-epic-tiles";
import {
  FailedIcon,
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { TaskChatTabMascot } from "@/components/task-bots/bot-mascot";
import { taskPanelChatList } from "@/components/task-bots/chat-rows";
import { TaskChatTabIcon } from "@/components/task-bots/task-chat-tab-icon";
import {
  agentCountWords,
  botStateParts,
} from "@/components/task-bots/task-panel/task-thread-state";
import type {
  TaskBotState,
  TaskBotSummary,
  TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import { TaskChatIndicatorScope } from "@/components/task-bots/task-panel/task-chat-indicator-scope";
import {
  useOpenTaskBots,
  useOpenTaskChatRows,
  useTaskChatFailures,
} from "@/components/task-bots/task-panel/use-task-bots";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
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
import { closeTaskTile } from "@/lib/bots-in-tasks/open-task-pane";
import { useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";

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
  const failures = useTaskChatFailures(epicId, useOpenTaskChatRows());
  // A bot's or a thread's chat, by tile; `null` for every other tile. A
  // tile is that chat only on the host that serves it: another host's chat
  // of the same id is another chat.
  const taskChatIds = useEpicStore(
    useShallow((state) =>
      tiles.map((tile) => {
        const chatId = tileChatId(tile.ref);
        if (chatId === null) return null;
        if (taskPanelChatList(state, chatId) === null) return null;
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
                state={tabState(bots, chatId, hostId, failures)}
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
                <BesideTileIcon tile={tile} icon={label.icon} />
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

/**
 * A tab listed beside the task's: an archived or orphan thread's tab still
 * wears the thread mark, and any other tile its own icon.
 */
function BesideTileIcon(props: {
  readonly tile: MobileEpicTile;
  readonly icon: ReactNode;
}): ReactNode {
  const chat = tileChatIdentity(props.tile.ref);
  return chat === null ? (
    props.icon
  ) : (
    <TaskChatTabIcon tab={chat} fallback={props.icon} />
  );
}

/** A bot's or a thread's tab: its mark, its name, its state and its close. */
function TaskTabRow(props: {
  readonly epicId: string;
  readonly tile: MobileEpicTile;
  readonly chatId: string;
  /** What the tile's bot or thread is doing, read for the tile's host. */
  readonly state: TabState | null;
  readonly onClose: (tile: MobileEpicTile) => void;
}): ReactNode {
  const { tile, chatId } = props;
  const chat = tileChatIdentity(tile.ref) ?? { chatId, ownerUserId: null };
  return (
    <MobileTileLabel epicId={props.epicId} tile={tile.ref}>
      {(label) => (
        <div className="flex items-center gap-1">
          <DropdownMenuRadioItem
            value={tile.instanceId}
            className="min-w-0 flex-1 gap-2"
          >
            <TaskChatTabIcon
              tab={chat}
              fallback={<TaskChatTabMascot chatId={chatId} />}
            />
            <span className="min-w-0 flex-1 truncate">{label.title}</span>
            <TaskTabState state={props.state} />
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
 * What a bot is doing, as the task list's card says it, or whether a thread is
 * working or needs the person; nothing for a thread at rest.
 */
function TaskTabState(props: { readonly state: TabState | null }): ReactNode {
  const byChatId = useThreadReadStore((state) => state.byChatId);
  const now = useSampledNow();
  const { state } = props;
  if (state === null) return null;
  if (state.kind === "needs-you") {
    return (
      <StateText tone="warning">
        <NeedsYouDot />
        Needs you
      </StateText>
    );
  }
  if (state.kind === "working") {
    return (
      <StateText tone="muted">
        <WorkingDots />
        {state.agents === 0 ? "Working" : agentCountWords(state.agents)}
      </StateText>
    );
  }
  const { word, detail } = botStateParts(
    state.state,
    state.bot,
    { byChatId },
    now,
  );
  if (state.state.kind === "failed") {
    return (
      <StateText tone="destructive">
        <FailedIcon />
        {word}
      </StateText>
    );
  }
  return (
    <StateText tone="muted">
      {detail === null ? word : `${word} · ${detail}`}
    </StateText>
  );
}

const STATE_TEXT_TONE = {
  warning: "text-warning-foreground",
  muted: "text-muted-foreground",
  destructive: "text-destructive",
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
  | { readonly kind: "needs-you" }
  | { readonly kind: "working"; readonly agents: number }
  | {
      readonly kind: "at-rest";
      readonly state: TaskBotState;
      readonly bot: TaskChatRow;
    };

/**
 * A resting bot's state as a tile on `hostId` shows it: Failed only for a
 * failure filed under that host, of the bot's own chat when it is served
 * there or of a thread served there. A chat whose host is not known adds no
 * failure to a tile whose host is.
 */
function restingOnHost(
  bot: TaskBotSummary,
  hostId: string | null,
  failures: ReadonlyMap<string, boolean>,
): TaskBotState {
  if (bot.state.kind !== "failed" || hostId === null) return bot.state;
  const failedHere = [
    bot.chat,
    ...bot.threads.map((thread) => thread.chat),
  ].some(
    (chat) =>
      chat.hostId === hostId &&
      failures.get(chatFailureKey(hostId, chat.id)) === true,
  );
  return failedHere ? bot.state : { kind: "idle" };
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
  failures: ReadonlyMap<string, boolean>,
): TabState | null {
  for (const bot of bots) {
    if (bot.chat.id === chatId && servedBy(bot.chat.hostId, hostId)) {
      if (bot.state.kind === "needs-you") return { kind: "needs-you" };
      if (bot.state.kind === "working") {
        return { kind: "working", agents: bot.state.agents };
      }
      return {
        kind: "at-rest",
        state: restingOnHost(bot, hostId, failures),
        bot: bot.chat,
      };
    }
    const thread = bot.threads.find(
      (entry) =>
        entry.chat.id === chatId && servedBy(entry.chat.hostId, hostId),
    );
    if (thread === undefined) continue;
    if (thread.needsYou) return { kind: "needs-you" };
    return thread.working ? { kind: "working", agents: 0 } : null;
  }
  return null;
}
