import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import "../../../__tests__/test-browser-apis";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  EnvironmentCloud,
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  acquireRemoteSession,
  liveRemoteSessionHostIds,
  remoteSessionBorrowCountForTest,
  remoteSessionRefCountForTest,
  retireAllRemoteSessions,
  type RemoteSessionIdentity,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import type { IRemoteSession } from "@traycer-clients/shared/host-transport/remote/remote-session";
import type { EnvironmentProposalsResponse } from "@traycer/protocol/host/environment/settings-proposals";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import {
  canonicalSettingValue,
  type SettingsSaveMapping,
} from "@traycer/protocol/host/environment/settings-save-mapping";
import {
  buildEnvironmentClient,
  hostEntryFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { AuthService } from "@/lib/auth/auth-service";
import { createAuthBoundHostDirectory } from "@/lib/host/auth-bound-host-directory";
import { HostRuntimeContext } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import type {
  SettingsSaveContext,
  SettingsSaveCoordinator,
} from "@/lib/environment/settings-save-coordinator";
import { settingsSaveMemoryKey } from "@/lib/persist";
import { SettingsSaveCoordinatorProvider } from "@/providers/settings-save-coordinator-provider";
import { useSettingsSaveCoordinator } from "@/providers/settings-save-coordinator-context";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsSaveMemoryStore } from "@/stores/settings/settings-save-memory-store";
import { QueryClient } from "@tanstack/react-query";

const ACCOUNT_A = "account-a";
const ACCOUNT_B = "account-b";
const ENVIRONMENT_ID = "environment-a";
const HOST_ID = "host-a";
const SHARING_GENERATION = 3;
const START_MS = 1_000_000;
const SECOND = 1_000;

const VARIABLE_VALUE = { value: "https://api.example" };
const VARIABLE_PUT: SettingsSaveMapping = {
  kind: "proposal",
  edit: {
    kind: "variable",
    key: "API_URL",
    os: "linux",
    operation: "put",
    value: VARIABLE_VALUE,
    canonicalValue: canonicalSettingValue(VARIABLE_VALUE),
  },
};

function contextFor(accountId: string): SettingsSaveContext {
  return {
    accountId,
    environmentId: ENVIRONMENT_ID,
    hostId: HOST_ID,
    sharingGeneration: SHARING_GENERATION,
    expectedLiveRevision: 7,
  };
}

function setAccount(userId: string): void {
  useAuthStore.setState({
    ...useAuthStore.getInitialState(),
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.test` },
    contextMetadata: { userId, username: userId },
  });
}

/** The cloud a settled hold would be applied through; no test here gets that far. */
const CLOUD: EnvironmentCloud = {
  authnBaseUrl: "https://authn.test/",
  bearer: { kind: "cloud", getBearerToken: () => "test-token" },
  onOriginSignIn: () => true,
  transport: () => Promise.reject(new Error("no hold is applied here")),
};

interface BindingHarness {
  readonly binding: HostRuntimeBinding<HostRpcRegistry>;
  /** The memory each `environment.proposals` read found installed. */
  readonly proposalReads: string[];
  /** The directory row of this window's own host, in place of the notified path. */
  readonly hosts: Map<string, HostDirectoryEntry>;
  readonly dispose: () => void;
}

interface BindingOptions {
  /** The directory row routes through the relay, not the local socket. */
  readonly remote: boolean;
  readonly cloud: EnvironmentCloud;
}

/**
 * A binding whose local host answers `environment.proposals` with nothing
 * listed. A binding that starts `connected: false` has a row without an
 * address, so the reconcile effect sees no connection until the row is put
 * back without a notification.
 */
function makeBindingHarness(
  connected: boolean,
  options: BindingOptions,
): BindingHarness {
  const proposalReads: string[] = [];
  const { client, hosts } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "environment.proposals": () => {
        proposalReads.push(
          useSettingsSaveMemoryStore.persist.getOptions().name ?? "",
        );
        return { proposals: [] };
      },
    },
  });
  if (!connected) {
    hosts.set(HOST_ID, { ...hostEntryFixture(HOST_ID), websocketUrl: null });
  }
  if (options.remote) {
    hosts.set(HOST_ID, { ...hostEntryFixture(HOST_ID), kind: "remote" });
  }
  const queryClient = new QueryClient();
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.test/sign-in",
    authnBaseUrl: "https://authn.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const authService = new AuthService({ runnerHost });
  const auth = Object.assign(authService, {
    environmentCloud: () => options.cloud,
    // This harness signs in through the auth store, so the coordinator's
    // account is read from there.
    chosenSignIn: () => ({
      ...AuthService.prototype.chosenSignIn.call(authService),
      userId: useAuthStore.getState().contextMetadata?.userId ?? null,
    }),
  });
  const directoryService = createAuthBoundHostDirectory({
    auth: authService,
    runnerHost,
    remoteFetcher: null,
    localHostIdSeeder: () => Promise.resolve(HOST_ID),
    onRegistryPollTick: null,
  });
  const directory = Object.assign(directoryService, {
    getLocalHostId: () => HOST_ID,
  });
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "provider-test-unused",
      handlers: {},
    }),
    singleAttemptMessenger: null,
    requestContextProvider: authService.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => HOST_ID,
    servingDecision: () => NO_SERVING_PEER_DECISION,
    connectionRegistry: null,
    onHostTokenRenewal: () => undefined,
  });
  return {
    binding: {
      runtime,
      hostClient: client,
      directory,
      auth,
      hostId: HOST_ID,
    },
    proposalReads,
    hosts,
    dispose: () => {
      runtime.dispose();
      directory.dispose();
      authService.dispose();
      queryClient.clear();
    },
  };
}

const harnesses: BindingHarness[] = [];

function bindingHarness(connected: boolean): BindingHarness {
  const harness = makeBindingHarness(connected, {
    remote: false,
    cloud: CLOUD,
  });
  harnesses.push(harness);
  return harness;
}

/** What a test reads of the provider's coordinator, the way a hook's scope holds it. */
interface CoordinatorProbe {
  readonly capture: (coordinator: SettingsSaveCoordinator | null) => void;
  readonly held: () => SettingsSaveCoordinator;
}

function coordinatorProbe(): CoordinatorProbe {
  let current: SettingsSaveCoordinator | null = null;
  return {
    capture: (coordinator) => {
      current = coordinator;
    },
    held: () => {
      if (current === null) throw new Error("No coordinator in context");
      return current;
    },
  };
}

function Probe(props: { readonly probe: CoordinatorProbe }): ReactNode {
  const coordinator = useSettingsSaveCoordinator();
  const { probe } = props;
  useEffect(() => {
    probe.capture(coordinator);
  }, [coordinator, probe]);
  return null;
}

function tree(
  binding: HostRuntimeBinding<HostRpcRegistry>,
  probe: CoordinatorProbe,
): ReactNode {
  return (
    <HostRuntimeContext.Provider value={binding}>
      <SettingsSaveCoordinatorProvider>
        <Probe probe={probe} />
      </SettingsSaveCoordinatorProvider>
    </HostRuntimeContext.Provider>
  );
}

async function rememberSave(
  coordinator: SettingsSaveCoordinator,
  accountId: string,
) {
  const beginning = await coordinator.begin(
    VARIABLE_PUT,
    contextFor(accountId),
    () => undefined,
  );
  if (beginning.kind !== "remembered") {
    throw new Error(`Expected a remembered save, got ${beginning.kind}`);
  }
  return beginning.ticket;
}

/** The bridge retargets the memory as the account changes; its rehydrate settles on the clock. */
async function memoryOf(accountId: string): Promise<void> {
  expect(useSettingsSaveMemoryStore.persist.getOptions().name).toBe(
    settingsSaveMemoryKey(accountId),
  );
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  window.localStorage.clear();
  useSettingsSaveMemoryStore.persist.setOptions({
    name: settingsSaveMemoryKey(null),
  });
  useSettingsSaveMemoryStore.persist.clearStorage();
  useSettingsSaveMemoryStore.setState({ records: {}, inFlight: {} });
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  setAccount(ACCOUNT_A);
  recordNegotiatedHostManifest(HOST_ID, {
    "environment.proposals": { major: 1, minor: 0 },
  });
  vi.useFakeTimers({ now: START_MS });
});

afterEach(() => {
  cleanup();
  retireAllRemoteSessions();
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const harness of harnesses.splice(0)) harness.dispose();
  resetNegotiatedManifests();
  useSettingsSaveMemoryStore.persist.clearStorage();
  useSettingsSaveMemoryStore.setState({ records: {}, inFlight: {} });
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  window.localStorage.clear();
});

describe("SettingsSaveCoordinatorProvider", () => {
  it("follows up a save, left unanswered, that began before a new binding through the new binding", async () => {
    const first = bindingHarness(false);
    const second = bindingHarness(false);
    const probe = coordinatorProbe();
    const view = render(tree(first.binding, probe));
    await memoryOf(ACCOUNT_A);
    const coordinator = probe.held();
    const ticket = await rememberSave(coordinator, ACCOUNT_A);

    view.rerender(tree(second.binding, probe));
    // Put back without a notification: no reconcile effect runs for it, so
    // only the follow-up the held coordinator arms can read it.
    second.hosts.set(HOST_ID, hostEntryFixture(HOST_ID));
    await coordinator.settle(ticket, false);
    await vi.advanceTimersByTimeAsync(2 * SECOND);

    expect(second.proposalReads).toHaveLength(1);
    expect(first.proposalReads).toEqual([]);
  });

  it("reads a host again once the signed-in account changes to one with its own save on that host", async () => {
    const harness = bindingHarness(true);
    const probe = coordinatorProbe();
    render(tree(harness.binding, probe));
    await memoryOf(ACCOUNT_A);
    const coordinator = probe.held();

    act(() => setAccount(ACCOUNT_B));
    await memoryOf(ACCOUNT_B);
    await rememberSave(coordinator, ACCOUNT_B);
    act(() => setAccount(ACCOUNT_A));
    await memoryOf(ACCOUNT_A);
    await rememberSave(coordinator, ACCOUNT_A);
    await vi.advanceTimersByTimeAsync(0);
    const readsBefore = harness.proposalReads.length;

    act(() => setAccount(ACCOUNT_B));
    await memoryOf(ACCOUNT_B);
    await vi.advanceTimersByTimeAsync(0);

    expect(harness.proposalReads.length).toBeGreaterThan(readsBefore);
    expect(harness.proposalReads.at(-1)).toBe(settingsSaveMemoryKey(ACCOUNT_B));
  });
});

const REMOTE_IDENTITY: RemoteSessionIdentity = {
  hostId: HOST_ID,
  userId: ACCOUNT_A,
  hostPublicKey: "host-public-key",
  relayAttachUrl: "wss://relay.test/attach",
  authRecovery: "revalidate",
  authEpoch: "lease-1",
  openAuth: "session-grant-or-sign-in",
};

const HELD_REVISION = 4;

/** `FOLLOW_UP_FIRST_MS` in `settings-save-coordinator.ts`: a remembered save's first read again. */
const FOLLOW_UP_FIRST_MS = 2_000;

const PROPOSED: EnvironmentProposalsResponse = {
  proposals: [
    {
      proposal: {
        proposalId: "proposal-api-url",
        environmentId: ENVIRONMENT_ID,
        hostId: HOST_ID,
        sharingGeneration: SHARING_GENERATION,
        kind: "variable",
        key: "API_URL",
        os: "linux",
        operation: "put",
        state: "proposed",
      },
      localOverride: false,
      deliveredRevision: 7,
    },
  ],
};

interface HeldCloud {
  readonly cloud: EnvironmentCloud;
  readonly sent: EnvironmentTransportRequest[];
}

/** An authn that holds the save's change and takes its apply. */
function cloudHolding(): HeldCloud {
  const sent: EnvironmentTransportRequest[] = [];
  const held: EnvironmentTransportAnswer = {
    status: 200,
    text: JSON.stringify({
      review: {
        hosts: [],
        needsYou: [
          {
            type: "held",
            heldId: "held-api-url",
            revision: HELD_REVISION,
            kind: "variable",
            key: "API_URL",
            os: "linux",
            hostId: HOST_ID,
            sharingGeneration: SHARING_GENERATION,
            hostName: "Host",
            heldAt: 100,
            live: null,
            op: "put",
            value: VARIABLE_VALUE,
          },
        ],
      },
    }),
  };
  return {
    sent,
    cloud: {
      ...CLOUD,
      transport: (request) => {
        sent.push(request);
        if (request.method === "GET" && request.url === REVIEW_URL)
          return Promise.resolve(held);
        if (request.method === "POST" && request.url === APPLY_URL)
          return Promise.resolve({ status: 200, text: "" });
        return Promise.reject(
          new Error(`unexpected ${request.method} ${request.url}`),
        );
      },
    },
  };
}

interface HeldSession {
  readonly session: IRemoteSession<
    VersionedRpcRegistry,
    VersionedStreamRpcRegistry
  >;
  /** The methods sent over it. */
  readonly sent: string[];
  readonly closeCalls: () => number;
}

/** A ready connection that answers `environment.proposals` with the host's proposal. */
function readySession(): HeldSession {
  const sent: string[] = [];
  let closeCalls = 0;
  const session: HeldSession["session"] = {
    start: vi.fn(),
    isClosed: () => closeCalls > 0,
    isReady: () => true,
    isSilentFor: () => false,
    sendUnary: vi.fn((method: string) => {
      sent.push(method);
      return Promise.resolve(PROPOSED as never);
    }),
    forceReconnect: vi.fn(),
    redialIfWaiting: vi.fn(),
    subscribe: vi.fn(() => {
      throw new Error("not exercised");
    }),
    subscribeAtVersion: vi.fn(() => {
      throw new Error("not exercised");
    }),
    subscribeWithParamsProvider: vi.fn(() => {
      throw new Error("not exercised");
    }),
    subscribeWithParamsProviderAtVersion: vi.fn(() => {
      throw new Error("not exercised");
    }),
    notifyBearerRotated: vi.fn(),
    notifyCloudVerdictChanged: vi.fn(),
    wake: vi.fn(),
    onClosed: () => () => undefined,
    subscribeAvailabilityRecovered: () => () => undefined,
    subscribeReadinessLost: () => () => undefined,
    isHostAttached: () => true,
    subscribeHostAttached: () => () => undefined,
    getMethodSupport: () => "supported",
    getMethodSchemaVersion: () => ({ major: 1, minor: 0 }),
    subscribeMethodSupport: () => () => undefined,
    terminalFatal: () => null,
    close: () => {
      closeCalls += 1;
    },
  };
  return { session, sent, closeCalls: () => closeCalls };
}

/** Another surface's hold on the connection to the computer. */
function holdFromAnotherSurface(held: HeldSession): void {
  acquireRemoteSession(
    REMOTE_IDENTITY,
    { proactiveWakeEligible: false },
    () => held.session,
  );
}

const ENVIRONMENT_URL = `https://authn.test/api/v3/environments/${ENVIRONMENT_ID}`;
const REVIEW_URL = `${ENVIRONMENT_URL}/review?include=operation`;
const APPLY_URL = `${ENVIRONMENT_URL}/review/held/held-api-url/apply`;

function appliedPosts(
  sent: readonly EnvironmentTransportRequest[],
): readonly EnvironmentTransportRequest[] {
  return sent.filter((request) => request.method === "POST");
}

/** Every request the cloud was sent: the held changes read, then the one apply. */
function cloudRequests(
  sent: readonly EnvironmentTransportRequest[],
): readonly { method: string; url: string; body: unknown }[] {
  return sent.map(({ method, url, body }) => ({ method, url, body }));
}

const READ_THEN_APPLY = [
  { method: "GET", url: REVIEW_URL, body: null },
  {
    method: "POST",
    url: APPLY_URL,
    body: { revision: HELD_REVISION, expectedLiveRevision: 7 },
  },
];

function noPromptOrToast(): void {
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  for (const notify of [
    toast.message,
    toast.success,
    toast.error,
    toast.info,
    toast.warning,
  ]) {
    expect(notify).not.toHaveBeenCalled();
  }
}

describe("SettingsSaveCoordinatorProvider on a computer reached through the relay", () => {
  function watchToasts(): void {
    for (const name of [
      "message",
      "success",
      "error",
      "info",
      "warning",
    ] as const) {
      vi.spyOn(toast, name);
    }
  }

  async function renderRemote(cloud: EnvironmentCloud) {
    const harness = makeBindingHarness(true, { remote: true, cloud });
    harnesses.push(harness);
    const probe = coordinatorProbe();
    render(tree(harness.binding, probe));
    await memoryOf(ACCOUNT_A);
    return { coordinator: probe.held(), harness };
  }

  it("reads the proposal over a connection another surface holds, applies it at the revision it names, and gives the connection back", async () => {
    watchToasts();
    const held = readySession();
    holdFromAnotherSurface(held);
    const { cloud, sent } = cloudHolding();
    const { coordinator, harness } = await renderRemote(cloud);
    const applied = vi.fn();

    const beginning = await coordinator.begin(
      VARIABLE_PUT,
      contextFor(ACCOUNT_A),
      applied,
    );
    if (beginning.kind !== "remembered") throw new Error(beginning.kind);
    await coordinator.settle(beginning.ticket, true);
    await vi.waitFor(() => expect(appliedPosts(sent)).toHaveLength(1));

    expect(held.sent).toContain("environment.proposals");
    expect(harness.proposalReads).toEqual([]);
    expect(cloudRequests(sent)).toEqual(READ_THEN_APPLY);
    expect(applied).toHaveBeenCalledTimes(1);
    expect(remoteSessionBorrowCountForTest(REMOTE_IDENTITY)).toBe(0);
    expect(remoteSessionRefCountForTest(REMOTE_IDENTITY)).toBe(1);
    expect(held.closeCalls()).toBe(0);
    noPromptOrToast();
  });

  it("reads and opens nothing while no connection is held, then applies the proposal when one becomes ready", async () => {
    watchToasts();
    const held = readySession();
    const { cloud, sent } = cloudHolding();
    const { coordinator, harness } = await renderRemote(cloud);

    const beginning = await coordinator.begin(
      VARIABLE_PUT,
      contextFor(ACCOUNT_A),
      () => undefined,
    );
    if (beginning.kind !== "remembered") throw new Error(beginning.kind);
    await coordinator.settle(beginning.ticket, true);
    // Through the first two follow-ups, 2 s and then 4 s more after it.
    await vi.advanceTimersByTimeAsync(3 * FOLLOW_UP_FIRST_MS);

    expect(held.sent).toEqual([]);
    expect(harness.proposalReads).toEqual([]);
    expect(sent).toEqual([]);
    expect(remoteSessionRefCountForTest(REMOTE_IDENTITY)).toBe(0);
    // Nor a session of this account under any other identity.
    expect(liveRemoteSessionHostIds(ACCOUNT_A)).toEqual([]);

    // The follow-ups ran and read nothing; the application follows the connection.
    act(() => holdFromAnotherSurface(held));
    await vi.waitFor(() => expect(appliedPosts(sent)).toHaveLength(1));

    expect(held.sent).toContain("environment.proposals");
    expect(cloudRequests(sent)).toEqual(READ_THEN_APPLY);
    expect(remoteSessionBorrowCountForTest(REMOTE_IDENTITY)).toBe(0);
    noPromptOrToast();
  });
});
