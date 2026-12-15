import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostUnavailability,
  isConfirmedTransportRefusal,
  type HostUnavailability,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { notificationPayloadRequiresOriginHost } from "@/hooks/notifications/use-notification-activation";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";

type GrantRequestSecretsDetail = Extract<
  NonNullable<MergedNotificationRow["secrets"]>,
  { kind: "grant-request" }
>;

export function secretGrantRequestDetailOf(
  row: MergedNotificationRow,
): GrantRequestSecretsDetail | null {
  const secrets = row.secrets ?? null;
  if (secrets === null) {
    return null;
  }
  return secrets;
}

export function secretGrantRowRequiresOriginHost(
  row: MergedNotificationRow,
): boolean {
  if (row.payload === null) return false;
  if (notificationPayloadRequiresOriginHost(row.payload)) return true;
  return (
    row.hostKind === "secret.grant.requested" &&
    row.originHostId !== null &&
    secretGrantRequestDetailOf(row) !== null
  );
}

/** Same refusal predicate as the notification row activation path. */
export function secretGrantOriginRefusal(input: {
  readonly row: MergedNotificationRow;
  readonly originEntry: HostDirectoryEntry | null;
  readonly hasReadySession: boolean;
}): HostUnavailability | null {
  const requiresOriginHost = secretGrantRowRequiresOriginHost(input.row);
  if (!requiresOriginHost) return null;
  if (input.row.originHostId === null) return "offline";
  if (input.originEntry === null) return "offline";
  if (!isConfirmedTransportRefusal(input.originEntry, input.hasReadySession)) {
    return null;
  }
  return hostUnavailability(input.originEntry);
}
