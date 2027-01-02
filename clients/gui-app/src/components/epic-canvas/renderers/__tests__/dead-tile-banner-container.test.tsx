import { RETURN_TO_TARGET_STABILITY_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import type { CloneChatOnHostSwitchArgs } from "@/lib/commands/actions/clone-chat-on-host-switch";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { ChatDeadTileBannerContainer } from "@/components/epic-canvas/renderers/chat-tile";
import { ChangeHostDialogMount } from "@/components/epic-canvas/renderers/change-host-dialog-mount";
import { openMovedChatTab } from "@/hooks/chats/__tests__/chat-move-hosts-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { closeChangeHost } from "@/stores/chats/change-host-dialog-store";
import type { ChatDeadTileBannerReason } from "@/components/epic-canvas/renderers/dead-tile-banner";
import { TestEpicSessionWrapper } from "@/components/epic-canvas/__tests__/test-epic-session";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  createEpicSessionTestHarness,
  type EpicHarnessSeed,
  type TestEpicHarness,
} from "@/components/epic-canvas/__tests__/test-epic-session-harness";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { TaskSandboxHost } from "@/hooks/epic/use-task-sandbox-end";
import type { SandboxConfigurations } from "@/hooks/sandboxes/use-sandbox-configurations";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useChatRunSettings } from "@/hooks/chats/use-chat-run-settings-query";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { useAuthStore } from "@/stores/auth/auth-store";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { IHostDirectoryService } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { CollaboratorEntry } from "@traycer/protocol/host/epic/unary-schemas";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  listedCloneComputer,
  listedCloneSession,
} from "./listed-clone-wire-test-support";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  bindAccountPreferences,
  boundAccountPreferences,
} from "@/lib/persist/preference-storage";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import type { EnvironmentListResponse } from "@traycer/protocol/host/environment/contracts";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import type { ChatContinueHereResponse } from "@traycer/protocol/host/chat-serving/index";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  poolEntry,
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  hasActiveTestSelectionAuthority,
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import {
  assertPoolTaskLanes,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
  type PoolTaskTransportSpy,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";

/*
 * THE OWNERSHIP WIRING, against the REAL container.
 *
 * The container reads the source owner from the epic's chat record and
 * the viewer from the auth store. Mock the clone offer's host and
 * mutation edges so the ownership comparison and fail-open default run.
 */

/** A computer the directory can address as the chat's own, for the cases that
 *  need the source reachable; `null` leaves it unaddressable. */
const addressableSource = vi.hoisted(
  (): { current: HostDirectoryEntry | null } => ({ current: null }),
);

/** The person the mock client speaks for; a clone's read is sent only for the
 *  viewer who pressed Clone. */
const requestContextUser = vi.hoisted(() => ({ current: "user-test" }));

/** What the chat's computer answers `epic.getChatRunSettings` with. */
const runSettingsAnswer = vi.hoisted(
  (): { current: ChatRunSettings | null } => ({ current: null }),
);

const MOCK_HOST_CLIENT = {
  createRequester: (entry: HostDirectoryEntry) => ({
    ...MOCK_HOST_CLIENT,
    getActiveHostId: () => entry.hostId,
    getActiveHost: () => entry,
  }),
  createRequesterForHostId: (hostId: string) => ({
    ...MOCK_HOST_CLIENT,
    getActiveHostId: () => hostId,
    getActiveHost: () => MOCK_HOST_DIRECTORY.findById(hostId),
  }),
  request: (method: string, params: unknown) => {
    cloneTargetState.continueRequest(method, params);
    if (method === "epic.getChatRunSettings")
      return Promise.resolve({ settings: runSettingsAnswer.current });
    return Promise.resolve(cloneTargetState.continueResponse);
  },
  requestWithOptions: (method: string, params: unknown) =>
    MOCK_HOST_CLIENT.request(method, params),
  getActiveHost: () => null,
  getActiveHostId: () => "host-test",
  resolveHostById: (hostId: string) => MOCK_HOST_DIRECTORY.findById(hostId),
  getRequestContextUserId: () => requestContextUser.current,
  getRequestContext: () => ({ userId: requestContextUser.current }),
  onChange: () => () => undefined,
};
const MOCK_HOST_DIRECTORY = {
  onChange: () => ({ dispose() {} }),
  awaitsFirstListing: () => false,
  getLocalHostId: () => null,
  getLocalEntry: () => null,
  findById: (hostId: string) => {
    if (hostId === POOL_HOST_ID) return poolEntry;
    return hostId === addressableSource.current?.hostId
      ? addressableSource.current
      : null;
  },
  knownHostIds: () => listedHosts().map((entry) => entry.hostId),
  list: () => Promise.resolve([]),
  refresh: () => Promise.resolve([]),
  refreshForEra: () => Promise.resolve([]),
  invalidateInFlightRefresh: () => undefined,
};
const WINDOW_COMPUTER = {
  hostId: "host-test",
  kind: "remote",
  teamOwned: false,
  route: "relay" as const,
} as const;
const cloneTargetState = vi.hoisted(() => ({
  client: null as {
    getActiveHost: () => HostDirectoryEntry | null;
    getActiveHostId: () => string;
  } | null,
  hasBinding: false,
  realClone: false,
  cloneAttempt: vi.fn<(args: CloneChatOnHostSwitchArgs) => void>(),
  continueRequest: vi.fn<(method: string, params: unknown) => void>(),
  continueResponse: {
    kind: "accepted",
    operationId: "00000000-0000-4000-8000-000000000001",
    ownerHostId: "team-host",
    ownerEpoch: 1,
    ownerUserId: "team-env",
  } as ChatContinueHereResponse,
  openTile: vi.fn<(intent: TileOpenIntent) => null>(),
  toast: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: cloneTargetState.toast }));
vi.mock("@/lib/host/use-durable-stream-transport", async (importOriginal) => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    ...(await importOriginal<
      typeof import("@/lib/host/use-durable-stream-transport")
    >()),
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});

// What tells a team sandbox's chat from a collaborator's: whether the build has
// a server pool, and what the team environment list answers. The list query is
// stubbed at its own seam; the ownership hook, the owner host's directory row
// and the banner copy stay real.
const environments = vi.hoisted(
  (): { pool: boolean; list: EnvironmentListResponse | undefined } => ({
    pool: false,
    list: undefined,
  }),
);

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        environments.pool
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.NO_POOL_HOST_RPC_TIER_PLAN,
    };
  },
);

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: environments.list }),
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => {
    if (cloneTargetState.realClone && listedWire !== null)
      return { directory: listedWire.directory, hostClient: listedWire.spine };
    return cloneTargetState.hasBinding
      ? { directory: MOCK_HOST_DIRECTORY, hostClient: MOCK_HOST_CLIENT }
      : null;
  },
  useOptionalHostClient: () => null,
  useHostDirectory: () => MOCK_HOST_DIRECTORY,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
  useHostClient: () => MOCK_HOST_CLIENT,
  useHostRuntimeClient: () => MOCK_HOST_CLIENT,
}));

vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importActual) => {
  const actual =
    await importActual<typeof import("@/hooks/epic/use-epic-chat-mutations")>();
  return {
    ...actual,
    useEpicCreateChatForHost: () => ({ mutate: vi.fn(), isPending: false }),
    useEpicCreateChatForHostClient: (
      client: HostClient<HostRpcRegistry> | null,
    ) =>
      cloneTargetState.realClone
        ? actual.useEpicCreateChatForHostClient(client)
        : { mutate: vi.fn(), isPending: false },
  };
});

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    if (hostId === null) return null;
    return cloneTargetState.realClone && listedWire !== null
      ? listedWire.spine.createRequesterForHostId(hostId)
      : cloneTargetState.client;
  },
}));

vi.mock("@/hooks/host/use-host-stream-client-for", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/host/use-host-stream-client-for")
  >()),
  useHostStreamClientFor: () => null,
  useHostStreamClientBindingFor: () => null,
}));

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => null,
  useStreamMethodSupport: () => null,
  useStreamMethodSchemaVersion: () => null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-test",
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: cloneTargetState.openTile }),
}));

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => vi.fn(),
}));

// The clone targets in the directory; empty unless a case seeds them. The
// chat's own host is `sandboxHookSources.hostEntry`.
const directoryList = vi.hoisted((): { rows: HostDirectoryEntry[] } => ({
  rows: [],
}));

function listedHosts(): HostDirectoryEntry[] {
  return sandboxHookSources.hostEntry === null
    ? directoryList.rows
    : [sandboxHookSources.hostEntry, ...directoryList.rows];
}

vi.mock("@/hooks/host/use-host-directory-list-query", () => {
  const useHostDirectoryList = () => ({
    data: listedHosts(),
    fetchStatus: "success",
  });
  return {
    useHostDirectoryList,
    useHostDirectoryListQuery: useHostDirectoryList,
  };
});

vi.mock(
  "@/lib/commands/actions/clone-chat-on-host-switch",
  async (importActual) => {
    const actual =
      await importActual<
        typeof import("@/lib/commands/actions/clone-chat-on-host-switch")
      >();
    return {
      ...actual,
      cloneChatOnHostSwitch: (args: CloneChatOnHostSwitchArgs) => {
        if (cloneTargetState.realClone)
          return actual.cloneChatOnHostSwitch(args);
        cloneTargetState.cloneAttempt(args);
        return () => undefined;
      },
    };
  },
);

// The container runs the real sandbox-state hook. Its external reads are
// controlled here so the tests can exercise both answered and offline hosts;
// by default the task names no sandbox.
const sandboxHookSources = vi.hoisted(
  (): {
    task: TaskSandboxHost;
    sandboxes: SandboxSummary[];
    configurations: SandboxConfigurations;
    hostEntry: HostDirectoryEntry | null;
    sampledNow: number;
  } => ({
    task: { kind: "other" },
    sandboxes: [],
    configurations: {
      configurations: [{ kind: "personal" }],
      teamEnvironmentIds: new Set<string>(),
      complete: true,
      personalEnvironmentId: null,
    },
    hostEntry: null,
    sampledNow: 0,
  }),
);

vi.mock("@/hooks/epic/use-task-sandbox-end", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/epic/use-task-sandbox-end")>();
  return {
    ...actual,
    useTaskSandboxHost: () => sandboxHookSources.task,
  };
});

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-list-query")
    >();
  return {
    ...actual,
    useSandboxRows: () => ({
      data: sandboxHookSources.sandboxes,
      isError: false,
      isLoading: false,
      refetch: () => undefined,
    }),
    useSandboxRow: (field: "hostId" | "id", id: string | null) =>
      sandboxHookSources.sandboxes.find((row) => row[field] === id),
  };
});

vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-configurations")
      >();
    return {
      ...actual,
      useSandboxConfigurations: () => sandboxHookSources.configurations,
    };
  },
);

vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-directory-entry")
    >();
  return {
    ...actual,
    useHostDirectoryEntry: () => sandboxHookSources.hostEntry,
  };
});

vi.mock("@/lib/relative-time", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/relative-time")>();
  return {
    ...actual,
    useSampledNow: () => sandboxHookSources.sampledNow,
  };
});

vi.mock("@/components/report-issue/report-issue-action", () => ({
  ReportIssueAction: () => null,
}));

const CHAT_ID = "chat-owned";
const VIEWER_USER_ID = "viewer-user";
const COLLABORATOR_USER_ID = "collaborator-user";

/** A listed chat row carrying `ownerUserId` - the local tier the container's
 *  owner lookup consults before any cloud row. */
function seedChatOwnedBy(ownerUserId: string): EpicHarnessSeed {
  return {
    title: "Ownership epic",
    artifactRecords: [],
    chats: [
      ownerUserId === VIEWER_USER_ID
        ? listedChatRecord({
            chatId: CHAT_ID,
            title: "Owned chat",
            parentChatId: null,
            ownerUserId,
            originHostId: "owner-host-1",
            docResident: true,
          })
        : {
            ...listedChatRecord({
              chatId: CHAT_ID,
              title: "Owned chat",
              parentChatId: null,
              ownerUserId,
              originHostId: "owner-host-1",
              docResident: false,
            }),
            origin: "foreign",
          },
    ],
  };
}

// One epic id (and harness) PER TEST: the session registry retains the most
// recent session per epic id across acquires, so a second
// test reusing the id can be handed the previous test's session - whose
// snapshot generation has moved on - and its installed role never lands.
// Distinct ids make every test's session its own.
let epicSeq = 0;
let activeHarness: {
  readonly epicId: string;
  readonly harness: TestEpicHarness;
} | null = null;
let taskOnPool: {
  readonly epicId: string;
  readonly transport: PoolTaskTransportSpy;
} | null = null;
// The Epic session's client, answering `epic.listCollaborators` with
// `collaboratorEntries`; absent unless a case installs it.
let collaboratorClient: HostClient<HostRpcRegistry> | null = null;
let listedWire: {
  readonly spine: HostClient<HostRpcRegistry>;
  readonly directory: IHostDirectoryService;
} | null = null;
let collaboratorEntries: CollaboratorEntry[] = [];
let accountSwitchSession: OpenedStoreForTest | null = null;

/** Installs a REAL client over a recording messenger as the session's. */
function installCollaboratorClient(queryClient: QueryClient): void {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-1",
    handlers: {
      "epic.listCollaborators": () => ({
        collaborators: collaboratorEntries,
        collaboratorsAvailable: true,
      }),
    },
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === "host-test" ? remoteEntry("host-test", null) : null,
    messenger,
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  recordNegotiatedHostMethods("host-test", ["epic.listCollaborators"]);
  collaboratorClient = client;
}

function renderContainer(input: {
  readonly epicId?: string;
  readonly ownerUserId: string;
  /**
   * The owner the mounting surface carries, mirroring the real foreign
   * mounts: the published tile threads its ref's `ownerUserId` and the
   * canvas substitution threads the fallback ref's. A collaborator's chat
   * has no other local source - the epic projection filters out records
   * that are not visible to the signed-in user, so the container's local
   * tier can never resolve a foreign owner from the doc. The own-chat case
   * passes `undefined` and exercises exactly that local tier.
   */
  readonly providedOwnerUserId: string | undefined;
  readonly showsPublishedCopy: boolean;
  readonly reason: ChatDeadTileBannerReason;
  readonly session?: OpenedStoreForTest;
  /** Mounted beside the container, inside the epic session. */
  readonly probe?: ReactNode;
  readonly renderExtraActions?: (inBanner: boolean) => ReactNode;
}) {
  if (!hasActiveTestSelectionAuthority()) {
    mountTestSelectionAuthority({
      hosts: [WINDOW_COMPUTER],
      readyComputers: [WINDOW_COMPUTER.hostId],
      pool: "disabled",
    });
  }
  const epicId = input.epicId ?? `epic-banner-container-${++epicSeq}`;
  const servesFromPool =
    useSelectionAuthorityStore.getState().servingPeer?.kind === "pool";
  if (input.session === undefined) {
    if (servesFromPool) {
      const previousWorker = getEpicRuntimeWorkerFactoryOverride();
      taskOnPool = {
        epicId,
        transport: installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST),
      };
      onTestFinished(() =>
        __setEpicRuntimeWorkerFactoryForTests(previousWorker),
      );
    } else {
      const harness = createEpicSessionTestHarness(epicId);
      harness.install(seedChatOwnedBy(input.ownerUserId), "editor");
      activeHarness = { epicId, harness };
    }
  }
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  if (collaboratorEntries.length > 0) installCollaboratorClient(queryClient);
  const container = (
    <EpicSessionHostClientContext
      value={collaboratorClient?.createRequesterForHostId("host-test") ?? null}
    >
      <ChatDeadTileBannerContainer
        epicId={epicId}
        tabId="tab-1"
        chatId={CHAT_ID}
        sourceHostId="owner-host-1"
        hostLabel="owner-host-1"
        reason={input.reason}
        showsPublishedCopy={input.showsPublishedCopy}
        testId="banner-under-test"
        sourceOwnerUserId={
          servesFromPool
            ? (input.providedOwnerUserId ?? input.ownerUserId)
            : input.providedOwnerUserId
        }
        renderExtraActions={input.renderExtraActions}
      />
      <ChangeHostDialogMount tabId="tab-1" />
    </EpicSessionHostClientContext>
  );

  const sessionSurface =
    input.session === undefined ? (
      <TestEpicSessionWrapper epicId={epicId}>
        {container}
        {input.probe ?? null}
      </TestEpicSessionWrapper>
    ) : (
      <EpicSessionContext value={input.session}>{container}</EpicSessionContext>
    );
  const rendered = render(
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider
          runnerHost={
            new MockRunnerHost({
              signInUrl: "https://example.com",
              authnBaseUrl: "https://auth.example.com",
              localHost: null,
              hosts: [],
              workspaceFolderPickerPaths: undefined,
              hasLocalHost: undefined,
              traycerCli: undefined,
            })
          }
        >
          {sessionSurface}
        </RunnerHostProvider>
      </QueryClientProvider>
    </TestRouterProvider>,
  );
  return rendered;
}

/**
 * The chat's tab on the task tab the container is drawn for, which the Change
 * host dialog needs. Opened once the epic session has settled.
 */
function openChatTab(): void {
  act(() => {
    openMovedChatTab({
      tabId: "tab-1",
      epicId: "epic-dialog",
      chatId: CHAT_ID,
      hostId: "owner-host-1",
    });
  });
}

/** Wait until the epic store holds the seeded snapshot and installed role. */
async function settleEpicSession(): Promise<void> {
  if (taskOnPool !== null) {
    await publishBannerTask(taskOnPool, POOL_HOST_ID, 0);
    expect(screen.getByTestId("banner-under-test")).toBeTruthy();
    return;
  }
  const harness = activeHarness;
  if (harness !== null) {
    await waitFor(() => {
      const state = getEpicSessionController()
        .readTabSnapshot(harness.epicId, harness.epicId)
        .handle?.store.getState();
      expect(state?.snapshotLoaded).toBe(true);
      expect(state?.permissionRole).toBe("editor");
      expect(state?.chatRecordListAuthoritative).toBe(true);
    });
    return;
  }
  const directSession = accountSwitchSession;
  expect(directSession).not.toBeNull();
  await waitFor(() => {
    const state = directSession?.store.getState();
    expect(state?.snapshotLoaded).toBe(true);
    expect(state?.permissionRole).toBe("editor");
  });
}

async function publishBannerTask(
  task: NonNullable<typeof taskOnPool>,
  hostId: string,
  workerIndex: number,
): Promise<void> {
  await waitFor(() => {
    expect(task.transport.sessions[workerIndex]?.status).toBeTruthy();
    expect(task.transport.sessions[workerIndex]?.state).toBeTruthy();
  });
  const session = task.transport.sessions[workerIndex];
  assertPoolTaskLanes(session, "expected complete task lanes for the banner");
  const epoch = `banner-task-${workerIndex}`;
  act(() => {
    session.status.onConnectionStatus("open", null, null, null);
    session.state.onConnectionStatus("open", null, null, null);
    session.status.onSnapshot(
      { ...poolStatusLaneSnapshot(epoch), permissionRole: "editor" },
      true,
    );
    session.state.onSnapshot(poolStateLaneSnapshot(epoch, "Ownership epic"));
  });
  await waitFor(() =>
    expect(
      getEpicSessionController().readTabSnapshot(task.epicId, task.epicId)
        .sessionHostId,
    ).toBe(hostId),
  );
}

beforeEach(() => {
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: VIEWER_USER_ID,
      userName: "Viewer",
      email: "viewer@example.com",
    },
    contextMetadata: { userId: VIEWER_USER_ID, username: "Viewer" },
  });
  cloneTargetState.client = null;
  cloneTargetState.hasBinding = false;
  cloneTargetState.realClone = false;
  cloneTargetState.cloneAttempt.mockReset();
  cloneTargetState.continueRequest.mockReset();
  cloneTargetState.continueResponse = {
    kind: "accepted",
    operationId: "00000000-0000-4000-8000-000000000001",
    ownerHostId: "team-host",
    ownerEpoch: 1,
    ownerUserId: "team-env",
  };
  cloneTargetState.openTile.mockReset();
  cloneTargetState.toast.mockReset();
  // The chat's computer is in the list and does not answer, unless a case
  // says it is gone.
  sandboxHookSources.hostEntry = remoteEntry("owner-host-1", null);
  useSelectionAuthorityStore.getState().reset();
});

afterEach(() => {
  cleanup();
  closeChangeHost("tab-1");
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  listedWire?.spine.dispose();
  listedWire = null;
  useSelectionAuthorityStore.getState().reset();
  activeHarness?.harness.teardown();
  activeHarness = null;
  taskOnPool = null;
  accountSwitchSession?.dispose();
  accountSwitchSession = null;
  __getOpenEpicRegistryForTests().disposeAll();
  environments.pool = false;
  environments.list = undefined;
  sandboxHookSources.task = { kind: "other" };
  sandboxHookSources.sandboxes = [];
  sandboxHookSources.configurations = {
    configurations: [{ kind: "personal" }],
    teamEnvironmentIds: new Set<string>(),
    complete: true,
    personalEnvironmentId: null,
  };
  sandboxHookSources.hostEntry = null;
  sandboxHookSources.sampledNow = 0;
  directoryList.rows = [];
  collaboratorClient?.dispose();
  collaboratorClient = null;
  collaboratorEntries = [];
  resetHostConnectionRegistryForTest();
});

describe("ChatDeadTileBannerContainer - clone target availability", () => {
  it("disables and ignores Clone while the pool has no usable computer target", async () => {
    mountTestSelectionAuthority({
      hosts: [WINDOW_COMPUTER],
    });
    const user = userEvent.setup();
    renderContainer({
      ownerUserId: VIEWER_USER_ID,
      providedOwnerUserId: undefined,
      showsPublishedCopy: false,
      reason: "chat-not-visible",
    });
    await settleEpicSession();

    const clone = await screen.findByRole("button", { name: "Clone" });
    expect(clone.hasAttribute("disabled")).toBe(true);
    await user.click(clone);
    expect(cloneTargetState.cloneAttempt).not.toHaveBeenCalled();
  });

  it("keeps Clone enabled and starts it on the serving computer", async () => {
    mountTestSelectionAuthority({
      hosts: [WINDOW_COMPUTER],
      readyComputers: [WINDOW_COMPUTER.hostId],
    });
    cloneTargetState.client = MOCK_HOST_CLIENT;
    cloneTargetState.hasBinding = true;
    const user = userEvent.setup();
    renderContainer({
      ownerUserId: VIEWER_USER_ID,
      providedOwnerUserId: undefined,
      showsPublishedCopy: false,
      reason: "chat-not-visible",
    });
    await settleEpicSession();

    const clone = await screen.findByRole("button", { name: "Clone" });
    expect(clone.hasAttribute("disabled")).toBe(false);
    await user.click(clone);
    expect(cloneTargetState.cloneAttempt).toHaveBeenCalledTimes(1);
    expect(cloneTargetState.cloneAttempt.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ targetHostId: "host-test" }),
    );
  });

  it("offers only Clone for a collaborator's chat its computer does not have", async () => {
    renderContainer({
      ownerUserId: COLLABORATOR_USER_ID,
      providedOwnerUserId: COLLABORATOR_USER_ID,
      showsPublishedCopy: false,
      reason: "chat-not-visible",
    });
    await settleEpicSession();
    expect(
      await screen.findAllByRole("button", { name: "Clone" }),
    ).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Change host" })).toBeNull();
  });

  it("offers Clone in an ordinary task and not in the assistant task", async () => {
    renderContainer({
      ownerUserId: VIEWER_USER_ID,
      providedOwnerUserId: undefined,
      showsPublishedCopy: false,
      reason: "chat-not-visible",
    });
    await settleEpicSession();
    expect(await screen.findByRole("button", { name: "Clone" })).toBeTruthy();
    cleanup();
    activeHarness?.harness.teardown();

    renderContainer({
      epicId: assistantTaskIdFor(VIEWER_USER_ID),
      ownerUserId: VIEWER_USER_ID,
      providedOwnerUserId: undefined,
      showsPublishedCopy: false,
      reason: "chat-not-visible",
    });
    await settleEpicSession();
    expect(await screen.findByText(/history isn.t available on/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
    expect(screen.getByRole("button", { name: "Change host" })).toBeTruthy();
  });
});

describe("ChatDeadTileBannerContainer - a pooled team chat whose host is gone", () => {
  function poolTeamChat(
    response: ChatContinueHereResponse,
  ): SelectionAuthorityFixture {
    environments.pool = true;
    environments.list = {
      environments: [
        {
          environmentId: "team-env",
          ownerKind: "organization",
          ownerId: "team-1",
          roomId: "room-team",
          label: "Team",
        },
      ],
    };
    directoryList.rows = [
      {
        ...remoteEntry("team-host", {
          ...sandboxFacts("team-1"),
          state: "awake",
        }),
        owner: { kind: "team", id: "team-1", name: "Team" },
      },
    ];
    sandboxHookSources.sandboxes = [
      sandboxSummaryFixture({
        id: "sbx-team",
        hostId: "team-host",
        displayName: "label-team-host",
        environmentId: "team-env",
      }),
    ];
    sandboxHookSources.hostEntry = null;
    cloneTargetState.client = Object.assign(
      MOCK_HOST_CLIENT.createRequester(directoryList.rows[0]),
      {
        requestWithSignal: (method: string) => {
          if (method !== "worktree.getBinding") throw new Error(method);
          return Promise.resolve({ binding: null, missingWorktreePaths: [] });
        },
      },
    );
    cloneTargetState.hasBinding = true;
    cloneTargetState.continueResponse = response;
    sandboxHookSources.configurations = {
      configurations: [{ kind: "personal" }],
      teamEnvironmentIds: new Set(["team-env"]),
      complete: true,
      personalEnvironmentId: null,
    };
    const authority = mountTestSelectionAuthority({
      hosts: [
        WINDOW_COMPUTER,
        {
          hostId: "team-host",
          kind: "remote",
          teamOwned: true,
          route: "relay" as const,
        },
      ],
      readyComputers: [WINDOW_COMPUTER.hostId, "team-host"],
      authenticatedSessions: true,
    });
    authority.goCold(WINDOW_COMPUTER.hostId);
    authority.connectComputer(WINDOW_COMPUTER.hostId);
    return authority;
  }

  function expectReturnDamping(authority: SelectionAuthorityFixture): void {
    const snapshot = authority.snapshot();
    expect(snapshot).toMatchObject({
      servingPeer: { kind: "pool" },
      effectiveHostId: null,
    });
    expect(
      snapshot.leases.find(({ hostId }) => hostId === WINDOW_COMPUTER.hostId)
        ?.status,
    ).toBe("ready");
  }

  it("moves a pooled read-only chat from its real banner onto the team's sandbox", async () => {
    const authority = poolTeamChat({
      kind: "accepted",
      operationId: "00000000-0000-4000-8000-000000000001",
      ownerHostId: "team-host",
      ownerEpoch: 1,
      ownerUserId: "team-env",
    });
    const user = userEvent.setup();
    renderContainer({
      ownerUserId: "team-env",
      providedOwnerUserId: "team-env",
      showsPublishedCopy: true,
      reason: "host-offline",
    });
    await settleEpicSession();
    expectReturnDamping(authority);

    openChatTab();
    await user.click(screen.getByRole("button", { name: "Change host" }));
    await user.click(screen.getByRole("button", { name: "Move to" }));
    await user.click(
      await screen.findByRole("option", { name: /label-team-host/ }),
    );
    const move = screen.getByRole<HTMLButtonElement>("button", {
      name: "Move",
    });
    await waitFor(() => expect(move.disabled).toBe(false));
    // The option and Move occupy different places. Two clicks at jsdom's
    // default (0, 0) are deliberately treated as a double click.
    await user.pointer({
      target: move,
      coords: { clientX: 40, clientY: 120 },
      keys: "[MouseLeft]",
    });

    await waitFor(() => {
      expect(cloneTargetState.openTile).toHaveBeenCalledTimes(1);
    });
    expect(cloneTargetState.continueRequest).toHaveBeenCalledWith(
      "chat.continueHere",
      expect.objectContaining({ chatId: CHAT_ID }),
    );
    const [intent] = cloneTargetState.openTile.mock.calls[0];
    expect(intent.node).toMatchObject({
      id: CHAT_ID,
      type: "chat",
      hostId: "team-host",
    });
    expect(intent).not.toHaveProperty("draft");
    expect(cloneTargetState.cloneAttempt).not.toHaveBeenCalled();

    const task = taskOnPool;
    if (task === null) throw new Error("expected a published pool task");
    act(() => {
      authority.advance(RETURN_TO_TARGET_STABILITY_MS);
    });
    await publishBannerTask(task, WINDOW_COMPUTER.hostId, 1);
    expect(screen.getByRole("button", { name: "Change host" })).toBeTruthy();
  });
});

const TEAM_ENVIRONMENTS: EnvironmentListResponse = {
  environments: [
    {
      environmentId: "team-env",
      ownerKind: "organization",
      ownerId: "team-1",
      roomId: "room-team",
      label: "Team",
    },
  ],
};

/** Makes the chat a team environment's, and names who owns it. */
function ownedByTeam(): string {
  environments.pool = true;
  environments.list = TEAM_ENVIRONMENTS;
  return "team-env";
}

const MOVERS = [
  ["its owner", () => VIEWER_USER_ID, "bot"],
  ["a team member", ownedByTeam, "agent"],
] as const;

describe("ChatDeadTileBannerContainer - a host that is gone", () => {
  it.each(MOVERS)(
    "offers %s Change host over a computer no longer listed",
    async (_who, owner, noun) => {
      cloneTargetState.hasBinding = true;
      sandboxHookSources.hostEntry = null;
      const ownerUserId = owner();
      renderContainer({
        ownerUserId,
        providedOwnerUserId: ownerUserId,
        showsPublishedCopy: false,
        reason: "host-offline",
      });
      await settleEpicSession();

      expect(screen.getByTestId("banner-under-test").textContent).toContain(
        `"owner-host-1" is no longer available. Continue this ${noun} on another computer.`,
      );
      openChatTab();
      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: "Change host" }));
      expect(
        await screen.findByRole("dialog", { name: `Move ${noun}` }),
      ).toBeTruthy();
      expect(cloneTargetState.cloneAttempt).not.toHaveBeenCalled();
    },
  );

  it("keeps a collaborator's sentence and Clone", async () => {
    cloneTargetState.hasBinding = true;
    sandboxHookSources.hostEntry = null;
    renderContainer({
      ownerUserId: COLLABORATOR_USER_ID,
      providedOwnerUserId: COLLABORATOR_USER_ID,
      showsPublishedCopy: false,
      reason: "host-offline",
    });
    await settleEpicSession();

    const text = screen.getByTestId("banner-under-test").textContent;
    expect(text).toContain("belongs to another collaborator");
    expect(text).not.toContain("is no longer available");
    expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Change host" })).toBeNull();
  });
});

describe("ChatDeadTileBannerContainer - ownership resolution", () => {
  it("keeps Clone after an account switch hides the creator row from the real epic table", async () => {
    const epicId = `epic-account-switch-${++epicSeq}`;
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: VIEWER_USER_ID,
        userName: "Viewer",
        email: "viewer@example.com",
      },
      contextMetadata: { userId: VIEWER_USER_ID, username: "Viewer" },
    });
    const lanes = createLaneSessionDriver({
      unaries: answeringWorkspaceContext(
        emptyWorkspaceContext({
          epicId,
          title: "Ownership epic",
          permissionRole: "editor",
        }),
      ),
      onLanesOpened: null,
    });
    accountSwitchSession = openStoreForTest({
      epicId,
      userId: null,
      factories: lanes.factories,
      writeCommand: null,
    });
    lanes.serve(
      laneTask({ title: "Ownership epic", permissionRole: "editor" }),
    );
    const creatorRow: CompatibleChatRecordSummary = {
      chatId: CHAT_ID,
      ownerUserId: "team-env",
      originHostId: "owner-host-1",
      title: "Owned chat",
      isTitleEditedByUser: false,
      parentChatId: null,
      createdAt: 0,
      updatedAt: 0,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision: 7,
      visibility: "task",
      origin: "own",
      docResident: false,
      evicted: false,
      pendingMove: false,
      initialPermissionMode: null,
      ownerEpoch: 0,
    };
    accountSwitchSession.store.getState().applyChatRecords([creatorRow], null);
    expect(
      accountSwitchSession.store.getState().chats.byId[CHAT_ID],
    ).toMatchObject({
      userId: "team-env",
      ownedByViewer: true,
    });
    renderContainer({
      epicId,
      ownerUserId: "team-env",
      providedOwnerUserId: "team-env",
      showsPublishedCopy: true,
      reason: "host-offline",
      session: accountSwitchSession,
    });
    await settleEpicSession();

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: COLLABORATOR_USER_ID,
          userName: "Collaborator",
          email: "collaborator@example.com",
        },
        contextMetadata: {
          userId: COLLABORATOR_USER_ID,
          username: "Collaborator",
        },
      });
    });

    expect(accountSwitchSession.store.getState().chats.allIds).toEqual([]);
    expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
  });

  it("resolves a collaborator's chat to the foreign copy and keeps Clone", async () => {
    renderContainer({
      ownerUserId: COLLABORATOR_USER_ID,
      providedOwnerUserId: COLLABORATOR_USER_ID,
      showsPublishedCopy: true,
      reason: "host-offline",
    });
    await settleEpicSession();

    const text = screen.getByTestId("banner-under-test").textContent;
    expect(text).toContain("belongs to another collaborator");
    // The two claims the incident banner made and this copy must not: the
    // machine's liveness, and a raw host id label.
    expect(text).not.toContain("is offline");
    expect(text).not.toContain("owner-host-1");
    expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
  });

  it("keeps the own-chat copy when the record's owner IS the signed-in user", async () => {
    renderContainer({
      ownerUserId: VIEWER_USER_ID,
      providedOwnerUserId: undefined,
      showsPublishedCopy: false,
      reason: "host-offline",
    });
    await settleEpicSession();

    expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
    openChatTab();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Change host" }));
    expect(
      await screen.findByRole("dialog", { name: "Move bot" }),
    ).toBeTruthy();
    expect(cloneTargetState.cloneAttempt).not.toHaveBeenCalled();
    const text = screen.getByTestId("banner-under-test").textContent;
    expect(text).toContain(
      'Continue this agent on another computer while "owner-host-1" is offline.',
    );
    expect(text).not.toContain("belongs to another collaborator");
  });

  it("says the connected computer when nothing names the host a clone lands on", async () => {
    renderContainer({
      ownerUserId: COLLABORATOR_USER_ID,
      providedOwnerUserId: COLLABORATOR_USER_ID,
      showsPublishedCopy: true,
      reason: "host-offline",
    });
    await settleEpicSession();

    expect(screen.getByTestId("banner-under-test").textContent).toContain(
      "Cloning creates your own bot on the connected computer.",
    );
  });

  it("names the connected computer a clone lands on once the directory labels it", async () => {
    directoryList.rows = [remoteEntry("host-test", null)];
    renderContainer({
      ownerUserId: COLLABORATOR_USER_ID,
      providedOwnerUserId: COLLABORATOR_USER_ID,
      showsPublishedCopy: true,
      reason: "host-offline",
    });
    await settleEpicSession();

    expect(screen.getByTestId("banner-under-test").textContent).toContain(
      "Cloning creates your own bot on label-host-test.",
    );
  });

  it("names the collaborator the task's list names, in the real container", async () => {
    collaboratorEntries = [
      {
        role: "editor",
        accessType: "direct",
        environmentId: null,
        grantedAt: 1,
        grantedBy: VIEWER_USER_ID,
        user: {
          userId: COLLABORATOR_USER_ID,
          profile: {
            displayName: "Ada Lovelace",
            email: "",
            avatarUrl: "",
            handle: "",
          },
        },
        team: null,
      },
    ];
    renderContainer({
      ownerUserId: COLLABORATOR_USER_ID,
      providedOwnerUserId: COLLABORATOR_USER_ID,
      showsPublishedCopy: true,
      reason: "host-offline",
    });
    await settleEpicSession();

    await waitFor(() => {
      expect(screen.getByTestId("banner-under-test").textContent).toContain(
        "This agent belongs to Ada Lovelace and runs on their computer, which isn't connected here.",
      );
    });
  });

  it("never claims a published copy the mounting surface is not showing", async () => {
    renderContainer({
      ownerUserId: COLLABORATOR_USER_ID,
      providedOwnerUserId: COLLABORATOR_USER_ID,
      showsPublishedCopy: false,
      reason: "host-offline",
    });
    await settleEpicSession();

    const text = screen.getByTestId("banner-under-test").textContent;
    expect(text).toContain("belongs to another collaborator");
    expect(text).not.toContain("published copy");
  });
});

describe("ChatDeadTileBannerContainer - an owner not yet told apart", () => {
  const OWNER_HOST_ID = "owner-host-1";

  it("keeps the own-chat copy, never a collaborator's, for a team's id while the team environment list has not answered", async () => {
    environments.pool = true;
    environments.list = undefined;
    renderContainer({
      ownerUserId: "env_team",
      providedOwnerUserId: "env_team",
      showsPublishedCopy: false,
      reason: "host-offline",
    });
    await settleEpicSession();

    const text = screen.getByTestId("banner-under-test").textContent;
    expect(text).not.toContain("belongs to another collaborator");
    expect(text).toContain(
      'Continue this agent on another computer while "owner-host-1" is offline.',
    );
  });

  it.each([
    { when: "before the list has answered", list: undefined },
    {
      when: "once the list has answered without the owner",
      list: { environments: [] },
    },
  ])("names the collaborator $when", async ({ list }) => {
    environments.pool = true;
    environments.list = list;
    renderContainer({
      ownerUserId: COLLABORATOR_USER_ID,
      providedOwnerUserId: COLLABORATOR_USER_ID,
      showsPublishedCopy: false,
      reason: "host-offline",
    });
    await settleEpicSession();

    expect(screen.getByTestId("banner-under-test").textContent).toContain(
      "belongs to another collaborator",
    );
  });

  it("says the sandbox is out when the owner host's row is a team sandbox, before the list answers", async () => {
    environments.pool = true;
    environments.list = undefined;
    const row = remoteEntry(OWNER_HOST_ID, sandboxFacts("team-1"));
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => (hostId === row.hostId ? { ...row } : null),
        onDirectoryChanged: () => ({ dispose: () => undefined }),
      },
      leases: null,
    });
    renderContainer({
      ownerUserId: COLLABORATOR_USER_ID,
      providedOwnerUserId: COLLABORATOR_USER_ID,
      showsPublishedCopy: true,
      reason: "host-offline",
    });
    await settleEpicSession();

    const text = screen.getByTestId("banner-under-test").textContent;
    expect(text).toContain("This agent's host isn't available");
    expect(text).not.toContain("belongs to another collaborator");
  });
});

describe("ChatDeadTileBannerContainer - the sandbox's own state", () => {
  const ROW = sandboxSummaryFixture({
    id: "sbx-c",
    hostId: "owner-host-1",
    displayName: "e2e-sbx-stop3",
  });

  async function mountOffline(showsPublishedCopy: boolean) {
    renderContainer({
      ownerUserId: VIEWER_USER_ID,
      providedOwnerUserId: undefined,
      showsPublishedCopy,
      reason: "host-offline",
    });
    await settleEpicSession();
  }

  function destroy(): void {
    sandboxHookSources.task = {
      kind: "ended",
      ended: {
        name: "e2e-sbx-stop3",
        end: {
          state: "destroyed",
          destroyedAt: new Date(2026, 9, 27, 6, 21).getTime(),
          cause: "verb",
          actor: "Dana",
          idleMinutes: null,
        },
      },
    };
  }

  it("states a destroyed sandbox's end in one line, by its name, with Change host and Details", async () => {
    destroy();
    await mountOffline(false);

    const line = screen.getByTestId("banner-under-test");
    expect(line.textContent).toBe(
      "e2e-sbx-stop3 was destroyed on Oct 27 at 06:21 by Dana. Its files are gone; this conversation stays readable.Change hostDetails",
    );
    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(
      (await screen.findByTestId("task-sandbox-end-details")).textContent,
    ).not.toContain("UTC");
  });

  it.each(MOVERS)(
    "opens the dialog for %s from a destroyed sandbox's line",
    async (_who, owner, noun) => {
      destroy();
      const ownerUserId = owner();
      renderContainer({
        ownerUserId,
        providedOwnerUserId: ownerUserId,
        showsPublishedCopy: false,
        reason: "host-offline",
      });
      await settleEpicSession();

      openChatTab();
      await userEvent.click(
        screen.getByRole("button", { name: "Change host" }),
      );

      expect(
        await screen.findByRole("dialog", { name: `Move ${noun}` }),
      ).toBeTruthy();
    },
  );

  function fail(): void {
    sandboxHookSources.sandboxes = [
      sandboxSummaryFixture({ ...ROW, state: "failed" }),
    ];
  }

  it.each(MOVERS)(
    "opens the dialog for %s from a failed sandbox's line, beside its own actions",
    async (_who, owner, noun) => {
      fail();
      const ownerUserId = owner();
      renderContainer({
        ownerUserId,
        providedOwnerUserId: ownerUserId,
        showsPublishedCopy: false,
        reason: "host-offline",
      });
      await settleEpicSession();

      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(screen.getAllByRole("button", { name: "Details" })).toHaveLength(
        1,
      );
      openChatTab();
      await userEvent.click(
        screen.getByRole("button", { name: "Change host" }),
      );

      expect(
        await screen.findByRole("dialog", { name: `Move ${noun}` }),
      ).toBeTruthy();
    },
  );

  it("offers neither Change host nor Clone on a failed sandbox's line to anybody else", async () => {
    fail();
    renderContainer({
      ownerUserId: COLLABORATOR_USER_ID,
      providedOwnerUserId: COLLABORATOR_USER_ID,
      showsPublishedCopy: false,
      reason: "host-offline",
    });
    await settleEpicSession();

    expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^(Clone|Change host)$/ }),
    ).toBeNull();
  });

  it("offers Clone on a destroyed sandbox's line to anybody else", async () => {
    mountTestSelectionAuthority({
      hosts: [WINDOW_COMPUTER],
      readyComputers: [WINDOW_COMPUTER.hostId],
    });
    cloneTargetState.client = MOCK_HOST_CLIENT;
    cloneTargetState.hasBinding = true;
    destroy();
    renderContainer({
      ownerUserId: COLLABORATOR_USER_ID,
      providedOwnerUserId: COLLABORATOR_USER_ID,
      showsPublishedCopy: false,
      reason: "host-offline",
    });
    await settleEpicSession();

    expect(screen.queryByRole("button", { name: "Change host" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Clone" }));
    expect(cloneTargetState.cloneAttempt).toHaveBeenCalledTimes(1);
  });

  it("offers only its owner an action on a destroyed sandbox's line in the assistant task", async () => {
    destroy();
    renderContainer({
      epicId: assistantTaskIdFor(VIEWER_USER_ID),
      ownerUserId: VIEWER_USER_ID,
      providedOwnerUserId: undefined,
      showsPublishedCopy: false,
      reason: "host-offline",
    });
    await settleEpicSession();
    expect(screen.getByRole("button", { name: "Change host" })).toBeTruthy();
    cleanup();
    activeHarness?.harness.teardown();

    renderContainer({
      epicId: assistantTaskIdFor(VIEWER_USER_ID),
      ownerUserId: COLLABORATOR_USER_ID,
      providedOwnerUserId: COLLABORATOR_USER_ID,
      showsPublishedCopy: false,
      reason: "host-offline",
    });
    await settleEpicSession();
    expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^(Clone|Change host)$/ }),
    ).toBeNull();
  });

  it("draws nothing over a copy of a destroyed sandbox's chat: the copy's footer states the end", async () => {
    destroy();
    await mountOffline(true);

    expect(screen.queryByTestId("banner-under-test")).toBeNull();
  });

  it.each([
    ["resting", "suspended"],
    ["unreachable", "awake"],
    ["stopping", "stopping"],
  ] as const)(
    "shows no generic offline banner for a %s sandbox: its footer owns the line",
    async (_name, state) => {
      sandboxHookSources.sandboxes = [sandboxSummaryFixture({ ...ROW, state })];
      await mountOffline(true);

      expect(screen.queryByTestId("banner-under-test")).toBeNull();
    },
  );

  it("keeps recovery actions mounted standalone when a destroyed sandbox suppresses a copy's banner", async () => {
    destroy();
    renderContainer({
      ownerUserId: VIEWER_USER_ID,
      providedOwnerUserId: undefined,
      showsPublishedCopy: true,
      reason: "host-gone",
      renderExtraActions: (inBanner) => (
        <button
          type="button"
          data-testid="standalone-recovery"
          data-in-banner={String(inBanner)}
        >
          Retry
        </button>
      ),
    });
    await settleEpicSession();

    expect(screen.queryByTestId("banner-under-test")).toBeNull();
    expect(
      screen.getByTestId("standalone-recovery").getAttribute("data-in-banner"),
    ).toBe("false");
  });

  it("keeps recovery actions mounted standalone when a sandbox footer line suppresses the banner", async () => {
    sandboxHookSources.sandboxes = [
      sandboxSummaryFixture({ ...ROW, state: "suspended" }),
    ];
    renderContainer({
      ownerUserId: VIEWER_USER_ID,
      providedOwnerUserId: undefined,
      showsPublishedCopy: true,
      reason: "host-offline",
      renderExtraActions: (inBanner) => (
        <button
          type="button"
          data-testid="standalone-recovery"
          data-in-banner={String(inBanner)}
        >
          Retry
        </button>
      ),
    });
    await settleEpicSession();

    expect(screen.queryByTestId("banner-under-test")).toBeNull();
    expect(
      screen.getByTestId("standalone-recovery").getAttribute("data-in-banner"),
    ).toBe("false");
  });
});

describe("ChatDeadTileBannerContainer - answered-host reasons", () => {
  it.each([
    ["chat-not-visible", 'history isn\'t available on "owner-host-1"'],
    ["chat-not-on-this-host", "history is no longer on this host"],
  ] as const)(
    "keeps the %s explanation and offers Change host and Clone when its awake sandbox answered",
    async (reason, explanation) => {
      sandboxHookSources.sandboxes = [
        sandboxSummaryFixture({
          id: "sbx-answered",
          hostId: "owner-host-1",
          displayName: "e2e-sbx-answered",
          state: "awake",
        }),
      ];
      renderContainer({
        ownerUserId: VIEWER_USER_ID,
        providedOwnerUserId: undefined,
        showsPublishedCopy: true,
        reason,
      });
      await screen.findByRole("button", { name: "Clone" });
      const banner = screen.getByTestId("banner-under-test");
      expect(banner.getAttribute("data-reason")).toBe(reason);
      expect(banner.textContent).toContain(explanation);
      expect(banner.textContent).not.toContain("offline");
      expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
      openChatTab();
      await userEvent.click(
        screen.getByRole("button", { name: "Change host" }),
      );
      expect(
        await screen.findByRole("dialog", { name: /^Move / }),
      ).toBeTruthy();
    },
  );
});

describe("ChatDeadTileBannerContainer - the clone's run settings", () => {
  const SOURCE_HOST_ID = "owner-host-1";
  const CACHED_SETTINGS: ChatRunSettings = {
    ultracode: false,
    harnessId: "codex",
    model: "gpt-doc",
    permissionMode: "full_access",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  };

  beforeEach(() => {
    requestContextUser.current = VIEWER_USER_ID;
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: VIEWER_USER_ID,
        userName: "Viewer",
        email: "viewer@example.com",
      },
      contextMetadata: { userId: VIEWER_USER_ID, username: "Viewer" },
    });
  });

  afterEach(() => {
    requestContextUser.current = "user-test";
    addressableSource.current = null;
    runSettingsAnswer.current = null;
    resetNegotiatedManifests();
  });

  function forkRefusal(): HostRpcError {
    return new HostRpcError({
      code: "E_FORK_CHECKPOINT_UNAVAILABLE",
      message: "no assistant checkpoint yet",
      requestId: "req-dead-tile",
      method: "epic.createChat",
      fatalDetails: null,
    });
  }

  function mountCloneTarget(): void {
    mountTestSelectionAuthority({
      hosts: [WINDOW_COMPUTER],
      readyComputers: [WINDOW_COMPUTER.hostId],
    });
    cloneTargetState.client = MOCK_HOST_CLIENT;
    cloneTargetState.hasBinding = true;
  }

  /** Press Clone, then replay the args the tile handed the clone flow through
   *  the REAL `cloneChatOnHostSwitch`, against a target that refuses the
   *  history fork. Resolves with every request that flow sent. */
  async function pressCloneAndReplay() {
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Clone" }));
    expect(cloneTargetState.cloneAttempt).toHaveBeenCalledTimes(1);
    const args = cloneTargetState.cloneAttempt.mock.calls[0][0];
    const actual = await vi.importActual<
      typeof import("@/lib/commands/actions/clone-chat-on-host-switch")
    >("@/lib/commands/actions/clone-chat-on-host-switch");
    const requests: Array<{
      readonly forkSource: unknown;
      readonly settings: ChatRunSettings | null;
    }> = [];
    let resolveRetry: () => void = () => undefined;
    const retried = new Promise<void>((resolve) => {
      resolveRetry = resolve;
    });
    actual.cloneChatOnHostSwitch({
      ...args,
      createChat: (request, callbacks) => {
        requests.push({
          forkSource: request.forkSource ?? null,
          settings: request.settings ?? null,
        });
        if (request.forkSource !== null && request.forkSource !== undefined) {
          callbacks.onError(forkRefusal());
          return;
        }
        callbacks.onSuccess({ chatId: "cloned-chat" });
        resolveRetry();
      },
    });
    await retried;
    return requests;
  }

  /** Reports the epic store the moment it has projected the seeded chat, on
   *  the store's own notification. */
  function ProjectedChatProbe(props: {
    readonly onProjected: (store: OpenEpicStoreHandle["store"]) => void;
  }): null {
    const epic = useMaybeOpenEpicHandle();
    const { onProjected } = props;
    useEffect(() => {
      if (epic === null) return undefined;
      const report = (): boolean => {
        if (!epic.store.getState().chats.allIds.includes(CHAT_ID)) return false;
        onProjected(epic.store);
        return true;
      };
      if (report()) return undefined;
      const stop = epic.store.subscribe(() => {
        if (report()) stop();
      });
      return stop;
    }, [epic, onProjected]);
    return null;
  }

  /** The dead tile for a listed chat the viewer owns, once the epic store
   *  holds it. */
  async function renderListedChat(
    probe: ((epicId: string) => ReactNode) | undefined,
  ) {
    mountCloneTarget();
    const epicId = `epic-banner-container-${++epicSeq}`;
    const projected = Promise.withResolvers<OpenEpicStoreHandle["store"]>();
    renderContainer({
      epicId,
      ownerUserId: VIEWER_USER_ID,
      providedOwnerUserId: undefined,
      showsPublishedCopy: false,
      reason: "chat-not-visible",
      probe: (
        <>
          <ProjectedChatProbe onProjected={projected.resolve} />
          {probe?.(epicId)}
        </>
      ),
    });
    const store = await projected.promise;
    act(() => {
      store.getState().applyChatRecords(
        [
          {
            ...chatListRow(CHAT_ID, "Owned chat", 1),
            ownerUserId: VIEWER_USER_ID,
            originHostId: SOURCE_HOST_ID,
            docResident: true,
            revision: 0,
            runSettingsSummary: "claude",
          },
        ],
        null,
      );
    });
    return store;
  }

  it("clones an offline collaborator's independently owned listing through the real create mutation", async () => {
    mountCloneTarget();
    const target = listedCloneComputer(WINDOW_COMPUTER.hostId, VIEWER_USER_ID);
    listedWire = target;
    cloneTargetState.realClone = true;
    const epicId = `epic-banner-container-${++epicSeq}`;
    const session = listedCloneSession(epicId);
    onTestFinished(() => session.dispose());
    const store = session.store;
    act(() => {
      store.getState().applyChatRecords(
        [
          {
            ...chatListRow(CHAT_ID, "Personal title", 0),
            ownerUserId: VIEWER_USER_ID,
            originHostId: SOURCE_HOST_ID,
            origin: "own",
            docResident: true,
            chatKind: "bot",
          },
        ],
        null,
      );
    });
    await waitFor(() =>
      expect(store.getState().chats.byId[CHAT_ID]).toMatchObject({
        chatKind: "bot",
        title: "Personal title",
        settings: null,
      }),
    );
    renderContainer({
      epicId,
      ownerUserId: VIEWER_USER_ID,
      providedOwnerUserId: COLLABORATOR_USER_ID,
      showsPublishedCopy: false,
      reason: "chat-not-visible",
      session,
    });
    const previous = boundAccountPreferences();
    bindAccountPreferences({ accountId: VIEWER_USER_ID, legacyEmail: null });
    onTestFinished(() => bindAccountPreferences(previous));
    act(() => {
      store.getState().applyChatRecordRefs(
        [
          {
            chatId: CHAT_ID,
            ownerUserId: VIEWER_USER_ID,
            originHostId: SOURCE_HOST_ID,
            ownerEpoch: 0,
            title: "Personal",
            pendingMove: false,
            runSettingsSummary: "codex",
          },
          {
            chatId: CHAT_ID,
            ownerUserId: COLLABORATOR_USER_ID,
            originHostId: SOURCE_HOST_ID,
            ownerEpoch: 0,
            title: "Collaborator",
            pendingMove: false,
            runSettingsSummary: "traycer",
          },
        ],
        null,
        false,
        VIEWER_USER_ID,
      );
      useComposerRunSettingsStore.getState().setGlobalRunSettings(
        WINDOW_COMPUTER.hostId,
        {
          ...CACHED_SETTINGS,
          harnessId: "traycer",
          model: "target-model",
          profileId: null,
          profileBinding: undefined,
        },
        Date.now(),
      );
    });
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Clone" }));
    await target.retried;
    expect(target.requests).toHaveLength(2);
    expect(target.requests[0].settings).toBeNull();
    expect(target.requests[0].forkSource).toMatchObject({
      sourceOwnerUserId: COLLABORATOR_USER_ID,
    });
    expect(target.requests[1].title).toBe("");
    expect(target.requests[1].settings).toMatchObject({
      harnessId: "traycer",
      model: "target-model",
      profileId: null,
    });
  });

  it("sends the latest-checkpoint fork with no settings, and the retry names none either, though the listed chat names a harness", async () => {
    const store = await renderListedChat(undefined);

    const requests = await pressCloneAndReplay();

    expect(store.getState().chats.byId[CHAT_ID].settings).toBeNull();
    expect(
      cloneTargetState.cloneAttempt.mock.calls[0][0].listedFallback,
    ).toBeUndefined();
    expect(requests).toEqual([
      {
        forkSource: {
          boundary: "latest",
          sourceChatId: CHAT_ID,
          sourceOwnerUserId: VIEWER_USER_ID,
        },
        settings: null,
      },
      { forkSource: null, settings: null },
    ]);
  });

  it("asks the chat's computer for its settings, as the older-computer entry does, and the answer is the retry's live tuple", async () => {
    addressableSource.current = {
      hostId: SOURCE_HOST_ID,
      label: "Owner",
      kind: "local",
      websocketUrl: "ws://127.0.0.1:0/owner",
      version: MINIMUM_HOST_VERSION,
      transportDialability: "dialable",
    };
    recordNegotiatedHostMethods(SOURCE_HOST_ID, ["epic.getChatRunSettings"]);
    const answered: ChatRunSettings = {
      ...CACHED_SETTINGS,
      model: "from-the-source",
    };
    runSettingsAnswer.current = answered;
    await renderListedChat(undefined);

    const requests = await pressCloneAndReplay();

    expect(
      cloneTargetState.continueRequest.mock.calls.map(([method]) => method),
    ).toContain("epic.getChatRunSettings");
    // Live: its mode is kept, where a stale tuple's would not be.
    expect(requests.map((request) => request.settings)).toEqual([
      null,
      answered,
    ]);
  });

  function RunSettingsReader(props: {
    readonly client: HostClient<HostRpcRegistry>;
    readonly epicId: string;
    readonly onRead: (settings: ChatRunSettings) => void;
  }): null {
    const { client, epicId, onRead } = props;
    const { data } = useChatRunSettings({
      client,
      epicId,
      chatId: CHAT_ID,
      enabled: true,
    });
    useEffect(() => {
      if (data?.settings) onRead(data.settings);
    }, [data, onRead]);
    return null;
  }

  it("uses the viewer and source computer's cached tuple after losing the source, with a supervised retry", async () => {
    const source: HostDirectoryEntry = {
      hostId: SOURCE_HOST_ID,
      label: "Owner",
      kind: "local",
      websocketUrl: "ws://127.0.0.1:0/owner",
      version: MINIMUM_HOST_VERSION,
      transportDialability: "dialable",
    };
    addressableSource.current = source;
    recordNegotiatedHostMethods(SOURCE_HOST_ID, ["epic.getChatRunSettings"]);
    const readSettings = vi.fn(() => {
      if (addressableSource.current === null)
        throw new Error("source is offline");
      return { settings: CACHED_SETTINGS };
    });
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "source-run-settings",
      handlers: { "epic.getChatRunSettings": readSettings },
    });
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: MOCK_HOST_DIRECTORY.findById,
      messenger,
    });
    const fixture = createAuthenticatedUserFixture(undefined);
    client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
        user: createAuthenticatedUserFixture({
          user: { ...fixture.user, id: VIEWER_USER_ID },
        }),
      }),
    );
    const cached = Promise.withResolvers<ChatRunSettings>();
    let sourceEpicId = "";
    const store = await renderListedChat((epicId) => {
      sourceEpicId = epicId;
      return (
        <RunSettingsReader
          client={client.createRequester(source)}
          epicId={epicId}
          onRead={cached.resolve}
        />
      );
    });
    expect(await cached.promise).toEqual(CACHED_SETTINGS);
    expect(readSettings).toHaveBeenCalledOnce();
    expect(store.getState().chats.byId[CHAT_ID].settings).toBeNull();
    addressableSource.current = null;
    expect(MOCK_HOST_DIRECTORY.findById(SOURCE_HOST_ID)).toBeNull();
    expect(
      getChatSessionRegistry()
        .listHandlesForHost(sourceEpicId, SOURCE_HOST_ID)
        .filter((handle) => handle.chatId === CHAT_ID),
    ).toEqual([]);

    const requests = await pressCloneAndReplay();

    expect(readSettings).toHaveBeenCalledOnce();
    expect(
      cloneTargetState.continueRequest.mock.calls.map(([method]) => method),
    ).not.toContain("epic.getChatRunSettings");
    expect(requests).toEqual([
      {
        forkSource: {
          boundary: "latest",
          sourceChatId: CHAT_ID,
          sourceOwnerUserId: VIEWER_USER_ID,
        },
        settings: null,
      },
      {
        forkSource: null,
        settings: { ...CACHED_SETTINGS, permissionMode: "supervised" },
      },
    ]);
  });
});
