import {
  keptRoot,
  workerChildren,
  workerListed,
  workerUrgency,
} from "./worker-index";
import {
  SidebarArchiveSource,
  SidebarArchiveThreadTotal,
  SidebarArchiveWorkerFold,
  type SidebarArchivePlan,
} from "./panel-archive-windows";
import type {
  ArchivedChatGroup,
  ArchivedChatIdentity,
} from "@traycer/protocol/host/epic/archived-chat-pages";
import {
  KeptBotsContext,
  WorkerInventoryContext,
  type WorkerInventory,
  PanelWorkersContext,
  ShowWorkersContext,
  type PanelWorkers,
} from "./panel-worker-context";
import {
  PanelWorkerProvider,
  WorkerStatusProvider,
  WorkerArrow,
  HiddenWorkerMark,
  MoreWorkers,
  PanelWorkerRow,
} from "./panel-workers";
import {
  workerOutline,
  type WorkerProjection,
  type ThreadEntry,
  type WorkerFold,
} from "./worker-outline";
import { rememberBotPages } from "@/stores/task-bots/worker-pages";
import type { ThreadsOfOwnBots } from "./use-teammate-task-bots";
import { useChatRowMove } from "@/hooks/chats/use-chat-row-move";
import { NotificationWatch } from "@/components/notifications/notification-watch-menu";
import { useThreadDrop } from "./use-thread-drop";
import { useMissingBotPicture } from "./use-missing-bot-picture";
import {
  AttentionContext,
  AttentionPreviewContext,
  matchesAttention,
  type AttentionItem,
} from "./task-attention";
import {
  SidebarChatSharingContext,
  useChatSharingValue,
} from "@/components/epic-canvas/sidebar/chat-row-actions";
import { ChatRowIdleTime } from "@/components/epic-canvas/sidebar/chat-row-status-marks";
import { cloudChatLastActiveAt } from "@/lib/chats/unified-chat-list";
import { PrivateChatMark } from "@/components/task-bots/bot-privacy";
import {
  useBotPrivacy,
  type BotPrivacy,
} from "@/components/task-bots/use-bot-privacy-control";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type CSSProperties,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import type {
  CloudChatSummaryV13,
  CloudChatSummaryV14,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import { Lock, Plus } from "lucide-react";
import {
  FailedIcon,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { UnreadWord } from "@/components/layout/tabs/side-strip/unread-word";
import {
  READ_NAME_TONE_CLASS,
  UNREAD_NAME_CLASS,
} from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { useUnreadReply } from "@/components/notifications/notification-indicator-context";
import { cloudChatStartedByViewer } from "@/lib/chats/cloud-chat-view-ownership";
import { LabelledStatusDot } from "@/components/notifications/status-dot";
import {
  rowControlSize,
  SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
} from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { SidebarRowMenuHost } from "@/components/epic-canvas/sidebar/sidebar-row-menu-host";
import { SidebarContextMenuItems } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { SidebarRowMoreMenu } from "@/components/epic-canvas/sidebar/sidebar-row-more-menu";
import { ContextMenuContent } from "@/components/ui/context-menu";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  OverlayAnchorHoldContext,
  useOverlayAnchorHold,
} from "@/components/ui/overlay-anchor-hold";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import {
  useAddBotAction,
  useBotStartsThreads,
} from "@/components/task-bots/task-panel-actions";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import {
  useOpenBotSkills,
  type OpenBotSkills,
} from "@/hooks/skill-store/use-open-bot-skills";
import { openThread } from "@/lib/bots-in-tasks";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import {
  inBotOrder,
  ownBotRankKey,
  teammateBotRankKey,
  type BotRank,
} from "@/lib/bots-in-tasks/bot-order";
import {
  useTaskBotOrder,
  useTaskBotOrderEdit,
  useTaskBotOrderPending,
  useTaskBotsOrdering,
} from "@/hooks/organization/organization-bot-orders";
import { useTaskBotRowDragActive } from "@/components/epic-canvas/dnd/dnd-store";
import { BotOrderSyncNote } from "@/components/organization/organization-metadata";
import {
  CHAT_POWERS_ROW_LINE,
  omitsTeamMigrationLine,
  setAsideReportContext,
  type ChatPowers,
} from "@/lib/bots-in-tasks/chat-powers";
import { OlderComputerNotice } from "@/components/epic-canvas/renderers/older-computer-notice";

import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { useSampledNow } from "@/lib/relative-time";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { sessionDrawsOpening } from "@/components/epic-canvas/renderers/chat-tile-opening";
import { chatActivityIndicator } from "@/stores/chats/chat-run-activity";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useFirstMessageHandoff } from "@/stores/epics/use-new-task-handoff";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  inBotsOrdering,
  inBotsOrderingByStart,
  type BotsOrdering,
  type StartedOrderingKeys,
} from "@/lib/bots-in-tasks/bots-ordering";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useActiveLeftPanelId,
  useChatArchiveVisibility,
} from "@/stores/epics/left-panel-store";
import {
  requestPanelChatReveal,
  useSidebarNodeRevealRequest,
} from "@/stores/epics/sidebar-node-reveal-store";
import { useListensIn } from "@/stores/task-bots/listening-agents-store";
import { usePausedService } from "@/stores/task-bots/paused-services-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  useTaskPanelStore,
  useTaskThreadFilter,
  type TaskThreadFilter,
} from "@/stores/task-bots/task-panel-store";
import {
  useMaybeEpicStore,
  useMaybeEpicStoreWhen,
} from "@/hooks/use-epic-store";
import { showsTask } from "@/stores/epics/open-epic/task-reload";
import { useTaskShowWorkers } from "./use-task-show-workers";
import { useShallow } from "zustand/react/shallow";
import { ChatsAheadScope } from "@/components/epic-canvas/chats-ahead-scope";
import { OpenChatRowsContext } from "@/providers/open-chat-rows-context";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import type {
  ArchivedTaskBot,
  TaskBotState,
  TaskBotSummary,
  TaskChatRow,
  TaskThreadSummary,
} from "./task-bots-model";
import {
  TaskBotsSearchField,
  TaskBotsSearchList,
} from "./task-panel-bots-search";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";
import { openBotTab } from "./task-panel-open";
import {
  threadDisplayRows,
  type ThreadDisplayRow,
  type ThreadLine,
} from "./thread-display-rows";
import {
  OpeningList,
  PanelListFailure,
  PanelEmpty,
  PanelGroupHeading,
  PanelIconButton,
  PanelListHeading,
  PanelLoadingRows,
  PanelNeedsYouDot,
  PanelRowTooltip,
} from "./task-panel-parts";
import {
  botActivityParts,
  needsYouAsk,
  inMyThreads,
  newestStartedFirst,
} from "./task-thread-state";
import {
  TaskPanelVirtualList,
  type PanelVirtualRow,
} from "./task-panel-virtual-list";
import {
  useOpenCloudTaskChat,
  useTeammateChatLine,
  type CloudChatPane,
} from "./use-open-cloud-task-chat";
import { stopRowDrag, useTaskPanelChatDrag } from "./use-task-panel-chat-drag";
import { BotStateMarks } from "./bot-state-marks";
import { DraftBotRow } from "./task-panel-draft-row";
import { TeammateBotRow } from "./task-panel-teammate-rows";
import { teammateThreadRows } from "./teammate-task-chats";
import { BotsListFilter } from "./task-panel-bots-filter";
import {
  useArchivedTaskBots,
  useChatInActivePane,
  useChatInFrontOnCanvas,
} from "./use-task-bots";
import {
  taskChatIdentity,
  type ChatIdentity,
} from "@/components/task-bots/chat-authority";
import {
  BotListStatusContext,
  BotsAheadContext,
  SidebarArchiveActive,
  useBotListPresentation,
  TaskRailBotsContext,
  TaskBotsSearchDraftContext,
  TaskBotsSearchingContext,
} from "./task-rail-context";
import {
  TeammateTaskBotsContext,
  TeammateThreadsOfOwnBotsContext,
} from "./use-teammate-task-bots";
import {
  useDraftTaskBots,
  useFrontSentBotId,
  type DraftTaskBot,
} from "./use-draft-task-bots";
import { ManagedThreadRow } from "./thread-row-manage";
import { rowMenuRoom, YIELDS_TO_ROW_MENU_CLASS } from "./row-menu-room";
import {
  RowPressMenuContext,
  useRowPressOpensMenu,
} from "./row-press-menu-context";
import { BotRowMenuContent, type BotRowMenuTarget } from "./bot-row-menu";
import { useArchivedBotMenuEntries } from "./use-archived-bot-menu-entries";
import {
  sortedThreadTitle,
  useLinkedThreadTitles,
  useThreadDisplayTitle,
  type LinkedThreadTitles,
} from "./use-thread-display-title";
import { taskAsDrawn } from "@/stores/epics/open-epic/chats-ahead";
import {
  PanelListReaderContext,
  usePanelCanOpen,
  usePanelRowPowers,
  usePanelSetAside,
} from "./use-panel-set-aside";
import {
  BotLiftContext,
  BotOrderListContext,
  useBotOrderCancelClaim,
  useBotOrderDropTarget,
  type BotOrderTargetBlock,
} from "./task-bots-order-target";
import {
  BotOrderAnnouncer,
  BotOrderRow,
  BotOrderDropZone,
  ThreadMovePending,
} from "./task-bots-order-parts";

/**
 * Its rows' sharing entries read the task's sharing facts, resolved once for
 * the list.
 */
export function TaskPanelBotsTab(props: {
  readonly epicId: string;
  /** The panel's view tab: a row dragged to a message box mentions in it. */
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
}): ReactNode {
  const { frontBotId, ...body } = props;
  const sentBot = useFrontSentBotId(props.epicId, props.tabId, props.bots);
  const chatSharing = useChatSharingValue(props.epicId);
  const { open: openSkills } = useOpenBotSkills();
  return (
    <SidebarChatSharingContext.Provider value={chatSharing}>
      <OpenBotSkillsContext value={openSkills}>
        <FrontBotContext value={frontBotId ?? sentBot}>
          <ChatsAheadScope>
            <BotsTabBody {...body} />
          </ChatsAheadScope>
        </FrontBotContext>
      </OpenBotSkillsContext>
    </SidebarChatSharingContext.Provider>
  );
}

/** Opens a bot's skills. One for all rows, so of two bots pressed in turn the last one opens. */
const OpenBotSkillsContext = createContext<OpenBotSkills>(() => {});

/**
 * The bot whose tab is in front in the task's bots pane, read by the rows
 * drawn rather than built into every row, so bringing another chat to the
 * front redraws the rows that show it and leaves the list as it was.
 */
const FrontBotContext = createContext<string | null>(null);

/**
 * Each bot with the person’s threads and those needing attention, and removed
 * bots while the task's archive view asks for them, under a search box whose
 * results take the list's place while it holds a query.
 */
interface TaskPanelBotsTabProps {
  readonly epicId: string;
  /** The panel's view tab: a row dragged to a message box mentions in it. */
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
}

// Keep search mounted in its normal place even before the session exists.
export function WaitingBots(props: {
  readonly epicId: string;
  readonly tabId: string;
}) {
  const [query, setQuery] = useSearchText(props.epicId);
  return (
    <>
      <TaskBotsSearchField
        epicId={props.epicId}
        value={query}
        onValueChange={setQuery}
      />
      {query.trim() ? null : (
        <TaskBotsHeading
          epicId={props.epicId}
          tabId={props.tabId}
          count={null}
        />
      )}
      <OpeningList list="bots">
        <PanelLoadingRows />
      </OpeningList>
    </>
  );
}

/** The standalone list needs its own visibility listener only while drawn. */
function useBotsListShown(listVisible: boolean): boolean {
  const rail = use(TaskRailBotsContext);
  return useMaybeEpicStoreWhen(
    showsTask,
    rail?.shown ?? false,
    rail === null && listVisible,
  );
}

function BotsTabBody(props: TaskPanelBotsTabProps): ReactNode {
  const { query, setQuery, activePanel, showWorkers } = useBotsPanelSearch(
    props.epicId,
    props.tabId,
  );
  const searching = query.trim().length > 0;
  useReportSearching(searching);
  const ahead = use(OpenChatRowsContext);
  const drawn = use(BotsAheadContext) ?? props.bots;
  const bots = searching ? props.bots : drawn;
  return (
    <OpenChatRowsContext value={searching ? null : ahead}>
      <PanelListReaderContext value={searching ? null : taskAsDrawn}>
        <WorkerStatusProvider
          epicId={props.epicId}
          sessionHostId={props.sessionHostId}
          enabled={showWorkers}
          bots={bots}
          searching={searching}
        >
          <BotsPresentation
            {...props}
            bots={bots}
            query={query}
            setQuery={setQuery}
            revealActive={activePanel === "bots"}
          />
        </WorkerStatusProvider>
      </PanelListReaderContext>
    </OpenChatRowsContext>
  );
}

function useBotArchive(
  epicId: string,
  searching: boolean,
  inventory: WorkerInventory | null,
) {
  const unfiltered = use(AttentionContext).filter.length === 0;
  const showArchived =
    useChatArchiveVisibility(epicId) !== CHAT_ARCHIVE_VISIBILITY.Unarchived &&
    unfiltered;
  const ordinary = useArchivedTaskBots(
    !searching && showArchived && !inventory,
  );
  const removed = inventory && unfiltered ? inventory.removed : ordinary;
  return { showArchived, removed, unfiltered };
}

function BotsPresentation(
  props: TaskPanelBotsTabProps & {
    readonly query: string;
    readonly setQuery: (value: string) => void;
    readonly revealActive: boolean;
  },
) {
  const { query, setQuery } = props;
  const searching = query.trim().length > 0;
  const input = use(WorkerInventoryContext);
  const inventory = typeof input === "string" ? null : input;
  const bots = inventory?.bots ?? props.bots;
  const drafts = useDraftTaskBots(props.epicId, props.tabId, bots);
  const total =
    bots.length + drafts.length + use(TeammateTaskBotsContext).length;
  const { showArchived, removed, unfiltered } = useBotArchive(
    props.epicId,
    searching,
    inventory,
  );
  const { count, pending, failed, chatPending } = useBotListPresentation({
    epicId: props.epicId,
    tabId: props.tabId,
    first: bots.at(0)?.chat.id,
    rowCount: total,
    hasContent: searching || (showArchived && removed.length > 0),
  });
  // Discovery can still be pending while workers keep archived roots listed.
  // Keep the virtual list through the last one's departure for focus recovery.
  const loading = pending && (chatPending || !inventory || !unfiltered);
  const taskShown = useBotsListShown(!searching && !loading);
  const rows = searching ? (
    <TaskBotsSearchList
      epicId={props.epicId}
      sessionHostId={props.sessionHostId}
      query={query}
      bots={bots}
    />
  ) : (
    <BotsListContent
      {...props}
      bots={bots}
      drafts={drafts}
      removed={removed}
      showArchived={showArchived}
      pending={pending}
      taskShown={taskShown}
      revealActive={props.revealActive}
    />
  );
  const body = loading ? <PanelLoadingRows /> : rows;
  return (
    <>
      <TaskBotsSearchField
        epicId={props.epicId}
        value={query}
        onValueChange={setQuery}
      />
      {searching ? null : (
        <TaskBotsHeading
          epicId={props.epicId}
          tabId={props.tabId}
          count={count}
        />
      )}
      {searching ? null : <TaskBotsOrderSyncNote epicId={props.epicId} />}
      {body}
      {failed ? <PanelListFailure list="bots" /> : null}
    </>
  );
}

function BotsListContent(
  props: TaskPanelBotsTabProps & {
    readonly drafts: ReadonlyArray<DraftTaskBot>;
    readonly removed: ReadonlyArray<ArchivedTaskBot>;
    readonly showArchived: boolean;
    readonly pending: boolean;
    readonly taskShown: boolean;
    readonly revealActive: boolean;
  },
) {
  const { removed, showArchived, pending, ...list } = props;
  const kept = use(KeptBotsContext);
  const archived = useMemo(() => {
    if (showArchived || !kept) return removed;
    return removed.filter((bot) => kept.has(bot.chat.id));
  }, [removed, kept, showArchived]);
  const rows = (
    <TaskBotsList {...list} archived={archived} showArchived={showArchived} />
  );
  return (
    <SidebarArchiveSource epicId={props.epicId} showArchived={showArchived}>
      {kept ? (
        <PanelWorkerProvider
          epicId={props.epicId}
          tabId={props.tabId}
          sessionHostId={props.sessionHostId}
          showArchived={showArchived}
        >
          {rows}
          {pending && !archived.length ? <PanelLoadingRows /> : null}
        </PanelWorkerProvider>
      ) : (
        rows
      )}
    </SidebarArchiveSource>
  );
}

/**
 * The organization's sync note, under the heading, while the computer keeps
 * retrying the save of the person's last reorder of the task's bots, or
 * waits for them to sign in to send it.
 */
function TaskBotsOrderSyncNote(props: { readonly epicId: string }): ReactNode {
  const pending = useTaskBotOrderPending(props.epicId);
  if (pending !== "retrying" && pending !== "authentication-required")
    return null;
  return <BotOrderSyncNote status={pending} />;
}

/**
 * The search box's text. Until the task's session is open it is also held
 * above the panel, so the panel drawn in its place as the session opens starts
 * from it. Leaving the panel drops what is held along with the box.
 */
function useSearchText(
  epicId: string,
): readonly [string, Dispatch<SetStateAction<string>>] {
  const draft = use(TaskBotsSearchDraftContext);
  const sessionOpen = useMaybeOpenEpicHandle() !== null;
  const [text, setText] = useState(() => draft?.read(epicId) ?? "");
  useEffect(() => {
    if (draft === null || sessionOpen) return;
    draft.write(epicId, text);
    return () => draft.write(epicId, "");
  }, [draft, epicId, sessionOpen, text]);
  return [text, setText];
}

function useBotsPanelSearch(epicId: string, panelTabId: string) {
  const [query, setQuery] = useSearchText(epicId);
  // A reveal lands on a list row, so it clears any query hiding that row.
  const tabId = useEpicViewTabId() ?? "";
  const activePanel = useActiveLeftPanelId(tabId);
  const pendingReveal = useSidebarNodeRevealRequest(tabId);
  const reveal = activePanel === "bots" ? pendingReveal : null;
  const [seenReveal, setSeenReveal] = useState(reveal);
  if (reveal !== seenReveal) {
    setSeenReveal(reveal);
    if (reveal !== null) setQuery("");
  }
  // So does a control that opens the list itself (`clearSearch`).
  const { searchClears, choice } = useTaskPanelStore(
    useShallow((state) => ({
      searchClears: state.searchClearsByTabId[panelTabId] ?? 0,
      choice: state.showWorkersByTabId[panelTabId],
    })),
  );
  const { showWorkers } = useTaskShowWorkers(choice);
  const [seenClears, setSeenClears] = useState(searchClears);
  if (searchClears !== seenClears) {
    setSeenClears(searchClears);
    setQuery("");
  }
  return { query, setQuery, activePanel, showWorkers };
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
    readonly taskShown: boolean;
    readonly drafts: ReadonlyArray<DraftTaskBot>;
    readonly revealActive: boolean;
    readonly archived: ReadonlyArray<ArchivedTaskBot>;
    readonly showArchived: boolean;
  },
): ReactNode {
  const { epicId, tabId, drafts } = props;
  const pressOpensMenu = useCoarsePointer();
  const isSetAside = usePanelSetAside();
  const reportAvailable = useDesktopDialogStore(
    (state) => state.reportIssueAvailable,
  );
  const { chats, filter } = use(AttentionContext);
  const filtered = filter.length > 0;
  useRevealAddedDraft(tabId, drafts, !filtered);
  const { showArchived, archived } = props;
  const pagedArchive = use(SidebarArchiveActive);
  const teammateBots = use(TeammateTaskBotsContext);
  const threadsOfOwnBots = use(TeammateThreadsOfOwnBotsContext);
  const open = useOpenCloudTaskChat(epicId, use(MobileTileOpenTargetContext));
  const viewerId = useThreadReadStore((state) => state.viewerId);
  const threadFilter = useTaskThreadFilter(tabId);
  const workers = use(PanelWorkersContext);
  const complete = use(BotListStatusContext) === "complete";
  // While one of the list's bots is dragged, the list stays as the drag found
  // it: an order that arrives meanwhile is drawn once the drag ends, and a
  // drop is saved against the order shown when it began.
  const dragging = useTaskBotRowDragActive(tabId, epicId);
  const orderEdit = useTaskBotOrderEdit(epicId);
  const liveEdit = filtered ? null : orderEdit;
  const { order, edit, ordering } = useHeldWhile(dragging, {
    order: useTaskBotOrder(epicId),
    edit: liveEdit,
    ordering: useTaskBotsOrdering(epicId),
  });
  const linkedTitles = useLinkedThreadTitles(props.bots, archived, ordering);
  const levels =
    useTaskPanelDrawerClose() === null
      ? DESKTOP_THREAD_LEVELS
      : DRAWER_THREAD_LEVELS;
  const visibleBots = useMemo(() => {
    if (!filtered) return props.bots;
    return props.bots.flatMap((bot) => {
      const threads = bot.threads.filter((thread) =>
        matchesAttention(chats.get(thread.chat.id), filter),
      );
      if (
        threads.length === 0 &&
        !matchesAttention(chats.get(bot.chat.id), filter)
      )
        return [];
      return [withShownThreads(bot, threads)];
    });
  }, [chats, filter, filtered, props.bots]);
  const live = liveBotSection({
    workers,
    cloud: filtered ? null : threadsOfOwnBots,
    open,
    chats,
    epicId,
    tabId,
    sessionHostId: props.sessionHostId,
    bots: visibleBots,
    filtered,
    viewerId,
    threadFilter,
    showArchived,
    pagedArchive,
    levels,
    ordering,
    linkedTitles,
  });
  const keptArchived = useMemo(
    () =>
      pagedArchive
        ? archived.filter((bot) => workers?.order.keptBots.has(bot.chat.id))
        : archived,
    [archived, pagedArchive, workers],
  );
  const removed =
    (showArchived && complete) || archived.length > 0
      ? archivedBotSection({
          workers,
          levels,
          epicId,
          tabId,
          sessionHostId: props.sessionHostId,
          archived: keptArchived,
          pagedArchive,
          ordering,
          linkedTitles,
        })
      : NO_SECTION;
  const empty =
    complete &&
    props.bots.length === 0 &&
    !props.taskShown &&
    !(workers && !showArchived && archived.length);
  // A teammate's threads are listed under All threads only: the person
  // started none of them. The person's own under a teammate's bot, which only
  // a team's computer has, are listed either way. Each of their bots is its
  // own tree, as an own bot is (`liveBotSection`).
  const teammateBlocks = useMemo(
    () =>
      teammateBots.map((bot): BotRowBlock => {
        const shown =
          threadFilter === "all"
            ? bot.threads
            : bot.threads.filter((thread) =>
                cloudChatStartedByViewer(thread, viewerId),
              );
        return {
          rank: {
            rankKey: teammateBotRankKey(bot.chat.identity.chatId),
            createdAt: bot.chat.createdAt,
          },
          name: displayTitle(bot.chat.title ?? "", "bot"),
          updatedAt: cloudChatLastActiveAt(bot.chat),
          rows: [
            {
              key: `teammate:${bot.key}`,
              nodeId: null,
              chatId: bot.chat.identity.chatId,
              estimate: 48,
              content: (
                <TeammateBotRow
                  epicId={epicId}
                  tabId={tabId}
                  bot={bot}
                  open={open}
                />
              ),
            },
            ...teammateThreadPanelRows({
              epicId,
              botKey: bot.key,
              threads: shown,
              levels,
              open,
              ordering,
            }),
          ],
        };
      }),
    [
      epicId,
      levels,
      open,
      ordering,
      tabId,
      teammateBots,
      threadFilter,
      viewerId,
    ],
  );
  // One task can be drawn twice in a view tab. Only the list under the
  // pointer lifts its row.
  const listId = useId();
  const draftRows = useMemo(
    () =>
      drafts.map((bot): PanelVirtualRow => ({
        // Its bot's own key (`liveBotBlock`): the row is the same one.
        key: `bot:${bot.chatId}`,
        nodeId: bot.chatId,
        chatId: bot.chatId,
        estimate: 48,
        content: <DraftBotRow epicId={epicId} bot={bot} />,
      })),
    [drafts, epicId],
  );
  const shownTeammates = filtered ? NO_BLOCKS : teammateBlocks;
  // Under a sort the bots stay in the sequence the drag found them in, as
  // the saved order does: no bot moves under the pointer.
  const sequence = useHeldWhile(
    dragging,
    useMemo(
      () =>
        sortedBotSequence({
          own: live.blocks,
          teammates: shownTeammates,
          order,
          ordering,
        }),
      [live.blocks, order, ordering, shownTeammates],
    ),
  );
  const bots = useMemo(
    () =>
      botRowsInOrder({
        own: live.blocks,
        drafts: filtered ? [] : draftRows,
        teammates: shownTeammates,
        order,
        sequence,
        listId,
      }),
    [draftRows, filtered, listId, order, sequence, live.blocks, shownTeammates],
  );
  const hidden = useMemo(() => {
    if (!filtered) return [];
    const listed = new Set(bots.rows.map((row) => row.nodeId));
    const alreadyPlaced = (id: string) => {
      const worker = workers?.index.workers.get(id);
      return (
        worker &&
        workers &&
        workerListed(workers.order, worker) &&
        listed.has(worker.root.id)
      );
    };
    return Array.from(chats.values()).filter(
      (item) =>
        matchesAttention(item, filter) &&
        !listed.has(item.id) &&
        !alreadyPlaced(item.id),
    );
  }, [bots.rows, chats, filter, filtered, workers]);
  const archiveShelf = useMemo((): PanelVirtualRow | null => {
    if (!pagedArchive) return null;
    const place = { epicId, tabId, sessionHostId: props.sessionHostId };
    const workerOrder = workers?.order;
    return {
      key: "heading:archived-window",
      nodeId: null,
      estimate: 0,
      content: null,
      archiveGroup: {
        group: { kind: "bots" },
        exclude: new Set(keptArchived.map(({ chat }) => chat.id)),
        render: (chat) => (
          <ArchivedBotRow
            {...place}
            bot={{ chat, threads: [] }}
            threadCount={<SidebarArchiveThreadTotal chat={chat} />}
          />
        ),
        childGroups: (row) => {
          const parent = archiveIdentityOfPageRow(row);
          const threads = archivedThreadPlan(
            place,
            { kind: "threads", parent },
            undefined,
            workerOrder,
          );
          return workerOrder
            ? [
                threads,
                archivedWorkerPlan(place, parent, {
                  order: workerOrder,
                  depth: 1,
                  inherited: true,
                }),
              ]
            : [threads];
        },
      },
    };
  }, [epicId, keptArchived, pagedArchive, props.sessionHostId, tabId, workers]);
  const rows = useMemo(() => {
    if (!filtered)
      return [
        ...(empty ? [EMPTY_BOTS_ROW] : []),
        ...bots.rows,
        ...removed.rows,
        ...(archiveShelf === null ? [] : [archiveShelf]),
      ];
    const matches = [
      ...bots.rows,
      ...hidden.map((item): PanelVirtualRow => ({
        key: `attention:${item.id}`,
        nodeId: item.id,
        chatId: item.id,
        estimate: 34,
        content: <HiddenChatLink item={item} />,
      })),
    ];
    return complete && matches.length === 0 ? [NO_FILTER_MATCH_ROW] : matches;
  }, [archiveShelf, bots, empty, removed, hidden, filtered, complete]);
  // A bot being moved to another computer, or set aside, is not moved here.
  const blocks = useMemo(() => {
    const own = new Map(
      props.bots.map((bot) => [ownBotRankKey(bot.chat.id), bot.chat]),
    );
    return bots.placed.map((block): BotOrderTargetBlock => {
      const chat = own.get(block.rankKey);
      return {
        ...block,
        movable: chat === undefined || (!chat.pendingMove && !isSetAside(chat)),
      };
    });
  }, [bots, isSetAside, props.bots]);
  const threadDrop = useThreadDrop({
    epicId,
    tabId,
    rows: live.focusChats,
    isSetAside,
  });
  const target = useBotOrderDropTarget({
    threadDrop,
    epicId,
    tabId,
    listId,
    blocks,
    edit,
    liveEdit,
    ordering,
  });
  const { announceCancelled } = target;
  const listValue = useMemo(
    () => ({ reorders: edit !== null, announceCancelled }),
    [announceCancelled, edit],
  );
  const workerRows = useMemo(
    () => (workers ? new Map(rows.map((row) => [row.key, row])) : null),
    [workers, rows],
  );
  useLayoutEffect(() => {
    if (workerRows) rememberBotPages(tabId, workerRows.values());
  }, [workerRows, tabId]);
  const canFocusRow = useCallback(
    (key: string, menuCounts: boolean) => {
      const row = workerRows?.get(key);
      if (row?.fold) return true;
      if (row?.worker)
        return (
          !isSetAside(row.worker) &&
          // On touch no "…" is drawn.
          ((menuCounts && !pressOpensMenu) ||
            (workers?.ready === true && !row.worker.pendingMove))
        );
      return canFocusBotRow(key, {
        sections: [live, removed],
        reportAvailable,
        isSetAside,
      });
    },
    [
      isSetAside,
      live,
      pressOpensMenu,
      removed,
      reportAvailable,
      workerRows,
      workers,
    ],
  );
  return (
    <>
      <BotOrderListContext value={listValue}>
        <RowPressMenuContext value={pressOpensMenu}>
          <TaskPanelVirtualList
            rows={rows}
            testId="task-panel-bots"
            revealActive={props.revealActive}
            canFocusRow={canFocusRow}
            arrange={null}
            regionRef={target.setRegion}
            botOrder={target.botOrder}
            ordering={ordering}
          />
        </RowPressMenuContext>
      </BotOrderListContext>
      {threadDrop.pending ? <ThreadMovePending /> : null}
      <BotOrderDropZone {...target.dropZone} />
      <BotOrderAnnouncer said={target.said} />
    </>
  );
}

/** The rows of a bot's threads that the task's cloud list gives, as its tree. */
function teammateThreadPanelRows(input: {
  readonly epicId: string;
  readonly botKey: string;
  readonly threads: ReadonlyArray<CloudChatSummaryV14>;
  readonly levels: number;
  readonly open: (
    chat: CloudChatSummaryV13,
    name: string,
    pane: CloudChatPane,
  ) => void;
  readonly ordering: BotsOrdering;
}): ReadonlyArray<PanelVirtualRow> {
  const rows = teammateThreadRows(input.threads, input.ordering);
  return rows.map((row, index) => {
    const line = drawnAt(row, input.levels);
    return {
      key: `teammate-thread:${input.botKey}:${row.thread.identity.chatId}`,
      nodeId: null,
      chatId: row.thread.identity.chatId,
      estimate: 29,
      content: (
        <ThreadRowPlace
          line={line}
          className={cn(
            "ms-5.5 me-1.5",
            index > 0 && "pt-px",
            index === rows.length - 1 && "mb-1",
          )}
        >
          <TeammateBotThreadRow
            epicId={input.epicId}
            chat={row.thread}
            elbow={threadElbowClass(line.startsAtParent)}
            open={input.open}
          />
        </ThreadRowPlace>
      ),
    };
  });
}

/** A chat a status filter matches that the list has no row for. */
function HiddenChatLink({ item }: { item: AttentionItem }) {
  const { open } = use(AttentionContext);
  const inventory = use(WorkerInventoryContext);
  const records = typeof inventory === "string" ? null : inventory.records;
  const liveChat = useMaybeEpicStoreWhen(
    (state) =>
      Object.hasOwn(state.chats.byId, item.id)
        ? state.chats.byId[item.id]
        : null,
    null,
    !records,
  );
  const chat =
    records && Object.hasOwn(records, item.id) ? records[item.id] : liveChat;
  const parentId = chat?.threadOf ?? chat?.parentId;
  const liveTitle = useMaybeEpicStoreWhen(
    (state) =>
      parentId && Object.hasOwn(state.chats.byId, parentId)
        ? state.chats.byId[parentId].title
        : null,
    null,
    !records,
  );
  const parentTitle =
    records && parentId && Object.hasOwn(records, parentId)
      ? records[parentId].title
      : liveTitle;
  if (!chat) return null;
  let source = "Other chat";
  if (chat.archivedAt !== null) source = "Archived";
  else if (chat.chatKind === "agent") source = "Worker";
  return (
    <Button
      variant="ghost"
      size="xs"
      className="w-full"
      onClick={() => open(item)}
    >
      <span className="truncate">
        {source} · {chat.title || "Untitled"}
        {parentTitle ? ` in ${parentTitle}` : ""}
      </span>
      <span>Open</span>
    </Button>
  );
}

/**
 * `value` as it was when `holding` became true, for as long as it stays true;
 * `value` itself otherwise.
 */
function useHeldWhile<T>(holding: boolean, value: T): T {
  const [held, setHeld] = useState<{ readonly value: T } | null>(null);
  if (holding && held === null) {
    setHeld({ value });
    return value;
  }
  if (!holding && held !== null) {
    setHeld(null);
    return value;
  }
  return held === null ? value : held.value;
}

/**
 * What focusing a run of the list's rows reads: the chat each row that stands
 * for one opens.
 */
interface RowSection {
  readonly focusChats: ReadonlyMap<string, TaskChatRow>;
}

/** The Archived group's rows. */
interface ArchivedSection extends RowSection {
  readonly rows: ReadonlyArray<PanelVirtualRow>;
}

/**
 * One bot's rows: its own, then what is listed under it. `rank` places the
 * bot in the person's Bots order; `null` for a bot still opening, which no
 * order places.
 */
interface BotRowBlock {
  readonly rank: BotRank | null;
  /** The bot's name, as its row shows it. */
  readonly name: string;
  /** When the bot was last active, which a sort by Last updated reads. */
  readonly updatedAt: number;
  readonly rows: ReadonlyArray<PanelVirtualRow>;
}

/** The person's own live bots, each with its rows. */
interface LiveBotSection extends RowSection {
  readonly blocks: ReadonlyArray<BotRowBlock>;
}

interface LiveBotBlock extends BotRowBlock, RowSection {}

const NO_SECTION: ArchivedSection = {
  rows: [],
  focusChats: new Map(),
};

/**
 * The live bots' rows, the person's own and their teammates', each bot with
 * what is listed under it, in the person's Bots order (`inBotOrder`): with no
 * order served, the person's own bots and then their teammates', as the list
 * was before orders. A bot still opening stays at the top, and a New bot tab's
 * row stands where its bot will join: after the person's own bots, or after
 * every bot of a served order. Under a sort the bots on each side of the
 * New bot rows follow `sequence` (`sortedBotSequence`), and none crosses
 * them.
 *
 * `placed` is the bots an order places, in list order, which a dragged bot
 * can be put before or after.
 */
function botRowsInOrder(input: {
  readonly own: ReadonlyArray<BotRowBlock>;
  readonly drafts: ReadonlyArray<PanelVirtualRow>;
  readonly teammates: ReadonlyArray<BotRowBlock>;
  readonly order: ReadonlyArray<string> | null;
  /** The bots' rank keys as a sort draws them, `null` in Custom. */
  readonly sequence: ReadonlyArray<string> | null;
  readonly listId: string;
}): {
  readonly rows: ReadonlyArray<PanelVirtualRow>;
  readonly placed: ReadonlyArray<Omit<BotOrderTargetBlock, "movable">>;
} {
  const { own, drafts, teammates, order, sequence, listId } = input;
  const { custom, beforeDrafts } = botRuns(own, teammates, order);
  const place =
    sequence === null
      ? null
      : new Map(sequence.map((key, index) => [key, index]));
  // A bot the sequence does not hold joined after it was taken: it goes last
  // in its run.
  const placeOf = (block: RankedBlock) =>
    place?.get(block.rank.rankKey) ?? place?.size ?? 0;
  const drawn = (blocks: ReadonlyArray<RankedBlock>) =>
    place === null
      ? blocks
      : [...blocks].sort((left, right) => placeOf(left) - placeOf(right));
  const ordered = [
    ...drawn(custom.slice(0, beforeDrafts)),
    ...drawn(custom.slice(beforeDrafts)),
  ];
  // Opening bots have no rank yet. Keep the same row mounted when the
  // first snapshot gives them one, without making them landing places.
  const opening = own.filter((block) => block.rank === null);
  const renderRows = (block: BotRowBlock) =>
    sharedSection(rowsWithDropTargets, block.rows, [listId], () =>
      withDropTargets(block.rows, listId),
    );
  return {
    rows: [
      ...opening.flatMap(renderRows),
      ...ordered.slice(0, beforeDrafts).flatMap(renderRows),
      ...drafts,
      ...ordered.slice(beforeDrafts).flatMap(renderRows),
    ],
    placed: ordered.map((block) => ({
      ...block.rank,
      name: block.name,
      rowKeys: block.rows.map((row) => row.key),
    })),
  };
}

const NO_BLOCKS: ReadonlyArray<BotRowBlock> = [];

type RankedBlock = BotRowBlock & { readonly rank: BotRank };

/**
 * The bots an order places, in Custom's order, and how many of them stand
 * before the New bot rows: the two runs a sort orders inside.
 */
function botRuns(
  own: ReadonlyArray<BotRowBlock>,
  teammates: ReadonlyArray<BotRowBlock>,
  order: ReadonlyArray<string> | null,
): {
  readonly custom: ReadonlyArray<RankedBlock>;
  readonly beforeDrafts: number;
} {
  const ranked = [...own, ...teammates].flatMap((block) =>
    block.rank === null ? [] : [{ ...block, rank: block.rank }],
  );
  const custom = inBotOrder(ranked, (block) => block.rank, order);
  return {
    custom,
    beforeDrafts:
      order === null ? ranked.length - teammates.length : custom.length,
  };
}

/**
 * The bots' rank keys in the order a sort draws them, `null` in Custom: each
 * run sorted by what its rows show, bots that tie keeping Custom's order.
 */
function sortedBotSequence(input: {
  readonly own: ReadonlyArray<BotRowBlock>;
  readonly teammates: ReadonlyArray<BotRowBlock>;
  readonly order: ReadonlyArray<string> | null;
  readonly ordering: BotsOrdering;
}): ReadonlyArray<string> | null {
  const { ordering } = input;
  if (ordering === null) return null;
  const { custom, beforeDrafts } = botRuns(
    input.own,
    input.teammates,
    input.order,
  );
  const sorted = (blocks: ReadonlyArray<RankedBlock>) =>
    inBotsOrdering(
      blocks,
      (block) => ({
        title: block.name,
        createdAt: block.rank.createdAt,
        updatedAt: block.updatedAt,
      }),
      ordering,
    );
  return [
    ...sorted(custom.slice(0, beforeDrafts)),
    ...sorted(custom.slice(beforeDrafts)),
  ].map((block) => block.rank.rankKey);
}

/** Keep the same row elements when a thread joins or leaves below a bot. */
function withDropTargets(
  rows: ReadonlyArray<PanelVirtualRow>,
  listId: string,
): ReadonlyArray<PanelVirtualRow> {
  return rows.map((row, index) => ({
    ...row,
    content: (
      <BotOrderRow listId={listId} rowKey={row.key} head={index === 0}>
        {row.content}
      </BotOrderRow>
    ),
  }));
}

/** Scrolls the list to a New bot tab's row when the tab opens. */
function useRevealAddedDraft(
  tabId: string,
  drafts: ReadonlyArray<DraftTaskBot>,
  drawn: boolean,
): void {
  const seen = useRef<{
    readonly tabId: string;
    readonly tileIds: ReadonlySet<string>;
  } | null>(null);
  useEffect(() => {
    const before = seen.current;
    // Every open tab, because a tab's draft can load long after it opened.
    const { canvasByTabId } = useEpicCanvasStore.getState();
    const tiles = canvasByTabId[tabId]?.tilesByInstanceId ?? {};
    seen.current = {
      tabId,
      tileIds: new Set(
        Object.values(tiles).flatMap((ref) => (ref ? [ref.id] : [])),
      ),
    };
    if (before?.tabId !== tabId || !drawn) return;
    const added = drafts.findLast((bot) => !before.tileIds.has(bot.tile.id));
    if (added !== undefined) requestPanelChatReveal(tabId, added.chatId);
  }, [drafts, drawn, tabId]);
}

const EMPTY_BOTS_ROW: PanelVirtualRow = {
  key: "empty:bots",
  nodeId: null,
  estimate: 28,
  content: <PanelEmpty text={null} action={null} />,
};

const NO_FILTER_MATCH_ROW: PanelVirtualRow = {
  key: "empty:filter",
  nodeId: null,
  estimate: 40,
  content: (
    <PanelEmpty
      text="No bots, threads or workers match the filter."
      action={null}
    />
  ),
};

/**
 * Each section built once per list it draws, and shared by every mount of the
 * panel while that list and the rest of its inputs hold: opening the panel
 * again, or coming back to the task, draws the rows it already has.
 */
const liveSections = new WeakMap<
  ReadonlyArray<TaskBotSummary>,
  { readonly inputs: readonly unknown[]; readonly section: LiveBotSection }
>();
/**
 * A chat that changes leaves other bots' summaries as they were, so the
 * other rows keep the same elements.
 */
const liveBlocks = new WeakMap<
  TaskBotSummary,
  { readonly inputs: readonly unknown[]; readonly section: LiveBotBlock }
>();
/** Each bot as the attention filter last listed it. */
const filteredBots = new WeakMap<TaskBotSummary, TaskBotSummary>();
const rowsWithDropTargets = new WeakMap<
  ReadonlyArray<PanelVirtualRow>,
  {
    readonly inputs: readonly unknown[];
    readonly section: ReadonlyArray<PanelVirtualRow>;
  }
>();
const archivedBlocks = new WeakMap<
  ArchivedTaskBot,
  { readonly inputs: readonly unknown[]; readonly section: ArchivedSection }
>();
const archivedSections = new WeakMap<
  ReadonlyArray<ArchivedTaskBot>,
  { readonly inputs: readonly unknown[]; readonly section: ArchivedSection }
>();

function sharedSection<Key extends object, Section>(
  cache: WeakMap<
    Key,
    { readonly inputs: readonly unknown[]; readonly section: Section }
  >,
  key: Key,
  inputs: readonly unknown[],
  build: () => Section,
): Section {
  const cached = cache.get(key);
  if (
    cached !== undefined &&
    inputs.every((input, index) => Object.is(input, cached.inputs[index]))
  )
    return cached.section;
  const section = build();
  cache.set(key, { inputs, section });
  return section;
}

interface RowPlace {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
}

function pushArchivedThreads(
  section: {
    readonly rows: PanelVirtualRow[];
    readonly focusChats: Map<string, TaskChatRow>;
  },
  place: RowPlace,
  group: {
    readonly bot: TaskChatRow;
    readonly threads: readonly TaskChatRow[];
    readonly afterLiveBot: boolean;
  },
): void {
  const { threads, afterLiveBot } = group;
  threads.forEach((thread, index) => {
    const key = `archived-thread:${thread.id}`;
    section.focusChats.set(key, thread);
    section.rows.push({
      key,
      nodeId: null,
      chatId: thread.id,
      estimate: 29,
      content: (
        <ThreadRowPlace
          line={{ depth: 1, startsAtParent: index === 0, rails: [] }}
          className={cn(
            "ms-5.5 me-1.5",
            index > 0 && "pt-px",
            index === threads.length - 1 &&
              (afterLiveBot ? "mb-[calc(var(--spacing)+1px)]" : "mb-1"),
          )}
        >
          <ArchivedThreadRow
            epicId={place.epicId}
            tabId={place.tabId}
            sessionHostId={place.sessionHostId}
            thread={thread}
            first={index === 0}
          />
        </ThreadRowPlace>
      ),
    });
  });
}

/** `bot` with only `threads`, the same object while both stay the same. */
function withShownThreads(
  bot: TaskBotSummary,
  threads: ReadonlyArray<TaskThreadSummary>,
): TaskBotSummary {
  const held = filteredBots.get(bot);
  if (
    held !== undefined &&
    held.threads.length === threads.length &&
    held.threads.every((thread, index) => thread === threads[index])
  )
    return held;
  const filtered = { ...bot, threads };
  filteredBots.set(bot, filtered);
  return filtered;
}

interface LiveBotInput extends RowPlace {
  readonly pagedArchive: boolean;
  readonly filtered: boolean;
  readonly workers: PanelWorkers | null;
  readonly cloud: ThreadsOfOwnBots | null;
  readonly open: CloudOpener;
  readonly viewerId: string | null;
  readonly chats: ReadonlyMap<string, unknown>;
  readonly threadFilter: TaskThreadFilter;
  readonly showArchived: boolean;
  readonly levels: number;
  readonly ordering: BotsOrdering;
  readonly linkedTitles: LinkedThreadTitles;
}

/** A chat as a sort reads it: the title and the time its row shows. */
function chatOrderingKeys(
  chat: TaskChatRow,
  title: string,
): StartedOrderingKeys {
  return {
    id: chat.id,
    title,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
  };
}

/** A bot's archived threads, which a sort orders among themselves. */
function archivedThreadsInOrder(
  threads: ReadonlyArray<TaskChatRow>,
  ordering: BotsOrdering,
  linkedTitles: LinkedThreadTitles,
): ReadonlyArray<TaskChatRow> {
  return inBotsOrderingByStart(
    threads,
    (chat) => chatOrderingKeys(chat, sortedThreadTitle(chat, linkedTitles)),
    ordering,
  );
}

/**
 * My threads keeps the person’s own threads and those needing attention.
 * A status filter limits the input to matching chats and their parent bots.
 * A thread is drawn under the
 * thread it was started from while that one is listed too
 * (`threadDisplayRows`), indented at most `levels - 1` levels.
 */
function liveBotSection(
  input: LiveBotInput & { readonly bots: ReadonlyArray<TaskBotSummary> },
): LiveBotSection {
  const { bots, chats } = input;
  const inputs = [
    input.epicId,
    input.tabId,
    input.sessionHostId,
    input.viewerId,
    input.threadFilter,
    input.filtered,
    input.showArchived,
    input.pagedArchive,
    input.levels,
    input.ordering,
    input.linkedTitles,
  ];
  // Only "mine" reads the chats that need attention, and of those only a
  // bot's own threads: another chat's leaves the bot's rows as they are.
  const all = input.threadFilter === "all";
  const attention = (bot: TaskBotSummary): string | null =>
    all
      ? null
      : bot.threads
          .flatMap(({ chat }) => (chats.has(chat.id) ? [chat.id] : []))
          .join("\n");
  const sectionInputs = [
    ...inputs,
    all ? null : chats,
    input.workers,
    input.cloud,
    input.cloud?.size ? input.open : null,
  ];
  return sharedSection(liveSections, bots, sectionInputs, () => {
    const focusChats = new Map<string, TaskChatRow>();
    const blocks = bots.map((bot) =>
      sharedSection(
        liveBlocks,
        bot,
        [
          ...inputs,
          attention(bot),
          input.workers?.blocks.get(bot.chat.id)?.key,
          input.cloud?.get(bot.chat.id),
          input.cloud?.has(bot.chat.id) ? input.open : null,
        ],
        () => liveBotBlock(bot, input),
      ),
    );
    for (const block of blocks) {
      for (const [key, chat] of block.focusChats) focusChats.set(key, chat);
    }
    return { focusChats, blocks };
  });
}

function liveBotBlock(bot: TaskBotSummary, input: LiveBotInput): LiveBotBlock {
  const { viewerId, threadFilter, showArchived, levels, ordering } = input;
  const rows: PanelVirtualRow[] = [];
  const focusChats = new Map<string, TaskChatRow>();
  focusChats.set(`bot:${bot.chat.id}`, bot.chat);
  const threads = newestStartedFirst(
    threadFilter === "all"
      ? bot.threads
      : bot.threads.filter(
          (thread) =>
            inMyThreads(thread, viewerId) || input.chats.has(thread.chat.id),
        ),
  );
  const shown = threads.map((thread) =>
    taskChatIdentity(thread.chat, input.sessionHostId),
  );
  const displayRows = threadDisplayRows(
    threads,
    ordering === null
      ? null
      : (siblings) =>
          inBotsOrderingByStart(
            siblings,
            (thread) =>
              chatOrderingKeys(
                thread.chat,
                sortedThreadTitle(thread.chat, input.linkedTitles),
              ),
            ordering,
          ),
  );
  const archivedThreads = archivedThreadsInOrder(
    bot.archivedThreads,
    ordering,
    input.linkedTitles,
  );
  const hasArchived =
    showArchived && !input.pagedArchive && archivedThreads.length > 0;
  const cloud =
    input.cloud
      ?.get(bot.chat.id)
      ?.filter(
        (thread) =>
          threadFilter === "all" || cloudChatStartedByViewer(thread, viewerId),
      ) ?? [];
  const projection =
    bot.opening || !bot.chat.ownedByViewer
      ? undefined
      : input.workers?.blocks.get(bot.chat.id);
  if (projection) {
    appendOutline({
      ...input,
      bot: bot.chat,
      projection,
      rows,
      focusChats,
      archivedThreads: hasArchived
        ? archivedThreads
        : archivedThreads.filter(
            (chat) => !input.filtered && keptRoot(projection.order, chat.id),
          ),
      live: { bot, display: displayRows, shown, cloud, open: input.open },
    });
  } else {
    rows.push({
      key: `bot:${bot.chat.id}`,
      nodeId: bot.chat.id,
      chatId: bot.chat.id,
      estimate: 48,
      content: (
        <TaskBotFlatRow
          epicId={input.epicId}
          tabId={input.tabId}
          sessionHostId={input.sessionHostId}
          bot={bot}
          threads={shown}
          row={null}
          first={false}
          last={threads.length === 0}
          hasArchived={hasArchived}
        />
      ),
    });
    displayRows.forEach((row, index) => {
      const { chat } = row.thread;
      focusChats.set(`thread:${chat.id}`, chat);
      rows.push({
        key: `thread:${chat.id}`,
        nodeId: chat.id,
        chatId: chat.id,
        estimate: 29,
        content: (
          <TaskBotFlatRow
            epicId={input.epicId}
            tabId={input.tabId}
            sessionHostId={input.sessionHostId}
            bot={bot}
            threads={shown}
            row={drawnAt(row, levels)}
            first={index === 0}
            last={index === displayRows.length - 1}
            hasArchived={hasArchived}
          />
        ),
      });
    });
    if (hasArchived) {
      rows.push({
        key: `archived-threads:${bot.chat.id}`,
        nodeId: null,
        estimate: 28,
        content: (
          <div className="pb-1">
            <ArchivedThreadsRow count={archivedThreads.length} />
          </div>
        ),
      });
      pushArchivedThreads({ rows, focusChats }, input, {
        bot: bot.chat,
        threads: archivedThreads,
        afterLiveBot: true,
      });
    }
    if (cloud.length)
      rows.push(
        ...teammateThreadPanelRows({
          epicId: input.epicId,
          botKey: bot.chat.id,
          threads: cloud,
          levels,
          open: input.open,
          ordering,
        }),
      );
    appendArchivedThreadWindow(rows, {
      place: input,
      bot: bot.chat,
      retained: [],
      workerOrder: undefined,
    });
  }
  return {
    rank:
      bot.opening === true
        ? null
        : {
            rankKey: ownBotRankKey(bot.chat.id),
            createdAt: bot.chat.createdAt,
          },
    name: displayTitle(bot.chat.title, "bot"),
    updatedAt: bot.chat.updatedAt,
    rows,
    focusChats,
  };
}

type PanelThread =
  | { kind: "live"; thread: TaskThreadSummary }
  | { kind: "archived"; chat: TaskChatRow }
  | { kind: "cloud"; chat: CloudChatSummaryV14 };

type CloudOpener = (
  chat: CloudChatSummaryV13,
  name: string,
  pane: CloudChatPane,
) => void;

interface OutlineBlock extends RowPlace {
  readonly pagedArchive: boolean;
  readonly bot: TaskChatRow;
  readonly projection: WorkerProjection;
  readonly rows: PanelVirtualRow[];
  readonly focusChats: Map<string, TaskChatRow>;
  readonly levels: number;
  readonly ordering: BotsOrdering;
  readonly archivedThreads: readonly TaskChatRow[];
  readonly live: {
    bot: TaskBotSummary;
    display: readonly ThreadDisplayRow<TaskThreadSummary>[];
    shown: readonly ChatIdentity[];
    cloud: readonly CloudChatSummaryV14[];
    open: CloudOpener;
  } | null;
}

function appendOutline(block: OutlineBlock) {
  const {
    bot,
    live,
    projection,
    archivedThreads,
    rows,
    epicId,
    tabId,
    sessionHostId,
  } = block;
  const entries: ThreadEntry<PanelThread>[] = [];
  for (const { depth, thread } of live?.display ?? [])
    entries.push({
      kind: "thread",
      depth,
      id: thread.chat.id,
      thread: { kind: "live", thread },
    });
  if (live && archivedThreads.length && !block.pagedArchive)
    entries.push({ kind: "divider", depth: 1 });
  for (const chat of archivedThreads)
    entries.push({
      kind: "thread",
      depth: 1,
      id: chat.id,
      thread: { kind: "archived", chat },
    });
  if (live)
    for (const { depth, thread } of teammateThreadRows(
      live.cloud,
      block.ordering,
    )) {
      entries.push({
        kind: "thread",
        depth,
        id: null,
        thread: { kind: "cloud", chat: thread },
      });
    }
  const { folds, lines } = workerOutline(bot.id, entries, projection);
  const fold = folds.get(bot.id);
  const key = live ? `bot:${bot.id}` : `archived:${bot.id}`;
  const place = { epicId, tabId, sessionHostId };
  rows.push({
    key,
    fold,
    nodeId: live ? bot.id : null,
    chatId: bot.id,
    estimate: 48,
    content: live ? (
      <TaskBotFlatRow
        {...place}
        bot={live.bot}
        threads={live.shown}
        row={null}
        first={false}
        last={!lines.length}
        hasArchived={false}
        fold={fold}
      />
    ) : (
      <ArchivedBotRow
        epicId={epicId}
        sessionHostId={sessionHostId}
        bot={{ chat: bot, threads: archivedThreads }}
        threadCount={
          block.pagedArchive ? (
            <SidebarArchiveThreadTotal chat={bot} />
          ) : undefined
        }
        fold={fold}
      />
    ),
  });
  const parents = new Map([[bot.id, key]]);
  const archiveParents: { chat: TaskChatRow; depth: number }[] = [];
  const endArchiveBranches = (depth: number) => {
    for (
      let branch = archiveParents.at(-1);
      branch && branch.depth >= depth;
      branch = archiveParents.at(-1)
    ) {
      archiveParents.pop();
      const identity = archiveIdentity(branch.chat);
      if (identity === null) continue;
      rows.push({
        key: `archive-window:workers:${branch.chat.id}`,
        nodeId: null,
        estimate: 0,
        content: null,
        archiveGroup: archivedWorkerPlan(place, identity, {
          order: projection.order,
          depth: Math.min(branch.depth + 1, block.levels),
          inherited:
            branch.chat.archivedAt !== null ||
            projection.order.index.workers.get(branch.chat.id)?.archived ===
              true,
        }),
      });
    }
  };
  if (block.pagedArchive) archiveParents.push({ chat: bot, depth: 0 });
  lines.forEach((raw, i) => {
    endArchiveBranches(raw.depth);
    const line = drawnAt(raw, block.levels);
    const first = i === 0;
    const last = i === lines.length - 1;
    const elbow = threadElbowClass(line.startsAtParent);
    const wrap = (content: ReactNode) => (
      <ThreadRowPlace
        line={line}
        className={cn(
          "ms-5.5 me-1.5 flex flex-col",
          !first && "pt-px",
          last && "pb-1",
        )}
      >
        {content}
      </ThreadRowPlace>
    );
    if (line.kind === "divider") {
      rows.push({
        key: `archived-threads:${bot.id}`,
        nodeId: null,
        estimate: 28,
        content: (
          <ThreadRowPlace line={line} className="ms-5.5 pb-1">
            <ArchivedThreadsRow count={archivedThreads.length} joined />
          </ThreadRowPlace>
        ),
      });
      return;
    }
    if (line.kind === "worker") {
      const { chat } = line.worker;
      if (block.pagedArchive) archiveParents.push({ chat, depth: raw.depth });
      const archived =
        line.worker.archived &&
        workerUrgency(line.worker, projection.order.states) === undefined;
      const rowKey = `worker:${chat.id}`;
      parents.set(chat.id, rowKey);
      const arrow = folds.get(chat.id);
      rows.push({
        key: rowKey,
        nodeId: null,
        chatId: chat.id,
        estimate: 29,
        worker: chat,
        fold: arrow,
        content: wrap(
          <div className={elbow}>
            <PanelWorkerRow
              epicId={epicId}
              chat={chat}
              archived={archived}
              fold={arrow}
            />
          </div>,
        ),
      });
      return;
    }
    if (line.kind === "more") {
      rows.push({
        key: `worker-more:${line.parentId}`,
        nodeId: null,
        estimate: 29,
        content: wrap(
          <div className={elbow}>
            <MoreWorkers
              {...line}
              botId={bot.id}
              parentKey={parents.get(line.parentId) ?? key}
            />
          </div>,
        ),
      });
      return;
    }
    const thread = line.thread;
    if (thread.kind === "cloud") {
      if (live)
        rows.push({
          key: `teammate-thread:${bot.id}:${thread.chat.identity.chatId}`,
          nodeId: null,
          chatId: thread.chat.identity.chatId,
          estimate: 29,
          content: wrap(
            <TeammateBotThreadRow
              epicId={epicId}
              chat={thread.chat}
              elbow={elbow}
              open={live.open}
            />,
          ),
        });
      return;
    }
    const chat = thread.kind === "live" ? thread.thread.chat : thread.chat;
    if (block.pagedArchive) archiveParents.push({ chat, depth: raw.depth });
    const threadKey =
      thread.kind === "live"
        ? `thread:${chat.id}`
        : `archived-thread:${chat.id}`;
    parents.set(chat.id, threadKey);
    block.focusChats.set(threadKey, chat);
    const arrow = folds.get(chat.id);
    const content =
      thread.kind === "live" && live ? (
        <TaskBotFlatRow
          {...place}
          bot={live.bot}
          threads={live.shown}
          row={{ ...line, thread: thread.thread }}
          first={first}
          last={last}
          hasArchived={false}
          fold={arrow}
        />
      ) : (
        wrap(
          <ArchivedThreadRow
            {...place}
            thread={chat}
            first={line.startsAtParent}
            fold={arrow}
          />,
        )
      );
    rows.push({
      key: threadKey,
      chatId: chat.id,
      nodeId: thread.kind === "live" ? chat.id : null,
      estimate: 29,
      fold: arrow,
      content,
    });
  });
  endArchiveBranches(1);
  appendArchivedThreadWindow(rows, {
    place: block,
    bot,
    retained: archivedThreads,
    workerOrder: projection.order,
  });
  endArchiveBranches(0);
}

function appendArchivedThreadWindow(
  rows: PanelVirtualRow[],
  input: {
    readonly place: RowPlace & { readonly pagedArchive: boolean };
    readonly bot: TaskChatRow;
    readonly retained: readonly TaskChatRow[];
    readonly workerOrder: WorkerProjection["order"] | undefined;
  },
) {
  const { place, bot, retained, workerOrder } = input;
  const parent = archiveIdentity(bot);
  if (!place.pagedArchive || parent === null) return;
  rows.push({
    key: `archive-window:threads:${bot.id}`,
    nodeId: null,
    estimate: 0,
    content: null,
    archiveGroup: archivedThreadPlan(
      place,
      { kind: "threads", parent },
      new Set(retained.map((thread) => thread.id)),
      workerOrder,
    ),
  });
}

function archiveIdentity(parent: TaskChatRow): ArchivedChatIdentity | null {
  const { id, userId, hostId } = parent;
  if (!id || !userId || !hostId || parent.pendingMove) return null;
  return { chatId: id, ownerUserId: userId, originHostId: hostId };
}

function archiveIdentityOfPageRow({
  chatId,
  ownerUserId,
  originHostId,
}: ArchivedChatIdentity) {
  return { chatId, ownerUserId, originHostId };
}

function archivedThreadPlan(
  place: RowPlace,
  group: ArchivedChatGroup,
  exclude: ReadonlySet<string> | undefined,
  workerOrder: WorkerProjection["order"] | undefined,
): SidebarArchivePlan {
  return {
    group,
    exclude,
    render: (thread) => (
      <ThreadRowPlace
        line={{ depth: 1, startsAtParent: false, rails: [] }}
        className="ms-5.5 me-1.5"
      >
        <ArchivedThreadRow
          {...place}
          thread={thread}
          first={false}
          windowedWorkers={workerOrder !== undefined}
        />
      </ThreadRowPlace>
    ),
    childGroups: (row) =>
      workerOrder
        ? [
            archivedWorkerPlan(place, archiveIdentityOfPageRow(row), {
              order: workerOrder,
              depth: 2,
              inherited: true,
            }),
          ]
        : [],
  };
}

function archivedWorkerPlan(
  place: RowPlace,
  parent: ArchivedChatIdentity,
  options: {
    readonly order: WorkerProjection["order"];
    readonly depth: number;
    readonly inherited: boolean;
  },
): SidebarArchivePlan {
  const { order, depth, inherited } = options;
  const children = workerChildren(order, parent.chatId, false, null);
  const kept = children?.ids
    .slice(0, children.total)
    .filter((id) => order.index.workers.get(id)?.archived);
  return {
    group: { kind: "workers", parent },
    exclude: kept?.length ? new Set(kept) : undefined,
    depth,
    inherited,
    render: (chat) => (
      <ThreadRowPlace
        line={{ depth, startsAtParent: false, rails: [] }}
        className="ms-5.5 me-1.5"
      >
        <div className={threadElbowClass(false)}>
          <PanelWorkerRow
            epicId={place.epicId}
            chat={chat}
            archived
            fold={undefined}
          />
        </div>
      </ThreadRowPlace>
    ),
    childGroups: (row) => [
      archivedWorkerPlan(place, archiveIdentityOfPageRow(row), {
        order,
        depth: Math.min(2, depth + 1),
        inherited: true,
      }),
    ],
  };
}

/**
 * How many levels of a bot's thread tree the desktop list draws, the bot's own
 * threads being the first: a deeper thread is drawn at the last one, so its
 * title keeps its room in a narrow column.
 */
const DESKTOP_THREAD_LEVELS = 4;

/**
 * The same for the phone's drawer, whose column is narrower: a thread at level
 * 3 or deeper keeps about 120px of title at 320px wide.
 */
const DRAWER_THREAD_LEVELS = 2;

/**
 * `row` as a list drawing `levels` levels draws it. A deeper thread stays in
 * its place but is drawn at the last level, as one more row there: its elbow
 * runs on from the row above, which is drawn at that level too, and it carries
 * no line at or past that level.
 */
function drawnAt<T extends ThreadLine>(row: T, levels: number): T {
  if (row.depth <= levels) return row;
  return {
    ...row,
    depth: levels,
    startsAtParent: false,
    rails: row.rails.filter((level) => level < levels),
  };
}

interface ArchivedInput extends RowPlace {
  readonly pagedArchive: boolean;
  readonly workers: PanelWorkers | null;
  readonly levels: number;
  readonly ordering: BotsOrdering;
  readonly linkedTitles: LinkedThreadTitles;
}

function archivedBotBlock(
  bot: ArchivedTaskBot,
  input: ArchivedInput,
): ArchivedSection {
  const rows: PanelVirtualRow[] = [];
  const focusChats = new Map<string, TaskChatRow>();
  const projection = input.workers?.blocks.get(bot.chat.id);
  const threads = archivedThreadsInOrder(
    bot.threads,
    input.ordering,
    input.linkedTitles,
  );
  if (projection && bot.chat.ownedByViewer) {
    appendOutline({
      ...input,
      rows,
      focusChats,
      bot: bot.chat,
      projection,
      archivedThreads: projection.showArchived
        ? threads
        : threads.filter((thread) => keptRoot(projection.order, thread.id)),
      live: null,
    });
  } else {
    rows.push({
      key: `archived:${bot.chat.id}`,
      nodeId: null,
      chatId: bot.chat.id,
      estimate: 48,
      content: (
        <ArchivedBotRow
          epicId={input.epicId}
          sessionHostId={input.sessionHostId}
          bot={bot}
        />
      ),
    });
    pushArchivedThreads({ rows, focusChats }, input, {
      bot: bot.chat,
      threads,
      afterLiveBot: false,
    });
  }
  return { rows, focusChats };
}

/** The Archived group: its heading, and each removed bot with its threads. */
function archivedBotSection(
  input: ArchivedInput & { readonly archived: ReadonlyArray<ArchivedTaskBot> },
): ArchivedSection {
  const { archived } = input;
  const place = [
    input.epicId,
    input.tabId,
    input.sessionHostId,
    input.levels,
    input.ordering,
    input.linkedTitles,
    input.pagedArchive,
  ];
  return sharedSection(
    archivedSections,
    archived,
    [...place, input.workers],
    (): ArchivedSection => {
      const section = {
        rows: [] as PanelVirtualRow[],
        focusChats: new Map<string, TaskChatRow>(),
      };
      if (!input.pagedArchive)
        section.rows.push({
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
      if (!input.pagedArchive && archived.length === 0)
        section.rows.push({
          key: "empty:archived",
          nodeId: null,
          estimate: 28,
          content: <PanelEmpty text="No archived bots." action={null} />,
        });
      const drawn = inBotsOrdering(
        archived,
        (bot) =>
          chatOrderingKeys(bot.chat, displayTitle(bot.chat.title, "bot")),
        input.ordering,
      );
      for (const bot of drawn) {
        const block = sharedSection(
          archivedBlocks,
          bot,
          [...place, input.workers?.blocks.get(bot.chat.id)?.key],
          () => archivedBotBlock(bot, input),
        );
        section.rows.push(...block.rows);
        for (const [key, chat] of block.focusChats)
          section.focusChats.set(key, chat);
      }
      return section;
    },
  );
}

function TaskBotsHeading(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly count: number | null;
}): ReactNode {
  const ready = useMaybeOpenEpicHandle() !== null;
  const closeDrawer = useTaskPanelDrawerClose();
  const addBot = useAddBotAction(props.epicId);
  return (
    <PanelListHeading
      label="Bots"
      count={props.count}
      add={
        <>
          <BotsListFilter epicId={props.epicId} tabId={props.tabId} />
          {addBot === null ? null : (
            <PanelIconButton
              label="Add a bot"
              disabled={!ready}
              onClick={() => {
                addBot(props.epicId);
                closeDrawer?.();
              }}
            >
              <Plus />
            </PanelIconButton>
          )}
        </>
      }
    />
  );
}

function canFocusBotRow(
  key: string,
  input: {
    readonly sections: ReadonlyArray<RowSection>;
    readonly reportAvailable: boolean;
    readonly isSetAside: (chat: TaskChatRow) => boolean;
  },
): boolean {
  if (
    key === "heading:archived" ||
    key.startsWith("archived-threads:") ||
    key.startsWith("empty:")
  )
    return false;
  // An archived bot's row always has its menu.
  if (key.startsWith("archived:")) return true;
  const chat = input.sections
    .find((section) => section.focusChats.has(key))
    ?.focusChats.get(key);
  // All a set-aside row offers is Report.
  return chat === undefined || !input.isSetAside(chat) || input.reportAvailable;
}

function ArchivedBotHeading({
  fold,
  title,
  children,
}: {
  readonly fold: WorkerFold | undefined;
  readonly title: string;
  readonly children: ReactNode;
}): ReactNode {
  if (!use(ShowWorkersContext)) return children;
  return (
    <div className={fold ? "flex min-w-0 items-center gap-1" : "contents"}>
      {children}
      {fold ? (
        <>
          <WorkerArrow fold={fold} title={title} />
          <span className="ms-auto" />
          <HiddenWorkerMark
            fold={fold}
            failed={false}
            asking={false}
            working={false}
          />
        </>
      ) : null}
    </div>
  );
}

/**
 * An archived bot, with Unarchive in its menu. Its name wraps rather than
 * truncates: the name is how the person tells which bot to bring back.
 *
 * A press anywhere else on the row opens the bot as a live row does, still
 * archived: it can be read as it is, and a message sent to it unarchives it.
 * One set aside does not open.
 */
function ArchivedBotRow(props: {
  readonly fold?: WorkerFold | undefined;
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bot: ArchivedTaskBot;
  readonly threadCount?: ReactNode;
}): ReactNode {
  const canOpen = usePanelCanOpen("title");
  const { epicId, sessionHostId, bot } = props;
  const mobileTarget = use(MobileTileOpenTargetContext);
  const opens = usePanelRowPowers(bot.chat) !== "set-aside";
  const inFront = useChatInFrontOnCanvas([
    taskChatIdentity(bot.chat, sessionHostId),
  ]);
  const title = displayTitle(bot.chat.title, "bot");
  const entries = useArchivedBotMenuEntries(epicId, bot.chat, sessionHostId);
  const pressOpensMenu = useRowPressOpensMenu();
  const revealed = useTaskPanelDrawerClose() !== null;
  const drawn = useBotMenuTrigger(pressOpensMenu, revealed);
  const threads = bot.threads.length;
  return (
    <SidebarRowMenuHost
      containerRef={null}
      testId={`task-panel-bot-menu-host-${bot.chat.id}`}
      contextMenu={
        <ContextMenuContent>
          <SidebarContextMenuItems entries={entries} />
        </ContextMenuContent>
      }
      pressOpensMenu={pressOpensMenu}
      className={cn(
        "min-w-0 [-webkit-touch-callout:none]",
        pressOpensMenu && "rounded-lg",
      )}
    >
      <div
        data-testid="task-panel-archived-bot-row"
        data-chat-id={bot.chat.id}
        className={cn(
          "group/bot relative flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5",
          opens && "hover:bg-foreground/6",
          inFront && "bg-foreground/6",
        )}
      >
        <BotMascot
          chatId={bot.chat.id}
          appearance={bot.chat.appearance ?? null}
          taskId={epicId}
          size="sm"
        />
        <div
          className={cn(
            "flex min-w-0 flex-1 flex-col gap-px",
            // Always kept, so a name that wraps does not wrap anew on hover.
            drawn !== null && botControlsInset(true, revealed),
          )}
        >
          <ArchivedBotHeading fold={props.fold} title={title}>
            {opens ? (
              <button
                type="button"
                data-slot="task-panel-bot-open"
                className={cn(
                  "text-start text-ui-sm",
                  props.fold ? "min-w-0 truncate" : "wrap-anywhere",
                  "text-muted-foreground outline-none before:absolute before:inset-0 before:rounded-lg before:content-[''] focus-visible:before:ring-3 focus-visible:before:ring-ring/50",
                )}
                onClick={() => {
                  if (!canOpen(bot.chat, undefined)) return;
                  openBotTab(epicId, bot.chat, sessionHostId, mobileTarget);
                }}
              >
                {title}
              </button>
            ) : (
              <span
                className={cn(
                  "text-ui-sm",
                  props.fold ? "min-w-0 truncate" : "wrap-anywhere",
                  "text-muted-foreground",
                )}
              >
                {title}
              </span>
            )}
          </ArchivedBotHeading>
          {props.threadCount ?? (
            <span className="truncate text-ui-xs text-muted-foreground">
              {threads === 1 ? "1 thread" : `${String(threads)} threads`}
            </span>
          )}
        </div>
        <span className={drawn === null ? "contents" : BOT_CONTROL_PLACE_CLASS}>
          <SidebarRowMoreMenu
            nodeId={bot.chat.id}
            label={`Bot actions for ${title}`}
            entries={entries}
            drawn={drawn}
          />
        </span>
      </div>
    </SidebarRowMenuHost>
  );
}

/**
 * The room a bot row's text leaves for its "…" (or a set-aside row's Report):
 * in the phone's drawer, a finger-sized control. A row whose "…" shows only on
 * hover or focus keeps the room while its menu is open.
 */
function botControlsInset(shown: boolean, inDrawer: boolean): string {
  if (inDrawer) return "pe-12";
  if (shown) return "pe-7";
  return "group-focus-within/bot:pe-7 group-hover/bot:pe-7 group-has-[[data-row-menu-trigger][aria-expanded=true]]/bot:pe-7";
}

function TaskBotFlatRow(props: {
  readonly fold?: WorkerFold | undefined;
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bot: TaskBotSummary;
  /** The threads listed under the bot, as their rows stand for them. */
  readonly threads: ReadonlyArray<ChatIdentity>;
  /** The thread this row draws, with its place in the bot's tree; `null` on the bot's own row. */
  readonly row: ThreadDisplayRow<TaskThreadSummary> | null;
  readonly first: boolean;
  readonly last: boolean;
  readonly hasArchived: boolean;
}): ReactNode {
  const { bot, row } = props;
  const front = use(FrontBotContext) === bot.chat.id;
  // The row's own chat's unread reply, a bot's or a thread's alike: read under
  // the chat's host, as its Failed is; a chat with none is not unread.
  const rowChat = row?.thread.chat ?? bot.chat;
  const unread =
    useUnreadReply(
      { epicId: props.epicId, chatId: rowChat.id },
      rowChat.hostId,
    ) && rowChat.hostId !== null;
  const threadInFront = useChatInFrontOnCanvas(props.threads);
  // Of a bot and its threads, only the row the person selected is lit: the
  // one in the active pane, else the threads in front over their bot. The
  // bot counts only while its row would be lit, in front of the bots pane.
  const selected = useChatInActivePane(
    front
      ? [taskChatIdentity(bot.chat, props.sessionHostId), ...props.threads]
      : props.threads,
  );
  const revealed = useTaskPanelDrawerClose() !== null;
  const botLit: boolean =
    front && (selected === null ? !threadInFront : selected === bot.chat.id);
  if (row === null) {
    return (
      <div className={cn(props.last && !props.hasArchived && "mb-px")}>
        <TaskBotRow
          fold={props.fold}
          epicId={props.epicId}
          tabId={props.tabId}
          sessionHostId={props.sessionHostId}
          bot={bot}
          unread={unread}
          filled={botLit}
          revealed={revealed}
        />
      </div>
    );
  }
  return (
    <div className={cn(props.last && !props.hasArchived && "mb-px")}>
      <ThreadRowPlace
        line={row}
        className={cn(
          "ms-5.5 me-1.5 flex flex-col",
          !props.first && "pt-px",
          props.last && "pb-1",
        )}
      >
        <TaskThreadRow
          fold={props.fold}
          epicId={props.epicId}
          tabId={props.tabId}
          sessionHostId={props.sessionHostId}
          bot={bot.chat}
          thread={row.thread}
          unread={unread}
          elbow={threadElbowClass(row.startsAtParent)}
          outranked={selected !== null && selected !== row.thread.chat.id}
        />
      </ThreadRowPlace>
    </div>
  );
}

/**
 * A thread row's box under its bot: indented one level per thread above it,
 * with the lines of its ancestors that run on past it (`ThreadLine.rails`).
 * `className` places the box among the bot's thread rows; a row after the
 * first carries a `pt-px`, under which the rails start.
 */
function ThreadRowPlace(props: {
  readonly line: ThreadLine;
  readonly className: string;
  readonly children: ReactNode;
}): ReactNode {
  const { line } = props;
  return (
    <div
      className={cn(
        props.className,
        line.depth > 1 && "ps-(--thread-indent)",
        line.rails.length > 0 && "relative",
      )}
      style={
        line.depth > 1
          ? ({
              "--thread-indent": threadLevelsIndent(line.depth - 1),
            } as CSSProperties)
          : undefined
      }
    >
      {line.rails.map((level) => (
        <span
          key={level}
          aria-hidden
          className={THREAD_RAIL_CLASS}
          style={
            {
              "--thread-rail": threadLevelsIndent(level - 1),
            } as CSSProperties
          }
        />
      ))}
      {props.children}
    </div>
  );
}

/**
 * How far in `levels` levels of a bot's thread tree draw, on the inline-start
 * side as the row's elbow is.
 */
function threadLevelsIndent(levels: number): string {
  return `calc(var(--spacing) * ${String(THREAD_LEVEL_SPACING * levels)})`;
}

/**
 * The bot's own row: its mascot, name and state, with its "…" at the end, and
 * the same menu on a right-click or a long press (`BotRowMenuContent`), as a
 * thread row has its own. A touch device draws no "…" (`useRowPressOpensMenu`).
 * The name is the row's one open control, and its overlay covers the whole row,
 * so a press anywhere that is not another control opens the bot. Every other
 * control comes after the name and is positioned, so it paints above that
 * overlay and keeps its own press.
 *
 * The row drags to a message box to mention the bot, and onto the canvas to
 * open it there as an artifact row does. The "…" keeps its press from
 * starting it.
 *
 * While the task's chats are updated, a bot that carries a reason says so in
 * its state line, working or not. One set aside does not open and has no
 * menu: its name is no control, and Report stands where the "…" would be.
 */
function TaskBotRow(props: {
  readonly fold?: WorkerFold | undefined;
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bot: TaskBotSummary;
  /** The bot sent the person a message they have not read: its name is bold. */
  readonly unread: boolean;
  /** Whether the row is the selected one, lit as a selected thread row is. */
  readonly filled: boolean;
  readonly revealed: boolean;
}): ReactNode {
  const canOpen = usePanelCanOpen("title");
  const workers = use(ShowWorkersContext);
  const preview = use(AttentionPreviewContext);
  const nameTone = botNameToneClass(props.unread);
  const { epicId, bot, revealed } = props;
  const startsThreads = useBotStartsThreads(
    epicId,
    bot.chat.hostId,
    props.sessionHostId,
  );
  const title = displayTitle(bot.chat.title, "bot");
  const name = (
    <>
      {title}
      {props.unread ? <UnreadWord /> : null}
    </>
  );
  const holdAnchor = use(OverlayAnchorHoldContext);
  const openSkills = use(OpenBotSkillsContext);
  const mobileTarget = use(MobileTileOpenTargetContext);
  const powers = usePanelRowPowers(bot.chat);
  const setAside = powers === "set-aside";
  // Opened by a press, and moved by a drag in the list.
  const movable = !setAside && !bot.chat.pendingMove;
  const pressOpensMenu = useRowPressOpensMenu();
  const menuRow = useRef<HTMLDivElement | null>(null);
  const bindMenuRow = useCallback((element: HTMLDivElement | null) => {
    menuRow.current = element;
  }, []);
  const mayManage = useMayManageBot(bot.chat, setAside);
  useMissingBotPicture(epicId, bot.chat, mayManage);
  const privacy = useTaskBotRowPrivacy(epicId, bot.chat, mayManage);
  const menuTarget: BotRowMenuTarget = {
    epicId,
    sessionHostId: props.sessionHostId,
    bot: bot.chat,
    // A thread is started only under a chat a person may write to, as its
    // message box says: not while it is being updated, could not be checked,
    // or is not answered for yet. Its computer refuses one anyway.
    offersThread:
      startsThreads && powers === "full" && bot.ordinaryTeamChat !== true,
    opener: () =>
      menuRow.current?.querySelector<HTMLElement>("[data-row-menu-trigger]") ??
      null,
    holdAnchor,
    openSkills: () =>
      openSkills({
        taskId: epicId,
        chatId: bot.chat.id,
        hostId: bot.chat.hostId,
      }),
    privacy: privacy.control,
  };
  const {
    setNodeRef: dragRef,
    onPointerDown,
    onTouchStart,
    onTouchMove,
    isDragging,
    cursorClass,
  } = useTaskPanelChatDrag({
    epicId,
    viewTabId: props.tabId,
    sessionHostId: props.sessionHostId,
    chat: bot.chat,
    rowKind: "bot",
    // As its title button: a set-aside bot shows none, and `openBotTab`
    // opens nothing for a bot the host is still moving.
    opens: movable,
  });
  useBotOrderCancelClaim(isDragging, movable);
  const dimmed = useBotRowDimmed(isDragging);
  const arrow = props.fold ? (
    <WorkerArrow fold={props.fold} title={title} />
  ) : null;
  return (
    <>
      <SidebarRowMenuHost
        containerRef={bindMenuRow}
        testId={`task-panel-bot-menu-host-${bot.chat.id}`}
        contextMenu={
          setAside ? null : (
            <BotRowMenuContent
              target={menuTarget}
              render={(entries) => (
                <ContextMenuContent>
                  <SidebarContextMenuItems entries={entries} />
                </ContextMenuContent>
              )}
            />
          )
        }
        pressOpensMenu={pressOpensMenu}
        className={cn(
          "min-w-0 [-webkit-touch-callout:none]",
          pressOpensMenu && "rounded-lg",
        )}
      >
        <div
          ref={dragRef}
          onPointerDown={onPointerDown}
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          data-testid="task-panel-bot-row"
          data-chat-id={bot.chat.id}
          data-chat-powers={powers}
          data-sidebar-node-id={bot.chat.id}
          className={cn(
            "group/bot relative flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-foreground/6",
            SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
            props.filled && "bg-foreground/6",
            cursorClass,
            dimmed && "opacity-60",
          )}
        >
          <BotMascot
            chatId={bot.chat.id}
            appearance={bot.chat.appearance ?? null}
            taskId={epicId}
            size="sm"
          />
          <div
            className={cn(
              "flex min-w-0 flex-1 flex-col gap-px",
              // Report, all a set-aside row offers, is always shown.
              (setAside || !pressOpensMenu) &&
                botControlsInset(setAside, revealed),
            )}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {powers === "set-aside" ? (
                <>
                  <span
                    className={cn(
                      "min-w-0 truncate text-ui-sm text-foreground",
                      nameTone,
                    )}
                  >
                    {name}
                  </span>
                  {arrow}
                </>
              ) : (
                <>
                  <ChatRowTooltip
                    powers={powers}
                    hostId={bot.chat.hostId}
                    chatKind="bot"
                    inDrawer={revealed}
                    needsYou={bot.state.needsYou}
                  >
                    <button
                      type="button"
                      // Its own slot, not the tooltip's: the phone's touch CSS
                      // positions every `tooltip-trigger` button, which would
                      // shrink the row-wide `::before` to the name.
                      data-slot="task-panel-bot-open"
                      className={cn(
                        "min-w-0 truncate text-start text-ui-sm text-foreground outline-none before:absolute before:inset-0 before:rounded-lg before:content-[''] focus-visible:before:ring-3 focus-visible:before:ring-ring/50",
                        nameTone,
                        cursorClass,
                      )}
                      onClick={() => {
                        if (
                          !canOpen(bot.chat, bot.opening ? epicId : undefined)
                        )
                          return;
                        if (!preview(bot.chat.id))
                          openBotTab(
                            epicId,
                            bot.chat,
                            props.sessionHostId,
                            mobileTarget,
                          );
                      }}
                    >
                      {name}
                    </button>
                  </ChatRowTooltip>
                  {arrow}
                  <NotificationWatch
                    surface={workers ? "described-indicator" : "indicator"}
                    epicId={epicId}
                    chatId={bot.chat.id}
                    hostId={bot.chat.hostId}
                  />
                </>
              )}
              <PrivateChatMark chatId={bot.chat.id} rowKind="bot" />
            </div>
            <TaskBotRowLine
              fold={props.fold}
              unread={props.unread}
              epicId={epicId}
              bot={bot}
              powers={powers}
            />
          </div>
          <BotRowControl
            target={menuTarget}
            title={title}
            setAside={setAside}
            pressOpensMenu={pressOpensMenu}
            revealed={revealed}
          />
        </div>
      </SidebarRowMenuHost>
      {privacy.confirm}
    </>
  );
}

function useBotRowDimmed(isDragging: boolean): boolean {
  const lift = use(BotLiftContext);
  return lift === null ? isDragging : lift === "dim";
}

function botNameToneClass(unread: boolean): string {
  return unread
    ? UNREAD_NAME_CLASS
    : cn(
        READ_NAME_TONE_CLASS,
        "group-hover/bot:text-foreground group-focus-within/bot:text-foreground",
      );
}

/**
 * What stands at a bot row's end: its "…", or Report on a row set aside. Shown
 * by opacity, never by display: a dialog its menu opens gives focus back to the
 * "…" on close, which a hidden "…" cannot take. On touch the "…" is not drawn
 * and takes no room.
 */
function BotRowControl(props: {
  readonly target: BotRowMenuTarget;
  readonly title: string;
  readonly setAside: boolean;
  readonly pressOpensMenu: boolean;
  readonly revealed: boolean;
}): ReactNode {
  const { target, title, setAside } = props;
  const drawn = useBotMenuTrigger(props.pressOpensMenu, props.revealed);
  return (
    <span
      className={
        setAside || drawn !== null ? BOT_CONTROL_PLACE_CLASS : "contents"
      }
      data-panel-action={setAside ? "report" : undefined}
      onPointerDown={stopRowDrag}
      onTouchStart={stopRowDrag}
    >
      {setAside ? (
        <ReportIssueAction
          context={setAsideReportContext("bot")}
          presentation="icon"
          variant="muted"
          className={undefined}
        />
      ) : (
        <BotRowMenuContent
          target={target}
          render={(entries) => (
            <SidebarRowMoreMenu
              nodeId={target.bot.id}
              label={`Bot actions for ${title}`}
              entries={entries}
              drawn={drawn}
            />
          )}
        />
      )}
    </span>
  );
}

/** Where a bot row's control stands, over the name's row-wide press area. */
const BOT_CONTROL_PLACE_CLASS =
  "absolute end-1.5 top-1/2 flex -translate-y-1/2 items-center";

/** How a bot row's "…" is drawn; `null` where a long press opens its menu. */
function useBotMenuTrigger(
  pressOpensMenu: boolean,
  revealed: boolean,
): ComponentProps<typeof SidebarRowMoreMenu>["drawn"] {
  // The row is two lines tall, so in the phone layout its "…" is a
  // finger-sized control of its own, as the panel's other icon controls are.
  const phone = useIsMobileViewport();
  const lifted = use(BotLiftContext) === "lift";
  if (pressOpensMenu) return null;
  return {
    size: phone ? "icon-sm-touch" : rowControlSize(revealed),
    className: lifted
      ? "opacity-0"
      : cn(
          "transition-opacity",
          revealed
            ? "opacity-100"
            : "opacity-0 group-focus-within/bot:opacity-100 group-hover/bot:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100",
        ),
  };
}

function useMayManageBot(bot: TaskChatRow, setAside: boolean): boolean {
  const canEditTask = isEditableRole(useEpicPermissionRole());
  return bot.ownedByViewer && canEditTask && !setAside;
}

/**
 * A bot row's Make private or Share with task, for its owner on a task they
 * can edit, and its confirm, which keeps the row in the list until focus is
 * back on the row's "…".
 */
function useTaskBotRowPrivacy(
  epicId: string,
  bot: TaskChatRow,
  mayManage: boolean,
): BotPrivacy {
  const holdAnchor = use(OverlayAnchorHoldContext);
  const hold = useRef<(() => void) | null>(null);
  const privacy = useBotPrivacy({
    epicId,
    sharing: use(SidebarChatSharingContext),
    botId: bot.id,
    botTitle: bot.title,
    mayManage,
    onConfirmPresent: () => {
      if (hold.current === null) hold.current = holdAnchor?.() ?? null;
    },
    onConfirmFocusReturned: () => {
      hold.current?.();
      hold.current = null;
    },
  });
  useOverlayAnchorHold(privacy.confirmOpen);
  return privacy;
}

/** How many archived threads a live bot has, over their rows. */
function ArchivedThreadsRow(props: {
  readonly count: number;
  readonly joined?: boolean;
}): ReactNode {
  return (
    <div
      data-testid="task-panel-archived-threads-row"
      className={cn(
        "flex min-h-6 min-w-0 items-center ps-5",
        !props.joined && "ms-5.5",
      )}
    >
      <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
        {props.count === 1
          ? "1 archived thread"
          : `${String(props.count)} archived threads`}
      </span>
    </div>
  );
}

function threadToneClass(unread: boolean): string {
  return unread
    ? cn(UNREAD_NAME_CLASS, "text-foreground")
    : "text-foreground/75";
}

/** Keep the native open and drag target behind the title, separate from its disclosure. */
function ThreadPress({
  children,
  className,
  ...press
}: ComponentProps<"button">) {
  return (
    <div className={cn(className, "relative")}>
      <button
        {...press}
        className={cn(
          "absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring",
          SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
        )}
      />
      {children}
    </div>
  );
}

// A native button takes its name from its children. Only the separate
// press target needs to reference marks outside the button.
function useThreadButtonText(
  workers: boolean,
  title: string,
  unread: boolean,
  reason: string | null,
) {
  const stateId = useId();
  if (!workers) return { includeUnread: unread };
  const providerId = stateId + "-provider";
  const reasonId = stateId + "-reason";
  const details = stateId + "-details";
  return {
    stateId,
    providerId,
    reasonId,
    details,
    includeUnread: false,
    attributes: {
      "aria-label": unread ? `${title}, unread` : title,
      "aria-describedby": reason
        ? `${providerId} ${reasonId} ${details} ${stateId}`
        : `${providerId} ${details} ${stateId}`,
    },
  };
}

function TaskThreadRow(props: {
  readonly fold?: WorkerFold | undefined;
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bot: TaskChatRow;
  readonly thread: TaskThreadSummary;
  readonly unread: boolean;
  /** Its elbow and place under its parent ({@link threadElbowClass}). */
  readonly elbow: string;
  /** Whether another row of its bot is the selected one, so it is not lit. */
  readonly outranked: boolean;
}): ReactNode {
  const canOpen = usePanelCanOpen("title");
  const workers = use(ShowWorkersContext);
  const Press = workers ? ThreadPress : "button";
  const mobileTarget = use(MobileTileOpenTargetContext);
  const { thread } = props;
  const preview = use(AttentionPreviewContext);
  const title = useThreadDisplayTitle(thread.chat);
  const inFront = useChatInFrontOnCanvas([
    taskChatIdentity(thread.chat, props.sessionHostId),
  ]);
  const powers = usePanelRowPowers(thread.chat);
  const move = useChatRowMove(props.epicId, thread.chat.id);
  const reason = threadReason(powers, move !== null);
  const text = useThreadButtonText(workers, title, props.unread, reason);
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const pressOpensMenu = useRowPressOpensMenu();
  const swapsWithMenu = !pressOpensMenu && !inDrawer;
  const menuRoom = rowMenuRoom(pressOpensMenu, inDrawer);
  const externalMark = (
    <ThreadProviderMark chat={thread.chat} descriptionId={text.providerId} />
  );
  const marks = (
    <ThreadRowStateMarks
      fold={props.fold}
      stateId={text.stateId}
      thread={thread}
      swapsWithMenu={swapsWithMenu}
      movingLabel={move?.activity.word ?? null}
      powers={powers}
    />
  );
  const {
    setNodeRef: dragRef,
    onPointerDown,
    onTouchStart,
    onTouchMove,
    isDragging,
    cursorClass,
  } = useTaskPanelChatDrag({
    epicId: props.epicId,
    viewTabId: props.tabId,
    sessionHostId: props.sessionHostId,
    chat: thread.chat,
    rowKind: "thread",
    opens: powers !== "set-aside",
  });
  // Set aside: it does not open, and Report is all it offers. It still drags
  // onto a message box, as the @-menu still offers it, and nowhere else.
  if (powers === "set-aside") {
    return (
      <div
        ref={dragRef}
        onPointerDown={onPointerDown}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        data-testid="task-panel-thread-row"
        data-chat-powers={powers}
        className={cn(
          props.elbow,
          THREAD_ROW_BODY_CLASS,
          threadToneClass(props.unread),
          cursorClass,
          isDragging && "opacity-60",
        )}
      >
        <ThreadMark className="size-3.5" />
        <Lock className="size-3 shrink-0" aria-hidden />
        {externalMark}
        <ThreadRowTitle
          fold={props.fold}
          title={title}
          line={reason}
          shown={inDrawer}
        />
        {props.unread ? <UnreadWord /> : null}
        {marks}
        <span
          className="contents"
          data-panel-action="report"
          onPointerDown={stopRowDrag}
          onTouchStart={stopRowDrag}
        >
          <ReportIssueAction
            context={setAsideReportContext("thread")}
            presentation="icon"
            variant="muted"
            className={undefined}
          />
        </span>
      </div>
    );
  }
  return (
    <ManagedThreadRow
      epicId={props.epicId}
      tabId={props.tabId}
      chatId={thread.chat.id}
      chatTitle={thread.chat.title}
      displayTitle={title}
      className={props.elbow}
    >
      <ChatRowTooltip
        powers={powers}
        hostId={thread.chat.hostId}
        chatKind="thread"
        inDrawer={inDrawer}
        needsYou={move === null ? thread.needsYou : null}
      >
        <Press
          {...text.attributes}
          ref={dragRef}
          onPointerDown={onPointerDown}
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          type="button"
          data-slot="task-panel-thread-open"
          data-testid="task-panel-thread-row"
          data-chat-powers={powers}
          data-sidebar-node-id={thread.chat.id}
          className={cn(
            THREAD_ROW_BODY_CLASS,
            menuRoom,
            "hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50",
            !workers && SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
            threadToneClass(props.unread),
            inFront && !props.outranked && "bg-foreground/6",
            cursorClass,
            isDragging && "opacity-60",
          )}
          onClick={() => {
            if (!canOpen(thread.chat, undefined)) return;
            if (!preview(thread.chat.id))
              openThread(props.epicId, thread.chat.id, mobileTarget);
          }}
        >
          <ThreadMark className="size-3.5" />
          {powers === "full" ? null : (
            <Lock className="size-3 shrink-0" aria-hidden />
          )}
          {externalMark}
          <ThreadRowTitle
            fold={props.fold}
            title={title}
            line={reason}
            reasonId={text.reasonId}
            shown={inDrawer}
          />
          <ThreadDescription id={text.details}>
            <PrivateChatMark chatId={thread.chat.id} rowKind="thread" />
            {text.includeUnread ? <UnreadWord /> : null}
            <NotificationWatch
              surface={workers ? "described-indicator" : "indicator"}
              epicId={props.epicId}
              chatId={thread.chat.id}
              hostId={thread.chat.hostId}
            />
          </ThreadDescription>
          {marks}
        </Press>
      </ChatRowTooltip>
    </ManagedThreadRow>
  );
}

function threadReason(powers: ChatPowers, moving: boolean): string | null {
  return moving || powers === "full" ? null : CHAT_POWERS_ROW_LINE[powers];
}

function ThreadDescription({
  id,
  children,
}: {
  readonly id: string | undefined;
  readonly children: ReactNode;
}): ReactNode {
  return id ? (
    <span className="contents" id={id}>
      {children}
    </span>
  ) : (
    children
  );
}

function ThreadWorkingMark({ label }: { readonly label: string }): ReactNode {
  return (
    <TooltipWrapper
      label={label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span data-testid="thread-working-glyph" className="flex shrink-0">
        <WorkingDots />
        <span className="sr-only">{label}</span>
      </span>
    </TooltipWrapper>
  );
}

/** A closed branch adds only the state the thread isn't already showing. */
function ThreadRowStateMarks(props: {
  readonly stateId: string | undefined;
  readonly fold: WorkerFold | undefined;
  readonly movingLabel: string | null;
  readonly powers: ChatPowers;
  readonly thread: TaskThreadSummary;
  readonly swapsWithMenu: boolean;
}): ReactNode {
  const { thread } = props;
  const full = props.powers === "full" && props.movingLabel === null;
  return (
    <>
      {props.fold ? (
        <HiddenWorkerMark
          fold={props.fold}
          failed={full ? thread.failed : false}
          asking={full ? thread.needsYou !== null : false}
          working={
            props.movingLabel !== null || (full && thread.activity !== "idle")
          }
        />
      ) : null}
      <ThreadDescription id={props.stateId}>
        <ThreadActivityMarks
          thread={thread}
          movingLabel={props.movingLabel}
          powers={props.powers}
          swapsWithMenu={props.swapsWithMenu}
        />
      </ThreadDescription>
    </>
  );
}

function ThreadActivityMarks(props: {
  readonly movingLabel: string | null;
  readonly powers: ChatPowers;
  readonly thread: TaskThreadSummary;
  readonly swapsWithMenu: boolean;
}): ReactNode {
  const { thread } = props;
  if (props.movingLabel !== null)
    return <ThreadWorkingMark label={props.movingLabel} />;
  if (props.powers === "set-aside") return null;
  if (props.powers !== "full")
    return (
      <ThreadRowIdleTime
        updatedAt={thread.chat.updatedAt}
        swapsWithMenu={props.swapsWithMenu}
      />
    );
  return (
    <>
      {thread.activity === "working" ? (
        <ThreadWorkingMark label="Working" />
      ) : null}
      {thread.activity === "waiting" ? (
        <LabelledStatusDot
          status="background"
          label="Waiting"
          testId="thread-waiting-glyph"
        />
      ) : null}
      {thread.needsYou === null ? null : (
        <PanelNeedsYouDot reason={thread.needsYou} />
      )}
      {thread.failed ? (
        <TooltipWrapper
          label="Failed"
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <span data-testid="thread-failed-glyph" className="flex shrink-0">
            <FailedIcon />
            <span className="sr-only">Failed</span>
          </span>
        </TooltipWrapper>
      ) : null}
      {thread.activity === "idle" ? (
        <ThreadRowIdleTime
          updatedAt={props.thread.chat.updatedAt}
          swapsWithMenu={props.swapsWithMenu}
        />
      ) : null}
    </>
  );
}

/**
 * A thread the task's cloud list gives, under its bot. One that opens read-only
 * carries the lock and opens the published copy beside the task. Why it is
 * read-only is read out, and shown in the phone's drawer.
 */
function TeammateBotThreadRow(props: {
  readonly epicId: string;
  readonly chat: CloudChatSummaryV13;
  /** Its elbow and place under its parent ({@link threadElbowClass}). */
  readonly elbow: string;
  readonly open: (
    chat: CloudChatSummaryV13,
    name: string,
    pane: CloudChatPane,
  ) => void;
}): ReactNode {
  const { chat } = props;
  const title = displayTitle(chat.title ?? "", "thread");
  const { line, locked } = useTeammateChatLine(props.epicId, chat);
  const move = useChatRowMove(props.epicId, chat.identity.chatId);
  const inFront = useChatInFrontOnCanvas([
    {
      id: chat.identity.chatId,
      hostId: chat.ownerHostId,
      userId: chat.identity.ownerUserId,
    },
  ]);
  const inDrawer = useTaskPanelDrawerClose() !== null;
  return (
    <button
      type="button"
      data-testid="task-panel-teammate-thread-row"
      data-chat-id={chat.identity.chatId}
      className={cn(
        props.elbow,
        THREAD_ROW_BODY_CLASS,
        "w-full text-foreground/75 hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50",
        inFront && "bg-foreground/6",
      )}
      onClick={() => {
        props.open(chat, title, "side");
      }}
    >
      <ThreadMark className="size-3.5" />
      {locked ? <Lock className="size-3 shrink-0" aria-hidden /> : null}
      <ThreadRowTitle
        title={title}
        line={move ? null : line}
        shown={inDrawer}
      />
      {move ? (
        <ThreadWorkingMark label={move.activity.word} />
      ) : (
        <ThreadRowIdleTime
          updatedAt={cloudChatLastActiveAt(chat)}
          swapsWithMenu={false}
        />
      )}
    </button>
  );
}

/**
 * An archived thread, listed under its bot while the panel shows what was
 * archived, drawn as an archived bot is: muted. It opens as a live thread's
 * row does, still archived until a message is sent to it. Its menu is a
 * thread's own (Unarchive and Delete among it).
 */
function ArchivedThreadRow(props: {
  readonly fold?: WorkerFold | undefined;
  readonly windowedWorkers?: boolean;
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly thread: TaskChatRow;
  readonly first: boolean;
}): ReactNode {
  const canOpen = usePanelCanOpen("title");
  const { thread } = props;
  const title = useThreadDisplayTitle(thread);
  const watchId = useId();
  const workers = use(ShowWorkersContext);
  const Press = workers ? ThreadPress : "button";
  const mobileTarget = use(MobileTileOpenTargetContext);
  const inFront = useChatInFrontOnCanvas([
    taskChatIdentity(thread, props.sessionHostId),
  ]);
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const pressOpensMenu = useRowPressOpensMenu();
  const swapsWithMenu = !pressOpensMenu && !inDrawer;
  const menuRoom = rowMenuRoom(pressOpensMenu, inDrawer);
  const powers = usePanelRowPowers(thread);
  // Set aside: Report is all it offers, archived or not, as a live row.
  if (powers === "set-aside") {
    return (
      <div
        data-testid="task-panel-archived-thread-row"
        data-chat-id={thread.id}
        data-chat-powers={powers}
        className={cn(
          threadElbowClass(props.first),
          THREAD_ROW_BODY_CLASS,
          "text-muted-foreground",
        )}
      >
        <ThreadMark className="size-3.5" />
        <Lock className="size-3 shrink-0" aria-hidden />
        <ThreadRowTitle
          fold={props.fold}
          title={title}
          line={CHAT_POWERS_ROW_LINE[powers]}
          shown={inDrawer}
        />
        {props.fold ? (
          <HiddenWorkerMark
            fold={props.fold}
            failed={false}
            asking={false}
            working={false}
          />
        ) : null}
        <span className="contents" data-panel-action="report">
          <ReportIssueAction
            context={setAsideReportContext("thread")}
            presentation="icon"
            variant="muted"
            className={undefined}
          />
        </span>
      </div>
    );
  }
  return (
    <ManagedThreadRow
      epicId={props.epicId}
      tabId={props.tabId}
      chatId={thread.id}
      chatTitle={thread.title}
      displayTitle={title}
      className={threadElbowClass(props.first)}
    >
      <Press
        {...(workers && { "aria-label": title, "aria-describedby": watchId })}
        type="button"
        data-testid="task-panel-archived-thread-row"
        data-chat-id={thread.id}
        className={cn(
          THREAD_ROW_BODY_CLASS,
          menuRoom,
          "text-muted-foreground hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50",
          inFront && "bg-foreground/6",
        )}
        onClick={() => {
          if (!canOpen(thread, undefined)) return;
          openThread(props.epicId, thread.id, mobileTarget);
        }}
      >
        <ThreadMark className="size-3.5" />
        {props.fold ? (
          <ThreadRowTitle
            fold={props.fold}
            title={title}
            line={null}
            shown={false}
          />
        ) : (
          <span
            className={cn(
              "min-w-0 flex-1 wrap-anywhere",
              props.windowedWorkers && "flex items-center gap-1",
            )}
          >
            {title}
            {props.windowedWorkers ? (
              <SidebarArchiveWorkerFold parent={thread} title={title} />
            ) : null}
          </span>
        )}
        <ThreadDescription id={workers ? watchId : undefined}>
          <NotificationWatch
            surface={workers ? "described-indicator" : "indicator"}
            epicId={props.epicId}
            chatId={thread.id}
            hostId={thread.hostId}
          />
        </ThreadDescription>
        {props.fold ? (
          <HiddenWorkerMark
            fold={props.fold}
            failed={false}
            asking={false}
            working={false}
          />
        ) : null}
        <ThreadRowIdleTime
          updatedAt={thread.updatedAt}
          swapsWithMenu={swapsWithMenu}
        />
      </Press>
    </ManagedThreadRow>
  );
}

/**
 * A thread row's title, and why it is read-only or set aside. The reason is
 * read out everywhere and shown under the title where there is no hover, in
 * the phone's drawer.
 */
function ThreadRowTitle(props: {
  readonly fold?: WorkerFold | undefined;
  readonly title: string;
  readonly line: string | null;
  readonly reasonId?: string | undefined;
  readonly shown: boolean;
}): ReactNode {
  const { line } = props;
  if (props.fold)
    return (
      <span className="flex min-w-0 flex-1 items-center gap-1">
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{props.title}</span>
          {line ? (
            <span
              id={props.reasonId}
              className={
                props.shown
                  ? "truncate font-normal text-muted-foreground"
                  : "sr-only"
              }
            >
              {line}
            </span>
          ) : null}
        </span>
        <WorkerArrow fold={props.fold} title={props.title} />
      </span>
    );
  if (line === null) {
    return <span className="min-w-0 flex-1 truncate">{props.title}</span>;
  }
  if (!props.shown) {
    return (
      <>
        <span className="min-w-0 flex-1 truncate">{props.title}</span>
        <span id={props.reasonId} className="sr-only">
          {line}
        </span>
      </>
    );
  }
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate">{props.title}</span>
      <span
        id={props.reasonId}
        className="truncate font-normal text-muted-foreground"
      >
        {line}
      </span>
    </span>
  );
}

/**
 * A thread row's place under its parent, the bot or a thread, with the elbow
 * from the parent down to it. A later one runs on from the row above: it
 * reaches past the middle of that row (28px, or 44px on a touch-sized row)
 * onto the straight part of the line there, above the rounded corner where
 * that line turns, as the rails beside it do, so the line is painted
 * unbroken. On the row's outermost element, which is its list's child.
 */
const THREAD_ROW_ELBOW_CLASS =
  "relative ms-3 before:pointer-events-none before:absolute before:-start-3 before:-top-6 before:h-[calc(50%+1.5rem)] pointer-coarse:before:-top-8 pointer-coarse:before:h-[calc(50%+2rem)] before:w-2.25 before:rounded-es-md before:border-s-[1.5px] before:border-b-[1.5px] before:border-border";

/** The first elbow under a parent starts at the parent's row, on any pointer. */
const THREAD_FIRST_CLASS =
  "before:-top-0.75 before:h-[calc(50%+0.1875rem)] pointer-coarse:before:-top-0.75 pointer-coarse:before:h-[calc(50%+0.1875rem)]";

function threadElbowClass(startsAtParent: boolean): string {
  return cn(THREAD_ROW_ELBOW_CLASS, startsAtParent && THREAD_FIRST_CLASS);
}

/**
 * One level of a bot's thread tree, in `--spacing` units: from a row's elbow
 * to its thread mark, under which the elbows of its own threads stand.
 */
const THREAD_LEVEL_SPACING = 6.75;

/**
 * An ancestor's line carried past a row to that ancestor's later sibling: the
 * upright of an elbow at the ancestor's level, without the turn, from above the
 * rounded corner of the line it joins in the row above (as a later elbow
 * reaches, `THREAD_ROW_ELBOW_CLASS`) to this row's middle. On the row's
 * wrapper, below the `pt-px` every row after the first carries.
 */
const THREAD_RAIL_CLASS =
  "pointer-events-none absolute start-(--thread-rail) top-[calc(1px-1.5rem)] h-[calc(50%+1.5rem-0.5px)] pointer-coarse:top-[calc(1px-2rem)] pointer-coarse:h-[calc(50%+2rem-0.5px)] border-s-[1.5px] border-border";

const THREAD_ROW_BODY_CLASS =
  "flex min-h-7 min-w-0 flex-1 pointer-coarse:min-h-[44px] items-center gap-2 rounded-md px-2 py-0.5 text-start text-ui-xs outline-none";

/**
 * A thread row's trailing compact last-active time (`now`, `10m`, `4h`, `1d`,
 * `1w`, short date). On desktop, it yields its slot to the row's "…" while
 * hovered, focused, or holding an open menu so the title keeps its width.
 * Hidden from the button's accessible name, matching bot and task rows whose
 * open control is named by the title alone.
 */
function ThreadRowIdleTime(props: {
  readonly updatedAt: number;
  readonly swapsWithMenu: boolean;
}): ReactNode {
  if (!(props.updatedAt > 0)) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "flex-none font-normal",
        props.swapsWithMenu && YIELDS_TO_ROW_MENU_CLASS,
      )}
    >
      <ChatRowIdleTime updatedAt={props.updatedAt} />
    </span>
  );
}

const subscribeToNothing = () => () => undefined;

/** The bot record can arrive before the chat, and the chat before the
 * task's activity feed. Use the same turn as the message box in that gap. */
function useBotRowState(epicId: string, bot: TaskBotSummary): TaskBotState {
  const { chat, state } = bot;
  const opening = useFirstMessageHandoff(epicId, chat);
  const handle = useExistingChatSessionHandle(epicId, chat.id, chat.hostId);
  const matchesOpening = opening !== null;
  const awaitingDispatch = opening !== null && opening.status !== "sending";
  const inOpeningOrTurn = useSyncExternalStore(
    handle?.store.subscribe ?? subscribeToNothing,
    () => {
      if (handle === null) return matchesOpening;
      const session = handle.store.getState();
      return (
        chatActivityIndicator(session) === "turn" ||
        (matchesOpening && sessionDrawsOpening(session, awaitingDispatch))
      );
    },
  );
  if (
    state.activity !== "idle" ||
    state.needsYou !== null ||
    state.failed ||
    !chat.ownedByViewer ||
    !inOpeningOrTurn
  )
    return state;
  return { ...state, activity: "working" };
}

/**
 * A bot row's second line: why it is read-only or set aside while the task's
 * chats are updated, which a bot still working says too, else its marks:
 * what it is doing, then Needs you, a paused service and Failed where they
 * hold. Plain text, so a press anywhere on it opens the bot as the row does.
 */
function TaskBotRowLine(props: {
  readonly fold: WorkerFold | undefined;
  readonly unread: boolean;
  readonly bot: TaskBotSummary;
  readonly epicId: string;
  readonly powers: ChatPowers;
}): ReactNode {
  const { bot, powers } = props;
  const state = useBotRowState(props.epicId, bot);
  const move = useChatRowMove(props.epicId, bot.chat.id);
  const pausedService = usePausedService(props.epicId, bot.chat.id);
  const now = useSampledNow();

  const locked =
    move === null &&
    powers !== "full" &&
    !(powers === "unknown" && bot.opening === true) &&
    !omitsTeamMigrationLine(powers, bot.ordinaryTeamChat === true);
  const drawn = move?.state ?? state;
  const marks = locked ? (
    <ChatPowersLine powers={powers} />
  ) : (
    <BotStateMarks
      state={drawn}
      activity={
        move?.activity ?? botActivityParts(state, bot.chat, props.unread, now)
      }
      pausedService={pausedService}
      // The marks are laid out above the name's overlay, which covers the
      // row; they let every press and hover through to it, so a press on
      // the state opens the bot and the row's own tooltip says what it asks.
      className="pointer-events-none"
    />
  );
  if (!props.fold) return marks;
  return (
    <div className="pointer-events-none flex min-w-0 items-center justify-between gap-1">
      {marks}
      <HiddenWorkerMark
        fold={props.fold}
        failed={!locked && drawn.failed}
        asking={!locked && drawn.needsYou !== null}
        working={!locked && drawn.activity !== "idle"}
      />
    </div>
  );
}

function ChatRowTooltip(props: {
  readonly powers: ChatPowers;
  readonly hostId: string | null;
  readonly chatKind: "bot" | "thread";
  readonly inDrawer: boolean;
  readonly needsYou: TaskBotState["needsYou"];
  readonly children: ReactNode;
}): ReactNode {
  const { powers, hostId, chatKind, inDrawer, needsYou } = props;
  const workers = use(ShowWorkersContext);
  const describeThread = chatKind === "thread" && workers && powers === "full";
  // The task computer can make this row older only when it is the chat's host.
  let label: ReactNode = null;
  if (powers === "older" && !inDrawer && hostId !== null) {
    label = <OlderComputerNotice hostId={hostId} chatKind={chatKind} />;
  } else if (
    powers === "full" &&
    needsYou !== null &&
    (chatKind === "bot" || workers)
  ) {
    label = `Needs you: ${needsYouAsk(needsYou)}`;
  }
  return (
    <PanelRowTooltip label={label} describe={describeThread}>
      {props.children}
    </PanelRowTooltip>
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

function ThreadProviderMark({
  chat,
  descriptionId,
}: {
  chat: TaskChatRow;
  descriptionId: string | undefined;
}) {
  const external = useMaybeEpicStore(
    (state) =>
      chat.hostId !== null &&
      Object.hasOwn(state.chats.byId, chat.id) &&
      state.chats.byId[chat.id].hostId === chat.hostId &&
      state.chats.byId[chat.id].userId === chat.userId
        ? (state.chats.byId[chat.id].external ?? null)
        : null,
    null,
  );
  const listensIn = useListensIn(chat.id);
  if (useMaybeOpenEpicHandle() === null) return null;
  const service = external?.provider ?? listensIn;
  return service === null ? null : (
    <ExternalProviderMark
      provider={service}
      {...(descriptionId && { descriptionId })}
    />
  );
}
