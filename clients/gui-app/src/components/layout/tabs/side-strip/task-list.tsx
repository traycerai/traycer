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
import { ChevronRight } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useActiveHeaderTab } from "@/components/epic-canvas/dnd/dnd-store";
import { VERTICAL_STRIP_AXIS } from "@/components/epic-canvas/dnd/strip-axis";
import { useOpenIntroDrafts } from "@/components/task-bots/intro-drafts";
import { useNewConversationTargets } from "@/components/task-bots/intro-draft-list";
import { NewConversationActionsHost } from "@/components/task-bots/new-conversation-actions-host";
import { TaskCardDialogsHost } from "./task-card-status";
import { HostLocalTasksProbes } from "./host-local-tasks-probe";
import {
  TaskListLoneSectionHostWord,
  TaskListSectionHeading,
} from "./task-list-section-heading";
import { TaskListSectionNew } from "./task-list-section-new";
import { useTaskListLoneSectionStore } from "./task-list-lone-section";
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
import { blockDropEdge, rowDropSide, stripDropLine } from "../strip-drop-line";
import type { TabStripController } from "../tab-strip-controller";
import { stripRowsOf } from "../tab-strip-rows";
import { useStripScroller } from "../use-strip-scroller";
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
import { SideTabGroupBlock } from "./side-tab-group-block";
import { SideTabGroupLabel } from "./side-tab-group-label";
import {
  groupTaskList,
  tickedEnvironmentIds,
  type TaskListModel,
  type TaskListSection,
} from "./task-list-grouping";
import { useTaskListInDrawer } from "./task-list-in-drawer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { TaskListFoldMark, TaskListFoldMarkWords } from "./task-list-row";
import { TaskListChatIndicatorScope } from "./task-summary-bots";
import { TaskListTabItem } from "./task-list-tab-item";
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
  readonly panelExpanded: boolean;
  readonly onTogglePanel: (() => void) | null;
  readonly draggedItemId: string | null;
}

/**
 * The window's open tabs as the task list: each tab a row, in a section for
 * the environment its task is in, the section's factories first and then its
 * tasks, each in the strip's own order. Closing a tab removes its row; a
 * task opened anywhere else gets one.
 *
 * A section's factories and its tasks are each a lane of the strip's drag: a
 * row reorders among the rows of its kind in its section, and the strip order
 * it writes is the one every other tab presentation reads. The drawn order is
 * published for the tab-number and next/previous shortcuts, and numbers the
 * Alt-digit badges.
 */
export function TaskList(props: {
  readonly controller: TabStripController;
  readonly edge: EdgeSide;
}): ReactNode {
  const { controller, edge } = props;
  const environments = useTaskListEnvironments();
  const excludedEnvironmentIds = useSideTabStripStore(
    (state) => state.excludedEnvironmentIds,
  );
  const foldedSectionKeys = useSideTabStripStore(
    (state) => state.foldedSectionKeys,
  );
  const tickedIds = useMemo(
    () => tickedEnvironmentIds(environments, excludedEnvironmentIds),
    [environments, excludedEnvironmentIds],
  );
  const items = useHeaderStripItems();
  const stripRows = useMemo(
    () =>
      stripRowsOf(
        controller.headerItemIds,
        controller.layoutItems,
        controller.groups,
        controller.customizations,
      ),
    [
      controller.headerItemIds,
      controller.layoutItems,
      controller.groups,
      controller.customizations,
    ],
  );
  const introDrafts = useOpenIntroDrafts();
  const { rows, facts } = useTaskListRows({
    tabs: controller.tabs,
    stripRows,
    items,
    introDrafts,
    environments,
    tickedIds,
    activeItemId: controller.activeItemId,
  });
  const openEpicIds = facts.openEpicIds;
  const activeRow =
    rows.find((row) => row.itemId === controller.activeItemId) ?? null;
  const model = useMemo(
    () =>
      groupTaskList({
        rows,
        environments,
        viewerId: facts.viewerId,
        tickedIds,
        openTaskId: activeRow?.id ?? null,
      }),
    [activeRow?.id, environments, facts.viewerId, rows, tickedIds],
  );
  const newTargets = useNewConversationTargets(model);
  const needsYouPrompts = useNeedsYouPrompts();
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
  const drawn = useMemo(
    () => drawnSections(model, foldedSectionKeys, controller.activeItemId),
    [controller.activeItemId, foldedSectionKeys, model],
  );
  const { keys, offsets } = useMemo(() => visualOrderOf(drawn), [drawn]);
  useLoneSectionPublished(drawn);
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
  // that keeps its menu row and so this list. The desktop column comes back
  // on the panel it had open.
  const columnDrawn = !useIsMobileViewport() && !inDrawer;
  const onTogglePanel = useCallback(() => {
    if (activeTabId === null) return;
    if (!columnDrawn && !panelShown && activeEpicId !== null) {
      showTaskPanel(activeEpicId, "bots", null);
      return;
    }
    useLeftPanelStore.getState().toggleMainCollapsed(activeTabId);
  }, [activeEpicId, activeTabId, columnDrawn, panelShown]);
  const handlers = useSideStripHandlers(controller);
  const [listNode, setListNode] = useState<HTMLDivElement | null>(null);
  const { setScrollerNode, flushPendingReveal } = useStripScroller({
    axis: VERTICAL_STRIP_AXIS,
    activeItemId: controller.activeItemId,
    itemCount: controller.headerItemIds.length,
    extraRef: setListNode,
  });
  useSectionFocusKept(listNode, drawn, flushPendingReveal);
  const draggedItemId = useActiveHeaderTab()?.stripItemId ?? null;
  const context: RowContext = {
    controller,
    handlers,
    needsYouByEpic: needsYou.counts,
    needsYouUncounted: needsYou.uncounted,
    workingById,
    memberOffsets: offsets,
    listHostId: facts.listHostId,
    panelExpanded: activeTabId !== null && panelShown,
    onTogglePanel: activeTabId === null ? null : onTogglePanel,
    draggedItemId,
  };
  return (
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
            headed={drawn.length > 1}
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
  );
}

/**
 * A section as the list draws it: folded, only the active tab's row, so the
 * person still sees where they are. The only section is never folded: it has
 * no heading to unfold it by. Its stored fold is kept, and applies again once
 * a second section is drawn.
 */
interface DrawnSection {
  readonly key: string;
  readonly heading: string;
  readonly bucket: TaskListSection["bucket"];
  readonly hostId: string | null;
  readonly folded: boolean;
  /** How many rows the section holds, drawn or not. */
  readonly count: number;
  readonly factories: readonly TaskListTabRow[];
  readonly tasks: readonly TaskListTabRow[];
  /** The rows the fold hides, which the header's mark stands for. */
  readonly hidden: readonly TaskListTabRow[];
}

function drawnSections(
  model: TaskListModel<TaskListTabRow>,
  foldedKeys: readonly string[],
  activeItemId: string | null,
): readonly DrawnSection[] {
  const lone = model.sections.length === 1;
  return model.sections.map((section) => {
    const folded = !lone && foldedKeys.includes(section.key);
    const shown = (rows: readonly TaskListTabRow[]) =>
      folded ? rows.filter((row) => row.itemId === activeItemId) : rows;
    const factories = shown(section.factories);
    const tasks = shown(section.tasks);
    return {
      key: section.key,
      heading: section.heading,
      bucket: section.bucket,
      hostId: section.hostId,
      folded,
      count: section.factories.length + section.tasks.length,
      factories,
      tasks,
      hidden: folded
        ? [...section.factories, ...section.tasks].filter(
            (row) => !factories.includes(row) && !tasks.includes(row),
          )
        : [],
    };
  });
}

/**
 * Publishes the list's only section, for the environment switcher's row to
 * draw its "+"; `null` while the list draws none or several, and once the list
 * is gone.
 */
function useLoneSectionPublished(drawn: readonly DrawnSection[]): void {
  const lone = drawn.length === 1 ? (drawn[0] ?? null) : null;
  const key = lone?.key ?? null;
  const heading = lone?.heading ?? null;
  const bucket = lone?.bucket ?? null;
  const hostId = lone?.hostId ?? null;
  // In a layout effect, so the switcher's row draws the "+" (or drops it) in
  // the same frame as the list draws or drops the heading.
  useLayoutEffect(() => {
    const section =
      key === null || heading === null || bucket === null
        ? null
        : { key, heading, bucket, hostId };
    useTaskListLoneSectionStore.setState({ section });
    return () => {
      if (useTaskListLoneSectionStore.getState().section === section) {
        useTaskListLoneSectionStore.setState({ section: null });
      }
    };
  }, [bucket, heading, hostId, key]);
}

/** A control of the list's sections that had focus: a "+", a fold, or a row. */
interface FocusedSectionControl {
  readonly element: HTMLElement;
  readonly kind: "new" | "fold" | "row";
  /** The section it belongs to. */
  readonly key: string;
}

/**
 * Keeps keyboard focus in the list's controls as its sections come and go.
 * With one section its "+" is beside the switcher and it has no fold; with
 * two, each has both under its heading; and a fold that applies again can
 * hide a row. When the control that had focus goes with such a change, focus
 * moves to its section's nearest control that is drawn: the "+" for a "+" or
 * a fold, the fold for a row, else the switcher. Focus anywhere else, or
 * still on a drawn control, is left alone.
 */
function useSectionFocusKept(
  list: HTMLElement | null,
  drawn: readonly DrawnSection[],
  flushPendingReveal: () => void,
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
    // After the switcher's row has drawn this change too: it reads the only
    // section from a store the list sets in a layout effect, which React
    // renders before the task ends.
    queueMicrotask(() => {
      const control = last.current;
      if (control === null || control.element.isConnected) return;
      const active = list.ownerDocument.activeElement;
      if (active !== null && active !== list.ownerDocument.body) return;
      last.current = null;
      const replacement = replacementOf(focusRootOf(list), control);
      if (replacement === null) return;
      // The selected row can be far from the control that inherits focus.
      // Let focus scroll last, even on a switch that kept the same row count.
      flushPendingReveal();
      replacement.focus();
    });
  }, [list, drawn, flushPendingReveal]);
}

/** What holds the list and the switcher's row: the strip, or the phone's drawer. */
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
  const add = element.closest<HTMLElement>("[data-section-new]");
  if (add?.dataset.sectionNew !== undefined) {
    return { element, kind: "new", key: add.dataset.sectionNew };
  }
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
  const ofSection = (attribute: "sectionNew" | "sectionFold") =>
    Array.from(
      root.querySelectorAll<HTMLElement>(
        attribute === "sectionNew"
          ? "[data-section-new]"
          : "[data-section-fold]",
      ),
    ).find((element) => element.dataset[attribute] === control.key) ?? null;
  const order =
    control.kind === "row"
      ? [ofSection("sectionFold"), ofSection("sectionNew")]
      : [ofSection("sectionNew"), ofSection("sectionFold")];
  return (
    order.find((element) => element !== null) ??
    root.querySelector<HTMLElement>(
      '[data-testid="task-list-environment-switcher"]',
    )
  );
}

/** The drawn tabs' keys in order, and the tabs drawn before each item. */
function visualOrderOf(sections: readonly DrawnSection[]): {
  readonly keys: ReadonlyArray<string>;
  readonly offsets: ReadonlyMap<string, number>;
} {
  const keys: string[] = [];
  const offsets = new Map<string, number>();
  for (const section of sections) {
    for (const row of [...section.factories, ...section.tasks]) {
      offsets.set(row.itemId, keys.length);
      keys.push(...row.memberTabs.map((tab) => tabRefKey(tab)));
    }
  }
  return { keys, offsets };
}

/**
 * One environment's section, as the task sidebar draws its stacked
 * sections: a header that folds it and starts something in it, then its
 * factories and its tasks, each a drag lane of its own. A line parts it from
 * the section above. The only section has no header (`headed` false): its
 * "+" is in the environment switcher's row.
 */
function TaskListSectionBlock(props: {
  readonly section: DrawnSection;
  readonly first: boolean;
  readonly headed: boolean;
  readonly context: RowContext;
}): ReactNode {
  const { section, context } = props;
  return (
    <div
      data-task-list-section={section.key}
      className={cn(
        "flex flex-col gap-0.5",
        !props.first && "mt-1 border-t border-border/60",
      )}
    >
      {props.headed ? (
        <TaskListSectionHeader section={section} context={context} />
      ) : (
        <TaskListLoneSectionHostWord hostId={section.hostId} />
      )}
      <TaskListLaneRows
        rows={section.factories}
        lane={`${section.key}:factory`}
        context={context}
      />
      <TaskListLaneRows
        rows={section.tasks}
        lane={`${section.key}:task`}
        context={context}
      />
    </div>
  );
}

/**
 * A section's header: its fold, which carries its name and count, its mark
 * while folded, and its "+".
 */
function TaskListSectionHeader(props: {
  readonly section: DrawnSection;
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
    ? DRAWER_SECTION_HEADER_BOX
    : STRIP_SECTION_HEADER_BOX;
  return (
    <div
      className={cn("flex shrink-0 items-center gap-1 ps-1.5 pe-1", box.row)}
    >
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
          bucket={section.bucket}
          hostId={section.hostId}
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
      <TaskListSectionNew section={section} buttonClassName={box.add} />
    </div>
  );
}

/** A section header's classes: on its row, and on its "+". */
interface SectionHeaderBox {
  readonly row: string;
  readonly add: string;
}

const STRIP_SECTION_HEADER_BOX: SectionHeaderBox = {
  row: "h-9",
  add: "size-6",
};
/**
 * In the phone's drawer, a 34px row 6px below what is above it, its "+"
 * 30px so it stays inside the row's line.
 */
const DRAWER_SECTION_HEADER_BOX: SectionHeaderBox = {
  row: "mt-1.5 h-8.5",
  add: "size-7.5",
};

/** A run of rows in one tab group, or a row in none. */
type SectionSegment =
  | { readonly kind: "row"; readonly row: TaskListTabRow }
  | {
      readonly kind: "group";
      readonly key: string;
      readonly start: NonNullable<TaskListTabRow["group"]>;
      readonly rows: readonly TaskListTabRow[];
    };

function segmentsOf(
  rows: readonly TaskListTabRow[],
): readonly SectionSegment[] {
  const segments: SectionSegment[] = [];
  let open: TaskListTabRow[] | null = null;
  let openGroupId: string | null = null;
  for (const row of rows) {
    const groupId = row.group?.groupId ?? null;
    if (row.group === null) {
      open = null;
      openGroupId = null;
      segments.push({ kind: "row", row });
    } else if (open !== null && openGroupId === groupId) {
      open.push(row);
    } else {
      open = [row];
      openGroupId = groupId;
      segments.push({
        kind: "group",
        key: row.itemId,
        start: row.group,
        rows: open,
      });
    }
  }
  return segments;
}

/**
 * One lane's rows: a section's factories, or its tasks. A tab dragged inside
 * the lane reorders among the rows it draws, so its drop line counts them and
 * no other lane shows one; any other drag (a tile dropped on the list) lands
 * by strip index.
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
          laneRows.map((row) => row.group?.groupId ?? null),
          controller.dropIndicatorIndex,
          controller.dropGroupId,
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
  const item = (row: TaskListTabRow): ReactNode => (
    <TaskListRowItem
      key={row.itemId}
      row={row}
      lane={lane}
      dropIndicator={dropIndicatorOfRow(row)}
      context={context}
    />
  );
  const rows = segmentsOf(laneRows).map((segment) => {
    if (segment.kind === "row") return item(segment.row);
    return (
      <SideTabGroupBlock
        key={segment.key}
        groupId={segment.start.groupId}
        color={segment.start.group.color}
        collapsed={null}
        lane={lane}
        dropEdge={blockDropEdge(dropLine, segment.start.groupId)}
        header={
          <SideTabGroupLabel
            groupId={segment.start.groupId}
            group={segment.start.group}
            onClose={controller.onCloseGroup}
          />
        }
      >
        {segment.rows.map((row) => item(row))}
      </SideTabGroupBlock>
    );
  });
  return (
    <div data-strip-section className={TASK_LIST_SECTION_ROWS_CLASS}>
      {rows}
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
        inBlock={row.group !== null}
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
    />
  );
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
