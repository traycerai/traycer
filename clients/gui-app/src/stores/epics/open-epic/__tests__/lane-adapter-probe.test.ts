/**
 * A relay with unresolved method support first opens the status probe. A
 * successful probe unlocks the records lane, and a refusal closes the
 * required lanes while keeping the replica and unacknowledged body work.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { encodeDocStateVectorBase64 } from "../runtime/dirty-watermark";
import { EPIC_LANE_METHODS } from "@traycer-clients/shared/epic-lanes";
import type {
  EpicStateStreamClientFactory,
  EpicStatusStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes";
import type {
  EpicStateSnapshotFrame,
  EpicStateStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type {
  EpicStatusSnapshotFrame,
  EpicStatusStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import type { EpicMigrationStatus } from "@traycer/protocol/host/epic/status-subscribe";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import type { ArtifactStreamClientFactory } from "@traycer-clients/shared/epic-lanes";
import type { ArtifactStreamCallbacks } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import {
  artifactSubscribeServerFrameSchemaV10,
  artifactSubscribeServerFrameSchemaV15,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import {
  createEpicReplicaRuntime,
  type EpicLaneSelectionSources,
  type EpicReplicaRuntime,
} from "../runtime/epic-replica-runtime";
import type { EpicMethodSupportReader } from "../runtime/epic-adapter-selection";
import type {
  EpicWriteCommandIntent,
  EpicWriteCommandSent,
} from "../runtime/epic-write-command";
import { createRendererRuntimeEnvironment } from "../runtime/runtime-environment";
import { createRecordingAccountingPort } from "../runtime/__tests__/accounting-port-fixture";
import {
  createBatchingDelivery,
  type EpicRuntimeDelivery,
} from "../runtime/projection-delivery";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";

// ── A controllable support reader ───────────────────────────────────────────

interface SupportController {
  readonly support: EpicMethodSupportReader;
  readonly subscribeSupport: (listener: () => void) => () => void;
  set(method: string, value: StreamMethodSupport): void;
  /** Fire every listener registered through `subscribeSupport`. */
  notify(): void;
}

/** Defaults to `"unknown"` for any method never explicitly `set`. */
function createSupportController(): SupportController {
  const values = new Map<string, StreamMethodSupport>();
  const listeners = new Set<() => void>();
  return {
    support: (method) => values.get(method) ?? "unknown",
    subscribeSupport: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(method, value) {
      values.set(method, value);
    },
    notify() {
      for (const listener of listeners) listener();
    },
  };
}

function markAllLaneMethodsSupported(support: SupportController): void {
  for (const method of EPIC_LANE_METHODS) support.set(method, "supported");
}

/**
 * The relay transport, as a value a test CANNOT shortcut.
 *
 * `RemoteStreamClient.getMethodSupport` answers `"unknown"` forever - the mux
 * resolves an incompatible method as a fatal on the subscribe attempt rather
 * than as a queryable pre-check - and its listeners never fire, because there
 * is nothing to report. This is deliberately a frozen literal with no `set`
 * and no `notify` in scope: an earlier version of this pin used the mutable
 * controller and resolved support BY HAND, which drove the manifest branch and
 * left the relay invariant the test is named for completely unpinned.
 */
const FOREVER_UNKNOWN_SUPPORT: {
  readonly support: EpicMethodSupportReader;
  readonly subscribeSupport: (listener: () => void) => () => void;
} = Object.freeze({
  support: () => "unknown",
  subscribeSupport: () => () => {},
});

interface CountingArtifactFactory {
  callbacks(artifactId: string): ArtifactStreamCallbacks;
  readonly factory: ArtifactStreamClientFactory;
  openCount(): number;
  /**
   * How many constructed body clients have had `close()` invoked, summed
   * across every artifact this factory has ever built one for.
   *
   * Added for the lease-closure idempotency pin below - no pre-existing test
   * in this file reads it, and `close()` itself stays a no-op otherwise.
   */
  closeCount(): number;
  nextClose(): Promise<void>;
  /**
   * Deliver a terminal `staleAuthorityEpoch` for the named body, the way the
   * host does when the generation it attached under is no longer served.
   */
  deliverStaleAuthorityEpoch(artifactId: string): void;
  /**
   * Resolve the named body as method-incompatible, the way the mux does when
   * `artifact.subscribe` itself is refused - a statement about the ARM, not
   * the tile. Keyed per artifact because more than one body lane may be open
   * at once, each with its own captured callbacks.
   */
  deliverMethodUnsupported(artifactId: string): void;
}

/**
 * The body-lane factory, capturing each constructed body's OWN callbacks -
 * keyed by artifact id - so a test can deliver frames to one tile among
 * several without disturbing the others.
 */
function createCountingArtifactFactory(): CountingArtifactFactory {
  let opens = 0;
  let closes = 0;
  let closed = Promise.withResolvers<void>();
  const live = new Map<string, ArtifactStreamCallbacks>();
  const factory: ArtifactStreamClientFactory = ({ artifactId, callbacks }) => {
    opens += 1;
    live.set(artifactId, callbacks);
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      close: () => {
        closes += 1;
        closed.resolve();
        closed = Promise.withResolvers<void>();
      },
    };
  };
  function requireLive(artifactId: string): ArtifactStreamCallbacks {
    const callbacks = live.get(artifactId);
    if (callbacks === undefined) {
      throw new Error(`no artifact client was constructed for ${artifactId}`);
    }
    return callbacks;
  }
  return {
    factory,
    openCount: () => opens,
    closeCount: () => closes,
    nextClose: () => closed.promise,
    callbacks: requireLive,
    deliverStaleAuthorityEpoch(artifactId): void {
      const callbacks = requireLive(artifactId);
      const parsed = artifactSubscribeServerFrameSchemaV10.parse({
        kind: "unavailable",
        hasBinaryPayload: false,
        authorityEpoch: "epoch-1",
        artifactId,
        code: "staleAuthorityEpoch",
        reason: "the epic replica was replaced",
        terminal: true,
      });
      if (parsed.kind !== "unavailable") {
        throw new Error(`expected an unavailable frame, got ${parsed.kind}`);
      }
      callbacks.onUnavailable(parsed);
    },
    deliverMethodUnsupported(artifactId): void {
      const callbacks = requireLive(artifactId);
      callbacks.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "INCOMPATIBLE",
            reason: "artifact.subscribe is not served by this host",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
    },
  };
}

// ── Counting factories - trivial and honest, per the shared adapters' own
//    factory contracts ("(epicId, callbacks) => { close(): void }") ─────────

interface CountingStatusFactory {
  readonly factory: EpicStatusStreamClientFactory;
  openCount(): number;
  closeCount(): number;
  nextClose(): Promise<void>;
  deliverSnapshot(): void;
  deliverMethodUnsupported(): void;
}

function createCountingStatusFactory(): CountingStatusFactory {
  let opens = 0;
  let closes = 0;
  let closed = Promise.withResolvers<void>();
  let live: EpicStatusStreamCallbacks | null = null;
  const factory: EpicStatusStreamClientFactory = (_epicId, callbacks) => {
    opens += 1;
    live = callbacks;
    return {
      close: () => {
        closes += 1;
        closed.resolve();
        closed = Promise.withResolvers<void>();
      },
    };
  };
  return {
    factory,
    openCount: () => opens,
    closeCount: () => closes,
    nextClose: () => closed.promise,
    /**
     * Deliver the control lane's first frame, the way a served subscription
     * does. This is the SUCCESS signal the probe reads: a frame can only
     * arrive if the host is serving the method.
     */
    deliverSnapshot(): void {
      if (live === null) throw new Error("no status client was constructed");
      live.onSnapshot(statusSnapshotFrame(), true);
    },
    /**
     * Resolve the subscribe as method-incompatible, the way the mux does -
     * a fatal close carrying `INCOMPATIBLE`, which `isMethodIncompatibleClose`
     * is the shared predicate for. This is the only capability evidence a
     * REMOTE session ever produces.
     */
    deliverMethodUnsupported(): void {
      if (live === null) throw new Error("no status client was constructed");
      live.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "INCOMPATIBLE",
            reason: "epic.status.subscribe is not served by this host",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
    },
  };
}

/**
 * A real control-lane snapshot, built through the wire schema's own `parse`.
 *
 * Hand-rolling the object would let a field drift out of the contract without
 * any test noticing - vitest does not type-check - so this goes through the
 * exported discriminated union and narrows the result.
 */
function statusSnapshotFrame(): EpicStatusSnapshotFrame {
  const parsed = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    // The text-only marker every frame on the two RECORD lanes carries.
    // Omitting it is a parse error, which is the point of building this
    // through the schema instead of by hand.
    hasBinaryPayload: false,
    authorityEpoch: "epoch-1",
    securityEpoch: 1,
    permissionRole: "owner",
    cloudSyncStatus: "connected",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a snapshot frame, got ${parsed.kind}`);
  }
  return parsed;
}

interface CountingStateFactory {
  readonly factory: EpicStateStreamClientFactory;
  openCount(): number;
  closeCount(): number;
  /** The records lane's lead frame, which joins the control lane's role to the task state. */
  deliverSnapshot(): void;
  /**
   * Resolve the records lane as method-incompatible, the way the mux does for
   * a lane behind a flag or a rolling upgrade - a fatal close carrying
   * `INCOMPATIBLE`. Mirrors `CountingStatusFactory.deliverMethodUnsupported`:
   * this is the only capability evidence a REMOTE session ever produces for
   * this lane.
   */
  deliverMethodUnsupported(): void;
}

function createCountingStateFactory(): CountingStateFactory {
  let opens = 0;
  let closes = 0;
  let live: EpicStateStreamCallbacks | null = null;
  const factory: EpicStateStreamClientFactory = (
    _epicId,
    callbacks,
    _resumeProvider,
  ) => {
    opens += 1;
    live = callbacks;
    return {
      close: () => {
        closes += 1;
      },
    };
  };
  return {
    factory,
    openCount: () => opens,
    closeCount: () => closes,
    deliverSnapshot(): void {
      if (live === null) throw new Error("no state client was constructed");
      live.onSnapshot(stateSnapshotFrameAt("epoch-1", "cold", 1));
    },
    deliverMethodUnsupported(): void {
      if (live === null) throw new Error("no state client was constructed");
      live.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "INCOMPATIBLE",
            reason: "epic.state.subscribe is not served by this host",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
    },
  };
}

/** Counts how often the runtime tells the app that the task loads again. */
function createReloadCountingDelivery(): {
  readonly delivery: EpicRuntimeDelivery;
  readonly reloadCount: () => number;
} {
  const inner = createBatchingDelivery(() => {});
  let reloads = 0;
  return {
    delivery: {
      ...inner,
      publish: (patch) => {
        if (patch.snapshotLoaded === false) reloads += 1;
        inner.publish(patch);
      },
    },
    reloadCount: () => reloads,
  };
}

interface RuntimeRig {
  readonly runtime: EpicReplicaRuntime;
  readonly reloadCount: () => number;
  readonly status: CountingStatusFactory;
  readonly state: CountingStateFactory;
  /** `null` on the forever-unknown rig - there is nothing to control. */
  readonly support: SupportController | null;
  readonly artifacts: CountingArtifactFactory;
}

let nextEpicSequence = 0;

/**
 * The two support sources a pin may run against.
 *
 * `"forever-unknown"` is the relay case and hands back NO controller, so a test
 * on it physically cannot resolve support by hand - which is the mistake the
 * first version of this suite made.
 */
type SupportMode = "forever-unknown" | "controllable";

function buildSupportSource(mode: SupportMode): SupportController | null {
  return mode === "controllable" ? createSupportController() : null;
}

function buildRuntimeRig(mode: SupportMode, userId: string | null): RuntimeRig {
  nextEpicSequence += 1;
  const status = createCountingStatusFactory();
  const state = createCountingStateFactory();
  const artifacts = createCountingArtifactFactory();
  const support = buildSupportSource(mode);
  const laneSelection: EpicLaneSelectionSources = {
    support: support?.support ?? FOREVER_UNKNOWN_SUPPORT.support,
    subscribeSupport:
      support?.subscribeSupport ?? FOREVER_UNKNOWN_SUPPORT.subscribeSupport,
    stateStreamClientFactory: state.factory,
    statusStreamClientFactory: status.factory,
    artifactStreamClientFactory: artifacts.factory,
    unaries: absentLaneUnaries(),
  };
  const { delivery, reloadCount } = createReloadCountingDelivery();
  const runtime = createEpicReplicaRuntime({
    epicId: `epic-lane-probe-${nextEpicSequence}`,
    environment: createRendererRuntimeEnvironment(),
    delivery,
    accounting: createRecordingAccountingPort(),
    getCurrentUserId: () => userId,
    onAuthError: null,
    commandIdFactory: { next: () => "command-id" },
    writeCommandSender: {
      currentHostId: () => null,
      send: (_commandId: string, _intent: EpicWriteCommandIntent) =>
        Promise.reject<EpicWriteCommandSent>(
          new Error("write command sender not exercised in this suite"),
        ),
    },
    laneSelection,
  });
  return { runtime, reloadCount, status, state, support, artifacts };
}

/**
 * Narrow the rig's nullable controller for the `"controllable"` pins.
 *
 * A throw rather than a non-null assertion: the two are the same claim, but
 * this one states which rig the caller asked for when it is wrong.
 */
function requireSupport(rig: RuntimeRig): SupportController {
  if (rig.support === null) {
    throw new Error("this rig was built forever-unknown and has no controller");
  }
  return rig.support;
}

describe("lane adapter probe - forever-unknown support must still reach the lanes", () => {
  const runtimes: EpicReplicaRuntime[] = [];

  afterEach(() => {
    // `dispose()` is idempotent, so this is safe whether or not a test already
    // tore its own runtime down.
    for (const runtime of runtimes.splice(0)) {
      runtime.dispose();
    }
  });

  it("(a) the relay case: forever-unknown support installs the lanes off the PROBE'S OWN OUTCOME, adopting its stream", () => {
    const rig = buildRuntimeRig("forever-unknown", null);
    runtimes.push(rig.runtime);

    rig.runtime.start();

    // Only the status probe may open until a host answers it.
    expect(rig.status.openCount()).toBe(1);
    expect(rig.state.openCount()).toBe(0);

    // The host serves the subscription: its first control frame arrives.
    //
    // This is the ONLY thing that happens. Support is still `"unknown"` for
    // every method and no listener ever fires - `FOREVER_UNKNOWN_SUPPORT` has
    // no `set` and no `notify` to reach. So if the runtime installed the arm
    // by re-reading the manifest, nothing here could ever make it do so, and
    // the epic would never render. That is the relay stall this pin exists
    // for, and resolving support by hand is precisely how a previous version
    // of this test hid it.
    rig.status.deliverSnapshot();

    // The lanes are now fully attached: a state client was constructed...
    expect(rig.state.openCount()).toBe(1);
    // ...and the status client count is STILL exactly 1 - the probe's stream
    // was adopted, not replaced. A fix that opened a second status stream on
    // resolution would still look like it "worked" and must fail here.
    expect(rig.status.openCount()).toBe(1);
    // Nothing asked for a body, so no body lane opened.
    expect(rig.artifacts.openCount()).toBe(0);
  });

  it("keeps the original body demand when an extra lease comes and goes during refusal", async () => {
    const rig = buildRuntimeRig("forever-unknown", "local-editor");
    runtimes.push(rig.runtime);
    rig.runtime.start();
    rig.status.deliverSnapshot();
    rig.state.deliverSnapshot();
    const release = rig.runtime.acquireArtifactBodyLease("art-1");
    expect(rig.artifacts.openCount()).toBe(1);

    const statusClosed = rig.status.nextClose();
    rig.state.deliverMethodUnsupported();
    await statusClosed;
    expect(rig.artifacts.closeCount()).toBe(1);

    const releaseDuplicate = rig.runtime.acquireArtifactBodyLease("art-1");
    expect(rig.artifacts.openCount()).toBe(1);
    releaseDuplicate();

    rig.runtime.requestFreshSnapshot(false);
    rig.status.deliverSnapshot();
    rig.state.deliverSnapshot();
    expect(rig.artifacts.openCount()).toBe(2);
    expect(rig.artifacts.closeCount()).toBe(1);

    release();
    expect(rig.artifacts.closeCount()).toBe(2);
  });

  it("reopens once when fresh positive support follows a refusal on an installed connection", async () => {
    const rig = buildRuntimeRig("controllable", "local-editor");
    runtimes.push(rig.runtime);
    const support = requireSupport(rig);
    markAllLaneMethodsSupported(support);
    rig.runtime.start();
    rig.status.deliverSnapshot();
    rig.state.deliverSnapshot();
    const release = rig.runtime.acquireArtifactBodyLease("art-1");
    const reloads = rig.reloadCount();

    const statusClosed = rig.status.nextClose();
    rig.state.deliverMethodUnsupported();
    await statusClosed;
    support.notify();
    expect(rig.status.openCount()).toBe(1);
    expect(rig.state.openCount()).toBe(1);

    for (const method of EPIC_LANE_METHODS) support.set(method, "unknown");
    support.notify();
    expect(rig.status.openCount()).toBe(1);
    expect(rig.state.openCount()).toBe(1);

    support.set("epic.status.subscribe", "supported");
    support.set("epic.state.subscribe", "supported");
    support.notify();
    expect(rig.status.openCount()).toBe(1);
    expect(rig.state.openCount()).toBe(1);

    support.set("artifact.subscribe", "supported");
    support.notify();
    expect(rig.status.openCount()).toBe(2);
    expect(rig.state.openCount()).toBe(2);
    rig.status.deliverSnapshot();
    rig.state.deliverSnapshot();
    expect(rig.artifacts.openCount()).toBe(2);
    expect(rig.reloadCount()).toBe(reloads);

    support.notify();
    expect(rig.status.openCount()).toBe(2);
    expect(rig.state.openCount()).toBe(2);
    release();
  });

  it("closes a refused relay probe and opens a fresh probe on explicit Retry", async () => {
    const rig = buildRuntimeRig("forever-unknown", null);
    runtimes.push(rig.runtime);
    rig.runtime.start();

    const statusClosed = rig.status.nextClose();
    rig.status.deliverMethodUnsupported();
    await statusClosed;
    expect(rig.status.closeCount()).toBe(1);
    expect(rig.state.openCount()).toBe(0);

    rig.runtime.requestFreshSnapshot(false);
    expect(rig.status.openCount()).toBe(2);
    expect(rig.state.openCount()).toBe(0);
    rig.status.deliverSnapshot();
    expect(rig.state.openCount()).toBe(1);
  });

  it("keeps installed lanes during a reconnect with unresolved support", () => {
    const rig = buildRuntimeRig("controllable", null);
    runtimes.push(rig.runtime);
    const support = requireSupport(rig);
    markAllLaneMethodsSupported(support);
    rig.runtime.start();
    rig.status.deliverSnapshot();
    const reloads = rig.reloadCount();

    for (const method of EPIC_LANE_METHODS) support.set(method, "unknown");
    support.notify();

    expect(rig.status.openCount()).toBe(1);
    expect(rig.state.openCount()).toBe(1);
    expect(rig.status.closeCount()).toBe(0);
    expect(rig.state.closeCount()).toBe(0);
    expect(rig.reloadCount()).toBe(reloads);
  });

  it("(e) a body stream that names a newer epoch puts the task back to loading", () => {
    const rig = buildRuntimeRig("forever-unknown", null);
    runtimes.push(rig.runtime);

    rig.runtime.start();
    rig.status.deliverSnapshot();
    expect(rig.state.openCount()).toBe(1);

    rig.state.deliverSnapshot();

    // Open one body, so a body lane exists to report a stale epoch.
    const release = rig.runtime.acquireArtifactBodyLease("art-1");
    expect(rig.artifacts.openCount()).toBe(1);

    const before = rig.reloadCount();

    // ONE frame, which the adapter reports through TWO paths: its translated
    // `doc-unavailable` (which `lane-body-translation` turns into
    // `replace-replica`) and its own explicit `requestReplacement` right
    // after. Both are true statements about the same event.
    rig.artifacts.deliverStaleAuthorityEpoch("art-1");

    expect(rig.reloadCount()).toBe(before + 1);

    release();
  });

  describe("(c) the already-resolved paths are unchanged", () => {
    it("support already confirmed at start attaches both task lanes directly", () => {
      const rig = buildRuntimeRig("controllable", null);
      runtimes.push(rig.runtime);
      markAllLaneMethodsSupported(requireSupport(rig));

      rig.runtime.start();

      expect(rig.state.openCount()).toBe(1);
    });
  });

  describe("(d) teardown with a probe outstanding does not leak", () => {
    it("dispose() closes the probe's status client", () => {
      const rig = buildRuntimeRig("forever-unknown", null);
      runtimes.push(rig.runtime);

      rig.runtime.start();
      expect(rig.status.openCount()).toBe(1);
      expect(rig.status.closeCount()).toBe(0);

      rig.runtime.dispose();

      expect(rig.status.closeCount()).toBe(1);
    });

    it("detachTransport() closes the probe's status client", () => {
      const rig = buildRuntimeRig("forever-unknown", null);
      runtimes.push(rig.runtime);

      rig.runtime.start();
      expect(rig.status.openCount()).toBe(1);
      expect(rig.status.closeCount()).toBe(0);

      rig.runtime.detachTransport();

      expect(rig.status.closeCount()).toBe(1);
    });
  });

  it("closes the status lane when the records lane refuses an unresolved transport", async () => {
    const rig = buildRuntimeRig("forever-unknown", null);
    runtimes.push(rig.runtime);
    rig.runtime.start();
    rig.status.deliverSnapshot();
    expect(rig.state.openCount()).toBe(1);

    const statusClosed = rig.status.nextClose();
    rig.state.deliverMethodUnsupported();

    await statusClosed;
    expect(rig.status.closeCount()).toBe(1);
    expect(rig.state.closeCount()).toBe(1);
    expect(rig.state.openCount()).toBe(1);
  });

  it("closes all three open bodies on one incompatibility without replacing the replica", async () => {
    const rig = buildRuntimeRig("forever-unknown", null);
    runtimes.push(rig.runtime);
    rig.runtime.start();
    rig.status.deliverSnapshot();
    const releaseA = rig.runtime.acquireArtifactBodyLease("art-1");
    const releaseB = rig.runtime.acquireArtifactBodyLease("art-2");
    const releaseC = rig.runtime.acquireArtifactBodyLease("art-3");
    expect(rig.artifacts.openCount()).toBe(3);
    const reloads = rig.reloadCount();

    const bodyClosed = rig.artifacts.nextClose();
    rig.artifacts.deliverMethodUnsupported("art-1");

    await bodyClosed;
    expect(rig.artifacts.closeCount()).toBe(3);
    expect(rig.state.closeCount()).toBe(1);
    expect(rig.status.closeCount()).toBe(1);
    expect(rig.reloadCount()).toBe(reloads);

    releaseA();
    releaseB();
    releaseC();
  });

  it("(j) acquireArtifactBodyLease's lease closure is idempotent on the demand half, not just the tier half", () => {
    const rig = buildRuntimeRig("forever-unknown", null);
    runtimes.push(rig.runtime);

    rig.runtime.start();
    rig.status.deliverSnapshot();
    expect(rig.state.openCount()).toBe(1);

    // Two independent runtime leases on the SAME artifact - a canvas tile and
    // the mobile switcher's preview both wanting "art-1" open at once is the
    // ordinary case `EpicArtifactBodyLanes.release`'s own doc names.
    const releaseA = rig.runtime.acquireArtifactBodyLease("art-1");
    const releaseB = rig.runtime.acquireArtifactBodyLease("art-1");
    // One body client, not two: the second `ensureAttached` finds the lane
    // already open under the observed epoch and only adds demand.
    expect(rig.artifacts.openCount()).toBe(1);
    expect(rig.artifacts.closeCount()).toBe(0);

    // Lease A's own closure invoked TWICE - the `finally` backstop shape the
    // fix's doc comment names (an early release followed by a defensive
    // re-release on the same holder). The tier lease already guards itself
    // internally, so this is entirely about the demand half.
    releaseA();
    releaseA();

    // Still open: lease B never released and still wants this body. Without
    // the `released` flag the second `releaseA()` call is a second,
    // unguarded `laneArm.bodies.release("art-1", ...)`, which drives demand
    // 2 -> 1 -> 0 and closes a body lease B is still using - this is the
    // assertion that catches it; it reads 1 here without the fix.
    expect(rig.artifacts.closeCount()).toBe(0);

    // Lease B releases once. Demand is now genuinely at zero.
    releaseB();

    expect(rig.artifacts.closeCount()).toBe(1);
  });
});

// ── Replacement coalescing (FIX B) and resume-too-old scope (FIX C) ────────
//
// A separate rig from `buildRuntimeRig` above: those factories only ever
// deliver ONE hardcoded epoch-1 snapshot (`deliverSnapshot()`), which is
// enough for the probe-wiring pins above but cannot drive a SECOND epoch
// change, a chosen `basis`, or a migration state - all three of which these
// two fixes need. `ControllableStatusFactory` / `ControllableStateFactory`
// expose the raw captured callbacks instead, so a test can deliver whatever
// sequence of frames the fix's contract names.

function statusSnapshotFrameAt(
  authorityEpoch: string,
  migration: EpicMigrationStatus | null,
): EpicStatusSnapshotFrame {
  const parsed = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch,
    securityEpoch: 1,
    permissionRole: "owner",
    cloudSyncStatus: "connected",
    dirty: false,
    migration,
    deletion: { state: "none" },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a status snapshot, got ${parsed.kind}`);
  }
  return parsed;
}

function stateSnapshotFrameAt(
  authorityEpoch: string,
  basis: "cold" | "resumeTooOld" | "authorityEpochChanged",
  position: number,
): EpicStateSnapshotFrame {
  const parsed = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch,
    basis,
    position,
    reconciledWithCloud: true,
    artifactRecords: [],
    deletedArtifacts: [],
    commentThreads: [],
    epicMeta: {
      revision: 1,
      meta: { title: "Coalescing epic", updatedAt: 1000 },
    },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a state snapshot, got ${parsed.kind}`);
  }
  return parsed;
}

interface ControllableStatusFactory {
  readonly factory: EpicStatusStreamClientFactory;
  /** The control lane's transport reaching `"open"`. */
  open(): void;
  deliverSnapshot(frame: EpicStatusSnapshotFrame): void;
}

function createControllableStatusFactory(): ControllableStatusFactory {
  let live: EpicStatusStreamCallbacks | null = null;
  const factory: EpicStatusStreamClientFactory = (_epicId, callbacks) => {
    live = callbacks;
    return { close: () => undefined };
  };
  function requireLive(): EpicStatusStreamCallbacks {
    if (live === null) throw new Error("no status client was constructed");
    return live;
  }
  return {
    factory,
    open: () => requireLive().onConnectionStatus("open", null, null, null),
    deliverSnapshot: (frame) => requireLive().onSnapshot(frame, true),
  };
}

interface ControllableStateFactory {
  readonly factory: EpicStateStreamClientFactory;
  /** The records lane's transport reaching `"open"`. */
  open(): void;
  deliverSnapshot(frame: EpicStateSnapshotFrame): void;
}

function createControllableStateFactory(): ControllableStateFactory {
  let live: EpicStateStreamCallbacks | null = null;
  const factory: EpicStateStreamClientFactory = (_epicId, callbacks) => {
    live = callbacks;
    return { close: () => undefined };
  };
  function requireLive(): EpicStateStreamCallbacks {
    if (live === null) throw new Error("no state client was constructed");
    return live;
  }
  return {
    factory,
    open: () => requireLive().onConnectionStatus("open", null, null, null),
    deliverSnapshot: (frame) => requireLive().onSnapshot(frame),
  };
}

interface CoalescingRig {
  readonly runtime: EpicReplicaRuntime;
  readonly reloadCount: () => number;
  readonly status: ControllableStatusFactory;
  readonly state: ControllableStateFactory;
  readonly sentCommandCount: () => number;
}

/**
 * A lane-capable runtime with CONTROLLABLE status/state factories and a
 * recording write-command sender, for driving replacement coalescing
 * (FIX B) and the `resume-too-old` scope (FIX C) directly. Support is marked
 * fully supported before `start()`, so both lanes attach immediately -
 * unlike `buildRuntimeRig`, this rig is not about arm SELECTION.
 */
function buildCoalescingRig(): CoalescingRig {
  nextEpicSequence += 1;
  const status = createControllableStatusFactory();
  const state = createControllableStateFactory();
  const artifacts = createCountingArtifactFactory();
  const support = createSupportController();
  markAllLaneMethodsSupported(support);
  const laneSelection: EpicLaneSelectionSources = {
    support: support.support,
    subscribeSupport: support.subscribeSupport,
    stateStreamClientFactory: state.factory,
    statusStreamClientFactory: status.factory,
    artifactStreamClientFactory: artifacts.factory,
    unaries: absentLaneUnaries(),
  };
  let sentCommands = 0;
  let nextCommandId = 0;
  const { delivery, reloadCount } = createReloadCountingDelivery();
  const runtime = createEpicReplicaRuntime({
    epicId: `epic-replacement-coalescing-${nextEpicSequence}`,
    environment: createRendererRuntimeEnvironment(),
    delivery,
    accounting: createRecordingAccountingPort(),
    getCurrentUserId: () => null,
    onAuthError: null,
    commandIdFactory: {
      next: () => `coalescing-command-${(nextCommandId += 1)}`,
    },
    writeCommandSender: {
      currentHostId: () => "coalescing-test-host",
      send: (_commandId: string, _intent: EpicWriteCommandIntent) => {
        sentCommands += 1;
        return Promise.resolve({ hostId: "coalescing-test-host", lane: null });
      },
    },
    laneSelection,
  });
  return {
    runtime,
    reloadCount,
    status,
    state,
    sentCommandCount: () => sentCommands,
  };
}

/** Drains the command queue's async send chain - native Promises only, so one step of the fake clock flushes it regardless of chain depth. */
async function flushMicrotasks(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

/** A rebuild too many forgets that this person may write, and nothing leaves. */
async function expectWritesStillSent(rig: CoalescingRig): Promise<void> {
  const before = rig.sentCommandCount();
  rig.runtime.enqueueWriteCommand({
    kind: "update-epic-title",
    title: "after the replacement",
    updatedAt: 1000,
  });
  await flushMicrotasks();
  expect(rig.sentCommandCount()).toBe(before + 1);
}

describe("replacement coalescing across the state and status lanes (FIX B)", () => {
  const runtimes: EpicReplicaRuntime[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const runtime of runtimes.splice(0)) runtime.dispose();
    vi.useRealTimers();
  });

  it("the state lane and the status lane both reporting the SAME authority epoch rebuild the replica exactly ONCE", async () => {
    const rig = buildCoalescingRig();
    runtimes.push(rig.runtime);
    rig.runtime.start();
    rig.status.open();
    rig.state.open();

    // Establish epoch-1 on both lanes; the first snapshot on each lane never
    // requests a replacement.
    rig.status.deliverSnapshot(statusSnapshotFrameAt("epoch-1", null));
    rig.state.deliverSnapshot(stateSnapshotFrameAt("epoch-1", "cold", 1));
    const before = rig.reloadCount();

    // ONE authority transition, reported by BOTH lanes. The status lane's
    // own epoch fold fires first and requests the replacement; its own
    // emits (control-snapshot-complete, permission-changed, ...) are the
    // "accompanying frame" that used to clear the OLD reason-keyed guard
    // (`noteInboundFrameApplied`, which ran on every inbound frame applied).
    // The state lane then reports the very same epoch change and must be
    // coalesced against the transition TOKEN, not re-cleared by the status
    // lane's own emit landing first.
    rig.status.deliverSnapshot(statusSnapshotFrameAt("epoch-2", null));
    rig.state.deliverSnapshot(
      stateSnapshotFrameAt("epoch-2", "authorityEpochChanged", 2),
    );

    // Exactly one rebuild for the one true occurrence. Under the old guard
    // this read `before + 2`: the status lane's own accompanying snapshot
    // cleared its reason-keyed latch microseconds after requesting, so the
    // state lane's report of the SAME epoch change fired a second,
    // guard-erasing `resetAllPlanes`.
    expect(rig.reloadCount()).toBe(before + 1);
    await expectWritesStillSent(rig);
  });

  it("two reports naming DIFFERENT reasons for the same epoch still collapse to ONE rebuild", async () => {
    const rig = buildCoalescingRig();
    runtimes.push(rig.runtime);
    rig.runtime.start();
    rig.status.open();
    rig.state.open();

    // epoch-1, with a migration RUNNING - the fact that makes the status
    // lane call the upcoming epoch change "migration-completed" rather than
    // a bare "authority-epoch-changed".
    rig.status.deliverSnapshot(
      statusSnapshotFrameAt("epoch-1", { state: "running", progress: null }),
    );
    rig.state.deliverSnapshot(stateSnapshotFrameAt("epoch-1", "cold", 1));
    const before = rig.reloadCount();

    // The status lane names this transition "migration-completed" (a
    // migration was in flight under the previous epoch); the state lane,
    // which has no memory of the migration, always calls the same
    // transition "authority-epoch-changed". Both build
    // `authorityEpochTransition("epoch-2")`, and it is the TOKEN the
    // runtime coalesces on - a reason-keyed guard could never recognise
    // these two strings as one occurrence at all.
    rig.status.deliverSnapshot(statusSnapshotFrameAt("epoch-2", null));
    rig.state.deliverSnapshot(
      stateSnapshotFrameAt("epoch-2", "authorityEpochChanged", 2),
    );

    expect(rig.reloadCount()).toBe(before + 1);
    await expectWritesStillSent(rig);
  });

  it("a LATER, genuinely different epoch still rebuilds - the anti-latch control", async () => {
    const rig = buildCoalescingRig();
    runtimes.push(rig.runtime);
    rig.runtime.start();
    rig.status.open();
    rig.state.open();

    rig.status.deliverSnapshot(statusSnapshotFrameAt("epoch-1", null));
    rig.state.deliverSnapshot(stateSnapshotFrameAt("epoch-1", "cold", 1));
    const before = rig.reloadCount();

    // epoch-1 -> epoch-2, reported by both lanes and coalesced to one rebuild.
    rig.status.deliverSnapshot(statusSnapshotFrameAt("epoch-2", null));
    rig.state.deliverSnapshot(
      stateSnapshotFrameAt("epoch-2", "authorityEpochChanged", 2),
    );
    expect(rig.reloadCount()).toBe(before + 1);

    // epoch-2 -> epoch-3: a SECOND, genuinely different transition. Without
    // this control a guard that simply never released (a latch, rather than
    // a coalescer) would also read as "exactly one rebuild" on the tests
    // above - it would just never rebuild again for the rest of the session.
    rig.status.deliverSnapshot(statusSnapshotFrameAt("epoch-3", null));
    rig.state.deliverSnapshot(
      stateSnapshotFrameAt("epoch-3", "authorityEpochChanged", 3),
    );

    expect(rig.reloadCount()).toBe(before + 2);
    await expectWritesStillSent(rig);
  });
});

describe("resume-too-old replacement scope (FIX C)", () => {
  const runtimes: EpicReplicaRuntime[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const runtime of runtimes.splice(0)) runtime.dispose();
    vi.useRealTimers();
  });

  it("does not clear the write gate, unlike an authority-epoch-changed replacement", async () => {
    const rig = buildCoalescingRig();
    runtimes.push(rig.runtime);
    rig.runtime.start();

    // Transport BEFORE the snapshots - opening after would wipe the
    // freshness the status snapshot is about to establish (see
    // `lane-arm-open-cycle.test.ts`'s `openLaneRig` for the same rule).
    rig.status.open();
    rig.state.open();
    // The status lane's snapshot is what adopts the role and opens the
    // write gate on the lane arm; the state lane's own snapshot never
    // touches control facts at all (FIX D's own point).
    rig.status.deliverSnapshot(statusSnapshotFrameAt("epoch-1", null));
    rig.state.deliverSnapshot(stateSnapshotFrameAt("epoch-1", "cold", 1));

    // The write gate is open: a command enqueued now is delivered.
    expect(
      rig.runtime.enqueueWriteCommand({
        kind: "update-epic-title",
        title: "before any replacement",
        updatedAt: 1000,
      }),
    ).not.toBeNull();
    await flushMicrotasks();
    expect(rig.sentCommandCount()).toBe(1);

    // A resume-too-old reply on the STATE lane, under the SAME authority
    // epoch: the offered cursor could no longer be served, which
    // `resetStateRecordsOnly` treats as a records-plane-only fact and never
    // reaches `control.beginAuthorityReplacementCycle()`. Driven through the
    // state lane
    // ALONE (never touching the status lane again) so nothing here can be
    // explained by the status lane's own accompanying snapshot.
    rig.state.deliverSnapshot(
      stateSnapshotFrameAt("epoch-1", "resumeTooOld", 2),
    );

    expect(
      rig.runtime.enqueueWriteCommand({
        kind: "update-epic-title",
        title: "after resume-too-old",
        updatedAt: 2000,
      }),
    ).not.toBeNull();
    await flushMicrotasks();
    // Still delivered: the control snapshot/role this cycle already adopted
    // were never touched.
    expect(rig.sentCommandCount()).toBe(2);

    // Contrast, driven the SAME way (through the state lane alone): a
    // genuine authority-epoch-changed replacement DOES. This is the
    // point of pairing the two cases in one test.
    rig.state.deliverSnapshot(
      stateSnapshotFrameAt("epoch-2", "authorityEpochChanged", 3),
    );

    rig.runtime.enqueueWriteCommand({
      kind: "update-epic-title",
      title: "after an authority-epoch-changed replacement",
      updatedAt: 3000,
    });
    await flushMicrotasks();
    // The write gate is shut: `beginAuthorityReplacementCycle` reset this
    // cycle's snapshot freshness (the transport legs stay as the still-open
    // sessions reported them), and nothing has re-established it for the
    // new epoch, so this command never reaches the host.
    expect(rig.sentCommandCount()).toBe(2);
  });
});

it("retains a closed editor's unacknowledged worker archive when lanes become unsupported", async () => {
  const rig = buildRuntimeRig("controllable", "local-editor");
  onTestFinished(() => rig.runtime.dispose());
  const support = requireSupport(rig);
  markAllLaneMethodsSupported(support);
  rig.runtime.start();
  rig.status.deliverSnapshot();
  rig.state.deliverSnapshot();
  const artifactId = "archive-review-artifact";
  const guid = "archive-review-guid";
  const release = rig.runtime.acquireArtifactBodyLease(artifactId);

  const authority = new Y.Doc();
  onTestFinished(() => authority.destroy());
  const fragment = authority.getXmlFragment(
    artifactBodyFragmentName(artifactId),
  );
  const paragraph = new Y.XmlElement("paragraph");
  const text = new Y.XmlText("saved");
  paragraph.insert(0, [text]);
  fragment.insert(0, [paragraph]);

  const seed = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "doc",
    hasBinaryPayload: true,
    authorityEpoch: "epoch-1",
    artifactId,
    docGuid: guid,
    stateVectorBase64: encodeDocStateVectorBase64(authority),
  });
  if (seed.kind !== "doc") throw new Error("Expected a body seed");
  const serve = () => {
    const callbacks = rig.artifacts.callbacks(artifactId);
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onDoc(seed, Y.encodeStateAsUpdate(authority));
  };
  serve();
  const prior = rig.runtime.getArtifactFragment(artifactId)?.get(0);
  const priorText = prior instanceof Y.XmlElement ? prior.get(0) : null;
  if (!(priorText instanceof Y.XmlText))
    throw new Error("Expected a mounted paragraph");
  priorText.insert(0, "unsaved ");

  const moved = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "unavailable",
    hasBinaryPayload: false,
    authorityEpoch: "epoch-1",
    artifactId,
    code: "bodyMoved",
    reason: "new replica attachment",
    terminal: true,
  });
  if (moved.kind !== "unavailable") throw new Error("Expected a moved body");
  rig.artifacts.callbacks(artifactId).onUnavailable(moved);
  expect(rig.artifacts.openCount()).toBe(2);
  serve();
  expect(rig.runtime.getArtifactFragment(artifactId)?.toJSON()).toBe(
    "<paragraph>saved</paragraph>",
  );
  release();

  const readArchive = () =>
    rig.runtime.readArtifactBodyReplaySource(artifactId, guid, guid);
  const source = readArchive();
  if (source === null)
    throw new Error("Expected unacknowledged worker bytes in the archive");
  const authored = new Y.Doc();
  onTestFinished(() => authored.destroy());
  Y.applyUpdate(authored, source.localUpdate);
  expect(
    authored.getXmlFragment(artifactBodyFragmentName(artifactId)).toJSON(),
  ).toBe("<paragraph>unsaved saved</paragraph>");

  const statusClosed = rig.status.nextClose();
  support.set("artifact.subscribe", "unsupported");
  support.notify();
  await statusClosed;
  expect(rig.status.closeCount()).toBe(1);
  expect(readArchive()?.localUpdate).toEqual(source.localUpdate);
});
