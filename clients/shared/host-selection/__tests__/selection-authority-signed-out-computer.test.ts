import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SELECTION_AUTHORITY_CONTRACT_VERSION,
  parseSelectionEvidenceReport,
} from "../selection-authority-contract";
import { FAILOVER_CANDIDATE_STABILITY_MS } from "../selection-authority-engine";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  findLease,
  fleetHost,
  type FakeAuthorityClock,
  type TestAuthority,
} from "./selection-authority-harness";

const COMPUTER = "computer";
const POOL = { kind: "pool" };
const SERVED_BY_COMPUTER = { kind: "computer", hostId: COMPUTER };

let clock: FakeAuthorityClock;
let authority: TestAuthority;
let incarnationId = "";

beforeEach(() => {
  clock = createFakeAuthorityClock(0);
  authority = createTestAuthority({
    initialFleet: {
      identityGeneration: 0,
      localHostId: COMPUTER,
      hosts: [fleetHost(COMPUTER, "local")],
    },
    initialIdentityKey: "account",
    clock,
    poolConfigured: true,
  });
  attachWindow();
});

afterEach(() => {
  authority.dispose();
});

function attachWindow(): void {
  const attached = authority.engine.attach("window", {
    attachSeq: authority.engine.allocateAttachSeq("window"),
    callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
    liveSessions: [],
  });
  if (!attached.ok) throw new Error("expected the window to attach");
  ({ incarnationId } = attached);
}

function session(hostId: string, transition: "established" | "lost"): void {
  authority.engine.ingestEvidence("window", incarnationId, {
    kind: "session",
    hostId,
    sessionId: `${hostId}-session`,
    transition,
    transportKind: hostId === COMPUTER ? "local-ws" : "pool-direct",
    at: clock.now(),
  });
}

function computerIsSignedIn(signedIn: boolean): void {
  authority.engine.ingestEvidence("window", incarnationId, {
    kind: "host-sign-in",
    hostId: COMPUTER,
    sessionId: `${COMPUTER}-session`,
    hostSignIn: { userId: "account", signedIn },
    at: clock.now(),
  });
}

const servingPeer = () => authority.engine.snapshot().servingPeer;
const computerLease = () =>
  findLease(authority.engine.snapshot().leases, COMPUTER)?.status;

describe("a computer that lost its sign-in and keeps running", () => {
  it("hands over to the pool and still answers, until it is signed in again", () => {
    session("pool", "established");
    session(COMPUTER, "established");
    expect(servingPeer()).toEqual(SERVED_BY_COMPUTER);

    computerIsSignedIn(false);
    expect(servingPeer()).toEqual(POOL);
    // Chats and terminals go by the lease, which stays what it was.
    expect(computerLease()).toBe("ready");
    expect(authority.engine.snapshot().effectiveHostId).toBe(COMPUTER);
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS * 10);
    expect(servingPeer()).toEqual(POOL);

    computerIsSignedIn(true);
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
    expect(servingPeer()).toEqual(POOL);
    clock.advance(1);
    expect(servingPeer()).toEqual(SERVED_BY_COMPUTER);
  });

  it("counts from the last sign-in when it loses it again meanwhile", () => {
    session("pool", "established");
    session(COMPUTER, "established");
    computerIsSignedIn(false);
    computerIsSignedIn(true);
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
    computerIsSignedIn(false);
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(servingPeer()).toEqual(POOL);
    computerIsSignedIn(true);
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
    expect(servingPeer()).toEqual(POOL);
    clock.advance(1);
    expect(servingPeer()).toEqual(SERVED_BY_COMPUTER);
  });

  it("goes on serving while the pool cannot be reached", () => {
    session(COMPUTER, "established");
    computerIsSignedIn(false);
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS * 10);
    expect(servingPeer()).toEqual(SERVED_BY_COMPUTER);

    session("pool", "established");
    expect(servingPeer()).toEqual(POOL);
  });

  it("does not take over again when the pool drops for a moment", () => {
    session("pool", "established");
    session(COMPUTER, "established");
    computerIsSignedIn(false);
    session("pool", "lost");
    expect(servingPeer()).toBeNull();
    session("pool", "established");
    expect(servingPeer()).toEqual(POOL);
  });

  it("is not returned to after a restart without a sign-in", () => {
    session("pool", "established");
    session(COMPUTER, "established");
    computerIsSignedIn(false);
    session(COMPUTER, "lost");
    session(COMPUTER, "established");
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS * 10);
    expect(servingPeer()).toEqual(POOL);
  });

  it("is not returned to when another account signed in and it lets this one in no more", () => {
    session("pool", "established");
    session(COMPUTER, "established");
    computerIsSignedIn(false);
    session(COMPUTER, "lost");
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS * 100);
    expect(servingPeer()).toEqual(POOL);
  });

  it("stays left out when the person signs out of the app and in again", () => {
    session("pool", "established");
    session(COMPUTER, "established");
    computerIsSignedIn(false);
    authority.identity.set(null);
    authority.identity.set("account");
    authority.fleet.publish(2, COMPUTER, [fleetHost(COMPUTER, "local")]);
    attachWindow();
    session("pool", "established");
    authority.engine.ingestEvidence("window", incarnationId, {
      kind: "session",
      hostId: COMPUTER,
      sessionId: `${COMPUTER}-session`,
      transportKind: "local-ws",
      transition: "established",
      at: clock.now(),
      hostSignIn: { userId: "account", signedIn: false },
    });
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS * 10);
    expect(servingPeer()).toEqual(POOL);

    computerIsSignedIn(true);
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(servingPeer()).toEqual(SERVED_BY_COMPUTER);
  });

  it("waits for a full ready window even when the pool drops on the way back", () => {
    session("pool", "established");
    session(COMPUTER, "established");
    computerIsSignedIn(false);
    computerIsSignedIn(true);
    clock.advance(1_000);
    session("pool", "lost");
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1_001);
    expect(servingPeer()).toBeNull();
    clock.advance(1);
    expect(servingPeer()).toEqual(SERVED_BY_COMPUTER);
  });

  it("keeps the local computer out when the remote fallback and the pool both go", () => {
    authority.fleet.publish(0, COMPUTER, [
      fleetHost(COMPUTER, "local"),
      fleetHost("remote", "remote"),
    ]);
    session("pool", "established");
    session(COMPUTER, "established");
    authority.engine.ingestEvidence("window", incarnationId, {
      kind: "session",
      hostId: "remote",
      sessionId: "r",
      transition: "established",
      transportKind: "remote-relay",
      at: clock.now(),
    });
    computerIsSignedIn(false);
    expect(servingPeer()).toEqual({ kind: "computer", hostId: "remote" });
    session("pool", "lost");
    authority.fleet.publish(0, COMPUTER, [fleetHost(COMPUTER, "local")]);
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS * 10);
    expect(servingPeer()).toBeNull();
  });

  it.each([true, false])(
    "keeps a confirmed sign-in when the last window to hear it closes (first window remains: %s)",
    (firstRemains) => {
      session("pool", "established");
      const windows = ["A", "B"].map((id) => {
        const result = authority.engine.attach(id, {
          attachSeq: authority.engine.allocateAttachSeq(id),
          callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
          liveSessions: [
            {
              hostId: COMPUTER,
              sessionId: id,
              transportKind: "local-ws",
              hostInstanceId: "run",
              hostSignIn: { userId: "account", signedIn: false },
            },
          ],
        });
        if (!result.ok) throw new Error("window did not attach");
        const connection = { hostId: COMPUTER, sessionId: id };
        return {
          signIn: (signedIn: boolean) =>
            authority.engine.ingestEvidence(id, result.incarnationId, {
              kind: "host-sign-in",
              ...connection,
              hostSignIn: { userId: "account", signedIn },
              at: clock.now(),
            }),
          close: () =>
            authority.engine.ingestEvidence(id, result.incarnationId, {
              kind: "session",
              ...connection,
              transportKind: "local-ws",
              transition: "lost",
              at: clock.now(),
            }),
        };
      });
      const [stays, closes] = firstRemains ? windows : windows.reverse();
      stays.signIn(true);
      clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      expect(servingPeer()).toEqual(POOL);
      closes.signIn(true);
      clock.advance(1000);
      closes.close();
      session("pool", "lost");
      clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1001);
      expect(servingPeer()).toBeNull();
      clock.advance(1);
      expect(servingPeer()).toEqual(SERVED_BY_COMPUTER);
      session("pool", "established");
      stays.signIn(false);
      clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      expect(servingPeer()).toEqual(POOL);
    },
  );

  it("requires fresh confirmation after another live window disagrees", () => {
    session("pool", "established");
    session(COMPUTER, "established");
    const second = authority.engine.attach("second", {
      attachSeq: authority.engine.allocateAttachSeq("second"),
      callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      liveSessions: [
        { hostId: COMPUTER, sessionId: "other", transportKind: "local-ws" },
      ],
    });
    if (!second.ok) throw new Error("second window did not attach");
    computerIsSignedIn(false);
    const active = {
      kind: "host-sign-in",
      hostId: COMPUTER,
      sessionId: "other",
      hostSignIn: { userId: "account", signedIn: true },
      at: clock.now(),
    } as const;
    authority.engine.ingestEvidence("second", second.incarnationId, active);
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(servingPeer()).toEqual(POOL);
    session(COMPUTER, "lost");
    computerIsSignedIn(true);
    authority.engine.ingestEvidence("second", second.incarnationId, {
      ...active,
      hostSignIn: { userId: "different", signedIn: true },
    });
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(servingPeer()).toEqual(POOL);
    authority.engine.ingestEvidence("second", second.incarnationId, active);
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(servingPeer()).toEqual(SERVED_BY_COMPUTER);
  });

  it("takes the task only after the wait when the window opened without its sign-in", () => {
    session("pool", "established");
    authority.engine.ingestEvidence("window", incarnationId, {
      kind: "session",
      hostId: COMPUTER,
      sessionId: `${COMPUTER}-session`,
      transportKind: "local-ws",
      transition: "established",
      at: clock.now(),
      hostSignIn: { userId: "account", signedIn: false },
    });
    expect(servingPeer()).toEqual(POOL);
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS * 10);

    computerIsSignedIn(true);
    expect(servingPeer()).toEqual(POOL);
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(servingPeer()).toEqual(SERVED_BY_COMPUTER);
  });
});

it("reads the report from a window only when it is whole", () => {
  const report = {
    kind: "host-sign-in",
    hostId: COMPUTER,
    sessionId: "session",
    hostSignIn: { userId: "account", signedIn: false },
    at: 1,
  };
  expect(parseSelectionEvidenceReport(report)).toEqual(report);
  expect(
    parseSelectionEvidenceReport({
      ...report,
      hostSignIn: { userId: "account", signedIn: "no" },
    }),
  ).toBeNull();
});
