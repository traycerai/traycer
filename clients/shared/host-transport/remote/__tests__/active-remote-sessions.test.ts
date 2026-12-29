import {
  NOISE_SUITE_V1,
  NOISE_SUITE_V2,
  type NoiseSuite,
} from "@traycer/protocol/crypto/noise";
import {
  mayHaveReachedHost,
  wasRequestNotSent,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { HostTransportFailureError } from "../../host-messenger";
import type {
  StatusChangeHandler,
  StreamCloseReason,
  StreamConnectionStatus,
} from "../../i-stream-session";
import { createInertStreamSession } from "../../ws-stream-client";
import { pqKeyWire, staticKeyHex } from "../../../test-fixtures/pq-public-keys";
import {
  acceptHostPqKeyForDial,
  clearHostKeyPinStore,
} from "../../../host-client/host-key-pin";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type {
  SchemaVersion,
  VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import { REMOTE_SESSION_LINGER_MS } from "../config";
import type { IRemoteSession } from "../remote-session";
import type { IStreamSession } from "../../i-stream-session";
import { FakeStreamClient } from "../../__testing__/fake-stream-client";
import type { WakeProbeTuning } from "../../host-stream-client";
import type { StreamMethodSupport } from "../../ws-stream-client";
import { RemoteStreamClient } from "../remote-stream-client";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { poolHostDirectoryEntry } from "../../../host-client/host-directory";
import type { StreamAuthRevalidator } from "../../../auth/bearer-revalidator";
import { TEST_CLIENT_IDENTITY } from "../../../test-fixtures/client-identity";
import {
  FakeNativeWebSocket,
  holdEveryGateSlot,
  liveBearer,
  newProvider,
  settle,
  signIn,
  USER_A,
} from "../../../test-fixtures/dial-gate-harness";
import { createWhatwgStreamWebSocketFactory } from "../../whatwg-stream-ws-factory";
import { hostDialGate } from "../../ws-dial-gate";
import { createPoolHostTransport } from "../create-remote-transport";
import { acquireLocalStreamClient } from "../local-fallback-stream-client";
import { TEAM_MEMBERSHIP_REQUIRED } from "../../local-open-auth";
import {
  acquireRemoteSession,
  waitingRemoteSessionHostIds,
  hasBorrowableRemoteSession,
  hasReadyRemoteSession,
  liveRemoteSessionHostIds,
  redialRemoteSessionsFor,
  readyRemoteSessionServes,
  retireRemoteSessionsOnVerdictLoss,
  remoteSessionCacheKey,
  remoteSessionRefCountForTest,
  resetRemoteSessionReadinessListenersForTest,
  retireAllRemoteSessions,
  retireRemoteSessionsExcept,
  subscribeRemoteSessionReadiness,
  tryAcquireReadyRemoteSession,
  wakeHeldRemoteSessions,
  type RemoteSessionAcquirePolicy,
  type RemoteSessionIdentity,
} from "../active-remote-sessions";

// `acquireRemoteSession` is the get-or-create ref-counted session cache (S1 /
// fix #4). These tests pin its lifecycle edges directly against a fake
// `IRemoteSession` - a real `RemoteSession` needs a live Noise/relay/grant
// stack, which is out of scope for a cache-lifecycle unit test; the cache
// itself only ever calls `isReady()`/`close()` on what `createSession`
// returns, so a fake exercising those is a faithful, isolated test double.
//
/**
 * The default acquire policy for these lifecycle tests: a durable consumer,
 * eligible for the proactive sweep. Sweep-eligibility cases build their own.
 */
const ELIGIBLE_POLICY: RemoteSessionAcquirePolicy = {
  proactiveWakeEligible: true,
};

// The cache is a module-level singleton, so every test below uses its OWN
// unique identity - shared keys would let one test's state leak into
// another's regardless of cleanup order.

interface FakeStreamSessionState {
  readonly closed: boolean;
  readonly emitStatusChange: StatusChangeHandler;
}

interface FakeSession extends IRemoteSession<
  VersionedRpcRegistry,
  VersionedStreamRpcRegistry
> {
  readonly closeCalls: number;
  /**
   * Every reason `wake` was called with, in order. An accumulator rather than
   * a `vi.fn()` reference for the same reason `closeCalls` is one: referencing
   * a method-shorthand interface member as a value trips
   * `@typescript-eslint/unbound-method`.
   */
  readonly wakeReasons: readonly string[];
  /**
   * The probe tuning carried by each `wake`, index-aligned with
   * `wakeReasons`. Recorded so the sweep tests can pin that a caller's exact
   * tuning object reaches the session - a fake that discards it would keep a
   * sweep that drops `wakeProbe` on the floor green.
   */
  readonly wakeProbes: ReadonlyArray<WakeProbeTuning | null>;
  readonly streamSessions: ReadonlyArray<FakeStreamSessionState>;
  ready: boolean;
  /** The suite the channel negotiated; V1 matches the keyless identities these tests use. */
  suite: NoiseSuite | null;
  /**
   * Mirrors a session-level fatal: the real `RemoteSession` flips itself to
   * closed IN PLACE (no consumer called the view's `close()`), which is
   * exactly the state the cache must refuse to hand out on a later acquire.
   */
  closedUnderneath: boolean;
  fatalCode: string | null;
  silentFor: boolean;
  emitClosed(): void;
  emitAvailabilityRecovered(): void;
}

function fakeSession(): FakeSession {
  let closeCalls = 0;
  const wakeReasons: string[] = [];
  const methodSupportListeners = new Set<() => void>();
  let methodSupport: StreamMethodSupport = "supported";
  const methodSchemaVersion: SchemaVersion = { major: 1, minor: 0 };
  const wakeProbes: Array<WakeProbeTuning | null> = [];
  const closedListeners = new Set<() => void>();
  const recoveredListeners = new Set<() => void>();
  const streamSessions: FakeStreamSessionState[] = [];
  const createStreamSession = (): IStreamSession => {
    let closed = false;
    let statusHandler: StatusChangeHandler = () => undefined;
    const state = {
      get closed() {
        return closed;
      },
      emitStatusChange: (
        status: StreamConnectionStatus,
        reason: StreamCloseReason | null,
        retryCause: Parameters<StatusChangeHandler>[2],
        continuity: Parameters<StatusChangeHandler>[3],
      ) => statusHandler(status, reason, retryCause, continuity),
    };
    streamSessions.push(state);
    return {
      sendClientFrame: () => undefined,
      onServerFrame: () => undefined,
      onStatusChange: (handler) => {
        statusHandler = handler;
      },
      requestReconnect: () => undefined,
      hasSentOpenRequest: () => false,
      getNegotiatedSchemaVersion: () => null,
      close: () => {
        closed = true;
      },
    };
  };
  const session: FakeSession = {
    get closeCalls() {
      return closeCalls;
    },
    get wakeReasons() {
      return wakeReasons;
    },
    get wakeProbes() {
      return wakeProbes;
    },
    get streamSessions() {
      return streamSessions;
    },
    // Mirrors the real `RemoteSession`: not ready until it has actually
    // connected, so a fresh fake never masquerades as evidence of liveness.
    ready: false,
    suite: NOISE_SUITE_V1,
    closedUnderneath: false,
    fatalCode: null,
    silentFor: false,
    emitClosed: () => {
      for (const listener of [...closedListeners]) listener();
    },
    emitAvailabilityRecovered: () => {
      for (const listener of [...recoveredListeners]) listener();
    },
    start: vi.fn(),
    isClosed: () => closeCalls > 0 || session.closedUnderneath,
    isReady: () => session.ready,
    isSilentFor: () => session.silentFor,
    sendUnary: vi.fn(async () => ({}) as never),
    subscribe: vi.fn(() => createStreamSession()),
    subscribeAtVersion: vi.fn(() => {
      throw new Error("not exercised by these tests");
    }),
    subscribeWithParamsProvider: vi.fn(() => createStreamSession()),
    subscribeWithParamsProviderAtVersion: vi.fn(() => {
      throw new Error("not exercised by these tests");
    }),
    notifyBearerRotated: vi.fn(),
    notifyCloudVerdictChanged: vi.fn(),
    wake: (reason, probe) => {
      wakeReasons.push(reason);
      wakeProbes.push(probe);
    },
    forceReconnect: (reason) => {
      wakeReasons.push(`forced:${reason}`);
      wakeProbes.push(null);
    },
    redialIfWaiting: (reason) => {
      wakeReasons.push(`if-waiting:${reason}`);
      wakeProbes.push(null);
    },
    onClosed: (listener) => {
      closedListeners.add(listener);
      return () => closedListeners.delete(listener);
    },
    subscribeAvailabilityRecovered: (listener) => {
      recoveredListeners.add(listener);
      return () => {
        recoveredListeners.delete(listener);
      };
    },
    subscribeReadinessLost: () => () => undefined,
    isHostAttached: () => session.ready,
    subscribeHostAttached: () => () => undefined,
    getMethodSupport: () => methodSupport,
    getMethodSchemaVersion: () => methodSchemaVersion,
    subscribeMethodSupport: (listener) => {
      methodSupportListeners.add(listener);
      return () => {
        methodSupportListeners.delete(listener);
      };
    },
    noiseSuite: () =>
      session.ready && closeCalls === 0 && !session.closedUnderneath
        ? session.suite
        : null,
    terminalFatal: () =>
      session.fatalCode === null
        ? null
        : {
            code: session.fatalCode,
            reason: "terminal test verdict",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
    close: () => {
      closeCalls += 1;
    },
  };
  return session;
}

let nextHostId = 0;
/** A fresh, fully-populated identity, so each test owns an isolated cache key. */
function freshIdentity(): RemoteSessionIdentity {
  nextHostId += 1;
  return {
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

// The keep-warm linger defers the real teardown by `REMOTE_SESSION_LINGER_MS`
// after the last release, so every teardown assertion below advances fake
// time explicitly - "released" and "torn down" are now distinct states.
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  // Some tests in this file subscribe to readiness via
  // `subscribeRemoteSessionReadiness` (the `retireAllRemoteSessions` auth-
  // boundary coverage below). The module is a shared singleton across the
  // whole suite, so a listener left registered here would fire into an
  // unrelated test's assertions - mirrors the cleanup
  // `active-remote-sessions-readiness-events.test.ts` already does.
  resetRemoteSessionReadinessListenersForTest();
  vi.useRealTimers();
});

/** Advances past the keep-warm window so a zero-consumer entry tears down. */
function expireLinger(): void {
  vi.advanceTimersByTime(REMOTE_SESSION_LINGER_MS);
}

describe("acquireRemoteSession", () => {
  it("constructs a session on the first acquire and shares it on subsequent acquires for the same identity", () => {
    const identity = freshIdentity();
    const created: FakeSession[] = [];
    const createSession = () => {
      const session = fakeSession();
      created.push(session);
      return session;
    };

    const first = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    const second = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );

    // Only ONE underlying session was ever constructed for the two acquires.
    expect(created).toHaveLength(1);
    expect(remoteSessionRefCountForTest(identity)).toBe(2);

    // Both views delegate to the same shared session, not independent copies:
    // driving a state change through the first view is visible via the second.
    created[0].ready = true;
    expect(hasReadyRemoteSession(identity.hostId)).toBe(true);
    created[0].ready = false;
    expect(hasReadyRemoteSession(identity.hostId)).toBe(false);

    first.close();
    second.close();
  });

  it("(a) keeps the session warm for the linger window after the last release, then tears it down", () => {
    const identity = freshIdentity();
    const session = fakeSession();
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);

    expect(session.closeCalls).toBe(0);
    view.close();
    // Released but NOT torn down: the session lingers, connected, for the
    // keep-warm window.
    expect(session.closeCalls).toBe(0);
    expect(remoteSessionRefCountForTest(identity)).toBe(0);

    vi.advanceTimersByTime(REMOTE_SESSION_LINGER_MS - 1);
    expect(session.closeCalls).toBe(0);
    vi.advanceTimersByTime(1);
    expect(session.closeCalls).toBe(1);
  });

  it("a re-acquire within the linger window adopts the warm session and cancels the teardown", () => {
    const identity = freshIdentity();
    const session = fakeSession();
    const createSession = vi.fn(() => session);

    const first = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    first.close();
    vi.advanceTimersByTime(REMOTE_SESSION_LINGER_MS - 1);

    // The whole point of the keep-warm: no fresh mint/dial/handshake - the
    // second acquire reuses the still-connected session.
    const second = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(remoteSessionRefCountForTest(identity)).toBe(1);

    // The pending teardown was cancelled, not merely outpaced: even far past
    // the original window the adopted session stays open.
    vi.advanceTimersByTime(REMOTE_SESSION_LINGER_MS * 3);
    expect(session.closeCalls).toBe(0);

    // Releasing again starts a FRESH window.
    second.close();
    expect(session.closeCalls).toBe(0);
    expireLinger();
    expect(session.closeCalls).toBe(1);
  });

  it("a mid-establishment release (acquire, release before ready, prompt re-acquire) never tears the dial down", () => {
    // The measured panel-open churn shape: the messenger's single binding
    // slot released the session while its first dial was still in flight,
    // then re-acquired moments later - producing a observed double
    // mint/attach. With the linger the in-flight session survives the gap.
    const identity = freshIdentity();
    const session = fakeSession();
    const createSession = vi.fn(() => session);

    const during = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    // Still not ready - establishment in flight.
    expect(session.ready).toBe(false);
    during.close();
    expect(session.closeCalls).toBe(0);

    vi.advanceTimersByTime(1_000);
    const reacquired = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(session.closeCalls).toBe(0);
    reacquired.close();
  });

  it("(c) two concurrent acquires for the same identity share one session and only the SECOND release tears it down", () => {
    const identity = freshIdentity();
    const session = fakeSession();
    const createSession = vi.fn(() => session);

    const consumerA = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    const consumerB = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(remoteSessionRefCountForTest(identity)).toBe(2);

    // First release: one consumer remains, so the shared session survives.
    consumerA.close();
    expect(session.closeCalls).toBe(0);
    expect(remoteSessionRefCountForTest(identity)).toBe(1);

    // Second release: last consumer gone - teardown after the linger window.
    consumerB.close();
    expect(remoteSessionRefCountForTest(identity)).toBe(0);
    expireLinger();
    expect(session.closeCalls).toBe(1);
  });

  it("a view's close() is idempotent - releasing twice never double-decrements or double-closes", () => {
    const identity = freshIdentity();
    const session = fakeSession();
    const other = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      () => session,
    );
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);

    view.close();
    view.close();
    expect(session.closeCalls).toBe(0);
    expect(remoteSessionRefCountForTest(identity)).toBe(1);

    other.close();
    expireLinger();
    expect(session.closeCalls).toBe(1);
  });

  it("(b) re-acquiring after teardown constructs a FRESH session, never a resurrected one", () => {
    const identity = freshIdentity();
    const first = fakeSession();
    const second = fakeSession();
    const createSession = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second);

    const view1 = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    view1.close();
    expireLinger();
    expect(first.closeCalls).toBe(1);

    const view2 = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(createSession).toHaveBeenCalledTimes(2);
    expect(remoteSessionRefCountForTest(identity)).toBe(1);

    // The new view is backed by the FRESH session, not the torn-down one: a
    // readiness flip on the dead `first` session must not leak through.
    first.ready = true;
    expect(hasReadyRemoteSession(identity.hostId)).toBe(false);
    second.ready = true;
    expect(hasReadyRemoteSession(identity.hostId)).toBe(true);

    view2.close();
    expireLinger();
    expect(second.closeCalls).toBe(1);
  });

  it("evicts a session that terminally closed underneath (session-level fatal) and hands the next acquire a FRESH live session", () => {
    const identity = freshIdentity();
    const dead = fakeSession();
    const fresh = fakeSession();
    const createSession = vi
      .fn()
      .mockReturnValueOnce(dead)
      .mockReturnValueOnce(fresh);

    // A consumer still HOLDS a reference when the session goes terminal - the
    // bricked-session incident shape: the messenger pins the entry in the
    // cache while the provider's rebuild re-acquires the same key.
    const pinningView = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    dead.closedUnderneath = true;
    expect(pinningView.isClosed()).toBe(true);

    // The re-acquire must NOT serve the dead entry: a closed session's
    // `start()` no-ops, so it could never carry traffic again.
    const rebuiltView = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(createSession).toHaveBeenCalledTimes(2);
    expect(rebuiltView.isClosed()).toBe(false);
    expect(remoteSessionRefCountForTest(identity)).toBe(1);

    // The pinning consumer's late release targets the EVICTED entry - it
    // must never decrement (or tear down) the live successor.
    pinningView.close();
    expect(remoteSessionRefCountForTest(identity)).toBe(1);
    expect(fresh.closeCalls).toBe(0);

    rebuiltView.close();
    expireLinger();
    expect(fresh.closeCalls).toBe(1);
  });

  it("a session that goes fatal WHILE lingering is evicted on the next acquire, and the stale linger timer never touches the successor", () => {
    const identity = freshIdentity();
    const dead = fakeSession();
    const fresh = fakeSession();
    const createSession = vi
      .fn()
      .mockReturnValueOnce(dead)
      .mockReturnValueOnce(fresh);

    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, createSession);
    view.close();
    // Mid-linger, the warm session hits a session-level fatal underneath.
    vi.advanceTimersByTime(1_000);
    dead.closedUnderneath = true;

    // The next acquire must not adopt the corpse - fresh session instead.
    const rebuilt = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(createSession).toHaveBeenCalledTimes(2);
    expect(rebuilt.isClosed()).toBe(false);
    expect(remoteSessionRefCountForTest(identity)).toBe(1);

    // Even once the ORIGINAL linger deadline passes, the successor entry is
    // untouched: the eviction cancelled/orphaned the old timer.
    expireLinger();
    expect(fresh.closeCalls).toBe(0);
    expect(remoteSessionRefCountForTest(identity)).toBe(1);

    rebuilt.close();
    expireLinger();
    expect(fresh.closeCalls).toBe(1);
  });

  it("keys are scoped per-user - a different user on the same host gets an independent session", () => {
    const base = freshIdentity();
    const identityA = base;
    const identityB: RemoteSessionIdentity = {
      ...base,
      userId: `${base.userId}-other`,
    };
    const sessionForUserA = fakeSession();
    const sessionForUserB = fakeSession();
    const createSession = vi
      .fn()
      .mockReturnValueOnce(sessionForUserA)
      .mockReturnValueOnce(sessionForUserB);

    const viewA = acquireRemoteSession(
      identityA,
      ELIGIBLE_POLICY,
      createSession,
    );
    const viewB = acquireRemoteSession(
      identityB,
      ELIGIBLE_POLICY,
      createSession,
    );

    expect(createSession).toHaveBeenCalledTimes(2);
    expect(remoteSessionRefCountForTest(identityA)).toBe(1);
    expect(remoteSessionRefCountForTest(identityB)).toBe(1);

    viewA.close();
    expireLinger();
    expect(sessionForUserA.closeCalls).toBe(1);
    expect(sessionForUserB.closeCalls).toBe(0);

    viewB.close();
    expireLinger();
    expect(sessionForUserB.closeCalls).toBe(1);
  });

  it("(review finding #2) a host public-key rotation is a cache miss - a NEW session, independent lifecycle from the old (stale) key's session", () => {
    const base = freshIdentity();
    // Same hostId/userId/relayAttachUrl - only the host's static Noise key
    // rotates (e.g. corruption recovery / re-enrollment, Architecture §4
    // finding #2), mirroring exactly what the render layer already treats as
    // an identity change (`hostTransportKey`/`remoteTransportKey`).
    const identityKeyA: RemoteSessionIdentity = {
      ...base,
      hostPublicKey: staticKeyHex("pubkey-a"),
      hostPqPublicKey: null,
    };
    const identityKeyB: RemoteSessionIdentity = {
      ...base,
      hostPublicKey: staticKeyHex("pubkey-b"),
      hostPqPublicKey: null,
    };
    const sessionForKeyA = fakeSession();
    const sessionForKeyB = fakeSession();
    const createSession = vi
      .fn()
      .mockReturnValueOnce(sessionForKeyA)
      .mockReturnValueOnce(sessionForKeyB);

    const viewA = acquireRemoteSession(
      identityKeyA,
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(remoteSessionRefCountForTest(identityKeyA)).toBe(1);

    // The render layer rebuilds its transport for the NEW key - a genuinely
    // fresh acquire, not a hit reusing the stale (pinned-to-the-old-key)
    // session.
    const viewB = acquireRemoteSession(
      identityKeyB,
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(createSession).toHaveBeenCalledTimes(2);
    expect(remoteSessionRefCountForTest(identityKeyB)).toBe(1);
    // The OLD key's entry is untouched by the new key's acquire - both
    // sessions coexist independently until each is released.
    expect(remoteSessionRefCountForTest(identityKeyA)).toBe(1);
    expect(sessionForKeyA.closeCalls).toBe(0);

    // Releasing the stale key's consumer tears down ONLY that session -
    // independent of the new key's live session.
    viewA.close();
    expireLinger();
    expect(sessionForKeyA.closeCalls).toBe(1);
    expect(sessionForKeyB.closeCalls).toBe(0);
    expect(remoteSessionRefCountForTest(identityKeyB)).toBe(1);

    viewB.close();
    expireLinger();
    expect(sessionForKeyB.closeCalls).toBe(1);
  });

  it("a session cached under (S, null) is not reused for (S, K), is closed when K is known, and (S, K) is reused for (S, K)", () => {
    const base = freshIdentity();
    const classical: RemoteSessionIdentity = {
      ...base,
      hostPublicKey: staticKeyHex("pubkey-s"),
      hostPqPublicKey: null,
    };
    const hybrid: RemoteSessionIdentity = {
      ...classical,
      hostPqPublicKey: pqKeyWire("pq-k"),
    };
    expect(remoteSessionCacheKey(hybrid)).not.toBe(
      remoteSessionCacheKey(classical),
    );
    const classicalSession = fakeSession();
    const hybridSession = fakeSession();
    hybridSession.suite = NOISE_SUITE_V2;
    hybridSession.ready = true;
    const createSession = vi
      .fn()
      .mockReturnValueOnce(classicalSession)
      .mockReturnValueOnce(hybridSession);

    const classicalView = acquireRemoteSession(
      classical,
      ELIGIBLE_POLICY,
      createSession,
    );
    const hybridView = acquireRemoteSession(
      hybrid,
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(createSession).toHaveBeenCalledTimes(2);

    const hybridAgain = acquireRemoteSession(
      { ...hybrid },
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(createSession).toHaveBeenCalledTimes(2);
    expect(remoteSessionRefCountForTest(hybrid)).toBe(2);
    // The no-K entry was closed when K became known; it is not reused.
    expect(classicalSession.closeCalls).toBe(1);
    expect(remoteSessionRefCountForTest(classical)).toBe(0);

    classicalView.close();
    hybridView.close();
    hybridAgain.close();
    expireLinger();
  });

  it("closes a session made without K the moment K becomes known for that host and S, even while a consumer still holds it", () => {
    const base = freshIdentity();
    const classical: RemoteSessionIdentity = {
      ...base,
      hostPublicKey: staticKeyHex("pubkey-s"),
      hostPqPublicKey: null,
    };
    const hybrid: RemoteSessionIdentity = {
      ...classical,
      hostPqPublicKey: pqKeyWire("pq-k"),
    };
    const classicalSession = fakeSession();
    const hybridSession = fakeSession();
    hybridSession.suite = NOISE_SUITE_V2;
    const createSession = vi
      .fn()
      .mockReturnValueOnce(classicalSession)
      .mockReturnValueOnce(hybridSession);
    const heldView = acquireRemoteSession(
      classical,
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(classicalSession.closeCalls).toBe(0);

    const hybridView = acquireRemoteSession(
      hybrid,
      ELIGIBLE_POLICY,
      createSession,
    );

    // Closed now, with its owner still holding it: the owner re-acquires.
    expect(classicalSession.closeCalls).toBe(1);
    expect(hybridSession.closeCalls).toBe(0);

    heldView.close();
    hybridView.close();
    expireLinger();
  });

  it("refuses to ADOPT a superseded-but-held entry: a re-acquire of that key displaces it and builds fresh, and the displaced holder's release closes the old session outright", () => {
    const base = freshIdentity();
    const identityKeyA: RemoteSessionIdentity = {
      ...base,
      hostPublicKey: staticKeyHex("pubkey-a"),
      hostPqPublicKey: null,
    };
    const identityKeyB: RemoteSessionIdentity = {
      ...base,
      hostPublicKey: staticKeyHex("pubkey-b"),
      hostPqPublicKey: null,
    };
    const oldSession = fakeSession();
    const newKeySession = fakeSession();
    const freshSession = fakeSession();
    const createSession = vi
      .fn()
      .mockReturnValueOnce(oldSession)
      .mockReturnValueOnce(newKeySession)
      .mockReturnValueOnce(freshSession);

    // Key A is HELD when key B's acquire supersedes it: the sweep can only
    // mark it (a session is never torn out from under a live consumer).
    const heldOldView = acquireRemoteSession(
      identityKeyA,
      ELIGIBLE_POLICY,
      createSession,
    );
    const viewB = acquireRemoteSession(
      identityKeyB,
      ELIGIBLE_POLICY,
      createSession,
    );

    // A second consumer still carrying identity A re-acquires. Adopting the
    // marked entry would extend its refCount - deferring the sticky verdict's
    // "closes at its first free moment" indefinitely and carrying new work on
    // the retired connection - so the acquire must displace it and build a
    // fresh session instead.
    const reacquiredView = acquireRemoteSession(
      identityKeyA,
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(createSession).toHaveBeenCalledTimes(3);
    expect(oldSession.closeCalls).toBe(0);

    // The displaced entry is no longer in the map, so its holder's release
    // cannot linger it (nothing could ever adopt it again) and must not touch
    // the successor's refCount: it closes the old session on the spot.
    heldOldView.close();
    expect(oldSession.closeCalls).toBe(1);
    expect(freshSession.closeCalls).toBe(0);
    expect(remoteSessionRefCountForTest(identityKeyA)).toBe(1);

    reacquiredView.close();
    viewB.close();
    expireLinger();
    expect(freshSession.closeCalls).toBe(1);
    expect(newKeySession.closeCalls).toBe(1);
  });

  it("closes a displaced, still-held keyless session when K is first learned for its host and S, and rejects its late work", async () => {
    const base = freshIdentity();
    const identityKeyA: RemoteSessionIdentity = {
      ...base,
      hostPublicKey: staticKeyHex("displaced-a"),
      hostPqPublicKey: null,
    };
    const identityKeyB: RemoteSessionIdentity = {
      ...base,
      hostPublicKey: staticKeyHex("displaced-b"),
      hostPqPublicKey: null,
    };
    const oldSession = fakeSession();
    const sessionB = fakeSession();
    const replacementA = fakeSession();
    const createSession = vi
      .fn()
      .mockReturnValueOnce(oldSession)
      .mockReturnValueOnce(sessionB)
      .mockReturnValueOnce(replacementA);
    const heldOldView = acquireRemoteSession(
      identityKeyA,
      ELIGIBLE_POLICY,
      createSession,
    );
    const viewB = acquireRemoteSession(
      identityKeyB,
      ELIGIBLE_POLICY,
      createSession,
    );
    // Re-acquiring A displaces the marked entry; its first holder still holds it.
    const reacquiredView = acquireRemoteSession(
      identityKeyA,
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(oldSession.closeCalls).toBe(0);

    expect(
      acceptHostPqKeyForDial(
        identityKeyA.hostId,
        identityKeyA.hostPublicKey,
        pqKeyWire("displaced-a"),
      ),
    ).toBe(true);

    // Asserted before any release: the displaced session and A's replacement
    // are both retired by the observation, and the other S's session is not.
    expect(oldSession.closeCalls).toBe(1);
    expect(replacementA.closeCalls).toBe(1);
    expect(sessionB.closeCalls).toBe(0);
    const sendsBefore = vi.mocked(oldSession.sendUnary).mock.calls.length;
    await expect(
      heldOldView.sendUnary(
        "m" as never,
        {} as never,
        null,
        null,
        null,
        undefined,
        false,
        null,
      ),
    ).rejects.toThrow();
    expect(vi.mocked(oldSession.sendUnary).mock.calls.length).toBe(sendsBefore);

    heldOldView.close();
    reacquiredView.close();
    viewB.close();
    expireLinger();
  });

  it("(review finding #3) release() targets the entry captured at acquire time, not a key-string relookup - a stale release after a full teardown+re-acquire cycle never corrupts the successor's refCount", () => {
    const identity = freshIdentity();
    const original = fakeSession();
    const successor = fakeSession();
    const createSession = vi
      .fn()
      .mockReturnValueOnce(original)
      .mockReturnValueOnce(successor);

    // Two views share the original entry.
    const viewA = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    const viewB = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(remoteSessionRefCountForTest(identity)).toBe(2);

    // Both release, and the linger window expires: the original entry fully
    // tears down and is deleted.
    viewA.close();
    viewB.close();
    expireLinger();
    expect(original.closeCalls).toBe(1);

    // A fresh acquire for the IDENTICAL identity creates a brand-new
    // successor entry - same key string, different entry object.
    const viewC = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(remoteSessionRefCountForTest(identity)).toBe(1);

    // A stale release reaching back for the already-released, already-torn-
    // down original views must never touch the successor's refCount. If
    // `release()` ever regressed to re-resolving the entry by key STRING
    // instead of the entry captured at acquire time, this would incorrectly
    // decrement (and could prematurely tear down) the live successor.
    viewA.close();
    viewB.close();
    expect(remoteSessionRefCountForTest(identity)).toBe(1);
    expect(successor.closeCalls).toBe(0);

    viewC.close();
    expireLinger();
    expect(successor.closeCalls).toBe(1);
  });
});

describe("hasReadyRemoteSession", () => {
  it("keeps a recoverable membership denial attached for same-session recovery", () => {
    const identity: RemoteSessionIdentity = {
      ...freshIdentity(),
      openAuth: "local-host",
    };
    const session = fakeSession();
    const client = acquireLocalStreamClient(
      identity,
      ELIGIBLE_POLICY,
      new FakeStreamClient(true),
      false,
      () => session,
    );
    const stream = client.subscribe("agent.activity.subscribe", {});
    const statuses: StreamConnectionStatus[] = [];
    stream.onStatusChange((status) => statuses.push(status));

    const underlying = session.streamSessions[0];
    if (underlying === undefined)
      throw new Error(
        "local subscription did not create its underlying stream",
      );
    const membershipDenial: StreamCloseReason = {
      kind: "fatalError",
      details: {
        code: TEAM_MEMBERSHIP_REQUIRED,
        reason: "membership is required",
        incompatibleMethods: null,
        upgradeGuidance: null,
        retryable: false,
      },
      signInVerdict: null,
    };

    underlying.emitStatusChange("closed", membershipDenial, null, null);
    underlying.emitStatusChange("connecting", null, null, null);
    underlying.emitStatusChange("open", null, null, null);

    expect(statuses).toEqual(["closed", "connecting", "open"]);
    expect(session.streamSessions).toHaveLength(1);
    expect(underlying.closed).toBe(false);

    client.close("test-finished");
    expect(underlying.closed).toBe(true);
  });

  it("closes one local client's streams before releasing its shared carrier view", () => {
    const identity: RemoteSessionIdentity = {
      ...freshIdentity(),
      openAuth: "local-host",
    };
    const session = fakeSession();
    let createCalls = 0;
    const legacyA = new FakeStreamClient(true);
    const legacyB = new FakeStreamClient(true);
    const create = () => {
      createCalls += 1;
      return session;
    };
    const first = acquireLocalStreamClient(
      identity,
      ELIGIBLE_POLICY,
      legacyA,
      false,
      create,
    );
    const second = acquireLocalStreamClient(
      identity,
      ELIGIBLE_POLICY,
      legacyB,
      false,
      create,
    );
    first.subscribe("agent.activity.subscribe", {});
    const siblingStream = second.subscribe("agent.activity.subscribe", {});

    try {
      expect(createCalls).toBe(1);
      expect(remoteSessionRefCountForTest(identity)).toBe(2);
      expect(session.streamSessions).toHaveLength(2);

      first.close("first-window-closed");

      expect(session.streamSessions[0]?.closed).toBe(true);
      expect(session.streamSessions[1]?.closed).toBe(false);
      expect(session.closeCalls).toBe(0);
      expect(remoteSessionRefCountForTest(identity)).toBe(1);
      siblingStream.sendClientFrame(
        { kind: "ping", hasBinaryPayload: false },
        null,
      );
      expect(session.streamSessions[1]?.closed).toBe(false);
    } finally {
      first.close("first-window-closed");
      second.close("last-window-closed");
    }

    expect(session.streamSessions[1]?.closed).toBe(true);
    expect(session.closeCalls).toBe(1);
  });

  it("fans one bad local switch out to every client sharing its recovery identity", () => {
    const identity: RemoteSessionIdentity = {
      ...freshIdentity(),
      openAuth: "local-host",
    };
    const session = fakeSession();
    const legacyA = new FakeStreamClient(true);
    const legacyB = new FakeStreamClient(true);
    let onLegacyRequired = (): void => undefined;
    const create = (onFallback: () => void) => {
      onLegacyRequired = onFallback;
      return session;
    };
    const first = acquireLocalStreamClient(
      identity,
      ELIGIBLE_POLICY,
      legacyA,
      false,
      create,
    );
    const second = acquireLocalStreamClient(
      identity,
      ELIGIBLE_POLICY,
      legacyB,
      false,
      create,
    );
    const firstStream = first.subscribe("agent.activity.subscribe", {});
    const siblingStream = second.subscribe("agent.activity.subscribe", {});
    let firstClosed = false;
    let siblingClosed = false;
    firstStream.onStatusChange((status) => {
      if (status === "closed") firstClosed = true;
    });
    siblingStream.onStatusChange((status) => {
      if (status === "closed") siblingClosed = true;
    });

    try {
      expect(remoteSessionRefCountForTest(identity)).toBe(2);
      onLegacyRequired();

      expect(first.isReady()).toBe(true);
      expect(second.isReady()).toBe(true);
      expect(legacyA.isClosed()).toBe(false);
      expect(legacyB.isClosed()).toBe(false);
      expect(remoteSessionRefCountForTest(identity)).toBe(0);
      expect(session.closeCalls).toBe(1);

      legacyA.sessions[0]?.emitFatalWithCode("UNAUTHORIZED", "owner refusal");
      expect(firstClosed).toBe(true);
      expect(siblingClosed).toBe(false);
      expect(legacyB.sessions[0]?.closed).toBe(false);
      siblingStream.sendClientFrame(
        { kind: "ping", hasBinaryPayload: false },
        null,
      );
      expect(legacyB.sessions[0]?.framesOfKind("ping")).toHaveLength(1);
    } finally {
      first.close("first-fallback-owner-closed");
      second.close("second-fallback-owner-closed");
    }
  });

  it("keeps stream-only local sessions out of remote unary, routing and sweep consumers", () => {
    const identity: RemoteSessionIdentity = {
      ...freshIdentity(),
      openAuth: "local-host",
    };
    const session = fakeSession();
    const terminalIdentity: RemoteSessionIdentity = {
      ...identity,
      authRecovery: "terminal",
    };
    const terminalSession = fakeSession();
    session.ready = true;
    terminalSession.ready = true;
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);
    const terminalView = acquireRemoteSession(
      terminalIdentity,
      ELIGIBLE_POLICY,
      () => terminalSession,
    );

    try {
      expect(remoteSessionCacheKey(identity)).not.toBe(
        remoteSessionCacheKey(terminalIdentity),
      );
      expect(remoteSessionRefCountForTest(identity)).toBe(1);
      expect(remoteSessionRefCountForTest(terminalIdentity)).toBe(1);
      expect(hasReadyRemoteSession(identity.hostId)).toBe(false);
      expect(hasBorrowableRemoteSession(identity.hostId)).toBe(false);
      expect(tryAcquireReadyRemoteSession(identity.hostId)).toBeNull();
      expect(
        readyRemoteSessionServes(identity.hostId, identity.userId, []),
      ).toBe(false);
      expect(liveRemoteSessionHostIds(identity.userId, "presence")).toEqual([]);

      wakeHeldRemoteSessions("process-wake", {
        probeFirst: true,
        wakeProbe: null,
      });
      expect(session.wakeReasons).toEqual([]);
      redialRemoteSessionsFor(identity.hostId, "process-retry");
      expect(session.wakeReasons).toEqual([]);

      view.wake("window-wake", null);
      expect(session.wakeReasons).toEqual(["window-wake"]);
      view.redialIfWaiting("window-retry");
      expect(session.wakeReasons).toEqual([
        "window-wake",
        "if-waiting:window-retry",
      ]);
      expect(terminalSession.wakeReasons).toEqual([]);

      view.close();
      expect(session.closeCalls).toBe(1);
      expect(remoteSessionRefCountForTest(identity)).toBe(0);

      const freshSession = fakeSession();
      const freshView = acquireRemoteSession(
        identity,
        ELIGIBLE_POLICY,
        () => freshSession,
      );
      expect(freshSession).not.toBe(session);
      expect(remoteSessionRefCountForTest(identity)).toBe(1);
      freshView.close();
      expect(freshSession.closeCalls).toBe(1);
    } finally {
      view.close();
      terminalView.close();
    }
  });

  it("stays true through the keep-warm linger (the session IS still live) and goes false once the window expires", () => {
    const identity = freshIdentity();
    const session = fakeSession();
    session.ready = true;
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);

    expect(hasReadyRemoteSession(identity.hostId)).toBe(true);
    view.close();
    // Lingering, still connected: honest liveness evidence.
    expect(hasReadyRemoteSession(identity.hostId)).toBe(true);
    expireLinger();
    // Torn down for real: no lingering evidence for a closed session.
    expect(hasReadyRemoteSession(identity.hostId)).toBe(false);
  });

  it("is false for a host with no cached session", () => {
    const { hostId } = freshIdentity();
    expect(hasReadyRemoteSession(hostId)).toBe(false);
  });

  it("does not answer for a host off a SUPERSEDED identity's lingering session", () => {
    // A host re-keys. The old identity is unadoptable from here on, but its
    // entry is matched by hostId alone - so left lingering it would report the
    // rotated host as live while its real session is still dialing, which is
    // enough to render it Online and pass its scope gate.
    const identity = freshIdentity();
    const stale = fakeSession();
    stale.ready = true;
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => stale);
    view.close();
    expect(hasReadyRemoteSession(identity.hostId)).toBe(true);

    const rotated = {
      ...identity,
      hostPublicKey: staticKeyHex("pubkey-rotated"),
    };
    const dialing = fakeSession();
    dialing.ready = false;
    acquireRemoteSession(rotated, ELIGIBLE_POLICY, () => dialing);

    expect(stale.closeCalls).toBe(1);
    expect(hasReadyRemoteSession(identity.hostId)).toBe(false);
  });

  it("does not answer off an identity superseded while a consumer STILL HELD it", () => {
    // The rotation the sweep cannot act on: the old identity has a live
    // consumer at the moment the new one is acquired, so it is skipped. That
    // skip is the whole point of this test - supersession is only ever
    // detected on the NEWER identity's cache miss, which has already happened
    // by the time the straggler releases, so nothing sweeps a second time.
    // Left unmarked, the release lingers an obsolete READY session for the
    // full window and keeps answering for the host.
    const identity = freshIdentity();
    const stale = fakeSession();
    stale.ready = true;
    const straggler = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      () => stale,
    );

    const rotated = {
      ...identity,
      hostPublicKey: staticKeyHex("pubkey-rotated"),
    };
    const dialing = fakeSession();
    dialing.ready = false;
    acquireRemoteSession(rotated, ELIGIBLE_POLICY, () => dialing);

    // Still held, so the sweep left the session alone - correct, tearing a
    // live session out from under a consumer is not the sweep's call.
    expect(stale.closeCalls).toBe(0);
    // ...but it must already have stopped counting as evidence for the host:
    // it is pinned to a public key the host has moved off, and the CURRENT
    // identity is still dialing.
    expect(hasReadyRemoteSession(identity.hostId)).toBe(false);

    straggler.close();

    // Closed AT the release, not lingered - keep-warm exists so a prompt
    // re-acquire is free, and this key can never be re-acquired.
    expect(stale.closeCalls).toBe(1);
    expect(hasReadyRemoteSession(identity.hostId)).toBe(false);

    // Nothing left armed to fire into the successor's lifetime, and the
    // successor coming ready answers for the host on its own merits.
    dialing.ready = true;
    vi.advanceTimersByTime(REMOTE_SESSION_LINGER_MS * 2);
    expect(stale.closeCalls).toBe(1);
    expect(dialing.closeCalls).toBe(0);
    expect(hasReadyRemoteSession(identity.hostId)).toBe(true);
  });

  it("keeps counting a HELD session that nothing has superseded", () => {
    // The negative control for the test above: `superseded` must be set by an
    // actual rotation, not by merely being held - otherwise the mark would
    // silently blind the common case, where one consumer holds the host's
    // current session and Settings should report it Online.
    const identity = freshIdentity();
    const current = fakeSession();
    current.ready = true;
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => current);

    // A second consumer for the SAME identity is a cache hit, not a rotation.
    const second = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => {
      throw new Error("must not construct a second session for one identity");
    });

    expect(hasReadyRemoteSession(identity.hostId)).toBe(true);
    view.close();
    second.close();
    expect(current.closeCalls).toBe(0);
    expect(hasReadyRemoteSession(identity.hostId)).toBe(true);
  });
});

describe("auth-recovery policy is part of the session identity", () => {
  it("never hands a terminal-recovery consumer a session built to revalidate", () => {
    // `openOneShotStreamTransport` passes `auth: null` on purpose: every
    // reconnect re-sends live subscriptions, and re-sending a
    // `worktree.deleteBatchByPath` subscribe re-runs the teardown script and git
    // removal. On a cache hit the factory never runs, so without this the
    // one-shot would silently adopt the durable session's revalidator and
    // regain exactly the replay it opted out of.
    const durable = freshIdentity();
    const durableSession = fakeSession();
    const view = acquireRemoteSession(
      durable,
      ELIGIBLE_POLICY,
      () => durableSession,
    );
    view.close(); // released, now lingering warm

    const oneShot: RemoteSessionIdentity = {
      ...durable,
      authRecovery: "terminal",
    };
    let builtOwnSession = false;
    const oneShotSession = fakeSession();
    acquireRemoteSession(oneShot, ELIGIBLE_POLICY, () => {
      builtOwnSession = true;
      return oneShotSession;
    });

    expect(builtOwnSession).toBe(true);
    expect(remoteSessionRefCountForTest(durable)).toBe(0);
    expect(remoteSessionRefCountForTest(oneShot)).toBe(1);
  });

  it("never hands a revalidating consumer a session built to fail terminal", () => {
    // The inverse ordering: a durable stream adopting the one-shot's session
    // would silently lose auth recovery, so a wake-time expired bearer would
    // brick it instead of redialing.
    const oneShot: RemoteSessionIdentity = {
      ...freshIdentity(),
      authRecovery: "terminal",
    };
    const oneShotSession = fakeSession();
    const view = acquireRemoteSession(
      oneShot,
      ELIGIBLE_POLICY,
      () => oneShotSession,
    );
    view.close();

    const durable: RemoteSessionIdentity = {
      ...oneShot,
      authRecovery: "revalidate",
    };
    let builtOwnSession = false;
    const durableSession = fakeSession();
    acquireRemoteSession(durable, ELIGIBLE_POLICY, () => {
      builtOwnSession = true;
      return durableSession;
    });

    expect(builtOwnSession).toBe(true);
    expect(remoteSessionRefCountForTest(durable)).toBe(1);
  });

  it("keeps the two policies' sessions independent rather than superseding each other", () => {
    // They differ only in policy, not in host identity, so neither is stale:
    // a backgrounded delete must not tear down the warm durable session, and
    // acquiring the durable one must not kill the running delete.
    const durable = freshIdentity();
    const oneShot: RemoteSessionIdentity = {
      ...durable,
      authRecovery: "terminal",
    };
    const durableSession = fakeSession();
    const oneShotSession = fakeSession();

    const durableView = acquireRemoteSession(
      durable,
      ELIGIBLE_POLICY,
      () => durableSession,
    );
    durableView.close();
    acquireRemoteSession(oneShot, ELIGIBLE_POLICY, () => oneShotSession);

    expect(durableSession.closeCalls).toBe(0);
    expect(remoteSessionRefCountForTest(oneShot)).toBe(1);
  });

  it("supersedes a rotated identity ACROSS the policy split, not just within it", () => {
    // The distinction the test above is one half of. Differing in policy alone
    // means "legitimately independent"; differing in PHYSICAL identity means
    // "superseded" whatever the policy, because `hasReadyRemoteSession` matches
    // on hostId across all policies. A ready one-shot session lingering under
    // the old public key is exactly as stale as a durable one would be, and
    // left alone it reports the host Online while the rotated identity dials.
    const oneShot = { ...freshIdentity(), authRecovery: "terminal" as const };
    const staleOneShot = fakeSession();
    staleOneShot.ready = true;
    acquireRemoteSession(oneShot, ELIGIBLE_POLICY, () => staleOneShot).close();
    expect(hasReadyRemoteSession(oneShot.hostId)).toBe(true);

    // The host re-keys, and it is the DURABLE transport that rebuilds first -
    // a different policy from the lingering entry's.
    const rotatedDurable: RemoteSessionIdentity = {
      ...oneShot,
      hostPublicKey: staticKeyHex("pubkey-rotated"),
      hostPqPublicKey: null,
      authRecovery: "revalidate",
    };
    const dialing = fakeSession();
    dialing.ready = false;
    acquireRemoteSession(rotatedDurable, ELIGIBLE_POLICY, () => dialing);

    expect(staleOneShot.closeCalls).toBe(1);
    expect(hasReadyRemoteSession(oneShot.hostId)).toBe(false);
  });

  it("supersedes a rotated RELAY URL across the policy split too", () => {
    // The other physical-identity field, so the rule is pinned as
    // "public key OR relay URL", not just the one the rotation test happens to
    // move.
    const durable = freshIdentity();
    const staleDurable = fakeSession();
    staleDurable.ready = true;
    acquireRemoteSession(durable, ELIGIBLE_POLICY, () => staleDurable).close();

    const movedOneShot: RemoteSessionIdentity = {
      ...durable,
      relayAttachUrl: "wss://relay-moved.invalid/attach",
      authRecovery: "terminal",
    };
    acquireRemoteSession(movedOneShot, ELIGIBLE_POLICY, () => fakeSession());

    expect(staleDurable.closeCalls).toBe(1);
    expect(hasReadyRemoteSession(durable.hostId)).toBe(false);
  });

  it("never warm-adopts a lingering session across an AUTH-CONTEXT change", () => {
    // Sign out and back into the same account inside the linger window. Every
    // other identity field is identical - same user, same host, same key, same
    // relay - so without `authEpoch` this is a warm hit, and the adopted
    // session keeps minting through the PREVIOUS context's released credential
    // lease: it can look alive until its next drop and then never re-attach.
    let builds = 0;
    const firstContext = freshIdentity();
    const firstSession = fakeSession();
    acquireRemoteSession(firstContext, ELIGIBLE_POLICY, () => {
      builds += 1;
      return firstSession;
    }).close();
    expect(builds).toBe(1);

    // Still lingering (not yet torn down) - so a same-epoch re-acquire here
    // WOULD adopt it. That is what makes the assertion below about the epoch
    // and not merely about timing.
    expect(firstSession.closeCalls).toBe(0);

    const secondContext: RemoteSessionIdentity = {
      ...firstContext,
      authEpoch: "lease-2",
    };
    acquireRemoteSession(secondContext, ELIGIBLE_POLICY, () => {
      builds += 1;
      return fakeSession();
    });

    // Ran its OWN factory rather than inheriting the dead context's closures.
    expect(builds).toBe(2);
  });

  it("supersedes a RETIRED auth epoch instead of leaving it to report Online", () => {
    // Partitioning alone is not enough. The retired entry is the same physical
    // identity - same key, same relay - so the "differs only in authRecovery"
    // branch would wave it through as a parallel current entry, and
    // `hasReadyRemoteSession` matches on hostId alone. That reproduces through
    // the auth dimension exactly what supersession fixes for a rotated key: the
    // signed-out session reports the host Online, and passes its scope gate,
    // while the live context is still dialing.
    const retired = freshIdentity();
    const staleSession = fakeSession();
    staleSession.ready = true;
    acquireRemoteSession(retired, ELIGIBLE_POLICY, () => staleSession).close();
    expect(hasReadyRemoteSession(retired.hostId)).toBe(true);

    const signedInAgain: RemoteSessionIdentity = {
      ...retired,
      authEpoch: "lease-2",
    };
    const dialing = fakeSession();
    dialing.ready = false;
    acquireRemoteSession(signedInAgain, ELIGIBLE_POLICY, () => dialing);

    expect(staleSession.closeCalls).toBe(1);
    expect(hasReadyRemoteSession(retired.hostId)).toBe(false);
  });

  it("keys a host session and a pool session identity apart", () => {
    const host = freshIdentity();
    const pool: RemoteSessionIdentity = {
      ...host,
      openAuth: "pool-bearer",
    };
    expect(remoteSessionCacheKey(host)).not.toBe(remoteSessionCacheKey(pool));
  });

  it("supersedes a host session entry when the same host is acquired as a pool one, instead of adopting it", () => {
    // A cache hit would hand a session that opens one way to a consumer that
    // asked for the other, so the new open identity must displace it.
    const stale = freshIdentity();
    const staleSession = fakeSession();
    staleSession.ready = true;
    acquireRemoteSession(stale, ELIGIBLE_POLICY, () => staleSession).close();
    expect(hasReadyRemoteSession(stale.hostId)).toBe(true);

    const pool: RemoteSessionIdentity = {
      ...stale,
      openAuth: "pool-bearer",
    };
    const poolSession = fakeSession();
    poolSession.suite = null;
    poolSession.ready = false;
    let builds = 0;
    acquireRemoteSession(pool, ELIGIBLE_POLICY, () => {
      builds += 1;
      return poolSession;
    });

    expect(builds).toBe(1);
    expect(staleSession.closeCalls).toBe(1);
    expect(hasReadyRemoteSession(stale.hostId)).toBe(false);
  });

  it("marks a HELD host session entry superseded by the pool acquire, closing it at its own release", () => {
    const stale = freshIdentity();
    const staleSession = fakeSession();
    staleSession.ready = true;
    const holder = acquireRemoteSession(
      stale,
      ELIGIBLE_POLICY,
      () => staleSession,
    );

    const pool: RemoteSessionIdentity = {
      ...stale,
      openAuth: "pool-bearer",
    };
    const poolSession = fakeSession();
    poolSession.suite = null;
    acquireRemoteSession(pool, ELIGIBLE_POLICY, () => poolSession);

    // Held, so the sweep leaves it alone, but it no longer answers for the host.
    expect(staleSession.closeCalls).toBe(0);
    expect(hasReadyRemoteSession(stale.hostId)).toBe(false);

    holder.close();
    expect(staleSession.closeCalls).toBe(1);
  });

  it("retireAllRemoteSessions closes a HELD entry outright at the auth boundary - unlike ordinary supersession, which waits for release", () => {
    // Contrast with the neighbour above ("supersedes a RETIRED auth epoch
    // instead of leaving it to report Online"): ordinary supersession
    // (`closeSupersededIdentities`, driven per-acquire) marks a held entry
    // and leaves it to close at the consumer's OWN release. That is a
    // deliberate, UNCHANGED rule, not an inconsistency this test is
    // "fixing" - release-on-let-go presumes the holder's own lifecycle will
    // eventually end the session, and that presumption is sound for an
    // ordinary re-key (a fresh acquire for the new identity already proves
    // someone is live and driving the transition).
    //
    // That presumption does NOT hold at an authorization boundary. An open
    // tab holds its reference indefinitely - there is no lifecycle event
    // that will ever call release on its own - and the relay's client-leg
    // deadline is 60 minutes, so waiting for the holder to let go would keep
    // serving RPCs/streams to an account no longer authorized for up to that
    // long. `retireAllRemoteSessions` is also the sweep the cloud-
    // authorization-loss demotion (`AuthService.demoteVerifiedSessionToUnverified`)
    // now drives: a session losing its verdict retains the live local-plane
    // bearer/`RequestContext` (nothing re-keys the cache), so a held remote
    // session is exactly the open tab this sweep must not leave alive - which
    // is why it force-closes held entries where ordinary supersession does
    // not.
    const lingering = freshIdentity();
    const lingeringSession = fakeSession();
    lingeringSession.ready = true;
    acquireRemoteSession(
      lingering,
      ELIGIBLE_POLICY,
      () => lingeringSession,
    ).close();

    const held = freshIdentity();
    const heldSession = fakeSession();
    heldSession.ready = true;
    const heldView = acquireRemoteSession(
      held,
      ELIGIBLE_POLICY,
      () => heldSession,
    );

    expect(hasReadyRemoteSession(lingering.hostId)).toBe(true);
    expect(hasReadyRemoteSession(held.hostId)).toBe(true);

    retireAllRemoteSessions();

    // Both close IMMEDIATELY: the free entry outright, and - the behaviour
    // this test exists to pin, now widened from the earlier free-only sweep -
    // the held one too, not deferred to its consumer's own release.
    expect(lingeringSession.closeCalls).toBe(1);
    expect(hasReadyRemoteSession(lingering.hostId)).toBe(false);
    expect(heldSession.closeCalls).toBe(1);
    expect(hasReadyRemoteSession(held.hostId)).toBe(false);

    // The holder's later release must still be safe: `release` finds its
    // captured entry displaced from the map (`entriesByKey.get(key) !==
    // entry`) and calls `close()` again there - a second call is fine
    // because the REAL `IRemoteSession.close()` is idempotent ("Idempotent
    // when the session was already closed"), even though this fake
    // double-counts every call it receives. What matters is that release
    // does not throw and does not resurrect the entry.
    expect(() => heldView.close()).not.toThrow();
    expect(heldSession.closeCalls).toBe(2);
  });

  it("retains local-host sessions when cloud-verdict loss retires remote entries", () => {
    const localIdentity: RemoteSessionIdentity = {
      ...freshIdentity(),
      userId: "shared-user",
      openAuth: "local-host",
      localGeneration: "process-one|ws://localhost/stream",
    };
    const remoteIdentity: RemoteSessionIdentity = {
      ...freshIdentity(),
      userId: "shared-user",
    };
    const localSession = fakeSession();
    const remoteSession = fakeSession();
    localSession.ready = true;
    remoteSession.ready = true;
    const localView = acquireRemoteSession(
      localIdentity,
      ELIGIBLE_POLICY,
      () => localSession,
    );
    const remoteView = acquireRemoteSession(
      remoteIdentity,
      ELIGIBLE_POLICY,
      () => remoteSession,
    );

    retireRemoteSessionsOnVerdictLoss();

    expect(remoteSession.closeCalls).toBe(1);
    expect(remoteView.isClosed()).toBe(true);
    expect(localSession.closeCalls).toBe(0);
    expect(localView.isClosed()).toBe(false);

    const retainedLocalView = acquireRemoteSession(
      localIdentity,
      ELIGIBLE_POLICY,
      () => {
        throw new Error("verdict loss rebuilt the local-host carrier");
      },
    );
    expect(retainedLocalView.isClosed()).toBe(false);
    expect(localSession.closeCalls).toBe(0);
    retainedLocalView.close();
    localView.close();
    remoteView.close();
  });

  it("retireAllRemoteSessions leaves a clean cache MISS behind - a re-acquire for the same identity rebuilds via the factory instead of adopting the corpse", () => {
    const identity = freshIdentity();
    let builds = 0;
    const originalSession = fakeSession();
    const firstView = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => {
      builds += 1;
      return originalSession;
    });

    retireAllRemoteSessions();
    expect(originalSession.closeCalls).toBe(1);

    const rebuiltSession = fakeSession();
    const secondView = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => {
      builds += 1;
      return rebuiltSession;
    });

    // The factory ran a SECOND time - a cache hit would never call it again,
    // so this is proof the sweep deleted the entry from the map (rather than
    // leaving a closed corpse for the next acquire to evict lazily) and the
    // new acquire is building fresh, exactly as a signed-back-in consumer
    // needs.
    expect(builds).toBe(2);
    expect(remoteSessionRefCountForTest(identity)).toBe(1);

    firstView.close();
    secondView.close();
    expireLinger();
  });

  it("retireAllRemoteSessions: a late release of the ORIGINAL view (held before the sweep, released after) does not throw and does not touch a successor acquired for the same identity in between", () => {
    const identity = freshIdentity();
    const originalSession = fakeSession();
    const originalView = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      () => originalSession,
    );

    retireAllRemoteSessions();
    expect(originalSession.closeCalls).toBe(1);

    // A successor is acquired for the SAME identity key in between the sweep
    // and the late release - e.g. a re-sign-in, or (as in the auth-loss case
    // this sweep also serves) a fresh transport built for the surviving
    // local-plane context.
    const successorSession = fakeSession();
    const successorView = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      () => successorSession,
    );
    expect(remoteSessionRefCountForTest(identity)).toBe(1);

    // The late release: the ORIGINAL view's close(), called after the sweep
    // already closed its entry AND after a successor now occupies the key.
    // `release` captures its own entry at acquire time and never re-looks-up
    // the key, so this must be a no-op against the successor - not throw, not
    // decrement the successor's refCount, not close the successor's session.
    expect(() => originalView.close()).not.toThrow();

    expect(remoteSessionRefCountForTest(identity)).toBe(1);
    expect(successorSession.closeCalls).toBe(0);

    successorView.close();
    expireLinger();
  });

  it("retireAllRemoteSessions notifies readiness subscribers - delivery coalesced onto a microtask, so it is observable only after a flush", async () => {
    const held = freshIdentity();
    const heldSession = fakeSession();
    heldSession.ready = true;
    const heldView = acquireRemoteSession(
      held,
      ELIGIBLE_POLICY,
      () => heldSession,
    );

    const listener = vi.fn();
    subscribeRemoteSessionReadiness(listener);

    retireAllRemoteSessions();

    // Not yet delivered: `notifyReadinessChanged` schedules via
    // `queueMicrotask` rather than calling listeners synchronously (see
    // `active-remote-sessions-readiness-events.test.ts`'s "delivery mechanics"
    // suite for why - `close()` fires `onClosed` synchronously from inside
    // this module's own mutation paths, so an immediate notify would re-enter
    // the cache mid-sweep).
    expect(listener).not.toHaveBeenCalled();

    await Promise.resolve();

    expect(listener).toHaveBeenCalledTimes(1);

    heldView.close();
  });

  it("drops a session that closed underneath at release instead of lingering the corpse", () => {
    // A session-level fatal closes the shared session in place while a
    // consumer still holds the view. Arming a keep-warm linger on the corpse
    // at release would occupy the key for the window with an entry no acquire
    // can ever adopt - release must treat it like a superseded entry and drop
    // it on the spot.
    const identity = freshIdentity();
    const session = fakeSession();
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);

    session.closedUnderneath = true;
    view.close();

    // Closed at release, not parked behind a linger timer.
    expect(session.closeCalls).toBe(1);
  });

  it("supersedes the previous USER's session for the same host", () => {
    // The user dimension of the same retirement. This process has one
    // signed-in user at a time, so an entry under another userId is always a
    // sign-in that has since ended - and `hasReadyRemoteSession` matches on
    // hostId across users, so left current it would report the host Online
    // off the signed-out user's connection while the new user is still
    // dialing. Both identities deliberately hold the SAME epoch label, same
    // key, same relay: every equality in the parallel-entry guard holds
    // except the user, so this passes only if the user mismatch alone
    // retires the entry - the verdict must not ride on the epoch label.
    const previousUser: RemoteSessionIdentity = {
      ...freshIdentity(),
      authEpoch: "lease-shared",
    };
    const staleSession = fakeSession();
    staleSession.ready = true;
    acquireRemoteSession(
      previousUser,
      ELIGIBLE_POLICY,
      () => staleSession,
    ).close();
    expect(hasReadyRemoteSession(previousUser.hostId)).toBe(true);

    const nextUser: RemoteSessionIdentity = {
      ...previousUser,
      userId: "user-2",
    };
    const dialing = fakeSession();
    dialing.ready = false;
    acquireRemoteSession(nextUser, ELIGIBLE_POLICY, () => dialing);

    expect(staleSession.closeCalls).toBe(1);
    expect(hasReadyRemoteSession(previousUser.hostId)).toBe(false);
  });

  it("keeps the one-shot/durable split parallel WITHIN one auth epoch", () => {
    // The counterpart, so the epoch check reads as a narrowing rather than a
    // blanket "any key difference supersedes": two entries that differ only in
    // `authRecovery` under the SAME context are both current and neither may
    // close the other.
    const durable = freshIdentity();
    const durableSession = fakeSession();
    durableSession.ready = true;
    acquireRemoteSession(
      durable,
      ELIGIBLE_POLICY,
      () => durableSession,
    ).close();

    const oneShot: RemoteSessionIdentity = {
      ...durable,
      authRecovery: "terminal",
    };
    acquireRemoteSession(oneShot, ELIGIBLE_POLICY, () => fakeSession());

    expect(durableSession.closeCalls).toBe(0);
    expect(hasReadyRemoteSession(durable.hostId)).toBe(true);
  });

  it("still shares one connection across a token refresh within a context", () => {
    // The other half of the rule, and the reason the epoch is keyed on the
    // bearer SOURCE rather than the token: a same-user refresh rotates the
    // lease in place and emits no new context, so the epoch is unchanged and
    // the connection must keep being shared. Keying on the token would make
    // every refresh silently re-dial.
    let builds = 0;
    const identity = freshIdentity();
    const shared = fakeSession();
    const first = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => {
      builds += 1;
      return shared;
    });
    const second = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => {
      builds += 1;
      return fakeSession();
    });

    expect(builds).toBe(1);
    first.close();
    second.close();
  });
});

describe("the sign-out sweeps and a displaced, still-held entry", () => {
  /** Route A, then route B, then A again: the first A is held but uncached. */
  function displaceHeldEntry() {
    const routeA = freshIdentity();
    const sessions: FakeSession[] = [];
    const acquire = (identity: RemoteSessionIdentity) =>
      acquireRemoteSession(identity, ELIGIBLE_POLICY, () => {
        const session = fakeSession();
        sessions.push(session);
        return session;
      });
    acquire(routeA);
    acquire({ ...routeA, relayAttachUrl: `${routeA.relayAttachUrl}-b` });
    acquire(routeA);
    const [displaced] = sessions;
    if (displaced === undefined || sessions.length !== 3) {
      throw new Error("expected three entries, the first one displaced");
    }
    expect(displaced.closeCalls).toBe(0);
    return { displaced, userId: routeA.userId, hostId: routeA.hostId };
  }

  it.each([
    { sweep: "retireAllRemoteSessions", retire: retireAllRemoteSessions },
    {
      sweep: "retireRemoteSessionsExcept(null)",
      retire: () => retireRemoteSessionsExcept(null),
    },
  ])("$sweep closes it", ({ retire }) => {
    const { displaced } = displaceHeldEntry();

    retire();

    expect(displaced.closeCalls).toBe(1);
  });

  it("keeps it for its own user and closes and names it for any other", () => {
    retireAllRemoteSessions();
    const { displaced, userId, hostId } = displaceHeldEntry();

    expect(retireRemoteSessionsExcept(userId)).toEqual([]);
    expect(displaced.closeCalls).toBe(0);

    // One host id per retired entry: both cached routes and the displaced one.
    expect(retireRemoteSessionsExcept("user-someone-else")).toEqual([
      hostId,
      hostId,
      hostId,
    ]);
    expect(displaced.closeCalls).toBe(1);
  });
});

describe("isSilentFor on acquired views", () => {
  it("answers false on a released view even when the session would report silent", () => {
    const identity = freshIdentity();
    const session = fakeSession();
    session.silentFor = true;
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);

    expect(view.isSilentFor(20_000)).toBe(true);
    view.close();
    expect(view.isSilentFor(20_000)).toBe(false);
    expireLinger();
  });
});

describe("wake ownership", () => {
  it("forwards a wake while the consumer still holds its reference", () => {
    const identity = freshIdentity();
    const session = fakeSession();
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);

    view.wake("app-resumed", null);

    expect(session.wakeReasons).toEqual(["app-resumed"]);
    view.close();
  });

  it("forwards a forced reconnect while held, and refuses it once released", () => {
    const identity = freshIdentity();
    const session = fakeSession();
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);

    view.forceReconnect("user-retry");
    expect(session.wakeReasons).toEqual(["forced:user-retry"]);

    view.close();
    // A forced redial is strictly MORE session activity than an accelerated
    // one, so the stale-callback guard binds it at least as hard.
    view.forceReconnect("user-retry");
    expect(session.wakeReasons).toEqual(["forced:user-retry"]);
    expireLinger();
  });
});

describe("wakeHeldRemoteSessions", () => {
  it("wakes every held entry exactly once", () => {
    const firstIdentity = freshIdentity();
    const secondIdentity = freshIdentity();
    const first = fakeSession();
    const second = fakeSession();
    const firstView = acquireRemoteSession(
      firstIdentity,
      ELIGIBLE_POLICY,
      () => first,
    );
    const secondView = acquireRemoteSession(
      secondIdentity,
      ELIGIBLE_POLICY,
      () => second,
    );
    // A second consumer of the SAME session must not double its wake: the
    // sweep walks cache entries, not consumers, which is what lets any number
    // of React consumers share one physical session safely.
    const firstAgain = acquireRemoteSession(
      firstIdentity,
      ELIGIBLE_POLICY,
      () => first,
    );

    wakeHeldRemoteSessions("app-resumed", {
      probeFirst: true,
      wakeProbe: null,
    });

    expect(first.wakeReasons).toEqual(["app-resumed"]);
    expect(second.wakeReasons).toEqual(["app-resumed"]);
    firstView.close();
    firstAgain.close();
    secondView.close();
    expireLinger();
  });

  it("routes a forced sweep to forceReconnect instead of the probe-first wake", () => {
    const identity = freshIdentity();
    const session = fakeSession();
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);

    // The long-background resume: the caller's verdict is that no socket
    // survived, so every held session drops and redials rather than probing.
    wakeHeldRemoteSessions("wake-resume", {
      probeFirst: false,
      wakeProbe: null,
    });

    expect(session.wakeReasons).toEqual(["forced:wake-resume"]);
    view.close();
    expireLinger();
  });

  it("carries the caller's exact probe tuning through the sweep", () => {
    const identity = freshIdentity();
    const session = fakeSession();
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);

    // The brief-mobile-resume verdict: short deadline, immediate redial on
    // failure. A sweep that dropped `wakeProbe` on the floor would still
    // wake - and every session would silently probe on the desktop deadline.
    wakeHeldRemoteSessions("wake-resume", {
      probeFirst: true,
      wakeProbe: { timeoutMs: 3_000, immediateRedialOnFailure: true },
    });

    expect(session.wakeReasons).toEqual(["wake-resume"]);
    expect(session.wakeProbes).toEqual([
      { timeoutMs: 3_000, immediateRedialOnFailure: true },
    ]);
    view.close();
    expireLinger();
  });

  it("never touches a replay-unsafe entry - neither probing nor forcing it", () => {
    const unsafeIdentity: RemoteSessionIdentity = {
      ...freshIdentity(),
      // The one-shot transport's shape: terminal auth, side-effecting stream.
      authRecovery: "terminal",
    };
    const eligibleIdentity = freshIdentity();
    const unsafe = fakeSession();
    const eligible = fakeSession();
    const unsafeView = acquireRemoteSession(
      unsafeIdentity,
      { proactiveWakeEligible: false },
      () => unsafe,
    );
    const eligibleView = acquireRemoteSession(
      eligibleIdentity,
      ELIGIBLE_POLICY,
      () => eligible,
    );

    // A forced drop of a healthy mux would retain and REPLAY the one-shot's
    // destructive subscribe at the next openAck (`worktree.deleteBatchByPath`
    // re-running its teardown), and even a probe only manufactures the loss
    // that triggers the same replay. Both modes must skip it - while the
    // eligible entry beside it proves the sweep itself ran.
    wakeHeldRemoteSessions("wake-resume", {
      probeFirst: false,
      wakeProbe: null,
    });
    wakeHeldRemoteSessions("wake-resume", {
      probeFirst: true,
      wakeProbe: { timeoutMs: 3_000, immediateRedialOnFailure: true },
    });

    expect(unsafe.wakeReasons).toEqual([]);
    expect(eligible.wakeReasons).toEqual(["forced:wake-resume", "wake-resume"]);

    unsafeView.close();
    eligibleView.close();
    expireLinger();
  });

  it("skips a zero-reference entry inside its keep-warm linger", () => {
    const identity = freshIdentity();
    const session = fakeSession();
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);
    view.close();

    // Still cached and still connected, but nobody holds it. Keep-warm exists
    // so a prompt re-acquire is free, not so an abandoned session redials on
    // wakes no consumer asked for - the adopter brings its own wake.
    wakeHeldRemoteSessions("app-resumed", {
      probeFirst: true,
      wakeProbe: null,
    });

    expect(session.wakeReasons).toEqual([]);
    expireLinger();
  });

  it("skips superseded and closed entries", () => {
    const supersededIdentity = freshIdentity();
    const closedIdentity = freshIdentity();
    const superseded = fakeSession();
    const closed = fakeSession();
    const supersededView = acquireRemoteSession(
      supersededIdentity,
      ELIGIBLE_POLICY,
      () => superseded,
    );
    const successor = acquireRemoteSession(
      { ...supersededIdentity, hostPublicKey: staticKeyHex("rotated") },
      ELIGIBLE_POLICY,
      fakeSession,
    );
    const closedView = acquireRemoteSession(
      closedIdentity,
      ELIGIBLE_POLICY,
      () => closed,
    );
    closed.closedUnderneath = true;

    wakeHeldRemoteSessions("app-resumed", {
      probeFirst: true,
      wakeProbe: null,
    });

    expect(superseded.wakeReasons).toEqual([]);
    expect(closed.wakeReasons).toEqual([]);
    supersededView.close();
    successor.close();
    closedView.close();
    expireLinger();
  });
});

describe("RemoteStreamClient reconnectAll routing", () => {
  it("never reports a closed reason, even once the session has gone terminal", () => {
    const session = fakeSession();
    const client = new RemoteStreamClient(session);
    expect(client.getClosedReason()).toBeNull();

    session.fatalCode = "TERMINAL_TEST_FATAL";
    session.closedUnderneath = true;
    expect(client.isClosed()).toBe(true);
    expect(client.getClosedReason()).toBeNull();
  });

  it("routes probeFirst:false to forceReconnect and probeFirst:true to wake, never both", () => {
    const session = fakeSession();
    const client = new RemoteStreamClient(session);

    // The Retry-now path. Reverting the wrapper to always-wake leaves every
    // lower-level force test green - only this direct pin catches it.
    client.reconnectAll("user-retry", { probeFirst: false, wakeProbe: null });
    expect(session.wakeReasons).toEqual(["forced:user-retry"]);

    client.reconnectAll("wake-resume", {
      probeFirst: true,
      wakeProbe: { timeoutMs: 3_000, immediateRedialOnFailure: true },
    });
    expect(session.wakeReasons).toEqual(["forced:user-retry", "wake-resume"]);
    expect(session.wakeProbes).toEqual([
      null,
      { timeoutMs: 3_000, immediateRedialOnFailure: true },
    ]);
  });
});

// A real 32-byte S, so the process-held key state (keyed by decoded S) applies.
const NEGOTIATED_S_HEX = "cd".repeat(32);

describe("negotiated suite and key observation (rule 4)", () => {
  afterEach(() => {
    clearHostKeyPinStore();
    retireAllRemoteSessions();
  });

  function keyedIdentity(): RemoteSessionIdentity {
    return {
      ...freshIdentity(),
      hostPublicKey: NEGOTIATED_S_HEX,
      hostPqPublicKey: pqKeyWire("negotiated-suite"),
    };
  }

  it("a ready session whose negotiated suite does not match its keyed identity is neither ready nor reusable; the matching suite is both", () => {
    const identity = keyedIdentity();
    const session = fakeSession();
    session.ready = true;
    session.suite = NOISE_SUITE_V1;
    const createSession = vi.fn().mockReturnValue(session);
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, createSession);

    expect(view.isReady()).toBe(false);
    expect(hasReadyRemoteSession(identity.hostId)).toBe(false);

    session.suite = NOISE_SUITE_V2;
    expect(view.isReady()).toBe(true);
    expect(hasReadyRemoteSession(identity.hostId)).toBe(true);

    view.close();
    expireLinger();
  });

  it("a pool-bearer session has no Noise suite and stays ready and reusable", () => {
    const identity: RemoteSessionIdentity = {
      ...freshIdentity(),
      openAuth: "pool-bearer",
      hostPqPublicKey: null,
    };
    const session = fakeSession();
    session.ready = true;
    session.suite = null;
    const createSession = vi.fn().mockReturnValue(session);
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, createSession);
    const again = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );

    expect(view.isReady()).toBe(true);
    expect(hasReadyRemoteSession(identity.hostId)).toBe(true);
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(session.closeCalls).toBe(0);

    view.close();
    again.close();
    expireLinger();
  });

  it("evicting a session of the wrong suite does not orphan a replacement a close listener acquires re-entrantly", () => {
    const identity = keyedIdentity();
    const stale = fakeSession();
    stale.suite = NOISE_SUITE_V1;
    stale.ready = true;
    const replacement = fakeSession();
    replacement.suite = NOISE_SUITE_V2;
    replacement.ready = true;
    const createSession = vi
      .fn()
      .mockReturnValueOnce(stale)
      .mockReturnValueOnce(replacement);
    const first = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );
    const staleClose = stale.close;
    const reentrant: Array<
      IRemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>
    > = [];
    stale.close = () => {
      staleClose();
      reentrant.push(
        acquireRemoteSession({ ...identity }, ELIGIBLE_POLICY, createSession),
      );
    };

    const second = acquireRemoteSession(
      identity,
      ELIGIBLE_POLICY,
      createSession,
    );

    expect(stale.closeCalls).toBe(1);
    expect(createSession).toHaveBeenCalledTimes(2);
    expect(replacement.closeCalls).toBe(0);
    expect(remoteSessionRefCountForTest(identity)).toBe(2);

    first.close();
    second.close();
    for (const view of reentrant) view.close();
    expireLinger();
  });

  it("shares one pending keyed handshake and becomes ready only on suite 2", () => {
    const identity = keyedIdentity();
    const pending = fakeSession();
    const create = vi.fn().mockReturnValue(pending);
    const first = acquireRemoteSession(identity, ELIGIBLE_POLICY, create);
    const second = acquireRemoteSession(identity, ELIGIBLE_POLICY, create);
    expect(create).toHaveBeenCalledTimes(1);
    expect(first.isReady()).toBe(false);
    expect(second.isReady()).toBe(false);
    pending.suite = NOISE_SUITE_V2;
    pending.ready = true;
    expect(first.isReady()).toBe(true);
    expect(second.isReady()).toBe(true);
    first.close();
    second.close();
  });

  it("never reuses a ready keyed session with a null suite", () => {
    const identity = keyedIdentity();
    const stale = fakeSession();
    stale.ready = true;
    stale.suite = null;
    const replacement = fakeSession();
    const create = vi
      .fn()
      .mockReturnValueOnce(stale)
      .mockReturnValueOnce(replacement);
    const first = acquireRemoteSession(identity, ELIGIBLE_POLICY, create);
    expect(first.isReady()).toBe(false);
    const second = acquireRemoteSession(identity, ELIGIBLE_POLICY, create);
    expect(stale.closeCalls).toBe(1);
    expect(create).toHaveBeenCalledTimes(2);
    first.close();
    second.close();
  });

  it.each([NOISE_SUITE_V1, null] as const)(
    "retires a keyed session that reaches ready with suite %s",
    async (suite) => {
      const identity = keyedIdentity();
      const pending = fakeSession();
      const view = acquireRemoteSession(
        identity,
        ELIGIBLE_POLICY,
        () => pending,
      );
      pending.suite = suite;
      pending.ready = true;
      pending.emitAvailabilityRecovered();
      expect(pending.closeCalls).toBe(1);
      expect(view.isReady()).toBe(false);
      await expect(
        view.sendUnary(
          "m" as never,
          {} as never,
          null,
          null,
          null,
          1000,
          false,
          null,
        ),
      ).rejects.toThrow();
      expect(pending.sendUnary).not.toHaveBeenCalled();
      view.close();
    },
  );

  it("creates one shared replacement after a pending session closes", async () => {
    const identity = keyedIdentity();
    const pending = fakeSession();
    const replacement = fakeSession();
    const create = vi
      .fn()
      .mockReturnValueOnce(pending)
      .mockReturnValueOnce(replacement);
    const first = acquireRemoteSession(identity, ELIGIBLE_POLICY, create);
    pending.closedUnderneath = true;
    const [second, third] = await Promise.all([
      Promise.resolve().then(() =>
        acquireRemoteSession(identity, ELIGIBLE_POLICY, create),
      ),
      Promise.resolve().then(() =>
        acquireRemoteSession(identity, ELIGIBLE_POLICY, create),
      ),
    ]);
    expect(create).toHaveBeenCalledTimes(2);
    expect(second.isReady()).toBe(false);
    expect(third.isReady()).toBe(false);
    first.close();
    second.close();
    third.close();
  });

  it("learning K for a held keyless session retires it with no successor acquired: it closes, and its late results and new stream work are fenced", async () => {
    const keyless: RemoteSessionIdentity = {
      ...freshIdentity(),
      hostPublicKey: NEGOTIATED_S_HEX,
      hostPqPublicKey: null,
    };
    const session = fakeSession();
    const pending = deferredResponse();
    session.sendUnary = vi.fn(() => pending.promise as never);
    const createSession = vi.fn().mockReturnValue(session);
    const view = acquireRemoteSession(keyless, ELIGIBLE_POLICY, createSession);
    const inFlight = view.sendUnary(
      "m" as never,
      {} as never,
      null,
      null,
      null,
      undefined,
      false,
      null,
    );
    const outcome = inFlight.then(
      () => "resolved",
      () => "rejected",
    );

    expect(
      acceptHostPqKeyForDial(
        keyless.hostId,
        keyless.hostPublicKey,
        pqKeyWire("observed"),
      ),
    ).toBe(true);

    expect(session.closeCalls).toBe(1);
    pending.resolve({});
    expect(await outcome).toBe("rejected");

    const sendsBefore = vi.mocked(session.sendUnary).mock.calls.length;
    await expect(
      view.sendUnary(
        "m" as never,
        {} as never,
        null,
        null,
        null,
        undefined,
        false,
        null,
      ),
    ).rejects.toThrow();
    expect(vi.mocked(session.sendUnary).mock.calls.length).toBe(sendsBefore);
    view.subscribe("s" as never, {} as never);
    expect(vi.mocked(session.subscribe)).not.toHaveBeenCalled();

    view.close();
  });

  it("retiring keyless siblings on key observation survives a close that throws: every sibling closes, nothing escapes, and a successor a close listener acquires is kept", () => {
    const keyed = pqKeyWire("negotiated-suite-sibling");
    const base: RemoteSessionIdentity = {
      ...freshIdentity(),
      hostPublicKey: NEGOTIATED_S_HEX,
      hostPqPublicKey: null,
    };
    const siblingIdentity: RemoteSessionIdentity = {
      ...base,
      authRecovery: "terminal",
    };
    const first = fakeSession();
    const second = fakeSession();
    const successor = fakeSession();
    successor.suite = NOISE_SUITE_V2;
    const createSession = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second)
      .mockReturnValueOnce(successor);
    const firstView = acquireRemoteSession(
      base,
      ELIGIBLE_POLICY,
      createSession,
    );
    const secondView = acquireRemoteSession(
      siblingIdentity,
      ELIGIBLE_POLICY,
      createSession,
    );
    const successorViews: Array<
      IRemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>
    > = [];
    const firstClose = first.close;
    first.close = () => {
      firstClose();
      if (first.closeCalls > 1) return;
      successorViews.push(
        acquireRemoteSession(
          { ...base, hostPqPublicKey: keyed },
          ELIGIBLE_POLICY,
          createSession,
        ),
      );
      throw new Error("a status listener threw");
    };
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(() =>
      acceptHostPqKeyForDial(base.hostId, NEGOTIATED_S_HEX, keyed),
    ).not.toThrow();

    expect(first.closeCalls).toBe(1);
    expect(second.closeCalls).toBe(1);
    expect(successor.closeCalls).toBe(0);
    expect(
      remoteSessionRefCountForTest({ ...base, hostPqPublicKey: keyed }),
    ).toBe(1);

    firstView.close();
    secondView.close();
    for (const view of successorViews) view.close();
    expireLinger();
  });

  it("observing K under another spelling of the same S retires the keyless session, and leaves a pool-bearer session of that host alone", () => {
    const hostId = freshIdentity().hostId;
    const s32 = Uint8Array.from({ length: 32 }, (_, index) => 0x40 + index);
    const sHex = Array.from(s32, (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const sBase64 = Buffer.from(s32).toString("base64");
    const keyless: RemoteSessionIdentity = {
      ...freshIdentity(),
      hostId,
      hostPublicKey: sHex,
      hostPqPublicKey: null,
    };
    const pool: RemoteSessionIdentity = {
      ...keyless,
      openAuth: "pool-bearer",
    };
    const keylessSession = fakeSession();
    const poolSession = fakeSession();
    poolSession.suite = null;
    const createSession = vi
      .fn()
      .mockReturnValueOnce(keylessSession)
      .mockReturnValueOnce(poolSession);
    const keylessView = acquireRemoteSession(
      keyless,
      ELIGIBLE_POLICY,
      createSession,
    );
    const poolView = acquireRemoteSession(pool, ELIGIBLE_POLICY, createSession);

    expect(acceptHostPqKeyForDial(hostId, sBase64, pqKeyWire("spelling"))).toBe(
      true,
    );

    expect(keylessSession.closeCalls).toBe(1);
    expect(poolSession.closeCalls).toBe(0);

    keylessView.close();
    poolView.close();
    expireLinger();
  });

  it("evicting a wrong-suite session survives a throwing close, with a synchronous reacquire kept", () => {
    const keyed: RemoteSessionIdentity = {
      ...freshIdentity(),
      hostPublicKey: NEGOTIATED_S_HEX,
      hostPqPublicKey: pqKeyWire("changed-k-before"),
    };
    const stale = fakeSession();
    stale.suite = NOISE_SUITE_V1;
    stale.ready = true;
    const replacement = fakeSession();
    replacement.suite = NOISE_SUITE_V2;
    replacement.ready = true;
    const createSession = vi
      .fn()
      .mockReturnValueOnce(stale)
      .mockReturnValueOnce(replacement);
    const held = acquireRemoteSession(keyed, ELIGIBLE_POLICY, createSession);
    const staleClose = stale.close;
    const reacquired: Array<
      IRemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>
    > = [];
    stale.close = () => {
      staleClose();
      if (stale.closeCalls > 1) return;
      reacquired.push(
        acquireRemoteSession({ ...keyed }, ELIGIBLE_POLICY, createSession),
      );
      throw new Error("a status listener threw");
    };
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const views: Array<
      IRemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>
    > = [];
    expect(() => {
      views.push(acquireRemoteSession(keyed, ELIGIBLE_POLICY, createSession));
    }).not.toThrow();

    expect(stale.closeCalls).toBe(1);
    expect(replacement.closeCalls).toBe(0);
    expect(createSession).toHaveBeenCalledTimes(2);
    expect(remoteSessionRefCountForTest(keyed)).toBe(2);

    held.close();
    for (const view of views) view.close();
    for (const entry of reacquired) entry.close();
    expireLinger();
  });

  it("an acquire with no K for a host whose K is held is refused and retires nothing: the keyed session stays open and keeps delegating", async () => {
    const keyed: RemoteSessionIdentity = {
      ...freshIdentity(),
      hostPublicKey: NEGOTIATED_S_HEX,
      hostPqPublicKey: pqKeyWire("missing-successor-k"),
    };
    const session = fakeSession();
    session.suite = NOISE_SUITE_V2;
    const createSession = vi.fn().mockReturnValue(session);
    const view = acquireRemoteSession(keyed, ELIGIBLE_POLICY, createSession);

    expect(() =>
      acquireRemoteSession(
        { ...keyed, hostPqPublicKey: null },
        ELIGIBLE_POLICY,
        createSession,
      ),
    ).toThrow();

    expect(createSession).toHaveBeenCalledTimes(1);
    expect(session.closeCalls).toBe(0);
    await view.sendUnary(
      "m" as never,
      {} as never,
      null,
      null,
      null,
      undefined,
      false,
      null,
    );
    expect(vi.mocked(session.sendUnary)).toHaveBeenCalledTimes(1);

    view.close();
    expireLinger();
  });

  it("a session a close listener acquires for the retiring key's host, now keyed, is a new entry the retirement leaves open", () => {
    const keyless: RemoteSessionIdentity = {
      ...freshIdentity(),
      hostPublicKey: NEGOTIATED_S_HEX,
      hostPqPublicKey: null,
    };
    const learned = pqKeyWire("reentrant-new-entry");
    const keyed: RemoteSessionIdentity = {
      ...keyless,
      hostPqPublicKey: learned,
    };
    const old = fakeSession();
    const fresh = fakeSession();
    fresh.suite = NOISE_SUITE_V2;
    const createSession = vi
      .fn()
      .mockReturnValueOnce(old)
      .mockReturnValueOnce(fresh);
    const view = acquireRemoteSession(keyless, ELIGIBLE_POLICY, createSession);
    const oldClose = old.close;
    const reacquired: Array<
      IRemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>
    > = [];
    old.close = () => {
      oldClose();
      if (old.closeCalls > 1) return;
      reacquired.push(
        acquireRemoteSession({ ...keyed }, ELIGIBLE_POLICY, createSession),
      );
    };

    acceptHostPqKeyForDial(keyless.hostId, NEGOTIATED_S_HEX, learned);

    expect(old.closeCalls).toBe(1);
    expect(fresh.closeCalls).toBe(0);
    expect(remoteSessionRefCountForTest(keyed)).toBe(1);

    view.close();
    for (const entry of reacquired) entry.close();
    expireLinger();
  });

  it("compares the admitted S, not its spelling: two spellings of one S share a cache key and one session, and neither supersedes the other", () => {
    const s32 = Uint8Array.from({ length: 32 }, (_, index) => 0x10 + index);
    const sHex = Array.from(s32, (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const base: RemoteSessionIdentity = {
      ...freshIdentity(),
      hostPublicKey: sHex,
      hostPqPublicKey: null,
    };
    const respelled: RemoteSessionIdentity = {
      ...base,
      hostPublicKey: Buffer.from(s32).toString("base64"),
    };
    const session = fakeSession();
    const createSession = vi.fn().mockReturnValue(session);

    expect(remoteSessionCacheKey(respelled)).toBe(remoteSessionCacheKey(base));
    const first = acquireRemoteSession(base, ELIGIBLE_POLICY, createSession);
    const second = acquireRemoteSession(
      respelled,
      ELIGIBLE_POLICY,
      createSession,
    );

    expect(createSession).toHaveBeenCalledTimes(1);
    expect(session.closeCalls).toBe(0);
    expect(remoteSessionRefCountForTest(base)).toBe(2);

    first.close();
    second.close();
    expireLinger();
  });

  it("late work on a key-retired view fails with the existing closed-session errors: not-sent before dispatch, possibly dispatched when in flight, and an already-closed stream", async () => {
    const keyless: RemoteSessionIdentity = {
      ...freshIdentity(),
      hostPublicKey: staticKeyHex("retired-copy"),
      hostPqPublicKey: null,
    };
    const session = fakeSession();
    const pending = deferredResponse();
    session.sendUnary = vi.fn(() => pending.promise as never);
    const createSession = vi.fn().mockReturnValue(session);
    const view = acquireRemoteSession(keyless, ELIGIBLE_POLICY, createSession);
    const inFlight = view
      .sendUnary(
        "m" as never,
        {} as never,
        null,
        null,
        null,
        undefined,
        false,
        null,
      )
      .then(
        () => null,
        (error: unknown) => error,
      );

    acceptHostPqKeyForDial(
      keyless.hostId,
      keyless.hostPublicKey,
      pqKeyWire("retired-copy"),
    );
    pending.resolve({ ok: true });
    const afterDispatch = await inFlight;
    const beforeDispatch = await view
      .sendUnary(
        "m" as never,
        {} as never,
        null,
        null,
        null,
        undefined,
        false,
        null,
      )
      .then(
        () => null,
        (error: unknown) => error,
      );
    const stream = view.subscribe("s" as never, {} as never);
    const closes: StreamCloseReason[] = [];
    const statuses: string[] = [];
    const closeNotified = new Promise<void>((resolve) => {
      stream.onStatusChange((status, reason) => {
        statuses.push(status);
        if (reason !== null) closes.push(reason);
        resolve();
      });
    });
    await closeNotified;

    expect(afterDispatch).toBeInstanceOf(HostTransportFailureError);
    expect(afterDispatch).toMatchObject({
      message: "Remote session is closed",
    });
    // Public classification only: a failure with no fatal details and no
    // not-sent mark is read as possibly dispatched. The not-sent mark itself
    // is independent and absent here, while it is present before dispatch.
    expect(mayHaveReachedHost(afterDispatch)).toBe(true);
    expect(
      afterDispatch instanceof HostTransportFailureError &&
        wasRequestNotSent(afterDispatch),
    ).toBe(false);
    expect(beforeDispatch).toBeInstanceOf(HostTransportFailureError);
    expect(beforeDispatch).toMatchObject({
      message: "Remote session is closed",
    });
    expect(mayHaveReachedHost(beforeDispatch)).toBe(false);
    expect(
      beforeDispatch instanceof HostTransportFailureError &&
        wasRequestNotSent(beforeDispatch),
    ).toBe(true);
    expect(closes).toHaveLength(1);
    expect(statuses).toEqual(["closed"]);
    expect(closes[0]).toMatchObject({
      kind: "fatalError",
      details: {
        code: "CLIENT_CLOSED",
        reason: "stream client was already closed (unknown)",
      },
    });

    view.close();
  });

  it("ordinary auth-epoch supersession of a held session still delegates and keeps an in-flight unary's outcome", async () => {
    const first: RemoteSessionIdentity = {
      ...freshIdentity(),
      hostPublicKey: NEGOTIATED_S_HEX,
      hostPqPublicKey: null,
    };
    const next: RemoteSessionIdentity = { ...first, authEpoch: "lease-2" };
    const session = fakeSession();
    const pending = deferredResponse();
    session.sendUnary = vi.fn(() => pending.promise as never);
    const live = createInertStreamSession("held");
    session.subscribe = vi.fn(() => live);
    const createSession = vi
      .fn()
      .mockReturnValueOnce(session)
      .mockReturnValueOnce(fakeSession());
    const view = acquireRemoteSession(first, ELIGIBLE_POLICY, createSession);
    const inFlight = view.sendUnary(
      "m" as never,
      {} as never,
      null,
      null,
      null,
      undefined,
      false,
      null,
    );

    const successor = acquireRemoteSession(
      next,
      ELIGIBLE_POLICY,
      createSession,
    );
    expect(createSession).toHaveBeenCalledTimes(2);
    expect(session.closeCalls).toBe(0);

    pending.resolve({ ok: true });
    await expect(inFlight).resolves.toEqual({ ok: true });
    expect(view.subscribe("s" as never, {} as never)).toBe(live);
    await expect(
      view.sendUnary(
        "m" as never,
        {} as never,
        null,
        null,
        null,
        undefined,
        false,
        null,
      ),
    ).resolves.toEqual({ ok: true });
    expect(vi.mocked(session.sendUnary)).toHaveBeenCalledTimes(2);

    view.close();
    successor.close();
    expireLinger();
  });
});

describe("a keyless sibling retired when K is learned", () => {
  it("has its keep-warm linger cleared before the first close listener re-enters", () => {
    const keyless = freshIdentity();
    const keyed: RemoteSessionIdentity = {
      ...keyless,
      hostPqPublicKey: pqKeyWire("retired-lingering-sibling"),
    };
    const first = fakeSession();
    const lingering = fakeSession();
    const successor = fakeSession();
    successor.suite = NOISE_SUITE_V2;
    const firstView = acquireRemoteSession(
      { ...keyless, authRecovery: "terminal" },
      ELIGIBLE_POLICY,
      () => first,
    );
    const lingeringView = acquireRemoteSession(
      keyless,
      ELIGIBLE_POLICY,
      () => lingering,
    );
    const beforeLinger = vi.getTimerCount();
    lingeringView.close();
    expect(vi.getTimerCount()).toBe(beforeLinger + 1);

    const closeState = vi.fn();
    const successorViews: Array<
      IRemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>
    > = [];
    const unsubscribe = first.onClosed(() => {
      closeState(vi.getTimerCount(), lingering.closeCalls);
      successorViews.push(
        acquireRemoteSession(keyed, ELIGIBLE_POLICY, () => successor),
      );
    });
    const closeFirst = first.close;
    first.close = () => {
      closeFirst();
      first.emitClosed();
    };

    expect(
      acceptHostPqKeyForDial(
        keyless.hostId,
        Buffer.from(keyless.hostPublicKey, "hex").toString("base64"),
        keyed.hostPqPublicKey,
      ),
    ).toBe(true);
    unsubscribe();

    // Its timer was gone before anything closed, so the listener that
    // re-entered saw neither a pending linger nor a closed sibling.
    expect(closeState).toHaveBeenCalledExactlyOnceWith(beforeLinger, 0);
    expect(first.closeCalls).toBe(1);
    expect(lingering.closeCalls).toBe(1);
    expect(remoteSessionRefCountForTest(keyed)).toBe(1);
    expireLinger();
    expect(successor.closeCalls).toBe(0);
    expect(lingering.closeCalls).toBe(1);

    firstView.close();
    for (const view of successorViews) view.close();
    expireLinger();
  });
});

describe("an acquire whose own sweep learns a K that retires it", () => {
  it("returns a closed view that sends nothing and releases cleanly, beside the keyed session", async () => {
    const timersAtStart = vi.getTimerCount();
    const keyless: RemoteSessionIdentity = {
      ...freshIdentity(),
      hostPublicKey: NEGOTIATED_S_HEX,
      hostPqPublicKey: null,
      authEpoch: "lease-1",
    };
    const next: RemoteSessionIdentity = { ...keyless, authEpoch: "lease-2" };
    const keyed: RemoteSessionIdentity = {
      ...next,
      hostPqPublicKey: pqKeyWire("retired-in-its-own-sweep"),
    };
    // A lingering keyless session whose close listener acquires the same
    // host with its first K: the sweep of `next` runs it.
    const old = fakeSession();
    const closeOld = old.close;
    old.close = () => {
      closeOld();
      old.emitClosed();
    };
    acquireRemoteSession(keyless, ELIGIBLE_POLICY, () => old).close();
    const keyedSession = fakeSession();
    keyedSession.suite = NOISE_SUITE_V2;
    const keyedViews: IRemoteSession<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >[] = [];
    let acquiring = false;
    old.onClosed(() => {
      if (acquiring) return;
      acquiring = true;
      keyedViews.push(
        acquireRemoteSession(keyed, ELIGIBLE_POLICY, () => keyedSession),
      );
    });
    const lostSession = fakeSession();

    const view = acquireRemoteSession(next, ELIGIBLE_POLICY, () => lostSession);

    // Retired before it was returned: closed, and it sends nothing.
    expect(view.isClosed()).toBe(true);
    expect(view.terminalFatal()).toBeNull();
    view.start();
    expect(vi.mocked(lostSession.start)).not.toHaveBeenCalled();
    const sent: unknown = await view
      .sendUnary(
        "m" as never,
        {} as never,
        null,
        null,
        null,
        undefined,
        false,
        null,
      )
      .catch((error: unknown) => error);
    expect(sent).toBeInstanceOf(HostTransportFailureError);
    expect(
      sent instanceof HostTransportFailureError && wasRequestNotSent(sent),
    ).toBe(true);
    expect(vi.mocked(lostSession.sendUnary)).not.toHaveBeenCalled();
    // The keyed session is the live one, and a fresh acquire shares it.
    expect(keyedSession.closeCalls).toBe(0);
    const fresh = acquireRemoteSession(keyed, ELIGIBLE_POLICY, () => {
      throw new Error("the keyed session is cached");
    });
    expect(remoteSessionRefCountForTest(keyed)).toBe(2);

    // Released twice, the lost acquire leaves nothing behind.
    view.close();
    view.close();
    expect(remoteSessionRefCountForTest(next)).toBe(0);
    fresh.close();
    for (const view of keyedViews) view.close();
    expireLinger();
    expect(vi.getTimerCount()).toBe(timersAtStart);
  });
});

describe("a pool acquire whose own sweep starts a newer auth epoch", () => {
  it("returns a closed view that opens no pool socket, beside the live newer one", () => {
    const timersAtStart = vi.getTimerCount();
    const poolAt = (lease: string): RemoteSessionIdentity => ({
      ...base,
      authEpoch: lease,
    });
    const base: RemoteSessionIdentity = {
      ...freshIdentity(),
      hostPublicKey: "",
      hostPqPublicKey: null,
      openAuth: "pool-bearer",
    };
    // A lingering pool session of the first epoch, whose close listener
    // acquires the third: the sweep of the second runs it.
    const old = fakeSession();
    const closeOld = old.close;
    old.close = () => {
      closeOld();
      old.emitClosed();
    };
    acquireRemoteSession(poolAt("lease-1"), ELIGIBLE_POLICY, () => old).close();
    const newer = fakeSession();
    const newerViews: IRemoteSession<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >[] = [];
    let acquiring = false;
    old.onClosed(() => {
      if (acquiring) return;
      acquiring = true;
      newerViews.push(
        acquireRemoteSession(poolAt("lease-3"), ELIGIBLE_POLICY, () => newer),
      );
    });
    const lost = fakeSession();
    // As the real session's `start`, a no-op once it is closed.
    let dials = 0;
    lost.start = () => {
      if (!lost.isClosed()) dials += 1;
    };

    const view = acquireRemoteSession(
      poolAt("lease-2"),
      ELIGIBLE_POLICY,
      () => lost,
    );

    // Superseded before it was returned: closed, and it opens nothing.
    expect(view.isClosed()).toBe(true);
    expect(view.terminalFatal()).toBeNull();
    view.start();
    expect(dials).toBe(0);
    // The newer epoch is the live one.
    expect(newer.closeCalls).toBe(0);
    expect(remoteSessionRefCountForTest(poolAt("lease-3"))).toBe(1);

    view.close();
    view.close();
    expect(remoteSessionRefCountForTest(poolAt("lease-2"))).toBe(0);
    expect(lost.isClosed()).toBe(true);
    for (const newerView of newerViews) newerView.close();
    expireLinger();
    expect(vi.getTimerCount()).toBe(timersAtStart);
  });
});

function deferredResponse(): {
  readonly promise: Promise<unknown>;
  readonly resolve: (value: unknown) => void;
} {
  let resolve = (_value: unknown): void => undefined;
  const promise = new Promise<unknown>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("a sweep that closes a free pool beside a queued one", () => {
  afterEach(async () => {
    retireAllRemoteSessions();
    // The fake socket reports no close of its own: hand its slot back here.
    for (const native of FakeNativeWebSocket.instances.splice(0)) {
      native.fireClose(1006, "test-cleanup");
    }
    await vi.waitFor(() => {
      expect(hostDialGate.stats()).toMatchObject({
        connecting: 0,
        queued: 0,
      });
    });
    vi.unstubAllGlobals();
  });

  it("dials no socket for the queued pool once the connecting one closes", async () => {
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    const holders = await holdEveryGateSlot();
    // One slot free: the first pool takes it and the second queues.
    holders[0]?.fireOpen();
    await settle();
    const provider = newProvider();
    signIn(provider, USER_A, "sign-in-1");
    const factory = createWhatwgStreamWebSocketFactory();
    let nextRequestId = 0;
    const pool = (url: string, auth: StreamAuthRevalidator | null) => {
      const entry = poolHostDirectoryEntry(url);
      if (entry === null) throw new Error("pool entry must build");
      const transport = createPoolHostTransport({
        entry,
        userId: USER_A,
        bearer: liveBearer(provider),
        cloudAuthorized: () => true,
        auth,
        clock: null,
        rpcRegistry: hostRpcRegistry,
        streamRegistry: hostStreamRpcRegistry,
        webSocketFactory: factory,
        requestId: () => `sweep-pool-${(nextRequestId += 1)}`,
        clientIdentity: TEST_CLIENT_IDENTITY,
        proactiveWakeEligible: true,
        readsTaskUnavailable: true,
      });
      if (transport === null) throw new Error("pool transport must build");
      return transport;
    };
    const oldPoolDials = () =>
      FakeNativeWebSocket.instances.filter(
        (native) => new URL(native.url).host === "pool-old.test",
      );
    // The two auth-recovery policies of one context, both lingering free.
    const terminal = pool("wss://pool-old.test/v1/session", null);
    const revalidating = pool("wss://pool-old.test/v1/session", {
      revalidateForReconnect: () => Promise.resolve("rotated"),
    });
    terminal.session.start();
    revalidating.session.start();
    await settle();
    expect(oldPoolDials()).toHaveLength(1);
    terminal.session.close();
    revalidating.session.close();

    pool("wss://pool-new.test/v1/session", null);
    await settle();

    expect(oldPoolDials()).toHaveLength(1);
  });
});

describe("pending relay demand", () => {
  it("ignores unused bindings, waits for admission, and signals a fresh grant on the same carrier", async () => {
    const identity = freshIdentity();
    const carrier = fakeSession();
    let grant: () => void = () => undefined;
    let permission: "interactive" | "waiting" = "interactive";
    const view = acquireRemoteSession(
      identity,
      {
        ...ELIGIBLE_POLICY,
        dialDemand: {
          read: () => permission,
          subscribe: () => () => undefined,
        },
      },
      (_observed, _current, _demand, _mayFinish, started) => {
        grant = started;
        return carrier;
      },
    );
    const waits = () =>
      waitingRemoteSessionHostIds(identity.userId, identity.authEpoch).has(
        identity.hostId,
      );
    vi.advanceTimersByTime(180_000);
    expect(waits()).toBe(false);
    await Promise.resolve();
    const changes = vi.fn();
    const off = subscribeRemoteSessionReadiness(changes);
    grant();
    await Promise.resolve();
    expect(waits()).toBe(true);
    expect(waitingRemoteSessionHostIds(identity.userId, "other").size).toBe(0);
    expect(waitingRemoteSessionHostIds("other", identity.authEpoch).size).toBe(
      0,
    );
    permission = "waiting";
    expect(waits()).toBe(false);
    changes.mockClear();
    permission = "interactive";
    grant();
    await Promise.resolve();
    expect(changes).toHaveBeenCalledOnce();
    expect(waits()).toBe(true);
    carrier.ready = true;
    expect(waits()).toBe(false);
    carrier.ready = false;
    view.close();
    expect(waits()).toBe(false);
    off();
    expireLinger();
  });

  it("releases an unused lazy lease without inventing an attempt", () => {
    const identity = freshIdentity();
    const carrier = fakeSession();
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => carrier);
    view.close();
    vi.advanceTimersByTime(180_000);
    expect(
      waitingRemoteSessionHostIds(identity.userId, identity.authEpoch).has(
        identity.hostId,
      ),
    ).toBe(false);
    expect(carrier.isClosed()).toBe(true);
  });

  const background: RemoteSessionAcquirePolicy = {
    proactiveWakeEligible: false,
    dialDemand: { read: () => "background", subscribe: () => () => undefined },
  };

  it.each(["feed", "interactive"])(
    "retires a shared relay when the %s reader leaves last",
    (last) => {
      const identity = freshIdentity();
      const carrier = fakeSession();
      carrier.ready = true;
      const retire = vi.fn(() => carrier.close());
      carrier.closeAfterLastReader = retire;
      const feed = acquireRemoteSession(identity, background, () => carrier);
      const interactive = acquireRemoteSession(
        identity,
        ELIGIBLE_POLICY,
        () => carrier,
      );
      const [first, final] =
        last === "feed" ? [interactive, feed] : [feed, interactive];
      first.close();
      expect(carrier.isClosed()).toBe(false);
      final.close();
      expect(carrier.isClosed()).toBe(last === "feed");
      expireLinger();
      expect(retire).toHaveBeenCalledOnce();
      expect(carrier.closeCalls).toBe(1);
    },
  );

  it.each(["unready", "detached", "superseded", "sign out", "wrong suite"])(
    "does not mark a %s background session idle",
    (reason) => {
      const identity = freshIdentity();
      const carrier = fakeSession();
      carrier.ready = reason !== "unready";
      if (reason === "detached")
        vi.spyOn(carrier, "isHostAttached").mockReturnValue(false);
      const retire = vi.fn(() => carrier.close());
      carrier.closeAfterLastReader = retire;
      const feed = acquireRemoteSession(identity, background, () => carrier);
      if (reason === "wrong suite") carrier.suite = NOISE_SUITE_V2;
      if (reason === "sign out") retireAllRemoteSessions();
      if (reason === "superseded") {
        const replacement = acquireRemoteSession(
          { ...identity, relayAttachUrl: "wss://replacement.test" },
          background,
          fakeSession,
        );
        replacement.close();
      }
      feed.close();
      expect(retire).not.toHaveBeenCalled();
      expect(carrier.isClosed()).toBe(true);
    },
  );

  it("lets a close listener reacquire the same key during immediate retirement", () => {
    const identity = freshIdentity();
    const carrier = fakeSession();
    carrier.ready = true;
    const replacement = fakeSession();
    const feed = acquireRemoteSession(identity, background, () => carrier);
    feed.onClosed(() => {
      acquireRemoteSession(identity, background, () => replacement);
    });
    const close = carrier.close.bind(carrier);
    carrier.close = () => {
      close();
      carrier.emitClosed();
    };
    carrier.closeAfterLastReader = () => carrier.close();
    feed.close();
    expect(remoteSessionRefCountForTest(identity)).toBe(1);
    expect(replacement.isClosed()).toBe(false);
    retireAllRemoteSessions();
  });

  it("only marks a healthy attached close after the last release", () => {
    const carrier = fakeSession();
    carrier.ready = true;
    const retire = vi.fn(() => carrier.close());
    carrier.closeAfterLastReader = retire;
    const view = acquireRemoteSession(
      freshIdentity(),
      ELIGIBLE_POLICY,
      () => carrier,
    );
    view.close();
    expect(retire).not.toHaveBeenCalled();
    expireLinger();
    expect(retire).toHaveBeenCalledOnce();
  });
});
