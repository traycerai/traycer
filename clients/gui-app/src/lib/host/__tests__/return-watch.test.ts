import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { createInProcessSelectionAuthorityClient } from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import type { SelectionAuthorityClient } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { SelectionEvidenceKernel } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import { silentAuthorityLog } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type { AwakeChatSandboxes } from "@/lib/host/awake-chat-sandboxes";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { mountReturnWatch } from "@/lib/host/return-watch";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";

const sessions = vi.hoisted(() => ({
  acquired: [] as string[],
  released: [] as string[],
  ready: new Set<string>(),
  readinessListeners: new Set<() => void>(),
}));

vi.mock("@/lib/host/host-messenger", () => ({
  buildRawHostMessengerForTarget: (params: {
    readonly target: { readonly hostId: string };
  }) => ({
    remoteTransport: {
      session: {
        start: () => sessions.acquired.push(params.target.hostId),
        close: () => sessions.released.push(params.target.hostId),
        isClosed: () => false,
        terminalFatal: () => null,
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
): { readonly dispose: () => void } {
  const directory = createDirectory(null);
  vi.spyOn(directory, "awaitsFirstListing").mockReturnValue(false);
  vi.spyOn(directory, "findById").mockImplementation((hostId) =>
    sandboxHostEntry(hostId, null),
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
  vi.spyOn(requestContextProvider, "current").mockReturnValue(context);
  return mountReturnWatch({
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
}

beforeEach(() => {
  sessions.acquired.length = 0;
  sessions.released.length = 0;
  sessions.ready.clear();
  sessions.readinessListeners.clear();
});

afterEach(() => {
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

describe("the return watch and awake sandboxes with a chat open", () => {
  it("dials one the selection does not name once on mount, and keeps the session once ready", () => {
    const awake = createAwake([SANDBOX]);
    const watch = mount(awake.sandboxes, createKernel());
    expect(sessions.acquired).toEqual([SANDBOX]);

    becomeReady(SANDBOX);
    awake.set([SANDBOX]);

    expect(sessions.acquired).toEqual([SANDBOX]);
    expect(sessions.released).toEqual([]);
    watch.dispose();
  });

  it("dials one that appears later, once", () => {
    const awake = createAwake([]);
    const watch = mount(awake.sandboxes, createKernel());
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
    const watch = mount(awake.sandboxes, createKernel());

    awake.set([OTHER_SANDBOX]);
    expect(sessions.released).toEqual([SANDBOX]);

    watch.dispose();
    expect(sessions.released).toEqual([SANDBOX, OTHER_SANDBOX]);
    expect(awake.listeners.size).toBe(0);
  });

  it("still watches a host the selection names when no sandbox is in the set", () => {
    const kernel = createKernel();
    vi.spyOn(kernel, "snapshot").mockReturnValue({
      ...kernel.snapshot(),
      returnWatchHostIds: [SANDBOX],
    });

    const watch = mount(createAwake([]).sandboxes, kernel);

    expect(sessions.acquired).toEqual([SANDBOX]);
    watch.dispose();
  });
});
