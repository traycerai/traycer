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
import { useBindingForAction } from "@/stores/settings/keybinding-store";
import type { TracyStripEntry } from "../tab-strip-controller";
import { SideHomeRow } from "./side-home-row";
import {
  SideStripNavRows,
  SideStripNewTask,
  SideStripTasksLabel,
} from "./side-strip-nav-rows";
import { SideTracyRow } from "./side-tracy-row";
import type { SideTabRowVariant } from "./side-tab-row";
import { useLiveAgentsInStrip, useSectionedStrip } from "./strip-agents-mode";
import { TaskListEnvironmentSwitcher } from "./task-list-environment-switcher";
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
  /** The fixed Tracy entry, drawn after Home over the open tabs; `null` with none. */
  readonly tracy: TracyStripEntry | null;
  readonly onNewTab: () => void;
  /**
   * Collapses the strip to the rail or expands it, easing the width; `null`
   * draws no toggle, where the phone shell has no room for the expanded strip.
   */
  readonly onToggleCollapsed: (() => void) | null;
  /** How many tabs the open-tab rows list, for their "Tasks" label. */
  readonly taskCount: number;
  /**
   * The phone shell lists the open tabs instead of every task, under the
   * controls they had: the nav rows, Home, Tracy, New Task and the label.
   */
  readonly openTabRows: boolean;
}

/**
 * What leads the task list.
 *
 * Expanded: back and forward beside the collapse toggle, then the environment
 * switcher, the notifications bell and History. On macOS with the strip at
 * the left the first row is the title bar: a drag row that reserves the
 * traffic lights and puts the arrows right of them.
 *
 * Collapsed, one centred column: the expand toggle, the bell and History.
 * Task titles are not drawn here. The arrows are not drawn either; their
 * shortcuts still work. Home stays a chord, and Settings stays in the
 * account menu.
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
          {collapsed ? null : <FirstRow toggle={toggle} />}
        </div>
      ) : null}
      {props.openTabRows ? (
        <OpenTabsControls {...props} toggle={toggle} />
      ) : (
        <TaskListControls
          collapsed={collapsed}
          ownsTitleBar={props.ownsTitleBar}
          toggle={toggle}
        />
      )}
    </div>
  );
}

function TaskListControls(props: {
  readonly collapsed: boolean;
  readonly ownsTitleBar: boolean;
  readonly toggle: ReactNode;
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
      </div>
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
      <ListControls />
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
  const sectioned = useLiveAgentsInStrip();
  // The Activity rail opens each run of tiles with a hairline, which parts
  // them from New Task where Home does not.
  const sectionedRail = useSectionedStrip() && collapsed;
  const newTask = (
    <SideStripNewTask variant={props.variant} onNewTab={props.onNewTab} />
  );
  const home = sideFixedRows(props);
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

/** The fixed rows: Home and the Tracy entry, or `null` with neither drawn. */
function sideFixedRows(props: SideStripTopBlockProps): ReactNode {
  if (!props.homeTabDrawn && props.tracy === null) return null;
  return (
    <>
      {props.homeTabDrawn ? (
        <SideHomeRow
          variant={props.variant}
          isActive={props.homeIsActive}
          onActivate={props.onHomeTab}
        />
      ) : null}
      {props.tracy === null ? null : (
        <SideTracyRow variant={props.variant} entry={props.tracy} />
      )}
    </>
  );
}

/** The environment filter, the bell and History. One row, under the arrows. */
function ListControls(): ReactNode {
  return (
    <div className="flex min-w-0 items-center gap-1 [-webkit-app-region:no-drag]">
      <TaskListEnvironmentSwitcher />
      <HeaderNotificationsBell />
      <HistoryButton />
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
  const chord = useBindingForAction("app.tabs.vertical.collapse");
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
