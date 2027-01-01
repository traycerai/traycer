import { captureSentryMessage } from "../app/crash-reporter-state";

/** How the host came back after a failed login item registration. */
export type HostFallbackRecovery =
  /** The CLI-owned service took over without asking anyone. */
  | "fallback"
  /** The person chose "Enable and start host". */
  | "fallback-enabled-by-user"
  /** An earlier fallback had failed, and the host is reachable again. */
  | "reachable-again";

/** A failure the host has not recovered from yet. Compared by identity. */
export interface OpenFallbackFailure {
  readonly registrationStatus: string;
}

/**
 * Sentry reports about the CLI-owned fallback service, at most one per app
 * session for the same failure until the host recovers. Production Sentry
 * samples events, so these show that Macs are affected, not how many.
 */
export class HostFallbackReports {
  private readonly reportedFailures = new Set<string>();
  private refreshSkipReported = false;
  private open: OpenFallbackFailure | null = null;
  private takeoversInFlight = 0;

  refreshSkipped(reason: "fallback-disabled" | "fallback-unknown"): void {
    if (this.refreshSkipReported) return;
    this.refreshSkipReported = true;
    captureSentryMessage("Host login item refresh skipped without a fallback", {
      level: "info",
      tags: { "host.refresh_skip_reason": reason },
    });
  }

  /**
   * A takeover can bring the host up before it returns. Until it ends, only
   * its own result may report the recovery.
   */
  takeoverStarted(): void {
    this.takeoversInFlight += 1;
  }

  takeoverEnded(): void {
    this.takeoversInFlight -= 1;
  }

  /** The CLI refused the takeover or could not finish it. */
  failed(registrationStatus: string, errorCode: string | null): void {
    this.reportFailure(registrationStatus, errorCodeTag(errorCode));
  }

  /** The CLI registered its service, but no running host was confirmed. */
  hostUnconfirmed(registrationStatus: string): void {
    this.reportFailure(registrationStatus, "host-unconfirmed");
  }

  /** Read before looking for the host, then pass to the two methods below. */
  openFailure(): OpenFallbackFailure | null {
    return this.open;
  }

  /** A failure newer than the observed one stays open. */
  hostReachable(observed: OpenFallbackFailure | null): void {
    if (observed === null || this.open !== observed) return;
    if (this.takeoversInFlight > 0) return;
    this.recovered(observed.registrationStatus, "reachable-again");
  }

  /** The person removed the host, so there is no recovery to wait for. */
  hostRemoved(observed: OpenFallbackFailure | null): void {
    if (observed === null || this.open !== observed) return;
    this.close();
  }

  recovered(registrationStatus: string, recovery: HostFallbackRecovery): void {
    this.close();
    captureSentryMessage("Host fallback recovered", {
      level: "info",
      tags: {
        "host.registration_status": registrationStatus,
        "host.fallback_recovery": recovery,
      },
    });
  }

  private close(): void {
    this.open = null;
    this.reportedFailures.clear();
  }

  private reportFailure(registrationStatus: string, reason: string): void {
    this.open = { registrationStatus };
    const failure = `${registrationStatus}:${reason}`;
    if (this.reportedFailures.has(failure)) return;
    this.reportedFailures.add(failure);
    captureSentryMessage("Host fallback failed", {
      level: "warning",
      tags: {
        "host.registration_status": registrationStatus,
        "host.fallback_failure": reason,
      },
    });
  }
}

// The code arrives as free text in the CLI's output, so only its own
// `E_SOME_CODE` form is sent.
function errorCodeTag(errorCode: string | null): string {
  if (errorCode === null) return "none";
  return /^E_[A-Z_]{1,60}$/u.test(errorCode) ? errorCode : "other";
}
