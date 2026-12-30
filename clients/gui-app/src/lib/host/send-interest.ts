import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";

export type SendObservation = "blocked" | "unknown" | "eligible" | "arriving";

interface Interest {
  readonly userId: string;
  readonly hostId: string;
  readonly current: () => boolean;
}

class WaitingSends {
  private readonly sends = new Map<Interest, SendObservation>();
  private readonly listeners = new Set<() => void>();
  private asked = false;

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  addWanted(
    userId: string,
    wanted: Set<string>,
    retained: (hostId: string) => boolean,
  ): void {
    if (!isDocumentVisible()) return;
    for (const [send, observation] of this.sends) {
      // A transient read failure is not evidence for a new dial. Keep an
      // existing park under its usual route, credentials and transport gate.
      if (
        observation === "blocked" ||
        (observation === "unknown" && !retained(send.hostId))
      )
        continue;
      if (send.userId === userId && send.current()) wanted.add(send.hostId);
    }
  }

  private changed = (): void => {
    for (const listener of this.listeners) listener();
  };

  hold(directory: HostDirectoryService, send: Interest) {
    this.sends.set(send, "blocked");
    // Share one chance across overlapping waits. Leave the runner's paced
    // refresh and its joined-miss follow-up at admission untouched.
    const checkArrival = (): void => {
      if (
        this.sends.get(send) !== "arriving" ||
        this.asked ||
        !isDocumentVisible() ||
        !send.current() ||
        directory.findById(send.hostId) !== null
      )
        return;
      this.asked = true;
      void directory.refresh();
    };
    const unsubscribe = subscribeDocumentVisibility(() => {
      this.changed();
      checkArrival();
    });
    const release = (): void => {
      if (!this.sends.delete(send)) return;
      clearTimeout(expiry);
      unsubscribe();
      if (this.sends.size === 0) this.asked = false;
      this.changed();
    };
    const expiry = setTimeout(release, 360_000);
    return {
      release,
      observe: (observation: SendObservation) => {
        const previous = this.sends.get(send);
        if (previous === undefined || previous === observation) return;
        this.sends.set(send, observation);
        this.changed();
        checkArrival();
      },
    };
  }
}

const groups = new WeakMap<HostDirectoryService, WaitingSends>();

export function waitingSends(directory: HostDirectoryService): WaitingSends {
  let group = groups.get(directory);
  if (!group) {
    group = new WaitingSends();
    groups.set(directory, group);
  }
  return group;
}
