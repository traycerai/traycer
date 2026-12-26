/** How many hosts are read at once, and when each is asked again. */
import { REMOTE_SESSION_LINGER_MS } from "@traycer/protocol/host-transport/remote/config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHostReadTurns,
  HOST_ANSWER_LIMIT_MS,
  HOST_REREAD_AFTER_MS,
  HOSTS_READ_AT_ONCE,
  type HostReadPlace,
  type HostReadTurns,
} from "@/lib/sandboxes/host-read-turns";

/** What one host was told, and when. */
interface Host {
  readonly starts: number[];
  readonly ends: { readonly at: number; readonly gaveUp: boolean }[];
  readonly place: HostReadPlace;
}

function join(
  turns: HostReadTurns,
  hasAnswer: boolean,
  onStart: () => void,
): Host {
  const starts: number[] = [];
  const ends: { at: number; gaveUp: boolean }[] = [];
  const place = turns.join(hasAnswer, {
    onStart: () => {
      starts.push(Date.now());
      onStart();
    },
    onEnd: (gaveUp) => {
      ends.push({ at: Date.now(), gaveUp });
    },
  });
  return { starts, ends, place };
}

function silent(turns: HostReadTurns, count: number): Host[] {
  return Array.from({ length: count }, () =>
    join(turns, false, () => undefined),
  );
}

function started(hosts: readonly Host[]): number[] {
  return hosts.map((host) => host.starts.length);
}

function running(): HostReadTurns {
  const turns = createHostReadTurns();
  turns.setRunning(true);
  return turns;
}

describe("createHostReadTurns", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts unanswered hosts in the order they joined, the next as soon as one answers", () => {
    const hosts = silent(running(), 10);
    const first = Array.from({ length: hosts.length }, (_, index) =>
      index < HOSTS_READ_AT_ONCE ? 1 : 0,
    );
    expect(started(hosts)).toEqual(first);

    hosts[2].place.answered();

    expect(started(hosts)).toEqual(
      first.map((count, index) => (index === HOSTS_READ_AT_ONCE ? 1 : count)),
    );
  });

  it("gives up on a host at the limit, and asks it again only after the reread time", () => {
    const hosts = silent(running(), HOSTS_READ_AT_ONCE + 1);
    const [first] = hosts;
    const next = hosts[HOSTS_READ_AT_ONCE];

    vi.advanceTimersByTime(HOST_ANSWER_LIMIT_MS - 1);
    expect(first.ends).toEqual([]);
    expect(next.starts).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(first.ends).toEqual([{ at: Date.now(), gaveUp: true }]);
    expect(next.starts).toEqual([Date.now()]);

    vi.advanceTimersByTime(HOST_REREAD_AFTER_MS - 1);
    expect(first.starts).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(first.starts).toHaveLength(2);
  });

  it("reads every host again while holding no more connections than there are places", () => {
    const turns = running();
    const hosts: Host[] = [];
    const connectionsAtReread: number[] = [];
    const connected = (host: Host): boolean => {
      if (host.starts.length > host.ends.length) return true;
      const end = host.ends.at(-1);
      return (
        end !== undefined && Date.now() < end.at + REMOTE_SESSION_LINGER_MS
      );
    };
    for (let index = 0; index < 20; index += 1) {
      const answerAtOnce = (): void => {
        // Its first turn is no reread, and does not wait for a connection.
        // This start is recorded, so a host read again counts itself.
        if ((hosts.at(index)?.ends.length ?? 0) > 0) {
          connectionsAtReread.push(hosts.filter(connected).length);
        }
        window.setTimeout(() => hosts[index].place.answered(), 0);
      };
      hosts.push(join(turns, false, answerAtOnce));
    }

    vi.advanceTimersByTime(2 * HOST_REREAD_AFTER_MS);

    expect(hosts.filter((host) => host.starts.length < 2)).toEqual([]);
    expect(Math.max(...connectionsAtReread)).toBe(HOSTS_READ_AT_ONCE);
    const waits = hosts.flatMap((host) =>
      host.starts.slice(1).map((start, round) => start - host.ends[round].at),
    );
    expect(Math.min(...waits)).toBeGreaterThanOrEqual(HOST_REREAD_AFTER_MS);
  });

  it("starts an unanswered host at once while lingering connections hold every place", () => {
    const turns = running();
    const hosts = Array.from({ length: HOSTS_READ_AT_ONCE + 1 }, () =>
      join(turns, true, () => undefined),
    );
    vi.advanceTimersByTime(HOST_REREAD_AFTER_MS);
    for (const host of hosts.slice(0, HOSTS_READ_AT_ONCE)) {
      host.place.answered();
    }
    // The one still due waits for a connection to close.
    expect(hosts[HOSTS_READ_AT_ONCE].starts).toEqual([]);

    const unanswered = join(turns, false, () => undefined);

    expect(unanswered.starts).toEqual([Date.now()]);
  });

  it("ends the turns that are on when stopped, and starts none until it runs again", () => {
    const turns = running();
    const hosts = silent(turns, HOSTS_READ_AT_ONCE * 2);

    turns.setRunning(false);
    const stoppedAt = Date.now();
    vi.advanceTimersByTime(2 * HOST_REREAD_AFTER_MS);

    expect(hosts.map((host) => host.ends)).toEqual(
      hosts.map((_, index) =>
        index < HOSTS_READ_AT_ONCE ? [{ at: stoppedAt, gaveUp: false }] : [],
      ),
    );
    expect(hosts.flatMap((host) => host.starts)).toEqual(
      Array.from({ length: HOSTS_READ_AT_ONCE }, () => stoppedAt),
    );

    turns.setRunning(true);

    expect(
      hosts.filter((host) => host.starts.at(-1) === Date.now()),
    ).toHaveLength(HOSTS_READ_AT_ONCE);
  });

  it("frees the place of a host that leaves during its turn, and tells it nothing more", () => {
    const turns = running();
    const hosts = silent(turns, HOSTS_READ_AT_ONCE + 1);
    const [leaver] = hosts;

    leaver.place.leave();
    expect(hosts[HOSTS_READ_AT_ONCE].starts).toEqual([Date.now()]);

    turns.setRunning(false);
    turns.setRunning(true);
    vi.advanceTimersByTime(2 * HOST_REREAD_AFTER_MS);

    expect(leaver.starts).toHaveLength(1);
    expect(leaver.ends).toEqual([]);
  });
});
