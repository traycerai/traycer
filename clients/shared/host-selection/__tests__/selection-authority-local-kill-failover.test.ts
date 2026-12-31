import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SELECTION_AUTHORITY_CONTRACT_VERSION,
  type HostFleetEntry,
  type LocalHostEnsurePort,
  type LocalHostOutageSignal,
} from "../selection-authority-contract";
import {
  CONFIRMED_DEATH_REFUSAL_STREAK,
  EFFECTIVE_HOST_POST_SESSION_CEILING_MS,
  LOCAL_ENSURE_IN_FLIGHT_CEILING_MS,
  RETURN_TO_TARGET_STABILITY_MS,
} from "../selection-authority-engine";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  findLease,
  fleetHost,
  type FakeAuthorityClock,
  type TestAuthority,
} from "./selection-authority-harness";

const LOCAL = "local-1";
const REMOTE = "remote-1";
const POOL = { kind: "pool" } as const;
const SERVED_BY_LOCAL = { kind: "computer", hostId: LOCAL } as const;
const SERVED_BY_REMOTE = { kind: "computer", hostId: REMOTE } as const;

type EnsureOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string; readonly deferred: boolean };

interface DeferredEnsure {
  readonly port: LocalHostEnsurePort;
  readonly calls: { count: number };
  resolve(ok: boolean): Promise<void>;
}

function createDeferredEnsure(): DeferredEnsure {
  const calls = { count: 0 };
  const pending: PromiseWithResolvers<EnsureOutcome>[] = [];
  return {
    port: {
      ensureReady: () => {
        calls.count += 1;
        const p = Promise.withResolvers<EnsureOutcome>();
        pending.push(p);
        return p.promise;
      },
    },
    calls,
    resolve: async (ok: boolean) => {
      const next = pending.shift();
      if (next === undefined) throw new Error("no pending ensure");
      next.resolve(
        ok
          ? { ok: true }
          : { ok: false, reason: "converge-failed", deferred: false },
      );
      await next.promise;
    },
  };
}

interface ControlledOutageSignal {
  readonly signal: LocalHostOutageSignal;
  set(active: boolean): void;
}

function createControlledOutageSignal(): ControlledOutageSignal {
  let active = false;
  const listeners = new Set<(inExpectedOutage: boolean) => void>();
  return {
    signal: {
      inExpectedOutage: () => active,
      onChanged: (listener) => {
        listeners.add(listener);
        return {
          dispose: () => {
            listeners.delete(listener);
          },
        };
      },
    },
    set(next: boolean) {
      if (active === next) return;
      active = next;
      for (const listener of listeners) listener(next);
    },
  };
}

function attachWindow(authority: TestAuthority): string {
  const attached = authority.engine.attach("window", {
    attachSeq: authority.engine.allocateAttachSeq("window"),
    callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
    liveSessions: [],
  });
  if (!attached.ok) throw new Error("expected attach to succeed");
  return attached.incarnationId;
}

function reportSession(
  authority: TestAuthority,
  incarnation: string,
  hostId: string,
  transition: "established" | "lost",
  sessionId: string | null,
): void {
  const resolvedSessionId = sessionId ?? `${hostId}-s1`;
  authority.engine.ingestEvidence("window", incarnation, {
    kind: "session",
    hostId,
    sessionId: resolvedSessionId,
    transition,
    transportKind:
      hostId === "pool"
        ? "pool-direct"
        : hostId === LOCAL
          ? "local-ws"
          : "remote-relay",
    at: authority.clock.now(),
  });
}

function reportRefusals(
  authority: TestAuthority,
  incarnation: string,
  hostId: string,
  count: number,
  prefix: string | null,
): void {
  const resolvedPrefix = prefix ?? "kill";
  for (let i = 1; i <= count; i++) {
    authority.engine.ingestEvidence("window", incarnation, {
      kind: "dial",
      hostId,
      attemptId: `${resolvedPrefix}-${i}`,
      outcome: "confirmed-refusal",
      absentParkId: null,
      transportKind: hostId === LOCAL ? "local-ws" : "remote-relay",
      at: authority.clock.now(),
    });
  }
}

describe("local SIGKILL failover with convergeReady in flight", () => {
  let clock: FakeAuthorityClock;
  let authorities: TestAuthority[];

  beforeEach(() => {
    clock = createFakeAuthorityClock(0);
    authorities = [];
  });

  afterEach(() => {
    for (const a of authorities) a.dispose();
  });

  function makeAuthority(input: {
    readonly hosts: readonly HostFleetEntry[];
    readonly ensure?: LocalHostEnsurePort;
    readonly outage?: LocalHostOutageSignal;
    readonly poolConfigured: boolean;
  }): TestAuthority {
    const a = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: LOCAL,
        hosts: input.hosts,
      },
      initialIdentityKey: "acct-kill",
      clock,
      localHostEnsure: input.ensure,
      localHostOutage: input.outage,
      poolConfigured: input.poolConfigured,
    });
    authorities.push(a);
    return a;
  }

  it("caps a local SIGKILL with convergeReady in flight at the 90 s silence ceiling instead of pinning connecting for 15 min", async () => {
    const ensure = createDeferredEnsure();
    const authority = makeAuthority({
      hosts: [fleetHost(LOCAL, "local")],
      ensure: ensure.port,
      poolConfigured: true,
    });
    const inc = attachWindow(authority);
    reportSession(authority, inc, LOCAL, "established", null);
    await ensure.resolve(true);
    expect(authority.engine.snapshot().servingPeer).toEqual(SERVED_BY_LOCAL);

    // Local host is SIGKILLed; pool is NOT open and no remote exists.
    reportSession(authority, inc, LOCAL, "lost", null);
    reportRefusals(authority, inc, LOCAL, CONFIRMED_DEATH_REFUSAL_STREAK, null);
    expect(ensure.calls.count).toBe(2);
    expect(findLease(authority.engine.snapshot().leases, LOCAL)?.status).toBe(
      "connecting",
    );
    // With no fallback ready, keep holding local until the 90 s silence ceiling.
    expect(authority.engine.snapshot().servingPeer).toEqual(SERVED_BY_LOCAL);

    clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS - 1);
    expect(findLease(authority.engine.snapshot().leases, LOCAL)?.status).toBe(
      "connecting",
    );

    clock.advance(1);
    expect(findLease(authority.engine.snapshot().leases, LOCAL)?.status).toBe(
      "dead",
    );
    // Well before the 15 min ensure ceiling.
    expect(clock.now()).toBeLessThan(LOCAL_ENSURE_IN_FLIGHT_CEILING_MS);
  });

  it("lets the open pool serve immediately while convergeReady runs after local SIGKILL, returning only after the stability window", async () => {
    const ensure = createDeferredEnsure();
    const authority = makeAuthority({
      hosts: [fleetHost(LOCAL, "local")],
      ensure: ensure.port,
      poolConfigured: true,
    });
    const inc = attachWindow(authority);
    reportSession(authority, inc, "pool", "established", null);
    reportSession(authority, inc, LOCAL, "established", null);
    await ensure.resolve(true);
    expect(authority.engine.snapshot().servingPeer).toEqual(SERVED_BY_LOCAL);

    // Local SIGKILL -> confirmed refusal streak -> convergeReady runs in background.
    reportSession(authority, inc, LOCAL, "lost", null);
    reportRefusals(authority, inc, LOCAL, CONFIRMED_DEATH_REFUSAL_STREAK, null);
    expect(ensure.calls.count).toBe(2);
    expect(findLease(authority.engine.snapshot().leases, LOCAL)?.status).toBe(
      "connecting",
    );
    expect(authority.engine.snapshot().servingPeer).toEqual(POOL);

    // Local comes back while pool serves: must satisfy the full 20 s return window before taking over.
    reportSession(authority, inc, LOCAL, "established", "local-s2");
    await ensure.resolve(true);
    clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1);
    expect(authority.engine.snapshot().servingPeer).toEqual(POOL);
    clock.advance(1);
    expect(authority.engine.snapshot().servingPeer).toEqual(SERVED_BY_LOCAL);
  });

  it("lets another ready computer serve while convergeReady runs after local SIGKILL, and preserves the 20 s return window after departure", async () => {
    const ensure = createDeferredEnsure();
    const authority = makeAuthority({
      hosts: [fleetHost(LOCAL, "local"), fleetHost(REMOTE, "remote")],
      ensure: ensure.port,
      poolConfigured: true,
    });
    const inc = attachWindow(authority);
    reportSession(authority, inc, REMOTE, "established", null);
    reportSession(authority, inc, LOCAL, "established", null);
    await ensure.resolve(true);
    expect(authority.engine.snapshot().servingPeer).toEqual(SERVED_BY_LOCAL);

    // Local SIGKILL -> convergeReady runs -> ready remote takes over immediately.
    reportSession(authority, inc, LOCAL, "lost", null);
    reportRefusals(authority, inc, LOCAL, CONFIRMED_DEATH_REFUSAL_STREAK, null);
    expect(ensure.calls.count).toBe(2);
    expect(authority.engine.snapshot().servingPeer).toEqual(SERVED_BY_REMOTE);

    // Past the 90 s silence ceiling, effectiveHostId also departs to remote.
    clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    expect(authority.engine.snapshot().effectiveHostId).toBe(REMOTE);
    expect(authority.engine.snapshot().servingPeer).toEqual(SERVED_BY_REMOTE);

    // Local comes back ready: must hold the full 20 s return-to-target window.
    reportSession(authority, inc, LOCAL, "established", "local-s2");
    await ensure.resolve(true);
    clock.advance(RETURN_TO_TARGET_STABILITY_MS - 1);
    expect(authority.engine.snapshot().effectiveHostId).toBe(REMOTE);
    clock.advance(1);
    expect(authority.engine.snapshot().effectiveHostId).toBe(LOCAL);
    expect(authority.engine.snapshot().servingPeer).toEqual(SERVED_BY_LOCAL);
  });

  it("does not jump to and fro on a normal brief local restart or update", async () => {
    const ensure = createDeferredEnsure();
    const outage = createControlledOutageSignal();
    const authority = makeAuthority({
      hosts: [fleetHost(LOCAL, "local"), fleetHost(REMOTE, "remote")],
      ensure: ensure.port,
      outage: outage.signal,
      poolConfigured: true,
    });
    const inc = attachWindow(authority);
    reportSession(authority, inc, "pool", "established", null);
    reportSession(authority, inc, LOCAL, "established", null);
    await ensure.resolve(true);
    reportSession(authority, inc, REMOTE, "established", null);
    expect(authority.engine.snapshot().servingPeer).toEqual(SERVED_BY_LOCAL);

    // Brief 4 s socket drop / restart (no confirmed-death streak, no convergeReady).
    reportSession(authority, inc, LOCAL, "lost", null);
    clock.advance(4_000);
    expect(ensure.calls.count).toBe(1);
    expect(authority.engine.snapshot().servingPeer).toEqual(SERVED_BY_LOCAL);
    reportSession(authority, inc, LOCAL, "established", "local-s2");
    expect(authority.engine.snapshot().servingPeer).toEqual(SERVED_BY_LOCAL);

    // Deliberate update/restart while pool is absent: holds local, does not bounce to remote.
    reportSession(authority, inc, "pool", "lost", null);
    outage.set(true);
    reportSession(authority, inc, LOCAL, "lost", "local-s2");
    clock.advance(5_000);
    expect(authority.engine.snapshot().servingPeer).toEqual(SERVED_BY_LOCAL);
    reportSession(authority, inc, LOCAL, "established", "local-s3");
    outage.set(false);
    expect(authority.engine.snapshot().servingPeer).toEqual(SERVED_BY_LOCAL);
  });

  it("preserves #7529: never fails over to a remote that reported nobody signed in when local SIGKILLs (during convergeReady or at the 90 s ceiling)", async () => {
    const ensure = createDeferredEnsure();
    const authority = makeAuthority({
      hosts: [fleetHost(LOCAL, "local"), fleetHost(REMOTE, "remote")],
      ensure: ensure.port,
      poolConfigured: true,
    });
    const inc = attachWindow(authority);
    reportSession(authority, inc, LOCAL, "established", null);
    await ensure.resolve(true);
    // Remote answered nobody signed in (no live session on remote, lease stays connecting).
    authority.engine.ingestEvidence("window", inc, {
      kind: "nobody-signed-in",
      hostId: REMOTE,
      at: clock.now(),
    });

    // Local SIGKILL -> convergeReady runs -> keeps holding local, never picks nobody-signed-in remote.
    reportSession(authority, inc, LOCAL, "lost", null);
    reportRefusals(authority, inc, LOCAL, CONFIRMED_DEATH_REFUSAL_STREAK, null);
    expect(ensure.calls.count).toBe(2);
    expect(authority.engine.snapshot().servingPeer).toEqual(SERVED_BY_LOCAL);
    expect(authority.engine.snapshot().effectiveHostId).toBe(LOCAL);

    // Past the 90 s silence ceiling: local turns dead, and desktop still refuses to pick the nobody-signed-in remote.
    clock.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    expect(findLease(authority.engine.snapshot().leases, LOCAL)?.status).toBe(
      "dead",
    );
    expect(authority.engine.snapshot().effectiveHostId).toBeNull();
    expect(authority.engine.snapshot().servingPeer).toBeNull();
  });
});
