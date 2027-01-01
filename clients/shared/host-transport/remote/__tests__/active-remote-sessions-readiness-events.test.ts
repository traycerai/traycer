import {
  NOISE_SUITE_V1,
  NOISE_SUITE_V2,
  type NoiseSuite,
} from "@traycer/protocol/crypto/noise";
import { pqKeyWire, staticKeyHex } from "../../../test-fixtures/pq-public-keys";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type {
  SchemaVersion,
  VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import { REMOTE_SESSION_LINGER_MS } from "../config";
import type { IRemoteSession } from "../remote-session";
import type { StreamMethodSupport } from "../../ws-stream-client";
import {
  acquireRemoteSession,
  hasReadyRemoteSession,
  readyRemoteSessionHostIds,
  resetRemoteSessionReadinessListenersForTest,
  retireAllRemoteSessions,
  subscribeRemoteSessionReadiness,
  tryAcquireReadyRemoteSession,
  type RemoteSessionAcquirePolicy,
  type RemoteSessionIdentity,
} from "../active-remote-sessions";

/**
 * The default acquire policy for these lifecycle tests: a durable consumer,
 * eligible for the proactive sweep. Sweep-eligibility cases build their own.
 */
const ELIGIBLE_POLICY: RemoteSessionAcquirePolicy = {
  proactiveWakeEligible: true,
};

// `subscribeRemoteSessionReadiness` (redesign P4.1 / connection-registry §6):
// the cache now reports its own transitions instead of being polled. This
// suite pins WHICH transitions notify and the two properties of the delivery
// mechanism itself - coalescing and deferral onto a microtask - using a fake
// `IRemoteSession` whose readiness/close listeners the test can fire
// directly, the same test-double strategy `active-remote-sessions.test.ts`
// uses for the cache's ref-count/linger lifecycle.

interface FakeSession extends IRemoteSession<
  VersionedRpcRegistry,
  VersionedStreamRpcRegistry
> {
  readonly closeCalls: number;
  ready: boolean;
  suite: NoiseSuite | null;
  /** Ready, with the host away inside the resume mask. */
  hostAway: boolean;
  closedUnderneath: boolean;
  /** Simulates the session reaching its ready boundary (clean open or recovery). */
  fireAvailabilityRecovered(): void;
  /** Simulates the host attached again, a resume inside the mask included. */
  fireHostAttached(): void;
  /**
   * Simulates the DOWN edge - a relay `host_detached` or a drop into
   * `reconnecting`. Flips `ready` false as the real session does, so a test
   * asserting the published snapshot sees what a subscriber would.
   */
  fireReadinessLost(): void;
  /** Simulates a session-level fatal closing the session IN PLACE. */
  fireClosedUnderneath(): void;
}

function fakeSession(): FakeSession {
  let closeCalls = 0;
  const recoveredListeners = new Set<() => void>();
  const readinessLostListeners = new Set<() => void>();
  const hostAttachedListeners = new Set<() => void>();
  const closedListeners = new Set<() => void>();
  const methodSupportListeners = new Set<() => void>();
  const methodSupport: StreamMethodSupport = "supported";
  const methodSchemaVersion: SchemaVersion = { major: 1, minor: 0 };
  const session: FakeSession = {
    get closeCalls() {
      return closeCalls;
    },
    ready: false,
    suite: NOISE_SUITE_V1,
    hostAway: false,
    closedUnderneath: false,
    start: vi.fn(),
    isClosed: () => closeCalls > 0 || session.closedUnderneath,
    isReady: () => session.ready,
    // Structural member: this fake models readiness, never silence.
    isSilentFor: () => false,
    sendUnary: vi.fn(async () => ({}) as never),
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
    forceReconnect: vi.fn(),
    redialIfWaiting: vi.fn(),
    onClosed: (listener) => {
      closedListeners.add(listener);
      return () => {
        closedListeners.delete(listener);
      };
    },
    subscribeAvailabilityRecovered: (listener) => {
      recoveredListeners.add(listener);
      return () => {
        recoveredListeners.delete(listener);
      };
    },
    subscribeReadinessLost: (listener) => {
      readinessLostListeners.add(listener);
      return () => {
        readinessLostListeners.delete(listener);
      };
    },
    isHostAttached: () => session.ready && !session.hostAway,
    subscribeHostAttached: (listener) => {
      hostAttachedListeners.add(listener);
      return () => {
        hostAttachedListeners.delete(listener);
      };
    },
    getMethodSupport: () => methodSupport,
    getMethodSchemaVersion: () => methodSchemaVersion,
    subscribeMethodSupport: (listener) => {
      methodSupportListeners.add(listener);
      return () => {
        methodSupportListeners.delete(listener);
      };
    },
    noiseSuite: () => session.suite,
    terminalFatal: () => null,
    close: () => {
      closeCalls += 1;
    },
    fireAvailabilityRecovered: () => {
      for (const listener of [...recoveredListeners]) listener();
    },
    fireHostAttached: () => {
      session.hostAway = false;
      for (const listener of [...hostAttachedListeners]) listener();
    },
    fireReadinessLost: () => {
      session.ready = false;
      for (const listener of [...readinessLostListeners]) listener();
    },
    fireClosedUnderneath: () => {
      session.closedUnderneath = true;
      for (const listener of [...closedListeners]) listener();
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
  // The module is shared across suites - a listener left registered here
  // would fire into an unrelated test's assertions.
  resetRemoteSessionReadinessListenersForTest();
  vi.useRealTimers();
});

describe("subscribeRemoteSessionReadiness — which transitions notify", () => {
  it("fires on a ready boundary (subscribeAvailabilityRecovered)", async () => {
    const identity = freshIdentity();
    const session = fakeSession();
    const listener = vi.fn();
    subscribeRemoteSessionReadiness(listener);

    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);
    session.fireAvailabilityRecovered();
    await Promise.resolve();

    expect(listener).toHaveBeenCalledTimes(1);
    view.close();
  });

  it("fires when a READY session loses readiness without closing (the down edge)", async () => {
    // The transition the poll-to-event migration dropped. `host_detached` and
    // a drop into `reconnecting` both flip `isReady()` false while the session
    // stays alive, so neither of the other two edges fires - `onClosed` is for
    // a session that DIED, and `subscribeAvailabilityRecovered` is the way up.
    const identity = freshIdentity();
    const session = fakeSession();
    const listener = vi.fn();
    subscribeRemoteSessionReadiness(listener);

    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);
    // Premise, positively: the host really is ready and really is being
    // reported as such. Without this the assertion below is satisfied by a
    // host that was never ready, which is the state a broken wiring produces.
    session.ready = true;
    session.fireAvailabilityRecovered();
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(hasReadyRemoteSession(identity.hostId)).toBe(true);

    listener.mockClear();
    session.fireReadinessLost();
    await Promise.resolve();

    // The notification, and the value it makes readable. Asserting only the
    // second would pass on the unfixed tree: `hasReadyRemoteSession` reads
    // `isReady()` live, so it was ALREADY correct - what was missing is that
    // nobody was told to re-read it.
    expect(listener).toHaveBeenCalledTimes(1);
    expect(hasReadyRemoteSession(identity.hostId)).toBe(false);
    expect(session.isClosed()).toBe(false);
    view.close();
  });

  it("fires on a session closing underneath (onClosed, a session-level fatal)", async () => {
    const identity = freshIdentity();
    const session = fakeSession();
    const listener = vi.fn();
    subscribeRemoteSessionReadiness(listener);

    acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);
    session.fireClosedUnderneath();
    await Promise.resolve();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("fires on supersession — a NEW identity's acquire retiring an old FREE entry for the same host", async () => {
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
    const staleSession = fakeSession();
    acquireRemoteSession(
      identityKeyA,
      ELIGIBLE_POLICY,
      () => staleSession,
    ).close();

    const listener = vi.fn();
    subscribeRemoteSessionReadiness(listener);

    // Key A is free (released above), so this supersession closes it outright.
    acquireRemoteSession(identityKeyB, ELIGIBLE_POLICY, () => fakeSession());
    await Promise.resolve();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(staleSession.closeCalls).toBe(1);
  });

  it("fires on eviction of a closed entry at the next acquire for that identity", async () => {
    const identity = freshIdentity();
    const dead = fakeSession();
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => dead);
    dead.closedUnderneath = true;
    expect(view.isClosed()).toBe(true);

    const listener = vi.fn();
    subscribeRemoteSessionReadiness(listener);

    // The re-acquire evicts the closed entry before building a fresh one -
    // that eviction is its own notify, distinct from the fatal that closed it.
    acquireRemoteSession(identity, ELIGIBLE_POLICY, () => fakeSession());
    await Promise.resolve();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("fires when the keep-warm linger expires", async () => {
    const identity = freshIdentity();
    const session = fakeSession();
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);
    view.close();

    const listener = vi.fn();
    subscribeRemoteSessionReadiness(listener);

    vi.advanceTimersByTime(REMOTE_SESSION_LINGER_MS);
    await Promise.resolve();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(session.closeCalls).toBe(1);
  });
});

describe("delivery mechanics — coalescing and deferral", () => {
  it("coalesces several transitions inside one tick into ONE notification", async () => {
    const identityA = freshIdentity();
    const identityB = freshIdentity();
    const sessionA = fakeSession();
    const sessionB = fakeSession();

    const listener = vi.fn();
    subscribeRemoteSessionReadiness(listener);

    // Three distinct transitions, all synchronous, all in the same tick.
    const viewA = acquireRemoteSession(
      identityA,
      ELIGIBLE_POLICY,
      () => sessionA,
    );
    sessionA.fireAvailabilityRecovered();
    acquireRemoteSession(identityB, ELIGIBLE_POLICY, () => sessionB);
    sessionB.fireClosedUnderneath();

    // Not yet delivered - coalescing defers past the synchronous burst.
    expect(listener).not.toHaveBeenCalled();

    await Promise.resolve();

    expect(listener).toHaveBeenCalledTimes(1);
    viewA.close();
  });

  it("is NOT invoked synchronously inside the cache mutation that triggered it — the mutation completes first, delivery follows on a later microtask turn", async () => {
    // This is the load-bearing property, not a cosmetic detail: `close()`
    // fires `onClosed` listeners synchronously from inside the cache's own
    // mutation paths, and a synchronous notify would re-enter the cache
    // mid-mutation. The eviction-on-reacquire path exercises exactly that:
    // the whole eviction (dispose wiring, delete the old entry, notify,
    // build the fresh session, insert it) must finish BEFORE any readiness
    // listener runs.
    const identity = freshIdentity();
    const dead = fakeSession();
    acquireRemoteSession(identity, ELIGIBLE_POLICY, () => dead);
    dead.closedUnderneath = true;

    const order: string[] = [];
    subscribeRemoteSessionReadiness(() => order.push("notified"));

    order.push("before-reacquire");
    const rebuilt = acquireRemoteSession(identity, ELIGIBLE_POLICY, () =>
      fakeSession(),
    );
    order.push("after-reacquire");

    // The reacquire's full mutation (eviction + fresh construction) ran to
    // completion, ordering "after-reacquire" right behind it, with no
    // "notified" spliced in between - proof the listener did not fire from
    // inside that call.
    expect(order).toEqual(["before-reacquire", "after-reacquire"]);
    expect(rebuilt.isClosed()).toBe(false);

    await Promise.resolve();
    order.push("after-microtask");

    expect(order).toEqual([
      "before-reacquire",
      "after-reacquire",
      "notified",
      "after-microtask",
    ]);
  });
});

describe("subscribeRemoteSessionReadiness — the BORROWABILITY edges (Ticket 06)", () => {
  // `hasBorrowableRemoteSession` answers a DIFFERENT question from every
  // pre-existing wiring above: who holds the entry, not whether the session
  // itself is ready. Two notify() calls exist for exactly that reason - one
  // on the 0->1 consumer transition (acquire), one on the 1->0 transition
  // that arms the keep-warm linger (release) - and without them a subscriber
  // holds a stale borrowable answer across the one transition it exists to
  // observe, silently. Nothing throws, nothing fails a type check: the only
  // way to catch a regression here is to witness the wake.

  it("fires on the 0 -> 1 consumer transition (acquire), positively witnessed by ALSO firing on a pre-existing edge (a session closing underneath)", async () => {
    const identity = freshIdentity();
    const session = fakeSession();
    const listener = vi.fn();
    subscribeRemoteSessionReadiness(listener);

    // Edge under test: the very first acquire for this identity.
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);

    // Positive control, epic-standard: the SAME subscriber must also wake on
    // an edge that already worked before this ticket, so "it fired" is known
    // to mean something in this harness rather than a listener nobody wired.
    listener.mockClear();
    session.fireClosedUnderneath();
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);

    view.close();
  });

  it("fires on a warm re-acquire of a lingering entry (also a 0 -> 1 transition, and it cancels the pending linger)", async () => {
    const identity = freshIdentity();
    const session = fakeSession();
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);
    view.close(); // now lingering at refCount 0
    // Drain the release's OWN notify (a different edge, already covered
    // below) before subscribing - otherwise it is still pending on the
    // microtask queue and the flush after the reacquire would deliver THAT
    // one to the listener, making the assertion below pass regardless of
    // whether the reacquire's own notify fires at all.
    await Promise.resolve();

    const listener = vi.fn();
    subscribeRemoteSessionReadiness(listener);

    const reacquired = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => {
      throw new Error("must adopt the warm session, not build a new one");
    });
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);

    reacquired.close();
  });

  it("fires on the 1 -> 0 transition that ARMS the keep-warm linger (release), positively witnessed against the same pre-existing edge", async () => {
    const identity = freshIdentity();
    const session = fakeSession();
    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);
    // Drain the ACQUIRE's own notify (the 0 -> 1 edge, covered above) before
    // subscribing - otherwise it is still pending on the microtask queue and
    // the flush below would deliver THAT one, making the assertion pass
    // regardless of whether the release's own notify fires at all.
    await Promise.resolve();

    const listener = vi.fn();
    subscribeRemoteSessionReadiness(listener);

    // Edge under test: the release that brings refCount to zero and arms the
    // linger timer (not the linger's later expiry - that edge is already
    // covered above by "fires when the keep-warm linger expires").
    view.close();
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);

    // Positive control, same subscriber, a pre-existing edge.
    listener.mockClear();
    vi.advanceTimersByTime(REMOTE_SESSION_LINGER_MS);
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(session.closeCalls).toBe(1);
  });

  it("the borrowable predicate is reactive across both edges - a poller subscribed once observes both the gain and the loss of a borrowable session", async () => {
    // Not an ablation target on its own (that is the two tests below); this
    // pins the OBSERVABLE property the two notify() calls exist to produce -
    // a subscriber's next read of `tryAcquireReadyRemoteSession` reflects
    // reality on both sides of the borrow window, not just one.
    const identity = freshIdentity();
    const session = fakeSession();
    session.ready = true;
    const readings: boolean[] = [];
    subscribeRemoteSessionReadiness(() => {
      // Capture and release the borrow rather than discarding the handle: a
      // leaked borrow would inflate `borrowCount` for every other test that
      // shares this module's `entriesByKey` map.
      const borrow = tryAcquireReadyRemoteSession(identity.hostId);
      readings.push(borrow !== null);
      borrow?.release();
    });

    const view = acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);
    await Promise.resolve();
    view.close();
    await Promise.resolve();

    expect(readings).toEqual([true, false]);
  });
});

describe("the view's host attachment", () => {
  it("reads the session's isHostAttached, not isReady, and forwards the host-attached edge alone", () => {
    const session = fakeSession();
    const view = acquireRemoteSession(
      freshIdentity(),
      ELIGIBLE_POLICY,
      () => session,
    );
    // Ready, with the host away inside the resume mask.
    session.ready = true;
    session.hostAway = true;
    expect(view.isReady()).toBe(true);
    expect(view.isHostAttached()).toBe(false);

    const attached = vi.fn();
    view.subscribeHostAttached(attached);
    session.fireAvailabilityRecovered();
    expect(attached).not.toHaveBeenCalled();

    session.fireHostAttached();
    expect(attached).toHaveBeenCalledTimes(1);
    expect(view.isHostAttached()).toBe(true);
    view.close();
  });
});

/** Numbers in [0, 1), the same ones for the same seed. */
function seededNumbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

interface OpenedSession {
  readonly identity: RemoteSessionIdentity;
  readonly session: FakeSession;
  /** Another key, epoch or kind of session was opened for its host since. */
  superseded: boolean;
}

/** What the walk uses of an acquired view. */
interface HeldView {
  readonly isIdentityCurrent: () => boolean;
  close(): void;
}

/**
 * Each reason a ready session does not make its host ready. Worked out from
 * what the walk did, not from the cache: the two reads under test share one
 * predicate, so a check missing from it would leave them agreeing.
 */
function whyNotCounted(entry: OpenedSession): readonly string[] {
  const { identity, session, superseded } = entry;
  const reasons: string[] = [];
  if (session.closeCalls > 0) reasons.push("closed by the cache");
  if (identity.openAuth === "local-host") reasons.push("local host");
  if (superseded) reasons.push("superseded");
  if (
    identity.openAuth === "session-grant-or-sign-in" &&
    session.suite !== NOISE_SUITE_V1
  ) {
    reasons.push("suite");
  }
  return reasons;
}

/** Walks the session cache through steps drawn from `seed`. */
function sessionWalk(seed: number) {
  const next = seededNumbers(seed);
  const pick = <T>(from: readonly T[]): T =>
    from[Math.floor(next() * from.length)];
  const hosts = Array.from({ length: 4 }, () => freshIdentity());
  const opened: OpenedSession[] = [];
  const held: HeldView[] = [];

  const open = (
    openAuth: RemoteSessionIdentity["openAuth"],
    base: RemoteSessionIdentity,
    changed: Partial<RemoteSessionIdentity>,
  ): boolean => {
    const identity: RemoteSessionIdentity = { ...base, openAuth, ...changed };
    const before = opened.length;
    held.push(
      acquireRemoteSession(identity, ELIGIBLE_POLICY, () => {
        const session = fakeSession();
        opened.push({ identity, session, superseded: false });
        return session;
      }),
    );
    if (opened.length === before) return false;
    for (const earlier of opened.slice(0, before)) {
      if (
        earlier.identity.hostId === identity.hostId &&
        (earlier.identity.hostPublicKey !== identity.hostPublicKey ||
          earlier.identity.authEpoch !== identity.authEpoch ||
          earlier.identity.openAuth !== identity.openAuth)
      ) {
        earlier.superseded = true;
      }
    }
    return true;
  };
  /** Acts on an open session `wanted` accepts, if there is one. */
  const onOpen = (
    wanted: (entry: OpenedSession) => boolean,
    act: (session: FakeSession) => void,
  ): boolean => {
    const choices = opened.filter(
      (entry) => !entry.session.isClosed() && wanted(entry),
    );
    if (choices.length === 0) return false;
    act(pick(choices).session);
    return true;
  };
  /** Lets go of a held view `wanted` accepts, if there is one. */
  const release = (wanted: (view: HeldView) => boolean): boolean => {
    const choices = held.filter(wanted);
    if (choices.length === 0) return false;
    const view = pick(choices);
    held.splice(held.indexOf(view), 1);
    view.close();
    return true;
  };
  /** Opens a changed identity for the host of a current session. */
  const supersede = (changed: Partial<RemoteSessionIdentity>): boolean => {
    const current = opened.filter(
      (entry) => !entry.superseded && !entry.session.isClosed(),
    );
    if (current.length === 0) return false;
    const { identity } = pick(current);
    return open(identity.openAuth, identity, changed);
  };
  const becomeReady = (session: FakeSession): void => {
    session.ready = true;
  };

  /** Each step answers whether it found anything to do. */
  const steps: Readonly<Record<string, () => boolean>> = {
    "open a relay session": () =>
      open("session-grant-or-sign-in", pick(hosts), {}),
    "open a pool session": () => open("pool-bearer", pick(hosts), {}),
    "open a local-host session": () => open("local-host", pick(hosts), {}),
    "open a second session for a host": () => {
      const current = opened.filter(
        (entry) => !entry.superseded && !entry.session.isClosed(),
      );
      if (current.length === 0) return false;
      const { identity } = pick(current);
      return open(identity.openAuth, identity, {
        authRecovery:
          identity.authRecovery === "terminal" ? "revalidate" : "terminal",
      });
    },
    "open under a new key": () =>
      supersede({ hostPublicKey: staticKeyHex(`rotated-${opened.length}`) }),
    "open under a new auth epoch": () =>
      supersede({ authEpoch: `lease-${opened.length}` }),
    "release a current session": () =>
      release((view) => view.isIdentityCurrent()),
    "release a superseded session": () =>
      release((view) => !view.isIdentityCurrent()),
    "let the linger run out": () => {
      if (vi.getTimerCount() === 0) return false;
      vi.advanceTimersByTime(REMOTE_SESSION_LINGER_MS);
      return true;
    },
    "become ready, announced": () =>
      onOpen(
        ({ session }) => !session.ready,
        (session) => {
          becomeReady(session);
          session.fireAvailabilityRecovered();
        },
      ),
    "become ready, unannounced": () =>
      onOpen(({ session }) => !session.ready, becomeReady),
    "stop being ready, announced": () =>
      onOpen(
        ({ session }) => session.ready,
        (session) => session.fireReadinessLost(),
      ),
    "stop being ready, unannounced": () =>
      onOpen(
        ({ session }) => session.ready,
        (session) => {
          session.ready = false;
        },
      ),
    "stop matching the suite": () =>
      onOpen(
        ({ identity, session, superseded }) =>
          identity.openAuth === "session-grant-or-sign-in" &&
          !superseded &&
          session.ready &&
          session.suite === NOISE_SUITE_V1,
        (session) => {
          session.suite = pick([null, NOISE_SUITE_V2]);
        },
      ),
    "close from underneath": () =>
      onOpen(
        () => true,
        (session) => {
          session.ready = false;
          session.fireClosedUnderneath();
        },
      ),
    "retire every session": () => {
      if (!opened.some(({ session }) => !session.isClosed())) return false;
      retireAllRemoteSessions();
      return true;
    },
  };
  const names = Object.keys(steps);
  // Drawn evenly, the steps that open and retire sessions leave few of them
  // ready for long, and the rest find little to do.
  const often = [
    "become ready, announced",
    "become ready, unannounced",
    "release a current session",
    "stop matching the suite",
  ];
  const drawn = [
    ...names,
    ...names.filter((name) => name !== "retire every session"),
    ...Array.from({ length: 4 }, () => often).flat(),
  ];

  return {
    hostIds: hosts.map(({ hostId }) => hostId),
    names,
    /** Takes one step; `null` when it found nothing to do. */
    step: (): string | null => {
      const name = pick(drawn);
      return steps[name]() ? name : null;
    },
    /** The ready hosts, and what alone keeps each other host from being one. */
    expected: () => {
      const ready = opened.filter(({ session }) => session.ready);
      const hostIds = new Set(
        ready
          .filter((entry) => whyNotCounted(entry).length === 0)
          .map(({ identity }) => identity.hostId),
      );
      const reasons = ready
        .filter(({ identity }) => !hostIds.has(identity.hostId))
        .map(whyNotCounted)
        .filter((all) => all.length === 1)
        .flat();
      return { hostIds: [...hostIds].sort(), reasons };
    },
  };
}

describe("readyRemoteSessionHostIds", () => {
  // The cache is shared by the whole file: neither what an earlier test left
  // open nor what these open may answer for another.
  beforeEach(retireAllRemoteSessions);
  afterEach(retireAllRemoteSessions);

  it.each([1, 2, 3])(
    "lists exactly the hosts hasReadyRemoteSession says yes for after every change, as the same Set while they are the same (seed %i)",
    async (seed) => {
      const walk = sessionWalk(seed);
      const asked = [...walk.hostIds, "host-never-used"];
      const taken = new Set<string>();
      const reasons = new Set<string>();
      const sizes = new Set<"empty" | "some">();
      let last = readyRemoteSessionHostIds();
      let lastHostIds = [...last].sort();

      const compare = (when: string): void => {
        const listed = readyRemoteSessionHostIds();
        const hostIds = [...listed].sort();
        const expected = walk.expected();
        expect(hostIds, when).toEqual(
          asked.filter((hostId) => hasReadyRemoteSession(hostId)).sort(),
        );
        expect(hostIds, when).toEqual(expected.hostIds);
        expect(listed === last, `${when}: the same Set`).toBe(
          hostIds.join() === lastHostIds.join(),
        );
        for (const reason of expected.reasons) reasons.add(reason);
        sizes.add(hostIds.length === 0 ? "empty" : "some");
        last = listed;
        lastHostIds = hostIds;
      };

      for (let index = 0; index < 400; index += 1) {
        const name = walk.step();
        if (name !== null) taken.add(name);
        compare(`step ${index}, ${name}, before it is announced`);
        await Promise.resolve();
        compare(`step ${index}, ${name}, once it is announced`);
      }

      expect([...taken].sort()).toEqual([...walk.names].sort());
      expect([...reasons].sort()).toEqual([
        "closed by the cache",
        "local host",
        "suite",
        "superseded",
      ]);
      expect([...sizes].sort()).toEqual(["empty", "some"]);
    },
  );

  it("lists the new host when one stops being ready and another becomes ready between two reads", () => {
    const [first, second] = [freshIdentity(), freshIdentity()].map(
      (identity) => {
        const session = fakeSession();
        acquireRemoteSession(identity, ELIGIBLE_POLICY, () => session);
        return { hostId: identity.hostId, session };
      },
    );
    first.session.ready = true;
    expect([...readyRemoteSessionHostIds()]).toEqual([first.hostId]);

    first.session.ready = false;
    second.session.ready = true;

    expect([...readyRemoteSessionHostIds()]).toEqual([second.hostId]);
  });

  it("asks each open session once in one read, however many hosts there are", () => {
    const sessions = Array.from({ length: 5 }, () => {
      const identity = freshIdentity();
      return (["revalidate", "terminal"] as const).map((authRecovery) => {
        const session = fakeSession();
        session.ready = true;
        acquireRemoteSession(
          { ...identity, authRecovery },
          ELIGIBLE_POLICY,
          () => session,
        );
        return vi.spyOn(session, "isReady");
      });
    }).flat();

    expect(readyRemoteSessionHostIds().size).toBe(5);

    expect(sessions.map((isReady) => isReady.mock.calls.length)).toEqual(
      Array.from({ length: 10 }, () => 1),
    );
  });
});
