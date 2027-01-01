import { writeTransferDraft } from "@/lib/drafts/__tests__/chat-transfer-draft.fixture";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { QueryObserver, type QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostBindingAuthorityRegistry } from "@traycer-clients/shared/host-client/host-binding-authority-registry";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { agentGuiListHarnessesV91 } from "@traycer/protocol/host/agent/gui/contracts";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  AUTHENTICATED_USER_FIXTURE_ID,
  createAuthenticatedUserFixture,
} from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { IHostDirectoryService } from "@traycer-clients/shared/host-client/host-runtime";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import {
  hostRpcRegistry,
  type GuiHarnessOption,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import {
  guiHarnessOptionSchema,
  listGuiAgentModelsResponseSchema,
  type ListGuiAgentModelsResponse,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import type { CreateChatMutationInput } from "@/hooks/epic/use-epic-chat-mutations";
import type { CreateChatCommand } from "@/lib/commands/actions/new-chat";
import {
  cloneChatOnHostSwitch,
  cloneChatTitle,
  type CloneChatOnHostSwitchArgs,
} from "@/lib/commands/actions/clone-chat-on-host-switch";
import {
  CLONE_SETTINGS_READ_BUDGET_MS,
  createCloneSettingsReader,
} from "@/lib/commands/actions/clone-settings-read";
import { createAppQueryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys";
import { hostQueryOptions } from "@/hooks/host/use-host-queries";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { readVerifiedModelCatalog } from "@/lib/query/model-catalog-evidence";
import { modelCatalogGeneration } from "@/lib/query/model-catalog-invalidation";
import {
  bindAccountPreferences,
  boundAccountPreferences,
} from "@/lib/persist/preference-storage";
import { useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import type { CloneRetryTuple } from "@/lib/commands/actions/resolve-cloned-chat-settings";
import { resolveCloneSourceOwnerUserId } from "@/hooks/chats/use-clone-source-owner";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";

/**
 * `cloneChatOnHostSwitch` end to end against the real settings resolution and
 * the real create-request builder: what the fork attempt names, what the
 * settings-only retry carries, and the one way the retry stops the clone (a
 * permission mode the target cannot run). The account never does.
 */

const BASE_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet-4.5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: "source-work-uuid",
};

function profile(
  profileId: string,
  kind: "ambient" | "managed",
  label: string,
  accountUuid: string | null,
): ProviderProfile {
  return {
    profileId,
    enabled: true,
    kind,
    authType: "oauth",
    label,
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity:
      accountUuid === null ? null : { email: null, tier: null, accountUuid },
    ...(accountUuid === null
      ? {}
      : {
          credentialIdentity: {
            kind: "spend-scoped" as const,
            spendScopeKey: {
              providerId: "claude-code",
              accountId: accountUuid,
              organizationId: null,
            },
            provenance: "synthetic-test",
          },
        }),
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    accentColor: null,
    ambientDriftNotice: null,
  };
}

function claudeState(profiles: ProviderProfile[]): ProviderCliState {
  return {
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
    profiles,
  };
}

function harnessOption(overrides: Partial<GuiHarnessOption>): GuiHarnessOption {
  return guiHarnessOptionSchema.parse({
    id: "claude",
    label: "Claude Code",
    available: true,
    error: null,
    modes: ["gui"],
    requiresApiKey: false,
    ...overrides,
  });
}

/** What the clone's throwaway clients read: `null` is an absent handler, so
 *  the request rejects. */
function buildClient(
  hostId: string,
  answers: {
    readonly profiles: ReadonlyArray<ProviderProfile> | null;
    readonly harnesses: ReadonlyArray<GuiHarnessOption> | null;
    readonly readProfiles?: () => Promise<ProviderProfile[]>;
    readonly readModels?: () =>
      | ListGuiAgentModelsResponse
      | Promise<ListGuiAgentModelsResponse>;
    readonly viewerUserId?: string;
    readonly targetEntry?: () => HostDirectoryEntry;
    readonly authorityRegistry?: HostBindingAuthorityRegistry;
  },
): HostClient<HostRpcRegistry> {
  const entry = {
    hostId,
    label: hostId,
    kind: "local" as const,
    websocketUrl: `ws://127.0.0.1:0/${hostId}`,
    version: MINIMUM_HOST_VERSION,
    transportDialability: "dialable" as const,
  };
  const { profiles, harnesses } = answers;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    authorityRegistry: answers.authorityRegistry,
    invalidator: { invalidateHostScope: () => {} },
    // The clone's throwaway clients are pinned requesters of this one, and a
    // request on one is refused unless the directory still lists its host.
    findHostById: (id) => {
      if (id === TARGET_ENTRY.hostId)
        return answers.targetEntry?.() ?? TARGET_ENTRY;
      return (
        [entry, SOURCE_ENTRY, TARGET_ENTRY].find(
          (known) => known.hostId === id,
        ) ?? null
      );
    },
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-${hostId}`,
      handlers: {
        ...(profiles === null && answers.readProfiles === undefined
          ? {}
          : {
              "providers.list": async () => ({
                providers: [
                  claudeState(
                    await (answers.readProfiles?.() ?? [...(profiles ?? [])]),
                  ),
                ],
                native: null,
              }),
            }),
        "agent.gui.listModels": answers.readModels,
        ...(harnesses === null
          ? {}
          : {
              "agent.gui.listHarnesses": () => ({ harnesses: [...harnesses] }),
            }),
      },
    }),
  });
  const user = createAuthenticatedUserFixture(undefined);
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-1",
      user: {
        ...user,
        user: { ...user.user, id: answers.viewerUserId ?? user.user.id },
      },
    }),
  );
  return spine.createRequester(entry);
}

function fakeDirectory(
  entries: readonly HostDirectoryEntry[],
): IHostDirectoryService {
  const byId = new Map(entries.map((entry) => [entry.hostId, entry]));
  return {
    list: () => Promise.resolve(entries),
    findById: (hostId) => byId.get(hostId) ?? null,
    refresh: () => Promise.resolve(entries),
    refreshForEra: () => Promise.resolve(entries),
    invalidateInFlightRefresh: () => undefined,
  };
}

const SOURCE_ENTRY: HostDirectoryEntry = {
  hostId: "source-host",
  label: "Source",
  kind: "local",
  websocketUrl: "ws://127.0.0.1:0/source",
  version: MINIMUM_HOST_VERSION,
  transportDialability: "dialable",
};

const TARGET_ENTRY: HostDirectoryEntry = {
  hostId: "target-host",
  label: "Target",
  kind: "local",
  websocketUrl: "ws://127.0.0.1:0/target",
  version: MINIMUM_HOST_VERSION,
  transportDialability: "dialable",
};

const BOTH_HOSTS = fakeDirectory([SOURCE_ENTRY, TARGET_ENTRY]);

/** A target that lists one account and runs every mode on `claude`. */
const TARGET_ANSWERS = {
  profiles: [profile("target-other", "managed", "Other", "acct-2")],
  harnesses: [harnessOption({ id: "claude", supportedPermissionModes: [] })],
};

/** A source chat on a named account the target does not hold. */
const NAMED_ACCOUNT_SETTINGS: ChatRunSettings = {
  ...BASE_SETTINGS,
  profileBinding: {
    kind: "key",
    key: {
      providerId: "claude-code",
      accountId: "acct-1",
      organizationId: null,
    },
  },
};

const TERMINAL_SETTINGS: ChatRunSettings = {
  ...BASE_SETTINGS,
  profileId: null,
  profileBinding: undefined,
};

/** A tuple the source computer answered during the clone. */
function liveTuple(settings: ChatRunSettings): () => Promise<CloneRetryTuple> {
  return () => Promise.resolve({ settings, live: true });
}

/** A tuple from a retained session, a cached answer or a frozen document. */
function staleTuple(settings: ChatRunSettings): () => Promise<CloneRetryTuple> {
  return () => Promise.resolve({ settings, live: false });
}

/** The clone's one source deadline, which these cases never reach. */
const NEVER_ENDS = new AbortController().signal;

function baseCloneArgs(
  overrides: Partial<CloneChatOnHostSwitchArgs>,
): CloneChatOnHostSwitchArgs {
  return {
    epicId: "epic-1",
    tabId: "tab-1",
    sourceChatId: "source-chat-1",
    // These edge cases are about orchestration, not the owner hint,
    // so they answer it the way a surface that does not know does.
    sourceOwnerUserId: null,
    sourceHostId: "source-host",
    sourceTitle: "",
    targetHostId: "target-host",
    directory: BOTH_HOSTS,
    createChat: vi.fn<CreateChatCommand>(),
    readRetryTuple: () => Promise.resolve(null),
    sourceReadDeadline: { signal: NEVER_ENDS, expiresAt: Infinity },
    readCloneHostSettings: createCloneSettingsReader(
      createAppQueryClient(),
      AUTHENTICATED_USER_FIXTURE_ID,
      NEVER_ENDS,
    ),
    signInUnchanged: () => true,
    globalClient: buildClient("global", TARGET_ANSWERS),
    onProfileFallbackToAmbient: vi.fn(),
    onCloneCreated: vi.fn(),
    onPermissionModeUnsupported: vi.fn(),
    onHistoryUnavailable: vi.fn(),
    onCloneFailed: vi.fn(),
    navigateNestedFocus: null,
    ...overrides,
  };
}

interface SentRequest {
  readonly forkSource: CreateChatMutationInput["forkSource"] | null;
  readonly settings: ChatRunSettings | null;
  readonly title: string;
}

function checkpointUnavailableError(): HostRpcError {
  return new HostRpcError({
    code: "E_FORK_CHECKPOINT_UNAVAILABLE",
    message:
      "Cannot fork chat 'source-chat-1' because it has no assistant checkpoint yet.",
    requestId: "req-fork-1",
    method: "epic.createChat",
    fatalDetails: null,
  });
}

/**
 * The failure mode every released host produces for `boundary: "latest"`
 * today: the transport's same-major minor-downgrade cannot represent the
 * request against `epic.createChat@1.0` (no `assistantMessageId` to put in
 * the older schema's required field) and refuses BEFORE a frame is sent -
 * see `classifyHostRequestFailure`.
 */
function downgradeUnsupportedError(): HostRpcError {
  return new HostRpcError({
    code: "DOWNGRADE_UNSUPPORTED",
    message: "epic.createChat request does not fit host version 1.0",
    requestId: "req-fork-downgrade",
    method: "epic.createChat",
    fatalDetails: null,
  });
}

function unrelatedError(requestId: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "host unreachable",
    requestId,
    method: "epic.createChat",
    fatalDetails: null,
  });
}

/**
 * A `createChat` that answers the fork attempt with `forkOutcome` and the
 * settings-only retry with `retryOutcome` (`null` is success), and records
 * every request. `settled` resolves once the flow has nothing left to send:
 * the fork answered with a success or an unrecoverable error, or the retry
 * answered. By then every callback the answer triggers has already run.
 */
function scriptedCreateChat(
  forkOutcome: HostRpcError | null,
  retryOutcome: HostRpcError | null,
): {
  readonly createChat: CreateChatCommand;
  readonly requests: SentRequest[];
  readonly settled: Promise<void>;
} {
  const requests: SentRequest[] = [];
  let finish: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const createChat: CreateChatCommand = (request, callbacks) => {
    const forkSource = request.forkSource ?? null;
    requests.push({
      forkSource,
      settings: request.settings ?? null,
      title: request.title,
    });
    const outcome = forkSource === null ? retryOutcome : forkOutcome;
    if (outcome === null) callbacks.onSuccess({ chatId: "cloned-chat" });
    else callbacks.onError(outcome);
    const retryFollows =
      forkSource !== null &&
      outcome !== null &&
      (outcome.code === "E_FORK_CHECKPOINT_UNAVAILABLE" ||
        outcome.code === "DOWNGRADE_UNSUPPORTED");
    if (!retryFollows) finish();
  };
  return { createChat, requests, settled };
}

afterEach(() => {
  vi.useRealTimers();
  resetNegotiatedManifests();
  useComposerHarnessMemoryStore.getState().resetForTests();
});

describe("cloneChatOnHostSwitch: listed harness fallback", () => {
  const viewerUserId = AUTHENTICATED_USER_FIXTURE_ID;
  const authBefore = useAuthStore.getState();
  const preferencesBefore = boundAccountPreferences();
  const targetHostId = TARGET_ENTRY.hostId;
  let authorityRegistry: HostBindingAuthorityRegistry;
  const terminal = profile("ambient", "ambient", "Terminal", "acct-9");
  const managed = profile("target-other", "managed", "Other", "acct-2");
  const rememberedManaged = {
    ...BASE_SETTINGS,
    model: "remembered-model",
    profileId: "target-other",
    profileBinding: {
      kind: "key" as const,
      key: {
        providerId: "claude-code" as const,
        accountId: "acct-2",
        organizationId: null,
      },
    },
  };

  function showViewer(userId: string): void {
    useAuthStore.setState({ contextMetadata: { userId, username: userId } });
    bindAccountPreferences({ accountId: userId, legacyEmail: null });
  }

  beforeEach(() => {
    authorityRegistry = new HostBindingAuthorityRegistry();
    showViewer(viewerUserId);
  });

  afterEach(() => {
    authorityRegistry.dispose();
    useComposerRunSettingsStore.getState().resetForTests();
    bindAccountPreferences(preferencesBefore);
    useAuthStore.setState(authBefore);
  });

  function modelAnswer(models: readonly string[]): ListGuiAgentModelsResponse {
    return listGuiAgentModelsResponseSchema.parse({
      harnessId: "claude",
      models: models.map((slug) => ({
        harnessId: "claude",
        slug,
        label: slug,
        description: null,
        contextWindow: null,
        maxOutputTokens: null,
        defaultReasoningEffort: null,
        supportedReasoningEfforts: [],
        defaultServiceTier: null,
        supportedServiceTiers: [],
        deprecationNotice: null,
        metadata: {},
      })),
    });
  }

  const targetModelParams = {
    harnessId: "claude" as const,
    workingDirectory: null,
    profileId: "target-other",
  };

  function catalogQuery(input: {
    readonly queryClient: QueryClient;
    readonly client: HostClient<HostRpcRegistry>;
    readonly profileId: string | null;
    readonly workingDirectory: string | null;
  }) {
    const { queryClient, client, profileId, workingDirectory } = input;
    const request = {
      method: "agent.gui.listModels" as const,
      params: {
        harnessId: "claude" as const,
        workingDirectory,
        ...(profileId === null ? {} : { profileId }),
      },
    };
    return hostQueryOptions(
      {
        client,
        requests: [request],
        cacheKeyIdentity: undefined,
        options: { networkMode: "always", retry: false, staleTime: 0 },
        mapResponse: ({ response }) => response,
      },
      request,
      { readiness: readHostReadiness(client), servedByCloud: false },
      queryClient,
    );
  }

  function fetchTargetModels(
    queryClient: QueryClient,
    models: readonly string[],
    profileId: string | null,
  ) {
    const client = buildClient(targetHostId, {
      ...TARGET_ANSWERS,
      authorityRegistry,
      readModels: () => modelAnswer(models),
    });
    return queryClient.fetchQuery(
      catalogQuery({ queryClient, client, workingDirectory: null, profileId }),
    );
  }

  function rememberRun(settings: ChatRunSettings): void {
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(targetHostId, settings, 1);
  }

  function startListedClone(input: {
    readonly queryClient: QueryClient;
    readonly globalClient?: HostClient<HostRpcRegistry>;
    readonly retryError?: HostRpcError;
  }) {
    const scripted = scriptedCreateChat(
      checkpointUnavailableError(),
      input.retryError ?? null,
    );
    const onDefaults = vi.fn();
    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat: scripted.createChat,
        globalClient:
          input.globalClient ??
          buildClient("global", { ...TARGET_ANSWERS, authorityRegistry }),
        listedFallback: {
          harnessSummary: "claude",
          queryClient: input.queryClient,
          viewer: {
            userId: viewerUserId,
            generation: currentViewerGeneration(),
          },
          onDefaults,
        },
      }),
    );
    return { ...scripted, onDefaults };
  }

  it("uses an account-qualified last-run model without a model list", async () => {
    const settings = {
      ...rememberedManaged,
      reasoningEffort: "high",
      serviceTier: "fast",
    };
    rememberRun(settings);
    const { requests, settled, onDefaults } = startListedClone({
      queryClient: createAppQueryClient(),
    });
    await settled;
    expect(requests.map((request) => request.settings)).toEqual([
      null,
      {
        ...settings,
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
      },
    ]);
    expect(onDefaults).not.toHaveBeenCalled();
  });

  it("uses the first verified model for the selected account and the modern permission floor", async () => {
    const queryClient = createAppQueryClient();
    await fetchTargetModels(
      queryClient,
      ["cached-first", "cached-second"],
      "target-other",
    );
    recordNegotiatedHostManifest(targetHostId, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    const { requests, settled, onDefaults } = startListedClone({ queryClient });
    await settled;
    expect(requests.map((request) => request.settings)).toEqual([
      null,
      { ...rememberedManaged, model: "cached-first", permissionMode: "auto" },
    ]);
    expect(onDefaults).not.toHaveBeenCalled();
  });

  it("ignores verified catalogs from another host, account, or directory", async () => {
    const queryClient = createAppQueryClient();
    const answers = {
      ...TARGET_ANSWERS,
      authorityRegistry,
      readModels: () => modelAnswer(["foreign-model"]),
    };
    const target = buildClient(targetHostId, answers);
    const source = buildClient(SOURCE_ENTRY.hostId, answers);
    await queryClient.fetchQuery(
      catalogQuery({ queryClient, client: source, ...targetModelParams }),
    );
    await queryClient.fetchQuery(
      catalogQuery({
        queryClient,
        client: target,
        ...targetModelParams,
        profileId: "another-account",
      }),
    );
    await queryClient.fetchQuery(
      catalogQuery({
        queryClient,
        client: target,
        ...targetModelParams,
        workingDirectory: "/another",
      }),
    );
    const { requests, settled, onDefaults } = startListedClone({ queryClient });
    await settled;
    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(onDefaults).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "another managed account",
      [profile("new-account", "managed", "New", "acct-new")],
    ],
    ["Terminal", [terminal, managed]],
  ])(
    "does not send a remembered model from the previous account on %s",
    async (_reason, profiles) => {
      rememberRun(rememberedManaged);
      useComposerHarnessMemoryStore
        .getState()
        .recordModelSelection(targetHostId, rememberedManaged);
      const { requests, settled, onDefaults } = startListedClone({
        queryClient: createAppQueryClient(),
        globalClient: buildClient("global", { ...TARGET_ANSWERS, profiles }),
      });
      await settled;
      expect(requests.map((request) => request.settings)).toEqual([null, null]);
      expect(onDefaults).toHaveBeenCalledTimes(1);
    },
  );

  it("uses defaults when a warm Terminal catalog belongs to a prior login", async () => {
    const queryClient = createAppQueryClient();
    const models = modelAnswer(["terminal-a-model"]);
    const readModels = vi.fn(() => models);
    let activeTerminal = profile("ambient", "ambient", "Terminal", "login-a");
    const client = buildClient(targetHostId, {
      ...TARGET_ANSWERS,
      readProfiles: () => Promise.resolve([activeTerminal, managed]),
      readModels,
    });
    const catalog = catalogQuery({
      queryClient,
      client,
      workingDirectory: null,
      profileId: null,
    });
    await queryClient.fetchQuery(catalog);
    activeTerminal = profile("ambient", "ambient", "Terminal", "login-b");
    expect(queryClient.getQueryState(catalog.queryKey)).toMatchObject({
      data: models,
      isInvalidated: false,
    });

    const clone = startListedClone({ queryClient, globalClient: client });
    await clone.settled;

    expect(clone.requests.map((request) => request.settings)).toEqual([
      null,
      null,
    ]);
    expect(clone.onDefaults).toHaveBeenCalledTimes(1);
    expect(readModels).toHaveBeenCalledTimes(1);
  });

  it("does not try a remembered account after the destination account read times out", async () => {
    vi.useFakeTimers();
    rememberRun(rememberedManaged);
    useComposerHarnessMemoryStore
      .getState()
      .record(targetHostId, rememberedManaged);
    const asked = Promise.withResolvers<void>();
    const held = Promise.withResolvers<ProviderProfile[]>();
    const { requests, settled, onDefaults } = startListedClone({
      queryClient: createAppQueryClient(),
      globalClient: buildClient("global", {
        ...TARGET_ANSWERS,
        readProfiles: () => {
          asked.resolve();
          return held.promise;
        },
      }),
    });
    await asked.promise;
    await vi.advanceTimersByTimeAsync(CLONE_SETTINGS_READ_BUDGET_MS - 1);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await settled;
    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(onDefaults).toHaveBeenCalledTimes(1);
    held.resolve([]);
  });

  it("uses defaults when no listed destination account is eligible", async () => {
    rememberRun(TERMINAL_SETTINGS);
    const { requests, settled, onDefaults } = startListedClone({
      queryClient: createAppQueryClient(),
      globalClient: buildClient("global", {
        ...TARGET_ANSWERS,
        profiles: [
          { ...terminal, enabled: false },
          { ...managed, enabled: false },
        ],
      }),
    });
    await settled;
    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(onDefaults).toHaveBeenCalledTimes(1);
  });

  it("uses defaults when an otherwise usable harness offers only Full access", async () => {
    rememberRun(rememberedManaged);
    const { requests, settled, onDefaults } = startListedClone({
      queryClient: createAppQueryClient(),
      globalClient: buildClient("global", {
        ...TARGET_ANSWERS,
        harnesses: [
          harnessOption({ supportedPermissionModes: ["full_access"] }),
        ],
      }),
    });
    await settled;
    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(onDefaults).toHaveBeenCalledTimes(1);
  });

  it.each(["unproven", "invalidated", "previous viewer generation"])(
    "ignores an exact %s model cache entry",
    async (kind) => {
      const queryClient = createAppQueryClient();
      const key = hostQueryKeys.method<HostRpcRegistry, "agent.gui.listModels">(
        targetHostId,
        "agent.gui.listModels",
        targetModelParams,
      );
      if (kind === "unproven") {
        queryClient.setQueryData(key, modelAnswer(["unproven"]));
      } else {
        await fetchTargetModels(queryClient, ["held"], "target-other");
        if (kind === "invalidated") {
          await queryClient.invalidateQueries({
            queryKey: key,
            exact: true,
            refetchType: "none",
          });
        } else {
          showViewer("different-viewer");
          showViewer(viewerUserId);
        }
      }
      expect(queryClient.getQueryData(key)).toBeDefined();
      const { requests, settled, onDefaults } = startListedClone({
        queryClient,
      });
      await settled;
      expect(requests.map((request) => request.settings)).toEqual([null, null]);
      expect(onDefaults).toHaveBeenCalledTimes(1);
    },
  );

  it("does not relabel old in-flight or equal model data for a new viewer", async () => {
    const queryClient = createAppQueryClient();
    const held = Promise.withResolvers<ListGuiAgentModelsResponse>();
    const asked = Promise.withResolvers<void>();
    const sameModels = modelAnswer(["same-model"]);
    const oldClient = buildClient(targetHostId, {
      ...TARGET_ANSWERS,
      readModels: () => {
        asked.resolve();
        return held.promise;
      },
    });
    const old = catalogQuery({
      queryClient,
      client: oldClient,
      ...targetModelParams,
    });
    const pending = queryClient.fetchQuery(old);
    await asked.promise;
    const newUserId = "different-viewer";
    showViewer(newUserId);
    const viewer = { userId: newUserId, generation: currentViewerGeneration() };
    held.resolve(sameModels);
    await pending;
    const oldData = queryClient.getQueryData(old.queryKey);
    const readEvidence = (client: HostClient<HostRpcRegistry>) =>
      readVerifiedModelCatalog({
        queryClient,
        queryKey: old.queryKey,
        hostId: targetHostId,
        client,
        viewer,
      });
    expect(oldData).toEqual(sameModels);
    expect(readEvidence(oldClient)).toBeUndefined();

    const newClient = buildClient(targetHostId, {
      ...TARGET_ANSWERS,
      readModels: () => sameModels,
      viewerUserId: newUserId,
    });
    await queryClient.fetchQuery(
      catalogQuery({ queryClient, client: newClient, ...targetModelParams }),
    );
    expect(readEvidence(newClient)).toEqual(sameModels);
    expect(readEvidence(newClient)).not.toBe(oldData);
  });

  it("does not report defaults when the retry fails", async () => {
    const { requests, settled, onDefaults } = startListedClone({
      queryClient: createAppQueryClient(),
      retryError: unrelatedError("retry-failed"),
    });
    await settled;
    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(onDefaults).not.toHaveBeenCalled();
  });

  it.each(["cold", "invalidated"])(
    "uses defaults after a Terminal login changes with a %s model catalog",
    async (catalogState) => {
      const queryClient = createAppQueryClient();
      rememberRun({ ...TERMINAL_SETTINGS, model: "previous-terminal-model" });
      if (catalogState === "invalidated") {
        await fetchTargetModels(queryClient, ["previous-terminal-model"], null);
        await queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(
            targetHostId,
            "agent.gui.listModels",
          ),
        });
      }
      const { requests, settled, onDefaults } = startListedClone({
        queryClient,
        globalClient: buildClient("global", {
          ...TARGET_ANSWERS,
          profiles: [terminal],
          authorityRegistry,
        }),
      });
      await settled;
      expect(requests.map((request) => request.settings)).toEqual([null, null]);
      expect(onDefaults).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects a model catalog after the destination peer rotates under the same host id", async () => {
    const queryClient = createAppQueryClient();
    let entry = TARGET_ENTRY;
    const client = buildClient(targetHostId, {
      ...TARGET_ANSWERS,
      targetEntry: () => entry,
      readModels: () => modelAnswer(["old-peer-model"]),
    });
    const catalog = catalogQuery({ queryClient, client, ...targetModelParams });
    await queryClient.fetchQuery(catalog);
    entry = { ...entry, websocketUrl: "ws://127.0.0.1:0/replacement" };
    expect(queryClient.getQueryData(catalog.queryKey)).toBeDefined();
    const { requests, settled, onDefaults } = startListedClone({
      queryClient,
      globalClient: client,
    });
    await settled;
    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(onDefaults).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["X25519", { publicKey: staticKeyHex("replacement-static-key") }],
    ["post-quantum", { pqPublicKey: pqKeyWire("replacement-pq-key") }],
  ] as const)(
    "rejects warm and late catalogs when only the %s key rotates",
    async (_key, replacement) => {
      const queryClient = createAppQueryClient();
      const requested = Promise.withResolvers<void>();
      const held = Promise.withResolvers<ListGuiAgentModelsResponse>();
      const warmModels = modelAnswer(["warm-old-peer-model"]);
      const lateModels = modelAnswer(["late-old-peer-model"]);
      const currentModels = modelAnswer(["new-peer-model"]);
      const readModels = vi.fn<
        () => ListGuiAgentModelsResponse | Promise<ListGuiAgentModelsResponse>
      >(() => currentModels);
      readModels
        .mockImplementationOnce(() => warmModels)
        .mockImplementationOnce(() => {
          requested.resolve();
          return held.promise;
        });
      let entry = {
        ...remoteEntry(targetHostId, null),
        version: MINIMUM_HOST_VERSION,
      };
      const client = buildClient(targetHostId, {
        ...TARGET_ANSWERS,
        targetEntry: () => entry,
        readModels,
      });
      const catalog = catalogQuery({
        queryClient,
        client,
        ...targetModelParams,
      });
      await queryClient.fetchQuery(catalog);
      const initial = startListedClone({ queryClient, globalClient: client });
      await initial.settled;
      expect(initial.requests[1].settings?.model).toBe("warm-old-peer-model");

      const pending = queryClient.fetchQuery(catalog);
      await requested.promise;
      entry = { ...entry, ...replacement };
      const warmClone = startListedClone({ queryClient, globalClient: client });
      await warmClone.settled;
      held.resolve(lateModels);
      await pending;
      expect(queryClient.getQueryData(catalog.queryKey)).toEqual(lateModels);
      const lateClone = startListedClone({ queryClient, globalClient: client });
      await lateClone.settled;

      expect([
        warmClone.requests[1].settings,
        lateClone.requests[1].settings,
      ]).toEqual([null, null]);
      expect(warmClone.onDefaults).toHaveBeenCalledTimes(1);
      expect(lateClone.onDefaults).toHaveBeenCalledTimes(1);
      await queryClient.fetchQuery(catalog);
      const current = startListedClone({ queryClient, globalClient: client });
      await current.settled;
      expect(current.requests[1].settings?.model).toBe("new-peer-model");
    },
  );

  it("keeps catalog proof during a refetch that the invalidation filters did not select", async () => {
    const queryClient = createAppQueryClient();
    const refetchStarted = Promise.withResolvers<void>();
    const refetch = Promise.withResolvers<ListGuiAgentModelsResponse>();
    const initial = modelAnswer(["verified-model"]);
    const readModels = vi.fn<
      () => ListGuiAgentModelsResponse | Promise<ListGuiAgentModelsResponse>
    >(() => initial);
    readModels
      .mockImplementationOnce(() => initial)
      .mockImplementationOnce(() => {
        refetchStarted.resolve();
        return refetch.promise;
      });
    const client = buildClient(targetHostId, { ...TARGET_ANSWERS, readModels });
    const catalog = catalogQuery({ queryClient, client, ...targetModelParams });
    await queryClient.fetchQuery(catalog);
    const query = queryClient
      .getQueryCache()
      .find({ queryKey: catalog.queryKey, exact: true });
    if (query === undefined) throw new Error("expected the active catalog");
    const generation = modelCatalogGeneration(query);
    const unsubscribe = new QueryObserver(queryClient, {
      ...catalog,
      staleTime: Infinity,
    }).subscribe(() => undefined);
    try {
      const pending = queryClient.invalidateQueries({
        queryKey: catalog.queryKey,
        exact: true,
        type: "inactive",
        refetchType: "active",
      });
      await refetchStarted.promise;
      const whileFetching = startListedClone({
        queryClient,
        globalClient: client,
      });
      await whileFetching.settled;

      refetch.reject(unrelatedError("catalog-refetch"));
      await pending;
      expect(queryClient.getQueryState(catalog.queryKey)).toMatchObject({
        status: "error",
        // TanStack itself marks an errored query invalidated.
        isInvalidated: true,
        data: initial,
      });
      expect(modelCatalogGeneration(query)).toBe(generation);
      const afterFailure = startListedClone({
        queryClient,
        globalClient: client,
      });
      await afterFailure.settled;

      expect(whileFetching.requests[1].settings?.model).toBe("verified-model");
      expect(afterFailure.requests[1].settings).toBeNull();
    } finally {
      unsubscribe();
    }
  });

  it.each(["initial", "repeated"])(
    "rejects a cold answer after an %s provider selection invalidation",
    async (invalidation) => {
      const queryClient = createAppQueryClient();
      const asked = Promise.withResolvers<void>();
      const held = Promise.withResolvers<ListGuiAgentModelsResponse>();
      const client = buildClient(targetHostId, {
        ...TARGET_ANSWERS,
        readModels: () => {
          asked.resolve();
          return held.promise;
        },
      });
      const catalog = catalogQuery({
        queryClient,
        client,
        ...targetModelParams,
      });
      const unsubscribe = new QueryObserver(queryClient, {
        ...catalog,
        enabled: false,
      }).subscribe(() => undefined);
      try {
        const invalidate = () =>
          queryClient.invalidateQueries({
            queryKey: hostQueryKeys.methodScope(
              targetHostId,
              "agent.gui.listModels",
            ),
          });
        if (invalidation === "repeated") await invalidate();
        const pending = queryClient.fetchQuery(catalog);
        await asked.promise;
        if (invalidation === "repeated") {
          expect(
            queryClient.getQueryState(catalog.queryKey)?.isInvalidated,
          ).toBe(true);
        }
        await invalidate();
        const models = modelAnswer(["before-selection"]);
        held.resolve(models);
        await pending;
        expect(queryClient.getQueryState(catalog.queryKey)).toMatchObject({
          isInvalidated: false,
          data: models,
        });
        const { requests, settled, onDefaults } = startListedClone({
          queryClient,
          globalClient: client,
        });
        await settled;
        expect(requests.map((request) => request.settings)).toEqual([
          null,
          null,
        ]);
        expect(onDefaults).toHaveBeenCalledTimes(1);

        const staleResult = queryClient.getQueryData(catalog.queryKey);
        await queryClient.fetchQuery(catalog);
        const current = startListedClone({ queryClient, globalClient: client });
        await current.settled;
        expect(queryClient.getQueryData(catalog.queryKey)).not.toBe(
          staleResult,
        );
        expect(current.requests[1].settings?.model).toBe("before-selection");
        expect(current.onDefaults).not.toHaveBeenCalled();
      } finally {
        unsubscribe();
      }
    },
  );
});

describe("cloneChatOnHostSwitch: run settings", () => {
  it.each(["success", "edited target", "signed out", "refused"])(
    "carries only the current draft to the confirmed clone on %s",
    async (ending) => {
      const source = { epicId: "epic-1", chatId: "source-chat-1" };
      const target = { ...source, chatId: "cloned-chat" };
      const prior = useAuthStore.getState();
      useAuthStore.setState({
        contextMetadata: { userId: "viewer", username: "Viewer" },
      });
      onTestFinished(() => useAuthStore.setState(prior));
      useComposerDraftStore.setState({ drafts: {} });
      const write = (address: typeof source, text: string) =>
        useComposerDraftStore.getState().replaceDraft(
          address,
          {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text }] }],
          },
          null,
        );
      write(source, "before");
      let current = true;
      const { createChat, settled } = scriptedCreateChat(
        ending === "refused" ? unrelatedError("refused") : null,
        null,
      );
      cloneChatOnHostSwitch(
        baseCloneArgs({
          signInUnchanged: () => current,
          createChat: (request, callbacks) => {
            writeTransferDraft(source, "edited during create");
            if (ending === "edited target") write(target, "their edit");
            current = ending !== "signed out";
            createChat(request, callbacks);
          },
        }),
      );
      await settled;
      const latest = readComposerDraftSnapshot(source);
      expect(JSON.stringify(latest.content)).toContain("edited during create");
      const copy = readComposerDraftSnapshot(target);
      if (ending === "success") {
        expect(copy.content).toEqual(latest.content);
        expect(copy.selection).toEqual(latest.selection);
        expect(copy.browserAnnotations).toEqual(latest.browserAnnotations);
        expect(copy.browserAnnotations).toHaveLength(1);
      } else if (ending === "edited target")
        expect(JSON.stringify(copy.content)).toContain("their edit");
      else expect(copy.draftId).toBeNull();
    },
  );

  it.each([26, 25])(
    "keeps the source payer or refuses a settings-only Traycer clone on providers.list 10.%i",
    async (minor) => {
      recordNegotiatedHostManifest("target-host", {
        "providers.list": { major: 10, minor },
      });
      const { createChat, requests, settled } = scriptedCreateChat(
        checkpointUnavailableError(),
        null,
      );
      const settings = {
        ...TERMINAL_SETTINGS,
        harnessId: "traycer" as const,
        profileId: "traycer:team:team-a",
      };
      const refused = Promise.withResolvers<void>();
      const onCloneFailed = vi.fn(() => refused.resolve());
      cloneChatOnHostSwitch(
        baseCloneArgs({
          createChat,
          readRetryTuple: liveTuple(settings),
          globalClient: buildClient("global", {
            profiles: [],
            harnesses: [
              harnessOption({
                id: "traycer",
                label: "Traycer",
                supportedPermissionModes: [],
              }),
            ],
          }),
          onCloneFailed,
        }),
      );
      await Promise.race([settled, refused.promise]);
      if (minor === 25) {
        expect(onCloneFailed).toHaveBeenCalledOnce();
        expect(requests).toHaveLength(1);
      } else
        expect(requests.map((request) => request.settings)).toEqual([
          null,
          settings,
        ]);
    },
  );

  it("names no settings on the fork attempt, and never reads the retry's tuple when the fork lands", async () => {
    const { createChat, requests, settled } = scriptedCreateChat(null, null);
    const readRetryTuple = vi.fn(liveTuple(NAMED_ACCOUNT_SETTINGS));
    const onHistoryUnavailable = vi.fn();

    cloneChatOnHostSwitch(
      baseCloneArgs({ createChat, readRetryTuple, onHistoryUnavailable }),
    );
    await settled;

    expect(requests).toEqual([
      {
        forkSource: {
          boundary: "latest",
          sourceChatId: "source-chat-1",
          sourceOwnerUserId: null,
        },
        settings: null,
        title: "",
      },
    ]);
    expect(readRetryTuple).not.toHaveBeenCalled();
    expect(onHistoryUnavailable).not.toHaveBeenCalled();
  });

  it("does not read the retry's tuple for an unrelated failure, and only reports the failure", async () => {
    const { createChat, requests, settled } = scriptedCreateChat(
      unrelatedError("req-fork-2"),
      null,
    );
    const readRetryTuple = vi.fn(liveTuple(NAMED_ACCOUNT_SETTINGS));
    const onHistoryUnavailable = vi.fn();
    const onCloneFailed = vi.fn();

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat,
        readRetryTuple,
        onHistoryUnavailable,
        onCloneFailed,
      }),
    );
    await settled;

    expect(requests).toHaveLength(1);
    expect(readRetryTuple).not.toHaveBeenCalled();
    expect(onHistoryUnavailable).not.toHaveBeenCalled();
    expect(onCloneFailed).toHaveBeenCalledTimes(1);
  });

  it("carries the read tuple on the settings-only retry after a checkpoint-unavailable refusal, with a Terminal selection kept as is", async () => {
    const { createChat, requests, settled } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );
    const onProfileFallbackToAmbient = vi.fn();
    const onHistoryUnavailable = vi.fn();
    const terminalSettings: ChatRunSettings = {
      ...BASE_SETTINGS,
      profileId: null,
      profileBinding: undefined,
    };

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat,
        readRetryTuple: liveTuple(terminalSettings),
        onProfileFallbackToAmbient,
        onHistoryUnavailable,
      }),
    );
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      terminalSettings,
    ]);
    expect(requests[1].forkSource).toBeNull();
    expect(onProfileFallbackToAmbient).not.toHaveBeenCalled();
    expect(onHistoryUnavailable).toHaveBeenCalledExactlyOnceWith(
      "no-checkpoint",
    );
  });

  it("carries the read tuple on the retry after DOWNGRADE_UNSUPPORTED, and says the host is too old", async () => {
    const { createChat, requests, settled } = scriptedCreateChat(
      downgradeUnsupportedError(),
      null,
    );
    const onHistoryUnavailable = vi.fn();
    const onCloneFailed = vi.fn();

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat,
        readRetryTuple: liveTuple(TERMINAL_SETTINGS),
        onHistoryUnavailable,
        onCloneFailed,
      }),
    );
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      TERMINAL_SETTINGS,
    ]);
    expect(onHistoryUnavailable).toHaveBeenCalledExactlyOnceWith(
      "host-too-old",
    );
    expect(onCloneFailed).not.toHaveBeenCalled();
  });

  it("retries on the target's defaults when nothing answers the read, without a notice", async () => {
    const { createChat, requests, settled } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );
    const onProfileFallbackToAmbient = vi.fn();

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat,
        readRetryTuple: () => Promise.resolve(null),
        onProfileFallbackToAmbient,
      }),
    );
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(onProfileFallbackToAmbient).not.toHaveBeenCalled();
  });

  it("still sends the retry, on the target's defaults, when the read rejects", async () => {
    const { createChat, requests, settled } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );
    const onCloneFailed = vi.fn();

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat,
        readRetryTuple: () => Promise.reject(new Error("read failed")),
        onCloneFailed,
      }),
    );
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(onCloneFailed).not.toHaveBeenCalled();
  });

  it("still sends the tuple it read, with the account and mode rules applied, when the directory throws while resolving it", async () => {
    const { createChat, requests, settled } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );
    const onCloneFailed = vi.fn();
    const throwingDirectory: IHostDirectoryService = {
      ...BOTH_HOSTS,
      findById: () => {
        throw new Error("directory backend gone");
      },
    };
    const tuple: ChatRunSettings = {
      ...NAMED_ACCOUNT_SETTINGS,
      model: "from-the-tuple",
    };

    cloneChatOnHostSwitch(
      baseCloneArgs({
        directory: throwingDirectory,
        createChat,
        readRetryTuple: liveTuple(tuple),
        onCloneFailed,
      }),
    );
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      { ...TERMINAL_SETTINGS, model: "from-the-tuple" },
    ]);
    expect(onCloneFailed).not.toHaveBeenCalled();
  });

  it("lands the retry on the target's Terminal sign-in, with the notice, when the target holds no such account", async () => {
    const { createChat, requests, settled } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );
    const onProfileFallbackToAmbient = vi.fn();
    const onHistoryUnavailable = vi.fn();
    const onCloneFailed = vi.fn();

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat,
        readRetryTuple: liveTuple(NAMED_ACCOUNT_SETTINGS),
        globalClient: buildClient("global", {
          ...TARGET_ANSWERS,
          profiles: [],
        }),
        onProfileFallbackToAmbient,
        onHistoryUnavailable,
        onCloneFailed,
      }),
    );
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      TERMINAL_SETTINGS,
    ]);
    expect(onProfileFallbackToAmbient).toHaveBeenCalledTimes(1);
    expect(onHistoryUnavailable).toHaveBeenCalledTimes(1);
    expect(onCloneFailed).not.toHaveBeenCalled();
  });

  it("lands the retry on the account last used for the harness on the target, without a notice, when the source's account is not there", async () => {
    useComposerHarnessMemoryStore
      .getState()
      .recordProfileSelection("target-host", "claude", "target-other");
    const { createChat, requests, settled } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );
    const onProfileFallbackToAmbient = vi.fn();

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat,
        readRetryTuple: liveTuple(NAMED_ACCOUNT_SETTINGS),
        onProfileFallbackToAmbient,
      }),
    );
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      {
        ...BASE_SETTINGS,
        profileId: "target-other",
        profileBinding: {
          kind: "key",
          key: {
            providerId: "claude-code",
            accountId: "acct-2",
            organizationId: null,
          },
        },
      },
    ]);
    expect(onProfileFallbackToAmbient).not.toHaveBeenCalled();
  });

  it("lands the retry on Terminal, silently, when the target cannot list its accounts and remembers none, and the clone is created", async () => {
    const { createChat, requests, settled } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );
    const onProfileFallbackToAmbient = vi.fn();
    const onCloneFailed = vi.fn();

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat,
        readRetryTuple: liveTuple(NAMED_ACCOUNT_SETTINGS),
        globalClient: buildClient("global", {
          ...TARGET_ANSWERS,
          profiles: null,
        }),
        onProfileFallbackToAmbient,
        onCloneFailed,
      }),
    );
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      TERMINAL_SETTINGS,
    ]);
    expect(onProfileFallbackToAmbient).not.toHaveBeenCalled();
    expect(onCloneFailed).not.toHaveBeenCalled();
  });

  it("sends the account the target itself remembers, as it stands, when the target is missing from the directory", async () => {
    useComposerHarnessMemoryStore
      .getState()
      .recordProfileSelection("target-host", "claude", "target-other");
    const { createChat, requests, settled } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );
    const onProfileFallbackToAmbient = vi.fn();

    cloneChatOnHostSwitch(
      baseCloneArgs({
        directory: fakeDirectory([SOURCE_ENTRY]),
        createChat,
        readRetryTuple: liveTuple(NAMED_ACCOUNT_SETTINGS),
        onProfileFallbackToAmbient,
      }),
    );
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([
      null,
      {
        ...BASE_SETTINGS,
        profileId: "target-other",
        profileBinding: undefined,
      },
    ]);
    expect(onProfileFallbackToAmbient).not.toHaveBeenCalled();
  });

  it("does not use a legacy, unbucketed memory entry: only the target's own memory counts", async () => {
    const memory = useComposerHarnessMemoryStore.getState();
    useComposerHarnessMemoryStore.setState({
      legacy: {
        ...memory.legacy,
        lastProfileByHarness: { claude: "target-second" },
      },
    });
    const { createChat, requests, settled } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat,
        readRetryTuple: liveTuple(NAMED_ACCOUNT_SETTINGS),
        globalClient: buildClient("global", {
          ...TARGET_ANSWERS,
          profiles: [
            profile("target-first", "managed", "First", "acct-2"),
            profile("target-second", "managed", "Second", "acct-3"),
          ],
        }),
      }),
    );
    await settled;

    expect(requests[1].settings?.profileId).toBe("target-first");
  });

  it("reports the Terminal landing only after the retry's create succeeded", async () => {
    const events: string[] = [];
    const scripted = scriptedCreateChat(checkpointUnavailableError(), null);

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat: (request, callbacks) => {
          events.push(
            (request.forkSource ?? null) === null
              ? "retry-request"
              : "fork-request",
          );
          scripted.createChat(request, callbacks);
        },
        readRetryTuple: liveTuple(NAMED_ACCOUNT_SETTINGS),
        globalClient: buildClient("global", {
          ...TARGET_ANSWERS,
          profiles: [],
        }),
        onProfileFallbackToAmbient: () => {
          events.push("terminal-notice");
        },
        onCloneCreated: () => {
          events.push("clone-created");
        },
      }),
    );
    await scripted.settled;

    expect(events).toEqual([
      "fork-request",
      "retry-request",
      "clone-created",
      "terminal-notice",
    ]);
  });

  it("gives no Terminal notice when the retry's create fails", async () => {
    const { createChat, settled } = scriptedCreateChat(
      checkpointUnavailableError(),
      unrelatedError("req-retry-fails"),
    );
    const onProfileFallbackToAmbient = vi.fn();
    const onCloneCreated = vi.fn();
    const onCloneFailed = vi.fn();

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat,
        readRetryTuple: liveTuple(NAMED_ACCOUNT_SETTINGS),
        globalClient: buildClient("global", {
          ...TARGET_ANSWERS,
          profiles: [],
        }),
        onProfileFallbackToAmbient,
        onCloneCreated,
        onCloneFailed,
      }),
    );
    await settled;

    expect(onCloneFailed).toHaveBeenCalledTimes(1);
    expect(onCloneCreated).not.toHaveBeenCalled();
    expect(onProfileFallbackToAmbient).not.toHaveBeenCalled();
  });

  it("abandons the retry, with no request, when another person signed in since the click", async () => {
    const { createChat, requests } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );
    const onHistoryUnavailable = vi.fn();
    let abandoned: () => void = () => undefined;
    const abandonedClone = new Promise<void>((resolve) => {
      abandoned = resolve;
    });
    const onCloneFailed = vi.fn(abandoned);

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat,
        readRetryTuple: liveTuple(NAMED_ACCOUNT_SETTINGS),
        signInUnchanged: () => false,
        onHistoryUnavailable,
        onCloneFailed,
      }),
    );
    await abandonedClone;

    expect(requests).toHaveLength(1);
    expect(onHistoryUnavailable).not.toHaveBeenCalled();
    expect(onCloneFailed).toHaveBeenCalledTimes(1);
  });

  it("never retries a stale tuple as Full access: it takes the least permissive mode the target runs, with the model carried", async () => {
    const { createChat, requests, settled } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat,
        readRetryTuple: staleTuple({
          ...TERMINAL_SETTINGS,
          model: "kept-model",
          permissionMode: "full_access",
        }),
        globalClient: buildClient("global", {
          ...TARGET_ANSWERS,
          harnesses: [
            harnessOption({
              id: "claude",
              supportedPermissionModes: ["supervised", "full_access"],
            }),
          ],
        }),
      }),
    );
    await settled;

    expect(requests[1].settings).toEqual({
      ...TERMINAL_SETTINGS,
      model: "kept-model",
      permissionMode: "supervised",
    });
  });

  it("sends no settings, and no notice, when the target's catalog answers without the tuple's harness", async () => {
    const { createChat, requests, settled } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );
    const onProfileFallbackToAmbient = vi.fn();

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat,
        readRetryTuple: liveTuple({ ...BASE_SETTINGS, harnessId: "traycer" }),
        onProfileFallbackToAmbient,
      }),
    );
    await settled;

    expect(requests.map((request) => request.settings)).toEqual([null, null]);
    expect(onProfileFallbackToAmbient).not.toHaveBeenCalled();
  });

  it("refuses the clone when the target runs neither the tuple's permission mode nor any below it: no history notice, no retry", async () => {
    const { createChat, requests } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );
    const onHistoryUnavailable = vi.fn();
    const onCloneFailed = vi.fn();
    let refused: () => void = () => undefined;
    const refusal = new Promise<void>((resolve) => {
      refused = resolve;
    });
    const onPermissionModeUnsupported = vi.fn(refused);

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat,
        readRetryTuple: liveTuple({
          ...BASE_SETTINGS,
          profileId: null,
          permissionMode: "auto",
        }),
        globalClient: buildClient("global", {
          ...TARGET_ANSWERS,
          harnesses: [
            harnessOption({
              id: "claude",
              supportedPermissionModes: ["full_access"],
            }),
          ],
        }),
        onPermissionModeUnsupported,
        onHistoryUnavailable,
        onCloneFailed,
      }),
    );
    await refusal;

    expect(onPermissionModeUnsupported).toHaveBeenCalledExactlyOnceWith({
      status: "permission-mode-unsupported",
      harnessId: "claude",
      attemptedModes: ["auto", "auto_accept_edits", "supervised"],
    });
    expect(requests).toHaveLength(1);
    expect(onHistoryUnavailable).not.toHaveBeenCalled();
    expect(onCloneFailed).not.toHaveBeenCalled();
  });

  it("cancelling while the retry's tuple is still being read suppresses the notice and the retry", async () => {
    const { createChat, requests } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );
    vi.useFakeTimers();
    const onHistoryUnavailable = vi.fn();
    const onProfileFallbackToAmbient = vi.fn();
    const onDefaults = vi.fn();
    let answerRead: (tuple: CloneRetryTuple | null) => void = () => undefined;
    let readStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      readStarted = resolve;
    });

    const cancel = cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat,
        readRetryTuple: () => {
          readStarted();
          return new Promise<CloneRetryTuple | null>((resolve) => {
            answerRead = resolve;
          });
        },
        onHistoryUnavailable,
        onProfileFallbackToAmbient,
        listedFallback: {
          harnessSummary: "unknown-harness",
          queryClient: createAppQueryClient(),
          viewer: {
            userId: AUTHENTICATED_USER_FIXTURE_ID,
            generation: currentViewerGeneration(),
          },
          onDefaults,
        },
      }),
    );
    await started;
    cancel();
    answerRead(null);
    await vi.advanceTimersByTimeAsync(CLONE_SETTINGS_READ_BUDGET_MS);

    expect(requests).toHaveLength(1);
    expect(onHistoryUnavailable).not.toHaveBeenCalled();
    expect(onProfileFallbackToAmbient).not.toHaveBeenCalled();
    expect(onDefaults).not.toHaveBeenCalled();
  });
});

describe("cloneChatOnHostSwitch: orchestration edges", () => {
  it("carries the owner the surface resolved into the outgoing request - the no-local-record, cloud-row-only clone (ticket 37)", async () => {
    // What `useCloneSourceOwnerUserId` answers for a chat this device holds no
    // record of but whose cloud row it just rendered the tile from - the exact
    // case the host's cloud tier refused before this change, degrading the
    // clone to settings-only.
    const resolvedOwner = resolveCloneSourceOwnerUserId({
      chatId: "source-chat-1",
      localRecordOwnerUserId: null,
      sourceOwnerHostId: "owner-host",
      cloudChats: [
        {
          identity: {
            taskId: "epic-1",
            chatId: "source-chat-1",
            ownerUserId: "owner-9",
          },
          ownerHostId: "owner-host",
          createdAt: 1,
          visibility: "task",
          title: null,
          isTitleEditedByUser: false,
          parentChatId: null,
          isArchived: false,
          runSettingsSummary: null,
          metadataUpdatedAt: 1,
          headSha256: null,
          publishedAt: null,
          throughRecordSeq: null,
          isOwnedByViewer: false,
        },
      ],
    });
    const { createChat, requests, settled } = scriptedCreateChat(null, null);

    cloneChatOnHostSwitch(
      baseCloneArgs({ createChat, sourceOwnerUserId: resolvedOwner }),
    );
    await settled;

    expect(requests).toHaveLength(1);
    expect(requests[0].forkSource).toEqual({
      boundary: "latest",
      sourceChatId: "source-chat-1",
      sourceOwnerUserId: "owner-9",
    });
  });

  it("clones onto the target host off a directory that carries more than one other entry", async () => {
    const { createChat, requests, settled } = scriptedCreateChat(null, null);
    const onCloneFailed = vi.fn();

    cloneChatOnHostSwitch(
      baseCloneArgs({
        directory: fakeDirectory([
          TARGET_ENTRY,
          { ...SOURCE_ENTRY, hostId: "third-host", label: "Third" },
        ]),
        createChat,
        onCloneFailed,
      }),
    );
    await settled;

    expect(onCloneFailed).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
  });
});

// The clone is a latest-checkpoint fork
// (`forkSource: {boundary: "latest"}`) of the source chat, not an empty
// chat. A source with no assistant turn yet has no checkpoint to fork
// through - the host answers that as a typed refusal, and this flow retries
// EXACTLY once without `forkSource` so the clone still lands.
describe("cloneChatOnHostSwitch: history-carrying fork and its retry", () => {
  it("stamps a fork-decorated sourceTitle (prefix + target host label) as the request's title, so a clone keeps its name", async () => {
    const { createChat, requests, settled } = scriptedCreateChat(null, null);

    cloneChatOnHostSwitch(
      baseCloneArgs({ createChat, sourceTitle: "Source chat title" }),
    );
    await settled;

    expect(requests).toHaveLength(1);
    expect(requests[0].title).toBe("Fork - Source chat title (Target)");
  });

  it("carries the decorated title through to the settings-only retry too, where no fork seed exists to gap-fill it", async () => {
    const { createChat, requests, settled } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );

    cloneChatOnHostSwitch(
      baseCloneArgs({ createChat, sourceTitle: "Source chat title" }),
    );
    await settled;

    expect(
      requests.map((request) => ({
        forked: request.forkSource !== null,
        title: request.title,
      })),
    ).toEqual([
      { forked: true, title: "Fork - Source chat title (Target)" },
      { forked: false, title: "Fork - Source chat title (Target)" },
    ]);
  });

  it("cloneChatTitle: untitled source stays empty (AI-titling eligible); a vanished target drops only the label", () => {
    expect(cloneChatTitle("", "Target")).toBe("");
    expect(cloneChatTitle("   ", "Target")).toBe("");
    expect(cloneChatTitle("My agent", null)).toBe("Fork - My agent");
    expect(cloneChatTitle("My agent", "Target")).toBe(
      "Fork - My agent (Target)",
    );
  });

  it("retries settings-only exactly once on a checkpoint-unavailable refusal, and reports it exactly once", async () => {
    const { createChat, requests, settled } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );
    const onHistoryUnavailable = vi.fn();

    cloneChatOnHostSwitch(baseCloneArgs({ createChat, onHistoryUnavailable }));
    await settled;

    // Exactly two attempts - the fork attempt, then the settings-only
    // retry - never a third: the retry's own request carries no
    // `forkSource`, so it cannot produce this same refusal to retry on.
    expect(requests.map((request) => request.forkSource)).toEqual([
      {
        boundary: "latest",
        sourceChatId: "source-chat-1",
        sourceOwnerUserId: null,
      },
      null,
    ]);
    expect(onHistoryUnavailable).toHaveBeenCalledTimes(1);
  });

  it("calls onCloneFailed, after the history notice and the retry request, when the settings-only retry itself fails", async () => {
    const events: string[] = [];
    const scripted = scriptedCreateChat(
      checkpointUnavailableError(),
      unrelatedError("req-fork-retry-fails"),
    );

    cloneChatOnHostSwitch(
      baseCloneArgs({
        createChat: (request, callbacks) => {
          events.push(
            request.forkSource === undefined || request.forkSource === null
              ? "retry-request"
              : "fork-request",
          );
          scripted.createChat(request, callbacks);
        },
        onHistoryUnavailable: () => {
          events.push("history-notice");
        },
        onCloneFailed: () => {
          events.push("clone-failed");
        },
      }),
    );
    await scripted.settled;

    expect(events).toEqual([
      "fork-request",
      "history-notice",
      "retry-request",
      "clone-failed",
    ]);
  });

  it("cancelling before the checkpoint-unavailable error arrives suppresses the toast and the retry", async () => {
    const deferred: { current: (() => void) | null } = { current: null };
    const requests: SentRequest[] = [];
    const createChat: CreateChatCommand = (request, callbacks) => {
      requests.push({
        forkSource: request.forkSource ?? null,
        settings: request.settings ?? null,
        title: request.title,
      });
      // Deferred, not called synchronously - lets the test cancel BEFORE
      // the error arrives, the exact race the guard exists for.
      deferred.current = () => callbacks.onError(checkpointUnavailableError());
    };
    vi.useFakeTimers();
    const onHistoryUnavailable = vi.fn();
    const onCloneFailed = vi.fn();

    const cancel = cloneChatOnHostSwitch(
      baseCloneArgs({ createChat, onHistoryUnavailable, onCloneFailed }),
    );
    // A second cancel is a no-op, not an error.
    expect(() => {
      cancel();
      cancel();
    }).not.toThrow();
    deferred.current?.();
    await vi.advanceTimersByTimeAsync(CLONE_SETTINGS_READ_BUDGET_MS);

    expect(requests).toHaveLength(1);
    expect(onHistoryUnavailable).not.toHaveBeenCalled();
    expect(onCloneFailed).not.toHaveBeenCalled();
  });

  it("reports include_history: true for a fork that succeeds without a retry", async () => {
    const track = vi.spyOn(Analytics.getInstance(), "track");
    const { createChat, settled } = scriptedCreateChat(null, null);

    cloneChatOnHostSwitch(baseCloneArgs({ createChat }));
    await settled;

    expect(track).toHaveBeenCalledWith(
      AnalyticsEvent.ChatForked,
      expect.objectContaining({ include_history: true }),
    );
    track.mockRestore();
  });

  it("reports include_history: false for the settings-only retry that followed a checkpoint-unavailable refusal", async () => {
    // The flag must reflect what the REQUEST that actually succeeded sent,
    // not the flow's original intent - the retry carries no `forkSource`, so
    // no history came along.
    const track = vi.spyOn(Analytics.getInstance(), "track");
    const { createChat, settled } = scriptedCreateChat(
      checkpointUnavailableError(),
      null,
    );

    cloneChatOnHostSwitch(baseCloneArgs({ createChat }));
    await settled;

    expect(track).toHaveBeenCalledWith(
      AnalyticsEvent.ChatForked,
      expect.objectContaining({ include_history: false }),
    );
    track.mockRestore();
  });
});
