import {
  composerStopAction,
  NO_QUEUED_MESSAGE_STAGES,
  QueuedMessageStagesContext,
} from "@/components/chat/queued-message-stages";
import { signInComposerViewer } from "./composer-viewer";
import {
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import {
  parkedSend,
  pendingRowsWithParked,
  type ParkedEvictedSend,
} from "@/hooks/chats/use-evicted-chat-send";
import { useMeasuredElementHeight } from "@/hooks/ui/use-measured-element-height";
import { Toaster } from "@/components/ui/sonner";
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
import { useStore } from "zustand";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  Chat,
  ChatEvent,
} from "@traycer/protocol/persistence/epic/schemas";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type {
  ChatActiveTurn,
  ChatQueuedItem,
  ChatQueuedPromptItem,
  ChatRunSettings,
  BackgroundItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { NO_WORKER_SKILL_CHANGES } from "@/components/chat/worker-skill-changes";
import { ComposerFocusLayoutContext } from "@/components/home/composer/composer-focus-layout-context";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  ChatComposer,
  type ChatComposerSubmitInput,
} from "@/components/chat/composer/chat-composer";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { ChatDockCompactStripProvider } from "@/components/chat/chat-dock-compact-strip";
import { ChatDiffTargetContext } from "@/components/chat/chat-diff-target";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { ChatLowerDock } from "@/components/chat/chat-lower-dock";
import {
  localSendHiddenPromptIds,
  queueWithoutPersistedPrompts,
  splitWaitingPersonSends,
} from "@/components/chat/chat-queue-utils";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { SteerSettingsConflictDialog } from "@/components/chat/segments/steer-settings-conflict-dialog";
import {
  WaitingSendContext,
  type WaitingSend,
  type WaitingSendOffer,
} from "@/components/chat/waiting-send-context";
import {
  ChatSessionMessagesSurface,
  type ChatSessionMessagesSurfaceProps,
} from "@/components/epic-canvas/renderers/chat-tile";
import { useChatDockChrome } from "@/components/epic-canvas/renderers/use-chat-dock-chrome";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import {
  SAMPLE_BACKGROUND_ITEMS,
  SAMPLE_NO_PENDING_STOPS,
  SAMPLE_RESTORE,
  sampleNoop,
  sampleNoopAction,
} from "@/components/sample-workspace/sample-workspace-scene";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  composerTurnStatus,
  resolvedTurnStatus,
} from "@/stores/chats/chat-run-activity";
import {
  createChatSessionStore,
  projectQueueWithPendingCancellations,
  unansweredActionIds,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { queueWithDrainingPrompts } from "@/stores/chats/chat-send-state";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import { LayoutOverrideContext } from "@/lib/layout-overrides";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { ThemeProvider } from "@/providers/theme-provider";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import type { IDeviceDictationHost } from "@traycer-clients/shared/platform/runner-host";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { NO_FILES } from "@/lib/composer/message-files";

/**
 * A SEND INTO A CHAT, end to end: the real chat session store, fed scripted
 * host frames, over the real `useRenderedMessages` and the tile's own
 * `ChatSessionMessagesSurface` (verb latch + `ChatMessages` list) and the real
 * `ChatLowerDock`. Nothing here decides where a prompt goes or how a working
 * row looks; the fixture only plays the host and reads.
 *
 * `window.__followDriver` is the driver. `host.*` are the frames the host sends;
 * `send` is the person pressing Enter. `browser-tests/chat-send-owns-turn.spec.ts`
 * drives it and measures the DOM.
 */

const EPIC_ID = "epic-follow";
const CHAT_ID = "chat-follow";
const OWNER_ID = "owner-send";
signInComposerViewer(OWNER_ID);
const HOST_ID = "host-send";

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

type ScenarioKind = "idle" | "background-only" | "activating" | "running";

interface SendDriver {
  open: (kind: ScenarioKind) => void;
  /**
   * A message parked as the tile parks one for a chat its host dropped the
   * records of (`parkedSend`): nothing is sent, and the row is drawn through
   * the tile's own merge (`pendingRowsWithParked`).
   */
  park: (text: string) => void;
  host: {
    accept: (messageId: string) => void;
    /** The host stores the message at this clock, after the rows before it. */
    acceptNow: (messageId: string) => void;
    incomingAgentMessage: (text: string) => string;
    turnStarted: (messageId: string) => void;
    queueAdded: (messageId: string) => void;
    queueRemoved: () => void;
    /**
     * Moves the prompt of `messageId` to this status and delivery, adding it
     * to the queue when the host held none. A paused status pauses the queue.
     */
    queueStatus: (
      messageId: string,
      status: ChatQueuedPromptItem["status"],
      delivery: ChatQueuedPromptItem["delivery"],
    ) => void;
    /** The host holds a shell's output as a pending same-turn delivery. */
    shellOutputAdded: (id: string) => void;
    /**
     * The host holds a message an agent sent this chat as a pending queue
     * item before it runs it.
     */
    agentQueueAdded: (messageId: string) => void;
    earlierTurnStopping: () => void;
    earlierTurnEnded: () => void;
    setupCreating: (messageId: string) => void;
    /** Streams `tokens` words into the reply, one per `intervalMs`. */
    streamReply: (tokens: number, intervalMs: number) => void;
    stopReply: () => void;
    /** Short text blocks (4-6 tokens) each followed by a tool card: new row keys. */
    streamParts: (parts: number) => void;
    /** Text tokens 30-60ms apart with a 80-150ms gap every 9th token. */
    streamBursty: (tokens: number, blockId: string) => void;
    /** Reasoning, text, then a tool call, `cycles` times, one event per tick. */
    streamRich: (prefix: string, cycles: number, intervalMs: number) => void;
    /** Deltas every stream has delivered so far. */
    deltasDelivered: () => number;
    /** Whether a stream is still delivering. */
    streaming: () => boolean;
  };
  probe: () => ScrollProbe;
  /** The message id of the last send the composer made, or `null`. */
  lastMessageId: () => string | null;
  /** Number of user send actions sent to the stream client. */
  wireMessageSends: () => number;
  /** Number of times the composer's Stop button has been pressed. */
  stops: () => number;
  ready: boolean;
}

interface ScrollProbe {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly distance: number;
  readonly mode: string | null;
  readonly pill: boolean;
  readonly dockHeight: number;
  readonly promptTop: number | null;
  readonly promptBottom: number | null;
  readonly rows: number;
  readonly lastRowKey: string | null;
}

interface ProbeWindow extends Window {
  __followDriver?: SendDriver;
}
const probeWindow: ProbeWindow = window;

let callbacks: ChatStreamCallbacks | null = null;
let wireMessageSendCount = 0;
const handle = createChatSessionStore({
  environment: CHAT_STORE_TEST_ENVIRONMENT,
  hostId: HOST_ID,
  epicId: EPIC_ID,
  chatId: CHAT_ID,
  userId: OWNER_ID,
  onAuthError: null,
  onProviderAuthError: null,
  wakeTransport: null,
  streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
  streamClientFactory: (_epicId, _chatId, next) => {
    callbacks = next;
    return {
      sendAction: (frame) => {
        if (frame.kind === "send") wireMessageSendCount += 1;
      },
      sameTurnSteeringProtocolSupported: () => true,
      draftBlobBridgeSupported: () => false,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    };
  },
});

function liveCallbacks(): ChatStreamCallbacks {
  if (callbacks === null) throw new Error("the store has no stream yet");
  return callbacks;
}

const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function promptContent(text: string, image: boolean): JsonContent {
  const paragraph: JsonContent = {
    type: "paragraph",
    content: [{ type: "text", text }],
  };
  if (!image) return { type: "doc", content: [paragraph] };
  return {
    type: "doc",
    content: [
      paragraph,
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "probe-image",
              fileName: "probe.png",
              b64content: PNG_1X1,
              hash: null,
              mimeType: "image/png",
              size: 68,
            },
          },
        ],
      },
    ],
  };
}

function earlierTurn(kind: "starting" | "running"): ChatActiveTurn {
  return {
    agentMode: "regular",
    sameTurnSteeringSupported: false,
    turnId: "turn-earlier",
    status: kind,
    harnessId: "claude",
    model: "claude-sonnet-4-5",
    profileId: null,
    userMessageId: "message-earlier",
    startedAt: 100,
    updatedAt: 100,
    reasoningEffort: null,
    serviceTier: null,
  };
}

const SEED_TURNS = 36;

function seededMessages(withEarlier: boolean): Chat["messages"] {
  const out: Chat["messages"][number][] = [];
  for (let turn = 0; turn < SEED_TURNS; turn += 1) {
    const replyText = DOCK_LIST
      ? `Reply ${String(turn)}.`
      : Array.from(
          { length: 2 + (turn % 3) },
          (_unused, paragraph) =>
            `Reply ${String(turn)}, paragraph ${String(paragraph + 1)}. ` +
            "The quick brown fox jumps over the lazy dog. ".repeat(5),
        ).join("\n\n");
    out.push({
      role: "user",
      messageId: `seed-user-${String(turn)}`,
      sender: { type: "user", userId: OWNER_ID },
      message: {
        kind: "user",
        content: promptContent(`Seed question ${String(turn)}`, false),
        browserAnnotations: [],
      },
      timestamp: 10 + turn * 2,
      sessionAnchor: null,
    });
    out.push({
      role: "assistant",
      messageId: `seed-assistant-${String(turn)}`,
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "claude",
        displayName: "Claude",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [
        {
          type: "text",
          blockId: `seed-text-${String(turn)}`,
          status: "completed",
          timestamp: 11 + turn * 2,
          text: replyText,
          providerNotice: null,
        },
      ],
      startedAt: 11 + turn * 2,
      timestamp: 11 + turn * 2,
      turnId: `seed-turn-${String(turn)}`,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    });
  }
  if (withEarlier) {
    out.push({
      role: "user",
      messageId: "message-earlier",
      sender: { type: "user", userId: OWNER_ID },
      message: {
        kind: "user",
        content: promptContent("An earlier prompt", false),
        browserAnnotations: [],
      },
      timestamp: 50,
      sessionAnchor: null,
    });
  }
  return out;
}

function chatRecord(withEarlier: boolean): Chat {
  return {
    id: CHAT_ID,
    parentId: null,
    userId: OWNER_ID,
    hostId: HOST_ID,
    title: "Chat",
    createdAt: 1,
    updatedAt: 1,
    isTitleEditedByUser: false,
    settings: null,
    activeSessionChain: null,
    claudePendingWakes: [],
    messages: seededMessages(withEarlier),
    events: [],
    archivedAt: null,
    pinnedUserProviderHandle: null,
  };
}

function open(kind: ScenarioKind): void {
  const busy = kind === "activating" || kind === "running";
  let activeTurn: ChatActiveTurn | null = null;
  if (kind === "activating") activeTurn = earlierTurn("starting");
  if (kind === "running") activeTurn = earlierTurn("running");
  const cb = liveCallbacks();
  cb.onConnectionStatus("open", null, null, null);
  cb.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat: chatRecord(busy),
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      queue: { status: "idle", items: [] },
      runStatus: kind === "idle" ? "idle" : "running",
      turnInProgress: busy,
      sendWouldQueue: busy,
      activeTurn,
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  });
}

function turnFor(messageId: string): ChatActiveTurn {
  return {
    ...earlierTurn("running"),
    turnId: "turn-send",
    userMessageId: messageId,
    startedAt: 251,
  };
}

function queuedItem(
  messageId: string,
  content: JsonContent,
): ChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId: `queue-${messageId}`,
    messageId,
    message: {
      kind: "user",
      content,
      browserAnnotations: [],
    },
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1000,
    updatedAt: 1000,
  };
}

const sentTexts = new Map<string, string>();
const sentContents = new Map<string, JsonContent>();
let incomingAgentMessageCount = 0;

function sentContent(messageId: string): JsonContent {
  return (
    sentContents.get(messageId) ??
    promptContent(sentTexts.get(messageId) ?? "", false)
  );
}
let lastSentMessageId: string | null = null;
let stopCount = 0;
let queued: ChatQueuedItem[] = [];

function emitQueue(): void {
  liveCallbacks().onQueueChanged({
    kind: "queueChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    queue: { status: queued.length > 0 ? "running" : "idle", items: queued },
  });
}

/** The host's queue while one of its items is paused: Stop parked it. */
function emitPausedQueue(): void {
  liveCallbacks().onQueueChanged({
    kind: "queueChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    queue: { status: "paused", pausedReason: "stopped", items: queued },
  });
}

function setupCreatingEvent(messageId: string): ChatEvent {
  return {
    eventId: "event-setup-creating",
    type: "setup.creating",
    timestamp: 300,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: null,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: {
      workspacePath: "/repo",
      branch: "feature",
      triggeringMessageId: messageId,
    },
  };
}

type RichEvent = Parameters<ChatStreamCallbacks["onBlockDelta"]>[0]["event"];

function richEvents(prefix: string, cycles: number): RichEvent[] {
  const out: RichEvent[] = [];
  let ts = 1000;
  for (let c = 0; c < cycles; c += 1) {
    const reasoning = `${prefix}-r${String(c)}`;
    const text = `${prefix}-t${String(c)}`;
    const tool = `${prefix}-tool${String(c)}`;
    for (let i = 0; i < 6; i += 1) {
      ts += 1;
      out.push({
        type: "reasoning.delta",
        blockId: reasoning,
        timestamp: ts,
        delta: `Thinking step ${String(i)} about the problem in detail. `,
      });
    }
    ts += 1;
    out.push({
      type: "reasoning.completed",
      blockId: reasoning,
      timestamp: ts,
    });
    for (let i = 0; i < 30; i += 1) {
      ts += 1;
      out.push({
        type: "text.delta",
        blockId: text,
        timestamp: ts,
        delta:
          i % 10 === 9
            ? " end of paragraph.\n\nNext paragraph"
            : ` word${String(i)}`,
      });
    }
    ts += 1;
    out.push({ type: "text.completed", blockId: text, timestamp: ts });
    ts += 1;
    out.push({
      type: "tool_call.started",
      blockId: tool,
      timestamp: ts,
      toolName: "Bash",
      input: { command: `ls -la dir-${String(c)}` },
      agentMessageSend: null,
    });
    ts += 1;
    out.push({
      type: "tool_call.completed",
      blockId: tool,
      timestamp: ts,
      toolName: "Bash",
      agentMessageSend: null,
      imageResults: [],
    });
  }
  return out;
}

let replyTimer: number | null = null;
let deltasDelivered = 0;
function deliverDelta(
  delta: Parameters<ChatStreamCallbacks["onBlockDelta"]>[0],
): void {
  deltasDelivered += 1;
  liveCallbacks().onBlockDelta(delta);
}
function stopReply(): void {
  if (replyTimer === null) return;
  window.clearInterval(replyTimer);
  window.clearTimeout(replyTimer);
  replyTimer = null;
}

function scrollNode(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    '[data-testid="chat-messages-scroll"]',
  );
}

function promptBounds(node: HTMLElement): {
  top: number | null;
  bottom: number | null;
} {
  const nodeRect = node.getBoundingClientRect();
  let top: number | null = null;
  let bottom: number | null = null;
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const content = text.textContent ?? "";
    const rect = text.parentElement?.getBoundingClientRect();
    if (rect === undefined) continue;
    if (content.includes("PROBE-PROMPT")) top = rect.top - nodeRect.top;
    if (content.includes("PROBE-END")) bottom = rect.bottom - nodeRect.top;
  }
  return { top, bottom };
}

function readGeometry(
  node: HTMLElement | null,
): Pick<
  ScrollProbe,
  "scrollTop" | "scrollHeight" | "clientHeight" | "distance" | "mode"
> {
  if (node === null) {
    return {
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
      distance: 0,
      mode: null,
    };
  }
  return {
    scrollTop: node.scrollTop,
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
    distance: node.scrollHeight - node.clientHeight - node.scrollTop,
    mode: node.dataset.scrollMode ?? null,
  };
}

function readProbe(): ScrollProbe {
  const node = scrollNode();
  const bounds =
    node === null ? { top: null, bottom: null } : promptBounds(node);
  const pill = document.querySelector("[data-chat-scroll-pill]");
  const dock = document.querySelector("[data-chat-lower-surfaces-overlay]");
  const rowEls = Array.from(
    node?.querySelectorAll<HTMLElement>("[data-message-id]") ?? [],
  );
  return {
    ...readGeometry(node),
    pill: pill !== null && pill.getAttribute("aria-hidden") !== "true",
    dockHeight: dock?.getBoundingClientRect().height ?? 0,
    promptTop: bounds.top,
    promptBottom: bounds.bottom,
    rows: rowEls.length,
    lastRowKey: rowEls.at(-1)?.dataset.messageId ?? null,
  };
}

/** The messages `driver.park` parked, as the tile holds them. */
let parkedSends: readonly ParkedEvictedSend[] = [];
const parkedListeners = new Set<() => void>();
function subscribeParked(listener: () => void): () => void {
  parkedListeners.add(listener);
  return () => {
    parkedListeners.delete(listener);
  };
}

const driver: SendDriver = {
  probe: readProbe,
  ready: false,
  lastMessageId: () => lastSentMessageId,
  wireMessageSends: () => wireMessageSendCount,
  stops: () => stopCount,
  open,
  park: (text) => {
    const content = promptContent(text, false);
    parkedSends = [
      ...parkedSends,
      parkedSend(
        {
          content,
          files: NO_FILES,
          contentText: text,
          attachments: [],
          settings: SETTINGS,
          deliveryPolicy: "auto",
          restore: { content, browserAnnotations: [] },
          restartConfirmed: false,
        },
        { type: "user", userId: OWNER_ID },
        () => true,
      ),
    ];
    for (const listener of parkedListeners) listener();
  },
  host: {
    accept: (messageId) => {
      liveCallbacks().onMessageAccepted({
        kind: "messageAccepted",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        message: {
          role: "user",
          messageId,
          sender: { type: "user", userId: OWNER_ID },
          message: {
            kind: "user",
            content: sentContent(messageId),
            browserAnnotations: [],
          },
          timestamp: 250,
          sessionAnchor: null,
        },
      });
    },
    acceptNow: (messageId) => {
      liveCallbacks().onMessageAccepted({
        kind: "messageAccepted",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        message: {
          role: "user",
          messageId,
          sender: { type: "user", userId: OWNER_ID },
          message: {
            kind: "user",
            content: sentContent(messageId),
            browserAnnotations: [],
          },
          timestamp: Date.now(),
          sessionAnchor: null,
        },
      });
    },
    incomingAgentMessage: (text) => {
      incomingAgentMessageCount += 1;
      const messageId = `incoming-agent-${String(incomingAgentMessageCount)}`;
      const timestamp = Date.now() + incomingAgentMessageCount;
      const turnId = `turn-${messageId}`;
      const blockId = `${messageId}-send`;
      const toolName = "mcp__traycer_a2a__traycer_send_message";
      const agentMessageSend = {
        receiverAgentId: COURIER_PERSON_RECIPIENT,
        message: text,
        responseId: null,
        expectReply: false,
      };
      const activeTurn: ChatActiveTurn = {
        ...earlierTurn("running"),
        turnId,
        userMessageId: `seed-user-${String(SEED_TURNS - 1)}`,
        startedAt: timestamp,
        updatedAt: timestamp,
      };
      liveCallbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        runStatus: "running",
        activeTurn,
        turnInProgress: true,
        sendWouldQueue: false,
      });
      if (COURIER) {
        deliverDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "tool_call.started",
            blockId,
            timestamp,
            toolName,
            input: {
              receiverAgentId: COURIER_PERSON_RECIPIENT,
              message: text,
            },
            agentMessageSend,
          },
        });
        deliverDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "tool_call.completed",
            blockId,
            timestamp: timestamp + 1,
            toolName,
            agentMessageSend,
            imageResults: [],
          },
        });
      } else {
        deliverDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "text.delta",
            blockId: `${messageId}-text`,
            timestamp: timestamp + 2,
            delta: text,
          },
        });
      }
      liveCallbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        runStatus: "idle",
        activeTurn: null,
        turnInProgress: false,
        sendWouldQueue: false,
      });
      return `assistant:turn-${messageId}`;
    },
    turnStarted: (messageId) => {
      liveCallbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        runStatus: "running",
        activeTurn: turnFor(messageId),
        turnInProgress: true,
        sendWouldQueue: false,
      });
    },
    queueAdded: (messageId) => {
      queued = [...queued, queuedItem(messageId, sentContent(messageId))];
      emitQueue();
    },
    queueRemoved: () => {
      queued = [];
      emitQueue();
    },
    queueStatus: (messageId, status, delivery) => {
      const targetTurnId = delivery === "same_turn" ? "turn-1" : null;
      const held = queued.some(
        (item) => item.kind === "prompt" && item.messageId === messageId,
      );
      queued = held
        ? queued.map((item) =>
            item.kind === "prompt" && item.messageId === messageId
              ? { ...item, status, delivery, targetTurnId }
              : item,
          )
        : [
            ...queued,
            {
              ...queuedItem(messageId, sentContent(messageId)),
              status,
              delivery,
              targetTurnId,
            },
          ];
      if (status === "paused") emitPausedQueue();
      else emitQueue();
    },
    shellOutputAdded: (id) => {
      queued = [
        ...queued,
        {
          kind: "managed-command",
          queueItemId: `queue-${id}`,
          commandId: id,
          hostId: null,
          description: "bun test",
          monitoring: true,
          delivery: "same_turn",
          targetTurnId: "turn-1",
          status: "pending",
          createdAt: 1000,
          updatedAt: 1000,
        },
      ];
      emitQueue();
    },
    agentQueueAdded: (messageId) => {
      queued = [
        ...queued,
        {
          ...queuedItem(
            messageId,
            promptContent("A note from another agent", false),
          ),
          sender: {
            type: "agent",
            harnessId: "claude",
            agentId: "agent-test-runner",
            displayName: "Test runner",
            reply: { expectsReply: false },
            inReplyTo: null,
          },
          delivery: "next_turn",
          status: "pending",
        },
      ];
      emitQueue();
    },
    earlierTurnStopping: () => {
      liveCallbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        runStatus: "stopping",
        activeTurn: { ...earlierTurn("running"), status: "stopping" },
        turnInProgress: true,
      });
    },
    earlierTurnEnded: () => {
      const id = composerStopAction(handle.store.getState()).pendingId;
      if (id)
        liveCallbacks().onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          clientActionId: id,
          action: "stop",
          status: "accepted",
          reason: null,
          code: null,
          backgroundStopTaskIds: [],
          token: null,
        });
      liveCallbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        runStatus: "running",
        activeTurn: null,
        turnInProgress: false,
        sendWouldQueue: false,
      });
    },
    streamReply: (tokens, intervalMs) => {
      stopReply();
      let sent = 0;
      replyTimer = window.setInterval(() => {
        if (sent >= tokens) {
          stopReply();
          return;
        }
        const delta =
          sent % 24 === 23
            ? " end of paragraph.\n\nNext paragraph"
            : ` word${String(sent)}`;
        sent += 1;
        deliverDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "text.delta",
            blockId: "reply-text",
            timestamp: 300 + sent,
            delta,
          },
        });
      }, intervalMs);
    },
    stopReply,
    deltasDelivered: () => deltasDelivered,
    streaming: () => replyTimer !== null,
    streamParts: (parts) => {
      stopReply();
      const queue: { delay: number; event: RichEvent }[] = [];
      let ts = 9000;
      for (let k = 0; k < parts; k += 1) {
        const tokens = 4 + (k % 3);
        for (let i = 0; i < tokens; i += 1) {
          ts += 1;
          queue.push({
            delay: i % 5 === 4 ? 80 + ((k * 37) % 71) : 30 + ((i * 13) % 31),
            event: {
              type: "text.delta",
              blockId: `parts-t${String(k)}`,
              timestamp: ts,
              delta:
                i === tokens - 1 ? " end of block.\n\n" : ` word${String(i)}`,
            },
          });
        }
        ts += 1;
        queue.push({
          delay: 40,
          event: {
            type: "tool_call.started",
            blockId: `parts-tool${String(k)}`,
            timestamp: ts,
            toolName: "Bash",
            input: { command: `ls part-${String(k)}` },
            agentMessageSend: null,
          },
        });
        ts += 1;
        queue.push({
          delay: 40,
          event: {
            type: "tool_call.completed",
            blockId: `parts-tool${String(k)}`,
            timestamp: ts,
            toolName: "Bash",
            agentMessageSend: null,
            imageResults: [],
          },
        });
      }
      let at = 0;
      const step = (): void => {
        if (at >= queue.length) {
          replyTimer = null;
          return;
        }
        const item = queue[at];
        at += 1;
        deliverDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: item.event,
        });
        replyTimer = window.setTimeout(step, item.delay);
      };
      step();
    },
    streamBursty: (tokens, blockId) => {
      stopReply();
      let sent = 0;
      const step = (): void => {
        if (sent >= tokens) {
          replyTimer = null;
          return;
        }
        const delta =
          sent % 12 === 11
            ? " end of paragraph.\n\nNext paragraph"
            : ` word${String(sent)}`;
        const gap =
          sent % 9 === 8 ? 80 + ((sent * 37) % 71) : 30 + ((sent * 13) % 31);
        sent += 1;
        deliverDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "text.delta",
            blockId,
            timestamp: 5000 + sent,
            delta,
          },
        });
        replyTimer = window.setTimeout(step, gap);
      };
      step();
    },
    streamRich: (prefix, cycles, intervalMs) => {
      stopReply();
      const events = richEvents(prefix, cycles);
      let index = 0;
      replyTimer = window.setInterval(() => {
        if (index >= events.length) {
          stopReply();
          return;
        }
        const event = events[index];
        index += 1;
        deliverDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event,
        });
      }, intervalMs);
    },
    setupCreating: (messageId) => {
      liveCallbacks().onEventAppended({
        kind: "eventAppended",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: setupCreatingEvent(messageId),
      });
    },
  },
};
probeWindow.__followDriver = driver;

const queryClient = createPageQueryClient();

/**
 * `?focus-row`: the composer as the keyboard focus layout draws it, in the phone
 * layout that layout only ever draws in, which is what gives it its pull zone.
 */
const FOCUS_ROW = new URLSearchParams(window.location.search).has("focus-row");
if (FOCUS_ROW) setPhoneLayoutOnly(true);
// The app's `ThemeProvider` is mounted below, as the phone toolbar's options
// sheet reads the resolved theme. It writes the settings' text size onto
// `<html>`; 16px keeps every rem this fixture's specs measure where it was.
useSettingsStore.setState({ uiFontSize: 16 });

/**
 * `?courier`: the transcript as a bot's chat draws it, under the Courier skin
 * (a bot's chat with the Detailed view off).
 */
const COURIER = new URLSearchParams(window.location.search).has("courier");
const DOCK_LIST = new URLSearchParams(window.location.search).has("dock-list");
const DOCK_BACKGROUND_ITEMS: ReadonlyArray<BackgroundItem> =
  SAMPLE_BACKGROUND_ITEMS.flatMap((item) => [
    item,
    {
      ...item,
      taskId: `${item.taskId}-extra`,
      blockId: `${item.blockId}-extra`,
    },
  ]);
if (DOCK_LIST) useLayoutStore.getState().applyPreset("compact");

/**
 * `?bot=<name>`: the task holds this chat as a bot with that name, so the
 * conversation's scope names it for the person's waiting messages ("Sent ·
 * waiting for <name>"). Without it the task holds no such chat, as before.
 */
const BOT_NAME = new URLSearchParams(window.location.search).get("bot");

/** `?timestamps=hidden`: the Layout setting that hides message times. */
const TIMESTAMPS_LAYOUT =
  new URLSearchParams(window.location.search).get("timestamps") === "hidden"
    ? { values: { timestamps: { shown: "hidden" as const } } }
    : {};

/**
 * `?keyboard=<px>`: the installed iOS app's keyboard over a window that keeps
 * its height. The native bridge writes `--keyboard-inset`, and the shell's
 * safe-height tokens end the app's box at the keyboard's top, which `#root`'s
 * height stands in for here.
 */
const KEYBOARD_INSET = new URLSearchParams(window.location.search).get(
  "keyboard",
);
if (KEYBOARD_INSET !== null) {
  document.documentElement.style.setProperty(
    "--keyboard-inset",
    `${KEYBOARD_INSET}px`,
  );
  // `index.css` gives `#root` a 100vh floor, so the floor moves too.
  const above = `calc(100vh - ${KEYBOARD_INSET}px)`;
  const root = document.querySelector<HTMLElement>("#root");
  root?.style.setProperty("height", above);
  root?.style.setProperty("min-height", above);
}

/**
 * `?waiting`: "Waiting" on a person's message held for the next turn asks, in
 * the steer dialog, whether to end the turn, and so does a queue row's Steer
 * in the Detailed view, both for the settings switch this fixture plays (the
 * running turn on another model). `?waiting=send-now` asks instead what a
 * message under the turn's own settings asks: whether to try sending it now.
 * `window.__waitingDialog` records what each answer sent.
 */
const WAITING_PARAM = new URLSearchParams(window.location.search).get(
  "waiting",
);
const WAITING = WAITING_PARAM !== null;
const WAITING_SEND_NOW = WAITING_PARAM === "send-now";
const WAITING_REASONS: ReadonlyArray<"settings"> = WAITING_SEND_NOW
  ? []
  : ["settings"];
const WAITING_CHANGED: ReadonlyArray<string> = WAITING_SEND_NOW
  ? []
  : ["model"];

interface WaitingDialogProbe {
  /** Queue item ids "End turn and send" sent. */
  readonly steered: string[];
  /** Queue item ids whose Waiting dialog was opened. */
  readonly opened: string[];
}

declare global {
  interface Window {
    __waitingDialog?: WaitingDialogProbe;
  }
}
const waitingDialogProbe: WaitingDialogProbe = { steered: [], opened: [] };
window.__waitingDialog = waitingDialogProbe;

/**
 * What the tile's `dispatchUserSend` does once the composer has built its
 * submit input: put it in the store as the person's own send.
 */
function submitFromComposer(input: ChatComposerSubmitInput): boolean {
  const sent = handle.store.getState().sendMessage({
    content: sendable(input.content),
    sender: { type: "user", userId: OWNER_ID },
    settings: input.settings,
    attachments: input.attachments,
    deliveryPolicy: input.deliveryPolicy,
    restore: input.restore,
  });
  if (sent === null) return false;
  sentTexts.set(sent.messageId, input.contentText);
  sentContents.set(sent.messageId, input.content);
  lastSentMessageId = sent.messageId;
  return true;
}

const mockRunnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
/**
 * `?dictation`: voice input on and this device able to transcribe, so the
 * composer draws its microphone. A recording starts and runs, given a
 * microphone stream, and transcribes nothing.
 */
const DICTATION = new URLSearchParams(window.location.search).has("dictation");
const deviceDictation: IDeviceDictationHost = {
  isAvailable: () => Promise.resolve(true),
  open: ({ callbacks }) => {
    queueMicrotask(callbacks.onReady);
    return {
      sendAudio: () => undefined,
      flush: callbacks.onFlushed,
      close: () => undefined,
    };
  },
};
if (DICTATION) useSettingsStore.setState({ voiceInputEnabled: true });
const runnerHost = DICTATION
  ? new Proxy(mockRunnerHost, {
      get: (target, property, receiver): unknown =>
        property === "deviceDictation"
          ? deviceDictation
          : Reflect.get(target, property, receiver),
    })
  : mockRunnerHost;
let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `chat-send-follow-${String(++requestCounter)}`,
    handlers: {},
  });

/** The epic the composer reads its title and attachments from. */
const EPIC_SESSION = openStoreForTest({
  epicId: EPIC_ID,
  userId: OWNER_ID,
  factories: silentLaneFactories(),
  writeCommand: null,
});
getOpenEpicRegistry().acquire(EPIC_ID, () => EPIC_SESSION);
if (BOT_NAME !== null) {
  EPIC_SESSION.store.setState({
    chats: {
      allIds: [CHAT_ID],
      byId: {
        [CHAT_ID]: chatProjection(CHAT_ID, {
          title: BOT_NAME,
          hostId: HOST_ID,
          userId: OWNER_ID,
          chatKind: "bot",
        }),
      },
    },
  });
}

const NO_BACKGROUND_STOPS = SAMPLE_NO_PENDING_STOPS;
const RESTORE: ChatRestoreContextValue = {
  ...SAMPLE_RESTORE,
  activeHostId: HOST_ID,
  accumulatedFileChanges: [],
};
const EMPTY_SET: ReadonlySet<string> = new Set();

export function Fixture(): ReactElement {
  const state = useStore(handle.store);
  const [askedQueueItemId, setAskedQueueItemId] = useState<string | null>(null);
  const parked = useSyncExternalStore(subscribeParked, () => parkedSends);
  // As the tile hands them on: the session's own, then the parked ones.
  const pendingUserMessages = useMemo(
    () => pendingRowsWithParked(state.pendingUserMessages, parked, OWNER_ID),
    [parked, state.pendingUserMessages],
  );
  const drillIn = useSubagentDrillIn(state.snapshotLoaded);
  const [scroll] =
    useState<ChatSessionMessagesSurfaceProps["scrollRequest"]>(null);
  const turnStatus = composerTurnStatus(state.runStatus);
  const composerStatus = resolvedTurnStatus(state, turnStatus);
  // The working row never rides the queue-drain continuity, only the composer.
  const workingRowStatus = resolvedTurnStatus(
    { ...state, queueTurnContinuity: false },
    turnStatus,
  );
  // As the tile does: in a bot's chat (`?courier`) the person's waiting
  // messages are sent messages in the transcript, not queue rows.
  const queueSplit = splitWaitingPersonSends(
    projectQueueWithPendingCancellations(
      queueWithDrainingPrompts(state),
      state.pendingActions,
      state.acceptedActions,
    ),
    COURIER,
  );
  const queue = queueWithoutPersistedPrompts(queueSplit.panel, state.messages);
  const queuedPromptIds = localSendHiddenPromptIds(state);
  const unansweredSendIds = useMemo(
    () => unansweredActionIds(state.pendingActions, state.hashOnlyRecoveries),
    [state.pendingActions, state.hashOnlyRecoveries],
  );
  const rendered = useRenderedMessages(
    {
      messages: state.messages,
      events: state.events,
      rowContext: state.transcriptRowContext,
      setupCardWindows: state.transcriptDerived?.setupCardWindows ?? [],
      pendingUserMessages,
      pendingTurn: state.pendingTurn,
      turnObservedAt: state.turnObservedAt,
      queuedPromptMessageIds: queuedPromptIds,
      unansweredSendIds,
      waitingPersonSends: queueSplit.waiting,
      withdrawnMessageId: null,
      liveAssistantMessage: state.liveAssistantMessage,
      activeTurn: state.activeTurn,
      pendingApprovals: state.pendingApprovals,
      pendingFileEditApprovals: state.pendingFileEditApprovals,
      pendingInterviews: state.pendingInterviews,
      runStatus: workingRowStatus ?? "idle",
      chatWorking: state.runStatus !== "idle",
      epicId: EPIC_ID,
      ownerId: CHAT_ID,
      ownerKind: "chat",
      viewTabId: "view-tab",
    },
    {
      resolveUserSenderLabel: () => "You",
      resolveUserSenderAvatarUrl: () => null,
      resolveAgentSenderDisplay: () => ({
        senderLabel: "Claude",
        providerLabel: "Claude Code",
        modelLabel: "Sonnet",
      }),
      resolveAgentReasoningLabel: () => null,
      resolveAgentServiceTierLabel: () => null,
      contentBlocksPreview: () => "",
    },
  );
  const {
    setElement: setDockElement,
    element: dockElement,
    height: dockHeight,
  } = useMeasuredElementHeight(false);
  const chrome = useChatDockChrome({
    snapshotLoaded: state.snapshotLoaded,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    restore: RESTORE,
    selfAgent: null,
    activeAgents: [],
    activeAgentsVisible: false,
    backgroundVisible: DOCK_LIST,
    backgroundItems: DOCK_LIST ? DOCK_BACKGROUND_ITEMS : [],
    runningManagedCommands: [],
    heldManagedCommands: [],
    backgroundFailureToken: null,
    portForwardCount: 0,
    sandboxes: [],
    queue,
    todo: null,
    codexGoal: null,
  });
  const waitingSend = useMemo((): WaitingSend | null => {
    if (!WAITING) return null;
    const offers = new Map<string, WaitingSendOffer>();
    if (
      state.connectionStatus === "open" &&
      state.access?.canAct === true &&
      state.activeTurn !== null &&
      state.activeTurn.status !== "stopping"
    ) {
      const action: WaitingSendOffer["action"] = WAITING_SEND_NOW
        ? "send_now"
        : "end_turn";
      for (const item of state.queue.items) {
        if (
          item.kind !== "prompt" ||
          item.delivery !== "next_turn" ||
          (item.status !== "pending" && item.status !== "fallback")
        ) {
          continue;
        }
        offers.set(item.queueItemId, {
          queueItemId: item.queueItemId,
          action,
          pending: false,
        });
      }
    }
    return {
      open: (queueItemId) => {
        waitingDialogProbe.opened.push(queueItemId);
        setAskedQueueItemId(queueItemId);
      },
      offers,
    };
  }, [
    state.access?.canAct,
    state.activeTurn,
    state.connectionStatus,
    state.queue.items,
  ]);
  return (
    <LayoutOverrideContext value={TIMESTAMPS_LAYOUT}>
      <CourierSkinContext value={COURIER}>
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-canvas text-foreground">
          <div
            data-testid="probe-run-state"
            data-queue-status={state.queue.status}
            className="sr-only"
          >
            {composerStatus ?? "none"}
          </div>
          <div className="flex min-h-0 flex-1 flex-col">
            <WaitingSendContext value={waitingSend}>
              <ChatSessionMessagesSurface
                oldHistory={null}
                teamChat={false}
                workerSkillChanges={NO_WORKER_SKILL_CHANGES}
                snapshotLoaded={state.snapshotLoaded}
                layoutHandleRef={null}
                messageInput
                thinkingTokensSource={handle.store}
                connectionStatus="open"
                fatalClose={null}
                preSnapshotRetries={null}
                onRetry={sampleNoop}
                preContent={null}
                restoreContext={RESTORE}
                node={{
                  id: CHAT_ID,
                  instanceId: "probe-instance",
                  name: "Chat",
                }}
                taskTitle="Chat"
                epicId={EPIC_ID}
                viewTabId="view-tab"
                tabHostId={HOST_ID}
                workspaceRoots={[]}
                messages={rendered}
                activeTurnId={state.activeTurn?.turnId ?? null}
                transcriptWindow={null}
                onVisibleOrdinalRangeChange={sampleNoop}
                onFindReadOrdinalChange={sampleNoop}
                baselineEpoch={state.transcriptBaselineEpoch}
                hydrationSequence={state.transcriptHydrationSequence}
                coldRewrittenMessageIds={EMPTY_SET}
                backgroundItems={state.backgroundItems}
                scrollRequest={scroll}
                onEndRequestTaken={sampleNoop}
                onScrollRequestSettled={sampleNoop}
                systemOverlayActive={false}
                getMessageActions={() => null}
                nextStepActions={{ canSend: false, onSend: () => false }}
                planActions={{
                  epicId: EPIC_ID,
                  chatId: CHAT_ID,
                  canSend: false,
                  pending: false,
                  onImplement: () => false,
                }}
                composerOverlayHeight={dockElement === null ? 0 : dockHeight}
                subagentDrillIn={drillIn}
              />
            </WaitingSendContext>
          </div>
          <SteerSettingsConflictDialog
            open={askedQueueItemId !== null}
            onOpenChange={(open) => {
              if (!open) setAskedQueueItemId(null);
            }}
            onRestart={() => {
              if (askedQueueItemId !== null) {
                waitingDialogProbe.steered.push(askedQueueItemId);
              }
              setAskedQueueItemId(null);
            }}
            onWait={null}
            reasons={WAITING_REASONS}
            changed={WAITING_CHANGED}
            agentSwitch={null}
            waiting={
              WAITING_SEND_NOW
                ? { kind: "send_now", heldReason: null, mayEndTurn: false }
                : null
            }
          />
          <div
            ref={setDockElement}
            className="pointer-events-none absolute inset-x-0 bottom-0 z-10"
            data-chat-lower-surfaces-overlay=""
          >
            <TabHostContext.Provider value={HOST_ID}>
              <ChatDiffTargetContext.Provider value={null}>
                <ChatDockCompactStripProvider value={chrome.strip}>
                  <ChatLowerDock
                    snapshotLoaded={state.snapshotLoaded}
                    epicId={EPIC_ID}
                    chatId={CHAT_ID}
                    viewTabId="view-tab"
                    selfAgent={null}
                    activeAgents={[]}
                    todo={null}
                    codexGoal={null}
                    restore={RESTORE}
                    queue={queue}
                    folded={chrome.folded}
                    dockOrder={chrome.dockOrder}
                    hotspots={chrome.hotspots}
                    backgroundItems={DOCK_LIST ? DOCK_BACKGROUND_ITEMS : []}
                    runningManagedCommandCount={
                      DOCK_LIST ? DOCK_BACKGROUND_ITEMS.length : 0
                    }
                    heldManagedCommandCount={0}
                    portForwardCount={0}
                    sandboxes={[]}
                    sandboxRow={() => null}
                    backgroundStopPendingTaskIds={NO_BACKGROUND_STOPS}
                    backgroundStopAllPending={false}
                    backgroundSessionStopPending={false}
                    activeTurnStatus={composerStatus}
                    canAct
                    readOnly={false}
                    editingQueueItemId={null}
                    topSpacing="normal"
                    scrollRegionMaxHeightClass="max-h-[min(24dvh,12rem)]"
                    onQueueLegacyResume={null}
                    onQueueEdit={sampleNoop}
                    onQueueCancel={sampleNoop}
                    onQueueAbortSteer={sampleNoop}
                    onQueueReorder={sampleNoop}
                    onQueueSteerNow={
                      WAITING
                        ? (item) => {
                            setAskedQueueItemId(item.queueItemId);
                          }
                        : sampleNoop
                    }
                    onBackgroundItemClick={sampleNoop}
                    onBackgroundItemStop={sampleNoopAction}
                    onBackgroundItemsStopAll={sampleNoopAction}
                    onBackgroundSessionStop={sampleNoopAction}
                  />
                  <QueuedMessageStagesContext
                    value={{
                      ...NO_QUEUED_MESSAGE_STAGES,
                      connectionStatus: state.connectionStatus,
                      stop: composerStopAction(state),
                    }}
                  >
                    <ComposerFocusLayoutContext value={FOCUS_ROW}>
                      <ChatComposer
                        taskId={CHAT_ID}
                        isActive
                        sendDisabled={false}
                        sendDisabledHint={null}
                        sendDisabledNotice="toast"
                        mentionRoots={[]}
                        runWorkingDirectory={null}
                        fallbackToGlobalMentionRoots={false}
                        currentEpicId={EPIC_ID}
                        viewTabId="view-tab"
                        settingsSeed={SETTINGS}
                        fallbackSettingsSeed={SETTINGS}
                        providerFallback={NO_PROVIDER_FALLBACK}
                        onSubmitMessage={submitFromComposer}
                        onSideChat={null}
                        onSettingsChange={null}
                        activeTurnStatus={composerStatus}
                        steerCapable={false}
                        steerProtocolSupported={false}
                        autoPermissionModeProtocolSupported={null}
                        ultracodeProtocolSupported={false}
                        supplyFiles={() => null}
                        getDraftBlobBridgeSupported={() => false}
                        getActiveTurnForSteer={() => null}
                        editingQueueItemId={null}
                        onCancelQueueEdit={null}
                        hasPendingApprovals={false}
                        stopDisabled={false}
                        onStopTurn={() => {
                          stopCount += 1;
                          handle.store.getState().stopTurn();
                        }}
                        workspaceControls={null}
                        workspaceAvailability={{
                          status: "ready",
                          disabledHint: null,
                        }}
                        topSpacing="normal"
                        topSlot={null}
                        restingSandbox={null}
                      />
                    </ComposerFocusLayoutContext>
                  </QueuedMessageStagesContext>
                </ChatDockCompactStripProvider>
              </ChatDiffTargetContext.Provider>
            </TabHostContext.Provider>
          </div>
        </div>
      </CourierSkinContext>
    </LayoutOverrideContext>
  );
}

driver.ready = true;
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
                  <TabHostContext.Provider value={HOST_ID}>
                    <Fixture />
                    <Toaster />
                  </TabHostContext.Provider>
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
