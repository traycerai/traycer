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
    signedIn,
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
    session(COMPUTER, "established");
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS * 10);
    expect(servingPeer()).toEqual(POOL);

    computerIsSignedIn(true);
    clock.advance(FAILOVER_CANDIDATE_STABILITY_MS);
    expect(servingPeer()).toEqual(SERVED_BY_COMPUTER);
  });

  it("takes the task only after the wait when the window opened without its sign-in", () => {
    session("pool", "established");
    computerIsSignedIn(false);
    session(COMPUTER, "established");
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
    signedIn: false,
    at: 1,
  };
  expect(parseSelectionEvidenceReport(report)).toEqual(report);
  expect(
    parseSelectionEvidenceReport({ ...report, signedIn: "no" }),
  ).toBeNull();
});
