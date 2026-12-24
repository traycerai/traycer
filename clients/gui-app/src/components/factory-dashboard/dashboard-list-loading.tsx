import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const ROW_WIDTHS = ["w-1/2", "w-1/3", "w-2/5"] as const;

/** A list on its way, in rows as tall as its own. */
export function DashboardListLoading(props: {
  readonly rows: 1 | 2 | 3;
}): ReactNode {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="flex flex-col border-t border-border"
      data-testid="dashboard-list-loading"
    >
      {ROW_WIDTHS.slice(0, props.rows).map((width) => (
        <div key={width} className="flex h-13 items-center justify-between">
          <Skeleton className={cn("h-3", width)} />
          <Skeleton className="h-3 w-1/12" />
        </div>
      ))}
    </div>
  );
}
