import type { HostCredentialState } from "@traycer/protocol/framework/stream-ws-protocol";
import type {
  HostCredentialMintFlow,
  HostCredentialMintOutcome,
} from "../host-credential-mint-flow";

interface HostCredentialHandoff {
  readonly token: string;
  readonly refreshToken: string;
  readonly familyId: string;
  readonly provisionedAt: string;
}

interface PendingCredential {
  readonly credential: HostCredentialHandoff;
  /** Wall-clock deadline (`Date.now()`-comparable), rechecked by `mayWrite`
   * itself: the scheduled expiry below is for disposal (the undelivered-
   * handoff warning and the retry reset), not the only guard against writing
   * an expired credential - a throttled renderer's actual write can land
   * after the deadline even though the timer that disposes of it has not
   * fired yet. */
  readonly deadline: number;
  readonly cancelExpiry: () => void;
}

export interface LocalCredentialProvisionerOptions {
  readonly hostId: string;
  /** A live, user-fenced read; null refuses a mint after an account change. */
  readonly liveMint: () => HostCredentialMintFlow | null;
  /** Rechecked on every write, including after an asynchronous queue wait. */
  readonly isCurrent: () => boolean;
  /** Schedules a bounded retry or credential expiry and returns its cancel. */
  readonly schedule: (callback: () => void, delayMs: number) => () => void;
  readonly send: (
    credential: HostCredentialHandoff,
    mayWrite: () => boolean,
  ) => Promise<boolean>;
}

const HOST_ID_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RETRY_MIN_DELAY_MS = 1_000;
const RETRY_JITTER_MS = 250;

/**
 * Credential handoff for one local carrier. The app's mint flow remains
 * single-flight across carriers; this object owns only this carrier's retry,
 * pending credential and write fence.
 */
export class LocalCredentialProvisioner {
  private readonly options: LocalCredentialProvisionerOptions;
  private state: HostCredentialState | null = null;
  private attempted = false;
  private handedOff = false;
  private canProvision = false;
  private generation = 0;
  private observation = 0;
  private cancelRetry: (() => void) | null = null;
  private pending: PendingCredential | null = null;
  private inFlight: PendingCredential | null = null;
  private closed = false;

  constructor(options: LocalCredentialProvisionerOptions) {
    this.options = options;
  }

  observe(state: HostCredentialState, canProvision: boolean): void {
    if (this.closed) return;
    this.observation += 1;
    const previous = this.state;
    this.state = state;
    this.canProvision = canProvision;
    if (state === "team-unavailable") {
      if (previous !== state) this.generation += 1;
      this.clearRetry();
      this.discardPending();
      this.attempted = false;
      this.handedOff = false;
      return;
    }
    if (!canProvision) return;
    if (
      previous !== state &&
      (state === "missing" || state === "needs-reauth")
    ) {
      this.attempted = false;
      this.handedOff = false;
    }
    if (this.pending !== null) {
      this.deliverPending();
      return;
    }
    if (state === "active" || this.attempted || this.cancelRetry !== null)
      return;
    this.startMint(state);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.generation += 1;
    this.clearRetry();
    this.discardPending();
  }

  private startMint(
    reason: Exclude<HostCredentialState, "active" | "team-unavailable">,
  ): void {
    if (this.closed || !this.options.isCurrent()) return;
    const mint = this.options.liveMint();
    if (mint === null) return;
    this.attempted = true;
    if (!HOST_ID_UUID_PATTERN.test(this.options.hostId)) return;
    const generation = this.generation;
    let attempt: Promise<HostCredentialMintOutcome>;
    try {
      attempt = mint({ hostId: this.options.hostId, reason });
    } catch {
      console.warn("[stream] host-credential mint flow threw");
      return;
    }
    void attempt
      .then((outcome) => this.onMintResult(generation, reason, outcome))
      .catch(() => {
        console.warn("[stream] host-credential mint flow threw");
      });
  }

  private onMintResult(
    generation: number,
    reason: Exclude<HostCredentialState, "active" | "team-unavailable">,
    outcome: HostCredentialMintOutcome,
  ): void {
    if (this.closed || generation !== this.generation) return;
    if (outcome.kind === "pending-elsewhere") {
      this.attempted = false;
      this.armRetry(reason, outcome.retryAfterMs);
      return;
    }
    if (outcome.kind !== "provisioned") {
      console.warn("[stream] host credential not provisioned");
      return;
    }
    if (!this.options.isCurrent()) return;
    this.discardPending();
    const expiresInMs = Math.max(0, outcome.expiresIn * 1_000);
    const pending: PendingCredential = {
      credential: {
        token: outcome.token,
        refreshToken: outcome.refreshToken,
        familyId: outcome.familyId,
        provisionedAt: outcome.provisionedAt,
      },
      deadline: Date.now() + expiresInMs,
      cancelExpiry: this.options.schedule(() => {
        if (this.pending !== pending) return;
        this.discardPending();
        // An unclaimed handoff must not block a later retry for the state
        // it was minted for; the generation guard above already protects
        // against a state change that happened in between.
        this.attempted = false;
        console.warn("[stream] undelivered host credential expired");
        // A passive reset alone waits for the host's next state report,
        // which may never arrive if nothing else changes meanwhile. Retry
        // through the same backoff a `pending-elsewhere` mint gets, rather
        // than leaving provisioning stalled until an unrelated report.
        const state = this.state;
        if (
          state !== null &&
          state !== "active" &&
          state !== "team-unavailable"
        )
          this.armRetry(state, 0);
      }, expiresInMs),
    };
    this.pending = pending;
    this.deliverPending();
  }

  private deliverPending(): void {
    const pending = this.pending;
    if (
      pending === null ||
      this.inFlight !== null ||
      this.closed ||
      !this.canProvision ||
      !this.options.isCurrent()
    )
      return;
    const generation = this.generation;
    const observation = this.observation;
    this.inFlight = pending;
    const mayWrite = (): boolean =>
      !this.closed &&
      this.generation === generation &&
      this.pending === pending &&
      this.canProvision &&
      this.options.isCurrent() &&
      Date.now() < pending.deadline;
    let delivery: Promise<boolean>;
    try {
      delivery = this.options.send(pending.credential, mayWrite);
    } catch {
      this.inFlight = null;
      return;
    }
    void delivery
      .then((sent) => {
        if (this.inFlight === pending) this.inFlight = null;
        if (sent && mayWrite()) {
          this.discardPending();
          // This carrier sent the handoff; a later missing/needs-reauth report
          // is a new edge even if the previous report had the same value.
          this.state = "active";
          this.handedOff = true;
        } else if (
          this.pending !== pending ||
          this.observation !== observation
        ) {
          this.deliverPending();
        }
      })
      .catch(() => {
        if (this.inFlight === pending) this.inFlight = null;
        if (this.pending !== pending || this.observation !== observation)
          this.deliverPending();
      });
  }

  private armRetry(
    reason: Exclude<HostCredentialState, "active" | "team-unavailable">,
    retryAfterMs: number,
  ): void {
    if (this.closed) return;
    this.clearRetry();
    const delay =
      Math.max(retryAfterMs, RETRY_MIN_DELAY_MS) +
      Math.floor(Math.random() * RETRY_JITTER_MS);
    this.cancelRetry = this.options.schedule(() => {
      this.cancelRetry = null;
      if (this.closed || this.handedOff || this.attempted || !this.canProvision)
        return;
      this.startMint(reason);
    }, delay);
  }

  private clearRetry(): void {
    if (this.cancelRetry === null) return;
    this.cancelRetry();
    this.cancelRetry = null;
  }

  private discardPending(): void {
    if (this.pending === null) return;
    this.pending.cancelExpiry();
    this.pending = null;
  }
}
