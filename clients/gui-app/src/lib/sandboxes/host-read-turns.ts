import { REMOTE_SESSION_LINGER_MS } from "@traycer/protocol/host-transport/remote/config";

export const HOSTS_READ_AT_ONCE = 4;
/** From one turn of a host to its next. */
export const HOST_REREAD_AFTER_MS = 5 * 60_000;
/** How long a host has to answer before its place goes to the next one. */
export const HOST_ANSWER_LIMIT_MS = 20_000;

/** What a host's reader is told of its turn. */
export interface HostReadTurn {
  readonly onStart: () => void;
  /** `gaveUp`: the host had not answered in time. */
  readonly onEnd: (gaveUp: boolean) => void;
}

export interface HostReadPlace {
  /** The host has answered: its turn, if it is on, is over. */
  readonly answered: () => void;
  readonly leave: () => void;
}

export interface HostReadTurns {
  /**
   * Queues a host for its turns. One with no answer yet goes ahead of every
   * host that has one, which waits `HOST_REREAD_AFTER_MS` for its next.
   */
  readonly join: (hasAnswer: boolean, turn: HostReadTurn) => HostReadPlace;
  /** Not running, no turn starts, and those that are on go back in the queue. */
  readonly setRunning: (running: boolean) => void;
}

interface QueuedHost {
  readonly turn: HostReadTurn;
  /** `null` until its first turn is over. */
  dueAt: number | null;
}

/**
 * Has many hosts read a few at a time, each once per turn.
 *
 * A connection outlives its last reader by `REMOTE_SESSION_LINGER_MS`. A host
 * with no answer yet does not wait for that, so all have answered soon. A host
 * asked again does, so the rounds after the first hold no more connections
 * open than there are places.
 */
export function createHostReadTurns(): HostReadTurns {
  const queue = new Set<QueuedHost>();
  const reading = new Map<QueuedHost, number>();
  let closing = 0;
  let running = false;
  let nextDue: number | undefined;

  const firstInQueue = (): QueuedHost | null => {
    let first: QueuedHost | null = null;
    for (const host of queue) {
      if (host.dueAt === null) return host;
      if (first === null || host.dueAt < (first.dueAt ?? 0)) first = host;
    }
    return first;
  };

  const startTurns = (): void => {
    window.clearTimeout(nextDue);
    while (running && reading.size < HOSTS_READ_AT_ONCE) {
      const host = firstInQueue();
      if (host === null) return;
      if (host.dueAt !== null) {
        if (reading.size + closing >= HOSTS_READ_AT_ONCE) return;
        const wait = host.dueAt - Date.now();
        if (wait > 0) {
          nextDue = window.setTimeout(startTurns, wait);
          return;
        }
      }
      queue.delete(host);
      reading.set(
        host,
        window.setTimeout(() => endTurn(host, true), HOST_ANSWER_LIMIT_MS),
      );
      host.turn.onStart();
    }
  };

  const stopReading = (host: QueuedHost): boolean => {
    const limit = reading.get(host);
    if (limit === undefined) return false;
    window.clearTimeout(limit);
    reading.delete(host);
    closing += 1;
    window.setTimeout(() => {
      closing -= 1;
      startTurns();
    }, REMOTE_SESSION_LINGER_MS);
    return true;
  };

  const endTurn = (host: QueuedHost, gaveUp: boolean): void => {
    if (!stopReading(host)) return;
    host.dueAt = Date.now() + HOST_REREAD_AFTER_MS;
    queue.add(host);
    host.turn.onEnd(gaveUp);
    startTurns();
  };

  return {
    join: (hasAnswer, turn) => {
      const host: QueuedHost = {
        turn,
        dueAt: hasAnswer ? Date.now() + HOST_REREAD_AFTER_MS : null,
      };
      queue.add(host);
      startTurns();
      return {
        answered: () => endTurn(host, false),
        leave: () => {
          queue.delete(host);
          stopReading(host);
          startTurns();
        },
      };
    },
    setRunning: (next) => {
      running = next;
      if (!running) {
        for (const host of [...reading.keys()]) {
          stopReading(host);
          queue.add(host);
          host.turn.onEnd(false);
        }
      }
      startTurns();
    },
  };
}
