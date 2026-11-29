import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useActiveHeaderTab } from "@/components/epic-canvas/dnd/dnd-store";
import { VERTICAL_STRIP_AXIS } from "@/components/epic-canvas/dnd/strip-axis";
import { useOpenIntroDrafts } from "@/components/task-bots/intro-drafts";
import { useNewConversationTargets } from "@/components/task-bots/intro-draft-list";
import { NewConversationActionsHost } from "@/components/task-bots/new-conversation-actions-host";
import { TaskCardDialogsHost } from "./task-card-status";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import { showTaskPanel } from "@/components/task-bots/task-panel/task-panel-open";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { stoppedAtByChat } from "@/components/task-bots/task-panel/task-bots-model";
import {
  botsForPane,
  censusOf,
  classifiableChat,
  classifyTaskChat,
  type TaskChatCensus,
} from "@/lib/bots-in-tasks";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import { useActiveEpicHandle } from "@/lib/commands/sources/open/use-active-epic-projection";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { cn } from "@/lib/utils";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEpicsWorkingCounts } from "@/stores/agent-activity-store";
import type {
  ChatProjection,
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
  useTurnOutcomeRows,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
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
} from "./side-strip-tokens";
import { SideTabGroupBlock } from "./side-tab-group-block";
import { SideTabGroupLabel } from "./side-tab-group-label";
import {
  groupTaskList,
  taskListEnvironments,
  tickedEnvironmentIds,
  type TaskListCategory,
  type TaskListModel,
  type TaskListSection,
} from "./task-list-grouping";
import { FactoryExplainerDialog, TaskListEmptyCard } from "./task-list-empty";
import { useTaskListInDrawer } from "./task-list-in-drawer";
import { TaskListFoldMark } from "./task-list-row";
import { TaskListTabItem } from "./task-list-tab-item";
import {
  taskListTabRows,
  useOpenTaskFacts,
  type TaskListTabRow,
} from "./task-list-tab-rows";

const EMPTY_DIRECTORY: readonly [] = [];

/** What a row of the list reads besides its own tab. */
interface RowContext {
  readonly controller: TabStripController;
  readonly handlers: SideStripHandlers;
  readonly needsYouByEpic: ReadonlyMap<string, number>;
  readonly workingById: ReadonlyMap<string, number>;
  /** When each task's last finished turn failed, for a task whose last one did. */
  readonly stoppedAtByEpic: ReadonlyMap<string, number>;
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
  const environmentsQuery = useEnvironmentListQuery(true);
  const excludedEnvironmentIds = useSideTabStripStore(
    (state) => state.excludedEnvironmentIds,
  );
  const factoriesFolded = useSideTabStripStore(
    (state) => state.factoriesFolded,
  );
  const tasksFolded = useSideTabStripStore((state) => state.tasksFolded);
  const directory = environmentsQuery.data?.environments ?? EMPTY_DIRECTORY;
  const environments = useMemo(
    () => taskListEnvironments(directory),
    [directory],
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
  const openEpicIds = useMemo(() => {
    const ids = new Set<string>();
    for (const tab of controller.tabs) {
      if (tab.kind === "epic") ids.add(tab.epicId);
    }
    return [...ids].sort();
  }, [controller.tabs]);
  const facts = useOpenTaskFacts(openEpicIds);
  const introDrafts = useOpenIntroDrafts();
  const rows = useMemo(
    () =>
      taskListTabRows({
        stripRows,
        items,
        facts: facts.byId,
        introDrafts,
        environments,
        tickedIds,
        viewerId: facts.viewerId,
      }),
    [
      environments,
      facts.byId,
      facts.viewerId,
      introDrafts,
      items,
      stripRows,
      tickedIds,
    ],
  );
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
  const selectedAncestry = useTaskAncestry(activeEpicId);
  const needsYouByEpic = useMemo(
    () => needsYouConversationsByEpic(needsYouPrompts, selectedAncestry),
    [needsYouPrompts, selectedAncestry],
  );
  const turnOutcomeRows = useTurnOutcomeRows();
  const stoppedAtByEpic = useMemo(
    () =>
      lastTurnFailedAtByEpic(turnOutcomeRows, openEpicIds, selectedAncestry),
    [turnOutcomeRows, openEpicIds, selectedAncestry],
  );
  const workingLookups = useMemo(
    () =>
      new Map(
        openEpicIds.map((epicId) => [
          epicId,
          conversationLookupOf(epicId, selectedAncestry),
        ]),
      ),
    [openEpicIds, selectedAncestry],
  );
  const workingCounts = useEpicsWorkingCounts(
    openEpicIds,
    (epicId, agentId) => {
      const lookup = workingLookups.get(epicId);
      return lookup === undefined || placeOf(agentId, lookup).kind !== "hidden";
    },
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
  // A task's panel opens on its bots, whichever view it showed last.
  const onTogglePanel = useCallback(() => {
    if (activeTabId === null) return;
    if (!panelShown && activeEpicId !== null) {
      showTaskPanel(activeEpicId, "bots", null);
      return;
    }
    useLeftPanelStore.getState().toggleMainCollapsed(activeTabId);
  }, [activeEpicId, activeTabId, panelShown]);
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
    needsYouByEpic,
    workingById,
    stoppedAtByEpic,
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
  const newLabel = category.kind === "factory" ? "New factory" : "New task";
  const startNew = category.kind === "task" ? startNewTask : openNewFactory;
  const countId = useId();
  const box = useTaskListInDrawer()
    ? DRAWER_CATEGORY_HEADER_BOX
    : STRIP_CATEGORY_HEADER_BOX;
  return (
    <>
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
          aria-describedby={countId}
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
          </span>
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
              "flex shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
              box.add,
              !props.folded && "ms-auto",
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
      </div>
      {props.folded || category.count > 0 ? null : (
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

/** A category header's classes: on its row, on its name, and on its +. */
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
 * its + each 30px so both stay inside the row's line.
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
  if (props.heading === null) return rows;
  return (
    <>
      <div className="flex h-6 shrink-0 items-center px-2 text-ui-xs text-muted-foreground">
        <span className="truncate">{props.heading}</span>
      </div>
      {/* Under its heading, so the guide says whose rows these are. */}
      <div data-strip-section className={TASK_LIST_ENVIRONMENT_ROWS_CLASS}>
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
      needsYouCount={context.needsYouByEpic.get(row.id) ?? 0}
      workingCount={context.workingById.get(row.id) ?? 0}
      stoppedAt={context.stoppedAtByEpic.get(row.id) ?? null}
      panelExpanded={isActive ? context.panelExpanded : false}
      onTogglePanel={isActive ? context.onTogglePanel : null}
      listHostId={context.listHostId}
    />
  );
}

/** A task's chats and terminal agents: what a request's conversation is found from. */
interface TaskAncestry {
  readonly epicId: string;
  readonly chats: ChatsSlice;
  readonly terminalAgents: TerminalAgentsSlice;
  /** Whether the task's chat list has answered, so a chat it lacks is not one of its own. */
  readonly chatsListed: boolean;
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
  const chatsListed = useSyncExternalStore(
    subscribe,
    () => handle?.store.getState().chatRecordListAuthoritative ?? false,
    () => false,
  );
  return useMemo(
    () =>
      epicId === null || chats === null || terminalAgents === null
        ? null
        : { epicId, chats, terminalAgents, chatsListed },
    [chats, chatsListed, epicId, terminalAgents],
  );
}

/**
 * How many conversations wait on the person in each task: a bot or a thread
 * counts once however many requests it holds. In an open task a request from
 * an agent a bot or thread started counts as that conversation's, and one the
 * panel lists no conversation for (an archived bot's) counts for nothing.
 * Requests from chats the task has not placed yet, as while it loads, count
 * as one conversation together: any of them may be another's agent.
 */
function needsYouConversationsByEpic(
  prompts: ReadonlyArray<NeedsYouPrompt>,
  selected: TaskAncestry | null,
): ReadonlyMap<string, number> {
  const byEpic = new Map<string, NeedsYouPrompt[]>();
  for (const prompt of prompts) {
    const group = byEpic.get(prompt.epicId);
    if (group === undefined) byEpic.set(prompt.epicId, [prompt]);
    else group.push(prompt);
  }
  const counts = new Map<string, number>();
  for (const [epicId, group] of byEpic) {
    const lookup = conversationLookupOf(epicId, selected);
    const conversations = new Set<string>();
    group.forEach((prompt, index) => {
      if (prompt.chatId === null) {
        conversations.add(`request:${String(index)}`);
        return;
      }
      const place = placeOf(prompt.chatId, lookup);
      if (place.kind === "conversation") conversations.add(place.id);
      if (place.kind === "unplaced") conversations.add(UNPLACED_CONVERSATION);
    });
    counts.set(epicId, conversations.size);
  }
  return counts;
}

/**
 * When each task's row reads Stopped: the latest failure among its chats whose
 * last turn failed, as the panel shows each such bot Stopped. Where the task
 * is open, only a listed bot's or thread's own turns count, as in the panel's
 * bot state: an agent's turn ends inside the turn that started it.
 */
function lastTurnFailedAtByEpic(
  rows: ReadonlyArray<MergedNotificationRow>,
  epicIds: ReadonlyArray<string>,
  selected: TaskAncestry | null,
): ReadonlyMap<string, number> {
  const failedAt = new Map<string, number>();
  for (const epicId of epicIds) {
    const lookup = conversationLookupOf(epicId, selected);
    for (const [chatId, at] of stoppedAtByChat(rows, epicId)) {
      if (!isConversationTurn(chatId, lookup)) continue;
      failedAt.set(epicId, Math.max(failedAt.get(epicId) ?? at, at));
    }
  }
  return failedAt;
}

/** Whether a chat's turn is a listed bot's or thread's own; any chat, where the task is not open. */
function isConversationTurn(
  chatId: string,
  lookup: ConversationLookup,
): boolean {
  if (lookup.ancestry === null) return true;
  const place = placeOf(chatId, lookup);
  return place.kind === "conversation" && place.id === chatId;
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

function placeOf(chatId: string, lookup: ConversationLookup): ChatPlace {
  const { ancestry, census } = lookup;
  if (ancestry === null || census === null) return UNPLACED;
  const id = conversationOf(chatId, ancestry, census);
  const chats = ancestry.chats.byId;
  if (Object.hasOwn(chats, id)) {
    return isListedConversation(chats[id], chats, census)
      ? { kind: "conversation", id }
      : HIDDEN;
  }
  if (Object.hasOwn(ancestry.terminalAgents.byId, id)) return HIDDEN;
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

/** What finds a chat's conversation in a task: nothing where the task is not open. */
interface ConversationLookup {
  readonly ancestry: TaskAncestry | null;
  readonly census: TaskChatCensus | null;
}

function conversationLookupOf(
  epicId: string,
  selected: TaskAncestry | null,
): ConversationLookup {
  const ancestry =
    selected !== null && selected.epicId === epicId
      ? selected
      : openTaskAncestry(epicId);
  if (ancestry === null) return { ancestry: null, census: null };
  return {
    ancestry,
    census: censusOf({
      chatIds: ancestry.chats.allIds,
      terminalAgentIds: ancestry.terminalAgents.allIds,
      artifactIds: null,
    }),
  };
}

function openTaskAncestry(epicId: string): TaskAncestry | null {
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) return null;
  const state = handle.store.getState();
  return {
    epicId,
    chats: state.chats,
    terminalAgents: state.tuiAgents,
    chatsListed: state.chatRecordListAuthoritative,
  };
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
