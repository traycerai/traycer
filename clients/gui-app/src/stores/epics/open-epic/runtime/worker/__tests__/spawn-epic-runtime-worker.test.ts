import { flush } from "@sentry/browser";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  arrayOf,
  eventsFrom,
  fieldOf,
  resetSentry,
  startWebWorkerClient,
} from "../../../../../../../../mobile/__tests__/sentry-test-support";
import {
  createFakeBridgePair,
  type FakeBridgePair,
} from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { createFakeWorkerTarget } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-worker-target";
import {
  isMainToWorkerFrame,
  type MainToWorkerEvent,
  type RuntimeWorkerBootstrap,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { createRecordingAccountingPort } from "@/stores/epics/open-epic/test-support/accounting-port-fixture";
import { createRecordingStreamClient } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import type { RuntimeProjectionHandlers } from "@traycer-clients/shared/replica-runtime/worker/runtime-projection-subscription";
import {
  startEpicRuntimeWorkerHost,
  type EpicRuntimeWorkerHost,
} from "../epic-runtime-worker-host";
import {
  spawnEpicRuntimeWorker,
  type RuntimeWorkerLike,
  type SpawnEpicRuntimeWorkerOptions,
} from "../spawn-epic-runtime-worker";
import { buildProxiedRuntimeFactories } from "../install-epic-runtime-core";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { StreamMethodSupportSource } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";

const taskSelection = vi.hoisted(() => ({ supported: false }));

vi.mock("@traycer-clients/shared/host-transport/served-stream-majors", () => ({
  get TASK_STATE_SELECTION_SUPPORTED() {
    return taskSelection.supported;
  },
}));

beforeEach(() => {
  taskSelection.supported = false;
});

/**
 * Projection handlers that accept nothing, for tests that are not about
 * projections. `accept` answering `null` is honest here: these fixtures never
 * emit a projection, so nothing should ever be applied.
 */
const SILENT_PROJECTION: RuntimeProjectionHandlers<never> = {
  accept: () => null,
  apply: () => {},
  reject: () => {},
};

/**
 * One construction site for the spawner's options.
 *
 * Every option the worker needs from the main thread is filled in here, so a
 * new channel changes one fixture.
 */
function spawnOptions<TProjection>(
  required: Pick<
    SpawnEpicRuntimeWorkerOptions<TProjection>,
    "createWorker" | "projection"
  >,
  overrides: Partial<SpawnEpicRuntimeWorkerOptions<TProjection>>,
): SpawnEpicRuntimeWorkerOptions<TProjection> {
  const base: SpawnEpicRuntimeWorkerOptions<TProjection> = {
    createWorker: required.createWorker,
    projection: required.projection,
    relay: { log: () => {}, fatal: () => {} },
    accounting: createRecordingAccountingPort().port,
    epicId: "epic-fixture",
    streams: createRecordingStreamClient().client,
    writeCommand: () =>
      Promise.resolve({
        ok: false,
        failure: {
          kind: "queued",
          reason: "no write transport in this fixture",
          boundedRetry: false,
          retryAfterMs: null,
        },
      }),
    laneUnary: () =>
      Promise.resolve({
        ok: false,
        reason: "no lane unary transport in this fixture",
      }),
    // Nothing negotiated. `"unknown"` is the honest fixture answer and it is
    // also what the manifest this spawner now emits will carry - which is a
    // fact these tests can assert on rather than a stub that hides one.
    methodSupport: {
      getMethodSupport: () => "unknown",
      subscribeMethodSupport: () => () => {},
    },
    hostId: "host-1",
    windowLabel: "window-1",
    body: { applyDocUpdate: () => {}, applyAwareness: () => {} },
  };
  return { ...base, ...overrides };
}

interface SpawnFixture {
  readonly pair: FakeBridgePair;
  readonly worker: RuntimeWorkerLike;
  readonly terminate: () => void;
  readonly host: EpicRuntimeWorkerHost | null;
  /**
   * Fires the DOM-level fault a real `Worker` reports when its module fails to
   * load - the one failure the bridge cannot carry, because no code of ours
   * ever runs to send a `fatal`.
   *
   * A recorded listener rather than a no-op, so this fixture can drive the
   * path instead of merely satisfying its type.
   */
  readonly faultWorker: (message: string) => void;
}

function createFixture(withHost: boolean): SpawnFixture {
  const pair = createFakeBridgePair("sync");
  const terminate = vi.fn();
  const faultListeners: Array<(message: string) => void> = [];
  const worker: RuntimeWorkerLike = {
    ...createFakeWorkerTarget(pair),
    terminate,
    onWorkerFault: (listener) => {
      faultListeners.push(listener);
    },
  };
  const host = withHost ? startEpicRuntimeWorkerHost(pair.worker) : null;
  return {
    pair,
    worker,
    terminate,
    host,
    faultWorker: (message) => {
      for (const listener of [...faultListeners]) listener(message);
    },
  };
}

/** What the page sent `host` when it spawned the worker. */
function factsOf(host: EpicRuntimeWorkerHost): RuntimeWorkerBootstrap {
  const facts = host.bootstrapFacts();
  if (facts === null) throw new Error("the page sent no bootstrap");
  return facts;
}

function mainEvents(pair: FakeBridgePair): MainToWorkerEvent[] {
  return pair.fromMain.flatMap((post) => {
    if (!isMainToWorkerFrame(post.delivered)) return [];
    return post.delivered.frame === "event" ? [post.delivered.event] : [];
  });
}

describe("spawnEpicRuntimeWorker", () => {
  it("resolves ready after a real host answers the handshake", async () => {
    const fixture = createFixture(true);
    const handle = spawnEpicRuntimeWorker(
      spawnOptions(
        { createWorker: () => fixture.worker, projection: SILENT_PROJECTION },
        {},
      ),
    );

    await expect(handle.ready).resolves.toBeUndefined();
    // Without a manifest the worker sees unknown method support.
    // Keep credentials and addresses on main with the socket.
    //
    // ORDER is asserted, not just membership: the manifest follows the
    // bootstrap, because the bootstrap is the protocol handshake and a worker
    // that has not validated its version has no business acting on state.
    expect(mainEvents(fixture.pair).map((event) => event.kind)).toEqual([
      "bootstrap",
      "stream/manifest",
    ]);
    handle.dispose();
    fixture.host?.shutdown();
  });

  it("relays worker logs and fatal events, rejecting an unresolved ready", async () => {
    const fixture = createFixture(false);
    const relay = { log: vi.fn(), fatal: vi.fn() };
    const handle = spawnEpicRuntimeWorker(
      spawnOptions(
        { createWorker: () => fixture.worker, projection: SILENT_PROJECTION },
        { relay },
      ),
    );
    const logEntry = {
      level: "debug" as const,
      message: "hello",
      fields: { windowLabel: "window-1" },
      error: null,
    };

    fixture.pair.worker.post(
      { frame: "event", event: { kind: "log", entry: logEntry } },
      [],
    );
    fixture.pair.worker.post(
      {
        frame: "event",
        event: { kind: "fatal", message: "worker failed", stack: "stack" },
      },
      [],
    );

    expect(relay.log).toHaveBeenCalledWith(logEntry);
    expect(relay.fatal).toHaveBeenCalledWith("worker failed", "stack");
    await expect(handle.ready).rejects.toThrow("worker failed");
    handle.dispose();
  });

  it("surfaces a worker fault as a fatal, with no bridge traffic at all", async () => {
    // THE FAILURE THE BRIDGE CANNOT CARRY. `new Worker(url, {type:"module"})`
    // returns synchronously, so a module that then fails to fetch, parse or
    // evaluate leaves a live handle attached to a thread that never ran a line
    // of our code: no `ready`, no `fatal`, nothing to time out on. Production
    // does not await `handle.ready`, so the session is already presented as
    // ready and the epic spins on a snapshot that cannot arrive, with no Retry
    // offered.
    //
    // Driven with ZERO prior posts, deliberately - the whole point is that
    // this arrives on a bridge that has never carried a frame, so a pin that
    // handshook first would be testing a different failure.
    const fixture = createFixture(false);
    const relay = { log: vi.fn(), fatal: vi.fn() };
    const handle = spawnEpicRuntimeWorker(
      spawnOptions(
        { createWorker: () => fixture.worker, projection: SILENT_PROJECTION },
        { relay },
      ),
    );

    fixture.faultWorker("Worker module failed to load");

    // Routed through the SAME path the bridge `fatal` takes: the relay is told
    // (which is what presents `failed` and its Retry), and the handshake
    // promise is rejected rather than left pending forever.
    expect(relay.fatal).toHaveBeenCalledWith(
      "Worker module failed to load",
      null,
    );
    await expect(handle.ready).rejects.toThrow("Worker module failed to load");
    handle.dispose();
  });

  it("survives a fault delivered while the handle is still constructing", async () => {
    // Subscribe early to catch module load failures. Synchronous fault replay
    // during subscription must defer disposal until the disposed flag and
    // unsubscribes exist. Otherwise construction throws instead of rejecting
    // ready.
    //
    // Nothing in `RuntimeWorkerLike` forbids that implementation; the DOM
    // adapter merely happens not to be one, since `error` arrives as a task.
    // The bridge's own `fatal` reaches the same place by the other road, from
    // inside the synchronous `bootstrap` emit.
    const pair = createFakeBridgePair("sync");
    const terminate = vi.fn();
    const worker: RuntimeWorkerLike = {
      ...createFakeWorkerTarget(pair),
      terminate,
      onWorkerFault: (listener) => {
        listener("Worker module failed to load");
      },
    };
    const relay = { log: vi.fn(), fatal: vi.fn() };

    const handle = spawnEpicRuntimeWorker(
      spawnOptions(
        { createWorker: () => worker, projection: SILENT_PROJECTION },
        { relay },
      ),
    );

    // The visible half still ran immediately, in the same order as a mid-life
    // fatal - the deferral moves the TEARDOWN, not the presentation.
    expect(relay.fatal).toHaveBeenCalledWith(
      "Worker module failed to load",
      null,
    );
    // And the deferred teardown was discharged rather than dropped: a fatal
    // that only presented would leave the thread running.
    expect(terminate).toHaveBeenCalledTimes(1);
    await expect(handle.ready).rejects.toThrow("Worker module failed to load");
  });

  it("disposes idempotently by sending shutdown before terminating", async () => {
    const fixture = createFixture(false);
    const handle = spawnEpicRuntimeWorker(
      spawnOptions(
        { createWorker: () => fixture.worker, projection: SILENT_PROJECTION },
        {},
      ),
    );

    handle.dispose();
    handle.dispose();

    const events = mainEvents(fixture.pair);
    expect(events.at(-1)).toEqual({ kind: "shutdown" });
    expect(fixture.terminate).toHaveBeenCalledTimes(1);
    await expect(handle.ready).rejects.toThrow(
      "The task closed before it finished loading.",
    );
  });

  function openStreams(fixture: SpawnFixture, count: number): void {
    for (let streamId = 1; streamId <= count; streamId += 1) {
      fixture.pair.worker.post(
        {
          frame: "event",
          event: {
            kind: "stream/open",
            open: {
              streamId,
              method: "epic.status.subscribe",
              params: { epicId: `epic-${String(streamId)}` },
              withParamsProvider: false,
            },
          },
        },
        [],
      );
    }
  }

  function closeReportsTo(fixture: SpawnFixture): MainToWorkerEvent[] {
    return mainEvents(fixture.pair).filter(
      (event) => event.kind === "stream/status",
    );
  }

  it("detach reports every close to a worker that SURVIVES", () => {
    // Path 2 (`detachTransport`): the transport ends, the replica does not. The
    // reports are the only signal the surviving worker gets - without them its
    // streams merely go quiet, which is indistinguishable from a slow host.
    const fixture = createFixture(false);
    const recording = createRecordingStreamClient();
    const handle = spawnEpicRuntimeWorker(
      spawnOptions(
        { createWorker: () => fixture.worker, projection: SILENT_PROJECTION },
        { streams: recording.client },
      ),
    );
    openStreams(fixture, 3);

    handle.detach();

    expect(recording.closedCount()).toBe(3);
    // Driving the proxy directly misses close reporting through the handle.
    expect(closeReportsTo(fixture)).toHaveLength(3);
    expect(fixture.terminate).not.toHaveBeenCalled();
    expect(
      mainEvents(fixture.pair).some((event) => event.kind === "shutdown"),
    ).toBe(false);
    handle.dispose();
  });

  // Rebinding requires a respawn. Calling openStreams on a detached handle
  // would simulate requests the worker cannot make.

  it("dispose reports every close BEFORE it tears the bridge down", () => {
    const fixture = createFixture(false);
    const recording = createRecordingStreamClient();
    const handle = spawnEpicRuntimeWorker(
      spawnOptions(
        { createWorker: () => fixture.worker, projection: SILENT_PROJECTION },
        { streams: recording.client },
      ),
    );
    openStreams(fixture, 2);

    handle.dispose();

    expect(recording.closedCount()).toBe(2);
    // Both reports landed, and the shutdown came AFTER them. Tearing down
    // first would drop them, which a proxy-only test cannot detect.
    const kinds = mainEvents(fixture.pair).map((event) => event.kind);
    expect(kinds.filter((kind) => kind === "stream/status")).toHaveLength(2);
    expect(kinds.lastIndexOf("stream/status")).toBeLessThan(
      kinds.indexOf("shutdown"),
    );
  });

  it("releases the transport when the worker fatals, without waiting for a retry", () => {
    // The session factory marks the handle dead. A mounted task may never
    // retry or reopen, so fatal teardown must close subscriptions itself.
    //
    // Cap-eviction cannot stand in for it either: the registry's prune walk
    // only ever tears down UNMOUNTED, over-cap entries - a fatal can land on
    // a session whose Epic tab is still open (mounted), and a mounted entry
    // is never a candidate no matter what `isEvictable` says.
    const fixture = createFixture(false);
    const recording = createRecordingStreamClient();
    const relay = { log: vi.fn(), fatal: vi.fn() };
    const handle = spawnEpicRuntimeWorker(
      spawnOptions(
        { createWorker: () => fixture.worker, projection: SILENT_PROJECTION },
        { streams: recording.client, relay },
      ),
    );
    openStreams(fixture, 3);
    expect(recording.closedCount()).toBe(0);

    fixture.pair.worker.post(
      {
        frame: "event",
        event: { kind: "fatal", message: "runtime blew up", stack: null },
      },
      [],
    );

    expect(recording.closedCount()).toBe(3);
    expect(fixture.terminate).toHaveBeenCalledTimes(1);
    // The relay still ran, and FIRST: the teardown must not cost the user the
    // presentation that carries Retry.
    expect(relay.fatal).toHaveBeenCalledWith("runtime blew up", null);
    // And the handshake still rejects with the CAUSE. `dispose()` rejects an
    // unsettled `ready` with its own "disposed before it was ready", so a
    // teardown ordered before the rejection would replace the reason with the
    // consequence.
    return expect(handle.ready).rejects.toThrow("runtime blew up");
  });

  it("closes every real session the worker opened when it disposes", () => {
    // Rule 3: a worker that is terminated mid-life never sends its own closes.
    // A real session left subscribed is a socket carrying frames nothing reads.
    const fixture = createFixture(false);
    const recording = createRecordingStreamClient();
    const handle = spawnEpicRuntimeWorker(
      spawnOptions(
        { createWorker: () => fixture.worker, projection: SILENT_PROJECTION },
        { streams: recording.client },
      ),
    );

    for (const streamId of [1, 2, 3]) {
      fixture.pair.worker.post(
        {
          frame: "event",
          event: {
            kind: "stream/open",
            open: {
              streamId,
              method: "epic.status.subscribe",
              params: { epicId: "epic-1" },
              withParamsProvider: false,
            },
          },
        },
        [],
      );
    }
    expect(recording.opened()).toHaveLength(3);
    expect(recording.closedCount()).toBe(0);

    handle.dispose();

    expect(recording.closedCount()).toBe(3);
  });
});

interface Slice {
  readonly title: string;
}

/**
 * The projection path END TO END: a worker emitting `projection` frames, the
 * spawner's one reducer, and the handlers the composition root supplies.
 *
 * The reducer's own suite lives in `clients/shared` and passes whether or not
 * the spawner ever calls it — which is exactly the gap these pins close. What
 * is under test here is the WIRING.
 */
describe("spawnEpicRuntimeWorker — the projection path", () => {
  function setupProjection() {
    const pair = createFakeBridgePair("sync");
    const worker: RuntimeWorkerLike = {
      ...createFakeWorkerTarget(pair),
      terminate: () => {},
      // Not driven by these pins - the projection path is bridge traffic, and
      // a faulted worker sends none. `createFixture` above is the one that
      // records the listener.
      onWorkerFault: () => {},
    };

    const applied: Array<{ readonly value: Slice; readonly revision: number }> =
      [];
    const rejected: Array<{
      readonly reason: string;
      readonly revision: number;
    }> = [];
    const handle = spawnEpicRuntimeWorker<Slice>(
      spawnOptions<Slice>(
        {
          createWorker: () => worker,
          projection: {
            accept: (value) =>
              typeof value === "object" &&
              value !== null &&
              "title" in value &&
              typeof value.title === "string"
                ? { title: value.title }
                : null,
            apply: (value, revision) => applied.push({ value, revision }),
            reject: (reason, revision) => rejected.push({ reason, revision }),
          },
        },
        {},
      ),
    );

    const publish = (revision: number, value: unknown): void => {
      pair.worker.post(
        { frame: "event", event: { kind: "projection", revision, value } },
        [],
      );
    };
    return { applied, rejected, publish, handle };
  }

  it("delivers ordered publications through to apply", () => {
    const { applied, publish, handle } = setupProjection();

    publish(1, { title: "a" });
    publish(2, { title: "b" });

    expect(applied).toEqual([
      { value: { title: "a" }, revision: 1 },
      { value: { title: "b" }, revision: 2 },
    ]);
    handle.dispose();
  });

  it("drops a stale revision rather than rolling the slice back", () => {
    const { applied, rejected, publish, handle } = setupProjection();

    publish(2, { title: "b" });
    publish(1, { title: "a" });

    expect(applied).toEqual([{ value: { title: "b" }, revision: 2 }]);
    expect(rejected).toEqual([{ reason: "stale", revision: 1 }]);
    handle.dispose();
  });

  it("drops a re-delivery of the revision it just applied", () => {
    const { applied, rejected, publish, handle } = setupProjection();

    publish(2, { title: "b" });
    publish(2, { title: "b-again" });

    expect(applied).toEqual([{ value: { title: "b" }, revision: 2 }]);
    expect(rejected).toEqual([{ reason: "stale", revision: 2 }]);
    handle.dispose();
  });

  it("does not advance the watermark on a frame it could not narrow", () => {
    const { applied, rejected, publish, handle } = setupProjection();

    publish(1, { nope: 1 });
    publish(1, { title: "a" });

    expect(rejected).toEqual([{ reason: "unrecognised", revision: 1 }]);
    expect(applied).toEqual([{ value: { title: "a" }, revision: 1 }]);
    handle.dispose();
  });
});

describe("task state selection crossing to the worker", () => {
  /**
   * The lane selection of a worker whose page answered `supported`. The worker
   * shares this realm's modules, so the answer is turned round once it is sent:
   * a worker that works it out for itself gets the other one.
   */
  function selectionFrom(supported: boolean) {
    taskSelection.supported = supported;
    const fixture = createFixture(true);
    const host = fixture.host;
    if (host === null) throw new Error("the fixture built no worker host");
    const handle = spawnEpicRuntimeWorker(
      spawnOptions(
        { createWorker: () => fixture.worker, projection: SILENT_PROJECTION },
        {},
      ),
    );
    taskSelection.supported = !supported;
    return {
      host,
      taskSelectedState: buildProxiedRuntimeFactories(host, factsOf(host))
        .laneSelection.taskSelectedState,
      end: () => {
        handle.dispose();
        host.shutdown();
      },
    };
  }

  it("asks the status stream for its proof where the page supports it", () => {
    const { host, taskSelectedState, end } = selectionFrom(true);
    const proof = vi.spyOn(host.streams, "hasStatusSelectionProof");
    if (taskSelectedState === undefined)
      throw new Error("the worker did not take the page's answer");

    proof.mockReturnValue(true);
    expect(taskSelectedState()).toBe(true);
    proof.mockReturnValue(false);
    expect(taskSelectedState()).toBe(false);
    expect(proof).toHaveBeenCalledTimes(2);
    end();
  });

  it("selects no task state where the page does not support it", () => {
    const { taskSelectedState, end } = selectionFrom(false);

    expect(taskSelectedState).toBeUndefined();
    end();
  });
});

describe("the negotiated manifest crossing to the worker", () => {
  function supportController(): {
    readonly source: StreamMethodSupportSource<HostStreamRpcRegistry>;
    set(support: StreamMethodSupport): void;
  } {
    let current: StreamMethodSupport = "unknown";
    const listeners = new Set<() => void>();
    return {
      source: {
        getMethodSupport: () => current,
        subscribeMethodSupport: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      },
      set: (support) => {
        current = support;
        for (const listener of [...listeners]) listener();
      },
    };
  }

  it("forwards each change in negotiated lane support to the worker", async () => {
    const fixture = createFixture(true);
    const host = fixture.host;
    if (host === null) throw new Error("the fixture built no worker host");
    const support = supportController();

    const handle = spawnEpicRuntimeWorker(
      spawnOptions(
        { createWorker: () => fixture.worker, projection: SILENT_PROJECTION },
        { methodSupport: support.source },
      ),
    );

    const { support: readSupport, subscribeSupport } =
      buildProxiedRuntimeFactories(host, factsOf(host)).laneSelection;
    expect(readSupport("epic.status.subscribe")).toBe("unknown");

    const seen: StreamMethodSupport[] = [];
    const { promise: allChanges, resolve: onAllChanges } =
      Promise.withResolvers<void>();
    const stop = subscribeSupport(() => {
      seen.push(readSupport("epic.status.subscribe"));
      if (seen.length === 3) onAllChanges();
    });
    support.set("supported");
    support.set("unknown");
    support.set("unsupported");
    await allChanges;
    expect(seen).toEqual(["supported", "unknown", "unsupported"]);

    stop();
    handle.dispose();
    host.shutdown();
  });

  it("forwards a local stream's detailed terminal refusal before the support notification from the same handshake", async () => {
    const fixture = createFixture(true);
    const host = fixture.host;
    if (host === null) throw new Error("the fixture built no worker host");
    const support = supportController();
    const streams = createRecordingStreamClient();
    const handle = spawnEpicRuntimeWorker(
      spawnOptions(
        { createWorker: () => fixture.worker, projection: SILENT_PROJECTION },
        { methodSupport: support.source, streams: streams.client },
      ),
    );
    try {
      const lanes = buildProxiedRuntimeFactories(
        host,
        factsOf(host),
      ).laneSelection;
      const events: string[] = [];
      const { promise: manifestDelivered, resolve: onManifestDelivered } =
        Promise.withResolvers<void>();
      const stop = lanes.subscribeSupport(() => {
        events.push("manifest");
        onManifestDelivered();
      });
      const upgradeGuidance = {
        clientShouldUpgrade: false,
        hostShouldUpgrade: true,
      };
      const lane = lanes.statusStreamClientFactory("epic-fixture", {
        onSnapshot: () => {},
        onTransition: () => {},
        onConnectionStatus: (status, reason) => {
          expect(status).toBe("closed");
          expect(reason).toMatchObject({
            kind: "fatalError",
            details: { code: "INCOMPATIBLE", upgradeGuidance },
          });
          events.push("typed refusal");
        },
      });
      try {
        const session = streams.opened().at(0);
        if (session === undefined)
          throw new Error("expected the local status stream");
        // WsStreamClient publishes the manifest before closing the stream.
        support.set("unsupported");
        session.emitStatus("closed", {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "INCOMPATIBLE",
            reason: "The host is missing epic.status.subscribe",
            incompatibleMethods: null,
            upgradeGuidance,
          },
        });
        await manifestDelivered;
        expect(events).toEqual(["typed refusal", "manifest"]);
      } finally {
        lane.close();
        stop();
      }
    } finally {
      handle.dispose();
      host.shutdown();
    }
  });

  it("stops pushing once the handle is disposed", async () => {
    const fixture = createFixture(true);
    const host = fixture.host;
    if (host === null) throw new Error("the fixture built no worker host");
    const support = supportController();

    const handle = spawnEpicRuntimeWorker(
      spawnOptions(
        { createWorker: () => fixture.worker, projection: SILENT_PROJECTION },
        { methodSupport: support.source },
      ),
    );
    support.set("unsupported");
    handle.dispose();

    // The TRANSPORT outlives this worker on the retained-buffer path, so a
    // listener left behind would emit onto a disposed bridge every time that
    // connection re-handshakes. Observed through the reader rather than by
    // counting posts: what matters is that the worker's view stopped moving.
    const { support: readSupport } = buildProxiedRuntimeFactories(
      host,
      factsOf(host),
    ).laneSelection;
    const before = readSupport("epic.status.subscribe");
    support.set("supported");
    await Promise.resolve();
    expect(readSupport("epic.status.subscribe")).toBe(before);

    host.shutdown();
  });

  it("reports a bridge fatal and does not report a worker fault", async () => {
    await resetSentry();
    const sent = startWebWorkerClient(undefined);

    try {
      const faulted = createFixture(false);
      const faultHandle = spawnEpicRuntimeWorker(
        spawnOptions(
          { createWorker: () => faulted.worker, projection: SILENT_PROJECTION },
          {},
        ),
      );
      faulted.faultWorker("the epic runtime worker module failed to load");
      const flushedFault = await flush(2_000);
      if (!flushedFault) throw new Error("Sentry client did not flush");
      expect(eventsFrom(sent)).toEqual([]);
      faultHandle.dispose();

      const fatal = createFixture(false);
      const fatalHandle = spawnEpicRuntimeWorker(
        spawnOptions(
          { createWorker: () => fatal.worker, projection: SILENT_PROJECTION },
          {},
        ),
      );
      fatalHandle.ready.catch(() => undefined);
      fatal.pair.worker.post(
        {
          frame: "event",
          event: { kind: "fatal", message: "runtime blew up", stack: null },
        },
        [],
      );
      expect(fatal.terminate).toHaveBeenCalled();
      expect(
        mainEvents(fatal.pair).some((event) => event.kind === "shutdown"),
      ).toBe(true);
      const events = eventsFrom(sent);
      expect(events).toHaveLength(1);
      const exception = arrayOf(
        fieldOf(fieldOf(events[0], "exception"), "values"),
      )[0];
      expect(fieldOf(exception, "type")).toBe("EpicRuntimeWorkerFatal");
      expect(fieldOf(exception, "value")).toBe("runtime blew up");
      expect(fieldOf(exception, "stacktrace")).toBeUndefined();
      expect(JSON.stringify(events)).not.toContain("module failed to load");
      fatalHandle.dispose();
    } finally {
      await resetSentry();
    }
  });

  it("finishes teardown before a report, and contains a report that throws", async () => {
    await resetSentry();
    const fatal = createFixture(false);
    // The stack parser runs while the report is built, so the teardown count
    // it sees is the one the report was built after.
    const terminationsWhenReported: number[] = [];
    const sent = startWebWorkerClient(() => {
      terminationsWhenReported.push(
        vi.mocked(fatal.terminate).mock.calls.length,
      );
      throw new Error("parser blew up");
    });
    const fatalHandle = spawnEpicRuntimeWorker(
      spawnOptions(
        { createWorker: () => fatal.worker, projection: SILENT_PROJECTION },
        {},
      ),
    );
    fatalHandle.ready.catch(() => undefined);
    try {
      expect(() => {
        fatal.pair.worker.post(
          {
            frame: "event",
            event: {
              kind: "fatal",
              message: "runtime blew up",
              stack:
                "Error: runtime blew up\n    at tick (http://localhost:3000/assets/app.js:1:1)",
            },
          },
          [],
        );
      }).not.toThrow();
      expect(terminationsWhenReported).toEqual([1]);
      expect(fatal.terminate).toHaveBeenCalledTimes(1);
      expect(
        mainEvents(fatal.pair).some((event) => event.kind === "shutdown"),
      ).toBe(true);
      expect(eventsFrom(sent)).toEqual([]);
    } finally {
      fatalHandle.dispose();
      await resetSentry();
    }
  });
});
