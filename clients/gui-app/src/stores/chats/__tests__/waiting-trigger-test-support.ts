import type { WaitingTriggerStatus } from "../waiting-triggers";
import type { DeferredTriggerProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { toolCallBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatTranscriptDerived } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type {
  ChatAccessVerdict,
  ChatRoleFact,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
  type ChatStreamClientHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

export const HOST_ID = "host-a";
export const EPIC_ID = "epic-waiting";
export const CHAT_ID = "chat-waiting";
export const OWNER_ID = "owner-waiting";
/** The bot tile's own surface. Any other id is a surface that only attends. */
export const SURFACE = "tile-surface";

export const OWNER_ACCESS = { role: "owner", canAct: true } as const;
export const VIEWER_ACCESS = { role: "viewer", canAct: false } as const;

/** What the bot tile registers when it is this chat's editor. */
export const EDITOR = {
  hostId: HOST_ID,
  epicId: EPIC_ID,
  chatId: CHAT_ID,
  ownerUserId: OWNER_ID,
} as const;

export const WAITING_STAMP: DeferredTriggerProposalStamp = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal"] },
  reason: "Find fatal checkout errors.",
  state: "waiting",
};

export const RESOLVE_FRAME = {
  kind: "resolveWaitingTriggers",
  hasBinaryPayload: false,
  epicId: EPIC_ID,
  chatId: CHAT_ID,
} as const;

export type SentFrame = Parameters<ChatStreamClientHandle["sendAction"]>[0];

export interface WaitingSession {
  readonly handle: ChatSessionStoreHandle;
  /** Every frame the store put on the wire, `attention` included. */
  readonly sent: SentFrame[];
  callbacks(): ChatStreamCallbacks;
  nextRequest(): Promise<void>;
}

export interface Capabilities {
  readonly requests: boolean;
  readonly deferred: boolean;
}

export const FULL_LINE: Capabilities = { requests: true, deferred: true };

const opened: WaitingSession[] = [];

/** Disposes every session a test opened; call it after React has unmounted. */
export function disposeOpened(): void {
  for (const session of opened.splice(0)) session.handle.dispose();
}

/** Disposes one session now, so the end-of-test sweep does not repeat it. */
export function disposeNow(session: WaitingSession): void {
  const at = opened.indexOf(session);
  if (at >= 0) opened.splice(at, 1);
  session.handle.dispose();
}

/** A real chat store on a stream double that records what it is sent. */
export function openWaitingSession(capabilities: Capabilities): WaitingSession {
  const sent: SentFrame[] = [];
  let requested: (() => void) | undefined;
  let callbacks: ChatStreamCallbacks | null = null;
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
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      callbacks = nextCallbacks;
      return {
        sendAction: (frame) => {
          sent.push(frame);
          if (frame.kind === "resolveWaitingTriggers") {
            requested?.();
            requested = undefined;
          }
        },
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        requestsProtocolSupported: () => capabilities.requests,
        deferredTriggerProtocolSupported: () => capabilities.deferred,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  const session: WaitingSession = {
    handle,
    sent,
    nextRequest: () =>
      new Promise<void>((resolve) => {
        requested = resolve;
      }),
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
  };
  opened.push(session);
  return session;
}

export function waitingTriggersOf(session: WaitingSession) {
  const waiting = session.handle.waitingTriggers;
  if (waiting === undefined) throw new Error("Expected waitingTriggers");
  return waiting;
}

/**
 * Resolves after every microtask queued before the call has run, which is
 * where the store schedules its coalesced request.
 */
export function settle(): Promise<void> {
  return new Promise<void>((resolve) => {
    queueMicrotask(resolve);
  });
}

export function resolveFrames(session: WaitingSession): SentFrame[] {
  return session.sent.filter((f) => f.kind === "resolveWaitingTriggers");
}

export type Dismissal = Extract<SentFrame, { kind: "dismissWaitingTrigger" }>;

export function dismissFrames(session: WaitingSession): Dismissal[] {
  return session.sent.filter(
    (f): f is Dismissal => f.kind === "dismissWaitingTrigger",
  );
}

export const NOT_OWNER: ChatAccessVerdict = {
  kind: "refused",
  code: "not-owner",
};
export const ALLOWED: ChatAccessVerdict = { kind: "allowed" };

export interface SnapshotShape {
  readonly indexRevision: number | null;
  readonly chatRole: ChatRoleFact;
  readonly accessVerdict: ChatAccessVerdict | null;
  readonly access: typeof OWNER_ACCESS | typeof VIEWER_ACCESS;
  readonly chatHostId: string;
  readonly chatUserId: string;
  readonly ownerUserId: string;
  readonly messages: ReadonlyArray<Message>;
}

/** A snapshot this store accepts: chat and access name the store's own ids. */
export const ACCEPTED: SnapshotShape = {
  indexRevision: null,
  access: OWNER_ACCESS,
  chatRole: { kind: "bot" },
  accessVerdict: ALLOWED,
  chatHostId: HOST_ID,
  chatUserId: OWNER_ID,
  ownerUserId: OWNER_ID,
  messages: [],
};

export const VIEWER: SnapshotShape = {
  ...ACCEPTED,
  access: VIEWER_ACCESS,
  accessVerdict: NOT_OWNER,
};

const DERIVED: ChatTranscriptDerived = {
  latestAssistantUsage: null,
  pinnedTodo: null,
  pinnedTaskTodoItems: [],
  latestForkableAssistantMessageId: null,
  restorableSetupInterruption: null,
  interviewAnswerability: [],
  latestAssistantAuthFailureTurnKey: null,
  setupCardWindows: [],
};

/** Delivers one windowed snapshot on the connection as it stands. */
export function snapshot(session: WaitingSession, shape: SnapshotShape): void {
  session.callbacks().onWindowedSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat: {
        id: CHAT_ID,
        parentId: null,
        userId: shape.chatUserId,
        hostId: shape.chatHostId,
        title: "Chat",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        archivedAt: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        pinnedUserProviderHandle: null,
      },
      ...(shape.accessVerdict === null
        ? {}
        : {
            chatRole: shape.chatRole,
            accessVerdict: shape.accessVerdict,
            publication: { kind: "published" as const },
          }),
      access: { ...shape.access, ownerUserId: shape.ownerUserId },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      sendWouldQueue: undefined,
      turnInProgress: undefined,
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      transcriptEpoch: 4,
      rowCount: shape.messages.length,
      indexRevision: shape.indexRevision,
      tail: { fromOrdinal: 0, messages: [...shape.messages], events: [] },
      derived: DERIVED,
      pendingFallback: undefined,
      pendingReturn: undefined,
      lastFallbackOutcome: undefined,
      messageDelivery: null,
    },
  });
}

/** Opens the connection, then delivers a snapshot. */
export function connect(session: WaitingSession, shape: SnapshotShape): void {
  session.callbacks().onConnectionStatus("open", null, null, null);
  snapshot(session, shape);
}

export function dropConnection(session: WaitingSession): void {
  session.callbacks().onConnectionStatus("reconnecting", null, null, null);
}

export function holdConnection(session: WaitingSession): void {
  session.callbacks().onConnectionStatus("reconnecting", null, null, "held");
}

export function continueConnection(session: WaitingSession): void {
  session.callbacks().onConnectionStatus("open", null, null, "continued");
}

/** The host's later word on what this subscriber may do in the chat. */
export function changeAccess(
  session: WaitingSession,
  accessVerdict: ChatAccessVerdict,
): void {
  changeAccessAs(session, accessVerdict, { kind: "bot" });
}

export function changeAccessAs(
  session: WaitingSession,
  accessVerdict: ChatAccessVerdict,
  chatRole: ChatRoleFact,
): void {
  session.callbacks().onAccessPublicationChanged({
    kind: "accessPublicationChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    chatRole,
    accessVerdict,
    publication: { kind: "published" },
  });
}

export function register(session: WaitingSession): void {
  waitingTriggersOf(session).setEditor(SURFACE, EDITOR);
}

export function attend(session: WaitingSession, surfaceId: string): void {
  session.handle.setSurfaceAttending(surfaceId, true);
}

export function blur(session: WaitingSession, surfaceId: string): void {
  session.handle.setSurfaceAttending(surfaceId, false);
}

/** The assistant row the host writes for a proposal; no stamp is an ordinary block. */
export function rowWith(
  blockId: string,
  stamp: DeferredTriggerProposalStamp | null,
): Message {
  return {
    role: "assistant",
    messageId: `assistant-${blockId}`,
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      toolCallBlockSchema.parse({
        blockId,
        timestamp: 5,
        type: "tool_call",
        status: "completed",
        toolName: "proposal",
        error: null,
        ...(stamp === null ? {} : { deferredTriggerProposal: stamp }),
      }),
    ],
    startedAt: 5,
    timestamp: 10,
    turnId: `turn-${blockId}`,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

/** A running turn, so the host's block deltas have a live row to land on. */
export function startTurn(session: WaitingSession): void {
  session.callbacks().onTurnStateChanged({
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    runStatus: "running",
    activeTurn: {
      agentMode: "regular",
      sameTurnSteeringSupported: false,
      turnId: "turn-1",
      status: "running",
      harnessId: "codex",
      model: "gpt-5-codex",
      profileId: null,
      userMessageId: "message-1",
      startedAt: 3,
      updatedAt: 3,
      reasoningEffort: null,
      serviceTier: null,
    },
  });
}

/** The host's completion of a tool call that saved a proposal. */
export function completeProposal(
  session: WaitingSession,
  blockId: string,
  stamp: DeferredTriggerProposalStamp,
): void {
  const emit = (
    event: Parameters<ChatStreamCallbacks["onBlockDelta"]>[0]["event"],
  ) =>
    session.callbacks().onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      event,
    });
  emit({
    type: "tool_call.started",
    blockId,
    timestamp: 5,
    toolName: "proposal",
    agentMessageSend: null,
  });
  emit({
    type: "tool_call.completed",
    blockId,
    timestamp: 6,
    toolName: "proposal",
    agentMessageSend: null,
    imageResults: [],
    deferredTriggerProposal: stamp,
  });
}

function status(
  session: WaitingSession,
  chatId: string,
  blockId: string,
  value: WaitingTriggerStatus,
): void {
  const callbacks = session.callbacks();
  if (callbacks.onWaitingTriggerStatus === undefined) {
    throw new Error("Expected onWaitingTriggerStatus");
  }
  callbacks.onWaitingTriggerStatus({
    kind: "waitingTriggerStatus",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId,
    blockId,
    status: value,
  });
}

/** The host's private status for a card of this chat. */
export function emitStatus(
  session: WaitingSession,
  blockId: string,
  value: WaitingTriggerStatus,
): void {
  status(session, CHAT_ID, blockId, value);
}

/** The same frame addressed to another chat. */
export function emitStatusForOtherChat(
  session: WaitingSession,
  blockId: string,
): void {
  status(session, "another-chat", blockId, "failed");
}
