import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { UndoWarning } from "../undo-review";
import { useUndoReview, type PreviewUndo } from "../use-undo-review";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RevertArtifactsCheckbox } from "./revert-artifacts-checkbox";

interface RevertOnEditDialogProps {
  readonly targetMessageId?: string | null;
  readonly previewUndo?: PreviewUndo;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /**
   * "Also revert artifacts", held by the owner beside `open`, which checks it
   * again each time the question opens.
   */
  readonly revertArtifacts: boolean;
  readonly onRevertArtifactsChange: (revertArtifacts: boolean) => void;
  readonly onRevert: (revertArtifacts: boolean) => void;
  readonly onDontRevert: () => void;
  /**
   * `null` when the transcript below the edit point is not fully hydrated and
   * the artifacts in scope therefore cannot be counted from this side. The
   * opt-out still renders, without a number.
   */
  readonly artifactCount: number | null;
  /**
   * Items parked in the message queue. The edit neither clears them nor
   * changes when they run, so the dialog names them to avoid surprise. The
   * copy deliberately says "when the queue next runs" rather than "after this
   * turn": a queue paused by an errored turn holds its items individually
   * paused, which blocks the host's auto-resume, so those messages wait for
   * the user to resume rather than following the replacement turn.
   */
  readonly queuedCount: number;
}

/**
 * Shown when the owner submits an edit to a previous message that has file
 * edits below it. Revert restores those files to before the edited message
 * (and clears later messages); Don't revert keeps the files as-is. Enter
 * confirms Revert, Shift+Enter confirms Don't revert, Esc cancels - matching
 * the keyboard hints in the footer. A pending read belongs only to this question.
 */
export function RevertOnEditDialog(props: RevertOnEditDialogProps): ReactNode {
  const {
    artifactCount,
    onDontRevert,
    onOpenChange,
    onRevert,
    open,
    queuedCount,
    revertArtifacts,
  } = props;
  const review = useUndoReview(
    open,
    props.targetMessageId ? props.previewUndo : undefined,
    {
      checkpointId: null,
      fromMessageId: props.targetMessageId ?? null,
      filePaths: null,
      revertArtifacts,
    },
    () => onRevert(revertArtifacts),
  );
  // A closed question plays out its exit animation still mounted, focus and
  // keys included: nothing in it may confirm or keep anything once it closed.
  const whileOpen = (act: () => void): void => {
    if (open) act();
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        layout="banded"
        className="flex w-full min-w-0 flex-col overflow-hidden"
        style={{ maxWidth: "min(92vw, 34rem)" }}
        showCloseButton={false}
        data-testid="revert-on-edit-dialog"
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          whileOpen(() => {
            if (event.shiftKey) {
              onDontRevert();
              return;
            }
            review.confirm();
          });
        }}
      >
        <DialogHeader className="space-y-1">
          <DialogTitle>Submit from a previous message?</DialogTitle>
        </DialogHeader>
        <div className="-m-1 min-h-0 space-y-3 overflow-y-auto px-6 py-5">
          <DialogDescription>
            Submitting from a previous message will revert file changes to
            before this message and clear the messages after this one.
            {queuedCount > 0
              ? ` ${queuedCount} queued ${queuedCount === 1 ? "message stays" : "messages stay"} queued and will send after the edited message when the queue next runs.`
              : null}
          </DialogDescription>
          <UndoWarning
            changes={review.changes}

            markRows={false}
          />

          {artifactCount === null || artifactCount > 0 ? (
            <RevertArtifactsCheckbox
              count={artifactCount}
              checked={revertArtifacts}
              onCheckedChange={props.onRevertArtifactsChange}
              disabled={false}
            />
          ) : null}
        </div>

        <DialogFooter className="mt-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            Cancel <span className="text-muted-foreground/70">(esc)</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              whileOpen(onDontRevert);
            }}
            data-testid="revert-on-edit-keep"
          >
            Don't revert
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              whileOpen(() => {
                review.confirm();
              });
            }}
            className="relative"
            disabled={review.busy}
            data-testid="revert-on-edit-confirm"
          >
            {review.busy ? (
              <AgentSpinningDots
                className="absolute left-px size-2"
                testId="revert-confirm-spinner"
                variant="ring"
              />
            ) : null}
            Revert
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
