import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { BorrowedComputer } from "../../../client";
import { followOtherCopies } from "../notifications/other-copies";
import { fakeComputer, type FakeComputer } from "./support";

// The stores read `localStorage` as they load.
await vi.hoisted(() => import("./support"));
vi.mock("react-native", async () => (await import("./support")).reactNative);

const directory = vi.hoisted(() => {
  const hosts: { hostId: string; entry: object }[] = [];
  return { listeners: new Set<() => void>(), hosts };
});
vi.mock("../hosts", () => ({
  hostDirectory: () => ({
    getSnapshot: () => ({ hosts: directory.hosts }),
    subscribe: (listener: () => void) => {
      directory.listeners.add(listener);
      return () => directory.listeners.delete(listener);
    },
  }),
}));

const FEED = "host.notifications.feed.subscribe";

function listed(
  hostId: string,
  connectivity: "connectable" | "unknown" | "offline",
) {
  return {
    hostId,
    entry: {
      hostId,
      kind: "remote",
      label: hostId,
      websocketUrl: `wss://example.invalid/${hostId}`,
      publicKey: `key-${hostId}`,
      pqPublicKey: null,
      owner: null,
      remoteStatus: { connectivity },
      transportDialability:
        connectivity === "connectable" ? "dialable" : "not-dialable",
      status: "available",
      version: "9.9.9",
    },
  };
}

/** One of the person's other computers, serving its feed at `minor`. */
function other(minor: number) {
  const made = fakeComputer();
  vi.spyOn(made.streamClient, "getMethodSchemaVersion").mockImplementation(
    () => ({ major: 1, minor }),
  );
  return made;
}

let computers: Map<string, FakeComputer>;
/** The computers asked for, oldest first. */
let asked: string[];
/** One for each computer lent out, by its id. */
let releases: Map<string, Mock<() => void>[]>;
/** Lends held back until a test lets them through, or null to lend at once. */
let waiting: (() => void)[] | null;
let stop: () => void;

function borrow(hostId: string): Promise<BorrowedComputer> {
  asked.push(hostId);
  const found = computers.get(hostId);
  if (found === undefined)
    return Promise.reject(new Error("No such computer."));
  const release = vi.fn<() => void>();
  releases.set(hostId, [...(releases.get(hostId) ?? []), release]);
  const lent = { computer: found.computer, release };
  const held = waiting;
  return held === null
    ? Promise.resolve(lent)
    : new Promise((resolve) => held.push(() => resolve(lent)));
}

/** How many times each computer lent out as `hostId` was given back. */
const released = (made: FakeComputer) =>
  (releases.get(made.hostId) ?? []).map((release) => release.mock.calls.length);

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000 });
  useCloudNotificationsStore.setState(
    useCloudNotificationsStore.getInitialState(),
    true,
  );
  useHostNotificationsStore.setState(
    useHostNotificationsStore.getInitialState(),
    true,
  );
  computers = new Map();
  asked = [];
  releases = new Map();
  waiting = null;
  directory.hosts = [];
  directory.listeners.clear();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

function following(others: readonly FakeComputer[]) {
  const home = other(11);
  for (const made of others) computers.set(made.hostId, made);
  directory.hosts = [home, ...others].map((made) =>
    listed(made.hostId, "connectable"),
  );
  lane("connected");
  stop = followOtherCopies({ ...home.computer, borrow });
  return home;
}

function lane(connectionState: "connected" | "reconnecting"): void {
  useCloudNotificationsStore.setState({
    hasSnapshot: true,
    connectionState,
    copyVersion: 7,
  });
}

async function outage(): Promise<void> {
  lane("reconnecting");
  await vi.advanceTimersByTimeAsync(10_000);
}

const streams = (made: FakeComputer) => made.open(FEED).length;

describe("followOtherCopies", () => {
  it("asks no other computer while the account's feed serves", async () => {
    following([other(11)]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toEqual([]);
  });

  it("waits out a short gap", async () => {
    following([other(11)]);
    lane("reconnecting");
    await vi.advanceTimersByTimeAsync(9_999);
    lane("connected");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toEqual([]);
  });

  it("follows every other computer that says what changed and is not known to be offline", async () => {
    const able = other(11);
    const old = other(8);
    const offline = other(11);
    const unread = other(11);
    const home = following([able, old, offline, unread]);
    directory.hosts[3] = listed(offline.hostId, "offline");
    directory.hosts[4] = listed(unread.hostId, "unknown");
    await outage();

    expect(asked).toEqual([able.hostId, old.hostId, unread.hostId]);
    expect([able, old, unread, home].map(streams)).toEqual([1, 0, 1, 0]);
  });

  it("connects to four computers at once", async () => {
    const others = [11, 11, 11, 11, 11].map(other);
    following(others);
    const held: (() => void)[] = [];
    waiting = held;
    await outage();
    expect(asked).toHaveLength(4);

    held[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toHaveLength(5);
  });

  it("does not ask a computer again that has no such feed", async () => {
    const without = other(11);
    following([without]);
    await outage();
    without.open(FEED)[0].emitFatalWithCode("STREAM_METHOD_NOT_FOUND", "No.");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(streams(without)).toBe(0);

    lane("connected");
    await outage();
    expect(asked).toEqual([without.hostId]);
  });

  it("dials a lost computer again after a while", async () => {
    const away = other(11);
    following([away]);
    await outage();
    away.connect("lost");
    expect(streams(away)).toBe(0);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(asked).toHaveLength(1);

    away.connect("connected");
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toHaveLength(2);
    expect(streams(away)).toBe(1);
  });

  it("leaves a computer that left the account's list", async () => {
    const gone = other(11);
    following([gone]);
    await outage();
    directory.hosts = [];
    for (const listener of Array.from(directory.listeners)) listener();
    expect(streams(gone)).toBe(0);
  });

  it("closes everything once the account's feed serves again", async () => {
    const able = other(11);
    following([able]);
    await outage();
    useHostNotificationsStore.getState().noteDeltaOrigin(able.hostId);
    lane("connected");

    expect(streams(able)).toBe(0);
    expect(directory.listeners.size).toBe(0);
    expect(useHostNotificationsStore.getState().deltaOriginIds).toEqual({});
  });

  it.each([
    ["the account's feed serves again", () => lane("connected")],
    ["the computer is lost", (made: FakeComputer) => made.connect("lost")],
    [
      "the computer leaves the list",
      () => {
        directory.hosts = [];
        for (const listener of Array.from(directory.listeners)) listener();
      },
    ],
  ])("gives a borrowed computer back once when %s", async (_name, leave) => {
    const lent = other(11);
    following([lent]);
    await outage();
    expect(released(lent)).toEqual([0]);

    leave(lent);
    expect(released(lent)).toEqual([1]);
    stop();
    expect(released(lent)).toEqual([1]);
  });

  it("gives back a computer that arrives after the follow stopped", async () => {
    const late = other(11);
    following([late]);
    const held: (() => void)[] = [];
    waiting = held;
    await outage();
    stop();
    held[0]();
    await vi.advanceTimersByTimeAsync(0);

    expect(released(late)).toEqual([1]);
    expect(streams(late)).toBe(0);
  });
});
