/**
 * The review of Personal's commands on hold, for a computer no earlier
 * version shared without asking: the held rows and their Approve and Discard,
 * as a team's review shows its own. It records nothing of the retrospective
 * sheet's: no shown, no acknowledged.
 */
import type { ReactNode } from "react";
import type { ConfigurationWriteIssue } from "@/components/settings/environment/configuration-write-issue";
import { ConfigurationWriteFeedback } from "@/components/settings/environment/configuration-write-feedback";
import {
  HELD_COMMAND_CHOICES,
  RETROSPECTIVE_GOT_IT,
  RETROSPECTIVE_HELD_COMMANDS,
  type HeldApplyChoice,
} from "@/components/settings/move/retrospective-copy";
import {
  HeldList,
  type HeldRow,
} from "@/components/settings/move/retrospective-sheet";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function HeldReviewSheet(props: {
  readonly open: boolean;
  readonly held: readonly HeldRow[];
  readonly heldPendingId: string | null;
  /** Held rows whose Approve is unavailable: the live value moved under it. */
  readonly heldApproveRefused: ReadonlySet<string>;
  readonly heldIssue: ConfigurationWriteIssue;
  /** Where the review's read is while it is read or once it fails. */
  readonly inventoryRead: ReactNode;
  readonly onOpenChange: (open: boolean) => void;
  readonly onHeldApply: (heldId: string, choice: HeldApplyChoice) => void;
}): ReactNode {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        layout="banded"
        className="flex max-h-[min(85dvh,44rem)] w-[min(92vw,40rem)] flex-col overflow-hidden sm:max-w-none"
        data-testid="held-review-sheet"
      >
        <DialogHeader>
          <DialogTitle>Review</DialogTitle>
          <DialogDescription>Personal</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-5">
          <h3 className="text-ui-sm font-medium">
            {RETROSPECTIVE_HELD_COMMANDS}
          </h3>
          {props.inventoryRead}
          <HeldList
            rows={props.held}
            actions={HELD_COMMAND_CHOICES}
            pendingId={props.heldPendingId}
            approveRefused={props.heldApproveRefused}
            onHeldApply={props.onHeldApply}
            renderDetails={null}
          />
          <ConfigurationWriteFeedback issue={props.heldIssue} />
        </div>
        <DialogFooter>
          <Button
            type="button"
            size="sm"
            onClick={() => props.onOpenChange(false)}
          >
            {RETROSPECTIVE_GOT_IT}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
