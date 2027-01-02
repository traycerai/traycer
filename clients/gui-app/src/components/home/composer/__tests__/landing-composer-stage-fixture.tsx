import * as remoteSessions from "@traycer-clients/shared/host-transport/remote/index";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { readinessCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import {
  act,
  cleanup,
  fireEvent,
  render as renderComponent,
  renderHook,
  screen,
} from "@testing-library/react";
import type { ModelOption } from "@/components/home/data/landing-options";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { QueryActivityOptions } from "@/hooks/harnesses/use-gui-harness-catalog";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, expect, onTestFinished, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type {
  ProviderCliState,
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type { LandingOwnerTeam } from "@/components/home/composer/landing-owner-model";
import type { LandingPlacementTarget } from "@/lib/composer/landing-placement";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import type {
  LandingComposerActions,
  LandingComposerSubmitArgs,
  LandingPlacementRefusal,
  LandingStagedSandboxTaskArgs,
  LandingTaskBeginArgs,
} from "@/components/home/hooks/use-landing-composer-actions";
import {
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import { startHeldLandingSends } from "@/lib/epics/held-landing-sends";
import { bindAccountPreferences } from "@/lib/persist/preference-storage";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { openBoundLandingWindow } from "@/components/home/__tests__/bound-landing-window.fixture";
import { flushLandingDraftProjection } from "@/stores/home/landing-draft-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import type { ComposerControls } from "@/lib/commands/composer-controls-registry";
import { LandingComposer } from "../landing-composer";
import { queryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { providerRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import {
  selectLandingDraftRunSelection,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import {
  type SetupOriginBinding,
  type SetupOriginClient,
  type SetupOriginEnvironment,
} from "@/hooks/sandbox-setup/__tests__/sandbox-setup-origin-fixture";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

/** The record hook's binding, plus what the composer reads beside it. */
interface RecordBinding extends SetupOriginBinding {
  readonly directory: SetupOriginBinding["directory"] & {
    awaitsFirstListing(): boolean;
    getLocalHostId(): string | null;
    onChange(listener: () => void): { readonly dispose: () => void };
  };
  readonly hostClient: { createRequesterForHostId(hostId: string): null };
}

type StartHarness = "codex" | "claude" | "copilot" | "traycer";
type ListAnswer =
  | "high"
  | "placeholder"
  | "pending"
  | "luna"
  | "missing"
  | "empty"
  | "failed";

// What the host can run: the person's Codex pick is not among it, so Claude
// is shown.
const host = vi.hoisted(() => ({
  retryOpening: vi.fn(),
  delayGuestHarnesses: false,
  environment: undefined as string | undefined,
  priority: false,
  poolOnly: false,
  offersShapes: false,
  member: null as AuthenticatedUser | null,
  harnessesUpdatedAt: 0,
  harnesses: {
    harnesses: [
      { id: "claude", available: true },
      { id: "codex", available: false },
      { id: "traycer", available: false },
    ],
  },
  /** Whether Claude's models have been answered by the host. */
  claudeModelsLoaded: true,
  startOnce: null as StartHarness | null,
  localModels: "luna" as ListAnswer,
  companyModels: "pending" as ListAnswer,
  toolbar: null as ComposerToolbarStore | null,
  controls: null as ComposerControls | null,
  editorSubmit: null as ComposerBodyProps["onSubmit"] | null,
  editContent: null as ComposerBodyProps["onDocumentChange"] | null,
  authored: (() => undefined) as () => void,
  editorJSON: null as JsonContent | null,
  installEditorDuringRender: false,
  installEditor: null as (() => void) | null,
  snapshot: null as (() => void) | null,
  /** The sandbox's own Traycer list: `undefined` while it loads. */
  cloudModels: undefined as ReadonlyArray<string> | undefined,
  cloudFetching: false,
  /** Whether the composer body draws the real model picker, whose chip a test reads. */
  renderPicker: false,
  returnBanner: null as (() => ReactElement) | null,
  /** Whether the directory has a row for the composer's host. */
  directoryNamesHost: true,
  /** A remote computer the host list shows beside the local one. */
  remoteComputer: null as "team" | "teamDirectoryOnly" | "personal" | null,
  /** The host's Traycer list, by slug and chip label. */
  traycerHostModels: [{ slug: "traycer-default", label: "traycer-default" }],
  admission: vi.fn<() => Promise<null> | null>(() => null),
  submittedHost: vi.fn<(hostId: string | null) => void>(),
  readBalance:
    vi.fn<
      () => Promise<{ data: AuthenticatedUser | null; isError: boolean }>
    >(),
  startTask:
    vi.fn<
      (args: LandingStagedSandboxTaskArgs) => LandingPlacementRefusal | null
    >(),
  submit:
    vi.fn<
      (args: LandingComposerSubmitArgs) => LandingPlacementRefusal | null
    >(),
  realSubmit: null as
    | ((args: LandingComposerSubmitArgs) => LandingPlacementRefusal | null)
    | null,
  /** The real press's reservation, beside `realSubmit`. */
  realBeginTask: null as ((args: LandingTaskBeginArgs) => boolean) | null,
  clearEditor: vi.fn(),
  providers: undefined as ReadonlyArray<ProviderCliState> | undefined,
  providersStatus: "success" as "pending" | "error" | "success",
  providersStale: false,
  providersFetchStatus: "idle" as "idle" | "fetching",
  /** Whether a host here can take the task, or the stage must provide one first. */
  placementAdmits: true,
  /** Set only where a setup draft's Send records its task on the origin host. */
  binding: null as RecordBinding | null,
  writePressBinding: null as HostRuntimeBinding<HostRpcRegistry> | null,
  placementHostId: null as string | null,
  placementClient: null as HostClient<HostRpcRegistry> | null,
  recordClient: null as SetupOriginClient | null,
  environments: null as ReadonlyArray<SetupOriginEnvironment> | null,
}));

const PLACEMENT_CLIENT = vi.hoisted(() => ({
  getRequestContextUserId: () => "user-a",
  hostId: "host-test",
  onChange: () => () => undefined,
}));
const actualActionHook = vi.hoisted(() => ({
  current: null as
    | ((target: LandingPlacementTarget) => LandingComposerActions)
    | null,
}));
type ActualLandingComposerActionsHook = (
  target: LandingPlacementTarget,
) => LandingComposerActions;

interface ActualLandingComposerActionsModule {
  readonly useLandingComposerActions: ActualLandingComposerActionsHook;
}

function isActualLandingComposerActionsModule(
  value: unknown,
): value is ActualLandingComposerActionsModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "useLandingComposerActions" in value &&
    typeof value.useLandingComposerActions === "function"
  );
}
export const HOST_ID = "host-test";
export const SURFACE = "landing:window-test";

export const resources: {
  accountHost: AccountHost | null;
  signIn: RealSignInBinding | null;
  stopHeldLandingSends: (() => void) | null;
} = { accountHost: null, signIn: null, stopHeldLandingSends: null };

export const actionTestDisposers = new Set<() => void>();

function modelOption(harnessId: GuiHarnessId, slug: string): ModelOption {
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

// Stable references: a fresh list per render would push a new catalog on
// every render.
const CLAUDE_MODELS = {
  models: [
    modelOption("claude", "sonnet-5.5"),
    modelOption("claude", "opus-4.8"),
  ],
};
const NO_MODELS = { models: [] };
function startModels(harness: StartHarness, slug: string, label: string) {
  const luna = { ...modelOption(harness, slug), label };
  return {
    slug,
    label,
    staged: {
      models: [
        {
          ...luna,
          supportedServiceTiers: [
            { id: "priority", label: "Fast", description: null },
          ],
        },
      ],
    },
    high: {
      models: [
        {
          ...luna,
          defaultReasoningEffort: "high",
          supportedReasoningEfforts: luna.supportedReasoningEfforts.filter(
            (x) => x.id === "high",
          ),
        },
      ],
    },
    luna: { models: [{ ...luna, label: "Guest Luna" }] },
    missing: { models: [modelOption(harness, harness + "-astra")] },
    empty: NO_MODELS,
  };
}
export const START_MODELS = {
  codex: startModels("codex", "gpt-6-luna", "GPT-6-Luna"),
  claude: startModels("claude", "claude-luna", "Claude Luna"),
  copilot: startModels("copilot", "copilot-luna", "Copilot Luna"),
  traycer: startModels("traycer", "traycer-luna", "Traycer Luna"),
};
const CODEX_MODELS = { models: [modelOption("codex", "gpt-6-astra")] };
// Stable per answer: a fresh array per render would push a new catalog on
// every render.
let cloudCache: {
  readonly from: ReadonlyArray<string>;
  readonly options: ReadonlyArray<ModelOption>;
} | null = null;
function cloudModelOptions() {
  const slugs = host.cloudModels;
  if (host.startOnce === "traycer") return START_MODELS.traycer.staged.models;
  if (slugs === undefined) return undefined;
  if (cloudCache?.from !== slugs)
    cloudCache = {
      from: slugs,
      options: slugs.map((slug) => modelOption("traycer", slug)),
    };
  return cloudCache.options;
}

let hostListCache: {
  readonly from: typeof host.traycerHostModels;
  readonly list: {
    readonly models: ReadonlyArray<ModelOption>;
  };
} | null = null;
const traycerHostList = () => {
  if (hostListCache?.from !== host.traycerHostModels)
    hostListCache = {
      from: host.traycerHostModels,
      list: {
        models: host.traycerHostModels.map((m) => ({
          ...modelOption("traycer", m.slug),
          label: m.label,
        })),
      },
    };
  return hostListCache.list;
};

vi.mock(
  "@/hooks/harnesses/use-gui-harness-catalog",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/harnesses/use-gui-harness-catalog")
    >()),
    useGuiHarnessesQueryForClient: () => ({
      data:
        host.poolOnly ||
        (host.delayGuestHarnesses && host.placementHostId !== null)
          ? undefined
          : host.harnesses,
      dataUpdatedAt: host.harnessesUpdatedAt,
    }),
    useGuiHarnessModelsQueryForClient: (
      _client: unknown,
      harnessId: string,
      _workingDirectory: string | null,
      activity: { readonly profileId: string | null },
    ) => {
      if (host.poolOnly) return { data: undefined };
      if (host.startOnce && harnessId === host.startOnce) {
        const lists = START_MODELS[host.startOnce];
        const company = activity.profileId === "company";
        const answer = company ? host.companyModels : host.localModels;
        if (answer === "placeholder")
          return { data: NO_MODELS, isPlaceholderData: true, isFetching: true };
        if (answer === "failed")
          return { data: undefined, isError: true, isFetchedAfterMount: true };
        if (answer === "pending")
          return { data: undefined, isPending: true, isFetching: true };
        const unscopedCodex = host.startOnce === "codex" && !company;
        const staged = host.placementHostId === null;
        return {
          data:
            answer === "luna" && (unscopedCodex || staged)
              ? lists.staged
              : lists[answer],
          isFetchedAfterMount: true,
        };
      }
      if (harnessId === "claude")
        return { data: host.claudeModelsLoaded ? CLAUDE_MODELS : undefined };
      return {
        data: harnessId === "traycer" ? traycerHostList() : CODEX_MODELS,
      };
    },
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  // The query's own shape: a read that has not answered is pending.
  useSandboxTraycerModels: () => {
    const data = cloudModelOptions();
    return {
      data,
      isPending: data === undefined,
      isFetching: host.cloudFetching,
      fetchStatus: host.cloudFetching
        ? ("fetching" as const)
        : ("idle" as const),
      isError: false,
    };
  },
}));
vi.mock("@/hooks/command-palette/use-register-composer-controls", () => ({
  useRegisterFocusedComposerControls: (
    _kind: unknown,
    controls: ComposerControls,
  ) => {
    host.controls = controls;
  },
}));
vi.mock("@/hooks/providers/use-resolved-seeded-profile-id", () => ({
  useResolvedSeededProfileId: (_harnessId: string, profileId: string | null) =>
    profileId,
}));

// The editor and toolbar chrome are held by their own suites; the body hands
// back the real toolbar store the composer built and the edit handler.
vi.mock("@/components/home/composer/composer-body", async () => {
  const { ComposerToolbarSend } =
    await import("@/components/home/toolbar/composer-toolbar-right");
  const { HarnessModelPicker } =
    await import("@/components/home/pickers/harness-model-picker");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  return {
    ComposerBody: (props: ComposerBodyProps) => {
      host.toolbar = props.toolbarStore;
      host.editorSubmit = props.onSubmit;
      host.editContent = props.onDocumentChange;
      host.authored = props.onAuthoredDocumentChange ?? (() => undefined);
      if (host.installEditorDuringRender && props.editorRef.current === null)
        props.editorRef.current = editorHandle();
      host.installEditor = () => {
        props.editorRef.current = editorHandle();
      };
      host.snapshot = () => {
        props.onDocumentChange(TYPED, { from: 1, to: 1 });
      };
      return (
        <>
          <button
            type="button"
            disabled={props.isSubmitting || !props.canSubmit}
            onClick={props.onSubmit}
          >
            Submit landing
          </button>
          <TooltipProvider delayDuration={0}>
            {host.startOnce ? (
              <ComposerToolbarSend
                store={props.toolbarStore}
                canSubmit={props.canSubmit}
                attachmentPending={props.attachmentPending}
                onSubmit={props.onSubmit}
                activeTurnStatus={null}
                stopDisabled
                onStopTurn={null}
                composerDisabledHint={props.workspaceDisabledHint}
              />
            ) : null}
            <HarnessModelPicker
              withUltracode={false}
              labelDisplay="responsive"
              store={props.toolbarStore}
              maxModeContext={{ kind: "none" }}
              withServiceTier={false}
              withReasoning
              disabled={false}
              registerActivation={false}
              createProfileHostId={null}
              runTargetHostId={host.startOnce ? props.hostId : null}
              profileAdmission={null}
              terminalLoginSurface={null}
              embedding={null}
            />
          </TooltipProvider>
          {props.workspaceControls}
          {props.topBanner}
        </>
      );
    },
  };
});
vi.mock("@/hooks/host/use-composer-placement", async () => {
  const { NEW_TASK } = await import("@/lib/composer/new-bot-account-facts");
  const { newBotHost } = await import("@/lib/composer/new-bot-host");
  const { useHostOptions } =
    await import("@/components/settings/host-scope/use-host-options");
  return {
    useComposerPlacement: () => {
      // The order for a new task decides whether a ready computer is on its way.
      const { hosts } = useHostOptions();
      const leases = useSelectionAuthorityStore((state) => state.leases);
      const returnWatchHostIds = useSelectionAuthorityStore(
        (state) => state.returnWatchHostIds,
      );
      const answer = newBotHost({
        ...NEW_TASK,
        hosts,
        viewerId: "user-a",
        ownersRead: true,
        servingHostId: null,
        leases,
        returnWatchHostIds,
        localHostId: HOST_ID,
        thisComputerStarting: false,
        sandboxList: "read",
        unfinishedSandboxHostIds: new Set(),
        olderHostIds: new Set(),
        stagedAhead: false,
      });
      const target = {
        resolvedHostId: host.poolOnly
          ? null
          : (host.placementHostId ?? HOST_ID),
        client: host.poolOnly
          ? null
          : (host.placementClient ?? PLACEMENT_CLIENT),
        hostLabel: "Local",
        isPinned: false,
        namedHostDead: false,
      };
      return {
        pin: {
          selection: null,
          honoredSelection: null,
          setSelection: () => undefined,
          resolvedHostId: host.poolOnly
            ? null
            : (host.placementHostId ?? HOST_ID),
          readResolvedHostId: () =>
            host.poolOnly ? null : (host.placementHostId ?? HOST_ID),
          isPinned: false,
          latchOnFirstUse: () => undefined,
        },
        target,
        submitTarget: target,
        hostLabelFor: () => "Local",
        followsEffective: false,
        nothingCanTake: host.poolOnly && answer.none,
        named: false,
        placedByRule: false,
      };
    },
  };
});
vi.mock(
  "@/hooks/host/use-composer-surface-host-pin",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/host/use-composer-surface-host-pin")
    >()),
    useComposerSurfaceHostKey: () => SURFACE,
  }),
);
vi.mock(
  "@/components/home/hooks/use-landing-composer-actions",
  async (importOriginal) => {
    const candidate: unknown = await importOriginal();
    if (!isActualLandingComposerActionsModule(candidate))
      throw new Error("real landing composer actions were not loaded");
    actualActionHook.current = candidate.useLandingComposerActions;
    return {
      useLandingComposerActions: (target: {
        resolvedHostId: string | null;
      }) => ({
        resolveOwnerForCreate: (owner: LandingOwnerTeam | null) => owner,
        admitIntroDraft: host.admission,
        retryOpening: host.retryOpening,
        beginTask: (args: LandingTaskBeginArgs) =>
          host.realBeginTask === null ? true : host.realBeginTask(args),
        submit: (args: LandingComposerSubmitArgs) => {
          host.submittedHost(target.resolvedHostId);
          return host.realSubmit === null
            ? host.submit(args)
            : host.realSubmit(args);
        },
        startTaskOnStagedSandbox: host.startTask,
        placementAdmitsTask: () => host.placementAdmits,
        isPending: false,
      }),
    };
  },
);
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const {
    hostOptionsFixture,
    hostScopeOptionFixture,
    teamComputerOptionFixture,
  } = await import("@/components/settings/host-scope/host-scope-fixture");
  const { hostListItemToDirectoryEntry } =
    await import("@traycer-clients/shared/host-client/remote-fetcher");
  const local = hostScopeOptionFixture({
    hostId: "host-test",
    name: "Hardiks-MacBook-Pro---Traycer.local",
    isLocalMachine: true,
  });
  const team = teamComputerOptionFixture("host-remote", false);
  const personal = {
    ...team,
    item: team.item && {
      ...team.item,
      owner: { kind: "user", id: "user-a" } as const,
    },
  };
  const teamDirectoryOnly = {
    ...team,
    registered: false,
    item: null,
    entry:
      team.item && hostListItemToDirectoryEntry(team.item, "wss://relay.test"),
  };
  const named = hostOptionsFixture({ hosts: [local] });
  const withRemote = {
    team: hostOptionsFixture({ hosts: [local, team] }),
    teamDirectoryOnly: hostOptionsFixture({
      hosts: [local, teamDirectoryOnly],
    }),
    personal: hostOptionsFixture({ hosts: [local, personal] }),
  };
  const unlisted = hostOptionsFixture({ hosts: [] });
  return {
    useHostOptions: () => {
      if (!host.directoryNamesHost) return unlisted;
      if (host.remoteComputer === null) return named;
      return withRemote[host.remoteComputer];
    },
  };
});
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
    useLandingComposerPaste: () => ({
      onPaste: vi.fn(),
      onDrop: vi.fn(),
      onDragOver: vi.fn(),
      onDragEnter: vi.fn(),
      onDragLeave: vi.fn(),
      attachImageFiles: vi.fn(),
      runPendingImageJob: vi.fn(),
      isDraggingFiles: false,
      dragOverlayVariant: null,
      isIngestingImages: false,
      isResolvingFilePaths: false,
    }),
  };
});
vi.mock("@/hooks/workspace/use-resolved-workspace-folders-query", () => ({
  useResolvedWorkspaceFolders: () => ({ folders: [], isLoading: false }),
}));
vi.mock("@/components/epic-canvas/renderers/opening-chat-view", () => ({
  OpeningChatView: (props: {
    readonly status: ReactNode;
    readonly notices: ReactNode;
  }) => (
    <div data-testid="opening-chat">
      {props.status}
      {props.notices}
    </div>
  ),
}));
vi.mock("@/lib/composer/workspace-composer-availability", () => ({
  deriveFolderlessAllowedWorkspaceAvailability: () => ({ disabledHint: null }),
  workspaceComposerCanStart: () => true,
}));
vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
vi.mock("@/hooks/composer/use-workspace-mention-roots", () => ({
  useLandingComposerMentionRoots: () => [],
  useLandingRunWorkingDirectory: () => null,
}));
vi.mock("@/hooks/providers/use-provider-pack-gate", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/providers/use-provider-pack-gate")
  >()),
  useProviderPackGate: () => ({ blocked: false, hint: null, preparing: null }),
  useProviderPackGateForClient: () => ({
    blocked: false,
    hint: null,
    preparing: null,
  }),
}));
vi.mock("@/components/chat/composer/use-profile-eligibility-gate", () => ({
  useProfileEligibilityGate: () => ({
    disabled: false,
    profileLabel: null,
    enablePending: false,
    enableProfile: vi.fn(),
  }),
}));
vi.mock("@/components/chat/composer/provider-reauth-banner", () => ({
  ProviderReauthBanner: (props: {
    readonly providerId: string;
    readonly reason: string | null;
  }) =>
    props.providerId === "claude-code" &&
    props.reason === "provider_unauthenticated" &&
    host.returnBanner !== null ? (
      <host.returnBanner />
    ) : null,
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
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({
    data: host.member,
    refetch: host.readBalance,
  }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-catalogue-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-catalogue-query")
    >()),
    useSandboxCatalogue: () => ({
      data:
        host.poolOnly || host.offersShapes ? POOL_CATALOGUE : { providers: [] },
      isFetching: false,
      isError: false,
      refetch: vi.fn(),
    }),
  }),
);
vi.mock(
  "@/components/settings/hosts/tabs/host-provider-standing",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useHostProviderExistingAuth: () => ({
      fetchingFor: () => false,
      hasExistingAuth: () => false,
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
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({ data: undefined }),
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => host.writePressBinding ?? host.binding,
  useHostClient: () => host.placementClient,
  useHostDirectory: () => ({
    findById: () => null,
    onChange: () => ({ dispose: () => undefined }),
  }),
  useHostRuntimeClient: () => null,
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useOptionalHostClient: () => host.recordClient,
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data:
      host.environments === null
        ? undefined
        : { environments: host.environments },
  }),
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
const providerReads = vi.hoisted(() => ({
  useList:
    vi.fn<(_client: unknown, activity: QueryActivityOptions) => unknown>(),
}));
let providerList:
  | {
      readonly providers: ReadonlyArray<ProviderCliState>;
      readonly profileRecordsEnvironmentId: string | undefined;
    }
  | undefined;
vi.mock(
  "@/hooks/providers/use-providers-list-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/providers/use-providers-list-query")
    >()),
    useProvidersListForClient: providerReads.useList.mockImplementation(() => {
      if (host.providers === undefined) {
        const failed = host.providersStatus === "error";
        return {
          status: failed ? "error" : "pending",
          isStale: false,
          data: undefined,
          dataUpdatedAt: 0,
          isError: failed,
          isPending: !failed,
          isSuccess: false,
          isFetching: false,
          fetchStatus: "idle" as const,
        };
      }
      const status = host.providersStatus;
      if (
        providerList?.providers !== host.providers ||
        providerList.profileRecordsEnvironmentId !== host.environment
      )
        providerList = {
          providers: host.providers,
          profileRecordsEnvironmentId: host.environment,
        };
      return {
        status,
        isStale: host.providersStale,
        data: providerList,
        isFetchedAfterMount: true,
        dataUpdatedAt:
          queryClient.getQueryState(PROVIDERS_LIST_KEY)?.dataUpdatedAt ?? 0,
        isError: status === "error",
        isPending: status === "pending",
        isSuccess: status === "success",
        isFetching: host.providersFetchStatus === "fetching",
        fetchStatus: host.providersFetchStatus,
      };
    }),
  }),
);

export { host, providerReads };

// The person's own pick, as their last run left it.
export const PICK: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-6-astra",
  permissionMode: "supervised",
  reasoningEffort: "low",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

export const NEW_STAGE: StagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "personal" },
  shape: {
    os: "linux",
    cpus: 2,
    memoryMb: 8192,
    diskMb: null,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: null,
  },
  name: "",
  wakeString: null,
};

export const TYPED: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
};

export const TRAYCER_PICK: ChatRunSettings = {
  ...PICK,
  harnessId: "traycer",
  model: "traycer-saved",
  reasoningEffort: null,
};

/** Drafts are kept only under a signed-in account, so sign in before creating one. */
export function signInUserA(): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-a", username: "user-a" },
  });
}

/** The draft's give-back record, as a reload finds it. */
export function signInAndReturnSandbox(draftId: string): void {
  signInUserA();
  useLandingDraftStore.getState().setDraftReturnedSandbox(draftId, {
    target: NEW_STAGE,
    clientRequestId: null,
  });
}

export function render(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  // A signed-in window's composer reads its write binding from the runtime.
  const binding = host.writePressBinding;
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

export function composer(
  draftId: string | null,
  initialSettings: ChatRunSettings | null,
) {
  return (
    <LandingComposer
      draftId={draftId}
      pendingCreateId={draftId === null ? "pending-draft" : null}
      initialSettings={initialSettings}
      workspaceControls={() => null}
    />
  );
}

export function mount(
  draftId: string | null,
  initialSettings: ChatRunSettings | null,
) {
  return render(composer(draftId, initialSettings));
}

function editorHandle(): ComposerPromptEditorHandle {
  const editorIncarnation = createComposerEditorIncarnation();
  return {
    isReady: () => true,
    getEditorIncarnation: () => editorIncarnation,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => host.editorJSON ?? TYPED,
    isEmpty: () => false,
    clear: host.clearEditor,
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

export function draftById(draftId: string) {
  return useLandingDraftStore.getState().drafts.find((d) => d.id === draftId);
}

export function draftSettings(draftId: string): ChatRunSettings | null {
  return draftById(draftId)?.settings ?? null;
}

export function toolbar(): ComposerToolbarStore {
  if (host.toolbar === null) throw new Error("the composer did not mount");
  return host.toolbar;
}

export function lastRunSettings() {
  return useComposerRunSettingsStore.getState().getGlobalRunSettings(HOST_ID);
}

export const PROVIDERS_LIST_KEY = queryKeys.hostMethod<
  HostRpcRegistry,
  "providers.list"
>(HOST_ID, "providers.list", { native: null });

export const POOL_CATALOGUE = readinessCatalogue({
  warm: 0,
  coldCreateMeasuredMs: 60_000,
});

beforeEach(() => {
  host.poolOnly = false;
  host.offersShapes = false;
  host.member = null;
  localStorage.clear();
  host.toolbar = null;
  host.editContent = null;
  host.authored = () => undefined;
  host.editorJSON = null;
  host.installEditorDuringRender = false;
  host.claudeModelsLoaded = true;
  host.delayGuestHarnesses = false;
  host.environment = undefined;
  host.priority = false;
  host.startOnce = null;
  host.localModels = "luna";
  host.companyModels = "pending";
  host.cloudModels = undefined;
  host.cloudFetching = false;
  host.directoryNamesHost = true;
  host.remoteComputer = null;
  host.renderPicker = false;
  host.returnBanner = null;
  host.traycerHostModels = [
    { slug: "traycer-default", label: "traycer-default" },
  ];
  host.providers = [];
  host.providersStatus = "success";
  host.providersStale = false;
  host.providersFetchStatus = "idle";
  host.writePressBinding = null;
  host.realSubmit = null;
  host.realBeginTask = null;
  host.placementHostId = null;
  host.placementClient = null;
  host.placementAdmits = true;
  queryClient.removeQueries({ queryKey: PROVIDERS_LIST_KEY, exact: true });
  host.readBalance
    .mockReset()
    .mockResolvedValue({ data: null, isError: false });
  host.startTask.mockReset();
  host.retryOpening.mockReset();
  host.startTask.mockImplementation(
    (args: LandingStagedSandboxTaskArgs): null => {
      args.hand("epic-new", host.placementHostId ?? HOST_ID);
      return null;
    },
  );
  host.admission.mockReset();
  host.submittedHost.mockReset();
  host.submit.mockReset();
  host.clearEditor.mockReset();
  usePendingSandboxSendStore.setState({ sends: {} });
  host.harnesses = {
    harnesses: [
      { id: "claude", available: true },
      { id: "codex", available: false },
      { id: "traycer", available: false },
    ],
  };
  host.harnessesUpdatedAt = 0;
  useStagedSandboxStore.setState({ bySurface: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useComposerHarnessMemoryStore.getState().resetForTests();
  useComposerRunSettingsStore.getState().resetForTests();
  useComposerRunSettingsStore.getState().setGlobalRunSettings(HOST_ID, PICK, 1);
  useWorktreeIntentStagingStore.getState().resetForTests();
});

afterEach(() => {
  resources.stopHeldLandingSends?.();
  resources.stopHeldLandingSends = null;
  for (const dispose of actionTestDisposers) dispose();
  actionTestDisposers.clear();
  vi.useRealTimers();
  cleanup();
  draftRuntimeRegistry.resetForTesting();
  useInitialChatHandoffStore.getState().resetForTests();
  resetNegotiatedManifests();
  resources.signIn?.dispose();
  resources.signIn = null;
  resources.accountHost?.queryClient.clear();
  resources.accountHost = null;
  host.writePressBinding = null;
  host.placementHostId = null;
  host.placementClient = null;
  bindAccountPreferences(null);
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

function accountProfile(input: {
  readonly profileId: string;
  readonly kind: "ambient" | "managed";
  readonly label: string;
  readonly authenticated: boolean;
}): ProviderProfile {
  return {
    profileId: input.profileId,
    enabled: true,
    kind: input.kind,
    authType: "oauth",
    label: input.label,
    auth: {
      status: input.authenticated ? "authenticated" : "unauthenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
    accentColor: null,
  };
}

export function claudeListing(input: {
  readonly terminalSignedIn: boolean;
  readonly signedInProfileIds: readonly string[];
}): ProvidersListResponse["providers"][number] {
  return {
    ...providerRow("claude-code", null),
    localSignIn: {
      status: input.terminalSignedIn ? "signed-in" : "signed-out",
      needsSignIn: !input.terminalSignedIn,
    },
    auth: {
      status: input.terminalSignedIn ? "authenticated" : "unauthenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    profiles: [
      accountProfile({
        profileId: "terminal-login",
        kind: "ambient",
        label: "Terminal",
        authenticated: input.terminalSignedIn,
      }),
      ...input.signedInProfileIds.map((profileId, index) =>
        accountProfile({
          profileId,
          kind: "managed",
          label: index === 0 ? "Work" : "Home",
          authenticated: true,
        }),
      ),
    ],
  };
}

export function publishProviders(providers: readonly ProviderCliState[]): void {
  host.providers = providers;
  queryClient.setQueryData(PROVIDERS_LIST_KEY, { providers });
}

export function bindLandingActions(account: AccountHost) {
  const useActualActions = actualActionHook.current;
  if (useActualActions === null)
    throw new Error("real landing composer actions were not loaded");
  const { result: actions } = renderHook(
    () =>
      useActualActions({
        resolvedHostId: account.hostId,
        client: account.client,
        hostLabel: "Local",
        isPinned: false,
        namedHostDead: false,
      }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={account.queryClient}>
          {children}
        </QueryClientProvider>
      ),
    },
  );
  host.realSubmit = (args) => actions.current.submit(args);
  host.realBeginTask = (args) => actions.current.beginTask(args);
}

export async function handOffDraft(signal: AbortSignal, harness: StartHarness) {
  return handOffStart(signal, harness, NEW_STAGE);
}
export async function handOffStart(
  signal: AbortSignal,
  harness: StartHarness,
  target: StagedSandboxTarget,
) {
  const guest = resources.accountHost?.hostId ?? "guest-awake";
  const ready = vi.fn(() => true);
  const capture = vi
    .spyOn(remoteSessions, "captureReadyRemoteSession")
    .mockImplementation(
      (id, user) => () => id === guest && user === "user-a" && ready(),
    );
  onTestFinished(() => {
    capture.mockRestore();
  });
  const signIn = await createRealSignInBinding();
  resources.signIn = signIn;
  host.writePressBinding = signIn.binding;
  if (resources.accountHost) resources.accountHost.signIn("user-a");
  else signInUserA();
  const bound = await openBoundLandingWindow(signal, {
    accountId: "user-a",
    windowId: "start-once",
    directory: null,
    bindSends: true,
  });
  host.startOnce = harness;
  const row = { id: harness, available: true, enabled: true, error: null };
  host.harnesses = { harnesses: [row] };
  const settings = {
    ...PICK,
    harnessId: harness,
    model: START_MODELS[harness].slug,
    serviceTier: host.priority ? "priority" : null,
  };
  const draft = useLandingDraftStore.getState();
  const id = draft.createDraft(settings);
  const saved = { settings, followsDefault: true };
  useComposerRunSettingsStore.getState().setLandingDraftRunSelection(id, saved);
  const readSaved = () =>
    selectLandingDraftRunSelection(useComposerRunSettingsStore.getState(), id);
  draft.setDraftContent(id, TYPED, { from: 1, to: 1 });
  const stage = useStagedSandboxStore.getState();
  stage.stage(SURFACE, target);
  stage.report(SURFACE, {
    phase: "creating",
    ownerId: id,
    draftStart: true,
    clientRequestId: "start-once",
  });
  const view = mount(id, settings);
  act(() => {
    host.installEditor?.();
    host.snapshot?.();
  });
  const read = () => {
    const send = screen.getByRole("button", { name: "Send" });
    const model = screen.getByRole("button", {
      name: /luna|astra|Select model/i,
    });
    return {
      label: model.getAttribute("aria-label"),
      disabled:
        send.hasAttribute("disabled") ||
        send.getAttribute("aria-disabled") === "true",
      slug: toolbar().getState().selection.modelSlug,
    };
  };
  const redraw = () => view.rerender(composer(id, settings));
  redraw();
  const before = read();
  act(() => {
    // An already installed pack needs no installation or reconnect refresh.
    host.providers =
      harness === "copilot"
        ? [providerRow("copilot", { status: "installed" })]
        : undefined;
    host.localModels = "pending";
    host.placementHostId = guest;
    host.placementClient =
      resources.accountHost?.client ??
      signIn.binding.hostClient.createRequesterForHostId(guest);
    stage.report(SURFACE, {
      phase: "handoff",
      createdHostId: guest,
      createdSandboxId: "sandbox-awake",
      handedOffSandboxId: "sandbox-awake",
    });
  });
  redraw();
  expect(toolbar().getState().catalog.hostId).toBe(guest);
  expect(readStagedSandbox(SURFACE)).toBeNull();
  const pending = read();
  expect(readSaved()).toMatchObject(saved);
  const answerProviders = (account: "company" | "signed-out") => {
    const provider: ProvidersListResponse["providers"][number] = {
      ...providerRow("codex", null),
      localSignIn: { status: "signed-out", needsSignIn: true },
      profiles:
        account === "signed-out"
          ? []
          : [
              accountProfile({
                profileId: "company",
                kind: "managed",
                label: "Company",
                authenticated: true,
              }),
            ],
    };
    host.providers = [provider];
    redraw();
  };
  return {
    id,
    view,
    ready,
    bound,
    before,
    pending,
    read,
    answerProviders,
    redraw,
    saved,
    readSaved,
    signIn,
  };
}

export const waitingName = "Waiting for accounts. Press to cancel";
export function pressSend() {
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  return screen.getByRole("button", { name: waitingName });
}

export async function recordingGuest(signal: AbortSignal) {
  const requests: unknown[] = [];
  const messages: unknown[] = [];
  const ids = new Set<string>();
  const account = createAccountHost({
    "epic.create": (request) => {
      if (!request.chat?.initialMessage)
        throw new Error("missing first message");
      const { messageId, clientActionId, ...payload } =
        request.chat.initialMessage;
      ids.add(messageId);
      ids.add(clientActionId);
      requests.push({
        ...request,
        chat: { ...request.chat, initialMessage: payload },
      });
      messages.push(payload);
      return { roomInfo: null, task: null };
    },
    "epic.getTaskContexts": ({ taskIds }) => ({
      tasks: Object.fromEntries(
        taskIds.map((taskId) => [
          taskId,
          { status: "confirmed-absent" as const },
        ]),
      ),
    }),
  });
  resources.accountHost = account;
  recordNegotiatedHostManifest(account.hostId, {
    "epic.create": { major: 1, minor: 2 },
    "epic.getTaskContexts": { major: 1, minor: 5 },
  });
  const { id, view, saved, signIn, answerProviders, redraw } =
    await handOffDraft(signal, "codex");
  vi.spyOn(signIn.auth, "readHostOwnership").mockResolvedValue({
    kind: "ok",
    host: {
      hostId: account.hostId,
      owner: { kind: "user", id: "user-a" },
      kind: "personal",
      sharingGeneration: null,
      environmentId: null,
    },
  });
  resources.stopHeldLandingSends = startHeldLandingSends({
    clientFor: (hostId) => (hostId === account.hostId ? account.client : null),
  });
  await flushLandingDraftProjection();
  bindLandingActions(account);
  const removed = Promise.withResolvers<void>();
  onTestFinished(
    useLandingDraftStore.subscribe(() => {
      if (!draftById(id)) removed.resolve();
    }),
  );
  return {
    requests,
    messages,
    ids,
    account,
    id,
    view,
    saved,
    answerProviders,
    redraw,
    removed,
  };
}
