import {
  SidebarChatSharingContext,
  useChatSharingValue,
} from "@/components/epic-canvas/sidebar/chat-row-actions";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useMutation, type Mutation } from "@tanstack/react-query";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import { Archive, ChevronDown, ChevronRight, Lock, Plus } from "lucide-react";
import {
  FailedMark,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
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
import { OverlayAnchorHoldContext } from "@/components/ui/overlay-anchor-hold";
import {
  usePinnedRowKeys,
  useVirtualRowPin,
} from "@/components/task-bots/task-panel/task-panel-virtual-row-pins";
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
import {
  readRecordWriteServingHostId,
  useRecordWriteServingHostId,
} from "@/hooks/epic/use-epic-record-mutation-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import {
  readHostMethodSupport,
  useHostSupportsMethod,
} from "@/hooks/host/use-host-supports-method";
import { openThread } from "@/lib/bots-in-tasks";
import {
  CHAT_POWERS_ROW_LINE,
  setAsideReportContext,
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
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { chatActivityIndicator } from "@/stores/chats/chat-run-activity";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { useNewTaskHandoff } from "@/stores/epics/use-new-task-handoff";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useActiveLeftPanelId,
  useChatArchiveVisibility,
} from "@/stores/epics/left-panel-store";
import { useSidebarNodeRevealRequest } from "@/stores/epics/sidebar-node-reveal-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  useTaskPanelStore,
  useTaskThreadFilter,
  type TaskThreadFilter,
} from "@/stores/task-bots/task-panel-store";
import { useEpicStore, useMaybeEpicStore } from "@/hooks/use-epic-store";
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
  PanelEmpty,
  PanelIconButton,
  PanelListHeading,
  PanelNeedsYouDot,
} from "./task-panel-parts";
import {
  botActivityParts,
  needsYouAsk,
  inMyThreads,
  threadUnread,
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
import { TeammateBotRow } from "./task-panel-teammate-rows";
import { BotsListFilter } from "./task-panel-bots-filter";
import { useArchivedTaskBots, useChatInFrontOnCanvas } from "./use-task-bots";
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
import { TaskBotsSearchingContext } from "./task-rail-context";
import { TeammateTaskBotsContext } from "./use-teammate-task-bots";
import { ManagedThreadRow } from "./thread-row-manage";
import { BotRowMenuContent, type BotRowMenuTarget } from "./bot-row-menu";
import { useThreadDisplayTitle } from "./use-thread-display-title";
import { usePanelSetAside } from "./use-panel-set-aside";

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
  return (
    <SidebarChatSharingContext.Provider value={chatSharing}>
      <FrontBotContext value={frontBotId}>
        <BotsTabBody {...body} />
      </FrontBotContext>
    </SidebarChatSharingContext.Provider>
  );
}

/**
 * The bot whose tab is in front in the task's bots pane, read by the rows
 * drawn rather than built into every row, so bringing another chat to the
 * front redraws the rows that show it and leaves the list as it was.
 */
const FrontBotContext = createContext<string | null>(null);

/** The task's Restores still running, by row key, read by the rows drawn. */
const PendingRestoresContext = createContext<ReadonlySet<string>>(new Set());

/**
 * Each bot with the threads the person started nested under it, and removed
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
  const [query, setQuery] = useState("");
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
  const viewerId = useThreadReadStore((state) => state.viewerId);
  const showArchived =
    useChatArchiveVisibility(props.epicId) !==
    CHAT_ARCHIVE_VISIBILITY.Unarchived;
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
      showArchived,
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
          count={props.bots.length}
        />
      )}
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
    readonly revealActive: boolean;
    readonly archivePages: ArchivePages;
    readonly viewerId: string | null;
    readonly showArchived: boolean;
    readonly coverage: BotListCoverage;
    readonly archived: readonly ArchivedTaskBot[];
  },
): ReactNode {
  const { epicId, tabId } = props;
  const isSetAside = usePanelSetAside();
  const reportAvailable = useDesktopDialogStore(
    (state) => state.reportIssueAvailable,
  );
  const pendingRestores = usePendingRestores(epicId);
  const { viewerId, showArchived, archived, archivePages } = props;
  const teammateBots = use(TeammateTaskBotsContext);
  const open = useOpenCloudTaskChat(epicId);

  const threadFilter = useTaskThreadFilter(tabId);
  const loaded = useEpicSnapshotLoaded();
  const whole = props.coverage === "whole";
  const canEdit = isEditableRole(useEpicPermissionRole()) && whole;
  const sessionHostId = useEpicSessionHostId();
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
        epicId,
        tabId,
        sessionHostId: props.sessionHostId,
        pages,
        held,
        bots: props.bots,
        previews: entries,
        appendPreviews,
        viewerId,
        threadFilter,
        showArchived: showArchived && whole,
      }),
    [
      epicId,
      tabId,
      props.sessionHostId,
      pages,
      props.bots,
      entries,
      appendPreviews,
      viewerId,
      threadFilter,
      showArchived,
      whole,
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
  const empty = props.bots.length === 0 && !loaded;
  // A teammate's threads are listed under All threads only: the person
  // started none of them.
  const teammateRows = useMemo(
    () =>
      teammateBots.flatMap((bot): PanelVirtualRow[] => {
        const threads = threadFilter === "all" ? bot.threads : [];
        return [
          {
            key: `teammate:${bot.key}`,
            nodeId: null,
            estimate: 48,
            content: <TeammateBotRow epicId={epicId} bot={bot} open={open} />,
          },
          ...threads.map((thread, index): PanelVirtualRow => ({
            key: `teammate-thread:${bot.key}:${thread.identity.chatId}`,
            nodeId: null,
            estimate: 29,
            content: (
              <div
                className={cn(
                  "ms-5.5 me-1.5",
                  index > 0 && "pt-px",
                  index === threads.length - 1 && "mb-1",
                )}
              >
                <TeammateBotThreadRow
                  epicId={epicId}
                  chat={thread}
                  first={index === 0}
                  open={open}
                />
              </div>
            ),
          })),
        ];
      }),
    [epicId, open, teammateBots, threadFilter],
  );
  const awaitingArchive = showArchived && props.coverage === "pending";
  const rows = useMemo(
    () => [
      ...(empty ? [EMPTY_BOTS_ROW] : []),
      ...live.rows,
      ...teammateRows,
      ...(awaitingArchive ? [LOADING_ARCHIVE_ROW] : []),
      ...removed.rows,
    ],
    [empty, live, removed, teammateRows, awaitingArchive],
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
        />
      </PendingRestoresContext>
    </ThreadPagesContext>
  );
}

/**
 * A run of the list's rows, with what focusing them reads: the chat each row
 * that stands for one opens, and the host each Restore row restores on.
 */
interface RowSection {
  readonly parents: ReadonlyMap<string, PreviewDemand>;
  readonly rows: ReadonlyArray<PanelVirtualRow>;
  readonly focusChats: ReadonlyMap<string, TaskChatRow>;
  readonly restoreHosts: ReadonlyMap<string, string>;
  /** The hosts of `restoreHosts`, each once. */
  readonly restoreHostIds: ReadonlyArray<string>;
}

const NO_SECTION: RowSection = {
  parents: new Map(),
  rows: [],
  focusChats: new Map(),
  restoreHosts: new Map(),
  restoreHostIds: [],
};

const EMPTY_BOTS_ROW: PanelVirtualRow = {
  key: "empty:bots",
  nodeId: null,
  estimate: 28,
  content: <PanelEmpty text={null} action={null} />,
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

// A page changes which rows are present. Cache the row content on the
// underlying record so the other groups keep their elements across pages.
function rowCache<Key extends object, Value>() {
  const cache = new WeakMap<
    Key,
    { inputs: readonly unknown[]; value: Value }
  >();
  return (key: Key, inputs: readonly unknown[], build: () => Value): Value => {
    const cached = cache.get(key);
    if (
      cached !== undefined &&
      inputs.every((input, index) => Object.is(input, cached.inputs[index]))
    )
      return cached.value;
    const value = build();
    cache.set(key, { inputs, value });
    return value;
  };
}

const liveRows = rowCache<
  TaskBotSummary,
  {
    readonly rows: readonly PanelVirtualRow[];
    readonly focusChats: ReadonlyMap<string, TaskChatRow>;
  }
>();
const archivedFooter = rowCache<TaskBotSummary, PanelVirtualRow>();
const archivedRoot = rowCache<ArchivedTaskBot, PanelVirtualRow>();
const archivedThread = rowCache<TaskChatRow, PanelVirtualRow>();
const moreThreadsRow = rowCache<TaskChatRow, PanelVirtualRow>();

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
      archivedThread(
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
      moreThreadsRow(bot, [id, next.id], () => ({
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

/**
 * The task's bots, each with its threads under it: those the person started
 * under My threads, every one under All threads. Every bot is listed either
 * way, since its row is where a thread is started.
 */
function liveBotSection(
  input: RowPlace & {
    readonly bots: ReadonlyArray<TaskBotSummary>;
    readonly viewerId: string | null;
    readonly threadFilter: TaskThreadFilter;
    readonly previews: ReadonlyMap<string, ThreadPreview> | undefined;
    readonly appendPreviews: AppendPreviewRows;
    readonly showArchived: boolean;
    readonly pages: ThreadPages;
    readonly held: ReadonlySet<string>;
  },
): RowSection {
  const { bots, viewerId, threadFilter, showArchived } = input;
  const section = newSection();
  for (const bot of bots) {
    const parent = input.previews ? previewParent(bot.chat) : null;
    const preview = parent
      ? input.previews?.get(previewParentKey(parent))
      : undefined;
    const hasArchived = input.previews
      ? Boolean(preview?.layout.threads)
      : showArchived && bot.archivedThreadIds.length > 0;
    const base = liveRows(
      bot,
      [
        input.epicId,
        input.tabId,
        input.sessionHostId,
        viewerId,
        threadFilter,
        hasArchived,
      ],
      () => {
        const rows: PanelVirtualRow[] = [];
        const focusChats = new Map<string, TaskChatRow>([
          [`bot:${bot.chat.id}`, bot.chat],
        ]);
        const threads = newestStartedFirst(
          threadFilter === "all"
            ? bot.threads
            : bot.threads.filter((thread) => inMyThreads(thread, viewerId)),
        );
        const shown = threads.map((thread) =>
          taskChatIdentity(thread.chat, input.sessionHostId),
        );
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
              thread={null}
              first={false}
              last={threads.length === 0}
              hasArchived={hasArchived}
            />
          ),
        });
        threads.forEach((thread, index) => {
          focusChats.set(`thread:${thread.chat.id}`, thread.chat);
          rows.push({
            key: `thread:${thread.chat.id}`,
            nodeId: thread.chat.id,
            estimate: 29,
            content: (
              <TaskBotFlatRow
                epicId={input.epicId}
                tabId={input.tabId}
                sessionHostId={input.sessionHostId}
                bot={bot}
                threads={shown}
                thread={thread}
                first={index === 0}
                last={index === threads.length - 1}
                hasArchived={hasArchived}
              />
            ),
          });
        });
        return { rows, focusChats };
      },
    );
    for (const row of base.rows) section.rows.push(row);
    for (const [key, chat] of base.focusChats)
      section.focusChats.set(key, chat);
    if (input.previews) {
      if (parent) {
        const start = section.rows.length - base.rows.length;
        if (preview)
          input.appendPreviews(section.rows, parent, bot.chat.title, preview);
        // Only the header and the last displayed live thread initiate a
        // preview. A mounted continuation or preview keeps its group alive.
        section.parents.set(base.rows[0].key, parent);
        for (let i = start + base.rows.length - 1; i < section.rows.length; i++)
          section.parents.set(section.rows[i].key, parent);
      }
      continue;
    }
    if (!hasArchived) continue;
    pushArchivedThreads(section, input, {
      bot: bot.chat,
      threads: bot.archivedThreads,
      afterLiveBot: true,
    });
    const pinKey = `archived-threads:${bot.chat.id}`;
    section.restoreHosts.set(pinKey, bot.chat.hostId ?? input.sessionHostId);
    section.rows.push(
      archivedFooter(bot, [input.epicId, input.sessionHostId], () => ({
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
      })),
    );
  }
  return {
    ...section,
    restoreHostIds: [...new Set(section.restoreHosts.values())],
  };
}

const previewRoot = rowCache<ArchivedBotPreviewRow, PanelVirtualRow>();

function previewBotSection(
  roots: BotPreview,
  entries: ReadonlyMap<string, ThreadPreview>,
  append: AppendPreviewRows,
): RowSection {
  const section = newSection();
  for (const root of roots.rows) {
    const id = previewParentKey(root);
    const group = `preview-root:${id}`;
    const expanded = roots.expanded.has(root);
    const start = section.rows.length;
    const { toggle } = roots;
    section.rows.push(
      previewRoot(root, [expanded, toggle], () => ({
        key: root.archivedThreadCount ? group : `empty:${group}`,
        nodeId: null,
        estimate: 48,
        content: (
          <ArchivedBotSummary
            onToggle={() => toggle(root)}
            expanded={expanded}
            chatId={root.chatId}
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
): RowSection {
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
      archivedRoot(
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
  return {
    ...section,
    restoreHostIds: [...new Set(section.restoreHosts.values())],
  };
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
  const addBot = addBotAction;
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
                const focused = addBot(props.epicId);
                if (focused && closeDrawer !== null) closeDrawer();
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
      const target = (chatId: string) => restoreTarget(hostId, chatId);
      const [restored] = await archiveChats.mutateAsync({
        epicId,
        archived: false,
        chats: [target(bot.chat.id)],
      });
      if (restored.status !== "fulfilled" || !canContinue()) return;
      if (bot.threadIds.length > 0) {
        await archiveChats.mutateAsync({
          epicId,
          archived: false,
          chats: bot.threadIds.map(target),
        });
      }
      if (bot.agents.length > 0 && canContinue()) {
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
      title={bot.chat.title}
      appearance={bot.chat.appearance ?? null}
      threads={bot.threadIds.length}
      action={action}
    />
  );
}

function ArchivedBotSummary(props: {
  readonly onToggle: () => void;
  readonly expanded: boolean;
  readonly chatId: string;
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
      <BotMascot chatId={chatId} appearance={appearance} size="sm" />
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

function TaskBotFlatRow(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly sessionHostId: string;
  readonly bot: TaskBotSummary;
  /** The threads listed under the bot, as their rows stand for them. */
  readonly threads: ReadonlyArray<ChatIdentity>;
  readonly thread: TaskThreadSummary | null;
  readonly first: boolean;
  readonly last: boolean;
  readonly hasArchived: boolean;
}): ReactNode {
  const { bot, thread } = props;
  const front = use(FrontBotContext) === bot.chat.id;
  const unread = useThreadReadStore(
    (state) =>
      thread !== null && threadUnread({ byChatId: state.byChatId }, thread),
  );
  const threadInFront = useChatInFrontOnCanvas(props.threads);
  const revealed = useTaskPanelDrawerClose() !== null;
  const grouped = props.threads.length > 0 && (front || threadInFront);
  const filled: boolean = front && !grouped;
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
          unread={unread}
          first={props.first}
        />
      </div>
    </div>
  );
}

/**
 * The bot's own row: its mascot, name and state, with its "…" at the end, and
 * the same menu on a right-click or a long press (`BotRowMenuContent`), as a
 * thread row has its own. The name is the row's one open control, and its
 * overlay covers the whole row, so a press anywhere that is not another
 * control opens the bot. Every other control comes after the name and is
 * positioned, so it paints above that overlay and keeps its own press.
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
  /** Whether the row draws the in-front fill itself, outside a filled block. */
  readonly filled: boolean;
  readonly startsThreads: boolean;
  readonly revealed: boolean;
}): ReactNode {
  const { epicId, bot, startsThreads, revealed } = props;
  const title = displayTitle(bot.chat.title, "bot");
  const holdAnchor = use(OverlayAnchorHoldContext);
  const powers = useChatRowPowers(bot.chat.id, bot.chat.hostId);
  const setAside = powers === "set-aside";
  // As a thread row's "…": always shown to a finger and in the phone's drawer.
  const touch = useCoarsePointer() || revealed;
  // The row is two lines tall, so in the phone layout its "…" is a
  // finger-sized control of its own, as the panel's other icon controls are.
  const phone = useIsMobileViewport();
  // A set-aside row offers Report and nothing else, so it is always shown.
  const controlsShown = touch || setAside;
  const menuRow = useRef<HTMLDivElement | null>(null);
  const bindMenuRow = useCallback((element: HTMLDivElement | null) => {
    menuRow.current = element;
  }, []);
  const menuTarget: BotRowMenuTarget = {
    epicId,
    sessionHostId: props.sessionHostId,
    bot: bot.chat,
    // A thread is started only under a chat a person may write to, as its
    // message box says: not while it is being updated, could not be checked,
    // or is not answered for yet. Its computer refuses one anyway.
    offersThread: startsThreads && powers === "full",
    opener: () =>
      menuRow.current?.querySelector<HTMLElement>("[data-row-menu-trigger]") ??
      null,
    holdAnchor,
  };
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
    // As its title button: a set-aside bot shows none, and `openBotTab`
    // opens nothing for a bot the host is still moving.
    opens: !setAside && !bot.chat.pendingMove,
  });
  return (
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
      className="min-w-0 [-webkit-touch-callout:none]"
    >
      <div
        ref={dragRef}
        onPointerDown={onPointerDown}
        data-testid="task-panel-bot-row"
        tabIndex={powers === "set-aside" ? -1 : undefined}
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
            botControlsInset(controlsShown, revealed),
          )}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {powers === "set-aside" ? (
              <span className="min-w-0 truncate text-ui-sm text-foreground">
                {title}
              </span>
            ) : (
              <NeedsYouRowTooltip label={needsYouLabel(bot.state, powers)}>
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
              </NeedsYouRowTooltip>
            )}
          </div>
          <TaskBotRowLine epicId={epicId} bot={bot} powers={powers} />
        </div>
        {/* Shown by opacity, never by display: a dialog its menu opens gives
            focus back to the "…" on close, which a hidden "…" cannot take. */}
        <span
          className="absolute end-1.5 top-1/2 flex -translate-y-1/2 items-center"
          onPointerDown={stopRowDrag}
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
              target={menuTarget}
              render={(entries) => (
                <SidebarRowMoreMenu
                  nodeId={bot.chat.id}
                  label={`Bot actions for ${title}`}
                  size={phone ? "icon-sm-touch" : rowControlSize(touch)}
                  entries={entries}
                  className={cn(
                    "transition-opacity",
                    touch
                      ? "opacity-100"
                      : "opacity-0 group-focus-within/bot:opacity-100 group-hover/bot:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100",
                  )}
                />
              )}
            />
          )}
        </span>
      </div>
    </SidebarRowMenuHost>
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
        chats: bot.archivedThreadIds.map((chatId) =>
          restoreTarget(hostId, chatId),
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
  const inFront = useChatInFrontOnCanvas([
    taskChatIdentity(thread.chat, props.sessionHostId),
  ]);
  const powers = useChatRowPowers(thread.chat.id, thread.chat.hostId);
  const inDrawer = useTaskPanelDrawerClose() !== null;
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
        data-testid="task-panel-thread-row"
        data-chat-powers={powers}
        className={cn(
          THREAD_ROW_ELBOW_CLASS,
          props.first && THREAD_FIRST_CLASS,
          THREAD_ROW_BODY_CLASS,
          "text-foreground/75",
          cursorClass,
          isDragging && "opacity-60",
        )}
      >
        <ThreadMark className="size-3.5" />
        <Lock className="size-3 shrink-0" aria-hidden />
        {externalMark}
        <ThreadRowTitle title={title} powers={powers} shown={inDrawer} />
        <span className="contents" onPointerDown={stopRowDrag}>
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
      className={cn(THREAD_ROW_ELBOW_CLASS, props.first && THREAD_FIRST_CLASS)}
    >
      <button
        ref={dragRef}
        onPointerDown={onPointerDown}
        type="button"
        data-testid="task-panel-thread-row"
        data-chat-powers={powers}
        data-sidebar-node-id={thread.chat.id}
        className={cn(
          THREAD_ROW_BODY_CLASS,
          THREAD_ROW_MENU_ROOM_CLASS,
          inDrawer && "pe-10",
          "hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50",
          SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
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
        {externalMark}
        <ThreadRowTitle title={title} powers={powers} shown={inDrawer} />
        {thread.state.activity === "idle" ? null : <WorkingDots />}
        {thread.state.needsYou === null ? null : <PanelNeedsYouDot />}
        {thread.state.failed ? (
          <FailedMark glyph glyphTestId="thread-failed-glyph" />
        ) : null}
      </button>
    </ManagedThreadRow>
  );
}

/**
 * A teammate's thread, under their bot while All threads is on: read-only, as
 * their bot is, so it carries the lock and opens their published copy beside
 * the task. Why it is read-only is read out, and shown in the phone's drawer.
 */
function TeammateBotThreadRow(props: {
  readonly epicId: string;
  readonly chat: CloudChatSummaryV13;
  readonly first: boolean;
  readonly open: (
    chat: CloudChatSummaryV13,
    name: string,
    pane: CloudChatPane,
  ) => void;
}): ReactNode {
  const { chat } = props;
  const title = chat.title ?? "";
  const line = useTeammateChatLine(props.epicId, chat);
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
        THREAD_ROW_ELBOW_CLASS,
        props.first && THREAD_FIRST_CLASS,
        THREAD_ROW_BODY_CLASS,
        "w-full text-foreground/75 hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50",
        inFront && "bg-foreground/6",
      )}
      onClick={() => {
        props.open(chat, title, "side");
      }}
    >
      <ThreadMark className="size-3.5" />
      <Lock className="size-3 shrink-0" aria-hidden />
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
  const title = useThreadDisplayTitle({
    epicId: props.epicId,
    thread,
    bot: props.bot,
    sessionHostId: props.sessionHostId,
  });
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const powers = useChatRowPowers(thread.id, thread.hostId);
  // Set aside: Report is all it offers, archived or not, as a live row.
  if (powers === "set-aside") {
    return (
      <div
        data-testid="task-panel-archived-thread-row"
        data-chat-id={thread.id}
        data-chat-powers={powers}
        className={cn(
          THREAD_ROW_ELBOW_CLASS,
          props.first && THREAD_FIRST_CLASS,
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
      className={cn(THREAD_ROW_ELBOW_CLASS, props.first && THREAD_FIRST_CLASS)}
    >
      <div
        data-testid="task-panel-archived-thread-row"
        data-chat-id={thread.id}
        className={cn(
          THREAD_ROW_BODY_CLASS,
          THREAD_ROW_MENU_ROOM_CLASS,
          inDrawer && "pe-10",
          "text-muted-foreground",
        )}
      >
        <Archive aria-label="Archived" className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 wrap-anywhere">{title}</span>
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
 * A thread row's place under its bot, with the elbow from the bot down to it:
 * the first one starts at the bot's row, each later one runs on from the
 * thread above. On the row's outermost element, which is its list's child.
 */
const THREAD_ROW_ELBOW_CLASS =
  "relative ms-3 before:pointer-events-none before:absolute before:-start-3 before:-top-4 before:h-[calc(50%+1rem)] before:w-2.25 before:rounded-es-md before:border-s-[1.5px] before:border-b-[1.5px] before:border-border";
const THREAD_FIRST_CLASS = "before:-top-0.75 before:h-[calc(50%+0.1875rem)]";

/** A thread row's box. */
const THREAD_ROW_BODY_CLASS =
  "flex min-h-7 min-w-0 flex-1 pointer-coarse:min-h-[44px] items-center gap-2 rounded-md px-2 py-0.5 text-start text-ui-xs outline-none";

/** Room at the row's end for its "…", while the "…" shows. */
const THREAD_ROW_MENU_ROOM_CLASS =
  "pointer-coarse:pe-10 group-hover/tree-item:pe-8 group-focus-within/tree-item:pe-8";

const subscribeToNothing = () => () => undefined;

/** The bot record can arrive before the chat, and the chat before the
 * task's activity feed. Use the same turn as the message box in that gap. */
function useBotRowState(epicId: string, bot: TaskBotSummary): TaskBotState {
  const { chat, state } = bot;
  const opening = useNewTaskHandoff(epicId);
  const handle = useExistingChatSessionHandle(epicId, chat.id, chat.hostId);
  const inTurn = useSyncExternalStore(
    handle?.store.subscribe ?? subscribeToNothing,
    () =>
      handle !== null &&
      chatActivityIndicator(handle.store.getState()) === "turn",
  );
  const firstMessage =
    opening?.chatId === chat.id && opening.hostId === chat.hostId;
  if (
    state.activity !== "idle" ||
    state.needsYou !== null ||
    state.failed ||
    !chat.ownedByViewer ||
    !(firstMessage || inTurn)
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
  readonly bot: TaskBotSummary;
  readonly epicId: string;
  readonly powers: ChatPowers;
}): ReactNode {
  const { bot, powers } = props;
  const state = useBotRowState(props.epicId, bot);
  const now = useSampledNow();
  const byChatId = useThreadReadStore((store) => store.byChatId);
  if (powers !== "full" && !(powers === "unknown" && bot.opening === true))
    return <ChatPowersLine powers={powers} />;
  return (
    <BotStateMarks
      state={state}
      activity={botActivityParts(state, bot.chat, { byChatId }, now)}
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
