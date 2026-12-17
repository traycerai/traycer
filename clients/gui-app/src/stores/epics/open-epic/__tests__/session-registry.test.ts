import * as Y from "yjs";
import { createMainBridgeEndpoint } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import { createFakeBridgePair } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { stubMainCallHandlers } from "@traycer-clients/shared/replica-runtime/worker/test-support/stub-main-call-handlers";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { INERT_ROOT_STATE_PORT } from "@/stores/epics/open-epic/test-support/root-state-port-fixture";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { CommandRecord } from "@traycer-clients/shared/replica-runtime";
import {
  publishAgentActivity,
  resetAgentActivity,
} from "@/__tests__/agent-activity-harness";
import {
  __resetAgentActivityStoreForTests,
  __setHostAgentActivityStateForTests,
  __setAgentActivityPlaneAnsweringForTests,
  __setHostAgentActivityHealthForTests,
  TEST_LOCAL_ACTIVITY_HOST_ID,
} from "@/stores/agent-activity-store";
import {
  OpenEpicSessionRegistry,
  trackEpicSessionHandleLiveness,
  trackEpicSessionTransportCloseAttribution,
  type EpicSessionTransportCloseTrigger,
} from "@/stores/epics/open-epic/session-registry";
import {
  createOpenEpicStore,
  type EpicRuntimeBinding,
  type EpicStreamClientFactory,
} from "@/stores/epics/open-epic/store";
import { createProcessBackedAccountingPort } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import type { EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { appLogger } from "@/lib/logger";
import {
  DESKTOP_RETENTION_PROFILE,
  setRetentionProfile,
} from "@/stores/replica-memory/retention-profile";
import { createManagedDataByteBudget } from "@/stores/replica-memory/managed-data-byte-budget";
import { createArtifactInDocForTests } from "@/stores/epics/open-epic/__tests__/projection-helpers-test-shims";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

// ── No-op stream-client factory ───────────────────────────────────────────────
// Honestly-typed, zero-implementation factory. No snapshots arrive - the
// registry no longer reads `handle.isClean()` for its cap decision (see
// `holdsNothingToLose` in the production module); it reads `store.subscribe()`
// and the store's own `isDirty` / `unsyncedQueueSize` / `writeCommands`
// fields, plus `dispose()`.

const noopStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

// ── TestHandle ────────────────────────────────────────────────────────────────
// Wraps a real OpenedStoreForTest so the registry tests can:
//   - observe dispose() calls via the `disposed` flag
//   - fire store subscribers via notify() to exercise auto-prune
//
// Eviction no longer reads `isClean()` (see `holdsNothingToLose` in the
// production module), so "clean" / "dirty" are driven on the real store via
// `base.store.setState(...)` rather than through a fake override. The second
// constructor argument sets `isDirty` at build time as the simplest way to
// make a handle non-evictable; a test that needs a more specific reason (a
// nonzero `unsyncedQueueSize`, a pending `writeCommands` entry, a
// `hostTransportStatus`) sets it explicitly afterward through `th.handle.store`.

interface TestHandle {
  readonly handle: OpenedStoreForTest;
  disposed: boolean;
  notify: () => void;
}

function buildTestHandle(id: string, dirty: boolean): TestHandle {
  const base = openStoreForTest({
    epicId: id,
    userId: null,
    // The factories go to the COMPOSITION now: the store stopped
    // constructing a runtime, so a `streamClientFactory` has nowhere
    // else to go.
    factories: {
      streamClientFactory: noopStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });

  let disposed = false;
  const realDispose = base.dispose.bind(base);

  // Wrap dispose to track calls.
  const testDispose = () => {
    disposed = true;
    realDispose();
  };

  const wrappedHandle: OpenedStoreForTest = {
    // SPREAD, rather than a member-by-member forward. The comment below has
    // always said every other member must be the harness's own; a spread is
    // that sentence as code, and a hand-written list is the same sentence as a
    // promise that expires the next time the interface grows a member - which
    // is how this line came to need editing at all.
    ...base,
    // Re-declared as getters ON TOP of the spread, because these three are the
    // members a spread would get WRONG rather than merely miss: the harness
    // declares them as getters precisely because a replica replacement swaps
    // the live `Y.Doc` and `Awareness`, and a spread freezes whichever pair
    // existed at wrap time. `store` follows them for the same reason.
    get doc() {
      return base.doc;
    },
    get awareness() {
      return base.awareness;
    },
    get store() {
      return base.store;
    },
    // The one member the wrapper actually exists to change.
    dispose: testDispose,
    hotArtifactRoomIdsForTests: () => [],
    ...INERT_ROOT_STATE_PORT,
  };

  // `isDirty` is the simplest lever on `holdsNothingToLose`: setting it makes
  // the session non-evictable regardless of queue size or write commands, and
  // leaving it false keeps the store's defaults (isDirty / unsyncedQueueSize /
  // writeCommands all empty), which is already evictable.
  if (dirty) {
    base.store.setState({ isDirty: true });
  }

  const testHandle: TestHandle = {
    handle: wrappedHandle,
    get disposed() {
      return disposed;
    },
    set disposed(value: boolean) {
      disposed = value;
    },
    // Fire the store's subscribers so the registry's auto-prune subscription
    // triggers, mirroring what production's store-update cycle does.
    // Spread to produce a new object reference so Zustand's equality check
    // treats this as a change and notifies all subscribers.
    notify: () => {
      base.store.setState({ ...base.store.getState() });
    },
  };

  return testHandle;
}

// Convenience: extract the OpenedStoreForTest from a TestHandle.
function h(t: TestHandle): OpenedStoreForTest {
  return t.handle;
}

// Overrides a built handle's `hostId` for a cross-host scenario. Every OTHER
// member - including `doc` / `awareness` / `store`, which `buildTestHandle`
// already wraps as getters because a replica replacement can swap them
// mid-life - stays LIVE-linked to `th`, the same way `buildTestHandle` stays
// live-linked to its own `base`: a plain `{...th.handle, hostId}` spread
// would freeze whichever values those getters returned at THIS call, not
// track them, and a plain `{...th}` would do the same to `disposed`, which
// `buildTestHandle` also declares as a getter/setter pair over a closure
// variable.
function withHostId(th: TestHandle, hostId: string): TestHandle {
  return {
    get disposed() {
      return th.disposed;
    },
    set disposed(value: boolean) {
      th.disposed = value;
    },
    notify: () => th.notify(),
    handle: {
      ...th.handle,
      hostId,
      get doc() {
        return th.handle.doc;
      },
      get awareness() {
        return th.handle.awareness;
      },
      get store() {
        return th.handle.store;
      },
    },
  };
}

// The cap's `epicIsBusy` guard fails CLOSED when the activity plane cannot
// vouch for "no agent is working": every epic reads busy until the plane
// answers. Puts the plane into the answering state before each test so the
// existing cap/prune fixtures (which never touch agent activity) exercise
// `holdsNothingToLose` rather than being blocked by a blind plane from the
// store's own "connecting" default. Tests that need the plane blind, or that
// mark agents working, override this afterward.
beforeEach(() => {
  __setAgentActivityPlaneAnsweringForTests();
});

afterEach(() => {
  workingByEpic.clear();
  resetAgentActivity();
});

// This block (and "cap eviction defers to the activity plane's own health"
// below it) drives every case through `acquire`, the non-mounted path with
// ZERO production callers today - kept rather than deleted or rewritten so
// `acquire`'s own contract stays pinned for the day a controller reaches for
// it deliberately. `acquireMounted` is "THE SEAM" production actually uses;
// its cap/eviction/warm-overflow twin of every case here lives further down,
// in "OpenEpicSessionRegistry (rebased onto acquireMounted + releaseMounted)"
// and its "cap eviction defers..." twin.
describe("OpenEpicSessionRegistry", () => {
  it("evicts the LRU clean entry when adding a sixth session", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles: TestHandle[] = [];
    for (let i = 0; i < 5; i += 1) {
      const th = buildTestHandle(`e${i}`, false);
      handles.push(th);
      registry.acquire(`e${i}`, () => h(th));
    }

    registry.get("e0");

    const th5 = buildTestHandle("e5", false);
    registry.acquire("e5", () => h(th5));

    expect(registry.size()).toBe(5);
    expect(handles[1].disposed).toBe(true);
    expect(registry.get("e5")).not.toBeNull();
  });

  it("does not prune mounted clean sessions until their provider unmounts", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const mountedA = buildTestHandle("mounted-a", false);
    const mountedB = buildTestHandle("mounted-b", false);

    registry.acquireMounted("mounted-a", () => h(mountedA));
    registry.acquireMounted("mounted-b", () => h(mountedB));

    expect(registry.size()).toBe(2);
    expect(mountedA.disposed).toBe(false);
    expect(mountedB.disposed).toBe(false);

    registry.releaseMounted("mounted-a");

    expect(registry.size()).toBe(1);
    expect(mountedA.disposed).toBe(true);
    expect(mountedB.disposed).toBe(false);
  });

  it("does not evict clean sessions with active agent work", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 2 });
    const active = buildTestHandle("active", false);
    const inactiveA = buildTestHandle("inactive-a", false);
    const inactiveB = buildTestHandle("inactive-b", false);

    markAgentWorking(active, "chat-active");
    registry.acquire("active", () => h(active));
    registry.acquire("inactive-a", () => h(inactiveA));
    registry.acquire("inactive-b", () => h(inactiveB));

    expect(registry.size()).toBe(2);
    expect(active.disposed).toBe(false);
    expect(inactiveA.disposed).toBe(true);
    expect(inactiveB.disposed).toBe(false);
    expect(registry.get("active")).not.toBeNull();
  });

  it("evicts a clean session whose agent has only background-only work", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 2 });
    const background = buildTestHandle("background", false);
    const inactiveA = buildTestHandle("inactive-a", false);
    const inactiveB = buildTestHandle("inactive-b", false);

    markAgentBackgroundOnly(background, "chat-shell");
    registry.acquire("background", () => h(background));
    registry.acquire("inactive-a", () => h(inactiveA));
    registry.acquire("inactive-b", () => h(inactiveB));

    expect(registry.size()).toBe(2);
    expect(background.disposed).toBe(true);
    expect(inactiveA.disposed).toBe(false);
    expect(inactiveB.disposed).toBe(false);
  });

  it("lets a clean session park while its agent has only background-only work, and refuses while a turn runs", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const th = buildTestHandle("e-bg", false);
    registry.acquire("e-bg", () => h(th));

    markAgentBackgroundOnly(th, "chat-shell");
    expect(registry.canPark("e-bg")).toBe(true);

    markAgentWorking(th, "chat-shell");
    expect(registry.canPark("e-bg")).toBe(false);
  });

  it("auto-prunes overflow when a turn ends and only background-only work remains", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const activeA = buildTestHandle("active-a", false);
    const activeB = buildTestHandle("active-b", false);

    markAgentWorking(activeA, "chat-a");
    markAgentWorking(activeB, "chat-b");
    registry.acquire("active-a", () => h(activeA));
    registry.acquire("active-b", () => h(activeB));
    expect(registry.size()).toBe(2);

    markAgentBackgroundOnly(activeA, "chat-a");

    expect(registry.size()).toBe(1);
    expect(activeA.disposed).toBe(true);
    expect(activeB.disposed).toBe(false);
  });

  it("auto-prunes overflow when active agent work clears", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const activeA = buildTestHandle("active-a", false);
    const activeB = buildTestHandle("active-b", false);

    markAgentWorking(activeA, "chat-a");
    markAgentWorking(activeB, "chat-b");
    registry.acquire("active-a", () => h(activeA));
    registry.acquire("active-b", () => h(activeB));

    expect(registry.size()).toBe(2);
    expect(activeA.disposed).toBe(false);
    expect(activeB.disposed).toBe(false);
    expect(registry.capExemptionTelemetry().current["agent-working"]).toBe(2);

    clearAgentWorking(activeA);

    expect(registry.size()).toBe(1);
    expect(activeA.disposed).toBe(true);
    expect(activeB.disposed).toBe(false);
    expect(registry.capExemptionTelemetry().current["agent-working"]).toBe(0);
  });

  it("does not evict dirty entries even when above the cap (soft-cap overflow)", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles: TestHandle[] = [];
    for (let i = 0; i < 5; i += 1) {
      const th = buildTestHandle(`e${i}`, true);
      handles.push(th);
      registry.acquire(`e${i}`, () => h(th));
    }

    const th5 = buildTestHandle("e5", true);
    registry.acquire("e5", () => h(th5));

    expect(registry.size()).toBe(6);
    for (const th of handles) {
      expect(th.disposed).toBe(false);
    }

    handles[0].handle.store.setState({ isDirty: false });
    registry.prune();
    expect(registry.size()).toBe(5);
    expect(handles[0].disposed).toBe(true);
  });

  it("evicts a clean, loaded, unmounted session whose transport is reconnecting", () => {
    // The transport is NOT part of the cap's data-loss gate
    // (`holdsNothingToLose` reads `isDirty` / `writeCommands` /
    // `unsyncedQueueSize` only) - a `reconnecting` transport on an otherwise
    // clean, loaded session must not block eviction, unlike the old
    // `isClean()`-based gate, which also required an OPEN transport and left
    // every reconnecting epic un-evictable forever (the field report this
    // change exists to fix).
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const reconnecting = buildTestHandle("e0", false);
    reconnecting.handle.store.setState({
      hostTransportStatus: "reconnecting",
      snapshotLoaded: true,
    });
    registry.acquire("e0", () => h(reconnecting));

    const handles: TestHandle[] = [reconnecting];
    for (let i = 1; i < 5; i += 1) {
      const th = buildTestHandle(`e${i}`, false);
      handles.push(th);
      registry.acquire(`e${i}`, () => h(th));
    }

    const th5 = buildTestHandle("e5", false);
    registry.acquire("e5", () => h(th5));

    expect(registry.size()).toBe(5);
    expect(reconnecting.disposed).toBe(true);
  });

  it("keeps a session on another host while the union is narrow, even with an open transport", () => {
    // The union is the SERVING host's answer, so a narrow one (no cloud link)
    // can prove an epic idle only for a session bound to THAT host - this
    // registry can hold sessions bound to others, with no OTHER way to check
    // them against it. This is the fix for the gap `epicIsBusy`'s first cut
    // left open and documented: an open transport used to make a session
    // evictable regardless of which host it was bound to, because the
    // plane's own map had no per-session host to compare against.
    // The file's `beforeEach` leaves the local test host answering with a
    // fleet-spanning union, which would cover every host; start from an
    // empty store so the only slice is the narrow serving host's.
    __resetAgentActivityStoreForTests();
    __setHostAgentActivityHealthForTests("host-serving", {
      connectionStatus: "open",
      servedBy: "local",
      stateFrameSeenThisEpoch: true,
      cloudSyncStatus: null,
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const elsewhere = withHostId(
      buildTestHandle("e0", false),
      "host-elsewhere",
    );
    registry.acquire("e0", () => h(elsewhere));
    const onServingHost: TestHandle[] = [];
    for (let i = 1; i < 5; i += 1) {
      const th = withHostId(buildTestHandle(`e${i}`, false), "host-serving");
      onServingHost.push(th);
      registry.acquire(`e${i}`, () => h(th));
    }
    registry.acquire("e5", () =>
      h(withHostId(buildTestHandle("e5", false), "host-serving")),
    );

    // `e0` is the LRU entry, but the walk SKIPS it (its host is outside the
    // union's reach) and evicts the next eligible LRU entry instead - the cap
    // stays enforced, just not against the one session it cannot vouch for.
    expect(elsewhere.disposed).toBe(false);
    expect(registry.size()).toBe(5);
    expect(onServingHost[0].disposed).toBe(true);
  });

  it("still evicts a session on the union's own serving host while the union stays narrow", () => {
    // The narrow-union arm is scoped to sessions on a DIFFERENT host. A
    // session on the host that built the union is exactly what the union
    // describes, open transport or not - holding those too would make the
    // cap inert for every install without a cloud link.
    // The file's `beforeEach` leaves the local test host answering with a
    // fleet-spanning union, which would cover every host; start from an
    // empty store so the only slice is the narrow serving host's.
    __resetAgentActivityStoreForTests();
    __setHostAgentActivityHealthForTests("host-serving", {
      connectionStatus: "open",
      servedBy: "local",
      stateFrameSeenThisEpoch: true,
      cloudSyncStatus: null,
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles: TestHandle[] = [];
    for (let i = 0; i < 5; i += 1) {
      const th = withHostId(buildTestHandle(`e${i}`, false), "host-serving");
      handles.push(th);
      registry.acquire(`e${i}`, () => h(th));
    }
    registry.acquire("e5", () =>
      h(withHostId(buildTestHandle("e5", false), "host-serving")),
    );

    expect(registry.size()).toBe(5);
    expect(handles[0].disposed).toBe(true);
  });

  it("keeps overflow while every session stays dirty and no subscription fires a clean state", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles: TestHandle[] = [];
    for (let i = 0; i < 6; i += 1) {
      const th = buildTestHandle(`e${i}`, true);
      handles.push(th);
      registry.acquire(`e${i}`, () => h(th));
    }

    expect(registry.size()).toBe(6);

    // Simulate subscription emits while every session remains dirty -
    // prune() must find no eligible candidate, so overflow persists.
    for (const th of handles) th.notify();

    expect(registry.size()).toBe(6);
    for (const th of handles) {
      expect(th.disposed).toBe(false);
    }
  });

  it("auto-prunes overflow when a dirty session later becomes clean (no new acquire)", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles: TestHandle[] = [];
    for (let i = 0; i < 6; i += 1) {
      const th = buildTestHandle(`e${i}`, true);
      handles.push(th);
      registry.acquire(`e${i}`, () => h(th));
    }

    expect(registry.size()).toBe(6);

    // Toggle the LRU session to clean and fire the store's subscriber so the
    // registry's acquire-time subscription triggers prune() and collapses overflow.
    handles[0].handle.store.setState({ isDirty: false });
    handles[0].notify();

    expect(registry.size()).toBe(5);
    expect(handles[0].disposed).toBe(true);
    for (let i = 1; i < 6; i += 1) {
      expect(handles[i].disposed).toBe(false);
    }
  });

  it("does not evict dirty queue-zero sessions during prune", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const dirty = buildTestHandle("dirty", true);
    const clean = buildTestHandle("clean", false);

    registry.acquire("dirty", () => h(dirty));
    registry.acquire("clean", () => h(clean));

    expect(registry.size()).toBe(1);
    expect(dirty.disposed).toBe(false);
    expect(clean.disposed).toBe(true);
    expect(registry.get("dirty")).not.toBeNull();
  });

  it("does not evict anything on subscription emit while already at or below the cap", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles: TestHandle[] = [];
    for (let i = 0; i < 3; i += 1) {
      const th = buildTestHandle(`e${i}`, false);
      handles.push(th);
      registry.acquire(`e${i}`, () => h(th));
    }

    for (const th of handles) th.notify();

    expect(registry.size()).toBe(3);
    for (const th of handles) {
      expect(th.disposed).toBe(false);
    }
  });

  it("release forcibly disposes regardless of cap or cleanliness", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const th = buildTestHandle("e0", true);
    registry.acquire("e0", () => h(th));
    registry.release("e0", "discard", null);
    expect(th.disposed).toBe(true);
    expect(registry.get("e0")).toBeNull();
  });

  it("does not evict a dirty session even while its transport is reconnecting", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const dirty = buildTestHandle("dirty", true);
    dirty.handle.store.setState({ hostTransportStatus: "reconnecting" });
    const clean = buildTestHandle("clean", false);

    registry.acquire("dirty", () => h(dirty));
    registry.acquire("clean", () => h(clean));

    expect(registry.size()).toBe(1);
    expect(dirty.disposed).toBe(false);
    expect(clean.disposed).toBe(true);
  });

  it("does not evict a session with a nonzero unsynced queue, even on a clean transport", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const queued = buildTestHandle("queued", false);
    queued.handle.store.setState({
      hostTransportStatus: "open",
      unsyncedQueueSize: 1,
    });
    const clean = buildTestHandle("clean", false);

    registry.acquire("queued", () => h(queued));
    registry.acquire("clean", () => h(clean));

    expect(registry.size()).toBe(1);
    expect(queued.disposed).toBe(false);
    expect(clean.disposed).toBe(true);
  });

  it("does not evict a session with a pending write command", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const pendingWrite = buildTestHandle("pending-write", false);
    const record: CommandRecord<EpicWriteCommandIntent> = {
      commandId: "cmd-1",
      intent: {
        kind: "update-epic-title",
        title: "New title",
        updatedAt: 0,
      },
      state: "pending",
      delivery: "queued",
      issuedAtMs: 0,
      attempts: 0,
      expectedEntityVersion: null,
      resolution: null,
    };
    pendingWrite.handle.store.setState({ writeCommands: [record] });
    const clean = buildTestHandle("clean", false);

    registry.acquire("pending-write", () => h(pendingWrite));
    registry.acquire("clean", () => h(clean));

    expect(registry.size()).toBe(1);
    expect(pendingWrite.disposed).toBe(false);
    expect(clean.disposed).toBe(true);
  });

  // A command the host has answered, or one dropped before dispatch, owes
  // nothing: it stays listed only until the person dismisses it. A command
  // still waiting on an answer, or one whose refusal the person has not
  // seen, is work the session would lose.
  it.each([
    {
      label: "committed",
      evicted: true,
      state: "committed",
      delivery: "settled",
      resolution: { kind: "committed", hostId: "pool", entityVersion: null },
    },
    {
      label: "abandoned",
      evicted: true,
      state: "abandoned",
      delivery: "settled",
      resolution: { kind: "abandoned" },
    },
    {
      label: "rejected",
      evicted: false,
      state: "rejected",
      delivery: "settled",
      resolution: {
        kind: "rejected",
        code: "conflict",
        reason: "Refused",
        retryable: true,
      },
    },
    {
      label: "superseded",
      evicted: false,
      state: "superseded",
      delivery: "settled",
      resolution: { kind: "superseded", observedAtMs: 0, via: "merge" },
    },
    {
      label: "pending with an unknown outcome",
      evicted: false,
      state: "pending",
      delivery: "unknown-outcome",
      resolution: null,
    },
  ] as const)(
    "evicts a session whose only write command is $label: $evicted",
    ({ evicted, state, delivery, resolution }) => {
      const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
      const written = buildTestHandle("written", false);
      const record: CommandRecord<EpicWriteCommandIntent> = {
        commandId: "cmd-written",
        intent: { kind: "update-epic-title", title: "Written", updatedAt: 0 },
        state,
        delivery,
        issuedAtMs: 0,
        attempts: 1,
        expectedEntityVersion: null,
        resolution,
      };
      written.handle.store.setState({ writeCommands: [record] });
      const clean = buildTestHandle("clean", false);

      registry.acquire("written", () => h(written));
      registry.acquire("clean", () => h(clean));

      expect(registry.size()).toBe(1);
      expect(written.disposed).toBe(evicted);
      expect(clean.disposed).toBe(!evicted);
    },
  );

  it("evicts a never-loaded, unmounted, empty session", () => {
    // `snapshotLoaded` defaults to false and is deliberately not part of
    // `holdsNothingToLose` - a session that never received a snapshot has
    // nothing to lose either.
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const neverLoaded = buildTestHandle("never-loaded", false);
    const other = buildTestHandle("other", false);

    registry.acquire("never-loaded", () => h(neverLoaded));
    registry.acquire("other", () => h(other));

    expect(registry.size()).toBe(1);
    expect(neverLoaded.disposed).toBe(true);
  });

  it("re-reads maxLive on every cap walk when given as a function", () => {
    let cap = 2;
    const registry = new OpenEpicSessionRegistry({ maxLive: () => cap });
    const handles: TestHandle[] = [];
    for (let i = 0; i < 3; i += 1) {
      const th = buildTestHandle(`e${i}`, false);
      handles.push(th);
      registry.acquire(`e${i}`, () => h(th));
    }

    // Cap is 2: the LRU entry (e0) was evicted immediately on the third acquire.
    expect(registry.size()).toBe(2);
    expect(handles[0].disposed).toBe(true);

    cap = 3;
    const th3 = buildTestHandle("e3", false);
    registry.acquire("e3", () => h(th3));

    // The new cap is read on THIS walk: nothing further is evicted.
    expect(registry.size()).toBe(3);
    expect(handles[1].disposed).toBe(false);
    expect(handles[2].disposed).toBe(false);
    expect(th3.disposed).toBe(false);
  });
});

/**
 * Prune eligibility rides the host-selected activity view, not the epic's own
 * collaboration awareness, so these helpers publish one host
 * entry covering every epic that currently has work. Publishing the whole set
 * each time mirrors the host, which republishes its full entry on every
 * activity boundary.
 */
const workingByEpic = new Map<
  string,
  { working: readonly string[]; turn: readonly string[] }
>();

function publishWorkingSet(): void {
  publishAgentActivity([
    { hostId: "host-registry", byEpic: Object.fromEntries(workingByEpic) },
  ]);
}

function markAgentWorking(handle: TestHandle, agentId: string): void {
  workingByEpic.set(handle.handle.epicId, {
    working: [agentId],
    turn: [agentId],
  });
  publishWorkingSet();
}

/**
 * The host's shape for an agent whose only live work is background-only - a
 * running shell, a monitor, a scheduled wake: listed in `working`, absent from
 * `turn`.
 */
function markAgentBackgroundOnly(handle: TestHandle, agentId: string): void {
  workingByEpic.set(handle.handle.epicId, { working: [agentId], turn: [] });
  publishWorkingSet();
}

function clearAgentWorking(handle: TestHandle): void {
  workingByEpic.set(handle.handle.epicId, { working: [], turn: [] });
  publishWorkingSet();
}

describe("cap eviction defers to the activity plane's own health", () => {
  // `epicIsBusy` fails CLOSED when `agentActivityPlaneAnswers()` is false: a
  // blind plane must read every epic as busy, or an outage that closes the
  // activity stream (which also empties `byEpic`) would look identical to
  // "no agent anywhere is working" and evict a session whose agent is
  // actually mid-turn. These fixtures override the file's own `beforeEach`
  // (which puts the plane into an answering state) to exercise that gate
  // directly.
  function acquireOverflowing(
    registry: OpenEpicSessionRegistry,
    count: number,
  ): TestHandle[] {
    const handles: TestHandle[] = [];
    for (let i = 0; i < count; i += 1) {
      const th = buildTestHandle(`e${i}`, false);
      handles.push(th);
      registry.acquire(`e${i}`, () => h(th));
    }
    return handles;
  }

  it("evicts nothing while the activity plane's stream is closed, even though every entry is clean", () => {
    __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
      connectionStatus: "closed",
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles = acquireOverflowing(registry, 6);

    expect(registry.size()).toBe(6);
    for (const th of handles) {
      expect(th.disposed).toBe(false);
    }
  });

  it("evicts nothing while the stream is open but has not yet delivered a state frame of its OWN", () => {
    // The shape a replacement epoch is in between its raw `open` and its
    // first frame: `servedBy` and `byEpic` survive the swap, so the only
    // thing that says this epoch has not re-attested the union is the marker.
    // Reading `servedBy` here would vouch with the PREVIOUS epoch's working
    // set and evict an Epic whose agent started during the gap.
    __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
      connectionStatus: "open",
      servedBy: "cloud",
      stateFrameSeenThisEpoch: false,
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles = acquireOverflowing(registry, 6);

    expect(registry.size()).toBe(6);
    for (const th of handles) {
      expect(th.disposed).toBe(false);
    }
  });

  it("evicts nothing while the host's cloud link is reconnecting", () => {
    __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
      connectionStatus: "open",
      servedBy: "cloud",
      // Everything else vouches, so the cloud stamp is the only refusal in
      // play - without this the case would pass on the missing frame instead.
      stateFrameSeenThisEpoch: true,
      cloudSyncStatus: "reconnecting",
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles = acquireOverflowing(registry, 6);

    expect(registry.size()).toBe(6);
    for (const th of handles) {
      expect(th.disposed).toBe(false);
    }
  });

  it("prunes overflow the moment the plane starts answering again, with no new acquire", () => {
    __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
      connectionStatus: "closed",
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles = acquireOverflowing(registry, 6);
    expect(registry.size()).toBe(6);

    // No acquire follows: the flip fires through
    // `subscribeAgentActivityPlaneHealth`, which every session subscribes to
    // independently of the working-set subscription.
    __setAgentActivityPlaneAnsweringForTests();

    expect(registry.size()).toBe(5);
    expect(handles[0].disposed).toBe(true);
  });
});

// ── Teammate cap-exemption cases, read through the deduplicated epic sink ──
describe("cap walk names the exemption holding each entry over cap", () => {
  const CAP_EXEMPTION_MESSAGE = "[open-epic-session-registry] cap exemption";

  function capLines(
    debug: MockInstance,
    epicIds: readonly string[],
    cap: number,
  ): unknown[] {
    return debug.mock.calls
      .filter(
        (call: unknown[]) =>
          call[0] === CAP_EXEMPTION_MESSAGE &&
          epicIds.includes((call[1] as { epic: string }).epic) &&
          (call[1] as { cap: number }).cap === cap,
      )
      .map((call: unknown[]) => call[1]);
  }

  let debug: MockInstance;
  beforeEach(() => {
    debug = vi.spyOn(appLogger, "debug").mockImplementation(() => {});
  });
  afterEach(() => {
    debug.mockRestore();
  });

  it("names mounted demand, unsynced edits and a turn, without retaining background-only work", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const turn = buildTestHandle("e-turn", false);
    const background = buildTestHandle("e-bg", false);
    markAgentWorking(turn, "chat-turn");
    markAgentBackgroundOnly(background, "chat-shell");

    registry.acquireMounted("e-mounted", () =>
      h(buildTestHandle("e-mounted", false)),
    );
    registry.acquire("e-dirty", () => h(buildTestHandle("e-dirty", true)));
    registry.acquire("e-turn", () => h(turn));
    registry.acquire("e-bg", () => h(background));

    expect(background.disposed).toBe(true);
    expect(
      capLines(debug, ["e-mounted", "e-dirty", "e-turn", "e-bg"], 1),
    ).toEqual(
      expect.arrayContaining([
        { epic: "e-mounted", reason: "demand", resident: 2, cap: 1 },
        { epic: "e-dirty", reason: "unsynced-edits", resident: 2, cap: 1 },
        { epic: "e-turn", reason: "agent-working", resident: 3, cap: 1 },
      ]),
    );
    expect(registry.capExemptionTelemetry().current).toMatchObject({
      demand: 1,
      "unsynced-edits": 1,
      "agent-working": 1,
    });
  });

  it("names a blind activity plane", () => {
    __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
      connectionStatus: "closed",
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    registry.acquire("e0", () => h(buildTestHandle("e0", false)));
    registry.acquire("e1", () => h(buildTestHandle("e1", false)));

    expect(capLines(debug, ["e0", "e1"], 1)).toEqual([
      { epic: "e0", reason: "activity-plane-blind", resident: 2, cap: 1 },
      { epic: "e1", reason: "activity-plane-blind", resident: 2, cap: 1 },
    ]);
  });

  it("names a host the serving union does not cover", () => {
    __resetAgentActivityStoreForTests();
    __setHostAgentActivityHealthForTests("host-serving", {
      connectionStatus: "open",
      servedBy: "local",
      stateFrameSeenThisEpoch: true,
      cloudSyncStatus: null,
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 0 });
    registry.acquire("e-elsewhere", () =>
      h(withHostId(buildTestHandle("e-elsewhere", false), "host-elsewhere")),
    );

    expect(capLines(debug, ["e-elsewhere"], 0)).toEqual([
      { epic: "e-elsewhere", reason: "host-uncovered", resident: 1, cap: 0 },
    ]);
  });

  it("logs nothing when the walk evicts down to the cap", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 2 });
    const clean = buildTestHandle("e-clean", false);
    registry.acquire("e-dirty", () => h(buildTestHandle("e-dirty", true)));
    registry.acquire("e-clean", () => h(clean));
    registry.acquire("e-next", () => h(buildTestHandle("e-next", true)));

    expect(clean.disposed).toBe(true);
    expect(registry.size()).toBe(2);
    expect(capLines(debug, ["e-dirty", "e-clean", "e-next"], 2)).toEqual([]);
  });
});

describe("unknown activity grace applies only to epic cap eviction", () => {
  const graceMs = DESKTOP_RETENTION_PROFILE.unknownActivityCapGraceMs;

  function createCrossHostUnknownSessions(
    disconnectHostAImmediately: boolean,
  ): {
    registry: OpenEpicSessionRegistry;
    target: TestHandle;
    next: TestHandle;
    disconnectHostA: () => void;
  } {
    __resetAgentActivityStoreForTests();
    __setHostAgentActivityStateForTests(
      "host-A",
      { "host-B-epic": { working: ["agent-A"], turn: ["agent-A"] } },
      "local",
      null,
    );
    __setHostAgentActivityHealthForTests("host-A", {
      connectionStatus: "open",
      stateFrameSeenThisEpoch: true,
    });
    const disconnectHostA = (): void => {
      __setHostAgentActivityHealthForTests("host-A", {
        connectionStatus: "closed",
      });
      __setHostAgentActivityHealthForTests("host-A", {
        connectionStatus: "open",
        stateFrameSeenThisEpoch: false,
      });
    };
    if (disconnectHostAImmediately) disconnectHostA();
    __setHostAgentActivityHealthForTests("host-B", {
      connectionStatus: "open",
      servedBy: "local",
      stateFrameSeenThisEpoch: true,
      cloudSyncStatus: null,
    });

    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const target = withHostId(buildTestHandle("host-B-epic", false), "host-B");
    const next = withHostId(buildTestHandle("host-B-next", true), "host-B");
    registry.acquire("host-B-epic", () => h(target));
    registry.acquire("host-B-next", () => h(next));
    return { registry, target, next, disconnectHostA };
  }

  it("reads the grace duration from the active retention profile", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    setRetentionProfile({
      ...DESKTOP_RETENTION_PROFILE,
      unknownActivityCapGraceMs: 1_000,
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    try {
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        connectionStatus: "closed",
      });
      const first = buildTestHandle("profile-first", false);
      const second = buildTestHandle("profile-second", false);
      registry.acquire("profile-first", () => h(first));
      registry.acquire("profile-second", () => h(second));
      expect(registry.nextByteEvictionGraceDeadlineMs()).toBe(1_000);

      vi.advanceTimersByTime(999);
      expect(registry.size()).toBe(2);
      vi.advanceTimersByTime(1);
      expect(first.disposed).toBe(true);
      expect(registry.size()).toBe(1);
    } finally {
      registry.disposeAll();
      setRetentionProfile(DESKTOP_RETENTION_PROFILE);
      vi.useRealTimers();
    }
  });

  it("wakes byte eviction at grace expiry below the count cap", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    setRetentionProfile({
      ...DESKTOP_RETENTION_PROFILE,
      unknownActivityCapGraceMs: 1_000,
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 2 });
    const pendingPrunes: Array<() => void> = [];
    let accountedBytes = 120;
    try {
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        connectionStatus: "closed",
      });
      const onlyTask = buildTestHandle("byte-grace-only-task", false);
      registry.acquire("byte-grace-only-task", () => h(onlyTask));
      expect(registry.size()).toBe(1);
      const deadlineMs = registry.nextByteEvictionGraceDeadlineMs();
      expect(deadlineMs).toBe(1_000);

      const budget = createManagedDataByteBudget({
        readAccountedBytes: () => accountedBytes,
        readLimitBytes: () => 100,
        evictOldestChat: () => false,
        evictOldestTask: () => {
          const evicted = registry.evictOldestEligibleForByteBudget();
          if (evicted) accountedBytes = 90;
          return evicted;
        },
        scheduleMicrotask: (callback) => pendingPrunes.push(callback),
      });
      const flushPrune = (): void => {
        const callback = pendingPrunes.shift();
        if (callback === undefined) throw new Error("no prune was queued");
        callback();
      };

      // Byte pressure exists, but the task remains protected during its
      // unknown-activity grace. This plateau is retried when grace expires.
      budget.noteSettlement();
      flushPrune();
      expect(budget.snapshot().overProtected).toBe(true);
      expect(onlyTask.disposed).toBe(false);
      expect(registry.size()).toBe(1);

      if (deadlineMs === null) throw new Error("grace deadline was not set");
      setTimeout(() => budget.noteEligibilityChange(), deadlineMs - Date.now());
      vi.advanceTimersByTime(999);
      expect(onlyTask.disposed).toBe(false);
      expect(pendingPrunes).toHaveLength(0);

      vi.advanceTimersByTime(1);
      flushPrune();
      expect(onlyTask.disposed).toBe(true);
      expect(registry.size()).toBe(0);
      expect(accountedBytes).toBe(90);
      expect(budget.snapshot()).toEqual({ prunes: 1, overProtected: false });
    } finally {
      registry.disposeAll();
      setRetentionProfile(DESKTOP_RETENTION_PROFILE);
      __resetAgentActivityStoreForTests();
      vi.useRealTimers();
    }
  });

  it("starts at the unknown episode, survives an uncovered answer and repeated acquires, then prunes automatically", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    try {
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        connectionStatus: "closed",
      });
      const first = buildTestHandle("grace-first", false);
      const second = buildTestHandle("grace-second", false);
      registry.acquire("grace-first", () => h(first));
      vi.advanceTimersByTime(20_000);
      registry.acquire("grace-second", () => h(second));
      vi.advanceTimersByTime(10_000);

      // An answering plane that cannot cover these sessions is still unknown.
      __resetAgentActivityStoreForTests();
      __setHostAgentActivityHealthForTests("host-serving", {
        connectionStatus: "open",
        servedBy: "local",
        stateFrameSeenThisEpoch: true,
        cloudSyncStatus: null,
      });
      expect(registry.capExemptionTelemetry().current["host-uncovered"]).toBe(
        2,
      );
      vi.advanceTimersByTime(10_000);
      registry.acquire("grace-first", () => h(first));
      vi.advanceTimersByTime(graceMs - 40_000 - 1);
      expect(registry.size()).toBe(2);
      expect(first.disposed).toBe(false);

      vi.advanceTimersByTime(1);
      expect(first.disposed).toBe(true);
      expect(second.disposed).toBe(false);
      expect(registry.size()).toBe(1);
    } finally {
      registry.disposeAll();
      vi.useRealTimers();
    }
  });

  it("rechecks when grace expires between the candidate walk and its exemption report", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    try {
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        connectionStatus: "closed",
      });
      const first = buildTestHandle("crossing-first", false);
      const second = buildTestHandle("crossing-second", false);
      registry.acquire("crossing-first", () => h(first));
      registry.acquire("crossing-second", () => h(second));

      let clockReads = 0;
      const clock = vi.spyOn(performance, "now").mockImplementation(() => {
        clockReads += 1;
        return clockReads <= 4 ? graceMs - 1 : graceMs;
      });
      try {
        registry.prune();
        expect(registry.size()).toBe(2);
        expect(vi.getTimerCount()).toBeGreaterThan(0);
        vi.advanceTimersByTime(0);
        expect(first.disposed).toBe(true);
        expect(registry.size()).toBe(1);
      } finally {
        clock.mockRestore();
      }
    } finally {
      registry.disposeAll();
      vi.useRealTimers();
    }
  });

  it("evicts after the grace duration elapses across a backward wall-clock jump", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    try {
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        connectionStatus: "closed",
      });
      const first = buildTestHandle("backward-clock-first", false);
      const second = buildTestHandle("backward-clock-second", false);
      registry.acquire("backward-clock-first", () => h(first));
      registry.acquire("backward-clock-second", () => h(second));

      const deadlineMs = registry.nextByteEvictionGraceDeadlineMs();
      expect(deadlineMs).not.toBeNull();
      // The grace timer is already armed for graceMs of elapsed time.
      vi.setSystemTime(-60_000);
      expect(registry.nextByteEvictionGraceDeadlineMs()).toBe(deadlineMs);
      vi.advanceTimersByTime(graceMs);

      expect(first.disposed).toBe(true);
      expect(second.disposed).toBe(false);
      expect(registry.size()).toBe(1);
    } finally {
      registry.disposeAll();
      vi.useRealTimers();
    }
  });

  it("reports unsynced edits when grace expires during exemption diagnostics", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const debug = vi.spyOn(appLogger, "debug").mockImplementation(() => {});
    try {
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        connectionStatus: "closed",
      });
      const dirty = buildTestHandle("crossing-dirty", true);
      const clean = buildTestHandle("crossing-clean", false);
      registry.acquire("crossing-dirty", () => h(dirty));
      registry.acquire("crossing-clean", () => h(clean));
      debug.mockClear();

      let clockReads = 0;
      const clock = vi.spyOn(performance, "now").mockImplementation(() => {
        clockReads += 1;
        return clockReads <= 5 ? graceMs - 1 : graceMs;
      });
      try {
        registry.prune();
      } finally {
        clock.mockRestore();
      }

      expect(registry.capExemptionTelemetry().current).toMatchObject({
        "unsynced-edits": 1,
        "agent-working": 0,
      });
      expect(debug.mock.calls).toContainEqual([
        "[open-epic-session-registry] cap exemption",
        {
          epic: "crossing-dirty",
          reason: "unsynced-edits",
          resident: 2,
          cap: 1,
        },
      ]);
      expect(registry.size()).toBe(2);
      expect(dirty.disposed).toBe(false);
    } finally {
      debug.mockRestore();
      registry.disposeAll();
      vi.useRealTimers();
    }
  });

  it("treats a turn row retained across an activity outage as unknown", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    try {
      const staleTurn = buildTestHandle("stale-turn", false);
      const second = buildTestHandle("stale-second", false);
      markAgentWorking(staleTurn, "turn-before-outage");
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        connectionStatus: "closed",
        stateFrameSeenThisEpoch: false,
      });
      registry.acquire("stale-turn", () => h(staleTurn));
      registry.acquire("stale-second", () => h(second));

      expect(registry.size()).toBe(2);
      expect(
        registry.capExemptionTelemetry().current["activity-plane-blind"],
      ).toBe(2);
      vi.advanceTimersByTime(graceMs - 1);
      expect(staleTurn.disposed).toBe(false);
      vi.advanceTimersByTime(1);
      expect(staleTurn.disposed).toBe(true);
      expect(registry.size()).toBe(1);
    } finally {
      registry.disposeAll();
      vi.useRealTimers();
    }
  });

  it("gives a host-B epic grace when host A's stale turn is not attested after reconnect", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { registry, target, next } = createCrossHostUnknownSessions(true);
    try {
      expect(registry.size()).toBe(2);
      expect(target.disposed).toBe(false);
      expect(registry.capExemptionTelemetry().current).toMatchObject({
        "host-uncovered": 1,
        "unsynced-edits": 1,
      });
      vi.advanceTimersByTime(graceMs);
      expect(registry.size()).toBe(1);
      expect(target.disposed).toBe(true);
      expect(next.disposed).toBe(false);
    } finally {
      registry.disposeAll();
      vi.useRealTimers();
    }
  });

  it("does not restart host-B grace on fresh narrow frames or repeated acquires", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { registry, target, next } = createCrossHostUnknownSessions(true);
    try {
      expect(registry.capExemptionTelemetry().current["host-uncovered"]).toBe(
        1,
      );
      vi.advanceTimersByTime(20_000);
      __setHostAgentActivityStateForTests("host-B", {}, "local", null);
      registry.acquire("host-B-epic", () => h(target));
      vi.advanceTimersByTime(20_000);
      __setHostAgentActivityStateForTests("host-B", {}, "local", null);
      registry.acquire("host-B-epic", () => h(target));
      vi.advanceTimersByTime(20_000);

      expect(registry.size()).toBe(1);
      expect(target.disposed).toBe(true);
      expect(next.disposed).toBe(false);
    } finally {
      registry.disposeAll();
      vi.useRealTimers();
    }
  });

  it("clears host-B grace when host A reattests with no current turns", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { registry, target, next } = createCrossHostUnknownSessions(true);
    try {
      vi.advanceTimersByTime(10_000);
      __setHostAgentActivityStateForTests("host-A", {}, "local", null);
      __setHostAgentActivityHealthForTests("host-A", {
        connectionStatus: "open",
        stateFrameSeenThisEpoch: true,
      });

      expect(target.disposed).toBe(true);
      expect(next.disposed).toBe(false);
      expect(registry.size()).toBe(1);
    } finally {
      registry.disposeAll();
      vi.useRealTimers();
    }
  });

  it("clears host-B grace when host B receives a fresh fleet-spanning answer", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { registry, target, next } = createCrossHostUnknownSessions(true);
    try {
      vi.advanceTimersByTime(10_000);
      __setHostAgentActivityStateForTests("host-B", {}, "cloud", "connected");

      expect(target.disposed).toBe(true);
      expect(next.disposed).toBe(false);
      expect(registry.size()).toBe(1);
    } finally {
      registry.disposeAll();
      vi.useRealTimers();
    }
  });

  it("starts host-B grace when host A stops attesting its still-listed turn", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { registry, target, next, disconnectHostA } =
      createCrossHostUnknownSessions(false);
    try {
      vi.advanceTimersByTime(graceMs * 2);
      expect(target.disposed).toBe(false);

      disconnectHostA();
      vi.advanceTimersByTime(graceMs - 1);
      expect(target.disposed).toBe(false);
      expect(registry.size()).toBe(2);

      vi.advanceTimersByTime(1);
      expect(target.disposed).toBe(true);
      expect(next.disposed).toBe(false);
      expect(registry.size()).toBe(1);
    } finally {
      registry.disposeAll();
      vi.useRealTimers();
    }
  });

  it("does not restart an unknown episode when a mounted epic is replaced", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    try {
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        connectionStatus: "closed",
      });
      const outgoing = buildTestHandle("replace-grace", false);
      const replacement = buildTestHandle("replace-grace", false);
      registry.acquireMounted("replace-grace", () => h(outgoing));
      registry.acquireMounted("other-mounted", () =>
        h(buildTestHandle("other-mounted", false)),
      );

      vi.advanceTimersByTime(30_000);
      expect(
        registry.replaceMounted("replace-grace", h(outgoing), h(replacement), {
          hostStamp: "host-a",
          ownerIdentityKey: "owner-a",
          editsTransferredToReplacement: false,
        }),
      ).toBe(true);
      registry.releaseMounted("replace-grace");
      vi.advanceTimersByTime(graceMs - 30_000 - 1);
      expect(replacement.disposed).toBe(false);
      vi.advanceTimersByTime(1);
      expect(replacement.disposed).toBe(true);
      expect(registry.size()).toBe(1);
    } finally {
      registry.disposeAll();
      vi.useRealTimers();
    }
  });

  it("resets only after a fresh covering answer, even while mounted", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    try {
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        connectionStatus: "closed",
      });
      const first = buildTestHandle("reset-first", false);
      const second = buildTestHandle("reset-second", false);
      registry.acquireMounted("reset-first", () => h(first));
      registry.acquireMounted("reset-second", () => h(second));

      vi.advanceTimersByTime(30_000);
      __setAgentActivityPlaneAnsweringForTests();
      vi.advanceTimersByTime(1_000);
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        connectionStatus: "closed",
      });
      registry.releaseMounted("reset-first");
      registry.releaseMounted("reset-second");
      vi.advanceTimersByTime(graceMs - 1);
      expect(registry.size()).toBe(2);

      vi.advanceTimersByTime(1);
      expect(registry.size()).toBe(1);
      expect(first.disposed).toBe(true);
      expect(second.disposed).toBe(false);
    } finally {
      registry.disposeAll();
      vi.useRealTimers();
    }
  });

  it("retains mounted, dirty, queued, unflushed and reported-turn sessions after grace", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    try {
      const mounted = buildTestHandle("safe-mounted", false);
      const dirty = buildTestHandle("safe-dirty", true);
      const queued = buildTestHandle("safe-queued", false);
      queued.handle.store.setState({ unsyncedQueueSize: 1 });
      const pending = buildTestHandle("safe-pending", false);
      const record: CommandRecord<EpicWriteCommandIntent> = {
        commandId: "cmd-grace",
        intent: { kind: "update-epic-title", title: "Draft", updatedAt: 0 },
        state: "pending",
        delivery: "queued",
        issuedAtMs: 0,
        attempts: 0,
        expectedEntityVersion: null,
        resolution: null,
      };
      pending.handle.store.setState({ writeCommands: [record] });
      const working = buildTestHandle("safe-working", false);
      markAgentWorking(working, "turn-grace");
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        // The current local frame reports this turn even though its cloud
        // link cannot vouch for silence elsewhere in the fleet.
        connectionStatus: "open",
        servedBy: "local",
        stateFrameSeenThisEpoch: true,
        cloudSyncStatus: "reconnecting",
      });
      const clean = buildTestHandle("safe-clean", false);
      registry.acquireMounted("safe-mounted", () => h(mounted));
      registry.acquire("safe-dirty", () => h(dirty));
      registry.acquire("safe-queued", () => h(queued));
      registry.acquire("safe-pending", () => h(pending));
      registry.acquire("safe-working", () => h(working));
      registry.acquire("safe-clean", () => h(clean));

      vi.advanceTimersByTime(graceMs);
      expect(clean.disposed).toBe(true);
      for (const held of [mounted, dirty, queued, pending, working]) {
        expect(held.disposed).toBe(false);
      }
      expect(registry.size()).toBe(5);
      expect(registry.isEligibleForCapEviction("safe-working")).toBe(false);
    } finally {
      registry.disposeAll();
      vi.useRealTimers();
    }
  });

  it("keeps canPark strict after the cap grace expires", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    try {
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        connectionStatus: "closed",
      });
      const clean = buildTestHandle("park-strict", false);
      registry.acquire("park-strict", () => h(clean));
      vi.advanceTimersByTime(graceMs);

      expect(registry.isEligibleForCapEviction("park-strict")).toBe(true);
      expect(registry.canPark("park-strict")).toBe(false);
      expect(clean.disposed).toBe(false);
    } finally {
      registry.disposeAll();
      vi.useRealTimers();
    }
  });
});

// ── acquireMounted / releaseMounted: the mount-reference contract ────────────
// Oracle for the seam named untested: "releaseMounted on
// unmount... a demand-0 release is a no-op." Provider-level coverage already
// pins that an unmount leaves a warm handle adoptable by a later remount
// (`epic-session-provider.test.tsx`, "retryRepoint forces reconnectAll on a
// WARM handle re-acquired after a provider remount"); these fixtures pin the
// narrower, registry-only claim that release drops exactly one reference and
// that releasing past zero is safe.
describe("acquireMounted / releaseMounted mount-reference counting", () => {
  it("drops exactly one mount reference on release, keeping the entry warm while another reference remains", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const th = buildTestHandle("e0", false);
    // Two mounted references to the same epic - e.g. two tabs on it, or a
    // provider remount racing its predecessor's unmount effect.
    registry.acquireMounted("e0", () => h(th));
    registry.acquireMounted("e0", () => h(th));

    registry.releaseMounted("e0");

    expect(th.disposed).toBe(false);
    expect(registry.get("e0")).not.toBeNull();

    registry.releaseMounted("e0");

    // Demand is now zero, but the entry is WARM, not disposed - the cap
    // decides its fate from here, not this call.
    expect(th.disposed).toBe(false);
    expect(registry.get("e0")).not.toBeNull();
  });

  it("releasing an already demand-zero mounted entry is a no-op", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const th = buildTestHandle("e0", false);
    registry.acquireMounted("e0", () => h(th));
    registry.releaseMounted("e0");
    expect(th.disposed).toBe(false);

    // A stray extra release - two unmount effects racing, or a cleanup that
    // fires twice - must not underflow demand or force a dispose.
    expect(() => registry.releaseMounted("e0")).not.toThrow();
    expect(th.disposed).toBe(false);
    expect(registry.get("e0")).not.toBeNull();
  });
});

// ── retireIfDead: acquireMounted's own guard, on the NEXT acquisition ────────
// Oracle for "retireIfDead retiring a FATAL-marked handle on the next
// acquisition." The INTEGRATION shape of this (a worker fatal, then a Retry
// or a fresh surface rebuilding through the real provider) is already pinned
// by `epic-session-provider.test.tsx`'s "retires the handle a worker fatal
// killed..." and "hands a FRESH surface a new handle during the corpse
// window...". What is untested anywhere is the narrower registry-only claim
// called out by name: `acquire` has NO such guard, so the
// non-mounted path a future controller might reach for would adopt the
// corpse instead of rebuilding it.
describe("retireIfDead runs only from acquireMounted, on the next acquisition", () => {
  it("acquireMounted retires a FATAL-marked handle and builds a fresh one via the factory", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const dead = buildTestHandle("e0", false);
    registry.acquireMounted("e0", () => h(dead));
    trackEpicSessionHandleLiveness(h(dead), { dead: true });

    const replacement = buildTestHandle("e0", false);
    const handle = registry.acquireMounted("e0", () => h(replacement));

    expect(handle).toBe(h(replacement));
    expect(dead.disposed).toBe(true);
    expect(registry.get("e0")).toBe(h(replacement));
  });

  it("acquire (the non-mounted path) does not retire a dead handle, and hands back the corpse", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const dead = buildTestHandle("e0", false);
    registry.acquireMounted("e0", () => h(dead));
    registry.releaseMounted("e0");
    trackEpicSessionHandleLiveness(h(dead), { dead: true });

    const wouldBeReplacement = buildTestHandle("e0", false);
    const handle = registry.acquire("e0", () => h(wouldBeReplacement));

    // `acquire` has no `retireIfDead` guard: the corpse is handed back and
    // the factory that would have replaced it never runs. Pinned as a KNOWN
    // gap - `acquire` has zero production callers today - so a controller
    // that later reaches for it inherits this unless it adds the same guard.
    expect(handle).toBe(h(dead));
    expect(dead.disposed).toBe(false);
    expect(wouldBeReplacement.disposed).toBe(false);
  });
});

// ── Desktop-ownership release listener: pendingPark / "replaced" exemptions ──
// Oracle for "pendingPark and 'replaced' ownership-release exemptions;
// setReleaseListener has no test caller" - the exact words for
// this gap. Ownership belongs to the tab/Epic, not to one transient
// transport, so a park (tab stays open) and a re-point (tab stays open, new
// transport) must NOT tell the desktop layer this window gave the epic up -
// only a real tab-close may say that.
describe('desktop-ownership release listener: pendingPark and "replaced" exemptions', () => {
  it("an ordinary tab-close release announces a desktop ownership release", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const released: string[] = [];
    registry.setReleaseListener((epicId) => released.push(epicId));
    const th = buildTestHandle("e0", false);
    registry.acquireMounted("e0", () => h(th));

    registry.release("e0", "discard", null);

    expect(released).toEqual(["e0"]);
  });

  it("park does not announce a desktop ownership release", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const released: string[] = [];
    registry.setReleaseListener((epicId) => released.push(epicId));
    const th = buildTestHandle("e0", false);
    registry.acquireMounted("e0", () => h(th));

    const parked = registry.park("e0");

    expect(parked).toBe(true);
    expect(released).toEqual([]);
    expect(th.disposed).toBe(true);
  });

  it('replaceMounted ("replaced") disposes the outgoing handle without announcing a release', () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const released: string[] = [];
    registry.setReleaseListener((epicId) => released.push(epicId));
    const outgoing = buildTestHandle("e0", false);
    registry.acquireMounted("e0", () => h(outgoing));
    const next = buildTestHandle("e0", false);

    const replaced = registry.replaceMounted("e0", h(outgoing), h(next), {
      hostStamp: "host-a",
      ownerIdentityKey: "owner-a",
      editsTransferredToReplacement: false,
    });

    expect(replaced).toBe(true);
    expect(released).toEqual([]);
    expect(outgoing.disposed).toBe(true);
  });
});

// ── Transport-close attribution: cause -> trigger mapping, and first-wins ────
// Oracle for "Transport-close attribution mapping and first-wins override;
// construction-failed has no producer" and "park attributed before discard."
// The registry side of "first-wins" is that `park` / `retireIfDead` record
// their SPECIFIC trigger explicitly, and `onBeforeDispose`'s generic
// cause->trigger fallback then ALSO fires for the very same teardown - two
// real calls, not a test artefact. The provider is what turns that into
// "first-wins" (`pendingTransportCloseTrigger`, set only once); these
// fixtures pin the ORDER the registry hands a first-wins consumer, since
// nothing today asserts it and a reordering would silently invert whose
// trigger survives.
describe("transport-close attribution: cause -> trigger mapping and first-wins ordering", () => {
  function attributionRecorder(
    handle: OpenedStoreForTest,
  ): EpicSessionTransportCloseTrigger[] {
    const seen: EpicSessionTransportCloseTrigger[] = [];
    trackEpicSessionTransportCloseAttribution(handle, (trigger) => {
      seen.push(trigger);
    });
    return seen;
  }

  it('maps a plain tab-close release to "tab-close"', () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const th = buildTestHandle("e0", false);
    registry.acquireMounted("e0", () => h(th));
    const seen = attributionRecorder(h(th));

    registry.release("e0", "discard", null);

    // Two real calls here too: `release` attributes its own "tab-close"
    // explicitly before discarding, and onBeforeDispose's generic
    // released->"tab-close" fallback then fires for the same teardown - they
    // just happen to agree, unlike park/retireIfDead below.
    expect(seen).toEqual(["tab-close", "tab-close"]);
  });

  it('maps a cap eviction (warm-overflow) to "prune"', () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const evictee = buildTestHandle("e0", false);
    registry.acquireMounted("e0", () => h(evictee));
    registry.releaseMounted("e0");
    const seen = attributionRecorder(h(evictee));

    const other = buildTestHandle("e1", false);
    registry.acquireMounted("e1", () => h(other));

    expect(seen).toEqual(["prune"]);
  });

  it('maps sign-out (disposeAll) to "sign-out"', () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const th = buildTestHandle("e0", false);
    registry.acquireMounted("e0", () => h(th));
    const seen = attributionRecorder(h(th));

    registry.disposeAll();

    expect(seen).toEqual(["sign-out"]);
  });

  it('maps a re-point\'s outgoing handle to "repoint"', () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const outgoing = buildTestHandle("e0", false);
    registry.acquireMounted("e0", () => h(outgoing));
    const seen = attributionRecorder(h(outgoing));
    const next = buildTestHandle("e0", false);

    registry.replaceMounted("e0", h(outgoing), h(next), {
      hostStamp: "host-a",
      ownerIdentityKey: "owner-a",
      editsTransferredToReplacement: false,
    });

    expect(seen).toEqual(["repoint"]);
  });

  it('park attributes "park" explicitly before the generic discard fallback', () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const th = buildTestHandle("e0", false);
    registry.acquireMounted("e0", () => h(th));
    const seen = attributionRecorder(h(th));

    const parked = registry.park("e0");

    expect(parked).toBe(true);
    // Two real calls: park's own explicit "park", then onBeforeDispose's
    // generic released->"tab-close" fallback for the same teardown. A
    // first-wins consumer keeps the first; this fixture is what would redden
    // if the two ever fired in the other order.
    expect(seen).toEqual(["park", "tab-close"]);
  });

  it('retireIfDead attributes "retry-rebuild" explicitly before the generic discard fallback', () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const dead = buildTestHandle("e0", false);
    registry.acquireMounted("e0", () => h(dead));
    trackEpicSessionHandleLiveness(h(dead), { dead: true });
    const seen = attributionRecorder(h(dead));

    registry.acquireMounted("e0", () => h(buildTestHandle("e0-2", false)));

    expect(seen).toEqual(["retry-rebuild", "tab-close"]);
  });
});

// ── Rebasing the cap/eviction/warm-overflow suite onto the mounted seam ──────
// The block above (`describe("OpenEpicSessionRegistry", ...)`) and
// `describe("cap eviction defers to the activity plane's own health", ...)`
// drive every case through `acquire`, which has ZERO production callers -
// `acquireMounted` is "THE SEAM" production actually uses (see the class doc
// on `OpenEpicSessionRegistry.acquireMounted`). Those two blocks are KEPT
// rather than deleted: they still pin `acquire`'s own contract for the day a
// controller reaches for it deliberately (`session-registry.ts`'s risk
// review, "Keep the acquire tests only where the later controller is
// expected to call acquire"). Every one of them gets a twin here, driven
// through `acquireMounted` + `releaseMounted` - immediately releasing back to
// demand zero mirrors a provider's mount-then-unmount and leaves the entry on
// the exact same warm/demand-0 footing `acquire` used to produce directly, so
// the cap assertions below are the SAME assertions, exercised through the
// seam production actually uses.
describe("OpenEpicSessionRegistry (rebased onto acquireMounted + releaseMounted)", () => {
  function acquireWarm(
    registry: OpenEpicSessionRegistry,
    epicId: string,
    factory: () => OpenedStoreForTest,
  ): void {
    registry.acquireMounted(epicId, factory);
    registry.releaseMounted(epicId);
  }

  it("evicts the LRU clean entry when adding a sixth session", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles: TestHandle[] = [];
    for (let i = 0; i < 5; i += 1) {
      const th = buildTestHandle(`e${i}`, false);
      handles.push(th);
      acquireWarm(registry, `e${i}`, () => h(th));
    }

    registry.get("e0");

    const th5 = buildTestHandle("e5", false);
    acquireWarm(registry, "e5", () => h(th5));

    expect(registry.size()).toBe(5);
    expect(handles[1].disposed).toBe(true);
    expect(registry.get("e5")).not.toBeNull();
  });

  it("does not evict clean sessions with active agent work", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 2 });
    const active = buildTestHandle("active", false);
    const inactiveA = buildTestHandle("inactive-a", false);
    const inactiveB = buildTestHandle("inactive-b", false);

    markAgentWorking(active, "chat-active");
    acquireWarm(registry, "active", () => h(active));
    acquireWarm(registry, "inactive-a", () => h(inactiveA));
    acquireWarm(registry, "inactive-b", () => h(inactiveB));

    expect(registry.size()).toBe(2);
    expect(active.disposed).toBe(false);
    expect(inactiveA.disposed).toBe(true);
    expect(inactiveB.disposed).toBe(false);
    expect(registry.get("active")).not.toBeNull();
  });

  it("auto-prunes overflow when active agent work clears", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const activeA = buildTestHandle("active-a", false);
    const activeB = buildTestHandle("active-b", false);

    markAgentWorking(activeA, "chat-a");
    markAgentWorking(activeB, "chat-b");
    acquireWarm(registry, "active-a", () => h(activeA));
    acquireWarm(registry, "active-b", () => h(activeB));

    expect(registry.size()).toBe(2);
    expect(activeA.disposed).toBe(false);
    expect(activeB.disposed).toBe(false);

    clearAgentWorking(activeA);

    expect(registry.size()).toBe(1);
    expect(activeA.disposed).toBe(true);
    expect(activeB.disposed).toBe(false);
  });

  it("does not evict dirty entries even when above the cap (soft-cap overflow)", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles: TestHandle[] = [];
    for (let i = 0; i < 5; i += 1) {
      const th = buildTestHandle(`e${i}`, true);
      handles.push(th);
      acquireWarm(registry, `e${i}`, () => h(th));
    }

    const th5 = buildTestHandle("e5", true);
    acquireWarm(registry, "e5", () => h(th5));

    expect(registry.size()).toBe(6);
    for (const th of handles) {
      expect(th.disposed).toBe(false);
    }

    handles[0].handle.store.setState({ isDirty: false });
    registry.prune();
    expect(registry.size()).toBe(5);
    expect(handles[0].disposed).toBe(true);
  });

  it("evicts a clean, loaded, unmounted session whose transport is reconnecting", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const reconnecting = buildTestHandle("e0", false);
    reconnecting.handle.store.setState({
      hostTransportStatus: "reconnecting",
      snapshotLoaded: true,
    });
    acquireWarm(registry, "e0", () => h(reconnecting));

    const handles: TestHandle[] = [reconnecting];
    for (let i = 1; i < 5; i += 1) {
      const th = buildTestHandle(`e${i}`, false);
      handles.push(th);
      acquireWarm(registry, `e${i}`, () => h(th));
    }

    const th5 = buildTestHandle("e5", false);
    acquireWarm(registry, "e5", () => h(th5));

    expect(registry.size()).toBe(5);
    expect(reconnecting.disposed).toBe(true);
  });

  it("keeps a session on another host while the union is narrow, even with an open transport", () => {
    __resetAgentActivityStoreForTests();
    __setHostAgentActivityHealthForTests("host-serving", {
      connectionStatus: "open",
      servedBy: "local",
      stateFrameSeenThisEpoch: true,
      cloudSyncStatus: null,
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const elsewhere = withHostId(
      buildTestHandle("e0", false),
      "host-elsewhere",
    );
    acquireWarm(registry, "e0", () => h(elsewhere));
    const onServingHost: TestHandle[] = [];
    for (let i = 1; i < 5; i += 1) {
      const th = withHostId(buildTestHandle(`e${i}`, false), "host-serving");
      onServingHost.push(th);
      acquireWarm(registry, `e${i}`, () => h(th));
    }
    acquireWarm(registry, "e5", () =>
      h(withHostId(buildTestHandle("e5", false), "host-serving")),
    );

    expect(elsewhere.disposed).toBe(false);
    expect(registry.size()).toBe(5);
    expect(onServingHost[0].disposed).toBe(true);
  });

  it("still evicts a session on the union's own serving host while the union stays narrow", () => {
    __resetAgentActivityStoreForTests();
    __setHostAgentActivityHealthForTests("host-serving", {
      connectionStatus: "open",
      servedBy: "local",
      stateFrameSeenThisEpoch: true,
      cloudSyncStatus: null,
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles: TestHandle[] = [];
    for (let i = 0; i < 5; i += 1) {
      const th = withHostId(buildTestHandle(`e${i}`, false), "host-serving");
      handles.push(th);
      acquireWarm(registry, `e${i}`, () => h(th));
    }
    acquireWarm(registry, "e5", () =>
      h(withHostId(buildTestHandle("e5", false), "host-serving")),
    );

    expect(registry.size()).toBe(5);
    expect(handles[0].disposed).toBe(true);
  });

  it("keeps overflow while every session stays dirty and no subscription fires a clean state", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles: TestHandle[] = [];
    for (let i = 0; i < 6; i += 1) {
      const th = buildTestHandle(`e${i}`, true);
      handles.push(th);
      acquireWarm(registry, `e${i}`, () => h(th));
    }

    expect(registry.size()).toBe(6);

    for (const th of handles) th.notify();

    expect(registry.size()).toBe(6);
    for (const th of handles) {
      expect(th.disposed).toBe(false);
    }
  });

  it("auto-prunes overflow when a dirty session later becomes clean (no new acquire)", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles: TestHandle[] = [];
    for (let i = 0; i < 6; i += 1) {
      const th = buildTestHandle(`e${i}`, true);
      handles.push(th);
      acquireWarm(registry, `e${i}`, () => h(th));
    }

    expect(registry.size()).toBe(6);

    handles[0].handle.store.setState({ isDirty: false });
    handles[0].notify();

    expect(registry.size()).toBe(5);
    expect(handles[0].disposed).toBe(true);
    for (let i = 1; i < 6; i += 1) {
      expect(handles[i].disposed).toBe(false);
    }
  });

  it("does not evict dirty queue-zero sessions during prune", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const dirty = buildTestHandle("dirty", true);
    const clean = buildTestHandle("clean", false);

    acquireWarm(registry, "dirty", () => h(dirty));
    acquireWarm(registry, "clean", () => h(clean));

    expect(registry.size()).toBe(1);
    expect(dirty.disposed).toBe(false);
    expect(clean.disposed).toBe(true);
    expect(registry.get("dirty")).not.toBeNull();
  });

  it("does not evict anything on subscription emit while already at or below the cap", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles: TestHandle[] = [];
    for (let i = 0; i < 3; i += 1) {
      const th = buildTestHandle(`e${i}`, false);
      handles.push(th);
      acquireWarm(registry, `e${i}`, () => h(th));
    }

    for (const th of handles) th.notify();

    expect(registry.size()).toBe(3);
    for (const th of handles) {
      expect(th.disposed).toBe(false);
    }
  });

  it("release forcibly disposes regardless of cap or cleanliness", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const th = buildTestHandle("e0", true);
    acquireWarm(registry, "e0", () => h(th));
    registry.release("e0", "discard", null);
    expect(th.disposed).toBe(true);
    expect(registry.get("e0")).toBeNull();
  });

  it("does not evict a dirty session even while its transport is reconnecting", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const dirty = buildTestHandle("dirty", true);
    dirty.handle.store.setState({ hostTransportStatus: "reconnecting" });
    const clean = buildTestHandle("clean", false);

    acquireWarm(registry, "dirty", () => h(dirty));
    acquireWarm(registry, "clean", () => h(clean));

    expect(registry.size()).toBe(1);
    expect(dirty.disposed).toBe(false);
    expect(clean.disposed).toBe(true);
  });

  it("does not evict a session with a nonzero unsynced queue, even on a clean transport", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const queued = buildTestHandle("queued", false);
    queued.handle.store.setState({
      hostTransportStatus: "open",
      unsyncedQueueSize: 1,
    });
    const clean = buildTestHandle("clean", false);

    acquireWarm(registry, "queued", () => h(queued));
    acquireWarm(registry, "clean", () => h(clean));

    expect(registry.size()).toBe(1);
    expect(queued.disposed).toBe(false);
    expect(clean.disposed).toBe(true);
  });

  it("does not evict a session with a pending write command", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const pendingWrite = buildTestHandle("pending-write", false);
    const record: CommandRecord<EpicWriteCommandIntent> = {
      commandId: "cmd-1",
      intent: {
        kind: "update-epic-title",
        title: "New title",
        updatedAt: 0,
      },
      state: "pending",
      delivery: "queued",
      issuedAtMs: 0,
      attempts: 0,
      expectedEntityVersion: null,
      resolution: null,
    };
    pendingWrite.handle.store.setState({ writeCommands: [record] });
    const clean = buildTestHandle("clean", false);

    acquireWarm(registry, "pending-write", () => h(pendingWrite));
    acquireWarm(registry, "clean", () => h(clean));

    expect(registry.size()).toBe(1);
    expect(pendingWrite.disposed).toBe(false);
    expect(clean.disposed).toBe(true);
  });

  it("evicts a never-loaded, unmounted, empty session", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const neverLoaded = buildTestHandle("never-loaded", false);
    const other = buildTestHandle("other", false);

    acquireWarm(registry, "never-loaded", () => h(neverLoaded));
    acquireWarm(registry, "other", () => h(other));

    expect(registry.size()).toBe(1);
    expect(neverLoaded.disposed).toBe(true);
  });

  it("re-reads maxLive on every cap walk when given as a function", () => {
    let cap = 2;
    const registry = new OpenEpicSessionRegistry({ maxLive: () => cap });
    const handles: TestHandle[] = [];
    for (let i = 0; i < 3; i += 1) {
      const th = buildTestHandle(`e${i}`, false);
      handles.push(th);
      acquireWarm(registry, `e${i}`, () => h(th));
    }

    expect(registry.size()).toBe(2);
    expect(handles[0].disposed).toBe(true);

    cap = 3;
    const th3 = buildTestHandle("e3", false);
    acquireWarm(registry, "e3", () => h(th3));

    expect(registry.size()).toBe(3);
    expect(handles[1].disposed).toBe(false);
    expect(handles[2].disposed).toBe(false);
    expect(th3.disposed).toBe(false);
  });
});

describe("cap eviction defers to the activity plane's own health (rebased onto acquireMounted + releaseMounted)", () => {
  function acquireOverflowingWarm(
    registry: OpenEpicSessionRegistry,
    count: number,
  ): TestHandle[] {
    const handles: TestHandle[] = [];
    for (let i = 0; i < count; i += 1) {
      const th = buildTestHandle(`e${i}`, false);
      handles.push(th);
      registry.acquireMounted(`e${i}`, () => h(th));
      registry.releaseMounted(`e${i}`);
    }
    return handles;
  }

  it("evicts nothing while the activity plane's stream is closed, even though every entry is clean", () => {
    __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
      connectionStatus: "closed",
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles = acquireOverflowingWarm(registry, 6);

    expect(registry.size()).toBe(6);
    for (const th of handles) {
      expect(th.disposed).toBe(false);
    }
  });

  it("records the blind activity exemption for each clean session retained above the cap", () => {
    const debug = vi.spyOn(appLogger, "debug").mockImplementation(() => {});
    try {
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        connectionStatus: "closed",
      });
      const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
      const first = buildTestHandle("blind-a", false);
      const second = buildTestHandle("blind-b", false);

      registry.acquireMounted("blind-a", () => h(first));
      registry.releaseMounted("blind-a");
      registry.acquireMounted("blind-b", () => h(second));
      registry.releaseMounted("blind-b");

      expect(registry.size()).toBe(2);
      expect(debug).toHaveBeenCalledWith(
        "[open-epic-session-registry] cap exemption",
        expect.objectContaining({
          epic: "blind-a",
          reason: "activity-plane-blind",
        }),
      );
      expect(debug).toHaveBeenCalledWith(
        "[open-epic-session-registry] cap exemption",
        expect.objectContaining({
          epic: "blind-b",
          reason: "activity-plane-blind",
        }),
      );
      expect(
        registry.capExemptionTelemetry().current["activity-plane-blind"],
      ).toBe(2);
      expect(
        registry.capExemptionTelemetry().occurrences["activity-plane-blind"],
      ).toBe(2);

      registry.prune();
      registry.prune();
      const exemptionLogs = debug.mock.calls.filter(
        ([message, fields]) =>
          message === "[open-epic-session-registry] cap exemption" &&
          (fields.epic === "blind-a" || fields.epic === "blind-b") &&
          fields.reason === "activity-plane-blind",
      );
      expect(exemptionLogs).toHaveLength(2);
      expect(
        registry.capExemptionTelemetry().occurrences["activity-plane-blind"],
      ).toBe(2);

      __setAgentActivityPlaneAnsweringForTests();
      expect(registry.size()).toBe(1);
      expect(
        registry.capExemptionTelemetry().current["activity-plane-blind"],
      ).toBe(0);
    } finally {
      debug.mockRestore();
    }
  });

  it("counts a reason once per epic while overflow continues through reason changes", () => {
    const debug = vi.spyOn(appLogger, "debug").mockImplementation(() => {});
    try {
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        connectionStatus: "closed",
      });
      const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
      const first = buildTestHandle("reason-first", false);
      const second = buildTestHandle("reason-second", false);
      registry.acquire("reason-first", () => h(first));
      registry.acquire("reason-second", () => h(second));
      expect(
        registry.capExemptionTelemetry().occurrences["activity-plane-blind"],
      ).toBe(2);

      registry.acquireMounted("reason-first", () => h(first));
      expect(registry.capExemptionTelemetry().current.demand).toBe(1);
      registry.releaseMounted("reason-first");
      expect(
        registry.capExemptionTelemetry().current["activity-plane-blind"],
      ).toBe(2);
      expect(
        registry.capExemptionTelemetry().occurrences["activity-plane-blind"],
      ).toBe(2);
      const firstBlindLogs = debug.mock.calls.filter(
        ([message, fields]) =>
          message === "[open-epic-session-registry] cap exemption" &&
          fields.epic === "reason-first" &&
          fields.reason === "activity-plane-blind",
      );
      expect(firstBlindLogs).toHaveLength(1);
    } finally {
      debug.mockRestore();
    }
  });

  it("keeps a reason counted once when an over-cap epic is replaced under the same key", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
    const outgoing = buildTestHandle("replace-reason", false);
    const replacement = buildTestHandle("replace-reason", false);
    const second = buildTestHandle("replace-second", false);
    registry.acquireMounted("replace-reason", () => h(outgoing));
    registry.acquireMounted("replace-second", () => h(second));
    expect(registry.capExemptionTelemetry().occurrences.demand).toBe(2);

    expect(
      registry.replaceMounted("replace-reason", h(outgoing), h(replacement), {
        hostStamp: "host-a",
        ownerIdentityKey: "owner-a",
        editsTransferredToReplacement: false,
      }),
    ).toBe(true);
    expect(outgoing.disposed).toBe(true);
    expect(registry.size()).toBe(2);
    expect(registry.capExemptionTelemetry().current.demand).toBe(2);
    expect(registry.capExemptionTelemetry().occurrences.demand).toBe(2);
  });

  it("changes the reported exemption when a fresh activity frame exposes unsynced edits", () => {
    const debug = vi.spyOn(appLogger, "debug").mockImplementation(() => {});
    try {
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        connectionStatus: "closed",
      });
      const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
      const first = buildTestHandle("dirty-a", true);
      const second = buildTestHandle("dirty-b", true);
      registry.acquireMounted("dirty-a", () => h(first));
      registry.releaseMounted("dirty-a");
      registry.acquireMounted("dirty-b", () => h(second));
      registry.releaseMounted("dirty-b");

      expect(
        registry.capExemptionTelemetry().current["activity-plane-blind"],
      ).toBe(2);
      __setAgentActivityPlaneAnsweringForTests();
      expect(registry.size()).toBe(2);
      expect(
        registry.capExemptionTelemetry().current["activity-plane-blind"],
      ).toBe(0);
      expect(registry.capExemptionTelemetry().current["unsynced-edits"]).toBe(
        2,
      );
      expect(
        registry.capExemptionTelemetry().occurrences["unsynced-edits"],
      ).toBe(2);

      first.handle.store.setState({ isDirty: false });
      expect(registry.size()).toBe(1);
      expect(registry.capExemptionTelemetry().current["unsynced-edits"]).toBe(
        0,
      );
    } finally {
      debug.mockRestore();
    }
  });

  it("labels demand separately from an unknown activity plane", () => {
    const debug = vi.spyOn(appLogger, "debug").mockImplementation(() => {});
    try {
      __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
        connectionStatus: "closed",
      });
      const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
      const first = buildTestHandle("demand-a", false);
      const second = buildTestHandle("demand-b", false);
      registry.acquireMounted("demand-a", () => h(first));
      registry.acquireMounted("demand-b", () => h(second));

      expect(registry.capExemptionTelemetry().current.demand).toBe(2);
      expect(
        registry.capExemptionTelemetry().current["activity-plane-blind"],
      ).toBe(0);
      registry.releaseMounted("demand-a");
      expect(registry.size()).toBe(2);
      expect(registry.capExemptionTelemetry().current.demand).toBe(1);
      expect(
        registry.capExemptionTelemetry().current["activity-plane-blind"],
      ).toBe(1);
    } finally {
      debug.mockRestore();
    }
  });

  it("names an uncovered session host when another host's activity plane answers", () => {
    const debug = vi.spyOn(appLogger, "debug").mockImplementation(() => {});
    try {
      __resetAgentActivityStoreForTests();
      __setHostAgentActivityHealthForTests("host-serving", {
        connectionStatus: "open",
        servedBy: "local",
        stateFrameSeenThisEpoch: true,
        cloudSyncStatus: null,
      });
      const registry = new OpenEpicSessionRegistry({ maxLive: 1 });
      const first = withHostId(
        buildTestHandle("remote-a", false),
        "host-elsewhere",
      );
      const second = withHostId(
        buildTestHandle("remote-b", false),
        "host-elsewhere",
      );
      registry.acquireMounted("remote-a", () => h(first));
      registry.releaseMounted("remote-a");
      registry.acquireMounted("remote-b", () => h(second));
      registry.releaseMounted("remote-b");

      expect(registry.size()).toBe(2);
      expect(registry.capExemptionTelemetry().current["host-uncovered"]).toBe(
        2,
      );
    } finally {
      debug.mockRestore();
    }
  });

  it("evicts nothing while the stream is open but has not yet delivered a state frame of its OWN", () => {
    __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
      connectionStatus: "open",
      servedBy: "cloud",
      stateFrameSeenThisEpoch: false,
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles = acquireOverflowingWarm(registry, 6);

    expect(registry.size()).toBe(6);
    for (const th of handles) {
      expect(th.disposed).toBe(false);
    }
  });

  it("evicts nothing while the host's cloud link is reconnecting", () => {
    __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
      connectionStatus: "open",
      servedBy: "cloud",
      stateFrameSeenThisEpoch: true,
      cloudSyncStatus: "reconnecting",
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles = acquireOverflowingWarm(registry, 6);

    expect(registry.size()).toBe(6);
    for (const th of handles) {
      expect(th.disposed).toBe(false);
    }
  });

  it("prunes overflow the moment the plane starts answering again, with no new acquire", () => {
    __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
      connectionStatus: "closed",
    });
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const handles = acquireOverflowingWarm(registry, 6);
    expect(registry.size()).toBe(6);

    __setAgentActivityPlaneAnsweringForTests();

    expect(registry.size()).toBe(5);
    expect(handles[0].disposed).toBe(true);
  });
});

// ── F10: dirty sessions retained across a host re-point ───────────────────────
// Below protocol `@1.2` the host sends no `roomId`, so the cross-host document
// merge is unreachable and `replaceMounted`'s dispose destroyed the outgoing
// handle's unsynced edits outright.
//
// Every fixture here asserts the retention POSITIVELY first - the row exists,
// with its content - before asserting anything it prevents. Four of the five
// rules the retention has to satisfy are negatives ("not adopted", "not
// reported", "does not flush"), and a negative is satisfied just as well by a
// retention that never happened, so a fixture that opens with one is testing
// nothing. The single mutation that must redden this whole block is making the
// gate in `replaceMounted` dispose unconditionally again.

function buildRetentionHandle(
  epicId: string,
  dirty: boolean,
  queueSize: number,
): { handle: OpenedStoreForTest; closed: () => boolean } {
  let closeCount = 0;
  const handle = openStoreForTest({
    epicId: epicId,
    userId: null,
    // The factories go to the COMPOSITION now: the store stopped
    // constructing a runtime, so a `streamClientFactory` has nowhere
    // else to go.
    factories: {
      streamClientFactory: () => ({
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          closeCount += 1;
        },
      }),
      laneSelection: null,
    },
    writeCommand: null,
  });
  handle.store.setState({ isDirty: dirty, unsyncedQueueSize: queueSize });
  return { handle, closed: () => closeCount > 0 };
}

function seedEpicTitle(handle: OpenedStoreForTest, title: string): void {
  handle.doc.getMap("epic").set("title", title);
}

function encodeBase64ForTests(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

async function openRecordedBody(epicId: string) {
  const pair = createFakeBridgePair("sync");
  pair.worker.subscribe((message) => {
    if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
    if (message.call.kind !== "body/materialize") return;
    const seed = new Y.Doc();
    const update = Y.encodeStateAsUpdate(seed);
    seed.destroy();
    pair.worker.post(
      {
        frame: "result",
        callId: message.callId,
        result: {
          outcome: "ok",
          value: {
            docKey: message.call.request.artifactId,
            update,
            docGuid: `guid-${epicId}`,
            hold: `hold-${epicId}`,
            attachment: `attachment-${epicId}`,
            seedMode: "full",
            hostStateVector: null,
            awarenessFrames: [],
          },
        },
      },
      [],
    );
  });
  const binding: EpicRuntimeBinding = {
    port: createMainBridgeEndpoint(pair.main, stubMainCallHandlers({})),
    command: () => undefined,
    awarenessOut: () => undefined,
    currentUser: () => undefined,
    detach: () => undefined,
    dispose: () => undefined,
  };
  const handle = createOpenEpicStore({
    epicId,
    userId: "test-user",
    hostId: "test-host",
    onWakeTransport: () => undefined,
    runtime: binding,
    accounting: createProcessBackedAccountingPort({
      hostId: "test-host",
      epicId,
      environment: createRendererRuntimeEnvironment(),
    }),
  });
  handle.projection.apply({ installedArm: "lanes" }, 1);
  const lease = handle.store
    .getState()
    .acquireResidentArtifactBodyLease("artifact", "linger");
  await lease.resident;
  const fragment = handle.store.getState().getArtifactFragment("artifact");
  if (fragment === null) throw new Error("body was not resident");
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText("synthetic custody")]);
  fragment.insert(0, [paragraph]);
  const cuts = handle.readOwedBodyCuts?.("artifact") ?? [];
  if (cuts.length !== 1)
    throw new Error("real store did not record its body edit");
  return { handle, lease, cut: cuts[0] };
}

/** The exact shape `write-command-delivery.test.ts` uses to open the write gate. */
function writeGateOpenSnapshotMeta(epicId: string): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: epicId,
      title: "Epic test",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeBase64ForTests(
      Y.encodeStateVector(new Y.Doc()),
    ),
  };
}

function errorName(value: unknown): string {
  return value instanceof Error ? value.name : `not-an-error:${String(value)}`;
}

/** Races a promise against a short timer, so a genuine hang reddens fast. */
function raceAgainstHang(waiter: Promise<unknown>): Promise<unknown> {
  return Promise.race([
    waiter.then(
      () => "settled" as const,
      (cause: unknown) => cause,
    ),
    new Promise<"hung">((resolve) => {
      setTimeout(() => {
        resolve("hung");
      }, 250);
    }),
  ]);
}

/**
 * `buildRetentionHandle`-style construction (a real `openStoreForTest` store,
 * marked clean), but with the write gate actually OPEN and a `writeCommand`
 * that never settles - so a command enqueued against it stays genuinely in
 * flight, for a clean outgoing handle that `replaceMounted`
 * disposes while it still has an outstanding write command.
 */
function buildRetentionHandleWithNeverSettlingWrite(epicId: string): {
  readonly handle: OpenedStoreForTest;
  readonly closed: () => boolean;
  readonly artifactId: string;
} {
  let closeCount = 0;
  const captured: { value: EpicStreamCallbacks | null } = { value: null };
  const factory: EpicStreamClientFactory = (_id, callbacks) => {
    captured.value = callbacks;
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => {
        closeCount += 1;
      },
    };
  };
  const handle = openStoreForTest({
    epicId,
    userId: null,
    factories: { streamClientFactory: factory, laneSelection: null },
    writeCommand: () => new Promise<{ readonly hostId: string }>(() => {}),
  });
  if (captured.value === null) throw new Error("factory not invoked");
  captured.value.onConnectionStatus("open", null, false, null);
  captured.value.onSnapshot(
    writeGateOpenSnapshotMeta(epicId),
    Y.encodeStateAsUpdate(new Y.Doc()),
  );
  const artifactId = createArtifactInDocForTests(handle.doc, "spec", null);
  // Clean: no unsynced Y.Doc edits - matching the sibling "disposes a CLEAN
  // outgoing handle" test this one extends. Set AFTER the snapshot/seed, for
  // the same reason `buildRetentionHandle`'s own caller re-asserts after a doc
  // write: a local mutation publishes and re-states every projected field.
  handle.store.setState({ isDirty: false, unsyncedQueueSize: 0 });
  return { handle, closed: () => closeCount > 0, artifactId };
}

describe("retained unsynced buffers across a host re-point (F10)", () => {
  const EPIC = "epic-f10";
  const IDENTITY_A = {
    hostStamp: "host-a",
    ownerIdentityKey: "key-a",
    editsTransferredToReplacement: false,
  };

  function repoint(
    registry: OpenEpicSessionRegistry,
    previous: OpenedStoreForTest,
    next: OpenedStoreForTest,
    identity: { hostStamp: string | null; ownerIdentityKey: string | null },
  ): boolean {
    // Every arm in this describe is the F10 shape: a re-point with no
    // same-room merge behind it, so the outgoing handle is the ONLY copy of
    // its edits and retention is the whole subject.
    return registry.replaceMounted(EPIC, previous, next, {
      ...identity,
      editsTransferredToReplacement: false,
    });
  }

  it("reports the retained buffer even though the LIVE session is clean", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const previous = buildRetentionHandle(EPIC, true, 3);
    seedEpicTitle(previous.handle, "Rewrite the onboarding");
    // Re-assert AFTER the doc write, not before. The seed above is a local
    // mutation, so it publishes - and a publish re-states every field the
    // records projection owns, `unsyncedQueueSize` among them. That is the
    // sink's contract (whole values, never patches) and the reason nothing in
    // production writes a projected field out of band; this fixture does, so it
    // has to do it last. The subject of the test is unchanged: a retained
    // handle whose published state reports three queued edits.
    previous.handle.store.setState({ isDirty: true, unsyncedQueueSize: 3 });
    registry.acquireMounted(EPIC, () => previous.handle);
    const next = buildRetentionHandle(EPIC, false, 0);

    expect(repoint(registry, previous.handle, next.handle, IDENTITY_A)).toBe(
      true,
    );

    // The row EXISTS at all - the condition, not just its content. The live
    // entry is clean here, which is the normal state right after a re-point,
    // and the pre-fix projection skipped the epic entirely on that basis.
    const rows = registry.getUnsyncedEdits();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.epicId).toBe(EPIC);
    expect(rows[0]?.queueSize).toBe(3);
    expect(rows[0]?.isDirty).toBe(true);
    // Title falls through to the retained handle: a freshly re-pointed live
    // session has no Y.Doc title and no snapshot meta, so preferring it
    // unconditionally would label the row with a bare epic id.
    expect(rows[0]?.title).toBe("Rewrite the onboarding");
  });

  it("answers the per-epic predicate every close and move gate reads", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const previous = buildRetentionHandle(EPIC, true, 2);
    registry.acquireMounted(EPIC, () => previous.handle);
    const next = buildRetentionHandle(EPIC, false, 0);
    repoint(registry, previous.handle, next.handle, IDENTITY_A);

    // The projection and this predicate are the same walk. Before the
    // unification they were two traversals, and this one answered off the
    // live entry alone - so tab-close and the window-move discarded without
    // asking while the quit sheet was still protecting the same work.
    expect(registry.hasUnsyncedEdits(EPIC)).toBe(true);
  });

  it("closes the retained handle's transport so it stops dialing", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const previous = buildRetentionHandle(EPIC, true, 1);
    registry.acquireMounted(EPIC, () => previous.handle);
    const next = buildRetentionHandle(EPIC, false, 0);
    repoint(registry, previous.handle, next.handle, IDENTITY_A);

    // Positive first: the buffer is retained...
    expect(registry.getUnsyncedEdits()).toHaveLength(1);
    // ...and it is inert. A retained handle that kept its stream client would
    // report dial evidence for a host this window has left, into the input
    // host-death detection reads.
    expect(previous.closed()).toBe(true);
  });

  it("disposes a CLEAN outgoing handle instead of retaining it", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const previous = buildRetentionHandle(EPIC, false, 0);
    registry.acquireMounted(EPIC, () => previous.handle);
    const next = buildRetentionHandle(EPIC, false, 0);
    repoint(registry, previous.handle, next.handle, IDENTITY_A);

    // The control. Gating on `isClean()` instead of `isDirty` would retain
    // here too - `isClean()` requires an open transport, which a re-point has
    // by definition taken away - and nothing would ever retire it.
    expect(registry.getUnsyncedEdits()).toHaveLength(0);
    expect(registry.hasUnsyncedEdits(EPIC)).toBe(false);
  });

  it("disposes a clean outgoing handle that still has an outstanding write command, and settles its waiter", async () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const rig = buildRetentionHandleWithNeverSettlingWrite(EPIC);
    registry.acquireMounted(EPIC, () => rig.handle);

    const commandId = await rig.handle.store.getState().enqueueWriteCommand({
      kind: "rename-artifact",
      artifactId: rig.artifactId,
      title: "New",
    });
    expect(commandId).not.toBeNull();
    if (commandId === null) {
      throw new Error("expected enqueueWriteCommand to mint a command id");
    }
    await rig.handle.flush();
    const waiter = rig.handle.store.getState().waitForWriteCommand(commandId);

    const next = buildRetentionHandle(EPIC, false, 0);
    expect(repoint(registry, rig.handle, next.handle, IDENTITY_A)).toBe(true);

    // The outgoing handle and its command have both been retired.
    expect(registry.getUnsyncedEdits()).toHaveLength(0);

    const outcome = await raceAgainstHang(waiter);
    // THE REDDENING ONE - today this hangs: `replaceMounted`'s dispose of a
    // clean outgoing handle never settles the command it just orphaned.
    expect(errorName(outcome)).toBe("EpicSessionEndedError");
  });

  it("merges a second retention for the same host AND identity", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const first = buildRetentionHandle(EPIC, true, 2);
    registry.acquireMounted(EPIC, () => first.handle);
    const second = buildRetentionHandle(EPIC, true, 5);
    repoint(registry, first.handle, second.handle, IDENTITY_A);
    const third = buildRetentionHandle(EPIC, false, 0);
    repoint(registry, second.handle, third.handle, IDENTITY_A);

    // One row, summed - not two retentions and not a replacement. Same epic,
    // same host, same proven identity means the same room, which is what
    // makes the merge legal with no `roomId` and therefore legal below `@1.2`.
    const rows = registry.getUnsyncedEdits();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.queueSize).toBe(7);
  });

  /**
   * Waits for the merge tail to run to completion.
   *
   * A MACROTASK, not a count of microtasks. The tail is
   * `encode().then(apply).then(disposeOrKeep).catch(keep)` - and it crosses
   * the worker bridge in the middle, so counting ticks means guessing that
   * depth right, which is how a pin ends up asserting scheduling. Every
   * pending microtask runs before a `setTimeout` callback, so this needs no
   * depth at all.
   */
  async function settled(): Promise<void> {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }

  /**
   * A handle whose root-state PORT is held open, so the merge window is
   * observable by ORDER rather than by timing.
   *
   * The window is real: between the encode and the disposal the source is
   * DETACHED, MERGED-FROM and NOT YET DISPOSED. Resolving by hand is what makes
   * "during the window" a place a test can stand; a timer would make these
   * pins assert scheduling instead of sequence.
   */
  function deferredSource(epicId: string): {
    readonly handle: OpenedStoreForTest;
    readonly settle: (outcome: "resolve" | "reject") => void;
    readonly disposed: () => number;
    readonly transportClosed: () => boolean;
  } {
    const built = buildRetentionHandle(epicId, true, 3);
    let release: ((bytes: Uint8Array) => void) | null = null;
    let fail: ((cause: unknown) => void) | null = null;
    let disposeCount = 0;
    const handle: OpenedStoreForTest = {
      ...built.handle,
      encodeRootState: () =>
        new Promise<Uint8Array>((resolve, reject) => {
          release = resolve;
          fail = reject;
        }),
      dispose: () => {
        disposeCount += 1;
        built.handle.dispose();
      },
    };
    return {
      handle,
      settle: (outcome) => {
        // A REAL update, and the three fabricated bytes that used to stand
        // here are worth naming: `Y.applyUpdate` threw on them, the target
        // answered `applied: false`, and the pin below still read green -
        // because the code disposed the source in every outcome and could not
        // tell an accepted transfer from a refused one. "Resolve" has to mean
        // the target ACCEPTS, or the happy path is never exercised at all.
        if (outcome === "resolve")
          release?.(Y.encodeStateAsUpdate(new Y.Doc()));
        else fail?.(new Error("encode failed"));
      },
      disposed: () => disposeCount,
      transportClosed: built.closed,
    };
  }

  it("holds the merged-from handle undisposed until the transfer settles", async () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const first = buildRetentionHandle(EPIC, true, 2);
    registry.acquireMounted(EPIC, () => first.handle);
    const source = deferredSource(EPIC);
    repoint(registry, first.handle, source.handle, IDENTITY_A);
    const third = buildRetentionHandle(EPIC, false, 0);
    repoint(registry, source.handle, third.handle, IDENTITY_A);

    // INSIDE the window: encoded, not yet applied, not yet disposed.
    expect(source.disposed()).toBe(0);
    // (a) The transport went at detach and does not come back. A source that
    // reattached here would dial a host this window has left, into the
    // selection authority's death-detection input.
    expect(source.transportClosed()).toBe(true);

    source.settle("resolve");
    await settled();

    expect(source.disposed()).toBe(1);
    expect(source.transportClosed()).toBe(true);
  });

  it("KEEPS the merged-from handle when the transfer rejects, as its own buffer", async () => {
    // REVERSED, and the reversal is the point. This pin used to assert
    // `disposed() === 1` under the reasoning that "a rejected transfer still
    // has to dispose: leaving it alive is a handle with no transport that
    // nothing will ever retire". The first half was a real concern and the
    // second half was false: `appendRetainedBuffer` puts it in the collection
    // that IS retired - by tab close, by Drain, by sign-out - and that
    // collection is what the quit sheet enumerates. So the choice was never
    // "dispose or leak"; it was "dispose or retain", and a rejection means
    // "I could not ask", which leaves the source holding the ONLY copy of its
    // unsynced edits.
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const first = buildRetentionHandle(EPIC, true, 2);
    registry.acquireMounted(EPIC, () => first.handle);
    const source = deferredSource(EPIC);
    repoint(registry, first.handle, source.handle, IDENTITY_A);
    const third = buildRetentionHandle(EPIC, false, 0);
    repoint(registry, source.handle, third.handle, IDENTITY_A);

    // PREMISE, positively: the merge really was attempted - one buffer, with
    // the source's three edits optimistically credited onto the target's two.
    expect(registry.retainedCountForTests(EPIC)).toBe(1);
    expect([...registry.retainedQueueSizesForTests(EPIC)]).toEqual([5]);

    source.settle("reject");
    await settled();

    expect(source.disposed()).toBe(0);
    expect(registry.retainedCountForTests(EPIC)).toBe(2);
    // And the credit for a transfer that did not happen was taken back. The
    // TOTAL is 5 either way, which is why this reads the buffers rather than
    // the row.
    expect([...registry.retainedQueueSizesForTests(EPIC)]).toEqual([2, 3]);
  });

  // NO PIN for "a second merge for the same source", and the absence is
  // deliberate. Two ablations proved it unreachable: removing the guard I had
  // written left the suite green, and so did moving the `pendingRetention`
  // null after the merge. A source is out of the registry by the time the
  // merge runs, so a second repoint naming it never reaches the release path -
  // any test here asserts "one repoint disposes once", which the pin above
  // already covers. A named reasoned absence beats a green test that restates
  // its neighbour.

  // ── OWED-AT-FLIP #2: the retention decision precedes disposal ──────────────
  //
  // `replaceMounted` reads `previousHandle.store.getState().isDirty` to decide
  // whether the outgoing handle is the only copy of its edits and must be
  // retained. That read has to happen while the handle is still LIVE. Dispose
  // it first and the decision is made against a torn-down store - which
  // answers "not dirty" and discards the only copy, silently, with the
  // re-point still reporting success.
  //
  // The ordering is structural today (disposal is a CONSEQUENCE of
  // `replaceMounted`, reached through the registry's own replace path), so
  // this pin exists to keep it that way when the flip moves the tail around:
  // The constraint is that `replaceMounted` precedes dispose in the async
  // tail, and an async tail is exactly where an await lands in front of it.
  it("still retains when the outgoing store would read CLEAN after teardown", () => {
    // ONE pin, not two. A companion asserting "a dirty handle is retained"
    // was written first and deleted: it restates `reports the retained buffer`
    // above, and the ablation proved it - disposing before the decision left
    // it GREEN while this one reddened. A test that cannot fail for the reason
    // it is named after is the thing this block already refuses to keep.
    //
    // The discriminating case. This handle reports dirty while live and clean
    // once disposed - which is what a real torn-down store does, and what
    // makes the ordering observable at all. If anything ever disposes before
    // the decision, this is the fixture that notices: the row disappears while
    // every other retention test stays green, because theirs keep reporting
    // dirty after teardown and cannot tell the two orders apart.
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const built = buildRetentionHandle(EPIC, true, 6);
    built.handle.store.setState({ isDirty: true, unsyncedQueueSize: 6 });
    const outgoing: OpenedStoreForTest = {
      ...built.handle,
      get epicId() {
        return built.handle.epicId;
      },
      get doc() {
        return built.handle.doc;
      },
      get awareness() {
        return built.handle.awareness;
      },
      get store() {
        return built.handle.store;
      },
      dispose: () => {
        built.handle.store.setState({ isDirty: false, unsyncedQueueSize: 0 });
        built.handle.dispose();
      },
    };
    registry.acquireMounted(EPIC, () => outgoing);
    const next = buildRetentionHandle(EPIC, false, 0);

    expect(repoint(registry, outgoing, next.handle, IDENTITY_A)).toBe(true);

    const rows = registry.getUnsyncedEdits();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.queueSize).toBe(6);
  });

  it("refuses to merge across an owner-identity rotation on the same host", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const first = buildRetentionHandle(EPIC, true, 2);
    registry.acquireMounted(EPIC, () => first.handle);
    const second = buildRetentionHandle(EPIC, true, 5);
    repoint(registry, first.handle, second.handle, IDENTITY_A);
    const third = buildRetentionHandle(EPIC, false, 0);
    // Same host, rotated identity. A rotation is only ever reachable on ONE
    // host, so the stamp alone cannot tell these apart - merging them would
    // produce a single buffer spanning two owner identities, which can be
    // honestly flushed to neither.
    repoint(registry, second.handle, third.handle, {
      hostStamp: "host-a",
      ownerIdentityKey: "key-a-rotated",
    });

    const rows = registry.getUnsyncedEdits();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.queueSize).toBe(7);
    expect(registry.retainedCountForTests(EPIC)).toBe(2);
  });

  it("never merges on an absent identity reading, including two absences", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const first = buildRetentionHandle(EPIC, true, 2);
    registry.acquireMounted(EPIC, () => first.handle);
    const second = buildRetentionHandle(EPIC, true, 5);
    repoint(registry, first.handle, second.handle, {
      hostStamp: "host-a",
      ownerIdentityKey: null,
    });
    const third = buildRetentionHandle(EPIC, false, 0);
    repoint(registry, second.handle, third.handle, {
      hostStamp: "host-a",
      ownerIdentityKey: null,
    });

    // `null` is absence of proof, not a match - so it must not match another
    // `null` either. Two retentions whose identity reading had not landed yet
    // would otherwise collide on a shared "unknown" key and one document
    // would silently replace the other.
    expect(registry.retainedCountForTests(EPIC)).toBe(2);
    expect(registry.getUnsyncedEdits()[0]?.queueSize).toBe(7);
  });

  it("drains the retained buffer along with the live session", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const previous = buildRetentionHandle(EPIC, true, 4);
    registry.acquireMounted(EPIC, () => previous.handle);
    const next = buildRetentionHandle(EPIC, false, 0);
    repoint(registry, previous.handle, next.handle, IDENTITY_A);
    expect(registry.getUnsyncedEdits()).toHaveLength(1);

    registry.drainUnsyncedEdits(EPIC);

    // Discard is one decision per epic because the row is one per epic.
    // Draining through `get(epicId)` would reach only the live session and
    // leave this buffer behind, after a Discard the user believes was total.
    expect(registry.getUnsyncedEdits()).toHaveLength(0);
    expect(registry.hasUnsyncedEdits(EPIC)).toBe(false);
  });

  it("reclaims retentions when the tab is closed", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const previous = buildRetentionHandle(EPIC, true, 4);
    registry.acquireMounted(EPIC, () => previous.handle);
    const next = buildRetentionHandle(EPIC, false, 0);
    repoint(registry, previous.handle, next.handle, IDENTITY_A);
    expect(registry.getUnsyncedEdits()).toHaveLength(1);

    registry.release(EPIC, "discard", null);

    // `prune()` cannot reach retentions and must not, so tab close is one of
    // the few real reclamation paths. It is also the point where the user has
    // already answered the close confirmation - which now reads the retained
    // buffer too, so the answer covers it.
    expect(registry.getUnsyncedEdits()).toHaveLength(0);
    expect(registry.retainedCountForTests(EPIC)).toBe(0);
  });

  it("reclaims retentions on sign-out, so no prior identity's doc survives", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const previous = buildRetentionHandle(EPIC, true, 4);
    registry.acquireMounted(EPIC, () => previous.handle);
    const next = buildRetentionHandle(EPIC, false, 0);
    repoint(registry, previous.handle, next.handle, IDENTITY_A);
    expect(registry.getUnsyncedEdits()).toHaveLength(1);

    registry.disposeAll();

    // `disposeAll` is the auth lifecycle's hook and its contract is that no
    // prior identity's Y.Doc survives into the next session. It cleared
    // `entries` only, so a retention would have outlived a user switch
    // holding that user's unsynced edits.
    expect(registry.getUnsyncedEdits()).toHaveLength(0);
    expect(registry.retainedCountForTests(EPIC)).toBe(0);
  });
});

// ── `release` means three different things to its three callers ───────────────
// Reclaiming retentions inside `release` looked like the tab-close path alone,
// because that is the caller its doc-comment names. It is also reached by a
// DENIED desktop ownership claim and by the provider's rebuild arm - neither of
// which offered the user a decision. The rebuild arm is the pointed one: it
// fires on an owner-identity rotation, a rotation is only ever detected on ONE
// host, and the retained buffers can belong to others.

describe("release states its meaning for retained buffers", () => {
  const EPIC = "epic-release";

  it("keeps another host's buffer when THIS host's identity rotates", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const onHostA = buildRetentionHandle(EPIC, true, 6);
    registry.acquireMounted(EPIC, () => onHostA.handle);
    const onHostB = buildRetentionHandle(EPIC, false, 0);
    registry.replaceMounted(EPIC, onHostA.handle, onHostB.handle, {
      hostStamp: "host-a",
      ownerIdentityKey: "key-a",
      editsTransferredToReplacement: false,
    });
    expect(registry.getUnsyncedEdits()).toHaveLength(1);

    // Host B rotates its owner identity. The provider's rebuild arm releases
    // the live session - it must not take host A's unsynced work with it.
    // Deleting it here would be strictly more destructive than the
    // cross-identity MERGE `findMergeTarget` refuses, and would happen with
    // no decision and no log.
    registry.release(EPIC, "keep", null);

    expect(registry.retainedCountForTests(EPIC)).toBe(1);
    const rows = registry.getUnsyncedEdits();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.queueSize).toBe(6);
  });

  it("retains the DIRTY LIVE handle when an owner-identity rotation releases it", () => {
    // `"keep"` spared only buffers ALREADY retained;
    // the live handle - the one actually holding the user's unsynced edits -
    // was disposed either way. An owner-identity rotation leaves `userId`
    // unchanged, so the provider takes this arm, and a same-host
    // re-enrollment therefore destroyed a dirty Y.Doc with no confirmation
    // and no retention.
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const live = buildRetentionHandle(EPIC, true, 4);
    registry.acquireMounted(EPIC, () => live.handle);
    expect(registry.getUnsyncedEdits()).toHaveLength(1);

    registry.release(EPIC, "keep", {
      hostStamp: "host-a",
      ownerIdentityKey: "key-before-rotation",
    });

    // The live session is gone, but its edits are not: they are now a
    // retained buffer, reachable through the same projection every close and
    // quit gate reads.
    expect(registry.get(EPIC)).toBeNull();
    expect(registry.retainedCountForTests(EPIC)).toBe(1);
    const rows = registry.getUnsyncedEdits();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.queueSize).toBe(4);
    // Retained, not destroyed - and its transport is detached so it stops
    // dialing a host this window has left.
    expect(live.closed()).toBe(true);
  });

  it("disposes a CLEAN live handle on the same path rather than retaining an empty buffer", () => {
    // The control: retention is for unsynced edits, not for every release.
    // Retaining a clean handle would put an empty row in the quit sheet and
    // nothing would ever retire it.
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const live = buildRetentionHandle(EPIC, false, 0);
    registry.acquireMounted(EPIC, () => live.handle);

    registry.release(EPIC, "keep", {
      hostStamp: "host-a",
      ownerIdentityKey: "key-before-rotation",
    });

    expect(registry.retainedCountForTests(EPIC)).toBe(0);
    expect(registry.getUnsyncedEdits()).toHaveLength(0);
  });

  it("destroys the dirty live handle when the caller names NO identity, which is how a user change stays a security boundary", () => {
    // `null` is the decision the user-change arm takes: another person is at
    // the keyboard and no prior identity's document may survive it. The
    // rotation arm above is the one that must not.
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const live = buildRetentionHandle(EPIC, true, 4);
    registry.acquireMounted(EPIC, () => live.handle);

    registry.release(EPIC, "keep", null);

    expect(registry.retainedCountForTests(EPIC)).toBe(0);
    expect(registry.getUnsyncedEdits()).toHaveLength(0);
  });

  it("still reclaims on tab close, where the user answered for the buffer", () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const previous = buildRetentionHandle(EPIC, true, 6);
    registry.acquireMounted(EPIC, () => previous.handle);
    const next = buildRetentionHandle(EPIC, false, 0);
    registry.replaceMounted(EPIC, previous.handle, next.handle, {
      hostStamp: "host-a",
      ownerIdentityKey: "key-a",
      editsTransferredToReplacement: false,
    });

    registry.release(EPIC, "discard", null);

    // The control for the arm above: `"keep"` must not have made reclamation
    // unreachable, or the retention would simply leak instead.
    expect(registry.retainedCountForTests(EPIC)).toBe(0);
    expect(registry.getUnsyncedEdits()).toHaveLength(0);
  });
});

describe("a re-point whose edits were MERGED into the replacement", () => {
  const EPIC = "epic-transferred";

  it("disposes the outgoing handle instead of retaining a duplicate of it", () => {
    // When both snapshots name the same room,
    // `EpicSessionProvider` applies the outgoing doc into the replacement
    // under LOCAL_ORIGIN BEFORE calling this - so those edits are already
    // queued on the new handle and will sync through its transport.
    //
    // The outgoing handle is nonetheless still `isDirty`: its own store never
    // saw an acknowledgement, and never can, because `retainDirtyHandle`
    // detaches its transport. So the dirty test ALONE cannot tell "the only
    // copy of this work" from "a second copy of work the replacement now
    // owns", and retaining the second copy pins the epic as unsyncable
    // forever - the quit and update-install prompts keep naming work that
    // synced long ago, until the tab is closed.
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const outgoing = buildRetentionHandle(EPIC, true, 4);
    registry.acquireMounted(EPIC, () => outgoing.handle);
    const incoming = buildRetentionHandle(EPIC, false, 0);

    // Premise, positively: the handle being displaced really is dirty, so
    // this arm is exercising the transfer branch and not passing because
    // there was nothing to retain in the first place.
    expect(outgoing.handle.store.getState().isDirty).toBe(true);

    const replaced = registry.replaceMounted(
      EPIC,
      outgoing.handle,
      incoming.handle,
      {
        hostStamp: "host-a",
        ownerIdentityKey: "key-a",
        editsTransferredToReplacement: true,
      },
    );

    expect(replaced).toBe(true);
    expect(registry.retainedCountForTests(EPIC)).toBe(0);
    expect(registry.getUnsyncedEdits()).toHaveLength(0);
  });

  it("still retains when nothing was transferred - F10 is not weakened", () => {
    // The control. The flag must be what decides, not the re-point: an
    // identical sequence with `false` is the room-swap / sub-`@1.2` case where
    // the outgoing handle IS the only copy, and destroying it there is the
    // data loss the retention was added for.
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const outgoing = buildRetentionHandle(EPIC, true, 4);
    registry.acquireMounted(EPIC, () => outgoing.handle);
    const incoming = buildRetentionHandle(EPIC, false, 0);

    registry.replaceMounted(EPIC, outgoing.handle, incoming.handle, {
      hostStamp: "host-a",
      ownerIdentityKey: "key-a",
      editsTransferredToReplacement: false,
    });

    expect(registry.retainedCountForTests(EPIC)).toBe(1);
    expect(registry.getUnsyncedEdits()).toHaveLength(1);
  });
});

describe("held body publication is synchronous and retains real store cuts", () => {
  const EPIC = "epic-body-publication";
  const ARTIFACT = "artifact";

  async function replaceWithHeldCut(registry: OpenEpicSessionRegistry) {
    const outgoing = await openRecordedBody(EPIC);
    const successor = await openRecordedBody(EPIC);
    registry.acquireMounted(EPIC, () => outgoing.handle);
    let releases = 0;
    const held = {
      artifactId: ARTIFACT,
      source: outgoing.handle,
      sourceRecord: null,
      binding: outgoing.cut.binding,
      ownsBinding: () => true,
      release: () => {
        releases += 1;
      },
    };
    expect(outgoing.handle.readOwedBodyCuts?.(ARTIFACT)).toContain(
      outgoing.cut,
    );
    expect(
      registry.replaceMounted(EPIC, outgoing.handle, successor.handle, {
        hostStamp: "host-a",
        ownerIdentityKey: "owner-a",
        editsTransferredToReplacement: false,
        heldBodies: [held],
      }),
    ).toBe(true);
    return { outgoing, successor, held, releases: () => releases };
  }

  it("rejects a reentrant replacement during publish while the source cut remains owed", async () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const third = buildTestHandle(EPIC, false);
    const { outgoing, successor, held, releases } =
      await replaceWithHeldCut(registry);
    let nestedReplacement = true;
    let releasesObserved = 0;
    let cancelledObserved = 0;
    const cancelQueued: { current: (() => void) | null } = { current: null };
    let observeRelease: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      observeRelease = resolve;
    });

    const adopted = registry.releaseHeldArtifactBody(
      held,
      successor.handle,
      () => {
        const stop = registry.onBodyHandoffReleased(EPIC, () => {
          releasesObserved += 1;
          observeRelease();
        });
        expect(stop).not.toBeNull();
        cancelQueued.current = registry.onBodyHandoffReleased(EPIC, () => {
          cancelledObserved += 1;
        });
        nestedReplacement = registry.replaceMounted(
          EPIC,
          successor.handle,
          h(third),
          {
            hostStamp: "host-a",
            ownerIdentityKey: "owner-a",
            editsTransferredToReplacement: false,
          },
        );
        expect(releasesObserved).toBe(0);
        expect(outgoing.handle.readOwedBodyCuts?.(ARTIFACT)).toContain(
          outgoing.cut,
        );
      },
      undefined,
    );

    expect(adopted).toBe(true);
    expect(nestedReplacement).toBe(false);
    expect(releasesObserved).toBe(0);
    cancelQueued.current?.();
    await released;
    expect(releasesObserved).toBe(1);
    expect(cancelledObserved).toBe(0);
    expect(registry.onBodyHandoffReleased(EPIC, () => {})).toBeNull();
    expect(registry.get(EPIC)).toBe(successor.handle);
    expect(outgoing.cut.isOwed()).toBe(true);
    expect(releases()).toBe(1);
    outgoing.handle.dispose();
    successor.handle.dispose();
    third.handle.dispose();
  });

  it("keeps the hold and recorded cut when resident acceptance refuses", async () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const { outgoing, successor, held, releases } =
      await replaceWithHeldCut(registry);
    let published = false;

    const adopted = registry.releaseHeldArtifactBody(
      held,
      successor.handle,
      () => {
        published = true;
      },
      () => false,
    );

    expect(adopted).toBe(false);
    expect(published).toBe(false);
    expect(registry.heldArtifactBody(EPIC, ARTIFACT)).toBe(held);
    expect(outgoing.cut.isOwed()).toBe(true);
    expect(releases()).toBe(0);
    outgoing.handle.dispose();
    successor.handle.dispose();
  });

  it("keeps the recorded edit available when publish throws after observing custody", async () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const { outgoing, successor, held, releases } =
      await replaceWithHeldCut(registry);
    let custodyObserved = false;

    expect(() =>
      registry.releaseHeldArtifactBody(
        held,
        successor.handle,
        () => {
          const cuts = outgoing.handle.readOwedBodyCuts?.(ARTIFACT) ?? [];
          custodyObserved = cuts.some(
            (cut) => cut === outgoing.cut && cut.capture() !== null,
          );
          if (!custodyObserved)
            throw new Error("recorded edit custody was absent");
          throw new Error("synthetic publication fault after custody");
        },
        undefined,
      ),
    ).toThrow("synthetic publication fault after custody");

    expect(custodyObserved).toBe(true);
    expect(outgoing.handle.readOwedBodyCuts?.(ARTIFACT)).toContain(
      outgoing.cut,
    );
    expect(outgoing.cut.isOwed()).toBe(true);
    expect(releases()).toBe(1);
    outgoing.handle.dispose();
    successor.handle.dispose();
  });
});

describe("eligibility key watches the live Y.Doc title, not just metaTitle", () => {
  it("emits when the live title changes on an already-dirty session, even though metaTitle never does", () => {
    // The regression: `resolveUnsyncedTitle` PREFERS the live `Y.Doc` title
    // over `metaTitle`, but the eligibility key used to watch `metaTitle`
    // alone. A title landing in the doc on a dirty session left the key
    // unchanged, so `handleEligibilityChange` short-circuited before
    // `emit()` - the React-subscribed quit sheet kept the stale (bare
    // epicId) title while an imperative `getUnsyncedEdits()` call already
    // saw the real one.
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const EPIC = "epic-live-title-emit";
    const th = buildTestHandle(EPIC, false);
    th.handle.store.setState({ isDirty: true, unsyncedQueueSize: 1 });
    registry.acquireMounted(EPIC, () => h(th));

    let emitCount = 0;
    registry.subscribe(() => {
      emitCount += 1;
    });

    // Only the live doc title moves - `isDirty`, `unsyncedQueueSize`,
    // `isClean()` and `metaTitle` (there is no snapshot meta here at all)
    // are all unchanged. `notify()` mirrors what a real Y-doc title write
    // does to the store's subscription, per its own doc comment above.
    seedEpicTitle(h(th), "Renamed while dirty");
    th.notify();

    expect(emitCount).toBeGreaterThan(0);
    // The reader that was already correct stays correct - this proves the
    // fix is about the emit gate firing, not about the title value itself.
    const rows = registry.getUnsyncedEdits();
    expect(rows.find((row) => row.epicId === EPIC)?.title).toBe(
      "Renamed while dirty",
    );
  });

  it("does not emit again when neither the live title nor any other key field moves", () => {
    // The control: a `notify()` that changes nothing observable must stay
    // silent, or the fix above would just be "always emit" wearing a title
    // check - which defeats the whole per-keystroke gating this key exists
    // for.
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const EPIC = "epic-live-title-no-emit";
    const th = buildTestHandle(EPIC, false);
    th.handle.store.setState({ isDirty: true, unsyncedQueueSize: 1 });
    registry.acquireMounted(EPIC, () => h(th));

    let emitCount = 0;
    registry.subscribe(() => {
      emitCount += 1;
    });

    th.notify();

    expect(emitCount).toBe(0);
  });
});
