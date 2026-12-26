import {
  useLayoutEffect,
  useRef,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from "react";
import { flushSync } from "react-dom";
import { ChevronRight } from "lucide-react";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { Checkbox } from "@/components/ui/checkbox";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { headerCheckboxState } from "./header-checkbox-state";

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
  "grid w-full items-center gap-x-4 gap-y-1 px-3 py-1.5 text-left text-ui-sm";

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
        "flex min-h-10 flex-wrap items-center gap-x-4 px-3 py-1 text-ui-xs text-muted-foreground @xl/skills:grid",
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
 * The heads of a table whose rows can be ticked, and in their place, once some
 * are, how many and what can be done with them.
 */
export function TickableTableHeads(props: {
  readonly columns: TableColumns;
  /** Null where the person can tick nothing. */
  readonly tickAll: TickAll | null;
  /** What each column holds, for a screen reader while the actions stand in place of the heads. */
  readonly names: readonly string[];
  readonly actions: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const { tickAll } = props;
  const ticked = tickAll !== null && tickAll.ticked > 0;
  return (
    <div
      role="row"
      aria-rowindex={1}
      className={cn(
        "flex min-h-10 flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-1",
        !ticked && "text-ui-xs text-muted-foreground @xl/skills:grid",
        !ticked && props.columns.grid,
      )}
    >
      {/* The same element either way, so that the keyboard stays on the box. */}
      <span role="columnheader" className="flex">
        {tickAll === null ? null : <TickAllBox {...tickAll} />}
      </span>
      {ticked ? (
        <>
          {props.names.map((name) => (
            <span key={name} role="columnheader" className="sr-only">
              {name}
            </span>
          ))}
          <span className="text-ui-sm font-semibold tabular-nums">
            {tickAll.ticked} selected
          </span>
          <TickedActions>{props.actions}</TickedActions>
        </>
      ) : (
        props.children
      )}
    </div>
  );
}

/**
 * They go with the last tick, and the button that has the keyboard with them.
 * Nothing has it just after a menu of theirs closed.
 */
function TickedActions(props: { readonly children: ReactNode }): ReactNode {
  const actions = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = actions.current;
    return () => {
      const { activeElement } = document;
      if (
        activeElement === document.body ||
        node?.contains(activeElement) === true
      )
        node
          ?.closest("[role=row]")
          ?.querySelector<HTMLElement>("[role=checkbox]")
          ?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <span ref={actions} className="ms-auto flex flex-wrap items-center gap-1.5">
      {props.children}
    </span>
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
        className="flex w-full min-w-0 items-center gap-2 px-3 py-1.5 bg-foreground/3 text-left text-ui-sm outline-none hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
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
 * one in a `RowControls` cell or in something a control there has opened. The
 * keyboard opens it with its `RowOpener`.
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
        "border-t border-border/60",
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
        if (press.target.closest("[data-slot=row-controls]") !== null) return;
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

/** What the row opens, by name: the keyboard's way to it. Its press is the row's (`TableRow`). */
export function RowOpener(props: {
  readonly className: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <button
      type="button"
      data-slot="row-opener"
      className={cn(
        // Room for a heading in view, or the row the keyboard goes up to ends under it.
        "min-w-0 scroll-mt-14 truncate text-left outline-none",
        props.className,
      )}
    >
      {props.children}
    </button>
  );
}

/** A cell whose controls are pressed on their own, without opening the row. */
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
