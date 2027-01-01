import { blockRelay } from "@/lib/host/test-support/relay-block";
import { listedComputerEntry } from "@/lib/host/test-support/listed-computer-entries";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { phoneDraftRowKey } from "@/lib/persist/phone-draft-journal";
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  act,
  cleanup,
  fireEvent,
  render as testingRender,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import { domAnimation, LazyMotion } from "motion/react";
import type { ReactElement, ReactNode } from "react";
import type {
  ChatRunSettings,
  OpenChatQueuedPromptItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  SandboxCatalogue,
  SandboxCreateRequest,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { TaskSandboxHost } from "@/hooks/epic/use-task-sandbox-end";
import type { SandboxConfigurations } from "@/hooks/sandboxes/use-sandbox-configurations";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  ChatSandboxFooterBlocksComposerContext,
  ChatStateLineContext,
} from "@/components/epic-canvas/renderers/chat-state-line";
import { ChatSandboxFooter } from "@/components/chat/chat-sandbox-footer";
import { chatSandboxStateLine } from "@/components/epic-canvas/renderers/chat-sandbox-state-line";
import { useBoundSandboxSend } from "@/hooks/sandboxes/use-bound-sandbox-send";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  resolveChatSandbox,
  type ChatSandboxState,
  type RestingChatSandbox,
  boxSandboxOf,
} from "@/lib/sandboxes/chat-sandbox-state";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  newBotSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useChangeHostDialogStore } from "@/stores/chats/change-host-dialog-store";
import { persistKey, STORE_KEYS } from "@/lib/persist";

const CHAT_ADDRESS = { epicId: "epic-1", chatId: "chat-1" };
const COMPOSER_DRAFT_STORAGE_KEY = phoneDraftRowKey(
  persistKey(STORE_KEYS.composerDraftByTask),
  "user-1",
  "drafts",
  stampDraftKey("user-1", chatDraftKey(CHAT_ADDRESS)),
);
const PERSONAL_SANDBOX_HOST_ID = "personal-sandbox-after-pool";
const PERSONAL_SANDBOX_ID = "sandbox-after-pool";

const composerProps = vi.hoisted(
  () => [] as Array<{ sendDisabled: boolean | undefined }>,
);
const poolActionHarness = vi.hoisted(() => {
  return {
    catalogue: null as SandboxCatalogue | null,
    directoryEntry: null as HostDirectoryEntry | null,
    directoryListeners: new Set<() => void>(),
    auth: {
      environmentCloud: () => ({ onOriginSignIn: () => true }),
      createSandbox:
        vi.fn<
          (input: SandboxCreateRequest) => Promise<SandboxCreateFetchResult>
        >(),
      listEnvironments: vi.fn(),
      attachTaskEnvironment: vi.fn(),
    },
    directory: {
      awaitsFirstListing: () => false,
      knownHostIds: () => [],
      getLocalHostId: () => null,
      refresh: vi.fn(),
      findById: (hostId: string) =>
        poolActionHarness.directoryEntry?.hostId === hostId
          ? poolActionHarness.directoryEntry
          : null,
      onChange: (listener: () => void) => {
        poolActionHarness.directoryListeners.add(listener);
        return {
          dispose: () => poolActionHarness.directoryListeners.delete(listener),
        };
      },
    },
    openTransport: vi.fn(),
    openSettings: vi.fn(),
  };
});
const chatSandboxStateHarness = vi.hoisted(
  (): {
    task: TaskSandboxHost;
    sandbox: SandboxSummary | null;
    entry: HostDirectoryEntry | null;
    reachable: boolean;
    configurations: SandboxConfigurations;
  } => ({
    task: { kind: "other" },
    sandbox: null,
    entry: null,
    reachable: false,
    configurations: {
      configurations: [],
      teamEnvironmentIds: new Set(),
      complete: false,
      personalEnvironmentId: null,
    },
  }),
);
const moveHarness = vi.hoisted(() => ({ mayMove: false }));
vi.mock("../use-chat-clone-offer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../use-chat-clone-offer")>()),
  useChatCloneOffer: () => ({
    sourceOwnerUserId: "user-1",
    sourceTitle: "Review chat",
    offer: { cloning: false, hasOtherComputer: false, clone: () => undefined },
  }),
  useMayMoveChat: () => moveHarness.mayMove,
}));
vi.mock("@/components/chat/composer/chat-composer", () => ({
  ChatComposer: (props: {
    readonly taskId: string;
    readonly currentEpicId: string;
    readonly sendDisabled: boolean | undefined;
    readonly topSlot: ReactNode;
    readonly onSubmitMessage: (input: ChatComposerSubmitInput) => boolean;
  }) => {
    composerProps.push({ sendDisabled: props.sendDisabled });
    const draft =
      useComposerDraftStore.getState().drafts[
        chatDraftKey({ epicId: props.currentEpicId, chatId: props.taskId })
      ]?.content;
    return (
      <div
        data-testid="composer-stub"
        data-draft={draft === undefined ? "" : JSON.stringify(draft)}
      >
        {props.topSlot}
        <button
          type="button"
          onClick={() =>
            props.onSubmitMessage({
              content: MESSAGE_CONTENT,
              files: NO_FILES,
              contentText: "continue the review",
              attachments: [],
              settings: PICKED_SETTINGS,
              deliveryPolicy: "auto",
              restartConfirmed: false,
              restore: {
                content: MESSAGE_CONTENT,
                browserAnnotations: [],
              },
            })
          }
        >
          Send resting message
        </button>
      </div>
    );
  },
}));
vi.mock("@/components/chat/composer/team-epic-personal-line", () => ({
  TeamEpicPersonalLine: () => null,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => undefined }),
}));
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicLiveArtifactTitle: () => null,
}));
vi.mock("@/components/chat/chat-lower-dock", () => ({
  ChatLowerDock: () => <div data-testid="dock-stub" />,
}));
vi.mock("@/components/chat/chat-stop-children-dialog", () => ({
  StopChildrenDialog: () => null,
}));
vi.mock("@/components/hosts/sandbox-confirm-dialogs", () => ({
  SandboxDestroyDialog: () => null,
}));
vi.mock("@/hooks/agent/use-agent-stop-controls", () => ({
  useAgentStopControls: () => ({ self: null, descendants: [] }),
}));
vi.mock("@/hooks/agent/use-stop-agent-mutation", () => ({
  useAgentStop: () => ({ mutate: () => undefined }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/drafts/use-tab-draft-mirror", () => ({
  TabDraftMirrorMount: () => null,
}));
vi.mock("@/components/composer/pool-composer-actions", async (importOriginal) =>
  importOriginal<
    typeof import("@/components/composer/pool-composer-actions")
  >(),
);
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({
    auth: poolActionHarness.auth,
    directory: poolActionHarness.directory,
  }),
}));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    data: poolActionHarness.catalogue,
    isError: false,
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-defaults", () => ({
  useSandboxDefaultsLookup: () => () => null,
}));
vi.mock("@/hooks/sandboxes/use-team-bundle-balances", () => ({
  useTeamBundleBalances: () => () => 0,
}));
vi.mock("@/hooks/epic/use-epic-attach-environment-mutation", () => ({
  useEpicAttachEnvironment: () => ({
    mutateAsync: () => Promise.resolve({ environmentId: "team-env" }),
  }),
}));
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => poolActionHarness.openTransport,
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: poolActionHarness.openSettings,
  }),
}));
vi.mock("@/hooks/epic/use-task-sandbox-end", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-task-sandbox-end")
  >()),
  useTaskSandboxHost: () => chatSandboxStateHarness.task,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-list-query")
  >()),
  useSandboxRow: (field: "hostId" | "id", id: string | null) => {
    const row = chatSandboxStateHarness.sandbox;
    return row !== null && row[field] === id ? row : undefined;
  },
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => chatSandboxStateHarness.configurations,
  }),
);
vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-directory-entry")
  >()),
  useHostDirectoryEntry: () => chatSandboxStateHarness.entry,
}));

import {
  AGENT_CHAT_NOTICE,
  ChatLowerInteractionSurfaces,
  type ChatLowerInteractionSurfacesProps,
  type ChatLowerAccessState,
  type ChatLowerInterviewState,
} from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import { ChatReadOnlyReasonContext } from "@/components/epic-canvas/renderers/chat-read-only-reason-context";
import { chatPowersNotice } from "@/lib/bots-in-tasks/chat-powers";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useChatSandboxState } from "@/hooks/sandboxes/use-chat-sandbox-state";
import { readinessCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { NO_FILES } from "@/lib/composer/message-files";

const EMPTY_BACKGROUND_STOP_TASK_IDS: ReadonlySet<string> = new Set();
const RESTING_CHAT: RestingChatSandbox = {
  kind: "resting",
  sandbox: sandboxSummaryFixture({
    id: "sbx-resting",
    hostId: "owner-computer",
    state: "suspended",
  }),
  configuration: { kind: "personal" },
};
const EDIT_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: "medium",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
const EDITING_ITEM: OpenChatQueuedPromptItem = {
  kind: "prompt",
  queueItemId: "queue-editing",
  messageId: "message-editing",
  message: {
    kind: "user",
    content: { type: "doc", content: [] },
    browserAnnotations: [],
  },
  sender: { type: "user", userId: "owner-1" },
  settings: EDIT_SETTINGS,
  accountContext: { type: "PERSONAL" },
  sentFromHostId: null,
  delivery: "next_turn",
  status: "pending",
  targetTurnId: null,
  steerRequest: null,
  fallbackReason: null,
  createdAt: 1,
  updatedAt: 1,
};

const RESTORE_CONTEXT: ChatRestoreContextValue = {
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
};

function render(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function TestSurfaceProviders(props: { readonly children: ReactNode }) {
    return (
      <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
        <QueryClientProvider client={queryClient}>
          <TabHostProvider hostId="host-1">
            <TooltipProvider delayDuration={0}>
              <LazyMotion features={domAnimation}>{props.children}</LazyMotion>
            </TooltipProvider>
          </TabHostProvider>
        </QueryClientProvider>
      </RunnerHostProvider>
    );
  }

  return testingRender(ui, { wrapper: TestSurfaceProviders });
}

/** `access` for an ordinary chat, which takes a message input unless it says not. */
function props(
  access: Omit<
    ChatLowerAccessState,
    "messageInput" | "accessPending" | "onRetryAccess"
  > & {
    readonly messageInput?: boolean;
    readonly accessPending?: boolean;
    readonly onRetryAccess?: (() => void) | undefined;
  },
): ChatLowerInteractionSurfacesProps {
  const interview = interviewState();
  return {
    ...CHAT_ADDRESS,
    viewTabId: "tab-1",
    hostId: "host-1",
    // This component receives the loaded chat projection. T8's task-session
    // readiness and T10's chat transport are tested together in ChatTile.
    runtime: { snapshotLoaded: true },
    access: {
      messageInput: true,
      accessPending: false,
      onRetryAccess: undefined,
      ...access,
    },
    turn: {
      activeTurnStatus: null,
      steerCapable: false,
      steerProtocolSupported: true,
      autoPermissionModeProtocolSupported: null,
      ultracodeProtocolSupported: false,
      getDraftBlobBridgeSupported: () => false,
      getActiveTurnForSteer: () => null,
      // Unused by this suite - it covers the send gate, not Stop.
      getStopConfirmationTarget: () => ({
        turnId: null,
        revision: 0,
        connectionEpoch: 0,
      }),
      stopDisabled: true,
      onStopTurn: () => null,
    },
    interview,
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
      sessionSettingsSeed: null,
      supplyFiles: () => null,
      fallbackSettingsSeed: null,
      nodeId: "chat-1",
      isActive: true,
      mentionRoots: [],
      runWorkingDirectory: null,
      fallbackToGlobalMentionRoots: true,
      currentEpicId: "epic-1",
      onSubmitMessage: () => false,
      onSideChat: () => false,
      onSettingsChange: null,
      workspaceControls: <div data-testid="host-workspace-selector" />,
      workspaceAvailability: WORKSPACE_COMPOSER_READY,
      onClone: () => undefined,
      onContinueOnTeamHosts: () => undefined,
    },
    todo: null,
    codexGoal: null,
    restoreContext: RESTORE_CONTEXT,
    providerFallback: NO_PROVIDER_FALLBACK,
    backgroundItems: undefined,
    backgroundStopPendingTaskIds: EMPTY_BACKGROUND_STOP_TASK_IDS,
    backgroundStopAllPending: false,
    backgroundSessionStopPending: false,
    onBackgroundItemClick: () => undefined,
    subagentView: null,
  };
}

function interviewState(): ChatLowerInterviewState {
  return {
    pending: null,
    isBusy: false,
    unanswerable: [],
    unanswerableBusy: false,
    onAnswer: () => null,
    onSkip: () => null,
    highlightedBlockId: null,
  };
}

const VIEWER_CANNOT_ACT = {
  isViewer: true,
  sandboxesReadOnly: true,
  isCopy: false,
  canAct: false,
  readOnlyNotice: null,
  messageInput: true,
} as const;

function evictedAccess(parksEvictedSend: boolean) {
  return { ...VIEWER_CANNOT_ACT, parksEvictedSend };
}

const SLOT_STATE_CASES: ReadonlyArray<{
  readonly name: string;
  readonly state: ChatSandboxState;
}> = [
  { name: "pending", state: { kind: "pending", name: "pending sandbox" } },
  {
    name: "released",
    state: {
      kind: "released",
      sandbox: sandboxSummaryFixture({ state: "suspended" }),
    },
  },
  {
    name: "unconfigured resting",
    state: {
      kind: "resting",
      sandbox: sandboxSummaryFixture({ state: "suspended" }),
      configuration: null,
    },
  },
  {
    name: "failed",
    state: {
      kind: "failed",
      sandbox: sandboxSummaryFixture({ state: "failed" }),
    },
  },
  {
    name: "destroyed",
    state: {
      kind: "destroyed",
      ended: {
        name: "ended sandbox",
        end: {
          state: "destroyed",
          destroyedAt: new Date(2026, 9, 28, 1, 27).getTime(),
          cause: "verb",
          actor: "you",
          idleMinutes: null,
        },
      },
    },
  },
];

const MOVING_STATE_CASES: ReadonlyArray<{
  readonly name: string;
  readonly state: Extract<ChatSandboxState, { kind: "moving" }>["state"];
  readonly displayName: string;
  readonly stateWord: string;
  readonly expectedLine: string;
}> = [
  {
    name: "creating",
    state: "creating",
    displayName: "moving sandbox",
    stateWord: "Creating",
    expectedLine: "Creating moving sandbox · pending",
  },
  {
    name: "resuming",
    state: "resuming",
    displayName: "moving sandbox",
    stateWord: "Resuming",
    expectedLine: "Resuming moving sandbox · pending",
  },
  {
    name: "starting",
    state: "starting",
    displayName: "moving sandbox",
    stateWord: "Starting",
    expectedLine: "Starting moving sandbox · pending",
  },
  {
    name: "suspending",
    state: "suspending",
    displayName: "moving sandbox",
    stateWord: "Suspending",
    expectedLine: "Suspending moving sandbox · pending",
  },
  {
    name: "stopping",
    state: "stopping",
    displayName: "moving sandbox",
    stateWord: "Stopping",
    expectedLine: "Stopping moving sandbox · pending",
  },
  {
    name: "destroying",
    state: "destroying",
    displayName: "moving sandbox",
    stateWord: "Destroying",
    expectedLine: "Destroying moving sandbox · pending",
  },
];

const FROZEN_MOVING_STATE_CASES = MOVING_STATE_CASES.flatMap(
  ({ name, state, stateWord }) => [
    {
      name: `${name} with unresolved billing configuration`,
      state,
      resolvedConfiguration: false,
      expectedSlotLine:
        "frozen busy sandbox is suspended. Checking whose credits it uses before it can resume.",
      expectedFooterLine: null,
    },
    {
      name: `${name} with resolved billing configuration`,
      state,
      resolvedConfiguration: true,
      expectedSlotLine: null,
      expectedFooterLine: `${stateWord} · Out of credits`,
    },
  ],
);

beforeEach(installDraftStorageLock);
beforeEach(() => {
  window.localStorage.removeItem(COMPOSER_DRAFT_STORAGE_KEY);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
    profile: {
      userId: "user-1",
      userName: "user-1",
      email: "user-1@example.test",
    },
  });
  chatSandboxStateHarness.task = { kind: "other" };
  chatSandboxStateHarness.sandbox = null;
  chatSandboxStateHarness.entry = null;
  chatSandboxStateHarness.reachable = false;
  chatSandboxStateHarness.configurations = {
    configurations: [],
    teamEnvironmentIds: new Set(),
    complete: false,
    personalEnvironmentId: null,
  };
  moveHarness.mayMove = false;
  poolActionHarness.directoryEntry = null;
  poolActionHarness.directoryListeners.clear();
  poolActionHarness.auth.createSandbox.mockReset();
  poolActionHarness.openTransport.mockReset();
  poolActionHarness.openTransport.mockReturnValue({
    close: vi.fn(),
    closeWithReason: vi.fn(),
  });
  poolActionHarness.catalogue = readinessCatalogue({
    warm: 0,
    coldCreateMeasuredMs: 60_000,
  });
  useEpicCanvasStore.getState().openEpicTabWithId("tab-1", "epic-1", "Task");
  usePendingSandboxSendStore.setState({ sends: {} });
  useStagedSandboxStore.setState({ bySurface: {} });
});

function publishSandbox(entry: HostDirectoryEntry): void {
  poolActionHarness.directoryEntry = entry;
  poolActionHarness.directoryListeners.forEach((listener) => listener());
}

afterEach(() => {
  cleanup();
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  composerProps.length = 0;
  useSelectionAuthorityStore.getState().reset();
  useSurfaceHostSelectionStore.getState().resetForTests();
  usePendingSandboxSendStore.setState({ sends: {} });
  useStagedSandboxStore.setState({ bySurface: {} });
  poolActionHarness.directoryEntry = null;
  poolActionHarness.directoryListeners.clear();
  useComposerDraftStore.setState({
    drafts: useComposerDraftStore.getInitialState().drafts,
  });
  window.localStorage.removeItem(COMPOSER_DRAFT_STORAGE_KEY);
  useEpicCanvasStore.getState().discardTabState("tab-1");
  useChangeHostDialogStore.setState({ byTabId: {} });
});

/** `notice` is shown, and above the pool's offer of a computer. */
function expectSaidBeforeComputer(notice: string): void {
  const said = screen.getByText(notice);
  const offer = screen.getByRole("button", { name: "Connect a computer" });
  expect(
    said.compareDocumentPosition(offer) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).not.toBe(0);
  expect(screen.queryByTestId("composer-stub")).toBeNull();
}

function mountColdChatOwner(kind: "remote" | "sandbox") {
  const authority = mountTestSelectionAuthority({
    hosts: [
      {
        hostId: "owner-computer",
        kind,
        teamOwned: false,
        route: "relay" as const,
      },
    ],
    readyComputers: ["owner-computer"],
  });
  authority.goCold("owner-computer");

  return authority;
}

function ResolvedChatLowerSurface(props: {
  readonly lower: ChatLowerInteractionSurfacesProps;
}) {
  const state = useChatSandboxState(
    props.lower.epicId,
    props.lower.access.ownerHostId ?? null,
    chatSandboxStateHarness.reachable,
  );
  const view = resolveChatSandbox(state, {
    reachable: chatSandboxStateHarness.reachable,
    ownedByViewer: true,
    environmentOwned: false,
    startAsked: false,
  });
  const stateLine = chatSandboxStateLine(view.line, null);
  const footerBlocksComposer =
    view.line?.place === "footer" && !view.line.allowsPoolActions;

  return (
    <>
      <ChatSandboxFooterBlocksComposerContext.Provider
        value={footerBlocksComposer}
      >
        <ChatStateLineContext.Provider value={stateLine}>
          <ChatLowerInteractionSurfaces {...props.lower} />
        </ChatStateLineContext.Provider>
      </ChatSandboxFooterBlocksComposerContext.Provider>
      <ChatSandboxFooter line={view.line} typingStarts changeHost={null} />
    </>
  );
}

describe("the composer of an evicted chat the pool serves", () => {
  it.each([
    {
      name: "the task owner",
      access: {
        ownerHostId: "owner-computer",
        isViewer: false,
        sandboxesReadOnly: false,
        isCopy: false,
        canAct: false,
        readOnlyNotice: "This computer is offline.",
        parksEvictedSend: false,
      },
    },
    {
      name: "a role-only viewer",
      access: { ...evictedAccess(false), ownerHostId: "owner-computer" },
    },
    {
      name: "a foreign copy viewer",
      access: {
        ...evictedAccess(false),
        isCopy: true,
        ownerHostId: "owner-computer",
      },
    },
  ])(
    "shows only the real pool controls for $name while the owner computer is cold",
    ({ access }) => {
      mountColdChatOwner("remote");
      render(<ChatLowerInteractionSurfaces {...props(access)} />);

      if (access.isViewer || access.isCopy) {
        expect(screen.queryByText("Read-only viewer.")).toBeNull();
        expect(
          screen.queryByRole("button", { name: /^Clone( agent)?$/ }),
        ).toBeNull();
      }
      expect(
        screen.getByRole("button", { name: "Start a sandbox" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Connect a computer" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Host: none selected" }),
      ).toBeTruthy();
      // No composer, so no route for a file to reach the pool: the composer is
      // where a file is attached and uploaded from the chat's own computer.
      expect(screen.queryByTestId("composer-stub")).toBeNull();
      expect(screen.queryByRole("button", { name: /attach/i })).toBeNull();
    },
  );

  it("says a stated agent takes its work from its bot before it offers a computer, once the kind lands on an open tile", () => {
    mountColdChatOwner("remote");
    const owner = {
      ownerHostId: "owner-computer",
      isViewer: false,
      sandboxesReadOnly: false,
      isCopy: false,
      canAct: false,
      readOnlyNotice: "This computer is offline.",
    };
    const { rerender } = render(
      <ChatLowerInteractionSurfaces {...props(owner)} />,
    );
    expect(screen.queryByText(AGENT_CHAT_NOTICE)).toBeNull();

    rerender(
      <ChatLowerInteractionSurfaces
        {...props({ ...owner, messageInput: false })}
      />,
    );

    expectSaidBeforeComputer(AGENT_CHAT_NOTICE);
  });

  it("says why a chat being updated is read-only before it offers a computer, once the reason lands on an open tile", () => {
    mountColdChatOwner("remote");
    const owner = {
      ownerHostId: "owner-computer",
      isViewer: false,
      sandboxesReadOnly: false,
      isCopy: false,
      canAct: false,
      readOnlyNotice: "This computer is offline.",
    };
    const { rerender } = render(
      <ChatReadOnlyReasonContext value={null}>
        <ChatLowerInteractionSurfaces {...props(owner)} />
      </ChatReadOnlyReasonContext>,
    );
    expect(screen.queryByText(chatPowersNotice("updating", "chat"))).toBeNull();

    rerender(
      <ChatReadOnlyReasonContext value="updating">
        <ChatLowerInteractionSurfaces
          {...props({ ...owner, messageInput: false })}
        />
      </ChatReadOnlyReasonContext>,
    );

    expectSaidBeforeComputer(chatPowersNotice("updating", "chat"));
  });

  it("does not offer a different computer on a cloud copy while the relay is blocked", () => {
    moveHarness.mayMove = true;
    mountColdChatOwner("remote");
    chatSandboxStateHarness.entry = listedComputerEntry(
      "owner-computer",
      "Studio",
      "connectable",
    );
    blockRelay("owner-computer");
    render(
      <ChatLowerInteractionSurfaces
        {...props({
          ...evictedAccess(false),
          isViewer: false,
          ownerHostId: "owner-computer",
        })}
      />,
    );
    expect(
      screen.queryAllByRole("button", {
        name: /Change host|Start a sandbox|Connect a computer/,
      }),
    ).toHaveLength(0);
  });

  it("offers Change host beside the pool's actions and opens its dialog for this chat", () => {
    moveHarness.mayMove = true;
    mountColdChatOwner("remote");
    render(
      <ChatLowerInteractionSurfaces
        {...props({
          ...evictedAccess(false),
          isViewer: false,
          ownerHostId: "owner-computer",
        })}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Change host" }));

    expect(useChangeHostDialogStore.getState().byTabId["tab-1"]).toMatchObject({
      chat: {
        epicId: "epic-1",
        chatId: "chat-1",
        tabId: "tab-1",
        sourceHostId: "owner-computer",
      },
      name: "Review chat",
      pickedHostId: null,
    });
  });

  it("offers no Change host to someone who may not move the chat", () => {
    mountColdChatOwner("remote");
    render(
      <ChatLowerInteractionSurfaces
        {...props({
          ...evictedAccess(false),
          ownerHostId: "owner-computer",
        })}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Change host" })).toBeNull();
  });

  describe("over the saved copy of a chat whose computer is offline", () => {
    const OFFLINE_COPY = "This bot lives on Studio, which is offline.";
    const copyAccess = {
      ownerHostId: "owner-computer",
      isCopy: true,
      isViewer: true,
      sandboxesReadOnly: true,
      canAct: false,
      readOnlyNotice: OFFLINE_COPY,
    };

    it("offers Change host beside Clone and opens its dialog for this chat", () => {
      moveHarness.mayMove = true;
      render(
        <ChatLowerInteractionSurfaces
          {...props({ ...copyAccess, noticeOffersMove: true })}
        />,
      );
      expect(screen.getByText(OFFLINE_COPY)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Change host" }));

      expect(
        useChangeHostDialogStore.getState().byTabId["tab-1"],
      ).toMatchObject({
        chat: {
          epicId: "epic-1",
          chatId: "chat-1",
          tabId: "tab-1",
          sourceHostId: "owner-computer",
        },
        name: "Review chat",
        pickedHostId: null,
      });
    });

    it.each([
      ["someone who may not move the chat", false, true, OFFLINE_COPY],
      ["a copy whose banner offers the move", true, false, OFFLINE_COPY],
      ["a viewer told nothing about the computer", true, true, null],
    ])(
      "offers only Clone for %s",
      (_, mayMove, noticeOffersMove, readOnlyNotice) => {
        moveHarness.mayMove = mayMove;
        render(
          <ChatLowerInteractionSurfaces
            {...props({ ...copyAccess, noticeOffersMove, readOnlyNotice })}
          />,
        );

        expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
        expect(
          screen.queryByRole("button", { name: "Change host" }),
        ).toBeNull();
      },
    );
  });

  it("leaves Change host to the state line above the pool's actions", () => {
    moveHarness.mayMove = true;
    mountColdChatOwner("remote");
    render(
      <ChatStateLineContext
        value={{
          allowsPoolActions: true,
          line: "This sandbox was destroyed.",
          actions: null,
        }}
      >
        <ChatLowerInteractionSurfaces
          {...props({
            ...evictedAccess(false),
            ownerHostId: "owner-computer",
          })}
        />
      </ChatStateLineContext>,
    );

    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Change host" })).toBeNull();
  });

  it("preserves the archived chat's state line actions on the pool", () => {
    mountColdChatOwner("remote");
    render(
      <ChatStateLineContext
        value={{
          allowsPoolActions: true,
          line: "This sandbox was destroyed.",
          actions: <button type="button">Continue on another host</button>,
        }}
      >
        <ChatLowerInteractionSurfaces {...props(evictedAccess(false))} />
      </ChatStateLineContext>,
    );

    expect(
      screen.queryByRole("button", { name: "Use team sandbox" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Continue on another host" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("composer-stub")).toBeNull();
  });

  it.each(SLOT_STATE_CASES)(
    "keeps the resolver's $name line and actions, then puts pool controls below",
    ({ state }) => {
      mountColdChatOwner("remote");
      const view = resolveChatSandbox(state, {
        reachable: false,
        ownedByViewer: true,
        environmentOwned: false,
        startAsked: false,
      });
      const stateLine = chatSandboxStateLine(
        view.line,
        <button type="button">Continue on another host</button>,
      );
      if (stateLine === null) throw new Error("expected a sandbox slot line");

      render(
        <ChatStateLineContext value={stateLine}>
          <ChatLowerInteractionSurfaces
            {...props({
              ...evictedAccess(false),
              ownerHostId: "owner-computer",
            })}
          />
        </ChatStateLineContext>,
      );

      const line = screen.getByText(stateLine.line);
      const start = screen.getByRole("button", { name: "Start a sandbox" });
      expect(
        line.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
      expect(
        screen.getByRole("button", { name: "Host: none selected" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Connect a computer" }),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: /^Clone( agent)?$/ }),
      ).toBeNull();
      expect(screen.queryByTestId("composer-stub")).toBeNull();
      if (state.kind === "failed") {
        expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
      }
      if (state.kind === "destroyed") {
        expect(
          screen.getByRole("button", { name: "Continue on another host" }),
        ).toBeTruthy();
      }
    },
  );

  it.each(MOVING_STATE_CASES)(
    "shows the $name resolver line without pool controls or a create request",
    ({ state, displayName, expectedLine }) => {
      mountColdChatOwner("sandbox");
      chatSandboxStateHarness.sandbox = sandboxSummaryFixture({
        hostId: "owner-computer",
        state,
        displayName,
      });
      const lower = props({
        ...evictedAccess(false),
        ownerHostId: "owner-computer",
      });
      render(<ResolvedChatLowerSurface lower={lower} />);

      expect(screen.getByText(expectedLine)).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Start a sandbox" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Host: none selected" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Connect a computer" }),
      ).toBeNull();
      expect(poolActionHarness.auth.createSandbox).not.toHaveBeenCalled();
      expect(screen.queryByTestId("composer-stub")).toBeNull();
    },
  );

  it.each(FROZEN_MOVING_STATE_CASES)(
    "keeps frozen busy-row copy and blocks the cold-pool composer for $name",
    ({
      state,
      resolvedConfiguration,
      expectedSlotLine,
      expectedFooterLine,
    }) => {
      mountColdChatOwner("sandbox");
      chatSandboxStateHarness.sandbox = sandboxSummaryFixture({
        hostId: "owner-computer",
        state,
        frozen: true,
        displayName: "frozen busy sandbox",
        environmentId: "team-environment",
      });
      if (resolvedConfiguration) {
        chatSandboxStateHarness.configurations = {
          configurations: [
            {
              kind: "team",
              teamId: "test-team",
              teamName: "Acme",
              environmentId: "team-environment",
            },
          ],
          teamEnvironmentIds: new Set(["team-environment"]),
          complete: true,
          personalEnvironmentId: null,
        };
      }
      const lower = props({
        ...evictedAccess(false),
        ownerHostId: "owner-computer",
      });
      render(<ResolvedChatLowerSurface lower={lower} />);

      if (expectedSlotLine !== null) {
        expect(screen.getByText(expectedSlotLine)).toBeTruthy();
      }
      if (expectedFooterLine !== null) {
        expect(screen.getByText(expectedFooterLine)).toBeTruthy();
        expect(screen.getByText("Acme's credits ran out.")).toBeTruthy();
      }
      expect(
        screen.queryByRole("button", { name: "Start a sandbox" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Host: none selected" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Connect a computer" }),
      ).toBeNull();
      expect(screen.queryByTestId("composer-stub")).toBeNull();
      expect(poolActionHarness.auth.createSandbox).not.toHaveBeenCalled();
    },
  );

  it("keeps both pool controls under a destroyed row before the task end record", () => {
    mountColdChatOwner("remote");
    chatSandboxStateHarness.sandbox = sandboxSummaryFixture({
      hostId: "owner-computer",
      state: "destroyed",
      displayName: "pending destroy sandbox",
    });
    const lower = props({
      ...evictedAccess(false),
      ownerHostId: "owner-computer",
    });
    render(<ResolvedChatLowerSurface lower={lower} />);

    expect(
      screen.getByText("Destroyed pending destroy sandbox · pending"),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Host: none selected" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("composer-stub")).toBeNull();
  });

  it("keeps the real chat box when its source computer is ready while the pool serves", () => {
    const authority = mountColdChatOwner("remote");
    authority.connectComputer("owner-computer");
    render(
      <ChatLowerInteractionSurfaces
        {...props({
          ownerHostId: "owner-computer",
          isViewer: false,
          sandboxesReadOnly: false,
          isCopy: false,
          canAct: true,
          readOnlyNotice: null,
        })}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Use team sandbox" }),
    ).toBeNull();
    expect(screen.getByTestId("composer-stub")).toBeTruthy();
  });

  it("keeps the offline copy's draft while the real pool controls replace its composer slot", () => {
    const authority = mountColdChatOwner("remote");
    const base = props({
      ...VIEWER_CANNOT_ACT,
      isCopy: true,
      ownerHostId: "owner-computer",
    });
    const draftStore = useComposerDraftStore.getState();
    draftStore.setSnapshot(
      { epicId: base.epicId, chatId: base.chatId },
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "saved draft" }],
          },
        ],
      },
      null,
    );
    const previousDraft =
      useComposerDraftStore.getState().drafts[
        chatDraftKey({ epicId: base.epicId, chatId: base.chatId })
      ];
    render(<ChatLowerInteractionSurfaces {...base} />);

    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Host: none selected" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^Clone( agent)?$/ }),
    ).toBeNull();
    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expect(
      useComposerDraftStore.getState().drafts[
        chatDraftKey({ epicId: base.epicId, chatId: base.chatId })
      ],
    ).toBe(previousDraft);

    act(() => {
      authority.connectComputer("owner-computer");
      authority.finishReturnDamping();
    });
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Host: none selected" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
    expect(
      useComposerDraftStore.getState().drafts[
        chatDraftKey({ epicId: base.epicId, chatId: base.chatId })
      ],
    ).toBe(previousDraft);
  });

  it("rehydrates the draft, then restores it as the listed sandbox serves", async () => {
    const authority = mountColdChatOwner("sandbox");
    chatSandboxStateHarness.task = {
      kind: "sandbox",
      name: "moving sandbox",
    };
    const owner = props({
      ownerHostId: "owner-computer",
      isViewer: false,
      sandboxesReadOnly: false,
      isCopy: false,
      canAct: false,
      readOnlyNotice: "This computer is offline.",
    });
    const content = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [{ type: "text" as const, text: "reload draft" }],
        },
      ],
    };
    useComposerDraftStore
      .getState()
      .setSnapshot(
        { epicId: owner.epicId, chatId: owner.chatId },
        content,
        null,
      );
    const persistedBytes = window.localStorage.getItem(
      COMPOSER_DRAFT_STORAGE_KEY,
    );
    if (persistedBytes === null) throw new Error("draft was not persisted");

    const view = render(<ResolvedChatLowerSurface lower={owner} />);
    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Host: none selected" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("composer-stub")).toBeNull();

    useComposerDraftStore.setState({ drafts: {} });
    window.localStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, persistedBytes);
    vi.resetModules();
    const { useAuthStore: freshAuthStore } =
      await import("@/stores/auth/auth-store");
    freshAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
      profile: {
        userId: "user-1",
        userName: "user-1",
        email: "user-1@example.test",
      },
    });
    const freshDraftStoreModule =
      await import("@/stores/composer/composer-draft-store");
    expect(freshDraftStoreModule.useComposerDraftStore).not.toBe(
      useComposerDraftStore,
    );
    expect(
      freshDraftStoreModule.useComposerDraftStore.getState().drafts[
        chatDraftKey({ epicId: owner.epicId, chatId: owner.chatId })
      ]?.content,
    ).toEqual(content);

    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Host: none selected" }),
    ).toBeTruthy();

    await act(async () => {
      await useComposerDraftStore.persist.rehydrate();
    });

    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Host: none selected" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(
      useComposerDraftStore.getState().drafts[
        chatDraftKey({ epicId: owner.epicId, chatId: owner.chatId })
      ]?.content,
    ).toEqual(content);

    chatSandboxStateHarness.sandbox = sandboxSummaryFixture({
      hostId: "owner-computer",
      state: "resuming",
      displayName: "moving sandbox",
    });
    view.rerender(<ResolvedChatLowerSurface lower={owner} />);
    expect(screen.getByText("Resuming moving sandbox · pending")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Host: none selected" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
    expect(screen.queryByTestId("composer-stub")).toBeNull();

    chatSandboxStateHarness.sandbox = sandboxSummaryFixture({
      hostId: "owner-computer",
      state: "awake",
      displayName: "moving sandbox",
    });
    chatSandboxStateHarness.reachable = true;
    act(() => {
      authority.connectComputer("owner-computer");
      authority.finishReturnDamping();
    });
    view.rerender(<ResolvedChatLowerSurface lower={owner} />);

    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Host: none selected" }),
    ).toBeNull();
    expect(
      screen.getByTestId("composer-stub").getAttribute("data-draft"),
    ).toContain("reload draft");
  });

  it("places a Personal sandbox on the next conversation and keeps the source chat read-only with its draft", async () => {
    const authority = mountColdChatOwner("remote");
    const source = props({
      ownerHostId: "owner-computer",
      isViewer: true,
      sandboxesReadOnly: true,
      isCopy: true,
      canAct: false,
      readOnlyNotice: "Read-only viewer.",
    });
    useComposerDraftStore.getState().setSnapshot(
      { epicId: source.epicId, chatId: source.chatId },
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "offline source draft" }],
          },
        ],
      },
      null,
    );
    const originalDraft =
      useComposerDraftStore.getState().drafts[
        chatDraftKey({ epicId: source.epicId, chatId: source.chatId })
      ];
    poolActionHarness.auth.createSandbox.mockResolvedValueOnce({
      kind: "ok",
      accepted: {
        sandboxId: PERSONAL_SANDBOX_ID,
        hostId: PERSONAL_SANDBOX_HOST_ID,
        sandbox: sandboxSummaryFixture({
          id: PERSONAL_SANDBOX_ID,
          hostId: PERSONAL_SANDBOX_HOST_ID,
          state: "creating",
          wakeBudgetMs: 120_000,
        }),
      },
    });

    render(<ChatLowerInteractionSurfaces {...source} />);
    fireEvent.click(screen.getByRole("button", { name: "Start a sandbox" }));
    await waitFor(() =>
      expect(poolActionHarness.auth.createSandbox).toHaveBeenCalledTimes(1),
    );
    expect(
      poolActionHarness.auth.createSandbox.mock.calls[0]?.[0],
    ).toMatchObject({ environmentId: null });
    await waitFor(() =>
      expect(poolActionHarness.directoryListeners.size).toBeGreaterThan(0),
    );

    publishSandbox(sandboxHostEntry(PERSONAL_SANDBOX_HOST_ID, null));
    await waitFor(() =>
      expect(poolActionHarness.openTransport).toHaveBeenCalledWith(
        PERSONAL_SANDBOX_HOST_ID,
      ),
    );
    act(() => {
      authority.publishFleet(
        [
          {
            hostId: "owner-computer",
            kind: "remote",
            teamOwned: false,
            route: "relay" as const,
          },
          {
            hostId: PERSONAL_SANDBOX_HOST_ID,
            kind: "sandbox",
            teamOwned: false,
            route: "relay" as const,
          },
        ],
        null,
      );
      authority.connectComputer(PERSONAL_SANDBOX_HOST_ID);
    });
    await waitFor(() =>
      expect(
        useSurfaceHostSelectionStore.getState().selections[
          newBotSurfaceKey(source.epicId)
        ],
      ).toBe(PERSONAL_SANDBOX_HOST_ID),
    );
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Host: none selected" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expect(
      useComposerDraftStore.getState().drafts[
        chatDraftKey({ epicId: source.epicId, chatId: source.chatId })
      ],
    ).toBe(originalDraft);
  });

  it("keeps a known resting sandbox's Send on the pool and stages that sandbox's own host", () => {
    mountColdChatOwner("sandbox");
    const view = resolveChatSandbox(RESTING_CHAT, {
      reachable: false,
      ownedByViewer: true,
      environmentOwned: false,
      startAsked: false,
    });
    expect(view.line).toMatchObject({ place: "footer", state: RESTING_CHAT });
    const target = boxSandboxOf(view);
    if (target?.kind !== "resting")
      throw new Error("the known configuration did not permit wake");

    const BoundRestingComposer = () => {
      const onSubmitMessage = useBoundSandboxSend({
        epicId: "epic-1",
        chatId: "chat-1",
        target,
      });
      const lower = props({
        ownerHostId: target.sandbox.hostId,
        isViewer: false,
        sandboxesReadOnly: false,
        isCopy: false,
        canAct: true,
        readOnlyNotice: null,
        restingSandbox: target,
      });
      return (
        <ChatLowerInteractionSurfaces
          {...lower}
          composer={{ ...lower.composer, onSubmitMessage }}
        />
      );
    };

    render(<BoundRestingComposer />);

    expect(screen.getByTestId("composer-stub")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Send resting message" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Host: none selected" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Send resting message" }),
    );

    const send = Object.values(usePendingSandboxSendStore.getState().sends)[0];
    expect(send).toMatchObject({
      request: { kind: "message", chatId: "chat-1", hostId: "owner-computer" },
      delivery: null,
    });
    expect(
      Object.values(useStagedSandboxStore.getState().bySurface)[0]?.target,
    ).toMatchObject({
      kind: "existing",
      hostId: "owner-computer",
      sandboxId: "sbx-resting",
      verb: "resume",
    });
  });

  it("keeps a parked chat read-only for a viewer and offers Clone", () => {
    const onClone = vi.fn();
    const interactionProps = props(evictedAccess(true));
    render(
      <ChatLowerInteractionSurfaces
        {...interactionProps}
        composer={{ ...interactionProps.composer, onClone }}
      />,
    );

    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expect(composerProps).toEqual([]);
    expect(screen.getByText("Read-only viewer.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clone" }));
    expect(onClone).toHaveBeenCalledTimes(1);
  });

  it("keeps send enabled while a message is parked and the session cannot act", () => {
    render(
      <ChatLowerInteractionSurfaces
        {...props({
          isViewer: false,
          sandboxesReadOnly: false,
          isCopy: false,
          canAct: false,
          readOnlyNotice: null,
          messageInput: true,
          parksEvictedSend: true,
        })}
      />,
    );

    expect(composerProps.at(-1)).toEqual({ sendDisabled: false });
  });

  it("disables send while editing a queued item, even when a send is parked", () => {
    const base = props({
      isViewer: false,
      sandboxesReadOnly: false,
      isCopy: false,
      canAct: false,
      readOnlyNotice: null,
      messageInput: true,
      parksEvictedSend: true,
    });
    render(
      <ChatLowerInteractionSurfaces
        {...base}
        queue={{ ...base.queue, editingItem: EDITING_ITEM }}
      />,
    );

    expect(composerProps.at(-1)).toEqual({ sendDisabled: true });
  });

  it("keeps a viewer's read-only surface when no message is parked", () => {
    render(<ChatLowerInteractionSurfaces {...props(evictedAccess(false))} />);

    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expect(screen.getByText("Read-only viewer.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
  });
});
