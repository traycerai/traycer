import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  HostMethodVersionUnsatisfiedError,
  type HostRequestOptions,
  type IHostMessenger,
  type RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { negotiatedVersionMeetsRequirement } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
  ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host";
import type { EnvironmentHostReadResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import type {
  NativeListResultV1016,
  NativeMutationResult,
  ProviderMcpCapabilities,
  ProviderNativeCapabilities,
  ProviderPluginsCapabilities,
  ProviderSkill,
  ProviderSkillsCapabilities,
} from "@traycer/protocol/host/provider-native-schemas";
import {
  DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  type ProviderCliState,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  pinProfile,
  removedEntry,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  ANTIGRAVITY_TERMINAL_SHARED_SCOPE_NOTICE,
  resolveAntigravityAccountSelection,
} from "@/components/settings/panels/antigravity-account-selection";
import { AntigravityAccountScopeBar } from "@/components/settings/panels/antigravity-account-scope-bar";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { ProviderMcpTab } from "@/components/settings/panels/provider-mcp-tab";
import { ProviderPluginsTab } from "@/components/settings/panels/provider-plugins-tab";
import { ProviderSkillsTab } from "@/components/settings/panels/provider-skills-tab";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  NO_NOTICES,
  PERSONAL_ENTRY_LOCKED_TEXT,
  PersonalPageContext,
  personalRemoveText,
} from "@/components/settings/personal/personal-page-context";
import { useProvidersMcpMutate } from "@/hooks/providers/use-providers-mcp-mutate-mutation";
import { useProvidersPluginsMutate } from "@/hooks/providers/use-providers-plugins-mutate-mutation";
import { useProvidersSkillsMutate } from "@/hooks/providers/use-providers-skills-mutate-mutation";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  itemStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { providersNativeQueryKeys } from "@/lib/query-keys/providers-native-query-keys";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

const HOST_ID = "ag-settings-host";
const ANTIGRAVITY_SERVER_RUNTIME_MCP_GUIDANCE =
  "This account uses the legacy Antigravity server runtime. Re-authenticate it on the CLI runtime in Profiles to manage MCP servers.";

const panelMocks = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  hosts: undefined as HostScopeOption[] | undefined,
  unsupportedMethods: new Set<string>(),
  hostRunsEnvironments: false,
  served: null as {
    readonly environmentId: string;
    readonly name: string;
    readonly team: boolean;
  } | null,
}));

const providersChangedStreamStub = vi.hoisted(() => ({
  subscribe: () => () => undefined,
}));

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => providersChangedStreamStub,
  useStreamMethodSupport: () => "supported",
  useStreamHostId: () => HOST_ID,
}));

vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: (hostId: string | null) => ({
    wsStreamClient: providersChangedStreamStub,
    hostId,
    retain: null,
  }),
}));

vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const usePersonalHostScope = () => ({
    ...hostScopeFixture({
      hostId: HOST_ID,
      ...(panelMocks.hosts === undefined ? {} : { hosts: panelMocks.hosts }),
    }),
    client: panelMocks.client,
  });
  return {
    useHostScope: () => ({
      ...hostScopeFixture({ hostId: HOST_ID }),
      client: panelMocks.client,
    }),
    useHostScopeFor: () => ({
      ...hostScopeFixture({ hostId: HOST_ID }),
      client: panelMocks.client,
    }),
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
    },
    usePersonalHostScope,
    // The Providers page reads the computer scope; with a computer in the
    // window, it is the same scope.
    usePersonalComputerScope: usePersonalHostScope,
  };
});

vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return { useHostOptions: () => hostOptionsFixture({}) };
});

vi.mock(
  "@/components/settings/environment/use-environment-status-model",
  async () => {
    const { environmentStatusFixture: statusFixture } =
      await import("@/lib/environment/__tests__/environment-test-support");
    return {
      useEnvironmentStatusModel: (scope: {
        readonly hosts: readonly HostScopeOption[];
      }) => ({
        picker: {
          localRows: scope.hosts.map((host) => ({
            kind: "local",
            hostId: host.hostId,
            name: host.name,
            subtitle: "",
            verb: null,
            needsUpdate: false,
            defaultsToLocal: true,
          })),
          defaultPick: { kind: "personal" },
        },
        statuses: new Map(
          scope.hosts.map((host) => [host.hostId, statusFixture({})]),
        ),
      }),
    };
  },
);

vi.mock(
  "@/hooks/environment/use-host-environment-bindings-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-host-environment-bindings-query")
    >()),
    useHostEnvironmentBindings: () => ({
      byHostId: new Map(),
      ownSettingsHostIds: [],
      failedHostIds: [],
      retryFailed: () => undefined,
    }),
  }),
);

vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/environment/use-hosts-running-configuration")
    >()),
    useHostsRunningConfiguration: () => ({
      hosts: [],
      state: "loading",
      collisions: [],
      retry: () => undefined,
      thisComputerUnread: false,
    }),
    useHostsRunningConfigurationRead: () => ({
      membership: {
        hosts: [],
        state: "loading",
        collisions: [],
        retry: () => undefined,
        thisComputerUnread: false,
      },
      refusalCount: 0,
    }),
  }),
);

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => panelMocks.client,
    useHostBinding: () =>
      panelMocks.client === null
        ? null
        : {
            hostClient: panelMocks.client,
            auth: {
              setProfileRecordEnabled: vi.fn(() =>
                Promise.resolve({ kind: "ok" as const }),
              ),
              chosenSignIn: () => ({
                identityGeneration: 1,
                accountGeneration: 0,
                sessionFamily: null,
                userId: "user-1",
              }),
              signInCurrent: () => true,
              environmentCloud: () => ({ onOriginSignIn: () => true }),
            },
          },
    useHostRuntimeClient: () => null,
    useAuthService: () => ({
      recordSignInRequest: vi.fn(() => Promise.resolve({ kind: "failed" })),
      setProfileRecordEnabled: vi.fn(() =>
        Promise.resolve({ kind: "ok" as const }),
      ),
      environmentCloud: () => ({ onOriginSignIn: () => true }),
    }),
  };
});

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostBinding: () =>
      panelMocks.client === null
        ? null
        : {
            hostClient: panelMocks.client,
            auth: {
              setProfileRecordEnabled: vi.fn(() =>
                Promise.resolve({ kind: "ok" as const }),
              ),
              chosenSignIn: () => ({
                identityGeneration: 1,
                accountGeneration: 0,
                sessionFamily: null,
                userId: "user-1",
              }),
              signInCurrent: () => true,
              environmentCloud: () => ({ onOriginSignIn: () => true }),
            },
          },
  };
});

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => HOST_ID,
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => {
  const useHostDirectoryList = () => ({
    data: [
      {
        hostId: HOST_ID,
        kind: "local",
        label: "dev-box",
        transportDialability: "dialable",
        websocketUrl: "ws://127.0.0.1:0",
      },
    ],
  });
  return {
    useHostDirectoryList,
    useHostDirectoryListQuery: useHostDirectoryList,
  };
});

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));

vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-supports-method")
    >();
  return {
    ...actual,
    useHostSupportsMethod: (_hostId: string | null, method: string) =>
      !panelMocks.unsupportedMethods.has(method),
  };
});

vi.mock("@/hooks/providers/use-providers-settings-file-status-query", () => ({
  useProvidersSettingsFileStatus: () => ({
    data: { unreadable: false, unreadableProviderIds: [] },
    isPending: false,
    isError: false,
  }),
}));

vi.mock("@/hooks/providers/use-providers-detect-version-query", () => ({
  useProvidersDetectVersion: () => ({ isFetching: false, data: undefined }),
}));

vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQuery: () => ({ data: { harnesses: [] } }),
}));

vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({
    data: null,
    isPending: false,
    isError: false,
    isFetching: false,
    refetch: () => Promise.resolve({}),
  }),
}));

vi.mock("@/hooks/auth/use-refresh-credits-on-traycer-turn", () => ({
  useRefreshCreditsOnTraycerTurn: () => {},
}));

vi.mock("@/hooks/host/use-host-rate-limit-usage-query", () => ({
  useHostRateLimitUsageQuery: () => ({ data: undefined }),
}));

vi.mock("@/hooks/host/use-refresh-rate-limit-usage-on-traycer-turn", () => ({
  useRefreshRateLimitUsageOnTraycerTurn: () => {},
}));

vi.mock("@/hooks/host/use-host-provider-rate-limits-query", () => ({
  useHostProviderRateLimitsQuery: () => ({
    data: undefined,
    isPending: false,
    isError: false,
    isFetching: false,
    refetch: () => Promise.resolve({}),
  }),
}));

vi.mock("@/hooks/host/use-refresh-provider-rate-limits-on-turn", () => ({
  useRefreshProviderRateLimitsOnTurn: () => {},
}));

vi.mock("@/hooks/host/use-refresh-provider-rate-limits-on-mount", () => ({
  useRefreshProviderRateLimitsOnMount: () => {},
}));

vi.mock("@/hooks/use-mutation-state-of", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/use-mutation-state-of")>();
  return { ...actual, useIsMutatingOf: () => 0 };
});

vi.mock("@/hooks/workspace/use-resolved-workspace-folders-query", () => ({
  useResolvedWorkspaceFolders: () => ({
    folders: [],
    isLoading: false,
    isFetching: false,
  }),
}));

vi.mock("@/hooks/workspace/use-workspace-folder-actions", () => ({
  useWorkspaceFolderActionsForClient: () => ({
    isPreparing: false,
    isRemoving: false,
    prepareFoldersMutation: null,
    removeEpicRepoMutation: null,
    pickAndPrepareFolders: () => Promise.resolve(null),
  }),
  preparedWorkspaceFolderToWorkspaceFolderInfo: () => ({
    path: "",
    name: "",
    repoIdentifier: null,
    hostId: null,
  }),
}));

vi.mock("@/hooks/worktree/use-worktree-list-by-workspace-paths-query", () => ({
  useWorktreeListByWorkspacePathsForClient: () => ({
    data: { workspaces: [] },
    isPending: false,
  }),
}));

vi.mock("@/components/settings/panels/provider-usage-limits-section", () => ({
  ProviderUsageLimitsSection: () => <div data-testid="provider-usage-limits" />,
}));

vi.mock("@/components/settings/panels/use-skill-environment-route", () => ({
  useSkillEnvironmentRoute: () => ({
    served: panelMocks.served,
    hostRunsEnvironments: panelMocks.hostRunsEnvironments,
    hostClient: panelMocks.client,
    writing: false,
    write: () => Promise.resolve(null),
  }),
}));

vi.mock(
  "@/hooks/environment/use-served-environment-row",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/environment/use-served-environment-row")
      >();
    return {
      ...actual,
      useMayChangeServedEnvironment: () => panelMocks.hostRunsEnvironments,
    };
  },
);

vi.mock(
  "@/components/settings/details/use-provider-row-details-subject",
  () => ({
    useAppliedProviderItemDetailsSubject: () => null,
    useProviderRowDetailsSubject: () => null,
  }),
);

vi.mock("@/components/ui/dropdown-menu", async () => ({
  ...(await import("./dropdown-menu-passthrough-mock")),
  DropdownMenuCheckboxItem: (props: {
    readonly children: ReactNode;
    readonly checked?: boolean;
    readonly onCheckedChange?: (checked: boolean) => void;
    readonly disabled?: boolean;
  }) => (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={props.checked === true}
      disabled={props.disabled}
      onClick={() => props.onCheckedChange?.(props.checked !== true)}
    >
      {props.children}
    </button>
  ),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  },
}));

const ANTIGRAVITY_MCP_CAPS: ProviderMcpCapabilities = {
  transports: ["stdio", "http"],
  authTypes: ["none", "header"],
  authActions: [],
  actionScopes: {
    list: ["global"],
    add: ["global"],
    update: [],
    remove: ["global"],
    toggleServer: ["global"],
    toggleTool: [],
    discover: ["global"],
    auth: [],
  },
  addServer: "patch",
  removeServer: "patch",
  updateServer: "none",
  perToolBacking: "none",
  statusSource: "probe",
  toolsSource: "probe",
  schemasSource: "probe",
  instructionsSource: "probe",
  traycerSessionsOnlyEnforcement: false,
  stdioDegradeNotice: false,
  oauthDegradesToConfigOnly: false,
};

const ANTIGRAVITY_PLUGINS_CAPS: ProviderPluginsCapabilities = {
  addModes: ["file-drop"],
  marketplaceBrowse: false,
  actionScopes: {
    list: ["global"],
    add: ["global"],
    remove: ["global"],
    setEnabled: ["global"],
  },
  traycerSessionToolsNotice: false,
  openChatsApplyNextMessage: false,
};

const ANTIGRAVITY_SKILLS_CAPS: ProviderSkillsCapabilities = {
  actionScopes: {
    list: ["global", "project"],
    add: ["global", "project"],
    create: ["global", "project"],
    import: ["global", "project"],
    remove: ["global", "project"],
    inspect: ["global", "project"],
    edit: ["global", "project"],
    update: ["global", "project"],
  },
};

const ANTIGRAVITY_FULL_CAPS: ProviderNativeCapabilities = {
  ...DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  supportedTabs: ["general", "env", "usage", "mcp", "plugins", "skills"],
  mcp: ANTIGRAVITY_MCP_CAPS,
  plugins: ANTIGRAVITY_PLUGINS_CAPS,
  skills: ANTIGRAVITY_SKILLS_CAPS,
};

function antigravityProviderState(
  profiles: readonly ProviderProfile[],
): ProviderCliState {
  return {
    providerId: "antigravity",
    enabled: true,
    disabledBy: null,
    selected: { kind: "path" },
    candidates: [
      {
        kind: "path",
        path: "/usr/local/bin/agy",
        version: "0.9.0",
        available: true,
        versionPending: false,
      },
    ],
    auth: {
      status: "authenticated",
      badgeText: "Google Login",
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
    nativeCapabilities: ANTIGRAVITY_FULL_CAPS,
    managedInstallState: null,
    versionVisibility: null,
    advisory: null,
    profiles: [...profiles],
  };
}

function unattachedHostBinding(): EnvironmentHostReadResponseV11 {
  return {
    hostId: HOST_ID,
    environment: {
      environmentId: "env_me",
      ownerKind: "user",
      ownerId: "user-1",
      roomId: "room-1",
      label: "Personal",
    },
    explicit: false,
    enrolledByUserId: null,
    canUnbind: false,
    sharingGeneration: null,
  };
}

function defaultStatusResponse(): EnvironmentStatusResponseV14 {
  return environmentStatusFixture({});
}

function createRunnerHost(): MockRunnerHost {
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

function setupLivePanelHost(input: {
  readonly listVersion: { readonly major: number; readonly minor: number };
  readonly mutateVersion: { readonly major: number; readonly minor: number };
  readonly handlers: MockHandlerMap<HostRpcRegistry>;
}) {
  const manifest = {
    "providers.list": input.listVersion,
    "providers.nativeMutate": input.mutateVersion,
    "environment.host.read": { major: 1, minor: 1 },
    "workspace.readFile": { major: 1, minor: 0 },
  };
  const manifestMap = new Map<
    string,
    { readonly major: number; readonly minor: number }
  >(Object.entries(manifest));
  const checkFloor = <Method extends keyof HostRpcRegistry & string>(
    method: Method,
    options: HostRequestOptions,
  ) => {
    const req = options.requiredHostMethodVersion;
    if (req === null) return;
    const negotiated = manifestMap.get(req.method);
    if (!negotiatedVersionMeetsRequirement(negotiated, req)) {
      throw new HostMethodVersionUnsatisfiedError({
        requirement: req,
        negotiated,
        requestId: `req-${HOST_ID}`,
        method,
        hostId: HOST_ID,
      });
    }
  };
  const { client, messenger } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "environment.status": () => defaultStatusResponse(),
      "environment.host.read": () => unattachedHostBinding(),
      ...input.handlers,
    },
    wrapMessenger: (inner) => {
      const gated: IHostMessenger<HostRpcRegistry> = {
        async request(method, params, options) {
          checkFloor(method, options);
          return inner.request(method, params, options);
        },
        async requestWithResponseTimeout(
          method,
          params,
          responseTimeoutMs,
          options,
        ) {
          checkFloor(method, options);
          return inner.requestWithResponseTimeout(
            method,
            params,
            responseTimeoutMs,
            options,
          );
        },
      };
      return { messenger: gated, singleAttemptMessenger: null };
    },
  });
  panelMocks.client = client;
  useSettingsEnvironmentPickStore.setState({
    defaultPick: { kind: "personal" },
    pick: { kind: "local", hostId: HOST_ID, hostName: "dev-box" },
  });
  recordNegotiatedHostManifest(HOST_ID, manifest);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return { client, messenger, queryClient, runnerHost: createRunnerHost() };
}

beforeEach(() => {
  panelMocks.client = null;
  panelMocks.hosts = undefined;
  panelMocks.unsupportedMethods.clear();
  panelMocks.hostRunsEnvironments = false;
  panelMocks.served = null;
  useProvidersFocusStore.setState({
    focusHarnessId: "antigravity",
    focusTab: null,
  });
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useSettingsHostScopeStore.getState().reset();
  useProvidersFocusStore.setState({ focusHarnessId: null, focusTab: null });
  panelMocks.client = null;
});

describe("resolveAntigravityAccountSelection", () => {
  const managedA = pinProfile({
    profileId: "ag-cli-a",
    label: "Work CLI",
    kind: "managed",
    enabled: true,
    authStatus: "authenticated",
    aliases: [],
    personNotice: null,
    terminalOnThisComputer: false,
    otherNames: [],
  });
  const managedTerminalMatched = pinProfile({
    profileId: "ag-cli-terminal",
    label: "Matched CLI",
    kind: "managed",
    enabled: true,
    authStatus: "authenticated",
    aliases: [],
    personNotice: null,
    terminalOnThisComputer: true,
    otherNames: [],
  });
  const ambient = pinProfile({
    profileId: "ambient",
    label: "Terminal",
    kind: "ambient",
    enabled: true,
    authStatus: "authenticated",
    aliases: [],
    personNotice: null,
    terminalOnThisComputer: false,
    otherNames: [],
  });

  it("picks the first managed profile (or terminalOnThisComputer match) when no ambient row exists and selectedProfileId is null", () => {
    const managedB = pinProfile({
      profileId: "ag-cli-b",
      label: "Personal CLI",
      kind: "managed",
      enabled: true,
      authStatus: "authenticated",
      aliases: [],
      personNotice: null,
      terminalOnThisComputer: false,
      otherNames: [],
    });

    const firstSelected = resolveAntigravityAccountSelection({
      profiles: [managedA, managedB],
      removedProfiles: [],
      selectedProfileId: null,
    });
    expect(firstSelected.account).toEqual({
      kind: "managed",
      profileId: "ag-cli-a",
    });
    expect(firstSelected.isTerminalSharedScope).toBe(false);

    const terminalMatch = resolveAntigravityAccountSelection({
      profiles: [managedA, managedTerminalMatched],
      removedProfiles: [],
      selectedProfileId: null,
    });
    expect(terminalMatch.account).toEqual({
      kind: "managed",
      profileId: "ag-cli-terminal",
    });
    expect(terminalMatch.isTerminalSharedScope).toBe(true);

    const ambientAlongsideManaged = resolveAntigravityAccountSelection({
      profiles: [managedA, ambient],
      removedProfiles: [],
      selectedProfileId: null,
    });
    expect(ambientAlongsideManaged.account).toEqual({ kind: "terminal" });
    expect(ambientAlongsideManaged.selectedProfile).toEqual(ambient);
    expect(ambientAlongsideManaged.isTerminalSharedScope).toBe(true);
  });

  it("picks Terminal when only Terminal exists", () => {
    const selected = resolveAntigravityAccountSelection({
      profiles: [ambient],
      removedProfiles: [],
      selectedProfileId: null,
    });
    expect(selected.account).toEqual({ kind: "terminal" });
    expect(selected.selectedProfile).toEqual(ambient);
    expect(selected.isTerminalSharedScope).toBe(true);
  });

  it("never falls through to Terminal when selectedProfileId is removed/unknown or when profiles is empty", () => {
    const removedResult = resolveAntigravityAccountSelection({
      profiles: [managedA, ambient],
      removedProfiles: [
        removedEntry({
          providerId: "antigravity",
          profileId: "ag-deleted",
          aliases: [],
        }),
      ],
      selectedProfileId: "ag-deleted",
    });
    expect(removedResult).toEqual({
      pin: { kind: "removed" },
      selectedProfile: null,
      account: null,
      isTerminalSharedScope: false,
    });

    const unknownResult = resolveAntigravityAccountSelection({
      profiles: [ambient],
      removedProfiles: [],
      selectedProfileId: "ag-missing",
    });
    expect(unknownResult).toEqual({
      pin: { kind: "unknown" },
      selectedProfile: null,
      account: null,
      isTerminalSharedScope: false,
    });

    const emptyResult = resolveAntigravityAccountSelection({
      profiles: [],
      removedProfiles: [],
      selectedProfileId: null,
    });
    expect(emptyResult).toEqual({
      pin: { kind: "terminal" },
      selectedProfile: null,
      account: null,
      isTerminalSharedScope: false,
    });
  });
});

describe("providersNativeQueryKeys Antigravity account isolation", () => {
  it("isolates MCP, Plugins, PluginIcon, and Skills keys by account selector", () => {
    const terminal = { kind: "terminal" as const };
    const managed1 = { kind: "managed" as const, profileId: "ag-1" };
    const managed2 = { kind: "managed" as const, profileId: "ag-2" };

    expect(
      providersNativeQueryKeys.mcpList(HOST_ID, {
        providerId: "antigravity",
        scope: "global",
        workspaceRoot: null,
        account: terminal,
      }),
    ).not.toEqual(
      providersNativeQueryKeys.mcpList(HOST_ID, {
        providerId: "antigravity",
        scope: "global",
        workspaceRoot: null,
        account: managed1,
      }),
    );

    expect(
      providersNativeQueryKeys.pluginsList(HOST_ID, {
        providerId: "antigravity",
        scope: "global",
        workspaceRoot: null,
        account: managed1,
      }),
    ).not.toEqual(
      providersNativeQueryKeys.pluginsList(HOST_ID, {
        providerId: "antigravity",
        scope: "global",
        workspaceRoot: null,
        account: managed2,
      }),
    );

    expect(
      providersNativeQueryKeys.pluginIcon(HOST_ID, {
        providerId: "antigravity",
        scope: "global",
        workspaceRoot: null,
        account: terminal,
        pluginId: "plug",
        theme: "light",
        version: "1.0.0",
      }),
    ).not.toEqual(
      providersNativeQueryKeys.pluginIcon(HOST_ID, {
        providerId: "antigravity",
        scope: "global",
        workspaceRoot: null,
        account: managed1,
        pluginId: "plug",
        theme: "light",
        version: "1.0.0",
      }),
    );

    expect(
      providersNativeQueryKeys.skillsList(HOST_ID, {
        providerId: "antigravity",
        scope: "global",
        workspaceRoot: null,
        account: terminal,
      }),
    ).not.toEqual(
      providersNativeQueryKeys.skillsList(HOST_ID, {
        providerId: "antigravity",
        scope: "global",
        workspaceRoot: null,
        account: managed1,
      }),
    );
  });
});

describe("<ProvidersSettingsPanel /> and Antigravity account tabs", () => {
  const managedProfile = pinProfile({
    profileId: "ag-cli",
    label: "Work Antigravity",
    kind: "managed",
    enabled: true,
    authStatus: "authenticated",
    aliases: [],
    personNotice: null,
    terminalOnThisComputer: false,
    otherNames: [],
  });
  const ambientProfile = pinProfile({
    profileId: "ambient",
    label: "Terminal",
    kind: "ambient",
    enabled: true,
    authStatus: "authenticated",
    aliases: [],
    personNotice: null,
    terminalOnThisComputer: false,
    otherNames: [],
  });

  it("shows MCP, Plugins, and Skills tabs when host meets 10.16/1.6 and hides them below 10.16", async () => {
    const provider = antigravityProviderState([managedProfile, ambientProfile]);

    const { queryClient, runnerHost } = setupLivePanelHost({
      listVersion: { major: 10, minor: 16 },
      mutateVersion: { major: 1, minor: 6 },
      handlers: {
        "providers.list": () => ({
          providers: [provider],
          native: null,
        }),
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <TooltipProvider>
            <ProvidersSettingsPanel />
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("tab", { name: "MCP" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Plugins" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Skills" })).toBeTruthy();

    cleanup();
    resetNegotiatedManifests();

    const downgraded = setupLivePanelHost({
      listVersion: { major: 10, minor: 15 },
      mutateVersion: { major: 1, minor: 6 },
      handlers: {
        "providers.list": () => ({
          providers: [provider],
          native: null,
        }),
      },
    });

    render(
      <QueryClientProvider client={downgraded.queryClient}>
        <RunnerHostProvider runnerHost={downgraded.runnerHost}>
          <TooltipProvider>
            <ProvidersSettingsPanel />
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByRole("tab", { name: "CLI and arguments" }),
    ).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "MCP" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Plugins" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Skills" })).toBeNull();
  });

  it("switches native.account on queries & account on mutations via AntigravityAccountScopeBar and discloses Terminal shared ~/.gemini scope", async () => {
    const provider = antigravityProviderState([managedProfile, ambientProfile]);
    const listNativeQueries: unknown[] = [];
    const mutateRequests: RequestOfMethod<
      HostRpcRegistry,
      "providers.nativeMutate"
    >[] = [];

    const { queryClient, runnerHost } = setupLivePanelHost({
      listVersion: { major: 10, minor: 16 },
      mutateVersion: { major: 1, minor: 6 },
      handlers: {
        "providers.list": (req) => {
          if (req.native !== null) {
            listNativeQueries.push(req.native);
            if (req.native.kind === "mcp") {
              const nativeAccount: unknown = Object.hasOwn(
                req.native,
                "account",
              )
                ? Reflect.get(req.native, "account")
                : null;
              const isTerminal =
                nativeAccount !== null &&
                typeof nativeAccount === "object" &&
                Reflect.get(nativeAccount, "kind") === "terminal";
              return {
                providers: [provider],
                native: {
                  ok: true,
                  kind: "mcp",
                  servers: [
                    {
                      name: isTerminal ? "term_srv" : "managed_srv",
                      enabled: true,
                      transport: {
                        type: "stdio",
                        command: "npx",
                        env: null,
                      },
                      status: "connected",
                      statusSource: "probe",
                      statusDetail: null,
                      tools: [],
                      discoveryPending: false,
                      instructions: null,
                      configOnly: false,
                      stdioDegraded: false,
                    },
                  ],
                },
              };
            }
          }
          return { providers: [provider], native: null };
        },
        "providers.nativeMutate": (req) => {
          mutateRequests.push(req);
          return {
            result: {
              ok: true,
              kind: "mcp",
              servers: [
                {
                  name: "term_srv",
                  enabled: false,
                  transport: { type: "stdio", command: "npx", env: null },
                  status: "disconnected",
                  statusSource: "probe",
                  statusDetail: null,
                  tools: [],
                  discoveryPending: false,
                  instructions: null,
                  configOnly: false,
                  stdioDegraded: false,
                },
              ],
            },
          };
        },
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <TooltipProvider>
            <ProvidersSettingsPanel />
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    const mcpTab = await screen.findByRole("tab", { name: "MCP" });
    fireEvent.mouseDown(mcpTab);

    expect(await screen.findByText("managed_srv")).toBeTruthy();
    expect(
      screen.queryByTestId("antigravity-terminal-shared-scope-notice"),
    ).toBeNull();
    expect(listNativeQueries[0]).toMatchObject({
      kind: "mcp",
      providerId: "antigravity",
      account: { kind: "managed", profileId: "ag-cli" },
    });

    const scopeBar = screen.getByTestId("antigravity-account-scope-bar");
    // Add is held for the reason the Profiles tab gives.
    const addRow = within(scopeBar).getByText("Add a profile");
    expect(tooltipTextNear(addRow)).toBe(
      "Antigravity does not support browser sign-in. Authenticate with its own CLI.",
    );
    const terminalOption = within(scopeBar).getByText(/Local sign-in on/i);
    fireEvent.click(terminalOption);

    expect(await screen.findByText("term_srv")).toBeTruthy();
    expect(
      screen.getByTestId("antigravity-terminal-shared-scope-notice")
        .textContent,
    ).toContain(ANTIGRAVITY_TERMINAL_SHARED_SCOPE_NOTICE);
    expect(listNativeQueries.at(-1)).toMatchObject({
      kind: "mcp",
      providerId: "antigravity",
      account: { kind: "terminal" },
    });

    const toggleBtn = screen.getByRole("switch", { name: "Disable term_srv" });
    fireEvent.click(toggleBtn);

    await waitFor(() => {
      expect(mutateRequests).toHaveLength(1);
    });
    expect(mutateRequests[0]).toMatchObject({
      providerId: "antigravity",
      account: { kind: "terminal" },
      mutation: {
        kind: "mcp",
        mutation: { action: "toggleServer", name: "term_srv", enabled: false },
      },
    });
  });

  it("renders readOnly skills notice and hides authoring controls for server-runtime accounts", async () => {
    const provider = antigravityProviderState([ambientProfile]);
    const { queryClient, runnerHost } = setupLivePanelHost({
      listVersion: { major: 10, minor: 16 },
      mutateVersion: { major: 1, minor: 6 },
      handlers: {
        "providers.list": (req) => ({
          providers: [provider],
          native:
            req.native?.kind === "skills"
              ? {
                  ok: true,
                  kind: "skills",
                  skills: [
                    {
                      name: "legacy-server-skill",
                      description: "Read-only skill",
                      path: "/tmp/ag/config/skills/legacy-server-skill",
                      source: "provider",
                    },
                  ],
                  readOnly: true,
                }
              : null,
        }),
        "workspace.readFile": (req) => ({
          workspacePath: req.workspacePath,
          filePath: req.filePath,
          content:
            "---\nname: legacy-server-skill\ndescription: Read-only skill\n---\n\n# Legacy body\n",
          truncated: false,
          error: null,
        }),
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <TooltipProvider>
            <ProviderSkillsTab
              state={provider}
              accountContext={{
                state: provider,
                removedProfiles: [],
                selectedProfileId: null,
                onSelectedProfileIdChange: () => undefined,
                onAddProfile: null,
                canAddProfile: false,
                addProfileDisabledReason: null,
                profileEnablementAvailable: false,
                profileEnablementPending: () => false,
                onSetProfileEnabled: () => undefined,
                computerName: null,
              }}
            />
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByTestId("antigravity-server-skills-read-only-notice"),
    ).toBeTruthy();
    expect(await screen.findByText("legacy-server-skill")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /add skill/i })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /delete legacy-server-skill/i }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /edit legacy-server-skill/i }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /^Open legacy-server-skill/ }),
    );
    const detail = await screen.findByRole("dialog");
    expect(await within(detail).findAllByText("Legacy body")).not.toEqual([]);
    expect(within(detail).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(
      within(detail).queryByRole("button", { name: "Delete skill from disk…" }),
    ).toBeNull();
  });

  /** Renders the local sign-in's Skills tab over a host listing `skills`, read-only as `answer` says. */
  function renderSkillsTabAnswering(
    answer: () => Promise<boolean> | boolean,
    skills: readonly ProviderSkill[],
    handlers: MockHandlerMap<HostRpcRegistry>,
  ) {
    const provider = antigravityProviderState([ambientProfile]);
    const host = setupLivePanelHost({
      listVersion: { major: 10, minor: 16 },
      mutateVersion: { major: 1, minor: 6 },
      handlers: {
        "providers.list": async (req) => ({
          providers: [provider],
          native:
            req.native?.kind === "skills"
              ? {
                  ok: true,
                  kind: "skills",
                  skills: [...skills],
                  readOnly: await answer(),
                }
              : null,
        }),
        ...handlers,
      },
    });
    render(
      <QueryClientProvider client={host.queryClient}>
        <RunnerHostProvider runnerHost={host.runnerHost}>
          <TooltipProvider>
            <ProviderSkillsTab
              state={provider}
              accountContext={{
                state: provider,
                removedProfiles: [],
                selectedProfileId: null,
                onSelectedProfileIdChange: () => undefined,
                onAddProfile: null,
                canAddProfile: false,
                addProfileDisabledReason: null,
                profileEnablementAvailable: false,
                profileEnablementPending: () => false,
                onSetProfileEnabled: () => undefined,
                computerName: null,
              }}
            />
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );
    return host;
  }

  it("offers no skill writes while the account's list is pending, and none once it answers read-only", async () => {
    const answer = Promise.withResolvers<boolean>();
    const { messenger } = renderSkillsTabAnswering(
      () => answer.promise,
      [],
      {},
    );

    await waitFor(() =>
      expect(
        messenger.calls.some(
          (call) =>
            call.method === "providers.list" &&
            JSON.stringify(call.params).includes('"skills"'),
        ),
      ).toBe(true),
    );
    expect(screen.queryByRole("button", { name: /add skill/i })).toBeNull();

    answer.resolve(true);
    expect(
      await screen.findByTestId("antigravity-server-skills-read-only-notice"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /add skill/i })).toBeNull();
  });

  it("an open composer sends nothing once the account turns read-only", async () => {
    let readOnly = false;
    const { messenger, queryClient } = renderSkillsTabAnswering(
      () => readOnly,
      [],
      {},
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Add skill/ }));
    fireEvent.click(
      screen.getByRole("button", { name: "or write one from scratch" }),
    );
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "late-skill" },
    });
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Written before the account turned read-only." },
    });

    readOnly = true;
    await queryClient.refetchQueries();
    await screen.findByTestId("antigravity-server-skills-read-only-notice");
    fireEvent.click(screen.getByRole("button", { name: "Create skill" }));

    expect(
      await within(screen.getByRole("dialog")).findByText(
        /its skills are read-only here/u,
      ),
    ).toBeTruthy();
    expect(
      messenger.calls.filter(
        (call) => call.method === "providers.nativeMutate",
      ),
    ).toEqual([]);
  });

  it("an open Remove confirmation removes nothing once the account turns read-only", async () => {
    let readOnly = false;
    const { messenger, queryClient } = renderSkillsTabAnswering(
      () => readOnly,
      [
        {
          name: "late-skill",
          description: "Listed while the account could be written.",
          path: "/tmp/ag/config/skills/late-skill",
          source: "provider",
        },
      ],
      {},
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /^Open late-skill/ }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Delete skill from disk…",
      }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "Delete late-skill from disk?",
    });

    readOnly = true;
    await queryClient.refetchQueries();
    await screen.findByTestId("antigravity-server-skills-read-only-notice");
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Delete skill" }),
    );

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Delete late-skill from disk?" }),
      ).toBeNull();
    });
    expect(
      await within(screen.getByRole("dialog")).findByText(
        /its skills are read-only here/u,
      ),
    ).toBeTruthy();
    expect(
      messenger.calls.filter(
        (call) => call.method === "providers.nativeMutate",
      ),
    ).toEqual([]);
  });

  it("an import that turns into an install after its inspect sends nothing once the account turns read-only", async () => {
    let readOnly = false;
    const inspect = Promise.withResolvers<NativeMutationResult>();
    let mutations = 0;
    const { messenger, queryClient } = renderSkillsTabAnswering(
      () => readOnly,
      [],
      {
        // The inspect waits on the test; anything after it lands at once.
        "providers.nativeMutate": async () => {
          mutations += 1;
          return mutations === 1
            ? { result: await inspect.promise }
            : { result: { ok: true, kind: "skills", skills: [] } };
        },
      },
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Add skill/ }));
    const composer = screen.getByRole("dialog");
    fireEvent.change(within(composer).getByLabelText("Skill source"), {
      target: { value: "owner/repo" },
    });
    fireEvent.click(
      within(composer).getByRole("button", { name: "Add skill" }),
    );
    const mutateCalls = () =>
      messenger.calls.filter(
        (call) => call.method === "providers.nativeMutate",
      );
    await waitFor(() => expect(mutateCalls()).toHaveLength(1));

    readOnly = true;
    await queryClient.refetchQueries();
    await screen.findByTestId("antigravity-server-skills-read-only-notice");
    // One uninstalled candidate: the composer installs it on its own.
    inspect.resolve({
      ok: true,
      kind: "skillsInspect",
      token: "inspect-token",
      commitSha: "abc123",
      candidates: [
        {
          name: "late-skill",
          description: null,
          relPath: "late-skill",
          installed: false,
        },
      ],
    });

    expect(
      await within(composer).findByText(/its skills are read-only here/u),
    ).toBeTruthy();
    expect(mutateCalls()).toHaveLength(1);
  });

  it("renders blocking MCP upgrade notice and hides Add MCP server for server-runtime accounts", async () => {
    const provider = antigravityProviderState([ambientProfile]);
    const { queryClient, runnerHost } = setupLivePanelHost({
      listVersion: { major: 10, minor: 16 },
      mutateVersion: { major: 1, minor: 6 },
      handlers: {
        "providers.list": (req) => ({
          providers: [provider],
          native:
            req.native?.kind === "mcp"
              ? {
                  ok: true,
                  kind: "mcp",
                  servers: [],
                  notices: [
                    {
                      id: "antigravity-server-runtime-mcp",
                      tone: "info",
                      text: ANTIGRAVITY_SERVER_RUNTIME_MCP_GUIDANCE,
                      blocking: true,
                      remedy: null,
                    },
                  ],
                }
              : null,
        }),
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <TooltipProvider>
            <ProviderMcpTab
              providerId="antigravity"
              capabilities={ANTIGRAVITY_MCP_CAPS}
              providerLabel="Antigravity"
              cliBinaryResolved
              accountContext={{
                state: provider,
                removedProfiles: [],
                selectedProfileId: null,
                onSelectedProfileIdChange: () => undefined,
                onAddProfile: null,
                canAddProfile: false,
                addProfileDisabledReason: null,
                profileEnablementAvailable: false,
                profileEnablementPending: () => false,
                onSetProfileEnabled: () => undefined,
                computerName: null,
              }}
            />
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText(ANTIGRAVITY_SERVER_RUNTIME_MCP_GUIDANCE),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /add mcp server/i }),
    ).toBeNull();
  });

  it("renders empty and unselected messages safely without falling back to Terminal in AntigravityAccountScopeBar", () => {
    const provider = antigravityProviderState([ambientProfile]);
    const { queryClient, runnerHost } = setupLivePanelHost({
      listVersion: { major: 10, minor: 16 },
      mutateVersion: { major: 1, minor: 6 },
      handlers: {
        "providers.list": () => ({
          providers: [provider],
          native: null,
        }),
      },
    });

    const selectionEmpty = resolveAntigravityAccountSelection({
      profiles: [],
      removedProfiles: [],
      selectedProfileId: null,
    });
    const ctx = {
      state: antigravityProviderState([]),
      selectedProfileId: null,
      removedProfiles: [],
      onSelectedProfileIdChange: () => undefined,
      onAddProfile: null,
      canAddProfile: false,
      addProfileDisabledReason: null,
      profileEnablementAvailable: false,
      profileEnablementPending: () => false,
      onSetProfileEnabled: () => undefined,
      computerName: null,
    };

    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <TooltipProvider>
            <AntigravityAccountScopeBar
              context={ctx}
              selection={selectionEmpty}
              surfaceLabel="plugins"
              listOnly={false}
            />
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    expect(
      screen.getByText(
        "No accounts are available on this host to configure plugins.",
      ),
    ).toBeTruthy();

    cleanup();

    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <TooltipProvider>
            <ProviderPluginsTab
              state={provider}
              accountContext={{
                ...ctx,
                state: provider,
                removedProfiles: [],
                selectedProfileId: "removed-id",
              }}
            />
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );
    expect(
      screen.getByText(
        "Select an active account above to view or edit its plugins.",
      ),
    ).toBeTruthy();
  });

  it("rejects Antigravity native mutations pre-send with HostMethodVersionUnsatisfiedError when providers.nativeMutate < 1.6", async () => {
    let mutateWireCalls = 0;
    const { queryClient, runnerHost } = setupLivePanelHost({
      listVersion: { major: 10, minor: 16 },
      mutateVersion: { major: 1, minor: 5 },
      handlers: {
        "providers.nativeMutate": () => {
          mutateWireCalls += 1;
          return { result: { ok: true, kind: "mcp", servers: [] } };
        },
      },
    });

    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          {children}
        </RunnerHostProvider>
      </QueryClientProvider>
    );

    const mcpHook = renderHook(() => useProvidersMcpMutate(null, null), {
      wrapper,
    });
    await act(async () => {
      await expect(
        mcpHook.result.current.mutateAsync({
          providerId: "antigravity",
          scope: "global",
          workspaceRoot: null,
          account: { kind: "managed", profileId: "ag-cli" },
          mutation: { action: "remove", name: "docs" },
          suppressToast: true,
        }),
      ).rejects.toThrow(HostMethodVersionUnsatisfiedError);
    });

    const pluginsHook = renderHook(() => useProvidersPluginsMutate(), {
      wrapper,
    });
    await act(async () => {
      await expect(
        pluginsHook.result.current.mutateAsync({
          providerId: "antigravity",
          environmentId: null,
          scope: "global",
          workspaceRoot: null,
          account: { kind: "terminal" },
          mutation: { action: "setEnabled", id: "acme", enabled: false },
          suppressToast: true,
        }),
      ).rejects.toThrow(HostMethodVersionUnsatisfiedError);
    });

    const skillsHook = renderHook(() => useProvidersSkillsMutate(), {
      wrapper,
    });
    let caughtSkillsError: unknown = null;
    await act(async () => {
      try {
        await skillsHook.result.current.mutateAsync({
          providerId: "antigravity",
          scope: "global",
          workspaceRoot: null,
          account: { kind: "managed", profileId: "ag-cli" },
          environmentId: null,
          mutation: {
            action: "create",
            name: "s1",
            description: "desc",
            body: "# body",
            providerScoped: true,
          },
          suppressToast: true,
        });
      } catch (error) {
        caughtSkillsError = error;
      }
    });
    expect(caughtSkillsError).toBeInstanceOf(HostMethodVersionUnsatisfiedError);
    if (caughtSkillsError instanceof HostMethodVersionUnsatisfiedError) {
      expect(caughtSkillsError.requirement).toEqual(
        ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION,
      );
    }
    expect(ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION.version).toEqual({
      major: 10,
      minor: 16,
    });
    expect(mutateWireCalls).toBe(0);
  });

  it("renders file-drop Add from source affordance and dispatches account-scoped add, setEnabled, and remove mutations on <ProviderPluginsTab />", async () => {
    const provider = antigravityProviderState([managedProfile, ambientProfile]);
    const mutateRequests: RequestOfMethod<
      HostRpcRegistry,
      "providers.nativeMutate"
    >[] = [];
    const { queryClient, runnerHost } = setupLivePanelHost({
      listVersion: { major: 10, minor: 16 },
      mutateVersion: { major: 1, minor: 6 },
      handlers: {
        "providers.list": (req) => ({
          providers: [provider],
          native:
            req.native?.kind === "plugins"
              ? {
                  ok: true,
                  kind: "plugins",
                  plugins: [
                    {
                      id: "acme-plugin",
                      name: "acme-plugin",
                      displayName: "Acme Plugin",
                      version: "1.0.0",
                      description: "Installed plugin",
                      enabled: true,
                      source: "antigravity",
                      readOnly: false,
                      hasIcon: false,
                      hasDarkIcon: false,
                    },
                  ],
                }
              : null,
        }),
        "providers.nativeMutate": (req) => {
          mutateRequests.push(req);
          if (
            req.mutation.kind === "plugins" &&
            req.mutation.mutation.action === "remove"
          ) {
            return { result: { ok: true, kind: "plugins", plugins: [] } };
          }
          const toggledOff =
            req.mutation.kind === "plugins" &&
            req.mutation.mutation.action === "setEnabled"
              ? !req.mutation.mutation.enabled
              : false;
          return {
            result: {
              ok: true,
              kind: "plugins",
              plugins: [
                {
                  id: "acme-plugin",
                  name: "acme-plugin",
                  displayName: "Acme Plugin",
                  version: "1.0.0",
                  description: "Installed plugin",
                  enabled: !toggledOff,
                  source: "antigravity",
                  readOnly: false,
                  hasIcon: false,
                  hasDarkIcon: false,
                },
              ],
            },
          };
        },
      },
    });

    const accountContext = {
      state: provider,
      removedProfiles: [],
      selectedProfileId: "ag-cli",
      onSelectedProfileIdChange: () => undefined,
      onAddProfile: null,
      canAddProfile: false,
      addProfileDisabledReason: null,
      profileEnablementAvailable: false,
      profileEnablementPending: () => false,
      onSetProfileEnabled: () => undefined,
      computerName: null,
    };

    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <TooltipProvider>
            <ProviderPluginsTab
              state={provider}
              accountContext={accountContext}
            />
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Acme Plugin")).toBeTruthy();

    const addButton = screen.getByRole("button", { name: /add from source/i });
    fireEvent.click(addButton);

    const sourceInput = screen.getByLabelText(/source/i);
    fireEvent.change(sourceInput, { target: { value: "/tmp/my-ag-plugin" } });
    fireEvent.click(screen.getByRole("button", { name: /^install$/i }));

    await waitFor(() => {
      expect(mutateRequests).toHaveLength(1);
    });
    expect(mutateRequests[0]).toMatchObject({
      providerId: "antigravity",
      account: { kind: "managed", profileId: "ag-cli" },
      mutation: {
        kind: "plugins",
        scope: "global",
        workspaceRoot: null,
        mutation: { action: "add", source: "/tmp/my-ag-plugin" },
      },
    });

    fireEvent.click(
      screen.getByRole("switch", { name: "Disable acme-plugin" }),
    );
    await waitFor(() => {
      expect(mutateRequests).toHaveLength(2);
    });
    expect(mutateRequests[1]).toMatchObject({
      providerId: "antigravity",
      account: { kind: "managed", profileId: "ag-cli" },
      mutation: {
        kind: "plugins",
        scope: "global",
        workspaceRoot: null,
        mutation: { action: "setEnabled", id: "acme-plugin", enabled: false },
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Remove acme-plugin" }));
    const confirmRemove = await screen.findByRole("button", {
      name: "Remove plugin",
    });
    fireEvent.click(confirmRemove);

    await waitFor(() => {
      expect(mutateRequests).toHaveLength(3);
    });
    expect(mutateRequests[2]).toMatchObject({
      providerId: "antigravity",
      account: { kind: "managed", profileId: "ag-cli" },
      mutation: {
        kind: "plugins",
        scope: "global",
        workspaceRoot: null,
        mutation: { action: "remove", id: "acme-plugin" },
      },
    });
  });

  describe("a dialog opened for one account, when the tab re-resolves to another", () => {
    const secondManagedProfile = pinProfile({
      profileId: "ag-two",
      label: "Second Antigravity",
      kind: "managed",
      enabled: true,
      authStatus: "authenticated",
      aliases: [],
      personNotice: null,
      terminalOnThisComputer: false,
      otherNames: [],
    });
    // No pin resolves to the first profile; a refresh that drops it
    // re-resolves the same tab to the second.
    const both = antigravityProviderState([
      managedProfile,
      secondManagedProfile,
    ]);
    const secondOnly = antigravityProviderState([secondManagedProfile]);

    function accountContextFor(state: ProviderCliState) {
      return {
        state,
        selectedProfileId: null,
        removedProfiles: [],
        onSelectedProfileIdChange: () => undefined,
        onAddProfile: null,
        canAddProfile: false,
        addProfileDisabledReason: null,
        profileEnablementAvailable: false,
        profileEnablementPending: () => false,
        onSetProfileEnabled: () => undefined,
        computerName: null,
      };
    }

    function liveHost(
      native: (kind: string) => NativeListResultV1016 | null,
      mutateRequests: RequestOfMethod<
        HostRpcRegistry,
        "providers.nativeMutate"
      >[],
      mutateResult: NativeMutationResult,
    ) {
      return setupLivePanelHost({
        listVersion: { major: 10, minor: 16 },
        mutateVersion: { major: 1, minor: 6 },
        handlers: {
          "providers.list": (req) => ({
            providers: [both],
            native: req.native === null ? null : native(req.native.kind),
          }),
          "providers.nativeMutate": (req) => {
            mutateRequests.push(req);
            return { result: mutateResult };
          },
        },
      });
    }

    it("closes the MCP Remove and Add dialogs, and removes nothing; with the account unchanged, Remove reaches it", async () => {
      const mutateRequests: RequestOfMethod<
        HostRpcRegistry,
        "providers.nativeMutate"
      >[] = [];
      const { queryClient, runnerHost } = liveHost(
        (kind) =>
          kind === "mcp"
            ? {
                ok: true,
                kind: "mcp",
                servers: [
                  {
                    name: "shared_srv",
                    enabled: true,
                    transport: { type: "stdio", command: "npx", env: null },
                    status: "connected",
                    statusSource: "probe",
                    statusDetail: null,
                    tools: [],
                    discoveryPending: false,
                    instructions: null,
                    configOnly: false,
                    stdioDegraded: false,
                  },
                ],
              }
            : null,
        mutateRequests,
        { ok: true, kind: "mcp", servers: [] },
      );
      const view = (state: ProviderCliState) => (
        <QueryClientProvider client={queryClient}>
          <RunnerHostProvider runnerHost={runnerHost}>
            <TooltipProvider>
              <ProviderMcpTab
                providerId="antigravity"
                capabilities={ANTIGRAVITY_MCP_CAPS}
                providerLabel="Antigravity"
                cliBinaryResolved
                accountContext={accountContextFor(state)}
              />
            </TooltipProvider>
          </RunnerHostProvider>
        </QueryClientProvider>
      );
      const { rerender } = render(view(both));

      fireEvent.click(
        await screen.findByRole("button", { name: "Delete shared_srv" }),
      );
      expect(await screen.findByText("Remove MCP server")).toBeTruthy();
      rerender(view(secondOnly));
      await waitFor(() => {
        expect(screen.queryByText("Remove MCP server")).toBeNull();
      });

      fireEvent.click(
        (await screen.findAllByRole("button", { name: /add mcp server/i }))[0],
      );
      expect(await screen.findByRole("dialog")).toBeTruthy();
      rerender(view(both));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(mutateRequests).toEqual([]);

      fireEvent.click(
        await screen.findByRole("button", { name: "Delete shared_srv" }),
      );
      fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
      await waitFor(() => {
        expect(mutateRequests).toHaveLength(1);
      });
      expect(mutateRequests[0]).toMatchObject({
        account: { kind: "managed", profileId: "ag-cli" },
        mutation: {
          kind: "mcp",
          mutation: { action: "remove", name: "shared_srv" },
        },
      });
    });

    it("closes an MCP remedy confirmation even when the other account offers the same remedy", async () => {
      const remedy = {
        id: "trust-workspace",
        label: "Trust this folder",
        confirmation: "Antigravity will run this folder's MCP servers.",
      };
      const mutateRequests: RequestOfMethod<
        HostRpcRegistry,
        "providers.nativeMutate"
      >[] = [];
      const { queryClient, runnerHost } = liveHost(
        (kind) =>
          kind === "mcp"
            ? {
                ok: true,
                kind: "mcp",
                servers: [
                  {
                    name: "shared_srv",
                    enabled: true,
                    transport: { type: "stdio", command: "npx", env: null },
                    status: "connected",
                    statusSource: "probe",
                    statusDetail: null,
                    tools: [],
                    discoveryPending: false,
                    instructions: null,
                    configOnly: false,
                    stdioDegraded: false,
                    remedy,
                  },
                ],
              }
            : null,
        mutateRequests,
        { ok: true, kind: "mcp", servers: [] },
      );
      const view = (state: ProviderCliState) => (
        <QueryClientProvider client={queryClient}>
          <RunnerHostProvider runnerHost={runnerHost}>
            <TooltipProvider>
              <ProviderMcpTab
                providerId="antigravity"
                capabilities={{
                  ...ANTIGRAVITY_MCP_CAPS,
                  actionScopes: {
                    ...ANTIGRAVITY_MCP_CAPS.actionScopes,
                    applyRemedy: ["global"],
                  },
                }}
                providerLabel="Antigravity"
                cliBinaryResolved
                accountContext={accountContextFor(state)}
              />
            </TooltipProvider>
          </RunnerHostProvider>
        </QueryClientProvider>
      );
      // The second account's list is read first, so it is already cached
      // and offers the same remedy the moment the tab re-resolves to it.
      const { rerender } = render(view(secondOnly));
      await screen.findByRole("button", {
        name: `${remedy.label} shared_srv`,
      });
      rerender(view(both));
      await waitFor(() => {
        expect(queryClient.isFetching()).toBe(0);
      });

      fireEvent.click(
        await screen.findByRole("button", {
          name: `${remedy.label} shared_srv`,
        }),
      );
      expect(await screen.findByText(remedy.confirmation)).toBeTruthy();
      rerender(view(secondOnly));
      expect(
        screen.getByRole("button", { name: `${remedy.label} shared_srv` }),
      ).toBeTruthy();
      expect(screen.queryByText(remedy.confirmation)).toBeNull();
      expect(mutateRequests).toEqual([]);
    });

    it("closes the plugin Remove confirmation and the Add panel, and sends nothing to the other account", async () => {
      const mutateRequests: RequestOfMethod<
        HostRpcRegistry,
        "providers.nativeMutate"
      >[] = [];
      const { queryClient, runnerHost } = liveHost(
        (kind) =>
          kind === "plugins"
            ? {
                ok: true,
                kind: "plugins",
                plugins: [
                  {
                    id: "acme-plugin",
                    name: "acme-plugin",
                    displayName: "Acme Plugin",
                    version: "1.0.0",
                    description: "Installed plugin",
                    enabled: true,
                    source: "antigravity",
                    readOnly: false,
                    hasIcon: false,
                    hasDarkIcon: false,
                  },
                ],
              }
            : null,
        mutateRequests,
        { ok: true, kind: "plugins", plugins: [] },
      );
      const view = (state: ProviderCliState) => (
        <QueryClientProvider client={queryClient}>
          <RunnerHostProvider runnerHost={runnerHost}>
            <TooltipProvider>
              <ProviderPluginsTab
                state={state}
                accountContext={accountContextFor(state)}
              />
            </TooltipProvider>
          </RunnerHostProvider>
        </QueryClientProvider>
      );
      const { rerender } = render(view(both));

      fireEvent.click(
        await screen.findByRole("button", { name: "Remove acme-plugin" }),
      );
      expect(
        await screen.findByRole("dialog", {
          name: "Remove “acme-plugin” from Antigravity?",
        }),
      ).toBeTruthy();
      rerender(view(secondOnly));
      await waitFor(() => {
        expect(
          screen.queryByRole("dialog", {
            name: "Remove “acme-plugin” from Antigravity?",
          }),
        ).toBeNull();
      });

      fireEvent.click(
        await screen.findByRole("button", { name: /add from source/i }),
      );
      expect(screen.getByLabelText(/source/i)).toBeTruthy();
      rerender(view(both));
      await waitFor(() => {
        expect(screen.queryByLabelText(/source/i)).toBeNull();
      });
      expect(mutateRequests).toEqual([]);
    });

    it("closes an open skill and the composer, so neither writes to the other account", async () => {
      const { queryClient, runnerHost } = liveHost(
        (kind) =>
          kind === "skills"
            ? {
                ok: true,
                kind: "skills",
                skills: [
                  {
                    name: "shared-skill",
                    description: "Shared name skill",
                    path: "/tmp/ag/config/skills/shared-skill",
                    source: "provider",
                  },
                ],
              }
            : null,
        [],
        { ok: true, kind: "skills", skills: [] },
      );
      const view = (state: ProviderCliState) => (
        <QueryClientProvider client={queryClient}>
          <RunnerHostProvider runnerHost={runnerHost}>
            <TooltipProvider>
              <ProviderSkillsTab
                state={state}
                accountContext={accountContextFor(state)}
              />
            </TooltipProvider>
          </RunnerHostProvider>
        </QueryClientProvider>
      );
      const { rerender } = render(view(both));

      fireEvent.click(
        await screen.findByRole("button", { name: /^Open shared-skill/ }),
      );
      expect(await screen.findByRole("dialog")).toBeTruthy();
      rerender(view(secondOnly));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });

      fireEvent.click(
        (await screen.findAllByRole("button", { name: /add skill/i }))[0],
      );
      expect(await screen.findByRole("dialog")).toBeTruthy();
      rerender(view(both));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
    });

    it("installs nothing for an import whose inspect answers after the tab re-resolves to the other account", async () => {
      const inspect = Promise.withResolvers<NativeMutationResult>();
      const mutateRequests: RequestOfMethod<
        HostRpcRegistry,
        "providers.nativeMutate"
      >[] = [];
      const { queryClient, runnerHost } = setupLivePanelHost({
        listVersion: { major: 10, minor: 16 },
        mutateVersion: { major: 1, minor: 6 },
        handlers: {
          "providers.list": (req) => ({
            providers: [both],
            native:
              req.native?.kind === "skills"
                ? { ok: true, kind: "skills", skills: [] }
                : null,
          }),
          // The inspect waits on the test; an install would land at once.
          "providers.nativeMutate": async (req) => {
            mutateRequests.push(req);
            return mutateRequests.length === 1
              ? { result: await inspect.promise }
              : { result: { ok: true, kind: "skills", skills: [] } };
          },
        },
      });
      const view = (state: ProviderCliState) => (
        <QueryClientProvider client={queryClient}>
          <RunnerHostProvider runnerHost={runnerHost}>
            <TooltipProvider>
              <ProviderSkillsTab
                state={state}
                accountContext={accountContextFor(state)}
              />
            </TooltipProvider>
          </RunnerHostProvider>
        </QueryClientProvider>
      );
      const { rerender } = render(view(both));

      fireEvent.click(
        (await screen.findAllByRole("button", { name: /^Add skill/ }))[0],
      );
      const composer = screen.getByRole("dialog");
      fireEvent.change(within(composer).getByLabelText("Skill source"), {
        target: { value: "owner/repo" },
      });
      fireEvent.click(
        within(composer).getByRole("button", { name: "Add skill" }),
      );
      await waitFor(() => expect(mutateRequests).toHaveLength(1));

      rerender(view(secondOnly));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      // One uninstalled candidate: the composer would install it on its own.
      inspect.resolve({
        ok: true,
        kind: "skillsInspect",
        token: "inspect-token",
        commitSha: "abc123",
        candidates: [
          {
            name: "late-skill",
            description: null,
            relPath: "late-skill",
            installed: false,
          },
        ],
      });

      // An install the continuation sent would hold a mutation open until it
      // is recorded.
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(mutateRequests).toHaveLength(1);
    });
  });

  it("hides PersonalEntryMark and AddToPersonalButton on Antigravity MCP and Skills rows under a ready PersonalPageContext and never locks or forwards colliding names", async () => {
    panelMocks.hostRunsEnvironments = true;
    panelMocks.served = {
      environmentId: "env_me",
      name: "Personal",
      team: false,
    };
    const provider = antigravityProviderState([managedProfile, ambientProfile]);
    const mutateRequests: RequestOfMethod<
      HostRpcRegistry,
      "providers.nativeMutate"
    >[] = [];
    const { client, queryClient, runnerHost } = setupLivePanelHost({
      listVersion: { major: 10, minor: 16 },
      mutateVersion: { major: 1, minor: 6 },
      handlers: {
        "providers.list": (req) => {
          if (req.native?.kind === "mcp") {
            return {
              providers: [provider],
              native: {
                ok: true,
                kind: "mcp",
                servers: [
                  {
                    name: "shared_srv",
                    enabled: true,
                    transport: { type: "stdio", command: "npx", env: null },
                    status: "connected",
                    statusSource: "probe",
                    statusDetail: null,
                    tools: [],
                    discoveryPending: false,
                    instructions: null,
                    configOnly: false,
                    stdioDegraded: false,
                  },
                  {
                    name: "local_only_srv",
                    enabled: true,
                    transport: { type: "stdio", command: "uvx", env: null },
                    status: "connected",
                    statusSource: "probe",
                    statusDetail: null,
                    tools: [],
                    discoveryPending: false,
                    instructions: null,
                    configOnly: false,
                    stdioDegraded: false,
                  },
                ],
              },
            };
          }
          if (req.native?.kind === "skills") {
            return {
              providers: [provider],
              native: {
                ok: true,
                kind: "skills",
                skills: [
                  {
                    name: "shared-skill",
                    description: "Shared name skill",
                    path: "/tmp/ag/config/skills/shared-skill",
                    source: "provider",
                  },
                  {
                    name: "local-skill",
                    description: "Local provider skill",
                    path: "/tmp/ag/config/skills/local-skill",
                    source: "provider",
                  },
                ],
              },
            };
          }
          return { providers: [provider], native: null };
        },
        "workspace.readFile": (req) => ({
          workspacePath: req.workspacePath,
          filePath: req.filePath,
          content:
            "---\nname: shared-skill\ndescription: Shared name skill\n---\n\n# Shared\n",
          truncated: false,
          error: null,
        }),
        "providers.nativeMutate": (req) => {
          mutateRequests.push(req);
          return {
            result: {
              ok: true,
              kind: "mcp",
              servers: [
                {
                  name: "shared_srv",
                  enabled: false,
                  transport: { type: "stdio", command: "npx", env: null },
                  status: "disconnected",
                  statusSource: "probe",
                  statusDetail: null,
                  tools: [],
                  discoveryPending: false,
                  instructions: null,
                  configOnly: false,
                  stdioDegraded: false,
                },
                {
                  name: "local_only_srv",
                  enabled: true,
                  transport: { type: "stdio", command: "uvx", env: null },
                  status: "connected",
                  statusSource: "probe",
                  statusDetail: null,
                  tools: [],
                  discoveryPending: false,
                  instructions: null,
                  configOnly: false,
                  stdioDegraded: false,
                },
              ],
            },
          };
        },
      },
    });

    const personalStatus = environmentStatusFixture({
      items: [
        itemStatusFixture({
          kind: "mcp_server",
          key: "shared_srv",
          appliedAs: { entryKind: "mcp", name: "shared_srv" },
        }),
        itemStatusFixture({
          kind: "skill",
          key: "shared-skill",
          appliedAs: { entryKind: "skills", name: "shared-skill" },
        }),
      ],
    });
    const personalValue = {
      section: "providers" as const,
      pick: PERSONAL_PICK,
      state: { kind: "ready" as const, status: personalStatus },
      hostName: "dev-box",
      hostId: HOST_ID,
      client,
      notices: NO_NOTICES,
    };
    const accountContext = {
      state: provider,
      removedProfiles: [],
      selectedProfileId: "ag-cli",
      onSelectedProfileIdChange: () => undefined,
      onAddProfile: null,
      canAddProfile: false,
      addProfileDisabledReason: null,
      profileEnablementAvailable: false,
      profileEnablementPending: () => false,
      onSetProfileEnabled: () => undefined,
      computerName: null,
    };

    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <TooltipProvider>
            <PersonalPageContext.Provider value={personalValue}>
              <ProviderMcpTab
                providerId="antigravity"
                capabilities={ANTIGRAVITY_MCP_CAPS}
                providerLabel="Antigravity"
                cliBinaryResolved
                accountContext={accountContext}
              />
            </PersonalPageContext.Provider>
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("shared_srv")).toBeTruthy();
    expect(await screen.findByText("local_only_srv")).toBeTruthy();
    expect(screen.queryByTestId("personal-entry-mark")).toBeNull();
    expect(screen.queryByTestId("local-entry-mark")).toBeNull();
    expect(screen.queryByTestId("add-to-personal")).toBeNull();
    expect(screen.queryByText(PERSONAL_ENTRY_LOCKED_TEXT)).toBeNull();

    const sharedSwitch = screen.getByRole("switch", {
      name: "Disable shared_srv",
    }) as HTMLButtonElement;
    expect(sharedSwitch.disabled).toBe(false);
    fireEvent.click(sharedSwitch);

    await waitFor(() => {
      expect(mutateRequests).toHaveLength(1);
    });
    expect(mutateRequests[0]?.mutation.kind).toBe("mcp");
    expect(
      mutateRequests.some((req) => req.mutation.kind === "promoteToPersonal"),
    ).toBe(false);

    cleanup();

    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <TooltipProvider>
            <PersonalPageContext.Provider value={personalValue}>
              <ProviderSkillsTab
                state={provider}
                accountContext={accountContext}
              />
            </PersonalPageContext.Provider>
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("shared-skill")).toBeTruthy();
    expect(await screen.findByText("local-skill")).toBeTruthy();
    expect(screen.queryByTestId("personal-entry-mark")).toBeNull();
    expect(screen.queryByTestId("local-entry-mark")).toBeNull();
    expect(screen.queryByTestId("add-to-personal")).toBeNull();
    expect(screen.queryByText(PERSONAL_ENTRY_LOCKED_TEXT)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^Open shared-skill/ }));
    const editButton = (await screen.findByRole("button", {
      name: "Edit",
    })) as HTMLButtonElement;
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.queryByText(PERSONAL_ENTRY_LOCKED_TEXT)).toBeNull();
    expect(editButton.disabled).toBe(false);

    const removeButton = screen.getByRole("button", {
      name: "Delete skill from disk…",
    }) as HTMLButtonElement;
    expect(removeButton.disabled).toBe(false);
    fireEvent.click(removeButton);

    expect(
      await screen.findByRole("dialog", {
        name: "Delete shared-skill from disk?",
      }),
    ).toBeTruthy();
    expect(
      await screen.findByText(/Delete “shared-skill” from disk\?/),
    ).toBeTruthy();
    expect(screen.queryByText(PERSONAL_ENTRY_LOCKED_TEXT)).toBeNull();
    expect(screen.queryByText(personalRemoveText("shared-skill"))).toBeNull();
    expect(screen.queryByText(/from every provider on every host/i)).toBeNull();
  });
});
