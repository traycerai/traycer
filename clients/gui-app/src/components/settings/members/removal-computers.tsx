import { useIsFetching } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import type {
  ConfigurationRemovalComputer,
  ConfigurationRemovalComputers,
} from "@traycer-clients/shared/environment/configuration-members";
import {
  GIVER_UNKNOWN_LABEL,
  NONE,
  removeComputersStay,
} from "@/components/settings/members/copy";
import { TeamComputerClaimDialog } from "@/components/settings/team/team-computer-claim-dialog";
import { Button } from "@/components/ui/button";
import { useTeamComputerClaim } from "@/hooks/auth/use-team-computers";
import { environmentQueryKeys } from "@/lib/query-keys";

/**
 * The computers a removal leaves with the team: the ones this person gave,
 * and the ones no giver is known for. Each can be claimed out of it here.
 */
export function RemovalComputers(props: {
  readonly environmentId: string;
  readonly teamName: string;
  readonly computers: ConfigurationRemovalComputers;
}): ReactNode {
  const { given, giverUnknown } = props.computers;
  const claim = useTeamComputerClaim(props.environmentId, undefined);
  const [claiming, setClaiming] = useState<ConfigurationRemovalComputer | null>(
    null,
  );
  // A claimed computer stays listed until the preview is read again.
  const rereading = useIsFetching({
    queryKey: environmentQueryKeys.removalPreviews(props.environmentId),
  });
  const busy = claim.isPending || rereading > 0;
  const openClaim = (computer: ConfigurationRemovalComputer): void => {
    claim.reset();
    setClaiming(computer);
  };
  return (
    <div className="flex flex-col gap-2" data-testid="removal-computers">
      {given.length === 0 ? (
        <p>{NONE}</p>
      ) : (
        <ComputerList
          label={undefined}
          computers={given}
          busy={busy}
          onClaim={openClaim}
        />
      )}
      {giverUnknown.length === 0 ? null : (
        <>
          <p className="font-medium text-muted-foreground">
            {GIVER_UNKNOWN_LABEL}
          </p>
          <ComputerList
            label={GIVER_UNKNOWN_LABEL}
            computers={giverUnknown}
            busy={busy}
            onClaim={openClaim}
          />
        </>
      )}
      {given.length + giverUnknown.length === 0 ? null : (
        <p>{removeComputersStay(props.teamName)}</p>
      )}
      <TeamComputerClaimDialog
        follow={false}
        environmentId={props.environmentId}
        computer={
          claiming === null
            ? null
            : { hostId: claiming.hostId, hostName: claiming.name }
        }
        claim={claim}
        onClose={() => setClaiming(null)}
      />
    </div>
  );
}

function ComputerList(props: {
  readonly label: string | undefined;
  readonly computers: readonly ConfigurationRemovalComputer[];
  readonly busy: boolean;
  readonly onClaim: (computer: ConfigurationRemovalComputer) => void;
}): ReactNode {
  return (
    <ul aria-label={props.label} className="flex min-w-0 flex-col gap-2">
      {props.computers.map((computer) => (
        <li
          key={computer.hostId}
          className="flex flex-wrap items-center justify-between gap-2"
        >
          <span className="min-w-0 break-words">
            {computer.name ?? "Unnamed computer"}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={props.busy}
            onClick={() => props.onClaim(computer)}
          >
            Claim this computer
          </Button>
        </li>
      ))}
    </ul>
  );
}
