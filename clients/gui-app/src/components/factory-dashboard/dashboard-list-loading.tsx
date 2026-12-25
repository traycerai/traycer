import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const ROW_WIDTHS = ["w-1/2", "w-1/3", "w-2/5"] as const;

const ROW_HEIGHTS = { one: "h-8", two: "h-13" } as const;

/** A list on its way, in rows as tall as its own. */
export function DashboardListLoading(props: {
  /** How many lines of text the list's rows have. */
  readonly lines: keyof typeof ROW_HEIGHTS;
}): ReactNode {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="flex flex-col border-t border-border"
      data-testid="dashboard-list-loading"
    >
      {ROW_WIDTHS.map((width) => (
        <div
          key={width}
          className={cn(
            "flex items-center justify-between gap-4",
            ROW_HEIGHTS[props.lines],
          )}
        >
          <Skeleton className={cn("h-3", width)} />
          <Skeleton className="h-3 w-1/8" />
          <Skeleton className="h-3 w-1/12" />
        </div>
      ))}
    </div>
  );
}
