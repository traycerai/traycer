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
import {
  TaskListEnvironmentSwitcher,
  TaskListEnvironmentSwitcherSizer,
  type EnvironmentSwitcherForm,
} from "./task-list-environment-switcher";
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
 * the notifications bell, History and the collapse toggle last. The switcher
 * is a quiet label where that fits, else an icon button like the bell's
 * ({@link useTopRowFit}). When the list is too narrow for either, the second
 * group wraps onto a row of its own, at the end, and the switcher is boxed.
 * On macOS with the strip at the left the row is the title bar: a
 * fixed-height drag row that reserves the traffic lights. It holds both
 * groups while they fit with room left to drag. Where it has room for the
 * switcher's icon but not the lone section's "+" beside it, the "+" is the
 * row below, alone at its end. Otherwise it holds back, forward, the bell,
 * History and the toggle, and the boxed switcher is the row below it. The
 * strip's floor there leaves room for the icon with a count.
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
  const {
    host: groupHost,
    menuRow,
    placeInBand: placeGroupInBand,
    placeBelow: placeGroupBelow,
  } = useMovingGroup();
  const {
    host: plusHost,
    placeInBand: placePlusInGroup,
    placeBelow: placePlusBelow,
  } = useMovingGroup();
  const {
    form: bandForm,
    setRow: bindBandRow,
    setGap: bindBandGap,
    setStart: bindBandStart,
    setSizer: bindBandSizer,
  } = useTopRowFit(TITLE_BAND_MIN_DRAG_PX, plusHost);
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
            form: bandForm,
            bindRow: bindBandRow,
            bindGap: bindBandGap,
            bindSizer: bindBandSizer,
            placeInBand: placeGroupInBand,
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
          bandForm={bandForm}
          placeGroupBelowBand={placeGroupBelow}
          placePlusBelowBand={placePlusBelow}
        />
      )}
      {/* Last, so the row each lands in is placed before its controls mount. */}
      {bandLeadsList ? (
        <>
          {createPortal(
            <ListStartControls
              rowRef={menuRow}
              bindGroup={bindBandStart}
              form={bandForm}
              plus={
                bandForm === "split" ? null : (
                  <div ref={placePlusInGroup} className="contents" />
                )
              }
            />,
            groupHost,
          )}
          {createPortal(
            <TaskListLoneSectionNew buttonClassName="size-7" />,
            plusHost,
          )}
        </>
      ) : null}
    </div>
  );
}

/** What the title band holds: nothing over the rail, the controls' first row otherwise. */
function titleBandContent(input: {
  readonly collapsed: boolean;
  readonly openTabRows: boolean;
  readonly toggle: ReactNode;
  readonly form: TopRowForm;
  readonly bindRow: ElementBinding;
  readonly bindGap: ElementBinding;
  readonly bindSizer: ElementBinding;
  readonly placeInBand: GroupPlacement;
}): ReactNode {
  if (input.collapsed) return null;
  if (input.openTabRows) return <FirstRow toggle={input.toggle} />;
  return (
    <TitleBandListControls
      toggle={input.toggle}
      form={input.form}
      bindRow={input.bindRow}
      bindGap={input.bindGap}
      bindSizer={input.bindSizer}
      placeInBand={input.placeInBand}
    />
  );
}

function TaskListControls(props: {
  readonly collapsed: boolean;
  readonly ownsTitleBar: boolean;
  readonly toggle: ReactNode;
  /** In the title band's case: where the band put the switcher. */
  readonly bandForm: TopRowForm;
  readonly placeGroupBelowBand: GroupPlacement;
  readonly placePlusBelowBand: GroupPlacement;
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
    // While the band holds both groups nothing is below it. Otherwise the
    // band keeps the end group, and the switcher's group is here, or only
    // the lone section's "+" where the band has room for the switcher alone.
    if (props.bandForm === "below" || props.bandForm === "split") {
      return (
        <div className={SIDE_STRIP_INSET_CLASS}>
          <BelowBandRow
            key={props.bandForm}
            place={
              props.bandForm === "below"
                ? props.placeGroupBelowBand
                : props.placePlusBelowBand
            }
          />
        </div>
      );
    }
    return null;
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
  const { form, setRow, setEnd, setStart, setSizer } = useTopRowFit(0, null);
  const bindRow = useCallback(
    (element: HTMLDivElement | null) => {
      rowRef.current = element;
      setRow(element);
    },
    [setRow],
  );
  return (
    <div
      ref={bindRow}
      data-testid="side-strip-list-controls"
      className="flex flex-wrap items-center gap-1"
    >
      <TaskListEnvironmentSwitcherSizer bindSizer={setSizer} />
      <ListStartControls
        rowRef={rowRef}
        bindGroup={setStart}
        form={form}
        plus={<TaskListLoneSectionNew buttonClassName="size-7" />}
      />
      <ListEndControls toggle={props.toggle} bindGroup={setEnd} />
    </div>
  );
}

/**
 * The row below the title band that the band's first group lands in while
 * the band has no room for both groups, or the lone section's "+" alone, at
 * its end, while the band has room for the switcher only. The row is what the
 * filter's menu spans.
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
function ListStartControls({
  rowRef,
  bindGroup,
  form,
  plus,
}: {
  readonly rowRef: RefObject<HTMLDivElement | null>;
  readonly bindGroup: ElementBinding;
  readonly form: TopRowForm;
  /** The lone section's "+", or its slot; `null` where it is in another row. */
  readonly plus: ReactNode;
}): ReactNode {
  return (
    <div
      ref={bindGroup}
      data-testid="side-strip-list-controls-start"
      className="flex min-w-0 items-center gap-1 [-webkit-app-region:no-drag] in-data-[switcher-alone]:flex-1"
    >
      <TaskListEnvironmentSwitcher
        rowRef={rowRef}
        form={switcherFormOf(form)}
      />
      {plus}
    </div>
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
  bindGroup,
}: {
  readonly toggle: ReactNode;
  readonly bindGroup: ElementBinding;
}): ReactNode {
  return (
    <div
      ref={bindGroup}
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
 * The list's controls in the title band, which keeps its height, so nothing
 * wraps in it. While both groups fit with room left to drag it holds them,
 * either side of the gap the window is dragged by; otherwise it holds back
 * and forward, the gap, the bell, History and the toggle, and the first group
 * is the row below. The gap and the end group's controls are the same
 * elements either way, in the same document order; only `order` moves the
 * arrows after the gap, so the tab order stays the order on screen. The first
 * group is placed in its slot here ({@link useMovingGroup}).
 */
function TitleBandListControls({
  toggle,
  form,
  bindRow,
  bindGap,
  bindSizer,
  placeInBand,
}: {
  readonly toggle: ReactNode;
  readonly form: TopRowForm;
  readonly bindRow: ElementBinding;
  readonly bindGap: ElementBinding;
  readonly bindSizer: ElementBinding;
  readonly placeInBand: GroupPlacement;
}): ReactNode {
  const fits = form !== "below";
  return (
    <div
      ref={bindRow}
      data-testid="side-strip-title-band-controls"
      className="flex min-w-0 flex-1 items-center gap-1"
    >
      <TaskListEnvironmentSwitcherSizer bindSizer={bindSizer} />
      {fits ? <div ref={placeInBand} className="contents" /> : null}
      <div className={cn("flex shrink-0", fits && "order-last")}>
        <HistoryNavButtons />
      </div>
      <div
        ref={bindGap}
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

/** Places a moving group in a row; its cleanup runs as the row goes. */
type GroupPlacement = (
  element: HTMLDivElement | null,
) => (() => void) | undefined;

interface MovingGroup {
  /** What the group renders into, through a portal: moved, never re-created. */
  readonly host: HTMLDivElement;
  /** The row the group is in now, which the filter's menu spans. */
  readonly menuRow: RefObject<HTMLDivElement | null>;
  /** A slot in a row; the slot's parent is the row it spans. */
  readonly placeInBand: GroupPlacement;
  /** The row below the band. */
  readonly placeBelow: GroupPlacement;
}

/**
 * One of the title band's moving groups as one element for the band's whole
 * life, moved between the band and the row below it as the band's room
 * changes: the environment filter's group, and the lone section's "+", which
 * is in that group or, where the band has room for the filter only, alone
 * below. It is never re-created, so the filter's open menu stays open. Taking
 * the element out of the document drops its focus, so a control focused as it
 * left a row is focused again where it lands.
 */
function useMovingGroup(): MovingGroup {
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

/**
 * Where the switcher is: in the list's top row as text or as an icon; in the
 * title band as an icon with the lone section's "+" alone in the row below
 * (`split`); or `below` it, boxed: the row below the title band, or the first
 * line of a row whose end group wrapped onto the next.
 */
type TopRowForm = "text" | "icon" | "split" | "below";

function switcherFormOf(form: TopRowForm): EnvironmentSwitcherForm {
  switch (form) {
    case "text":
      return "text";
    case "icon":
    case "split":
      return "icon";
    case "below":
      return "boxed";
  }
}

/** The switcher's forms beside the lone section's "+", the roomier first. */
const TOP_ROW_FORMS: ReadonlyArray<"text" | "icon"> = ["text", "icon"];

/** A callback ref that hands a measured element to its hook. */
type ElementBinding = (element: HTMLDivElement | null) => void;

interface TopRowFit {
  readonly form: TopRowForm;
  readonly setRow: ElementBinding;
  /** The title band's gap; the plain row has none. */
  readonly setGap: ElementBinding;
  /** The plain row's end group; the title band measures its gap instead. */
  readonly setEnd: ElementBinding;
  readonly setStart: ElementBinding;
  readonly setSizer: ElementBinding;
}

/**
 * Decides, as the row, its controls and the switcher's label resize, which
 * form the switcher takes in the list's top row: text where it fits with the
 * room to drag by, else the icon where that fits, both beside the lone
 * section's "+" when there is one. In the title band the icon then stays
 * without the "+", which takes the row below (`split`); else the switcher's
 * group has a row of its own. Each form is measured from
 * {@link TaskListEnvironmentSwitcherSizer}, and the "+" wherever it is,
 * against the room the row leaves for the group: the band's gap plus the
 * group while the band holds it, or the plain row less its end group. That
 * room is the same whichever form is drawn, so each width has one answer and
 * the layout never flips between two.
 *
 * `plusHost` holds the band's "+" wherever it is placed; the plain row's
 * (`null`) is in the switcher's group.
 */
function useTopRowFit(
  reservePx: number,
  plusHost: HTMLDivElement | null,
): TopRowFit {
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const [gap, setGap] = useState<HTMLDivElement | null>(null);
  const [end, setEnd] = useState<HTMLDivElement | null>(null);
  const [start, setStart] = useState<HTMLDivElement | null>(null);
  const [sizer, setSizer] = useState<HTMLDivElement | null>(null);
  const [form, setForm] = useState<TopRowForm>("text");
  useLayoutEffect(() => {
    if (row === null || start === null || sizer === null) return;
    if (gap === null && end === null) return;
    const plusArea = plusHost ?? start;
    const flexGap = columnGapOf(row);
    const plusOf = (): Element | null =>
      plusArea.querySelector(`[data-testid="${LONE_PLUS_TEST_ID}"]`);
    const faceWidth = (candidate: "text" | "icon"): number =>
      sizer
        .querySelector(`[data-sized-form="${candidate}"]`)
        ?.getBoundingClientRect().width ?? Number.POSITIVE_INFINITY;
    const measure = (): void => {
      // A group between the band and the row below is measured once it
      // lands.
      if (!start.isConnected || !plusArea.isConnected) return;
      const room =
        gap === null
          ? row.getBoundingClientRect().width -
            (end === null ? 0 : contentWidthOf(end))
          : gap.getBoundingClientRect().width +
            (row.contains(start)
              ? start.getBoundingClientRect().width + flexGap
              : 0);
      const plusWidth = plusOf()?.getBoundingClientRect().width ?? 0;
      const beside = plusWidth > 0 ? columnGapOf(start) + plusWidth : 0;
      // A hundredth of a pixel for rounding: at the band's floor the widest
      // icon fills the room exactly, and anything more would wrap the plain
      // row.
      const fitsIn = (width: number): boolean =>
        room + 0.01 >= width + flexGap + reservePx;
      const fitting = TOP_ROW_FORMS.find((candidate) =>
        fitsIn(faceWidth(candidate) + beside),
      );
      if (fitting !== undefined) setForm(fitting);
      else if (gap !== null && beside > 0 && fitsIn(faceWidth("icon"))) {
        setForm("split");
      } else setForm("below");
    };
    measure();
    const resizes = new ResizeObserver(measure);
    const observeAll = (): void => {
      resizes.disconnect();
      for (const element of [row, gap, end, start, sizer, plusOf()]) {
        if (element !== null) resizes.observe(element);
      }
      // The group spans the row below the band, so its own box does not
      // change as its controls come and go.
      for (const child of start.children) resizes.observe(child);
    };
    observeAll();
    const changes = new MutationObserver(() => {
      observeAll();
      measure();
    });
    changes.observe(start, { childList: true });
    changes.observe(plusArea, { childList: true, subtree: true });
    return () => {
      resizes.disconnect();
      changes.disconnect();
    };
  }, [row, gap, end, start, sizer, plusHost, reservePx]);
  return { form, setRow, setGap, setEnd, setStart, setSizer };
}

/** The lone section's "+" slot ({@link TaskListLoneSectionNew}). */
const LONE_PLUS_TEST_ID = "task-list-switcher-row-new";

function columnGapOf(element: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(element).columnGap) || 0;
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
  return (
    widths.reduce((sum, width) => sum + width, 0) +
    columnGapOf(group) * Math.max(0, widths.length - 1)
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
