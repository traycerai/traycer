import type { QueryObserverResult } from "@tanstack/react-query";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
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
  within,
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
import { createStore } from "zustand/vanilla";
import type { ModelOption } from "@/components/home/data/landing-options";
import type { JsonContent } from "@traycer/protocol/common/registry";

import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type { LandingStagedSandboxTaskArgs } from "@/components/home/hooks/use-landing-composer-actions";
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
import { TerminalAccountFirstMention } from "@/components/home/pickers/terminal-account-first-mention";
import { useTerminalAccountMentionStore } from "@/stores/onboarding/terminal-account-mention-store";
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
const PLACEMENT_CLIENT = vi.hoisted(() => ({ hostId: "host-test" }));

const testState = vi.hoisted(() => ({
  submit: vi.fn(),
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
      args.hand("epic-new");
      return null;
    },
  ),
  /** Whether the composer's placement can take a task now. */
  placementAdmits: true,
  /** What a sandbox host's agent gate says about the agent picked. */
  agentGate: {
    blocked: false,
    hint: null,
    notice: null,
  } as {
    readonly blocked: boolean;
    readonly hint: string | null;
    readonly notice: {
      readonly kind: "refused";
      readonly message: string;
      readonly action: {
        readonly label: string;
        readonly onAction: () => void;
      } | null;
    } | null;
  },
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
  /** Whether the current host's workspace can start a send. */
  workspaceReady: true,
  /** Whether the current host's selected profile is ineligible. */
  profileDisabled: false,
  /** Whether the current host's provider pack is still downloading. */
  packBlocked: false,
  /** The resolved host's `providers.list`, `undefined` until it answers. */
  providers: undefined as
    | ReadonlyArray<{
        readonly providerId: string;
        readonly auth: { readonly status: "authenticated" | "unauthenticated" };
        readonly profiles: [];
        readonly managedInstallState: {
          readonly status: "downloading";
          readonly percent: number;
        } | null;
        readonly availabilityPending: boolean;
        readonly candidates: [];
      }>
    | undefined,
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
    // handleSnapshot's unbound-create branch now calls createDraftWithId
    // (reusing a pre-minted pendingCreateId when present) rather than
    // createDraft directly.
    createDraftWithId: vi.fn(() => "draft-for-test"),
    restoreDraftWorkspaceForHost: vi.fn(),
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
    isOpenLandingDraft: (draft: { readonly closed: boolean }) => !draft.closed,
    // Every draft in this suite is an ordinary one: none was opened for a host.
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
          profileId: null,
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
          data: providers === undefined ? undefined : { providers },
          isError: false,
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
// The Terminal-account line reads the host picker's options for the run's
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
vi.mock("@/hooks/sandboxes/use-sandbox-agent-gate", () => ({
  useSandboxAgentGate: () => testState.agentGate,
}));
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
      submit: testState.submit,
      startTaskOnStagedSandbox: testState.startTask,
      placementAdmitsTask: () => testState.placementAdmits,
      // `isSubmitting` reads `actions.isPending` (`createEpic.isPending`).
      // Mirror `testState.createPending` here, the same flag the neighboring
      // `useEpicCreateForClient` mock drives, so a create in flight still
      // reaches the composer.
      isPending: testState.createPending,
      attachmentUpload: null,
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
      // Mirror runPendingImageJob → isIngestingImages so submit gating covers
      // the in-place paste path (not the deleted attach-at-anchor path).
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

vi.mock("@/lib/composer/workspace-composer-availability", () => ({
  deriveFolderlessAllowedWorkspaceAvailability: () => ({
    disabledHint: null,
  }),
  workspaceComposerCanStart: () => testState.workspaceReady,
}));

vi.mock("@/components/home/composer/surface-activity-hooks", () => ({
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
  // Same treatment as `use-composer-dictation` above: a host-backed readiness
  // hook stubbed to its "nothing to report" answer so these gate tests stay
  // about the gate they name. `blocked: false` is also the hook's real
  // fail-open answer before `providers.list` resolves.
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
// The composer resolves its placement (pin ?? effective) through this
// one hook. These suites are about paste/gating/banner behaviour, not
// selection derivation, so it is stubbed at that single boundary - the same
// treatment the other host-backed hooks above get.
vi.mock("@/hooks/host/use-composer-placement", () => ({
  useComposerPlacement: (overrideHostId: string | null) => {
    testState.placementInputs.push(overrideHostId);
    const resolvedHostId = overrideHostId ?? testState.placementHostId;
    return {
      pin: {
        selection: null,
        setSelection: () => undefined,
        resolvedHostId: testState.placementHostId,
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
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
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

vi.mock("@/lib/host", () => ({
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

// `useDraftAuthorityControl` no longer claims anything (the fork rule is a
// synchronous local re-key, no host RPC) - the Query client here is kept
// for the other host-RPC hooks `LandingComposer` still uses. Shadows RTL's
// `render` so each case below keeps reading as a plain render.
function render(ui: ReactElement): RenderResult {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return renderComponent(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

beforeEach(() => {
  testState.refetchAuthUser.mockResolvedValue({ data: null, isError: false });
});

afterEach(() => {
  cleanup();
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  testState.startTask.mockClear();
  testState.placementAdmits = true;
  testState.toolbarStore?.setDefaultAccount(null);
  testState.toolbarStore?.setAccountChosen(false);
  testState.toolbarStore?.setState({ reasoning: "medium" });
  testState.pickHarness = "codex";
  testState.pickModel = "gpt-6.1-sol";
  testState.packGateCalls = [];
  testState.defaultHostPackGateReads = 0;
  testState.namedDraftHostId = null;
  testState.placementHostId = "host-test";
  testState.placementHostDead = false;
  testState.placementInputs = [];
  testState.useRealSendControl = false;
  testState.actionTargetHostIds = [];
  testState.submit.mockClear();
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
  testState.agentGate = { blocked: false, hint: null, notice: null };
  testState.editorContent = null;
  testState.editContent = null;
  testState.refetchAuthUser.mockReset();
  testState.catalogue = { providers: [] };
  testState.catalogueFetching = false;
  testState.refetchCatalogue.mockClear();
  testState.openModelPicker.mockClear();
  testState.clearEditor.mockClear();
  vi.mocked(useLandingDraftStore.getState().setDraftContent).mockClear();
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
      openTerminalInstead: null,
    },
    memoryHostId: "host-test",
    hosts: CHIP_HOSTS,
    forkOnNew: null,
  });
  return (
    <HostSwitcher
      hosts={CHIP_HOSTS}
      selected={CHIP_HOST}
      activeHostId="host-test"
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
  readonly openedBeforeHost: boolean;
  readonly hasBeenDefaultHostReady: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const base = useHostReadinessController();
  return (
    <HostReadinessControllerContext.Provider
      value={{
        ...base,
        openedBeforeHost: props.openedBeforeHost,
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
          openedBeforeHost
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

      fireEvent.click(send);
      const enterSubmit = testState.bodySubmit;
      if (enterSubmit === null) throw new Error("expected ComposerBody seam");
      act(() => {
        enterSubmit();
      });

      expect(testState.submit).not.toHaveBeenCalled();
      expect(testState.clearEditor).not.toHaveBeenCalled();
    });

    it("keeps the typed text across the host arriving on the same mount, and sends it once", () => {
      const typed: JsonContent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "ship the cold start" }],
          },
        ],
      };
      testState.editorContent = typed;
      testState.useRealSendControl = true;
      testState.submit.mockReturnValue(null);
      const tree = (hasBeenDefaultHostReady: boolean) => (
        <WindowHostLatches
          openedBeforeHost
          hasBeenDefaultHostReady={hasBeenDefaultHostReady}
        >
          {landingComposerForDraft(null)}
        </WindowHostLatches>
      );
      const view = render(tree(false));
      const installEditor = testState.installEditor;
      const editContent = testState.editContent;
      if (installEditor === null || editContent === null) {
        throw new Error("expected ComposerBody seams");
      }
      installEditor();
      act(() => {
        editContent(typed, { from: 20, to: 20 });
      });

      const pressEnter = testState.bodySubmit;
      if (pressEnter === null) throw new Error("expected ComposerBody seam");
      act(() => {
        pressEnter();
      });
      expect(testState.submit).not.toHaveBeenCalled();

      view.rerender(tree(true));

      const enterAfter = testState.bodySubmit;
      if (enterAfter === null) throw new Error("expected ComposerBody seam");
      act(() => {
        enterAfter();
      });
      expect(testState.submit).toHaveBeenCalledTimes(1);
      const args: unknown = testState.submit.mock.calls[0]?.[0];
      if (typeof args !== "object" || args === null || !("editor" in args)) {
        throw new Error("expected the submit to carry its editor");
      }
      const editor = args.editor;
      if (
        typeof editor !== "object" ||
        editor === null ||
        !("getJSON" in editor) ||
        typeof editor.getJSON !== "function"
      ) {
        throw new Error("expected an editor handle");
      }
      const content: unknown = Reflect.apply(editor.getJSON, editor, []);
      expect(content).toEqual(typed);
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

  it("keeps the staged draft when owner resolution is superseded", async () => {
    testState.catalogue = { providers: [], offeredAgents: ["codex"] };
    testState.displayedHarness = "codex";
    testState.modelSlug = "gpt-6.1-sol";
    const ownerResolution = Promise.withResolvers<LandingOwnerTeam | null>();
    testState.resolveOwnerForCreate.mockReturnValue(ownerResolution.promise);
    useStagedSandboxStore.getState().stage("landing:window-test", NEW_STAGE);

    await sendFromComposer();
    expect(testState.resolveOwnerForCreate).toHaveBeenCalledOnce();
    expect(testState.refetchAuthUser).not.toHaveBeenCalled();
    expect(testState.startTask).not.toHaveBeenCalled();

    await act(async () => {
      ownerResolution.reject(new SupersededAuthEraError());
      await ownerResolution.promise.catch(() => undefined);
    });

    expect(testState.refetchAuthUser).not.toHaveBeenCalled();
    expect(testState.startTask).not.toHaveBeenCalled();
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(readStagedSandbox("landing:window-test")?.phase).toBe("staged");
  });

  it("resolves a staged owner before balance refresh and keeps that owner for Start", async () => {
    testState.catalogue = { providers: [], offeredAgents: ["codex"] };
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
    useStagedSandboxStore.getState().stage("landing:window-test", TEAM_STAGE);

    await sendFromComposer();
    expect(testState.resolveOwnerForCreate).toHaveBeenCalledOnce();
    expect(testState.refetchAuthUser).not.toHaveBeenCalled();
    expect(testState.startTask).not.toHaveBeenCalled();

    await act(async () => {
      ownerResolution.resolve(TEAM_A_OWNER);
      await ownerResolution.promise;
    });
    await waitFor(() =>
      expect(testState.refetchAuthUser).toHaveBeenCalledOnce(),
    );
    expect(testState.startTask).not.toHaveBeenCalled();

    await act(async () => {
      refreshed.resolve({ data: funded, isError: false });
      await refreshed.promise;
    });
    await waitFor(() => expect(testState.startTask).toHaveBeenCalledOnce());

    expect(testState.resolveOwnerForCreate).toHaveBeenCalledOnce();
    expect(testState.startTask.mock.calls[0]?.[0].owner).toEqual(TEAM_A_OWNER);
    expect(testState.startTask.mock.calls[0]?.[0].sandboxTeamId).toBe("team-a");
  });

  it.each(["draft", "agent"] as const)(
    "keeps a changed %s after a held auth refresh, until another Send",
    async (change) => {
      testState.catalogue = { providers: [], offeredAgents: ["codex"] };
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
      if (change === "draft") {
        await waitFor(() => expect(testState.startTask).toHaveBeenCalledOnce());
        expect(onlyPendingSend().text).toBe("draft B");
      } else {
        expect((await screen.findByRole("alert")).textContent).toContain(
          "Claude Code doesn't run on sandboxes",
        );
        expect(testState.startTask).not.toHaveBeenCalled();
      }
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

  describe("the Terminal-account line under the composer's own surface", () => {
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
        "e2e-sbx-p1's own sign-in, which stays on e2e-sbx-p1. Sign in on Providers to use one everywhere.",
      );
    });

    it("names this computer when nothing is staged on this composer", () => {
      renderWithMention();

      expect(
        screen.getByTestId("terminal-account-first-mention").textContent,
      ).toBe(
        "This computer's own sign-in, which stays on this computer. Sign in on Providers to use one everywhere.",
      );
    });
  });

  describe("a staged send where no host here can take a task", () => {
    // No host at all, or only a resting sandbox: the placement refuses a
    // task, and the stage is the host the send needs.
    it("carries the shown account through staged chat submit before destination providers.list is read", async () => {
      testState.placementAdmits = false;
      testState.submit.mockReturnValueOnce(null);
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

      // The destination has no selected default account yet. Phase two must
      // use the staged request captured from the source toolbar.
      testState.toolbarStore?.setDefaultAccount(null);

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

      expect(testState.submit).toHaveBeenCalledTimes(1);
      expect(testState.submit.mock.calls[0]?.[0]).toMatchObject({
        toolbar: {
          selection: { harnessId: "codex", profileId: "codex-named" },
        },
      });
    });

    it("blocks a second Send while the captured chat waits for its sandbox handoff", async () => {
      landingDrafts.drafts = [{ id: "pending-test", closed: false }];
      onTestFinished(() => {
        landingDrafts.drafts = [];
      });
      testState.placementAdmits = false;
      testState.submit.mockReturnValueOnce(null);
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
      landingDrafts.drafts = [{ id: "pending-test", closed: false }];
      onTestFinished(() => {
        landingDrafts.drafts = [];
      });
      testState.placementAdmits = false;
      testState.submit.mockReturnValueOnce(null);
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

      testState.toolbarStore?.setDefaultAccount(null);
      act(() => {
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

  describe("refusals at Send", () => {
    const SENTENCE =
      "Traycer Inference setup failed - not enough disk space. Free some space, then retry.";

    function refusal(onAction: () => void) {
      return {
        kind: "refused" as const,
        message: SENTENCE,
        action: { label: "Open Personal's Providers", onAction },
      };
    }

    it("refuses an agent that cannot run on the sandbox host with the Providers link, creating nothing and keeping the draft", async () => {
      const openProviders = vi.fn();
      testState.agentGate = {
        blocked: true,
        hint: SENTENCE,
        notice: refusal(openProviders),
      };

      await sendFromComposer();

      expect(screen.getByRole("alert").textContent).toContain(SENTENCE);
      expect(testState.submit).not.toHaveBeenCalled();
      expect(testState.startTask).not.toHaveBeenCalled();
      expect(Object.keys(usePendingSandboxSendStore.getState().sends)).toEqual(
        [],
      );
      // The draft stays: the composer is still there to send again from.
      expect(
        screen.getByRole("button", { name: "Submit landing" }),
      ).toBeDefined();

      fireEvent.click(screen.getByTestId("composer-host-notice-action"));
      expect(openProviders).toHaveBeenCalledTimes(1);
    });

    it("lets the same send through on a host the gate does not hold", async () => {
      await sendFromComposer();

      expect(screen.queryByRole("alert")).toBeNull();
      expect(testState.submit).toHaveBeenCalledTimes(1);
    });

    it.each([
      {
        harnessId: "claude",
        agent: "Claude Code",
        model: "claude-sonnet-5-5",
        providerId: "claude-code",
      },
      {
        harnessId: "codex",
        agent: "Codex",
        model: "gpt-6.1-sol",
        providerId: "codex",
      },
    ] as const)(
      "refuses $agent at Send on a team stage, keeping its chip and draft and creating no task",
      async ({ harnessId, agent, model, providerId }) => {
        testState.pickHarness = harnessId;
        testState.pickModel = model;
        testState.displayedHarness = harnessId;
        testState.modelSlug = model;
        testState.catalogue = { providers: [], offeredAgents: ["traycer"] };
        testState.providers = [
          {
            ...claudeCodeProvider(null),
            providerId,
            auth: { status: "unauthenticated" },
          },
        ];
        const target: StagedSandboxTarget = {
          ...NEW_STAGE,
          configuration: {
            kind: "team",
            teamId: "pool-e2e-fixture",
            teamName: "pool-e2e-fixture",
          },
        };
        useStagedSandboxStore.getState().stage("landing:window-test", target);
        const staged = readStagedSandbox("landing:window-test");

        const { rerender } = await sendFromComposer();
        rerender();

        const notice = within(screen.getByRole("alert"));
        expect(
          notice.getByText(
            `${agent} doesn't run on sandboxes. Choose a Traycer model to run agents here.`,
          ),
        ).toBeDefined();
        for (const action of [
          "Choose a model",
          "Open terminal instead",
          "Use Workstation",
        ]) {
          expect(notice.getByRole("button", { name: action })).toHaveProperty(
            "disabled",
            false,
          );
        }
        expect(screen.getByTestId("settings-host-switcher").textContent).toBe(
          "New pool-e2e-fixture sandbox · 2 vCPU · 4 GB",
        );
        expect(readStagedSandbox("landing:window-test")).toEqual(staged);
        expect(
          useLandingDraftStore.getState().setDraftContent,
        ).toHaveBeenLastCalledWith("draft-for-test", DIRTY_CONTENT, {
          from: 1,
          to: 1,
        });
        expect(testState.clearEditor).not.toHaveBeenCalled();
        expect(
          screen.getByRole("button", { name: "Submit landing" }),
        ).toHaveProperty("disabled", false);
        expect(testState.startTask).not.toHaveBeenCalled();
        expect(testState.submit).not.toHaveBeenCalled();
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
        expect(screen.queryByTestId("reauth-banner")).toBeNull();
        expect(
          screen.queryByText(/Sign in to .* to run (?:it|agents).*Personal/),
        ).toBeNull();
      },
    );

    it.each([
      ["new", NEW_STAGE],
      ["existing", EXISTING_RESUME],
    ] as const)(
      "refuses an unoffered agent before create or wake and keeps the %s stage and draft",
      async (_kind, target) => {
        testState.pickHarness = "claude";
        testState.catalogue = { providers: [], offeredAgents: ["traycer"] };
        useStagedSandboxStore.getState().stage("landing:window-test", target);

        await sendFromComposer();

        expect(screen.getByRole("alert").textContent).toContain(
          "Claude Code doesn't run on sandboxes. Choose a Traycer model to run agents here.",
        );
        expect(testState.startTask).not.toHaveBeenCalled();
        expect(testState.submit).not.toHaveBeenCalled();
        expect(
          Object.keys(usePendingSandboxSendStore.getState().sends),
        ).toEqual([]);
        expect(readStagedSandbox("landing:window-test")).toMatchObject({
          target,
          phase: "staged",
          clientRequestId: null,
        });
        expect(
          screen.getByRole("button", { name: "Submit landing" }),
        ).toBeDefined();
        expect(
          screen.getByRole("button", { name: "Open terminal instead" }),
        ).toBeDefined();

        fireEvent.click(screen.getByTestId("composer-host-notice-action"));
        expect(testState.openModelPicker).toHaveBeenCalledExactlyOnceWith(
          "traycer",
          null,
          ["traycer"],
        );
        fireEvent.click(
          screen.getByRole("button", { name: "Use Workstation" }),
        );
        expect(readStagedSandbox("landing:window-test")).toBeNull();
      },
    );

    it("follows the pick after a refusal at Send: another unoffered agent switches the line, an offered one clears it", async () => {
      testState.pickHarness = "codex";
      testState.displayedHarness = "codex";
      testState.modelSlug = "gpt-6.1-sol";
      testState.catalogue = { providers: [], offeredAgents: ["traycer"] };
      useStagedSandboxStore.getState().stage("landing:window-test", NEW_STAGE);
      const { rerender } = await sendFromComposer();
      expect(screen.getByRole("alert").textContent).toContain(
        "Codex doesn't run on sandboxes. Choose a Traycer model to run agents here.",
      );

      testState.pickHarness = "claude";
      testState.displayedHarness = "claude";
      testState.modelSlug = "claude-sonnet";
      act(() => testState.toolbarStore?.setState({}));
      rerender();

      expect(screen.getByRole("alert").textContent).toContain(
        "Claude Code doesn't run on sandboxes. Choose a Traycer model to run agents here.",
      );

      testState.pickHarness = "traycer";
      testState.displayedHarness = "traycer";
      testState.modelSlug = "traycer-default";
      act(() => testState.toolbarStore?.setState({}));
      rerender();

      expect(screen.queryByRole("alert")).toBeNull();
      expect(testState.startTask).not.toHaveBeenCalled();
    });

    it("keeps the send pending while the catalogue loads and waits for another Send after it settles", async () => {
      testState.catalogue = undefined;
      testState.catalogueFetching = true;
      useStagedSandboxStore.getState().stage("landing:window-test", NEW_STAGE);

      const { rerender } = await sendFromComposer();

      expect(screen.getByRole("status").textContent).toContain(
        "Checking which agents run on sandboxes.",
      );
      expect(
        screen.getByRole("button", { name: "Submit landing" }),
      ).toHaveProperty("disabled", true);
      expect(testState.startTask).not.toHaveBeenCalled();
      expect(testState.submit).not.toHaveBeenCalled();
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      expect(readStagedSandbox("landing:window-test")).toMatchObject({
        target: NEW_STAGE,
        phase: "staged",
        clientRequestId: null,
      });
      expect(
        screen.getByRole("button", { name: "Submit landing" }),
      ).toBeDefined();

      testState.catalogue = { providers: [] };
      testState.catalogueFetching = false;
      expect(testState.startTask).not.toHaveBeenCalled();
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      rerender();
      expect(
        screen.getByRole("button", { name: "Submit landing" }),
      ).toHaveProperty("disabled", false);

      await userEvent.click(
        screen.getByRole("button", { name: "Submit landing" }),
      );

      expect(testState.startTask).toHaveBeenCalledOnce();
      expect(
        Object.values(usePendingSandboxSendStore.getState().sends),
      ).toHaveLength(1);
    });

    it.each([
      ["new", NEW_STAGE],
      ["existing", EXISTING_RESUME],
    ] as const)(
      "refuses the %s stage when the catalogue couldn't be read: nothing is created or woken, the draft stays, and Retry reads it again",
      async (_kind, target) => {
        testState.catalogue = undefined;
        testState.catalogueFetching = false;
        useStagedSandboxStore.getState().stage("landing:window-test", target);

        await sendFromComposer();

        expect(screen.getByRole("alert").textContent).toContain(
          "Couldn't check which agents run on sandboxes.",
        );
        expect(testState.startTask).not.toHaveBeenCalled();
        expect(testState.submit).not.toHaveBeenCalled();
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
        expect(readStagedSandbox("landing:window-test")).toMatchObject({
          target,
          phase: "staged",
          clientRequestId: null,
        });

        fireEvent.click(screen.getByTestId("composer-host-notice-action"));
        expect(testState.refetchCatalogue).toHaveBeenCalledOnce();
      },
    );

    it("lets a legacy server without offeredAgents create the sandbox and defer readiness to its host", async () => {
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
    // The real race: the first submittable edit mints an unbound draft inside
    // this component, but `props.draftId` only flips on the parent's next
    // render - so a type-then-Enter submits with the prop still `null`. If that
    // `null` reaches the action, `ensureSubmissionDraft` mints a SECOND draft
    // and the one already holding the user's content is stranded. Nothing
    // re-render carries a new `draftId`, so the prop is still `null` at submit
    // time exactly as it is in the app.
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

  // Item 8: a live runPendingImageJob (landing in-place paste) holds submit closed
  // until the job settles, then clears.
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

  // Pure path-resolution must also hold submit open.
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

  // Last in this file: once a window keeps its landing Sends in main, it
  // keeps them for the rest of its life, as on the desktop.
  it("keeps Send off on a draft another window's Send stamped, until that Send is given up", async () => {
    landingDrafts.drafts = [{ id: "draft-held", closed: false }];
    const main = await LandingSendsTestMain.start(null);
    onTestFinished(async () => {
      landingDrafts.drafts = [];
      await main.remove();
    });
    installDesktopLandingSends(main.openWindow("w1").landingSends);
    // Another window shows the same draft and presses Send; its host has
    // not answered.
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
    const stamp = {
      epicId: "epic-1",
      hostId: "host-test",
      accountId: "user-1",
      sentAt: 1,
      fingerprint: landingDraftContentFingerprint(row.content),
    };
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

    act(() => {
      sibling.landingSends.call({
        kind: "stamp",
        draftId: "draft-held",
        stamp,
      });
    });
    expect(send()).toHaveProperty("disabled", true);

    // Its deadline passed with no epic: the draft is an ordinary draft again.
    act(() => {
      sibling.landingSends.call({
        kind: "settle",
        draftId: "draft-held",
        epicId: stamp.epicId,
        sentAt: stamp.sentAt,
        outcome: "given-up",
      });
    });
    expect(send()).toHaveProperty("disabled", false);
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
    resetContent: () => undefined,
    insertFileAttachment: () => false,
    settleFileAttachment: () => false,
    insertImageAttachments: () => undefined,
    insertMentionAttachment: () => false,
    beginPathInsertion: () => null,
    rewriteImageAttachmentHashById: () => false,
    removeImageAttachmentById: () => undefined,
    insertDictatedText: () => undefined,
    draftGeneration: () => 0,
    dismissActiveSuggestion: () => false,
  };
}
