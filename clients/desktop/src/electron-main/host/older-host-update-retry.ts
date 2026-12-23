import type { OlderHostUpdateState } from "@traycer-clients/shared/platform/runner-host";
import { log } from "../app/logger";
import type {
  ApplyStagedOk,
  ApplyStagedTrigger,
  GuardedMutationOutcome,
  MutationOutcome,
} from "./host-controller-types";
import type { HostBusyVerdict } from "./host-state";

const HOST_BUSY_RETRY_MS = 30_000;
// Each of these asks the release list over the network.
const UPDATE_CHECK_RETRY_MS = 5 * 60_000;
// Attempts in a row that something other than running work turned away.
const MAX_DEFERRALS = 3;

export interface OlderHostUpdateRetryDeps {
  /** The update without force, not yet followed by this retry. */
  readonly apply: (
    trigger: ApplyStagedTrigger,
  ) => Promise<MutationOutcome<ApplyStagedOk>>;
  /** Whether the host still running here is too old for this app. */
  readonly runsOlderHost: () => Promise<boolean>;
  readonly probeHostBusy: () => Promise<HostBusyVerdict>;
  /** Whether the last look at the release list could have missed an update. */
  readonly updateCheckFailed: (installedVersion: string) => boolean;
  readonly onChange: () => void;
}

/**
 * Keeps the update of a host this app cannot use going until it lands, whether
 * a person asked for it or this app's start did. Nothing else would: such a
 * host serves no window, so a person whose agents are working on it could
 * neither reach them nor learn that they finished.
 */
export class OlderHostUpdateRetry {
  private state: OlderHostUpdateState | null = null;
  private timer: NodeJS.Timeout | null = null;
  private applying = 0;
  private deferrals = 0;
  // The start's own attempts leave a version alone that a person chose to keep.
  private trigger: ApplyStagedTrigger = "manual";

  constructor(private readonly deps: OlderHostUpdateRetryDeps) {}

  get current(): OlderHostUpdateState | null {
    return this.state;
  }

  /** Follows an update a person asked for, on whichever surface. */
  async follow(apply: Promise<MutationOutcome<ApplyStagedOk>>): Promise<void> {
    this.trigger = "manual";
    if (this.state?.kind === "failed") this.set(null);
    await this.run(apply, false);
  }

  /** Goes on with an update this app's start found the host too busy for. */
  async followLaunch(outcome: GuardedMutationOutcome<unknown>): Promise<void> {
    if (outcome.kind !== "busy" && outcome.kind !== "deferred") return;
    // A person asked meanwhile.
    if (this.applying > 0 || this.state !== null) return;
    this.trigger = "launch";
    await this.run(Promise.resolve(outcome), false);
  }

  private async run(
    apply: Promise<MutationOutcome<ApplyStagedOk>>,
    automatic: boolean,
  ): Promise<void> {
    this.applying += 1;
    this.stopTimer();
    try {
      const outcome = await apply;
      this.deferrals =
        automatic && outcome.kind === "deferred" ? this.deferrals + 1 : 0;
      this.set(await this.stateAfter(outcome, automatic));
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
        // The start changes nothing for a version a person chose to keep.
        if (
          outcome.value.applied ||
          this.trigger === "launch" ||
          !(await this.deps.runsOlderHost())
        )
          return null;
        return {
          kind: this.deps.updateCheckFailed(outcome.value.appliedVersion)
            ? "check-failed"
            : "no-update",
        };
      case "deferred":
      case "stage-fingerprint-mismatch":
        // Work that began during the attempt can be what kept the host up.
        if (
          (await this.deps.runsOlderHost()) &&
          (await this.deps.probeHostBusy()) === "busy"
        ) {
          this.deferrals = 0;
          return { kind: "host-busy", message: outcome.message };
        }
        // Something else was in the way: a retry already under way goes on,
        // but not for ever, since the card would go on naming running work.
        return this.deferrals < MAX_DEFERRALS
          ? this.state
          : { kind: "failed", message: outcome.message, errorCode: null };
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
      await this.run(this.deps.apply(this.trigger), true);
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
