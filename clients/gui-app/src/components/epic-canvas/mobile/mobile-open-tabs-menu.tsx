import { useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { LayoutList, SquareTerminal, X } from "lucide-react";
import { MobileNewTerminalDialog } from "@/components/epic-canvas/mobile/mobile-new-terminal-dialog";
import { MobileTileLabel } from "@/components/epic-canvas/mobile/mobile-tile-label";
import {
  tileChatHostId,
  tileChatId,
  type MobileEpicTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { useMobileEpicTiles } from "@/components/epic-canvas/mobile/use-mobile-epic-tiles";
import {
  FailedMark,
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { tileChatIdentity } from "@/components/task-bots/chat-authority";
import { isTaskBotOrThread } from "@/components/task-bots/chat-rows";
import { botActivityParts } from "@/components/task-bots/task-panel/task-thread-state";
import {
  BotNameBesideMarks,
  BotStateMarks,
} from "@/components/task-bots/task-panel/bot-state-marks";
import {
  threadsOf,
  type TaskBotState,
  type TaskBotSummary,
  type TaskChatMarks,
  type TaskChatRow,
  type TaskThreadSummary,
} from "@/components/task-bots/task-panel/task-bots-model";
import { TaskChatIndicatorScope } from "@/components/task-bots/task-panel/task-chat-indicator-scope";
import {
  useOpenTaskBotSummaries,
  useOpenTaskChatRows,
  useWrittenTaskBots,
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
import { closeTaskTile } from "@/lib/bots-in-tasks/open-task-pane";
import {
  readChatTileSurfaceOwner,
  useChatTileSurfaceRevision,
} from "@/lib/chats/chat-tile-surface-owner";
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
  const summaries = useOpenTaskBotSummaries(epicId);
  const bots = useWrittenTaskBots(epicId, summaries);
  // Every thread, written in or not: a thread's tile wears its state from its
  // first turn, before its title lists it in the Bots panel.
  const threads = threadsOf(summaries);
  // Re-read each tile's shown owner when a mounted body establishes it.
  useChatTileSurfaceRevision();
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
      : [
          {
            tile,
            shown: {
              chatId,
              hostId: tileChatHostId(tile.ref),
              ownerUserId: shownOwnerOf(epicId, tile),
            },
          },
        ];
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
            {inTask.map(({ tile, shown }) => (
              <TaskTabRow
                key={tile.instanceId}
                epicId={epicId}
                tile={tile}
                state={tabState({ bots, threads }, shown)}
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
 * A bot's marks as its row in the Bots panel draws them (what it is doing,
 * then Needs you and Failed), or a thread's: whether it needs the person,
 * else whether it works, then Failed; nothing for a thread at rest.
 */
function TaskTabState(props: { readonly state: TabState | null }): ReactNode {
  const byChatId = useThreadReadStore((state) => state.byChatId);
  const now = useSampledNow();
  const { state } = props;
  if (state === null) return null;
  if (state.kind === "bot") {
    return (
      <BotStateMarks
        state={state.state}
        activity={botActivityParts(state.state, state.bot, { byChatId }, now)}
        className="flex-1 justify-end"
      />
    );
  }
  return (
    <>
      <ThreadTabActivity state={state.state} />
      {state.state.failed ? (
        <FailedMark glyph={false} glyphTestId="thread-tab-failed-glyph" />
      ) : null}
    </>
  );
}

/** Whether a thread needs the person, else whether it works; else nothing. */
function ThreadTabActivity(props: {
  readonly state: TaskChatMarks;
}): ReactNode {
  if (props.state.needsYou !== null) {
    return (
      <StateText tone="warning">
        <NeedsYouDot />
        Needs you
      </StateText>
    );
  }
  if (props.state.activity === "idle") return null;
  return (
    <StateText tone="muted">
      <WorkingDots />
      Working
    </StateText>
  );
}

const STATE_TEXT_TONE = {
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
  | { readonly kind: "thread"; readonly state: TaskChatMarks }
  | {
      readonly kind: "bot";
      readonly state: TaskBotState;
      readonly bot: TaskChatRow;
    };

/**
 * A bot's or a thread's state as a tile on `hostId` shows it: Failed only
 * for a failure filed under that host, of its own chat when it is served
 * there or of a worker under it served there, whatever it is doing. Read
 * from the summaries the panel reads. A chat whose host is not known adds no
 * failure to a tile whose host is.
 */
function stateOnHost<State extends TaskChatMarks>(
  row: {
    readonly state: State;
    readonly failedHostIds: ReadonlyArray<string>;
  },
  hostId: string | null,
): State {
  if (!row.state.failed || hostId === null) return row.state;
  return row.failedHostIds.includes(hostId)
    ? row.state
    : { ...row.state, failed: false };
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

/**
 * Whose chat a tile shows: the owner its mounted live body has established,
 * else the owner it names (a published copy's, or the one a live tile was
 * opened for); `null` for a live tile that names none, the viewer's own.
 */
function shownOwnerOf(epicId: string, tile: MobileEpicTile): string | null {
  const named = tileChatIdentity(tile.ref)?.userId ?? null;
  if (tile.ref.type !== "chat") return named;
  return (
    readChatTileSurfaceOwner({
      epicId,
      chatId: tile.ref.id,
      hostId: tile.ref.hostId,
      instanceId: tile.instanceId,
      ownerUserId: tile.ref.ownerUserId,
    }) ?? named
  );
}

/**
 * Whether a task chat owned by `chatUserId` is the chat a tile shows. A fork
 * keeps its source's id, so a tile that names an owner (a published copy, or
 * a live tile opened for one) shows that owner's chat alone: a chat whose
 * owner differs, or is not known, is not it. A live tile that names none is
 * the viewer's own.
 */
function ownedAsShown(
  chatUserId: string | null,
  tileOwnerUserId: string | null,
): boolean {
  return tileOwnerUserId === null || chatUserId === tileOwnerUserId;
}

/** The state of the bot or thread a tile shows; `null` for neither. */
function tabState(
  rows: {
    readonly bots: ReadonlyArray<TaskBotSummary>;
    /** Every thread of the task's bots, written in or not. */
    readonly threads: ReadonlyArray<TaskThreadSummary>;
  },
  shown: {
    readonly chatId: string;
    readonly hostId: string | null;
    readonly ownerUserId: string | null;
  },
): TabState | null {
  const isShown = (chat: TaskChatRow): boolean =>
    chat.id === shown.chatId &&
    servedBy(chat.hostId, shown.hostId) &&
    ownedAsShown(chat.userId, shown.ownerUserId);
  const bot = rows.bots.find((entry) => isShown(entry.chat));
  if (bot !== undefined) {
    return {
      kind: "bot",
      state: stateOnHost(bot, shown.hostId),
      bot: bot.chat,
    };
  }
  const thread = rows.threads.find((entry) => isShown(entry.chat));
  if (thread === undefined) return null;
  return { kind: "thread", state: stateOnHost(thread, shown.hostId) };
}
