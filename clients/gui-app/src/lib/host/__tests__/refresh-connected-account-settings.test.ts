import {
  keylessDirectoryPq,
  keylessSessionPq,
} from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { defineVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { hostAccountSettingsRefreshV10 } from "@traycer/protocol/host/account-settings/contracts";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { IRemoteSession } from "@traycer-clients/shared/host-transport/remote/remote-session";
import {
  acquireRemoteSession,
  remoteSessionBorrowCountForTest,
  remoteSessionRefCountForTest,
  retireAllRemoteSessions,
  type RemoteSessionAcquirePolicy,
  type RemoteSessionIdentity,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import {
  acquireHostStreamClient,
  resetHostStreamClientCacheForTest,
  type HostStreamClientIdentity,
} from "@/lib/host/host-stream-client-cache";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { refreshConnectedAccountSettings } from "@/lib/host/refresh-connected-account-settings";

const remoteHost = {
  ...keylessDirectoryPq,
  hostId: "remote-in-fleet",
  label: "Remote computer",
  kind: "remote",
  websocketUrl: "wss://relay.example.test/attach",
  version: "1.0.0",
  transportDialability: "dialable",
  publicKey: "11".repeat(32),
  owner: null,
  relayFuseGrace: false,
  sandbox: null,
  remoteStatus: {
    connectivity: "connectable",
    viewerReachability: "ok",
    clientCloud: "ok",
    updateState: "current",
    appVersion: null,
    lastSeenAt: null,
  },
} satisfies RemoteHostDirectoryEntry;

const remoteSessionPolicy: RemoteSessionAcquirePolicy = {
  proactiveWakeEligible: true,
};
const refreshRpcRegistry = defineVersionedRpcRegistry({
  "host.accountSettings.refresh":
    hostRpcRegistry["host.accountSettings.refresh"],
});

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function remoteIdentity(userId: string): RemoteSessionIdentity {
  const hostPublicKey = remoteHost.publicKey;
  const relayAttachUrl = remoteHost.websocketUrl;
  return {
    context: null,
    ...keylessSessionPq,
    hostId: remoteHost.hostId,
    userId,
    hostPublicKey,
    relayAttachUrl,
    authRecovery: "revalidate",
    authEpoch: "notification-refresh-context",
    openAuth: "session-grant-or-sign-in",
    localGeneration: "",
  };
}

type RefreshRpcRegistry = typeof refreshRpcRegistry;

interface FakeRemoteSession extends IRemoteSession<
  RefreshRpcRegistry,
  VersionedStreamRpcRegistry
> {
  readonly closeCalls: number;
}

function readyRemoteSession(): FakeRemoteSession {
  let closeCalls = 0;
  let closed = false;
  return {
    get closeCalls() {
      return closeCalls;
    },
    start: vi.fn(),
    isClosed: () => closed,
    isReady: () => !closed,
    noiseSuite: () => (closed ? null : 1),
    isSilentFor: () => false,
    sendUnary: vi.fn(() =>
      Promise.reject(
        new Error("remote refresh response is not used by this fake"),
      ),
    ),
    forceReconnect: vi.fn(),
    redialIfWaiting: vi.fn(),
    subscribe: vi.fn(() => {
      throw new Error("refresh must not open a stream subscription");
    }),
    subscribeAtVersion: vi.fn(() => {
      throw new Error("refresh must not open a stream subscription");
    }),
    subscribeWithParamsProvider: vi.fn(() => {
      throw new Error("refresh must not open a stream subscription");
    }),
    subscribeWithParamsProviderAtVersion: vi.fn(() => {
      throw new Error("refresh must not open a stream subscription");
    }),
    notifyBearerRotated: vi.fn(),
    notifyCloudVerdictChanged: vi.fn(),
    wake: vi.fn(),
    onClosed: () => () => undefined,
    subscribeAvailabilityRecovered: () => () => undefined,
    subscribeReadinessLost: () => () => undefined,
    isHostAttached: () => !closed,
    subscribeHostAttached: () => () => undefined,
    getMethodSupport: () => "supported",
    getMethodSchemaVersion: () => ({ major: 1, minor: 0 }),
    subscribeMethodSupport: () => () => undefined,
    terminalFatal: () => null,
    close: () => {
      closeCalls += 1;
      closed = true;
    },
  };
}

function makeBinding(
  entries: readonly HostDirectoryEntry[],
  list: () => Promise<readonly HostDirectoryEntry[]>,
  requestIds: string[],
  requestedHosts: string[],
): HostRuntimeBinding<HostRpcRegistry> {
  const hostClient = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) =>
      entries.find((entry) => entry.hostId === hostId) ?? null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `refresh-${requestIds.length}`,
      handlers: {
        "host.accountSettings.refresh": () => {
          requestIds.push("local-refresh");
          return {};
        },
      },
    }),
  });
  hostClient.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "test-bearer",
    }),
  );
  const resolveRequester = hostClient.createRequesterForHostId.bind(hostClient);
  vi.spyOn(hostClient, "createRequesterForHostId").mockImplementation(
    (hostId) => {
      if (hostId !== null) requestedHosts.push(hostId);
      return resolveRequester(hostId);
    },
  );
  return Object.assign(Object.create(null), {
    hostClient,
    directory: {
      list,
      refreshAfterJoinedMiss: () => undefined,
      findById: (hostId: string) =>
        entries.find((entry) => entry.hostId === hostId) ?? null,
    } satisfies Pick<
      HostRuntimeBinding<HostRpcRegistry>["directory"],
      "list" | "findById" | "refreshAfterJoinedMiss"
    >,
  }) as HostRuntimeBinding<HostRpcRegistry>;
}

afterEach(() => {
  retireAllRemoteSessions();
  resetHostStreamClientCacheForTest();
  vi.restoreAllMocks();
});

describe("refreshConnectedAccountSettings", () => {
  it("skips a remote session whose last owner closes during the deferred directory read", async () => {
    const requestIds: string[] = [];
    const requestedHosts: string[] = [];
    const identity = remoteIdentity("viewer-1");
    const session = readyRemoteSession();
    const sendUnary = vi.spyOn(session, "sendUnary");
    const owner = acquireRemoteSession(
      identity,
      remoteSessionPolicy,
      () => session,
    );
    const directoryEntries = deferred<readonly HostDirectoryEntry[]>();
    const listStarted = deferred<void>();
    const list = vi.fn(() => {
      listStarted.resolve();
      return directoryEntries.promise;
    });
    const entries = [remoteHost];
    const binding = makeBinding(entries, list, requestIds, requestedHosts);

    const refresh = refreshConnectedAccountSettings(
      binding,
      null,
      "viewer-1",
      () => true,
    );
    await listStarted.promise;
    owner.close();
    expect(remoteSessionRefCountForTest(identity)).toBe(0);
    expect(session.isClosed()).toBe(false);

    directoryEntries.resolve(entries);
    await refresh;

    expect(requestedHosts).toEqual([]);
    expect(requestIds).toEqual([]);
    expect(sendUnary).not.toHaveBeenCalled();
    expect(remoteSessionBorrowCountForTest(identity)).toBe(0);
  });

  it("borrows the matching viewer's remote session and releases the borrow when the refresh settles", async () => {
    const requestIds: string[] = [];
    const requestedHosts: string[] = [];
    const identity = remoteIdentity("viewer-1");
    const session = readyRemoteSession();
    const sendStarted = deferred<void>();
    const sendGate = deferred<void>();
    const sendUnary = vi.fn(async () => {
      sendStarted.resolve();
      await sendGate.promise;
      throw new Error("remote refresh response is not used by this fake");
    });
    session.sendUnary = sendUnary;
    const owner = acquireRemoteSession(
      identity,
      remoteSessionPolicy,
      () => session,
    );
    const entries = [remoteHost];
    const binding = makeBinding(
      entries,
      () => Promise.resolve(entries),
      requestIds,
      requestedHosts,
    );

    const refresh = refreshConnectedAccountSettings(
      binding,
      null,
      "viewer-1",
      () => true,
    );
    await sendStarted.promise;
    expect(remoteSessionBorrowCountForTest(identity)).toBe(1);
    expect(remoteSessionRefCountForTest(identity)).toBe(1);

    owner.close();
    expect(remoteSessionBorrowCountForTest(identity)).toBe(1);
    expect(remoteSessionRefCountForTest(identity)).toBe(0);
    sendGate.resolve();
    await refresh;

    expect(sendUnary).toHaveBeenCalledTimes(1);
    expect(remoteSessionBorrowCountForTest(identity)).toBe(0);
    expect(requestedHosts).toEqual([]);
    expect(requestIds).toEqual([]);
  });

  it("releases an owned remote-session borrow after a successful refresh send", async () => {
    const requestIds: string[] = [];
    const requestedHosts: string[] = [];
    const identity = remoteIdentity("viewer-1");
    const session = readyRemoteSession();
    const sendStarted = deferred<void>();
    const sendGate = deferred<void>();
    const sendUnary: FakeRemoteSession["sendUnary"] = async <
      Method extends keyof RefreshRpcRegistry & string,
    >(
      _method: Method,
    ) => {
      sendStarted.resolve();
      await sendGate.promise;
      // TS does not reduce the generic ResponseOfMethod mapping, so the concrete schema proves the value.
      return hostAccountSettingsRefreshV10.responseSchema.parse(
        {},
      ) as ResponseOfMethod<RefreshRpcRegistry, Method>;
    };
    const sendSpy = vi.fn(sendUnary);
    session.sendUnary = sendSpy;
    const owner = acquireRemoteSession(
      identity,
      remoteSessionPolicy,
      () => session,
    );
    const entries = [remoteHost];
    const binding = makeBinding(
      entries,
      () => Promise.resolve(entries),
      requestIds,
      requestedHosts,
    );

    const refresh = refreshConnectedAccountSettings(
      binding,
      null,
      "viewer-1",
      () => true,
    );
    await sendStarted.promise;
    expect(remoteSessionBorrowCountForTest(identity)).toBe(1);

    owner.close();
    expect(remoteSessionBorrowCountForTest(identity)).toBe(1);
    expect(remoteSessionRefCountForTest(identity)).toBe(0);
    expect(session.isClosed()).toBe(false);

    sendGate.resolve();
    await refresh;

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(remoteSessionBorrowCountForTest(identity)).toBe(0);
    expect(session.closeCalls).toBe(0);
    expect(session.isClosed()).toBe(false);
    expect(requestedHosts).toEqual([]);
    expect(requestIds).toEqual([]);
  });

  it("sends the ordinary refresh request through an already-connected local host", async () => {
    const requestIds: string[] = [];
    const requestedHosts: string[] = [];
    const localEntries: readonly HostDirectoryEntry[] = [mockLocalHostEntry];
    const localWebsocketUrl = mockLocalHostEntry.websocketUrl;
    if (localWebsocketUrl === null)
      throw new Error("expected the local websocket URL");
    const binding = makeBinding(
      localEntries,
      () => Promise.resolve(localEntries),
      requestIds,
      requestedHosts,
    );
    const identity: HostStreamClientIdentity = {
      kind: "local",
      hostId: mockLocalHostEntry.hostId,
      userId: "viewer-1",
      websocketUrl: localWebsocketUrl,
      publicKey: "",
      pqPublicKey: null,
      registrationRevision: null,
      grant: null,
      authnBaseUrl: "",
      authRecovery: "revalidate",
    };
    const client = new FakeStreamClient(true);
    const lease = acquireHostStreamClient(identity, () => client);
    if (lease === null) throw new Error("expected the local stream client");

    await refreshConnectedAccountSettings(
      binding,
      null,
      "viewer-1",
      () => true,
    );

    expect(requestedHosts).toEqual([mockLocalHostEntry.hostId]);
    expect(requestIds).toEqual(["local-refresh"]);
    lease.release();
  });

  it("does not refresh a ready remote session owned by another viewer and balances its borrow", async () => {
    const requestIds: string[] = [];
    const requestedHosts: string[] = [];
    const identity = remoteIdentity("another-viewer");
    const session = readyRemoteSession();
    const sendUnary = vi.spyOn(session, "sendUnary");
    const owner = acquireRemoteSession(
      identity,
      remoteSessionPolicy,
      () => session,
    );
    const entries = [remoteHost];
    const binding = makeBinding(
      entries,
      () => Promise.resolve(entries),
      requestIds,
      requestedHosts,
    );

    await refreshConnectedAccountSettings(
      binding,
      null,
      "viewer-1",
      () => true,
    );

    expect(sendUnary).not.toHaveBeenCalled();
    expect(remoteSessionRefCountForTest(identity)).toBe(1);
    expect(remoteSessionBorrowCountForTest(identity)).toBe(0);
    expect(requestedHosts).toEqual([]);
    expect(requestIds).toEqual([]);
    owner.close();
  });
});
