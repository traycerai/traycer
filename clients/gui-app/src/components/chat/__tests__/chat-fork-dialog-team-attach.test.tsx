import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  createRequestContext,
  identityFromAuthenticatedUser,
} from "@traycer/protocol/auth/request-context";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  FakeStreamClient,
  FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { StatusChangeHandler } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  TEAM_PLAN_REQUIRED_MESSAGE,
  type TaskEnvironmentAttachmentResult,
} from "@traycer-clients/shared/host-client/task-environment-attachment";
import { AuthService } from "@/lib/auth/auth-service";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";

const TAB_HOST_ID = "tab-host-id";
const TEAM_HOST_ID = "team-host-id";
const TEAM_ID = "team-9";
const TEAM_ENVIRONMENT_ID = "team-9-environment";

const dialogMocks = vi.hoisted(() => ({
  /** Every `epic.createChat` the dialog sent, with the client it was sent on. */
  creates: [] as Array<{ readonly client: unknown; readonly input: unknown }>,
  events: [] as string[],
  completeCreates: false,
  clientsByHostId: new Map<string, unknown>(),
  /** The host the app-wide (effective) client belongs to. */
  appWideHostId: "tab-host-id",
  directoryHosts: [] as HostDirectoryEntry[],
  toastError: vi.fn<(message: string) => void>(),
}));

vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  return {
    ...actual,
    toast: Object.assign(
      (...args: Parameters<typeof actual.toast>) => actual.toast(...args),
      actual.toast,
      { error: dialogMocks.toastError },
    ),
  };
});

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicCreateChatForHostClient: (client: unknown) => ({
    mutate: (
      input: unknown,
      options:
        | {
            readonly onSuccess?: (result: {
              readonly chatId: string;
              readonly refusal?: undefined;
            }) => void;
          }
        | undefined,
    ) => {
      dialogMocks.events.push("create");
      dialogMocks.creates.push({ client, input });
      if (dialogMocks.completeCreates) {
        options?.onSuccess?.({ chatId: "forked-chat" });
      }
    },
    isPending: false,
    error: null,
    variables: null,
    reset: () => undefined,
    data: null,
    isError: false,
    isSuccess: false,
    status: "idle",
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    if (hostId === null) return null;
    return dialogMocks.clientsByHostId.get(hostId) ?? null;
  },
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () =>
      dialogMocks.clientsByHostId.get(dialogMocks.appWideHostId) ?? null,
  };
});

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: dialogMocks.directoryHosts }),
}));

vi.mock("@/hooks/chats/use-clone-source-owner", () => ({
  useCloneSourceOwnerUserId: () => null,
}));

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => TAB_HOST_ID,
}));

vi.mock("@/hooks/host/use-host-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/host/use-host-query")>()),
  useHostQuery: (args: { readonly method?: string }) => {
    if (args.method === "providers.list") {
      return {
        data: {
          providers: [
            {
              providerId: "claude-code",
              enabled: true,
              disabledBy: null,
              selected: { kind: "bundled" },
              candidates: [],
              auth: {
                status: "authenticated",
                badgeText: null,
                label: null,
                detail: null,
              },
              authPending: false,
              checkedAt: null,
              apiKey: { supported: false, configured: false, source: null },
              terminalAgentArgs: "",
              envOverrides: [],
              loginCapability: null,
              availabilityPending: false,
              nativeCapabilities: {
                supportedTabs: ["general", "env", "usage"],
                mcp: null,
                plugins: null,
                skills: null,
                modelProviders: null,
              },
              managedInstallState: null,
              versionVisibility: null,
              advisory: null,
              profiles: [
                {
                  profileId: "ambient",
                  kind: "ambient",
                  authType: "oauth",
                  label: "Terminal account",
                  auth: {
                    status: "authenticated",
                    badgeText: null,
                    label: null,
                    detail: null,
                  },
                  identity: null,
                  usageUpdatedAt: null,
                  rateLimitStatus: "unknown",
                  rateLimitLimitedScopes: null,
                  duplicateOfProfileId: null,
                  accentColor: null,
                  ambientDriftNotice: null,
                },
              ],
            },
          ],
        },
      };
    }
    return { data: undefined };
  },
}));

vi.mock("@/components/home/pickers/harness-model-picker", () => ({
  HarnessModelPicker: () => (
    <button type="button" aria-label="Harness picker">
      Claude Opus
    </button>
  ),
}));

vi.mock("@/components/home/pickers/agent-mode-toggle", () => ({
  AgentModeToggle: () => (
    <button type="button" aria-label="Agent mode">
      Regular
    </button>
  ),
}));

vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({
    ActiveHostWorkspaceControls: () => <div data-testid="fork-workspace" />,
  }),
);

vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQueryForClient: () => ({
    data: {
      harnesses: [
        {
          id: "claude",
          label: "Claude Code",
          available: true,
          error: null,
          modes: ["gui", "tui"],
          requiresApiKey: false,
          supportedPermissionModes: ["supervised"],
        },
      ],
    },
    isPending: false,
  }),
  useGuiHarnessModelsQueryForClient: () => ({
    data: {
      models: [
        {
          harnessId: "claude",
          slug: "claude-opus-4-7",
          label: "Claude Opus",
          description: null,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: null,
          supportedReasoningEfforts: [],
          defaultServiceTier: null,
          supportedServiceTiers: [],
          metadata: {},
        },
      ],
    },
    isPending: false,
  }),
}));

import {
  newBotSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { ChatForkDialog, type ChatForkDialogTarget } from "../chat-fork-dialog";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import { useSeededWorkspaceSnapshotStore } from "@/stores/worktree/seeded-workspace-snapshot-store";
import {
  publishEnvironmentArmScope,
  useEnvironmentArmChats,
} from "@/hooks/environment/use-environment-arms";

const FORBIDDEN_COPY = "Ask the task's owner to continue it on a team host.";

/** An arm stream the pool can end as it ends one for an unattached task. */
class ArmSession extends FakeStreamSession {
  private statusListener: StatusChangeHandler | null = null;

  override onStatusChange(handler: StatusChangeHandler): void {
    this.statusListener = handler;
    super.onStatusChange(handler);
  }

  forbid(): void {
    this.statusListener?.(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "FORBIDDEN",
          reason: "FORBIDDEN: access denied.",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      null,
      null,
    );
  }
}

/** The pool's stream client: every subscription an open {@link ArmSession}. */
class PoolArmClient extends FakeStreamClient {
  readonly armSessions: ArmSession[] = [];

  constructor() {
    super(true);
  }

  override subscribe(method: string, params: unknown): ArmSession {
    const session = new ArmSession();
    this.armSessions.push(session);
    this.subscribes.push({ method, params });
    session.emitStatus("open");
    return session;
  }
}

function teamChat(chatId: string): CloudChatSummary {
  return {
    identity: { taskId: "epic-test", chatId, ownerUserId: TEAM_ENVIRONMENT_ID },
    ownerHostId: TEAM_HOST_ID,
    createdAt: 1,
    visibility: "private",
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
  };
}

function personalEntry(hostId: string, label: string): HostDirectoryEntry {
  return {
    hostId,
    label,
    kind: "local",
    websocketUrl: `ws://127.0.0.1:0/${hostId}`,
    version: "0.0.0-mock",
    transportDialability: "dialable",
  };
}

/** A team's sandbox: a remote row whose `sandbox.ownerTeamId` names the team. */
function teamSandboxEntry(
  hostId: string,
  teamId: string,
): RemoteHostDirectoryEntry {
  return {
    ...keylessDirectoryPq,
    hostId,
    label: "Team sandbox",
    kind: "remote",
    websocketUrl: "wss://relay.invalid/attach",
    version: "1.2.3",
    transportDialability: "dialable",
    owner: null,
    remoteStatus: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: null,
      lastSeenAt: null,
    },
    publicKey: `pubkey-${hostId}`,
    relayFuseGrace: false,
    sandbox: {
      state: "awake",
      frozen: false,
      profile: "agent",
      ownerTeamName: "Team",
      ownerTeamId: teamId,
    },
  };
}

interface AttachCall {
  readonly params: unknown;
  readonly settle: (outcome: "resolve" | HostRpcError) => void;
}

/** `epic.attachEnvironment` calls the person's host received, held open. */
const attachCalls: AttachCall[] = [];
interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {
    throw new Error("resolve called before assignment");
  };
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

let heldAttachmentPost: Deferred<TaskEnvironmentAttachmentResult> | null = null;
const authnCalls: Array<
  | { readonly kind: "list"; readonly bearer: string }
  | {
      readonly kind: "attach";
      readonly bearer: string;
      readonly request: {
        readonly taskId: string;
        readonly environmentId: string;
      };
    }
> = [];

let authService: AuthService | null = null;
let authRunnerHost: MockRunnerHost | null = null;
let authRuntime: HostRuntime<HostRpcRegistry> | null = null;
let authDirectory: HostDirectoryService | null = null;
let runtimeBinding: HostRuntimeBinding<HostRpcRegistry> | null = null;

const TEAM_ENVIRONMENT = {
  environmentId: TEAM_ENVIRONMENT_ID,
  ownerKind: "organization" as const,
  ownerId: TEAM_ID,
  roomId: "team-9-room",
  label: "Team",
};

function validAuthnResponse(userId: string): Response {
  return new Response(
    JSON.stringify({
      user: {
        id: userId,
        name: `${userId} display`,
        providerId: `gh-${userId}`,
        providerHandle: userId,
        providerType: "GITHUB",
        email: `${userId}@example.com`,
        avatarUrl: null,
        activatedAt: null,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
        lastSeenAt: null,
        privacyMode: false,
        isLearningEnabled: true,
      },
      userSubscription: {
        id: `sub-${userId}`,
        userID: userId,
        orgID: null,
        teamID: null,
        customerId: `cus-${userId}`,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
        subscriptionExpiry: null,
        trialEndsAt: null,
        subscriptionStatus: "FREE",
        hasPaymentMethod: false,
        isInTrial: false,
        rechargeRateSeconds: 0,
      },
      teamSubscriptions: [],
      payAsYouGoUsage: { allowPayAsYouGo: false },
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "x-traycer-user-record-version": "2.0",
      },
    },
  );
}

function createAuthRunnerHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

async function signInAs(
  service: AuthService,
  runnerHost: MockRunnerHost,
  token: string,
): Promise<void> {
  await service.signIn();
  runnerHost.deviceFlow.emitResult({
    kind: "authorized",
    token,
    refreshToken: `${token}-refresh`,
  });
  await waitFor(() => {
    expect(service.getCurrentSessionSnapshot().token).toBe(token);
  });
}

function requireAuthService(): AuthService {
  if (authService === null) throw new Error("AuthService fixture is missing");
  return authService;
}

function requireAuthRunnerHost(): MockRunnerHost {
  if (authRunnerHost === null)
    throw new Error("MockRunnerHost fixture is missing");
  return authRunnerHost;
}

function requireRuntimeBinding(): HostRuntimeBinding<HostRpcRegistry> {
  if (runtimeBinding === null)
    throw new Error("HostRuntimeBinding fixture is missing");
  return runtimeBinding;
}

function attachHandler(
  hostId: string,
): (params: unknown) => Promise<{ readonly prepared: true }> {
  return (params) =>
    new Promise((resolve, reject) => {
      dialogMocks.events.push(`attach-sent@${hostId}`);
      attachCalls.push({
        params,
        settle: (outcome) => {
          dialogMocks.events.push("attach-settled");
          if (outcome === "resolve") resolve({ prepared: true });
          else reject(outcome);
        },
      });
    });
}

function buildHostClient(
  entry: HostDirectoryEntry,
  withAttachHandler: boolean,
): HostClient<HostRpcRegistry> {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-${entry.hostId}`,
      handlers: withAttachHandler
        ? {
            "epic.attachEnvironment": (params) =>
              attachHandler(entry.hostId)(params),
          }
        : {},
    }),
    findHostById: (id) => (id === entry.hostId ? entry : null),
  });
  // The person's authenticated request context: without one the client
  // refuses every request before the messenger.
  spine.setRequestContext(
    createRequestContext({
      identity: identityFromAuthenticatedUser(
        createAuthenticatedUserFixture(undefined),
      ),
      bearerToken: "person-bearer",
      origin: "renderer",
      connectionId: undefined,
      operationId: undefined,
      externalAbortSignal: undefined,
      cloudAuthorized: true,
    }),
  );
  return spine.createRequester(entry);
}

const TAB_ENTRY = personalEntry(TAB_HOST_ID, "Personal host");
const TEAM_ENTRY = teamSandboxEntry(TEAM_HOST_ID, TEAM_ID);
// The attachment is sent on the person's own host: the tab host's client is
// the app-wide client here. The team host's client has no attach handler, so
// an attach sent to it would fail loudly instead of resolving.
const TAB_HOST_CLIENT = buildHostClient(TAB_ENTRY, true);
const TEAM_HOST_CLIENT = buildHostClient(TEAM_ENTRY, false);

const SETTINGS_SEED: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-opus-4-7",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const SOURCE_FOLDER = {
  path: "/repo/source",
  name: "source",
  repoIdentifier: null,
  hostId: null,
};

function forkTarget(): ChatForkDialogTarget {
  return {
    sourceChatId: "source-chat",
    sourceChatTitle: "Source chat",
    assistantMessageId: "assistant-message-1",
    interviewBlockId: null,
    parentId: null,
    settingsSeed: SETTINGS_SEED,
    workspaceSeed: {
      workspace: {
        folders: [SOURCE_FOLDER.path],
        folderInfoByPath: { [SOURCE_FOLDER.path]: SOURCE_FOLDER },
        primaryPath: SOURCE_FOLDER.path,
      },
      intent: {
        entries: [
          {
            kind: "local",
            workspacePath: SOURCE_FOLDER.path,
            repoIdentifier: null,
            isPrimary: true,
          },
        ],
      },
    },
    seedIntentOverride: null,
    carriedInterviews: "settled",
    forkMode: "plain",
    initialHostId: TEAM_HOST_ID,
    onlyHostIds: null,
    stagedSandbox: null,
    carriesComposerDraft: false,
  };
}

const onOpenChange = vi.fn<(open: boolean) => void>();

/**
 * Mounted closed, then opened: the target's `initialHostId` seeds the selected
 * host only on an open TRANSITION.
 */
function renderDialog(): void {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const ui = (open: boolean) => (
    <HostRuntimeContext.Provider value={requireRuntimeBinding()}>
      <QueryClientProvider client={queryClient}>
        <ChatForkDialog
          open={open}
          target={forkTarget()}
          epicId="epic-test"
          tabId="tab-test"
          onOpenChange={onOpenChange}
        />
      </QueryClientProvider>
    </HostRuntimeContext.Provider>
  );
  const view = render(ui(false), { wrapper: HostRuntimeTestProvider });
  view.rerender(ui(true));
}

function fillTitle(): void {
  fireEvent.change(screen.getByRole("textbox", { name: "Fork agent title" }), {
    target: { value: "Sibling fork" },
  });
}

function forkButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: "Fork" });
}

function rpcError(
  code:
    | "FORBIDDEN"
    | "E_HOST_UNSUPPORTED"
    | "RPC_ERROR"
    | "E_SHARE_PENDING_BUSY"
    | "E_SHARE_NOT_OWNED",
): HostRpcError {
  return new HostRpcError({
    code,
    message: "refused by the host",
    requestId: "req-attach",
    method: "epic.attachEnvironment",
    fatalDetails: null,
  });
}

function teamPlanRequiredError(): HostRpcError {
  return new HostRpcError({
    code: "FORBIDDEN",
    message: TEAM_PLAN_REQUIRED_MESSAGE,
    requestId: "req-attach-plan-required",
    method: "epic.attachEnvironment",
    fatalDetails: null,
  });
}

async function startFork(): Promise<void> {
  renderDialog();
  fillTitle();
  expect(forkButton().disabled).toBe(false);
  fireEvent.click(forkButton());
  await waitFor(() => {
    expect(attachCalls).toHaveLength(1);
  });
}

describe("ChatForkDialog continuing a personal task on a team host", () => {
  beforeEach(async () => {
    dialogMocks.creates.length = 0;
    dialogMocks.events.length = 0;
    dialogMocks.completeCreates = false;
    dialogMocks.toastError.mockReset();
    useSurfaceHostSelectionStore.getState().resetForTests();
    attachCalls.length = 0;
    heldAttachmentPost = null;
    onOpenChange.mockReset();
    dialogMocks.clientsByHostId.clear();
    dialogMocks.appWideHostId = TAB_HOST_ID;
    dialogMocks.clientsByHostId.set(TAB_HOST_ID, TAB_HOST_CLIENT);
    dialogMocks.clientsByHostId.set(TEAM_HOST_ID, TEAM_HOST_CLIENT);
    dialogMocks.directoryHosts = [TAB_ENTRY, TEAM_ENTRY];
    authnCalls.length = 0;
    const runnerHost = createAuthRunnerHost();
    const auth = new AuthService({ runnerHost });
    authService = auth;
    authRunnerHost = runnerHost;
    vi.stubGlobal(
      "fetch",
      (_input: RequestInfo | URL, init: RequestInit | undefined) => {
        const authorization = new Headers(init?.headers).get("Authorization");
        const userId =
          authorization?.includes("token-b") === true ? "user-b" : "user-a";
        return Promise.resolve(validAuthnResponse(userId));
      },
    );
    vi.spyOn(runnerHost, "listEnvironments").mockImplementation((bearer) => {
      authnCalls.push({ kind: "list", bearer });
      return Promise.resolve({
        kind: "ok",
        list: { environments: [TEAM_ENVIRONMENT] },
      });
    });
    vi.spyOn(runnerHost, "attachTaskEnvironment").mockImplementation(
      (bearer, request) => {
        authnCalls.push({ kind: "attach", bearer, request });
        return heldAttachmentPost?.promise ?? Promise.resolve({ kind: "ok" });
      },
    );
    const directory = new HostDirectoryService({
      runnerHost,
      remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [] }),
      onRegistryPollTick: null,
      authContextId: () => auth.currentAuthEra().identity,
      credentialGeneration: () => auth.getCredentialGeneration(),
      localHostIdSeeder: () => Promise.resolve(TAB_HOST_ID),
    });
    authDirectory = directory;
    let requestId = 0;
    const runtime = new HostRuntime<HostRpcRegistry>({
      runnerHost,
      onHostTokenRenewal: () => undefined,
      registry: hostRpcRegistry,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => `auth-runtime-${++requestId}`,
        handlers: {},
      }),
      requestContextProvider: auth.getRequestContextProvider(),
      directory,
      invalidator: createHostQueryInvalidator(new QueryClient()),
      schedulingPolicy: hostRpcSchedulingPolicy,
      authorityRegistry: null,
      requestCoordinator: null,
      selectedHostId: () => TAB_HOST_ID,
      servingDecision: () => NO_SERVING_PEER_DECISION,
      connectionRegistry: null,
      singleAttemptMessenger: null,
    });
    authRuntime = runtime;
    runtimeBinding = {
      runtime,
      hostClient: runtime.hostClient,
      directory,
      auth,
      hostId: TAB_HOST_ID,
    };
    await signInAs(auth, runnerHost, "token-a");
    const rows = new Map<string, HostDirectoryEntry>([
      [TAB_HOST_ID, TAB_ENTRY],
      [TEAM_HOST_ID, TEAM_ENTRY],
    ]);
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => rows.get(hostId) ?? null,
        onDirectoryChanged: () => ({ dispose: () => undefined }),
      },
      leases: null,
    });
    useWorktreeIntentStagingStore.getState().resetForTests();
    useSeededWorkspaceSnapshotStore.getState().resetForTests();
  });

  afterEach(() => {
    publishEnvironmentArmScope(null, "ready", false, false);
    resetNegotiatedManifests();
    resetHostConnectionRegistryForTest();
    useSurfaceHostSelectionStore.getState().resetForTests();
    useWorktreeIntentStagingStore.getState().resetForTests();
    useSeededWorkspaceSnapshotStore.getState().resetForTests();
    cleanup();
    authRuntime?.dispose();
    authDirectory?.dispose();
    authService?.dispose();
    authService = null;
    authRunnerHost = null;
    authRuntime = null;
    authDirectory = null;
    runtimeBinding = null;
    heldAttachmentPost = null;
    vi.unstubAllGlobals();
  });

  it("waits for preparation before the person's sign-in attaches the task and the team host creates it", async () => {
    await startFork();

    expect(attachCalls[0]?.params).toEqual({
      epicId: "epic-test",
    });
    expect(dialogMocks.creates).toHaveLength(0);
    expect(authnCalls).toEqual([]);

    attachCalls[0]?.settle("resolve");
    await waitFor(() => {
      expect(dialogMocks.creates).toHaveLength(1);
    });
    expect(authnCalls).toEqual([
      { kind: "list", bearer: "token-a" },
      {
        kind: "attach",
        bearer: "token-a",
        request: {
          taskId: "epic-test",
          environmentId: TEAM_ENVIRONMENT_ID,
        },
      },
    ]);
    expect(dialogMocks.creates[0]?.client).toBe(TEAM_HOST_CLIENT);
    expect(dialogMocks.creates[0]?.input).toMatchObject({
      epicId: "epic-test",
      hostId: TEAM_HOST_ID,
    });
    expect(dialogMocks.events).toEqual([
      `attach-sent@${TAB_HOST_ID}`,
      "attach-settled",
      "create",
    ]);
    expect(dialogMocks.toastError).not.toHaveBeenCalled();
  });

  it("keeps the attachment on the sign-in that pressed Fork if another account signs in while host preparation is open", async () => {
    await startFork();
    const auth = requireAuthService();
    const runnerHost = requireAuthRunnerHost();

    await auth.signOut();
    await signInAs(auth, runnerHost, "token-b");
    attachCalls[0]?.settle("resolve");

    await waitFor(() => expect(forkButton().disabled).toBe(false));
    expect(authnCalls).toEqual([]);
    expect(dialogMocks.creates).toHaveLength(0);
    expect(dialogMocks.toastError).not.toHaveBeenCalled();
  });

  it("keeps the attachment on the sign-in that pressed Fork if the same account signs in again during preparation", async () => {
    await startFork();
    const auth = requireAuthService();
    const runnerHost = requireAuthRunnerHost();

    await auth.signOut();
    await signInAs(auth, runnerHost, "token-a-again");
    attachCalls[0]?.settle("resolve");

    await waitFor(() => expect(forkButton().disabled).toBe(false));
    expect(authnCalls).toEqual([]);
    expect(dialogMocks.creates).toHaveLength(0);
    expect(dialogMocks.toastError).not.toHaveBeenCalled();
  });

  it("keeps a bearer rotation on the same sign-in and attaches with the rotated bearer", async () => {
    await startFork();
    const auth = requireAuthService();
    const identityGeneration = auth.getIdentityGeneration();
    const session = auth.getCurrentSessionSnapshot();

    await auth.ingestProjectedSessionSnapshot({
      ...session,
      token: "token-a-rotated",
    });
    expect(auth.getIdentityGeneration()).toBe(identityGeneration);
    expect(auth.getCurrentSessionSnapshot().token).toBe("token-a-rotated");

    attachCalls[0]?.settle("resolve");
    await waitFor(() => expect(dialogMocks.creates).toHaveLength(1));
    expect(authnCalls).toEqual([
      { kind: "list", bearer: "token-a-rotated" },
      {
        kind: "attach",
        bearer: "token-a-rotated",
        request: {
          taskId: "epic-test",
          environmentId: TEAM_ENVIRONMENT_ID,
        },
      },
    ]);
    expect(dialogMocks.toastError).not.toHaveBeenCalled();
  });

  it("does not create the fork or show a toast when the sign-in changes while the attachment POST is out", async () => {
    const post = deferred<TaskEnvironmentAttachmentResult>();
    heldAttachmentPost = post;
    await startFork();
    attachCalls[0]?.settle("resolve");
    await waitFor(() => {
      expect(authnCalls).toContainEqual({
        kind: "attach",
        bearer: "token-a",
        request: {
          taskId: "epic-test",
          environmentId: TEAM_ENVIRONMENT_ID,
        },
      });
    });

    const auth = requireAuthService();
    const runnerHost = requireAuthRunnerHost();
    await auth.signOut();
    await signInAs(auth, runnerHost, "token-b");
    await act(async () => {
      post.resolve({ kind: "ok" });
      await post.promise;
    });

    await waitFor(() => expect(forkButton().disabled).toBe(false));
    expect(dialogMocks.creates).toHaveLength(0);
    expect(dialogMocks.toastError).not.toHaveBeenCalled();
  });

  it("does not create the fork or show a toast when the same account signs in again while the attachment POST is out", async () => {
    const post = deferred<TaskEnvironmentAttachmentResult>();
    heldAttachmentPost = post;
    await startFork();
    attachCalls[0]?.settle("resolve");
    await waitFor(() => {
      expect(authnCalls).toContainEqual({
        kind: "attach",
        bearer: "token-a",
        request: {
          taskId: "epic-test",
          environmentId: TEAM_ENVIRONMENT_ID,
        },
      });
    });

    const auth = requireAuthService();
    const runnerHost = requireAuthRunnerHost();
    await auth.signOut();
    await signInAs(auth, runnerHost, "token-a-again");
    await act(async () => {
      post.resolve({ kind: "ok" });
      await post.promise;
    });

    await waitFor(() => expect(forkButton().disabled).toBe(false));
    expect(dialogMocks.creates).toHaveLength(0);
    expect(dialogMocks.toastError).not.toHaveBeenCalled();
  });

  it("continues the fork when the bearer rotates on the same sign-in while the attachment POST is out", async () => {
    const post = deferred<TaskEnvironmentAttachmentResult>();
    heldAttachmentPost = post;
    await startFork();
    attachCalls[0]?.settle("resolve");
    await waitFor(() => {
      expect(authnCalls).toContainEqual({
        kind: "attach",
        bearer: "token-a",
        request: {
          taskId: "epic-test",
          environmentId: TEAM_ENVIRONMENT_ID,
        },
      });
    });

    const auth = requireAuthService();
    const identityGeneration = auth.getIdentityGeneration();
    const session = auth.getCurrentSessionSnapshot();
    await auth.ingestProjectedSessionSnapshot({
      ...session,
      token: "token-a-rotated",
    });
    expect(auth.getIdentityGeneration()).toBe(identityGeneration);

    await act(async () => {
      post.resolve({ kind: "ok" });
      await post.promise;
    });
    await waitFor(() => expect(dialogMocks.creates).toHaveLength(1));
    expect(dialogMocks.toastError).not.toHaveBeenCalled();
  });

  it("sends no create when the attachment fails for any other reason", async () => {
    await startFork();

    attachCalls[0]?.settle(rpcError("RPC_ERROR"));
    await waitFor(() => {
      expect(dialogMocks.toastError).toHaveBeenCalledTimes(1);
    });

    expect(dialogMocks.creates).toHaveLength(0);
    expect(dialogMocks.events).toEqual([
      `attach-sent@${TAB_HOST_ID}`,
      "attach-settled",
    ]);
  });

  it("stops on a refusal with the one line a person can act on, creates nothing and stays open", async () => {
    await startFork();

    attachCalls[0]?.settle(rpcError("FORBIDDEN"));
    await waitFor(() => {
      expect(dialogMocks.toastError).toHaveBeenCalledTimes(1);
    });

    expect(dialogMocks.toastError).toHaveBeenCalledWith(FORBIDDEN_COPY);
    expect(FORBIDDEN_COPY).not.toMatch(
      /epic\.|attach|route|\/api|\brow\b|record|permission|[a-z]+_[a-z]+|\bid\b/i,
    );
    expect(dialogMocks.creates).toHaveLength(0);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(
      screen.getByRole("textbox", { name: "Fork agent title" }),
    ).toBeTruthy();
  });

  it("shows the existing plan message when the team cannot share tasks", async () => {
    await startFork();

    attachCalls[0]?.settle(teamPlanRequiredError());
    await waitFor(() => {
      expect(dialogMocks.toastError).toHaveBeenCalledTimes(1);
    });

    expect(dialogMocks.toastError).toHaveBeenCalledWith(
      "This team needs the Sync plan before it can share tasks.",
    );
    expect(dialogMocks.creates).toHaveLength(0);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("says the task is still being set up, in Fork's words, creates nothing and stays open when the share is busy", async () => {
    await startFork();

    attachCalls[0]?.settle(rpcError("E_SHARE_PENDING_BUSY"));
    await waitFor(() => {
      expect(dialogMocks.toastError).toHaveBeenCalledTimes(1);
    });

    expect(dialogMocks.toastError.mock.calls[0]?.[0]).toBe(
      "This task is still being set up. Fork again in a moment.",
    );
    expect(dialogMocks.creates).toHaveLength(0);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("keeps the fallback line, creates nothing and stays open when the share is refused for another reason", async () => {
    await startFork();

    attachCalls[0]?.settle(rpcError("E_SHARE_NOT_OWNED"));
    await waitFor(() => {
      expect(dialogMocks.toastError).toHaveBeenCalledTimes(1);
    });

    expect(dialogMocks.toastError.mock.calls[0]?.[0]).toBe(
      "Couldn't continue on the team host.",
    );
    expect(dialogMocks.creates).toHaveLength(0);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("goes on to create on the team host, with no toast, when the host predates the attachment", async () => {
    await startFork();

    attachCalls[0]?.settle(rpcError("E_HOST_UNSUPPORTED"));
    await waitFor(() => {
      expect(dialogMocks.creates).toHaveLength(1);
    });

    expect(dialogMocks.creates[0]?.client).toBe(TEAM_HOST_CLIENT);
    expect(dialogMocks.toastError).not.toHaveBeenCalled();
  });
  it("sends the attachment through the tab's own host when the app-wide host is a team host", async () => {
    // The person activated team host A; the source tab stays on their own
    // host. The attachment is theirs to send, never through A.
    dialogMocks.appWideHostId = TEAM_HOST_ID;
    await startFork();

    expect(dialogMocks.events).toEqual([`attach-sent@${TAB_HOST_ID}`]);
    expect(attachCalls[0]?.params).toEqual({
      epicId: "epic-test",
    });
    attachCalls[0]?.settle("resolve");
    await waitFor(() => {
      expect(dialogMocks.creates).toHaveLength(1);
    });
    expect(dialogMocks.creates[0]?.client).toBe(TEAM_HOST_CLIENT);
    expect(dialogMocks.toastError).not.toHaveBeenCalled();
  });

  it("reopens the team environment's chat arm the pool ended before the attachment", async () => {
    const pool = new PoolArmClient();
    publishEnvironmentArmScope(
      {
        poolHostId: "pool-host-id",
        client: pool,
        viewerId: "viewer-1",
        environmentIds: [TEAM_ENVIRONMENT_ID],
        environmentIdByTeamId: new Map([[TEAM_ID, TEAM_ENVIRONMENT_ID]]),
        supported: new Set(["environment.chats.subscribe"]),
      },
      "ready",
      false,
      false,
    );
    const arm = renderHook(() => useEnvironmentArmChats("epic-test"));
    expect(pool.armSessions).toHaveLength(1);
    // The task is not attached to the team yet: the pool ends its arm.
    act(() => {
      pool.armSessions[0]?.forbid();
    });

    await startFork();
    attachCalls[0]?.settle("resolve");
    await waitFor(() => {
      expect(dialogMocks.creates).toHaveLength(1);
    });

    expect(pool.armSessions).toHaveLength(2);
    expect(pool.subscribes[1]).toEqual({
      method: "environment.chats.subscribe",
      params: { environmentId: TEAM_ENVIRONMENT_ID, taskId: "epic-test" },
    });
    act(() => {
      pool.armSessions[1]?.emit(
        {
          kind: "snapshot",
          hasBinaryPayload: false,
          generation: 0,
          chats: [teamChat("team-fork")],
        },
        null,
      );
    });
    expect(arm.result.current.map((chat) => chat.identity.chatId)).toEqual([
      "team-fork",
    ]);
  });

  it("reopens the team environment's chat arm when the pool's refusal arrives after the attachment answered", async () => {
    const pool = new PoolArmClient();
    publishEnvironmentArmScope(
      {
        poolHostId: "pool-host-id",
        client: pool,
        viewerId: "viewer-1",
        environmentIds: [TEAM_ENVIRONMENT_ID],
        environmentIdByTeamId: new Map([[TEAM_ID, TEAM_ENVIRONMENT_ID]]),
        supported: new Set(["environment.chats.subscribe"]),
      },
      "ready",
      false,
      false,
    );
    const arm = renderHook(() => useEnvironmentArmChats("epic-test"));
    expect(pool.armSessions).toHaveLength(1);

    await startFork();
    attachCalls[0]?.settle("resolve");
    await waitFor(() => {
      expect(dialogMocks.creates).toHaveLength(1);
    });
    // The refusal the pool decided before the attachment lands only now.
    act(() => {
      pool.armSessions[0]?.forbid();
    });

    expect(pool.armSessions).toHaveLength(2);
    act(() => {
      pool.armSessions[1]?.emit(
        {
          kind: "snapshot",
          hasBinaryPayload: false,
          generation: 0,
          chats: [teamChat("team-fork")],
        },
        null,
      );
    });
    expect(arm.result.current.map((chat) => chat.identity.chatId)).toEqual([
      "team-fork",
    ]);
  });

  it("keeps a task pin changed while waiting for the team attachment after the fork is created", async () => {
    dialogMocks.completeCreates = true;
    const pinKey = newBotSurfaceKey("epic-test");
    useSurfaceHostSelectionStore.getState().setSelection(pinKey, TAB_HOST_ID);
    await startFork();

    act(() => {
      useSurfaceHostSelectionStore.getState().setSelection(pinKey, "host-b");
    });

    attachCalls[0]?.settle("resolve");
    await waitFor(() => {
      expect(dialogMocks.creates).toHaveLength(1);
    });

    expect(useSurfaceHostSelectionStore.getState().selections[pinKey]).toBe(
      "host-b",
    );
  });
});
