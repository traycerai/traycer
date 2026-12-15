import {
  useEffect,
  useId,
  useLayoutEffect,
  useState,
  type ReactElement,
} from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { InterviewQuestion } from "@traycer/protocol/persistence/epic/schemas";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import {
  type BackgroundItem,
  type ChatApprovalState,
  type ChatQueuedPromptItem,
  type ChatRequest,
  type ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { CourierWorkerLists } from "@/components/courier/courier-worker-lists";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  ChatAttachmentScopeContext,
  type ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import {
  NO_QUEUED_MESSAGE_STAGES,
  QueuedMessageStagesContext,
} from "@/components/chat/queued-message-stages";
import type { CourierBotDoing } from "@/components/courier/courier-bot-doing";
import {
  CourierBotDoingContext,
  CourierLineContext,
  CourierSkinContext,
  CourierWorkingContext,
} from "@/components/courier/courier-skin-context";
import {
  CourierWorkerList,
  CourierWorkingLine,
  CourierWorkingStatus,
} from "@/components/courier/courier-working-line";
import { courierWorkerLists } from "@/components/courier/__tests__/courier-workers-fixture";
import { courierWorkerSections } from "@/components/courier/courier-worker-sections";
import {
  ChatDockRowLeadContext,
  type ChatDockRowLead,
} from "@/components/chat/chat-dock-compact-context";
import {
  ChatLowerInteractionSurfaces,
  type ChatLowerInteractionSurfacesProps,
} from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import {
  ChatLowerDock as RestoredChatLowerDock,
  RestoredChatComposerOwner,
  RestoredChatComposerSnapshot,
} from "@/components/chat/composer/restored-chat-composer";
import { ComposerStartupTileContext } from "@/components/chat/composer/composer-startup-text-context";
import type { BoundRestoredChatDraft } from "@/lib/composer/restored-chat-draft";
import type { StartupChatTile } from "@/lib/composer/startup-keys";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import {
  SAMPLE_BACKGROUND_ITEMS,
  SAMPLE_NO_PENDING_STOPS,
  SAMPLE_RESTORE,
  SAMPLE_SANDBOXES,
  SAMPLE_TODO,
  sampleNoop,
} from "@/components/sample-workspace/sample-workspace-scene";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useLowerSurfacesInsetHeight } from "@/components/chat/chat-dock-overlay-list";
import { cn } from "@/lib/utils";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { __setHostAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  useHostNotificationsStore,
  type HostNotificationFeedEntry,
} from "@/stores/notifications/host-notifications-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  setWorkerListOpen,
  useWorkerListOpen,
} from "@/stores/task-bots/working-agents-open-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { isPublishedChatTileRef } from "@/stores/epics/canvas/types";
import { setNativeKeyboardSnapshot } from "@/lib/native-keyboard";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  choiceField,
  inputRequest,
  permissionRequest,
  questionInput,
} from "@/stores/chats/__tests__/request-test-support";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * THE ROW ABOVE THE MESSAGE BOX, as a bot's tile draws it.
 *
 * The real `ChatLowerInteractionSurfaces` (the dock's chips, the bot's working
 * line, the queue, a pending question and the message box) in the positioning
 * layer the tile puts it in: `pointer-events-none absolute inset-x-0 bottom-0
 * z-10` over a scrolled transcript, whose bottom inset is the layer's measured
 * height, as `ChatTile` feeds `composerOverlayHeight`. The transcript is
 * filler text of this file's own, never a real chat's.
 *
 * The layout is the Compact preset, where file changes, background tasks and
 * the Todo are chips. A bot's chat, in either view: with the bot working it
 * has the working line; `window.__lowerDock.set`
 * changes any of:
 * - `working`: `none`, `plain` (the bot's turn runs, no worker), `agents` (its
 *   turn runs and N workers run) or `waiting` (its turn has ended while N
 *   workers run: "Waiting on workers", the count on the chip);
 * - `agents`: how many workers run, for `agents` and `waiting`;
 * - `background`: how many of those workers only wait in the background (a
 *   command, a monitor); the rest are in a turn;
 * - `failed`: how many more workers of the bot show an unread failure;
 * - `list`: `none`, `working` or `failed`, the worker list that is open;
 * - `doing`: the bot's step, a `CourierBotDoing`, for `plain` and `agents`.
 *   The line holds each wording 600 ms, so a change shows after that;
 * - `titles`: `mixed` (only as a query parameter) gives the workers titles of
 *   20, 60 and 120 characters and three kinds of harness mark;
 * - `root`: the text size in pixels (the app's own setting; 15 by default),
 *   only as a query parameter;
 * - `theme`: `light` or `dark` (only as a query parameter);
 * - `chips`: `none`, `one` (file changes) or `many` (file changes, background
 *   tasks, Todo);
 * - `view`: `bots` (conversation skin) or `detailed` (skin off; the line
 *   stands where it does in the conversation);
 * - `chat`: `bot` (a bot's chat, with the working line in both views) or
 *   `agent` (not a bot's chat: no working line, skin off, Workers chip);
 * - `preset`: `compact` (default) or `default` (only as a query parameter);
 * - `question`: a pending question, which the working line gives way to;
 * - `requests`: how many open question requests the chat session holds
 *   (default 0), so the open-requests bar renders above the message box;
 * - `childRequests`: how many open permission requests a child agent under
 *   the chat holds (default 0), so the child-request card stack renders;
 * - `pane`: caps the tile's width in pixels (default none), like a narrow
 *   split pane in the app while keeping the desktop viewport;
 * - `queue`: a message queued behind the running turn;
 * - `tintTranscript`: the transcript turns into one flat magenta ground, its
 *   lines hidden, so a screenshot's pixel tells whether the transcript shows
 *   there or something is painted over it;
 * and `scrollTo("top" | "bottom")` moves the transcript.
 * The same names, as query parameters, set the first state.
 * `browser-tests/chat-lower-dock-row.spec.ts` drives it.
 */

const EPIC_ID = "epic-lower-dock";
const CHAT_ID = "chat-lower-dock-bot";
const HOST_ID = "host-lower-dock";
const CHILD_REQUEST_CHAT_ID = "child-request-lower-dock";
const CHILD_HOST_ID = "host-lower-dock-child";
/** The bot's own agent, which the worker list's Stop all stops. */
const BOT_AGENT: AgentRow = {
  id: CHAT_ID,
  title: "Filler bot",
  activity: "turn",
  hostId: HOST_ID,
};
const RESTORED_TILE: StartupChatTile = {
  epicId: EPIC_ID,
  chatId: CHAT_ID,
  viewTabId: "view-tab",
  tileInstanceId: "lower-dock-restored-tile",
};
const RESTORED_BINDING: BoundRestoredChatDraft = {
  tile: RESTORED_TILE,
  hostId: HOST_ID,
  canRetain: () => true,
  mayConfirm: () => true,
  mayEdit: () => true,
};
const ATTACHMENT_SCOPE: ChatAttachmentScopeValue = {
  epicId: EPIC_ID,
  chatId: CHAT_ID,
  hostId: HOST_ID,
  servingHostId: HOST_ID,
  computerOutOfReach: false,
  hostVersion: null,
  client: null,
};
const OPEN_REQUEST_TITLES = [
  "Which currency should the report use?",
  "Ship to which region?",
  "Which account pays?",
] as const;
const NOW = Date.now();

type WorkingState = "none" | "plain" | "agents" | "waiting";

const DOINGS = [
  "thinking",
  "writingToYou",
  "messagingWorker",
  "messagingBot",
  "messagingThread",
  "sendingMessage",
  "reading",
  "searching",
  "editing",
  "runningCommand",
  "browsing",
  "usingTool",
  "runningSubagent",
  "compacting",
  "retrying",
  "stopping",
  "working",
] as const satisfies ReadonlyArray<CourierBotDoing>;

type ChipsState = "none" | "one" | "many";
type ViewState = "bots" | "detailed";
type ChatMode = "bot" | "agent";
type ListState = "none" | "working" | "failed";

interface DockState {
  readonly working: WorkingState;
  readonly agents: number;
  readonly background: number;
  readonly failed: number;
  readonly list: ListState;
  readonly doing: CourierBotDoing;
  readonly chips: ChipsState;
  readonly view: ViewState;
  readonly chat: ChatMode;
  readonly question: boolean;
  readonly requests: number;
  readonly childRequests: number;
  readonly pane: number | null;
  readonly queue: boolean;
  readonly reconnecting: boolean;
  readonly tintTranscript: boolean;
}

interface RecordedStop {
  readonly epicId: string;
  readonly agentId: string;
  readonly cascade: boolean;
}

interface LowerDockProbe {
  ready: boolean;
  readonly set: (patch: Partial<DockState>) => void;
  readonly state: () => DockState;
  /** Scrolls the transcript to its first or its last line. */
  readonly scrollTo: (end: "top" | "bottom") => void;
  readonly dismissKeyboard: () => void;
  readonly enterKeyboard: () => void;
  /** Drives the real native keyboard snapshot without switching to the fallback row. */
  readonly setNativeKeyboard: (open: boolean, insetPx: number) => void;
  readonly stops: () => ReadonlyArray<RecordedStop>;
  readonly clearStops: () => void;
  readonly holdStops: () => void;
  readonly releaseStops: () => void;
  readonly openedChats: () => ReadonlyArray<string>;
}

interface ProbeWindow extends Window {
  __lowerDock?: LowerDockProbe;
}
const probeWindow: ProbeWindow = window;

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
      content: [{ type: "text", text: "Then rerun the filler checks." }],
    },
  ],
};

const QUEUED_PROMPT: ChatQueuedPromptItem = {
  kind: "prompt",
  queueItemId: "queued-filler",
  messageId: "queued-filler-message",
  message: { kind: "user", content: QUEUED_CONTENT, browserAnnotations: [] },
  sender: { type: "user", userId: "owner-lower-dock" },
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

const PENDING_TOOL_APPROVAL: ChatApprovalState = {
  approvalId: "approval-lower-dock-1",
  toolName: "shell",
  description: "Run filler check",
  input: null,
  requestedAt: 1,
  reason: null,
  reviewing: null,
  kind: "tool",
  planId: null,
  actions: [],
};

function fixtureQueuedItems(queue: boolean): ChatQueuedPromptItem[] {
  const count = Number(
    new URLSearchParams(window.location.search).get("queueCount") ?? "0",
  );
  if (count > 0) {
    return Array.from({ length: count }, (_, index) => ({
      ...QUEUED_PROMPT,
      queueItemId: `queued-filler-${String(index + 1)}`,
      messageId: `queued-filler-message-${String(index + 1)}`,
    }));
  }
  return queue ? [QUEUED_PROMPT] : [];
}

function fixturePendingApprovals(): ReadonlyArray<ChatApprovalState> {
  return new URLSearchParams(window.location.search).get("approval") === "1"
    ? [PENDING_TOOL_APPROVAL]
    : [];
}

const QUESTION: InterviewQuestion = {
  questionId: "question-1",
  question: "Which of these should the bot work on first?",
  header: "Next job",
  allowsCustomAnswer: true,
  multiSelect: false,
  options: [
    { label: "Option 1", preview: null, description: "The first choice." },
    { label: "Option 2", preview: null, description: "The second choice." },
  ],
};

const BACKGROUND: ReadonlyArray<BackgroundItem> = SAMPLE_BACKGROUND_ITEMS;

function agentIds(count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `agent-lower-dock-${String(index + 1)}`,
  );
}

function failedIds(count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `failed-lower-dock-${String(index + 1)}`,
  );
}

const MIXED_FILLER =
  "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega ";
/** `null`: a chat that records no settings, so its worker gets the generic mark. */
const MIXED_HARNESSES = ["claude", "codex", null] as const;

/**
 * `?titles=mixed` only: titles of 20, 60 and 120 characters in turn, and
 * Claude, Codex and a chat without settings (the generic worker mark). Without it every title
 * is "Filler agent N" and the harnesses alternate Claude and Codex.
 */
function agentTitle(index: number, mixed: boolean): string {
  if (!mixed) return `Filler agent ${String(index + 1)}`;
  const text = `${String(index + 1)} ${MIXED_FILLER}`.slice(
    0,
    [20, 60, 120][index % 3],
  );
  return text.endsWith(" ") ? `${text.slice(0, -1)}x` : text;
}

function agentSettings(index: number, mixed: boolean): ChatRunSettings | null {
  if (!mixed) {
    return { ...SETTINGS, harnessId: index % 2 === 0 ? "claude" : "codex" };
  }
  const harnessId = MIXED_HARNESSES[index % 3];
  return harnessId === null ? null : { ...SETTINGS, harnessId };
}

/** The bot's chat (or an agent's chat when `chat === "agent"`) and the agents it started. */
function seedTask(
  count: number,
  failed: number,
  chat: ChatMode,
  withChildRequests: boolean,
): void {
  const workerIds = [...agentIds(count), ...failedIds(failed)];
  const ids = withChildRequests
    ? [...workerIds, CHILD_REQUEST_CHAT_ID]
    : workerIds;
  const mixed =
    new URLSearchParams(window.location.search).get("titles") === "mixed";
  const chats = [
    chatProjection(CHAT_ID, {
      title: "Filler bot",
      chatKind: chat,
      hostId: HOST_ID,
      userId: "owner-lower-dock",
      createdAt: NOW - 600_000,
    }),
    ...workerIds.map((id, index) =>
      chatProjection(id, {
        title: agentTitle(index, mixed),
        // A mix of harnesses, so a row's icon is seen.
        settings: agentSettings(index, mixed),
        parentId: CHAT_ID,
        chatKind: "agent",
        hostId: HOST_ID,
        userId: "owner-lower-dock",
        createdAt: NOW - 500_000 + index,
      }),
    ),
    ...(withChildRequests
      ? [
          chatProjection(CHILD_REQUEST_CHAT_ID, {
            title: "Builder",
            settings: SETTINGS,
            parentId: CHAT_ID,
            chatKind: "agent",
            hostId: CHILD_HOST_ID,
            userId: "owner-lower-dock",
            createdAt: NOW - 400_000,
          }),
        ]
      : []),
  ];
  EPIC_SESSION.store.setState({
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
    tree: {
      rootIds: [CHAT_ID],
      childrenByParent: { [CHAT_ID]: ids },
      nodeById: Object.fromEntries(
        chats.map((chat) => [
          chat.id,
          {
            id: chat.id,
            parentId: chat.parentId,
            title: chat.title,
            type: "chat" as const,
            status: null,
            createdAt: chat.createdAt,
            updatedAt: chat.updatedAt,
          },
        ]),
      ),
    },
  });
}

/**
 * The agents the bot started that are at work now, as its host reports them:
 * the last `background` of them only in the background, the rest in a turn.
 */
function reportWorking(count: number, background: number): void {
  const ids = agentIds(count);
  __setHostAgentActivityStateForTests(
    HOST_ID,
    count === 0
      ? {}
      : {
          [EPIC_ID]: {
            working: ids,
            turn: ids.slice(0, Math.max(0, count - background)),
          },
        },
    "local",
    null,
  );
}

function nonNegativeInt(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function queryNonNegativeInt(query: URLSearchParams, name: string): number {
  return nonNegativeInt(Number(query.get(name)));
}

function positiveInt(value: number | null): number | null {
  return value !== null && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : null;
}

function queryPositiveInt(query: URLSearchParams, name: string): number | null {
  const raw = query.get(name);
  return raw === null ? null : positiveInt(Number(raw));
}

function applyNativeKeyboard(open: boolean, insetPx: number): void {
  setNativeKeyboardSnapshot({ open, transitioning: false }, insetPx);
  if (open && insetPx > 0) {
    document.documentElement.style.setProperty(
      "--keyboard-inset",
      `${String(insetPx)}px`,
    );
    return;
  }
  document.documentElement.style.removeProperty("--keyboard-inset");
}

function paneStyleFor(
  width: number | null,
):
  | { readonly width: number; readonly maxWidth: string; readonly flex: string }
  | undefined {
  return width === null ? undefined : { width, maxWidth: "100%", flex: "none" };
}

function attachmentScopeFor(count: number): ChatAttachmentScopeValue | null {
  return count > 0 ? ATTACHMENT_SCOPE : null;
}

function openQuestionRequests(count: number): ReadonlyArray<ChatRequest> {
  return Array.from({ length: count }, (_, index) => {
    const id = `open-request-${String(index + 1)}`;
    const title = OPEN_REQUEST_TITLES[index % OPEN_REQUEST_TITLES.length];
    return inputRequest(
      id,
      questionInput(title, [
        choiceField(`field-${String(index + 1)}`, { label: title }),
      ]),
      {},
    );
  });
}

function acquireFixtureChatSession(
  chatId: string,
  hostId: string,
): ChatSessionStoreHandle {
  const registry = getChatSessionRegistry();
  return (
    registry.peek(EPIC_ID, chatId, hostId) ??
    registry.acquire(
      {
        epicId: EPIC_ID,
        chatId,
        hostId,
        scopeKey: "lower-dock-fixture",
      },
      (epicId, id) =>
        createChatSessionStore({
          environment: CHAT_STORE_TEST_ENVIRONMENT,
          hostId,
          epicId,
          chatId: id,
          userId: "owner-lower-dock",
          onAuthError: null,
          onProviderAuthError: null,
          wakeTransport: null,
          streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
          streamClientFactory: () => ({
            sendAction: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => false,
            requestsProtocolSupported: () => true,
            requestTranscriptRange: () => undefined,
            requestResnapshot: () => undefined,
            close: () => undefined,
          }),
        }),
    )
  );
}

function seedOpenRequests(count: number): void {
  const existing = getChatSessionRegistry().peek(EPIC_ID, CHAT_ID, HOST_ID);
  if (count <= 0) {
    existing?.store.setState({ pendingRequests: [] });
    return;
  }
  const handle = acquireFixtureChatSession(CHAT_ID, HOST_ID);
  handle.store.setState({
    snapshotLoaded: true,
    connectionStatus: "open",
    access: { role: "owner", canAct: true, ownerUserId: "owner-lower-dock" },
    requestsProtocolSupported: true,
    pendingRequests: [...openQuestionRequests(count)],
  });
}

let childNotificationSeeded = false;

function childRequestNotification(): HostNotificationFeedEntry {
  const id = `row-${CHILD_REQUEST_CHAT_ID}-permission-${EPIC_ID}`;
  return {
    id,
    updatedAt: 10,
    readAt: null,
    kind: "request.opened",
    sourceRef: id,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: EPIC_ID,
    chatId: CHILD_REQUEST_CHAT_ID,
    payload: {
      kind: "agent_request",
      epicId: EPIC_ID,
      chatId: CHILD_REQUEST_CHAT_ID,
      chatTitle: "Builder",
      taskTitle: "Filler task",
      requestId: "child-perm-1",
      requestKind: "permission",
    },
  };
}

function seedChildRequests(count: number): void {
  const existing = getChatSessionRegistry().peek(
    EPIC_ID,
    CHILD_REQUEST_CHAT_ID,
    CHILD_HOST_ID,
  );
  if (count <= 0) {
    existing?.store.setState({ pendingRequests: [] });
    if (childNotificationSeeded) {
      childNotificationSeeded = false;
      useHostNotificationsStore.getState().applySnapshot({
        attention: { entries: [], nextCursor: null },
        recent: { entries: [], nextCursor: null },
        summary: { unreadCount: 0, attentionCount: 0 },
      });
    }
    return;
  }
  const handle = acquireFixtureChatSession(
    CHILD_REQUEST_CHAT_ID,
    CHILD_HOST_ID,
  );
  const requests = Array.from({ length: count }, (_, index) =>
    permissionRequest(`child-perm-${String(index + 1)}`, {}),
  );
  handle.store.setState({
    snapshotLoaded: true,
    connectionStatus: "open",
    access: { role: "owner", canAct: true, ownerUserId: "owner-lower-dock" },
    requestsProtocolSupported: true,
    pendingRequests: requests,
  });
  childNotificationSeeded = true;
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: [], nextCursor: null },
    recent: { entries: [childRequestNotification()], nextCursor: null },
    summary: { unreadCount: 1, attentionCount: 0 },
  });
}

/** Whether the bot's own turn runs, as opposed to only its workers. */
function botWorks(state: DockState): boolean {
  return state.working === "plain" || state.working === "agents";
}

function surfaceProps(state: DockState): ChatLowerInteractionSurfacesProps {
  const running = botWorks(state);
  const longTodo =
    new URLSearchParams(window.location.search).get("longTodo") === "1"
      ? {
          ...SAMPLE_TODO,
          items: SAMPLE_TODO.items.flatMap((item, index) =>
            Array.from({ length: 8 }, (_, repeat) => ({
              ...item,
              id: `sample-long-todo-${String(index + 1)}-${String(repeat + 1)}`,
              text: `${item.text} ${String(repeat + 1)}`,
            })),
          ),
        }
      : SAMPLE_TODO;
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
      messageInput: true,
    },
    turn: {
      activeTurnStatus: running ? "running" : null,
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
      onStopTurn: () => null,
    },
    interview: {
      pending: state.question
        ? {
            blockId: "block-question",
            questions: [QUESTION],
            assistantMessageId: null,
          }
        : null,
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
      pendingApprovals: fixturePendingApprovals(),
      onFileEditDecision: sampleNoop,
      onApprovalDecision: sampleNoop,
      highlightedApprovalId: null,
      ruleDraftWorkspace: { remote: null, branch: null },
      onOpenSettings: sampleNoop,
    },
    queue: {
      editingItem: null,
      editingItemId: null,
      editChangesWorkspace: false,
      editFoldersBlocked: false,
      value: {
        status: "running",
        items: fixtureQueuedItems(state.queue),
      },
      resumeRequested: false,
      keepPausedRequested: false,
      onPause: () => null,
      onResume: () => null,
      onEdit: sampleNoop,
      onCancel: sampleNoop,
      onAbortSteer: sampleNoop,
      onCancelEdit: sampleNoop,
      onStopBackgroundItem: () => null,
      onStopAllBackgroundItems: () => null,
      onStopBackgroundSession: () => null,
      onReorder: sampleNoop,
      onSteerNow: sampleNoop,
    },
    composer: {
      sessionSettingsSeed: SETTINGS,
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
      workspaceControls: null,
      workspaceAvailability: WORKSPACE_COMPOSER_READY,
      onClone: sampleNoop,
      onContinueOnTeamHosts: sampleNoop,
    },
    todo: state.chips === "many" ? longTodo : null,
    restoreContext: fixtureRestoreContext(state.chips),
    providerFallback: NO_PROVIDER_FALLBACK,
    backgroundItems: state.chips === "many" ? BACKGROUND : [],
    backgroundStopPendingTaskIds: SAMPLE_NO_PENDING_STOPS,
    backgroundStopAllPending: false,
    backgroundSessionStopPending: false,
    onBackgroundItemClick: sampleNoop,
    subagentView: null,
  };
}

/** A colour nothing in the app paints. */
const TRANSCRIPT_TINT = "rgb(255, 0, 255)";

/** Filler lines, each its own so a line can be told from the next. */
const LINES = Array.from(
  { length: 90 },
  (_, index) =>
    `Filler line ${String(index + 1).padStart(2, "0")}: text made up for this page, long enough to be a line of a transcript and no more.`,
);

function startState(): DockState {
  const query = new URLSearchParams(window.location.search);
  const working = query.get("working");
  const chips = query.get("chips");
  const view = query.get("view");
  const chat = query.get("chat");
  const list = query.get("list");
  return {
    working:
      working === "none" ||
      working === "plain" ||
      working === "agents" ||
      working === "waiting"
        ? working
        : "agents",
    agents: Number(query.get("agents") ?? "3"),
    background: Number(query.get("background") ?? "0"),
    failed: Number(query.get("failed") ?? "0"),
    list: list === "working" || list === "failed" ? list : "none",
    doing: DOINGS.find((doing) => doing === query.get("doing")) ?? "thinking",
    chips:
      chips === "none" || chips === "one" || chips === "many" ? chips : "many",
    view: view === "detailed" ? "detailed" : "bots",
    chat: chat === "agent" ? "agent" : "bot",
    question: query.get("question") === "1",
    requests: queryNonNegativeInt(query, "requests"),
    childRequests: queryNonNegativeInt(query, "childRequests"),
    pane: queryPositiveInt(query, "pane"),
    queue: query.get("queue") === "1",
    reconnecting: query.get("reconnecting") === "1",
    tintTranscript: query.get("tintTranscript") === "1",
  };
}

const LAYERED_SURFACE_DIALOG =
  new URLSearchParams(window.location.search).get("layeredSurface") === "1";
const DOCK_PANE_HEIGHT = queryPositiveInt(
  new URLSearchParams(window.location.search),
  "paneHeight",
);
const DOCK_LONG_FILES =
  new URLSearchParams(window.location.search).get("longFiles") === "1";

function fixtureRestoreContext(chips: ChipsState): typeof SAMPLE_RESTORE {
  if (chips === "none") {
    return { ...SAMPLE_RESTORE, accumulatedFileChanges: [] };
  }
  if (!DOCK_LONG_FILES) return SAMPLE_RESTORE;
  const template = SAMPLE_RESTORE.accumulatedFileChanges[0];
  if (template === undefined) return SAMPLE_RESTORE;
  return {
    ...SAMPLE_RESTORE,
    accumulatedFileChanges: Array.from({ length: 48 }, (_, index) => ({
      ...template,
      filePath: `src/overlay-fit-file-${String(index + 1)}.ts`,
    })),
  };
}

function fixturePaneStyle(
  keyboardRow: boolean,
): { readonly height: number; readonly flex: "none" } | undefined {
  if (keyboardRow) return { height: 194, flex: "none" };
  if (DOCK_PANE_HEIGHT === null) return undefined;
  return { height: DOCK_PANE_HEIGHT, flex: "none" };
}

function FixtureLayeredDialog(): ReactElement | null {
  if (!LAYERED_SURFACE_DIALOG) return null;
  return (
    <div
      role="dialog"
      aria-label="Fixture dialog"
      data-testid="lower-dock-fixture-dialog"
      className="absolute left-4 top-12 z-50"
    >
      <button type="button">Dialog action</button>
    </div>
  );
}

function StandaloneKeyboardRow(props: {
  readonly shown: boolean;
  readonly onNode: (element: HTMLDivElement | null) => void;
  readonly state: DockState;
  readonly rowWorkers: CourierWorkerLists;
}): ReactElement | null {
  const { onNode, shown, state, rowWorkers } = props;
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (shown) onNode(node);
  }, [node, onNode, shown]);
  if (!shown) return null;
  return (
    <div
      ref={setNode}
      data-testid="keyboard-row-fallback"
      data-chat-lower-surfaces-overlay=""
      className="absolute inset-x-0 bottom-0 z-20 flex flex-col"
    >
      <div className="flex flex-wrap items-center gap-x-1.5 pb-2">
        <CourierSkinContext value={state.view === "bots"}>
          <CourierWorkingContext value={botWorks(state)}>
            <CourierBotDoingContext value={state.doing}>
              <CourierWorkingLine
                epicId={EPIC_ID}
                chatId={CHAT_ID}
                self={BOT_AGENT}
                workers={rowWorkers}
                stopTargets={[]}
                working={botWorks(state)}
                stepShown
              />
            </CourierBotDoingContext>
          </CourierWorkingContext>
        </CourierSkinContext>
      </div>
      <div data-composer-shell="" className="h-16 shrink-0" />
    </div>
  );
}

export function LowerDockRowFixture(): ReactElement {
  const [state, setState] = useState(startState);
  const [keyboardRow, setKeyboardRow] = useState(keyboardRowFixture);
  const standaloneRow = keyboardRow || standaloneRowFixture;
  const rowListId = useId();
  const rowOpen = useWorkerListOpen(EPIC_ID, CHAT_ID);
  const binding = useHostBinding();
  const { setElement, element, height } = useLowerSurfacesInsetHeight(false);
  const [transcript, setTranscript] = useState<HTMLDivElement | null>(null);
  const restored =
    new URLSearchParams(window.location.search).get("restored") === "1";
  const queueStages = state.reconnecting
    ? { ...NO_QUEUED_MESSAGE_STAGES, streamReconnecting: true }
    : NO_QUEUED_MESSAGE_STAGES;
  const isBotChat = state.chat === "bot";
  const requestCount = nonNegativeInt(state.requests);
  const childRequestCount = nonNegativeInt(state.childRequests);
  const paneWidth = positiveInt(state.pane);
  // The conversation skin is a bot chat's, in its conversation view.
  const skin = isBotChat && state.view === "bots";
  // A bot's chat in either view, as the tile says of one; an agent's chat has
  // neither the courier line nor the skin.
  const surfaces = (
    <ChatAttachmentScopeContext
      value={attachmentScopeFor(requestCount + childRequestCount)}
    >
      <CourierLineContext value={isBotChat}>
        <QueuedMessageStagesContext value={queueStages}>
          <ChatLowerInteractionSurfaces {...surfaceProps(state)} />
        </QueuedMessageStagesContext>
      </CourierLineContext>
    </ChatAttachmentScopeContext>
  );
  useEffect(() => {
    if (binding === null) return;
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
  }, [binding]);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("sandboxes") !== "1") {
      return;
    }
    const response: SandboxListResponse = {
      sandboxes: SAMPLE_SANDBOXES.map((sandbox) => ({
        ...sandbox,
        createdByTaskId: EPIC_ID,
        createdByAgentId: CHAT_ID,
      })),
    };
    queryClient.setQueryData(
      binding === null
        ? sandboxQueryKeys.listMissing()
        : sandboxQueryKeys.list(binding.auth, null),
      response,
    );
  }, [binding]);
  useEffect(() => {
    seedOpenRequests(requestCount);
  }, [requestCount]);
  useEffect(() => {
    seedChildRequests(childRequestCount);
  }, [childRequestCount]);
  useEffect(() => {
    seedTask(state.agents, state.failed, state.chat, childRequestCount > 0);
    reportWorking(
      state.working === "agents" || state.working === "waiting"
        ? state.agents
        : 0,
      state.background,
    );
  }, [
    childRequestCount,
    state.agents,
    state.background,
    state.chat,
    state.failed,
    state.working,
  ]);
  useEffect(() => {
    // An unread failure this app had on each failed worker's chat.
    const local = useAppLocalNotificationsStore.getState();
    local.activateIdentity("viewer");
    for (const id of failedIds(state.failed)) {
      local.upsert({
        id: `failure-${id}`,
        originHostId: HOST_ID,
        updatedAt: 10,
        readAt: null,
        kind: "stream.transport.error",
        sourceRef: null,
        payload: { kind: "chat", epicId: EPIC_ID, chatId: id },
        message: "The connection to the chat dropped",
        detail: null,
      });
    }
  }, [state.failed]);
  useEffect(() => {
    setWorkerListOpen(
      EPIC_ID,
      CHAT_ID,
      state.list === "none" ? null : state.list,
    );
  }, [state.list]);
  const rowWorkers = courierWorkerLists({
    working: state.agents,
    waiting: 0,
    failed: state.failed,
  });
  const rowShownList =
    rowOpen !== null && rowWorkers[rowOpen].length > 0 ? rowOpen : null;
  const rowLead: ChatDockRowLead = {
    status: (
      <CourierWorkingStatus
        working={botWorks(state)}
        workers={rowWorkers.working.length}
      />
    ),
    workerSections: courierWorkerSections({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      workers: rowWorkers,
      shownList: rowShownList,
      listId: rowListId,
    }),
    list:
      rowShownList === null ? null : (
        <CourierWorkerList
          epicId={EPIC_ID}
          chatId={CHAT_ID}
          list={rowShownList}
          listId={rowListId}
          workers={rowWorkers[rowShownList]}
          stopTargets={[]}
          self={BOT_AGENT}
        />
      ),
  };
  useEffect(() => {
    probeWindow.__lowerDock = {
      ready: true,
      set: (patch) => {
        setState((held) => ({ ...held, ...patch }));
      },
      state: () => state,
      scrollTo: (end) => {
        const list = transcript;
        if (list === null) return;
        list.scrollTop = end === "top" ? 0 : list.scrollHeight;
      },
      dismissKeyboard: () => {
        setNativeKeyboardSnapshot({ open: false, transitioning: false }, 0);
        document.documentElement.style.removeProperty("--keyboard-inset");
        setKeyboardRow(false);
      },
      enterKeyboard: () => {
        setNativeKeyboardSnapshot({ open: true, transitioning: false }, 208);
        document.documentElement.style.setProperty("--keyboard-inset", "208px");
        setKeyboardRow(true);
      },
      setNativeKeyboard: applyNativeKeyboard,
      stops: () => [...recordedStops],
      clearStops: () => {
        recordedStops.length = 0;
      },
      holdStops: () => {
        stopsHeld = true;
      },
      releaseStops: () => {
        stopsHeld = false;
        while (pendingStopResolvers.length > 0) {
          pendingStopResolvers.shift()?.();
        }
      },
      openedChats: () => {
        const canvas = useEpicCanvasStore.getState().canvasByTabId[EPIC_TAB_ID];
        if (canvas === undefined) return [];
        const opened: string[] = [];
        for (const tile of Object.values(canvas.tilesByInstanceId)) {
          if (tile === undefined) continue;
          if (isPublishedChatTileRef(tile)) {
            opened.push(tile.chatId);
          } else if (tile.type === "chat") {
            opened.push(tile.id);
          }
        }
        return opened;
      },
    };
  }, [keyboardRow, state, transcript]);
  return (
    <div
      data-testid="lower-dock-tile"
      data-mobile-shell-touch-scope=""
      className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-canvas text-foreground"
      style={paneStyleFor(paneWidth)}
    >
      {keyboardRow ? null : (
        <div className="border-b border-canvas-border/70 px-4 py-2 text-ui-sm font-medium">
          Filler bot
        </div>
      )}
      <FixtureLayeredDialog />
      <div
        data-chat-pane=""
        className="relative flex min-h-0 flex-1 flex-col [container-type:size]"
        style={fixturePaneStyle(keyboardRow)}
      >
        <div
          ref={setTranscript}
          data-testid="lower-dock-transcript"
          data-chat-transcript=""
          className="min-h-0 flex-1 overflow-y-auto px-4 pt-3"
          style={{
            paddingBottom: element === null ? 0 : height,
            backgroundColor: state.tintTranscript ? TRANSCRIPT_TINT : undefined,
          }}
        >
          {LINES.map((line) => (
            <p
              key={line}
              data-transcript-line=""
              className={cn(
                "py-1 text-ui text-foreground",
                state.tintTranscript && "invisible",
              )}
            >
              {line}
            </p>
          ))}
        </div>
        {!restored && (
          <CourierSkinContext value={skin}>
            <CourierWorkingContext value={botWorks(state)}>
              <CourierBotDoingContext value={state.doing}>
                <div
                  ref={standaloneRow ? undefined : setElement}
                  className="group/lower-surfaces pointer-events-none absolute inset-x-0 bottom-0 z-10"
                  data-chat-lower-surfaces-overlay=""
                  hidden={standaloneRow}
                  inert={standaloneRow}
                >
                  <ChatDockRowLeadContext
                    value={standaloneRow ? null : rowLead}
                  >
                    <div className="pointer-events-none">{surfaces}</div>
                  </ChatDockRowLeadContext>
                </div>
              </CourierBotDoingContext>
            </CourierWorkingContext>
          </CourierSkinContext>
        )}
        <StandaloneKeyboardRow
          shown={standaloneRow}
          onNode={setElement}
          state={state}
          rowWorkers={rowWorkers}
        />
      </div>
      {restored ? (
        <CourierSkinContext value={skin}>
          <CourierWorkingContext value={botWorks(state)}>
            <CourierBotDoingContext value={state.doing}>
              <RestoredChatComposerOwner
                binding={RESTORED_BINDING}
                showPending
                liveRouteMatches
                livePresented
                maySettle
                liveReadOnly={false}
                composing={false}
              >
                <RestoredChatComposerSnapshot
                  tile={RESTORED_TILE}
                  verdict="writable"
                />
                <ComposerStartupTileContext value={RESTORED_TILE}>
                  <RestoredChatLowerDock
                    tile={RESTORED_TILE}
                    onElement={setElement}
                  >
                    <div className="pointer-events-none">{surfaces}</div>
                  </RestoredChatLowerDock>
                </ComposerStartupTileContext>
              </RestoredChatComposerOwner>
            </CourierBotDoingContext>
          </CourierWorkingContext>
        </CourierSkinContext>
      ) : null}
    </div>
  );
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

const recordedStops: RecordedStop[] = [];
let stopsHeld = false;
const pendingStopResolvers: Array<() => void> = [];
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/lower-dock",
    version: "2.0.0",
    pid: 1,
    systemHostName: "lower-dock-fixture",
    displayName: "lower-dock-fixture",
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
    requestId: () => `chat-lower-dock-row-${String(++requestCounter)}`,
    handlers: {
      "agent.stop": (request) => {
        recordedStops.push({
          epicId: request.epicId,
          agentId: request.agentId,
          cascade: request.cascade,
        });
        const response = { stoppedAgentIds: [request.agentId] };
        if (!stopsHeld) return response;
        return new Promise<{ stoppedAgentIds: string[] }>((resolve) => {
          pendingStopResolvers.push(() => {
            resolve(response);
          });
        });
      },
    },
  });

const noopEpicStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

const EPIC_SESSION = openStoreForTest({
  epicId: EPIC_ID,
  userId: null,
  factories: {
    streamClientFactory: noopEpicStreamClientFactory,
    laneSelection: null,
  },
  writeCommand: null,
});
getOpenEpicRegistry().acquire(EPIC_ID, () => EPIC_SESSION);
const EPIC_TAB_ID = useEpicCanvasStore
  .getState()
  .openEpicTab(EPIC_ID, "Filler task");
const preset = new URLSearchParams(window.location.search).get("preset");
useLayoutStore
  .getState()
  .applyPreset(preset === "default" ? "default" : "compact");
const theme = new URLSearchParams(window.location.search).get("theme");
if (theme === "light" || theme === "dark") {
  useSettingsStore.getState().setTheme(theme);
}
const rootSize = Number(
  new URLSearchParams(window.location.search).get("root"),
);
if (rootSize > 0) {
  // The app's own text-size setting, which the theme provider writes to the
  // root element: the page sizes its rems as the app does.
  useSettingsStore.getState().setUiFontSize(rootSize);
}
const fixtureQuery = new URLSearchParams(window.location.search);
const keyboardRowFixture = fixtureQuery.get("keyboardRow") === "1";
const standaloneRowFixture = fixtureQuery.get("standaloneRow") === "1";
if (keyboardRowFixture || fixtureQuery.get("phoneLayout") === "1") {
  setPhoneLayoutOnly(true);
}
if (keyboardRowFixture) {
  setNativeKeyboardSnapshot({ open: true, transitioning: false }, 208);
  document.documentElement.style.setProperty("--keyboard-inset", "208px");
}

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
            <ThemeProvider>
              <TooltipProvider>
                <EpicSessionContext value={EPIC_SESSION}>
                  <TabHostProvider hostId={HOST_ID}>
                    <LowerDockRowFixture />
                  </TabHostProvider>
                </EpicSessionContext>
              </TooltipProvider>
            </ThemeProvider>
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
