import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type MouseEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { ChevronRight } from "lucide-react";
import {
  ClearSelectionButton,
  SelectionBar,
} from "@/components/settings/controls/selection-action-bar";
import { registerSettingsEscapeConsumer } from "@/components/settings/settings-escape-consumers";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { Checkbox } from "@/components/ui/checkbox";
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { headerCheckboxState } from "./header-checkbox-state";
import { TICKABLE_TABLE, focusTable } from "./use-focus-from-bar";

/**
 * A table of the Skills page. Its heads and rows share `columns.grid`, which
 * applies from 36rem of the table's own width (`@xl/skills`); narrower, the
 * heads wrap and each row lays its cells out itself.
 */
export interface TableColumns {
  readonly grid: string;
  readonly count: number;
}

const ROW_LINE =
  "grid w-full items-center gap-x-4 gap-y-1 px-3 py-1.5 text-left text-ui-sm @max-3xs/skills:gap-x-1.5 @max-3xs/skills:px-1.5";

export function TableBox(props: {
  readonly label: string;
  /** Its heads' row and all others. Said, because a long table does not hold them all (`RowsNearScreen`). */
  readonly rowCount: number;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      role="table"
      aria-label={props.label}
      aria-rowcount={props.rowCount}
      // `clip`, not `hidden`: a hidden box is a scrollport of its own, and a
      // heading that should stay in view would stick to it.
      className="@container/skills overflow-clip rounded-lg border border-border/60"
    >
      {props.children}
    </div>
  );
}

export function TableHeads(props: {
  readonly columns: TableColumns;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      role="row"
      aria-rowindex={1}
      className={cn(
        "flex min-h-10 flex-wrap items-center gap-x-4 px-3 py-1 text-ui-xs text-muted-foreground @max-3xs/skills:gap-x-1.5 @max-3xs/skills:px-1.5 @xl/skills:grid",
        props.columns.grid,
      )}
    >
      {props.children}
    </div>
  );
}

/** The box over the boxes of a table's rows. */
interface TickAll {
  /** How many rows can be ticked. */
  readonly of: number;
  readonly ticked: number;
  /** "Select all skills shown". */
  readonly words: string;
  readonly disabled: boolean;
  /** Ticks them all, or none while any is ticked. */
  readonly onPress: () => void;
}

/**
 * A table whose rows can be ticked. While any is, a bar with what can be done
 * with them stays at the foot of the view, over the rows, so that none moves.
 * Clear and Escape take every tick off and leave the keyboard on the box over
 * the table.
 */
export function TickableTable(props: {
  readonly label: string;
  readonly rowCount: number;
  readonly columns: TableColumns;
  /** Null where the person can tick nothing. */
  readonly tickAll: TickAll | null;
  /** The columns' heads, but for the box over the rows' boxes. */
  readonly heads: ReactNode;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const { tickAll } = props;
  const table = useRef<HTMLDivElement>(null);
  const ticked = tickAll !== null && tickAll.ticked > 0;
  const clear = () => {
    tickAll?.onPress();
    focusTable(table.current, "clear");
  };
  // Only once the table is drawn as the bar left it: the last tick can take
  // the box over the rows with it.
  const barHadKeyboard = useRef(false);
  useLayoutEffect(() => {
    if (!barHadKeyboard.current) return;
    barHadKeyboard.current = false;
    focusTable(table.current, "action");
  });
  return (
    // Its key is the table's own only while the keyboard is in it.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      ref={table}
      data-slot={TICKABLE_TABLE}
      // What the keyboard comes to in the table stops above the bar, which can
      // take two lines. The bar's own buttons are in view already.
      className={cn(ticked && "[&_[role=table]_button]:scroll-mb-28")}
      onKeyDown={(press) => {
        // In the Settings window its dialog has asked `TickedBar` before.
        if (press.key !== "Escape" || press.defaultPrevented || !ticked) return;
        if (!(press.target instanceof Node)) return;
        // A list or a dialog that a row opened is in the table in React only.
        if (!press.currentTarget.contains(press.target)) return;
        press.preventDefault();
        clear();
      }}
    >
      <TableBox label={props.label} rowCount={props.rowCount}>
        <TableHeads columns={props.columns}>
          <span role="columnheader" className="flex min-w-4">
            {tickAll === null ? null : <TickAllBox {...tickAll} />}
          </span>
          {props.heads}
        </TableHeads>
        {props.children}
      </TableBox>
      {ticked ? (
        <TickedBar
          table={table}
          count={tickAll.ticked}
          onClear={clear}
          onGoneWithKeyboard={() => {
            barHadKeyboard.current = true;
          }}
        >
          {props.actions}
        </TickedBar>
      ) : null}
    </div>
  );
}

function TickedBar(props: {
  readonly table: RefObject<HTMLDivElement | null>;
  readonly count: number;
  readonly onClear: () => void;
  /** It goes, and what has the keyboard goes with it. */
  readonly onGoneWithKeyboard: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const { table } = props;
  const bar = useRef<HTMLDivElement>(null);
  const clear = useEffectEvent(props.onClear);
  const goneWithKeyboard = useEffectEvent(props.onGoneWithKeyboard);
  useEffect(
    () =>
      registerSettingsEscapeConsumer(() => {
        if (table.current?.contains(document.activeElement) !== true)
          return false;
        clear();
        return true;
      }),
    [table],
  );
  useLayoutEffect(
    () => (bar.current === null ? undefined : keepNoticesAbove(bar.current)),
    [],
  );
  // It goes with the last tick, and the button that has the keyboard with it.
  // Nothing has it just after a menu of the bar closed.
  useLayoutEffect(() => {
    const node = bar.current;
    return () => {
      const { activeElement } = document;
      if (
        activeElement === document.body ||
        node?.contains(activeElement) === true
      )
        goneWithKeyboard();
    };
  }, []);
  return (
    <SelectionBar
      placement="sticky"
      barRef={bar}
      testIdPrefix="skills"
      count={props.count}
    >
      <ClearSelectionButton testIdPrefix="skills" onClear={props.onClear} />
      <span className="ms-auto flex flex-wrap items-center gap-1.5">
        {props.children}
      </span>
    </SelectionBar>
  );
}

function TickAllBox(props: TickAll): ReactNode {
  const words = props.ticked > 0 ? "Clear selection" : props.words;
  return (
    <TooltipWrapper
      // Never null: a label that comes and goes makes the box anew, and the
      // keyboard loses its place on it.
      label={words}
      side="top"
      sideOffset={undefined}
      align="start"
    >
      {/* The tooltip sets a `data-state` of its own, which on the box itself
          would replace the one its fill is drawn by. */}
      <span className={cn("flex", props.disabled && "opacity-50")}>
        <Checkbox
          checked={headerCheckboxState(props.of, props.ticked)}
          disabled={props.of === 0}
          // Not `disabled`: the keyboard comes to it from an action that is on its way.
          aria-disabled={props.disabled || undefined}
          aria-label={words}
          onCheckedChange={() => {
            if (!props.disabled) props.onPress();
          }}
        />
      </span>
    </TooltipWrapper>
  );
}

/** One thing across every column: a heading, or what stands in place of rows. */
export function TableSpan(props: {
  readonly columns: TableColumns;
  /** Which of the table's rows it is; its heads are the first. */
  readonly rowIndex: number;
  readonly className: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      role="row"
      aria-rowindex={props.rowIndex}
      className={cn("border-t border-border/60", props.className)}
    >
      <div role="cell" aria-colspan={props.columns.count}>
        {props.children}
      </div>
    </div>
  );
}

/** Folds a heading's rows away. */
interface TableFold {
  readonly folded: boolean;
  readonly onToggle: () => void;
}

/** A heading over some of a table's rows, which folds them. It stays in view over them. */
export function TableGroupHeading(props: {
  readonly columns: TableColumns;
  readonly rowIndex: number;
  readonly fold: TableFold;
  /** The picture before the label; null for none. */
  readonly mark: ReactNode;
  readonly label: string;
  readonly aside: ReactNode;
}): ReactNode {
  const { fold } = props;
  return (
    <TableSpan
      columns={props.columns}
      rowIndex={props.rowIndex}
      className="sticky top-0 z-10 bg-background in-data-[slot=dialog-content]:bg-popover"
    >
      <button
        type="button"
        aria-expanded={!fold.folded}
        onClick={({ currentTarget }) => {
          flushSync(fold.onToggle);
          // A long group folded from its middle ends above the view, and its
          // heading with it.
          currentTarget.scrollIntoView({ block: "nearest" });
        }}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-1.5 @max-3xs/skills:flex-wrap @max-3xs/skills:gap-1 @max-3xs/skills:px-1.5 bg-foreground/3 text-left text-ui-sm outline-none hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform",
            !fold.folded && "rotate-90",
          )}
        />
        {props.mark}
        <TruncatedTextWithTooltip
          text={props.label}
          className="min-w-0 truncate font-medium"
        />
        {props.aside}
      </button>
    </TableSpan>
  );
}

/** What a table does with a press on one of its rows. */
export type OpenRow = (press: MouseEvent<HTMLElement>) => void;

/**
 * A row with a cell for each column. A press anywhere on it opens it, but for
 * one on what a `RowControls` cell holds or on something a control there has
 * opened. The keyboard opens it with its `RowOpener`.
 */
export function TableRow({
  ref,
  ...props
}: {
  readonly columns: TableColumns;
  readonly rowIndex: number;
  /** Null for a row with nothing to open. */
  readonly onOpen: OpenRow | null;
  readonly ticked: boolean;
  readonly className: string;
  readonly children: ReactNode;
  readonly ref?: Ref<HTMLDivElement>;
}): ReactNode {
  const { onOpen } = props;
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- its `RowOpener` is the keyboard's way to the same.
    <div
      ref={ref}
      role="row"
      aria-rowindex={props.rowIndex}
      className={cn(
        ROW_LINE,
        "group/selectable-row border-t border-border/60",
        // A wrapped group heading can also cover the controls below the name.
        "@max-3xs/skills:[&_button]:scroll-mt-20",
        onOpen !== null &&
          "hover:bg-foreground/5 has-[[data-slot=row-opener]:focus-visible]:bg-foreground/5 has-[[data-slot=row-opener]:focus-visible]:ring-2 has-[[data-slot=row-opener]:focus-visible]:ring-ring/50 has-[[data-slot=row-opener]:focus-visible]:ring-inset",
        props.ticked && "bg-foreground/5",
        props.className,
        props.columns.grid,
      )}
      onClick={(press) => {
        if (onOpen === null || !(press.target instanceof Element)) return;
        // A list or a dialog that a control opened is this row's in React, not on the page.
        if (!press.currentTarget.contains(press.target)) return;
        const controls = press.target.closest("[data-slot=row-controls]");
        // The room beside them is the row's.
        if (controls !== null && controls !== press.target) return;
        // What the row opens gives the keyboard back to what had it. A press
        // beside the name would have left that to the panel around the table.
        press.currentTarget
          .querySelector<HTMLElement>("[data-slot=row-opener]")
          ?.focus({ preventScroll: true });
        onOpen(press);
      }}
    >
      {props.children}
    </div>
  );
}

/** The box that ticks a row: faint until it is ticked, its row is hovered or the keyboard comes to it. */
export function RowTick(props: {
  readonly label: string;
  readonly ticked: boolean;
  readonly disabled: boolean;
  readonly onTick: () => void;
}): ReactNode {
  return (
    <span
      className={cn(
        "flex",
        !props.ticked &&
          "opacity-40 group-hover/selectable-row:opacity-100 focus-within:opacity-100",
      )}
    >
      <Checkbox
        checked={props.ticked}
        disabled={props.disabled}
        aria-label={props.label}
        onCheckedChange={props.onTick}
      />
    </span>
  );
}

/** What the row opens, by name: the keyboard's way to it. Its press is the row's (`TableRow`). */
export function RowOpener(props: {
  /** The row's own among the table's, for a window that finds it again when it closes (`useFocusAfterClose`). */
  readonly rowKey: string;
  readonly className: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <button
      type="button"
      data-slot="row-opener"
      data-row-key={props.rowKey}
      className={cn(
        // Room for a heading in view, or the row the keyboard goes up to ends under it.
        "min-w-0 scroll-mt-14 text-left wrap-anywhere outline-none @xl/skills:truncate",
        props.className,
      )}
    >
      {props.children}
    </button>
  );
}

/** A cell whose controls are pressed on their own, without opening the row. The room beside them opens it. */
export function RowControls(props: {
  readonly className: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span role="cell" data-slot="row-controls" className={props.className}>
      {props.children}
    </span>
  );
}

/** One of several places in the row where a cell has such controls. The cell itself takes none (`contents`). */
export function RowControlsPart(props: {
  readonly className: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span data-slot="row-controls" className={props.className}>
      {props.children}
    </span>
  );
}
