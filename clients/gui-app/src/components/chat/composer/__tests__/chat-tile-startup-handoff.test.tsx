/**
 * Text typed while the window starts, through the real tile surfaces: the
 * keeper, `ChatLowerInteractionSurfaces` under its tile context, the real
 * `ChatComposer`, its draft hook, the draft store and the editor. Only the
 * host and cloud reads around the composer are answered, as in
 * `chat-composer-draft-address.test.tsx`.
 */
import { useLayoutEffect, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GuiHarnessOption } from "@traycer/protocol/host/index";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import type {
  SandboxCatalogue,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import {
  choiceField,
  inputRequest,
  permissionRequest,
  questionInput,
} from "@/stores/chats/__tests__/request-test-support";

const answers = vi.hoisted(() => ({
  harnesses: [] as ReadonlyArray<GuiHarnessOption>,
  providers: [] as ReadonlyArray<ProviderCliState>,
  catalogue: undefined as SandboxCatalogue | undefined,
  catalogueFetching: false,
  refetchCatalogue: vi.fn(),
  sandboxes: [] as ReadonlyArray<SandboxSummary>,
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
// The cloud's sandbox list, which names an awake sandbox host's sandbox.
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: { sandboxes: answers.sandboxes },
  }),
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
  useHostMethodSchemaVersion: (hostId: string | null, method: string) => {
    if (hostId === null) return null;
    if (method === "epic.create" || method === "epic.createChat")
      return { major: 1, minor: 4 };
    if (method === "epic.updateChatRunSettings") return { major: 1, minor: 2 };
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
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: () => null,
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
// The shell keeps only its editor slot: the toolbar and menus around it need a
// host runtime and say nothing about where a draft is saved.
vi.mock("@/components/home/composer/composer-shell", () => ({
  ComposerShell: (props: {
    readonly editor: ReactNode;
    readonly toolbar: ReactNode;
  }) => (
    <>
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
type Surfaces =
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
type PendingInterviewView =
  import("@/components/epic-canvas/renderers/chat-tile-types").PendingInterviewView;

const EPIC = "epic-1";
const CHAT = "chat-1";
const USER = "user-1";
const TILE: StartupChatTile = {
  epicId: EPIC,
  chatId: CHAT,
  viewTabId: "tab-1",
  tileInstanceId: "tile-1",
};
const RESTORED_BINDING: BoundRestoredChatDraft = {
  tile: TILE,
  hostId: answers.tabHostId,
  canRetain: () => true,
  mayConfirm: () => true,
  mayEdit: () => true,
};

let keys: StartupKeys;
let Surfaces: Surfaces["ChatLowerInteractionSurfaces"];
let RestoredChatComposerOwner: Placement["RestoredChatComposerOwner"];
let ChatLowerDock: Placement["ChatLowerDock"];
let RestoredChatComposerSnapshot: Placement["RestoredChatComposerSnapshot"];
let TileContext: ContextModule["ComposerStartupTileContext"];
let draftStore: DraftStoreModule;
let resetDraftMirrorCoordinatorForTests: DraftMirrorModule["resetDraftMirrorCoordinatorForTests"];
let bindComposerDraftHost: DraftMirrorModule["bindComposerDraftHost"];
let chatDraftKey: typeof import("@/lib/drafts/chat-draft-address").chatDraftKey;
let useAuthStore: AuthStoreModule["useAuthStore"];
let noProviderFallback: FallbackModule["NO_PROVIDER_FALLBACK"];
let TooltipProvider: TooltipModule["TooltipProvider"];
let composerReady: ReadyModule["WORKSPACE_COMPOSER_READY"];
let harnessRow: typeof import("@/lib/sandboxes/__tests__/pending-send-fixtures").harnessRow;
let providerRow: typeof import("@/lib/sandboxes/__tests__/pending-send-fixtures").providerRow;
let seen: KeyboardEvent[] = [];
const noteKey = (event: KeyboardEvent): void => {
  seen.push(event);
};

beforeEach(async () => {
  // The keeper starts once per window: each test gets one of its own, and
  // the composer imports the same module instance.
  vi.resetModules();
  keys = await import("@/lib/composer/startup-keys");
  ({ ChatLowerInteractionSurfaces: Surfaces } =
    await import("@/components/epic-canvas/renderers/chat-tile-lower-surfaces"));
  ({ RestoredChatComposerOwner, ChatLowerDock, RestoredChatComposerSnapshot } =
    await import("../restored-chat-composer"));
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
  window.localStorage.clear();
  draftStore.useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  answers.harnesses = [harnessRow("traycer", {})];
  answers.providers = [];
  answers.catalogue = undefined;
  answers.sandboxes = [];
  answers.cloudTraycerModels = undefined;
  answers.authoredEdits = [];
  answers.submitDraft.mockClear();
  answers.signedOutToast.mockClear();
  answers.showToolbar = false;
  answers.openRequests = [];
  committedSettings = null;
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER, userName: "Alice", email: "alice@example.com" },
  });
  keys.keepStartupKeys(window);
  keys.bindStartupKeysToChat(TILE);
  keys.bindStartupKeysToAccount(USER);
  seen = [];
  window.addEventListener("keydown", noteKey);
});

afterEach(() => {
  cleanup();
  keys.dropStartupKeys();
  window.removeEventListener("keydown", noteKey);
  resetDraftMirrorCoordinatorForTests();
  window.localStorage.clear();
  useAuthStore.setState({ status: "signed-out", profile: null });
});

/** The chat's own saved settings, once the host has answered; `null` before. */
let committedSettings: ChatRunSettings | null = null;

function surfaceProps(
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
      resumeRequested: false,
      keepPausedRequested: false,
      onPause: () => null,
      onResume: () => null,
      onEdit: () => undefined,
      onCancel: () => undefined,
      onAbortSteer: () => undefined,
      onCancelEdit: () => undefined,
      onStopBackgroundItem: () => null,
      onStopAllBackgroundItems: () => null,
      onStopBackgroundSession: () => null,
      onReorder: () => undefined,
      onSteerNow: () => undefined,
    },
    composer: {
      sessionSettingsSeed: committedSettings,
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

function tileUi(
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

function restoredPlacementUi(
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

function restoredPlacementAtPresentation(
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
function dockOrder(dock: Element): string[] {
  return Array.from(dock.children, (child) => {
    if (child.querySelector("[data-testid='live-lower-row']") !== null)
      return "rows:live";
    return child.querySelector("[role='textbox']") !== null
      ? "editor"
      : "rows:empty";
  });
}

const queryClient = new QueryClient();

const address = { epicId: EPIC, chatId: CHAT };

function savedDraft() {
  return draftStore.selectComposerDraft(
    draftStore.useComposerDraftStore.getState().drafts,
    address,
  );
}

function savedText(): string {
  const draft = savedDraft();
  return JSON.stringify(draft?.content ?? null);
}

function keyEvent(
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

function composerText(): string {
  return screen.getByRole("textbox").textContent;
}

describe("text typed before the chat's host answers", () => {
  it("keeps the same editor, parent and text in the dock while the live rows and composer slot arrive", async () => {
    const user = userEvent.setup();
    draftStore.useComposerDraftStore.getState().setSnapshot(
      address,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "saved" }] },
        ],
      },
      null,
    );
    const view = render(restoredPlacementUi("pending", false, null));
    const editor = await screen.findByRole("textbox");
    const parent = editor.parentElement;
    const dock = editor.closest("[data-restored-chat-composer]");
    if (dock === null) throw new Error("the pending editor has no dock");
    expect(dockOrder(dock)).toEqual(["rows:empty", "editor"]);

    await user.click(editor);
    await user.keyboard(" + unsent");
    expect(editor.textContent).toContain("saved + unsent");
    expect(savedText()).not.toContain("unsent");

    view.rerender(restoredPlacementUi("pending", true, null));
    expect(await screen.findByTestId("live-lower-row")).toBeTruthy();

    expect(screen.getByRole("textbox")).toBe(editor);
    expect(editor.parentElement).toBe(parent);
    expect(editor.closest("[data-restored-chat-composer]")).toBe(dock);
    expect(dockOrder(dock)).toEqual(["rows:live", "editor"]);
    expect(document.activeElement).toBe(editor);
    await user.keyboard(" and more");
    expect(editor.textContent).toContain("saved + unsent and more");

    view.rerender(restoredPlacementUi("writable", true, null));

    expect(screen.getByRole("textbox")).toBe(editor);
    expect(editor.parentElement).toBe(parent);
    expect(editor.closest("[data-restored-chat-composer]")).toBe(dock);
    expect(dockOrder(dock)).toEqual(["rows:live", "editor"]);
    expect(savedText()).toContain("saved + unsent and more");
    expect(answers.submit?.sendDisabled).toBe(false);
  });

  describe("a signed-out default provider before the chat's own settings are confirmed", () => {
    function settingsOf(harnessId: "claude" | "codex"): ChatRunSettings {
      return {
        ultracode: false,
        harnessId,
        model: harnessId === "claude" ? "sonnet" : "gpt-6.1-sol",
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      };
    }

    function signedOutCodexAndSignedInClaude(): void {
      answers.harnesses = [harnessRow("claude", {}), harnessRow("codex", {})];
      answers.providers = [
        {
          ...providerRow("claude-code", null),
          auth: {
            status: "authenticated",
            badgeText: null,
            label: null,
            detail: null,
          },
        },
        {
          ...providerRow("codex", null),
          auth: {
            status: "unauthenticated",
            badgeText: null,
            label: null,
            detail: null,
          },
        },
      ];
    }

    it("says nothing about the default provider while pending, nor once the chat confirms a different one", async () => {
      signedOutCodexAndSignedInClaude();
      const view = render(restoredPlacementUi("pending", false, null));
      await screen.findByRole("textbox");

      expect(answers.signedOutToast).not.toHaveBeenCalled();
      expect(screen.queryByTestId("provider-reauth-banner")).toBeNull();

      committedSettings = settingsOf("claude");
      view.rerender(restoredPlacementUi("writable", true, null));
      await screen.findByRole("textbox");

      expect(answers.signedOutToast).not.toHaveBeenCalled();
      expect(screen.queryByTestId("provider-reauth-banner")).toBeNull();
    });

    it("control: the provider the toolbar falls back to is the signed-out one", async () => {
      signedOutCodexAndSignedInClaude();
      render(restoredPlacementUi("pending", false, null));
      await screen.findByRole("textbox");

      expect(answers.submit?.toolbarStore.getState().selection.harnessId).toBe(
        "codex",
      );
    });

    it("control: a signed-out provider the chat itself confirmed still gets the notice and banner", async () => {
      signedOutCodexAndSignedInClaude();
      const view = render(restoredPlacementUi("pending", false, null));
      await screen.findByRole("textbox");

      committedSettings = settingsOf("codex");
      view.rerender(restoredPlacementUi("writable", true, null));

      expect(await screen.findByTestId("provider-reauth-banner")).toBeTruthy();
      expect(answers.signedOutToast).toHaveBeenCalledTimes(1);
      expect(answers.signedOutToast).toHaveBeenCalledWith(
        "Codex is signed out",
      );
    });
  });

  describe("an ordinary chat composer, never pending", () => {
    function savedSettings(
      permissionMode: ChatRunSettings["permissionMode"],
    ): ChatRunSettings {
      return {
        ultracode: false,
        harnessId: "claude",
        model: "sonnet",
        permissionMode,
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      };
    }

    it("keeps its model and access triggers when a new saved seed is echoed", async () => {
      answers.showToolbar = true;
      answers.harnesses = [harnessRow("claude", {})];
      committedSettings = savedSettings("supervised");
      const view = render(tileUi(TILE, true, undefined));
      const model = await screen.findByRole("button", {
        name: "sonnet",
      });
      const access = await screen.findByRole("button", { name: "Supervised" });
      const removed: Node[] = [];
      const watch = new MutationObserver((records) => {
        for (const record of records) removed.push(...record.removedNodes);
      });
      watch.observe(document.body, { childList: true, subtree: true });

      // The person's pick, saved and sent back as the chat's seed.
      committedSettings = savedSettings("full_access");
      view.rerender(tileUi(TILE, true, undefined));
      await screen.findByRole("button", { name: "Full access" });
      watch.disconnect();

      expect(screen.getByRole("button", { name: "sonnet" })).toBe(model);
      expect(screen.getByRole("button", { name: "Full access" })).toBe(access);
      expect(removed.filter((node) => node.contains(model))).toEqual([]);
    });
  });

  it("discards window-local input when access is refused", async () => {
    const user = userEvent.setup();
    const view = render(restoredPlacementUi("pending", false, null));
    const editor = await screen.findByRole("textbox");

    await user.click(editor);
    await user.keyboard("unsent after refusal");
    expect(editor.textContent).toContain("unsent after refusal");

    view.rerender(restoredPlacementUi("refused", false, null));

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(savedDraft()).toBeUndefined();
    expect(draftStore.collectComposerDirtyWrites()).toEqual([]);
    expect(answers.submitDraft).not.toHaveBeenCalled();
  });

  it("does not restore unconfirmed text into a new window editor", async () => {
    const user = userEvent.setup();
    const windowBefore = render(restoredPlacementUi("pending", false, null));
    const original = await screen.findByRole("textbox");
    await user.click(original);
    await user.keyboard("old window only");
    expect(original.textContent).toContain("old window only");
    windowBefore.unmount();

    render(restoredPlacementUi("pending", false, null));
    const next = await screen.findByRole("textbox");
    expect(next).not.toBe(original);
    expect(next.textContent).not.toContain("old window only");
    expect(savedDraft()).toBeUndefined();
    expect(draftStore.collectComposerDirtyWrites()).toEqual([]);
  });

  it("keeps a confirmed editor and lower row mounted while its pane is hidden", async () => {
    const user = userEvent.setup();
    const view = render(restoredPlacementUi("pending", true, null));
    const editor = await screen.findByRole("textbox");
    await user.click(editor);
    await user.keyboard("confirmed draft");
    view.rerender(restoredPlacementUi("writable", true, null));
    expect(screen.getByRole("textbox")).toBe(editor);
    const row = screen.getByTestId("live-lower-row");

    view.rerender(
      restoredPlacementAtPresentation("writable", true, null, false),
    );
    expect(editor.isConnected).toBe(true);
    expect(row.isConnected).toBe(true);
    expect(editor.closest("[inert]")).not.toBeNull();

    view.rerender(restoredPlacementUi("writable", true, null));
    expect(screen.getByRole("textbox")).toBe(editor);
    expect(screen.getByTestId("live-lower-row")).toBe(row);
    expect(editor.textContent).toContain("confirmed draft");
  });

  it("discards pre-verdict input in an owned agent chat when its message box closes", async () => {
    const { createLegacyChatSessionHarness, emitLegacySnapshot } =
      await import("@/stores/chats/__tests__/chat-session-test-support");
    const { RestoredChatLiveVerdict } =
      await import("../restored-chat-composer");
    const identity = {
      epicId: EPIC,
      chatId: CHAT,
      hostId: RESTORED_BINDING.hostId,
      snapshotHostId: RESTORED_BINDING.hostId,
      userId: USER,
    };
    const chat = createLegacyChatSessionHarness(identity);
    const handle = { ...chat.handle, servingHostId: RESTORED_BINDING.hostId };
    function agentSurface(snapshotLoaded: boolean): ReactNode {
      return (
        <QueryClientProvider client={queryClient}>
          <TooltipProvider delayDuration={0}>
            <RestoredChatComposerOwner
              binding={RESTORED_BINDING}
              showPending
              liveRouteMatches
              livePresented
              maySettle
              liveReadOnly={false}
              composing={false}
            >
              <RestoredChatLiveVerdict
                tile={TILE}
                hostId={RESTORED_BINDING.hostId}
                handle={handle}
                isCopy={false}
                readOnlyReason={null}
                messageInput={false}
              />
              <ChatLowerDock tile={TILE} onElement={() => undefined}>
                <TileContext value={TILE}>
                  <Surfaces
                    {...surfaceProps(snapshotLoaded, { messageInput: false })}
                  />
                </TileContext>
              </ChatLowerDock>
            </RestoredChatComposerOwner>
          </TooltipProvider>
        </QueryClientProvider>
      );
    }

    try {
      const user = userEvent.setup();
      const view = render(agentSurface(false));
      const editor = await screen.findByRole("textbox");
      await user.click(editor);
      await user.keyboard("unsent agent draft");
      expect(editor.textContent).toContain("unsent agent draft");
      expect(savedDraft()).toBeUndefined();

      act(() =>
        emitLegacySnapshot(chat.callbacks(), identity, {
          pendingFallback: undefined,
          pendingReturn: undefined,
        }),
      );
      view.rerender(agentSurface(true));

      expect(screen.queryByRole("textbox")).toBeNull();
      expect(
        screen.getByText(
          "Agents take their work from their bot. Message the bot instead.",
        ),
      ).toBeTruthy();
      expect(savedDraft()).toBeUndefined();
      expect(draftStore.collectComposerDirtyWrites()).toEqual([]);
      expect(answers.authoredEdits).toEqual([]);
    } finally {
      chat.handle.dispose();
    }
  });

  it("admits the pending document as the later ordinary edit after another window edits the same chat", async () => {
    const user = userEvent.setup();
    const view = render(restoredPlacementUi("pending", false, null));
    const editor = await screen.findByRole("textbox");

    await user.click(editor);
    await user.keyboard("local until confirmed");
    expect(editor.textContent).toContain("local until confirmed");
    expect(savedDraft()).toBeUndefined();

    bindComposerDraftHost(address, answers.tabHostId);
    expect(draftStore.collectComposerDirtyWrites()).toEqual([]);
    expect(answers.authoredEdits).toEqual([]);
    act(() => {
      draftStore.useComposerDraftStore.getState().replaceDraft(
        address,
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "other window" }],
            },
          ],
        },
        null,
      );
    });
    expect(savedText()).toContain("other window");
    expect(editor.textContent).toContain("local until confirmed");

    view.rerender(restoredPlacementUi("writable", true, null));
    expect(await screen.findByRole("textbox")).toBe(editor);
    expect(savedText()).toContain("local until confirmed");
    expect(editor.textContent).toContain("local until confirmed");
    expect(answers.authoredEdits).toEqual([address]);
  });

  it("admits the draft when the writable chat temporarily replaces its editor", async () => {
    const user = userEvent.setup();
    const view = render(restoredPlacementUi("pending", false, null));
    const editor = await screen.findByRole("textbox");
    await user.click(editor);
    await user.keyboard("draft before interview");
    expect(savedDraft()).toBeUndefined();

    view.rerender(restoredPlacementUi("writable", false, null));

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(savedText()).toContain("draft before interview");
    expect(answers.authoredEdits).toEqual([address]);
    expect(answers.submitDraft).not.toHaveBeenCalled();
  });

  it("keeps the restored editor beside async requests and yields to a legacy interview", async () => {
    const user = userEvent.setup();
    draftStore.useComposerDraftStore.getState().setSnapshot(
      address,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "saved" }] },
        ],
      },
      null,
    );
    const view = render(restoredPlacementUi("pending", true, null));

    const editor = await screen.findByRole("textbox");
    expect(editor.textContent).toContain("saved");
    expect(answers.submit?.sendDisabled).toBe(true);
    await user.click(editor);
    await user.keyboard(" + unsent");
    expect(editor.textContent).toContain("saved + unsent");
    expect(savedText()).not.toContain("unsent");
    expect(answers.submit?.sendDisabled).toBe(true);

    answers.openRequests = [
      inputRequest(
        "question",
        questionInput("Region", [choiceField("region", {})]),
        {},
      ),
      permissionRequest("permission", {}),
      {
        id: "secret",
        blockId: "block-secret",
        kind: "secret",
        responders: "owner",
        settlement: null,
        payload: { name: "API_TOKEN" },
      },
    ];
    view.rerender(restoredPlacementUi("writable", true, null));
    expect(await screen.findByRole("textbox")).toBe(editor);
    expect(screen.getByTestId("open-requests-bar")).toBeTruthy();
    expect(editor.textContent).toContain("saved + unsent");
    expect(answers.submit?.sendDisabled).toBe(false);

    const pendingInterview: PendingInterviewView = {
      blockId: "pending-block",
      questions: [
        {
          questionId: "question-1",
          question: "Which option?",
          header: null,
          options: [{ label: "A", description: null, preview: null }],
          multiSelect: false,
          allowsCustomAnswer: null,
        },
      ],
      assistantMessageId: null,
    };
    view.rerender(restoredPlacementUi("writable", true, pendingInterview));

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByTestId("interview-card")).toBeTruthy();
    expect(savedText()).toContain("saved + unsent");
    expect(answers.submitDraft).not.toHaveBeenCalled();
  });

  it("lets a clear from another window replace the pending text before live admission", async () => {
    const { DesktopStateTestMain } =
      await import("@/lib/persist/__tests__/desktop-state-test-bridge");
    const { openDesktopPreferences } =
      await import("@/lib/persist/preference-storage");
    const main = await DesktopStateTestMain.create();
    try {
      await openDesktopPreferences(main.bridge);
      const user = userEvent.setup();
      const view = render(restoredPlacementUi("pending", false, null));
      const editor = await screen.findByRole("textbox");

      await user.click(editor);
      await user.keyboard("unsent text");
      expect(editor.textContent).toContain("unsent text");

      await act(async () => {
        await main.openWindow("window-2").clear({ requestId: "clear" });
      });
      await waitFor(() => expect(editor.textContent).toBe(""));

      view.rerender(restoredPlacementUi("writable", true, null));
      expect(await screen.findByRole("textbox")).toBe(editor);
      expect(composerText()).toBe("");
      expect(draftStore.collectComposerDirtyWrites()).toEqual([]);
      expect(answers.authoredEdits).toEqual([]);
    } finally {
      await main.close();
    }
  });

  it("lands in the composer when the chat loads, and typing goes on after it", async () => {
    const user = userEvent.setup();
    const view = render(tileUi(TILE, false, undefined));
    expect(document.activeElement).toBe(document.body);

    await user.keyboard("abc");
    expect(seen).toEqual([]);
    view.rerender(tileUi(TILE, true, undefined));
    const editor = await screen.findByRole("textbox");
    await waitFor(() => {
      expect(editor.textContent).toBe("abc");
    });
    expect(editor.contains(document.activeElement)).toBe(true);
    await user.keyboard("def");

    expect(composerText()).toBe("abcdef");
    await waitFor(() => {
      expect(savedText()).toContain("abcdef");
    });
  });

  it("is delivered as the person's own edit", async () => {
    const user = userEvent.setup();
    const view = render(tileUi(TILE, false, undefined));
    await user.keyboard("abc");

    view.rerender(tileUi(TILE, true, undefined));
    await waitFor(() => {
      expect(composerText()).toBe("abc");
    });

    expect(answers.authoredEdits).toContainEqual(address);
  });

  it("does not send what was typed when Enter is still held after delivery", async () => {
    const user = userEvent.setup();
    const view = render(tileUi(TILE, false, undefined));
    await user.keyboard("abc");
    document.body.dispatchEvent(keyEvent("keydown", "Enter", {}));
    // Enter ends keeping: it reaches the page and is a key held from before.
    seen = [];

    view.rerender(tileUi(TILE, true, undefined));
    const editor = await screen.findByRole("textbox");
    await waitFor(() => {
      expect(editor.textContent).toBe("abc");
    });
    const repeat = keyEvent("keydown", "Enter", { repeat: true });
    editor.dispatchEvent(repeat);

    expect(repeat.defaultPrevented).toBe(true);
    expect(seen).toEqual([]);
    expect(answers.submitDraft).not.toHaveBeenCalled();
    expect(composerText()).toBe("abc");

    window.dispatchEvent(keyEvent("keyup", "Enter", {}));
    editor.dispatchEvent(keyEvent("keydown", "Enter", {}));
    expect(answers.submitDraft).toHaveBeenCalledTimes(1);
  });
});

describe("Command+Enter pressed before the chat's host answers", () => {
  it("does not send what was typed when Command is released while Enter is still held", async () => {
    const user = userEvent.setup();
    const view = render(tileUi(TILE, false, undefined));
    await user.keyboard("abc");
    document.body.dispatchEvent(keyEvent("keydown", "Meta", { metaKey: true }));
    document.body.dispatchEvent(
      keyEvent("keydown", "Enter", { metaKey: true }),
    );
    window.dispatchEvent(keyEvent("keyup", "Meta", {}));
    seen = [];

    view.rerender(tileUi(TILE, true, undefined));
    const editor = await screen.findByRole("textbox");
    await waitFor(() => {
      expect(editor.textContent).toBe("abc");
    });
    const repeat = keyEvent("keydown", "Enter", { repeat: true });
    editor.dispatchEvent(repeat);

    expect(repeat.defaultPrevented).toBe(true);
    expect(seen).toEqual([]);
    expect(answers.submitDraft).not.toHaveBeenCalled();
    expect(composerText()).toBe("abc");

    window.dispatchEvent(keyEvent("keyup", "Enter", {}));
    editor.dispatchEvent(keyEvent("keydown", "Enter", {}));
    expect(answers.submitDraft).toHaveBeenCalledTimes(1);
  });
});

describe("a draft that arrives while the editor is being built", () => {
  function docWith(text: string) {
    return {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    };
  }

  function draftOf(text: string, resetEpoch: number) {
    return {
      ...draftStore.EMPTY_COMPOSER_DRAFT,
      content: docWith(text),
      selection: { from: text.length + 1, to: text.length + 1 },
      resetEpoch,
      revision: resetEpoch,
    };
  }

  /** Replaces the saved draft in the commit that mounts the composer. */
  function ReplaceDraftOnMount(props: { readonly text: string }): null {
    useLayoutEffect(() => {
      draftStore.useComposerDraftStore.setState((state) => ({
        drafts: {
          ...state.drafts,
          [chatDraftKey(address)]: draftOf(props.text, 1),
        },
      }));
    }, [props.text]);
    return null;
  }

  // The newer draft is longer, so the older caret would land inside it.
  it("takes the typed text at the newer draft's caret", async () => {
    const user = userEvent.setup();
    draftStore.useComposerDraftStore.setState((state) => ({
      drafts: { ...state.drafts, [chatDraftKey(address)]: draftOf("older", 0) },
    }));
    const view = render(tileUi(TILE, false, undefined));
    await user.keyboard("abc");

    view.rerender(
      <>
        {tileUi(TILE, true, undefined)}
        <ReplaceDraftOnMount text="much newer" />
      </>,
    );
    const editor = await screen.findByRole("textbox");

    await waitFor(() => {
      expect(editor.textContent).toBe("much newerabc");
    });
    await waitFor(() => {
      expect(savedText()).toContain("much newerabc");
    });
    expect(savedText()).not.toContain("older");
  });
});

describe("a saved draft present when the text is delivered", () => {
  function savedDraft(
    text: string,
    selection: { readonly from: number; readonly to: number } | null,
  ): void {
    draftStore.useComposerDraftStore.setState((state) => ({
      drafts: {
        ...state.drafts,
        [chatDraftKey(address)]: {
          ...draftStore.EMPTY_COMPOSER_DRAFT,
          content: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text }] }],
          },
          selection,
          resetEpoch: 1,
          revision: 1,
        },
      },
    }));
  }

  it("takes the text at its end when the draft stored no caret", async () => {
    const user = userEvent.setup();
    savedDraft("hello", null);
    const view = render(tileUi(TILE, false, undefined));
    await user.keyboard("abc");

    view.rerender(tileUi(TILE, true, undefined));
    const editor = await screen.findByRole("textbox");

    await waitFor(() => {
      expect(editor.textContent).toBe("helloabc");
    });
    await waitFor(() => {
      expect(savedText()).toContain("helloabc");
    });
  });

  it("keeps a restored selected range: the text follows it, and one undo leaves the draft", async () => {
    const user = userEvent.setup();
    savedDraft("hello", { from: 1, to: 6 });
    const view = render(tileUi(TILE, false, undefined));
    await user.keyboard("abc");

    view.rerender(tileUi(TILE, true, undefined));
    const editor = await screen.findByRole("textbox");

    await waitFor(() => {
      expect(editor.textContent).toBe("helloabc");
    });
    editor.dispatchEvent(keyEvent("keydown", "z", { ctrlKey: true }));

    expect(composerText()).toBe("hello");
  });
});
