// A 1.0 answer lacks planes. Omit the cohort and date. The picker may
// show a disabled update row for a host that has yet to move.
import type {
  EnvironmentStatusResponse,
  EnvironmentStatusResponseV11,
} from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentPlanes } from "@/components/settings/move/cohort-rows";

export function isStatusV11(
  status: EnvironmentStatusResponse,
): status is EnvironmentStatusResponseV11 {
  return "planes" in status;
}

export function planesFromStatus(
  status: EnvironmentStatusResponse,
): EnvironmentPlanes | null {
  if (!isStatusV11(status)) return null;
  return status.planes;
}

export function returnedFromTeamAt(
  status: EnvironmentStatusResponse,
): number | null {
  if (!isStatusV11(status)) return null;
  return status.returnedFromTeam === null ? null : status.returnedFromTeam.at;
}

/**
 * When this computer last stopped sharing (`environment.status@1.1`
 * `stoppedAt`), or `null` while it shares, never did, or predates 1.1.
 */
export function stoppedSharingAt(
  status: EnvironmentStatusResponse,
): number | null {
  if (!isStatusV11(status)) return null;
  return status.stoppedAt;
}

export function planesHaveSharedUnrecorded(planes: EnvironmentPlanes): boolean {
  return (
    planes.records === "shared_unrecorded" ||
    planes.broker === "shared_unrecorded" ||
    planes.room === "shared_unrecorded"
  );
}

/** A computer that has moved or was already shared can stop sharing. */
export function planesOfferStopSharing(planes: EnvironmentPlanes): boolean {
  const values = [planes.records, planes.broker, planes.room];
  return values.some(
    (state) => state === "moved" || state === "shared_unrecorded",
  );
}
