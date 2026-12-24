import type { ReactNode } from "react";
import type { HistoryTaskControlsProps } from "@/components/epics/history-task-controls";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";

type ActiveHistorySelectionControls = Extract<
  HistoryTaskControlsProps["selection"],
  { readonly kind: "active" }
>;

/** What stands where the search and the filters were while tasks are picked. */
export function MobileHistorySelectionHeader(props: {
  readonly selection: ActiveHistorySelectionControls;
}): ReactNode {
  const { selection } = props;
  return (
    <div className="flex min-h-11 shrink-0 items-center gap-1">
      <p role="status" className="min-w-0 flex-1 truncate font-medium">
        {selection.selectedCount} selected
      </p>
      <Button
        variant="ghost"
        size="default-touch"
        disabled={!selection.canSelect || selection.isSelectAllPending}
        onClick={
          selection.allVisibleSelected
            ? selection.onDeselectAll
            : selection.onSelectAll
        }
      >
        {selection.isSelectAllPending ? (
          <AgentSpinningDots
            variant="dots"
            className={undefined}
            testId={undefined}
            tone="muted"
          />
        ) : null}
        {selection.allVisibleSelected ? "Deselect all" : "Select all"}
      </Button>
      <Button variant="ghost" size="default-touch" onClick={selection.onCancel}>
        Cancel
      </Button>
    </div>
  );
}

/** What the picked tasks can be put through, above the home indicator. */
export function MobileHistorySelectionBar(props: {
  readonly selection: ActiveHistorySelectionControls;
}): ReactNode {
  const { selection } = props;
  return (
    <div
      data-testid="mobile-history-selection-bar"
      className="-mx-4 flex shrink-0 gap-2.5 border-t border-border/60 px-4 pt-3 pb-safe-bottom-gutter"
    >
      <Button
        variant="outline"
        size="default-touch"
        className="flex-1"
        aria-haspopup="dialog"
        disabled={!selection.canSweepSelected || selection.isSelectAllPending}
        onClick={selection.onSweepSelected}
      >
        Sweep worktrees
      </Button>
      <Button
        variant="destructive"
        size="default-touch"
        className="flex-1"
        disabled={
          selection.selectedCount === 0 ||
          selection.isDeletePending ||
          selection.isSelectAllPending
        }
        onClick={selection.onDeleteSelected}
      >
        Delete
      </Button>
    </div>
  );
}
