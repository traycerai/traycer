import {
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useMutation } from "@tanstack/react-query";
import { Lock, Plus, Settings } from "lucide-react";
import {
  FailedIcon,
  NeedsYouDot,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { SIDEBAR_REVEAL_HIGHLIGHT_CLASS } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { ChatTreePanelBody } from "@/components/epic-canvas/sidebar/epic-sidebar-chat-tree";
import {
  ChatTreeBotsLayoutContext,
  type ChatTreeBotsLayout,
} from "@/components/epic-canvas/sidebar/chat-tree-bots-layout";
import type {
  ChatTreeBotEntry,
  ChatTreeBotRef,
  ChatTreeHeading,
} from "@/components/epic-canvas/sidebar/chat-tree-rows";
import {
  ChatTreeSurfaceContext,
  type ChatTreeSurface,
} from "@/components/epic-canvas/sidebar/chat-tree-surface";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { openBotSettings } from "@/components/task-bots/bot-settings-dialog-store";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import {
  addBotAction,
  botStartsThreads,
} from "@/components/task-bots/task-panel-actions";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { SET_CHAT_ARCHIVED_METHOD } from "@/hooks/epic/use-chat-archive-support";
import { useEpicArchiveChats } from "@/hooks/epic/use-epic-chat-mutations";
import { useRecordWriteServingHostId } from "@/hooks/epic/use-epic-record-mutation-client";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { openThread, startFreshThread } from "@/lib/bots-in-tasks";
import {
  CHAT_POWERS_ROW_LINE,
  SET_ASIDE_REPORT_CONTEXT,
  type ChatPowers,
} from "@/lib/bots-in-tasks/chat-powers";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { epicMutationKeys } from "@/lib/query-keys";
import { useSampledNow } from "@/lib/relative-time";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useBotsWorkersView,
  useChatArchiveVisibility,
  type BotsWorkersView,
} from "@/stores/epics/left-panel-store";
import { useSidebarNodeRevealRequest } from "@/stores/epics/sidebar-node-reveal-store";
import {
  useThreadReadStore,
  useThreadReads,
} from "@/stores/task-bots/thread-read-store";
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
  newestStartedFirst,
} from "./task-thread-state";
import { usePanelNodeReveal } from "./use-panel-node-reveal";
import { stopRowDrag, useTaskPanelChatDrag } from "./use-task-panel-chat-drag";
import { TeammateBotRow, TeammateBotRows } from "./task-panel-teammate-rows";
import { BotsListFilter } from "./task-panel-bots-filter";
import {
  usePanelHeaderSearchOpen,
  usePanelHeaderSearchQuery,
  usePanelHeaderSearchStore,
} from "@/stores/epics/panel-header-search-store";
import { SidebarBulkSelectionActions } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { useMaybeSidebarBulkSelection } from "@/components/epic-canvas/sidebar/epic-sidebar-selection";
import { BotsMoreMenu } from "./task-panel-bots-more-menu";
import {
  useArchivedTaskBots,
  useInFrontOnCanvas,
  useTaskFailedWorkerIds,
} from "./use-task-bots";
import {
  TaskBotsSearchingContext,
  TaskPanelScrollerContext,
} from "./task-rail-context";
import { TeammateTaskBotsContext } from "./use-teammate-task-bots";
import { useOpenCloudTaskChat } from "./use-open-cloud-task-chat";
import { useSwitcherNewChat } from "@/components/epic-canvas/mobile/use-switcher-new-chat";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useThreadDisplayTitle } from "./use-thread-display-title";

/**
 * Each bot with the threads the person started nested under it, or, while
 * the filter lists workers (its failed ones always), every thread and worker
 * as the tree's rows under it; the removed bots while the task's archive view
 * asks for them; under a search box whose results take the list's place while
 * it holds a query.
 */
export function TaskPanelBotsTab(props: {
  readonly epicId: string;
  /** The panel's view tab: a row dragged to a message box mentions in it. */
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
}): ReactNode {
  const { epicId } = props;
  const showArchived =
    useChatArchiveVisibility(epicId) !== CHAT_ARCHIVE_VISIBILITY.Unarchived;
  const [query, setQuery] = useState("");
  const searching = query.trim().length > 0;
  useReportSearching(searching);
  const focusRequest = useSearchRequest(props.tabId, setQuery);
  // A tile's "Reveal in Sidebar" lands on a row of the list, which a query
  // hides: a new reveal clears the query.
  const reveal = useSidebarNodeRevealRequest(useEpicViewTabId() ?? "");
  const [seenReveal, setSeenReveal] = useState(reveal);
  if (reveal !== seenReveal) {
    setSeenReveal(reveal);
    if (reveal !== null) setQuery("");
  }
  return (
    <div className="flex flex-col" data-testid="task-panel-bots">
      <TaskBotsSearchField
        value={query}
        onValueChange={setQuery}
        focusRequest={focusRequest}
      />
      {searching ? (
        <TaskBotsSearch {...props} query={query} showArchived={showArchived} />
      ) : (
        <TaskBotsList {...props} showArchived={showArchived} />
      )}
    </div>
  );
}

/**
 * The panel's search: its bots, threads and messages that match, and its
 * workers that match as the tree's own rows, under the bots and threads that
 * hold them, with their menus, drag and keyboard.
 */
function TaskBotsSearch(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
  readonly showArchived: boolean;
  readonly query: string;
}): ReactNode {
  const [workerCount, setWorkerCount] = useState(0);
  const failedIds = useTaskFailedWorkerIds(props.epicId);
  return (
    <TaskBotsSearchResults
      epicId={props.epicId}
      sessionHostId={props.sessionHostId}
      query={props.query}
      bots={props.bots}
      showArchived={props.showArchived}
      workerCount={workerCount}
      workers={
        <TaskBotsTree
          {...props}
          view={SEARCH_VIEW}
          failedIds={failedIds}
          searchQuery={props.query}
          onSearchRows={setWorkerCount}
        />
      }
    />
  );
}

/** A search reads every worker, whatever the filter lists. */
const SEARCH_VIEW: BotsWorkersView = { showWorkers: true, workingOnly: false };

/**
 * A search asked of the panel, from its ⋯ Search workers or a key typed on a
 * worker row: the box takes the key typed and the focus. Returns a count that
 * moves with each request, for the box to take the focus on.
 */
function useSearchRequest(
  tabId: string,
  setQuery: (query: string) => void,
): number {
  const requested = usePanelHeaderSearchOpen(tabId, "bots");
  const seed = usePanelHeaderSearchQuery(tabId, "bots");
  const closeSearch = usePanelHeaderSearchStore((state) => state.closeSearch);
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!requested) return;
    setQuery(seed);
    setCount((current) => current + 1);
    closeSearch(tabId, "bots");
  }, [closeSearch, requested, seed, setQuery, tabId]);
  return count;
}

/**
 * Tells the column's Bots header whether search results stand in for the
 * list, and that they no longer do once the list leaves. The phone drawer has
 * no such header to tell.
 */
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

function TaskBotsList(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
  readonly showArchived: boolean;
}): ReactNode {
  const { epicId } = props;
  const addBot = addBotAction;
  const closeDrawer = useTaskPanelDrawerClose();
  // Every row listed under the heading: the person's bots and a teammate's.
  const teammateBots = use(TeammateTaskBotsContext);
  const view = useBotsWorkersView(epicId);
  const failedIds = useTaskFailedWorkerIds(epicId);
  // The drawer's own selection: on the rail the panel's header carries it.
  const selection = useMaybeSidebarBulkSelection();
  // Workers are the tree's rows, in its list. With none to list, the bots
  // are drawn as they always were.
  const withWorkers = view.showWorkers || failedIds.size > 0;
  return (
    <>
      <PanelListHeading
        label="Bots"
        count={props.bots.length + teammateBots.length}
        add={
          selection?.selectionMode === true ? (
            <SidebarBulkSelectionActions />
          ) : (
            <>
              <BotsMoreMenu epicId={epicId} tabId={props.tabId} look="list" />
              <BotsListFilter epicId={epicId} tabId={props.tabId} />
              {addBot === null ? null : (
                <PanelIconButton
                  label="Add a bot"
                  onClick={() => {
                    const focusedOpenBot = addBot(epicId);
                    // On a phone an open bot that is focused may already be
                    // the tile in front, which would not move the drawer, so
                    // the drawer goes. A new bot's tile closes it once the host
                    // makes it; a create that fails leaves the drawer open over
                    // its error.
                    if (focusedOpenBot && closeDrawer !== null) closeDrawer();
                  }}
                >
                  <Plus />
                </PanelIconButton>
              )}
            </>
          )
        }
      />
      {props.bots.length === 0 ? (
        <PanelEmpty text={null} action={null} />
      ) : null}
      {withWorkers ? (
        <TaskBotsTree
          {...props}
          view={view}
          failedIds={failedIds}
          searchQuery=""
          onSearchRows={null}
        />
      ) : (
        <TaskBotsPlainList {...props} />
      )}
    </>
  );
}

/**
 * The bots as they are drawn with no worker to list, which serve a reveal of
 * one of their rows themselves (the tree does when it draws them).
 */
function TaskBotsPlainList(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
  readonly showArchived: boolean;
}): ReactNode {
  const { epicId, showArchived } = props;
  const region = usePanelNodeReveal<HTMLDivElement>(props.bots, "bots");
  return (
    <div ref={region} className="flex flex-col">
      {props.bots.map((bot) => (
        <TaskBotBlock
          key={bot.chat.id}
          epicId={epicId}
          tabId={props.tabId}
          sessionHostId={props.sessionHostId}
          bot={bot}
          front={bot.chat.id === props.frontBotId}
          showArchived={showArchived}
          threadLines
        />
      ))}
      <TeammateBotRows epicId={epicId} />
      {showArchived ? (
        <ArchivedBots epicId={epicId} sessionHostId={props.sessionHostId} />
      ) : null}
    </div>
  );
}

/**
 * The bots with their workers: the task's chat tree in the Bots layout, each
 * bot drawn as the list draws it, its workers under it as the tree's own
 * rows, with their menus, drag and keyboard.
 */
function TaskBotsTree(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
  readonly showArchived: boolean;
  readonly view: BotsWorkersView;
  readonly failedIds: ReadonlySet<string>;
  readonly searchQuery: string;
  readonly onSearchRows: ((count: number) => void) | null;
}): ReactNode {
  const { epicId, tabId, sessionHostId, bots, frontBotId, showArchived } =
    props;
  const teammateBots = use(TeammateTaskBotsContext);
  const archived = useArchivedTaskBots();
  const scrollElement = use(TaskPanelScrollerContext);
  const openCloudChat = useOpenCloudTaskChat(epicId);
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const entries = useMemo<readonly ChatTreeBotEntry[]>(
    () => [
      ...bots.map((bot) => ({
        ref: { kind: "own" as const, key: bot.chat.id },
        nodeId: bot.chat.id,
      })),
      ...teammateBots.map((bot) => ({
        ref: { kind: "teammate" as const, key: bot.key },
        nodeId: bot.chat.identity.chatId,
      })),
    ],
    [bots, teammateBots],
  );
  const archivedIds = useMemo(
    () => archived.map((bot) => bot.chat.id),
    [archived],
  );
  const renderBot = useCallback(
    (ref: ChatTreeBotRef): ReactNode => {
      switch (ref.kind) {
        case "own": {
          const bot = bots.find((candidate) => candidate.chat.id === ref.key);
          if (bot === undefined) return null;
          return (
            <TaskBotBlock
              epicId={epicId}
              tabId={tabId}
              sessionHostId={sessionHostId}
              bot={bot}
              front={bot.chat.id === frontBotId}
              showArchived={showArchived}
              threadLines={false}
            />
          );
        }
        case "teammate": {
          const bot = teammateBots.find(
            (candidate) => candidate.key === ref.key,
          );
          if (bot === undefined) return null;
          return (
            <TeammateBotRow epicId={epicId} bot={bot} open={openCloudChat} />
          );
        }
        case "archived": {
          const bot = archived.find(
            (candidate) => candidate.chat.id === ref.key,
          );
          if (bot === undefined) return null;
          return (
            <ArchivedBotRow
              epicId={epicId}
              sessionHostId={sessionHostId}
              bot={bot}
            />
          );
        }
      }
    },
    [
      archived,
      bots,
      epicId,
      frontBotId,
      openCloudChat,
      sessionHostId,
      showArchived,
      tabId,
      teammateBots,
    ],
  );
  const layout = useMemo<ChatTreeBotsLayout>(
    () => ({
      bots: entries,
      archivedBots: archivedIds,
      showArchivedBots: showArchived,
      showWorkers: props.view.showWorkers,
      workingOnly: props.view.workingOnly,
      failedIds: props.failedIds,
      searchQuery: props.searchQuery,
      onSearchRows: props.onSearchRows,
      scrollElement,
      renderBot,
      renderHeading: renderBotsHeading,
    }),
    [
      archivedIds,
      entries,
      props.failedIds,
      props.onSearchRows,
      props.searchQuery,
      props.view,
      renderBot,
      scrollElement,
      showArchived,
    ],
  );
  const tree = (
    <ChatTreeBotsLayoutContext value={layout}>
      <ChatTreePanelBody epicId={epicId} tabId={tabId} />
    </ChatTreeBotsLayoutContext>
  );
  if (!inDrawer) return tree;
  return (
    <DrawerTreeSurface epicId={epicId} tabId={tabId}>
      {tree}
    </DrawerTreeSurface>
  );
}

/**
 * The tree's surface in the phone's drawer: a tap opens a worker and closes
 * the drawer, and the row's controls are shown on touch. "New child agent"
 * makes an empty chat under the row and opens it, as the phone's tab switcher
 * does, since a phone cold-launched onto a task never draws the desktop's New
 * Conversation dialog. The Bots search replaces the list, so nothing narrows
 * the tree.
 */
function DrawerTreeSurface(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly children: ReactNode;
}): ReactNode {
  const close = useTaskPanelDrawerClose() ?? keepDrawerOpen;
  const coarsePointer = useCoarsePointer();
  const newChat = useSwitcherNewChat(props.epicId, props.tabId, close);
  const { start, unavailable } = newChat;
  const surface = useMemo<ChatTreeSurface>(
    () => ({
      onRowActivated: close,
      revealRowControls: coarsePointer,
      searchQuery: "",
      startNewChat: start,
      newChatUnavailable: unavailable,
    }),
    [close, coarsePointer, start, unavailable],
  );
  return (
    <ChatTreeSurfaceContext value={surface}>
      {props.children}
    </ChatTreeSurfaceContext>
  );
}

function keepDrawerOpen(): void {}

/** A group's heading in the Bots list's layout of the tree. */
function renderBotsHeading(heading: ChatTreeHeading, count: number): ReactNode {
  if (heading === "without-bot") {
    return (
      <PanelGroupHeading
        label="Without a bot"
        count={count}
        add={null}
        end={null}
      />
    );
  }
  return (
    <>
      <PanelGroupHeading label="Archived" count={count} add={null} end={null} />
      {count === 0 ? (
        <PanelEmpty text="No archived bots." action={null} />
      ) : null}
    </>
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
        add={null}
        end={null}
      />
      {archived.length === 0 ? (
        <PanelEmpty text="No archived bots." action={null} />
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
}): ReactNode {
  const { epicId, sessionHostId, bot } = props;
  const hostId = bot.chat.hostId ?? sessionHostId;
  const canRestore = useCanRestoreChats(hostId);
  const archiveChats = useEpicArchiveChats();
  const restore = useMutation<void>({
    mutationKey: epicMutationKeys.restoreBot(),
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
  const threads = bot.threadIds.length;
  const agents = bot.agents.length;
  return (
    <div
      data-testid="task-panel-archived-bot-row"
      data-chat-id={bot.chat.id}
      data-sidebar-node-id={bot.chat.id}
      className={cn(
        "flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5",
        SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
      )}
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

function TaskBotBlock(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bot: TaskBotSummary;
  readonly front: boolean;
  /** Whether the task's archive view is showing what was removed. */
  readonly showArchived: boolean;
  /**
   * Whether the block lists the bot's threads itself. Under the tree, which
   * draws every thread as its own row, it does not.
   */
  readonly threadLines: boolean;
}): ReactNode {
  const { epicId, bot } = props;
  const now = useSampledNow();
  const byChatId = useThreadReads([
    bot.chat.id,
    ...bot.threads.map((thread) => thread.chat.id),
  ]);
  const viewerId = useThreadReadStore((state) => state.viewerId);
  const readState = { byChatId };
  const threads = props.threadLines
    ? newestStartedFirst(
        bot.threads.filter((thread) => inMyThreads(thread, viewerId)),
      )
    : [];
  const startsThreads = botStartsThreads(bot.chat.hostId, props.sessionHostId);
  // With no hover in the phone's drawer, the gear and + are always drawn.
  const revealed = useTaskPanelDrawerClose() !== null;
  const line = botStateLine(bot.state, bot.chat, readState, now);
  const threadInFront = useInFrontOnCanvas(
    threads.map((thread) => thread.chat.id),
  );
  // A bot with threads, the bot or one of them in front, is one filled
  // block: its fill says the bot is in front, and only a thread in front
  // draws its own fill over it, a shade brighter. With no threads the bot's
  // row is the block and carries the fill itself.
  const grouped = threads.length > 0 && (props.front || threadInFront);
  const botRowFilled: boolean = props.front && !grouped;
  return (
    <div className="mb-px flex flex-col">
      <div
        className={cn("flex flex-col rounded-lg", grouped && "bg-foreground/6")}
      >
        <TaskBotRow
          epicId={epicId}
          tabId={props.tabId}
          sessionHostId={props.sessionHostId}
          bot={bot}
          filled={botRowFilled}
          line={line}
          startsThreads={startsThreads}
          revealed={revealed}
        />
        {threads.length === 0 ? null : (
          <div className="ms-5.5 me-1.5 mb-1 flex flex-col gap-px">
            {threads.map((thread) => (
              <TaskThreadRow
                key={thread.chat.id}
                epicId={epicId}
                tabId={props.tabId}
                sessionHostId={props.sessionHostId}
                bot={bot.chat}
                thread={thread}
                unread={threadUnread(readState, thread)}
              />
            ))}
          </div>
        )}
      </div>
      {props.threadLines &&
      props.showArchived &&
      bot.archivedThreadIds.length > 0 ? (
        <ArchivedThreadsRow
          epicId={epicId}
          sessionHostId={props.sessionHostId}
          bot={bot}
        />
      ) : null}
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
              openBotSettings(epicId, bot.chat.id);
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
}): ReactNode {
  const { epicId, bot } = props;
  const hostId = bot.chat.hostId ?? props.sessionHostId;
  const canRestore = useCanRestoreChats(hostId);
  const archiveChats = useEpicArchiveChats();
  const restore = useMutation<void>({
    mutationKey: epicMutationKeys.restoreBotThreads(),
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
  const count = bot.archivedThreadIds.length;
  return (
    <div
      data-testid="task-panel-archived-threads-row"
      className="ms-5.5 mb-1 flex min-w-0 items-center gap-2 ps-5 pe-0.5"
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

function TaskThreadRow(props: {
  readonly epicId: string;
  readonly tabId: string;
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
        className={cn(THREAD_ROW_CLASS, "text-foreground/75")}
      >
        <ThreadMark className="size-3.5" />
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
      <ThreadMark className="size-3.5" />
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
  "relative ms-3 flex min-h-7 min-w-0 pointer-coarse:min-h-11 items-center gap-2 rounded-md px-2 py-0.5 text-start text-ui-xs outline-none before:pointer-events-none before:absolute before:-start-3 before:-top-4 before:h-[calc(50%+1rem)] before:w-2.25 before:rounded-es-md before:border-s-[1.5px] before:border-b-[1.5px] before:border-border first:before:-top-0.75 first:before:h-[calc(50%+0.1875rem)]";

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
