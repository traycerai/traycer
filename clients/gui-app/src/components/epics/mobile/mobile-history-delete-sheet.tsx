import { useState, type ReactNode } from "react";
import { DeleteTasksBody } from "@/components/epics/delete-tasks-body";
import type {
  DeleteTasksDialogProps,
  PendingTaskDelete,
} from "@/components/epics/delete-tasks-dialog";
import { MobileHistorySheet } from "@/components/epics/mobile/mobile-history-sheet";
import { useDeleteTasksSummary } from "@/components/epics/use-delete-tasks-summary";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The body's own controls at the size a finger needs. A total's line stands in
 * the middle of its row, level with its icon. A worktree's label is large
 * enough already; the checkbox of a whole group has none around it.
 */
const TOUCH_BODY_CLASS = cn(
  "[&_[data-slot=collapsible-trigger]]:min-h-[44px] [&_[data-slot=collapsible-trigger]]:items-center [&_li:has(>[data-slot=collapsible])>span]:h-[44px]",
  // The centre is 1.75rem from the sheet edge and 1.25rem from the disclosure.
  // Move it off the heading's alignment only if the sheet would clip the target.
  "[&_div>[data-slot=checkbox]]:ms-[max(0px,22px-1.75rem)] [&_div>[data-slot=checkbox]]:me-[max(0px,22px-1rem)]",
  "[&_div>[data-slot=checkbox]]:relative [&_div>[data-slot=checkbox]]:after:absolute [&_div>[data-slot=checkbox]]:after:top-1/2 [&_div>[data-slot=checkbox]]:after:left-1/2 [&_div>[data-slot=checkbox]]:after:size-[44px] [&_div>[data-slot=checkbox]]:after:-translate-1/2",
);

/** The desktop's delete confirmation, as a sheet that rises from the bottom. */
export function MobileHistoryDeleteSheet(
  props: DeleteTasksDialogProps,
): ReactNode {
  const { pending } = props;
  // Closing slides the sheet away, and it keeps its words while it does.
  const [shown, setShown] = useState(pending);
  if (pending !== null && pending !== shown) setShown(pending);
  if (shown === null) return null;
  return (
    <DeleteSheet
      open={pending !== null}
      pending={shown}
      onClose={props.onClose}
      onConfirm={props.onConfirm}
    />
  );
}

function DeleteSheet(props: {
  readonly open: boolean;
  readonly pending: PendingTaskDelete;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const { request, worktrees } = props.pending;
  const summary = useDeleteTasksSummary(request);
  return (
    <MobileHistorySheet
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      role="alertdialog"
      title={summary.title}
      description={summary.description}
      titleAction={null}
      fixedHeight={false}
      cover={null}
      footer={
        <>
          <Button
            variant="destructive"
            size="default-touch"
            className="w-full"
            disabled={worktrees.isChecking}
            onClick={props.onConfirm}
          >
            {worktrees.isChecking ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            {summary.confirmLabel}
          </Button>
          <Button
            variant="outline"
            size="default-touch"
            className="w-full"
            onClick={props.onClose}
          >
            Cancel
          </Button>
        </>
      }
    >
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-contain pt-3",
          TOUCH_BODY_CLASS,
        )}
      >
        <DeleteTasksBody summary={summary} worktrees={worktrees} />
      </div>
    </MobileHistorySheet>
  );
}
