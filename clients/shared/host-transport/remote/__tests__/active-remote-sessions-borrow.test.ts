import {
  NOISE_SUITE_V1,
  NOISE_SUITE_V2,
  type NoiseSuite,
} from "@traycer/protocol/crypto/noise";
import { pqKeyWire, staticKeyHex } from "../../../test-fixtures/pq-public-keys";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import { REMOTE_SESSION_LINGER_MS } from "../config";
import type { IRemoteSession } from "../remote-session";
import {
  acquireRemoteSession,
  captureReadyRemoteSession,
  hasBorrowableRemoteSession,
  remoteSessionBorrowCountForTest,
  retireAllRemoteSessions,
  tryAcquireReadyRemoteSession,
  type RemoteSessionAcquirePolicy,
  type RemoteSessionIdentity,
} from "../active-remote-sessions";

// Borrow semantics are policy-independent (the borrow surface never consults
// sweep eligibility), so one sweep-eligible policy serves every case here.
const BORROW_TEST_POLICY: RemoteSessionAcquirePolicy = {
  proactiveWakeEligible: true,
};

// Fleet status cannot create sessions through the borrow API. A borrow must
// neither prolong a session nor extend its owner's linger window.
// Fake timers fit this cache logic because the session double performs no I/O.

interface FakeSession extends IRemoteSession<
  VersionedRpcRegistry,
  VersionedStreamRpcRegistry
> {
  readonly closeCalls: number;
  ready: boolean;
  /** The suite the channel negotiated; V1 matches the keyless identities these tests use. */
  suite: NoiseSuite | null;
  closedUnderneath: boolean;
}

function fakeSession(): FakeSession {
  let closeCalls = 0;
  const session: FakeSession = {
    get closeCalls() {
      return closeCalls;
    },
    ready: false,
    suite: NOISE_SUITE_V1,
    closedUnderneath: false,
    start: vi.fn(),
    isClosed: () => closeCalls > 0 || session.closedUnderneath,
    isReady: () => session.ready,
    // Structural member: this fake models readiness, never silence.
    isSilentFor: () => false,
    sendUnary: vi.fn(async () => ({}) as never),
    forceReconnect: vi.fn(),
    redialIfWaiting: vi.fn(),
    subscribe: vi.fn(() => {
      throw new Error("not exercised by these tests");
    }),
    subscribeAtVersion: vi.fn(() => {
      throw new Error("not exercised by these tests");
    }),
    subscribeWithParamsProvider: vi.fn(() => {
      throw new Error("not exercised by these tests");
    }),
    subscribeWithParamsProviderAtVersion: vi.fn(() => {
      throw new Error("not exercised by these tests");
    }),
    notifyBearerRotated: vi.fn(),
    notifyCloudVerdictChanged: vi.fn(),
    wake: vi.fn(),
    onClosed: () => () => undefined,
    subscribeAvailabilityRecovered: () => () => undefined,
    subscribeReadinessLost: () => () => undefined,
    isHostAttached: () => session.ready,
    subscribeHostAttached: () => () => undefined,
    // Borrow/linger is pure timer-and-map logic; it never negotiates a method,
    // so these answer the inert defaults rather than modelling support changes
    // (`active-remote-sessions.test.ts` is where that behaviour is pinned).
    getMethodSupport: () => "supported",
    getMethodSchemaVersion: () => ({ major: 1, minor: 0 }),
    subscribeMethodSupport: () => () => undefined,
    noiseSuite: () => session.suite,
    terminalFatal: () => null,
    close: () => {
      closeCalls += 1;
    },
  };
  return session;
}

let nextHostId = 0;
function freshIdentity(): RemoteSessionIdentity {
  nextHostId += 1;
  return {
    context: null,
    hostId: `host-${nextHostId}`,
    userId: `user-${nextHostId}`,
    hostPublicKey: staticKeyHex(`host-${nextHostId}`),
    hostPqPublicKey: null,
    relayAttachUrl: `wss://relay.test/attach-${nextHostId}`,
    authRecovery: "revalidate",
    authEpoch: "lease-1",
    openAuth: "session-grant-or-sign-in",
    localGeneration: "",
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  // Retire entries in the shared map before restoring real timers.
  retireAllRemoteSessions();
  vi.useRealTimers();
});

describe("tryAcquireReadyRemoteSession", () => {
  it("(1) refuses a lingering (refCount 0) entry, and the session's close() still fires at EXACTLY the linger window from the release that armed it", () => {
    const identity = freshIdentity();
    const session = fakeSession();
    session.ready = true;
    const owner = acquireRemoteSession(
      identity,
      BORROW_TEST_POLICY,
      () => session,
    );

    owner.close(); // last consumer gone: entry now lingers at refCount 0
    expect(tryAcquireReadyRemoteSession(identity.hostId)).toBeNull();
    expect(hasBorrowableRemoteSession(identity.hostId)).toBe(false);

    // The bite: a borrow that reset the timer would still pass a bare
    // "close was eventually called" assertion. Pinning the EXACT instant is
    // what would catch that regression.
    vi.advanceTimersByTime(REMOTE_SESSION_LINGER_MS - 1);
    expect(session.closeCalls).toBe(0);
    vi.advanceTimersByTime(1);
    expect(session.closeCalls).toBe(1);
  });

  it("(2, load-bearing) a status-poll borrow does not defer teardown - close() fires at OWNER-release + linger, never at borrow-release + linger", () => {
    const identity = freshIdentity();
    const session = fakeSession();
    session.ready = true;
    const owner = acquireRemoteSession(
      identity,
      BORROW_TEST_POLICY,
      () => session,
    );

    const borrow = tryAcquireReadyRemoteSession(identity.hostId);
    expect(borrow).not.toBeNull();
    if (borrow === null) throw new Error("expected a borrow");

    // T: the owner releases - this is the instant that must arm the linger.
    owner.close();
    const DELTA_WELL_UNDER_THE_WINDOW = 10_000;
    vi.advanceTimersByTime(DELTA_WELL_UNDER_THE_WINDOW);
    // T + Δ: the poller gives its borrow back, long after the owner released.
    borrow.release();

    // Counting borrows as owners would restart linger here and keep the
    // session open past the original deadline.
    vi.advanceTimersByTime(
      REMOTE_SESSION_LINGER_MS - DELTA_WELL_UNDER_THE_WINDOW - 1,
    );
    expect(session.closeCalls).toBe(0);
    vi.advanceTimersByTime(1);
    expect(session.closeCalls).toBe(1);
  });

  it("(3) observing several hosts with no cached session creates ZERO sessions - witnessed against a positive control that DOES construct one", () => {
    const hostWithNoSession1 = freshIdentity().hostId;
    const hostWithNoSession2 = freshIdentity().hostId;
    const hostWithNoSession3 = freshIdentity().hostId;
    const factory = vi.fn(() => fakeSession());

    expect(tryAcquireReadyRemoteSession(hostWithNoSession1)).toBeNull();
    expect(tryAcquireReadyRemoteSession(hostWithNoSession2)).toBeNull();
    expect(tryAcquireReadyRemoteSession(hostWithNoSession3)).toBeNull();
    expect(factory).not.toHaveBeenCalled();

    // Positive control: the identical spy DOES fire for a genuine acquire, so
    // the absence above is a witnessed absence rather than a factory that was
    // never wired to fire at all (this repo has been bitten by that shape of
    // vacuous assertion four times).
    const identity = freshIdentity();
    const view = acquireRemoteSession(identity, BORROW_TEST_POLICY, factory);
    expect(factory).toHaveBeenCalledTimes(1);
    view.close();
  });

  it("(4) balances under concurrent retirement: release() after retireAllRemoteSessions() does not throw, is idempotent, and leaves the borrow count at zero with no underflow onto a successor entry", async () => {
    const identity = freshIdentity();
    const session = fakeSession();
    session.ready = true;
    const owner = acquireRemoteSession(
      identity,
      BORROW_TEST_POLICY,
      () => session,
    );

    const borrow = tryAcquireReadyRemoteSession(identity.hostId);
    expect(borrow).not.toBeNull();
    if (borrow === null) throw new Error("expected a borrow");
    expect(remoteSessionBorrowCountForTest(identity)).toBe(1);

    // The sign-out path, firing while the borrow is still outstanding.
    retireAllRemoteSessions();
    // Sign-out must close even held sockets immediately. Unlike ordinary
    // supersession, waiting for an open tab could allow unauthorized sends.
    expect(session.closeCalls).toBe(1);
    expect(session.isClosed()).toBe(true);
    // Dropped from the map entirely - so this 0 is a cache MISS, not a reading
    // of the retired entry. `remoteSessionBorrowCountForTest` resolves by KEY
    // and answers `?? 0`, which is why every balance assertion below is made
    // against a live successor instead of against this absence.
    expect(remoteSessionBorrowCountForTest(identity)).toBe(0);

    // The handle must still refuse on its own rather than leaning on the close:
    // it captured THIS entry, and `superseded` is the guard that answers even
    // for a holder that has not noticed the close yet.
    await expect(
      borrow.sendUnary("host.status" as never, {} as never, null, undefined),
    ).rejects.toThrow(/superseded/);
    expect(session.sendUnary).not.toHaveBeenCalled();

    // Install a same-key successor before stale releases. A lookup by key
    // would underflow its counter, while a missing entry always reads zero.
    const successorSession = fakeSession();
    successorSession.ready = true;
    const successor = acquireRemoteSession(
      identity,
      BORROW_TEST_POLICY,
      () => successorSession,
    );

    // Prove the counter can move on this key before relying on a zero.
    expect(remoteSessionBorrowCountForTest(identity)).toBe(0);
    const successorBorrow = tryAcquireReadyRemoteSession(identity.hostId);
    if (successorBorrow === null) throw new Error("expected a borrow");
    expect(remoteSessionBorrowCountForTest(identity)).toBe(1);
    successorBorrow.release();
    expect(remoteSessionBorrowCountForTest(identity)).toBe(0);

    expect(() => borrow.release()).not.toThrow();
    expect(remoteSessionBorrowCountForTest(identity)).toBe(0);
    expect(() => borrow.release()).not.toThrow(); // idempotent give-back
    expect(remoteSessionBorrowCountForTest(identity)).toBe(0);

    // A released handle's sendUnary rejects rather than dispatching.
    await expect(
      borrow.sendUnary("host.status" as never, {} as never, null, undefined),
    ).rejects.toThrow();

    // The owner's release finds an entry the sweep already closed and
    // displaced; it must not throw, and it cannot revive anything.
    expect(() => owner.close()).not.toThrow();
    expect(session.isClosed()).toBe(true);

    // Same class as the stale release, and the reason the successor is alive
    // for it: a stale OWNER handle must also resolve its captured entry rather
    // than the key, or signing out would tear down the session the next
    // sign-in just opened.
    expect(successorSession.closeCalls).toBe(0);
    expect(hasBorrowableRemoteSession(identity.hostId)).toBe(true);
    successor.close();
  });

  // Guard against a send that rejects every status poll, even before dispatch.
  it("(4b) an UNsuperseded borrow still dispatches to the underlying session", async () => {
    const identity = freshIdentity();
    const session = fakeSession();
    session.ready = true;
    const owner = acquireRemoteSession(
      identity,
      BORROW_TEST_POLICY,
      () => session,
    );

    const borrow = tryAcquireReadyRemoteSession(identity.hostId);
    if (borrow === null) throw new Error("expected a borrow");
    await borrow.sendUnary(
      "host.status" as never,
      {} as never,
      null,
      undefined,
    );
    expect(session.sendUnary).toHaveBeenCalledTimes(1);

    borrow.release();
    owner.close();
  });

  // Recheck at resolution or the status reader can timestamp a retired
  // session's response as current.
  it("(4c) refuses a response that RESOLVED after the identity was superseded mid-flight", async () => {
    const identity = freshIdentity();
    const session = fakeSession();
    session.ready = true;
    const owner = acquireRemoteSession(
      identity,
      BORROW_TEST_POLICY,
      () => session,
    );

    const borrow = tryAcquireReadyRemoteSession(identity.hostId);
    if (borrow === null) throw new Error("expected a borrow");

    // Hold the unary open so supersession lands strictly between the pre-send
    // check and the resolution, which is the ordering the bug needs.
    //
    // FakeSession exposes only the plain sendUnary signature. Keep settle on
    // an object because assignment inside the callback cannot narrow a local.
    const gate: { settle: (() => void) | null } = { settle: null };
    session.sendUnary = vi.fn(
      () =>
        // `Promise<never>` (not a bare `new Promise`, which infers
        // `Promise<unknown>`) so this is assignable to `sendUnary`'s generic
        // response type - the same reason `fakeSession` writes `({}) as never`.
        new Promise<never>((resolve) => {
          gate.settle = () => resolve({} as never);
        }),
    );

    const pending = borrow.sendUnary(
      "host.status" as never,
      {} as never,
      null,
      undefined,
    );
    // It really did dispatch: this is not the pre-send arm firing early, which
    // would make the assertion below pass for the wrong reason.
    expect(session.sendUnary).toHaveBeenCalledTimes(1);

    retireAllRemoteSessions();
    if (gate.settle === null)
      throw new Error("expected the unary to be pending");
    gate.settle();

    await expect(pending).rejects.toThrow(/superseded/);

    borrow.release();
    owner.close();
  });

  // The resolution check must also allow a response that stayed current.
  it("(4d) a response that resolves while still current is returned unchanged", async () => {
    const identity = freshIdentity();
    const session = fakeSession();
    session.ready = true;
    const owner = acquireRemoteSession(
      identity,
      BORROW_TEST_POLICY,
      () => session,
    );

    const borrow = tryAcquireReadyRemoteSession(identity.hostId);
    if (borrow === null) throw new Error("expected a borrow");

    const gate: { settle: (() => void) | null } = { settle: null };
    session.sendUnary = vi.fn(
      () =>
        // `Promise<never>` (not a bare `new Promise`, which infers
        // `Promise<unknown>`) so this is assignable to `sendUnary`'s generic
        // response type - the same reason `fakeSession` writes `({}) as never`.
        new Promise<never>((resolve) => {
          gate.settle = () => resolve({} as never);
        }),
    );

    const pending = borrow.sendUnary(
      "host.status" as never,
      {} as never,
      null,
      undefined,
    );
    if (gate.settle === null)
      throw new Error("expected the unary to be pending");
    gate.settle();

    await expect(pending).resolves.toEqual({});

    borrow.release();
    owner.close();
  });

  it("a borrowed handle exposes no close() and no subscribe() - a borrower cannot tear down or open streams on a session it does not own", () => {
    const identity = freshIdentity();
    const session = fakeSession();
    session.ready = true;
    const owner = acquireRemoteSession(
      identity,
      BORROW_TEST_POLICY,
      () => session,
    );

    const borrow = tryAcquireReadyRemoteSession(identity.hostId);
    expect(borrow).not.toBeNull();
    if (borrow === null) throw new Error("expected a borrow");

    expect("close" in borrow).toBe(false);
    expect("subscribe" in borrow).toBe(false);
    expect("subscribeWithParamsProvider" in borrow).toBe(false);
    expect("start" in borrow).toBe(false);

    owner.close();
  });
});

it("a replacement connection with the same identity cannot answer for the original one", () => {
  const identity = freshIdentity();
  const open = () => {
    const session = fakeSession();
    session.ready = true;
    return acquireRemoteSession(identity, BORROW_TEST_POLICY, () => session);
  };
  const first = open();
  const current = captureReadyRemoteSession(identity.hostId, identity.userId);
  expect(current()).toBe(true);
  expect(captureReadyRemoteSession(identity.hostId, "someone-else")()).toBe(
    false,
  );
  first.close();
  retireAllRemoteSessions();
  const second = open();
  expect(captureReadyRemoteSession(identity.hostId, identity.userId)()).toBe(
    true,
  );
  expect(current()).toBe(false);
  second.close();
});

describe("hasBorrowableRemoteSession", () => {
  it("is false for a host with no cached session at all", () => {
    const { hostId } = freshIdentity();
    expect(hasBorrowableRemoteSession(hostId)).toBe(false);
  });

  it("is true only while held by a live non-poller owner with no linger armed, and flips false the instant the linger arms", () => {
    const identity = freshIdentity();
    const session = fakeSession();
    session.ready = true;
    const owner = acquireRemoteSession(
      identity,
      BORROW_TEST_POLICY,
      () => session,
    );

    expect(hasBorrowableRemoteSession(identity.hostId)).toBe(true);
    owner.close();
    // Divergence from `hasReadyRemoteSession`, which stays true through the
    // linger: a lingering entry is honest liveness EVIDENCE but is exactly
    // the zero-consumer entry a poller must not be allowed to adopt.
    expect(hasBorrowableRemoteSession(identity.hostId)).toBe(false);
  });

  it("a ready `terminal`-policy (one-shot) session is never borrowable, even fully held and ready; a `revalidate` one for the same host is", () => {
    // `findBorrowableEntry` requires `authRecovery === "revalidate"`. A ready
    // `"terminal"` one-shot runs with `auth: null`, so the first UNAUTHORIZED
    // goes terminal-fatal - closing that owner's stream subscriptions and
    // rejecting its pending calls - which a status poll must never trigger by
    // borrowing it.
    const base = freshIdentity();
    const terminalIdentity: RemoteSessionIdentity = {
      ...base,
      authRecovery: "terminal",
    };
    const terminalSession = fakeSession();
    terminalSession.ready = true;
    const terminalOwner = acquireRemoteSession(
      terminalIdentity,
      BORROW_TEST_POLICY,
      () => terminalSession,
    );

    expect(hasBorrowableRemoteSession(base.hostId)).toBe(false);
    expect(tryAcquireReadyRemoteSession(base.hostId)).toBeNull();

    // The positive control: a `"revalidate"` entry for the SAME hostId is
    // borrowable, so the refusal above is about the policy field, not about
    // the host having no eligible entry at all.
    const revalidateIdentity: RemoteSessionIdentity = {
      ...base,
      authRecovery: "revalidate",
    };
    const revalidateSession = fakeSession();
    revalidateSession.ready = true;
    const revalidateOwner = acquireRemoteSession(
      revalidateIdentity,
      BORROW_TEST_POLICY,
      () => revalidateSession,
    );

    expect(hasBorrowableRemoteSession(base.hostId)).toBe(true);
    const borrow = tryAcquireReadyRemoteSession(base.hostId);
    expect(borrow).not.toBeNull();
    borrow?.release();

    terminalOwner.close();
    revalidateOwner.close();
  });
});
