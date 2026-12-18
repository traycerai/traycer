import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  closestCenter,
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";
import type {
  ListPinnedTasksResponse,
  ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useActiveHeaderTab } from "@/components/epic-canvas/dnd/dnd-store";
import { VERTICAL_STRIP_AXIS } from "@/components/epic-canvas/dnd/strip-axis";
import { useOpenIntroDrafts } from "@/components/task-bots/intro-drafts";
import {
  useNewConversationTargets,
  useNewTaskTeamId,
} from "@/components/task-bots/intro-draft-list";
import { NewConversationActionsHost } from "@/components/task-bots/new-conversation-actions-host";
import {
  useEpicListPinned,
  useEpicListPinnedPeerId,
} from "@/hooks/epic/use-epic-list-pinned-query";
import { useEpicReorderPinned } from "@/hooks/epic/use-epic-reorder-pinned-mutation";
import {
  epicPinDispatchAdmitted,
  useEpicSetPinned,
  usePendingSetPinnedChanges,
} from "@/hooks/epic/use-epic-set-pinned-mutation";
import { useOrganizationTasks } from "@/hooks/organization/organization-context";
import { useHostClient } from "@/lib/host";
import { TaskCardDialogsHost } from "./task-card-status";
import { HostLocalTasksProbes } from "./host-local-tasks-probe";
import {
  PinnedTaskRow,
  SortablePinnedTaskRow,
  type ClosedPinnedUnpinInput,
} from "./pinned-task-row";
import { TaskListHeader } from "./task-list-header";
import { TaskListSectionHeading } from "./task-list-section-heading";
import { showTaskPanel } from "@/components/task-bots/task-panel/task-panel-open";
import {
  botsForPane,
  classifiableChat,
  classifyTaskChat,
  type TaskChatCensus,
} from "@/lib/bots-in-tasks";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { reconcileStoreSubscriptions } from "@/lib/registries/reconcile-store-subscriptions";
import { cn } from "@/lib/utils";
import { useEpicsWorkingCounts } from "@/stores/agent-activity-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";
import {
  useActiveEpicId,
  useActiveTabId,
} from "@/stores/epics/canvas/canvas-selectors";
import {
  useLeftPanelStore,
  useMainPanelCollapsed,
} from "@/stores/epics/left-panel-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import {
  useNeedsYouPrompts,
  type NeedsYouPrompt,
} from "@/stores/task-bots/needs-you-prompts";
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
  TASK_LIST_PINNED_KEY,
  type TaskListEnvironmentOption,
  type TaskListGroupInput,
  type TaskListHeading,
  type TaskListSection,
} from "./task-list-grouping";
import { useTaskListInDrawer } from "./task-list-in-drawer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { TaskListFoldMark, TaskListFoldMarkWords } from "./task-list-row";
import { TaskListChatIndicatorScope } from "./task-summary-bots";
import { TaskListTabItem, type TaskListPinnedSlot } from "./task-list-tab-item";
import { useTaskListRows, type TaskListTabRow } from "./task-list-tab-rows";
import { useTaskListEnvironments } from "./use-task-list-environments";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";

/** What a row of the list reads besides its own tab. */
interface RowContext {
  readonly controller: TabStripController;
  readonly handlers: SideStripHandlers;
  readonly needsYouByEpic: ReadonlyMap<string, number>;
  /** The tasks whose count includes requests not placed yet: not a number to show. */
  readonly needsYouUncounted: ReadonlySet<string>;
  readonly workingById: ReadonlyMap<string, number>;
  /** Tabs drawn before each item, for its Alt-digit badge. */
  readonly memberOffsets: ReadonlyMap<string, number>;
  /** The computer the list was read from, which serves a task it opens. */
  readonly listHostId: string | null;
  /** The peer that answered `epic.listPinned`, for Unpin and local-home reads. */
  readonly pinnedPeerId: string | null;
  /** Whether Pinned has data (from a read or saved copy). */
  readonly pinnedKnown: boolean;
  /** Pinned entries keyed by task id, so duplicate tabs below still offer Unpin. */
  readonly pinnedEntryById: ReadonlyMap<string, PinnedEntry>;
  /** Unpins a closed Pinned row through the mounted list's mutation observer. */
  readonly onUnpinClosedRow: (input: ClosedPinnedUnpinInput) => void;
  readonly panelExpanded: boolean;
  readonly onTogglePanel: (() => void) | null;
  readonly draggedItemId: string | null;
  /**
   * The rows that carry the people icon below Pinned: a team's task or one
   * shared with the person, while no environment heading says so.
   */
  readonly peopleMarkedIds: ReadonlySet<string>;
  /** All rows that carry the people icon, including under Environment (for Pinned). */
  readonly allPeopleMarkedIds: ReadonlySet<string>;
  /** The environment each row's hover card names below Pinned, where it names one. */
  readonly environmentNames: ReadonlyMap<string, string>;
  /** Each row's environment name regardless of grouping (for Pinned). */
  readonly allEnvironmentNames: ReadonlyMap<string, string>;
}

/**
 * The window's open tabs as the task list, under its "Tasks" line: each tab a
 * row, one flat list by default, or under a heading for each environment or
 * for whose tasks they are, as the person groups it, in the strip's own order.
 * Closing a tab removes its row; a task opened anywhere else gets one.
 *
 * Each section's rows form one lane of the strip's drag: a row reorders among
 * its section's rows, and the strip order it writes is the one every other tab
 * presentation reads. The drawn order is published for the tab-number and
 * next/previous shortcuts, and numbers the Alt-digit badges.
 */
export function TaskList(props: {
  readonly controller: TabStripController;
  readonly edge: EdgeSide;
}): ReactNode {
  const { controller, edge } = props;
  const environments = useTaskListEnvironments();
  const groupBy = useSideTabStripStore((state) => state.groupBy);
  const foldedSectionKeys = useSideTabStripStore(
    (state) => state.foldedSectionKeys,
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
  const onUnpinClosedRow = useUnpinClosedPinnedRow();
  const pendingPinChanges = usePendingSetPinnedChanges();
  const pinnedData = pinnedQuery.data;
  const pinnedKnown = pinnedData !== undefined;
  const openLoneRowById = useMemo(() => {
    const map = new Map<string, TaskListTabRow>();
    for (const row of rows) {
      if (row.split || row.tab.kind !== "epic") continue;
      const existing = map.get(row.id);
      if (existing === undefined || row.itemId === controller.activeItemId) {
        map.set(row.id, row);
      }
    }
    return map;
  }, [controller.activeItemId, rows]);
  const pinnedEntries = useMemo(
    () =>
      buildPinnedEntries({
        pinnedData,
        openLoneRowById,
        pendingPinChanges,
        pinnedPeerId,
      }),
    [openLoneRowById, pendingPinChanges, pinnedData, pinnedPeerId],
  );
  const pinnedOpenItemIds = useMemo(
    () =>
      new Set(
        pinnedEntries.flatMap((entry) =>
          entry.kind === "open" ? [entry.row.itemId] : [],
        ),
      ),
    [pinnedEntries],
  );
  const pinnedEntryById = useMemo(
    () => new Map(pinnedEntries.map((entry) => [entry.id, entry])),
    [pinnedEntries],
  );
  const closedPinnedRows = useMemo(
    () =>
      pinnedEntries.flatMap((entry) =>
        entry.kind === "closed" ? [entry.row] : [],
      ),
    [pinnedEntries],
  );
  const closedCloudPinnedIds = useMemo(
    () =>
      pinnedEntries.flatMap((entry) =>
        entry.kind === "closed" &&
        entry.row.taskType === "epic" &&
        !entry.isLocal
          ? [entry.id]
          : [],
      ),
    [pinnedEntries],
  );
  useOrganizationTasks(closedCloudPinnedIds);
  const model = useMemo(
    () =>
      groupTaskList({
        rows,
        environments,
        viewerId: facts.viewerId,
        groupBy,
        pinnedOpenItemIds,
        pinnedRows: closedPinnedRows,
      }),
    [
      closedPinnedRows,
      environments,
      facts.viewerId,
      groupBy,
      pinnedOpenItemIds,
      rows,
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
  // Pinned rows always carry it because no environment heading names them there.
  const allEnvironmentNames = useMemo(
    () =>
      hasSeveralEnvironments(environments)
        ? environmentNamesOf(model.environmentSections)
        : NO_ENVIRONMENT_NAMES,
    [environments, model.environmentSections],
  );
  const environmentNames =
    groupBy === "environment" ? NO_ENVIRONMENT_NAMES : allEnvironmentNames;
  const needsYouPrompts = useNeedsYouPrompts(null);
  const activeEpicId = useActiveEpicId();
  const ancestries = useOpenTaskAncestries(openEpicIds);
  const needsYou = useMemo(
    () => needsYouConversationsByEpic(needsYouPrompts, ancestries),
    [needsYouPrompts, ancestries],
  );
  const workingCounts = useEpicsWorkingCounts(
    openEpicIds,
    (epicId, agentId) =>
      placeOf(agentId, ancestries.get(epicId)).kind !== "hidden",
  );
  const workingById = useMemo(() => {
    const map = new Map<string, number>();
    openEpicIds.forEach((id, index) => {
      map.set(id, workingCounts[index] ?? 0);
    });
    return map;
  }, [openEpicIds, workingCounts]);
  const pinnedFolded = foldedSectionKeys.includes(TASK_LIST_PINNED_KEY);
  const drawnPinned = useMemo(
    () =>
      drawnPinnedSection(pinnedEntries, pinnedFolded, controller.activeItemId),
    [controller.activeItemId, pinnedEntries, pinnedFolded],
  );
  const drawn = useMemo(
    () =>
      drawnSections(model.sections, foldedSectionKeys, controller.activeItemId),
    [controller.activeItemId, foldedSectionKeys, model.sections],
  );
  const { keys, offsets } = useMemo(
    () => visualOrderOf(drawnPinned.entries, drawn),
    [drawn, drawnPinned.entries],
  );
  useEffect(() => {
    useTabVisualOrderStore.setState({ keys });
    return () => {
      useTabVisualOrderStore.setState({ keys: null });
    };
  }, [keys]);
  const activeTabId = useActiveTabId();
  const panelCollapsed = useMainPanelCollapsed(activeTabId ?? "");
  // In the phone's drawer the panel is a drawer of its own, shut while the
  // list is open, so the toggle there only opens it.
  const inDrawer = useTaskListInDrawer();
  const panelShown = !inDrawer && !panelCollapsed;
  // Below the width a task draws its column at (`EpicSurface`), its panel is
  // the phone's drawer, which opens on the task's bots, whichever view it
  // showed last: in the phone's own drawer, and in a narrow desktop window
  // that keeps its menu row and so this list. Only there does the selected
  // row carry a toggle: where the column is drawn, its own rail and the left
  // panel's shortcut open and shut it.
  const columnDrawn = !useIsMobileViewport() && !inDrawer;
  const onTogglePanel = useCallback(() => {
    if (activeTabId === null) return;
    if (!panelShown && activeEpicId !== null) {
      showTaskPanel(activeEpicId, "bots", null);
      return;
    }
    useLeftPanelStore.getState().toggleMainCollapsed(activeTabId);
  }, [activeEpicId, activeTabId, panelShown]);
  const handlers = useSideStripHandlers(controller);
  const [listNode, setListNode] = useState<HTMLDivElement | null>(null);
  const setScrollerNode = useStripScroller({
    axis: VERTICAL_STRIP_AXIS,
    activeItemId: controller.activeItemId,
    itemCount: controller.headerItemIds.length,
    extraRef: setListNode,
  });
  // A new grouping draws every row under new sections, which can carry the
  // selected row out of view while it stays the selected one.
  useLayoutEffect(() => {
    if (listNode !== null) revealSelectedMember(listNode, VERTICAL_STRIP_AXIS);
  }, [groupBy, listNode]);
  useSectionFocusKept(listNode, drawn, drawnPinned.entries);
  const draggedItemId = useActiveHeaderTab()?.stripItemId ?? null;
  const drawnCount =
    pinnedEntries.length +
    model.sections.reduce(
      (total, section) =>
        total + section.rows.filter((row) => !row.draft).length,
      0,
    );
  const context: RowContext = {
    controller,
    handlers,
    needsYouByEpic: needsYou.counts,
    needsYouUncounted: needsYou.uncounted,
    workingById,
    memberOffsets: offsets,
    listHostId: facts.listHostId,
    pinnedPeerId,
    pinnedKnown,
    pinnedEntryById,
    onUnpinClosedRow,
    panelExpanded: activeTabId !== null && panelShown,
    onTogglePanel: activeTabId === null || columnDrawn ? null : onTogglePanel,
    draggedItemId,
    peopleMarkedIds,
    allPeopleMarkedIds,
    environmentNames,
    allEnvironmentNames,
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
          {pinnedEntries.length > 0 && pinnedData !== undefined ? (
            <PinnedSectionBlock
              drawn={drawnPinned}
              pinnedData={pinnedData}
              reorderPending={reorderPinned.isPending}
              onReorder={reorderPinned.mutate}
              context={context}
            />
          ) : null}
          {drawn.map((section, index) => (
            <TaskListSectionBlock
              key={section.key}
              section={section}
              first={index === 0 && pinnedEntries.length === 0}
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

/**
 * A section as the list draws it: folded, only the active tab's row, so the
 * person still sees where they are. A run under no heading is never folded:
 * it has no heading to unfold it by.
 */
interface DrawnSection {
  readonly key: string;
  readonly heading: TaskListHeading | null;
  readonly folded: boolean;
  /** How many rows the section holds, drawn or not, the draft not counted. */
  readonly count: number;
  readonly rows: readonly TaskListTabRow[];
  /** The rows the fold hides, which the header's mark stands for. */
  readonly hidden: readonly TaskListTabRow[];
}

function drawnSections(
  sections: readonly TaskListSection<TaskListTabRow>[],
  foldedKeys: readonly string[],
  activeItemId: string | null,
): readonly DrawnSection[] {
  return sections.map((section) => {
    const folded = section.heading !== null && foldedKeys.includes(section.key);
    const rows = folded
      ? section.rows.filter((row) => row.itemId === activeItemId)
      : section.rows;
    return {
      key: section.key,
      heading: section.heading,
      folded,
      count: section.rows.filter((row) => !row.draft).length,
      rows,
      hidden: folded ? section.rows.filter((row) => !rows.includes(row)) : [],
    };
  });
}

/** A control of the list's sections that had focus: a fold, or a row. */
interface FocusedSectionControl {
  readonly element: HTMLElement;
  readonly kind: "fold" | "row";
  /** The section it belongs to. */
  readonly key: string;
}

/**
 * Keeps keyboard focus in the list's controls as its sections come and go: a
 * change of grouping takes the headings away or brings others, and a fold
 * hides rows. When the control that had focus goes with such a change, focus
 * moves to its section's fold when that is drawn, else to the "Tasks" line's
 * plus. Focus anywhere else, or still on a drawn control, is left alone.
 */
function useSectionFocusKept(
  list: HTMLElement | null,
  drawn: readonly DrawnSection[],
  drawnPinnedEntries: readonly PinnedEntry[],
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
    // Once every layout effect of this change has run, as the old focus is
    // dropped.
    queueMicrotask(() => {
      const control = last.current;
      if (control === null || control.element.isConnected) return;
      const active = list.ownerDocument.activeElement;
      if (active !== null && active !== list.ownerDocument.body) return;
      last.current = null;
      replacementOf(focusRootOf(list), control)?.focus();
    });
  }, [list, drawn, drawnPinnedEntries]);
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
    return { element, kind: "fold", key: fold.dataset.sectionFold };
  }
  const section = element.closest<HTMLElement>("[data-task-list-section]");
  if (section?.dataset.taskListSection !== undefined) {
    return { element, kind: "row", key: section.dataset.taskListSection };
  }
  return null;
}

function replacementOf(
  root: HTMLElement,
  control: FocusedSectionControl,
): HTMLElement | null {
  const fold = Array.from(
    root.querySelectorAll<HTMLElement>("[data-section-fold]"),
  ).find((element) => element.dataset.sectionFold === control.key);
  return (
    fold ??
    root.querySelector<HTMLElement>('[data-testid="task-list-new-task"]')
  );
}

/** The drawn tabs' keys in order, and the tabs drawn before each item. */
function visualOrderOf(
  pinnedEntries: readonly PinnedEntry[],
  sections: readonly DrawnSection[],
): {
  readonly keys: ReadonlyArray<string>;
  readonly offsets: ReadonlyMap<string, number>;
} {
  const keys: string[] = [];
  const offsets = new Map<string, number>();
  for (const entry of pinnedEntries) {
    if (entry.kind !== "open") continue;
    offsets.set(entry.row.itemId, keys.length);
    keys.push(...entry.row.memberTabs.map((tab) => tabRefKey(tab)));
  }
  for (const section of sections) {
    for (const row of section.rows) {
      offsets.set(row.itemId, keys.length);
      keys.push(...row.memberTabs.map((tab) => tabRefKey(tab)));
    }
  }
  return { keys, offsets };
}

type PinnedEntry =
  | {
      readonly kind: "open";
      readonly id: string;
      readonly row: TaskListTabRow;
      readonly isLocal: boolean;
      readonly draggable: boolean;
    }
  | {
      readonly kind: "closed";
      readonly id: string;
      readonly task: ListTaskLight;
      readonly row: TaskListGroupInput;
      readonly isLocal: boolean;
      readonly draggable: boolean;
    };

interface DrawnPinnedSection {
  readonly folded: boolean;
  readonly count: number;
  readonly entries: readonly PinnedEntry[];
  readonly hiddenOpenRows: readonly TaskListTabRow[];
}

const PINNED_HEADING: TaskListHeading = {
  title: "Pinned",
  kind: "pinned",
  hostId: null,
};

function buildPinnedEntries(input: {
  readonly pinnedData: ListPinnedTasksResponse | undefined;
  readonly openLoneRowById: ReadonlyMap<string, TaskListTabRow>;
  readonly pendingPinChanges: ReadonlyMap<string, boolean>;
  readonly pinnedPeerId: string | null;
}): readonly PinnedEntry[] {
  const { pinnedData, openLoneRowById, pendingPinChanges, pinnedPeerId } =
    input;
  if (pinnedData === undefined) return [];
  const cloudEntries: PinnedEntry[] = [];
  const pendingCloudEntries: PinnedEntry[] = [];
  const localEntries: PinnedEntry[] = [];
  const seen = new Set<string>();
  for (const task of pinnedData.tasks) {
    const parsed = groupInputFromTask(task);
    if (parsed === null || seen.has(parsed.id)) continue;
    if (pendingPinChanges.get(parsed.id) === false) continue;
    seen.add(parsed.id);
    const isLocal = task.home === "local";
    const openRow = openLoneRowById.get(parsed.id);
    const entry: PinnedEntry =
      openRow !== undefined
        ? {
            kind: "open",
            id: parsed.id,
            row: openRow,
            isLocal,
            draggable: !isLocal,
          }
        : {
            kind: "closed",
            id: parsed.id,
            task,
            row: withLocalHostId(parsed, isLocal, pinnedPeerId),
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
      kind: "open",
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

function withLocalHostId(
  row: TaskListGroupInput,
  isLocal: boolean,
  pinnedPeerId: string | null,
): TaskListGroupInput {
  if (!isLocal || pinnedPeerId === null || pinnedPeerId === POOL_HOST_ID) {
    return row;
  }
  return { ...row, localHostId: pinnedPeerId };
}

function drawnPinnedSection(
  entries: readonly PinnedEntry[],
  folded: boolean,
  activeItemId: string | null,
): DrawnPinnedSection {
  if (!folded) {
    return {
      folded: false,
      count: entries.length,
      entries,
      hiddenOpenRows: [],
    };
  }
  const visible: PinnedEntry[] = [];
  const hiddenOpenRows: TaskListTabRow[] = [];
  for (const entry of entries) {
    if (entry.kind === "open" && entry.row.itemId === activeItemId) {
      visible.push(entry);
    } else if (entry.kind === "open") {
      hiddenOpenRows.push(entry.row);
    }
  }
  return {
    folded: true,
    count: entries.length,
    entries: visible,
    hiddenOpenRows,
  };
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
 * Unpins a closed pinned row from the mounted `TaskList` so the mutation
 * observer stays subscribed after the row (and on the last pin, the entire
 * Pinned block) unmounts on the click, letting the confirmation toast and Undo
 * action fire when the write succeeds.
 */
function useUnpinClosedPinnedRow(): (input: ClosedPinnedUnpinInput) => void {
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

/**
 * The Pinned section at the top of the task list. Owns a pointer-only
 * `DndContext` and `SortableContext` over confirmed cloud pinned rows so
 * dragging inside Pinned only reorders and never enters the strip's drag.
 * Pending pins and not-yet-uploaded local pins render after the sortable
 * context so nothing can be dropped below them.
 */
function PinnedSectionBlock(props: {
  readonly drawn: DrawnPinnedSection;
  readonly pinnedData: ListPinnedTasksResponse;
  readonly reorderPending: boolean;
  readonly onReorder: (variables: {
    readonly taskIds: readonly string[];
    readonly expectedVersion: string;
    readonly optimisticTasks: readonly ListTaskLight[];
  }) => void;
  readonly context: RowContext;
}): ReactNode {
  const { drawn, pinnedData, reorderPending, onReorder, context } = props;
  const [anyDragging, setAnyDragging] = useState(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
  );
  const sortableEntries = drawn.entries.filter((entry) => entry.draggable);
  const fixedEntries = drawn.entries.filter((entry) => !entry.draggable);
  const sortableIds = useMemo(
    () => sortableEntries.map((entry) => entry.id),
    [sortableEntries],
  );
  const handleDragStart = (): void => {
    setAnyDragging(true);
  };
  const handleDragCancel = (): void => {
    setAnyDragging(false);
  };
  const handleDragEnd = (event: DragEndEvent): void => {
    setAnyDragging(false);
    if (reorderPending) return;
    const { active, over } = event;
    if (over === null || active.id === over.id) return;
    const cloudTasks = pinnedData.tasks.filter((task) => task.home !== "local");
    const localTasks = pinnedData.tasks.filter((task) => task.home === "local");
    const cloudIds = cloudTasks.map(listTaskIdOf);
    const from = cloudIds.indexOf(String(active.id));
    const to = cloudIds.indexOf(String(over.id));
    if (from < 0 || to < 0 || from === to) return;
    const movedCloud = arrayMove(cloudTasks, from, to);
    const movedCloudIds = movedCloud
      .map(listTaskIdOf)
      .filter((id) => id.length > 0);
    if (movedCloudIds.length === 0) return;
    onReorder({
      taskIds: movedCloudIds,
      expectedVersion: pinnedData.version,
      optimisticTasks: [...movedCloud, ...localTasks],
    });
  };
  return (
    <div
      data-task-list-section={TASK_LIST_PINNED_KEY}
      className="flex flex-col gap-0.5"
    >
      <TaskListSectionHeader
        section={{
          key: TASK_LIST_PINNED_KEY,
          heading: PINNED_HEADING,
          folded: drawn.folded,
          count: drawn.count,
          hidden: drawn.hiddenOpenRows,
        }}
        context={context}
      />
      {drawn.entries.length > 0 ? (
        <div data-strip-section className={TASK_LIST_SECTION_ROWS_CLASS}>
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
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
                  entry={entry}
                  sortable
                  dragDisabled={reorderPending}
                  anyDragging={anyDragging}
                  context={context}
                />
              ))}
            </SortableContext>
          </DndContext>
          {fixedEntries.map((entry) => (
            <PinnedEntryItem
              key={entry.id}
              entry={entry}
              sortable={false}
              dragDisabled
              anyDragging={anyDragging}
              context={context}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function PinnedEntryItem(props: {
  readonly entry: PinnedEntry;
  readonly sortable: boolean;
  readonly dragDisabled: boolean;
  readonly anyDragging: boolean;
  readonly context: RowContext;
}): ReactNode {
  const { entry, sortable, dragDisabled, anyDragging, context } = props;
  if (entry.kind === "closed") {
    const shared = {
      task: entry.task,
      row: entry.row,
      listHostId: context.listHostId,
      answeringPeerId: context.pinnedPeerId,
      peopleMark: context.allPeopleMarkedIds.has(entry.id),
      environmentName: context.allEnvironmentNames.get(entry.id) ?? null,
      anyDragging,
      onUnpin: context.onUnpinClosedRow,
    };
    return sortable ? (
      <SortablePinnedTaskRow {...shared} dragDisabled={dragDisabled} />
    ) : (
      <PinnedTaskRow {...shared} dragSlot={null} />
    );
  }
  return sortable ? (
    <SortablePinnedTabItem
      row={entry.row}
      isLocal={entry.isLocal}
      dragDisabled={dragDisabled}
      anyDragging={anyDragging}
      context={context}
    />
  ) : (
    <PinnedTabItem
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

function PinnedTabItem(props: {
  readonly row: TaskListTabRow;
  readonly isLocal: boolean;
  readonly pinnedSlot: TaskListPinnedSlot;
  readonly context: RowContext;
}): ReactNode {
  const { row, isLocal, pinnedSlot, context } = props;
  const { controller } = context;
  const isActive = row.itemId === controller.activeItemId;
  const offset = controller.offsets.get(row.itemId) ?? 0;
  const memberOffset = context.memberOffsets.get(row.itemId) ?? 0;
  const taskListPin: TaskListPinOverride = {
    pinned: true,
    pinnedRow: {
      home: isLocal ? "local" : "cloud",
      hostId: pinnedRowHostId(isLocal, context.pinnedPeerId),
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
      lane={TASK_LIST_PINNED_KEY}
      handlers={context.handlers}
      needsYouCount={
        context.needsYouUncounted.has(row.id)
          ? null
          : (context.needsYouByEpic.get(row.id) ?? 0)
      }
      panelExpanded={isActive ? context.panelExpanded : false}
      onTogglePanel={isActive ? context.onTogglePanel : null}
      listHostId={context.listHostId}
      peopleMark={context.allPeopleMarkedIds.has(row.id)}
      environmentName={context.allEnvironmentNames.get(row.id) ?? null}
      pinnedSlot={pinnedSlot}
      taskListPin={taskListPin}
    />
  );
}

/**
 * One run of the list's rows, as the task sidebar draws its stacked
 * sections: a header that folds it, unless it is drawn under no heading, then
 * its rows as one drag lane. A line parts it from the section above.
 */
function TaskListSectionBlock(props: {
  readonly section: DrawnSection;
  readonly first: boolean;
  readonly context: RowContext;
}): ReactNode {
  const { section, context } = props;
  return (
    <div
      data-task-list-section={section.key}
      className={cn(
        "flex flex-col gap-0.5",
        !props.first && "mt-1 border-t border-border/60",
        // A run with no heading (the draft below the environments) keeps the
        // room a heading's row gives the others below the line.
        !props.first && section.heading === null && "pt-1.5",
      )}
    >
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
      <TaskListLaneRows
        rows={section.rows}
        lane={section.key}
        context={context}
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
 * A section's header: its fold, which carries its name and count, and its
 * mark while folded.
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
  // Folded, the header's mark stands for its rows, and describes the toggle.
  const marked = needsYou || working;
  const box = useTaskListInDrawer()
    ? DRAWER_SECTION_HEADER_CLASS
    : STRIP_SECTION_HEADER_CLASS;
  return (
    <div className={cn("flex shrink-0 items-center gap-1 ps-1.5 pe-1", box)}>
      <button
        type="button"
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm text-start outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-expanded={!section.folded}
        aria-describedby={marked ? markId : undefined}
        data-section-fold={section.key}
        onClick={() => {
          useSideTabStripStore
            .getState()
            .setSectionFolded(section.key, !section.folded);
        }}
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
  );
}

/** A section header's row. In the phone's drawer, 34px, 6px below what is above it. */
const STRIP_SECTION_HEADER_CLASS = "h-9";
const DRAWER_SECTION_HEADER_CLASS = "mt-1.5 h-8.5";

/**
 * One section's rows. A tab dragged inside the lane reorders among the rows it
 * draws, so its drop line counts them and no other lane shows one; any other
 * drag (a tile dropped on the list) lands by strip index.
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
      needsYouCount={
        context.needsYouUncounted.has(row.id)
          ? null
          : (context.needsYouByEpic.get(row.id) ?? 0)
      }
      panelExpanded={isActive ? context.panelExpanded : false}
      onTogglePanel={isActive ? context.onTogglePanel : null}
      listHostId={context.listHostId}
      peopleMark={context.peopleMarkedIds.has(row.id)}
      environmentName={context.environmentNames.get(row.id) ?? null}
      pinnedSlot={null}
      taskListPin={taskListPinForBelowRow(row.id, context)}
    />
  );
}

function taskListPinForBelowRow(
  rowId: string,
  context: RowContext,
): TaskListPinOverride | null {
  const pinnedEntry = context.pinnedEntryById.get(rowId);
  if (pinnedEntry !== undefined) {
    return {
      pinned: true,
      pinnedRow: {
        home: pinnedEntry.isLocal ? "local" : "cloud",
        hostId: pinnedRowHostId(pinnedEntry.isLocal, context.pinnedPeerId),
      },
    };
  }
  return context.pinnedKnown ? { pinned: false, pinnedRow: null } : null;
}

/** A task's chats: what a request's conversation is found from. */
interface TaskAncestry {
  readonly chats: ChatsSlice;
  /** Whether the task's chat list has answered, so a chat it lacks is not one of its own. */
  readonly chatsListed: boolean;
  /** The open task's census, as its panel reads its chats. */
  readonly census: TaskChatCensus;
}

interface CachedTaskAncestry {
  readonly artifactIds: ReadonlyArray<string>;
  readonly deletedArtifactIds: ReadonlyArray<string>;
  readonly migrationResult: ChatMigrationResult | null;
  readonly ancestry: TaskAncestry;
}

type TaskAncestries = ReadonlyMap<string, TaskAncestry>;

const EMPTY_TASK_ANCESTRIES: TaskAncestries = new Map();
// Open tasks can share the same empty chat list. Keep each session's
// snapshot stable even when another task has different ancestry.
const ancestryByHandle = new WeakMap<OpenEpicStoreHandle, CachedTaskAncestry>();

function readTaskAncestry(handle: OpenEpicStoreHandle): TaskAncestry {
  const state = handle.store.getState();
  const cached = ancestryByHandle.get(handle);
  if (
    cached !== undefined &&
    cached.ancestry.chats === state.chats &&
    cached.ancestry.chatsListed === state.chatRecordListAuthoritative &&
    cached.artifactIds === state.artifacts.allIds &&
    cached.deletedArtifactIds === state.deletedArtifacts.allIds &&
    cached.migrationResult === state.chatMigration.result
  ) {
    return cached.ancestry;
  }
  const ancestry: TaskAncestry = {
    chats: state.chats,
    chatsListed: state.chatRecordListAuthoritative,
    census: taskChatCensus(state),
  };
  ancestryByHandle.set(handle, {
    artifactIds: state.artifacts.allIds,
    deletedArtifactIds: state.deletedArtifacts.allIds,
    migrationResult: state.chatMigration.result,
    ancestry,
  });
  return ancestry;
}

/** Keep counts current when a task's records and migration result arrive separately. */
function useOpenTaskAncestries(epicIds: ReadonlyArray<string>): TaskAncestries {
  const registry = getOpenEpicRegistry();
  const readHandles = useCallback(
    () =>
      epicIds.flatMap((epicId) => {
        const handle = registry.peek(epicId);
        return handle === null ? [] : [handle];
      }),
    [epicIds, registry],
  );
  const subscribe = useCallback(
    (onChange: () => void): (() => void) => {
      const subscriptions = new Map<OpenEpicStoreHandle, () => void>();
      const resync = (): void => {
        reconcileStoreSubscriptions(readHandles(), subscriptions, (handle) => {
          let previous = readTaskAncestry(handle);
          return handle.store.subscribe(() => {
            const ancestry = readTaskAncestry(handle);
            if (ancestry === previous) return;
            previous = ancestry;
            onChange();
          });
        });
        onChange();
      };
      const stopRegistry = registry.subscribe(resync);
      resync();
      return () => {
        stopRegistry();
        for (const stop of subscriptions.values()) stop();
      };
    },
    [readHandles, registry],
  );
  const readAncestries = useShallow(
    (handles: ReadonlyArray<OpenEpicStoreHandle>): TaskAncestries =>
      new Map(
        handles.map((handle) => [handle.epicId, readTaskAncestry(handle)]),
      ),
  );
  return useSyncExternalStore(
    subscribe,
    () => readAncestries(readHandles()),
    () => EMPTY_TASK_ANCESTRIES,
  );
}

/**
 * How many conversations wait on the person in each task: a bot or a thread
 * counts once however many requests it holds. In an open task a request from
 * an agent a bot or thread started counts as that conversation's, and one the
 * panel lists no conversation for (an archived bot's) counts for nothing.
 * Requests from chats the task has not placed yet, as while it loads, count
 * as one conversation together: any of them may be another's agent. A task
 * with such requests is `uncounted`: its count says someone waits, not how
 * many.
 */
function needsYouConversationsByEpic(
  prompts: ReadonlyArray<NeedsYouPrompt>,
  ancestries: TaskAncestries,
): {
  readonly counts: ReadonlyMap<string, number>;
  readonly uncounted: ReadonlySet<string>;
} {
  const byEpic = new Map<string, NeedsYouPrompt[]>();
  for (const prompt of prompts) {
    const group = byEpic.get(prompt.epicId);
    if (group === undefined) byEpic.set(prompt.epicId, [prompt]);
    else group.push(prompt);
  }
  const counts = new Map<string, number>();
  const uncounted = new Set<string>();
  for (const [epicId, group] of byEpic) {
    const ancestry = ancestries.get(epicId);
    const conversations = new Set<string>();
    group.forEach((prompt, index) => {
      if (prompt.chatId === null) {
        conversations.add(`request:${String(index)}`);
        return;
      }
      const place = placeOf(prompt.chatId, ancestry);
      if (place.kind === "conversation") conversations.add(place.id);
      if (place.kind === "unplaced") conversations.add(UNPLACED_CONVERSATION);
    });
    counts.set(epicId, conversations.size);
    if (conversations.has(UNPLACED_CONVERSATION)) uncounted.add(epicId);
  }
  return { counts, uncounted };
}

/** Where a chat of a task stands in its panel. */
type ChatPlace =
  /** It counts toward `id`, a bot or thread the panel lists. */
  | { readonly kind: "conversation"; readonly id: string }
  /** The panel lists no conversation it counts toward. */
  | { readonly kind: "hidden" }
  /** The task's chats do not say where it belongs yet. */
  | { readonly kind: "unplaced" };

const HIDDEN: ChatPlace = { kind: "hidden" };
const UNPLACED: ChatPlace = { kind: "unplaced" };

/** The conversation every unplaced request counts toward, in one task. */
const UNPLACED_CONVERSATION = "unplaced";

function placeOf(
  chatId: string,
  ancestry: TaskAncestry | undefined,
): ChatPlace {
  if (ancestry === undefined) return UNPLACED;
  const {
    chats: { byId: chats },
    census,
  } = ancestry;
  const id = conversationOf(chatId, chats, census);
  if (Object.hasOwn(chats, id)) {
    return isListedConversation(chats[id], chats, census)
      ? { kind: "conversation", id }
      : HIDDEN;
  }
  return ancestry.chatsListed ? HIDDEN : UNPLACED;
}

/**
 * Whether the panel lists a chat as a conversation: one of its bots, or an
 * active thread of one.
 */
function isListedConversation(
  chat: ChatProjection,
  chats: ChatsSlice["byId"],
  census: TaskChatCensus,
): boolean {
  if (isListedBot(chat, census)) return true;
  const record = classifiableChat(chat);
  if (record.archivedAt !== null || record.threadOf === null) return false;
  if (classifyTaskChat(record, census) !== "thread") return false;
  const botId = record.threadOf;
  return Object.hasOwn(chats, botId) && isListedBot(chats[botId], census);
}

function isListedBot(chat: ChatProjection, census: TaskChatCensus): boolean {
  return botsForPane([classifiableChat(chat)], census).length > 0;
}

/**
 * The bot or thread a chat belongs to, by the panel's own classification:
 * an agent's chat answers to its parent, up to the first chat that is not an
 * agent. Where an agent's parent is a chat, the census decides it, so its
 * artifacts are not needed.
 */
function conversationOf(
  chatId: string,
  chats: ChatsSlice["byId"],
  census: TaskChatCensus,
): string {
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
    } else {
      return id;
    }
  }
  return id;
}
