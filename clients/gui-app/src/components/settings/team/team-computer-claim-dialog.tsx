import { useEffect, useRef, type ReactNode } from "react";
import { toast } from "sonner";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { claimFailureText } from "@/hooks/auth/use-team-computers";
import { ClaimRunningWork } from "./claim-running-work";

export function TeamComputerClaimDialog(props: {
  readonly environmentId: string;
  readonly computer: {
    readonly hostId: string;
    readonly hostName: string | null;
  } | null;
  /** `useTeamComputerClaim`'s. */
  readonly claim: {
    readonly isPending: boolean;
    readonly error: Error | null;
    readonly mutateAsync: (hostId: string) => Promise<void>;
  };
  readonly onClose: () => void;
}): ReactNode {
  const { claim, computer } = props;
  const pending = claim.isPending;
  const failure = claimFailureText(claim.error);
  // Whether this dialog is still there to show its claim's failure.
  const watched = useRef(false);
  useEffect(
    () => () => {
      watched.current = false;
    },
    [],
  );
  const close = (): void => {
    watched.current = false;
    props.onClose();
  };
  const claimComputer = (hostId: string): void => {
    watched.current = true;
    // The answer outlives the dialog: a failure it is no longer there to
    // show is the toast's, in the same words.
    void claim.mutateAsync(hostId).then(close, (error: unknown) => {
      const text = error instanceof Error ? claimFailureText(error) : null;
      if (!watched.current && text !== null) toast.error(text);
    });
  };
  return (
    <Dialog
      open={computer !== null}
      onOpenChange={(open) => {
        // Closing never cancels a claim under way.
        if (!open) close();
      }}
    >
      <DialogContent className="w-full sm:max-w-prose">
        <DialogHeader>
          <DialogTitle>
            Claim {computer?.hostName ?? "the computer"}?
          </DialogTitle>
          <DialogDescription>
            This computer will become yours. The team will lose access to it.
          </DialogDescription>
        </DialogHeader>
        <ClaimRunningWork
          hostId={computer?.hostId ?? null}
          environmentId={computer === null ? null : props.environmentId}
        />
        {failure !== null ? (
          <p role="alert" className="text-ui-sm text-destructive">
            {failure}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={close}
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={pending}
            onClick={() => {
              if (computer !== null) claimComputer(computer.hostId);
            }}
          >
            {pending ? (
              <AgentSpinningDots
                className={undefined}
                testId="team-computer-claim-progress"
                variant={undefined}
              />
            ) : null}
            Claim this computer
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
