import { useEffect, useState, type ReactNode } from "react";
import { SandboxDeliveringLine } from "@/components/composer/sandbox-setup-line";
import { OpeningChatView } from "@/components/epic-canvas/renderers/opening-chat-view";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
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
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  guiAgentModelOptionSchema,
  guiHarnessOptionSchema,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { bubbleReply } from "./courier-bubble-reply";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { renderHostedChatSurfaceBody } from "@/components/epic-canvas/surface-host/hosted-chat-surface-body";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { TileSurfaceSlot } from "@/components/epic-canvas/surface-host/tile-surface-slot";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { noteNewTaskBot } from "@/lib/bots-in-tasks/new-task-bot";
import { BRANCH_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { markInitialChatLanded } from "@/lib/epics/landed-initial-chats";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";
import {
  setCourierDetailedView,
  setDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import "@/lib/theme-applier";
import "@/index.css";
import { enableTestCalls, measuredReply } from "./first-send-calls";
import { createPageQueryClient } from "./page-query-client";

/**
 * A BOT CHAT'S FIRST SEND, in real Chrome.
 *
 * Mounts the real `ChatTile` over the real chat session store and task store;
 * only the stream and host RPCs are fakes.
 *
 * Query params:
 * - `?order=record-first` (default): bot record is applied before mount.
 * - `?order=chat-first`: no record at mount, `markInitialChatLanded` is called
 *   before mount, and `listBot()` applies the bot record later.
 * - `?start=send` (default): no automatic snapshot; driver pushes first
 *   snapshot and reply lines.
 * - `?start=reopen`: snapshot sent immediately with prompt + short reply.
 * - `?start=full`: snapshot sent immediately with overflowing exchanges;
 *   `appendExchange()` adds another exchange.
 * - `?handoff=1`: the first message is the one Send saved.
 * - `?view=focused`: this chat stays in Focused view when the record arrives.
 * - `?view=detailed`: this device's default view is Detailed.
 * - `?surface=1` (with `handoff=1`, `order=chat-first`): the chat is drawn by
 *   the stable surface host from the press, as the create is sent;
 *   `acknowledgeCreate()` does what the create's acknowledgement does, and
 *   `deliverEpicHandle()` hands the slot the task's session.
 * - `&handle=early` (with `surface=1`): the slot has the task's session from
 *   its first frame; the chat's own session still waits for the create's
 *   acknowledgement.
 * - `?sandbox=1`: the first message waits for a sandbox until the task opens.
 * - `?call=1`: the server offers voice, and a driver that only moves the voice
 *   store stands in for the call; `dropCall()` ends one as unreachable.
 * - `?botName=…`: the bot's name (default `Release bot`).
 * - `?chat=worker` (with `call=1`): the chat is a worker of another bot.
 */

interface FirstSendFrameSample {
  readonly present: boolean;
  readonly rowTop: number | null;
  readonly bubbleTop: number | null;
  readonly bubbleBorderRadius: string | null;
  readonly bubbleBackgroundColor: string | null;
  readonly bubbleWidth: number | null;
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly courier: boolean;
}

interface FirstSendProbe {
  readonly streamConnected: () => boolean;
  readonly acknowledgeCreate: () => void;
  readonly deliverEpicHandle: () => void;
  readonly deliverFirstSnapshot: () => void;
  readonly listBot: () => void;
  readonly replyLines: (lineCount: number) => void;
  readonly appendExchange: () => void;
  readonly startRecording: () => void;
  readonly stopRecording: () => ReadonlyArray<FirstSendFrameSample>;
  readonly sample: () => FirstSendFrameSample;
  readonly dropCall: () => void;
}

declare global {
  interface Window {
    __firstSendProbe?: FirstSendProbe;
  }
}

const EPIC_ID = "epic-courier-first-send";
const CHAT_ID = "chat-courier-first-send";
const OWNER_ID = "owner-courier-first-send";
const HOST_ID = "host-courier-first-send";
const TILE_INSTANCE_ID = "inst-courier-first-send";

const PROMPT_ID = "message-prompt";
const PROMPT_FIRST_LINE = "Check the status of the release branch.";
const REPLY_ID = "message-reply";
const CREATED_AT = Date.now() + 60_000;
const BASE_AT = CREATED_AT + 1_000;

const PARAMS = new URLSearchParams(window.location.search);
type OrderParam = "record-first" | "chat-first";
const ORDER: OrderParam =
  PARAMS.get("order") === "chat-first" ? "chat-first" : "record-first";

type StartParam = "send" | "reopen" | "full";
const START_RAW = PARAMS.get("start");
const START: StartParam =
  START_RAW === "reopen" || START_RAW === "full" ? START_RAW : "send";

const LONG_PROMPT = PARAMS.get("prompt") === "long";
const HANDOFF = PARAMS.get("handoff") === "1";
// `?surface=1`: the chat is drawn by the stable surface host, and the task's
// session handle reaches the slot only when the page calls `deliverEpicHandle`.
const SURFACE = PARAMS.get("surface") === "1";
const HANDLE_EARLY = PARAMS.get("handle") === "early";
const SANDBOX = PARAMS.has("sandbox");
const CALL = PARAMS.get("call") === "1";
const WORKER = PARAMS.get("chat") === "worker";
const BOT_NAME = PARAMS.get("botName") ?? "Release bot";
const PARENT_BOT_ID = "chat-courier-first-send-parent";
const PROMPT_TEXT = LONG_PROMPT
  ? [
      PROMPT_FIRST_LINE,
      "Investigate https://example.com/archives/engineering/releases/2026/december/weekly-build-status",
      "Confirm the changelog entries match the tagged commits.",
      "Review the desktop and mobile packaging steps for regressions.",
      "Check the signing certificates and notarization queue status.",
      "Ensure the rollback notes are up to date for the current tag.",
      "Inspect the nightly benchmark summary for memory spikes.",
      "Confirm the protocol compatibility matrix passes on all peers.",
      "List any open blockers that still need sign-off before tagging.",
      "Summarize the release readiness in a short checklist.",
    ].join("\n")
  : PROMPT_FIRST_LINE;

function docOf(text: string): JsonContent {
  return {
    type: "doc",
    content: text.split("\n").map((line) => ({
      type: "paragraph",
      content: [{ type: "text", text: line }],
    })),
  };
}

const RUN_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet-4-5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

function userMessage(
  messageId: string,
  text: string,
  timestamp: number,
): Chat["messages"][number] {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: {
      kind: "user",
      content: docOf(text),
      browserAnnotations: [],
    },
    timestamp,
    sessionAnchor: null,
  };
}

function fullExchanges(count: number): Chat["messages"] {
  const rows: Chat["messages"] = [];
  for (let index = 0; index < count; index += 1) {
    rows.push(
      userMessage(
        `message-full-user-${String(index)}`,
        `Question ${String(index + 1)}: check item ${String(index + 1)}.`,
        BASE_AT + index * 20,
      ),
      bubbleReply(
        `message-full-reply-${String(index)}`,
        `Answer ${String(index + 1)}: item ${String(index + 1)} is ready.`,
        BASE_AT + index * 20 + 10,
      ),
    );
  }
  return rows;
}

const INITIAL_FULL_EXCHANGES = 18;
let fullExchangeCount = INITIAL_FULL_EXCHANGES;

function initialTranscript(): Chat["messages"] {
  if (START === "reopen") {
    return [
      userMessage(PROMPT_ID, PROMPT_TEXT, BASE_AT),
      bubbleReply(REPLY_ID, "Release branch is clean.", BASE_AT + 10),
    ];
  }
  if (START === "full") {
    return fullExchanges(INITIAL_FULL_EXCHANGES);
  }
  return [];
}

let transcript: Chat["messages"] = initialTranscript();

let liveCallbacks: ChatStreamCallbacks | null = null;

function sendSnapshot(callbacks: ChatStreamCallbacks, running: boolean): void {
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      pendingRequests: [],
      chat: {
        id: CHAT_ID,
        parentId: null,
        userId: OWNER_ID,
        hostId: HOST_ID,
        title: BOT_NAME,
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
        isTitleEditedByUser: false,
        settings: RUN_SETTINGS,
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: transcript,
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      queue: { status: "idle", items: [] },
      runStatus: running ? "running" : "idle",
      turnInProgress: running,
      sendWouldQueue: false,
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: {
        entries: [
          {
            workspacePath: "/fixture/project",
            mode: "local",
            worktreePath: null,
            repoIdentifier: null,
            branch: "main",
            isPrimary: true,
            isImported: false,
            setupState: "not_required",
            setupTerminalSessionId: null,
            setupExitCode: null,
            setupFailedAt: null,
            createdAt: 1,
            ownedSubmodules: [],
          },
        ],
      },
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  });
}

useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: OWNER_ID,
    userName: "Owner",
    email: "owner@example.com",
  },
  contextMetadata: { userId: OWNER_ID, username: "Owner" },
});

__setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
  liveCallbacks = callbacks;
  if (START === "reopen" || START === "full") {
    setTimeout(() => sendSnapshot(callbacks, false), 0);
  }
  return {
    sendAction: () => undefined,
    sameTurnSteeringProtocolSupported: () => true,
    queuedWorktreeIntentProtocolSupported: () => true,
    accessPublicationProtocolSupported: () => true,
    draftBlobBridgeSupported: () => false,
    // Call is offered only on a connection that takes messages marked spoken.
    spokenSendProtocolSupported: () => CALL,
    requestTranscriptRange: () => undefined,
    requestResnapshot: () => undefined,
    heldRecordsLine: () => null,
    close: () => undefined,
  };
});

const SESSION = openStoreForTest({
  epicId: EPIC_ID,
  userId: OWNER_ID,
  factories: silentLaneFactories(),
  writeCommand: null,
});
handleHostIds.set(SESSION, HOST_ID);
getOpenEpicRegistry().acquire(EPIC_ID, () => SESSION);

const BOT_KIND = {
  chatKind: "bot",
  oldHistory: { version: 1, state: "new" },
} as const;

function applyBotRecord(): void {
  const record = {
    chatId: CHAT_ID,
    ownerUserId: OWNER_ID,
    originHostId: HOST_ID,
    title: BOT_NAME,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private" as const,
    origin: "own" as const,
    docResident: false,
    head: null,
    evicted: false,
    pendingMove: false,
    ownerEpoch: 0,
  };
  const rows = WORKER
    ? [
        { ...record, chatId: PARENT_BOT_ID, ...BOT_KIND },
        { ...record, parentChatId: PARENT_BOT_ID, chatKind: "agent" as const },
      ]
    : [{ ...record, ...BOT_KIND }];
  SESSION.store.getState().applyChatRecords(rows, null);
}

if (CALL) enableTestCalls();

const HANDOFF_SCOPE = { hostId: HOST_ID, userId: OWNER_ID, epicId: EPIC_ID };

/** What the start page does when the host acknowledges the task's create. */
function acknowledgeCreate(): void {
  markInitialChatLanded(HOST_ID, EPIC_ID, CHAT_ID);
  noteNewTaskBot(HOST_ID, EPIC_ID, CHAT_ID);
  if (HANDOFF) {
    useInitialChatHandoffStore
      .getState()
      .markInitialTurnStarted(HANDOFF_SCOPE, CHAT_ID);
  }
}

// `?handoff=1`: the first message is the one Send saved at the press.
if (HANDOFF) {
  setDefaultDetailedView(PARAMS.get("view") === "detailed");
  if (PARAMS.get("view") === "focused") setCourierDetailedView(CHAT_ID, false);
  registerInitialChatHandoff({
    ...HANDOFF_SCOPE,
    chatId: CHAT_ID,
    content: docOf(PROMPT_TEXT),
    settings: RUN_SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: true,
    messageId: PROMPT_ID,
    clientActionId: "action-prompt",
    createdAt: BASE_AT,
  });
}

// Drawn by the surface host from the press, the create is acknowledged when
// the page says; otherwise it already was.
if (ORDER === "record-first") {
  applyBotRecord();
} else if (!SURFACE) {
  acknowledgeCreate();
}

recordNegotiatedHostMethods(HOST_ID, BRANCH_COMPUTER_METHODS);
useDesktopDialogStore.setState({ reportIssueAvailable: true });

const HARNESS = guiHarnessOptionSchema.parse({
  id: "claude",
  label: "Claude",
  available: true,
  error: null,
  modes: ["gui"],
  requiresApiKey: false,
});

const MODEL = guiAgentModelOptionSchema.parse({
  harnessId: "claude",
  slug: "claude-sonnet-4-5",
  label: "Sonnet",
  description: null,
  contextWindow: null,
  maxOutputTokens: null,
  defaultReasoningEffort: null,
  supportedReasoningEfforts: [],
  defaultServiceTier: null,
  supportedServiceTiers: [],
  metadata: {},
});

const queryClient = createPageQueryClient();

// The folders Send seeds into the task's binding listing at dispatch.
if (HANDOFF) {
  queryClient.setQueryData(
    hostQueryKeys.method(HOST_ID, "worktree.listBindingsForEpic", {
      epicId: EPIC_ID,
    }),
    {
      folderlessCwd: null,
      rows: [
        {
          hostId: HOST_ID,
          runningDir: "/fixture/project",
          workspacePath: "/fixture/project",
          worktreePath: null,
          mode: "local",
          isGitRepo: true,
          repoIdentifier: null,
          branch: null,
          isPrimary: true,
          isImported: false,
          setupState: "not_required",
          disabledReason: null,
          sources: [],
          isGitResolvePending: false,
        },
      ],
    },
  );
}
queryClient.setQueryData(
  hostQueryKeys.method(HOST_ID, "agent.gui.listHarnesses", {}),
  { harnesses: [HARNESS] },
);
queryClient.setQueryData(
  hostQueryKeys.method(HOST_ID, "providers.list", { native: null }),
  { providers: [], native: null },
);
queryClient.setQueryData(
  hostQueryKeys.method(HOST_ID, "agent.gui.listModels", {
    harnessId: "claude",
    workingDirectory: null,
  }),
  { harnessId: "claude", models: [MODEL] },
);

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "fixture",
    displayName: "This computer",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: true,
  traycerCli: undefined,
});

let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `courier-first-send-${String(++requestCounter)}`,
    handlers: {},
  });

export function RequestContext(props: {
  readonly children: ReactNode;
}): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

function readBubbleGeometry(
  scrollerRect: DOMRect,
): Pick<
  FirstSendFrameSample,
  | "present"
  | "rowTop"
  | "bubbleTop"
  | "bubbleBorderRadius"
  | "bubbleBackgroundColor"
  | "bubbleWidth"
> {
  const absent = {
    present: false,
    rowTop: null,
    bubbleTop: null,
    bubbleBorderRadius: null,
    bubbleBackgroundColor: null,
    bubbleWidth: null,
  };
  const row = document.querySelector<HTMLElement>(
    `[data-message-id="${PROMPT_ID}"][data-row-key]`,
  );
  if (row === null) return absent;
  const bubble = row.querySelector<HTMLElement>("[data-user-message-display]");
  if (bubble === null) return absent;
  const rowRect = row.getBoundingClientRect();
  const bubbleRect = bubble.getBoundingClientRect();
  if (rowRect.height <= 0 || bubbleRect.height <= 0) return absent;
  const bubbleBox =
    row.querySelector<HTMLElement>("[data-courier-bubble-box]") ?? bubble;
  const bubbleBoxStyle = getComputedStyle(bubbleBox);
  return {
    present: true,
    rowTop: rowRect.top - scrollerRect.top,
    bubbleTop: bubbleRect.top - scrollerRect.top,
    bubbleBorderRadius: bubbleBoxStyle.borderRadius,
    bubbleBackgroundColor: bubbleBoxStyle.backgroundColor,
    bubbleWidth: bubbleBox.getBoundingClientRect().width,
  };
}

function readSample(): FirstSendFrameSample {
  const scroller = document.querySelector<HTMLElement>(
    '[data-testid="chat-messages-scroll"]',
  );
  const courier =
    document.querySelector(
      '[data-testid="courier-detailed-view-toggle"][aria-label="Detailed view"]',
    ) !== null;
  if (scroller === null) {
    return {
      present: false,
      rowTop: null,
      bubbleTop: null,
      bubbleBorderRadius: null,
      bubbleBackgroundColor: null,
      bubbleWidth: null,
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
      courier,
    };
  }
  return {
    ...readBubbleGeometry(scroller.getBoundingClientRect()),
    scrollTop: scroller.scrollTop,
    scrollHeight: scroller.scrollHeight,
    clientHeight: scroller.clientHeight,
    courier,
  };
}

let recording = false;
let rafId: number | null = null;
let recordedFrames: FirstSendFrameSample[] = [];

function recordTick(): void {
  if (!recording) return;
  recordedFrames.push(readSample());
  rafId = requestAnimationFrame(recordTick);
}

const CHAT_TILE: EpicCanvasTileRef = {
  id: CHAT_ID,
  instanceId: TILE_INSTANCE_ID,
  type: "chat",
  name: BOT_NAME,
  hostId: HOST_ID,
};
const SURFACE_PANE_ID = "pane-courier-first-send";
const VIEW_TAB_ID = SURFACE
  ? useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task")
  : "tab-courier-first-send";

// The chat is a member of the stable surface host once its tab is in the strip
// and its canvas holds the tile, as the app seeds them.
if (SURFACE) {
  useTabsStore.getState().ensurePresent({ kind: "epic", id: VIEW_TAB_ID });
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: {
      ...state.canvasByTabId,
      [VIEW_TAB_ID]: {
        activePaneId: SURFACE_PANE_ID,
        root: {
          kind: "pane",
          id: SURFACE_PANE_ID,
          tabInstanceIds: [TILE_INSTANCE_ID],
          activeTabId: TILE_INSTANCE_ID,
          previewTabId: null,
          activationHistory: [TILE_INSTANCE_ID],
        },
        tilesByInstanceId: { [TILE_INSTANCE_ID]: CHAT_TILE },
        sizesByGroupId: {},
      },
    },
  }));
}

let deliverEpicHandle: () => void = () => undefined;

function recordSandboxDelivery(): void {
  usePendingSandboxSendStore.getState().add(
    pendingSend({
      userId: OWNER_ID,
      epicId: EPIC_ID,
      content: docOf(PROMPT_TEXT),
      delivery: {
        chatId: CHAT_ID,
        hostId: HOST_ID,
        sandboxId: "sandbox-first",
        readySeconds: 36,
      },
    }),
  );
}

if (SANDBOX && !SURFACE) recordSandboxDelivery();

function SurfaceChat(): ReactNode {
  const [handle, setHandle] = useState<typeof SESSION | null>(
    HANDLE_EARLY ? SESSION : null,
  );
  useEffect(() => {
    deliverEpicHandle = () => {
      if (SANDBOX) recordSandboxDelivery();
      setHandle(SESSION);
    };
  }, []);
  return (
    <div className="relative h-safe-dvh w-full bg-canvas text-foreground">
      {SANDBOX && handle === null ? (
        <OpeningChatView
          chat={{ ...HANDOFF_SCOPE, chatId: CHAT_ID }}
          viewTabId={VIEW_TAB_ID}
          instanceId={TILE_INSTANCE_ID}
          isActive
          message={{
            messageId: PROMPT_ID,
            content: docOf(PROMPT_TEXT),
            annotations: [],
            settings: RUN_SETTINGS,
            createdAt: BASE_AT,
          }}
          status={<SandboxDeliveringLine />}
          notices={null}
          computer={null}
          nextMessage={{
            read: () => null,
            hold: () => {},
            holdSelection: () => {},
          }}
          stillGoesOut
          testId="chat-opening-tile"
        />
      ) : (
        <>
          <EpicSessionContext value={handle}>
            <TileSurfaceSlot
              node={CHAT_TILE}
              epicId={EPIC_ID}
              paneId={SURFACE_PANE_ID}
              viewTabId={VIEW_TAB_ID}
              tabSelected
              canvasPaneActive
            />
          </EpicSessionContext>
          <StableTileSurfaceHost
            renderRecordBody={renderHostedChatSurfaceBody}
          />
        </>
      )}
    </div>
  );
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
          <ThemeProvider>
            <RequestContext>
              <LazyMotion features={domAnimation}>
                <TooltipProvider>
                  <EpicSessionContext value={SURFACE ? null : SESSION}>
                    <TabHostProvider hostId={HOST_ID}>
                      {SURFACE ? (
                        <SurfaceChat />
                      ) : (
                        <div className="flex h-safe-dvh w-full flex-col bg-canvas text-foreground">
                          <ChatTile
                            node={CHAT_TILE}
                            viewTabId={VIEW_TAB_ID}
                            tileId={SURFACE_PANE_ID}
                            isActive
                          />
                        </div>
                      )}
                      <Toaster />
                    </TabHostProvider>
                  </EpicSessionContext>
                </TooltipProvider>
              </LazyMotion>
            </RequestContext>
          </ThemeProvider>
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

window.__firstSendProbe = {
  streamConnected: () => liveCallbacks !== null,
  acknowledgeCreate,
  deliverEpicHandle: () => {
    deliverEpicHandle();
  },
  deliverFirstSnapshot: () => {
    transcript = [userMessage(PROMPT_ID, PROMPT_TEXT, BASE_AT)];
    if (liveCallbacks !== null) sendSnapshot(liveCallbacks, true);
  },
  listBot: () => {
    applyBotRecord();
  },
  replyLines: (lineCount) => {
    const lines = Array.from(
      { length: lineCount },
      (_unused, index) => `Reply line ${String(index + 1)}`,
    ).join("\n");
    const reply = CALL ? measuredReply : bubbleReply;
    transcript = [
      userMessage(PROMPT_ID, PROMPT_TEXT, BASE_AT),
      reply(REPLY_ID, lines, BASE_AT + 10),
    ];
    if (liveCallbacks !== null) sendSnapshot(liveCallbacks, lineCount < 3);
  },
  appendExchange: () => {
    const index = fullExchangeCount;
    fullExchangeCount += 1;
    transcript = [
      ...transcript,
      userMessage(
        `message-full-user-${String(index)}`,
        `Question ${String(index + 1)}: check item ${String(index + 1)}.`,
        BASE_AT + index * 20,
      ),
      bubbleReply(
        `message-full-reply-${String(index)}`,
        `Answer ${String(index + 1)}: item ${String(index + 1)} is ready.`,
        BASE_AT + index * 20 + 10,
      ),
    ];
    if (liveCallbacks !== null) sendSnapshot(liveCallbacks, false);
  },
  startRecording: () => {
    recordedFrames = [];
    recording = true;
    recordedFrames.push(readSample());
    rafId = requestAnimationFrame(recordTick);
  },
  stopRecording: () => {
    recording = false;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    recordedFrames.push(readSample());
    return [...recordedFrames];
  },
  sample: () => readSample(),
  dropCall: () => {
    useVoiceSessionStore.getState().sessionEnded("unreachable");
  },
};
