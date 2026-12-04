import { describe, expect, it } from "vitest";
import {
  SELECTION_AUTHORITY_CONTRACT_VERSION,
  type SelectionChange,
  type SelectionEvidenceReport,
} from "../selection-authority-contract";
import {
  CONFIRMED_DEATH_REFUSAL_STREAK,
  EFFECTIVE_HOST_POST_SESSION_CEILING_MS,
  FAILOVER_CANDIDATE_STABILITY_MS,
  RETURN_TO_TARGET_STABILITY_MS,
  type SelectionAuthorityEngineImpl,
} from "../selection-authority-engine";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  fleetHost,
  type FakeAuthorityClock,
  type TestAuthority,
} from "./selection-authority-harness";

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
}): Scene {
  const clock = createFakeAuthorityClock(0);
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

  it("publishes a change that only adds an awaited computer without moving the app or the serving peer", () => {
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
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      effectiveHostId: "b",
      previousEffectiveHostId: "b",
      servingPeer: computer("b"),
      awaitedHostIds: ["c"],
    });
    expect(s.effective()).toBe("b");
    expect(s.servingPeer()).toEqual(computer("b"));
    s.authority.dispose();
  });
});
