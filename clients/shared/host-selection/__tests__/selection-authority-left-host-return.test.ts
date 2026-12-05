import { describe, expect, it } from "vitest";
import {
  SELECTION_AUTHORITY_CONTRACT_VERSION,
  type SelectionChange,
  type SelectionEvidenceReport,
  type LocalHostEnsurePort,
} from "../selection-authority-contract";
import {
  CONFIRMED_DEATH_REFUSAL_STREAK,
  EFFECTIVE_HOST_POST_SESSION_CEILING_MS,
  FAILOVER_CANDIDATE_STABILITY_MS,
  LOCAL_ENSURE_IN_FLIGHT_CEILING_MS,
  LOCAL_ENSURE_RETRY_COOLDOWN_MS,
  LOCAL_EXPECTED_OUTAGE_CEILING_MS,
  RESTART_INTENT_EPISODE_MS,
  RETURN_TO_TARGET_STABILITY_MS,
  silentAuthorityLog,
  type SelectionAuthorityEngineImpl,
} from "../selection-authority-engine";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  fleetHost,
  type FakeAuthorityClock,
  type TestAuthority,
} from "./selection-authority-harness";
import {
  BufferedSelectionAuthorityClient,
  RotatingSelectionAuthorityClient,
} from "../buffered-selection-authority-client";
import { SelectionEvidenceKernel } from "../selection-evidence-kernel";

const WINDOW = "w";

interface Scene {
  readonly authority: TestAuthority;
  readonly engine: SelectionAuthorityEngineImpl;
  readonly clock: FakeAuthorityClock;
  readonly incarnationId: string;
  /** A session of `hostId` came up (a new session id each time). */
  answer(hostId: string): void;
  /** `hostId`'s latest session ended. */
  drop(hostId: string): void;
  /** The relay refuses every dial to `hostId` until it is judged gone. */
  refuse(hostId: string): void;
  effective(): string | null;
  servingPeer(): unknown;
}

function scene(input: {
  readonly hostIds: readonly string[];
  readonly preferred: string | null;
  readonly poolConfigured: boolean;
  readonly localHostEnsure?: LocalHostEnsurePort;
  readonly clock?: FakeAuthorityClock;
}): Scene {
  const clock = input.clock ?? createFakeAuthorityClock(0);
  const authority = createTestAuthority({
    initialFleet: {
      identityGeneration: 0,
      localHostId: null,
      hosts: input.hostIds.map((hostId) => fleetHost(hostId, "remote")),
    },
    initialIdentityKey: "acct",
    seedPreferred: input.preferred,
    clock,
    poolConfigured: input.poolConfigured,
    ...(input.localHostEnsure === undefined
      ? {}
      : { localHostEnsure: input.localHostEnsure }),
  });
  const { engine } = authority;
  const attachSeq = engine.allocateAttachSeq(WINDOW);
  const attached = engine.attach(WINDOW, {
    attachSeq,
    callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
    liveSessions: [],
  });
  if (!attached.ok) throw new Error("attach refused");
  const { incarnationId } = attached;
  const report = (evidence: SelectionEvidenceReport): void => {
    engine.ingestEvidence(WINDOW, incarnationId, evidence);
  };
  const counters = new Map<string, number>();
  const sessionIds = new Map<string, string>();
  const evidence = (
    hostId: string,
    sessionId: string,
    transition: "established" | "lost",
  ): SelectionEvidenceReport => ({
    kind: "session",
    hostId,
    sessionId,
    transition,
    transportKind: "remote-relay",
    at: clock.now(),
  });
  if (input.poolConfigured) report(evidence("pool", "pool-s", "established"));
  return {
    authority,
    engine,
    clock,
    incarnationId,
    answer: (hostId) => {
      const next = (counters.get(hostId) ?? 0) + 1;
      counters.set(hostId, next);
      const sessionId = `${hostId}-${next}`;
      sessionIds.set(hostId, sessionId);
      report(evidence(hostId, sessionId, "established"));
    },
    drop: (hostId) => {
      const sessionId = sessionIds.get(hostId);
      if (sessionId === undefined) throw new Error(`${hostId} has no session`);
      report(evidence(hostId, sessionId, "lost"));
    },
    refuse: (hostId) => {
      for (
        let attempt = 0;
        attempt < CONFIRMED_DEATH_REFUSAL_STREAK;
        attempt += 1
      ) {
        report({
          kind: "dial",
          hostId,
          attemptId: `${hostId}-refused-${attempt}`,
          outcome: "confirmed-refusal",
          absentParkId: null,
          transportKind: "remote-relay",
          at: clock.now(),
        });
      }
    },
    effective: () => engine.snapshot().effectiveHostId,
    servingPeer: () => engine.snapshot().servingPeer,
  };
}

function selectionChanges(authority: TestAuthority): SelectionChange[] {
  return authority.events.flatMap((event) =>
    event.kind === "selection" ? [event.change] : [],
  );
}

const RETURN_MS = RETURN_TO_TARGET_STABILITY_MS;
const CEILING_MS = EFFECTIVE_HOST_POST_SESSION_CEILING_MS;
const TEN_MINUTES_MS = 600_000;

function computer(hostId: string): { kind: "computer"; hostId: string } {
  return { kind: "computer", hostId };
}

describe("return admission during other decisions", () => {
  it.each(["fresh", "duplicate"] as const)(
    "attributes %s restart at ensure expiry using deadline-time facts",
    (kind) => {
      const clock = createFakeAuthorityClock(0);
      const authority = createTestAuthority({
        clock,
        initialIdentityKey: "acct",
        poolConfigured: false,
        initialFleet: {
          identityGeneration: 0,
          localHostId: "a",
          hosts: [fleetHost("a", "local")],
        },
        localHostEnsure: { ensureReady: () => new Promise(() => {}) },
      });
      const { engine } = authority;
      const attached = engine.attach(WINDOW, {
        attachSeq: engine.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      });
      if (!attached.ok) throw new Error("attach refused");
      const report = (evidence: SelectionEvidenceReport) =>
        engine.ingestEvidence(WINDOW, attached.incarnationId, evidence);
      report({
        kind: "session",
        hostId: "a",
        sessionId: "a1",
        hostInstanceId: "a-process",
        transition: "established",
        transportKind: "local-ws",
        at: clock.now(),
      });
      const restart = () =>
        report({
          kind: "restart-intent",
          hostId: "a",
          tombstoneId: "restart",
          expiresAt: null,
          at: clock.now(),
        });
      if (kind === "duplicate") {
        clock.advance(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS - 1_000);
        expect(restart()?.revokedAtLeaseRevision).toBeNull();
        clock.elapseWithoutFiring(1_000);
      } else clock.elapseWithoutFiring(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS);
      const receipt = restart();
      if (kind === "fresh")
        expect(receipt?.revokedAtLeaseRevision).toEqual(expect.any(Number));
      else expect(receipt?.revokedAtLeaseRevision).toBeNull();
      expect(
        engine.snapshot().leases.find((lease) => lease.hostId === "a")?.status,
      ).toBe("restarting-expected");
      authority.dispose();
    },
  );
  it("attributes a lease revision to the matching stop, not a duplicate old stop", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: "a",
      poolConfigured: false,
    });
    const report = (evidence: SelectionEvidenceReport) =>
      s.engine.ingestEvidence(WINDOW, s.incarnationId, evidence);
    const session = (id: string, transition: "established" | "lost") =>
      report({
        kind: "session",
        hostId: "a",
        sessionId: id,
        hostInstanceId: id,
        transition,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
    session("a1", "established");
    s.answer("b");
    session("a1", "lost");
    s.refuse("a");
    session("a2", "established");
    const stop = (id: string) =>
      report({
        kind: "final-stop",
        hostId: "a",
        hostInstanceId: id,
        at: s.clock.now(),
      });
    expect(stop("a1")).toMatchObject({
      kind: "lifecycle-result",
      revokedAtLeaseRevision: null,
    });
    s.clock.advance(RETURN_MS);
    session("a2", "lost");
    expect(stop("a1")).toMatchObject({
      kind: "lifecycle-result",
      revokedAtLeaseRevision: null,
    });
    const receipt = stop("a2");
    expect(receipt?.kind).toBe("lifecycle-result");
    expect(receipt?.revokedAtLeaseRevision).toEqual(expect.any(Number));
    expect(receipt?.events).toContainEqual(
      expect.objectContaining({
        kind: "leases",
        event: expect.objectContaining({
          revision: receipt?.revokedAtLeaseRevision,
        }),
      }),
    );
    s.authority.dispose();
  });
  it("records the offline incumbent when a due decision starts its local ensure", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: false,
      localHostEnsure: { ensureReady: () => new Promise(() => {}) },
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.refuse("a");
    s.answer("c");
    s.authority.fleet.publish(0, "b", [
      fleetHost("a", "remote"),
      fleetHost("b", "local"),
      fleetHost("c", "remote"),
    ]);
    const send = (evidence: SelectionEvidenceReport) =>
      s.engine.ingestEvidence(WINDOW, s.incarnationId, evidence);
    send({
      kind: "restart-intent",
      hostId: "a",
      tombstoneId: "restart-a",
      expiresAt: null,
      at: s.clock.now(),
    });
    s.drop("b");
    const refusal = (i: number) =>
      send({
        kind: "dial",
        hostId: "b",
        attemptId: `b-local-${i}`,
        outcome: "confirmed-refusal",
        absentParkId: null,
        transportKind: "local-ws",
        at: s.clock.now(),
      });
    refusal(0);
    refusal(1);
    s.clock.elapseWithoutFiring(RESTART_INTENT_EPISODE_MS);
    refusal(2);
    expect(s.effective()).toBe("c");
    expect(s.engine.snapshot().awaitedHostIds).toContain("b");
    s.authority.fleet.publish(0, null, [
      fleetHost("a", "remote"),
      fleetHost("b", "remote"),
      fleetHost("c", "remote"),
    ]);
    s.answer("b");
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("b");
    s.authority.dispose();
  });
  it("starts the replacement local ensure when a listener supersedes an unstarted reservation", () => {
    const clock = createFakeAuthorityClock(0);
    const requests: Array<string | null> = [];
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("a", "remote")],
      },
      initialIdentityKey: "acct",
      clock,
      poolConfigured: true,
      localHostEnsure: {
        ensureReady: () => {
          requests.push(authority.fleet.snapshot().localHostId);
          return new Promise(() => {});
        },
      },
    });
    authority.engine.onSelectionChanged(({ change }) => {
      if (change.targetHostId === "l")
        authority.fleet.publish(0, "m", [
          fleetHost("a", "remote"),
          fleetHost("m", "local"),
        ]);
    });
    authority.fleet.publish(0, "l", [
      fleetHost("a", "remote"),
      fleetHost("l", "local"),
    ]);
    expect(requests).toEqual(["m"]);
    authority.dispose();
  });
  it.each(["timer-first", "outage-first"] as const)(
    "applies local outage before an undelivered return in %s order",
    async (order) => {
      const clock = createFakeAuthorityClock(0);
      let busy = false;
      const listeners = new Set<(value: boolean) => void>();
      let finish:
        | ((value: { ok: false; deferred: false; reason: string }) => void)
        | null = null;
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: null,
          hosts: [fleetHost("a", "remote"), fleetHost("b", "remote")],
        },
        initialIdentityKey: "acct",
        clock,
        poolConfigured: false,
        localHostOutage: {
          inExpectedOutage: () => busy,
          onChanged: (listener) => {
            listeners.add(listener);
            return { dispose: () => listeners.delete(listener) };
          },
        },
        localHostEnsure: {
          ensureReady: () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        },
      });
      const e = authority.engine;
      const attached = e.attach(WINDOW, {
        attachSeq: e.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      });
      if (!attached.ok) throw new Error("attach refused");
      const session = (
        hostId: string,
        sessionId: string,
        transition: "established" | "lost",
      ) =>
        e.ingestEvidence(WINDOW, attached.incarnationId, {
          kind: "session",
          hostId,
          sessionId,
          transition,
          transportKind: hostId === "a" ? "local-ws" : "remote-relay",
          at: clock.now(),
        });
      session("a", "a1", "established");
      session("b", "b1", "established");
      session("a", "a1", "lost");
      for (let i = 0; i < 3; i++)
        e.ingestEvidence(WINDOW, attached.incarnationId, {
          kind: "dial",
          hostId: "a",
          attemptId: `refuse-${i}`,
          outcome: "confirmed-refusal",
          absentParkId: null,
          transportKind: "remote-relay",
          at: clock.now(),
        });
      authority.fleet.publish(0, "a", [
        fleetHost("a", "local"),
        fleetHost("b", "remote"),
      ]);
      if (finish === null) throw new Error("ensure did not start");
      (
        finish as (value: {
          ok: false;
          deferred: false;
          reason: string;
        }) => void
      )({ ok: false, deferred: false, reason: "fixture" });
      await Promise.resolve();
      session("a", "a2", "established");
      expect(e.snapshot().effectiveHostId).toBe("b");
      const events: Array<[string | null, string | null, boolean]> = [];
      e.onSelectionChanged(({ change }) =>
        events.push([
          change.previousEffectiveHostId,
          change.effectiveHostId,
          change.returnedToLeftHost === true,
        ]),
      );
      if (order === "timer-first") clock.advance(RETURN_MS);
      else clock.elapseWithoutFiring(RETURN_MS);
      busy = true;
      for (const listener of listeners) listener(true);
      clock.advance(0);
      expect(events).toEqual(order === "timer-first" ? [["b", "a", true]] : []);
      expect(e.snapshot().effectiveHostId).toBe(
        order === "timer-first" ? "a" : "b",
      );
      authority.dispose();
    },
  );
  it.each(["timer-first", "stop-first"] as const)(
    "does not publish a revoked return when final-stop arrives %s",
    (order) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: null,
        poolConfigured: false,
      });
      const session = (sessionId: string, transition: "established" | "lost") =>
        s.engine.ingestEvidence(WINDOW, s.incarnationId, {
          kind: "session",
          hostId: "a",
          sessionId,
          hostInstanceId: sessionId,
          transition,
          transportKind: "remote-relay",
          at: s.clock.now(),
        });
      session("a1", "established");
      s.answer("b");
      session("a1", "lost");
      s.refuse("a");
      session("a2", "established");
      expect(s.effective()).toBe("b");
      const events: Array<[string | null, string | null, boolean]> = [];
      const transcript: unknown[] = [];
      s.engine.onSelectionChanged(({ change }) => {
        events.push([
          change.previousEffectiveHostId,
          change.effectiveHostId,
          change.returnedToLeftHost === true,
        ]);
        transcript.push([
          "selection",
          change.previousEffectiveHostId,
          change.effectiveHostId,
          change.returnedToLeftHost === true,
          s.engine.snapshot().effectiveHostId,
          s.engine.snapshot().leases.find((lease) => lease.hostId === "a")
            ?.status,
        ]);
      });
      s.engine.onLeasesChanged(({ change }) =>
        transcript.push([
          "leases",
          change.find((lease) => lease.hostId === "a")?.status,
          s.engine.snapshot().effectiveHostId,
          s.engine.snapshot().leases.find((lease) => lease.hostId === "a")
            ?.status,
        ]),
      );
      if (order === "timer-first") s.clock.advance(RETURN_MS);
      else s.clock.elapseWithoutFiring(RETURN_MS);
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "final-stop",
        hostId: "a",
        hostInstanceId: "a2",
        at: s.clock.now(),
      });
      s.clock.advance(0);
      expect(events).toEqual(
        order === "timer-first"
          ? [
              ["b", "a", true],
              ["a", "b", false],
            ]
          : [],
      );
      expect(s.effective()).toBe("b");
      expect(transcript).toEqual(
        order === "timer-first"
          ? [
              ["selection", "b", "a", true, "a", "ready"],
              ["selection", "a", "b", false, "b", "dead"],
              ["leases", "dead", "b", "dead"],
            ]
          : [["leases", "dead", "b", "dead"]],
      );
      s.authority.dispose();
    },
  );
  it.each([
    "same-ready",
    "same-offline",
    "same-connecting",
    "new-offline",
    "move",
  ] as const)(
    "publishes the accepted %s Activate even if the selection does not move",
    async (branch) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: branch.startsWith("same") ? "b" : "a",
        poolConfigured: false,
      });
      if (branch === "same-ready") s.answer("b");
      else {
        s.answer("a");
        if (branch === "move") s.answer("b");
        else s.refuse("b");
        if (branch === "same-connecting")
          s.engine.ingestEvidence(WINDOW, s.incarnationId, {
            kind: "dial",
            hostId: "b",
            attemptId: "proof",
            outcome: "success",
            absentParkId: null,
            transportKind: "remote-relay",
            at: s.clock.now(),
          });
      }
      const before = s.engine.snapshot();
      const events: SelectionChange[] = [];
      s.engine.onSelectionChanged(({ change }) => events.push(change));
      expect(await s.engine.activate(WINDOW, s.incarnationId, "b")).toEqual({
        ok: true,
      });
      expect(
        events.some(
          (change) =>
            change.cause === "activate" && change.targetHostId === "b",
        ),
      ).toBe(true);
      if (branch === "same-ready" || branch === "same-offline")
        expect(s.effective()).toBe(before.effectiveHostId);
      s.authority.dispose();
    },
  );
  it("does not announce a return invalidated by the incoming compatibility verdict", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.refuse("a");
    s.answer("a");
    const changes: SelectionChange[] = [];
    s.engine.onSelectionChanged(({ change }) => changes.push(change));
    s.clock.elapseWithoutFiring(RETURN_MS);
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "compat",
      hostId: "a",
      probedOnSessionId: "a-2",
      hostVersion: "1",
      verdict: "incompatible",
      incompatibility: {
        code: "protocol-major-behind",
        hostVersion: "1",
        minSupportedVersion: "2",
        clientCompatibility: null,
      },
      at: s.clock.now(),
    });
    s.clock.advance(0);
    expect(s.effective()).toBe("b");
    expect(changes.filter((change) => change.returnedToLeftHost)).toEqual([]);
    s.authority.dispose();
  });
  it.each(["stale", "other", "timer-first"] as const)(
    "keeps a due return when the incompatibility is %s",
    (order) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.drop("a");
      s.refuse("a");
      s.answer("a");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: "a",
        probedOnSessionId: "a-2",
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
      const changes: SelectionChange[] = [];
      s.engine.onSelectionChanged(({ change }) => changes.push(change));
      if (order === "timer-first") s.clock.advance(RETURN_MS);
      else s.clock.elapseWithoutFiring(RETURN_MS);
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: order === "other" ? "b" : "a",
        probedOnSessionId:
          order === "stale" ? "a-1" : order === "other" ? "b-1" : "a-2",
        hostVersion: "1",
        verdict: "incompatible",
        incompatibility: {
          code: "protocol-major-behind",
          hostVersion: "1",
          minSupportedVersion: "2",
          clientCompatibility: null,
        },
        at: s.clock.now(),
      });
      s.clock.advance(0);
      expect(
        changes.filter((change) => change.returnedToLeftHost),
      ).toHaveLength(1);
      if (order !== "timer-first") expect(s.effective()).toBe("a");
      s.authority.dispose();
    },
  );
  it("publishes a timer return with its ready serving peer when there was no peer", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("a", "remote"), fleetHost("b", "remote")],
      },
      initialIdentityKey: "acct",
      clock,
      poolConfigured: true,
    });
    const e = authority.engine;
    const attach = e.attach(WINDOW, {
      attachSeq: e.allocateAttachSeq(WINDOW),
      callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      liveSessions: [],
    });
    if (!attach.ok) throw new Error("attach refused");
    const dial = (
      hostId: string,
      outcome: "success" | "confirmed-refusal",
      attemptId: string,
    ) =>
      e.ingestEvidence(WINDOW, attach.incarnationId, {
        kind: "dial",
        hostId,
        outcome,
        attemptId,
        absentParkId: null,
        transportKind: "remote-relay",
        at: clock.now(),
      });
    dial("a", "success", "a-ok");
    dial("b", "success", "b-ok");
    for (let i = 0; i < 3; i++) dial("a", "confirmed-refusal", `a-${i}`);
    e.ingestEvidence(WINDOW, attach.incarnationId, {
      kind: "session",
      hostId: "a",
      sessionId: "a-return",
      transition: "established",
      transportKind: "remote-relay",
      at: clock.now(),
    });
    const changes: SelectionChange[] = [];
    const observedPeers: unknown[] = [];
    e.onSelectionChanged(({ change }) => {
      changes.push(change);
      observedPeers.push(e.snapshot().servingPeer);
    });
    clock.advance(RETURN_MS);
    expect(
      changes
        .filter((change) => change.returnedToLeftHost)
        .map((change) => change.servingPeer),
    ).toEqual([computer("a")]);
    expect(observedPeers).toEqual([computer("a")]);
    expect(changes).toHaveLength(1);
    authority.dispose();
  });
  it("rearms a deadline after its timer fires before the wall clock reaches it", () => {
    const base = createFakeAuthorityClock(0);
    let early = false;
    let duringEarlyCallback = false;
    const clock: FakeAuthorityClock = {
      ...base,
      now: () => base.now() - (duringEarlyCallback ? 1_000 : 0),
      schedule: (delay, callback) =>
        base.schedule(delay, () => {
          if (early) {
            early = false;
            duringEarlyCallback = true;
          }
          try {
            callback();
          } finally {
            duringEarlyCallback = false;
          }
        }),
    };
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
      clock,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.refuse("a");
    s.answer("a");
    expect(s.effective()).toBe("b");
    early = true;
    base.advance(RETURN_MS);
    expect(s.effective()).toBe("b");
    expect(base.pendingTimerCount()).toBeGreaterThan(0);
    base.advance(1_000);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });
  it.each([false, true])(
    "uses main's first-gone fallback without departures, pool %s",
    (poolConfigured) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: "b",
        poolConfigured,
      });
      s.answer("c");
      expect(s.effective()).toBe("b");
      s.refuse("b");
      expect(s.effective()).toBe("a");
      expect(s.servingPeer()).toEqual(
        poolConfigured ? { kind: "pool" } : computer("a"),
      );
      expect(s.engine.snapshot().preferredHostId).toBe("b");
      expect(s.engine.snapshot().awaitedHostIds).toEqual(["b"]);
      s.authority.dispose();
    },
  );
  it.each([false, true])(
    "uses main's serving policy after team transfer without departures, pool %s",
    (poolConfigured) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: "a",
        poolConfigured,
      });
      s.answer("a");
      s.answer("c");
      s.authority.fleet.publish(0, null, [
        { ...fleetHost("a", "remote"), teamOwned: true },
        fleetHost("b", "remote"),
        fleetHost("c", "remote"),
      ]);
      expect(s.effective()).toBe("b");
      expect(s.servingPeer()).toEqual(
        poolConfigured ? { kind: "pool" } : computer("b"),
      );
      expect(s.engine.snapshot().preferredHostId).toBeNull();
      expect(s.engine.snapshot().awaitedHostIds).toEqual([]);
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "completion-first"] as const)(
    "preserves earned pool credit across a superseded ensure in %s order",
    async (order) => {
      const completions: Array<() => void> = [];
      const s = scene({
        hostIds: ["a", "b", "c", "d"],
        preferred: null,
        poolConfigured: true,
        localHostEnsure: {
          ensureReady: () =>
            new Promise((resolve) =>
              completions.push(() => resolve({ ok: true })),
            ),
        },
      });
      for (const host of ["a", "b", "c"]) s.answer(host);
      for (const host of ["a", "b", "c"]) {
        s.drop(host);
        s.refuse(host);
      }
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId: "a-proof",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      s.clock.advance(15_000);
      s.answer("b");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: "b",
        probedOnSessionId: "b-2",
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
      s.clock.advance(4_000);
      s.answer("a");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: "a",
        probedOnSessionId: "a-2",
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
      const rows = ["a", "b", "c", "d"].map((host) =>
        fleetHost(host, "remote"),
      );
      s.authority.fleet.publish(0, "l", [...rows, fleetHost("l", "local")]);
      s.authority.fleet.publish(0, null, rows);
      expect(completions).toHaveLength(1);
      const seen: unknown[] = [];
      s.engine.onSelectionChanged(({ change }) => {
        if (change.returnedToLeftHost) {
          seen.push(change.servingPeer);
          s.drop("b");
        }
      });
      if (order === "timer-first") s.clock.advance(1_000);
      else s.clock.elapseWithoutFiring(1_000);
      completions.shift()?.();
      await Promise.resolve();
      s.clock.advance(0);
      expect(seen).toEqual([computer("b")]);
      expect(s.effective()).toBe("a");
      expect(s.servingPeer()).toEqual(computer("a"));
      s.clock.advance(4_999);
      expect(s.servingPeer()).toEqual(computer("a"));
      s.authority.dispose();
    },
  );
  it.each([
    "expired-failure",
    "expired-success",
    "stopped-failure",
    "stopped-success",
  ] as const)(
    "preserves earned pool credit across a %s current-local ensure completion in both orders",
    async (condition) => {
      for (const order of ["timer-first", "completion-first"] as const) {
        const completions: Array<() => void> = [];
        const s = scene({
          hostIds: ["a", "b", "c", "d"],
          preferred: null,
          poolConfigured: true,
          localHostEnsure: {
            ensureReady: () =>
              new Promise((resolve) =>
                completions.push(() =>
                  resolve(
                    condition.endsWith("success")
                      ? { ok: true }
                      : { ok: false, deferred: false, reason: "fixture" },
                  ),
                ),
              ),
          },
        });
        for (const host of ["a", "b", "c"]) s.answer(host);
        for (const host of ["a", "b", "c"]) {
          s.drop(host);
          s.refuse(host);
        }
        const rows = ["a", "b", "c", "d"].map((host) =>
          fleetHost(host, "remote"),
        );
        s.authority.fleet.publish(0, "l", [...rows, fleetHost("l", "local")]);
        expect(completions).toHaveLength(1);
        if (condition.startsWith("expired"))
          s.clock.advance(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS - RETURN_MS);
        else
          s.engine.ingestEvidence(WINDOW, s.incarnationId, {
            kind: "final-stop",
            hostId: "l",
            hostInstanceId: "stopped-l",
            at: s.clock.now(),
          });
        s.engine.ingestEvidence(WINDOW, s.incarnationId, {
          kind: "dial",
          hostId: "a",
          attemptId: "a-proof",
          outcome: "success",
          absentParkId: null,
          transportKind: "remote-relay",
          at: s.clock.now(),
        });
        s.clock.advance(15_000);
        s.answer("b");
        s.engine.ingestEvidence(WINDOW, s.incarnationId, {
          kind: "compat",
          hostId: "b",
          probedOnSessionId: "b-2",
          hostVersion: "2",
          verdict: "compatible",
          incompatibility: null,
          at: s.clock.now(),
        });
        s.clock.advance(4_000);
        s.answer("a");
        s.engine.ingestEvidence(WINDOW, s.incarnationId, {
          kind: "compat",
          hostId: "a",
          probedOnSessionId: "a-2",
          hostVersion: "2",
          verdict: "compatible",
          incompatibility: null,
          at: s.clock.now(),
        });
        const seen: unknown[] = [];
        s.engine.onSelectionChanged(({ change }) => {
          if (change.returnedToLeftHost) {
            seen.push(change.servingPeer);
            s.drop("b");
          }
        });
        if (order === "timer-first") s.clock.advance(1_000);
        else s.clock.elapseWithoutFiring(1_000);
        completions.shift()?.();
        await Promise.resolve();
        s.clock.advance(0);
        expect(seen).toEqual([computer("b")]);
        expect(s.effective()).toBe("a");
        expect(s.servingPeer()).toEqual(computer("a"));
        s.clock.advance(4_999);
        expect(s.servingPeer()).toEqual(computer("a"));
        s.authority.dispose();
      }
    },
  );
  it.each(["timer-first", "fleet-first"] as const)(
    "settles a due gone window before an equal local retry in %s order",
    async (order) => {
      const completions: Array<() => void> = [];
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: false,
        localHostEnsure: {
          ensureReady: () =>
            new Promise((resolve) =>
              completions.push(() =>
                resolve({ ok: false, deferred: false, reason: "fixture" }),
              ),
            ),
        },
      });
      s.answer("a");
      s.answer("b");
      s.answer("c");
      const rows = [
        fleetHost("a", "remote"),
        fleetHost("b", "remote"),
        fleetHost("c", "remote"),
        fleetHost("l", "local"),
      ];
      s.authority.fleet.publish(0, "l", rows);
      for (let i = 0; i < 3; i++)
        s.engine.ingestEvidence(WINDOW, s.incarnationId, {
          kind: "dial",
          hostId: "l",
          attemptId: `l-refuse-${i}`,
          outcome: "confirmed-refusal",
          absentParkId: null,
          transportKind: "local-ws",
          at: s.clock.now(),
        });
      completions.shift()?.();
      await Promise.resolve();
      s.drop("a");
      s.refuse("a");
      s.drop("b");
      s.clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
      s.clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
      completions.shift()?.();
      await Promise.resolve();
      if (order === "timer-first")
        s.clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
      else s.clock.elapseWithoutFiring(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
      s.authority.fleet.publish(0, "l", rows);
      s.clock.advance(0);
      expect(s.effective()).toBe("c");
      expect(completions).toHaveLength(1);
      s.authority.dispose();
    },
  );
  it.each(["automatic", "activate"] as const)(
    "clears earlier departures when the preferred connecting host becomes ready after %s selection",
    async (how) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: "c",
        poolConfigured: false,
      });
      s.refuse("c");
      s.answer("a");
      s.answer("b");
      s.drop("a");
      s.refuse("a");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "c",
        attemptId: "c-proof",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      s.clock.advance(1);
      s.answer("a");
      if (how === "automatic") s.clock.advance(19_999);
      else {
        s.clock.elapseWithoutFiring(19_999);
        expect(await s.engine.activate(WINDOW, s.incarnationId, "c")).toEqual({
          ok: true,
        });
        s.clock.advance(0);
      }
      expect(s.effective()).toBe("c");
      expect(s.engine.snapshot().awaitedHostIds).toContain("a");
      s.answer("c");
      expect(s.engine.snapshot().awaitedHostIds).not.toContain("a");
      s.authority.dispose();
    },
  );
  it("keeps earlier departures when an explicitly chosen connecting host fails", async () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.refuse("a");
    s.answer("a");
    expect(await s.engine.activate(WINDOW, s.incarnationId, "c")).toEqual({
      ok: true,
    });
    expect(s.engine.snapshot().awaitedHostIds).toContain("a");
    s.refuse("c");
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });
  it.each(["timer-first", "fleet-first"] as const)(
    "publishes the committed fleet to a return listener in %s order",
    async (order) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: "a",
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.drop("a");
      s.refuse("a");
      s.answer("a");
      let attempt: Promise<unknown> | null = null;
      const before = selectionChanges(s.authority).length;
      s.engine.onSelectionChanged(({ change }) => {
        if (change.returnedToLeftHost)
          attempt = s.engine.activate(WINDOW, s.incarnationId, "z");
      });
      if (order === "timer-first") s.clock.advance(RETURN_MS);
      else s.clock.elapseWithoutFiring(RETURN_MS);
      s.authority.fleet.publish(0, null, [
        fleetHost("a", "remote"),
        fleetHost("b", "remote"),
        fleetHost("z", "remote"),
      ]);
      s.clock.advance(0);
      expect(attempt).not.toBeNull();
      expect(await attempt).toEqual(
        order === "timer-first"
          ? { ok: false, reason: "unknown-host" }
          : { ok: true },
      );
      expect(s.effective()).toBe(order === "timer-first" ? "a" : "z");
      expect(
        selectionChanges(s.authority)
          .slice(before)
          .map((change) => [
            change.previousEffectiveHostId,
            change.effectiveHostId,
            change.cause,
          ]),
      ).toEqual(
        order === "timer-first"
          ? [["b", "a", "recovery"]]
          : [
              ["b", "a", "recovery"],
              ["a", "z", "activate"],
            ],
      );
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "fleet-first"] as const)(
    "uses deadline-time leases for pool credit when a restart lapses in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b", "c", "d"],
        preferred: null,
        poolConfigured: true,
      });
      for (const host of ["a", "b", "c"]) s.answer(host);
      for (const host of ["a", "b", "c"]) {
        s.drop(host);
        s.refuse(host);
      }
      s.answer("c");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "restart-intent",
        hostId: "c",
        tombstoneId: "c-restart",
        expiresAt: null,
        at: s.clock.now(),
      });
      s.clock.advance(40_000);
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId: "a-proof",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      s.clock.advance(15_000);
      s.answer("d");
      s.answer("b");
      s.clock.advance(4_000);
      s.answer("a");
      if (order === "timer-first") s.clock.advance(1_000);
      else s.clock.elapseWithoutFiring(1_000);
      s.authority.fleet.publish(
        0,
        null,
        ["a", "b", "d"].map((host) => fleetHost(host, "remote")),
      );
      s.clock.advance(0);
      expect(s.servingPeer()).toEqual(
        order === "timer-first" ? { kind: "pool" } : computer("b"),
      );
      s.clock.advance(5_000);
      expect(s.servingPeer()).toEqual(computer("b"));
      s.authority.dispose();
    },
  );
  it.each([
    ["timer-first", true],
    ["fleet-first", true],
    ["timer-first", false],
    ["fleet-first", false],
  ] as const)(
    "ignores removal of a lower-ranked ready host at a %s deadline (team %s)",
    (order, teamOwned) => {
      const s = scene({
        hostIds: ["a", "b", "c", "d"],
        preferred: null,
        poolConfigured: true,
      });
      for (const host of ["a", "b", "c"]) s.answer(host);
      for (const host of ["a", "b", "c"]) {
        s.drop(host);
        s.refuse(host);
      }
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId: "a-proof",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      s.clock.advance(15_000);
      s.answer("b");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: "b",
        probedOnSessionId: "b-2",
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
      s.clock.advance(4_000);
      s.answer("a");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: "a",
        probedOnSessionId: "a-2",
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
      const rows = ["a", "b", "c", "d"].map((host) =>
        fleetHost(host, "remote"),
      );
      s.authority.fleet.publish(0, null, [
        ...rows,
        { ...fleetHost("zz", "remote"), teamOwned },
      ]);
      s.answer("zz");
      const seen: unknown[] = [];
      s.engine.onSelectionChanged(({ change }) => {
        if (change.returnedToLeftHost) {
          seen.push(change.servingPeer);
          s.drop("b");
        }
      });
      if (order === "timer-first") s.clock.advance(1_000);
      else s.clock.elapseWithoutFiring(1_000);
      s.authority.fleet.publish(0, null, rows);
      s.clock.advance(0);
      expect(seen).toEqual([computer("b")]);
      expect(s.servingPeer()).toEqual(computer("a"));
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "fleet-first"] as const)(
    "restarts pool credit for a newly re-added higher-ranked ready host in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b", "c", "d"],
        preferred: null,
        poolConfigured: true,
      });
      for (const host of ["a", "b", "c"]) s.answer(host);
      for (const host of ["a", "b", "c"]) {
        s.drop(host);
        s.refuse(host);
      }
      s.authority.fleet.publish(
        0,
        null,
        ["a", "b", "d"].map((host) => fleetHost(host, "remote")),
      );
      s.answer("c");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId: "a-proof",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      s.clock.advance(15_000);
      s.answer("d");
      s.answer("b");
      s.clock.advance(4_000);
      s.answer("a");
      if (order === "timer-first") s.clock.advance(1_000);
      else s.clock.elapseWithoutFiring(1_000);
      s.authority.fleet.publish(
        0,
        null,
        ["a", "b", "c", "d"].map((host) => fleetHost(host, "remote")),
      );
      s.clock.advance(0);
      expect(s.effective()).toBe("a");
      expect(s.servingPeer()).toEqual(
        order === "timer-first" ? computer("c") : { kind: "pool" },
      );
      s.clock.advance(5_000);
      expect(s.servingPeer()).toEqual(computer("c"));
      s.authority.dispose();
    },
  );
  it.each([
    ["timer-first", "direct-park"],
    ["fleet-first", "direct-park"],
    ["timer-first", "return-route"],
    ["fleet-first", "return-route"],
    ["timer-first", "add-local"],
    ["fleet-first", "add-local"],
  ] as const)(
    "settles due pool credit before a %s %s listener loss",
    (order, update) => {
      const s = scene({
        hostIds: ["a", "b", "c", "d"],
        preferred: null,
        poolConfigured: true,
      });
      for (const host of ["a", "b", "c"]) s.answer(host);
      for (const host of ["a", "b", "c"]) {
        s.drop(host);
        s.refuse(host);
      }
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId: "a-proof",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      s.clock.advance(15_000);
      s.answer("b");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: "b",
        probedOnSessionId: "b-2",
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
      s.clock.advance(4_000);
      s.answer("a");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: "a",
        probedOnSessionId: "a-2",
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
      if (update === "direct-park")
        s.engine.ingestEvidence(WINDOW, s.incarnationId, {
          kind: "dial",
          hostId: "d",
          attemptId: "d-park",
          outcome: "confirmed-refusal",
          absentParkId: "park-d",
          transportKind: "remote-relay",
          at: s.clock.now(),
        });
      const observed: unknown[] = [];
      s.engine.onSelectionChanged(({ change }) => {
        if (change.returnedToLeftHost) {
          observed.push(change.servingPeer);
          s.drop("b");
        }
      });
      if (order === "timer-first") s.clock.advance(1_000);
      else s.clock.elapseWithoutFiring(1_000);
      s.authority.fleet.publish(0, update === "add-local" ? "l" : null, [
        update === "return-route"
          ? { ...fleetHost("a", "remote"), route: "relay-unconfirmed" }
          : fleetHost("a", "remote"),
        fleetHost("b", "remote"),
        fleetHost("c", "remote"),
        update === "direct-park"
          ? { ...fleetHost("d", "remote"), route: "direct" }
          : fleetHost("d", "remote"),
        ...(update === "add-local" ? [fleetHost("l", "local")] : []),
      ]);
      s.clock.advance(0);
      const localFirst = update === "add-local" && order === "fleet-first";
      expect(observed).toEqual(localFirst ? [] : [computer("b")]);
      expect(s.effective()).toBe(localFirst ? "b" : "a");
      expect(s.servingPeer()).toEqual(computer(localFirst ? "b" : "a"));
      s.clock.advance(4_999);
      expect(s.servingPeer()).toEqual(computer(localFirst ? "b" : "a"));
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "fleet-first"] as const)(
    "resets the old local startup hold when local identity changes in %s order",
    (order) => {
      const clock = createFakeAuthorityClock(0);
      let calls = 0;
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: "l1",
          hosts: [fleetHost("l1", "local")],
        },
        initialIdentityKey: "acct",
        poolConfigured: true,
        clock,
        localHostEnsure: {
          ensureReady: () => {
            calls += 1;
            return new Promise(() => {});
          },
        },
      });
      const engine = authority.engine;
      const attached = engine.attach(WINDOW, {
        attachSeq: engine.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [
          { hostId: "pool", sessionId: "pool1", transportKind: "pool-direct" },
        ],
      });
      expect(attached.ok).toBe(true);
      if (order === "timer-first")
        clock.advance(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS);
      else clock.elapseWithoutFiring(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS);
      authority.fleet.publish(0, "l2", [fleetHost("l2", "local")]);
      clock.advance(0);
      expect(calls).toBe(2);
      expect(engine.snapshot().effectiveHostId).toBe("l2");
      expect(engine.snapshot().servingPeer).toEqual(computer("l2"));
      authority.dispose();
    },
  );
  it.each(["compat-first", "ready-first"] as const)(
    "keeps ordinary compatible serving ranking after an explicit reconnecting activation in %s order",
    async (order) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: true,
      });
      s.authority.fleet.publish(0, null, [
        fleetHost("a", "remote"),
        fleetHost("b", "remote"),
        { ...fleetHost("c", "remote"), route: "direct" },
      ]);
      s.answer("c");
      s.answer("a");
      s.answer("b");
      s.drop("c");
      s.refuse("c");
      s.drop("a");
      expect(await s.engine.activate(WINDOW, s.incarnationId, "b")).toEqual({
        ok: true,
      });
      expect(await s.engine.activate(WINDOW, s.incarnationId, "a")).toEqual({
        ok: true,
      });
      const compat = () =>
        s.engine.ingestEvidence(WINDOW, s.incarnationId, {
          kind: "compat",
          hostId: "c",
          probedOnSessionId: "c-2",
          hostVersion: "2",
          verdict: "compatible",
          incompatibility: null,
          at: s.clock.now(),
        });
      if (order === "compat-first") {
        compat();
        s.answer("c");
      } else {
        s.answer("c");
        compat();
      }
      expect(s.effective()).toBe("a");
      expect(s.servingPeer()).toEqual(computer("c"));
      s.authority.dispose();
    },
  );
  it.each([
    ["timer-first", "unready-route"],
    ["fleet-first", "unready-route"],
    ["timer-first", "ready-route"],
    ["fleet-first", "ready-route"],
    ["timer-first", "added-host"],
    ["fleet-first", "added-host"],
  ] as const)(
    "reconciles a due return through %s %s fleet update",
    (order, update) => {
      const s = scene({
        hostIds: ["a", "b", "c", "d"],
        preferred: null,
        poolConfigured: true,
      });
      for (const host of ["a", "b", "c"]) s.answer(host);
      for (const host of ["a", "b", "c"]) {
        s.drop(host);
        s.refuse(host);
      }
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId: "a-proof",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      s.clock.advance(15_000);
      s.answer("b");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: "b",
        probedOnSessionId: "b-2",
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
      s.clock.advance(4_000);
      s.answer("a");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: "a",
        probedOnSessionId: "a-2",
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
      const before = selectionChanges(s.authority).length;
      if (order === "timer-first") s.clock.advance(1_000);
      else s.clock.elapseWithoutFiring(1_000);
      s.authority.fleet.publish(0, null, [
        fleetHost("a", "remote"),
        update === "ready-route"
          ? { ...fleetHost("b", "remote"), route: "relay-unconfirmed" }
          : fleetHost("b", "remote"),
        fleetHost("c", "remote"),
        update === "unready-route"
          ? { ...fleetHost("d", "remote"), route: "relay-unconfirmed" }
          : fleetHost("d", "remote"),
        ...(update === "added-host" ? [fleetHost("e", "remote")] : []),
      ]);
      s.clock.advance(0);
      expect(
        selectionChanges(s.authority)
          .slice(before)
          .map((change) => [
            change.effectiveHostId,
            change.servingPeer,
            change.returnedToLeftHost === true,
          ]),
      ).toEqual([["a", computer("b"), true]]);
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "fleet-first"] as const)(
    "releases old local cooldown on replacement in %s order",
    (order) => {
      const clock = createFakeAuthorityClock(0);
      let calls = 0;
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: "l1",
          hosts: [fleetHost("l1", "local"), fleetHost("r", "remote")],
        },
        initialIdentityKey: "acct",
        clock,
        localHostEnsure: {
          ensureReady: () => {
            calls += 1;
            return new Promise(() => {});
          },
        },
      });
      const engine = authority.engine;
      const attached = engine.attach(WINDOW, {
        attachSeq: engine.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [
          { hostId: "r", sessionId: "r", transportKind: "remote-relay" },
        ],
      });
      expect(attached.ok).toBe(true);
      expect(calls).toBe(1);
      clock.advance(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS - 1);
      if (order === "timer-first") clock.advance(1);
      else clock.elapseWithoutFiring(1);
      authority.fleet.publish(0, "l2", [
        fleetHost("l2", "local"),
        fleetHost("r", "remote"),
      ]);
      clock.advance(0);
      expect(calls).toBe(2);
      expect(
        engine.snapshot().leases.find((lease) => lease.hostId === "l2")?.status,
      ).toBe("connecting");
      authority.dispose();
    },
  );
  it.each(["loss-first", "fleet-first"] as const)(
    "preserves local serving priority over a disconnected window in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: true,
      });
      s.answer("a");
      s.answer("b");
      s.answer("c");
      s.drop("a");
      s.refuse("a");
      s.answer("a");
      const fleet = () =>
        s.authority.fleet.publish(0, "c", [
          fleetHost("a", "remote"),
          fleetHost("b", "remote"),
          fleetHost("c", "local"),
        ]);
      if (order === "loss-first") {
        s.drop("b");
        fleet();
      } else {
        fleet();
        s.drop("b");
      }
      expect(s.effective()).toBe("b");
      expect(s.servingPeer()).toEqual(computer("c"));
      s.authority.dispose();
    },
  );
  it("clears automatic departures when a ready effective preferred host is activated again", async () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: "b",
      poolConfigured: true,
    });
    s.refuse("b");
    s.answer("a");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "dial",
      hostId: "b",
      attemptId: "b-proof",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    s.drop("a");
    s.refuse("a");
    s.answer("b");
    s.answer("a");
    s.answer("c");
    expect(s.effective()).toBe("b");
    expect(await s.engine.activate(WINDOW, s.incarnationId, "b")).toEqual({
      ok: true,
    });
    expect(s.engine.snapshot().awaitedHostIds).not.toContain("a");
    s.drop("b");
    for (let i = 0; i < 3; i++)
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "b",
        attemptId: `b-new-refusal-${i}`,
        outcome: "confirmed-refusal",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });
  it.each(["timer-first", "evidence-first"] as const)(
    "keeps return and incompatibility serving and awaited tuples distinct in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: true,
      });
      s.answer("a");
      s.answer("b");
      s.answer("c");
      s.drop("a");
      s.refuse("a");
      s.drop("b");
      s.refuse("b");
      s.answer("b");
      s.clock.advance(10_000);
      s.answer("a");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: "a",
        probedOnSessionId: "a-2",
        hostVersion: "2.0.0",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
      expect(s.effective()).toBe("c");
      expect(s.servingPeer()).toEqual(computer("a"));
      const before = selectionChanges(s.authority).length;
      if (order === "timer-first") s.clock.advance(10_000);
      else s.clock.elapseWithoutFiring(10_000);
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: "a",
        probedOnSessionId: "a-2",
        hostVersion: "1.0.0",
        verdict: "incompatible",
        incompatibility: {
          code: "protocol-major-behind",
          hostVersion: "1.0.0",
          minSupportedVersion: "2.0.0",
          clientCompatibility: null,
        },
        at: s.clock.now(),
      });
      s.clock.advance(0);
      expect(
        selectionChanges(s.authority)
          .slice(before)
          .map((change) => [
            change.effectiveHostId,
            change.servingPeer,
            change.awaitedHostIds,
            change.returnedToLeftHost === true,
          ]),
      ).toEqual(
        order === "timer-first"
          ? [
              ["b", computer("a"), ["a"], true],
              ["b", computer("b"), [], false],
            ]
          : [["b", computer("c"), [], true]],
      );
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "fleet-first"] as const)(
    "delivers the first ready computer return coherently from pool in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: null,
        poolConfigured: true,
      });
      const dial = (
        hostId: string,
        attemptId: string,
        outcome: "success" | "confirmed-refusal",
      ) =>
        s.engine.ingestEvidence(WINDOW, s.incarnationId, {
          kind: "dial",
          hostId,
          attemptId,
          outcome,
          absentParkId: null,
          transportKind: "remote-relay",
          at: s.clock.now(),
        });
      dial("a", "a-first", "success");
      dial("b", "b-first", "success");
      for (let i = 0; i < 3; i++)
        dial("a", `a-refuse-${i}`, "confirmed-refusal");
      s.answer("a");
      expect(s.effective()).toBe("b");
      const peers: unknown[] = [];
      s.engine.onSelectionChanged(({ change }) => {
        if (change.returnedToLeftHost) {
          peers.push(change.servingPeer);
          s.drop("a");
        }
      });
      if (order === "timer-first") s.clock.advance(RETURN_MS);
      else s.clock.elapseWithoutFiring(RETURN_MS);
      s.authority.fleet.publish(0, null, [
        fleetHost("a", "remote"),
        fleetHost("b", "remote"),
      ]);
      s.clock.advance(0);
      expect(peers).toEqual([computer("a")]);
      expect(s.effective()).toBe("a");
      expect(s.servingPeer()).toEqual(computer("a"));
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "malformed-first"] as const)(
    "arms the last-session ceiling when a returned reporter sends a malformed attach in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      const other = s.engine.attach("other", {
        attachSeq: s.engine.allocateAttachSeq("other"),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [
          { hostId: "b", sessionId: "b1", transportKind: "remote-relay" },
        ],
      });
      expect(other.ok).toBe(true);
      s.drop("a");
      s.refuse("a");
      s.answer("a");
      expect(s.effective()).toBe("b");
      if (order === "timer-first") s.clock.advance(RETURN_MS);
      else s.clock.elapseWithoutFiring(RETURN_MS);
      expect(
        s.engine.refuseMalformedAttach(
          WINDOW,
          s.engine.allocateAttachSeq(WINDOW),
        ),
      ).toBe(true);
      s.clock.advance(0);
      expect(s.effective()).toBe(order === "timer-first" ? "a" : "b");
      s.clock.advance(CEILING_MS);
      expect(s.effective()).toBe("b");
      s.authority.dispose();
    },
  );
  it.each([
    "timer-first",
    "fleet-first",
    "evidence-first",
    "attach-first",
  ] as const)(
    "delivers a settled return peer before a listener loses its session in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: null,
        poolConfigured: true,
      });
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId: "a-first",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      s.answer("b");
      s.refuse("a");
      s.answer("a");
      const peers: unknown[] = [];
      s.engine.onSelectionChanged(({ change }) => {
        if (change.returnedToLeftHost) {
          peers.push(change.servingPeer);
          s.drop("a");
        }
      });
      if (order === "timer-first") s.clock.advance(RETURN_MS);
      else s.clock.elapseWithoutFiring(RETURN_MS);
      if (order === "fleet-first")
        s.authority.fleet.publish(0, null, [
          fleetHost("a", "remote"),
          fleetHost("b", "remote"),
        ]);
      else if (order === "evidence-first")
        s.engine.ingestEvidence(WINDOW, s.incarnationId, {
          kind: "dial",
          hostId: "b",
          attemptId: "b-noop",
          outcome: "indeterminate",
          absentParkId: null,
          transportKind: "remote-relay",
          at: s.clock.now(),
        });
      else if (order === "attach-first")
        expect(
          s.engine.attach("empty", {
            attachSeq: s.engine.allocateAttachSeq("empty"),
            callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
            liveSessions: [],
          }).ok,
        ).toBe(true);
      s.clock.advance(0);
      expect(peers).toEqual([computer("a")]);
      expect(s.effective()).toBe("a");
      expect(s.servingPeer()).toEqual(computer("a"));
      s.authority.dispose();
    },
  );
  it("keeps main's restart hold after a returned host becomes team-owned", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: true,
    });
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "dial",
      hostId: "a",
      attemptId: "a-first",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    s.answer("b");
    s.refuse("a");
    s.answer("a");
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("a");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "restart-intent",
      hostId: "a",
      tombstoneId: "a-restart",
      expiresAt: null,
      at: s.clock.now(),
    });
    s.drop("a");
    s.authority.fleet.publish(0, null, [
      { ...fleetHost("a", "remote"), teamOwned: true },
      fleetHost("b", "remote"),
    ]);
    expect(s.effective()).toBe("a");
    expect(s.servingPeer()).toEqual(computer("a"));
    s.clock.advance(RESTART_INTENT_EPISODE_MS);
    expect(s.effective()).toBe("b");
    expect(s.servingPeer()).toEqual(computer("b"));
    s.authority.dispose();
  });
  it.each(["timer-first", "loss-first"] as const)(
    "releases a connecting serving fallback that becomes team-owned in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b", "c", "d"],
        preferred: null,
        poolConfigured: true,
      });
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId: "a-success",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      s.answer("b");
      s.refuse("a");
      s.answer("a");
      s.answer("d");
      if (order === "timer-first") s.clock.advance(RETURN_MS);
      else s.clock.elapseWithoutFiring(RETURN_MS);
      s.drop("a");
      s.drop("b");
      s.authority.fleet.publish(0, null, [
        fleetHost("a", "remote"),
        { ...fleetHost("b", "remote"), teamOwned: true },
        fleetHost("c", "remote"),
        fleetHost("d", "remote"),
      ]);
      expect(s.effective()).toBe(order === "timer-first" ? "a" : "d");
      expect(s.servingPeer()).toEqual(
        computer(order === "timer-first" ? "a" : "d"),
      );
      s.clock.advance(5_000);
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "c",
        attemptId: "c-noop",
        outcome: "indeterminate",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      expect(s.servingPeer()).toEqual(
        computer(order === "timer-first" ? "a" : "d"),
      );
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "fleet-first"] as const)(
    "does not serve a fallback that becomes team-owned during return in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b", "c", "d"],
        preferred: null,
        poolConfigured: true,
      });
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId: "a-success",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      s.answer("b");
      s.refuse("a");
      s.answer("a");
      s.answer("d");
      if (order === "timer-first") s.clock.advance(RETURN_MS);
      else s.clock.elapseWithoutFiring(RETURN_MS);
      s.authority.fleet.publish(0, null, [
        { ...fleetHost("b", "remote"), teamOwned: true },
        fleetHost("c", "remote"),
        fleetHost("d", "remote"),
      ]);
      s.clock.advance(0);
      expect(s.effective()).toBe("c");
      expect(s.servingPeer()).toEqual(computer("d"));
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "fleet-first"] as const)(
    "keeps serving order when a return listener republishes the fleet in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: true,
      });
      s.answer("a");
      s.answer("c");
      s.drop("a");
      s.refuse("a");
      s.answer("b");
      s.drop("c");
      s.refuse("c");
      s.drop("b");
      s.clock.advance(CEILING_MS - RETURN_MS);
      s.answer("a");
      s.answer("c");
      const rows = [
        fleetHost("a", "remote"),
        fleetHost("b", "remote"),
        fleetHost("c", "remote"),
      ];
      let republished = false;
      s.engine.onSelectionChanged(({ change }) => {
        if (change.returnedToLeftHost && !republished) {
          republished = true;
          s.authority.fleet.publish(0, null, rows);
        }
      });
      if (order === "timer-first") s.clock.advance(RETURN_MS);
      else s.clock.elapseWithoutFiring(RETURN_MS);
      s.authority.fleet.publish(0, null, rows);
      s.clock.advance(0);
      expect(republished).toBe(true);
      expect(s.effective()).toBe("a");
      expect(s.servingPeer()).toEqual(computer("a"));
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "completion-first"] as const)(
    "does not apply a superseded ensure timeout to the new local host in %s order",
    async (order) => {
      const clock = createFakeAuthorityClock(0);
      const completions: Array<() => void> = [];
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: "l1",
          hosts: [fleetHost("l1", "local"), fleetHost("r", "remote")],
        },
        initialIdentityKey: "acct",
        poolConfigured: true,
        clock,
        localHostEnsure: {
          ensureReady: () =>
            new Promise((resolve) =>
              completions.push(() => resolve({ ok: true })),
            ),
        },
      });
      const engine = authority.engine;
      const attached = engine.attach(WINDOW, {
        attachSeq: engine.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [
          { hostId: "pool", sessionId: "p", transportKind: "pool-direct" },
        ],
      });
      if (!attached.ok) throw new Error("attach refused");
      engine.ingestEvidence(WINDOW, attached.incarnationId, {
        kind: "session",
        hostId: "r",
        sessionId: "r",
        transition: "established",
        transportKind: "remote-relay",
        at: clock.now(),
      });
      clock.advance(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS - 1);
      authority.fleet.publish(0, "l2", [
        fleetHost("l2", "local"),
        fleetHost("r", "remote"),
      ]);
      if (order === "timer-first") clock.advance(1);
      else clock.elapseWithoutFiring(1);
      completions.shift()?.();
      await Promise.resolve();
      clock.advance(0);
      expect([
        engine.snapshot().effectiveHostId,
        engine.snapshot().servingPeer,
      ]).toEqual(["l2", computer("l2")]);
      expect(
        engine.snapshot().leases.find((lease) => lease.hostId === "l2")?.status,
      ).toBe("connecting");
      authority.dispose();
    },
  );
  it.each(["timer-first", "fleet-first"] as const)(
    "leaves an ineligible returned host immediately on ownership change in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      s.answer("a");
      s.clock.advance(RETURN_MS - 2_000);
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "restart-intent",
        hostId: "b",
        tombstoneId: "b-restart",
        expiresAt: null,
        at: s.clock.now(),
      });
      s.drop("b");
      s.clock.advance(1_000);
      s.answer("b");
      expect(s.effective()).toBe("b");
      if (order === "timer-first") s.clock.advance(1_000);
      else s.clock.elapseWithoutFiring(1_000);
      s.authority.fleet.publish(0, null, [
        { ...fleetHost("a", "remote"), teamOwned: true },
        fleetHost("b", "remote"),
      ]);
      s.clock.advance(0);
      expect(s.effective()).toBe("b");
      expect(s.servingPeer()).toEqual(computer("b"));
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "loss-first"] as const)(
    "keeps a ready serving fallback when a return loses its session in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: null,
        poolConfigured: true,
      });
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId: "a-success",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      s.answer("b");
      s.refuse("a");
      s.answer("a");
      expect(s.effective()).toBe("b");
      expect(s.servingPeer()).toEqual(computer("b"));
      if (order === "timer-first") s.clock.advance(RETURN_MS);
      else s.clock.elapseWithoutFiring(RETURN_MS);
      s.drop("a");
      s.clock.advance(0);
      expect(s.effective()).toBe(order === "timer-first" ? "a" : "b");
      expect(s.servingPeer()).toEqual(
        computer(order === "timer-first" ? "a" : "b"),
      );
      s.clock.advance(1_000);
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "b",
        attemptId: "b-indeterminate",
        outcome: "indeterminate",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      expect(s.servingPeer()).toEqual(
        computer(order === "timer-first" ? "a" : "b"),
      );
      s.clock.advance(59_000);
      expect(s.servingPeer()).toEqual(
        computer(order === "timer-first" ? "a" : "b"),
      );
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "completion-first"] as const)(
    "never leaves a dead local serving across a clock boundary in %s order",
    async (order) => {
      const base = createFakeAuthorityClock(0);
      let cross = false;
      const clock: FakeAuthorityClock = {
        ...base,
        now: () => {
          const at = base.now();
          if (cross) {
            cross = false;
            base.elapseWithoutFiring(1);
          }
          return at;
        },
      };
      const completions: Array<() => void> = [];
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: "l",
          hosts: [fleetHost("l", "local")],
        },
        initialIdentityKey: "acct",
        poolConfigured: true,
        clock,
        localHostEnsure: {
          ensureReady: () =>
            new Promise((resolve) =>
              completions.push(() => resolve({ ok: true })),
            ),
        },
      });
      const engine = authority.engine;
      const attached = engine.attach(WINDOW, {
        attachSeq: engine.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [
          { hostId: "pool", sessionId: "p", transportKind: "pool-direct" },
        ],
      });
      expect(attached.ok).toBe(true);
      if (order === "timer-first")
        base.advance(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS);
      else {
        base.elapseWithoutFiring(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS - 1);
        cross = true;
      }
      completions.shift()?.();
      await Promise.resolve();
      base.advance(0);
      const snapshot = engine.snapshot();
      expect(
        snapshot.leases.find((lease) => lease.hostId === "l")?.status ===
          "dead" &&
          snapshot.servingPeer?.kind === "computer" &&
          snapshot.servingPeer.hostId === "l",
      ).toBe(false);
      base.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS - 1);
      const later = engine.snapshot();
      expect(
        later.leases.find((lease) => lease.hostId === "l")?.status === "dead" &&
          later.servingPeer?.kind === "computer" &&
          later.servingPeer.hostId === "l",
      ).toBe(false);
      authority.dispose();
    },
  );
  it.each(["timer-first", "evidence-first"] as const)(
    "does not announce a host depending on an unstarted ensure in %s order",
    async (order) => {
      const clock = createFakeAuthorityClock(0);
      const completions: Array<() => void> = [];
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: "l",
          hosts: [
            fleetHost("l", "local"),
            fleetHost("b", "remote"),
            fleetHost("c", "remote"),
          ],
        },
        initialIdentityKey: "acct",
        clock,
        localHostEnsure: {
          ensureReady: () =>
            new Promise((resolve) =>
              completions.push(() =>
                resolve({ ok: false, deferred: false, reason: "fixture" }),
              ),
            ),
        },
      });
      const engine = authority.engine;
      const attached = engine.attach(WINDOW, {
        attachSeq: engine.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      });
      if (!attached.ok) throw new Error("attach refused");
      const send = (evidence: SelectionEvidenceReport) =>
        engine.ingestEvidence(WINDOW, attached.incarnationId, evidence);
      const session = (hostId: string, transition: "established" | "lost") =>
        send({
          kind: "session",
          hostId,
          sessionId: hostId,
          transition,
          transportKind: "remote-relay",
          at: clock.now(),
        });
      session("b", "established");
      session("c", "established");
      for (let i = 0; i < 3; i++)
        send({
          kind: "dial",
          hostId: "l",
          attemptId: `l-${i}`,
          outcome: "confirmed-refusal",
          absentParkId: null,
          transportKind: "local-ws",
          at: clock.now(),
        });
      completions.shift()?.();
      await Promise.resolve();
      session("b", "lost");
      clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
      clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
      completions.shift()?.();
      await Promise.resolve();
      const before = selectionChanges(authority).length;
      if (order === "timer-first")
        clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
      else clock.elapseWithoutFiring(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
      send({
        kind: "compat",
        hostId: "l",
        probedOnSessionId: null,
        hostVersion: "1.0.0",
        verdict: "incompatible",
        incompatibility: {
          code: "protocol-major-behind",
          hostVersion: "1.0.0",
          minSupportedVersion: "2.0.0",
          clientCompatibility: null,
        },
        at: clock.now(),
      });
      clock.advance(0);
      const moves = selectionChanges(authority)
        .slice(before)
        .filter(
          (change) => change.previousEffectiveHostId !== change.effectiveHostId,
        )
        .map((change) => change.effectiveHostId);
      // With no departure episode, preserve main's ordinary timer order.
      expect(moves).toEqual(order === "timer-first" ? ["l", "c"] : ["c"]);
      expect(engine.snapshot().effectiveHostId).toBe("c");
      expect(completions).toHaveLength(order === "timer-first" ? 1 : 0);
      authority.dispose();
    },
  );
  it.each(["timer-first", "outage-first"] as const)(
    "finishes serving after a reentrant outage clear in %s order",
    (order) => {
      const clock = createFakeAuthorityClock(0);
      let busy = false;
      const listeners = new Set<(busy: boolean) => void>();
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: "l",
          hosts: [
            fleetHost("a", "remote"),
            fleetHost("b", "remote"),
            fleetHost("l", "local"),
          ],
        },
        initialIdentityKey: "acct",
        poolConfigured: true,
        clock,
        localHostEnsure: { ensureReady: () => new Promise(() => {}) },
        localHostOutage: {
          inExpectedOutage: () => busy,
          onChanged: (fn) => {
            listeners.add(fn);
            return { dispose: () => listeners.delete(fn) };
          },
        },
      });
      const engine = authority.engine;
      const attached = engine.attach(WINDOW, {
        attachSeq: engine.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      });
      if (!attached.ok) throw new Error("attach refused");
      const send = (evidence: SelectionEvidenceReport) =>
        engine.ingestEvidence(WINDOW, attached.incarnationId, evidence);
      send({
        kind: "final-stop",
        hostId: "l",
        hostInstanceId: "l-stopped",
        at: clock.now(),
      });
      const session = (
        hostId: string,
        id: string,
        transition: "established" | "lost",
      ) =>
        send({
          kind: "session",
          hostId,
          sessionId: id,
          transition,
          transportKind: hostId === "pool" ? "pool-direct" : "remote-relay",
          at: clock.now(),
        });
      session("pool", "p", "established");
      session("a", "a1", "established");
      session("b", "b1", "established");
      session("a", "a1", "lost");
      for (let i = 0; i < 3; i++)
        send({
          kind: "dial",
          hostId: "a",
          attemptId: `a-${i}`,
          outcome: "confirmed-refusal",
          absentParkId: null,
          transportKind: "remote-relay",
          at: clock.now(),
        });
      session("b", "b1", "lost");
      clock.advance(CEILING_MS - RETURN_MS);
      session("a", "a2", "established");
      engine.onSelectionChanged(({ change }) => {
        if (change.returnedToLeftHost && busy) {
          busy = false;
          for (const fn of [...listeners]) fn(false);
        }
      });
      busy = true;
      if (order === "timer-first") clock.advance(RETURN_MS);
      else clock.elapseWithoutFiring(RETURN_MS);
      for (const fn of [...listeners]) fn(true);
      clock.advance(0);
      expect(busy).toBe(false);
      expect(engine.snapshot().effectiveHostId).toBe("a");
      expect(engine.snapshot().servingPeer).toEqual(computer("a"));
      clock.advance(2 * RETURN_MS);
      expect(engine.snapshot().servingPeer).toEqual(computer("a"));
      authority.dispose();
    },
  );
  it.each(["timer-first", "fleet-first"] as const)(
    "keeps the prior serving order through a due return and fleet update in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: true,
      });
      s.answer("a");
      s.answer("c");
      s.drop("a");
      s.refuse("a");
      s.answer("b");
      s.drop("c");
      s.refuse("c");
      s.drop("b");
      s.clock.advance(CEILING_MS - RETURN_MS);
      s.answer("a");
      s.answer("c");
      expect(s.effective()).toBe("b");
      if (order === "timer-first") s.clock.advance(RETURN_MS);
      else s.clock.elapseWithoutFiring(RETURN_MS);
      s.authority.fleet.publish(0, null, [
        fleetHost("a", "remote"),
        fleetHost("b", "remote"),
        fleetHost("c", "remote"),
      ]);
      s.clock.advance(0);
      expect(s.effective()).toBe("a");
      expect(s.servingPeer()).toEqual(computer("a"));
      expect(
        s.engine.snapshot().leases.find((lease) => lease.hostId === "a")
          ?.status,
      ).toBe("ready");
      s.clock.advance(RETURN_MS);
      expect(s.servingPeer()).toEqual(computer("a"));
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "attach-first"] as const)(
    "does not bank target credit while a live local ensure runs in %s order",
    (order) => {
      const s = scene({
        hostIds: ["b"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("b");
      s.authority.fleet.publish(0, "l", [
        fleetHost("b", "remote"),
        fleetHost("l", "local"),
      ]);
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "session",
        hostId: "l",
        sessionId: "l1",
        transition: "established",
        transportKind: "local-ws",
        at: s.clock.now(),
      });
      expect(s.effective()).toBe("b");
      if (order === "timer-first") s.clock.advance(RETURN_MS);
      else s.clock.elapseWithoutFiring(RETURN_MS);
      const result = s.engine.attach("empty", {
        attachSeq: s.engine.allocateAttachSeq("empty"),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      });
      expect(result.ok).toBe(true);
      s.clock.advance(0);
      expect(s.effective()).toBe("b");
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "completion-first"] as const)(
    "rejects an expired ensure with an unchanged window in %s order",
    async (order) => {
      const clock = createFakeAuthorityClock(0);
      const completions: Array<() => void> = [];
      let calls = 0;
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: "l",
          hosts: [fleetHost("l", "local"), fleetHost("b", "remote")],
        },
        initialIdentityKey: "acct",
        seedPreferred: "b",
        clock,
        localHostEnsure: {
          ensureReady: () => {
            calls += 1;
            return new Promise((resolve) =>
              completions.push(() => resolve({ ok: true })),
            );
          },
        },
      });
      const engine = authority.engine;
      const attached = engine.attach(WINDOW, {
        attachSeq: engine.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [
          { hostId: "b", sessionId: "b1", transportKind: "remote-relay" },
        ],
      });
      expect(attached.ok).toBe(true);
      expect(engine.snapshot().effectiveHostId).toBe("b");
      expect(calls).toBe(1);
      if (order === "timer-first")
        clock.advance(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS);
      else clock.elapseWithoutFiring(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS);
      completions.shift()?.();
      await Promise.resolve();
      clock.advance(0);
      expect(engine.snapshot().effectiveHostId).toBe("b");
      expect(
        engine.snapshot().leases.find((lease) => lease.hostId === "l")?.status,
      ).toBe("dead");
      clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
      expect(calls).toBe(2);
      authority.dispose();
    },
  );
  it.each(["timer-first", "attach-first"] as const)(
    "does not speculate a second local ensure in %s order",
    (order) => {
      const clock = createFakeAuthorityClock(0);
      let ensureCalls = 0;
      const remotes = [fleetHost("a", "remote"), fleetHost("b", "remote")];
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: "l1",
          hosts: [...remotes, fleetHost("l1", "local")],
        },
        initialIdentityKey: "acct",
        seedPreferred: "a",
        clock,
        localHostEnsure: {
          ensureReady: () => {
            ensureCalls += 1;
            return new Promise(() => {});
          },
        },
      });
      const engine = authority.engine;
      const attached = engine.attach(WINDOW, {
        attachSeq: engine.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      });
      if (!attached.ok) throw new Error("attach refused");
      const session = (hostId: string, transition: "established" | "lost") =>
        engine.ingestEvidence(WINDOW, attached.incarnationId, {
          kind: "session",
          hostId,
          sessionId: hostId,
          transition,
          transportKind: "remote-relay",
          at: clock.now(),
        });
      session("a", "established");
      session("b", "established");
      authority.fleet.publish(0, "l2", [...remotes, fleetHost("l2", "local")]);
      for (let i = 0; i < 3; i++)
        engine.ingestEvidence(WINDOW, attached.incarnationId, {
          kind: "dial",
          hostId: "l2",
          attemptId: `l2-${i}`,
          outcome: "confirmed-refusal",
          absentParkId: null,
          transportKind: "local-ws",
          at: clock.now(),
        });
      session("a", "lost");
      const before = selectionChanges(authority).length;
      if (order === "timer-first") clock.advance(CEILING_MS);
      else clock.elapseWithoutFiring(CEILING_MS);
      const second = engine.attach("empty", {
        attachSeq: engine.allocateAttachSeq("empty"),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      });
      expect(second.ok).toBe(true);
      clock.advance(0);
      expect(
        selectionChanges(authority)
          .slice(before)
          .filter(
            (change) =>
              change.previousEffectiveHostId !== change.effectiveHostId,
          )
          .map((change) => change.effectiveHostId),
      ).toEqual(["b"]);
      expect(ensureCalls).toBe(1);
      authority.dispose();
    },
  );
  it.each(["timer-first", "completion-first"] as const)(
    "serves the pool when an ensure completes at its ceiling in %s order",
    async (order) => {
      const clock = createFakeAuthorityClock(0);
      const completions: Array<() => void> = [];
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: "l",
          hosts: [fleetHost("l", "local")],
        },
        initialIdentityKey: "acct",
        clock,
        poolConfigured: true,
        localHostEnsure: {
          ensureReady: () =>
            new Promise((resolve) =>
              completions.push(() => resolve({ ok: true })),
            ),
        },
      });
      const engine = authority.engine;
      const attached = engine.attach(WINDOW, {
        attachSeq: engine.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [
          { hostId: "pool", sessionId: "pool-1", transportKind: "pool-direct" },
        ],
      });
      expect(attached.ok).toBe(true);
      const peers: unknown[] = [];
      engine.onSelectionChanged(({ change }) => peers.push(change.servingPeer));
      if (order === "timer-first")
        clock.advance(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS);
      else clock.elapseWithoutFiring(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS);
      completions.shift()?.();
      await Promise.resolve();
      clock.advance(0);
      expect(peers[0]).toEqual({ kind: "pool" });
      expect(engine.snapshot().effectiveHostId).toBeNull();
      expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
      expect(
        engine.snapshot().leases.find((lease) => lease.hostId === "l")?.status,
      ).toBe("dead");
      authority.dispose();
    },
  );
  it.each(["timer-first", "attach-first"] as const)(
    "preserves the serving order across a due window move in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: true,
      });
      for (const host of ["a", "b", "c"]) s.answer(host);
      s.drop("a");
      s.refuse("a");
      s.drop("b");
      s.clock.advance(CEILING_MS - 5_000);
      s.answer("a");
      expect(s.effective()).toBe("b");
      if (order === "timer-first") s.clock.advance(5_000);
      else s.clock.elapseWithoutFiring(5_000);
      const attached = s.engine.attach("empty", {
        attachSeq: s.engine.allocateAttachSeq("empty"),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      });
      expect(attached.ok).toBe(true);
      s.clock.advance(0);
      expect(s.effective()).toBe("c");
      expect(s.servingPeer()).toEqual(computer("a"));
      s.clock.advance(15_000);
      expect(s.effective()).toBe("a");
      expect(s.servingPeer()).toEqual(computer("a"));
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "loss-first"] as const)(
    "preserves main for an ordinary target deadline and session loss in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: "a",
        poolConfigured: false,
      });
      s.refuse("a");
      s.answer("b");
      s.answer("a");
      expect(s.effective()).toBe("b");
      if (order === "timer-first") s.clock.advance(RETURN_MS);
      else s.clock.elapseWithoutFiring(RETURN_MS);
      s.drop("a");
      s.clock.advance(0);
      s.clock.advance(CEILING_MS);
      expect(s.effective()).toBe(order === "timer-first" ? "b" : "a");
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "fleet-first"] as const)(
    "handles a same-host ready return and fleet removal in %s order",
    async (order) => {
      const clock = createFakeAuthorityClock(0);
      let busy = false;
      const listeners = new Set<(busy: boolean) => void>();
      const completions: Array<() => void> = [];
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: "l",
          hosts: [fleetHost("l", "local"), fleetHost("b", "remote")],
        },
        initialIdentityKey: "acct",
        clock,
        localHostEnsure: {
          ensureReady: () =>
            new Promise((resolve) =>
              completions.push(() => resolve({ ok: true })),
            ),
        },
        localHostOutage: {
          inExpectedOutage: () => busy,
          onChanged: (fn) => {
            listeners.add(fn);
            return { dispose: () => listeners.delete(fn) };
          },
        },
      });
      const e = authority.engine;
      const w = e.attach(WINDOW, {
        attachSeq: e.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      });
      if (!w.ok) throw new Error("attach refused");
      const session = (
        hostId: string,
        id: string,
        transition: "established" | "lost",
      ) =>
        e.ingestEvidence(WINDOW, w.incarnationId, {
          kind: "session",
          hostId,
          sessionId: id,
          transition,
          transportKind: hostId === "l" ? "local-ws" : "remote-relay",
          at: clock.now(),
        });
      session("l", "l1", "established");
      session("b", "b1", "established");
      completions.shift()?.();
      await Promise.resolve();
      session("l", "l1", "lost");
      clock.advance(CEILING_MS);
      expect(e.snapshot().effectiveHostId).toBe("b");
      completions.shift()?.();
      await Promise.resolve();
      session("b", "b1", "lost");
      for (let i = 0; i < 3; i++)
        e.ingestEvidence(WINDOW, w.incarnationId, {
          kind: "dial",
          hostId: "b",
          attemptId: `b-${i}`,
          outcome: "confirmed-refusal",
          absentParkId: null,
          transportKind: "remote-relay",
          at: clock.now(),
        });
      expect(e.snapshot().effectiveHostId).toBe("l");
      busy = true;
      for (const fn of listeners) fn(true);
      session("l", "l2", "established");
      const before = selectionChanges(authority).length;
      if (order === "timer-first")
        clock.advance(LOCAL_EXPECTED_OUTAGE_CEILING_MS);
      else clock.elapseWithoutFiring(LOCAL_EXPECTED_OUTAGE_CEILING_MS);
      authority.fleet.publish(0, null, [fleetHost("b", "remote")]);
      clock.advance(0);
      expect(
        selectionChanges(authority)
          .slice(before)
          .some(
            (change) =>
              change.previousEffectiveHostId === "l" &&
              change.effectiveHostId === "l" &&
              change.returnedToLeftHost,
          ),
      ).toBe(order === "timer-first");
      if (order === "timer-first")
        expect(e.snapshot().awaitedHostIds).not.toContain("b");
      else expect(e.snapshot().awaitedHostIds).toContain("b");
      authority.dispose();
    },
  );
  it.each(["timer-first", "evidence-first"] as const)(
    "settles a gone window at the pool deadline in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b", "c", "d"],
        preferred: "d",
        poolConfigured: true,
      });
      s.refuse("d");
      s.answer("a");
      s.drop("a");
      s.refuse("a");
      s.answer("b");
      s.drop("b");
      s.clock.advance(CEILING_MS - 5_000);
      s.answer("c");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "d",
        attemptId: "d-proof",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      expect(s.effective()).toBe("b");
      if (order === "timer-first") s.clock.advance(5_000);
      else s.clock.elapseWithoutFiring(5_000);
      s.answer("b");
      s.clock.advance(0);
      expect(s.effective()).toBe(order === "timer-first" ? "d" : "b");
      if (order === "timer-first")
        expect(s.engine.snapshot().awaitedHostIds).toContain("b");
      else expect(s.engine.snapshot().awaitedHostIds).not.toContain("b");
      s.authority.dispose();
    },
  );
  it.each(["timer-first", "fleet-first"] as const)(
    "keeps the local gone verdict coherent in %s order",
    async (order) => {
      const clock = createFakeAuthorityClock(0);
      const completions: Array<() => void> = [];
      const hosts = [fleetHost("a", "remote"), fleetHost("l", "local")];
      const authority = createTestAuthority({
        initialFleet: { identityGeneration: 0, localHostId: "l", hosts },
        initialIdentityKey: "acct",
        seedPreferred: "a",
        clock,
        localHostEnsure: {
          ensureReady: () =>
            new Promise((resolve) =>
              completions.push(() => resolve({ ok: true })),
            ),
        },
      });
      const e = authority.engine;
      const w = e.attach(WINDOW, {
        attachSeq: e.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      });
      if (!w.ok) throw new Error("attach refused");
      const session = (
        hostId: string,
        id: string,
        transition: "established" | "lost",
      ) =>
        e.ingestEvidence(WINDOW, w.incarnationId, {
          kind: "session",
          hostId,
          sessionId: id,
          transition,
          transportKind: hostId === "l" ? "local-ws" : "remote-relay",
          at: clock.now(),
        });
      session("a", "a1", "established");
      session("l", "l1", "established");
      completions.shift()?.();
      await Promise.resolve();
      session("a", "a1", "lost");
      for (let i = 0; i < 3; i++)
        e.ingestEvidence(WINDOW, w.incarnationId, {
          kind: "dial",
          hostId: "a",
          attemptId: `refuse-${i}`,
          outcome: "confirmed-refusal",
          absentParkId: null,
          transportKind: "remote-relay",
          at: clock.now(),
        });
      session("l", "l1", "lost");
      clock.advance(CEILING_MS - 15_000);
      session("a", "a2", "established");
      const before = selectionChanges(authority).length;
      if (order === "timer-first") clock.advance(15_000);
      else clock.elapseWithoutFiring(15_000);
      authority.fleet.publish(0, null, [fleetHost("l", "remote")]);
      clock.advance(0);
      expect(
        selectionChanges(authority)
          .slice(before)
          .some(
            (change) =>
              change.previousEffectiveHostId === "l" &&
              change.effectiveHostId === "a" &&
              change.returnedToLeftHost,
          ),
      ).toBe(order === "timer-first");
      expect(e.snapshot().effectiveHostId).toBeNull();
      authority.dispose();
    },
  );
  it("takes a ready fallback on the first gone decision instead of a disconnected MRU host", async () => {
    const s = scene({
      hostIds: ["d", "a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("d");
    s.answer("a");
    s.answer("b");
    for (const hostId of ["d", "a", "b"])
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId,
        probedOnSessionId: `${hostId}-1`,
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
    await s.engine.activate(WINDOW, s.incarnationId, "a");
    s.drop("d");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("b");
    expect(s.servingPeer()).toEqual(computer("b"));
    s.authority.dispose();
  });
  it.each(["timer-first", "fleet-first"] as const)(
    "keeps a gone verdict at a pool-credit tie in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: true,
      });
      s.answer("a");
      s.drop("a");
      s.refuse("a");
      s.answer("b");
      s.drop("b");
      s.clock.advance(CEILING_MS - 5_000);
      s.answer("c");
      expect(s.effective()).toBe("b");
      if (order === "timer-first") s.clock.advance(5_000);
      else s.clock.elapseWithoutFiring(5_000);
      s.authority.fleet.publish(0, null, [
        fleetHost("a", "remote"),
        fleetHost("b", "remote"),
      ]);
      s.clock.advance(0);
      expect(s.effective()).toBeNull();
      expect(
        s.engine.snapshot().leases.find((lease) => lease.hostId === "b")
          ?.status,
      ).toBe("dead");
      s.authority.dispose();
    },
  );
  it.each([false, true])(
    "keeps an attach-covered return through serving replay %s",
    async (replay) => {
      const s = scene({
        hostIds: ["a"],
        preferred: null,
        poolConfigured: true,
      });
      s.answer("a");
      s.drop("a");
      s.refuse("a");
      const engine = s.engine;
      const client = new BufferedSelectionAuthorityClient(
        {
          allocateAttachSeq: () => engine.allocateAttachSeq("new"),
          attach: (request) => {
            const result = engine.attach("new", request);
            if (replay) s.clock.advance(5_000);
            return Promise.resolve(result);
          },
          reportEvidence: (inc, report) => {
            engine.ingestEvidence("new", inc, report);
            return Promise.resolve();
          },
          activate: (inc, hostId) => engine.activate("new", inc, hostId),
          onSelectionChanged: (listener) => engine.onSelectionChanged(listener),
          onLeasesChanged: (listener) => engine.onLeasesChanged(listener),
          onReattachRequired: (listener) => engine.onReattachRequired(listener),
        },
        silentAuthorityLog,
      );
      const kernel = new SelectionEvidenceKernel({
        client,
        now: s.clock.now,
        log: silentAuthorityLog,
      });
      kernel.sessionEstablished("a", "replacement", "remote-relay", undefined);
      const result = await kernel.start();
      expect(result.ok).toBe(true);
      expect(kernel.takeReturnNotice()?.change.returnedToLeftHost).toBe(true);
      expect(kernel.takeReturnNotice()).toBeNull();
      kernel.dispose();
      client.dispose();
      s.authority.dispose();
    },
  );
  it.each(["gone-first", "fleet-first"] as const)(
    "keeps a ready fallback after %s",
    (order) => {
      const s = scene({
        hostIds: ["a", "b", "c", "d"],
        preferred: "a",
        poolConfigured: false,
      });
      for (const h of ["a", "b", "c", "d"]) s.answer(h);
      for (const h of ["b", "d"])
        s.engine.ingestEvidence(WINDOW, s.incarnationId, {
          kind: "compat",
          hostId: h,
          probedOnSessionId: `${h}-1`,
          hostVersion: "2",
          verdict: "compatible",
          incompatibility: null,
          at: s.clock.now(),
        });
      s.drop("d");
      s.drop("a");
      s.refuse("a");
      s.answer("a");
      s.clock.advance(6_000);
      s.drop("b");
      const fleet = () =>
        s.authority.fleet.publish(
          0,
          null,
          ["a", "b", "c", "d"].map((h) => fleetHost(h, "remote")),
        );
      if (order === "fleet-first") fleet();
      s.refuse("b");
      if (order === "gone-first") fleet();
      expect(s.effective()).toBe("c");
      expect(s.servingPeer()).toEqual(computer("c"));
      s.authority.dispose();
    },
  );
  it("commits a gone verdict with the incoming fleet", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.elapseWithoutFiring(CEILING_MS);
    s.authority.fleet.publish(0, null, [fleetHost("a", "remote")]);
    expect(s.effective()).toBeNull();
    expect(
      s.engine.snapshot().leases.find((lease) => lease.hostId === "a")?.status,
    ).toBe("dead");
    s.authority.dispose();
  });
  it.each(["evidence", "reattach"] as const)(
    "settles a gone window at the pool-credit tie before %s",
    (observation) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: true,
      });
      s.answer("a");
      s.drop("a");
      s.refuse("a");
      s.answer("b");
      s.drop("b");
      s.clock.advance(85_000);
      s.answer("c");
      expect(s.effective()).toBe("b");
      expect(s.servingPeer()).toEqual({ kind: "pool" });
      s.clock.elapseWithoutFiring(5_000);
      if (observation === "evidence") s.answer("b");
      else
        s.engine.attach(WINDOW, {
          attachSeq: s.engine.allocateAttachSeq(WINDOW),
          callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
          liveSessions: [
            {
              hostId: "pool",
              sessionId: "pool-s",
              transportKind: "pool-direct",
            },
            { hostId: "b", sessionId: "b-2", transportKind: "remote-relay" },
            { hostId: "c", sessionId: "c-1", transportKind: "remote-relay" },
          ],
        });
      s.clock.advance(0);
      expect(s.effective()).toBe("b");
      expect(s.engine.snapshot().awaitedHostIds).not.toContain("b");
      s.authority.dispose();
    },
  );
  it("does not spend pool credit while an earlier unrelated deadline is overdue", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: true,
    });
    s.answer("a");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "restart-intent",
      hostId: "c",
      tombstoneId: "restart-c",
      expiresAt: null,
      at: s.clock.now(),
    });
    s.clock.advance(40_000);
    s.drop("a");
    s.refuse("a");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "dial",
      hostId: "b",
      attemptId: "b-proof",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "dial",
      hostId: "a",
      attemptId: "a-proof",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    s.clock.advance(16_000);
    s.answer("b");
    expect(s.effective()).toBe("b");
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    const before = selectionChanges(s.authority).length;
    s.clock.elapseWithoutFiring(4_000);
    s.answer("a"); // The unrelated restart ceiling is due, but B's pool credit is not.
    expect(
      selectionChanges(s.authority)
        .slice(before)
        .map((change) => [
          change.previousEffectiveHostId,
          change.effectiveHostId,
          change.servingPeer,
          change.returnedToLeftHost === true,
        ]),
    ).toEqual([["b", "a", { kind: "pool" }, true]]);
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.clock.elapseWithoutFiring(1_000);
    s.drop("b"); // B's loss arrives at its former credit boundary.
    s.clock.advance(0);
    expect(
      selectionChanges(s.authority)
        .slice(before)
        .map((change) => [
          change.previousEffectiveHostId,
          change.effectiveHostId,
          change.servingPeer,
          change.returnedToLeftHost === true,
        ]),
    ).toEqual([["b", "a", { kind: "pool" }, true]]);
    s.clock.advance(3_999);
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.clock.advance(1);
    expect(s.servingPeer()).toEqual(computer("a"));
    s.authority.dispose();
  });
  it("prefers a ready automatic fallback over a disconnected compatible host", () => {
    const s = scene({
      hostIds: ["a", "b", "c", "d"],
      preferred: "a",
      poolConfigured: false,
    });
    for (const host of ["a", "b", "c", "d"]) s.answer(host);
    for (const host of ["b", "d"])
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: host,
        probedOnSessionId: `${host}-1`,
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
    s.drop("d");
    s.drop("a");
    s.refuse("a");
    s.answer("a");
    s.clock.advance(1_000);
    expect(s.effective()).toBe("b");
    s.drop("b");
    s.refuse("b");
    expect(s.effective()).toBe("c");
    expect(s.servingPeer()).toEqual(computer("c"));
    s.authority.dispose();
  });
  it.each([null, "a"] as const)(
    "does not start an outgoing local ensure during fleet replacement (preferred %s)",
    async (preferred) => {
      const clock = createFakeAuthorityClock(0);
      const hosts = [fleetHost("a", "remote"), fleetHost("b", "remote")];
      const completions: Array<(ok: boolean) => void> = [];
      const authority = createTestAuthority({
        initialFleet: { identityGeneration: 0, localHostId: null, hosts },
        initialIdentityKey: "acct",
        seedPreferred: preferred,
        clock,
        localHostEnsure: {
          ensureReady: () =>
            new Promise((resolve) =>
              completions.push((ok) =>
                resolve(
                  ok
                    ? { ok: true }
                    : { ok: false, reason: "test", deferred: false },
                ),
              ),
            ),
        },
      });
      const engine = authority.engine;
      const attached = engine.attach(WINDOW, {
        attachSeq: engine.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      });
      if (!attached.ok) throw new Error("attach refused");
      const session = (
        hostId: string,
        sessionId: string,
        transition: "established" | "lost",
      ) =>
        engine.ingestEvidence(WINDOW, attached.incarnationId, {
          kind: "session",
          hostId,
          sessionId,
          transition,
          transportKind: "remote-relay",
          at: clock.now(),
        });
      const refuse = (hostId: string) => {
        for (let i = 0; i < 3; i++)
          engine.ingestEvidence(WINDOW, attached.incarnationId, {
            kind: "dial",
            hostId,
            attemptId: `${hostId}-${i}`,
            outcome: "confirmed-refusal",
            absentParkId: null,
            transportKind: "remote-relay",
            at: clock.now(),
          });
      };
      session("a", "a1", "established");
      session("b", "b1", "established");
      session("a", "a1", "lost");
      refuse("a");
      authority.fleet.publish(0, "l1", [...hosts, fleetHost("l1", "local")]);
      refuse("l1");
      expect(completions).toHaveLength(1);
      completions[0]?.(false);
      await Promise.resolve();
      clock.advance(10_000);
      session("a", "a2", "established");
      clock.elapseWithoutFiring(20_000);
      authority.fleet.publish(0, "l2", [hosts[1]!, fleetHost("l2", "local")]);
      expect(completions).toHaveLength(2);
      completions[1]?.(true);
      await Promise.resolve();
      expect(completions).toHaveLength(2);
      authority.dispose();
    },
  );
  it("preserves pool credit when loss coincides with a due return", () => {
    const s = scene({
      hostIds: ["a", "b", "c", "d"],
      preferred: null,
      poolConfigured: true,
    });
    for (const host of ["a", "b", "c"]) s.answer(host);
    for (const host of ["a", "b", "c"]) {
      s.drop(host);
      s.refuse(host);
    }
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "dial",
      hostId: "a",
      attemptId: "return-a",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    s.clock.advance(15_000);
    s.answer("b");
    const compat = (hostId: string, sessionId: string) =>
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId,
        probedOnSessionId: sessionId,
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
    compat("b", "b-2");
    s.clock.advance(4_000);
    s.answer("a");
    compat("a", "a-2");
    expect(s.effective()).toBe("b");
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.clock.elapseWithoutFiring(1_000);
    s.drop("b");
    s.clock.advance(0);
    expect(s.effective()).toBe("a");
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.clock.advance(5_000);
    expect(s.servingPeer()).toEqual(computer("a"));
    s.authority.dispose();
  });
  it.each(["loss", "reattach", "malformed", "mismatch", "detach"] as const)(
    "does not promote a pool candidate on %s with a pending departure",
    (observation) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: null,
        poolConfigured: true,
      });
      const pool = s.engine.attach("pool-window", {
        attachSeq: s.engine.allocateAttachSeq("pool-window"),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [
          {
            hostId: "pool",
            sessionId: "pool-second",
            transportKind: "pool-direct",
          },
        ],
      });
      expect(pool.ok).toBe(true);
      s.answer("a");
      s.drop("a");
      s.refuse("a");
      expect(s.effective()).toBe("b");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "b",
        attemptId: "b-proof",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId: "a-proof",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      s.clock.advance(15_000);
      s.answer("b");
      s.clock.advance(4_000);
      s.answer("a");
      expect(s.servingPeer()).toEqual({ kind: "pool" });
      const before = selectionChanges(s.authority).length;
      s.clock.elapseWithoutFiring(1_000);
      if (observation === "loss") s.drop("b");
      else if (observation === "detach") s.engine.reporterDetached(WINDOW);
      else {
        const seq = s.engine.allocateAttachSeq(WINDOW);
        if (observation === "malformed")
          s.engine.refuseMalformedAttach(WINDOW, seq);
        else
          s.engine.attach(WINDOW, {
            attachSeq: seq,
            callerContractVersion:
              observation === "mismatch"
                ? -1
                : SELECTION_AUTHORITY_CONTRACT_VERSION,
            liveSessions:
              observation === "reattach"
                ? [
                    {
                      hostId: "a",
                      sessionId: "a-2",
                      transportKind: "remote-relay",
                    },
                  ]
                : [],
          });
      }
      s.clock.advance(0);
      const aSurvives = observation === "loss" || observation === "reattach";
      expect(s.effective()).toBe(aSurvives ? "a" : "b");
      expect(s.servingPeer()).toEqual({ kind: "pool" });
      expect(
        selectionChanges(s.authority)
          .slice(before)
          .map((change) => [
            change.previousEffectiveHostId,
            change.effectiveHostId,
            change.servingPeer,
            change.returnedToLeftHost === true,
          ]),
      ).toEqual(aSurvives ? [["b", "a", { kind: "pool" }, true]] : []);
      s.authority.dispose();
    },
  );
  it("recomputes an offline verdict with the incoming fleet", () => {
    const clock = createFakeAuthorityClock(0);
    const hosts = [fleetHost("a", "remote"), fleetHost("b", "local")];
    const authority = createTestAuthority({
      initialFleet: { identityGeneration: 0, localHostId: "b", hosts },
      initialIdentityKey: "acct",
      seedPreferred: "a",
      clock,
      localHostEnsure: { ensureReady: () => new Promise(() => {}) },
    });
    const engine = authority.engine;
    const attached = engine.attach(WINDOW, {
      attachSeq: engine.allocateAttachSeq(WINDOW),
      callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      liveSessions: [],
    });
    if (!attached.ok) throw new Error("attach refused");
    const session = (hostId: string, transition: "established" | "lost") =>
      engine.ingestEvidence(WINDOW, attached.incarnationId, {
        kind: "session",
        hostId,
        sessionId: `${hostId}-1`,
        transition,
        transportKind: hostId === "b" ? "local-ws" : "remote-relay",
        at: clock.now(),
      });
    session("a", "established");
    session("b", "established");
    session("a", "lost");
    for (let i = 0; i < 3; i++)
      engine.ingestEvidence(WINDOW, attached.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId: `a-${i}`,
        outcome: "confirmed-refusal",
        absentParkId: null,
        transportKind: "remote-relay",
        at: clock.now(),
      });
    expect(engine.snapshot().effectiveHostId).toBe("b");
    authority.fleet.publish(0, null, [
      fleetHost("a", "remote"),
      fleetHost("b", "remote"),
    ]);
    session("b", "lost");
    clock.elapseWithoutFiring(CEILING_MS);
    authority.fleet.publish(0, "b", hosts);
    expect(engine.snapshot().effectiveHostId).toBe("b");
    expect(
      engine.snapshot().leases.find((lease) => lease.hostId === "b")?.status,
    ).toBe("connecting");
    authority.dispose();
  });
  it("does not promote a pool candidate lost at its credit deadline", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: true,
    });
    s.answer("a");
    s.authority.fleet.publish(0, null, [fleetHost("b", "remote")]);
    s.answer("b");
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.clock.elapseWithoutFiring(5_000);
    s.drop("b");
    s.clock.advance(0);
    expect(s.effective()).toBe("b");
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.authority.dispose();
  });
  it("keeps an earlier return pending during an unready Activate retry", async () => {
    const s = scene({
      hostIds: ["c", "a", "b"],
      preferred: "c",
      poolConfigured: false,
    });
    s.answer("c");
    s.answer("a");
    s.answer("b");
    s.drop("c");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("a");
    s.drop("a");
    s.refuse("a");
    expect(s.effective()).toBe("b");
    s.answer("a");
    s.clock.advance(5_000);
    await s.engine.activate(WINDOW, s.incarnationId, "c");
    expect(s.effective()).toBe("c");
    expect(s.engine.snapshot().awaitedHostIds).toContain("a");
    s.refuse("c");
    expect(s.effective()).toBe("b");
    s.clock.advance(15_000);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });
  it("retains a new-account return after an older buffered identity trigger", async () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: "a",
      poolConfigured: false,
    });
    const makeClient = () =>
      new BufferedSelectionAuthorityClient(
        {
          allocateAttachSeq: () => s.engine.allocateAttachSeq("cold"),
          attach: (request) =>
            Promise.resolve(s.engine.attach("cold", request)),
          reportEvidence: (inc, report) => {
            s.engine.ingestEvidence("cold", inc, report);
            return Promise.resolve();
          },
          activate: (inc, hostId) => s.engine.activate("cold", inc, hostId),
          onSelectionChanged: (listener) =>
            s.engine.onSelectionChanged(listener),
          onLeasesChanged: (listener) => s.engine.onLeasesChanged(listener),
          onReattachRequired: (listener) =>
            s.engine.onReattachRequired(listener),
        },
        silentAuthorityLog,
      );
    const client = new RotatingSelectionAuthorityClient(
      makeClient,
      silentAuthorityLog,
    );
    const kernel = new SelectionEvidenceKernel({
      client,
      now: s.clock.now,
      log: silentAuthorityLog,
    });
    s.authority.identity.set("new-account");
    s.authority.fleet.publish(1, null, [
      fleetHost("a", "remote"),
      fleetHost("b", "remote"),
    ]);
    const live = s.engine.attach("live", {
      attachSeq: s.engine.allocateAttachSeq("live"),
      callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      liveSessions: [],
    });
    if (!live.ok) throw new Error("attach refused");
    const report = (evidence: SelectionEvidenceReport) =>
      s.engine.ingestEvidence("live", live.incarnationId, evidence);
    const session = (
      hostId: string,
      sessionId: string,
      transition: "established" | "lost",
    ) =>
      report({
        kind: "session",
        hostId,
        sessionId,
        transition,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
    session("a", "a1", "established");
    session("b", "b1", "established");
    session("a", "a1", "lost");
    for (let i = 0; i < 3; i++)
      report({
        kind: "dial",
        hostId: "a",
        attemptId: `refuse-${i}`,
        outcome: "confirmed-refusal",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
    session("a", "a2", "established");
    s.clock.advance(RETURN_MS);
    expect((await kernel.start()).ok).toBe(true);
    expect(kernel.takeReturnNotice()?.change.returnedToLeftHost).toBe(true);
    expect(kernel.takeReturnNotice()).toBeNull();
    kernel.dispose();
    client.dispose();
    s.authority.dispose();
  });
  it("does not spend pool credit on the outgoing fleet's ready loser", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: true,
    });
    s.answer("a");
    s.drop("a");
    s.refuse("a");
    s.answer("b");
    s.answer("c");
    expect(s.effective()).toBe("b");
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.clock.elapseWithoutFiring(FAILOVER_CANDIDATE_STABILITY_MS);
    const before = selectionChanges(s.authority).length;
    s.authority.fleet.publish(0, null, [
      fleetHost("a", "remote"),
      fleetHost("c", "remote"),
    ]);
    expect(s.effective()).toBe("c");
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.clock.advance(1);
    expect(s.servingPeer()).toEqual(computer("c"));
    expect(
      selectionChanges(s.authority)
        .slice(before)
        .map((change) => [
          change.previousEffectiveHostId,
          change.effectiveHostId,
          change.servingPeer,
          change.returnedToLeftHost === true,
        ]),
    ).toEqual([
      ["b", "c", { kind: "pool" }, false],
      ["c", "c", computer("c"), false],
    ]);
    s.authority.dispose();
  });
  it("returns immediately when an ensure alone holds the local incumbent", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "l",
        hosts: [fleetHost("a", "remote"), fleetHost("l", "local")],
      },
      initialIdentityKey: "acct",
      seedPreferred: "a",
      clock,
      localHostEnsure: { ensureReady: () => new Promise(() => {}) },
    });
    const engine = authority.engine;
    const attached = engine.attach(WINDOW, {
      attachSeq: engine.allocateAttachSeq(WINDOW),
      callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      liveSessions: [],
    });
    if (!attached.ok) throw new Error("attach refused");
    const session = (
      hostId: string,
      sessionId: string,
      transition: "established" | "lost",
    ) =>
      engine.ingestEvidence(WINDOW, attached.incarnationId, {
        kind: "session",
        hostId,
        sessionId,
        transition,
        transportKind: hostId === "l" ? "local-ws" : "remote-relay",
        at: clock.now(),
      });
    session("a", "a1", "established");
    session("l", "l1", "established");
    session("a", "a1", "lost");
    for (let i = 0; i < 3; i++)
      engine.ingestEvidence(WINDOW, attached.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId: `refuse-${i}`,
        outcome: "confirmed-refusal",
        absentParkId: null,
        transportKind: "remote-relay",
        at: clock.now(),
      });
    expect(engine.snapshot().effectiveHostId).toBe("l");
    session("l", "l1", "lost");
    session("a", "a2", "established");
    expect(engine.snapshot().effectiveHostId).toBe("a");
    authority.dispose();
  });
  it("takes a ready fallback when a speculative incumbent and target are connecting", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: "b",
      poolConfigured: false,
    });
    s.refuse("b");
    s.refuse("c");
    s.answer("a");
    s.drop("a");
    s.refuse("a");
    const dial = (hostId: string) =>
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId,
        attemptId: `proof-${hostId}`,
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
    dial("a");
    expect(s.effective()).toBe("a");
    s.clock.advance(1_000);
    dial("b");
    s.answer("c");
    expect(s.effective()).toBe("c");
    s.authority.dispose();
  });
  it.each(["completion-first", "timer-first"] as const)(
    "decides a due return with the accepted ensure completion in %s order",
    async (order) => {
      const clock = createFakeAuthorityClock(0);
      const hosts = [fleetHost("a", "remote"), fleetHost("b", "remote")];
      const completions: Array<() => void> = [];
      const authority = createTestAuthority({
        initialFleet: { identityGeneration: 0, localHostId: null, hosts },
        initialIdentityKey: "acct",
        clock,
        localHostEnsure: {
          ensureReady: () =>
            new Promise((resolve) =>
              completions.push(() => resolve({ ok: true })),
            ),
        },
      });
      const engine = authority.engine;
      const attached = engine.attach(WINDOW, {
        attachSeq: engine.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      });
      if (!attached.ok) throw new Error("attach refused");
      const session = (
        hostId: string,
        sessionId: string,
        transition: "established" | "lost",
      ) =>
        engine.ingestEvidence(WINDOW, attached.incarnationId, {
          kind: "session",
          hostId,
          sessionId,
          transition,
          transportKind: hostId === "l" ? "local-ws" : "remote-relay",
          at: clock.now(),
        });
      session("a", "a1", "established");
      session("b", "b1", "established");
      session("a", "a1", "lost");
      for (let i = 0; i < 3; i++)
        engine.ingestEvidence(WINDOW, attached.incarnationId, {
          kind: "dial",
          hostId: "a",
          attemptId: `refuse-${i}`,
          outcome: "confirmed-refusal",
          absentParkId: null,
          transportKind: "remote-relay",
          at: clock.now(),
        });
      authority.fleet.publish(0, "l", [...hosts, fleetHost("l", "local")]);
      session("l", "l1", "established");
      expect(completions).toHaveLength(1);
      completions.shift()?.();
      await Promise.resolve();
      clock.advance(20_000);
      expect(engine.snapshot().effectiveHostId).toBe("l");
      session("l", "l1", "lost");
      clock.advance(90_000);
      expect(engine.snapshot().effectiveHostId).toBe("b");
      expect(completions).toHaveLength(1);
      session("a", "a2", "established");
      const before = selectionChanges(authority).length;
      if (order === "timer-first") clock.advance(20_000);
      else clock.elapseWithoutFiring(20_000);
      completions.shift()?.();
      await Promise.resolve();
      clock.advance(0);
      expect(engine.snapshot().effectiveHostId).toBe(
        order === "timer-first" ? "a" : "b",
      );
      expect(
        selectionChanges(authority)
          .slice(before)
          .some(
            (change) =>
              change.previousEffectiveHostId === "b" &&
              change.effectiveHostId === "a" &&
              change.returnedToLeftHost,
          ),
      ).toBe(order === "timer-first");
      authority.dispose();
    },
  );
  it.each(["fleet-first", "timer-first"] as const)(
    "decides a due return at local ensure expiry and fleet removal in %s order",
    (order) => {
      const clock = createFakeAuthorityClock(0);
      const hosts = [fleetHost("a", "remote"), fleetHost("b", "remote")];
      const authority = createTestAuthority({
        initialFleet: { identityGeneration: 0, localHostId: null, hosts },
        initialIdentityKey: "acct",
        clock,
        localHostEnsure: { ensureReady: () => new Promise(() => {}) },
      });
      const engine = authority.engine;
      const attached = engine.attach(WINDOW, {
        attachSeq: engine.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      });
      if (!attached.ok) throw new Error("attach refused");
      const session = (
        hostId: string,
        sessionId: string,
        transition: "established" | "lost",
      ) =>
        engine.ingestEvidence(WINDOW, attached.incarnationId, {
          kind: "session",
          hostId,
          sessionId,
          transition,
          transportKind: "remote-relay",
          at: clock.now(),
        });
      const gone = (hostId: string, sessionId: string) => {
        session(hostId, sessionId, "lost");
        for (let i = 0; i < 3; i++)
          engine.ingestEvidence(WINDOW, attached.incarnationId, {
            kind: "dial",
            hostId,
            attemptId: `${hostId}-${i}`,
            outcome: "confirmed-refusal",
            absentParkId: null,
            transportKind: "remote-relay",
            at: clock.now(),
          });
      };
      session("a", "a1", "established");
      session("b", "b1", "established");
      gone("a", "a1");
      const local = fleetHost("l", "local");
      authority.fleet.publish(0, "l", [...hosts, local]);
      gone("b", "b1");
      session("a", "a2", "established");
      clock.advance(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS - 1);
      expect(engine.snapshot().effectiveHostId).toBe("l");
      const before = selectionChanges(authority).length;
      if (order === "timer-first") clock.advance(1);
      else clock.elapseWithoutFiring(1);
      authority.fleet.publish(0, "l", [hosts[1]!, local]);
      const changes = selectionChanges(authority).slice(before);
      expect(
        changes.some(
          (change) =>
            change.previousEffectiveHostId === "l" &&
            change.effectiveHostId === "a" &&
            change.returnedToLeftHost,
        ),
      ).toBe(order === "timer-first");
      expect(engine.snapshot().effectiveHostId).toBeNull();
      authority.dispose();
    },
  );
  it("does not admit a speculative incumbent against a ready alternative", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: "b",
      poolConfigured: false,
    });
    s.refuse("b");
    s.refuse("c");
    s.answer("a");
    s.drop("a");
    s.refuse("a");
    const dial = (hostId: string) =>
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId,
        attemptId: `return-${hostId}`,
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
    dial("a");
    expect(s.effective()).toBe("a");
    s.clock.advance(1000);
    dial("b");
    s.answer("c");
    const before = selectionChanges(s.authority).length;
    s.answer("a");
    expect(s.effective()).toBe("c");
    expect(
      selectionChanges(s.authority)
        .slice(before)
        .some((change) => change.returnedToLeftHost),
    ).toBe(false);
    expect(s.engine.snapshot().awaitedHostIds).toContain("a");
    s.authority.dispose();
  });
  it.each(["attach", "malformed"] as const)(
    "does not settle a deadline for a stale %s",
    async (kind) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: "a",
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.answer("c");
      s.drop("a");
      s.refuse("a");
      s.answer("a");
      expect(s.effective()).toBe("b");
      s.clock.elapseWithoutFiring(RETURN_MS);
      const stale = s.engine.allocateAttachSeq(WINDOW);
      s.engine.allocateAttachSeq(WINDOW);
      const before = selectionChanges(s.authority).length;
      if (kind === "attach")
        expect(
          s.engine.attach(WINDOW, {
            attachSeq: stale,
            callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
            liveSessions: [],
          }).ok,
        ).toBe(false);
      else expect(s.engine.refuseMalformedAttach(WINDOW, stale)).toBe(false);
      await s.engine.activate(WINDOW, s.incarnationId, "c");
      expect(s.effective()).toBe("c");
      expect(
        selectionChanges(s.authority)
          .slice(before)
          .some((change) => change.returnedToLeftHost === true),
      ).toBe(false);
      s.authority.dispose();
    },
  );
  it("settles the window return without spending the pool's separate credit", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: true,
    });
    s.answer("a");
    s.drop("a");
    s.refuse("a");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "dial",
      hostId: "a",
      attemptId: "return-a",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    s.clock.advance(15_000);
    s.answer("b");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "compat",
      hostId: "b",
      probedOnSessionId: "b-1",
      hostVersion: "2",
      verdict: "compatible",
      incompatibility: null,
      at: s.clock.now(),
    });
    s.clock.advance(4_000);
    s.answer("a");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "compat",
      hostId: "a",
      probedOnSessionId: "a-2",
      hostVersion: "2",
      verdict: "compatible",
      incompatibility: null,
      at: s.clock.now(),
    });
    expect(s.effective()).toBe("b");
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.clock.elapseWithoutFiring(1_000);
    const before = selectionChanges(s.authority).length;
    s.authority.fleet.publish(0, null, [fleetHost("a", "remote")]);
    expect(s.effective()).toBe("a");
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    expect(
      selectionChanges(s.authority)
        .slice(before)
        .some((change) => change.returnedToLeftHost === true),
    ).toBe(true);
    s.clock.advance(5_000);
    expect(s.servingPeer()).toEqual(computer("a"));
    s.authority.dispose();
  });
  it("does not advance pool credit for a sessionless departure at a fleet update", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: "b",
      poolConfigured: true,
    });
    s.refuse("b");
    s.refuse("c");
    s.answer("a");
    s.drop("a");
    s.refuse("a");
    for (const hostId of ["b", "a"])
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId,
        attemptId: `success-${hostId}`,
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
    s.clock.advance(15_000);
    s.answer("b");
    s.answer("c");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "compat",
      hostId: "c",
      probedOnSessionId: "c-1",
      hostVersion: "2",
      verdict: "compatible",
      incompatibility: null,
      at: s.clock.now(),
    });
    expect(s.effective()).toBe("b");
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.clock.elapseWithoutFiring(5_000);
    s.authority.fleet.publish(0, null, [
      fleetHost("a", "remote"),
      fleetHost("c", "remote"),
    ]);
    expect(s.effective()).toBe("c");
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.clock.advance(5_000);
    expect(s.servingPeer()).toEqual(computer("c"));
    s.authority.dispose();
  });
  it("does not return to a host removed as the incumbent restart expires", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: "a",
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.refuse("a");
    s.answer("a");
    s.clock.advance(5_000);
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "restart-intent",
      hostId: "b",
      tombstoneId: "restart-b",
      expiresAt: null,
      at: s.clock.now(),
    });
    s.drop("b");
    s.clock.elapseWithoutFiring(RESTART_INTENT_EPISODE_MS);
    const before = selectionChanges(s.authority).length;
    s.authority.fleet.publish(0, null, [fleetHost("b", "remote")]);
    const changes = selectionChanges(s.authority).slice(before);
    expect(
      changes.some(
        (change) =>
          change.previousEffectiveHostId === "b" &&
          change.effectiveHostId === "a" &&
          change.cause === "recovery",
      ),
    ).toBe(false);
    expect(s.effective()).toBe("b");
    s.authority.dispose();
  });
  it("does not treat a serving-only session loss as a window return", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: "a",
      poolConfigured: true,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.refuse("a");
    expect(s.effective()).toBe("b");
    s.answer("a");
    s.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(s.servingPeer()).toEqual(computer("a"));
    expect(s.effective()).toBe("b");
    const before = selectionChanges(s.authority).length;
    s.drop("a");
    const lossEvents = selectionChanges(s.authority).slice(before);
    expect(
      lossEvents.map((change) => [
        change.previousEffectiveHostId,
        change.effectiveHostId,
        change.returnedToLeftHost === true,
      ]),
    ).toEqual([["b", "b", false]]);
    s.drop("b");
    s.refuse("b");
    expect(s.effective()).toBe("a");
    s.answer("c");
    expect(s.effective()).toBe("c");
    s.authority.dispose();
  });
  it("preserves the pool credit when the fleet removes its candidate at the deadline", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: true,
    });
    s.answer("a");
    s.drop("a");
    s.refuse("a");
    expect(s.effective()).toBe("b");
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.answer("b");
    s.answer("c");
    s.clock.elapseWithoutFiring(FAILOVER_CANDIDATE_STABILITY_MS);
    s.authority.fleet.publish(0, null, [
      fleetHost("a", "remote"),
      fleetHost("c", "remote"),
    ]);
    expect(s.effective()).toBe("c");
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(s.servingPeer()).toEqual(computer("c"));
    s.authority.dispose();
  });
  it("keeps a restarting incumbent when an unready target is activated", async () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: "a",
      poolConfigured: true,
    });
    s.answer("a");
    s.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "restart-intent",
      hostId: "a",
      tombstoneId: "restart-a",
      expiresAt: null,
      at: s.clock.now(),
    });
    s.drop("a");
    await s.engine.activate(WINDOW, s.incarnationId, "b");
    expect(s.effective()).toBe("a");
    expect(s.servingPeer()).toEqual(computer("a"));
    s.authority.dispose();
  });
  it("serves a ready fallback rather than the pool while a departure earns credit", () => {
    const s = scene({
      hostIds: ["a", "b", "c", "d"],
      preferred: null,
      poolConfigured: true,
    });
    const dial = (attemptId: string) =>
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId,
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
    dial("initial");
    s.refuse("a");
    expect(s.effective()).toBe("b");
    s.answer("d");
    dial("return");
    s.answer("a");
    expect(s.servingPeer()).toEqual(computer("d"));
    s.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(s.effective()).toBe("d");
    expect(s.servingPeer()).toEqual(computer("d"));
    s.authority.dispose();
  });
  it("delivers a due return staged during same-account reattach", async () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: "a",
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.refuse("a");
    s.answer("a");
    expect(s.effective()).toBe("b");
    s.clock.elapseWithoutFiring(RETURN_MS);
    const client = new BufferedSelectionAuthorityClient(
      {
        allocateAttachSeq: () => s.engine.allocateAttachSeq(WINDOW),
        attach: (request) => Promise.resolve(s.engine.attach(WINDOW, request)),
        reportEvidence: (inc, report) => {
          s.engine.ingestEvidence(WINDOW, inc, report);
          return Promise.resolve();
        },
        activate: (inc, hostId) => s.engine.activate(WINDOW, inc, hostId),
        onSelectionChanged: (listener) => s.engine.onSelectionChanged(listener),
        onLeasesChanged: (listener) => s.engine.onLeasesChanged(listener),
        onReattachRequired: (listener) => s.engine.onReattachRequired(listener),
      },
      silentAuthorityLog,
    );
    const returns: SelectionChange[] = [];
    client.onSelectionChanged(({ change }) => {
      if (change.returnedToLeftHost) returns.push(change);
    });
    const result = await client.attach(SELECTION_AUTHORITY_CONTRACT_VERSION, [
      { hostId: "a", sessionId: "a-2", transportKind: "remote-relay" },
      { hostId: "b", sessionId: "b-1", transportKind: "remote-relay" },
      { hostId: "c", sessionId: "c-1", transportKind: "remote-relay" },
    ]);
    expect(result.ok).toBe(true);
    expect(returns).toHaveLength(0);
    if (!result.ok) throw new Error("attach refused");
    expect(result.returnNotice?.change.returnedToLeftHost).toBe(true);
    client.dispose();
    s.authority.dispose();
  });
  it("does not admit a speculative departure through a restart", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.drop("b");
    s.refuse("b");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "dial",
      hostId: "a",
      attemptId: "return-a",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "restart-intent",
      hostId: "a",
      tombstoneId: "restart-a",
      expiresAt: null,
      at: s.clock.now(),
    });
    s.answer("c");
    s.clock.elapseWithoutFiring(RESTART_INTENT_EPISODE_MS);
    s.answer("a");
    expect(s.effective()).toBe("c");
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });
  it("keeps a ready fallback stable among unproved discovery candidates", () => {
    const s = scene({
      hostIds: ["a", "b", "c", "d"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.answer("d");
    s.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(s.effective()).toBe("d");
    for (let i = 0; i < 3; i += 1) {
      s.authority.fleet.publish(
        0,
        null,
        ["a", "b", "c", "d"].map((id) => fleetHost(id, "remote")),
      );
      expect(s.effective()).toBe("d");
    }
    s.authority.dispose();
  });
  it("returns to the younger departure when the older one's answer has dropped", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.answer("c");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.drop("b");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("c");
    s.answer("a");
    s.drop("a");
    s.answer("b");
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("b");
    expect(s.engine.snapshot().awaitedHostIds).toContain("a");
    s.authority.dispose();
  });
  it("admits the younger departure while the older one is still earning proof", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.answer("c");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.drop("b");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("c");
    s.answer("b");
    s.clock.advance(10_000);
    s.answer("a");
    s.clock.advance(10_000);
    expect(s.effective()).toBe("b");
    s.clock.advance(10_000);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it("admits the older ready departure without waiting for a younger one", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.answer("c");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.drop("b");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("c");
    expect(s.engine.snapshot().awaitedHostIds).toEqual(["a", "b"]);
    s.answer("a");
    s.clock.advance(10_000);
    s.answer("b");
    s.clock.advance(RETURN_MS - 10_000);
    expect(s.effective()).toBe("a");
    expect(s.engine.snapshot().awaitedHostIds).toEqual([]);
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it.each(["mature", "immature"] as const)(
    "chooses the %s return or ready fallback when the higher-ranked competitor goes",
    (proof) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.answer("c");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: "b",
        probedOnSessionId: "b-1",
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
      s.drop("a");
      s.clock.advance(CEILING_MS);
      s.answer("a");
      s.clock.advance(proof === "mature" ? RETURN_MS : RETURN_MS - 1);
      expect(s.effective()).toBe("b");
      const before = selectionChanges(s.authority).length;
      s.drop("b");
      s.refuse("b");
      expect(s.effective()).toBe(proof === "mature" ? "a" : "c");
      expect(s.engine.snapshot().awaitedHostIds).toEqual(
        proof === "mature" ? [] : ["a", "b"],
      );
      expect(
        selectionChanges(s.authority)
          .slice(before)
          .map((change) => [
            change.previousEffectiveHostId,
            change.effectiveHostId,
            change.cause,
            change.returnedToLeftHost === true,
          ]),
      ).toEqual(
        proof === "mature"
          ? [["b", "a", "recovery", true]]
          : [["b", "c", "failover", false]],
      );
      s.authority.dispose();
    },
  );

  it("retires the last session before considering a due return on detach", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: "a",
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.refuse("a");
    s.answer("a");
    s.clock.elapseWithoutFiring(RETURN_MS);
    const before = selectionChanges(s.authority).length;
    let replacement = false;
    s.engine.onSelectionChanged(({ change }) => {
      if (
        change.previousEffectiveHostId !== "b" ||
        change.effectiveHostId !== "a"
      )
        return;
      const attached = s.engine.attach(WINDOW, {
        attachSeq: s.engine.allocateAttachSeq(WINDOW),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [
          { hostId: "a", sessionId: "new-a", transportKind: "remote-relay" },
          { hostId: "b", sessionId: "new-b", transportKind: "remote-relay" },
        ],
      });
      replacement = attached.ok;
    });
    s.engine.reporterDetached(WINDOW);
    expect(replacement).toBe(false);
    expect(
      selectionChanges(s.authority)
        .slice(before)
        .filter((change) => change.returnedToLeftHost),
    ).toEqual([]);
    expect(s.engine.snapshot().leases.map((lease) => lease.status)).toEqual([
      "connecting",
      "connecting",
    ]);
    s.authority.dispose();
  });

  it("retires the handover inventory before considering a due return", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: "a",
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.clock.advance(1);
    s.drop("a");
    s.refuse("a");
    s.engine.allocateAttachSeq(WINDOW);
    s.clock.advance(10_000);
    s.answer("a");
    s.clock.elapseWithoutFiring(RETURN_MS);
    let newSeq: number | null = null;
    let during: string[] = [];
    s.engine.onSelectionChanged(({ change }) => {
      if (
        change.previousEffectiveHostId !== "b" ||
        change.effectiveHostId !== "a"
      )
        return;
      during = s.engine.snapshot().leases.map((lease) => lease.status);
      newSeq = s.engine.allocateAttachSeq(WINDOW);
    });
    s.clock.advance(0);
    expect(during).toEqual([]);
    expect(newSeq).toBeNull();
    newSeq = s.engine.allocateAttachSeq(WINDOW);
    const attached = s.engine.attach(WINDOW, {
      attachSeq: newSeq,
      callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      liveSessions: [
        {
          hostId: "a",
          sessionId: "replacement",
          transportKind: "remote-relay",
        },
      ],
    });
    expect(attached.ok).toBe(true);
    expect(
      s.engine.snapshot().leases.find((lease) => lease.hostId === "a")?.status,
    ).toBe("ready");
    s.authority.dispose();
  });

  it.each(["compat-first", "deadline-first"] as const)(
    "admits a fixed-point return after compatibility and deadline in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: "b",
        probedOnSessionId: "b-1",
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
      s.drop("a");
      s.clock.advance(CEILING_MS);
      s.answer("a");
      s.clock.advance(RETURN_MS - 1);
      const compatible = () =>
        s.engine.ingestEvidence(WINDOW, s.incarnationId, {
          kind: "compat",
          hostId: "a",
          probedOnSessionId: "a-2",
          hostVersion: "2",
          verdict: "compatible",
          incompatibility: null,
          at: s.clock.now(),
        });
      expect(s.effective()).toBe("b");
      if (order === "compat-first") {
        compatible();
        expect(s.effective()).toBe("b");
        s.clock.advance(1);
      } else {
        s.clock.advance(1);
        expect(s.effective()).toBe("b");
        compatible();
      }
      expect(s.effective()).toBe("a");
      expect(
        selectionChanges(s.authority).filter(
          (c) =>
            c.previousEffectiveHostId === "b" &&
            c.effectiveHostId === "a" &&
            c.cause === "recovery",
        ),
      ).toHaveLength(1);
      s.authority.dispose();
    },
  );

  it.each([
    ["fulfilled", "dial-first"],
    ["fulfilled", "fleet-first"],
    ["speculative", "dial-first"],
    ["speculative", "fleet-first"],
  ] as const)(
    "keeps %s departure lifetime through %s order",
    (history, order) => {
      const s = scene({
        hostIds: ["a", "b", "l"],
        preferred: null,
        poolConfigured: false,
      });
      const teamLocal = { ...fleetHost("l", "remote"), teamOwned: true };
      s.authority.fleet.publish(0, null, [
        fleetHost("a", "remote"),
        fleetHost("b", "remote"),
        teamLocal,
      ]);
      s.answer("a");
      s.answer("b");
      s.answer("l");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      expect(s.effective()).toBe("b");
      s.answer("a");
      if (history === "fulfilled") {
        s.clock.advance(RETURN_MS);
        expect(s.effective()).toBe("a");
        s.drop("a");
      } else {
        s.clock.advance(RETURN_MS - 1);
        s.drop("a");
        s.clock.advance(1);
        expect(s.effective()).toBe("b");
      }
      s.authority.fleet.publish(0, null, [fleetHost("a", "remote"), teamLocal]);
      expect(s.effective()).toBe("a");
      const dial = () =>
        s.engine.ingestEvidence(WINDOW, s.incarnationId, {
          kind: "dial",
          hostId: "a",
          attemptId: "same-dial",
          outcome: "success",
          absentParkId: null,
          transportKind: "remote-relay",
          at: s.clock.now(),
        });
      const promote = () =>
        s.authority.fleet.publish(0, "l", [
          fleetHost("a", "remote"),
          fleetHost("l", "local"),
        ]);
      if (order === "dial-first") {
        dial();
        expect(s.effective()).toBe("a");
        promote();
      } else {
        promote();
        expect(s.effective()).toBe("l");
        dial();
      }
      expect(s.effective()).toBe("l");
      if (history === "fulfilled")
        expect(s.engine.snapshot().awaitedHostIds).not.toContain("a");
      else expect(s.engine.snapshot().awaitedHostIds).toContain("a");
      s.authority.dispose();
    },
  );

  it("does not admit a speculative host when a fallback becomes ready before its proof matures", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.refuse("a");
    s.drop("b");
    s.refuse("b");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "dial",
      hostId: "a",
      attemptId: "proof",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    expect(s.effective()).toBe("a");
    s.answer("c");
    expect(s.effective()).toBe("c");
    s.clock.advance(10_000);
    s.answer("a");
    expect(s.effective()).toBe("c");
    s.clock.advance(RETURN_MS - 10_000);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it.each(["buffered", "rotating"] as const)(
    "rejects outgoing attach inventory and delivers identity reattach during a due return (%s)",
    async (mode) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: "a",
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.clock.advance(1);
      s.drop("a");
      s.refuse("a");
      s.answer("a");
      expect(s.effective()).toBe("b");
      s.clock.elapseWithoutFiring(RETURN_MS);
      s.engine.onSelectionChanged(({ change }) => {
        if (
          change.previousEffectiveHostId === "b" &&
          change.effectiveHostId === "a"
        ) {
          s.authority.fleet.publish(1, null, [
            fleetHost("a", "remote"),
            fleetHost("b", "remote"),
          ]);
          s.authority.identity.set("new-account");
        }
      });
      const server: number[] = [],
        delivered: number[] = [];
      s.engine.onReattachRequired((event) => server.push(event.revision));
      const makeClient = () =>
        new BufferedSelectionAuthorityClient(
          {
            allocateAttachSeq: () => s.engine.allocateAttachSeq(WINDOW),
            attach: (request) =>
              Promise.resolve(s.engine.attach(WINDOW, request)),
            reportEvidence: (inc, report) => {
              s.engine.ingestEvidence(WINDOW, inc, report);
              return Promise.resolve();
            },
            activate: (inc, hostId) => s.engine.activate(WINDOW, inc, hostId),
            onSelectionChanged: (listener) =>
              s.engine.onSelectionChanged(listener),
            onLeasesChanged: (listener) => s.engine.onLeasesChanged(listener),
            onReattachRequired: (listener) =>
              s.engine.onReattachRequired(listener),
          },
          silentAuthorityLog,
        );
      const client =
        mode === "buffered"
          ? makeClient()
          : new RotatingSelectionAuthorityClient(
              makeClient,
              silentAuthorityLog,
            );
      client.onReattachRequired((event) => delivered.push(event.revision));
      const result = await client.attach(SELECTION_AUTHORITY_CONTRACT_VERSION, [
        { hostId: "a", sessionId: "a-2", transportKind: "remote-relay" },
        { hostId: "b", sessionId: "b-1", transportKind: "remote-relay" },
      ]);
      expect(result.ok).toBe(mode === "buffered");
      if (result.ok) expect(result.returnNotice).toBeUndefined();
      expect(s.engine.currentIdentityKey()).toBe("new-account");
      expect(server).toHaveLength(1);
      expect(delivered).toEqual(server);
      expect(s.engine.snapshot().leases.map((lease) => lease.status)).toEqual([
        "connecting",
        "connecting",
      ]);
      if (mode === "rotating") {
        const next = await client.attach(
          SELECTION_AUTHORITY_CONTRACT_VERSION,
          [],
        );
        expect(next.ok).toBe(true);
      }
      client.dispose();
      s.authority.dispose();
    },
  );

  it("does not overwrite a newer reentrant local-outage clear", () => {
    let busy = false;
    const listeners = new Set<(busy: boolean) => void>();
    const setBusy = (value: boolean) => {
      if (busy === value) return;
      busy = value;
      for (const fn of [...listeners]) fn(value);
    };
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("a", "remote"), fleetHost("l", "remote")],
      },
      initialIdentityKey: "acct",
      seedPreferred: "a",
      clock,
      localHostOutage: {
        inExpectedOutage: () => busy,
        onChanged: (fn) => {
          listeners.add(fn);
          return { dispose: () => listeners.delete(fn) };
        },
      },
    });
    const { engine } = authority;
    const attached = engine.attach(WINDOW, {
      attachSeq: engine.allocateAttachSeq(WINDOW),
      callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      liveSessions: [],
    });
    if (!attached.ok) throw new Error("attach failed");
    const session = (
      hostId: string,
      sessionId: string,
      transition: "established" | "lost",
    ) =>
      engine.ingestEvidence(WINDOW, attached.incarnationId, {
        kind: "session",
        hostId,
        sessionId,
        transition,
        transportKind: "remote-relay",
        at: clock.now(),
      });
    session("a", "a1", "established");
    session("l", "l1", "established");
    authority.fleet.publish(0, "l", [
      fleetHost("a", "remote"),
      fleetHost("l", "local"),
    ]);
    session("a", "a1", "lost");
    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i++)
      engine.ingestEvidence(WINDOW, attached.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId: `a-${i}`,
        outcome: "confirmed-refusal",
        absentParkId: null,
        transportKind: "remote-relay",
        at: clock.now(),
      });
    session("a", "a2", "established");
    expect(engine.snapshot().effectiveHostId).toBe("l");
    clock.elapseWithoutFiring(RETURN_MS);
    engine.onLeasesChanged(({ change }) => {
      if (
        change.find((lease) => lease.hostId === "l")?.status ===
        "restarting-expected"
      )
        setBusy(false);
    });
    setBusy(true);
    expect(busy).toBe(false);
    expect(engine.snapshot().effectiveHostId).toBe("a");
    expect(
      engine.snapshot().leases.find((lease) => lease.hostId === "l")?.status,
    ).toBe("ready");
    authority.dispose();
  });

  it.each(["timer-first", "report-first"] as const)(
    "decides a due return around handover expiry (%s)",
    (order) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: "a",
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.clock.advance(1);
      s.drop("a");
      s.refuse("a");
      s.engine.allocateAttachSeq(WINDOW);
      s.clock.advance(10_000);
      s.answer("a");
      expect(s.effective()).toBe("b");
      const before = selectionChanges(s.authority).length;
      s.clock.elapseWithoutFiring(RETURN_MS);
      if (order === "report-first")
        s.engine.ingestEvidence(WINDOW, s.incarnationId, {
          kind: "dial",
          hostId: "b",
          attemptId: "noop",
          outcome: "indeterminate",
          absentParkId: null,
          transportKind: "remote-relay",
          at: s.clock.now(),
        });
      s.clock.advance(0);
      expect(s.effective()).toBe(order === "report-first" ? "a" : "b");
      expect(
        selectionChanges(s.authority)
          .slice(before)
          .filter(
            (c) =>
              c.previousEffectiveHostId === "b" &&
              c.effectiveHostId === "a" &&
              c.cause === "recovery",
          ),
      ).toHaveLength(order === "report-first" ? 1 : 0);
      s.authority.dispose();
    },
  );

  it("keeps main's immediate ordinary fallback for an offline Activate", async () => {
    const s = scene({
      hostIds: ["a", "c", "l"],
      preferred: "a",
      poolConfigured: true,
    });
    s.authority.fleet.publish(0, null, [
      fleetHost("a", "remote"),
      fleetHost("c", "remote"),
    ]);
    s.answer("a");
    s.clock.advance(5_000);
    s.drop("a");
    s.authority.fleet.publish(0, "l", [
      fleetHost("a", "remote"),
      fleetHost("c", "remote"),
      fleetHost("l", "local"),
    ]);
    s.answer("l");
    s.refuse("c");
    await Promise.resolve();
    expect(s.effective()).toBe("a");
    expect(s.servingPeer()).toEqual(computer("a"));
    await s.engine.activate(WINDOW, s.incarnationId, "c");
    expect(s.effective()).toBe("l");
    expect(s.servingPeer()).toEqual(computer("l"));
    expect(selectionChanges(s.authority).at(-1)?.cause).toBe("activate");
    s.authority.dispose();
  });

  it("does not let sessionless discovery pin a departed computer over a ready compatible fallback", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "compat",
      hostId: "a",
      probedOnSessionId: "a-1",
      hostVersion: "2",
      verdict: "compatible",
      incompatibility: null,
      at: s.clock.now(),
    });
    s.answer("b");
    s.drop("a");
    s.refuse("a");
    expect(s.effective()).toBe("b");
    s.drop("b");
    s.refuse("b");
    expect(s.effective()).toBe("c");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "dial",
      hostId: "a",
      attemptId: "a-return-dial",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    expect(s.effective()).toBe("a");
    s.answer("c");
    expect(s.effective()).toBe("c");
    expect(s.servingPeer()).toEqual(computer("c"));
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "compat",
      hostId: "c",
      probedOnSessionId: "c-1",
      hostVersion: "2",
      verdict: "compatible",
      incompatibility: null,
      at: s.clock.now(),
    });
    s.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(s.effective()).toBe("c");
    expect(s.servingPeer()).toEqual(computer("c"));
    s.authority.dispose();
  });

  it("chooses a ready fallback while an unproved pick and a departed host are connecting", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: true,
    });
    const dial = (attemptId: string) =>
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId,
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
    dial("a-first");
    s.refuse("a");
    expect(s.effective()).toBe("b");
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.answer("c");
    expect(s.effective()).toBe("c");
    expect(s.servingPeer()).toEqual(computer("c"));
    dial("a-return");
    s.answer("a");
    expect(s.effective()).toBe("c");
    expect(s.servingPeer()).toEqual(computer("c"));
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("a");
    expect(s.servingPeer()).toEqual(computer("a"));
    s.authority.dispose();
  });

  it.each([
    ["fleet-first", true],
    ["timer-first", true],
    ["fleet-first", false],
    ["timer-first", false],
  ] as const)(
    "decides restart expiry and fleet promotion in %s order (instance identified %s)",
    (order, identified) => {
      const s = scene({
        hostIds: ["a", "b", "l"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.answer("l");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "session",
        hostId: "a",
        sessionId: "a-2",
        transition: "established",
        transportKind: "remote-relay",
        ...(identified ? { hostInstanceId: "a-instance" } : {}),
        at: s.clock.now(),
      });
      s.clock.advance(10_000);
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "restart-intent",
        hostId: "a",
        tombstoneId: "restart-a",
        expiresAt: null,
        at: s.clock.now(),
      });
      s.clock.elapseWithoutFiring(RESTART_INTENT_EPISODE_MS);
      const before = selectionChanges(s.authority).length;
      if (order === "timer-first") {
        s.clock.advance(0);
        expect(s.effective()).toBe("a");
      }
      s.authority.fleet.publish(0, "l", [
        fleetHost("a", "remote"),
        fleetHost("b", "remote"),
        fleetHost("l", "local"),
      ]);
      if (order === "fleet-first") s.clock.advance(0);
      expect(s.effective()).toBe("l");
      if (order === "timer-first")
        expect(s.engine.snapshot().awaitedHostIds).not.toContain("a");
      else expect(s.engine.snapshot().awaitedHostIds).toContain("a");
      expect(
        selectionChanges(s.authority)
          .slice(before)
          .filter((c) => c.cause === "recovery")
          .map((c) => [c.previousEffectiveHostId, c.effectiveHostId]),
      ).toEqual(order === "timer-first" ? [["b", "a"]] : []);
      s.authority.dispose();
    },
  );

  it.each(["fleet-first", "timer-first"] as const)(
    "stops a simultaneous fleet pass if a return listener disposes the authority (%s)",
    (order) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: "a",
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.answer("c");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      s.answer("a");
      s.clock.elapseWithoutFiring(RETURN_MS);
      let disposedAt: number | null = null;
      s.engine.onSelectionChanged(({ change }) => {
        if (
          change.previousEffectiveHostId === "b" &&
          change.effectiveHostId === "a"
        ) {
          disposedAt = s.engine.snapshot().revision;
          s.engine.dispose();
        }
      });
      if (order === "timer-first") s.clock.advance(0);
      s.authority.fleet.publish(0, "l", [
        fleetHost("b", "remote"),
        fleetHost("l", "local"),
      ]);
      if (order === "timer-first") {
        expect(disposedAt).not.toBeNull();
        expect(s.effective()).toBe("a");
        expect(s.engine.snapshot().revision).toBe(disposedAt);
        expect(s.clock.pendingTimerCount()).toBe(0);
      } else {
        expect(disposedAt).toBeNull();
        expect(s.effective()).toBe("l");
      }
      s.authority.dispose();
    },
  );

  it("clears sessionless return proof when a desktop local outage begins", async () => {
    let busy = false;
    const listeners = new Set<(busy: boolean) => void>();
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "a",
        hosts: [fleetHost("a", "local"), fleetHost("b", "remote")],
      },
      initialIdentityKey: "acct",
      clock,
      localHostOutage: {
        inExpectedOutage: () => busy,
        onChanged: (fn) => {
          listeners.add(fn);
          return { dispose: () => listeners.delete(fn) };
        },
      },
      localHostEnsure: {
        ensureReady: () =>
          Promise.resolve({ ok: false, deferred: true, reason: "test" }),
      },
    });
    const { engine } = authority;
    const attached = engine.attach(WINDOW, {
      attachSeq: engine.allocateAttachSeq(WINDOW),
      callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      liveSessions: [],
    });
    if (!attached.ok) throw new Error("attach failed");
    const session = (
      hostId: string,
      sessionId: string,
      transition: "established" | "lost",
    ) =>
      engine.ingestEvidence(WINDOW, attached.incarnationId, {
        kind: "session",
        hostId,
        sessionId,
        transition,
        transportKind: hostId === "a" ? "local-ws" : "remote-relay",
        at: clock.now(),
      });
    session("a", "a1", "established");
    session("b", "b1", "established");
    await Promise.resolve();
    session("a", "a1", "lost");
    clock.advance(CEILING_MS);
    await Promise.resolve();
    expect(engine.snapshot().effectiveHostId).toBe("b");
    engine.ingestEvidence(WINDOW, attached.incarnationId, {
      kind: "dial",
      hostId: "a",
      attemptId: "proof",
      outcome: "success",
      absentParkId: null,
      transportKind: "local-ws",
      at: clock.now(),
    });
    clock.advance(10_000);
    busy = true;
    for (const fn of listeners) fn(true);
    clock.advance(10_000);
    busy = false;
    for (const fn of listeners) fn(false);
    session("a", "a2", "established");
    expect(engine.snapshot().effectiveHostId).toBe("b");
    clock.advance(RETURN_MS - 1);
    expect(engine.snapshot().effectiveHostId).toBe("b");
    clock.advance(1);
    expect(engine.snapshot().effectiveHostId).toBe("a");
    authority.dispose();
  });

  it.each([
    ["session", "event-first"],
    ["session", "timer-first"],
    ["reattach", "event-first"],
    ["reattach", "timer-first"],
  ] as const)(
    "decides a due younger return and %s readiness in %s order",
    (source, order) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.answer("c");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      s.drop("b");
      s.clock.advance(CEILING_MS);
      expect(s.effective()).toBe("c");
      s.answer("b");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId: "a-proof",
        outcome: "success",
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      const before = selectionChanges(s.authority).length;
      s.clock.elapseWithoutFiring(RETURN_MS);
      if (order === "timer-first") {
        s.clock.advance(0);
        expect(s.effective()).toBe("b");
      }
      let incarnation = s.incarnationId;
      if (source === "session") s.answer("a");
      else {
        const attached = s.engine.attach(WINDOW, {
          attachSeq: s.engine.allocateAttachSeq(WINDOW),
          callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
          liveSessions: [
            { hostId: "a", sessionId: "a-2", transportKind: "remote-relay" },
            { hostId: "b", sessionId: "b-2", transportKind: "remote-relay" },
            { hostId: "c", sessionId: "c-1", transportKind: "remote-relay" },
          ],
        });
        if (!attached.ok) throw new Error("reattach failed");
        incarnation = attached.incarnationId;
      }
      expect(s.effective()).toBe("a");
      if (order === "event-first") s.clock.advance(0);
      expect(
        selectionChanges(s.authority)
          .slice(before)
          .filter(
            (c) =>
              c.cause === "recovery" &&
              c.effectiveHostId !== c.previousEffectiveHostId,
          )
          .map((c) => [c.previousEffectiveHostId, c.effectiveHostId]),
      ).toEqual(
        order === "timer-first"
          ? [
              ["c", "b"],
              ["b", "a"],
            ]
          : [["c", "a"]],
      );
      s.engine.ingestEvidence(WINDOW, incarnation, {
        kind: "session",
        hostId: "a",
        sessionId: "a-2",
        transition: "lost",
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
      for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i++)
        s.engine.ingestEvidence(WINDOW, incarnation, {
          kind: "dial",
          hostId: "a",
          attemptId: `last-a-${i}`,
          outcome: "confirmed-refusal",
          absentParkId: null,
          transportKind: "remote-relay",
          at: s.clock.now(),
        });
      expect(s.effective()).toBe(order === "timer-first" ? "b" : "c");
      s.authority.dispose();
    },
  );

  it.each([
    ["session", "event-first"],
    ["session", "timer-first"],
    ["reattach", "event-first"],
    ["reattach", "timer-first"],
  ] as const)(
    "decides a due return and %s loss in %s order",
    (source, order) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.answer("c");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      s.answer("a");
      const before = selectionChanges(s.authority).length;
      s.clock.elapseWithoutFiring(RETURN_MS);
      if (order === "timer-first") {
        s.clock.advance(0);
        expect(s.effective()).toBe(order === "timer-first" ? "a" : "b");
      }
      if (source === "session") s.drop("a");
      else {
        const attached = s.engine.attach(WINDOW, {
          attachSeq: s.engine.allocateAttachSeq(WINDOW),
          callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
          liveSessions: [
            { hostId: "b", sessionId: "b-1", transportKind: "remote-relay" },
            { hostId: "c", sessionId: "c-1", transportKind: "remote-relay" },
          ],
        });
        expect(attached.ok).toBe(true);
      }
      expect(s.effective()).toBe(order === "timer-first" ? "a" : "b");
      if (order === "event-first") s.clock.advance(0);
      expect(
        selectionChanges(s.authority)
          .slice(before)
          .filter(
            (c) =>
              c.cause === "recovery" &&
              c.effectiveHostId !== c.previousEffectiveHostId,
          )
          .map((c) => [c.previousEffectiveHostId, c.effectiveHostId]),
      ).toEqual(order === "timer-first" ? [["b", "a"]] : []);
      s.clock.advance(CEILING_MS);
      expect(s.effective()).toBe("b");
      s.authority.dispose();
    },
  );

  it.each(["ready-first", "deadline-first"] as const)(
    "returns only once proof is mature and the session is ready (%s)",
    (order) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: null,
        poolConfigured: true,
      });
      const dial = (attemptId: string) =>
        s.engine.ingestEvidence(WINDOW, s.incarnationId, {
          kind: "dial",
          hostId: "a",
          attemptId,
          outcome: "success",
          absentParkId: null,
          transportKind: "remote-relay",
          at: s.clock.now(),
        });
      dial("initial");
      s.refuse("a");
      s.answer("b");
      expect(s.effective()).toBe("b");
      expect(s.servingPeer()).toEqual(computer("b"));
      dial("return");
      if (order === "ready-first") {
        s.clock.advance(10_000);
        s.answer("a");
        expect(s.effective()).toBe("b");
        s.clock.advance(10_000);
      } else {
        s.clock.advance(RETURN_MS);
        expect(s.effective()).toBe("b");
        expect(s.servingPeer()).toEqual(computer("b"));
        expect(s.clock.pendingTimerCount()).toBe(0);
        s.clock.advance(RETURN_MS);
        expect(s.effective()).toBe("b");
        expect(s.servingPeer()).toEqual(computer("b"));
        s.answer("a");
      }
      expect(s.effective()).toBe("a");
      expect(s.servingPeer()).toEqual(computer("a"));
      expect(
        selectionChanges(s.authority)
          .filter(
            (c) =>
              c.previousEffectiveHostId === "b" && c.effectiveHostId === "a",
          )
          .map((c) => c.cause),
      ).toEqual(["recovery"]);
      s.authority.dispose();
    },
  );

  it("keeps a ready serving peer through a chain of returns", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: true,
    });
    s.answer("a");
    s.answer("b");
    s.answer("c");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("b");
    s.drop("b");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("c");
    s.answer("b");
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("b");
    expect(s.servingPeer()).toEqual(computer("b"));
    s.answer("a");
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("a");
    expect(s.servingPeer()).toEqual(computer("b"));
    expect(s.engine.snapshot().leases).toContainEqual({
      hostId: "b",
      status: "ready",
      dead: null,
    });
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("a");
    expect(s.servingPeer()).toEqual(computer("b"));
    s.authority.fleet.publish(0, null, [
      fleetHost("a", "remote"),
      fleetHost("b", "remote"),
      fleetHost("c", "remote"),
    ]);
    expect(s.effective()).toBe("a");
    expect(s.servingPeer()).toEqual(computer("b"));
    s.authority.dispose();
  });

  it("retires a fulfilled return even if a later sessionless dial follows the loss", () => {
    const s = scene({
      hostIds: ["a", "b", "l"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.answer("l");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.answer("a");
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("a");
    s.drop("a");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "dial",
      hostId: "a",
      attemptId: "new-dial",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    s.authority.fleet.publish(0, "l", [
      fleetHost("a", "remote"),
      fleetHost("b", "remote"),
      fleetHost("l", "local"),
    ]);
    expect(s.effective()).toBe("l");
    expect(s.engine.snapshot().awaitedHostIds).not.toContain("a");
    s.authority.dispose();
  });

  it("retires a fulfilled return when its incumbent moves while connecting", () => {
    const s = scene({
      hostIds: ["a", "b", "l"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.answer("l");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.answer("a");
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("a");
    s.drop("a");
    s.authority.fleet.publish(0, "l", [
      fleetHost("a", "remote"),
      fleetHost("b", "remote"),
      fleetHost("l", "local"),
    ]);
    expect(s.effective()).toBe("l");
    expect(s.engine.snapshot().awaitedHostIds).not.toContain("a");
    s.authority.dispose();
  });

  it("does not let a speculative connecting pick pin a ready fallback", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "compat",
      hostId: "a",
      probedOnSessionId: "a-1",
      hostVersion: "2",
      verdict: "compatible",
      incompatibility: null,
      at: s.clock.now(),
    });
    s.answer("b");
    s.drop("a");
    s.clock.advance(5_000);
    s.clock.advance(85_000);
    expect(s.effective()).toBe("b");
    s.answer("a");
    s.clock.advance(1_000);
    s.drop("a");
    expect(s.effective()).toBe("b");
    s.drop("b");
    s.refuse("b");
    expect(s.effective()).toBe("a");
    s.answer("c");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "compat",
      hostId: "c",
      probedOnSessionId: "c-1",
      hostVersion: "2",
      verdict: "compatible",
      incompatibility: null,
      at: s.clock.now(),
    });
    s.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(s.effective()).toBe("c");
    expect(s.servingPeer()).toEqual(computer("c"));
    s.authority.dispose();
  });

  it.each(["fleet-first", "timer-first"] as const)(
    "keeps the same later fallback after local promotion in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b", "l"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.answer("l");
      s.drop("a");
      s.clock.advance(5_000);
      s.clock.advance(85_000);
      expect(s.effective()).toBe("b");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: "b",
        probedOnSessionId: "b-1",
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
      s.answer("a");
      s.clock.advance(RETURN_MS - 1);
      expect(s.effective()).toBe("b");
      const before = selectionChanges(s.authority).length;
      s.clock.elapseWithoutFiring(1);
      const promote = () =>
        s.authority.fleet.publish(0, "l", [
          fleetHost("a", "remote"),
          fleetHost("b", "remote"),
          fleetHost("l", "local"),
        ]);
      if (order === "fleet-first") {
        promote();
        expect(s.effective()).toBe("l");
        expect(s.servingPeer()).toEqual(computer("l"));
        s.clock.advance(0);
      } else {
        s.clock.advance(0);
        expect(s.effective()).toBe("b");
        expect(s.servingPeer()).toEqual(computer("b"));
        promote();
      }
      expect(s.effective()).toBe("l");
      expect(s.servingPeer()).toEqual(computer("l"));
      expect(
        selectionChanges(s.authority)
          .slice(before)
          .filter((c) => c.effectiveHostId !== c.previousEffectiveHostId)
          .map((c) => [c.previousEffectiveHostId, c.effectiveHostId, c.cause]),
      ).toEqual([["b", "l", "fleet-shift"]]);
      s.drop("l");
      s.clock.advance(5_000);
      s.clock.advance(85_000);
      expect(s.effective()).toBe("b");
      expect(s.engine.snapshot().awaitedHostIds).toContain("l");
      s.authority.dispose();
    },
  );

  it("does not carry sessionless proof through an announced restart", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("b");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "dial",
      hostId: "a",
      attemptId: "fresh",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    s.clock.advance(10_000);
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "restart-intent",
      hostId: "a",
      tombstoneId: "restart-a",
      expiresAt: null,
      at: s.clock.now(),
    });
    s.clock.advance(RESTART_INTENT_EPISODE_MS + 1);
    expect(s.effective()).toBe("b");
    s.answer("a");
    s.clock.advance(RETURN_MS - 1);
    expect(s.effective()).toBe("b");
    s.clock.advance(1);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it("immediately serves a ready computer when the pool's fallback never answered", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: true,
    });
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "dial",
      hostId: "a",
      attemptId: "a-success",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    expect(s.effective()).toBe("a");
    s.refuse("a");
    expect(s.effective()).toBe("b");
    s.answer("a");
    expect(s.effective()).toBe("a");
    expect(s.servingPeer()).toEqual(computer("a"));
    s.authority.dispose();
  });

  it("does not await a healthy prior return and still tracks a later local departure", async () => {
    const s = scene({
      hostIds: ["a", "b", "d"],
      preferred: "d",
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.refuse("d");
    s.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(s.effective()).toBe("a");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("b");
    s.answer("a");
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("a");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "session",
      hostId: "local",
      sessionId: "local-old",
      transition: "established",
      transportKind: "local-ws",
      hostInstanceId: "old",
      at: s.clock.now(),
    });
    s.authority.fleet.publish(0, "local", [
      fleetHost("a", "remote"),
      fleetHost("b", "remote"),
      fleetHost("d", "remote"),
      fleetHost("local", "local"),
    ]);
    s.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(s.effective()).toBe("local");
    expect(s.engine.snapshot().awaitedHostIds).toEqual(["d"]);
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "final-stop",
      hostId: "local",
      hostInstanceId: "old",
      at: s.clock.now(),
    });
    expect(s.effective()).toBe("a");
    expect(s.engine.snapshot().awaitedHostIds).toEqual(["d", "local"]);
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "session",
      hostId: "local",
      sessionId: "local-old",
      transition: "lost",
      transportKind: "local-ws",
      at: s.clock.now(),
    });
    await Promise.resolve();
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "session",
      hostId: "local",
      sessionId: "local-new",
      transition: "established",
      transportKind: "local-ws",
      hostInstanceId: "new",
      at: s.clock.now(),
    });
    s.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(s.effective()).toBe("a");
    s.clock.advance(RETURN_MS - FAILOVER_CANDIDATE_STABILITY_MS);
    expect(s.effective()).toBe("local");
    s.authority.dispose();
  });

  it.each([false, true])(
    "does not hold an ineligible incumbent during the no-alternative return (pool %s)",
    (poolConfigured) => {
      const s = scene({ hostIds: ["a", "b"], preferred: null, poolConfigured });
      s.answer("a");
      s.answer("b");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      s.answer("a");
      s.clock.advance(10_000);
      expect(s.effective()).toBe("b");
      s.authority.fleet.publish(0, null, [
        fleetHost("a", "remote"),
        { ...fleetHost("b", "remote"), teamOwned: true },
      ]);
      expect(s.effective()).toBe("a");
      s.authority.dispose();
    },
  );

  it.each(["answer-first", "activate-first"] as const)(
    "honors a ready Activate around a returning answer in %s order",
    async (order) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.answer("c");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      expect(s.effective()).toBe("b");
      const before = selectionChanges(s.authority).length;
      if (order === "answer-first") {
        s.answer("a");
        expect(s.effective()).toBe("b");
        await s.engine.activate(WINDOW, s.incarnationId, "c");
        expect(s.effective()).toBe("c");
      } else {
        await s.engine.activate(WINDOW, s.incarnationId, "c");
        expect(s.effective()).toBe("c");
        s.answer("a");
        expect(s.effective()).toBe("c");
      }
      s.clock.advance(RETURN_MS);
      expect(s.effective()).toBe("c");
      const automaticMoves = selectionChanges(s.authority)
        .slice(before)
        .filter(
          (c) =>
            c.effectiveHostId !== c.previousEffectiveHostId &&
            c.cause !== "activate",
        );
      expect(automaticMoves).toEqual([]);
      s.authority.dispose();
    },
  );

  it("ignores the late loss of a stopped session after fresh dial proof", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    const report = (e: SelectionEvidenceReport) =>
      s.engine.ingestEvidence(WINDOW, s.incarnationId, e);
    report({
      kind: "session",
      hostId: "a",
      sessionId: "old",
      transition: "established",
      transportKind: "remote-relay",
      hostInstanceId: "old-instance",
      at: s.clock.now(),
    });
    report({
      kind: "final-stop",
      hostId: "a",
      hostInstanceId: "old-instance",
      at: s.clock.now(),
    });
    report({
      kind: "session",
      hostId: "a",
      sessionId: "new",
      transition: "established",
      transportKind: "remote-relay",
      hostInstanceId: "new-instance",
      at: s.clock.now(),
    });
    report({
      kind: "session",
      hostId: "a",
      sessionId: "new",
      transition: "lost",
      transportKind: "remote-relay",
      hostInstanceId: "new-instance",
      at: s.clock.now(),
    });
    report({
      kind: "dial",
      hostId: "a",
      attemptId: "new-proof",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    s.clock.advance(10_000);
    report({
      kind: "session",
      hostId: "a",
      sessionId: "old",
      transition: "lost",
      transportKind: "remote-relay",
      hostInstanceId: "old-instance",
      at: s.clock.now(),
    });
    s.clock.advance(10_000);
    expect(s.effective()).toBe("b");
    s.answer("a");
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it("uses the sole candidate immediately when the incumbent is unproved and absent", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("b");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "dial",
      hostId: "b",
      attemptId: "absent",
      outcome: "confirmed-refusal",
      absentParkId: "park",
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    s.answer("a");
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it.each([
    ["fleet-first", "a", false],
    ["timer-first", "a", false],
    ["fleet-first", "b", false],
    ["timer-first", "b", false],
    ["fleet-first", "a", true],
    ["timer-first", "a", true],
    ["fleet-first", "b", true],
    ["timer-first", "b", true],
  ] as const)(
    "keeps returned preference in %s order with %s compatible and pool %s",
    (order, compatible, poolConfigured) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: null,
        poolConfigured,
      });
      s.answer("a");
      s.answer("b");
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "compat",
        hostId: compatible,
        probedOnSessionId: `${compatible}-1`,
        hostVersion: "2",
        verdict: "compatible",
        incompatibility: null,
        at: s.clock.now(),
      });
      s.drop("a");
      s.clock.advance(CEILING_MS);
      expect(s.effective()).toBe("b");
      s.answer("a");
      s.clock.elapseWithoutFiring(RETURN_MS);
      const republish = () =>
        s.authority.fleet.publish(0, null, [
          fleetHost("a", "remote"),
          fleetHost("b", "remote"),
        ]);
      if (order === "fleet-first") republish();
      else s.clock.advance(0);
      expect(s.effective()).toBe(compatible === "b" ? "b" : "a");
      if (order === "fleet-first") s.clock.advance(0);
      else republish();
      expect(s.effective()).toBe(compatible === "b" ? "b" : "a");
      if (compatible === "b") {
        s.engine.ingestEvidence(WINDOW, s.incarnationId, {
          kind: "compat",
          hostId: "a",
          probedOnSessionId: "a-2",
          hostVersion: "2",
          verdict: "compatible",
          incompatibility: null,
          at: s.clock.now(),
        });
      }
      expect(s.effective()).toBe("a");
      s.authority.dispose();
    },
  );

  it("does not erase sessionless proof on an unrelated malformed reattach", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "dial",
      hostId: "a",
      attemptId: "proof",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    s.clock.advance(10_000);
    const seq = s.engine.allocateAttachSeq("other");
    expect(
      s.engine.attach("other", {
        attachSeq: seq,
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      }).ok,
    ).toBe(true);
    const malformed = s.engine.allocateAttachSeq("other");
    expect(s.engine.refuseMalformedAttach("other", malformed)).toBe(true);
    s.clock.advance(10_000);
    expect(s.effective()).toBe("b");
    s.answer("a");
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it.each(["activate-first", "timer-first"] as const)(
    "narrates a due fallback around offline Activate in %s order",
    async (order) => {
      const s = scene({
        hostIds: ["a", "b", "c", "d"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.answer("c");
      s.refuse("d");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      expect(s.effective()).toBe("b");
      s.drop("b");
      s.clock.elapseWithoutFiring(CEILING_MS);
      if (order === "activate-first")
        await s.engine.activate(WINDOW, s.incarnationId, "d");
      else s.clock.advance(0);
      expect(s.effective()).toBe("c");
      expect(
        selectionChanges(s.authority).findLast(
          (c) => c.previousEffectiveHostId === "b" && c.effectiveHostId === "c",
        )?.cause,
      ).toBe("failover");
      if (order === "activate-first") s.clock.advance(0);
      else await s.engine.activate(WINDOW, s.incarnationId, "d");
      expect(s.effective()).toBe("c");
      expect(
        selectionChanges(s.authority).filter(
          (c) => c.previousEffectiveHostId === "b" && c.effectiveHostId === "c",
        ),
      ).toHaveLength(1);
      s.authority.dispose();
    },
  );

  it("does not treat an unrelated offline activation as admission", async () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.refuse("c");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("b");
    s.answer("a");
    expect(s.effective()).toBe("b");
    await s.engine.activate(WINDOW, s.incarnationId, "c");
    expect(s.effective()).toBe("b");
    s.clock.advance(RETURN_MS - 1);
    expect(s.effective()).toBe("b");
    s.clock.advance(1);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it("keeps the return pending when the offline activation precedes the answer", async () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.refuse("c");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("b");
    await s.engine.activate(WINDOW, s.incarnationId, "c");
    expect(s.effective()).toBe("b");
    s.answer("a");
    expect(s.effective()).toBe("b");
    s.clock.advance(RETURN_MS - 1);
    expect(s.effective()).toBe("b");
    s.clock.advance(1);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it("drops sessionless return credit on a confirmed refusal", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    const dial = (
      attemptId: string,
      outcome: "success" | "confirmed-refusal",
    ) =>
      s.engine.ingestEvidence(WINDOW, s.incarnationId, {
        kind: "dial",
        hostId: "a",
        attemptId,
        outcome,
        absentParkId: null,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
    dial("first-success", "success");
    expect(s.effective()).toBe("b");
    s.clock.advance(1_000);
    dial("refusal", "confirmed-refusal");
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("b");
    dial("second-success", "success");
    s.answer("a");
    expect(s.effective()).toBe("b");
    s.clock.advance(RETURN_MS - 1);
    expect(s.effective()).toBe("b");
    s.clock.advance(1);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it("cancels the departed host deadline when a ready Activate replaces it", async () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.answer("c");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.answer("a");
    expect(s.clock.pendingTimerCount()).toBeGreaterThan(0);
    await s.engine.activate(WINDOW, s.incarnationId, "c");
    expect(s.effective()).toBe("c");
    expect(s.clock.pendingTimerCount()).toBe(0);
    s.authority.dispose();
  });

  it("does not credit elapsed time before the returning host answers", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("b");
    s.answer("a");
    expect(s.effective()).toBe("b");
    s.clock.advance(RETURN_MS - 1);
    expect(s.effective()).toBe("b");
    s.clock.advance(1);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it.each(["fleet-first", "timer-first"] as const)(
    "reports the due return as recovery in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      s.answer("a");
      expect(s.effective()).toBe("b");
      s.clock.elapseWithoutFiring(RETURN_MS);
      const republish = () =>
        s.authority.fleet.publish(0, null, [
          fleetHost("a", "remote"),
          fleetHost("b", "remote"),
        ]);
      if (order === "fleet-first") republish();
      else s.clock.advance(0);
      expect(s.effective()).toBe("a");
      const change = selectionChanges(s.authority).at(-1);
      expect(change?.cause).toBe("recovery");
      if (order === "fleet-first") s.clock.advance(0);
      else republish();
      expect(s.effective()).toBe("a");
      expect(
        selectionChanges(s.authority).filter(
          (c) => c.previousEffectiveHostId === "b" && c.effectiveHostId === "a",
        ),
      ).toHaveLength(1);
      s.authority.dispose();
    },
  );

  it("does not restart proof when a window reattaches the same live sessions", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.answer("a");
    s.clock.advance(RETURN_MS - 1);
    expect(s.effective()).toBe("b");
    const seq = s.engine.allocateAttachSeq(WINDOW);
    const attached = s.engine.attach(WINDOW, {
      attachSeq: seq,
      callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      liveSessions: [
        { hostId: "a", sessionId: "a-2", transportKind: "remote-relay" },
        { hostId: "b", sessionId: "b-1", transportKind: "remote-relay" },
      ],
    });
    expect(attached.ok).toBe(true);
    expect(s.effective()).toBe("b");
    s.clock.advance(1);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it.each(["reattach-first", "timer-first"] as const)(
    "preserves a due return in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      s.answer("a");
      expect(s.effective()).toBe("b");
      s.clock.elapseWithoutFiring(RETURN_MS);
      const reattach = () => {
        const seq = s.engine.allocateAttachSeq(WINDOW);
        expect(
          s.engine.attach(WINDOW, {
            attachSeq: seq,
            callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
            liveSessions: [
              { hostId: "a", sessionId: "a-2", transportKind: "remote-relay" },
              { hostId: "b", sessionId: "b-1", transportKind: "remote-relay" },
            ],
          }).ok,
        ).toBe(true);
      };
      if (order === "reattach-first") reattach();
      else s.clock.advance(0);
      expect(s.effective()).toBe("a");
      if (order === "reattach-first") s.clock.advance(0);
      else reattach();
      expect(s.effective()).toBe("a");
      expect(
        selectionChanges(s.authority)
          .filter(
            (c) =>
              c.previousEffectiveHostId === "b" && c.effectiveHostId === "a",
          )
          .map((c) => c.cause),
      ).toEqual(["recovery"]);
      s.authority.dispose();
    },
  );

  it.each([
    ["answer", "fleet"],
    ["fleet", "answer"],
    ["answer", "reattach"],
    ["reattach", "answer"],
    ["fleet", "reattach"],
    ["reattach", "fleet"],
  ] as const)(
    "keeps the same admission through %s then %s",
    (first, second) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      expect(s.effective()).toBe("b");
      const seq = s.engine.allocateAttachSeq("second-window");
      expect(
        s.engine.attach("second-window", {
          attachSeq: seq,
          callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
          liveSessions: [],
        }).ok,
      ).toBe(true);
      const before = selectionChanges(s.authority).filter(
        (c) => c.previousEffectiveHostId !== c.effectiveHostId,
      ).length;
      const apply = (event: "answer" | "fleet" | "reattach") => {
        if (event === "answer") s.answer("a");
        if (event === "fleet")
          s.authority.fleet.publish(0, null, [
            fleetHost("a", "remote"),
            fleetHost("b", "remote"),
          ]);
        if (event === "reattach") {
          const next = s.engine.allocateAttachSeq("second-window");
          expect(
            s.engine.attach("second-window", {
              attachSeq: next,
              callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
              liveSessions: [],
            }).ok,
          ).toBe(true);
        }
        expect(s.effective()).toBe("b");
        expect(s.servingPeer()).toEqual(computer("b"));
        expect(
          selectionChanges(s.authority).filter(
            (c) => c.previousEffectiveHostId !== c.effectiveHostId,
          ),
        ).toHaveLength(before);
      };
      apply(first);
      apply(second);
      if (first !== "answer" && second !== "answer") s.answer("a");
      expect(s.effective()).toBe("b");
      s.clock.advance(RETURN_MS);
      expect(s.effective()).toBe("a");
      expect(selectionChanges(s.authority).at(-1)?.cause).toBe("recovery");
      s.authority.dispose();
    },
  );

  it.each([
    ["answer-first", false],
    ["gone-first", false],
    ["answer-first", true],
    ["gone-first", true],
  ] as const)(
    "follows usable fallback facts for %s with ready C=%s",
    (order, withFallback) => {
      const s = scene({
        hostIds: withFallback ? ["a", "b", "c"] : ["a", "b"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      if (withFallback) s.answer("c");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      expect(s.effective()).toBe("b");
      const gone = () => {
        s.drop("b");
        s.refuse("b");
      };
      if (order === "answer-first") {
        s.answer("a");
        expect(s.effective()).toBe("b");
        gone();
        expect(s.effective()).toBe(withFallback ? "c" : "a");
      } else {
        gone();
        expect(s.effective()).toBe(withFallback ? "c" : null);
        s.answer("a");
        expect(s.effective()).toBe(withFallback ? "c" : "a");
      }
      s.clock.advance(RETURN_MS);
      expect(s.effective()).toBe("a");
      s.authority.dispose();
    },
  );

  it.each(["gone-first", "deadline-first"] as const)(
    "narrates only actual switches when %s",
    (order) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.answer("c");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      s.answer("a");
      s.clock.advance(RETURN_MS - 1);
      expect(s.effective()).toBe("b");
      const prior = selectionChanges(s.authority).length;
      if (order === "gone-first") {
        s.drop("b");
        s.refuse("b");
        expect(s.effective()).toBe("c");
        s.clock.advance(1);
      } else {
        s.clock.advance(1);
        expect(s.effective()).toBe("a");
        s.drop("b");
        s.refuse("b");
      }
      expect(s.effective()).toBe("a");
      const moves = selectionChanges(s.authority)
        .slice(prior)
        .filter((c) => c.effectiveHostId !== c.previousEffectiveHostId)
        .map((c) => [c.previousEffectiveHostId, c.effectiveHostId, c.cause]);
      expect(moves).toEqual(
        order === "gone-first"
          ? [
              ["b", "c", "failover"],
              ["c", "a", "recovery"],
            ]
          : [["b", "a", "recovery"]],
      );
      s.authority.dispose();
    },
  );

  it.each([
    ["gone", "fleet"],
    ["fleet", "gone"],
    ["gone", "reattach"],
    ["reattach", "gone"],
  ] as const)(
    "preserves the gone verdict through %s then %s",
    (first, second) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.answer("c");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      expect(s.effective()).toBe("b");
      const attachSecond = () => {
        const seq = s.engine.allocateAttachSeq("second-window");
        expect(
          s.engine.attach("second-window", {
            attachSeq: seq,
            callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
            liveSessions: [],
          }).ok,
        ).toBe(true);
      };
      attachSecond();
      const before = selectionChanges(s.authority).length;
      const apply = (
        event: "gone" | "fleet" | "reattach",
        expectHost: string,
      ) => {
        if (event === "gone") {
          s.drop("b");
          s.refuse("b");
        }
        if (event === "fleet")
          s.authority.fleet.publish(0, null, [
            fleetHost("a", "remote"),
            fleetHost("b", "remote"),
            fleetHost("c", "remote"),
          ]);
        if (event === "reattach") attachSecond();
        expect(s.effective()).toBe(expectHost);
        expect(s.servingPeer()).toEqual(computer(expectHost));
      };
      apply(first, first === "gone" ? "c" : "b");
      apply(second, "c");
      const moves = selectionChanges(s.authority)
        .slice(before)
        .filter((c) => c.effectiveHostId !== c.previousEffectiveHostId);
      expect(
        moves.map((c) => [
          c.previousEffectiveHostId,
          c.effectiveHostId,
          c.cause,
        ]),
      ).toEqual([["b", "c", "failover"]]);
      s.authority.dispose();
    },
  );

  it.each([
    ["deadline", "act-first"],
    ["deadline", "arrival-first"],
    ["gone", "act-first"],
    ["gone", "arrival-first"],
    ["fleet", "act-first"],
    ["fleet", "arrival-first"],
    ["reattach", "act-first"],
    ["reattach", "arrival-first"],
  ] as const)(
    "honors Activate around %s in %s order",
    async (arrival, order) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.answer("c");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      s.answer("a");
      expect(s.effective()).toBe("b");
      const before = selectionChanges(s.authority).length;
      const activate = async () => {
        await s.engine.activate(WINDOW, s.incarnationId, "c");
        expect(s.effective()).toBe("c");
      };
      const arrive = () => {
        if (arrival === "deadline") s.clock.advance(RETURN_MS);
        if (arrival === "gone") {
          s.drop("b");
          s.refuse("b");
        }
        if (arrival === "fleet")
          s.authority.fleet.publish(0, null, [
            fleetHost("a", "remote"),
            fleetHost("b", "remote"),
            fleetHost("c", "remote"),
          ]);
        if (arrival === "reattach") {
          const seq = s.engine.allocateAttachSeq("other");
          expect(
            s.engine.attach("other", {
              attachSeq: seq,
              callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
              liveSessions: [],
            }).ok,
          ).toBe(true);
        }
      };
      if (order === "act-first") {
        await activate();
        arrive();
        expect(s.effective()).toBe("c");
      } else {
        arrive();
        expect(s.effective()).toBe(
          arrival === "deadline" ? "a" : arrival === "gone" ? "c" : "b",
        );
        await activate();
      }
      const automaticMoves = selectionChanges(s.authority)
        .slice(before)
        .filter(
          (c) =>
            c.effectiveHostId !== c.previousEffectiveHostId &&
            c.cause !== "activate",
        )
        .map((c) => [c.previousEffectiveHostId, c.effectiveHostId]);
      expect(automaticMoves).toEqual(
        order === "arrival-first" && arrival === "deadline"
          ? [["b", "a"]]
          : order === "arrival-first" && arrival === "gone"
            ? [["b", "c"]]
            : [],
      );
      s.authority.dispose();
    },
  );

  it.each(["activate-first", "return-first"] as const)(
    "keeps pool serving usable through offline Activate in %s order",
    async (order) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: true,
      });
      s.answer("a");
      s.answer("b");
      s.refuse("c");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      expect(s.effective()).toBe("b");
      expect(s.servingPeer()).toEqual(computer("b"));
      s.answer("a");
      expect(s.effective()).toBe("b");
      expect(s.servingPeer()).toEqual(computer("a"));
      if (order === "activate-first") {
        await s.engine.activate(WINDOW, s.incarnationId, "c");
        expect(s.effective()).toBe("b");
        s.clock.advance(RETURN_MS);
        expect(s.servingPeer()).toEqual(computer("b"));
      } else {
        s.clock.advance(RETURN_MS);
        expect(s.effective()).toBe("a");
        await s.engine.activate(WINDOW, s.incarnationId, "c");
        expect(s.servingPeer()).toEqual(computer("a"));
      }
      expect(s.effective()).toBe("a");
      s.clock.advance(60_000);
      expect(s.effective()).toBe("a");
      expect(s.servingPeer()).toEqual(
        computer(order === "activate-first" ? "b" : "a"),
      );
      s.authority.dispose();
    },
  );

  it.each(["fleet-first", "timer-first"] as const)(
    "narrates a gone verdict in %s order",
    (order) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.drop("a");
      expect(s.effective()).toBe("a");
      s.clock.elapseWithoutFiring(CEILING_MS);
      const publish = () =>
        s.authority.fleet.publish(0, null, [
          fleetHost("a", "remote"),
          fleetHost("b", "remote"),
        ]);
      if (order === "fleet-first") publish();
      else s.clock.advance(0);
      expect(s.effective()).toBe("b");
      expect(selectionChanges(s.authority).at(-1)?.cause).toBe("failover");
      if (order === "fleet-first") s.clock.advance(0);
      else publish();
      expect(s.effective()).toBe("b");
      expect(
        selectionChanges(s.authority).filter(
          (c) => c.previousEffectiveHostId === "a" && c.effectiveHostId === "b",
        ),
      ).toHaveLength(1);
      s.authority.dispose();
    },
  );

  it("does not re-add a lower departure when returning to an older host", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.answer("a");
    s.drop("b");
    s.refuse("b");
    expect(s.effective()).toBe("a");
    expect(s.engine.snapshot().awaitedHostIds).toEqual([]);
    s.answer("b");
    s.clock.advance(RETURN_MS);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it("uses main ordering when two computers answer an empty window together", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.drop("b");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBeNull();
    const seq = s.engine.allocateAttachSeq(WINDOW);
    expect(
      s.engine.attach(WINDOW, {
        attachSeq: seq,
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [
          { hostId: "a", sessionId: "a-new", transportKind: "remote-relay" },
          { hostId: "b", sessionId: "b-new", transportKind: "remote-relay" },
        ],
      }).ok,
    ).toBe(true);
    expect(s.effective()).toBe("b");
    s.authority.dispose();
  });

  it("immediately activates an already-preferred returning computer", async () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: "a",
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.answer("a");
    expect(s.effective()).toBe("b");
    await s.engine.activate(WINDOW, s.incarnationId, "a");
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it("activates a ready computer during the incumbent's announced restart", async () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.answer("c");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("b");
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "restart-intent",
      hostId: "b",
      tombstoneId: "restart-b",
      expiresAt: null,
      at: s.clock.now(),
    });
    s.drop("b");
    expect(s.effective()).toBe("b");
    await s.engine.activate(WINDOW, s.incarnationId, "c");
    expect(s.effective()).toBe("c");
    s.authority.dispose();
  });

  it("does not preserve proof across a reattach with a different host incarnation", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "session",
      hostId: "a",
      sessionId: "return",
      transition: "established",
      transportKind: "remote-relay",
      hostInstanceId: "old",
      at: s.clock.now(),
    });
    s.clock.advance(RETURN_MS - 1);
    const seq = s.engine.allocateAttachSeq(WINDOW);
    expect(
      s.engine.attach(WINDOW, {
        attachSeq: seq,
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [
          {
            hostId: "a",
            sessionId: "return",
            transportKind: "remote-relay",
            hostInstanceId: "new",
          },
          { hostId: "b", sessionId: "b-1", transportKind: "remote-relay" },
        ],
      }).ok,
    ).toBe(true);
    s.clock.advance(1);
    expect(s.effective()).toBe("b");
    s.clock.advance(RETURN_MS - 1);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it("does not preserve credit when a reattach retains only a stopped session", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    const report = (e: SelectionEvidenceReport) =>
      s.engine.ingestEvidence(WINDOW, s.incarnationId, e);
    report({
      kind: "session",
      hostId: "a",
      sessionId: "stopped",
      transition: "established",
      transportKind: "remote-relay",
      hostInstanceId: "old",
      at: s.clock.now(),
    });
    report({
      kind: "session",
      hostId: "a",
      sessionId: "live",
      transition: "established",
      transportKind: "remote-relay",
      hostInstanceId: "new",
      at: s.clock.now(),
    });
    report({
      kind: "final-stop",
      hostId: "a",
      hostInstanceId: "old",
      at: s.clock.now(),
    });
    s.clock.advance(RETURN_MS - 1);
    const seq = s.engine.allocateAttachSeq(WINDOW);
    const attached = s.engine.attach(WINDOW, {
      attachSeq: seq,
      callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      liveSessions: [
        {
          hostId: "a",
          sessionId: "stopped",
          transportKind: "remote-relay",
          hostInstanceId: "old",
        },
        { hostId: "b", sessionId: "b-1", transportKind: "remote-relay" },
      ],
    });
    if (!attached.ok) throw new Error("attach refused");
    const before = selectionChanges(s.authority).length;
    s.engine.ingestEvidence(WINDOW, attached.incarnationId, {
      kind: "session",
      hostId: "a",
      sessionId: "replacement",
      transition: "established",
      transportKind: "remote-relay",
      hostInstanceId: "replacement",
      at: s.clock.now(),
    });
    s.clock.advance(1);
    expect(s.effective()).toBe("b");
    expect(
      selectionChanges(s.authority)
        .slice(before)
        .filter((c) => c.returnedToLeftHost),
    ).toEqual([]);
    s.clock.advance(RETURN_MS - 2);
    expect(s.effective()).toBe("b");
    s.clock.advance(1);
    expect(s.effective()).toBe("a");
    expect(
      selectionChanges(s.authority)
        .slice(before)
        .filter((c) => c.returnedToLeftHost)
        .map((c) => [c.previousEffectiveHostId, c.effectiveHostId]),
    ).toEqual([["b", "a"]]);
    s.authority.dispose();
  });

  it("clears return proof when a malformed reattach retires its only session", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.answer("a");
    s.clock.advance(RETURN_MS - 1);
    const malformed = s.engine.allocateAttachSeq(WINDOW);
    expect(s.engine.refuseMalformedAttach(WINDOW, malformed)).toBe(true);
    const seq = s.engine.allocateAttachSeq(WINDOW);
    const reattached = s.engine.attach(WINDOW, {
      attachSeq: seq,
      callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      liveSessions: [
        { hostId: "b", sessionId: "b-1", transportKind: "remote-relay" },
      ],
    });
    if (!reattached.ok) throw new Error("reattach refused");
    s.engine.ingestEvidence(WINDOW, reattached.incarnationId, {
      kind: "session",
      hostId: "a",
      sessionId: "a-fresh",
      transition: "established",
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    s.clock.advance(1);
    expect(s.effective()).toBe("b");
    s.clock.advance(RETURN_MS - 1);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it("does not bank a departure while its host belongs to a team", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.elapseWithoutFiring(CEILING_MS);
    s.authority.fleet.publish(0, null, [
      { ...fleetHost("a", "remote"), teamOwned: true },
      fleetHost("b", "remote"),
    ]);
    expect(s.effective()).toBe("b");
    expect(s.engine.snapshot().awaitedHostIds).toEqual([]);
    s.answer("a");
    s.clock.advance(RETURN_MS - 1);
    s.authority.fleet.publish(0, null, [
      fleetHost("a", "remote"),
      fleetHost("b", "remote"),
    ]);
    s.clock.advance(1);
    expect(s.effective()).toBe("b");
    expect(s.engine.snapshot().awaitedHostIds).toEqual([]);
    s.authority.dispose();
  });

  it("retires departure credit when compatibility is lost", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    s.answer("a");
    s.clock.advance(1_000);
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "compat",
      hostId: "a",
      probedOnSessionId: "a-2",
      hostVersion: "1",
      verdict: "incompatible",
      incompatibility: {
        code: "old",
        hostVersion: "1",
        minSupportedVersion: "2",
        clientCompatibility: null,
      },
      at: s.clock.now(),
    });
    expect(s.engine.snapshot().awaitedHostIds).toEqual([]);
    s.clock.advance(RETURN_MS);
    s.engine.ingestEvidence(WINDOW, s.incarnationId, {
      kind: "compat",
      hostId: "a",
      probedOnSessionId: "a-2",
      hostVersion: "2",
      verdict: "compatible",
      incompatibility: null,
      at: s.clock.now(),
    });
    expect(s.effective()).toBe("b");
    s.authority.dispose();
  });

  it("preserves continuous proof when a replacement session precedes the old stop", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    const report = (e: SelectionEvidenceReport) =>
      s.engine.ingestEvidence(WINDOW, s.incarnationId, e);
    report({
      kind: "session",
      hostId: "a",
      sessionId: "old",
      transition: "established",
      transportKind: "remote-relay",
      hostInstanceId: "old-instance",
      at: s.clock.now(),
    });
    s.clock.advance(1_000);
    report({
      kind: "session",
      hostId: "a",
      sessionId: "new",
      transition: "established",
      transportKind: "remote-relay",
      hostInstanceId: "new-instance",
      at: s.clock.now(),
    });
    report({
      kind: "final-stop",
      hostId: "a",
      hostInstanceId: "old-instance",
      at: s.clock.now(),
    });
    s.clock.advance(RETURN_MS - 1_000);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it("does not let a stopped old session preserve proof after its replacement is lost", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    const send = (event: SelectionEvidenceReport) =>
      s.engine.ingestEvidence(WINDOW, s.incarnationId, event);
    const session = (
      id: string,
      instance: string,
      transition: "established" | "lost",
    ) =>
      send({
        kind: "session",
        hostId: "a",
        sessionId: id,
        hostInstanceId: instance,
        transition,
        transportKind: "remote-relay",
        at: s.clock.now(),
      });
    session("old", "old-instance", "established");
    s.clock.advance(1_000);
    session("new", "new-instance", "established");
    send({
      kind: "final-stop",
      hostId: "a",
      hostInstanceId: "old-instance",
      at: s.clock.now(),
    });
    s.clock.advance(9_000);
    session("new", "new-instance", "lost");
    const before = selectionChanges(s.authority).length;
    s.clock.advance(9_999);
    session("newer", "newer-instance", "established");
    s.clock.advance(1);
    expect(s.effective()).toBe("b");
    expect(
      selectionChanges(s.authority)
        .slice(before)
        .filter((change) => change.returnedToLeftHost),
    ).toEqual([]);
    s.clock.advance(RETURN_MS - 1);
    expect(s.effective()).toBe("a");
    expect(
      selectionChanges(s.authority)
        .slice(before)
        .filter((change) => change.returnedToLeftHost)
        .map((change) => [
          change.previousEffectiveHostId,
          change.effectiveHostId,
        ]),
    ).toEqual([["b", "a"]]);
    s.authority.dispose();
  });

  it("does not credit a stopped incarnation or a raw dial during final stop", () => {
    const s = scene({
      hostIds: ["a", "b"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    const report = (e: SelectionEvidenceReport) =>
      s.engine.ingestEvidence(WINDOW, s.incarnationId, e);
    report({
      kind: "session",
      hostId: "a",
      sessionId: "old",
      transition: "established",
      transportKind: "remote-relay",
      hostInstanceId: "old-instance",
      at: s.clock.now(),
    });
    s.clock.advance(1_000);
    report({
      kind: "final-stop",
      hostId: "a",
      hostInstanceId: "old-instance",
      at: s.clock.now(),
    });
    report({
      kind: "dial",
      hostId: "a",
      attemptId: "raw",
      outcome: "success",
      absentParkId: null,
      transportKind: "remote-relay",
      at: s.clock.now(),
    });
    s.clock.advance(18_000);
    report({
      kind: "session",
      hostId: "a",
      sessionId: "new",
      transition: "established",
      transportKind: "remote-relay",
      hostInstanceId: "new-instance",
      at: s.clock.now(),
    });
    s.clock.advance(1_000);
    expect(s.effective()).toBe("b");
    s.clock.advance(19_000);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it("chooses a ready fallback when a returning computer loses proof before the incumbent is gone", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.answer("c");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("b");
    s.answer("a");
    s.clock.advance(1_000);
    s.drop("a");
    expect(s.effective()).toBe("b");
    s.drop("b");
    s.refuse("b");
    expect(s.effective()).toBe("c");
    s.authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - return to a computer the app left", () => {
  it.each([
    {
      poolConfigured: true,
      // The serving peer follows its own rule: the ready computer that heads
      // the order the loss recorded, with no wait for the return window.
      servingWhileWaiting: computer("a"),
    },
    { poolConfigured: false, servingWhileWaiting: computer("b") },
  ])(
    "returns to the computer it left once it has answered for the return window (pool $poolConfigured)",
    ({ poolConfigured, servingWhileWaiting }) => {
      const s = scene({ hostIds: ["a", "b"], preferred: null, poolConfigured });
      s.answer("a");
      s.answer("b");
      expect(s.effective()).toBe("a");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      expect(s.effective()).toBe("b");
      expect(s.servingPeer()).toEqual(computer("b"));

      s.answer("a");
      s.clock.advance(RETURN_MS - 1);
      expect(s.effective()).toBe("b");
      expect(s.servingPeer()).toEqual(servingWhileWaiting);

      s.clock.advance(1);
      expect(s.effective()).toBe("a");
      expect(s.servingPeer()).toEqual(computer("a"));
      const returned = selectionChanges(s.authority).at(-1);
      expect(returned?.effectiveHostId).toBe("a");
      expect(returned?.previousEffectiveHostId).toBe("b");
      expect(returned?.cause).toBe("recovery");
      s.authority.dispose();
    },
  );

  it("walks back through a chain of computers it left, one return window each", () => {
    const s = scene({
      hostIds: ["a", "b", "c"],
      preferred: null,
      poolConfigured: false,
    });
    s.answer("a");
    s.answer("b");
    s.answer("c");
    expect(s.effective()).toBe("a");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("b");
    s.drop("b");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBe("c");

    s.answer("b");
    s.clock.advance(RETURN_MS - 1);
    expect(s.effective()).toBe("c");
    s.clock.advance(1);
    expect(s.effective()).toBe("b");

    s.answer("a");
    s.clock.advance(RETURN_MS - 1);
    expect(s.effective()).toBe("b");
    s.clock.advance(1);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it("returns to a computer left while nothing else could serve", () => {
    const s = scene({ hostIds: ["a"], preferred: null, poolConfigured: false });
    s.answer("a");
    expect(s.effective()).toBe("a");
    s.drop("a");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBeNull();

    s.authority.fleet.publish(0, null, [
      fleetHost("a", "remote"),
      fleetHost("b", "remote"),
    ]);
    s.answer("b");
    expect(s.effective()).toBe("b");
    s.answer("a");
    s.clock.advance(RETURN_MS - 1);
    expect(s.effective()).toBe("b");
    s.clock.advance(1);
    expect(s.effective()).toBe("a");
    s.authority.dispose();
  });

  it.each([
    { label: "the target", preferred: "a" },
    { label: "a computer left, with no target", preferred: null },
  ])(
    "$label: an answer that drops inside the window brings nobody back, and the next answer restarts the count",
    ({ preferred }) => {
      const s = scene({
        hostIds: ["a", "b"],
        preferred,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      expect(s.effective()).toBe("b");

      s.answer("a");
      s.clock.advance(10_000);
      s.drop("a");
      s.clock.advance(RETURN_MS);
      expect(s.effective()).toBe("b");
      s.clock.advance(TEN_MINUTES_MS);
      expect(s.effective()).toBe("b");

      s.answer("a");
      s.clock.advance(RETURN_MS - 1);
      expect(s.effective()).toBe("b");
      s.clock.advance(1);
      expect(s.effective()).toBe("a");
      s.authority.dispose();
    },
  );
});

type Order = readonly ("answer" | "wait" | "activate")[];

const ORDERS: readonly Order[] = [
  ["answer", "wait", "activate"],
  ["answer", "activate", "wait"],
  ["wait", "answer", "activate"],
  ["wait", "activate", "answer"],
  ["activate", "answer", "wait"],
  ["activate", "wait", "answer"],
];

describe("SelectionAuthorityEngineImpl - return and activation commute", () => {
  const activations = [
    { label: "an alive computer", activated: "c", alive: true, settles: "c" },
    {
      label: "a computer that is gone",
      activated: "c",
      alive: false,
      settles: "a",
    },
    {
      label: "the computer the app is on",
      activated: "b",
      alive: true,
      settles: "b",
    },
  ] as const;
  const cases = activations.flatMap((activation) =>
    ORDERS.map((order) => ({ ...activation, order })),
  );

  it.each(cases)(
    "activating $label, in order $order, settles on $settles",
    async ({ activated, alive, settles, order }) => {
      const s = scene({
        hostIds: ["a", "b", "c"],
        preferred: null,
        poolConfigured: false,
      });
      s.answer("a");
      s.answer("b");
      if (alive) s.answer("c");
      else s.refuse("c");
      s.drop("a");
      s.clock.advance(CEILING_MS);
      expect(s.effective()).toBe("b");

      for (const step of order) {
        if (step === "answer") s.answer("a");
        else if (step === "wait") s.clock.advance(RETURN_MS);
        else {
          const result = await s.engine.activate(
            WINDOW,
            s.incarnationId,
            activated,
          );
          expect(result.ok).toBe(true);
        }
      }
      s.clock.advance(RETURN_MS);
      expect(s.effective()).toBe(settles);
      s.authority.dispose();
    },
  );
});

describe("SelectionAuthorityEngineImpl - pool head and the awaited list", () => {
  it("moves the serving peer back from the pool only after the credited return window", () => {
    const s = scene({ hostIds: ["a"], preferred: null, poolConfigured: true });
    s.answer("a");
    expect(s.servingPeer()).toEqual(computer("a"));
    s.drop("a");
    s.clock.advance(CEILING_MS);
    expect(s.effective()).toBeNull();
    expect(s.servingPeer()).toEqual({ kind: "pool" });

    s.answer("a");
    s.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
    expect(s.servingPeer()).toEqual({ kind: "pool" });
    s.clock.advance(1);
    expect(s.servingPeer()).toEqual(computer("a"));
    s.authority.dispose();
  });

  it("does not await an offline computer the app never left", () => {
    const s = scene({
      hostIds: ["b", "c"],
      preferred: null,
      poolConfigured: true,
    });
    s.answer("b");
    s.answer("c");
    expect(s.effective()).toBe("b");
    s.drop("c");
    const before = selectionChanges(s.authority).length;

    s.refuse("c");

    const added = selectionChanges(s.authority).slice(before);
    expect(added).toHaveLength(0);
    expect(s.engine.snapshot().awaitedHostIds).toEqual([]);
    expect(s.effective()).toBe("b");
    expect(s.servingPeer()).toEqual(computer("b"));
    s.authority.dispose();
  });
});
