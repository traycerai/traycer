import type { RemoteDialInterest } from "@traycer/protocol/host-transport/dial-priority";

export type { RemoteDialInterest };

/**
 * Both caches share objects across purposes. A chat joining an existing
 * stream client changes the same decision as a new RPC session view.
 * Keep the decision on the captured entry, never on the host id.
 */
export class RemoteDialDemand implements RemoteDialInterest {
  private readonly listeners = new Set<() => void>();
  private readonly owners = new Set<{
    interest: RemoteDialInterest | undefined;
  }>();

  readonly request = (): void => {
    if (this.read() !== "waiting") return;
    for (const { interest } of this.owners) {
      interest?.request?.();
      if (this.read() !== "waiting") return;
    }
  };

  readonly release = (): void => {
    for (const { interest } of this.owners) interest?.release?.();
  };

  readonly read: RemoteDialInterest["read"] = () => {
    // Ordinary sessions retain their existing keep-warm policy.
    if (this.owners.size === 0) return "interactive";
    let permitted = false;
    for (const { interest } of this.owners) {
      const state = interest?.read() ?? "interactive";
      if (state === "interactive") return state;
      if (state === "background") permitted = true;
    }
    return permitted ? "background" : "waiting";
  };

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private readonly notify = (): void => {
    for (const listener of [...this.listeners]) listener();
  };

  retain(interest: RemoteDialInterest | undefined): () => void {
    const owner = { interest };
    this.owners.add(owner);
    const unsubscribe = interest?.subscribe(this.notify);
    this.notify();
    return () => {
      if (!this.owners.delete(owner)) return;
      unsubscribe?.();
      // The final release closes the client or starts its existing linger.
      if (this.owners.size > 0) this.notify();
    };
  }
}
