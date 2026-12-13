import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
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
import { SideHomeRow } from "./side-home-row";
import {
  SideStripNavRows,
  SideStripNewTask,
  SideStripTasksLabel,
} from "./side-strip-nav-rows";
import type { SideTabRowVariant } from "./side-tab-row";
import { useLiveAgentsInStrip, useSectionedStrip } from "./strip-agents-mode";
import { TaskListEnvironmentSwitcher } from "./task-list-environment-switcher";
import { TaskListLoneSectionNew } from "./task-list-section-new";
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
 * Expanded: one row of the environment switcher, a gap, then back, forward,
 * the notifications bell, History and the collapse toggle last. When the list
 * is too narrow for both groups, the second wraps onto a row of its own, at
 * the end. On macOS with the strip at the left the row is the title bar: a
 * fixed-height drag row that reserves the traffic lights. It holds both
 * groups while they fit with room left to drag, measured; otherwise it holds
 * back, forward, the bell, History and the toggle, and the switcher is the
 * row below it.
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
  const { fits, setRow, setGap, setStart } = useTitleBandFit();
  const firstGroup = useBandFirstGroup();
  const bandLeadsList = props.ownsTitleBar && !collapsed && !props.openTabRows;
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
            fits,
            setRow,
            setGap,
            placeInBand: firstGroup.placeInBand,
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
          bandHoldsBoth={fits}
          placeBelowBand={firstGroup.placeBelow}
        />
      )}
      {/* Last, so the row it lands in is placed before its controls mount. */}
      {bandLeadsList
        ? createPortal(
            <ListStartControls
              rowRef={firstGroup.menuRow}
              groupRef={setStart}
            />,
            firstGroup.host,
          )
        : null}
    </div>
  );
}

/** What the title band holds: nothing over the rail, the controls' first row otherwise. */
function titleBandContent(input: {
  readonly collapsed: boolean;
  readonly openTabRows: boolean;
  readonly toggle: ReactNode;
  readonly fits: boolean;
  readonly setRow: (element: HTMLDivElement | null) => void;
  readonly setGap: (element: HTMLDivElement | null) => void;
  readonly placeInBand: GroupPlacement;
}): ReactNode {
  if (input.collapsed) return null;
  if (input.openTabRows) return <FirstRow toggle={input.toggle} />;
  return (
    <TitleBandListControls
      toggle={input.toggle}
      fits={input.fits}
      setRow={input.setRow}
      setGap={input.setGap}
      placeInBand={input.placeInBand}
    />
  );
}

function TaskListControls(props: {
  readonly collapsed: boolean;
  readonly ownsTitleBar: boolean;
  readonly toggle: ReactNode;
  /** In the title band's case: whether the band holds both groups. */
  readonly bandHoldsBoth: boolean;
  readonly placeBelowBand: GroupPlacement;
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
  if (props.ownsTitleBar) {
    // While the band holds both groups nothing is below it; otherwise the
    // band keeps the end group and the switcher is here.
    return props.bandHoldsBoth ? null : (
      <div className={SIDE_STRIP_INSET_CLASS}>
        <BelowBandRow place={props.placeBelowBand} />
      </div>
    );
  }
  return (
    <div className={cn(SIDE_STRIP_INSET_CLASS, "pt-2")}>
      <ListControls toggle={props.toggle} />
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

/** The fixed row: Home, or `null` when it is not drawn. */
function sideFixedRows(props: SideStripTopBlockProps): ReactNode {
  if (!props.homeTabDrawn) return null;
  return (
    <SideHomeRow
      variant={props.variant}
      isActive={props.homeIsActive}
      onActivate={props.onHomeTab}
    />
  );
}

/**
 * The list's controls in one row: the environment filter, then back, forward,
 * the bell, History and the collapse toggle at the end. The second group
 * wraps onto a row of its own, at the end, when the list is too narrow for
 * both. The row is what the filter's menu spans.
 */
function ListControls(props: { readonly toggle: ReactNode }): ReactNode {
  const rowRef = useRef<HTMLDivElement | null>(null);
  return (
    <div
      ref={rowRef}
      data-testid="side-strip-list-controls"
      className="flex flex-wrap items-center gap-1"
    >
      <ListStartControls rowRef={rowRef} groupRef={null} />
      <ListEndControls toggle={props.toggle} />
    </div>
  );
}

/**
 * The row below the title band that the band's first group lands in while
 * the band has no room for both groups. The row is what the filter's menu
 * spans.
 */
function BelowBandRow({
  place,
}: {
  readonly place: GroupPlacement;
}): ReactNode {
  return (
    <div
      ref={place}
      data-testid="side-strip-list-controls-below-band"
      data-switcher-alone
      className="flex min-w-0 items-center"
    />
  );
}

/**
 * The environment filter, and the "+" of the list's only section while it
 * draws no heading. Alone on its row, the group spans it, the "+" at its end,
 * and gives way before it spills out of the list: the filter's label
 * truncates.
 */
function ListStartControls(props: {
  readonly rowRef: RefObject<HTMLDivElement | null>;
  readonly groupRef: ((element: HTMLDivElement | null) => void) | null;
}): ReactNode {
  return (
    <div
      ref={props.groupRef ?? undefined}
      data-testid="side-strip-list-controls-start"
      className="flex min-w-0 items-center gap-1 [-webkit-app-region:no-drag] in-data-[switcher-alone]:flex-1"
    >
      <TaskListEnvironmentSwitcher rowRef={props.rowRef} />
      <TaskListLoneSectionNew buttonClassName="size-7" />
    </div>
  );
}

/**
 * Back, forward, the bell, History and the collapse toggle, last, at the row's
 * end. Where the row is too narrow for all five (a large interface size in
 * the narrowest list), the arrows keep a line of their own above the rest, so
 * nothing passes the list's edge and the toggle stays last.
 */
function ListEndControls(props: { readonly toggle: ReactNode }): ReactNode {
  return (
    <div
      data-testid="side-strip-list-controls-end"
      className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1 [-webkit-app-region:no-drag]"
    >
      <HistoryNavButtons />
      <div className="flex shrink-0 items-center gap-1">
        <BellAndHistory />
        {props.toggle}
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
 * The list's controls in the title band, which keeps its height, so nothing
 * wraps in it. While both groups fit with room left to drag it holds them,
 * either side of the gap the window is dragged by; otherwise it holds back
 * and forward, the gap, the bell, History and the toggle, and the first group
 * is the row below. The gap and the end group's controls are the same
 * elements either way, in the same document order; only `order` moves the
 * arrows after the gap, so the tab order stays the order on screen. The first
 * group is placed in its slot here ({@link useBandFirstGroup}).
 */
function TitleBandListControls({
  toggle,
  fits,
  setRow,
  setGap,
  placeInBand,
}: {
  readonly toggle: ReactNode;
  readonly fits: boolean;
  readonly setRow: (element: HTMLDivElement | null) => void;
  readonly setGap: (element: HTMLDivElement | null) => void;
  readonly placeInBand: GroupPlacement;
}): ReactNode {
  return (
    <div
      ref={setRow}
      data-testid="side-strip-title-band-controls"
      className="flex min-w-0 flex-1 items-center gap-1"
    >
      {fits ? <div ref={placeInBand} className="contents" /> : null}
      <div className={cn("flex shrink-0", fits && "order-last")}>
        <HistoryNavButtons />
      </div>
      <div
        ref={setGap}
        aria-hidden
        data-testid="side-strip-title-band-gap"
        className="min-w-0 flex-1"
      />
      <div className={cn("flex shrink-0", fits && "order-last")}>
        <BellAndHistory />
      </div>
      <div
        className={cn(
          "flex shrink-0 items-center [-webkit-app-region:no-drag]",
          fits && "order-last",
        )}
      >
        {toggle}
      </div>
    </div>
  );
}

/** Places the band's first group in a row; its cleanup runs as the row goes. */
type GroupPlacement = (
  element: HTMLDivElement | null,
) => (() => void) | undefined;

interface BandFirstGroup {
  /** What the group renders into, through a portal: moved, never re-created. */
  readonly host: HTMLDivElement;
  /** The row the group is in now, which the filter's menu spans. */
  readonly menuRow: RefObject<HTMLDivElement | null>;
  /** The band's slot for the group; the band's row is the row it spans. */
  readonly placeInBand: GroupPlacement;
  /** The row below the band. */
  readonly placeBelow: GroupPlacement;
}

/**
 * The title band's first group (the environment filter) as one element for
 * the band's whole life, moved between the band and the row below it as the
 * band stops or starts holding both groups. It is never re-created, so the
 * filter's open menu stays open. Taking the element out of the document drops
 * its focus, so the filter, focused as it left a row, is focused again where
 * it lands.
 */
function useBandFirstGroup(): BandFirstGroup {
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.className = "contents";
    return element;
  });
  const menuRow = useRef<HTMLDivElement | null>(null);
  const focusOnArrival = useRef<HTMLElement | null>(null);
  const place = useCallback(
    (target: HTMLDivElement, row: HTMLDivElement): (() => void) => {
      menuRow.current = row;
      if (host.parentElement !== target) target.append(host);
      const focused = focusOnArrival.current;
      focusOnArrival.current = null;
      if (
        focused !== null &&
        host.contains(focused) &&
        document.activeElement !== focused
      ) {
        focused.focus({ preventScroll: true });
      }
      // Runs as the row leaves, before it is taken out of the document.
      return () => {
        const active = document.activeElement;
        focusOnArrival.current =
          active instanceof HTMLElement && host.contains(active)
            ? active
            : null;
        if (menuRow.current === row) menuRow.current = null;
      };
    },
    [host],
  );
  const placeInBand = useCallback<GroupPlacement>(
    (slot) => {
      if (slot === null) return undefined;
      const row = slot.parentElement;
      return place(slot, row instanceof HTMLDivElement ? row : slot);
    },
    [place],
  );
  const placeBelow = useCallback<GroupPlacement>(
    (row) => (row === null ? undefined : place(row, row)),
    [place],
  );
  return { host, menuRow, placeInBand, placeBelow };
}

/** The room the band keeps free to drag the window by, beside its controls. */
const TITLE_BAND_MIN_DRAG_PX = 24;

interface TitleBandControls {
  /** Whether the band holds both groups. */
  readonly fits: boolean;
  readonly setRow: (element: HTMLDivElement | null) => void;
  readonly setGap: (element: HTMLDivElement | null) => void;
  readonly setStart: (element: HTMLDivElement | null) => void;
}

/**
 * Decides, from the width of the band's gap as the band and the first group
 * resize, whether the band holds both groups. Holding both, it keeps them
 * while the gap is at least the room to drag by: a first group that had to
 * give way leaves no gap, so a truncated label never counts as fitting.
 * Holding the end group alone, it takes the first group once the gap
 * has room for it, the flex gap beside it and the room to drag by.
 *
 * Both tests measure the same width (the band's, less both groups, its gaps
 * and the room to drag by), so each width has one answer and the layout never
 * flips between the two.
 */
function useTitleBandFit(): TitleBandControls {
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const [gap, setGap] = useState<HTMLDivElement | null>(null);
  const [start, setStart] = useState<HTMLDivElement | null>(null);
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    if (row === null || gap === null || start === null) return;
    const measure = (): void => {
      // The group is between the band and the row below: it is measured
      // once it lands.
      if (!start.isConnected) return;
      const free = gap.getBoundingClientRect().width;
      const flexGap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
      const needed = fits
        ? TITLE_BAND_MIN_DRAG_PX
        : contentWidthOf(start) + flexGap + TITLE_BAND_MIN_DRAG_PX;
      setFits(free >= needed);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    observer.observe(gap);
    observer.observe(start);
    // The group spans the row below the band, so its own box does not
    // change as its controls do.
    for (const child of start.children) observer.observe(child);
    return () => {
      observer.disconnect();
    };
  }, [row, gap, start, fits]);
  return { fits, setRow, setGap, setStart };
}

/**
 * The width a group's drawn controls take side by side with its gaps: its
 * own box is wider where it spans the row below the band.
 */
function contentWidthOf(group: HTMLElement): number {
  const widths = Array.from(
    group.children,
    (child) => child.getBoundingClientRect().width,
  ).filter((width) => width > 0);
  const gap = Number.parseFloat(getComputedStyle(group).columnGap) || 0;
  return (
    widths.reduce((sum, width) => sum + width, 0) +
    gap * Math.max(0, widths.length - 1)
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
