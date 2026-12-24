import "@/components/layout/shell/mobile-shell-touch-targets.css";
import { APP_HEADER_HEIGHT_CLASS } from "@/components/layout/header/app-header-height";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import type { ReactNode } from "react";
import {
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
} from "lucide-react";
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
  StripNotifications,
  SideStripNewTask,
  SideStripTasksLabel,
} from "./side-strip-nav-rows";
import type { SideTabRowVariant } from "./side-tab-row";
import {
  SIDE_STRIP_INSET_CLASS,
  SIDE_STRIP_RAIL_DIVIDER_CLASS,
  SIDE_STRIP_RAIL_NAV_CLASS,
  SIDE_TAB_LEADING_CLASS,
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
   * Collapses the strip to the rail or expands it, easing the width; in the
   * phone shell it puts the sidebar away. `null` draws no toggle.
   */
  readonly onToggleCollapsed: (() => void) | null;
  /** How many tabs the open-tab rows list, for their "Tasks" label. */
  readonly taskCount: number;
  /**
   * The phone shell lists the open tabs instead of every task, under the
   * controls: the top row, Home, New Task and the label.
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
  return props.openTabRows ? (
    <OpenTabsControls {...props} />
  ) : (
    <TaskListTopBlock {...props} />
  );
}

function TaskListTopBlock(props: SideStripTopBlockProps): ReactNode {
  const collapsed = props.variant === "collapsed";
  const toggle =
    props.onToggleCollapsed === null ? null : (
      <SideStripCollapseToggle
        edge={props.edge}
        collapsed={collapsed}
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
          {collapsed ? null : <TitleBandListControls toggle={toggle} />}
        </div>
      ) : null}
      <TaskListControls
        collapsed={collapsed}
        ownsTitleBar={props.ownsTitleBar}
        toggle={toggle}
        onNewTab={props.onNewTab}
      />
      <TaskListHome {...props} />
    </div>
  );
}

/** New task on the collapsed rail, under History. */
function RailNewTask(props: { readonly onNewTab: () => void }): ReactNode {
  const placement = useColumnOverlayPlacement("top");
  const chord = useShownChord("epic.new");
  return (
    <TooltipWrapper
      label={
        chord === null
          ? "New task"
          : `New task (${formatChordForDisplay(chord)})`
      }
      side={placement?.side ?? "right"}
      sideOffset={6}
      align={placement?.align}
    >
      <Button
        type="button"
        size="nav-tile"
        // Non-editable chrome, dimmed while a layout session is live (4.2).
        data-layout-passive
        data-testid="side-strip-new-task"
        aria-label="New task"
        onClick={props.onNewTab}
        className="self-center [-webkit-app-region:no-drag]"
      >
        <Plus
          aria-hidden
          className={cn(SIDE_TAB_LEADING_CLASS, "me-0 shrink-0")}
        />
      </Button>
    </TooltipWrapper>
  );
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
        <StripNotifications />
        <HistoryButton />
        <DraftsButton size="icon-sm" />
        <RailNewTask onNewTab={props.onNewTab} />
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
 * What leads the phone shell's open tabs. The first row is the header's own
 * height and inset, and starts with the header's three buttons, so they stay
 * put as the sidebar opens and closes under them: the toggle, the bell and
 * History, with the arrows at the row's end. Then Home, New Task and the
 * "Tasks" label over the rows.
 */
function OpenTabsControls(props: SideStripTopBlockProps): ReactNode {
  return (
    <div
      data-testid="side-strip-top-block"
      className="flex shrink-0 flex-col gap-1"
    >
      <div
        data-testid="side-strip-phone-row"
        data-mobile-shell-touch-scope=""
        className={cn(
          APP_HEADER_HEIGHT_CLASS,
          SIDE_STRIP_INSET_CLASS,
          "flex shrink-0 items-center",
        )}
      >
        {props.onToggleCollapsed === null ? null : (
          <Button
            type="button"
            variant="muted"
            size="icon-touch"
            aria-label="Hide sidebar"
            data-testid="side-tab-strip-collapse"
            onClick={props.onToggleCollapsed}
          >
            <PanelLeft className="size-4" />
          </Button>
        )}
        <StripNotifications />
        <HistoryButton />
        <div aria-hidden className="min-w-0 flex-1" />
        <HistoryNavButtons />
      </div>
      <div className={cn("flex flex-col gap-1", SIDE_STRIP_INSET_CLASS)}>
        {sideFixedRows(props, "nav-rows")}
        <SideStripNewTask onNewTab={props.onNewTab} />
        <SideStripTasksLabel count={props.taskCount} />
      </div>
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
      <StripNotifications />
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
  readonly onToggle: () => void;
}): ReactNode {
  const placement = useColumnOverlayPlacement("top");
  const label = props.collapsed ? "Show the task list" : "Hide the task list";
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
