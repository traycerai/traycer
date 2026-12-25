import type { MouseEvent, ReactNode } from "react";
import { flushSync } from "react-dom";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A table of the Skills page. Its heads and rows share `columns.grid`, which
 * applies from 36rem of the table's own width (`@xl/skills`); narrower, the
 * heads wrap and each row lays its cells out itself.
 */
export interface TableColumns {
  readonly grid: string;
  readonly count: number;
}

const HEADING_LINE =
  "flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left text-ui-sm";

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
        "flex flex-wrap items-center gap-x-4 px-3 py-1 text-ui-xs text-muted-foreground @xl/skills:grid",
        props.columns.grid,
      )}
    >
      {props.children}
    </div>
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

/** Folds a heading's rows away; null for rows that always show. */
interface TableFold {
  readonly folded: boolean;
  readonly onToggle: () => void;
}

/**
 * A heading over some of a table's rows. It stays in view over them. One that
 * folds nothing has no arrow to tell it from a row, so it is tinted: over the
 * surface its rows lie on, since in a dark theme the tint over the page's own
 * background comes out as the Settings window's colour.
 */
export function TableGroupHeading(props: {
  readonly columns: TableColumns;
  readonly rowIndex: number;
  readonly className: string;
  readonly fold: TableFold | null;
  /** The picture before the label; null for none. */
  readonly mark: ReactNode;
  readonly label: string;
  /** What stands after the label; null for none. */
  readonly aside: ReactNode;
}): ReactNode {
  const { fold } = props;
  const words = (
    <>
      {props.mark}
      <span className="min-w-0 truncate font-medium">{props.label}</span>
      {props.aside}
    </>
  );
  return (
    <TableSpan
      columns={props.columns}
      rowIndex={props.rowIndex}
      className={cn(
        "sticky top-0 z-10 bg-background",
        fold === null && "in-data-[slot=dialog-content]:bg-popover",
        props.className,
      )}
    >
      {fold === null ? (
        <div className={cn(HEADING_LINE, "bg-foreground/8")}>{words}</div>
      ) : (
        <button
          type="button"
          aria-expanded={!fold.folded}
          onClick={({ currentTarget }) => {
            flushSync(fold.onToggle);
            // A long group folded from its middle ends above the view, and its
            // heading with it.
            currentTarget.scrollIntoView({ block: "nearest" });
          }}
          className={cn(
            HEADING_LINE,
            "outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
          )}
        >
          <ChevronRight
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              !fold.folded && "rotate-90",
            )}
          />
          {words}
        </button>
      )}
    </TableSpan>
  );
}

/** A row that opens what it lists. It is one button, so its cells are spans in it. */
export function TableRowButton(props: {
  readonly columns: TableColumns;
  readonly className: string;
  readonly onOpen: (press: MouseEvent<HTMLButtonElement>) => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <button
      type="button"
      onClick={props.onOpen}
      className={cn(
        ROW_LINE,
        // Room for a heading in view, or the row the keyboard goes up to ends under it.
        "scroll-mt-12",
        "outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
        props.className,
        props.columns.grid,
      )}
    >
      {props.children}
    </button>
  );
}

/** A row among those that open, with nothing of its own to open. */
export function TableRowPlain(props: {
  readonly columns: TableColumns;
  readonly className: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className={cn(ROW_LINE, props.className, props.columns.grid)}>
      {props.children}
    </div>
  );
}
