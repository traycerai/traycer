import { describe, expect, it, vi } from "vitest";
import {
  SELECTION_AUTHORITY_CONTRACT_VERSION,
  type HostLeaseSnapshot,
  type SelectionEvidenceReport,
} from "../selection-authority-contract";
import {
  CONFIRMED_DEATH_REFUSAL_STREAK,
  FAILOVER_CANDIDATE_STABILITY_MS,
  RESTART_INTENT_EPISODE_MS,
  SelectionAuthorityEngineImpl,
  createIncrementingIncarnationIds,
  silentAuthorityLog,
} from "../selection-authority-engine";
import { SelectionEvidenceKernel } from "../selection-evidence-kernel";
import { TransportEvidenceRelay } from "../transport-evidence";
import type { RotatingSelectionAuthorityClient } from "../buffered-selection-authority-client";
import {
  InMemoryAuthorityIdentitySource,
  InMemoryHostFleetSource,
  createInProcessSelectionAuthorityClient,
  inertLocalHostOutageSignal,
  unavailableLocalHostEnsurePort,
} from "../in-process-selection-authority";
import {
  createFakeAuthorityClock,
  fleetHost,
  type FakeAuthorityClock,
} from "./selection-authority-harness";

/**
 * F2 half B: the relay carries the pool's inventory across a kernel
 * replacement (redesign P1.3, review finding F2).
 *
 * COMPOSITION CLASS, and it has to be. Every piece here is individually
 * correct: the relay forwards, the kernel keeps an atomic attach inventory,
 * the engine suppresses death while a session is live. The hole is only
 * visible where they meet - a kernel that starts life AFTER the sessions
 * exist attaches with an empty inventory, because a pooled session announces
 * exactly once at its own ready boundary and a cache hit never re-runs the
 * factory. So these tests assert the ENGINE's verdict rather than the relay's
 * internals: what matters is that refusals do not kill a host that is
 * answering, and inventory content is only the mechanism that gets us there.
 */

const HOST_ID = "R";

interface Fixture {
  readonly engine: SelectionAuthorityEngineImpl;
  readonly relay: TransportEvidenceRelay;
  readonly clock: FakeAuthorityClock;
  readonly fleet: InMemoryHostFleetSource;
  readonly identity: InMemoryAuthorityIdentitySource;
  /** A fresh client + kernel, as a renderer load would build them. */
  newKernel(): {
    readonly kernel: SelectionEvidenceKernel;
    readonly client: RotatingSelectionAuthorityClient;
  };
  dispose(): void;
}

function buildFixture(local: boolean): Fixture {
  const clock = createFakeAuthorityClock(0);
  const fleet = new InMemoryHostFleetSource({
    revision: 0,
    identityGeneration: 0,
    localHostId: local ? HOST_ID : null,
    hosts: local
      ? [fleetHost(HOST_ID, "local")]
      : [
          {
            hostId: HOST_ID,
            kind: "remote",
            teamOwned: false,
            route: "relay",
          },
        ],
  });
  const identity = new InMemoryAuthorityIdentitySource("acct-1");
  const engine = new SelectionAuthorityEngineImpl({
    // By default no local host in the fleet: this is about a REMOTE pooled session, and a
    // local host would drag D14's ensure machinery into a test that is not
    // about provisioning.
    fleet,
    identity,
    localHostEnsure: unavailableLocalHostEnsurePort,
    localOutage: inertLocalHostOutageSignal,
    clock,
    newIncarnationId: createIncrementingIncarnationIds(),
    log: silentAuthorityLog,
    poolConfigured: local,
  });
  const clients: RotatingSelectionAuthorityClient[] = [];
  const kernels: SelectionEvidenceKernel[] = [];
  return {
    engine,
    relay: new TransportEvidenceRelay(),
    clock,
    fleet,
    identity,
    newKernel: () => {
      const client = createInProcessSelectionAuthorityClient(
        engine,
        silentAuthorityLog,
      );
      const kernel = new SelectionEvidenceKernel({
        client,
        now: () => clock.now(),
        log: silentAuthorityLog,
      });
      clients.push(client);
      kernels.push(kernel);
      return { kernel, client };
    },
    dispose: () => {
      for (const kernel of kernels) kernel.dispose();
      for (const client of clients) client.dispose();
      engine.dispose();
    },
  };
}

/** Every report of a host's own sign-in that reaches the engine. */
function recordHostSignIns(
  engine: SelectionAuthorityEngineImpl,
): SelectionEvidenceReport[] {
  const reports: SelectionEvidenceReport[] = [];
  const ingest = engine.ingestEvidence.bind(engine);
  vi.spyOn(engine, "ingestEvidence").mockImplementation(
    (reporterId, incarnationId, report) => {
      if (report.kind === "host-sign-in") reports.push(report);
      ingest(reporterId, incarnationId, report);
    },
  );
  return reports;
}

/** Flushes enough microtask turns for an attach to settle. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
}

/**
 * Feeds `CONFIRMED_DEATH_REFUSAL_STREAK` refusals from a SECOND, synthetic
 * window - so the evidence is not routed through the relay under test, and a
 * suppressed streak can only be explained by the engine believing a session is
 * live somewhere.
 */
function killHost(engine: SelectionAuthorityEngineImpl): void {
  const seq = engine.allocateAttachSeq("other-window");
  const attach = engine.attach("other-window", {
    attachSeq: seq,
    callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
    liveSessions: [],
  });
  if (!attach.ok) throw new Error("expected the synthetic window to attach");
  for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
    engine.ingestEvidence("other-window", attach.incarnationId, {
      kind: "dial",
      hostId: HOST_ID,
      attemptId: `kill-${i}`,
      outcome: "confirmed-refusal",
      absentParkId: null,
      transportKind: "remote-relay",
      at: i,
    });
  }
}

function leaseFor(engine: SelectionAuthorityEngineImpl): HostLeaseSnapshot {
  const lease = engine
    .snapshot()
    .leases.find((entry) => entry.hostId === HOST_ID);
  if (lease === undefined) throw new Error(`expected a lease for ${HOST_ID}`);
  return lease;
}

describe("TransportEvidenceRelay - inventory replay across a kernel replacement", () => {
  it("carries a live session into the REPLACEMENT kernel's attach inventory, so refusals cannot kill a host that is answering", async () => {
    const fixture = buildFixture(false);
    const first = fixture.newKernel();
    fixture.relay.bind(first.kernel);
    await first.kernel.start();

    // A pooled session announces exactly once, here.
    fixture.relay.sessionEstablished(HOST_ID, "s1", "remote-relay", undefined);
    await settle();
    expect(leaseFor(fixture.engine).status).toBe("ready");

    // The renderer reloads: a new client, a new kernel. The pooled socket is
    // untouched and will never announce itself again, so everything the engine
    // is about to believe comes from what the relay replays.
    const second = fixture.newKernel();
    fixture.relay.bind(second.kernel);
    await second.kernel.start();
    await settle();

    killHost(fixture.engine);
    await settle();

    // THE PROPERTY. A live session anywhere in the app suppresses death
    // accumulation entirely (invariant 5); without the replay the replacement
    // kernel attaches empty, the engine believes nothing is live, and three
    // refusals reach `dead` against a socket that is up.
    expect(leaseFor(fixture.engine).status).toBe("ready");

    fixture.dispose();
  });

  it("NEGATIVE: a session lost while UNBOUND is never replayed as live - phantom liveness is worse than the absence this fixes", async () => {
    const fixture = buildFixture(false);
    const first = fixture.newKernel();
    const release = fixture.relay.bind(first.kernel);
    await first.kernel.start();

    fixture.relay.sessionEstablished(HOST_ID, "s1", "remote-relay", undefined);
    await settle();
    expect(leaseFor(fixture.engine).status).toBe("ready");

    // The window tears down, and the socket dies during the gap.
    release();
    fixture.relay.sessionLost(HOST_ID, "s1", "remote-relay");

    const second = fixture.newKernel();
    fixture.relay.bind(second.kernel);
    await second.kernel.start();
    await settle();

    killHost(fixture.engine);
    await settle();

    // A phantom session would suppress the death counter for this host
    // FOREVER - the engine would never be able to declare it dead again. The
    // fix must carry what is live, not what once was.
    expect(leaseFor(fixture.engine).status).toBe("dead");

    fixture.dispose();
  });

  it("carries a restart tombstone observed while UNBOUND - the window a remount opens is exactly when a restart is invisible", async () => {
    const fixture = buildFixture(false);

    // No kernel bound: a host-runtime remount or an account switch. The host
    // announces it is going down deliberately, and before this fix the report
    // hit a `?.` and vanished.
    fixture.relay.reportRestartIntent(HOST_ID, "tomb-1", null);

    const kernel = fixture.newKernel();
    fixture.relay.bind(kernel.kernel);
    await kernel.kernel.start();
    await settle();

    expect(leaseFor(fixture.engine).status).toBe("restarting-expected");

    // The hold is what the tombstone is FOR: the refusals that follow a
    // deliberate restart must not fail the window off a host that is coming
    // back.
    killHost(fixture.engine);
    await settle();
    expect(leaseFor(fixture.engine).status).toBe("restarting-expected");

    fixture.dispose();
  });

  it("NEGATIVE: a host that came back before the bind is not held restarting - the retention is cleared by its own proof of life", async () => {
    const fixture = buildFixture(false);

    fixture.relay.reportRestartIntent(HOST_ID, "tomb-1", null);
    // ...and then, still unbound, the host comes back. The condition the
    // tombstone announced is over, and replaying it would hold a HEALTHY host
    // out of selection for a full episode.
    fixture.relay.sessionEstablished(HOST_ID, "s1", "remote-relay", undefined);

    const kernel = fixture.newKernel();
    fixture.relay.bind(kernel.kernel);
    await kernel.kernel.start();
    await settle();

    expect(leaseFor(fixture.engine).status).toBe("ready");

    fixture.dispose();
  });

  it("does not mix two accounts opening the same computer before either is ready", async () => {
    const fixture = buildFixture(true);
    const { relay } = fixture;
    const first = relay.localSessionEvidence(() => true);
    const second = relay.localSessionEvidence(() => true);
    const loss = { userId: "acct-1", signedIn: false };
    const active = { userId: "acct-2", signedIn: true };
    first.reportHostSignIn(HOST_ID, "a", loss);
    second.reportHostSignIn(HOST_ID, "b", active);
    first.sessionEstablished(HOST_ID, "a", "local-ws", "run-a");
    second.sessionEstablished(HOST_ID, "b", "local-ws", "run-b");
    relay.sessionEstablished("pool", "cloud", "pool-direct", null);
    const { kernel, client } = fixture.newKernel();
    relay.bind(kernel);
    const attach = vi.spyOn(client, "attach");
    await kernel.start();
    expect(attach.mock.calls[0][1]).toEqual([
      expect.objectContaining({ sessionId: "a", hostSignIn: loss }),
      expect.objectContaining({ sessionId: "b", hostSignIn: active }),
      expect.objectContaining({ sessionId: "cloud" }),
    ]);
    expect(fixture.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    fixture.dispose();
  });

  it.each(["socket", "account"])(
    "drops a pre-ready sign-in when the %s goes away",
    async (cause) => {
      const fixture = buildFixture(true);
      const { relay } = fixture;
      let current = true;
      const local = relay.localSessionEvidence(() => current);
      local.reportHostSignIn(HOST_ID, "opening", {
        userId: "acct-1",
        signedIn: false,
      });
      if (cause === "socket") local.endOpening();
      else current = false;
      local.sessionEstablished(HOST_ID, "opening", "local-ws", "run");
      relay.sessionEstablished("pool", "cloud", "pool-direct", null);
      const { kernel, client } = fixture.newKernel();
      relay.bind(kernel);
      const attach = vi.spyOn(client, "attach");
      await kernel.start();
      expect(attach.mock.calls[0][1][0]).not.toHaveProperty("hostSignIn");
      expect(fixture.engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: HOST_ID,
      });
      fixture.dispose();
    },
  );

  it("includes a local host's latest sign-in only with the live session that reported it", async () => {
    const fixture = buildFixture(false);
    const { relay } = fixture;
    const hostSignIn = { userId: "acct-1", signedIn: false };
    const local = relay.localSessionEvidence(() => true);
    local.reportHostSignIn(HOST_ID, "gone", hostSignIn);
    local.sessionEstablished(HOST_ID, "gone", "local-ws", null);
    relay.sessionLost(HOST_ID, "gone", "local-ws");
    local.reportHostSignIn(HOST_ID, "live", hostSignIn);
    local.sessionEstablished(HOST_ID, "live", "local-ws", null);
    const first = fixture.newKernel();
    const release = relay.bind(first.kernel);
    const attach = vi.spyOn(first.client, "attach");
    await first.kernel.start();
    expect(attach.mock.calls[0][1]).toEqual([
      expect.objectContaining({ sessionId: "live", hostSignIn }),
    ]);
    release();
    const active = { ...hostSignIn, signedIn: true };
    relay.reportHostSignIn(HOST_ID, "live", active);
    const second = fixture.newKernel();
    relay.bind(second.kernel);
    const reattach = vi.spyOn(second.client, "attach");
    await second.kernel.start();
    expect(reattach.mock.calls[0][1]).toEqual([
      expect.objectContaining({ sessionId: "live", hostSignIn: active }),
    ]);
    fixture.dispose();
  });

  it("does not repeat an old sign-in when the person signs in to the app again", async () => {
    const fixture = buildFixture(true);
    const reports = recordHostSignIns(fixture.engine);
    const { kernel, client } = fixture.newKernel();
    await kernel.start();
    kernel.sessionEstablished("pool", "pool", "pool-direct", null);
    kernel.sessionEstablished(HOST_ID, "local", "local-ws", null);
    kernel.reportHostSignIn(HOST_ID, "local", {
      userId: "acct-1",
      signedIn: false,
    });
    expect(reports.splice(0)).toHaveLength(1);

    // Another window may have heard something newer by now.
    const attach = vi.spyOn(client, "attach");
    expect(fixture.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    let generation = 0;
    for (const account of [null, "acct-2", "acct-1"]) {
      attach.mockClear();
      fixture.identity.set(account);
      const last = attach.mock.results.at(-1);
      if (last?.type !== "return") throw new Error("expected reattachment");
      // The kernel installed its continuation before this await. This is the
      // new incarnation, including any evidence flushed by the kernel.
      expect(await last.value).toMatchObject({ ok: true });
      fixture.fleet.publish(++generation, HOST_ID, [
        fleetHost(HOST_ID, "local"),
      ]);
      expect(
        attach.mock.calls[0][1].find((x) => x.hostId === HOST_ID),
      ).not.toHaveProperty("hostSignIn");
      if (account !== null) {
        fixture.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
        expect(fixture.engine.snapshot().servingPeer).toEqual({
          kind: "computer",
          hostId: HOST_ID,
        });
      }
    }
    expect(reports).toEqual([]);
    fixture.dispose();
  });

  it("credits the new sign-in after sleep even when the old loss was held", async () => {
    const fixture = buildFixture(true);
    const { kernel } = fixture.newKernel();
    await kernel.start();
    kernel.sessionEstablished("pool", "pool", "pool-direct", null);
    const local = { hostId: HOST_ID, transportKind: "local-ws" as const };
    kernel.acceptSession({
      ...local,
      sessionId: "old",
      hostSignIn: { userId: "acct-1", signedIn: false },
    });
    expect(fixture.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    kernel.noteSuspended();
    kernel.sessionLost(HOST_ID, "old", "local-ws");
    kernel.acceptSession({
      ...local,
      sessionId: "new",
      hostSignIn: { userId: "acct-1", signedIn: true },
    });
    fixture.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
    expect(fixture.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    fixture.clock.advance(1);
    expect(fixture.engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: HOST_ID,
    });
    fixture.dispose();
  });

  it.each([true, false])(
    "cannot reassert an old sign-in (%s) on rebind after another window heard a change",
    async (signedIn) => {
      const fixture = buildFixture(true);
      const { relay, engine, clock } = fixture;
      const first = fixture.newKernel();
      const release = relay.bind(first.kernel);
      await first.kernel.start();
      relay.sessionEstablished("pool", "pool", "pool-direct", null);
      const local = relay.localSessionEvidence(() => true);
      local.reportHostSignIn(HOST_ID, "local", { userId: "acct-1", signedIn });
      local.sessionEstablished(HOST_ID, "local", "local-ws", null);
      const peer = engine.attach("other", {
        attachSeq: engine.allocateAttachSeq("other"),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [
          {
            hostId: HOST_ID,
            sessionId: "peer",
            transportKind: "local-ws",
            hostSignIn: { userId: "acct-1", signedIn: !signedIn },
          },
        ],
      });
      if (!peer.ok) throw new Error("expected peer attachment");
      expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
      if (signedIn) {
        engine.ingestEvidence("other", peer.incarnationId, {
          kind: "session",
          transition: "lost",
          hostId: HOST_ID,
          sessionId: "peer",
          transportKind: "local-ws",
          at: clock.now(),
        });
      }
      release();
      const next = fixture.newKernel();
      relay.bind(next.kernel);
      const attach = vi.spyOn(next.client, "attach");
      await next.kernel.start();
      if (!signedIn) {
        engine.ingestEvidence("other", peer.incarnationId, {
          kind: "host-sign-in",
          hostId: HOST_ID,
          sessionId: "peer",
          hostSignIn: { userId: "acct-1", signedIn: true },
          at: clock.now(),
        });
      }
      clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      expect(engine.snapshot().servingPeer).toEqual(
        signedIn ? { kind: "pool" } : { kind: "computer", hostId: HOST_ID },
      );
      expect(
        attach.mock.calls[0][1].find((x) => x.hostId === HOST_ID),
      ).not.toHaveProperty("hostSignIn");
      fixture.dispose();
    },
  );

  it("CONSUMED: the relay hands a retained tombstone over ONCE - a later bind does not re-open a settled episode", async () => {
    const fixture = buildFixture(false);
    fixture.relay.reportRestartIntent(HOST_ID, "tomb-1", null);

    const first = fixture.newKernel();
    const release = fixture.relay.bind(first.kernel);
    await first.kernel.start();
    await settle();
    expect(leaseFor(fixture.engine).status).toBe("restarting-expected");

    fixture.clock.advance(RESTART_INTENT_EPISODE_MS + 1);
    expect(leaseFor(fixture.engine).status).not.toBe("restarting-expected");

    // The engine's `(hostId, tombstoneId)` dedup is what normally makes a
    // second delivery inert - but it is PRUNED when a host leaves the fleet,
    // so it cannot be relied on to bound our own re-announcement. That is why
    // the relay consumes rather than trusting the consumer.
    release();
    fixture.fleet.publish(0, null, []);
    fixture.fleet.publish(0, null, [
      {
        hostId: HOST_ID,
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ]);

    const second = fixture.newKernel();
    fixture.relay.bind(second.kernel);
    await second.kernel.start();
    await settle();

    expect(leaseFor(fixture.engine).status).not.toBe("restarting-expected");

    fixture.dispose();
  });

  it("CONSUMED: the kernel flushes a retained tombstone ONCE - a re-attach does not resurrect it for the incoming identity", async () => {
    const fixture = buildFixture(false);
    const kernel = fixture.newKernel();
    fixture.relay.bind(kernel.kernel);
    fixture.relay.reportRestartIntent(HOST_ID, "tomb-1", null);

    await kernel.kernel.start();
    await settle();
    expect(leaseFor(fixture.engine).status).toBe("restarting-expected");

    fixture.clock.advance(RESTART_INTENT_EPISODE_MS + 1);
    expect(leaseFor(fixture.engine).status).not.toBe("restarting-expected");

    // An identity transition wipes the engine's seen-tombstone ids AND rotates
    // the client, so the kernel re-attaches. A retained intent that survived
    // its flush would fire again here - opening an episode on the INCOMING
    // account for a restart the outgoing one observed.
    fixture.identity.set("acct-2");
    // The incoming identity needs its own fleet, or the engine adopts the
    // EMPTY one and there is no lease to read at all - a transition detail,
    // not the property under test.
    fixture.fleet.publish(1, null, [
      {
        hostId: HOST_ID,
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ]);
    await settle();

    expect(leaseFor(fixture.engine).status).not.toBe("restarting-expected");

    fixture.dispose();
  });

  it("NEGATIVE: the KERNEL's retention is cleared by proof of life too - bound but not yet attached, a returning host flushes nothing", async () => {
    const fixture = buildFixture(false);
    const kernel = fixture.newKernel();
    // BOUND, so the relay forwards immediately rather than retaining - and
    // NOT yet started, which is the window the kernel's own retention exists
    // for. This is the arm the relay-side negative cannot reach: there, both
    // reports land in the relay's map and the kernel is never involved.
    fixture.relay.bind(kernel.kernel);

    fixture.relay.reportRestartIntent(HOST_ID, "tomb-1", null);
    fixture.relay.sessionEstablished(HOST_ID, "s1", "remote-relay", undefined);

    await kernel.kernel.start();
    await settle();

    // Both holders apply the same rule, so neither can hold a host the other
    // knows is back. Without the kernel's half, the flush would fire straight
    // after the attach and hold a healthy host out of selection for a full
    // episode.
    expect(leaseFor(fixture.engine).status).toBe("ready");

    fixture.dispose();
  });

  it("NEGATIVE: replaying a tombstoneId the engine has already seen opens no second episode", async () => {
    const fixture = buildFixture(false);
    const first = fixture.newKernel();
    const release = fixture.relay.bind(first.kernel);
    await first.kernel.start();

    fixture.relay.reportRestartIntent(HOST_ID, "tomb-1", null);
    await settle();
    expect(leaseFor(fixture.engine).status).toBe("restarting-expected");

    // The same tombstone observed again during an unbound window - another
    // transport on the same connection, a reconnect replay.
    release();
    fixture.relay.reportRestartIntent(HOST_ID, "tomb-1", null);

    // The original episode lapses on the engine's own ceiling.
    fixture.clock.advance(RESTART_INTENT_EPISODE_MS + 1);
    expect(leaseFor(fixture.engine).status).not.toBe("restarting-expected");

    const second = fixture.newKernel();
    fixture.relay.bind(second.kernel);
    await second.kernel.start();
    await settle();

    // A duplicate can never re-open or extend an episode (mechanism 7). If the
    // relay's replay could, a host that restarted once would be held out of
    // selection again on every subsequent remount.
    expect(leaseFor(fixture.engine).status).not.toBe("restarting-expected");

    fixture.dispose();
  });
});

describe("TransportEvidenceRelay - a computer nobody is signed in on", () => {
  it("moves the app to another computer, and back once a session to the first opens", async () => {
    const fixture = buildFixture(false);
    const { kernel } = fixture.newKernel();
    fixture.relay.bind(kernel);
    await kernel.start();
    expect(fixture.engine.snapshot().effectiveHostId).toBe(HOST_ID);

    fixture.fleet.publish(0, null, [
      { hostId: HOST_ID, kind: "remote", teamOwned: false, route: "relay" },
      { hostId: "other", kind: "remote", teamOwned: false, route: "relay" },
    ]);
    fixture.relay.sessionEstablished(HOST_ID, "s1", "remote-relay", undefined);
    fixture.relay.sessionLost(HOST_ID, "s1", "remote-relay");
    await settle();
    expect(fixture.engine.snapshot().effectiveHostId).toBe(HOST_ID);

    fixture.relay.reportNobodySignedIn(HOST_ID);
    await settle();
    expect(fixture.engine.snapshot().effectiveHostId).toBe("other");

    fixture.relay.sessionEstablished(HOST_ID, "s2", "remote-relay", undefined);
    await settle();
    expect(fixture.engine.snapshot().effectiveHostId).toBe(HOST_ID);
    fixture.dispose();
  });
});

describe("TransportEvidenceRelay - currentSessionIdFor (P5.2 T6-T8)", () => {
  it("T6/P5: sessionEstablished names the session for its host; an unknown host answers null", () => {
    const relay = new TransportEvidenceRelay();
    expect(relay.currentSessionIdFor(HOST_ID)).toBeNull();

    relay.sessionEstablished(HOST_ID, "s1", "remote-relay", undefined);
    expect(relay.currentSessionIdFor(HOST_ID)).toBe("s1");
    expect(relay.currentSessionIdFor("unknown-host")).toBeNull();
  });

  it("T7/P6a: sessionLost clears the name it matches", () => {
    const relay = new TransportEvidenceRelay();
    relay.sessionEstablished(HOST_ID, "s1", "remote-relay", undefined);
    expect(relay.currentSessionIdFor(HOST_ID)).toBe("s1");

    relay.sessionLost(HOST_ID, "s1", "remote-relay");
    expect(relay.currentSessionIdFor(HOST_ID)).toBeNull();
  });

  it("T8/P6b: a late sessionLost for a REPLACED session must not clear the newer one", () => {
    const relay = new TransportEvidenceRelay();
    relay.sessionEstablished(HOST_ID, "s1", "remote-relay", undefined);
    relay.sessionEstablished(HOST_ID, "s2", "remote-relay", undefined);
    expect(relay.currentSessionIdFor(HOST_ID)).toBe("s2");

    // s1's teardown arrives after s2 is already up - the ordinary shape of a
    // seamless reconnect. It must be cleared only by its OWN id.
    relay.sessionLost(HOST_ID, "s1", "remote-relay");
    expect(relay.currentSessionIdFor(HOST_ID)).toBe("s2");
  });

  it("T9: the NEWEST session leaving falls back to a surviving older one - the per-RPC unary episode must not blank the stream's name", () => {
    // The unary transport opens a fresh socket per RPC and announces one
    // session per connectivity episode, so non-overlapping RPCs open and close
    // an episode EACH. The compat probe's own `host.status` established
    // `rpc:s7` (newest wins), its socket closed in the caller's `finally`
    // BEFORE the response was mapped, and the relay blanked the name - while
    // `/stream`'s `stream:s1` was live the whole time (both are `local-ws`
    // transports; the kind does not distinguish them, the session id does).
    // The probe then read null at the one moment it reads, so every local-host
    // compat verdict was unanchored and both D13 guards were inert.
    const relay = new TransportEvidenceRelay();
    relay.sessionEstablished(HOST_ID, "stream:s1", "local-ws", undefined);
    relay.sessionEstablished(HOST_ID, "rpc:s7", "local-ws", undefined);
    expect(relay.currentSessionIdFor(HOST_ID)).toBe("rpc:s7");

    relay.sessionLost(HOST_ID, "rpc:s7", "local-ws");
    // Not null: the stream session is still live and is now the name.
    expect(relay.currentSessionIdFor(HOST_ID)).toBe("stream:s1");

    // And when THAT goes too, the name is genuinely gone.
    relay.sessionLost(HOST_ID, "stream:s1", "local-ws");
    expect(relay.currentSessionIdFor(HOST_ID)).toBeNull();
  });
});
