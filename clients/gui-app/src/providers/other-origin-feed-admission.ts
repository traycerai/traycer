import type { RemoteDialInterest } from "@traycer-clients/shared/host-transport/remote/remote-dial-demand";

export const OTHER_ORIGIN_FEED_DIAL_LIMIT = 4;

// A slot belongs to the mounted transport owner. Outcomes from another
// session for the same computer cannot give it away.
const holders = new Set<OtherOriginDial>();
const waiters = new Set<OtherOriginDial>();
const listeners = new Set<() => void>();

function notifyAdmission(): void {
  for (const listener of [...listeners]) listener();
}

/**
 * Cold bindings wait for their first slot. Thereafter the session keeps
 * its streams and reconnect ladder and asks again only when due to dial.
 */
export class OtherOriginDial implements RemoteDialInterest {
  private live = false;
  private activated = false;
  private readonly subscribers = new Set<() => void>();

  constructor(
    readonly hostId: string,
    private readonly wanted: () => boolean,
  ) {}

  readonly read = (): "background" | "waiting" =>
    this.live && holders.has(this) && this.wanted() ? "background" : "waiting";

  readonly isActivated = (): boolean => this.activated;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  };

  private notify(): void {
    for (const listener of [...this.subscribers]) listener();
  }

  mount(): () => void {
    this.live = true;
    return () => {
      this.live = false;
      this.activated = false;
      this.release();
    };
  }

  start(ready: boolean): void {
    if (!this.live || this.activated) return;
    if (!ready) {
      this.request();
      return;
    }
    waiters.delete(this);
    this.activated = true;
    this.notify();
  }

  readonly request = (): void => {
    if (!this.live || holders.has(this) || !this.wanted()) return;
    waiters.add(this);
    OtherOriginDial.grantWaiting();
  };

  readonly release = (): void => {
    waiters.delete(this);
    if (!holders.delete(this)) return;
    this.notify();
    notifyAdmission();
    OtherOriginDial.grantWaiting();
  };

  private static grantWaiting(): void {
    for (const next of waiters) {
      if (holders.size >= OTHER_ORIGIN_FEED_DIAL_LIMIT) break;
      waiters.delete(next);
      if (!next.live || !next.wanted()) continue;
      holders.add(next);
      next.activated = true;
      next.notify();
      notifyAdmission();
    }
  }
}

export function holdsOtherOriginDial(hostId: string): boolean {
  return [...holders].some((owner) => owner.hostId === hostId);
}

export function subscribeOtherOriginDialAdmission(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function otherOriginDialsInFlight(): number {
  return holders.size;
}

export function otherOriginDialWaiterCount(): number {
  return waiters.size;
}

export function resetOtherOriginFeedAdmissionForTests(): void {
  holders.clear();
  waiters.clear();
  notifyAdmission();
}
