import type { BorrowedComputer, ComputerClient } from "../client";

interface Reached {
  readonly client: Promise<ComputerClient>;
  /** Asked for without an end: open as long as the computer it came from. */
  kept: boolean;
  borrowers: number;
  ending: ReturnType<typeof setTimeout> | undefined;
}

/**
 * How long a computer nobody uses stays connected, so the next screen about it
 * opens at once and a call on its way ends.
 */
const lingerMs = 60_000;

export interface Peers {
  keep(hostId: string): Promise<ComputerClient>;
  borrow(hostId: string): Promise<BorrowedComputer>;
  close(): void;
}

const closedError = () => new Error("Reconnect to this computer.");

/** The computers reached from another: one connection each, whoever asks. */
export function createPeers(
  connect: (hostId: string) => Promise<ComputerClient>,
): Peers {
  const newest = new Map<string, Reached>();
  const live = new Set<ComputerClient>();
  let closed = false;

  function forget(hostId: string, reached: Reached): void {
    if (newest.get(hostId) === reached) newest.delete(hostId);
  }

  function reach(hostId: string): Reached {
    const known = newest.get(hostId);
    if (known !== undefined) return known;
    const client = closed
      ? Promise.reject<ComputerClient>(closedError())
      : connect(hostId).then((made) => {
          if (closed) {
            made.dispose();
            throw closedError();
          }
          live.add(made);
          // One that is lost for good is still on screen somewhere. The next
          // caller gets a new connection.
          const stop = made.remote?.connection.subscribe(() => {
            if (made.remote?.connection.get().state !== "lost") return;
            stop?.();
            forget(hostId, reached);
          });
          return made;
        });
    const reached: Reached = {
      client,
      kept: false,
      borrowers: 0,
      ending: undefined,
    };
    newest.set(hostId, reached);
    client.catch(() => forget(hostId, reached));
    return reached;
  }

  return {
    keep(hostId) {
      const reached = reach(hostId);
      reached.kept = true;
      return reached.client;
    },
    async borrow(hostId) {
      const reached = reach(hostId);
      reached.borrowers += 1;
      clearTimeout(reached.ending);
      const computer = await reached.client;
      let held = true;
      return {
        computer,
        release() {
          if (!held) return;
          held = false;
          reached.borrowers -= 1;
          if (reached.kept || reached.borrowers > 0 || closed) return;
          reached.ending = setTimeout(() => {
            forget(hostId, reached);
            live.delete(computer);
            computer.dispose();
          }, lingerMs);
        },
      };
    },
    close() {
      closed = true;
      for (const { ending } of newest.values()) clearTimeout(ending);
      for (const client of live) client.dispose();
      live.clear();
      newest.clear();
    },
  };
}
