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
import { SideHomeRow, type SideHomeRowAlign } from "./side-home-row";
import {
  SideStripNavRows,
  SideStripNewTask,
  SideStripTasksLabel,
} from "./side-strip-nav-rows";
import type { SideTabRowVariant } from "./side-tab-row";
import { useLiveAgentsInStrip, useSectionedStrip } from "./strip-agents-mode";
import {
  ENVIRONMENT_SWITCHER_ICON_MAX_REM,
  TaskListEnvironmentSwitcher,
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
 * Expanded: one row of the environment switcher as an icon button like the
 * bell's, a gap, then back, forward, the notifications bell, History and the
 * collapse toggle last ({@link useTopRowFit}). When the list is too narrow for
 * the icon, the second group wraps onto a row of its own, at the end, and the
 * switcher is boxed. On macOS with the strip at the left the row is the title
 * bar: a fixed-height drag row that reserves the traffic lights. It holds both
 * groups while they fit with room left to drag. Where it has room for the
 * switcher's icon but not the lone section's "+" beside it, the "+" is the
 * row below, alone at its end. Otherwise it holds back, forward, the bell,
 * History and the toggle, and the boxed switcher is the row below it. The
 * strip's floor there leaves room for the icon at every type size. While
 * Home is on, its fixed row is under those rows, above the list.
 *
 * Collapsed, one centred column: the expand toggle, the bell and History,
 * then, while Home is on, a divider and Home's tile. Task titles are not drawn
 * here. The arrows are not drawn either; their shortcuts still work. Settings
 * stays in the account menu.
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
    setStart: bindBandStart,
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
      {props.openTabRows ? null : <TaskListHome {...props} />}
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
            // The row below the band is part of the window's drag region.
            <TaskListLoneSectionNew buttonClassName="size-7 [-webkit-app-region:no-drag]" />,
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
  readonly placeInBand: GroupPlacement;
}): ReactNode {
  if (input.collapsed) return null;
  if (input.openTabRows) return <FirstRow toggle={input.toggle} />;
  return (
    <TitleBandListControls
      toggle={input.toggle}
      form={input.form}
      bindRow={input.bindRow}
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
 * Home over the task list, while it is on. Expanded: its fixed row, inset as
 * the list's rows are, lined up with the section headings. Collapsed: a
 * divider under the rail's controls, then Home as the first tile of the
 * rail's 8px rhythm the task tiles continue.
 */
function TaskListHome(props: SideStripTopBlockProps): ReactNode {
  const home = sideFixedRows(props, "section-headings");
  if (home === null) return null;
  if (props.variant === "expanded") {
    return <div className={SIDE_STRIP_INSET_CLASS}>{home}</div>;
  }
  return (
    <>
      <div
        aria-hidden
        data-testid="side-strip-rail-divider"
        className={cn(SIDE_STRIP_RAIL_DIVIDER_CLASS, "shrink-0 self-center")}
      />
      {home}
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
 * The list's controls in one row: the environment filter, then back, forward,
 * the bell, History and the collapse toggle at the end. The second group
 * wraps onto a row of its own, at the end, when the list is too narrow for
 * both. The row is what the filter's menu spans.
 */
function ListControls(props: { readonly toggle: ReactNode }): ReactNode {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const { form, setRow, setEnd, setStart } = useTopRowFit(
    PLAIN_ROW_MIN_GAP_PX,
    null,
  );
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
  placeInBand,
}: {
  readonly toggle: ReactNode;
  readonly form: TopRowForm;
  readonly bindRow: ElementBinding;
  readonly placeInBand: GroupPlacement;
}): ReactNode {
  const fits = form !== "below";
  return (
    <div
      ref={bindRow}
      data-testid="side-strip-title-band-controls"
      className="flex min-w-0 flex-1 items-center gap-1"
    >
      {fits ? <div ref={placeInBand} className="contents" /> : null}
      <div
        data-top-row-fixed
        className={cn("flex shrink-0", fits && "order-last")}
      >
        <HistoryNavButtons />
      </div>
      <div
        aria-hidden
        data-testid="side-strip-title-band-gap"
        className="min-w-0 flex-1"
      />
      <div
        data-top-row-fixed
        className={cn("flex shrink-0", fits && "order-last")}
      >
        <BellAndHistory />
      </div>
      <div
        data-top-row-fixed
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
 * below. It is never re-created, so the filter's open menu stays open;
 * {@link useTopRowFit} keeps the focus a move drops.
 */
function useMovingGroup(): MovingGroup {
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.className = "contents";
    return element;
  });
  const menuRow = useRef<HTMLDivElement | null>(null);
  const place = useCallback(
    (target: HTMLDivElement, row: HTMLDivElement): (() => void) => {
      menuRow.current = row;
      if (host.parentElement !== target) target.append(host);
      // Runs as the row leaves.
      return () => {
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
 * The room the plain row keeps between the switcher's group and the arrows,
 * so the two read as two groups.
 */
const PLAIN_ROW_MIN_GAP_PX = 8;

/**
 * A form that needs more room than the one drawn takes over only with this
 * much to spare, so a width at a crossing, or a size that settles a fraction
 * of a pixel either way, never flips the row back and forth. The title band's
 * floor (`SIDE_STRIP_TITLE_ROW_MIN_WIDTH_CLASS`) includes it.
 */
const TOP_ROW_HYSTERESIS_PX = 2;

/**
 * Where the switcher is: in the list's top row as the icon, with the lone
 * section's "+" beside it (`icon`); in the title band as the icon with the
 * "+" alone in the row below (`split`); or `below` it, boxed: the row below
 * the title band, or the first line of a row whose end group wrapped onto
 * the next.
 */
type TopRowForm = "icon" | "split" | "below";

/** The forms, the roomier first. */
const TOP_ROW_FORMS: ReadonlyArray<TopRowForm> = ["icon", "split", "below"];

function switcherFormOf(form: TopRowForm): EnvironmentSwitcherForm {
  return form === "below" ? "boxed" : "icon";
}

/** A callback ref that hands a measured element to its hook. */
type ElementBinding = (element: HTMLDivElement | null) => void;

interface TopRowFit {
  readonly form: TopRowForm;
  readonly setRow: ElementBinding;
  /** The plain row's end group; the title band measures its fixed controls. */
  readonly setEnd: ElementBinding;
  readonly setStart: ElementBinding;
}

/**
 * Decides, as the row and its controls resize (a drag, the interface type
 * size, the window leaving or entering full screen), where the switcher goes:
 * the icon in the top row, the lone section's "+" beside it when there is
 * one; in the title band, the icon without the "+", which takes the row below
 * (`split`); else the boxed switcher on a row of its own.
 *
 * The room is what the row leaves once its fixed controls are drawn: the
 * band's width less the arrows, the bell and History, the toggle and the gaps
 * between them, or the plain row's width less its end group. It does not
 * depend on where the switcher is, and every width in it is read afresh on
 * each pass, so each size has one answer. The icon is counted at its widest
 * (with a count), so ticking an environment never moves it. A roomier form
 * takes over only with {@link TOP_ROW_HYSTERESIS_PX} to spare.
 *
 * Moving the groups between rows takes their elements out of the document,
 * which drops focus: the control focused as the form changes is focused again
 * once every group has landed.
 *
 * `plusHost` holds the band's "+" wherever it is placed; the plain row's
 * (`null`) is in the switcher's group.
 */
function useTopRowFit(
  reservePx: number,
  plusHost: HTMLDivElement | null,
): TopRowFit {
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const [end, setEnd] = useState<HTMLDivElement | null>(null);
  const [start, setStart] = useState<HTMLDivElement | null>(null);
  const [form, setForm] = useState<TopRowForm>("icon");
  const drawnForm = useRef<TopRowForm>("icon");
  const focusToKeep = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    drawnForm.current = form;
    const focused = focusToKeep.current;
    focusToKeep.current = null;
    if (
      focused !== null &&
      focused.isConnected &&
      document.activeElement !== focused
    ) {
      focused.focus({ preventScroll: true });
    }
  }, [form]);
  useLayoutEffect(() => {
    if (row === null || start === null) return;
    const plusArea = plusHost ?? start;
    const plusOf = (): Element | null =>
      plusArea.querySelector(`[data-testid="${LONE_PLUS_TEST_ID}"]`);
    const measure = (): void => {
      // A group between the band and the row below is measured once it
      // lands.
      if (!start.isConnected) return;
      const flexGap = columnGapOf(row);
      const room =
        end === null ? bandRoomOf(row, flexGap) : plainRoomOf(row, end);
      const plusWidth = plusOf()?.getBoundingClientRect().width ?? 0;
      const beside = plusWidth > 0 ? columnGapOf(start) + plusWidth : 0;
      const icon = ENVIRONMENT_SWITCHER_ICON_MAX_REM * rootFontPx();
      const needed: Readonly<Record<TopRowForm, number>> = {
        icon: icon + beside + flexGap + reservePx,
        // Only the band splits, and only a group with a "+" to put below.
        split:
          end === null && beside > 0
            ? icon + flexGap + reservePx
            : Number.POSITIVE_INFINITY,
        below: Number.NEGATIVE_INFINITY,
      };
      const drawn = TOP_ROW_FORMS.indexOf(drawnForm.current);
      const next =
        TOP_ROW_FORMS.find((candidate, index) => {
          const spare = index < drawn ? TOP_ROW_HYSTERESIS_PX : 0;
          // A hundredth of a pixel for rounding: at the band's floor the
          // icon fills the room exactly.
          return room + 0.01 >= needed[candidate] + spare;
        }) ?? "below";
      if (next === drawnForm.current) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        (start.contains(active) || plusArea.contains(active))
      ) {
        focusToKeep.current = active;
      }
      drawnForm.current = next;
      setForm(next);
    };
    measure();
    const resizes = new ResizeObserver(measure);
    const observeAll = (): void => {
      resizes.disconnect();
      for (const element of [row, end, start, plusOf(), ...row.children]) {
        if (element !== null) resizes.observe(element);
      }
    };
    observeAll();
    const changes = new MutationObserver(() => {
      observeAll();
      measure();
    });
    changes.observe(row, { childList: true });
    changes.observe(plusArea, { childList: true, subtree: true });
    return () => {
      resizes.disconnect();
      changes.disconnect();
    };
  }, [row, end, start, plusHost, reservePx]);
  return { form, setRow, setEnd, setStart };
}

/** The lone section's "+" slot ({@link TaskListLoneSectionNew}). */
const LONE_PLUS_TEST_ID = "task-list-switcher-row-new";

/**
 * The band's room for the switcher's group and the gap to drag by: its width
 * less its fixed controls (`data-top-row-fixed`) and the gaps the gap and
 * they keep between them.
 */
function bandRoomOf(row: HTMLElement, flexGap: number): number {
  const fixed = Array.from(
    row.querySelectorAll(":scope > [data-top-row-fixed]"),
    (control) => control.getBoundingClientRect().width,
  );
  return (
    row.getBoundingClientRect().width -
    fixed.reduce((sum, width) => sum + width, 0) -
    flexGap * fixed.length
  );
}

/** The plain row's room for the switcher's group: its width less the end group. */
function plainRoomOf(row: HTMLElement, end: HTMLElement): number {
  return row.getBoundingClientRect().width - contentWidthOf(end);
}

function rootFontPx(): number {
  return (
    Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  );
}

function columnGapOf(element: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(element).columnGap) || 0;
}

/**
 * The width a group's drawn controls take side by side with its gaps, as if
 * on one line: the end group wraps its arrows onto a line of their own where
 * the row is narrow.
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
