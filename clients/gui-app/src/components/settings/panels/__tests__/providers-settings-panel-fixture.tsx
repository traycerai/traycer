import type { ProviderDestination } from "@/stores/settings/settings-host-scope-store";
import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";
import type { ChosenSignIn } from "@/lib/auth/auth-service";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  type ProviderProfileAccentColor,
  type ProviderAuth,
  type ProviderCliCandidate,
  type ProviderCliState,
  type ProviderProfile,
  type ProviderSelection,
} from "@traycer/protocol/host/provider-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-ids";
import { DEFAULT_PROVIDER_NATIVE_CAPABILITIES } from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderNativeCapabilities } from "@traycer/protocol/host/provider-native-schemas";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  ProfileRecordColorClient,
  ProfileRecordEnablementResult,
} from "@traycer-clients/shared/host-client/provider-profile-enablement";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { agentGuiListHarnessesV91 } from "@traycer/protocol/host/agent/gui/contracts";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostScopeStatus } from "@/components/settings/host-scope/host-scope-status";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  cleanup,
  fireEvent,
  render as rtlRender,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import type { EnvironmentWriteTarget } from "@traycer-clients/shared/environment/expected-host";
import { toast } from "sonner";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";

export function render(ui: ReactNode): RenderResult {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return rtlRender(ui, {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

// Radix Tabs activates on mouseDown (not click). Helper keeps assertions short.
export function selectTab(name: string): void {
  fireEvent.mouseDown(screen.getByRole("tab", { name }));
}

export type StartLoginVariables = {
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
export type StartLoginOptions = {
  readonly onSuccess: (data: StartLoginData) => void;
  readonly onError: () => void;
};
type StartLoginMutate = (
  variables: StartLoginVariables,
  options: StartLoginOptions,
) => void;

// Mirrors `AwaitLoginVariables` (`use-providers-await-login-mutation.ts`): the
// wire request plus the attempt's own `AbortSignal`.
export type AwaitLoginVariables = {
  readonly request: {
    readonly providerId: ProviderCliState["providerId"];
    readonly profileId: string | null;
  };
  readonly signal: AbortSignal;
  readonly readsProfileOutcome: boolean;
};
export type AwaitLoginOptions = {
  readonly onSuccess: (data: unknown) => void;
  readonly onError: () => void;
};
type AwaitLoginMutate = (
  variables: AwaitLoginVariables,
  options: AwaitLoginOptions,
) => void;

export type SubmitLoginCodeRequest = {
  readonly providerId: ProviderCliState["providerId"];
  readonly profileId: string | null;
  readonly code: string;
};
export type SubmitLoginCodeVariables = Omit<SubmitLoginCodeRequest, "code">;
type SetEnvOverrideRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.setEnvOverride"
>;
type SetEnvOverrideVariables = Omit<SetEnvOverrideRequest, "value">;
export type SubmitLoginCodeOptions = {
  readonly onSuccess: (data: {
    readonly outcome: "accepted" | "noActiveLogin";
  }) => void;
  readonly onError: () => void;
};
type SubmitLoginCodeMutate = (
  variables: SubmitLoginCodeRequest,
  options: SubmitLoginCodeOptions,
) => void;

export type RenameProfileVariables = {
  readonly providerId: ProviderCliState["providerId"];
  readonly profileId: string;
  readonly label: string;
};
export type MutationSuccessOptions = {
  readonly onSuccess: () => void;
};
type RenameProfileMutate = (
  variables: RenameProfileVariables,
  options: MutationSuccessOptions,
) => void;

export type RemoveProfileVariables = {
  readonly providerId: ProviderCliState["providerId"];
  readonly profileId: string;
};
type RemoveProfileMutate = (
  variables: RemoveProfileVariables,
  options: MutationSuccessOptions,
) => void;
export type RecolorProfileVariables = {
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
export type SetEnabledVariables = RequestOfMethod<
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
export interface ProvidersListEnvelope {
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
    mutateAsync: (variables: SubmitLoginCodeVariables) =>
      new Promise<Parameters<SubmitLoginCodeOptions["onSuccess"]>[0]>(
        (resolve, reject) => {
          providerMocks.submitLoginCodeVariables(variables);
          providerMocks.submitLoginCodeMutate(
            { ...variables, code: readCode() },
            { onSuccess: resolve, onError: reject },
          );
          clearCodeInput();
        },
      ),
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
export const defaultCatalogHarnesses: ReadonlyArray<CatalogHarnessFixture> = [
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

export const openCodeCandidates: readonly ProviderCliCandidate[] = [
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

export function providerState(input: {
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

export function providerStateWithAuth(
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

export const sampleMcp: NonNullable<ProviderNativeCapabilities["mcp"]> = {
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

export const fullTabs: ProviderNativeCapabilities = {
  supportedTabs: ["general", "env", "usage", "mcp", "plugins", "skills"],
  mcp: sampleMcp,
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

export const cursorTabs: ProviderNativeCapabilities = {
  supportedTabs: ["env", "mcp", "plugins", "skills"],
  mcp: {
    ...sampleMcp,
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

export const envOnlyTabs: ProviderNativeCapabilities = {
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

export function profile(input: TestProfileInput): ProviderProfile {
  return profileWithAccent(input, null);
}

export function profileWithAccent(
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

export function codePasteReauthProviderState(): ProviderCliState {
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

export function uncoveredLocalSignInProviderState(): ProvidersListEnvelope["providers"][number] {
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

export function signedInLocalSignInProviderState(): ProvidersListEnvelope["providers"][number] {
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
 * Profiles render on the `usage` tab - labelled "Profiles & Limits" - not on the CLI
 * tab, so every profile assertion has to activate that tab after mounting.
 * Kept as one helper so the next time the section moves (or the label changes
 * again) this is a one-line change, not forty.
 */
export function openProfilesTab(): void {
  selectTab("Profiles & Limits");
}

/**
 * Both the desktop rail and the phone list are mounted, and both are named
 * "Providers". jsdom does not apply the `md:` classes that hide
 * one of them. The desktop nav is the one that holds the search control.
 */
export function desktopProviderNav(hidden: boolean): HTMLElement {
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
 * The desktop rail row for a provider. Below `md` the phone list renders the
 * same names (jsdom applies no CSS, so `md:hidden` never hides it), so an
 * unscoped `getByRole("button", { name })` collides. `hidden` is threaded
 * through explicitly: the caller behind a dialog's `hideOthers` needs it
 * true and every other caller needs it false.
 */
export function railProviderRow(
  name: string | RegExp,
  hidden: boolean,
): HTMLElement {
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

export function openProviderLink(
  hostId: string | null,
  provider: ProviderDestination,
): void {
  armSettingsOpenIntent({
    section: "providers",
    hostId,
    provider,
    tab: null,
    draft: null,
    resetToGeneral: false,
  });
}

export function installProvidersPanelHooks(): void {
  beforeEach(() => {
    // The Permissions tab reads the NEGOTIATED `agent.gui.listHarnesses` line
    // (see `permissionsTab`), through the real manifest registry - only the
    // scope's host id is mocked. `9.1` is the line `auto` became expressible
    // on, so this is the ordinary auto-capable host; the cases about the gate
    // record their own manifest over it.
    recordNegotiatedHostManifest(hostScopeMocks.hostId, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    guiHarnessesCatalogMock.data = { harnesses: defaultCatalogHarnesses };
    useSettingsHostScopeStore.setState({ providerRequest: null });
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: openCodeCandidates,
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
        providerState({
          providerId: "traycer",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
        providerState({
          providerId: "openrouter",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: fullTabs,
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
    useSettingsHostScopeStore.setState({ providerRequest: null });
    resetHostConnectionRegistryForTest();
  });

  afterEach(() => {
    // Unconditional and before `cleanup()`: the ambient re-poll tests opt into
    // fake timers mid-test, and a leaked fake clock would strand every later
    // test's timers (and Testing Library's own unmount work).
    vi.useRealTimers();
    resetNegotiatedManifests();
    cleanup();
    useDesktopDialogStore.setState({
      activeDialog: null,
      reportIssueAvailable: false,
      reportIssueContext: null,
    });
  });
}

export {
  hostScopeMocks,
  providerMocks,
  settingsFileMocks,
  guiHarnessesCatalogMock,
  providersChangedMock,
  cloud,
  environmentPage,
};
