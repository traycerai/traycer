import { useChatDockOpenStore } from "@/stores/chats/chat-dock-open-store";
import type { PrLightItem } from "@traycer/protocol/host/pr-schemas";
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
import { useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  BackgroundItem,
  ChatQueuedItem,
  ChatQueuedPromptItem,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import type { ChatPortForward } from "@traycer/protocol/host/port-forward";

/**
 * `useChatDockChrome` (`chat-tile-lower-surfaces.tsx`) is the piece deciding
 * which dock rows fold into a compact chip, what those chips print, and how a
 * click gets a row back - and it carries the most logic in the file, with no
 * suite that actually renders it. `chat-lower-background-spacing.test.tsx`
 * mounts the same surface but stubs `ChatComposer` in a way that drops
 * `workspaceControls` entirely, so the strip the chips live in never renders
 * there. This suite renders it for real.
 */

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => null,
  useStreamMethodSupport: () => "supported",
  useStreamMethodSchemaVersion: () => null,
}));

vi.mock(
  "@/hooks/managed-command/use-managed-command-lifecycle-mutations",
  () => ({
    useManagedCommandStart: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandStop: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandStopAll: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandDelete: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandConfigureIsPending: () => false,
    useManagedCommandRelaunchOnHostRestart: (
      _target: unknown,
      streamed: { relaunchOnHostRestart: boolean },
    ) => streamed.relaunchOnHostRestart,
    useManagedCommandConfigure: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandStopAllIsPending: () => false,
    useManagedCommandDeliverHeld: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandDeliverHeldIsPending: () => false,
  }),
);

vi.mock("@/components/chat/agent-stop-button", () => ({
  AgentStopButton: (props: { readonly label: string }) => (
    <button type="button">{props.label}</button>
  ),
}));

vi.mock("@/components/chat/chat-stop-children-dialog", () => ({
  StopChildrenDialog: () => null,
}));

vi.mock("@/hooks/agent/use-stop-agent-mutation", () => ({
  useAgentStop: () => ({ mutate: () => undefined }),
}));

vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: () => [],
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

// The sandbox list's auth boundary; `null`, as with no provider, everywhere
// but the Sandboxes cases. The wired row also calls these, which throw
// without a host runtime this suite does not mount.
const sandboxHost = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  navigate: () => undefined,
  closeModal: () => undefined,
  runnerHost: { signInUrl: "https://example.test" },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => sandboxHost.binding,
  useAuthService: () => sandboxHost.binding?.auth ?? null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
  useHostDirectoryEntryForHostId: () => null,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => sandboxHost.navigate,
}));

vi.mock("@/stores/tabs/use-system-tab-modal", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/stores/tabs/use-system-tab-modal")
  >()),
  useSystemTabModalActions: () => ({ close: sandboxHost.closeModal }),
}));

vi.mock("@/providers/use-runner-host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/providers/use-runner-host")>()),
  useRunnerHost: () => sandboxHost.runnerHost,
}));

// A host binding wakes the tab's draft mirror, which needs a whole host
// runtime and is not what this suite reads.
vi.mock("@/hooks/drafts/use-tab-draft-mirror", () => ({
  TabDraftMirrorMount: () => null,
}));

// Controlled per test via `setAgentStopControls` - see below. Declared here
// (rather than read fresh inside the factory) so a test can change it and
// have the very next render see the new value without re-mocking.
let agentStopControlsMock: AgentStopControls = {
  self: null,
  descendants: [],
};

const agentStopControlsListeners = new Set<() => void>();

function subscribeAgentStopControls(listener: () => void): () => void {
  agentStopControlsListeners.add(listener);
  return () => {
    agentStopControlsListeners.delete(listener);
  };
}

// Subscribed to as the real hook's store is, so a change re-renders the
// surfaces with no new props.
vi.mock("@/hooks/agent/use-agent-stop-controls", () => ({
  useAgentStopControls: () =>
    useSyncExternalStore(
      subscribeAgentStopControls,
      () => agentStopControlsMock,
    ),
}));

// The queue panel renders its rows through `@dnd-kit`'s sortable context.
// Faked the same way `chat-lower-dock.test.tsx` fakes it: the queue's own
// drag/reorder mechanics are not this suite's concern, only whether a
// received-agent row is folded into the chip or rendered at all.
vi.mock("@dnd-kit/core", () => ({
  DndContext: (props: { readonly children: ReactNode }) => (
    <div data-testid="queued-message-dnd-provider">{props.children}</div>
  ),
  KeyboardSensor: class {},
  PointerSensor: class {},
  closestCenter: () => [],
  useSensor: () => null,
  useSensors: () => [],
}));

vi.mock("@dnd-kit/sortable", () => ({
  SortableContext: (props: { readonly children: ReactNode }) => (
    <div data-testid="queued-message-sortable-context">{props.children}</div>
  ),
  sortableKeyboardCoordinates: () => null,
  verticalListSortingStrategy: () => [],
  useSortable: () => ({
    setNodeRef: () => null,
    setActivatorNodeRef: () => null,
    attributes: {},
    listeners: {},
    transform: null,
    transition: undefined,
    isDragging: false,
    isOver: false,
  }),
}));

// Renders `workspaceControls` rather than discarding it, so the row's own
// contents stay observable. The compact chips are NOT in it any more (A12,
// L-97) - `ChatLowerDock` draws the strip above the composer, which is outside
// this stub and is what the chip assertions below reach.
vi.mock("@/components/chat/composer/chat-composer", () => ({
  ChatComposer: (props: {
    readonly workspaceControls: ReactNode;
    readonly topSpacing: string;
  }) => (
    <div data-testid="composer-stub" data-top-spacing={props.topSpacing}>
      {props.workspaceControls}
    </div>
  ),
}));

import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  disposeManagedCommandChatSessions,
  installManagedCommandChatSession,
  type ManagedCommandChatSessionStub,
} from "@/stores/managed-commands/test-support/managed-command-chat-session";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import type { AccumulatedChangeRow } from "@/lib/chat/accumulated-change-rows";
import type {
  AgentRow,
  AgentStopControls,
} from "@/hooks/agent/use-agent-stop-controls";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import { QUEUED_MESSAGE_PAUSED_LABEL } from "@/components/chat/queued-message-surface";
import {
  ChatLowerInteractionSurfaces,
  ChatTileLowerSurfaces,
  type ChatLowerInteractionSurfacesProps,
} from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";
import { useChatDockChrome } from "@/components/epic-canvas/renderers/use-chat-dock-chrome";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { CodexGoal } from "@traycer/protocol/host/agent/gui/codex-goal";
import { codexGoal } from "@/components/chat/__tests__/codex-goal-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  CourierSkinContext,
  CourierWorkingContext,
} from "@/components/courier/courier-skin-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";
const CHAT_ID = "chat-1";
const HOST_ID = "host-1";

const PULL_REQUEST: PrLightItem = {
  githubHost: "github.com",
  base: { owner: "acme", repo: "app", prNumber: 42 },
  prUrl: "https://github.com/acme/app/pull/42",
  state: "open",
  liveness: "live",
  observedAt: 1_000,
  isDraft: false,
  title: "Add the thing",
  baseRefName: "main",
  headRefName: "feature/thing",
  additions: 10,
  deletions: 2,
  checksRollup: { total: 1, failure: 0, success: 0, pending: 1 },
  reviewDecision: null,
  commentCount: 0,
  updatedAt: null,
  repoIdentifier: { owner: "acme", repo: "app" },
  repoRole: "superproject",
  linkGroupKey: null,
  owners: [{ ownerId: CHAT_ID, ownerKind: "chat" }],
};

const prList = vi.hoisted(() => ({
  items: new Array<PrLightItem>(),
  phone: false,
  // A cold cache: the subscription has returned nothing yet.
  pending: false,
  // The subscription has failed with an error it recovers from on its own.
  recoverableError: false,
  openLink: vi.fn(),
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));
vi.mock("@/hooks/host/use-host-stream-client-for", async (original) => ({
  ...(await original<
    typeof import("@/hooks/host/use-host-stream-client-for")
  >()),
  useHostStreamClientFor: () => null,
}));
vi.mock("@/hooks/pr/use-pr-list-subscription", () => ({
  usePrListSubscriptionForClient: (args: {
    enabled: boolean;
    hostId: string;
    epicId: string;
  }) => ({
    data:
      !prList.pending &&
      !prList.recoverableError &&
      args.enabled &&
      args.hostId === HOST_ID &&
      args.epicId === EPIC_ID
        ? { items: prList.items }
        : null,
    error: prList.recoverableError
      ? {
          kind: "error",
          hasBinaryPayload: false,
          message: "offline",
          isFatal: false,
        }
      : null,
    isPending: prList.pending,
  }),
}));
vi.mock("@/lib/links/open-link", async (original) => ({
  ...(await original<typeof import("@/lib/links/open-link")>()),
  useOpenLink: () => prList.openLink,
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => prList.phone,
}));

// U+2212 MINUS SIGN, not a hyphen - `DiffLineDeltas` prints deletions
// with it, and a plain "-" would silently pass a test that checked the wrong
// character.
const MINUS = "−";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "codex-test",
  permissionMode: "supervised",
  reasoningEffort: "medium",
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

const EMPTY_RESTORE: ChatRestoreContextValue = {
  accessRole: "owner",
  activeHostId: HOST_ID,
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

let epicHandle: OpenedStoreForTest;
let managedCommandSession: ManagedCommandChatSessionStub;

function setAgentStopControls(controls: AgentStopControls): void {
  agentStopControlsMock = controls;
  act(() => {
    for (const listener of [...agentStopControlsListeners]) listener();
  });
}

function agentRow(
  id: string,
  title: string,
  activity: AgentRow["activity"],
): AgentRow {
  return { id, title, activity, hostId: HOST_ID };
}

function fileChangeRow(
  filePath: string,
  additions: number,
  deletions: number,
): AccumulatedChangeRow {
  return {
    filePath,
    operation: "edit",
    diffSource: "snapshot",
    reason: "snapshot",
    undoable: true,
    artifact: null,
    counts: { additions, deletions },
    hasContents: true,
    digest: null,
    liveDiff: null,
  };
}

function backgroundCommandItem(taskId: string, title: string): BackgroundItem {
  return {
    taskId,
    kind: "command",
    title,
    blockId: `${taskId}-block`,
    parentTaskId: null,
    scheduledFor: null,
    individualStopUnavailable: null,
  };
}

function backgroundWakeupItem(taskId: string, title: string): BackgroundItem {
  return {
    taskId,
    kind: "wakeup",
    title,
    blockId: `${taskId}-block`,
    parentTaskId: null,
    scheduledFor: new Date(2026, 0, 2, 9, 30).getTime(),
  };
}

function backgroundFallbackWaitItem(taskId: string): BackgroundItem {
  return {
    taskId,
    kind: "fallback-wait",
    title: "Waiting for the rate limit",
    blockId: `${taskId}-block`,
    parentTaskId: null,
    scheduledFor: new Date(2026, 0, 2, 9, 30).getTime(),
    providerId: "claude-code",
    profileLabel: null,
  };
}

/**
 * A live host-supervised shell.
 *
 * `monitoring` is deliberately a parameter: it is what a watcher following a PR
 * has on, and the point of the cases below is that it changes nothing about
 * whether the shell counts as running. The host reports a shell whose process
 * is alive as `running` either way - `monitoring` says where its OUTPUT goes,
 * not whether it has any.
 */
function runningManagedCommand(args: {
  readonly id: string;
  readonly description: string;
  readonly monitoring: boolean;
}): ManagedCommand {
  return {
    id: args.id,
    monitoring: args.monitoring,
    description: args.description,
    command: "gh pr checks --watch",
    cwd: "/repo",
    cadence: args.monitoring
      ? { debounceMs: 500, maxWaitMs: 15000, throttleMs: 5000 }
      : null,
    status: { state: "running", pid: 4242, startedAtMs: 1 },
    relaunchOnHostRestart: false,
    chatId: CHAT_ID,
    createdAtMs: 1,
    updatedAtMs: 2,
  };
}

/** A live port forward, seeded through `managedCommandSession.setPortForwards`. */
function portForward(id: string): ChatPortForward {
  return {
    forwardId: id,
    description: "dev server",
    target: { hostId: HOST_ID, port: 3000 },
    listen: { hostId: HOST_ID, requestedPort: 8080, boundPort: 8080 },
    state: "active",
    stateReason: null,
    createdAtMs: 1,
    recentEvents: [],
  };
}

function content(text: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text }],
      },
    ],
  };
}

function queuedItem(queueItemId: string, text: string): ChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId,
    messageId: `${queueItemId}-message`,
    message: {
      kind: "user",
      content: content(text),
      browserAnnotations: [],
    },
    sender: { type: "user", userId: "user-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" as const },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function receivedAgentQueueItem(
  queueItemId: string,
  text: string,
): ChatQueuedPromptItem {
  return {
    ...queuedItem(queueItemId, text),
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "sender-agent-1",
      displayName: "Sender agent",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
  };
}

function surfacesProps(patch: {
  readonly restoreContext: ChatRestoreContextValue;
  readonly queueItems: ReadonlyArray<ChatQueuedItem>;
  readonly backgroundItems: ReadonlyArray<BackgroundItem>;
}): ChatLowerInteractionSurfacesProps {
  return {
    epicId: EPIC_ID,
    viewTabId: TAB_ID,
    chatId: CHAT_ID,
    hostId: HOST_ID,
    runtime: { snapshotLoaded: true },
    access: {
      isViewer: false,
      sandboxesReadOnly: false,
      isCopy: false,
      canAct: true,
      readOnlyNotice: null,
      messageInput: true,
      accessPending: false,
      onRetryAccess: undefined,
    },
    turn: {
      activeTurnStatus: null,
      steerCapable: false,
      steerProtocolSupported: true,
      autoPermissionModeProtocolSupported: null,
      ultracodeProtocolSupported: false,
      getDraftBlobBridgeSupported: () => false,
      getActiveTurnForSteer: () => null,
      // Unused by this suite - it covers dock-chrome folding, not Stop.
      getStopConfirmationTarget: () => ({
        turnId: null,
        revision: 0,
        connectionEpoch: 0,
      }),
      stopDisabled: true,
      onStopTurn: () => null,
    },
    interview: {
      pending: null,
      isBusy: false,
      unanswerable: [],
      unanswerableBusy: false,
      onAnswer: () => null,
      onSkip: () => null,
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
      value: { status: "idle", items: [...patch.queueItems] },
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
      nodeId: CHAT_ID,
      isActive: true,
      mentionRoots: [],
      runWorkingDirectory: null,
      fallbackToGlobalMentionRoots: true,
      currentEpicId: EPIC_ID,
      onSubmitMessage: () => false,
      onSideChat: () => false,
      onSettingsChange: null,
      // The one required departure from the background-spacing harness: this
      // must actually contain the strip, not `null`.
      // The chips are no longer in the workspace row (A12, L-97):
      // `ChatLowerDock` renders the strip itself, above the composer.
      workspaceControls: <div data-testid="workspace-controls-stub" />,
      workspaceAvailability: WORKSPACE_COMPOSER_READY,
      onClone: () => undefined,
      onContinueOnTeamHosts: () => undefined,
    },
    todo: null,
    codexGoal: null,
    restoreContext: patch.restoreContext,
    backgroundItems: patch.backgroundItems,
    // No fallback in flight: this suite is about the dock chrome, and the
    // retry row is `chat-lower-background-spacing.test.tsx`'s subject.
    providerFallback: NO_PROVIDER_FALLBACK,
    backgroundStopPendingTaskIds: new Set(),
    backgroundStopAllPending: false,
    backgroundSessionStopPending: false,
    onBackgroundItemClick: () => undefined,
    subagentView: null,
  };
}

function tile(props: ChatLowerInteractionSurfacesProps): ReactElement {
  return (
    <EpicSessionContext.Provider value={epicHandle}>
      <TabHostProvider hostId={HOST_ID}>
        <TooltipProvider>
          <ChatLowerInteractionSurfaces {...props} />
        </TooltipProvider>
      </TabHostProvider>
    </EpicSessionContext.Provider>
  );
}

function renderSurfaces(props: ChatLowerInteractionSurfacesProps) {
  return render(tile(props), { wrapper: WithTestQueryClient });
}

function openQueue(): void {
  fireEvent.click(screen.getByTestId("chat-dock-chip-queue"));
}

/** The chip's printed short form - which is the whole of what it prints. */
function chipText(section: string): string | null {
  return screen.getByTestId(`chat-dock-chip-${section}`).textContent;
}

/**
 * True when this chip is drawing the live treatment - a lit, shimmering icon.
 * The tone and the sweep arrive together on the one element, so the shimmering
 * glyph standing for them is enough; `chat-dock-compact-strip.test.tsx` pins
 * the parts.
 */
function chipWorking(section: string): boolean {
  const chipElement = screen.getByTestId(`chat-dock-chip-${section}`);
  return chipElement.querySelector("[data-chip-glyph-shimmer]") !== null;
}

beforeEach(() => {
  managedCommandSession = installManagedCommandChatSession({
    hostId: HOST_ID,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
  });
  epicHandle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.setState({
    tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Epic 1" } },
    openTabOrder: [TAB_ID],
    activeTabId: TAB_ID,
  });
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useLayoutEditorStore.getState().endSession();
  useLayoutEditorStore.setState({ instances: new Map() });
  setAgentStopControls({ self: null, descendants: [] });
  sandboxHost.binding = null;
});

afterEach(() => {
  prList.items = [];
  prList.phone = false;
  prList.pending = false;
  prList.recoverableError = false;
  prList.openLink.mockClear();
  useChatDockOpenStore.setState(useChatDockOpenStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  cleanup();
  disposeManagedCommandChatSessions();
  epicHandle.dispose();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLayoutEditorStore.getState().endSession();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  setAgentStopControls({ self: null, descendants: [] });
});

describe("useChatDockChrome via ChatDockCompactStrip", () => {
  function conversation() {
    const props = surfacesProps({
      restoreContext: {
        ...EMPTY_RESTORE,
        accumulatedFileChanges: [fileChangeRow("/repo/src/a.ts", 5, 0)],
      },
      queueItems: [],
      backgroundItems: [],
    });
    return (
      <EpicSessionContext.Provider value={epicHandle}>
        <TabHostProvider hostId={HOST_ID}>
          <TooltipProvider>
            <CourierSkinContext value>
              <ChatTileLowerSurfaces {...props} courierChat />
            </CourierSkinContext>
          </TooltipProvider>
        </TabHostProvider>
      </EpicSessionContext.Provider>
    );
  }

  it("lists each associated PR once beside Files changed and updates checks in place", () => {
    useLayoutStore.getState().setRegionValues("changedFiles", { size: "chip" });
    const second: PrLightItem = {
      ...PULL_REQUEST,
      base: { owner: "acme", repo: "app", prNumber: 43 },
      prUrl: "https://github.com/acme/app/pull/43",
      title: "Update docs",
      checksRollup: null,
    };
    prList.items = [
      { ...second, owners: [] },
      PULL_REQUEST,
      PULL_REQUEST,
      second,
    ];
    const { rerender } = render(conversation(), {
      wrapper: WithTestQueryClient,
    });
    const chip = screen.getByRole("button", { name: "2 pull requests" });
    const files = screen.getByTestId("chat-dock-chip-filesChanged");
    expect(
      files.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(chipWorking("pullRequests")).toBe(false);
    fireEvent.click(chip);
    expect(screen.getByText("Checks · 1 running")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Update docs/u }));
    expect(prList.openLink).toHaveBeenCalledWith(
      second.prUrl,
      "github",
      expect.anything(),
    );

    prList.items = [
      {
        ...PULL_REQUEST,
        checksRollup: { total: 1, failure: 1, success: 0, pending: 0 },
      },
    ];
    rerender(conversation());
    expect(
      screen
        .getByRole("button", { name: "1 pull request, checks failing" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    // `destructive-foreground` is for text on a solid fill; on the dock's
    // light surface it is nearly invisible, so the label uses the red-text token.
    const failingLabel = screen.getByText("Checks · 1 failing");
    expect(failingLabel.classList.contains("text-destructive")).toBe(true);
    expect(failingLabel.classList.contains("text-destructive-foreground")).toBe(
      false,
    );
    prList.items = [];
    rerender(conversation());
    expect(screen.queryByTestId("chat-dock-chip-pullRequests")).toBeNull();
    expect(screen.queryByTestId("pull-requests-list")).toBeNull();
  });

  it("restores the open pull request panel once a cold list loads, but not over a loaded empty one", () => {
    useLayoutStore.getState().setRegionValues("changedFiles", { size: "chip" });
    prList.items = [PULL_REQUEST];
    const first = render(conversation(), { wrapper: WithTestQueryClient });
    fireEvent.click(screen.getByRole("button", { name: "1 pull request" }));
    expect(screen.getByTestId("pull-requests-list")).toBeTruthy();
    first.unmount();

    prList.pending = true;
    const second = render(conversation(), { wrapper: WithTestQueryClient });
    expect(screen.queryByTestId("pull-requests-list")).toBeNull();
    prList.pending = false;
    prList.recoverableError = true;
    second.rerender(conversation());
    expect(screen.queryByTestId("pull-requests-list")).toBeNull();
    prList.recoverableError = false;
    second.rerender(conversation());
    expect(screen.getByTestId("pull-requests-list")).toBeTruthy();

    prList.items = [];
    second.rerender(conversation());
    expect(screen.queryByTestId("pull-requests-list")).toBeNull();
    prList.items = [PULL_REQUEST];
    second.rerender(conversation());
    expect(screen.queryByTestId("pull-requests-list")).toBeNull();
  });

  it("switches from changed files to pull requests on a phone", () => {
    useLayoutStore.getState().setRegionValues("changedFiles", { size: "chip" });
    prList.items = [PULL_REQUEST];
    prList.phone = true;
    render(conversation(), { wrapper: WithTestQueryClient });
    fireEvent.click(screen.getByTestId("chat-dock-chip-filesChanged"));
    fireEvent.mouseDown(screen.getByRole("tab", { name: /Pull requests/u }), {
      button: 0,
    });
    expect(screen.getByText("acme/app #42")).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole("tab", { name: /Files changed/u }), {
      button: 0,
    });
    expect(screen.queryByTestId("pull-requests-list")).toBeNull();
  });

  it("prints the files-changed chip from the accumulated line counts and names the file count in its label", () => {
    useLayoutStore.getState().setRegionValues("changedFiles", { size: "chip" });

    renderSurfaces(
      surfacesProps({
        restoreContext: {
          ...EMPTY_RESTORE,
          accumulatedFileChanges: [
            fileChangeRow("/repo/src/a.ts", 5, 0),
            fileChangeRow("/repo/src/b.ts", 0, 3),
          ],
        },
        queueItems: [],
        backgroundItems: [],
      }),
    );

    const chip = screen.getByTestId("chat-dock-chip-filesChanged");
    // The file count leads, the panel header's own totals follow. `chipText`
    // now reads the WHOLE chip, so the next line is the same assertion with
    // the deltas included rather than a second, narrower one.
    expect(chip.textContent).toBe(`2+5${MINUS}3`);
    expect(chip.getAttribute("aria-label")).toBe(
      "Files changed. 2 files, 5 lines added, 3 removed.",
    );
  });

  // A turn that only adds, and a set whose summaries have not landed yet: the
  // chip drops the side it has nothing to say about rather than printing a
  // zero, and falls back to the count alone when it has neither.
  it("omits a zero side of the files-changed chip, and its label with it", () => {
    useLayoutStore.getState().setRegionValues("changedFiles", { size: "chip" });
    const addedOnly = surfacesProps({
      restoreContext: {
        ...EMPTY_RESTORE,
        accumulatedFileChanges: [fileChangeRow("/repo/src/a.ts", 5, 0)],
      },
      queueItems: [],
      backgroundItems: [],
    });
    const noCounts = surfacesProps({
      restoreContext: {
        ...EMPTY_RESTORE,
        accumulatedFileChanges: [fileChangeRow("/repo/src/a.ts", 0, 0)],
      },
      queueItems: [],
      backgroundItems: [],
    });

    const deletedOnly = surfacesProps({
      restoreContext: {
        ...EMPTY_RESTORE,
        accumulatedFileChanges: [fileChangeRow("/repo/src/a.ts", 0, 4)],
      },
      queueItems: [],
      backgroundItems: [],
    });

    const { rerender } = renderSurfaces(addedOnly);

    const chip = screen.getByTestId("chat-dock-chip-filesChanged");
    expect(chip.textContent).toBe("1+5");
    expect(chip.getAttribute("aria-label")).toBe(
      "Files changed. 1 file, 5 lines added.",
    );

    rerender(tile(deletedOnly));

    // With nothing added, the noun rides on the removal clause instead.
    expect(chip.textContent).toBe(`1${MINUS}4`);
    expect(chip.getAttribute("aria-label")).toBe(
      "Files changed. 1 file, 4 lines removed.",
    );

    rerender(tile(noCounts));

    expect(chip.textContent).toBe("1");
    expect(chip.getAttribute("aria-label")).toBe("Files changed. 1 file.");
  });

  // One line each way: the sentence has to say "line", not "1 lines".
  it("names a single added or removed line in the singular", () => {
    useLayoutStore.getState().setRegionValues("changedFiles", { size: "chip" });
    const oneEachWay = surfacesProps({
      restoreContext: {
        ...EMPTY_RESTORE,
        accumulatedFileChanges: [fileChangeRow("/repo/src/a.ts", 1, 1)],
      },
      queueItems: [],
      backgroundItems: [],
    });
    const oneRemoved = surfacesProps({
      restoreContext: {
        ...EMPTY_RESTORE,
        accumulatedFileChanges: [fileChangeRow("/repo/src/a.ts", 0, 1)],
      },
      queueItems: [],
      backgroundItems: [],
    });

    const { rerender } = renderSurfaces(oneEachWay);

    const chip = screen.getByTestId("chat-dock-chip-filesChanged");
    expect(chip.getAttribute("aria-label")).toBe(
      "Files changed. 1 file, 1 line added, 1 removed.",
    );

    rerender(tile(oneRemoved));

    expect(chip.getAttribute("aria-label")).toBe(
      "Files changed. 1 file, 1 line removed.",
    );
  });

  it("counts only the chat's workers on the Workers chip and row header, excluding the chat itself", () => {
    useLayoutStore
      .getState()
      .setRegionValues("runningAgents", { size: "chip" });
    const self = agentRow("chat-1", "This chat", "turn");
    const descendants = [
      agentRow("child-1", "Child one", "turn"),
      agentRow("child-2", "Child two", "background"),
    ];
    setAgentStopControls({ self, descendants });

    const { rerender } = renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [],
      }),
    );

    const chip = screen.getByTestId("chat-dock-chip-activeAgents");
    expect(chipText("activeAgents")).toBe("2");
    expect(chip.getAttribute("aria-label")).toBe(
      "Workers. 2 working. Child one working, Child two in background.",
    );

    act(() => {
      useLayoutStore
        .getState()
        .setRegionValues("runningAgents", { size: "full" });
    });
    rerender(
      tile(
        surfacesProps({
          restoreContext: EMPTY_RESTORE,
          queueItems: [],
          backgroundItems: [],
        }),
      ),
    );
    const panel = screen.getByTestId("active-agents-panel");
    expect(
      within(panel).getByRole("button", { name: /Workers.*2 working/i }),
    ).not.toBeNull();
  });

  it("lights the Workers icon only while a worker is mid-turn, not when only the chat itself is mid-turn", () => {
    useLayoutStore
      .getState()
      .setRegionValues("runningAgents", { size: "chip" });
    setAgentStopControls({
      self: agentRow("chat-1", "This chat", "background"),
      descendants: [agentRow("child-1", "Child one", "turn")],
    });
    const props = surfacesProps({
      restoreContext: EMPTY_RESTORE,
      queueItems: [],
      backgroundItems: [],
    });

    renderSurfaces(props);

    const chip = screen.getByTestId("chat-dock-chip-activeAgents");
    expect(chipWorking("activeAgents")).toBe(true);
    expect(chip.querySelector("svg.lucide-bot")).not.toBeNull();
    expect(chipText("activeAgents")).toBe("1");

    // Descendants in background only while the chat itself is mid-turn:
    // counted, but not lit.
    setAgentStopControls({
      self: agentRow("chat-1", "This chat", "turn"),
      descendants: [
        agentRow("child-1", "Child one", "background"),
        agentRow("child-2", "Child two", "background"),
      ],
    });

    expect(chipWorking("activeAgents")).toBe(false);
    expect(chip.querySelector("svg.lucide-bot")).not.toBeNull();
    expect(chipText("activeAgents")).toBe("2");
    expect(chip.getAttribute("aria-label")).toBe(
      "Workers. 2 working. Child one in background, Child two in background.",
    );
  });

  it("prints the background chip from the running row count and the shared header summary sentence", () => {
    useLayoutStore.getState().setRegionValues("background", { size: "chip" });

    renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [backgroundCommandItem("task-1", "bun test")],
      }),
    );

    const chip = screen.getByTestId("chat-dock-chip-background");
    expect(chipText("background")).toBe("1");
    expect(chip.getAttribute("aria-label")).toBe("Background. 1 running.");
    // Something is running, so the section's mark pulses - it is not replaced,
    // and it is not the row's own `square-terminal`: one kind of row does not
    // change what the chip is.
    expect(chipWorking("background")).toBe(true);
    expect(
      chip.querySelector("svg.lucide-message-square-clock"),
    ).not.toBeNull();
    expect(chip.querySelector("svg.lucide-square-terminal")).toBeNull();
    expect(chip.querySelector("svg.lucide-layers")).toBeNull();
  });

  // Running and mixed at once: the section's mark is still the glyph, and the
  // blink rides on it. The two axes are independent, and this is the case that
  // would have been hidden while a working chip swapped its icon out.
  it("keeps the section's mark on a background chip whose mixed rows are running", () => {
    useLayoutStore.getState().setRegionValues("background", { size: "chip" });

    renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [
          backgroundCommandItem("task-1", "bun test"),
          backgroundWakeupItem("wake-1", "Review status"),
        ],
      }),
    );

    const chip = screen.getByTestId("chat-dock-chip-background");
    // Total, not the running count alone: one running row plus one waiting.
    expect(chipText("background")).toBe("2");
    expect(chip.getAttribute("aria-label")).toBe(
      "Background. 1 running · 1 waiting.",
    );
    expect(chipWorking("background")).toBe(true);
    expect(
      chip.querySelector("svg.lucide-message-square-clock"),
    ).not.toBeNull();
    expect(chip.querySelector("svg.lucide-layers")).toBeNull();
  });

  // A pending wake is not running, so the chip rests - on the same mark. The
  // rows' kinds are the panel's to draw; the chip never borrowed the wake's
  // clock for one kind or a neutral stack for two.
  it("rests the background chip on the section's mark, one kind or mixed", () => {
    useLayoutStore.getState().setRegionValues("background", { size: "chip" });
    renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [backgroundWakeupItem("wake-1", "Review status")],
      }),
    );

    const chip = screen.getByTestId("chat-dock-chip-background");
    // Every group the panel lists, not just the running part: one waiting wake.
    expect(chipText("background")).toBe("1");
    expect(chipWorking("background")).toBe(false);
    expect(chip.getAttribute("aria-label")).toBe("Background. 1 waiting.");
    expect(
      chip.querySelector("svg.lucide-message-square-clock"),
    ).not.toBeNull();
    expect(chip.querySelector("svg.lucide-alarm-clock")).toBeNull();

    // A held shell joins the wake: two kinds, and the mark does not change.
    // Held output is not running, so the chip still rests, but its own group
    // still joins the total.
    act(() => {
      managedCommandSession.setHeldUpdates([
        { commandId: "cmd-1", description: "deploy watcher", heldAtMs: 1 },
      ]);
    });

    expect(chipText("background")).toBe("2");
    expect(chipWorking("background")).toBe(false);
    expect(chip.getAttribute("aria-label")).toBe(
      "Background. 1 held · 1 waiting.",
    );
    expect(
      chip.querySelector("svg.lucide-message-square-clock"),
    ).not.toBeNull();
    expect(chip.querySelector("svg.lucide-layers")).toBeNull();
  });

  // A chat parked on a provider rate-limit reset is counted as running but does
  // nothing until the reset, so neither the chip nor the header draws activity.
  it.each([
    {
      name: "parked on a rate-limit wait",
      item: backgroundFallbackWaitItem("wait-1"),
      working: false,
    },
    {
      name: "running a command",
      item: backgroundCommandItem("task-1", "bun test"),
      working: true,
    },
  ])(
    "draws the background chip and header as active only while work runs ($name)",
    ({ item, working }) => {
      const props = surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [item],
      });

      useLayoutStore.getState().setRegionValues("background", { size: "chip" });
      renderSurfaces(props);
      expect(chipText("background")).toBe("1");
      expect(chipWorking("background")).toBe(working);
      cleanup();

      useLayoutStore.getState().setRegionValues("background", { size: "full" });
      const { container } = renderSurfaces(props);
      expect(screen.getByLabelText("Background activity")).not.toBeNull();
      expect(container.querySelector(".status-ping") !== null).toBe(working);
    },
  );

  // The report that started this: a Traycer shell following a PR drew `⏸ 1` -
  // a pause glyph over a live process. The count was right all along (the host
  // reports a monitoring shell as `running` like any other), so the glyph was
  // the whole of the lie, and one blink was too quiet to contradict it.
  //
  // `monitoring: true` is the case that was reported, and it must be
  // indistinguishable from any other live shell here.
  it("draws a running monitor shell as the lit section mark that says it is running", () => {
    useLayoutStore.getState().setRegionValues("background", { size: "chip" });

    renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [],
      }),
    );
    act(() => {
      managedCommandSession.setCommands([
        runningManagedCommand({
          id: "cmd-1",
          description: "PR checks",
          monitoring: true,
        }),
      ]);
    });

    const chip = screen.getByTestId("chat-dock-chip-background");
    expect(chipText("background")).toBe("1");
    expect(chip.getAttribute("aria-label")).toBe("Background. 1 running.");
    expect(chipWorking("background")).toBe(true);
    // "running" is said in the sentence and nowhere in the chip's own text.
    expect(chipText("background")).toBe("1");
    expect(
      chip.querySelector("svg.lucide-message-square-clock"),
    ).not.toBeNull();
    expect(chip.querySelector("svg.lucide-circle-pause")).toBeNull();
  });

  // The resting half of the same pair. A shell that has exited and is holding
  // its last output is the one thing on the chip that is genuinely NOT running,
  // and it is told apart by the sentence and the tone - never by a second
  // glyph, which is what made a live watcher read as paused.
  it("rests a shells-only background chip on the same mark, and says held", () => {
    useLayoutStore.getState().setRegionValues("background", { size: "chip" });

    renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [],
      }),
    );
    act(() => {
      managedCommandSession.setHeldUpdates([
        { commandId: "cmd-1", description: "deploy watcher", heldAtMs: 1 },
      ]);
    });

    const chip = screen.getByTestId("chat-dock-chip-background");
    expect(chip.getAttribute("aria-label")).toBe("Background. 1 held.");
    expect(chipWorking("background")).toBe(false);
    // Held work joins the total, so the number no longer reads "0" over a
    // section the panel shows one row for.
    expect(chipText("background")).toBe("1");
    expect(
      chip.querySelector("svg.lucide-message-square-clock"),
    ).not.toBeNull();
    expect(chip.querySelector("svg.lucide-circle-pause")).toBeNull();
  });

  // Held-and-running is the same shell id in both sets: the panel renders it
  // ONCE, as held, so the total must not double count it either.
  it("counts a shell that is both running and held once, as held", () => {
    useLayoutStore.getState().setRegionValues("background", { size: "chip" });

    renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [],
      }),
    );
    act(() => {
      managedCommandSession.setCommands([
        runningManagedCommand({
          id: "cmd-1",
          description: "deploy watcher",
          monitoring: false,
        }),
      ]);
    });
    act(() => {
      managedCommandSession.setHeldUpdates([
        { commandId: "cmd-1", description: "deploy watcher", heldAtMs: 1 },
      ]);
    });

    const chip = screen.getByTestId("chat-dock-chip-background");
    expect(chipText("background")).toBe("1");
    expect(chipWorking("background")).toBe(false);
    expect(chip.getAttribute("aria-label")).toBe("Background. 1 held.");
  });

  // A port forward outlives the turn that made it, so a chat that is
  // otherwise idle can still hold one - and the chip's number has to include
  // it. Seeded through the real chat session store `usePortForwardsForChat`
  // reads, not a mock of the hook.
  it("counts a live port forward in the background chip, with no items or shells", () => {
    useLayoutStore.getState().setRegionValues("background", { size: "chip" });

    renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [],
      }),
    );
    act(() => {
      managedCommandSession.setPortForwards([portForward("forward-1")]);
    });

    const chip = screen.getByTestId("chat-dock-chip-background");
    expect(chipText("background")).toBe("1");
    expect(chipWorking("background")).toBe(false);
    expect(chip.getAttribute("aria-label")).toBe("Background. 1 port forward.");
  });

  // Every part at once: a running background item, a waiting wake, a held
  // shell and a port forward. The total sums all four, the label names each,
  // and the chip lights because something is genuinely running.
  it("sums every part of the background section in one mixed chip", () => {
    useLayoutStore.getState().setRegionValues("background", { size: "chip" });

    renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [
          backgroundCommandItem("task-1", "bun test"),
          backgroundWakeupItem("wake-1", "Review status"),
        ],
      }),
    );
    act(() => {
      managedCommandSession.setHeldUpdates([
        { commandId: "cmd-1", description: "deploy watcher", heldAtMs: 1 },
      ]);
    });
    act(() => {
      managedCommandSession.setPortForwards([portForward("forward-1")]);
    });

    const chip = screen.getByTestId("chat-dock-chip-background");
    expect(chipText("background")).toBe("4");
    expect(chipWorking("background")).toBe(true);
    expect(chip.getAttribute("aria-label")).toBe(
      "Background. 1 running · 1 held · 1 waiting · 1 port forward.",
    );
  });

  // `BackgroundItemsPanel` counts its own header on `dedupeByTaskId(items)`, so
  // a duplicate `taskId` is ONE waiting row there. The chip counted the raw
  // list and said "2 waiting" beside that panel's "1 waiting" - the
  // disagreement `background-item-tree` exists to prevent. The host removes an
  // item atomically at its terminal, so the duplicate is transient rather than
  // expected; it is the asymmetry that is the defect, not the input.
  it("counts a duplicated wakeup task once in the background chip, as the panel header does", () => {
    useLayoutStore.getState().setRegionValues("background", { size: "chip" });

    renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [
          backgroundWakeupItem("wake-1", "Review status"),
          backgroundWakeupItem("wake-1", "Review status"),
        ],
      }),
    );

    const chip = screen.getByTestId("chat-dock-chip-background");
    expect(chip.getAttribute("aria-label")).toBe("Background. 1 waiting.");
  });

  // The most important case now: no self agent, no descendants, but the
  // queue holds prompts *received* from other agents. A received row belongs
  // to the queue alone: it buys the agents chip nothing, and the queue's own
  // chip counts it and lists it.
  it("keeps agent-sent queued rows out of the agents chip when nothing is running", () => {
    useLayoutStore
      .getState()
      .setRegionValues("runningAgents", { size: "chip" });

    renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [
          receivedAgentQueueItem("received-1", "Received prompt one"),
          receivedAgentQueueItem("received-2", "Received prompt two"),
          queuedItem("queue-1", "My own message"),
        ],
        backgroundItems: [],
      }),
    );

    expect(screen.queryByTestId("chat-dock-chip-activeAgents")).toBeNull();

    openQueue();
    const queueRows = screen.getByTestId("queued-message-list");
    expect(within(queueRows).getAllByTestId("queued-message-row")).toHaveLength(
      3,
    );
    const previews = within(queueRows).getAllByTestId(
      "queued-message-content-preview",
    );
    expect(previews.map((preview) => preview.textContent)).toEqual([
      "Received prompt one",
      "Received prompt two",
      "My own message",
    ]);
    expect(
      within(queueRows).getAllByTestId("queued-message-provenance-chip"),
    ).toHaveLength(2);
  });

  // The queue keeps its pause reason while agent-sent and user-typed rows
  // render together, so the held row still says why it paused.
  it("keeps the queue's pausedReason beside received rows", () => {
    useLayoutStore
      .getState()
      .setRegionValues("runningAgents", { size: "chip" });
    const props = surfacesProps({
      restoreContext: EMPTY_RESTORE,
      queueItems: [
        receivedAgentQueueItem("received-1", "Received prompt one"),
        { ...queuedItem("queue-held", "Held message"), status: "paused" },
      ],
      backgroundItems: [],
    });

    renderSurfaces({
      ...props,
      queue: {
        ...props.queue,
        value: {
          ...props.queue.value,
          status: "paused",
          pausedReason: "turn_error",
        },
      },
    });

    openQueue();
    const queueRows = screen.getByTestId("queued-message-list");
    expect(
      within(queueRows)
        .getAllByTestId("queued-message-content-preview")
        .map((row) => row.textContent),
    ).toEqual(["Received prompt one", "Held message"]);
    const heldRow = within(queueRows)
      .getAllByTestId("queued-message-row")
      .find((row) => within(row).queryByText("Held message") !== null);
    if (heldRow === undefined) throw new Error("Expected the held queue row");
    expect(
      within(heldRow).getByTestId("queued-message-status-badge").textContent,
    ).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
  });

  // The roster is bounded by fleet size, so an uncapped join would read a
  // paragraph out before the count a listener actually wanted.
  it("names at most three agents in the chip's label and counts the rest", () => {
    useLayoutStore
      .getState()
      .setRegionValues("runningAgents", { size: "chip" });
    setAgentStopControls({
      self: agentRow("chat-1", "This chat", "turn"),
      descendants: [
        agentRow("child-1", "Child one", "turn"),
        agentRow("child-2", "Child two", "background"),
        agentRow("child-3", "Child three", "turn"),
        agentRow("child-4", "Child four", "turn"),
      ],
    });

    renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [],
      }),
    );

    const chip = screen.getByTestId("chat-dock-chip-activeAgents");
    expect(chipText("activeAgents")).toBe("4");
    expect(chip.getAttribute("aria-label")).toBe(
      "Workers. 4 working. Child one working, Child two in background, Child three working, and 1 more.",
    );
  });

  it("attaches the section's panel on pill click and closes it on the second", () => {
    useLayoutStore.getState().setRegionValues("changedFiles", { size: "chip" });

    renderSurfaces(
      surfacesProps({
        restoreContext: {
          ...EMPTY_RESTORE,
          accumulatedFileChanges: [fileChangeRow("/repo/src/a.ts", 1, 1)],
        },
        queueItems: [],
        backgroundItems: [],
      }),
    );

    const chip = screen.getByTestId("chat-dock-chip-filesChanged");
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByTestId("chat-dock-attached-panel")).toBeNull();

    fireEvent.click(chip);

    expect(chip.getAttribute("aria-pressed")).toBe("true");
    // Attached above the composer with no collapsible header of its own
    // (L-142): the pill is the header, so the rows are simply there.
    const panel = screen.getByTestId("chat-dock-attached-panel");
    expect(panel.getAttribute("data-dock-section")).toBe("filesChanged");
    expect(screen.queryByTestId("accumulated-changes-panel")).toBeNull();

    fireEvent.click(chip);

    expect(chip.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByTestId("chat-dock-attached-panel")).toBeNull();
  });

  // A pill's open state belongs to its pill and must not survive the pill
  // disappearing. Otherwise the NEXT time the section has something to show,
  // it would silently arrive attached rather than as a resting pill - and
  // nothing in this dock ever opens on its own.
  it("forgets the open pill when its section empties, so the pill comes back closed", () => {
    useLayoutStore.getState().setRegionValues("changedFiles", { size: "chip" });
    const withChanges = surfacesProps({
      restoreContext: {
        ...EMPTY_RESTORE,
        accumulatedFileChanges: [fileChangeRow("/repo/src/a.ts", 1, 1)],
      },
      queueItems: [],
      backgroundItems: [],
    });
    const withoutChanges = surfacesProps({
      restoreContext: { ...EMPTY_RESTORE, accumulatedFileChanges: [] },
      queueItems: [],
      backgroundItems: [],
    });

    const { rerender } = renderSurfaces(withChanges);
    fireEvent.click(screen.getByTestId("chat-dock-chip-filesChanged"));
    expect(
      screen
        .getByTestId("chat-dock-attached-panel")
        .getAttribute("data-dock-section"),
    ).toBe("filesChanged");

    rerender(tile(withoutChanges));

    // The pill itself has nothing to show, so it disappears with the panel.
    expect(screen.queryByTestId("chat-dock-chip-filesChanged")).toBeNull();
    expect(screen.queryByTestId("chat-dock-attached-panel")).toBeNull();

    rerender(tile(withChanges));

    // Back as a resting PILL, not re-attached by the memory from before.
    expect(screen.getByTestId("chat-dock-chip-filesChanged")).not.toBeNull();
    expect(screen.queryByTestId("chat-dock-attached-panel")).toBeNull();
  });

  function queueTile(
    items: ReadonlyArray<ChatQueuedItem>,
    status: "idle" | "paused",
  ): ChatLowerInteractionSurfacesProps {
    const props = surfacesProps({
      restoreContext: {
        ...EMPTY_RESTORE,
        accumulatedFileChanges: [fileChangeRow("/repo/src/a.ts", 5, 0)],
      },
      queueItems: items,
      backgroundItems: [],
    });
    return {
      ...props,
      queue: { ...props.queue, value: { ...props.queue.value, status } },
    };
  }

  it("folds the queue to the first chip, and opens and closes its list from there", () => {
    renderSurfaces(queueTile([queuedItem("queued-1", "Do the thing")], "idle"));

    expect(
      [
        ...document.querySelectorAll(
          "[data-testid='chat-dock-compact-strip'] [data-testid^='chat-dock-chip-']",
        ),
      ].map((chip) => chip.getAttribute("data-testid")),
    ).toEqual(["chat-dock-chip-queue", "chat-dock-chip-filesChanged"]);
    const chip = screen.getByTestId("chat-dock-chip-queue");
    expect(chipText("queue")).toBe("1");
    expect(chip.getAttribute("aria-label")).toBe("Message queue. 1 message.");
    expect(screen.queryByTestId("queued-message-row")).toBeNull();

    fireEvent.click(chip);
    expect(
      screen
        .getByTestId("chat-dock-attached-panel")
        .getAttribute("data-dock-section"),
    ).toBe("queue");
    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
    // The panel is its content: the chip already says the name and the count.
    expect(screen.queryByTestId("queued-message-header")).toBeNull();

    fireEvent.click(screen.getByTestId("chat-dock-chip-filesChanged"));
    expect(screen.queryByTestId("queued-message-row")).toBeNull();

    fireEvent.click(screen.getByTestId("chat-dock-chip-queue"));
    fireEvent.click(screen.getByTestId("chat-dock-chip-queue"));
    expect(screen.queryByTestId("chat-dock-attached-panel")).toBeNull();
  });

  it("says on the closed chip that the queue is paused", () => {
    renderSurfaces(
      queueTile(
        [{ ...queuedItem("queued-1", "Do the thing"), status: "paused" }],
        "paused",
      ),
    );

    expect(
      screen.getByTestId("chat-dock-chip-queue").getAttribute("aria-label"),
    ).toBe("Message queue. 1 message, paused.");
  });

  it("rests closed again after the open queue drains", () => {
    const { rerender } = renderSurfaces(
      queueTile([queuedItem("queued-1", "First")], "idle"),
    );
    openQueue();

    rerender(tile(queueTile([], "idle")));
    expect(screen.queryByTestId("chat-dock-chip-queue")).toBeNull();
    expect(screen.queryByTestId("chat-dock-attached-panel")).toBeNull();

    rerender(tile(queueTile([queuedItem("queued-2", "Second")], "idle")));
    expect(screen.getByTestId("chat-dock-chip-queue")).not.toBeNull();
    expect(screen.queryByTestId("queued-message-row")).toBeNull();
  });

  it("draws the queue as its row, with no chip, once its size is Full row", () => {
    useLayoutStore.getState().setRegionValues("messageQueue", { size: "full" });
    renderSurfaces(queueTile([queuedItem("queued-1", "Do the thing")], "idle"));

    expect(screen.queryByTestId("chat-dock-chip-queue")).toBeNull();
    expect(screen.getByTestId("queued-message-header")).not.toBeNull();
    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
    expect(screen.getByTestId("chat-dock-chip-filesChanged")).not.toBeNull();
  });

  // The Detailed preset draws every dock member as a full row rather than a
  // chip. The queue
  // is a full row there too, and draws below every one of them.
  it("draws the queue below the other rows in the Detailed preset", () => {
    useLayoutStore.getState().applyPreset("detailed");
    const props = surfacesProps({
      restoreContext: {
        ...EMPTY_RESTORE,
        accumulatedFileChanges: [fileChangeRow("/repo/src/a.ts", 5, 0)],
      },
      queueItems: [queuedItem("queued-1", "Do the thing")],
      backgroundItems: [],
    });
    renderSurfaces({
      ...props,
      todo: {
        id: "todo-1",
        items: [
          {
            id: "t1",
            status: "pending",
            text: "One",
            priority: null,
            activeForm: null,
          },
        ],
      },
    });

    const changes = screen.getByTestId("accumulated-changes-panel");
    const todo = screen.getByTestId("pinned-todo-panel");
    const queue = screen.getByTestId("queued-message-rows");
    expect(changes.compareDocumentPosition(queue)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(todo.compareDocumentPosition(queue)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });
});

/**
 * L-153: a pill's tooltip is a compact hierarchy - the member's name, then its
 * counts, then a quiet click affordance - and not the run-on accessible
 * sentence it used to repeat.
 *
 * Read through the real tile so the DETAIL LINES are the ones the dock
 * actually builds. The chip component's own test covers how the three lines
 * are drawn; what is pinned here is that every kind has one and that each says
 * something true about that section.
 */
describe("each pill's tooltip", () => {
  /** Radix opens on focus, with no timer to advance. */
  async function tooltipFor(section: string): Promise<HTMLElement> {
    fireEvent.focus(screen.getByTestId(`chat-dock-chip-${section}`));
    return screen.findByRole("tooltip");
  }

  function allPills(): void {
    for (const region of [
      "changedFiles",
      "runningAgents",
      "background",
      "todo",
    ] as const) {
      useLayoutStore.getState().setRegionValues(region, { size: "chip" });
    }
  }

  it("names the member, counts it, and offers the click - per kind", async () => {
    allPills();
    const props = surfacesProps({
      restoreContext: {
        ...EMPTY_RESTORE,
        accumulatedFileChanges: [
          fileChangeRow("/repo/src/a.ts", 47, 0),
          fileChangeRow("/repo/src/b.ts", 0, 9),
          fileChangeRow("/repo/src/c.ts", 1, 0),
        ],
      },
      queueItems: [queuedItem("queued-1", "Do the thing")],
      backgroundItems: [
        backgroundCommandItem("task-1", "bun test"),
        backgroundWakeupItem("wake-1", "Review status"),
      ],
    });
    renderSurfaces({
      ...props,
      todo: {
        id: "todo-1",
        items: [
          {
            id: "t1",
            status: "completed",
            text: "One",
            priority: null,
            activeForm: null,
          },
          {
            id: "t2",
            status: "pending",
            text: "Two",
            priority: null,
            activeForm: null,
          },
        ],
      },
    });

    // The pill's own two measurements, with the pill's own signs - not the
    // screen reader's "47 lines added, 9 removed", which stays on the button.
    expect((await tooltipFor("queue")).textContent).toBe(
      "Message queue1 messageClick to open",
    );
    expect((await tooltipFor("filesChanged")).textContent).toBe(
      `Files changed3 files, +48 ${MINUS}9Click to open`,
    );
    expect((await tooltipFor("todo")).textContent).toBe(
      "Todo1 of 2 doneClick to open",
    );
    // The header's own summary: the running count on the pill cannot say that
    // something is merely waiting, and the tooltip is where that is said.
    expect((await tooltipFor("background")).textContent).toBe(
      "Background1 running · 1 waitingClick to open",
    );
  });

  // Its own render: the agents pill needs a genuinely running agent now that
  // a received A2A row alone no longer creates it (staging round 4) - that
  // case is covered on its own above.
  it("counts the agents rather than listing them, with the agent-sent row still in the queue", async () => {
    allPills();
    setAgentStopControls({
      self: agentRow("chat-1", "This chat", "turn"),
      descendants: [agentRow("child-1", "Child one", "background")],
    });
    renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [receivedAgentQueueItem("received-1", "Received prompt")],
        backgroundItems: [],
      }),
    );

    // Plain working count, no "· N" split for received rows any more.
    expect(chipText("activeAgents")).toBe("1");
    expect(chipText("activeAgents")).not.toContain("·");
    expect((await tooltipFor("activeAgents")).textContent).toBe(
      "Workers1 workingClick to open",
    );
    // The ROSTER - who is working, by name - stays on the accessible
    // sentence. A tooltip that named three workers and "and 2 more" under a
    // heading would stop being the small block L-153 asks for, and the panel
    // one click away is the list.
    expect(
      screen
        .getByTestId("chat-dock-chip-activeAgents")
        .getAttribute("aria-label"),
    ).toBe("Workers. 1 working. Child one in background.");

    // The received row still sits in the queue, with no click needed.
    openQueue();
    const queueRows = screen.getByTestId("queued-message-list");
    expect(within(queueRows).getAllByTestId("queued-message-row")).toHaveLength(
      1,
    );
    expect(
      within(queueRows).getAllByTestId("queued-message-provenance-chip"),
    ).toHaveLength(1);
  });

  it("offers to CLOSE the pill that is open", async () => {
    allPills();
    renderSurfaces(
      surfacesProps({
        restoreContext: {
          ...EMPTY_RESTORE,
          accumulatedFileChanges: [fileChangeRow("/repo/src/a.ts", 5, 0)],
        },
        queueItems: [],
        backgroundItems: [],
      }),
    );

    fireEvent.click(screen.getByTestId("chat-dock-chip-filesChanged"));

    // The last line follows `aria-pressed` rather than restating it, so the
    // open pill never offers to do what it has already done.
    expect((await tooltipFor("filesChanged")).textContent).toBe(
      "Files changed1 file, +5Click to close",
    );
  });
});

describe("useChatDockChrome's Sandboxes pill", () => {
  function chromeFor(sandboxes: ReadonlyArray<SandboxSummary>) {
    return renderHook(() =>
      useChatDockChrome({
        snapshotLoaded: true,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        restore: EMPTY_RESTORE,
        selfAgent: null,
        activeAgents: [],
        activeAgentsVisible: false,
        backgroundVisible: false,
        backgroundItems: [],
        runningManagedCommands: [],
        heldManagedCommands: [],
        backgroundFailureToken: null,
        portForwardCount: 0,
        sandboxes,
        queue: { status: "idle", items: [] },
        todo: null,
        codexGoal: null,
      }),
    ).result.current;
  }

  function foldToChip(): void {
    useLayoutStore.getState().setRegionValues("sandboxes", { size: "chip" });
  }

  it("counts the sandboxes and marks one awake without calling it work in flight", () => {
    foldToChip();

    const chrome = chromeFor([
      sandboxSummaryFixture({ id: "sbx_1", state: "awake" }),
      sandboxSummaryFixture({ id: "sbx_2", state: "suspended" }),
    ]);

    expect(chrome.strip.chips).toEqual([
      expect.objectContaining({
        section: "sandboxes",
        text: "2",
        awake: true,
        working: false,
        label: "Sandboxes. 2 sandboxes, 1 awake.",
      }),
    ]);
  });

  it("is working, not awake, while a sandbox is being created", () => {
    foldToChip();

    const chrome = chromeFor([sandboxSummaryFixture({ state: "creating" })]);

    expect(chrome.strip.chips).toEqual([
      expect.objectContaining({ working: true, awake: false }),
    ]);
  });

  it("makes no pill and folds nothing for a chat with no sandboxes", () => {
    foldToChip();

    const chrome = chromeFor([]);

    expect(chrome.strip.chips).toEqual([]);
    expect(chrome.folded.has("sandboxes")).toBe(false);
  });

  it("leaves a full-size member unfolded, with content", () => {
    useLayoutStore.getState().setRegionValues("sandboxes", { size: "full" });
    const chrome = chromeFor([sandboxSummaryFixture({})]);

    expect(chrome.folded.has("sandboxes")).toBe(false);
    expect(chrome.hotspots.sandboxes.hasContent).toBe(true);
  });
});

describe("useChatDockChrome's Goal pill", () => {
  // Long enough that any fixed cut would show; the chip carries it whole.
  const LONG_OBJECTIVE =
    "Ship all release notes\nand tags for staging, then announce the release";

  function chromeFor(goal: CodexGoal | null, snapshotLoaded: boolean) {
    return renderHook(() =>
      useChatDockChrome({
        snapshotLoaded,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        restore: EMPTY_RESTORE,
        selfAgent: null,
        activeAgents: [],
        activeAgentsVisible: false,
        backgroundVisible: false,
        backgroundItems: [],
        runningManagedCommands: [],
        heldManagedCommands: [],
        backgroundFailureToken: null,
        portForwardCount: 0,
        sandboxes: [],
        queue: { status: "idle", items: [] },
        todo: null,
        codexGoal: goal,
      }),
    ).result.current;
  }

  function foldToChip(): void {
    useLayoutStore.getState().setRegionValues("goal", { size: "chip" });
  }

  it("prints the status as its short form and the whole objective on one line as its caption", () => {
    foldToChip();

    const chrome = chromeFor(
      codexGoal({ status: "active", objective: LONG_OBJECTIVE }),
      true,
    );

    expect(chrome.folded.has("goal")).toBe(true);
    expect(chrome.strip.chips).toEqual([
      expect.objectContaining({
        section: "goal",
        glyph: "goal",
        text: "Active",
        caption:
          "Ship all release notes and tags for staging, then announce the release",
        label:
          "Goal. Active. Ship all release notes and tags for staging, then announce the release.",
        working: true,
        pulseToken: "goal:active",
      }),
    ]);
  });

  it("rests while the goal is not active, and rings on its status", () => {
    foldToChip();

    const chrome = chromeFor(codexGoal({ status: "blocked" }), true);

    expect(chrome.strip.chips).toEqual([
      expect.objectContaining({
        text: "Blocked",
        caption: "Ship the release notes",
        working: false,
        pulseToken: "goal:blocked",
      }),
    ]);
  });

  it.each<{
    readonly goal: CodexGoal | null;
    readonly snapshotLoaded: boolean;
  }>([
    { goal: null, snapshotLoaded: true },
    { goal: codexGoal({}), snapshotLoaded: false },
  ])(
    "makes no pill and folds nothing with no goal to draw (snapshot loaded: $snapshotLoaded)",
    ({ goal, snapshotLoaded }) => {
      foldToChip();

      const chrome = chromeFor(goal, snapshotLoaded);

      expect(chrome.strip.chips).toEqual([]);
      expect(chrome.folded.has("goal")).toBe(false);
      expect(chrome.hotspots.goal.hasContent).toBe(false);
    },
  );

  it("draws nothing for a Hidden goal, neither row nor pill", async () => {
    useLayoutStore.getState().setRegionValues("goal", { size: "full" });
    renderSurfaces({
      ...surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [],
      }),
      codexGoal: codexGoal({ status: "active" }),
    });
    expect(screen.getByTestId("codex-goal-panel")).toBeTruthy();

    act(() => {
      useLayoutStore.getState().setRegionValues("goal", { shown: "hidden" });
    });

    await waitFor(() =>
      expect(screen.queryByTestId("codex-goal-panel")).toBeNull(),
    );
    expect(screen.queryByTestId("chat-dock-chip-goal")).toBeNull();
    expect(
      screen.getByTestId("composer-stub").getAttribute("data-top-spacing"),
    ).toBe("normal");
  });
});

describe("the dock's Sandboxes member over the sandbox list", () => {
  it("counts only the sandboxes this chat's agent created", async () => {
    const binding = createFakeSandboxBinding();
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          sandboxSummaryFixture({
            id: "sbx_own",
            createdByAgentId: CHAT_ID,
            createdByTaskId: EPIC_ID,
          }),
          sandboxSummaryFixture({
            id: "sbx_other",
            createdByAgentId: "chat-2",
          }),
        ],
      },
    });
    sandboxHost.binding = binding;
    // At pill size: a full row's own row reads need a whole host runtime.
    useLayoutStore.getState().setRegionValues("sandboxes", { size: "chip" });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u-me", username: "me" },
    });

    renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [],
      }),
    );

    expect(
      (await screen.findByTestId("chat-dock-chip-sandboxes")).textContent,
    ).toBe("1");
  });

  it("prints the sandbox's own idle period on the row", async () => {
    useLayoutStore.getState().setRegionValues("sandboxes", { size: "full" });
    const binding = createFakeSandboxBinding();
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          sandboxSummaryFixture({
            id: "sbx_idle",
            createdByAgentId: CHAT_ID,
            createdByTaskId: EPIC_ID,
            idleMinutes: 45,
            burst: true,
          }),
        ],
      },
    });
    Object.assign(binding.auth, {
      fetchAuthenticatedUser: () => Promise.resolve(null),
    });
    sandboxHost.binding = binding;
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u-me", username: "me" },
    });

    renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [],
      }),
    );
    fireEvent.click(
      within(await screen.findByTestId("sandboxes-panel")).getByRole("button", {
        expanded: false,
      }),
    );

    expect(
      (await screen.findByTestId("sandbox-status-row-details")).textContent,
    ).toBe("Linux · 2 vCPU · 4 GB · Suspends after 45 idle min");
  });

  it("gives the composer its own top padding while the member is Hidden", async () => {
    useLayoutStore.getState().setRegionValues("sandboxes", { size: "full" });
    const binding = createFakeSandboxBinding();
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          sandboxSummaryFixture({
            id: "sbx_hidden",
            createdByAgentId: CHAT_ID,
            createdByTaskId: EPIC_ID,
          }),
        ],
      },
    });
    Object.assign(binding.auth, {
      fetchAuthenticatedUser: () => Promise.resolve(null),
    });
    sandboxHost.binding = binding;
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u-me", username: "me" },
    });
    const composerSpacing = (): string | null =>
      screen.getByTestId("composer-stub").getAttribute("data-top-spacing");

    renderSurfaces(
      surfacesProps({
        restoreContext: EMPTY_RESTORE,
        queueItems: [],
        backgroundItems: [],
      }),
    );
    await screen.findByTestId("sandboxes-panel");
    expect(composerSpacing()).toBe("connected");

    act(() => {
      useLayoutStore
        .getState()
        .setRegionValues("sandboxes", { shown: "hidden" });
    });

    await waitFor(() =>
      expect(screen.queryByTestId("sandboxes-panel")).toBeNull(),
    );
    expect(composerSpacing()).toBe("normal");
  });
});

describe("a bot's worker line vs the dock Workers row across Focus and Detailed views", () => {
  let failureSeq = 0;

  function seedChats(chatKind: "bot" | "agent"): void {
    const chats = [
      chatProjection(CHAT_ID, { chatKind, hostId: HOST_ID }),
      chatProjection("worker-working", {
        chatKind: "agent",
        parentId: CHAT_ID,
        hostId: HOST_ID,
        title: "Working child",
      }),
      chatProjection("worker-failed", {
        chatKind: "agent",
        parentId: CHAT_ID,
        hostId: HOST_ID,
        title: "Failed child",
      }),
    ];
    epicHandle.store.setState({
      chats: {
        allIds: chats.map((chat) => chat.id),
        byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
      },
    });
    const failureId = `dock-chrome-worker-failure-${String(++failureSeq)}`;
    act(() => {
      __setAgentActivityStateForTests(
        {
          [EPIC_ID]: {
            working: ["worker-working"],
            turn: ["worker-working"],
          },
        },
        "local",
        "connected",
      );
      const local = useAppLocalNotificationsStore.getState();
      local.activateIdentity("viewer");
      local.upsert({
        id: failureId,
        originHostId: HOST_ID,
        updatedAt: 10 + failureSeq,
        readAt: null,
        kind: "stream.transport.error",
        sourceRef: null,
        payload: { kind: "chat", epicId: EPIC_ID, chatId: "worker-failed" },
        message: "The connection to the chat dropped",
        detail: null,
      });
    });
    setAgentStopControls({
      self: agentRow(CHAT_ID, "This chat", "turn"),
      descendants: [agentRow("worker-working", "Working child", "turn")],
    });
  }

  afterEach(() => {
    act(() => {
      __setAgentActivityStateForTests({}, "local", "connected");
      useAppLocalNotificationsStore.setState(
        useAppLocalNotificationsStore.getInitialState(),
        true,
      );
    });
  });

  it.each([
    { skin: false, label: "Detailed view (skin off)" },
    { skin: true, label: "Focus view (skin on)" },
  ])(
    "renders the bot's working status, Workers and Failed segments, and no dock Workers chip or row in $label",
    ({ skin }) => {
      seedChats("bot");
      useLayoutStore
        .getState()
        .setRegionValues("runningAgents", { size: "chip" });

      render(
        <CourierSkinContext value={skin}>
          <CourierWorkingContext value>
            {tile(
              surfacesProps({
                restoreContext: EMPTY_RESTORE,
                queueItems: [],
                backgroundItems: [],
              }),
            )}
          </CourierWorkingContext>
        </CourierSkinContext>,
        { wrapper: WithTestQueryClient },
      );

      expect(screen.getByTestId("courier-working-status")).not.toBeNull();
      expect(screen.getByTestId("courier-workers-chip").textContent).toBe("1");
      expect(
        screen.getByTestId("courier-failed-workers-chip").textContent,
      ).toBe("1");
      expect(screen.queryByTestId("chat-dock-chip-activeAgents")).toBeNull();
      expect(screen.queryByTestId("active-agents-panel")).toBeNull();
    },
  );

  it("suppresses the full-size Workers row in a bot's chat even in Detailed view", () => {
    seedChats("bot");
    useLayoutStore
      .getState()
      .setRegionValues("runningAgents", { size: "full" });

    render(
      <CourierSkinContext value={false}>
        <CourierWorkingContext value>
          {tile(
            surfacesProps({
              restoreContext: EMPTY_RESTORE,
              queueItems: [],
              backgroundItems: [],
            }),
          )}
        </CourierWorkingContext>
      </CourierSkinContext>,
      { wrapper: WithTestQueryClient },
    );

    expect(screen.getByTestId("courier-workers-chip")).not.toBeNull();
    expect(screen.queryByTestId("active-agents-panel")).toBeNull();
    expect(screen.queryByTestId("chat-dock-chip-activeAgents")).toBeNull();
  });

  it("still renders the Workers chip and full row in a non-bot chat with the skin off", () => {
    seedChats("agent");
    useLayoutStore
      .getState()
      .setRegionValues("runningAgents", { size: "chip" });

    const { rerender } = render(
      <CourierSkinContext value={false}>
        <CourierWorkingContext value>
          {tile(
            surfacesProps({
              restoreContext: EMPTY_RESTORE,
              queueItems: [],
              backgroundItems: [],
            }),
          )}
        </CourierWorkingContext>
      </CourierSkinContext>,
      { wrapper: WithTestQueryClient },
    );

    expect(screen.getByTestId("chat-dock-chip-activeAgents")).not.toBeNull();
    expect(screen.queryByTestId("courier-workers-chip")).toBeNull();
    expect(screen.queryByTestId("courier-failed-workers-chip")).toBeNull();
    expect(screen.queryByTestId("courier-working-status")).toBeNull();

    act(() => {
      useLayoutStore
        .getState()
        .setRegionValues("runningAgents", { size: "full" });
    });
    rerender(
      <CourierSkinContext value={false}>
        <CourierWorkingContext value>
          {tile(
            surfacesProps({
              restoreContext: EMPTY_RESTORE,
              queueItems: [],
              backgroundItems: [],
            }),
          )}
        </CourierWorkingContext>
      </CourierSkinContext>,
    );

    expect(screen.getByTestId("active-agents-panel")).not.toBeNull();
    expect(screen.queryByTestId("courier-workers-chip")).toBeNull();
  });
});
