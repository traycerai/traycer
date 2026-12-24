import type { ReactNode } from "react";
import { historySelectAllAction } from "@/components/epics/history-select-all-action";
import type { HistorySelectionBarProps } from "@/components/epics/history-selection-bar";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";

/** What stands where the search and the filters were while tasks are picked. */
export function MobileHistorySelectionHeader(props: {
  readonly selection: HistorySelectionBarProps;
}): ReactNode {
  const { selection } = props;
  const selectAll = historySelectAllAction(selection);
  return (
    <div className="flex min-h-12 shrink-0 items-center gap-1">
      <div role="status" className="min-w-0 flex-1">
        <p className="flex items-center gap-2 font-medium tabular-nums">
          {selection.selectedCount} selected
          {selectAll.kind === "stop" ? (
            <AgentSpinningDots
              variant="dots"
              className={undefined}
              testId={undefined}
              tone="muted"
            />
          ) : null}
        </p>
        {selectAll.kind === "retry" ? (
          <p className="text-ui-xs text-muted-foreground">
            Some tasks couldn&apos;t be loaded
          </p>
        ) : null}
      </div>
      {/* One button whatever it offers, so Select all leaves the focus on
          Stop. */}
      <Button
        variant="ghost"
        size="default-touch"
        disabled={selectAll.disabled}
        onClick={selectAll.onPress}
      >
        {selectAll.label}
      </Button>
      <Button variant="ghost" size="default-touch" onClick={selection.onCancel}>
        Cancel
      </Button>
    </div>
  );
}

/** What the picked tasks can be put through, above the home indicator. */
export function MobileHistorySelectionBar(props: {
  readonly selection: HistorySelectionBarProps;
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
        aria-haspopup="dialog"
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
