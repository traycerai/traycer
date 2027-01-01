import type {
  WorktreeInside,
  WorktreeInsideRefusal,
} from "@traycer/protocol/host/worktree-delete-batch-stream";
import { worktreeDeleteBegunMessage } from "@traycer-clients/shared/worktree/worktree-delete-decline-copy";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";

function lossesOf(inside: WorktreeInside): readonly string[] {
  if (!inside.knownToGit)
    return ["Git no longer knows this worktree. All its files will be lost."];
  const losses: string[] = [];
  if (inside.uncommittedFiles === null)
    losses.push(
      "Its uncommitted files couldn't be counted. They will be lost.",
    );
  else if (inside.uncommittedFiles > 0)
    losses.push(
      `${inside.uncommittedFiles} uncommitted ${inside.uncommittedFiles === 1 ? "file" : "files"} will be lost.`,
    );
  if (!inside.commitsStay)
    losses.push("Commits that exist only here will be lost.");
  if (inside.locked) losses.push("It is locked.");
  return losses;
}

/** Asks before a worktree is deleted together with the ones inside it. */
export function WorktreeInsideDeleteDialog(props: {
  readonly worktreeLabel: string;
  readonly refusal: WorktreeInsideRefusal;
  readonly onAlwaysAllow: () => void;
  readonly onConfirm: () => void;
  readonly onDismiss: () => void;
}) {
  const { worktrees } = props.refusal;
  const one = worktrees.length === 1;
  const action = one ? "Delete both" : `Delete all ${worktrees.length + 1}`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onDismiss();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        className="flex w-[min(92vw,34rem)] flex-col overflow-hidden sm:max-w-xl"
        data-testid="worktree-inside-delete-dialog"
      >
        <div className="flex min-w-0 shrink-0 items-start gap-3 p-5">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
            <AlertTriangle className="size-4" aria-hidden />
          </div>
          <div className="min-w-0 flex-1 space-y-1.5">
            <DialogTitle className="wrap-anywhere">
              Delete worktree {props.worktreeLabel} and{" "}
              {one ? "the one" : `the ${worktrees.length}`} inside it?
            </DialogTitle>
            <DialogDescription className="wrap-anywhere">
              {one
                ? "Another worktree is inside this one, so it is deleted too."
                : "Other worktrees are inside this one, so they are deleted too."}
              {worktreeDeleteBegunMessage(props.refusal)}
            </DialogDescription>
          </div>
        </div>
        <div className="min-h-0 min-w-0 overflow-y-auto px-5 pb-4">
          <ul className="flex min-w-0 flex-col divide-y divide-border/60 rounded-lg border border-border/60">
            {worktrees.map((inside) => {
              const losses = lossesOf(inside);
              return (
                <li
                  key={inside.path}
                  className="flex min-w-0 flex-col gap-1 px-3 py-2 text-ui-sm"
                >
                  <span className="font-mono text-ui-xs wrap-anywhere">
                    {inside.path}
                  </span>
                  {losses.length === 0 ? (
                    <span className="text-muted-foreground">
                      No uncommitted files. Its branch stays.
                    </span>
                  ) : (
                    losses.map((loss) => <span key={loss}>{loss}</span>)
                  )}
                </li>
              );
            })}
          </ul>
          <p className="pt-3 text-ui-sm text-muted-foreground">
            With always allow, Traycer deletes worktrees inside without asking,
            even when work in them would be lost. You can turn it off in
            Settings, General.
          </p>
        </div>
        <div className="flex min-w-0 shrink-0 flex-wrap justify-end gap-2 border-t border-border/60 bg-foreground/3 px-5 py-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={props.onDismiss}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={props.onAlwaysAllow}
          >
            {action} and always allow
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={props.onConfirm}
          >
            {action}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
