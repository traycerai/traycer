import { registeredHost } from "../test-support/listed-computer-entries";
import { DirectoryIssue } from "@traycer-clients/shared/host-client/ordered-directory";
import { clearHostKeyPinStore } from "@traycer-clients/shared/host-client/host-key-pin";
import { hostRegistryUrl } from "@traycer-clients/shared/host-client/remote-fetcher";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  harness,
  NEW_HOST_ID,
  PERSONAL_NEW,
  row,
  listOf,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";
import { runStagedSandbox } from "@/lib/sandboxes/staged-sandbox-run";
import { waitingSends } from "@/lib/host/send-interest";
import { createHostReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { RemoteStreamClient } from "@traycer-clients/shared/host-transport/remote/remote-stream-client";
import { openHostNotificationsStream } from "@/stores/notifications/host-notifications-store";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import { DefaultRequestContextProvider } from "@traycer-clients/shared/auth/request-context-provider";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type {
  RemoteHostDirectoryEntry,
  RemoteHostFetcher,
  RemoteHostFetchOutcome,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  fleetHost,
  routedHost,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { createInProcessSelectionAuthorityClient } from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import type {
  HostFleetRoute,
  SelectionAuthorityClient,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { SelectionEvidenceKernel } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import { silentAuthorityLog } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { TransportEvidenceRelay } from "@traycer-clients/shared/host-selection/transport-evidence";
import {
  acquireRemoteSession,
  retireAllRemoteSessions,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { RemoteSession } from "@traycer-clients/shared/host-transport/remote/remote-session";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { defineVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { OtherOriginDial } from "@/providers/other-origin-feed-admission";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type { AwakeChatSandboxes } from "@/lib/host/awake-chat-sandboxes";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { mountReturnWatch } from "@/lib/host/return-watch";
import { setMobileApp, setWebApp } from "@/lib/mobile-app";
import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";

const sessions = vi.hoisted(() => ({
  acquired: [] as string[],
  released: [] as string[],
  ready: new Set<string>(),
  waiting: new Set<string>(),
  readinessListeners: new Set<() => void>(),
  closed: new Map<string, "fatal" | "retryable">(),
}));

vi.mock("@/lib/host/host-messenger", () => ({
  HOST_STATUS_CREDENTIAL_RENEWAL_PROBE: Symbol("probe"),
  buildRawHostMessengerForTarget: (params: {
    readonly target: { readonly hostId: string };
  }) => ({
    remoteTransport: {
      session: {
        start: () => sessions.acquired.push(params.target.hostId),
        close: () => sessions.released.push(params.target.hostId),
        isClosed: () => sessions.closed.has(params.target.hostId),
        terminalFatal: () =>
          sessions.closed.get(params.target.hostId) === "fatal"
            ? { code: "team-membership-required" }
            : null,
      },
    },
  }),
}));

vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (orig) => ({
    ...(await orig<
      typeof import("@traycer-clients/shared/host-transport/remote/index")
    >()),
    hasReadyRemoteSession: (hostId: string) => sessions.ready.has(hostId),
    waitingRemoteSessionHostIds: () => sessions.waiting,
    subscribeRemoteSessionReadiness: (listener: () => void) => {
      sessions.readinessListeners.add(listener);
      return () => {
        sessions.readinessListeners.delete(listener);
      };
    },
  }),
);

const SANDBOX = "sandbox-host";
const OTHER_SANDBOX = "other-sandbox-host";

function createAwake(initial: ReadonlyArray<string>) {
  let hostIds = new Set(initial);
  const listeners = new Set<() => void>();
  const sandboxes: AwakeChatSandboxes = {
    read: () => hostIds,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    sandboxes,
    listeners,
    set(next: ReadonlyArray<string>): void {
      hostIds = new Set(next);
      for (const listener of listeners) listener();
    },
  };
}

const unattachedClient: SelectionAuthorityClient = {
  attach: () => Promise.reject(new Error("not exercised by this test")),
  reportEvidence: () => Promise.resolve(),
  onSelectionChanged: () => ({ dispose: () => undefined }),
  onLeasesChanged: () => ({ dispose: () => undefined }),
  onReattachRequired: () => ({ dispose: () => undefined }),
};

function createKernel(): SelectionEvidenceKernel {
  return new SelectionEvidenceKernel({
    client: unattachedClient,
    now: () => 0,
    log: silentAuthorityLog,
  });
}

function createDirectory(remoteFetcher: RemoteHostFetcher | null) {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: undefined,
  });
  return new HostDirectoryService({
    runnerHost,
    remoteFetcher,
    onRegistryPollTick: null,
    authContextId: () => "user-1",
    credentialGeneration: null,
    localHostIdSeeder: null,
  });
}

function mount(
  awake: AwakeChatSandboxes,
  kernel: SelectionEvidenceKernel,
  offlineHostId: string | null,
): { readonly dispose: () => void } {
  const directory = createDirectory(null);
  vi.spyOn(directory, "awaitsFirstListing").mockReturnValue(false);
  vi.spyOn(directory, "findById").mockImplementation((hostId) =>
    hostId === offlineHostId
      ? offlineSandboxHost(hostId)
      : sandboxHostEntry(hostId, null),
  );
  return mountWithDirectory(awake, kernel, directory);
}

function mountWithDirectory(
  awake: AwakeChatSandboxes,
  kernel: SelectionEvidenceKernel,
  directory: HostDirectoryService,
) {
  const requestContextProvider = new DefaultRequestContextProvider({
    origin: "renderer",
  });
  const context = createRequestContextFixture({
    origin: "renderer",
    bearerToken: "token",
  });
  const current = vi
    .spyOn(requestContextProvider, "current")
    .mockReturnValue(context);
  const watch = mountReturnWatch({
    kernel,
    directory,
    awakeChatSandboxes: awake,
    requestContextProvider,
    registry: hostRpcRegistry,
    auth: {
      revalidateForReconnect: () =>
        Promise.reject(new Error("not exercised by this test")),
    },
    authnBaseUrl: "https://authn.traycer.invalid",
    hostTokens: createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    }),
    requestId: () => "request-1",
  });
  return { ...watch, current };
}

beforeEach(() => {
  sessions.acquired.length = 0;
  sessions.released.length = 0;
  sessions.ready.clear();
  sessions.closed.clear();
  sessions.waiting.clear();
  sessions.readinessListeners.clear();
});

afterEach(() => {
  setWebApp(false);
  setMobileApp(false);
  vi.restoreAllMocks();
});

function becomeReady(hostId: string): void {
  sessions.ready.add(hostId);
  for (const listener of sessions.readinessListeners) listener();
}

it("waits for the first listing when selection publishes the fleet over remembered rows", async () => {
  const clock = createFakeAuthorityClock(Date.now());
  const authority = createTestAuthority({
    initialFleet: { identityGeneration: 0, localHostId: null, hosts: [] },
    initialIdentityKey: "user-1",
    clock,
    poolConfigured: true,
  });
  const client = createInProcessSelectionAuthorityClient(
    authority.engine,
    silentAuthorityLog,
  );
  const kernel = new SelectionEvidenceKernel({
    client,
    now: () => clock.now(),
    log: silentAuthorityLog,
  });
  const listing = Promise.withResolvers<RemoteHostFetchOutcome>();
  const directory = createDirectory(() => listing.promise);
  const hosts = Array.from({ length: 133 }, (_, index) =>
    remoteEntry(`computer-${index}`, null),
  );
  function unavailable(
    row: RemoteHostDirectoryEntry,
    connectivity: "offline" | "unknown",
  ): RemoteHostDirectoryEntry {
    return {
      ...row,
      transportDialability: "not-dialable",
      remoteStatus: { ...row.remoteStatus, connectivity },
    };
  }
  await directory.startSeeded();
  directory.seedRememberedRows(
    "user-1",
    hosts.map((row, index) =>
      index % 2 === 0 ? row : unavailable(row, "unknown"),
    ),
  );
  await kernel.start();
  const watch = mountWithDirectory(
    createAwake([]).sandboxes,
    kernel,
    directory,
  );
  try {
    authority.fleet.publish(
      authority.identity.current().generation,
      null,
      hosts.map(({ hostId }) => fleetHost(hostId, "remote")),
    );
    expect(kernel.snapshot().returnWatchHostIds).toHaveLength(hosts.length);
    expect(directory.snapshot()).toHaveLength(hosts.length);
    expect(sessions.acquired).toEqual([]);

    const answered = directory.refresh();
    const online = hosts.slice(0, 8);
    listing.resolve({
      kind: "hosts",
      entries: [
        ...online,
        ...hosts.slice(online.length).map((row) => unavailable(row, "offline")),
      ],
    });
    await answered;
    expect(sessions.acquired.sort()).toEqual(
      online.map((row) => row.hostId).sort(),
    );
  } finally {
    watch.dispose();
    kernel.dispose();
    client.dispose();
    authority.dispose();
    directory.dispose();
  }
});

it("watches an admitted computer before the list can establish absence", async () => {
  const directory = createDirectory(() =>
    Promise.resolve({ kind: "not-asked" }),
  );
  await directory.start();
  const kernel = createKernel();
  const watch = mountWithDirectory(
    createAwake([SANDBOX, OTHER_SANDBOX]).sandboxes,
    kernel,
    directory,
  );
  const owner = { kind: "user", id: "user-1" } as const;
  const issue = new DirectoryIssue(
    hostRegistryUrl("https://authn.traycer.invalid"),
    {
      authority: {
        userId: owner.id,
        signal: new AbortController().signal,
        canAccess: () => true,
      },
      current: () => true,
      info: () => {},
    },
    false,
  );
  try {
    const view = await issue.accept([
      {
        ...registeredHost,
        status: remoteEntry(SANDBOX, null).remoteStatus,
        owner,
        hostId: SANDBOX,
        pqPublicKey: null,
        registrationRevision: "7",
      },
    ]);
    if (view.kind !== "partial") throw new Error(view.kind);
    directory.stageNativeListing(
      { identity: owner.id, credentialGeneration: 0 },
      1,
      view,
    )?.();
    expect(directory.completeHostIds()).toBeNull();
    expect(sessions.acquired).toEqual([SANDBOX]);
  } finally {
    issue.finish();
    watch.dispose();
    kernel.dispose();
    directory.dispose();
    clearHostKeyPinStore();
  }
});

it("watches a computer on a new session once the access it watched under ended", async () => {
  const row = { ...remoteEntry(SANDBOX, null), access: 1 };
  const rows = { current: [row] };
  const directory = createDirectory(() =>
    Promise.resolve({ kind: "hosts", entries: rows.current }),
  );
  await directory.start();
  const kernel = createKernel();
  const watch = mountWithDirectory(
    createAwake([SANDBOX]).sandboxes,
    kernel,
    directory,
  );
  try {
    expect(sessions.acquired).toEqual([SANDBOX]);
    rows.current = [{ ...row, access: 2 }];
    await directory.refresh();
    expect(sessions.released).toEqual([SANDBOX]);
    expect(sessions.acquired).toEqual([SANDBOX, SANDBOX]);
  } finally {
    watch.dispose();
    kernel.dispose();
    directory.dispose();
  }
});

describe("the return watch and awake sandboxes with a chat open", () => {
  it("dials one the selection does not name once on mount, and keeps the session once ready", () => {
    const awake = createAwake([SANDBOX]);
    const watch = mount(awake.sandboxes, createKernel(), null);
    expect(sessions.acquired).toEqual([SANDBOX]);

    becomeReady(SANDBOX);
    awake.set([SANDBOX]);

    expect(sessions.acquired).toEqual([SANDBOX]);
    expect(sessions.released).toEqual([]);
    watch.dispose();
  });

  it("dials one that appears later, once", () => {
    const awake = createAwake([]);
    const watch = mount(awake.sandboxes, createKernel(), null);
    expect(sessions.acquired).toEqual([]);

    awake.set([SANDBOX]);
    becomeReady(SANDBOX);
    awake.set([SANDBOX]);

    expect(sessions.acquired).toEqual([SANDBOX]);
    expect(sessions.released).toEqual([]);
    watch.dispose();
  });

  it("releases a session when its sandbox leaves the set, and the rest on dispose", () => {
    const awake = createAwake([SANDBOX, OTHER_SANDBOX]);
    const watch = mount(awake.sandboxes, createKernel(), null);

    awake.set([OTHER_SANDBOX]);
    expect(sessions.released).toEqual([SANDBOX]);

    watch.dispose();
    expect(sessions.released).toEqual([SANDBOX, OTHER_SANDBOX]);
    expect(awake.listeners.size).toBe(0);
  });

  it("skips the offline preferred computer and starts the fallback immediately on web", () => {
    setWebApp(true);
    const kernel = createKernel();
    vi.spyOn(kernel, "snapshot").mockReturnValue({
      ...kernel.snapshot(),
      effectiveHostId: OTHER_SANDBOX,
      returnWatchHostIds: [SANDBOX, OTHER_SANDBOX],
    });

    const watch = mount(createAwake([]).sandboxes, kernel, OTHER_SANDBOX);
    expect(sessions.acquired).toEqual([SANDBOX]);
    watch.dispose();
  });

  it.each([
    ["web", [SANDBOX, OTHER_SANDBOX], [OTHER_SANDBOX, SANDBOX]],
    ["web", [OTHER_SANDBOX], [OTHER_SANDBOX]],
    ["web", [SANDBOX], [SANDBOX]],
    ["desktop", [SANDBOX, OTHER_SANDBOX], [SANDBOX, OTHER_SANDBOX]],
    ["mobile", [SANDBOX, OTHER_SANDBOX], [SANDBOX, OTHER_SANDBOX]],
  ] as const)(
    "starts all watched hosts immediately on %s with watch list %j",
    (shell, returnWatchHostIds, expected) => {
      setWebApp(shell === "web");
      setMobileApp(shell === "mobile");
      const kernel = createKernel();
      vi.spyOn(kernel, "snapshot").mockReturnValue({
        ...kernel.snapshot(),
        effectiveHostId: OTHER_SANDBOX,
        returnWatchHostIds,
      });

      const watch = mount(createAwake([]).sandboxes, kernel, null);
      expect(sessions.acquired).toEqual(expected);
      becomeReady(returnWatchHostIds[0]);
      expect(sessions.acquired).toEqual(expected);
      watch.dispose();
    },
  );
});

describe("an idle, reachable fleet", () => {
  function fleet() {
    return fleetWithOwners(21, 0);
  }

  async function fleetWithOwners(personal: number, team: number) {
    const clock = createFakeAuthorityClock(0);
    const primary = "aa-primary";
    const ids = Array.from(
      { length: personal + team },
      (_, index) => "remote-" + index,
    );
    const hosts = [
      fleetHost(primary, "remote"),
      ...ids.map((id, index) => ({
        ...fleetHost(id, "remote"),
        teamOwned: index >= personal,
      })),
    ];
    const a = createTestAuthority({
      clock,
      initialIdentityKey: "user-1",
      initialFleet: { identityGeneration: 0, localHostId: null, hosts },
    });
    a.fleet.publishRegistry(0, null, hosts, [primary, ...ids]);
    const reattach = vi.spyOn(a.engine, "onReattachRequired");
    const client = createInProcessSelectionAuthorityClient(
      a.engine,
      silentAuthorityLog,
    );
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => clock.now(),
      log: silentAuthorityLog,
    });
    const reports = vi.spyOn(client, "reportEvidence");
    await kernel.start();
    const establish = (id: string, sessionId: string) =>
      kernel.sessionEstablished(id, sessionId, "remote-relay", "instance");
    establish(primary, "primary");
    const directory = createDirectory(null);
    vi.spyOn(directory, "awaitsFirstListing").mockReturnValue(false);
    vi.spyOn(directory, "findById").mockImplementation((id) =>
      remoteEntry(id, null),
    );
    const watch = mountWithDirectory(
      createAwake([]).sandboxes,
      kernel,
      directory,
    );
    const dispose = () => {
      watch.dispose();
      kernel.dispose();
      a.dispose();
    };
    const publishRoute = (id: string, route: HostFleetRoute) =>
      a.fleet.publishRegistry(
        0,
        null,
        hosts.map((host) =>
          host.hostId === id ? routedHost(id, route) : host,
        ),
        [primary, ...ids],
      );
    return {
      ids,
      clock,
      kernel,
      reattach,
      reports,
      establish,
      publishRoute,
      dispose,
    };
  }

  it.each([
    "relay",
    "relay-unconfirmed",
    "relay-recovery",
    "relay-refused",
  ] as const)(
    "does not restart a healthy relay retired during a %s listing, but watches an actual loss",
    async (route) => {
      const { clock, kernel, establish, publishRoute, dispose } = await fleet();
      const id = "remote-1";
      try {
        establish(id, "healthy");
        clock.advance(59_000);
        publishRoute(id, route);
        clock.advance(1_000);
        kernel.relayRetired(id, "healthy");
        clock.advance(1_000);
        publishRoute(id, "relay");
        clock.advance(89_000);
        expect(sessions.acquired).toEqual([]);
        establish(id, "reader");
        publishRoute(id, route);
        kernel.sessionLost(id, "reader", "remote-relay");
        publishRoute(id, "relay");
        clock.advance(89_999);
        expect(sessions.acquired).toEqual([]);
        clock.advance(1);
        expect(sessions.acquired).toEqual([id]);
        establish(id, "back");
        expect(sessions.released).toEqual([id]);
      } finally {
        dispose();
      }
    },
  );

  it.each(["cloud returns", "binding closes first"])(
    "ends five startup copy feeds when %s",
    async (order) => {
      const { ids, clock, kernel, dispose } = await fleetWithOwners(5, 0);
      const evidence = new TransportEvidenceRelay();
      const unbind = evidence.bind(kernel);
      const retired = vi.spyOn(kernel, "relayRetired");
      const lost = vi.spyOn(kernel, "sessionLost");
      const listeners = new Set<() => void>();
      let copyVersion: number | null = 7;
      const feeds = ids.map((hostId) => {
        const relay = new FakeRelayHost();
        relay.streamManifest = buildStreamManifest(
          hostStreamRpcRegistry,
          SERVES_EVERY_INSTALLED_MAJOR,
        );
        const demand = new OtherOriginDial(hostId, () => copyVersion !== null);
        const unmount = demand.mount();
        const attachBaseUrl = "wss://relay.test/attach";
        const view = acquireRemoteSession(
          {
            context: null,
            hostId,
            userId: "user-1",
            authEpoch: "lease",
            hostPublicKey: Buffer.from(relay.hostStaticPublicKey).toString(
              "hex",
            ),
            hostPqPublicKey: relay.hostPqPublicKeyWire,
            relayAttachUrl: attachBaseUrl,
            authRecovery: "revalidate",
            openAuth: "session-grant-or-sign-in",
            localGeneration: "",
          },
          { proactiveWakeEligible: false, dialDemand: demand },
          (hasObserver, _identityCurrent, dialDemand) =>
            new RemoteSession({
              hostId,
              attachBaseUrl,
              hasObserver,
              dialDemand,
              hostStaticPublicKey: relay.hostStaticPublicKey,
              hostStaticPqPublicKey: relay.hostPqPublicKeyBytes,
              grantProvider: () =>
                Promise.resolve({
                  kind: "ok",
                  grant: { grant: "test-grant", expiresInSeconds: 300 },
                }),
              releasedSignOn: null,
              hostToken: () => "test-host",
              auth: null,
              door: null,
              showsNobodySignedIn: false,
              clock: null,
              rpcRegistry: defineVersionedRpcRegistry({}),
              streamRegistry: hostStreamRpcRegistry,
              webSocketFactory: relay.factory,
              requestId: () => "request",
              clientIdentity: TEST_CLIENT_IDENTITY,
              livenessProbe: null,
              evidence,
            }),
        );
        const ready = new Promise<void>((resolve) => {
          const off = view.subscribeAvailabilityRecovered(() => {
            off();
            resolve();
          });
        });
        demand.start(false);
        const closeFeed = openHostNotificationsStream(
          createHostReconnectEngine(),
          new RemoteStreamClient(view),
          null,
          {
            windowId: "",
            now: () => clock.now(),
            displayChannelEmission: () => undefined,
            onFeedFrame: () => undefined,
            onPresenceChanged: () => undefined,
            onStreamOpened: () => undefined,
            cloudLane: {
              serving: () => false,
              copyVersion: () => copyVersion,
              subscribe: (listener) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
              },
            },
            role: {
              kind: "otherOrigin",
              hostId,
              onNotServed: () => {
                throw new Error("Expected a copy feed");
              },
            },
          },
        );
        return { view, closeFeed, ready, unmount, demand };
      });
      try {
        await Promise.all(feeds.map((feed) => feed.ready));
        clock.advance(4500);
        // When cloud delivery returns the store withdraws the copy report
        // before React releases the binding. Plain unmount reverses the order.
        const withdrawn = order === "cloud returns";
        if (withdrawn) {
          copyVersion = null;
          for (const notify of listeners) notify();
        }
        for (const { view, closeFeed, demand, unmount } of feeds) {
          expect(view.isHostAttached()).toBe(true);
          unmount();
          expect(demand.read()).toBe("waiting");
          view.close();
          expect(view.isClosed()).toBe(true);
          closeFeed();
        }
        clock.advance(89_999);
        expect(sessions.acquired).toEqual([]);
        clock.advance(1);
        expect.soft(sessions.acquired).toEqual(withdrawn ? [] : ids);
        expect
          .soft(
            kernel
              .snapshot()
              .leases.filter((l) => l.dead?.reason === "offline"),
          )
          .toHaveLength(withdrawn ? 0 : 5);
        expect(retired).toHaveBeenCalledTimes(withdrawn ? 5 : 0);
        expect(lost).toHaveBeenCalledTimes(withdrawn ? 0 : 5);
        clock.advance(90_000);
        expect(sessions.acquired).toEqual(withdrawn ? [] : ids);
      } finally {
        for (const feed of feeds) feed.unmount();
        unbind();
        retireAllRemoteSessions();
        dispose();
      }
    },
  );

  it.each([
    { personal: 21, team: 0, recovered: 0 },
    { personal: 5, team: 15, recovered: 5 },
  ])(
    "does not reopen $personal personal and $team team computers after $recovered early recoveries",
    async ({ personal, team, recovered }) => {
      const { ids, clock, kernel, establish, dispose } = await fleetWithOwners(
        personal,
        team,
      );
      try {
        let count = 0;
        const answer = (hostId: string) => {
          const session = "answer-" + count++;
          establish(hostId, session);
          clock.schedule(60_000, () => kernel.relayRetired(hostId, session));
        };
        // The first five connections dropped during startup and returned
        // while their original editor cutoffs were still running.
        const early = ids.slice(0, recovered);
        early.forEach((id) => establish(id, "early-" + id));
        clock.advance(4_340);
        early.forEach((id) =>
          kernel.sessionLost(id, "early-" + id, "remote-relay"),
        );
        clock.advance(1_000);
        ids.forEach(answer);
        let seen = 0;
        const offline = new Set<string>();
        for (let second = 1; second <= 780; second++) {
          clock.advance(1000);
          for (const lease of kernel.snapshot().leases) {
            if (lease.dead?.reason === "offline") offline.add(lease.hostId);
          }
          for (const id of sessions.acquired.slice(seen)) answer(id);
          seen = sessions.acquired.length;
        }
        expect.soft(sessions.acquired).toHaveLength(0);
        expect(offline.size).toBe(0);
        expect(kernel.snapshot().leases.some((l) => l.status === "dead")).toBe(
          false,
        );
      } finally {
        dispose();
      }
    },
  );

  it.each([true, false])(
    "bounds a held grant, including demand before idle close (%s)",
    async (early) => {
      const { clock, kernel, establish, dispose } = await fleet();
      const id = "remote-1";
      const wait = () => {
        sessions.waiting.add(id);
        for (const listener of sessions.readinessListeners) listener();
      };
      try {
        establish(id, "old");
        if (early) wait();
        kernel.relayRetired(id, "old");
        if (!early) {
          clock.advance(160_000);
          expect(sessions.acquired).toEqual([]);
          wait();
        }
        clock.advance(89_999);
        wait();
        expect(sessions.acquired).toEqual([]);
        clock.advance(1);
        expect(sessions.acquired).toEqual([id]);
        establish(id, "returned");
        expect(sessions.released).toEqual([id]);
      } finally {
        dispose();
      }
    },
  );

  it("checks a grant on admission and again on a same-viewer attach without extending the wait", async () => {
    const { clock, kernel, reattach, reports, establish, dispose } =
      await fleet();
    const id = "remote-1";
    const notify = () => {
      for (const listener of sessions.readinessListeners) listener();
    };
    const requests = () =>
      reports.mock.calls.filter(([report]) => report.kind === "relay-demand");
    try {
      establish(id, "sibling");
      sessions.waiting.add(id);
      notify();
      sessions.waiting.delete(id);
      kernel.relayRetired(id, "sibling");
      clock.advance(160_000);
      expect(requests()).toHaveLength(0);
      expect(sessions.acquired).toEqual([]);
      sessions.waiting.add(id);
      notify();
      notify();
      expect(requests()).toHaveLength(1);
      clock.advance(30_000);
      reattach.mock.calls[0]?.[0]({ revision: 1000 });
      await vi.waitFor(() => expect(requests()).toHaveLength(2));
      clock.advance(59_999);
      expect(sessions.acquired).toEqual([]);
      clock.advance(1);
      expect(sessions.acquired).toEqual([id]);
    } finally {
      dispose();
    }
  });

  it("keeps the ordinary deadline after a session is lost across sleep", async () => {
    vi.useFakeTimers();
    const { clock, kernel, establish, dispose } = await fleet();
    const id = "remote-1";
    try {
      establish(id, "old");
      kernel.noteSuspended();
      kernel.relayRetired(id, "old");
      clock.advance(150_000);
      expect(sessions.acquired).toEqual([]);
      kernel.noteResumed();
      vi.runAllTimers();
      clock.advance(89_999);
      expect(sessions.acquired).toEqual([]);
      clock.advance(1);
      expect(sessions.acquired).toEqual([id]);
      establish(id, "back");
      expect(sessions.released).toEqual([id]);
    } finally {
      dispose();
      vi.useRealTimers();
    }
  });
});

it("spends one discovery read for overlapping arrivals, then uses a later listing only for the live sender", async () => {
  let rows: RemoteHostDirectoryEntry[] = [];
  const fetcher = vi.fn<RemoteHostFetcher>(() =>
    Promise.resolve({ kind: "hosts", entries: rows }),
  );
  const directory = createDirectory(fetcher);
  await directory.startSeeded();
  await directory.refresh();
  const kernel = createKernel();
  const watch = mountWithDirectory(
    createAwake([]).sandboxes,
    kernel,
    directory,
  );
  const sends = waitingSends(directory);
  const userId = createRequestContextFixture({}).identity.userId;
  let current = true;
  const a = sends.hold(directory, {
    hostId: SANDBOX,
    userId,
    current: () => current,
  });
  const b = sends.hold(directory, {
    hostId: OTHER_SANDBOX,
    userId,
    current: () => true,
  });
  const refresh = vi.spyOn(directory, "refresh");
  try {
    a.observe("arriving");
    await refresh.mock.results[0]?.value;
    b.observe("arriving");
    a.observe("arriving");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(sessions.acquired).toEqual([]);
    current = false;
    rows = [remoteEntry(SANDBOX, null), remoteEntry(OTHER_SANDBOX, null)];
    await directory.refresh();
    expect(sessions.acquired).toEqual([OTHER_SANDBOX]);
    b.release();
    expect(sessions.released).toEqual([OTHER_SANDBOX]);
  } finally {
    a.release();
    b.release();
    watch.dispose();
    kernel.dispose();
    directory.dispose();
  }
});

async function pendingWatch() {
  let listing = 0;
  const directory = createDirectory(() =>
    Promise.resolve({
      kind: "hosts",
      entries: [
        { ...remoteEntry(SANDBOX, null), label: "listing-" + ++listing },
      ],
    }),
  );
  await directory.startSeeded();
  await directory.refresh();
  const kernel = createKernel();
  const awake = createAwake([]);
  const watch = mountWithDirectory(awake.sandboxes, kernel, directory);
  const hold = waitingSends(directory).hold(directory, {
    userId: createRequestContextFixture({}).identity.userId,
    hostId: SANDBOX,
    current: () => true,
  });
  onTestFinished(() => {
    hold.release();
    watch.dispose();
    kernel.dispose();
    directory.dispose();
  });
  return { hold, awake, watch, directory };
}

it.each(["dialing", "parked", "live", "fatal", "retryable"] as const)(
  "only retains a matching %s watch while the row is unknown",
  async (state) => {
    const { hold, awake } = await pendingWatch();
    hold.observe("unknown");
    expect(sessions.acquired).toEqual([]);
    hold.observe("eligible");
    if (state === "live") becomeReady(SANDBOX);
    if (state === "parked") sessions.waiting.add(SANDBOX);
    if (state === "fatal" || state === "retryable")
      sessions.closed.set(SANDBOX, state);
    hold.observe("unknown");
    expect(sessions.released).toEqual(state === "retryable" ? [SANDBOX] : []);
    expect(sessions.acquired).toEqual([SANDBOX]);
    if (state === "retryable") sessions.closed.delete(SANDBOX);
    hold.observe("eligible");
    const expected = state === "retryable" ? [SANDBOX, SANDBOX] : [SANDBOX];
    expect(sessions.acquired).toEqual(expected);
    hold.release();
    awake.set([]);
    expect(sessions.released).toEqual(expected);
  },
);

it("drops an old credential lease without redialing until the send has current evidence", async () => {
  const { hold, awake, watch } = await pendingWatch();
  hold.observe("eligible");
  hold.observe("unknown");
  watch.current.mockReturnValue(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "replacement",
    }),
  );
  awake.set([]);
  expect(sessions.released).toEqual([SANDBOX]);
  expect(sessions.acquired).toEqual([SANDBOX]);
  hold.observe("eligible");
  expect(sessions.acquired).toEqual([SANDBOX, SANDBOX]);
});

it("does not build for an unknown send on a directory retry, but allows independent demand", async () => {
  const { hold, awake, directory } = await pendingWatch();
  hold.observe("eligible");
  sessions.closed.set(SANDBOX, "fatal");
  hold.observe("unknown");
  await directory.refresh();
  expect(sessions.released).toEqual([SANDBOX]);
  expect(sessions.acquired).toEqual([SANDBOX]);
  sessions.closed.delete(SANDBOX);
  awake.set([SANDBOX]);
  expect(sessions.acquired).toEqual([SANDBOX, SANDBOX]);
});

it.each(["eligible", "gone"])(
  "replaces a retryable close only with live demand (%s)",
  async (interest) => {
    const { hold, awake } = await pendingWatch();
    hold.observe("eligible");
    sessions.closed.set(SANDBOX, "retryable");
    if (interest === "gone") hold.release();
    else awake.set([]);
    expect(sessions.released).toEqual([SANDBOX]);
    expect(sessions.acquired).toEqual(
      interest === "gone" ? [SANDBOX] : [SANDBOX, SANDBOX],
    );
  },
);

it("starts one normal session during creation without handing off the Send", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const locks = installFakeWebLocks();
  onTestFinished(locks.restore);
  const id = crypto.randomUUID();
  const key = pendingSendSurfaceKey(id);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
  usePendingSandboxSendStore.getState().add(pendingSend({ id }));
  const owner = holdPendingSandboxSendOwnership(id);
  await owner.ready;
  let reads = 0;
  const directory = createDirectory(() =>
    Promise.resolve({
      kind: "hosts",
      entries: [
        ++reads <= 2
          ? offlineSandboxHost(NEW_HOST_ID)
          : sandboxHostEntry(NEW_HOST_ID, { id: "team", name: "Team" }),
      ],
    }),
  );
  await directory.start();
  const kernel = createKernel();
  const watch = mountWithDirectory(
    createAwake([]).sandboxes,
    kernel,
    directory,
  );
  const context = createRequestContextFixture({
    origin: "renderer",
    bearerToken: "token",
  });
  watch.current.mockReturnValue({
    ...context,
    identity: { ...context.identity, userId: "user-1" },
  });
  const hold = waitingSends(directory).hold(directory, {
    sendId: id,
    userId: "user-1",
    hostId: NEW_HOST_ID,
    current: () => true,
  });
  onTestFinished(() => {
    hold.release();
    watch.dispose();
    kernel.dispose();
    directory.dispose();
    useStagedSandboxStore.getState().cancel(key);
    owner.release();
    usePendingSandboxSendStore.setState({ sends: {} });
    useAuthStore.getState().setSignedOut();
  });
  hold.observe("eligible");
  const { deps } = harness(
    { lists: [listOf(row({ state: "creating" }))] },
    true,
    0,
  );
  useStagedSandboxStore.getState().stage(key, PERSONAL_NEW);
  useStagedSandboxStore.getState().report(key, { sendTaken: true });
  const readSettings = vi.fn(deps.readSettings);
  void runStagedSandbox(
    key,
    false,
    { taskId: null, resume: false },
    {
      ...deps,
      readSettings,
      userId: "user-1",
      directory,
      now: Date.now,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    },
  );
  await vi.advanceTimersByTimeAsync(4_500);
  expect(sessions.acquired).toEqual([NEW_HOST_ID]);
  expect(readSettings).not.toHaveBeenCalled();
  expect(useStagedSandboxStore.getState().bySurface[key]?.phase).toBe(
    "creating",
  );
});
