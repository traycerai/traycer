import type { ReactNode } from "react";
import { Paintbrush, Trash2 } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";

export interface HistorySelectionBarProps {
  readonly selectedCount: number;
  /** Whether Select all can start; the bar offers Deselect all without it. */
  readonly canSelect: boolean;
  readonly isSelectAllPending: boolean;
  /** Select all ended before every page was in. */
  readonly isSelectAllIncomplete: boolean;
  readonly allSelected: boolean;
  readonly isDeletePending: boolean;
  /** At least one selected task owns a worktree the dialog could list. */
  readonly canSweepSelected: boolean;
  readonly onSelectAll: () => void;
  readonly onStopSelectAll: () => void;
  readonly onDeselectAll: () => void;
  readonly onCancel: () => void;
  readonly onDeleteSelected: () => void;
  readonly onSweepSelected: () => void;
}

/** What History shows under the search while tasks are being selected. */
export function HistorySelectionBar(
  props: HistorySelectionBarProps,
): ReactNode {
  const { selectedCount, isSelectAllPending } = props;
  return (
    <div
      className="flex w-full min-w-0 flex-wrap items-center gap-1"
      role="group"
      aria-label="Selected tasks"
      data-testid="history-selection-bar"
    >
      <span
        className="px-1 text-ui-sm font-medium tabular-nums"
        aria-live="polite"
      >
        {selectedCount} selected
      </span>
      <SelectAllControl {...props} />
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-haspopup="dialog"
          data-testid="epics-list-sweep-selected"
          disabled={!props.canSweepSelected || isSelectAllPending}
          onClick={props.onSweepSelected}
        >
          <Paintbrush />
          Sweep worktrees
        </Button>
        <Button
          type="button"
          variant="destructive-ghost"
          size="sm"
          aria-haspopup="dialog"
          data-testid="epics-list-delete-selected"
          disabled={
            selectedCount === 0 || props.isDeletePending || isSelectAllPending
          }
          onClick={props.onDeleteSelected}
        >
          <Trash2 />
          Delete
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={props.onCancel}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

/**
 * One button whatever it offers, so pressing Select all leaves the keyboard on
 * Stop.
 */
function SelectAllControl(props: HistorySelectionBarProps): ReactNode {
  const { allSelected, isSelectAllPending: pending } = props;
  const incomplete = !pending && props.isSelectAllIncomplete;
  let label = allSelected ? "Deselect all" : "Select all";
  let onPress = allSelected ? props.onDeselectAll : props.onSelectAll;
  if (pending) {
    label = "Stop";
    onPress = props.onStopSelectAll;
  } else if (incomplete) {
    label = "Try again";
    onPress = props.onSelectAll;
  }
  return (
    <>
      {pending ? (
        <span className="flex items-center gap-1.5 text-ui-sm text-muted-foreground">
          <AgentSpinningDots
            variant="dots"
            className={undefined}
            testId={undefined}
            tone="muted"
          />
          Selecting all
        </span>
      ) : null}
      {incomplete ? (
        <span className="text-ui-sm text-muted-foreground" role="status">
          Some tasks couldn&apos;t be loaded
        </span>
      ) : null}
      <Button
        type="button"
        variant={incomplete ? "outline" : "ghost"}
        size="sm"
        disabled={!pending && !props.canSelect}
        onClick={onPress}
      >
        {label}
      </Button>
    </>
  );
}
