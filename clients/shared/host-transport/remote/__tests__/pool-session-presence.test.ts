import { afterEach, describe, expect, it, vi } from "vitest";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type {
  SchemaVersion,
  VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import {
  acquireRemoteSession,
  resetRemoteSessionReadinessListenersForTest,
  retireAllRemoteSessions,
  subscribeRemoteSessionReadiness,
  type RemoteSessionIdentity,
} from "../active-remote-sessions";
import { PoolSessionPresence } from "../pool-session-presence";
import type { IRemoteSession } from "../remote-session";

const POOL_ID = "pool-host";
const USER = "user-1";

interface FakeSession extends IRemoteSession<
  VersionedRpcRegistry,
  VersionedStreamRpcRegistry
> {
  /** Simulates a session-level fatal closing the session in place. */
  fireClosedUnderneath(): void;
}

function fakeSession(): FakeSession {
  let closed = false;
  const closedListeners = new Set<() => void>();
  const methodSchemaVersion: SchemaVersion = { major: 1, minor: 0 };
  const unused = (): never => {
    throw new Error("not exercised by these tests");
  };
  const noop = (): (() => void) => () => {};
  const session: FakeSession = {
    start: vi.fn(),
    isClosed: () => closed,
    isReady: () => false,
    noiseSuite: () => null,
    isHostAttached: () => false,
    isSilentFor: () => false,
    sendUnary: vi.fn(async () => ({}) as never),
    subscribe: unused,
    subscribeAtVersion: unused,
    subscribeWithParamsProvider: unused,
    subscribeWithParamsProviderAtVersion: unused,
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
    subscribeAvailabilityRecovered: noop,
    subscribeReadinessLost: noop,
    subscribeHostAttached: noop,
    getMethodSupport: () => "supported",
    getMethodSchemaVersion: () => methodSchemaVersion,
    subscribeMethodSupport: noop,
    terminalFatal: () => null,
    close: () => {
      closed = true;
    },
    fireClosedUnderneath: () => {
      closed = true;
      for (const listener of [...closedListeners]) listener();
    },
  };
  return session;
}

function poolIdentity(userId: string): RemoteSessionIdentity {
  return {
    context: null,
    hostId: POOL_ID,
    userId,
    hostPublicKey: "pool-key",
    hostPqPublicKey: null,
    relayAttachUrl: "wss://pool.test/attach",
    authRecovery: "revalidate",
    authEpoch: `lease-${userId}`,
    openAuth: "session-grant-or-sign-in",
    localGeneration: "",
  };
}

function acquirePool(userId: string, session: FakeSession) {
  return acquireRemoteSession(
    poolIdentity(userId),
    { proactiveWakeEligible: true },
    () => session,
  );
}

function fatal(
  code: string,
  upgradeGuidance: FatalErrorDetails["upgradeGuidance"],
): FatalErrorDetails {
  return {
    code,
    reason: "refused",
    incompatibleMethods: null,
    upgradeGuidance,
  };
}

const CLIENT_IS_OUTDATED = fatal("INCOMPATIBLE", {
  clientShouldUpgrade: true,
  hostShouldUpgrade: false,
});

/**
 * Resolves when the cache next delivers a readiness notification. Subscribed
 * after the presence's own listener, so by then that listener has run.
 */
function nextReadinessNotification(): Promise<void> {
  return new Promise((resolve) => {
    const off = subscribeRemoteSessionReadiness(() => {
      off();
      resolve();
    });
  });
}

afterEach(() => {
  retireAllRemoteSessions();
  resetRemoteSessionReadinessListenersForTest();
});

describe("PoolSessionPresence.versionDoor", () => {
  it("records a refusal that names this app as the side to update, and tells subscribers", () => {
    const presence = new PoolSessionPresence(() => 0);
    const listener = vi.fn();
    presence.subscribe(listener);

    presence.versionDoor(POOL_ID, USER).refused(CLIENT_IS_OUTDATED);

    expect(presence.refusesAppVersion(POOL_ID)).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "INCOMPATIBLE naming the pool as the side to update",
      fatal("INCOMPATIBLE", {
        clientShouldUpgrade: false,
        hostShouldUpgrade: true,
      }),
    ],
    ["INCOMPATIBLE with no upgrade guidance", fatal("INCOMPATIBLE", null)],
    [
      "another fatal",
      fatal("UNAUTHORIZED", {
        clientShouldUpgrade: true,
        hostShouldUpgrade: false,
      }),
    ],
  ])("records nothing for %s", (_name, details) => {
    const presence = new PoolSessionPresence(() => 0);
    const listener = vi.fn();
    presence.subscribe(listener);

    presence.versionDoor(POOL_ID, USER).refused(details);

    expect(presence.refusesAppVersion(POOL_ID)).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it("forgets the refusal when the pool admits this app", () => {
    const presence = new PoolSessionPresence(() => 0);
    const door = presence.versionDoor(POOL_ID, USER);
    door.refused(CLIENT_IS_OUTDATED);
    const listener = vi.fn();
    presence.subscribe(listener);

    door.admitted();

    expect(presence.refusesAppVersion(POOL_ID)).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("a recorded refusal's lifetime follows the pool session cache", () => {
  it("is forgotten on sign-out", async () => {
    const presence = new PoolSessionPresence(() => 0);
    acquirePool(USER, fakeSession());
    presence.versionDoor(POOL_ID, USER).refused(CLIENT_IS_OUTDATED);
    const notified = nextReadinessNotification();

    retireAllRemoteSessions();
    await notified;

    expect(presence.refusesAppVersion(POOL_ID)).toBe(false);
  });

  it("is forgotten when another account acquires the pool", async () => {
    const presence = new PoolSessionPresence(() => 0);
    const first = acquirePool(USER, fakeSession());
    presence.versionDoor(POOL_ID, USER).refused(CLIENT_IS_OUTDATED);
    first.close();
    const notified = nextReadinessNotification();

    acquirePool("user-2", fakeSession());
    await notified;

    expect(presence.refusesAppVersion(POOL_ID)).toBe(false);
  });

  it("is forgotten when the last holder releases a closed session", async () => {
    const presence = new PoolSessionPresence(() => 0);
    const session = fakeSession();
    const view = acquirePool(USER, session);
    presence.versionDoor(POOL_ID, USER).refused(CLIENT_IS_OUTDATED);
    session.fireClosedUnderneath();
    const notified = nextReadinessNotification();

    view.close();
    await notified;

    expect(presence.refusesAppVersion(POOL_ID)).toBe(false);
  });

  it("is kept when the closed session is rebuilt for the same host and user in the same tick", async () => {
    const presence = new PoolSessionPresence(() => 0);
    const session = fakeSession();
    const view = acquirePool(USER, session);
    presence.versionDoor(POOL_ID, USER).refused(CLIENT_IS_OUTDATED);
    session.fireClosedUnderneath();
    const notified = nextReadinessNotification();

    view.close();
    acquirePool(USER, fakeSession());
    await notified;

    expect(presence.refusesAppVersion(POOL_ID)).toBe(true);
  });
});
