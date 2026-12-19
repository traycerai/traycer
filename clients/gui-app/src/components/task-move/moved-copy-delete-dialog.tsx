import type { ReactNode } from "react";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { cn } from "@/lib/utils";

/** A line under the confirm: why the copy stayed, or that the delete failed. */
export interface MovedCopyNote {
  readonly text: string;
  readonly failed: boolean;
}

/** The confirm for deleting the copy a moved agent left on its old computer. */
export function MovedCopyDeleteDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly targetLabel: string;
  readonly sourceLabel: string;
  readonly pending: boolean;
  readonly note: MovedCopyNote | null;
  readonly onConfirm: () => void;
}): ReactNode {
  return (
    <ConfirmDestructiveDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Delete the old copy?"
      description={`The agent keeps running on ${props.targetLabel}. Anything on ${props.sourceLabel} that did not move with it is lost.`}
      cascadeSummary={null}
      actionLabel="Delete copy"
      isPending={props.pending}
      blockedReason={null}
      onConfirm={props.onConfirm}
    >
      {props.note === null ? null : (
        <p
          role="alert"
          className={cn(
            "px-5 pb-5 text-ui-sm",
            props.note.failed ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {props.note.text}
        </p>
      )}
    </ConfirmDestructiveDialog>
  );
}
