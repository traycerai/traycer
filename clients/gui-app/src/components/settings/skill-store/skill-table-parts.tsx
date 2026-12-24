import type { ReactNode } from "react";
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

/** A row that opens what it lists. It is one button, so its cells are spans in it. */
export function TableRowButton(props: {
  readonly columns: TableColumns;
  readonly className: string;
  readonly onOpen: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <button
      type="button"
      onClick={props.onOpen}
      className={cn(
        "grid w-full items-center gap-x-4 gap-y-1 px-3 py-1.5 text-left text-ui-sm outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
        props.className,
        props.columns.grid,
      )}
    >
      {props.children}
    </button>
  );
}
