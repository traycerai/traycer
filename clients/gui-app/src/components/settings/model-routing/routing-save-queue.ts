import type { FallbackPolicy } from "@traycer/protocol/host/fallback-policy";

/** A saved policy and the revision it was saved at; `null` where the store keeps none. */
export interface RoutingSaved {
  readonly policy: FallbackPolicy;
  readonly revision: number | null;
}

export type RoutingWriteResult =
  | { readonly kind: "saved"; readonly saved: RoutingSaved }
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

export type RoutingSaveStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "saving" }
  | { readonly kind: "saved" }
  | { readonly kind: "conflict"; readonly changedBy: string | null }
  | { readonly kind: "failed"; readonly message: string }
  | {
      readonly kind: "unknown";
      readonly message: string;
      readonly sent: FallbackPolicy;
    };

export interface RoutingSaveQueueState {
  readonly saved: RoutingSaved;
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
  private waiting: RoutingWrite | null = null;
  private inFlight = false;
  private readonly listeners = new Set<() => void>();

  constructor(saved: RoutingSaved) {
    this.state = { saved, status: { kind: "idle" }, busy: false };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly snapshot = (): RoutingSaveQueueState => this.state;

  submit(write: RoutingWrite): void {
    if (this.inFlight) {
      this.waiting = write;
      this.update({ busy: true });
      return;
    }
    void this.send(write);
  }

  /** A read the page has taken in as what is saved, with nothing out. */
  adopt(saved: RoutingSaved, status: RoutingSaveStatus): void {
    if (this.inFlight || this.waiting !== null) return;
    this.update({ saved, status });
  }

  /** Clears a message the person has moved past. */
  settle(): void {
    if (this.state.status.kind === "saving") return;
    this.update({ status: { kind: "idle" } });
  }

  private async send(write: RoutingWrite): Promise<void> {
    this.inFlight = true;
    this.update({ status: { kind: "saving" }, busy: true });
    const result = await write(this.state.saved.revision).catch(
      (error: unknown): RoutingWriteResult => ({
        kind: "failed",
        message:
          error instanceof Error && error.message.length > 0
            ? error.message
            : "Couldn't save this change.",
      }),
    );
    this.inFlight = false;
    const next = this.waiting;
    this.waiting = null;
    switch (result.kind) {
      case "saved":
        this.update({ saved: result.saved });
        if (next !== null) {
          void this.send(next);
          return;
        }
        this.update({ status: { kind: "saved" }, busy: false });
        return;
      case "abandoned":
        if (next !== null) {
          void this.send(next);
          return;
        }
        this.update({ status: { kind: "idle" }, busy: false });
        return;
      case "conflict":
        this.update({
          status: { kind: "conflict", changedBy: result.changedBy },
          busy: false,
        });
        return;
      case "failed":
        this.update({
          status: { kind: "failed", message: result.message },
          busy: false,
        });
        return;
      case "unknown":
        this.update({ status: result, busy: false });
        return;
    }
  }

  private update(change: Partial<RoutingSaveQueueState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
}
