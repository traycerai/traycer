import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import * as m from "motion/react-m";
import { shallow } from "zustand/shallow";
import {
  useEpicDndStore,
  useTopLevelStripPairPreview,
} from "@/components/epic-canvas/dnd/dnd-store";
import type { MergeSide } from "@/components/epic-canvas/dnd/strip-drag-model";
import { LeaderDigitBadge } from "@/components/ui/leader-digit-badge";
import { leaderDigitFor } from "@/components/ui/leader-digit-shortcuts";
import { hasUnreadNonTerminalFailure } from "@/components/notifications/notification-indicator-tones";
import type { HeaderTab } from "@/stores/tabs/types";
import { useAppearanceHeaderStripItem } from "@/stores/tabs/use-header-tabs";
import { SplitPairPreview } from "../split-pair-preview";
import { stripItemPinPropsEqual } from "../tab-strip-rows";
import {
  StripTabContextMenu,
  StripTabTitleInput,
} from "../strip-tab-item-parts";
import { useHeaderTabDisplacementTransition } from "../tab-chrome-tokens";
import { useStripItemDisplacement } from "../use-strip-item-displacement";
import {
  useStripTabItem,
  type HeaderTabDndConfig,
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
import { TaskListRow } from "./task-list-row";
import type { TaskListTabRow } from "./task-list-tab-rows";
import { useSideTabLiveAgents } from "./side-tab-live-agents";
import { TaskFailedRead, TaskSummaryIdleLine } from "./task-summary-bots";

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
function taskListTabItemEqual<P extends TaskListTabItemProps>(
  prev: P,
  next: P,
): boolean {
  const { handlers: prevHandlers, row: prevRow, ...prevRest } = prev;
  const { handlers: nextHandlers, row: nextRow, ...nextRest } = next;
  return (
    shallow(prevRest, nextRest) &&
    sameTaskListTabRow(prevRow, nextRow) &&
    stripItemPinPropsEqual<SideStripHandlers>(() => [nextRow.tab])(
      prevHandlers,
      nextHandlers,
    )
  );
}

function sameTaskListTabRow(a: TaskListTabRow, b: TaskListTabRow): boolean {
  if (a === b) return true;
  const { memberTabs: aMembers, group: aGroup, ...aRest } = a;
  const { memberTabs: bMembers, group: bGroup, ...bRest } = b;
  return (
    shallow(aRest, bRest) &&
    aMembers.length === bMembers.length &&
    aMembers.every((tab, index) => tab === bMembers[index]) &&
    (aGroup === null || bGroup === null
      ? aGroup === bGroup
      : aGroup.groupId === bGroup.groupId && aGroup.group === bGroup.group)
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
  /** `null` while someone waits but the task's chats do not say how many. */
  readonly needsYouCount: number | null;
  readonly panelExpanded: boolean;
  readonly onTogglePanel: (() => void) | null;
  /** The computer the list was read from, which serves a task it opens. */
  readonly listHostId: string | null;
  /** The row draws the people icon: a team's task or one shared with the person. */
  readonly peopleMark: boolean;
  /** The environment its hover card names, or `null` for none. */
  readonly environmentName: string | null;
}

const DrawnTaskListTabItem = memo(
  TaskListTabItemRow,
  taskListTabItemEqual<TaskListTabItemProps & { readonly tab: HeaderTab }>,
);

function TaskListTabItemRow(
  props: TaskListTabItemProps & { readonly tab: HeaderTab },
): ReactNode {
  const { row, tab } = props;
  const transition = useHeaderTabDisplacementTransition();
  const frameRef = useRef<HTMLDivElement | null>(null);
  const y = useStripItemDisplacement({
    nodeRef: frameRef,
    offset: props.offset,
    transition,
  });
  const dnd = useMemo<HeaderTabDndConfig>(
    () => ({
      stripItemId: row.itemId,
      index: props.stripIndex,
      isDropSlot: true,
    }),
    [row.itemId, props.stripIndex],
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
    props.isActive && !item.isDragging,
    rowNode,
    tab,
  );
  const activate = item.rootProps.onClick;
  const agents = useSideTabLiveAgents(tab.kind === "epic" ? tab.epicId : null);
  const tabFailed = hasUnreadNonTerminalFailure(item.indicatorState);
  const idleLine = selectedIdleLineOf(tab, props.isActive, row.recentAt);
  const title = row.draft ? row.title : item.displayName;
  const close: SideTabRowClose = {
    label: `Close ${title}`,
    testId: `tab-close-${tab.kind}-${tab.id}`,
    disabled: !item.canClose,
    onClose: item.close,
  };
  return (
    <m.div
      ref={frameRef}
      initial={false}
      // Hidden on the frame the overlay first paints, so the list never shows
      // two copies of the dragged row.
      animate={{ opacity: item.isDragging ? 0 : 1 }}
      style={{ y }}
      transition={transition}
      data-strip-item-id={row.itemId}
      data-strip-item-mergeable="true"
      data-strip-lane={props.lane}
      className="relative flex flex-col"
    >
      <StripTabContextMenu item={item} input={input}>
        <div className="contents">
          <TaskListRow
            frame={{
              ...item.dragListeners,
              ...item.rootProps,
              className: "cursor-pointer [-webkit-app-region:no-drag]",
            }}
            shell={{ ...joinedAttribute(joined), ref: bindRow }}
            row={row}
            title={
              item.rename.isEditing ? (
                <StripTabTitleInput
                  item={item}
                  tab={tab}
                  className={SIDE_TAB_TITLE_INPUT_CLASS}
                />
              ) : (
                title
              )
            }
            selected={props.isActive}
            draft={row.draft}
            peopleMark={props.peopleMark}
            needsYouCount={props.needsYouCount}
            agents={agents}
            withFailed={failedReadFor(tab, tabFailed)}
            panelExpanded={props.panelExpanded}
            onTogglePanel={props.onTogglePanel}
            idleLine={idleLine}
            leaderBadge={
              item.leaderBadge === null ? null : (
                <LeaderDigitBadge
                  digit={leaderDigitFor(item.leaderBadge.index)}
                  modifier={item.leaderBadge.modifier}
                  ariaLabel={item.leaderBadge.hint}
                  testId={`tab-digit-${leaderDigitFor(item.leaderBadge.index)}`}
                  className={undefined}
                />
              )
            }
            close={close}
            accentColor={item.appearance?.color ?? null}
            session={sideTabSessionOf(tab, props.isActive)}
            dropIndicator={props.dropIndicator}
            pairPreview={pairPreviewOf(pairPreview, title)}
            dragSource={item.isDragging}
            card={
              tab.kind === "epic" ? (
                <TaskHoverCard
                  task={{
                    id: tab.epicId,
                    title,
                    onOpen: activate,
                    servingHostId: tab.hostId ?? props.listHostId,
                    tabId: tab.id,
                    factoryBadge:
                      row.kind === "factory" ? { color: row.badgeColor } : null,
                    environmentName: props.environmentName,
                    close,
                  }}
                />
              ) : null
            }
            cardEnabled={
              tab.kind === "epic" && !item.rename.isEditing && !dragging
            }
          />
        </div>
      </StripTabContextMenu>
    </m.div>
  );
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
 */
/** The row's failed-read wrapper for `tab`, bound to the tab's own reading. */
function failedReadFor(
  tab: HeaderTab,
  tabFailed: boolean,
): (draw: (failed: boolean) => ReactNode) => ReactNode {
  return (draw) => (
    <RowFailedRead tab={tab} tabFailed={tabFailed} draw={draw} />
  );
}

function RowFailedRead(props: {
  readonly tab: HeaderTab;
  /** The task tab's own reading. */
  readonly tabFailed: boolean;
  readonly draw: (failed: boolean) => ReactNode;
}): ReactNode {
  if (props.tab.kind !== "epic") return props.draw(props.tabFailed);
  return (
    <TaskFailedRead taskId={props.tab.epicId} fallback={props.tabFailed}>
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
