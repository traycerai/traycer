import type { ChosenSignIn } from "@/lib/auth/auth-service";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { ReactNode } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import {
  PROVIDER_DISPLAY_NAMES,
  PROVIDER_PROFILE_ACCENT_COLORS,
  type ProviderProfileAccentColor,
  type ProviderAuth,
  type ProviderCliCandidate,
  type ProviderCliState,
  type ProviderMutationCliStateV21,
  type ProviderProfile,
  type ProviderSelection,
} from "@traycer/protocol/host/provider-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-ids";
import { DEFAULT_PROVIDER_NATIVE_CAPABILITIES } from "@traycer/protocol/host/provider-native-schemas";
import {
  pinProfile,
  removedEntry,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import type { ProviderNativeCapabilities } from "@traycer/protocol/host/provider-native-schemas";
import {
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  MockHandlerMap,
  MockHostMessenger,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  ProfileRecordColorClient,
  ProfileRecordEnablementResult,
} from "@traycer-clients/shared/host-client/provider-profile-enablement";
import type { EnvironmentHostReadResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { agentGuiListHarnessesV91 } from "@traycer/protocol/host/agent/gui/contracts";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import { providersListQueryKey } from "@/lib/query-keys/providers-query-keys";
import { HOST_RESTARTING_FATAL_CODE } from "@traycer/protocol/framework/ws-protocol";
import {
  PROVIDER_SETTINGS_UNREADABLE_COPY,
  PROVIDER_SETTINGS_UNREADABLE_MESSAGE_PREFIX,
} from "@/lib/providers/provider-settings-unreadable-error";
import { HOST_UNSUPPORTED_MESSAGE } from "@/lib/host-error-toast";
import type { HostScopeStatus } from "@/components/settings/host-scope/host-scope-status";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { PersonalPageContext } from "@/components/settings/personal/personal-page-context";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import { PortalConcealmentProvider } from "@/components/ui/portal-concealment-context";
import {
  act,
  cleanup,
  fireEvent,
  queries,
  render as rtlRender,
  screen,
  waitFor,
  waitForElementToBeRemoved,
  within,
  type BoundFunctions,
  type RenderResult,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { EnvironmentWriteTarget } from "@traycer-clients/shared/environment/expected-host";
import {
  ABANDONED_SAVE_MESSAGE,
  abandonedSaveError,
  saveTransportFailure,
} from "@/lib/environment/__tests__/settings-save-failure-fixtures";

function render(ui: ReactNode): RenderResult {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return rtlRender(ui, {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

function PendingAwaitLoginMutation(props: {
  readonly hostId: string;
}): ReactNode {
  const mutation = useMutation<void, Error, void, { readonly hostId: string }>({
    mutationKey: providersMutationKeys.awaitLogin(),
    mutationFn: () => new Promise<void>(() => undefined),
    onMutate: () => ({ hostId: props.hostId }),
  });
  return (
    <button type="button" onClick={() => mutation.mutate()}>
      Start pending await login
    </button>
  );
}

// Radix Tabs activates on mouseDown (not click). Helper keeps assertions short.
function selectTab(name: string): void {
  fireEvent.mouseDown(screen.getByRole("tab", { name }));
}

type StartLoginVariables = {
  readonly providerId: ProviderCliState["providerId"];
  readonly profileId: string | null;
  readonly createProfile: {
    readonly label: string;
    readonly shareSkillsAndPlugins: boolean;
  } | null;
};
type StartLoginData = {
  readonly url: string;
  readonly started: boolean;
  readonly profileId: string | null;
};
type StartLoginOptions = {
  readonly onSuccess: (data: StartLoginData) => void;
  readonly onError: () => void;
};
type StartLoginMutate = (
  variables: StartLoginVariables,
  options: StartLoginOptions,
) => void;

// Mirrors `AwaitLoginVariables` (`use-providers-await-login-mutation.ts`): the
// wire request plus the attempt's own `AbortSignal`.
type AwaitLoginVariables = {
  readonly request: {
    readonly providerId: ProviderCliState["providerId"];
    readonly profileId: string | null;
  };
  readonly signal: AbortSignal;
  readonly readsProfileOutcome: boolean;
};
type AwaitLoginOptions = {
  readonly onSuccess: (data: unknown) => void;
  readonly onError: () => void;
};
type AwaitLoginMutate = (
  variables: AwaitLoginVariables,
  options: AwaitLoginOptions,
) => void;

type SubmitLoginCodeRequest = {
  readonly providerId: ProviderCliState["providerId"];
  readonly profileId: string | null;
  readonly code: string;
};
type SubmitLoginCodeVariables = Omit<SubmitLoginCodeRequest, "code">;
type SetEnvOverrideRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.setEnvOverride"
>;
type SetEnvOverrideVariables = Omit<SetEnvOverrideRequest, "value">;
type SubmitLoginCodeOptions = {
  readonly onSuccess: (data: {
    readonly outcome: "accepted" | "noActiveLogin";
  }) => void;
  readonly onError: () => void;
};
type SubmitLoginCodeMutate = (
  variables: SubmitLoginCodeRequest,
  options: SubmitLoginCodeOptions,
) => void;

function submitLoginCodeRequestMatches(
  actual: SubmitLoginCodeRequest,
  expected: SubmitLoginCodeRequest,
): boolean {
  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected).sort();
  return (
    actualKeys.length === expectedKeys.length &&
    actualKeys.every((key, index) => key === expectedKeys[index]) &&
    actual.providerId === expected.providerId &&
    actual.profileId === expected.profileId &&
    actual.code === expected.code
  );
}

type RenameProfileVariables = {
  readonly providerId: ProviderCliState["providerId"];
  readonly profileId: string;
  readonly label: string;
};
type MutationSuccessOptions = {
  readonly onSuccess: () => void;
};
type RenameProfileMutate = (
  variables: RenameProfileVariables,
  options: MutationSuccessOptions,
) => void;

type RemoveProfileVariables = {
  readonly providerId: ProviderCliState["providerId"];
  readonly profileId: string;
};
type RemoveProfileMutate = (
  variables: RemoveProfileVariables,
  options: MutationSuccessOptions,
) => void;
type RecolorProfileVariables = {
  readonly providerId: ProviderCliState["providerId"];
  readonly profileId: string;
  readonly accentColor: ProviderProfileAccentColor;
};
type RecolorProfileMutate = (
  variables: RecolorProfileVariables,
  options: MutationSuccessOptions,
) => void;

// `providers.setEnabled@2.2`'s request shape - typing this mock's calls lets
// tests read `.mock.calls[0]` without an unsafe `any` destructure.
type SetEnabledVariables = RequestOfMethod<
  HostRpcRegistry,
  "providers.setEnabled"
>;
type SetEnabledMutate = (variables: SetEnabledVariables) => void;
type SetProfileRecordEnabled = (
  target: EnvironmentWriteTarget,
  harnessId: string,
  request: { readonly profileId: string; readonly enabled: boolean },
  callerSignal: AbortSignal | null,
) => Promise<ProfileRecordEnablementResult>;

type CancelLoginVariables = RequestOfMethod<
  HostRpcRegistry,
  "providers.cancelLogin"
>;

const providersChangedMock = vi.hoisted(
  (): {
    hostId: string;
    onChanged: ((providerId: ProviderId) => void) | null;
  } => ({
    hostId: "host-panel-notification",
    onChanged: null,
  }),
);

const providersChangedStreamStub = vi.hoisted((): { readonly stub: true } => ({
  stub: true,
}));

vi.mock(
  "@traycer-clients/shared/host-transport/providers-changed-stream-client",
  () => ({
    ProvidersChangedStreamClient: class {
      constructor(options: {
        readonly onChanged: (providerId: ProviderId) => void;
      }) {
        providersChangedMock.onChanged = options.onChanged;
      }

      close(): void {}
    },
  }),
);

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => providersChangedStreamStub,
  useStreamMethodSupport: () => "supported",
  useStreamHostId: () => providersChangedMock.hostId,
}));

// The providers stream opens one subscription per computer the window reads,
// each on that computer's own stream binding; this harness has no host
// runtime to build one, so each computer gets the stub stream above.
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: (hostId: string | null) => ({
    wsStreamClient: providersChangedStreamStub,
    hostId,
    retain: null,
  }),
}));

// The `providers.list` envelope as this harness serves it. The flag is the
// `providers.list@10.5` key a sandbox host sets; every other host omits it.
interface ProvidersListEnvelope {
  providers: ResponseOfMethod<HostRpcRegistry, "providers.list">["providers"];
  removedProfiles?: ReadonlyArray<{
    readonly providerId: string;
    readonly profileId: string;
    readonly aliases: readonly string[];
  }>;
}

const providerMocks = vi.hoisted(() => {
  const initialList: ProvidersListEnvelope = { providers: [] };
  return {
    listResult: {
      data: initialList,
      isPending: false,
      isError: false,
      isFetching: false,
      error: undefined as
        | HostRpcError
        | { message: string; code: string }
        | undefined,
      refetch: vi.fn(() => Promise.resolve({})),
    },
    /** Renders of the Providers list read, which is what sends `providers.list`. */
    listReads: 0,
    liveList: false,
    liveClient: null as HostClient<HostRpcRegistry> | null,
    useRealProfileEnablementMutation: false,
    realStartLogin: false,
    signInRecordingService: {
      recordSignInRequest: vi.fn(() => Promise.resolve({ kind: "failed" })),
    },
    setSelectionMutate: vi.fn(),
    addCustomPathMutate: vi.fn(),
    removeCustomPathMutate: vi.fn(),
    setEnabledMutate: vi.fn<SetEnabledMutate>(),
    setProfileEnabledMutate: vi.fn(),
    setProfileRecordEnabled: vi.fn<SetProfileRecordEnabled>(() =>
      Promise.resolve({ kind: "ok" }),
    ),
    setProfileRecordColor: vi.fn<
      ProfileRecordColorClient["setProfileRecordColor"]
    >(() => Promise.resolve({ kind: "ok" })),
    refreshProfileStatusMutate: vi.fn(() => Promise.resolve()),
    setApiKeyMutate: vi.fn(),
    clearApiKeyMutate: vi.fn(),
    setEnvOverrideMutate: vi.fn(),
    setEnvOverrideVariables:
      vi.fn<(variables: SetEnvOverrideVariables) => void>(),
    deleteEnvOverrideMutate: vi.fn(),
    startLoginMutate: vi.fn<StartLoginMutate>(),
    awaitLoginMutate: vi.fn<AwaitLoginMutate>(),
    cancelLoginMutate: vi.fn(),
    cancelLoginPending: false,
    submitLoginCodeMutate: vi.fn<SubmitLoginCodeMutate>(),
    submitLoginCodeVariables:
      vi.fn<(variables: SubmitLoginCodeVariables) => void>(),
    submitLoginCodeReset: vi.fn(),
    submitLoginCodePending: false,
    submitLoginCodeSuccess: false,
    submitLoginCodeData: undefined as
      | { readonly outcome: "accepted" | "noActiveLogin" }
      | undefined,
    submitLoginCodeError: null as Error | null,
    touchLoginMutate: vi.fn(),
    touchLoginReset: vi.fn(),
    renameProfileMutate: vi.fn<RenameProfileMutate>(),
    renameProfilePending: false,
    renameProfileError: null as Error | null,
    recolorProfileMutate: vi.fn<RecolorProfileMutate>(),
    recolorProfileError: null as Error | null,
    removeProfileMutate: vi.fn<RemoveProfileMutate>(),
    refreshProviders: vi.fn(() => Promise.resolve()),
    /** Host id each Refresh RESOLVED, which is the wrong-host bug's signature. */
    refreshedHostIds: [] as string[],
    /** The app-wide binding. Null unless a test opts into a distinct ambient. */
    accountBinding: null as {
      hostClient: HostClient<HostRpcRegistry>;
      auth: {
        setProfileRecordEnabled: SetProfileRecordEnabled;
        chosenSignIn: () => ChosenSignIn;
        getIdentityGeneration: () => number;
        onVoiceCallStandingChange: () => { dispose: () => void };
        signInCurrent: (chosen: ChosenSignIn) => boolean;
        isIdentityCurrent: (generation: number) => boolean;
        environmentCloud: () => Pick<EnvironmentCloud, "onOriginSignIn">;
      };
    } | null,
    ambientBinding: null as {
      hostClient: { getActiveHostId: () => string };
    } | null,
    refreshUsageLimits: vi.fn(() => Promise.resolve()),
    openLink: vi.fn(),
    probeUsageGate: false,
  };
});

// The optional "Reset provider settings" capability. `unsupportedMethods` is
// what a host that predates `providers.settingsFile.*` would not advertise;
// the status hook and reset mutation are stubbed at their module seams. The
// reset hooks' own behavior - the request, toast, and refetch - is held by
// `provider-settings-reset-action.test.tsx`.
type ResetSettingsFileMutate = (
  variables: Record<string, never>,
  options: { readonly onSettled: () => void },
) => void;

type ResetProviderSettingsMutate = (
  variables: { readonly providerId: string },
  options: { readonly onSettled: () => void },
) => void;

const settingsFileMocks = vi.hoisted(() => ({
  unsupportedMethods: new Set<string>(),
  statusData: undefined as
    | {
        readonly unreadable: boolean;
        readonly unreadableProviderIds: readonly string[];
      }
    | undefined,
  /** The `enabled` argument of every `useProvidersSettingsFileStatus` call. */
  statusEnabledArgs: [] as boolean[],
  resetMutate: vi.fn<ResetSettingsFileMutate>(),
  resetProviderMutate: vi.fn<ResetProviderSettingsMutate>(),
}));

vi.mock("@/hooks/providers/use-providers-settings-file-status-query", () => ({
  useProvidersSettingsFileStatus: (enabled: boolean) => {
    settingsFileMocks.statusEnabledArgs.push(enabled);
    return { data: enabled ? settingsFileMocks.statusData : undefined };
  },
}));

vi.mock("@/hooks/providers/use-providers-settings-file-reset-mutation", () => ({
  useProvidersSettingsFileReset: () => ({
    mutate: settingsFileMocks.resetMutate,
    isPending: false,
  }),
}));

vi.mock(
  "@/hooks/providers/use-providers-settings-file-reset-provider-mutation",
  () => ({
    useProvidersSettingsFileResetProvider: () => ({
      mutate: settingsFileMocks.resetProviderMutate,
      isPending: false,
    }),
  }),
);

// The auto-judge row the panel now renders reaches TanStack Query for the
// harness catalog and the set-judge mutation. The row is not what any test
// here asserts, so the catalog is stubbed at its query seam.
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQuery: () => ({ data: undefined, isPending: false }),
}));

// Refresh controls use the stubbed count, while sign-in retention needs the
// real mutation-context reader from this module.
vi.mock("@/hooks/use-mutation-state-of", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/use-mutation-state-of")>();
  return { ...actual, useIsMutatingOf: () => 0 };
});

// The provider's Limits pick reads the watched host's usage through the layout
// editor's own scope, which this suite does not stand up, so it is a marker
// here: what is held is WHERE the page mounts it. Which providers it offers a
// pick for is held by `provider-usage-limits-section.test.tsx`, and the pick
// itself by `provider-limits-choose.test.tsx`.
vi.mock("@/components/settings/panels/provider-usage-limits-section", () => ({
  ProviderUsageLimitsSection: (props: { readonly providerId: string }) => (
    <div
      data-testid="provider-usage-limits"
      data-provider-id={props.providerId}
    />
  ),
}));

vi.mock("@/hooks/providers/use-providers-set-auto-judge-mutation", () => ({
  useProvidersSetAutoJudge: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock(
  "@/hooks/providers/use-providers-set-native-subagents-mutation",
  () => ({
    useProvidersSetNativeSubagents: () => ({
      mutate: vi.fn(),
      isPending: false,
    }),
  }),
);

vi.mock(
  "@/hooks/providers/use-providers-list-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/providers/use-providers-list-query")
      >();
    return {
      ...actual,
      useProvidersList: (activity: {
        readonly enabled: boolean;
        readonly subscribed: boolean;
      }) => {
        providerMocks.listReads += 1;
        return providerMocks.liveList
          ? actual.useProvidersList(activity)
          : providerMocks.listResult;
      },
    };
  },
);

vi.mock("@/hooks/providers/use-providers-plugins-list-query", () => ({
  useProvidersPluginsList: () => ({
    data: { plugins: [] },
    isPending: false,
    isLoading: false,
    isError: false,
    error: null,
  }),
}));

vi.mock("@/hooks/providers/use-providers-plugins-mutate-mutation", () => ({
  useProvidersPluginsMutate: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
}));

// The MCP tab is owned elsewhere; mock its hooks so panel tests stay isolated.
vi.mock("@/hooks/providers/use-providers-mcp-list-query", () => ({
  useProvidersMcpList: () => ({
    data: { servers: [] },
    isPending: false,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

vi.mock("@/hooks/providers/use-providers-mcp-mutate-mutation", () => ({
  useProvidersMcpMutate: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useProvidersMcpApplyRemedy: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

vi.mock("@/hooks/providers/use-providers-mcp-discover-mutation", () => ({
  useProvidersMcpDiscover: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

vi.mock("@/hooks/providers/use-providers-mcp-auth-mutation", () => ({
  useProvidersMcpAuth: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

// The candidates table's failed-pack arm reaches `providers.ensurePack`, which
// goes through TanStack Query. Mocked here alongside the other provider
// mutations so this panel test stays focused on its provider controls.
// `AddProviderProfileDialog` also reaches this through the login flow, which
// calls `mutateAsync` before a retried start - see the `*ForClient` variant.
vi.mock("@/hooks/providers/use-providers-ensure-pack-mutation", () => {
  const useProvidersEnsurePack = () => ({
    mutate: () => {},
    mutateAsync: () => Promise.resolve({}),
    isPending: false,
  });
  return {
    useProvidersEnsurePack,
    useProvidersEnsurePackForClient: useProvidersEnsurePack,
  };
});

// Same reason: the MCP tab's scope picker reads the host's worktree listing,
// which is a real TanStack query. This panel suite is about the tab shell, not
// worktree rows, so it reports none.
vi.mock("@/hooks/worktree/use-worktree-list-by-workspace-paths-query", () => ({
  useWorktreeListByWorkspacePathsForClient: () => ({
    data: { workspaces: [] },
    isPending: false,
  }),
}));

vi.mock("@/hooks/providers/use-providers-set-selection-mutation", () => ({
  useProvidersSetSelection: () => ({
    mutate: providerMocks.setSelectionMutate,
    isPending: false,
  }),
}));

vi.mock("@/hooks/providers/use-providers-add-custom-path-mutation", () => ({
  useProvidersAddCustomPath: () => ({
    mutate: providerMocks.addCustomPathMutate,
    isPending: false,
  }),
}));

vi.mock("@/hooks/providers/use-providers-remove-custom-path-mutation", () => ({
  useProvidersRemoveCustomPath: () => ({
    mutate: providerMocks.removeCustomPathMutate,
    isPending: false,
  }),
}));

vi.mock("@/hooks/providers/use-providers-set-enabled-mutation", () => ({
  useProvidersSetEnabled: () => ({
    mutate: providerMocks.setEnabledMutate,
    isPending: false,
  }),
}));

vi.mock(
  "@/hooks/providers/use-providers-set-profile-enabled-mutation",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/providers/use-providers-set-profile-enabled-mutation")
      >();
    return {
      useProvidersSetProfileEnabledForClient: (
        client: HostClient<HostRpcRegistry> | null,
        providerId: string | null,
      ) => {
        const mutation = actual.useProvidersSetProfileEnabledForClient(
          client,
          providerId,
          undefined,
        );
        return providerMocks.useRealProfileEnablementMutation
          ? mutation
          : {
              mutate: providerMocks.setProfileEnabledMutate,
              isPending: false,
            };
      },
      useProviderProfileEnablementPending: () => () => false,
      useProviderProfileSwitchHeld: () => () => false,
    };
  },
);

vi.mock(
  "@/hooks/providers/use-providers-refresh-profile-status-mutation",
  () => ({
    useProvidersRefreshProfileStatusForClient: () => ({
      mutateAsync: providerMocks.refreshProfileStatusMutate,
      isPending: false,
    }),
  }),
);

vi.mock("@/hooks/providers/use-providers-set-api-key-mutation", () => ({
  useProvidersSetApiKey: () => ({
    mutate: providerMocks.setApiKeyMutate,
    isPending: false,
  }),
}));

vi.mock("@/hooks/providers/use-providers-clear-api-key-mutation", () => ({
  useProvidersClearApiKey: () => ({
    mutate: providerMocks.clearApiKeyMutate,
    isPending: false,
  }),
}));

vi.mock("@/hooks/providers/use-providers-set-env-override-mutation", () => ({
  useProvidersSetEnvOverride: (
    readValue: () => string | null,
    clearValueInput: () => void,
  ) => ({
    mutate: (variables: SetEnvOverrideVariables) => {
      providerMocks.setEnvOverrideVariables(variables);
      providerMocks.setEnvOverrideMutate({ ...variables, value: readValue() });
      clearValueInput();
    },
    mutateAsync: (variables: SetEnvOverrideVariables) => {
      providerMocks.setEnvOverrideVariables(variables);
      providerMocks.setEnvOverrideMutate({ ...variables, value: readValue() });
      clearValueInput();
      return Promise.resolve();
    },
    isPending: false,
  }),
}));

vi.mock("@/hooks/providers/use-providers-delete-env-override-mutation", () => ({
  useProvidersDeleteEnvOverride: () => ({
    mutate: providerMocks.deleteEnvOverrideMutate,
    isPending: false,
  }),
}));

// Both the plain and `*ForClient` names are exported: the inline profile
// re-auth panel calls the plain hooks (host-runtime-context-
// scoped), while `AddProviderProfileDialog` calls the
// `*ForClient` variants with an explicit client (also Settings' own host in
// this tree - see the `@/lib/host` mock below). Both resolve to the same
// recorded mock so assertions don't care which path fired.
vi.mock(
  "@/hooks/providers/use-providers-start-login-mutation",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/providers/use-providers-start-login-mutation")
      >();
    // The login flow starts through `mutateAsync` (its promise settles even
    // where StrictMode detached the observer); this adapts it onto the
    // recorded `(variables, { onSuccess, onError })` fake every test drives.
    const mockedMutation = () => ({
      mutateAsync: (variables: StartLoginVariables) =>
        new Promise<StartLoginData>((resolve, reject) => {
          providerMocks.startLoginMutate(variables, {
            onSuccess: resolve,
            onError: reject,
          });
        }),
      isPending: false,
      error: null,
    });
    const useProvidersStartLogin = (
      admitDispatch: Parameters<typeof actual.useProvidersStartLogin>[0],
    ) => {
      const realMutation = actual.useProvidersStartLogin(admitDispatch);
      return providerMocks.realStartLogin ? realMutation : mockedMutation();
    };
    const useProvidersStartLoginForClient = (
      client: HostClient<HostRpcRegistry> | null,
      admitDispatch: Parameters<
        typeof actual.useProvidersStartLoginForClient
      >[1],
    ) => {
      const realMutation = actual.useProvidersStartLoginForClient(
        client,
        admitDispatch,
      );
      return providerMocks.realStartLogin ? realMutation : mockedMutation();
    };
    return { useProvidersStartLogin, useProvidersStartLoginForClient };
  },
);

vi.mock(
  "@/hooks/providers/use-providers-await-login-mutation",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/providers/use-providers-await-login-mutation")
      >();
    const useProvidersAwaitLogin = () => ({
      mutate: providerMocks.awaitLoginMutate,
      isPending: false,
      error: null,
    });
    return {
      ...actual,
      useHostScopedProvidersAwaitLogin: () => {
        const liveMutation = actual.useHostScopedProvidersAwaitLogin(undefined);
        const mockedMutation = useProvidersAwaitLogin();
        return providerMocks.liveList ? liveMutation : mockedMutation;
      },
      useProvidersAwaitLoginForClient: (args: {
        readonly client: HostClient<HostRpcRegistry> | null;
        readonly getCacheHostId: () => string | null;
      }) => {
        const liveMutation = actual.useProvidersAwaitLoginForClient(args);
        const mockedMutation = useProvidersAwaitLogin();
        return providerMocks.liveList ? liveMutation : mockedMutation;
      },
      useProvidersDestinationAwaitLoginForClient: (
        args: {
          readonly client: HostClient<HostRpcRegistry> | null;
          readonly getCacheHostId: () => string | null;
        },
        targeted: boolean,
      ) => {
        const liveMutation = actual.useProvidersDestinationAwaitLoginForClient(
          args,
          targeted,
        );
        const mockedMutation = useProvidersAwaitLogin();
        return providerMocks.liveList ? liveMutation : mockedMutation;
      },
    };
  },
);

vi.mock("@/hooks/providers/use-providers-cancel-login-mutation", () => {
  const useProvidersCancelLogin = () => ({
    mutate: providerMocks.cancelLoginMutate,
    mutateAsync: (variables: CancelLoginVariables) => {
      providerMocks.cancelLoginMutate(variables);
      return Promise.resolve({ cancelled: true });
    },
    isPending: providerMocks.cancelLoginPending,
  });
  return {
    useProvidersCancelLogin,
    useProvidersCancelLoginForClient: useProvidersCancelLogin,
  };
});

vi.mock("@/hooks/providers/use-providers-submit-login-code-mutation", () => {
  const useProvidersSubmitLoginCode = (
    readCode: () => string,
    clearCodeInput: () => void,
  ) => ({
    mutate: (
      variables: SubmitLoginCodeVariables,
      options: SubmitLoginCodeOptions,
    ) => {
      providerMocks.submitLoginCodeVariables(variables);
      providerMocks.submitLoginCodeMutate(
        { ...variables, code: readCode() },
        options,
      );
      clearCodeInput();
    },
    isPending: providerMocks.submitLoginCodePending,
    isSuccess: providerMocks.submitLoginCodeSuccess,
    data: providerMocks.submitLoginCodeData,
    error: providerMocks.submitLoginCodeError,
    reset: providerMocks.submitLoginCodeReset,
  });
  const useProvidersSubmitLoginCodeForClient = (
    client: unknown,
    readCode: () => string,
    clearCodeInput: () => void,
  ) => {
    void client;
    return useProvidersSubmitLoginCode(readCode, clearCodeInput);
  };
  return {
    useProvidersSubmitLoginCode,
    useProvidersSubmitLoginCodeForClient,
  };
});

vi.mock("@/hooks/providers/use-providers-touch-login-mutation", () => {
  const useProvidersTouchLogin = () => ({
    mutate: providerMocks.touchLoginMutate,
    isPending: false,
    error: null,
    reset: providerMocks.touchLoginReset,
  });
  return {
    useProvidersTouchLogin,
    useProvidersTouchLoginForClient: useProvidersTouchLogin,
  };
});

vi.mock("@/hooks/providers/use-rename-provider-profile-mutation", () => {
  const useRenameProviderProfile = () => ({
    mutate: providerMocks.renameProfileMutate,
    isPending: providerMocks.renameProfilePending,
    error: providerMocks.renameProfileError,
  });
  return {
    useRenameProviderProfile,
    useRenameProviderProfileForClient: useRenameProviderProfile,
  };
});

vi.mock("@/hooks/providers/use-recolor-provider-profile-mutation", () => {
  const useRecolorProviderProfile = () => ({
    mutate: providerMocks.recolorProfileMutate,
    isPending: false,
    error: providerMocks.recolorProfileError,
  });
  return {
    useRecolorProviderProfile,
    useRecolorProviderProfileForClient: useRecolorProviderProfile,
  };
});

vi.mock("@/hooks/providers/use-remove-provider-profile-mutation", () => {
  const useRemoveProviderProfile = () => ({
    mutate: providerMocks.removeProfileMutate,
    isPending: false,
    error: null,
  });
  return {
    useRemoveProviderProfile,
    useRemoveProviderProfileForClient: useRemoveProviderProfile,
  };
});

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  // `ProviderDetail` resolves the add-profile dialog's host scope via
  // `useHostClient()` directly (Settings always targets the selected/default
  // host, never a tab) - this harness has no real `<HostRuntimeProvider>`, so
  // stub it the same way every other provider hook here is stubbed.
  return {
    ...actual,
    useHostClient: () => providerMocks.liveClient,
  };
});

vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-supports-method")
    >();
  return {
    ...actual,
    useHostSupportsMethod: (_hostId: string | null, method: string) =>
      !settingsFileMocks.unsupportedMethods.has(method),
  };
});

vi.mock("@/hooks/providers/use-providers-detect-version-query", () => ({
  useProvidersDetectVersion: () => ({
    isFetching: false,
    data: undefined,
  }),
}));

// NOTE: this is the SECOND `vi.mock` for this module in this file (see the
// stub near the top) and the one that wins, so it is the shape the suite
// actually runs against.
//
// `supportedPermissionModes` is stated rather than omitted because the panel
// derives the Permissions TAB from it now, and the real row schema defaults the
// field to every mode - a row without it is a shape the host cannot send.
//
// It includes `auto`, which is what makes this suite's "every supported
// section" case true. That matches the stance the file already takes one mock
// up: `useHostSupportsMethod` is stubbed `() => true` for every method, so this
// is a host with everything, now expressed in the catalog because that is where
// the tab's answer comes from.
//
// Held in a `vi.hoisted` holder, per-test mutable, so the Permissions-tab
// visibility tests can swap the catalog's `supportedPermissionModes` (or drop
// the catalog to `undefined` for "still loading") without a third `vi.mock`
// racing this one - mirrors `providersUpdatedAt` in
// `provider-auto-judge-section.test.tsx`.
interface CatalogHarnessFixture {
  readonly id: string;
  readonly modes: ReadonlyArray<string>;
  readonly supportedPermissionModes: ReadonlyArray<string>;
}
const DEFAULT_CATALOG_HARNESSES: ReadonlyArray<CatalogHarnessFixture> = [
  {
    id: "claude",
    modes: ["gui", "tui"],
    supportedPermissionModes: [
      "supervised",
      "auto_accept_edits",
      "auto",
      "full_access",
    ],
  },
  {
    id: "codex",
    modes: ["gui", "tui"],
    supportedPermissionModes: [
      "supervised",
      "auto_accept_edits",
      "auto",
      "full_access",
    ],
  },
];
const guiHarnessesCatalogMock = vi.hoisted(() => ({
  data: undefined as
    | { harnesses: ReadonlyArray<CatalogHarnessFixture> }
    | undefined,
}));
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQuery: () => ({ data: guiHarnessesCatalogMock.data }),
}));

vi.mock("@/hooks/providers/use-refresh-providers", async () => {
  const { useContext } = await import("react");
  const { HostRuntimeContext } = await import("@/lib/host/runtime");
  return {
    // Resolves its client the way the real hook does - off
    // `HostRuntimeContext` - rather than being handed one. That is the whole
    // point: a stub that ignores context cannot tell a header inside the
    // provider from a header outside it, which is exactly the bug this suite
    // needs to be able to fail on.
    useRefreshProviders: () => {
      const binding = useContext(HostRuntimeContext);
      const hostId = binding?.hostClient.getActiveHostId() ?? "ambient";
      return async () => {
        providerMocks.refreshedHostIds.push(hostId);
        await providerMocks.refreshProviders();
      };
    },
  };
});

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => providerMocks.openLink,
}));

// The subscription section still reads the bridge for `signInUrl` (only its
// URL EGRESS moved to `openLink`), and most cases here render the panel with
// no `<RunnerHostProvider>` above it.
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://auth.example/sign-in" }),
  useRunnerHostOrNull: () => null,
}));

// Where the account-managed line's Secrets button asks Settings to go.
const navigateToSettingsSectionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: navigateToSettingsSectionMock,
}));

// MCP Project scope resolves workspaces via host query; stub a stable empty
// host-resolved set because workspace rows are not under test here.
vi.mock("@/hooks/workspace/use-resolved-workspace-folders-query", () => ({
  useResolvedWorkspaceFolders: () => ({
    folders: [],
    isLoading: false,
    isFetching: false,
  }),
}));

// The MCP scope picker can add a workspace folder; its action hook is
// unrelated to the provider panel, so keep it stubbed here.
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

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    // The SAME binding the `@/lib/host/runtime` mock below supplies, because
    // `@/lib/host` re-exports that symbol and the two must not disagree. They
    // used to: this returned `null` while the runtime mock returned the
    // ambient binding, and nothing noticed because the panel read the runtime
    // path. It now re-provides through `useScopedHostBinding`, which reads
    // this one - so a fixture answering `null` here silently withholds the
    // wrapper and the selected-host refresh lands on the ambient host.
    useHostBinding: () =>
      providerMocks.ambientBinding ?? providerMocks.accountBinding,
    useHostClient: () => providerMocks.liveClient,
    // The SPINE, a separate export.
    useHostRuntimeClient: () => null,
    useAuthService: () => ({
      ...providerMocks.signInRecordingService,
      setProfileRecordEnabled: providerMocks.setProfileRecordEnabled,
      setProfileRecordColor: providerMocks.setProfileRecordColor,
      environmentCloud: () => ({ onOriginSignIn: () => true }),
    }),
  };
});

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    // `HostRuntimeContext` stays REAL - the panel's provider swap is the thing
    // under test. Only the ambient binding is faked, and it is null by DEFAULT
    // so every existing test keeps the shape it was written against. A non-null
    // one is what lets the provider actually wrap the shell, which is the only
    // way the wrong-host regression can observe anything at all.
    useHostBinding: () =>
      providerMocks.ambientBinding ?? providerMocks.accountBinding,
    useAuthService: () => providerMocks.signInRecordingService,
  };
});

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-1",
}));

// The Traycer provider mounts the subscription card; stub its credits query so
// the real AuthService (which needs a host-runtime provider) isn't invoked.
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({
    data: null,
    isPending: false,
    isError: false,
    isFetching: false,
    refetch: () => Promise.resolve({}),
  }),
}));

// Provider Env writes through a host-scoped mutation; neither is about these
// cases, and it opens with `useQueryClient()`.
vi.mock("@/hooks/host/use-host-scoped-mutation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-scoped-mutation")
    >();
  return {
    ...actual,
    useHostScopedMutationForClient: (
      ...args: Parameters<typeof actual.useHostScopedMutationForClient>
    ) =>
      providerMocks.realStartLogin
        ? actual.useHostScopedMutationForClient(...args)
        : {
            mutate: () => {},
            isPending: false,
          },
  };
});

// Pure side-effect hook in the Traycer subscription card; no render output, and
// it needs a QueryClient this harness doesn't set up.
vi.mock("@/hooks/auth/use-refresh-credits-on-traycer-turn", () => ({
  useRefreshCreditsOnTraycerTurn: () => {},
}));

// Rate-limit usage query + its refresh hook (RateLimitView). Same reason:
// no host client/QueryClient in this harness.
vi.mock("@/hooks/host/use-host-rate-limit-usage-query", () => ({
  useHostRateLimitUsageQuery: () => ({ data: undefined }),
}));
vi.mock("@/hooks/host/use-refresh-rate-limit-usage-on-traycer-turn", () => ({
  useRefreshRateLimitUsageOnTraycerTurn: () => {},
}));

vi.mock(
  "@/components/settings/panels/provider-rate-limit-section",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/panels/provider-rate-limit-section")
      >();
    return {
      ...actual,
      ProviderRateLimitForProvider: (
        props: Parameters<typeof actual.ProviderRateLimitForProvider>[0],
      ) =>
        providerMocks.probeUsageGate ? (
          <button
            type="button"
            disabled={props.onSignIn === null || props.onSignIn === undefined}
            onClick={props.onSignIn ?? undefined}
          >
            Sign in to see usage
          </button>
        ) : (
          <actual.ProviderRateLimitForProvider {...props} />
        ),
    };
  },
);

// Provider rate-limit query + its refresh hook (ProviderRateLimitForProvider,
// mounted for every codex/claude-code provider row). Same reason: no host
// client/QueryClient in this harness.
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
vi.mock("@/hooks/rate-limits/use-provider-rate-limit-refresh", () => ({
  useProviderRateLimitRefresh: () => ({
    refresh: providerMocks.refreshUsageLimits,
    isRefreshing: false,
  }),
}));
// With one serving computer and no scoped client, the panel renders inline.
// Without a HostRuntimeProvider, useHostBinding returns null.
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "local",
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => {
  const useHostDirectoryList = () => ({
    data: [
      {
        hostId: "local",
        kind: "local",
        label: "Local host",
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

// Once a sign-in-intent dialog closes itself on a same-account reconnect, the
// toast is the ONLY surviving success signal - so it has to be assertable
// rather than a real Sonner store write with no `<Toaster />` to land in.
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  },
}));

// The profile-scoped section's `ProfileDropdown` renders through Radix's real
// DropdownMenu, which opens on pointerdown rather than click - render it
// inline + always-open so tests can select a row without fighting
// pointer-open semantics in jsdom (mirrors the established mock in
// worktrees-settings-panel.test / folder-controls.test).
vi.mock("@/components/ui/dropdown-menu", async () => ({
  ...(await import("./dropdown-menu-passthrough-mock")),
}));

// These broad panel cases cover provider settings, not the separate Details
// drawer. Its subject gate is exercised with a real team environment in the
// EnvironmentProviderSource suite; keep this host-scoped harness from issuing an unrelated
// environment lookup for every selected profile.
vi.mock(
  "@/components/settings/details/use-provider-row-details-subject",
  () => ({
    useAppliedProviderItemDetailsSubject: () => null,
    useProviderRowDetailsSubject: () => null,
  }),
);

// Radix's Select needs a pointer-capable layout to open its listbox, which
// jsdom does not provide. Mirrors the stand-in
// `provider-model-provider-connect-dialog.test.tsx` uses: same element
// structure, every option always rendered, `onValueChange` forwarded so a
// test can pick an option by clicking it - plus `disabled` forwarding on both
// `Select` and `SelectItem`, which that mock doesn't need but the enablement
// floor here does (the "Off" item disables itself rather than vanishing).
vi.mock("@/components/ui/select", async () => {
  const { createContext, useContext } = await import("react");
  const ValueChangeContext = createContext<(value: string) => void>(() => {});
  // The currently-selected value, threaded down to `SelectItem` so it can
  // report `data-state` the way real Radix does. Absent from the mock until
  // the mobile section picker's "reopening marks the picked row as checked"
  // test needed it - every other consumer just clicks an item and never reads
  // this attribute back.
  const SelectedValueContext = createContext<string | undefined>(undefined);
  return {
    Select: (props: {
      readonly children: ReactNode;
      readonly value?: string;
      readonly onValueChange?: (value: string) => void;
      readonly disabled?: boolean;
    }) => (
      <ValueChangeContext.Provider
        value={
          props.disabled === true
            ? () => {}
            : (props.onValueChange ?? (() => {}))
        }
      >
        <SelectedValueContext.Provider value={props.value}>
          <div>{props.children}</div>
        </SelectedValueContext.Provider>
      </ValueChangeContext.Provider>
    ),
    // `role="combobox"` and the forwarded `aria-label` mirror real Radix
    // (`SelectPrimitive.Trigger` sets `role="combobox"`; the trigger's
    // `aria-label` prop passes straight through). Without both, every
    // `getByRole("combobox", { name: ... })` query this file already had
    // before this mock existed - the mobile provider/section pickers - would
    // find a plain unnamed `role="button"` element instead.
    SelectTrigger: (props: {
      readonly children: ReactNode;
      readonly id?: string;
      readonly "aria-label"?: string;
    }) => (
      <button
        type="button"
        role="combobox"
        id={props.id}
        aria-label={props["aria-label"]}
        aria-expanded={false}
        aria-controls="select-mock-content"
      >
        {props.children}
      </button>
    ),
    SelectValue: () => null,
    SelectContent: (props: { readonly children: ReactNode }) => (
      <div>{props.children}</div>
    ),
    SelectItem: (props: {
      readonly children: ReactNode;
      readonly value: string;
      readonly disabled?: boolean;
    }) => {
      const onValueChange = useContext(ValueChangeContext);
      const selectedValue = useContext(SelectedValueContext);
      return (
        <button
          type="button"
          data-value={props.value}
          data-state={props.value === selectedValue ? "checked" : "unchecked"}
          disabled={props.disabled ?? false}
          onClick={() => onValueChange(props.value)}
        >
          {props.children}
        </button>
      );
    },
  };
});
/**
 * The only thing the panel calls on a scope client, so the only thing a stub
 * has to be. Named rather than asserted: the real `HostClient` is far wider
 * than this test needs, and casting to it would be claiming a shape nothing
 * here provides.
 */
type ScopeClientStub = { readonly getActiveHostId: () => string };

/** Traycer cloud serving with no computer to query. */
const cloud = vi.hoisted(() => ({ withoutComputer: false }));
vi.mock("@/lib/host/serving-decision", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/serving-decision")>()),
  useServedByCloud: () => cloud.withoutComputer,
}));

const hostScopeMocks: {
  status: HostScopeStatus | undefined;
  client: ScopeClientStub | null;
  hostId: string;
  host: HostScopeOption | null | undefined;
  /** The window's computers; `undefined` lists only `host`. */
  hosts: HostScopeOption[] | undefined;
} = vi.hoisted(() => ({
  status: undefined,
  client: null,
  hostId: "host-a",
  host: undefined,
  hosts: undefined,
}));

// Panels depend on the host SCOPE, not on the six hooks it composes, so this
// mocks at that boundary rather than re-mocking the scope's internals.
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const { useEnvironmentPick } =
    await import("@/stores/settings/settings-environment-pick-store");
  const scopeOn = (
    host: HostScopeOption | null | undefined,
    hostId: string,
  ) => ({
    ...hostScopeFixture({
      hostId,
      // `host: undefined` must be OMITTED, not passed: the fixture's final
      // spread would clobber its default host with the explicit undefined.
      ...(host === undefined ? {} : { host }),
      ...(hostScopeMocks.hosts === undefined
        ? {}
        : { hosts: hostScopeMocks.hosts }),
      // Same omit-don't-pass rule as `host`: an explicit undefined would
      // clobber the fixture's derived status.
      ...(hostScopeMocks.status === undefined
        ? {}
        : { status: hostScopeMocks.status }),
    }),
    // Spread OUTSIDE the fixture call: the stub satisfies what the panel
    // uses, not the full `HostClient` the fixture's type demands.
    client: hostScopeMocks.client,
  });
  const caseScope = () => scopeOn(hostScopeMocks.host, hostScopeMocks.hostId);
  const usePersonalHostScope = () => {
    const pick = useEnvironmentPick();
    const picked =
      pick.kind === "local"
        ? hostScopeMocks.hosts?.find((host) => host.hostId === pick.hostId)
        : undefined;
    return picked === undefined ? caseScope() : scopeOn(picked, picked.hostId);
  };
  return {
    useHostScope: caseScope,
    useHostScopeFor: caseScope,
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
    },
    // A Local pick names the computer its page reads, so a page moves with
    // the pick to any computer the case lists.
    usePersonalHostScope,
    // The per-machine view's scope; its pool default has its own suite
    // (`use-personal-host-scope.test.tsx`), so here it is the same fixture.
    usePersonalComputerScope: usePersonalHostScope,
  };
});

// A Providers link naming another computer enters it through the Settings
// host entry (`useSettingsHostEntry`), which places a computer by its
// Environment row. Every computer here has a Local row: the page this file
// draws.
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return { useHostOptions: () => hostOptionsFixture({}) };
});
vi.mock(
  "@/components/settings/environment/use-environment-status-model",
  async () => {
    const { environmentStatusFixture } =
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
          scope.hosts.map((host) => [
            host.hostId,
            environmentStatusFixture({}),
          ]),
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
      accountByHostId: new Map(),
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
// The environment page has its own suites (`team-providers.test.tsx` and
// beside it); here it only shows where a Providers link landed, and whether it
// was ever drawn: drawn, it would take the link.
const environmentPage = vi.hoisted(() => ({ drawn: false }));
vi.mock(
  "@/components/settings/environment/environment-provider-source",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/environment/environment-provider-source")
    >()),
    EnvironmentProviderSource: () => {
      environmentPage.drawn = true;
      return <div data-testid="environment-providers-page" />;
    },
  }),
);

import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { ProvidersLayout } from "@/components/settings/panels/providers-layout";
import {
  PROVIDER_SETTINGS_RESET_CONSENT,
  PROVIDER_SETTINGS_RESET_LABEL,
  PROVIDER_SETTINGS_RESET_TITLE,
  PROVIDER_SETTINGS_UNUSABLE_COPY,
} from "@/components/settings/panels/provider-settings-reset-action";
import {
  providerRowResetLabel,
  providerRowUnreadableCopy,
} from "@/components/settings/panels/provider-row-reset-copy";
import { ProviderProfileScopedSection } from "@/components/settings/panels/provider-profile-scoped-section";
import { ProvidersChangedStreamMount } from "@/providers/providers-changed-stream-mount";
import {
  AMBIENT_AUTH_PENDING_REPOLL_CAP,
  AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS,
} from "@/lib/providers/provider-ambient-auth";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { toast } from "sonner";
import { redactEmail } from "@traycer/protocol/utils/text/redact-email";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import {
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import { useSettingsHostEntry } from "@/components/settings/host-scope/use-settings-host-entry";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";

const OPENCODE_CANDIDATES: readonly ProviderCliCandidate[] = [
  {
    kind: "bundled",
    path: "/bundled/opencode",
    version: "1.0.0",
    available: true,
    versionPending: false,
  },
  {
    kind: "path",
    path: "/usr/local/bin/opencode",
    version: "1.1.0",
    available: true,
    versionPending: false,
  },
];

function providerState(input: {
  readonly providerId: ProviderCliState["providerId"];
  readonly selected: ProviderSelection;
  readonly candidates: readonly ProviderCliCandidate[];
  readonly envOverrides: ProviderCliState["envOverrides"];
  readonly nativeCapabilities?: ProviderNativeCapabilities;
  readonly profiles?: readonly ProviderProfile[];
  readonly terminalAgentArgs?: string;
  readonly apiKey?: ProviderCliState["apiKey"];
}): ProviderCliState {
  return {
    providerId: input.providerId,
    enabled: true,
    disabledBy: null,
    selected: input.selected,
    candidates: [...input.candidates],
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    authPending: false,
    checkedAt: null,
    apiKey: input.apiKey ?? {
      supported: false,
      configured: false,
      source: null,
    },
    terminalAgentArgs: input.terminalAgentArgs ?? "",
    envOverrides: [...input.envOverrides],
    loginCapability: null,
    availabilityPending: false,
    nativeCapabilities:
      input.nativeCapabilities ?? DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
    managedInstallState: null,
    versionVisibility: null,
    advisory: null,
    profiles: [...(input.profiles ?? [])],
  };
}

function providerStateWithAuth(
  input: {
    readonly providerId: ProviderCliState["providerId"];
    readonly selected: ProviderSelection;
    readonly candidates: readonly ProviderCliCandidate[];
    readonly envOverrides: ProviderCliState["envOverrides"];
  },
  auth: ProviderAuth,
  authPending: boolean,
): ProviderCliState {
  return { ...providerState(input), auth, authPending };
}

const BOTH_SCOPES = ["global", "project"] as const;

const SAMPLE_MCP: NonNullable<ProviderNativeCapabilities["mcp"]> = {
  transports: ["stdio", "http"],
  authTypes: ["none", "header"],
  authActions: ["login", "logout"],
  actionScopes: {
    list: [...BOTH_SCOPES],
    add: [...BOTH_SCOPES],
    update: [...BOTH_SCOPES],
    remove: [...BOTH_SCOPES],
    toggleServer: [...BOTH_SCOPES],
    toggleTool: [...BOTH_SCOPES],
    discover: [...BOTH_SCOPES],
    auth: [...BOTH_SCOPES],
  },
  addServer: "cli",
  removeServer: "cli",
  updateServer: "patch",
  perToolBacking: "native",
  statusSource: "probe",
  toolsSource: "probe",
  schemasSource: "probe",
  instructionsSource: "probe",
  traycerSessionsOnlyEnforcement: false,
  stdioDegradeNotice: false,
  oauthDegradesToConfigOnly: true,
};

const FULL_TABS: ProviderNativeCapabilities = {
  supportedTabs: ["general", "env", "usage", "mcp", "plugins", "skills"],
  mcp: SAMPLE_MCP,
  plugins: {
    addModes: ["cli-source"],
    marketplaceBrowse: false,
    // Both scopes so the scope picker renders (global-only contracts get a
    // plain "every workspace" line instead of a trigger with locationLabel).
    actionScopes: {
      list: [...BOTH_SCOPES],
      add: [...BOTH_SCOPES],
      remove: [...BOTH_SCOPES],
      setEnabled: [...BOTH_SCOPES],
    },
    traycerSessionToolsNotice: false,
    openChatsApplyNextMessage: false,
  },
  skills: {
    actionScopes: {
      list: [...BOTH_SCOPES],
      add: [...BOTH_SCOPES],
      create: [...BOTH_SCOPES],
      import: [],
      remove: [...BOTH_SCOPES],
    },
  },
  modelProviders: null,
};

const CURSOR_TABS: ProviderNativeCapabilities = {
  supportedTabs: ["env", "mcp", "plugins", "skills"],
  mcp: {
    ...SAMPLE_MCP,
    perToolBacking: "degraded-server-level",
    instructionsSource: "none",
  },
  plugins: {
    addModes: ["read-only"],
    marketplaceBrowse: false,
    actionScopes: {
      list: ["global"],
      add: [],
      remove: [],
      setEnabled: [],
    },
    traycerSessionToolsNotice: false,
    openChatsApplyNextMessage: false,
  },
  skills: {
    actionScopes: {
      list: ["global"],
      add: ["global"],
      create: ["global"],
      import: [],
      remove: ["global"],
    },
  },
  modelProviders: null,
};

const ENV_ONLY_TABS: ProviderNativeCapabilities = {
  supportedTabs: ["env"],
  mcp: null,
  plugins: null,
  skills: null,
  modelProviders: null,
};

type TestProfileInput = {
  readonly profileId: string;
  readonly kind: ProviderProfile["kind"];
  readonly label: string;
  readonly email: string | null;
  readonly tier: string | null;
  readonly authStatus: ProviderProfile["auth"]["status"];
  readonly duplicateOfProfileId: string | null;
  readonly ambientDriftNotice: ProviderProfile["ambientDriftNotice"];
};

function profile(input: TestProfileInput): ProviderProfile {
  return profileWithAccent(input, null);
}

function profileWithAccent(
  input: TestProfileInput,
  accentColor: ProviderProfileAccentColor | null,
): ProviderProfile {
  return {
    profileId: input.profileId,
    enabled: true,
    kind: input.kind,
    authType: "oauth",
    label: input.label,
    auth: {
      status: input.authStatus,
      badgeText: null,
      label: null,
      detail: null,
    },
    identity:
      input.email === null && input.tier === null
        ? null
        : {
            email: input.email,
            tier: input.tier,
            accountUuid: null,
          },
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: input.duplicateOfProfileId,
    ambientDriftNotice: input.ambientDriftNotice,
    accentColor,
  };
}

interface AccountEnablementPageOptions {
  readonly hostId: string;
  readonly providerEnabled: boolean;
  readonly profile: ProviderProfile;
  readonly additionalProfiles: readonly ProviderProfile[];
  readonly offersSignIns: boolean | undefined;
  readonly providersListMinor: number;
  readonly statusVersion: {
    readonly major: number;
    readonly minor: number;
  } | null;
  readonly status: () => Promise<EnvironmentStatusResponseV14>;
  readonly binding: () => Promise<EnvironmentHostReadResponseV11>;
}

function accountProfile(
  profileId: string,
  label: string,
  enabled: boolean,
  aliases: readonly string[] | undefined,
): ProviderProfile {
  const base = profile({
    profileId,
    kind: "managed",
    label,
    email: "work@example.test",
    tier: "Pro",
    authStatus: "authenticated",
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
  });
  return aliases === undefined
    ? { ...base, enabled }
    : {
        ...base,
        enabled,
        environmentProfileId: profileId,
        aliases: [...aliases],
      };
}

function accountEnablementBinding(
  hostId: string,
  environmentId: string,
): EnvironmentHostReadResponseV11 {
  return {
    hostId,
    environment: {
      environmentId,
      ownerKind: "user",
      ownerId: "test-owner",
      roomId: "test-room",
      label: "Personal",
    },
    explicit: false,
    enrolledByUserId: null,
    canUnbind: false,
    sharingGeneration: null,
  };
}

function renderAccountEnablementPage(options: AccountEnablementPageOptions) {
  let listCalls = 0;
  const provider = providerState({
    providerId: "claude-code",
    selected: { kind: "bundled" },
    candidates: [],
    envOverrides: [],
    nativeCapabilities: FULL_TABS,
    profiles: [options.profile, ...options.additionalProfiles],
  });
  const scopedProvider = options.providerEnabled
    ? provider
    : { ...provider, enabled: false };
  const { client, messenger } = buildEnvironmentClient({
    hostId: options.hostId,
    handlers: {
      "providers.list": () => {
        listCalls += 1;
        return {
          providers: [scopedProvider],
          native: null,
          ...(options.providersListMinor >= 14
            ? { profileRecordsEnvironmentId: "record-environment" }
            : {}),
          ...(options.offersSignIns === undefined
            ? {}
            : { offersSignIns: options.offersSignIns }),
        };
      },
      "environment.status": options.status,
      "environment.host.read": options.binding,
      "environment.readNow": () => ({ applied: true }),
      "providers.setProfileEnabled": (request) => ({
        profileId: request.profileId,
        enabled: request.enabled,
      }),
    },
  });
  providerMocks.liveList = true;
  providerMocks.liveClient = client;
  providerMocks.accountBinding = {
    hostClient: client,
    auth: {
      setProfileRecordEnabled: providerMocks.setProfileRecordEnabled,
      getIdentityGeneration: () => 1,
      onVoiceCallStandingChange: () => ({ dispose: () => undefined }),
      chosenSignIn: () => ({
        identityGeneration: 1,
        accountGeneration: 0,
        sessionFamily: null,
        userId: "user-1",
      }),
      signInCurrent: () => true,
      isIdentityCurrent: () => true,
      environmentCloud: () => ({ onOriginSignIn: () => true }),
    },
  };
  hostScopeMocks.hostId = options.hostId;
  hostScopeMocks.client = { getActiveHostId: () => options.hostId };
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "local", hostId: options.hostId, hostName: "dev-box" },
  });
  recordNegotiatedHostManifest(
    options.hostId,
    options.statusVersion === null
      ? {
          "providers.list": { major: 10, minor: options.providersListMinor },
          "providers.setProfileEnabled": { major: 1, minor: 0 },
          "environment.host.read": { major: 1, minor: 1 },
        }
      : {
          "providers.list": { major: 10, minor: options.providersListMinor },
          "providers.setProfileEnabled": { major: 1, minor: 0 },
          "environment.status": options.statusVersion,
          "environment.host.read": { major: 1, minor: 1 },
        },
  );
  const pageQueryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  rtlRender(
    <QueryClientProvider client={pageQueryClient}>
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return {
    messenger,
    listCalls: () => listCalls,
  };
}

function firstStartLoginCall(): readonly [
  StartLoginVariables,
  StartLoginOptions,
] {
  const call = providerMocks.startLoginMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected start login call.");
  return call;
}

function firstAwaitLoginCall(): readonly [
  AwaitLoginVariables,
  AwaitLoginOptions,
] {
  const call = providerMocks.awaitLoginMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected await login call.");
  return call;
}

function useLocalHostRequester(): void {
  const { client } = buildEnvironmentClient({ hostId: "local", handlers: {} });
  providerMocks.liveClient = client;
  hostScopeMocks.client = { getActiveHostId: () => "local" };
  recordNegotiatedHostManifest("local", {
    "providers.startLogin": { major: 1, minor: 5 },
    "providers.awaitLogin": { major: 2, minor: 4 },
  });
}

function expectNoProviderLoginRequests(
  calls: readonly { readonly method: string }[],
): void {
  expect(
    calls.filter((call) => call.method === "providers.startLogin"),
  ).toHaveLength(0);
  expect(
    calls.filter((call) => call.method === "providers.awaitLogin"),
  ).toHaveLength(0);
  expect(
    calls.filter((call) => call.method === "providers.cancelLogin"),
  ).toHaveLength(0);
}

function firstSetEnabledCall(): SetEnabledVariables {
  const call = providerMocks.setEnabledMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected setEnabled call.");
  return call[0];
}

function firstSubmitLoginCodeCall(): readonly [
  SubmitLoginCodeVariables,
  SubmitLoginCodeOptions,
] {
  const call = providerMocks.submitLoginCodeMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected submit login code call.");
  return call;
}

/** An oauth-only codex with the ambient row plus one managed "Work" profile,
 *  so a test can hand it a different `managed-1` before and after a sign-in
 *  and drive the reauth panel's changed-account branch. */
function codexWithManaged(managed: ProviderProfile): ProviderCliState {
  return {
    ...providerState({
      providerId: "codex",
      selected: { kind: "bundled" },
      candidates: [
        {
          kind: "bundled",
          path: "/opt/traycer/bin/codex",
          version: "1.0.0",
          available: true,
          versionPending: false,
        },
      ],
      envOverrides: [],
      profiles: [
        profile({
          profileId: "ambient",
          kind: "ambient",
          label: "Terminal account",
          email: "ambient@example.test",
          tier: null,
          authStatus: "authenticated",
          duplicateOfProfileId: null,
          ambientDriftNotice: null,
        }),
        managed,
      ],
    }),
    loginCapability: {
      oauthArgs: ["auth", "login"],
      token: null,
      codePaste: null,
      terminalLogin: null,
      remoteSafe: null,
      selfOpensBrowser: null,
    },
  };
}

/** `managed-1` as a given account. The pre-sign-in address is the signed-OUT
 *  row (that is the state the row is in when its "Sign in" button shows); any
 *  other address is the authenticated result of a sign-in. */
function workProfileSignedInAs(email: string): ProviderProfile {
  return profile({
    profileId: "managed-1",
    kind: "managed",
    label: "Work",
    email,
    tier: "Pro",
    authStatus:
      email === "work@example.test" ? "unauthenticated" : "authenticated",
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
  });
}

function codePasteReauthProviderState(): ProviderCliState {
  return {
    ...providerState({
      providerId: "codex",
      selected: { kind: "bundled" },
      candidates: [
        {
          kind: "bundled",
          path: "/opt/traycer/bin/codex",
          version: "1.0.0",
          available: true,
          versionPending: false,
        },
      ],
      envOverrides: [],
      profiles: [
        profile({
          profileId: "ambient",
          kind: "ambient",
          label: "Terminal account",
          email: "ambient@example.test",
          tier: null,
          authStatus: "authenticated",
          duplicateOfProfileId: null,
          ambientDriftNotice: null,
        }),
        profile({
          profileId: "managed-1",
          kind: "managed",
          label: "Work",
          email: "work@example.test",
          tier: "Pro",
          authStatus: "authenticated",
          duplicateOfProfileId: null,
          ambientDriftNotice: null,
        }),
      ],
    }),
    loginCapability: {
      oauthArgs: ["auth", "login"],
      token: null,
      codePaste: {},
      terminalLogin: null,
      remoteSafe: null,
      selfOpensBrowser: null,
    },
  };
}

function uncoveredLocalSignInProviderState(): ProvidersListEnvelope["providers"][number] {
  const state = codePasteReauthProviderState();
  return {
    ...state,
    auth: {
      status: "unauthenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    profiles: state.profiles.filter((entry) => entry.profileId !== "ambient"),
    localSignIn: { status: "signed-out", needsSignIn: true },
  };
}

function signedInLocalSignInProviderState(): ProvidersListEnvelope["providers"][number] {
  const state = codePasteReauthProviderState();
  return {
    ...state,
    localSignIn: { status: "signed-in", needsSignIn: false },
    profiles: state.profiles.map((entry) =>
      entry.profileId === "ambient"
        ? { ...entry, terminalOnThisComputer: true }
        : entry,
    ),
  };
}

/**
 * An `awaitLogin` response for the ambient row taken while the host's auth
 * probe is still in flight: the login runner evicts the ambient auth-cache
 * entry when the login child closes, so the row can read non-definitive with
 * `authPending` set even though the sign-in landed. The flow must treat this
 * as unsettled, never as a failed sign-in.
 */
function pendingAmbientAwaitResponse(): unknown {
  return {
    codeRejected: false,
    signInRecordingEnded: null,
    existingProfileId: null,
    state: {
      authPending: true,
      auth: {
        status: "unknown",
        badgeText: null,
        label: null,
        detail: null,
      },
      profiles: [
        profile({
          profileId: "ambient",
          kind: "ambient",
          label: "Terminal account",
          email: null,
          tier: null,
          authStatus: "unknown",
          duplicateOfProfileId: null,
          ambientDriftNotice: null,
        }),
      ],
    },
  };
}

function firstRenameProfileCall(): readonly [
  RenameProfileVariables,
  MutationSuccessOptions,
] {
  const call = providerMocks.renameProfileMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected rename profile call.");
  return call;
}

function firstRecolorProfileCall(): readonly [
  RecolorProfileVariables,
  MutationSuccessOptions,
] {
  const call = providerMocks.recolorProfileMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected recolor profile call.");
  return call;
}

function firstRemoveProfileCall(): readonly [
  RemoveProfileVariables,
  MutationSuccessOptions,
] {
  const call = providerMocks.removeProfileMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected remove profile call.");
  return call;
}

// A runner host binding some tests still render with; openLink no longer
// branches on it, but other rendered surfaces may still read it.
function createRunnerHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.example/sign-in",
    authnBaseUrl: "https://auth.example",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

/**
 * Profiles render on the `usage` tab - labelled "Profiles & Limits" - not on the CLI
 * tab, so every profile assertion has to activate that tab after mounting.
 * Kept as one helper so the next time the section moves (or the label changes
 * again) this is a one-line change, not forty.
 */
function openProfilesTab(): void {
  selectTab("Profiles & Limits");
}

function expectProfileEnablementToast(message: string): void {
  expect(vi.mocked(toast.error).mock.calls.map((call) => call[0])).toContain(
    message,
  );
}

/**
 * The provider header and tab rail are PINNED rows; only the active tab's body
 * scrolls.
 *
 * Asserted structurally (what contains what) plus the one class that carries
 * the mechanism, because jsdom has no layout engine - it reports every element
 * as 0×0 and never computes an overflow, so "does this scroll?" has no
 * observable answer here beyond the declaration. The containment checks are the
 * load-bearing half: the regression this guards against is the rail or the
 * header drifting back INSIDE the scroll box, which is exactly a parent/child
 * relationship and is checked as one.
 */
function expectPinnedRailLayout(): void {
  const panel = screen.getByRole("tabpanel");
  expect(panel.className).toContain("overflow-y-auto");

  // The rail must be a SIBLING of the scrolling body, not a descendant of it -
  // a sticky-positioned rail inside the scroll box would satisfy neither this
  // nor the background constraint that motivated the flex layout.
  const list = screen.getByRole("tablist");
  expect(panel.contains(list)).toBe(false);

  // Same for the provider header. `openProfilesTab` has run, so the enable
  // switch is the header's stable anchor regardless of which tab is active.
  expect(panel.contains(screen.getByRole("switch"))).toBe(false);

  // ...and nothing else scrolls above it, which is what made the pin possible:
  // the column that used to own `overflow-y-auto` must have handed it over.
  const scrollers: string[] = [];
  for (
    let node: HTMLElement | null = panel.parentElement;
    node !== null;
    node = node.parentElement
  ) {
    if (node.className.includes("overflow-y-auto")) {
      scrollers.push(node.className);
    }
  }
  // The provider rail `<nav>` is a sibling, never an ancestor, so it is not in
  // this chain.
  expect(scrollers).toEqual([]);
}

/**
 * Both the desktop rail and the phone list are mounted, and both are named
 * "Providers". jsdom does not apply the `md:` classes that hide
 * one of them. The desktop nav is the one that holds the search control.
 */
function desktopProviderNav(hidden: boolean): HTMLElement {
  const navs = screen.getAllByRole("navigation", {
    name: "Providers",
    hidden,
  });
  const desktop = navs.find(
    (nav) =>
      within(nav).queryByRole("textbox", {
        name: "Search providers",
        hidden,
      }) !== null,
  );
  if (desktop === undefined) {
    throw new Error("desktop provider nav not found");
  }
  return desktop;
}

/**
 * The phone's provider list, read after narrowing the window to a phone: the
 * list is built only at a phone width. Narrowing keeps the open provider's
 * detail in view, so Back opens the list.
 */
function phoneProviderLabelsAfterNarrowing(): readonly string[] {
  const previousWidth = window.innerWidth;
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 390,
  });
  try {
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    fireEvent.click(screen.getByTestId("providers-phone-back"));
    return Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        "[data-settings-provider-id]",
      ),
    )
      .filter((button) => button.closest('[class*="md:hidden"]') !== null)
      .map((button) => {
        const title = button.querySelector(":scope > span > span");
        return title instanceof HTMLElement ? visibleButtonText(title) : "";
      })
      .filter((label) => label.length > 0);
  } finally {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: previousWidth,
    });
  }
}

function isRailChrome(button: HTMLElement): boolean {
  const label = button.getAttribute("aria-label") ?? "";
  if (label.startsWith("Filter providers")) return true;
  if (label === "Clear provider search") return true;
  return false;
}

/**
 * Name and subtitle are sibling elements, so `textContent` glues them
 * together. Skip `aria-hidden` icons and join the remaining text the way the
 * button's accessible name does.
 */
function visibleButtonText(button: HTMLElement): string {
  const parts: string[] = [];
  const walk = (node: Node): void => {
    if (
      node instanceof Element &&
      node.getAttribute("aria-hidden") === "true"
    ) {
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
      if (text.length > 0) parts.push(text);
      return;
    }
    for (const child of node.childNodes) walk(child);
  };
  walk(button);
  return parts.join(" ");
}

/**
 * Provider rows currently in the desktop rail, in rendered order. The nav
 * also holds search, filter and clear; those are not rows.
 * Returns `[]` when the filtered rail has no provider buttons.
 */
function railProviderNames(): readonly string[] {
  const buttons = within(desktopProviderNav(false)).queryAllByRole("button");
  return buttons
    .filter((button) => !isRailChrome(button))
    .map((button) => visibleButtonText(button));
}

/**
 * The desktop rail row for a provider. Below `md` the phone list renders the
 * same names (jsdom applies no CSS, so `md:hidden` never hides it), so an
 * unscoped `getByRole("button", { name })` collides. `hidden` is threaded
 * through explicitly: the caller behind a dialog's `hideOthers` needs it
 * true and every other caller needs it false.
 */
function railProviderRow(name: string | RegExp, hidden: boolean): HTMLElement {
  return within(desktopProviderNav(hidden)).getByRole("button", {
    name,
    hidden,
  });
}

vi.mock(
  "@/components/settings/environment/configuration-source-boundary",
  () => ({
    ConfigurationSourceBoundary: (props: {
      readonly target: { readonly kind: string };
      readonly children: ReactNode;
    }) => (
      <div data-testid={`boundary-${props.target.kind}`}>{props.children}</div>
    ),
  }),
);

// This file draws the Providers page of a Local row: the computer's own tabs.
// The cases for Personal's MCP tab set their own pick.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === hostScopeMocks.hostId ? providerMocks.liveClient : null,
}));
beforeEach(() => {
  providerMocks.liveList = false;
  providerMocks.liveClient = null;
  providerMocks.useRealProfileEnablementMutation = false;
  providerMocks.realStartLogin = false;
  useSettingsEnvironmentPickStore.setState({
    defaultPick: { kind: "personal" },
  });
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "local", hostId: hostScopeMocks.hostId, hostName: "dev-box" },
  });
});
afterEach(() => {
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useSettingsHostScopeStore.getState().reset();
  environmentPage.drawn = false;
});

describe("<ProvidersSettingsPanel />", () => {
  it.each([true, false])(
    "uses the managed local sign-in badge to decide whether Settings shows the ambient row (%s)",
    (savedRowMatchesTerminal) => {
      providerMocks.listResult.data = {
        providers: [
          providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
            profiles: [
              pinProfile({
                profileId: "ambient",
                label: "Terminal account",
                kind: "ambient",
                enabled: true,
                authStatus: "authenticated",
                aliases: [],
                personNotice: null,
                terminalOnThisComputer: true,
                otherNames: [],
              }),
              pinProfile({
                profileId: "work-row",
                label: "Work",
                kind: "managed",
                enabled: true,
                authStatus: "authenticated",
                aliases: [],
                personNotice: null,
                terminalOnThisComputer: savedRowMatchesTerminal,
                otherNames: [],
              }),
            ],
          }),
        ],
      };

      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      openProfilesTab();

      expect(screen.getAllByText("Work").length).toBeGreaterThan(0);
      const ambientRow = screen.queryByRole("menuitem", {
        name: /^Local sign-in on dev-box$/,
      });
      if (savedRowMatchesTerminal) {
        expect(ambientRow).toBeNull();
      } else {
        expect(ambientRow).not.toBeNull();
      }
    },
  );

  it("routes the picker trigger and row switches for a last-enabled record through the person's session", async () => {
    const recordProfile = accountProfile("record-profile", "Work", true, []);
    const fixture = renderAccountEnablementPage({
      hostId: "record-settings-host",
      providerEnabled: true,
      profile: recordProfile,
      additionalProfiles: [],
      offersSignIns: true,
      providersListMinor: 14,
      statusVersion: { major: 1, minor: 1 },
      status: () =>
        Promise.resolve(
          environmentStatusFixture({ principal: { kind: "personal" } }),
        ),
      binding: () =>
        Promise.resolve(
          accountEnablementBinding(
            "record-settings-host",
            "different-host-binding",
          ),
        ),
    });
    const triggerButton = await screen.findByRole("button", {
      name: "Claude Code profile: Work",
    });
    const triggerContainer = triggerButton.parentElement;
    if (triggerContainer === null) {
      throw new Error(
        "Expected the profile picker to contain its trigger switch.",
      );
    }
    const triggerSwitch = within(triggerContainer).getByRole("switch", {
      name: "Allow agents to use Work",
    });
    const rowSwitch = within(
      screen.getByRole("group", { name: "Work profile controls" }),
    ).getByRole("switch", { name: "Allow agents to use Work" });
    expect(triggerSwitch).toHaveProperty("disabled", false);
    expect(triggerSwitch.getAttribute("aria-disabled")).toBeNull();

    fireEvent.click(triggerSwitch);
    await waitFor(() =>
      expect(providerMocks.setProfileRecordEnabled).toHaveBeenCalledTimes(1),
    );
    await waitFor(() => expect(fixture.listCalls()).toBe(2));
    expect(providerMocks.setProfileRecordEnabled).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: "record-environment" }),
      "claude",
      { profileId: "record-profile", enabled: false },
      expect.any(AbortSignal),
    );

    expect(rowSwitch).toHaveProperty("disabled", false);
    expect(rowSwitch.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(rowSwitch);
    await waitFor(() =>
      expect(providerMocks.setProfileRecordEnabled).toHaveBeenCalledTimes(2),
    );
    await waitFor(() => expect(fixture.listCalls()).toBe(3));
    expect(providerMocks.setProfileEnabledMutate).not.toHaveBeenCalled();
    expect(
      fixture.messenger.calls.filter(
        (call) => call.method === "providers.setProfileEnabled",
      ),
    ).toHaveLength(0);
  });

  it("routes the Manage switch for a record through the person's session", async () => {
    const fixture = renderAccountEnablementPage({
      hostId: "record-manage-host",
      providerEnabled: true,
      profile: accountProfile("record-profile", "Work", true, []),
      additionalProfiles: [],
      offersSignIns: true,
      providersListMinor: 14,
      statusVersion: { major: 1, minor: 1 },
      status: () =>
        Promise.resolve(
          environmentStatusFixture({ principal: { kind: "personal" } }),
        ),
      binding: () =>
        Promise.resolve(
          accountEnablementBinding("record-manage-host", "record-environment"),
        ),
    });
    await screen.findByRole("button", { name: "Manage profile" });
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit profile" });
    const manageSwitch = within(dialog).getByRole("switch", {
      name: "Allow agents to use Work",
    });
    expect(manageSwitch).toHaveProperty("disabled", false);
    expect(manageSwitch.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(manageSwitch);

    await waitFor(() =>
      expect(providerMocks.setProfileRecordEnabled).toHaveBeenCalledWith(
        expect.objectContaining({ environmentId: "record-environment" }),
        "claude",
        { profileId: "record-profile", enabled: false },
        expect.any(AbortSignal),
      ),
    );
    await waitFor(() => expect(fixture.listCalls()).toBe(2));
    expect(providerMocks.setProfileEnabledMutate).not.toHaveBeenCalled();
  });

  it("has the computer read a record's new colour before listing it again", async () => {
    const fixture = renderAccountEnablementPage({
      hostId: "record-colour-host",
      providerEnabled: true,
      profile: accountProfile("record-profile", "Work", true, []),
      additionalProfiles: [],
      offersSignIns: true,
      providersListMinor: 14,
      statusVersion: { major: 1, minor: 1 },
      status: () =>
        Promise.resolve(
          environmentStatusFixture({ principal: { kind: "personal" } }),
        ),
      binding: () =>
        Promise.resolve(
          accountEnablementBinding("record-colour-host", "record-environment"),
        ),
    });
    await screen.findByRole("button", { name: "Manage profile" });
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit profile" });
    const accentColor = PROVIDER_PROFILE_ACCENT_COLORS[4];
    fireEvent.click(
      within(dialog).getByRole("button", { name: `Use color ${accentColor}` }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => expect(fixture.listCalls()).toBe(2));
    expect(
      fixture.messenger.calls
        .filter(
          (call) =>
            call.method === "providers.list" ||
            call.method === "environment.readNow",
        )
        .map((call) => call.method),
    ).toEqual(["providers.list", "environment.readNow", "providers.list"]);
    expect(providerMocks.setProfileRecordColor).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: "record-environment" }),
      "claude",
      { profileId: "record-profile", color: accentColor },
      expect.any(AbortSignal),
    );
  });

  it("keeps a no-alias profile on the existing host profile write", async () => {
    providerMocks.useRealProfileEnablementMutation = true;
    const fixture = renderAccountEnablementPage({
      hostId: "local-profile-host",
      providerEnabled: true,
      profile: accountProfile("record-profile", "Work", true, undefined),
      additionalProfiles: [
        accountProfile("other-enabled-profile", "Other", true, undefined),
      ],
      offersSignIns: true,
      providersListMinor: 14,
      statusVersion: null,
      status: () =>
        Promise.reject(new Error("Unexpected environment status request")),
      binding: () =>
        Promise.reject(new Error("Unexpected environment binding request")),
    });
    const triggerButton = await screen.findByRole("button", {
      name: "Claude Code profile: Work",
    });
    const triggerContainer = triggerButton.parentElement;
    if (triggerContainer === null) {
      throw new Error(
        "Expected the profile picker to contain its trigger switch.",
      );
    }
    const triggerSwitch = within(triggerContainer).getByRole("switch", {
      name: "Allow agents to use Work",
    });
    fireEvent.click(triggerSwitch);

    await waitFor(() =>
      expect(
        fixture.messenger.calls.filter(
          (call) => call.method === "providers.setProfileEnabled",
        ),
      ).toHaveLength(1),
    );
    const hostWrite = fixture.messenger.calls.find(
      (call) => call.method === "providers.setProfileEnabled",
    );
    expect(hostWrite?.params).toEqual({
      providerId: "claude-code",
      profileId: "record-profile",
      enabled: false,
    });
    expect(providerMocks.liveClient?.getActiveHostId()).toBe(
      "local-profile-host",
    );
    expect(providerMocks.setProfileRecordEnabled).not.toHaveBeenCalled();
    expect(
      fixture.messenger.calls.filter(
        (call) =>
          call.method === "environment.status" ||
          call.method === "environment.host.read",
      ),
    ).toHaveLength(0);
  });

  it("shows the terminal sign-in's switch when it is the only profile the provider lists, and turns it on at the host", async () => {
    providerMocks.useRealProfileEnablementMutation = true;
    const ambientOnly: ProviderProfile = {
      ...profile({
        profileId: "ambient",
        kind: "ambient",
        label: "Terminal account",
        email: "ambient@example.test",
        tier: null,
        authStatus: "authenticated",
        duplicateOfProfileId: null,
        ambientDriftNotice: null,
      }),
      enabled: false,
    };
    const fixture = renderAccountEnablementPage({
      hostId: "ambient-only-host",
      providerEnabled: true,
      profile: ambientOnly,
      additionalProfiles: [],
      offersSignIns: true,
      providersListMinor: 14,
      statusVersion: null,
      status: () =>
        Promise.reject(new Error("Unexpected environment status request")),
      binding: () =>
        Promise.reject(new Error("Unexpected environment binding request")),
    });

    // The Profiles dropdown's trigger and the profile's own row each carry it.
    const profileSwitches = await screen.findAllByRole("switch", {
      name: "Allow agents to use Local sign-in on dev-box",
    });
    expect(profileSwitches).toHaveLength(2);
    fireEvent.click(profileSwitches[0]);

    await waitFor(() =>
      expect(
        fixture.messenger.calls.filter(
          (call) => call.method === "providers.setProfileEnabled",
        ),
      ).toHaveLength(1),
    );
    expect(
      fixture.messenger.calls.find(
        (call) => call.method === "providers.setProfileEnabled",
      )?.params,
    ).toEqual({
      providerId: "claude-code",
      profileId: "ambient",
      enabled: true,
    });
  });

  it("requires a host update when a record list lacks a witness", async () => {
    const fixture = renderAccountEnablementPage({
      hostId: "record-legacy-host",
      providerEnabled: true,
      profile: accountProfile("record-profile", "Work", true, []),
      additionalProfiles: [],
      offersSignIns: undefined,
      providersListMinor: 11,
      statusVersion: { major: 1, minor: 1 },
      status: () =>
        Promise.resolve(
          environmentStatusFixture({ principal: { kind: "personal" } }),
        ),
      binding: () =>
        Promise.resolve(
          accountEnablementBinding("record-legacy-host", "record-environment"),
        ),
    });
    const triggerButton = await screen.findByRole("button", {
      name: "Claude Code profile: Work",
    });
    const triggerContainer = triggerButton.parentElement;
    if (triggerContainer === null) {
      throw new Error(
        "Expected the profile picker to contain its trigger switch.",
      );
    }
    const triggerSwitch = within(triggerContainer).getByRole("switch", {
      name: "Allow agents to use Work",
    });
    fireEvent.click(triggerSwitch);

    await waitFor(() =>
      expectProfileEnablementToast(
        "This needs a newer Traycer host. Update the host to continue.",
      ),
    );
    expect(providerMocks.setProfileRecordEnabled).not.toHaveBeenCalled();
    expect(
      fixture.messenger.calls.filter(
        (call) => call.method === "providers.setProfileEnabled",
      ),
    ).toHaveLength(0);
  });

  it("keeps an enabled record switch held with the provider-off hint", async () => {
    const fixture = renderAccountEnablementPage({
      hostId: "record-provider-off-host",
      providerEnabled: false,
      profile: accountProfile("record-profile", "Work", true, []),
      additionalProfiles: [],
      offersSignIns: true,
      providersListMinor: 14,
      statusVersion: { major: 1, minor: 1 },
      status: () =>
        Promise.resolve(
          environmentStatusFixture({ principal: { kind: "personal" } }),
        ),
      binding: () =>
        Promise.resolve(
          accountEnablementBinding(
            "record-provider-off-host",
            "record-environment",
          ),
        ),
    });
    const triggerButton = await screen.findByRole("button", {
      name: "Claude Code profile: Work",
    });
    const triggerContainer = triggerButton.parentElement;
    if (triggerContainer === null) {
      throw new Error(
        "Expected the profile picker to contain its trigger switch.",
      );
    }
    const triggerSwitch = within(triggerContainer).getByRole("switch", {
      name: "Allow agents to use Work",
    });
    const rowSwitch = within(
      screen.getByRole("group", { name: "Work profile controls" }),
    ).getByRole("switch", { name: "Allow agents to use Work" });
    for (const blockedSwitch of [triggerSwitch, rowSwitch]) {
      expect(blockedSwitch.getAttribute("aria-disabled")).toBe("true");
      expect(tooltipTextNear(blockedSwitch)).toBe(
        "Claude Code is turned off. Turn it on to change its profiles.",
      );
      fireEvent.click(blockedSwitch);
    }
    expect(providerMocks.setProfileRecordEnabled).not.toHaveBeenCalled();
    expect(providerMocks.setProfileEnabledMutate).not.toHaveBeenCalled();
    expect(
      fixture.messenger.calls.filter(
        (call) => call.method === "providers.setProfileEnabled",
      ),
    ).toHaveLength(0);
  });

  it.each([
    {
      kind: "forbidden" as const,
      toast: "You don't have permission to do that.",
    },
    {
      kind: "conflict" as const,
      toast: "This connection changed. Refresh and try again.",
    },
  ])(
    "shows the $kind toast and rereads once after the account write",
    async ({ kind, toast: message }) => {
      providerMocks.setProfileRecordEnabled.mockResolvedValue({ kind });
      const fixture = renderAccountEnablementPage({
        hostId: `record-${kind}-host`,
        providerEnabled: true,
        profile: accountProfile("record-profile", "Work", true, []),
        additionalProfiles: [],
        offersSignIns: true,
        providersListMinor: 14,
        statusVersion: { major: 1, minor: 1 },
        status: () =>
          Promise.resolve(
            environmentStatusFixture({ principal: { kind: "personal" } }),
          ),
        binding: () =>
          Promise.resolve(
            accountEnablementBinding(
              `record-${kind}-host`,
              "record-environment",
            ),
          ),
      });
      const triggerButton = await screen.findByRole("button", {
        name: "Claude Code profile: Work",
      });
      const triggerContainer = triggerButton.parentElement;
      if (triggerContainer === null) {
        throw new Error(
          "Expected the profile picker to contain its trigger switch.",
        );
      }
      const triggerSwitch = within(triggerContainer).getByRole("switch", {
        name: "Allow agents to use Work",
      });
      fireEvent.click(triggerSwitch);

      await waitFor(() => expect(fixture.listCalls()).toBe(2));
      await waitFor(() => expectProfileEnablementToast(message));
      expect(providerMocks.setProfileRecordEnabled).toHaveBeenCalledTimes(1);
      expect(fixture.messenger.calls.map((call) => call.method)).not.toContain(
        "environment.readNow",
      );
      expect(providerMocks.setProfileEnabledMutate).not.toHaveBeenCalled();
    },
  );

  it.each([true, false, "absent"] as const)(
    "refetches the Settings providers list once after providers.changed when offersSignIns is %s",
    async (offersSignIns) => {
      const hostId = "host-panel-notification";
      const providerList: ResponseOfMethod<HostRpcRegistry, "providers.list"> =
        {
          providers: [
            providerState({
              providerId: "claude-code",
              selected: { kind: "bundled" },
              candidates: [],
              envOverrides: [],
              nativeCapabilities: FULL_TABS,
            }),
          ],
          native: null,
        };
      const answer =
        offersSignIns === "absent"
          ? providerList
          : { ...providerList, offersSignIns };
      let listCalls = 0;
      const { client, messenger } = buildEnvironmentClient({
        hostId,
        handlers: {
          "providers.list": () => {
            listCalls += 1;
            return answer;
          },
        },
      });
      providerMocks.liveList = true;
      providerMocks.liveClient = client;
      hostScopeMocks.hostId = hostId;
      hostScopeMocks.client = { getActiveHostId: () => hostId };
      providersChangedMock.hostId = hostId;
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "local", hostId, hostName: "dev-box" },
      });
      recordNegotiatedHostManifest(hostId, {
        "providers.list": { major: 10, minor: 12 },
        "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const listKey = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
        hostId,
        "providers.list",
        { native: null },
      );
      rtlRender(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <ProvidersChangedStreamMount />
            <ProvidersSettingsPanel />
          </TooltipProvider>
        </QueryClientProvider>,
      );
      await screen.findByRole("tab", { name: "Profiles & Limits" });
      await waitFor(() => {
        expect(listCalls).toBe(1);
        expect(queryClient.getQueryState(listKey)?.fetchStatus).toBe("idle");
      });
      const initialListReads = messenger.calls.filter(
        (call) => call.method === "providers.list",
      ).length;
      expect(initialListReads).toBe(1);

      const onChanged = providersChangedMock.onChanged;
      if (onChanged === null) {
        throw new Error("providers.changed stream did not open");
      }
      act(() => {
        onChanged("claude-code");
      });
      await waitFor(() => {
        expect(
          messenger.calls.filter((call) => call.method === "providers.list")
            .length,
        ).toBe(initialListReads + 1);
        expect(listCalls).toBe(initialListReads + 1);
        expect(queryClient.getQueryState(listKey)?.fetchStatus).toBe("idle");
        expect(queryClient.getQueryData(listKey)).toEqual(answer);
      });
      expect(initialListReads).toBe(1);
      expectNoProviderLoginRequests(messenger.calls);
    },
  );

  it("opens Add from the Terminal row without starting that ambient profile's login", async () => {
    const hostId = "host-terminal-add-sign-in";
    const terminalProfileId = "terminal-ambient-profile";
    const terminalProfile = profile({
      profileId: terminalProfileId,
      kind: "ambient",
      label: "Terminal account",
      email: "terminal@example.test",
      tier: null,
      authStatus: "authenticated",
      duplicateOfProfileId: null,
      ambientDriftNotice: null,
    });
    const answer: ResponseOfMethod<HostRpcRegistry, "providers.list"> = {
      providers: [
        {
          ...providerState({
            providerId: "claude-code",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/claude",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            nativeCapabilities: FULL_TABS,
            profiles: [terminalProfile],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: {},
            selfOpensBrowser: null,
          },
        },
      ],
      native: null,
      offersSignIns: true,
    };
    const { client, messenger } = buildEnvironmentClient({
      hostId,
      handlers: {
        "providers.list": () => answer,
        "providers.startLogin": () => ({
          url: null,
          started: false,
          profileId: null,
          userCode: null,
          failure: null,
          pending: null,
          pack: null,
          targetRefusal: null,
          acceptsCode: null,
        }),
      },
    });
    providerMocks.liveList = true;
    providerMocks.liveClient = client;
    providerMocks.realStartLogin = true;
    hostScopeMocks.hostId = hostId;
    hostScopeMocks.client = { getActiveHostId: () => hostId };
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId, hostName: "dev-box" },
    });
    recordNegotiatedHostManifest(hostId, {
      "providers.list": { major: 10, minor: 12 },
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 4 },
    });

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    await screen.findByRole("tab", { name: "Profiles & Limits" });
    openProfilesTab();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Sign in to use everywhere",
      }),
    );
    await screen.findByRole("dialog", { name: "Add a profile" });
    expect(
      messenger.calls.filter((call) => call.method === "providers.startLogin"),
    ).toHaveLength(0);

    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await waitFor(() => {
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.startLogin",
        ),
      ).toHaveLength(1);
    });
    const startCall = messenger.calls.find(
      (call) => call.method === "providers.startLogin",
    );
    if (startCall === undefined) {
      throw new Error("providers.startLogin request was not recorded");
    }
    expect(startCall.params).toMatchObject({ profileId: null });
    expect(startCall.params).not.toMatchObject({
      profileId: terminalProfileId,
    });
  });

  beforeEach(() => {
    // The Permissions tab reads the NEGOTIATED `agent.gui.listHarnesses` line
    // (see `permissionsTab`), through the real manifest registry - only the
    // scope's host id is mocked. `9.1` is the line `auto` became expressible
    // on, so this is the ordinary auto-capable host; the cases about the gate
    // record their own manifest over it.
    recordNegotiatedHostManifest(hostScopeMocks.hostId, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    guiHarnessesCatalogMock.data = { harnesses: DEFAULT_CATALOG_HARNESSES };
    useProvidersFocusStore.setState({
      focusHarnessId: null,
      focusTab: null,
    });
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: OPENCODE_CANDIDATES,
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
        providerState({
          providerId: "traycer",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
        providerState({
          providerId: "openrouter",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
      ],
    };
    providerMocks.listResult.isError = false;
    providerMocks.listResult.error = undefined;
    providerMocks.listResult.refetch.mockClear();
    providerMocks.setSelectionMutate.mockClear();
    navigateToSettingsSectionMock.mockClear();
    providerMocks.setEnabledMutate.mockClear();
    providerMocks.setProfileEnabledMutate.mockReset();
    providerMocks.setProfileRecordEnabled.mockReset();
    providerMocks.setProfileRecordEnabled.mockResolvedValue({ kind: "ok" });
    providerMocks.setProfileRecordColor.mockClear();
    providerMocks.setEnvOverrideMutate.mockClear();
    providerMocks.setEnvOverrideVariables.mockClear();
    providerMocks.deleteEnvOverrideMutate.mockClear();
    providerMocks.startLoginMutate.mockReset();
    providerMocks.awaitLoginMutate.mockReset();
    providerMocks.cancelLoginMutate.mockReset();
    providerMocks.cancelLoginPending = false;
    providerMocks.submitLoginCodeMutate.mockReset();
    providerMocks.submitLoginCodeVariables.mockClear();
    providerMocks.submitLoginCodePending = false;
    providerMocks.submitLoginCodeSuccess = false;
    providerMocks.submitLoginCodeData = undefined;
    providerMocks.submitLoginCodeError = null;
    providerMocks.submitLoginCodeMutate.mockImplementation(() => {
      providerMocks.submitLoginCodePending = true;
      providerMocks.submitLoginCodeSuccess = false;
      providerMocks.submitLoginCodeData = undefined;
      providerMocks.submitLoginCodeError = null;
    });
    providerMocks.submitLoginCodeReset.mockReset();
    providerMocks.submitLoginCodeReset.mockImplementation(() => {
      providerMocks.submitLoginCodePending = false;
      providerMocks.submitLoginCodeSuccess = false;
      providerMocks.submitLoginCodeData = undefined;
      providerMocks.submitLoginCodeError = null;
    });
    providerMocks.touchLoginMutate.mockReset();
    providerMocks.touchLoginReset.mockClear();
    providerMocks.openLink.mockClear();
    providerMocks.renameProfileMutate.mockReset();
    providerMocks.renameProfilePending = false;
    providerMocks.renameProfileError = null;
    providerMocks.recolorProfileError = null;
    providerMocks.recolorProfileMutate.mockReset();
    providerMocks.removeProfileMutate.mockReset();
    providerMocks.refreshProviders.mockClear();
    providerMocks.refreshUsageLimits.mockClear();
    settingsFileMocks.unsupportedMethods.clear();
    settingsFileMocks.statusData = undefined;
    settingsFileMocks.statusEnabledArgs.length = 0;
    settingsFileMocks.resetMutate.mockReset();
    settingsFileMocks.resetProviderMutate.mockReset();
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
    hostScopeMocks.hostId = "host-a";
    hostScopeMocks.host = undefined;
    hostScopeMocks.hosts = undefined;
    providerMocks.listReads = 0;
    cloud.withoutComputer = false;
    // Reset alongside the rest: a test that pins an unusable status would
    // otherwise leave every later one scoped to a host with no client.
    hostScopeMocks.status = undefined;
    providerMocks.refreshedHostIds.length = 0;
    providerMocks.ambientBinding = null;
    providerMocks.accountBinding = null;
    providerMocks.probeUsageGate = false;
    hostScopeMocks.client = null;
    providersChangedMock.onChanged = null;
    providersChangedMock.hostId = "host-panel-notification";
    useProvidersFocusStore.getState().clearFocusHarnessId();
    resetHostConnectionRegistryForTest();
  });

  async function openAddThatSignsInButCannotReadTheList(listFailure: Error) {
    let listCalls = 0;
    const signedInProfile = pinProfile({
      profileId: "managed-profile",
      label: "Work",
      kind: "managed",
      enabled: true,
      authStatus: "authenticated",
      aliases: [],
      personNotice: null,
      terminalOnThisComputer: false,
      otherNames: [],
    });
    const existingProfile = pinProfile({
      profileId: "existing-profile",
      label: "Existing",
      kind: "managed",
      enabled: true,
      authStatus: "authenticated",
      aliases: [],
      personNotice: null,
      terminalOnThisComputer: false,
      otherNames: [],
    });
    const claudeCli: ProviderCliCandidate = {
      kind: "bundled",
      path: "/bundled/claude",
      version: "1.0.0",
      available: true,
      versionPending: false,
    };
    const emptyEcho: ProviderMutationCliStateV21 = {
      providerId: "claude-code",
      enabled: true,
      disabledBy: null,
      selected: { kind: "bundled" },
      candidates: [],
      auth: {
        status: "unauthenticated",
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
      profiles: [],
    };
    const listResponse = (
      profiles: readonly ProviderProfile[],
    ): ResponseOfMethod<HostRpcRegistry, "providers.list"> => {
      const state = providerState({
        providerId: "claude-code",
        selected: { kind: "bundled" },
        candidates: [claudeCli],
        envOverrides: [],
        nativeCapabilities: FULL_TABS,
        profiles,
      });
      return {
        providers: [
          {
            ...state,
            loginCapability: {
              oauthArgs: ["auth", "login"],
              token: null,
              codePaste: null,
              terminalLogin: null,
              remoteSafe: {},
              selfOpensBrowser: null,
            },
          },
        ],
        native: null,
        offersSignIns: true,
        profileRecordsEnvironmentId: "record-environment",
      };
    };
    const { client } = buildEnvironmentClient({
      hostId: "host-1",
      handlers: {
        "providers.list": () => {
          listCalls += 1;
          if (listCalls === 2) throw listFailure;
          return listResponse(
            listCalls >= 3
              ? [existingProfile, signedInProfile]
              : [existingProfile],
          );
        },
        "providers.awaitLogin": () => ({
          state: emptyEcho,
          existingProfileId: null,
          codeRejected: false,
          signInRecordingEnded: null,
          refusal: null,
          installation: null,
          profileOutcome: {
            kind: "signed-in",
            profileId: signedInProfile.profileId,
          },
          profileOutcomeEnvironmentId: "record-environment",
        }),
      },
    });
    providerMocks.liveList = true;
    providerMocks.liveClient = client;
    hostScopeMocks.hostId = "host-1";
    hostScopeMocks.client = { getActiveHostId: () => "host-1" };
    recordNegotiatedHostManifest("host-1", {
      "providers.list": { major: 10, minor: 14 },
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 6 },
    });
    providerMocks.startLoginMutate.mockImplementation((_variables, options) => {
      options.onSuccess({
        url: "https://example.test/sign-in",
        started: true,
        profileId: "managed-profile",
      });
    });

    const pageQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    rtlRender(
      <QueryClientProvider client={pageQueryClient}>
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("tab", { name: "Profiles & Limits" });
    openProfilesTab();
    const addProfile = screen.getByRole("button", { name: "Add a profile" });
    expect(addProfile.getAttribute("disabled")).toBeNull();
    fireEvent.click(addProfile);
    await screen.findByRole("dialog", { name: "Add a profile" });
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    return {
      listCalls: () => listCalls,
      pageQueryClient,
      signedInProfile,
      existingProfile,
    };
  }

  const LIST_READ_FAILURES: readonly (readonly [string, () => Error])[] = [
    [
      "an RPC error",
      () =>
        new HostRpcError({
          code: "RPC_ERROR",
          message: "providers.list failed",
          requestId: "req-list-after-named-result",
          method: "providers.list",
          fatalDetails: null,
        }),
    ],
    [
      "the host going away",
      () =>
        new HostRpcError({
          code: "RPC_ERROR",
          message: "The host is restarting.",
          requestId: "req-list-after-named-result-restart",
          method: "providers.list",
          fatalDetails: {
            code: HOST_RESTARTING_FATAL_CODE,
            reason: "The host is restarting.",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: true,
          },
        }),
    ],
  ];

  it.each(LIST_READ_FAILURES)(
    "keeps the Add dialog with Retry after %s reads the list after a named sign-in, and Retry settles the same attempt",
    async (_shape, makeFailure) => {
      const scenario =
        await openAddThatSignsInButCannotReadTheList(makeFailure());
      const dialog = await screen.findByRole("dialog", {
        name: "Add a profile",
      });
      const retry = await within(dialog).findByRole("button", {
        name: "Retry",
      });
      expect(
        within(dialog).getByText("Couldn't load provider state."),
      ).toBeTruthy();
      expect(scenario.listCalls()).toBe(2);
      fireEvent.click(retry);
      expect(await within(dialog).findByText("Signed in as Work")).toBeTruthy();
      expect(scenario.listCalls()).toBe(3);
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("Couldn't load provider state.")).toBeNull();
      const listKey = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
        "host-1",
        "providers.list",
        { native: null },
      );
      expect(
        scenario.pageQueryClient
          .getQueryData<ResponseOfMethod<HostRpcRegistry, "providers.list">>(
            listKey,
          )
          ?.providers.flatMap((state) =>
            state.profiles.map((row) => row.profileId),
          ),
      ).toEqual([
        scenario.existingProfile.profileId,
        scenario.signedInProfile.profileId,
      ]);
    },
  );

  it("shows the page read error once the Add dialog is closed while the list cannot be read", async () => {
    const failure = LIST_READ_FAILURES.at(0);
    if (failure === undefined) throw new Error("No list failure is defined");
    const makeFailure = failure[1];
    await openAddThatSignsInButCannotReadTheList(makeFailure());
    const dialog = await screen.findByRole("dialog", {
      name: "Add a profile",
    });
    await within(dialog).findByRole("button", { name: "Retry" });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const unreadable = await screen.findAllByText(
      "Couldn't load provider state.",
    );
    expect(unreadable).toHaveLength(1);
    expect(unreadable[0]?.closest('[role="dialog"]')).toBeNull();
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
  });

  it("keeps the editor with Retry after Sign in again cannot read the named profile, and Retry settles the same attempt", async () => {
    let listCalls = 0;
    let awaitCalls = 0;
    const existingProfile = profile({
      profileId: "existing-profile",
      kind: "managed",
      label: "Work",
      email: "work@example.test",
      tier: "Pro",
      authStatus: "authenticated",
      duplicateOfProfileId: null,
      ambientDriftNotice: null,
    });
    const updatedProfile = profile({
      profileId: existingProfile.profileId,
      kind: "managed",
      label: "Work",
      email: "new@example.test",
      tier: "Pro",
      authStatus: "authenticated",
      duplicateOfProfileId: null,
      ambientDriftNotice: null,
    });
    const signedInProfile = profile({
      profileId: "new-profile",
      kind: "managed",
      label: "Personal",
      email: "personal@example.test",
      tier: "Pro",
      authStatus: "authenticated",
      duplicateOfProfileId: null,
      ambientDriftNotice: null,
    });
    const candidate: ProviderCliCandidate = {
      kind: "bundled",
      path: "/bundled/claude",
      version: "1.0.0",
      available: true,
      versionPending: false,
    };
    const listResponse = (
      profiles: readonly ProviderProfile[],
    ): ResponseOfMethod<HostRpcRegistry, "providers.list"> => ({
      providers: [
        {
          ...providerState({
            providerId: "claude-code",
            selected: { kind: "bundled" },
            candidates: [candidate],
            envOverrides: [],
            nativeCapabilities: FULL_TABS,
            profiles,
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
      native: null,
      offersSignIns: true,
      profileRecordsEnvironmentId: "record-environment",
    });
    const echoState = (
      profiles: readonly ProviderProfile[],
    ): ProviderMutationCliStateV21 => ({
      providerId: "claude-code",
      enabled: true,
      disabledBy: null,
      selected: { kind: "bundled" },
      candidates: [candidate],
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
      profiles: [...profiles],
    });
    const { client } = buildEnvironmentClient({
      hostId: "host-reauth-page",
      handlers: {
        "providers.list": () => {
          listCalls += 1;
          if (listCalls === 3) throw new Error("list read failed");
          if (listCalls === 1) return listResponse([existingProfile]);
          if (listCalls === 2) return listResponse([updatedProfile]);
          return listResponse([updatedProfile, signedInProfile]);
        },
        "providers.awaitLogin": () => {
          awaitCalls += 1;
          return awaitCalls === 1
            ? {
                state: echoState([updatedProfile]),
                existingProfileId: null,
                codeRejected: false,
                signInRecordingEnded: null,
                refusal: null,
                installation: null,
                profileOutcome: null,
              }
            : {
                state: echoState([updatedProfile]),
                existingProfileId: null,
                codeRejected: false,
                signInRecordingEnded: null,
                refusal: null,
                installation: null,
                profileOutcome: {
                  kind: "signed-in",
                  profileId: signedInProfile.profileId,
                },
                profileOutcomeEnvironmentId: "record-environment",
              };
        },
      },
    });
    providerMocks.liveList = true;
    providerMocks.liveClient = client;
    hostScopeMocks.hostId = "host-reauth-page";
    hostScopeMocks.client = { getActiveHostId: () => "host-reauth-page" };
    useSettingsEnvironmentPickStore.setState({
      pick: {
        kind: "local",
        hostId: "host-reauth-page",
        hostName: "dev-box",
      },
    });
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "claude",
      hostId: "host-reauth-page",
      profileId: existingProfile.profileId,
      startSignIn: true,
    });
    recordNegotiatedHostManifest("host-reauth-page", {
      "providers.list": { major: 10, minor: 14 },
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 6 },
    });
    providerMocks.startLoginMutate.mockImplementation((variables, options) => {
      options.onSuccess({
        url: "https://example.test/sign-in",
        started: true,
        profileId: variables.profileId,
      });
    });

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    rtlRender(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("dialog", { name: /^Sign in to / });
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
      expect(awaitCalls).toBe(1);
      expect(listCalls).toBe(2);
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Sign in again" }),
    );
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(2);
      expect(awaitCalls).toBe(2);
      expect(listCalls).toBe(3);
    });
    const editor = await screen.findByRole("dialog", {
      name: /^Sign in to /,
    });
    const retry = await within(editor).findByRole("button", { name: "Retry" });
    expect(
      within(editor).getByText("Couldn't load provider state."),
    ).toBeTruthy();
    expect(listCalls).toBe(3);
    fireEvent.click(retry);
    expect(
      await within(editor).findByRole("button", { name: "Keep new account" }),
    ).toBeTruthy();
    expect(listCalls).toBe(4);
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Couldn't load provider state.")).toBeNull();
  });

  afterEach(() => {
    // Unconditional and before `cleanup()`: the ambient re-poll tests opt into
    // fake timers mid-test, and a leaked fake clock would strand every later
    // test's timers (and Testing Library's own unmount work).
    vi.useRealTimers();
    resetNegotiatedManifests();
    useProvidersFocusStore.getState().clearFocusHarnessId();
    cleanup();
    useProvidersFocusStore.setState({
      focusHarnessId: null,
      focusHostId: null,
      focusProfileId: null,
      startSignIn: false,
      focusTab: null,
    });
    useDesktopDialogStore.setState({
      activeDialog: null,
      reportIssueAvailable: false,
      reportIssueContext: null,
    });
  });

  /** Codex with two accounts, Side first and Work second. */
  function listCodexProfiles(
    removed: ReadonlyArray<{
      readonly providerId: string;
      readonly profileId: string;
      readonly aliases: readonly string[];
    }>,
  ): void {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
          profiles: [
            pinProfile({
              profileId: "side-row",
              label: "Side",
              kind: "managed",
              enabled: true,
              authStatus: "authenticated",
              aliases: [],
              personNotice: null,
              terminalOnThisComputer: false,
              otherNames: [],
            }),
            pinProfile({
              profileId: "work-row",
              label: "Work",
              kind: "managed",
              enabled: true,
              authStatus: "authenticated",
              aliases: ["alias-work"],
              personNotice: null,
              terminalOnThisComputer: false,
              otherNames: [],
            }),
          ],
        }),
      ],
      removedProfiles: [...removed],
    };
  }

  function focusCodexProfiles(input: {
    readonly profileId: string;
    readonly removed: ReadonlyArray<{
      readonly providerId: string;
      readonly profileId: string;
      readonly aliases: readonly string[];
    }>;
  }): void {
    listCodexProfiles(input.removed);
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "codex",
      hostId: "host-a",
      profileId: input.profileId,
      startSignIn: false,
    });
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    openProfilesTab();
  }

  function currentProfileLabel(): string | null {
    return screen
      .getByRole("menuitem", { current: true })
      .getAttribute("aria-label");
  }

  it("a focus intent with an alias id selects the canonical row", () => {
    focusCodexProfiles({ profileId: "alias-work", removed: [] });
    expect(
      screen.getByRole("button", { name: "Codex profile: Work" }),
    ).toBeDefined();
    expect(currentProfileLabel()).toBe("Work");
  });

  it("a focus intent with a removed id opens on the first row", () => {
    focusCodexProfiles({
      profileId: "gone-row",
      removed: [
        removedEntry({
          providerId: "codex",
          profileId: "gone-row",
          aliases: [],
        }),
      ],
    });
    expect(
      screen.getByRole("button", { name: "Codex profile: Side" }),
    ).toBeDefined();
    expect(currentProfileLabel()).toBe("Side");
  });

  it("a focus intent with an unknown id opens on the first row", () => {
    focusCodexProfiles({ profileId: "missing-id", removed: [] });
    expect(
      screen.getByRole("button", { name: "Codex profile: Side" }),
    ).toBeDefined();
    expect(currentProfileLabel()).toBe("Side");
  });

  it("refuses a profile intent whose target host is not the one on screen", () => {
    // The target was unreachable or plan-gated, so its rail never mounted and
    // the harness/profile/sign-in halves stayed armed. Splitting the host half
    // off (so an unreachable target could not re-yank the scope forever) threw
    // away WHICH host they belonged to — and the next reachable host the user
    // picked consumed them, in the worst case starting an automatic sign-in
    // there. The retained target is what makes the remainder refusable.
    useProvidersFocusStore.setState({
      focusHarnessId: "cursor",
      focusHostId: null,
      focusTargetHostId: "host-that-needs-reauth",
      focusProfileId: "profile-1",
      startSignIn: true,
    });
    hostScopeMocks.hostId = "some-other-host";
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: OPENCODE_CANDIDATES,
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: CURSOR_TABS,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    // Not consumed here: the pane stays on the rail's first provider rather
    // than opening the deep link's target on the wrong machine. The probe is
    // that provider's DEFAULT tab, which is the first entry of
    // PROVIDER_TAB_ORDER it supports - "Profiles & Limits" here, since
    // FULL_TABS advertises `usage` and `providerState` leaves the API key
    // unsupported so no Account tab precedes it.
    expect(
      screen
        .getByRole("tab", { name: "Profiles & Limits" })
        .getAttribute("data-state"),
    ).toBe("active");
    expect(screen.queryByTestId("provider-mcp-tab")).toBeNull();
    // ...and it is cancelled rather than left armed for the next host.
    expect(useProvidersFocusStore.getState().focusHarnessId).toBeNull();
    expect(useProvidersFocusStore.getState().focusProfileId).toBeNull();
    expect(useProvidersFocusStore.getState().startSignIn).toBe(false);
  });

  /** Two computers with Local rows; Settings shows host-a's. */
  function listTwoComputers(): void {
    hostScopeMocks.hosts = [
      hostScopeOptionFixture({ hostId: "host-a" }),
      hostScopeOptionFixture({
        hostId: "host-b",
        isLocalMachine: false,
        isActive: false,
      }),
    ];
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "host-a", hostName: "host-a" },
    });
  }

  it("enters no other computer when no deep link names one", () => {
    listTwoComputers();
    const acts = useSettingsEnvironmentPickStore.getState().acts;

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().acts).toBe(acts);
    expect(screen.queryByTestId("providers-deep-link-pending")).toBeNull();
  });

  it("moves Settings to a deep link's computer before any rail can take the rest of the link", () => {
    // A rail takes the link on mount. One mounted for the computer on screen
    // would spend a link naming another there (in the worst case starting a
    // sign-in on the wrong machine), so nothing below the page mounts until
    // Settings is on the link's computer.
    listTwoComputers();
    listCodexProfiles([]);
    const order: string[] = [];
    const stops = [
      useSettingsHostScopeStore.subscribe((state, prev) => {
        if (state.pendingHostId !== null && prev.pendingHostId === null) {
          order.push(`entry:${state.pendingHostId}`);
        }
      }),
      useSettingsEnvironmentPickStore.subscribe((state, prev) => {
        if (state.pick !== prev.pick && state.pick?.kind === "local") {
          order.push(`pick:${state.pick.hostId}`);
        }
      }),
      useProvidersFocusStore.subscribe((state, prev) => {
        if (prev.focusProfileId !== null && state.focusProfileId === null) {
          order.push("link-taken");
        }
      }),
    ];
    onTestFinished(() => {
      for (const stop of stops) stop();
    });
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "codex",
      hostId: "host-b",
      profileId: "work-row",
      startSignIn: false,
    });

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    openProfilesTab();

    expect(order).toEqual(["entry:host-b", "pick:host-b", "link-taken"]);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "host-b",
      hostName: "host-b",
    });
    // host-b's rail took it: a rail for another computer refuses the link and
    // opens on the first row.
    expect(currentProfileLabel()).toBe("Work");
  });

  it("supersedes an earlier host entry when a link names the computer already shown", async () => {
    listTwoComputers();
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };
    carryViewedHostIntoSettingsScope("host-b");
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "codex",
      hostId: "host-a",
      profileId: "managed-1",
      startSignIn: true,
    });
    render(<PickedProvidersPage />);
    await waitFor(() =>
      expect(providerMocks.startLoginMutate).toHaveBeenCalled(),
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toMatchObject({
      kind: "local",
      hostId: "host-a",
    });
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
  });

  it("applies a deep link armed AFTER mount — the keep-alive case", () => {
    // The top-level keep-alive host retains this panel while its tab is
    // hidden, so a re-auth banner click arms the intent against an
    // already-mounted panel: there is no fresh mount to capture it.
    listTwoComputers();
    listCodexProfiles([]);
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    act(() => {
      useProvidersFocusStore.getState().setProfileFocus({
        harnessId: "codex",
        hostId: "host-b",
        profileId: "work-row",
        startSignIn: false,
      });
    });
    openProfilesTab();

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "host-b",
      hostName: "host-b",
    });
    expect(currentProfileLabel()).toBe("Work");
    expect(useProvidersFocusStore.getState().focusHostId).toBeNull();
  });

  /**
   * Settings' source rule per pick (`PersonalPageFrame`): a team's page reads
   * the cloud, a Local row's page reads its computer.
   */
  function PickedProvidersPage(): ReactNode {
    const pick = useEnvironmentPick();
    const source: ConfigurationSource =
      pick.kind === "team"
        ? {
            kind: "pool",
            configuration: "team",
            environmentId: pick.environmentId,
            roomId: "team-room",
            providerHandle: null,
            effectiveRole: "editor",
          }
        : { kind: "host" };
    return (
      <ConfigurationSourceContext.Provider value={source}>
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </ConfigurationSourceContext.Provider>
    );
  }

  /** The window last showed a team's Providers; host-a has a Local row. */
  function rememberTeamPage(): void {
    hostScopeMocks.hosts = [hostScopeOptionFixture({ hostId: "host-a" })];
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "team-env" },
    });
  }

  it("opens a chat's Sign in on its computer's own Providers rather than a remembered team, and signs in there", async () => {
    rememberTeamPage();
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };
    // What the chat banner's Sign in writes for an account on host-a.
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "codex",
      hostId: "host-a",
      profileId: "managed-1",
      startSignIn: true,
    });

    render(<PickedProvidersPage />);

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "host-a",
      hostName: "host-a",
    });
    expect(screen.queryByTestId("environment-providers-page")).toBeNull();
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledWith(
        {
          providerId: "codex",
          profileId: "managed-1",
          createProfile: null,
          holderId: null,
          target: null,
        },
        expect.anything(),
      );
    });
  });

  it("opens the model picker's account link on its computer's own Providers rather than a remembered team", () => {
    rememberTeamPage();
    listCodexProfiles([]);
    // What the model picker's account settings link writes.
    const focus = useProvidersFocusStore.getState();
    focus.setProfileFocus({
      harnessId: "codex",
      hostId: "host-a",
      profileId: "work-row",
      startSignIn: false,
    });
    focus.setFocusTab("usage");

    render(<PickedProvidersPage />);

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "host-a",
      hostName: "host-a",
    });
    expect(currentProfileLabel()).toBe("Work");
    expect(providerMocks.startLoginMutate).not.toHaveBeenCalled();
  });

  /** The desktop sidebar's host scope, which also places a Settings host entry. */
  function SettingsSidebarEntry(): ReactNode {
    useSettingsHostEntry();
    return null;
  }

  it("holds a provider link naming no computer for the computer Settings is entering, then opens it there", () => {
    rememberTeamPage();
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: OPENCODE_CANDIDATES,
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: CURSOR_TABS,
        }),
      ],
    };
    // What Usage's Manage provider writes for Cursor as host-a shows it.
    useProvidersFocusStore.getState().setFocusHarnessId("cursor");
    carryViewedHostIntoSettingsScope("host-a");

    render(
      <>
        <SettingsSidebarEntry />
        <PickedProvidersPage />
      </>,
    );

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "host-a",
      hostName: "host-a",
    });
    expect(railProviderRow(/^Cursor/, false).getAttribute("aria-current")).toBe(
      "true",
    );
    expect(environmentPage.drawn).toBe(false);
  });

  /** host-a's status read: the read before the link fails, then `later`. */
  async function seedFailedStatusRead(
    queryClient: QueryClient,
    later: "answers" | "fails",
  ): Promise<{ readonly reads: () => number }> {
    // A computer that serves its status is placed only once it answers.
    recordNegotiatedHostManifest("host-a", {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
      "environment.status": { major: 1, minor: 1 },
    });
    let reads = 0;
    await queryClient.prefetchQuery({
      queryKey: hostQueryKeys.method<HostRpcRegistry, "environment.status">(
        "host-a",
        "environment.status",
        {},
      ),
      queryFn: () => {
        reads += 1;
        return reads === 1 || later === "fails"
          ? Promise.reject(new Error("host-a did not answer"))
          : Promise.resolve(environmentStatusFixture({}));
      },
    });
    return { reads: () => reads };
  }

  it("reads a computer's status again before a chat's Sign in gives up on it", async () => {
    rememberTeamPage();
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const status = await seedFailedStatusRead(queryClient, "answers");
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "codex",
      hostId: "host-a",
      profileId: "managed-1",
      startSignIn: true,
    });

    rtlRender(
      <QueryClientProvider client={queryClient}>
        <PickedProvidersPage />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: "codex",
          profileId: "managed-1",
        }),
        expect.anything(),
      );
    });
    expect(status.reads()).toBe(2);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "host-a",
      hostName: "host-a",
    });
  });

  it("leaves Settings where it was when the read for a chat's Sign in fails", async () => {
    rememberTeamPage();
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const status = await seedFailedStatusRead(queryClient, "fails");
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "codex",
      hostId: "host-a",
      profileId: "managed-1",
      startSignIn: true,
    });

    rtlRender(
      <QueryClientProvider client={queryClient}>
        <PickedProvidersPage />
      </QueryClientProvider>,
    );

    await screen.findByTestId("environment-providers-page");
    expect(status.reads()).toBe(2);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "team-env",
    });
    expect(providerMocks.startLoginMutate).not.toHaveBeenCalled();
  });

  it("gates the provider-list-error report action on capability and never forwards the raw host error", () => {
    providerMocks.listResult.isError = true;
    providerMocks.listResult.error = {
      message: "secret-token-should-never-render",
      code: "RPC_ERROR",
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByText(/secret-token-should-never-render/)).toBeNull();
    // Capability-gated off by default.
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    expect(useDesktopDialogStore.getState()).toMatchObject({
      activeDialog: "report-issue",
      reportIssueContext: {
        title: "Couldn't load provider state",
        message: null,
        code: "RPC_ERROR",
        source: "Providers",
      },
    });
  });

  it("shows connecting copy, not the failure card, while a remote host's transport is still dialing", () => {
    hostScopeMocks.host = hostScopeOptionFixture({
      hostId: "host-a",
      isLocalMachine: false,
    });
    providerMocks.listResult.isError = true;
    // The pre-send "session not ready" rejection every host-scoped query gets
    // while the remote session's first dial is still in flight.
    providerMocks.listResult.error = new RetryableTransportError({
      replaySafetyFromKey: false,
      code: "RPC_ERROR",
      message: "Remote session is not ready",
      requestId: "req-1",
      method: "providers.list",
      fatalDetails: null,
    });

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByText("Connecting to the remote host…")).toBeDefined();
    expect(screen.queryByText(/Couldn't reach the host/)).toBeNull();
    expect(screen.queryByText(/Couldn't load provider state/)).toBeNull();
  });

  async function openAddProfileWithPendingAwait(listFailure: Error) {
    const hostId = "host-await-list-retention";
    let listCalls = 0;
    const candidate: ProviderCliCandidate = {
      kind: "bundled",
      path: "/bundled/claude",
      version: "1.0.0",
      available: true,
      versionPending: false,
    };
    const existingProfile = pinProfile({
      profileId: "existing-profile",
      label: "Existing",
      kind: "managed",
      enabled: true,
      authStatus: "authenticated",
      aliases: [],
      personNotice: null,
      terminalOnThisComputer: false,
      otherNames: [],
    });
    const listResponse: ResponseOfMethod<HostRpcRegistry, "providers.list"> = {
      providers: [
        {
          ...providerState({
            providerId: "claude-code",
            selected: { kind: "bundled" },
            candidates: [candidate],
            envOverrides: [],
            nativeCapabilities: FULL_TABS,
            profiles: [existingProfile],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: {},
            selfOpensBrowser: null,
          },
        },
      ],
      native: null,
      offersSignIns: true,
      profileRecordsEnvironmentId: "record-environment",
    };
    const { client, messenger } = buildEnvironmentClient({
      hostId,
      handlers: {
        "providers.list": () => {
          listCalls += 1;
          if (listCalls > 1) throw listFailure;
          return listResponse;
        },
        "providers.awaitLogin": () =>
          new Promise<
            ResponseOfMethod<HostRpcRegistry, "providers.awaitLogin">
          >(() => undefined),
      },
    });
    providerMocks.liveList = true;
    providerMocks.liveClient = client;
    hostScopeMocks.hostId = hostId;
    hostScopeMocks.client = { getActiveHostId: () => hostId };
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId, hostName: "dev-box" },
    });
    recordNegotiatedHostManifest(hostId, {
      "providers.list": { major: 10, minor: 14 },
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 6 },
    });
    providerMocks.startLoginMutate.mockImplementation((_variables, options) => {
      options.onSuccess({
        url: "https://example.test/sign-in",
        started: true,
        profileId: "pending-profile",
      });
    });

    const pageQueryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    rtlRender(
      <QueryClientProvider client={pageQueryClient}>
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("tab", { name: "Profiles & Limits" });
    openProfilesTab();
    expect(railProviderRow(/^Claude Code/, false)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    await screen.findByRole("dialog", { name: "Add a profile" });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => {
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.awaitLogin",
        ),
      ).toHaveLength(1);
      expect(
        pageQueryClient.isMutating({
          mutationKey: providersMutationKeys.awaitLogin(),
        }),
      ).toBe(1);
    });

    const listQuery = pageQueryClient
      .getQueryCache()
      .findAll()
      .find((query) => query.queryKey.includes("providers.list"));
    if (listQuery === undefined)
      throw new Error("providers.list query was not cached");
    const listKey = listQuery.queryKey;
    return { listKey, listCalls: () => listCalls, messenger, pageQueryClient };
  }

  async function refetchWaitingPanelList(scenario: {
    readonly listKey: readonly unknown[];
    readonly listCalls: () => number;
    readonly pageQueryClient: QueryClient;
  }): Promise<void> {
    await scenario.pageQueryClient.refetchQueries({
      queryKey: scenario.listKey,
      exact: true,
    });
    await waitFor(() => {
      expect(scenario.listCalls()).toBeGreaterThan(1);
    });
  }

  it.each([
    [
      "an ambiguous transport drop",
      () =>
        new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "The host connection ended.",
          requestId: "req-list-await-drop",
          method: "providers.list",
          fatalDetails: null,
        }),
    ],
    [
      "a planned host restart",
      () =>
        new HostRpcError({
          code: "RPC_ERROR",
          message: "The host is restarting.",
          requestId: "req-list-await-restart",
          method: "providers.list",
          fatalDetails: {
            code: HOST_RESTARTING_FATAL_CODE,
            reason: "The host is restarting.",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: true,
          },
        }),
    ],
  ])(
    "keeps the open sign-in dialog after %s while that host's read is lost",
    async (_shape, makeFailure) => {
      const scenario = await openAddProfileWithPendingAwait(makeFailure());
      await refetchWaitingPanelList(scenario);

      expect(
        scenario.pageQueryClient.getMutationCache().find({
          mutationKey: providersMutationKeys.awaitLogin(),
          exact: true,
        })?.state.context,
      ).toEqual({ hostId: "host-await-list-retention" });
      expect(railProviderRow(/^Claude Code/, true)).toBeDefined();
      expect(
        screen.getByRole("dialog", { name: "Add a profile" }),
      ).toBeDefined();
      expect(screen.queryByText(/Couldn't reach the host/)).toBeNull();
    },
  );

  it("shows the generic list error even while a same-host sign-in is pending", async () => {
    providerMocks.listResult.isError = true;
    providerMocks.listResult.error = {
      message: "The provider settings read failed.",
      code: "RPC_ERROR",
    };
    const pageQueryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    rtlRender(
      <QueryClientProvider client={pageQueryClient}>
        <PendingAwaitLoginMutation hostId="host-a" />
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Start pending await login" }),
    );
    await waitFor(() => {
      expect(
        pageQueryClient.isMutating({
          mutationKey: providersMutationKeys.awaitLogin(),
        }),
      ).toBe(1);
    });

    expect(screen.getByText(/Couldn't load provider state/)).toBeDefined();
    expect(screen.queryByText(/Couldn't reach the host/)).toBeNull();
  });

  it("does not keep a transport-failed list for a sign-in waiting on another host", async () => {
    providerMocks.listResult.isError = true;
    providerMocks.listResult.error = new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "The host connection ended.",
      requestId: "req-other-host-list-drop",
      method: "providers.list",
      fatalDetails: null,
    });
    const pageQueryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    rtlRender(
      <QueryClientProvider client={pageQueryClient}>
        <PendingAwaitLoginMutation hostId="host-b" />
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Start pending await login" }),
    );
    await waitFor(() => {
      expect(
        pageQueryClient.isMutating({
          mutationKey: providersMutationKeys.awaitLogin(),
        }),
      ).toBe(1);
    });

    expect(screen.getByText(/Couldn't reach the host/)).toBeDefined();
    expect(screen.queryByText(/Couldn't load provider state/)).toBeNull();
  });

  it("shows a reach-failure card with Retry for an EXHAUSTED local transport failure", () => {
    // A spinner is a promise that something will refetch, and on a local host
    // nothing can keep it. The remote path has the messenger's own binding,
    // whose ready boundary invalidates this query; a local host has no such
    // binding, `useHostQuery` pins `retry: false`, and by the time this error
    // surfaces the retry wrapper has already spent its budget - its final
    // attempt rethrows unchanged, so the class says what the failure WAS, not
    // that anything is still retrying. Showing "Reconnecting…" here parked the
    // panel on a permanent spinner. The card says the host could not be
    // reached, never that it is out of date, and offers Retry; a reach failure
    // is not a defect in the app, so it offers no Report issue.
    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    providerMocks.listResult.isError = true;
    providerMocks.listResult.error = new RetryableTransportError({
      replaySafetyFromKey: false,
      code: "RPC_ERROR",
      message: "Local host connection is not ready",
      requestId: "req-2",
      method: "providers.list",
      fatalDetails: null,
    });

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByText("Reconnecting to the host…")).toBeNull();
    expect(screen.queryByText("Connecting to the remote host…")).toBeNull();
    expect(screen.getByText(/Couldn't reach the host/)).toBeDefined();
    expect(screen.queryByText(/Couldn't load provider state/)).toBeNull();
    expect(screen.queryByText(/The host may need to be updated/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(providerMocks.listResult.refetch).toHaveBeenCalledTimes(1);
  });

  it("shows a reach-failure card with Retry for an AMBIGUOUS post-send transport drop", () => {
    providerMocks.listResult.isError = true;
    // The base class, not the retryable subclass: the request frame WAS on the
    // wire when the socket died, so nothing may assume it resolves itself.
    // `useHostQuery` pins `retry: false` and no recovery event is owed, so
    // showing this as "connecting" parks the panel on a spinner forever. It
    // gets the same reach-failure card and Retry as the exhausted case.
    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    providerMocks.listResult.error = new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "The connection dropped before a response arrived",
      requestId: "req-3",
      method: "providers.list",
      fatalDetails: null,
    });

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByText("Reconnecting to the host…")).toBeNull();
    expect(screen.queryByText("Connecting to the remote host…")).toBeNull();
    expect(screen.getByText(/Couldn't reach the host/)).toBeDefined();
    expect(screen.queryByText(/Couldn't load provider state/)).toBeNull();
    expect(screen.queryByText(/The host may need to be updated/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(providerMocks.listResult.refetch).toHaveBeenCalledTimes(1);
  });

  it("shows the read-fault copy and a Retry action instead of the generic card on a provider-settings-unreadable rejection (H9)", () => {
    providerMocks.listResult.isError = true;
    providerMocks.listResult.error = {
      message: `${PROVIDER_SETTINGS_UNREADABLE_MESSAGE_PREFIX}: EIO reading config/provider-overrides.json`,
      code: "RPC_ERROR",
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByText(PROVIDER_SETTINGS_UNREADABLE_COPY)).toBeDefined();
    expect(screen.queryByText(/Couldn't load provider state/)).toBeNull();
    expect(screen.queryByText(/Couldn't reach the host/)).toBeNull();
    const retryButton = screen.getByRole("button", { name: "Retry" });
    expect(retryButton).toBeDefined();

    fireEvent.click(retryButton);
    expect(providerMocks.listResult.refetch).toHaveBeenCalled();
  });

  it("shows the generic load-failure card with Retry and Report issue for an unrelated providers.list rejection", () => {
    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    providerMocks.listResult.isError = true;
    providerMocks.listResult.error = {
      message: "secret-token-should-never-render",
      code: "RPC_ERROR",
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByText(/Couldn't load provider state/)).toBeDefined();
    expect(screen.queryByText(PROVIDER_SETTINGS_UNREADABLE_COPY)).toBeNull();
    expect(screen.queryByText(/Couldn't reach the host/)).toBeNull();
    expect(screen.queryByText(/The host may need to be updated/)).toBeNull();
    expect(screen.getByRole("button", { name: "Report issue" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(providerMocks.listResult.refetch).toHaveBeenCalledTimes(1);
  });

  it("shows only the host-update message for E_HOST_UNSUPPORTED, with no Retry and no Report issue", () => {
    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    providerMocks.listResult.isError = true;
    providerMocks.listResult.error = {
      message: "providers.list is unsupported by this host",
      code: "E_HOST_UNSUPPORTED",
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByText(HOST_UNSUPPORTED_MESSAGE)).toBeDefined();
    expect(screen.queryByText(/Couldn't load provider state/)).toBeNull();
    expect(screen.queryByText(/Couldn't reach the host/)).toBeNull();
    expect(screen.queryByText(/The host may need to be updated/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
  });

  it("shows one Connect a computer button and reads no providers when Traycer cloud has no computer to read", () => {
    cloud.withoutComputer = true;
    hostScopeMocks.host = null;

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      screen.getAllByRole("button", { name: "Connect a computer" }),
    ).toHaveLength(1);
    expect(screen.queryByText(HOST_UNSUPPORTED_MESSAGE)).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(providerMocks.listReads).toBe(0);
  });

  describe("Reset provider settings", () => {
    const READ_FAULT_MESSAGE = `${PROVIDER_SETTINGS_UNREADABLE_MESSAGE_PREFIX}: EIO reading config/provider-overrides.json`;

    function renderPanel(): void {
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
    }

    function failListWithReadFault(): void {
      providerMocks.listResult.isError = true;
      providerMocks.listResult.error = {
        message: READ_FAULT_MESSAGE,
        code: "RPC_ERROR",
      };
    }

    function openResetDialog(): HTMLElement {
      fireEvent.click(
        screen.getByRole("button", { name: PROVIDER_SETTINGS_RESET_LABEL }),
      );
      return screen.getByRole("dialog", {
        name: PROVIDER_SETTINGS_RESET_TITLE,
      });
    }

    it("offers the reset above the providers when the host reports the whole settings file unreadable", () => {
      settingsFileMocks.statusData = {
        unreadable: true,
        unreadableProviderIds: [],
      };

      renderPanel();

      const alert = screen.getByRole("alert");
      expect(
        within(alert).getByText(PROVIDER_SETTINGS_UNUSABLE_COPY),
      ).toBeDefined();
      expect(
        within(alert).getByRole("button", {
          name: PROVIDER_SETTINGS_RESET_LABEL,
        }),
      ).toBeDefined();
      const providers = desktopProviderNav(false);
      expect(
        alert.compareDocumentPosition(providers) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("offers no reset when the status answer is not unreadable (one malformed row, or a healthy file)", () => {
      settingsFileMocks.statusData = {
        unreadable: false,
        unreadableProviderIds: [],
      };

      renderPanel();

      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByText(PROVIDER_SETTINGS_UNUSABLE_COPY)).toBeNull();
      expect(
        screen.queryByRole("button", { name: PROVIDER_SETTINGS_RESET_LABEL }),
      ).toBeNull();
    });

    it("offers the reset beside Retry on the read-fault card", () => {
      failListWithReadFault();

      renderPanel();

      expect(screen.getByText(PROVIDER_SETTINGS_UNREADABLE_COPY)).toBeDefined();
      expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
      expect(
        screen.getByRole("button", { name: PROVIDER_SETTINGS_RESET_LABEL }),
      ).toBeDefined();
    });

    it.each([
      [["providers.settingsFile.status"]],
      [
        [
          "providers.settingsFile.reset",
          "providers.settingsFile.resetProvider",
        ],
      ],
    ])(
      "offers no reset and never asks for the status when the host does not advertise %j",
      (missing) => {
        for (const method of missing) {
          settingsFileMocks.unsupportedMethods.add(method);
        }
        settingsFileMocks.statusData = {
          unreadable: true,
          unreadableProviderIds: [],
        };

        renderPanel();

        expect(screen.queryByRole("alert")).toBeNull();
        expect(
          screen.queryByRole("button", { name: PROVIDER_SETTINGS_RESET_LABEL }),
        ).toBeNull();
        expect(settingsFileMocks.statusEnabledArgs).not.toContain(true);
      },
    );

    it("offers no reset on the read-fault card when the host does not advertise the methods", () => {
      settingsFileMocks.unsupportedMethods.add("providers.settingsFile.status");
      settingsFileMocks.unsupportedMethods.add("providers.settingsFile.reset");
      settingsFileMocks.unsupportedMethods.add(
        "providers.settingsFile.resetProvider",
      );
      failListWithReadFault();

      renderPanel();

      expect(screen.getByText(PROVIDER_SETTINGS_UNREADABLE_COPY)).toBeDefined();
      expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
      expect(
        screen.queryByRole("button", { name: PROVIDER_SETTINGS_RESET_LABEL }),
      ).toBeNull();
      expect(settingsFileMocks.statusEnabledArgs).not.toContain(true);
    });

    it("asks for consent in a dialog and sends nothing until it is confirmed", () => {
      settingsFileMocks.statusData = {
        unreadable: true,
        unreadableProviderIds: [],
      };
      renderPanel();

      const dialog = openResetDialog();

      expect(
        within(dialog).getByText(PROVIDER_SETTINGS_RESET_CONSENT),
      ).toBeDefined();
      expect(settingsFileMocks.resetMutate).not.toHaveBeenCalled();
    });

    it("sends nothing when the dialog is cancelled", () => {
      settingsFileMocks.statusData = {
        unreadable: true,
        unreadableProviderIds: [],
      };
      renderPanel();

      const dialog = openResetDialog();
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

      expect(settingsFileMocks.resetMutate).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("dialog", { name: PROVIDER_SETTINGS_RESET_TITLE }),
      ).toBeNull();
    });

    it("sends exactly one reset with empty params on confirm, and closes the dialog once it settles", () => {
      settingsFileMocks.statusData = {
        unreadable: true,
        unreadableProviderIds: [],
      };
      renderPanel();

      const dialog = openResetDialog();
      fireEvent.click(
        within(dialog).getByRole("button", {
          name: PROVIDER_SETTINGS_RESET_LABEL,
        }),
      );

      expect(settingsFileMocks.resetMutate).toHaveBeenCalledTimes(1);
      const call = settingsFileMocks.resetMutate.mock.calls.at(0);
      if (call === undefined) throw new Error("Expected a reset request.");
      expect(call[0]).toEqual({});
      act(() => {
        call[1].onSettled();
      });
      expect(
        screen.queryByRole("dialog", { name: PROVIDER_SETTINGS_RESET_TITLE }),
      ).toBeNull();
    });

    it("sends the reset from the read-fault card too", () => {
      failListWithReadFault();
      renderPanel();

      const dialog = openResetDialog();
      fireEvent.click(
        within(dialog).getByRole("button", {
          name: PROVIDER_SETTINGS_RESET_LABEL,
        }),
      );

      expect(settingsFileMocks.resetMutate).toHaveBeenCalledTimes(1);
      expect(settingsFileMocks.resetMutate.mock.calls.at(0)?.[0]).toEqual({});
    });

    describe("one unreadable provider row", () => {
      const LABEL = PROVIDER_DISPLAY_NAMES.opencode;

      it("offers that provider's own reset above the providers, and not the whole-file reset", () => {
        settingsFileMocks.statusData = {
          unreadable: false,
          unreadableProviderIds: ["opencode"],
        };

        renderPanel();

        const alert = screen.getByRole("alert");
        expect(
          within(alert).getByText(providerRowUnreadableCopy(LABEL)),
        ).toBeDefined();
        expect(
          within(alert).getByRole("button", {
            name: providerRowResetLabel(LABEL),
          }),
        ).toBeDefined();
        expect(
          screen.queryByRole("button", { name: PROVIDER_SETTINGS_RESET_LABEL }),
        ).toBeNull();
        const providers = desktopProviderNav(false);
        expect(
          alert.compareDocumentPosition(providers) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      });

      it("sends one reset naming only that provider on confirm, and closes the dialog once it settles", () => {
        settingsFileMocks.statusData = {
          unreadable: false,
          unreadableProviderIds: ["opencode"],
        };
        renderPanel();

        fireEvent.click(
          screen.getByRole("button", { name: providerRowResetLabel(LABEL) }),
        );
        const dialog = screen.getByRole("dialog", {
          name: `${providerRowResetLabel(LABEL)}?`,
        });
        expect(settingsFileMocks.resetProviderMutate).not.toHaveBeenCalled();
        fireEvent.click(
          within(dialog).getByRole("button", {
            name: providerRowResetLabel(LABEL),
          }),
        );

        expect(settingsFileMocks.resetProviderMutate).toHaveBeenCalledTimes(1);
        const call = settingsFileMocks.resetProviderMutate.mock.calls.at(0);
        if (call === undefined) throw new Error("Expected a reset request.");
        expect(call[0]).toEqual({ providerId: "opencode" });
        act(() => {
          call[1].onSettled();
        });
        expect(
          screen.queryByRole("dialog", {
            name: `${providerRowResetLabel(LABEL)}?`,
          }),
        ).toBeNull();
        expect(settingsFileMocks.resetMutate).not.toHaveBeenCalled();
      });

      it("shows only the whole-file reset while the whole document is unusable", () => {
        settingsFileMocks.statusData = {
          unreadable: true,
          unreadableProviderIds: ["opencode"],
        };

        renderPanel();

        expect(
          screen.getByRole("button", { name: PROVIDER_SETTINGS_RESET_LABEL }),
        ).toBeDefined();
        expect(
          screen.queryByRole("button", { name: providerRowResetLabel(LABEL) }),
        ).toBeNull();
      });

      it("shows nothing for an id the host names that this list has no provider for", () => {
        settingsFileMocks.statusData = {
          unreadable: false,
          unreadableProviderIds: ["some-future-provider"],
        };

        renderPanel();

        expect(screen.queryByRole("alert")).toBeNull();
      });

      it("offers no per-provider reset, but still reads the status, when the host lacks only resetProvider", () => {
        settingsFileMocks.unsupportedMethods.add(
          "providers.settingsFile.resetProvider",
        );
        settingsFileMocks.statusData = {
          unreadable: false,
          unreadableProviderIds: ["opencode"],
        };

        renderPanel();

        expect(screen.queryByRole("alert")).toBeNull();
        expect(settingsFileMocks.statusEnabledArgs).toContain(true);
      });

      it("reads the status for the per-provider reset alone when the host lacks the whole-file reset", () => {
        settingsFileMocks.unsupportedMethods.add(
          "providers.settingsFile.reset",
        );
        settingsFileMocks.statusData = {
          unreadable: false,
          unreadableProviderIds: ["opencode"],
        };

        renderPanel();

        expect(
          screen.getByRole("button", { name: providerRowResetLabel(LABEL) }),
        ).toBeDefined();
      });
    });
  });

  it("says Traycer Inference's switch changes this computer only, on its row alone", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    // OpenCode, ranked first, is selected: its row says nothing of the kind.
    expect(screen.queryByText(/this computer only/)).toBeNull();

    fireEvent.click(railProviderRow(/Traycer/i, false));

    expect(
      screen.getByText(
        "Traycer's managed harness uses the selected OpenCode CLI binary. Turning it on or off changes this computer only.",
      ),
    ).toBeDefined();
  });

  it("lists OpenCode CLI candidates for Traycer and mutates Traycer selection", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    fireEvent.click(railProviderRow(/Traycer/i, false));
    // CLI candidates live on CLI & Args; Profiles & Limits leads the tab order.
    selectTab("CLI & Args");

    expect(screen.getByText("/usr/local/bin/opencode")).toBeDefined();

    fireEvent.click(
      screen.getByRole("radio", {
        name: "Select /usr/local/bin/opencode",
      }),
    );

    expect(providerMocks.setSelectionMutate).toHaveBeenCalledWith({
      providerId: "traycer",
      selection: { kind: "path" },
    });
  });

  it("shows the CLI & Args tab and empty-state notice for amp (no longer id-hidden)", () => {
    // hidesCliCandidates(amp||cursor) used to suppress this whole tab on the
    // premise that those two have no user-selectable binary. Both spawn the
    // Traycer-resolved binary for MCP write verbs, so the table is the only
    // route out of the dead end when nothing is on PATH.
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "amp",
          selected: { kind: "path" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: {
            supportedTabs: ["general", "env", "mcp", "plugins", "skills"],
            mcp: SAMPLE_MCP,
            plugins: null,
            skills: null,
            modelProviders: null,
          },
          apiKey: { supported: true, configured: false, source: null },
        }),
      ],
    };

    render(
      <RunnerHostContext.Provider value={createRunnerHost()}>
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </RunnerHostContext.Provider>,
    );

    expect(
      screen.getByRole("tab", { name: "Account" }).getAttribute("data-state"),
    ).toBe("active");
    expect(screen.queryByRole("region", { name: "Key" })).toBeNull();
    expect(
      within(screen.getByRole("tabpanel")).getByLabelText("API key"),
    ).toBeDefined();
    expect(
      within(screen.getByRole("tabpanel")).getByRole("button", {
        name: "Save",
      }),
    ).toBeDefined();
    expect(screen.getByRole("tab", { name: "CLI & Args" })).toBeDefined();
    selectTab("CLI & Args");
    expect(
      screen.getByText(
        "No Amp CLI was found on this computer, and Traycer ships no bundled copy of it. Install it, or add its path below.",
      ),
    ).toBeDefined();
    expect(
      screen.getByRole("link", { name: "Amp installation guide" }),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Add custom path" }),
    ).toBeDefined();
  });

  it("offers the pack's version menu on the computer's own CLI & Args", () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "claude-code",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/claude",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            nativeCapabilities: {
              supportedTabs: ["general", "env"],
              mcp: null,
              plugins: null,
              skills: null,
              modelProviders: null,
            },
          }),
          packId: "claude-pack",
          managedVersions: {
            autoDownload: true,
            pinnedVersion: null,
            updateAvailable: null,
            sharedWithProviders: [],
            totalSizeBytes: null,
            available: [],
          },
        },
      ],
    };

    render(
      <RunnerHostContext.Provider value={createRunnerHost()}>
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </RunnerHostContext.Provider>,
    );
    selectTab("CLI & Args");

    expect(
      screen.getByRole("button", { name: "claude-pack CLI version" }),
    ).toBeDefined();
  });

  it("shows the CLI & Args tab and candidates table for cursor when a path is available", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "cursor",
          selected: { kind: "path" },
          candidates: [
            {
              kind: "path",
              path: "/usr/local/bin/cursor-agent",
              version: "0.50.0",
              available: true,
              versionPending: false,
            },
          ],
          envOverrides: [],
          nativeCapabilities: {
            supportedTabs: [
              "general",
              "env",
              "usage",
              "mcp",
              "plugins",
              "skills",
            ],
            mcp: {
              ...SAMPLE_MCP,
              perToolBacking: "degraded-server-level",
              instructionsSource: "none",
            },
            plugins: {
              addModes: ["read-only"],
              marketplaceBrowse: false,
              actionScopes: {
                list: ["global"],
                add: [],
                remove: [],
                setEnabled: [],
              },
              traycerSessionToolsNotice: true,
              openChatsApplyNextMessage: false,
            },
            skills: null,
            modelProviders: null,
          },
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByRole("tab", { name: "CLI & Args" })).toBeDefined();
    selectTab("CLI & Args");
    expect(
      screen.getByRole("radio", {
        name: "Select /usr/local/bin/cursor-agent",
      }),
    ).toBeDefined();
    expect(
      screen.queryByText(/No Cursor CLI was found on this machine/),
    ).toBeNull();
  });

  it("selects Hermes' PATH candidate without rendering a bundled row", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "hermes",
          selected: { kind: "path" },
          candidates: [
            {
              kind: "path",
              path: "/usr/local/bin/hermes",
              version: "0.1.0",
              available: true,
              versionPending: false,
            },
          ],
          envOverrides: [],
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("CLI & Args");

    const pathRadio = screen.getByRole<HTMLInputElement>("radio", {
      name: "Select /usr/local/bin/hermes",
    });
    expect(pathRadio.checked).toBe(true);
    expect(
      screen.queryByRole("radio", { name: "Select bundled binary" }),
    ).toBeNull();
  });

  it("shows Hermes' PATH-only not-found guidance without a bundled row", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "hermes",
          selected: { kind: "path" },
          candidates: [],
          envOverrides: [],
        }),
      ],
    };

    render(
      <RunnerHostContext.Provider value={createRunnerHost()}>
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </RunnerHostContext.Provider>,
    );

    selectTab("CLI & Args");

    expect(
      screen.getByText(
        "No Hermes Agent CLI was found on this computer, and Traycer ships no bundled copy of it. Install it, or add its path below.",
      ),
    ).toBeDefined();
    const guide = screen.getByRole("link", {
      name: "Hermes Agent installation guide",
    });
    expect(guide.getAttribute("href")).toBe(
      "https://hermes-agent.nousresearch.com/docs/getting-started/installation",
    );
    fireEvent.click(guide);
    expect(providerMocks.openLink).toHaveBeenCalledWith(
      "https://hermes-agent.nousresearch.com/docs/getting-started/installation",
      "docs",
      null,
    );
    expect(
      screen.getByRole("button", { name: "Add custom path" }),
    ).toBeDefined();
    expect(
      screen.queryByRole("radio", { name: "Select bundled binary" }),
    ).toBeNull();
  });

  it("orders the provider rail by the default provider order", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "openrouter",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "qwen",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "droid",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "kilocode",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "claude-code",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "copilot",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByRole("list", { name: "Providers" })).toBeNull();
    expect(railProviderNames()).toEqual([
      "Codex local sign-in",
      "Claude Code local sign-in",
      "OpenRouter local sign-in",
      "Droid local sign-in",
      "Cursor local sign-in",
      "Copilot local sign-in",
      "Kilo Code local sign-in",
      "Qwen Code local sign-in",
    ]);
    expect(phoneProviderLabelsAfterNarrowing()).toEqual([
      "Codex",
      "Claude Code",
      "OpenRouter",
      "Droid",
      "Cursor",
      "Copilot",
      "Kilo Code",
      "Qwen Code",
    ]);
  });

  it("narrows only the desktop rail to providers matching the search", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    fireEvent.change(
      screen.getByRole("textbox", { name: "Search providers" }),
      { target: { value: "open" } },
    );

    expect(railProviderNames()).toEqual([
      "OpenCode local sign-in",
      "OpenRouter local sign-in",
    ]);
    expect(
      within(desktopProviderNav(false)).queryByRole("button", {
        name: "Add provider",
      }),
    ).toBeNull();
    expect(screen.getByText("OpenCode CLI agent.")).toBeDefined();
  });

  it("renders configured, unavailable, and pending auth statuses", () => {
    providerMocks.listResult.data = {
      providers: [
        providerStateWithAuth(
          {
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          },
          {
            status: "configured",
            badgeText: "Codex API Key",
            label: null,
            detail: null,
          },
          false,
        ),
        providerStateWithAuth(
          {
            providerId: "cursor",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          },
          {
            status: "unavailable",
            badgeText: null,
            label: null,
            detail: "network failed",
          },
          false,
        ),
        providerStateWithAuth(
          {
            providerId: "qwen",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          },
          {
            status: "authenticated",
            badgeText: null,
            label: "Authenticated as qwen@example.test",
            detail: null,
          },
          true,
        ),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByText("Configured, not verified")).toBeDefined();

    fireEvent.click(railProviderRow(/^Cursor/, false));
    expect(screen.getByText("Could not check account status")).toBeDefined();

    fireEvent.click(railProviderRow(/^Qwen Code/, false));
    expect(screen.getByText("Checking account")).toBeDefined();
  });

  it("does not render disabled attribution for providers", () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          }),
          enabled: false,
          disabledBy: {
            userId: "a7f4dd6c-7f20-44c2-b83b-fdc71c258b80",
            handle: "teammate",
            at: 1,
          },
        },
        {
          ...providerState({
            providerId: "traycer",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          }),
          enabled: false,
          disabledBy: {
            userId: "0c8cedd2-b928-4980-bf87-fb9f948c23e5",
            handle: null,
            at: 1,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByText(/Disabled by/)).toBeNull();

    fireEvent.click(railProviderRow(/Traycer/i, false));

    expect(screen.queryByText(/Disabled by/)).toBeNull();
  });
  it("shows provider-scoped environment controls from provider state", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: OPENCODE_CANDIDATES,
          envOverrides: [{ key: "OPENAI_API_KEY", value: null }],
          nativeCapabilities: FULL_TABS,
        }),
        providerState({
          providerId: "traycer",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("Env");

    expect(screen.getByText("Variables")).toBeDefined();
    expect(screen.getByDisplayValue("OPENAI_API_KEY")).toBeDefined();
    expect(
      screen.getByText("Variables for the selected provider."),
    ).toBeDefined();
    expect(screen.queryByText(/each time it starts/)).toBeNull();
    expect(screen.queryByText(/this computer only/)).toBeNull();
  });

  // The panel used to carry its own host `Select` in the header - one of four
  // near-identical dropdowns doing one job - and then, briefly, an inert
  // readout of the scoped host. Both are gone: the sidebar owns the scope.
  //
  // Asserting on the host NAME, not on a testid. An earlier version of this
  // test checked that `host-scope-line` was absent, which is unfalsifiable -
  // that testid exists nowhere in the codebase, so the assertion passes no
  // matter what the panel renders. The name is the thing that must not
  // reappear, and the fixture puts it on screen the moment anything prints it.
  it("names no host and offers no host picker, leaving both to the sidebar", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByText("host-a")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Host" })).toBeNull();
    // The controls the header DOES own still render - so this test fails if
    // the fix that moved them inside the gate ever drops them entirely.
    expect(
      screen.getByRole("button", { name: "Refresh all providers" }),
    ).toBeDefined();
  });

  it("puts the global status on the heading row, and says it is global", () => {
    // `checkedAt` is a max over every provider and Refresh re-probes all of
    // them; at the card's top-right it sat inches from the selected provider's
    // Enabled toggle and read as that provider's own status.
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    const status = screen.getByTestId("providers-global-status");
    expect(status.textContent).toContain("All providers");
    expect(
      status.contains(
        screen.getByRole("button", { name: "Refresh all providers" }),
      ),
    ).toBe(true);
    expect(document.querySelector("header")?.contains(status)).toBe(true);
  });

  it("carries no Model list timeout control on the heading row - it lives in each provider's CLI & Args tab", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    const header = document.querySelector("header");
    if (header === null) throw new Error("expected the heading row");
    expect(screen.getByTestId("providers-global-status")).toBeTruthy();
    expect(within(header).queryByText(/Model list timeout/)).toBeNull();
    expect(within(header).queryByLabelText(/Model list timeout/)).toBeNull();
    expect(
      within(header).queryByTestId("providers-catalog-timeout-chip"),
    ).toBeNull();
    expect(screen.queryByTestId("providers-catalog-timeout-chip")).toBeNull();
  });

  it("refreshes the SELECTED host, never the ambient one", async () => {
    // The wrong-host bug's actual signature. DOM absence cannot see it: the
    // failure was never a missing control, it was a present control resolving
    // the wrong client - so this gives the two hosts distinct identities and
    // asks which one Refresh reached.
    //
    // Moving `HostRuntimeContext.Provider` back below the header - the exact
    // historical regression - makes this fail, because the header would then
    // resolve `ambient` instead of the selected host.
    providerMocks.ambientBinding = {
      hostClient: { getActiveHostId: () => "host-ambient" },
    };
    hostScopeMocks.status = "ready";
    hostScopeMocks.client = { getActiveHostId: () => "host-selected" };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Refresh all providers" }),
    );
    await waitFor(() => {
      expect(providerMocks.refreshedHostIds).toEqual(["host-selected"]);
    });
    expect(providerMocks.refreshedHostIds).not.toContain("host-ambient");
  });

  it("mounts NO global control - and no RPC - until the scope is ready", () => {
    // The real invariant, and the reason this control was kept out of the
    // header for a round. `headerAction` is not gated, so it is only safe
    // because `HostRuntimeContext.Provider` wraps the whole shell EXACTLY when
    // the scope resolved a client. Mounted any earlier, `useHostClient()` falls
    // back to the ambient host - which is how Refresh once re-probed and
    // rewrote the provider list of a host the page was not showing.
    //
    // "Not in the header" was the wrong thing to pin: it forbids a safe
    // implementation. What must hold is that nothing renders, and nothing is
    // requested, while the scope is unresolved.
    hostScopeMocks.status = "unreachable";

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByTestId("providers-global-status")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Refresh all providers" }),
    ).toBeNull();
  });

  function kiroWithManagedAccount(): ProviderCliState {
    return providerState({
      providerId: "kiro",
      selected: { kind: "bundled" },
      candidates: [
        {
          kind: "bundled",
          path: "/opt/traycer/bin/kiro-cli",
          version: "3.14.0",
          available: true,
          versionPending: false,
        },
      ],
      envOverrides: [],
      profiles: [
        profile({
          profileId: "managed-1",
          kind: "managed",
          label: "Work",
          email: null,
          tier: null,
          authStatus: "unauthenticated",
          duplicateOfProfileId: null,
          ambientDriftNotice: null,
        }),
      ],
    });
  }

  it("blocks Kiro account creation and managed sign-in when the provider turns off", () => {
    const state = kiroWithManagedAccount();
    providerMocks.listResult.data = { providers: [state] };
    const panel = () => (
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>
    );
    const view = render(panel());
    openProfilesTab();
    const action = (name: string) =>
      screen.getByRole<HTMLButtonElement>("button", { name });
    expect(action("Sign in").disabled).toBe(false);
    fireEvent.click(action("Add a profile"));
    fireEvent.change(screen.getByLabelText("Account name"), {
      target: { value: "Other" },
    });
    providerMocks.listResult.data = {
      providers: [{ ...state, enabled: false }],
    };
    view.rerender(panel());
    expect(action("Add account").disabled).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(action("Add a profile").disabled).toBe(true);
    expect(action("Sign in").disabled).toBe(true);
  });

  function kiroWithKeyAndProfiles(): ProvidersListEnvelope["providers"][number] {
    return {
      ...kiroWithManagedAccount(),
      apiKey: { supported: true, configured: false, source: null },
      nativeCapabilities: FULL_TABS,
      loginCapability: {
        oauthArgs: ["login"],
        terminalLogin: {},
        remoteSafe: null,
        codePaste: null,
        token: null,
        selfOpensBrowser: null,
      },
    };
  }

  it.each([
    { target: null, report: "signed-in", tab: null },
    { target: "managed-1", report: "signed-in", tab: null },
    { target: null, report: "legacy signed-out", tab: "usage" },
    { target: null, report: "signed-out", tab: null },
    { target: "managed-1", report: "signed-out", tab: "usage" },
  ] as const)(
    "opens one focused Kiro terminal for target $target with a $report local account",
    async ({ target, report, tab }) => {
      const focus = useProvidersFocusStore.getState();
      focus.setProfileFocus({
        harnessId: "kiro",
        hostId: hostScopeMocks.hostId,
        profileId: target ?? "ambient",
        startSignIn: true,
      });
      if (tab !== null) focus.setFocusTab(tab);
      const state = kiroWithKeyAndProfiles();
      const ambient = profile({
        kind: "ambient",
        profileId: "ambient",
        label: "Local sign-in",
        email: null,
        tier: null,
        authStatus:
          report === "signed-in" ? "authenticated" : "unauthenticated",
        duplicateOfProfileId: null,
        ambientDriftNotice: null,
      });
      const { messenger } = renderKiroAccounts({
        ...state,
        ...(report === "legacy signed-out"
          ? {}
          : {
              localSignIn: {
                status: report,
                needsSignIn: report === "signed-out",
              },
            }),
        profiles:
          report === "signed-out"
            ? state.profiles
            : [ambient, ...state.profiles],
      });
      await screen.findAllByRole("button", { name: "Try again" });
      expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
      expect(
        screen.getByRole("dialog", { name: "Sign in on dev-box" }),
      ).toBeDefined();
      fireEvent.keyDown(document, { key: "Escape" });
      expect(
        screen.getByRole("tab", { name: "Profiles & Limits", selected: true }),
      ).toBeDefined();
      expect(screen.queryByLabelText("API key")).toBeNull();
      expect(
        messenger.calls
          .filter((call) => call.method === "providers.startTerminalLogin")
          .map((call) => call.params),
      ).toEqual([
        expect.objectContaining({ providerId: "kiro", profileId: target }),
      ]);
      expect(providerMocks.startLoginMutate).not.toHaveBeenCalled();
    },
  );

  it("opens a focused Kiro terminal when an older host only reports provider authentication", async () => {
    settingsFileMocks.unsupportedMethods.add("providers.createKiroProfile");
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "kiro",
      hostId: hostScopeMocks.hostId,
      profileId: "ambient",
      startSignIn: true,
    });
    const state = kiroWithKeyAndProfiles();
    const { messenger } = renderKiroAccounts({
      ...state,
      profiles: [],
      auth: { ...state.auth, status: "unauthenticated" },
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Sign in on dev-box",
    });
    await within(dialog).findByRole("button", { name: "Try again" });
    expect(
      messenger.calls.filter(
        (call) => call.method === "providers.startTerminalLogin",
      ),
    ).toHaveLength(1);
  });

  it("keeps an ordinary Kiro Account link on the key form until a profile sign-in arrives", async () => {
    const focus = useProvidersFocusStore.getState();
    const hostId = hostScopeMocks.hostId;
    focus.setProfileFocus({
      harnessId: "kiro",
      hostId,
      profileId: "ambient",
      startSignIn: false,
    });
    focus.setFocusTab("account");
    const { messenger } = renderKiroAccounts(kiroWithKeyAndProfiles());
    await screen.findByLabelText("API key");
    expect(
      screen.getByRole("tab", { name: "Account", selected: true }),
    ).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() =>
      focus.setProfileFocus({
        harnessId: "kiro",
        hostId,
        profileId: "managed-1",
        startSignIn: true,
      }),
    );
    await screen.findByRole("button", { name: "Try again" });
    expect(
      messenger.calls.find(
        (call) => call.method === "providers.startTerminalLogin",
      )?.params,
    ).toMatchObject({ profileId: "managed-1" });
  });

  it.each([
    { harnessId: "codex", profileId: "managed-1" },
    { harnessId: "kiro", profileId: "missing" },
  ] as const)(
    "does not reuse a $harnessId profile focus for another Kiro account",
    async ({ harnessId, profileId }) => {
      const focus = useProvidersFocusStore.getState();
      focus.setProfileFocus({
        harnessId,
        hostId: hostScopeMocks.hostId,
        profileId,
        startSignIn: true,
      });
      focus.setFocusTab("usage");
      const { messenger } = renderKiroAccounts(kiroWithKeyAndProfiles());
      await screen.findByRole("button", { name: "Add a profile" });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        messenger.calls.some(
          (call) => call.method === "providers.startTerminalLogin",
        ),
      ).toBe(false);
    },
  );

  function renderKiroAccounts(
    state: ProvidersListEnvelope["providers"][number],
  ) {
    const creating = Promise.withResolvers<void>();
    const sent = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    recordNegotiatedHostManifest(
      hostScopeMocks.hostId,
      settingsFileMocks.unsupportedMethods.has("providers.createKiroProfile")
        ? { "providers.startTerminalLogin": { major: 2, minor: 0 } }
        : {
            "providers.createKiroProfile": { major: 1, minor: 0 },
            "providers.startTerminalLogin": { major: 3, minor: 0 },
            "providers.setProfileApiKey": { major: 1, minor: 0 },
          },
    );
    const { client, messenger } = buildEnvironmentClient({
      hostId: hostScopeMocks.hostId,
      handlers: {
        "providers.startTerminalLogin": () => {
          throw new Error("Test terminal unavailable");
        },
        "providers.createKiroProfile": async () => {
          await creating.promise;
          return { profileId: "managed-2" };
        },
        "providers.setProfileApiKey": async ({ profileId }) => {
          sent.resolve();
          await held.promise;
          return { profileId, apiKey: { supported: true, configured: true } };
        },
      },
    });
    providerMocks.liveClient = client;
    providerMocks.realStartLogin = true;
    providerMocks.listResult.data = { providers: [state] };
    const queryClient = new QueryClient();
    queryClient.setQueryData(
      providersListQueryKey(hostScopeMocks.hostId),
      providerMocks.listResult.data,
    );
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <TooltipProvider>
            <ProvidersSettingsPanel />
          </TooltipProvider>
        ),
      }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    rtlRender(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const openAccount = async (value: string) => {
      fireEvent.mouseDown(
        await screen.findByRole("tab", { name: "Profiles & Limits" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
      fireEvent.change(screen.getByLabelText("Account name"), {
        target: { value },
      });
    };
    return { openAccount, queryClient, sent, held, messenger, creating };
  }

  it("rechecks the Kiro host report before dispatching from a stale dialog", async () => {
    const { openAccount, queryClient, messenger, creating } =
      renderKiroAccounts(kiroWithManagedAccount());
    creating.resolve();
    await openAccount("Work two");
    // The host report arrives before the panel redraws.
    queryClient.setQueryData(providersListQueryKey(hostScopeMocks.hostId), {
      providers: [{ ...kiroWithManagedAccount(), cliBinaryResolved: false }],
      native: null,
    });
    fireEvent.keyDown(screen.getByLabelText("Account name"), { key: "Enter" });
    await within(screen.getByRole("dialog")).findByRole("alert");
    expect(
      messenger.calls.some(
        (call) => call.method === "providers.createKiroProfile",
      ),
    ).toBe(false);
  });

  it("preserves a second Kiro draft when a dismissed account's key save finishes", async () => {
    const { openAccount, queryClient, sent, held, creating } =
      renderKiroAccounts(kiroWithManagedAccount());
    await openAccount("First");
    expect(screen.getByText(/This account stays on dev-box/)).toBeDefined();
    const add = screen.getByRole<HTMLButtonElement>("button", {
      name: "Add account",
    });
    fireEvent.click(add);
    await waitFor(() => expect(add.getAttribute("aria-busy")).toBe("true"));
    expect(add.disabled).toBe(true);
    creating.resolve();
    fireEvent.change(
      await within(screen.getByRole("dialog")).findByLabelText("API key"),
      { target: { value: "synthetic-profile-api-key" } },
    );
    expect(screen.getByText(/API key.*dev-box/)).toBeDefined();
    const save = screen.getByRole<HTMLButtonElement>("button", {
      name: "Save key",
    });
    fireEvent.click(save);
    await sent.promise;
    await waitFor(() => expect(save.getAttribute("aria-busy")).toBe("true"));
    expect(save.disabled).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    await openAccount("Second");
    const listKey = providersListQueryKey(hostScopeMocks.hostId);
    queryClient.setQueryData(listKey, providerMocks.listResult.data);
    held.resolve();
    await waitFor(() =>
      expect(
        queryClient.isMutating({
          mutationKey: providersMutationKeys.setProfileApiKey(),
        }),
      ).toBe(0),
    );
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>("Account name").value).toBe(
      "Second",
    );
  });

  it.each([
    { providerId: "kiro", label: "Kiro" },
    { providerId: "cursor", label: "Cursor" },
  ] as const)(
    "keeps $label's provider key on Account, with no Secrets link on a Local row",
    ({ providerId, label }) => {
      providerMocks.listResult.data = {
        providers: [
          providerState({
            providerId,
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
            nativeCapabilities: FULL_TABS,
            apiKey: { supported: true, configured: false, source: null },
          }),
        ],
      };

      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );

      selectTab("Account");
      expect(
        within(screen.getByRole("tabpanel")).getByLabelText("API key"),
      ).toBeDefined();
      expect(screen.queryByRole("region", { name: "Key" })).toBeNull();
      selectTab("Profiles & Limits");
      expect(
        within(screen.getByRole("tabpanel")).queryByLabelText("API key"),
      ).toBeNull();
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
      expect(screen.queryByRole("button", { name: "Open Secrets" })).toBeNull();
    },
  );

  it("blocks disabling the last enabled provider", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "traycer",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    const switchElement = screen.getByRole("switch");
    if (!(switchElement instanceof HTMLButtonElement)) {
      throw new Error("Expected provider switch to render as a button.");
    }

    expect(switchElement.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(switchElement);

    expect(providerMocks.setEnabledMutate).not.toHaveBeenCalled();
  });

  // The three-way Auto/On/Off enablement control (and the `enablementMode`/
  // `enablementSource` wire fields, the `mode` param on `providers.setEnabled`,
  // and the `legacyEnabledForMode` helper that translated a chosen mode into
  // the legacy `enabled` mirror) are gone. `providers-settings-panel.tsx`'s
  // own comment on `ProviderEnablementControl` explains why: "nobody could
  // tell what Auto meant from looking at it, and a provider it enabled could
  // silently switch itself off a few seconds later when a background probe
  // finally answered." Every provider row now renders the same binary switch
  // unconditionally - there is no second rendering path left to contrast it
  // against, so the "with enablementMode absent" framing this describe block
  // used to test under is gone too. What survives is the one fact worth
  // keeping on its own: the switch calls `setEnabled` with the plain
  // {providerId, enabled, profileAction} shape and no `mode` field.
  it("clicking the enable switch calls setEnabled with no mode field", () => {
    // Two enabled providers so the one-enabled floor doesn't block the click.
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "traycer",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: OPENCODE_CANDIDATES,
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    const switchElement = screen.getByRole("switch");
    fireEvent.click(switchElement);

    expect(providerMocks.setEnabledMutate).toHaveBeenCalledTimes(1);
    const variables = firstSetEnabledCall();
    expect(variables).not.toHaveProperty("mode");
    // Default-selected provider is whichever ORDERED_PROVIDERS ranks
    // first (opencode, ahead of traycer) - the row identity isn't the
    // point of this test, the absent `mode` is.
    //
    // `enabled: false` is asserted alongside it because the absence of `mode`
    // is only half the contract: with the tri-state gone, this boolean is the
    // ENTIRE payload's worth of intent, so a switch that sent the unflipped
    // value would satisfy every other assertion here. The row starts enabled
    // (see the two-provider fixture above), so the click must request off.
    expect(variables).toMatchObject({
      providerId: "opencode",
      enabled: false,
      profileAction: null,
    });
  });

  it("turns on a provider that lists no profile, on a host that supports profile enablement", () => {
    recordNegotiatedHostManifest(hostScopeMocks.hostId, {
      "providers.setProfileEnabled": { major: 1, minor: 0 },
    });
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "opencode",
            selected: { kind: "bundled" },
            candidates: OPENCODE_CANDIDATES,
            envOverrides: [],
            nativeCapabilities: FULL_TABS,
            profiles: [],
          }),
          enabled: false,
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    const providerSwitch = screen.getByRole("switch");
    expect(providerSwitch).toHaveProperty("disabled", false);
    fireEvent.click(providerSwitch);

    expect(firstSetEnabledCall()).toMatchObject({
      providerId: "opencode",
      enabled: true,
    });
  });

  // The detail pane's inert gate used to be keyed on the sticky MODE rather
  // than the effective `enabled` boolean, specifically so an auto-undetected
  // provider (`enabled: false` with no explicit off) stayed reachable for its
  // sign-in CTA. That distinction is gone along with the mode: `enabled: false`
  // now has exactly one cause - the user turned the provider off - so
  // `providers-settings-panel.tsx` keys the gate on `!state.enabled` directly
  // (see its comment on `detailPaneInert`), and there is no longer a case
  // where a disabled provider's pane stays reachable.
  describe("detail pane inert gate", () => {
    function singleProvider(overrides: { readonly enabled: boolean }): void {
      providerMocks.listResult.data = {
        providers: [
          {
            ...providerState({
              providerId: "traycer",
              selected: { kind: "bundled" },
              candidates: [],
              envOverrides: [],
              nativeCapabilities: FULL_TABS,
            }),
            enabled: overrides.enabled,
          },
        ],
      };
    }

    it("is inert exactly when the provider is disabled", () => {
      singleProvider({ enabled: false });
      const { container, unmount } = render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      expect(container.querySelector("[inert]")).not.toBeNull();
      unmount();

      singleProvider({ enabled: true });
      const { container: container2 } = render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      expect(container2.querySelector("[inert]")).toBeNull();
    });

    it("still offers the MCP tab while the provider is off", () => {
      singleProvider({ enabled: false });
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );

      selectTab("MCP");

      expect(screen.getByTestId("provider-mcp-tab")).toBeDefined();
    });

    it("names the reason at the top of the greyed tabs", () => {
      singleProvider({ enabled: false });
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      selectTab("CLI & Args");

      expect(
        screen.getByText(
          "Traycer is off. Turn it on to add a key or change its settings.",
        ),
      ).toBeTruthy();
    });

    it("control: names no reason once the provider is on", () => {
      singleProvider({ enabled: true });
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );

      expect(screen.queryByText(/is off\. Turn it on/)).toBeNull();
    });

    it("names no reason on the Usage tab, which stays usable while the provider is off", () => {
      singleProvider({ enabled: false });
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );

      selectTab("Profiles & Limits");

      expect(screen.queryByText(/is off\. Turn it on/)).toBeNull();
    });

    describe("the key on Account", () => {
      function keyedProvider(enabled: boolean): void {
        providerMocks.listResult.data = {
          providers: [
            {
              ...providerState({
                providerId: "codex",
                selected: { kind: "bundled" },
                candidates: [],
                envOverrides: [],
                nativeCapabilities: FULL_TABS,
                apiKey: { supported: true, configured: false, source: null },
                profiles: [
                  {
                    ...profile({
                      profileId: "managed-1",
                      kind: "managed",
                      label: "Work",
                      email: null,
                      tier: null,
                      authStatus: "authenticated",
                      duplicateOfProfileId: null,
                      ambientDriftNotice: null,
                    }),
                    enabled: false,
                  },
                ],
              }),
              enabled,
            },
          ],
        };
        render(
          <TooltipProvider>
            <ProvidersSettingsPanel />
          </TooltipProvider>,
        );
      }

      it("is out of reach on Account while the provider is off, and the profile controls are not", () => {
        keyedProvider(false);
        selectTab("Account");

        const keyField = within(screen.getByRole("tabpanel")).getByLabelText(
          "API key",
        );
        expect(keyField.closest("[inert]")).not.toBeNull();
        expect(screen.queryByRole("region", { name: "Key" })).toBeNull();
        const hint = screen.getByText(
          "Codex is off. Turn it on to add a key or change its settings.",
        );
        expect(hint.closest("[inert]")).toBeNull();
        expect(screen.getAllByText(/is off\. Turn it on/)).toHaveLength(1);

        selectTab("Profiles & Limits");
        expect(screen.queryByText(/is off\. Turn it on/)).toBeNull();
        expect(
          within(screen.getByRole("tabpanel")).queryByLabelText("API key"),
        ).toBeNull();
        const profileSwitches = screen.getAllByRole("switch", {
          name: "Allow agents to use Work",
        });
        for (const profileSwitch of profileSwitches) {
          expect(profileSwitch.closest("[inert]")).toBeNull();
        }
        fireEvent.click(profileSwitches[0]);
        expect(providerMocks.setProfileEnabledMutate).toHaveBeenCalledTimes(1);
      });

      it("control: is reachable once the provider is on", () => {
        keyedProvider(true);
        selectTab("Account");

        const keyField = within(screen.getByRole("tabpanel")).getByLabelText(
          "API key",
        );
        expect(keyField.closest("[inert]")).toBeNull();
        expect(screen.queryByText(/is off\. Turn it on/)).toBeNull();
        expect(screen.queryByRole("region", { name: "Key" })).toBeNull();
      });
    });
  });

  it("describes Cursor as its coding agent, signed in with its own API key", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: CURSOR_TABS,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      screen.getByText(
        "Cursor's coding agent, signed in with your Cursor API key.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/SDK-driven agents/)).toBeNull();
  });

  it("renders capability-driven tabs and hides unsupported ones", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: OPENCODE_CANDIDATES,
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: CURSOR_TABS,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    expect(screen.getByRole("tab", { name: "CLI & Args" })).toBeDefined();
    expect(screen.getByRole("tab", { name: "Env" })).toBeDefined();
    expect(
      screen.getByRole("tab", { name: "Profiles & Limits" }),
    ).toBeDefined();
    // Providers draws MCP wherever the provider advertises it, and never Skills.
    expect(screen.getByRole("tab", { name: "MCP" })).toBeDefined();
    expect(screen.getByRole("tab", { name: "Plugins" })).toBeDefined();
    expect(screen.queryByRole("tab", { name: "Skills" })).toBeNull();

    expectPinnedRailLayout();

    fireEvent.click(railProviderRow(/^Cursor/, false));

    expect(screen.queryByRole("tab", { name: "CLI & Args" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Profiles & Limits" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Env" })).toBeDefined();
    expect(screen.getByRole("tab", { name: "MCP" })).toBeDefined();
    expect(screen.getByRole("tab", { name: "Plugins" })).toBeDefined();
    expect(screen.queryByRole("tab", { name: "Skills" })).toBeNull();
  });

  it("offers the provider's Limits pick on its usage tab, which the Layout page no longer carries", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    expect(
      screen
        .getByTestId("provider-usage-limits")
        .getAttribute("data-provider-id"),
    ).toBe("codex");
  });

  it("subtitles Providers with what it holds on Personal, and names the computer on a Local row", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
      ],
    };
    const personal = "Sign-ins, keys and tools for each coding agent.";
    // The file's cases pick a Local row; this one starts on Personal.
    useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });

    const { unmount } = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    expect(screen.getByText(personal)).toBeDefined();
    unmount();

    useSettingsEnvironmentPickStore.setState({
      pick: {
        kind: "local",
        hostId: "local",
        hostName: "windows-test-machine",
      },
    });
    try {
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      expect(
        screen.getByText(
          "Sign-ins, keys and tools for each coding agent on windows-test-machine.",
        ),
      ).toBeDefined();
      expect(screen.queryByText(personal)).toBeNull();
    } finally {
      useSettingsEnvironmentPickStore.setState({ pick: null });
    }
  });

  it("shows no move guidance while the host runs its own settings, on the phone and on the desktop", () => {
    const previousWidth = window.innerWidth;
    const expectNoMoveGuidance = (): void => {
      expect(
        screen.queryByRole("button", { name: "Move to Personal" }),
      ).toBeNull();
      expect(screen.queryByText(/not in Personal yet/)).toBeNull();
      expect(screen.queryByText(/Move them to Personal/)).toBeNull();
    };
    try {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: 1024,
      });
      const desktop = render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      expect(screen.getByRole("heading", { name: "Providers" })).toBeDefined();
      expect(screen.getByRole("tablist")).toBeDefined();
      expectNoMoveGuidance();
      desktop.unmount();

      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: 390,
      });
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      expect(screen.getByRole("heading", { name: "Providers" })).toBeDefined();
      expect(screen.getByRole("combobox", { name: "Section" })).toBeDefined();
      expect(screen.queryByRole("tablist")).toBeNull();
      expectNoMoveGuidance();
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: previousWidth,
      });
    }
  });

  it("subtitles a rail row with its profile count, or local sign-in when that is the only sign-in", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "work@example.test",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
            profile({
              profileId: "managed-2",
              kind: "managed",
              label: "Home",
              email: "home@example.test",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        }),
        providerState({
          providerId: "claude-code",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    const codex = railProviderRow(/^Codex/, false);
    expect(within(codex).getByText("2 profiles")).toBeDefined();
    expect(codex.className).toContain("whitespace-normal");
    expect(codex.className).toContain("break-words");
    expect(codex.className).not.toContain("truncate");
    expect(codex.querySelector("[aria-hidden='true']")).not.toBeNull();
    const claude = railProviderRow(/^Claude Code/, false);
    expect(within(claude).getByText("local sign-in")).toBeDefined();
    expect(within(claude).queryByText("key")).toBeNull();
    expect(visibleButtonText(claude)).toBe("Claude Code local sign-in");
  });

  it("keeps all providers visible on the idle rail with their reconciled standing", () => {
    const login = {
      oauthArgs: ["auth", "login"],
      token: null,
      codePaste: null,
      terminalLogin: null,
      remoteSafe: null,
      selfOpensBrowser: null,
    };
    const unknownAuth = {
      status: "unknown" as const,
      badgeText: null,
      label: null,
      detail: null,
    };
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
              profile({
                profileId: "managed-2",
                kind: "managed",
                label: "Home",
                email: "home@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          enabled: false,
        },
        providerState({
          providerId: "claude-code",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        {
          ...providerState({
            providerId: "openrouter",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
            apiKey: { supported: true, configured: true, source: "stored" },
          }),
          auth: unknownAuth,
        },
        {
          ...providerState({
            providerId: "cursor",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          }),
          auth: {
            status: "unauthenticated",
            badgeText: null,
            label: null,
            detail: null,
          },
        },
        {
          ...providerState({
            providerId: "kimi",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          }),
          auth: unknownAuth,
          authPending: true,
        },
        {
          ...providerState({
            providerId: "qwen",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          }),
          auth: unknownAuth,
          loginCapability: login,
        },
        providerState({
          providerId: "traycer",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(railProviderNames()).toEqual([
      "Codex off",
      "Claude Code local sign-in",
      "Traycer",
      "OpenRouter key",
      "Cursor signed out",
      "Kimi",
      "Qwen Code not checked",
    ]);
    expect(
      within(railProviderRow(/^OpenRouter/, false)).getByText("key"),
    ).toBeDefined();
    expect(
      within(railProviderRow(/^Claude Code/, false)).getByText("local sign-in"),
    ).toBeDefined();
    expect(visibleButtonText(railProviderRow(/^Qwen Code/, false))).toBe(
      "Qwen Code not checked",
    );
    expect(railProviderRow(/^Traycer/, false)).toBeDefined();
    expect(screen.getByText("OpenAI's Codex CLI.")).toBeDefined();

    fireEvent.change(
      screen.getByRole("textbox", { name: "Search providers" }),
      {
        target: { value: "qwen" },
      },
    );
    expect(railProviderNames()).toEqual(["Qwen Code not checked"]);
    expect(screen.getByText("OpenAI's Codex CLI.")).toBeDefined();
    // Search narrows only the desktop rail: a phone still lists every provider.
    expect(phoneProviderLabelsAfterNarrowing()).toEqual([
      "Codex",
      "Claude Code",
      "Traycer",
      "OpenRouter",
      "Cursor",
      "Kimi",
      "Qwen Code",
    ]);
  });

  it("reads Profiles & Limits on every provider's usage tab, including one with no managed profiles", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "openrouter",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      screen.getByRole("tab", { name: "Profiles & Limits" }),
    ).toBeDefined();
    expect(screen.queryByRole("tab", { name: "Usage limits" })).toBeNull();
  });

  it("keeps the current tab across providers when both support it", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: OPENCODE_CANDIDATES,
          envOverrides: [{ key: "A", value: "1" }],
          nativeCapabilities: FULL_TABS,
        }),
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [{ key: "B", value: "2" }],
          nativeCapabilities: CURSOR_TABS,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("Env");
    expect(screen.getByDisplayValue("A")).toBeDefined();

    fireEvent.click(railProviderRow(/^Cursor/, false));
    expect(screen.getByDisplayValue("B")).toBeDefined();
    expect(
      screen.getByRole("tab", { name: "Env" }).getAttribute("data-state"),
    ).toBe("active");
  });

  // The Account tab renders the API-key field, and Radix UNMOUNTS an inactive
  // `TabsContent`. Held inside the section, a pasted key would be destroyed by
  // an ordinary tab switch - the section used to escape that by sitting outside
  // the tab bar entirely, so moving it onto a tab is what put the draft at
  // risk. A provider switch is the one case that MUST still clear it: a key
  // typed for Cursor appearing in Devin's field would be a far worse bug than
  // losing it.
  it("keeps a typed API key across tab switches, but not across providers", () => {
    const apiKeyProvider = (
      providerId: ProviderCliState["providerId"],
    ): ProviderCliState =>
      providerState({
        providerId,
        selected: { kind: "bundled" },
        candidates: [],
        envOverrides: [],
        nativeCapabilities: CURSOR_TABS,
        apiKey: { supported: true, configured: false, source: null },
      });
    providerMocks.listResult.data = {
      providers: [apiKeyProvider("cursor"), apiKeyProvider("devin")],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("Account");
    const field = (): HTMLInputElement =>
      within(screen.getByRole("tabpanel")).getByLabelText("API key");
    fireEvent.change(field(), { target: { value: "sk-live-secret" } });
    expect(field().value).toBe("sk-live-secret");

    selectTab("Env");
    selectTab("Account");
    expect(field().value).toBe("sk-live-secret");

    fireEvent.click(railProviderRow(/^Devin/, false));
    selectTab("Account");
    expect(field().value).toBe("");
  });

  describe("a provider's own key typed on its Env tab (Personal page)", () => {
    const KEY_VALUE = "sk-9fA3kLm2Qx7ZpR4tVb8NcW1yHd6Je5Gs";

    function renderOnPersonalPage(providers: ProviderCliState[]): void {
      providerMocks.listResult.data = { providers };
      render(
        <QueryClientProvider client={new QueryClient()}>
          <TooltipProvider>
            <PersonalPageContext.Provider
              value={{
                section: "providers",
                pick: { kind: "personal" },
                state: { kind: "unknown" },
                hostName: "dev-box",
                hostId: null,
                client: null,
                notices: [],
              }}
            >
              <ProvidersSettingsPanel />
            </PersonalPageContext.Provider>
          </TooltipProvider>
        </QueryClientProvider>,
      );
    }

    function typeVariable(name: string, value: string): void {
      fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));
      fireEvent.change(screen.getByLabelText("New variable name"), {
        target: { value: name },
      });
      fireEvent.change(screen.getByLabelText("New variable value"), {
        target: { value },
      });
      fireEvent.click(screen.getByRole("button", { name: "Apply variable" }));
    }

    const withKey = (providerId: ProviderCliState["providerId"]) =>
      providerState({
        providerId,
        selected: { kind: "bundled" },
        candidates: [],
        envOverrides: [],
        nativeCapabilities: CURSOR_TABS,
        apiKey: { supported: true, configured: false, source: null },
      });

    it("saves the provider's own key variable through the Env tab", async () => {
      renderOnPersonalPage([withKey("cursor")]);
      selectTab("Env");

      typeVariable("CURSOR_API_KEY", KEY_VALUE);

      await waitFor(() =>
        expect(providerMocks.setEnvOverrideMutate).toHaveBeenCalledTimes(1),
      );
      expect(providerMocks.setEnvOverrideMutate.mock.calls[0]?.[0]).toEqual({
        providerId: "cursor",
        key: "CURSOR_API_KEY",
        value: KEY_VALUE,
        executableWriteGrant: null,
      });
      expect(screen.queryByTestId("env-key-refusal")).toBeNull();
    });

    it("saves another key-shaped name through the Env tab", async () => {
      renderOnPersonalPage([withKey("cursor")]);
      selectTab("Env");

      typeVariable("NOTES", KEY_VALUE);

      await waitFor(() =>
        expect(providerMocks.setEnvOverrideMutate).toHaveBeenCalledTimes(1),
      );
      expect(providerMocks.setEnvOverrideMutate.mock.calls[0]?.[0]).toEqual({
        providerId: "cursor",
        key: "NOTES",
        value: KEY_VALUE,
        executableWriteGrant: null,
      });
      expect(screen.queryByTestId("env-key-refusal")).toBeNull();
    });

    it("saves a key-shaped name for a provider without an Account key", async () => {
      renderOnPersonalPage([
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: OPENCODE_CANDIDATES,
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
      ]);
      selectTab("Env");

      typeVariable("ANTHROPIC_API_KEY", KEY_VALUE);

      await waitFor(() =>
        expect(providerMocks.setEnvOverrideMutate).toHaveBeenCalledTimes(1),
      );
      expect(providerMocks.setEnvOverrideMutate.mock.calls[0]?.[0]).toEqual({
        providerId: "opencode",
        key: "ANTHROPIC_API_KEY",
        value: KEY_VALUE,
        executableWriteGrant: null,
      });
      expect(screen.queryByTestId("env-key-refusal")).toBeNull();
    });

    const SAVED_KEY = "sk-9fA3kLm2Qx7ZpR4tVb8NcW1yHd6Je5Gs";

    function savedOn(
      providerId: ProviderCliState["providerId"],
      variable: string,
      accountTab: boolean,
    ): ProviderCliState {
      return providerState({
        providerId,
        selected: { kind: "bundled" },
        candidates: [],
        envOverrides: [{ key: variable, value: SAVED_KEY }],
        nativeCapabilities: CURSOR_TABS,
        apiKey: { supported: accountTab, configured: false, source: null },
      });
    }

    it("shows the saved key of a provider with no Account tab in its field and leaves it saved", () => {
      renderOnPersonalPage([
        savedOn("claude-code", "ANTHROPIC_API_KEY", false),
      ]);
      selectTab("Env");

      expect(
        screen.getByLabelText("Value for ANTHROPIC_API_KEY"),
      ).toHaveProperty("value", SAVED_KEY);
      expect(providerMocks.setEnvOverrideMutate).not.toHaveBeenCalled();
      expect(providerMocks.deleteEnvOverrideMutate).not.toHaveBeenCalled();
    });

    it("shows the saved own key of a provider with an Account tab in its field and leaves it saved", () => {
      renderOnPersonalPage([savedOn("cursor", "CURSOR_API_KEY", true)]);
      selectTab("Env");

      expect(screen.getByLabelText("Value for CURSOR_API_KEY")).toHaveProperty(
        "value",
        SAVED_KEY,
      );
      expect(providerMocks.setEnvOverrideMutate).not.toHaveBeenCalled();
      expect(providerMocks.deleteEnvOverrideMutate).not.toHaveBeenCalled();
    });

    it("saves Amp's own key variable through the Env tab", async () => {
      renderOnPersonalPage([
        providerState({
          providerId: "amp",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: CURSOR_TABS,
          apiKey: { supported: true, configured: false, source: null },
        }),
      ]);
      selectTab("Env");
      typeVariable("AMP_API_KEY", KEY_VALUE);

      await waitFor(() =>
        expect(providerMocks.setEnvOverrideMutate).toHaveBeenCalledTimes(1),
      );
      expect(providerMocks.setEnvOverrideMutate.mock.calls[0]?.[0]).toEqual({
        providerId: "amp",
        key: "AMP_API_KEY",
        value: KEY_VALUE,
        executableWriteGrant: null,
      });
      expect(screen.queryByTestId("env-key-refusal")).toBeNull();
    });
  });

  describe("Account tab credentials", () => {
    function apiKeyProvider(): ProviderCliState {
      return providerState({
        providerId: "cursor",
        selected: { kind: "bundled" },
        candidates: [],
        envOverrides: [],
        nativeCapabilities: CURSOR_TABS,
        apiKey: { supported: true, configured: false, source: null },
      });
    }

    function renderPanel(): void {
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
    }

    it("shows the API key field in Account", () => {
      providerMocks.listResult.data = { providers: [apiKeyProvider()] };
      renderPanel();

      selectTab("Account");

      const panel = within(screen.getByRole("tabpanel"));
      expect(panel.getByLabelText("API key")).toBeDefined();
    });
  });

  it("falls back to the first supported tab when the current tab is missing", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: OPENCODE_CANDIDATES,
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
        providerState({
          providerId: "amp",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: ENV_ONLY_TABS,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("Plugins");
    expect(
      screen.getByRole("button", { name: /^Plugins location/ }),
    ).toBeDefined();

    fireEvent.click(railProviderRow(/^Amp/, false));
    expect(screen.queryByRole("tab", { name: "Plugins" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Env" })).toBeDefined();
    expect(screen.getByText("Variables")).toBeDefined();
  });

  it("deep-links focusTab once-and-clear alongside focusHarnessId", () => {
    useProvidersFocusStore.getState().setFocusHarnessId("cursor");
    useProvidersFocusStore.getState().setFocusTab("plugins");

    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: OPENCODE_CANDIDATES,
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: CURSOR_TABS,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      screen.getByRole("tab", { name: "Plugins" }).getAttribute("data-state"),
    ).toBe("active");
    expect(useProvidersFocusStore.getState().focusHarnessId).toBeNull();
    expect(useProvidersFocusStore.getState().focusTab).toBeNull();
  });

  it("opens a deep link's MCP tab on Providers, and clears the link", () => {
    useProvidersFocusStore.getState().setFocusHarnessId("cursor");
    useProvidersFocusStore.getState().setFocusTab("mcp");

    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: CURSOR_TABS,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByTestId("provider-mcp-tab")).toBeDefined();
    expect(
      screen.getByRole("tab", { name: "MCP" }).getAttribute("data-state"),
    ).toBe("active");
    expect(useProvidersFocusStore.getState().focusHarnessId).toBeNull();
    expect(useProvidersFocusStore.getState().focusTab).toBeNull();
  });

  it("opens the FOCUSED provider's own first tab when no focusTab is given", () => {
    // The "Add API key" CTA sets `focusHarnessId` and no `focusTab`, so the
    // initial tab falls out of the default rule. That default is now
    // provider-dependent (account -> usage -> ...), which makes deriving it
    // from the RAIL'S FIRST provider actively wrong: opencode has no API key
    // and defaults to `usage`, and because amp also advertises `usage` the
    // stale value survives `resolveTabForProvider` and the pane settles on
    // the usage tab - never showing the key field the CTA exists to
    // reach.
    useProvidersFocusStore.getState().setFocusHarnessId("amp");

    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: OPENCODE_CANDIDATES,
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
        providerState({
          providerId: "amp",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
          apiKey: { supported: true, configured: false, source: null },
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      screen.getByRole("tab", { name: "Profiles & Limits" }),
    ).toBeDefined();
    expect(
      screen.getByRole("tab", { name: "Account" }).getAttribute("data-state"),
    ).toBe("active");
    const account = within(screen.getByRole("tabpanel"));
    expect(account.queryByRole("region", { name: "Key" })).toBeNull();
    expect(account.getByLabelText("API key")).toBeDefined();
    expect(account.getByRole("button", { name: "Save" })).toBeDefined();
    expect(useProvidersFocusStore.getState().focusHarnessId).toBeNull();
  });

  it("keeps a preferred account tab on Account when usage is also supported", () => {
    useProvidersFocusStore.getState().setFocusHarnessId("cursor");
    useProvidersFocusStore.getState().setFocusTab("account");
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
          apiKey: { supported: true, configured: false, source: null },
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      screen.getByRole("tab", { name: "Profiles & Limits" }),
    ).toBeDefined();
    expect(
      screen.getByRole("tab", { name: "Account" }).getAttribute("data-state"),
    ).toBe("active");
    expect(
      within(screen.getByRole("tabpanel")).getByLabelText("API key"),
    ).toBeDefined();
    expect(
      within(screen.getByRole("tabpanel")).queryByRole("region", {
        name: "Key",
      }),
    ).toBeNull();
    expect(useProvidersFocusStore.getState().focusTab).toBeNull();
  });

  it.each([
    { focusTab: "general", why: "the target provider does not support it" },
    { focusTab: "skills", why: "it names the skills a computer advertises" },
  ])("ignores a focusTab of $focusTab, when $why", ({ focusTab }) => {
    useProvidersFocusStore.getState().setFocusHarnessId("cursor");
    useProvidersFocusStore.getState().setFocusTab(focusTab);

    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: CURSOR_TABS,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByRole("tab", { name: "CLI & Args" })).toBeNull();
    expect(
      screen.getByRole("tab", { name: "Env" }).getAttribute("data-state"),
    ).toBe("active");
  });

  it("shows the Plugins tab body", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("Plugins");
    // The "Installed plugins" heading was replaced with the shared scope
    // picker. Match the MCP suite's aria-label idiom so this both identifies
    // the Plugins tab body and covers the control the heading used to stand
    // in for.
    expect(
      screen.getByRole("button", { name: /^Plugins location/ }),
    ).toBeDefined();
  });

  it("does not render profile management when the host reports no profiles", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByText("Profiles")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a profile" })).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "Add a profile" }),
    ).toBeNull();
  });

  it("links blocked profile sign-in to CLI setup without repeating its progress", () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "",
                version: null,
                available: false,
                versionPending: false,
              },
            ],
            envOverrides: [],
            nativeCapabilities: FULL_TABS,
            profiles: [
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: null,
                tier: null,
                authStatus: "unauthenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
          availabilityPending: false,
          managedInstallState: { status: "downloading", percent: 100 },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    expect(
      screen.getByText("Sign-in is unavailable until CLI setup is complete."),
    ).toBeDefined();
    expect(screen.queryByText("Preparing Codex… 100%")).toBeNull();
    expect(screen.queryByText("Installing · 100%")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "CLI & Args" }));

    expect(
      screen
        .getByRole("tab", { name: "CLI & Args" })
        .getAttribute("data-state"),
    ).toBe("active");
    expect(
      screen.getByRole("progressbar", { name: "Installing · 100%" }),
    ).toBeDefined();
  });

  it("draws the local sign-in as a read-only row whose one verb starts a new sign-in", () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    expect(
      screen.getByRole("button", {
        name: "Codex profile: Local sign-in on dev-box",
      }),
    ).toBeDefined();
    const ownLoginRow = document.querySelector(
      '[data-slot="profile-summary-actions"]',
    );
    if (!(ownLoginRow instanceof HTMLElement)) {
      throw new Error("Expected local sign-in row");
    }
    expect(ownLoginRow.className).toContain("flex-wrap");
    expect(screen.queryByText("works on this computer only")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Sign in to use everywhere" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
    expect(screen.queryByText(/Couldn't check/)).toBeNull();
    expect(
      screen.queryByText("Terminal", { selector: '[data-slot="badge"]' }),
    ).toBeNull();
    const status = within(ownLoginRow).getByText("Signed in");
    expect(status.getAttribute("data-slot")).toBe("badge");
    expect(status.getAttribute("data-variant")).toBe("outline");
    expect(status.getAttribute("data-size")).toBe("xs");
    const email = within(ownLoginRow).getByText("a•••@e…");
    expect(email.className).toContain("truncate");
    expect(screen.queryByText("ambient@example.test")).toBeNull();
    expect(
      within(ownLoginRow).getByRole("button", {
        name: "Reveal email for Local sign-in",
      }),
    ).toBeDefined();
    expect(
      within(ownLoginRow).queryByRole("button", { name: "Sign in" }),
    ).toBeNull();
    expect(
      within(ownLoginRow).queryByRole("button", { name: "Retry" }),
    ).toBeNull();
    const manage = within(ownLoginRow).getByRole("button", {
      name: "Manage profile",
    });
    expect(manage.getAttribute("data-size")).toBe("xs");
    expect(manage.getAttribute("data-variant")).toBe("outline");
    expect(providerMocks.startLoginMutate).not.toHaveBeenCalled();
  });

  describe("the local sign-in row on a Local pick", () => {
    // Both sources of the reconciled verdict (`isProviderAmbientSignedOut` /
    // `isProviderAmbientAuthenticated`) are driven from the SAME status here,
    // as a real `providers.list` row keeps them: the top-level summary and
    // the ambient profile row answer together, never one lagging the other
    // in a fixture that only varies one of the two.
    function renderOwnLogin(
      authStatus: ProviderProfile["auth"]["status"],
      authPending: boolean,
    ): HTMLElement {
      useSettingsEnvironmentPickStore.setState({
        pick: {
          kind: "local",
          hostId: hostScopeMocks.hostId,
          hostName: "windows-test-machine",
        },
      });
      const auth: ProviderAuth = {
        status: authStatus,
        badgeText: null,
        label: null,
        detail: null,
      };
      providerMocks.listResult.data = {
        providers: [
          {
            ...providerStateWithAuth(
              {
                providerId: "claude-code",
                selected: { kind: "bundled" },
                candidates: [
                  {
                    kind: "bundled",
                    path: "/opt/traycer/bin/claude",
                    version: "1.0.0",
                    available: true,
                    versionPending: false,
                  },
                ],
                envOverrides: [],
              },
              auth,
              authPending,
            ),
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: null,
                tier: null,
                authStatus,
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
            loginCapability: {
              oauthArgs: ["auth", "login"],
              token: null,
              codePaste: null,
              terminalLogin: null,
              remoteSafe: null,
              selfOpensBrowser: null,
            },
          },
        ],
      };
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      openProfilesTab();
      // The ambient profile is the only one here, so it is also the
      // selected row: one match regardless of which branch it renders.
      const row = document.querySelector(
        '[data-slot="profile-summary-actions"]',
      );
      if (!(row instanceof HTMLElement))
        throw new Error("Expected local sign-in row");
      return row;
    }

    it("shows Signed in and Manage profile on a usable terminal login, with no sign-in verb", () => {
      const row = renderOwnLogin("authenticated", false);

      expect(row.className).toContain("flex-wrap");
      expect(within(row).getByText("Email unavailable")).toBeDefined();
      const status = within(row).getByText("Signed in");
      expect(status.getAttribute("data-variant")).toBe("outline");
      expect(status.getAttribute("data-size")).toBe("xs");
      expect(within(row).queryByRole("button", { name: "Sign in" })).toBeNull();
      expect(screen.queryByText("works on this computer only")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Sign in to use everywhere" }),
      ).toBeNull();
      expect(within(row).queryByText(/Couldn't check/)).toBeNull();
      const manage = within(row).getByRole("button", {
        name: "Manage profile",
      });
      expect(manage.getAttribute("data-size")).toBe("xs");
      expect(manage.getAttribute("data-variant")).toBe("outline");
    });

    it("shows Signed out and Sign in on a definitively signed-out login", () => {
      const row = renderOwnLogin("unauthenticated", false);

      expect(within(row).queryByText(/isn't signed in on/)).toBeNull();
      expect(within(row).queryByText("works on this computer only")).toBeNull();
      const status = within(row).getByText("Signed out");
      expect(status.getAttribute("data-slot")).toBe("badge");
      expect(status.getAttribute("data-variant")).toBe("outline");
      const signIn = within(row).getByRole("button", { name: "Sign in" });
      expect(signIn.getAttribute("data-size")).toBe("xs");
      expect(signIn.getAttribute("data-variant")).toBe("secondary");
      expect(
        within(row).getByRole("button", { name: "Manage profile" }),
      ).toBeDefined();
      expect(within(row).queryByRole("button", { name: "Details" })).toBeNull();
    });

    it("badges an unavailable check as Unavailable, with no Retry on the row", () => {
      const row = renderOwnLogin("unavailable", false);

      expect(within(row).queryByText(/Couldn't check/)).toBeNull();
      const status = within(row).getByText("Unavailable");
      expect(status.getAttribute("data-slot")).toBe("badge");
      expect(within(row).queryByRole("button", { name: "Retry" })).toBeNull();
      expect(providerMocks.refreshProviders).not.toHaveBeenCalled();
    });

    it("keeps the Unavailable badge while the probe is still running, with no Retry", () => {
      const row = renderOwnLogin("unavailable", true);

      expect(within(row).queryByText(/Checking/)).toBeNull();
      expect(within(row).getByText("Unavailable")).toBeDefined();
      expect(within(row).queryByText(/Couldn't check/)).toBeNull();
      expect(within(row).queryByRole("button", { name: "Retry" })).toBeNull();
      expect(
        within(row).queryByText("Signed in", {
          selector: '[data-slot="badge"]',
        }),
      ).toBeNull();
    });

    function disabledAmbientProfile(): ProviderProfile {
      return {
        ...profile({
          profileId: "ambient",
          kind: "ambient",
          label: "Terminal account",
          email: "ambient@example.test",
          tier: null,
          authStatus: "authenticated",
          duplicateOfProfileId: null,
          ambientDriftNotice: null,
        }),
        enabled: false,
      };
    }

    async function renderLocalSignInHostPage(input: {
      readonly hostId: string;
      readonly getProvider: () => ProvidersListEnvelope["providers"][number];
      readonly handlers: MockHandlerMap<HostRpcRegistry>;
      readonly run: (ctx: {
        readonly messenger: MockHostMessenger<HostRpcRegistry>;
        readonly refetchList: () => Promise<void>;
      }) => Promise<void> | void;
    }): Promise<void> {
      const previousScope = {
        status: hostScopeMocks.status,
        client: hostScopeMocks.client,
        hostId: hostScopeMocks.hostId,
        host: hostScopeMocks.host,
        hosts: hostScopeMocks.hosts,
      };
      const scopeHost = hostScopeOptionFixture({
        hostId: input.hostId,
        name: "dev-box",
      });
      const { client, messenger } = buildEnvironmentClient({
        hostId: input.hostId,
        handlers: {
          "providers.list": () => ({
            providers: [input.getProvider()],
            native: null,
            offersSignIns: true,
          }),
          ...input.handlers,
        },
      });
      providerMocks.liveList = true;
      providerMocks.liveClient = client;
      hostScopeMocks.hostId = input.hostId;
      hostScopeMocks.host = scopeHost;
      hostScopeMocks.hosts = [scopeHost];
      hostScopeMocks.status = "ready";
      hostScopeMocks.client = { getActiveHostId: () => input.hostId };
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "local", hostId: input.hostId, hostName: "dev-box" },
      });
      recordNegotiatedHostManifest(input.hostId, {
        "providers.list": { major: 10, minor: 20 },
        "providers.startLogin": { major: 1, minor: 5 },
        "providers.awaitLogin": { major: 2, minor: 4 },
        "providers.setProfileEnabled": { major: 1, minor: 0 },
      });

      const pageQueryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      const listKey = providersListQueryKey(input.hostId);
      const view = rtlRender(
        <QueryClientProvider client={pageQueryClient}>
          <TooltipProvider>
            <PersonalPageContext.Provider
              value={{
                section: "providers",
                pick: {
                  kind: "local",
                  hostId: input.hostId,
                  hostName: "dev-box",
                },
                state: { kind: "unknown" },
                hostName: "dev-box",
                hostId: null,
                client: null,
                notices: [],
              }}
            >
              <ProvidersSettingsPanel />
            </PersonalPageContext.Provider>
          </TooltipProvider>
        </QueryClientProvider>,
      );
      try {
        await screen.findByRole("tab", { name: "Profiles & Limits" });
        fireEvent.click(railProviderRow(/^Codex/, false));
        openProfilesTab();
        await input.run({
          messenger,
          refetchList: () =>
            pageQueryClient.refetchQueries({ queryKey: listKey, exact: true }),
        });
      } finally {
        view.unmount();
        hostScopeMocks.status = previousScope.status;
        hostScopeMocks.client = previousScope.client;
        hostScopeMocks.hostId = previousScope.hostId;
        hostScopeMocks.host = previousScope.host;
        hostScopeMocks.hosts = previousScope.hosts;
      }
    }

    it("lists a signed-out localSignIn first on Profiles & Limits only, omits its switch, opens the sign-in dialog, and hides Manage profile", async () => {
      providerMocks.realStartLogin = true;
      await renderLocalSignInHostPage({
        hostId: "local-signed-out-host",
        getProvider: uncoveredLocalSignInProviderState,
        handlers: {
          "providers.startLogin": () => ({
            url: null,
            started: false,
            profileId: null,
            userCode: null,
            failure: null,
            pending: null,
            pack: null,
            targetRefusal: "not-available-yet",
            acceptsCode: null,
          }),
        },
        run: async () => {
          const menuItems = screen.getAllByRole("menuitem");
          expect(menuItems[0]?.textContent).toContain(
            "Local sign-in on dev-box",
          );
          expect(
            screen.getByRole("button", {
              name: "Codex profile: Local sign-in on dev-box",
            }),
          ).toBeDefined();
          expect(
            screen.queryByRole("switch", {
              name: /^Allow agents to use Local sign-in/,
            }),
          ).toBeNull();
          expect(
            screen.getByRole("switch", { name: "Allow agents to use Work" }),
          ).toBeDefined();
          const row = document.querySelector(
            '[data-slot="profile-summary-actions"]',
          );
          if (!(row instanceof HTMLElement)) {
            throw new Error("Expected selected profile summary row");
          }
          expect(
            within(row).getByRole("button", { name: "Sign in" }),
          ).toBeDefined();
          expect(
            within(row).queryByRole("button", { name: "Manage profile" }),
          ).toBeNull();

          for (const tabName of ["CLI & Args", "Env"]) {
            selectTab(tabName);
            expect(screen.queryByText("Local sign-ins")).toBeNull();
            expect(screen.queryByText("Not signed in")).toBeNull();
            expect(
              screen.queryByRole("button", { name: /^Sign in/ }),
            ).toBeNull();
          }

          openProfilesTab();
          fireEvent.click(
            await screen.findByRole("button", { name: "Sign in" }),
          );
          expect(
            await screen.findByRole("dialog", { name: "Sign in on dev-box" }),
          ).toBeDefined();
        },
      });
    });

    it("lets Work turn on when the provider is off with signed-out localSignIn, and holds Work when on as the only enabled profile", async () => {
      providerMocks.useRealProfileEnablementMutation = true;
      const base = uncoveredLocalSignInProviderState();
      const disabledWorkProvider = {
        ...base,
        enabled: false,
        profiles: base.profiles.map((entry) => ({ ...entry, enabled: false })),
      };
      await renderLocalSignInHostPage({
        hostId: "local-signed-out-off-provider",
        getProvider: () => disabledWorkProvider,
        handlers: {
          "providers.setProfileEnabled": (request) => ({
            profileId: request.profileId,
            enabled: request.enabled,
          }),
        },
        run: async ({ messenger }) => {
          const workSwitch = within(
            screen.getByRole("group", { name: "Work profile controls" }),
          ).getByRole("switch", { name: "Allow agents to use Work" });
          expect(workSwitch.getAttribute("aria-checked")).toBe("false");
          expect(workSwitch.getAttribute("aria-disabled")).toBeNull();
          expect(tooltipTextNear(workSwitch)).not.toContain(
            "is turned off. Turn it on to change its profiles.",
          );
          fireEvent.click(workSwitch);

          await waitFor(() =>
            expect(
              messenger.calls.filter(
                (call) => call.method === "providers.setProfileEnabled",
              ),
            ).toHaveLength(1),
          );
          expect(
            messenger.calls.find(
              (call) => call.method === "providers.setProfileEnabled",
            )?.params,
          ).toEqual({
            providerId: "codex",
            profileId: "managed-1",
            enabled: true,
          });
        },
      });

      await renderLocalSignInHostPage({
        hostId: "local-signed-out-only-work-enabled",
        getProvider: () => base,
        handlers: {
          "providers.setProfileEnabled": (request) => ({
            profileId: request.profileId,
            enabled: request.enabled,
          }),
        },
        run: ({ messenger }) => {
          const workSwitch = within(
            screen.getByRole("group", { name: "Work profile controls" }),
          ).getByRole("switch", { name: "Allow agents to use Work" });
          expect(workSwitch.getAttribute("aria-checked")).toBe("true");
          expect(workSwitch.getAttribute("aria-disabled")).toBe("true");
          expect(tooltipTextNear(workSwitch)).toBe(
            "Enable another profile before disabling this one.",
          );
          fireEvent.click(workSwitch);
          expect(
            messenger.calls.filter(
              (call) => call.method === "providers.setProfileEnabled",
            ),
          ).toHaveLength(0);
        },
      });
    });

    it.each(["authenticated", "unauthenticated"] as const)(
      "lists a disabled localSignIn found %s first with its dropdown switch and sends profileId ambient when switched on",
      async (authStatus) => {
        providerMocks.useRealProfileEnablementMutation = true;
        const base = codePasteReauthProviderState();
        await renderLocalSignInHostPage({
          hostId: "local-disabled-host",
          getProvider: () => ({
            ...base,
            profiles: base.profiles.filter(
              (entry) => entry.profileId !== "ambient",
            ),
            localSignIn: {
              status: "disabled",
              needsSignIn: false,
              disabledProfile: {
                ...disabledAmbientProfile(),
                auth: {
                  status: authStatus,
                  badgeText: null,
                  label: null,
                  detail: null,
                },
              },
            },
          }),
          handlers: {
            "providers.setProfileEnabled": (request) => ({
              profileId: request.profileId,
              enabled: request.enabled,
            }),
          },
          run: async ({ messenger }) => {
            const menuItems = screen.getAllByRole("menuitem");
            expect(menuItems[0]?.textContent).toContain(
              "Local sign-in on dev-box",
            );
            expect(
              screen.queryByRole("button", { name: /^Sign in/ }),
            ).toBeNull();

            const dropdownSwitch = within(
              screen.getByRole("group", {
                name: "Local sign-in on dev-box profile controls",
              }),
            ).getByRole("switch", {
              name: "Allow agents to use Local sign-in on dev-box",
            });
            expect(dropdownSwitch.getAttribute("aria-checked")).toBe("false");
            fireEvent.click(dropdownSwitch);

            await waitFor(() =>
              expect(
                messenger.calls.filter(
                  (call) => call.method === "providers.setProfileEnabled",
                ),
              ).toHaveLength(1),
            );
            expect(
              messenger.calls.find(
                (call) => call.method === "providers.setProfileEnabled",
              )?.params,
            ).toEqual({
              providerId: "codex",
              profileId: "ambient",
              enabled: true,
            });
          },
        });
      },
    );

    it("opens with Work selected when localSignIn has disabledProfile and Work is usable, while keeping localSignIn first in the list", async () => {
      const base = codePasteReauthProviderState();
      await renderLocalSignInHostPage({
        hostId: "local-disabled-selects-work",
        getProvider: () => ({
          ...base,
          profiles: base.profiles.filter(
            (entry) => entry.profileId !== "ambient",
          ),
          localSignIn: {
            status: "disabled",
            needsSignIn: false,
            disabledProfile: disabledAmbientProfile(),
          },
        }),
        handlers: {},
        run: () => {
          expect(
            screen.getByRole("button", { name: "Codex profile: Work" }),
          ).toBeDefined();
          const row = document.querySelector(
            '[data-slot="profile-summary-actions"]',
          );
          if (!(row instanceof HTMLElement)) {
            throw new Error("Expected selected Work summary row");
          }
          expect(within(row).getByText("w•••@e…")).toBeDefined();

          const menuItems = screen.getAllByRole("menuitem");
          expect(menuItems[0]?.textContent).toContain(
            "Local sign-in on dev-box",
          );
          expect(menuItems[1]?.textContent).toContain("Work");
        },
      });
    });

    it("shows Manage profile and omits Sign in to use everywhere when localSignIn is signed in with offersSignIns true", async () => {
      await renderLocalSignInHostPage({
        hostId: "local-signed-in-host",
        getProvider: signedInLocalSignInProviderState,
        handlers: {},
        run: () => {
          const menuItems = screen.getAllByRole("menuitem");
          expect(menuItems[0]?.textContent).toContain(
            "Local sign-in on dev-box",
          );
          const row = document.querySelector(
            '[data-slot="profile-summary-actions"]',
          );
          if (!(row instanceof HTMLElement)) {
            throw new Error("Expected signed-in local row");
          }
          expect(
            within(row).getByRole("button", { name: "Manage profile" }),
          ).toBeDefined();
          expect(
            screen.queryByRole("button", {
              name: "Sign in to use everywhere",
            }),
          ).toBeNull();
          expect(
            within(row).queryByRole("button", { name: "Sign in" }),
          ).toBeNull();
        },
      });
    });

    it("switches an open Manage profile dialog on a signed-in localSignIn to Unavailable when providers.list turns signed out", async () => {
      const signedIn = signedInLocalSignInProviderState();
      let currentProvider: ProvidersListEnvelope["providers"][number] = {
        ...signedIn,
        profiles: signedIn.profiles.filter((entry) => entry.kind === "ambient"),
      };
      await renderLocalSignInHostPage({
        hostId: "local-manage-turns-signed-out",
        getProvider: () => currentProvider,
        handlers: {},
        run: async ({ refetchList }) => {
          const row = document.querySelector(
            '[data-slot="profile-summary-actions"]',
          );
          if (!(row instanceof HTMLElement)) {
            throw new Error("Expected signed-in local row");
          }
          fireEvent.click(
            within(row).getByRole("button", { name: "Manage profile" }),
          );

          const dialog = await screen.findByRole("dialog", {
            name: "Edit profile",
          });
          expect(within(dialog).getByLabelText("Profile name")).toBeDefined();
          expect(
            within(dialog).getByRole("button", { name: "Save changes" }),
          ).toBeDefined();
          expect(
            within(dialog).getAllByRole("button", { name: /^Use color / })
              .length,
          ).toBeGreaterThan(0);

          currentProvider = {
            ...signedIn,
            auth: {
              status: "unauthenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            profiles: [],
            localSignIn: { status: "signed-out", needsSignIn: true },
          };
          await refetchList();

          const unavailableDialog = await screen.findByRole("dialog", {
            name: "Local sign-in",
          });
          expect(
            within(unavailableDialog).getByText("Unavailable"),
          ).toBeDefined();
          expect(
            within(unavailableDialog).queryByLabelText("Profile name"),
          ).toBeNull();
          expect(
            within(unavailableDialog).queryByRole("button", {
              name: "Save changes",
            }),
          ).toBeNull();
          expect(
            within(unavailableDialog).queryByRole("button", {
              name: /^Use color /,
            }),
          ).toBeNull();
        },
      });
    });
  });

  it.each([
    "disabled report",
    "providers.list error",
    "selection changed before commit",
    "provider focus changed before commit",
    "live scope read refused before commit",
  ] as const)(
    "does not dispatch a Local sign-in retry after its queued host report %s",
    async (failureMode) => {
      const hostId = "local";
      const scopeHost = hostScopeOptionFixture({ hostId });
      const scopeHosts = [scopeHost];
      let providerRow = uncoveredLocalSignInProviderState();
      let providersListFails = false;
      let startCalls = 0;
      let releaseHeldStart!: (
        response: ResponseOfMethod<HostRpcRegistry, "providers.startLogin">,
      ) => void;
      const heldStart = new Promise<
        ResponseOfMethod<HostRpcRegistry, "providers.startLogin">
      >((resolve) => {
        releaseHeldStart = resolve;
      });
      const notStarted: ResponseOfMethod<
        HostRpcRegistry,
        "providers.startLogin"
      > = {
        url: null,
        started: false,
        profileId: null,
        userCode: null,
        failure: null,
        pending: null,
        pack: null,
        targetRefusal: "not-available-yet",
        acceptsCode: null,
      };
      const { client, messenger } = buildEnvironmentClient({
        hostId,
        handlers: {
          "providers.list": () => {
            if (providersListFails) {
              throw new HostRpcError({
                code: "RPC_ERROR",
                message: "providers.list failed",
                requestId: "req-queued-local-sign-in-list-error",
                method: "providers.list",
                fatalDetails: null,
              });
            }
            return {
              providers: [providerRow],
              native: null,
              offersSignIns: true,
            };
          },
          "providers.startLogin": () => {
            startCalls += 1;
            if (startCalls === 1) return notStarted;
            if (startCalls === 2) return heldStart;
            throw new Error("Unexpected providers.startLogin dispatch");
          },
        },
      });
      providerMocks.liveList = true;
      providerMocks.liveClient = client;
      providerMocks.realStartLogin = true;
      const startLoginDispatches = vi.spyOn(client, "requestForWithOptions");
      hostScopeMocks.hostId = hostId;
      hostScopeMocks.host = scopeHost;
      hostScopeMocks.hosts = scopeHosts;
      hostScopeMocks.client = { getActiveHostId: () => hostId };
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "local", hostId, hostName: "dev-box" },
      });
      recordNegotiatedHostManifest(hostId, {
        "providers.list": { major: 10, minor: 20 },
        "providers.startLogin": { major: 1, minor: 5 },
        "providers.awaitLogin": { major: 2, minor: 4 },
      });

      const pageQueryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      rtlRender(
        <QueryClientProvider client={pageQueryClient}>
          <TooltipProvider>
            <PersonalPageContext.Provider
              value={{
                section: "providers",
                pick: { kind: "local", hostId, hostName: "dev-box" },
                state: { kind: "unknown" },
                hostName: "dev-box",
                hostId: null,
                client: null,
                notices: [],
              }}
            >
              <ProvidersSettingsPanel />
            </PersonalPageContext.Provider>
          </TooltipProvider>
        </QueryClientProvider>,
      );
      const listKey = providersListQueryKey(hostId);
      await waitFor(() => {
        expect(
          pageQueryClient.getQueryData<
            ResponseOfMethod<HostRpcRegistry, "providers.list">
          >(listKey)?.providers[0]?.localSignIn?.status,
        ).toBe("signed-out");
      });
      await screen.findByRole("tab", { name: "Profiles & Limits" });
      fireEvent.click(railProviderRow(/^Codex/, false));
      openProfilesTab();
      fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));

      const dialog = await screen.findByRole("dialog", {
        name: "Sign in on dev-box",
      });
      expect(await within(dialog).findByRole("alert")).toBeDefined();
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.startLogin",
        ),
      ).toHaveLength(1);

      const heldRequest = client.request("providers.startLogin", {
        providerId: "codex",
        profileId: null,
        createProfile: null,
        holderId: null,
        target: null,
      });
      try {
        await waitFor(() => {
          expect(
            messenger.calls.filter(
              (call) => call.method === "providers.startLogin",
            ),
          ).toHaveLength(2);
        });

        const retry = within(dialog).getByRole("button", { name: "Try again" });
        expect(retry).toHaveProperty("disabled", false);
        fireEvent.click(retry);
        await waitFor(() => {
          expect(
            startLoginDispatches.mock.calls.filter(
              (call) => call[1] === "providers.startLogin",
            ),
          ).toHaveLength(2);
        });
        const queuedRetry = startLoginDispatches.mock.calls
          .filter((call) => call[1] === "providers.startLogin")
          .at(1);
        expect(queuedRetry?.[0]?.hostId).toBe(hostId);
        expect(queuedRetry?.[2]).toMatchObject({
          providerId: "codex",
          profileId: null,
          target: null,
        });
        expect(
          pageQueryClient.isMutating({
            mutationKey: providersMutationKeys.startLogin(),
          }),
        ).toBe(1);
        expect(
          messenger.calls.filter(
            (call) => call.method === "providers.startLogin",
          ),
        ).toHaveLength(2);

        if (
          failureMode === "selection changed before commit" ||
          failureMode === "provider focus changed before commit" ||
          failureMode === "live scope read refused before commit"
        ) {
          await act(async () => {
            if (failureMode === "selection changed before commit") {
              useSettingsEnvironmentPickStore.getState().setPick({
                kind: "personal",
              });
            } else if (failureMode === "provider focus changed before commit") {
              useProvidersFocusStore.getState().setFocusHarnessId("claude");
            } else {
              scopeHosts.splice(0);
            }
            releaseHeldStart(notStarted);
            await heldRequest;
          });
          await waitFor(() => {
            expect(
              pageQueryClient.isMutating({
                mutationKey: providersMutationKeys.startLogin(),
              }),
            ).toBe(0);
          });
          expect(pageQueryClient.getQueryState(listKey)?.status).toBe(
            "success",
          );
          expect(
            pageQueryClient.getQueryData<
              ResponseOfMethod<HostRpcRegistry, "providers.list">
            >(listKey)?.providers[0]?.localSignIn?.status,
          ).toBe("signed-out");
          expect(
            messenger.calls.filter(
              (call) => call.method === "providers.startLogin",
            ),
          ).toHaveLength(2);
          if (failureMode === "selection changed before commit") {
            expect(useSettingsEnvironmentPickStore.getState().pick?.kind).toBe(
              "personal",
            );
          } else {
            expect(
              useSettingsEnvironmentPickStore.getState().pick,
            ).toMatchObject({
              kind: "local",
              hostId,
            });
            if (failureMode === "provider focus changed before commit") {
              expect(useProvidersFocusStore.getState().focusHarnessId).toBe(
                null,
              );
            } else {
              expect(scopeHosts).toEqual([]);
            }
          }
          return;
        }

        if (failureMode === "disabled report") {
          providerRow = {
            ...providerRow,
            localSignIn: { status: "disabled", needsSignIn: false },
          };
        } else {
          providersListFails = true;
        }
        await pageQueryClient.refetchQueries({
          queryKey: listKey,
          exact: true,
        });
        await waitFor(() => {
          expect(pageQueryClient.getQueryState(listKey)?.status).toBe(
            failureMode === "providers.list error" ? "error" : "success",
          );
          const retainedList =
            pageQueryClient.getQueryData<
              ResponseOfMethod<HostRpcRegistry, "providers.list">
            >(listKey);
          expect(retainedList?.providers[0]?.localSignIn?.status).toBe(
            failureMode === "disabled report" ? "disabled" : "signed-out",
          );
        });
        expect(screen.getByRole("dialog", { name: "Sign in on dev-box" })).toBe(
          dialog,
        );
        releaseHeldStart(notStarted);
        await heldRequest;
        await waitFor(() => {
          expect(
            pageQueryClient.isMutating({
              mutationKey: providersMutationKeys.startLogin(),
            }),
          ).toBe(0);
          expect(
            within(dialog).getByRole("button", { name: "Try again" }),
          ).toHaveProperty("disabled", true);
        });

        expect(
          messenger.calls.filter(
            (call) => call.method === "providers.startLogin",
          ),
        ).toHaveLength(2);
        expect(screen.getByRole("dialog", { name: "Sign in on dev-box" })).toBe(
          dialog,
        );
        expect(within(dialog).getByRole("alert").textContent).toContain(
          "Sign-in did not start.",
        );
        expect(
          within(dialog).getByRole("button", { name: "Try again" }),
        ).toHaveProperty("disabled", true);

        if (failureMode === "providers.list error") {
          const dialogBeforeEscape = screen.getByRole("dialog", {
            name: "Sign in on dev-box",
          });
          const dialogRemovedByEscape =
            waitForElementToBeRemoved(dialogBeforeEscape);
          fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
          await dialogRemovedByEscape;
          expect(
            await screen.findByText(/Couldn't load provider state/),
          ).toBeTruthy();
          expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
          expect(
            messenger.calls.filter(
              (call) => call.method === "providers.startLogin",
            ),
          ).toHaveLength(2);
        }
      } finally {
        releaseHeldStart(notStarted);
        await heldRequest.catch(() => undefined);
      }
    },
  );

  it("keeps a named browser sign-in attempt through pane, portal and host concealment", async () => {
    const hostId = "local";
    const previousScope = {
      status: hostScopeMocks.status,
      client: hostScopeMocks.client,
      hostId: hostScopeMocks.hostId,
      host: hostScopeMocks.host,
      hosts: hostScopeMocks.hosts,
    };
    let releaseHeldAwait!: (
      response: ResponseOfMethod<HostRpcRegistry, "providers.awaitLogin">,
    ) => void;
    const heldAwait = new Promise<
      ResponseOfMethod<HostRpcRegistry, "providers.awaitLogin">
    >((resolve) => {
      releaseHeldAwait = resolve;
    });
    const awaitAuthenticated: ResponseOfMethod<
      HostRpcRegistry,
      "providers.awaitLogin"
    > = {
      state: {
        ...signedInLocalSignInProviderState(),
        auth: {
          status: "authenticated",
          badgeText: null,
          label: null,
          detail: null,
        },
      },
      existingProfileId: null,
      codeRejected: false,
      refusal: null,
      installation: null,
      profileOutcome: null,
      signInRequest: null,
    };
    let providerReport = uncoveredLocalSignInProviderState();
    const startAnswer: ResponseOfMethod<
      HostRpcRegistry,
      "providers.startLogin"
    > = {
      url: "https://example.test/sign-in",
      started: true,
      profileId: null,
      userCode: null,
      failure: null,
      pending: null,
      pack: null,
      targetRefusal: null,
      acceptsCode: null,
    };
    const { client, messenger } = buildEnvironmentClient({
      hostId,
      handlers: {
        "providers.list": () => ({
          providers: [providerReport],
          native: null,
          offersSignIns: true,
        }),
        "providers.startLogin": () => startAnswer,
        "providers.awaitLogin": () => heldAwait,
        "providers.cancelLogin": () => ({ cancelled: true }),
      },
    });
    providerMocks.liveList = true;
    providerMocks.liveClient = client;
    providerMocks.realStartLogin = true;
    const namedHostDispatches = vi.spyOn(client, "requestForWithOptions");
    hostScopeMocks.hostId = hostId;
    hostScopeMocks.host = hostScopeOptionFixture({
      hostId,
      name: "dev-box",
      isLocalMachine: true,
    });
    hostScopeMocks.status = "ready";
    hostScopeMocks.client = { getActiveHostId: () => hostId };
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId, hostName: "dev-box" },
    });
    recordNegotiatedHostManifest(hostId, {
      "providers.list": { major: 10, minor: 20 },
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 4 },
      "providers.cancelLogin": { major: 1, minor: 1 },
    });

    const pageQueryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const page = (focused: boolean, portalConcealed: boolean): ReactNode => (
      <QueryClientProvider client={pageQueryClient}>
        <TooltipProvider>
          <PortalConcealmentProvider value={portalConcealed}>
            <PaneSurfaceActivityContext.Provider
              value={{ visible: true, focused }}
            >
              <PersonalPageContext.Provider
                value={{
                  section: "providers",
                  pick: { kind: "local", hostId, hostName: "dev-box" },
                  state: { kind: "unknown" },
                  hostName: "dev-box",
                  hostId: null,
                  client: null,
                  notices: [],
                }}
              >
                <ProvidersSettingsPanel />
              </PersonalPageContext.Provider>
            </PaneSurfaceActivityContext.Provider>
          </PortalConcealmentProvider>
        </TooltipProvider>
      </QueryClientProvider>
    );
    const view = rtlRender(page(true, false));
    try {
      await screen.findByRole("tab", { name: "Profiles & Limits" });
      fireEvent.click(railProviderRow(/^Codex/, false));
      openProfilesTab();
      fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));

      await screen.findByRole("dialog", { name: "Sign in on dev-box" });
      await waitFor(() => {
        expect(
          messenger.calls.filter(
            (call) => call.method === "providers.startLogin",
          ),
        ).toHaveLength(1);
        expect(
          messenger.calls.filter(
            (call) => call.method === "providers.awaitLogin",
          ),
        ).toHaveLength(1);
      });
      const originalStart = namedHostDispatches.mock.calls.find(
        (call) => call[1] === "providers.startLogin",
      );
      expect(originalStart?.[0]?.hostId).toBe(hostId);
      expect(originalStart?.[2]).toMatchObject({
        providerId: "codex",
        profileId: null,
        target: null,
        createProfile: null,
      });
      const originalAwait = namedHostDispatches.mock.calls.find(
        (call) => call[1] === "providers.awaitLogin",
      );
      expect(originalAwait?.[0]?.hostId).toBe(hostId);
      expect(originalAwait?.[2]).toMatchObject({
        providerId: "codex",
        profileId: null,
      });
      expect(
        screen.getByRole("button", { name: "Cancel sign-in" }),
      ).toBeTruthy();

      const dialogBeforePaneHide = screen.getByRole("dialog", {
        name: "Sign in on dev-box",
      });
      const paneDialogRemoved = waitForElementToBeRemoved(dialogBeforePaneHide);
      view.rerender(page(false, false));
      await paneDialogRemoved;

      view.rerender(page(true, false));
      const dialogBeforeScopeOutage = await screen.findByRole("dialog", {
        name: "Sign in on dev-box",
      });
      expect(
        within(dialogBeforeScopeOutage).getByRole("button", {
          name: "Cancel sign-in",
        }),
      ).toBeTruthy();
      hostScopeMocks.status = "unreachable";
      hostScopeMocks.client = null;
      const outageDialogRemoved = waitForElementToBeRemoved(
        dialogBeforeScopeOutage,
      );
      view.rerender(page(true, false));
      expect(await screen.findByTestId("host-scope-unreachable")).toBeTruthy();
      await outageDialogRemoved;
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.startLogin",
        ),
      ).toHaveLength(1);
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.awaitLogin",
        ),
      ).toHaveLength(1);

      hostScopeMocks.status = "ready";
      hostScopeMocks.client = { getActiveHostId: () => hostId };
      view.rerender(page(true, false));
      const dialog = await screen.findByRole("dialog", {
        name: "Sign in on dev-box",
      });
      expect(
        within(dialog).getByRole("button", { name: "Cancel sign-in" }),
      ).toBeTruthy();
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.startLogin",
        ),
      ).toHaveLength(1);
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.awaitLogin",
        ),
      ).toHaveLength(1);

      const dialogBeforePortalConcealment = dialog;
      const portalDialogRemoved = waitForElementToBeRemoved(
        dialogBeforePortalConcealment,
      );
      view.rerender(page(true, true));
      await portalDialogRemoved;
      view.rerender(page(true, false));
      const recoveredDialog = await screen.findByRole("dialog", {
        name: "Sign in on dev-box",
      });
      expect(
        within(recoveredDialog).getByRole("button", {
          name: "Cancel sign-in",
        }),
      ).toBeTruthy();
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.startLogin",
        ),
      ).toHaveLength(1);
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.awaitLogin",
        ),
      ).toHaveLength(1);

      providerReport = signedInLocalSignInProviderState();
      releaseHeldAwait(awaitAuthenticated);
      await waitForElementToBeRemoved(recoveredDialog);
      expect(
        namedHostDispatches.mock.calls.filter(
          (call) => call[1] === "providers.startLogin",
        ),
      ).toHaveLength(1);
      expect(
        namedHostDispatches.mock.calls.filter(
          (call) => call[1] === "providers.awaitLogin",
        ),
      ).toHaveLength(1);
      expect(providerMocks.cancelLoginMutate).not.toHaveBeenCalled();
    } finally {
      releaseHeldAwait(awaitAuthenticated);
      view.unmount();
      hostScopeMocks.status = previousScope.status;
      hostScopeMocks.client = previousScope.client;
      hostScopeMocks.hostId = previousScope.hostId;
      hostScopeMocks.host = previousScope.host;
      hostScopeMocks.hosts = previousScope.hosts;
    }
  });

  it("edits and switches a managed account", async () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Default" },
    });

    const accentColor = PROVIDER_PROFILE_ACCENT_COLORS[4];
    fireEvent.click(
      screen.getByRole("button", { name: `Use color ${accentColor}` }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    const [renameVariables, renameOptions] = firstRenameProfileCall();
    expect(renameVariables).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      label: "Default",
      enabled: true,
      environmentProfileId: null,
    });
    act(() => renameOptions.onSuccess());

    const [recolorVariables, recolorOptions] = firstRecolorProfileCall();
    expect(recolorVariables).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      accentColor,
      enabled: true,
      environmentProfileId: null,
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(providerMocks.renameProfileMutate).toHaveBeenCalledTimes(1);
    expect(providerMocks.recolorProfileMutate).toHaveBeenCalledTimes(2);
    act(() => recolorOptions.onSuccess());

    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    expect(firstStartLoginCall()[0]).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      createProfile: null,
      holderId: null,
      target: null,
    });
  });

  it("shows a copyable CLI command for a managed profile", () => {
    const command =
      "CODEX_HOME='/profiles/work' CODEX_SQLITE_HOME='/profiles/ambient' codex";
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          profiles: [
            profile({
              profileId: "ambient",
              kind: "ambient",
              label: "Terminal account",
              email: "ambient@example.test",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
            {
              ...profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
              launchCommand: { command, shell: "posix" },
            },
          ],
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();
    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));

    const dialog = screen.getByRole("dialog", { name: "Edit profile" });
    expect(within(dialog).getByText("Open from terminal")).toBeDefined();
    expect(
      within(dialog).getByText(
        "Run this command on this host to open Codex with this profile.",
      ),
    ).toBeDefined();
    expect(
      within(dialog).getByLabelText("Codex profile launch command").textContent,
    ).toBe(command);
    expect(
      within(dialog).getByRole("button", {
        name: "Copy Codex profile launch command",
      }),
    ).toBeDefined();
  });

  it("resets the edit draft when reopening the same or a different profile", () => {
    const ambientColor = PROVIDER_PROFILE_ACCENT_COLORS[0];
    const workColor = PROVIDER_PROFILE_ACCENT_COLORS[1];
    const staleColor = PROVIDER_PROFILE_ACCENT_COLORS[2];
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
            profiles: [
              profileWithAccent(
                {
                  profileId: "ambient",
                  kind: "ambient",
                  label: "Terminal account",
                  email: "ambient@example.test",
                  tier: null,
                  authStatus: "authenticated",
                  duplicateOfProfileId: null,
                  ambientDriftNotice: null,
                },
                ambientColor,
              ),
              profileWithAccent(
                {
                  profileId: "managed-1",
                  kind: "managed",
                  label: "Work",
                  email: "work@example.test",
                  tier: "Pro",
                  authStatus: "authenticated",
                  duplicateOfProfileId: null,
                  ambientDriftNotice: null,
                },
                workColor,
              ),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Unsaved name" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: `Use color ${staleColor}` }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    const reopenedNameInput = screen.getByLabelText("Profile name");
    if (!(reopenedNameInput instanceof HTMLInputElement)) {
      throw new Error("Expected profile name input");
    }
    expect(reopenedNameInput.value).toBe("Work");
    expect(
      screen
        .getByRole("button", { name: `Use color ${workColor}` })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen
        .getByRole("button", { name: `Use color ${staleColor}` })
        .getAttribute("aria-pressed"),
    ).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(
      screen.getByRole("menuitem", {
        name: "Local sign-in on dev-box",
      }),
    );
    expect(
      screen.getByRole("button", { name: "Manage profile" }),
    ).toBeDefined();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));

    const nameInput = screen.getByLabelText("Profile name");
    if (!(nameInput instanceof HTMLInputElement)) {
      throw new Error("Expected profile name input");
    }
    expect(nameInput.value).toBe("Work");
    expect(
      screen
        .getByRole("button", { name: `Use color ${workColor}` })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen
        .getByRole("button", { name: `Use color ${staleColor}` })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("starts a fresh editor session when the selected host changes with cached profile data", () => {
    const workColor = PROVIDER_PROFILE_ACCENT_COLORS[0];
    const state = {
      ...providerState({
        providerId: "codex",
        selected: { kind: "bundled" },
        candidates: [],
        envOverrides: [],
        profiles: [
          profileWithAccent(
            {
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "ambient@example.test",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            },
            workColor,
          ),
        ],
      }),
      loginCapability: {
        oauthArgs: ["auth", "login"],
        token: null,
        codePaste: null,
        terminalLogin: null,
        remoteSafe: null,
        selfOpensBrowser: null,
      },
    };
    const renderSection = (hostId: string): ReactNode => (
      <TooltipProvider>
        <ProviderProfileScopedSection
          state={state}
          hostId={hostId}
          isSelectedHostLocal
          canAddProfile
          onOpenCliSettings={() => undefined}
          startInReauth={false}
          failedAttempt={null}
          onAddProfile={vi.fn()}
          onDismissFailedAttempt={vi.fn()}
          selectedProfileId={null}
          onSelectedProfileIdChange={vi.fn()}
          profileEnablementAvailable={false}
          profileEnablementPending={() => false}
          onSetProfileEnabled={vi.fn()}
        />
      </TooltipProvider>
    );
    const { rerender } = render(renderSection("host-b"));

    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Host B draft" },
    });

    rerender(renderSection("host-c"));

    const nameInput = screen.getByLabelText("Profile name");
    if (!(nameInput instanceof HTMLInputElement)) {
      throw new Error("Expected profile name input");
    }
    expect(nameInput.value).toBe("Work");
    expect(screen.getByRole("button", { name: "Save changes" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(providerMocks.renameProfileMutate).not.toHaveBeenCalled();
  });

  it("resets the add-profile draft when it is reopened", () => {
    const ambientColor = PROVIDER_PROFILE_ACCENT_COLORS[0];
    const availableColor = PROVIDER_PROFILE_ACCENT_COLORS[1];
    const staleColor = PROVIDER_PROFILE_ACCENT_COLORS[4];
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profileWithAccent(
                {
                  profileId: "ambient",
                  kind: "ambient",
                  label: "Terminal account",
                  email: "ambient@example.test",
                  tier: null,
                  authStatus: "authenticated",
                  duplicateOfProfileId: null,
                  ambientDriftNotice: null,
                },
                ambientColor,
              ),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Unsaved profile" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: `Use color ${staleColor}` }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    const nameInput = screen.getByLabelText("Profile name");
    if (!(nameInput instanceof HTMLInputElement)) {
      throw new Error("Expected profile name input");
    }
    expect(nameInput.value).toBe("New profile");
    expect(
      screen
        .getByRole("button", { name: `Use color ${availableColor}` })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen
        .getByRole("button", { name: `Use color ${staleColor}` })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("renders profile rows with duplicate and unauthenticated states", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          profiles: [
            profile({
              profileId: "ambient",
              kind: "ambient",
              label: "Terminal account",
              email: "current@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: {
                previousEmail: "previous@example.test",
                changedAt: 100,
              },
            }),
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "current@example.test",
              tier: "Team",
              authStatus: "authenticated",
              duplicateOfProfileId: "ambient",
              ambientDriftNotice: null,
            }),
            profile({
              profileId: "managed-2",
              kind: "managed",
              label: "Signed out",
              email: null,
              tier: null,
              authStatus: "unauthenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    expect(
      screen.getAllByText("Local sign-in on dev-box").length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("works on this computer only")).toBeNull();
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
    expect(screen.getByText("c•••@e…")).toBeDefined();
    expect(screen.queryByText("current@example.test")).toBeNull();
    const ambientPlan = screen.getByText("Pro");
    expect(ambientPlan.className).toContain("truncate");
    expect(ambientPlan.parentElement?.getAttribute("data-variant")).toBe(
      "outline",
    );
    expect(ambientPlan.parentElement?.getAttribute("data-size")).toBe("xs");
    expect(ambientPlan.parentElement?.textContent).toBe("Pro");
    expect(
      screen.getByText("Signed in", { selector: '[data-slot="badge"]' }),
    ).toBeDefined();
    expect(
      screen.queryByText("Local sign-in is now c•••@e…; was p•••@e…."),
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Dismiss ambient account change notice",
      }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    expect(screen.getByText("Same account as Local sign-in")).toBeDefined();
    const plan = screen.getByText("Team");
    expect(plan.className).toContain("truncate");
    expect(plan.parentElement?.getAttribute("data-variant")).toBe("outline");
    expect(plan.parentElement?.getAttribute("data-size")).toBe("xs");
    expect(plan.parentElement?.textContent).toBe("Team");
    expect(
      screen.getByText("Signed in", { selector: '[data-slot="badge"]' }),
    ).toBeDefined();

    fireEvent.click(
      screen.getByRole("menuitem", { name: "Signed out, Signed out" }),
    );
    const manageProfileButton = screen.getByRole("button", {
      name: "Manage profile",
    });
    const profileSummaryActions = manageProfileButton.closest(
      '[data-slot="profile-summary-actions"]',
    );
    if (!(profileSummaryActions instanceof HTMLElement)) {
      throw new Error("Expected signed-out profile summary and actions row");
    }
    expect(profileSummaryActions.className).toContain("flex-wrap");
    const standing = within(profileSummaryActions).getByText("Signed out");
    expect(standing.getAttribute("data-slot")).toBe("badge");
    expect(standing.getAttribute("data-variant")).toBe("outline");
    expect(standing.getAttribute("data-size")).toBe("xs");
    const signIn = within(profileSummaryActions).getByRole("button", {
      name: "Sign in",
    });
    expect(signIn.getAttribute("data-size")).toBe("xs");
    expect(signIn.getAttribute("data-variant")).toBe("secondary");
    expect(
      within(profileSummaryActions).getByRole("button", {
        name: "Manage profile",
      }),
    ).toBe(manageProfileButton);
    expect(within(profileSummaryActions).queryByText("No plan")).toBeNull();
    expect(
      within(profileSummaryActions).getByText("Email unavailable"),
    ).toBeDefined();
    expect(
      within(profileSummaryActions).queryByRole("button", {
        name: /^More for /,
      }),
    ).toBeNull();
    const enableSwitches = screen.getAllByRole("switch", {
      name: "Allow agents to use Signed out",
    });
    expect(
      enableSwitches.every(
        (control) => !profileSummaryActions.contains(control),
      ),
    ).toBe(true);
  });

  it("selects a disabled managed profile for Settings management", () => {
    const disabledProfile = {
      ...profile({
        profileId: "managed-disabled",
        kind: "managed",
        label: "Disabled profile",
        email: "disabled@example.test",
        tier: "Pro",
        authStatus: "authenticated",
        duplicateOfProfileId: null,
        ambientDriftNotice: null,
      }),
      enabled: false,
    };
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          profiles: [
            profile({
              profileId: "ambient",
              kind: "ambient",
              label: "Terminal account",
              email: "ambient@example.test",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
            disabledProfile,
          ],
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: "Disabled profile, Disabled",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));

    expect(screen.getByRole("dialog", { name: "Edit profile" })).toBeDefined();
    expect(screen.getByLabelText("Profile name")).toHaveProperty(
      "value",
      "Disabled profile",
    );
  });

  it("redacts a profile's email by default and reveals it on toggle", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          profiles: [
            profile({
              profileId: "ambient",
              kind: "ambient",
              label: "Terminal account",
              email: null,
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "alice@domain.com",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    // Defaults to the ambient profile - select "Work" to bring its email
    // into view.
    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));

    expect(screen.getByText("a•••@d…")).toBeDefined();
    expect(screen.queryByText("alice@domain.com")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Reveal email for Work" }),
    );
    expect(screen.getByText("alice@domain.com")).toBeDefined();
    expect(screen.queryByText("a•••@d…")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Hide email for Work" }),
    );
    expect(screen.getByText("a•••@d…")).toBeDefined();
    expect(screen.queryByText("alice@domain.com")).toBeNull();
  });

  it("starts a managed-profile login then awaits the returned profile id", async () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const [startVariables, startOptions] = firstStartLoginCall();
    expect(startVariables).toEqual({
      providerId: "codex",
      profileId: null,
      createProfile: { label: "New profile", shareSkillsAndPlugins: false },
      holderId: null,
      target: null,
    });
    expect(typeof startOptions.onSuccess).toBe("function");

    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [awaitVariables, awaitOptions] = firstAwaitLoginCall();
    expect(awaitVariables.request).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      lastSeenReaderCount: null,
    });
    expect(awaitVariables.signal).toBeInstanceOf(AbortSignal);
    expect(typeof awaitOptions.onSuccess).toBe("function");
  });

  it("starts profile sign-in from the Add profile dialog on a sandbox", () => {
    hostScopeMocks.hostId = "host-1";
    hostScopeMocks.host = hostScopeOptionFixture({
      hostId: "host-1",
      isLocalMachine: false,
      kind: "sandbox",
      sandbox: {
        state: "awake",
        registryState: "awake",
        frozen: false,
        summary: null,
        ownerKind: "user",
        teamOwned: false,
      },
    });
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: {},
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    openProfilesTab();

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    expect(
      screen.getByRole("button", { name: "Sign in" }).hasAttribute("disabled"),
    ).toBe(false);

    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Work" },
    });

    const link = screen.getByRole("button", { name: "Sign in" });
    expect(link.hasAttribute("disabled")).toBe(false);

    fireEvent.click(link);
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
  });

  it("resets the submit mutation state on every fresh attempt so a restart never renders the previous attempt's error (statefulness fixup)", async () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: {},
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    // A rejected code drives a restart - the underlying mutation objects
    // must be reset before the fresh attempt's field ever renders, or the
    // remounted (key-changed) field would still show the previous attempt's
    // stale error/pending state off the shared mutation.
    act(() => {
      awaitOptions.onSuccess({
        codeRejected: true,
        signInRecordingEnded: null,
      });
    });

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(2);
    });
    // Reset fires on every fresh attempt (the initial one and the restart),
    // so two `startLogin` calls means two resets.
    expect(providerMocks.submitLoginCodeReset).toHaveBeenCalledTimes(2);
    expect(providerMocks.touchLoginReset).toHaveBeenCalledTimes(2);
  });

  it("locks the field while submitting, then shows a verifying header once the relay is accepted and the exchange is still pending (statefulness fixup)", async () => {
    const expectedProviderId = "codex";
    const expectedProfileId = "managed-1";
    const submittedCode = "abc123#xyz789";

    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: expectedProviderId,
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: {},
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: expectedProfileId,
      });
      return Promise.resolve();
    });

    const input = screen.getByLabelText("Paste the code");
    fireEvent.paste(input, {
      clipboardData: { getData: () => submittedCode },
    });
    const recordedSubmitLoginCodeCall =
      providerMocks.submitLoginCodeMutate.mock.calls.at(-1);
    expect(
      recordedSubmitLoginCodeCall !== undefined &&
        submitLoginCodeRequestMatches(recordedSubmitLoginCodeCall[0], {
          providerId: expectedProviderId,
          profileId: expectedProfileId,
          code: submittedCode,
        }),
    ).toBe(true);
    expect(providerMocks.submitLoginCodeVariables).toHaveBeenCalledWith({
      providerId: expectedProviderId,
      profileId: expectedProfileId,
    });

    // The real mutation subscription rerenders the parent. The lightweight
    // mock stores its flags outside React, so explicitly replay that render.
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    // "submitting": mutation.isPending locks the field immediately and owns
    // the visible status.
    expect(input).toHaveProperty("readOnly", true);
    expect(screen.getByText("Sending the code…")).toBeDefined();

    const [, submitOptions] = firstSubmitLoginCodeCall();
    act(() => {
      providerMocks.submitLoginCodePending = false;
      providerMocks.submitLoginCodeSuccess = true;
      providerMocks.submitLoginCodeData = { outcome: "accepted" };
      submitOptions.onSuccess({ outcome: "accepted" });
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    // "verifying": the relay succeeded, but `awaitLogin` hasn't settled this
    // attempt yet - the real exchange window `submitPending` alone never
    // covered. The header must say so instead of still claiming to be
    // waiting on the browser.
    expect(screen.getByText("Checking approval…")).toBeDefined();
    expect(input).toHaveProperty("readOnly", true);
    expect(screen.queryByRole("button", { name: /Open browser/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Cancel sign-in" }),
    ).toHaveProperty("disabled", true);

    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(providerMocks.cancelLoginMutate).not.toHaveBeenCalled();
  });

  it("proceeds to identity when awaitLogin succeeds after an earlier noActiveLogin submit response (fixup review finding 1, submit-first ordering)", async () => {
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };

    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const input = screen.getByLabelText("Paste the code");
    fireEvent.paste(input, {
      clipboardData: { getData: () => "abc123#xyz789" },
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    expect(
      screen.getByRole("button", { name: "Cancel sign-in" }),
    ).toHaveProperty("disabled", true);

    const [, submitOptions] = firstSubmitLoginCodeCall();
    const [, awaitOptions] = firstAwaitLoginCall();

    // The submit response says no active login for this child...
    act(() => submitOptions.onSuccess({ outcome: "noActiveLogin" }));
    // ...but the in-flight `awaitLogin` re-probe is authoritative and finds
    // the profile signed in - it must win over the earlier `noActiveLogin`.
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "personal@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });

    expect(screen.getByText("Signed in as")).toBeDefined();
    // No restart fired off the earlier `noActiveLogin` - still exactly one
    // `startLogin` call for the whole flow.
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
  });

  it("shows Was removed when a Personal sign-in target is removed without a listed reader", async () => {
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    openProfilesTab();
    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    await waitFor(() =>
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1),
    );
    const [, start] = firstStartLoginCall();
    await act(() => {
      start.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });
    const [, answer] = firstAwaitLoginCall();
    act(() =>
      answer.onSuccess({
        codeRejected: false,
        signInRecordingEnded: null,
        state: null,
        profileOutcome: { kind: "target-refused", reason: "target-removed" },
      }),
    );
    expect(await screen.findByText("Was removed")).toBeDefined();
    expect(screen.getByRole("button", { name: "Done" })).toBeDefined();
    expect(screen.queryByText("Signed in as")).toBeNull();
  });

  it.each(["submit-first", "recording-first"] as const)(
    "does not restart a refused recording when noActiveLogin arrives %s",
    async (order) => {
      providerMocks.listResult.data = {
        providers: [codePasteReauthProviderState()],
      };
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      openProfilesTab();
      fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
      fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
      fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
      await waitFor(() =>
        expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1),
      );
      const [, start] = firstStartLoginCall();
      await act(() => {
        start.onSuccess({
          url: "https://login.example.test",
          started: true,
          profileId: "managed-1",
        });
        return Promise.resolve();
      });
      fireEvent.paste(screen.getByLabelText("Paste the code"), {
        clipboardData: { getData: () => "abc123#xyz789" },
      });
      const [, submit] = firstSubmitLoginCodeCall();
      const [, answer] = firstAwaitLoginCall();
      const finishSubmit = () => submit.onSuccess({ outcome: "noActiveLogin" });
      const finishRecording = () =>
        answer.onSuccess({
          codeRejected: false,
          signInRecordingEnded: "forbidden",
          state: null,
        });
      act(() => {
        if (order === "submit-first") {
          finishSubmit();
          finishRecording();
        } else {
          finishRecording();
          finishSubmit();
        }
      });
      expect(
        await screen.findByText("Sign-in did not finish. Try again."),
      ).toBeDefined();
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/sign-in link expired/i)).toBeNull();
      expect(screen.queryByText("Signed in as")).toBeNull();
    },
  );

  it("restarts when awaitLogin reports codeRejected over an authenticated profile", async () => {
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const input = screen.getByLabelText("Paste the code");
    fireEvent.paste(input, {
      clipboardData: { getData: () => "abc123#xyz789" },
    });

    const [, submitOptions] = firstSubmitLoginCodeCall();
    const [, awaitOptions] = firstAwaitLoginCall();

    // The legacy answer still has the old authenticated row, but the rejected
    // code determines this attempt's result.
    act(() => {
      awaitOptions.onSuccess({
        codeRejected: true,
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "personal@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByText("Signed in as")).toBeNull();

    // A late submit result must not restore the rejected attempt's identity.
    act(() => submitOptions.onSuccess({ outcome: "noActiveLogin" }));

    expect(screen.queryByText("Signed in as")).toBeNull();
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(2);
  });
  it("re-polls awaitLogin instead of failing when the ambient row is still authPending after the login completes (terminal-account switch)", async () => {
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };
    hostScopeMocks.hostId = "local";
    useLocalHostRequester();

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    openProfilesTab();

    const normalAmbientRow = screen.getByRole("button", {
      name: "Codex profile: Local sign-in on dev-box",
    });
    expect(
      within(normalAmbientRow).queryByRole("button", { name: "Sign in" }),
    ).toBeNull();

    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "codex",
      hostId: "local",
      profileId: "ambient",
      startSignIn: true,
    });

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [startVariables, startOptions] = firstStartLoginCall();
    expect(startVariables).toEqual({
      providerId: "codex",
      profileId: "ambient",
      createProfile: null,
      holderId: null,
      target: null,
    });
    // From here on the re-poll's timer is the only thing being waited on -
    // drive it deterministically instead of sleeping out the real delay.
    vi.useFakeTimers();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "ambient",
      });
      return Promise.resolve();
    });

    // The sign-in landed, but the host assembled the response right after
    // the login runner evicted the ambient auth-cache entry: the ambient row
    // reads non-definitive with the probe still in flight (`authPending`).
    // That must resolve as "not settled yet" - never as a failed sign-in.
    const [awaitVariables, awaitOptions] = firstAwaitLoginCall();
    expect(awaitVariables.request).toEqual({
      providerId: "codex",
      profileId: "ambient",
      lastSeenReaderCount: null,
    });
    expect(awaitVariables.signal).toBeInstanceOf(AbortSignal);
    act(() => {
      awaitOptions.onSuccess(pendingAmbientAwaitResponse());
    });

    expect(screen.queryByText("Sign-in did not finish. Try again.")).toBeNull();

    // The bounded re-poll fires after its short delay; its re-probed state
    // is authoritative and resolves the switch to the identity step.
    act(() => {
      vi.advanceTimersByTime(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS);
    });
    expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(2);
    const repollCall = providerMocks.awaitLoginMutate.mock.calls.at(1);
    if (repollCall === undefined) {
      throw new Error("Expected re-poll await login call.");
    }
    expect(repollCall[0].request).toEqual({
      providerId: "codex",
      profileId: "ambient",
      lastSeenReaderCount: null,
    });
    expect(repollCall[0].signal).toBeInstanceOf(AbortSignal);
    act(() => {
      repollCall[1].onSuccess({
        codeRejected: false,
        signInRecordingEnded: null,
        existingProfileId: null,
        state: {
          authPending: false,
          profiles: [
            profile({
              profileId: "ambient",
              kind: "ambient",
              label: "Terminal account",
              email: "personal@example.test",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });

    expect(screen.getByText("Signed in as")).toBeDefined();
    // Exactly one login child for the whole switch - re-polling never
    // restarts the OAuth flow.
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
  });

  it("ignores an in-flight local sign-in re-poll that resolves after the sign-in was cancelled", async () => {
    providerMocks.listResult.data = {
      providers: [uncoveredLocalSignInProviderState()],
    };
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "codex",
      hostId: "local",
      profileId: "ambient",
      startSignIn: true,
    });
    hostScopeMocks.hostId = "local";
    useLocalHostRequester();

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    vi.useFakeTimers();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: null,
      });
      return Promise.resolve();
    });

    const [awaitVariables, awaitOptions] = firstAwaitLoginCall();
    expect(awaitVariables.request).toEqual({
      providerId: "codex",
      profileId: null,
      lastSeenReaderCount: null,
    });
    expect(awaitVariables.signal).toBeInstanceOf(AbortSignal);
    act(() => {
      awaitOptions.onSuccess(pendingAmbientAwaitResponse());
    });

    // The re-poll is dispatched...
    act(() => {
      vi.advanceTimersByTime(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS);
    });
    expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(2);
    const repollCall = providerMocks.awaitLoginMutate.mock.calls.at(1);
    if (repollCall === undefined) {
      throw new Error("Expected re-poll await login call.");
    }

    // ...and the user cancels while it is still in flight. Clearing the timer
    // cannot recall an already-dispatched RPC, and cancelling leaves the
    // attempt id untouched, so the late resolution must be ignored outright -
    // otherwise it settles a cancelled attempt, and a still-pending verdict
    // would arm yet another re-poll for a sign-in the user already abandoned.
    fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));
    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledWith({
      providerId: "codex",
      profileId: null,
      holderId: null,
    });

    act(() => {
      repollCall[1].onSuccess(pendingAmbientAwaitResponse());
    });

    // No third await: the cancelled attempt must not keep re-polling. Advanced
    // well past the delay so any scheduled tick would have fired.
    act(() => {
      vi.advanceTimersByTime(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS * 3);
    });
    expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(2);
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
  });

  it("stops re-polling when an in-flight local sign-in re-poll resolves after the flow unmounted", async () => {
    providerMocks.listResult.data = {
      providers: [uncoveredLocalSignInProviderState()],
    };
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "codex",
      hostId: "local",
      profileId: "ambient",
      startSignIn: true,
    });
    hostScopeMocks.hostId = "local";
    useLocalHostRequester();

    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    vi.useFakeTimers();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: null,
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => {
      awaitOptions.onSuccess(pendingAmbientAwaitResponse());
    });
    act(() => {
      vi.advanceTimersByTime(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS);
    });
    expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(2);
    const repollCall = providerMocks.awaitLoginMutate.mock.calls.at(1);
    if (repollCall === undefined) {
      throw new Error("Expected re-poll await login call.");
    }

    // The flow goes away with its re-poll still in flight - no cancel involved
    // (the in-chat banner unmounts on its own the moment its reauth gate
    // clears). Clearing the scheduled timer is not enough: the dispatched RPC
    // still resolves, and a still-pending verdict must not arm a fresh timer on
    // a dead hook.
    act(() => {
      view.unmount();
    });
    act(() => {
      repollCall[1].onSuccess(pendingAmbientAwaitResponse());
    });
    act(() => {
      vi.advanceTimersByTime(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS * 3);
    });

    expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(2);
  });
  it("fails after the local sign-in re-poll budget is exhausted without a definitive verdict", async () => {
    providerMocks.listResult.data = {
      providers: [uncoveredLocalSignInProviderState()],
    };
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "codex",
      hostId: "local",
      profileId: "ambient",
      startSignIn: true,
    });
    hostScopeMocks.hostId = "local";
    useLocalHostRequester();

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    vi.useFakeTimers();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: null,
      });
      return Promise.resolve();
    });

    // The initial await plus every budgeted re-poll keeps reporting the
    // probe as still pending - after the budget is spent the flow must land
    // on the ordinary not-finished failure instead of re-polling forever.
    for (
      let attempt = 0;
      attempt < AMBIENT_AUTH_PENDING_REPOLL_CAP + 1;
      attempt += 1
    ) {
      expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(attempt + 1);
      const awaitCall = providerMocks.awaitLoginMutate.mock.calls.at(attempt);
      if (awaitCall === undefined) {
        throw new Error("Expected await login call.");
      }
      act(() => {
        awaitCall[1].onSuccess(pendingAmbientAwaitResponse());
      });
      act(() => {
        vi.advanceTimersByTime(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS);
      });
    }

    expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();
    expect(
      screen.getByRole("dialog", { name: "Sign in on dev-box" }),
    ).toBeDefined();
    expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(
      AMBIENT_AUTH_PENDING_REPOLL_CAP + 1,
    );
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
  });

  it("does not reopen an explicit local sign-in focus when Usage is revisited after sign-in", async () => {
    providerMocks.listResult.data = {
      providers: [uncoveredLocalSignInProviderState()],
    };
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "codex",
      hostId: "local",
      profileId: "ambient",
      startSignIn: true,
    });
    hostScopeMocks.hostId = "local";
    useLocalHostRequester();

    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      await screen.findByRole("dialog", {
        name: "Sign in on dev-box",
      }),
    ).toBeDefined();
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: null,
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    const signedInReport = signedInLocalSignInProviderState();
    await act(() => {
      awaitOptions.onSuccess({
        codeRejected: false,
        signInRecordingEnded: null,
        existingProfileId: null,
        state: signedInReport,
      });
      return Promise.resolve();
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", {
          name: "Sign in on dev-box",
        }),
      ).toBeNull();
    });

    providerMocks.listResult.data = { providers: [signedInReport] };
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    selectTab("CLI & Args");
    openProfilesTab();

    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("dialog", {
        name: "Sign in on dev-box",
      }),
    ).toBeNull();
  });

  it("restarts with a session-expired notice when awaitLogin also fails after a noActiveLogin submit response (fixup review finding 1, genuine restart)", async () => {
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const input = screen.getByLabelText("Paste the code");
    fireEvent.paste(input, {
      clipboardData: { getData: () => "abc123#xyz789" },
    });

    const [, submitOptions] = firstSubmitLoginCodeCall();
    const [, awaitOptions] = firstAwaitLoginCall();

    act(() => submitOptions.onSuccess({ outcome: "noActiveLogin" }));
    // The await re-probe agrees no profile is signed in - restart, not a
    // generic failure, and with the session-expired notice, not the
    // rejected-code one.
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: { profiles: [] },
      });
    });

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(2);
    });
    const retryCall = providerMocks.startLoginMutate.mock.calls.at(1);
    if (retryCall === undefined) {
      throw new Error("Expected retry start login call.");
    }
    await act(() => {
      retryCall[1].onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    expect(
      screen.getByText("That sign-in link expired - a new one was generated."),
    ).toBeDefined();
  });
  it("does not resolve to identity when the resolved reauth profile row exists but is not authenticated (fixup settlement join, finding 2)", async () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    // The re-probed row for this profile is present but still signed out -
    // `providers.list` keeps a profile's row even when its account is not
    // authenticated, so presence alone must not resolve to identity.
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "work@example.test",
              tier: "Pro",
              authStatus: "unauthenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });

    expect(screen.queryByText("Signed in as")).toBeNull();
    expect(
      screen.getByText("Sign-in did not finish. Try again."),
    ).toBeDefined();
  });

  it("gates the add-profile failure report action on capability and reports only fixed generic context", async () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onError();
      return Promise.resolve();
    });

    screen.getByText(
      "Sign-in did not start. You can retry when the provider is available.",
    );
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    expect(useDesktopDialogStore.getState()).toMatchObject({
      activeDialog: "report-issue",
      reportIssueContext: {
        title: "Provider sign-in failed",
        message: null,
        code: null,
        source: "Add profile",
      },
    });
  });

  it("keeps the host update message in Settings when Add lacks the outcome environment", async () => {
    const list = {
      providers: [codexWithManaged(workProfileSignedInAs("work@example.test"))],
      native: null,
      offersSignIns: true,
    };
    const { client } = buildEnvironmentClient({
      hostId: "host-update-fixture",
      handlers: {
        "providers.list": () => list,
        "providers.awaitLogin": () => ({
          state: null,
          existingProfileId: null,
          codeRejected: false,
          signInRecordingEnded: null,
          refusal: null,
          profileOutcome: { kind: "signed-in", profileId: "new-profile" },
        }),
      },
    });
    providerMocks.liveList = true;
    providerMocks.liveClient = client;
    hostScopeMocks.hostId = "host-update-fixture";
    hostScopeMocks.client = { getActiveHostId: () => "host-update-fixture" };
    providerMocks.startLoginMutate.mockImplementation((_variables, options) => {
      options.onSuccess({
        url: "https://example.test/sign-in",
        started: true,
        profileId: "new-profile",
      });
    });

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    await screen.findByRole("tab", { name: "Profiles & Limits" });
    openProfilesTab();
    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a profile" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign in" }));

    await within(dialog).findByText(HOST_UNSUPPORTED_MESSAGE);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByText(HOST_UNSUPPORTED_MESSAGE)).toBeTruthy();
    expect(providerMocks.cancelLoginMutate).not.toHaveBeenCalled();
  });

  it("clears the sign-in failure banner when a new attempt starts and stays clear through its success", async () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    // First attempt fails after the await phase - the section banner appears.
    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });
    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => awaitOptions.onError());
    screen.getByText("Sign-in did not finish. Retry when you are ready.");

    // Close the failed dialog - the banner persists behind it.
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    screen.getByText(/Sign-in did not finish for/);

    // The banner's Retry reopens the dialog; STARTING the next attempt must
    // clear the banner instead of letting it sit next to a sign-in that
    // then succeeds.
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.queryByText(/Sign-in did not finish for/)).toBeNull();

    const retryStart = providerMocks.startLoginMutate.mock.calls.at(1);
    if (retryStart === undefined) {
      throw new Error("Expected a second start login call.");
    }
    await act(() => {
      retryStart[1].onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-2",
      });
      return Promise.resolve();
    });
    const retryAwait = providerMocks.awaitLoginMutate.mock.calls.at(1);
    if (retryAwait === undefined) {
      throw new Error("Expected a second await login call.");
    }
    // The real awaitLogin success merges the fresh provider state into the
    // providers.list cache - mirror that so the completed profile resolves
    // once the panel re-renders.
    const createdProfile = profile({
      profileId: "managed-2",
      kind: "managed",
      label: "New profile",
      email: "fresh@example.test",
      tier: "Pro",
      authStatus: "authenticated",
      duplicateOfProfileId: null,
      ambientDriftNotice: null,
    });
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [createdProfile],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };
    act(() => {
      retryAwait[1].onSuccess({
        signInRecordingEnded: null,
        state: { profiles: [createdProfile] },
      });
    });

    // The unique-identity path finalizes by recoloring; completing it closes
    // the dialog with the banner still clear.
    const recolor = providerMocks.recolorProfileMutate.mock.calls.at(0);
    if (recolor === undefined) {
      throw new Error("Expected a recolor call for the created profile.");
    }
    act(() => recolor[1].onSuccess());

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.queryByText(/Sign-in did not finish for/)).toBeNull();
  });

  it("keeps a cancelled profile creation mounted until its minted id is cleaned up", async () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const [, startOptions] = firstStartLoginCall();

    fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));

    expect(providerMocks.cancelLoginMutate).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.getByText("Cancelling sign-in")).toBeDefined();

    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-pending",
      });
      return Promise.resolve();
    });

    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledTimes(1);
    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledWith({
      providerId: "codex",
      profileId: "managed-pending",
      holderId: null,
    });
    expect(providerMocks.awaitLoginMutate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("cancels the known re-auth profile while its initial start is pending", async () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
    });
    const [, startOptions] = firstStartLoginCall();

    fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));

    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledTimes(1);
    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledWith({
      providerId: "codex",
      profileId: "managed-1",
      holderId: null,
    });
    expect(screen.queryByText("Switching account")).toBeNull();

    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledTimes(1);
    expect(providerMocks.awaitLoginMutate).not.toHaveBeenCalled();
  });

  it("opens a signed-out profile deep link on the exact provider and starts sign-in", async () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [
            {
              kind: "bundled",
              path: "/opt/traycer/bin/codex",
              version: "1.0.0",
              available: true,
              versionPending: false,
            },
          ],
          envOverrides: [],
        }),
        {
          ...providerState({
            providerId: "claude-code",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
              profile({
                profileId: "work-profile",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
                authStatus: "unauthenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "claude",
      hostId: "local",
      profileId: "work-profile",
      startSignIn: true,
    });
    // The link names the computer on screen: the rail consumes a profile
    // intent only when the host on screen IS the intent's target (the
    // foreign-host case is covered separately).
    hostScopeMocks.hostId = "local";

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    // The usage tab is now the default first tab for providers without an
    // API-key Account tab, so startSignIn opens the dialog immediately. That
    // dialog aria-hides the tab rail; openProfilesTab is unnecessary and would
    // fail getByRole("tab") without { hidden: true }.
    expect(
      railProviderRow(/^Claude Code/, true).getAttribute("aria-current"),
    ).toBe("true");
    expect(
      screen
        .getByRole("menuitem", {
          name: "Work, Signed out",
          hidden: true,
        })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(
      screen.getByRole("dialog", { name: "Sign in to Work" }),
    ).toBeDefined();
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledWith(
        {
          providerId: "claude-code",
          profileId: "work-profile",
          createProfile: null,
          holderId: null,
          target: null,
        },
        expect.anything(),
      );
    });
  });

  it("opens a deep link for an account that reads waiting on that account without starting its sign-in", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [
            {
              kind: "bundled",
              path: "/opt/traycer/bin/codex",
              version: "1.0.0",
              available: true,
              versionPending: false,
            },
          ],
          envOverrides: [],
        }),
        {
          ...providerState({
            providerId: "claude-code",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
              {
                ...profile({
                  profileId: "work-profile",
                  kind: "managed",
                  label: "Work",
                  email: "work@example.test",
                  tier: "Pro",
                  authStatus: "unauthenticated",
                  duplicateOfProfileId: null,
                  ambientDriftNotice: null,
                }),
                personNotice: "waiting",
              },
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "claude",
      hostId: "local",
      profileId: "work-profile",
      startSignIn: true,
    });
    // The link names the computer on screen: the rail consumes a profile
    // intent only when the host on screen IS the intent's target (the
    // foreign-host case is covered separately).
    hostScopeMocks.hostId = "local";

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      railProviderRow(/^Claude Code/, true).getAttribute("aria-current"),
    ).toBe("true");
    expect(
      screen
        .getByRole("menuitem", { name: /^Work/, hidden: true })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(
      screen.queryByRole("dialog", { name: "Sign in to Work" }),
    ).toBeNull();
    expect(providerMocks.startLoginMutate).not.toHaveBeenCalled();
  });

  it("opens a signed-out Terminal-account deep link and starts sign-in", async () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [
            {
              kind: "bundled",
              path: "/opt/traycer/bin/codex",
              version: "1.0.0",
              available: true,
              versionPending: false,
            },
          ],
          envOverrides: [],
        }),
        {
          ...providerState({
            providerId: "claude-code",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "work-profile",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          auth: {
            status: "unauthenticated",
            badgeText: null,
            label: null,
            detail: null,
          },
          localSignIn: { status: "signed-out", needsSignIn: true },
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "claude",
      hostId: "local",
      profileId: "ambient",
      startSignIn: true,
    });
    hostScopeMocks.hostId = "local";
    useLocalHostRequester();

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      railProviderRow(/^Claude Code/, true).getAttribute("aria-current"),
    ).toBe("true");
    expect(
      screen.getByRole("dialog", { name: "Sign in on dev-box" }),
    ).toBeDefined();
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledWith(
        {
          providerId: "claude-code",
          profileId: null,
          createProfile: null,
          holderId: null,
          target: null,
        },
        expect.anything(),
      );
    });
  });

  it("opens an ambient profile deep link even when it is not the provider's first profile", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "claude-code",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          profiles: [
            profile({
              profileId: "work-profile",
              kind: "managed",
              label: "Work",
              email: "work@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
            profile({
              profileId: "ambient",
              kind: "ambient",
              label: "Terminal account",
              email: "ambient@example.test",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        }),
      ],
    };
    const focus = useProvidersFocusStore.getState();
    focus.setProfileFocus({
      harnessId: "claude",
      hostId: null,
      profileId: "ambient",
      startSignIn: false,
    });
    focus.setFocusTab("usage");

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      railProviderRow(/^Claude Code/, false).getAttribute("aria-current"),
    ).toBe("true");
    expect(
      screen
        .getByRole("menuitem", {
          name: "Local sign-in on dev-box",
        })
        .getAttribute("aria-current"),
    ).toBe("true");
    // A link naming no computer opens on the one shown, entering no other.
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
  });

  it("signs in again for an existing profile, states when a different account was applied, and can cancel the restart", async () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
                authStatus: "unauthenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    // Defaults to the ambient profile - select "Work" (signed out) first.
    fireEvent.click(screen.getByRole("menuitem", { name: "Work, Signed out" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(
      screen.getByRole("dialog", { name: "Sign in to Work" }),
    ).toBeDefined();
    expect(screen.getByLabelText("Profile name")).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getByRole("button", { name: "Cancel sign-in" }),
    ).toBeDefined();
    const [startVariables, startOptions] = firstStartLoginCall();
    expect(startVariables).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      createProfile: null,
      holderId: null,
      target: null,
    });

    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [awaitVariables, awaitOptions] = firstAwaitLoginCall();
    expect(awaitVariables.request).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      lastSeenReaderCount: null,
    });
    expect(awaitVariables.signal).toBeInstanceOf(AbortSignal);
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "personal@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });

    expect(
      screen.getByText((content) =>
        content.includes(
          `Work is now signed in as ${redactEmail("personal@example.test")} ` +
            `(was ${redactEmail("work@example.test")})`,
        ),
      ),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Keep new account" }),
    ).toBeDefined();
    // Sign-in intent, but a CHANGED account: the acknowledgment survives the
    // same-account auto-close, because this notice is the only thing telling
    // the user the profile was rebound. Nothing settled, so no toast either.
    expect(
      screen.getByRole("dialog", { name: "Sign in to Work" }),
    ).toBeDefined();
    expect(toast.success).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(2);
    });
    const retryCall = providerMocks.startLoginMutate.mock.calls.at(1);
    if (retryCall === undefined) {
      throw new Error("Expected retry start login call.");
    }
    expect(retryCall[0]).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      createProfile: null,
      holderId: null,
      target: null,
    });

    fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));
    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledTimes(1);
    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledWith({
      providerId: "codex",
      profileId: "managed-1",
      holderId: null,
    });

    await act(() => {
      retryCall[1].onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });
    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledTimes(1);
    expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(1);
  });

  it("closes the whole dialog with a toast when a sign-in-intent reconnect returns the same account", async () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
                authStatus: "unauthenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    // The row's own "Sign in" button - sign-in intent, so the dialog exists
    // for the sign-in and nothing else.
    fireEvent.click(screen.getByRole("menuitem", { name: "Work, Signed out" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    expect(
      screen.getByRole("dialog", { name: "Sign in to Work" }),
    ).toBeDefined();

    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              // The same account the signed-out row already named.
              email: "work@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Sign in to Work" }),
      ).toBeNull();
    });
    // Not merely skipped on the way out - never rendered. The acknowledgment
    // confirmed something the host had already persisted, then stranded the
    // user on an edit form whose only exit was Cancel.
    expect(screen.queryByText("Signed in as")).toBeNull();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
    expect(toast.success).toHaveBeenCalledWith(
      `Signed in as ${redactEmail("work@example.test")}`,
    );
  });

  it("freezes the entry row so the header and the changed-account notice survive the list committing the new identity", async () => {
    providerMocks.listResult.data = {
      providers: [codexWithManaged(workProfileSignedInAs("work@example.test"))],
    };

    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work, Signed out" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();

    // Production ordering, which a static fixture would otherwise hide:
    // `providers.awaitLogin`'s hook-level `onSuccess` commits the fresh row
    // into the `providers.list` cache, and query-core AWAITS that before the
    // flow's own per-call `onSuccess` settles the step. So the row this panel
    // reads ALREADY names the new account by the first render of the settled
    // step - it cannot be the "before" side of the comparison.
    //
    // The re-render is the load-bearing half: mutating the fixture alone
    // changes nothing, because the settle below re-renders only the panel
    // LEAF, while the profile row is a prop from an ancestor. `setQueryData`
    // is what re-renders that ancestor in production.
    providerMocks.listResult.data = {
      providers: [
        codexWithManaged(workProfileSignedInAs("personal@example.test")),
      ],
    };
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: { profiles: [workProfileSignedInAs("personal@example.test")] },
      });
    });

    expect(
      screen.getByText((content) =>
        content.includes(
          `Work is now signed in as ${redactEmail("personal@example.test")} ` +
            `(was ${redactEmail("work@example.test")})`,
        ),
      ),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Keep new account" }),
    ).toBeDefined();
    // And emphatically NOT the same-account auto-close: rebinding a profile to
    // a different account must never be the silent path.
    expect(
      screen.getByRole("dialog", { name: "Sign in to Work" }),
    ).toBeDefined();
    expect(toast.success).not.toHaveBeenCalled();
    // The header names the journey the user started, not the state the commit
    // above produced - a profile that was signed out is still "Signing in",
    // never relabelled mid-flow as an account SWITCH it never was.
    expect(screen.getByText("Signing in")).toBeDefined();
    expect(screen.queryByText("Switching account")).toBeNull();
  });

  it("closes a sign-in-intent dialog once the user acknowledges a changed account", async () => {
    providerMocks.listResult.data = {
      providers: [codexWithManaged(workProfileSignedInAs("work@example.test"))],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work, Signed out" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: { profiles: [workProfileSignedInAs("personal@example.test")] },
      });
    });

    // The notice still gets its stop - that is the whole carve-out.
    fireEvent.click(screen.getByRole("button", { name: "Keep new account" }));

    // But acknowledging it ends the dialog rather than handing back an edit
    // form with nothing staged in it: the user came here to sign in, and the
    // sign-in is over however the account came back.
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Sign in to Work" }),
      ).toBeNull();
    });
    expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
    // No toast on this path: the notice they just confirmed WAS the
    // confirmation, so nothing was taken away for a toast to replace.
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps the acknowledgment and the open dialog when a same-account reconnect came from Switch account", async () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    // Manage-profile intent: the name/color fields are live and uncommitted
    // until "Save changes", so this entry must land back on the form.
    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "work@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });

    expect(screen.getByText("Signed in as")).toBeDefined();
    expect(screen.getByRole("button", { name: "Done" })).toBeDefined();
    expect(screen.getByRole("dialog", { name: "Edit profile" })).toBeDefined();
    expect(toast.success).not.toHaveBeenCalled();

    // And Done still returns to the form rather than closing over the top of
    // whatever the user was editing.
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByRole("dialog", { name: "Edit profile" })).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Switch account" }),
    ).toBeDefined();
  });

  it("does not show a stale identity step after cancelling a re-auth during waiting and reopening", async () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();

    // Cancel while still on the waiting step.
    fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));
    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledTimes(1);

    // Cancelling kills the host's login child, which makes the in-flight
    // awaitLogin resolve (not reject) - simulate that late resolution racing
    // the inline flow's unmount.
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "work@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });

    expect(screen.getByRole("dialog", { name: "Edit profile" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));

    expect(screen.queryByText("Signed in as")).toBeNull();
    expect(screen.getByText("Opening the sign-in page…")).toBeDefined();
  });

  it("does not offer the share-skills-and-plugins checkbox for codex (overlay layout, not a bug)", () => {
    // Codex's exclusion is CORRECT: seedManagedProfileDir honours
    // shareSkillsAndPlugins only on the partial-overlay layout branch
    // (profile-seeding.ts), and codex takes the overlay branch whose seeding
    // never reads the flag. Offering the checkbox here would send a request
    // the host silently discards. Do not "fix" this by adding codex to
    // PROVIDER_SHARES_SKILLS_AND_PLUGINS without changing the host layout.
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Add a profile" }));
    expect(screen.queryByText("Use terminal skills and plugins")).toBeNull();
  });

  it("offers the share-skills-and-plugins checkbox for claude, on by default, and lets users opt out", () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "claude-code",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Add a profile" }));
    const checkbox = screen.getByRole("checkbox", {
      name: "Use local sign-in skills and plugins",
    });
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Use terminal skills and plugins")).toBeDefined();

    fireEvent.click(checkbox);
    expect(checkbox.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const [startVariables] = firstStartLoginCall();
    expect(startVariables).toEqual({
      providerId: "claude-code",
      profileId: null,
      createProfile: { label: "New profile", shareSkillsAndPlugins: false },
      holderId: null,
      target: null,
    });
  });

  it("forwards Claude profile skills-and-plugins sharing by default", () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "claude-code",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const [startVariables] = firstStartLoginCall();
    expect(startVariables).toEqual({
      providerId: "claude-code",
      profileId: null,
      createProfile: { label: "New profile", shareSkillsAndPlugins: true },
      holderId: null,
      target: null,
    });
  });

  async function renderLinkedProfileAtNaming(): Promise<RenderResult> {
    const ambient = profile({
      profileId: "ambient",
      kind: "ambient",
      label: "Terminal account",
      email: "shared@example.test",
      tier: null,
      authStatus: "authenticated",
      duplicateOfProfileId: null,
      ambientDriftNotice: null,
    });
    const created = profile({
      profileId: "managed-1",
      kind: "managed",
      label: "New profile",
      email: "shared@example.test",
      tier: null,
      authStatus: "authenticated",
      duplicateOfProfileId: null,
      ambientDriftNotice: null,
    });
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [ambient],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });
    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: { profiles: [ambient, created] },
        existingProfileId: null,
      });
    });
    return view;
  }

  it("hides an abandoned naming save, reports a transport failure, and allows retry", async () => {
    const view = await renderLinkedProfileAtNaming();

    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Work org" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    expect(providerMocks.renameProfileMutate).toHaveBeenCalledTimes(1);

    // Simulate a failed rename mutation: no onSuccess, surface the error
    // the dialog reads from the rename hook, then re-render.
    act(() => {
      providerMocks.renameProfileError = abandonedSaveError(
        "providers.renameProfile",
      );
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.queryByText(ABANDONED_SAVE_MESSAGE)).toBeNull();
    expect(screen.queryByText("Couldn't save the name. Try again.")).toBeNull();

    act(() => {
      providerMocks.renameProfileError = saveTransportFailure(
        "providers.renameProfile",
      );
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByRole("dialog")).toBeDefined();
    expect(
      screen.getByText("Couldn't save the name. Try again."),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Save profile" })).toBeDefined();
    expect(providerMocks.recolorProfileMutate).not.toHaveBeenCalled();

    // Retry: clear the prior error and let the second Save succeed.
    act(() => {
      providerMocks.renameProfileError = null;
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    expect(providerMocks.renameProfileMutate).toHaveBeenCalledTimes(2);
    const [, retryRenameOptions] =
      providerMocks.renameProfileMutate.mock.calls.at(1) ?? [];
    if (retryRenameOptions === undefined) {
      throw new Error("Expected a second rename call.");
    }
    act(() => retryRenameOptions.onSuccess());
    expect(providerMocks.recolorProfileMutate).toHaveBeenCalledTimes(1);

    const [, recolorOptions] = firstRecolorProfileCall();
    act(() => recolorOptions.onSuccess());
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  function setManagedCodexProfileForSaveErrorTest(): void {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };
  }

  it("hides an abandoned profile rename but keeps reporting transport failure", () => {
    setManagedCodexProfileForSaveErrorTest();
    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Work team" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(providerMocks.renameProfileMutate).toHaveBeenCalledTimes(1);

    act(() => {
      providerMocks.renameProfileError = abandonedSaveError(
        "providers.renameProfile",
      );
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    expect(screen.queryByText(ABANDONED_SAVE_MESSAGE)).toBeNull();

    const transportFailure = saveTransportFailure("providers.renameProfile");
    act(() => {
      providerMocks.renameProfileError = transportFailure;
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    expect(screen.getByText(transportFailure.message)).toBeDefined();
  });

  it("hides an abandoned profile recolor but keeps reporting transport failure", () => {
    setManagedCodexProfileForSaveErrorTest();
    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    const accentColor = PROVIDER_PROFILE_ACCENT_COLORS[4];
    fireEvent.click(
      screen.getByRole("button", {
        name: "Use color " + accentColor,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(providerMocks.recolorProfileMutate).toHaveBeenCalledTimes(1);

    act(() => {
      providerMocks.recolorProfileError = abandonedSaveError(
        "providers.recolorProfile",
      );
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    expect(screen.queryByText(ABANDONED_SAVE_MESSAGE)).toBeNull();

    const transportFailure = saveTransportFailure("providers.recolorProfile");
    act(() => {
      providerMocks.recolorProfileError = transportFailure;
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    expect(screen.getByText(transportFailure.message)).toBeDefined();
  });

  it("keeps the finalize step's failure line for a recolor abandoned before it was sent, and retries it", async () => {
    const view = await renderLinkedProfileAtNaming();
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Work org" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    const [, renameOptions] =
      providerMocks.renameProfileMutate.mock.calls.at(0) ?? [];
    if (renameOptions === undefined) throw new Error("Expected a rename call.");
    act(() => renameOptions.onSuccess());
    expect(providerMocks.recolorProfileMutate).toHaveBeenCalledTimes(1);

    act(() => {
      providerMocks.recolorProfileError = abandonedSaveError(
        "providers.recolorProfile",
      );
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      screen.getByText(
        "The account was signed in, but the profile color could not be saved.",
      ),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(providerMocks.recolorProfileMutate).toHaveBeenCalledTimes(2);
  });

  it("warns when the selected accent color is already used by the local sign-in", () => {
    const ambientColor = PROVIDER_PROFILE_ACCENT_COLORS[0];
    const ambient = profileWithAccent(
      {
        profileId: "ambient",
        kind: "ambient",
        label: "Terminal account",
        email: "ambient@example.test",
        tier: null,
        authStatus: "authenticated",
        duplicateOfProfileId: null,
        ambientDriftNotice: null,
      },
      ambientColor,
    );
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [ambient],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Add a profile" }));
    const ambientColorButton = screen.getByRole("button", {
      name: `Use color ${ambientColor}`,
    });
    expect(ambientColorButton.className).toContain("rounded-full");
    expect(ambientColorButton.className).toContain("size-6");
    fireEvent.click(ambientColorButton);

    expect(
      screen.getByText(
        "Local sign-in already uses this color. You can keep it, but matching colors may be harder to scan.",
      ),
    ).toBeDefined();
  });

  it("renders the plan-tier badge once even when the host's auth badge text repeats it", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          profiles: [
            {
              profileId: "managed-1",
              enabled: true,
              kind: "managed",
              authType: "oauth",
              label: "Work",
              auth: {
                status: "authenticated",
                badgeText: "ChatGPT Pro 20x Subscription",
                label: null,
                detail: null,
              },
              identity: {
                email: "work@example.test",
                tier: "ChatGPT Pro 20x Subscription",
                accountUuid: null,
              },
              usageUpdatedAt: null,
              rateLimitStatus: "unknown",
              rateLimitLimitedScopes: null,
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
              accentColor: null,
            },
          ],
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    expect(screen.getAllByText("ChatGPT Pro 20x Subscription").length).toBe(1);
  });

  it("renames and confirms removal through the profile row controls", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          profiles: [
            profile({
              profileId: "ambient",
              kind: "ambient",
              label: "Terminal account",
              email: "ambient@example.test",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "work@example.test",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    // Defaults to the ambient profile - select "Work" to bring its editable
    // details dialog (name field, actions) into view.
    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Personal" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    const [renameVariables, renameOptions] = firstRenameProfileCall();
    expect(renameVariables).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      label: "Personal",
      enabled: true,
      environmentProfileId: null,
    });
    expect(typeof renameOptions.onSuccess).toBe("function");
    act(() => renameOptions.onSuccess());

    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove profile" }));
    expect(
      screen.getByText(
        "Agents that ran on Work will show it as removed. Running sessions on this profile must be stopped first.",
      ),
    ).toBeDefined();
    fireEvent.click(screen.getByTestId("confirm-action"));

    const [removeVariables, removeOptions] = firstRemoveProfileCall();
    expect(removeVariables).toEqual({
      providerId: "codex",
      profileId: "managed-1",
    });
    expect(typeof removeOptions.onSuccess).toBe("function");
  });

  it("automatically finalizes the chosen color after account linking", async () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Work" },
    });
    const selectedColor = PROVIDER_PROFILE_ACCENT_COLORS[2];
    fireEvent.click(
      screen.getByRole("button", { name: `Use color ${selectedColor}` }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(firstStartLoginCall()[0]).toEqual({
      providerId: "codex",
      profileId: null,
      createProfile: {
        label: "Work",
        shareSkillsAndPlugins: false,
      },
      holderId: null,
      target: null,
    });

    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "alice@domain.com",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
        existingProfileId: null,
      });
    });

    const [recolorVariables, recolorOptions] = firstRecolorProfileCall();
    expect(recolorVariables).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      accentColor: selectedColor,
      enabled: true,
      environmentProfileId: null,
    });

    // Identity is a real committed render before the finalize effect settles.
    // Implicit dismissal must neither close nor delete the authenticated
    // profile during that transient window.
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(providerMocks.removeProfileMutate).not.toHaveBeenCalled();

    act(() => recolorOptions.onSuccess());

    expect(providerMocks.removeProfileMutate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Add a profile" })).toBeNull();
  });

  it("closes immediately when the host already assigned the chosen color", async () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });
    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profileWithAccent(
              {
                profileId: "managed-1",
                kind: "managed",
                label: "New profile",
                email: null,
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              },
              PROVIDER_PROFILE_ACCENT_COLORS[0],
            ),
          ],
        },
        existingProfileId: null,
      });
    });

    expect(providerMocks.recolorProfileMutate).not.toHaveBeenCalled();
    expect(providerMocks.removeProfileMutate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Add a profile" })).toBeNull();
  });

  // The Permissions tab is derived from the NEGOTIATED
  // `agent.gui.listHarnesses` line, which is the fact that says this machine
  // has Auto mode at all. Two earlier gates are retired: the host-wide
  // `autoJudge.get` method (a different question one method over) and the
  // catalog's UNION of `supportedPermissionModes` (which an unconstrained row
  // contributes nothing to - see `permissionsTab` in
  // `providers-settings-panel.tsx`).
  //
  // `useHostSupportsMethod` is stubbed `() => true` for every method throughout
  // this file, which is what makes these cases prove the gate moved off the
  // method; and they hold the ROWS fixed while moving the line, which is what
  // proves it moved off the union.
  it("hides the Permissions tab when the negotiated catalog line predates auto, even though the rows name it", () => {
    recordNegotiatedHostManifest(hostScopeMocks.hostId, {
      "agent.gui.listHarnesses": {
        major: agentGuiListHarnessesV91.schemaVersion.major,
        minor: agentGuiListHarnessesV91.schemaVersion.minor - 1,
      },
    });
    guiHarnessesCatalogMock.data = { harnesses: DEFAULT_CATALOG_HARNESSES };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByRole("tab", { name: "Permissions" })).toBeNull();
  });

  // THE REGRESSION the line-based gate exists for: rows that constrain nothing
  // are rows the host accepts every mode on, and they contribute nothing to the
  // union the previous gate read - so a union test hid the tab on exactly the
  // host that would run Auto.
  it("shows the Permissions tab on an auto-capable line whose rows are all unconstrained", () => {
    guiHarnessesCatalogMock.data = {
      harnesses: DEFAULT_CATALOG_HARNESSES.map((harness) => ({
        ...harness,
        supportedPermissionModes: [],
      })),
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByRole("tab", { name: "Permissions" })).toBeDefined();
  });

  it("hides the Permissions tab until a handshake with this host has been recorded", () => {
    resetNegotiatedManifests();
    guiHarnessesCatalogMock.data = { harnesses: DEFAULT_CATALOG_HARNESSES };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByRole("tab", { name: "Permissions" })).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// Mobile section picker: below `md`, `ProviderDetail` swaps the desktop tab rail
// for a dropdown (see `provider-section-select.tsx`). A separate, top-level
// `describe` rather than nesting inside the suite above - it needs its own
// narrow-viewport `beforeEach`/`afterEach` (the outer suite's tests assume the
// default 1024px width), and keeping the override scoped to these tests is what
// stops it leaking into every test above or below.
// -----------------------------------------------------------------------------

// Radix Select opens from a click on the trigger, and the trigger is named by
// its `aria-label` - which is what tells it apart from the PROVIDER select one
// row above it. (The three-way Auto/On/Off enablement control used to render
// a THIRD combobox, labelled "Availability", when a provider's `enablementMode`
// was set - that control is gone, so querying by name is now belt-and-braces
// rather than load-bearing, and is kept for that reason.)
function openSectionPicker(): void {
  fireEvent.click(screen.getByRole("combobox", { name: "Section" }));
}

function phoneProviderButton(providerId: string): HTMLButtonElement {
  const button = Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      `[data-settings-provider-id="${providerId}"]`,
    ),
  ).find((candidate) => candidate.closest('[class*="md:hidden"]') !== null);
  if (button === undefined) {
    throw new Error(`Provider ${providerId} is missing from the phone list`);
  }
  return button;
}

/**
 * The section picker's own rendered items, scoped to ITS `Select` root - not
 * `screen`, which also holds the always-mounted `ProvidersMobileSelect` one
 * row above it (same collision `railProviderRow` exists for). The mock
 * renders a `Select`'s trigger and content as siblings under one wrapping
 * element (see the `@/components/ui/select` mock), and the trigger is
 * `role="combobox"` rather than `"button"`, so scoping to that sibling group
 * and querying `role="button"` reaches exactly the section rows and nothing
 * else on the page.
 */
function sectionPicker(): BoundFunctions<typeof queries> {
  const trigger = screen.getByRole("combobox", { name: "Section" });
  const root = trigger.parentElement;
  if (root === null) {
    throw new Error("Section picker trigger has no parent element");
  }
  return within(root);
}

// `FULL_TABS` (general/env/usage/mcp/plugins/skills) has no `account` or
// `modelProviders` entry, so it cannot exercise every section row. This adds
// both, on top of the same `mcp`/`plugins`/`skills` capability blocks.
const PICKER_EIGHT_TABS: ProviderNativeCapabilities = {
  ...FULL_TABS,
  supportedTabs: [
    "general",
    "usage",
    "env",
    "modelProviders",
    "mcp",
    "plugins",
    "skills",
  ],
};

function pickerProviderState(input: {
  readonly providerId: ProviderCliState["providerId"];
  readonly nativeCapabilities: ProviderNativeCapabilities;
}): ProviderCliState {
  return providerState({
    providerId: input.providerId,
    selected: { kind: "bundled" },
    candidates: [],
    envOverrides: [],
    nativeCapabilities: input.nativeCapabilities,
    // These fixtures need `account` among the sections, and `supportedTabsFor`
    // derives that one from the API key rather than from the advertisement.
    apiKey: { supported: true, configured: false, source: null },
  });
}

describe("<ProvidersSettingsPanel /> mobile section picker", () => {
  beforeEach(() => {
    // The main desktop describe's last test can leave this at any value
    // (including `undefined`, for its "still loading" case) - reset to the
    // "everything supported" default here so this suite's Permissions-tab
    // row is unaffected by test order.
    guiHarnessesCatalogMock.data = { harnesses: DEFAULT_CATALOG_HARNESSES };
    // `useIsMobileViewport` reads `window.innerWidth` directly (not
    // `matchMedia().matches`, which the global test shim always reports as
    // `false`), so setting it before render is enough to force the phone
    // presentation.
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 400,
    });
    useProvidersFocusStore.setState({
      focusHarnessId: null,
      focusHostId: null,
      focusTargetHostId: null,
      focusProfileId: null,
      startSignIn: false,
      focusTab: null,
    });
    hostScopeMocks.hostId = "host-a";
    hostScopeMocks.host = undefined;
    hostScopeMocks.hosts = undefined;
    hostScopeMocks.status = undefined;
    hostScopeMocks.client = null;
    // Same auto-capable line the desktop suite records: the Permissions section
    // is drawn from the negotiated `agent.gui.listHarnesses` minor, and this
    // describe asserts the phone picker offers EVERY supported section.
    recordNegotiatedHostManifest(hostScopeMocks.hostId, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    // Default fixture for the "entering a provider" tests below: a single
    // provider advertising every hub section.
    providerMocks.listResult.data = {
      providers: [
        pickerProviderState({
          providerId: "claude-code",
          nativeCapabilities: PICKER_EIGHT_TABS,
        }),
      ],
    };
    providerMocks.listResult.isError = false;
    providerMocks.listResult.error = undefined;
  });

  afterEach(() => {
    cleanup();
    resetNegotiatedManifests();
    // Restore before the next file's tests (or the suite above, if test order
    // ever changes) see the default desktop width again.
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1024,
    });
    useProvidersFocusStore.setState({
      focusHarnessId: null,
      focusHostId: null,
      focusTargetHostId: null,
      focusProfileId: null,
      startSignIn: false,
      focusTab: null,
    });
  });

  it("reveals the already selected provider without invoking selection again", () => {
    const onSelect = vi.fn();
    const onReopen = vi.fn();
    const view = render(
      <ProvidersLayout
        statusFilter
        rows={[
          { providerId: "claude-code", enabled: true, subtitle: null },
          { providerId: "codex", enabled: true, subtitle: null },
        ]}
        providerId="claude-code"
        onSelect={onSelect}
        phone={{ revealKey: null, onReopen }}
      >
        <input aria-label="Provider detail draft" defaultValue="before" />
      </ProvidersLayout>,
    );

    expect(screen.queryByTestId("providers-phone-back")).toBeNull();
    fireEvent.click(phoneProviderButton("claude-code"));
    expect(onSelect).not.toHaveBeenCalled();
    expect(onReopen).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("providers-phone-back")).toBeTruthy();
    expect(screen.getByLabelText("Provider detail draft")).toHaveProperty(
      "value",
      "before",
    );
    fireEvent.click(screen.getByTestId("providers-phone-back"));
    view.rerender(
      <ProvidersLayout
        statusFilter
        rows={[
          { providerId: "claude-code", enabled: true, subtitle: null },
          { providerId: "codex", enabled: true, subtitle: null },
        ]}
        providerId="codex"
        onSelect={onSelect}
        phone={{ revealKey: 1, onReopen }}
      >
        <input aria-label="Provider detail draft" defaultValue="before" />
      </ProvidersLayout>,
    );
    expect(screen.getByTestId("providers-phone-back")).toBeTruthy();
  });

  it("reopens the selected provider on desktop without changing its tab or draft", () => {
    const onSelect = vi.fn();
    const onReopen = vi.fn();
    render(
      <ProvidersLayout
        statusFilter
        rows={[
          { providerId: "claude-code", enabled: true, subtitle: null },
          { providerId: "codex", enabled: true, subtitle: null },
        ]}
        providerId="claude-code"
        onSelect={onSelect}
        phone={{ revealKey: 0, onReopen }}
      >
        <input aria-label="Provider detail draft" defaultValue="unsaved" />
      </ProvidersLayout>,
    );

    fireEvent.click(railProviderRow(/^Claude Code/, false));
    expect(onSelect).not.toHaveBeenCalled();
    expect(onReopen).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Provider detail draft")).toHaveProperty(
      "value",
      "unsaved",
    );
  });

  it("reopens Local provider detail for a focus link after Back", async () => {
    providerMocks.listResult.data = {
      providers: [
        pickerProviderState({
          providerId: "claude-code",
          nativeCapabilities: PICKER_EIGHT_TABS,
        }),
        pickerProviderState({
          providerId: "codex",
          nativeCapabilities: PICKER_EIGHT_TABS,
        }),
      ],
    };
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    fireEvent.click(phoneProviderButton("claude-code"));
    fireEvent.click(screen.getByTestId("providers-phone-back"));
    act(() => {
      useProvidersFocusStore.setState({
        focusHarnessId: "codex",
        focusHostId: null,
        focusTargetHostId: null,
        focusProfileId: null,
        startSignIn: false,
        focusTab: "env",
      });
    });

    expect(await screen.findByTestId("providers-phone-back")).toBeTruthy();
    openSectionPicker();
    expect(
      sectionPicker()
        .getByRole("button", { name: "Env" })
        .getAttribute("data-state"),
    ).toBe("checked");
    expect(
      within(screen.getByRole("navigation", { name: "Providers" }))
        .getByRole("button", { name: /Codex/ })
        .getAttribute("aria-current"),
    ).toBe("true");
  });

  it("returns the Local phone page to its provider list on a plain Providers open", async () => {
    providerMocks.listResult.data = {
      providers: [
        pickerProviderState({
          providerId: "claude-code",
          nativeCapabilities: PICKER_EIGHT_TABS,
        }),
        pickerProviderState({
          providerId: "codex",
          nativeCapabilities: PICKER_EIGHT_TABS,
        }),
      ],
    };
    function OpenProvidersButton() {
      const { openSettings } = useSystemTabModalActions();
      return (
        <button
          onClick={() =>
            openSettings({
              section: "providers",
              resetToGeneral: false,
              tab: null,
              draft: null,
              hostId: null,
            })
          }
        >
          Open Providers
        </button>
      );
    }
    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const providersRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/providers",
      component: () => (
        <TooltipProvider>
          <OpenProvidersButton />
          <ProvidersSettingsPanel />
        </TooltipProvider>
      ),
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([providersRoute]),
      history: createMemoryHistory({ initialEntries: ["/settings/providers"] }),
    });
    render(<RouterProvider router={router} />);
    await screen.findByRole("button", { name: "Open Providers" });
    await waitFor(() => expect(phoneProviderButton("codex")).toBeTruthy());

    fireEvent.click(phoneProviderButton("codex"));
    expect(screen.getByTestId("providers-phone-back")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Providers" }));

    await waitFor(() =>
      expect(screen.queryByTestId("providers-phone-back")).toBeNull(),
    );
    expect(phoneProviderButton("codex")).toBeTruthy();
  });

  it("keeps the Section picker hidden until a phone provider is chosen", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(phoneProviderButton("claude-code")).toBeDefined();
    const hiddenSection = screen.getByRole("combobox", { name: "Section" });
    expect(hiddenSection.closest('[class*="max-md:hidden"]')).not.toBeNull();

    fireEvent.click(phoneProviderButton("claude-code"));
    const section = screen.getByRole("combobox", { name: "Section" });
    expect(section.closest('[class*="max-md:hidden"]')).toBeNull();

    openSectionPicker();

    // Same list and same labels the desktop rail draws, in `PROVIDER_TAB_ORDER`
    // - the point of the swap is that only the CONTAINER differs. Compared as
    // one ordered array rather than eight presence checks, since the order is
    // half of what is being asserted.
    expect(
      sectionPicker()
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([
      "Account",
      "Profiles & Limits",
      "CLI & Args",
      "Env",
      "Permissions",
      "Model Providers",
      "MCP",
      "Plugins",
    ]);
  });

  it("names each section pane, since a phone renders no tab to name it after", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    fireEvent.click(phoneProviderButton("claude-code"));
    // Radix points a pane's `aria-labelledby` at the trigger that selects it.
    // The dropdown replaces the whole `TabsList`, so that id names an element
    // that is not rendered - the phone arm labels the pane by its section
    // instead, and clears the dangling reference.
    const panel = screen.getByRole("tabpanel");
    expect(panel.getAttribute("aria-labelledby")).toBeNull();
    expect(panel.getAttribute("aria-label")).toBe("Account");
    expect(within(panel).queryByRole("region", { name: "Key" })).toBeNull();
    expect(within(panel).getByLabelText("API key")).toBeDefined();
    expect(within(panel).getByRole("button", { name: "Save" })).toBeDefined();

    fireEvent.click(
      sectionPicker().getByRole("button", { name: "Profiles & Limits" }),
    );
    const usage = screen.getByRole("tabpanel");
    expect(usage.getAttribute("aria-label")).toBe("Profiles & Limits");
    expect(within(usage).queryByLabelText("API key")).toBeNull();
    expect(within(usage).queryByRole("region", { name: "Key" })).toBeNull();
  });

  it("opens a deep link straight on the requested tab", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: OPENCODE_CANDIDATES,
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
        providerState({
          providerId: "traycer",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
        providerState({
          providerId: "openrouter",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
      ],
    };
    useProvidersFocusStore.setState({
      focusHarnessId: "opencode",
      focusTab: "env",
    });

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    // The deep link's section is the one on screen, and it is READABLE on
    // arrival rather than merely present in the DOM - a phone spends no gesture
    // on a chooser for a question the caller already answered.
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.getByText("Variables")).toBeDefined();
    expect(screen.getByRole("tabpanel").getAttribute("aria-label")).toBe("Env");
  });

  it("does not make the section pane a scroll box on a phone", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    // Checked as exact class-LIST membership rather than a substring: the
    // `md:`-prefixed class contains the unprefixed one as a substring
    // (`md:overflow-y-auto` contains `overflow-y-auto`), so a substring check
    // cannot tell "scrolls at every width" from "scrolls from md up" apart -
    // and telling those two apart is the entire point of this assertion.
    // jsdom applies no CSS and computes no layout, so the class list is the
    // only observable this test has for which breakpoint a scroll declaration
    // lives under.
    const panel = screen.getByRole("tabpanel");
    const classes = panel.className.split(" ");
    expect(classes).not.toContain("overflow-y-auto");
    expect(classes).not.toContain("min-h-0");
    expect(classes).toContain("md:overflow-y-auto");
    expect(classes).toContain("md:min-h-0");
  });
});

describe("<ProvidersSettingsPanel /> MCP tab by pick", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: OPENCODE_CANDIDATES,
          envOverrides: [],
          nativeCapabilities: FULL_TABS,
        }),
      ],
    };
  });

  it("draws the computer's own MCP tab on a Local row", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("MCP");
    expect(screen.getByTestId("provider-mcp-tab")).toBeDefined();
    expect(screen.queryByTestId("environment-mcp-tab")).toBeNull();
  });

  it("draws the host's own MCP tab rather than retired Personal environment MCP UI", () => {
    useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("MCP");
    const hostMcpTab = screen.getByTestId("provider-mcp-tab");
    expect(within(hostMcpTab).getByText("Add MCP server")).toBeTruthy();
    expect(within(hostMcpTab).getByText("No MCP servers")).toBeTruthy();
    expect(screen.queryByTestId("boundary-personal")).toBeNull();
    expect(screen.queryByTestId("environment-mcp-tab")).toBeNull();
  });
});
