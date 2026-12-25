import { formatSettingsDate } from "@/lib/settings/settings-date";
import type { DetailsRecovery } from "@/lib/settings-details-entry";

export const DETAILS_LOAD_FAILED = "Couldn't load details.";

/** A time the app has. One it does not have is left out, never "unknown". */
export function detailsTime(at: number): string {
  return formatSettingsDate(at, true);
}

export function detailsRecoveryLabel(
  recovery: DetailsRecovery,
  name: string,
): string {
  switch (recovery.kind) {
    case "repair":
      return `Open ${name}`;
    case "install":
      return `Install on ${name}`;
    case "retry":
      return "Retry";
    case "overview":
      return `Update ${name}`;
  }
}

/**
 * Retry reruns the setup script, so only a failed setup script offers it.
 * Other computer failures offer the setup or installation page when relevant;
 * raw failure codes remain in the diagnostics export.
 */
export function recoveryForHost(
  state: string,
  reason: string | null,
  hostId: string,
  itemKind: string | null,
): DetailsRecovery | null {
  if (state === "unsupported") return { kind: "overview", hostId };
  if (state !== "not_applied" && state !== "failed") return null;
  if (
    reason !== null &&
    /not_installed|not installed|isn't installed/i.test(reason)
  )
    return { kind: "install", hostId };
  if (
    reason?.includes("permission") === true ||
    reason?.includes("write") === true
  )
    return { kind: "repair", hostId };
  return itemKind === "setup_script" ? { kind: "retry", hostId } : null;
}

export function removalLabel(
  outcome: "revoked" | "cleanup_requested" | "destroyed",
): string {
  switch (outcome) {
    case "revoked":
      return "Access revoked";
    case "cleanup_requested":
      return "Cleanup requested";
    case "destroyed":
      return "Destroyed";
  }
}
