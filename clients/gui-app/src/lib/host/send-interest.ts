import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";

export type SendObservation = "blocked" | "unknown" | "eligible" | "arriving";

interface Interest {
  readonly sendId?: string;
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

  wants(sendId: string, userId: string, hostId: string): boolean {
    if (!isDocumentVisible()) return false;
    for (const [send, observation] of this.sends) {
      if (
        send.sendId === sendId &&
        send.userId === userId &&
        send.hostId === hostId &&
        (observation === "eligible" || observation === "arriving") &&
        send.current()
      )
        return true;
    }
    return false;
  }

  addWanted(
    userId: string,
    wanted: Set<string>,
    retainOnly: Set<string>,
  ): void {
    if (!isDocumentVisible()) return;
    for (const [send, observation] of this.sends) {
      if (
        observation === "blocked" ||
        send.userId !== userId ||
        !send.current()
      )
        continue;
      // A missing observation can preserve an existing park or a refusal,
      // but never authorize a new dial. Any other live demand takes priority.
      if (observation === "unknown") retainOnly.add(send.hostId);
      else wanted.add(send.hostId);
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
      void directory.refresh({
        missing: () =>
          isDocumentVisible() &&
          [...this.sends].some(
            ([interest, state]) =>
              state === "arriving" &&
              interest.current() &&
              directory.findById(interest.hostId) === null,
          ),
      });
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
