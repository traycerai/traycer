import type { HostLeaseStatus } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { HostStatusCrossHostMessaging } from "@traycer/protocol/host/status/contracts";

/** A host's connection as the side strip names it. */
export type HostHealth = "ready" | "degraded" | "pending" | "down" | "unknown";

/** The word the side strip says a host's connection in. */
export const HOST_HEALTH_WORD: Readonly<Record<HostHealth, string>> = {
  ready: "Connected",
  degraded: "Connected",
  pending: "Connecting",
  down: "Unavailable",
  unknown: "No host",
};

export function hostHealthOf(
  status: HostLeaseStatus | null,
  messaging: HostStatusCrossHostMessaging | null,
): HostHealth {
  switch (status) {
    case "ready":
      return messaging?.state === "paused" ? "degraded" : "ready";
    case "connecting":
    case "degraded":
    case "restarting-expected":
      return "pending";
    case "dead":
      return "down";
    case null:
      return "unknown";
  }
}
