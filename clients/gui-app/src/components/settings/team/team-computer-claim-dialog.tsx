import { useId, useState, useEffect, useRef, type ReactNode } from "react";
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
import {
  useClaimOffer,
  type ClaimChoice,
  claimFailureText,
} from "@/hooks/auth/use-team-computers";
import { useClaimRunningChats } from "./claim-running-chats";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { followMovedComputer } from "@/components/settings/move/one-plan/follow-moved-computer";
import { ClaimRunningLine } from "./claim-running-work";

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
    readonly mutateAsync: (choice: ClaimChoice) => Promise<void>;
  };
  readonly follow: boolean;
  readonly onClose: () => void;
}): ReactNode {
  const { claim, computer } = props;
  const personalId = useId();
  const localId = useId();
  const [local, setLocal] = useState(false);
  const offer = useClaimOffer(computer?.hostId ?? null, props.environmentId);
  const personalAt = offer.data ?? null;
  const running = useClaimRunningChats(
    computer?.hostId ?? null,
    computer === null ? null : props.environmentId,
  );
  const pending = claim.isPending;
  const claimBusy = pending || offer.isLoading;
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
    setLocal(false);
    props.onClose();
  };
  const claimComputer = (hostId: string): void => {
    watched.current = true;
    // The answer outlives the dialog: a failure it is no longer there to
    // show is the toast's, in the same words.
    const picks = useSettingsEnvironmentPickStore.getState();
    void claim
      .mutateAsync(
        local || personalAt === null ? hostId : { hostId, personalAt },
      )
      .then(
        () => {
          if (
            watched.current &&
            props.follow &&
            personalAt !== null &&
            picks.acts === useSettingsEnvironmentPickStore.getState().acts
          ) {
            // Both choices appear in Personal's Hosts list. A Local status at
            // the return generation can precede the automatic Personal bind.
            followMovedComputer({
              hostId,
              hostName: computer?.hostName ?? "Computer",
              destination: { kind: "personal" },
              targetEnvironmentId: null,
              act: picks.startMove(hostId),
              commitGeneration: personalAt + 1,
              joiningClaim: !local && running.kind === "counted",
            });
            toast.success(
              "This computer is now yours. The team can no longer run work on it.",
            );
          }
          close();
        },
        (error: unknown) => {
          const text = error instanceof Error ? claimFailureText(error) : null;
          if (!watched.current && text !== null) toast.error(text);
        },
      );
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
        {personalAt === null ? null : (
          <fieldset className="min-w-0 space-y-2">
            <legend className="font-medium">Where should it go?</legend>
            <RadioGroup
              aria-label="Where should it go?"
              value={local ? "local" : "personal"}
              onValueChange={(value) => setLocal(value === "local")}
              disabled={pending}
            >
              <label
                htmlFor={personalId}
                className="flex cursor-pointer items-start gap-3 rounded-md border p-3 has-[[data-state=checked]]:border-primary"
              >
                <RadioGroupItem
                  className="mt-0.5"
                  id={personalId}
                  value="personal"
                  aria-label="Personal"
                />
                <span>
                  <span className="block font-medium">Personal</span>
                  <span className="text-ui-sm text-muted-foreground">
                    {running.kind === "not-known"
                      ? "It joins when it's back online, and gets your accounts, connectors and variables."
                      : "It gets your accounts, connectors and variables."}
                  </span>
                </span>
              </label>
              <label
                htmlFor={localId}
                className="flex cursor-pointer items-start gap-3 rounded-md border p-3 has-[[data-state=checked]]:border-primary"
              >
                <RadioGroupItem
                  className="mt-0.5"
                  id={localId}
                  value="local"
                  aria-label="Local"
                />
                <span>
                  <span className="block font-medium">Local</span>
                  <span className="text-ui-sm text-muted-foreground">
                    It uses only its own settings. You can move it to Personal
                    later.
                  </span>
                </span>
              </label>
            </RadioGroup>
          </fieldset>
        )}
        <ClaimRunningLine running={running} />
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
            disabled={claimBusy}
            onClick={() => {
              if (computer !== null) claimComputer(computer.hostId);
            }}
          >
            {claimBusy ? (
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
