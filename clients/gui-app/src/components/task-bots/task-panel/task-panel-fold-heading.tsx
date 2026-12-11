import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A group's heading that folds its rows: the panel's uppercase label and
 * count, as a button whose press folds or unfolds the group. The count stays
 * when it is folded, and on touch the heading is finger-sized.
 */
export function PanelFoldingGroupHeading(props: {
  readonly label: string;
  readonly count: number;
  readonly open: boolean;
  /** The id of the rows it folds, named while they are shown. */
  readonly controls: string | undefined;
  readonly onToggle: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      aria-expanded={props.open}
      // The rows unmount while folded, so it names them only while they show.
      aria-controls={props.open ? props.controls : undefined}
      onClick={props.onToggle}
      data-testid="task-panel-agents-group-heading"
      className="flex min-h-7 w-full min-w-0 items-center gap-1.5 rounded-md px-2 pt-2.5 pb-1 text-start text-ui-xs tracking-wider text-muted-foreground uppercase outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11 pointer-coarse:pt-1"
    >
      <ChevronRight
        aria-hidden
        className={cn(
          "size-3 shrink-0 transition-transform motion-reduce:transition-none",
          props.open && "rotate-90",
        )}
      />
      <span className="min-w-0 truncate">{props.label}</span>
      <span className="tracking-normal normal-case tabular-nums">
        {String(props.count)}
      </span>
    </button>
  );
}
