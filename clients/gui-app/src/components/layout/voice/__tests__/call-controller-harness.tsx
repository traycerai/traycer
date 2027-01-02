/**
 * The call controller on a real chat session and a real sign-in, for the
 * `call-controller*` suites. Only the edges are faked: the voice engine, the
 * sound level watch, the microphone and `Audio`, the runner host with the voice
 * routes' answers, and the chat's stream.
 *
 * Import it first, so its mocks are registered before anything imports what
 * they replace.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { act, cleanup, render } from "@testing-library/react";
import { describe, expect, vi, type Mock } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { VoiceSessionMintFetchResult } from "@traycer-clients/shared/host-client/voice-sessions";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  snapshot,
  userMessage,
} from "@/stores/chats/__tests__/held-records-host-fixture";
import { composerDisplayPlainText } from "@/lib/composer/composer-display-plain-text";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import {
  focusedEventCopy,
  toolCallCopy,
} from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import type {
  ChatActiveTurn,
  ChatQueuedItem,
  ChatRunSettings,
  ChatSubscribeClientFrame,
  ChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import type { RuntimeEvent } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { AuthService } from "@/lib/auth/auth-service";
import { __resetChatOpenExpectationsForTests } from "@/lib/chats/chat-open-expectations";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import {
  chatHostEntry,
  directoryOf,
  publishChatHostLease,
} from "@/lib/chats/test-support/chat-hosts";
import {
  __setChatStreamClientFactoryForTests,
  disposeAllChatSessions,
} from "@/lib/registries/chat-session-registry";
import { SPEAKING_HANGOVER_MS } from "@/lib/voice/audio-level";
import { FIRST_HAND_OVER_DELAY_MS } from "@/lib/voice/call";
import type { VoiceEngineEvents } from "@/lib/voice/engine";
import type { GptLivePeer } from "@/lib/voice/gpt-live-engine";
import {
  OUTPUT_HANGOVER_WITHOUT_LEVEL_MS,
  estimateSpeechMs,
} from "@/lib/voice/scheduler";
import { spokenLength } from "@/lib/voice/spoken-length";
import { LATE_WORD_WAIT_MS } from "@/lib/voice/utterance-boundary";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import type { ChatStreamClientHandle } from "@/stores/chats/chat-session-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import {
  useVoiceSessionStore,
  type CallTarget,
  type VoiceSessionState,
} from "@/stores/voice/voice-session-store";
import { CallController } from "../call-controller";

export const HOST_ID = "host-call";
export const BOT_NAME = "CI bot";
export const CALL: CallTarget = {
  epicId: "epic-call",
  chatId: "chat-bot",
  hostId: HOST_ID,
};
export const OTHER_CALL: CallTarget = { ...CALL, chatId: "chat-other" };
export const USER_ID = "user-1";

export const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: "medium",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

export const LINES: ReadonlyArray<string> = ["Okay.", "One moment.", "Got it."];

export interface FakeEngine {
  events: VoiceEngineEvents | null;
  onRemoteAudio: ((remote: object) => void) | null;
  readonly appendCommentary: Mock<(text: string, id: string | null) => string>;
  readonly connect: Mock<(input: ConnectInput) => Promise<void>>;
  readonly close: Mock<() => Promise<void>>;
  /** When its session's clock, on which its words are stamped, began. */
  readonly clockFrom: number;
}

interface ConnectInput {
  readonly exchangeSdp: (offer: string) => Promise<string>;
  readonly onRemoteAudio: (remote: object) => void;
  readonly events: VoiceEngineEvents;
}

const fake = vi.hoisted(() => {
  const track = Object.assign(new EventTarget(), {
    kind: "audio",
    enabled: true,
    stop: vi.fn<() => void>(),
  });
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  };
  return {
    track,
    stream,
    engines: [] as FakeEngine[],
    /** The elements the voice's sound was played through, oldest first. */
    audios: [] as Array<{
      muted: boolean;
      paused: boolean;
      srcObject: unknown;
    }>,
    /** Set for a case that runs the real engine, over this peer. */
    peer: null as GptLivePeer | null,
    /** Whether a chat first served from now on is served the Focused view. */
    focused: false,
    /** The order the microphone, the sends and the end route were touched in. */
    order: [] as string[],
    auth: null as AuthService | null,
    client: null as HostClient<HostRpcRegistry> | null,
    directory: null as HostDirectoryService | null,
    /** The sound level watch on the voice's track, once its sound is up. */
    level: null as {
      readonly speaking: (speaking: boolean) => void;
      readonly healthy: (healthy: boolean) => void;
    } | null,
    /** Set for a case that runs the real watch on the microphone's level. */
    watchesMicrophone: false,
    /** The engine whose sound that watch is on. */
    watched: null as FakeEngine | null,
  };
});

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => fake.auth,
  useHostClient: () => fake.client,
  useHostBinding: () => ({
    auth: fake.auth,
    hostId: HOST_ID,
    hostClient: fake.client,
    directory: fake.directory,
  }),
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === null ? null : (fake.directory?.findById(hostId) ?? null),
}));
// Only the clamp on a permission mode reads the host's harnesses.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", () => {
  const open = () => {
    throw new Error("the test's stream client opens no transport");
  };
  return { useDurableStreamTransportFactory: () => open };
});
vi.mock("@/lib/voice/audio-level", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/voice/audio-level")>()),
  watchAudioLevel: (
    _remote: object,
    speaking: (speaking: boolean) => void,
    healthy: (healthy: boolean) => void,
  ) => {
    fake.level = { speaking, healthy };
    return { stop: () => undefined };
  },
}));
vi.mock("@/lib/voice/microphone-level", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@/lib/voice/microphone-level")>();
  const watch: typeof real.watchMicrophoneLevel = (...watched) =>
    fake.watchesMicrophone
      ? real.watchMicrophoneLevel(...watched)
      : { setCapturing: () => undefined, stop: () => undefined };
  return { watchMicrophoneLevel: watch };
});
vi.mock("@/lib/voice/gpt-live-engine", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@/lib/voice/gpt-live-engine")>();
  return {
    createBrowserGptLiveEngine: () => {
      const { peer } = fake;
      if (peer !== null) {
        return real.createGptLiveEngine({ createPeer: () => peer });
      }
      const engine: FakeEngine = {
        events: null,
        onRemoteAudio: null,
        clockFrom: Date.now(),
        appendCommentary: vi.fn<(text: string, id: string | null) => string>(
          () => `append-${engine.appendCommentary.mock.calls.length}`,
        ),
        connect: vi.fn<(input: ConnectInput) => Promise<void>>(
          async (input) => {
            engine.events = input.events;
            engine.onRemoteAudio = input.onRemoteAudio;
            await input.exchangeSdp("offer");
          },
        ),
        close: vi.fn<() => Promise<void>>(() => Promise.resolve()),
      };
      fake.engines.push(engine);
      return engine;
    },
  };
});

export const track = fake.track;
export const stream = fake.stream;
export const engines = fake.engines;
export const order = fake.order;
export const audios = fake.audios;

/** Every dial from here to the case's end runs the real engine over `peer`. */
export function runRealEngine(peer: GptLivePeer): void {
  fake.peer = peer;
}

/** Every dial from here to the case's end watches the microphone's level. */
export function watchRealMicrophone(): void {
  fake.watchesMicrophone = true;
}

export const onBothLists = describe.each([
  { list: "Detailed", focused: false },
  { list: "Focused", focused: true },
]);

/** For a `beforeEach`: the case's chats are served this list. */
export function serveList(focused: boolean): void {
  fake.focused = focused;
}

/* ---- The chat's stream ------------------------------------------------- */

type SnapshotFrame = Extract<
  ChatSubscribeServerFrame,
  { readonly kind: "snapshot" }
>;
type Snapshot = SnapshotFrame["snapshot"];
export type ChatRow = Snapshot["chat"]["messages"][number];
export type AssistantRow = Extract<ChatRow, { readonly role: "assistant" }>;
export type SendFrame = Extract<
  ChatSubscribeClientFrame,
  { readonly kind: "send" }
>;

/** What the chat's host holds, which each snapshot carries whole. */
export interface ChatServer {
  readonly chatId: string;
  readonly frames: ChatSubscribeClientFrame[];
  /** The rows the chat asked its host for, which answers none by itself. */
  readonly rangeRequests: ChatLoadRangeRequest[];
  messages: ReadonlyArray<ChatRow>;
  events: Snapshot["chat"]["events"];
  queue: ReadonlyArray<ChatQueuedItem>;
  activeTurn: ChatActiveTurn | null;
  pendingApprovals: Snapshot["pendingApprovals"];
  pendingFileEditApprovals: Snapshot["pendingFileEditApprovals"];
  pendingInterviews: Snapshot["pendingInterviews"];
  pendingRequests: Snapshot["pendingRequests"];
  /** The host's word on whether a turn runs; unsaid, `activeTurn` tells. */
  turnInProgress: boolean | undefined;
  /** A command left running, which keeps the chat running with no turn. */
  backgroundRunning: boolean;
  settings: ChatRunSettings | null;
  callbacks: ChatStreamCallbacks | null;
  /** Whether a new subscription is answered at once. */
  autoOpen: boolean;
  spokenSendSupported: boolean;
  /** `false` for a stream older than `chat.subscribe@1.54`. */
  requestsSupported: boolean;
  /** Whether snapshots are the Focused view's: its own row index and copies. */
  focused: boolean;
}

const chats = new Map<string, ChatServer>();

export function chat(chatId: string): ChatServer {
  const existing = chats.get(chatId);
  if (existing !== undefined) return existing;
  const created: ChatServer = {
    chatId,
    frames: [],
    rangeRequests: [],
    messages: [],
    events: [],
    queue: [],
    activeTurn: null,
    pendingApprovals: [],
    pendingFileEditApprovals: [],
    pendingInterviews: [],
    pendingRequests: [],
    turnInProgress: undefined,
    backgroundRunning: false,
    settings: SETTINGS,
    callbacks: null,
    autoOpen: true,
    spokenSendSupported: false,
    requestsSupported: true,
    focused: fake.focused,
  };
  chats.set(chatId, created);
  return created;
}

export function callbacksOf(server: ChatServer): ChatStreamCallbacks {
  if (server.callbacks === null) {
    throw new Error(`${server.chatId} was never subscribed`);
  }
  return server.callbacks;
}

function snapshotOf(server: ChatServer): SnapshotFrame {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: CALL.epicId,
    chatId: server.chatId,
    snapshot: {
      chat: {
        id: server.chatId,
        parentId: null,
        userId: USER_ID,
        hostId: HOST_ID,
        title: BOT_NAME,
        createdAt: 0,
        updatedAt: 0,
        archivedAt: null,
        pinnedUserProviderHandle: null,
        isTitleEditedByUser: false,
        settings: server.settings,
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: [...server.messages],
        events: [...server.events],
      },
      access: { role: "owner", ownerUserId: USER_ID, canAct: true },
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      queue: { status: "idle", items: [...server.queue] },
      runStatus:
        server.activeTurn !== null ||
        server.turnInProgress === true ||
        server.backgroundRunning
          ? "running"
          : "idle",
      activeTurn: server.activeTurn,
      turnInProgress: server.turnInProgress,
      pendingApprovals: [...server.pendingApprovals],
      pendingInterviews: [...server.pendingInterviews],
      pendingRequests: [...server.pendingRequests],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [...server.pendingFileEditApprovals],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  };
}

/** Rows as the Focused view serves them, their tool calls cut to copies. */
function focusedRows(messages: ReadonlyArray<ChatRow>): ChatRow[] {
  return messages.map((message) =>
    message.role === "assistant"
      ? {
          ...message,
          blocks: message.blocks.map((block) =>
            block.type === "tool_call" ? toolCallCopy(block) : block,
          ),
        }
      : message,
  );
}

/**
 * {@link snapshotOf} as the Focused view's index serves it: the rows and
 * events cut to what that view draws.
 */
export function focusedSnapshotOf(
  server: ChatServer,
): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  const { chat: record, ...live } = snapshotOf(server).snapshot;
  const base = snapshot({
    rowCount: server.messages.length,
    tailFromOrdinal: 0,
    tailMessages: [],
  });
  return {
    ...base,
    epicId: CALL.epicId,
    chatId: server.chatId,
    snapshot: {
      ...base.snapshot,
      chat: {
        ...base.snapshot.chat,
        id: server.chatId,
        userId: USER_ID,
        hostId: HOST_ID,
        settings: record.settings,
      },
      access: live.access,
      queue: live.queue,
      runStatus: live.runStatus,
      activeTurn: live.activeTurn,
      pendingApprovals: live.pendingApprovals,
      pendingFileEditApprovals: live.pendingFileEditApprovals,
      pendingInterviews: live.pendingInterviews,
      pendingRequests: live.pendingRequests,
      turnInProgress: live.turnInProgress,
      focusedIndex: { ruleVersion: BOTS_VIEW_RULE_VERSION },
      tail: {
        fromOrdinal: 0,
        messages: focusedRows(server.messages),
        events: server.events.flatMap((event) => focusedEventCopy(event) ?? []),
      },
    },
  };
}

function sendSnapshot(
  server: ChatServer,
  callbacks: ChatStreamCallbacks,
): void {
  if (server.focused) callbacks.onWindowedSnapshot(focusedSnapshotOf(server));
  else callbacks.onSnapshot(snapshotOf(server));
}

export function publish(server: ChatServer): void {
  act(() => sendSnapshot(server, callbacksOf(server)));
}

export function openChat(server: ChatServer): void {
  act(() => callbacksOf(server).onConnectionStatus("open", null, null, null));
  publish(server);
}

/**
 * The chat opened as a host serves a long one: only its newest rows, out of
 * `rowCount`.
 */
export function openWindowed(
  server: ChatServer,
  tail: ReadonlyArray<ChatRow>,
  rowCount: number,
): void {
  const base = snapshot({
    rowCount,
    tailFromOrdinal: rowCount - tail.length,
    tailMessages: server.focused ? focusedRows(tail) : [...tail],
  });
  act(() => {
    callbacksOf(server).onConnectionStatus("open", null, null, null);
    callbacksOf(server).onWindowedSnapshot({
      ...base,
      epicId: CALL.epicId,
      chatId: server.chatId,
      snapshot: {
        ...base.snapshot,
        chat: {
          ...base.snapshot.chat,
          id: server.chatId,
          userId: USER_ID,
          hostId: HOST_ID,
          settings: server.settings,
        },
        access: { role: "owner", ownerUserId: USER_ID, canAct: true },
        ...(server.focused
          ? { focusedIndex: { ruleVersion: BOTS_VIEW_RULE_VERSION } }
          : {}),
      },
    });
  });
}

/** Answers the chat's last ask for rows with the one row before its tail. */
export function answerRange(server: ChatServer, row: ChatRow): void {
  const request = server.rangeRequests.at(-1);
  if (request === undefined) throw new Error("the chat asked for no rows");
  act(() =>
    callbacksOf(server).onRange({
      kind: "range",
      hasBinaryPayload: false,
      epicId: CALL.epicId,
      chatId: server.chatId,
      range: {
        requestId: request.requestId,
        epoch: 1,
        fromOrdinal: 0,
        rowIds: ["row-0"],
        messages: [row],
        events: [],
        rowContext: {},
        reachedStart: true,
        reachedEnd: false,
      },
    }),
  );
}

/** The chat's stream closes, and it can never be read again. */
export function closeForGood(server: ChatServer): void {
  act(() =>
    callbacksOf(server).onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "CHAT_INVALID",
          reason: "The chat could not be read.",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      null,
      null,
    ),
  );
}

export function disconnect(server: ChatServer): void {
  act(() =>
    callbacksOf(server).onConnectionStatus("reconnecting", null, null, null),
  );
}

export function runningTurn(
  turnId: string,
  userMessageId: string,
): ChatActiveTurn {
  return {
    agentMode: "regular",
    sameTurnSteeringSupported: true,
    turnId,
    status: "running",
    harnessId: SETTINGS.harnessId,
    model: SETTINGS.model,
    profileId: null,
    userMessageId,
    startedAt: 1,
    updatedAt: 1,
    reasoningEffort: SETTINGS.reasoningEffort,
    serviceTier: SETTINGS.serviceTier,
  };
}

const TOOL = "mcp__traycer_a2a__traycer_send_message";

/** The events of one stamped send, completed or refused. */
export function sendEvents(
  send: {
    readonly blockId: string;
    readonly parentBlockId: string | null;
    readonly text: string;
    readonly receiverAgentId: string;
  },
  outcome: "reached" | "refused",
): ReadonlyArray<RuntimeEvent> {
  const { blockId, parentBlockId, text, receiverAgentId } = send;
  const agentMessageSend = {
    receiverAgentId,
    message: text,
    responseId: null,
    expectReply: false,
  };
  const call = { blockId, parentBlockId, toolName: TOOL, agentMessageSend };
  return [
    {
      ...call,
      type: "tool_call.started",
      timestamp: 2,
      input: { receiverAgentId, message: text },
    },
    outcome === "reached"
      ? {
          ...call,
          type: "tool_call.completed",
          timestamp: 3,
          imageResults: [],
        }
      : {
          ...call,
          type: "tool_call.errored",
          timestamp: 3,
          error: "Refused",
          terminationReason: "error",
        },
  ];
}

/** The blocks of one stamped send, completed or refused. */
export function sendBlocks(
  blockId: string,
  text: string,
  receiverAgentId: string,
  outcome: "reached" | "refused",
): AssistantRow["blocks"] {
  return sendEvents(
    { blockId, parentBlockId: null, text, receiverAgentId },
    outcome,
  ).reduce<AssistantRow["blocks"]>(accumulateEvent, []);
}

export function toPerson(
  blockId: string,
  text: string,
): AssistantRow["blocks"] {
  return sendBlocks(blockId, text, COURIER_PERSON_RECIPIENT, "reached");
}

export function assistantRow(
  turnId: string,
  blocks: AssistantRow["blocks"],
): AssistantRow {
  return {
    role: "assistant",
    messageId: `message-${turnId}`,
    startedAt: 1,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks,
    timestamp: 6,
    turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

/** The bot says `text` to the person in a finished row of its own. */
export function botSays(server: ChatServer, id: string, text: string): void {
  server.messages = [
    ...server.messages,
    assistantRow(id, toPerson(`block-${id}`, text)),
  ];
  publish(server);
}

export function userRow(frame: SendFrame): ChatRow {
  return userMessage(frame.messageId, 2);
}

/** The host starts the turn of a sent message: its row, then the turn. */
export function startTurn(
  server: ChatServer,
  turnId: string,
  frame: SendFrame,
): void {
  server.messages = [...server.messages, userRow(frame)];
  server.activeTurn = runningTurn(turnId, frame.messageId);
  publish(server);
}

/** The host steers a sent message into the turn that runs. */
export function steerIn(server: ChatServer, frame: SendFrame): void {
  server.messages = [...server.messages, userRow(frame)];
  publish(server);
}

export type TurnEnd = "completed" | "failed" | "stopped" | "handed on";

const END_EVENTS: Readonly<
  Record<TurnEnd, Pick<Snapshot["chat"]["events"][number], "type" | "severity">>
> = {
  completed: { type: "turn.completed", severity: "info" },
  failed: { type: "turn.interrupted", severity: "error" },
  stopped: { type: "turn.stopped", severity: "info" },
  "handed on": { type: "turn.interrupted", severity: "info" },
};

/**
 * The host's event for the end of the turn `userMessageId` started, as one
 * that ends while the stream is down: only a later snapshot carries it.
 */
export function recordTurnEnd(
  server: ChatServer,
  turnId: string,
  userMessageId: string,
  end: TurnEnd,
): void {
  server.events = [
    ...server.events,
    {
      eventId: `event-${turnId}-${end}`,
      ...END_EVENTS[end],
      timestamp: 4,
      clientActionId: null,
      actor: null,
      message: null,
      turnId,
      messageId: userMessageId,
      queueItemId: null,
      approvalId: null,
      blockId: null,
      metadata: null,
    },
  ];
}

export function endTurn(
  server: ChatServer,
  turnId: string,
  userMessageId: string,
  end: TurnEnd,
): void {
  recordTurnEnd(server, turnId, userMessageId, end);
  const [ended] = server.events.slice(-1);
  // A connected chat is sent the whole event ahead of the rows: the Focused
  // view's snapshot holds a cut copy that no longer says a turn failed.
  act(() =>
    callbacksOf(server).onEventAppended({
      kind: "eventAppended",
      hasBinaryPayload: false,
      epicId: CALL.epicId,
      chatId: server.chatId,
      event: ended,
    }),
  );
  server.activeTurn = null;
  publish(server);
}

export function sentMessages(server: ChatServer): ReadonlyArray<SendFrame> {
  return server.frames.filter(
    (frame): frame is SendFrame => frame.kind === "send",
  );
}

export function sentTexts(server: ChatServer): ReadonlyArray<string> {
  return sentMessages(server).map((frame) =>
    composerDisplayPlainText(frame.content),
  );
}

/** The host takes the send: it is in the transcript from now on. */
export function acceptSend(server: ChatServer, frame: SendFrame): void {
  act(() =>
    callbacksOf(server).onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: CALL.epicId,
      chatId: server.chatId,
      clientActionId: frame.clientActionId,
      action: "send",
      status: "accepted",
      reason: null,
      code: null,
      backgroundStopTaskIds: [],
      token: null,
    }),
  );
}

export function rejectSend(server: ChatServer, frame: SendFrame): void {
  act(() =>
    callbacksOf(server).onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: CALL.epicId,
      chatId: server.chatId,
      clientActionId: frame.clientActionId,
      action: "send",
      status: "rejected",
      reason: "Refused",
      code: "REFUSED",
      backgroundStopTaskIds: [],
      token: null,
    }),
  );
}

export function cardActions(
  server: ChatServer,
): ReadonlyArray<ChatSubscribeClientFrame> {
  return server.frames.filter((frame) => frame.kind !== "send");
}

export function answerCardAction(
  server: ChatServer,
  status: "accepted" | "rejected",
): void {
  const frame = cardActions(server).at(-1);
  if (frame === undefined || !("clientActionId" in frame)) {
    throw new Error("the chat sent no card action");
  }
  act(() =>
    callbacksOf(server).onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: CALL.epicId,
      chatId: server.chatId,
      clientActionId: frame.clientActionId,
      action: frame.kind,
      status,
      reason: status === "accepted" ? null : "Refused",
      code: status === "accepted" ? null : "REFUSED",
      backgroundStopTaskIds: [],
      token: null,
    }),
  );
}

/** The stream a chat session subscribes to: `chat(chatId)` is its host. */
export function chatStreamClient(
  _epicId: string,
  chatId: string,
  callbacks: ChatStreamCallbacks,
): ChatStreamClientHandle {
  const server = chat(chatId);
  server.callbacks = callbacks;
  if (server.autoOpen) {
    setTimeout(() => {
      callbacks.onConnectionStatus("open", null, null, null);
      sendSnapshot(server, callbacks);
    }, 0);
  }
  const client: ChatStreamClientHandle = {
    sendAction: (frame) => {
      // Whether someone is looking at the chat: no suite here is about it.
      if (frame.kind === "attention") return;
      if (frame.kind === "send") order.push("send");
      server.frames.push(frame);
    },
    sameTurnSteeringProtocolSupported: () => true,
    spokenSendProtocolSupported: () => server.spokenSendSupported,
    requestsProtocolSupported: () => server.requestsSupported,
    queuedWorktreeIntentProtocolSupported: () => true,
    accessPublicationProtocolSupported: () => true,
    focusedIndexProtocolSupported: () => server.focused,
    draftBlobBridgeSupported: () => true,
    requestTranscriptRange: (request) => {
      server.rangeRequests.push(request);
    },
    requestResnapshot: () => undefined,
    heldRecordsLine: () => null,
    close: () => undefined,
  };
  return client;
}

/* ---- The sign-in and the voice routes ---------------------------------- */

const VALIDATION_URL = "http://localhost:5005/api/v3/user/negotiated";
/** The user each bearer belongs to, for the identity route. */
const USER_OF_TOKEN: Readonly<Record<string, string>> = {
  "user-1-token": "user-1",
  "user-1-rotated": "user-1",
  "user-2-token": "user-2",
};

function identityFetch(input: unknown, init: RequestInit): Promise<Response> {
  const bearer = new Headers(init.headers)
    .get("Authorization")
    ?.replace("Bearer ", "");
  const userId = bearer === undefined ? undefined : USER_OF_TOKEN[bearer];
  if (String(input) !== VALIDATION_URL || userId === undefined) {
    return Promise.resolve(new Response(null, { status: 500 }));
  }
  const fixture = createAuthenticatedUserFixture(undefined);
  return Promise.resolve(
    new Response(
      JSON.stringify({
        ...fixture,
        user: { ...fixture.user, id: userId },
        userSubscription: { ...fixture.userSubscription, userID: userId },
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "x-traycer-user-record-version": "2.0",
        },
      },
    ),
  );
}

export function okMint(id: string): VoiceSessionMintFetchResult {
  return mintExpiringIn(id, 7_200_000);
}

function mintExpiringIn(id: string, ms: number): VoiceSessionMintFetchResult {
  return {
    kind: "ok",
    session: {
      voiceSessionId: id,
      answerSdp: "answer",
      expiresAt: Date.now() + ms,
      acknowledgementLines: [...LINES],
      voiceSelection: { kind: "absent" },
    },
  };
}

export interface CallWorld {
  readonly runner: MockRunnerHost;
  readonly auth: AuthService;
  readonly mint: Mock<MockRunnerHost["mintVoiceSession"]>;
  readonly endRoute: Mock<MockRunnerHost["endVoiceSession"]>;
  readonly availability: Mock<MockRunnerHost["getVoiceAvailability"]>;
  /** The answer route; it does not answer until a test says what it returns. */
  readonly answer: Mock<MockRunnerHost["answerVoiceCard"]>;
  /** The cache the controller reads, for a surface drawn beside it. */
  readonly queryClient: QueryClient;
}

let current: CallWorld | null = null;
let restoreTimers = (): void => undefined;

/**
 * A browser's timers answer with a number, which is all the speech scheduler
 * cancels; the fake ones here answer with an object, so none of its timers
 * would ever be cancelled.
 */
function numberTimers(): void {
  const faked = window.setTimeout;
  const numbered = (run: () => void, ms: number): number =>
    Number(faked(run, ms));
  Object.defineProperty(window, "setTimeout", {
    configurable: true,
    writable: true,
    value: numbered,
  });
  restoreTimers = () => {
    Object.defineProperty(window, "setTimeout", {
      configurable: true,
      writable: true,
      value: faked,
    });
  };
}

export function world(): CallWorld {
  if (current === null) throw new Error("setUpCall did not run");
  return current;
}

export async function signInAs(userId: string, token: string): Promise<void> {
  await world().runner.tokenStore.signIn(
    { token, refreshToken: `${token}-refresh` },
    { id: userId, email: `${userId}@example.com`, name: userId },
  );
  await world().auth.start();
}

/** Signs the window in and mounts the controller, on fake timers. */
export async function setUpCall(): Promise<void> {
  vi.useFakeTimers();
  numberTimers();
  chats.clear();
  fake.engines.length = 0;
  fake.audios.length = 0;
  fake.peer = null;
  fake.focused = false;
  fake.level = null;
  fake.watched = null;
  fake.watchesMicrophone = false;
  fake.order.length = 0;
  track.enabled = true;
  track.stop.mockReset();
  track.stop.mockImplementation(() => {
    order.push("mic.stop");
  });
  useAuthStore.getState().setSignedOut();
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
  vi.stubGlobal("fetch", identityFetch);
  vi.stubGlobal(
    "Audio",
    class {
      autoplay = false;
      muted = false;
      paused = false;
      srcObject: unknown = null;
      constructor() {
        fake.audios.push(this);
      }
      play = () => {
        this.paused = false;
        return Promise.resolve();
      };
      pause = () => {
        this.paused = true;
      };
    },
  );
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: () => Promise.resolve(stream) },
  });

  const runner = new MockRunnerHost({
    signInUrl: "https://auth.example.com/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const auth = new AuthService({ runnerHost: runner });
  const mint = vi
    .spyOn(runner, "mintVoiceSession")
    .mockImplementation(() => Promise.resolve(okMint("vs1")));
  const endRoute = vi
    .spyOn(runner, "endVoiceSession")
    .mockImplementation(() => {
      order.push("end-route");
      return Promise.resolve({ kind: "ok", closedAt: 1 });
    });
  const availability = vi
    .spyOn(runner, "getVoiceAvailability")
    .mockImplementation(() =>
      Promise.resolve({ kind: "ok", available: true, voiceSelection: null }),
    );
  const answer = vi
    .spyOn(runner, "answerVoiceCard")
    .mockImplementation(() => Promise.resolve({ kind: "unavailable" }));
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
    },
  });
  current = {
    runner,
    auth,
    mint,
    endRoute,
    availability,
    answer,
    queryClient,
  };

  const entry = chatHostEntry("this computer", HOST_ID, true);
  publishChatHostLease(entry, true);
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    findHostById: () => null,
    invalidator: { invalidateHostScope: () => undefined },
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {},
    }),
  });
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "user-1-token",
      identity: {
        userId: USER_ID,
        username: USER_ID,
        providerHandle: null,
      },
    }),
  );
  fake.auth = auth;
  fake.client = client;
  fake.directory = directoryOf(entry);
  __setChatStreamClientFactoryForTests(chatStreamClient);

  await signInAs(USER_ID, "user-1-token");
  expect(useAuthStore.getState().profile?.userId).toBe(USER_ID);

  render(
    <RunnerHostProvider runnerHost={runner}>
      <QueryClientProvider client={queryClient}>
        <CallController />
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
  await settle();
  expect(useVoiceSessionStore.getState().availability).toBe("live");
}

export function tearDownCall(): void {
  cleanup();
  disposeAllChatSessions();
  __resetChatOpenExpectationsForTests();
  __setChatStreamClientFactoryForTests(null);
  useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
  world().auth.dispose();
  current = null;
  useAuthStore.getState().setSignedOut();
  restoreTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

/* ---- Driving the call -------------------------------------------------- */

export async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Runs what is due now and lets the promise chains behind it finish. */
export async function settle(): Promise<void> {
  await advance(0);
}

/** Past the longest hold the scheduler puts on the next line. */
export async function untilQuiet(): Promise<void> {
  await advance(OUTPUT_HANGOVER_WITHOUT_LEVEL_MS);
}

export function driver() {
  const found = useVoiceSessionStore.getState().driver;
  if (found === null) throw new Error("the controller mounted no driver");
  return found;
}

export async function dial(target: CallTarget): Promise<void> {
  act(() => driver().start(target, BOT_NAME));
  await settle();
}

/** Dials, and waits until the voice can be handed a text. */
export async function dialLive(target: CallTarget): Promise<void> {
  await dial(target);
  expect(useVoiceSessionStore.getState().phase).toBe("live");
  await advance(FIRST_HAND_OVER_DELAY_MS);
}

/** {@link dialLive}, on a session that expires `ms` from now. */
export async function dialLiveExpiringIn(
  target: CallTarget,
  ms: number,
): Promise<void> {
  nextSessionExpiresIn(FIRST_HAND_OVER_DELAY_MS + ms);
  await dialLive(target);
}

/** The session minted next expires `ms` after it is minted. */
export function nextSessionExpiresIn(ms: number): void {
  world().mint.mockImplementationOnce(() =>
    Promise.resolve(mintExpiringIn("vs-expiring", ms)),
  );
}

export async function endCall(): Promise<void> {
  act(() => driver().end("ended"));
  await settle();
}

export function engine(): FakeEngine {
  const found = fake.engines.at(-1);
  if (found === undefined) throw new Error("no engine was created");
  return found;
}

export function events(): VoiceEngineEvents {
  const found = engine().events;
  if (found === null) throw new Error("the engine was never connected");
  return found;
}

/** Where the current session's clock stands. */
export function sessionNow(): number {
  return Date.now() - engine().clockFrom;
}

/** The person says `deltas`; nothing closes the utterance yet. */
export function speak(...deltas: ReadonlyArray<string>): void {
  act(() => {
    for (const delta of deltas) {
      events().onInputTranscriptDelta(delta, sessionNow());
    }
  });
}

export function voiceSays(words: string): void {
  act(() => events().onOutputTranscriptDelta(words, null, sessionNow()));
}

/** The wait for the last word of what the voice acknowledged is over. */
export async function utteranceCloses(): Promise<void> {
  await advance(LATE_WORD_WAIT_MS);
}

/**
 * The person says `deltas` and the voice acknowledges them: one utterance,
 * closed once the wait for its last word is over.
 */
export async function say(...deltas: ReadonlyArray<string>): Promise<void> {
  speak(...deltas);
  voiceSays("Okay.");
  await utteranceCloses();
}

export function appendedTexts(): ReadonlyArray<string> {
  return engine().appendCommentary.mock.calls.map(([text]) => text);
}

/** The vendor refuses the line the current engine was given last. */
export function refuseLastLine(): void {
  const last = engine().appendCommentary.mock.results.at(-1);
  if (last?.type !== "return") throw new Error("no line was handed over");
  const appendId = last.value;
  act(() => events().onAppendRefused(appendId));
}

/**
 * The voice's sound is up and a trusted level detector watches it: the voice
 * counts as quiet soon after its last words, not seconds after.
 */
export function hearVoiceWithLevelDetection(): void {
  act(() => {
    if (fake.watched !== engine()) {
      const onRemoteAudio = engine().onRemoteAudio;
      if (onRemoteAudio === null) throw new Error("the engine never connected");
      onRemoteAudio({});
      fake.watched = engine();
    }
    if (fake.level === null) throw new Error("no level watch was started");
    fake.level.healthy(true);
  });
}

/** The watch on the voice's sound can no longer be trusted. */
export function loseVoiceLevelDetection(): void {
  const level = fake.level;
  if (level === null) throw new Error("no level watch was started");
  act(() => level.healthy(false));
}

/** The voice's sound crosses the speaking threshold, or falls under it. */
export function remoteSpeaking(speaking: boolean): void {
  const level = fake.level;
  if (level === null) throw new Error("no level watch was started");
  act(() => level.speaking(speaking));
}

/** The sound the probe's voice usually took for a letter of what it said. */
const USUAL_SOUND_MS_PER_LETTER = 67.5;

/** The time the voice takes to say `line` to its end. */
export function readingMs(line: string): number {
  return Math.max(
    estimateSpeechMs(line),
    spokenLength(line, line).letters * USUAL_SOUND_MS_PER_LETTER +
      SPEAKING_HANGOVER_MS,
  );
}

/**
 * The voice says `line` aloud to its end: it sounds for as long as a line of
 * that length takes, and its words come as the sound begins.
 */
export async function voiceReads(line: string): Promise<void> {
  hearVoiceWithLevelDetection();
  remoteSpeaking(true);
  act(() => events().onOutputTranscriptDelta(line, null, sessionNow()));
  await advance(readingMs(line));
  remoteSpeaking(false);
}

export function voiceIsAudible(): boolean {
  const audio = fake.audios.at(-1);
  if (audio === undefined) throw new Error("the voice's sound never came up");
  return !audio.muted;
}

/** Settles on the store's first change that `matches`. */
function callReaches(
  matches: (state: VoiceSessionState) => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    const stop = useVoiceSessionStore.subscribe((state) => {
      if (!matches(state)) return;
      stop();
      resolve();
    });
  });
}

/**
 * The engine's session closes with time left, so the call moves to a new one.
 * Resolves once that one can be handed a text, or once the call is over.
 */
export async function renew(): Promise<void> {
  const generation = useVoiceSessionStore.getState().engineGeneration;
  const settled = callReaches(
    (state) =>
      state.phase === "idle" ||
      (state.phase === "live" && state.engineGeneration > generation),
  );
  await act(async () => {
    events().onClosed("vendor");
    await settled;
  });
  await advance(FIRST_HAND_OVER_DELAY_MS);
}

export function phase(): string {
  return useVoiceSessionStore.getState().phase;
}

/** What was said to the voice, once the scheduler has had its quiet moment. */
export async function spoken(): Promise<ReadonlyArray<string>> {
  await untilQuiet();
  return appendedTexts();
}

/** The voice reads each line it was given, so the next one can follow. */
export async function readAll(): Promise<void> {
  for (let read = 0; ; read += 1) {
    await untilQuiet();
    const next = appendedTexts().at(read);
    if (next === undefined) return;
    voiceSays(next.endsWith(".") ? next : `${next}.`);
  }
}
