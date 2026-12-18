import { TeamComputerUnattendedSetup } from "./team-computer-unattended-setup";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { TeamComputer } from "@traycer-clients/shared/host-client/team-computers";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  mayChangeConfiguration,
  useCanEditConfiguration,
  useConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import {
  usePickedTeamHandle,
  usePickedTeamLabel,
} from "@/components/settings/environment/team-pick-label";
import {
  CLAIM_NOT_DONE,
  claimFailureText,
  useTeamComputers,
} from "@/hooks/auth/use-team-computers";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxOwnerChange } from "@/hooks/sandboxes/use-sandbox-owner-change-mutation";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { noteHostMembershipChanged } from "@/lib/host/local-admission-invalidation";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { noteOwnClaim } from "@/stores/hosts/claimed-computer-notice-store";
import { AddComputerDialog } from "./add-computer-dialog";
import { ClaimRunningWork } from "./claim-running-work";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";

export function TeamComputersSection(props: {
  readonly environmentId: string;
}): ReactNode {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  return (
    <TeamComputers
      key={JSON.stringify([userId, props.environmentId])}
      environmentId={props.environmentId}
    />
  );
}

function TeamComputers(props: { readonly environmentId: string }): ReactNode {
  const { read, claim } = useTeamComputers(props.environmentId);
  const canEdit = useCanEditConfiguration();
  const source = useConfigurationSource();
  const mayClaim =
    source.kind === "pool" &&
    source.environmentId === props.environmentId &&
    mayChangeConfiguration(source.effectiveRole);
  const teamName = usePickedTeamLabel(props.environmentId) ?? "this team";
  const teamHandle = usePickedTeamHandle(props.environmentId);
  const [claiming, setClaiming] = useState<TeamComputer | null>(null);
  // A sandbox's row, captured at the press: its offer leaves the list while
  // the server moves it, and the dialog must stay with its change.
  const [claimingSandbox, setClaimingSandbox] = useState<string | null>(null);
  // Whether the claim's dialog is still there to show its failure.
  const claimWatched = useRef(false);
  useEffect(
    () => () => {
      claimWatched.current = false;
    },
    [],
  );
  const closeClaim = (): void => {
    claimWatched.current = false;
    setClaiming(null);
    setClaimingSandbox(null);
  };
  const takeBack = useTakeBackHosts(mayClaim);
  const computers = (read.data ?? []).filter(
    (host) =>
      host.hostKind === "personal" || (mayClaim && takeBack.has(host.hostId)),
  );
  // A Take back runs on after its dialog closes: the rows wait for it, as
  // they wait for a computer's claim.
  const takingBack =
    useIsMutatingOf({ mutationKey: sandboxMutationKeys.ownerChangeAll() }) > 0;
  const busy = claim.isPending || takingBack;
  let contents: ReactNode;
  if (read.isPending) {
    contents = (
      <p role="status" className="text-ui-sm text-muted-foreground">
        Reading computers…
      </p>
    );
  } else if (read.isError) {
    contents = (
      <p role="alert" className="text-ui-sm">
        {read.error.message}
      </p>
    );
  } else {
    contents =
      computers.length === 0 ? (
        <p className="text-ui-sm text-muted-foreground">
          This team has no computers.
        </p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-3">
          {computers.map((host) => (
            <TeamComputerRow
              key={host.hostId}
              host={host}
              busy={busy}
              onClaim={
                mayClaim
                  ? () => {
                      claim.reset();
                      setClaiming(host);
                      setClaimingSandbox(takeBack.get(host.hostId) ?? null);
                    }
                  : null
              }
            />
          ))}
        </ul>
      );
  }
  return (
    <section
      aria-label="Computers"
      className="flex min-w-0 flex-col gap-4 border-t border-border pt-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-ui-base font-medium">Computers</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={read.isFetching}
            onClick={() => {
              void read.refetch();
            }}
          >
            {read.isFetching ? (
              <AgentSpinningDots
                className={undefined}
                testId="team-computers-refresh-progress"
                variant={undefined}
              />
            ) : null}
            Refresh
          </Button>
          {canEdit && teamHandle !== null ? (
            <AddComputerDialog
              teamName={teamName}
              teamSelector={teamHandle}
              unattended={
                <TeamComputerUnattendedSetup
                  environmentId={props.environmentId}
                />
              }
              testId="team-computers-add"
            />
          ) : null}
        </div>
      </div>
      {contents}
      {claiming === null || claimingSandbox === null ? null : (
        <SandboxTakeBackDialog
          key={claimingSandbox}
          computer={claiming}
          sandboxId={claimingSandbox}
          onClose={closeClaim}
        />
      )}
      <TeamComputerClaimDialog
        computer={claimingSandbox === null ? claiming : null}
        pending={claim.isPending}
        failure={claimFailureText(claim.error)}
        onClose={closeClaim}
        onClaim={(hostId) => {
          claimWatched.current = true;
          // The answer outlives the dialog: a failure it is no longer there
          // to show is the toast's, in the same words.
          void claim.mutateAsync(hostId).then(closeClaim, (error: unknown) => {
            const failure =
              error instanceof Error ? claimFailureText(error) : null;
            if (!claimWatched.current && failure !== null) toast.error(failure);
          });
        }}
      />
    </section>
  );
}

/**
 * The team sandboxes whose Take back the server offers now, by host, read
 * only for someone who may claim: a team sandbox is listed only then,
 * because the server stops it and moves who pays for it.
 */
function useTakeBackHosts(mayClaim: boolean): ReadonlyMap<string, string> {
  const sandboxes = useSandboxList(mayClaim);
  return new Map(
    (sandboxes.data?.sandboxes ?? [])
      .filter((sandbox) => sandbox.ownerChange?.offer === "take-back")
      .map((sandbox) => [sandbox.hostId, sandbox.id]),
  );
}

/**
 * A team sandbox's Take back: the computer's claim dialog, sent to the server,
 * which stops the sandbox and makes it the claimant's, Local, paid by them.
 */
function SandboxTakeBackDialog(props: {
  readonly computer: TeamComputer;
  readonly sandboxId: string;
  readonly onClose: () => void;
}): ReactNode {
  const { computer, sandboxId, onClose } = props;
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const takeBack = useSandboxOwnerChange(sandboxId);
  const slot = useWriteSlot<"claim">();
  const pending = slot.holder !== null;
  // Whether this dialog is still there to show the claim's failure.
  const watched = useRef(true);
  useEffect(() => {
    watched.current = true;
    return () => {
      watched.current = false;
    };
  }, []);
  return (
    <TeamComputerClaimDialog
      computer={computer}
      pending={pending}
      failure={pending ? null : claimFailureText(takeBack.error)}
      onClose={onClose}
      onClaim={() => {
        const release = slot.take("claim");
        if (release === null) return;
        void takeBack
          .mutateAsync({
            direction: "take-back",
            observedSharingGeneration: computer.sharingGeneration,
            unavailableLine: CLAIM_NOT_DONE,
            // The computer's claim says this of an answer it cannot read.
            unreadableLine: CLAIM_NOT_DONE,
          })
          .then(() => {
            noteHostMembershipChanged(computer.hostId);
            if (userId !== null)
              noteOwnClaim(userId, {
                environmentId: computer.environmentId,
                hostId: computer.hostId,
              });
            // Only its own dialog: one opened since is another claim's.
            if (watched.current) onClose();
          })
          .catch((error: unknown) => {
            // The answer outlives the dialog: a failure it is no longer there
            // to show is the toast's, in the same words.
            const failure =
              error instanceof Error ? claimFailureText(error) : null;
            if (!watched.current && failure !== null) toast.error(failure);
          })
          .finally(release);
      }}
    />
  );
}

function TeamComputerClaimDialog(props: {
  readonly computer: TeamComputer | null;
  readonly pending: boolean;
  readonly failure: string | null;
  readonly onClose: () => void;
  readonly onClaim: (hostId: string) => void;
}): ReactNode {
  return (
    <Dialog
      open={props.computer !== null}
      onOpenChange={(open) => {
        // Closing never cancels a claim under way.
        if (!open) props.onClose();
      }}
    >
      <DialogContent className="w-full sm:max-w-prose">
        <DialogHeader>
          <DialogTitle>
            Claim {props.computer?.hostName ?? "the computer"}?
          </DialogTitle>
          <DialogDescription>
            This computer will become yours. The team will lose access to it.
          </DialogDescription>
        </DialogHeader>
        <ClaimRunningWork
          hostId={props.computer?.hostId ?? null}
          environmentId={props.computer?.environmentId ?? null}
        />
        {props.failure !== null ? (
          <p role="alert" className="text-ui-sm text-destructive">
            {props.failure}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={props.pending}
            onClick={props.onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={props.pending}
            onClick={() => {
              if (props.computer !== null) props.onClaim(props.computer.hostId);
            }}
          >
            {props.pending ? (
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

function TeamComputerRow(props: {
  readonly host: TeamComputer;
  readonly busy: boolean;
  readonly onClaim: (() => void) | null;
}): ReactNode {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2">
      <span className="min-w-0 break-words text-ui-sm">
        {props.host.hostName ?? "Unnamed computer"}
        {props.host.purgePending ? " · Unavailable" : null}
      </span>
      {props.onClaim !== null ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={props.busy || props.host.purgePending}
          onClick={props.onClaim}
        >
          Claim this computer
        </Button>
      ) : null}
    </li>
  );
}
