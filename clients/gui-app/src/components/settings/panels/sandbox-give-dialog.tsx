import { useEffect, useRef, type ReactNode } from "react";
import { toast } from "sonner";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { TEAM_TRANSFER_SANDBOX_DISCLOSURE } from "@traycer/protocol/host/environment/team-transfer-disclosure";
import { ClaimRunningWork } from "@/components/settings/team/claim-running-work";
import {
  giveNotFinishedLine,
  TEAM_CAN_CLAIM,
} from "@/components/settings/panels/team-give-copy";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  HOST_OWNERSHIP_NOT_CONFIRMED,
  useHostOwnership,
} from "@/hooks/auth/use-host-ownership";
import { SANDBOX_CONTROL_UNREACHED } from "@/hooks/sandboxes/sandbox-failure-copy";
import { useSandboxOwnerChange } from "@/hooks/sandboxes/use-sandbox-owner-change-mutation";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";

/**
 * Give a person's sandbox to a team: the computer's Give dialog, with the
 * sandbox's disclosure and no restart line, because the server stops the
 * sandbox instead of restarting Traycer on it. The change goes through the
 * server, which stops the sandbox and moves who pays for it; the host takes
 * no part. Closing never cancels a change under way.
 */
export function SandboxGiveDialog(props: {
  readonly hostId: string;
  readonly sandboxId: string;
  readonly hostName: string;
  readonly currentEnvironmentId: string | null;
  readonly team: EnvironmentDescriptorV11;
  readonly onClose: () => void;
  readonly onGiven: (team: EnvironmentDescriptorV11) => void;
}): ReactNode {
  const { team, onGiven } = props;
  const ownership = useHostOwnership(props.hostId, true);
  const give = useSandboxOwnerChange(props.sandboxId);
  const slot = useWriteSlot<"give">();
  const generation = ownership.data?.sharingGeneration ?? null;
  // A read that names no generation cannot carry the person's Give.
  let ownershipLine: string | null = null;
  if (ownership.isError) ownershipLine = ownership.error.message;
  else if (ownership.isSuccess && generation === null)
    ownershipLine = HOST_OWNERSHIP_NOT_CONFIRMED;
  const giving = slot.holder !== null;
  // Whether this dialog is still there to show the Give's failure.
  const watched = useRef(true);
  useEffect(() => {
    watched.current = true;
    return () => {
      watched.current = false;
    };
  }, []);
  const confirm = (): void => {
    if (generation === null) return;
    const release = slot.take("give");
    if (release === null) return;
    void give
      .mutateAsync({
        direction: "give",
        observedSharingGeneration: generation,
        targetEnvironmentId: team.environmentId,
        teamLabel: team.label,
        unavailableLine: giveNotFinishedLine(team.label),
        unreadableLine: SANDBOX_CONTROL_UNREACHED,
      })
      .then(() => {
        onGiven(team);
      })
      .catch((error: unknown) => {
        // The answer outlives the dialog: a failure it is no longer there to
        // show is the toast's, in the same words, as a computer's Give does. A
        // press whose sign-in ended says nothing.
        if (
          !watched.current &&
          error instanceof Error &&
          !(error instanceof SettingsSaveSignInEndedError)
        )
          toast.error(error.message);
      })
      .finally(release);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent className="w-full sm:max-w-prose">
        <DialogHeader>
          <DialogTitle>
            Use {props.hostName} for {team.label}?
          </DialogTitle>
          <DialogDescription>
            The team will own this computer. {TEAM_CAN_CLAIM}
          </DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-2 pl-5 text-ui-sm">
          {TEAM_TRANSFER_SANDBOX_DISCLOSURE.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <ClaimRunningWork
          hostId={props.hostId}
          environmentId={props.currentEnvironmentId}
        />
        {ownershipLine === null ? null : (
          <p role="alert" className="text-ui-sm text-destructive">
            {ownershipLine}
          </p>
        )}
        {/* A press whose sign-in ended says nothing, as the computer's Give. */}
        {give.error === null ||
        giving ||
        give.error instanceof SettingsSaveSignInEndedError ? null : (
          <p role="alert" className="text-ui-sm text-destructive">
            {give.error.message}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={giving}
            onClick={props.onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={giving || generation === null}
            onClick={confirm}
          >
            {giving ? (
              <AgentSpinningDots
                className={undefined}
                testId="sandbox-give-progress"
                variant={undefined}
              />
            ) : null}
            Confirm at this computer
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
