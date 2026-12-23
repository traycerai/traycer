import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TeardownDisclosure } from "@/components/worktree/teardown-disclosure";
import { useTeardownAgentNames } from "@/lib/worktree/teardown-agent-names";

export type TeardownCommitChoice = "submit" | "save" | "remove";

/**
 * Gesture-time confirm for a worktree commit that would tear holders down.
 * `save` is `submit` for a queued message's edit: confirming saves the edit,
 * and the switch comes when the message is sent from the queue.
 */
export function TeardownCommitDialog(props: {
  readonly open: boolean;
  readonly choice: TeardownCommitChoice | null;
  readonly holders: readonly WorktreeBusyHolder[];
  readonly failures?: Readonly<Record<string, string>>;
  readonly immediateDisabled?: boolean;
  readonly immediatePending?: boolean;
  readonly refusalReason?: string;
  readonly onImmediate: () => void;
  readonly onDismiss: () => void;
}) {
  const pending = props.immediatePending === true;
  const agentNames = useTeardownAgentNames(props.holders);
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onDismiss();
      }}
    >
      <DialogContent
        layout="banded"
        className="flex w-full min-w-0 flex-col overflow-hidden"
        style={{ maxWidth: "min(92vw, 34rem)" }}
        showCloseButton={false}
        data-testid="teardown-commit-dialog"
      >
        <DialogHeader className="space-y-1">
          <DialogTitle>{dialogTitle(props.choice)}</DialogTitle>
          <DialogDescription>
            {dialogDescription(props.choice)}
          </DialogDescription>
          {props.refusalReason === undefined ||
          props.refusalReason.length === 0 ? null : (
            <p
              className="text-ui-sm text-destructive"
              data-testid="teardown-commit-refusal"
            >
              {props.refusalReason}
            </p>
          )}
        </DialogHeader>
        <div className="min-h-0 w-full min-w-0 overflow-y-auto px-6 py-2">
          <TeardownDisclosure
            holders={props.holders}
            failures={props.failures}
            agentNames={agentNames}
          />
        </div>
        <DialogFooter className="mt-2 w-full min-w-0 flex-wrap">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={props.onDismiss}
            data-testid="teardown-commit-cancel"
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={props.immediateDisabled === true || pending}
            onClick={props.onImmediate}
            data-testid="teardown-commit-immediate"
          >
            {immediateButtonLabel(props.choice)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function immediateButtonLabel(choice: TeardownCommitChoice | null): string {
  if (choice === "submit") return "Send and switch";
  if (choice === "save") return "Save";
  if (choice === "remove") return "Stop and remove now";
  return "Stop and switch now";
}

function dialogTitle(choice: TeardownCommitChoice | null): string {
  if (choice === "submit" || choice === "save") {
    return "Send in the new folder?";
  }
  if (choice === "remove") return "Remove this folder?";
  return "Switch folder?";
}

function dialogDescription(choice: TeardownCommitChoice | null): string {
  if (choice === "submit" || choice === "save") {
    return "Sending this message will switch folders and stop the processes below.";
  }
  if (choice === "remove") {
    return "These processes run in this folder and will stop if you remove it.";
  }
  return "These processes run in the current folder and will stop if you switch now.";
}
