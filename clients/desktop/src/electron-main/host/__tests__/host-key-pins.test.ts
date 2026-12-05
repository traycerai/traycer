import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pqKeyWire } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostKeyPinMismatch } from "../../../ipc-contracts/platform-types";
import {
  applyHostKeyPins,
  clearHostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";
import {
  installDesktopHostKeyPins,
  setHostKeyPinMismatchEmitter,
} from "../host-key-pins";

interface PinsPayload {
  pins: Record<string, string>;
  pqPins?: Record<string, { publicKey: string; pqPublicKey: string }>;
}

interface StoreState {
  payload: PinsPayload;
  /** When set, `load()` answers this through the store's own parser, as a file read from disk would. */
  rawFile: unknown;
  /**
   * R3-9: lets a test hold `load()` open so two concurrent first-sight pins
   * can both be driven before either underlying load settles.
   */
  loadGate: Promise<void> | null;
  /** Makes the durable write reject, the way a read-only userData does. */
  saveError: Error | null;
  /**
   * Scripted outcomes for the next strict saves, consumed in call order. A save
   * waits for its `release` and then fails with `error` or serialises the live
   * payload as the file store does when its queued write finally runs.
   */
  saveScript: Array<{ release: Promise<void>; error: Error | null }>;
  /** Strict saves started so far, and the waiters for a count. */
  saveStarts: number;
  saveStartWaiters: Array<{ count: number; resolve: () => void }>;
}

/** Resolves once the pin store has started `count` strict saves. */
function saveStarted(count: number): Promise<void> {
  if (storeState.saveStarts >= count) return Promise.resolve();
  return new Promise<void>((resolve) => {
    storeState.saveStartWaiters.push({ count, resolve });
  });
}

const storeState = vi.hoisted((): StoreState => ({
  payload: { pins: {} },
  rawFile: null,
  loadGate: null,
  saveError: null,
  saveScript: [],
  saveStarts: 0,
  saveStartWaiters: [],
}));

// Records each host the installed pin store is asked to `pin`, at the moment of
// the call, so a test can tell that a second read has reached the contested
// first-sight pin without waiting for its save (which correct serialisation
// holds behind the first host's).
const pinArrivals = vi.hoisted(() => ({
  hosts: [] as string[],
  waiters: [] as Array<{ hostId: string; resolve: () => void }>,
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-key-pin",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-key-pin")
      >();
    return {
      ...actual,
      installHostKeyPinStore: (
        pinning: Parameters<typeof actual.installHostKeyPinStore>[0],
      ) =>
        actual.installHostKeyPinStore({
          ...pinning,
          store: {
            ...pinning.store,
            pin: (hostId, publicKey) => {
              pinArrivals.hosts.push(hostId);
              for (const waiter of pinArrivals.waiters) {
                if (waiter.hostId === hostId) waiter.resolve();
              }
              return pinning.store.pin(hostId, publicKey);
            },
          },
        }),
    };
  },
);

/** Resolves once the pin store has been asked to pin `hostId`. */
function pinRequested(hostId: string): Promise<void> {
  if (pinArrivals.hosts.includes(hostId)) return Promise.resolve();
  return new Promise<void>((resolve) => {
    pinArrivals.waiters.push({ hostId, resolve });
  });
}

vi.mock("electron", () => ({
  app: { getPath: (): string => "/tmp/traycer-host-key-pin-test" },
}));

vi.mock("../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  describeLogError: (cause: unknown) => String(cause),
}));

vi.mock("../../app/json-file-store", () => ({
  createJsonFileStore: (
    _path: string,
    _fallback: unknown,
    parse: (value: unknown) => unknown,
  ) => ({
    load: () =>
      (storeState.loadGate ?? Promise.resolve()).then(() =>
        storeState.rawFile === null
          ? storeState.payload
          : parse(storeState.rawFile),
      ),
    save: (payload: { pins: Record<string, string> }) => {
      storeState.payload = { pins: { ...payload.pins } };
      return Promise.resolve();
    },
    // `save` swallows a persist failure; `saveStrict` is the one the pin
    // store must use, so the fake distinguishes them.
    saveStrict: (payload: {
      pins: Record<string, string>;
      pqPins?: Record<string, { publicKey: string; pqPublicKey: string }>;
    }) => {
      storeState.saveStarts += 1;
      for (const waiter of storeState.saveStartWaiters) {
        if (storeState.saveStarts >= waiter.count) waiter.resolve();
      }
      const scripted = storeState.saveScript.shift();
      if (scripted !== undefined) {
        return scripted.release.then(() => {
          if (scripted.error !== null) throw scripted.error;
          storeState.payload = {
            pins: { ...payload.pins },
            ...(payload.pqPins === undefined
              ? {}
              : { pqPins: { ...payload.pqPins } }),
          };
        });
      }
      const error = storeState.saveError;
      if (error !== null) return Promise.reject(error);
      storeState.payload = {
        pins: { ...payload.pins },
        ...(payload.pqPins === undefined
          ? {}
          : { pqPins: { ...payload.pqPins } }),
      };
      return Promise.resolve();
    },
  }),
}));

function item(
  publicKey: string,
  pqPublicKey: string | null | undefined,
): HostListItem {
  return itemForHost("host-1", publicKey, pqPublicKey);
}

function itemForHost(
  hostId: string,
  publicKey: string,
  pqPublicKey: string | null | undefined,
): HostListItem {
  return {
    ...(pqPublicKey === undefined ? {} : { pqPublicKey }),
    hostId,
    displayName: null,
    platform: "Ubuntu",
    kind: "personal",
    publicKey,
    createdAt: "2026-07-01T12:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.4.2",
      lastSeenAt: "2026-07-03T11:59:50.000Z",
    },
    updatePolicy: "manual",
  };
}

beforeEach(() => {
  storeState.payload = { pins: {} };
  storeState.rawFile = null;
  storeState.loadGate = null;
  storeState.saveError = null;
  storeState.saveScript = [];
  storeState.saveStarts = 0;
  storeState.saveStartWaiters = [];
  pinArrivals.hosts = [];
  pinArrivals.waiters = [];
  installDesktopHostKeyPins();
});

afterEach(() => {
  clearHostKeyPinStore();
  setHostKeyPinMismatchEmitter(() => undefined);
});

describe("desktop host key pins", () => {
  it("persists the first key it sees", async () => {
    await applyHostKeyPins([item("pk-1", undefined)]);
    expect(storeState.payload.pins).toEqual({ "host-1": "pk-1" });
  });

  it("reports a first-sight pin the disk refused, and stays unpinned for the retry", async () => {
    // A swallowed write logged a pin nothing persisted: `onPinWriteFailed`
    // never ran, and the mutated in-memory map made every later read look
    // pinned, so the retry the next registry read would perform could not
    // happen and the pin was simply gone after a restart. TOFU protection for
    // this host is the whole of what that costs.
    storeState.saveError = new Error("EROFS: read-only file system");

    // Still admitted - nothing is pinned, so nothing disagrees.
    expect(await applyHostKeyPins([item("pk-1", undefined)])).toHaveLength(1);
    expect(storeState.payload.pins).toEqual({});

    // And the next read tries the write again rather than reading a pin that
    // only ever existed in memory.
    storeState.saveError = null;
    expect(await applyHostKeyPins([item("pk-1", undefined)])).toHaveLength(1);
    expect(storeState.payload.pins).toEqual({ "host-1": "pk-1" });
  });

  it("fans a changed key out to the renderer surface, not just the log", async () => {
    const surfaced: HostKeyPinMismatch[] = [];
    setHostKeyPinMismatchEmitter((entry) => surfaced.push(entry));

    await applyHostKeyPins([item("pk-1", undefined)]);
    const admitted = await applyHostKeyPins([item("pk-IMPOSTER", undefined)]);

    expect(admitted).toEqual([]);
    expect(surfaced).toHaveLength(1);
    const entry = surfaced[0];
    if (entry === undefined) throw new Error("expected one mismatch");
    expect(entry.hostId).toBe("host-1");
    expect(entry.pinnedKey).toBe("pk-1");
    expect(entry.offeredKey).toBe("pk-IMPOSTER");
    // The one honest recovery there is, carried to whoever renders it.
    expect(entry.pinLocation).toContain("host-key-pins.json");
    expect(entry.remedy).toContain(entry.pinLocation);
    // Structured-clone-safe: the typed error never crosses the boundary.
    expect(JSON.parse(JSON.stringify(entry))).toEqual(entry);
    // And the pin is untouched.
    expect(storeState.payload.pins).toEqual({ "host-1": "pk-1" });
  });

  it("R3-9: two hosts' first-sight pins started before either load settles both survive", async () => {
    // RULE: the load is memoised on the PROMISE, not on its settled result -
    // two first-sight pins racing the same cold load must not let the second
    // write clobber the first. Before the fix, both saw an empty map and the
    // second save dropped the first pin.
    let releaseLoad: () => void = () => undefined;
    storeState.loadGate = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });

    const first = applyHostKeyPins([itemForHost("host-1", "pk-1", undefined)]);
    const second = applyHostKeyPins([itemForHost("host-2", "pk-2", undefined)]);
    // Both are in flight, blocked on the same unsettled load, before either
    // is allowed to proceed.
    releaseLoad();
    await Promise.all([first, second]);

    expect(storeState.payload.pins).toEqual({
      "host-1": "pk-1",
      "host-2": "pk-2",
    });
  });

  it("R3-10: two concurrent first-sight pins for the SAME host pin exactly one key and refuse the other", async () => {
    // RULE: the enrolment race this pin exists to make one-shot must not be
    // winnable twice. Before the fix both reads saw an unpinned host and the
    // later `pin` overwrote the earlier key, so a raced impostor was trusted.
    const surfaced: HostKeyPinMismatch[] = [];
    setHostKeyPinMismatchEmitter((entry) => surfaced.push(entry));
    let releaseLoad: () => void = () => undefined;
    storeState.loadGate = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });

    const first = applyHostKeyPins([item("pk-REAL", undefined)]);
    const second = applyHostKeyPins([item("pk-IMPOSTER", undefined)]);
    releaseLoad();
    const admitted = (await Promise.all([first, second])).flat();

    expect(admitted).toHaveLength(1);
    const winner = admitted[0];
    if (winner === undefined) throw new Error("expected one admitted host");
    expect(storeState.payload.pins).toEqual({ "host-1": winner.publicKey });
    expect(surfaced).toHaveLength(1);
    const refusal = surfaced[0];
    if (refusal === undefined) throw new Error("expected one refusal");
    expect(refusal.pinnedKey).toBe(winner.publicKey);
    expect(refusal.offeredKey).not.toBe(winner.publicKey);
  });
});

/** A remembered K and the S it was learned under. */
function remembered(
  publicKey: string,
  pqPublicKey: string,
): { publicKey: string; pqPublicKey: string } {
  return { publicKey, pqPublicKey };
}

describe("desktop host post-quantum key pins", () => {
  it("persists K on first sight beside S", async () => {
    await applyHostKeyPins([item("pk-1", pqKeyWire("pq-1"))]);
    expect(storeState.payload.pins).toEqual({ "host-1": "pk-1" });
    expect(storeState.payload.pqPins).toEqual({
      "host-1": remembered("pk-1", pqKeyWire("pq-1")),
    });
  });

  it("loads a pins file written before pqPins existed and still pins K later", async () => {
    storeState.rawFile = { pins: { "host-1": "pk-1" } };

    expect(await applyHostKeyPins([item("pk-1", undefined)])).toHaveLength(1);
    expect(
      await applyHostKeyPins([item("pk-1", pqKeyWire("pq-1"))]),
    ).toHaveLength(1);
    expect(storeState.payload.pqPins).toEqual({
      "host-1": remembered("pk-1", pqKeyWire("pq-1")),
    });
  });

  it("reads a persisted K back across a restart: a different K is refused, and a row with no K keeps the pinned K, is admitted with it, and raises nothing", async () => {
    storeState.rawFile = {
      pins: { "host-1": "pk-1" },
      pqPins: { "host-1": remembered("pk-1", pqKeyWire("pq-1")) },
    };
    const surfaced: HostKeyPinMismatch[] = [];
    setHostKeyPinMismatchEmitter((entry) => surfaced.push(entry));

    expect(
      await applyHostKeyPins([item("pk-1", pqKeyWire("pq-1"))]),
    ).toHaveLength(1);
    expect(
      await applyHostKeyPins([item("pk-1", pqKeyWire("pq-OTHER"))]),
    ).toEqual([]);
    const absent = await applyHostKeyPins([item("pk-1", undefined)]);
    const nulled = await applyHostKeyPins([item("pk-1", null)]);

    expect(absent.map((host) => host.pqPublicKey)).toEqual([pqKeyWire("pq-1")]);
    expect(nulled.map((host) => host.pqPublicKey)).toEqual([pqKeyWire("pq-1")]);
    expect(surfaced).toHaveLength(1);
    expect(surfaced[0]?.hostId).toBe("host-1");
    expect(storeState.payload.pqPins).toBeUndefined();
  });

  it("after a re-enrolment, removing only the S pin discards the stale K with it: one read pins the new S and K, with no second changed-key refusal", async () => {
    storeState.rawFile = {
      pins: {},
      pqPins: { "host-1": remembered("pk-OLD", pqKeyWire("pq-OLD")) },
    };
    const surfaced: HostKeyPinMismatch[] = [];
    setHostKeyPinMismatchEmitter((entry) => surfaced.push(entry));

    expect(
      await applyHostKeyPins([item("pk-NEW", pqKeyWire("pq-NEW"))]),
    ).toHaveLength(1);

    expect(surfaced).toEqual([]);
    expect(storeState.payload.pins).toEqual({ "host-1": "pk-NEW" });
    expect(storeState.payload.pqPins).toEqual({
      "host-1": remembered("pk-NEW", pqKeyWire("pq-NEW")),
    });
  });

  it("a newly created S pin does not discard another host's K pin", async () => {
    storeState.rawFile = {
      pins: { "host-2": "pk-2" },
      pqPins: {
        "host-1": remembered("pk-OLD", pqKeyWire("pq-OLD")),
        "host-2": remembered("pk-2", pqKeyWire("pq-2")),
      },
    };
    await applyHostKeyPins([item("pk-NEW", pqKeyWire("pq-NEW"))]);

    expect(storeState.payload.pqPins).toEqual({
      "host-1": remembered("pk-NEW", pqKeyWire("pq-NEW")),
      "host-2": remembered("pk-2", pqKeyWire("pq-2")),
    });
  });

  it("reports a K pin the disk refused, admits the host and retries", async () => {
    storeState.saveError = new Error("EROFS: read-only file system");
    expect(
      await applyHostKeyPins([item("pk-1", pqKeyWire("pq-1"))]),
    ).toHaveLength(1);

    storeState.saveError = null;
    expect(
      await applyHostKeyPins([item("pk-1", pqKeyWire("pq-1"))]),
    ).toHaveLength(1);
    expect(storeState.payload.pqPins).toEqual({
      "host-1": remembered("pk-1", pqKeyWire("pq-1")),
    });
  });

  it("retries a K write the disk refused when a later answer carries no K, dials with the held K, and persists it", async () => {
    storeState.saveError = new Error("EROFS: read-only file system");
    expect(
      await applyHostKeyPins([item("pk-1", pqKeyWire("pq-1"))]),
    ).toHaveLength(1);

    storeState.saveError = null;
    const kept = await applyHostKeyPins([item("pk-1", null)]);

    expect(kept.map((host) => host.pqPublicKey)).toEqual([pqKeyWire("pq-1")]);
    expect(storeState.payload.pqPins).toEqual({
      "host-1": remembered("pk-1", pqKeyWire("pq-1")),
    });
  });

  it("two reads that share a first S write which then fails: both rows are admitted with the validated K, nothing is on disk, and the retry persists both keys", async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    storeState.saveScript = [
      { release: held, error: new Error("EROFS: read-only file system") },
    ];

    const first = applyHostKeyPins([item("pk-1", pqKeyWire("pq-1"))]);
    const second = applyHostKeyPins([item("pk-1", pqKeyWire("pq-1"))]);
    await saveStarted(1);
    release();

    expect((await first).map((host) => host.pqPublicKey)).toEqual([
      pqKeyWire("pq-1"),
    ]);
    expect((await second).map((host) => host.pqPublicKey)).toEqual([
      pqKeyWire("pq-1"),
    ]);
    expect(storeState.payload.pins).toEqual({});
    expect(storeState.payload.pqPins).toBeUndefined();

    const kept = await applyHostKeyPins([item("pk-1", pqKeyWire("pq-1"))]);

    expect(kept.map((host) => host.pqPublicKey)).toEqual([pqKeyWire("pq-1")]);
    expect(storeState.payload.pins).toEqual({ "host-1": "pk-1" });
    expect(storeState.payload.pqPins).toEqual({
      "host-1": remembered("pk-1", pqKeyWire("pq-1")),
    });
  });

  it("a later host's failed first write cannot leave its pin on disk through an earlier host's successful save", async () => {
    let releaseA = (): void => undefined;
    let releaseB = (): void => undefined;
    storeState.saveScript = [
      {
        release: new Promise<void>((resolve) => {
          releaseA = resolve;
        }),
        error: null,
      },
      {
        release: new Promise<void>((resolve) => {
          releaseB = resolve;
        }),
        error: new Error("EROFS: read-only file system"),
      },
    ];

    // Both reads start while the store's load is held open, so A and B are both
    // parked at the store before either can claim anything; releasing the load
    // lets them proceed in the order they arrived, A first.
    let releaseLoad = (): void => undefined;
    storeState.loadGate = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    const a = applyHostKeyPins([itemForHost("host-A", "pk-A", undefined)]);
    const b = applyHostKeyPins([itemForHost("host-B", "pk-B", undefined)]);
    releaseLoad();
    // A's strict save is in flight, held open, and B has reached its own
    // first-sight pin - the overlap this case exists for - before A is let go.
    // B's save is not awaited: correct serialisation holds it behind A's.
    await saveStarted(1);
    await pinRequested("host-B");
    releaseA();
    await saveStarted(2);
    releaseB();
    await Promise.all([a, b]);

    expect(storeState.payload.pins).toEqual({ "host-A": "pk-A" });
  });

  it("K-only recovery: with the S pin removed, the same S arriving with a new K clears the old K and pins the new one in a single read", async () => {
    storeState.rawFile = {
      pins: {},
      pqPins: { "host-1": remembered("pk-1", pqKeyWire("pq-OLD")) },
    };
    const surfaced: HostKeyPinMismatch[] = [];
    setHostKeyPinMismatchEmitter((entry) => surfaced.push(entry));

    expect(
      await applyHostKeyPins([item("pk-1", pqKeyWire("pq-NEW"))]),
    ).toHaveLength(1);

    expect(surfaced).toEqual([]);
    expect(storeState.payload.pins).toEqual({ "host-1": "pk-1" });
    expect(storeState.payload.pqPins).toEqual({
      "host-1": remembered("pk-1", pqKeyWire("pq-NEW")),
    });
  });

  it("a K replacement whose save fails leaves the old entry in place and the disk untouched, and the retry replaces it", async () => {
    storeState.rawFile = {
      pins: { "host-1": "pk-S2" },
      pqPins: { "host-1": remembered("pk-S1", pqKeyWire("pq-UNDER-S1")) },
    };
    const surfaced: HostKeyPinMismatch[] = [];
    setHostKeyPinMismatchEmitter((entry) => surfaced.push(entry));
    storeState.saveError = new Error("EROFS: read-only file system");

    // Admitted: a write failure is not a mismatch.
    expect(
      await applyHostKeyPins([item("pk-S2", pqKeyWire("pq-UNDER-S2"))]),
    ).toHaveLength(1);
    expect(surfaced).toEqual([]);
    expect(storeState.payload.pqPins).toBeUndefined();

    // Nothing from the failed attempt was kept: the retry still sees the old
    // entry as another S's, replaces it, and persists.
    storeState.saveError = null;
    expect(
      await applyHostKeyPins([item("pk-S2", pqKeyWire("pq-UNDER-S2"))]),
    ).toHaveLength(1);
    expect(surfaced).toEqual([]);
    expect(storeState.payload.pqPins).toEqual({
      "host-1": remembered("pk-S2", pqKeyWire("pq-UNDER-S2")),
    });
  });

  it("ignores a K learned under another S: once the new S is remembered the new K pins on first sight with no refusal, and a missing-K row is no lost key", async () => {
    storeState.rawFile = {
      pins: { "host-1": "pk-S2" },
      pqPins: { "host-1": remembered("pk-S1", pqKeyWire("pq-UNDER-S1")) },
    };
    const surfaced: HostKeyPinMismatch[] = [];
    setHostKeyPinMismatchEmitter((entry) => surfaced.push(entry));

    expect(await applyHostKeyPins([item("pk-S2", undefined)])).toHaveLength(1);
    expect(
      await applyHostKeyPins([item("pk-S2", pqKeyWire("pq-UNDER-S2"))]),
    ).toHaveLength(1);

    expect(surfaced).toEqual([]);
    expect(storeState.payload.pqPins).toEqual({
      "host-1": remembered("pk-S2", pqKeyWire("pq-UNDER-S2")),
    });
  });
});
