/* oxlint-disable react/only-export-components -- Test harness exports helpers alongside its JSX fixtures. */
/**
 * Shared setup for the chat-tile-startup-handoff test files. Text typed while
 * the window starts, through the real tile surfaces: the keeper,
 * `ChatLowerInteractionSurfaces` under its tile context, the real
 * `ChatComposer`, its draft hook, the draft store and the editor. Only the
 * host and cloud reads around the composer are answered, as in
 * `chat-composer-draft-address.test.tsx`.
 */
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import type { GuiHarnessOption } from "@traycer/protocol/host/index";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import {
  installComposerWebLocks,
  removeComposerWebLocks,
  type ComposerWebLocks,
} from "@/stores/composer/__tests__/composer-web-locks-fixture";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

const answers = vi.hoisted(() => ({
  harnesses: [] as ReadonlyArray<GuiHarnessOption>,
  providers: [] as ReadonlyArray<ProviderCliState>,
  catalogue: undefined as SandboxCatalogue | undefined,
  catalogueFetching: false,
  refetchCatalogue: vi.fn(),
  /** Whether the tab host answers its model lists; a resting sandbox doesn't. */
  tabHostAnswersModels: true,
  /** The cloud catalog's Traycer models, `undefined` while unread. */
  cloudTraycerModels: undefined as ReadonlyArray<unknown> | undefined,
  openedTiles: [] as TileOpenIntent[],
  tabHostId: "serving-host",
  submitDraft: vi.fn<() => void>(),
  /** What the composer tells the person when its provider is signed out. */
  signedOutToast: vi.fn<(message: string) => void>(),
  /** Whether the shell stand-in also draws the composer's toolbar. */
  showToolbar: false,
  openRequests: [] as ReadonlyArray<ChatRequest>,
  authoredEdits: [] as Array<{ epicId: string; chatId: string }>,
  submit: null as {
    readonly sendDisabled: boolean;
    readonly sendDisabledHint: string | null;
    readonly toolbarStore: ComposerToolbarStore;
  } | null,
}));

vi.mock("@/components/chat/use-open-chat-requests", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/chat/use-open-chat-requests")
  >()),
  useOpenChatRequests: () => answers.openRequests,
}));

function modelOption(harnessId: string, slug: string) {
  return {
    harnessId,
    slug,
    label: slug,
    description: null,
    isDefault: true,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata: {},
  };
}

// Stable references: a fresh list per render pushes a new catalog each time.
const MODELS: Readonly<Record<string, { readonly models: unknown[] }>> = {
  traycer: { models: [modelOption("traycer", "claude-sonnet-5.5")] },
  codex: { models: [modelOption("codex", "gpt-6.1-sol")] },
  claude: { models: [modelOption("claude", "sonnet")] },
};

// The serving host's own lists - the person's machine, not the sandbox.
vi.mock(
  "@/hooks/harnesses/use-gui-harness-catalog",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/harnesses/use-gui-harness-catalog")
    >()),
    useGuiHarnessCommandsQuery: () => ({ data: undefined }),
    useGuiHarnessCatalogForClient: () => ({ harnesses: [], models: new Map() }),
    useRefreshHarnessCatalogForClient: () => () => undefined,
    useGuiHarnessesQueryForClient: () => ({
      data: { harnesses: answers.harnesses },
    }),
    useGuiHarnessModelsQueryForClient: (
      _client: unknown,
      harnessId: string,
    ) => ({
      data: answers.tabHostAnswersModels ? MODELS[harnessId] : undefined,
    }),
  }),
);
// The cloud catalog: the Traycer models every sandbox runs.
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: () => ({ data: answers.cloudTraycerModels }),
}));
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({
    data: { providers: answers.providers },
  }),
}));
vi.mock("@/hooks/providers/use-tab-providers-list-query", () => ({
  useTabProvidersList: () => ({ data: { providers: answers.providers } }),
}));
// The cloud catalogue: which agents sandboxes run.
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    data: answers.catalogue,
    isFetching: answers.catalogueFetching,
    refetch: answers.refetchCatalogue,
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxHostListed: () => false,
  useSandboxRow: () => undefined,
  // The chat's own sandboxes row: none of these chats has one.
  useSandboxListSelection: () => ({ data: undefined }),
}));
// The tile-open seam: the terminal the refusal opens is recorded, not drawn.
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: (intent: TileOpenIntent) => {
      answers.openedTiles.push(intent);
      return null;
    },
  }),
}));
vi.mock("@/hooks/environment/use-environment-reads", () => ({
  useEnvironmentStatusRead: () => ({
    supported: true,
    data: { principal: { kind: "personal" } },
    isError: false,
  }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: { environments: [] } }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
}));
vi.mock("@/hooks/command-palette/use-register-composer-controls", () => ({
  useRegisterFocusedComposerControls: () => undefined,
}));
vi.mock("@/hooks/providers/use-resolved-seeded-profile-id", () => ({
  useResolvedSeededProfileId: (_harnessId: string, profileId: string | null) =>
    profileId,
}));
vi.mock("@/hooks/providers/use-providers-set-profile-enabled-mutation", () => ({
  useProvidersSetProfileEnabledForClient: () => ({ mutate: () => undefined }),
  useProviderProfileEnablementPending: () => () => false,
}));

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: (message: string) => answers.signedOutToast(message),
}));

vi.mock("../use-chat-composer-submit", () => ({
  useChatComposerSubmit: (args: {
    readonly sendDisabled: boolean;
    readonly sendDisabledHint: string | null;
    readonly toolbarStore: ComposerToolbarStore;
  }) => {
    answers.submit = {
      sendDisabled: args.sendDisabled,
      sendDisabledHint: args.sendDisabledHint,
      toolbarStore: args.toolbarStore,
    };
    return {
      submitDraft: () => answers.submitDraft(),
      steerConflict: {
        open: false,
        onOpenChange: () => undefined,
        onRestart: () => undefined,
        changed: null,
      },
      annotationPreparationPending: false,
    };
  },
}));
vi.mock("../provider-reauth-banner", () => ({
  ProviderReauthBanner: () => <div data-testid="provider-reauth-banner" />,
}));

// Incidental to the gates: the editor, the draft, the attachment pipeline and
// every surface beside the composer.
vi.mock("@/hooks/chats/use-chat-prestart-runtime", () => ({
  useChatPrestartRuntime: () => ({ mutate: () => undefined }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/auto-mode/use-auto-judge-billing", () => ({
  useAutoJudgeBilling: () => null,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => false,
  useHostMethodSupport: () => false,
  useNegotiatedStreamMethodVersion: () => null,
  useHostMethodSchemaVersion: (hostId: string | null, method: string) => {
    if (hostId === null) return null;
    if (method === "epic.create" || method === "epic.createChat")
      return { major: 1, minor: 4 };
    if (method === "epic.updateChatRunSettings") return { major: 1, minor: 3 };
    return null;
  },
}));
vi.mock("../picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
vi.mock("@/lib/layout-overrides", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/layout-overrides")>()),
  useReadingWidthStyle: () => ({ className: "", maxWidth: "100%" }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ fileDrops: {} }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({ getActiveHostId: () => answers.tabHostId }),
}));
vi.mock(
  "@/components/epic-canvas/hooks/use-tab-host-id",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/hooks/use-tab-host-id")
    >()),
    useTabHostId: () => answers.tabHostId,
  }),
);
vi.mock("@/hooks/composer/use-workspace-mention-roots", () => ({
  useWorkspaceMentionRoots: () => [],
}));
// No task session: the real hook answers its fallback.
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: <T extends string | number | boolean | null>(
    _selector: unknown,
    fallback: T,
  ): T => fallback,
}));
vi.mock("@/lib/epic-selectors", () => ({
  useRegisteredEpicTitle: () => null,
}));
vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationPreparing: false,
  }),
}));
vi.mock("@/hooks/composer/use-composer-paste", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/composer/use-composer-paste")
  >()),
  isAttachmentIngestPending: () => false,
  useComposerHashPaste: () => ({
    onPaste: () => undefined,
    onDrop: () => undefined,
    onDragOver: () => undefined,
    onDragEnter: () => undefined,
    onDragLeave: () => undefined,
    attachImageFiles: () => undefined,
    attachFiles: () => undefined,
    resumeFileUpload: null,
    dragOverlayVariant: null,
    isIngestingImages: false,
    isResolvingFilePaths: false,
    isAttachingFiles: false,
    runPendingImageJob: () => undefined,
  }),
}));
vi.mock("@/hooks/composer/use-composer-pending-image-ingest", () => ({
  useComposerPendingImageIngest: () => ({
    ingestPastedComposerImages: () => undefined,
    reingestPendingImages: () => undefined,
    noteContentImages: () => undefined,
  }),
}));
vi.mock("../use-composer-reingest-on-replacement", () => ({
  useComposerReingestOnReplacement: () => undefined,
}));
vi.mock("../use-profile-rate-limit-switch-prompt", () => ({
  useProfileRateLimitSwitchPrompt: () => ({
    kind: "hidden",
    dismiss: () => undefined,
  }),
}));
vi.mock(
  "@/components/chat/fallback/use-settled-routing-card-offers-switch",
  () => ({ useComposerRateLimitAdvisory: () => null }),
);
vi.mock("@/hooks/providers/use-refresh-providers-list-on-turn", () => ({
  useRefreshProvidersListOnTurn: () => undefined,
}));
vi.mock("../use-task-profile-rate-limit-switch", () => ({
  useTaskProfileRateLimitSwitch: () => ({
    affectedChatCount: 0,
    switchOtherTaskChats: () => undefined,
  }),
}));
vi.mock("@/components/chat/fallback/chat-composer-fallback-banners", () => ({
  ChatComposerFallbackBanners: () => null,
}));
vi.mock("@/components/onboarding/first-task-guide", () => ({
  FirstTaskChatGuide: () => null,
}));
vi.mock("../composer-attachment-drop-zone", () => ({
  ComposerAttachmentDropZone: (props: { readonly children: ReactNode }) =>
    props.children,
}));
// The shell keeps only its attachment strip and editor slots: the toolbar and
// menus around it need a host runtime and say nothing about where a draft is
// saved.
vi.mock("@/components/home/composer/composer-shell", () => ({
  ComposerShell: (props: {
    readonly attachmentsStrip: ReactNode;
    readonly editor: ReactNode;
    readonly toolbar: ReactNode;
  }) => (
    <>
      {props.attachmentsStrip}
      {props.editor}
      {answers.showToolbar ? props.toolbar : null}
    </>
  ),
}));
vi.mock("@/components/chat/segments/steer-settings-conflict-dialog", () => ({
  SteerSettingsConflictDialog: () => null,
}));

vi.mock("@/components/chat/chat-lower-dock", () => ({
  ChatLowerDock: () => <div data-testid="live-lower-row" />,
}));
vi.mock("@/components/chat/chat-stop-children-dialog", () => ({
  StopChildrenDialog: () => null,
}));
vi.mock("@/components/chat/composer/team-epic-personal-line", () => ({
  TeamEpicPersonalLine: () => null,
}));
vi.mock("@/hooks/agent/use-agent-stop-controls", () => ({
  useAgentStopControls: () => ({ self: null, descendants: [] }),
}));
vi.mock("@/hooks/agent/use-stop-agent-mutation", () => ({
  useAgentStop: () => ({ mutate: () => undefined }),
}));
// Keep the auth store unified with the mocked composer-draft-store across
// `vi.resetModules()`, since Vitest caches `vi.mock` factories per file.
vi.mock("@/stores/auth/auth-store", async (importOriginal) =>
  importOriginal<typeof import("@/stores/auth/auth-store")>(),
);
// The authored-edit seam is observed at the module boundary and still runs.
vi.mock("@/stores/composer/composer-draft-store", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/stores/composer/composer-draft-store")
    >();
  return {
    ...actual,
    recordComposerAuthoredEdit: (
      address: Parameters<typeof actual.recordComposerAuthoredEdit>[0],
    ) => {
      answers.authoredEdits.push(address);
      actual.recordComposerAuthoredEdit(address);
    },
  };
});

type StartupKeys = typeof import("@/lib/composer/startup-keys");
export type Surfaces =
  typeof import("@/components/epic-canvas/renderers/chat-tile-lower-surfaces");
type Placement = typeof import("../restored-chat-composer");
type ContextModule = typeof import("../composer-startup-text-context");
type DraftMirrorModule = typeof import("@/lib/drafts/draft-mirror-coordinator");
type DraftStoreModule = typeof import("@/stores/composer/composer-draft-store");
type AuthStoreModule = typeof import("@/stores/auth/auth-store");
type FallbackModule =
  typeof import("@/components/chat/fallback/fallback-state");
type TooltipModule = typeof import("@/components/ui/tooltip");
type ReadyModule =
  typeof import("@/lib/composer/workspace-composer-availability");
type StartupChatTile = import("@/lib/composer/startup-keys").StartupChatTile;
type RestoredChatDraft =
  import("@/lib/composer/restored-chat-draft").RestoredChatDraft;
type BoundRestoredChatDraft =
  import("@/lib/composer/restored-chat-draft").BoundRestoredChatDraft;
type SurfaceProps =
  import("@/components/epic-canvas/renderers/chat-tile-lower-surfaces").ChatLowerInteractionSurfacesProps;
export type PendingInterviewView =
  import("@/components/epic-canvas/renderers/chat-tile-types").PendingInterviewView;

export const EPIC = "epic-1";
export const CHAT = "chat-1";
export const USER = "user-1";
export const TILE: StartupChatTile = {
  epicId: EPIC,
  chatId: CHAT,
  viewTabId: "tab-1",
  tileInstanceId: "tile-1",
};
export const RESTORED_BINDING: BoundRestoredChatDraft = {
  tile: TILE,
  hostId: answers.tabHostId,
  canRetain: () => true,
  mayConfirm: () => true,
  mayEdit: () => true,
  mayKeep: () => true,
};

let keys: StartupKeys;
export let Surfaces: Surfaces["ChatLowerInteractionSurfaces"];
export let RestoredChatComposerOwner: Placement["RestoredChatComposerOwner"];
export let ChatLowerDock: Placement["ChatLowerDock"];
let RestoredChatComposerSnapshot: Placement["RestoredChatComposerSnapshot"];
export let TileContext: ContextModule["ComposerStartupTileContext"];
export let draftStore: DraftStoreModule;
export let composerLocks: ComposerWebLocks;
let resetDraftMirrorCoordinatorForTests: DraftMirrorModule["resetDraftMirrorCoordinatorForTests"];
export let bindComposerDraftHost: DraftMirrorModule["bindComposerDraftHost"];
export let chatDraftKey: typeof import("@/lib/drafts/chat-draft-address").chatDraftKey;
let useAuthStore: AuthStoreModule["useAuthStore"];
let noProviderFallback: FallbackModule["NO_PROVIDER_FALLBACK"];
export let TooltipProvider: TooltipModule["TooltipProvider"];
let composerReady: ReadyModule["WORKSPACE_COMPOSER_READY"];
export let harnessRow: typeof import("@/lib/sandboxes/__tests__/pending-send-fixtures").harnessRow;
export let providerRow: typeof import("@/lib/sandboxes/__tests__/pending-send-fixtures").providerRow;
export let seen: KeyboardEvent[] = [];
const noteKey = (event: KeyboardEvent): void => {
  seen.push(event);
};

// The first import of the chat's surfaces transforms every file under them,
// which on a busy machine takes longer than a hook may. So it happens as the
// test file loads; each test then imports instances of its own from the
// transformed files.
await import("@/components/epic-canvas/renderers/chat-tile-lower-surfaces");
await import("../restored-chat-composer");

export function installChatTileStartupHandoffHooks(): void {
  beforeEach(async () => {
    // The keeper starts once per window: each test gets one of its own, and
    // the composer imports the same module instance.
    vi.resetModules();
    keys = await import("@/lib/composer/startup-keys");
    ({ ChatLowerInteractionSurfaces: Surfaces } =
      await import("@/components/epic-canvas/renderers/chat-tile-lower-surfaces"));
    ({
      RestoredChatComposerOwner,
      ChatLowerDock,
      RestoredChatComposerSnapshot,
    } = await import("../restored-chat-composer"));
    ({ ComposerStartupTileContext: TileContext } =
      await import("../composer-startup-text-context"));
    draftStore = await import("@/stores/composer/composer-draft-store");
    ({ resetDraftMirrorCoordinatorForTests } =
      await import("@/lib/drafts/draft-mirror-coordinator"));
    ({ bindComposerDraftHost } =
      await import("@/lib/drafts/draft-mirror-coordinator"));
    ({ chatDraftKey } = await import("@/lib/drafts/chat-draft-address"));
    ({ useAuthStore } = await import("@/stores/auth/auth-store"));
    ({ NO_PROVIDER_FALLBACK: noProviderFallback } =
      await import("@/components/chat/fallback/fallback-state"));
    ({ TooltipProvider } = await import("@/components/ui/tooltip"));
    ({ WORKSPACE_COMPOSER_READY: composerReady } =
      await import("@/lib/composer/workspace-composer-availability"));
    ({ harnessRow, providerRow } =
      await import("@/lib/sandboxes/__tests__/pending-send-fixtures"));
    composerLocks = installComposerWebLocks();
    window.localStorage.clear();
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: USER, userName: "Alice", email: "alice@example.com" },
      contextMetadata: { userId: USER, username: USER },
    });
    await draftStore.useComposerDraftStore.persist.rehydrate();
    draftStore.useComposerDraftStore.setState({
      drafts: {},
      pendingSubmittedDraftDeletes: {},
    });
    answers.harnesses = [harnessRow("traycer", {})];
    answers.providers = [];
    answers.catalogue = undefined;
    answers.cloudTraycerModels = undefined;
    answers.authoredEdits = [];
    answers.submitDraft.mockClear();
    answers.signedOutToast.mockClear();
    answers.showToolbar = false;
    answers.openRequests = [];
    committedSettings = null;
    keys.keepStartupKeys(window);
    keys.bindStartupKeysToChat(TILE);
    keys.bindStartupKeysToAccount(USER);
    seen = [];
    window.addEventListener("keydown", noteKey);
  });

  afterEach(async () => {
    cleanup();
    keys.dropStartupKeys();
    window.removeEventListener("keydown", noteKey);
    resetDraftMirrorCoordinatorForTests();
    window.localStorage.clear();
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
    await composerLocks.idle();
    removeComposerWebLocks();
  });
}

/** The chat's own saved settings, once the host has answered; `null` before. */
let committedSettings: ChatRunSettings | null = null;

export function surfaceProps(
  snapshotLoaded: boolean,
  options:
    | {
        readonly canAct?: boolean;
        readonly messageInput?: boolean;
        readonly pendingInterview?: PendingInterviewView | null;
        readonly restoredDraft?: RestoredChatDraft | null;
      }
    | undefined,
): SurfaceProps {
  return {
    epicId: EPIC,
    viewTabId: TILE.viewTabId,
    chatId: CHAT,
    hostId: "host-1",
    runtime: {
      snapshotLoaded,
      restoredDraft: snapshotLoaded ? null : (options?.restoredDraft ?? null),
    },
    access: {
      isCopy: false,
      isViewer: false,
      canAct: options?.canAct ?? true,
      readOnlyNotice: null,
      messageInput: options?.messageInput ?? true,
      sandboxesReadOnly: false,
      accessPending: false,
      onRetryAccess: undefined,
    },
    turn: {
      activeTurnStatus: null,
      stopDisabled: true,
      onStopTurn: () => null,
      steerCapable: false,
      steerProtocolSupported: true,
      autoPermissionModeProtocolSupported: null,
      ultracodeProtocolSupported: false,
      getDraftBlobBridgeSupported: () => false,
      getActiveTurnForSteer: () => null,
      getStopConfirmationTarget: () => ({
        turnId: null,
        revision: 0,
        connectionEpoch: 0,
      }),
    },
    interview: {
      pending: options?.pendingInterview ?? null,
      isBusy: false,
      unanswerable: [],
      unanswerableBusy: false,
      onAnswer: () => null,
      onSkip: () => null,
      onFork: null,
      highlightedBlockId: null,
    },
    approvals: {
      pendingFileEditApprovals: [],
      pendingApprovals: [],
      onFileEditDecision: () => undefined,
      onApprovalDecision: () => undefined,
      highlightedApprovalId: null,
      ruleDraftWorkspace: { remote: null, branch: null },
      onOpenSettings: () => undefined,
    },
    queue: {
      editingItem: null,
      editingItemId: null,
      editChangesWorkspace: false,
      editFoldersBlocked: false,
      value: { status: "idle", items: [] },
      onEdit: () => undefined,
      onCancel: () => undefined,
      onAbortSteer: () => undefined,
      onCancelEdit: () => undefined,
      onStopBackgroundItem: () => null,
      onStopAllBackgroundItems: () => null,
      onStopBackgroundSession: () => null,
      onReorder: () => undefined,
      onLegacyResume: null,
      onSteerNow: () => undefined,
    },
    composer: {
      sessionSettingsSeed: committedSettings,
      supplyFiles: () => null,
      fallbackSettingsSeed: null,
      nodeId: CHAT,
      isActive: true,
      mentionRoots: [],
      runWorkingDirectory: null,
      fallbackToGlobalMentionRoots: false,
      currentEpicId: EPIC,
      onSubmitMessage: () => true,
      onSideChat: () => false,
      onSettingsChange: null,
      workspaceControls: null,
      workspaceAvailability: composerReady,
      onClone: () => undefined,
      onContinueOnTeamHosts: () => undefined,
    },
    todo: null,
    codexGoal: null,
    restoreContext: {
      accessRole: "owner",
      activeHostId: "host-1",
      activeTurnStatus: null,
      localSnapshotsClearedAt: null,
      restore: null,
      restoreActionPending: false,
      restoreCheckpoint: () => null,
      accumulatedFileChanges: [],
      undeliveredChangeCount: 0,
      accumulatedSetComplete: true,
      revertFileChanges: () => null,
    },
    providerFallback: noProviderFallback,
    backgroundItems: undefined,
    backgroundStopPendingTaskIds: new Set(),
    backgroundStopAllPending: false,
    backgroundSessionStopPending: false,
    onBackgroundItemClick: () => undefined,
    subagentView: null,
  };
}

export function tileUi(
  tile: StartupChatTile,
  snapshotLoaded: boolean,
  options: Parameters<typeof surfaceProps>[1],
): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <TileContext value={tile}>
          <Surfaces {...surfaceProps(snapshotLoaded, options)} />
        </TileContext>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export function restoredPlacementUi(
  verdict: "pending" | "writable" | "refused",
  hasLiveSlot: boolean,
  pendingInterview: PendingInterviewView | null,
): ReactNode {
  return restoredPlacementAtPresentation(
    verdict,
    hasLiveSlot,
    pendingInterview,
    true,
  );
}

export function restoredPlacementAtPresentation(
  verdict: "pending" | "writable" | "refused",
  hasLiveSlot: boolean,
  pendingInterview: PendingInterviewView | null,
  livePresented: boolean,
): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <RestoredChatComposerOwner
          binding={RESTORED_BINDING}
          showPending
          liveRouteMatches
          livePresented={livePresented}
          maySettle
          liveReadOnly={false}
          composing={false}
        >
          <RestoredChatComposerSnapshot tile={TILE} verdict={verdict} />
          {hasLiveSlot ? (
            <ChatLowerDock tile={TILE} onElement={() => undefined}>
              <TileContext value={TILE}>
                <Surfaces
                  {...surfaceProps(verdict !== "pending", {
                    restoredDraft: { mayEdit: () => true },
                    pendingInterview,
                  })}
                />
              </TileContext>
            </ChatLowerDock>
          ) : null}
        </RestoredChatComposerOwner>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/** The dock's children as the person sees them, top to bottom. */
export function dockOrder(dock: Element): string[] {
  return Array.from(dock.children, (child) => {
    if (child.querySelector("[data-testid='live-lower-row']") !== null)
      return "rows:live";
    return child.querySelector("[role='textbox']") !== null
      ? "editor"
      : "rows:empty";
  });
}

export const queryClient = new QueryClient();

export const address = { epicId: EPIC, chatId: CHAT };

export function savedDraft() {
  return draftStore.selectComposerDraft(
    draftStore.useComposerDraftStore.getState().drafts,
    address,
  );
}

export function savedText(): string {
  const draft = savedDraft();
  return JSON.stringify(draft?.content ?? null);
}

export function keyEvent(
  type: "keydown" | "keyup",
  key: string,
  init: KeyboardEventInit,
): KeyboardEvent {
  return new KeyboardEvent(type, {
    key,
    code: key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
}

export function composerText(): string {
  return screen.getByRole("textbox").textContent;
}

export function setCommittedSettings(next: ChatRunSettings | null): void {
  committedSettings = next;
}

export function clearSeenKeys(): void {
  seen = [];
}

export { answers };
