import type { OlderHostUpdateState } from "@traycer-clients/shared/platform/runner-host";
import { log } from "../app/logger";
import type { ApplyStagedOk, MutationOutcome } from "./host-controller-types";
import type { HostBusyVerdict } from "./host-state";

const HOST_BUSY_RETRY_MS = 30_000;
// Each of these asks the release list over the network.
const UPDATE_CHECK_RETRY_MS = 5 * 60_000;

export interface OlderHostUpdateRetryDeps {
  /** A person's update without force, not yet followed by this retry. */
  readonly apply: () => Promise<MutationOutcome<ApplyStagedOk>>;
  /** Whether the host still running here is too old for this app. */
  readonly runsOlderHost: () => Promise<boolean>;
  readonly probeHostBusy: () => Promise<HostBusyVerdict>;
  /** Whether the last look at the release list could have missed an update. */
  readonly updateCheckFailed: (installedVersion: string) => boolean;
  readonly onChange: () => void;
}

/**
 * Keeps an asked-for update of a host this app cannot use going until it lands.
 * Nothing else would: such a host serves no window, so a person whose agents
 * are working on it could neither reach them nor learn that they finished.
 *
 * It lives in memory. After an app restart the person asks again.
 */
export class OlderHostUpdateRetry {
  private state: OlderHostUpdateState | null = null;
  private timer: NodeJS.Timeout | null = null;
  private applying = 0;

  constructor(private readonly deps: OlderHostUpdateRetryDeps) {}

  get current(): OlderHostUpdateState | null {
    return this.state;
  }

  /** Follows an update a person asked for, on whichever surface. */
  async follow(apply: Promise<MutationOutcome<ApplyStagedOk>>): Promise<void> {
    if (this.state?.kind === "failed") this.set(null);
    await this.run(apply, false);
  }

  private async run(
    apply: Promise<MutationOutcome<ApplyStagedOk>>,
    automatic: boolean,
  ): Promise<void> {
    this.applying += 1;
    this.stopTimer();
    try {
      this.set(await this.stateAfter(await apply, automatic));
    } catch (err) {
      log.warn("[older-host-update-retry] attempt failed", { err });
    } finally {
      this.applying -= 1;
      this.schedule();
    }
  }

  private async stateAfter(
    outcome: MutationOutcome<ApplyStagedOk>,
    automatic: boolean,
  ): Promise<OlderHostUpdateState | null> {
    switch (outcome.kind) {
      case "busy":
        return (await this.deps.runsOlderHost())
          ? { kind: "host-busy", message: outcome.message }
          : null;
      case "ok":
        if (outcome.value.applied || !(await this.deps.runsOlderHost()))
          return null;
        return {
          kind: this.deps.updateCheckFailed(outcome.value.appliedVersion)
            ? "check-failed"
            : "no-update",
        };
      case "deferred":
      case "stage-fingerprint-mismatch":
        // Something else was in the way: a retry already under way goes on.
        // Work that began during the attempt can be what kept the host up.
        return this.state === null &&
          (await this.deps.runsOlderHost()) &&
          (await this.deps.probeHostBusy()) === "busy"
          ? { kind: "host-busy", message: outcome.message }
          : this.state;
      case "installed-not-converged":
      case "failed":
        // The person's own request shows its failure where it was asked.
        return automatic
          ? {
              kind: "failed",
              message: outcome.message,
              errorCode: outcome.kind === "failed" ? outcome.errorCode : null,
            }
          : null;
    }
  }

  private async retry(): Promise<void> {
    const verdict = await this.deps.probeHostBusy();
    const olderHost = await this.deps.runsOlderHost();
    // A person asked again meanwhile. That attempt schedules the next one.
    if (this.applying > 0) return;
    const waitsForWork = this.state?.kind === "host-busy";
    // No host: it is restarting, or it was removed from this computer.
    if (verdict === "no-host" || (waitsForWork && verdict === "busy")) {
      this.schedule();
    } else if (olderHost) {
      await this.run(this.deps.apply(), true);
    } else {
      this.set(null);
    }
  }

  private schedule(): void {
    this.stopTimer();
    if (
      this.applying > 0 ||
      this.state === null ||
      this.state.kind === "failed"
    )
      return;
    this.timer = setTimeout(
      () =>
        void this.retry().catch((err: unknown) => {
          log.warn("[older-host-update-retry] host check failed", { err });
          this.schedule();
        }),
      this.state.kind === "host-busy"
        ? HOST_BUSY_RETRY_MS
        : UPDATE_CHECK_RETRY_MS,
    );
    // The retry must never keep the main process alive.
    this.timer.unref();
  }

  private stopTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private set(state: OlderHostUpdateState | null): void {
    if (this.state === state) return;
    this.state = state;
    this.deps.onChange();
  }
}
