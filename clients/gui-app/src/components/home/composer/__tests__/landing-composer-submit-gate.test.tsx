import {
  chooseAcme,
  expectAcmeCreate,
} from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { QueryObserverResult } from "@tanstack/react-query";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
import {
  bindAccountPreferences,
  boundAccountPreferences,
} from "@/lib/persist/preference-storage";
import { HostRuntimeContext } from "@/lib/host/runtime";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { createRealSignInBinding } from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import userEvent from "@testing-library/user-event";
import {
  act,
  cleanup,
  fireEvent,
  render as renderComponent,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { readHostOwner } from "@/lib/host/host-owner";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { createStore } from "zustand/vanilla";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { pinProfile } from "@/components/providers/__tests__/profile-pin-fixtures";
import type { ModelOption } from "@/components/home/data/landing-options";
import type { JsonContent } from "@traycer/protocol/common/registry";

import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type {
  LandingComposerSubmitArgs,
  LandingStagedSandboxTaskArgs,
} from "@/components/home/hooks/use-landing-composer-actions";
import type { LandingOwnerTeam } from "@/components/home/composer/landing-owner-model";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import {
  HostReadinessControllerContext,
  useHostReadinessController,
} from "@/components/layout/host-readiness-controller-context";
import { HOST_PROGRESS_IDLE_HEADING } from "@/lib/host/host-progress-copy";
import { LandingComposer } from "../landing-composer";
import { useSandboxStaging } from "@/components/composer/use-sandbox-staging";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  draftRuntimeRegistry,
  type DraftRuntimeSourceDraft,
} from "@/stores/home/draft-runtime-registry";
import { TerminalAccountFirstMention } from "@/components/home/pickers/terminal-account-first-mention";
import { useTerminalAccountMentionStore } from "@/stores/onboarding/terminal-account-mention-store";
import { MISSING_PROFILE_MESSAGE } from "@traycer-clients/shared/host-transport/profile-lifecycle-rejection";
import { SIGNED_OUT_SEND_HINT } from "@/components/chat/composer/use-provider-reauth-gate";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";

const DIRTY_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "dirty" }] }],
};

/** The composer's own host client, as its placement names it. */
const PLACEMENT_CLIENT = vi.hoisted(() => ({
  hostId: "host-test",
  getActiveHostId: () => "host-test",
  getRequestContextUserId: () => "user-a",
  requestWithSignalRequiringHostMethodVersion: vi.fn(),
}));

const testState = vi.hoisted(() => ({
  submit: vi.fn((_args: LandingComposerSubmitArgs): unknown => null),
  resolveOwnerForCreate: vi.fn<
    (
      owner: LandingOwnerTeam | null,
    ) => LandingOwnerTeam | null | Promise<LandingOwnerTeam | null>
  >((owner) => owner),
  /**
   * The task a staged sandbox's send opens: hands the message to it, as the
   * real action does before it navigates, and refuses nothing.
   */
  startTask: vi.fn(
    (
      args: LandingStagedSandboxTaskArgs,
    ): { readonly message: string } | null => {
      // A placement that cannot take a task is refused, as the real action
      // refuses it, before anything is handed.
      if (!testState.placementAdmits) {
        return {
          message:
            "No device is available right now. Connect a device before starting a task.",
        };
      }
      args.hand("epic-new", testState.placementHostId);
      return null;
    },
  ),
  placementAdmits: true,
  refetchAuthUser:
    vi.fn<
      () => Promise<
        Pick<QueryObserverResult<AuthenticatedUser | null>, "data" | "isError">
      >
    >(),
  editorContent: null as JsonContent | null,
  editContent: null as ComposerBodyProps["onDocumentChange"] | null,
  catalogue: { providers: [] } as SandboxCatalogue | undefined,
  catalogueFetching: false,
  refetchCatalogue: vi.fn(),
  openModelPicker: vi.fn(),
  clearEditor: vi.fn(),
  /** The agent the person picked, as the toolbar holds it raw. */
  pickHarness: "codex",
  pickModel: "gpt-6.1-sol",
  /** The account the person picked, as the toolbar holds it raw. */
  pickProfileId: null as string | null,
  /** The composer's pack gate: the client it read and the harness it asked for. */
  packGateCalls: [] as Array<{
    readonly client: unknown;
    readonly harnessId: string | null;
  }>,
  /** Reads of the app-wide host's pack gate, which a composer must not make. */
  defaultHostPackGateReads: 0,
  namedDraftHostId: null as string | null,
  placementHostId: "host-test",
  placementHostDead: false,
  placementInputs: [] as Array<string | null>,
  useRealSendControl: false,
  actionTargetHostIds: [] as Array<string | null>,
  bodySubmit: null as (() => void) | null,
  installEditor: null as (() => void) | null,
  snapshot: null as (() => void) | null,
  ingesting: false,
  createPending: false,
  pasteDisabled: false,
  resolvingPaths: false,
  /** Captures the real-ish pending job runner used by in-place landing paste. */
  runPendingImageJob: null as
    | ((job: (signal: AbortSignal) => Promise<void>) => void)
    | null,
  /** The selected model; empty for a person whose host offers no catalog. */
  modelSlug: "claude-sonnet",
  displayedHarness: "claude",
  /** The resolved host's catalog: `null` until it answers. */
  catalogHostId: null as string | null,
  workspaceReady: true,
  profileDisabled: false,
  packBlocked: false,
  /** The resolved host's `providers.list`, `undefined` until it answers. */
  providers: undefined as
    | ReadonlyArray<{
        readonly providerId: string;
        readonly enabled?: boolean;
        readonly authPending?: boolean;
        readonly auth: { readonly status: "authenticated" | "unauthenticated" };
        readonly profiles: ReadonlyArray<ProviderProfile>;
        readonly managedInstallState: {
          readonly status: "downloading";
          readonly percent: number;
        } | null;
        readonly availabilityPending: boolean;
        readonly candidates: [];
      }>
    | undefined,
  /** The resolved host's removed accounts, beside `providers`. */
  removedProfiles: [] as Array<{
    readonly providerId: string;
    readonly profileId: string;
    readonly aliases: string[];
  }>,
  providerListeners: new Set<() => void>(),
  modelCatalogEnabled: false,
  namedModels: [] as Array<ModelOption>,
  harnessModels: [] as Array<ModelOption>,
  modelRefetchProfiles: [] as Array<string | null>,
  namedModelFetching: false,
  namedModelFetchingRenders: 0,
  namedModelRefetchGate: null as Promise<void> | null,
  trackHarnessModelClient: false,
  harnessModelClientBindings: [] as Array<boolean>,
  currentHarnessModelClientBound: false,
  refusedHarnessModelRefetches: 0,
  modelListeners: new Set<() => void>(),
  toolbarStore: null as {
    readonly setState: (patch: object) => void;
    readonly setAccountChosen: (chosen: boolean) => void;
    readonly setDefaultAccount: (
      account: {
        readonly harnessId: string;
        readonly profileId: string;
      } | null,
    ) => void;
    readonly rawSelection: () => {
      readonly harnessId: string;
      readonly modelSlug: string;
      readonly profileId: string | null;
    };
    readonly shownSelection: () => {
      readonly harnessId: string;
      readonly modelSlug: string;
      readonly profileId: string | null;
    };
  } | null,
}));

/** The new host's Codex row: own login signed out, one usable profile. */
function signedOutCodex(
  profileId: string,
): NonNullable<(typeof testState)["providers"]>[number] {
  return {
    ...claudeCodeProvider(null),
    providerId: "codex",
    auth: { status: "unauthenticated" },
    profiles: [
      pinProfile({
        profileId,
        label: profileId,
        kind: "managed",
        enabled: true,
        authStatus: "authenticated",
        aliases: [],
        personNotice: null,
        terminalOnThisComputer: false,
        otherNames: [],
      }),
    ],
  };
}

/** The new host's Claude Code row: no profiles, no binary but its pack. */
function claudeCodeProvider(
  managedInstallState: {
    readonly status: "downloading";
    readonly percent: number;
  } | null,
): NonNullable<(typeof testState)["providers"]>[number] {
  return {
    providerId: "claude-code",
    auth: { status: "authenticated" },
    profiles: [],
    managedInstallState,
    availabilityPending: false,
    candidates: [],
  };
}

vi.mock("@/hooks/sandboxes/use-sandbox-default-agent", () => ({
  useSandboxDefaultAgent: () => null,
}));
vi.mock("@/components/home/composer/composer-body", async () => {
  const React = await import("react");
  const { ComposerSendButton } =
    await import("@/components/home/composer/composer-send-button");
  return {
    ComposerBody: (props: ComposerBodyProps) => {
      testState.bodySubmit = props.onSubmit;
      testState.editContent = props.onDocumentChange;
      testState.installEditor = () => {
        props.editorRef.current = editorHandle();
      };
      testState.snapshot = () => {
        props.onDocumentChange(DIRTY_CONTENT, { from: 1, to: 1 });
      };
      const sendControl = testState.useRealSendControl
        ? React.createElement(ComposerSendButton, {
            canSubmit: props.canSubmit,
            attachmentPending: props.attachmentPending,
            onSubmit: props.onSubmit,
            activeTurnStatus: null,
            stopDisabled: true,
            onStopTurn: null,
            disabledHint: props.workspaceDisabledHint,
          })
        : React.createElement(
            "button",
            {
              type: "button",
              disabled: props.isSubmitting || !props.canSubmit,
              onClick: props.onSubmit,
            },
            "Submit landing",
          );
      return React.createElement(
        React.Fragment,
        null,
        sendControl,
        props.workspaceControls,
        props.topBanner,
        React.createElement(
          "span",
          { "data-testid": "send-hint" },
          props.workspaceDisabledHint,
        ),
      );
    },
  };
});

vi.mock("@/stores/settings/settings-store", () => {
  const state = { composerMode: "chat", setComposerMode: vi.fn() };
  return {
    useSettingsStore: (selector: (value: typeof state) => unknown) =>
      selector(state),
  };
});

const landingDrafts = vi.hoisted(() => ({
  drafts: [] as Array<{ readonly id: string; closed: boolean }>,
  listeners: new Set<() => void>(),
}));

vi.mock("@/stores/home/landing-draft-store", () => {
  const state = {
    get drafts() {
      return landingDrafts.drafts;
    },
    setDraftComposerMode: vi.fn(),
    setDraftSettings: vi.fn(),
    setDraftAccountFollowsDefault: vi.fn(),
    seedUnseededDraft: vi.fn(() => false),
    createDraft: vi.fn(() => "draft-for-test"),
    // An unbound draft can reuse a pre-minted pending id.
    createDraftWithId: vi.fn(() => "draft-for-test"),
    restoreDraftWorkspaceForHost: vi.fn(),
    settleDraftPlacement: vi.fn(),
    setDraftContent: vi.fn(),
  };
  const useLandingDraftStore = Object.assign(
    (selector: (value: typeof state) => unknown) => selector(state),
    {
      getState: () => state,
      subscribe: (listener: () => void) => {
        landingDrafts.listeners.add(listener);
        return () => {
          landingDrafts.listeners.delete(listener);
        };
      },
    },
  );
  return {
    useLandingDraftStore,
    useLandingSiblingPending: () => false,
    landingSiblingPending: () => false,
    isOpenLandingDraft: (draft: { readonly closed: boolean }) => !draft.closed,
    // Every draft in this suite is this window's own: none is another
    // host's replica, so an edit never forks it.
    landingRowIsForeign: () => false,
    landingDraftsUseDesktopProjection: () => false,
    // The draft mirror's sign-in watcher calls this when a case signs the
    // window in; off desktop the real one restores nothing.
    restoreLandingMirrorsAfterAccountChange: () => undefined,
    useLandingDraftNamedHostId: () => testState.namedDraftHostId,
    // Off desktop no draft holds an account-scoped run selection.
    useLandingDraftRunSelection: () => null,
  };
});

vi.mock("@/stores/composer/composer-run-settings-store", () => {
  const state = {
    globalLastRunSettingsByHostId: {},
    legacyGlobalLastRunSettings: null,
    setGlobalRunSettings: vi.fn(),
    // The imperative draft-mint path (`ensureSubmissionDraft`) seeds from
    // this; null preserves the suite's "no remembered last-run" premise.
    getGlobalRunSettings: () => null,
  };
  const useComposerRunSettingsStore = Object.assign(
    (selector: (value: typeof state) => unknown) => selector(state),
    { getState: () => state },
  );
  return {
    useComposerRunSettingsStore,
    selectGlobalLastRunSettings: () => null,
    selectLastRunSettingsBeforeAccountPick: () => null,
    selectHostRunSettings: () => null,
  };
});

vi.mock("@/components/home/hooks/use-composer-toolbar-store", () => {
  type ToolbarAccount = {
    readonly harnessId: string;
    readonly profileId: string;
  };
  type ToolbarSelection = {
    readonly harnessId: string;
    readonly modelSlug: string;
    readonly profileId: string | null;
  };
  type ToolbarMockState = {
    readonly accountChosen: boolean;
    readonly checkingNewBot?: boolean;
    readonly defaultAccount: ToolbarAccount | null;
    readonly setAccountChosen: (chosen: boolean) => void;
    readonly setDefaultAccount: (account: ToolbarAccount | null) => void;
    readonly ultracode: boolean;
    readonly selection: ToolbarSelection;
    readonly values: {
      readonly selection: ToolbarSelection;
      readonly ultracode?: boolean;
      readonly permission?: string;
      readonly reasoning?: string;
      readonly serviceTier?: string;
    };
    readonly selectedModel: ModelOption | null;
    readonly permission: string;
    readonly reasoning: string;
    readonly serviceTier: string;
    readonly agentMode: string;
    readonly catalog: {
      readonly hostId?: string | null;
      readonly harnesses: ReadonlyArray<string> | undefined;
      readonly modelsLoaded?: boolean;
      readonly modelsHarnessId?: string;
      readonly modelsProfileId?: string | null;
      readonly models?: ReadonlyArray<never>;
      readonly modelsFailed?: boolean;
    };
  };
  const emptyDefaultAccount: ToolbarAccount | null = null;
  const toolbarStore = createStore<ToolbarMockState>((set, get) => {
    const replaceStatePreservingCatalog = (
      state: ToolbarMockState,
      patch: Partial<
        Pick<ToolbarMockState, "accountChosen" | "defaultAccount">
      >,
    ): void => {
      const catalogDescriptor = Object.getOwnPropertyDescriptor(
        state,
        "catalog",
      );
      const selectionDescriptor = Object.getOwnPropertyDescriptor(
        state,
        "selection",
      );
      const nextState: ToolbarMockState = { ...state, ...patch };
      for (const [key, descriptor] of [
        ["catalog", catalogDescriptor],
        ["selection", selectionDescriptor],
      ] as const) {
        if (
          descriptor !== undefined &&
          (typeof descriptor.get === "function" ||
            typeof descriptor.set === "function")
        ) {
          Object.defineProperty(nextState, key, descriptor);
        }
      }
      set(nextState, true);
    };

    return {
      accountChosen: false,
      defaultAccount: emptyDefaultAccount,
      setAccountChosen: (chosen: boolean) => {
        replaceStatePreservingCatalog(get(), { accountChosen: chosen });
      },
      setDefaultAccount: (
        account: {
          readonly harnessId: string;
          readonly profileId: string;
        } | null,
      ) => {
        replaceStatePreservingCatalog(get(), { defaultAccount: account });
      },
      ultracode: false,
      selectedModel: null,
      selection: {
        get harnessId() {
          return testState.displayedHarness;
        },
        get modelSlug() {
          return testState.modelSlug;
        },
        get profileId() {
          const state = get();
          const rawSelection = state.values.selection;
          const account = state.defaultAccount;
          return !state.accountChosen &&
            account !== null &&
            rawSelection.profileId === null &&
            rawSelection.harnessId === account.harnessId &&
            testState.displayedHarness === account.harnessId
            ? account.profileId
            : rawSelection.profileId;
        },
      },
      get catalog() {
        return testState.catalogHostId === null
          ? {
              hostId: null,
              harnesses: undefined,
              modelsHarnessId: testState.displayedHarness,
              modelsProfileId: null,
              models: [],
              modelsLoaded: false,
              modelsFailed: false,
            }
          : {
              hostId: testState.catalogHostId,
              harnesses: [],
              modelsHarnessId: testState.displayedHarness,
              modelsProfileId: null,
              models: [],
              modelsLoaded: true,
              modelsFailed: false,
            };
      },
      // The raw pick; `selection` above is what this host's catalog shows.
      values: {
        ultracode: false,
        selection: {
          get harnessId() {
            return testState.pickHarness;
          },
          get modelSlug() {
            return testState.pickModel;
          },
          get profileId() {
            return testState.pickProfileId;
          },
        },
        permission: "supervised",
        reasoning: "high",
        serviceTier: "",
      },
      permission: "supervised",
      reasoning: "medium",
      serviceTier: "",
      agentMode: "regular",
    };
  });
  testState.toolbarStore = {
    setState: toolbarStore.setState,
    setAccountChosen: (chosen) =>
      toolbarStore.getState().setAccountChosen(chosen),
    setDefaultAccount: (account) =>
      toolbarStore.getState().setDefaultAccount(account),
    rawSelection: () => toolbarStore.getState().values.selection,
    shownSelection: () => toolbarStore.getState().selection,
  };
  return { useComposerToolbarStore: () => toolbarStore };
});

vi.mock(
  "@/hooks/providers/use-providers-list-query",
  async (importOriginal) => {
    const React = await import("react");
    return {
      ...(await importOriginal<
        typeof import("@/hooks/providers/use-providers-list-query")
      >()),
      // Subscribed, as the query is: `answerProviders` re-renders its readers.
      useProvidersListForClient: () => {
        const providers = React.useSyncExternalStore(
          (listener) => {
            testState.providerListeners.add(listener);
            return () => {
              testState.providerListeners.delete(listener);
            };
          },
          () => testState.providers,
        );
        return {
          data:
            providers === undefined
              ? undefined
              : { providers, removedProfiles: testState.removedProfiles },
          isError: false,
          dataUpdatedAt: 1,
        };
      },
    };
  },
);

/** The new host's `providers.list` answers again. */
function answerProviders(
  providers: NonNullable<(typeof testState)["providers"]>,
): void {
  testState.providers = providers;
  for (const listener of testState.providerListeners) listener();
}

function modelOption(
  harnessId: ModelOption["harnessId"],
  slug: string,
): ModelOption {
  return {
    harnessId,
    slug,
    label: slug,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [
      { id: "low", label: "Low", description: null },
      { id: "high", label: "High", description: null },
    ],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata: {},
  };
}

vi.mock("@/hooks/harnesses/use-gui-harness-catalog", async (importOriginal) => {
  const React = await import("react");
  const actual =
    await importOriginal<
      typeof import("@/hooks/harnesses/use-gui-harness-catalog")
    >();
  return {
    ...actual,
    useGuiHarnessModelsQueryForClient: (
      client: Parameters<typeof actual.useGuiHarnessModelsQueryForClient>[0],
      harnessId: Parameters<typeof actual.useGuiHarnessModelsQueryForClient>[1],
      workingDirectory: Parameters<
        typeof actual.useGuiHarnessModelsQueryForClient
      >[2],
      activity: Parameters<typeof actual.useGuiHarnessModelsQueryForClient>[3],
    ) => {
      const query = actual.useGuiHarnessModelsQueryForClient(
        client,
        harnessId,
        workingDirectory,
        { ...activity, enabled: false, subscribed: false },
      );
      if (activity.profileId === null) {
        testState.currentHarnessModelClientBound = client !== null;
        if (testState.trackHarnessModelClient) {
          testState.harnessModelClientBindings.push(client !== null);
        }
      } else if (testState.namedModelFetching) {
        testState.namedModelFetchingRenders += 1;
      }
      const models = React.useSyncExternalStore(
        (listener) => {
          testState.modelListeners.add(listener);
          return () => testState.modelListeners.delete(listener);
        },
        () => {
          if (!testState.modelCatalogEnabled) return undefined;
          return activity.profileId === null
            ? testState.harnessModels
            : testState.namedModels;
        },
      );
      const isFetching = React.useSyncExternalStore(
        (listener) => {
          testState.modelListeners.add(listener);
          return () => testState.modelListeners.delete(listener);
        },
        () => activity.profileId !== null && testState.namedModelFetching,
      );
      const refetch: typeof query.refetch = (..._args) => {
        testState.modelRefetchProfiles.push(activity.profileId);
        if (activity.profileId === null) {
          if (!testState.currentHarnessModelClientBound) {
            testState.refusedHarnessModelRefetches += 1;
            testState.harnessModels = [];
          } else {
            testState.harnessModels = [modelOption("codex", "sandbox-default")];
          }
        }
        const notifyModelListeners = () => {
          for (const listener of testState.modelListeners) listener();
        };
        const result = () =>
          ({
            ...query,
            data: {
              harnessId,
              models:
                activity.profileId === null
                  ? testState.harnessModels
                  : testState.namedModels,
            },
            error: null,
            isError: false,
            isPending: false,
            isSuccess: true,
            isLoading: false,
            isInitialLoading: false,
            isLoadingError: false,
            isPlaceholderData: false,
            isRefetching: false,
            isRefetchError: false,
            isFetching: false,
            status: "success",
            fetchStatus: "idle",
          }) as const;
        if (
          activity.profileId !== null &&
          testState.namedModelRefetchGate !== null
        ) {
          testState.namedModelFetching = true;
          notifyModelListeners();
          return testState.namedModelRefetchGate.then(() => {
            testState.namedModelFetching = false;
            testState.namedModelRefetchGate = null;
            notifyModelListeners();
            return result();
          });
        }
        notifyModelListeners();
        return Promise.resolve(result());
      };
      const settled = testState.modelCatalogEnabled;
      return {
        ...query,
        entryHash: query.entryHash,
        data: settled ? { harnessId, models: models ?? [] } : undefined,
        error: null,
        isError: false,
        isPending: !settled,
        isSuccess: settled,
        isLoading: false,
        isInitialLoading: false,
        isLoadingError: false,
        isRefetching: false,
        isRefetchError: false,
        isFetching,
        status: settled ? "success" : "pending",
        fetchStatus: isFetching ? "fetching" : "idle",
        refetch,
      };
    },
  };
});

// Legacy cases supply gate answers; the held-auth cases run the real staged
// gate against the auth-query boundary to exercise the Send continuation.
// The local sign-in line reads the host picker's options for the run's
// host, including the name shown by its picker.
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({
    hosts: [
      hostScopeOptionFixture({
        hostId: "host-test",
        name: "Workstation",
        isLocalMachine: true,
      }),
    ],
  });
  return { useHostOptions: () => options };
});
vi.mock(
  "@/lib/commands/active-model-picker-registry",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/commands/active-model-picker-registry")
    >()),
    openActiveModelPickerForHarness: testState.openModelPicker,
  }),
);

vi.mock("@/components/home/hooks/use-landing-composer-actions", () => ({
  useLandingComposerActions: (target: {
    readonly resolvedHostId: string | null;
  }) => {
    testState.actionTargetHostIds.push(target.resolvedHostId);
    return {
      resolveOwnerForCreate: testState.resolveOwnerForCreate,
      admitIntroDraft: () => null,
      // The press reserves the task's ids before the submit, as the real one does.
      beginTask: () => true,
      submit: (args: LandingComposerSubmitArgs) => {
        const refusal: unknown = testState.submit(args);
        // The real submit tells `settled` once its create went out.
        if (refusal === null) args.settled?.(true);
        return refusal;
      },
      startTaskOnStagedSandbox: testState.startTask,
      placementAdmitsTask: () => testState.placementAdmits,
      // Mirror the create mutation so `actions.isPending` reaches the submit
      // gate.
      isPending: testState.createPending,
    };
  },
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
  useRunnerHost: () => ({
    signInUrl: "https://billing.test",
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths: readonly string[]) =>
        Promise.resolve(paths),
    },
  }),
}));

vi.mock("@/hooks/composer/use-landing-composer-paste", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/hooks/composer/use-landing-composer-paste")
    >();
  return {
    ...actual,
    useLandingComposerPaste: (params: { readonly disabled: boolean }) => {
      testState.pasteDisabled = params.disabled;
      // Mirror image ingestion so in-place paste gates submission.
      const runPendingImageJob = (
        job: (signal: AbortSignal) => Promise<void>,
      ) => {
        testState.ingesting = true;
        const controller = new AbortController();
        void job(controller.signal).finally(() => {
          testState.ingesting = false;
        });
      };
      testState.runPendingImageJob = runPendingImageJob;
      return {
        onPaste: vi.fn(),
        onDrop: vi.fn(),
        onDragOver: vi.fn(),
        onDragEnter: vi.fn(),
        onDragLeave: vi.fn(),
        attachImageFiles: vi.fn(),
        runPendingImageJob,
        isDraggingFiles: false,
        dragOverlayVariant: null,
        isIngestingImages: testState.ingesting,
        isResolvingFilePaths: testState.resolvingPaths,
      };
    },
  };
});

vi.mock("@/hooks/workspace/use-resolved-workspace-folders-query", () => ({
  useResolvedWorkspaceFolders: () => ({ folders: [], isLoading: false }),
}));

vi.mock("@/components/epic-canvas/renderers/opening-chat-view", () => ({
  OpeningChatView: (props: { readonly status: ReactNode }) => props.status,
}));
vi.mock("@/lib/composer/workspace-composer-availability", () => ({
  deriveFolderlessAllowedWorkspaceAvailability: () => ({
    disabledHint: null,
  }),
  workspaceComposerCanStart: () => testState.workspaceReady,
}));

vi.mock("@/components/home/composer/surface-activity-hooks", () => ({
  useListActivity: (active: boolean) => ({
    enabled: active,
    subscribed: active,
  }),
  useSurfaceActivity: () => true,
}));
vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
vi.mock("@/hooks/composer/use-workspace-mention-roots", () => ({
  useLandingComposerMentionRoots: () => [],
  useLandingRunWorkingDirectory: () => null,
}));
vi.mock("@/hooks/providers/use-provider-pack-gate", () => ({
  // The app-wide host's gate: a composer pinned to another machine must not
  // read it.
  useProviderPackGate: () => {
    testState.defaultHostPackGateReads += 1;
    return { blocked: false, hint: null, preparing: null };
  },
  useProviderPackGateForClient: (client: unknown, harnessId: string | null) => {
    testState.packGateCalls.push({ client, harnessId });
    return {
      blocked: testState.packBlocked,
      hint: testState.packBlocked ? "Preparing Claude Code… 40%" : null,
      preparing: null,
    };
  },
}));

vi.mock("@/components/chat/composer/use-profile-eligibility-gate", () => ({
  useProfileEligibilityGate: () => ({
    disabled: testState.profileDisabled,
    profileLabel: null,
    enablePending: false,
    enableProfile: vi.fn(),
  }),
}));

// The banner's own copy and sign-in flow are held by its own suite; here it is
// the marker that the landing composer put it above the send.
vi.mock("@/components/chat/composer/provider-reauth-banner", () => ({
  ProviderReauthBanner: (props: {
    readonly providerId: string;
    readonly reason: string;
  }) => (
    <div data-testid="reauth-banner">
      {props.providerId}:{props.reason}
    </div>
  ),
}));

vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationPreparing: null,
  }),
}));
vi.mock("@/hooks/composer/use-landing-image-fetcher", () => ({
  useLandingImageFetcher: () => vi.fn(),
}));
vi.mock("@/hooks/host/use-composer-placement", () => ({
  useComposerPlacement: (overrideHostId: string | null) => {
    testState.placementInputs.push(overrideHostId);
    const resolvedHostId = overrideHostId ?? testState.placementHostId;
    return {
      pin: {
        selection: null,
        setSelection: () => undefined,
        resolvedHostId: testState.placementHostId,
        readResolvedHostId: () => testState.placementHostId,
        isPinned: false,
        latchOnFirstUse: () => undefined,
      },
      target: {
        resolvedHostId,
        client: PLACEMENT_CLIENT,
        hostLabel: "Local",
        isPinned: false,
        namedHostDead: testState.placementHostDead,
      },
      submitTarget: {
        resolvedHostId,
        client: PLACEMENT_CLIENT,
        hostLabel: "Local",
        isPinned: false,
        namedHostDead: testState.placementHostDead,
      },
      hostLabelFor: () => "Local",
    };
  },
}));

// The staged sandbox's send reads the account and the catalogue; this suite
// has no auth runtime.
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null, refetch: testState.refetchAuthUser }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-catalogue-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-catalogue-query")
    >()),
    useSandboxCatalogue: () => ({
      data: testState.catalogue,
      isFetching: testState.catalogueFetching,
      isError: false,
      refetch: testState.refetchCatalogue,
    }),
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-defaults", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-defaults")
  >()),
  useSandboxDefaultsLookup: () => () => null,
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: vi.fn() }),
}));
// The setup line prices a resting sandbox from the account's list.
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (original) => ({
  ...(await original<
    typeof import("@/hooks/sandboxes/use-sandbox-list-query")
  >()),
  useSandboxList: () => ({ data: undefined }),
}));

vi.mock(
  "@/hooks/host/use-composer-surface-host-pin",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/host/use-composer-surface-host-pin")
    >()),
    useComposerSurfaceHostKey: () => "landing:window-test",
  }),
);

vi.mock("@/lib/host", async () => ({
  HostDirectoryService: (await import("@/lib/host/host-directory-service"))
    .HostDirectoryService,
  useHostBinding: () => null,
  useHostClient: () => null,
  // The staged send's terminal launcher reads the new host's row.
  useHostDirectory: () => ({
    findById: () => null,
    onChange: () => ({ dispose: () => undefined }),
  }),
  // The SPINE, a separate export.
  useHostRuntimeClient: () => null,
}));
vi.mock(
  "@/components/chat/composer/use-profile-rate-limit-switch-prompt",
  () => ({
    useProfileRateLimitSwitchPrompt: () => ({
      kind: "hidden",
      dismiss: vi.fn(),
    }),
  }),
);
vi.mock("@/hooks/providers/use-refresh-providers-list-on-turn", () => ({
  useRefreshProvidersListOnTurn: () => undefined,
}));

let signedInBinding: HostRuntimeBinding<HostRpcRegistry> | null = null;

// Provide a Query client for host RPCs and the signed-in binding when the case
// has one.
function render(ui: ReactElement): RenderResult {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const binding = signedInBinding;
  return renderComponent(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        {binding === null ? (
          children
        ) : (
          <HostRuntimeContext.Provider value={binding}>
            {children}
          </HostRuntimeContext.Provider>
        )}
      </QueryClientProvider>
    ),
  });
}

/**
 * Signs this window in as `user-a` on a real `AuthService`, with its account
 * stores bound to that account, as the app is before a person can press Send.
 * A staged handoff resubmits, and Send Again retries, only under the sign-in
 * that pressed Send, so a case that reaches either needs it. Undone when the
 * case finishes.
 */
async function signInWindow(): Promise<void> {
  const previousAuth = useAuthStore.getState();
  const previousTarget = boundAccountPreferences();
  const signIn = await createRealSignInBinding();
  onTestFinished(() => {
    signedInBinding = null;
    signIn.dispose();
    vi.unstubAllGlobals();
    bindAccountPreferences(previousTarget);
    useAuthStore.setState(previousAuth, true);
  });
  bindAccountPreferences({
    accountId: "user-a",
    legacyEmail: "user-a@example.com",
  });
  signedInBinding = signIn.binding;
}

/**
 * The Start page's first edit creates its draft under the pending id, as the
 * real store does, and that draft is open: a staged handoff prepares and
 * resubmits only a draft that is still open.
 */
function openPendingDraft(): void {
  const createDraftWithId = vi.mocked(
    useLandingDraftStore.getState().createDraftWithId,
  );
  createDraftWithId.mockImplementationOnce((id) => id);
  landingDrafts.drafts = [{ id: "pending-test", closed: false }];
  onTestFinished(() => {
    createDraftWithId.mockReset();
    landingDrafts.drafts = [];
  });
}

/** What a test threw where nothing caught it, such as inside a click handler. */
const uncaughtErrors: unknown[] = [];
function recordUncaughtError(event: ErrorEvent): void {
  uncaughtErrors.push(event.error);
}

/**
 * The durable rows a bound draft's runtime reads and writes. The landing draft
 * store is mocked here, so it never wires the registry: without this source a
 * bound draft has no runtime and the composer refuses its edits.
 */
const boundDraftRows = new Map<string, DraftRuntimeSourceDraft>();

function openBoundDraftRow(draftId: string): void {
  boundDraftRows.set(draftId, {
    content: { type: "doc", content: [{ type: "paragraph" }] },
    selection: null,
  });
}

beforeEach(() => {
  uncaughtErrors.length = 0;
  window.addEventListener("error", recordUncaughtError);
  testState.refetchAuthUser.mockResolvedValue({ data: null, isError: false });
  draftRuntimeRegistry.configure({
    read: (draftId) => boundDraftRows.get(draftId) ?? null,
    write: (draftId, content, selection) => {
      boundDraftRows.set(draftId, { content, selection });
    },
    writeSelection: (draftId, selection) => {
      const row = boundDraftRows.get(draftId);
      if (row !== undefined) boundDraftRows.set(draftId, { ...row, selection });
    },
  });
});

afterEach(() => {
  cleanup();
  draftRuntimeRegistry.resetForTesting();
  boundDraftRows.clear();
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  testState.startTask.mockClear();
  testState.placementAdmits = true;
  testState.toolbarStore?.setDefaultAccount(null);
  testState.toolbarStore?.setAccountChosen(false);
  testState.toolbarStore?.setState({ reasoning: "medium" });
  testState.pickHarness = "codex";
  testState.pickModel = "gpt-6.1-sol";
  testState.pickProfileId = null;
  testState.removedProfiles = [];
  testState.packGateCalls = [];
  testState.defaultHostPackGateReads = 0;
  testState.namedDraftHostId = null;
  testState.placementHostId = "host-test";
  testState.placementHostDead = false;
  testState.placementInputs = [];
  testState.useRealSendControl = false;
  testState.actionTargetHostIds = [];
  testState.submit.mockReset();
  testState.resolveOwnerForCreate.mockReset();
  testState.resolveOwnerForCreate.mockImplementation((owner) => owner);
  testState.bodySubmit = null;
  testState.installEditor = null;
  testState.snapshot = null;
  testState.ingesting = false;
  testState.createPending = false;
  testState.pasteDisabled = false;
  testState.resolvingPaths = false;
  testState.runPendingImageJob = null;
  testState.modelSlug = "claude-sonnet";
  testState.displayedHarness = "claude";
  testState.catalogHostId = null;
  testState.providers = undefined;
  testState.modelCatalogEnabled = false;
  testState.namedModels = [];
  testState.harnessModels = [];
  testState.modelRefetchProfiles.length = 0;
  testState.namedModelFetching = false;
  testState.namedModelFetchingRenders = 0;
  testState.namedModelRefetchGate = null;
  testState.trackHarnessModelClient = false;
  testState.harnessModelClientBindings.length = 0;
  testState.currentHarnessModelClientBound = false;
  testState.refusedHarnessModelRefetches = 0;
  testState.workspaceReady = true;
  testState.profileDisabled = false;
  testState.packBlocked = false;
  testState.toolbarStore?.setState({ checkingNewBot: false });
  testState.editorContent = null;
  testState.editContent = null;
  testState.refetchAuthUser.mockReset();
  testState.catalogue = { providers: [] };
  testState.catalogueFetching = false;
  testState.refetchCatalogue.mockClear();
  testState.openModelPicker.mockClear();
  testState.clearEditor.mockClear();
  vi.mocked(useLandingDraftStore.getState().setDraftContent).mockClear();
  window.removeEventListener("error", recordUncaughtError);
  expect(uncaughtErrors).toEqual([]);
});

const SHAPE = {
  os: "linux",
  cpus: 2,
  memoryMb: 4096,
  diskMb: null,
  region: "us-east",
  idleMinutes: 30,
  destroyAfterRestingMinutes: null,
} as const;

const NEW_STAGE: StagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "personal" },
  shape: SHAPE,
  name: "",
  wakeString: null,
};

const TEAM_A_OWNER: LandingOwnerTeam = { teamId: "team-a", slug: "acme" };
const TEAM_B_OWNER: LandingOwnerTeam = { teamId: "team-b", slug: "other" };

const TEAM_STAGE: StagedSandboxTarget = {
  ...NEW_STAGE,
  configuration: { kind: "team", teamId: "team-a", teamName: "Acme" },
};

const EXISTING_RESUME: StagedSandboxTarget = {
  kind: "existing",
  hostId: "host-test",
  sandboxId: "sbx-build",
  name: "build-box",
  configuration: { kind: "personal" },
  verb: "resume",
};

const EXISTING_START: StagedSandboxTarget = {
  ...EXISTING_RESUME,
  verb: "start",
};

const CHIP_HOST = hostScopeOptionFixture({
  hostId: "host-test",
  name: "Workstation",
  isLocalMachine: true,
});
const CHIP_HOSTS = [CHIP_HOST];

/** The real staging label and host trigger beside this composer's Send. */
function StagedHostChip(): ReactElement {
  const staging = useSandboxStaging({
    surface: {
      surfaceKey: "landing:window-test",
      task: null,
      stageAction: null,
    },
    memoryHostId: "host-test",
    hosts: CHIP_HOSTS,
  });
  return (
    <HostSwitcher
      hosts={CHIP_HOSTS}
      selected={CHIP_HOST}
      onSelect={() => undefined}
      action={null}
      surface="inline"
      intent="pin"
      consequence={null}
      refusalByHostId={new Map()}
      inertExceptHostId={null}
      disabled={false}
      isLoading={false}
      listsFailed={false}
      accountHasHost={false}
      onRetryLists={() => undefined}
      updateViewForHost={null}
      composer={staging?.composer ?? null}
      environmentLabelForHost={null}
    />
  );
}

function landingComposer(): ReactElement {
  return landingComposerForDraft(null);
}

function landingComposerForDraft(draftId: string | null): ReactElement {
  return (
    <LandingComposer
      draftId={draftId}
      pendingCreateId="pending-test"
      initialSettings={null}
      workspaceControls={() => <StagedHostChip />}
    />
  );
}

/** Types a draft and presses Send, as the person does. */
/** Lists team-a among the teams the person can share with, until the case ends. */
function shareTeamA(): void {
  const previous = useAuthStore.getState().shareableTeams;
  useAuthStore.setState({
    shareableTeams: [{ teamId: "team-a", slug: "acme", avatarUrl: null }],
  });
  onTestFinished(() => {
    useAuthStore.setState({ shareableTeams: previous });
  });
}

async function sendFromComposer(): Promise<{
  view: RenderResult;
  rerender: () => void;
}> {
  return sendFromComposerWithSetup(null);
}

async function sendFromComposerWithSetup(
  beforeSend: (() => void) | null,
): Promise<{
  view: RenderResult;
  rerender: () => void;
}> {
  const view = render(landingComposer());
  const installEditor = testState.installEditor;
  if (installEditor === null) throw new Error("expected ComposerBody seam");
  installEditor();
  const snapshot = testState.snapshot;
  if (snapshot === null) throw new Error("expected snapshot seam");
  snapshot();
  view.rerender(landingComposer());
  if (beforeSend !== null) act(beforeSend);
  await userEvent.click(screen.getByRole("button", { name: "Submit landing" }));
  return { view, rerender: () => view.rerender(landingComposer()) };
}

function onlyPendingSend() {
  const sends = Object.values(usePendingSandboxSendStore.getState().sends);
  expect(sends).toHaveLength(1);
  return sends[0];
}

/** The stage the one pending send runs its create under. */
function onlyPendingStage() {
  const stages = Object.entries(useStagedSandboxStore.getState().bySurface);
  expect(stages.map(([key]) => key)).toEqual([
    pendingSendSurfaceKey(onlyPendingSend().id),
  ]);
  return stages[0][1];
}

function WindowHostLatches(props: {
  readonly startPageAwaitingHost: boolean;
  readonly hasBeenDefaultHostReady: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const base = useHostReadinessController();
  return (
    <HostReadinessControllerContext.Provider
      value={{
        ...base,
        startPageAwaitingHost: props.startPageAwaitingHost,
        hasBeenDefaultHostReady: props.hasBeenDefaultHostReady,
      }}
    >
      {props.children}
    </HostReadinessControllerContext.Provider>
  );
}

describe("LandingComposer direct submit gate", () => {
  describe("a Start page opened before the host was ever ready", () => {
    function renderWithLatches(hasBeenDefaultHostReady: boolean): void {
      testState.useRealSendControl = true;
      render(
        <WindowHostLatches
          startPageAwaitingHost={!hasBeenDefaultHostReady}
          hasBeenDefaultHostReady={hasBeenDefaultHostReady}
        >
          {landingComposerForDraft(null)}
        </WindowHostLatches>,
      );
      const installEditor = testState.installEditor;
      if (installEditor === null) throw new Error("expected ComposerBody seam");
      installEditor();
      const snapshot = testState.snapshot;
      if (snapshot === null) throw new Error("expected snapshot seam");
      act(() => {
        snapshot();
      });
    }

    it("holds Send with the starting hint and sends nothing on Send or Enter", () => {
      renderWithLatches(false);

      const send = screen.getByRole("button", { name: "Send" });
      expect(send.getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByTestId("send-hint").textContent).toBe(
        HOST_PROGRESS_IDLE_HEADING,
      );

      expect(screen.getByRole("status").textContent).toBe("");
      const enterSubmit = testState.bodySubmit;
      if (enterSubmit === null) throw new Error("expected ComposerBody seam");
      act(() => {
        enterSubmit();
        enterSubmit();
      });

      expect(
        screen.getAllByRole("status").map((node) => node.textContent),
      ).toEqual([HOST_PROGRESS_IDLE_HEADING]);
      fireEvent.click(send);
      expect(screen.getByRole("status").textContent).toBe(
        HOST_PROGRESS_IDLE_HEADING,
      );
      expect(testState.submit).not.toHaveBeenCalled();
      expect(testState.clearEditor).not.toHaveBeenCalled();
    });

    it("uses the sandbox setup hint after a failed start", () => {
      const stages = useStagedSandboxStore.getState();
      stages.stage("landing:window-test", NEW_STAGE);
      stages.report("landing:window-test", {
        phase: "creating",
        draftStart: true,
        clientRequestId: "first-start",
        failure: { kind: "unavailable" },
      });
      renderWithLatches(true);
      const enterSubmit = testState.bodySubmit;
      if (enterSubmit === null) throw new Error("expected ComposerBody seam");
      act(() => {
        enterSubmit();
      });
      expect(screen.getByRole("status").textContent).toBe(
        "Check the sandbox setup to continue.",
      );
      expect(testState.submit).not.toHaveBeenCalled();
    });

    it("explains a missing model on Enter before a task can start", () => {
      testState.modelSlug = "";
      renderWithLatches(true);
      const enterSubmit = testState.bodySubmit;
      if (enterSubmit === null) throw new Error("expected ComposerBody seam");
      act(() => {
        enterSubmit();
      });

      expect(screen.getByRole("status").textContent).toBe("Loading models…");
      expect(testState.submit).not.toHaveBeenCalled();
      expect(testState.clearEditor).not.toHaveBeenCalled();
    });

    it("releases Send once the host has been ready", () => {
      renderWithLatches(true);

      expect(
        screen
          .getByRole("button", { name: "Send" })
          .getAttribute("aria-disabled"),
      ).toBeNull();
      expect(screen.getByTestId("send-hint").textContent).toBe("");
    });
  });

  it("keeps the real Send on a named landing draft and refuses its offline owner", async () => {
    testState.namedDraftHostId = "named-computer";
    testState.placementHostId = "named-computer";
    testState.placementHostDead = true;
    testState.useRealSendControl = true;
    testState.submit.mockReturnValueOnce({
      message:
        "Workstation is offline. Start this from another device, or try again once it's back.",
    });
    testState.submit.mockReturnValue(null);
    openBoundDraftRow("named-draft");

    const view = render(landingComposerForDraft("named-draft"));
    const installEditor = testState.installEditor;
    if (installEditor === null) throw new Error("expected ComposerBody seam");
    installEditor();
    const snapshot = testState.snapshot;
    if (snapshot === null) throw new Error("expected snapshot seam");
    snapshot();
    view.rerender(landingComposerForDraft("named-draft"));

    const send = screen.getByRole("button", { name: "Send" });
    expect(send.matches(":disabled")).toBe(false);
    await userEvent.click(send);

    expect(testState.submit).toHaveBeenCalledOnce();
    expect(testState.actionTargetHostIds.at(-1)).toBe("named-computer");
    expect(testState.placementInputs).toContain("named-computer");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Workstation is offline.",
    );

    testState.placementHostDead = false;
    view.rerender(landingComposerForDraft("named-draft"));
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(testState.submit).toHaveBeenCalledTimes(2);
    expect(testState.actionTargetHostIds.at(-1)).toBe("named-computer");
    expect(testState.placementInputs).toContain("named-computer");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("starts staged preflight while owner resolution is pending, then refuses a superseded owner", async () => {
    testState.displayedHarness = "codex";
    testState.modelSlug = "gpt-6.1-sol";
    const ownerResolution = Promise.withResolvers<LandingOwnerTeam | null>();
    testState.resolveOwnerForCreate.mockReturnValue(ownerResolution.promise);
    useStagedSandboxStore.getState().stage("landing:window-test", NEW_STAGE);

    await sendFromComposer();
    expect(testState.resolveOwnerForCreate).toHaveBeenCalledOnce();
    expect(testState.refetchAuthUser).toHaveBeenCalledOnce();
    expect(testState.startTask).not.toHaveBeenCalled();

    await act(async () => {
      ownerResolution.reject(new SupersededAuthEraError());
      await ownerResolution.promise.catch(() => undefined);
    });

    expect(testState.refetchAuthUser).toHaveBeenCalledOnce();
    expect(testState.startTask).not.toHaveBeenCalled();
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(readStagedSandbox("landing:window-test")?.phase).toBe("staged");
  });

  it("starts a staged task for the owner its computer had at Send", async () => {
    testState.displayedHarness = "codex";
    testState.modelSlug = "gpt-6.1-sol";
    const hostId = testState.placementHostId;
    onTestFinished(() => resetHostDirectoryRows());
    installHostDirectoryRows([sandboxHostEntry(hostId, null)]);
    const owner = readHostOwner(hostId);
    const checked =
      Promise.withResolvers<
        Pick<QueryObserverResult<AuthenticatedUser | null>, "data" | "isError">
      >();
    testState.refetchAuthUser.mockReturnValue(checked.promise);
    useStagedSandboxStore.getState().stage("landing:window-test", NEW_STAGE);
    await sendFromComposer();
    installHostDirectoryRows([
      sandboxHostEntry(hostId, { id: "team-1", name: "Team" }),
    ]);
    await act(async () => {
      checked.resolve({ data: null, isError: false });
      await checked.promise;
    });
    await waitFor(() => expect(testState.startTask).toHaveBeenCalledOnce());
    expect(testState.startTask.mock.calls[0][0].pressedHost?.()).toEqual({
      hostId,
      owner,
    });
  });

  it("keeps the payer shown at Send across the landing account refresh", async () => {
    testState.displayedHarness = "codex";
    testState.modelSlug = "gpt-6.1-sol";
    await signInWindow();
    chooseAcme();
    const checked =
      Promise.withResolvers<
        Pick<QueryObserverResult<AuthenticatedUser | null>, "data" | "isError">
      >();
    testState.refetchAuthUser.mockReturnValue(checked.promise);
    useStagedSandboxStore.getState().stage("landing:window-test", NEW_STAGE);
    await sendFromComposer();
    expect(testState.refetchAuthUser).toHaveBeenCalledOnce();
    act(() => {
      useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    });
    await act(async () => {
      checked.resolve({ data: null, isError: false });
      await checked.promise;
    });
    await waitFor(() => expect(testState.startTask).toHaveBeenCalledOnce());
    const send = onlyPendingSend();
    act(() => usePendingSandboxSendStore.getState().confirmEpic(send.id));
    await act(async () =>
      expectAcmeCreate(pendingSendSurfaceKey(send.id), send.epicId),
    );
  });

  it("starts staged owner and balance refresh together, then creates the task under the sandbox's team", async () => {
    testState.displayedHarness = "codex";
    testState.modelSlug = "gpt-6.1-sol";
    const ownerResolution = Promise.withResolvers<LandingOwnerTeam | null>();
    const refreshed =
      Promise.withResolvers<
        Pick<QueryObserverResult<AuthenticatedUser | null>, "data" | "isError">
      >();
    const funded = userWith(
      userSubscription({
        totalPlanCredits: 10,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [],
    );
    testState.resolveOwnerForCreate
      .mockImplementationOnce(() => ownerResolution.promise)
      .mockImplementation(() => TEAM_B_OWNER);
    testState.refetchAuthUser.mockReturnValue(refreshed.promise);
    shareTeamA();
    useStagedSandboxStore.getState().stage("landing:window-test", TEAM_STAGE);

    await sendFromComposer();
    expect(testState.resolveOwnerForCreate).toHaveBeenCalledOnce();
    expect(testState.refetchAuthUser).toHaveBeenCalledOnce();
    expect(testState.startTask).not.toHaveBeenCalled();

    await act(async () => {
      ownerResolution.resolve(TEAM_A_OWNER);
      await ownerResolution.promise;
    });
    expect(testState.startTask).not.toHaveBeenCalled();

    await act(async () => {
      refreshed.resolve({ data: funded, isError: false });
      await refreshed.promise;
    });
    await waitFor(() => expect(testState.startTask).toHaveBeenCalledOnce());

    expect(testState.resolveOwnerForCreate).toHaveBeenCalledOnce();
    expect(testState.startTask.mock.calls[0]?.[0].owner).toEqual(TEAM_A_OWNER);
  });

  it.each(["draft", "agent"] as const)(
    "keeps a changed %s after a held auth refresh, until another Send",
    async (change) => {
      testState.displayedHarness = "codex";
      testState.modelSlug = "gpt-6.1-sol";
      const refreshed =
        Promise.withResolvers<
          Pick<
            QueryObserverResult<AuthenticatedUser | null>,
            "data" | "isError"
          >
        >();
      testState.refetchAuthUser.mockReturnValue(refreshed.promise);
      const funded = userWith(
        userSubscription({
          totalPlanCredits: 10,
          consumedFromPlan: 0,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 0,
        }),
        [],
      );
      useStagedSandboxStore.getState().stage("landing:window-test", NEW_STAGE);
      const { rerender } = await sendFromComposer();
      expect(testState.refetchAuthUser).toHaveBeenCalledOnce();
      const replacement: JsonContent = {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "draft B" }] },
        ],
      };
      act(() => {
        if (change === "draft") {
          testState.editorContent = replacement;
          testState.editContent?.(replacement, { from: 1, to: 1 });
        } else {
          testState.pickHarness = "claude";
          testState.displayedHarness = "claude";
          testState.modelSlug = "claude-sonnet";
        }
      });
      rerender();
      await act(async () => {
        refreshed.resolve({ data: funded, isError: false });
        await refreshed.promise;
      });
      expect(testState.startTask).not.toHaveBeenCalled();
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      expect(readStagedSandbox("landing:window-test")?.phase).toBe("staged");
      testState.refetchAuthUser.mockResolvedValue({
        data: funded,
        isError: false,
      });
      await userEvent.click(
        screen.getByRole("button", { name: "Submit landing" }),
      );
      await waitFor(() => expect(testState.startTask).toHaveBeenCalledOnce());
      if (change === "draft") expect(onlyPendingSend().text).toBe("draft B");
      else expect(onlyPendingSend().settings.harnessId).toBe("claude");
    },
  );

  it("opens the terminal a resting row's Open terminal staged once its sandbox is awake, not before, and once", () => {
    useLandingPanelStore.getState().resetForTests();
    const store = useStagedSandboxStore.getState();
    store.stage("landing:window-test", {
      kind: "existing",
      hostId: "host-test",
      sandboxId: "sbx-build",
      name: "build-box",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    store.report("landing:window-test", { openTerminal: true });
    const view = render(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    expect(useLandingPanelStore.getState().terminalRequest).toBeNull();

    act(() => {
      useStagedSandboxStore.getState().report("landing:window-test", {
        phase: "handoff",
        createdHostId: "host-test",
      });
    });

    expect(useLandingPanelStore.getState().terminalRequest?.hostId).toBe(
      "host-test",
    );

    // The panel serves it; a composer that remounts mid-handoff asks for none.
    act(() => {
      useLandingPanelStore.getState().clearTerminalRequest();
    });
    expect(readStagedSandbox("landing:window-test")?.phase).toBe("handoff");
    view.unmount();
    render(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    expect(useLandingPanelStore.getState().terminalRequest).toBeNull();
  });

  it("keeps a send's handoff while its draft's page is away, and drops the send when the draft closes", async () => {
    landingDrafts.drafts = [{ id: "draft-open", closed: false }];
    onTestFinished(() => {
      landingDrafts.drafts = [];
    });
    const store = useStagedSandboxStore.getState();
    store.stage("landing:window-test", {
      kind: "existing",
      hostId: "host-test",
      sandboxId: "sbx-build",
      name: "build-box",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    // Sent from the draft; the new host's catalog has not answered yet.
    store.report("landing:window-test", {
      phase: "handoff",
      createdHostId: "host-test",
      ownerId: "draft-open",
      sendTaken: true,
    });
    const view = render(
      <LandingComposer
        draftId="draft-open"
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );

    // Another draft took the page, or the page was evicted.
    view.unmount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(readStagedSandbox("landing:window-test")?.phase).toBe("handoff");

    act(() => {
      landingDrafts.drafts = [{ id: "draft-open", closed: true }];
      for (const listener of landingDrafts.listeners) listener();
    });
    expect(readStagedSandbox("landing:window-test")).toBeNull();
  });

  it("hands the next draft's send to its task while the sandbox the closed draft's terminal started boots", async () => {
    landingDrafts.drafts = [
      { id: "draft-a", closed: false },
      { id: "draft-b", closed: false },
    ];
    onTestFinished(() => {
      landingDrafts.drafts = [];
    });
    const store = useStagedSandboxStore.getState();
    store.stage("landing:window-test", EXISTING_RESUME);
    store.begin("landing:window-test", false, Date.now(), false);
    store.report("landing:window-test", {
      ownerId: "draft-a",
      sendTaken: true,
    });
    const draftA = render(
      <LandingComposer
        draftId="draft-a"
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    draftA.unmount();
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      landingDrafts.drafts = [
        { id: "draft-a", closed: true },
        { id: "draft-b", closed: false },
      ];
      for (const listener of landingDrafts.listeners) listener();
    });
    expect(readStagedSandbox("landing:window-test")).toMatchObject({
      phase: "creating",
      ownerId: null,
      sendTaken: false,
    });

    openBoundDraftRow("draft-b");
    const draftB = (
      <LandingComposer
        draftId="draft-b"
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />
    );
    const view = render(draftB);
    const installEditor = testState.installEditor;
    if (installEditor === null) throw new Error("expected ComposerBody seam");
    installEditor();
    const snapshot = testState.snapshot;
    if (snapshot === null) throw new Error("expected snapshot seam");
    snapshot();
    view.rerender(draftB);
    await userEvent.click(
      screen.getByRole("button", { name: "Submit landing" }),
    );

    // The send takes the stage as it stands, mid-boot, to its task.
    expect(testState.submit).not.toHaveBeenCalled();
    expect(testState.startTask).toHaveBeenCalledTimes(1);
    expect(readStagedSandbox("landing:window-test")).toBeNull();
    expect(onlyPendingStage()).toMatchObject({ phase: "creating" });
  });

  it("holds the saved model on the new task page until fresh lists arrive", async () => {
    testState.toolbarStore?.setState({ checkingNewBot: true });
    await sendFromComposer();
    expect(testState.submit).not.toHaveBeenCalled();
    expect(testState.startTask).not.toHaveBeenCalled();
  });
  it.each([
    ["workspace folder is unresolved", "workspaceReady", false],
    ["selected profile is ineligible", "profileDisabled", true],
    ["provider pack is downloading", "packBlocked", true],
  ] as const)(
    "hands a send to a staged sandbox's task though this host's %s",
    async (_label, gate, value) => {
      testState[gate] = value;
      useStagedSandboxStore.getState().stage("landing:window-test", NEW_STAGE);

      await sendFromComposer();

      expect(testState.submit).not.toHaveBeenCalled();
      expect(testState.startTask).toHaveBeenCalledTimes(1);
      expect(onlyPendingSend()).toMatchObject({
        epicId: "epic-new",
        request: { kind: "chat", parentId: null, placement: null },
        text: "dirty",
      });
    },
  );

  it("hands the send of a person with no model to pick yet to the staged sandbox's task", async () => {
    testState.modelSlug = "";
    testState.pickHarness = "claude";
    testState.pickModel = "";
    useStagedSandboxStore.getState().stage("landing:window-test", NEW_STAGE);

    await sendFromComposer();

    expect(testState.submit).not.toHaveBeenCalled();
    expect(onlyPendingSend().settings).toMatchObject({
      harnessId: "claude",
      model: "",
    });
  });

  it.each([
    ["a new sandbox", NEW_STAGE],
    ["a suspended sandbox", EXISTING_RESUME],
    ["a stopped sandbox", EXISTING_START],
  ] as const)(
    "sends to %s on the displayed Codex model",
    async (_label, target) => {
      testState.displayedHarness = "codex";
      testState.modelSlug = "gpt-6.1-sol";
      testState.toolbarStore?.setState({ reasoning: "high" });
      useStagedSandboxStore.getState().stage("landing:window-test", target);

      await sendFromComposer();

      expect(onlyPendingSend().settings).toEqual({
        ultracode: false,
        harnessId: "codex",
        model: "gpt-6.1-sol",
        permissionMode: "supervised",
        reasoningEffort: "high",
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      });
    },
  );

  it("captures the shown account at staged Send when raw and shown selections differ", async () => {
    expect(testState.toolbarStore?.rawSelection()).toMatchObject({
      harnessId: "codex",
      modelSlug: "gpt-6.1-sol",
    });
    expect(testState.toolbarStore?.shownSelection()).toMatchObject({
      harnessId: "claude",
      modelSlug: "claude-sonnet",
    });
    useStagedSandboxStore.getState().stage("landing:window-test", NEW_STAGE);

    await sendFromComposer();

    expect(onlyPendingSend().settings).toEqual({
      ultracode: false,
      harnessId: "claude",
      model: "claude-sonnet",
      permissionMode: "supervised",
      reasoningEffort: "medium",
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
    });
  });

  it("moves the composer's stage to the send, create key included, and keeps the composer's own empty", async () => {
    useStagedSandboxStore.getState().stage("landing:window-test", NEW_STAGE);
    const clientRequestId = useStagedSandboxStore
      .getState()
      .begin("landing:window-test", false, 1_000, false);

    await sendFromComposer();

    expect(readStagedSandbox("landing:window-test")).toBeNull();
    expect(onlyPendingStage()).toMatchObject({ clientRequestId });
  });

  describe("the local sign-in line under the composer's own surface", () => {
    function renderWithMention(): void {
      render(
        <LandingComposer
          draftId={null}
          pendingCreateId={null}
          initialSettings={null}
          workspaceControls={() => (
            <TerminalAccountFirstMention named runTargetHostId={null} />
          )}
        />,
      );
    }

    beforeEach(() => {
      useTerminalAccountMentionStore.setState({ explained: false });
    });

    it("names the sandbox staged on this composer, in place of this computer", () => {
      useStagedSandboxStore
        .getState()
        .stage("landing:window-test", { ...NEW_STAGE, name: "e2e-sbx-p1" });

      renderWithMention();

      expect(
        screen.getByTestId("terminal-account-first-mention").textContent,
      ).toBe(
        "This local sign-in works on e2e-sbx-p1. Add a profile in Providers to use the account everywhere.",
      );
    });

    it("names this computer when nothing is staged on this composer", () => {
      renderWithMention();

      expect(
        screen.getByTestId("terminal-account-first-mention").textContent,
      ).toBe(
        "This local sign-in works on this computer. Add a profile in Providers to use the account everywhere.",
      );
    });
  });

  describe("a staged send where no host here can take a task", () => {
    // No host at all, or only a resting sandbox: the placement refuses a
    // task, and the stage is the host the send needs.
    it.each([
      { listed: "codex-named", sent: "codex-named" },
      { listed: "work", sent: "work" },
      { listed: "sign-in pending", sent: "codex-named" },
    ])(
      "holds a send with a filled-in account until the sandbox's list is read, which has $listed",
      async ({ listed, sent }) => {
        await signInWindow();
        openPendingDraft();
        testState.placementAdmits = false;
        testState.submit.mockImplementationOnce(
          (args: LandingComposerSubmitArgs) => {
            if (args.settled === null)
              throw new Error("staged resubmit did not provide settlement");
            return null;
          },
        );
        testState.pickHarness = "codex";
        testState.pickModel = "gpt-6.1-sol";
        testState.displayedHarness = "codex";
        testState.modelSlug = "gpt-6.1-sol";
        useStagedSandboxStore
          .getState()
          .stage("landing:window-test", NEW_STAGE);

        await sendFromComposerWithSetup(() => {
          const sourceToolbar = testState.toolbarStore;
          if (sourceToolbar === null) throw new Error("expected toolbar store");
          sourceToolbar.setDefaultAccount({
            harnessId: "codex",
            profileId: "codex-named",
          });
          expect(sourceToolbar.rawSelection().profileId).toBeNull();
          expect(sourceToolbar.shownSelection().profileId).toBe("codex-named");
        });

        // Not refused for a host the stage is about to provide, and no task
        // first: the stage carries the send, and the draft keeps the message.
        expect(screen.queryByRole("alert")).toBeNull();
        expect(testState.startTask).not.toHaveBeenCalled();
        expect(testState.submit).not.toHaveBeenCalled();
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
        expect(readStagedSandbox("landing:window-test")).toMatchObject({
          sendTaken: true,
          ownerId: "pending-test",
          chatLaunch: {
            settings: { harnessId: "codex", profileId: "codex-named" },
          },
        });

        // As the run does before any handoff: it mints the send's request id.
        useStagedSandboxStore
          .getState()
          .begin("landing:window-test", false, Date.now(), false);
        // The destination has no selected default account yet. Phase two must
        // use the staged request captured from the source toolbar.
        testState.toolbarStore?.setDefaultAccount(null);

        const checking = listed === "sign-in pending";
        const scoped = Promise.withResolvers<{
          native: null;
          providers: NonNullable<(typeof testState)["providers"]>;
        }>();
        const request =
          PLACEMENT_CLIENT.requestWithSignalRequiringHostMethodVersion;
        if (checking) {
          recordNegotiatedHostManifest("host-test", {
            "providers.list": { major: 10, minor: 24 },
          });
          request.mockReturnValue(scoped.promise);
          onTestFinished(() => {
            resetNegotiatedManifests();
            request.mockReset();
          });
        }

        // The sandbox is up and the composer's placement is on it: the draft
        // is sent there, through the composer's ordinary submit.
        act(() => {
          testState.catalogHostId = "host-test";
          testState.displayedHarness = "codex";
          testState.modelSlug = "gpt-6.1-sol";
          testState.toolbarStore?.setState({
            catalog: {
              hostId: "host-test",
              harnesses: [
                {
                  id: "codex",
                  enabled: true,
                  available: true,
                  availabilityPending: false,
                  modes: ["gui", "tui"],
                },
                {
                  id: "traycer",
                  enabled: true,
                  available: true,
                  availabilityPending: false,
                  modes: ["gui", "tui"],
                },
              ],
              modelsHarnessId: "codex",
              modelsProfileId: null,
              models: [],
              modelsLoaded: true,
              modelsFailed: false,
            },
          });
          useStagedSandboxStore.getState().report("landing:window-test", {
            phase: "handoff",
            createdHostId: "host-test",
          });
        });

        // Nothing goes out on an account the sandbox has not listed.
        expect(testState.submit).not.toHaveBeenCalled();
        if (checking) {
          const row = signedOutCodex(sent);
          const ready = {
            ...row,
            enabled: true,
            profiles: row.profiles.map((profile) => ({
              ...profile,
              presence: { kind: "admitted" as const, bindingVersion: 1 },
            })),
          };
          act(() =>
            answerProviders([
              {
                ...ready,
                authPending: true,
                profiles: ready.profiles.map((profile) => ({
                  ...profile,
                  auth: { ...profile.auth, status: "unknown" as const },
                })),
              },
            ]),
          );
          expect(testState.submit).not.toHaveBeenCalled();
          await waitFor(() =>
            expect(request).toHaveBeenCalledWith(
              "providers.list",
              expect.objectContaining({ onlyProvider: "codex" }),
              expect.anything(),
              expect.anything(),
            ),
          );
          scoped.resolve({ native: null, providers: [ready] });
        } else {
          act(() => answerProviders([signedOutCodex(listed)]));
        }

        await waitFor(() => expect(testState.submit).toHaveBeenCalledTimes(1));
        expect(testState.submit.mock.calls[0]?.[0]).toMatchObject({
          toolbar: { selection: { harnessId: "codex", profileId: sent } },
        });
        await waitFor(() =>
          expect(readStagedSandbox("landing:window-test")).toBeNull(),
        );
      },
    );

    it("resubmits a send with no account chosen on the sandbox's first usable profile", async () => {
      await signInWindow();
      openPendingDraft();
      testState.placementAdmits = false;
      testState.submit.mockImplementationOnce(
        (args: LandingComposerSubmitArgs) => {
          if (args.settled === null)
            throw new Error("staged resubmit did not provide settlement");
          return null;
        },
      );
      testState.pickHarness = "codex";
      testState.pickModel = "gpt-6.1-sol";
      testState.displayedHarness = "codex";
      testState.modelSlug = "gpt-6.1-sol";
      useStagedSandboxStore.getState().stage("landing:window-test", NEW_STAGE);

      await sendFromComposer();
      expect(
        readStagedSandbox("landing:window-test")?.chatLaunch,
      ).toMatchObject({ accountChosen: false, settings: { profileId: null } });

      // The sandbox is up, with its own Codex login signed out.
      act(() => {
        answerProviders([signedOutCodex("work")]);
        testState.catalogHostId = "host-test";
        testState.toolbarStore?.setState({
          catalog: {
            hostId: "host-test",
            harnesses: [
              {
                id: "codex",
                enabled: true,
                available: true,
                availabilityPending: false,
                modes: ["gui", "tui"],
              },
            ],
            modelsHarnessId: "codex",
            modelsProfileId: null,
            models: [],
            modelsLoaded: true,
            modelsFailed: false,
          },
        });
        useStagedSandboxStore.getState().report("landing:window-test", {
          phase: "handoff",
          createdHostId: "host-test",
        });
      });

      await waitFor(() => expect(testState.submit).toHaveBeenCalledTimes(1));
      expect(testState.submit.mock.calls[0]?.[0]).toMatchObject({
        toolbar: {
          selection: { harnessId: "codex", profileId: "work" },
          accountChosen: false,
          historyOverride: { profileId: null },
        },
      });
      await waitFor(() =>
        expect(readStagedSandbox("landing:window-test")).toBeNull(),
      );
    });

    it("blocks a second Send while the captured chat waits for its sandbox handoff", async () => {
      landingDrafts.drafts = [{ id: "pending-test", closed: false }];
      onTestFinished(() => {
        landingDrafts.drafts = [];
      });
      testState.placementAdmits = false;
      testState.pickHarness = "codex";
      testState.pickModel = "gpt-6.1-sol";
      testState.displayedHarness = "codex";
      testState.modelSlug = "gpt-6.1-sol";
      useStagedSandboxStore.getState().stage("landing:window-test", NEW_STAGE);

      await sendFromComposerWithSetup(() => {
        const sourceToolbar = testState.toolbarStore;
        if (sourceToolbar === null) throw new Error("expected toolbar store");
        sourceToolbar.setDefaultAccount({
          harnessId: "codex",
          profileId: "codex-named",
        });
      });

      const captured = readStagedSandbox("landing:window-test")?.chatLaunch;
      expect(captured?.settings).toMatchObject({
        harnessId: "codex",
        model: "gpt-6.1-sol",
        profileId: "codex-named",
      });
      expect(testState.submit).not.toHaveBeenCalled();

      // The sandbox is awake while the composer still points to the source.
      // A second press cannot submit the source toolbar during the handoff.
      act(() => {
        testState.placementAdmits = true;
        useStagedSandboxStore.getState().report("landing:window-test", {
          phase: "handoff",
          createdHostId: "sandbox-host",
        });
      });
      await waitFor(() =>
        expect(readStagedSandbox("landing:window-test")).toMatchObject({
          phase: "handoff",
          sendTaken: true,
          chatLaunch: captured,
        }),
      );
      const send = screen.getByRole("button", { name: "Submit landing" });
      expect(send).toHaveProperty("disabled", true);
      fireEvent.click(send);

      expect(testState.submit).not.toHaveBeenCalled();
      expect(readStagedSandbox("landing:window-test")?.chatLaunch).toEqual(
        captured,
      );
    });

    it("re-reads empty named and harness catalogs on Send Again and creates with the captured account", async () => {
      await signInWindow();
      openPendingDraft();
      testState.placementAdmits = false;
      testState.submit.mockImplementationOnce(
        (args: LandingComposerSubmitArgs) => {
          if (args.settled === null)
            throw new Error("staged resubmit did not provide settlement");
          return null;
        },
      );
      testState.pickHarness = "codex";
      testState.pickModel = "";
      testState.displayedHarness = "codex";
      testState.modelSlug = "";
      testState.modelCatalogEnabled = true;
      useStagedSandboxStore.getState().stage("landing:window-test", NEW_STAGE);

      await sendFromComposerWithSetup(() => {
        const sourceToolbar = testState.toolbarStore;
        if (sourceToolbar === null) throw new Error("expected toolbar store");
        sourceToolbar.setDefaultAccount({
          harnessId: "codex",
          profileId: "codex-named",
        });
        expect(sourceToolbar.rawSelection().modelSlug).toBe("");
        expect(sourceToolbar.shownSelection().profileId).toBe("codex-named");
      });

      const captured = readStagedSandbox("landing:window-test")?.chatLaunch;
      expect(captured?.settings).toMatchObject({
        harnessId: "codex",
        model: "",
        profileId: "codex-named",
      });
      expect(testState.submit).not.toHaveBeenCalled();

      // As the run does before any handoff: it mints the send's request id.
      useStagedSandboxStore
        .getState()
        .begin("landing:window-test", false, Date.now(), false);
      testState.toolbarStore?.setDefaultAccount(null);
      act(() => {
        answerProviders([signedOutCodex("codex-named")]);
        testState.catalogHostId = "host-test";
        testState.displayedHarness = "codex";
        testState.modelSlug = "";
        testState.toolbarStore?.setState({
          catalog: {
            hostId: "host-test",
            harnesses: [
              {
                id: "codex",
                enabled: true,
                available: true,
                availabilityPending: false,
                modes: ["gui", "tui"],
              },
              {
                id: "traycer",
                enabled: true,
                available: true,
                availabilityPending: false,
                modes: ["gui", "tui"],
              },
            ],
            modelsHarnessId: "codex",
            modelsProfileId: "codex-named",
            models: [],
            modelsLoaded: true,
            modelsFailed: false,
          },
        });
        useStagedSandboxStore.getState().report("landing:window-test", {
          phase: "handoff",
          createdHostId: "host-test",
        });
      });

      await waitFor(() =>
        expect(readStagedSandbox("landing:window-test")?.failure).toEqual({
          kind: "not-sent",
        }),
      );
      expect(testState.modelRefetchProfiles).toEqual([]);
      testState.trackHarnessModelClient = true;
      testState.harnessModelClientBindings.length = 0;
      const namedModelRefetch = Promise.withResolvers<void>();
      testState.namedModelRefetchGate = namedModelRefetch.promise;
      fireEvent.click(screen.getByTestId("sandbox-refusal-send-again"));

      await waitFor(() =>
        expect(testState.namedModelFetchingRenders).toBeGreaterThan(0),
      );
      expect(testState.harnessModelClientBindings.length).toBeGreaterThan(0);
      expect(testState.harnessModelClientBindings).not.toContain(false);
      await act(async () => {
        namedModelRefetch.resolve();
        await namedModelRefetch.promise;
      });

      await waitFor(() => expect(testState.submit).toHaveBeenCalledTimes(1));
      expect(testState.modelRefetchProfiles).toEqual(["codex-named", null]);
      expect(testState.refusedHarnessModelRefetches).toBe(0);
      expect(testState.submit.mock.calls[0]?.[0]).toMatchObject({
        toolbar: {
          selection: {
            harnessId: "codex",
            modelSlug: "sandbox-default",
            profileId: "codex-named",
          },
        },
      });
      await waitFor(() =>
        expect(readStagedSandbox("landing:window-test")).toBeNull(),
      );
    });
  });

  describe("a send to a staged sandbox", () => {
    it.each([
      {
        mismatch: "a team sandbox from another team's computer",
        stage: TEAM_STAGE,
        hostOwner: TEAM_B_OWNER,
        shared: true,
      },
      {
        mismatch: "a team sandbox whose team is not shareable",
        stage: TEAM_STAGE,
        hostOwner: null,
        shared: false,
      },
      {
        mismatch: "a Personal sandbox from a team's computer",
        stage: NEW_STAGE,
        hostOwner: TEAM_B_OWNER,
        shared: true,
      },
    ])(
      "starts the sandbox first, creating no task here, for $mismatch",
      async ({ stage, hostOwner, shared }) => {
        if (shared) shareTeamA();
        testState.resolveOwnerForCreate.mockImplementation(() => hostOwner);
        useStagedSandboxStore.getState().stage("landing:window-test", stage);

        await sendFromComposer();

        expect(testState.startTask).not.toHaveBeenCalled();
        expect(testState.submit).not.toHaveBeenCalled();
        expect(readStagedSandbox("landing:window-test")).toMatchObject({
          sendTaken: true,
        });
      },
    );

    it("creates a team sandbox's task here from the person's own computer, under the team", async () => {
      shareTeamA();
      useStagedSandboxStore.getState().stage("landing:window-test", TEAM_STAGE);

      await sendFromComposer();

      expect(testState.startTask).toHaveBeenCalledOnce();
      expect(testState.startTask.mock.calls[0]?.[0].owner).toEqual(
        TEAM_A_OWNER,
      );
    });

    it("hands the picked agent to the sandbox without checking a provider list in the cloud", async () => {
      useStagedSandboxStore.getState().stage("landing:window-test", NEW_STAGE);

      await sendFromComposer();

      expect(testState.startTask).toHaveBeenCalledOnce();
      expect(testState.submit).not.toHaveBeenCalled();
      expect(
        Object.keys(usePendingSandboxSendStore.getState().sends),
      ).toHaveLength(1);
      expect(readStagedSandbox("landing:window-test")).toBeNull();
    });
  });

  it("reads the pack gate of the composer's own host, never the app-wide one", () => {
    render(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );

    expect(testState.defaultHostPackGateReads).toBe(0);
    expect(testState.packGateCalls.length).toBeGreaterThan(0);
    for (const call of testState.packGateCalls) {
      expect(call.client).toBe(PLACEMENT_CLIENT);
    }
  });

  it("refuses a send while the provider's terminal login is signed out, says why on the send button, and shows the sign-in banner above it", () => {
    testState.providers = [
      {
        ...claudeCodeProvider(null),
        auth: { status: "unauthenticated" },
      },
    ];
    const view = render(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    const installEditor = testState.installEditor;
    if (installEditor === null) throw new Error("expected ComposerBody seam");
    installEditor();
    const snapshot = testState.snapshot;
    if (snapshot === null) throw new Error("expected snapshot seam");
    snapshot();

    fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));

    expect(testState.submit).not.toHaveBeenCalled();
    expect(screen.getByTestId("send-hint").textContent).toBe(
      SIGNED_OUT_SEND_HINT,
    );
    expect(screen.getByTestId("reauth-banner").textContent).toBe(
      "claude-code:provider_unauthenticated",
    );

    act(() => {
      answerProviders([claudeCodeProvider(null)]);
    });
    view.rerender(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));

    expect(testState.submit).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("reauth-banner")).toBeNull();
  });

  it("refuses a send on a removed account and names it as removed on the send button, never as a sign-in", () => {
    testState.pickHarness = "claude";
    testState.pickProfileId = "claude-removed";
    testState.providers = [claudeCodeProvider(null)];
    testState.removedProfiles = [
      { providerId: "claude-code", profileId: "claude-removed", aliases: [] },
    ];
    render(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    const installEditor = testState.installEditor;
    if (installEditor === null) throw new Error("expected ComposerBody seam");
    installEditor();
    const snapshot = testState.snapshot;
    if (snapshot === null) throw new Error("expected snapshot seam");
    snapshot();

    fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));

    expect(testState.submit).not.toHaveBeenCalled();
    expect(screen.getByTestId("send-hint").textContent).toBe(
      MISSING_PROFILE_MESSAGE,
    );
  });

  it("locks editor input, paste ingestion, and workspace controls during a submission", () => {
    testState.createPending = true;
    render(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={(disabled) => (
          <button type="button" disabled={disabled}>
            Change workspace
          </button>
        )}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Submit landing" }),
    ).toHaveProperty("disabled", true);
    expect(testState.pasteDisabled).toBe(true);
    expect(
      screen.getByRole("button", { name: "Change workspace" }),
    ).toHaveProperty("disabled", true);
  });

  it("blocks the actual landing submit path while image ingestion is pending", () => {
    testState.ingesting = true;
    const view = render(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    const installEditor = testState.installEditor;
    if (installEditor === null) throw new Error("expected ComposerBody seam");
    installEditor();
    const snapshot = testState.snapshot;
    if (snapshot === null) throw new Error("expected snapshot seam");
    snapshot();

    fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
    expect(testState.submit).not.toHaveBeenCalled();

    testState.ingesting = false;
    view.rerender(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
    expect(testState.submit).toHaveBeenCalledTimes(1);
  });

  it("submits the draft handleSnapshot minted, not null, while props.draftId is still catching up", () => {
    // The first submittable edit mints a draft before the parent supplies its
    // id. Keep the prop null through the click. Passing null would mint a second
    // draft and strand the first edit.
    const view = render(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    const installEditor = testState.installEditor;
    if (installEditor === null) throw new Error("expected ComposerBody seam");
    installEditor();
    const snapshot = testState.snapshot;
    if (snapshot === null) throw new Error("expected snapshot seam");
    snapshot();
    // Re-render so the composer observes the content it just snapshotted and
    // opens the submit gate - still with `draftId={null}`, which is the point.
    view.rerender(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));

    expect(testState.submit).toHaveBeenCalledTimes(1);
    expect(testState.submit.mock.calls[0][0]).toMatchObject({
      draftId: "draft-for-test",
    });
  });

  it("blocks submit while a runPendingImageJob is in flight and opens after it settles", async () => {
    const gate: { release: (() => void) | null } = { release: null };
    const view = render(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    const installEditor = testState.installEditor;
    if (installEditor === null) throw new Error("expected ComposerBody seam");
    installEditor();
    const snapshot = testState.snapshot;
    if (snapshot === null) throw new Error("expected snapshot seam");
    snapshot();
    const runPending = testState.runPendingImageJob;
    if (runPending === null)
      throw new Error("expected runPendingImageJob seam");

    runPending(async () => {
      await new Promise<void>((resolve) => {
        gate.release = resolve;
      });
    });
    // LandingComposer reads isIngestingImages on render; force a re-render.
    view.rerender(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
    expect(testState.submit).not.toHaveBeenCalled();

    const release = gate.release;
    if (release === null) throw new Error("expected pending job gate");
    release();
    // Allow the job finally to clear ingesting, then re-render.
    await Promise.resolve();
    await Promise.resolve();
    view.rerender(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
    expect(testState.submit).toHaveBeenCalledTimes(1);
  });

  it("blocks the actual landing submit path while file-path resolution is pending", () => {
    testState.resolvingPaths = true;
    const view = render(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    const installEditor = testState.installEditor;
    if (installEditor === null) throw new Error("expected ComposerBody seam");
    installEditor();
    const snapshot = testState.snapshot;
    if (snapshot === null) throw new Error("expected snapshot seam");
    snapshot();

    fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
    expect(testState.submit).not.toHaveBeenCalled();

    testState.resolvingPaths = false;
    view.rerender(
      <LandingComposer
        draftId={null}
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
    expect(testState.submit).toHaveBeenCalledTimes(1);
  });

  // Another open window does not block Send. This window's own pending
  // create does. That pending flag is only the button; the action test
  // covers a second press while create is actually unanswered.
  it("sends while another window is open, and holds Send for this window's own create", async () => {
    landingDrafts.drafts = [{ id: "draft-held", closed: false }];
    const main = await LandingSendsTestMain.start(null);
    onTestFinished(async () => {
      landingDrafts.drafts = [];
      await main.remove();
    });
    installDesktopLandingSends(main.openWindow("w1").landingSends);
    const sibling = main.openWindow("w2");
    const row = {
      id: "draft-held",
      content: { type: "doc", content: [{ type: "paragraph" }] },
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      workspace: null,
      closed: false,
    };
    await sibling.updateWindowState({
      landingDraftEdits: [{ kind: "create", draft: row, clearRevision: 0 }],
    });
    openBoundDraftRow("draft-held");
    const view = render(
      <LandingComposer
        draftId="draft-held"
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    testState.installEditor?.();
    testState.snapshot?.();
    view.rerender(
      <LandingComposer
        draftId="draft-held"
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    const send = (): HTMLElement =>
      screen.getByRole("button", { name: "Submit landing" });
    expect(send()).toHaveProperty("disabled", false);
    fireEvent.click(send());
    expect(testState.submit).toHaveBeenCalledTimes(1);

    testState.createPending = true;
    view.rerender(
      <LandingComposer
        draftId="draft-held"
        pendingCreateId={null}
        initialSettings={null}
        workspaceControls={() => null}
      />,
    );
    expect(send()).toHaveProperty("disabled", true);
    fireEvent.click(send());
    expect(testState.submit).toHaveBeenCalledTimes(1);
  });
});

function editorHandle(): ComposerPromptEditorHandle {
  const editorIncarnation = createComposerEditorIncarnation();
  return {
    isReady: () => true,
    getEditorIncarnation: () => editorIncarnation,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => testState.editorContent ?? DIRTY_CONTENT,
    isEmpty: () => false,
    clear: testState.clearEditor,
    setContent: () => undefined,
    syncContent: () => undefined,
    projectHostDraft: () => true,
    resetContent: () => undefined,
    insertFileAttachment: () => false,
    settleFileAttachment: () => false,
    insertImageAttachments: () => undefined,
    insertMentionAttachment: () => false,
    beginPathInsertion: () => null,
    rewriteImageAttachmentHashById: () => false,
    removeImageAttachmentById: () => undefined,
    changeAttachments: () => undefined,
    insertDictatedText: () => undefined,
    insertPlainText: () => undefined,
    draftGeneration: () => 0,
    dismissActiveSuggestion: () => false,
  };
}
