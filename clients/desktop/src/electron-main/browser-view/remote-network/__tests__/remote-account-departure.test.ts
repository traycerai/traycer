// @vitest-environment node
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type {
  SchemaVersion,
  VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  acquireRemoteSession,
  retireAllRemoteSessions,
  type RemoteSessionIdentity,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import type { IRemoteSession } from "@traycer-clients/shared/host-transport/remote/remote-session";
import {
  followRemoteAccount,
  type RemoteAccountDepartureDeps,
} from "../remote-account-departure";

vi.mock("../../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  describeLogError: (error: unknown) => String(error),
}));

/**
 * Main's relay sessions to remote computers sit in the shared cache, which
 * keeps a released session connected for its keep-warm linger. A sign-out
 * has to close them at once - held or already released - or a signed-out
 * desktop keeps one relay socket per computer open for that window.
 */

interface FakeSession extends IRemoteSession<
  VersionedRpcRegistry,
  VersionedStreamRpcRegistry
> {
  readonly closeCalls: number;
}

function fakeSession(): FakeSession {
  let closeCalls = 0;
  const schemaVersion: SchemaVersion = { major: 1, minor: 0 };
  const notExercised = (): never => {
    throw new Error("not exercised by these tests");
  };
  return {
    get closeCalls() {
      return closeCalls;
    },
    start: vi.fn(),
    isClosed: () => closeCalls > 0,
    isReady: () => true,
    noiseSuite: () => (closeCalls === 0 ? 1 : null),
    isSilentFor: () => false,
    sendUnary: vi.fn(async () => ({}) as never),
    subscribe: notExercised,
    subscribeAtVersion: notExercised,
    subscribeWithParamsProvider: notExercised,
    subscribeWithParamsProviderAtVersion: notExercised,
    notifyBearerRotated: vi.fn(),
    notifyCloudVerdictChanged: vi.fn(),
    wake: vi.fn(),
    forceReconnect: vi.fn(),
    redialIfWaiting: vi.fn(),
    onClosed: () => () => undefined,
    subscribeAvailabilityRecovered: () => () => undefined,
    subscribeReadinessLost: () => () => undefined,
    isHostAttached: () => true,
    subscribeHostAttached: () => () => undefined,
    getMethodSupport: () => "supported",
    getMethodSchemaVersion: () => schemaVersion,
    subscribeMethodSupport: () => () => undefined,
    terminalFatal: () => null,
    close: () => {
      closeCalls += 1;
    },
  };
}

function identity(hostId: string, userId: string): RemoteSessionIdentity {
  return {
    context: null,
    hostId,
    userId,
    hostPublicKey: "11".repeat(32),
    hostPqPublicKey: null,
    relayAttachUrl: "wss://relay.test/attach",
    authRecovery: "revalidate",
    authEpoch: "lease-1",
    openAuth: "session-grant-or-sign-in",
    localGeneration: "",
  };
}

/** A session main opened for `userId`, still held (`release` not yet called). */
function openSession(
  hostId: string,
  userId: string,
): { readonly session: FakeSession; readonly release: () => void } {
  const session = fakeSession();
  const view = acquireRemoteSession(
    identity(hostId, userId),
    { proactiveWakeEligible: true },
    () => session,
  );
  return { session, release: () => view.close() };
}

function departureDeps(input: {
  readonly verifiedUserId: string | null;
  readonly namedAccountId: string | null | undefined;
}): RemoteAccountDepartureDeps & {
  readonly endNetworksExcept: Mock<(userId: string | null) => void>;
  readonly removePartitionsNotOwnedBy: Mock<
    (accountId: string | null) => Promise<void>
  >;
} {
  return {
    verifiedUserId: () => input.verifiedUserId,
    namedAccountId: () => input.namedAccountId,
    endNetworksExcept: vi.fn<(userId: string | null) => void>(),
    removePartitionsNotOwnedBy: vi.fn<
      (accountId: string | null) => Promise<void>
    >(async () => undefined),
  };
}

afterEach(() => {
  retireAllRemoteSessions();
});

describe("followRemoteAccount", () => {
  it("closes every remote session at sign-out at once, released into the keep-warm or still held", () => {
    vi.useFakeTimers();
    try {
      const released = openSession("host-a", "user-1");
      released.release();
      const held = openSession("host-b", "user-1");
      // Released, the session is only lingering: still connected.
      expect(released.session.closeCalls).toBe(0);

      const deps = departureDeps({
        verifiedUserId: null,
        namedAccountId: null,
      });
      followRemoteAccount(deps);

      expect(deps.endNetworksExcept).toHaveBeenCalledWith(null);
      expect(deps.removePartitionsNotOwnedBy).toHaveBeenCalledWith(null);
      // No clock moved: closed by the sign-out, not by the linger expiring.
      expect(released.session.closeCalls).toBe(1);
      expect(held.session.closeCalls).toBe(1);
      held.release();
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes only the departed account's sessions when another account signs in", () => {
    // Different computers: a same-host acquire by the new account already
    // supersedes the old account's idle entry, so only another host's
    // session is left for the departure to close.
    const departed = openSession("host-a", "user-1");
    departed.release();
    const current = openSession("host-b", "user-2");

    const deps = departureDeps({
      verifiedUserId: "user-2",
      namedAccountId: "user-2",
    });
    followRemoteAccount(deps);

    expect(deps.endNetworksExcept).toHaveBeenCalledWith("user-2");
    expect(departed.session.closeCalls).toBe(1);
    expect(current.session.closeCalls).toBe(0);
    current.release();
  });

  it("closes nothing while the session names an account main has not verified yet", () => {
    const own = openSession("host-a", "user-1");
    own.release();

    followRemoteAccount(
      departureDeps({ verifiedUserId: null, namedAccountId: undefined }),
    );
    followRemoteAccount(
      departureDeps({ verifiedUserId: null, namedAccountId: "user-1" }),
    );

    expect(own.session.closeCalls).toBe(0);
  });
});
