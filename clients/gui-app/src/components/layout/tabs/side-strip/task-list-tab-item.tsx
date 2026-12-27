import { useTaskDrawerUnavailable } from "./use-task-drawer-unavailable";
import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { DraggableSyntheticListeners } from "@dnd-kit/core";
import * as m from "motion/react-m";
import { shallow } from "zustand/shallow";
import { cn } from "@/lib/utils";
import {
  useEpicDndStore,
  useTopLevelStripPairPreview,
} from "@/components/epic-canvas/dnd/dnd-store";
import type { MergeSide } from "@/components/epic-canvas/dnd/strip-drag-model";
import { LeaderDigitBadge } from "@/components/ui/leader-digit-badge";
import { leaderDigitFor } from "@/components/ui/leader-digit-shortcuts";
import { hasUnreadNonTerminalFailure } from "@/components/notifications/notification-indicator-tones";
import { NO_TAB_COLORS, type HeaderTab } from "@/stores/tabs/types";
import { useAppearanceHeaderStripItem } from "@/stores/tabs/use-header-tabs";
import { SplitPairPreview } from "../split-pair-preview";
import { stripItemPinPropsEqual } from "../tab-strip-rows";
import {
  StripTabContextMenu,
  StripTabTitleInput,
} from "../strip-tab-item-parts";
import type { TaskListPinOverride } from "../tab-strip-context-menu";
import { useHeaderTabDisplacementTransition } from "../tab-chrome-tokens";
import { useStripItemDisplacement } from "../use-strip-item-displacement";
import {
  useStripTabItem,
  type HeaderTabDndConfig,
  type StripTabItem,
  type StripTabLeaderBadge,
} from "../use-strip-tab-item";
import {
  sideTabSessionOf,
  stripTabItemInputOf,
  type DropIndicator,
  type SideStripHandlers,
} from "./side-strip-item-input";
import { SIDE_TAB_TITLE_INPUT_CLASS } from "./side-strip-tokens";
import type { SideTabRowClose } from "./side-tab-row";
import { joinedAttribute, useSideTabJoin } from "./side-tab-join";
import { TaskHoverCard } from "./task-hover-card";
import { TaskListRow, type TaskListRowPin } from "./task-list-row";
import type { TaskListTabRow } from "./task-list-tab-rows";
import { TaskCountWords } from "./count-ping";
import {
  FLAGGED_FAILURE,
  type DrawnFailures,
  type TaskFailures,
} from "./task-failures";
import { TaskFailedRead, TaskSummaryIdleLine } from "./task-summary-bots";
import { StripAgentGroup } from "./strip-agent-group";
import {
  stripGroupSays,
  stripTaskRowId,
  useStripTaskGroup,
} from "./strip-task-group";
import { NO_LIVE_AGENTS, useSideTabLiveAgents } from "./side-tab-live-agents";

/**
 * A lone tab's row in the task list: its reorder frame, displaced along y,
 * around the row. Every per-tab behaviour is the strip's own (activation,
 * drag, rename, close and middle-click close, long-press menu, pin, leader
 * badge); the row's menu leads with what the list offers a task.
 */
export const TaskListTabItem = memo(function TaskListTabItem(
  props: TaskListTabItemProps,
): ReactNode {
  // Read here, as the strip's own item reads it, so a strip change that leaves
  // this row's tab as it was stops at the row below.
  const appearanceItem = useAppearanceHeaderStripItem(props.row.itemId);
  const tab =
    appearanceItem?.kind === "tab" ? appearanceItem.tab : props.row.tab;
  return <DrawnTaskListTabItem {...props} tab={tab} />;
}, taskListTabItemEqual);

/**
 * The row and the handlers' pin batch by value, every other prop by
 * identity. Both are rebuilt whenever the strip's task list changes, so
 * comparing them by identity redrew every row when one task opened; the
 * batch is read for this row's tab alone.
 */
/**
 * Sortable wiring for an open tab drawn inside its section's pinned slice:
 * replaces the strip's drag with the pinned slice's sortable drag while
 * keeping the tab closable (closing removes it from the sidebar and leaves
 * it pinned in History). `null` everywhere outside the pinned slice.
 */
export interface TaskListPinnedSlot {
  readonly listeners: DraggableSyntheticListeners;
  readonly setNodeRef: ((node: HTMLElement | null) => void) | null;
  readonly transform: string | undefined;
  readonly transition: string | undefined;
  readonly isDragging: boolean;
  readonly anyDragging: boolean;
}

function samePinnedSlot(
  a: TaskListPinnedSlot | null,
  b: TaskListPinnedSlot | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.listeners === b.listeners &&
    a.setNodeRef === b.setNodeRef &&
    a.isDragging === b.isDragging &&
    a.anyDragging === b.anyDragging &&
    a.transform === b.transform &&
    a.transition === b.transition
  );
}

function sameTaskListPin(
  a: TaskListPinOverride | null,
  b: TaskListPinOverride | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.pinned === b.pinned &&
    a.pinnedRow?.home === b.pinnedRow?.home &&
    a.pinnedRow?.hostId === b.pinnedRow?.hostId
  );
}

function sameTaskListRowPin(
  a: TaskListRowPin | null,
  b: TaskListRowPin | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.label === b.label &&
    a.tooltip === b.tooltip &&
    a.pending === b.pending &&
    a.unavailable === b.unavailable &&
    a.onUnpin === b.onUnpin
  );
}

function taskListTabItemEqual<P extends TaskListTabItemProps>(
  prev: P,
  next: P,
): boolean {
  const {
    handlers: prevHandlers,
    row: prevRow,
    pinnedSlot: prevPinnedSlot,
    pinControl: prevPinControl,
    taskListPin: prevTaskListPin,
    ...prevRest
  } = prev;
  const {
    handlers: nextHandlers,
    row: nextRow,
    pinnedSlot: nextPinnedSlot,
    pinControl: nextPinControl,
    taskListPin: nextTaskListPin,
    ...nextRest
  } = next;
  return (
    shallow(prevRest, nextRest) &&
    sameTaskListTabRow(prevRow, nextRow) &&
    samePinnedSlot(prevPinnedSlot, nextPinnedSlot) &&
    sameTaskListRowPin(prevPinControl, nextPinControl) &&
    sameTaskListPin(prevTaskListPin, nextTaskListPin) &&
    stripItemPinPropsEqual<SideStripHandlers>(() => [nextRow.tab])(
      prevHandlers,
      nextHandlers,
    )
  );
}

function sameTaskListTabRow(a: TaskListTabRow, b: TaskListTabRow): boolean {
  if (a === b) return true;
  const { memberTabs: aMembers, ...aRest } = a;
  const { memberTabs: bMembers, ...bRest } = b;
  return (
    shallow(aRest, bRest) &&
    aMembers.length === bMembers.length &&
    aMembers.every((tab, index) => tab === bMembers[index])
  );
}

interface TaskListTabItemProps {
  readonly row: TaskListTabRow;
  readonly stripIndex: number;
  /** The drag model's displacement along y. */
  readonly offset: number;
  /** Tabs drawn before this one; drives the Alt-digit badge. */
  readonly memberOffset: number;
  readonly isActive: boolean;
  readonly dropIndicator: DropIndicator;
  /** The section the row is in, which is also the lane it drags in. */
  readonly lane: string;
  readonly handlers: SideStripHandlers;
  /** How many conversations wait on the person; `0` for none. */
  readonly needsYouCount: number;
  readonly panelExpanded: boolean;
  readonly onTogglePanel: (() => void) | null;
  /** The computer the list was read from, which serves a task it opens. */
  readonly listHostId: string | null;
  /** The row draws the people icon: a team's task or one shared with the person. */
  readonly peopleMark: boolean;
  /** The environment its hover card names, or `null` for none. */
  readonly environmentName: string | null;
  /** Pinned-slice sortable wiring when drawn in the pinned slice; `null` elsewhere. */
  readonly pinnedSlot: TaskListPinnedSlot | null;
  /** Trailing clickable unpin control when drawn in the pinned slice; `null` elsewhere. */
  readonly pinControl: TaskListRowPin | null;
  /** Resolved pin state from the pinned list for menu consistency; `null` when unknown. */
  readonly taskListPin: TaskListPinOverride | null;
}

const DrawnTaskListTabItem = memo(
  TaskListTabItemRow,
  taskListTabItemEqual<TaskListTabItemProps & { readonly tab: HeaderTab }>,
);

function TaskListTabItemRow(
  props: TaskListTabItemProps & { readonly tab: HeaderTab },
): ReactNode {
  const { row, tab, pinnedSlot } = props;
  const dnd = useMemo<HeaderTabDndConfig | null>(
    () =>
      pinnedSlot !== null
        ? null
        : {
            stripItemId: row.itemId,
            index: props.stripIndex,
            isDropSlot: true,
          },
    [pinnedSlot, row.itemId, props.stripIndex],
  );
  const input = stripTabItemInputOf(
    {
      tab,
      index: props.memberOffset,
      dnd,
      isActive: props.isActive,
    },
    props.handlers,
  );
  const { rootRef, ...item } = useStripTabItem(input);
  const pairPreview = useTopLevelStripPairPreview(tab.kind, tab.id);
  // Any drag, of a tab or from the canvas, keeps every row's card shut: a card
  // opens with no wait, so each row the pointer crosses would show one.
  const dragging = useEpicDndStore(
    (state) => state.activeHeaderTab !== null || state.activeSource !== null,
  );
  const [rowNode, setRowNode] = useState<HTMLDivElement | null>(null);
  const bindRow = useCallback(
    (node: HTMLDivElement | null) => {
      rootRef(node);
      setRowNode(node);
    },
    [rootRef],
  );
  const joined = useSideTabJoin(
    props.isActive && !rowIsDragging(item.isDragging, pinnedSlot),
    rowNode,
    tab,
  );
  const epicId = tab.kind === "epic" ? tab.epicId : null;
  const agents = useSideTabLiveAgents(epicId);
  const drawerUnavailable = useTaskDrawerUnavailable(
    epicId,
    props.onTogglePanel === null ? null : tab.id,
  );
  const tabFailed = hasUnreadNonTerminalFailure(item.indicatorState);
  const group = useStripTaskGroup(tab, props.isActive, null, "never");
  // Marks show on the bot rows alone: the task's row leaves out what they say.
  const says = stripGroupSays(group);
  const withFailed = failedReadFor(tab, tabFailed, says.failed);
  const title = row.draft ? row.title : item.displayName;
  const close = rowCloseOf(tab, title, item);
  const presentation = rowPresentationOf(
    pinnedSlot,
    item,
    props.dropIndicator,
    pairPreviewOf(pairPreview, title),
  );
  return (
    <TaskListTabItemFrame
      pinnedSlot={pinnedSlot}
      itemId={row.itemId}
      lane={props.lane}
      offset={props.offset}
      isDragging={item.isDragging}
    >
      <StripTabContextMenu
        item={item}
        input={input}
        taskListPin={props.taskListPin}
      >
        <div className="contents">
          <TaskListRow
            frame={{
              ...presentation.dragListeners,
              ...item.rootProps,
              ...(drawerUnavailable
                ? { "aria-description": "Couldn’t load this task" }
                : {}),
              ...(group === null ? {} : { id: stripTaskRowId(tab.id) }),
              "data-task-list-row-focus-id": row.itemId,
              className: "cursor-pointer [-webkit-app-region:no-drag]",
            }}
            shell={{ ...joinedAttribute(joined), ref: bindRow }}
            row={row}
            title={rowTitleOf(item, tab, title)}
            selected={props.isActive}
            pin={props.pinControl}
            draft={row.draft}
            unread={tab.kind === "epic" ? item.indicatorState.unreadDone : null}
            peopleMark={props.peopleMark}
            needsYouCount={Math.max(0, props.needsYouCount - says.needsYou)}
            agents={says.working ? NO_LIVE_AGENTS : agents}
            withFailed={withFailed}
            panelExpanded={props.panelExpanded}
            onTogglePanel={drawerUnavailable ? null : props.onTogglePanel}
            idleLine={selectedIdleLineOf(tab, props.isActive, row.recentAt)}
            leaderBadge={leaderBadgeOf(item.leaderBadge)}
            close={close}
            colors={item.appearance?.colors ?? NO_TAB_COLORS}
            session={sideTabSessionOf(tab, props.isActive)}
            dropIndicator={presentation.dropIndicator}
            pairPreview={presentation.pairPreview}
            dragSource={presentation.dragSource}
            lifted={pinnedSlot?.isDragging ?? false}
            card={taskCardFor({
              tab,
              row,
              title,
              needsYouCount: props.needsYouCount,
              onOpen: item.rootProps.onClick,
              listHostId: props.listHostId,
              environmentName: props.environmentName,
              close,
            })}
            cardEnabled={cardEnabledOf(
              tab,
              item.rename.isEditing,
              dragging,
              pinnedSlot,
            )}
          />
        </div>
      </StripTabContextMenu>
      <StripAgentGroup group={group} caption={null} />
    </TaskListTabItemFrame>
  );
}

function rowIsDragging(
  stripDragging: boolean,
  pinnedSlot: TaskListPinnedSlot | null,
): boolean {
  return stripDragging || (pinnedSlot?.isDragging ?? false);
}

function cardEnabledOf(
  tab: HeaderTab,
  isEditing: boolean,
  stripDragging: boolean,
  pinnedSlot: TaskListPinnedSlot | null,
): boolean {
  return (
    tab.kind === "epic" &&
    !isEditing &&
    !stripDragging &&
    !(pinnedSlot?.anyDragging ?? false)
  );
}

function rowPresentationOf(
  pinnedSlot: TaskListPinnedSlot | null,
  item: Pick<StripTabItem, "dragListeners" | "isDragging">,
  dropIndicator: DropIndicator,
  pairPreview: ReactNode,
): {
  readonly dragListeners: DraggableSyntheticListeners;
  readonly dropIndicator: DropIndicator;
  readonly pairPreview: ReactNode;
  readonly dragSource: boolean;
} {
  if (pinnedSlot !== null) {
    return {
      dragListeners: pinnedSlot.listeners,
      dropIndicator: null,
      pairPreview: null,
      dragSource: false,
    };
  }
  return {
    dragListeners: item.dragListeners,
    dropIndicator,
    pairPreview,
    dragSource: item.isDragging,
  };
}

function TaskListTabItemFrame(props: {
  readonly pinnedSlot: TaskListPinnedSlot | null;
  readonly itemId: string;
  readonly lane: string;
  readonly offset: number;
  readonly isDragging: boolean;
  readonly children: ReactNode;
}): ReactNode {
  if (props.pinnedSlot !== null) {
    const { setNodeRef, transform, transition, isDragging } = props.pinnedSlot;
    return (
      <div
        ref={setNodeRef ?? undefined}
        style={
          transform === undefined && transition === undefined
            ? undefined
            : { transform, transition }
        }
        className={cn(
          "relative flex flex-col",
          isDragging && "z-10 opacity-75",
        )}
      >
        {props.children}
      </div>
    );
  }
  return (
    <StripTabItemMotionFrame
      itemId={props.itemId}
      lane={props.lane}
      offset={props.offset}
      isDragging={props.isDragging}
    >
      {props.children}
    </StripTabItemMotionFrame>
  );
}

function StripTabItemMotionFrame(props: {
  readonly itemId: string;
  readonly lane: string;
  readonly offset: number;
  readonly isDragging: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const transition = useHeaderTabDisplacementTransition();
  const frameRef = useRef<HTMLDivElement | null>(null);
  const y = useStripItemDisplacement({
    nodeRef: frameRef,
    offset: props.offset,
    transition,
  });
  return (
    <m.div
      ref={frameRef}
      initial={false}
      // Hidden on the frame the overlay first paints, so the list never shows
      // two copies of the dragged row.
      animate={{ opacity: props.isDragging ? 0 : 1 }}
      style={{ y }}
      transition={transition}
      data-strip-item-id={props.itemId}
      data-strip-item-mergeable="true"
      data-strip-lane={props.lane}
      className="relative flex flex-col"
    >
      {props.children}
    </m.div>
  );
}

function rowCloseOf(
  tab: HeaderTab,
  title: string,
  item: Pick<StripTabItem, "canClose" | "close">,
): SideTabRowClose {
  return {
    label: `Close ${title}`,
    testId: `tab-close-${tab.kind}-${tab.id}`,
    disabled: !item.canClose,
    onClose: item.close,
  };
}

function rowTitleOf(
  item: Pick<StripTabItem, "rename">,
  tab: HeaderTab,
  title: string,
): ReactNode {
  if (!item.rename.isEditing) return title;
  return (
    <StripTabTitleInput
      item={item}
      tab={tab}
      className={SIDE_TAB_TITLE_INPUT_CLASS}
    />
  );
}

function leaderBadgeOf(badge: StripTabLeaderBadge | null): ReactNode {
  if (badge === null) return null;
  return (
    <LeaderDigitBadge
      digit={leaderDigitFor(badge.index)}
      modifier={badge.modifier}
      ariaLabel={badge.hint}
      testId={`tab-digit-${leaderDigitFor(badge.index)}`}
      className={undefined}
    />
  );
}

/**
 * The row's card, given the row's failure reading: the row reads it once, for
 * its pills and this card's counts line alike.
 */
function taskCardFor(input: {
  readonly tab: HeaderTab;
  readonly row: TaskListTabRow;
  readonly title: string;
  readonly needsYouCount: number;
  readonly onOpen: () => void;
  readonly listHostId: string | null;
  readonly environmentName: string | null;
  readonly close: SideTabRowClose | null;
}): (failed: TaskFailures | null) => ReactNode {
  const { tab, row } = input;
  if (tab.kind !== "epic") return NO_CARD;
  const { epicId } = tab;
  return (failed) => (
    <TaskHoverCard
      task={{
        id: epicId,
        title: input.title,
        onOpen: input.onOpen,
        servingHostId: tab.hostId ?? input.listHostId,
        tabId: tab.id,
        factoryBadge: row.kind === "factory" ? { color: row.badgeColor } : null,
        environmentName: input.environmentName,
        close: input.close,
        counts: (
          <TaskCountWords needsYouCount={input.needsYouCount} failed={failed} />
        ),
      }}
    />
  );
}

/** A row with no card: a tab that is not a task's. */
function NO_CARD(): ReactNode {
  return null;
}

/** The split pair a drop on the row would make, or `null`. */
function pairPreviewOf(side: MergeSide | null, title: string): ReactNode {
  if (side === null) return null;
  return (
    <SplitPairPreview
      placement="side"
      side={side}
      title={title}
      testId="side-tab-pair-preview"
    />
  );
}

/**
 * Whether a row's task shows an unread failure, the one place the row's two
 * readings meet. A task open in this window reads each of its chats as its
 * Bots panel does: a bot, a thread or a worker with an unread failure
 * (`TaskFailedRead`). Any other row, which has no chats here, falls back to
 * the task tab's own reading (`hasUnreadNonTerminalFailure` on its
 * indicator), which also counts chats that are no bot, thread or worker and
 * is read from the list's host. A tab that is not a task's reads its own.
 * Only the open task's reading is a count; the tab's is a flag.
 */
/** The row's failed-read wrapper for `tab`, bound to the tab's own reading. */
function failedReadFor(
  tab: HeaderTab,
  tabFailed: boolean,
  drawn: DrawnFailures,
): (draw: (failed: TaskFailures | null) => ReactNode) => ReactNode {
  return (draw) => (
    <RowFailedRead tab={tab} tabFailed={tabFailed} drawn={drawn} draw={draw} />
  );
}

function RowFailedRead(props: {
  readonly tab: HeaderTab;
  /** The task tab's own reading. */
  readonly tabFailed: boolean;
  /** The rows drawn under the task, which show their own failures. */
  readonly drawn: DrawnFailures;
  readonly draw: (failed: TaskFailures | null) => ReactNode;
}): ReactNode {
  if (props.tab.kind !== "epic") {
    return props.draw(props.tabFailed ? FLAGGED_FAILURE : null);
  }
  return (
    <TaskFailedRead
      taskId={props.tab.epicId}
      fallback={props.tabFailed}
      drawn={props.drawn}
    >
      {props.draw}
    </TaskFailedRead>
  );
}

/**
 * The selected row's idle words, from the task's bots: nothing for a row
 * that is not selected or a tab that is not a task's.
 */
function selectedIdleLineOf(
  tab: HeaderTab,
  selected: boolean,
  recentAt: number,
): ReactNode {
  if (!selected || tab.kind !== "epic") return null;
  return <TaskSummaryIdleLine taskId={tab.epicId} fallbackAt={recentAt} />;
}
