import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import type { ReactNode } from "react";
import {
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
} from "lucide-react";
import { HeaderNotificationsBell } from "@/components/layout/header/header-actions";
import { HistoryButton } from "@/components/layout/header/history-button";
import { HistoryNavButtons } from "@/components/layout/header/history-nav-buttons";
import { WINDOW_LEADING_INSET_CLASS } from "@/components/layout/header/title-bar-drag";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { shortcutHintsVisible } from "@/lib/keybindings/shortcut-hints";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import { cn } from "@/lib/utils";
import { useShownChord } from "@/stores/settings/keybinding-store";
import { useTabsStore } from "@/stores/tabs/store";
import { fixedSystemTabItemId } from "@/stores/tabs/fixed-system-tabs";
import type { HeaderTab } from "@/stores/tabs/types";
import { DraftsButton } from "./drafts-button";
import { SideHomeRow, type SideHomeRowAlign } from "./side-home-row";
import { SideSystemTabRow } from "./side-system-tab-row";
import { moveFocusByArrow } from "./side-strip-handlers";
import {
  SideStripNavRows,
  SideStripNewTask,
  SideStripTasksLabel,
} from "./side-strip-nav-rows";
import type { SideTabRowVariant } from "./side-tab-row";
import { useSectionedStrip } from "./strip-agents-mode";
import {
  SIDE_STRIP_INSET_CLASS,
  SIDE_STRIP_RAIL_DIVIDER_CLASS,
  SIDE_STRIP_RAIL_NAV_CLASS,
} from "./side-strip-tokens";

export interface SideStripTopBlockProps {
  readonly edge: EdgeSide;
  readonly variant: SideTabRowVariant;
  /** macOS with the strip at the left: the first row is the title bar. */
  readonly ownsTitleBar: boolean;
  /** The drag-region class for the title row, or `undefined` when not frameless. */
  readonly dragClass: string | undefined;
  readonly homeTabDrawn: boolean;
  readonly homeIsActive: boolean;
  readonly onHomeTab: () => void;
  readonly onNewTab: () => void;
  /** The window's open tabs, for the Settings tab's row. */
  readonly tabs: ReadonlyArray<HeaderTab>;
  readonly onCloseTab: (tab: HeaderTab) => void;
  /**
   * Collapses the strip to the rail or expands it, easing the width; `null`
   * draws no toggle, where the phone shell has no room for the expanded strip.
   */
  readonly onToggleCollapsed: (() => void) | null;
  /** How many tabs the open-tab rows list, for their "Tasks" label. */
  readonly taskCount: number;
  /**
   * The phone shell lists the open tabs instead of every task, under the
   * controls they had: the nav rows, Home, New Task and the label.
   */
  readonly openTabRows: boolean;
}

/**
 * What leads the task list.
 *
 * Expanded: one row of back, forward, the notifications bell, History and the
 * collapse toggle last, at the row's end. On macOS with the strip at the left
 * the row is the title bar: a fixed-height drag row that reserves the traffic
 * lights, whose empty start is where the window is dragged. While Home is on,
 * its fixed row is under that row, above the list.
 *
 * Collapsed, one centred column: the expand toggle, the bell, History, Drafts
 * and New task, then, while Home is on, a divider and Home's tile. Task titles are
 * not drawn here. The arrows are not drawn either; their shortcuts still work. Settings
 * stays in the account menu.
 *
 * Over the phone shell's open tabs it draws {@link OpenTabsControls} instead.
 */
export function SideStripTopBlock(props: SideStripTopBlockProps): ReactNode {
  const collapsed = props.variant === "collapsed";
  const toggle =
    props.onToggleCollapsed === null ? null : (
      <SideStripCollapseToggle
        edge={props.edge}
        collapsed={collapsed}
        openTabRows={props.openTabRows}
        onToggle={props.onToggleCollapsed}
      />
    );
  return (
    <div
      data-testid="side-strip-top-block"
      // No bottom padding: the row list's own 8px inset below it is the gap.
      className={cn("flex shrink-0 flex-col", !collapsed && "gap-1")}
    >
      {props.ownsTitleBar ? (
        // The title bar. Its empty space is the window's drag region; the
        // leading inset clears the traffic lights, and the collapsed rail is
        // never narrower than that inset.
        <div
          data-testid="side-strip-title-row"
          className={cn(
            "flex h-10 shrink-0 items-center",
            !collapsed && SIDE_STRIP_INSET_CLASS,
            WINDOW_LEADING_INSET_CLASS,
            props.dragClass,
          )}
        >
          {titleBandContent({
            collapsed,
            openTabRows: props.openTabRows,
            toggle,
          })}
        </div>
      ) : null}
      {props.openTabRows ? (
        <OpenTabsControls {...props} toggle={toggle} />
      ) : (
        <TaskListControls
          collapsed={collapsed}
          ownsTitleBar={props.ownsTitleBar}
          toggle={toggle}
          onNewTab={props.onNewTab}
        />
      )}
      {props.openTabRows ? null : <TaskListHome {...props} />}
    </div>
  );
}

/** What the title band holds: nothing over the rail, the controls' first row otherwise. */
function titleBandContent(input: {
  readonly collapsed: boolean;
  readonly openTabRows: boolean;
  readonly toggle: ReactNode;
}): ReactNode {
  if (input.collapsed) return null;
  if (input.openTabRows) return <FirstRow toggle={input.toggle} />;
  return <TitleBandListControls toggle={input.toggle} />;
}

function TaskListControls(props: {
  readonly collapsed: boolean;
  readonly ownsTitleBar: boolean;
  readonly toggle: ReactNode;
  readonly onNewTab: () => void;
}): ReactNode {
  if (props.collapsed) {
    return (
      <div
        className={cn(
          SIDE_STRIP_RAIL_NAV_CLASS,
          "[-webkit-app-region:no-drag]",
          !props.ownsTitleBar && "pt-2",
        )}
      >
        {props.toggle}
        <HeaderNotificationsBell />
        <HistoryButton />
        <DraftsButton size="icon-sm" />
        <SideStripNewTask
          variant="collapsed"
          onNewTab={props.onNewTab}
          label="New task"
        />
      </div>
    );
  }
  // The title band holds the controls itself.
  if (props.ownsTitleBar) return null;
  return (
    <div
      data-testid="side-strip-list-controls"
      className={cn(SIDE_STRIP_INSET_CLASS, "flex items-center pt-2")}
    >
      <ListEndControls toggle={props.toggle} />
    </div>
  );
}

/**
 * What leads the open tabs. Expanded: the arrows beside the collapse toggle,
 * the Notifications and All tasks nav rows, Home, New Task as the primary
 * last row, then the "Tasks" label over the rows (the Activity view's section
 * headers replace it).
 *
 * Collapsed, one centred column: the expand toggle, Notifications, All tasks
 * and New Task as 32px tiles 4px apart, a divider, then Home as the first
 * tile of the rail's 8px rhythm the task tiles continue.
 */
function OpenTabsControls(
  props: SideStripTopBlockProps & { readonly toggle: ReactNode },
): ReactNode {
  const collapsed = props.variant === "collapsed";
  // The Activity view's section headers say what the "Tasks" label does.
  const sectioned = useSectionedStrip();
  // The Activity rail opens each run of tiles with a hairline, which parts
  // them from New Task where Home does not.
  const sectionedRail = sectioned && collapsed;
  const newTask = (
    <SideStripNewTask
      variant={props.variant}
      onNewTab={props.onNewTab}
      label={undefined}
    />
  );
  const home = sideFixedRows(props, "nav-rows");
  if (collapsed) {
    return (
      <>
        <div
          className={cn(
            SIDE_STRIP_RAIL_NAV_CLASS,
            "[-webkit-app-region:no-drag]",
            !props.ownsTitleBar && "pt-2",
          )}
        >
          {props.toggle}
          <SideStripNavRows variant={props.variant} />
          {newTask}
        </div>
        {/* The first run's hairline divides there, the list's 8px inset
            above it as the divider's own margin was. */}
        {sectionedRail && home === null ? null : (
          <div
            aria-hidden
            data-testid="side-strip-rail-divider"
            className={cn(
              SIDE_STRIP_RAIL_DIVIDER_CLASS,
              "shrink-0 self-center",
              // Without Home the row list's own 8px inset is the gap below.
              home === null && "mb-0",
            )}
          />
        )}
        {home}
      </>
    );
  }
  return (
    <div
      className={cn(
        "flex flex-col gap-1",
        SIDE_STRIP_INSET_CLASS,
        !props.ownsTitleBar && "pt-2",
      )}
    >
      {props.ownsTitleBar ? null : <FirstRow toggle={props.toggle} />}
      <SideStripNavRows variant={props.variant} />
      {home}
      {newTask}
      {sectioned ? null : <SideStripTasksLabel count={props.taskCount} />}
    </div>
  );
}

/**
 * Home over the task list, while it is on, then the Settings and History tabs
 * the person has open as tabs, in that order, all above the list's
 * header and outside its groups. Expanded: their fixed rows, inset as the
 * list's rows are, each icon where a task title starts. Collapsed: a divider
 * under the rail's controls, then their tiles first in the rail's 8px rhythm
 * the task tiles continue.
 */
function TaskListHome(props: SideStripTopBlockProps): ReactNode {
  const home = sideFixedRows(props, "task-rows");
  const heldSettings = useTabsStore(
    (state) => fixedSystemTabItemId(state, "settings") !== null,
  );
  const heldHistory = useTabsStore(
    (state) => fixedSystemTabItemId(state, "history") !== null,
  );
  // Settings, then History, whichever was opened first.
  const held = [
    ...(heldSettings ? (["settings"] as const) : []),
    ...(heldHistory ? (["history"] as const) : []),
  ];
  if (home === null && held.length === 0) return null;
  const systemRows = held.map((kind) => (
    <SideSystemTabRow
      key={kind}
      kind={kind}
      variant={props.variant}
      tabs={props.tabs}
      onClose={props.onCloseTab}
    />
  ));
  // Home, Settings and History are tabs, so they sit in a tablist of their own, whose
  // arrow keys move between them as the task list's do between its rows.
  const fixedTabs = (className: string) => (
    <div
      role="tablist"
      aria-label="Pinned tabs"
      aria-orientation="vertical"
      data-testid="side-strip-fixed-tabs"
      // Out of the Tab order: focus lands on its tabs, and the arrows move it.
      tabIndex={-1}
      onKeyDown={moveFocusByArrow}
      className={className}
    >
      {home}
      {systemRows}
    </div>
  );
  if (props.variant === "expanded") {
    return fixedTabs(cn(SIDE_STRIP_INSET_CLASS, "flex flex-col gap-1"));
  }
  return (
    <>
      <div
        aria-hidden
        data-testid="side-strip-rail-divider"
        className={cn(SIDE_STRIP_RAIL_DIVIDER_CLASS, "shrink-0 self-center")}
      />
      {/* The rail's tiles stay children of its column for their spacing. */}
      {fixedTabs("contents")}
    </>
  );
}

/** The fixed row: Home, or `null` when it is not drawn. */
function sideFixedRows(
  props: SideStripTopBlockProps,
  align: SideHomeRowAlign,
): ReactNode {
  if (!props.homeTabDrawn) return null;
  return (
    <SideHomeRow
      variant={props.variant}
      align={align}
      isActive={props.homeIsActive}
      onActivate={props.onHomeTab}
    />
  );
}

/**
 * Back, forward, the bell, History and the collapse toggle, last, at the row's
 * end. Where the row is too narrow for all five (a large interface size in
 * the narrowest list), the arrows keep a line of their own above the rest, so
 * nothing passes the list's edge and the toggle stays last.
 */
function ListEndControls({
  toggle,
}: {
  readonly toggle: ReactNode;
}): ReactNode {
  return (
    <div
      data-testid="side-strip-list-controls-end"
      className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1 [-webkit-app-region:no-drag]"
    >
      <HistoryNavButtons />
      <div className="flex shrink-0 items-center gap-1">
        <BellAndHistory />
        {toggle}
      </div>
    </div>
  );
}

/**
 * The bell and History close together, as back and forward are: 2px apart,
 * which the bell's badge reaches into and no further, so the badge never sits
 * over History.
 */
function BellAndHistory(): ReactNode {
  return (
    <div className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]">
      <HeaderNotificationsBell />
      <HistoryButton />
    </div>
  );
}

/**
 * The list's controls in the title band, which keeps its height: the gap the
 * window is dragged by, then back, forward, the bell, History and the toggle
 * at the end.
 */
function TitleBandListControls({
  toggle,
}: {
  readonly toggle: ReactNode;
}): ReactNode {
  return (
    <div
      data-testid="side-strip-title-band-controls"
      className="flex min-w-0 flex-1 items-center gap-1"
    >
      <div
        aria-hidden
        data-testid="side-strip-title-band-gap"
        className="min-w-0 flex-1"
      />
      <div className="flex shrink-0">
        <HistoryNavButtons />
      </div>
      <div className="flex shrink-0">
        <BellAndHistory />
      </div>
      <div className="flex shrink-0 items-center [-webkit-app-region:no-drag]">
        {toggle}
      </div>
    </div>
  );
}

/** The expanded first row: the arrows at the start, the collapse toggle at the end. */
function FirstRow(props: { readonly toggle: ReactNode }): ReactNode {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <HistoryNavButtons />
      <div aria-hidden className="min-w-0 flex-1" />
      <div className="flex shrink-0 items-center [-webkit-app-region:no-drag]">
        {props.toggle}
      </div>
    </div>
  );
}

const COLLAPSE_ICON: Record<
  EdgeSide,
  {
    readonly collapse: typeof PanelLeftClose;
    readonly expand: typeof PanelLeftOpen;
  }
> = {
  left: { collapse: PanelLeftClose, expand: PanelLeftOpen },
  right: { collapse: PanelRightClose, expand: PanelRightOpen },
};

/** Collapses the strip to the rail and back; the icon mirrors for a right strip. */
function SideStripCollapseToggle(props: {
  readonly edge: EdgeSide;
  readonly collapsed: boolean;
  readonly openTabRows: boolean;
  readonly onToggle: () => void;
}): ReactNode {
  const placement = useColumnOverlayPlacement("top");
  const label = collapseLabel(props.collapsed, props.openTabRows);
  const chord = useShownChord("app.tabs.vertical.collapse");
  const tooltip =
    chord === null || !shortcutHintsVisible()
      ? label
      : `${label} (${formatChordForDisplay(chord)})`;
  const icons = COLLAPSE_ICON[props.edge];
  const Icon = props.collapsed ? icons.expand : icons.collapse;
  return (
    <TooltipWrapper
      label={tooltip}
      side={placement?.side ?? "bottom"}
      sideOffset={undefined}
      align={placement?.align}
    >
      <Button
        type="button"
        variant="muted"
        size={props.collapsed ? "nav-tile" : "icon-sm"}
        aria-label={label}
        data-testid="side-tab-strip-collapse"
        data-layout-passive
        onClick={props.onToggle}
      >
        <Icon className="size-4" />
      </Button>
    </TooltipWrapper>
  );
}

function collapseLabel(collapsed: boolean, openTabRows: boolean): string {
  if (openTabRows) return collapsed ? "Expand tabs" : "Collapse tabs";
  return collapsed ? "Show the task list" : "Hide the task list";
}
