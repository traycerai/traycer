import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  SELECTION_AUTHORITY_CONTRACT_VERSION,
  type AuthorityIdentitySource,
  type HostFleetEntry,
  type HostLeaseSnapshot,
  type LiveSessionAnnouncement,
  type LocalHostEnsurePort,
  type LocalHostOutageSignal,
  type SelectionAttachRequest,
  type SelectionChange,
  type SelectionDialEvidence,
  type SelectionEvidenceReport,
  type SelectionIncompatibility,
  type ServingPeer,
  parseLeaseSnapshot,
  parseSelectionAttachResult,
  parseSelectionChange,
  parseSelectionEvidenceReport,
} from "../selection-authority-contract";
import {
  ATTACH_HANDOVER_CEILING_MS,
  COLD_START_LOCAL_RESTART_HOLD_CEILING_MS,
  CONFIRMED_DEATH_REFUSAL_STREAK,
  EFFECTIVE_HOST_POST_SESSION_CEILING_MS,
  SESSION_ORDINAL_WINDOW,
  FAILOVER_CANDIDATE_STABILITY_MS,
  HOST_STARTING_BUDGET_MS,
  LOCAL_ENSURE_RETRY_COOLDOWN_MS,
  LOCAL_ENSURE_IN_FLIGHT_CEILING_MS,
  LOCAL_EXPECTED_OUTAGE_CEILING_MS,
  RESTART_INTENT_EPISODE_MS,
  RETURN_TO_TARGET_STABILITY_MS,
  SelectionAuthorityEngineImpl,
  createIncrementingIncarnationIds,
  isUsableForSelection,
  silentAuthorityLog,
} from "../selection-authority-engine";
import { SelectionEvidenceKernel } from "../selection-evidence-kernel";
import {
  InMemoryAuthorityIdentitySource,
  InMemoryHostFleetSource,
  createInProcessSelectionAuthorityClient,
  inertLocalHostOutageSignal,
  unavailableLocalHostEnsurePort,
} from "../in-process-selection-authority";
import {
  createFakeAuthorityClock,
  createRecordingAuthorityLog,
  createTestAuthority,
  fleetHost,
  findLease,
  recordEngineEvents,
  routedHost,
  type FakeAuthorityClock,
  type RecordedAuthorityLog,
  type RecordedEngineEvent,
  type RecordingAuthorityLog,
  type TestAuthority,
} from "./selection-authority-harness";

// ---------------------------------------------------------------- builders

function attachRequest(
  seq: number,
  liveSessions: readonly LiveSessionAnnouncement[],
): SelectionAttachRequest {
  return {
    attachSeq: seq,
    callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
    liveSessions,
  };
}

function liveSession(
  hostId: string,
  sessionId: string,
): LiveSessionAnnouncement {
  return { hostId, sessionId, transportKind: "remote-relay" };
}

function dialOutcome(
  hostId: string,
  attemptId: string,
  outcome: "success" | "timeout" | "indeterminate",
  at: number,
): SelectionEvidenceReport {
  return {
    kind: "dial",
    hostId,
    attemptId,
    outcome,
    absentParkId: null,
    transportKind: "remote-relay",
    at,
  };
}

function dialRefusal(
  hostId: string,
  attemptId: string,
  at: number,
): SelectionDialEvidence {
  return {
    kind: "dial",
    hostId,
    attemptId,
    outcome: "confirmed-refusal",
    absentParkId: null,
    transportKind: "remote-relay",
    at,
  };
}

/**
 * A refusal the relay gave by saying it holds no leg for the host, on the
 * parked connection `parkId`.
 */
function hostAbsentRefusal(
  hostId: string,
  attemptId: string,
  parkId: string,
  at: number,
): SelectionEvidenceReport {
  return { ...dialRefusal(hostId, attemptId, at), absentParkId: parkId };
}

/** The parked relay connection `parkId` is gone. */
function absenceEnded(
  hostId: string,
  parkId: string,
  at: number,
): SelectionEvidenceReport {
  return {
    kind: "host-absence-ended",
    hostId,
    parkId,
    transportKind: "remote-relay",
    at,
  };
}

function sessionEvidence(
  hostId: string,
  sessionId: string,
  transition: "established" | "lost",
  at: number,
): Extract<SelectionEvidenceReport, { kind: "session" }> {
  return {
    kind: "session",
    hostId,
    sessionId,
    transition,
    transportKind: "remote-relay",
    at,
  };
}

function compatCompatible(
  hostId: string,
  probedOnSessionId: string | null,
): SelectionEvidenceReport {
  return {
    kind: "compat",
    hostId,
    probedOnSessionId,
    hostVersion: null,
    verdict: "compatible",
    incompatibility: null,
    at: 0,
  };
}

function compatIncompatible(
  hostId: string,
  probedOnSessionId: string | null,
  detail: SelectionIncompatibility,
): SelectionEvidenceReport {
  return {
    kind: "compat",
    hostId,
    probedOnSessionId,
    hostVersion: null,
    verdict: "incompatible",
    incompatibility: detail,
    at: 0,
  };
}

function restartIntent(
  hostId: string,
  tombstoneId: string,
  expiresAt: number | null,
  at: number,
): SelectionEvidenceReport {
  return { kind: "restart-intent", hostId, tombstoneId, expiresAt, at };
}

const INCOMPAT_DETAIL: SelectionIncompatibility = {
  code: "protocol-major-behind",
  hostVersion: "1.0.0",
  minSupportedVersion: "2.0.0",
  clientCompatibility: null,
};

const EMPTY_FLEET_SEED = {
  identityGeneration: 0,
  localHostId: null,
  hosts: [],
};

/**
 * The default ensure port fails. A test with a provisionable local host
 * needs a successful ensure to keep its lease usable after startup.
 */
function readyLocalHostEnsurePort(): LocalHostEnsurePort {
  return { ensureReady: () => Promise.resolve({ ok: true }) };
}

/**
 * A local `ensure` port whose promise NEVER settles - a hung provisioning
 * lane. A pending ensure can make a host usable as `connecting` without
 * proving it is alive. The engine must enforce its own outage ceiling.
 */
function neverResolvingLocalHostEnsurePort(): LocalHostEnsurePort {
  return { ensureReady: () => new Promise(() => undefined) };
}

/** The serving peers after `from`, each repeat collapsed. */
function servingTrace(
  events: readonly RecordedEngineEvent[],
  from: number,
): string[] {
  const trace: string[] = [];
  for (const event of events.slice(from)) {
    if (event.kind !== "selection") continue;
    const peer = event.change.servingPeer;
    const label =
      peer === null ? "none" : peer.kind === "pool" ? "pool" : peer.hostId;
    if (trace[trace.length - 1] !== label) trace.push(label);
  }
  return trace;
}

function establish(
  authority: Pick<TestAuthority, "engine" | "clock">,
  incarnation: string,
  hostId: string,
  sessionId: string,
): void {
  authority.engine.ingestEvidence("window", incarnation, {
    ...sessionEvidence(hostId, sessionId, "established", authority.clock.now()),
    hostInstanceId: sessionId,
  });
}

function poolOpen(
  authority: Pick<TestAuthority, "engine" | "clock">,
  incarnation: string,
): void {
  authority.engine.ingestEvidence(
    "window",
    incarnation,
    sessionEvidence("pool", "pool", "established", authority.clock.now()),
  );
}

// -------------------------------------------------------------------- tests

describe("SelectionAuthorityEngineImpl - attach fence", () => {
  it("allocateAttachSeq advances the supersession fence: an earlier issued seq is superseded and state-neutral", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: EMPTY_FLEET_SEED,
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;

    const seq1 = engine.allocateAttachSeq("R1");
    const seq2 = engine.allocateAttachSeq("R1");
    const revisionBefore = engine.snapshot().revision;

    const staleResult = engine.attach("R1", attachRequest(seq1, []));
    expect(staleResult).toEqual({ ok: false, kind: "superseded" });
    expect(engine.snapshot().revision).toBe(revisionBefore);

    const freshResult = engine.attach("R1", attachRequest(seq2, []));
    expect(freshResult.ok).toBe(true);

    authority.dispose();
  });

  it("attach-once: a second attach with the same seq is superseded", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: EMPTY_FLEET_SEED,
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;

    const seq = engine.allocateAttachSeq("R1");
    const first = engine.attach("R1", attachRequest(seq, []));
    expect(first.ok).toBe(true);

    const second = engine.attach("R1", attachRequest(seq, []));
    expect(second).toEqual({ ok: false, kind: "superseded" });

    authority.dispose();
  });

  it("version mismatch retires the previous attachment and consumes the seq; a replay of the same seq is superseded", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;

    const seq1 = engine.allocateAttachSeq("R1");
    const attach1 = engine.attach(
      "R1",
      attachRequest(seq1, [liveSession("H", "s1")]),
    );
    expect(attach1.ok).toBe(true);
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    const seq2 = engine.allocateAttachSeq("R1");
    const mismatch = engine.attach("R1", {
      attachSeq: seq2,
      callerContractVersion: 1,
      liveSessions: [],
    });
    expect(mismatch).toEqual({
      ok: false,
      kind: "version-mismatch",
      authorityVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      callerVersion: 1,
    });
    // The previous attachment (seq1's live session) is retired atomically.
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("ready");

    const replay = engine.attach("R1", attachRequest(seq2, []));
    expect(replay).toEqual({ ok: false, kind: "superseded" });

    authority.dispose();
  });

  it("refuseMalformedAttach claims the latest-unconsumed seq and retires the previous attachment; a stale or already-consumed seq is state-neutral", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;

    const seq1 = engine.allocateAttachSeq("R1");
    const attach1 = engine.attach(
      "R1",
      attachRequest(seq1, [liveSession("H", "s1")]),
    );
    expect(attach1.ok).toBe(true);

    const seq2 = engine.allocateAttachSeq("R1");
    const revisionBefore = engine.snapshot().revision;

    // seq1 is stale now: state-neutral.
    const staleClaim = engine.refuseMalformedAttach("R1", seq1);
    expect(staleClaim).toBe(false);
    expect(engine.snapshot().revision).toBe(revisionBefore);
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    // seq2 is the latest unconsumed issuance: claims and retires the live attachment.
    const freshClaim = engine.refuseMalformedAttach("R1", seq2);
    expect(freshClaim).toBe(true);
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("ready");

    // seq2 is now consumed: a replay is state-neutral.
    const revisionAfterClaim = engine.snapshot().revision;
    const replayClaim = engine.refuseMalformedAttach("R1", seq2);
    expect(replayClaim).toBe(false);
    expect(engine.snapshot().revision).toBe(revisionAfterClaim);

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - SEAM: late attach and handover races", () => {
  it("a late-attaching window receives the full current snapshot, including a host that already died", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, events } = authority;

    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    if (!attachA.ok) throw new Error("expected attach A to succeed");
    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
      engine.ingestEvidence(
        "A",
        attachA.incarnationId,
        dialRefusal("H", `attempt-${i}`, i),
      );
    }
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");

    const seqB = engine.allocateAttachSeq("B");
    const attachB = engine.attach("B", attachRequest(seqB, []));
    if (!attachB.ok) throw new Error("expected attach B to succeed");
    expect(findLease(attachB.snapshot.leases, "H")?.status).toBe("dead");
    const maxEventRevision = Math.max(...events.map((event) => event.revision));
    expect(attachB.snapshot.revision).toBe(maxEventRevision);

    authority.dispose();
  });

  it("a stale attach retried after replacement is superseded while the surviving instance's session stays counted", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;

    const seqA1 = engine.allocateAttachSeq("A");
    const attachA1 = engine.attach(
      "A",
      attachRequest(seqA1, [liveSession("H", "sA")]),
    );
    expect(attachA1.ok).toBe(true);
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    // A new load allocates but nobody has attached with it yet.
    engine.allocateAttachSeq("A");

    // The OLD instance retries its now-superseded seq.
    const retry = engine.attach("A", attachRequest(seqA1, []));
    expect(retry).toEqual({ ok: false, kind: "superseded" });
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    authority.dispose();
  });

  it("attach with surviving sockets never opens an empty-session window that concurrent refusals could count against", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, events } = authority;

    const seqA = engine.allocateAttachSeq("A");
    engine.attach("A", attachRequest(seqA, [liveSession("H", "sA")]));
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    // A new load re-attaches announcing the same live session.
    const seqA2 = engine.allocateAttachSeq("A");
    const attachA2 = engine.attach(
      "A",
      attachRequest(seqA2, [liveSession("H", "sA")]),
    );
    if (!attachA2.ok) throw new Error("expected re-attach to succeed");
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    for (let i = 0; i < 3; i += 1) {
      engine.ingestEvidence(
        "A",
        attachA2.incarnationId,
        dialRefusal("H", `refusal-${i}`, i),
      );
    }
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    // No emitted leases event ever showed H as anything but ready.
    for (const event of events) {
      if (event.kind !== "leases") continue;
      const lease = findLease(event.leases, "H");
      if (lease === undefined) continue;
      expect(lease.status).toBe("ready");
    }

    authority.dispose();
  });

  it("an issued generation that NEVER claims retires the held attachment at the handover ceiling - its stale inventory stops suppressing death", () => {
    // Codex #1243 (engine): a reload's preload allocates, then the renderer's
    // bootstrap fails while the process stays alive - no render-process-gone,
    // no window destruction, no claim. Before this bound, window A's retired
    // document kept H `ready` in every window for as long as the app lived.
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;

    const seqA = engine.allocateAttachSeq("A");
    engine.attach("A", attachRequest(seqA, [liveSession("H", "sA")]));
    const seqB = engine.allocateAttachSeq("B");
    const attachB = engine.attach("B", attachRequest(seqB, []));
    if (!attachB.ok) throw new Error("expected attach B to succeed");

    // A reloads: a new generation is issued, and nobody ever claims it.
    engine.allocateAttachSeq("A");

    // Inside the ceiling the handover is still open: A's held session keeps
    // suppressing B's refusals (the no-empty-session-window guarantee).
    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
      engine.ingestEvidence(
        "B",
        attachB.incarnationId,
        dialRefusal("H", `early-${i}`, i),
      );
    }
    clock.advance(ATTACH_HANDOVER_CEILING_MS - 1);
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    // At the ceiling the held attachment is retired as a detach would be.
    clock.advance(1);
    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
      engine.ingestEvidence(
        "B",
        attachB.incarnationId,
        dialRefusal("H", `late-${i}`, 100 + i),
      );
    }
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");

    authority.dispose();
  });

  it("a claim landing inside the ceiling cancels it: the NEW inventory is not retired when the timer would have fired", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;

    const seqA = engine.allocateAttachSeq("A");
    engine.attach("A", attachRequest(seqA, [liveSession("H", "sA")]));
    const seqB = engine.allocateAttachSeq("B");
    const attachB = engine.attach("B", attachRequest(seqB, []));
    if (!attachB.ok) throw new Error("expected attach B to succeed");

    // The ordinary reload: issued, then claimed well inside the ceiling with
    // the surviving session re-announced.
    const seqA2 = engine.allocateAttachSeq("A");
    clock.advance(1_000);
    const attachA2 = engine.attach(
      "A",
      attachRequest(seqA2, [liveSession("H", "sA")]),
    );
    expect(attachA2.ok).toBe(true);
    expect(clock.pendingTimerCount()).toBe(0);

    // Past where the ceiling would have fired, A2's inventory still counts.
    clock.advance(ATTACH_HANDOVER_CEILING_MS);
    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
      engine.ingestEvidence(
        "B",
        attachB.incarnationId,
        dialRefusal("H", `refusal-${i}`, i),
      );
    }
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    authority.dispose();
  });

  it("a hard detach during the handover ends the HANDOVER ceiling with it, and arms the CORPSE ceiling for the sessions it dropped", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;

    const seqA = engine.allocateAttachSeq("A");
    engine.attach("A", attachRequest(seqA, [liveSession("H", "sA")]));
    engine.allocateAttachSeq("A");
    expect(clock.pendingTimerCount()).toBe(1);
    expect(engine.snapshot().effectiveHostId).toBe("H");

    // The hard detach: `render-process-gone`, no `sessionLost` ever sent. The
    // handover ceiling dies with the attachment (its whole reason to exist is
    // gone). The ONE timer left is the corpse ceiling for H, armed because the
    // effective host just lost its only session without anyone saying so -
    // the authority-owned exit that used to exist only on the `lost`
    // transition, leaving H at a usable `connecting` for ever after a hard
    // detach unless the redial lane happened to accumulate refusals.
    engine.reporterDetached("A");
    expect(clock.pendingTimerCount()).toBe(1);
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("connecting");
    clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - death aggregation", () => {
  it("a final-stop closes only its host instance, ignores its late proof, and lets a live replacement recover", () => {
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock: createFakeAuthorityClock(0),
    });
    const { engine } = authority;
    const attachA = engine.attach(
      "A",
      attachRequest(engine.allocateAttachSeq("A"), []),
    );
    const attachB = engine.attach(
      "B",
      attachRequest(engine.allocateAttachSeq("B"), []),
    );
    if (!attachA.ok || !attachB.ok)
      throw new Error("expected both windows to attach");

    const ingest = (
      windowId: string,
      incarnationId: string,
      raw: unknown,
    ): void => {
      const report = parseSelectionEvidenceReport(raw);
      expect(report).toEqual(raw);
      if (report === null) throw new Error("expected evidence to parse");
      engine.ingestEvidence(windowId, incarnationId, report);
    };
    const oldInstance = "instance-old";

    ingest("A", attachA.incarnationId, {
      kind: "session",
      hostId: "H",
      sessionId: "old-session-a",
      transition: "established",
      transportKind: "local-ws",
      hostInstanceId: oldInstance,
      at: 1,
    });
    ingest("B", attachB.incarnationId, {
      kind: "session",
      hostId: "H",
      sessionId: "old-session-b",
      transition: "established",
      transportKind: "remote-relay",
      hostInstanceId: oldInstance,
      at: 2,
    });
    ingest("B", attachB.incarnationId, {
      kind: "session",
      hostId: "H",
      sessionId: "delayed-old-session",
      transition: "established",
      transportKind: "remote-relay",
      hostInstanceId: "instance-delayed-old",
      at: 2.5,
    });
    ingest("B", attachB.incarnationId, {
      kind: "session",
      hostId: "H",
      sessionId: "delayed-old-session",
      transition: "lost",
      transportKind: "remote-relay",
      at: 2.75,
    });
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    // A normal socket loss may arrive before the host's final notice. The
    // notice remains authoritative for every connection owned by this UUID.
    ingest("A", attachA.incarnationId, {
      kind: "session",
      hostId: "H",
      sessionId: "old-session-a",
      transition: "lost",
      transportKind: "local-ws",
      at: 3,
    });
    ingest("A", attachA.incarnationId, {
      kind: "final-stop",
      hostId: "H",
      hostInstanceId: oldInstance,
      at: 4,
    });
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");

    // The second old connection can deliver a duplicate notice, and a
    // delayed ready edge from that same process cannot undo its terminal fact.
    ingest("B", attachB.incarnationId, {
      kind: "final-stop",
      hostId: "H",
      hostInstanceId: oldInstance,
      at: 5,
    });
    ingest("B", attachB.incarnationId, {
      kind: "session",
      hostId: "H",
      sessionId: "old-session-late",
      transition: "established",
      transportKind: "remote-relay",
      hostInstanceId: oldInstance,
      at: 6,
    });
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");

    // A different process instance is fresh proof. Its session wins even if
    // the first final frame from another old instance arrives afterwards.
    ingest("A", attachA.incarnationId, {
      kind: "session",
      hostId: "H",
      sessionId: "replacement-session",
      transition: "established",
      transportKind: "local-ws",
      hostInstanceId: "instance-new",
      at: 7,
    });
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");
    ingest("B", attachB.incarnationId, {
      kind: "final-stop",
      hostId: "H",
      hostInstanceId: "instance-delayed-old",
      at: 8,
    });
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");
    ingest("B", attachB.incarnationId, {
      kind: "final-stop",
      hostId: "H",
      hostInstanceId: oldInstance,
      at: 9,
    });
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    authority.dispose();
  });

  it("a delayed dial proof cannot displace the authenticated instance whose final-stop arrives after its last session", () => {
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock: createFakeAuthorityClock(0),
    });
    const { engine } = authority;
    const attachA = engine.attach(
      "A",
      attachRequest(engine.allocateAttachSeq("A"), []),
    );
    const attachB = engine.attach(
      "B",
      attachRequest(engine.allocateAttachSeq("B"), []),
    );
    if (!attachA.ok || !attachB.ok)
      throw new Error("expected both windows to attach");

    const ingest = (
      windowId: string,
      incarnationId: string,
      raw: unknown,
    ): void => {
      const report = parseSelectionEvidenceReport(raw);
      expect(report).toEqual(raw);
      if (report === null) throw new Error("expected evidence to parse");
      engine.ingestEvidence(windowId, incarnationId, report);
    };

    ingest("B", attachB.incarnationId, {
      kind: "session",
      hostId: "H",
      sessionId: "instance-b-session",
      transition: "established",
      transportKind: "remote-relay",
      hostInstanceId: "instance-b",
      at: 1,
    });
    // This was an older dial from A whose success reached the authority after
    // B's authenticated OPEN_ACK had already established the current process.
    ingest("A", attachA.incarnationId, {
      kind: "dial",
      hostId: "H",
      attemptId: "delayed-instance-a-dial",
      absentParkId: null,
      outcome: "success",
      transportKind: "remote-relay",
      hostInstanceId: "instance-a",
      at: 2,
    });
    ingest("B", attachB.incarnationId, {
      kind: "session",
      hostId: "H",
      sessionId: "instance-b-session",
      transition: "lost",
      transportKind: "remote-relay",
      at: 3,
    });
    ingest("B", attachB.incarnationId, {
      kind: "final-stop",
      hostId: "H",
      hostInstanceId: "instance-b",
      at: 4,
    });

    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");
    authority.dispose();
  });

  it.each([true, false])(
    "unscoped raw evidence cannot revive a final-stopped host (opened before stop: %s)",
    (rawBeforeStop) => {
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: null,
          hosts: [fleetHost("H", "remote")],
        },
        initialIdentityKey: "acct-1",
        clock: createFakeAuthorityClock(0),
      });
      const { engine } = authority;
      const attach = engine.attach(
        "A",
        attachRequest(engine.allocateAttachSeq("A"), []),
      );
      if (!attach.ok) throw new Error("expected the window to attach");

      const ingest = (raw: unknown): void => {
        const report = parseSelectionEvidenceReport(raw);
        expect(report).not.toBeNull();
        if (report === null) throw new Error("expected evidence to parse");
        engine.ingestEvidence("A", attach.incarnationId, report);
      };

      ingest({
        kind: "session",
        hostId: "H",
        sessionId: "instance-a-session",
        transition: "established",
        transportKind: "remote-relay",
        hostInstanceId: "instance-a",
        at: 1,
      });
      const publishRawEvidence = () => {
        ingest({
          kind: "dial",
          hostId: "H",
          attemptId: "unscoped-raw-dial",
          outcome: "success",
          transportKind: "local-ws",
          at: 3,
        });
        ingest({
          kind: "session",
          hostId: "H",
          sessionId: "unscoped-raw-session",
          transition: "established",
          transportKind: "local-ws",
          at: 4,
        });
      };
      if (rawBeforeStop) publishRawEvidence();
      ingest({
        kind: "final-stop",
        hostId: "H",
        hostInstanceId: "instance-a",
        at: 2,
      });
      expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");

      if (!rawBeforeStop) {
        publishRawEvidence();
        expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");
      }
      ingest({
        kind: "session",
        hostId: "H",
        sessionId: "unscoped-raw-session",
        transition: "lost",
        transportKind: "local-ws",
        at: 5,
      });
      expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");

      // A present null is the authenticated OPEN_ACK shape from an older host
      // that predates process instance IDs; absent metadata above is unscoped.
      ingest({
        kind: "session",
        hostId: "H",
        sessionId: "legacy-authenticated-replacement",
        transition: "established",
        transportKind: "remote-relay",
        hostInstanceId: null,
        at: 6,
      });
      expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

      authority.dispose();
    },
  );

  it("SEAM: two windows contributing one refusal each is the same evidence as one window contributing two", () => {
    const clock = createFakeAuthorityClock(0);
    const twoWindow = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const seqA = twoWindow.engine.allocateAttachSeq("A");
    const attachA = twoWindow.engine.attach("A", attachRequest(seqA, []));
    const seqB = twoWindow.engine.allocateAttachSeq("B");
    const attachB = twoWindow.engine.attach("B", attachRequest(seqB, []));
    if (!attachA.ok || !attachB.ok)
      throw new Error("expected both attaches to succeed");

    twoWindow.engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      dialRefusal("H", "a1", 0),
    );
    twoWindow.engine.ingestEvidence(
      "B",
      attachB.incarnationId,
      dialRefusal("H", "b1", 0),
    );
    expect(findLease(twoWindow.engine.snapshot().leases, "H")?.status).not.toBe(
      "dead",
    );

    twoWindow.engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      dialRefusal("H", "a2", 0),
    );
    expect(findLease(twoWindow.engine.snapshot().leases, "H")?.status).toBe(
      "dead",
    );
    twoWindow.dispose();

    const oneWindow = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock: createFakeAuthorityClock(0),
    });
    const seqC = oneWindow.engine.allocateAttachSeq("C");
    const attachC = oneWindow.engine.attach("C", attachRequest(seqC, []));
    if (!attachC.ok) throw new Error("expected attach to succeed");
    oneWindow.engine.ingestEvidence(
      "C",
      attachC.incarnationId,
      dialRefusal("H", "c1", 0),
    );
    expect(findLease(oneWindow.engine.snapshot().leases, "H")?.status).not.toBe(
      "dead",
    );
    oneWindow.engine.ingestEvidence(
      "C",
      attachC.incarnationId,
      dialRefusal("H", "c2", 0),
    );
    expect(findLease(oneWindow.engine.snapshot().leases, "H")?.status).not.toBe(
      "dead",
    );
    oneWindow.engine.ingestEvidence(
      "C",
      attachC.incarnationId,
      dialRefusal("H", "c3", 0),
    );
    expect(findLease(oneWindow.engine.snapshot().leases, "H")?.status).toBe(
      "dead",
    );
    oneWindow.dispose();
  });

  it("dial dedup counts the same attemptId once per incarnation, and again from a different incarnation", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;

    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    if (!attachA.ok) throw new Error("expected attach to succeed");
    for (let i = 0; i < 5; i += 1) {
      engine.ingestEvidence(
        "A",
        attachA.incarnationId,
        dialRefusal("H", "dup", i),
      );
    }
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("dead");

    const seqA2 = engine.allocateAttachSeq("A");
    const attachA2 = engine.attach("A", attachRequest(seqA2, []));
    if (!attachA2.ok) throw new Error("expected re-attach to succeed");
    engine.ingestEvidence(
      "A",
      attachA2.incarnationId,
      dialRefusal("H", "dup", 0),
    );
    engine.ingestEvidence(
      "A",
      attachA2.incarnationId,
      dialRefusal("H", "other", 0),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");

    authority.dispose();
  });

  it("success clears the refusal streak; indeterminate never advances it", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;

    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    if (!attachA.ok) throw new Error("expected attach to succeed");

    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      dialRefusal("H", "r1", 0),
    );
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      dialRefusal("H", "r2", 0),
    );
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      dialOutcome("H", "success-1", "success", 0),
    );

    for (let i = 0; i < 10; i += 1) {
      engine.ingestEvidence(
        "A",
        attachA.incarnationId,
        dialOutcome("H", `indeterminate-${i}`, "indeterminate", 0),
      );
    }
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("connecting");

    authority.dispose();
  });

  it("a live session suppresses refusal accumulation; the streak reaches death normally once the session is lost", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;

    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach(
      "A",
      attachRequest(seqA, [liveSession("H", "s1")]),
    );
    if (!attachA.ok) throw new Error("expected attach to succeed");
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    for (let i = 0; i < 5; i += 1) {
      engine.ingestEvidence(
        "A",
        attachA.incarnationId,
        dialRefusal("H", `suppressed-${i}`, i),
      );
    }
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "s1", "lost", 0),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("connecting");

    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      dialRefusal("H", "fresh-1", 0),
    );
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      dialRefusal("H", "fresh-2", 0),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("dead");
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      dialRefusal("H", "fresh-3", 0),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");

    authority.dispose();
  });

  it("keeps refusal decisions identical when only the admitted connection was lost", () => {
    function run(admittedLoss: unknown) {
      const clock = createFakeAuthorityClock(0);
      const log = createRecordingAuthorityLog();
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: null,
          hosts: [fleetHost("H", "remote")],
        },
        initialIdentityKey: "acct",
        clock,
        log,
      });
      const { engine } = authority;
      const a = attachReporter(engine, "A");
      const loss = parseSelectionEvidenceReport({
        ...dialRefusal("H", "old", 0),
        admittedLoss,
      });
      if (!loss) throw new Error("expected a refusal");
      const decisions: unknown[] = [];
      function record() {
        const {
          leases,
          targetHostId,
          effectiveHostId,
          servingPeer,
          editorRecoveries,
        } = engine.snapshot();
        decisions.push({
          targetHostId,
          effectiveHostId,
          servingPeer,
          editorRecoveries,
          statuses: leases.map((l) => [l.hostId, l.status, l.dead?.reason]),
        });
      }
      for (const report of [
        sessionEvidence("H", "live", "established", 0),
        sessionEvidence("H", "live", "lost", 0),
        loss,
        { ...dialRefusal("H", "blocked", 1), beforeRelayOpen: true as const },
      ]) {
        engine.ingestEvidence("A", a, report);
        record();
      }
      clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
      record();
      const dead = findLease(engine.snapshot().leases, "H")?.dead;
      engine.ingestEvidence(
        "A",
        a,
        dialOutcome("H", "silent", "timeout", clock.now()),
      );
      record();
      expect(findLease(engine.snapshot().leases, "H")?.dead).toEqual({
        reason: "offline",
      });
      authority.dispose();
      return {
        dead,
        decisions,
        dispositions: log.records.map(({ detail }) => [
          detail["disposition"],
          detail["refusalStreak"],
        ]),
      };
    }
    const legacy = run(undefined);
    expect(legacy.dead).toEqual({ reason: "offline" });
    expect(run("true")).toEqual(legacy);
    expect(run(true)).toEqual({
      ...legacy,
      dead: { reason: "offline", relayReached: false },
    });
  });

  it("keeps an explicit stop and a park separate from another computer's blocked dials, including across attach and account change", () => {
    const hosts = [fleetHost("H", "remote"), fleetHost("B", "remote")];
    const authority = createTestAuthority({
      initialFleet: { identityGeneration: 0, localHostId: null, hosts },
      initialIdentityKey: "acct",
      clock: createFakeAuthorityClock(0),
    });
    const { engine, fleet, identity } = authority;
    const a = attachReporter(engine, "A");
    const report = (r: SelectionEvidenceReport) =>
      engine.ingestEvidence("A", a, r);
    const dead = (id: string) => findLease(engine.snapshot().leases, id)?.dead;
    const blocked = { reason: "offline", relayReached: false };
    report({
      ...sessionEvidence("H", "s1", "established", 0),
      hostInstanceId: "first",
    });
    report({ kind: "final-stop", hostId: "H", hostInstanceId: "first", at: 0 });
    for (const hostId of ["H", "B"]) {
      for (let i = 0; i < 3; i++) {
        report({
          ...dialRefusal(hostId, hostId + i, i),
          beforeRelayOpen: true,
        });
      }
    }
    expect(dead("H")).toEqual({ reason: "offline" });
    const attached = parseSelectionAttachResult(
      engine.attach("C", attachRequest(engine.allocateAttachSeq("C"), [])),
    );
    expect(
      attached?.ok && findLease(attached.snapshot.leases, "B")?.dead,
    ).toEqual(blocked);
    const lease = { hostId: "B", status: "dead", dead: { reason: "offline" } };
    expect(
      parseLeaseSnapshot({
        ...lease,
        dead: { ...lease.dead, relayReached: "false" },
      }),
    ).toEqual(lease);
    report(hostAbsentRefusal("B", "park", "p", 4));
    expect(dead("B")).toEqual({ reason: "offline" });
    report({ ...dialRefusal("B", "later", 5), beforeRelayOpen: true });
    expect(dead("B")).toEqual({ reason: "offline" });
    fleet.publish(1, null, hosts);
    identity.set("new");
    const b = attachReporter(engine, "new");
    for (let i = 0; i < 3; i++)
      engine.ingestEvidence("new", b, {
        ...dialRefusal("B", "new" + i, i),
        beforeRelayOpen: true,
      });
    expect(dead("B")).toEqual(blocked);
    engine.ingestEvidence("new", b, {
      kind: "final-stop",
      hostId: "B",
      hostInstanceId: "last",
      at: 6,
    });
    expect(dead("B")).toEqual({ reason: "offline" });
    authority.dispose();
  });

  it.each([false, true])(
    "shares pre-open dial evidence across windows with a previous session = %s",
    (previous) => {
      const clock = createFakeAuthorityClock(0);
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: null,
          hosts: [fleetHost("H", "remote")],
        },
        initialIdentityKey: "acct-1",
        clock,
      });
      const { engine } = authority;
      const a = attachReporter(engine, "A");
      const b = attachReporter(engine, "B");
      if (previous) {
        engine.ingestEvidence(
          "B",
          b,
          sessionEvidence("H", "s1", "established", 0),
        );
        engine.ingestEvidence("B", b, sessionEvidence("H", "s1", "lost", 0));
      }
      for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
        engine.ingestEvidence("A", a, {
          ...dialRefusal("H", `fail-${i}`, i),
          beforeRelayOpen: true,
        });
        if (i < 2)
          expect(findLease(engine.snapshot().leases, "H")?.dead).toBeNull();
      }
      const status = () => findLease(engine.snapshot().leases, "H")?.status;
      if (previous) {
        clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS - 1);
        expect(status()).toBe("connecting");
        clock.advance(1);
      }
      expect(findLease(engine.snapshot().leases, "H")?.dead).toEqual({
        reason: "offline",
        relayReached: false,
      });
      engine.ingestEvidence(
        "A",
        a,
        sessionEvidence("H", "s2", "established", clock.now()),
      );
      expect(status()).toBe("ready");
      authority.dispose();
    },
  );

  it("keeps a sibling editor's original deadline when the local outage outlasts authentication", async () => {
    const clock = createFakeAuthorityClock(0);
    const listeners = new Set<(value: boolean) => void>();
    let outage = false;
    const setOutage = (value: boolean) => {
      outage = value;
      for (const listener of listeners) listener(value);
    };
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "H",
        hosts: [fleetHost("H", "local")],
      },
      initialIdentityKey: "acct-1",
      localHostEnsure: readyLocalHostEnsurePort(),
      localHostOutage: {
        inExpectedOutage: () => outage,
        onChanged: (listener) => {
          listeners.add(listener);
          return { dispose: () => listeners.delete(listener) };
        },
      },
      clock,
    });
    await Promise.resolve();
    const { engine } = authority;
    const a = attachReporter(engine, "A");
    const b = attachReporter(engine, "B");
    const lease = () => findLease(engine.snapshot().leases, "H")?.status;
    const deadline = EFFECTIVE_HOST_POST_SESSION_CEILING_MS;
    const expected = [{ hostId: "H", deadline }];
    engine.ingestEvidence("A", a, {
      ...sessionEvidence("H", "s1", "established", clock.now()),
      hostInstanceId: "first",
      transportKind: "local-ws",
    });
    expect(lease()).toBe("ready");
    setOutage(true);
    engine.ingestEvidence(
      "A",
      a,
      sessionEvidence("H", "s1", "lost", clock.now()),
    );
    expect(engine.snapshot().editorRecoveries).toEqual(expected);
    clock.advance(12_000);
    engine.ingestEvidence("B", b, {
      ...sessionEvidence("H", "s2", "established", clock.now()),
      hostInstanceId: "second",
      transportKind: "local-ws",
    });
    expect(lease()).toBe("restarting-expected");
    expect(engine.snapshot().editorRecoveries).toEqual(expected);
    setOutage(false);
    expect(lease()).toBe("ready");
    clock.advance(deadline - clock.now() - 1);
    expect(engine.snapshot().editorRecoveries).toEqual(expected);
    clock.advance(1);
    expect(engine.snapshot().editorRecoveries).toBeUndefined();
    expect(lease()).toBe("ready");
    authority.dispose();
  });

  it("keeps an offline process in the open session's return window until the original deadline", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "H",
        hosts: [fleetHost("H", "local")],
      },
      initialIdentityKey: "acct-1",
      clock,
      poolConfigured: true,
    });
    const { engine } = authority;
    const a = attachReporter(engine, "A");
    const recovering = () =>
      parseSelectionChange({
        ...engine.snapshot(),
        previousEffectiveHostId: null,
      })?.editorRecoveries?.map((entry) => entry.hostId) ?? [];
    expect(recovering()).toEqual([]);
    engine.ingestEvidence("A", a, {
      ...sessionEvidence("H", "session", "established", 0),
      hostInstanceId: "first",
      transportKind: "local-ws",
    });
    engine.ingestEvidence("A", a, {
      kind: "final-stop",
      hostId: "H",
      hostInstanceId: "first",
      at: 0,
    });
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");
    clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS - 1);
    const second = engine.attach(
      "B",
      attachRequest(engine.allocateAttachSeq("B"), []),
    );
    const parsed = parseSelectionAttachResult(second);
    expect(parsed?.ok && parsed.snapshot.editorRecoveries).toEqual([
      { hostId: "H", deadline: EFFECTIVE_HOST_POST_SESSION_CEILING_MS },
    ]);
    expect(recovering()).toEqual(["H"]);
    clock.advance(1);
    expect(recovering()).toEqual([]);
    authority.dispose();
  });

  it("expires overlapping editor waits separately while the replacement stays healthy", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const a = attachReporter(engine, "A");
    const b = attachReporter(engine, "B");
    const deadlines = () =>
      engine.snapshot().editorRecoveries?.map((entry) => entry.deadline) ?? [];
    const limit = EFFECTIVE_HOST_POST_SESSION_CEILING_MS;
    engine.ingestEvidence("A", a, sessionEvidence("H", "s1", "established", 0));
    engine.ingestEvidence("A", a, sessionEvidence("H", "s1", "lost", 0));
    clock.advance(10_000);
    engine.ingestEvidence(
      "B",
      b,
      sessionEvidence("H", "s2", "established", clock.now()),
    );
    clock.advance(10_000);
    engine.ingestEvidence(
      "B",
      b,
      sessionEvidence("H", "s2", "lost", clock.now()),
    );
    engine.ingestEvidence(
      "B",
      b,
      sessionEvidence("H", "s3", "established", clock.now()),
    );
    expect(deadlines()).toEqual([limit, limit + 20_000]);
    clock.advance(limit - 20_000);
    expect(deadlines()).toEqual([limit + 20_000]);
    clock.advance(20_000);
    expect(deadlines()).toEqual([]);
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");
    authority.dispose();
  });

  it("stops waiting when the relay confirms the missing computer three times", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const a = attachReporter(engine, "A");
    engine.ingestEvidence("A", a, sessionEvidence("H", "s1", "established", 0));
    engine.ingestEvidence("A", a, sessionEvidence("H", "s1", "lost", 0));
    for (let i = 0; i < 3; i++) {
      if (i > 0) clock.advance(15000);
      expect(engine.snapshot().editorRecoveries).toEqual([
        { hostId: "H", deadline: EFFECTIVE_HOST_POST_SESSION_CEILING_MS },
      ]);
      engine.ingestEvidence(
        "A",
        a,
        hostAbsentRefusal("H", String(i), "park", clock.now()),
      );
    }
    expect(engine.snapshot().editorRecoveries).toBeUndefined();
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");
    authority.dispose();
  });

  it("a confirmed-refusal streak derives a dead lease whose reason is offline", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;

    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    if (!attachA.ok) throw new Error("expected attach to succeed");

    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
      engine.ingestEvidence(
        "A",
        attachA.incarnationId,
        dialRefusal("H", `off-${i}`, i),
      );
    }
    expect(findLease(engine.snapshot().leases, "H")?.dead).toEqual({
      reason: "offline",
    });

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - session pairing", () => {
  it("session transitions are idempotent: duplicate established/lost are no-ops, lost-before-established tombstones, a stale incarnation is dropped", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;

    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    if (!attachA.ok) throw new Error("expected attach to succeed");

    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "s1", "established", 0),
    );
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "s1", "established", 0),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "s1", "lost", 0),
    );
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "s1", "lost", 0),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("ready");

    // lost before established: the id is tombstoned, the later established never lands.
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "s2", "lost", 0),
    );
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "s2", "established", 0),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("ready");

    // a transition stamped with a stale incarnation is dropped.
    const seqA2 = engine.allocateAttachSeq("A");
    engine.attach("A", attachRequest(seqA2, []));
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "s3", "established", 0),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("ready");

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - SEAM: cloud-DTO flip has no channel to a lease", () => {
  it("republishing an identical fleet membership never changes a lease, connecting and dead arms", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, events, fleet } = authority;

    const revisionBefore = engine.snapshot().revision;
    const leaseEventsBefore = events.filter(
      (event) => event.kind === "leases",
    ).length;
    fleet.publish(0, null, [fleetHost("H", "remote")]);
    expect(engine.snapshot().revision).toBe(revisionBefore);
    expect(events.filter((event) => event.kind === "leases").length).toBe(
      leaseEventsBefore,
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("connecting");

    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    if (!attachA.ok) throw new Error("expected attach to succeed");
    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
      engine.ingestEvidence(
        "A",
        attachA.incarnationId,
        dialRefusal("H", `d-${i}`, i),
      );
    }
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");

    const revisionAfterDeath = engine.snapshot().revision;
    fleet.publish(0, null, [fleetHost("H", "remote")]);
    expect(engine.snapshot().revision).toBe(revisionAfterDeath);
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - compat freshness", () => {
  it("compat freshness is anchored to session observation order: a later session's verdict recovers the lease, and a delayed verdict re-anchored to the older session is dropped", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    if (!attachA.ok) throw new Error("expected attach to succeed");

    // s1's ordinal is assigned now, on first observation.
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "s1", "established", 0),
    );
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      compatIncompatible("H", "s1", INCOMPAT_DETAIL),
    );
    expect(findLease(engine.snapshot().leases, "H")?.dead?.reason).toBe(
      "incompatible",
    );

    // s1 is lost; s2 is observed for the first time now, so its ordinal is
    // strictly later than s1's - a legitimate downgrade / same-version
    // restart case, not a version-string comparison.
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "s1", "lost", 0),
    );
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "s2", "established", 0),
    );
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      compatCompatible("H", "s2"),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("dead");

    // A delayed verdict still anchored to s1 arrives after: its rank is
    // strictly below s2's, so it is dropped - the lease stays usable.
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      compatIncompatible("H", "s1", INCOMPAT_DETAIL),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("dead");

    authority.dispose();
  });

  it("a null-anchored verdict never displaces a session-anchored one; null-vs-null latest wins", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H1", "remote"), fleetHost("H2", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    if (!attachA.ok) throw new Error("expected attach to succeed");

    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H1", "s1", "established", 0),
    );
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H1", "s1", "lost", 0),
    );
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      compatIncompatible("H1", "s1", INCOMPAT_DETAIL),
    );
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      compatCompatible("H1", null),
    );
    expect(findLease(engine.snapshot().leases, "H1")?.dead?.reason).toBe(
      "incompatible",
    );

    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      compatIncompatible("H2", null, INCOMPAT_DETAIL),
    );
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      compatCompatible("H2", null),
    );
    expect(findLease(engine.snapshot().leases, "H2")?.status).not.toBe("dead");

    authority.dispose();
  });

  it("compat evidence for a host clears on fleet removal", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, fleet } = authority;
    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    if (!attachA.ok) throw new Error("expected attach to succeed");

    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      compatIncompatible("H", null, INCOMPAT_DETAIL),
    );
    expect(findLease(engine.snapshot().leases, "H")?.dead?.reason).toBe(
      "incompatible",
    );

    fleet.publish(0, null, []);
    expect(findLease(engine.snapshot().leases, "H")).toBeUndefined();

    fleet.publish(0, null, [fleetHost("H", "remote")]);
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("connecting");

    authority.dispose();
  });

  it("an incompatible verdict outranks a live session", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach(
      "A",
      attachRequest(seqA, [liveSession("H", "s1")]),
    );
    if (!attachA.ok) throw new Error("expected attach to succeed");
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      compatIncompatible("H", null, INCOMPAT_DETAIL),
    );
    expect(findLease(engine.snapshot().leases, "H")?.dead?.reason).toBe(
      "incompatible",
    );

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - bounded per-incarnation state", () => {
  it("evicting session ordinals never promotes a stale verdict: an anchor for a session the reporter no longer holds ranks at the floor, not as the newest", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    if (!attachA.ok) throw new Error("expected attach to succeed");

    // An ancient session, long since gone, that carried an incompatible
    // verdict at the time.
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "ancient", "established", 0),
    );
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "ancient", "lost", 0),
    );

    // Push its ordinal out of the window.
    for (let i = 0; i < SESSION_ORDINAL_WINDOW + 1; i += 1) {
      engine.ingestEvidence(
        "A",
        attachA.incarnationId,
        sessionEvidence("H", `churn-${i}`, "established", 0),
      );
      engine.ingestEvidence(
        "A",
        attachA.incarnationId,
        sessionEvidence("H", `churn-${i}`, "lost", 0),
      );
    }

    // The live session, and a compatible verdict probed on it.
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "current", "established", 0),
    );
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      compatCompatible("H", "current"),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("dead");

    // The delayed incompatible verdict for the EVICTED session must not win.
    // Eviction must leave an unknown anchor at the floor of the ranking.
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      compatIncompatible("H", "ancient", INCOMPAT_DETAIL),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("dead");

    authority.dispose();
  });

  it("dial dedup still collapses duplicates inside the retained window", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    if (!attachA.ok) throw new Error("expected attach to succeed");

    // One attempt, delivered many times: still one count, so the streak
    // cannot reach the threshold.
    for (let i = 0; i < 10; i += 1) {
      engine.ingestEvidence(
        "A",
        attachA.incarnationId,
        dialRefusal("H", "duplicated", i),
      );
    }
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("dead");

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - restart-intent episodes", () => {
  it("a tombstone opens a restarting-expected hold that refusals cannot escape, and lapses on the engine's own deadline", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    if (!attachA.ok) throw new Error("expected attach to succeed");

    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      restartIntent("H", "tomb-1", null, 0),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe(
      "restarting-expected",
    );

    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
      engine.ingestEvidence(
        "A",
        attachA.incarnationId,
        dialRefusal("H", `during-${i}`, i),
      );
    }
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe(
      "restarting-expected",
    );

    clock.advance(RESTART_INTENT_EPISODE_MS + 1);
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe(
      "restarting-expected",
    );
    // The streak crossed the threshold while held; the deadline firing with no
    // new evidence is what surfaces it.
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");

    authority.dispose();
  });

  it("SEAM: a tombstone replay after the episode has lapsed opens no new episode", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    if (!attachA.ok) throw new Error("expected attach to succeed");

    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      restartIntent("H", "tomb-1", null, 0),
    );
    clock.advance(RESTART_INTENT_EPISODE_MS + 1);
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe(
      "restarting-expected",
    );

    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      restartIntent("H", "tomb-1", null, 0),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe(
      "restarting-expected",
    );

    authority.dispose();
  });

  it("a duplicate tombstone from another window mid-episode does not extend it", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    const seqB = engine.allocateAttachSeq("B");
    const attachB = engine.attach("B", attachRequest(seqB, []));
    if (!attachA.ok || !attachB.ok)
      throw new Error("expected both attaches to succeed");

    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      restartIntent("H", "tomb-1", null, 0),
    );
    clock.advance(RESTART_INTENT_EPISODE_MS / 2);
    engine.ingestEvidence(
      "B",
      attachB.incarnationId,
      restartIntent("H", "tomb-1", null, 0),
    );
    clock.advance(RESTART_INTENT_EPISODE_MS / 2 + 1);
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe(
      "restarting-expected",
    );

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - expected-outage budgets are bounded", () => {
  // EVERY OTHER TEST OF THESE HOLDS SCALES WITH THEM. They advance the clock
  // relative to the constant (`RESTART_INTENT_EPISODE_MS + 1`, `/2`), which is
  // right for asserting the BEHAVIOUR - the episode lapses, the lease degrades
  // - and leaves the DURATION unpinned in both directions: multiplying either
  // budget by ten thousand keeps the whole suite green while shipping a
  // year-long `restarting-expected` hold. Pinned here because an expected
  // outage is a BOUNDED LIE: for its whole length the authority reports a host
  // it cannot reach as merely cycling, suppressing the death evidence that
  // would otherwise fail the window over.
  //
  // Bands rather than equalities. Both numbers are tunable within the range
  // connection registry §3 argues for, and an `===` here would be a
  // change-detector that fires on a legitimate tune while still not saying
  // what the value has to be TRUE of.
  it("the restart-intent episode covers a restart cycle without becoming a long-lived lie", () => {
    // Lower: a restart/apply cycle has to fit, or the exemption never does its
    // job and a deliberate restart still reads as death. Upper: a host that
    // never comes back must reach `dead` promptly - the user is waiting on ∅
    // or a failover, and neither can happen while this holds.
    expect(RESTART_INTENT_EPISODE_MS).toBeGreaterThanOrEqual(10_000);
    expect(RESTART_INTENT_EPISODE_MS).toBeLessThanOrEqual(5 * 60_000);
  });

  it("the local mutation-lane ceiling sits between the quiet and max host budgets", () => {
    // Anchored to registry §3's own numbers: never shorter than the 60s quiet
    // window (a lane that IS making progress must not be cut off), never
    // longer than the 15min update budget (the ceiling exists precisely so a
    // lane that never reports completion cannot pin a lease forever).
    //
    // THE UPPER BOUND IS DELIBERATELY TIGHT - it IS §3's documented max budget,
    // so any increase fails here. That is the intent, not an oversight: this
    // band pins the documented contract rather than a comfortable range, and a
    // legitimate upward tune means amending §3 first. If this assertion is in
    // your way, widen the REGISTRY, not the band.
    expect(LOCAL_EXPECTED_OUTAGE_CEILING_MS).toBeGreaterThanOrEqual(60_000);
    expect(LOCAL_EXPECTED_OUTAGE_CEILING_MS).toBeLessThanOrEqual(15 * 60_000);
  });
});

describe("SelectionAuthorityEngineImpl - local outage signal", () => {
  it("holds the local host's lease in restarting-expected while the signal is true, and the ceiling caps it", async () => {
    const clock = createFakeAuthorityClock(0);
    const fleet = new InMemoryHostFleetSource({
      revision: 0,
      identityGeneration: 0,
      localHostId: "local-1",
      hosts: [fleetHost("local-1", "local")],
    });
    const identity = {
      current: () => ({ identityKey: "acct-1", generation: 0 }),
      onChanged: () => ({ dispose: () => undefined }),
    };
    let outageState = false;
    const outageListeners = new Set<(inExpectedOutage: boolean) => void>();
    const outage: LocalHostOutageSignal = {
      inExpectedOutage: () => outageState,
      onChanged: (listener) => {
        outageListeners.add(listener);
        return { dispose: () => outageListeners.delete(listener) };
      },
    };
    const engine = new SelectionAuthorityEngineImpl({
      fleet,
      identity,
      // PROVISIONABLE, and settled BEFORE the outage edges below. The subject
      // here is a deliberate restart of a host that is up - which is the only
      // shape a user restart can have - so the construction-time ensure D14
      // draws for a never-dialed local host must have answered first. Left
      // in flight, its lease arm (which deliberately outranks this signal, so
      // provisioning never shows ∅) would answer every assertion below and the
      // outage hold would never be reached at all. That arm's own coverage is
      // the next test.
      localHostEnsure: readyLocalHostEnsurePort(),
      localOutage: outage,
      clock,
      newIncarnationId: createIncrementingIncarnationIds(),
      log: silentAuthorityLog,
      poolConfigured: false,
    });
    await Promise.resolve();
    expect(findLease(engine.snapshot().leases, "local-1")?.status).toBe(
      "connecting",
    );

    outageState = true;
    for (const listener of Array.from(outageListeners)) listener(true);
    expect(findLease(engine.snapshot().leases, "local-1")?.status).toBe(
      "restarting-expected",
    );

    outageState = false;
    for (const listener of Array.from(outageListeners)) listener(false);
    expect(findLease(engine.snapshot().leases, "local-1")?.status).not.toBe(
      "restarting-expected",
    );

    outageState = true;
    for (const listener of Array.from(outageListeners)) listener(true);
    expect(findLease(engine.snapshot().leases, "local-1")?.status).toBe(
      "restarting-expected",
    );

    clock.advance(LOCAL_EXPECTED_OUTAGE_CEILING_MS + 1);
    expect(findLease(engine.snapshot().leases, "local-1")?.status).not.toBe(
      "restarting-expected",
    );

    engine.dispose();
  });

  it("COMPOSITION: an ensure the ENGINE started outranks the outage signal it busies - the local lease stays connecting and ∅ never shows while provisioning", async () => {
    const clock = createFakeAuthorityClock(0);
    const fleet = new InMemoryHostFleetSource({
      revision: 0,
      identityGeneration: 0,
      localHostId: "local-1",
      hosts: [fleetHost("local-1", "local")],
    });
    const identity = {
      current: () => ({ identityKey: "acct-1", generation: 0 }),
      onChanged: () => ({ dispose: () => undefined }),
    };
    let outageState = false;
    const outageListeners = new Set<(inExpectedOutage: boolean) => void>();
    const outage: LocalHostOutageSignal = {
      inExpectedOutage: () => outageState,
      onChanged: (listener) => {
        outageListeners.add(listener);
        return { dispose: () => outageListeners.delete(listener) };
      },
    };
    const ensure = createDeferredEnsure();
    const engine = new SelectionAuthorityEngineImpl({
      fleet,
      identity,
      localHostEnsure: ensure.port,
      localOutage: outage,
      clock,
      newIncarnationId: createIncrementingIncarnationIds(),
      log: silentAuthorityLog,
      poolConfigured: false,
    });
    // Derivation wants the local host and it has never been dialed, so D14's
    // one sanctioned process action fires and stays outstanding.
    expect(ensure.calls.count).toBe(1);

    // THE EDGE THIS PINS. `LocalHostEnsurePort` is wired to
    // `HostController.convergeReady`, which busies the very mutation lane
    // `LocalHostOutageSignal` reports - so the engine's own provisioning
    // request raises this signal, and the raised signal is INDISTINGUISHABLE
    // from a user restart landing in the same window (F3(c): "the engine's own
    // ensure busies the lane at request, so 'the outage began after my
    // request' is true of ourselves"; one boolean cannot carry provenance).
    //
    // The arm order resolves it in the direction that cannot hurt: while the
    // engine is waiting on its own answer the local lease reads `connecting`,
    // which is usable, so a user whose host is being started FOR them is never
    // shown the ∅ modal. Ranking the outage arm first instead passes every
    // other test in this file - measured, not assumed - and would ship exactly
    // that regression. The mis-attributed user restart is the accepted
    // residual, bounded by the request: it self-heals below.
    outageState = true;
    for (const listener of Array.from(outageListeners)) listener(true);
    const held = findLease(engine.snapshot().leases, "local-1");
    if (held === undefined) throw new Error("expected a lease for local-1");
    expect(held.status).toBe("connecting");
    expect(isUsableForSelection(held)).toBe(true);
    expect(engine.snapshot().effectiveHostId).toBe("local-1");
    expect(ensure.calls.count).toBe(1);

    // Self-healing: once the request the engine was waiting on answers, the
    // arm is gone and the lane's own signal governs the lease again. The
    // window keeps pointing at the cycling host (the D5/M6 HOLD), which is the
    // whole reason `restarting-expected` is a hold rather than eligibility.
    await ensure.resolve(true);
    expect(findLease(engine.snapshot().leases, "local-1")?.status).toBe(
      "restarting-expected",
    );
    expect(engine.snapshot().effectiveHostId).toBe("local-1");

    engine.dispose();
  });

  it("COMPOSITION: a live session outranks the engine's own in-flight ensure - the warm host reads ready, not connecting, for the whole converge", async () => {
    // The launch-time ensure fires on every cold boot (never-dialed is
    // trivially true at t=0), and on a machine whose host is ALREADY UP it is
    // a 30-45s CLI converge that proves nothing about the host's ability to
    // serve. This pins the arm's live-session branch: the moment a session
    // establishes, the lease answers `ready` with the ensure still
    // unresolved - which is what lets the window narrator clear over a
    // working app instead of holding "Setting up Traycer" for the converge's
    // whole duration (the measured 30-60s startup regression).
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine } = authority;
    // Construction derives, sees a never-dialed wanted local host, and mints
    // the launch ensure.
    expect(ensure.calls.count).toBe(1);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("connecting");

    const incarnation = attachReporter(engine, "A");
    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("L", "s1", "established", 1),
    );
    // The ensure has NOT resolved - the session alone flips the lease.
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("ready");
    expect(engine.snapshot().effectiveHostId).toBe("L");
    expect(ensure.calls.count).toBe(1);

    // When the converge later stops the host for a swap, the session drops
    // and the arm's non-committal answer resumes - connecting, never dead,
    // and never `restarting-expected` (the ensure arm still preempts the
    // outage arm in both branches; that is the original COMPOSITION pin).
    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("L", "s1", "lost", 1),
    );
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("connecting");
    expect(engine.snapshot().effectiveHostId).toBe("L");

    await ensure.resolve(true);
    authority.dispose();
  });

  it("a DEFERRED ensure paces the next request without deadening the lease", async () => {
    // Deferral means the lifecycle lane or its CLI lock was busy - another
    // launch actor mid-work - so NOTHING ran and nothing was learned about
    // the host. Before the split this armed the same 30s cooldown a genuine
    // provisioning failure arms, which derives `dead: offline` and put the
    // "No host is available" modal over a healthy machine whose lock the
    // desktop's own launch reconcile happened to hold.
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine } = authority;
    expect(ensure.calls.count).toBe(1);

    await ensure.resolveDeferred();

    // Not dead, and the host stays selectable: the lease keeps the
    // non-committal answer a never-dialed host has always had.
    const after = findLease(engine.snapshot().leases, "L");
    expect(after?.status).toBe("connecting");
    expect(after?.dead).toBeNull();
    expect(engine.snapshot().effectiveHostId).toBe("L");
    // ...but the request IS paced: the commit that followed completion did
    // not immediately re-mint against the still-busy lane.
    expect(ensure.calls.count).toBe(1);

    // The hold lapses on the engine's own deadline timer, and the retry runs.
    clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
    expect(ensure.calls.count).toBe(2);

    await ensure.resolve(true);
    authority.dispose();
  });
});

describe("isUsableForSelection", () => {
  it("is false for every dead reason and restarting-expected, true for ready/degraded/connecting", () => {
    const usable: HostLeaseSnapshot = {
      hostId: "h",
      status: "connecting",
      dead: null,
    };
    const ready: HostLeaseSnapshot = {
      hostId: "h",
      status: "ready",
      dead: null,
    };
    const degraded: HostLeaseSnapshot = {
      hostId: "h",
      status: "degraded",
      dead: null,
    };
    const restarting: HostLeaseSnapshot = {
      hostId: "h",
      status: "restarting-expected",
      dead: null,
    };
    const deadOffline: HostLeaseSnapshot = {
      hostId: "h",
      status: "dead",
      dead: { reason: "offline" },
    };
    const deadRemoved: HostLeaseSnapshot = {
      hostId: "h",
      status: "dead",
      dead: { reason: "removed" },
    };
    const deadIncompatible: HostLeaseSnapshot = {
      hostId: "h",
      status: "dead",
      dead: { reason: "incompatible", detail: INCOMPAT_DETAIL },
    };

    expect(isUsableForSelection(usable)).toBe(true);
    expect(isUsableForSelection(ready)).toBe(true);
    expect(isUsableForSelection(degraded)).toBe(true);
    expect(isUsableForSelection(restarting)).toBe(false);
    expect(isUsableForSelection(deadOffline)).toBe(false);
    expect(isUsableForSelection(deadRemoved)).toBe(false);
    expect(isUsableForSelection(deadIncompatible)).toBe(false);
  });
});

describe("SelectionAuthorityEngineImpl - identity transitions", () => {
  it("an account change clears evidence and old incarnations, adopts the matching fleet before reattaching and rejects late results", () => {
    const clock = createFakeAuthorityClock(0);
    const remotes = [fleetHost("H", "remote"), fleetHost("H2", "remote")];
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: remotes,
      },
      initialIdentityKey: "acct-A",
      localHostEnsure: neverResolvingLocalHostEnsurePort(),
      clock,
    });
    const { engine, events, fleet, identity } = authority;

    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach(
      "A",
      attachRequest(seqA, [liveSession("H", "s1")]),
    );
    if (!attachA.ok) throw new Error("expected attach to succeed");
    const oldIncarnation = attachA.incarnationId;

    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
      engine.ingestEvidence(
        "A",
        oldIncarnation,
        dialRefusal("H2", `dead-${i}`, i),
      );
    }
    expect(findLease(engine.snapshot().leases, "H2")?.status).toBe("dead");
    engine.ingestEvidence(
      "A",
      oldIncarnation,
      restartIntent("H2", "tomb-x", null, 0),
    );

    fleet.publish(1, "L-B", [...remotes, fleetHost("L-B", "local")]);
    expect(engine.snapshot().targetHostId).toBeNull();

    const eventsBeforeTransition = events.length;
    identity.set("acct-B");

    const transitionEvents = events.slice(eventsBeforeTransition);
    expect(transitionEvents).toMatchObject([
      {
        kind: "selection",
        change: {
          cause: "fleet-shift",
          targetHostId: "L-B",
          effectiveHostId: "L-B",
          previousEffectiveHostId: null,
        },
      },
      { kind: "leases" },
      { kind: "reattach" },
    ]);
    const reattachEvent = transitionEvents[transitionEvents.length - 1];
    for (const event of transitionEvents.slice(0, -1)) {
      expect(event.revision).toBeLessThan(reattachEvent.revision);
    }

    // A stale session must not turn an incoming account's lease ready.
    engine.ingestEvidence(
      "A",
      oldIncarnation,
      sessionEvidence("H", "stale", "established", clock.now()),
    );
    expect(engine.snapshot().leases).toEqual([
      { hostId: "H", status: "connecting", dead: null },
      { hostId: "H2", status: "connecting", dead: null },
      { hostId: "L-B", status: "connecting", dead: null },
    ]);

    const beforeLateFleet = engine.snapshot();
    fleet.publish(0, null, [fleetHost("old", "remote")]);
    expect(engine.snapshot()).toEqual(beforeLateFleet);

    authority.dispose();
  });

  it("identity callbacks are accepted monotonically: a callback whose generation is not greater than current is ignored", () => {
    const clock = createFakeAuthorityClock(0);
    const fleet = new InMemoryHostFleetSource({
      revision: 0,
      identityGeneration: 0,
      localHostId: null,
      hosts: [fleetHost("H", "remote")],
    });
    let identityState = { identityKey: "acct-A", generation: 0 };
    const identityListeners = new Set<
      (identity: { identityKey: string | null; generation: number }) => void
    >();
    const identity: AuthorityIdentitySource = {
      current: () => identityState,
      onChanged: (listener) => {
        identityListeners.add(listener);
        return { dispose: () => identityListeners.delete(listener) };
      },
    };
    const engine = new SelectionAuthorityEngineImpl({
      fleet,
      identity,
      localHostEnsure: unavailableLocalHostEnsurePort,
      localOutage: inertLocalHostOutageSignal,
      clock,
      newIncarnationId: createIncrementingIncarnationIds(),
      log: silentAuthorityLog,
      poolConfigured: false,
    });
    const { events } = recordEngineEvents(engine);

    identityState = { identityKey: "acct-B", generation: 1 };
    for (const listener of Array.from(identityListeners))
      listener(identityState);
    expect(events.filter((event) => event.kind === "reattach").length).toBe(1);
    const revisionAfterTransition = engine.snapshot().revision;

    // Same generation replayed (coalesced callback): ignored.
    for (const listener of Array.from(identityListeners)) {
      listener({ identityKey: "acct-B", generation: 1 });
    }
    expect(engine.snapshot().revision).toBe(revisionAfterTransition);
    expect(events.filter((event) => event.kind === "reattach").length).toBe(1);

    // An older generation replayed: also ignored.
    for (const listener of Array.from(identityListeners)) {
      listener({ identityKey: "acct-A", generation: 0 });
    }
    expect(engine.snapshot().revision).toBe(revisionAfterTransition);
    expect(events.filter((event) => event.kind === "reattach").length).toBe(1);

    engine.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - revision discipline", () => {
  it("revisions across a scenario driving every event kind are strictly increasing, unique, and consecutive within one transaction", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: EMPTY_FLEET_SEED,
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, events, fleet, identity } = authority;

    // A fleet-shift that moves both the selection (target appears) and the
    // leases (a host appears) in one transaction: consecutive revisions.
    fleet.publish(0, "L", [fleetHost("L", "local")]);
    const afterFleetShift = events.length;
    expect(events[afterFleetShift - 2].kind).toBe("selection");
    expect(events[afterFleetShift - 1].kind).toBe("leases");
    expect(events[afterFleetShift - 1].revision).toBe(
      events[afterFleetShift - 2].revision + 1,
    );

    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach(
      "A",
      attachRequest(seqA, [liveSession("L", "s1")]),
    );
    if (!attachA.ok) throw new Error("expected attach to succeed");
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("L", "s1", "lost", 0),
    );
    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
      engine.ingestEvidence(
        "A",
        attachA.incarnationId,
        dialRefusal("L", `d-${i}`, i),
      );
    }
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      restartIntent("L", "tomb-1", null, 0),
    );
    identity.set("acct-2");

    const revisions = events.map((event) => event.revision);
    expect(new Set(revisions).size).toBe(revisions.length);
    for (let i = 1; i < revisions.length; i += 1) {
      expect(revisions[i]).toBeGreaterThan(revisions[i - 1]);
    }

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - realistic redial cadence", () => {
  it("SEAM: confirms death within the target window using a realistic redial cadence", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach(
      "A",
      attachRequest(seqA, [liveSession("H", "s1")]),
    );
    if (!attachA.ok) throw new Error("expected attach to succeed");
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "s1", "lost", clock.now()),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("ready");

    const cadenceMs = [1000, 2000, 4000];
    let elapsed = 0;
    for (const delay of cadenceMs) {
      clock.advance(delay);
      elapsed += delay;
      engine.ingestEvidence(
        "A",
        attachA.incarnationId,
        dialRefusal("H", `redial-${elapsed}`, clock.now()),
      );
    }

    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");
    expect(elapsed).toBeLessThanOrEqual(10_000);

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - reporter detach", () => {
  it("drops the reporter's sessions but keeps the supersession fence", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const seqA = engine.allocateAttachSeq("A");
    engine.attach("A", attachRequest(seqA, [liveSession("H", "s1")]));
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("ready");

    engine.reporterDetached("A");
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("ready");

    const replay = engine.attach("A", attachRequest(seqA, []));
    expect(replay).toEqual({ ok: false, kind: "superseded" });

    const seqA2 = engine.allocateAttachSeq("A");
    const fresh = engine.attach("A", attachRequest(seqA2, []));
    expect(fresh.ok).toBe(true);

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - fleet shift", () => {
  it("emits one fleet shift when a listed computer becomes local while A keeps serving", () => {
    const authority = createTestAuthority({
      initialFleet: EMPTY_FLEET_SEED,
      initialIdentityKey: "account",
      localHostEnsure: neverResolvingLocalHostEnsurePort(),
      clock: createFakeAuthorityClock(0),
      poolConfigured: true,
    });
    const { engine, fleet, events } = authority;
    const a = fleetHost("A", "remote");
    const members = ["A", "B"];
    fleet.publishRegistry(0, null, [a, fleetHost("B", "remote")], members);
    const window = attachReporter(engine, "window");
    establish(authority, window, "A", "a-session");
    expect(engine.snapshot()).toMatchObject({
      targetHostId: null,
      effectiveHostId: "A",
      servingPeer: { kind: "computer", hostId: "A" },
    });
    const from = events.length;

    fleet.publishRegistry(0, "B", [a, fleetHost("B", "local")], members);

    expect(events.slice(from)).toMatchObject([
      {
        kind: "selection",
        change: {
          cause: "fleet-shift",
          targetHostId: "B",
          previousEffectiveHostId: "A",
          effectiveHostId: "A",
          servingPeer: { kind: "computer", hostId: "A" },
        },
      },
    ]);
    authority.dispose();
  });

  it("the wire readers carry a new local identity from an empty attach through a fleet shift", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: EMPTY_FLEET_SEED,
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, events, fleet } = authority;
    const attach = engine.attach(
      "A",
      attachRequest(engine.allocateAttachSeq("A"), []),
    );
    expect(parseSelectionAttachResult(attach)).toMatchObject({
      ok: true,
      snapshot: { targetHostId: null, effectiveHostId: null },
    });

    fleet.publish(0, "L", [fleetHost("L", "local")]);
    expect(parseSelectionChange(lastSelectionChange(events))).toMatchObject({
      cause: "fleet-shift",
      targetHostId: "L",
      effectiveHostId: "L",
      previousEffectiveHostId: null,
    });

    authority.dispose();
  });
});

function controllableOutage(): {
  readonly signal: LocalHostOutageSignal;
  set(inExpectedOutage: boolean): void;
} {
  let state = false;
  const listeners = new Set<(inExpectedOutage: boolean) => void>();
  return {
    signal: {
      inExpectedOutage: () => state,
      onChanged: (listener) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
    set: (inExpectedOutage) => {
      state = inExpectedOutage;
      for (const listener of Array.from(listeners)) listener(state);
    },
  };
}

describe("SelectionAuthorityEngineImpl - why a failover gave a host up", () => {
  const START_REFUSED: LocalHostEnsurePort = {
    ensureReady: () =>
      Promise.resolve({ ok: false, reason: "no start", deferred: false }),
  };

  function lostHost(localHostEnsure: LocalHostEnsurePort): {
    readonly authority: TestAuthority;
    readonly outage: { set(inExpectedOutage: boolean): void };
    readonly report: (evidence: SelectionEvidenceReport) => void;
    readonly establishH: () => void;
    readonly losses: () => readonly unknown[];
  } {
    const outage = controllableOutage();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "H",
        hosts: [fleetHost("H", "local"), fleetHost("R", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock: createFakeAuthorityClock(0),
      localHostEnsure,
      localHostOutage: outage.signal,
    });
    onTestFinished(() => authority.dispose());
    const incarnation = attachReporter(authority.engine, "window");
    return {
      authority,
      outage,
      report: (evidence) =>
        authority.engine.ingestEvidence("window", incarnation, evidence),
      establishH: () => establish(authority, incarnation, "H", "first"),
      losses: () =>
        authority.events.flatMap((event) =>
          event.kind === "selection" &&
          event.change.previousEffectiveHostId === "H" &&
          event.change.effectiveHostId !== "H"
            ? [event.change.previousEffectiveLoss]
            : [],
        ),
    };
  }

  it("names a refused version", () => {
    const { establishH, report, losses } = lostHost(readyLocalHostEnsurePort());
    establishH();
    report(compatIncompatible("H", "first", INCOMPAT_DETAIL));
    expect(losses()).toEqual(["version_refused"]);
  });

  it("names a connection that did not come back in time", () => {
    const { authority, establishH, report, losses } = lostHost(
      readyLocalHostEnsurePort(),
    );
    establishH();
    report(sessionEvidence("H", "first", "lost", 0));
    authority.clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    expect(losses()).toEqual(["connection_lost"]);
  });

  it("names a host that announced its final stop", async () => {
    const { establishH, report, losses } = lostHost(START_REFUSED);
    establishH();
    report({ kind: "final-stop", hostId: "H", hostInstanceId: "first", at: 0 });
    report(sessionEvidence("H", "first", "lost", 0));
    await vi.waitFor(() => expect(losses()).toEqual(["host_stopped"]));
  });

  it("names a local host that could not be started", async () => {
    const { losses } = lostHost(START_REFUSED);
    await vi.waitFor(() => expect(losses()).toEqual(["local_start_failed"]));
  });

  it("names an announced restart that took too long", () => {
    const { authority, establishH, report, losses } = lostHost(
      readyLocalHostEnsurePort(),
    );
    establishH();
    report(restartIntent("H", "restart-1", null, 0));
    report(sessionEvidence("H", "first", "lost", 0));
    authority.clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    expect(losses()).toEqual(["restart_overran"]);
  });

  it("names a restart by this app that took too long", async () => {
    const start = Promise.resolve({ ok: true } as const);
    const { authority, outage, establishH, report, losses } = lostHost({
      ensureReady: () => start,
    });
    establishH();
    // The engine's own start at launch is over before the restart begins.
    await start;
    await Promise.resolve();
    outage.set(true);
    report(sessionEvidence("H", "first", "lost", 0));
    authority.clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    expect(losses()).toEqual(["restart_overran"]);
  });

  it("does not take the engine's own start of a lost host for a restart", () => {
    const starts: Array<() => void> = [];
    const { authority, outage, establishH, report, losses } = lostHost({
      ensureReady: () => {
        starts.push(() => outage.set(true));
        return new Promise(() => undefined);
      },
    });
    establishH();
    report(sessionEvidence("H", "first", "lost", 0));
    for (const start of starts) start();
    authority.clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    expect(losses()).toEqual(["connection_lost"]);
  });

  it("names the restart when its connections are refused too", () => {
    const { authority, establishH, report, losses } = lostHost(
      readyLocalHostEnsurePort(),
    );
    establishH();
    report(restartIntent("H", "restart-1", null, 0));
    report(sessionEvidence("H", "first", "lost", 0));
    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
      report(dialRefusal("H", `refused-${i}`, 0));
    }
    authority.clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    expect(losses()).toEqual(["restart_overran"]);
  });

  it("names the lost connection when its time is up, also after refusals", () => {
    const { authority, establishH, report, losses } = lostHost(
      neverResolvingLocalHostEnsurePort(),
    );
    establishH();
    report(sessionEvidence("H", "first", "lost", 0));
    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
      report(dialRefusal("H", `refused-${i}`, 0));
    }
    expect(losses()).toEqual([]);
    authority.clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    expect(losses()).toEqual(["connection_lost"]);
  });

  it("names the final stop when the host could not be started again either", async () => {
    const { establishH, report, losses, authority } = lostHost(START_REFUSED);
    establishH();
    await Promise.resolve();
    await Promise.resolve();
    report({ kind: "final-stop", hostId: "H", hostInstanceId: "first", at: 0 });
    report(sessionEvidence("H", "first", "lost", 0));
    authority.clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    await vi.waitFor(() => expect(losses()).toEqual(["host_stopped"]));
  });

  /** Two remote computers, none of which has answered yet. */
  function unprovenRemote(): {
    readonly authority: TestAuthority;
    readonly lost: string;
    readonly other: string;
    readonly report: (evidence: SelectionEvidenceReport) => void;
    readonly lastChange: () => SelectionChange | null;
  } {
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("A", "remote"), fleetHost("B", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock: createFakeAuthorityClock(0),
    });
    onTestFinished(() => authority.dispose());
    const incarnation = attachReporter(authority.engine, "window");
    const lost = authority.engine.snapshot().effectiveHostId;
    if (lost === null) throw new Error("expected a selected host");
    return {
      authority,
      lost,
      other: lost === "A" ? "B" : "A",
      report: (evidence) =>
        authority.engine.ingestEvidence("window", incarnation, evidence),
      lastChange: () =>
        parseSelectionChange(lastSelectionChange(authority.events)),
    };
  }

  it("names refused connections", () => {
    const { lost, other, report, lastChange } = unprovenRemote();
    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
      report(dialRefusal(lost, `refused-${i}`, i));
    }
    expect(lastChange()).toMatchObject({
      previousEffectiveHostId: lost,
      effectiveHostId: other,
      previousEffectiveLoss: "connections_refused",
    });
  });

  it("names a restart that a computer which never answered doesn't come back from", () => {
    const { authority, lost, other, report, lastChange } = unprovenRemote();
    report(restartIntent(lost, "restart-1", null, 0));
    authority.clock.advance(COLD_START_LOCAL_RESTART_HOLD_CEILING_MS);
    expect(lastChange()).toMatchObject({
      previousEffectiveHostId: lost,
      effectiveHostId: other,
      previousEffectiveLoss: "restart_overran",
    });
  });

  /** This computer could not be started, so the other one serves. */
  async function servedByRemote(): Promise<{
    readonly authority: TestAuthority;
    readonly outage: { set(inExpectedOutage: boolean): void };
    readonly report: (evidence: SelectionEvidenceReport) => void;
    readonly lastChange: () => SelectionChange | null;
  }> {
    const outage = controllableOutage();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("R", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock: createFakeAuthorityClock(0),
      localHostEnsure: START_REFUSED,
      localHostOutage: outage.signal,
    });
    onTestFinished(() => authority.dispose());
    const incarnation = attachReporter(authority.engine, "window");
    establish(authority, incarnation, "R", "r-1");
    await vi.waitFor(() =>
      expect(authority.engine.snapshot().effectiveHostId).toBe("R"),
    );
    return {
      authority,
      outage,
      report: (evidence) =>
        authority.engine.ingestEvidence("window", incarnation, evidence),
      lastChange: () =>
        parseSelectionChange(lastSelectionChange(authority.events)),
    };
  }

  it("does not blame a remote computer's loss on a restart of this one", async () => {
    const { authority, outage, report, lastChange } = await servedByRemote();
    outage.set(true);
    report(sessionEvidence("R", "r-1", "lost", 0));
    authority.clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    expect(lastChange()).toMatchObject({
      previousEffectiveHostId: "R",
      previousEffectiveLoss: "connection_lost",
    });
  });

  it("names the refusals that end a lost connection's wait early", async () => {
    const { report, lastChange } = await servedByRemote();
    report(sessionEvidence("R", "r-1", "lost", 0));
    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
      report(dialRefusal("R", `refused-${i}`, 0));
    }
    expect(lastChange()).toMatchObject({
      previousEffectiveHostId: "R",
      previousEffectiveLoss: "connections_refused",
    });
  });

  it("keeps the reason of a loss whose host answers before it is given up", () => {
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local")],
      },
      initialIdentityKey: "acct-1",
      clock: createFakeAuthorityClock(0),
      localHostEnsure: neverResolvingLocalHostEnsurePort(),
      poolConfigured: true,
    });
    onTestFinished(() => authority.dispose());
    const incarnation = attachReporter(authority.engine, "window");
    poolOpen(authority, incarnation);
    establish(authority, incarnation, "L", "l-1");
    for (const evidence of [
      sessionEvidence("L", "l-1", "lost", 0),
      ...Array.from({ length: CONFIRMED_DEATH_REFUSAL_STREAK }, (_, i) =>
        dialRefusal("L", `refused-${i}`, 0),
      ),
    ]) {
      authority.engine.ingestEvidence("window", incarnation, evidence);
    }
    // The cloud serves, but this computer is still the selected one.
    expect(authority.engine.snapshot()).toMatchObject({
      effectiveHostId: "L",
      servingPeer: { kind: "pool" },
    });

    establish(authority, incarnation, "L", "l-2");

    expect(lastSelectionChange(authority.events)).toMatchObject({
      previousEffectiveHostId: "L",
      effectiveHostId: null,
      previousEffectiveLoss: "connections_refused",
    });
  });

  it("names a computer the relay doesn't have", () => {
    const { lost, other, report, lastChange } = unprovenRemote();
    report(hostAbsentRefusal(lost, "absent", "park-1", 0));
    expect(lastChange()).toMatchObject({
      previousEffectiveHostId: lost,
      effectiveHostId: other,
      previousEffectiveLoss: "connections_refused",
    });
  });

  it("names a computer nobody is signed in on", () => {
    const { lost, other, report, lastChange } = unprovenRemote();
    report({ kind: "nobody-signed-in", hostId: lost, at: 0 });
    expect(lastChange()).toMatchObject({
      previousEffectiveHostId: lost,
      effectiveHostId: other,
      previousEffectiveLoss: "signed_out",
    });
  });

  it("does not call a usable computer lost when a better one replaces it", () => {
    const { lost, other, report, lastChange } = unprovenRemote();
    report(compatCompatible(other, null));
    expect(lastChange()).toMatchObject({
      previousEffectiveHostId: lost,
      effectiveHostId: other,
      previousEffectiveLoss: "replaced",
    });
  });

  it("carries no reason when no failover gave a host up", () => {
    const { losses, authority } = lostHost(readyLocalHostEnsurePort());
    authority.fleet.publish(0, null, [fleetHost("R", "remote")]);
    expect(losses()).toEqual([undefined]);
  });

  it("reads a change without a reason, from an older main process", () => {
    expect(
      parseSelectionChange({
        targetHostId: null,
        effectiveHostId: null,
        previousEffectiveHostId: "H",
        cause: "failover",
      }),
    ).not.toHaveProperty("previousEffectiveLoss");
  });

  it("reads a reason it does not know as other", () => {
    expect(
      parseSelectionChange({
        targetHostId: null,
        effectiveHostId: null,
        previousEffectiveHostId: "H",
        previousEffectiveLoss: "a newer reason",
        cause: "failover",
      }),
    ).toMatchObject({ previousEffectiveLoss: "other" });
  });
});

describe("SelectionAuthorityEngineImpl - listener isolation", () => {
  it("a listener that throws does not stop delivery to other listeners", () => {
    const clock = createFakeAuthorityClock(0);
    const fleet = new InMemoryHostFleetSource({
      revision: 0,
      identityGeneration: 0,
      localHostId: null,
      hosts: [],
    });
    const identity = {
      current: () => ({ identityKey: "acct-1", generation: 0 }),
      onChanged: () => ({ dispose: () => undefined }),
    };
    const engine = new SelectionAuthorityEngineImpl({
      fleet,
      identity,
      localHostEnsure: unavailableLocalHostEnsurePort,
      localOutage: inertLocalHostOutageSignal,
      clock,
      newIncarnationId: createIncrementingIncarnationIds(),
      log: silentAuthorityLog,
      poolConfigured: false,
    });

    let secondCalled = 0;
    engine.onSelectionChanged(() => {
      throw new Error("boom");
    });
    engine.onSelectionChanged(() => {
      secondCalled += 1;
    });

    fleet.publish(0, "L", [fleetHost("L", "local")]);
    expect(secondCalled).toBe(1);

    engine.dispose();
  });
});

// --------------------------------------------------- P1.1 fixup round (cold
// review blockers A1-A5) - see the module header's "re-entrancy" and
// "compat-rank" sections for the mechanisms these pin.

describe("SelectionAuthorityEngineImpl - A1: re-entrancy during attach", () => {
  it("seals attach's result BEFORE draining, so a listener-driven identity transition mints its reattachRequired at a revision ABOVE the sealed snapshot", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, identity, events } = authority;

    let leaseCallbackCount = 0;
    engine.onLeasesChanged(() => {
      leaseCallbackCount += 1;
      if (leaseCallbackCount === 1) {
        // A nested transaction, driven from inside the attach's own delivery:
        // an identity transition mid-drain.
        identity.set("acct-2");
      }
    });

    const seqA = engine.allocateAttachSeq("A");
    // The live session moves the leases slice too (H flips to ready), so the
    // attach's own transaction actually reaches the lease listener above.
    const result = engine.attach(
      "A",
      attachRequest(seqA, [liveSession("H", "s1")]),
    );
    if (!result.ok) throw new Error("expected attach to succeed");

    const reattachEvent = events.find((event) => event.kind === "reattach");
    if (reattachEvent === undefined) {
      throw new Error(
        "expected the nested identity transition to mint a reattachRequired",
      );
    }
    expect(reattachEvent.revision).toBeGreaterThan(result.snapshot.revision);

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - A2: nested commit does not split a sibling pair", () => {
  it("a nested transaction triggered mid-delivery appends after the parent's selection/leases pair instead of splitting it", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: EMPTY_FLEET_SEED,
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, fleet, events } = authority;

    let selectionCallbackCount = 0;
    engine.onSelectionChanged(() => {
      selectionCallbackCount += 1;
      if (selectionCallbackCount === 1) {
        // A nested fleet-shift, driven from inside the parent's own delivery.
        fleet.publish(0, "L", [
          fleetHost("L", "local"),
          fleetHost("H2", "remote"),
        ]);
      }
    });

    const beforeCount = events.length;
    // Moves BOTH slices: the target appears (selection) and a host appears
    // (leases) - the parent's consecutive sibling pair.
    fleet.publish(0, "L", [fleetHost("L", "local")]);

    const transactionEvents = events.slice(beforeCount);
    expect(transactionEvents.length).toBeGreaterThanOrEqual(3);
    const [selectionEvent, leasesEvent, ...rest] = transactionEvents;
    expect(selectionEvent.kind).toBe("selection");
    expect(leasesEvent.kind).toBe("leases");
    // Consecutive: nothing from the nested transaction interleaved between them.
    expect(leasesEvent.revision).toBe(selectionEvent.revision + 1);
    for (const event of rest) {
      expect(event.revision).toBeGreaterThan(leasesEvent.revision);
    }

    // The full recorded sequence is strictly increasing with no duplicates.
    const revisions = events.map((event) => event.revision);
    expect(new Set(revisions).size).toBe(revisions.length);
    for (let i = 1; i < revisions.length; i += 1) {
      expect(revisions[i]).toBeGreaterThan(revisions[i - 1]);
    }

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - A3: compat ranks are incarnation-scoped", () => {
  it('two windows that both call their session "s1" rank by the authority\'s own observation order, not a shared ordinal', () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    if (!attachA.ok) throw new Error("expected A to attach");
    const seqB = engine.allocateAttachSeq("B");
    const attachB = engine.attach("B", attachRequest(seqB, []));
    if (!attachB.ok) throw new Error("expected B to attach");

    // A establishes its "s1" first; B's "s1" is observed later, so B's ordinal
    // is strictly newer even though the session ids collide.
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      sessionEvidence("H", "s1", "established", 0),
    );
    engine.ingestEvidence(
      "B",
      attachB.incarnationId,
      sessionEvidence("H", "s1", "established", 0),
    );

    engine.ingestEvidence(
      "B",
      attachB.incarnationId,
      compatCompatible("H", "s1"),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("dead");

    // A's older session reports incompatible on ITS "s1". If ranks were
    // shared by session id, this would tie (latest-received wins) and flip
    // B's live host to dead.
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      compatIncompatible("H", "s1", INCOMPAT_DETAIL),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("dead");

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - A4: identity transition keeps an active local outage", () => {
  it("a deliberate local restart spanning a sign-out is not blindly cleared, and the ceiling still counts from the ORIGINAL start", async () => {
    const clock = createFakeAuthorityClock(0);
    const fleet = new InMemoryHostFleetSource({
      revision: 0,
      identityGeneration: 0,
      localHostId: "local-1",
      hosts: [fleetHost("local-1", "local")],
    });
    let identityState = { identityKey: "acct-A", generation: 0 };
    const identityListeners = new Set<
      (identity: { identityKey: string | null; generation: number }) => void
    >();
    const identity: AuthorityIdentitySource = {
      current: () => identityState,
      onChanged: (listener) => {
        identityListeners.add(listener);
        return { dispose: () => identityListeners.delete(listener) };
      },
    };
    let outageState = false;
    const outageListeners = new Set<(inExpectedOutage: boolean) => void>();
    const outage: LocalHostOutageSignal = {
      inExpectedOutage: () => outageState,
      onChanged: (listener) => {
        outageListeners.add(listener);
        return { dispose: () => outageListeners.delete(listener) };
      },
    };
    const engine = new SelectionAuthorityEngineImpl({
      // Provisionable, and settled before the restart - see the D5 suite's
      // note: a host a user restarts is a host that was up.
      localHostEnsure: readyLocalHostEnsurePort(),
      fleet,
      identity,
      localOutage: outage,
      clock,
      newIncarnationId: createIncrementingIncarnationIds(),
      log: silentAuthorityLog,
      poolConfigured: false,
    });
    await Promise.resolve();

    outageState = true;
    for (const listener of Array.from(outageListeners)) listener(true);
    expect(findLease(engine.snapshot().leases, "local-1")?.status).toBe(
      "restarting-expected",
    );

    clock.advance(1000);

    // The new-generation fleet is already available by the time the identity
    // transition runs, so the local host is still a member afterwards. No new
    // outage edge fires.
    fleet.publish(1, "local-1", [fleetHost("local-1", "local")]);
    identityState = { identityKey: "acct-B", generation: 1 };
    for (const listener of Array.from(identityListeners))
      listener(identityState);

    expect(findLease(engine.snapshot().leases, "local-1")?.status).toBe(
      "restarting-expected",
    );

    // The ceiling counts from the ORIGINAL start (t=0), not from the
    // transition (t=1000): 1000ms elapsed already, so only CEILING - 1000
    // more is needed to lapse it.
    clock.advance(LOCAL_EXPECTED_OUTAGE_CEILING_MS - 1000 - 1);
    expect(findLease(engine.snapshot().leases, "local-1")?.status).toBe(
      "restarting-expected",
    );

    clock.advance(2);
    expect(findLease(engine.snapshot().leases, "local-1")?.status).not.toBe(
      "restarting-expected",
    );

    engine.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - closure round: drain guard orders delivery across listeners", () => {
  it("every listener receives revision N before ANY listener receives revision N+1, even when listener 1 re-enters synchronously", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H1", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, fleet } = authority;

    const delivered: Array<{ listenerIndex: number; revision: number }> = [];
    let reentered = false;
    // Listener 1 re-enters the engine mid-delivery by publishing a fleet
    // snapshot, which stages a second leasesChanged event. The drain guard
    // (`if (this.draining) return;`) is what stops that nested transaction
    // from being delivered inline, ahead of listener 2 seeing the first one.
    engine.onLeasesChanged((event) => {
      delivered.push({ listenerIndex: 0, revision: event.revision });
      if (!reentered) {
        reentered = true;
        fleet.publish(0, null, [
          fleetHost("H1", "remote"),
          fleetHost("H2", "remote"),
          fleetHost("H3", "remote"),
        ]);
      }
    });
    engine.onLeasesChanged((event) => {
      delivered.push({ listenerIndex: 1, revision: event.revision });
    });

    fleet.publish(0, null, [
      fleetHost("H1", "remote"),
      fleetHost("H2", "remote"),
    ]);

    expect(delivered.length).toBe(4);
    const firstRevision = delivered[0].revision;
    const secondRevision = delivered[2].revision;
    expect(secondRevision).toBeGreaterThan(firstRevision);
    expect(delivered).toEqual([
      { listenerIndex: 0, revision: firstRevision },
      { listenerIndex: 1, revision: firstRevision },
      { listenerIndex: 0, revision: secondRevision },
      { listenerIndex: 1, revision: secondRevision },
    ]);

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - A5: tombstone seen-ids are pruned on fleet removal", () => {
  it("a replayed tombstoneId opens a NEW episode once the host has left and rejoined the fleet", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, fleet } = authority;
    const seqA = engine.allocateAttachSeq("A");
    const attachA = engine.attach("A", attachRequest(seqA, []));
    if (!attachA.ok) throw new Error("expected attach to succeed");

    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      restartIntent("H", "tomb-1", null, 0),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe(
      "restarting-expected",
    );

    clock.advance(RESTART_INTENT_EPISODE_MS + 1);
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe(
      "restarting-expected",
    );

    fleet.publish(0, null, []);
    expect(findLease(engine.snapshot().leases, "H")).toBeUndefined();

    fleet.publish(0, null, [fleetHost("H", "remote")]);
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("connecting");

    // Same tombstoneId, replayed after the host rejoined: without pruning the
    // seen-id set on removal, this would be a no-op forever.
    engine.ingestEvidence(
      "A",
      attachA.incarnationId,
      restartIntent("H", "tomb-1", null, clock.now()),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe(
      "restarting-expected",
    );

    authority.dispose();
  });
});

// ------------------------------------------------------- :803 owed pins
// `pruneEvidenceOutsideFleet` clears a deregistered host's evidence, but an
// in-flight compat probe / restart notification / dial report landing
// afterwards recreates it through `hostEvidence`. The next snapshot does not
// repair this - if the same durable host id re-registers, the prune finds it
// a member and deletes nothing, so it inherits its pre-removal state.
// `dropsAsOutsideFleet` closes the gap; session evidence is deliberately
// exempt (invariant 5), and it composes with `pruneEvidenceOutsideFleet`
// rather than narrowing C4's live-session suppression inside `ingestDial`.

describe("SelectionAuthorityEngineImpl - dropsAsOutsideFleet gates late evidence for a removed host (:803 fix)", () => {
  it("R2a-control: prune genuinely clears a verdict when no late report arrives", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("X", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "A");

    engine.ingestEvidence(
      "A",
      incarnation,
      compatIncompatible("X", null, INCOMPAT_DETAIL),
    );
    expect(findLease(engine.snapshot().leases, "X")?.status).toBe("dead");

    // X leaves the fleet: the prune clears its evidence outright.
    fleet.publish(0, "L", [fleetHost("L", "local")]);
    expect(findLease(engine.snapshot().leases, "X")).toBeUndefined();

    // X rejoins with NO late report in between. This is the positive control
    // the harm arms below lean on: it proves the prune really cleared, so a
    // `dead` verdict below is attributable to the late report and nothing
    // else.
    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("X", "remote")]);
    expect(findLease(engine.snapshot().leases, "X")?.status).toBe("connecting");

    authority.dispose();
  });

  it("R2a: a late compat verdict survives deregistration and is inherited on re-registration", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("X", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "A");

    fleet.publish(0, "L", [fleetHost("L", "local")]);
    expect(findLease(engine.snapshot().leases, "X")).toBeUndefined();

    // The probe that was in flight when X was deregistered lands now. Without
    // the gate, `hostEvidence` recreates the entry the prune just deleted.
    engine.ingestEvidence(
      "A",
      incarnation,
      compatIncompatible("X", null, INCOMPAT_DETAIL),
    );

    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("X", "remote")]);
    expect(findLease(engine.snapshot().leases, "X")?.status).toBe("connecting");

    authority.dispose();
  });

  it("R2b: a late restart-intent re-anchors an episode on a re-registered host", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("X", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "A");

    engine.ingestEvidence(
      "A",
      incarnation,
      restartIntent("X", "tomb-1", null, 0),
    );
    expect(findLease(engine.snapshot().leases, "X")?.status).toBe(
      "restarting-expected",
    );

    fleet.publish(0, "L", [fleetHost("L", "local")]);
    // Replay of the SAME tombstone: ordinarily an ignored duplicate
    // (mechanism 7), but without the gate the prune erased the memory of
    // having seen it, so the replay anchors a fresh episode.
    engine.ingestEvidence(
      "A",
      incarnation,
      restartIntent("X", "tomb-1", null, 0),
    );
    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("X", "remote")]);
    expect(findLease(engine.snapshot().leases, "X")?.status).toBe("connecting");

    authority.dispose();
  });

  it("R2c: late dial refusals rebuild a death streak on a host outside the fleet", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("X", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "A");

    fleet.publish(0, "L", [fleetHost("L", "local")]);
    killHostWithRefusals(engine, "A", incarnation, "X");
    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("X", "remote")]);
    expect(findLease(engine.snapshot().leases, "X")?.status).toBe("connecting");

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - hasFleetAnswer distinguishes an answered [] from no answer yet (:803 fix)", () => {
  it("lets the pool serve after this account's read fails while retaining evidence until membership arrives", () => {
    const authority = createTestAuthority({
      initialFleet: EMPTY_FLEET_SEED,
      initialIdentityKey: "account",
      clock: createFakeAuthorityClock(0),
      poolConfigured: true,
    });
    const { engine, fleet } = authority;
    const window = attachReporter(engine, "window");
    poolOpen(authority, window);

    fleet.publishReadFailed(1);
    expect(engine.snapshot().servingPeer).toBeNull();
    fleet.publishReadFailed(0);
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });

    engine.ingestEvidence(
      "window",
      window,
      compatIncompatible("X", null, INCOMPAT_DETAIL),
    );
    fleet.publish(0, null, [
      fleetHost("X", "remote"),
      fleetHost("P", "remote"),
    ]);
    establish(authority, window, "P", "p-1");
    const answered = engine.snapshot();
    expect(findLease(answered.leases, "X")?.dead?.reason).toBe("incompatible");
    expect(answered.servingPeer).toEqual({ kind: "computer", hostId: "P" });

    fleet.publishReadFailed(0);
    expect(engine.snapshot()).toEqual(answered);
    authority.dispose();
  });

  it("R2d: evidence arriving BEFORE the registry's first answer is kept", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: { identityGeneration: 0, localHostId: null, hosts: [] },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "A");

    expect(engine.snapshot().leases).toHaveLength(0);
    engine.ingestEvidence(
      "A",
      incarnation,
      compatIncompatible("X", null, INCOMPAT_DETAIL),
    );

    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("X", "remote")]);
    const lease = findLease(engine.snapshot().leases, "X");
    expect(lease?.status).toBe("dead");
    expect(lease?.dead?.reason).toBe("incompatible");

    authority.dispose();
  });

  it("keeps an early session loss only for computers confirmed by the first fleet answer", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: { identityGeneration: 0, localHostId: null, hosts: [] },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "window");
    for (const id of ["computer", "sandbox", "absent"]) {
      establish(authority, incarnation, id, id);
      engine.ingestEvidence(
        "window",
        incarnation,
        sessionEvidence(id, id, "lost", clock.now()),
      );
    }
    clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS - 1);
    const hosts = [
      fleetHost("computer", "remote"),
      { hostId: "sandbox", kind: "sandbox", teamOwned: false, route: "relay" },
    ] as const;
    fleet.publish(0, null, hosts);
    expect(findLease(engine.snapshot().leases, "computer")?.status).toBe(
      "connecting",
    );
    clock.advance(1);
    expect(findLease(engine.snapshot().leases, "computer")?.status).toBe(
      "dead",
    );
    expect(findLease(engine.snapshot().leases, "sandbox")?.status).toBe(
      "connecting",
    );
    fleet.publish(0, null, [...hosts, fleetHost("absent", "remote")]);
    expect(findLease(engine.snapshot().leases, "absent")?.status).toBe(
      "connecting",
    );
    authority.dispose();
  });

  it("a cold start whose first answer is an empty fleet drops a late verdict", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: { identityGeneration: 0, localHostId: null, hosts: [] },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "A");

    // The registry ANSWERS, and the answer is "this account has no hosts".
    // Nothing about the fleet's CONTENT changed here - only that it is now
    // KNOWN, which is the discriminator R2d's empty seed cannot draw: a
    // PUBLISHED snapshot is always an answer, even an empty one.
    fleet.publish(0, null, []);

    engine.ingestEvidence(
      "A",
      incarnation,
      compatIncompatible("X", null, INCOMPAT_DETAIL),
    );

    fleet.publish(0, null, [fleetHost("X", "remote")]);
    expect(findLease(engine.snapshot().leases, "X")?.status).toBe("connecting");

    authority.dispose();
  });

  it("construction seeded with a non-empty fleet counts as answered; an empty seed does not", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "A");

    // The seed already names a host, so - unlike R2d's empty seed - this
    // counts as answered from CONSTRUCTION: a late report for a host outside
    // it is dropped immediately, with no publish needed to arm the gate.
    engine.ingestEvidence(
      "A",
      incarnation,
      compatIncompatible("X", null, INCOMPAT_DETAIL),
    );

    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("X", "remote")]);
    expect(findLease(engine.snapshot().leases, "X")?.status).toBe("connecting");

    authority.dispose();
  });

  it("an identity transition resets the answer flag: a fresh window accepts evidence again", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("X", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, identity, fleet } = authority;

    // PREMISE: account A's seed already names X, so A has answered - X is a
    // member and derives an ordinary lease.
    expect(findLease(engine.snapshot().leases, "X")?.status).toBe("connecting");

    // Switch accounts. B's fleet has not arrived, so B has answered nothing -
    // the transition must put the flag back rather than carry A's forward.
    identity.set("acct-2");
    expect(engine.snapshot().leases).toHaveLength(0);

    const incarnation = attachReporter(engine, "A");
    engine.ingestEvidence(
      "A",
      incarnation,
      compatIncompatible("Y", null, INCOMPAT_DETAIL),
    );

    // B's first answer names Y: the verdict ingested during B's unknown
    // window must have been kept, which is only visible once it is credited
    // into a real lease on the far side.
    fleet.publish(1, null, [fleetHost("Y", "remote")]);
    const lease = findLease(engine.snapshot().leases, "Y");
    expect(lease?.status).toBe("dead");
    expect(lease?.dead?.reason).toBe("incompatible");

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - derivation precedence", () => {
  it("a usable local host outranks a usable remote host that precedes it in fleet order", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("R", "remote"), fleetHost("L", "local")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: readyLocalHostEnsurePort(),
    });
    const { engine } = authority;
    const attach = engine.attach(
      "window",
      attachRequest(engine.allocateAttachSeq("window"), [
        liveSession("R", "r"),
        { hostId: "L", sessionId: "l", transportKind: "local-ws" },
      ]),
    );
    if (!attach.ok) throw new Error("expected attach to succeed");
    expect(attach.snapshot).toMatchObject({
      targetHostId: "L",
      effectiveHostId: "L",
      servingPeer: { kind: "computer", hostId: "L" },
      leases: [
        { hostId: "R", status: "ready" },
        { hostId: "L", status: "ready" },
      ],
    });

    authority.dispose();
  });
});

// ------------------------------------------------------- P1.3 owed pins
// (host-lifecycle redesign, ticket P1.3 test brief).

function attachReporter(
  engine: SelectionAuthorityEngineImpl,
  reporterId: string,
): string {
  const seq = engine.allocateAttachSeq(reporterId);
  const attach = engine.attach(reporterId, attachRequest(seq, []));
  if (!attach.ok) throw new Error(`expected attach ${reporterId} to succeed`);
  return attach.incarnationId;
}

function killHostWithRefusals(
  engine: SelectionAuthorityEngineImpl,
  reporterId: string,
  incarnationId: string,
  hostId: string,
): void {
  for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
    engine.ingestEvidence(
      reporterId,
      incarnationId,
      dialRefusal(hostId, `${hostId}-kill-${i}`, i),
    );
  }
}

function lastSelectionChange(
  events: readonly { kind: string; change?: SelectionChange }[],
): SelectionChange {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.kind === "selection" && event.change !== undefined) {
      return event.change;
    }
  }
  throw new Error("expected a selection event");
}

interface DeferredEnsure {
  readonly port: LocalHostEnsurePort;
  readonly calls: { count: number };
  resolve(ok: boolean): Promise<void>;
  /** Resolves the pending ensure as a DEFERRAL - the lane was busy, nothing ran. */
  resolveDeferred(): Promise<void>;
}

function createDeferredEnsure(): DeferredEnsure {
  const calls = { count: 0 };
  type Outcome =
    | { ok: true }
    | { ok: false; reason: string; deferred: boolean };
  const pending: PromiseWithResolvers<Outcome>[] = [];
  async function complete(outcome: Outcome): Promise<void> {
    const request = pending.shift();
    if (request === undefined) throw new Error("no pending ensure");
    request.resolve(outcome);
    await request.promise;
  }
  return {
    port: {
      ensureReady: () => {
        calls.count += 1;
        const request = Promise.withResolvers<Outcome>();
        pending.push(request);
        return request.promise;
      },
    },
    calls,
    resolve: (ok: boolean) =>
      complete(
        ok
          ? { ok: true }
          : { ok: false, reason: "ensure-failed", deferred: false },
      ),
    resolveDeferred: () =>
      complete({ ok: false, reason: "lifecycle-lane-busy", deferred: true }),
  };
}

function assertEmptyIff(input: {
  readonly effectiveHostId: string | null;
  readonly leases: readonly HostLeaseSnapshot[];
  readonly ensureUnavailableOrFailed: boolean;
}): void {
  const anyUsable = input.leases.some(isUsableForSelection);
  const isEmpty = input.effectiveHostId === null;
  const shouldBeEmpty = !anyUsable && input.ensureUnavailableOrFailed;
  expect(isEmpty).toBe(shouldBeEmpty);
}

describe("SelectionAuthorityEngineImpl - P1.3 failover scenarios", () => {
  it("fails over immediately when the local host dies", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("R", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");
    engine.ingestEvidence("A", incarnation, {
      ...sessionEvidence("L", "s1", "established", clock.now()),
      transportKind: "local-ws",
    });
    await ensure.resolve(true);
    expect(engine.snapshot().effectiveHostId).toBe("L");

    engine.ingestEvidence("A", incarnation, {
      ...sessionEvidence("L", "s1", "lost", clock.now()),
      transportKind: "local-ws",
    });
    killHostWithRefusals(engine, "A", incarnation, "L");
    await ensure.resolve(false);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("dead");
    expect(engine.snapshot().effectiveHostId).toBe("R");
    expect(lastSelectionChange(authority.events).cause).toBe("failover");

    authority.dispose();
  });

  it("reports recovery when the local host completes its 20 s stability window", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("R", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");
    await ensure.resolve(false);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("dead");
    expect(engine.snapshot().effectiveHostId).toBe("R");

    engine.ingestEvidence(
      "A",
      incarnation,
      dialOutcome("L", "revive", "success", clock.now()),
    );
    expect(engine.snapshot().effectiveHostId).toBe("R");

    clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1);
    expect(engine.snapshot().effectiveHostId).toBe("R");

    clock.advance(1);
    expect(engine.snapshot().effectiveHostId).toBe("L");
    expect(lastSelectionChange(authority.events).cause).toBe("recovery");

    authority.dispose();
  });

  it("A3: fallback restart while FailedOver → no third-host hop (M6)", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [
          fleetHost("L", "local"),
          fleetHost("R1", "remote"),
          fleetHost("R2", "remote"),
        ],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");
    await ensure.resolve(false);
    expect(engine.snapshot().effectiveHostId).toBe("R1");
    expect(findLease(engine.snapshot().leases, "R2")?.status).toBe(
      "connecting",
    );
    engine.ingestEvidence(
      "A",
      incarnation,
      dialOutcome("R1", "r1-ok", "success", clock.now()),
    );

    engine.ingestEvidence(
      "A",
      incarnation,
      restartIntent("R1", "tomb-fallback", null, clock.now()),
    );
    expect(findLease(engine.snapshot().leases, "R1")?.status).toBe(
      "restarting-expected",
    );
    expect(engine.snapshot().effectiveHostId).toBe("R1");

    expect(
      Math.max(FAILOVER_CANDIDATE_STABILITY_MS, RETURN_TO_TARGET_STABILITY_MS) +
        5_000,
    ).toBeLessThan(RESTART_INTENT_EPISODE_MS);
    clock.advance(
      Math.max(FAILOVER_CANDIDATE_STABILITY_MS, RETURN_TO_TARGET_STABILITY_MS) +
        5_000,
    );
    expect(engine.snapshot().effectiveHostId).toBe("R1");

    const afterRestart = authority.events.filter(
      (event) => event.kind === "selection",
    );
    for (const event of afterRestart) {
      expect(event.change.effectiveHostId).not.toBe("R2");
    }
    expect(engine.snapshot().effectiveHostId).toBe("R1");

    authority.dispose();
  });

  it("retries local provisioning after cooldown and keeps serving from the remote during startup", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("R", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");
    expect(ensure.calls.count).toBe(1);

    await ensure.resolve(false);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("dead");
    expect(engine.snapshot().effectiveHostId).toBe("R");

    // Cooldown lapses while R is serving: L automatically requests ensure #2,
    // and R keeps serving while L's ensure is in flight.
    clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
    expect(ensure.calls.count).toBe(2);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("connecting");
    expect(engine.snapshot().effectiveHostId).toBe("R");
    clock.advance(RETURN_TO_TARGET_STABILITY_MS);
    expect(engine.snapshot().effectiveHostId).toBe("R");

    // When R dies while L is already booting, L becomes effective immediately
    // with no third ensure stacked on the one in flight.
    killHostWithRefusals(engine, "A", incarnation, "R");
    expect(ensure.calls.count).toBe(2);
    expect(engine.snapshot().effectiveHostId).toBe("L");

    authority.dispose();
  });

  it("does not hold a return-to-target behind an incumbent that has itself died", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("R", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");
    await ensure.resolve(false);
    expect(engine.snapshot().targetHostId).toBe("L");
    expect(engine.snapshot().effectiveHostId).toBe("R");

    engine.ingestEvidence(
      "A",
      incarnation,
      dialOutcome("L", "revive", "success", clock.now()),
    );
    expect(engine.snapshot().effectiveHostId).toBe("R");
    clock.advance(3_000);
    expect(engine.snapshot().effectiveHostId).toBe("R");

    killHostWithRefusals(engine, "A", incarnation, "R");
    expect(findLease(engine.snapshot().leases, "R")?.status).toBe("dead");
    expect(engine.snapshot().effectiveHostId).toBe("L");
    expect(lastSelectionChange(authority.events).cause).toBe("recovery");

    authority.dispose();
  });

  it.each([false, true])(
    "a local identity swap waits for the new target only when the booting incumbent has a live session (live = %s)",
    (live) => {
      const clock = createFakeAuthorityClock(0);
      const ensure = createDeferredEnsure();
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: "L1",
          hosts: [fleetHost("L1", "local")],
        },
        initialIdentityKey: "acct-1",
        clock,
        localHostEnsure: ensure.port,
      });
      const { engine, fleet } = authority;
      const window = attachReporter(engine, "window");
      if (live) establish(authority, window, "L1", "s-local");
      expect(ensure.calls.count).toBe(1);
      expect(engine.snapshot().effectiveHostId).toBe("L1");

      fleet.publish(0, "L2", [
        fleetHost("L1", "remote"),
        fleetHost("L2", "local"),
      ]);
      if (live) {
        clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1);
        expect(engine.snapshot().effectiveHostId).toBe("L1");
        clock.advance(1);
      }
      expect(engine.snapshot().effectiveHostId).toBe("L2");
      authority.dispose();
    },
  );
});

describe("SelectionAuthorityEngineImpl - P1.3 empty-set unification", () => {
  it("no local host + all remotes dead → ∅ (ensure unavailable)", () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("R1", "remote"), fleetHost("R2", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const incarnation = attachReporter(authority.engine, "A");
    killHostWithRefusals(authority.engine, "A", incarnation, "R1");
    killHostWithRefusals(authority.engine, "A", incarnation, "R2");

    const snapshot = authority.engine.snapshot();
    expect(snapshot.effectiveHostId).toBeNull();
    expect(ensure.calls.count).toBe(0);
    assertEmptyIff({
      effectiveHostId: snapshot.effectiveHostId,
      leases: snapshot.leases,
      ensureUnavailableOrFailed: true,
    });

    authority.dispose();
  });

  it("local dead + ensure in flight → NOT ∅ (local lease is connecting)", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const incarnation = attachReporter(authority.engine, "A");
    killHostWithRefusals(authority.engine, "A", incarnation, "L");

    expect(ensure.calls.count).toBe(1);
    const snapshot = authority.engine.snapshot();
    expect(findLease(snapshot.leases, "L")?.status).toBe("connecting");
    expect(snapshot.effectiveHostId).toBe("L");
    assertEmptyIff({
      effectiveHostId: snapshot.effectiveHostId,
      leases: snapshot.leases,
      ensureUnavailableOrFailed: false,
    });

    authority.dispose();
  });

  it("local dead + ensure failed inside cooldown + remotes dead → ∅", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("R", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const incarnation = attachReporter(authority.engine, "A");
    killHostWithRefusals(authority.engine, "A", incarnation, "R");
    killHostWithRefusals(authority.engine, "A", incarnation, "L");
    await ensure.resolve(false);

    const snapshot = authority.engine.snapshot();
    expect(findLease(snapshot.leases, "L")?.status).toBe("dead");
    expect(snapshot.effectiveHostId).toBeNull();
    assertEmptyIff({
      effectiveHostId: snapshot.effectiveHostId,
      leases: snapshot.leases,
      ensureUnavailableOrFailed: true,
    });

    authority.dispose();
  });

  it("after ensure cooldown lapses, ensure is retried", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const incarnation = attachReporter(authority.engine, "A");
    killHostWithRefusals(authority.engine, "A", incarnation, "L");
    await ensure.resolve(false);
    expect(ensure.calls.count).toBe(1);
    expect(authority.engine.snapshot().effectiveHostId).toBeNull();

    clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
    expect(ensure.calls.count).toBe(2);

    authority.dispose();
  });

  it("ensure succeeds → local becomes usable and is adopted", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const incarnation = attachReporter(authority.engine, "A");
    killHostWithRefusals(authority.engine, "A", incarnation, "L");
    expect(ensure.calls.count).toBe(1);
    await ensure.resolve(true);

    // Pin the streak-clear as the ONLY explanation for usability: without
    // it, `stage()` would see local still `dead` after the commit and
    // re-request ensure, making the lease read `connecting` (also usable)
    // via a second in-flight call rather than via a proven-alive local.
    // A re-request here would defeat this assertion, not merely add noise.
    expect(ensure.calls.count).toBe(1);

    const snapshot = authority.engine.snapshot();
    const local = findLease(snapshot.leases, "L");
    if (local === undefined) throw new Error("expected local lease");
    expect(isUsableForSelection(local)).toBe(true);
    expect(snapshot.effectiveHostId).toBe("L");
    assertEmptyIff({
      effectiveHostId: snapshot.effectiveHostId,
      leases: snapshot.leases,
      ensureUnavailableOrFailed: false,
    });

    authority.dispose();
  });
});

// --------------------------------------------- P3.2: D13 at the derivation
describe("SelectionAuthorityEngineImpl - P3.2 D13: incompatible is never a candidate", () => {
  it("failover skips an incompatible remote and takes the healthy host BEHIND it in fleet order", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [
          fleetHost("P", "remote"),
          fleetHost("X", "remote"),
          fleetHost("Y", "remote"),
        ],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");
    expect(engine.snapshot().effectiveHostId).toBe("P");
    engine.ingestEvidence(
      "A",
      incarnation,
      compatIncompatible("X", null, INCOMPAT_DETAIL),
    );
    expect(findLease(engine.snapshot().leases, "X")?.dead?.reason).toBe(
      "incompatible",
    );

    killHostWithRefusals(engine, "A", incarnation, "P");
    clock.advance(0);

    expect(engine.snapshot().effectiveHostId).toBe("Y");
    expect(lastSelectionChange(authority.events).cause).toBe("failover");

    authority.dispose();
  });

  it("fails over when an update makes the effective host incompatible", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("P", "remote"), fleetHost("Y", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");
    expect(engine.snapshot().effectiveHostId).toBe("P");

    engine.ingestEvidence(
      "A",
      incarnation,
      compatIncompatible("P", null, INCOMPAT_DETAIL),
    );
    clock.advance(0);

    expect(findLease(engine.snapshot().leases, "P")?.dead?.reason).toBe(
      "incompatible",
    );
    expect(engine.snapshot().effectiveHostId).toBe("Y");
    expect(lastSelectionChange(authority.events).cause).toBe("failover");

    authority.dispose();
  });

  it("with no candidates behind it, the local target reaches ∅ carrying the detail the update-host modal names it by", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: readyLocalHostEnsurePort(),
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");
    expect(engine.snapshot().effectiveHostId).toBe("L");

    engine.ingestEvidence(
      "A",
      incarnation,
      compatIncompatible("L", null, INCOMPAT_DETAIL),
    );
    clock.advance(0);

    const snapshot = engine.snapshot();
    expect(snapshot.effectiveHostId).toBeNull();
    expect(snapshot.targetHostId).toBe("L");
    const lease = findLease(snapshot.leases, "L");
    expect(lease?.dead?.reason).toBe("incompatible");
    expect(
      lease?.dead?.reason === "incompatible" ? lease.dead.detail : null,
    ).toEqual(INCOMPAT_DETAIL);

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - local proof-of-life clears the ensure cooldown (P5.2)", () => {
  it("T1/P1: a dial success for the local host during cooldown clears the dead(offline) lease", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");
    killHostWithRefusals(engine, "A", incarnation, "L");
    await ensure.resolve(false);
    const before = findLease(engine.snapshot().leases, "L");
    expect(before?.status).toBe("dead");
    expect(before?.dead?.reason).toBe("offline");

    engine.ingestEvidence(
      "A",
      incarnation,
      dialOutcome("L", "recover-1", "success", 1),
    );

    const after = findLease(engine.snapshot().leases, "L");
    expect(after?.status).not.toBe("dead");

    authority.dispose();
  });

  it("T2/P2: an ensure failure that lands AFTER a local proof of life does not re-arm the cooldown", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");
    killHostWithRefusals(engine, "A", incarnation, "L");
    expect(ensure.calls.count).toBe(1);

    // Proof of life lands while the ensure request is still in flight.
    engine.ingestEvidence(
      "A",
      incarnation,
      dialOutcome("L", "recover-1", "success", 1),
    );

    // The ensure completes afterwards with a failure that post-dates the proof.
    await ensure.resolve(false);

    const after = findLease(engine.snapshot().leases, "L");
    expect(after?.status).not.toBe("dead");

    authority.dispose();
  });

  it("T3a/P3: a remote proof of life does not clear the local host's cooldown", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("R", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");
    killHostWithRefusals(engine, "A", incarnation, "L");
    await ensure.resolve(false);
    expect(findLease(engine.snapshot().leases, "L")?.dead?.reason).toBe(
      "offline",
    );

    engine.ingestEvidence(
      "A",
      incarnation,
      dialOutcome("R", "r-proof-1", "success", 1),
    );

    const after = findLease(engine.snapshot().leases, "L");
    expect(after?.status).toBe("dead");
    expect(after?.dead?.reason).toBe("offline");

    authority.dispose();
  });
  it("T4/addendum: a cooldown cleared by a live session does not resurface once that session is lost", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");
    killHostWithRefusals(engine, "A", incarnation, "L");
    await ensure.resolve(false);
    expect(findLease(engine.snapshot().leases, "L")?.dead?.reason).toBe(
      "offline",
    );

    // A session establishes for the local host - stronger evidence than a
    // dial, and it clears the cooldown the same as T1. While it lives the
    // live-session arm pins the lease `ready` regardless of the cooldown, so
    // this window alone proves nothing about whether the cooldown was
    // actually cleared.
    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("L", "s1", "established", 1),
    );
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("ready");

    // The discriminator: once the session goes away, the cooldown must not
    // resurface. If the clear had not happened, losing the session would fall
    // straight through to the still-armed dead(offline) lease.
    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("L", "s1", "lost", 1),
    );
    const after = findLease(engine.snapshot().leases, "L");
    expect(after?.status).not.toBe("dead");

    authority.dispose();
  });

  it("T4/addendum: an attach-inventory announcement for the local host also clears the cooldown", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine } = authority;
    const incarnationA = attachReporter(engine, "A");
    killHostWithRefusals(engine, "A", incarnationA, "L");
    await ensure.resolve(false);
    expect(findLease(engine.snapshot().leases, "L")?.dead?.reason).toBe(
      "offline",
    );

    // A second reporter attaches with the local host already live in its
    // inventory - `installInventory` runs the same proof-of-life path for it.
    const seqB = engine.allocateAttachSeq("B");
    const attachB = engine.attach(
      "B",
      attachRequest(seqB, [liveSession("L", "s-inv")]),
    );
    if (!attachB.ok) throw new Error("expected attach B to succeed");

    const after = findLease(engine.snapshot().leases, "L");
    expect(after?.status).not.toBe("dead");

    authority.dispose();
  });
});

// ------------------------------------------------------- :1799 owed pins
// `completeLocalEnsure` used to match a completion to its request by object
// identity alone. Re-enrolment / a PID-metadata change can republish the
// fleet at the SAME `identityGeneration` with a different `localHostId`
// (A -> B); the token's generation still matches, so neither the identity
// fence nor the object-identity check sees the swap, and A's in-flight
// completion lands into a fleet whose local host is B. The fix compares
// `token.hostId` to the CURRENT `this.fleet.localHostId` and discards a
// mismatch - clearing the token too, which is a second, separately
// assertable defect: while it stood, `requestLocalEnsureIfDown` refused to
// start anything, so B could not ask for its own ensure until A's ceiling
// lapsed.

describe("SelectionAuthorityEngineImpl - completeLocalEnsure fences on the local host across a swap (:1799 fix)", () => {
  it("R1a: a successful ensure for A credits A after the local host became B", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "A",
        hosts: [fleetHost("A", "local"), fleetHost("R", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "rep");

    killHostWithRefusals(engine, "rep", incarnation, "R");
    killHostWithRefusals(engine, "rep", incarnation, "A");
    expect(ensure.calls.count).toBe(1);

    // PREMISE, asserted positively before the harm: the local host really is
    // A right now, and A's lease reads `connecting` only because the
    // engine's own ensure is in flight (D14) - never because anything
    // observed A alive.
    expect(engine.snapshot().targetHostId).toBe("A");
    expect(findLease(engine.snapshot().leases, "A")?.status).toBe("connecting");

    // Re-enrolment: same identity generation, local host becomes B, A's
    // registry row survives as a remote.
    fleet.publish(0, "B", [
      fleetHost("B", "local"),
      fleetHost("A", "remote"),
      fleetHost("R", "remote"),
    ]);
    expect(engine.snapshot().targetHostId).toBe("B");
    // A is now a REMOTE with its refusal streak intact, so it derives `dead`.
    // This is the state the stale completion must not be able to undo.
    expect(findLease(engine.snapshot().leases, "A")?.status).toBe("dead");

    await ensure.resolve(true);

    // THE HARM the fence closes: A was credited with proof of life by a
    // request that was about A but completed into a fleet whose local host
    // is B.
    const aLease = findLease(engine.snapshot().leases, "A");
    if (aLease === undefined) throw new Error("expected a lease for A");
    expect(aLease.status).toBe("dead");
    expect(isUsableForSelection(aLease)).toBe(false);
    expect(ensure.calls.count).toBe(2);

    authority.dispose();
  });

  it("R1b/R1c: a failed ensure for A arms the cooldown against B, and B cannot ask for its own", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "A",
        hosts: [fleetHost("A", "local")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "rep");
    killHostWithRefusals(engine, "rep", incarnation, "A");
    expect(ensure.calls.count).toBe(1);

    fleet.publish(0, "B", [fleetHost("B", "local"), fleetHost("A", "remote")]);
    expect(engine.snapshot().targetHostId).toBe("B");

    await ensure.resolve(false);

    // B is local and never dialed: it WANTS an ensure. A second call means B
    // got to ask for itself; one call would mean A's failure armed the
    // cooldown over it instead - and clearing the token is what lets B ask at
    // all rather than waiting out A's ceiling.
    expect(ensure.calls.count).toBe(2);
    expect(findLease(engine.snapshot().leases, "B")?.status).toBe("connecting");

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - compat eligibility (B3)", () => {
  /**
   * Cold starts must allow a usable host with unknown compatibility. On
   * failover, prefer a proven compatible candidate even if an unprobed
   * host appears first in MRU or fleet order.
   */
  it("prefers a host proved compatible over one never probed, when failing over", async () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        // Fleet order is by hostId, so the UNPROBED host is offered first -
        // which is what makes this about ranking rather than luck.
        localHostId: "L",
        hosts: [
          fleetHost("L", "local"),
          fleetHost("A-unprobed", "remote"),
          fleetHost("B-compatible", "remote"),
        ],
      },
      initialIdentityKey: "acct-1",
      clock,
      // The local host cannot be provisioned back to life, so the engine has
      // to reach for a remote and keep it.
      localHostEnsure: unavailableLocalHostEnsurePort,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");

    engine.ingestEvidence(
      "A",
      incarnation,
      compatCompatible("B-compatible", null),
    );
    // The local host dies, so the engine must reach for a remote.
    killHostWithRefusals(engine, "A", incarnation, "L");
    // The engine's own provisioning request outranks the death arm while it is
    // in flight, so let the failed ensure settle before reading the verdict.
    await Promise.resolve();
    await Promise.resolve();
    // A candidate must be continuously usable for the damping window before
    // the engine will move onto it.
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS + 1);

    expect(engine.snapshot().effectiveHostId).toBe("B-compatible");

    authority.dispose();
  });

  /**
   * The don't-over-fix guard, and the reason this is a RANK and not a gate.
   *
   * A compat verdict is produced BY connecting, so on a cold start no host has
   * one. Making unknown ineligible - the obvious reading of "never a
   * candidate" - would make every host ineligible and ∅ universal. When
   * nothing is proved, every host is equally unknown and the previous order
   * must survive untouched.
   */
  it("still selects an unprobed host when NO host has been proved compatible", async () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [
          fleetHost("L", "local"),
          fleetHost("A-unprobed", "remote"),
          fleetHost("B-also-unprobed", "remote"),
        ],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: unavailableLocalHostEnsurePort,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");

    killHostWithRefusals(engine, "A", incarnation, "L");
    await Promise.resolve();
    await Promise.resolve();
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS + 1);

    // Fleet order, exactly as before the rank existed.
    expect(engine.snapshot().effectiveHostId).toBe("A-unprobed");

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - pool serving election", () => {
  it("waits for discovery before serving the open pool", () => {
    const clock = createFakeAuthorityClock(0);
    const empty = createTestAuthority({
      initialFleet: EMPTY_FLEET_SEED,
      initialIdentityKey: "acct-pool",
      clock,
      poolConfigured: true,
    });
    const emptyIncarnation = attachReporter(empty.engine, "empty-window");
    empty.engine.ingestEvidence(
      "empty-window",
      emptyIncarnation,
      sessionEvidence("pool", "pool-empty", "established", 0),
    );
    expect(empty.engine.snapshot().servingPeer).toBeNull();
    empty.fleet.publish(0, null, []);
    expect(empty.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    empty.dispose();
  });

  it("shows a late window the pool serving while the effective remote connects, then switches on readiness", () => {
    const remote = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("remote-1", "remote")],
      },
      initialIdentityKey: "acct-pool",
      clock: createFakeAuthorityClock(0),
      poolConfigured: true,
    });
    const incarnation = attachReporter(remote.engine, "remote-window");
    remote.engine.ingestEvidence(
      "remote-window",
      incarnation,
      sessionEvidence("pool", "pool-remote", "established", 0),
    );
    expect(remote.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    const revision = remote.events.at(-1)?.revision;
    const late = remote.engine.attach(
      "late-window",
      attachRequest(remote.engine.allocateAttachSeq("late-window"), []),
    );
    expect(parseSelectionAttachResult(late)).toMatchObject({
      ok: true,
      snapshot: {
        revision,
        effectiveHostId: "remote-1",
        servingPeer: { kind: "pool" },
        noPeerPresentation: null,
        leases: [{ hostId: "remote-1", status: "connecting" }],
      },
    });
    remote.engine.ingestEvidence(
      "remote-window",
      incarnation,
      sessionEvidence("remote-1", "remote-session", "established", 0),
    );
    expect(remote.engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "remote-1",
    });
    remote.dispose();
  });

  it("falls back to the next ready computer with or without a pool", () => {
    for (const poolConfigured of [true, false]) {
      const clock = createFakeAuthorityClock(0);
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: null,
          hosts: [
            fleetHost("computer-a", "remote"),
            fleetHost("computer-b", "remote"),
          ],
        },
        initialIdentityKey: "acct-pool",
        clock,
        poolConfigured,
      });
      const { engine } = authority;
      const incarnation = attachReporter(engine, "window");
      if (poolConfigured) {
        engine.ingestEvidence(
          "window",
          incarnation,
          sessionEvidence("pool", "pool", "established", clock.now()),
        );
      }
      engine.ingestEvidence(
        "window",
        incarnation,
        sessionEvidence("computer-a", "computer-a", "established", clock.now()),
      );
      engine.ingestEvidence(
        "window",
        incarnation,
        sessionEvidence("computer-b", "computer-b", "established", clock.now()),
      );
      expect(engine.snapshot().effectiveHostId).toBe("computer-a");
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "computer-a",
      });

      engine.ingestEvidence(
        "window",
        incarnation,
        sessionEvidence("computer-a", "computer-a", "lost", clock.now()),
      );
      killHostWithRefusals(engine, "window", incarnation, "computer-a");
      expect(engine.snapshot().effectiveHostId).toBe("computer-b");
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "computer-b",
      });
      authority.dispose();
    }
  });

  it("serves from the open pool while the only replacement computer is connecting", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [
          fleetHost("computer-a", "remote"),
          fleetHost("computer-b", "remote"),
        ],
      },
      initialIdentityKey: "acct-pool",
      clock,
      poolConfigured: true,
    });

    try {
      const { engine } = authority;
      const incarnation = attachReporter(engine, "window");
      const report = (hostId: string, transition: "established" | "lost") =>
        engine.ingestEvidence(
          "window",
          incarnation,
          sessionEvidence(hostId, hostId, transition, clock.now()),
        );

      report("pool", "established");
      report("computer-a", "established");
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "computer-a",
      });

      report("computer-a", "lost");
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "computer-a",
      });
      clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS - 1);
      expect(findLease(engine.snapshot().leases, "computer-a")?.status).toBe(
        "connecting",
      );
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "computer-a",
      });
      clock.advance(1);
      expect(findLease(engine.snapshot().leases, "computer-a")?.status).toBe(
        "dead",
      );
      expect(findLease(engine.snapshot().leases, "computer-b")?.status).toBe(
        "connecting",
      );
      expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    } finally {
      authority.dispose();
    }
  });

  it("does not re-admit a silence-declared dead computer on automatic fallback until new proof", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [
          fleetHost("incumbent", "remote"),
          fleetHost("reserve", "remote"),
        ],
      },
      initialIdentityKey: "acct-pool",
      clock,
      poolConfigured: true,
    });

    try {
      const { engine } = authority;
      const incarnation = attachReporter(engine, "window");
      const report = (
        hostId: string,
        sessionId: string,
        transition: "established" | "lost",
      ) =>
        engine.ingestEvidence("window", incarnation, {
          ...sessionEvidence(hostId, sessionId, transition, clock.now()),
          hostInstanceId: null,
        });

      report("pool", "pool-session", "established");
      report("incumbent", "incumbent-session", "established");
      report("reserve", "reserve-session", "established");
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "incumbent",
      });

      report("incumbent", "incumbent-session", "lost");
      clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "reserve",
      });
      expect(findLease(engine.snapshot().leases, "incumbent")?.status).toBe(
        "dead",
      );

      report("reserve", "reserve-session", "lost");
      killHostWithRefusals(engine, "window", incarnation, "reserve");

      expect(findLease(engine.snapshot().leases, "incumbent")?.status).toBe(
        "dead",
      );
      expect(engine.snapshot().effectiveHostId).toBeNull();
      expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });

      report("incumbent", "new-session", "established");
      clock.advance(RETURN_TO_TARGET_STABILITY_MS);
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "incumbent",
      });
    } finally {
      authority.dispose();
    }
  });

  it("holds the pool after losing the effective computer, then serves from A regardless of readiness order", () => {
    for (const readyOrder of [
      ["computer-a", "computer-b"],
      ["computer-b", "computer-a"],
    ]) {
      const clock = createFakeAuthorityClock(0);
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: null,
          hosts: [
            routedHost("incumbent", "direct"),
            fleetHost("computer-a", "remote"),
            fleetHost("computer-b", "remote"),
          ],
        },
        initialIdentityKey: "acct-pool",
        clock,
        poolConfigured: true,
      });

      try {
        const { engine } = authority;
        const incarnation = attachReporter(engine, "window");
        const report = (
          hostId: string,
          sessionId: string,
          transition: "established" | "lost",
        ) =>
          engine.ingestEvidence(
            "window",
            incarnation,
            sessionEvidence(hostId, sessionId, transition, clock.now()),
          );

        report("pool", "pool-session", "established");
        report("incumbent", "incumbent-session", "established");
        expect(engine.snapshot()).toMatchObject({
          effectiveHostId: "incumbent",
          servingPeer: { kind: "computer", hostId: "incumbent" },
        });
        report("incumbent", "incumbent-session", "lost");
        clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
        expect(findLease(engine.snapshot().leases, "incumbent")?.status).toBe(
          "dead",
        );
        expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });

        for (const hostId of readyOrder) {
          report(hostId, `${hostId}-session`, "established");
        }
        expect(findLease(engine.snapshot().leases, "computer-a")?.status).toBe(
          "ready",
        );
        expect(findLease(engine.snapshot().leases, "computer-b")?.status).toBe(
          "ready",
        );
        expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
        clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
        expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
        clock.advance(1);
        expect(engine.snapshot().servingPeer).toEqual({
          kind: "computer",
          hostId: "computer-a",
        });
      } finally {
        authority.dispose();
      }
    }
  });

  it("holds a returned remote while the local target is connecting", async () => {
    const clock = createFakeAuthorityClock(0);
    const hosts = [fleetHost("a", "remote"), fleetHost("b", "remote")];
    const authority = createTestAuthority({
      initialFleet: { identityGeneration: 0, localHostId: null, hosts },
      initialIdentityKey: "account",
      clock,
      poolConfigured: true,
      localHostEnsure: readyLocalHostEnsurePort(),
    });
    try {
      const { engine, fleet } = authority;
      const window = attachReporter(engine, "window");
      const ready = (id: string, session: string) =>
        engine.ingestEvidence("window", window, {
          ...sessionEvidence(id, session, "established", clock.now()),
          hostInstanceId: session,
        });
      ready("pool", "pool");
      ready("a", "a-before");
      ready("b", "b");
      engine.ingestEvidence(
        "window",
        window,
        sessionEvidence("a", "a-before", "lost", clock.now()),
      );
      killHostWithRefusals(engine, "window", window, "a");
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "b",
      });
      ready("a", "a-after");
      clock.advance(1_000);
      fleet.publish(0, "local", [...hosts, fleetHost("local", "local")]);
      await Promise.resolve();
      clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1_000);
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "a",
      });
      clock.advance(1_000);
      expect(engine.snapshot()).toMatchObject({
        targetHostId: "local",
        servingPeer: { kind: "computer", hostId: "a" },
      });
      expect(findLease(engine.snapshot().leases, "a")?.status).toBe("ready");
      expect(findLease(engine.snapshot().leases, "b")?.status).toBe("ready");
      expect(findLease(engine.snapshot().leases, "local")?.status).toBe(
        "connecting",
      );
      ready("local", "local-session");
      clock.advance(RETURN_TO_TARGET_STABILITY_MS);
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "local",
      });
      expect(
        authority.events
          .filter((event) => event.kind === "selection")
          .map((event) => event.change.servingPeer)
          .filter(
            (peer, index, peers) =>
              index === 0 ||
              JSON.stringify(peer) !== JSON.stringify(peers[index - 1]),
          ),
      ).toEqual([
        { kind: "pool" },
        { kind: "computer", hostId: "a" },
        { kind: "computer", hostId: "b" },
        { kind: "computer", hostId: "a" },
        { kind: "computer", hostId: "local" },
      ]);
    } finally {
      authority.dispose();
    }
  });

  it("keeps a returned computer through later remote evidence", () => {
    const clock = createFakeAuthorityClock(0);
    const options = {
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: ["a", "b", "c"].map((id) => fleetHost(id, "remote")),
      },
      initialIdentityKey: "account",
      clock,
      poolConfigured: true,
    };
    const authority = createTestAuthority(options);
    try {
      const window = attachReporter(authority.engine, "window");
      const ready = (id: string, session: string) =>
        authority.engine.ingestEvidence("window", window, {
          ...sessionEvidence(id, session, "established", clock.now()),
          hostInstanceId: session,
        });
      for (const id of ["a", "b", "c"]) ready(id, id);
      for (const id of ["a", "b"]) {
        authority.engine.ingestEvidence(
          "window",
          window,
          sessionEvidence(id, id, "lost", clock.now()),
        );
        killHostWithRefusals(authority.engine, "window", window, id);
      }
      ready("a", "a-return");
      ready("b", "b-return");
      clock.advance(RETURN_TO_TARGET_STABILITY_MS);
      const assertReturned = () => {
        expect(authority.engine.snapshot()).toMatchObject({
          effectiveHostId: "a",
          servingPeer: { kind: "computer", hostId: "a" },
        });
      };
      assertReturned();
      for (const [id, session] of [
        ["c", "c-later"],
        ["b", "b-later"],
        ["c", "c-last"],
      ]) {
        authority.engine.ingestEvidence(
          "window",
          window,
          dialOutcome(id, session, "success", clock.now()),
        );
        assertReturned();
      }
      expect(
        authority.events.filter(
          (event) =>
            event.kind === "selection" && event.change.returnedToDepartedHost,
        ),
      ).toHaveLength(1);
    } finally {
      authority.dispose();
    }
  });

  it("returns to the ready local computer after a cold ensure and failed retry", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "local",
        hosts: [fleetHost("local", "local"), fleetHost("remote", "remote")],
      },
      initialIdentityKey: "account",
      clock,
      localHostEnsure: ensure.port,
      poolConfigured: true,
    });
    try {
      const { engine } = authority;
      const window = attachReporter(engine, "window");
      await ensure.resolve(true);
      engine.ingestEvidence("window", window, {
        ...sessionEvidence("remote", "remote", "established", clock.now()),
        hostInstanceId: "remote",
      });
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "local",
      });
      killHostWithRefusals(engine, "window", window, "local");
      await ensure.resolve(false);
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "remote",
      });
      expect(engine.snapshot().departedHostIds).toEqual(["local"]);
      engine.ingestEvidence("window", window, {
        ...sessionEvidence("local", "first", "established", clock.now()),
        hostInstanceId: "first",
      });
      clock.advance(RETURN_TO_TARGET_STABILITY_MS);
      expect(engine.snapshot()).toMatchObject({
        effectiveHostId: "local",
        servingPeer: { kind: "computer", hostId: "local" },
      });
    } finally {
      authority.dispose();
    }
  });

  it("does not mark a first remote session as a return", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("remote", "remote")],
      },
      initialIdentityKey: "account",
      clock,
      poolConfigured: true,
    });
    try {
      const { engine } = authority;
      const window = attachReporter(engine, "window");
      engine.ingestEvidence(
        "window",
        window,
        sessionEvidence("pool", "pool", "established", clock.now()),
      );
      expect(engine.snapshot()).toMatchObject({
        effectiveHostId: "remote",
        servingPeer: { kind: "pool" },
      });
      killHostWithRefusals(engine, "window", window, "remote");
      expect(engine.snapshot().departedHostIds).toBeUndefined();
      engine.ingestEvidence("window", window, {
        ...sessionEvidence("remote", "first", "established", clock.now()),
        hostInstanceId: "first",
      });
      clock.advance(RETURN_TO_TARGET_STABILITY_MS);
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "remote",
      });
      expect(
        authority.events.some(
          (event) =>
            event.kind === "selection" && event.change.returnedToDepartedHost,
        ),
      ).toBe(false);
    } finally {
      authority.dispose();
    }
  });

  describe("return watch", () => {
    function poolServingWithDeadRemote() {
      const clock = createFakeAuthorityClock(0);
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: null,
          hosts: [fleetHost("remote", "remote")],
        },
        initialIdentityKey: "account",
        clock,
        poolConfigured: true,
      });
      const { engine } = authority;
      const window = attachReporter(engine, "window");
      engine.ingestEvidence(
        "window",
        window,
        sessionEvidence("pool", "pool", "established", clock.now()),
      );
      for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
        engine.ingestEvidence(
          "window",
          window,
          hostAbsentRefusal("remote", `absent-${i}`, "park", clock.now()),
        );
      }
      return { authority, clock, engine, window };
    }

    it("names a computer that never served while the pool serves", () => {
      const { authority, engine } = poolServingWithDeadRemote();
      try {
        expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
        expect(engine.snapshot().returnWatchHostIds).toEqual(["remote"]);
      } finally {
        authority.dispose();
      }
    });

    it("drops a computer once it serves", () => {
      const { authority, clock, engine, window } = poolServingWithDeadRemote();
      try {
        expect(engine.snapshot().returnWatchHostIds).toEqual(["remote"]);
        engine.ingestEvidence("window", window, {
          ...sessionEvidence("remote", "first", "established", clock.now()),
          hostInstanceId: "first",
        });
        clock.advance(RETURN_TO_TARGET_STABILITY_MS);
        expect(engine.snapshot().servingPeer).toEqual({
          kind: "computer",
          hostId: "remote",
        });
        expect(engine.snapshot().returnWatchHostIds).toBeUndefined();
      } finally {
        authority.dispose();
      }
    });

    it("watches eligible remotes until a computer serves, dropping a host that becomes team-owned", () => {
      const clock = createFakeAuthorityClock(0);
      const first = fleetHost("P", "remote");
      const second = fleetHost("Q", "remote");
      const team = { ...fleetHost("T", "remote"), teamOwned: true };
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: null,
          hosts: [first, second, team],
        },
        initialIdentityKey: "account",
        clock,
        poolConfigured: true,
      });
      try {
        const { engine, fleet } = authority;
        const window = attachReporter(engine, "window");
        poolOpen(authority, window);
        for (const { hostId } of [first, second, team]) {
          killHostWithRefusals(engine, "window", window, hostId);
        }
        expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
        expect(engine.snapshot().returnWatchHostIds).toEqual(["P", "Q"]);

        fleet.publishRegistry(
          0,
          null,
          [{ ...first, teamOwned: true }, second, team],
          ["P", "Q", "T"],
        );
        expect(engine.snapshot().returnWatchHostIds).toEqual(["Q"]);

        const local = { ...fleetHost("L", "local"), teamOwned: true };
        fleet.publish(0, "L", [local, second, team]);
        expect(engine.snapshot().returnWatchHostIds).toEqual(["Q"]);
        establish(authority, window, "L", "local-session");
        expect(engine.snapshot().servingPeer).toEqual({
          kind: "computer",
          hostId: "L",
        });
        expect(engine.snapshot().returnWatchHostIds).toBeUndefined();
      } finally {
        authority.dispose();
      }
    });

    it("drops a computer once it is incompatible", () => {
      const { authority, engine, window } = poolServingWithDeadRemote();
      try {
        expect(engine.snapshot().returnWatchHostIds).toEqual(["remote"]);
        engine.ingestEvidence(
          "window",
          window,
          compatIncompatible("remote", null, INCOMPAT_DETAIL),
        );
        expect(engine.snapshot().returnWatchHostIds).toBeUndefined();
      } finally {
        authority.dispose();
      }
    });
  });

  it("keeps a ready implicit local computer when a departed remote has become stable", () => {
    const clock = createFakeAuthorityClock(0);
    const remote = fleetHost("remote", "remote");
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [remote],
      },
      initialIdentityKey: "account",
      clock,
      poolConfigured: true,
    });
    try {
      const { engine, fleet } = authority;
      const window = attachReporter(engine, "window");
      const ready = (hostId: string, id: string) =>
        engine.ingestEvidence("window", window, {
          ...sessionEvidence(hostId, id, "established", clock.now()),
          hostInstanceId: id,
        });
      ready("pool", "pool");
      ready("remote", "before");
      engine.ingestEvidence(
        "window",
        window,
        sessionEvidence("remote", "before", "lost", clock.now()),
      );
      killHostWithRefusals(engine, "window", window, "remote");
      expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
      fleet.publish(0, "local", [remote, fleetHost("local", "local")]);
      ready("local", "local-session");
      clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      ready("remote", "after");
      clock.advance(RETURN_TO_TARGET_STABILITY_MS);
      expect(engine.snapshot()).toMatchObject({
        effectiveHostId: "local",
        servingPeer: { kind: "computer", hostId: "local" },
      });
      expect(
        authority.events.some(
          (event) =>
            event.kind === "selection" && event.change.returnedToDepartedHost,
        ),
      ).toBe(false);
    } finally {
      authority.dispose();
    }
  });

  it.each(["older", "younger"])(
    "admits the %s recovered departure and retires only its successors",
    (first) => {
      const clock = createFakeAuthorityClock(0);
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: null,
          hosts: ["a", "b", "c"].map((id) => fleetHost(id, "remote")),
        },
        initialIdentityKey: "account",
        clock,
        poolConfigured: true,
      });
      try {
        const { engine } = authority;
        const window = attachReporter(engine, "window");
        const ready = (id: string, session: string) =>
          engine.ingestEvidence("window", window, {
            ...sessionEvidence(id, session, "established", clock.now()),
            hostInstanceId: session,
          });
        for (const id of ["a", "b", "c"]) ready(id, id);
        for (const id of ["a", "b"]) {
          engine.ingestEvidence(
            "window",
            window,
            sessionEvidence(id, id, "lost", clock.now()),
          );
          killHostWithRefusals(engine, "window", window, id);
        }
        ready("b", "b-back");
        if (first === "older") ready("a", "a-back");
        clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1);
        expect(engine.snapshot().servingPeer).toEqual({
          kind: "computer",
          hostId: "c",
        });
        clock.advance(1);
        const firstReturn = first === "older" ? "a" : "b";
        expect(engine.snapshot()).toMatchObject({
          effectiveHostId: firstReturn,
          servingPeer: { kind: "computer", hostId: firstReturn },
        });
        if (first === "younger") ready("a", "a-back");
        clock.advance(RETURN_TO_TARGET_STABILITY_MS);
        expect(engine.snapshot()).toMatchObject({
          effectiveHostId: "a",
          servingPeer: { kind: "computer", hostId: "a" },
        });
      } finally {
        authority.dispose();
      }
    },
  );

  it("uses the first live answer immediately when the pool and all alternatives have gone", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("a", "remote")],
      },
      initialIdentityKey: "account",
      clock,
      poolConfigured: true,
    });
    try {
      const { engine } = authority;
      const w = attachReporter(engine, "window");
      const report = (e: SelectionEvidenceReport) =>
        engine.ingestEvidence("window", w, e);
      report(sessionEvidence("pool", "p", "established", 0));
      report(sessionEvidence("a", "first", "established", 0));
      report(sessionEvidence("a", "first", "lost", 0));
      killHostWithRefusals(engine, "window", w, "a");
      report(sessionEvidence("pool", "p", "lost", 0));
      report(sessionEvidence("a", "unscoped", "established", 0));
      expect(engine.snapshot()).toMatchObject({
        effectiveHostId: "a",
        servingPeer: { kind: "computer", hostId: "a" },
      });
      report(sessionEvidence("a", "unscoped", "lost", clock.now()));
      clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
      killHostWithRefusals(engine, "window", w, "a");
      expect(engine.snapshot().servingPeer).toBeNull();
      report({
        ...sessionEvidence("a", "second", "established", clock.now()),
        hostInstanceId: null,
      });
      expect(engine.snapshot()).toMatchObject({
        effectiveHostId: "a",
        servingPeer: { kind: "computer", hostId: "a" },
      });
    } finally {
      authority.dispose();
    }
  });

  it("prefers a ready local computer over ready remotes after the incumbent is given up", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "local-1",
        hosts: [
          fleetHost("incumbent", "remote"),
          fleetHost("remote-1", "remote"),
          fleetHost("local-1", "local"),
        ],
      },
      initialIdentityKey: "acct-pool",
      clock,
      localHostEnsure: ensure.port,
      poolConfigured: true,
    });

    try {
      const { engine } = authority;
      await ensure.resolve(false);
      const incarnation = attachReporter(engine, "window");
      const report = (hostId: string, sessionId: string) =>
        engine.ingestEvidence(
          "window",
          incarnation,
          sessionEvidence(hostId, sessionId, "established", clock.now()),
        );

      report("pool", "pool-session");
      report("incumbent", "incumbent-session");
      report("remote-1", "remote-session");
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "incumbent",
      });

      engine.ingestEvidence(
        "window",
        incarnation,
        sessionEvidence("incumbent", "incumbent-session", "lost", clock.now()),
      );
      clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS - 5_000);
      report("local-1", "local-session");
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "incumbent",
      });

      clock.advance(5_000);
      expect(findLease(engine.snapshot().leases, "incumbent")?.status).toBe(
        "dead",
      );
      expect(engine.snapshot().effectiveHostId).toBe("local-1");
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "local-1",
      });
    } finally {
      authority.dispose();
    }
  });

  it("observes silence on the serving fallback when discovery points at another connecting host", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [
          fleetHost("computer-a", "remote"),
          fleetHost("computer-b", "remote"),
        ],
      },
      initialIdentityKey: "acct-pool",
      clock,
      poolConfigured: true,
    });

    try {
      const { engine } = authority;
      const incarnation = attachReporter(engine, "window");
      const report = (
        hostId: string,
        sessionId: string,
        transition: "established" | "lost",
      ) =>
        engine.ingestEvidence(
          "window",
          incarnation,
          sessionEvidence(hostId, sessionId, transition, clock.now()),
        );

      report("pool", "pool-session", "established");
      expect(engine.snapshot().effectiveHostId).toBe("computer-a");
      expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });

      report("computer-b", "computer-b-session", "established");
      expect(engine.snapshot().effectiveHostId).toBe("computer-a");
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "computer-b",
      });

      report("computer-b", "computer-b-session", "lost");
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "computer-b",
      });
      clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS - 1);
      expect(findLease(engine.snapshot().leases, "computer-b")?.status).toBe(
        "connecting",
      );
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "computer-b",
      });
      expect(findLease(engine.snapshot().leases, "computer-a")?.status).toBe(
        "connecting",
      );
      clock.advance(1);
      expect(findLease(engine.snapshot().leases, "computer-b")?.status).toBe(
        "dead",
      );
      expect(findLease(engine.snapshot().leases, "computer-a")?.status).toBe(
        "connecting",
      );
      expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });

      report("computer-b", "computer-b-return", "established");
      expect(findLease(engine.snapshot().leases, "computer-b")?.status).toBe(
        "ready",
      );
      clock.advance(RETURN_TO_TARGET_STABILITY_MS);
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "computer-b",
      });
    } finally {
      authority.dispose();
    }
  });

  it("serves a live local session while its ensure is still pending", () => {
    for (const poolConfigured of [true, false]) {
      const clock = createFakeAuthorityClock(0);
      const ensure = createDeferredEnsure();
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: "local-1",
          hosts: [fleetHost("local-1", "local")],
        },
        initialIdentityKey: "acct-pool",
        clock,
        localHostEnsure: ensure.port,
        poolConfigured,
      });
      const { engine } = authority;
      const incarnation = attachReporter(engine, "window");
      if (poolConfigured) {
        engine.ingestEvidence(
          "window",
          incarnation,
          sessionEvidence("pool", "pool", "established", clock.now()),
        );
      }
      expect(ensure.calls.count).toBe(1);
      engine.ingestEvidence(
        "window",
        incarnation,
        sessionEvidence("local-1", "local-live", "established", clock.now()),
      );
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "local-1",
      });
      expect(engine.snapshot().effectiveHostId).toBe("local-1");
      expect(ensure.calls.count).toBe(1);
      authority.dispose();
    }
  });

  it("does not give a replacement the stopped instance's return time", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("remote-1", "remote")],
      },
      initialIdentityKey: "replacement-credit",
      clock,
      poolConfigured: true,
    });
    const { engine } = authority;
    const first = attachReporter(engine, "first");
    const second = attachReporter(engine, "second");
    const report = (
      reporter: string,
      incarnation: string,
      hostId: string,
      sessionId: string,
      transition: "established" | "lost",
      hostInstanceId: string | null,
    ) =>
      engine.ingestEvidence(reporter, incarnation, {
        ...sessionEvidence(hostId, sessionId, transition, clock.now()),
        hostInstanceId,
      });
    try {
      report("second", second, "pool", "pool", "established", null);
      report("first", first, "remote-1", "initial", "established", "old");
      report("first", first, "remote-1", "initial", "lost", "old");
      killHostWithRefusals(engine, "first", first, "remote-1");
      expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
      report("first", first, "remote-1", "old-return", "established", "old");
      clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1_000);
      report("second", second, "remote-1", "replacement", "established", "new");
      engine.ingestEvidence("first", first, {
        kind: "final-stop",
        hostId: "remote-1",
        hostInstanceId: "old",
        at: clock.now(),
      });
      clock.advance(1_000);
      expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
      clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1_000);
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "remote-1",
      });
    } finally {
      authority.dispose();
    }
  });

  it("keeps the pool until a returning computer has 20 uninterrupted authenticated seconds", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("remote-1", "remote")],
      },
      initialIdentityKey: "acct-pool",
      clock,
      poolConfigured: true,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "window");
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("pool", "pool", "established", clock.now()),
    );
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("remote-1", "remote-first", "established", clock.now()),
    );
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "remote-1",
    });

    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("remote-1", "remote-first", "lost", clock.now()),
    );
    expect(engine.snapshot().effectiveHostId).toBe("remote-1");
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "remote-1",
    });
    killHostWithRefusals(engine, "window", incarnation, "remote-1");
    expect(findLease(engine.snapshot().leases, "remote-1")?.status).toBe(
      "dead",
    );
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });

    engine.ingestEvidence("window", incarnation, {
      ...sessionEvidence(
        "remote-1",
        "remote-return",
        "established",
        clock.now(),
      ),
      hostInstanceId: null,
    });
    expect(engine.snapshot().effectiveHostId).toBeNull();
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });

    clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1);
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    clock.advance(1);
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "remote-1",
    });
    authority.dispose();
  });

  it("holds pool when remote earns return before a ready local has 20 seconds", async () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("remote", "remote")],
      },
      initialIdentityKey: "staggered-local",
      clock,
      poolConfigured: true,
      localHostEnsure: readyLocalHostEnsurePort(),
    });
    try {
      const { engine, fleet } = authority;
      const incarnation = attachReporter(engine, "window");
      const report = (
        hostId: string,
        sessionId: string,
        transition: "established" | "lost",
      ) =>
        engine.ingestEvidence("window", incarnation, {
          ...sessionEvidence(hostId, sessionId, transition, clock.now()),
          transportKind: hostId === "local" ? "local-ws" : "remote-relay",
          hostInstanceId: sessionId,
        });
      report("pool", "pool", "established");
      report("remote", "remote-first", "established");
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "remote",
      });
      report("remote", "remote-first", "lost");
      clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
      killHostWithRefusals(engine, "window", incarnation, "remote");
      expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
      fleet.publish(0, "local", [
        fleetHost("remote", "remote"),
        fleetHost("local", "local"),
      ]);
      await Promise.resolve();
      report("local", "local-first", "established");
      clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "local",
      });
      report("local", "local-first", "lost");
      clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
      for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1)
        engine.ingestEvidence("window", incarnation, {
          ...dialRefusal("local", `local-stop-${i}`, clock.now()),
          transportKind: "local-ws",
        });
      expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
      expect(engine.snapshot().departedHostIds).toEqual(["remote", "local"]);
      report("remote", "remote-return", "established");
      clock.advance(1_000);
      report("local", "local-return", "established");
      clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1_000);
      expect(engine.snapshot()).toMatchObject({
        servingPeer: { kind: "pool" },
      });
      clock.advance(1_000);
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "local",
      });
      clock.advance(RETURN_TO_TARGET_STABILITY_MS);
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "local",
      });
    } finally {
      authority.dispose();
    }
  });

  it("keeps a proven remote incumbent serving through its restart intent", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("remote-1", "remote")],
      },
      initialIdentityKey: "acct-pool",
      clock,
      poolConfigured: true,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "window");
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("pool", "pool", "established", clock.now()),
    );
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("remote-1", "remote", "established", clock.now()),
    );
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "remote-1",
    });

    engine.ingestEvidence(
      "window",
      incarnation,
      restartIntent("remote-1", "remote-restart", null, clock.now()),
    );
    expect(findLease(engine.snapshot().leases, "remote-1")?.status).toBe(
      "restarting-expected",
    );
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "remote-1",
    });
    clock.advance(RESTART_INTENT_EPISODE_MS - 1);
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "remote-1",
    });
    authority.dispose();
  });

  it("preserves an unproven restarting remote incumbent ahead of the pool", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("remote-1", "remote")],
      },
      initialIdentityKey: "acct-pool",
      clock,
      poolConfigured: true,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "window");
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("pool", "pool", "established", clock.now()),
    );
    expect(engine.snapshot().effectiveHostId).toBe("remote-1");
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });

    engine.ingestEvidence(
      "window",
      incarnation,
      restartIntent("remote-1", "remote-restart", null, clock.now()),
    );
    expect(findLease(engine.snapshot().leases, "remote-1")?.status).toBe(
      "restarting-expected",
    );
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "remote-1",
    });
    clock.advance(1_000);
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "remote-1",
    });
    authority.dispose();
  });

  it("restarts the pool return window after the returning computer loses its ready session", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("remote-1", "remote")],
      },
      initialIdentityKey: "acct-pool",
      clock,
      poolConfigured: true,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "window");
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("pool", "pool", "established", clock.now()),
    );
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("remote-1", "remote-first", "established", clock.now()),
    );
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("remote-1", "remote-first", "lost", clock.now()),
    );
    killHostWithRefusals(engine, "window", incarnation, "remote-1");
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });

    engine.ingestEvidence("window", incarnation, {
      ...sessionEvidence(
        "remote-1",
        "remote-return-1",
        "established",
        clock.now(),
      ),
      hostInstanceId: null,
    });
    clock.advance(RETURN_TO_TARGET_STABILITY_MS - 2_000);
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("remote-1", "remote-return-1", "lost", clock.now()),
    );
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });

    engine.ingestEvidence("window", incarnation, {
      ...sessionEvidence(
        "remote-1",
        "remote-return-2",
        "established",
        clock.now(),
      ),
      hostInstanceId: null,
    });
    clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1);
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    clock.advance(1);
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "remote-1",
    });
    authority.dispose();
  });

  it("discards the pool return credit when a different computer becomes the candidate", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("remote-1", "remote")],
      },
      initialIdentityKey: "acct-pool",
      clock,
      poolConfigured: true,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "window");
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("pool", "pool", "established", clock.now()),
    );
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("remote-1", "remote-first", "established", clock.now()),
    );
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("remote-1", "remote-first", "lost", clock.now()),
    );
    killHostWithRefusals(engine, "window", incarnation, "remote-1");
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    fleet.publish(0, null, [
      fleetHost("remote-1", "remote"),
      fleetHost("remote-2", "remote"),
      fleetHost("remote-3", "remote"),
    ]);

    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("remote-3", "remote-three", "established", clock.now()),
    );
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 2_000);
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });

    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("remote-2", "remote-two", "established", clock.now()),
    );
    expect(engine.snapshot().effectiveHostId).toBe("remote-2");
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });

    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    clock.advance(1);
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "remote-2",
    });
    authority.dispose();
  });

  it("serves an open pool while a local ensure is in flight, and moves to the local computer when it answers", () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "local-1",
        hosts: [fleetHost("local-1", "local")],
      },
      initialIdentityKey: "acct-pool",
      clock,
      localHostEnsure: ensure.port,
      poolConfigured: true,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "window");
    expect(ensure.calls.count).toBe(1);
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "local-1",
    });
    const from = authority.events.length;

    poolOpen(authority, incarnation);
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    clock.advance(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS);
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(ensure.calls.count).toBe(1);

    establish(authority, incarnation, "local-1", "local-1-session");
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "local-1",
    });
    expect(servingTrace(authority.events, from)).toEqual(["pool", "local-1"]);
    authority.dispose();
  });

  it("times a connecting then offline no-peer state while the pool is absent and after it is lost", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: EMPTY_FLEET_SEED,
      initialIdentityKey: "acct-pool",
      clock,
      poolConfigured: true,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "window");
    fleet.publish(0, null, []);

    expect(engine.snapshot().servingPeer).toBeNull();
    expect(engine.snapshot().noPeerPresentation).toBe("connecting");
    clock.advance(HOST_STARTING_BUDGET_MS - 1);
    for (
      let attempt = 0;
      attempt < CONFIRMED_DEATH_REFUSAL_STREAK;
      attempt += 1
    ) {
      engine.ingestEvidence(
        "window",
        incarnation,
        dialRefusal("pool", `pool-refusal-${attempt}`, clock.now()),
      );
    }
    expect(engine.snapshot().noPeerPresentation).toBe("connecting");
    clock.advance(1);
    expect(engine.snapshot().noPeerPresentation).toBe("offline");

    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("pool", "pool", "established", clock.now()),
    );
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(engine.snapshot().noPeerPresentation).toBeNull();
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("pool", "pool", "lost", clock.now()),
    );
    expect(engine.snapshot().servingPeer).toBeNull();
    expect(engine.snapshot().noPeerPresentation).toBe("connecting");
    clock.advance(HOST_STARTING_BUDGET_MS - 1);
    expect(engine.snapshot().noPeerPresentation).toBe("connecting");
    clock.advance(1);
    expect(engine.snapshot().noPeerPresentation).toBe("offline");

    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("pool", "pool-reopened", "established", clock.now()),
    );
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    engine.ingestEvidence(
      "window",
      incarnation,
      restartIntent("pool", "pool-drain", null, clock.now()),
    );
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("pool", "pool-reopened", "lost", clock.now()),
    );
    expect(engine.snapshot().noPeerPresentation).toBe("connecting");
    clock.advance(RESTART_INTENT_EPISODE_MS - 1);
    expect(engine.snapshot().noPeerPresentation).toBe("connecting");
    clock.advance(1);
    expect(engine.snapshot().noPeerPresentation).toBe("offline");

    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("pool", "pool-recovered", "established", clock.now()),
    );
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(engine.snapshot().noPeerPresentation).toBeNull();
    authority.dispose();
  });

  it("keeps the no-peer card connecting when the pool announces restart after its original deadline starts", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: EMPTY_FLEET_SEED,
      initialIdentityKey: "acct-pool",
      clock,
      poolConfigured: true,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "window");
    fleet.publish(0, null, []);
    expect(engine.snapshot().noPeerPresentation).toBe("connecting");

    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence(
        "pool",
        "pool-before-restart",
        "established",
        clock.now(),
      ),
    );
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("pool", "pool-before-restart", "lost", clock.now()),
    );
    expect(engine.snapshot().noPeerPresentation).toBe("connecting");

    const announcementDelayMs = 1_000;
    clock.advance(announcementDelayMs);
    engine.ingestEvidence(
      "window",
      incarnation,
      restartIntent("pool", "pool-restart-after-loss", null, clock.now()),
    );
    clock.advance(HOST_STARTING_BUDGET_MS - announcementDelayMs);
    expect(engine.snapshot().noPeerPresentation).toBe("connecting");

    clock.advance(
      RESTART_INTENT_EPISODE_MS -
        HOST_STARTING_BUDGET_MS +
        announcementDelayMs -
        1,
    );
    expect(engine.snapshot().noPeerPresentation).toBe("connecting");
    clock.advance(1);
    expect(engine.snapshot().noPeerPresentation).toBe("offline");
    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - a dead host reaches `dead` (B1/C6)", () => {
  it("a host whose session dies with no further dial evidence still leaves `connecting`", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("P", "remote"), fleetHost("Q", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");

    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("P", "s1", "established", 0),
    );
    expect(engine.snapshot().effectiveHostId).toBe("P");

    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("P", "s1", "lost", 0),
    );
    const held = findLease(engine.snapshot().leases, "P");
    if (held === undefined) throw new Error("expected a lease for P");
    expect(held.status).toBe("connecting");
    expect(isUsableForSelection(held)).toBe(true);

    clock.advance(30 * 60_000);

    const after = findLease(engine.snapshot().leases, "P");
    if (after === undefined) throw new Error("expected a lease for P");
    expect(isUsableForSelection(after)).toBe(false);
    expect(engine.snapshot().effectiveHostId).toBe("Q");

    authority.dispose();
  });

  it("expires an unselected computer after 90 seconds while keeping a sandbox untouched", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [
          fleetHost("L", "local"),
          fleetHost("P", "remote"),
          { hostId: "S", kind: "sandbox", teamOwned: false, route: "relay" },
        ],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: readyLocalHostEnsurePort(),
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");

    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("P", "s1", "established", 0),
    );
    expect(engine.snapshot().effectiveHostId).toBe("L");
    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("P", "s1", "lost", 0),
    );
    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("S", "sandbox-session", "established", 0),
    );
    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("S", "sandbox-session", "lost", 0),
    );

    clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS - 1);
    expect(engine.snapshot().effectiveHostId).toBe("L");
    expect(findLease(engine.snapshot().leases, "P")?.status).toBe("connecting");
    expect(findLease(engine.snapshot().leases, "S")?.status).toBe("connecting");

    clock.advance(1);

    expect(engine.snapshot().effectiveHostId).toBe("L");
    expect(findLease(engine.snapshot().leases, "P")).toMatchObject({
      status: "dead",
      dead: { reason: "offline" },
    });
    expect(findLease(engine.snapshot().leases, "S")).toMatchObject({
      status: "connecting",
      dead: null,
    });

    authority.dispose();
  });

  it("does not select a host on arrival after its lost session deadline elapsed", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("A", "remote"), fleetHost("P", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");

    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("P", "s1", "established", 0),
    );
    expect(engine.snapshot().effectiveHostId).toBe("A");
    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("P", "s1", "lost", 0),
    );

    clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);

    killHostWithRefusals(engine, "A", incarnation, "A");
    const onArrival = findLease(engine.snapshot().leases, "P");
    if (onArrival === undefined) throw new Error("expected a lease for P");
    expect(onArrival.status).toBe("dead");
    expect(onArrival.dead).toEqual({ reason: "offline" });
    expect(engine.snapshot().effectiveHostId).toBeNull();

    authority.dispose();
  });

  it("applies the deadline after the app has moved off that host", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("P", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "A");

    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("P", "s1", "established", 0),
    );
    expect(engine.snapshot().effectiveHostId).toBe("P");
    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("P", "s1", "lost", 0),
    );

    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("P", "remote")]);
    await ensure.resolve(true);
    clock.advance(RETURN_TO_TARGET_STABILITY_MS);
    expect(engine.snapshot().effectiveHostId).toBe("L");

    clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);

    const after = findLease(engine.snapshot().leases, "P");
    if (after === undefined) throw new Error("expected a lease for P");
    expect(after.status).toBe("dead");
    expect(after.dead).toEqual({ reason: "offline" });
    expect(engine.snapshot().effectiveHostId).toBe("L");

    authority.dispose();
  });

  it("does not restart a lost session's deadline when its host is selected again", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("P", "remote"), fleetHost("Q", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "A");

    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("P", "s1", "established", 0),
    );
    expect(engine.snapshot().effectiveHostId).toBe("P");
    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("P", "s1", "lost", 0),
    );

    fleet.publish(0, "L", [
      fleetHost("L", "local"),
      fleetHost("P", "remote"),
      fleetHost("Q", "remote"),
    ]);
    await ensure.resolve(true);
    clock.advance(RETURN_TO_TARGET_STABILITY_MS);
    expect(engine.snapshot().effectiveHostId).toBe("L");

    // Re-select P while it can still return, without renewing its deadline.
    fleet.publish(0, null, [
      fleetHost("P", "remote"),
      fleetHost("Q", "remote"),
    ]);
    expect(engine.snapshot().effectiveHostId).toBe("P");
    clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS - clock.now() - 1);
    expect(findLease(engine.snapshot().leases, "P")?.status).toBe("connecting");
    clock.advance(1);
    expect(engine.snapshot().effectiveHostId).toBe("Q");
    expect(findLease(engine.snapshot().leases, "P")?.status).toBe("dead");

    authority.dispose();
  });

  it("arms a 90-second deadline for every computer that loses its last session", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("A", "remote"), fleetHost("B", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
      poolConfigured: true,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "window");
    const report = (hostId: string, transition: "established" | "lost") =>
      engine.ingestEvidence(
        "window",
        incarnation,
        sessionEvidence(hostId, `${hostId}-session`, transition, clock.now()),
      );

    report("pool", "established");
    report("A", "established");
    report("B", "established");
    expect(engine.snapshot().effectiveHostId).toBe("A");
    report("B", "lost");
    report("A", "lost");

    clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS - 1);
    expect(findLease(engine.snapshot().leases, "A")?.status).toBe("connecting");
    expect(findLease(engine.snapshot().leases, "B")?.status).toBe("connecting");
    clock.advance(1);

    expect(findLease(engine.snapshot().leases, "A")?.status).toBe("dead");
    expect(findLease(engine.snapshot().leases, "B")?.status).toBe("dead");
    expect(engine.snapshot().effectiveHostId).toBeNull();
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });

    authority.dispose();
  });

  it("does not extend the last-session deadline on a bare dial success", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("A", "remote"), fleetHost("B", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "window");
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("A", "a-session", "established", clock.now()),
    );
    engine.ingestEvidence(
      "window",
      incarnation,
      sessionEvidence("A", "a-session", "lost", clock.now()),
    );

    clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS - 1);
    engine.ingestEvidence(
      "window",
      incarnation,
      dialOutcome("A", "bare-dial-success", "success", clock.now()),
    );
    expect(findLease(engine.snapshot().leases, "A")?.status).toBe("connecting");

    clock.advance(1);
    expect(findLease(engine.snapshot().leases, "A")?.status).toBe("dead");
    expect(engine.snapshot().effectiveHostId).toBe("B");

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - an in-flight ensure is bounded (B2)", () => {
  // Advance twice the outage ceiling so a still-usable lease cannot be
  // explained by stopping the clock just short of the deadline.
  it("an ensure that never settles stops holding the local lease usable", () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine } = authority;

    // Derivation wants the local host and it has never been dialed, so the
    // engine's one sanctioned process action fires and stays outstanding.
    expect(ensure.calls.count).toBe(1);
    const held = findLease(engine.snapshot().leases, "L");
    if (held === undefined) throw new Error("expected a lease for L");
    expect(held.status).toBe("connecting");
    expect(isUsableForSelection(held)).toBe(true);

    // Nothing will ever settle this ensure: the provisioning controller hung.
    clock.advance(30 * 60_000);

    const after = findLease(engine.snapshot().leases, "L");
    if (after === undefined) throw new Error("expected a lease for L");
    expect(isUsableForSelection(after)).toBe(false);
    expect(engine.snapshot().effectiveHostId).toBeNull();

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - compat anchor must displace, not merely differ (P5.2 T5/P7)", () => {
  it("T5a/P7: a fresh incompatible verdict anchored to a later session displaces a held compatible verdict", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");

    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("H", "s1", "established", 0),
    );
    engine.ingestEvidence("A", incarnation, compatCompatible("H", "s1"));
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("dead");

    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("H", "s2", "established", 0),
    );
    engine.ingestEvidence(
      "A",
      incarnation,
      compatIncompatible("H", "s2", INCOMPAT_DETAIL),
    );

    const after = findLease(engine.snapshot().leases, "H");
    expect(after?.status).toBe("dead");
    expect(after?.dead?.reason).toBe("incompatible");

    authority.dispose();
  });

  // A handshake rejected before transport readiness announces no session.
  // Its unanchored incompatibility must override stale anchored success,
  // since retries can fail at the same point. Unanchored success cannot
  // clear an anchored incompatibility.
  it("T5b/P7: an incompatible verdict with no session anchor LANDS against a held session-anchored compatible", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");

    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("H", "s1", "established", 0),
    );
    engine.ingestEvidence("A", incarnation, compatCompatible("H", "s1"));
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("dead");

    // The rejected handshake: no session to name, so the anchor is null.
    engine.ingestEvidence(
      "A",
      incarnation,
      compatIncompatible("H", null, INCOMPAT_DETAIL),
    );

    const after = findLease(engine.snapshot().leases, "H");
    if (after === undefined) throw new Error("expected a lease for H");
    expect(after.status).toBe("dead");
    expect(after.dead?.reason).toBe("incompatible");
    expect(isUsableForSelection(after)).toBe(false);

    authority.dispose();
  });

  // RECOVERY. The mirror of T5b, and the case that decides whether holding an
  // unanchored verdict to the safe side is a rule or a trap: once an
  // unanchored `incompatible` is the incumbent, the host is updated,
  // reconnects, establishes a session, and answers the probe. That verdict IS
  // anchored. If it cannot displace an incumbent that names no session, the
  // host is dead("incompatible") forever and no amount of fixing it helps.
  it("T5d: an ANCHORED compatible verdict recovers a host held incompatible by an unanchored one", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");

    // The rejected handshake names no session.
    engine.ingestEvidence(
      "A",
      incarnation,
      compatIncompatible("H", null, INCOMPAT_DETAIL),
    );
    expect(findLease(engine.snapshot().leases, "H")?.dead?.reason).toBe(
      "incompatible",
    );

    // The host is updated and comes back: a real session, a real anchor.
    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("H", "s9", "established", 0),
    );
    engine.ingestEvidence("A", incarnation, compatCompatible("H", "s9"));

    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("dead");

    authority.dispose();
  });

  it("T5c: an unanchored verdict does not disturb the anchored-vs-anchored ordering it sits beside", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");

    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("H", "s1", "established", 0),
    );
    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("H", "s2", "established", 1),
    );

    // s2 is the later observation, so its verdict supersedes s1's...
    engine.ingestEvidence("A", incarnation, compatCompatible("H", "s2"));
    // ...and an s1-anchored incompatible arriving late must still LOSE, which
    // is the supersession rule the null-handling above must not have weakened.
    engine.ingestEvidence(
      "A",
      incarnation,
      compatIncompatible("H", "s1", INCOMPAT_DETAIL),
    );
    expect(findLease(engine.snapshot().leases, "H")?.status).not.toBe("dead");

    authority.dispose();
  });
});

/**
 * The dial-evidence path's instrumentation.
 *
 * The production renderer defaults to info. Distinguish a refused dial
 * that was ignored, deduplicated or classified inert from one that never ran.
 *
 * Every disposition gets its own arm deliberately: an instrument asserted only
 * on its happy path is the one that reports "nothing found" when the truth is
 * "nothing ran".
 */
describe("selection authority dial-evidence instrumentation", () => {
  function dialLogs(records: ReadonlyArray<RecordedAuthorityLog>) {
    return records.filter(
      (record) => record.message === "[selection-authority] dial evidence",
    );
  }

  function stallWarnings(records: ReadonlyArray<RecordedAuthorityLog>) {
    return records.filter((record) => record.level === "warn");
  }

  function attachedAuthority(log: RecordingAuthorityLog) {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("H", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
      log,
    });
    const seq = authority.engine.allocateAttachSeq("A");
    const attach = authority.engine.attach("A", attachRequest(seq, []));
    if (!attach.ok) throw new Error("expected attach to succeed");
    return { authority, incarnationId: attach.incarnationId };
  }

  it("reports a disposition for EVERY dial exit, including the silent ones", () => {
    const log = createRecordingAuthorityLog();
    const { authority, incarnationId } = attachedAuthority(log);
    const { engine } = authority;

    engine.ingestEvidence("A", incarnationId, dialRefusal("H", "a1", 0));
    engine.ingestEvidence("A", incarnationId, dialRefusal("H", "a1", 1));
    engine.ingestEvidence(
      "A",
      incarnationId,
      dialOutcome("H", "a2", "indeterminate", 2),
    );
    engine.ingestEvidence(
      "A",
      incarnationId,
      dialOutcome("H", "a3", "success", 3),
    );
    engine.ingestEvidence(
      "A",
      incarnationId,
      sessionEvidence("H", "s1", "established", 4),
    );
    engine.ingestEvidence("A", incarnationId, dialRefusal("H", "a4", 5));
    engine.ingestEvidence("A", incarnationId, dialRefusal("GONE", "a5", 6));

    expect(
      dialLogs(log.records).map((record) => record.detail.disposition),
    ).toEqual([
      "counted",
      "dropped-duplicate-attempt",
      "inert-indeterminate",
      "cleared-by-success",
      "suppressed-live-session",
      "dropped-outside-fleet",
    ]);

    authority.dispose();
  });

  it("names the death crossing distinctly from an ordinary counted refusal", () => {
    const log = createRecordingAuthorityLog();
    const { authority, incarnationId } = attachedAuthority(log);

    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
      authority.engine.ingestEvidence(
        "A",
        incarnationId,
        dialRefusal("H", `attempt-${i}`, i),
      );
    }

    const dispositions = dialLogs(log.records).map(
      (record) => record.detail.disposition,
    );
    // Only the crossing is distinguished; everything before it is progress.
    expect(dispositions[dispositions.length - 1]).toBe("counted-reached-death");
    expect(dispositions.slice(0, -1).every((d) => d === "counted")).toBe(true);
    // The streak is reported as it stands AFTER the decision, so a reader can
    // see it advance rather than having to count the lines.
    expect(
      dialLogs(log.records).map((record) => record.detail.refusalStreak),
    ).toEqual(
      Array.from({ length: CONFIRMED_DEATH_REFUSAL_STREAK }, (_, i) => i + 1),
    );
    expect(findLease(authority.engine.snapshot().leases, "H")?.status).toBe(
      "dead",
    );

    authority.dispose();
  });

  it("warns once dial failures stop advancing the streak - the reported pathology", () => {
    const log = createRecordingAuthorityLog();
    const { authority, incarnationId } = attachedAuthority(log);
    const { engine } = authority;

    // A live session suppresses refusals even when dials keep failing.
    engine.ingestEvidence(
      "A",
      incarnationId,
      sessionEvidence("H", "s1", "established", 0),
    );
    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
      engine.ingestEvidence(
        "A",
        incarnationId,
        dialRefusal("H", `attempt-${i}`, i),
      );
    }

    const warnings = stallWarnings(log.records);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].detail).toMatchObject({
      hostId: "H",
      disposition: "suppressed-live-session",
      consecutiveNonCounting: CONFIRMED_DEATH_REFUSAL_STREAK,
      refusalStreak: 0,
    });

    authority.dispose();
  });

  it("warns ONCE per stall episode, not once per dial past the threshold", () => {
    const log = createRecordingAuthorityLog();
    const { authority, incarnationId } = attachedAuthority(log);
    const { engine } = authority;

    // The test above stops exactly AT the threshold, so it cannot tell "fire
    // at the crossing" from "fire at or above it". This one runs well past it:
    // a prolonged outage is when this warn fires and also when dials are most
    // frequent, so warning on every subsequent report would bury the
    // transition under its own repetitions, in the logs of the very incident
    // it exists to mark.
    engine.ingestEvidence(
      "A",
      incarnationId,
      sessionEvidence("H", "s1", "established", 0),
    );
    const dials = CONFIRMED_DEATH_REFUSAL_STREAK * 4;
    for (let i = 0; i < dials; i += 1) {
      engine.ingestEvidence(
        "A",
        incarnationId,
        dialRefusal("H", `attempt-${i}`, i),
      );
    }

    expect(stallWarnings(log.records)).toHaveLength(1);
    // Every report is still individually recorded - the `debug` channel keeps
    // the full history, so quieting the warn costs no evidence.
    expect(dialLogs(log.records)).toHaveLength(dials);

    authority.dispose();
  });
  it("names the crossing ONCE - later refusals stay ordinary `counted`", () => {
    const log = createRecordingAuthorityLog();
    const { authority, incarnationId } = attachedAuthority(log);
    const { engine } = authority;

    const dials = CONFIRMED_DEATH_REFUSAL_STREAK + 3;
    for (let i = 0; i < dials; i += 1) {
      engine.ingestEvidence(
        "A",
        incarnationId,
        dialRefusal("H", `attempt-${i}`, i),
      );
    }

    // The lease DECISION stays `>=` - the host is dead and stays dead - but
    // the label marks the single report that crossed. `>=` here would report a
    // long outage as an unbroken run of deaths.
    const dispositions = dialLogs(log.records).map(
      (record) => record.detail.disposition,
    );
    expect(
      dispositions.filter((d) => d === "counted-reached-death"),
    ).toHaveLength(1);
    expect(dispositions[CONFIRMED_DEATH_REFUSAL_STREAK - 1]).toBe(
      "counted-reached-death",
    );
    expect(dispositions[CONFIRMED_DEATH_REFUSAL_STREAK]).toBe("counted");
    expect(findLease(engine.snapshot().leases, "H")?.status).toBe("dead");

    authority.dispose();
  });

  it("clears the stall on proof of life that is not a dial - a session", () => {
    const log = createRecordingAuthorityLog();
    const { authority, incarnationId } = attachedAuthority(log);
    const { engine } = authority;

    // `onHostProvedAlive` is the funnel for every kind of proof, not just a
    // dial success. Without clearing there, inert reports from BEFORE a
    // recovery combine with one after it and warn about an episode that ended.
    engine.ingestEvidence(
      "A",
      incarnationId,
      dialOutcome("H", "a1", "indeterminate", 0),
    );
    engine.ingestEvidence(
      "A",
      incarnationId,
      dialOutcome("H", "a2", "indeterminate", 1),
    );
    engine.ingestEvidence(
      "A",
      incarnationId,
      sessionEvidence("H", "s1", "established", 2),
    );
    // With the session live every later refusal is suppressed, so this is the
    // first report after the recovery and must not complete the old episode.
    engine.ingestEvidence("A", incarnationId, dialRefusal("H", "a3", 3));

    expect(stallWarnings(log.records)).toHaveLength(0);

    authority.dispose();
  });

  it("warns again after a host recovers and stalls a SECOND time", () => {
    const log = createRecordingAuthorityLog();
    const { authority, incarnationId } = attachedAuthority(log);
    const { engine } = authority;

    // Latching on the host forever would be the wrong cure for the flood: a
    // machine that recovers and then strands a surface again is a new
    // incident, and the second one is exactly as worth reporting as the first.
    engine.ingestEvidence(
      "A",
      incarnationId,
      sessionEvidence("H", "s1", "established", 0),
    );
    let seq = 0;
    for (let episode = 0; episode < 2; episode += 1) {
      for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
        seq += 1;
        engine.ingestEvidence(
          "A",
          incarnationId,
          dialRefusal("H", `attempt-${seq}`, seq),
        );
      }
      seq += 1;
      // Proof of life clears the stall.
      engine.ingestEvidence(
        "A",
        incarnationId,
        dialOutcome("H", `attempt-${seq}`, "success", seq),
      );
    }

    expect(stallWarnings(log.records)).toHaveLength(2);

    authority.dispose();
  });

  it("stays silent on a healthy host - the stall resets on any real evidence", () => {
    const log = createRecordingAuthorityLog();
    const { authority, incarnationId } = attachedAuthority(log);
    const { engine } = authority;

    // Two non-counting reports, then proof of life, repeatedly. A warn here
    // would fire on every ordinary reconnect and the signal would be worthless.
    for (let round = 0; round < 4; round += 1) {
      engine.ingestEvidence(
        "A",
        incarnationId,
        dialOutcome("H", `ind-${round}-a`, "indeterminate", round),
      );
      engine.ingestEvidence(
        "A",
        incarnationId,
        dialOutcome("H", `ind-${round}-b`, "indeterminate", round),
      );
      engine.ingestEvidence(
        "A",
        incarnationId,
        dialOutcome("H", `ok-${round}`, "success", round),
      );
    }

    expect(stallWarnings(log.records)).toHaveLength(0);

    authority.dispose();
  });

  it("does not materialise an evidence record for a host whose dial was dropped", () => {
    // The instrument reads the streak WITHOUT `hostEvidence()`, because the
    // evidence map's emptiness is load-bearing ("never dialed" gates the
    // launch-time ensure). A diagnostic that created records here would change
    // which hosts get provisioned - observable as a lease that stops being
    // `connecting` for a host nothing legitimately dialed.
    const log = createRecordingAuthorityLog();
    const { authority, incarnationId } = attachedAuthority(log);

    authority.engine.ingestEvidence(
      "A",
      incarnationId,
      dialOutcome("H", "a1", "indeterminate", 0),
    );

    expect(findLease(authority.engine.snapshot().leases, "H")?.status).toBe(
      "connecting",
    );
    expect(dialLogs(log.records)[0].detail.refusalStreak).toBe(0);

    authority.dispose();
  });
});

// ---------------------------------------------------- cold-start hold (M7)

describe("SelectionAuthorityEngineImpl - cold-start hold: a restarting LOCAL target is waited for, not failed over", () => {
  /**
   * Seed an empty fleet. Set the outage before the first local host appears
   * to test the target hold, or after it becomes effective to test the
   * incumbent hold. Proof of life determines whether that hold is bounded.
   *
   * The empty seed matters as much as the signal: the constructor's own
   * fleet-seed commit runs with `localHostId: null` (no target, no local
   * host), so it can never touch `mruEffectiveHostIds` or any host's
   * proof-of-life latch - only the later `fleet.publish` the test drives is
   * this process's FIRST look at L or R. Publishing L from construction
   * instead would let the auto-ensure's transient `connecting` (usable,
   * before the outage signal is even read) serve L on that very first
   * commit and falsify the cold-start premise before a single assertion
   * runs.
   */
  function coldBootAuthorityWithOutageSignal(
    clock: FakeAuthorityClock,
    initialOutage: boolean,
    localHostEnsure: LocalHostEnsurePort,
    poolConfigured: boolean,
  ): {
    readonly engine: SelectionAuthorityEngineImpl;
    readonly fleet: InMemoryHostFleetSource;
    readonly events: RecordedEngineEvent[];
    setOutage(inExpectedOutage: boolean): void;
    dispose(): void;
  } {
    const fleet = new InMemoryHostFleetSource({
      revision: 0,
      identityGeneration: 0,
      localHostId: null,
      hosts: [],
    });
    const identity = {
      current: () => ({ identityKey: "acct-1", generation: 0 }),
      onChanged: () => ({ dispose: () => undefined }),
    };
    let outageState = initialOutage;
    const outageListeners = new Set<(inExpectedOutage: boolean) => void>();
    const outage: LocalHostOutageSignal = {
      inExpectedOutage: () => outageState,
      onChanged: (listener) => {
        outageListeners.add(listener);
        return { dispose: () => outageListeners.delete(listener) };
      },
    };
    const engine = new SelectionAuthorityEngineImpl({
      fleet,
      identity,
      localHostEnsure,
      localOutage: outage,
      clock,
      newIncarnationId: createIncrementingIncarnationIds(),
      log: silentAuthorityLog,
      poolConfigured,
    });
    const { events } = recordEngineEvents(engine);
    return {
      engine,
      fleet,
      events,
      setOutage: (inExpectedOutage) => {
        outageState = inExpectedOutage;
        for (const listener of Array.from(outageListeners)) {
          listener(inExpectedOutage);
        }
      },
      dispose: () => engine.dispose(),
    };
  }

  it("COLD START HOLD: a never-served process holds ∅ for a restarting LOCAL target instead of failing over to a usable remote", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = coldBootAuthorityWithOutageSignal(
      clock,
      true,
      readyLocalHostEnsurePort(),
      false,
    );
    const { engine, fleet } = authority;

    // The mutation lane was ALREADY cycling the local host before the fleet
    // ever answered - the launch-reconcile-races-boot shape the hold exists
    // for. Publishing L (local, cycling) + R (remote, an ordinarily fine
    // failover candidate) is this process's FIRST look at either host.
    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("R", "remote")]);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe(
      "restarting-expected",
    );
    expect(findLease(engine.snapshot().leases, "R")?.status).toBe("connecting");
    expect(engine.snapshot().effectiveHostId).toBeNull();

    // Still held with no new evidence, comfortably inside the 20s ceiling -
    // this is what distinguishes a genuine hold from a one-shot ∅ that just
    // happens to be the first answer.
    clock.advance(COLD_START_LOCAL_RESTART_HOLD_CEILING_MS / 2);
    expect(engine.snapshot().effectiveHostId).toBeNull();
    expect(engine.snapshot().effectiveHostId).not.toBe("R");

    authority.dispose();
  });

  it("serves an open pool during a cold-start local restart hold, and moves to the local computer when it answers", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = coldBootAuthorityWithOutageSignal(
      clock,
      true,
      readyLocalHostEnsurePort(),
      true,
    );
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "A");
    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("pool", "pool", "established", clock.now()),
    );
    const from = authority.events.length;
    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("R", "remote")]);

    expect(findLease(engine.snapshot().leases, "L")?.status).toBe(
      "restarting-expected",
    );
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(engine.snapshot().noPeerPresentation).toBeNull();
    clock.advance(COLD_START_LOCAL_RESTART_HOLD_CEILING_MS);
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });

    authority.setOutage(false);
    engine.ingestEvidence("A", incarnation, {
      ...sessionEvidence("L", "l-1", "established", clock.now()),
      hostInstanceId: "l-1",
    });
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "L",
    });
    expect(servingTrace(authority.events, from)).toEqual(["pool", "L"]);
    authority.dispose();
  });

  it("starts the no-peer budget only after an unreachable pool outlasts a local restart hold", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = coldBootAuthorityWithOutageSignal(
      clock,
      true,
      readyLocalHostEnsurePort(),
      true,
    );
    const { engine, fleet } = authority;
    attachReporter(engine, "window");
    fleet.publish(0, "L", [fleetHost("L", "local")]);

    expect(engine.snapshot().effectiveHostId).toBeNull();
    expect(engine.snapshot().servingPeer).toBeNull();
    expect(engine.snapshot().noPeerPresentation).toBeNull();
    clock.advance(COLD_START_LOCAL_RESTART_HOLD_CEILING_MS - 1);
    expect(engine.snapshot().noPeerPresentation).toBeNull();

    clock.advance(1);
    expect(engine.snapshot().effectiveHostId).toBeNull();
    expect(engine.snapshot().noPeerPresentation).toBe("connecting");
    clock.advance(HOST_STARTING_BUDGET_MS - 1);
    expect(engine.snapshot().noPeerPresentation).toBe("connecting");
    clock.advance(1);
    expect(engine.snapshot().noPeerPresentation).toBe("offline");
    authority.dispose();
  });

  it("P1 FIX - ONE WINDOW PER EPISODE: after the ceiling lapses onto R, a later ∅ adopts a newly-usable Q at once instead of re-arming a fresh hold on the still-restarting L", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = coldBootAuthorityWithOutageSignal(
      clock,
      true,
      readyLocalHostEnsurePort(),
      false,
    );
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "A");

    // 1. The ordinary cold start: L cycling, R a usable remote, hold engaged.
    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("R", "remote")]);
    expect(engine.snapshot().effectiveHostId).toBeNull();

    // 2. The ceiling lapses and R takes over. The LAPSE ITSELF is what the
    //    rest of this test is about: L has had its window for this episode.
    clock.advance(COLD_START_LOCAL_RESTART_HOLD_CEILING_MS + 1);
    expect(engine.snapshot().effectiveHostId).toBe("R");

    // 3. R dies with nothing else usable, so the authority genuinely reaches ∅
    //    - the transition that used to destroy the lapse record, because the
    //    pass that saw R still effective decided no host was being awaited.
    killHostWithRefusals(engine, "A", incarnation, "R");
    expect(engine.snapshot().effectiveHostId).toBeNull();

    // 4. A usable Q appears while L is STILL cycling under the same intent -
    //    no new restart episode, just a fleet that now has an answer.
    clock.advance(1_000);
    fleet.publish(0, "L", [
      fleetHost("L", "local"),
      fleetHost("R", "remote"),
      fleetHost("Q", "remote"),
    ]);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe(
      "restarting-expected",
    );

    // THE REGRESSION: a second full 20s of ∅ - and this one narrates as the
    // hard "No host is available" card, not as a launch, because the window
    // has been served since. Q must be adopted on the spot.
    expect(engine.snapshot().effectiveHostId).toBe("Q");

    authority.dispose();
  });

  it("a local computer that has served this process and restarts serves the open pool while its expected-outage lane runs, and serves again once ready", async () => {
    const clock = createFakeAuthorityClock(0);
    const authority = coldBootAuthorityWithOutageSignal(
      clock,
      false,
      readyLocalHostEnsurePort(),
      true,
    );
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "A");
    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("pool", "pool", "established", clock.now()),
    );
    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("R", "remote")]);
    await Promise.resolve();
    await Promise.resolve();
    const from = authority.events.length;
    engine.ingestEvidence("A", incarnation, {
      ...sessionEvidence("L", "l-1", "established", clock.now()),
      hostInstanceId: "l-1",
    });
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "L",
    });

    authority.setOutage(true);
    engine.ingestEvidence(
      "A",
      incarnation,
      sessionEvidence("L", "l-1", "lost", clock.now()),
    );
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe(
      "restarting-expected",
    );
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    clock.advance(LOCAL_EXPECTED_OUTAGE_CEILING_MS + 1);
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });

    authority.setOutage(false);
    engine.ingestEvidence("A", incarnation, {
      ...sessionEvidence("L", "l-2", "established", clock.now()),
      hostInstanceId: "l-2",
    });
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    clock.advance(1);
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "L",
    });
    expect(servingTrace(authority.events, from)).toEqual(["L", "pool", "L"]);
    authority.dispose();
  });

  it("P1 FIX - NEVER A FIRST WINDOW AFTER SERVICE: a local restart that begins only after the app has been serving gets no ∅ hold at all, so a newly usable Q is adopted at once", async () => {
    const clock = createFakeAuthorityClock(0);
    const authority = coldBootAuthorityWithOutageSignal(
      clock,
      false,
      unavailableLocalHostEnsurePort,
      false,
    );
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "A");

    // The app works: nothing is cycling, and derivation names a host. R,
    // because this machine's host cannot be provisioned at all. Which host it
    // is does not matter - what matters is that ∅ has stopped being a launch
    // story for this process, because the window narrator renders any later ∅
    // as the hard "No host is available" card.
    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("R", "remote")]);
    // Settle the construction-time ensure: while it is outstanding L reads
    // `connecting` (usable) and outranks R as the target, so the premise of
    // this test - a process serving a REMOTE - only holds once it has come
    // back unavailable.
    await Promise.resolve();
    await Promise.resolve();
    expect(engine.snapshot().effectiveHostId).toBe("R");

    // The remote dies too. Real ∅, correctly narrated as a verdict.
    killHostWithRefusals(engine, "A", incarnation, "R");
    expect(engine.snapshot().effectiveHostId).toBeNull();

    // NOW the local host starts cycling - the first restart episode this
    // process has seen, so there is no lapsed record to stop a hold arming.
    // The episode guard cannot help here; only "derivation has named a host
    // before" can.
    clock.advance(1_000);
    authority.setOutage(true);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe(
      "restarting-expected",
    );

    // A usable machine appears. Holding ∅ for it would put the ∅ modal in
    // front of a user who was working a moment ago, for the full ceiling,
    // with a host right there - the hold buying a modal rather than
    // preventing a flicker.
    fleet.publish(0, "L", [
      fleetHost("L", "local"),
      fleetHost("R", "remote"),
      fleetHost("Q", "remote"),
    ]);
    expect(engine.snapshot().effectiveHostId).toBe("Q");

    authority.dispose();
  });

  it("LANDS ON THE TARGET ONCE: ending the outage before the ceiling adopts L directly, with no intermediate hop onto R", async () => {
    const clock = createFakeAuthorityClock(0);
    const authority = coldBootAuthorityWithOutageSignal(
      clock,
      true,
      readyLocalHostEnsurePort(),
      false,
    );
    const { engine, fleet, events } = authority;

    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("R", "remote")]);
    expect(engine.snapshot().effectiveHostId).toBeNull();

    // Well inside the 20s ceiling - the boot was slow, not hung.
    clock.advance(5_000);
    expect(engine.snapshot().effectiveHostId).toBeNull();

    // The mutation lane finishes; L is now a live candidate again.
    authority.setOutage(false);
    expect(findLease(engine.snapshot().leases, "L")?.status).not.toBe(
      "restarting-expected",
    );
    expect(engine.snapshot().effectiveHostId).toBe("L");

    // The full event log never once pointed a window at R - the hold's whole
    // job is to make that hop unnecessary when the target lands in time.
    for (const event of events) {
      if (event.kind !== "selection") continue;
      expect(event.change.effectiveHostId).not.toBe("R");
    }

    // Let the ensure the outage's end just triggered settle before disposing.
    await Promise.resolve();
    await Promise.resolve();
    authority.dispose();
  });

  it("BOUNDED: the ceiling forces a fallback to R at 20s even with the LOCAL OUTAGE signal (a 15-minute hold) still true - the exact 'stuck on the startup screen' regression this ceiling prevents", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = coldBootAuthorityWithOutageSignal(
      clock,
      true,
      readyLocalHostEnsurePort(),
      false,
    );
    const { engine, fleet } = authority;

    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("R", "remote")]);
    expect(engine.snapshot().effectiveHostId).toBeNull();

    // Just short of the ceiling: still held, and the outage signal has not
    // moved - the premise that the fall-through below is the CEILING firing,
    // not the outage lapsing on its own (it will not for another ~14 minutes,
    // LOCAL_EXPECTED_OUTAGE_CEILING_MS).
    clock.advance(COLD_START_LOCAL_RESTART_HOLD_CEILING_MS - 1);
    expect(engine.snapshot().effectiveHostId).toBeNull();
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe(
      "restarting-expected",
    );

    // The ceiling itself, reached with NO new evidence - the engine's own
    // deadline timer, not a report, is what wakes this transition. L's lease
    // is UNCHANGED (still restarting-expected): the hold decays on ITS OWN
    // ceiling, not on the underlying episode lapsing.
    clock.advance(1);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe(
      "restarting-expected",
    );
    expect(engine.snapshot().effectiveHostId).toBe("R");

    authority.dispose();
  });

  it("after the ceiling forces R, a later-usable local target recovers only through the ordinary RETURN_TO_TARGET_STABILITY_MS window - no special-casing", async () => {
    const clock = createFakeAuthorityClock(0);
    const authority = coldBootAuthorityWithOutageSignal(
      clock,
      true,
      readyLocalHostEnsurePort(),
      false,
    );
    const { engine, fleet } = authority;

    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("R", "remote")]);
    clock.advance(COLD_START_LOCAL_RESTART_HOLD_CEILING_MS);
    expect(engine.snapshot().effectiveHostId).toBe("R");

    // The outage ends; L becomes usable. The engine is FailedOver now (R is
    // effective, L is target) - the ORDINARY M6 return-to-target window
    // applies from here, not the hold (the hold's own ceiling already
    // lapsed when it forced R, and `holdsForColdStart` never re-arms a
    // window for the SAME host once its ceiling has lapsed - see the NO
    // RE-ARM pin below).
    authority.setOutage(false);
    expect(findLease(engine.snapshot().leases, "L")?.status).not.toBe(
      "restarting-expected",
    );
    expect(engine.snapshot().effectiveHostId).toBe("R");

    // Let the ensure the outage's end just triggered settle. Until it does,
    // `trackUsability`'s in-flight-ensure branch re-stamps L's `usableSince`
    // to `now` on EVERY commit (F5: a booting host accrues no stability while
    // its own request is outstanding), which would make the window below a
    // moving target instead of the fixed 20s check it is meant to be.
    await Promise.resolve();
    await Promise.resolve();

    clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1);
    expect(engine.snapshot().effectiveHostId).toBe("R");

    clock.advance(1);
    expect(engine.snapshot().effectiveHostId).toBe("L");

    authority.dispose();
  });

  it("P1 FIX - UNPROVEN INCUMBENT IS BOUNDED: a local host that became effective only because the engine's own ensure is in flight - never proven alive - gets the BOUNDED hold once it starts restarting, not the unbounded D5/M6 one", () => {
    const clock = createFakeAuthorityClock(0);
    // An ensure whose promise NEVER settles - the exact shape the review
    // finding caught `noteEffective` recording: L reads `connecting` (usable)
    // purely because THIS process's own launch-time ensure is outstanding,
    // never because anything has actually answered it (arm 2 of
    // `deriveLease`).
    const authority = coldBootAuthorityWithOutageSignal(
      clock,
      false,
      neverResolvingLocalHostEnsurePort(),
      false,
    );
    const { engine, fleet } = authority;

    // First look at L (local) and R (a fine, usable remote). No outage yet,
    // so the never-dialed local host draws the launch ensure and derives
    // `connecting` - usable - and is picked as both target and effective.
    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("R", "remote")]);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("connecting");
    expect(engine.snapshot().effectiveHostId).toBe("L");

    // The mutation lane starts cycling L a moment later - AFTER the ensure
    // was already minted. This is exactly the case the module header's
    // "COMPOSITION" pin protects: the outage signal alone cannot flip L's
    // lease while this engine's own ensure is still outstanding for it, so
    // nothing observable changes yet.
    clock.advance(30_000);
    authority.setOutage(true);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("connecting");
    expect(engine.snapshot().effectiveHostId).toBe("L");

    // The ensure's OWN in-flight ceiling (B2) is what finally retires the
    // token - the outage's independent 15-minute ceiling (started 30s later)
    // still has comfortable room left, so the freed arm reveals
    // `restarting-expected`, not `dead`.
    clock.advance(LOCAL_EXPECTED_OUTAGE_CEILING_MS - 30_000);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe(
      "restarting-expected",
    );
    // L is STILL the effective host - the D5/M6 exemption never newly
    // selects a restarting host, but it does not throw the app off an
    // already-effective one either. What changed is which ARM is holding
    // it: the incumbent has never proved itself, so this is the bounded
    // cold-start hold, not the unbounded one.
    expect(engine.snapshot().effectiveHostId).toBe("L");

    // BOUNDED: comfortably inside the 20s ceiling, still held.
    clock.advance(COLD_START_LOCAL_RESTART_HOLD_CEILING_MS - 1);
    expect(engine.snapshot().effectiveHostId).toBe("L");

    // At the ceiling, with NO new evidence, the engine's own deadline timer
    // falls through to the usable remote. An MRU entry from `connecting`
    // alone must not extend the hold to the full 15-minute outage ceiling.
    clock.advance(1);
    expect(engine.snapshot().effectiveHostId).toBe("R");

    authority.dispose();
  });

  it("P1 FIX - PROVEN INCUMBENT STAYS UNBOUNDED: a local host proved alive by its own successful ensure keeps the unbounded D5/M6 hold once it starts restarting", async () => {
    const clock = createFakeAuthorityClock(0);
    const authority = coldBootAuthorityWithOutageSignal(
      clock,
      false,
      readyLocalHostEnsurePort(),
      false,
    );
    const { engine, fleet } = authority;

    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("R", "remote")]);
    expect(engine.snapshot().effectiveHostId).toBe("L");

    // Let the launch ensure settle: a `{ ok: true }` completion is FIRSTHAND
    // proof of life (`onHostProvedAlive`) - the one thing the previous pin's
    // incumbent never got.
    await Promise.resolve();
    await Promise.resolve();

    // Now the mutation lane starts cycling L. With the ensure already
    // settled (no token left to mask arm 3), the outage signal reaches
    // `deriveLease` directly and L reads `restarting-expected` at once.
    authority.setOutage(true);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe(
      "restarting-expected",
    );
    expect(engine.snapshot().effectiveHostId).toBe("L");

    // UNBOUNDED: well past the 20s cold-start ceiling that bounded the
    // UNPROVEN incumbent above - this is the D5/M6 hold at full strength,
    // because `hasProvedAliveAtLeastOnce("L")` is true.
    clock.advance(60_000);
    expect(engine.snapshot().effectiveHostId).toBe("L");
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe(
      "restarting-expected",
    );

    authority.dispose();
  });

  it("P1 FIX - RE-KEY ON HOST REPLACEMENT: a fleet republish that swaps the LOCAL identity mid-hold gives the new host its own full 20s window, not the old host's remaining time", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = coldBootAuthorityWithOutageSignal(
      clock,
      true,
      readyLocalHostEnsurePort(),
      false,
    );
    const { engine, fleet } = authority;

    // L1 is cycling before the fleet ever answers (the TARGET-side hold,
    // like the "COLD START HOLD" pin above): ∅ while it is awaited.
    fleet.publish(0, "L1", [
      fleetHost("L1", "local"),
      fleetHost("R", "remote"),
    ]);
    expect(findLease(engine.snapshot().leases, "L1")?.status).toBe(
      "restarting-expected",
    );
    expect(engine.snapshot().effectiveHostId).toBeNull();

    // Comfortably inside L1's window.
    clock.advance(15_000);
    expect(engine.snapshot().effectiveHostId).toBeNull();

    // The desktop republishes on a local-identity change (PID metadata,
    // re-enrolment): a DIFFERENT host, L2, is now `localHostId`, and it is
    // ALSO cycling (the outage signal is a port-level fact, not scoped to
    // one host id).
    fleet.publish(0, "L2", [
      fleetHost("L2", "local"),
      fleetHost("R", "remote"),
    ]);
    expect(findLease(engine.snapshot().leases, "L2")?.status).toBe(
      "restarting-expected",
    );
    expect(engine.snapshot().effectiveHostId).toBeNull();

    // 10 more seconds - 25s total since L1's window opened, past what WOULD
    // have been L1's 20s ceiling. Still held: L2 re-keyed the hold to ITS
    // OWN start (t=15s), not L1's elapsed time.
    clock.advance(10_000);
    expect(engine.snapshot().effectiveHostId).toBeNull();

    // 20s after the SWAP (t=15s + 20s = t=35s), L2's own window lapses.
    clock.advance(COLD_START_LOCAL_RESTART_HOLD_CEILING_MS - 10_000);
    expect(engine.snapshot().effectiveHostId).toBe("R");

    authority.dispose();
  });

  it("P1 FIX - NO RE-ARM AFTER LAPSE: once the ceiling has forced a fallback, further passes for the SAME still-restarting host do not re-engage the hold", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = coldBootAuthorityWithOutageSignal(
      clock,
      true,
      readyLocalHostEnsurePort(),
      false,
    );
    const { engine, fleet } = authority;

    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("R", "remote")]);
    expect(engine.snapshot().effectiveHostId).toBeNull();

    // The ceiling forces R, exactly as in the "BOUNDED" pin above.
    clock.advance(COLD_START_LOCAL_RESTART_HOLD_CEILING_MS);
    expect(engine.snapshot().effectiveHostId).toBe("R");

    // A FURTHER PASS for the SAME host, still restarting: the registry
    // re-publishes the same membership (a periodic refresh, not a change).
    // `holdsForColdStart("L", ...)` is invoked again on this pass - via the
    // LOCAL-TARGET arm, since L is still the target and still
    // `restarting-expected` - and must not re-arm a fresh window just
    // because it is being asked about again.
    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("R", "remote")]);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe(
      "restarting-expected",
    );
    expect(engine.snapshot().effectiveHostId).toBe("R");

    // More time and more passes - still no re-arm.
    clock.advance(COLD_START_LOCAL_RESTART_HOLD_CEILING_MS);
    fleet.publish(0, "L", [fleetHost("L", "local"), fleetHost("R", "remote")]);
    expect(engine.snapshot().effectiveHostId).toBe("R");

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - cold-start hold does not apply once the process has served", () => {
  it("keeps the serving remote when the local target starts restarting after failover", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("R", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: ensure.port,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");

    expect(engine.snapshot().targetHostId).toBe("L");

    await ensure.resolve(false);
    killHostWithRefusals(engine, "A", incarnation, "L");
    expect(engine.snapshot().effectiveHostId).toBe("R");

    engine.ingestEvidence(
      "A",
      incarnation,
      restartIntent("L", "tomb-relaunch", null, clock.now()),
    );
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe(
      "restarting-expected",
    );
    expect(engine.snapshot().effectiveHostId).toBe("R");

    clock.advance(COLD_START_LOCAL_RESTART_HOLD_CEILING_MS / 2);
    expect(engine.snapshot().effectiveHostId).toBe("R");
    clock.advance(COLD_START_LOCAL_RESTART_HOLD_CEILING_MS);
    expect(engine.snapshot().effectiveHostId).toBe("R");

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - cold-start hold is LOCAL-target-only", () => {
  it("skips a restarting remote at cold start when there is no local host", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, fleet } = authority;
    const incarnation = attachReporter(engine, "A");

    engine.ingestEvidence(
      "A",
      incarnation,
      restartIntent("P", "tomb-remote", null, clock.now()),
    );

    fleet.publish(0, null, [
      fleetHost("P", "remote"),
      fleetHost("R", "remote"),
    ]);
    expect(engine.snapshot().targetHostId).toBeNull();
    expect(findLease(engine.snapshot().leases, "P")?.status).toBe(
      "restarting-expected",
    );
    expect(engine.snapshot().effectiveHostId).toBe("R");

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - sandboxes are fleet members the engine never chooses", () => {
  const sandboxHost = (hostId: string): HostFleetEntry => ({
    hostId,
    kind: "sandbox",
    teamOwned: false,
    route: "relay",
  });

  it("failover skips a sandbox that precedes a healthy remote in fleet order", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [
          fleetHost("P", "remote"),
          sandboxHost("S"),
          fleetHost("Y", "remote"),
        ],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");
    expect(engine.snapshot().effectiveHostId).toBe("P");

    killHostWithRefusals(engine, "A", incarnation, "P");
    clock.advance(0);

    expect(engine.snapshot().effectiveHostId).toBe("Y");
    authority.dispose();
  });

  it("leaves the effective host empty when only a metered sandbox remains", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("P", "remote"), sandboxHost("S")],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");
    expect(engine.snapshot().effectiveHostId).toBe("P");

    killHostWithRefusals(engine, "A", incarnation, "P");
    clock.advance(0);

    expect(findLease(engine.snapshot().leases, "S")?.status).toBe("connecting");
    expect(engine.snapshot().effectiveHostId).toBeNull();
    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - team hosts", () => {
  const remoteHost = (hostId: string, teamOwned: boolean): HostFleetEntry => ({
    hostId,
    kind: "remote",
    teamOwned,
    route: "relay",
  });

  it("never selects a remote team-owned host at boot or on failover", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [
          remoteHost("A", true),
          remoteHost("P", false),
          remoteHost("T2", true),
        ],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "A");
    expect(engine.snapshot().effectiveHostId).toBe("P");

    killHostWithRefusals(engine, "A", incarnation, "P");

    expect(engine.snapshot().effectiveHostId).toBeNull();
    expect(findLease(engine.snapshot().leases, "A")?.status).toBe("connecting");
    expect(findLease(engine.snapshot().leases, "T2")?.status).toBe(
      "connecting",
    );

    authority.dispose();
  });

  it("moves off a remote computer when a later fleet snapshot marks it team-owned", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [remoteHost("P", false), remoteHost("Q", false)],
      },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine, fleet } = authority;
    attachReporter(engine, "A");
    expect(engine.snapshot().effectiveHostId).toBe("P");

    fleet.publish(0, null, [remoteHost("P", true), remoteHost("Q", false)]);

    expect(engine.snapshot().effectiveHostId).toBe("Q");
    expect(lastSelectionChange(authority.events).cause).toBe("fleet-shift");

    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - a host the relay says is absent leaves the automatic pick", () => {
  const DIAL_LATENCY_MS = 2_000;
  const PARKED_REFUSAL_PERIOD_MS = 15_000;
  const STEP_MS = 100;
  const EPSILON_MS = 500;
  const OFFLINE_COUNT = 19;
  /** How long the session cache keeps a released remote session parked. */
  const PARK_LINGER_MS = 60_000;

  /** `offline-00` .. `offline-18`: every one sorts before `online-a`. */
  const offlineIds = Array.from(
    { length: OFFLINE_COUNT },
    (_, index) => `offline-${String(index).padStart(2, "0")}`,
  );
  const ONLINE_IDS = new Set(["online-a", "online-b"]);

  interface Walk {
    readonly effectiveHistory: readonly string[];
    /** When the online host was effective AND its lease read `ready`. */
    readonly onlineReadyAt: number | null;
    /** Relay answers each host received while it was the effective host. */
    readonly answersWhileEffective: ReadonlyMap<string, number>;
    /** Hosts whose lease read `dead` before their third refusal was reported. */
    readonly deadBeforeThirdRefusal: readonly string[];
    /** Hosts whose parked connection was released and ended its absence. */
    readonly absenceEnds: readonly string[];
    readonly finalEffective: string | null;
  }

  /**
   * A cold start over a remote-only fleet, with a window
   * that follows the engine. Each host the engine makes effective is dialled
   * once, and the dial's answer arrives `latencyOf(hostId)` later. An offline
   * host's answer is the relay's "no leg attached" on a parked connection:
   * it is repeated every 15 s for as long as the connection is held, and the
   * connection stays held for {@link PARK_LINGER_MS} after the selection moves
   * on (the session cache's linger), when it is released and its absence ends.
   * An online host's answer is a dial success and a session.
   */
  function walk(
    hosts: readonly HostFleetEntry[],
    durationMs: number,
    latencyOf: (hostId: string) => number,
  ): Walk {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: { identityGeneration: 0, localHostId: null, hosts },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const incarnation = attachReporter(engine, "window");
    const effectiveHistory: string[] = [];
    const answersWhileEffective = new Map<string, number>();
    const reportedRefusals = new Map<string, number>();
    const deadBeforeThirdRefusal = new Set<string>();
    const absenceEnds: string[] = [];
    let onlineReadyAt: number | null = null;
    let effectiveNow: string | null = null;

    interface Connection {
      /** Stops the lingering release, when the host is effective again. */
      cancelRelease: (() => void) | null;
      release: () => void;
    }
    const connections = new Map<string, Connection>();

    const ingest = (report: SelectionEvidenceReport): void => {
      engine.ingestEvidence("window", incarnation, report);
    };

    const dial = (hostId: string): void => {
      const parkId = `${hostId}#park`;
      let cancelPending: (() => void) | null = null;
      let held = true;
      let refusals = 0;
      const answerOffline = (): void => {
        refusals += 1;
        reportedRefusals.set(hostId, refusals);
        if (engine.snapshot().effectiveHostId === hostId) {
          answersWhileEffective.set(
            hostId,
            (answersWhileEffective.get(hostId) ?? 0) + 1,
          );
        }
        ingest(
          hostAbsentRefusal(
            hostId,
            `${parkId}-no-host-${refusals}`,
            parkId,
            clock.now(),
          ),
        );
        if (held) {
          cancelPending = clock.schedule(
            PARKED_REFUSAL_PERIOD_MS,
            answerOffline,
          );
        }
      };
      const answerOnline = (): void => {
        ingest(dialOutcome(hostId, `${hostId}#dial`, "success", clock.now()));
        ingest(
          sessionEvidence(
            hostId,
            `${hostId}#session`,
            "established",
            clock.now(),
          ),
        );
        const snapshot = engine.snapshot();
        if (
          onlineReadyAt === null &&
          snapshot.effectiveHostId === hostId &&
          findLease(snapshot.leases, hostId)?.status === "ready"
        ) {
          onlineReadyAt = clock.now();
        }
      };
      cancelPending = clock.schedule(
        latencyOf(hostId),
        ONLINE_IDS.has(hostId) ? answerOnline : answerOffline,
      );
      const connection: Connection = {
        cancelRelease: null,
        release: () => {
          if (ONLINE_IDS.has(hostId)) return;
          connection.cancelRelease = clock.schedule(PARK_LINGER_MS, () => {
            held = false;
            cancelPending?.();
            absenceEnds.push(hostId);
            connections.delete(hostId);
            ingest(absenceEnded(hostId, parkId, clock.now()));
          });
        },
      };
      connections.set(hostId, connection);
    };

    const follow = (): void => {
      const effective = engine.snapshot().effectiveHostId;
      if (effective === effectiveNow) return;
      if (effectiveNow !== null) connections.get(effectiveNow)?.release();
      effectiveNow = effective;
      if (effective === null) return;
      effectiveHistory.push(effective);
      const held = connections.get(effective);
      if (held === undefined) {
        dial(effective);
      } else {
        held.cancelRelease?.();
        held.cancelRelease = null;
      }
    };
    const subscription = engine.onSelectionChanged(follow);
    follow();

    for (let elapsed = 0; elapsed < durationMs; elapsed += STEP_MS) {
      clock.advance(STEP_MS);
      for (const lease of engine.snapshot().leases) {
        if (
          lease.status === "dead" &&
          (reportedRefusals.get(lease.hostId) ?? 0) < 3
        ) {
          deadBeforeThirdRefusal.add(lease.hostId);
        }
      }
    }
    const walked: Walk = {
      effectiveHistory,
      onlineReadyAt,
      answersWhileEffective,
      deadBeforeThirdRefusal: [...deadBeforeThirdRefusal],
      absenceEnds,
      finalEffective: engine.snapshot().effectiveHostId,
    };
    subscription.dispose();
    authority.dispose();
    return walked;
  }

  /** The same fleet published forward, reversed, and in a fixed shuffle. */
  function inEveryOrder(
    hosts: readonly HostFleetEntry[],
  ): readonly (readonly HostFleetEntry[])[] {
    return [
      hosts,
      [...hosts].reverse(),
      [
        ...hosts.filter((_, index) => index % 2 === 1),
        ...hosts.filter((_, index) => index % 2 === 0).reverse(),
      ],
    ];
  }

  const everyDialTakesTwoSeconds = (): number => DIAL_LATENCY_MS;

  it("reaches the online computer within one dial when the registry lists every offline computer as refused by the relay", () => {
    const hosts = [
      ...offlineIds.map((hostId) => routedHost(hostId, "relay-refused")),
      routedHost("online-a", "relay"),
      routedHost("online-b", "relay"),
    ];

    for (const order of inEveryOrder(hosts)) {
      const walked = walk(order, 20_000, everyDialTakesTwoSeconds);

      expect(walked.effectiveHistory).toEqual(["online-a"]);
      expect(walked.onlineReadyAt).toBeLessThanOrEqual(
        DIAL_LATENCY_MS + EPSILON_MS,
      );
      expect(walked.finalEffective).toBe("online-a");
      expect(walked.answersWhileEffective.size).toBe(0);
      expect(walked.deadBeforeThirdRefusal).toEqual([]);
    }
  });

  it("costs each offline computer one relay answer, not a refusal streak, when the registry still lists them all as reachable, and holds the online pick once their parks end", () => {
    const hosts = [
      ...offlineIds.map((hostId) => routedHost(hostId, "relay")),
      routedHost("online-a", "relay"),
      routedHost("online-b", "relay"),
    ];

    for (const order of inEveryOrder(hosts)) {
      // Long enough for every parked connection to be released and end.
      const walked = walk(order, 150_000, everyDialTakesTwoSeconds);

      expect(walked.effectiveHistory).toEqual([...offlineIds, "online-a"]);
      expect(walked.onlineReadyAt).toBeLessThanOrEqual(
        (OFFLINE_COUNT + 1) * (DIAL_LATENCY_MS + EPSILON_MS),
      );
      expect([...walked.answersWhileEffective.entries()]).toEqual(
        offlineIds.map((hostId) => [hostId, 1]),
      );
      expect(walked.absenceEnds).toEqual(offlineIds);
      expect(walked.finalEffective).toBe("online-a");
      expect(walked.deadBeforeThirdRefusal).toEqual([]);
    }
  });

  it("picks the same online computer when the offline computers answer after different delays", () => {
    const hosts = [
      ...offlineIds.map((hostId) => routedHost(hostId, "relay")),
      routedHost("online-a", "relay"),
      routedHost("online-b", "relay"),
    ];
    const index = (hostId: string): number => offlineIds.indexOf(hostId);
    const latencyOf = (hostId: string): number => {
      if (hostId === "offline-05") return 6_000;
      return index(hostId) < 0
        ? DIAL_LATENCY_MS
        : 2_000 + (index(hostId) % 3) * 500;
    };
    const totalMs = [...offlineIds, "online-a"].reduce(
      (sum, hostId) => sum + latencyOf(hostId),
      0,
    );

    for (const order of inEveryOrder(hosts)) {
      const walked = walk(order, 120_000, latencyOf);

      expect(walked.effectiveHistory).toEqual([...offlineIds, "online-a"]);
      expect(walked.onlineReadyAt).toBeLessThanOrEqual(
        totalMs + (OFFLINE_COUNT + 1) * EPSILON_MS,
      );
      expect(walked.finalEffective).toBe("online-a");
      expect(walked.deadBeforeThirdRefusal).toEqual([]);
    }
  });

  /** A cold start over `hosts` with a reporter attached; the engine reads no local host. */
  function coldStart(hosts: readonly HostFleetEntry[]) {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: { identityGeneration: 0, localHostId: null, hosts },
      initialIdentityKey: "acct-1",
      clock,
    });
    const incarnation = attachReporter(authority.engine, "window");
    const ingest = (report: SelectionEvidenceReport): void => {
      authority.engine.ingestEvidence("window", incarnation, report);
    };
    const effective = (): string | null =>
      authority.engine.snapshot().effectiveHostId;
    const leaseStatus = (hostId: string) =>
      findLease(authority.engine.snapshot().leases, hostId)?.status;
    return { authority, clock, ingest, effective, leaseStatus };
  }

  it("keeps a proved host effective when the park that kept an earlier-ranked host out ends after one refusal", () => {
    const { authority, clock, ingest, effective, leaseStatus } = coldStart([
      routedHost("A", "relay"),
      routedHost("B", "relay"),
    ]);
    expect(effective()).toBe("A");
    ingest(hostAbsentRefusal("A", "n1", "park-A", clock.now()));
    expect(effective()).toBe("B");
    ingest(dialOutcome("B", "ok", "success", clock.now()));
    ingest(sessionEvidence("B", "s1", "established", clock.now()));
    const selected: (string | null)[] = [];
    const subscription = authority.engine.onSelectionChanged((event) => {
      selected.push(event.change.effectiveHostId);
    });

    ingest(absenceEnded("A", "park-A", clock.now()));
    expect(effective()).toBe("B");
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS + 1_000);

    expect(leaseStatus("A")).toBe("connecting");
    expect(effective()).toBe("B");
    expect(selected).not.toContain("A");
    subscription.dispose();
    authority.dispose();
  });

  it("keeps an incumbent that has served until its lease dies at the third host-absent refusal", () => {
    const { authority, clock, ingest, effective, leaseStatus } = coldStart([
      fleetHost("A", "remote"),
      fleetHost("B", "remote"),
    ]);
    expect(effective()).toBe("A");
    ingest(dialOutcome("A", "ok", "success", clock.now()));
    ingest(sessionEvidence("A", "s1", "established", clock.now()));
    ingest(sessionEvidence("A", "s1", "lost", clock.now()));

    ingest(hostAbsentRefusal("A", "n1", "park-1", clock.now()));
    ingest(hostAbsentRefusal("A", "n2", "park-1", clock.now()));
    expect(effective()).toBe("A");
    expect(leaseStatus("A")).not.toBe("dead");

    ingest(hostAbsentRefusal("A", "n3", "park-1", clock.now()));
    expect(leaseStatus("A")).toBe("dead");
    expect(effective()).toBe("B");

    authority.dispose();
  });

  it.each([
    [
      "a dial success",
      (hostId: string, at: number) => dialOutcome(hostId, "ok", "success", at),
    ],
    [
      "a session",
      (hostId: string, at: number) =>
        sessionEvidence(hostId, "s1", "established", at),
    ],
  ])(
    "makes a host the relay reported absent a candidate again once %s proves it alive",
    (_name, proof) => {
      const { authority, clock, ingest, effective } = coldStart([
        fleetHost("A", "remote"),
        fleetHost("B", "remote"),
      ]);
      expect(effective()).toBe("A");
      ingest(hostAbsentRefusal("A", "n1", "park-1", clock.now()));
      expect(effective()).toBe("B");

      ingest(proof("A", clock.now()));
      clock.advance(FAILOVER_CANDIDATE_STABILITY_MS + 1_000);

      expect(effective()).toBe("A");
      authority.dispose();
    },
  );

  it("does not take a never-proved host out of the automatic pick for a plain refusal", () => {
    const { authority, clock, ingest, effective, leaseStatus } = coldStart([
      fleetHost("A", "remote"),
      fleetHost("B", "remote"),
    ]);
    expect(effective()).toBe("A");

    ingest(dialRefusal("A", "r1", clock.now()));
    ingest(dialRefusal("A", "r2", clock.now()));
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS + 1_000);

    expect(effective()).toBe("A");
    expect(leaseStatus("A")).toBe("connecting");
    authority.dispose();
  });

  it("selects no host at once when every candidate has been reported absent, while their leases still read connecting", () => {
    const { authority, clock, ingest, effective, leaseStatus } = coldStart([
      fleetHost("A", "remote"),
      fleetHost("B", "remote"),
    ]);

    ingest(hostAbsentRefusal("A", "n1", "park-1", clock.now()));
    expect(effective()).toBe("B");
    ingest(hostAbsentRefusal("B", "n2", "park-1", clock.now()));

    expect(effective()).toBeNull();
    expect(leaseStatus("A")).toBe("connecting");
    expect(leaseStatus("B")).toBe("connecting");
    authority.dispose();
  });

  it("ranks a relay-refused host last without excluding it, and a connectable one ahead of an unconfirmed one", () => {
    const refusedLast = coldStart([
      routedHost("A", "relay-refused"),
      routedHost("B", "relay"),
    ]);
    expect(refusedLast.effective()).toBe("B");
    refusedLast.ingest(
      hostAbsentRefusal("B", "n1", "park-1", refusedLast.clock.now()),
    );
    expect(refusedLast.effective()).toBe("A");
    refusedLast.authority.dispose();

    const unconfirmed = coldStart([
      routedHost("A", "relay-unconfirmed"),
      routedHost("B", "relay"),
    ]);
    expect(unconfirmed.effective()).toBe("B");
    unconfirmed.authority.dispose();
  });

  it("moves off an incumbent that has never proved alive at once when a newer snapshot ranks another host first, and keeps one that has", () => {
    const unproved = coldStart([
      routedHost("A", "relay-unconfirmed"),
      routedHost("B", "relay"),
    ]);
    expect(unproved.effective()).toBe("B");
    unproved.authority.fleet.publish(0, null, [
      routedHost("A", "relay"),
      routedHost("B", "relay"),
    ]);
    expect(unproved.effective()).toBe("A");
    unproved.authority.dispose();

    const proved = coldStart([
      routedHost("A", "relay-unconfirmed"),
      routedHost("B", "relay"),
    ]);
    expect(proved.effective()).toBe("B");
    proved.ingest(
      sessionEvidence("B", "s1", "established", proved.clock.now()),
    );
    proved.authority.fleet.publish(0, null, [
      routedHost("A", "relay"),
      routedHost("B", "relay"),
    ]);
    proved.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS + 1_000);
    expect(proved.effective()).toBe("B");
    proved.authority.dispose();
  });

  describe("the absent mark belongs to the window that saw the relay's answer", () => {
    /** Reporter `r1` has reported the only remote computer absent at startup. */
    function absentOnReporterOne() {
      const clock = createFakeAuthorityClock(0);
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: null,
          hosts: [routedHost("A", "relay")],
        },
        initialIdentityKey: "acct-1",
        clock,
      });
      const { engine } = authority;
      const incarnationOne = attachReporter(engine, "r1");
      expect(engine.snapshot().effectiveHostId).toBe("A");
      engine.ingestEvidence(
        "r1",
        incarnationOne,
        hostAbsentRefusal("A", "n1", "park-1", clock.now()),
      );
      expect(engine.snapshot().effectiveHostId).toBeNull();
      /** A is a candidate again, its lease untouched, its streak still 1. */
      const expectBackInThePick = (
        reporterId: string,
        incarnation: string,
      ): void => {
        expect(engine.snapshot().effectiveHostId).toBe("A");
        expect(findLease(engine.snapshot().leases, "A")?.status).toBe(
          "connecting",
        );
        engine.ingestEvidence(
          reporterId,
          incarnation,
          dialRefusal("A", `${reporterId}-r1`, clock.now()),
        );
        expect(findLease(engine.snapshot().leases, "A")?.status).toBe(
          "connecting",
        );
        engine.ingestEvidence(
          reporterId,
          incarnation,
          dialRefusal("A", `${reporterId}-r2`, clock.now()),
        );
        expect(findLease(engine.snapshot().leases, "A")?.status).toBe("dead");
      };
      return { authority, engine, clock, incarnationOne, expectBackInThePick };
    }

    function remoteMember(
      hostId: string,
      teamOwned: boolean,
      route: HostFleetEntry["route"],
    ): HostFleetEntry {
      return { hostId, kind: "remote", teamOwned, route };
    }

    /** Known park ids retired at a fleet boundary must not re-mark A; a fresh park still can. */
    function expectKnownParkRetiredAndFreshParkTakesOut(
      engine: SelectionAuthorityEngineImpl,
      incarnation: string,
      clock: FakeAuthorityClock,
      knownParkId: string,
    ): void {
      expect(engine.snapshot().effectiveHostId).toBe("A");
      engine.ingestEvidence(
        "r1",
        incarnation,
        hostAbsentRefusal("A", "late-known", knownParkId, clock.now()),
      );
      expect(engine.snapshot().effectiveHostId).toBe("A");
      engine.ingestEvidence(
        "r1",
        incarnation,
        hostAbsentRefusal("A", "fresh-park", "park-fresh", clock.now()),
      );
      expect(engine.snapshot().effectiveHostId).toBeNull();
    }

    it("returns the host to the pick when the window that reported it is detached", () => {
      const { authority, engine, expectBackInThePick } = absentOnReporterOne();

      engine.reporterDetached("r1");
      const incarnationTwo = attachReporter(engine, "r2");

      expectBackInThePick("r2", incarnationTwo);
      authority.dispose();
    });

    it("returns the host to the pick when the attached window reports its parked connection gone, leaving the streak alone", () => {
      const { authority, engine, clock, incarnationOne, expectBackInThePick } =
        absentOnReporterOne();

      engine.ingestEvidence(
        "r1",
        incarnationOne,
        absenceEnded("A", "park-1", clock.now()),
      );

      expectBackInThePick("r1", incarnationOne);
      authority.dispose();
    });

    it("keeps the host out until every attached window that reported it absent has reported its connection gone", () => {
      const { authority, engine, clock, incarnationOne } =
        absentOnReporterOne();
      const incarnationTwo = attachReporter(engine, "r2");
      engine.ingestEvidence(
        "r2",
        incarnationTwo,
        hostAbsentRefusal("A", "n2", "park-1", clock.now()),
      );

      engine.ingestEvidence(
        "r1",
        incarnationOne,
        absenceEnded("A", "park-1", clock.now()),
      );
      expect(engine.snapshot().effectiveHostId).toBeNull();

      engine.ingestEvidence(
        "r2",
        incarnationTwo,
        absenceEnded("A", "park-1", clock.now()),
      );
      expect(engine.snapshot().effectiveHostId).toBe("A");
      authority.dispose();
    });

    it("keeps the host out until every parked connection of one window that reported it has ended, and ignores an end it never accepted", () => {
      const { authority, engine, clock, incarnationOne } =
        absentOnReporterOne();
      engine.ingestEvidence(
        "r1",
        incarnationOne,
        hostAbsentRefusal("A", "n2", "park-2", clock.now()),
      );

      engine.ingestEvidence(
        "r1",
        incarnationOne,
        absenceEnded("A", "never-accepted", clock.now()),
      );
      expect(engine.snapshot().effectiveHostId).toBeNull();

      engine.ingestEvidence(
        "r1",
        incarnationOne,
        absenceEnded("A", "park-1", clock.now()),
      );
      expect(engine.snapshot().effectiveHostId).toBeNull();

      engine.ingestEvidence(
        "r1",
        incarnationOne,
        absenceEnded("A", "park-2", clock.now()),
      );
      expect(engine.snapshot().effectiveHostId).toBe("A");
      authority.dispose();
    });

    it("never selects a host its connection's loss is about to kill when the ordinary refusal comes before the end of its park", () => {
      const clock = createFakeAuthorityClock(0);
      const authority = createTestAuthority({
        initialFleet: {
          identityGeneration: 0,
          localHostId: null,
          hosts: [routedHost("A", "relay"), routedHost("B", "relay")],
        },
        initialIdentityKey: "acct-1",
        clock,
      });
      const { engine } = authority;
      const incarnation = attachReporter(engine, "r1");
      const ingest = (report: SelectionEvidenceReport): void => {
        engine.ingestEvidence("r1", incarnation, report);
      };
      ingest(hostAbsentRefusal("A", "n1", "park-1", clock.now()));
      ingest(hostAbsentRefusal("A", "n2", "park-1", clock.now()));
      expect(engine.snapshot().effectiveHostId).toBe("B");
      const selected: (string | null)[] = [];
      const subscription = engine.onSelectionChanged((event) => {
        selected.push(event.change.effectiveHostId);
      });

      // The connection's loss, as the session reports it: an ORDINARY
      // confirmed refusal first, then the end of the park it had reported.
      ingest(dialRefusal("A", "n3", clock.now()));
      ingest(absenceEnded("A", "park-1", clock.now()));

      expect(findLease(engine.snapshot().leases, "A")?.status).toBe("dead");
      expect(selected).not.toContain("A");
      expect(engine.snapshot().effectiveHostId).toBe("B");
      subscription.dispose();
      authority.dispose();
    });

    it("returns the host to the pick when the window re-attaches with an empty inventory", () => {
      const { authority, engine, expectBackInThePick } = absentOnReporterOne();

      const rotated = attachReporter(engine, "r1");

      expectBackInThePick("r1", rotated);
      authority.dispose();
    });

    it("keeps the host out while another attached window reported it absent, and returns it once only a window that saw nothing remains", () => {
      const { authority, engine, clock } = absentOnReporterOne();
      attachReporter(engine, "r3");
      const incarnationTwo = attachReporter(engine, "r2");
      engine.ingestEvidence(
        "r2",
        incarnationTwo,
        hostAbsentRefusal("A", "n2", "park-1", clock.now()),
      );

      engine.reporterDetached("r1");
      expect(engine.snapshot().effectiveHostId).toBeNull();

      engine.reporterDetached("r2");
      expect(engine.snapshot().effectiveHostId).toBe("A");
      authority.dispose();
    });

    it("returns the host to the pick after a same-id personal/team/personal fleet change, ignores a later report from the retired park, and lets a fresh park take it out", () => {
      const { authority, engine, clock, incarnationOne } =
        absentOnReporterOne();

      authority.fleet.publish(0, null, [remoteMember("A", true, "relay")]);
      expect(engine.snapshot().effectiveHostId).toBeNull();

      authority.fleet.publish(0, null, [remoteMember("A", false, "relay")]);
      expectKnownParkRetiredAndFreshParkTakesOut(
        engine,
        incarnationOne,
        clock,
        "park-1",
      );
      authority.dispose();
    });

    it("returns the host to the pick after a same-id relay/direct/relay fleet change, ignores a later report from the retired park, and lets a fresh park take it out", () => {
      const { authority, engine, clock, incarnationOne } =
        absentOnReporterOne();

      authority.fleet.publish(0, null, [remoteMember("A", false, "direct")]);
      expect(engine.snapshot().effectiveHostId).toBe("A");

      authority.fleet.publish(0, null, [remoteMember("A", false, "relay")]);
      expectKnownParkRetiredAndFreshParkTakesOut(
        engine,
        incarnationOne,
        clock,
        "park-1",
      );
      authority.dispose();
    });

    it.each([
      {
        title:
          "an already observed park after the host left the fleet and rejoined under the same id",
        proveAlive: false,
        knownParkId: "park-1",
      },
      {
        title:
          "a park observed while the host was live after the same id left the fleet and rejoined",
        proveAlive: true,
        knownParkId: "park-K",
      },
    ])(
      "does not let a later report from $title exclude it",
      ({ proveAlive, knownParkId }) => {
        const { authority, engine, clock, incarnationOne } =
          absentOnReporterOne();
        if (proveAlive) {
          engine.ingestEvidence(
            "r1",
            incarnationOne,
            sessionEvidence("A", "s1", "established", clock.now()),
          );
          expect(engine.snapshot().effectiveHostId).toBe("A");
          engine.ingestEvidence(
            "r1",
            incarnationOne,
            hostAbsentRefusal("A", "k-observe", "park-K", clock.now()),
          );
          expect(engine.snapshot().effectiveHostId).toBe("A");
        }

        authority.fleet.publish(0, null, []);
        authority.fleet.publish(0, null, [routedHost("A", "relay")]);
        if (proveAlive) {
          engine.ingestEvidence(
            "r1",
            incarnationOne,
            sessionEvidence("A", "s1", "lost", clock.now()),
          );
        }

        expectKnownParkRetiredAndFreshParkTakesOut(
          engine,
          incarnationOne,
          clock,
          knownParkId,
        );
        authority.dispose();
      },
    );
  });
});

describe("SelectionAuthorityEngineImpl - a wake settles once, through the evidence kernel", () => {
  // Two clocks run here: the authority's fake clock, which the engine and the
  // kernel's `now()` read, and vitest's fake timers, which drive the kernel's
  // settle timer (a global setTimeout). `Wake.advance` moves both by the same
  // amount, then lets the in-process client deliver what the kernel reported.
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  interface Wake {
    readonly authority: TestAuthority;
    readonly kernel: SelectionEvidenceKernel;
    readonly peers: () => string;
    advance(ms: number): Promise<void>;
    flush(): Promise<void>;
    dispose(): void;
  }

  async function windowOnPool(): Promise<Wake> {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("R", "remote")],
      },
      initialIdentityKey: "acct-wake",
      clock,
      poolConfigured: true,
    });
    const client = createInProcessSelectionAuthorityClient(
      authority.engine,
      silentAuthorityLog,
    );
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => clock.now(),
      log: silentAuthorityLog,
    });
    const flush = async (): Promise<void> => {
      for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    };
    await kernel.start();
    await flush();
    return {
      authority,
      kernel,
      peers: () => JSON.stringify(authority.engine.snapshot().servingPeer),
      advance: async (ms) => {
        clock.advance(ms);
        vi.advanceTimersByTime(ms);
        await flush();
      },
      flush,
      dispose: () => {
        kernel.dispose();
        client.dispose();
        authority.dispose();
      },
    };
  }

  const ROUTE_R = JSON.stringify({ kind: "computer", hostId: "R" });

  it("returns to a computer that came back after a wake at the same time whichever connection reopens first", async () => {
    const returnTimes: number[] = [];
    for (const order of ["computer first", "pool first"] as const) {
      const wake = await windowOnPool();
      try {
        const { kernel } = wake;
        // Before the sleep: the pool is open and computer R has departed.
        kernel.sessionEstablished("pool", "pool-1", "remote-relay", undefined);
        kernel.sessionEstablished("R", "r-1", "remote-relay", undefined);
        kernel.sessionLost("R", "r-1", "remote-relay");
        for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
          kernel.reportDialRefusal(
            "R",
            `r-refused-${i}`,
            "remote-relay",
            false,
            null,
          );
        }
        await wake.flush();
        expect(wake.peers()).toBe(JSON.stringify({ kind: "pool" }));

        kernel.noteSuspended();
        await wake.advance(60_000);
        kernel.noteResumed();
        let computerReopenedAt = 0;

        // After the wake: the pool's socket is gone and redials, and R is back.
        const reopenR = (): void => {
          computerReopenedAt = wake.authority.clock.now();
          kernel.sessionEstablished("R", "r-2", "remote-relay", undefined);
        };
        const reopenPool = (): void => {
          kernel.sessionLost("pool", "pool-1", "remote-relay");
          kernel.sessionEstablished(
            "pool",
            "pool-2",
            "remote-relay",
            undefined,
          );
        };
        if (order === "computer first") {
          reopenR();
          await wake.advance(2_000);
          reopenPool();
        } else {
          reopenPool();
          await wake.advance(2_000);
          reopenR();
        }
        await wake.flush();

        let returnedAt: number | null = null;
        for (let step = 0; step < 60 && returnedAt === null; step += 1) {
          if (wake.peers() === ROUTE_R) returnedAt = wake.authority.clock.now();
          else await wake.advance(1_000);
        }
        if (returnedAt === null) throw new Error("never returned to R");
        returnTimes.push(returnedAt - computerReopenedAt);
      } finally {
        wake.dispose();
      }
    }
    // Measured from when R's session opened.
    expect(returnTimes).toEqual([
      RETURN_TO_TARGET_STABILITY_MS,
      RETURN_TO_TARGET_STABILITY_MS,
    ]);
  });

  it("keeps serving from computer R while R answers absent for 7 s after a wake and attaches at 12 s", async () => {
    const wake = await windowOnPool();
    try {
      const { kernel } = wake;
      kernel.sessionEstablished("pool", "pool-1", "remote-relay", undefined);
      kernel.sessionEstablished("R", "r-1", "remote-relay", undefined);
      await wake.flush();
      expect(wake.peers()).toBe(ROUTE_R);

      kernel.noteSuspended();
      // Both sockets die in the sleep; the pool redials after the wake.
      kernel.sessionLost("R", "r-1", "remote-relay");
      kernel.sessionLost("pool", "pool-1", "remote-relay");
      await wake.advance(120_000);
      kernel.noteResumed();
      kernel.sessionEstablished("pool", "pool-2", "remote-relay", undefined);
      await wake.flush();

      const seen: string[] = [wake.peers()];
      const absentAt = [1_000, 3_000, 7_000];
      let elapsed = 0;
      for (const [index, at] of absentAt.entries()) {
        await wake.advance(at - elapsed);
        elapsed = at;
        kernel.reportDialHostAbsent(
          "R",
          `absent-${index}`,
          `park-${index}`,
          "remote-relay",
        );
        await wake.flush();
        seen.push(wake.peers());
      }
      await wake.advance(12_000 - elapsed);
      kernel.sessionEstablished("R", "r-2", "remote-relay", undefined);
      await wake.flush();
      seen.push(wake.peers());
      for (let step = 0; step < 40; step += 1) {
        await wake.advance(1_000);
        seen.push(wake.peers());
      }

      expect(new Set(seen)).toEqual(new Set([ROUTE_R]));
    } finally {
      wake.dispose();
    }
  });
});

describe("SelectionAuthorityEngineImpl - a ready computer serves", () => {
  const sandboxHost = (hostId: string): HostFleetEntry => ({
    hostId,
    kind: "sandbox",
    teamOwned: false,
    route: "relay",
  });

  it("moves from a ready remote computer straight to the local computer once stable, never through the cloud", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("Q", "remote")],
      },
      initialIdentityKey: "account",
      clock,
      localHostEnsure: readyLocalHostEnsurePort(),
      poolConfigured: true,
    });
    const { engine } = authority;
    const window = attachReporter(engine, "window");
    poolOpen(authority, window);
    establish(authority, window, "Q", "q-1");
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "Q",
    });
    const from = authority.events.length;

    establish(authority, window, "L", "l-1");
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);

    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "L",
    });
    expect(servingTrace(authority.events, from)).toEqual(["L"]);
    authority.dispose();
  });

  it("serves a ready remote computer while the local computer has no evidence and the cloud is open", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("remote", "remote")],
      },
      initialIdentityKey: "account",
      clock,
      localHostEnsure: readyLocalHostEnsurePort(),
      poolConfigured: true,
    });
    const { engine } = authority;
    const window = attachReporter(engine, "window");
    poolOpen(authority, window);
    establish(authority, window, "remote", "r-1");

    expect(engine.snapshot()).toMatchObject({
      effectiveHostId: "L",
      servingPeer: { kind: "computer", hostId: "remote" },
    });
    authority.dispose();
  });

  it("serves a second ready computer while the first computer comes up, then moves to the first after 5 s of ready", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("P", "remote"), fleetHost("Q", "remote")],
      },
      initialIdentityKey: "account",
      clock,
      poolConfigured: true,
    });
    const { engine } = authority;
    const window = attachReporter(engine, "window");
    poolOpen(authority, window);
    const from = authority.events.length;

    establish(authority, window, "Q", "q-1");
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "Q",
    });

    establish(authority, window, "P", "p-1");
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "Q",
    });
    clock.advance(1);
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "P",
    });
    expect(servingTrace(authority.events, from)).toEqual(["Q", "P"]);
    authority.dispose();
  });

  it("restarts the candidate's 5 s clock when its session breaks before the window ends", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("P", "remote"), fleetHost("Q", "remote")],
      },
      initialIdentityKey: "account",
      clock,
      poolConfigured: true,
    });
    const { engine } = authority;
    const window = attachReporter(engine, "window");
    poolOpen(authority, window);
    establish(authority, window, "Q", "q-1");

    establish(authority, window, "P", "p-1");
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1000);
    engine.ingestEvidence(
      "window",
      window,
      sessionEvidence("P", "p-1", "lost", clock.now()),
    );
    clock.advance(500);
    establish(authority, window, "P", "p-2");

    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "Q",
    });
    clock.advance(1);
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "P",
    });
    authority.dispose();
  });

  it("serves a ready remote computer after an account switch while the local computer is still connecting", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("P", "remote")],
      },
      initialIdentityKey: "acct-1",
      clock,
      localHostEnsure: readyLocalHostEnsurePort(),
      poolConfigured: true,
    });
    const { engine, identity } = authority;
    let window = attachReporter(engine, "window");
    establish(authority, window, "L", "l-1");
    killHostWithRefusals(engine, "window", window, "P");
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "L",
    });

    const hosts = [fleetHost("L", "local"), fleetHost("P", "remote")];
    identity.set("acct-2");
    authority.fleet.publish(1, "L", hosts);
    window = attachReporter(engine, "window");
    poolOpen(authority, window);
    establish(authority, window, "P", "p-2");

    expect(engine.snapshot()).toMatchObject({
      effectiveHostId: "L",
      servingPeer: { kind: "computer", hostId: "P" },
    });
    authority.dispose();
  });

  it("keeps serving from a remote while the newly discovered local host stabilizes", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: EMPTY_FLEET_SEED,
      initialIdentityKey: "account",
      clock,
      localHostEnsure: ensure.port,
      poolConfigured: true,
    });
    const { engine, fleet } = authority;
    const remote = fleetHost("P", "remote");
    fleet.publishRegistry(0, null, [remote], null);
    const window = attachReporter(engine, "window");
    poolOpen(authority, window);
    establish(authority, window, "P", "p-1");
    const from = authority.events.length;

    fleet.publishRegistry(
      0,
      "L",
      [fleetHost("L", "local"), remote],
      ["L", "P"],
    );
    await ensure.resolve(true);
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "P",
    });
    establish(authority, window, "L", "l-1");
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "P",
    });
    clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1);
    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "P",
    });
    clock.advance(1);

    expect(engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "L",
    });
    expect(servingTrace(authority.events, from)).toEqual(["P", "L"]);
    authority.dispose();
  });

  it("stops using a ready computer when it becomes team-owned", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("P", "remote"), fleetHost("Q", "remote")],
      },
      initialIdentityKey: "account",
      clock,
      poolConfigured: false,
    });
    const window = attachReporter(authority.engine, "window");
    establish(authority, window, "P", "p-1");
    expect(authority.engine.snapshot().effectiveHostId).toBe("P");
    expect(authority.engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "P",
    });

    authority.fleet.publishRegistry(
      0,
      null,
      [
        { hostId: "P", kind: "remote", teamOwned: true, route: "relay" },
        fleetHost("Q", "remote"),
      ],
      ["P", "Q"],
    );

    expect(authority.engine.snapshot().effectiveHostId).toBe("Q");
    expect(authority.engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: "Q",
    });
    authority.dispose();
  });

  it("serves the cloud when no computer is ready and the cloud is open", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("P", "remote"), fleetHost("Q", "remote")],
      },
      initialIdentityKey: "account",
      clock,
      poolConfigured: true,
    });
    const window = attachReporter(authority.engine, "window");
    poolOpen(authority, window);

    expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    authority.dispose();
  });

  it("holds the serving computer while it reconnects, until three refusals", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("R", "remote")],
      },
      initialIdentityKey: "account",
      clock,
      poolConfigured: true,
    });
    const { engine } = authority;
    const window = attachReporter(engine, "window");
    poolOpen(authority, window);
    establish(authority, window, "R", "r-1");
    engine.ingestEvidence(
      "window",
      window,
      sessionEvidence("R", "r-1", "lost", clock.now()),
    );
    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK - 1; i += 1) {
      engine.ingestEvidence(
        "window",
        window,
        dialRefusal("R", `R-refusal-${i}`, clock.now()),
      );
      expect(engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: "R",
      });
    }
    engine.ingestEvidence(
      "window",
      window,
      dialRefusal("R", "R-refusal-last", clock.now()),
    );

    expect(engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    authority.dispose();
  });

  it("keeps serving from the pool when only a sandbox is ready", () => {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost("P", "remote"), sandboxHost("Q")],
      },
      initialIdentityKey: "account",
      clock,
      poolConfigured: true,
    });
    const window = attachReporter(authority.engine, "window");
    poolOpen(authority, window);
    establish(authority, window, "Q", "q-1");

    expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    authority.dispose();
  });

  it("counts local readiness from attach so the target serves as soon as it becomes effective again", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local"), fleetHost("Q", "remote")],
      },
      initialIdentityKey: "account",
      clock,
      localHostEnsure: ensure.port,
      poolConfigured: true,
    });
    const { engine } = authority;
    await ensure.resolve(false);
    const window = attachReporter(engine, "window");
    poolOpen(authority, window);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("dead");
    establish(authority, window, "Q", "q-1");
    expect(engine.snapshot()).toMatchObject({
      effectiveHostId: "Q",
      servingPeer: { kind: "computer", hostId: "Q" },
    });

    establish(authority, window, "L", "l-1");
    clock.advance(RETURN_TO_TARGET_STABILITY_MS);

    expect(engine.snapshot()).toMatchObject({
      effectiveHostId: "L",
      servingPeer: { kind: "computer", hostId: "L" },
    });
    authority.dispose();
  });
});

describe("SelectionAuthorityEngineImpl - Traycer cloud at once while the local computer starts or restarts", () => {
  async function ownComputerAuthority(input: {
    readonly poolConfigured: boolean;
    readonly remotes: readonly string[];
    readonly localHostEnsure?: LocalHostEnsurePort;
  }) {
    const clock = createFakeAuthorityClock(0);
    const outage = controllableOutage();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [
          fleetHost("L", "local"),
          ...input.remotes.map((hostId) => fleetHost(hostId, "remote")),
        ],
      },
      initialIdentityKey: "account",
      clock,
      localHostEnsure: input.localHostEnsure ?? readyLocalHostEnsurePort(),
      localHostOutage: outage.signal,
      poolConfigured: input.poolConfigured,
    });
    const window = attachReporter(authority.engine, "window");
    await Promise.resolve();
    await Promise.resolve();
    return { authority, clock, outage, window };
  }

  function serving(
    authority: Pick<TestAuthority, "engine">,
  ): ServingPeer | null {
    return authority.engine.snapshot().servingPeer;
  }

  const OWN: ServingPeer = { kind: "computer", hostId: "L" };

  it("holds the local computer while a local ensure is in flight and the pool session is not open", () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: EMPTY_FLEET_SEED,
      initialIdentityKey: "account",
      clock,
      localHostEnsure: ensure.port,
      poolConfigured: true,
    });
    attachReporter(authority.engine, "window");
    const from = authority.events.length;
    authority.fleet.publish(0, "L", [fleetHost("L", "local")]);

    expect(serving(authority)).toEqual(OWN);
    clock.advance(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS - 1);
    expect(serving(authority)).toEqual(OWN);
    expect(servingTrace(authority.events, from)).toEqual(["L"]);
    authority.dispose();
  });

  it("serves the other ready computer, never the cloud, while the local computer restarts, and returns after 5 s of ready", async () => {
    const { authority, clock, outage, window } = await ownComputerAuthority({
      poolConfigured: true,
      remotes: ["Q"],
    });
    poolOpen(authority, window);
    const from = authority.events.length;
    establish(authority, window, "L", "l-1");
    establish(authority, window, "Q", "q-1");
    expect(serving(authority)).toEqual(OWN);

    outage.set(true);
    authority.engine.ingestEvidence(
      "window",
      window,
      sessionEvidence("L", "l-1", "lost", clock.now()),
    );
    expect(serving(authority)).toEqual({ kind: "computer", hostId: "Q" });
    outage.set(false);
    establish(authority, window, "L", "l-2");
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
    expect(serving(authority)).toEqual({ kind: "computer", hostId: "Q" });
    clock.advance(1);

    expect(serving(authority)).toEqual(OWN);
    expect(servingTrace(authority.events, from)).toEqual(["L", "Q", "L"]);
    authority.dispose();
  });

  it.each([
    { remotes: ["Q"], away: { kind: "computer", hostId: "Q" } as const },
    { remotes: [], away: { kind: "pool" } as const },
  ])(
    "keeps serving $away.kind when the local computer's session is back before its lane ends, and returns 5 s after the lane",
    async ({ remotes, away }) => {
      const { authority, clock, outage, window } = await ownComputerAuthority({
        poolConfigured: true,
        remotes,
      });
      poolOpen(authority, window);
      const from = authority.events.length;
      establish(authority, window, "L", "l-1");
      for (const hostId of remotes) establish(authority, window, hostId, "q-1");
      expect(serving(authority)).toEqual(OWN);

      outage.set(true);
      authority.engine.ingestEvidence(
        "window",
        window,
        sessionEvidence("L", "l-1", "lost", clock.now()),
      );
      expect(serving(authority)).toEqual(away);

      // The new process answers while the lane is still converging.
      establish(authority, window, "L", "l-2");
      expect(serving(authority)).toEqual(away);
      clock.advance(1_000);
      expect(serving(authority)).toEqual(away);

      outage.set(false);
      clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
      expect(serving(authority)).toEqual(away);
      clock.advance(1);

      expect(serving(authority)).toEqual(OWN);
      expect(servingTrace(authority.events, from)).toEqual([
        "L",
        away.kind === "pool" ? "pool" : away.hostId,
        "L",
      ]);
      authority.dispose();
    },
  );

  it("returns to the local computer only after 5 s of ready without a break, and a reconnect still holds it", async () => {
    const { authority, clock, outage, window } = await ownComputerAuthority({
      poolConfigured: true,
      remotes: [],
    });
    const { engine } = authority;
    poolOpen(authority, window);
    const from = authority.events.length;
    establish(authority, window, "L", "l-1");
    outage.set(true);
    authority.engine.ingestEvidence(
      "window",
      window,
      sessionEvidence("L", "l-1", "lost", clock.now()),
    );
    expect(serving(authority)).toEqual({ kind: "pool" });
    outage.set(false);

    establish(authority, window, "L", "l-2");
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1000);
    engine.ingestEvidence(
      "window",
      window,
      sessionEvidence("L", "l-2", "lost", clock.now()),
    );
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(serving(authority)).toEqual({ kind: "pool" });

    establish(authority, window, "L", "l-3");
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
    expect(serving(authority)).toEqual({ kind: "pool" });
    clock.advance(1);
    expect(serving(authority)).toEqual(OWN);
    expect(servingTrace(authority.events, from)).toEqual(["L", "pool", "L"]);

    engine.ingestEvidence(
      "window",
      window,
      sessionEvidence("L", "l-3", "lost", clock.now()),
    );
    for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK - 1; i += 1) {
      engine.ingestEvidence(
        "window",
        window,
        dialRefusal("L", `L-refusal-${i}`, clock.now()),
      );
      expect(serving(authority)).toEqual(OWN);
    }
    expect(servingTrace(authority.events, from)).toEqual(["L", "pool", "L"]);
    authority.dispose();
  });

  it("keeps the local computer serving while a lane job runs with its session up, and serves the cloud once the session drops", async () => {
    const { authority, clock, outage, window } = await ownComputerAuthority({
      poolConfigured: true,
      remotes: [],
    });
    const { engine } = authority;
    poolOpen(authority, window);
    establish(authority, window, "L", "l-1");
    expect(serving(authority)).toEqual(OWN);

    // A HostController job that restarts nothing, such as a lifecycle mode
    // change: the outage lane runs while the host stays up.
    outage.set(true);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe(
      "restarting-expected",
    );
    expect(serving(authority)).toEqual(OWN);

    engine.ingestEvidence(
      "window",
      window,
      sessionEvidence("L", "l-1", "lost", clock.now()),
    );
    expect(serving(authority)).toEqual({ kind: "pool" });
    authority.dispose();
  });

  it("keeps a remote computer's announced restart held for its episode while the cloud is open", async () => {
    const { authority, clock, window } = await ownComputerAuthority({
      poolConfigured: true,
      remotes: ["R"],
    });
    const { engine } = authority;
    authority.fleet.publish(0, null, [fleetHost("R", "remote")]);
    poolOpen(authority, window);
    establish(authority, window, "R", "r-1");
    const from = authority.events.length;

    engine.ingestEvidence(
      "window",
      window,
      restartIntent("R", "r-restart", null, clock.now()),
    );
    clock.advance(RESTART_INTENT_EPISODE_MS - 1);

    expect(serving(authority)).toEqual({ kind: "computer", hostId: "R" });
    expect(servingTrace(authority.events, from)).toEqual([]);
    authority.dispose();
  });

  it("keeps the local computer held through its restart while the pool session is not open", async () => {
    const { authority, clock, outage, window } = await ownComputerAuthority({
      poolConfigured: true,
      remotes: [],
    });
    establish(authority, window, "L", "l-1");
    const from = authority.events.length;

    outage.set(true);
    clock.advance(LOCAL_EXPECTED_OUTAGE_CEILING_MS - 1);

    expect(serving(authority)).toEqual(OWN);
    expect(servingTrace(authority.events, from)).toEqual([]);
    authority.dispose();
  });

  it("expires the local session during expected outage, then recovers only after the returned session", async () => {
    const ensures: PromiseWithResolvers<{ readonly ok: true }>[] = [];
    const { authority, clock, outage, window } = await ownComputerAuthority({
      poolConfigured: false,
      remotes: [],
      localHostEnsure: {
        ensureReady: () => {
          const ensure = Promise.withResolvers<{ readonly ok: true }>();
          ensures.push(ensure);
          return ensure.promise;
        },
      },
    });
    const { engine } = authority;
    const coldEnsure = ensures[0];
    if (coldEnsure === undefined) throw new Error("expected cold ensure");
    establish(authority, window, "L", "l-1");
    coldEnsure.resolve({ ok: true });
    await coldEnsure.promise;
    expect(engine.snapshot().effectiveHostId).toBe("L");

    outage.set(true);
    engine.ingestEvidence(
      "window",
      window,
      sessionEvidence("L", "l-1", "lost", clock.now()),
    );
    expect(outage.signal.inExpectedOutage()).toBe(true);

    clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS - 1);
    expect(findLease(engine.snapshot().leases, "L")?.status).not.toBe("dead");
    clock.advance(1);
    expect(findLease(engine.snapshot().leases, "L")).toMatchObject({
      status: "dead",
      dead: { reason: "offline" },
    });

    outage.set(false);
    const postExpiryEnsure = ensures[1];
    if (postExpiryEnsure === undefined)
      throw new Error("expected post-expiry ensure after the lane releases");
    postExpiryEnsure.resolve({ ok: true });
    await postExpiryEnsure.promise;
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("dead");

    establish(authority, window, "L", "l-2");
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("ready");
    authority.dispose();
  });

  it("with no pool configured, holds the local computer through its launch and its restart", async () => {
    const launch = createDeferredEnsure();
    const { authority, clock, outage, window } = await ownComputerAuthority({
      poolConfigured: false,
      remotes: [],
      localHostEnsure: launch.port,
    });
    const from = authority.events.length;
    expect(serving(authority)).toEqual(OWN);
    clock.advance(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS - 1);
    expect(serving(authority)).toEqual(OWN);

    establish(authority, window, "L", "l-1");
    outage.set(true);
    clock.advance(LOCAL_EXPECTED_OUTAGE_CEILING_MS - 1);
    expect(serving(authority)).toEqual(OWN);
    expect(servingTrace(authority.events, from)).toEqual([]);
    authority.dispose();
  });

  /** The local host stops for good while the app starts it again, and is back 6 s later. */
  async function restartLocalHostWithRemote(input: {
    readonly poolConfigured: boolean;
    readonly remoteAnswers: "nobody-signed-in" | "signed-in";
  }) {
    const ensures: PromiseWithResolvers<{ readonly ok: true }>[] = [];
    const { authority, clock, window } = await ownComputerAuthority({
      poolConfigured: input.poolConfigured,
      remotes: ["Q"],
      localHostEnsure: {
        ensureReady: () => {
          const ensure = Promise.withResolvers<{ readonly ok: true }>();
          ensures.push(ensure);
          return ensure.promise;
        },
      },
    });
    const { engine } = authority;
    const settleEnsures = async (): Promise<void> => {
      for (const ensure of ensures.splice(0)) {
        ensure.resolve({ ok: true });
        await ensure.promise;
      }
    };
    if (input.poolConfigured) poolOpen(authority, window);
    establish(authority, window, "L", "l-1");
    await settleEnsures();
    expect(engine.snapshot().effectiveHostId).toBe("L");

    clock.advance(1_000);
    engine.ingestEvidence("window", window, {
      kind: "final-stop",
      hostId: "L",
      hostInstanceId: "l-1",
      at: clock.now(),
    });
    engine.ingestEvidence(
      "window",
      window,
      sessionEvidence("L", "l-1", "lost", clock.now()),
    );
    expect(engine.snapshot().effectiveHostId).toBe("Q");
    if (input.remoteAnswers === "nobody-signed-in") {
      const report = parseSelectionEvidenceReport({
        kind: "nobody-signed-in",
        hostId: "Q",
        at: clock.now(),
      });
      if (report === null) throw new Error("expected evidence to parse");
      engine.ingestEvidence("window", window, report);
    } else {
      establish(authority, window, "Q", "q-1");
    }
    const whileAway = engine.snapshot().effectiveHostId;
    clock.advance(6_000);
    await settleEnsures();
    establish(authority, window, "L", "l-2");
    return { authority, clock, window, whileAway };
  }

  it("leaves a computer nobody is signed in on, and returns to the local host the moment it is back", async () => {
    const { authority, whileAway } = await restartLocalHostWithRemote({
      poolConfigured: false,
      remoteAnswers: "nobody-signed-in",
    });

    expect(whileAway).toBeNull();
    expect(authority.engine.snapshot().effectiveHostId).toBe("L");
    authority.dispose();
  });

  it("serves the cloud, never a computer nobody is signed in on, until the local host's return window ends", async () => {
    const { authority, clock, whileAway } = await restartLocalHostWithRemote({
      poolConfigured: true,
      remoteAnswers: "nobody-signed-in",
    });

    expect(whileAway).toBeNull();
    expect(authority.engine.snapshot().effectiveHostId).toBeNull();
    expect(serving(authority)).toEqual({ kind: "pool" });
    clock.advance(RETURN_TO_TARGET_STABILITY_MS);
    expect(authority.engine.snapshot().effectiveHostId).toBe("L");
    expect(serving(authority)).toEqual(OWN);
    authority.dispose();
  });

  it("still waits out the return window behind a computer that serves", async () => {
    const { authority, clock, whileAway } = await restartLocalHostWithRemote({
      poolConfigured: false,
      remoteAnswers: "signed-in",
    });

    expect(whileAway).toBe("Q");
    expect(authority.engine.snapshot().effectiveHostId).toBe("Q");
    clock.advance(RETURN_TO_TARGET_STABILITY_MS);
    expect(authority.engine.snapshot().effectiveHostId).toBe("L");
    authority.dispose();
  });

  it("moves on from a computer nobody is signed in on to one that serves, and returns from it after the return window", async () => {
    const { authority, clock, window } = await ownComputerAuthority({
      poolConfigured: false,
      remotes: ["Q", "R"],
    });
    const { engine } = authority;
    establish(authority, window, "L", "l-1");
    engine.ingestEvidence("window", window, compatCompatible("Q", null));
    const stopLocalHost = () => {
      engine.ingestEvidence("window", window, {
        kind: "final-stop",
        hostId: "L",
        hostInstanceId: "l-1",
        at: clock.now(),
      });
      engine.ingestEvidence(
        "window",
        window,
        sessionEvidence("L", "l-1", "lost", clock.now()),
      );
    };
    stopLocalHost();
    expect(engine.snapshot().effectiveHostId).toBe("Q");

    engine.ingestEvidence("window", window, {
      kind: "nobody-signed-in",
      hostId: "Q",
      at: clock.now(),
    });
    expect(engine.snapshot().effectiveHostId).toBe("R");
    establish(authority, window, "R", "r-1");

    establish(authority, window, "L", "l-2");
    clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1);
    expect(engine.snapshot().effectiveHostId).toBe("R");
    clock.advance(1);
    expect(engine.snapshot().effectiveHostId).toBe("L");
    authority.dispose();
  });

  it("stops naming a computer as serving once nobody is signed in on it", async () => {
    const { authority, clock, window } = await ownComputerAuthority({
      poolConfigured: true,
      remotes: [],
    });
    const { engine } = authority;
    authority.fleet.publish(0, null, [
      fleetHost("P", "remote"),
      fleetHost("Q", "remote"),
    ]);
    poolOpen(authority, window);
    establish(authority, window, "P", "p-1");
    engine.ingestEvidence("window", window, compatCompatible("Q", null));
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(engine.snapshot().effectiveHostId).toBe("Q");
    expect(serving(authority)).toEqual({ kind: "computer", hostId: "P" });

    engine.ingestEvidence(
      "window",
      window,
      sessionEvidence("P", "p-1", "lost", clock.now()),
    );
    expect(serving(authority)).toEqual({ kind: "computer", hostId: "P" });
    engine.ingestEvidence("window", window, {
      kind: "nobody-signed-in",
      hostId: "P",
      at: clock.now(),
    });
    expect(serving(authority)).toEqual({ kind: "pool" });
    authority.dispose();
  });

  it("keeps a computer another window still has a session to, until that session is lost", async () => {
    const { authority, clock, window } = await ownComputerAuthority({
      poolConfigured: false,
      remotes: [],
    });
    const { engine } = authority;
    authority.fleet.publish(0, null, [
      fleetHost("P", "remote"),
      fleetHost("Q", "remote"),
    ]);
    const other = attachReporter(engine, "other");
    engine.ingestEvidence(
      "other",
      other,
      sessionEvidence("P", "p-1", "established", clock.now()),
    );
    expect(engine.snapshot().effectiveHostId).toBe("P");

    engine.ingestEvidence("window", window, {
      kind: "nobody-signed-in",
      hostId: "P",
      at: clock.now(),
    });
    expect(engine.snapshot().effectiveHostId).toBe("P");
    engine.ingestEvidence(
      "other",
      other,
      sessionEvidence("P", "p-1", "lost", clock.now()),
    );
    expect(engine.snapshot().effectiveHostId).toBe("Q");
    authority.dispose();
  });

  it("picks a computer again once somebody has signed in on it", async () => {
    const { authority, clock, window } = await restartLocalHostWithRemote({
      poolConfigured: false,
      remoteAnswers: "nobody-signed-in",
    });
    const { engine } = authority;
    // The session is gone again by the next stop: the answer has to be too.
    establish(authority, window, "Q", "q-1");
    engine.ingestEvidence(
      "window",
      window,
      sessionEvidence("Q", "q-1", "lost", clock.now()),
    );

    engine.ingestEvidence("window", window, {
      kind: "final-stop",
      hostId: "L",
      hostInstanceId: "l-2",
      at: clock.now(),
    });
    engine.ingestEvidence(
      "window",
      window,
      sessionEvidence("L", "l-2", "lost", clock.now()),
    );

    expect(engine.snapshot().effectiveHostId).toBe("Q");
    authority.dispose();
  });

  it.each([
    { route: "relay", picked: "Q" },
    { route: "relay-refused", picked: "P" },
  ] as const)(
    "without a computer of its own, leaves one nobody is signed in on for another that is $route: $picked",
    async ({ route, picked }) => {
      const { authority, window } = await ownComputerAuthority({
        poolConfigured: false,
        remotes: [],
      });
      const { engine } = authority;
      authority.fleet.publish(0, null, [
        routedHost("P", "relay"),
        routedHost("Q", route),
      ]);
      expect(engine.snapshot().effectiveHostId).toBe("P");
      engine.ingestEvidence("window", window, {
        kind: "nobody-signed-in",
        hostId: "P",
        at: 0,
      });

      expect(engine.snapshot().effectiveHostId).toBe(picked);
      authority.dispose();
    },
  );

  it("clears finalStop on a successful local ensure after >64 s away without looping, while keeping the stopped instance fenced", async () => {
    type EnsureOutcome =
      | { readonly ok: true }
      | {
          readonly ok: false;
          readonly reason: string;
          readonly deferred: boolean;
        };
    const clock = createFakeAuthorityClock(0);
    const outage = controllableOutage();
    const pendingEnsures: PromiseWithResolvers<EnsureOutcome>[] = [];
    let ensureCalls = 0;
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local")],
      },
      initialIdentityKey: "account",
      clock,
      localHostEnsure: {
        ensureReady: () => {
          ensureCalls += 1;
          const request = Promise.withResolvers<EnsureOutcome>();
          pendingEnsures.push(request);
          return request.promise;
        },
      },
      localHostOutage: outage.signal,
      poolConfigured: true,
    });
    const { engine } = authority;
    const window = attachReporter(engine, "window");

    async function settleNextEnsure(outcome: EnsureOutcome): Promise<void> {
      const request = pendingEnsures.shift();
      if (request === undefined) throw new Error("expected a pending ensure");
      outage.set(true);
      outage.set(false);
      request.resolve(outcome);
      await request.promise;
    }

    function localLeaseTransitions(from: number): string[] {
      const statuses: string[] = [];
      for (const event of authority.events.slice(from)) {
        if (event.kind !== "leases") continue;
        const status = findLease(event.leases, "L")?.status;
        if (status !== undefined && statuses[statuses.length - 1] !== status) {
          statuses.push(status);
        }
      }
      return statuses;
    }

    poolOpen(authority, window);
    const fromStart = authority.events.length;
    establish(authority, window, "L", "instance-1");
    await settleNextEnsure({ ok: true });
    expect(serving(authority)).toEqual(OWN);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("ready");

    // Graceful host shutdown: session closes and final-stop arrives for instance-1.
    clock.advance(1_000);
    engine.ingestEvidence(
      "window",
      window,
      sessionEvidence("L", "instance-1", "lost", clock.now()),
    );
    engine.ingestEvidence("window", window, {
      kind: "final-stop",
      hostId: "L",
      hostInstanceId: "instance-1",
      at: clock.now(),
    });
    expect(serving(authority)).toEqual({ kind: "pool" });
    expect(engine.snapshot().departedHostIds).toEqual(["L"]);

    // Host stays down for 69 s (> 64 s, so no lingering session survives).
    clock.advance(9_000);
    await settleNextEnsure({
      ok: false,
      reason: "not-service-run",
      deferred: true,
    });
    clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
    await settleNextEnsure({
      ok: false,
      reason: "not-service-run",
      deferred: true,
    });

    // At 69 s after final-stop the host is back when the retry hold expires.
    const ensuresBeforeReturn = ensureCalls;
    const eventsAtReturn = authority.events.length;
    clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS);

    let drained = 0;
    while (pendingEnsures.length > 0 && drained < 20) {
      drained += 1;
      await settleNextEnsure({ ok: true });
    }

    expect(ensureCalls - ensuresBeforeReturn).toBe(1);
    expect(pendingEnsures).toHaveLength(0);
    expect(localLeaseTransitions(eventsAtReturn)).toEqual([
      "restarting-expected",
      "dead",
      "connecting",
    ]);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("connecting");

    // Late frames from the stopped process remain fenced by stoppedHostInstanceIds.
    engine.ingestEvidence("window", window, {
      kind: "final-stop",
      hostId: "L",
      hostInstanceId: "instance-1",
      at: clock.now(),
    });
    engine.ingestEvidence("window", window, {
      kind: "dial",
      hostId: "L",
      attemptId: "late-old-dial",
      absentParkId: null,
      outcome: "success",
      transportKind: "local-ws",
      hostInstanceId: "instance-1",
      at: clock.now(),
    });
    establish(authority, window, "L", "instance-1");
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("connecting");
    expect(ensureCalls - ensuresBeforeReturn).toBe(1);

    // A session from the new host process restores readiness and returns servingPeer.
    establish(authority, window, "L", "instance-2");
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("ready");
    clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1);
    expect(serving(authority)).toEqual({ kind: "pool" });
    clock.advance(1);
    expect(serving(authority)).toEqual(OWN);
    expect(servingTrace(authority.events, fromStart)).toEqual([
      "L",
      "pool",
      "L",
    ]);
    expect(ensureCalls - ensuresBeforeReturn).toBe(1);

    authority.dispose();
  });

  it("paces local startup after final stop until an authenticated session replaces the draining sockets", async () => {
    const clock = createFakeAuthorityClock(0);
    const ensure = createDeferredEnsure();
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: "L",
        hosts: [fleetHost("L", "local")],
      },
      initialIdentityKey: "account",
      clock,
      localHostEnsure: ensure.port,
      poolConfigured: true,
    });
    const { engine } = authority;
    const window = attachReporter(engine, "window");

    poolOpen(authority, window);
    establish(authority, window, "L", "instance-1");
    // Unscoped raw unary /rpc socket (LocalHostLiveness, hostInstanceId === undefined).
    engine.ingestEvidence("window", window, {
      kind: "session",
      hostId: "L",
      sessionId: "local-ws:rpc-1",
      transition: "established",
      transportKind: "local-ws",
      at: clock.now(),
    });
    await ensure.resolve(true);
    expect(serving(authority)).toEqual(OWN);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("ready");

    // Stream tears down and announces final-stop, while /rpc (and pid.json) is still draining.
    clock.advance(1_000);
    engine.ingestEvidence(
      "window",
      window,
      sessionEvidence("L", "instance-1", "lost", clock.now()),
    );
    engine.ingestEvidence("window", window, {
      kind: "final-stop",
      hostId: "L",
      hostInstanceId: "instance-1",
      at: clock.now(),
    });
    expect(serving(authority)).toEqual({ kind: "pool" });
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("dead");
    expect(ensure.calls.count).toBe(2);

    // Shutdown-drain window (~400 ms): ensure probes the draining old host and returns ok.
    // It must NOT clear finalStop or stop retrying; it paces one recheck after the 30 s hold.
    clock.advance(400);
    await ensure.resolve(true);
    expect(ensure.calls.count).toBe(2);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("dead");
    expect(serving(authority)).toEqual({ kind: "pool" });

    // Old host finishes closing at +200 ms; across two 30 s holds while gone, exactly one ensure fires per hold.
    clock.advance(200);
    engine.ingestEvidence(
      "window",
      window,
      sessionEvidence("L", "local-ws:rpc-1", "lost", clock.now()),
    );
    clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS - 200);
    expect(ensure.calls.count).toBe(3);
    await ensure.resolveDeferred();
    expect(ensure.calls.count).toBe(3);

    clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
    expect(ensure.calls.count).toBe(4);
    await ensure.resolveDeferred();
    expect(ensure.calls.count).toBe(4);

    // After the deadline, neither a successful local launch nor a raw /rpc
    // socket can bring this lease back before OPEN_ACK.
    clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
    expect(ensure.calls.count).toBe(5);
    await ensure.resolve(true);
    engine.ingestEvidence("window", window, {
      kind: "session",
      hostId: "L",
      sessionId: "local-ws:rpc-2",
      transition: "established",
      transportKind: "local-ws",
      at: clock.now(),
    });
    expect(ensure.calls.count).toBe(5);
    expect(findLease(engine.snapshot().leases, "L")).toMatchObject({
      status: "dead",
      dead: { reason: "offline" },
    });
    expect(serving(authority)).toEqual({ kind: "pool" });

    // A launch without a session draws one more request after the hold.
    clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS - 1);
    expect(ensure.calls.count).toBe(5);
    clock.advance(1);
    expect(ensure.calls.count).toBe(6);
    await ensure.resolve(true);
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("dead");

    // Only an authenticated replacement OPEN_ACK lifts the fence and restores readiness.
    establish(authority, window, "L", "instance-2");
    expect(findLease(engine.snapshot().leases, "L")?.status).toBe("ready");
    clock.advance(RETURN_TO_TARGET_STABILITY_MS);
    expect(serving(authority)).toEqual(OWN);
    clock.advance(LOCAL_ENSURE_RETRY_COOLDOWN_MS);
    expect(ensure.calls.count).toBe(6);

    authority.dispose();
  });
});
describe("idle relay retirement", () => {
  it("only accepts an idle retirement on the loss of a relay session", () => {
    const report = {
      ...sessionEvidence("B", "reader", "lost", 1),
      idleRetirement: true,
    };
    expect(parseSelectionEvidenceReport(report)).toMatchObject({
      idleRetirement: true,
    });
    for (const other of [
      { transportKind: "local-ws" },
      { transition: "established" },
      { idleRetirement: "yes" },
    ]) {
      expect(
        parseSelectionEvidenceReport({ ...report, ...other }),
      ).not.toHaveProperty("idleRetirement");
    }
    const demand = { kind: "relay-demand", hostId: "B", at: 1 };
    expect(parseSelectionEvidenceReport(demand)).toEqual(demand);
    expect(parseSelectionEvidenceReport({ ...demand, at: null })).toBeNull();
  });

  const computers = [fleetHost("A", "remote"), fleetHost("B", "remote")];

  function setup() {
    return setupWithFleet(computers);
  }

  function setupWithFleet(hosts: readonly HostFleetEntry[]) {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: { identityGeneration: 0, localHostId: null, hosts },
      initialIdentityKey: "acct-1",
      clock,
    });
    const { engine } = authority;
    const first = attachReporter(engine, "main");
    const second = attachReporter(engine, "other");
    engine.ingestEvidence(
      "main",
      first,
      sessionEvidence("A", "primary", "established", 0),
    );
    const report = (
      id: string,
      action: "open" | "lost" | "idle" | "detach",
    ) => {
      const window = id === "sibling" ? "other" : "main";
      if (action === "detach") {
        engine.reporterDetached(window);
        return;
      }
      engine.ingestEvidence(window, window === "main" ? first : second, {
        ...sessionEvidence(
          "B",
          id,
          action === "open" ? "established" : "lost",
          clock.now(),
        ),
        ...(action === "idle" ? { idleRetirement: true as const } : {}),
      });
    };
    const demand = () =>
      engine.ingestEvidence("main", first, {
        kind: "relay-demand",
        hostId: "B",
        at: clock.now(),
      });
    const state = () => findLease(engine.snapshot().leases, "B")?.status;
    const cutoffs = () =>
      engine
        .snapshot()
        .editorRecoveries?.filter((row) => row.hostId === "B")
        .map((row) => row.deadline) ?? [];
    report("one", "open");
    return { authority, clock, report, demand, state, cutoffs };
  }

  it.each(["lost", "detach", "idle"] as const)(
    "handles a sibling session ending before the first fleet answer (%s) when the survivor idles",
    (action) => {
      const { authority, clock, report, state, cutoffs } = setupWithFleet([]);
      report("sibling", "open");
      report("sibling", action);
      clock.advance(10_000);
      authority.fleet.publish(0, null, computers);
      expect(authority.engine.snapshot().effectiveHostId).toBe("A");
      expect(state()).toBe("ready");
      clock.advance(50_000);
      report("one", "idle");
      expect(cutoffs()).toEqual(action === "idle" ? [] : [150_000]);
      clock.advance(89_999);
      expect(state()).toBe("connecting");
      clock.advance(1);
      expect(state()).toBe(action === "idle" ? "connecting" : "dead");
      authority.dispose();
    },
  );

  it.each(["lost", "detach", "idle"] as const)(
    "does not lose a sibling %s when another window idles last",
    (action) => {
      const { authority, clock, report, state } = setup();
      report("sibling", "open");
      report("sibling", action);
      clock.advance(20_000);
      expect(state()).toBe("ready");
      report("one", "idle");
      clock.advance(89_999);
      expect(state()).toBe("connecting");
      clock.advance(1);
      expect(state()).toBe(action === "idle" ? "connecting" : "dead");
      authority.dispose();
    },
  );

  it.each(["lost", "detach"] as const)(
    "bounds a sibling %s after an idle release",
    (action) => {
      const { authority, clock, report, state } = setup();
      report("sibling", "open");
      report("one", "idle");
      clock.advance(20_000);
      report("sibling", action);
      clock.advance(89_999);
      expect(state()).toBe("connecting");
      clock.advance(1);
      expect(state()).toBe("dead");
      report("back", "open");
      expect(state()).toBe("ready");
      authority.dispose();
    },
  );

  it.each(["lost", "idle"] as const)(
    "forgets the %s session history of a removed computer even if the ID returns",
    (outcome) => {
      const { authority, clock, report, demand, state } = setup();
      if (outcome === "lost") {
        report("sibling", "open");
        report("sibling", "lost");
      } else report("one", "idle");
      authority.fleet.publish(0, null, [fleetHost("A", "remote")]);
      expect(state()).toBeUndefined();
      authority.fleet.publish(0, null, computers);
      if (outcome === "lost") report("one", "idle");
      else demand();
      clock.advance(150_000);
      expect(state()).toBe("connecting");
      authority.dispose();
    },
  );

  it.each(["waiting", "sibling", "idle"] as const)(
    "preserves the %s relay bound across an inconclusive registry refresh",
    (mode) => {
      const { authority, clock, report, demand, state } = setup();
      if (mode === "sibling") {
        report("sibling", "open");
        report("sibling", "lost");
      } else report("one", "idle");
      if (mode === "waiting") demand();
      clock.advance(10_000);
      for (const route of ["relay-unconfirmed", "relay"] as const) {
        authority.fleet.publish(0, null, [
          fleetHost("A", "remote"),
          routedHost("B", route),
        ]);
      }
      if (mode === "sibling") report("one", "idle");
      if (mode === "idle") demand();
      clock.advance(mode === "waiting" ? 79_999 : 89_999);
      expect(state()).toBe("connecting");
      clock.advance(1);
      expect(state()).toBe("dead");
      authority.dispose();
    },
  );

  it.each([
    routedHost("B", "direct"),
    { ...fleetHost("B", "remote"), teamOwned: true },
  ])(
    "forgets a dormant relay after its route or owner changes (%o)",
    (other) => {
      const { authority, clock, report, demand, state } = setup();
      report("one", "idle");
      authority.fleet.publish(0, null, [fleetHost("A", "remote"), other]);
      demand();
      clock.advance(150_000);
      expect(state()).toBe("connecting");
      authority.dispose();
    },
  );

  it.each(["first", "last", "prior loss"] as const)(
    "preserves loss history when a sibling hands over its live session (%s)",
    (order) => {
      const { authority, clock, report, state, cutoffs } = setup();
      const { engine } = authority;
      report("sibling", "open");
      if (order === "prior loss") {
        report("another", "open");
        report("another", "lost");
      }
      const result = engine.attach(
        "other",
        attachRequest(engine.allocateAttachSeq("other"), [
          liveSession("B", "sibling"),
        ]),
      );
      if (!result.ok) throw new Error("Expected reattachment");
      if (order === "last") report("one", "idle");
      engine.ingestEvidence("other", result.incarnationId, {
        ...sessionEvidence("B", "sibling", "lost", clock.now()),
        idleRetirement: true,
      });
      if (order !== "last") report("one", "idle");
      expect(cutoffs()).toEqual(order === "prior loss" ? [90_000] : []);
      clock.advance(90_000);
      expect(state()).toBe(order === "prior loss" ? "dead" : "connecting");
      authority.dispose();
    },
  );

  it.each([
    "missing",
    "malformed",
    "different session",
    "different instance",
  ] as const)(
    "retains a loss when the handover does not restore a sibling (%s)",
    (mode) => {
      const { authority, clock, report, state, cutoffs } = setup();
      const { engine } = authority;
      report("sibling", "open");
      const seq = engine.allocateAttachSeq("other");
      if (mode === "malformed") {
        expect(engine.refuseMalformedAttach("other", seq)).toBe(true);
      } else {
        const sessions: LiveSessionAnnouncement[] = [];
        if (mode === "different session")
          sessions.push(liveSession("B", "new"));
        if (mode === "different instance")
          sessions.push({
            ...liveSession("B", "sibling"),
            hostInstanceId: "new",
          });
        const result = engine.attach("other", attachRequest(seq, sessions));
        if (!result.ok) throw new Error("Expected reattachment");
        for (const session of sessions) {
          engine.ingestEvidence("other", result.incarnationId, {
            ...sessionEvidence("B", session.sessionId, "lost", clock.now()),
            idleRetirement: true,
          });
        }
      }
      report("one", "idle");
      expect(cutoffs()).toEqual([90_000]);
      clock.advance(90_000);
      expect(state()).toBe("dead");
      authority.dispose();
    },
  );

  it.each([30_000, 91_000])(
    "keeps the original demand deadline when the route changes to direct at %i ms",
    (elapsed) => {
      const { authority, clock, report, demand, state, cutoffs } = setup();
      report("one", "idle");
      demand();
      clock.advance(elapsed);
      authority.fleet.publish(0, null, [
        fleetHost("A", "remote"),
        routedHost("B", "direct"),
      ]);
      expect(cutoffs()).toEqual([]);
      if (elapsed < 90_000) {
        clock.advance(89_999 - elapsed);
        expect(state()).toBe("connecting");
        clock.advance(1);
      }
      expect(state()).toBe("dead");
      report("back", "open");
      expect(state()).toBe("ready");
      authority.dispose();
    },
  );

  it("keeps a real sibling loss across a change to direct and back", () => {
    const { authority, clock, report, cutoffs, state } = setup();
    report("sibling", "open");
    report("sibling", "lost");
    authority.fleet.publish(0, null, [
      fleetHost("A", "remote"),
      routedHost("B", "direct"),
    ]);
    authority.fleet.publish(0, null, computers);
    report("one", "idle");
    expect(cutoffs()).toEqual([90_000]);
    clock.advance(90_000);
    expect(state()).toBe("dead");
    authority.dispose();
  });

  it("preserves a pinned editor cutoff across another window's brief return", () => {
    const { authority, clock, report, cutoffs, state } = setup();
    report("one", "lost");
    clock.advance(1_000);
    report("sibling", "open");
    clock.advance(60_000);
    report("sibling", "idle");
    expect(cutoffs()).toEqual([90_000]);
    clock.advance(29_000);
    expect(cutoffs()).toEqual([]);
    clock.advance(61_000);
    expect(state()).toBe("connecting");
    authority.dispose();
  });

  it.each([true, false])(
    "expires overlapping editor cutoffs independently of later reader demand (teamOwned=%s)",
    (teamOwned) => {
      const { authority, clock, report, demand, cutoffs, state } =
        setupWithFleet([
          fleetHost("A", "remote"),
          { ...fleetHost("B", "remote"), teamOwned },
        ]);
      report("one", "lost");
      clock.advance(20_000);
      report("two", "open");
      report("two", "lost");
      report("three", "open");
      clock.advance(60_000);
      report("three", "idle");
      clock.advance(5_000);
      demand();
      expect(cutoffs()).toEqual([90_000, 110_000]);
      clock.advance(5_000);
      expect(cutoffs()).toEqual([110_000]);
      clock.advance(20_000);
      expect(cutoffs()).toEqual([]);
      clock.advance(64_999);
      expect(state()).toBe("connecting");
      clock.advance(1);
      expect(state()).toBe("dead");
      authority.dispose();
    },
  );

  it.each(["removed", "sandbox", "account", "refused"] as const)(
    "clears a prior editor cutoff after idle retirement when %s",
    (event) => {
      const { authority, clock, report, cutoffs } = setup();
      report("one", "lost");
      report("sibling", "open");
      clock.advance(60_000);
      report("sibling", "idle");
      expect(cutoffs()).toContain(90_000);
      switch (event) {
        case "removed":
          authority.fleet.publish(0, null, [fleetHost("A", "remote")]);
          break;
        case "sandbox":
          authority.fleet.publish(0, null, [
            fleetHost("A", "remote"),
            { ...fleetHost("B", "remote"), kind: "sandbox" },
          ]);
          break;
        case "account":
          authority.identity.set("acct-2");
          break;
        case "refused": {
          const reporter = attachReporter(authority.engine, "refusals");
          killHostWithRefusals(authority.engine, "refusals", reporter, "B");
          break;
        }
      }
      expect(cutoffs()).toEqual([]);
      authority.dispose();
    },
  );

  it("bounds a silent reopen just once without making a new editor recovery on a short successful read", () => {
    const { authority, clock, report, demand, state, cutoffs } = setup();
    report("one", "idle");
    clock.advance(180_000);
    expect(state()).toBe("connecting");
    demand();
    expect(cutoffs()).toEqual([]);
    clock.advance(1_000);
    report("new", "open");
    clock.advance(60_000);
    report("new", "idle");
    clock.advance(180_000);
    expect(state()).toBe("connecting");
    demand();
    clock.advance(89_999);
    demand();
    expect(state()).toBe("connecting");
    clock.advance(1);
    expect(state()).toBe("dead");
    authority.dispose();
  });
});
