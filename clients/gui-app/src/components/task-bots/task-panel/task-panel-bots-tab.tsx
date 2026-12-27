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
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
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
} from "@/hooks/organization/organization-bot-orders";
import { useTaskBotRowDragActive } from "@/components/epic-canvas/dnd/dnd-store";
import { BotOrderSyncNote } from "@/components/organization/organization-metadata";
import {
  CHAT_POWERS_ROW_LINE,
  omitsTeamMigrationLine,
  setAsideReportContext,
  type ChatPowers,
} from "@/lib/bots-in-tasks/chat-powers";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import {
  useChangeOnItsWay,
  useTakesLong,
} from "@/lib/chat-role-change/change-on-its-way";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole, useEpicShown } from "@/lib/epic-selectors";
import { useSampledNow } from "@/lib/relative-time";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { sessionDrawsOpening } from "@/components/epic-canvas/renderers/chat-tile-opening";
import { chatActivityIndicator } from "@/stores/chats/chat-run-activity";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useFirstMessageHandoff } from "@/stores/epics/use-new-task-handoff";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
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
import { useEpicStore } from "@/hooks/use-epic-store";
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
  useOpenTaskWorkersWithThreads,
} from "./use-task-bots";
import {
  taskChatIdentity,
  type ChatIdentity,
} from "@/components/task-bots/chat-authority";
import {
  BotListStatusContext,
  BotsAheadContext,
  useBotListPresentation,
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
import {
  RowPressMenuContext,
  useRowPressOpensMenu,
} from "./row-press-menu-context";
import { useBotChangeList } from "./bot-change-to";
import { BotRowMenuContent, type BotRowMenuTarget } from "./bot-row-menu";
import { useArchivedBotMenuEntries } from "./use-archived-bot-menu-entries";
import { useThreadDisplayTitle } from "./use-thread-display-title";
import { usePanelSetAside } from "./use-panel-set-aside";
import {
  BotOrderListContext,
  useBotOrderCancelClaim,
  useBotOrderDropTarget,
  type BotOrderTargetBlock,
} from "./task-bots-order-target";
import {
  BotOrderAnnouncer,
  BotOrderDropLine,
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

function BotsTabBody(props: TaskPanelBotsTabProps): ReactNode {
  const [query, setQuery] = useSearchText(props.epicId);
  useReportSearching(query.trim().length > 0);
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
  const searchClears = useTaskPanelStore(
    (state) => state.searchClearsByTabId[props.tabId] ?? 0,
  );
  const [seenClears, setSeenClears] = useState(searchClears);
  if (searchClears !== seenClears) {
    setSeenClears(searchClears);
    setQuery("");
  }
  const searching = query.trim().length > 0;
  const bots = use(BotsAheadContext) ?? props.bots;
  const drafts = useDraftTaskBots(props.epicId, props.tabId, bots);
  const total =
    bots.length + drafts.length + use(TeammateTaskBotsContext).length;
  const showArchived =
    useChatArchiveVisibility(props.epicId) !==
      CHAT_ARCHIVE_VISIBILITY.Unarchived &&
    use(AttentionContext).filter.length === 0;
  const archived = useArchivedTaskBots(showArchived && !searching);
  const { count, pending, failed } = useBotListPresentation({
    epicId: props.epicId,
    tabId: props.tabId,
    first: bots.at(0)?.chat.id,
    rowCount: total,
    hasContent: searching || archived.length > 0,
  });
  const rows = searching ? (
    <OpenChatRowsContext value={null}>
      <TaskBotsSearchList
        epicId={props.epicId}
        sessionHostId={props.sessionHostId}
        query={query}
        bots={props.bots}
      />
    </OpenChatRowsContext>
  ) : (
    <TaskBotsList
      {...props}
      bots={bots}
      drafts={drafts}
      archived={archived}
      showArchived={showArchived}
      revealActive={activePanel === "bots"}
    />
  );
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
      {pending ? <PanelLoadingRows /> : rows}
      {failed ? <PanelListFailure list="bots" /> : null}
    </>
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
  const teammateBots = use(TeammateTaskBotsContext);
  const threadsOfOwnBots = use(TeammateThreadsOfOwnBotsContext);
  const open = useOpenCloudTaskChat(epicId, use(MobileTileOpenTargetContext));
  const viewerId = useThreadReadStore((state) => state.viewerId);
  const threadFilter = useTaskThreadFilter(tabId);
  const taskShown = useEpicShown();
  const complete = use(BotListStatusContext) === "complete";
  // While one of the list's bots is dragged, the list stays as the drag found
  // it: an order that arrives meanwhile is drawn once the drag ends, and a
  // drop is saved against the order shown when it began.
  const dragging = useTaskBotRowDragActive(tabId, epicId);
  const orderEdit = useTaskBotOrderEdit(epicId);
  const liveEdit = filtered ? null : orderEdit;
  const { order, edit } = useHeldWhile(dragging, {
    order: useTaskBotOrder(epicId),
    edit: liveEdit,
  });
  const levels =
    useTaskPanelDrawerClose() === null
      ? DESKTOP_THREAD_LEVELS
      : DRAWER_THREAD_LEVELS;
  const workers = useOpenTaskWorkersWithThreads(epicId);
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
    chats,
    epicId,
    tabId,
    sessionHostId: props.sessionHostId,
    bots: visibleBots,
    viewerId,
    threadFilter,
    showArchived,
    levels,
  });
  const ofWorkers = useMemo(
    () =>
      threadsOfWorkersSection({
        epicId,
        tabId,
        sessionHostId: props.sessionHostId,
        workers,
        showArchived,
        isListed: (thread) => {
          const attention = chats.get(thread.chat.id);
          if (filtered) return matchesAttention(attention, filter);
          return (
            threadFilter === "all" ||
            inMyThreads(thread, viewerId) ||
            attention !== undefined
          );
        },
      }),
    [
      chats,
      epicId,
      filter,
      filtered,
      props.sessionHostId,
      showArchived,
      tabId,
      threadFilter,
      viewerId,
      workers,
    ],
  );
  const removed =
    showArchived && (complete || archived.length > 0)
      ? archivedBotSection({
          epicId,
          tabId,
          sessionHostId: props.sessionHostId,
          archived,
        })
      : NO_SECTION;
  const empty = complete && props.bots.length === 0 && !taskShown;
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
            : bot.threads.filter((thread) => thread.isOwnedByViewer);
        return {
          rank: {
            rankKey: teammateBotRankKey(bot.chat.identity.chatId),
            createdAt: bot.chat.createdAt,
          },
          name: displayTitle(bot.chat.title ?? "", "bot"),
          rows: [
            {
              key: `teammate:${bot.key}`,
              nodeId: null,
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
            }),
          ],
        };
      }),
    [epicId, levels, open, tabId, teammateBots, threadFilter],
  );
  // This mounted list: the reorder line is drawn in the list under the
  // pointer only, though one task's list can be drawn twice in a view tab.
  const listId = useId();
  // The person's own among them are new ones the records do not have yet.
  const ownBlocks = useMemo(
    () =>
      filtered || threadsOfOwnBots.size === 0
        ? live.blocks
        : live.blocks.map((block, index) => {
            const botId = props.bots[index].chat.id;
            const threads = threadsOfOwnBots
              .get(botId)
              ?.filter(
                (thread) => threadFilter === "all" || thread.isOwnedByViewer,
              );
            return threads === undefined || threads.length === 0
              ? block
              : {
                  ...block,
                  rows: [
                    ...block.rows,
                    ...teammateThreadPanelRows({
                      epicId,
                      botKey: botId,
                      threads,
                      levels,
                      open,
                    }),
                  ],
                };
          }),
    [
      epicId,
      filtered,
      levels,
      live,
      open,
      props.bots,
      threadFilter,
      threadsOfOwnBots,
    ],
  );
  const draftRows = useMemo(
    () =>
      drafts.map((bot): PanelVirtualRow => ({
        // Its bot's own key (`liveBotBlock`): the row is the same one.
        key: `bot:${bot.chatId}`,
        nodeId: bot.chatId,
        estimate: 48,
        content: <DraftBotRow epicId={epicId} bot={bot} />,
      })),
    [drafts, epicId],
  );
  const bots = useMemo(
    () =>
      botRowsInOrder({
        own: ownBlocks,
        drafts: filtered ? [] : draftRows,
        teammates: filtered ? [] : teammateBlocks,
        order,
        listId,
      }),
    [draftRows, filtered, listId, order, ownBlocks, teammateBlocks],
  );
  const hidden = useMemo(() => {
    if (!filtered) return [];
    const listed = new Set(
      [...bots.rows, ...ofWorkers.rows].map((row) => row.nodeId),
    );
    return Array.from(chats.values()).filter(
      (item) => matchesAttention(item, filter) && !listed.has(item.id),
    );
  }, [bots.rows, chats, filter, filtered, ofWorkers.rows]);
  const rows = useMemo(() => {
    if (!filtered)
      return [
        ...(empty ? [EMPTY_BOTS_ROW] : []),
        ...bots.rows,
        ...ofWorkers.rows,
        ...removed.rows,
      ];
    const matches = [
      ...bots.rows,
      ...ofWorkers.rows,
      ...hidden.map((item): PanelVirtualRow => ({
        key: `attention:${item.id}`,
        nodeId: item.id,
        estimate: 34,
        content: <HiddenChatLink item={item} />,
      })),
    ];
    return complete && matches.length === 0 ? [NO_FILTER_MATCH_ROW] : matches;
  }, [bots, empty, ofWorkers, removed, hidden, filtered, complete]);
  const rowKeys = useMemo(() => rows.map((row) => row.key), [rows]);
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
    rowKeys,
    edit,
    liveEdit,
  });
  const { announceCancelled } = target;
  const listValue = useMemo(
    () => ({ reorders: edit !== null, announceCancelled }),
    [announceCancelled, edit],
  );
  const canFocusRow = useCallback(
    (key: string) =>
      canFocusBotRow(key, {
        sections: [live, ofWorkers, removed],
        reportAvailable,
        isSetAside,
      }),
    [isSetAside, live, ofWorkers, removed, reportAvailable],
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
}): ReadonlyArray<PanelVirtualRow> {
  const rows = teammateThreadRows(input.threads);
  return rows.map((row, index) => {
    const line = drawnAt(row, input.levels);
    return {
      key: `teammate-thread:${input.botKey}:${row.thread.identity.chatId}`,
      nodeId: null,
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
  const chat = useEpicStore((state) =>
    Object.hasOwn(state.chats.byId, item.id) ? state.chats.byId[item.id] : null,
  );
  const parentId = chat?.threadOf ?? chat?.parentId;
  const parentTitle = useEpicStore((state) =>
    parentId && Object.hasOwn(state.chats.byId, parentId)
      ? state.chats.byId[parentId].title
      : null,
  );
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

/** The rows of the Archived group, or of the threads of workers. */
interface PlainSection extends RowSection {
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
  readonly rows: ReadonlyArray<PanelVirtualRow>;
}

/** The person's own live bots, each with its rows. */
interface LiveBotSection extends RowSection {
  readonly blocks: ReadonlyArray<BotRowBlock>;
}

/** One of them, with its part of what the section's {@link RowSection} reads. */
interface LiveBotBlock extends BotRowBlock, RowSection {}

const NO_SECTION: PlainSection = {
  rows: [],
  focusChats: new Map(),
};

/**
 * The live bots' rows, the person's own and their teammates', each bot with
 * what is listed under it, in the person's Bots order (`inBotOrder`): with no
 * order served, the person's own bots and then their teammates', as the list
 * was before orders. A bot still opening stays at the top, and a New bot tab's
 * row stands where its bot will join: after the person's own bots, or after
 * every bot of a served order.
 *
 * `placed` is the bots an order places, in list order, which a dragged bot
 * can be put before or after. Their rows can carry the reorder line.
 */
function botRowsInOrder(input: {
  readonly own: ReadonlyArray<BotRowBlock>;
  readonly drafts: ReadonlyArray<PanelVirtualRow>;
  readonly teammates: ReadonlyArray<BotRowBlock>;
  readonly order: ReadonlyArray<string> | null;
  readonly listId: string;
}): {
  readonly rows: ReadonlyArray<PanelVirtualRow>;
  readonly placed: ReadonlyArray<Omit<BotOrderTargetBlock, "movable">>;
} {
  const { own, drafts, teammates, order, listId } = input;
  const ranked = [...own, ...teammates].flatMap((block) =>
    block.rank === null ? [] : [{ ...block, rank: block.rank }],
  );
  const ordered = inBotOrder(ranked, (block) => block.rank, order).map(
    (block) => ({
      ...block,
      rows: sharedSection(rowsWithDropLines, block.rows, [listId], () =>
        withDropLines(block.rows, listId),
      ),
    }),
  );
  const opening = own.filter((block) => block.rank === null);
  const beforeDrafts =
    order === null ? ranked.length - teammates.length : ordered.length;
  return {
    rows: [
      ...[...opening, ...ordered.slice(0, beforeDrafts)].flatMap(
        (block) => block.rows,
      ),
      ...drafts,
      ...ordered.slice(beforeDrafts).flatMap((block) => block.rows),
    ],
    placed: ordered.map((block) => ({
      rankKey: block.rank.rankKey,
      name: block.name,
      rowKeys: block.rows.map((row) => row.key),
    })),
  };
}

/**
 * A bot's rows, each able to draw the reorder line on its edge. Every one
 * of them, so a row keeps the same elements when a thread joins or leaves
 * below it.
 */
function withDropLines(
  rows: ReadonlyArray<PanelVirtualRow>,
  listId: string,
): ReadonlyArray<PanelVirtualRow> {
  return rows.map((row) => ({
    ...row,
    content: (
      <>
        {row.content}
        <BotOrderDropLine listId={listId} rowKey={row.key} />
      </>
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
    <PanelEmpty text="No bots or threads match the filter." action={null} />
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
 * One bot's rows, and the same with their reorder lines. A chat that changed
 * leaves the other bots' summaries as they were, so their rows stay the same
 * elements and are neither built nor drawn again.
 */
const liveBlocks = new WeakMap<
  TaskBotSummary,
  { readonly inputs: readonly unknown[]; readonly section: LiveBotBlock }
>();
/** Each bot as the attention filter last listed it. */
const filteredBots = new WeakMap<TaskBotSummary, TaskBotSummary>();
const rowsWithDropLines = new WeakMap<
  ReadonlyArray<PanelVirtualRow>,
  {
    readonly inputs: readonly unknown[];
    readonly section: ReadonlyArray<PanelVirtualRow>;
  }
>();
const archivedSections = new WeakMap<
  ReadonlyArray<ArchivedTaskBot>,
  { readonly inputs: readonly unknown[]; readonly section: PlainSection }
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

/** Where every row of a list draws: its task, its view tab and the host. */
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
      estimate: 29,
      content: (
        <div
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
            elbow={threadElbowClass(index === 0)}
          />
        </div>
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

/** What a live bot's rows are drawn from, beside the bot itself. */
interface LiveBotInput extends RowPlace {
  readonly viewerId: string | null;
  readonly chats: ReadonlyMap<string, unknown>;
  readonly threadFilter: TaskThreadFilter;
  readonly showArchived: boolean;
  readonly levels: number;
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
    input.showArchived,
    input.levels,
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
  const sectionInputs = [...inputs, all ? null : chats];
  return sharedSection(liveSections, bots, sectionInputs, () => {
    const focusChats = new Map<string, TaskChatRow>();
    const blocks = bots.map((bot) =>
      sharedSection(liveBlocks, bot, [...inputs, attention(bot)], () =>
        liveBotBlock(bot, input),
      ),
    );
    for (const block of blocks) {
      for (const [key, chat] of block.focusChats) focusChats.set(key, chat);
    }
    return { focusChats, blocks };
  });
}

function liveBotBlock(bot: TaskBotSummary, input: LiveBotInput): LiveBotBlock {
  const { viewerId, threadFilter, showArchived, levels } = input;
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
  const displayRows = threadDisplayRows(threads);
  const hasArchived = showArchived && bot.archivedThreads.length > 0;
  rows.push({
    key: `bot:${bot.chat.id}`,
    nodeId: bot.chat.id,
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
          <ArchivedThreadsRow count={bot.archivedThreads.length} />
        </div>
      ),
    });
    pushArchivedThreads({ rows, focusChats }, input, {
      threads: bot.archivedThreads,
      afterLiveBot: true,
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
    rows,
    focusChats,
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

/**
 * The threads that stand under a worker, each a row of its own: the live ones
 * `isListed` admits, then the archived ones while those are shown.
 */
function threadsOfWorkersSection(
  input: RowPlace & {
    readonly workers: ReadonlyArray<TaskBotSummary>;
    readonly showArchived: boolean;
    readonly isListed: (thread: TaskThreadSummary) => boolean;
  },
): PlainSection {
  const { workers, showArchived, isListed, ...place } = input;
  if (workers.length === 0) return NO_SECTION;
  const section = {
    rows: [] as PanelVirtualRow[],
    focusChats: new Map<string, TaskChatRow>(),
  };
  const threads = newestStartedFirst(
    workers.flatMap((worker) => worker.threads.filter(isListed)),
  );
  for (const thread of threads) {
    const key = `thread:${thread.chat.id}`;
    section.focusChats.set(key, thread.chat);
    section.rows.push({
      key,
      nodeId: thread.chat.id,
      estimate: 29,
      content: (
        <div className="pb-px">
          <ThreadOfWorkerRow {...place} thread={thread} />
        </div>
      ),
    });
  }
  const archived = showArchived
    ? workers.flatMap((worker) => worker.archivedThreads)
    : [];
  for (const thread of archived) {
    const key = `archived-thread:${thread.id}`;
    section.focusChats.set(key, thread);
    section.rows.push({
      key,
      nodeId: null,
      estimate: 29,
      content: (
        <div className="pb-px">
          <ArchivedThreadRow {...place} thread={thread} elbow={null} />
        </div>
      ),
    });
  }
  return section;
}

/** The Archived group: its heading, and each removed bot with its threads. */
function archivedBotSection(
  input: RowPlace & { readonly archived: ReadonlyArray<ArchivedTaskBot> },
): PlainSection {
  const { archived } = input;
  return sharedSection(
    archivedSections,
    archived,
    [input.epicId, input.tabId, input.sessionHostId],
    (): PlainSection => {
      const section = {
        rows: [] as PanelVirtualRow[],
        focusChats: new Map<string, TaskChatRow>(),
      };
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
      if (archived.length === 0)
        section.rows.push({
          key: "empty:archived",
          nodeId: null,
          estimate: 28,
          content: <PanelEmpty text="No archived bots." action={null} />,
        });
      for (const bot of archived) {
        section.rows.push({
          key: `archived:${bot.chat.id}`,
          nodeId: null,
          estimate: 48,
          content: (
            <ArchivedBotRow
              epicId={input.epicId}
              sessionHostId={input.sessionHostId}
              bot={bot}
            />
          ),
        });
        pushArchivedThreads(section, input, {
          threads: bot.threads,
          afterLiveBot: false,
        });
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

/**
 * An archived bot, with Unarchive in its menu. Its name wraps rather than
 * truncates: the name is how the person tells which bot to bring back.
 *
 * A press anywhere else on the row opens the bot as a live row does, still
 * archived: it can be read as it is, and a message sent to it unarchives it.
 * One set aside does not open.
 */
function ArchivedBotRow(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bot: ArchivedTaskBot;
}): ReactNode {
  const { epicId, sessionHostId, bot } = props;
  const mobileTarget = use(MobileTileOpenTargetContext);
  const opens = useChatRowPowers(bot.chat.id, bot.chat.hostId) !== "set-aside";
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
          {opens ? (
            <button
              type="button"
              data-slot="task-panel-bot-open"
              className="text-start text-ui-sm wrap-anywhere text-muted-foreground outline-none before:absolute before:inset-0 before:rounded-lg before:content-[''] focus-visible:before:ring-3 focus-visible:before:ring-ring/50"
              onClick={() => {
                openBotTab(epicId, bot.chat, sessionHostId, mobileTarget);
              }}
            >
              {title}
            </button>
          ) : (
            <span className="text-ui-sm wrap-anywhere text-muted-foreground">
              {title}
            </span>
          )}
          <span className="truncate text-ui-xs text-muted-foreground">
            {threads === 1 ? "1 thread" : `${String(threads)} threads`}
          </span>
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
          epicId={props.epicId}
          tabId={props.tabId}
          sessionHostId={props.sessionHostId}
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
  const preview = use(AttentionPreviewContext);
  const nameTone = props.unread
    ? UNREAD_NAME_CLASS
    : cn(
        READ_NAME_TONE_CLASS,
        "group-hover/bot:text-foreground group-focus-within/bot:text-foreground",
      );
  const { epicId, bot, revealed } = props;
  const startsThreads = useBotStartsThreads(
    epicId,
    bot.chat.hostId,
    props.sessionHostId,
  );
  const title = displayTitle(bot.chat.title, "bot");
  const holdAnchor = use(OverlayAnchorHoldContext);
  const openSkills = use(OpenBotSkillsContext);
  const mobileTarget = use(MobileTileOpenTargetContext);
  const powers = useChatRowPowers(bot.chat.id, bot.chat.hostId);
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
  const opener = (): HTMLElement | null =>
    menuRow.current?.querySelector<HTMLElement>("[data-row-menu-trigger]") ??
    null;
  const changeList = useBotChangeList(epicId, bot.chat.id, opener);
  const change = useChangeOnItsWay(epicId, bot.chat.id);
  // One that takes long gives the "…" back: the bot is managed meanwhile.
  const takesLong = useTakesLong(change?.sentAt ?? null);
  const isBeingChanged = change !== null && !takesLong;
  const listOver = changeList.isOpen ? "list" : null;
  const menuTarget: BotRowMenuTarget = {
    epicId,
    sessionHostId: props.sessionHostId,
    bot: bot.chat,
    // A thread is started only under a chat a person may write to, as its
    // message box says: not while it is being updated, could not be checked,
    // or is not answered for yet. Its computer refuses one anyway.
    offersThread:
      startsThreads && powers === "full" && bot.ordinaryTeamChat !== true,
    opener,
    holdAnchor,
    openSkills: () =>
      openSkills({
        taskId: epicId,
        chatId: bot.chat.id,
        hostId: bot.chat.hostId,
      }),
    openChangeList: changeList.open,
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
            isDragging && "opacity-60",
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
              // Report, all a set-aside row offers, is always shown, and so
              // are the dots of a change.
              (setAside || isBeingChanged || !pressOpensMenu) &&
                botControlsInset(setAside || isBeingChanged, revealed),
            )}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {powers === "set-aside" ? (
                <span
                  className={cn(
                    "min-w-0 truncate text-ui-sm text-foreground",
                    nameTone,
                  )}
                >
                  {title}
                  {props.unread ? <UnreadWord /> : null}
                </span>
              ) : (
                <>
                  <NeedsYouRowTooltip label={needsYouLabel(bot.state, powers)}>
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
                        if (!preview(bot.chat.id))
                          openBotTab(
                            epicId,
                            bot.chat,
                            props.sessionHostId,
                            mobileTarget,
                          );
                      }}
                    >
                      {title}
                      {props.unread ? <UnreadWord /> : null}
                    </button>
                  </NeedsYouRowTooltip>
                  <NotificationWatch
                    surface="indicator"
                    epicId={epicId}
                    chatId={bot.chat.id}
                    hostId={bot.chat.hostId}
                  />
                </>
              )}
              <PrivateChatMark chatId={bot.chat.id} rowKind="bot" />
            </div>
            <TaskBotRowLine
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
            over={isBeingChanged ? "change" : listOver}
          />
          {isBeingChanged ? <BotChangeDots /> : null}
        </div>
      </SidebarRowMenuHost>
      {changeList.node}
      {privacy.confirm}
    </>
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
  /** What stands at the "…": the list its menu opened, or the dots. */
  readonly over: "list" | "change" | null;
}): ReactNode {
  const { target, title, setAside } = props;
  const drawn = useBotMenuTrigger(
    props.pressOpensMenu,
    props.revealed,
    props.over,
  );
  return (
    <span
      className={
        setAside || drawn !== null ? BOT_CONTROL_PLACE_CLASS : "contents"
      }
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

/** The dots of a change, over a "…" that keeps the focus. */
function BotChangeDots(): ReactNode {
  return (
    <span
      role="status"
      className={cn(
        BOT_CONTROL_PLACE_CLASS,
        "pointer-events-none h-6 min-w-6 justify-center text-muted-foreground",
      )}
    >
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant="typing"
      />
      <span className="sr-only">Changing</span>
    </span>
  );
}

/** How a bot row's "…" is drawn; `null` where a long press opens its menu. */
function useBotMenuTrigger(
  pressOpensMenu: boolean,
  revealed: boolean,
  over: "list" | "change" | null,
): ComponentProps<typeof SidebarRowMoreMenu>["drawn"] {
  // The row is two lines tall, so in the phone layout its "…" is a
  // finger-sized control of its own, as the panel's other icon controls are.
  const phone = useIsMobileViewport();
  if (pressOpensMenu) return null;
  const shown = revealed || over === "list";
  return {
    size: phone ? "icon-sm-touch" : rowControlSize(revealed),
    className: cn(
      "transition-opacity",
      shown
        ? "opacity-100"
        : "opacity-0 group-focus-within/bot:opacity-100 group-hover/bot:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100",
      over === "change" && "pointer-events-none opacity-0!",
    ),
  };
}

/** Whether the person may change the bot: its owner, on a task they can edit. */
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
function ArchivedThreadsRow(props: { readonly count: number }): ReactNode {
  return (
    <div
      data-testid="task-panel-archived-threads-row"
      className="ms-5.5 flex min-h-6 min-w-0 items-center ps-5"
    >
      <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
        {props.count === 1
          ? "1 archived thread"
          : `${String(props.count)} archived threads`}
      </span>
    </div>
  );
}

/** The thread stands in no tree, so its row has no line to another. */
function ThreadOfWorkerRow(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly thread: TaskThreadSummary;
}): ReactNode {
  const { chat } = props.thread;
  const unread =
    useUnreadReply({ epicId: props.epicId, chatId: chat.id }, chat.hostId) &&
    chat.hostId !== null;
  return (
    <TaskThreadRow {...props} unread={unread} elbow={null} outranked={false} />
  );
}

/** A thread row's tone: bold at full strength for an unread reply, else muted. */
function threadToneClass(unread: boolean): string {
  return unread
    ? cn(UNREAD_NAME_CLASS, "text-foreground")
    : "text-foreground/75";
}

function TaskThreadRow(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly thread: TaskThreadSummary;
  readonly unread: boolean;
  /**
   * Its elbow and place under its parent ({@link threadElbowClass}); `null` on
   * a row of its own.
   */
  readonly elbow: string | null;
  /** Whether another row of its bot is the selected one, so it is not lit. */
  readonly outranked: boolean;
}): ReactNode {
  const mobileTarget = use(MobileTileOpenTargetContext);
  const { thread } = props;
  const preview = use(AttentionPreviewContext);
  const title = useThreadDisplayTitle(thread.chat);
  const inFront = useChatInFrontOnCanvas([
    taskChatIdentity(thread.chat, props.sessionHostId),
  ]);
  const powers = useChatRowPowers(thread.chat.id, thread.chat.hostId);
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const pressOpensMenu = useRowPressOpensMenu();
  const swapsWithMenu = !pressOpensMenu && !inDrawer;
  const menuRoom = threadRowMenuRoom(pressOpensMenu, inDrawer);
  const external = useEpicStore((state) =>
    thread.chat.hostId !== null &&
    Object.hasOwn(state.chats.byId, thread.chat.id) &&
    state.chats.byId[thread.chat.id].hostId === thread.chat.hostId &&
    state.chats.byId[thread.chat.id].userId === thread.chat.userId
      ? (state.chats.byId[thread.chat.id].external ?? null)
      : null,
  );
  const listensIn = useListensIn(thread.chat.id);
  const service = external?.provider ?? listensIn;
  const externalMark =
    service === null ? null : <ExternalProviderMark provider={service} />;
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
        <ThreadRowTitle title={title} powers={powers} shown={inDrawer} />
        {props.unread ? <UnreadWord /> : null}
        <span
          className="contents"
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
      <button
        ref={dragRef}
        onPointerDown={onPointerDown}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        type="button"
        data-testid="task-panel-thread-row"
        data-chat-powers={powers}
        data-sidebar-node-id={thread.chat.id}
        className={cn(
          THREAD_ROW_BODY_CLASS,
          menuRoom,
          "hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50",
          SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
          threadToneClass(props.unread),
          inFront && !props.outranked && "bg-foreground/6",
          cursorClass,
          isDragging && "opacity-60",
        )}
        onClick={() => {
          if (!preview(thread.chat.id))
            openThread(props.epicId, thread.chat.id, mobileTarget);
        }}
      >
        <ThreadMark className="size-3.5" />
        {powers === "full" ? null : (
          <Lock className="size-3 shrink-0" aria-hidden />
        )}
        {externalMark}
        <ThreadRowTitle title={title} powers={powers} shown={inDrawer} />
        <PrivateChatMark chatId={thread.chat.id} rowKind="thread" />
        {props.unread ? <UnreadWord /> : null}
        <NotificationWatch
          surface="indicator"
          epicId={props.epicId}
          chatId={thread.chat.id}
          hostId={thread.chat.hostId}
        />
        {powers === "full" ? <ThreadRowStateMarks thread={thread} /> : null}
        {powers !== "full" || thread.activity === "idle" ? (
          <ThreadRowIdleTime
            updatedAt={thread.chat.updatedAt}
            swapsWithMenu={swapsWithMenu}
          />
        ) : null}
      </button>
    </ManagedThreadRow>
  );
}

/**
 * A thread row's own marks (including its worker subtree): working dots or
 * waiting ring, needs-you dot or failed icon. An unread reply is the row's
 * bold name, not a mark.
 */
function ThreadRowStateMarks(props: {
  readonly thread: TaskThreadSummary;
}): ReactNode {
  const { thread } = props;
  return (
    <>
      {thread.activity === "working" ? (
        <TooltipWrapper
          label="Working"
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <span data-testid="thread-working-glyph" className="flex shrink-0">
            <WorkingDots />
            <span className="sr-only">Working</span>
          </span>
        </TooltipWrapper>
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
      {inDrawer ? (
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate">{title}</span>
          <span className="truncate font-normal text-muted-foreground">
            {line}
          </span>
        </span>
      ) : (
        <>
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <span className="sr-only">{line}</span>
        </>
      )}
      <ThreadRowIdleTime
        updatedAt={cloudChatLastActiveAt(chat)}
        swapsWithMenu={false}
      />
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
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly thread: TaskChatRow;
  /** As a live thread row's. */
  readonly elbow: string | null;
}): ReactNode {
  const { thread } = props;
  const title = useThreadDisplayTitle(thread);
  const mobileTarget = use(MobileTileOpenTargetContext);
  const inFront = useChatInFrontOnCanvas([
    taskChatIdentity(thread, props.sessionHostId),
  ]);
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const pressOpensMenu = useRowPressOpensMenu();
  const swapsWithMenu = !pressOpensMenu && !inDrawer;
  const menuRoom = threadRowMenuRoom(pressOpensMenu, inDrawer);
  const powers = useChatRowPowers(thread.id, thread.hostId);
  // Set aside: Report is all it offers, archived or not, as a live row.
  if (powers === "set-aside") {
    return (
      <div
        data-testid="task-panel-archived-thread-row"
        data-chat-id={thread.id}
        data-chat-powers={powers}
        className={cn(
          props.elbow,
          THREAD_ROW_BODY_CLASS,
          "text-muted-foreground",
        )}
      >
        <ThreadMark className="size-3.5" />
        <Lock className="size-3 shrink-0" aria-hidden />
        <ThreadRowTitle title={title} powers={powers} shown={inDrawer} />
        <ReportIssueAction
          context={setAsideReportContext("thread")}
          presentation="icon"
          variant="muted"
          className={undefined}
        />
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
      className={props.elbow}
    >
      <button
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
          openThread(props.epicId, thread.id, mobileTarget);
        }}
      >
        <ThreadMark className="size-3.5" />
        <span className="min-w-0 flex-1 wrap-anywhere">{title}</span>
        <NotificationWatch
          surface="indicator"
          epicId={props.epicId}
          chatId={thread.id}
          hostId={thread.hostId}
        />
        <ThreadRowIdleTime
          updatedAt={thread.updatedAt}
          swapsWithMenu={swapsWithMenu}
        />
      </button>
    </ManagedThreadRow>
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

/** A thread row's elbow, the first under its parent's or a later one. */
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

/** A thread row's box. */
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
        props.swapsWithMenu &&
          "group-hover/tree-item:hidden group-focus-within/tree-item:hidden group-has-[[data-row-menu-trigger][aria-expanded=true]]/tree-item:hidden",
      )}
    >
      <ChatRowIdleTime updatedAt={props.updatedAt} />
    </span>
  );
}

/**
 * Room at a thread row's end for its "…", while the "…" shows: always in the
 * phone's drawer with a mouse, never on touch, which draws none.
 */
function threadRowMenuRoom(
  pressOpensMenu: boolean,
  inDrawer: boolean,
): string | null {
  if (pressOpensMenu) return null;
  if (inDrawer) return "pe-10";
  return "group-hover/tree-item:pe-8 group-focus-within/tree-item:pe-8 group-has-[[data-row-menu-trigger][aria-expanded=true]]/tree-item:pe-8";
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
  readonly unread: boolean;
  readonly bot: TaskBotSummary;
  readonly epicId: string;
  readonly powers: ChatPowers;
}): ReactNode {
  const { bot, powers } = props;
  const state = useBotRowState(props.epicId, bot);
  const pausedService = usePausedService(props.epicId, bot.chat.id);
  const now = useSampledNow();

  if (
    powers !== "full" &&
    !(powers === "unknown" && bot.opening === true) &&
    !omitsTeamMigrationLine(powers, bot.ordinaryTeamChat === true)
  )
    return <ChatPowersLine powers={powers} />;
  return (
    <BotStateMarks
      state={state}
      activity={botActivityParts(state, bot.chat, props.unread, now)}
      pausedService={pausedService}
      // The marks are laid out above the name's overlay, which covers the
      // row; they let every press and hover through to it, so a press on
      // the state opens the bot and the row's own tooltip says what it asks.
      className="pointer-events-none"
    />
  );
}

/** What a bot asks of the person, for its row's tooltip; `null` otherwise. */
function needsYouLabel(state: TaskBotState, powers: ChatPowers): string | null {
  if (powers !== "full" || state.needsYou === null) return null;
  return `Needs you: ${needsYouAsk(state.needsYou)}`;
}

/**
 * What the bot asks, over its row while the row is hovered or its name holds
 * focus. The name's overlay covers the whole row, so the row's hover is the
 * name's, and the Needs you label beneath it cannot take a hover of its own.
 * Always mounted, held closed while there is nothing to say, so the name is
 * never remounted (and never loses focus) when the bot starts or stops
 * waiting on the person.
 *
 * It opens only from a hover or a focus that comes while the bot asks
 * something. A request to open made while there was nothing to say is
 * dropped, and so is an open one when the ask goes: the trigger has already
 * been told it is closed then, so leaving it later sends no close, and a
 * remembered request would open the tooltip on a row the person has left.
 */
function NeedsYouRowTooltip(props: {
  readonly label: string | null;
  readonly children: ReactNode;
}): ReactNode {
  const { label } = props;
  const [open, setOpen] = useState(false);
  if (label === null && open) setOpen(false);
  return (
    <TooltipWrapper
      label={label ?? "Needs you"}
      side="top"
      sideOffset={undefined}
      align="start"
      open={label !== null && open}
      onOpenChange={(next) => {
        setOpen(next && label !== null);
      }}
    >
      {props.children}
    </TooltipWrapper>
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
