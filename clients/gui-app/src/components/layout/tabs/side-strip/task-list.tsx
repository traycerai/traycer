import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import {
  buildHistoryItemsFromTasks,
  EMPTY_LOCAL_HOMED_TASK_IDS,
} from "@/components/home/data/home-page.data";
import { useHistoryOpenItem } from "@/components/epics/use-history-open-item";
import { useCloseTabFlow } from "@/components/layout/dialogs/use-close-tab-flow";
import {
  useIntroDraftListModel,
  useNewConversationTargets,
} from "@/components/task-bots/intro-draft-list";
import { IntroDraftRows } from "@/components/task-bots/intro-draft-rows";
import { NewConversationActionsHost } from "@/components/task-bots/new-conversation-actions-host";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import { Button } from "@/components/ui/button";
import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
  type TaskChatCensus,
} from "@/lib/bots-in-tasks";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import { useActiveEpicHandle } from "@/lib/commands/sources/open/use-active-epic-projection";
import {
  cloudEpicTasksPageIdentity,
  useCloudEpicTasksPagesStore,
} from "@/stores/epics/cloud-epic-tasks-pages-store";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { cn } from "@/lib/utils";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { useOptimisticActivityHistoryItems } from "@/hooks/home/use-optimistic-activity-history-items";
import { useEpicsWorkingCounts } from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  ChatsSlice,
  TerminalAgentsSlice,
} from "@/stores/epics/open-epic/types";
import {
  useActiveEpicId,
  useActiveTabId,
} from "@/stores/epics/canvas/canvas-selectors";
import {
  useLeftPanelStore,
  useMainPanelCollapsed,
} from "@/stores/epics/left-panel-store";
import {
  useSideTabStripStore,
  type TaskListCategoryId,
} from "@/stores/layout/side-tab-strip-store";
import {
  groupNeedsYouByEpic,
  needsYouItemChatId,
  useNeedsYouItems,
  type NeedsYouItem,
} from "@/stores/notifications/needs-you-items";
import { useHeaderTabs } from "@/stores/tabs/use-header-tabs";
import type { HeaderTab } from "@/stores/tabs/types";
import { openNewFactory } from "./open-new-factory";
import {
  SIDE_STRIP_LIST_CLASS,
  SIDE_STRIP_SECTION_HEADER_CLASS,
} from "./side-strip-tokens";
import {
  groupInputFromHistory,
  groupInputFromTask,
  groupTaskList,
  hiddenTaskId,
  taskListEnvironments,
  tickedEnvironmentIds,
  type TaskListCategory,
  type TaskListGroupInput,
  type TaskListSection,
} from "./task-list-grouping";
import { TaskListFoldMark, TaskListRow } from "./task-list-row";
import { TaskHoverCard } from "./task-hover-card";

/**
 * Labels passed to the history projection are unused. The row's own instant
 * is `recentAt` on the task, which does not depend on this clock.
 */
const HISTORY_PROJECTION_NOW_MS = 0;

type EpicHeaderTab = Extract<HeaderTab, { readonly kind: "epic" }>;
const EMPTY_DIRECTORY: readonly [] = [];

/**
 * Every current task, grouped by environment, in the side column.
 * Opening a row goes through the same navigation boundary a history row uses,
 * which activates the task and leaves the previous canvas mounted.
 */
export function TaskList(): ReactNode {
  const tasksQuery = useCloudEpicTasksQuery(LIST_CLOUD_TASKS_REQUEST, {
    enabled: true,
  });
  const environmentsQuery = useEnvironmentListQuery(true);
  const excludedEnvironmentIds = useSideTabStripStore(
    (state) => state.excludedEnvironmentIds,
  );
  const factoriesFolded = useSideTabStripStore(
    (state) => state.factoriesFolded,
  );
  const tasksFolded = useSideTabStripStore((state) => state.tasksFolded);
  const activeEpicId = useActiveEpicId();
  const directory = environmentsQuery.data?.environments ?? EMPTY_DIRECTORY;
  const environments = useMemo(
    () => taskListEnvironments(directory),
    [directory],
  );
  const tickedIds = useMemo(
    () => tickedEnvironmentIds(environments, excludedEnvironmentIds),
    [environments, excludedEnvironmentIds],
  );
  // Archived and deleted tasks leave before the History projection, which
  // has no lifecycle filter, and their ids stay out of the overlay after it.
  const hiddenIds = useMemo(() => {
    const ids = new Set<string>();
    for (const task of tasksQuery.tasks) {
      const id = hiddenTaskId(task);
      if (id !== null) ids.add(id);
    }
    return ids;
  }, [tasksQuery.tasks]);
  const visibleTasks = useMemo(
    () => tasksQuery.tasks.filter((task) => hiddenTaskId(task) === null),
    [tasksQuery.tasks],
  );
  const historyItems = useMemo(
    () =>
      buildHistoryItemsFromTasks(
        visibleTasks,
        HISTORY_PROJECTION_NOW_MS,
        tasksQuery.currentUserId,
        EMPTY_LOCAL_HOMED_TASK_IDS,
      ),
    [tasksQuery.currentUserId, visibleTasks],
  );
  const freshItems = useOptimisticActivityHistoryItems({
    items: historyItems,
    userId: tasksQuery.currentUserId,
    hostId: tasksQuery.hostId,
    enabled: true,
    refreshEnabled: true,
    refreshScope: "task-list",
    refetch: tasksQuery.refetchKeepingPages,
  });
  const rows = useMemo(
    () =>
      listRows({
        tasks: visibleTasks,
        freshItems,
        hiddenIds,
        viewerId: tasksQuery.currentUserId,
      }),
    [freshItems, hiddenIds, tasksQuery.currentUserId, visibleTasks],
  );
  const groupedModel = useMemo(
    () =>
      groupTaskList({
        rows,
        environments,
        viewerId: tasksQuery.currentUserId,
        tickedIds,
        openTaskId: activeEpicId,
      }),
    [activeEpicId, environments, rows, tasksQuery.currentUserId, tickedIds],
  );
  const model = useIntroDraftListModel({
    model: groupedModel,
    environments,
  });
  const newTargets = useNewConversationTargets({
    model: groupedModel,
    environments,
    tickedIds,
  });
  const historyById = useMemo(() => {
    const map = new Map<string, HistoryItem>();
    for (const item of historyItems) map.set(item.epicId, item);
    for (const item of freshItems) map.set(item.epicId, item);
    return map;
  }, [freshItems, historyItems]);
  const openItem = useHistoryOpenItem({
    onSelectEpic: null,
    onOpenItem: null,
  });
  const needsYouItems = useNeedsYouItems();
  const selectedAncestry = useTaskAncestry(useActiveEpicId());
  const needsYouByEpic = useMemo(
    () => needsYouConversationsByEpic(needsYouItems, selectedAncestry),
    [needsYouItems, selectedAncestry],
  );
  const rowIds = useMemo(() => rows.map((row) => row.id), [rows]);
  const workingCounts = useEpicsWorkingCounts(rowIds);
  const workingById = useMemo(() => {
    const map = new Map<string, number>();
    rowIds.forEach((id, index) => {
      map.set(id, workingCounts[index] ?? 0);
    });
    return map;
  }, [rowIds, workingCounts]);
  const headerTabs = useHeaderTabs();
  const closeFlow = useCloseTabFlow();
  const activeTabId = useActiveTabId();
  const recentTabIdByEpic = useEpicCanvasStore(
    (state) => state.mostRecentTabIdByEpicId,
  );
  const epicTabById = useMemo(
    () => epicTabs(headerTabs, activeTabId, recentTabIdByEpic),
    [activeTabId, headerTabs, recentTabIdByEpic],
  );
  const panelCollapsed = useMainPanelCollapsed(activeTabId ?? "");
  const pagingScope = usePagingScope(
    tasksQuery.hostId,
    tasksQuery.currentUserId,
  );
  const onOpen = useCallback(
    (row: TaskListGroupInput) => {
      const item = historyById.get(row.id);
      if (item === undefined) return;
      openItem(item);
    },
    [historyById, openItem],
  );
  const onTogglePanel = useCallback(() => {
    if (activeTabId === null) return;
    useLeftPanelStore.getState().toggleMainCollapsed(activeTabId);
  }, [activeTabId]);
  const foldedFor = (kind: TaskListCategory["kind"]): boolean =>
    kind === "factory" ? factoriesFolded : tasksFolded;
  const notice = listNotice(rows.length, {
    refused: tasksQuery.initialLegRefused && !tasksQuery.presentsCachedPage,
    pending: tasksQuery.firstPagePending,
    failed: tasksQuery.firstPageError !== null,
  });
  return (
    <div
      data-testid="task-list"
      className="no-scrollbar flex min-h-0 flex-[0_1_auto] flex-col overflow-y-auto overscroll-y-contain [-webkit-app-region:no-drag]"
    >
      <div className={SIDE_STRIP_LIST_CLASS.expanded}>
        {model.categories.map((category) => (
          <TaskListCategoryBlock
            key={category.kind}
            category={category}
            moreToLoad={tasksQuery.hasNextPage}
            folded={foldedFor(category.kind)}
            selectedId={activeEpicId}
            needsYouByEpic={needsYouByEpic}
            workingById={workingById}
            epicTabById={epicTabById}
            listHostId={tasksQuery.hostId}
            panelExpanded={activeTabId !== null && !panelCollapsed}
            onToggleFold={() => {
              useSideTabStripStore
                .getState()
                .setCategoryFolded(
                  storeCategoryId(category.kind),
                  !foldedFor(category.kind),
                );
            }}
            onNew={newControlFor(category.kind)}
            onOpen={onOpen}
            onTogglePanel={activeTabId === null ? null : onTogglePanel}
            onClose={(tab) => {
              closeFlow.requestCloseTab(tab);
            }}
          />
        ))}
        {notice === null ? null : (
          <p className="px-2 py-1 text-ui-xs text-muted-foreground">{notice}</p>
        )}
        <LoadMoreSentinel
          scope={pagingScope}
          cursor={tasksQuery.hasNextPage ? tasksQuery.nextCursor : null}
          fetching={tasksQuery.isFetchingNextPage}
          onLoadMore={tasksQuery.fetchNextPage}
        />
      </div>
      {closeFlow.unsyncedDialog}
      <NewConversationActionsHost targets={newTargets} />
    </div>
  );
}

function newControlFor(kind: TaskListCategory["kind"]): () => void {
  return kind === "task" ? startNewTask : openNewFactory;
}

function TaskListCategoryBlock(props: {
  readonly category: TaskListCategory;
  /**
   * More tasks are listed than have loaded, so a group that has rows may have
   * more. The pages mix both groups, so an empty group stays a plain 0.
   */
  readonly moreToLoad: boolean;
  readonly folded: boolean;
  readonly selectedId: string | null;
  readonly needsYouByEpic: ReadonlyMap<string, number>;
  readonly workingById: ReadonlyMap<string, number>;
  readonly epicTabById: ReadonlyMap<string, HeaderTab>;
  /** The computer the list was read from, which serves a task it opens. */
  readonly listHostId: string | null;
  readonly panelExpanded: boolean;
  readonly onToggleFold: () => void;
  readonly onNew: () => void;
  readonly onOpen: (row: TaskListGroupInput) => void;
  readonly onTogglePanel: (() => void) | null;
  readonly onClose: (tab: HeaderTab) => void;
}): ReactNode {
  const selected = selectedRow(props.category, props.selectedId);
  const needsYou = props.category.sections.some((section) =>
    section.rows.some((row) => needsYouCount(props.needsYouByEpic, row.id) > 0),
  );
  const working = props.category.sections.some((section) =>
    section.rows.some((row) => (props.workingById.get(row.id) ?? 0) > 0),
  );
  const name = props.category.kind === "factory" ? "Factories" : "Tasks";
  const showLabel = props.folded
    ? `Show ${name.toLowerCase()}`
    : `Hide ${name.toLowerCase()}`;
  const newLabel =
    props.category.kind === "factory" ? "New factory" : "New task";
  return (
    <section className="flex flex-col">
      <div className="flex items-center">
        <button
          type="button"
          className={cn(SIDE_STRIP_SECTION_HEADER_CLASS, "min-w-0 flex-1")}
          aria-expanded={!props.folded}
          aria-label={showLabel}
          onClick={props.onToggleFold}
        >
          {props.folded ? (
            <ChevronRight className="size-3 shrink-0" aria-hidden />
          ) : (
            <ChevronDown className="size-3 shrink-0" aria-hidden />
          )}
          <span className="truncate">
            {name} {String(props.category.count)}
            {props.moreToLoad && props.category.count > 0 ? "+" : null}
          </span>
          <TaskListFoldMark needsYou={needsYou} working={working} />
        </button>
        <button
          type="button"
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          aria-label={newLabel}
          onClick={props.onNew}
        >
          <Plus className="size-3.5" aria-hidden />
        </button>
      </div>
      {props.folded ? (
        <FoldedSelection
          row={selected}
          panelExpanded={props.panelExpanded}
          needsYouByEpic={props.needsYouByEpic}
          workingById={props.workingById}
          epicTabById={props.epicTabById}
          listHostId={props.listHostId}
          onOpen={props.onOpen}
          onTogglePanel={props.onTogglePanel}
          onClose={props.onClose}
        />
      ) : (
        props.category.sections.map((section) => (
          <TaskListSectionBlock
            key={section.key}
            section={section}
            selectedId={props.selectedId}
            needsYouByEpic={props.needsYouByEpic}
            workingById={props.workingById}
            epicTabById={props.epicTabById}
            listHostId={props.listHostId}
            panelExpanded={props.panelExpanded}
            onOpen={props.onOpen}
            onTogglePanel={props.onTogglePanel}
            onClose={props.onClose}
          />
        ))
      )}
    </section>
  );
}

function FoldedSelection(props: {
  readonly row: TaskListGroupInput | null;
  readonly panelExpanded: boolean;
  readonly needsYouByEpic: ReadonlyMap<string, number>;
  readonly workingById: ReadonlyMap<string, number>;
  readonly epicTabById: ReadonlyMap<string, HeaderTab>;
  /** The computer the list was read from, which serves a task it opens. */
  readonly listHostId: string | null;
  readonly onOpen: (row: TaskListGroupInput) => void;
  readonly onTogglePanel: (() => void) | null;
  readonly onClose: (tab: HeaderTab) => void;
}): ReactNode {
  if (props.row === null) return null;
  return (
    <Row
      row={props.row}
      selected
      panelExpanded={props.panelExpanded}
      needsYouByEpic={props.needsYouByEpic}
      workingById={props.workingById}
      epicTabById={props.epicTabById}
      listHostId={props.listHostId}
      onOpen={props.onOpen}
      onTogglePanel={props.onTogglePanel}
      onClose={props.onClose}
    />
  );
}

function TaskListSectionBlock(props: {
  readonly section: TaskListSection;
  readonly selectedId: string | null;
  readonly needsYouByEpic: ReadonlyMap<string, number>;
  readonly workingById: ReadonlyMap<string, number>;
  readonly epicTabById: ReadonlyMap<string, HeaderTab>;
  /** The computer the list was read from, which serves a task it opens. */
  readonly listHostId: string | null;
  readonly panelExpanded: boolean;
  readonly onOpen: (row: TaskListGroupInput) => void;
  readonly onTogglePanel: (() => void) | null;
  readonly onClose: (tab: HeaderTab) => void;
}): ReactNode {
  return (
    <div className="flex flex-col">
      {props.section.heading === null ? null : (
        <div className="flex h-6 items-center gap-1.5 px-2 text-ui-xs text-muted-foreground">
          {props.section.dotClass === null ? null : (
            <span
              aria-hidden
              className={cn(
                "size-2 shrink-0 rounded-full",
                props.section.dotClass,
              )}
            />
          )}
          <span className="truncate">{props.section.heading}</span>
        </div>
      )}
      <IntroDraftRows sectionKey={props.section.key} at="start" />
      {props.section.rows.map((row) => (
        <Row
          key={row.id}
          row={row}
          selected={row.id === props.selectedId}
          panelExpanded={props.panelExpanded}
          needsYouByEpic={props.needsYouByEpic}
          workingById={props.workingById}
          epicTabById={props.epicTabById}
          listHostId={props.listHostId}
          onOpen={props.onOpen}
          onTogglePanel={props.onTogglePanel}
          onClose={props.onClose}
        />
      ))}
      <IntroDraftRows sectionKey={props.section.key} at="end" />
    </div>
  );
}

function Row(props: {
  readonly row: TaskListGroupInput;
  readonly selected: boolean;
  readonly panelExpanded: boolean;
  readonly needsYouByEpic: ReadonlyMap<string, number>;
  readonly workingById: ReadonlyMap<string, number>;
  readonly epicTabById: ReadonlyMap<string, HeaderTab>;
  /** The computer the list was read from, which serves a task it opens. */
  readonly listHostId: string | null;
  readonly onOpen: (row: TaskListGroupInput) => void;
  readonly onTogglePanel: (() => void) | null;
  readonly onClose: (tab: HeaderTab) => void;
}): ReactNode {
  const tab = props.epicTabById.get(props.row.id) ?? null;
  const open = (): void => {
    props.onOpen(props.row);
  };
  return (
    <TaskListRow
      row={props.row}
      selected={props.selected}
      needsYouCount={needsYouCount(props.needsYouByEpic, props.row.id)}
      workingCount={props.workingById.get(props.row.id) ?? 0}
      panelExpanded={props.selected ? props.panelExpanded : false}
      onOpen={open}
      onTogglePanel={props.selected ? props.onTogglePanel : null}
      onClose={
        tab === null
          ? null
          : () => {
              props.onClose(tab);
            }
      }
      card={
        <TaskHoverCard
          task={{
            id: props.row.id,
            title: props.row.title,
            onOpen: open,
            servingHostId: props.listHostId,
          }}
        />
      }
    />
  );
}

/**
 * Which run of the list's pages a cursor belongs to: its paging identity and
 * generation. A first-page refresh that drops the loaded pages starts a new
 * generation; one that keeps them does not.
 */
function usePagingScope(hostId: string | null, userId: string | null): string {
  const identity =
    hostId === null || userId === null
      ? null
      : cloudEpicTasksPageIdentity(hostId, userId, LIST_CLOUD_TASKS_REQUEST);
  const generation = useCloudEpicTasksPagesStore((state) =>
    identity === null ? 0 : (state.generationByIdentity[identity] ?? 0),
  );
  return `${identity ?? ""}#${String(generation)}`;
}

/**
 * Loads the next page while the end of the list is in view. Each cursor is
 * requested once per paging scope: a page that fails leaves the same cursor,
 * which then waits for the person's Retry instead of being requested again.
 * A new scope has attempted nothing yet, even at the same cursor.
 */
function LoadMoreSentinel(props: {
  readonly scope: string;
  /** The next page's cursor, or `null` when no next page may load. */
  readonly cursor: string | null;
  readonly fetching: boolean;
  readonly onLoadMore: () => void;
}): ReactNode {
  const ref = useRef<HTMLDivElement | null>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const [attempted, setAttempted] = useState<string | null>(null);
  const { scope, cursor, fetching, onLoadMore } = props;
  const attemptKey = cursor === null ? null : `${scope}|${cursor}`;
  const loadInView = useEffectEvent((inView: boolean) => {
    if (!inView || attemptKey === null || fetching) return;
    if (attemptKey === attempted) return;
    setAttempted(attemptKey);
    onLoadMore();
  });
  useEffect(() => {
    const node = ref.current;
    if (node === null) return undefined;
    const observer = new IntersectionObserver((entries) => {
      loadInView(entries.some((entry) => entry.isIntersecting));
    });
    observer.observe(node);
    observerRef.current = observer;
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, []);
  // A page that lands while the end stays in view never crosses the edge, so
  // the observer is asked again for where the end is now.
  useEffect(() => {
    const node = ref.current;
    const observer = observerRef.current;
    if (node === null || observer === null || fetching || cursor === null) {
      return;
    }
    observer.unobserve(node);
    observer.observe(node);
  }, [attemptKey, cursor, fetching]);
  const failed = attemptKey !== null && !fetching && attemptKey === attempted;
  return (
    <div ref={ref} className="flex min-h-px w-full flex-col">
      {failed ? (
        <p className="flex items-center gap-1.5 px-2 py-1 text-ui-xs text-muted-foreground">
          Couldn't load more tasks.
          <Button
            type="button"
            variant="link"
            size="inline-xs"
            onClick={onLoadMore}
          >
            Retry
          </Button>
        </p>
      ) : null}
    </div>
  );
}

function listRows(input: {
  readonly tasks: readonly ListTaskLight[];
  readonly freshItems: readonly HistoryItem[];
  readonly hiddenIds: ReadonlySet<string>;
  readonly viewerId: string | null;
}): readonly TaskListGroupInput[] {
  const { freshItems, hiddenIds, viewerId } = input;
  const fromTasks = new Map<string, TaskListGroupInput>();
  for (const task of input.tasks) {
    const row = groupInputFromTask(task);
    if (row === null) continue;
    fromTasks.set(row.id, row);
  }
  const seen = new Set<string>();
  const ordered: TaskListGroupInput[] = [];
  for (const item of freshItems) {
    if (seen.has(item.epicId) || hiddenIds.has(item.epicId)) continue;
    seen.add(item.epicId);
    const known = fromTasks.get(item.epicId);
    ordered.push(known ?? groupInputFromHistory(item, viewerId));
  }
  for (const [id, row] of fromTasks) {
    if (!seen.has(id)) ordered.push(row);
  }
  return ordered;
}

/**
 * The tab a task's row closes, when several show the task: the selected one,
 * else the task's most recent, else the first, as activating the row picks.
 */
function epicTabs(
  tabs: readonly HeaderTab[],
  activeTabId: string | null,
  recentTabIdByEpic: Readonly<Record<string, string | undefined>>,
): ReadonlyMap<string, HeaderTab> {
  const rank = (tab: EpicHeaderTab): number => {
    if (tab.id === activeTabId) return 0;
    if (recentTabIdByEpic[tab.epicId] === tab.id) return 1;
    return 2;
  };
  const map = new Map<string, EpicHeaderTab>();
  for (const tab of tabs) {
    if (tab.kind !== "epic") continue;
    const current = map.get(tab.epicId);
    if (current === undefined || rank(tab) < rank(current)) {
      map.set(tab.epicId, tab);
    }
  }
  return map;
}

function selectedRow(
  category: TaskListCategory,
  selectedId: string | null,
): TaskListGroupInput | null {
  if (selectedId === null) return null;
  for (const section of category.sections) {
    const row = section.rows.find((entry) => entry.id === selectedId);
    if (row !== undefined) return row;
  }
  return null;
}

function needsYouCount(
  byEpic: ReadonlyMap<string, number>,
  id: string,
): number {
  return byEpic.get(id) ?? 0;
}

/** A task's chats and terminal agents: what a request's conversation is found from. */
interface TaskAncestry {
  readonly epicId: string;
  readonly chats: ChatsSlice;
  readonly terminalAgents: TerminalAgentsSlice;
}

/** The selected task's ancestry, kept current as its chats and agents change. */
function useTaskAncestry(epicId: string | null): TaskAncestry | null {
  const handle = useActiveEpicHandle(epicId);
  const subscribe = useCallback(
    (onChange: () => void): (() => void) =>
      handle === null ? () => undefined : handle.store.subscribe(onChange),
    [handle],
  );
  const chats = useSyncExternalStore(
    subscribe,
    () => handle?.store.getState().chats ?? null,
    () => null,
  );
  const terminalAgents = useSyncExternalStore(
    subscribe,
    () => handle?.store.getState().tuiAgents ?? null,
    () => null,
  );
  return useMemo(
    () =>
      epicId === null || chats === null || terminalAgents === null
        ? null
        : { epicId, chats, terminalAgents },
    [chats, epicId, terminalAgents],
  );
}

/**
 * How many conversations wait on the person in each task: a bot or a thread
 * counts once however many requests it holds. In an open task a request from
 * an agent a bot or thread started counts as that conversation's; a closed
 * task's chats are not known here, so each of its chats counts on its own.
 */
function needsYouConversationsByEpic(
  items: ReadonlyArray<NeedsYouItem>,
  selected: TaskAncestry | null,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const [epicId, group] of groupNeedsYouByEpic(items)) {
    const ancestry =
      selected !== null && selected.epicId === epicId
        ? selected
        : openTaskAncestry(epicId);
    const census =
      ancestry === null
        ? null
        : censusOf({
            chatIds: ancestry.chats.allIds,
            terminalAgentIds: ancestry.terminalAgents.allIds,
            artifactIds: null,
          });
    const conversations = new Set<string>();
    group.forEach((item, index) => {
      const chatId = needsYouItemChatId(item);
      conversations.add(
        chatId === null
          ? `request:${String(index)}`
          : conversationOf(chatId, ancestry, census),
      );
    });
    counts.set(epicId, conversations.size);
  }
  return counts;
}

function openTaskAncestry(epicId: string): TaskAncestry | null {
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) return null;
  const state = handle.store.getState();
  return { epicId, chats: state.chats, terminalAgents: state.tuiAgents };
}

/**
 * The bot or thread a chat belongs to, by the panel's own classification:
 * an agent's chat or terminal agent answers to its parent, up to the first
 * chat that is not an agent. Where an agent's parent is a chat or a terminal
 * agent, the census decides it, so its artifacts are not needed.
 */
function conversationOf(
  chatId: string,
  ancestry: TaskAncestry | null,
  census: TaskChatCensus | null,
): string {
  if (ancestry === null || census === null) return chatId;
  const chats = ancestry.chats.byId;
  const agents = ancestry.terminalAgents.byId;
  const seen = new Set<string>();
  let id = chatId;
  while (!seen.has(id)) {
    seen.add(id);
    if (Object.hasOwn(chats, id)) {
      const chat = chats[id];
      const parentId = chat.parentId;
      if (
        parentId === null ||
        classifyTaskChat(classifiableChat(chat), census) !== "agent"
      ) {
        return id;
      }
      id = parentId;
    } else if (Object.hasOwn(agents, id)) {
      const parentId = agents[id].parentId;
      if (parentId === null) return id;
      id = parentId;
    } else {
      return id;
    }
  }
  return id;
}

function storeCategoryId(kind: TaskListCategory["kind"]): TaskListCategoryId {
  return kind === "factory" ? "factories" : "tasks";
}

/**
 * What the list says in place of rows. A refused first request is settled,
 * though its query stays pending, so it is answered before pending is.
 */
function listNotice(
  rowCount: number,
  state: {
    readonly refused: boolean;
    readonly pending: boolean;
    readonly failed: boolean;
  },
): string | null {
  if (rowCount > 0) return null;
  if (state.refused) {
    return "Tasks can't be listed until your sign-in is confirmed";
  }
  if (state.pending) return "Loading tasks";
  if (state.failed) return "Couldn't load tasks";
  return null;
}
