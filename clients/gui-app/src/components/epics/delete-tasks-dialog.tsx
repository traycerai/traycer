import { useRef, useState, type ReactNode, type RefObject } from "react";
import { AlertTriangle } from "lucide-react";
import {
  DeleteTasksBody,
  type DeleteWorktreeChoices,
} from "@/components/epics/delete-tasks-body";
import {
  useDeleteTasksSummary,
  type DeleteTasksRequest,
} from "@/components/epics/use-delete-tasks-summary";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";

export interface PendingTaskDelete {
  readonly request: DeleteTasksRequest;
  readonly worktrees: DeleteWorktreeChoices;
}

export interface DeleteTasksDialogProps {
  /** Null while nothing is waiting to be confirmed. */
  readonly pending: PendingTaskDelete | null;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}

/**
 * The Task-delete confirmation. Confirming closes it at once: the deletion runs
 * in the background off the mutation cache (as a worktree Sweep does), so there
 * is no pending hold here and an in-flight delete never locks a freshly opened
 * dialog.
 */
export function DeleteTasksDialog(props: DeleteTasksDialogProps): ReactNode {
  const { pending, onClose } = props;
  // Closing fades the dialog out, and it keeps its words while it does.
  const [shown, setShown] = useState(pending);
  if (pending !== null && pending !== shown) setShown(pending);
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        className="flex max-h-[min(90dvh,40rem)] w-[min(92vw,30rem)] min-w-0 flex-col overflow-hidden sm:max-w-lg"
        data-testid="delete-tasks-dialog"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelRef.current?.focus();
        }}
      >
        {shown === null ? null : (
          <DeleteTasksConfirmation
            pending={shown}
            cancelRef={cancelRef}
            onCancel={onClose}
            onConfirm={props.onConfirm}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function DeleteTasksConfirmation(props: {
  readonly pending: PendingTaskDelete;
  readonly cancelRef: RefObject<HTMLButtonElement | null>;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const { cancelRef, onCancel, onConfirm } = props;
  const { request, worktrees } = props.pending;
  const summary = useDeleteTasksSummary(request);
  return (
    <>
      <div className="flex min-w-0 shrink-0 items-start gap-3 px-5 pt-5 pb-4">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive ring-1 ring-destructive/15">
          <AlertTriangle className="size-4" aria-hidden />
        </div>
        <div className="max-h-[min(24dvh,14rem)] min-h-0 min-w-0 flex-1 space-y-1 overflow-y-auto overscroll-contain pr-1">
          <DialogTitle className="wrap-anywhere">{summary.title}</DialogTitle>
          <DialogDescription>{summary.description}</DialogDescription>
        </div>
      </div>
      <div
        className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain"
        data-testid="delete-tasks-scroll"
      >
        <DeleteTasksBody summary={summary} worktrees={worktrees} />
      </div>
      <div className="grid min-w-0 shrink-0 grid-cols-2 gap-2 border-t border-border/60 bg-foreground/3 px-5 py-3 sm:flex sm:justify-end">
        <Button
          ref={cancelRef}
          type="button"
          variant="ghost"
          size="sm"
          className="w-full sm:w-auto"
          onClick={onCancel}
          data-testid="delete-tasks-cancel"
        >
          Cancel
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          className="w-full sm:w-auto"
          disabled={worktrees.isChecking}
          onClick={onConfirm}
          data-testid="delete-tasks-confirm"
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
      </div>
    </>
  );
}
