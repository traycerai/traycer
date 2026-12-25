import { useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  chatApprovalStateSchema,
  type BackgroundItem,
  type ChatApprovalState,
  type ChatQueuedPromptItem,
  type ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import {
  ChatDockWorkspaceControls,
  ChatLowerInteractionSurfaces,
  type ChatLowerInteractionSurfacesProps,
} from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  SAMPLE_NO_PENDING_STOPS,
  SAMPLE_RESTORE,
  sampleNoop,
} from "@/components/sample-workspace/sample-workspace-scene";
import { HostWorkspaceSelector } from "@/components/home/host-workspace-selector/host-workspace-selector";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * A CHAT WHOSE STATED KIND IS AGENT, as its live tile draws it: the tile's own
 * lower surface (`ChatLowerInteractionSurfaces`, what `ChatTile` renders under
 * the transcript of a saved chat tab) given the access the tile gives such a
 * chat (`messageInput: false`). A turn is running, an approval is pending, a
 * message the person queued before the chat was labelled is waiting and a
 * command is running.
 *
 * No message box: the notice stands in its place, carrying Stop. The approval,
 * the queue with its operating controls and the running work stay; the queued
 * message has no Edit or Steer. `window.__agentChat` reports what the person's
 * clicks asked for. `browser-tests/agent-chat-read-only.spec.ts` drives it.
 */

const EPIC_ID = "epic-agent-chat";
const CHAT_ID = "chat-agent";
const HOST_ID = "host-agent-chat";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet-4-5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const QUEUED_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Then rerun the login tests." }],
    },
  ],
};

/**
 * A message the person queued before the chat was labelled an agent's: the
 * queue's only row. (One an agent queued has no row actions at all.)
 */
const QUEUED_EARLIER: ChatQueuedPromptItem = {
  kind: "prompt",
  queueItemId: "queued-earlier",
  messageId: "queued-earlier-message",
  message: { kind: "user", content: QUEUED_CONTENT, browserAnnotations: [] },
  sender: { type: "user", userId: "owner-agent-chat" },
  settings: SETTINGS,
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

const RUNNING_COMMAND: BackgroundItem = {
  taskId: "task-tests",
  kind: "command",
  title: "bun run test:login",
  blockId: "task-tests-block",
  parentTaskId: null,
  scheduledFor: null,
  individualStopUnavailable: null,
};

const PENDING_APPROVAL: ChatApprovalState = chatApprovalStateSchema.parse({
  approvalId: "approval-push",
  toolName: "bash",
  description: "git push origin fix/login",
  input: null,
  // Asked a couple of minutes before the page opened.
  requestedAt: Date.now() - 2 * 60_000,
  kind: "tool",
  planId: null,
  actions: [],
  reason: null,
  reviewing: null,
});

/** The row the tile builds for its message box, over a worktree of the repo. */
const WORKSPACE_CONTROLS = (
  <ChatDockWorkspaceControls
    hostWorkspaceSelector={
      <HostWorkspaceSelector
        disabled={false}
        surface={{
          kind: "chat",
          hostId: HOST_ID,
          epicId: EPIC_ID,
          tabId: "view-tab",
          ownerId: CHAT_ID,
          binding: {
            entries: [
              {
                workspacePath: "/repo/web-app",
                mode: "worktree",
                repoIdentifier: { owner: "acme", repo: "web-app" },
                worktreePath: "/worktrees/web-app/fix-login",
                branch: "fix/login",
                isPrimary: true,
                isImported: false,
                setupState: "not_required",
                setupTerminalSessionId: null,
                setupExitCode: null,
                setupFailedAt: null,
                createdAt: 1,
              },
            ],
          },
          isOwnerActive: true,
          hasActiveTurn: true,
          ownerLabel: "Fix the login redirect",
          inFlightWorktreeIntent: null,
          failedWorktreePaths: [],
          queueEdit: null,
          missingWorktreePaths: [],
          bindingResolved: true,
          onBindingCommitted: null,
          onMoveToHost: null,
          readOnly: true,
          folderless: false,
        }}
      />
    }
    usageChip={null}
  />
);

interface AgentChatProbe {
  ready: boolean;
  readonly decisions: () => ReadonlyArray<readonly [string, boolean]>;
  readonly stops: () => number;
  readonly cancelled: () => ReadonlyArray<string>;
}

interface ProbeWindow extends Window {
  __agentChat?: AgentChatProbe;
}
const probeWindow: ProbeWindow = window;

const decisions: Array<readonly [string, boolean]> = [];
const cancelled: string[] = [];
let stops = 0;
const probe: AgentChatProbe = {
  ready: false,
  decisions: () => [...decisions],
  stops: () => stops,
  cancelled: () => [...cancelled],
};
probeWindow.__agentChat = probe;

function surfaceProps(
  approvals: ReadonlyArray<ChatApprovalState>,
  onDecision: (approvalId: string, approved: boolean) => void,
): ChatLowerInteractionSurfacesProps {
  return {
    epicId: EPIC_ID,
    viewTabId: "view-tab",
    chatId: CHAT_ID,
    hostId: HOST_ID,
    runtime: { snapshotLoaded: true },
    access: {
      isViewer: false,
      sandboxesReadOnly: false,
      isCopy: false,
      canAct: true,
      readOnlyNotice: null,
      messageInput: false,
      accessPending: false,
      onRetryAccess: undefined,
    },
    turn: {
      activeTurnStatus: "running",
      steerCapable: true,
      steerProtocolSupported: true,
      autoPermissionModeProtocolSupported: null,
      ultracodeProtocolSupported: false,
      getDraftBlobBridgeSupported: () => false,
      getActiveTurnForSteer: () => null,
      getStopConfirmationTarget: () => ({
        turnId: "turn-1",
        revision: 1,
        connectionEpoch: 1,
      }),
      stopDisabled: false,
      onStopTurn: () => {
        stops += 1;
        return null;
      },
    },
    interview: {
      pending: null,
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
      pendingApprovals: approvals,
      onFileEditDecision: sampleNoop,
      onApprovalDecision: onDecision,
      highlightedApprovalId: null,
      ruleDraftWorkspace: { remote: null, branch: null },
      onOpenSettings: sampleNoop,
    },
    queue: {
      editingItem: null,
      editingItemId: null,
      editChangesWorkspace: false,
      editFoldersBlocked: false,
      value: { status: "running", items: [QUEUED_EARLIER] },
      onEdit: sampleNoop,
      onCancel: (item) => {
        cancelled.push(item.queueItemId);
      },
      onAbortSteer: sampleNoop,
      onCancelEdit: sampleNoop,
      onStopBackgroundItem: () => null,
      onStopAllBackgroundItems: () => null,
      onStopBackgroundSession: () => null,
      onReorder: sampleNoop,
      onLegacyResume: null,
      onSteerNow: sampleNoop,
    },
    composer: {
      sessionSettingsSeed: SETTINGS,
      supplyFiles: () => null,
      fallbackSettingsSeed: SETTINGS,
      nodeId: CHAT_ID,
      isActive: true,
      mentionRoots: [],
      runWorkingDirectory: null,
      fallbackToGlobalMentionRoots: false,
      currentEpicId: EPIC_ID,
      onSubmitMessage: () => false,
      onSideChat: () => false,
      onSettingsChange: null,
      workspaceControls: WORKSPACE_CONTROLS,
      workspaceAvailability: WORKSPACE_COMPOSER_READY,
      onClone: sampleNoop,
      onContinueOnTeamHosts: sampleNoop,
    },
    todo: null,
    codexGoal: null,
    restoreContext: { ...SAMPLE_RESTORE, accumulatedFileChanges: [] },
    providerFallback: NO_PROVIDER_FALLBACK,
    backgroundItems: [RUNNING_COMMAND],
    backgroundStopPendingTaskIds: SAMPLE_NO_PENDING_STOPS,
    backgroundStopAllPending: false,
    backgroundSessionStopPending: false,
    onBackgroundItemClick: sampleNoop,
    subagentView: null,
  };
}

export function AgentChatReadOnlyFixture(): ReactElement {
  const [approvals, setApprovals] = useState<ReadonlyArray<ChatApprovalState>>([
    PENDING_APPROVAL,
  ]);
  const decide = (approvalId: string, approved: boolean): void => {
    decisions.push([approvalId, approved]);
    setApprovals((held) =>
      held.filter((approval) => approval.approvalId !== approvalId),
    );
  };
  return (
    <div
      data-testid="agent-chat-tile"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas text-foreground"
    >
      <div className="border-b border-canvas-border/70 px-4 py-2 text-ui-sm font-medium">
        Fix the login redirect
      </div>
      <div className="min-h-0 flex-1" />
      <ChatLowerInteractionSurfaces {...surfaceProps(approvals, decide)} />
    </div>
  );
}

const queryClient = createPageQueryClient();

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/agent-chat-read-only",
    version: "2.0.0",
    pid: 1,
    systemHostName: "agent-chat-read-only",
    displayName: "Ada's MacBook Pro",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `agent-chat-read-only-${String(++requestCounter)}`,
    handlers: {},
  });

const EPIC_SESSION = openStoreForTest({
  epicId: EPIC_ID,
  userId: null,
  factories: silentLaneFactories(),
  writeCommand: null,
});
getOpenEpicRegistry().acquire(EPIC_ID, () => EPIC_SESSION);

const container = document.querySelector("#root");
if (container === null) throw new Error("probe root missing");
const rootRoute = createRootRoute({
  component: () => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={<div data-fixture-runtime-fallback />}
        >
          <LazyMotion features={domAnimation}>
            <TooltipProvider>
              <EpicSessionContext value={EPIC_SESSION}>
                <TabHostProvider hostId={HOST_ID}>
                  <AgentChatReadOnlyFixture />
                </TabHostProvider>
              </EpicSessionContext>
            </TooltipProvider>
          </LazyMotion>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  ),
});
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => null,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});
createRoot(container).render(<RouterProvider router={router} />);
probe.ready = true;
