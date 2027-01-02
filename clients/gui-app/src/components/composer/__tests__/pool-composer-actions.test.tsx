import { warnUnconfirmedCreateSettings } from "@/lib/sandboxes/created-sandbox-payer";
import { stagedSandboxCreateRequest } from "@traycer-clients/shared/sandboxes/staged-sandbox-request";
import {
  TaskEnvironmentContext,
  type TaskDirectory,
  type TaskHome,
} from "@/components/environments/task-environment-context";
import { scopedTaskCallSchema } from "@traycer-clients/shared/host-client/scoped-task";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { scopedBytes } from "@traycer/protocol/environment/__tests__/environment-operations-fixtures";
import { spendSummarySchema } from "@traycer/protocol/environment/operation-codecs";
import type { DirectoryPage } from "@traycer/protocol/environment/directory";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type {
  SandboxCatalogue,
  SandboxCreateRequest,
  SandboxListResponse,
} from "@traycer/protocol/host/sandbox-control";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { TeamEnvironmentFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type {
  SandboxListFetchResult,
  SandboxLifecycleVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  SandboxLifecycleVerb,
  SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
import {
  attachTaskEnvironmentViaHttp,
  type TaskEnvironmentAttachmentRequest,
} from "@traycer-clients/shared/host-client/task-environment-attachment";
import type {
  EnvironmentCloud,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { readinessCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import type { SandboxConfigurationDefaults } from "@/lib/sandboxes/sandbox-stage-model";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import {
  newBotSurfaceKey,
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  chooseAcme,
  ACME_ACCOUNT,
  memberWithoutPersonalCredits,
} from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { bindAccountPreferences } from "@/lib/persist/preference-storage";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import type { TaskSandboxScope } from "@/lib/sandboxes/task-sandbox-scope";

const NEW_HOST_ID = "sandbox-under-test";
const SANDBOX_ID = "sbx_under_test";
const PERSONAL_SANDBOX = {
  hostId: NEW_HOST_ID,
  kind: "sandbox",
  teamOwned: false,
  route: "relay" as const,
} as const;
const TEAM_SANDBOX = {
  ...PERSONAL_SANDBOX,
  teamOwned: true,
  route: "relay" as const,
};
const ORIGIN_COMPUTER = {
  hostId: "origin-computer",
  kind: "remote",
  teamOwned: false,
  route: "relay" as const,
} as const;
const COMPETING_COMPUTER = {
  hostId: "other-computer",
  kind: "remote",
  teamOwned: false,
  route: "relay" as const,
} as const;
let authority: SelectionAuthorityFixture;

const harness = vi.hoisted(() => {
  const events: string[] = [];
  return {
    events,
    createInput: null as SandboxCreateRequest | null,
    user: null as AuthenticatedUser | null,
    catalogue: null as SandboxCatalogue | null,
    loading: false,
    scope: vi.fn<(epicId: string | null) => TaskSandboxScope>(),
    refetchCatalogue: vi.fn<() => Promise<{ data: SandboxCatalogue }>>(),
    entry: null as HostDirectoryEntry | null,
    directoryListeners: new Set<() => void>(),
    openTransport: vi.fn<(hostId: string) => { readonly close: () => void }>(),
    closeTransport: vi.fn(),
    place: vi.fn(),
    originCurrent: true,
    originGeneration: 0,
    defaults: vi.fn<(key: string) => SandboxConfigurationDefaults | null>(),
    openSettings: vi.fn(),
    listEnvironments: vi.fn(),
    getTeamEnvironment:
      vi.fn<(teamId: string) => Promise<TeamEnvironmentFetchResult>>(),
    authService: null as object | null,
    attachmentTransport:
      vi.fn<
        (
          request: EnvironmentTransportRequest,
        ) => Promise<{ readonly status: number; readonly text: string | null }>
      >(),
    attachmentRequests: [] as EnvironmentTransportRequest[],
    attachmentMutation: null as null | {
      readonly mutateAsync: (input: {
        readonly epicId: string;
        readonly teamId: string;
        readonly operation: EnvironmentCloud;
      }) => Promise<{ readonly environmentId: string }>;
    },
    createSandbox:
      vi.fn<
        (input: SandboxCreateRequest) => Promise<SandboxCreateFetchResult>
      >(),
    listSandboxes: vi.fn<() => Promise<SandboxListFetchResult>>(),
    runSandboxVerb:
      vi.fn<
        (
          sandboxId: string,
          verb: SandboxLifecycleVerb,
          gesture: SandboxVerbGesture | null,
          timeoutMs: number,
        ) => Promise<SandboxLifecycleVerbFetchResult>
      >(),
    refreshWakeDirectory: vi.fn(),
    refreshCreateDirectory: vi.fn(),
    runnerHost: null as IRunnerHost | null,
    toastError: vi.fn(),
    toastWarning: vi.fn(),
    placement: null as {
      readonly resolvedHostId: string | null;
      readonly pin: { readonly setSelection: (hostId: string) => void };
    } | null,
  };
});

vi.mock("@/lib/host", () => {
  const auth = {
    environmentCloud: () => {
      const originGeneration = harness.originGeneration;
      return {
        onOriginSignIn: () =>
          harness.originCurrent &&
          harness.originGeneration === originGeneration,
      };
    },
    createSandbox: harness.createSandbox,
    listSandboxes: harness.listSandboxes,
    chosenSignIn: () => ({
      identityGeneration: harness.originGeneration,
      accountGeneration: 0,
      sessionFamily: null,
      userId: "viewer",
    }),
    signInCurrent: (chosen: { readonly identityGeneration: number }) =>
      harness.originCurrent &&
      chosen.identityGeneration === harness.originGeneration,
    supportsCapacityWait: () => false,
    listEnvironments: harness.listEnvironments,
    getTeamEnvironment: harness.getTeamEnvironment,
    attachTaskEnvironment: (request: TaskEnvironmentAttachmentRequest) =>
      attachTaskEnvironmentViaHttp(
        "https://cloud.invalid",
        "fixture-token",
        null,
        harness.attachmentTransport,
        request,
      ),
  };
  const directory = {
    awaitsFirstListing: () => false,
    knownHostIds: () => [],
    getLocalEntry: () => null,
    getLocalHostId: () => null,
    refresh: harness.refreshCreateDirectory,
    findById: (hostId: string) =>
      harness.entry?.hostId === hostId ? harness.entry : null,
    onChange: (listener: () => void) => {
      harness.directoryListeners.add(listener);
      return { dispose: () => harness.directoryListeners.delete(listener) };
    },
  };
  harness.authService = auth;
  return {
    useHostBinding: () => ({ auth, directory }),
    useHostClient: () => ({
      createRequester: vi.fn(),
      getRequestContext: () => null,
      getRequestContextUserId: () => null,
    }),
  };
});
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: harness.openSettings }),
}));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: harness.user }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    data: harness.catalogue ?? undefined,
    isError: harness.catalogue === null && !harness.loading,
    refetch: harness.refetchCatalogue,
  }),
}));
vi.mock("@/hooks/sandboxes/use-task-sandbox-scope", () => ({
  useTaskSandboxScope: (epicId: string | null) => harness.scope(epicId),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-defaults", () => ({
  useSandboxDefaultsLookup: () => harness.defaults,
}));
vi.mock("@/hooks/sandboxes/use-team-bundle-balances", () => ({
  useTeamBundleBalances: () => () => 0,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => harness.runnerHost,
  useRunnerHostOrNull: () => harness.runnerHost,
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => ({
    auth: {
      listSandboxes: harness.listSandboxes,
      runSandboxVerb: harness.runSandboxVerb,
      chosenSignIn: () => ({
        identityGeneration: harness.originGeneration,
        accountGeneration: 0,
        sessionFamily: null,
        userId: "viewer",
      }),
      signInCurrent: (chosen: { readonly identityGeneration: number }) =>
        harness.originCurrent &&
        chosen.identityGeneration === harness.originGeneration,
    },
    directory: {
      findById: (hostId: string) =>
        harness.entry?.hostId === hostId ? harness.entry : null,
      refresh: harness.refreshWakeDirectory,
    },
  }),
}));
vi.mock("@/lib/query-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/query-client")>();
  const { QueryClient } = await import("@tanstack/react-query");
  return {
    ...actual,
    queryClient: new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    }),
  };
});
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "origin-computer",
}));
vi.mock("@/hooks/host/use-composer-placement", () => ({
  useEpicConversationPlacement: () => ({
    target: { resolvedHostId: harness.placement?.resolvedHostId ?? null },
    pin: harness.placement?.pin,
  }),
}));
vi.mock("@/hooks/host/use-pool-computer-unavailable", async () => {
  const actual = await vi.importActual<
    typeof import("@/hooks/host/use-pool-computer-unavailable")
  >("@/hooks/host/use-pool-computer-unavailable");
  return {
    ...actual,
    usePoolComputerUnavailable: () => true,
  };
});
vi.mock("@/hooks/epic/use-epic-attach-environment-mutation", async () => {
  const actual = await vi.importActual<
    typeof import("@/hooks/epic/use-epic-attach-environment-mutation")
  >("@/hooks/epic/use-epic-attach-environment-mutation");
  return {
    ...actual,
    useEpicAttachEnvironment: (
      ...args: Parameters<typeof actual.useEpicAttachEnvironment>
    ) => {
      if (harness.attachmentMutation !== null)
        return harness.attachmentMutation;
      return actual.useEpicAttachEnvironment(...args);
    },
  };
});
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => harness.openTransport,
}));
vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("sonner")>()),
  toast: { error: harness.toastError, warning: harness.toastWarning },
}));

import {
  createAppQueryClient,
  queryClient as wakeQueryClient,
} from "@/lib/query-client";
import { PoolComposerActions } from "@/components/composer/pool-composer-actions";
import { NewConversationModalBody } from "@/components/epic-canvas/sidebar/new-conversation-modal";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";

function testUser(): AuthenticatedUser {
  return userWith(
    userSubscription({
      totalPlanCredits: 100,
      consumedFromPlan: 0,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 100,
    }),
    [teamSubscription(100)],
  );
}

function renderActions(epicId: string | null) {
  return renderActionsWithOrigin(epicId, {});
}

function renderActionsWithOrigin(
  epicId: string | null,
  options: {
    readonly queryClient?: QueryClient;
    readonly originatingChatHostId?: string;
    readonly homes?: TaskDirectory;
  },
) {
  const queryClient =
    options.queryClient ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
  return render(
    <RunnerHostProvider runnerHost={requireRunnerHost()}>
      <QueryClientProvider client={queryClient}>
        <TaskEnvironmentContext value={options.homes ?? null}>
          <PoolComposerActions
            epicId={epicId}
            surfaceKey={epicId === null ? "landing-test" : `task:${epicId}`}
            chatAccount={null}
            place={harness.place}
            watchPlacement={null}
            originatingChatHostId={options.originatingChatHostId}
            releaseNamedHostOnConnect={null}
            afterSandboxReady={null}
          />
        </TaskEnvironmentContext>
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
}

function requireRunnerHost(): IRunnerHost {
  if (harness.runnerHost === null)
    throw new Error("The test runner host was not initialized");
  return harness.runnerHost;
}

function renderTaskModalActions(epicId: string, tabId: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <NewConversationModalBody
        epicId={epicId}
        tabId={tabId}
        placement={null}
        parentId={null}
        hostId="origin-computer"
        releaseNamedHost={() => true}
        dismissPickerRef={{ current: null }}
        inTile={false}
        onSubmitted={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

function openModalRequest(
  epicId: string,
  tabId: string,
  parentId: string | null,
): void {
  useNewConversationModalOpenStore.getState().open({
    epicId,
    tabId,
    placement: null,
    parentId,
    hostId: null,
  });
}

function fakeModalTaskAttachment(): void {
  harness.attachmentMutation = {
    mutateAsync: () => Promise.resolve({ environmentId: "team-env" }),
  };
}

beforeEach(() => {
  authority = mountTestSelectionAuthority({ hosts: [] });
  useAuthStore.setState({ profile: null, contextMetadata: null });
  harness.runnerHost = createFakeRunnerHost({});
  useAddHostDialogStore.getState().closeDialog();
  harness.events.length = 0;
  harness.createInput = null;
  harness.entry = null;
  harness.directoryListeners.clear();
  harness.openTransport.mockReset();
  harness.openTransport.mockReturnValue({ close: harness.closeTransport });
  harness.closeTransport.mockClear();
  harness.place.mockReset();
  harness.refetchCatalogue.mockReset();
  harness.loading = false;
  harness.user = testUser();
  harness.catalogue = readinessCatalogue({
    warm: 0,
    coldCreateMeasuredMs: 60_000,
  });
  harness.originCurrent = true;
  harness.originGeneration = 0;
  harness.defaults.mockReset();
  harness.defaults.mockReturnValue(null);
  harness.scope.mockReset();
  // Most cases are about other things, so the task takes every owner's.
  harness.scope.mockReturnValue({ kind: "any" });
  harness.openSettings.mockReset();
  harness.listEnvironments.mockReset();
  harness.listEnvironments.mockImplementation(() => {
    harness.events.push("list");
    return Promise.resolve({
      kind: "ok",
      list: {
        environments: [
          {
            environmentId: "team-env",
            ownerKind: "organization",
            ownerId: "team-1",
          },
        ],
      },
    });
  });
  harness.getTeamEnvironment.mockReset();
  harness.getTeamEnvironment.mockResolvedValue({
    kind: "ok",
    environmentId: "team-env",
  });
  harness.attachmentTransport.mockReset();
  harness.attachmentRequests.length = 0;
  harness.attachmentTransport.mockImplementation((request) => {
    harness.attachmentRequests.push(request);
    harness.events.push("attach");
    return Promise.resolve({
      status: 200,
      text: JSON.stringify({ attached: true }),
    });
  });
  harness.createSandbox.mockReset();
  harness.createSandbox.mockImplementation((input: SandboxCreateRequest) => {
    harness.events.push("create");
    harness.createInput = input;
    return Promise.resolve({ kind: "network-error", detail: "offline" });
  });
  harness.listSandboxes.mockReset();
  harness.listSandboxes.mockResolvedValue({
    kind: "ok",
    response: { sandboxes: [] },
  });
  harness.runSandboxVerb.mockReset();
  harness.runSandboxVerb.mockResolvedValue({
    kind: "ok",
    settled: true,
    state: null,
  });
  harness.refreshWakeDirectory.mockReset();
  harness.refreshCreateDirectory.mockReset();
  harness.toastError.mockReset();
  harness.toastWarning.mockReset();
  harness.attachmentMutation = null;
  harness.placement = {
    resolvedHostId: "origin-computer",
    pin: { setSelection: harness.place },
  };
  useNewConversationModalOpenStore.getState().close();
});

afterEach(() => {
  cleanup();
  const destination = newConversationSurfaceKey("chat-start");
  useSurfaceHostSelectionStore.getState().setSelection(destination, null);
  useStagedSandboxStore.getState().clear(destination);
  wakeQueryClient.clear();
  vi.useRealTimers();
  useAuthStore.setState({ profile: null, contextMetadata: null });
  useSelectionAuthorityStore.getState().reset();
  useAddHostDialogStore.getState().closeDialog();
  useNewConversationModalOpenStore.getState().close();
  useEpicCanvasStore.getState().discardTabState("pool-start-tab");
  useEpicCanvasStore.getState().discardTabState("pool-origin-tab");
});

function acceptCreate(wakeBudgetMs: number | undefined): void {
  acceptPaidCreate(wakeBudgetMs, undefined);
}

function acceptPaidCreate(
  wakeBudgetMs: number | undefined,
  payerTeamId: string | undefined,
): void {
  harness.createSandbox.mockImplementationOnce((input) => {
    harness.events.push("create");
    harness.createInput = input;
    return Promise.resolve({
      kind: "ok",
      accepted: {
        sandboxId: SANDBOX_ID,
        hostId: NEW_HOST_ID,
        sandbox: sandboxSummaryFixture({
          id: SANDBOX_ID,
          hostId: NEW_HOST_ID,
          state: "creating",
          ...(payerTeamId === undefined ? {} : { payerTeamId }),
          ...(wakeBudgetMs === undefined ? {} : { wakeBudgetMs }),
        }),
      },
    });
  });
}

function teamCreditRefusal(): Extract<
  SandboxCreateFetchResult,
  { readonly kind: "refused" }
> {
  return {
    kind: "refused",
    status: 402,
    code: "insufficient_credit",
    reason: null,
    shortfallMc: 1_200,
    creditSource: "team",
    newRateMcPerHour: null,
    currentAwakeBurnMcPerHour: null,
    message: null,
  };
}

/** A Clear in a sibling ends the window's preferences as a rebind does here. */
function endPreferenceLifetime(): void {
  bindAccountPreferences({ accountId: "rebound-account", legacyEmail: null });
  bindAccountPreferences(null);
}

function publishSandbox(entry: HostDirectoryEntry): void {
  harness.entry = entry;
  harness.directoryListeners.forEach((listener) => listener());
}

function personalSandboxReady(): void {
  authority.publishFleet([PERSONAL_SANDBOX], null);
  authority.connectComputer(NEW_HOST_ID);
}

function teamSandboxReady(otherComputerIsReady: boolean): void {
  authority.publishFleet(
    otherComputerIsReady ? [TEAM_SANDBOX, COMPETING_COMPUTER] : [TEAM_SANDBOX],
    null,
  );
  if (otherComputerIsReady) authority.connectComputer("other-computer");
  authority.connectComputer(NEW_HOST_ID);
}

function stoppedPersonalSandboxEntry(): RemoteHostDirectoryEntry {
  const entry = sandboxHostEntry(NEW_HOST_ID, null);
  if (entry.sandbox === null)
    throw new Error("Expected a sandbox directory row");
  return {
    ...entry,
    sandbox: { ...entry.sandbox, state: "stopped" },
  };
}

function sandboxList(
  state: "suspended" | "awake",
  wakeBudgetMs: number | undefined,
): SandboxListFetchResult {
  return {
    kind: "ok" as const,
    response: {
      sandboxes: [
        sandboxSummaryFixture({
          id: SANDBOX_ID,
          hostId: NEW_HOST_ID,
          state,
          ...(wakeBudgetMs === undefined ? {} : { wakeBudgetMs }),
        }),
      ],
    },
  } satisfies SandboxListFetchResult;
}

async function advanceClock(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function changeFixture(update: () => void): Promise<void> {
  return act(() => Promise.resolve().then(update));
}

async function pressStart(): Promise<HTMLElement> {
  const button = screen.getByRole("button", { name: "Start a sandbox" });
  await changeFixture(() => {
    fireEvent.click(button);
  });
  return button;
}

async function pressTeam(): Promise<void> {
  fireEvent.pointerDown(
    screen.getByRole("button", { name: "Host: none selected" }),
    { button: 0 },
  );
  const teamRow = await screen.findByRole("menuitem", {
    name: /New .* sandbox .* needs credits/i,
  });
  expect(teamRow.getAttribute("aria-disabled")).not.toBe("true");
  fireEvent.click(teamRow);
}

function pressTeamWithFakeTimers(): void {
  fireEvent.pointerDown(
    screen.getByRole("button", { name: "Host: none selected" }),
    { button: 0 },
  );
  fireEvent.click(
    screen.getByRole("menuitem", {
      name: /New .* sandbox .* needs credits/i,
    }),
  );
}

describe("Scoped pool starts", () => {
  const original = useAuthStore.getState();
  afterEach(() => {
    if (harness.authService)
      Reflect.deleteProperty(harness.authService, "scopedTaskRequest");
    useAuthStore.setState(original);
  });

  function setup(taskId: string | null) {
    if (!harness.authService) throw new Error("Missing host binding");
    const owner = { kind: "personal", userId: "u1" } as const;
    const home: TaskHome = {
      ownerId: owner.userId,
      generation: directory.authorized[0].generation,
      everyone: false,
      id: directory.authorized[0].environmentId,
      name: "Default",
      personal: true,
      owner: "Personal",
      ownerCount: 2,
      isDefault: true,
      role: "Editor",
      capabilities: ["read", "createWork", "useComputer", "createSandbox"],
    };
    const other = {
      ...home,
      id: "env_00000000000000000000000002",
      isDefault: false,
      name: "Projects",
    };
    const joined = [home, other];
    const page: DirectoryPage = {
      nextCursor: null,
      owners: [
        { ...directory.owners[0], owner, seatId: null, capabilities: [] },
      ],
      authorized: joined.map((item, index) => ({
        ...directory.authorized[0],
        owner,
        role: "owner",
        audience: "personal",
        environmentId: item.id,
        isDefault: item.isDefault,
        name: item.name,
        capabilities: [...item.capabilities],
        orderKey: String(index),
      })),
    };
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: {
        userId: owner.userId,
        username: "Meera",
        directory: page,
        scopedMethods: new Map([
          ["scoped.host.directory", { major: 1, minor: 0 }],
        ]),
      },
    });
    const sent = Promise.withResolvers<unknown>();
    const request = vi.fn((method: string, path: string, payload: unknown) => {
      const call = scopedTaskCallSchema.parse({ method, path, payload });
      if (!("sandboxShape" in call.payload)) {
        sent.resolve(call);
        return Promise.resolve(null);
      }
      const { operation, sandboxShape } = call.payload;
      return Promise.resolve({
        operation,
        selected: operation.target,
        implied: operation.target,
        execution: null,
        hostName: "build-box",
        location: "us",
        audience: "personal",
        readers: "self",
        readerCount: 1,
        payerId: owner.userId,
        payerName: "Meera",
        quote: {
          shape: sandboxShape,
          currency: "credits",
          pricePerHour: "0.12",
        },
        totals: spendSummarySchema.parse(JSON.parse(scopedBytes.billing)).spend,
        remaining: "3000000",
        expiresAtMs: Date.now() + 60000,
        confirmationRef: "ref",
      });
    });
    Object.assign(harness.authService, { scopedTaskRequest: request });
    renderActionsWithOrigin(taskId, {
      homes: { joined, byTask: new Map([["task", other]]) },
    });
    return { request, sent: sent.promise, home, other };
  }

  it.each(["task", null])(
    "confirms the exact sandbox destination for task %s",
    async (taskId) => {
      const { request, sent, home, other } = setup(taskId);
      const expected = taskId ? other : home;
      await pressStart();
      await screen.findByText(/0.12 credits per hour/);
      const dialog = within(screen.getByRole("dialog"));
      expect(dialog.getByText("Personal / " + expected.name)).toBeTruthy();
      expect(request).toHaveBeenCalledTimes(1);
      const [, path, payload] = request.mock.calls[0];
      const quote = scopedTaskCallSchema.parse({
        method: "scoped.work.createTarget",
        path,
        payload,
      });
      if (!("sandboxShape" in quote.payload))
        throw new Error("Expected a quote");
      const { operation } = quote.payload;
      fireEvent.click(dialog.getByRole("button", { name: "Start a sandbox" }));
      expect(await sent).toMatchObject({
        path: "/api/environments/" + expected.id + "/sandboxes",
        payload: {
          operation,
          confirmationRef: "ref",
          payerId: "u1",
          request: {
            createdByTaskId: taskId,
            clientRequestId: operation.operationId,
            createdByHostId: null,
            createdByAgentId: null,
            environmentId: expected.id,
            accountContext: { type: "PERSONAL" },
          },
        },
      });
      expect(harness.createSandbox).not.toHaveBeenCalled();
    },
  );

  it("cannot use the old create route during directory continuation", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: {
        userId: "u1",
        username: "Meera",
        directoryIncomplete: true,
      },
    });
    renderActions("task");
    await pressStart();
    expect(harness.toastError).toHaveBeenCalled();
    expect(harness.createSandbox).not.toHaveBeenCalled();
  });

  it("never substitutes Default for a task missing its committed home", async () => {
    const { request } = setup("missing");
    await pressStart();
    expect(request).not.toHaveBeenCalled();
    expect(harness.createSandbox).not.toHaveBeenCalled();
    expect(harness.toastError).toHaveBeenCalled();
  });

  it("leaves the computer unchanged when a quote is cancelled", async () => {
    const { request } = setup("task");
    await pressStart();
    await screen.findByText(/0.12 credits per hour/);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
    expect(harness.createSandbox).not.toHaveBeenCalled();
    expect(harness.place).not.toHaveBeenCalled();
  });
});

describe("PoolComposerActions", () => {
  it.each([true, false])(
    "names who pays on each enabled split menu row, loading: %s",
    async (loading) => {
      chooseAcme();
      harness.catalogue = null;
      harness.loading = loading;
      renderActions("epic");
      fireEvent.pointerDown(
        screen.getByRole("button", { name: "Host: none selected" }),
        { button: 0 },
      );
      const rows = await screen.findAllByRole("menuitem");
      expect(rows).toHaveLength(2);
      for (const item of rows) {
        expect(item.getAttribute("aria-disabled") === "true").toBe(loading);
        if (loading) {
          expect(item.textContent).toContain("Loading sizes and regions…");
          expect(item.textContent).not.toMatch(/paid by|uses .*credits/i);
        } else
          expect(item.textContent).toContain(
            "Sizes and regions couldn't be loaded. " +
              (item.textContent.includes("Personal")
                ? "Paid by Acme."
                : "Uses acme's credits."),
          );
      }
    },
  );

  it("sends an immediate personal sandbox create to Acme even with no personal credits", async () => {
    chooseAcme();
    harness.user = memberWithoutPersonalCredits();
    renderActions(null);
    expect(
      screen.getByText("Paid by Acme").closest('[aria-hidden="true"],.sr-only'),
    ).toBeNull();
    await pressStart();
    expect(harness.createInput).toMatchObject({
      environmentId: null,
      accountContext: ACME_ACCOUNT,
    });
  });

  it("creates Personal from the real split-button control without attaching a task", async () => {
    renderActions("epic-personal");

    expect(
      screen
        .getByText("Uses your credits")
        .closest('[aria-hidden="true"],.sr-only'),
    ).toBeNull();
    await pressStart();

    expect(harness.events).toEqual(["create"]);
    expect(harness.createInput).toMatchObject({
      environmentId: null,
      accountContext: { type: "PERSONAL" },
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      region: "us-east",
    });
    expect(harness.toastError).toHaveBeenCalledExactlyOnceWith(
      "Couldn't verify your balance.",
    );
    expect(harness.openTransport).not.toHaveBeenCalled();
  });

  it("reuses the same create key for a transport retry and mints a fresh one for another press", async () => {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: 1, retryDelay: 0 },
      },
    });
    harness.createSandbox.mockRejectedValueOnce(new Error("lost reply"));
    renderActionsWithOrigin("epic-retry", { queryClient: client });
    const start = await pressStart();
    await waitFor(() => expect(harness.createSandbox).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(start.matches(":disabled")).toBe(false));
    const [[first], [retry]] = harness.createSandbox.mock.calls;
    expect(first.clientRequestId).toEqual(expect.any(String));
    expect(retry.clientRequestId).toBe(first.clientRequestId);
    await pressStart();
    expect(harness.createSandbox.mock.calls[2][0].clientRequestId).not.toBe(
      first.clientRequestId,
    );
  });

  it.each([
    { order: "before", replyAt: 1_000 },
    { order: "after", replyAt: 120_001 },
  ])(
    "shows one notice when the real resume refusal arrives $order the Start deadline",
    async ({ replyAt }) => {
      vi.useFakeTimers();
      acceptCreate(undefined);
      authority.publishFleet([PERSONAL_SANDBOX], null);
      harness.entry = stoppedPersonalSandboxEntry();
      // The listed wake has its own larger budget. The late reply must still
      // reach the helper after Start times out, rather than timing out itself.
      harness.listSandboxes.mockResolvedValueOnce(
        sandboxList("suspended", 185_000),
      );
      const resume = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
      harness.runSandboxVerb.mockReturnValueOnce(resume.promise);
      renderActions(null);

      const start = await pressStart();
      await advanceClock(0);
      expect(harness.listSandboxes).toHaveBeenCalledOnce();
      expect(harness.runSandboxVerb).toHaveBeenCalledExactlyOnceWith(
        SANDBOX_ID,
        "resume",
        null,
        185_000,
      );
      expect(start.matches(":disabled")).toBe(true);
      await advanceClock(replyAt);
      const expired = replyAt > 120_000;
      expect(start.matches(":disabled")).toBe(!expired);
      expect(harness.toastError).toHaveBeenCalledTimes(expired ? 1 : 0);
      expect(harness.toastWarning).not.toHaveBeenCalled();

      await changeFixture(() =>
        resume.resolve({
          ...teamCreditRefusal(),
          creditSource: "personal",
        }),
      );
      await advanceClock(0);
      expect(harness.refreshWakeDirectory).toHaveBeenCalledOnce();
      expect(start.matches(":disabled")).toBe(false);
      await advanceClock(Math.max(0, 120_001 - replyAt));

      if (expired) {
        expect(harness.toastError).toHaveBeenCalledExactlyOnceWith(
          "Couldn't wake this sandbox",
          { description: "Try again in a moment." },
        );
        expect(harness.toastWarning).not.toHaveBeenCalled();
      } else {
        expect(harness.toastWarning).toHaveBeenCalledExactlyOnceWith(
          "Not enough credits to wake this sandbox",
          { description: "Add 1.20 credits, then try again." },
        );
        expect(harness.toastError).not.toHaveBeenCalled();
      }
      expect(start.matches(":disabled")).toBe(false);
    },
  );

  it.each([
    {
      scenario:
        "keeps a listed Personal pick pending past the default budget until the sandbox serves",
      readyAt: 120_001,
      directoryReads: 60,
      timedOut: false,
    },
    {
      scenario:
        "ignores a late Personal lease after the extended Start deadline without another notice",
      readyAt: 185_001,
      directoryReads: 61,
      timedOut: true,
    },
  ])("$scenario", async ({ readyAt, directoryReads, timedOut }) => {
    vi.useFakeTimers();
    acceptCreate(185_000);
    authority.publishFleet([PERSONAL_SANDBOX], null);
    harness.entry = stoppedPersonalSandboxEntry();
    harness.listSandboxes.mockImplementation(() =>
      Promise.resolve(
        sandboxList(
          harness.runSandboxVerb.mock.calls.length === 0
            ? "suspended"
            : "awake",
          185_000,
        ),
      ),
    );
    renderActions(null);

    const start = await pressStart();
    await advanceClock(0);
    expect(harness.runSandboxVerb).toHaveBeenCalledOnce();

    await advanceClock(readyAt);
    // This directory never lists the sandbox awake, so after the wake it is
    // read again until the reads give up, 2 minutes on.
    expect(harness.refreshWakeDirectory).toHaveBeenCalledTimes(directoryReads);
    expect(harness.place).not.toHaveBeenCalled();
    expect(start.matches(":disabled")).toBe(!timedOut);
    if (timedOut) {
      expect(harness.toastError).toHaveBeenCalledExactlyOnceWith(
        "Couldn't wake this sandbox",
        { description: "Try again in a moment." },
      );
    } else {
      expect(harness.toastError).not.toHaveBeenCalled();
    }
    expect(harness.toastWarning).not.toHaveBeenCalled();

    await changeFixture(() => {
      authority.connectComputer(NEW_HOST_ID);
    });
    await advanceClock(0);

    if (timedOut) expect(harness.place).not.toHaveBeenCalled();
    else expect(harness.place).toHaveBeenCalledExactlyOnceWith(NEW_HOST_ID);
    expect(start.matches(":disabled")).toBe(false);
    expect(harness.toastError).toHaveBeenCalledTimes(timedOut ? 1 : 0);
    expect(harness.toastWarning).not.toHaveBeenCalled();
  });

  it("uses valid saved Personal defaults from the real Start a sandbox button", async () => {
    harness.defaults.mockImplementation((key) =>
      key === "personal"
        ? {
            os: "linux",
            cpus: 4,
            memoryMb: 8192,
            diskMb: 30720,
            idleMinutes: 14,
            restingMinutes: null,
          }
        : null,
    );
    renderActions("epic-team");

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Host: none selected" }),
      { button: 0 },
    );
    const quotedPersonal = await screen.findByRole("menuitem", {
      name: /New Personal sandbox/,
    });
    expect(quotedPersonal.textContent).toContain("Linux · 4 vCPU · 8 GB");
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    await pressStart();

    expect(harness.createInput).toMatchObject({
      environmentId: null,
      os: "linux",
      cpus: 4,
      memoryMb: 8192,
      diskMb: 30720,
      region: "us-east",
      idleMinutes: 14,
      destroyAfterRestingMinutes: 0,
    });
    expect(harness.events).toEqual(["create"]);
  });

  it("falls back to the catalogue shape when saved Personal defaults are no longer offered", async () => {
    harness.defaults.mockImplementation((key) =>
      key === "personal"
        ? {
            os: "linux",
            cpus: 128,
            memoryMb: 131072,
            diskMb: 204800,
            idleMinutes: 17,
            restingMinutes: null,
          }
        : null,
    );
    renderActions("epic-team");

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Host: none selected" }),
      { button: 0 },
    );
    const cataloguePersonal = await screen.findByRole("menuitem", {
      name: /New Personal sandbox/,
    });
    expect(cataloguePersonal.textContent).toContain("Linux · 2 vCPU · 4 GB");
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    await pressStart();

    expect(harness.createInput).toMatchObject({
      environmentId: null,
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      diskMb: null,
      region: "us-east",
      idleMinutes: 17,
      destroyAfterRestingMinutes: 0,
    });
    expect(harness.events).toEqual(["create"]);
  });

  it("opens the existing host choices from the approved Host: none selected trigger", async () => {
    renderActions("epic-team");

    const trigger = screen.getByRole("button", {
      name: "Host: none selected",
    });
    fireEvent.pointerDown(trigger, { button: 0 });

    expect(
      await screen.findByRole("menuitem", { name: /New Personal sandbox/ }),
    ).toBeTruthy();
    expect(screen.getByRole("menu").classList.contains("min-w-0")).toBe(true);
    expect(screen.getByRole("menu").classList.contains("min-w-32")).toBe(false);
  });

  it.each([undefined, 720, 1440])(
    "reports a program period ignored on Create only when unconfirmed (%s)",
    (minutes) => {
      const request = stagedSandboxCreateRequest(
        {
          os: "linux",
          cpus: 2,
          memoryMb: 4096,
          diskMb: null,
          region: "us-east",
          idleMinutes: 30,
          destroyAfterRestingMinutes: null,
          keepProgramsMinutes: 1440,
        },
        "build",
        null,
        null,
        "one-create",
        undefined,
      );
      expect(request.keepProgramsMinutes).toBe(1440);
      const row = sandboxSummaryFixture({
        state: "awake",
        ...(minutes === undefined ? {} : { keepProgramsMinutes: minutes }),
      });
      warnUnconfirmedCreateSettings(request, row);
      if (minutes === 1440) expect(harness.toastWarning).not.toHaveBeenCalled();
      else
        expect(harness.toastWarning).toHaveBeenCalledExactlyOnceWith(
          expect.stringContaining("paused programs"),
          { id: `sandbox-programs-unconfirmed:${row.id}` },
        );
    },
  );

  it("keeps a pending create in progress when the same composer closes and reopens", async () => {
    const create = Promise.withResolvers<SandboxCreateFetchResult>();
    harness.createSandbox.mockReturnValueOnce(create.promise);
    const first = renderActions("epic-new-chat");

    await pressStart();
    expect(harness.createSandbox).toHaveBeenCalledTimes(1);
    first.unmount();

    const reopened = renderActions("epic-new-chat");
    const start = screen.getByRole("button", { name: "Start a sandbox" });
    expect(start.matches(":disabled")).toBe(true);
    fireEvent.click(start);
    expect(harness.createSandbox).toHaveBeenCalledTimes(1);

    await changeFixture(() =>
      create.resolve({ kind: "network-error", detail: "offline" }),
    );
    await waitFor(() => expect(start.matches(":disabled")).toBe(false));
    reopened.unmount();
  });

  it("lets a new sign-in start the same surface while the old create is unanswered", async () => {
    const oldCreate = Promise.withResolvers<SandboxCreateFetchResult>();
    const newCreate = Promise.withResolvers<SandboxCreateFetchResult>();
    harness.createSandbox
      .mockReturnValueOnce(oldCreate.promise)
      .mockReturnValueOnce(newCreate.promise);
    const first = renderActions("epic-personal");

    await pressStart();
    expect(harness.createSandbox).toHaveBeenCalledTimes(1);
    first.unmount();

    harness.originCurrent = false;
    harness.originGeneration += 1;
    harness.originCurrent = true;
    const reopened = renderActions("epic-personal");
    const start = screen.getByRole("button", { name: "Start a sandbox" });
    expect(start.matches(":disabled")).toBe(false);
    fireEvent.click(start);
    await waitFor(() => expect(harness.createSandbox).toHaveBeenCalledTimes(2));

    await changeFixture(() =>
      oldCreate.resolve({ kind: "network-error", detail: "old account" }),
    );
    expect(start.matches(":disabled")).toBe(true);
    expect(harness.toastError).not.toHaveBeenCalled();

    await changeFixture(() =>
      newCreate.resolve({ kind: "network-error", detail: "offline" }),
    );
    await waitFor(() => expect(start.matches(":disabled")).toBe(false));
    expect(harness.toastError).toHaveBeenCalledTimes(1);
    reopened.unmount();
  });

  it.each([
    [
      ACME_ACCOUNT,
      undefined,
      "Acme couldn't be confirmed as the payer. This sandbox uses your credits.",
    ],
    [
      { type: "PERSONAL" },
      ACME_ACCOUNT.teamId,
      "Your account couldn't be confirmed as the payer. This sandbox uses Acme's credits.",
    ],
    [{ type: "PERSONAL" }, undefined, null],
  ] as const)(
    "keeps one pending start across reopen for %j answered with %s",
    async (accountContext, answered, warning) => {
      vi.useFakeTimers();
      chooseAcme();
      useAccountContextStore.setState({ accountContext });
      acceptPaidCreate(undefined, answered);
      const first = renderActions("epic-new-chat");

      await pressStart();
      await advanceClock(0);
      expect(harness.directoryListeners.size).toBe(1);
      first.unmount();

      const reopened = renderActions("epic-new-chat");
      const start = screen.getByRole("button", { name: "Start a sandbox" });
      expect(start.matches(":disabled")).toBe(true);
      fireEvent.click(start);
      expect(harness.createSandbox).toHaveBeenCalledTimes(1);

      await changeFixture(() =>
        publishSandbox(sandboxHostEntry(NEW_HOST_ID, null)),
      );
      await advanceClock(0);
      expect(harness.openTransport).toHaveBeenCalledTimes(1);
      act(personalSandboxReady);
      await advanceClock(0);
      expect(start.matches(":disabled")).toBe(false);
      expect(harness.createInput?.accountContext).toEqual(accountContext);
      if (warning === null) expect(harness.toastWarning).not.toHaveBeenCalled();
      else
        expect(harness.toastWarning).toHaveBeenCalledExactlyOnceWith(warning, {
          id: `sandbox-payer-unconfirmed:${SANDBOX_ID}`,
        });
      expect(harness.toastError).not.toHaveBeenCalled();
      reopened.unmount();
    },
  );

  it("lets a different task start independently while another task's create is pending", async () => {
    const create = Promise.withResolvers<SandboxCreateFetchResult>();
    harness.createSandbox.mockReturnValueOnce(create.promise);
    const first = renderActions("epic-one");

    fireEvent.click(first.getByRole("button", { name: "Start a sandbox" }));
    await waitFor(() => expect(harness.createSandbox).toHaveBeenCalledTimes(1));

    const second = renderActions("epic-two");
    fireEvent.click(
      within(second.container).getByRole("button", {
        name: "Start a sandbox",
      }),
    );
    await waitFor(() => expect(harness.createSandbox).toHaveBeenCalledTimes(2));

    await changeFixture(() =>
      create.resolve({ kind: "network-error", detail: "offline" }),
    );
    first.unmount();
    second.unmount();
  });

  it.each([
    {
      status: 402,
      code: "insufficient_credit",
      copy: /Not enough credits to start this sandbox/,
    },
    {
      status: 403,
      code: "create_principal_mismatch",
      copy: /can't be created for the selected owner/,
    },
    {
      status: 503,
      code: "provider_unavailable",
      copy: /Sandboxes are unavailable right now/,
    },
    { status: 400, code: "shape_not_offered", copy: /US East doesn't offer/ },
    {
      status: 502,
      code: "provider_failed",
      copy: /Couldn't complete the sandbox action/,
    },
  ])(
    "presents the create refusal once for status $status and leaves the existing pick",
    async ({ status, code, copy }) => {
      authority = mountTestSelectionAuthority({
        hosts: [
          {
            hostId: "current-computer",
            kind: "remote",
            teamOwned: false,
            route: "relay" as const,
          },
        ],
        readyComputers: ["current-computer"],
      });
      authority.goCold("current-computer");
      harness.createSandbox.mockResolvedValueOnce({
        kind: "refused",
        status,
        code,
        reason: null,
        shortfallMc: null,
        newRateMcPerHour: null,
        currentAwakeBurnMcPerHour: null,
        message: null,
      });
      renderActions("epic-personal");
      await pressStart();

      expect(harness.toastError).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(copy),
      );
      expect(harness.place).not.toHaveBeenCalled();
    },
  );

  it("quotes the saved team shape and sends the same shape on the low-credit row", async () => {
    chooseAcme();
    harness.defaults.mockImplementation((key) =>
      key === "team-1"
        ? {
            os: "linux",
            cpus: 4,
            memoryMb: 8192,
            diskMb: 30720,
            idleMinutes: 14,
            restingMinutes: null,
          }
        : null,
    );
    renderActions("epic-team");
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Host: none selected" }),
      { button: 0 },
    );
    const row = await screen.findByRole("menuitem", {
      name: /New .* sandbox .* needs credits/i,
    });
    expect(row.textContent).toMatch(/4 vCPU.*8 GB.*from/);
    fireEvent.click(row);

    await waitFor(() =>
      expect(harness.createInput).toMatchObject({
        environmentId: "team-env",
        os: "linux",
        cpus: 4,
        memoryMb: 8192,
        diskMb: 30720,
        region: "us-east",
        idleMinutes: 14,
        destroyAfterRestingMinutes: 0,
      }),
    );
    expect(harness.createInput).not.toHaveProperty("accountContext");
  });

  it.each([
    { acceptedBudget: undefined, deadline: 120_000 },
    { acceptedBudget: 185_000, deadline: 185_000 },
  ])(
    "never opens a transport for an unlisted sandbox, even at the $deadline ms deadline",
    async ({ acceptedBudget, deadline }) => {
      vi.useFakeTimers();
      acceptCreate(acceptedBudget);
      renderActions(null);
      const button = await pressStart();

      await advanceClock(deadline - 1);
      expect(button.hasAttribute("disabled")).toBe(true);
      expect(harness.toastError).not.toHaveBeenCalled();
      await advanceClock(1);

      expect(harness.openTransport).not.toHaveBeenCalled();
      expect(button.hasAttribute("disabled")).toBe(false);
      expect(harness.toastError).toHaveBeenCalledExactlyOnceWith(
        "Couldn't wake this sandbox",
        { description: "Try again in a moment." },
      );
    },
  );

  it("says why a create failed after its answer and frees the Start button", async () => {
    vi.useFakeTimers();
    acceptCreate(undefined);
    harness.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: NEW_HOST_ID,
            state: "failed",
            failureCode: "boot-timeout",
            lastTransitionAt: new Date(2026, 9, 25, 11, 1).getTime(),
          }),
        ],
      },
    });
    harness.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: {
        sandboxes: [
          sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: NEW_HOST_ID,
            state: "creating",
          }),
        ],
      },
    });
    // The app's client serves a list from cache for a minute; the wait must
    // read past that.
    renderActionsWithOrigin(null, { queryClient: createAppQueryClient() });
    const button = await pressStart();
    await advanceClock(2_000);
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(harness.toastError).not.toHaveBeenCalled();

    await advanceClock(2_000);

    expect(harness.toastError).toHaveBeenCalledExactlyOnceWith(
      "Couldn't start build-box at 11:01 · The sandbox took too long to start. · SBX-0414",
    );
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(harness.place).not.toHaveBeenCalled();
    expect(harness.openTransport).not.toHaveBeenCalled();
  });

  it("reads the directory again as soon as the created sandbox's row turns awake", async () => {
    vi.useFakeTimers();
    acceptCreate(undefined);
    harness.listSandboxes.mockResolvedValue(sandboxList("awake", undefined));
    renderActions(null);
    await pressStart();
    await advanceClock(0);
    // The create's own answer.
    expect(harness.refreshCreateDirectory).toHaveBeenCalledTimes(1);

    await advanceClock(2_000);

    expect(harness.listSandboxes).toHaveBeenCalledOnce();
    expect(harness.refreshCreateDirectory).toHaveBeenCalledTimes(2);
  });

  it.each(["new", "repeated"])(
    "preserves a %s New agent pin when a Personal start from a chat finishes",
    async (choice) => {
      const destination = newConversationSurfaceKey("chat-start");
      const pin = newBotSurfaceKey("chat-start");
      const pick = (hostId: string) =>
        useSurfaceHostSelectionStore.getState().setSelection(pin, hostId);
      if (choice === "repeated") pick(COMPETING_COMPUTER.hostId);
      harness.place.mockImplementation(pick);
      acceptCreate(undefined);
      publishSandbox(sandboxHostEntry(NEW_HOST_ID, null));
      renderActionsWithOrigin("chat-start", {
        originatingChatHostId: ORIGIN_COMPUTER.hostId,
      });
      const button = await pressStart();
      await waitFor(() =>
        expect(harness.openTransport).toHaveBeenCalledWith(NEW_HOST_ID),
      );

      await useStagedSandboxStore
        .getState()
        .pick(destination, null, COMPETING_COMPUTER.hostId);
      pick(COMPETING_COMPUTER.hostId);
      await changeFixture(() => {
        authority.publishFleet([PERSONAL_SANDBOX, COMPETING_COMPUTER], null);
        authority.connectComputer(NEW_HOST_ID);
      });

      await waitFor(() => expect(button.matches(":disabled")).toBe(false));
      expect(useSurfaceHostSelectionStore.getState().selections[pin]).toBe(
        COMPETING_COMPUTER.hostId,
      );
      expect(harness.closeTransport).toHaveBeenCalledOnce();
    },
  );

  it("offers no second start to another surface of the task while one runs, and still one to another task", async () => {
    acceptCreate(undefined);
    publishSandbox(sandboxHostEntry(NEW_HOST_ID, null));
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    render(
      <RunnerHostProvider runnerHost={requireRunnerHost()}>
        <QueryClientProvider client={queryClient}>
          {[
            ["chat-a", "epic-one"],
            ["chat-b", "epic-one"],
            ["other-task", "epic-two"],
          ].map(([surfaceKey, epicId]) => (
            <div key={surfaceKey} data-testid={surfaceKey}>
              <PoolComposerActions
                epicId={epicId}
                surfaceKey={surfaceKey}
                chatAccount={null}
                place={harness.place}
                watchPlacement={null}
                releaseNamedHostOnConnect={null}
                afterSandboxReady={null}
              />
            </div>
          ))}
        </QueryClientProvider>
      </RunnerHostProvider>,
    );
    const startIn = (surfaceKey: string) =>
      within(screen.getByTestId(surfaceKey)).getByRole("button", {
        name: "Start a sandbox",
      });
    expect(startIn("chat-b").matches(":disabled")).toBe(false);

    await changeFixture(() => {
      fireEvent.click(startIn("chat-a"));
    });

    await waitFor(() =>
      expect(startIn("chat-b").matches(":disabled")).toBe(true),
    );
    fireEvent.click(startIn("chat-b"));
    expect(harness.createSandbox).toHaveBeenCalledTimes(1);
    expect(startIn("other-task").matches(":disabled")).toBe(false);

    await waitFor(() =>
      expect(harness.openTransport).toHaveBeenCalledWith(NEW_HOST_ID),
    );
    await changeFixture(() => {
      authority.publishFleet([PERSONAL_SANDBOX], null);
      authority.connectComputer(NEW_HOST_ID);
    });
    await waitFor(() => expect(harness.place).toHaveBeenCalledOnce());
  });

  it("preserves a New agent sandbox picked while a chat start reloads the catalogue", async () => {
    const destination = newConversationSurfaceKey("chat-start");
    const read = Promise.withResolvers<{ data: SandboxCatalogue }>();
    harness.catalogue = null;
    harness.refetchCatalogue.mockReturnValue(read.promise);
    acceptCreate(undefined);
    publishSandbox(sandboxHostEntry(NEW_HOST_ID, null));
    renderActionsWithOrigin("chat-start", {
      originatingChatHostId: ORIGIN_COMPUTER.hostId,
    });
    const button = await pressStart();
    expect(harness.refetchCatalogue).toHaveBeenCalledOnce();

    await useStagedSandboxStore
      .getState()
      .pick(destination, STAGED_NEW_TARGET, null);
    await changeFixture(() =>
      read.resolve({
        data: readinessCatalogue({ warm: 0, coldCreateMeasuredMs: 60_000 }),
      }),
    );
    await waitFor(() =>
      expect(harness.openTransport).toHaveBeenCalledWith(NEW_HOST_ID),
    );
    await changeFixture(() => {
      authority.publishFleet([PERSONAL_SANDBOX], null);
      authority.connectComputer(NEW_HOST_ID);
    });

    await waitFor(() => expect(button.matches(":disabled")).toBe(false));
    expect(harness.place).not.toHaveBeenCalled();
    expect(
      useStagedSandboxStore.getState().bySurface[destination]?.target,
    ).toEqual(STAGED_NEW_TARGET);
  });

  it("pins Personal once its own session is ready while another computer serves", async () => {
    vi.useFakeTimers();
    acceptCreate(undefined);
    renderActions("epic-personal");
    const button = await pressStart();

    await changeFixture(() =>
      publishSandbox(sandboxHostEntry(NEW_HOST_ID, null)),
    );
    await advanceClock(0);
    expect(harness.openTransport).toHaveBeenCalledExactlyOnceWith(NEW_HOST_ID);

    await changeFixture(() => {
      authority.publishFleet([PERSONAL_SANDBOX, COMPETING_COMPUTER], null);
    });
    expect(button.hasAttribute("disabled")).toBe(true);

    await changeFixture(() => {
      authority.goCold(NEW_HOST_ID);
      authority.connectComputer("other-computer");
      authority.finishReturnDamping();
    });
    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "computer",
      hostId: "other-computer",
    });
    expect(button.hasAttribute("disabled")).toBe(true);

    await changeFixture(() => {
      authority.connectComputer(NEW_HOST_ID);
      authority.succeedDial(NEW_HOST_ID);
    });
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(harness.place).toHaveBeenCalledExactlyOnceWith(NEW_HOST_ID);
    expect(harness.toastError).not.toHaveBeenCalled();
  });

  it("shows one wake failure when another computer serves but the sandbox misses the deadline", async () => {
    vi.useFakeTimers();
    acceptCreate(undefined);
    renderActions("epic-personal");
    const button = await pressStart();

    await changeFixture(() =>
      publishSandbox(sandboxHostEntry(NEW_HOST_ID, null)),
    );
    await advanceClock(0);
    expect(harness.openTransport).toHaveBeenCalledTimes(1);

    await changeFixture(() => {
      authority.publishFleet([PERSONAL_SANDBOX, COMPETING_COMPUTER], null);
      authority.goCold(NEW_HOST_ID);
      authority.connectComputer("other-computer");
      authority.finishReturnDamping();
    });
    expect(button.hasAttribute("disabled")).toBe(true);

    await advanceClock(120_000);

    expect(button.hasAttribute("disabled")).toBe(false);
    expect(harness.place).not.toHaveBeenCalled();
    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "computer",
      hostId: "other-computer",
    });
    expect(harness.toastError).toHaveBeenCalledExactlyOnceWith(
      "Couldn't wake this sandbox",
      { description: "Try again in a moment." },
    );
  });

  it("pins a ready team sandbox while another computer keeps serving", async () => {
    acceptCreate(undefined);
    publishSandbox(sandboxHostEntry(NEW_HOST_ID, { id: "team", name: "Acme" }));
    renderActions("epic-team");
    await pressTeam();
    await waitFor(() =>
      expect(harness.openTransport).toHaveBeenCalledExactlyOnceWith(
        NEW_HOST_ID,
      ),
    );
    expect(harness.createInput?.accountContext).toBeUndefined();
    expect(harness.toastWarning).not.toHaveBeenCalled();
    expect(harness.place).not.toHaveBeenCalled();

    await changeFixture(() => teamSandboxReady(true));

    expect(harness.place).toHaveBeenCalledExactlyOnceWith(NEW_HOST_ID);
    expect(harness.closeTransport).toHaveBeenCalledTimes(1);
    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "computer",
      hostId: "other-computer",
    });
  });

  it("saves no team pin once the preferences of the click have ended", async () => {
    acceptCreate(undefined);
    publishSandbox(sandboxHostEntry(NEW_HOST_ID, { id: "team", name: "Acme" }));
    renderActions("epic-team");
    await pressTeam();
    await waitFor(() =>
      expect(harness.openTransport).toHaveBeenCalledExactlyOnceWith(
        NEW_HOST_ID,
      ),
    );

    await changeFixture(endPreferenceLifetime);
    await changeFixture(() => teamSandboxReady(true));

    expect(harness.place).not.toHaveBeenCalled();
    expect(harness.closeTransport).toHaveBeenCalledTimes(1);
    expect(
      screen
        .getByRole("button", { name: "Start a sandbox" })
        .matches(":disabled"),
    ).toBe(false);
  });

  it("still lists a sandbox whose create answers after a Clear", async () => {
    const create = Promise.withResolvers<SandboxCreateFetchResult>();
    harness.createSandbox.mockReturnValueOnce(create.promise);
    renderActions("epic-personal");
    await pressStart();

    await changeFixture(endPreferenceLifetime);
    await changeFixture(() =>
      create.resolve({
        kind: "ok",
        accepted: {
          sandboxId: SANDBOX_ID,
          hostId: NEW_HOST_ID,
          sandbox: sandboxSummaryFixture({
            id: SANDBOX_ID,
            hostId: NEW_HOST_ID,
            state: "creating",
          }),
        },
      }),
    );

    expect(harness.refreshCreateDirectory).toHaveBeenCalledOnce();
    expect(harness.openTransport).not.toHaveBeenCalled();
  });

  it("opens no Personal transport once the preferences of the click have ended", async () => {
    vi.useFakeTimers();
    acceptCreate(undefined);
    renderActions("epic-personal");
    await pressStart();

    await changeFixture(endPreferenceLifetime);
    await changeFixture(() =>
      publishSandbox(sandboxHostEntry(NEW_HOST_ID, null)),
    );
    await advanceClock(0);

    expect(harness.openTransport).not.toHaveBeenCalled();
    expect(harness.toastError).not.toHaveBeenCalled();
  });

  it("keeps a Team start pending through modal close and reopen, then pins its ready host once", async () => {
    const epicId = "pool-team-modal";
    const tabId = "pool-start-tab";
    acceptCreate(undefined);
    fakeModalTaskAttachment();
    useEpicCanvasStore.getState().openEpicTabWithId(tabId, epicId, "Task");
    openModalRequest(epicId, tabId, null);
    const first = renderTaskModalActions(epicId, tabId);

    await pressTeam();
    await waitFor(() => expect(harness.createSandbox).toHaveBeenCalledTimes(1));
    expect(harness.createInput).toMatchObject({ environmentId: "team-env" });
    expect(harness.createSandbox).toHaveBeenCalledTimes(1);
    first.unmount();
    useNewConversationModalOpenStore.getState().close();

    openModalRequest(epicId, tabId, null);
    const reopened = renderTaskModalActions(epicId, tabId);
    const start = screen.getByRole("button", { name: "Start a sandbox" });
    expect(start.matches(":disabled")).toBe(true);
    fireEvent.click(start);
    expect(harness.createSandbox).toHaveBeenCalledTimes(1);

    await changeFixture(() =>
      publishSandbox(
        sandboxHostEntry(NEW_HOST_ID, { id: "team", name: "Acme" }),
      ),
    );
    await waitFor(() =>
      expect(harness.openTransport).toHaveBeenCalledExactlyOnceWith(
        NEW_HOST_ID,
      ),
    );
    await changeFixture(() => teamSandboxReady(false));
    await waitFor(() =>
      expect(
        useSurfaceHostSelectionStore.getState().selections[
          newBotSurfaceKey(epicId)
        ],
      ).toBe(NEW_HOST_ID),
    );

    expect(harness.createSandbox).toHaveBeenCalledTimes(1);
    expect(harness.closeTransport).toHaveBeenCalledTimes(1);
    expect(start.matches(":disabled")).toBe(false);
    expect(harness.toastError).not.toHaveBeenCalled();
    reopened.unmount();
  });

  it("accepts a Team sandbox that becomes ready near the end of its readiness budget", async () => {
    vi.useFakeTimers();
    acceptCreate(undefined);
    fakeModalTaskAttachment();
    renderActions("epic-team-late-ready");

    pressTeamWithFakeTimers();
    await advanceClock(0);
    expect(harness.createSandbox).toHaveBeenCalledTimes(1);
    await changeFixture(() =>
      publishSandbox(
        sandboxHostEntry(NEW_HOST_ID, { id: "team-1", name: "Acme" }),
      ),
    );
    await advanceClock(0);
    expect(harness.openTransport).toHaveBeenCalledExactlyOnceWith(NEW_HOST_ID);

    await advanceClock(119_000);
    expect(harness.place).not.toHaveBeenCalled();
    expect(harness.toastError).not.toHaveBeenCalled();

    await changeFixture(() => teamSandboxReady(false));
    await advanceClock(0);
    expect(harness.place).toHaveBeenCalledExactlyOnceWith(NEW_HOST_ID);
    expect(harness.createSandbox).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ environmentId: "team-env" }),
    );
    expect(harness.closeTransport).toHaveBeenCalledTimes(1);
    expect(harness.toastError).not.toHaveBeenCalled();
  });

  it("reports one Team readiness failure when the listed sandbox never serves", async () => {
    vi.useFakeTimers();
    acceptCreate(undefined);
    fakeModalTaskAttachment();
    renderActions("epic-team-never-ready");

    pressTeamWithFakeTimers();
    await advanceClock(0);
    expect(harness.createSandbox).toHaveBeenCalledTimes(1);
    await changeFixture(() =>
      publishSandbox(
        sandboxHostEntry(NEW_HOST_ID, { id: "team-1", name: "Acme" }),
      ),
    );
    await advanceClock(0);
    expect(harness.openTransport).toHaveBeenCalledExactlyOnceWith(NEW_HOST_ID);

    await advanceClock(120_000);

    expect(harness.place).not.toHaveBeenCalled();
    expect(harness.closeTransport).toHaveBeenCalledTimes(1);
    expect(harness.toastError).toHaveBeenCalledExactlyOnceWith(
      "Couldn't wake this sandbox",
      { description: "Try again in a moment." },
    );
  });

  it.each(["origin record removed", "another modal row opened"] as const)(
    "does not pin the Team host when the $scenario before it becomes ready",
    async (scenario) => {
      const epicId = "pool-team-origin";
      const tabId = "pool-origin-tab";
      acceptCreate(undefined);
      fakeModalTaskAttachment();
      useEpicCanvasStore.getState().openEpicTabWithId(tabId, epicId, "Task");
      openModalRequest(epicId, tabId, null);
      const view = renderTaskModalActions(epicId, tabId);

      await pressTeam();
      await waitFor(() =>
        expect(harness.createSandbox).toHaveBeenCalledTimes(1),
      );
      expect(harness.createInput).toMatchObject({ environmentId: "team-env" });
      await changeFixture(() =>
        publishSandbox(
          sandboxHostEntry(NEW_HOST_ID, { id: "team", name: "Acme" }),
        ),
      );
      await waitFor(() =>
        expect(harness.openTransport).toHaveBeenCalledExactlyOnceWith(
          NEW_HOST_ID,
        ),
      );

      if (scenario === "origin record removed") {
        useEpicCanvasStore.getState().discardTabState(tabId);
      } else {
        openModalRequest(epicId, tabId, "another-chat");
      }
      await changeFixture(() => teamSandboxReady(false));
      await waitFor(() =>
        expect(harness.closeTransport).toHaveBeenCalledTimes(1),
      );

      expect(harness.place).not.toHaveBeenCalled();
      expect(harness.createSandbox).toHaveBeenCalledTimes(1);
      expect(harness.toastError).not.toHaveBeenCalled();
      view.unmount();
    },
  );

  it.each([
    {
      name: "a new task",
      epicId: null,
      expectedEvents: ["create"],
    },
    {
      name: "an already attached task (Acme accepts the idempotent attachment)",
      epicId: "epic-team",
      expectedEvents: ["list", "attach", "create"],
    },
  ])(
    "shows the server's exact low-credit refusal for $name",
    async ({ name, epicId, expectedEvents }) => {
      harness.createSandbox.mockImplementationOnce((input) => {
        harness.events.push("create");
        harness.createInput = input;
        return Promise.resolve(teamCreditRefusal());
      });
      if (epicId === null) {
        useAuthStore.setState({
          profile: {
            userId: "fixture-user",
            userName: "Fixture User",
            email: "fixture@example.invalid",
          },
        });
      }
      renderActions(epicId);
      await pressTeam();

      await waitFor(() => expect(harness.events).toEqual(expectedEvents));
      if (name.startsWith("an already attached task")) {
        expect(harness.attachmentRequests).toHaveLength(1);
        expect(harness.attachmentRequests[0]?.body).toEqual({
          taskId: epicId,
          environmentId: "team-env",
        });
        await expect(
          harness.listEnvironments.mock.results[0]?.value,
        ).resolves.toMatchObject({
          kind: "ok",
          list: {
            environments: [
              expect.objectContaining({
                environmentId: "team-env",
                ownerKind: "organization",
                ownerId: "team-1",
              }),
            ],
          },
        });
      }
      expect(harness.createInput).toMatchObject({ environmentId: "team-env" });
      expect(harness.toastError).toHaveBeenCalledExactlyOnceWith(
        "acme's credits are short $1.20. $1.20 more starts this sandbox for an hour.",
      );
      expect(harness.openTransport).not.toHaveBeenCalled();
      expect(harness.place).not.toHaveBeenCalled();
    },
  );

  it("pins a Team sandbox for a new task, then keeps the primary action Personal", async () => {
    acceptCreate(undefined);
    renderActions(null);
    await pressTeam();

    await waitFor(() => expect(harness.createSandbox).toHaveBeenCalledTimes(1));
    expect(harness.getTeamEnvironment).toHaveBeenCalledExactlyOnceWith(
      "team-1",
    );
    expect(harness.listEnvironments).not.toHaveBeenCalled();
    expect(harness.attachmentTransport).not.toHaveBeenCalled();
    expect(harness.createInput).toMatchObject({ environmentId: "team-env" });

    await changeFixture(() =>
      publishSandbox(
        sandboxHostEntry(NEW_HOST_ID, { id: "team-1", name: "Acme" }),
      ),
    );
    await waitFor(() =>
      expect(harness.openTransport).toHaveBeenCalledExactlyOnceWith(
        NEW_HOST_ID,
      ),
    );
    await changeFixture(() => teamSandboxReady(true));

    await waitFor(() =>
      expect(harness.place).toHaveBeenCalledExactlyOnceWith(NEW_HOST_ID),
    );
    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "computer",
      hostId: "other-computer",
    });

    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Start a sandbox" })
          .matches(":disabled"),
      ).toBe(false),
    );
    await pressStart();
    expect(harness.createSandbox).toHaveBeenCalledTimes(2);
    expect(harness.createInput).toMatchObject({
      environmentId: null,
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      createdByTaskId: null,
    });
    expect(harness.attachmentTransport).not.toHaveBeenCalled();
  });

  it.each([
    {
      scenario: "the paid-plan owner attaches an unattached task",
      status: 200,
      text: JSON.stringify({ attached: true }),
      createExpected: true,
      refusal: null,
    },
    {
      scenario: "a paid-plan editor cannot attach another owner's task",
      status: 403,
      text: JSON.stringify({ error: "This viewer cannot change grants" }),
      createExpected: false,
      refusal:
        "This task can't use that team's computers. Choose another computer or sandbox.",
    },
    {
      scenario:
        "an editor uses the already attached Acme task through an idempotent attach success",
      status: 200,
      text: JSON.stringify({ attached: true }),
      createExpected: true,
      refusal: null,
    },
    {
      scenario: "a paid-plan team can use a task it owns",
      status: 200,
      text: JSON.stringify({ attached: true }),
      createExpected: true,
      refusal: null,
    },
    {
      scenario:
        "the owner of an unattached task is refused without a paid plan",
      status: 403,
      text: JSON.stringify({
        error: "Sharing with this team requires a paid team plan",
      }),
      createExpected: false,
      refusal: "This team needs the Sync plan before it can share tasks.",
    },
    {
      scenario:
        "an already attached task is refused when the team has no paid plan",
      status: 403,
      text: JSON.stringify({
        error: "Sharing with this team requires a paid team plan",
      }),
      createExpected: false,
      refusal: "This team needs the Sync plan before it can share tasks.",
    },
    {
      scenario:
        "a task owned by the team is refused when the team has no paid plan",
      status: 403,
      text: JSON.stringify({
        error: "Sharing with this team requires a paid team plan",
      }),
      createExpected: false,
      refusal: "This team needs the Sync plan before it can share tasks.",
    },
    {
      scenario: "a malformed paid-plan refusal uses the existing owner message",
      status: 403,
      text: "invalid JSON",
      createExpected: false,
      refusal:
        "This task can't use that team's computers. Choose another computer or sandbox.",
    },
    {
      scenario:
        "an unavailable attach service uses the existing generic message",
      status: 503,
      text: null,
      createExpected: false,
      refusal: "Couldn't complete the sandbox action.",
    },
  ])(
    "routes the real Team row through the cloud attach for $scenario",
    async ({ scenario, status, text, createExpected, refusal }) => {
      harness.attachmentTransport.mockImplementationOnce((request) => {
        harness.attachmentRequests.push(request);
        harness.events.push("attach");
        return Promise.resolve({ status, text });
      });
      renderActions("epic-team");
      await pressTeam();

      if (createExpected) {
        await waitFor(() =>
          expect(harness.events).toEqual(["list", "attach", "create"]),
        );
        expect(harness.createInput).toMatchObject({
          environmentId: "team-env",
        });
      } else {
        if (refusal === null) throw new Error("Expected a refusal message");
        await waitFor(() =>
          expect(harness.toastError).toHaveBeenCalledExactlyOnceWith(refusal),
        );
        expect(harness.events).toEqual(["list", "attach"]);
        expect(harness.createSandbox).not.toHaveBeenCalled();
      }

      if (scenario.includes("already attached Acme task")) {
        expect(harness.attachmentRequests).toHaveLength(1);
        expect(harness.attachmentRequests[0]?.body).toEqual({
          taskId: "epic-team",
          environmentId: "team-env",
        });
        await expect(
          harness.listEnvironments.mock.results[0]?.value,
        ).resolves.toMatchObject({
          kind: "ok",
          list: {
            environments: [
              expect.objectContaining({
                environmentId: "team-env",
                ownerKind: "organization",
                ownerId: "team-1",
              }),
            ],
          },
        });
      }

      expect(harness.openTransport).not.toHaveBeenCalled();
      const start = screen.getByRole("button", { name: "Start a sandbox" });
      const connect = screen.getByRole("button", {
        name: "Connect a computer",
      });
      expect(start.matches(":disabled")).toBe(false);
      expect(connect).toBeTruthy();
    },
  );

  it("drops an in-flight Team create after the source sandbox becomes busy, then releases the start for retry", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const auth = harness.authService;
    if (auth === null) throw new Error("The test host binding is missing");
    const listKey = sandboxQueryKeys.list(auth, null);
    const attachment = Promise.withResolvers<{
      readonly environmentId: string;
    }>();
    const attachTeam = vi.fn(() => attachment.promise);
    harness.attachmentMutation = { mutateAsync: attachTeam };
    authority.publishFleet([ORIGIN_COMPUTER], null);
    const view = renderActionsWithOrigin("epic-team-busy-race", {
      queryClient,
      originatingChatHostId: ORIGIN_COMPUTER.hostId,
    });

    await pressTeam();
    await waitFor(() => expect(attachTeam).toHaveBeenCalledTimes(1));
    const start = screen.getByRole("button", { name: "Start a sandbox" });
    expect(start.matches(":disabled")).toBe(true);

    const getQueryData = vi.spyOn(queryClient, "getQueryData");

    await act(async () => {
      queryClient.setQueryData<SandboxListResponse>(listKey, {
        sandboxes: [
          sandboxSummaryFixture({
            hostId: "origin-computer",
            state: "resuming",
            displayName: "busy sandbox",
          }),
        ],
      });
      expect(
        queryClient.getQueryData<SandboxListResponse>(listKey)?.sandboxes[0]
          ?.state,
      ).toBe("resuming");
      getQueryData.mockClear();
      attachment.resolve({ environmentId: "team-env" });
      await attachment.promise;
    });

    await waitFor(() => expect(start.matches(":disabled")).toBe(false));
    expect(getQueryData).toHaveBeenCalledWith(listKey);
    expect(harness.createSandbox).not.toHaveBeenCalled();
    expect(harness.toastError).not.toHaveBeenCalled();
    expect(harness.toastWarning).not.toHaveBeenCalled();

    act(() => {
      queryClient.setQueryData<SandboxListResponse>(listKey, {
        sandboxes: [],
      });
    });
    await pressTeam();
    await waitFor(() => expect(attachTeam).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(harness.createSandbox).toHaveBeenCalledTimes(1));
    expect(harness.createInput).toMatchObject({ environmentId: "team-env" });

    view.unmount();
    queryClient.clear();
  });

  it("creates a selected Team sandbox after an unrelated Personal computer takes over during attach", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const auth = harness.authService;
    if (auth === null) throw new Error("The test host binding is missing");
    const listKey = sandboxQueryKeys.list(auth, null);
    queryClient.setQueryData<SandboxListResponse>(listKey, { sandboxes: [] });
    const attachment = Promise.withResolvers<{
      readonly environmentId: string;
    }>();
    const attachTeam = vi.fn(() => attachment.promise);
    harness.attachmentMutation = { mutateAsync: attachTeam };
    authority.publishFleet([ORIGIN_COMPUTER, COMPETING_COMPUTER], null);
    const view = renderActionsWithOrigin("epic-team-peer-takeover", {
      queryClient,
      originatingChatHostId: ORIGIN_COMPUTER.hostId,
    });

    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "pool",
    });
    await pressTeam();
    await waitFor(() => expect(attachTeam).toHaveBeenCalledTimes(1));

    act(() => {
      authority.connectComputer(COMPETING_COMPUTER.hostId);
      authority.finishReturnDamping();
    });
    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "computer",
      hostId: COMPETING_COMPUTER.hostId,
    });
    expect(authority.hasLiveTransport(ORIGIN_COMPUTER.hostId)).toBe(false);
    expect(
      queryClient.getQueryData<SandboxListResponse>(listKey)?.sandboxes,
    ).toEqual([]);

    await act(async () => {
      attachment.resolve({ environmentId: "team-env" });
      await attachment.promise;
    });
    await waitFor(() => expect(harness.createSandbox).toHaveBeenCalledTimes(1));
    expect(attachTeam).toHaveBeenCalledTimes(1);
    expect(harness.createInput).toMatchObject({ environmentId: "team-env" });

    view.unmount();
    queryClient.clear();
  });

  it("does not use a landing environment read after the sign-in changes", async () => {
    const environmentRead = Promise.withResolvers<TeamEnvironmentFetchResult>();
    harness.getTeamEnvironment.mockReturnValueOnce(environmentRead.promise);
    renderActions(null);
    await pressTeam();
    await waitFor(() =>
      expect(harness.getTeamEnvironment).toHaveBeenCalledTimes(1),
    );

    await changeFixture(() => {
      harness.originCurrent = false;
      environmentRead.resolve({
        kind: "ok",
        environmentId: "old-account-environment",
      });
    });

    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Start a sandbox" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    expect(harness.attachmentTransport).not.toHaveBeenCalled();
    expect(harness.createSandbox).not.toHaveBeenCalled();
    expect(harness.toastError).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
  });

  it("does not attach or create from an existing task after its environment read crosses sign-in", async () => {
    const environmentRead = Promise.withResolvers<EnvironmentDirectoryResult>();
    harness.listEnvironments.mockReturnValueOnce(environmentRead.promise);
    renderActions("epic-team");
    await pressTeam();
    await waitFor(() =>
      expect(harness.listEnvironments).toHaveBeenCalledTimes(1),
    );

    await changeFixture(() => {
      harness.originCurrent = false;
      environmentRead.resolve({
        kind: "ok",
        list: {
          environments: [
            {
              environmentId: "old-account-environment",
              ownerKind: "organization",
              ownerId: "team-1",
              roomId: "old-account-room",
              label: "Old account environment",
            },
          ],
        },
      });
    });

    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Start a sandbox" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    expect(harness.attachmentTransport).not.toHaveBeenCalled();
    expect(harness.createSandbox).not.toHaveBeenCalled();
    expect(harness.toastError).not.toHaveBeenCalled();
  });

  it("keeps a failed environment read on the existing task from attaching or creating", async () => {
    harness.listEnvironments.mockResolvedValueOnce({ kind: "unavailable" });
    renderActions("epic-team");
    await pressTeam();

    await waitFor(() =>
      expect(harness.toastError).toHaveBeenCalledExactlyOnceWith(
        "Couldn't complete the sandbox action.",
      ),
    );
    expect(harness.attachmentTransport).not.toHaveBeenCalled();
    expect(harness.createSandbox).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
  });

  it("stops quietly when the sign-in changes while the attachment is on the wire", async () => {
    const attachment = Promise.withResolvers<{
      status: number;
      text: string | null;
    }>();
    harness.attachmentTransport.mockReturnValueOnce(attachment.promise);
    renderActions("epic-team");
    await pressTeam();
    await waitFor(() =>
      expect(harness.attachmentTransport).toHaveBeenCalledTimes(1),
    );

    await changeFixture(() => {
      harness.originCurrent = false;
      attachment.resolve({
        status: 200,
        text: JSON.stringify({ attached: true }),
      });
    });

    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Start a sandbox" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    expect(harness.toastError).not.toHaveBeenCalled();
    expect(harness.createSandbox).not.toHaveBeenCalled();
  });

  it("does not create when the sign-in changes after attach succeeds but before create", async () => {
    harness.attachmentMutation = {
      mutateAsync: () => {
        harness.events.push("attach-succeeded");
        harness.originCurrent = false;
        return Promise.resolve({ environmentId: "old-account-environment" });
      },
    };
    renderActions("epic-team");
    await pressTeam();

    await waitFor(() => expect(harness.events).toEqual(["attach-succeeded"]));
    expect(harness.createSandbox).not.toHaveBeenCalled();
    expect(harness.toastError).not.toHaveBeenCalled();
  });

  it("lists no team sandbox for a personal task", async () => {
    harness.scope.mockReturnValue({
      kind: "known",
      teamId: null,
    });
    renderActions("epic-personal");

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Host: none selected" }),
      { button: 0 },
    );
    const rows = await screen.findAllByRole("menuitem", {
      name: /New .* sandbox/,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("New Personal sandbox");
  });

  it("lists only the team's sandbox for a team task and starts it in the team", async () => {
    harness.scope.mockReturnValue({
      kind: "known",
      teamId: "team-1",
    });
    renderActions("epic-team");

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Host: none selected" }),
      { button: 0 },
    );
    const rows = await screen.findAllByRole("menuitem", {
      name: /New .* sandbox/,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).not.toContain("Personal");
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    await pressStart();

    await waitFor(() => expect(harness.createSandbox).toHaveBeenCalledOnce());
    expect(harness.createInput).toMatchObject({ environmentId: "team-env" });
  });

  it("holds Start a sandbox while the task's access list is being read", () => {
    harness.scope.mockReturnValue({ kind: "pending" });
    renderActions("epic-unread");

    expect(
      screen
        .getByRole("button", { name: /Start a sandbox/ })
        .matches(":disabled"),
    ).toBe(true);
  });

  it("opens the existing Add host flow from Connect a computer", () => {
    renderActions(null);

    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Connect a computer" }),
      );
    });

    expect(useAddHostDialogStore.getState().open).toBe(true);
    expect(harness.openSettings).toHaveBeenCalledTimes(1);
  });
});
