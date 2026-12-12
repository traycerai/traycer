import {
  use,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useMutation } from "@tanstack/react-query";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import { Lock, Plus, Settings } from "lucide-react";
import {
  FailedIcon,
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { SIDEBAR_REVEAL_HIGHLIGHT_CLASS } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { openBotSettings } from "@/components/task-bots/bot-settings-dialog-store";
import { OverlayAnchorHoldContext } from "@/components/ui/overlay-anchor-hold";
import { useVirtualRowPin } from "@/components/epic-canvas/sidebar/virtual-row-pins";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import {
  addBotAction,
  botStartsThreads,
} from "@/components/task-bots/task-panel-actions";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { SET_CHAT_ARCHIVED_METHOD } from "@/hooks/epic/use-chat-archive-support";
import { useEpicArchiveChats } from "@/hooks/epic/use-epic-chat-mutations";
import {
  readRecordWriteServingHostId,
  useRecordWriteServingHostId,
} from "@/hooks/epic/use-epic-record-mutation-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import {
  readHostMethodSupport,
  useHostSupportsMethod,
} from "@/hooks/host/use-host-supports-method";
import { openThread, startFreshThread } from "@/lib/bots-in-tasks";
import {
  CHAT_POWERS_ROW_LINE,
  SET_ASIDE_REPORT_CONTEXT,
  type ChatPowers,
} from "@/lib/bots-in-tasks/chat-powers";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { subscribeRecordWriteRouting } from "@/lib/host/owner-gone-write-routing";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  useEpicPermissionRole,
  useEpicSnapshotLoaded,
} from "@/lib/epic-selectors";
import { epicMutationKeys } from "@/lib/query-keys";
import { useSampledNow } from "@/lib/relative-time";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useChatArchiveVisibility,
} from "@/stores/epics/left-panel-store";
import { useSidebarNodeRevealRequest } from "@/stores/epics/sidebar-node-reveal-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import type {
  ArchivedTaskBot,
  TaskBotSummary,
  TaskChatRow,
  TaskThreadSummary,
} from "./task-bots-model";
import {
  TaskBotsSearchField,
  TaskBotsSearchResults,
} from "./task-panel-bots-search";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";
import { openBotAgents, openBotTab } from "./task-panel-open";
import {
  PanelEmpty,
  PanelGroupHeading,
  PanelIconButton,
  PanelListHeading,
  PanelNeedsYouDot,
} from "./task-panel-parts";
import {
  botStateLine,
  inMyThreads,
  threadUnread,
  unreadFirst,
} from "./task-thread-state";
import {
  TaskPanelVirtualList,
  type PanelVirtualRow,
} from "./task-panel-virtual-list";
import { useOpenCloudTaskChat } from "./use-open-cloud-task-chat";
import { stopRowDrag, useTaskPanelChatDrag } from "./use-task-panel-chat-drag";
import { TeammateBotRow } from "./task-panel-teammate-rows";
import { useArchivedTaskBots, useInFrontOnCanvas } from "./use-task-bots";
import {
  ListNamedByPanelHeaderContext,
  TaskBotsSearchingContext,
} from "./task-rail-context";
import { TeammateTaskBotsContext } from "./use-teammate-task-bots";
import { useThreadDisplayTitle } from "./use-thread-display-title";
import { usePanelSetAside } from "./use-panel-set-aside";

/**
 * Each bot with the threads the person follows nested under it, and the
 * removed bots while the task's archive view asks for them, under a search
 * box whose results take the list's place while it holds a query.
 */
interface TaskPanelBotsTabProps {
  readonly epicId: string;
  /** The panel's view tab: a row dragged to a message box mentions in it. */
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
}

export function TaskPanelBotsTab(props: TaskPanelBotsTabProps): ReactNode {
  const [query, setQuery] = useState("");
  useReportSearching(query.trim().length > 0);
  // A reveal lands on a list row, so it clears any query hiding that row.
  const reveal = useSidebarNodeRevealRequest(useEpicViewTabId() ?? "");
  const [seenReveal, setSeenReveal] = useState(reveal);
  if (reveal !== seenReveal) {
    setSeenReveal(reveal);
    if (reveal !== null) setQuery("");
  }
  return <TaskBotsList {...props} query={query} setQuery={setQuery} />;
}

/** Reports whether search results replace the list in the column header. */
function useReportSearching(searching: boolean): void {
  const setSearching = use(TaskBotsSearchingContext)?.setSearching ?? null;
  useEffect(() => {
    if (setSearching === null) return undefined;
    setSearching(searching);
    return () => {
      setSearching(false);
    };
  }, [searching, setSearching]);
}

function TaskBotsList(
  props: TaskPanelBotsTabProps & {
    readonly query: string;
    readonly setQuery: (query: string) => void;
  },
): ReactNode {
  const { epicId } = props;
  const isSetAside = usePanelSetAside();
  const reportAvailable = useDesktopDialogStore(
    (state) => state.reportIssueAvailable,
  );
  const pendingBots = useMutationStateOf(
    { mutationKey: epicMutationKeys.restoreBot(), status: "pending" },
    (mutation) =>
      mutation.options.meta?.taskPanelEpicId === epicId
        ? mutation.options.meta.taskPanelRestoreKey
        : null,
  );
  const pendingThreads = useMutationStateOf(
    { mutationKey: epicMutationKeys.restoreBotThreads(), status: "pending" },
    (mutation) =>
      mutation.options.meta?.taskPanelEpicId === epicId
        ? mutation.options.meta.taskPanelRestoreKey
        : null,
  );
  const pendingRestores = new Set(
    [...pendingBots, ...pendingThreads].filter(
      (value): value is string => typeof value === "string",
    ),
  );
  const addBot = addBotAction;
  const closeDrawer = useTaskPanelDrawerClose();
  const showArchived =
    useChatArchiveVisibility(epicId) !== CHAT_ARCHIVE_VISIBILITY.Unarchived;
  const { query } = props;
  const searching = query.trim().length > 0;
  const archived = useArchivedTaskBots(showArchived && !searching);
  const teammateBots = use(TeammateTaskBotsContext);
  const headingless = use(ListNamedByPanelHeaderContext);
  const open = useOpenCloudTaskChat(epicId);
  const byChatId = useThreadReadStore((state) => state.byChatId);
  const loaded = useEpicSnapshotLoaded();
  const canEdit = isEditableRole(useEpicPermissionRole());
  const sessionHostId = useEpicSessionHostId();
  const restoreHostIds = restoreHostsForPanel({
    showArchived: showArchived && !searching,
    canEdit,
    archived,
    bots: props.bots,
    sessionHostId: props.sessionHostId,
  });
  useSyncExternalStore(subscribeRecordWriteRouting, () =>
    JSON.stringify(
      restoreHostIds.map((host) => canRestoreOnHost(host, sessionHostId)),
    ),
  );
  const focusChats = new Map<string, TaskChatRow>();
  const buildRows = (): PanelVirtualRow[] => {
    const readState = { byChatId };
    const rows = botsHeadingRows(
      headingless,
      props.bots.length + teammateBots.length,
      epicId,
      closeDrawer,
    );
    if (props.bots.length === 0 && !loaded)
      rows.push({
        key: "empty:bots",
        nodeId: null,
        estimate: 28,
        content: <PanelEmpty text={null} action={null} />,
      });
    for (const bot of props.bots) {
      focusChats.set(`bot:${bot.chat.id}`, bot.chat);
      const threads = unreadFirst(
        readState,
        bot.threads.filter((thread) => inMyThreads(readState, thread)),
      );
      const ids = threads.map((thread) => thread.chat.id);
      const hasArchived = showArchived && bot.archivedThreadIds.length > 0;
      rows.push({
        key: `bot:${bot.chat.id}`,
        nodeId: bot.chat.id,
        estimate: 48,
        content: (
          <TaskBotFlatRow
            epicId={epicId}
            tabId={props.tabId}
            sessionHostId={props.sessionHostId}
            bot={bot}
            front={bot.chat.id === props.frontBotId}
            threads={ids}
            thread={null}
            first={false}
            last={threads.length === 0}
            hasArchived={hasArchived}
            unread={false}
          />
        ),
      });
      threads.forEach((thread, index) => {
        focusChats.set(`thread:${thread.chat.id}`, thread.chat);
        rows.push({
          key: `thread:${thread.chat.id}`,
          nodeId: null,
          estimate: 29,
          content: (
            <TaskBotFlatRow
              epicId={epicId}
              tabId={props.tabId}
              sessionHostId={props.sessionHostId}
              bot={bot}
              front={bot.chat.id === props.frontBotId}
              threads={ids}
              thread={thread}
              first={index === 0}
              last={index === threads.length - 1}
              hasArchived={hasArchived}
              unread={threadUnread(readState, thread)}
            />
          ),
        });
      });
      if (hasArchived)
        rows.push({
          key: `archived-threads:${bot.chat.id}`,
          nodeId: null,
          estimate: 28,
          content: (
            <div className="pb-[calc(var(--spacing)+1px)]">
              <ArchivedThreadsRow
                epicId={epicId}
                sessionHostId={props.sessionHostId}
                bot={bot}
                pending={pendingRestores.has(`archived-threads:${bot.chat.id}`)}
              />
            </div>
          ),
        });
    }
    for (const bot of teammateBots)
      rows.push({
        key: `teammate:${bot.key}`,
        nodeId: null,
        estimate: 48,
        content: <TeammateBotRow epicId={epicId} bot={bot} open={open} />,
      });
    if (showArchived) {
      rows.push({
        key: "heading:archived",
        nodeId: null,
        estimate: 28,
        content: (
          <PanelGroupHeading
            label="Archived"
            count={archived.length}
            add={null}
            end={null}
          />
        ),
      });
      if (archived.length === 0)
        rows.push({
          key: "empty:archived",
          nodeId: null,
          estimate: 28,
          content: <PanelEmpty text="No archived bots." action={null} />,
        });
      for (const bot of archived)
        rows.push({
          key: `archived:${bot.chat.id}`,
          nodeId: null,
          estimate: 48,
          content: (
            <ArchivedBotRow
              epicId={epicId}
              sessionHostId={props.sessionHostId}
              bot={bot}
              pending={pendingRestores.has(`archived:${bot.chat.id}`)}
            />
          ),
        });
    }
    return rows;
  };
  const rows = searching ? [] : buildRows();
  const restoreHosts = searching
    ? new Map<string, string>()
    : restoreHostsByRow(archived, props.bots, props.sessionHostId);
  const shownRows = searchRows({ ...props, showArchived, searching, rows });
  return (
    <>
      <TaskBotsSearchField value={query} onValueChange={props.setQuery} />
      <TaskPanelVirtualList
        rows={shownRows}
        testId="task-panel-bots"
        canFocusRow={(key, cache) =>
          canFocusBotRow(key, {
            cache,
            restoreHosts,
            pendingRestores,
            canEdit,
            sessionHostId,
            focusChats,
            reportAvailable,
            isSetAside,
            addBotAvailable: addBot !== null,
          })
        }
      />
    </>
  );
}

function restoreHostsByRow(
  archived: ReadonlyArray<ArchivedTaskBot>,
  bots: ReadonlyArray<TaskBotSummary>,
  sessionHostId: string,
): Map<string, string> {
  const hosts = new Map<string, string>();
  for (const bot of archived)
    hosts.set(`archived:${bot.chat.id}`, bot.chat.hostId ?? sessionHostId);
  for (const bot of bots)
    hosts.set(
      `archived-threads:${bot.chat.id}`,
      bot.chat.hostId ?? sessionHostId,
    );
  return hosts;
}

function botsHeadingRows(
  headingless: boolean,
  count: number,
  epicId: string,
  closeDrawer: (() => void) | null,
): PanelVirtualRow[] {
  if (headingless) return [];
  const addBot = addBotAction;
  return [
    {
      key: "heading:bots",
      nodeId: null,
      estimate: 28,
      content: (
        <PanelListHeading
          label="Bots"
          count={count}
          add={
            addBot === null ? null : (
              <PanelIconButton
                label="Add a bot"
                onClick={() => {
                  const focusedOpenBot = addBot(epicId);
                  // A new bot closes the drawer when its tile opens; a failed
                  // create keeps it open over the error.
                  if (focusedOpenBot && closeDrawer !== null) closeDrawer();
                }}
              >
                <Plus />
              </PanelIconButton>
            )
          }
        />
      ),
    },
  ];
}

function searchRows(
  props: TaskPanelBotsTabProps & {
    readonly query: string;
    readonly showArchived: boolean;
    readonly searching: boolean;
    readonly rows: PanelVirtualRow[];
  },
): PanelVirtualRow[] {
  return [
    ...(props.searching
      ? [
          {
            key: "search-results",
            nodeId: null,
            estimate: 80,
            content: (
              <TaskBotsSearchResults
                epicId={props.epicId}
                sessionHostId={props.sessionHostId}
                query={props.query}
                bots={props.bots}
                showArchived={props.showArchived}
              />
            ),
          },
        ]
      : props.rows),
  ];
}

function restoreHostsForPanel(input: {
  readonly showArchived: boolean;
  readonly canEdit: boolean;
  readonly archived: readonly ArchivedTaskBot[];
  readonly bots: readonly TaskBotSummary[];
  readonly sessionHostId: string;
}): string[] {
  if (!input.showArchived || !input.canEdit) return [];
  return [
    ...new Set([
      ...input.archived.map((bot) => bot.chat.hostId ?? input.sessionHostId),
      ...input.bots
        .filter((bot) => bot.archivedThreadIds.length > 0)
        .map((bot) => bot.chat.hostId ?? input.sessionHostId),
    ]),
  ];
}

function canFocusBotRow(
  key: string,
  input: {
    readonly cache: Map<string, boolean>;
    readonly restoreHosts: ReadonlyMap<string, string>;
    readonly pendingRestores: ReadonlySet<string>;
    readonly canEdit: boolean;
    readonly sessionHostId: string | null;
    readonly focusChats: ReadonlyMap<string, TaskChatRow>;
    readonly reportAvailable: boolean;
    readonly isSetAside: (chat: TaskChatRow) => boolean;
    readonly addBotAvailable: boolean;
  },
): boolean {
  if (key === "heading:archived" || key.startsWith("empty:")) return false;
  if (key === "heading:bots") return input.addBotAvailable;
  const chat = input.focusChats.get(key);
  if (chat !== undefined)
    return input.reportAvailable || !input.isSetAside(chat);
  if (input.pendingRestores.has(key)) return false;
  const host = input.restoreHosts.get(key);
  if (host === undefined) return true;
  if (!input.canEdit) return false;
  const cached = input.cache.get(host);
  if (cached !== undefined) return cached;
  const supported = canRestoreOnHost(host, input.sessionHostId);
  input.cache.set(host, supported);
  return supported;
}

function canRestoreOnHost(
  hostId: string,
  sessionHostId: string | null,
): boolean {
  const servingHost = readRecordWriteServingHostId(
    hostId,
    "epic.setChatArchived",
    sessionHostId,
  );
  return readHostMethodSupport(servingHost, SET_CHAT_ARCHIVED_METHOD) === true;
}

/** Whether the person may restore chats that `hostId` holds. */
function useCanRestoreChats(hostId: string): boolean {
  const servingHostId = useRecordWriteServingHostId(
    hostId,
    "epic.setChatArchived",
  );
  const supported = useHostSupportsMethod(
    servingHostId,
    SET_CHAT_ARCHIVED_METHOD,
  );
  return isEditableRole(useEpicPermissionRole()) && supported;
}

function restoreTarget(hostId: string, chatId: string) {
  return { chatId, hostId, selectedRows: 1, coveredRows: () => 1 };
}

/**
 * An archived bot, with Restore: the bot first, then its archived threads,
 * then its archived agents, the reverse of Archive bot's order, so nothing
 * comes back without its bot. Its name wraps rather than truncates: the name
 * is how the person tells which bot to bring back.
 */
function ArchivedBotRow(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bot: ArchivedTaskBot;
  readonly pending: boolean;
}): ReactNode {
  const { epicId, sessionHostId, bot } = props;
  const hostId = bot.chat.hostId ?? sessionHostId;
  const canRestore = useCanRestoreChats(hostId);
  const archiveChats = useEpicArchiveChats();
  const restore = useMutation<void>({
    mutationKey: epicMutationKeys.restoreBot(),
    meta: {
      taskPanelEpicId: epicId,
      taskPanelRestoreKey: `archived:${bot.chat.id}`,
    },
    mutationFn: async () => {
      const target = (chatId: string) => restoreTarget(hostId, chatId);
      const [restored] = await archiveChats.mutateAsync({
        epicId,
        archived: false,
        chats: [target(bot.chat.id)],
      });
      if (restored.status !== "fulfilled") return;
      if (bot.threadIds.length > 0) {
        await archiveChats.mutateAsync({
          epicId,
          archived: false,
          chats: bot.threadIds.map(target),
        });
      }
      if (bot.agents.length > 0) {
        await archiveChats.mutateAsync({
          epicId,
          archived: false,
          chats: bot.agents.map((agent) =>
            restoreTarget(agent.hostId ?? hostId, agent.id),
          ),
        });
      }
    },
  });
  const pending = props.pending || restore.isPending;
  useVirtualRowPin(`archived:${bot.chat.id}`, pending);
  const threads = bot.threadIds.length;
  const agents = bot.agents.length;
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
        <span className="text-ui-sm wrap-anywhere text-muted-foreground">
          {displayTitle(bot.chat.title, "bot")}
        </span>
        <span className="truncate text-ui-xs text-muted-foreground">
          {[
            threads === 1 ? "1 thread" : `${String(threads)} threads`,
            ...(agents === 0
              ? []
              : [agents === 1 ? "1 worker" : `${String(agents)} workers`]),
          ].join(", ")}
        </span>
      </div>
      {canRestore ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={pending}
          onClick={() => {
            restore.mutate();
          }}
        >
          Restore
          {pending ? (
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

/**
 * The room a bot row's text leaves for its gear, and its + when it has one:
 * in the phone's drawer, finger-sized controls.
 */
function botControlsInset(
  startsThreads: boolean,
  revealed: boolean,
  inDrawer: boolean,
): string {
  if (inDrawer) return startsThreads ? "pe-24" : "pe-12";
  if (revealed) return startsThreads ? "pe-14" : "pe-7";
  return startsThreads
    ? "group-focus-within/bot:pe-14 group-hover/bot:pe-14"
    : "group-focus-within/bot:pe-7 group-hover/bot:pe-7";
}

function TaskBotFlatRow(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bot: TaskBotSummary;
  readonly front: boolean;
  readonly threads: readonly string[];
  readonly thread: TaskThreadSummary | null;
  readonly first: boolean;
  readonly last: boolean;
  readonly hasArchived: boolean;
  readonly unread: boolean;
}): ReactNode {
  const { bot, thread } = props;
  const now = useSampledNow();
  const byChatId = useThreadReadStore((state) => state.byChatId);
  const threadInFront = useInFrontOnCanvas(props.threads);
  const revealed = useTaskPanelDrawerClose() !== null;
  const grouped = props.threads.length > 0 && (props.front || threadInFront);
  const filled: boolean = props.front && !grouped;
  if (thread === null) {
    return (
      <div
        className={cn(
          grouped && "rounded-t-lg bg-foreground/6",
          props.last && !props.hasArchived && "mb-px",
        )}
      >
        <TaskBotRow
          epicId={props.epicId}
          tabId={props.tabId}
          sessionHostId={props.sessionHostId}
          bot={bot}
          filled={filled}
          line={botStateLine(bot.state, bot.chat, { byChatId }, now)}
          startsThreads={botStartsThreads(bot.chat.hostId, props.sessionHostId)}
          revealed={revealed}
        />
      </div>
    );
  }
  return (
    <div
      className={cn(
        grouped && "bg-foreground/6",
        grouped && props.last && "rounded-b-lg",
        props.last && !props.hasArchived && "mb-px",
      )}
    >
      <div
        className={cn(
          "ms-5.5 me-1.5 flex flex-col",
          !props.first && "pt-px",
          props.last && "pb-1",
        )}
      >
        <TaskThreadRow
          epicId={props.epicId}
          tabId={props.tabId}
          sessionHostId={props.sessionHostId}
          bot={bot.chat}
          thread={thread}
          unread={props.unread}
          first={props.first}
        />
      </div>
    </div>
  );
}

/**
 * The bot's own row: its mascot, name and state, with the gear and + at the
 * end. The name is the row's one open control, and its overlay covers the
 * whole row, so a press anywhere that is not another control opens the bot.
 * Every other control comes after the name and is positioned, so it paints
 * above that overlay and keeps its own press.
 *
 * The row drags to a message box to mention the bot. The gear, the + and the
 * state link keep their press from starting it.
 *
 * While the task's chats are updated, a bot that carries a reason says so in
 * its state line, working or not. One set aside does not open: its name is no
 * control, and Report stands where the gear and the + would be.
 */
function TaskBotRow(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bot: TaskBotSummary;
  /** Whether the row draws the in-front fill itself, outside a filled block. */
  readonly filled: boolean;
  readonly line: string;
  readonly startsThreads: boolean;
  readonly revealed: boolean;
}): ReactNode {
  const { epicId, bot, line, startsThreads, revealed } = props;
  const title = displayTitle(bot.chat.title, "bot");
  const holdAnchor = use(OverlayAnchorHoldContext);
  const powers = useChatRowPowers(bot.chat.id, bot.chat.hostId);
  // A set-aside row offers Report and nothing else, so it is always shown.
  const controlsShown = revealed || powers === "set-aside";
  // A thread is started only under a chat a person may write to, as its
  // message box says: not while it is being updated, could not be checked,
  // or is not answered for yet. Its computer refuses one anyway.
  const offersThread = startsThreads && powers === "full";
  const {
    setNodeRef: dragRef,
    onPointerDown,
    isDragging,
    cursorClass,
  } = useTaskPanelChatDrag({
    epicId,
    viewTabId: props.tabId,
    sessionHostId: props.sessionHostId,
    chat: bot.chat,
    rowKind: "bot",
    label: title,
  });
  return (
    <div
      ref={dragRef}
      onPointerDown={onPointerDown}
      data-testid="task-panel-bot-row"
      data-chat-id={bot.chat.id}
      data-chat-powers={powers}
      data-sidebar-node-id={bot.chat.id}
      className={cn(
        "group/bot relative flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-foreground/6",
        SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
        props.filled && "bg-foreground/6",
        cursorClass,
        isDragging && "opacity-60",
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
          // A row that offers no New thread keeps no room for one.
          botControlsInset(offersThread, controlsShown, revealed),
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {powers === "set-aside" ? (
            <span className="min-w-0 truncate text-ui-sm text-foreground">
              {title}
            </span>
          ) : (
            <button
              type="button"
              className={cn(
                "min-w-0 truncate text-start text-ui-sm text-foreground outline-none before:absolute before:inset-0 before:rounded-lg before:content-[''] focus-visible:before:ring-3 focus-visible:before:ring-ring/50",
                cursorClass,
              )}
              onClick={() => {
                openBotTab(epicId, bot.chat, props.sessionHostId);
              }}
            >
              {title}
            </button>
          )}
        </div>
        <TaskBotRowLine
          epicId={epicId}
          sessionHostId={props.sessionHostId}
          bot={bot}
          line={line}
          powers={powers}
        />
      </div>
      {/* Shown by opacity, never by display: the dialog the gear opens
            gives focus back to the gear on close, which a hidden gear cannot
            take. */}
      <span
        className={cn(
          "absolute end-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5",
          controlsShown
            ? "opacity-100"
            : "opacity-0 group-focus-within/bot:opacity-100 group-hover/bot:opacity-100",
        )}
        onPointerDown={stopRowDrag}
      >
        {powers === "set-aside" ? (
          <ReportIssueAction
            context={SET_ASIDE_REPORT_CONTEXT}
            presentation="icon"
            variant="muted"
            className={undefined}
          />
        ) : (
          <PanelIconButton
            label="Bot settings"
            onClick={() => {
              openBotSettings(epicId, bot.chat.id, holdAnchor?.() ?? null);
            }}
          >
            <Settings />
          </PanelIconButton>
        )}
        {offersThread ? (
          <TooltipWrapper
            label="New thread"
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <Button
              type="button"
              variant="secondary"
              size={revealed ? "icon-sm-touch" : "icon-xs"}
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
  );
}

/**
 * A live bot's archived threads, with Restore for those still archived: what a
 * bot's Restore could not bring back, or what was archived on its own.
 */
function ArchivedThreadsRow(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bot: TaskBotSummary;
  readonly pending: boolean;
}): ReactNode {
  const { epicId, bot } = props;
  const hostId = bot.chat.hostId ?? props.sessionHostId;
  const canRestore = useCanRestoreChats(hostId);
  const archiveChats = useEpicArchiveChats();
  const restore = useMutation<void>({
    mutationKey: epicMutationKeys.restoreBotThreads(),
    meta: {
      taskPanelEpicId: epicId,
      taskPanelRestoreKey: `archived-threads:${bot.chat.id}`,
    },
    mutationFn: async () => {
      await archiveChats.mutateAsync({
        epicId,
        archived: false,
        chats: bot.archivedThreadIds.map((chatId) =>
          restoreTarget(hostId, chatId),
        ),
      });
    },
  });
  const pending = props.pending || restore.isPending;
  useVirtualRowPin(`archived-threads:${bot.chat.id}`, pending);
  const count = bot.archivedThreadIds.length;
  return (
    <div
      data-testid="task-panel-archived-threads-row"
      className="ms-5.5 flex min-w-0 items-center gap-2 ps-5 pe-0.5"
    >
      <span className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground">
        {count === 1
          ? "1 archived thread"
          : `${String(count)} archived threads`}
      </span>
      {canRestore ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={pending}
          onClick={() => {
            restore.mutate();
          }}
        >
          Restore
          {pending ? (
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

function TaskThreadRow(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bot: TaskChatRow;
  readonly thread: TaskThreadSummary;
  readonly unread: boolean;
  readonly first: boolean;
}): ReactNode {
  const { thread } = props;
  const title = useThreadDisplayTitle({
    epicId: props.epicId,
    thread: thread.chat,
    bot: props.bot,
    sessionHostId: props.sessionHostId,
  });
  const inFront = useInFrontOnCanvas([thread.chat.id]);
  const powers = useChatRowPowers(thread.chat.id, thread.chat.hostId);
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const {
    setNodeRef: dragRef,
    onPointerDown,
    isDragging,
    cursorClass,
  } = useTaskPanelChatDrag({
    epicId: props.epicId,
    viewTabId: props.tabId,
    sessionHostId: props.sessionHostId,
    chat: thread.chat,
    rowKind: "thread",
    label: title,
  });
  // Set aside: it does not open, and Report is all it offers.
  if (powers === "set-aside") {
    return (
      <div
        data-testid="task-panel-thread-row"
        data-chat-powers={powers}
        className={cn(
          THREAD_ROW_CLASS,
          props.first && THREAD_FIRST_CLASS,
          "text-foreground/75",
        )}
      >
        <Lock className="size-3 shrink-0" aria-hidden />
        <ThreadRowTitle title={title} powers={powers} shown={inDrawer} />
        <ReportIssueAction
          context={SET_ASIDE_REPORT_CONTEXT}
          presentation="icon"
          variant="muted"
          className={undefined}
        />
      </div>
    );
  }
  return (
    <button
      ref={dragRef}
      onPointerDown={onPointerDown}
      type="button"
      data-testid="task-panel-thread-row"
      data-chat-powers={powers}
      className={cn(
        THREAD_ROW_CLASS,
        props.first && THREAD_FIRST_CLASS,
        "hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50",
        props.unread ? "font-semibold text-foreground" : "text-foreground/75",
        inFront && "bg-foreground/6",
        cursorClass,
        isDragging && "opacity-60",
      )}
      onClick={() => {
        openThread(props.epicId, thread.chat.id);
      }}
    >
      {powers === "full" ? null : (
        <Lock className="size-3 shrink-0" aria-hidden />
      )}
      <ThreadRowTitle title={title} powers={powers} shown={inDrawer} />
      {thread.working ? <WorkingDots /> : null}
      {thread.needsYou ? <PanelNeedsYouDot /> : null}
    </button>
  );
}

/**
 * A thread row's title, and why it is read-only or set aside. The reason is
 * read out everywhere and shown under the title where there is no hover, in
 * the phone's drawer.
 */
function ThreadRowTitle(props: {
  readonly title: string;
  readonly powers: ChatPowers;
  readonly shown: boolean;
}): ReactNode {
  const { powers } = props;
  if (powers === "full") {
    return <span className="min-w-0 flex-1 truncate">{props.title}</span>;
  }
  if (!props.shown) {
    return (
      <>
        <span className="min-w-0 flex-1 truncate">{props.title}</span>
        <span className="sr-only">{CHAT_POWERS_ROW_LINE[powers]}</span>
      </>
    );
  }
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate">{props.title}</span>
      <span className="truncate font-normal text-muted-foreground">
        {CHAT_POWERS_ROW_LINE[powers]}
      </span>
    </span>
  );
}

/**
 * A thread row's box, with the elbow from the bot down to it: the first one
 * starts at the bot's row, each later one runs on from the thread above.
 */
const THREAD_ROW_CLASS =
  "relative ms-3 flex min-h-7 min-w-0 pointer-coarse:min-h-11 items-center gap-2 rounded-md px-2 py-0.5 text-start text-ui-xs outline-none before:pointer-events-none before:absolute before:-start-3 before:-top-4 before:h-[calc(50%+1rem)] before:w-2.25 before:rounded-es-md before:border-s-[1.5px] before:border-b-[1.5px] before:border-border";
const THREAD_FIRST_CLASS = "before:-top-0.75 before:h-[calc(50%+0.1875rem)]";

/**
 * A bot row's second line: why it is read-only or set aside while the task's
 * chats are updated, which a bot still working says too (and a set-aside one
 * opens nothing from), else the link to its working agents while it works,
 * else its state.
 */
function TaskBotRowLine(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bot: TaskBotSummary;
  readonly line: string;
  readonly powers: ChatPowers;
}): ReactNode {
  const { epicId, bot, line, powers } = props;
  if (powers !== "full") return <ChatPowersLine powers={powers} />;
  if (bot.state.kind === "working") {
    // A bot working alone has no workers to list: the press just opens it.
    const action = bot.state.agents === 0 ? "Open bot" : "Show these workers";
    return (
      <TooltipWrapper
        label={action}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <button
          type="button"
          aria-label={`${line}: ${action.toLowerCase()}`}
          className="relative -mx-1 flex w-fit max-w-full min-w-0 items-center gap-1.5 truncate rounded-sm px-1 text-start text-ui-xs text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          onPointerDown={stopRowDrag}
          onClick={() => {
            openBotAgents(epicId, bot.chat, props.sessionHostId);
          }}
        >
          <WorkingDots />
          <span className="truncate">{line}</span>
        </button>
      </TooltipWrapper>
    );
  }
  return (
    <span
      className={cn(
        "flex min-w-0 items-center gap-1.5 truncate text-ui-xs",
        bot.state.kind === "needs-you" && "text-warning-foreground",
        bot.state.kind === "failed" && "text-destructive",
        bot.state.kind === "idle" && "text-muted-foreground",
      )}
    >
      {bot.state.kind === "needs-you" ? <NeedsYouDot /> : null}
      {bot.state.kind === "failed" ? <FailedIcon /> : null}
      <span className="truncate">{line}</span>
    </span>
  );
}

/** Why a bot's row is read-only or set aside, in place of its state line. */
function ChatPowersLine(props: {
  readonly powers: Exclude<ChatPowers, "full">;
}): ReactNode {
  return (
    <span className="flex min-w-0 items-center gap-1.5 truncate text-ui-xs text-muted-foreground">
      <Lock className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{CHAT_POWERS_ROW_LINE[props.powers]}</span>
    </span>
  );
}
