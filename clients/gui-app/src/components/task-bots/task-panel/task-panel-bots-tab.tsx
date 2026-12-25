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
  type CSSProperties,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { useMutation, type Mutation } from "@tanstack/react-query";
import type {
  CloudChatSummaryV13,
  CloudChatSummaryV14,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import { Archive, ChevronDown, ChevronRight, Lock, Plus } from "lucide-react";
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
import { StatusGlyph } from "@/components/notifications/status-glyph";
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
import {
  usePinnedRowKeys,
  useVirtualRowPin,
} from "@/components/task-bots/task-panel/task-panel-virtual-row-pins";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import {
  useAddBotAction,
  useBotStartsThreads,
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
  useOpenBotSkills,
  type OpenBotSkills,
} from "@/hooks/skill-store/use-open-bot-skills";
import {
  readHostMethodSupport,
  useHostSupportsMethod,
} from "@/hooks/host/use-host-supports-method";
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
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { subscribeRecordWriteRouting } from "@/lib/host/owner-gone-write-routing";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole, useEpicShown } from "@/lib/epic-selectors";
import { epicMutationKeys } from "@/lib/query-keys";
import { useSampledNow } from "@/lib/relative-time";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { sessionDrawsOpening } from "@/components/epic-canvas/renderers/chat-tile-opening";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { chatActivityIndicator } from "@/stores/chats/chat-run-activity";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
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
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  useTaskPanelStore,
  useTaskThreadFilter,
  type TaskThreadFilter,
} from "@/stores/task-bots/task-panel-store";
import { useEpicStore, useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  useMaybeOpenEpicHandle,
  useOpenEpicHandle,
} from "@/providers/use-open-epic-handle";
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
  PanelEmpty,
  PanelIconButton,
  PanelListHeading,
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
} from "./use-task-bots";
import {
  taskChatIdentity,
  type ChatIdentity,
} from "@/components/task-bots/chat-authority";
import { compareNewestStarted } from "@/components/task-bots/chat-rows";
import {
  ARCHIVE_PAGE_SIZE,
  ThreadPagesContext,
  useArchivePages,
  type ArchivePages,
  type ThreadPage,
  type ThreadPages,
} from "./use-archive-pages";
import type { ArchivedThreadPreviewParent } from "@traycer/protocol/host/epic/archived-thread-preview";
import type { ArchivedBotPreviewRow } from "@traycer/protocol/host/epic/archived-bot-preview";
import type { BotPreview } from "./archive-bot-session";
import {
  previewParentKey,
  type PreviewDemand,
  type ThreadPreview,
} from "./archive-thread-session";
import { useArchiveThreadPreviews } from "./use-archive-thread-previews";
import {
  type AppendPreviewRows,
  hasPreviewAction,
  useAppendPreviewRows,
} from "./archive-preview-rows";
import {
  TaskBotsSearchDraftContext,
  TaskBotsSearchingContext,
} from "./task-rail-context";
import {
  TeammateTaskBotsContext,
  TeammateThreadsOfOwnBotsContext,
} from "./use-teammate-task-bots";
import { useDraftTaskBots, type DraftTaskBot } from "./use-draft-task-bots";
import { ManagedThreadRow } from "./thread-row-manage";
import {
  RowPressMenuContext,
  useRowPressOpensMenu,
} from "./row-press-menu-context";
import { BotRowMenuContent, type BotRowMenuTarget } from "./bot-row-menu";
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
  const chatSharing = useChatSharingValue(props.epicId);
  const { open: openSkills } = useOpenBotSkills();
  return (
    <SidebarChatSharingContext.Provider value={chatSharing}>
      <OpenBotSkillsContext value={openSkills}>
        <FrontBotContext value={frontBotId}>
          <BotsTabBody {...body} />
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

/** The task's Restores still running, by row key, read by the rows drawn. */
const PendingRestoresContext = createContext<ReadonlySet<string>>(new Set());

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

type BotListCoverage = OpenEpicState["chatListCoverage"] | "pending" | null;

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
  const drafts = useDraftTaskBots(props.epicId, props.tabId, props.bots);
  const viewerId = useThreadReadStore((state) => state.viewerId);
  const archiveOn =
    useChatArchiveVisibility(props.epicId) !==
    CHAT_ARCHIVE_VISIBILITY.Unarchived;
  // A status filter lists live chats alone.
  const showArchived = use(AttentionContext).filter.length === 0 && archiveOn;
  const coverage = useMaybeEpicStore<BotListCoverage>(
    (state) =>
      state.requestedChatListCoverage === state.chatListCoverage
        ? state.chatListCoverage
        : "pending",
    null,
  );
  // A point lookup can leave archived rows in a partial list. Only a
  // confirmed whole list can supply the archive from held records.
  const archived = useArchivedTaskBots(
    showArchived && !searching && coverage === "whole",
  );
  const archivePages = useArchivePages(
    JSON.stringify([
      props.epicId,
      props.tabId,
      props.sessionHostId,
      viewerId,
      archiveOn,
    ]),
    archived.length,
  );
  return (
    <>
      <TaskBotsSearchField
        value={query}
        onValueChange={(next) => {
          if (!searching && next.trim().length > 0) archivePages.savePosition();
          setQuery(next);
        }}
      />
      {searching ? null : (
        <TaskBotsHeading
          epicId={props.epicId}
          tabId={props.tabId}
          count={props.bots.length + drafts.length}
        />
      )}
      {searching ? null : <TaskBotsOrderSyncNote epicId={props.epicId} />}
      {searching ? (
        <TaskBotsSearchList
          epicId={props.epicId}
          sessionHostId={props.sessionHostId}
          query={query}
          bots={props.bots}
        />
      ) : (
        <TaskBotsList
          {...props}
          drafts={drafts}
          archivePages={archivePages}
          viewerId={viewerId}
          archived={archived}
          showArchived={showArchived}
          coverage={coverage}
          revealActive={activePanel === "bots"}
        />
      )}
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
    readonly archivePages: ArchivePages;
    readonly viewerId: string | null;
    readonly showArchived: boolean;
    readonly coverage: BotListCoverage;
    readonly archived: readonly ArchivedTaskBot[];
  },
): ReactNode {
  const { epicId, tabId, drafts } = props;
  const pressOpensMenu = useCoarsePointer();
  const isSetAside = usePanelSetAside();
  const reportAvailable = useDesktopDialogStore(
    (state) => state.reportIssueAvailable,
  );
  const pendingRestores = usePendingRestores(epicId);
  const { chats, filter } = use(AttentionContext);
  const filtered = filter.length > 0;
  useRevealAddedDraft(tabId, drafts, !filtered);
  const { viewerId, showArchived, archived, archivePages } = props;
  const teammateBots = use(TeammateTaskBotsContext);
  const threadsOfOwnBots = use(TeammateThreadsOfOwnBotsContext);
  const open = useOpenCloudTaskChat(epicId, use(MobileTileOpenTargetContext));
  const threadFilter = useTaskThreadFilter(tabId);
  const taskShown = useEpicShown();
  const whole = props.coverage === "whole";
  const canEdit = isEditableRole(useEpicPermissionRole()) && whole;
  const sessionHostId = useEpicSessionHostId();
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
  const { botLimit, pages, changePage, pins } = archivePages;
  const pinnedKeys = usePinnedRowKeys(pins);
  const remote = useArchiveThreadPreviews(
    showArchived && props.coverage === "unarchived",
  );
  const entries = remote?.entries;
  const roots = remote?.bots;
  const appendPreviews = useAppendPreviewRows(entries, pins);
  const buildLive = useCallback(
    (held: ReadonlySet<string>) =>
      liveBotSection({
        chats,
        epicId,
        tabId,
        sessionHostId: props.sessionHostId,
        pages,
        held,
        bots: visibleBots,
        previews: entries,
        appendPreviews,
        viewerId,
        threadFilter,
        showArchived: showArchived && whole,
        levels,
      }),
    [
      chats,
      epicId,
      tabId,
      props.sessionHostId,
      pages,
      visibleBots,
      entries,
      appendPreviews,
      viewerId,
      threadFilter,
      showArchived,
      whole,
      levels,
    ],
  );
  const buildRemoved = useCallback(
    (held: ReadonlySet<string>) => {
      if (!showArchived) return NO_SECTION;
      if (roots && entries)
        return previewBotSection(roots, entries, appendPreviews);
      if (!whole) return NO_SECTION;
      return archivedBotSection({
        epicId,
        tabId,
        sessionHostId: props.sessionHostId,
        pages,
        held,
        archived,
        botLimit,
      });
    },
    [
      epicId,
      tabId,
      props.sessionHostId,
      pages,
      showArchived,
      whole,
      archived,
      botLimit,
      roots,
      entries,
      appendPreviews,
    ],
  );
  const livePage = useMemo(() => buildLive(NO_HOLDS), [buildLive]);
  const removedPage = useMemo(() => buildRemoved(NO_HOLDS), [buildRemoved]);
  // Only look beyond the pages if a membership change displaced a pinned
  // row. Ordinary focus changes reuse the visible sections.
  const held = useMemo(() => {
    if (!showArchived || pinnedKeys.size === 0) return NO_HOLDS;
    const missing = new Set<string>();
    for (const key of pinnedKeys) {
      if (
        key.startsWith("archived-thread:") &&
        !livePage.focusChats.has(key) &&
        !removedPage.focusChats.has(key)
      )
        missing.add(key);
      // A focused continuation can disappear because its group is now
      // exhausted. Only a parent displaced beyond the root page needs a hold.
      if (key.startsWith("more-threads:")) {
        const id = key.slice("more-threads:".length);
        const parent = `archived:${id}`;
        if (
          !livePage.focusChats.has(`bot:${id}`) &&
          !removedPage.rows.some((row) => row.key === parent)
        )
          missing.add(parent);
      } else if (
        key.startsWith("archived:") &&
        !removedPage.rows.some((row) => row.key === key)
      ) {
        missing.add(key);
      }
    }
    return missing.size === 0 ? NO_HOLDS : missing;
  }, [showArchived, pinnedKeys, livePage, removedPage]);
  const live = useMemo(
    () => (held.size === 0 ? livePage : buildLive(held)),
    [buildLive, held, livePage],
  );
  const removed = useMemo(
    () => (held.size === 0 ? removedPage : buildRemoved(held)),
    [buildRemoved, held, removedPage],
  );
  const reportVisible = useCallback(
    (keys: readonly string[] | null) => {
      if (!remote) return;
      if (keys === null) {
        remote.setDemand(null);
        return;
      }
      const parents = new Set<PreviewDemand>();
      for (const key of keys) {
        const parent = live.parents.get(key) ?? removed.parents.get(key);
        if (parent) parents.add(parent);
      }
      remote.setDemand([...parents]);
    },
    [live, removed, remote],
  );
  const restoreHostIds = canEdit
    ? [...new Set([...removed.restoreHostIds, ...live.restoreHostIds])]
    : [];
  const restoreSupport = useSyncExternalStore(subscribeRecordWriteRouting, () =>
    JSON.stringify(
      restoreHostIds.map((host) => [
        host,
        canRestoreOnHost(host, sessionHostId),
      ]),
    ),
  );
  const restoreSupportByHost = useMemo(
    () => supportByHost(restoreSupport),
    [restoreSupport],
  );
  const empty = props.bots.length === 0 && !taskShown;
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
    const listed = new Set(bots.rows.map((row) => row.nodeId));
    return Array.from(chats.values()).filter(
      (item) => matchesAttention(item, filter) && !listed.has(item.id),
    );
  }, [bots.rows, chats, filter, filtered]);
  const awaitingArchive = showArchived && props.coverage === "pending";
  const rows = useMemo(() => {
    if (!filtered)
      return [
        ...(empty ? [EMPTY_BOTS_ROW] : []),
        ...bots.rows,
        ...(awaitingArchive ? [LOADING_ARCHIVE_ROW] : []),
        ...removed.rows,
      ];
    const matches = [
      ...bots.rows,
      ...hidden.map((item): PanelVirtualRow => ({
        key: `attention:${item.id}`,
        nodeId: item.id,
        estimate: 34,
        content: <HiddenChatLink item={item} />,
      })),
    ];
    return matches.length === 0 ? [NO_FILTER_MATCH_ROW] : matches;
  }, [awaitingArchive, bots, empty, removed, hidden, filtered]);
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
    (key: string) => {
      if (key.startsWith("preview-action:")) {
        const preview = remote?.entries.get(
          key.slice("preview-action:".length),
        );
        return preview !== undefined && hasPreviewAction(preview);
      }
      return canFocusBotRow(key, {
        sections: [live, removed],
        pendingRestores,
        canEdit,
        restoreSupport: restoreSupportByHost,
        reportAvailable,
        isSetAside,
      });
    },
    [
      canEdit,
      isSetAside,
      live,
      pendingRestores,
      remote,
      removed,
      reportAvailable,
      restoreSupportByHost,
    ],
  );
  return (
    <ThreadPagesContext value={changePage}>
      <PendingRestoresContext value={pendingRestores}>
        <BotOrderListContext value={listValue}>
          <RowPressMenuContext value={pressOpensMenu}>
            <TaskPanelVirtualList
              rows={rows}
              testId="task-panel-bots"
              pinStore={pins}
              capturePosition={archivePages.capturePosition}
              initialPosition={archivePages.position}
              loadMore={roots ? roots.loadMore : archivePages.loadMore}
              revealActive={props.revealActive}
              canFocusRow={canFocusRow}
              onVisibleRows={remote ? reportVisible : undefined}
              arrange={null}
              regionRef={target.setRegion}
            />
          </RowPressMenuContext>
        </BotOrderListContext>
        {threadDrop.pending ? <ThreadMovePending /> : null}
        <BotOrderDropZone {...target.dropZone} />
        <BotOrderAnnouncer said={target.said} />
      </PendingRestoresContext>
    </ThreadPagesContext>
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
 * for one opens, the host each Restore row restores on, and the bot whose
 * archived threads each row shown asks for.
 */
interface RowSection {
  readonly parents: ReadonlyMap<string, PreviewDemand>;
  readonly focusChats: ReadonlyMap<string, TaskChatRow>;
  readonly restoreHosts: ReadonlyMap<string, string>;
  /** The hosts of `restoreHosts`, each once. */
  readonly restoreHostIds: ReadonlyArray<string>;
}

/** The archived bots' rows. */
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
  readonly rows: ReadonlyArray<PanelVirtualRow>;
}

/** The person's own live bots, each with its rows. */
interface LiveBotSection extends RowSection {
  readonly blocks: ReadonlyArray<BotRowBlock>;
}

/** One of them, with its part of what the section's {@link RowSection} reads. */
interface LiveBotBlock extends BotRowBlock {
  readonly parents: ReadonlyMap<string, PreviewDemand>;
  readonly focusChats: ReadonlyMap<string, TaskChatRow>;
  /** The Restore row of its archived threads, and the host it restores on. */
  readonly restore: { readonly key: string; readonly hostId: string } | null;
}

const NO_SECTION: ArchivedSection = {
  parents: new Map(),
  rows: [],
  focusChats: new Map(),
  restoreHosts: new Map(),
  restoreHostIds: [],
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
  return rows.map((row) =>
    sharedSection(rowWithDropLine, row, [listId], () => ({
      ...row,
      content: (
        <>
          {row.content}
          <BotOrderDropLine listId={listId} rowKey={row.key} />
        </>
      ),
    })),
  );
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

const LOADING_ARCHIVE_ROW: PanelVirtualRow = {
  key: "empty:archive-loading",
  nodeId: null,
  estimate: 28,
  content: (
    <p role="status" className="px-2 py-1.5 text-ui-xs text-muted-foreground">
      Loading archived bots and threads…
    </p>
  ),
};

const NO_HOLDS: ReadonlySet<string> = new Set();

function newSection() {
  return {
    parents: new Map<string, PreviewDemand>(),
    rows: [] as PanelVirtualRow[],
    focusChats: new Map<string, TaskChatRow>(),
    restoreHosts: new Map<string, string>(),
  };
}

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
/**
 * An archive page changes which rows are present. Their content is cached on
 * the record under each, and the same with its reorder line on that row, so
 * the rows that stay keep their elements across pages.
 */
const rowWithDropLine: RowCache<PanelVirtualRow> = new WeakMap();
const liveRows = new WeakMap<
  TaskBotSummary,
  { readonly inputs: readonly unknown[]; readonly section: LiveRows }
>();
const archivedFooter: RowCache<TaskBotSummary> = new WeakMap();
const archivedRoot: RowCache<ArchivedTaskBot> = new WeakMap();
const archivedThread: RowCache<TaskChatRow> = new WeakMap();
const moreThreadsRow: RowCache<TaskChatRow> = new WeakMap();
const previewRoot: RowCache<ArchivedBotPreviewRow> = new WeakMap();

type RowCache<Key extends object> = WeakMap<
  Key,
  { readonly inputs: readonly unknown[]; readonly section: PanelVirtualRow }
>;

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

function withRestoreHostIds<Built extends Omit<RowSection, "restoreHostIds">>(
  built: Built,
): Built & { readonly restoreHostIds: ReadonlyArray<string> } {
  return {
    ...built,
    restoreHostIds: [...new Set(built.restoreHosts.values())],
  };
}

/** Where every row of a list draws: its task, its view tab and the host. */
interface RowPlace {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
}

function groupKey(bot: TaskChatRow, sessionHostId: string): string {
  return JSON.stringify(taskChatIdentity(bot, sessionHostId));
}

const displayOrder = new WeakMap<
  readonly TaskChatRow[],
  readonly TaskChatRow[]
>();

function orderedThreads(
  threads: readonly TaskChatRow[],
): readonly TaskChatRow[] {
  const cached = displayOrder.get(threads);
  if (cached !== undefined) return cached;
  const ordered = [...threads].sort(compareNewestStarted);
  displayOrder.set(threads, ordered);
  return ordered;
}

function MoreThreads(props: {
  readonly group: string;
  readonly nextThread: string;
  readonly botTitle: string;
}): ReactNode {
  const changePage = use(ThreadPagesContext);
  const inDrawer = useTaskPanelDrawerClose() !== null;
  return (
    <div className="ms-5.5 mb-1">
      <Button
        type="button"
        size={inDrawer ? "touch" : "xs"}
        variant="ghost"
        aria-label={`Show more threads for ${props.botTitle}`}
        onClick={(event) =>
          changePage?.({
            group: props.group,
            change: "more",
            focusThread: event.detail === 0 ? props.nextThread : null,
          })
        }
      >
        <ChevronDown aria-hidden />
        Show more threads
      </Button>
    </div>
  );
}

function pushArchivedThreads(
  section: {
    readonly rows: PanelVirtualRow[];
    readonly focusChats: Map<string, TaskChatRow>;
  },
  place: RowPlace & {
    readonly pages: ThreadPages;
    readonly held: ReadonlySet<string>;
  },
  group: {
    readonly bot: TaskChatRow;
    readonly threads: readonly TaskChatRow[];
    readonly afterLiveBot: boolean;
  },
): void {
  const { bot, threads, afterLiveBot } = group;
  const id = groupKey(bot, place.sessionHostId);
  const page = place.pages.get(id);
  const collapsed = !afterLiveBot && !page?.expanded;
  // Archiving a live parent collapses it. Keep only the child with an
  // open dialog or another hold until that interaction ends.
  if (
    collapsed &&
    (place.held.size === 0 ||
      !threads.some((thread) => place.held.has(`archived-thread:${thread.id}`)))
  )
    return;
  const limit = collapsed ? 0 : (page?.limit ?? ARCHIVE_PAGE_SIZE);
  const ordered = orderedThreads(threads);
  const shown = ordered.slice(0, limit);
  if (place.held.size > 0) {
    for (let index = limit; index < ordered.length; index++) {
      const thread = ordered[index];
      if (place.held.has(`archived-thread:${thread.id}`)) shown.push(thread);
    }
  }
  shown.forEach((thread, index) => {
    const key = `archived-thread:${thread.id}`;
    section.focusChats.set(key, thread);
    section.rows.push(
      sharedSection(
        archivedThread,
        thread,
        [
          bot,
          place.epicId,
          place.tabId,
          place.sessionHostId,
          index,
          threads.length,
          afterLiveBot,
        ],
        () => ({
          key,
          nodeId: null,
          estimate: 29,
          content: (
            <div
              tabIndex={-1}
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
                bot={bot}
                thread={thread}
                first={index === 0}
              />
            </div>
          ),
        }),
      ),
    );
  });
  if (collapsed) return;
  const next =
    place.held.size === 0
      ? ordered.at(limit)
      : ordered.find(
          (thread, index) =>
            index >= limit && !place.held.has(`archived-thread:${thread.id}`),
        );
  if (next !== undefined) {
    section.rows.push(
      sharedSection(moreThreadsRow, bot, [id, next.id], () => ({
        key: `more-threads:${bot.id}`,
        nodeId: null,
        estimate: 29,
        content: (
          <MoreThreads
            group={id}
            nextThread={next.id}
            botTitle={displayTitle(bot.title, "bot")}
          />
        ),
      })),
    );
  }
}

function previewParent(chat: TaskChatRow): ArchivedThreadPreviewParent | null {
  const { id, userId, hostId, pendingMove } = chat;
  if (!userId || !hostId || pendingMove) return null;
  return { chatId: id, ownerUserId: userId, originHostId: hostId };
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
  readonly pages: ThreadPages;
  readonly held: ReadonlySet<string>;
  readonly previews: ReadonlyMap<string, ThreadPreview> | undefined;
  readonly appendPreviews: AppendPreviewRows;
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
  const sectionInputs = [
    ...inputs,
    all ? null : chats,
    input.pages,
    input.held,
    input.previews,
    input.appendPreviews,
  ];
  return sharedSection(liveSections, bots, sectionInputs, () => {
    const parents = new Map<string, PreviewDemand>();
    const focusChats = new Map<string, TaskChatRow>();
    const restoreHosts = new Map<string, string>();
    const blocks = bots.map((bot) => {
      const own = [...inputs, attention(bot)];
      const group = botArchive(bot, input);
      return sharedSection(
        liveBlocks,
        bot,
        [
          ...own,
          group.page,
          group.held,
          group.preview,
          input.previews === undefined,
          input.appendPreviews,
        ],
        () => liveBotBlock(bot, own, group, input),
      );
    });
    for (const block of blocks) {
      for (const [key, parent] of block.parents) parents.set(key, parent);
      for (const [key, chat] of block.focusChats) focusChats.set(key, chat);
      if (block.restore !== null)
        restoreHosts.set(block.restore.key, block.restore.hostId);
    }
    return withRestoreHostIds({ parents, focusChats, restoreHosts, blocks });
  });
}

/** What a live bot's archived threads are drawn from, beside the bot itself. */
interface BotArchive {
  readonly page: ThreadPage | undefined;
  /** The list's held rows while one of them is this bot's, else none. */
  readonly held: ReadonlySet<string>;
  /** The bot as its previews are asked for; `null` where none are. */
  readonly parent: ArchivedThreadPreviewParent | null;
  readonly preview: ThreadPreview | undefined;
}

function botArchive(bot: TaskBotSummary, input: LiveBotInput): BotArchive {
  const { held, pages, previews } = input;
  const parent = previews === undefined ? null : previewParent(bot.chat);
  return {
    page:
      pages.size === 0
        ? undefined
        : pages.get(groupKey(bot.chat, input.sessionHostId)),
    held:
      held.size > 0 &&
      bot.archivedThreads.some(({ id }) => held.has(`archived-thread:${id}`))
        ? held
        : NO_HOLDS,
    parent,
    preview:
      parent === null ? undefined : previews?.get(previewParentKey(parent)),
  };
}

/** A bot's own row and its live threads', in its block. */
interface LiveRows {
  readonly rows: ReadonlyArray<PanelVirtualRow>;
  readonly focusChats: ReadonlyMap<string, TaskChatRow>;
}

function liveBotRows(
  bot: TaskBotSummary,
  hasArchived: boolean,
  input: LiveBotInput,
): LiveRows {
  const { viewerId, threadFilter, levels } = input;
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
  return { rows, focusChats };
}

/**
 * A bot's live rows, then its archived threads: the first of them from the
 * held records with their Restore, or as the serving computer previews them.
 */
function liveBotBlock(
  bot: TaskBotSummary,
  inputs: readonly unknown[],
  archive: BotArchive,
  input: LiveBotInput,
): LiveBotBlock {
  const { parent, preview } = archive;
  const hasArchived =
    input.previews === undefined
      ? input.showArchived && bot.archivedThreadIds.length > 0
      : (preview?.layout.threads ?? 0) > 0;
  const live = sharedSection(liveRows, bot, [...inputs, hasArchived], () =>
    liveBotRows(bot, hasArchived, input),
  );
  const rows = [...live.rows];
  const focusChats = new Map(live.focusChats);
  const parents = new Map<string, PreviewDemand>();
  const restores = input.previews === undefined && hasArchived;
  const pinKey = `archived-threads:${bot.chat.id}`;
  if (parent !== null) {
    if (preview !== undefined)
      input.appendPreviews(rows, parent, bot.chat.title, preview);
    // Only the header and the last displayed live thread initiate a preview.
    // A mounted continuation or preview keeps its group alive.
    parents.set(rows[0].key, parent);
    for (const row of rows.slice(live.rows.length - 1))
      parents.set(row.key, parent);
  } else if (restores) {
    pushArchivedThreads(
      { rows, focusChats },
      { ...input, held: archive.held },
      { bot: bot.chat, threads: bot.archivedThreads, afterLiveBot: true },
    );
    rows.push(
      sharedSection(
        archivedFooter,
        bot,
        [input.epicId, input.sessionHostId],
        () => ({
          key: pinKey,
          nodeId: null,
          estimate: 28,
          content: (
            <div className="pb-1">
              <ArchivedThreadsRow
                epicId={input.epicId}
                sessionHostId={input.sessionHostId}
                bot={bot}
                pinKey={pinKey}
              />
            </div>
          ),
        }),
      ),
    );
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
    parents,
    focusChats,
    restore: restores
      ? { key: pinKey, hostId: bot.chat.hostId ?? input.sessionHostId }
      : null,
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

function previewBotSection(
  roots: BotPreview,
  entries: ReadonlyMap<string, ThreadPreview>,
  append: AppendPreviewRows,
): ArchivedSection {
  const section = newSection();
  for (const root of roots.rows) {
    const id = previewParentKey(root);
    const group = `preview-root:${id}`;
    const expanded = roots.expanded.has(root);
    const start = section.rows.length;
    const { toggle } = roots;
    section.rows.push(
      sharedSection(previewRoot, root, [expanded, toggle], () => ({
        key: root.archivedThreadCount ? group : `empty:${group}`,
        nodeId: null,
        estimate: 48,
        content: (
          <ArchivedBotSummary
            onToggle={() => toggle(root)}
            expanded={expanded}
            chatId={root.chatId}
            taskId={null}
            appearance={root.appearance}
            title={root.title}
            threads={root.archivedThreadCount}
            action={null}
          />
        ),
      })),
    );
    if (!expanded) continue;
    const entry = entries.get(id);
    if (entry) append(section.rows, root, root.title, entry);
    const demand = { root };
    for (let index = start; index < section.rows.length; index++)
      section.parents.set(section.rows[index].key, demand);
  }
  if (roots.retry)
    section.rows.push({
      key: "retry:archived-bots",
      nodeId: null,
      estimate: 36,
      content: <RetryArchivedBots retry={roots.retry} />,
    });
  return { ...section, restoreHostIds: [] };
}

function RetryArchivedBots({
  retry,
}: {
  readonly retry: () => void;
}): ReactNode {
  const inDrawer = useTaskPanelDrawerClose() !== null;
  return (
    <Button
      type="button"
      variant="ghost"
      size={inDrawer ? "touch" : "xs"}
      onClick={retry}
    >
      Retry archived bots
    </Button>
  );
}

function archivedBotSection(
  input: RowPlace & {
    readonly archived: ReadonlyArray<ArchivedTaskBot>;
    readonly botLimit: number;
    readonly pages: ThreadPages;
    readonly held: ReadonlySet<string>;
  },
): ArchivedSection {
  const { archived } = input;
  const section = newSection();
  const shown = archived.slice(0, input.botLimit);
  if (input.held.size > 0) {
    const hasHeldThread = [...input.held].some((key) =>
      key.startsWith("archived-thread:"),
    );
    for (let index = input.botLimit; index < archived.length; index++) {
      const bot = archived[index];
      if (
        input.held.has(`archived:${bot.chat.id}`) ||
        (hasHeldThread &&
          bot.threadIds.some((id) => input.held.has(`archived-thread:${id}`)))
      )
        shown.push(bot);
    }
  }
  for (const bot of shown) {
    const pinKey = `archived:${bot.chat.id}`;
    const group = groupKey(bot.chat, input.sessionHostId);
    // With children, the disclosure stays focusable even without Restore.
    if (bot.threads.length === 0)
      section.restoreHosts.set(pinKey, bot.chat.hostId ?? input.sessionHostId);
    const expanded = input.pages.get(group)?.expanded === true;
    section.rows.push(
      sharedSection(
        archivedRoot,
        bot,
        [input.epicId, input.tabId, input.sessionHostId, expanded],
        () => ({
          key: pinKey,
          nodeId: null,
          estimate: 48,
          content: (
            <ArchivedBotRow
              group={group}
              expanded={expanded}
              epicId={input.epicId}
              sessionHostId={input.sessionHostId}
              bot={bot}
              pinKey={pinKey}
            />
          ),
        }),
      ),
    );
    pushArchivedThreads(section, input, {
      bot: bot.chat,
      threads: bot.threads,
      afterLiveBot: false,
    });
  }
  return withRestoreHostIds(section);
}

function usePendingRestores(epicId: string): Set<string> {
  const belongsToEpic = useCallback(
    (mutation: Mutation) => mutation.options.meta?.taskPanelEpicId === epicId,
    [epicId],
  );
  const pendingBots = useMutationStateOf(
    {
      mutationKey: epicMutationKeys.restoreBot(),
      status: "pending",
      predicate: belongsToEpic,
    },
    restoreKey,
  );
  const pendingThreads = useMutationStateOf(
    {
      mutationKey: epicMutationKeys.restoreBotThreads(),
      status: "pending",
      predicate: belongsToEpic,
    },
    restoreKey,
  );
  return useMemo(
    () =>
      new Set(
        [...pendingBots, ...pendingThreads].filter(
          (value): value is string => typeof value === "string",
        ),
      ),
    [pendingBots, pendingThreads],
  );
}

function restoreKey(mutation: Mutation): unknown {
  return mutation.options.meta?.taskPanelRestoreKey;
}

function TaskBotsHeading(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly count: number;
}): ReactNode {
  const teammates = use(TeammateTaskBotsContext);
  const closeDrawer = useTaskPanelDrawerClose();
  const addBot = useAddBotAction(props.epicId);
  return (
    <PanelListHeading
      label="Bots"
      count={props.count + teammates.length}
      add={
        <>
          <BotsListFilter epicId={props.epicId} tabId={props.tabId} />
          {addBot === null ? null : (
            <PanelIconButton
              label="Add a bot"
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
    readonly pendingRestores: ReadonlySet<string>;
    readonly canEdit: boolean;
    /** Whether each host a Restore row restores on takes the Restore. */
    readonly restoreSupport: ReadonlyMap<string, boolean>;
    readonly reportAvailable: boolean;
    readonly isSetAside: (chat: TaskChatRow) => boolean;
  },
): boolean {
  if (key.startsWith("empty:") || key.startsWith("preview-thread:"))
    return false;
  const section = input.sections.find(
    (candidate) =>
      candidate.focusChats.has(key) || candidate.restoreHosts.has(key),
  );
  const chat = section?.focusChats.get(key);
  if (chat !== undefined)
    return input.reportAvailable || !input.isSetAside(chat);
  const host = section?.restoreHosts.get(key);
  if (host === undefined) return true;
  if (input.pendingRestores.has(key)) return false;
  return input.canEdit && input.restoreSupport.get(host) === true;
}

/** The hosts' Restore support, as the list's routing snapshot holds it. */
function supportByHost(snapshot: string): ReadonlyMap<string, boolean> {
  const parsed: unknown = JSON.parse(snapshot);
  const entries: readonly unknown[] = Array.isArray(parsed) ? parsed : [];
  const support = new Map<string, boolean>();
  for (const entry of entries) {
    const pair: readonly unknown[] = Array.isArray(entry) ? entry : [];
    if (typeof pair[0] === "string") support.set(pair[0], pair[1] === true);
  }
  return support;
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

function canContinueGroupedRestore(
  state: Pick<OpenEpicState, "chatListCoverage" | "writeSessionEnded">,
  viewerGeneration: number,
): boolean {
  return (
    state.chatListCoverage === "whole" &&
    !state.writeSessionEnded &&
    currentViewerGeneration() === viewerGeneration
  );
}

/**
 * An archived bot, with Restore: the bot first, then its archived threads,
 * then its archived agents, the reverse of Archive bot's order, so nothing
 * comes back without its bot. Its name wraps rather than truncates: the name
 * is how the person tells which bot to bring back.
 */
function ArchivedBotRow(props: {
  readonly group: string;
  readonly expanded: boolean;
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bot: ArchivedTaskBot;
  readonly pinKey: string;
}): ReactNode {
  const { epicId, sessionHostId, bot, group, expanded } = props;
  const changePage = use(ThreadPagesContext);
  const hostId = bot.chat.hostId ?? sessionHostId;
  const { store } = useOpenEpicHandle();
  const whole = useEpicStore((state) => state.chatListCoverage === "whole");
  const canRestore = useCanRestoreChats(hostId) && whole;
  const archiveChats = useEpicArchiveChats();
  const restore = useMutation<void, Error, number>({
    mutationKey: epicMutationKeys.restoreBot(),
    meta: {
      taskPanelEpicId: epicId,
      taskPanelRestoreKey: `archived:${bot.chat.id}`,
    },
    mutationFn: async (viewerGeneration) => {
      const canContinue = () =>
        canContinueGroupedRestore(store.getState(), viewerGeneration);
      if (!canContinue()) return;
      const target = (chat: Pick<TaskChatRow, "id" | "hostId">) =>
        restoreTarget(chat.hostId ?? hostId, chat.id);
      const [restored] = await archiveChats.mutateAsync({
        epicId,
        archived: false,
        chats: [target(bot.chat)],
      });
      if (restored.status !== "fulfilled" || !canContinue()) return;
      if (bot.threadIds.length > 0) {
        await archiveChats.mutateAsync({
          epicId,
          archived: false,
          chats: bot.threads.map(target),
        });
      }
      if (bot.agents.length > 0 && canContinue()) {
        await archiveChats.mutateAsync({
          epicId,
          archived: false,
          chats: bot.agents.map(target),
        });
      }
    },
  });
  const pending =
    use(PendingRestoresContext).has(props.pinKey) || restore.isPending;
  useVirtualRowPin(props.pinKey, pending);
  const action = canRestore ? (
    <Button
      type="button"
      variant="outline"
      size="xs"
      disabled={pending}
      onClick={() => {
        restore.mutate(currentViewerGeneration());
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
  ) : null;
  return (
    <ArchivedBotSummary
      onToggle={() =>
        changePage?.({ group, change: "toggle", focusThread: null })
      }
      expanded={expanded}
      chatId={bot.chat.id}
      taskId={epicId}
      title={bot.chat.title}
      appearance={bot.chat.appearance ?? null}
      // What Restore brings back; never a count of its workers.
      threads={bot.threadIds.length}
      action={action}
    />
  );
}

function ArchivedBotSummary(props: {
  readonly onToggle: () => void;
  readonly expanded: boolean;
  readonly chatId: string;
  /** The bot's task, or `null` for the surrounding open task's. */
  readonly taskId: string | null;
  readonly appearance: ArchivedBotPreviewRow["appearance"];
  readonly title: string;
  readonly threads: number;
  readonly action: ReactNode;
}): ReactNode {
  const { expanded, chatId, appearance, threads } = props;
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const title = displayTitle(props.title, "bot");
  return (
    <div
      data-testid="task-panel-archived-bot-row"
      data-chat-id={chatId}
      className="flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5"
    >
      {threads > 0 ? (
        <Button
          type="button"
          variant="ghost"
          size={inDrawer ? "icon-sm-touch" : "icon-xs"}
          aria-expanded={expanded}
          aria-label={
            expanded ? `Hide threads for ${title}` : `Show threads for ${title}`
          }
          onClick={props.onToggle}
        >
          {expanded ? (
            <ChevronDown aria-hidden />
          ) : (
            <ChevronRight aria-hidden />
          )}
        </Button>
      ) : null}
      <BotMascot
        chatId={chatId}
        appearance={appearance}
        taskId={props.taskId}
        size="sm"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="text-ui-sm wrap-anywhere text-muted-foreground">
          {title}
        </span>
        <span className="flex items-center gap-1 text-ui-xs text-muted-foreground">
          <Archive aria-label="Archived" className="size-3.5 shrink-0" />
          <span className="truncate">
            {threads === 1 ? "1 thread" : `${String(threads)} threads`}
          </span>
        </span>
      </div>
      {props.action}
    </div>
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

/**
 * A set-aside bot's row has no button that opens it, so the row itself can
 * take the focus the archive hands to the row that replaces a pressed one.
 */
function botRowTabIndex(setAside: boolean): number | undefined {
  return setAside ? -1 : undefined;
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
          tabIndex={botRowTabIndex(setAside)}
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
          {props.unread ? (
            <span
              aria-hidden
              className="absolute start-0 inset-y-1 w-0.5 rounded-full bg-info"
            />
          ) : null}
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
          />
        </div>
      </SidebarRowMenuHost>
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
}): ReactNode {
  const { target, title, setAside, revealed } = props;
  // The row is two lines tall, so in the phone layout its "…" is a
  // finger-sized control of its own, as the panel's other icon controls are.
  const phone = useIsMobileViewport();
  const drawn = props.pressOpensMenu
    ? null
    : {
        size: phone ? ("icon-sm-touch" as const) : rowControlSize(revealed),
        className: cn(
          "transition-opacity",
          revealed
            ? "opacity-100"
            : "opacity-0 group-focus-within/bot:opacity-100 group-hover/bot:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100",
        ),
      };
  return (
    <span
      className={
        setAside || drawn !== null
          ? "absolute end-1.5 top-1/2 flex -translate-y-1/2 items-center"
          : "contents"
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

/**
 * A live bot's archived threads, with Restore for those still archived: what a
 * bot's Restore could not bring back, or what was archived on its own.
 */
function ArchivedThreadsRow(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bot: TaskBotSummary;
  readonly pinKey: string;
}): ReactNode {
  const { epicId, bot } = props;
  const hostId = bot.chat.hostId ?? props.sessionHostId;
  const { store } = useOpenEpicHandle();
  const whole = useEpicStore((state) => state.chatListCoverage === "whole");
  const canRestore = useCanRestoreChats(hostId) && whole;
  const archiveChats = useEpicArchiveChats();
  const restore = useMutation<void, Error, number>({
    mutationKey: epicMutationKeys.restoreBotThreads(),
    meta: {
      taskPanelEpicId: epicId,
      taskPanelRestoreKey: `archived-threads:${bot.chat.id}`,
    },
    mutationFn: async (viewerGeneration) => {
      if (!canContinueGroupedRestore(store.getState(), viewerGeneration))
        return;
      await archiveChats.mutateAsync({
        epicId,
        archived: false,
        chats: bot.archivedThreads.map((thread) =>
          restoreTarget(thread.hostId ?? hostId, thread.id),
        ),
      });
    },
  });
  const pending =
    use(PendingRestoresContext).has(props.pinKey) || restore.isPending;
  useVirtualRowPin(props.pinKey, pending);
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
            restore.mutate(currentViewerGeneration());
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
  readonly bot: TaskChatRow;
  readonly thread: TaskThreadSummary;
  readonly unread: boolean;
  /** Its elbow and place under its parent ({@link threadElbowClass}). */
  readonly elbow: string;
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
  const menuRoom = useThreadRowMenuRoom(inDrawer);
  const external = useEpicStore((state) =>
    thread.chat.hostId !== null &&
    Object.hasOwn(state.chats.byId, thread.chat.id) &&
    state.chats.byId[thread.chat.id].hostId === thread.chat.hostId &&
    state.chats.byId[thread.chat.id].userId === thread.chat.userId
      ? (state.chats.byId[thread.chat.id].external ?? null)
      : null,
  );
  const externalMark =
    external === null ? null : (
      <ExternalProviderMark provider={external.provider} />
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
      </button>
    </ManagedThreadRow>
  );
}

/**
 * A thread row's own marks (including its worker subtree): working dots or
 * background-waiting clock, needs-you dot or failed icon. An unread reply is
 * the row's bold name, not a mark.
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
        <TooltipWrapper
          label="Waiting"
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <span data-testid="thread-waiting-glyph" className="flex shrink-0">
            <StatusGlyph
              status="background"
              className="size-3.5"
              testId={undefined}
              label="Waiting"
            />
          </span>
        </TooltipWrapper>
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
    </button>
  );
}

/**
 * An archived thread, listed under its bot while the panel shows what was
 * archived, drawn as an archived bot is: muted, and opening nothing. Its menu
 * is a thread's own (Unarchive and Delete among it).
 */
function ArchivedThreadRow(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bot: TaskChatRow;
  readonly thread: TaskChatRow;
  readonly first: boolean;
}): ReactNode {
  const { thread } = props;
  const title = useThreadDisplayTitle(thread);
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const menuRoom = useThreadRowMenuRoom(inDrawer);
  const powers = useChatRowPowers(thread.id, thread.hostId);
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
        <Archive aria-label="Archived" className="size-3.5 shrink-0" />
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
      className={threadElbowClass(props.first)}
    >
      <div
        data-testid="task-panel-archived-thread-row"
        data-chat-id={thread.id}
        className={cn(THREAD_ROW_BODY_CLASS, menuRoom, "text-muted-foreground")}
      >
        <Archive aria-label="Archived" className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 wrap-anywhere">{title}</span>
        <NotificationWatch
          surface="indicator"
          epicId={props.epicId}
          chatId={thread.id}
          hostId={thread.hostId}
        />
      </div>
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
 * Room at a thread row's end for its "…", while the "…" shows: always in the
 * phone's drawer with a mouse, never on touch, which draws none.
 */
function useThreadRowMenuRoom(inDrawer: boolean): string | null {
  if (useRowPressOpensMenu()) return null;
  return cn(
    "group-hover/tree-item:pe-8 group-focus-within/tree-item:pe-8",
    inDrawer && "pe-10",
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
 * what it is doing, then Needs you and Failed where they hold. Plain text,
 * so a press anywhere on it opens the bot as the row does.
 */
function TaskBotRowLine(props: {
  readonly unread: boolean;
  readonly bot: TaskBotSummary;
  readonly epicId: string;
  readonly powers: ChatPowers;
}): ReactNode {
  const { bot, powers } = props;
  const state = useBotRowState(props.epicId, bot);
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
      // The marks are laid out above the name's overlay, which covers the
      // row; they let every press and hover through to it, so a press on
      // the state opens the bot and the row's own tooltip says what it asks.
      // The chip fits in the row's bottom padding without changing its height.
      className={cn("pointer-events-none", bot.state.failed && "h-5 -mb-1")}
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
