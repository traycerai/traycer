import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import type { SortWords, TableSort } from "./table-sort";

/** A column's name, which sorts by it. */
export function TableSortHead<Column extends string>(props: {
  readonly column: Column;
  readonly label: string;
  readonly words: SortWords;
  /** Its own order runs down, as newest first does; every other column's runs up. */
  readonly runsDown: boolean;
  readonly sort: TableSort<Column>;
  readonly onSort: (column: Column) => void;
  /** Where in its column it stands, as the values under it. */
  readonly align: "start" | "end";
  /** Where the heads stand over no columns (`TableColumns`), one that is not shown still names its cells for a screen reader. */
  readonly shownNarrow: boolean;
  readonly className: string;
}): ReactNode {
  const { column, sort, words } = props;
  const sorted = sort.column === column;
  const reversed = sorted && sort.reversed;
  const direction = props.runsDown === reversed ? "ascending" : "descending";
  const Arrow = direction === "ascending" ? ArrowUp : ArrowDown;
  // Held here, because a head that is not sorted has no order to name. Without
  // its tooltip the button would be another element, and lose the keyboard.
  const [hovered, setHovered] = useState(false);
  const saysOrder = sorted && hovered;
  return (
    <div
      role="columnheader"
      aria-sort={sorted ? direction : "none"}
      // Its button, which has the name, is off the screen then and off the screen reader.
      aria-label={props.shownNarrow ? undefined : props.label}
      className={cn(
        "flex min-w-0 items-center",
        props.align === "end" && "justify-end @max-xl/skills:ms-auto",
        !props.shownNarrow && "@max-xl/skills:sr-only",
        props.className,
      )}
    >
      <TooltipWrapper
        label={words[reversed ? 1 : 0]}
        side="top"
        sideOffset={undefined}
        align="start"
        open={saysOrder}
        onOpenChange={setHovered}
      >
        <Button
          type="button"
          variant="muted"
          size="xs"
          // Its box hangs over the edge, border included, so the name stands on it.
          className={cn(
            props.align === "end"
              ? "-me-[calc(--spacing(2)+1px)]"
              : "-ms-[calc(--spacing(2)+1px)]",
            !props.shownNarrow && "@max-xl/skills:hidden",
          )}
          onClick={() => props.onSort(column)}
        >
          {props.label}
          {sorted ? <Arrow aria-hidden data-icon="inline-end" /> : null}
        </Button>
      </TooltipWrapper>
    </div>
  );
}
