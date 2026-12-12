import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ChevronDown, ChevronRight, CircleHelp, Plus } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useActiveHeaderTab } from "@/components/epic-canvas/dnd/dnd-store";
import { VERTICAL_STRIP_AXIS } from "@/components/epic-canvas/dnd/strip-axis";
import { useOpenIntroDrafts } from "@/components/task-bots/intro-drafts";
import { useNewConversationTargets } from "@/components/task-bots/intro-draft-list";
import { NewConversationActionsHost } from "@/components/task-bots/new-conversation-actions-host";
import { TaskCardDialogsHost } from "./task-card-status";
import { HostLocalTasksProbes } from "./host-local-tasks-probe";
import { TaskListSectionHeading } from "./task-list-section-heading";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import { showTaskPanel } from "@/components/task-bots/task-panel/task-panel-open";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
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
import {
  useSideTabStripStore,
  type TaskListCategoryId,
} from "@/stores/layout/side-tab-strip-store";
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
import { openNewFactory } from "./open-new-factory";
import {
  dropIndicatorOf,
  type DropIndicator,
  type SideStripHandlers,
} from "./side-strip-item-input";
import { SideStripItem } from "./side-strip-item";
import { moveFocusByArrow, useSideStripHandlers } from "./side-strip-handlers";
import {
  SIDE_STRIP_LIST_CLASS,
  SIDE_STRIP_SECTION_HEADER_CLASS,
  TASK_LIST_ENVIRONMENT_ROWS_CLASS,
  TASK_LIST_FLUSH_ROWS_CLASS,
} from "./side-strip-tokens";
import { SideTabGroupBlock } from "./side-tab-group-block";
import { SideTabGroupLabel } from "./side-tab-group-label";
import {
  groupTaskList,
  tickedEnvironmentIds,
  type TaskListCategory,
  type TaskListModel,
  type TaskListSection,
} from "./task-list-grouping";
import { FactoryExplainerDialog, TaskListEmptyCard } from "./task-list-empty";
import { useTaskListInDrawer } from "./task-list-in-drawer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { TaskListFoldMark, TaskListFoldMarkWords } from "./task-list-row";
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
 * The window's open tabs as the task list: each tab a row, under Factories or
 * Tasks and the environment its task is in, in the strip's own order within
 * each. Closing a tab removes its row; a task opened anywhere else gets one.
 *
 * Each environment's rows are a lane of the strip's drag: a row reorders
 * among its section's rows, and the strip order it writes is the one every
 * other tab presentation reads. The drawn order is published for the
 * tab-number and next/previous shortcuts, and numbers the Alt-digit badges.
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
  const factoriesFolded = useSideTabStripStore(
    (state) => state.factoriesFolded,
  );
  const tasksFolded = useSideTabStripStore((state) => state.tasksFolded);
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
  const newTargets = useNewConversationTargets({
    model,
    environments,
    tickedIds,
  });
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
  const foldedFor = useCallback(
    (kind: TaskListCategory["kind"]): boolean =>
      kind === "factory" ? factoriesFolded : tasksFolded,
    [factoriesFolded, tasksFolded],
  );
  const drawn = useMemo(
    () => drawnSections(model, foldedFor, controller.activeItemId),
    [controller.activeItemId, foldedFor, model],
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
  const setScrollerNode = useStripScroller({
    axis: VERTICAL_STRIP_AXIS,
    activeItemId: controller.activeItemId,
    itemCount: controller.headerItemIds.length,
    extraRef: null,
  });
  const draggedItemId = useActiveHeaderTab()?.stripItemId ?? null;
  const [explainingFactories, setExplainingFactories] = useState(false);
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
      {model.categories.map((category) => (
        <TaskListCategoryRows
          key={category.kind}
          category={category}
          folded={foldedFor(category.kind)}
          drawn={drawn.filter((section) => section.kind === category.kind)}
          context={context}
          onToggleFold={() => {
            useSideTabStripStore
              .getState()
              .setCategoryFolded(
                storeCategoryId(category.kind),
                !foldedFor(category.kind),
              );
          }}
          onExplainFactories={() => {
            setExplainingFactories(true);
          }}
        />
      ))}
      <NewConversationActionsHost targets={newTargets} />
      <TaskCardDialogsHost />
      <HostLocalTasksProbes
        taskIdsByHost={facts.unkindedIdsByHost}
        userId={facts.viewerId}
      />
      {/* Here rather than in the card, which goes once a factory is listed. */}
      <FactoryExplainerDialog
        open={explainingFactories}
        onOpenChange={setExplainingFactories}
      />
    </div>
  );
}

/** One section's rows as the list draws them, with the category it is in. */
interface DrawnSection {
  readonly kind: TaskListCategory["kind"];
  readonly section: TaskListSection<TaskListTabRow>;
}

/**
 * The sections each category draws: all of them, or in a folded category
 * only the active tab's row, so the person still sees where they are.
 */
function drawnSections(
  model: TaskListModel<TaskListTabRow>,
  foldedFor: (kind: TaskListCategory["kind"]) => boolean,
  activeItemId: string | null,
): readonly DrawnSection[] {
  const drawn: DrawnSection[] = [];
  for (const category of model.categories) {
    const folded = foldedFor(category.kind);
    for (const section of category.sections) {
      const rows = folded
        ? section.rows.filter((row) => row.itemId === activeItemId)
        : section.rows;
      if (folded && rows.length === 0) continue;
      drawn.push({ kind: category.kind, section: { ...section, rows } });
    }
  }
  return drawn;
}

/** The drawn tabs' keys in order, and the tabs drawn before each item. */
function visualOrderOf(sections: readonly DrawnSection[]): {
  readonly keys: ReadonlyArray<string>;
  readonly offsets: ReadonlyMap<string, number>;
} {
  const keys: string[] = [];
  const offsets = new Map<string, number>();
  for (const { section } of sections) {
    for (const row of section.rows) {
      offsets.set(row.itemId, keys.length);
      keys.push(...row.memberTabs.map((tab) => tabRefKey(tab)));
    }
  }
  return { keys, offsets };
}

/** The heading's count as words: "4 open tasks", "1 open factory". */
function openCountWords(kind: "factory" | "task", count: number): string {
  if (kind === "factory") {
    return `${String(count)} open ${count === 1 ? "factory" : "factories"}`;
  }
  return `${String(count)} open ${count === 1 ? "task" : "tasks"}`;
}

function TaskListCategoryRows(props: {
  readonly category: TaskListCategory<TaskListTabRow>;
  readonly folded: boolean;
  readonly drawn: readonly DrawnSection[];
  readonly context: RowContext;
  readonly onToggleFold: () => void;
  readonly onExplainFactories: () => void;
}): ReactNode {
  const { category, context } = props;
  // In the drawer an empty Factories group is its heading alone, whose ?
  // opens what the card says: on a phone the card would take a quarter of the
  // screen every time the list opens.
  const explainsInHeading =
    useTaskListInDrawer() &&
    category.kind === "factory" &&
    category.count === 0;
  return (
    <>
      <TaskListCategoryHeader
        category={category}
        folded={props.folded}
        context={context}
        explainsInHeading={explainsInHeading}
        onToggleFold={props.onToggleFold}
        onExplainFactories={props.onExplainFactories}
      />
      {props.folded || category.count > 0 || explainsInHeading ? null : (
        <TaskListEmptyCard
          kind={category.kind}
          onExplainFactories={props.onExplainFactories}
        />
      )}
      {props.drawn.map(({ section }) => (
        <TaskListSectionRows
          key={section.key}
          section={section}
          heading={props.folded ? null : section.heading}
          context={context}
        />
      ))}
    </>
  );
}

/** A category's header row: its name and count that fold it, its mark while folded, and its buttons. */
function TaskListCategoryHeader(props: {
  readonly category: TaskListCategory<TaskListTabRow>;
  readonly folded: boolean;
  readonly context: RowContext;
  readonly explainsInHeading: boolean;
  readonly onToggleFold: () => void;
  readonly onExplainFactories: () => void;
}): ReactNode {
  const { category, context } = props;
  const needsYou = category.sections.some((section) =>
    section.rows.some((row) => (context.needsYouByEpic.get(row.id) ?? 0) > 0),
  );
  const working = category.sections.some((section) =>
    section.rows.some((row) => (context.workingById.get(row.id) ?? 0) > 0),
  );
  const name = category.kind === "factory" ? "Factories" : "Tasks";
  const showLabel = props.folded
    ? `Show ${name.toLowerCase()}`
    : `Hide ${name.toLowerCase()}`;
  const countId = useId();
  const markId = useId();
  // Folded, the header's mark stands for its rows, and describes the toggle.
  const marked = props.folded && (needsYou || working);
  const box = useTaskListInDrawer()
    ? DRAWER_CATEGORY_HEADER_BOX
    : STRIP_CATEGORY_HEADER_BOX;
  return (
    <div className={cn("flex items-center", box.row)}>
      <button
        type="button"
        className={cn(
          SIDE_STRIP_SECTION_HEADER_CLASS,
          "w-auto min-w-0",
          box.name,
        )}
        aria-expanded={!props.folded}
        aria-label={showLabel}
        aria-describedby={marked ? `${countId} ${markId}` : countId}
        onClick={props.onToggleFold}
      >
        <span className="truncate">{name}</span>
        {/* A count, not a word of the label: none of the label's weight,
            tracking or colour, and a step apart from it. */}
        <span
          aria-hidden
          className="ms-0.5 shrink-0 font-normal tracking-normal text-muted-foreground tabular-nums"
        >
          {category.count}
        </span>
        <span id={countId} className="sr-only">
          {openCountWords(category.kind, category.count)}
        </span>
        {props.folded ? (
          <ChevronRight className="size-3 shrink-0" aria-hidden />
        ) : (
          <ChevronDown className="size-3 shrink-0" aria-hidden />
        )}
      </button>
      {/* Unfolded, the rows carry their own marks; folded, this one stands for the rows it hides. */}
      {props.folded ? (
        <span className="ms-auto flex shrink-0 items-center px-1.5">
          <TaskListFoldMark needsYou={needsYou} working={working} />
          <TaskListFoldMarkWords
            id={markId}
            needsYou={needsYou}
            working={working}
          />
        </span>
      ) : null}
      <TaskListCategoryButtons
        kind={category.kind}
        folded={props.folded}
        explains={props.explainsInHeading}
        buttonClassName={box.add}
        onToggleFold={props.onToggleFold}
        onExplainFactories={props.onExplainFactories}
      />
    </div>
  );
}

/**
 * A category header's buttons: the ? that explains factories where the
 * header stands for an empty Factories group, then the + that starts one. The
 * first of them takes the row's free space while the category is unfolded.
 */
function TaskListCategoryButtons(props: {
  readonly kind: TaskListCategory["kind"];
  readonly folded: boolean;
  readonly explains: boolean;
  readonly buttonClassName: string;
  readonly onToggleFold: () => void;
  readonly onExplainFactories: () => void;
}): ReactNode {
  const newLabel = props.kind === "factory" ? "New factory" : "New task";
  const startNew =
    props.kind === "task"
      ? () => {
          startNewTask({ replace: false });
        }
      : openNewFactory;
  return (
    <>
      {props.explains ? (
        <TooltipWrapper
          label={EXPLAIN_FACTORIES_LABEL}
          side="bottom"
          sideOffset={undefined}
          align={undefined}
        >
          <button
            type="button"
            className={cn(
              CATEGORY_HEADER_ICON_BUTTON_CLASS,
              props.buttonClassName,
              !props.folded && "ms-auto",
            )}
            aria-label={EXPLAIN_FACTORIES_LABEL}
            aria-haspopup="dialog"
            onClick={props.onExplainFactories}
          >
            <CircleHelp className="size-3.5" aria-hidden />
          </button>
        </TooltipWrapper>
      ) : null}
      <TooltipWrapper
        label={newLabel}
        side="bottom"
        sideOffset={undefined}
        align={undefined}
      >
        <button
          type="button"
          className={cn(
            CATEGORY_HEADER_ICON_BUTTON_CLASS,
            props.buttonClassName,
            !props.folded && !props.explains && "ms-auto",
          )}
          aria-label={newLabel}
          onClick={() => {
            if (props.folded) props.onToggleFold();
            startNew();
          }}
        >
          <Plus className="size-3.5" aria-hidden />
        </button>
      </TooltipWrapper>
    </>
  );
}

const EXPLAIN_FACTORIES_LABEL = "What is a factory?";

/** A category header's icon buttons: its + and, in the drawer, its ?. */
const CATEGORY_HEADER_ICON_BUTTON_CLASS =
  "flex shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50";

/** A category header's classes: on its row, on its name, and on its buttons. */
interface CategoryHeaderBox {
  readonly row: string;
  readonly name: string;
  readonly add: string;
}

const STRIP_CATEGORY_HEADER_BOX: CategoryHeaderBox = {
  row: "",
  name: "",
  add: "size-6",
};
/**
 * In the phone's drawer, a 34px row 6px below what is above it, its name and
 * its buttons each 30px so all stay inside the row's line.
 */
const DRAWER_CATEGORY_HEADER_BOX: CategoryHeaderBox = {
  row: "mt-1.5 h-8.5",
  name: "h-7.5 py-0",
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
 * One environment's rows under its heading. A tab dragged inside the section
 * reorders among the rows it draws, so its drop line counts them and no other
 * section shows one; any other drag (a tile dropped on the list) lands by
 * strip index.
 */
function TaskListSectionRows(props: {
  readonly section: TaskListSection<TaskListTabRow>;
  readonly heading: string | null;
  readonly context: RowContext;
}): ReactNode {
  const { section, context } = props;
  const { controller } = context;
  const draggedPosition = section.rows.findIndex(
    (row) => row.itemId === context.draggedItemId,
  );
  const dropLine =
    draggedPosition < 0
      ? null
      : stripDropLine(
          section.rows.map((row) => row.group?.groupId ?? null),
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
      : rowDropSide(dropLine, section.rows.indexOf(row));
  const item = (row: TaskListTabRow): ReactNode => (
    <TaskListRowItem
      key={row.itemId}
      row={row}
      lane={section.key}
      dropIndicator={dropIndicatorOfRow(row)}
      context={context}
    />
  );
  const rows = segmentsOf(section.rows).map((segment) => {
    if (segment.kind === "row") return item(segment.row);
    return (
      <SideTabGroupBlock
        key={segment.key}
        groupId={segment.start.groupId}
        color={segment.start.group.color}
        collapsed={null}
        lane={section.key}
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
  // One parent whether the heading is drawn or not, so a second group
  // appearing or going keeps the rows mounted, with their focus and any
  // rename in progress.
  return (
    <>
      {props.heading === null ? null : (
        <TaskListSectionHeading
          heading={props.heading}
          hostId={section.hostId}
        />
      )}
      {/* Under its heading, the guide says whose rows these are. */}
      <div
        data-strip-section
        className={
          props.heading === null
            ? TASK_LIST_FLUSH_ROWS_CLASS
            : TASK_LIST_ENVIRONMENT_ROWS_CLASS
        }
      >
        {rows}
      </div>
    </>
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
      workingCount={context.workingById.get(row.id) ?? 0}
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

function storeCategoryId(kind: TaskListCategory["kind"]): TaskListCategoryId {
  return kind === "factory" ? "factories" : "tasks";
}
