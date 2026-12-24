import { useRef, type ReactNode } from "react";
import {
  CANCEL_LABEL,
  roleChangeBody,
  roleChangeConfirmLabel,
  roleChangeTitle,
} from "@/components/settings/members/copy";
import type { TeamRole } from "@/components/settings/members/types";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * The confirm on a role change that asks first (`roleChangeAsksFirst`): the
 * question and what the change gives or takes. It reads nothing, so it opens
 * at once, with the focus on Cancel: Enter right after the pick changes
 * nothing.
 */
export function RoleChangeDialog(props: {
  readonly open: boolean;
  readonly memberName: string;
  readonly teamName: string;
  readonly currentRole: TeamRole;
  readonly nextRole: TeamRole;
  /**
   * This change is on its way. It cannot be called back, so the dialog stays
   * until it is answered rather than close as if it had been.
   */
  readonly sending: boolean;
  /** Some role write is on its way, this one or another. */
  readonly busy: boolean;
  readonly blockedReason: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.sending ? undefined : props.onOpenChange}
    >
      <DialogContent
        className="sm:max-w-xl"
        data-testid="members-role-change"
        onOpenAutoFocus={(event) => {
          // Drawn again while its change is on its way, Cancel is locked.
          if (props.sending) return;
          event.preventDefault();
          cancelRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {roleChangeTitle(props.memberName, props.teamName, props.nextRole)}
          </DialogTitle>
          {/* What the change does is the consequence the question asks to
              confirm, so it is the description: Radix announces
              `Dialog.Description` and nothing else beside the title. */}
          <DialogDescription asChild>
            <div className="flex max-w-[72ch] flex-col gap-2">
              <span data-testid="members-role-change-effect">
                {roleChangeBody(
                  props.memberName,
                  props.teamName,
                  props.currentRole,
                  props.nextRole,
                )}
              </span>
            </div>
          </DialogDescription>
        </DialogHeader>
        {props.blockedReason === null ? null : (
          <p
            className="max-w-[72ch] text-ui-sm text-destructive"
            role="status"
            data-testid="members-role-change-refusal"
          >
            {props.blockedReason}
          </p>
        )}
        <DialogFooter>
          <Button
            ref={cancelRef}
            type="button"
            variant="outline"
            disabled={props.sending}
            onClick={() => props.onOpenChange(false)}
          >
            {CANCEL_LABEL}
          </Button>
          <Button
            type="button"
            onClick={props.onConfirm}
            disabled={
              props.sending || props.busy || props.blockedReason !== null
            }
            data-testid="members-role-change-confirm"
          >
            {props.sending || props.busy ? (
              <AgentSpinningDots
                className={undefined}
                testId="members-role-change-confirm-busy"
                variant={undefined}
                tone="inherit"
              />
            ) : null}
            {roleChangeConfirmLabel(props.nextRole)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
