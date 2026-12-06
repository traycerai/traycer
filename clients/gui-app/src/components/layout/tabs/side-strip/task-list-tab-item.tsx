import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import * as m from "motion/react-m";
import {
  useEpicDndStore,
  useTopLevelStripPairPreview,
} from "@/components/epic-canvas/dnd/dnd-store";
import type { MergeSide } from "@/components/epic-canvas/dnd/strip-drag-model";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { LeaderDigitBadge } from "@/components/ui/leader-digit-badge";
import { leaderDigitFor } from "@/components/ui/leader-digit-shortcuts";
import { hasUnreadNonTerminalFailure } from "@/components/notifications/notification-indicator-tones";
import { makeTaskAFactoryAction } from "@/components/task-bots/new-conversation-actions";
import type { HeaderTab } from "@/stores/tabs/types";
import { useAppearanceHeaderStripItem } from "@/stores/tabs/use-header-tabs";
import { SplitPairPreview } from "../split-pair-preview";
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
import {
  TaskSummaryAgentCount,
  TaskSummaryIdleLine,
} from "./task-summary-bots";

/**
 * A lone tab's row in the task list: its reorder frame, displaced along y,
 * around the row. Every per-tab behaviour is the strip's own (activation,
 * drag, rename, close and middle-click close, long-press menu, pin, leader
 * badge); the row's menu leads with what the list offers a task.
 */
export function TaskListTabItem(props: {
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
  readonly workingCount: number;
  readonly panelExpanded: boolean;
  readonly onTogglePanel: (() => void) | null;
  /** The computer the list was read from, which serves a task it opens. */
  readonly listHostId: string | null;
}): ReactNode {
  const { row } = props;
  const appearanceItem = useAppearanceHeaderStripItem(row.itemId);
  const tab = appearanceItem?.kind === "tab" ? appearanceItem.tab : row.tab;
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
  const summary = selectedSummaryOf(tab, props.isActive, row.recentAt);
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
      <StripTabContextMenu
        item={item}
        input={input}
        leadingItems={tab.kind === "epic" ? taskMenuItems(row) : null}
      >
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
            needsYouCount={props.needsYouCount}
            workingCount={props.workingCount}
            // The classic tab's Failed chip, from the same reading.
            failed={hasUnreadNonTerminalFailure(item.indicatorState)}
            panelExpanded={props.panelExpanded}
            onTogglePanel={props.onTogglePanel}
            idleLine={summary.idleLine}
            agentCount={summary.agentCount}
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
 * What the selected row's words draw from the task's bots: nothing for a row
 * that is not selected or a tab that is not a task's.
 */
function selectedSummaryOf(
  tab: HeaderTab,
  selected: boolean,
  recentAt: number,
): {
  readonly idleLine: ReactNode;
  readonly agentCount: ReactNode;
} {
  if (!selected || tab.kind !== "epic")
    return { idleLine: null, agentCount: null };
  return {
    idleLine: <TaskSummaryIdleLine taskId={tab.epicId} fallbackAt={recentAt} />,
    agentCount: <TaskSummaryAgentCount taskId={tab.epicId} />,
  };
}

/**
 * What the list adds to a task's menu: making it a factory; `null` where the
 * task cannot become one.
 */
function taskMenuItems(row: TaskListTabRow): ReactNode {
  const makeFactory = makeTaskAFactoryAction(row);
  if (makeFactory === null) return null;
  return (
    <ContextMenuItem onSelect={makeFactory}>
      Make this task a factory
    </ContextMenuItem>
  );
}
