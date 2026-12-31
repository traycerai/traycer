import type { FallbackPolicy } from "@traycer/protocol/host/fallback-policy";

/** A saved policy and the revision it was saved at; `null` where the store keeps none. */
export interface RoutingSaved {
  readonly policy: FallbackPolicy;
  readonly revision: number | null;
}

export type RoutingWriteResult =
  | { readonly kind: "saved"; readonly saved: RoutingSaved }
  /** The write was accepted, but the computer has not confirmed the policy. */
  | { readonly kind: "accepted" }
  /** Someone else saved first; the store reads their values again. */
  | { readonly kind: "conflict"; readonly changedBy: string | null }
  /** Nothing was saved. */
  | { readonly kind: "failed"; readonly message: string }
  /** The answer was lost after the write may have arrived. */
  | {
      readonly kind: "unknown";
      readonly message: string;
      readonly sent: FallbackPolicy;
    }
  /** Never sent, and nobody is left to tell. */
  | { readonly kind: "abandoned" };

/** One write of one policy, sent against whatever revision is saved when its turn comes. */
export type RoutingWrite = (
  revision: number | null,
) => Promise<RoutingWriteResult>;

type RoutingSaveOutcome =
  | { readonly kind: "saved" }
  | { readonly kind: "failed"; readonly message: string };

export type RoutingSaveStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "saving" }
  | RoutingSaveOutcome
  | { readonly kind: "conflict"; readonly changedBy: string | null }
  | {
      readonly kind: "unknown";
      readonly message: string;
      readonly sent: FallbackPolicy;
      /** A match can confirm an earlier write while the latest edit was refused. */
      readonly onMatch: RoutingSaveOutcome;
    };

/** One write and the policy it sends. */
interface QueuedWrite {
  readonly policy: FallbackPolicy;
  readonly write: RoutingWrite;
}

const UNCONFIRMED = "Couldn't confirm your changes were saved.";

export interface RoutingSaveQueueState {
  readonly saved: RoutingSaved;
  /** The last accepted policy still waiting for the computer to catch up. */
  readonly accepted: FallbackPolicy | null;
  readonly status: RoutingSaveStatus;
  /** A write is out or waiting, so a re-read must not replace the page. */
  readonly busy: boolean;
}

/**
 * One write at a time. While one is out only the latest policy waits, and it
 * goes with the revision the write before it returned. Lives outside React,
 * so a write still waiting when Settings closes is still sent.
 */
export class RoutingSaveQueue {
  private state: RoutingSaveQueueState;
  private waiting: QueuedWrite | null = null;
  private inFlight = false;
  private readDuringWrite: RoutingSaved | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(saved: RoutingSaved) {
    this.state = {
      saved,
      accepted: null,
      status: { kind: "idle" },
      busy: false,
    };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly snapshot = (): RoutingSaveQueueState => this.state;

  submit(policy: FallbackPolicy, write: RoutingWrite): void {
    if (this.inFlight) {
      this.waiting = { policy, write };
      this.update({ busy: true });
      return;
    }
    void this.send({ policy, write }, false);
  }

  /**
   * An overlapping read can replace the rollback value only on refusal.
   * A success supersedes it and an uncertain write needs a fresh read.
   */
  rememberForRefusal(read: RoutingSaved): void {
    if (this.inFlight) this.readDuringWrite = read;
  }

  /**
   * Takes in a read begun when the queue stood at `since`. False, with nothing
   * taken, once a write has gone since: the read may be older than it.
   */
  adopt(
    since: RoutingSaveQueueState,
    saved: RoutingSaved,
    status: RoutingSaveStatus,
  ): boolean {
    if (this.state !== since || this.inFlight || this.waiting !== null)
      return false;
    this.update({ saved, accepted: null, status });
    return true;
  }

  /** Clears a message the person has moved past. */
  settle(): void {
    if (this.state.status.kind === "saving") return;
    this.update({ status: { kind: "idle" } });
  }

  /** `afterLost`: an earlier write of this run lost its answer. */
  private async send(entry: QueuedWrite, afterLost: boolean): Promise<void> {
    this.inFlight = true;
    this.update({ status: { kind: "saving" }, busy: true });
    const result = await entry
      .write(this.state.saved.revision)
      .catch((error: unknown): RoutingWriteResult => ({
        kind: "failed",
        message:
          error instanceof Error && error.message.length > 0
            ? error.message
            : "Couldn't save this change.",
      }));
    this.inFlight = false;
    const rollback = this.readDuringWrite ?? this.state.saved;
    this.readDuringWrite = null;
    const next = this.waiting;
    this.waiting = null;
    switch (result.kind) {
      case "saved":
        this.update({ saved: result.saved, accepted: null });
        if (next !== null) {
          void this.send(next, false);
          return;
        }
        this.update({ status: { kind: "saved" }, busy: false });
        return;
      case "accepted":
        if (next !== null) {
          this.update({ accepted: entry.policy });
          void this.send(next, false);
          return;
        }
        this.awaitConfirmation(entry.policy, { kind: "saved" });
        return;
      case "abandoned":
        if (next !== null) {
          void this.send(next, afterLost);
          return;
        }
        if (this.state.accepted !== null)
          this.awaitConfirmation(this.state.accepted, { kind: "saved" });
        else this.update({ status: { kind: "idle" }, busy: false });
        return;
      case "conflict":
        this.update({
          status: { kind: "conflict", changedBy: result.changedBy },
          busy: false,
        });
        return;
      case "failed":
        // A later refusal cannot undo a write the service already accepted.
        if (this.state.accepted !== null) {
          this.awaitConfirmation(this.state.accepted, result);
          return;
        }
        // With an earlier answer lost, only a read says what is saved.
        this.update({
          saved: afterLost ? this.state.saved : rollback,
          status: afterLost
            ? {
                kind: "unknown",
                message: UNCONFIRMED,
                sent: entry.policy,
                onMatch: { kind: "saved" },
              }
            : { kind: "failed", message: result.message },
          busy: false,
        });
        return;
      case "unknown":
        // What waits holds the lost write's change too, so it still goes.
        if (next !== null) {
          void this.send(next, true);
          return;
        }
        this.update({
          status: { ...result, onMatch: { kind: "saved" } },
          busy: false,
        });
        return;
    }
  }

  private awaitConfirmation(
    accepted: FallbackPolicy,
    onMatch: RoutingSaveOutcome,
  ): void {
    this.update({
      accepted,
      status: {
        kind: "unknown",
        sent: accepted,
        message: onMatch.kind === "failed" ? onMatch.message : UNCONFIRMED,
        onMatch,
      },
      busy: false,
    });
  }

  private update(change: Partial<RoutingSaveQueueState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
}
