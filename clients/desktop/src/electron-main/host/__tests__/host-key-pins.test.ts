import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { createRemoteHostTransport } from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { NOISE_V1_MESSAGE0_BYTES } from "@traycer/protocol/crypto/noise";
import { defineVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { defineVersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import { watch } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { FileTokenStore } from "../../auth/file-token-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostKeyPinMismatch } from "../../../ipc-contracts/platform-types";
import {
  applyHostKeyPins,
  applyHostKeyPinsGuarded,
  acceptHostPqKeyForDial,
  clearHostKeyPinStore,
  holdHostPqKeyDigest,
  observeHostPqKey,
  resolveHeldHostPqKey,
  type HostKeyPinStore,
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
  synchronousSaveError: Error | null;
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
  synchronousSaveError: null,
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
  store: null as HostKeyPinStore | null,
  beforePq: null as ((hostId: string) => Promise<void>) | null,
  pqQueued: null as (() => void) | null,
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
      ) => {
        pinArrivals.store = pinning.store;
        actual.installHostKeyPinStore({
          ...pinning,
          store: {
            ...pinning.store,
            pinPq: async (
              hostId,
              publicKey,
              key,
              isCurrent,
              claim,
              committed,
            ) => {
              if (pinArrivals.beforePq === null)
                return pinning.store.pinPq(
                  hostId,
                  publicKey,
                  key,
                  isCurrent,
                  claim,
                  committed,
                );
              await pinArrivals.beforePq(hostId);
              const result = pinning.store.pinPq(
                hostId,
                publicKey,
                key,
                isCurrent,
                claim,
                committed,
              );
              // Both calls await the same loaded store. This probe reaches its
              // prequeue guard after pinPq has enqueued behind the blocked save.
              await pinning.store.pin(hostId, publicKey, () => {
                pinArrivals.pqQueued?.();
                return false;
              });
              return result;
            },
            pin: (hostId, publicKey, isCurrent) => {
              pinArrivals.hosts.push(hostId);
              for (const waiter of pinArrivals.waiters) {
                if (waiter.hostId === hostId) waiter.resolve();
              }
              return pinning.store.pin(hostId, publicKey, isCurrent);
            },
          },
        });
      },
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

const credentialsFixture = vi.hoisted(() => ({ path: "" }));

vi.mock("@traycer/protocol/config/paths", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@traycer/protocol/config/paths")>();
  return {
    ...actual,
    cliCredentialsPath: (environment: string): string =>
      environment === "delayed-pin-publication"
        ? credentialsFixture.path
        : actual.cliCredentialsPath(environment),
  };
});

const buildFloor = vi.hoisted(() => ({ enabled: true }));

vi.mock(
  "@traycer/protocol/host/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer/protocol/host/minimum-host-version")
      >();
    return {
      ...actual,
      get APP_BUILD_PQ_FLOOR() {
        return buildFloor.enabled;
      },
    };
  },
);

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
      if (storeState.synchronousSaveError !== null)
        throw storeState.synchronousSaveError;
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
  storeState.synchronousSaveError = null;
  pinArrivals.beforePq = null;
  pinArrivals.pqQueued = null;
  storeState.saveScript = [];
  storeState.saveStarts = 0;
  storeState.saveStartWaiters = [];
  pinArrivals.hosts = [];
  pinArrivals.waiters = [];
  installDesktopHostKeyPins();
});

afterEach(() => {
  pinArrivals.store = null;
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

  it("two reads admit the validated K across failed S writes, then persist both keys when disk recovers", async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    storeState.saveScript = [
      { release: held, error: new Error("EROFS: read-only file system") },
    ];

    storeState.saveError = new Error("EROFS: read-only file system");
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
    expect(storeState.saveStarts).toBe(2);

    storeState.saveError = null;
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

  it("lets a current follower claim S after skipping a queued retired claim", async () => {
    const store = pinArrivals.store;
    if (store === null) throw new Error("desktop pin store was not installed");
    const gate = Promise.withResolvers<void>();
    storeState.saveScript = [{ release: gate.promise, error: null }];
    const blocker = applyHostKeyPins([
      itemForHost("blocker", "pk-blocker", null),
    ]);
    await saveStarted(1);
    const queued = Promise.withResolvers<void>();
    let current = true;
    const stale = store.pin("remote", "pk-stale", () => {
      if (current) queued.resolve();
      return current;
    });
    await queued.promise;
    const joined = Promise.withResolvers<void>();
    const live = store.pin("remote", "pk-live", () => {
      joined.resolve();
      return true;
    });
    await joined.promise;
    current = false;
    gate.resolve();
    await blocker;

    expect(await stale).toBeNull();
    expect(await live).toBe("pk-live");
    expect(storeState.payload.pins).toEqual({
      blocker: "pk-blocker",
      remote: "pk-live",
    });
  });

  it.each(["sign-in", "dial", "digest"] as const)(
    "rechecks %s at the queued PQ claim before reserving or persisting the listing key",
    async (losesTo) => {
      const publicKey = staticKeyHex("queued-pq");
      const offered = pqKeyWire("queued-pq");
      const liveKey = pqKeyWire("dial-winner");
      storeState.payload = { pins: { remote: publicKey } };
      const gate = Promise.withResolvers<void>();
      const queued = Promise.withResolvers<void>();
      const surfaced: HostKeyPinMismatch[] = [];
      setHostKeyPinMismatchEmitter((entry) => surfaced.push(entry));
      let blocker: Promise<readonly HostListItem[]> | null = null;
      pinArrivals.beforePq = async () => {
        storeState.saveScript = [{ release: gate.promise, error: null }];
        blocker = applyHostKeyPins([
          itemForHost("blocker", "pk-blocker", null),
        ]);
        await saveStarted(1);
      };
      pinArrivals.pqQueued = queued.resolve;
      let current = true;
      const read = applyHostKeyPinsGuarded(
        [itemForHost("remote", publicKey, offered)],
        () => current,
      );
      try {
        await queued.promise;
        expect(resolveHeldHostPqKey("remote", publicKey, null)).toBeNull();
        switch (losesTo) {
          case "sign-in":
            current = false;
            break;
          case "dial":
            expect(acceptHostPqKeyForDial("remote", publicKey, liveKey)).toBe(
              true,
            );
            break;
          case "digest":
            holdHostPqKeyDigest("remote", publicKey, new Uint8Array(32));
            break;
        }
      } finally {
        pinArrivals.beforePq = null;
        gate.resolve();
      }
      await blocker;
      const admitted = await read;
      admitted.notify();
      expect(admitted.hosts.map((row) => row.hostId)).toEqual(
        losesTo === "digest" ? ["remote"] : [],
      );
      expect(storeState.payload.pqPins ?? {}).toEqual({});
      expect(resolveHeldHostPqKey("remote", publicKey, null)).toBe(
        losesTo === "dial" ? liveKey : null,
      );
      expect(surfaced.map((entry) => entry.hostId)).toEqual(
        losesTo === "dial" ? ["remote"] : [],
      );
      if (losesTo === "dial") {
        const [keyless] = await applyHostKeyPins([
          itemForHost("remote", publicKey, null),
        ]);
        expect(keyless?.pqPublicKey).toBe(liveKey);
      }
    },
  );

  it("lets the live projection claim after a successor is written, then drops an unclaimed write when the successor publishes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "delayed-pin-publication-"));
    credentialsFixture.path = join(directory, "credentials");
    const tokens = new FileTokenStore({
      environment: "delayed-pin-publication",
      authnBaseUrl: "https://auth.example",
      watchImpl: (path) => watch(path, () => undefined),
    });
    const session = new DesktopAuthSession();
    const firstSave = Promise.withResolvers<void>();
    const secondAtStore = Promise.withResolvers<void>();
    const secondAdmission = Promise.withResolvers<void>();
    const queued = Promise.withResolvers<void>();
    const firstS = staticKeyHex("publication-first");
    const firstK = pqKeyWire("publication-first");
    const relay = new FakeRelayHost();
    const secondS = Buffer.from(relay.hostStaticPublicKey).toString("hex");
    const secondK = pqKeyWire("publication-second");
    storeState.payload = {
      pins: { first: firstS, second: secondS, mismatch: "known-static" },
    };
    const mismatches: HostKeyPinMismatch[] = [];
    setHostKeyPinMismatchEmitter((entry) => mismatches.push(entry));
    const user = { id: "user", email: "user@example.com", name: "User" };
    const publish = async (token: string): Promise<void> => {
      const snapshot = {
        status: "signed-in" as const,
        token,
        profile: { userId: user.id, userName: user.name, email: user.email },
        credentialVersion: 0,
      };
      const generation = session.beginCredentialSet(snapshot);
      expect(
        await tokens.acceptVerifiedSignIn(token, () =>
          session.setVerified(snapshot, generation) ? 1 : null,
        ),
      ).toBe(1);
    };
    try {
      await tokens.signIn({ token: "live-a", refreshToken: "refresh-a" }, user);
      await publish("live-a");
      const a = session.get();
      const isCurrent = (): boolean => session.get() === a;
      await tokens.signIn(
        { token: "pending-b", refreshToken: "refresh-b" },
        user,
      );
      expect(
        JSON.parse(await readFile(credentialsFixture.path, "utf8")),
      ).toMatchObject({ token: "pending-b" });
      expect(await tokens.get()).toMatchObject({ token: "pending-b" });
      expect(session.get()).toBe(a);

      pinArrivals.beforePq = async (hostId) => {
        if (hostId !== "second") return;
        secondAtStore.resolve();
        await secondAdmission.promise;
        pinArrivals.pqQueued = queued.resolve;
      };
      storeState.saveScript = [{ release: firstSave.promise, error: null }];
      const stale = applyHostKeyPinsGuarded(
        [
          itemForHost("mismatch", "offered-static", null),
          itemForHost("second", secondS, secondK),
        ],
        isCurrent,
      );
      // The second row reads PQ before the first claim blocks disk I/O.
      await secondAtStore.promise;
      const live = applyHostKeyPinsGuarded(
        [itemForHost("first", firstS, firstK)],
        isCurrent,
      );
      await saveStarted(1);
      expect(resolveHeldHostPqKey("first", firstS, null)).toBe(firstK);

      secondAdmission.resolve();
      await queued.promise;
      await publish("pending-b");
      expect(session.get().token).toBe("pending-b");
      firstSave.resolve();
      const results = await Promise.all([live, stale]);
      for (const result of results) {
        result.notify();
        expect(result.hosts).toEqual([]);
      }
      expect(mismatches).toEqual([]);
      expect(storeState.payload.pqPins).toEqual({
        first: remembered(firstS, firstK),
      });
      expect(resolveHeldHostPqKey("second", secondS, null)).toBeNull();
      pinArrivals.beforePq = null;
      const [successor] = await applyHostKeyPins([
        itemForHost("second", secondS, null),
      ]);
      if (successor === undefined || successor.pqPublicKey === undefined)
        throw new Error("expected the successor's admitted registry row");
      expect(successor.pqPublicKey).toBeNull();

      const active = session.get();
      if (active.token === null || active.profile === null)
        throw new Error("expected the committed successor sign-in");
      const lease = new MutableBearerLease(active.token, active.profile.userId);
      const grantBearers: Array<string | null> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>((input, init) => {
          if (!new URL(String(input)).pathname.endsWith("/attach-grant")) {
            return Promise.resolve(Response.json({}, { status: 404 }));
          }
          grantBearers.push(new Headers(init?.headers).get("authorization"));
          return Promise.resolve(
            Response.json({
              grant: "successor-relay-grant",
              role: "client",
              expires_in: 3_600,
              session_grant: "successor-host-token",
              session_grant_expires_in: 3_600,
            }),
          );
        }),
      );
      buildFloor.enabled = false;
      const transport = createRemoteHostTransport({
        hostId: successor.hostId,
        userId: active.profile.userId,
        relayAttachUrl: "wss://relay.invalid/attach",
        authnBaseUrl: "https://auth.example",
        hostPublicKey: successor.publicKey,
        hostPqPublicKey: successor.pqPublicKey,
        onHostPqKeyDigest: holdHostPqKeyDigest.bind(
          null,
          successor.hostId,
          successor.publicKey,
        ),
        bearer: () => lease,
        cloudAuthorized: () => session.get() === active,
        hostTokens: createHostTokenSource({
          persistence: createMemoryHostTokenPersistence(),
          mint: () => Promise.resolve({ kind: "no-sign-in" }),
          signIn: () => lease.getBearerToken(),
          now: Date.now,
        }),
        opensReleasedWay: () => false,
        confirmRowBeforeSignIn: null,
        door: null,
        showsNobodySignedIn: false,
        onState: () => undefined,
        auth: null,
        clock: null,
        rpcRegistry: defineVersionedRpcRegistry({}),
        streamRegistry: defineVersionedStreamRpcRegistry({}),
        webSocketFactory: relay.factory,
        requestId: () => "successor-dial",
        evidence: NO_TRANSPORT_EVIDENCE,
        clientIdentity: TEST_CLIENT_IDENTITY,
        proactiveWakeEligible: false,
      });
      if (transport === null) throw new Error("expected a successor transport");
      try {
        transport.session.start();
        await vi.waitFor(() =>
          expect(relay.firstMessageLengths).toEqual([NOISE_V1_MESSAGE0_BYTES]),
        );
        expect(relay.attachGrants).toEqual(["successor-relay-grant"]);
        expect(grantBearers).toEqual([`Bearer ${active.token}`]);
      } finally {
        transport.session.close();
      }
    } finally {
      retireAllRemoteSessions();
      buildFloor.enabled = true;
      vi.unstubAllGlobals();
      secondAdmission.resolve();
      firstSave.resolve();
      tokens.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(["save succeeds", "save rejects", "save throws"] as const)(
    "delivers the first-key observation after the durable claim when the %s",
    async (outcome) => {
      const publicKey = staticKeyHex("committed-pq");
      const key = pqKeyWire("committed-pq");
      storeState.payload = { pins: { remote: publicKey } };
      const gate = Promise.withResolvers<void>();
      const failure = new Error("EROFS");
      if (outcome === "save throws") storeState.synchronousSaveError = failure;
      else
        storeState.saveScript = [
          {
            release: gate.promise,
            error: outcome === "save rejects" ? failure : null,
          },
        ];
      const observations: Array<{ saveStarts: number; key: string | null }> =
        [];
      const surfaced: HostKeyPinMismatch[] = [];
      setHostKeyPinMismatchEmitter((entry) => surfaced.push(entry));
      let current = true;
      const stop = observeHostPqKey((hostId, publicKey) => {
        observations.push({
          saveStarts: storeState.saveStarts,
          key: resolveHeldHostPqKey(hostId, publicKey, null),
        });
        holdHostPqKeyDigest(hostId, publicKey, new Uint8Array(32));
        current = false;
      });
      const read = applyHostKeyPinsGuarded(
        [itemForHost("remote", publicKey, key)],
        () => current,
      );
      try {
        await saveStarted(1);
        expect(observations).toEqual([{ saveStarts: 1, key }]);
        expect(storeState.payload.pqPins).toBeUndefined();
      } finally {
        gate.resolve();
        stop();
      }
      const admitted = await read;
      admitted.notify();
      expect(admitted.hosts).toEqual([]);
      expect(surfaced).toEqual([]);
      expect(storeState.payload.pqPins ?? {}).toEqual(
        outcome === "save succeeds"
          ? { remote: remembered(publicKey, key) }
          : {},
      );
    },
  );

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
