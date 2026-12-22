import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  closestCenter,
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, ChevronRight, GripVertical } from "lucide-react";
import { toast } from "sonner";
import type {
  ListPinnedTasksResponse,
  ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useActiveHeaderTab } from "@/components/epic-canvas/dnd/dnd-store";
import { VERTICAL_STRIP_AXIS } from "@/components/epic-canvas/dnd/strip-axis";
import {
  historyPinControlLabel,
  historyPinUnavailableTooltip,
} from "@/components/epics/history-pin-availability";
import { useOpenIntroDrafts } from "@/components/task-bots/intro-drafts";
import {
  useNewConversationTargets,
  useNewTaskTeamId,
} from "@/components/task-bots/intro-draft-list";
import { NewConversationActionsHost } from "@/components/task-bots/new-conversation-actions-host";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import type { TaskPinnedState } from "@/hooks/epic/use-epic-task-pinned-states-query";
import {
  useEpicListPinned,
  useEpicListPinnedPeerId,
} from "@/hooks/epic/use-epic-list-pinned-query";
import { useEpicPinLocalHomeSupported } from "@/hooks/epic/use-epic-pin-local-home-support";
import { useEpicReorderPinned } from "@/hooks/epic/use-epic-reorder-pinned-mutation";
import {
  epicPinDispatchAdmitted,
  useEpicSetPinned,
  usePendingSetPinnedChanges,
  usePendingSetPinnedEpicIds,
} from "@/hooks/epic/use-epic-set-pinned-mutation";
import { useHostClient } from "@/lib/host";
import { TaskCardDialogsHost } from "./task-card-status";
import { HostLocalTasksProbes } from "./host-local-tasks-probe";
import { TaskListHeader } from "./task-list-header";
import { TaskListSectionHeading } from "./task-list-section-heading";
import { showTaskPanel } from "@/components/task-bots/task-panel/task-panel-open";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import { cn } from "@/lib/utils";
import { useEpicsWorkingCounts } from "@/stores/agent-activity-store";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  useActiveEpicId,
  useActiveTabId,
} from "@/stores/epics/canvas/canvas-selectors";
import {
  useLeftPanelStore,
  useMainPanelCollapsed,
} from "@/stores/epics/left-panel-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { tabRefKey } from "@/stores/tabs/layout";
import { useTabVisualOrderStore } from "@/stores/tabs/tab-visual-order-store";
import { useHeaderStripItems } from "@/stores/tabs/use-header-tabs";
import { HEADER_STRIP_SCROLL_TEST_ID } from "../header-strip-geometry";
import { rowDropSide, stripDropLine } from "../strip-drop-line";
import type { TabStripController } from "../tab-strip-controller";
import type { TaskListPinOverride } from "../tab-strip-context-menu";
import { stripRowsOf } from "../tab-strip-rows";
import { revealSelectedMember, useStripScroller } from "../use-strip-scroller";
import {
  dropIndicatorOf,
  type DropIndicator,
  type SideStripHandlers,
} from "./side-strip-item-input";
import { SideStripItem } from "./side-strip-item";
import { moveFocusByArrow, useSideStripHandlers } from "./side-strip-handlers";
import {
  SIDE_STRIP_LIST_CLASS,
  TASK_LIST_SECTION_ROWS_CLASS,
} from "./side-strip-tokens";
import {
  groupInputFromTask,
  groupTaskList,
  mergeVisibleSectionOrder,
  reorderGlobalCloudPinsForSection,
  type TaskListEnvironmentOption,
  type TaskListGroupBy,
  type TaskListGroupInput,
  type TaskListHeading,
  type TaskListSection,
} from "./task-list-grouping";
import { useTaskListInDrawer } from "./task-list-in-drawer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  TaskListFoldMark,
  TaskListFoldMarkWords,
  type TaskListRowPin,
} from "./task-list-row";
import { TaskListChatIndicatorScope } from "./task-summary-bots";
import { TaskListTabItem, type TaskListPinnedSlot } from "./task-list-tab-item";
import { useTaskListRows, type TaskListTabRow } from "./task-list-tab-rows";
import {
  shownInPanel,
  useOpenTaskAncestries,
  useTaskNeedsYouCounts,
} from "./task-needs-you-counts";
import { useTaskListEnvironmentsRead } from "./use-task-list-environments";
import {
  useSectionHeaderDrag,
  type SectionHeaderDragState,
} from "./use-section-header-drag";

interface PinnedRowUnpinInput {
  readonly epicId: string;
  readonly title: string;
  readonly isLocalHome: boolean;
  readonly dispatchHostId: string | null;
}

/** Pinned task metadata kept for menu consistency on split pairs and duplicate open tabs. */
interface PinnedTaskInfo {
  readonly isLocal: boolean;
}

/** What a row of the list reads besides its own tab. */
interface RowContext {
  readonly controller: TabStripController;
  readonly handlers: SideStripHandlers;
  readonly groupBy: TaskListGroupBy;
  readonly needsYouByEpic: ReadonlyMap<string, number>;
  readonly workingById: ReadonlyMap<string, number>;
  /** Tabs drawn before each item, for its Alt-digit badge. */
  readonly memberOffsets: ReadonlyMap<string, number>;
  /** The computer the list was read from, which serves a task it opens. */
  readonly listHostId: string | null;
  /** The peer that answered `epic.listPinned`, for Unpin and local-home reads. */
  readonly pinnedPeerId: string | null;
  /** Whether Pinned has data (from a read or saved copy). */
  readonly pinnedKnown: boolean;
  /** All pinned tasks (open or closed) keyed by task id, so split/duplicate tabs below still offer Unpin. */
  readonly pinnedTaskById: ReadonlyMap<string, PinnedTaskInfo>;
  /** Unpins a pinned sidebar row through the mounted list's mutation observer. */
  readonly onUnpinPinnedRow: (input: PinnedRowUnpinInput) => void;
  readonly pinnedData: ListPinnedTasksResponse | undefined;
  readonly reorderPending: boolean;
  readonly onReorderPinned: (variables: {
    readonly taskIds: readonly string[];
    readonly expectedVersion: string;
    readonly optimisticTasks: readonly ListTaskLight[];
  }) => void;
  readonly panelExpanded: boolean;
  readonly onTogglePanel: (() => void) | null;
  readonly draggedItemId: string | null;
  /**
   * The rows that carry the people icon: a team's task or one shared with the
   * person, while no environment heading already names its environment.
   */
  readonly peopleMarkedIds: ReadonlySet<string>;
  /** The environment each row's hover card names, when no environment heading names it. */
  readonly environmentNames: ReadonlyMap<string, string>;
  readonly sectionDrag: SectionHeaderDragState;
  readonly headedSectionKeys: readonly string[];
  readonly onMoveSection: (sectionKey: string, delta: -1 | 1) => void;
}

/**
 * The window's open tabs and pinned tasks as the task list, under its "Tasks"
 * line: grouped by Task / Factory (default), Ownership or Environment, with
 * user-reorderable sections and pinned tasks anchored at the top of every
 * section.
 *
 * Section headers use a dedicated pointer drag handler outside `@dnd-kit` so
 * unpinned open rows stay directly inside `RootDndProvider` (preserving strip
 * reorder, split, canvas drop and tear-off), while each section's pinned rows
 * use an isolated, containment-gated sortable `DndContext`.
 */
export function TaskList(props: {
  readonly controller: TabStripController;
  readonly edge: EdgeSide;
}): ReactNode {
  const { controller, edge } = props;
  const { environments, answered: directoryLoaded } =
    useTaskListEnvironmentsRead();
  const groupBy = useSideTabStripStore((state) => state.groupBy);
  const foldedSectionKeys = useSideTabStripStore(
    (state) => state.foldedSectionKeys,
  );
  const savedSectionOrder = useSideTabStripStore(
    (state) => state.sectionOrderByGroup[groupBy],
  );
  const items = useHeaderStripItems();
  const stripRows = useMemo(
    () => stripRowsOf(controller.headerItemIds, controller.layoutItems),
    [controller.headerItemIds, controller.layoutItems],
  );
  const introDrafts = useOpenIntroDrafts();
  const newTaskTeamId = useNewTaskTeamId();
  const { rows, facts } = useTaskListRows({
    tabs: controller.tabs,
    stripRows,
    items,
    introDrafts,
    newTaskTeamId,
    environments,
    activeItemId: controller.activeItemId,
  });
  const openEpicIds = facts.openEpicIds;
  const pinnedQuery = useEpicListPinned();
  const pinnedPeerId = useEpicListPinnedPeerId();
  const reorderPinned = useEpicReorderPinned();
  const onUnpinPinnedRow = useUnpinPinnedRow();
  const pendingPinChanges = usePendingSetPinnedChanges();
  const pinnedData = pinnedQuery.data;
  const pinnedKnown = pinnedData !== undefined;
  const placedRows = useMemo(
    () => withCloudPinPlacement(rows, pinnedData),
    [pinnedData, rows],
  );
  const openLoneRowById = useMemo(() => {
    const map = new Map<string, TaskListTabRow>();
    for (const row of placedRows) {
      if (row.split || row.tab.kind !== "epic") continue;
      const existing = map.get(row.id);
      if (existing === undefined || row.itemId === controller.activeItemId) {
        map.set(row.id, row);
      }
    }
    return map;
  }, [controller.activeItemId, placedRows]);
  const pinnedEntries = useMemo(
    () =>
      buildPinnedEntries({
        pinnedData,
        openLoneRowById,
        pendingPinChanges,
      }),
    [openLoneRowById, pendingPinChanges, pinnedData],
  );
  const pinnedOpenItemIds = useMemo(
    () => new Set(pinnedEntries.map((entry) => entry.row.itemId)),
    [pinnedEntries],
  );
  const pinnedTaskById = useMemo(
    () => buildPinnedTaskIndex(pinnedData, pendingPinChanges, openLoneRowById),
    [openLoneRowById, pendingPinChanges, pinnedData],
  );
  const model = useMemo(
    () =>
      groupTaskList({
        rows: placedRows,
        environments,
        viewerId: facts.viewerId,
        groupBy,
        directoryLoaded,
        sectionOrder: savedSectionOrder,
        pinnedOpenItemIds,
        pinnedEntries,
      }),
    [
      directoryLoaded,
      environments,
      facts.viewerId,
      groupBy,
      pinnedEntries,
      pinnedOpenItemIds,
      placedRows,
      savedSectionOrder,
    ],
  );
  const newTargets = useNewConversationTargets(model.environmentSections);
  // With no viewer known every row the list files by its own say is under
  // "Shared", which says nothing about whose it is, so none is marked.
  const allPeopleMarkedIds = useMemo(
    () =>
      facts.viewerId === null
        ? NO_ROW_IDS
        : peopleMarkedIdsOf(model.environmentSections),
    [facts.viewerId, model.environmentSections],
  );
  const peopleMarkedIds =
    groupBy === "environment" ? NO_ROW_IDS : allPeopleMarkedIds;
  // A card names its task's environment only where that tells the person
  // something: they have more than one, and no heading of the list says it.
  const allEnvironmentNames = useMemo(
    () =>
      hasSeveralEnvironments(environments)
        ? environmentNamesOf(model.environmentSections)
        : NO_ENVIRONMENT_NAMES,
    [environments, model.environmentSections],
  );
  const environmentNames =
    groupBy === "environment" ? NO_ENVIRONMENT_NAMES : allEnvironmentNames;
  const activeEpicId = useActiveEpicId();
  const ancestries = useOpenTaskAncestries(openEpicIds);
  const needsYouByEpic = useTaskNeedsYouCounts(ancestries);
  const workingCounts = useEpicsWorkingCounts(openEpicIds, (epicId, agentId) =>
    shownInPanel(agentId, ancestries.get(epicId)),
  );
  const workingById = useMemo(() => {
    const map = new Map<string, number>();
    openEpicIds.forEach((id, index) => {
      map.set(id, workingCounts[index] ?? 0);
    });
    return map;
  }, [openEpicIds, workingCounts]);
  const drawn = useMemo(
    () =>
      drawnSections(model.sections, foldedSectionKeys, controller.activeItemId),
    [controller.activeItemId, foldedSectionKeys, model.sections],
  );
  const headedSectionKeys = useMemo(
    () =>
      drawn.flatMap((section) =>
        section.heading === null ? [] : [section.key],
      ),
    [drawn],
  );
  const { keys, offsets } = useMemo(() => visualOrderOf(drawn), [drawn]);
  useEffect(() => {
    useTabVisualOrderStore.setState({ keys });
    return () => {
      useTabVisualOrderStore.setState({ keys: null });
    };
  }, [keys]);
  const activeTabId = useActiveTabId();
  const panelCollapsed = useMainPanelCollapsed(activeTabId ?? "");
  const inDrawer = useTaskListInDrawer();
  const panelShown = !inDrawer && !panelCollapsed;
  const columnDrawn = !useIsMobileViewport() && !inDrawer;
  const onTogglePanel = useCallback(() => {
    if (activeTabId === null) return;
    if (!panelShown && activeEpicId !== null) {
      showTaskPanel(activeEpicId, "bots", null);
      return;
    }
    useLeftPanelStore.getState().toggleMainCollapsed(activeTabId);
  }, [activeEpicId, activeTabId, panelShown]);
  const baseHandlers = useSideStripHandlers(controller);
  const handlers = useMemo<SideStripHandlers>(() => {
    if (!pinnedKnown || pinnedTaskById.size === 0) return baseHandlers;
    let changed = false;
    const merged = new Map<string, TaskPinnedState>(
      baseHandlers.taskPinnedStates,
    );
    for (const [epicId, info] of pinnedTaskById) {
      const existing = merged.get(epicId);
      if (existing !== undefined && existing.pinnedKnown && existing.pinned) {
        continue;
      }
      changed = true;
      merged.set(epicId, {
        pinned: true,
        pinnedKnown: true,
        home: info.isLocal ? "local" : undefined,
        hostId: existing?.hostId ?? pinnedRowHostId(info.isLocal, pinnedPeerId),
      });
    }
    return changed
      ? { ...baseHandlers, taskPinnedStates: merged }
      : baseHandlers;
  }, [baseHandlers, pinnedKnown, pinnedPeerId, pinnedTaskById]);
  const [listNode, setListNode] = useState<HTMLDivElement | null>(null);
  const setScrollerNode = useStripScroller({
    axis: VERTICAL_STRIP_AXIS,
    activeItemId: controller.activeItemId,
    itemCount: controller.headerItemIds.length,
    extraRef: setListNode,
  });

  const commitSectionOrder = useCallback(
    (visibleReordered: readonly string[]): void => {
      const store = useSideTabStripStore.getState();
      const next = mergeVisibleSectionOrder(
        store.sectionOrderByGroup[groupBy],
        visibleReordered,
      );
      store.setSectionOrder(groupBy, next);
    },
    [groupBy],
  );
  const onMoveSection = useCallback(
    (sectionKey: string, delta: -1 | 1): void => {
      const from = headedSectionKeys.indexOf(sectionKey);
      const to = from + delta;
      if (from < 0 || to < 0 || to >= headedSectionKeys.length) return;
      const reordered = [...headedSectionKeys];
      const [moved] = reordered.splice(from, 1);
      reordered.splice(to, 0, moved);
      commitSectionOrder(reordered);
    },
    [commitSectionOrder, headedSectionKeys],
  );
  const sectionDrag = useSectionHeaderDrag({
    scroller: listNode,
    groupBy,
    headedSectionKeys,
    onReorder: commitSectionOrder,
  });

  // Re-reveal the active row whenever its visual position changes (grouping,
  // section reorder, pin/unpin, or Type change) without taking focus from outside.
  const selectedVisualPositionKey = useMemo(
    () =>
      selectedPositionKeyOf(
        groupBy,
        headedSectionKeys,
        drawn,
        controller.activeItemId,
      ),
    [controller.activeItemId, drawn, groupBy, headedSectionKeys],
  );
  useLayoutEffect(() => {
    if (listNode !== null && selectedVisualPositionKey !== null) {
      revealSelectedMember(listNode, VERTICAL_STRIP_AXIS);
    }
  }, [listNode, selectedVisualPositionKey]);

  useSectionFocusKept(listNode, drawn);
  const draggedItemId = useActiveHeaderTab()?.stripItemId ?? null;
  const drawnCount = model.sections.reduce(
    (total, section) =>
      total +
      section.pinnedEntries.length +
      section.rows.filter((row) => !row.draft).length,
    0,
  );
  const context: RowContext = {
    controller,
    handlers,
    groupBy,
    needsYouByEpic,
    workingById,
    memberOffsets: offsets,
    listHostId: facts.listHostId,
    pinnedPeerId,
    pinnedKnown,
    pinnedTaskById,
    onUnpinPinnedRow,
    pinnedData,
    reorderPending: reorderPinned.isPending,
    onReorderPinned: reorderPinned.mutate,
    panelExpanded: activeTabId !== null && panelShown,
    onTogglePanel: activeTabId === null || columnDrawn ? null : onTogglePanel,
    draggedItemId,
    peopleMarkedIds,
    environmentNames,
    sectionDrag,
    headedSectionKeys,
    onMoveSection,
  };
  return (
    <>
      <TaskListHeader count={drawnCount} onNewTask={controller.onNewTab} />
      <div
        ref={setScrollerNode}
        role="tablist"
        aria-label="Open tabs"
        aria-orientation="vertical"
        // The task rows are non-editable chrome and dim while a layout session
        // is live; the session's own row carries the marker that keeps it lit.
        data-layout-passive-members
        data-testid={HEADER_STRIP_SCROLL_TEST_ID}
        data-strip-axis="y"
        data-strip-edge={edge}
        // Out of the Tab order: focus lands on its tabs, and the arrows move it.
        tabIndex={-1}
        onKeyDown={moveFocusByArrow}
        className={cn(
          SIDE_STRIP_LIST_CLASS.expanded,
          "no-scrollbar min-h-0 flex-[0_1_auto] overflow-y-auto overscroll-y-contain [-webkit-app-region:no-drag]",
        )}
      >
        <TaskListChatIndicatorScope epicIds={openEpicIds}>
          {drawn.map((section, index) => (
            <TaskListSectionBlock
              key={section.key}
              section={section}
              first={index === 0}
              context={context}
            />
          ))}
        </TaskListChatIndicatorScope>
        <NewConversationActionsHost targets={newTargets} />
        <TaskCardDialogsHost />
        <HostLocalTasksProbes
          taskIdsByHost={facts.unkindedIdsByHost}
          userId={facts.viewerId}
        />
      </div>
    </>
  );
}

const NO_ROW_IDS: ReadonlySet<string> = new Set();

/** The rows under a team's environment or "Shared". */
function peopleMarkedIdsOf(
  environmentSections: readonly TaskListSection[],
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const section of environmentSections) {
    const kind = section.heading?.kind;
    if (kind !== "team" && kind !== "shared") continue;
    for (const row of section.rows) ids.add(row.id);
  }
  return ids;
}

const NO_ENVIRONMENT_NAMES: ReadonlyMap<string, string> = new Map();

/** Whether the person has more than one environment: Personal and a team at least. */
function hasSeveralEnvironments(
  environments: readonly TaskListEnvironmentOption[],
): boolean {
  return (
    environments.filter((environment) => environment.bucket !== "local")
      .length > 1
  );
}

/**
 * Each row's environment, by the heading Group by Environment gives it; a
 * row under "Shared" has none of the person's to name.
 */
function environmentNamesOf(
  environmentSections: readonly TaskListSection[],
): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const section of environmentSections) {
    const heading = section.heading;
    if (heading === null || heading.kind === "shared") continue;
    for (const row of section.rows) {
      names.set(row.id, heading.title);
    }
  }
  return names;
}

interface PinnedEntry {
  readonly id: string;
  readonly row: TaskListTabRow;
  readonly isLocal: boolean;
  readonly draggable: boolean;
}

/**
 * A section as the list draws it: folded, only the active open tab's row (from
 * either its pinned or unpinned slice) stays drawn so the person sees where
 * they are, and hidden open rows from BOTH slices feed the header's Needs you
 * / Working mark.
 */
interface DrawnSection {
  readonly key: string;
  readonly heading: TaskListHeading | null;
  readonly folded: boolean;
  /** How many rows the section holds (pinned + non-draft unpinned). */
  readonly count: number;
  readonly pinnedEntries: readonly PinnedEntry[];
  readonly rows: readonly TaskListTabRow[];
  /** Every open row hidden by the fold across pinned and unpinned slices. */
  readonly hidden: readonly TaskListTabRow[];
}

function drawnSections(
  sections: readonly TaskListSection<TaskListTabRow, PinnedEntry>[],
  foldedKeys: readonly string[],
  activeItemId: string | null,
): readonly DrawnSection[] {
  return sections.map((section) => {
    const folded = section.heading !== null && foldedKeys.includes(section.key);
    const visiblePinned = folded
      ? section.pinnedEntries.filter(
          (entry) => entry.row.itemId === activeItemId,
        )
      : section.pinnedEntries;
    const visibleRows = folded
      ? section.rows.filter((row) => row.itemId === activeItemId)
      : section.rows;
    const hiddenOpenPinned = folded
      ? section.pinnedEntries.flatMap((entry) =>
          entry.row.itemId !== activeItemId ? [entry.row] : [],
        )
      : [];
    const hiddenOpenRows = folded
      ? section.rows.filter((row) => row.itemId !== activeItemId)
      : [];
    return {
      key: section.key,
      heading: section.heading,
      folded,
      count:
        section.pinnedEntries.length +
        section.rows.filter((row) => !row.draft).length,
      pinnedEntries: visiblePinned,
      rows: visibleRows,
      hidden: [...hiddenOpenPinned, ...hiddenOpenRows],
    };
  });
}

function selectedPositionKeyOf(
  groupBy: TaskListGroupBy,
  headedSectionKeys: readonly string[],
  sections: readonly DrawnSection[],
  activeItemId: string | null,
): string | null {
  if (activeItemId === null) return null;
  const orderKey = headedSectionKeys.join(",");
  for (const section of sections) {
    const pinnedIndex = section.pinnedEntries.findIndex(
      (entry) => entry.row.itemId === activeItemId,
    );
    if (pinnedIndex >= 0) {
      return `${groupBy}|${orderKey}|${section.key}|pinned|${pinnedIndex}`;
    }
    const rowIndex = section.rows.findIndex(
      (row) => row.itemId === activeItemId,
    );
    if (rowIndex >= 0) {
      return `${groupBy}|${orderKey}|${section.key}|unpinned|${rowIndex}`;
    }
  }
  return null;
}

/** A control of the list's sections that had focus: a fold, or a row (including split halves). */
interface FocusedSectionControl {
  readonly element: HTMLElement;
  readonly kind: "fold" | "row";
  /** The section it belongs to. */
  readonly key: string;
  /** Stable focus identity for a row (lone tab itemId, closed:<id>, or split-half testid). */
  readonly rowFocusId: string | null;
}

/**
 * Keeps keyboard focus inside the task list as sections reorder, fold, or move
 * rows across sections (pin/unpin, Type change, grouping change). When the
 * previously focused element disconnects and focus fell to `document.body`,
 * restores focus to: (1) that same row identity in its new location, else
 * (2) its section's fold button, else (3) the header's New Task button.
 * Focus outside the list is never stolen.
 */
function useSectionFocusKept(
  list: HTMLElement | null,
  drawn: readonly DrawnSection[],
): void {
  const last = useRef<FocusedSectionControl | null>(null);
  useEffect(() => {
    if (list === null) return;
    const root = focusRootOf(list);
    const onFocusIn = (event: FocusEvent): void => {
      last.current =
        event.target instanceof HTMLElement
          ? focusedSectionControlOf(event.target)
          : null;
    };
    root.addEventListener("focusin", onFocusIn);
    return () => {
      root.removeEventListener("focusin", onFocusIn);
    };
  }, [list]);
  useLayoutEffect(() => {
    if (list === null) return;
    queueMicrotask(() => {
      const control = last.current;
      if (control === null || control.element.isConnected) return;
      const active = list.ownerDocument.activeElement;
      if (active !== null && active !== list.ownerDocument.body) return;
      last.current = null;
      replacementOf(focusRootOf(list), control)?.focus();
    });
  }, [list, drawn]);
}

/** What holds the list and its "Tasks" line: the strip, or the phone's drawer. */
function focusRootOf(list: HTMLElement): HTMLElement {
  return (
    list.closest<HTMLElement>(
      '[data-testid="side-tab-strip"], [data-testid="mobile-task-list"]',
    ) ?? list.ownerDocument.body
  );
}

function focusedSectionControlOf(
  element: HTMLElement,
): FocusedSectionControl | null {
  const fold = element.closest<HTMLElement>("[data-section-fold]");
  if (fold?.dataset.sectionFold !== undefined) {
    return {
      element,
      kind: "fold",
      key: fold.dataset.sectionFold,
      rowFocusId: null,
    };
  }
  const section = element.closest<HTMLElement>("[data-task-list-section]");
  if (section?.dataset.taskListSection !== undefined) {
    const focusHost = element.closest<HTMLElement>(
      "[data-task-list-row-focus-id]",
    );
    const explicitId = focusHost?.dataset.taskListRowFocusId ?? null;
    // Split halves carry distinct `data-testid` values (`tab-epic-...`,
    // `split-tab-placeholder-left`) on the focused tab element itself.
    const splitTestId =
      explicitId === null && element.dataset.testid !== undefined
        ? `testid:${element.dataset.testid}`
        : null;
    return {
      element,
      kind: "row",
      key: section.dataset.taskListSection,
      rowFocusId: explicitId ?? splitTestId,
    };
  }
  return null;
}

function replacementOf(
  root: HTMLElement,
  control: FocusedSectionControl,
): HTMLElement | null {
  if (control.kind === "row" && control.rowFocusId !== null) {
    if (control.rowFocusId.startsWith("testid:")) {
      const targetTestId = control.rowFocusId.slice("testid:".length);
      const splitHalf = Array.from(
        root.querySelectorAll<HTMLElement>("[data-testid]"),
      ).find((element) => element.dataset.testid === targetTestId);
      if (splitHalf !== undefined) return splitHalf;
    } else {
      const movedRow = Array.from(
        root.querySelectorAll<HTMLElement>("[data-task-list-row-focus-id]"),
      ).find(
        (element) => element.dataset.taskListRowFocusId === control.rowFocusId,
      );
      if (movedRow !== undefined) return movedRow;
    }
  }
  const fold = Array.from(
    root.querySelectorAll<HTMLElement>("[data-section-fold]"),
  ).find((element) => element.dataset.sectionFold === control.key);
  return (
    fold ??
    root.querySelector<HTMLElement>('[data-testid="task-list-new-task"]')
  );
}

/** The drawn tabs' keys in visual order, and the tabs drawn before each item. */
function visualOrderOf(sections: readonly DrawnSection[]): {
  readonly keys: ReadonlyArray<string>;
  readonly offsets: ReadonlyMap<string, number>;
} {
  const keys: string[] = [];
  const offsets = new Map<string, number>();
  for (const section of sections) {
    for (const entry of section.pinnedEntries) {
      offsets.set(entry.row.itemId, keys.length);
      keys.push(...entry.row.memberTabs.map((tab) => tabRefKey(tab)));
    }
    for (const row of section.rows) {
      offsets.set(row.itemId, keys.length);
      keys.push(...row.memberTabs.map((tab) => tabRefKey(tab)));
    }
  }
  return { keys, offsets };
}

function needsCloudPinPlacement(row: TaskListTabRow): boolean {
  if (row.homeLocal || row.draft || row.tab.kind !== "epic") return false;
  return row.ownerUnverified === true || row.syntheticPersonal === true;
}

/**
 * When an open cloud tab has no authoritative listing/context owner yet (a
 * pre-`@1.6` context peer omitted `ownerEnvironmentIdByTaskId`, or the tab's
 * context read is still in flight), preserve the same task's cloud pin
 * placement (`epic.listPinned` carries `ownerEnvironmentId`) for display
 * grouping only — Type rights continue to read fresh target-host context.
 */
function withCloudPinPlacement(
  rows: readonly TaskListTabRow[],
  pinnedData: ListPinnedTasksResponse | undefined,
): readonly TaskListTabRow[] {
  if (pinnedData === undefined || !rows.some(needsCloudPinPlacement)) {
    return rows;
  }
  const cloudPinsById = new Map<string, TaskListGroupInput>();
  for (const task of pinnedData.tasks) {
    if (task.home === "local") continue;
    const parsed = groupInputFromTask(task);
    if (parsed === null || cloudPinsById.has(parsed.id)) continue;
    cloudPinsById.set(parsed.id, parsed);
  }
  if (cloudPinsById.size === 0) return rows;
  return rows.map((row) => {
    if (!needsCloudPinPlacement(row)) return row;
    const pin = cloudPinsById.get(row.id);
    if (pin === undefined || pin.taskType !== row.taskType) return row;
    return {
      ...row,
      ownerEnvironmentId: pin.ownerEnvironmentId,
      accessType: pin.accessType,
      permissionRole: pin.permissionRole,
      permissionUserId: pin.permissionUserId,
      organizationId: pin.organizationId,
      ownerUnverified: undefined,
      syntheticPersonal: undefined,
    };
  });
}

function buildPinnedTaskIndex(
  pinnedData: ListPinnedTasksResponse | undefined,
  pendingPinChanges: ReadonlyMap<string, boolean>,
  openLoneRowById: ReadonlyMap<string, TaskListTabRow>,
): ReadonlyMap<string, PinnedTaskInfo> {
  const map = new Map<string, PinnedTaskInfo>();
  if (pinnedData !== undefined) {
    for (const task of pinnedData.tasks) {
      const id = listTaskIdOf(task);
      if (id.length === 0 || map.has(id)) continue;
      if (pendingPinChanges.get(id) === false) continue;
      map.set(id, { isLocal: task.home === "local" });
    }
  }
  for (const [epicId, pinned] of pendingPinChanges) {
    if (!pinned || map.has(epicId)) continue;
    const openRow = openLoneRowById.get(epicId);
    map.set(epicId, { isLocal: openRow?.homeLocal ?? false });
  }
  return map;
}

/**
 * Only opened lone tabs appear in the left sidebar's pinned slices: closing a
 * pinned tab removes it from the sidebar while leaving it pinned in History.
 */
function buildPinnedEntries(input: {
  readonly pinnedData: ListPinnedTasksResponse | undefined;
  readonly openLoneRowById: ReadonlyMap<string, TaskListTabRow>;
  readonly pendingPinChanges: ReadonlyMap<string, boolean>;
}): readonly PinnedEntry[] {
  const { pinnedData, openLoneRowById, pendingPinChanges } = input;
  if (pinnedData === undefined) return [];
  const cloudEntries: PinnedEntry[] = [];
  const pendingCloudEntries: PinnedEntry[] = [];
  const localEntries: PinnedEntry[] = [];
  const seen = new Set<string>();
  for (const task of pinnedData.tasks) {
    const parsed = groupInputFromTask(task);
    if (parsed === null || seen.has(parsed.id)) continue;
    if (pendingPinChanges.get(parsed.id) === false) continue;
    const openRow = openLoneRowById.get(parsed.id);
    if (openRow === undefined) continue;
    seen.add(parsed.id);
    const isLocal = task.home === "local";
    const entry: PinnedEntry = {
      id: parsed.id,
      row: openRow,
      isLocal,
      draggable: !isLocal,
    };
    if (isLocal) localEntries.push(entry);
    else cloudEntries.push(entry);
  }
  for (const [epicId, pinned] of pendingPinChanges) {
    if (!pinned || seen.has(epicId)) continue;
    const openRow = openLoneRowById.get(epicId);
    if (openRow === undefined) continue;
    seen.add(epicId);
    const entry: PinnedEntry = {
      id: epicId,
      row: openRow,
      isLocal: openRow.homeLocal,
      draggable: false,
    };
    if (openRow.homeLocal) localEntries.push(entry);
    else pendingCloudEntries.push(entry);
  }
  return [...cloudEntries, ...pendingCloudEntries, ...localEntries];
}

function listTaskIdOf(task: ListTaskLight): string {
  return task.epic?.light?.id ?? task.phase?.light?.id ?? "";
}

function pinnedRowHostId(
  isLocal: boolean,
  pinnedPeerId: string | null,
): string | null {
  return isLocal || readProcessHostRpcTierPlan().pool !== null
    ? pinnedPeerId
    : null;
}

/**
 * Unpins a pinned sidebar row from the mounted `TaskList` so the mutation
 * observer stays subscribed after the row leaves the pinned slice, letting
 * the confirmation toast and Undo action fire when the write succeeds.
 */
function useUnpinPinnedRow(): (input: PinnedRowUnpinInput) => void {
  const hostClient = useHostClient();
  const { mutate: setEpicPinned } = useEpicSetPinned();
  return useCallback(
    (input) => {
      const variables = {
        epicId: input.epicId,
        pinned: false,
        isLocalHome: input.isLocalHome,
        hostId: input.dispatchHostId,
      };
      if (!epicPinDispatchAdmitted(variables, hostClient.getActiveHostId())) {
        return;
      }
      setEpicPinned(variables, {
        onSuccess: () => {
          toast.success(`Unpinned “${input.title}”`, {
            action: {
              label: "Undo",
              onClick: () => {
                const undo = {
                  epicId: input.epicId,
                  pinned: true,
                  isLocalHome: input.isLocalHome,
                  hostId: input.dispatchHostId,
                };
                if (
                  !epicPinDispatchAdmitted(undo, hostClient.getActiveHostId())
                ) {
                  return;
                }
                setEpicPinned(undo);
              },
            },
          });
        },
      });
    },
    [hostClient, setEpicPinned],
  );
}

interface PinDragSnapshot {
  readonly groupBy: TaskListGroupBy;
  readonly sectionKey: string;
  readonly pinnedVersion: string;
  readonly sectionCloudIds: readonly string[];
}

/**
 * Pinned entries at the top of a single section. Mounts an isolated `@dnd-kit`
 * `DndContext` only when `>= 2` confirmed cloud pins exist in this section,
 * with pointer-containment collision detection so releasing over another
 * section or outside the strip yields `over === null` and commits zero RPCs.
 * Every open pinned row ALWAYS receives a non-null `pinnedSlot` so it never
 * enters the unpinned strip drag lane.
 */
function SectionPinnedSlice(props: {
  readonly sectionKey: string;
  readonly entries: readonly PinnedEntry[];
  readonly context: RowContext;
}): ReactNode {
  const { sectionKey, entries, context } = props;
  const { pinnedData, reorderPending, onReorderPinned, groupBy } = context;
  const [anyDragging, setAnyDragging] = useState(false);
  const sortableContainerRef = useRef<HTMLDivElement | null>(null);
  const dragSnapshotRef = useRef<PinDragSnapshot | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
  );
  const sortableEntries = entries.filter((entry) => entry.draggable);
  const fixedEntries = entries.filter((entry) => !entry.draggable);
  const sortableIds = useMemo(
    () => sortableEntries.map((entry) => entry.id),
    [sortableEntries],
  );
  const canDragPins = sortableEntries.length >= 2 && pinnedData !== undefined;

  const containedCollisionDetection = useCallback<CollisionDetection>(
    (args) => {
      const pointer = args.pointerCoordinates;
      const container = sortableContainerRef.current;
      if (pointer === null || container === null) return [];
      const rect = container.getBoundingClientRect();
      if (
        pointer.x < rect.left ||
        pointer.x > rect.right ||
        pointer.y < rect.top ||
        pointer.y > rect.bottom
      ) {
        return [];
      }
      return closestCenter(args);
    },
    [],
  );

  const handleDragStart = (): void => {
    setAnyDragging(true);
    dragSnapshotRef.current =
      pinnedData === undefined
        ? null
        : {
            groupBy,
            sectionKey,
            pinnedVersion: pinnedData.version,
            sectionCloudIds: [...sortableIds],
          };
  };
  const handleDragCancel = (): void => {
    setAnyDragging(false);
    dragSnapshotRef.current = null;
  };
  const handleDragEnd = (event: DragEndEvent): void => {
    setAnyDragging(false);
    const snapshot = dragSnapshotRef.current;
    dragSnapshotRef.current = null;
    if (
      !isCurrentPinDragSnapshot(snapshot, {
        reorderPending,
        pinnedData,
        groupBy,
        sectionKey,
        sortableIds,
      })
    ) {
      return;
    }
    const { active, over } = event;
    if (over === null || active.id === over.id || pinnedData === undefined) {
      return;
    }
    const reorderPayload = buildSectionPinReorderPayload({
      pinnedData,
      sectionCloudIds: snapshot.sectionCloudIds,
      activeId: String(active.id),
      overId: String(over.id),
    });
    if (reorderPayload !== null) onReorderPinned(reorderPayload);
  };

  if (entries.length === 0) return null;

  return (
    <div
      data-strip-section
      data-task-list-pinned-slice={sectionKey}
      className={TASK_LIST_SECTION_ROWS_CLASS}
    >
      {canDragPins ? (
        <div
          ref={sortableContainerRef}
          data-strip-section
          className={TASK_LIST_SECTION_ROWS_CLASS}
        >
          <DndContext
            sensors={sensors}
            collisionDetection={containedCollisionDetection}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onDragCancel={handleDragCancel}
          >
            <SortableContext
              items={sortableIds}
              strategy={verticalListSortingStrategy}
              disabled={reorderPending}
            >
              {sortableEntries.map((entry) => (
                <PinnedEntryItem
                  key={entry.id}
                  sectionKey={sectionKey}
                  entry={entry}
                  sortable
                  dragDisabled={reorderPending}
                  anyDragging={anyDragging}
                  context={context}
                />
              ))}
            </SortableContext>
          </DndContext>
        </div>
      ) : (
        sortableEntries.map((entry) => (
          <PinnedEntryItem
            key={entry.id}
            sectionKey={sectionKey}
            entry={entry}
            sortable={false}
            dragDisabled
            anyDragging={false}
            context={context}
          />
        ))
      )}
      {fixedEntries.map((entry) => (
        <PinnedEntryItem
          key={entry.id}
          sectionKey={sectionKey}
          entry={entry}
          sortable={false}
          dragDisabled
          anyDragging={anyDragging}
          context={context}
        />
      ))}
    </div>
  );
}

function PinnedEntryItem(props: {
  readonly sectionKey: string;
  readonly entry: PinnedEntry;
  readonly sortable: boolean;
  readonly dragDisabled: boolean;
  readonly anyDragging: boolean;
  readonly context: RowContext;
}): ReactNode {
  const { sectionKey, entry, sortable, dragDisabled, anyDragging, context } =
    props;
  return sortable ? (
    <SortablePinnedTabItem
      sectionKey={sectionKey}
      row={entry.row}
      isLocal={entry.isLocal}
      dragDisabled={dragDisabled}
      anyDragging={anyDragging}
      context={context}
    />
  ) : (
    <PinnedTabItem
      sectionKey={sectionKey}
      row={entry.row}
      isLocal={entry.isLocal}
      pinnedSlot={{
        listeners: undefined,
        setNodeRef: null,
        transform: undefined,
        transition: undefined,
        isDragging: false,
        anyDragging,
      }}
      context={context}
    />
  );
}

function SortablePinnedTabItem(props: {
  readonly sectionKey: string;
  readonly row: TaskListTabRow;
  readonly isLocal: boolean;
  readonly dragDisabled: boolean;
  readonly anyDragging: boolean;
  readonly context: RowContext;
}): ReactNode {
  const { listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: props.row.id, disabled: props.dragDisabled });
  return (
    <PinnedTabItem
      sectionKey={props.sectionKey}
      row={props.row}
      isLocal={props.isLocal}
      pinnedSlot={{
        listeners,
        setNodeRef,
        transform: CSS.Transform.toString(transform),
        transition: transition ?? undefined,
        isDragging,
        anyDragging: props.anyDragging,
      }}
      context={props.context}
    />
  );
}

function pinnedRowUnavailableReason(
  isLocal: boolean,
  localHomePinSupported: boolean,
  cloudAuthorized: boolean,
): "local-home" | "unverified-session" | null {
  if (isLocal) return localHomePinSupported ? null : "local-home";
  return cloudAuthorized ? null : "unverified-session";
}

function usePinnedRowControl(input: {
  readonly epicId: string;
  readonly title: string;
  readonly isLocal: boolean;
  readonly dispatchHostId: string | null;
  readonly onUnpin: (input: PinnedRowUnpinInput) => void;
}): TaskListRowPin {
  const { epicId, title, isLocal, dispatchHostId, onUnpin } = input;
  const pendingPinIds = usePendingSetPinnedEpicIds();
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const localHomePinSupported = useEpicPinLocalHomeSupported(dispatchHostId);
  const unavailableReason = pinnedRowUnavailableReason(
    isLocal,
    localHomePinSupported,
    cloudAuthorized,
  );
  const label = historyPinControlLabel({
    displayTitle: title,
    unavailableReason,
    isPinned: true,
  });
  const tooltip =
    unavailableReason === null
      ? label
      : historyPinUnavailableTooltip(unavailableReason);
  const pending = pendingPinIds.has(epicId);
  const unavailable = unavailableReason !== null;
  const handleUnpin = useCallback(() => {
    onUnpin({
      epicId,
      title,
      isLocalHome: isLocal,
      dispatchHostId,
    });
  }, [dispatchHostId, epicId, isLocal, onUnpin, title]);
  return useMemo(
    () => ({
      label,
      tooltip,
      pending,
      unavailable,
      onUnpin: handleUnpin,
    }),
    [handleUnpin, label, pending, tooltip, unavailable],
  );
}

function PinnedTabItem(props: {
  readonly sectionKey: string;
  readonly row: TaskListTabRow;
  readonly isLocal: boolean;
  readonly pinnedSlot: TaskListPinnedSlot;
  readonly context: RowContext;
}): ReactNode {
  const { sectionKey, row, isLocal, pinnedSlot, context } = props;
  const { controller } = context;
  const isActive = row.itemId === controller.activeItemId;
  const offset = controller.offsets.get(row.itemId) ?? 0;
  const memberOffset = context.memberOffsets.get(row.itemId) ?? 0;
  const dispatchHostId = pinnedRowHostId(isLocal, context.pinnedPeerId);
  const pinControl = usePinnedRowControl({
    epicId: row.id,
    title: row.title,
    isLocal,
    dispatchHostId,
    onUnpin: context.onUnpinPinnedRow,
  });
  const taskListPin: TaskListPinOverride = {
    pinned: true,
    pinnedRow: {
      home: isLocal ? "local" : "cloud",
      hostId: dispatchHostId,
    },
  };
  return (
    <TaskListTabItem
      row={row}
      stripIndex={row.stripIndex}
      offset={offset}
      memberOffset={memberOffset}
      isActive={isActive}
      dropIndicator={null}
      lane={sectionKey}
      handlers={context.handlers}
      needsYouCount={context.needsYouByEpic.get(row.id) ?? 0}
      panelExpanded={isActive ? context.panelExpanded : false}
      onTogglePanel={isActive ? context.onTogglePanel : null}
      listHostId={context.listHostId}
      peopleMark={context.peopleMarkedIds.has(row.id)}
      environmentName={context.environmentNames.get(row.id) ?? null}
      pinnedSlot={pinnedSlot}
      pinControl={pinControl}
      taskListPin={taskListPin}
    />
  );
}

function isCurrentPinDragSnapshot(
  snapshot: PinDragSnapshot | null,
  current: {
    readonly reorderPending: boolean;
    readonly pinnedData: ListPinnedTasksResponse | undefined;
    readonly groupBy: TaskListGroupBy;
    readonly sectionKey: string;
    readonly sortableIds: readonly string[];
  },
): snapshot is PinDragSnapshot {
  if (
    snapshot === null ||
    current.reorderPending ||
    current.pinnedData === undefined
  ) {
    return false;
  }
  return (
    snapshot.groupBy === current.groupBy &&
    snapshot.sectionKey === current.sectionKey &&
    snapshot.pinnedVersion === current.pinnedData.version &&
    snapshot.sectionCloudIds.length === current.sortableIds.length &&
    snapshot.sectionCloudIds.every(
      (id, index) => id === current.sortableIds[index],
    )
  );
}

function buildSectionPinReorderPayload(input: {
  readonly pinnedData: ListPinnedTasksResponse;
  readonly sectionCloudIds: readonly string[];
  readonly activeId: string;
  readonly overId: string;
}): {
  readonly taskIds: readonly string[];
  readonly expectedVersion: string;
  readonly optimisticTasks: readonly ListTaskLight[];
} | null {
  const { pinnedData, sectionCloudIds, activeId, overId } = input;
  if (
    !sectionCloudIds.includes(activeId) ||
    !sectionCloudIds.includes(overId)
  ) {
    return null;
  }
  const cloudTasks = pinnedData.tasks.filter((task) => task.home !== "local");
  const localTasks = pinnedData.tasks.filter((task) => task.home === "local");
  const cloudTaskById = new Map(
    cloudTasks.map((task) => [listTaskIdOf(task), task]),
  );
  const globalCloudIds = cloudTasks
    .map(listTaskIdOf)
    .filter((id) => id.length > 0);
  const nextCloudIds = reorderGlobalCloudPinsForSection(
    globalCloudIds,
    sectionCloudIds,
    activeId,
    overId,
  );
  if (nextCloudIds === null) return null;
  const movedCloudTasks: ListTaskLight[] = [];
  for (const id of nextCloudIds) {
    const task = cloudTaskById.get(id);
    if (task !== undefined) movedCloudTasks.push(task);
  }
  if (movedCloudTasks.length !== cloudTasks.length) return null;
  return {
    taskIds: nextCloudIds,
    expectedVersion: pinnedData.version,
    optimisticTasks: [...movedCloudTasks, ...localTasks],
  };
}

function SectionDropIndicatorLine(props: {
  readonly sectionKey: string;
  readonly edge: "before" | "after";
  readonly visible: boolean;
}): ReactNode {
  if (!props.visible) return null;
  return (
    <div
      role="presentation"
      data-testid={`section-drop-${props.edge}-${props.sectionKey}`}
      className={cn(
        "pointer-events-none absolute inset-x-1 z-20 h-0.5 rounded-full bg-primary",
        props.edge === "before" ? "-top-px" : "-bottom-px",
      )}
    />
  );
}

/**
 * One section of the task list: its fold/reorder header (unless unheaded), its
 * pinned slice at the top, a subtle divider when both slices are visible, and
 * its unpinned open rows as one drag lane under `RootDndProvider`.
 */
function TaskListSectionBlock(props: {
  readonly section: DrawnSection;
  readonly first: boolean;
  readonly context: RowContext;
}): ReactNode {
  const { section, context } = props;
  const dropIndicator = context.sectionDrag.dropIndicator;
  const isDraggingSection = context.sectionDrag.draggingKey === section.key;
  const hasVisiblePinned = section.pinnedEntries.length > 0;
  const hasBothSlices = hasVisiblePinned && section.rows.length > 0;

  return (
    <div
      data-task-list-section={section.key}
      data-task-list-section-headed={
        section.heading === null ? undefined : section.key
      }
      data-section-dragging={isDraggingSection ? true : undefined}
      className={cn(
        "relative flex flex-col gap-0.5",
        !props.first && "mt-1",
        // A run with no heading (the draft below the environments) keeps the
        // separator and room a heading's row gives the others.
        !props.first &&
          section.heading === null &&
          "border-t border-border/60 pt-1.5",
        isDraggingSection && "opacity-60",
      )}
    >
      <SectionDropIndicatorLine
        sectionKey={section.key}
        edge="before"
        visible={
          dropIndicator !== null &&
          dropIndicator.targetKey === section.key &&
          dropIndicator.edge === "before"
        }
      />
      {section.heading === null ? null : (
        <TaskListSectionHeader
          section={{
            key: section.key,
            heading: section.heading,
            folded: section.folded,
            count: section.count,
            hidden: section.hidden,
          }}
          context={context}
        />
      )}
      {hasVisiblePinned ? (
        <SectionPinnedSlice
          sectionKey={section.key}
          entries={section.pinnedEntries}
          context={context}
        />
      ) : null}
      {hasBothSlices ? (
        <div
          role="presentation"
          data-testid={`section-pinned-divider-${section.key}`}
          className="mx-2 my-0.5 h-px bg-border/40"
        />
      ) : null}
      <TaskListLaneRows
        rows={section.rows}
        lane={section.key}
        context={context}
      />
      <SectionDropIndicatorLine
        sectionKey={section.key}
        edge="after"
        visible={
          dropIndicator !== null &&
          dropIndicator.targetKey === section.key &&
          dropIndicator.edge === "after"
        }
      />
    </div>
  );
}

interface SectionHeaderModel {
  readonly key: string;
  readonly heading: TaskListHeading;
  readonly folded: boolean;
  readonly count: number;
  readonly hidden: readonly TaskListTabRow[];
}

/**
 * A section's header: fold toggle, drag handle (when `>= 2` headed sections),
 * right-click section move/fold menu, and folded attention mark.
 */
function TaskListSectionHeader(props: {
  readonly section: SectionHeaderModel;
  readonly context: RowContext;
}): ReactNode {
  const { section, context } = props;
  const needsYou = section.hidden.some(
    (row) => (context.needsYouByEpic.get(row.id) ?? 0) > 0,
  );
  const working = section.hidden.some(
    (row) => (context.workingById.get(row.id) ?? 0) > 0,
  );
  const markId = useId();
  const marked = needsYou || working;
  const box = useTaskListInDrawer()
    ? DRAWER_SECTION_HEADER_CLASS
    : STRIP_SECTION_HEADER_CLASS;
  const sectionIndex = context.headedSectionKeys.indexOf(section.key);
  const canReorder = context.headedSectionKeys.length >= 2 && sectionIndex >= 0;
  const canMoveUp = canReorder && sectionIndex > 0;
  const canMoveDown =
    canReorder && sectionIndex < context.headedSectionKeys.length - 1;
  const dragProps = context.sectionDrag.headerPointerProps(section.key);

  const toggleFold = (): void => {
    useSideTabStripStore
      .getState()
      .setSectionFolded(section.key, !section.folded);
  };

  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild>
        <div
          data-testid={`task-list-section-header-${section.key}`}
          className={cn(
            "group/section-header flex shrink-0 items-center gap-1 border-y border-border/60 ps-1.5 pe-1",
            box,
          )}
        >
          <button
            type="button"
            className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm text-start outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-expanded={!section.folded}
            aria-describedby={marked ? markId : undefined}
            data-section-fold={section.key}
            onPointerDown={dragProps.onPointerDown}
            onClickCapture={dragProps.onClickCapture}
            onClick={toggleFold}
          >
            <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
              <ChevronRight
                aria-hidden
                className={cn(
                  "size-3 transition-transform",
                  !section.folded && "rotate-90",
                )}
              />
            </span>
            <TaskListSectionHeading
              heading={section.heading}
              count={section.count}
            />
            {canReorder ? (
              <span
                aria-hidden
                data-testid={`section-drag-grip-${section.key}`}
                className="ms-auto flex size-4 shrink-0 items-center justify-center text-muted-foreground/60 opacity-0 transition-opacity group-hover/section-header:opacity-100 group-focus-within/section-header:opacity-100"
              >
                <GripVertical className="size-3" />
              </span>
            ) : null}
          </button>
          {marked ? (
            <span className="flex shrink-0 items-center px-1">
              <TaskListFoldMark needsYou={needsYou} working={working} />
              <TaskListFoldMarkWords
                id={markId}
                needsYou={needsYou}
                working={working}
              />
            </span>
          ) : null}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        className="max-w-(--radix-popper-available-width)"
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        {canReorder ? (
          <>
            <ContextMenuItem
              disabled={!canMoveUp}
              data-testid={`section-move-up-${section.key}`}
              onSelect={() => context.onMoveSection(section.key, -1)}
            >
              <ArrowUp className="size-3.5" aria-hidden />
              Move section up
            </ContextMenuItem>
            <ContextMenuItem
              disabled={!canMoveDown}
              data-testid={`section-move-down-${section.key}`}
              onSelect={() => context.onMoveSection(section.key, 1)}
            >
              <ArrowDown className="size-3.5" aria-hidden />
              Move section down
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        ) : null}
        <ContextMenuItem
          data-testid={`section-toggle-fold-${section.key}`}
          onSelect={toggleFold}
        >
          {section.folded ? "Expand section" : "Collapse section"}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** A section header's row. In the phone's drawer, 34px, 6px below what is above it. */
const STRIP_SECTION_HEADER_CLASS = "h-9";
const DRAWER_SECTION_HEADER_CLASS = "mt-1.5 h-8.5";

/**
 * One section's unpinned rows. A tab dragged inside the lane reorders among
 * the rows it draws, so its drop line counts them and no other lane shows one;
 * any other drag (a tile dropped on the list) lands by strip index.
 */
function TaskListLaneRows(props: {
  readonly rows: readonly TaskListTabRow[];
  readonly lane: string;
  readonly context: RowContext;
}): ReactNode {
  const { rows: laneRows, lane, context } = props;
  const { controller } = context;
  if (laneRows.length === 0) return null;
  const draggedPosition = laneRows.findIndex(
    (row) => row.itemId === context.draggedItemId,
  );
  const dropLine =
    draggedPosition < 0
      ? null
      : stripDropLine(
          laneRows.length,
          controller.dropIndicatorIndex,
          draggedPosition,
        );
  const dropIndicatorOfRow = (row: TaskListTabRow): DropIndicator =>
    context.draggedItemId === null
      ? dropIndicatorOf(
          controller.dropIndicatorIndex,
          row.stripIndex,
          controller.headerItemIds.length - 1,
        )
      : rowDropSide(dropLine, laneRows.indexOf(row));
  return (
    <div data-strip-section className={TASK_LIST_SECTION_ROWS_CLASS}>
      {laneRows.map((row) => (
        <TaskListRowItem
          key={row.itemId}
          row={row}
          lane={lane}
          dropIndicator={dropIndicatorOfRow(row)}
          context={context}
        />
      ))}
    </div>
  );
}

/** A lone tab's row, or a split pair drawn as the strip draws one. */
function TaskListRowItem(props: {
  readonly row: TaskListTabRow;
  readonly lane: string;
  readonly dropIndicator: DropIndicator;
  readonly context: RowContext;
}): ReactNode {
  const { row, context } = props;
  const { controller } = context;
  const isActive = row.itemId === controller.activeItemId;
  const offset = controller.offsets.get(row.itemId) ?? 0;
  const memberOffset = context.memberOffsets.get(row.itemId) ?? 0;
  if (row.split) {
    return (
      <SideStripItem
        itemId={row.itemId}
        stripIndex={row.stripIndex}
        offset={offset}
        memberOffset={memberOffset}
        isActive={isActive}
        dropIndicator={props.dropIndicator}
        variant="expanded"
        lane={props.lane}
        members={null}
        handlers={context.handlers}
      />
    );
  }
  return (
    <TaskListTabItem
      row={row}
      stripIndex={row.stripIndex}
      offset={offset}
      memberOffset={memberOffset}
      isActive={isActive}
      dropIndicator={props.dropIndicator}
      lane={props.lane}
      handlers={context.handlers}
      needsYouCount={context.needsYouByEpic.get(row.id) ?? 0}
      panelExpanded={isActive ? context.panelExpanded : false}
      onTogglePanel={isActive ? context.onTogglePanel : null}
      listHostId={context.listHostId}
      peopleMark={context.peopleMarkedIds.has(row.id)}
      environmentName={context.environmentNames.get(row.id) ?? null}
      pinnedSlot={null}
      pinControl={null}
      taskListPin={taskListPinForBelowRow(row.id, context)}
    />
  );
}

function taskListPinForBelowRow(
  rowId: string,
  context: RowContext,
): TaskListPinOverride | null {
  const pinnedTask = context.pinnedTaskById.get(rowId);
  if (pinnedTask !== undefined) {
    return {
      pinned: true,
      pinnedRow: {
        home: pinnedTask.isLocal ? "local" : "cloud",
        hostId: pinnedRowHostId(pinnedTask.isLocal, context.pinnedPeerId),
      },
    };
  }
  return context.pinnedKnown ? { pinned: false, pinnedRow: null } : null;
}
