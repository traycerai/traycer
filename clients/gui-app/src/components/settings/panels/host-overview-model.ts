import type { HostDoctorIssue } from "@traycer/protocol/host/maintenance/index";
import { HOST_FOREGROUND_RESTART_REASON } from "@/lib/host/host-lifecycle-copy";

/**
 * Shared Overview helpers isolate host differences for testing.
 * Only an empty RPC draft clears the override. Unlike the bridge, keep
 * an explicit machine name because Reset may select TRAYCER_HOST_LABEL
 * ahead of the hostname.
 */
export function customNameFromIdentityDraft(draft: string): string | null {
  const normalized = draft.trim().replace(/\s+/g, " ");
  return normalized.length === 0 ? null : normalized;
}

/**
 * Keep remedies distinct. A missing method needs a host update. A missing
 * CLI needs installation even on a current host. External update management
 * bypasses the reconciler. A foreground host must restart in its terminal.
 */
export type OverviewDegradeReason =
  | "unsupported"
  | "cli-unavailable"
  | "externally-managed"
  | "terminal-run";

/**
 * Only false confirms absence. Disabling on null could block the first
 * RPC needed to complete the handshake. See useHostCapabilityProbe.
 */
export function overviewMethodDegrade(
  supported: boolean | null,
): OverviewDegradeReason | null {
  return supported === false ? "unsupported" : null;
}

/**
 * Enablement and dispatch must agree on support and fallback availability
 * to avoid sending a refused RPC or hiding a working route. Use a fallback
 * such as bridge respawn only on false. Null still needs the RPC handshake.
 */
export function resolveOverviewMethodDegrade(
  supported: boolean | null,
  fallbackServes: boolean,
): OverviewDegradeReason | null {
  if (supported !== false) return null;
  return fallbackServes ? null : "unsupported";
}

export function describeOverviewDegrade(
  reason: OverviewDegradeReason,
  hostName: string,
): string {
  switch (reason) {
    case "unsupported":
      return `${hostName} is running a version that doesn't support this yet. Update it and this comes back on its own.`;
    case "cli-unavailable":
      return `${hostName} has no Traycer CLI installed to run this, so it can't be done over the connection.`;
    case "externally-managed":
      // External management skips reconciliation, so neither version selection
      // nor the auto-update switch can change the deployment.
      return `${hostName}'s updates are managed outside Traycer. Whatever deploys it decides its version — nothing here will change it.`;
    case "terminal-run":
      return HOST_FOREGROUND_RESTART_REASON;
  }
}

/**
 * The RPC succeeded. Report CLI failures separately from transport errors
 * (500) to avoid suggesting a broken connection.
 */
export type CliShellFailure =
  | "cli-unavailable"
  | "cli-failed"
  | "invalid-output";

export function describeCliShellFailure(
  failure: CliShellFailure,
  hostName: string,
): string {
  switch (failure) {
    case "cli-unavailable":
      return `${hostName} has no Traycer CLI installed, so it can't run this.`;
    case "cli-failed":
      return `${hostName}'s Traycer CLI couldn't complete the request.`;
    case "invalid-output":
      return `${hostName}'s Traycer CLI answered in a format this app doesn't understand. It's probably a different version than this app expects.`;
  }
}

/**
 * Trust the host's evidence. A live local WebSocket can disprove
 * SERVICE_STOPPED. A relay proves nothing about the loopback listener,
 * so its set of disproven issues stays empty.
 */
export interface DoctorReportSplit {
  /** What the person should act on. Drives the count and the fix buttons. */
  readonly actionable: readonly HostDoctorIssue[];
  /** Reported by the CLI, disproved by the connection that carried the report. */
  readonly disprovenByTransport: readonly HostDoctorIssue[];
}

export function splitDoctorIssuesByVantage(
  issues: readonly HostDoctorIssue[],
  triviallyGreenIssueCodes: readonly string[],
): DoctorReportSplit {
  const triviallyGreen = new Set(triviallyGreenIssueCodes);
  return {
    actionable: issues.filter((issue) => !triviallyGreen.has(issue.code)),
    disprovenByTransport: issues.filter((issue) =>
      triviallyGreen.has(issue.code),
    ),
  };
}
