import { useMemo } from "react";
import {
  overviewDatedCopy,
  SHARED_BY_EARLIER_VERSION_DETAILS_LABEL,
  SHARED_BY_EARLIER_VERSION_LINE,
} from "@/components/settings/move/overview-dated-lines";
import {
  planesFromStatus,
  planesHaveSharedUnrecorded,
  planesOfferStopSharing,
  returnedFromTeamAt,
  stoppedSharingAt,
} from "@/components/settings/move/status-planes";
import { statusPlanesSupported } from "@/components/settings/move/status-planes-supported";
import { stopCleanup } from "@/components/settings/move/stop-cleanup";
import {
  STOP_SHARING_TITLE,
  stopSharingDescription,
} from "@/components/settings/move/stop-sharing-copy";
import type { DetailsSubject } from "@/lib/settings-details-entry";
import { onSettingsDate } from "@/lib/settings/settings-date";
import { Group, Row, type Remote } from "../../controls";
import { useCell } from "../cell";
import { SettingsDetails } from "../details";
import { useKeptRemote } from "../move/parts";
import { useOpenRecord } from "../move/record";
import { useOpenStop } from "../move/stop";
import { liveOf, type Answer } from "./live";
import { useOpenHost } from "./open";
import { useHost } from "./state";

export const HOST_DETAILS_TITLE = "Settings";

/** A computer's own configuration as a Details subject; null until it says which. */
export function useHostSubject(
  hostId: string,
  remote: Remote | null,
): DetailsSubject | null {
  const binding = useCell(remote === null ? null : liveOf(remote).binding);
  const environmentId =
    binding.failed || binding.data === null
      ? null
      : binding.data.environment.environmentId;
  return useMemo(
    () =>
      environmentId === null
        ? null
        : { environmentId, kind: "host_settings", key: hostId },
    [environmentId, hostId],
  );
}

/** How one computer stands with its settings, and the way to stop Personal. */
export function HostSettingsDetails({
  hostId,
  name,
  onHost,
}: {
  hostId: string;
  name: string;
  /** Goes to this computer's own page, which is under this one. */
  onHost: () => void;
}) {
  const openHost = useOpenHost();
  const host = useHost(hostId, name);
  const remote = useKeptRemote(host.remote);
  const subject = useHostSubject(hostId, remote);
  const status = useCell(remote === null ? null : liveOf(remote).placement);
  return (
    <SettingsDetails
      subject={subject}
      title={HOST_DETAILS_TITLE}
      onRecover={(recovery) => {
        if (recovery.hostId === hostId) onHost();
        else openHost(recovery.hostId, "", null);
      }}
    >
      {remote !== null &&
        status.data !== null &&
        statusPlanesSupported(remote.unaryVersion("environment.status")) && (
          <PersonalGroups
            hostId={hostId}
            name={host.name}
            status={status.data}
          />
        )}
    </SettingsDetails>
  );
}

/** What this computer and Personal have done with each other, and the way out. */
function PersonalGroups({
  hostId,
  name,
  status,
}: {
  hostId: string;
  name: string;
  status: Answer<"environment.status">;
}) {
  const openStop = useOpenStop();
  const openRecord = useOpenRecord();
  const planes = planesFromStatus(status);
  const lines = overviewDatedCopy({
    returnedFromTeamAt: returnedFromTeamAt(status),
    sharedUnrecorded: planes !== null && planesHaveSharedUnrecorded(planes),
    stoppedAt: stoppedSharingAt(status),
  });
  const cleanup = stopCleanup(status);
  const acceptedAt = status.consent?.acceptedAt ?? null;
  const offersStop = planes !== null && planesOfferStopSharing(planes);
  return (
    <>
      {(acceptedAt !== null || lines.length > 0) && (
        <Group>
          {acceptedAt !== null && (
            <Row label={`Moved to Personal ${onSettingsDate(acceptedAt)}`} />
          )}
          {lines.map((line) =>
            line === SHARED_BY_EARLIER_VERSION_LINE ? (
              <Row
                key={line}
                label={line}
                value={SHARED_BY_EARLIER_VERSION_DETAILS_LABEL}
                onPress={() => openRecord(hostId, name)}
              />
            ) : (
              <Row key={line} label={line} />
            ),
          )}
          {cleanup !== null && cleanup.pendingLine !== null && (
            <Row label={cleanup.pendingLine} />
          )}
          {cleanup?.failedLines.map(({ id, text }) => (
            <Row key={id} label={text} destructive />
          ))}
        </Group>
      )}
      {offersStop && (
        <Group footer={stopSharingDescription(name)}>
          <Row
            label={STOP_SHARING_TITLE}
            symbol="rectangle.portrait.and.arrow.right"
            onPress={() => openStop(hostId, name)}
          />
        </Group>
      )}
    </>
  );
}
