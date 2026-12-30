import type {
  ReadTurnFrame,
  ReleaseTurnFrame,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  IMMEDIATE_STREAM_FLUSH_COORDINATOR,
  type StreamFlushCoordinator,
} from "@/stores/chats/stream-flush-coordinator";
import { TRANSCRIPT_WINDOW_MAX_BYTES } from "@/stores/chats/transcript-window";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";

export const EPIC_ID = "epic-w";
export const CHAT_ID = "chat-w";
export const OWNER_ID = "owner-1";

export const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

export function userMessage(messageId: string, timestamp: number): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp,
    sessionAnchor: null,
  };
}

/**
 * One row larger than the whole window budget.
 *
 * A legal response: the host's range read always serves the FIRST requested row
 * whatever it costs (`read-range.ts`), so a single oversized row is exactly how
 * a window ends up over budget with nothing else to blame.
 */
export function oversizedMessage(
  messageId: string,
  timestamp: number,
): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "x".repeat(TRANSCRIPT_WINDOW_MAX_BYTES + 1),
              },
            ],
          },
        ],
      },
      browserAnnotations: [],
    },
    timestamp,
    sessionAnchor: null,
  };
}

export function assistantMessage(
  messageId: string,
  timestamp: number,
): OpenMessage {
  return {
    role: "assistant",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude-sonnet-4",
      displayName: "Claude Sonnet 4",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [],
    startedAt: timestamp,
    timestamp,
    turnId: "turn-1",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

export type AssistantBlocks = Extract<
  OpenMessage,
  { role: "assistant" }
>["blocks"];

export function assistantWithBlocks(
  messageId: string,
  timestamp: number,
  turnId: string,
  blocks: AssistantBlocks,
): OpenMessage {
  const base = assistantMessage(messageId, timestamp);
  return base.role === "assistant" ? { ...base, turnId, blocks } : base;
}

export function runningTurn(
  turnId: string,
): Parameters<ChatStreamCallbacks["onTurnStateChanged"]>[0]["activeTurn"] {
  return {
    agentMode: "regular",
    sameTurnSteeringSupported: false,
    turnId,
    status: "running",
    harnessId: "codex",
    model: "gpt-5.4",
    profileId: null,
    userMessageId: "m-1",
    startedAt: 3,
    updatedAt: 3,
    reasoningEffort: null,
    serviceTier: null,
  };
}

export function raiseActiveTurn(
  callbacks: ChatStreamCallbacks,
  turnId: string,
): void {
  callbacks.onTurnStateChanged({
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    runStatus: "running",
    activeTurn: runningTurn(turnId),
  });
}

export function completeActiveTurn(callbacks: ChatStreamCallbacks): void {
  callbacks.onTurnStateChanged({
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    runStatus: "idle",
    activeTurn: null,
  });
}

export function blockOf(
  message: OpenMessage | undefined,
  blockId: string,
): AssistantBlocks[number] | undefined {
  if (message === undefined || message.role !== "assistant") return undefined;
  return message.blocks.find((block) => block.blockId === blockId);
}

export type InterviewBlock = Extract<
  AssistantBlocks[number],
  { type: "interview" }
>;

export const waitingInterview: InterviewBlock = {
  type: "interview",
  blockId: "served-interview-block",
  status: "streaming",
  timestamp: 5,
  toolName: "AskUserQuestion",
  title: null,
  description: null,
  questions: [
    {
      questionId: null,
      question: "Which database?",
      header: null,
      options: [],
      multiSelect: false,
      allowsCustomAnswer: null,
    },
  ],
  answers: [],
  error: null,
  metadata: null,
  outcome: null,
  draftAnswers: [],
  settlement: null,
  diagnostics: [],
  delivery: null,
  settlementExtensions: {},
};

export interface WindowedHarness {
  readonly handle: ChatSessionStoreHandle;
  writable: boolean;
  readonly turnRequests: (ReadTurnFrame | ReleaseTurnFrame)[];
  readonly rangeRequests: ChatLoadRangeRequest[];
  readonly resnapshotCount: () => number;
  readonly freshSubscriptions: () => number;
  callbacks(): ChatStreamCallbacks;
  /**
   * The id a `range` frame must carry to be seated.
   *
   * The store discards a response that does not answer its outstanding
   * request, so a fixture inventing an id would be testing the discard path
   * rather than the seat path. Throws when nothing is outstanding, because
   * that is a frame the host has no reason to send.
   */
  lastRangeRequestId(): string;
  /**
   * How many times the store asked the app to refetch `providers.list`.
   *
   * The re-auth banner's only trigger on a snapshot path, and on this line it
   * can no longer be read out of the published records.
   */
  providerAuthNudgeCount(): number;
}

export function createWindowedHarness(): WindowedHarness {
  return createHarnessWith(IMMEDIATE_STREAM_FLUSH_COORDINATOR);
}

export function createHarnessWith(
  streamFlushCoordinator: StreamFlushCoordinator,
): WindowedHarness {
  const turnRequests: (ReadTurnFrame | ReleaseTurnFrame)[] = [];
  const rangeRequests: ChatLoadRangeRequest[] = [];
  let resnapshots = 0;
  let freshSubscriptions = 0;
  let providerAuthNudges = 0;
  let callbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-a",
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: OWNER_ID,
    onAuthError: null,
    onProviderAuthError: () => {
      providerAuthNudges += 1;
    },
    wakeTransport: null,
    streamFlushCoordinator,
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      callbacks = nextCallbacks;
      return {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTurn: (frame) => {
          turnRequests.push(frame);
          return harness.writable;
        },
        requestTranscriptRange: (request) => {
          rangeRequests.push(request);
        },
        rejectRecordStream: () => {
          freshSubscriptions++;
        },
        requestResnapshot: () => {
          resnapshots += 1;
        },
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  const harness: WindowedHarness = {
    writable: true,
    handle,
    rangeRequests,
    turnRequests,
    resnapshotCount: () => resnapshots,
    freshSubscriptions: () => freshSubscriptions,
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
    lastRangeRequestId: () => {
      const last = rangeRequests.at(-1);
      if (last === undefined) throw new Error("Expected an outstanding range");
      return last.requestId;
    },
    providerAuthNudgeCount: () => providerAuthNudges,
  };
  return harness;
}

export type WindowedSnapshotFrame = Parameters<
  ChatStreamCallbacks["onWindowedSnapshot"]
>[0];

export function windowedSnapshot(input: {
  readonly epoch: number;
  readonly rowCount: number;
  readonly tailFromOrdinal: number;
  readonly tailMessages: readonly OpenMessage[];
  readonly accumulatedFileChangeCount: number;
  /**
   * Defaults to `null` - "the host holds no index for this subscriber and is
   * rebuilding one", which resets the summary generation. Pass a live revision
   * for an AUX-ONLY re-broadcast, the case that carries no chunks and so must
   * leave a generation mid-assembly alone.
   */
  readonly indexRevision?: number | null;
}): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat: {
        id: CHAT_ID,
        parentId: null,
        userId: OWNER_ID,
        hostId: "host-a",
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
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: input.accumulatedFileChangeCount,
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      transcriptEpoch: input.epoch,
      rowCount: input.rowCount,
      indexRevision: input.indexRevision ?? null,
      tail: {
        fromOrdinal: input.tailFromOrdinal,
        messages: [...input.tailMessages],
        events: [],
      },
      derived: {
        latestAssistantUsage: null,
        pinnedTodo: null,
        pinnedTaskTodoItems: [],
        latestForkableAssistantMessageId: "assistant-9",
        restorableSetupInterruption: null,
        interviewAnswerability: [],
        latestAssistantAuthFailureTurnKey: null,
        setupCardWindows: [],
      },
    },
  };
}
