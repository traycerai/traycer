import { isGithubConnector, githubConnectorLabel } from "./connector-labels";
import { useMoveGithubLogins } from "./use-move-github-logins";
import { useCallback, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  stillLocalFromPlanes,
  type EnvironmentPlanes,
} from "@/components/settings/move/cohort-rows";
import {
  appliedOnHostNames,
  roomSharedLine,
  sharedInUseFromItems,
} from "@/components/settings/move/review-inventory";
import type { ReviewEvidence } from "@/components/settings/move/retrospective-copy";
import {
  RetrospectiveSheet,
  type StillLocalRow,
} from "@/components/settings/move/retrospective-sheet";
import { StopSharingSession } from "@/components/settings/move/stop-sharing-session";
import {
  planesFromStatus,
  planesHaveSharedUnrecorded,
  planesOfferStopSharing,
} from "@/components/settings/move/status-planes";
import { readConfigurationHostList } from "@traycer-clients/shared/environment/configuration-hosts";
import { useEnvironmentCloudOwnRead } from "@/hooks/environment/use-environment-cloud";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useEnvironmentReviewRecordMutation } from "@/hooks/environment/use-environment-review-record-mutation";
import {
  useEnvironmentReviewRead,
  useEnvironmentStatusRead,
  type EnvironmentRead,
} from "@/hooks/environment/use-environment-reads";
import type { HostRpcRegistry } from "@/lib/host";
import { openMoveDialog } from "@/stores/settings/one-plan-move-store";

interface RetrospectiveSessionProps {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly hostName: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * Only an upload no person accepted is told: the computer says so in its
 * planes. Nothing is drawn for any other computer, nor before its planes are
 * read. The Stop the sheet offers outlives the sheet, since the Stop itself
 * turns the planes to `stopped`.
 */
export function RetrospectiveSession(
  props: RetrospectiveSessionProps,
): ReactNode {
  const [stopOpen, setStopOpen] = useState(false);
  const status = useEnvironmentStatusRead(
    props.client,
    props.hostId,
    props.open,
  );
  return (
    <>
      {status.data !== null &&
      sharedWithoutAsking(planesFromStatus(status.data)) ? (
        <UnaskedUploadSession
          {...props}
          onStopSharing={() => {
            props.onOpenChange(false);
            setStopOpen(true);
          }}
        />
      ) : null}
      <StopSharingSession
        client={props.client}
        hostId={props.hostId}
        hostName={props.hostName}
        open={stopOpen}
        onOpenChange={setStopOpen}
      />
    </>
  );
}

function UnaskedUploadSession(
  props: RetrospectiveSessionProps & { readonly onStopSharing: () => void },
): ReactNode {
  // The upload's date is the computer's own record of it, never the reader's.
  const review = useEnvironmentReviewRead(
    props.client,
    props.hostId,
    props.open,
  );
  const status = useEnvironmentStatusRead(
    props.client,
    props.hostId,
    props.open,
  );
  const record = useEnvironmentReviewRecordMutation(props.client);
  const recordMutate = record.mutate;

  const onShown = useCallback((): void => {
    recordMutate({ event: "shown" });
  }, [recordMutate]);

  const planes = status.data === null ? null : planesFromStatus(status.data);
  const personalId = usePersonalEnvironment(props.open).environmentId;
  const appliedOn = useAppliedOnHosts(personalId);
  const { stillLocal, offerStop } = planeFacts(planes);
  // A team's computer is the team's: its local planes are not the person's
  // settings, so the sheet offers no move (`localRowCohort` has the same rule).
  const teamOwned = status.data?.principal?.kind === "team";
  const statusItems = status.data?.items ?? [];
  const logins = useMoveGithubLogins(
    statusItems.some(isGithubConnector) ? personalId : null,
    null,
  );
  const sharedInUse = sharedInUseFromItems(statusItems).map((group) =>
    group.page === "mcp-servers"
      ? {
          ...group,
          names: group.names.map((name) => githubConnectorLabel(name, logins)),
        }
      : group,
  );
  const roomShared = roomSharedLine(planes, statusItems);
  const evidence = reviewEvidence(review);

  return (
    <RetrospectiveSheet
      open={props.open}
      inventoryReady={review.data !== null}
      hostName={props.hostName}
      evidence={evidence}
      sharedInUse={sharedInUse}
      roomShared={roomShared}
      appliedOn={appliedOn}
      stillLocal={stillLocal}
      inventoryRead={review.data === null ? <MutedAgentSpinner /> : null}
      onOpenChange={props.onOpenChange}
      onShown={onShown}
      onAcknowledged={() => {
        recordMutate({ event: "acknowledged" });
      }}
      // Each leads elsewhere, so the sheet closes first: what it says about
      // this computer is out of date once the move or the stop is done.
      onMoveToPersonal={
        teamOwned
          ? null
          : () => {
              props.onOpenChange(false);
              openMoveDialog({
                hostId: props.hostId,
                from: "local",
                to: { kind: "personal" },
              });
            }
      }
      onStopSharing={offerStop ? props.onStopSharing : null}
    />
  );
}

/**
 * What the planes say on the sheet: the settings still on this computer, and
 * whether it can still stop using Personal (a computer that stopped has
 * nothing left to stop). Nothing of either before the planes are read.
 */
function planeFacts(planes: EnvironmentPlanes | null): {
  readonly stillLocal: readonly StillLocalRow[];
  readonly offerStop: boolean;
} {
  if (planes === null) return { stillLocal: [], offerStop: false };
  return {
    stillLocal: stillLocalFromPlanes(planes),
    offerStop: planesOfferStopSharing(planes),
  };
}

/** Whether an earlier version shared the computer with no one asked. */
function sharedWithoutAsking(planes: EnvironmentPlanes | null): boolean {
  return planes !== null && planesHaveSharedUnrecorded(planes);
}

function reviewEvidence(
  review: EnvironmentRead<{ readonly evidence: ReviewEvidence }>,
): ReviewEvidence {
  return review.data === null
    ? { version: null, at: null }
    : review.data.evidence;
}

function useAppliedOnHosts(
  personalEnvironmentId: string | null,
): readonly string[] {
  const environmentId = personalEnvironmentId ?? "";
  const enabled = personalEnvironmentId !== null;
  const reports = useEnvironmentCloudOwnRead({
    method: "environment.host.list",
    params: { environmentId },
    cacheKeyIdentity: ["reports"],
    read: (cloud) => readConfigurationHostList(cloud, environmentId),
    enabled,
  });
  return enabled && reports.isSuccess
    ? appliedOnHostNames(reports.data.hosts)
    : [];
}
