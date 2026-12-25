import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";
import {
  openChatRangeResponseSchema,
  openChatTranscriptWindowSchema,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { openAssistantMessageSchema } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  applyInterviewSettlement,
  reconcileInterviewDelivery,
  type InterviewSettlement,
} from "@traycer/protocol/host/agent/gui/interview-settlement";
import { describe, expect, it, vi } from "vitest";
import { BUDGET_PLANE_IDS } from "@traycer-clients/shared/replica-runtime";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useSetupTerminalListRefreshDriver } from "@/hooks/chats/use-setup-terminal-list-refresh-driver";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { toolCallBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  ChatAccumulatedFileChangeSummary,
  ChatLoadRangeRequest,
  InterviewAnswerability,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { createImageResolutionUpdatedFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import { accumulateTurnContent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import {
  assistantRowId,
  assistantSliceRowId,
  projectTranscriptRows,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  buildRowSkeleton,
  transcriptRowBodyDigests,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptRange,
  sliceTranscriptTail,
  TRANSCRIPT_TAIL_MAX_BYTES,
  type TranscriptRangeSlice,
  type TranscriptRecordLookup,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import {
  createChatSessionStore,
  HYDRATION_REQUEST_TIMEOUT_MS,
  MAX_PROVISIONAL_CATCH_UP_ROUNDS,
  STREAM_COMPLETION_TIMEOUT_MS,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { appLogger } from "@/lib/logger";
import { transientLiveAssistantMessageId } from "@/lib/chat/transient-live-assistant-message-id";
import { estimatedTranscriptWindowBytes } from "@/stores/replica-memory/chat-window-budget";
import {
  IMMEDIATE_STREAM_FLUSH_COORDINATOR,
  type StreamFlushCoordinator,
} from "@/stores/chats/stream-flush-coordinator";
import {
  applyIndexChange,
  MAX_RETAINED_ASSISTANT_SIBLING_PREFIXES,
  planPassiveFollowBodyRefresh,
  evictTranscriptWindowToEstimatedBudget,
  isTailHydrated,
  planTranscriptHydration,
  spanMessages,
  transcriptHydrationGaps,
  TRANSCRIPT_WINDOW_MAX_BYTES,
} from "@/stores/chats/transcript-window";
import {
  currentFollowIndexGapCanBeOmitted,
  currentFollowOmittedOrdinals,
  currentWindowCanProveRow,
  currentWindowCanProveUnavailable,
} from "@/components/chat/chat-follow-window-proof";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { getProcessMemoryRuntime } from "@/stores/replica-memory/process-memory-accountant";
import {
  transcriptListRows,
  transcriptRowsForView,
  visibleOrdinalRange,
} from "@/stores/chats/transcript-list-rows";
import {
  renderedRowStamp,
  renderedTailIsCurrent,
} from "@/components/chat/chat-rendered-tail-proof";
import {
  courierHidesUnloadedRow,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
} from "@/stores/chats/rendered-messages";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";

import {
  personReactionContent,
  personReactionOfContent,
  type PersonReactionEmoji,
} from "@traycer/protocol/host/courier/person-reaction";
import type {
  OpenChatEvent,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

/**
 * # The wait-for-tail rule
 *
 * The session store's authoritative-snapshot fold decides, among other things,
 * whether a pending send ever landed - and it decides by looking for it in the
 * records it was handed. On the legacy line that question is sound because the
 * snapshot carries the whole transcript. On the windowed line it is not:
 * `messages` holds what is HYDRATED, so "absent" can mean "not fetched yet".
 *
 * Getting that wrong restores an already-sent message into the composer and the
 * user sends it twice, which is worse than any rendering bug in this feature.
 * These tests pin the sequencing that prevents it.
 *
 * The frames are delivered straight to the store's callbacks rather than
 * through a negotiated stream. That is deliberate rather than a shortcut: this
 * behaviour lives on the callback surface, and driving it directly is what lets
 * a test place an `indexChanged` between a `loadRange` and its answer - the
 * reordering these fixtures exist to pin, and one a real handshake gives no way
 * to schedule.
 */

const EPIC_ID = "epic-w";
const CHAT_ID = "chat-w";
const OWNER_ID = "owner-1";

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

/**
 * The `messageAccepted` frame's own message type. NOT the `Message` below: the
 * two are structurally identical and nominally distinct (the frame's resolves
 * through the subscribe union's schema instance), so a fixture typed as one
 * cannot be passed where the other is expected.
 */
type AcceptedMessage = Parameters<
  ChatStreamCallbacks["onMessageAccepted"]
>[0]["message"];

function acceptedMessage(
  messageId: string,
  timestamp: number,
): AcceptedMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp,
    sessionAnchor: null,
  };
}

function userMessage(messageId: string, timestamp: number): OpenMessage {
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
function oversizedMessage(messageId: string, timestamp: number): OpenMessage {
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

function assistantMessage(messageId: string, timestamp: number): OpenMessage {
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

type AssistantBlocks = Extract<OpenMessage, { role: "assistant" }>["blocks"];

function assistantWithBlocks(
  messageId: string,
  timestamp: number,
  turnId: string,
  blocks: AssistantBlocks,
): OpenMessage {
  const base = assistantMessage(messageId, timestamp);
  return base.role === "assistant" ? { ...base, turnId, blocks } : base;
}

function runningTurn(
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

function raiseActiveTurn(callbacks: ChatStreamCallbacks, turnId: string): void {
  callbacks.onTurnStateChanged({
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    runStatus: "running",
    activeTurn: runningTurn(turnId),
  });
}

function completeActiveTurn(callbacks: ChatStreamCallbacks): void {
  callbacks.onTurnStateChanged({
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    runStatus: "idle",
    activeTurn: null,
  });
}

function blockOf(
  message: OpenMessage | undefined,
  blockId: string,
): AssistantBlocks[number] | undefined {
  if (message === undefined || message.role !== "assistant") return undefined;
  return message.blocks.find((block) => block.blockId === blockId);
}

function appendedEvent(
  eventId: string,
): Parameters<ChatStreamCallbacks["onEventAppended"]>[0] {
  return {
    kind: "eventAppended",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    event: {
      eventId,
      type: "turn.completed",
      timestamp: 9,
      clientActionId: null,
      actor: null,
      message: null,
      turnId: "turn-1",
      messageId: null,
      queueItemId: null,
      approvalId: null,
      blockId: null,
      severity: "info",
      metadata: null,
    },
  };
}

type InterviewBlock = Extract<AssistantBlocks[number], { type: "interview" }>;

const waitingInterview: InterviewBlock = {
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

interface WindowedHarness {
  readonly handle: ChatSessionStoreHandle;
  readonly rangeRequests: ChatLoadRangeRequest[];
  readonly resnapshotCount: () => number;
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

/**
 * A harness whose stream deltas are NOT applied at the moment they arrive.
 *
 * The real coordinator coalesces: a delta frame is buffered on receipt and
 * folded on a later tick. `IMMEDIATE_STREAM_FLUSH_COORDINATOR` collapses that
 * interval to nothing, which is what most of these tests want - but it is also
 * an interval a range answer can land inside, and a body seated there is
 * folding into a window that has not yet absorbed the writes the client already
 * holds. `flushDeltas()` is that tick, under the test's control.
 */
interface DeferredFlushHarness extends WindowedHarness {
  readonly flushDeltas: () => void;
}

function createDeferredFlushHarness(): DeferredFlushHarness {
  let pendingFlush: (() => void) | null = null;
  const harness = createHarnessWith({
    register: (input) => {
      pendingFlush = input.flush;
      return {
        requestFlush: () => {},
        setVisible: () => {},
        unregister: () => {
          pendingFlush = null;
        },
      };
    },
  });
  return {
    ...harness,
    flushDeltas: () => {
      if (pendingFlush !== null) pendingFlush();
    },
  };
}

function createWindowedHarness(): WindowedHarness {
  return createHarnessWith(IMMEDIATE_STREAM_FLUSH_COORDINATOR);
}

function createHarnessWith(
  streamFlushCoordinator: StreamFlushCoordinator,
): WindowedHarness {
  const rangeRequests: ChatLoadRangeRequest[] = [];
  let resnapshots = 0;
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
        requestTranscriptRange: (request) => {
          rangeRequests.push(request);
        },
        requestResnapshot: () => {
          resnapshots += 1;
        },
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  return {
    handle,
    rangeRequests,
    resnapshotCount: () => resnapshots,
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
}

type WindowedSnapshotFrame = Parameters<
  ChatStreamCallbacks["onWindowedSnapshot"]
>[0];

/**
 * Overlay the two aux/derived fields the answers below travel on.
 *
 * A patch rather than more parameters on {@link windowedSnapshot}: these are
 * read by two suites out of a dozen, and threading them through every call site
 * would say they are part of what a snapshot IS rather than something a
 * particular case sets.
 */
function withPendingQuestion(
  frame: WindowedSnapshotFrame,
  input: {
    readonly pendingInterviews: ReadonlyArray<{
      readonly blockId: string;
      readonly requestedAt: number;
    }>;
    readonly interviewAnswerability: ReadonlyArray<InterviewAnswerability>;
  },
): WindowedSnapshotFrame {
  return {
    ...frame,
    snapshot: {
      ...frame.snapshot,
      pendingInterviews: input.pendingInterviews.map((interview) => ({
        ...interview,
      })),
      derived: {
        ...frame.snapshot.derived,
        interviewAnswerability: input.interviewAnswerability.map((entry) => ({
          ...entry,
        })),
      },
    },
  };
}

function withAuthFailure(
  frame: WindowedSnapshotFrame,
  latestAssistantAuthFailureTurnKey: string | null,
): WindowedSnapshotFrame {
  return {
    ...frame,
    snapshot: {
      ...frame.snapshot,
      derived: {
        ...frame.snapshot.derived,
        latestAssistantAuthFailureTurnKey,
      },
    },
  };
}

function windowedSnapshot(input: {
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

describe("windowed snapshot with a hydrated tail", () => {
  it("keeps the setup terminal reader idle when only the transcript changes", () => {
    const harness = createWindowedHarness();
    const client = new QueryClient();
    const publish = (
      tailMessages: OpenMessage[],
      workspaceMode: "folderless" | "inherit",
    ) => {
      const frame = windowedSnapshot({
        epoch: 4,
        rowCount: tailMessages.length,
        tailFromOrdinal: 0,
        tailMessages,
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...frame,
        snapshot: {
          ...frame.snapshot,
          worktreeBinding: { workspaceMode, entries: [] },
        },
      });
    };
    const initial = userMessage("before", 1);
    const appended = [initial, userMessage("after", 2)];
    publish([initial], "folderless");
    const { handle } = harness;
    const renders = vi.fn();
    const reader = renderHook(
      () => {
        useSetupTerminalListRefreshDriver({ handle });
        renders();
      },
      {
        wrapper: ({ children }) =>
          createElement(
            QueryClientProvider,
            { client },
            createElement(
              TabHostContext.Provider,
              { value: "host-a" },
              children,
            ),
          ),
      },
    );
    try {
      renders.mockClear();
      const paths = handle.store.getState().missingWorktreePaths;
      act(() => publish(appended, "folderless"));
      expect(handle.store.getState().messages[1].messageId).toBe("after");
      expect(renders).not.toHaveBeenCalled();
      expect(handle.store.getState().missingWorktreePaths).toBe(paths);

      handle.store.getState().refreshMissingWorktreePaths(["/missing"]);
      act(() => publish(appended, "inherit"));
      expect(handle.store.getState().missingWorktreePaths).toEqual([]);
      expect(renders).toHaveBeenCalled();
      expect(handle.store.getState().worktreeBinding?.workspaceMode).toBe(
        "inherit",
      );
    } finally {
      reader.unmount();
      client.clear();
      handle.dispose();
    }
  });

  it("applies the shared fold immediately and publishes the tail", () => {
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 3,
          tailFromOrdinal: 1,
          tailMessages: [userMessage("m-1", 1), userMessage("m-2", 2)],
          accumulatedFileChangeCount: 7,
        }),
      );

      const state = harness.handle.store.getState();
      expect(state.snapshotLoaded).toBe(true);
      expect(state.messages.map((message) => message.messageId)).toEqual([
        "m-1",
        "m-2",
      ]);
      expect(state.transcriptWindow.rowCount).toBe(3);
      expect(state.transcriptWindow.epoch).toBe(4);
      // Host-computed folds a windowed client cannot derive for itself.
      expect(state.transcriptDerived?.latestForkableAssistantMessageId).toBe(
        "assistant-9",
      );
      expect(state.accumulatedFileChangeCount).toBe(7);
      // Nothing missing, so nothing asked for.
      expect(harness.rangeRequests).toEqual([]);
    } finally {
      harness.handle.dispose();
    }
  });
});

/**
 * The two answers a windowed client can no longer read out of an ABSENCE.
 *
 * Both consumers used to take an irreversible action on "I cannot find it in
 * `messages`" - one offers to error out a question, the other declines to
 * invalidate a stale provider query - and on this line that array is the
 * hydrated subset.
 */
describe("host answers a windowed client cannot derive", () => {
  it("hydrates the row a cold pending question lives on", () => {
    // The tail is complete, the reader is looking at nothing in particular,
    // and ordinal 4 is far outside the window. No scroll would ever ask for
    // it - the answer card renders in the COMPOSER - so without the required
    // obligation the chat sits blocked with the question invisible.
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        withPendingQuestion(
          windowedSnapshot({
            epoch: 4,
            rowCount: 30,
            tailFromOrdinal: 29,
            tailMessages: [userMessage("m-29", 29)],
            accumulatedFileChangeCount: 0,
          }),
          {
            pendingInterviews: [{ blockId: "ask-1", requestedAt: 10 }],
            interviewAnswerability: [{ blockId: "ask-1", ordinal: 4 }],
          },
        ),
      );

      expect(harness.rangeRequests).toHaveLength(1);
      const request = harness.rangeRequests[0];
      expect(request.epoch).toBe(4);
      expect(request.fromOrdinal).toBe(4);
      // Inclusive on the wire, so one row is `[4, 4]`.
      expect(request.toOrdinal).toBe(4);
    } finally {
      harness.handle.dispose();
    }
  });

  function questionSnapshotAt8(): WindowedSnapshotFrame {
    return withPendingQuestion(
      windowedSnapshot({
        epoch: 4,
        rowCount: 30,
        tailFromOrdinal: 29,
        tailMessages: [userMessage("m-29", 29)],
        accumulatedFileChangeCount: 0,
      }),
      {
        pendingInterviews: [{ blockId: "ask-1", requestedAt: 10 }],
        interviewAnswerability: [{ blockId: "ask-1", ordinal: 8 }],
      },
    );
  }

  it("retries a pending question before a jump and a held row, then requests the jump", () => {
    vi.useFakeTimers();
    const harness = createWindowedHarness();
    try {
      const callbacks = harness.callbacks();
      callbacks.onWindowedSnapshot(questionSnapshotAt8());
      harness.handle.store.getState().holdTranscriptOrdinal(3);
      harness.handle.store.getState().requestTranscriptOrdinal(15);

      // The first question request is lost. The card still needs its own row.
      const before = harness.rangeRequests.length;
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
      expect(harness.rangeRequests[before]).toMatchObject({
        fromOrdinal: 8,
        toOrdinal: 8,
      });
      callbacks.onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          requestId: harness.rangeRequests[before].requestId,
          epoch: 4,
          fromOrdinal: 8,
          rowIds: ["row-8"],
          messages: [userMessage("m-8", 8)],
          events: [],
          rowContext: {},
          reachedStart: false,
          reachedEnd: false,
        },
      });
      expect(harness.rangeRequests.at(-1)).toMatchObject({
        fromOrdinal: 15,
        toOrdinal: 15,
      });
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it.each(["requestTranscriptOrdinal", "requestFindReadOrdinal"] as const)(
    "a %s to row 5 asks at once while the question on 8 is unanswered and 15 is held",
    (request) => {
      const harness = createWindowedHarness();
      try {
        harness.callbacks().onWindowedSnapshot(questionSnapshotAt8());
        harness.handle.store.getState().holdTranscriptOrdinal(15);
        const before = harness.rangeRequests.length;

        harness.handle.store.getState()[request](5);

        expect(harness.rangeRequests).toHaveLength(before + 1);
        expect(harness.rangeRequests.at(-1)).toMatchObject({
          fromOrdinal: 5,
          toOrdinal: 5,
        });
        expect(harness.handle.store.getState().heldReadOrdinals).toEqual([15]);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("asks for nothing when the host says no row renders the question", () => {
    // `ordinal: null` is the genuinely-stuck judgement. There is no row to
    // fetch, and the composer's dismiss notice is the correct affordance -
    // fetching anything here would be a request with no answer.
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        withPendingQuestion(
          windowedSnapshot({
            epoch: 4,
            rowCount: 30,
            tailFromOrdinal: 29,
            tailMessages: [userMessage("m-29", 29)],
            accumulatedFileChangeCount: 0,
          }),
          {
            pendingInterviews: [{ blockId: "ask-1", requestedAt: 10 }],
            interviewAnswerability: [{ blockId: "ask-1", ordinal: null }],
          },
        ),
      );

      expect(harness.rangeRequests).toEqual([]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("asks for nothing for a placed question that is no longer pending", () => {
    // The judgement and the pending set are one pair at the snapshot that
    // produced them, and they diverge afterwards: an interview settled by a
    // live frame leaves `pendingInterviews` immediately while the derived
    // payload keeps naming its row until the next snapshot. Fetching that row
    // is work with nothing on the other end of it.
    //
    // ANOTHER question stays pending on purpose. With an empty pending list
    // this would pass on the store's "nothing is pending" early return and
    // assert nothing about the intersection - which is exactly what the first
    // version of this test did.
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        withPendingQuestion(
          windowedSnapshot({
            epoch: 4,
            rowCount: 30,
            tailFromOrdinal: 29,
            tailMessages: [userMessage("m-29", 29)],
            accumulatedFileChangeCount: 0,
          }),
          {
            pendingInterviews: [{ blockId: "ask-2", requestedAt: 20 }],
            interviewAnswerability: [
              { blockId: "ask-1", ordinal: 4 },
              { blockId: "ask-2", ordinal: null },
            ],
          },
        ),
      );

      expect(harness.rangeRequests).toEqual([]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("never evicts the question's row, on either path that runs the budget", () => {
    // The re-fetch loop in its purest form. A required ordinal is re-planned
    // with NO viewport to scroll away from, so a required span evicted as
    // coldest is re-requested immediately, evicted again, and the client
    // fetches one row forever. Both callers of the budget have to know:
    // `onRange`, which seats it, and `onWindowedSnapshot`, which runs on every
    // history mutation.
    //
    // One oversized row puts the window over budget on its own - a legal
    // response, since the host always serves the first requested row whatever
    // it costs - and nothing is visible throughout, so only the required rule
    // can save the span.
    const harness = createWindowedHarness();
    try {
      const callbacks = harness.callbacks();
      const question = {
        pendingInterviews: [{ blockId: "ask-1", requestedAt: 10 }],
        interviewAnswerability: [{ blockId: "ask-1", ordinal: 0 }],
      };
      const snapshot = (): Parameters<
        ChatStreamCallbacks["onWindowedSnapshot"]
      >[0] =>
        withPendingQuestion(
          windowedSnapshot({
            epoch: 4,
            rowCount: 30,
            tailFromOrdinal: 29,
            tailMessages: [userMessage("m-29", 29)],
            accumulatedFileChangeCount: 0,
          }),
          question,
        );

      callbacks.onWindowedSnapshot(snapshot());
      // The tail is complete and nothing is visible, so this request exists
      // only because ordinal 0 is required.
      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]?.fromOrdinal).toBe(0);

      callbacks.onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          requestId: harness.lastRangeRequestId(),
          epoch: 4,
          fromOrdinal: 0,
          rowIds: ["row-0"],
          messages: [oversizedMessage("m-0", 0)],
          events: [],
          rowContext: {},
          reachedStart: true,
          reachedEnd: false,
        },
      });
      // Survived `onRange`'s eviction, and nothing was asked for again.
      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.spans.map((span) => span.fromOrdinal),
      ).toContain(0);
      expect(harness.rangeRequests).toHaveLength(1);

      // And survives the next snapshot's, which reads the FRAME's pair
      // because the store has not been given this one yet.
      callbacks.onWindowedSnapshot(snapshot());
      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.spans.map((span) => span.fromOrdinal),
      ).toContain(0);
      expect(harness.rangeRequests).toHaveLength(1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("nudges the provider query for a failure outside the hydrated tail", () => {
    // The exact shape the scan cannot see: the tail holds one user row and no
    // assistant record at all, so a backwards scan over `state.messages`
    // answers "no failure" and the re-auth banner never mounts.
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        withAuthFailure(
          windowedSnapshot({
            epoch: 4,
            rowCount: 30,
            tailFromOrdinal: 29,
            tailMessages: [userMessage("m-29", 29)],
            accumulatedFileChangeCount: 0,
          }),
          "turn-failed",
        ),
      );

      expect(
        harness.handle.store
          .getState()
          .messages.some((message) => message.role === "assistant"),
      ).toBe(false);
      expect(harness.providerAuthNudgeCount()).toBe(1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("nudges once per failure, not once per snapshot carrying it", () => {
    // Every aux-only re-broadcast - a queue change, an approval - re-sends the
    // whole snapshot with the same derived key. A nudge per frame would
    // refetch `providers.list` on every chat event for as long as the failure
    // is the latest turn.
    const harness = createWindowedHarness();
    try {
      const frame = withAuthFailure(
        windowedSnapshot({
          epoch: 4,
          rowCount: 30,
          tailFromOrdinal: 29,
          tailMessages: [userMessage("m-29", 29)],
          accumulatedFileChangeCount: 0,
        }),
        "turn-failed",
      );
      harness.callbacks().onWindowedSnapshot(frame);
      harness.callbacks().onWindowedSnapshot(frame);
      expect(harness.providerAuthNudgeCount()).toBe(1);

      // A LATER failure is a different key, and must nudge again: the user may
      // already have re-authed the first one.
      harness
        .callbacks()
        .onWindowedSnapshot(withAuthFailure(frame, "turn-failed-again"));
      expect(harness.providerAuthNudgeCount()).toBe(2);
    } finally {
      harness.handle.dispose();
    }
  });

  it("does not nudge when the host reports no failure", () => {
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 3,
          tailFromOrdinal: 1,
          tailMessages: [userMessage("m-1", 1), userMessage("m-2", 2)],
          accumulatedFileChangeCount: 0,
        }),
      );
      expect(harness.providerAuthNudgeCount()).toBe(0);
    } finally {
      harness.handle.dispose();
    }
  });
});

/**
 * A question's settled card and its lifecycle frame reach the client apart: the
 * block delta settles the card, and the frame follows once the host has stored
 * the answer. When storing is slow, a snapshot built in between goes out first
 * and still lists the question, on no row. The chat then says it waits on a
 * question it can't show, until something takes that entry off again.
 */
describe.each(["answered", "errored"] as const)(
  "a question whose card settled before its %s frame",
  (outcome) => {
    const blockId = "ask-1";
    const askedAt = 10;
    const settledAt = 20;
    const delta = {
      kind: "blockDelta" as const,
      hasBinaryPayload: false as const,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
    };

    function settleCard(callbacks: ChatStreamCallbacks): void {
      callbacks.onBlockDelta({
        ...delta,
        event:
          outcome === "answered"
            ? {
                type: "interview.resolved",
                blockId,
                timestamp: settledAt,
                answers: [],
              }
            : {
                type: "interview.errored",
                blockId,
                timestamp: settledAt,
                error: "The question was withdrawn",
              },
      });
    }

    function sendLifecycleFrame(
      callbacks: ChatStreamCallbacks,
      settlementId: string,
      resolvedAt: number,
    ): void {
      const meta = {
        hasBinaryPayload: false as const,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        blockId,
        settlementId,
        settlementSource: "runtime" as const,
        resolvedAt,
        delivery: null,
      };
      if (outcome === "answered") {
        callbacks.onInterviewAnswered({
          ...meta,
          kind: "interviewAnswered",
          answers: [],
        });
        return;
      }
      callbacks.onInterviewErrored({
        ...meta,
        kind: "interviewErrored",
        reason: "The question was withdrawn",
        outcome: "failed",
        draftAnswers: [],
      });
    }

    function runningSnapshot(
      input: Parameters<typeof windowedSnapshot>[0],
      question: Parameters<typeof withPendingQuestion>[1],
    ): WindowedSnapshotFrame {
      const frame = withPendingQuestion(windowedSnapshot(input), question);
      return {
        ...frame,
        snapshot: {
          ...frame.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-1"),
        },
      };
    }

    /** The frames up to the late one, in the order a slow host sends them. */
    function openWithSettledCard(): {
      readonly harness: WindowedHarness;
      readonly settlementId: string;
    } {
      const harness = createWindowedHarness();
      const callbacks = harness.callbacks();
      callbacks.onWindowedSnapshot(
        windowedSnapshot({
          epoch: 1,
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-1", 1)],
          accumulatedFileChangeCount: 0,
        }),
      );
      raiseActiveTurn(callbacks, "t-1");
      callbacks.onBlockDelta({
        ...delta,
        event: {
          type: "interview.requested",
          blockId,
          timestamp: askedAt,
          toolName: "ask_user",
          questions: [],
        },
      });
      callbacks.onInterviewRequested({
        kind: "interviewRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        blockId,
        requestedAt: askedAt,
      });
      settleCard(callbacks);
      // The client holds every row already, so the tail is empty.
      callbacks.onWindowedSnapshot(
        runningSnapshot(
          {
            epoch: 1,
            rowCount: 1,
            tailFromOrdinal: 1,
            tailMessages: [],
            accumulatedFileChangeCount: 0,
          },
          {
            pendingInterviews: [{ blockId, requestedAt: askedAt }],
            interviewAnswerability: [{ blockId, ordinal: null }],
          },
        ),
      );

      const state = harness.handle.store.getState();
      const card = state.liveAssistantMessage?.blocks.find(
        (block) => block.blockId === blockId,
      );
      if (card?.type !== "interview" || card.settlement === null)
        throw new Error("Expected the settled card");
      expect(state.pendingInterviews).toEqual([
        { blockId, requestedAt: askedAt },
      ]);
      expect(state.transcriptDerived?.interviewAnswerability).toEqual([
        { blockId, ordinal: null },
      ]);
      return { harness, settlementId: card.settlement.settlementId };
    }

    it("is no longer pending once the frame arrives", () => {
      const { harness, settlementId } = openWithSettledCard();
      try {
        sendLifecycleFrame(harness.callbacks(), settlementId, settledAt);
        expect(harness.handle.store.getState().pendingInterviews).toEqual([]);
      } finally {
        harness.handle.dispose();
      }
    });

    it.each([
      { chat: "that holds the old card", open: openWithSettledCard },
      {
        chat: "opened later, without the old card",
        open: () => ({
          harness: createWindowedHarness(),
          settlementId: "first-settlement",
        }),
      },
    ])(
      "stays pending when asked again under its id, in a chat $chat",
      (row) => {
        const { harness, settlementId } = row.open();
        try {
          const callbacks = harness.callbacks();
          const pending = () =>
            harness.handle.store.getState().pendingInterviews;
          // The new card is on row 1, which the window does not hold.
          callbacks.onWindowedSnapshot(
            runningSnapshot(
              {
                epoch: 1,
                rowCount: 3,
                tailFromOrdinal: 2,
                tailMessages: [userMessage("m-3", 32)],
                accumulatedFileChangeCount: 0,
              },
              {
                pendingInterviews: [{ blockId, requestedAt: 30 }],
                interviewAnswerability: [{ blockId, ordinal: 1 }],
              },
            ),
          );
          expect(pending()).toEqual([{ blockId, requestedAt: 30 }]);
          // The host sends a settlement again when its delivery changes.
          sendLifecycleFrame(callbacks, settlementId, settledAt);
          expect(pending()).toEqual([{ blockId, requestedAt: 30 }]);

          sendLifecycleFrame(callbacks, "second-settlement", 40);
          expect(pending()).toEqual([]);
        } finally {
          harness.handle.dispose();
        }
      },
    );
  },
);

describe("windowed snapshot whose tail arrived empty", () => {
  it("does NOT run the fold, and asks for the tail instead", () => {
    // The host's tail walks backwards under a hard ceiling with no
    // always-serve-one exception, so a chat whose last row is over that budget
    // ships zero rows. Running the fold here would let it conclude that a
    // pending send never landed.
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 40,
          tailFromOrdinal: 40,
          tailMessages: [],
          accumulatedFileChangeCount: 0,
        }),
      );

      const state = harness.handle.store.getState();
      // `snapshotLoaded` is set INSIDE the fold, so this is the observable
      // proof that no reconcile pass ran - not merely that its result looked
      // unchanged.
      expect(state.snapshotLoaded).toBe(false);
      expect(state.messages).toEqual([]);
      // The index landed even though the fold did not: the window is what the
      // tail request is framed against.
      expect(state.transcriptWindow.rowCount).toBe(40);

      expect(harness.rangeRequests).toHaveLength(1);
      const request = harness.rangeRequests[0];
      expect(request.epoch).toBe(4);
      // 39, not 40: the wire's `toOrdinal` is INCLUSIVE, and with `rowCount`
      // 40 the last row is ordinal 39. Asking for 40 asked for a row that does
      // not exist - which is what forwarding the planner's exclusive bound
      // unconverted did on every request.
      expect(request.toOrdinal).toBe(39);
      expect(request.fromOrdinal).toBeLessThan(39);
    } finally {
      harness.handle.dispose();
    }
  });

  it("runs the held fold as soon as the tail range lands", () => {
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 2,
          tailFromOrdinal: 2,
          tailMessages: [],
          accumulatedFileChangeCount: 0,
        }),
      );
      expect(harness.handle.store.getState().snapshotLoaded).toBe(false);

      harness.callbacks().onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          requestId: harness.lastRangeRequestId(),
          epoch: 4,
          fromOrdinal: 0,
          rowIds: ["row-0", "row-1"],
          messages: [userMessage("m-0", 0), userMessage("m-1", 1)],
          events: [],
          rowContext: {},
          reachedStart: true,
          reachedEnd: true,
        },
      });

      const state = harness.handle.store.getState();
      expect(state.snapshotLoaded).toBe(true);
      expect(state.messages.map((message) => message.messageId)).toEqual([
        "m-0",
        "m-1",
      ]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps holding when the range that lands does not reach the tail", () => {
    // A `maxBytes` truncation answers with a prefix of what was asked for. The
    // rule is about the TAIL being present, not about a response having
    // arrived - so a short answer must not release the fold.
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 4,
          tailFromOrdinal: 4,
          tailMessages: [],
          accumulatedFileChangeCount: 0,
        }),
      );
      harness.callbacks().onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          requestId: harness.lastRangeRequestId(),
          epoch: 4,
          fromOrdinal: 0,
          rowIds: ["row-0", "row-1"],
          messages: [userMessage("m-0", 0)],
          events: [],
          rowContext: {},
          reachedStart: true,
          reachedEnd: false,
          truncatedAtOrdinal: 2,
        },
      });

      expect(harness.handle.store.getState().snapshotLoaded).toBe(false);
      // And it asked again for the part still missing rather than settling.
      expect(harness.rangeRequests.length).toBeGreaterThan(1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("carries the previous epoch's rows as placed stale bodies while the new tail loads", () => {
    // A reconnect or reindex rebases the transcript into a new coordinate
    // space. The rows the reader is looking at almost always still exist in
    // the replacement space under the same row ids, so the fold carries their
    // spans as STALE display state instead of blanking the transcript for the
    // length of the resnapshot round trip - the completion "flash". What must
    // NOT happen is the original hazard this test was written for: those rows
    // being re-published as unplaced rows of a space they were never numbered
    // in. They stay ordinal-bound (their old ordinals, yielding to the
    // replacement skeleton), which `transcriptListRows` owns and its own
    // suite pins; here the store-level halves are pinned - retention for
    // display, and a fresh-epoch re-request either way.
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 2,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("old-0", 1), userMessage("old-1", 2)],
          accumulatedFileChangeCount: 0,
        }),
      );
      expect(
        harness.handle.store
          .getState()
          .messages.map((message) => message.messageId),
      ).toEqual(["old-0", "old-1"]);
      // The skeleton stream adopts the positionally-seated tail's row ids, as
      // it does on every real session before a rebase can arrive - the carry
      // below preserves ROW IDENTITY, which unadopted empty-string ids cannot
      // express.
      harness.callbacks().onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromOrdinal: 0,
          entries: [
            {
              rowId: "old-0",
              createdAt: 1,
              role: "user",
              byteLength: 10,
              bodyDigest: "d0",
            },
            {
              rowId: "old-1",
              createdAt: 2,
              role: "user",
              byteLength: 10,
              bodyDigest: "d1",
            },
          ],
          isFinal: true,
        },
      });

      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 5,
          rowCount: 40,
          tailFromOrdinal: 40,
          tailMessages: [],
          accumulatedFileChangeCount: 0,
        }),
      );

      const state = harness.handle.store.getState();
      expect(state.transcriptWindow.epoch).toBe(5);
      // Proof this is the DEFERRAL path rather than the fold: the window has
      // no span covering the last row, so the store is waiting on a tail it
      // has just asked for. (`snapshotLoaded` says nothing here - it latched
      // true on the first snapshot and a deferral does not clear it.)
      expect(isTailHydrated(state.transcriptWindow)).toBe(false);
      expect(harness.rangeRequests.at(-1)?.epoch).toBe(5);
      // Epoch 4's bodies survive as display-only stale spans - no FRESH span
      // claims an ordinal of the new space, so nothing can seat a body under
      // a wrong row id.
      expect(state.transcriptWindow.spans).toEqual([]);
      expect(
        state.transcriptWindow.staleSpans.flatMap((span) => span.rowIds),
      ).toEqual(["old-0", "old-1"]);
      expect(state.messages.map((message) => message.messageId)).toEqual([
        "old-0",
        "old-1",
      ]);
      expect(state.events).toEqual([]);
    } finally {
      harness.handle.dispose();
    }
  });
});

describe("a deferred snapshot's auxiliary state", () => {
  /**
   * The wait-for-tail rule holds the whole frame, but only the TRANSCRIPT half
   * of the fold is what the tail gates. Every other frame keeps being applied
   * while the snapshot waits, and a range answer can ride the BULK lane and
   * land well after them - so replaying the frame's own queue, turn and pending
   * state at that point reinstates values those frames had already replaced.
   *
   * It reinstates them PERMANENTLY, because nothing re-sends them. An approval
   * the agent is still blocked on disappears from the panel.
   */
  function approvalRequested(
    approvalId: string,
  ): Parameters<ChatStreamCallbacks["onApprovalRequested"]>[0] {
    return {
      kind: "approvalRequested",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      approval: {
        approvalId,
        toolName: "Bash",
        description: "rm -rf /tmp/x",
        input: null,
        requestedAt: 12,
        reason: null,
        reviewing: null,
        kind: "tool",
        planId: null,
        actions: [],
      },
    };
  }

  it("keeps what later frames delivered while the tail was outstanding", () => {
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 2,
          tailFromOrdinal: 2,
          tailMessages: [],
          accumulatedFileChangeCount: 0,
        }),
      );
      expect(
        isTailHydrated(harness.handle.store.getState().transcriptWindow),
      ).toBe(false);

      harness.callbacks().onApprovalRequested(approvalRequested("appr-1"));
      harness.callbacks().onQueueChanged({
        kind: "queueChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        queue: { status: "paused", items: [] },
      });
      expect(
        harness.handle.store
          .getState()
          .pendingApprovals.map((approval) => approval.approvalId),
      ).toEqual(["appr-1"]);

      harness.callbacks().onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          requestId: harness.lastRangeRequestId(),
          epoch: 4,
          fromOrdinal: 0,
          rowIds: ["row-0", "row-1"],
          messages: [userMessage("m-0", 0), userMessage("m-1", 1)],
          events: [],
          rowContext: {},
          reachedStart: true,
          reachedEnd: true,
        },
      });

      const state = harness.handle.store.getState();
      // The fold ran - the tail is in and the transcript is published.
      expect(state.messages.map((message) => message.messageId)).toEqual([
        "m-0",
        "m-1",
      ]);
      // ...without rewinding the frames that landed while it waited.
      expect(
        state.pendingApprovals.map((approval) => approval.approvalId),
      ).toEqual(["appr-1"]);
      expect(state.queue.status).toBe("paused");
    } finally {
      harness.handle.dispose();
    }
  });

  it("merges the snapshot's own aux with the frames that followed it", () => {
    // The union, and the reason "just use whatever the store holds" is not the
    // fix either: a deferred snapshot is the newer authority for everything no
    // later frame replaced, so its approval has to survive beside the later
    // frame's queue.
    const harness = createWindowedHarness();
    try {
      const frame = windowedSnapshot({
        epoch: 4,
        rowCount: 2,
        tailFromOrdinal: 2,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...frame,
        snapshot: {
          ...frame.snapshot,
          pendingApprovals: [
            {
              approvalId: "appr-snapshot",
              toolName: "Bash",
              description: "ls",
              input: null,
              requestedAt: 5,
              reason: null,
              reviewing: null,
              kind: "tool",
              planId: null,
              actions: [],
            },
          ],
        },
      });
      harness.callbacks().onQueueChanged({
        kind: "queueChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        queue: { status: "paused", items: [] },
      });
      harness.callbacks().onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          requestId: harness.lastRangeRequestId(),
          epoch: 4,
          fromOrdinal: 0,
          rowIds: ["row-0", "row-1"],
          messages: [userMessage("m-0", 0), userMessage("m-1", 1)],
          events: [],
          rowContext: {},
          reachedStart: true,
          reachedEnd: true,
        },
      });

      const state = harness.handle.store.getState();
      expect(
        state.pendingApprovals.map((approval) => approval.approvalId),
      ).toEqual(["appr-snapshot"]);
      expect(state.queue.status).toBe("paused");
    } finally {
      harness.handle.dispose();
    }
  });
});

describe("an unanswered range request", () => {
  it("is retried once its wait runs out", () => {
    // The in-flight slot is the dedup key: while it holds a request for a
    // range, every later plan for that range is suppressed as already-asked.
    // A `loadRange` or its response dropped on a stream that stays OPEN clears
    // nothing, so the gap stays placeholders until the viewport moves or the
    // connection is rebuilt - neither of which is guaranteed to happen.
    vi.useFakeTimers();
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 40,
          tailFromOrdinal: 40,
          tailMessages: [],
          accumulatedFileChangeCount: 0,
        }),
      );
      expect(harness.rangeRequests).toHaveLength(1);
      const first = harness.rangeRequests[0];

      // Nothing answers. Re-planning on its own is suppressed by the slot,
      // which is the wedge - so the wait has to expire.
      vi.advanceTimersByTime(29_000);
      expect(harness.rangeRequests).toHaveLength(1);
      vi.advanceTimersByTime(2_000);

      expect(harness.rangeRequests).toHaveLength(2);
      const retry = harness.rangeRequests[1];
      // The same gap, asked again under a NEW id - so the abandoned request's
      // answer, if it ever arrives, is discarded rather than seated.
      expect(retry.fromOrdinal).toBe(first.fromOrdinal);
      expect(retry.toOrdinal).toBe(first.toOrdinal);
      expect(retry.epoch).toBe(first.epoch);
      expect(retry.requestId).not.toBe(first.requestId);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("is not retried once it has been answered", () => {
    // The timeout is armed per request id and released with the slot. A
    // response that seats its range must take the deadline with it, or every
    // answered request mints a duplicate one timeout later.
    vi.useFakeTimers();
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 2,
          tailFromOrdinal: 2,
          tailMessages: [],
          accumulatedFileChangeCount: 0,
        }),
      );
      expect(harness.rangeRequests).toHaveLength(1);

      harness.callbacks().onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          requestId: harness.lastRangeRequestId(),
          epoch: 4,
          fromOrdinal: 0,
          rowIds: ["row-0", "row-1"],
          messages: [userMessage("m-0", 0), userMessage("m-1", 1)],
          events: [],
          rowContext: {},
          reachedStart: true,
          reachedEnd: true,
        },
      });
      expect(harness.handle.store.getState().snapshotLoaded).toBe(true);

      vi.advanceTimersByTime(120_000);

      expect(harness.rangeRequests).toHaveLength(1);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });
});

describe("index deltas", () => {
  it("asks for a resnapshot rather than a range when the index is declared void", () => {
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 2,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0), userMessage("m-1", 1)],
          accumulatedFileChangeCount: 0,
        }),
      );
      const rangesBefore = harness.rangeRequests.length;

      harness.callbacks().onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 5,
        rowCount: 2,
        indexRevision: 1,
        changes: [{ type: "reindexed" }],
      });

      expect(harness.resnapshotCount()).toBe(1);
      // A range against a void index would seat bodies in a coordinate space
      // this client has already left.
      expect(harness.rangeRequests).toHaveLength(rangesBefore);
    } finally {
      harness.handle.dispose();
    }
  });

  it("asks for one resnapshot, not the same range again, when a range answer arrives from ahead of the window", () => {
    // The `reindexed` that would have moved this window to epoch 5 was lost
    // under backpressure, and the host - which serves every range from its
    // current index - answers the outstanding request stamped 5. Dropping
    // that answer with the window left valid re-planned the same span at
    // once, and the host answered from ahead again: the 150-plus requests a
    // second seen in the field, ending only when a turn completion's snapshot
    // re-seated the epoch. An answer from ahead is a reindex learned late and
    // asks for the one thing that repairs it.
    const warn = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 2,
          tailFromOrdinal: 2,
          tailMessages: [],
          accumulatedFileChangeCount: 0,
        }),
      );
      expect(harness.rangeRequests).toHaveLength(1);
      const requestId = harness.lastRangeRequestId();

      harness.callbacks().onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          requestId,
          epoch: 5,
          fromOrdinal: 0,
          rowIds: ["row-0", "row-1"],
          messages: [userMessage("m-0", 0), userMessage("m-1", 1)],
          events: [],
          rowContext: {},
          reachedStart: true,
          reachedEnd: true,
        },
      });

      expect(harness.resnapshotCount()).toBe(1);
      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.handle.store.getState().transcriptWindow.invalidated).toBe(
        true,
      );
      expect(warn).toHaveBeenCalledWith(
        "[transcript] discarded a range answer from ahead of the window; a reindex was missed, index voided",
        expect.objectContaining({ requestId, epoch: 5, windowEpoch: 4 }),
      );

      // The resnapshot lands at the epoch the answer named, and hydration
      // resumes against it - framed on the new space, not the old one.
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 5,
          rowCount: 2,
          tailFromOrdinal: 2,
          tailMessages: [],
          accumulatedFileChangeCount: 0,
        }),
      );
      expect(harness.handle.store.getState().transcriptWindow.invalidated).toBe(
        false,
      );
      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]?.epoch).toBe(5);
    } finally {
      warn.mockRestore();
      harness.handle.dispose();
    }
  });

  it("asks again when the resnapshot it was waiting for never arrives", () => {
    // The same wedge an unanswered range request has, and worse: the latch
    // that keeps an invalidated window from asking once per frame is cleared
    // only by a snapshot, which is exactly what is missing. Every ordinal in a
    // void index belongs to a coordinate space this client has left, so
    // nothing on screen can be repaired until one lands.
    vi.useFakeTimers();
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 2,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0), userMessage("m-1", 1)],
          accumulatedFileChangeCount: 0,
        }),
      );
      harness.callbacks().onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 5,
        rowCount: 2,
        indexRevision: 1,
        changes: [{ type: "reindexed" }],
      });
      expect(harness.resnapshotCount()).toBe(1);

      // Nothing answers, and no further frame arrives to re-drive the plan.
      vi.advanceTimersByTime(31_000);

      expect(harness.resnapshotCount()).toBe(2);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("stops asking once the snapshot lands", () => {
    // The latch and its deadline are released together, so an answered
    // resnapshot does not mint a duplicate one timeout later.
    vi.useFakeTimers();
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 2,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0), userMessage("m-1", 1)],
          accumulatedFileChangeCount: 0,
        }),
      );
      harness.callbacks().onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 5,
        rowCount: 2,
        indexRevision: 1,
        changes: [{ type: "reindexed" }],
      });
      expect(harness.resnapshotCount()).toBe(1);

      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 5,
          rowCount: 2,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0), userMessage("m-1", 1)],
          accumulatedFileChangeCount: 0,
        }),
      );
      // The skeleton the host streams behind every snapshot. Delivered here
      // because the completion watchdog reads what the snapshot PROMISED
      // rather than whether a chunk was seen: a fixture that stops at the
      // snapshot is not a short healthy chat, it is a chat whose only skeleton
      // chunk was dropped, and the watchdog is right to restream that.
      harness.callbacks().onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 5,
          fromOrdinal: 0,
          entries: [
            {
              rowId: "row-0",
              createdAt: 1,
              role: "user",
              byteLength: 10,
              bodyDigest: "d0",
            },
            {
              rowId: "row-1",
              createdAt: 2,
              role: "user",
              byteLength: 10,
              bodyDigest: "d1",
            },
          ],
          isFinal: true,
        },
      });
      vi.advanceTimersByTime(120_000);

      expect(harness.resnapshotCount()).toBe(1);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  /**
   * The watchdog measures "has anything arrived lately", so only something that
   * actually carries stream content may restart its clock.
   *
   * An aux-only re-broadcast carries none - it is the same snapshot re-sent
   * against an unchanged skeleton for a queue change or an approval - and an
   * active chat produces them constantly. Restarting the deadline on each one
   * postpones stall detection for as long as the chat stays busy, which is
   * exactly when a dropped chunk is most likely and least affordable: the
   * transcript keeps its missing rows for the rest of the connection because
   * nothing ever asks again.
   *
   * The fixture is deliberately arithmetic: two aux snapshots inside one
   * deadline, and a total elapsed time well past it. If aux traffic restarts
   * the clock, the watchdog never fires.
   */
  it("does not let aux-only snapshots postpone the stall watchdog", () => {
    vi.useFakeTimers();
    const harness = createWindowedHarness();
    try {
      // A rebuild snapshot promising two rows. Its skeleton chunk never
      // arrives, so delivery is incomplete from here on.
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 2,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0), userMessage("m-1", 1)],
          accumulatedFileChangeCount: 0,
        }),
      );
      expect(harness.resnapshotCount()).toBe(0);

      const auxFrame = windowedSnapshot({
        epoch: 4,
        rowCount: 2,
        tailFromOrdinal: 0,
        tailMessages: [userMessage("m-0", 0), userMessage("m-1", 1)],
        accumulatedFileChangeCount: 0,
      });
      const sendAux = (): void => {
        harness.callbacks().onWindowedSnapshot({
          ...auxFrame,
          // A HELD revision - the host has this client's index and is
          // re-broadcasting aux state, not rebuilding.
          snapshot: { ...auxFrame.snapshot, indexRevision: 0 },
        });
      };

      // Two aux re-broadcasts, each comfortably inside the deadline.
      vi.advanceTimersByTime(20_000);
      sendAux();
      vi.advanceTimersByTime(20_000);
      sendAux();
      // 40s elapsed, still under the 45s deadline: nothing should have fired
      // yet either, or the test would pass for the wrong reason.
      expect(harness.resnapshotCount()).toBe(0);

      vi.advanceTimersByTime(10_000);

      // 50s since the stream went quiet. The stall is real and reported.
      expect(harness.resnapshotCount()).toBe(1);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  /**
   * The resnapshot entry's dedup is keyed on the THREE boundary cases (a
   * rebuild announcement, a rebase, a voided index), never on "a snapshot
   * arrived" - an aux-only re-broadcast (a queue change, an approval) rides
   * the same `onWindowedSnapshot` handler at a HELD revision and must leave
   * the entry standing, or a steady drip of aux traffic would close it once
   * per frame while the real answer is still in flight and re-send a
   * resnapshot for every approval.
   */
  it("survives an aux-only re-broadcast while void, but a later void reopens it", () => {
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 2,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0), userMessage("m-1", 1)],
          accumulatedFileChangeCount: 0,
        }),
      );
      harness.callbacks().onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 5,
        rowCount: 2,
        indexRevision: 1,
        changes: [{ type: "reindexed" }],
      });
      expect(harness.resnapshotCount()).toBe(1);

      // An aux-only re-broadcast at the SAME epoch, with a concrete revision
      // and no rebuild announcement - none of the three boundary cases. The
      // pending resnapshot entry is what asked for the repair; closing it
      // here is the shape that looks conservative and destroys the answer -
      // the entry's dedup would release, and a re-plan could mint a second
      // request for a repair already travelling on the wire.
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 5,
          rowCount: 2,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0), userMessage("m-1", 1)],
          accumulatedFileChangeCount: 0,
          indexRevision: 1,
        }),
      );
      // No second resnapshot: the entry survived the aux frame.
      expect(harness.resnapshotCount()).toBe(1);

      // The rebuild-announcing snapshot IS a boundary case - `indexRevision:
      // null` - and closes the entry.
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 5,
          rowCount: 2,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0), userMessage("m-1", 1)],
          accumulatedFileChangeCount: 0,
        }),
      );
      expect(harness.resnapshotCount()).toBe(1);

      // A LATER void can now reopen the entry and ask again - proof the close
      // above actually happened rather than merely reading as inert.
      harness.callbacks().onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 6,
        rowCount: 2,
        indexRevision: 1,
        changes: [{ type: "reindexed" }],
      });
      expect(harness.resnapshotCount()).toBe(2);
    } finally {
      harness.handle.dispose();
    }
  });
});

/**
 * The store-level half of {@link classifyRewrittenRows}: an `indexChanged`
 * naming only the active turn's own row must not treat an in-flight hydration
 * request as stale, or a chat dominated by one long-running turn starves every
 * scrollback fetch for as long as the turn streams.
 */
describe("the active turn's streaming echo does not starve in-flight hydration", () => {
  type IndexChangedFrame = Parameters<ChatStreamCallbacks["onIndexChanged"]>[0];

  function indexChangedFrame(input: {
    readonly epoch: number;
    readonly rowCount: number;
    readonly indexRevision: number;
    readonly changes: IndexChangedFrame["changes"];
  }): IndexChangedFrame {
    return {
      kind: "indexChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      epoch: input.epoch,
      rowCount: input.rowCount,
      indexRevision: input.indexRevision,
      changes: [...input.changes],
    };
  }

  type RangeFrame = Parameters<ChatStreamCallbacks["onRange"]>[0];

  function rangeFrame(input: {
    readonly requestId: string;
    readonly epoch: number;
    readonly fromOrdinal: number;
    readonly rowIds: readonly string[];
    readonly messages: readonly OpenMessage[];
  }): RangeFrame {
    return {
      kind: "range",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      range: {
        requestId: input.requestId,
        epoch: input.epoch,
        fromOrdinal: input.fromOrdinal,
        rowIds: [...input.rowIds],
        messages: [...input.messages],
        events: [],
        rowContext: {},
        reachedStart: input.fromOrdinal === 0,
        reachedEnd: false,
      },
    };
  }

  function seatedTail(harness: WindowedHarness): void {
    harness.callbacks().onWindowedSnapshot(
      windowedSnapshot({
        epoch: 1,
        rowCount: 40,
        tailFromOrdinal: 20,
        tailMessages: [userMessage("tail", 20)],
        accumulatedFileChangeCount: 0,
      }),
    );
  }

  /** A tail whose span HOLDS the active turn's streaming assistant message. */
  function seatedTailHoldingTurn(
    harness: WindowedHarness,
    turnId: string,
  ): void {
    harness.callbacks().onWindowedSnapshot(
      windowedSnapshot({
        epoch: 1,
        rowCount: 40,
        tailFromOrdinal: 20,
        tailMessages: [
          userMessage("tail", 20),
          assistantWithBlocks("assistant-live", 21, turnId, []),
        ],
        accumulatedFileChangeCount: 0,
      }),
    );
  }

  const joinedId = (ordinal: number): string => `joined-${ordinal}`;
  const EDITED_CONTENT: JsonContent = { type: "doc", content: [] };

  interface SteeredChat {
    readonly rows: readonly TranscriptRowDescriptor[];
    readonly entries: readonly RowSkeletonEntry[];
    readonly lookup: TranscriptRecordLookup<OpenMessage, OpenChatEvent>;
  }

  /**
   * An earlier turn (rows 0 and 1), the prompt (row 2), then turn t-9 with
   * its slices on the odd rows and the messages that joined it on the even
   * ones, projected the way the host does it. `editedId` names a joined
   * message whose stored body has since been rewritten.
   */
  function steeredMessages(
    rowCount: number,
    editedId: string | null,
  ): readonly OpenMessage[] {
    const blocks: AssistantBlocks = [];
    const joined: OpenMessage[] = [];
    for (let ordinal = 3; ordinal < rowCount; ordinal += 1) {
      if (ordinal % 2 === 1) {
        blocks.push(textBlock(`text-${ordinal}`, "Carrying on"));
        continue;
      }
      const message = userMessage(joinedId(ordinal), 100 + ordinal);
      joined.push(
        message.role === "user" && message.messageId === editedId
          ? {
              ...message,
              message: { ...message.message, content: EDITED_CONTENT },
            }
          : message,
      );
      blocks.push({
        type: "steer",
        blockId: `steer-${ordinal}`,
        queueItemId: `queue-${ordinal}`,
        messageId: joinedId(ordinal),
        content: CONTENT,
        mode: "safe_point",
        status: "completed",
        timestamp: 100 + ordinal,
        sender: null,
      });
    }
    return [
      userMessage("earlier-prompt", 10),
      assistantWithBlocks("earlier-reply", 11, "t-8", [
        textBlock("earlier-text", "Earlier"),
      ]),
      userMessage("prompt", 90),
      assistantWithBlocks("reply", 95, "t-9", blocks),
      ...joined,
    ];
  }

  function projectChat(
    messages: readonly OpenMessage[],
    activeTurnId: string | null,
  ): SteeredChat {
    const input = { chatId: CHAT_ID, activeTurnId, messages, events: [] };
    return {
      rows: projectTranscriptRows(input),
      entries: buildRowSkeleton(input, () => "", null),
      lookup: buildTranscriptRecordLookup(messages, []),
    };
  }

  function steeredChat(rowCount: number, editedId: string | null): SteeredChat {
    return projectChat(steeredMessages(rowCount, editedId), "t-9");
  }

  function served(
    chat: SteeredChat,
    fromOrdinal: number,
    toOrdinal: number,
  ): TranscriptRangeSlice<OpenMessage, OpenChatEvent> {
    return sliceTranscriptRange(
      chat.rows,
      chat.lookup,
      { fromOrdinal, toOrdinal, maxBytes: 1024 * 1024 },
      null,
    );
  }

  /** The windowed snapshot of `chat`, with its rows from `tailFrom` inline. */
  function chatSnapshot(
    chat: SteeredChat,
    tailFrom: number,
    indexRevision: number,
  ): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
    const rowCount = chat.rows.length;
    const tail =
      tailFrom === rowCount ? null : served(chat, tailFrom, rowCount - 1);
    const frame = windowedSnapshot({
      epoch: 1,
      rowCount,
      tailFromOrdinal: tailFrom,
      tailMessages: tail?.messages ?? [],
      accumulatedFileChangeCount: 0,
      indexRevision,
    });
    return {
      ...frame,
      snapshot: {
        ...frame.snapshot,
        runStatus: "running",
        activeTurn: runningTurn("t-9"),
        tail: { ...frame.snapshot.tail, rowIds: [...(tail?.rowIds ?? [])] },
      },
    };
  }

  /** Turn t-9 running over 40 indexed rows, those from `tailFrom` inline. */
  function openSteeredTurn(tailFrom: number): {
    readonly chat: SteeredChat;
    readonly harness: WindowedHarness;
  } {
    const chat = steeredChat(40, null);
    return { chat, harness: openChat(chat, tailFrom, true) };
  }

  function openChat(
    chat: SteeredChat,
    tailFrom: number,
    indexComplete: boolean,
  ): WindowedHarness {
    const harness = createWindowedHarness();
    harness.callbacks().onWindowedSnapshot(chatSnapshot(chat, tailFrom, 0));
    harness.callbacks().onSkeletonChunk({
      kind: "skeletonChunk",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chunk: {
        epoch: 1,
        fromOrdinal: 0,
        entries: [...chat.entries],
        isFinal: indexComplete,
      },
    });
    return harness;
  }

  /** Put the reader on these rows and return the request that sends. */
  function readRows(
    harness: WindowedHarness,
    fromOrdinal: number,
    toOrdinal: number,
  ): ChatLoadRangeRequest {
    harness.handle.store
      .getState()
      .reportVisibleTranscriptRange({ fromOrdinal, toOrdinal });
    const request = harness.rangeRequests.at(-1);
    if (request === undefined) throw new Error("Expected a range request");
    expect([request.fromOrdinal, request.toOrdinal]).toEqual([
      fromOrdinal,
      toOrdinal - 1,
    ]);
    return request;
  }

  /** The host's answer to `request`, read from `chat` as it then stood. */
  function answer(
    harness: WindowedHarness,
    chat: SteeredChat,
    request: ChatLoadRangeRequest,
  ): void {
    const range = served(chat, request.fromOrdinal, request.toOrdinal);
    const frame = rangeFrame({
      requestId: request.requestId,
      epoch: 1,
      fromOrdinal: range.fromOrdinal,
      rowIds: range.rowIds,
      messages: range.messages,
    });
    harness.callbacks().onRange({
      ...frame,
      range: { ...frame.range, rowContext: range.rowContext },
    });
  }

  /** An index frame rewriting these rows, after appending any new ones. */
  function rewrittenFrame(
    chat: SteeredChat,
    ordinals: readonly number[],
    appended: readonly RowSkeletonEntry[],
  ): IndexChangedFrame {
    return indexChangedFrame({
      epoch: 1,
      rowCount: chat.rows.length,
      indexRevision: 1,
      changes: [
        ...(appended.length === 0
          ? []
          : [{ type: "appended" as const, entries: [...appended] }]),
        {
          type: "updated",
          entries: ordinals.map((ordinal) => ({
            ordinal,
            entry: { ...chat.entries[ordinal], bodyDigest: "rewritten" },
          })),
        },
      ],
    });
  }

  /** Rows holding a current body. */
  function seatedRowIds(harness: WindowedHarness): readonly string[] {
    return harness.handle.store
      .getState()
      .transcriptWindow.spans.flatMap((span) => span.rowIds);
  }

  /** Rows with a body on screen, current or awaiting its refetch. */
  function drawnRowIds(harness: WindowedHarness): readonly string[] {
    const { spans, staleSpans } =
      harness.handle.store.getState().transcriptWindow;
    return [...spans, ...staleSpans].flatMap((span) => span.rowIds);
  }

  function publishedMessage(
    harness: WindowedHarness,
    messageId: string,
  ): OpenMessage | undefined {
    return harness.handle.store
      .getState()
      .messages.find((message) => message.messageId === messageId);
  }

  function rowIdsBetween(
    chat: SteeredChat,
    fromOrdinal: number,
    toOrdinal: number,
  ): string[] {
    return chat.entries
      .slice(fromOrdinal, toOrdinal + 1)
      .map((entry) => entry.rowId);
  }

  function discardedRanges(
    calls: ReadonlyArray<ReadonlyArray<unknown>>,
  ): ReadonlyArray<ReadonlyArray<unknown>> {
    return calls.filter((call) =>
      String(call[0]).includes("discarded a range"),
    );
  }

  describe("a message that joined the running turn", () => {
    it("seats an answer in flight when a joined row outside it is rewritten", () => {
      const warn = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
      const { chat, harness } = openSteeredTurn(36);
      try {
        const request = readRows(harness, 10, 14);
        harness.callbacks().onIndexChanged(rewrittenFrame(chat, [38], []));
        answer(harness, chat, request);

        expect(seatedRowIds(harness)).toEqual(
          expect.arrayContaining(rowIdsBetween(chat, 10, 13)),
        );
        expect(discardedRanges(warn.mock.calls)).toEqual([]);
      } finally {
        harness.handle.dispose();
        warn.mockRestore();
      }
    });

    it("seats that answer when the append snapshot precedes the delta", () => {
      const warn = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
      const { chat, harness } = openSteeredTurn(36);
      try {
        const request = readRows(harness, 10, 14);
        // A message joins: the snapshot counts its row before the skeleton
        // has it, and the delta that names it follows.
        const grown = steeredChat(41, null);
        harness.callbacks().onWindowedSnapshot(chatSnapshot(grown, 37, 0));
        harness
          .callbacks()
          .onIndexChanged(rewrittenFrame(grown, [38], [grown.entries[40]]));
        answer(harness, chat, request);

        expect(seatedRowIds(harness)).toEqual(
          expect.arrayContaining(rowIdsBetween(chat, 10, 13)),
        );
        expect(discardedRanges(warn.mock.calls)).toEqual([]);
      } finally {
        harness.handle.dispose();
        warn.mockRestore();
      }
    });

    it("draws the whole answer and asks again for only the joined row inside it", () => {
      const { chat, harness } = openSteeredTurn(36);
      try {
        const request = readRows(harness, 10, 14);
        harness.callbacks().onIndexChanged(rewrittenFrame(chat, [12], []));
        answer(harness, chat, request);

        expect(drawnRowIds(harness)).toEqual(
          expect.arrayContaining(rowIdsBetween(chat, 10, 13)),
        );
        expect(publishedMessage(harness, joinedId(12))).toBeDefined();
        expect(harness.rangeRequests).toHaveLength(2);
        const again = harness.rangeRequests[1];
        expect([again.fromOrdinal, again.toOrdinal]).toEqual([12, 12]);

        answer(harness, steeredChat(40, joinedId(12)), again);

        expect(seatedRowIds(harness)).toEqual(
          expect.arrayContaining(rowIdsBetween(chat, 10, 13)),
        );
        expect(publishedMessage(harness, joinedId(12))).toMatchObject({
          message: { content: EDITED_CONTENT },
        });
        expect(harness.rangeRequests).toHaveLength(2);
      } finally {
        harness.handle.dispose();
      }
    });

    it("keeps a newer body of the joined row that landed before the answer", () => {
      const { chat, harness } = openSteeredTurn(36);
      try {
        const request = readRows(harness, 10, 14);
        harness.callbacks().onIndexChanged(rewrittenFrame(chat, [12], []));
        // A tail read after the edit: every slice of the turn carries the
        // turn's joined messages, so it brings the newer body with it.
        const edited = steeredChat(40, joinedId(12));
        harness.callbacks().onWindowedSnapshot(chatSnapshot(edited, 36, 1));
        answer(harness, chat, request);

        expect(drawnRowIds(harness)).toEqual(
          expect.arrayContaining(rowIdsBetween(chat, 10, 13)),
        );
        expect(publishedMessage(harness, joinedId(12))).toMatchObject({
          message: { content: EDITED_CONTENT },
        });
      } finally {
        harness.handle.dispose();
      }
    });

    it.each([
      { name: "covering", fromOrdinal: 10, toOrdinal: 14 },
      { name: "outside", fromOrdinal: 20, toOrdinal: 24 },
    ])(
      "keeps the refetched joined row when an older answer $name it lands last",
      ({ fromOrdinal, toOrdinal }) => {
        const { chat, harness } = openSteeredTurn(36);
        try {
          const older = readRows(harness, fromOrdinal, toOrdinal);
          harness.callbacks().onIndexChanged(rewrittenFrame(chat, [12], []));
          harness.handle.store
            .getState()
            .reportVisibleTranscriptRange({ fromOrdinal: 12, toOrdinal: 16 });
          const refetch = harness.rangeRequests.at(-1);
          if (refetch === undefined || refetch === older)
            throw new Error("Expected the joined row to be asked for again");
          answer(harness, steeredChat(40, joinedId(12)), refetch);
          answer(harness, chat, older);

          expect(seatedRowIds(harness)).toEqual(
            expect.arrayContaining([
              joinedId(12),
              ...rowIdsBetween(chat, fromOrdinal, toOrdinal - 1),
            ]),
          );
          expect(publishedMessage(harness, joinedId(12))).toMatchObject({
            message: { content: EDITED_CONTENT },
          });
          expect(harness.rangeRequests).toHaveLength(2);
        } finally {
          harness.handle.dispose();
        }
      },
    );

    it("still catches up a slice whose write was dropped in the same frame", () => {
      // No inline tail: nothing holds the turn, so the echoed write to row 11
      // has nowhere to land.
      const { chat, harness } = openSteeredTurn(40);
      try {
        // With nothing inline, the first request is for the tail rows.
        const request = harness.rangeRequests[0];
        expect([request.fromOrdinal, request.toOrdinal]).toEqual([20, 39]);

        harness.callbacks().onIndexChanged(rewrittenFrame(chat, [21, 10], []));
        answer(harness, chat, request);

        // Drawn at once, and asked for again because the answer may predate
        // the write that had nowhere to land.
        expect(drawnRowIds(harness)).toEqual(
          expect.arrayContaining(rowIdsBetween(chat, 20, 39)),
        );
        expect(harness.rangeRequests).toHaveLength(2);
        const again = harness.rangeRequests[1];
        expect(again.fromOrdinal).toBeLessThanOrEqual(21);
        expect(again.toOrdinal).toBeGreaterThanOrEqual(21);
      } finally {
        harness.handle.dispose();
      }
    });
  });

  describe("a range answer the index has partly rewritten", () => {
    /** Rows 0 to 2 precede turn t-9, and rows 3 to 13 are its own. */
    const ROWS = 14;

    /** The chat with these text blocks rewritten, as of `activeTurnId`. */
    function revisedChat(input: {
      readonly rowCount: number;
      readonly activeTurnId: string | null;
      readonly texts: ReadonlyMap<string, string>;
      readonly appendedToTurn: AssistantBlocks;
    }): SteeredChat {
      return projectChat(
        steeredMessages(input.rowCount, null).map((message) => {
          if (message.role !== "assistant") return message;
          const blocks = message.blocks.map((block) => {
            const text = input.texts.get(block.blockId);
            return block.type === "text" && text !== undefined
              ? { ...block, text }
              : block;
          });
          return {
            ...message,
            blocks:
              message.messageId === "reply"
                ? [...blocks, ...input.appendedToTurn]
                : blocks,
          };
        }),
        input.activeTurnId,
      );
    }

    /** A new text for each of turn t-9's slices below `ROWS`. */
    const SETTLED_TEXTS: ReadonlyMap<string, string> = new Map(
      [3, 5, 7, 9, 11, 13].map((ordinal) => [`text-${ordinal}`, "Carried on"]),
    );

    function endedChat(appendedToTurn: AssistantBlocks): SteeredChat {
      return revisedChat({
        rowCount: ROWS,
        activeTurnId: null,
        texts: SETTLED_TEXTS,
        appendedToTurn,
      });
    }

    /** An index frame carrying `after`'s entry for every row that differs. */
    function describedFrame(
      before: SteeredChat,
      after: SteeredChat,
    ): IndexChangedFrame {
      return indexChangedFrame({
        epoch: 1,
        rowCount: after.rows.length,
        indexRevision: 1,
        changes: [
          {
            type: "updated",
            entries: after.entries.flatMap((entry, ordinal) =>
              entry.bodyDigest === before.entries[ordinal].bodyDigest
                ? []
                : [{ ordinal, entry }],
            ),
          },
        ],
      });
    }

    /** Turn t-9 running, nothing inline, and the read of every row in flight. */
    function openTailRead(indexComplete: boolean): {
      readonly chat: SteeredChat;
      readonly harness: WindowedHarness;
      readonly request: ChatLoadRangeRequest;
    } {
      const chat = steeredChat(ROWS, null);
      const harness = openChat(chat, ROWS, indexComplete);
      const request = harness.rangeRequests[0];
      expect([request.fromOrdinal, request.toOrdinal]).toEqual([0, ROWS - 1]);
      return { chat, harness, request };
    }

    function requestedRows(
      harness: WindowedHarness,
    ): ReadonlyArray<readonly [number, number]> {
      return harness.rangeRequests.map((request) => [
        request.fromOrdinal,
        request.toOrdinal,
      ]);
    }

    function turnTexts(
      harness: WindowedHarness,
    ): readonly string[] | undefined {
      const reply = publishedMessage(harness, "reply");
      if (reply?.role !== "assistant") return undefined;
      return reply.blocks.flatMap((block) =>
        block.type === "text" ? [block.text] : [],
      );
    }

    /** Only the rows before turn t-9 are on screen, and its own are asked for. */
    function expectOnlyEarlierRows(
      harness: WindowedHarness,
      chat: SteeredChat,
    ): void {
      expect(drawnRowIds(harness)).toEqual(rowIdsBetween(chat, 0, 2));
      expect(publishedMessage(harness, "earlier-reply")).toBeDefined();
      expect(turnTexts(harness)).toBeUndefined();
      expect(requestedRows(harness)).toEqual([
        [0, ROWS - 1],
        [3, ROWS - 1],
      ]);
    }

    it("seats the earlier turns of an answer read before the turn's rows were rewritten", () => {
      const { chat, harness, request } = openTailRead(true);
      try {
        const ended = endedChat([]);
        completeActiveTurn(harness.callbacks());
        harness.callbacks().onIndexChanged(describedFrame(chat, ended));
        answer(harness, chat, request);

        expectOnlyEarlierRows(harness, chat);

        answer(harness, ended, harness.rangeRequests[1]);

        expect(seatedRowIds(harness)).toEqual(rowIdsBetween(chat, 0, ROWS - 1));
        expect(turnTexts(harness)).toEqual(Array(6).fill("Carried on"));
        expect(harness.rangeRequests).toHaveLength(2);
      } finally {
        harness.handle.dispose();
      }
    });

    it("seats every row of an answer read after the turn's rows were rewritten", () => {
      const { chat, harness, request } = openTailRead(true);
      try {
        const ended = endedChat([]);
        completeActiveTurn(harness.callbacks());
        harness.callbacks().onIndexChanged(describedFrame(chat, ended));
        answer(harness, ended, request);

        expect(seatedRowIds(harness)).toEqual(rowIdsBetween(chat, 0, ROWS - 1));
        expect(turnTexts(harness)).toEqual(Array(6).fill("Carried on"));
        expect(harness.rangeRequests).toHaveLength(1);
      } finally {
        harness.handle.dispose();
      }
    });

    it("seats no row of a turn when only some of its slices match the index", () => {
      const { chat, harness, request } = openTailRead(true);
      try {
        const ended = endedChat([]);
        const halfWritten = revisedChat({
          rowCount: ROWS,
          activeTurnId: null,
          texts: new Map([["text-3", "Carried on"]]),
          appendedToTurn: [],
        });
        // Row 3 is already what the index will describe, and row 5 is not.
        expect(halfWritten.entries[3].bodyDigest).toBe(
          ended.entries[3].bodyDigest,
        );
        expect(halfWritten.entries[5].bodyDigest).not.toBe(
          ended.entries[5].bodyDigest,
        );
        completeActiveTurn(harness.callbacks());
        harness.callbacks().onIndexChanged(describedFrame(chat, ended));
        answer(harness, halfWritten, request);

        expectOnlyEarlierRows(harness, chat);
      } finally {
        harness.handle.dispose();
      }
    });

    it("does not seat a rewritten turn whose served body still shows its question open", () => {
      const { chat, harness, request } = openTailRead(true);
      try {
        const asked = endedChat([waitingInterview]);
        completeActiveTurn(harness.callbacks());
        harness.callbacks().onIndexChanged(describedFrame(chat, asked));
        answer(harness, asked, request);

        expectOnlyEarlierRows(harness, chat);
      } finally {
        harness.handle.dispose();
      }
    });

    it.each([
      { side: "after it", fromOrdinal: 1, again: [1, 1] },
      { side: "on its longer side", fromOrdinal: 0, again: [0, 1] },
    ])(
      "seats the rows $side when an earlier turn is rewritten while the turn runs",
      ({ fromOrdinal, again }) => {
        const { chat, harness } = openSteeredTurn(36);
        try {
          const request = readRows(harness, fromOrdinal, ROWS);
          const revised = revisedChat({
            rowCount: 40,
            activeTurnId: "t-9",
            texts: new Map([["earlier-text", "Earlier, revised"]]),
            appendedToTurn: [],
          });
          harness.callbacks().onIndexChanged(describedFrame(chat, revised));
          answer(harness, chat, request);

          expect(seatedRowIds(harness)).toEqual(
            expect.arrayContaining(rowIdsBetween(chat, 2, ROWS - 1)),
          );
          expect(drawnRowIds(harness)).not.toContain(chat.entries[1].rowId);
          expect(publishedMessage(harness, "earlier-reply")).toBeUndefined();
          expect(requestedRows(harness)).toEqual([
            [fromOrdinal, ROWS - 1],
            again,
          ]);

          answer(harness, revised, harness.rangeRequests[1]);

          expect(seatedRowIds(harness)).toEqual(
            expect.arrayContaining(rowIdsBetween(chat, fromOrdinal, ROWS - 1)),
          );
          expect(publishedMessage(harness, "earlier-reply")).toMatchObject({
            blocks: [{ text: "Earlier, revised" }],
          });
          expect(harness.rangeRequests).toHaveLength(2);
        } finally {
          harness.handle.dispose();
        }
      },
    );

    it("discards the whole answer when the chat was reindexed while it was read", () => {
      const { chat, harness, request } = openTailRead(true);
      try {
        harness.callbacks().onIndexChanged(
          indexChangedFrame({
            epoch: 2,
            rowCount: ROWS,
            indexRevision: 1,
            changes: [{ type: "reindexed" }],
          }),
        );
        answer(harness, chat, request);

        expect(drawnRowIds(harness)).toEqual([]);
        expect(publishedMessage(harness, "earlier-reply")).toBeUndefined();
      } finally {
        harness.handle.dispose();
      }
    });

    it("keeps the other turns of an answer that a write to the finished turn overtook", () => {
      const { chat, harness, request } = openTailRead(true);
      try {
        const written = new Map([["text-13", "Carrying on, done"]]);
        harness.callbacks().onBlockDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "text.delta",
            blockId: "text-13",
            timestamp: 5,
            delta: ", done",
          },
        });
        // The index echoes the write while the turn is still running.
        harness.callbacks().onIndexChanged(
          describedFrame(
            chat,
            revisedChat({
              rowCount: ROWS,
              activeTurnId: "t-9",
              texts: written,
              appendedToTurn: [],
            }),
          ),
        );
        completeActiveTurn(harness.callbacks());
        answer(harness, chat, request);

        expect(drawnRowIds(harness)).toEqual(rowIdsBetween(chat, 0, 2));
        expect(publishedMessage(harness, "earlier-reply")).toBeDefined();
        expect(turnTexts(harness) ?? []).not.toContain("Carrying on");
        expect(requestedRows(harness)).toEqual([
          [0, ROWS - 1],
          [3, ROWS - 1],
        ]);

        answer(
          harness,
          revisedChat({
            rowCount: ROWS,
            activeTurnId: null,
            texts: written,
            appendedToTurn: [],
          }),
          harness.rangeRequests[1],
        );

        expect(seatedRowIds(harness)).toEqual(rowIdsBetween(chat, 0, ROWS - 1));
        expect(turnTexts(harness)?.at(-1)).toBe("Carrying on, done");
        expect(harness.rangeRequests).toHaveLength(2);
      } finally {
        harness.handle.dispose();
      }
    });

    it("discards the whole answer for a rewritten row while the index is incomplete", () => {
      const { chat, harness, request } = openTailRead(false);
      try {
        const revised = revisedChat({
          rowCount: ROWS,
          activeTurnId: "t-9",
          texts: new Map([["earlier-text", "Earlier, revised"]]),
          appendedToTurn: [],
        });
        harness.callbacks().onIndexChanged(describedFrame(chat, revised));
        answer(harness, chat, request);

        expect(drawnRowIds(harness)).toEqual([]);
        expect(publishedMessage(harness, "earlier-reply")).toBeUndefined();
      } finally {
        harness.handle.dispose();
      }
    });
  });

  it("a streaming echo does not supersede in-flight hydration", () => {
    const harness = createWindowedHarness();
    try {
      // The tail span holds the streaming turn's record - the ordinary state
      // mid-turn, and the precondition for the echo exemption: only a HELD
      // copy is being rewritten in place by the delta stream.
      seatedTailHoldingTurn(harness, "t-9");
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const requestId = harness.lastRangeRequestId();

      // The index's own echo of the turn already streaming: the deltas that
      // produced it rewrote the held records in place, so there is nothing
      // stale about an answer still in flight for this row.
      harness.callbacks().onIndexChanged(
        indexChangedFrame({
          epoch: 1,
          rowCount: 40,
          indexRevision: 1,
          changes: [
            {
              type: "updated",
              entries: [
                {
                  ordinal: 10,
                  entry: {
                    rowId: assistantRowId("t-9"),
                    createdAt: 10,
                    role: "assistant",
                    byteLength: 4096,
                    bodyDigest: "d10-echo",
                  },
                },
              ],
            },
          ],
        }),
      );

      harness.callbacks().onRange(
        rangeFrame({
          requestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [assistantWithBlocks("assistant-10", 10, "t-9", [])],
        }),
      );

      const window = harness.handle.store.getState().transcriptWindow;
      expect(window.spans.some((span) => span.fromOrdinal === 10)).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it("a frame naming a DIFFERENT turn's row still supersedes, and the discarded answer is re-planned", () => {
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const requestId = harness.lastRangeRequestId();
      expect(harness.rangeRequests).toHaveLength(1);

      harness.callbacks().onIndexChanged(
        indexChangedFrame({
          epoch: 1,
          rowCount: 40,
          indexRevision: 1,
          changes: [
            {
              type: "updated",
              entries: [
                {
                  ordinal: 10,
                  entry: {
                    rowId: assistantRowId("other-turn"),
                    createdAt: 10,
                    role: "assistant",
                    byteLength: 4096,
                    bodyDigest: "d10-other",
                  },
                },
              ],
            },
          ],
        }),
      );

      harness.callbacks().onRange(
        rangeFrame({
          requestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("other-turn")],
          messages: [assistantWithBlocks("assistant-10", 10, "other-turn", [])],
        }),
      );

      // Discarded: the pre-update body must not seat.
      const window = harness.handle.store.getState().transcriptWindow;
      expect(window.spans.some((span) => span.fromOrdinal === 10)).toBe(false);
      // And re-planned, because ordinal 10 is still a gap.
      expect(harness.rangeRequests.length).toBeGreaterThan(1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("does not supersede in-flight hydration for a frame the window REJECTS", () => {
    // `supersedeInFlightHydration` ran before `applyIndexChange` had judged the
    // frame. A duplicated or reordered same-epoch straggler is dropped on
    // `indexRevision <= window.indexRevision` and changes nothing - but the
    // ledger had already marked the in-flight request, so its valid answer was
    // discarded and re-asked, extending exactly the placeholders it would have
    // filled. Repeated stragglers can keep a range from settling at all.
    const harness = createWindowedHarness();
    try {
      // A concrete revision, so `indexRevisionRebuilding` is disarmed and the
      // revision checks actually apply - the default `null` suspends them.
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 1,
          rowCount: 40,
          tailFromOrdinal: 20,
          tailMessages: [userMessage("tail", 20)],
          accumulatedFileChangeCount: 0,
          indexRevision: 5,
        }),
      );
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const requestId = harness.lastRangeRequestId();

      // Names a DIFFERENT turn, so the streaming-echo exemption cannot be what
      // saves the request - only the rejection can.
      harness.callbacks().onIndexChanged(
        indexChangedFrame({
          epoch: 1,
          rowCount: 40,
          indexRevision: 5,
          changes: [
            {
              type: "updated",
              entries: [
                {
                  ordinal: 10,
                  entry: {
                    rowId: assistantRowId("other-turn"),
                    createdAt: 10,
                    role: "assistant",
                    byteLength: 4096,
                    bodyDigest: "d10-straggler",
                  },
                },
              ],
            },
          ],
        }),
      );

      harness.callbacks().onRange(
        rangeFrame({
          requestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("other-turn")],
          messages: [assistantWithBlocks("assistant-10", 10, "other-turn", [])],
        }),
      );

      const window = harness.handle.store.getState().transcriptWindow;
      expect(window.spans.some((span) => span.fromOrdinal === 10)).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  /** A text block, so an answer's body is distinguishable from its successor's. */
  function textBlock(blockId: string, text: string): AssistantBlocks[number] {
    return {
      type: "text",
      blockId,
      status: "streaming",
      timestamp: 1,
      text,
      providerNotice: null,
    };
  }

  /**
   * The streaming turn's body as of some point in the turn, carrying the host's
   * write counter for that slice.
   *
   * The counter is what a settled record's substitution rules read, and it is
   * the ordinary shape the host serves - so these bodies exercise the versioned
   * path. It is NOT what decides whether a catch-up is owed: that is the
   * request's own write mark, which is why the versionless bodies below recover
   * their content just the same. See `versionlessTurnBody`.
   */
  function turnBodyAt(text: string, blocksVersion: number): OpenMessage {
    const base = assistantWithBlocks("assistant-10", 10, "t-9", [
      textBlock("b-1", text),
    ]);
    return base.role === "assistant" ? { ...base, blocksVersion } : base;
  }

  /**
   * The streaming turn's body with NO `blocksVersion`, which the wire schema
   * still allows and delta writers preserve.
   */
  function versionlessTurnBody(text: string): OpenMessage {
    return assistantWithBlocks("assistant-10", 10, "t-9", [
      textBlock("b-1", text),
    ]);
  }

  /** One `text.delta` from the host, appended to the turn's text block. */
  function streamTextDelta(harness: WindowedHarness, delta: string): void {
    harness.callbacks().onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      event: { type: "text.delta", blockId: "b-1", timestamp: 5, delta },
    });
  }

  /** The text the store is currently publishing for the streaming turn. */
  function publishedTurnText(harness: WindowedHarness): string | undefined {
    const message = harness.handle.store
      .getState()
      .messages.find((candidate) => candidate.messageId === "assistant-10");
    const block = blockOf(message, "b-1");
    return block?.type === "text" ? block.text : undefined;
  }

  /**
   * A skeleton whose ordinals 10-12 are ONE steered turn - two assistant slices
   * with the steer bubble between them - so an echo can name one slice while a
   * request is in flight for the other.
   */
  function splitTurnSkeleton(): Parameters<
    ChatStreamCallbacks["onSkeletonChunk"]
  >[0] {
    const rowIds = new Map([
      [10, assistantSliceRowId("t-9", 0, true)],
      [11, "steer:q-9"],
      [12, assistantSliceRowId("t-9", 1, true)],
    ]);
    return {
      kind: "skeletonChunk",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chunk: {
        epoch: 1,
        fromOrdinal: 0,
        entries: Array.from({ length: 40 }, (_unused, ordinal) => ({
          rowId: rowIds.get(ordinal) ?? `row-${ordinal}`,
          createdAt: ordinal,
          role: "user" as const,
          byteLength: 64,
          bodyDigest: `d${ordinal}`,
        })),
        isFinal: true,
      },
    };
  }

  function seatSplitTurnTail(harness: WindowedHarness): void {
    const callbacks = harness.callbacks();
    const firstTailOrdinal = 20;
    const rowCount = 40;
    callbacks.onWindowedSnapshot(
      windowedSnapshot({
        epoch: 1,
        rowCount,
        tailFromOrdinal: firstTailOrdinal,
        tailMessages: Array.from(
          { length: rowCount - firstTailOrdinal },
          (_unused, offset) => {
            const ordinal = firstTailOrdinal + offset;
            return userMessage(`row-${ordinal}`, ordinal);
          },
        ),
        accumulatedFileChangeCount: 0,
      }),
    );
    const rowIds = new Map([
      [10, assistantSliceRowId("t-9", 0, true)],
      [11, "steer:q-9"],
      [12, assistantSliceRowId("t-9", 1, true)],
    ]);
    callbacks.onSkeletonChunk({
      kind: "skeletonChunk",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chunk: {
        epoch: 1,
        fromOrdinal: 0,
        entries: Array.from({ length: rowCount }, (_unused, ordinal) => ({
          rowId: rowIds.get(ordinal) ?? `row-${ordinal}`,
          createdAt: ordinal,
          role: "user" as const,
          byteLength: 64,
          bodyDigest: `d${ordinal}`,
        })),
        isFinal: true,
      },
    });
  }

  /** One per-approval `updated` echo of the streaming row, at `revision`. */
  function streamingRowEcho(revision: number): IndexChangedFrame {
    return indexChangedFrame({
      epoch: 1,
      rowCount: 40,
      indexRevision: revision,
      changes: [
        {
          type: "updated",
          entries: [
            {
              ordinal: 10,
              entry: {
                rowId: assistantRowId("t-9"),
                createdAt: 10,
                role: "assistant",
                byteLength: 4096 * revision,
                bodyDigest: `d10-approval-${revision}`,
              },
            },
          ],
        },
      ],
    });
  }

  function confirmPassiveBody(
    harness: WindowedHarness,
    ordinal: number,
    message: OpenMessage,
  ): void {
    harness.handle.store
      .getState()
      .requestPassiveFollowBodyProof(ordinal, "reader");
    harness.callbacks().onRange(
      rangeFrame({
        requestId: harness.lastRangeRequestId(),
        epoch: 1,
        fromOrdinal: ordinal,
        rowIds: [message.messageId],
        messages: [message],
      }),
    );
  }

  it.each(["persisted", "orphan"] as const)(
    "does not let an old range for a %s historical steer overwrite a freshly served assistant body",
    (kind) => {
      const harness = createWindowedHarness();
      try {
        const callbacks = harness.callbacks();
        const store = harness.handle.store;
        const steer = {
          type: "steer",
          blockId: "steer",
          queueItemId: "steer-queue",
          messageId: "persisted-steer",
          content: { type: "doc" },
          mode: "safe_point",
          status: "completed",
          timestamp: 11,
          sender: null,
        } as const;
        const tail = userMessage("tail", 50);
        const barrier = userMessage("tail-budget-barrier", 40);
        if (barrier.role !== "user") throw new Error("expected user fixture");
        const barrierRecord: OpenMessage = {
          ...barrier,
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
                      text: "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES),
                    },
                  ],
                },
              ],
            },
            browserAnnotations: [],
          },
        };
        const view = (resolved: boolean) => {
          const body = assistantWithBlocks(
            "historical-body",
            10,
            "settled-turn",
            [
              textBlock("opening", "![figure](figure.png)"),
              steer,
              textBlock("ending", "unchanged"),
            ],
          );
          if (body.role !== "assistant")
            throw new Error("expected assistant fixture");
          const image = {
            source: "figure.png",
            canonicalSource: "figure.png",
            width: 10,
            height: 10,
          };
          const messages = [
            {
              ...body,
              blocksVersion: 1,
              imageResolutions: [
                resolved
                  ? ({
                      ...image,
                      state: "resolved",
                      attachmentHash: "a".repeat(64),
                      mediaType: "image/png",
                    } as const)
                  : ({
                      ...image,
                      state: "consent-required",
                      attachmentHash: null,
                      mediaType: null,
                    } as const),
              ],
            },
            ...(kind === "persisted" ? [userMessage(steer.messageId, 11)] : []),
            barrierRecord,
            tail,
          ];
          const input = {
            chatId: CHAT_ID,
            activeTurnId: null,
            messages,
            events: [],
          };
          const rows = projectTranscriptRows(input);
          const entries = buildRowSkeleton(input, () => "", null);
          const lookup = buildTranscriptRecordLookup(messages, []);
          return { rows, entries, lookup };
        };
        const before = view(false);
        const after = view(true);
        const assistantOrdinal = before.rows.findIndex(
          (row) =>
            row.source.kind === "assistant-slice" &&
            row.source.blockIds.includes("opening"),
        );
        const steerOrdinal = before.rows.findIndex(
          (row) => row.source.kind === "steer",
        );
        const rowId = before.entries[assistantOrdinal].rowId;
        expect(steerOrdinal).toBe(assistantOrdinal + 1);
        expect(before.entries[steerOrdinal].rowId).toBe(
          kind === "persisted" ? steer.messageId : "steer:steer-queue",
        );
        expect(before.entries[steerOrdinal]).toEqual(
          after.entries[steerOrdinal],
        );
        expect(before.entries[assistantOrdinal].bodyDigest).not.toBe(
          after.entries[assistantOrdinal].bodyDigest,
        );
        const tailSlice = sliceTranscriptTail(
          before.rows,
          before.lookup,
          TRANSCRIPT_TAIL_MAX_BYTES,
          null,
        );
        expect(tailSlice.rowIds).toEqual([tail.messageId]);
        const base = windowedSnapshot({
          epoch: 1,
          rowCount: before.rows.length,
          tailFromOrdinal: tailSlice.fromOrdinal,
          tailMessages: tailSlice.messages,
          accumulatedFileChangeCount: 0,
        });
        const snapshot = {
          ...base,
          snapshot: {
            ...base.snapshot,
            tail: { ...base.snapshot.tail, rowIds: [...tailSlice.rowIds] },
          },
        };
        const complete = (entries: typeof before.entries) =>
          callbacks.onSkeletonChunk({
            kind: "skeletonChunk",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            chunk: {
              epoch: 1,
              fromOrdinal: 0,
              entries: [...entries],
              isFinal: true,
            },
          });
        const response = (source: typeof before, ordinal: number) => {
          const request = harness.rangeRequests.at(-1);
          if (request === undefined) throw new Error("Expected range request");
          expect([request.fromOrdinal, request.toOrdinal]).toEqual([
            ordinal,
            ordinal,
          ]);
          const slice = sliceTranscriptRange(
            source.rows,
            source.lookup,
            { fromOrdinal: ordinal, toOrdinal: ordinal, maxBytes: 1024 * 1024 },
            null,
          );
          expect(slice.incompleteRowIds).toEqual([]);
          expect(slice.messages.map((message) => message.messageId)).toContain(
            "historical-body",
          );
          const frame = rangeFrame({
            requestId: harness.lastRangeRequestId(),
            epoch: 1,
            fromOrdinal: ordinal,
            rowIds: [...slice.rowIds],
            messages: [...slice.messages],
          });
          return {
            ...frame,
            range: { ...frame.range, rowContext: slice.rowContext },
          };
        };
        callbacks.onWindowedSnapshot(snapshot);
        complete(before.entries);
        confirmPassiveBody(harness, tailSlice.fromOrdinal, tail);
        callbacks.onWindowedSnapshot(snapshot);
        store.getState().requestTranscriptOrdinal(steerOrdinal);
        const late = response(before, steerOrdinal);
        complete(after.entries);
        store.getState().requestTranscriptOrdinal(assistantOrdinal);
        callbacks.onRange(response(after, assistantOrdinal));
        const current = () => {
          const state = store.getState();
          const record = state.messages.find(
            (record) => record.messageId === "historical-body",
          );
          const window = state.transcriptWindow;
          return {
            image:
              record?.role === "assistant"
                ? record.imageResolutions[0]?.state
                : null,
            followProof: currentWindowCanProveRow(window, window, {
              ordinal: assistantOrdinal,
              key: rowId,
              model: { id: rowId },
            }),
          };
        };
        const expected = { image: "resolved", followProof: true };
        expect(current()).toEqual(expected);
        callbacks.onRange(late);
        expect(current()).toEqual(expected);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each([
    ...(
      [
        "persisted",
        "orphan",
        "consecutive",
        "trailing",
        "missing-slice",
        "independent-user",
        "independent-user-equal",
      ] as const
    ).map((shape) => ({ shape, delivery: "restream" })),
    ...(
      [
        "persisted",
        "consecutive",
        "trailing",
        "independent-user",
        "independent-user-equal",
        "independent-assistant",
      ] as const
    ).map((shape) => ({ shape, delivery: "index update" })),
    { shape: "persisted", delivery: "index update during restream" } as const,
  ])(
    "checks a late $shape range against the historical bodies it carries after $delivery",
    ({ shape, delivery }) => {
      const harness = createWindowedHarness();
      try {
        const callbacks = harness.callbacks();
        const store = harness.handle.store;
        const steer = {
          type: "steer",
          blockId: "steer",
          queueItemId: "steer-queue",
          messageId: "persisted-steer",
          content: { type: "doc" },
          mode: "safe_point",
          status: "completed",
          timestamp: 11,
          sender: null,
        } as const;
        const consecutive = {
          ...steer,
          blockId: "second-steer",
          queueItemId: "second-steer-queue",
          messageId: "second-persisted-steer",
        };
        // A tied timestamp cannot disprove shared persisted-steer ownership.
        const independent = userMessage(
          "independent-user",
          shape === "independent-user-equal" ? 10 : 35,
        );
        const tail = userMessage("tail", 50);
        const barrier = userMessage("tail-budget-barrier", 40);
        if (barrier.role !== "user") throw new Error("expected user fixture");
        const barrierRecord: OpenMessage = {
          ...barrier,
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
                      text: "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES),
                    },
                  ],
                },
              ],
            },
            browserAnnotations: [],
          },
        };
        const otherTurn = assistantWithBlocks(
          "unrelated-assistant",
          35,
          "different-turn",
          [textBlock("other-text", "Another turn")],
        );
        const unrelated =
          shape === "independent-user" || shape === "independent-assistant";
        const view = (resolved: boolean) => {
          const figure = textBlock("figure", "![figure](figure.png)");
          const steers =
            shape === "consecutive" ? [steer, consecutive] : [steer];
          const body = assistantWithBlocks(
            "historical-body",
            10,
            "settled-turn",
            [
              ...(shape === "missing-slice" ? [] : [figure]),
              ...steers,
              ...(shape === "missing-slice" ? [figure] : []),
              ...(shape === "trailing" || shape === "missing-slice"
                ? []
                : [textBlock("ending", "unchanged")]),
            ],
          );
          if (body.role !== "assistant")
            throw new Error("expected assistant fixture");
          const image = {
            source: "figure.png",
            canonicalSource: "figure.png",
            width: 10,
            height: 10,
          };
          const messages = [
            {
              ...body,
              blocksVersion: 1,
              imageResolutions: [
                resolved
                  ? ({
                      ...image,
                      state: "resolved",
                      attachmentHash: "a".repeat(64),
                      mediaType: "image/png",
                    } as const)
                  : ({
                      ...image,
                      state: "consent-required",
                      attachmentHash: null,
                      mediaType: null,
                    } as const),
              ],
            },
            ...(shape === "orphan"
              ? []
              : steers.map((entry) =>
                  userMessage(entry.messageId, entry.timestamp),
                )),
            ...(shape === "independent-user" ||
            shape === "independent-user-equal"
              ? [independent]
              : []),
            ...(shape === "independent-assistant" ? [otherTurn] : []),
            barrierRecord,
            tail,
          ];
          const input = {
            chatId: CHAT_ID,
            activeTurnId: null,
            messages,
            events: [],
          };
          const rows = projectTranscriptRows(input);
          const entries = buildRowSkeleton(input, () => "", null);
          const lookup = buildTranscriptRecordLookup(messages, []);
          return { rows, entries, lookup };
        };
        const before = view(false);
        const after = view(true);
        const assistantOrdinal = before.rows.findIndex(
          (row) =>
            row.source.kind === "assistant-slice" &&
            row.source.blockIds.includes("figure"),
        );
        let steerId: string = steer.messageId;
        if (shape === "consecutive") steerId = consecutive.messageId;
        if (shape === "orphan") steerId = "steer:steer-queue";
        let targetId: string = steerId;
        let targetKind = "steer";
        if (
          shape === "independent-user" ||
          shape === "independent-user-equal"
        ) {
          targetId = independent.messageId;
          targetKind = "user";
        } else if (shape === "independent-assistant") {
          targetId = assistantRowId("different-turn");
          targetKind = "assistant-slice";
        }
        const targetOrdinal = before.rows.findIndex(
          (row) => row.rowId === targetId,
        );
        const rowId = before.entries[assistantOrdinal].rowId;
        expect(before.rows[targetOrdinal].source.kind).toBe(targetKind);
        expect(before.entries[targetOrdinal]).toEqual(
          after.entries[targetOrdinal],
        );
        expect(before.entries[assistantOrdinal].bodyDigest).not.toBe(
          after.entries[assistantOrdinal].bodyDigest,
        );
        const tailSlice = sliceTranscriptTail(
          before.rows,
          before.lookup,
          TRANSCRIPT_TAIL_MAX_BYTES,
          null,
        );
        expect(tailSlice.rowIds).toEqual([tail.messageId]);
        const base = windowedSnapshot({
          epoch: 1,
          rowCount: before.rows.length,
          tailFromOrdinal: tailSlice.fromOrdinal,
          tailMessages: tailSlice.messages,
          accumulatedFileChangeCount: 0,
        });
        const snapshot = {
          ...base,
          snapshot: {
            ...base.snapshot,
            tail: { ...base.snapshot.tail, rowIds: [...tailSlice.rowIds] },
          },
        };
        const chunk = (
          entries: typeof before.entries,
          fromOrdinal: number,
          isFinal: boolean,
        ) =>
          callbacks.onSkeletonChunk({
            kind: "skeletonChunk",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            chunk: { epoch: 1, fromOrdinal, entries: [...entries], isFinal },
          });
        const response = (source: typeof before, ordinal: number) => {
          const request = harness.rangeRequests.findLast(
            (candidate) =>
              candidate.fromOrdinal === ordinal &&
              candidate.toOrdinal === ordinal,
          );
          if (request === undefined) throw new Error("Missing ordinal request");
          expect([request.fromOrdinal, request.toOrdinal]).toEqual([
            ordinal,
            ordinal,
          ]);
          const slice = sliceTranscriptRange(
            source.rows,
            source.lookup,
            { fromOrdinal: ordinal, toOrdinal: ordinal, maxBytes: 1024 * 1024 },
            null,
          );
          expect(slice.incompleteRowIds).toEqual([]);
          const messageIds = slice.messages.map((message) => message.messageId);
          if (source.rows[ordinal].source.kind === "user") {
            expect(messageIds).toEqual([independent.messageId]);
          } else if (
            shape === "independent-assistant" &&
            ordinal === targetOrdinal
          ) {
            expect(messageIds).toEqual([otherTurn.messageId]);
          } else {
            expect(messageIds).toContain("historical-body");
          }
          const frame = rangeFrame({
            requestId: request.requestId,
            epoch: 1,
            fromOrdinal: ordinal,
            rowIds: [...slice.rowIds],
            messages: [...slice.messages],
          });
          return {
            ...frame,
            range: { ...frame.range, rowContext: slice.rowContext },
          };
        };
        callbacks.onWindowedSnapshot(snapshot);
        const coverage = shape === "missing-slice" ? assistantOrdinal : 0;
        if (shape === "missing-slice") {
          chunk(before.entries.slice(0, coverage), 0, false);
          expect(
            store.getState().transcriptWindow.skeleton[assistantOrdinal],
          ).toBeUndefined();
        } else {
          chunk(before.entries, 0, true);
          confirmPassiveBody(harness, tailSlice.fromOrdinal, tail);
          if (delivery !== "index update")
            callbacks.onWindowedSnapshot(snapshot);
        }
        store.getState().requestTranscriptOrdinal(targetOrdinal);
        const late = response(before, targetOrdinal);
        if (delivery !== "restream") {
          callbacks.onIndexChanged(
            indexChangedFrame({
              epoch: 1,
              indexRevision: 1,
              rowCount: after.entries.length,
              changes: [
                {
                  type: "updated",
                  entries: after.entries.flatMap((entry, ordinal) =>
                    entry.bodyDigest !== before.entries[ordinal].bodyDigest
                      ? [{ ordinal, entry }]
                      : [],
                  ),
                },
              ],
            }),
          );
          expect(store.getState().transcriptWindow.indexRevision).toBe(1);
        }
        if (delivery !== "index update") {
          chunk(after.entries.slice(coverage), coverage, true);
        }
        if (shape === "missing-slice") {
          store.getState().requestTranscriptOrdinal(null);
          confirmPassiveBody(harness, tailSlice.fromOrdinal, tail);
        }
        store.getState().requestTranscriptOrdinal(assistantOrdinal);
        callbacks.onRange(response(after, assistantOrdinal));
        const current = () => {
          const state = store.getState();
          const record = state.messages.find(
            (record) => record.messageId === "historical-body",
          );
          const window = state.transcriptWindow;
          return {
            image:
              record?.role === "assistant"
                ? record.imageResolutions[0]?.state
                : null,
            followProof: currentWindowCanProveRow(window, window, {
              ordinal: assistantOrdinal,
              key: rowId,
              model: { id: rowId },
            }),
          };
        };
        const expected = { image: "resolved", followProof: true };
        expect(current()).toEqual(expected);
        callbacks.onRange(late);
        expect(current()).toEqual(expected);
        const targetIsSeated = () =>
          store
            .getState()
            .transcriptWindow.spans.some((span) =>
              span.rowIds.includes(targetId),
            );
        expect(targetIsSeated()).toBe(unrelated);
        if (!unrelated) {
          store.getState().requestTranscriptOrdinal(targetOrdinal);
          callbacks.onRange(response(after, targetOrdinal));
          expect(targetIsSeated()).toBe(true);
          expect(current()).toEqual(expected);
        }
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("keeps a drawn tail and stops revalidation after an empty current response", () => {
    const harness = createWindowedHarness();
    try {
      const callbacks = harness.callbacks();
      const message = userMessage("reader", 1);
      callbacks.onWindowedSnapshot(
        windowedSnapshot({
          epoch: 1,
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [message],
          accumulatedFileChangeCount: 0,
        }),
      );
      const entries = buildRowSkeleton(
        {
          chatId: CHAT_ID,
          activeTurnId: null,
          messages: [message],
          events: [],
        },
        () => "",
        null,
      );
      callbacks.onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 1,
          fromOrdinal: 0,
          entries: [...entries],
          isFinal: true,
        },
      });
      expect(harness.rangeRequests).toHaveLength(0);
      const state = harness.handle.store;
      state.getState().requestPassiveFollowBodyProof(0, "reader");
      const request = harness.rangeRequests[0];
      expect(request).toMatchObject({ fromOrdinal: 0, toOrdinal: 0 });
      const empty = sliceTranscriptRange(
        [],
        buildTranscriptRecordLookup([], []),
        request,
        null,
      );
      callbacks.onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          ...empty,
          requestId: request.requestId,
          epoch: request.epoch,
          rowIds: [...empty.rowIds],
          incompleteRowIds: [...empty.incompleteRowIds],
          messages: [...empty.messages],
          events: [...empty.events],
        },
      });
      const window = state.getState().transcriptWindow;
      expect(harness.rangeRequests).toHaveLength(1);
      expect(state.getState().messages).toEqual([message]);
      expect(
        currentWindowCanProveRow(window, window, {
          key: message.messageId,
          ordinal: 0,
          model: { id: message.messageId },
        }),
      ).toBe(false);
    } finally {
      harness.handle.dispose();
    }
  });

  it.each([false, true])(
    "keeps an unavailable declaration after turn end but requires a current request: overtaken=%s",
    (overtaken) => {
      const harness = createWindowedHarness();
      try {
        const callbacks = harness.callbacks();
        const assistantId = assistantRowId("t-9");
        const specialRowIds = new Map([
          [10, assistantId],
          [39, "tail"],
        ]);
        callbacks.onWindowedSnapshot(
          windowedSnapshot({
            epoch: 1,
            rowCount: 40,
            tailFromOrdinal: 39,
            tailMessages: [userMessage("tail", 39)],
            accumulatedFileChangeCount: 0,
          }),
        );
        callbacks.onSkeletonChunk({
          kind: "skeletonChunk",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          chunk: {
            epoch: 1,
            fromOrdinal: 0,
            isFinal: true,
            entries: Array.from({ length: 40 }, (_unused, ordinal) => ({
              rowId: specialRowIds.get(ordinal) ?? `row-${ordinal}`,
              role: ordinal === 10 ? "assistant" : "user",
              createdAt: ordinal,
              byteLength: 64,
              bodyDigest: `d${ordinal}`,
            })),
          },
        });
        confirmPassiveBody(harness, 39, userMessage("tail", 39));
        raiseActiveTurn(callbacks, "t-9");
        const store = harness.handle.store;
        store.getState().reportVisibleTranscriptRange({
          fromOrdinal: 9,
          toOrdinal: 11,
        });
        const requestId = harness.lastRangeRequestId();
        if (overtaken) callbacks.onIndexChanged(streamingRowEcho(1));
        completeActiveTurn(callbacks);
        expect(store.getState().activeTurn).toBe(null);

        const answer = rangeFrame({
          requestId,
          epoch: 1,
          fromOrdinal: 9,
          rowIds: ["row-9", assistantId],
          messages: [userMessage("row-9", 9)],
        });
        callbacks.onRange({
          ...answer,
          range: { ...answer.range, incompleteRowIds: [assistantId] },
        });

        const window = store.getState().transcriptWindow;
        expect(window.unavailableRowIds).toEqual([assistantId]);
        expect(
          planTranscriptHydration(
            window,
            { fromOrdinal: 10, toOrdinal: 11 },
            [],
          ),
        ).toBeNull();
        expect(
          currentWindowCanProveRow(window, window, {
            ordinal: 9,
            key: "row-9",
            model: { id: "row-9" },
          }),
        ).toBe(true);
        expect(
          currentWindowCanProveUnavailable(window, window, {
            ordinal: 10,
            key: assistantId,
          }),
        ).toBe(!overtaken);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each([false, true])(
    "does not use a prior stream's same assistant digest to certify a stale positional restream (partial=%s)",
    (partial) => {
      const harness = createWindowedHarness();
      try {
        const callbacks = harness.callbacks();
        const reader = userMessage("retained-reader", 1);
        const prompt = userMessage("retained-prompt", 2);
        const old = assistantWithBlocks("retained-answer", 3, "t-9", [
          textBlock("b", "Older positional answer"),
        ]);
        const latest = assistantWithBlocks("retained-answer", 3, "t-9", [
          textBlock("b", "Current indexed answer"),
        ]);
        const published = {
          ...latest,
          usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
        };
        const input = {
          chatId: CHAT_ID,
          activeTurnId: "t-9",
          events: [],
          messages: [reader, prompt, old],
        };
        const rows = projectTranscriptRows(input);
        const oldEntries = buildRowSkeleton(input, () => "", null);
        const prior = buildRowSkeleton(
          { ...input, messages: [reader, prompt, latest] },
          () => "",
          null,
        );
        const current = buildRowSkeleton(
          { ...input, messages: [reader, prompt, published] },
          () => "",
          null,
        );
        const target = current[2];
        expect(prior[2].bodyDigest).toBe(target.bodyDigest);
        expect(prior[2]).not.toEqual(target);
        expect(oldEntries[2].bodyDigest).not.toBe(target.bodyDigest);
        const chunk = (
          fromOrdinal: number,
          entries: typeof current,
          isFinal: boolean,
        ) =>
          callbacks.onSkeletonChunk({
            kind: "skeletonChunk",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            chunk: { epoch: 1, fromOrdinal, entries: [...entries], isFinal },
          });
        const baseline = windowedSnapshot({
          epoch: 1,
          rowCount: 3,
          tailFromOrdinal: 0,
          tailMessages: [reader, prompt],
          accumulatedFileChangeCount: 0,
        });
        const { rowIds: warmIds, ...warmTail } = sliceTranscriptTail(
          projectTranscriptRows({
            ...input,
            messages: [reader, prompt, latest],
          }),
          buildTranscriptRecordLookup([reader, prompt], []),
          TRANSCRIPT_TAIL_MAX_BYTES,
          null,
        );
        callbacks.onWindowedSnapshot({
          ...baseline,
          snapshot: {
            ...baseline.snapshot,
            tail: {
              ...warmTail,
              rowIds: [...warmIds],
              incompleteRowIds: [...warmTail.incompleteRowIds],
              messages: [...warmTail.messages],
              events: [...warmTail.events],
            },
          },
        });
        chunk(0, prior, true);
        const store = harness.handle.store;
        expect(store.getState().transcriptWindow.skeletonComplete).toBe(true);
        expect(
          store
            .getState()
            .messages.some((message) => message.role === "assistant"),
        ).toBe(false);

        const { rowIds, ...tail } = sliceTranscriptTail(
          rows,
          buildTranscriptRecordLookup(
            partial ? [reader, prompt] : [reader, prompt, old],
            [],
          ),
          TRANSCRIPT_TAIL_MAX_BYTES,
          null,
        );
        expect(rowIds).toEqual(current.map((entry) => entry.rowId));
        expect(tail.incompleteRowIds).toEqual(partial ? [target.rowId] : []);
        callbacks.onWindowedSnapshot({
          ...baseline,
          snapshot: {
            ...baseline.snapshot,
            tail: {
              ...tail,
              incompleteRowIds: [...tail.incompleteRowIds],
              messages: [...tail.messages],
              events: [...tail.events],
            },
          },
        });
        chunk(0, current.slice(0, 2), false);
        const prefix = store.getState().transcriptWindow;
        expect(prefix.skeletonStreamCoveredThrough).toBe(2);
        expect(prefix.skeleton[2]).toEqual(prior[2]);
        raiseActiveTurn(callbacks, "t-9");
        const revision = store.getState().transcriptWindow.indexRevision + 1;
        callbacks.onIndexChanged(
          indexChangedFrame({
            epoch: 1,
            indexRevision: revision,
            rowCount: 3,
            changes: [
              { type: "updated", entries: [{ ordinal: 2, entry: target }] },
            ],
          }),
        );
        expect(store.getState().transcriptWindow.indexRevision).toBe(revision);
        expect(store.getState().transcriptWindow.skeleton[2]).toEqual(target);
        completeActiveTurn(callbacks);
        chunk(2, [target], true);
        const state = store.getState();
        const window = state.transcriptWindow;
        expect(state.activeTurn).toBeNull();
        expect(state.snapshotLoaded).toBe(true);
        expect(window.skeletonComplete).toBe(true);
        const proofRow = {
          ordinal: 2,
          key: target.rowId,
          model: { id: target.rowId },
        };
        const pending = planTranscriptHydration(
          window,
          { fromOrdinal: 2, toOrdinal: 3 },
          [],
        );
        const body = state.messages.find(
          (message) => message.role === "assistant",
        );
        const observed = {
          body: body?.blocks,
          declared: window.unavailableRowIds,
          provesRow: currentWindowCanProveRow(window, window, proofRow),
          provesAbsence: currentWindowCanProveUnavailable(
            window,
            window,
            proofRow,
          ),
          pending,
        };
        expect(observed.provesRow).toBe(false);
        expect(observed.provesAbsence).toBe(false);
        expect(observed.declared).toEqual([]);
        expect(observed.pending).toEqual({ fromOrdinal: 2, toOrdinal: 3 });
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each(["incomplete", "empty", "rebuild"] as const)(
    "deduplicates a hidden fenced ordinal read (%s)",
    (scenario) => {
      const harness = createWindowedHarness();
      try {
        const callbacks = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("hidden-reader", 1);
        const reply = assistantWithBlocks("hidden-answer", 2, "t-9", [
          textBlock("b", "Only internal prose"),
        ]);
        const updated = assistantWithBlocks("hidden-answer", 2, "t-9", [
          textBlock("b", "New internal prose"),
        ]);
        const latest = userMessage("hidden-latest", 3);
        const input = {
          chatId: CHAT_ID,
          activeTurnId: null,
          messages: [reader, reply, latest],
          events: [],
        };
        const prior = buildRowSkeleton(input, () => "", null);
        const changed = { ...input, messages: [reader, updated, latest] };
        const index = buildRowSkeleton(changed, () => "", null);
        const snapshot = windowedSnapshot({
          epoch: 1,
          rowCount: 3,
          tailFromOrdinal: 0,
          tailMessages: input.messages,
          accumulatedFileChangeCount: 0,
        });
        const chunk = (entries: typeof prior) =>
          callbacks.onSkeletonChunk({
            kind: "skeletonChunk",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            chunk: {
              epoch: 1,
              fromOrdinal: 0,
              entries: [...entries],
              isFinal: true,
            },
          });
        callbacks.onWindowedSnapshot(snapshot);
        chunk(prior);
        confirmPassiveBody(harness, 2, latest);
        callbacks.onWindowedSnapshot(snapshot);
        chunk(index);
        const fenced = store.getState().transcriptWindow;
        const id = index[1].rowId;
        expect(fenced.passiveFollowBodyFences.get(1)).toBe(id);
        expect(
          planTranscriptHydration(fenced, { fromOrdinal: 0, toOrdinal: 3 }, []),
        ).toBeNull();

        const before = harness.rangeRequests.length;
        store.getState().requestPassiveFollowBodyProof(1, "reader");
        store.getState().requestPassiveFollowBodyProof(1, "reader");
        expect(harness.rangeRequests).toHaveLength(before + 1);
        const request = harness.rangeRequests.at(-1);
        if (request === undefined)
          throw new Error("expected hidden body request");
        expect(request).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
        const unavailable = sliceTranscriptRange(
          scenario === "incomplete" ? projectTranscriptRows(changed) : [],
          buildTranscriptRecordLookup([reader, latest], []),
          request,
          null,
        );
        expect(unavailable.incompleteRowIds).toEqual(
          scenario === "incomplete" ? [id] : [],
        );
        callbacks.onRange({
          kind: "range",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          range: {
            ...unavailable,
            requestId: request.requestId,
            epoch: request.epoch,
            rowIds: [...unavailable.rowIds],
            incompleteRowIds: [...unavailable.incompleteRowIds],
            messages: [...unavailable.messages],
            events: [...unavailable.events],
          },
        });
        expect(store.getState().transcriptWindow.unavailableRowIds).toEqual(
          scenario === "incomplete" ? [id] : [],
        );
        store.getState().requestPassiveFollowBodyProof(1, "reader");
        store.getState().requestPassiveFollowBodyProof(1, "reader");
        expect(harness.rangeRequests).toHaveLength(before + 1);
        if (scenario === "rebuild") {
          callbacks.onWindowedSnapshot(snapshot);
          chunk(index);
          const countAfterRebuild = harness.rangeRequests.length;
          store.getState().requestPassiveFollowBodyProof(1, "reader");
          const newRequest = harness.rangeRequests.at(-1);
          expect(harness.rangeRequests).toHaveLength(countAfterRebuild + 1);
          expect(newRequest).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
          if (newRequest === undefined)
            throw new Error("Expected fresh request");
          callbacks.onRange({
            kind: "range",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            range: {
              ...unavailable,
              requestId: request.requestId,
              epoch: request.epoch,
              rowIds: [],
              incompleteRowIds: [],
              messages: [],
              events: [],
            },
          });
          expect(harness.rangeRequests.at(-1)).toBe(newRequest);
        }
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each([
    { named: false, signal: "none", expected: true },
    { named: true, signal: "echo", expected: false },
    { named: false, signal: "echo-plus-delta", expected: false },
    { named: false, signal: "echo", expected: false },
  ])(
    "keeps the accepted active write ahead of staged absence ($named, $signal)",
    ({ named, signal, expected }) => {
      const harness = createWindowedHarness();
      try {
        const callbacks = harness.callbacks();
        const reader = userMessage("echo-reader", 1);
        const prompt = userMessage("echo-prompt", 2);
        const oldAnswer = assistantWithBlocks("echo-answer", 3, "t-9", [
          textBlock("b-1", "Old answer"),
        ]);
        const latest = assistantWithBlocks("echo-answer", 3, "t-9", [
          textBlock("b-1", "Current answer"),
        ]);
        const input = {
          chatId: CHAT_ID,
          activeTurnId: "t-9",
          events: [],
          messages: [reader, prompt, oldAnswer],
        };
        const rows = projectTranscriptRows(input);
        const preview = () => "Preview";
        const oldEntries = buildRowSkeleton(input, preview, null);
        const entries = buildRowSkeleton(
          { ...input, messages: [reader, prompt, latest] },
          preview,
          null,
        );
        const { rowIds, ...tail } = sliceTranscriptTail(
          rows,
          buildTranscriptRecordLookup([reader, prompt], []),
          TRANSCRIPT_TAIL_MAX_BYTES,
          null,
        );
        expect(rowIds).toEqual([
          reader.messageId,
          prompt.messageId,
          assistantRowId("t-9"),
        ]);
        expect(tail.incompleteRowIds).toEqual([assistantRowId("t-9")]);
        expect(oldEntries[2].bodyDigest).not.toBe(entries[2].bodyDigest);

        const snapshot = (rowCount: number) =>
          windowedSnapshot({
            epoch: 1,
            rowCount,
            tailFromOrdinal: 0,
            tailMessages: [reader, prompt],
            accumulatedFileChangeCount: 0,
          });
        const chunk = (
          fromOrdinal: number,
          part: typeof entries,
          isFinal: boolean,
        ) =>
          callbacks.onSkeletonChunk({
            kind: "skeletonChunk",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            chunk: { epoch: 1, fromOrdinal, entries: [...part], isFinal },
          });
        callbacks.onWindowedSnapshot(snapshot(2));
        chunk(0, oldEntries.slice(0, 2), true);
        const replacement = snapshot(3);
        callbacks.onWindowedSnapshot({
          ...replacement,
          snapshot: {
            ...replacement.snapshot,
            tail: {
              ...tail,
              ...(named ? { rowIds: [...rowIds] } : {}),
              incompleteRowIds: [...tail.incompleteRowIds],
              messages: [...tail.messages],
              events: [...tail.events],
            },
          },
        });
        chunk(0, entries.slice(0, 2), false);
        raiseActiveTurn(callbacks, "t-9");
        const state = harness.handle.store;
        expect(state.getState().activeTurn?.turnId).toBe("t-9");
        if (signal !== "none") {
          const revision = state.getState().transcriptWindow.indexRevision + 1;
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            indexRevision: revision,
            rowCount: 3,
            changes: [
              { type: "updated", entries: [{ ordinal: 2, entry: entries[2] }] },
            ],
          });
          expect(state.getState().transcriptWindow.indexRevision).toBe(
            revision,
          );
        }
        if (signal === "echo-plus-delta")
          streamTextDelta(harness, "Observed body write");
        completeActiveTurn(callbacks);
        chunk(2, [(signal === "none" ? oldEntries : entries)[2]], true);
        const settled = state.getState();
        expect(settled.activeTurn).toBeNull();
        expect(settled.snapshotLoaded).toBe(true);
        const window = settled.transcriptWindow;
        expect(window.skeletonComplete).toBe(true);
        const proof = currentWindowCanProveUnavailable(window, window, {
          key: rowIds[2],
          ordinal: 2,
        });
        expect(proof).toBe(expected);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("rejects an earlier sibling range after a staged positional turn receives its first update", () => {
    const harness = createWindowedHarness();
    try {
      const callbacks = harness.callbacks();
      const reader = userMessage("indexed-reader", 1);
      const steerBase = userMessage("staged-steer", 4);
      if (steerBase.role !== "user") throw new Error("expected user fixture");
      const steer: OpenMessage = {
        ...steerBase,
        role: "user",
        message: {
          kind: "user",
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "s".repeat(1_000) }],
              },
            ],
          },
          browserAnnotations: [],
        },
      };
      const assistant = (text: string) =>
        assistantWithBlocks("assistant-10", 3, "t-9", [
          { ...textBlock("b-1", "a".repeat(4_000)), timestamp: 3 },
          {
            type: "steer",
            blockId: "staged-steer-block",
            timestamp: 4,
            status: "completed",
            queueItemId: "staged-steer-queue",
            messageId: steer.messageId,
            content: { type: "doc" },
            mode: "safe_point",
            sender: null,
          },
          { ...textBlock("staged-last", text), timestamp: 5 },
        ]);
      const previous = assistant("Before the index update");
      const latest = assistant("Current last slice");
      const input = {
        chatId: CHAT_ID,
        activeTurnId: "t-9",
        events: [],
        messages: [reader, previous, steer],
      };
      const current = { ...input, messages: [reader, latest, steer] };
      const oldEntries = buildRowSkeleton(input, () => "", null);
      const entries = buildRowSkeleton(current, () => "", null);
      const rows = projectTranscriptRows(input);
      const lookup = buildTranscriptRecordLookup(input.messages, []);
      // Find the hard byte boundary where just the last slice fits. Its
      // preceding steer shares the same records and costs one more row id.
      let budget = 0;
      let ceiling = TRANSCRIPT_TAIL_MAX_BYTES;
      while (budget < ceiling) {
        const middle = Math.floor((budget + ceiling) / 2);
        if (sliceTranscriptTail(rows, lookup, middle, null).rowIds.length === 0)
          budget = middle + 1;
        else ceiling = middle;
      }
      const { rowIds, ...tail } = sliceTranscriptTail(
        rows,
        lookup,
        budget,
        null,
      );
      expect(entries.map(({ rowId }) => rowId)).toEqual([
        reader.messageId,
        assistantSliceRowId("t-9", 0, true),
        steer.messageId,
        assistantSliceRowId("t-9", 1, true),
      ]);
      expect(rowIds).toEqual([entries[3].rowId]);
      expect(tail.fromOrdinal).toBe(3);
      expect(tail.incompleteRowIds).toEqual([]);
      expect(entries[3].bodyDigest).not.toBe(oldEntries[3].bodyDigest);

      const start = windowedSnapshot({
        epoch: 1,
        rowCount: 4,
        tailFromOrdinal: 3,
        tailMessages: tail.messages,
        accumulatedFileChangeCount: 0,
      });
      callbacks.onWindowedSnapshot({
        ...start,
        snapshot: {
          ...start.snapshot,
          tail: {
            ...tail,
            messages: [...tail.messages],
            events: [...tail.events],
            incompleteRowIds: [...tail.incompleteRowIds],
          },
        },
      });
      const chunk = (
        fromOrdinal: number,
        part: typeof entries,
        isFinal: boolean,
      ) =>
        callbacks.onSkeletonChunk({
          kind: "skeletonChunk",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          chunk: { epoch: 1, fromOrdinal, entries: [...part], isFinal },
        });
      chunk(0, entries.slice(0, 3), false);
      raiseActiveTurn(callbacks, "t-9");
      const store = harness.handle.store;
      store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 2, toOrdinal: 3 });
      const pending = harness.rangeRequests.at(-1);
      expect(pending).toMatchObject({ fromOrdinal: 2, toOrdinal: 2 });
      if (pending === undefined) throw new Error("expected a sibling range");
      callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        indexRevision: 1,
        rowCount: 4,
        changes: [
          { type: "updated", entries: [{ ordinal: 3, entry: entries[3] }] },
        ],
      });
      callbacks.onRange(
        rangeFrame({
          requestId: pending.requestId,
          epoch: 1,
          fromOrdinal: 2,
          rowIds: [steer.messageId],
          messages: [previous, steer],
        }),
      );
      expect(
        store
          .getState()
          .transcriptWindow.spans.some((span) =>
            span.rowIds.includes(steer.messageId),
          ),
      ).toBe(false);
      chunk(3, [oldEntries[3]], true);
      const settle = store.getState().transcriptWindow;
      expect(settle.skeleton[3]).toEqual(entries[3]);
      expect(settle.records.messages.has(previous.messageId)).toBe(false);
      const retry = harness.rangeRequests.at(-1);
      expect(retry).toMatchObject({ toOrdinal: 3 });
      if (retry === undefined) throw new Error("expected a retry");
      const served = sliceTranscriptRange(
        projectTranscriptRows(current),
        buildTranscriptRecordLookup(current.messages, []),
        retry,
        null,
      );
      callbacks.onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          ...served,
          requestId: retry.requestId,
          epoch: 1,
          rowIds: [...served.rowIds],
          messages: [...served.messages],
          events: [...served.events],
          incompleteRowIds: [...served.incompleteRowIds],
        },
      });
      expect(
        blockOf(
          store
            .getState()
            .transcriptWindow.records.messages.get(latest.messageId)?.record,
          "staged-last",
        ),
      ).toEqual({
        ...textBlock("staged-last", "Current last slice"),
        timestamp: 5,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it("retires admitted unavailable proof when a later live write overtakes it", () => {
    const harness = createWindowedHarness();
    try {
      const callbacks = harness.callbacks();
      const finalRow = assistantRowId("t-9");
      callbacks.onWindowedSnapshot(
        windowedSnapshot({
          epoch: 1,
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("reader", 1)],
          accumulatedFileChangeCount: 0,
        }),
      );
      callbacks.onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 1,
          fromOrdinal: 0,
          isFinal: true,
          entries: [
            {
              rowId: "reader",
              role: "user",
              createdAt: 1,
              byteLength: 64,
              bodyDigest: "a",
            },
          ],
        },
      });
      confirmPassiveBody(harness, 0, userMessage("reader", 1));
      raiseActiveTurn(callbacks, "t-9");
      callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        indexRevision: 1,
        rowCount: 2,
        changes: [
          {
            type: "appended",
            entries: [
              {
                rowId: finalRow,
                role: "assistant",
                createdAt: 2,
                byteLength: 64,
                bodyDigest: "b",
              },
            ],
          },
        ],
      });
      const answer = rangeFrame({
        requestId: harness.lastRangeRequestId(),
        epoch: 1,
        fromOrdinal: 1,
        rowIds: [finalRow],
        messages: [],
      });
      callbacks.onRange({
        ...answer,
        range: {
          ...answer.range,
          incompleteRowIds: [finalRow],
          reachedEnd: true,
        },
      });
      const store = harness.handle.store;
      const unavailableEvidence = () => {
        const window = store.getState().transcriptWindow;
        return currentWindowCanProveUnavailable(window, window, {
          ordinal: 1,
          key: finalRow,
        });
      };
      const hiddenTailEvidence = () => {
        const window = store.getState().transcriptWindow;
        return currentWindowCanProveRow(window, window, {
          ordinal: 0,
          key: "reader",
          model: { id: "reader" },
        });
      };
      expect(store.getState().snapshotLoaded).toBe(true);
      expect(unavailableEvidence()).toBe(true);
      expect(hiddenTailEvidence()).toBe(true);

      // A real interactive write to the missing turn outruns its index echo.
      streamTextDelta(harness, "received after the range");
      expect(store.getState().activeTurn?.turnId).toBe("t-9");
      expect
        .soft([unavailableEvidence(), hiddenTailEvidence()])
        .toEqual([false, false]);
      completeActiveTurn(callbacks);
      expect(store.getState().activeTurn).toBe(null);
      expect
        .soft([unavailableEvidence(), hiddenTailEvidence()])
        .toEqual([false, false]);
      expect(
        planTranscriptHydration(store.getState().transcriptWindow, null, []),
      ).toBe(null);
      callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        indexRevision: 2,
        rowCount: 2,
        changes: [
          {
            type: "updated",
            entries: [
              {
                ordinal: 1,
                entry: {
                  rowId: finalRow,
                  role: "assistant",
                  createdAt: 2,
                  byteLength: 70,
                  bodyDigest: "c",
                },
              },
            ],
          },
        ],
      });
      expect([unavailableEvidence(), hiddenTailEvidence()]).toEqual([
        false,
        false,
      ]);

      const freshRequestId = harness.lastRangeRequestId();
      expect(freshRequestId).not.toBe(answer.range.requestId);
      const fresh = rangeFrame({
        requestId: freshRequestId,
        epoch: 1,
        fromOrdinal: 1,
        rowIds: [finalRow],
        messages: [],
      });
      callbacks.onRange({
        ...fresh,
        range: {
          ...fresh.range,
          incompleteRowIds: [finalRow],
          reachedEnd: true,
        },
      });
      expect([unavailableEvidence(), hiddenTailEvidence()]).toEqual([
        true,
        true,
      ]);
    } finally {
      harness.handle.dispose();
    }
  });

  it.each(
    (
      [
        { kind: "steer", withhold: true },
        { kind: "user", withhold: true },
        { kind: "assistant-slice", withhold: false },
        { kind: "forked-chat-link", withhold: false },
        { kind: "notification-anchor", withhold: false },
        { kind: "stopped-turn", withhold: false },
      ] as const
    ).flatMap((spec) => [
      { ...spec, whilePending: false },
      { ...spec, whilePending: true },
    ]),
  )(
    "retires an unavailable $kind only when it may depend on the written turn (in-flight write: $whilePending)",
    ({ kind, withhold, whilePending }) => {
      const harness = createWindowedHarness();
      try {
        const callbacks = harness.callbacks();
        const reader = userMessage("reader", 1);
        const tailUser = userMessage("tail-user", 4);
        const steer = assistantWithBlocks("steer-reply", 2, "t-9", [
          {
            type: "steer",
            blockId: "steering",
            queueItemId: "steer-queue",
            messageId: tailUser.messageId,
            content: { type: "doc" },
            mode: "safe_point",
            status: "completed",
            timestamp: 4,
            sender: null,
          },
        ]);
        const unrelated = assistantWithBlocks("older-reply", 2, "other-turn", [
          textBlock("older-text", "A different turn"),
        ]);
        const fork: OpenChatEvent = {
          eventId: "fork",
          type: "chat.forked",
          timestamp: 4,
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
            sourceChatId: "source-chat",
            sourceHostId: "source-host",
          },
        };
        const eventByKind = new Map<string, OpenChatEvent>([
          ["forked-chat-link", fork],
          [
            "notification-anchor",
            {
              ...fork,
              eventId: "unavailable-notice",
              type: "send.failed",
              message: "Network error",
              metadata: { notificationAnchor: true, code: "ECONNRESET" },
            },
          ],
          [
            "stopped-turn",
            {
              ...fork,
              eventId: "unavailable-stop",
              type: "turn.stopped",
              turnId: "previously-stopped",
              messageId: reader.messageId,
              metadata: null,
            },
          ],
        ]);
        const event = eventByKind.get(kind);
        const input = {
          chatId: CHAT_ID,
          activeTurnId: "t-9",
          messages: [
            reader,
            ...(kind === "steer" ? [steer, tailUser] : []),
            ...(kind === "user" ? [tailUser] : []),
            ...(kind === "assistant-slice" ? [unrelated] : []),
          ],
          events: event === undefined ? [] : [event],
        };
        const rows = projectTranscriptRows(input);
        const entries = buildRowSkeleton(input, () => "", null);
        expect(entries).toHaveLength(2);
        const [readerEntry, tailEntry] = entries;
        expect(rows[1]?.source.kind).toBe(kind);
        if (kind === "steer" || kind === "user") {
          expect(tailEntry.rowId).toBe(tailUser.messageId);
          expect(tailEntry.role).toBe("user");
        }
        const served = sliceTranscriptRange(
          rows,
          buildTranscriptRecordLookup(
            kind === "steer" ? [reader, tailUser] : [reader],
            [],
          ),
          { fromOrdinal: 1, toOrdinal: 1, maxBytes: 100_000 },
          null,
        );
        expect(served.incompleteRowIds).toEqual([tailEntry.rowId]);

        callbacks.onWindowedSnapshot(
          windowedSnapshot({
            epoch: 1,
            rowCount: 1,
            tailFromOrdinal: 0,
            tailMessages: [reader],
            accumulatedFileChangeCount: 0,
          }),
        );
        callbacks.onSkeletonChunk({
          kind: "skeletonChunk",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          chunk: {
            epoch: 1,
            fromOrdinal: 0,
            isFinal: true,
            entries: [readerEntry],
          },
        });
        confirmPassiveBody(harness, 0, reader);
        raiseActiveTurn(callbacks, "t-9");
        callbacks.onIndexChanged(
          indexChangedFrame({
            epoch: 1,
            indexRevision: 1,
            rowCount: 2,
            changes: [{ type: "appended", entries: [tailEntry] }],
          }),
        );

        const declareUnavailable = (requestId: string): void => {
          const frame = rangeFrame({
            requestId,
            epoch: 1,
            fromOrdinal: served.fromOrdinal,
            rowIds: [...served.rowIds],
            messages: [...served.messages],
          });
          callbacks.onRange({
            ...frame,
            range: {
              ...frame.range,
              incompleteRowIds: [...served.incompleteRowIds],
              reachedEnd: true,
            },
          });
        };
        const getProof = () => {
          const window = harness.handle.store.getState().transcriptWindow;
          return [
            currentWindowCanProveUnavailable(window, window, {
              ordinal: 1,
              key: tailEntry.rowId,
            }),
            currentWindowCanProveRow(window, window, {
              ordinal: 0,
              key: reader.messageId,
              model: { id: reader.messageId },
            }),
          ];
        };
        const request = harness.lastRangeRequestId();
        if (whilePending) {
          streamTextDelta(harness, "live write");
          declareUnavailable(request);
        } else {
          declareUnavailable(request);
          expect(getProof()).toEqual([true, true]);
          streamTextDelta(harness, "live write");
        }
        expect.soft(getProof()).toEqual([!withhold, !withhold]);
        completeActiveTurn(callbacks);
        expect.soft(getProof()).toEqual([!withhold, !withhold]);
        expect(
          planTranscriptHydration(
            harness.handle.store.getState().transcriptWindow,
            null,
            [],
          ),
        ).toBeNull();

        callbacks.onIndexChanged(
          indexChangedFrame({
            epoch: 1,
            indexRevision: 2,
            rowCount: 2,
            changes: [
              {
                type: "updated",
                entries: [
                  {
                    ordinal: 1,
                    entry: { ...tailEntry, bodyDigest: "updated-digest" },
                  },
                ],
              },
            ],
          }),
        );
        expect(getProof()).toEqual([false, false]);
        const freshRequest = harness.lastRangeRequestId();
        expect(freshRequest).not.toBe(request);
        declareUnavailable(freshRequest);
        expect(getProof()).toEqual([true, true]);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("a catch-up answer content-equal to the held provisional body closes the gap without another request", () => {
    vi.useFakeTimers();
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");
      harness.handle.store.getState().reportVisibleTranscriptRange({
        fromOrdinal: 10,
        toOrdinal: 11,
      });
      const firstRequestId = harness.lastRangeRequestId();

      // The write was observed while the body was unheld. The host slices
      // the outstanding request after that write, so it already includes it.
      harness.callbacks().onIndexChanged(streamingRowEcho(1));
      harness.callbacks().onRange(
        rangeFrame({
          requestId: firstRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("already includes the write", 2)],
        }),
      );
      expect(harness.rangeRequests).toHaveLength(2);
      const catchUpRequestId = harness.lastRangeRequestId();

      // No write overtakes the catch-up. Its body equals the provisional
      // body, and must certify it rather than asking for another copy.
      harness.callbacks().onRange(
        rangeFrame({
          requestId: catchUpRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("already includes the write", 2)],
        }),
      );

      expect(harness.rangeRequests).toHaveLength(2);
      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.spans.some((span) => span.fromOrdinal === 10),
      ).toBe(true);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("an unchanged sibling record does not veto a changed catch-up record", () => {
    vi.useFakeTimers();
    const harness = createWindowedHarness();
    const prefix = (): OpenMessage =>
      assistantWithBlocks("assistant-prefix", 9, "t-9", [
        textBlock("b-prefix", "constant prefix"),
      ]);
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");
      harness.handle.store.getState().reportVisibleTranscriptRange({
        fromOrdinal: 10,
        toOrdinal: 11,
      });
      const firstRequestId = harness.lastRangeRequestId();
      harness.callbacks().onIndexChanged(streamingRowEcho(1));
      harness.callbacks().onRange(
        rangeFrame({
          requestId: firstRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [prefix(), turnBodyAt("before", 1)],
        }),
      );
      expect(harness.rangeRequests).toHaveLength(2);
      const catchUpRequestId = harness.lastRangeRequestId();

      // The last contributing record is repaired. The earlier record in the
      // same turn did not change and must not veto certification of the set.
      harness.callbacks().onRange(
        rangeFrame({
          requestId: catchUpRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [prefix(), turnBodyAt("before missed", 2)],
        }),
      );

      expect(publishedTurnText(harness)).toBe("before missed");
      expect(harness.rangeRequests).toHaveLength(2);
      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.spans.some((span) => span.fromOrdinal === 10),
      ).toBe(true);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  function startDeferredTailRead(
    harness: WindowedHarness,
    running: boolean,
    tail: string,
  ): { reply: RangeFrame; blocks: AssistantBlocks; rowIds: string[] } {
    const blocks: AssistantBlocks[number][] = [
      textBlock("prefix", "x".repeat(1100000)),
    ];
    for (let n = 0; n < 10; n++) {
      const id = String(n);
      blocks.push(
        {
          type: "steer",
          blockId: "s" + id,
          status: "completed",
          timestamp: 10,
          queueItemId: "q" + id,
          messageId: "u" + id,
          content: { type: "doc" },
          mode: "safe_point",
          sender: null,
        },
        textBlock("next" + id, "reply"),
      );
    }
    if (tail === "steer") {
      blocks.splice(2);
      blocks[0] = textBlock("prefix", "x".repeat(1024 * 1024 - 4096));
    }
    const messages = [assistantWithBlocks("assistant-10", 10, "t-9", blocks)];
    const rows = projectTranscriptRows({
      messages,
      events: [],
      activeTurnId: running ? "t-9" : null,
      chatId: CHAT_ID,
    });
    expect(rows).toHaveLength(tail === "steer" ? 2 : 21);
    const rowIds = rows.map((row) => row.rowId);
    const digests = transcriptRowBodyDigests(rows, { messages, events: [] });
    const start = windowedSnapshot({
      epoch: 1,
      rowCount: rows.length,
      tailFromOrdinal: rows.length,
      tailMessages: [],
      accumulatedFileChangeCount: 0,
    });
    harness.callbacks().onWindowedSnapshot({
      ...start,
      snapshot: {
        ...start.snapshot,
        runStatus: running ? "running" : "idle",
        activeTurn: running ? runningTurn("t-9") : null,
      },
    });
    const skeleton = splitTurnSkeleton();
    harness.callbacks().onSkeletonChunk({
      ...skeleton,
      chunk: {
        ...skeleton.chunk,
        entries: rows.map((row) => ({
          rowId: row.rowId,
          createdAt: 10,
          role:
            row.source.kind === "steer"
              ? ("user" as const)
              : ("assistant" as const),
          byteLength: 128,
          bodyDigest: digests.get(row.rowId) ?? row.rowId,
        })),
      },
    });
    // The newly indexed body supersedes the pre-index request. Its replacement
    // still has a bounded wait and must retry once if no answer arrives.
    expect(harness.rangeRequests).toHaveLength(2);
    const beforeTimeout = harness.rangeRequests.length;
    vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
    expect(harness.rangeRequests).toHaveLength(beforeTimeout + 1);
    const retry = harness.rangeRequests.at(-1);
    if (retry === undefined) throw new Error("Missing deferred retry");
    expect(retry.fromOrdinal).toBe(tail === "steer" ? 0 : 1);
    expect(harness.handle.store.getState().activeTurn).toBeNull();
    if (tail !== "whole") {
      const last = rowIds.length - 1;
      const first = rangeFrame({
        requestId: retry.requestId,
        epoch: 1,
        fromOrdinal: retry.fromOrdinal,
        rowIds: rowIds.slice(retry.fromOrdinal, last),
        messages,
      });
      harness.callbacks().onRange({
        ...first,
        range: { ...first.range, truncatedAtOrdinal: last },
      });
      expect(harness.rangeRequests.at(-1)?.fromOrdinal).toBe(last);
      expect(harness.handle.store.getState().messages).toContainEqual(
        messages[0],
      );
    }
    const pending = harness.rangeRequests.at(-1);
    if (!pending) throw new Error("Missing deferred tail read");
    const reply = rangeFrame({
      requestId: pending.requestId,
      epoch: 1,
      fromOrdinal: pending.fromOrdinal,
      rowIds: rowIds.slice(pending.fromOrdinal),
      messages,
    });
    return { reply, blocks, rowIds };
  }

  function updateDeferredTurn(
    harness: WindowedHarness,
    phase: string,
    rowIds: string[],
  ): void {
    if (phase === "written" || phase === "settled") {
      harness.callbacks().onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "text.delta",
          blockId: "next9",
          timestamp: 11,
          delta: " latest",
        },
      });
    }
    if (phase === "echo") {
      const ordinal = rowIds.length === 2 ? 0 : 20;
      harness.callbacks().onIndexChanged(
        indexChangedFrame({
          epoch: 1,
          rowCount: rowIds.length,
          indexRevision: 1,
          changes: [
            {
              type: "updated",
              entries: [
                {
                  ordinal,
                  entry: {
                    rowId: rowIds[ordinal],
                    createdAt: 10,
                    role: "assistant",
                    byteLength: 128,
                    bodyDigest: "latest",
                  },
                },
              ],
            },
          ],
        }),
      );
    }
    if (phase === "settled") completeActiveTurn(harness.callbacks());
  }

  it.each([
    { phase: "running", tail: "whole" },
    { phase: "idle", tail: "whole" },
    { phase: "written", tail: "whole" },
    { phase: "settled", tail: "whole" },
    { phase: "echo", tail: "whole" },
    { phase: "echo", tail: "split" },
    { phase: "echo", tail: "steer" },
    { phase: "written", tail: "split" },
  ])(
    "limits a deferred snapshot retry to current slices ($phase, tail $tail)",
    ({ phase, tail }) => {
      const running = phase !== "idle";
      vi.useFakeTimers();
      const harness = createWindowedHarness();
      try {
        const { reply, blocks, rowIds } = startDeferredTailRead(
          harness,
          running,
          tail,
        );
        const beforeWrite = harness.rangeRequests.length;
        updateDeferredTurn(harness, phase, rowIds);
        harness
          .callbacks()
          .onRange({ ...reply, range: { ...reply.range, reachedEnd: true } });
        const state = harness.handle.store.getState();
        if (phase === "settled") {
          expect(state.transcriptWindow.spans).toEqual([]);
          expect(harness.rangeRequests).toHaveLength(beforeWrite + 1);
          expect(harness.rangeRequests.at(-1)?.fromOrdinal).toBe(1);
          return;
        }
        if (phase === "echo" || phase === "written") {
          expect(state.transcriptWindow.staleSpans.length).toBeGreaterThan(0);
          const count = beforeWrite + 1;
          expect(harness.rangeRequests).toHaveLength(count);
          const repair = harness.rangeRequests[count - 1];
          if (tail === "whole") raiseActiveTurn(harness.callbacks(), "t-9");
          const updated = assistantWithBlocks(
            "assistant-10",
            10,
            "t-9",
            tail === "steer"
              ? [textBlock("prefix", "latest"), blocks[1]]
              : [...blocks.slice(0, -1), textBlock("next9", "reply latest")],
          );
          harness.callbacks().onRange({
            ...reply,
            range: {
              ...reply.range,
              requestId: repair.requestId,
              fromOrdinal: repair.fromOrdinal,
              rowIds: rowIds.slice(repair.fromOrdinal),
              messages: [updated],
              reachedEnd: true,
            },
          });
          const repaired = harness.handle.store.getState();
          expect(repaired.activeTurn?.turnId).toBe("t-9");
          expect(repaired.messages).toContainEqual(updated);
          expect(harness.rangeRequests).toHaveLength(count);
          if (tail === "steer") {
            // The repair supplied the turn's text via the steer. The earlier
            // assistant row still needs its own range when it comes into view.
            repaired.reportVisibleTranscriptRange({
              fromOrdinal: 0,
              toOrdinal: 2,
            });
            expect(harness.rangeRequests[count]).toMatchObject({
              fromOrdinal: 0,
              toOrdinal: 0,
            });
            harness.callbacks().onRange(
              rangeFrame({
                requestId: harness.rangeRequests[count].requestId,
                epoch: 1,
                fromOrdinal: 0,
                rowIds: [rowIds[0]],
                messages: [updated],
              }),
            );
            expect(harness.handle.store.getState().messages).toContainEqual(
              updated,
            );
            expect(harness.rangeRequests).toHaveLength(count + 1);
          }
          return;
        }
        expect(state.activeTurn?.turnId ?? null).toBe(running ? "t-9" : null);
        expect(state.transcriptWindow.spans[0].fromOrdinal).toBe(
          running ? 1 : 0,
        );
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each(["delta", "echo", "reconnect", "next turn"])(
    "repairs a deferred prefix even when the last row belongs to someone else (%s)",
    (phase) => {
      const harness = createWindowedHarness();
      try {
        const start = windowedSnapshot({
          epoch: 1,
          rowCount: 2,
          tailFromOrdinal: 2,
          tailMessages: [],
          accumulatedFileChangeCount: 0,
        });
        const running: WindowedSnapshotFrame = {
          ...start,
          snapshot: {
            ...start.snapshot,
            runStatus: "running",
            activeTurn: runningTurn("t-9"),
          },
        };
        harness.callbacks().onWindowedSnapshot(running);
        const skeleton = splitTurnSkeleton();
        const rowIds = [assistantRowId("t-9"), "later"];
        const sendIndex = (digest: string): void =>
          harness.callbacks().onSkeletonChunk({
            ...skeleton,
            chunk: {
              ...skeleton.chunk,
              entries: [
                {
                  rowId: rowIds[0],
                  createdAt: 10,
                  role: "assistant",
                  byteLength: 850 * 1024,
                  bodyDigest: digest,
                },
                {
                  rowId: rowIds[1],
                  createdAt: 11,
                  role: "user",
                  byteLength: 300 * 1024,
                  bodyDigest: "later",
                },
              ],
            },
          });
        sendIndex("before");
        // Index arrival replaces the pre-index request before this prefix seats.
        expect(harness.rangeRequests).toHaveLength(2);
        const prefix = rangeFrame({
          requestId: harness.lastRangeRequestId(),
          epoch: 1,
          fromOrdinal: 0,
          rowIds: [rowIds[0]],
          messages: [turnBodyAt("before", 1)],
        });
        harness.callbacks().onRange({
          ...prefix,
          range: { ...prefix.range, truncatedAtOrdinal: 1 },
        });
        expect(harness.rangeRequests).toHaveLength(3);
        expect(publishedTurnText(harness)).toBe("before");
        const last = rangeFrame({
          requestId: harness.lastRangeRequestId(),
          epoch: 1,
          fromOrdinal: 1,
          rowIds: [rowIds[1]],
          messages: [userMessage("later", 11)],
        });
        streamTextDelta(harness, " latest");
        if (phase !== "delta") updateDeferredTurn(harness, "echo", rowIds);
        expect(harness.handle.store.getState().transcriptWindow.spans).toEqual(
          [],
        );
        expect(publishedTurnText(harness)).toBe("before");
        if (phase === "next turn") {
          completeActiveTurn(harness.callbacks());
          raiseActiveTurn(harness.callbacks(), "t-10");
          streamTextDelta(harness, "new turn");
        }
        if (phase === "reconnect") {
          harness.callbacks().onWindowedSnapshot(running);
          sendIndex("latest");
          expect(harness.rangeRequests).toHaveLength(4);
          expect(harness.rangeRequests[3]).toMatchObject({
            fromOrdinal: 0,
            toOrdinal: 1,
          });
          const replacement = rangeFrame({
            requestId: harness.lastRangeRequestId(),
            epoch: 1,
            fromOrdinal: 0,
            rowIds,
            messages: [
              turnBodyAt("before latest", 2),
              userMessage("later", 11),
            ],
          });
          harness.callbacks().onRange({
            ...replacement,
            range: { ...replacement.range, reachedEnd: true },
          });
          expect(publishedTurnText(harness)).toBe("before latest");
          expect(harness.rangeRequests).toHaveLength(4);
          return;
        }
        harness
          .callbacks()
          .onRange({ ...last, range: { ...last.range, reachedEnd: true } });
        harness.handle.store
          .getState()
          .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 2 });
        expect(harness.rangeRequests).toHaveLength(4);
        expect(harness.rangeRequests[3]).toMatchObject({
          fromOrdinal: 0,
          toOrdinal: 0,
        });
        harness.callbacks().onRange(
          rangeFrame({
            requestId: harness.lastRangeRequestId(),
            epoch: 1,
            fromOrdinal: 0,
            rowIds: [rowIds[0]],
            messages: [turnBodyAt("before latest", 2)],
          }),
        );
        expect(publishedTurnText(harness)).toBe("before latest");
        expect(harness.rangeRequests).toHaveLength(4);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("an incomplete steer answer carrying only an unchanged prefix leaves the repair owed", () => {
    const harness = createWindowedHarness();
    try {
      seatSplitTurnTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      // The prefix records project to slice / steer:q-9 / slice; the versionless
      // body is the one the missed write never reached.
      const steerPrefix = () =>
        assistantWithBlocks("assistant-09", 9, "t-9", [
          textBlock("a-1", "constant prefix"),
          {
            type: "steer",
            blockId: "steer-q-9",
            status: "completed",
            timestamp: 9,
            queueItemId: "q-9",
            messageId: "absent-steered-user",
            content: { type: "doc" },
            mode: "safe_point",
            sender: null,
          },
        ]);

      expect(
        projectTranscriptRows({
          messages: [steerPrefix(), versionlessTurnBody("torn")],
          events: [],
          activeTurnId: null,
          chatId: "",
        }).map((row) => row.rowId),
      ).toEqual([
        assistantSliceRowId("t-9", 0, true),
        "steer:q-9",
        assistantSliceRowId("t-9", 1, true),
      ]);

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const firstRequestId = harness.lastRangeRequestId();

      harness.callbacks().onIndexChanged(
        indexChangedFrame({
          epoch: 1,
          rowCount: 40,
          indexRevision: 1,
          changes: [
            {
              type: "updated",
              entries: [
                {
                  ordinal: 10,
                  entry: {
                    rowId: assistantSliceRowId("t-9", 0, true),
                    createdAt: 10,
                    role: "assistant",
                    byteLength: 4096,
                    bodyDigest: "d10-echo",
                  },
                },
              ],
            },
          ],
        }),
      );

      harness.callbacks().onRange(
        rangeFrame({
          requestId: firstRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantSliceRowId("t-9", 0, true)],
          messages: [steerPrefix(), versionlessTurnBody("torn")],
        }),
      );
      expect(harness.rangeRequests).toHaveLength(2);
      const repairRequestId = harness.lastRangeRequestId();
      expect(publishedTurnText(harness)).toBe("torn");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 11, toOrdinal: 12 });
      expect(harness.rangeRequests).toHaveLength(3);
      const steerRequest = harness.rangeRequests[2];
      expect(steerRequest.fromOrdinal).toBeLessThanOrEqual(11);
      expect(steerRequest.toOrdinal).toBeGreaterThanOrEqual(11);

      const records = () =>
        harness.handle.store.getState().transcriptWindow.records.messages;
      const servedAtBefore = {
        a: records().get("assistant-09")?.servedAt,
        b: records().get("assistant-10")?.servedAt,
      };
      expect(servedAtBefore.a).toBeDefined();
      expect(servedAtBefore.b).toBeDefined();

      // The host serves only the prefix and lists the steer row incomplete.
      const steerFrame = rangeFrame({
        requestId: steerRequest.requestId,
        epoch: 1,
        fromOrdinal: 11,
        rowIds: ["steer:q-9"],
        messages: [steerPrefix()],
      });
      harness.callbacks().onRange({
        ...steerFrame,
        range: { ...steerFrame.range, incompleteRowIds: ["steer:q-9"] },
      });

      expect(records().get("assistant-09")?.servedAt).toBe(servedAtBefore.a);
      expect(records().get("assistant-10")?.servedAt).toBe(servedAtBefore.b);

      harness.callbacks().onRange(
        rangeFrame({
          requestId: repairRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantSliceRowId("t-9", 0, true)],
          messages: [steerPrefix(), versionlessTurnBody("full host body")],
        }),
      );

      expect(publishedTurnText(harness)).toBe("full host body");
    } finally {
      harness.handle.dispose();
    }
  });

  it("a storm of streaming echoes against an UNHELD turn seats the row, catches it up, and then leaves it alone", () => {
    // The loop that left a tool-heavy turn's own row as a placeholder for the
    // life of the turn. The window holds no copy of the streaming turn (the
    // tail below does not carry it), the viewport asks for its row, and the
    // host echoes the row's index entry once per approval while the answer is
    // in flight. Before the fix each echo superseded the request, the answer
    // was discarded, the re-plan asked again and the next echo caught that
    // one too.
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const firstRequestId = harness.lastRangeRequestId();
      expect(harness.rangeRequests).toHaveLength(1);

      // Five approvals land while the first answer is on the wire. None of
      // them may supersede it, and none may mint a request of its own.
      for (let revision = 1; revision <= 5; revision += 1) {
        harness.callbacks().onIndexChanged(streamingRowEcho(revision));
      }
      expect(harness.rangeRequests).toHaveLength(1);

      // The body the host sliced BEFORE those five writes - what a pre-echo
      // answer necessarily carries.
      harness.callbacks().onRange(
        rangeFrame({
          requestId: firstRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before the approvals", 1)],
        }),
      );

      // The answer SEATED - it was not discarded - so the row draws instead of
      // going back to a placeholder. But it predates writes this client
      // dropped, so its span is retired to the stale tier (still rendering the
      // body it carried) and exactly one catch-up request goes out.
      const afterFirst = harness.handle.store.getState().transcriptWindow;
      expect(afterFirst.spans.some((span) => span.fromOrdinal === 10)).toBe(
        false,
      );
      expect(
        afterFirst.staleSpans.some((span) => span.fromOrdinal === 10),
      ).toBe(true);
      expect(publishedTurnText(harness)).toBe("before the approvals");
      expect(harness.rangeRequests).toHaveLength(2);
      const catchUpRequestId = harness.lastRangeRequestId();
      expect(catchUpRequestId).not.toBe(firstRequestId);
      expect(harness.rangeRequests[1]?.fromOrdinal).toBe(10);

      // More approvals while the CATCH-UP is in flight. The host may well have
      // sliced after them - the client cannot tell - so this is not "the answer
      // is missing them", it is "the answer has not ESTABLISHED that it covers
      // them". A body seated around a gap goes on missing the write whatever
      // lands on it afterwards, so the conservative reading is the only safe
      // one: seat it, and ask once more across a quiet interval.
      for (let revision = 6; revision <= 8; revision += 1) {
        harness.callbacks().onIndexChanged(streamingRowEcho(revision));
      }
      expect(harness.rangeRequests).toHaveLength(2);

      harness.callbacks().onRange(
        rangeFrame({
          requestId: catchUpRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("after the approvals", 2)],
        }),
      );
      expect(publishedTurnText(harness)).toBe("after the approvals");
      expect(harness.rangeRequests).toHaveLength(3);
      const finalRequestId = harness.lastRangeRequestId();

      // This one is asked and answered across a quiet stream: no write happened
      // between it going out and coming back, so it carries every write up to
      // its slice and the client has applied every write since. That is the
      // whole of the turn, and it is what ends the obligation.
      harness.callbacks().onRange(
        rangeFrame({
          requestId: finalRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("all of the approvals", 3)],
        }),
      );

      // Final: a further storm of echoes neither retires it nor asks again.
      const afterCatchUp = harness.handle.store.getState().transcriptWindow;
      expect(afterCatchUp.spans.some((span) => span.fromOrdinal === 10)).toBe(
        true,
      );
      expect(publishedTurnText(harness)).toBe("all of the approvals");
      for (let revision = 9; revision <= 14; revision += 1) {
        harness.callbacks().onIndexChanged(streamingRowEcho(revision));
      }
      const settled = harness.handle.store.getState().transcriptWindow;
      expect(settled.spans.some((span) => span.fromOrdinal === 10)).toBe(true);
      expect(publishedTurnText(harness)).toBe("all of the approvals");
      expect(harness.rangeRequests).toHaveLength(3);
    } finally {
      harness.handle.dispose();
    }
  });

  it("a second pre-echo answer cannot discharge the catch-up the first one owed", () => {
    // The dedup slot hides the catch-up when several requests for the same
    // range are outstanding. A is sent, the viewport moves away and back so B
    // and C follow, then the echo lands. A seats and asks for a catch-up - but
    // C already names that range, so the planner suppresses it. C's answer is
    // just as old as A's, and an obligation keyed on the ordinal would read as
    // discharged the moment A consumed it, leaving the pre-echo body on screen
    // with nothing outstanding. The mark is on the REQUEST, so C owes the
    // catch-up too, and the request that finally settles the row is one sent
    // after the dropped write.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");
      const store = harness.handle.store.getState();

      store.reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const requestA = harness.lastRangeRequestId();
      store.reportVisibleTranscriptRange({ fromOrdinal: 12, toOrdinal: 13 });
      store.reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      vi.advanceTimersByTime(100);
      const requestC = harness.lastRangeRequestId();
      expect(harness.rangeRequests).toHaveLength(3);
      expect(requestC).not.toBe(requestA);

      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      harness.callbacks().onRange(
        rangeFrame({
          requestId: requestA,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("A: before the write", 1)],
        }),
      );
      // A's catch-up is suppressed by C's dedup slot - the state the ordinal
      // debt could not see.
      expect(harness.rangeRequests).toHaveLength(3);

      harness.callbacks().onRange(
        rangeFrame({
          requestId: requestC,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("C: also before the write", 1)],
        }),
      );

      // C is pre-echo too, so it owes the same catch-up - and its own arrival
      // freed the slot, so this one is actually sent.
      expect(harness.rangeRequests).toHaveLength(4);
      const catchUpRequestId = harness.lastRangeRequestId();
      expect(harness.rangeRequests[3]?.fromOrdinal).toBe(10);

      harness.callbacks().onRange(
        rangeFrame({
          requestId: catchUpRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("after the write", 2)],
        }),
      );

      expect(publishedTurnText(harness)).toBe("after the write");
      const window = harness.handle.store.getState().transcriptWindow;
      expect(window.spans.some((span) => span.fromOrdinal === 10)).toBe(true);
      expect(harness.rangeRequests).toHaveLength(4);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it.each([
    { completed: false, startedAfter: false },
    { completed: true, startedAfter: false },
    { completed: true, startedAfter: true },
  ])(
    "repairs an answer predating a sibling write (completed $completed, started after request $startedAfter)",
    ({ completed, startedAfter }) => {
      // A turn's records are shared by every row it produces, so an answer for
      // slice 0 carries exactly the record slice 1 renders from. An echo naming
      // only slice 1 therefore stales a body being served under an ordinal it
      // never mentioned - which an obligation keyed on the echoed ordinal misses
      // entirely, because ordinal 12 is neither visible nor requested.
      const harness = createWindowedHarness();
      try {
        seatSplitTurnTail(harness);
        if (!startedAfter) raiseActiveTurn(harness.callbacks(), "t-9");

        harness.handle.store
          .getState()
          .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
        const sliceRequestId = harness.lastRangeRequestId();
        expect(harness.rangeRequests).toHaveLength(1);

        if (startedAfter) raiseActiveTurn(harness.callbacks(), "t-9");
        // Echoes the OTHER slice of the same turn.
        harness.callbacks().onIndexChanged(
          indexChangedFrame({
            epoch: 1,
            rowCount: 40,
            indexRevision: 1,
            changes: [
              {
                type: "updated",
                entries: [
                  {
                    ordinal: 12,
                    entry: {
                      rowId: assistantSliceRowId("t-9", 1, true),
                      createdAt: 12,
                      role: "assistant",
                      byteLength: 8192,
                      bodyDigest: "d12-echo",
                    },
                  },
                ],
              },
            ],
          }),
        );

        if (completed) completeActiveTurn(harness.callbacks());
        harness.callbacks().onRange(
          rangeFrame({
            requestId: sliceRequestId,
            epoch: 1,
            fromOrdinal: 10,
            rowIds: [assistantSliceRowId("t-9", 0, true)],
            messages: [turnBodyAt("slice body before the sibling write", 1)],
          }),
        );

        // The catch-up is owed by the ANSWER, which carried the turn's records,
        // not by the ordinal the echo happened to name.
        expect(harness.rangeRequests).toHaveLength(2);
        expect(harness.rangeRequests[1]?.fromOrdinal).toBe(10);
        if (completed) {
          const window = harness.handle.store.getState().transcriptWindow;
          expect(window.spans.some((span) => span.fromOrdinal === 10)).toBe(
            false,
          );
          expect(
            window.staleSpans.some((span) => span.fromOrdinal === 10),
          ).toBe(false);
        }
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("an answer that seats no body leaves the catch-up owed for the row's next answer", () => {
    // A row can come back listed in `incompleteRowIds`: the host served the row
    // id but withheld its records, so nothing seats. Spending the obligation
    // there retires it against a body that never arrived, and the row's real
    // answer - which can be just as old - then seats permanently. Nothing is
    // consumed here, so the next answer is judged on its own provenance.
    const info = vi.spyOn(appLogger, "info").mockImplementation(() => {});
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const firstRequestId = harness.lastRangeRequestId();
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      const incomplete = rangeFrame({
        requestId: firstRequestId,
        epoch: 1,
        fromOrdinal: 10,
        rowIds: [assistantRowId("t-9")],
        messages: [turnBodyAt("withheld", 1)],
      });
      harness.callbacks().onRange({
        ...incomplete,
        range: {
          ...incomplete.range,
          incompleteRowIds: [assistantRowId("t-9")],
        },
      });

      // Nothing seated, so nothing is retired and no catch-up is claimed.
      const afterIncomplete = harness.handle.store.getState().transcriptWindow;
      expect(
        afterIncomplete.spans.some((span) => span.fromOrdinal === 10),
      ).toBe(false);
      expect(
        afterIncomplete.staleSpans.some((span) => span.fromOrdinal === 10),
      ).toBe(false);
      // And the log says so. A re-ask logged against an answer that seated
      // nothing reads, to whoever is debugging this next, as a body corrected
      // when none was ever drawn.
      expect(info).not.toHaveBeenCalledWith(
        expect.stringContaining("predates a dropped write"),
        expect.anything(),
      );

      // The row becomes servable again and is re-requested.
      harness.callbacks().onIndexChanged(streamingRowEcho(2));
      const retryRequestId = harness.lastRangeRequestId();
      expect(retryRequestId).not.toBe(firstRequestId);

      // A further echo WHILE that retry is in flight, with the turn still
      // unheld - the interleaving the whole mark exists for. An obligation
      // keyed on the echoed ordinal was already spent by the answer that seated
      // nothing, so the retry's own staleness went unnoticed and its body
      // seated for good.
      harness.callbacks().onIndexChanged(streamingRowEcho(3));

      harness.callbacks().onRange(
        rangeFrame({
          requestId: retryRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("stale", 2)],
        }),
      );

      // Sliced before that second echo, so it seats provisionally and is asked
      // for again rather than standing as the turn's body.
      const thirdRequestId = harness.lastRangeRequestId();
      expect(thirdRequestId).not.toBe(retryRequestId);

      harness.callbacks().onRange(
        rangeFrame({
          requestId: thirdRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("current", 3)],
        }),
      );

      expect(publishedTurnText(harness)).toBe("current");
      const settled = harness.handle.store.getState().transcriptWindow;
      expect(settled.spans.some((span) => span.fromOrdinal === 10)).toBe(true);
    } finally {
      info.mockRestore();
      harness.handle.dispose();
    }
  });

  it("a pre-echo answer carrying no record of the streaming turn is left alone", () => {
    // The bound on the catch-up. A dropped write stales the turn it was written
    // for and nothing else, so scrollback fetched in the same window is current
    // - re-asking for it would spend a round trip per echo on rows the write
    // could not have touched.
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 4, toOrdinal: 5 });
      const scrollbackRequestId = harness.lastRangeRequestId();
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      harness.callbacks().onRange(
        rangeFrame({
          requestId: scrollbackRequestId,
          epoch: 1,
          fromOrdinal: 4,
          rowIds: ["row-4"],
          messages: [userMessage("m-4", 4)],
        }),
      );

      const window = harness.handle.store.getState().transcriptWindow;
      expect(window.spans.some((span) => span.fromOrdinal === 4)).toBe(true);
      expect(harness.rangeRequests).toHaveLength(1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("recovers a write that a delta overtook the catch-up answer for", () => {
    // The provisionally seated body is TORN, and that is the whole difficulty.
    // The catch-up carries the write the client dropped; the deltas that landed
    // on the provisional body while the catch-up flew carry writes the catch-up
    // predates. Neither copy is a superset of the other, so a rule that just
    // picks one loses text either way - the answer is to notice that the seat
    // was overtaken and ask once more, for a slice taken after both writes.
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const firstRequestId = harness.lastRangeRequestId();

      // Dropped: nothing holds the turn, so this write has nowhere to land.
      streamTextDelta(harness, " missed");
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      // Sliced before that write, so it seats provisionally and owes a catch-up.
      harness.callbacks().onRange(
        rangeFrame({
          requestId: firstRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before", 1)],
        }),
      );
      const catchUpRequestId = harness.lastRangeRequestId();
      expect(catchUpRequestId).not.toBe(firstRequestId);

      // This one is NOT dropped - the provisional body absorbs it - but it
      // overtakes the catch-up already in flight, so the answer coming back
      // cannot contain it.
      streamTextDelta(harness, " later");
      expect(publishedTurnText(harness)).toBe("before later");
      harness.callbacks().onIndexChanged(streamingRowEcho(2));

      harness.callbacks().onRange(
        rangeFrame({
          requestId: catchUpRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before missed", 2)],
        }),
      );

      // Equal versions, and the client's counter is its own: it counts the
      // writes this client applied, from a base already behind the host, so a
      // tie proves nothing. Certifying the answer here on its request's mark
      // published `before later` and left ` missed` gone for the turn.
      const secondCatchUpId = harness.lastRangeRequestId();
      expect(secondCatchUpId).not.toBe(catchUpRequestId);

      harness.callbacks().onRange(
        rangeFrame({
          requestId: secondCatchUpId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before missed later", 3)],
        }),
      );

      expect(publishedTurnText(harness)).toBe("before missed later");
      // Settled: a slice nothing overtook seats fresh and is asked for no more.
      const settled = harness.handle.store.getState().transcriptWindow;
      expect(settled.spans.some((span) => span.fromOrdinal === 10)).toBe(true);
      expect(harness.lastRangeRequestId()).toBe(secondCatchUpId);
    } finally {
      harness.handle.dispose();
    }
  });

  it("seats a catch-up over a provisional body that carries no version", () => {
    // `blocksVersion` is optional on the wire and delta writers preserve its
    // absence, so the catch-up and the body it repairs can both arrive without
    // one. The held-copy preference cannot prove the provisional body older and
    // used to keep it - pinning the incomplete text with no gap left to
    // re-request. A body the client itself flagged as short of the host has no
    // claim on the stream's authority, so the serve seats.
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const firstRequestId = harness.lastRangeRequestId();

      streamTextDelta(harness, " missed");
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      harness.callbacks().onRange(
        rangeFrame({
          requestId: firstRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [versionlessTurnBody("before")],
        }),
      );
      const catchUpRequestId = harness.lastRangeRequestId();
      expect(catchUpRequestId).not.toBe(firstRequestId);

      // Nothing overtakes this one, so it is the whole truth as of its slice.
      harness.callbacks().onRange(
        rangeFrame({
          requestId: catchUpRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [versionlessTurnBody("before missed")],
        }),
      );

      expect(publishedTurnText(harness)).toBe("before missed");
      // And it is final: an install discharges the obligation, so no third
      // request goes out.
      expect(harness.lastRangeRequestId()).toBe(catchUpRequestId);
      const settled = harness.handle.store.getState().transcriptWindow;
      expect(settled.spans.some((span) => span.fromOrdinal === 10)).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it("leaves a COMPLETE row alone when the same answer withholds the streaming turn", () => {
    // A mixed answer: one settled row served whole, the active turn's row listed
    // incomplete. The fold withholds the whole turn's records, so nothing of it
    // seats - but the raw answer still carries them, and reading the raw records
    // retired every ordinal the answer served. That threw away the settled row's
    // valid hydration and re-asked for it, to chase a body the fold had already
    // refused. What seats is what decides.
    const info = vi.spyOn(appLogger, "info").mockImplementation(() => {});
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 9, toOrdinal: 11 });
      const requestId = harness.lastRangeRequestId();
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      const mixed = rangeFrame({
        requestId,
        epoch: 1,
        fromOrdinal: 9,
        rowIds: [assistantRowId("t-8"), assistantRowId("t-9")],
        messages: [
          assistantWithBlocks("assistant-9", 9, "t-8", [
            textBlock("b-8", "settled"),
          ]),
          turnBodyAt("withheld", 1),
        ],
      });
      harness.callbacks().onRange({
        ...mixed,
        range: { ...mixed.range, incompleteRowIds: [assistantRowId("t-9")] },
      });

      // The settled row seated and stays FRESH: no catch-up was owed for it,
      // and none of the streaming turn seated to owe one.
      const seated = harness.handle.store.getState().transcriptWindow;
      expect(seated.spans.some((span) => span.fromOrdinal === 9)).toBe(true);
      expect(seated.staleSpans.some((span) => span.fromOrdinal === 9)).toBe(
        false,
      );
      // And nothing claims a catch-up it did not perform.
      expect(info).not.toHaveBeenCalledWith(
        expect.stringContaining("predates a dropped write"),
        expect.anything(),
      );
      // Nothing is re-requested at all. The withheld row is marked unavailable,
      // which the planner skips, and the settled row is hydrated - so the
      // correct amount of traffic here is none. Retiring the served ordinals
      // asked for the settled row again, wire-inclusive [9,9], purely to
      // re-fetch a body that had not changed.
      expect(harness.lastRangeRequestId()).toBe(requestId);
    } finally {
      info.mockRestore();
      harness.handle.dispose();
    }
  });

  it("stops asking once the stream has overtaken every catch-up", () => {
    // The bound. Each catch-up is answered with a slice the next delta
    // immediately overtakes, which is a live possibility on a fast turn. Asking
    // again is right up to a point; a request per round trip for the length of
    // the turn is not, so the client keeps what it has and lets the completion
    // rebase - which re-seats the turn from the host - finish the repair.
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      let requestId = harness.lastRangeRequestId();
      streamTextDelta(harness, " missed");
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      const requestIds = new Set<string>([requestId]);
      for (let round = 1; round <= 8; round += 1) {
        harness.callbacks().onRange(
          rangeFrame({
            requestId,
            epoch: 1,
            fromOrdinal: 10,
            rowIds: [assistantRowId("t-9")],
            messages: [turnBodyAt(`slice-${round}`, round)],
          }),
        );
        const next = harness.lastRangeRequestId();
        if (next === requestId) break;
        requestId = next;
        requestIds.add(next);
        // Every catch-up is overtaken the moment it is asked for.
        streamTextDelta(harness, `-${round}`);
        harness.callbacks().onIndexChanged(streamingRowEcho(round + 1));
      }

      // The first request plus MAX_PROVISIONAL_CATCH_UP_ROUNDS catch-ups, and
      // then it stops - not one per delta for the rest of the turn.
      expect(requestIds.size).toBe(MAX_PROVISIONAL_CATCH_UP_ROUNDS + 1);
      const settled = harness.handle.store.getState().transcriptWindow;
      expect(settled.spans.some((span) => span.fromOrdinal === 10)).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it("charges the repair budget for catch-ups SENT, not for demotions the dedup slot suppresses", () => {
    // Several requests can be outstanding for the same row at once - ordinary
    // scrolling does it - and every one of their answers predates the write. The
    // first demotion asks for a re-plan and gets nothing, because the dedup slot
    // still names a request covering those rows; so do the second and third.
    // Charging the budget at the demotion spent all three rounds on suppressed
    // re-plans and then announced that the client was giving up, having asked
    // the host exactly nothing. The budget is for requests that reach the wire.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      // Seven outstanding requests, under the ledger's cap of eight; four of
      // them for row 10, and the last one owns the dedup slot.
      const rowTenRequestIds: string[] = [];
      for (const ordinal of [10, 12, 10, 13, 10, 14, 10]) {
        const before = harness.rangeRequests.length;
        harness.handle.store.getState().reportVisibleTranscriptRange({
          fromOrdinal: ordinal,
          toOrdinal: ordinal + 1,
        });
        if (harness.rangeRequests.length === before) {
          vi.advanceTimersByTime(harness.rangeRequests.length < 3 ? 100 : 750);
        }
        if (ordinal === 10) rowTenRequestIds.push(harness.lastRangeRequestId());
      }
      expect(harness.rangeRequests).toHaveLength(7);
      expect(rowTenRequestIds).toHaveLength(4);

      // One write, dropped while the turn is unheld. The stream then goes
      // quiet, so a single corrective request would be answered with the truth.
      streamTextDelta(harness, " missed");
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      // All four row-10 answers were sliced before that write. Oldest first.
      for (const requestId of rowTenRequestIds) {
        harness.callbacks().onRange(
          rangeFrame({
            requestId,
            epoch: 1,
            fromOrdinal: 10,
            rowIds: [assistantRowId("t-9")],
            messages: [turnBodyAt("before", 1)],
          }),
        );
      }

      // Exactly one of those four demotions could actually send, and it did.
      expect(harness.rangeRequests).toHaveLength(8);
      const catchUpRequestId = harness.lastRangeRequestId();
      expect(rowTenRequestIds).not.toContain(catchUpRequestId);

      harness.callbacks().onRange(
        rangeFrame({
          requestId: catchUpRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before missed", 2)],
        }),
      );

      expect(publishedTurnText(harness)).toBe("before missed");
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("one answer installing a body does not discharge what another still owes", () => {
    // Two answers for the same row are in flight, both sliced before a write
    // that overtakes them. The first installs its body; a rule that asked "has
    // the held body changed since the last seat" then read the second answer as
    // current, because the first had just reset that baseline - and discharged
    // the obligation with the write still missing. Each request carries its own
    // mark, so what one answer does to the body cannot answer for another.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const firstRequestId = harness.lastRangeRequestId();
      streamTextDelta(harness, " missed");
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      harness.callbacks().onRange(
        rangeFrame({
          requestId: firstRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before", 1)],
        }),
      );
      const b = harness.lastRangeRequestId();

      // Scroll away and back: a second request for the same row, which takes
      // the dedup slot and will suppress the re-plan B's own answer asks for.
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 12, toOrdinal: 13 });
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      vi.advanceTimersByTime(100);
      const d = harness.lastRangeRequestId();
      expect(d).not.toBe(b);

      // A write overtakes both of them.
      streamTextDelta(harness, " later");
      harness.callbacks().onIndexChanged(streamingRowEcho(2));

      const sentBefore = harness.rangeRequests.length;
      harness.callbacks().onRange(
        rangeFrame({
          requestId: b,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before missed", 2)],
        }),
      );
      // B's demotion is suppressed by D's outstanding request, so nothing is
      // sent and nothing is charged.
      expect(harness.rangeRequests).toHaveLength(sentBefore);

      harness.callbacks().onRange(
        rangeFrame({
          requestId: d,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before missed", 2)],
        }),
      );
      // D predates ` later` just as B did, so it owes the repair it cannot make.
      const repairId = harness.lastRangeRequestId();
      expect(repairId).not.toBe(d);

      harness.callbacks().onRange(
        rangeFrame({
          requestId: repairId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before missed later", 3)],
        }),
      );

      expect(publishedTurnText(harness)).toBe("before missed later");
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("recovers an overtaking write when NO body carries a version", () => {
    // The two supported shapes at once: the host omits `blocksVersion`, and a
    // write overtakes the catch-up. A change detector reading that optional
    // field saw every copy as version zero, so the overtaking write was
    // invisible and the already-rendered text was overwritten and forgotten.
    // The request's own mark needs no field on the record.
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const firstRequestId = harness.lastRangeRequestId();
      streamTextDelta(harness, " missed");
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      harness.callbacks().onRange(
        rangeFrame({
          requestId: firstRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [versionlessTurnBody("before")],
        }),
      );
      const catchUpRequestId = harness.lastRangeRequestId();

      streamTextDelta(harness, " later");
      expect(publishedTurnText(harness)).toBe("before later");
      harness.callbacks().onIndexChanged(streamingRowEcho(2));

      harness.callbacks().onRange(
        rangeFrame({
          requestId: catchUpRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [versionlessTurnBody("before missed")],
        }),
      );
      const secondCatchUpId = harness.lastRangeRequestId();
      expect(secondCatchUpId).not.toBe(catchUpRequestId);

      harness.callbacks().onRange(
        rangeFrame({
          requestId: secondCatchUpId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [versionlessTurnBody("before missed later")],
        }),
      );

      expect(publishedTurnText(harness)).toBe("before missed later");
    } finally {
      harness.handle.dispose();
    }
  });

  it("a late answer from the exhausted episode does not restart the budget", () => {
    // The cap has to be a per-turn total, so the record of having spent it
    // outlives the episode. Forgetting it at the cap let an answer that had been
    // in flight the whole time arrive afterwards, find a fresh budget, and start
    // the rounds over - with no new write, eviction, boundary or turn change to
    // justify it.
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const stragglerId = harness.lastRangeRequestId();
      // A second request for the same row, which is the one the episode below
      // runs on; the first is left in flight throughout.
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 12, toOrdinal: 13 });
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      let requestId = harness.lastRangeRequestId();

      streamTextDelta(harness, " missed");
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      // Burn the budget: every catch-up is overtaken as soon as it is sent.
      for (let round = 1; round <= 6; round += 1) {
        harness.callbacks().onRange(
          rangeFrame({
            requestId,
            epoch: 1,
            fromOrdinal: 10,
            rowIds: [assistantRowId("t-9")],
            messages: [turnBodyAt(`slice-${round}`, round)],
          }),
        );
        const next = harness.lastRangeRequestId();
        if (next === requestId) break;
        requestId = next;
        streamTextDelta(harness, `-${round}`);
        harness.callbacks().onIndexChanged(streamingRowEcho(round + 1));
      }
      const exhausted = harness.rangeRequests.length;

      // The straggler: still eligible, still older than the write, arriving
      // after the client already gave up.
      harness.callbacks().onRange(
        rangeFrame({
          requestId: stragglerId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("straggler", 1)],
        }),
      );

      expect(harness.rangeRequests).toHaveLength(exhausted);
    } finally {
      harness.handle.dispose();
    }
  });

  it("a NEW turn gets its own repair budget", () => {
    // The exhaustion is the previous turn's, and it must not be charged to the
    // next one. `turnId` guarded which body the obligation was about but not the
    // rounds beside it, so a turn raised before any authority movement inherited
    // an exhausted budget and gave up before asking even once.
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      let requestId = harness.lastRangeRequestId();
      streamTextDelta(harness, " missed");
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      // Spend the whole budget WITHOUT tripping the cap: three catch-ups are
      // sent, each overtaken as soon as it goes out, and the third is left
      // outstanding. That leaves the previous turn's record at its limit and
      // still live, which is the state the next turn must not inherit.
      for (
        let round = 1;
        round <= MAX_PROVISIONAL_CATCH_UP_ROUNDS;
        round += 1
      ) {
        harness.callbacks().onRange(
          rangeFrame({
            requestId,
            epoch: 1,
            fromOrdinal: 10,
            rowIds: [assistantRowId("t-9")],
            messages: [turnBodyAt(`slice-${round}`, round)],
          }),
        );
        const next = harness.lastRangeRequestId();
        expect(next).not.toBe(requestId);
        requestId = next;
        streamTextDelta(harness, `-${round}`);
        harness.callbacks().onIndexChanged(streamingRowEcho(round + 1));
      }
      const afterExhaustion = harness.rangeRequests.length;

      // The turn completes and the next one starts, with no authority boundary
      // between them - so nothing has re-seated the window and the spent budget
      // is still the only record of the previous episode.
      completeActiveTurn(harness.callbacks());
      raiseActiveTurn(harness.callbacks(), "t-10");
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 12, toOrdinal: 13 });
      const nextTurnRequestId = harness.lastRangeRequestId();
      // The write reaches the client only as an index echo, with nothing of the
      // new turn held - so it is dropped, exactly as the first turn's was.
      harness.callbacks().onIndexChanged(
        indexChangedFrame({
          epoch: 1,
          rowCount: 40,
          indexRevision: 5,
          changes: [
            {
              type: "updated",
              entries: [
                {
                  ordinal: 12,
                  entry: {
                    rowId: assistantRowId("t-10"),
                    createdAt: 12,
                    role: "assistant",
                    byteLength: 4096,
                    bodyDigest: "d12-echo",
                  },
                },
              ],
            },
          ],
        }),
      );

      harness.callbacks().onRange(
        rangeFrame({
          requestId: nextTurnRequestId,
          epoch: 1,
          fromOrdinal: 12,
          rowIds: [assistantRowId("t-10")],
          messages: [
            assistantWithBlocks("assistant-12", 12, "t-10", [
              textBlock("b-12", "stale"),
            ]),
          ],
        }),
      );

      // The new turn asks for its first catch-up rather than inheriting a spent
      // budget and giving up.
      expect(harness.rangeRequests.length).toBeGreaterThan(afterExhaustion + 1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("does not apply a buffered write twice onto a catch-up that already carries it", () => {
    // The gap between a delta ARRIVING and a delta being APPLIED. The stream
    // coordinator coalesces, so a frame sits in the buffer for a tick; a range
    // answer landing inside that tick folds into a window that has not absorbed
    // it yet. The repair path hands the served body the seat, and the host may
    // have sliced that body AFTER the very write still sitting in the buffer.
    // Applying it then writes the same text a second time.
    const harness = createDeferredFlushHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const firstRequestId = harness.lastRangeRequestId();

      streamTextDelta(harness, " missed");
      harness.flushDeltas();
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      harness.callbacks().onRange(
        rangeFrame({
          requestId: firstRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before", 1)],
        }),
      );
      const catchUpRequestId = harness.lastRangeRequestId();
      expect(catchUpRequestId).not.toBe(firstRequestId);

      // Received but deliberately NOT flushed: this write is in the buffer for
      // the rest of the sequence, and the host has it.
      streamTextDelta(harness, " later");
      harness.callbacks().onIndexChanged(streamingRowEcho(2));

      harness.callbacks().onRange(
        rangeFrame({
          requestId: catchUpRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before missed", 2)],
        }),
      );
      const repairId = harness.lastRangeRequestId();
      expect(repairId).not.toBe(catchUpRequestId);

      // The host slices this one after ` later`, so the served body already
      // contains the write the client is still holding in its buffer.
      harness.callbacks().onRange(
        rangeFrame({
          requestId: repairId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before missed later", 3)],
        }),
      );

      // The buffer's tick finally runs. Whatever it holds must not re-append
      // text the seated body already carries.
      harness.flushDeltas();

      expect(publishedTurnText(harness)).toBe("before missed later");
    } finally {
      harness.handle.dispose();
    }
  });

  it("does not apply a buffered block event twice onto an ordinary range answer that already carries it", () => {
    // Not the repair path: a plain answer for the streaming row, seated
    // because the client holds nothing newer. Folded after the seat, the
    // buffered start appended a second copy of the block and put the row's
    // `blocksVersion` past the host's, so every later serve of the row lost.
    const harness = createDeferredFlushHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const requestId = harness.lastRangeRequestId();
      const started = {
        type: "file_change.started",
        blockId: "fc-1",
        timestamp: 5,
        filePath: "/repo/package.json",
        operation: "edit",
      } as const;
      harness.callbacks().onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: started,
      });

      const served = assistantWithBlocks("assistant-10", 10, "t-9", [
        accumulateTurnContent({ blocks: [], blocksVersion: 0 }, started)
          .blocks[0],
      ]);
      harness.callbacks().onRange(
        rangeFrame({
          requestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [
            served.role === "assistant"
              ? { ...served, blocksVersion: 1 }
              : served,
          ],
        }),
      );
      harness.flushDeltas();

      const row = harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === "assistant-10");
      expect(
        row?.role === "assistant"
          ? {
              copies: row.blocks.filter((block) => block.blockId === "fc-1")
                .length,
              blocksVersion: row.blocksVersion,
            }
          : null,
      ).toEqual({ copies: 1, blocksVersion: 1 });
    } finally {
      harness.handle.dispose();
    }
  });

  function seedDeferredRequestTurn(harness: DeferredFlushHarness): {
    readonly openRow: OpenMessage;
    readonly settledRow: OpenMessage;
    readonly requestId: string;
  } {
    const started = {
      type: "tool_call.started",
      blockId: "req-tool-1",
      timestamp: 5,
      toolName: "traycer_request_input",
      input: { title: "Pick one" },
      agentMessageSend: null,
    } as const;
    const openedStamp = {
      requestId: "req-1",
      input: { title: "Pick one", fields: [] },
      secret: null,
      settlement: null,
    };
    const settledStamp = {
      ...openedStamp,
      settlement: {
        outcome: "answered" as const,
        at: 7,
        by: "owner" as const,
        answers: [],
        note: null,
      },
    };
    const atOpen = accumulateTurnContent(
      accumulateTurnContent({ blocks: [], blocksVersion: 0 }, started),
      {
        type: "request.stamped",
        blockId: "req-tool-1",
        timestamp: 6,
        blockType: "tool_call",
        request: openedStamp,
      },
    );
    const atSettled = accumulateTurnContent(atOpen, {
      type: "request.stamped",
      blockId: "req-tool-1",
      timestamp: 7,
      blockType: "tool_call",
      request: settledStamp,
    });
    const baseOpen = assistantWithBlocks(
      "assistant-10",
      10,
      "t-9",
      atOpen.blocks,
    );
    const openRow =
      baseOpen.role === "assistant"
        ? { ...baseOpen, blocksVersion: atOpen.blocksVersion }
        : baseOpen;
    const baseSettled = assistantWithBlocks(
      "assistant-10",
      10,
      "t-9",
      atSettled.blocks,
    );
    const settledRow =
      baseSettled.role === "assistant"
        ? { ...baseSettled, blocksVersion: atSettled.blocksVersion }
        : baseSettled;

    const initial = windowedSnapshot({
      epoch: 1,
      rowCount: 2,
      tailFromOrdinal: 0,
      tailMessages: [userMessage("u-0", 1), openRow],
      accumulatedFileChangeCount: 0,
    });
    harness.callbacks().onWindowedSnapshot({
      ...initial,
      snapshot: {
        ...initial.snapshot,
        runStatus: "running",
        activeTurn: runningTurn("t-9"),
      },
    });

    // A same-epoch snapshot whose tail is unhydrated enters deferral while
    // the store still holds `openRow` in its retained span.
    const deferred = windowedSnapshot({
      epoch: 1,
      rowCount: 3,
      tailFromOrdinal: 3,
      tailMessages: [],
      accumulatedFileChangeCount: 0,
    });
    harness.callbacks().onWindowedSnapshot({
      ...deferred,
      snapshot: {
        ...deferred.snapshot,
        runStatus: "running",
        activeTurn: runningTurn("t-9"),
      },
    });
    expect(
      isTailHydrated(harness.handle.store.getState().transcriptWindow),
    ).toBe(false);

    const requestId = harness.lastRangeRequestId();
    // Live settlement delta arrives while deferred and stays buffered.
    harness.callbacks().onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      event: {
        type: "request.stamped",
        blockId: "req-tool-1",
        timestamp: 7,
        blockType: "tool_call",
        request: settledStamp,
      },
    });
    return { openRow, settledRow, requestId };
  }

  function requestRowSummary(harness: DeferredFlushHarness): {
    readonly blocksVersion: number | undefined;
    readonly outcome: string | null;
  } | null {
    const row = harness.handle.store
      .getState()
      .messages.find((message) => message.messageId === "assistant-10");
    const block = blockOf(row, "req-tool-1");
    return row?.role === "assistant" && block?.type === "tool_call"
      ? {
          blocksVersion: row.blocksVersion,
          outcome: block.request?.settlement?.outcome ?? null,
        }
      : null;
  }

  it.each(["overtaken", "current"] as const)(
    "drains buffered deltas before seating a %s range answer while a snapshot is deferred",
    (slice) => {
      const harness = createDeferredFlushHarness();
      try {
        const { openRow, settledRow, requestId } =
          seedDeferredRequestTurn(harness);
        harness.callbacks().onRange(
          rangeFrame({
            requestId,
            epoch: 1,
            fromOrdinal: 1,
            rowIds: [assistantRowId("t-9"), "row-2"],
            messages: [
              slice === "overtaken" ? openRow : settledRow,
              userMessage("u-2", 12),
            ],
          }),
        );
        harness.flushDeltas();

        expect(requestRowSummary(harness)).toEqual({
          blocksVersion: 3,
          outcome: "answered",
        });
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("keeps a retained turn isolated while a deferred cold turn streams and seats", () => {
    const harness = createDeferredFlushHarness();
    try {
      const retainedA = assistantWithBlocks("assistant-a", 1, "turn-a", [
        textBlock("b-a", "alpha"),
      ]);
      const retainedPublished =
        retainedA.role === "assistant"
          ? { ...retainedA, blocksVersion: 1 }
          : retainedA;
      const initial = windowedSnapshot({
        epoch: 1,
        rowCount: 2,
        tailFromOrdinal: 0,
        tailMessages: [userMessage("u-a", 1), retainedPublished],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("turn-a"),
        },
      });
      const deferred = windowedSnapshot({
        epoch: 1,
        rowCount: 4,
        tailFromOrdinal: 4,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...deferred,
        snapshot: {
          ...deferred.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("turn-b"),
        },
      });
      streamTextDelta(harness, "beta");

      const retained = harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === "assistant-a");
      const initialRetainedBlock = blockOf(retained, "b-a");
      expect({
        text:
          initialRetainedBlock?.type === "text"
            ? initialRetainedBlock.text
            : null,
        blocksVersion:
          retained?.role === "assistant" ? retained.blocksVersion : null,
      }).toEqual({ text: "alpha", blocksVersion: 1 });

      harness.handle.store.getState().reportVisibleTranscriptRange({
        fromOrdinal: 2,
        toOrdinal: 3,
      });
      const scrollbackRequestId = harness.lastRangeRequestId();
      harness.callbacks().onRange(
        rangeFrame({
          requestId: scrollbackRequestId,
          epoch: 1,
          fromOrdinal: 2,
          rowIds: ["row-2"],
          messages: [userMessage("u-scrollback", 2)],
        }),
      );
      const afterUnrelatedRange = harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === "assistant-a");
      const retainedBlock = blockOf(afterUnrelatedRange, "b-a");
      expect({
        text: retainedBlock?.type === "text" ? retainedBlock.text : null,
        blocksVersion:
          afterUnrelatedRange?.role === "assistant"
            ? afterUnrelatedRange.blocksVersion
            : null,
      }).toEqual({ text: "alpha", blocksVersion: 1 });

      harness.handle.store.getState().reportVisibleTranscriptRange({
        fromOrdinal: 3,
        toOrdinal: 4,
      });
      const turnBRequestId = harness.lastRangeRequestId();
      const turnB = assistantWithBlocks("assistant-b", 3, "turn-b", [
        textBlock("b-1", "beta"),
      ]);
      harness.callbacks().onRange(
        rangeFrame({
          requestId: turnBRequestId,
          epoch: 1,
          fromOrdinal: 3,
          rowIds: [assistantRowId("turn-b")],
          messages: [turnB],
        }),
      );
      harness.flushDeltas();

      const retainedAfterB = harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === "assistant-a");
      const turnBBlock = blockOf(
        harness.handle.store
          .getState()
          .messages.find((message) => message.messageId === "assistant-b"),
        "b-1",
      );
      const retainedAfterBBlock = blockOf(retainedAfterB, "b-a");
      expect({
        retainedText:
          retainedAfterBBlock?.type === "text"
            ? retainedAfterBBlock.text
            : null,
        retainedVersion:
          retainedAfterB?.role === "assistant"
            ? retainedAfterB.blocksVersion
            : null,
        turnBText: turnBBlock?.type === "text" ? turnBBlock.text : null,
      }).toEqual({
        retainedText: "alpha",
        retainedVersion: 1,
        turnBText: "beta",
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it.each(["current", "overtaken"] as const)(
    "seats a deferred cold tail with a non-idempotent text delta when the range is %s",
    (slice) => {
      const harness = createDeferredFlushHarness();
      try {
        const initial = windowedSnapshot({
          epoch: 1,
          rowCount: 11,
          tailFromOrdinal: 11,
          tailMessages: [],
          accumulatedFileChangeCount: 0,
        });
        harness.callbacks().onWindowedSnapshot({
          ...initial,
          snapshot: {
            ...initial.snapshot,
            runStatus: "running",
            activeTurn: runningTurn("t-9"),
          },
        });
        const requestId = harness.lastRangeRequestId();
        streamTextDelta(harness, " latest");
        const seated = turnBodyAt(
          slice === "current" ? "before latest" : "before",
          slice === "current" ? 2 : 1,
        );
        harness.callbacks().onRange(
          rangeFrame({
            requestId,
            epoch: 1,
            fromOrdinal: 10,
            rowIds: [assistantRowId("t-9")],
            messages: [seated],
          }),
        );

        if (slice === "current") {
          harness.flushDeltas();
          const current = harness.handle.store
            .getState()
            .messages.find((message) => message.messageId === "assistant-10");
          expect({
            text: publishedTurnText(harness),
            blocksVersion:
              current?.role === "assistant" ? current.blocksVersion : null,
          }).toEqual({ text: "before latest", blocksVersion: 2 });
        } else {
          const repairRequestId = harness.lastRangeRequestId();
          expect(repairRequestId).not.toBe(requestId);
          harness.callbacks().onRange(
            rangeFrame({
              requestId: repairRequestId,
              epoch: 1,
              fromOrdinal: 10,
              rowIds: [assistantRowId("t-9")],
              messages: [turnBodyAt("before latest", 2)],
            }),
          );
          harness.flushDeltas();
          const repaired = harness.handle.store
            .getState()
            .messages.find((message) => message.messageId === "assistant-10");
          expect({
            text: publishedTurnText(harness),
            blocksVersion:
              repaired?.role === "assistant" ? repaired.blocksVersion : null,
          }).toEqual({ text: "before latest", blocksVersion: 2 });
        }
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each(["stale", "current"] as const)(
    "reconciles a deferred cold turn from a replacement snapshot with a %s slice",
    (slice) => {
      const harness = createDeferredFlushHarness();
      try {
        const initial = windowedSnapshot({
          epoch: 1,
          rowCount: 11,
          tailFromOrdinal: 11,
          tailMessages: [],
          accumulatedFileChangeCount: 0,
        });
        harness.callbacks().onWindowedSnapshot({
          ...initial,
          snapshot: {
            ...initial.snapshot,
            runStatus: "running",
            activeTurn: runningTurn("t-9"),
          },
        });
        const initialRequestId = harness.lastRangeRequestId();
        streamTextDelta(harness, " latest");
        const seated = turnBodyAt(
          slice === "stale" ? "before" : "before latest",
          slice === "stale" ? 1 : 2,
        );
        const replacement = windowedSnapshot({
          epoch: 1,
          rowCount: 11,
          tailFromOrdinal: 10,
          tailMessages: [seated],
          accumulatedFileChangeCount: 0,
        });
        harness.callbacks().onWindowedSnapshot({
          ...replacement,
          snapshot: {
            ...replacement.snapshot,
            runStatus: "running",
            activeTurn: runningTurn("t-9"),
          },
        });

        const repairRequestId = harness.lastRangeRequestId();
        expect(repairRequestId).not.toBe(initialRequestId);
        if (slice === "current") {
          const current = harness.handle.store
            .getState()
            .messages.find((message) => message.messageId === "assistant-10");
          expect({
            text: publishedTurnText(harness),
            blocksVersion:
              current?.role === "assistant" ? current.blocksVersion : null,
          }).toEqual({ text: "before latest", blocksVersion: 2 });
        }
        const requestsBeforeRepair = harness.rangeRequests.length;
        harness.callbacks().onRange(
          rangeFrame({
            requestId: repairRequestId,
            epoch: 1,
            fromOrdinal: 10,
            rowIds: [assistantRowId("t-9")],
            messages: [turnBodyAt("before latest", 2)],
          }),
        );
        harness.flushDeltas();
        const repaired = harness.handle.store
          .getState()
          .messages.find((message) => message.messageId === "assistant-10");
        expect({
          text: publishedTurnText(harness),
          blocksVersion:
            repaired?.role === "assistant" ? repaired.blocksVersion : null,
        }).toEqual({
          text: "before latest",
          blocksVersion: 2,
        });
        expect(harness.rangeRequests).toHaveLength(requestsBeforeRepair);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("repairs a deferred cold turn after a rebased replacement snapshot", () => {
    const harness = createDeferredFlushHarness();
    try {
      const initial = windowedSnapshot({
        epoch: 1,
        rowCount: 11,
        tailFromOrdinal: 11,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      const initialRequestId = harness.lastRangeRequestId();
      streamTextDelta(harness, " latest");
      const replacement = windowedSnapshot({
        epoch: 2,
        rowCount: 11,
        tailFromOrdinal: 10,
        tailMessages: [turnBodyAt("before", 1)],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...replacement,
        snapshot: {
          ...replacement.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });

      const repairRequestId = harness.lastRangeRequestId();
      expect(repairRequestId).not.toBe(initialRequestId);
      const requestsBeforeRepair = harness.rangeRequests.length;
      harness.callbacks().onRange(
        rangeFrame({
          requestId: repairRequestId,
          epoch: 2,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before latest", 2)],
        }),
      );
      harness.flushDeltas();
      const repaired = harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === "assistant-10");
      expect({
        text: publishedTurnText(harness),
        blocksVersion:
          repaired?.role === "assistant" ? repaired.blocksVersion : null,
      }).toEqual({ text: "before latest", blocksVersion: 2 });
      expect(harness.rangeRequests).toHaveLength(requestsBeforeRepair);
    } finally {
      harness.handle.dispose();
    }
  });

  it("replaces an in-flight repair for back-to-back same-epoch snapshots", () => {
    const harness = createDeferredFlushHarness();
    try {
      const initial = windowedSnapshot({
        epoch: 1,
        rowCount: 11,
        tailFromOrdinal: 11,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      streamTextDelta(harness, " latest");
      const first = windowedSnapshot({
        epoch: 1,
        indexRevision: null,
        rowCount: 11,
        tailFromOrdinal: 10,
        tailMessages: [turnBodyAt("before", 1)],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...first,
        snapshot: {
          ...first.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      const repair1 = harness.lastRangeRequestId();
      const second = windowedSnapshot({
        epoch: 1,
        indexRevision: null,
        rowCount: 11,
        tailFromOrdinal: 10,
        tailMessages: [turnBodyAt("before", 1)],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...second,
        snapshot: {
          ...second.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      const repair2 = harness.lastRangeRequestId();
      expect(repair2).not.toBe(repair1);
      const requestsBeforeRepair = harness.rangeRequests.length;
      harness.callbacks().onRange(
        rangeFrame({
          requestId: repair2,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before latest", 2)],
        }),
      );
      harness.flushDeltas();
      const repaired = harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === "assistant-10");
      expect({
        text: publishedTurnText(harness),
        blocksVersion:
          repaired?.role === "assistant" ? repaired.blocksVersion : null,
      }).toEqual({ text: "before latest", blocksVersion: 2 });
      expect(harness.rangeRequests).toHaveLength(requestsBeforeRepair);
    } finally {
      harness.handle.dispose();
    }
  });

  it("does not spend catch-up rounds on deduplicated snapshots before a rebuild", () => {
    const harness = createDeferredFlushHarness();
    try {
      const initial = windowedSnapshot({
        epoch: 1,
        rowCount: 11,
        tailFromOrdinal: 11,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      streamTextDelta(harness, " latest");
      const publish = (indexRevision: number | null) => {
        const snapshot = windowedSnapshot({
          epoch: 1,
          indexRevision,
          rowCount: 11,
          tailFromOrdinal: 10,
          tailMessages: [turnBodyAt("before", 1)],
          accumulatedFileChangeCount: 0,
        });
        harness.callbacks().onWindowedSnapshot({
          ...snapshot,
          snapshot: {
            ...snapshot.snapshot,
            runStatus: "running",
            activeTurn: runningTurn("t-9"),
          },
        });
      };

      publish(1);
      const repair1 = harness.lastRangeRequestId();
      for (let repeat = 0; repeat < 4; repeat += 1) {
        publish(1);
        expect(harness.lastRangeRequestId()).toBe(repair1);
      }
      publish(null);
      const repair2 = harness.lastRangeRequestId();
      expect(repair2).not.toBe(repair1);
      const requestsBeforeRepair = harness.rangeRequests.length;
      harness.callbacks().onRange(
        rangeFrame({
          requestId: repair2,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before latest", 2)],
        }),
      );
      harness.flushDeltas();
      const repaired = harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === "assistant-10");
      expect({
        text: publishedTurnText(harness),
        blocksVersion:
          repaired?.role === "assistant" ? repaired.blocksVersion : null,
      }).toEqual({ text: "before latest", blocksVersion: 2 });
      expect(harness.rangeRequests).toHaveLength(requestsBeforeRepair);
    } finally {
      harness.handle.dispose();
    }
  });

  it.each(["steer", "unnamed"] as const)(
    "keeps three unrelated single-row reads out of the %s-row catch-up budget",
    (row10Kind) => {
      const harness = createDeferredFlushHarness();
      try {
        const initial = windowedSnapshot({
          epoch: 1,
          indexRevision: 1,
          rowCount: 11,
          tailFromOrdinal: 11,
          tailMessages: [],
          accumulatedFileChangeCount: 0,
        });
        harness.callbacks().onWindowedSnapshot({
          ...initial,
          snapshot: {
            ...initial.snapshot,
            runStatus: "running",
            activeTurn: runningTurn("t-9"),
          },
        });
        expect(harness.rangeRequests.at(-1)).toMatchObject({
          fromOrdinal: 0,
          toOrdinal: 10,
        });
        const row10Id = row10Kind === "steer" ? "steer:q-9" : "row-10";
        const rowIdAt = (ordinal: number): string => {
          if (ordinal === 9) return "row-9";
          if (ordinal === 10) return row10Id;
          return `row-${ordinal}`;
        };
        harness.callbacks().onSkeletonChunk({
          kind: "skeletonChunk",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          chunk: {
            epoch: 1,
            fromOrdinal: 0,
            entries: Array.from({ length: 11 }, (_unused, ordinal) => ({
              rowId: rowIdAt(ordinal),
              createdAt: ordinal,
              role: "user" as const,
              byteLength: 64,
              bodyDigest: `d${ordinal}`,
            })),
            isFinal: true,
          },
        });
        streamTextDelta(harness, " latest");
        const stale = assistantWithBlocks("assistant-10", 10, "t-9", [
          textBlock("b-1", "before"),
          ...(row10Kind === "steer"
            ? [
                {
                  type: "steer" as const,
                  blockId: "steer-q-9",
                  timestamp: 2,
                  status: "completed" as const,
                  queueItemId: "q-9",
                  messageId: "steer-msg-9",
                  content: CONTENT,
                  mode: "safe_point" as const,
                  sender: null,
                },
              ]
            : []),
        ]);
        const mixed = windowedSnapshot({
          epoch: 1,
          indexRevision: 1,
          rowCount: 11,
          tailFromOrdinal: 9,
          tailMessages: [userMessage("u-9", 9), stale],
          accumulatedFileChangeCount: 0,
        });
        harness.callbacks().onWindowedSnapshot({
          ...mixed,
          snapshot: {
            ...mixed.snapshot,
            runStatus: "running",
            activeTurn: runningTurn("t-9"),
          },
        });
        expect(harness.rangeRequests).toHaveLength(1);

        const tail = windowedSnapshot({
          epoch: 1,
          indexRevision: null,
          rowCount: 13,
          tailFromOrdinal: 12,
          tailMessages: [userMessage("u-12", 12)],
          accumulatedFileChangeCount: 0,
        });
        harness.callbacks().onWindowedSnapshot({
          ...tail,
          snapshot: {
            ...tail.snapshot,
            tail: {
              ...tail.snapshot.tail,
              rowIds: ["row-12"],
            },
            runStatus: "running",
            activeTurn: runningTurn("t-9"),
          },
        });
        harness.callbacks().onSkeletonChunk({
          kind: "skeletonChunk",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          chunk: {
            epoch: 1,
            fromOrdinal: 0,
            entries: Array.from({ length: 13 }, (_unused, ordinal) => ({
              rowId: ordinal >= 11 ? `row-${ordinal}` : rowIdAt(ordinal),
              createdAt: ordinal,
              role: "user" as const,
              byteLength: 64,
              bodyDigest: `d${ordinal}`,
            })),
            isFinal: true,
          },
        });
        expect(harness.rangeRequests).toHaveLength(1);

        const updateOrdinalNine = (revision: number) => {
          harness.callbacks().onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: 13,
            indexRevision: revision,
            changes: [
              {
                type: "updated",
                entries: [
                  {
                    ordinal: 9,
                    entry: {
                      rowId: "row-9",
                      createdAt: 9,
                      role: "user",
                      byteLength: 64,
                      bodyDigest: `d9-${revision}`,
                    },
                  },
                ],
              },
            ],
          });
        };
        const readOrdinalNine = () => {
          const requestId = harness.lastRangeRequestId();
          expect(harness.rangeRequests.at(-1)).toMatchObject({
            fromOrdinal: 9,
            toOrdinal: 9,
          });
          harness.callbacks().onRange(
            rangeFrame({
              requestId,
              epoch: 1,
              fromOrdinal: 9,
              rowIds: ["row-9"],
              messages: [userMessage("u-9", 9)],
            }),
          );
        };
        harness.handle.store.getState().requestTranscriptOrdinal(9);
        readOrdinalNine();
        updateOrdinalNine(3);
        readOrdinalNine();
        updateOrdinalNine(4);
        readOrdinalNine();

        harness.handle.store.getState().requestTranscriptOrdinal(10);
        expect(harness.rangeRequests.at(-1)).toMatchObject({
          fromOrdinal: 10,
          toOrdinal: 10,
        });
        const overtakenCount = row10Kind === "steer" ? 2 : 3;
        for (let attempt = 0; attempt < overtakenCount; attempt += 1) {
          const repairRequestId = harness.lastRangeRequestId();
          streamTextDelta(harness, ` more-${attempt}`);
          const requestsBeforeRepair = harness.rangeRequests.length;
          harness.callbacks().onRange(
            rangeFrame({
              requestId: repairRequestId,
              epoch: 1,
              fromOrdinal: 10,
              rowIds: [row10Id],
              messages: [stale],
            }),
          );
          if (row10Kind === "unnamed" && attempt === 2) {
            expect(harness.rangeRequests.slice(requestsBeforeRepair)).toEqual(
              [],
            );
          } else {
            expect(harness.rangeRequests.length).toBeGreaterThan(
              requestsBeforeRepair,
            );
          }
        }
        if (row10Kind === "steer") {
          const repairRequestId = harness.lastRangeRequestId();
          const requestsBeforeRepair = harness.rangeRequests.length;
          const current = assistantWithBlocks("assistant-10", 10, "t-9", [
            textBlock("b-1", "before latest more-0 more-1"),
            {
              type: "steer",
              blockId: "steer-q-9",
              timestamp: 2,
              status: "completed",
              queueItemId: "q-9",
              messageId: "steer-msg-9",
              content: CONTENT,
              mode: "safe_point",
              sender: null,
            },
          ]);
          const auxiliary = windowedSnapshot({
            epoch: 1,
            indexRevision: 4,
            rowCount: 13,
            tailFromOrdinal: 12,
            tailMessages: [userMessage("u-12", 12)],
            accumulatedFileChangeCount: 0,
          });
          harness.callbacks().onWindowedSnapshot({
            ...auxiliary,
            snapshot: {
              ...auxiliary.snapshot,
              tail: { ...auxiliary.snapshot.tail, rowIds: ["row-12"] },
              runStatus: "running",
              activeTurn: runningTurn("t-9"),
            },
          });
          expect(harness.rangeRequests).toHaveLength(requestsBeforeRepair);
          harness.callbacks().onRange(
            rangeFrame({
              requestId: repairRequestId,
              epoch: 1,
              fromOrdinal: 10,
              rowIds: [row10Id],
              messages: [current],
            }),
          );
          harness.flushDeltas();
          expect(publishedTurnText(harness)).toBe(
            "before latest more-0 more-1",
          );
          expect(harness.rangeRequests.slice(requestsBeforeRepair)).toEqual([]);
        }
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("does not spend a rebased turn's catch-up budget when its old ordinal is reassigned", () => {
    const harness = createDeferredFlushHarness();
    try {
      const initial = windowedSnapshot({
        epoch: 1,
        indexRevision: 1,
        rowCount: 11,
        tailFromOrdinal: 11,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      harness.callbacks().onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 1,
          fromOrdinal: 0,
          entries: Array.from({ length: 11 }, (_unused, ordinal) => ({
            rowId: ordinal === 10 ? "steer:q-9" : `row-${ordinal}`,
            createdAt: ordinal,
            role: "user" as const,
            byteLength: 64,
            bodyDigest: `d${ordinal}`,
          })),
          isFinal: true,
        },
      });
      streamTextDelta(harness, " latest");
      const stale = assistantWithBlocks("assistant-10", 10, "t-9", [
        textBlock("b-1", "before"),
        {
          type: "steer",
          blockId: "steer-q-9",
          timestamp: 2,
          status: "completed",
          queueItemId: "q-9",
          messageId: "steer-msg-9",
          content: CONTENT,
          mode: "safe_point",
          sender: null,
        },
      ]);
      const mixed = windowedSnapshot({
        epoch: 1,
        indexRevision: 1,
        rowCount: 11,
        tailFromOrdinal: 9,
        tailMessages: [userMessage("u-9", 9), stale],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...mixed,
        snapshot: {
          ...mixed.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      expect(harness.rangeRequests).toHaveLength(1);

      const rebased = windowedSnapshot({
        epoch: 2,
        indexRevision: null,
        rowCount: 13,
        tailFromOrdinal: 12,
        tailMessages: [userMessage("u-12", 12)],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...rebased,
        snapshot: {
          ...rebased.snapshot,
          tail: { ...rebased.snapshot.tail, rowIds: ["row-12"] },
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      harness.callbacks().onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 2,
          fromOrdinal: 0,
          entries: Array.from({ length: 13 }, (_unused, ordinal) => {
            let rowId = `row-${ordinal}`;
            if (ordinal === 8) rowId = "steer:q-9";
            else if (ordinal === 10) rowId = "row-10-reassigned";
            return {
              rowId,
              createdAt: ordinal,
              role: "user" as const,
              byteLength: 64,
              bodyDigest: `d${ordinal}`,
            };
          }),
          isFinal: true,
        },
      });
      expect(harness.rangeRequests).toHaveLength(1);

      const readReassignedOrdinal = (revision: number | null) => {
        if (revision !== null) {
          harness.callbacks().onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 2,
            rowCount: 13,
            indexRevision: revision,
            changes: [
              {
                type: "updated",
                entries: [
                  {
                    ordinal: 10,
                    entry: {
                      rowId: "row-10-reassigned",
                      createdAt: 10,
                      role: "user",
                      byteLength: 64,
                      bodyDigest: `d10-${revision}`,
                    },
                  },
                ],
              },
            ],
          });
        }
        harness.handle.store.getState().requestTranscriptOrdinal(10);
        const requestId = harness.lastRangeRequestId();
        expect(harness.rangeRequests.at(-1)).toMatchObject({
          fromOrdinal: 10,
          toOrdinal: 10,
        });
        harness.callbacks().onRange(
          rangeFrame({
            requestId,
            epoch: 2,
            fromOrdinal: 10,
            rowIds: ["row-10-reassigned"],
            messages: [userMessage("u-10-reassigned", 10)],
          }),
        );
      };
      readReassignedOrdinal(null);
      readReassignedOrdinal(2);
      readReassignedOrdinal(3);

      const reestablished = windowedSnapshot({
        epoch: 2,
        indexRevision: 3,
        rowCount: 13,
        tailFromOrdinal: 8,
        tailMessages: [
          stale,
          userMessage("u-9", 9),
          userMessage("u-10-reassigned", 10),
          userMessage("u-11", 11),
          userMessage("u-12", 12),
        ],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...reestablished,
        snapshot: {
          ...reestablished.snapshot,
          tail: {
            ...reestablished.snapshot.tail,
            rowIds: [
              "steer:q-9",
              "row-9",
              "row-10-reassigned",
              "row-11",
              "row-12",
            ],
          },
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      expect(harness.rangeRequests.at(-1)).toMatchObject({
        toOrdinal: 12,
      });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const requestId = harness.lastRangeRequestId();
        streamTextDelta(harness, ` more-${attempt}`);
        const requestsBeforeRepair = harness.rangeRequests.length;
        harness.callbacks().onRange(
          rangeFrame({
            requestId,
            epoch: 2,
            fromOrdinal: 8,
            rowIds: [
              "steer:q-9",
              "row-9",
              "row-10-reassigned",
              "row-11",
              "row-12",
            ],
            messages: [
              stale,
              userMessage("u-9", 9),
              userMessage("u-10-reassigned", 10),
              userMessage("u-11", 11),
              userMessage("u-12", 12),
            ],
          }),
        );
        expect(harness.rangeRequests.length).toBeGreaterThan(
          requestsBeforeRepair,
        );
      }
      const repairRequestId = harness.lastRangeRequestId();
      const requestsBeforeRepair = harness.rangeRequests.length;
      harness.callbacks().onRange(
        rangeFrame({
          requestId: repairRequestId,
          epoch: 2,
          fromOrdinal: 8,
          rowIds: [
            "steer:q-9",
            "row-9",
            "row-10-reassigned",
            "row-11",
            "row-12",
          ],
          messages: [
            assistantWithBlocks("assistant-10", 10, "t-9", [
              textBlock("b-1", "before latest more-0 more-1"),
              {
                type: "steer",
                blockId: "steer-q-9",
                timestamp: 2,
                status: "completed",
                queueItemId: "q-9",
                messageId: "steer-msg-9",
                content: CONTENT,
                mode: "safe_point",
                sender: null,
              },
            ]),
            userMessage("u-9", 9),
            userMessage("u-10-reassigned", 10),
            userMessage("u-11", 11),
            userMessage("u-12", 12),
          ],
        }),
      );
      harness.flushDeltas();
      expect(publishedTurnText(harness)).toBe("before latest more-0 more-1");
      expect(harness.rangeRequests.slice(requestsBeforeRepair)).toEqual([]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("repairs a detached subagent completion after a cold earlier-sliced range", () => {
    const harness = createDeferredFlushHarness();
    try {
      const initial = windowedSnapshot({
        epoch: 1,
        rowCount: 11,
        tailFromOrdinal: 11,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          runStatus: "idle",
          activeTurn: null,
        },
      });
      const initialRequestId = harness.lastRangeRequestId();
      harness.callbacks().onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "subagent.completed",
          blockId: "sub-1",
          timestamp: 12,
          outcome: "completed",
        },
      });
      const streaming = assistantWithBlocks("assistant-10", 10, "t-9", [
        {
          type: "subagent",
          blockId: "sub-1",
          status: "streaming",
          timestamp: 1,
          name: "Subagent",
          agentType: null,
          task: "Task",
          result: null,
          progressUpdates: [],
          startedAt: 1,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
        },
      ]);
      harness.callbacks().onRange(
        rangeFrame({
          requestId: initialRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [streaming],
        }),
      );
      const repairRequestId = harness.lastRangeRequestId();
      expect(repairRequestId).not.toBe(initialRequestId);
      const completed = assistantWithBlocks("assistant-10", 10, "t-9", [
        {
          type: "subagent",
          blockId: "sub-1",
          status: "completed",
          timestamp: 12,
          name: "Subagent",
          agentType: null,
          task: "Task",
          result: "done",
          progressUpdates: [],
          startedAt: 1,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
        },
      ]);
      const requestsBeforeRepair = harness.rangeRequests.length;
      harness.callbacks().onRange(
        rangeFrame({
          requestId: repairRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [completed],
        }),
      );
      harness.flushDeltas();
      expect(
        blockOf(
          harness.handle.store
            .getState()
            .messages.find((message) => message.messageId === "assistant-10"),
          "sub-1",
        ),
      ).toMatchObject({ status: "completed" });
      expect(harness.rangeRequests).toHaveLength(requestsBeforeRepair);
    } finally {
      harness.handle.dispose();
    }
  });

  it("repairs a cold turn body after a late completion for another turn", () => {
    const harness = createDeferredFlushHarness();
    try {
      const initial = windowedSnapshot({
        epoch: 1,
        rowCount: 11,
        tailFromOrdinal: 11,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-b"),
        },
      });
      const initReq = harness.lastRangeRequestId();
      harness.callbacks().onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "turn.completed",
          blockId: "turn-a-block",
          timestamp: 12,
          turnId: "t-a",
        },
      });
      const preCompletion = assistantWithBlocks("assistant-a", 10, "t-a", [
        textBlock("b-a", "working"),
      ]);
      harness.callbacks().onRange(
        rangeFrame({
          requestId: initReq,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-a")],
          messages: [preCompletion],
        }),
      );
      const repairRequestId = harness.lastRangeRequestId();
      expect(repairRequestId).not.toBe(initReq);
      const seated = harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === "assistant-a");
      expect(blockOf(seated, "b-a")).toMatchObject({ status: "streaming" });

      const completedBlock = {
        ...textBlock("b-a", "working"),
        status: "completed" as const,
      };
      const completed = assistantWithBlocks("assistant-a", 10, "t-a", [
        completedBlock,
      ]);
      const requestsBeforeRepair = harness.rangeRequests.length;
      harness.callbacks().onRange(
        rangeFrame({
          requestId: repairRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-a")],
          messages: [completed],
        }),
      );
      harness.flushDeltas();
      const repaired = harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === "assistant-a");
      expect(blockOf(repaired, "b-a")).toMatchObject({ status: "completed" });
      expect(harness.rangeRequests).toHaveLength(requestsBeforeRepair);
    } finally {
      harness.handle.dispose();
    }
  });

  it("retains cold turn and image repair entries across many absent turns without dropping repairs", () => {
    const harness = createDeferredFlushHarness();
    try {
      const initial = windowedSnapshot({
        epoch: 1,
        indexRevision: 1,
        rowCount: 11,
        tailFromOrdinal: 11,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      const updatedResolution = {
        source: "chart.png",
        canonicalSource: "chart.png",
        state: "resolved" as const,
        attachmentHash: "hash-1",
        mediaType: "image/png" as const,
        width: null,
        height: null,
      };
      harness.callbacks().onBlockDelta(
        createImageResolutionUpdatedFrame({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "image_resolution.updated",
            blockId: "assistant-10",
            messageId: "assistant-10",
            timestamp: 12,
            turnId: "t-9",
            entry: updatedResolution,
          },
        }),
      );
      for (let index = 0; index < 70; index += 1) {
        harness.callbacks().onBlockDelta(
          createImageResolutionUpdatedFrame({
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            event: {
              type: "image_resolution.updated",
              blockId: `assistant-absent-msg-${index}`,
              messageId: `assistant-absent-msg-${index}`,
              timestamp: 100 + index,
              turnId: `t-msg-${index}`,
              entry: updatedResolution,
            },
          }),
        );
        harness.callbacks().onBlockDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "turn.completed",
            blockId: `turn-absent-${index}`,
            timestamp: index,
            turnId: `t-absent-${index}`,
          },
        });
      }

      const omittedTail = windowedSnapshot({
        epoch: 1,
        indexRevision: null,
        rowCount: 11,
        tailFromOrdinal: 11,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...omittedTail,
        snapshot: {
          ...omittedTail.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });

      const beforeAbsentSnapshot = harness.rangeRequests.length;
      const absent = windowedSnapshot({
        epoch: 1,
        indexRevision: null,
        rowCount: 11,
        tailFromOrdinal: 10,
        tailMessages: [
          assistantWithBlocks("assistant-absent-0", 10, "t-absent-0", [
            textBlock("b-0", "old"),
          ]),
        ],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...absent,
        snapshot: {
          ...absent.snapshot,
          tail: {
            ...absent.snapshot.tail,
            rowIds: [assistantRowId("t-absent-0")],
          },
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      expect(harness.rangeRequests.length).toBeGreaterThan(
        beforeAbsentSnapshot,
      );
      const absentRepairRequestId = harness.lastRangeRequestId();
      const requestsBeforeAbsentRepair = harness.rangeRequests.length;
      harness.callbacks().onRange(
        rangeFrame({
          requestId: absentRepairRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-absent-0")],
          messages: [
            assistantWithBlocks("assistant-absent-0", 10, "t-absent-0", [
              { ...textBlock("b-0", "working"), status: "completed" },
            ]),
          ],
        }),
      );
      harness.flushDeltas();
      const absentMessage = harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === "assistant-absent-0");
      expect(blockOf(absentMessage, "b-0")).toMatchObject({
        status: "completed",
      });
      expect(harness.rangeRequests).toHaveLength(requestsBeforeAbsentRepair);

      const beforeOldestMessageSnapshot = harness.rangeRequests.length;
      const oldestColdSnapshot = windowedSnapshot({
        epoch: 1,
        indexRevision: null,
        rowCount: 11,
        tailFromOrdinal: 10,
        tailMessages: [
          assistantWithBlocks("assistant-absent-msg-0", 10, "t-msg-0", [
            textBlock("b-msg-0", "old"),
          ]),
        ],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...oldestColdSnapshot,
        snapshot: {
          ...oldestColdSnapshot.snapshot,
          tail: {
            ...oldestColdSnapshot.snapshot.tail,
            rowIds: [assistantRowId("t-msg-0")],
          },
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      expect(harness.rangeRequests.length).toBeGreaterThan(
        beforeOldestMessageSnapshot,
      );
      const requestsBeforeOldestMessageRepair = harness.rangeRequests.length;
      const repairedOldestMessage = assistantWithBlocks(
        "assistant-absent-msg-0",
        10,
        "t-msg-0",
        [textBlock("b-msg-0", "repaired")],
      );
      harness.callbacks().onRange(
        rangeFrame({
          requestId: harness.lastRangeRequestId(),
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-msg-0")],
          messages: [
            repairedOldestMessage.role === "assistant"
              ? {
                  ...repairedOldestMessage,
                  imageResolutions: [updatedResolution],
                }
              : repairedOldestMessage,
          ],
        }),
      );
      harness.flushDeltas();
      const oldestMessage = harness.handle.store
        .getState()
        .messages.find(
          (message) => message.messageId === "assistant-absent-msg-0",
        );
      expect(oldestMessage).toMatchObject({
        imageResolutions: [updatedResolution],
      });
      expect(harness.rangeRequests).toHaveLength(
        requestsBeforeOldestMessageRepair,
      );

      const beforeActiveSnapshot = harness.rangeRequests.length;
      const activeBody = turnBodyAt("before", 1);
      const staleWithoutResolution =
        activeBody.role === "assistant"
          ? { ...activeBody, imageResolutions: [] }
          : activeBody;
      const activeTurnSnapshot = windowedSnapshot({
        epoch: 1,
        indexRevision: null,
        rowCount: 11,
        tailFromOrdinal: 10,
        tailMessages: [staleWithoutResolution],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...activeTurnSnapshot,
        snapshot: {
          ...activeTurnSnapshot.snapshot,
          tail: {
            ...activeTurnSnapshot.snapshot.tail,
            rowIds: [assistantRowId("t-9")],
          },
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      expect(harness.rangeRequests.length).toBeGreaterThan(
        beforeActiveSnapshot,
      );
      expect(harness.rangeRequests.at(-1)?.toOrdinal).toBe(10);
      const requestsBeforeRepair = harness.rangeRequests.length;
      const repairedTurnBody = turnBodyAt("before", 1);
      const repairedBodyWithResolution =
        repairedTurnBody.role === "assistant"
          ? { ...repairedTurnBody, imageResolutions: [updatedResolution] }
          : repairedTurnBody;
      harness.callbacks().onRange(
        rangeFrame({
          requestId: harness.lastRangeRequestId(),
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [repairedBodyWithResolution],
        }),
      );
      harness.flushDeltas();
      expect(publishedTurnText(harness)).toBe("before");
      const activeMessage = harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === "assistant-10");
      expect(activeMessage).toMatchObject({
        imageResolutions: [updatedResolution],
      });
      expect(harness.rangeRequests).toHaveLength(requestsBeforeRepair);
    } finally {
      harness.handle.dispose();
    }
  });

  it("retries an overtaken cold image repair after another rebuilding snapshot", () => {
    const harness = createDeferredFlushHarness();
    try {
      const initial = windowedSnapshot({
        epoch: 1,
        rowCount: 11,
        tailFromOrdinal: 11,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      const updatedResolution = {
        source: "chart.png",
        canonicalSource: "chart.png",
        state: "resolved" as const,
        attachmentHash: "hash-1",
        mediaType: "image/png" as const,
        width: null,
        height: null,
      };
      harness.callbacks().onBlockDelta(
        createImageResolutionUpdatedFrame({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "image_resolution.updated",
            blockId: "assistant-10",
            messageId: "assistant-10",
            timestamp: 12,
            turnId: "t-9",
            entry: updatedResolution,
          },
        }),
      );
      const staleBody = turnBodyAt("before", 1);
      const staleWithoutResolution =
        staleBody.role === "assistant"
          ? { ...staleBody, imageResolutions: [] }
          : staleBody;
      const publish = (body: OpenMessage) => {
        const snapshot = windowedSnapshot({
          epoch: 1,
          indexRevision: null,
          rowCount: 11,
          tailFromOrdinal: 10,
          tailMessages: [body],
          accumulatedFileChangeCount: 0,
        });
        harness.callbacks().onWindowedSnapshot({
          ...snapshot,
          snapshot: {
            ...snapshot.snapshot,
            runStatus: "running",
            activeTurn: runningTurn("t-9"),
          },
        });
      };
      publish(staleWithoutResolution);
      const repair1 = harness.lastRangeRequestId();
      streamTextDelta(harness, " more");
      const repairBody =
        staleBody.role === "assistant"
          ? { ...staleBody, imageResolutions: [updatedResolution] }
          : staleBody;
      harness.callbacks().onRange(
        rangeFrame({
          requestId: repair1,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [repairBody],
        }),
      );
      publish(
        staleWithoutResolution.role === "assistant"
          ? {
              ...staleWithoutResolution,
              blocks: [textBlock("b-1", "before more")],
              blocksVersion: 2,
            }
          : staleWithoutResolution,
      );
      const repair2 = harness.lastRangeRequestId();
      expect(repair2).not.toBe(repair1);
      const requestsBeforeRepair = harness.rangeRequests.length;
      const finalBody = turnBodyAt("before more", 2);
      const finalWithResolution =
        finalBody.role === "assistant"
          ? { ...finalBody, imageResolutions: [updatedResolution] }
          : finalBody;
      harness.callbacks().onRange(
        rangeFrame({
          requestId: repair2,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [finalWithResolution],
        }),
      );
      harness.flushDeltas();
      const repaired = harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === "assistant-10");
      expect(
        repaired?.role === "assistant" ? repaired.imageResolutions : null,
      ).toEqual([updatedResolution]);
      expect(harness.rangeRequests).toHaveLength(requestsBeforeRepair);
    } finally {
      harness.handle.dispose();
    }
  });

  it("does not double-charge a turn when a mint-charged repair also serves a deferred cold message", () => {
    const harness = createDeferredFlushHarness();
    try {
      const initial = windowedSnapshot({
        epoch: 1,
        indexRevision: 1,
        rowCount: 11,
        tailFromOrdinal: 11,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      const updatedResolution = {
        source: "chart.png",
        canonicalSource: "chart.png",
        state: "resolved" as const,
        attachmentHash: "hash-1",
        mediaType: "image/png" as const,
        width: null,
        height: null,
      };
      streamTextDelta(harness, " latest");
      harness.callbacks().onBlockDelta(
        createImageResolutionUpdatedFrame({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "image_resolution.updated",
            blockId: "assistant-10-b",
            messageId: "assistant-10-b",
            timestamp: 12,
            turnId: "t-9",
            entry: updatedResolution,
          },
        }),
      );

      const rebuilding = windowedSnapshot({
        epoch: 1,
        indexRevision: null,
        rowCount: 11,
        tailFromOrdinal: 11,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...rebuilding,
        snapshot: {
          ...rebuilding.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });

      const seated = windowedSnapshot({
        epoch: 1,
        indexRevision: null,
        rowCount: 11,
        tailFromOrdinal: 10,
        tailMessages: [turnBodyAt("before", 1)],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...seated,
        snapshot: {
          ...seated.snapshot,
          tail: {
            ...seated.snapshot.tail,
            rowIds: [assistantRowId("t-9")],
          },
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      const m2StaleBase = assistantWithBlocks("assistant-10-b", 10, "t-9", [
        textBlock("b-2", "img"),
      ]);
      const m2Stale =
        m2StaleBase.role === "assistant"
          ? { ...m2StaleBase, imageResolutions: [] }
          : m2StaleBase;

      for (let attempt = 0; attempt < 2; attempt += 1) {
        streamTextDelta(harness, ` more-${attempt}`);
        const requestsBeforeRepair = harness.rangeRequests.length;
        harness.callbacks().onRange(
          rangeFrame({
            requestId: harness.lastRangeRequestId(),
            epoch: 1,
            fromOrdinal: 10,
            rowIds: [assistantRowId("t-9")],
            messages: [turnBodyAt("before", 1), m2Stale],
          }),
        );
        expect(harness.rangeRequests.length).toBeGreaterThan(
          requestsBeforeRepair,
        );
      }

      const requestsBeforeRepair = harness.rangeRequests.length;
      const m2Final =
        m2Stale.role === "assistant"
          ? { ...m2Stale, imageResolutions: [updatedResolution] }
          : m2Stale;
      harness.callbacks().onRange(
        rangeFrame({
          requestId: harness.lastRangeRequestId(),
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before latest more-0 more-1", 4), m2Final],
        }),
      );
      harness.flushDeltas();
      expect(publishedTurnText(harness)).toBe("before latest more-0 more-1");
      const secondMessage = harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === "assistant-10-b");
      expect(
        secondMessage?.role === "assistant"
          ? secondMessage.imageResolutions
          : null,
      ).toEqual([updatedResolution]);
      expect(harness.rangeRequests.slice(requestsBeforeRepair)).toEqual([]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("does not repair a deferred turn removed by a replacement snapshot", () => {
    const harness = createDeferredFlushHarness();
    try {
      const initial = windowedSnapshot({
        epoch: 1,
        rowCount: 11,
        tailFromOrdinal: 11,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      streamTextDelta(harness, " latest");
      const requestsBeforeRemoved = harness.rangeRequests.length;
      const replacement = windowedSnapshot({
        epoch: 2,
        rowCount: 1,
        tailFromOrdinal: 0,
        tailMessages: [userMessage("u-other", 1)],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...replacement,
        snapshot: {
          ...replacement.snapshot,
          runStatus: "idle",
          activeTurn: null,
        },
      });
      harness.flushDeltas();
      expect(harness.rangeRequests).toHaveLength(requestsBeforeRemoved);
      expect(harness.handle.store.getState().activeTurn).toBeNull();
      expect(
        harness.handle.store
          .getState()
          .messages.map((message) => message.messageId),
      ).toContain("u-other");
    } finally {
      harness.handle.dispose();
    }
  });

  it("repairs a cold image resolution after an older replacement snapshot", () => {
    const harness = createDeferredFlushHarness();
    try {
      const initial = windowedSnapshot({
        epoch: 1,
        rowCount: 11,
        tailFromOrdinal: 11,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot(initial);
      const initialRequestId = harness.lastRangeRequestId();
      const updatedResolution = {
        source: "chart.png",
        canonicalSource: "chart.png",
        state: "resolved" as const,
        attachmentHash: "hash-1",
        mediaType: "image/png" as const,
        width: null,
        height: null,
      };
      harness.callbacks().onBlockDelta(
        createImageResolutionUpdatedFrame({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "image_resolution.updated",
            blockId: "assistant-10",
            messageId: "assistant-10",
            timestamp: 12,
            turnId: "t-9",
            entry: updatedResolution,
          },
        }),
      );
      const oldBody = turnBodyAt("before", 1);
      const staleBody =
        oldBody.role === "assistant"
          ? { ...oldBody, imageResolutions: [] }
          : oldBody;
      const replacement = windowedSnapshot({
        epoch: 1,
        rowCount: 11,
        tailFromOrdinal: 10,
        tailMessages: [staleBody],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot(replacement);
      const repairRequestId = harness.lastRangeRequestId();
      expect(repairRequestId).not.toBe(initialRequestId);
      const requestsBeforeRepair = harness.rangeRequests.length;
      const repairedBody =
        oldBody.role === "assistant"
          ? { ...oldBody, imageResolutions: [updatedResolution] }
          : oldBody;
      harness.callbacks().onRange(
        rangeFrame({
          requestId: repairRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [repairedBody],
        }),
      );
      harness.flushDeltas();
      const repaired = harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === "assistant-10");
      expect(
        repaired?.role === "assistant" ? repaired.imageResolutions : null,
      ).toEqual([updatedResolution]);
      expect(harness.rangeRequests).toHaveLength(requestsBeforeRepair);
    } finally {
      harness.handle.dispose();
    }
  });

  it("does not replay a text delta onto a current retained-turn range while deferred", () => {
    const harness = createDeferredFlushHarness();
    try {
      const retained = turnBodyAt("alpha", 1);
      const initial = windowedSnapshot({
        epoch: 1,
        rowCount: 11,
        tailFromOrdinal: 10,
        tailMessages: [retained],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      const deferred = windowedSnapshot({
        epoch: 1,
        rowCount: 12,
        tailFromOrdinal: 12,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...deferred,
        snapshot: {
          ...deferred.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      const requestId = harness.lastRangeRequestId();
      streamTextDelta(harness, " beta");
      harness.callbacks().onRange(
        rangeFrame({
          requestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9"), "row-2"],
          messages: [turnBodyAt("alpha beta", 2), userMessage("u-2", 12)],
        }),
      );
      harness.flushDeltas();
      const current = harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === "assistant-10");
      expect({
        text: publishedTurnText(harness),
        blocksVersion:
          current?.role === "assistant" ? current.blocksVersion : null,
      }).toEqual({ text: "alpha beta", blocksVersion: 2 });
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps turn B's live message and usage when turn A completes late", () => {
    const harness = createDeferredFlushHarness();
    try {
      const turnA = assistantWithBlocks("assistant-a", 10, "turn-a", [
        toolCallBlockSchema.parse({
          type: "tool_call",
          blockId: "block-a",
          timestamp: 10,
          status: "streaming",
          toolName: "bash",
          error: null,
        }),
      ]);
      const initial = windowedSnapshot({
        epoch: 1,
        rowCount: 1,
        tailFromOrdinal: 0,
        tailMessages: [turnA],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("turn-a"),
        },
      });
      completeActiveTurn(harness.callbacks());
      raiseActiveTurn(harness.callbacks(), "turn-b");
      harness.callbacks().onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "text.delta",
          blockId: "block-b",
          timestamp: 11,
          delta: "turn B live text",
        },
      });
      const turnBUsage = {
        inputTokens: 21,
        outputTokens: 8,
        totalTokens: 29,
      };
      harness.callbacks().onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "usage.updated",
          blockId: "turn-b",
          turnId: "turn-b",
          timestamp: 12,
          usage: turnBUsage,
        },
      });
      harness.callbacks().onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "turn.completed",
          blockId: "turn-a",
          turnId: "turn-a",
          timestamp: 13,
          usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
        },
      });
      harness.flushDeltas();

      const state = harness.handle.store.getState();
      const turnARow = state.messages.find(
        (message) => message.messageId === "assistant-a",
      );
      const turnABlock = blockOf(turnARow, "block-a");
      expect(turnABlock?.status).toBe("completed");
      expect(state.liveAssistantMessage).toMatchObject({
        turnId: "turn-b",
        blocks: [expect.objectContaining({ text: "turn B live text" })],
      });
      expect(state.liveTurnUsage).toEqual(turnBUsage);
    } finally {
      harness.handle.dispose();
    }
  });

  it("drains buffered deltas before seating a windowed snapshot that replaces a deferred snapshot", () => {
    const harness = createDeferredFlushHarness();
    try {
      const { openRow } = seedDeferredRequestTurn(harness);
      const replacement = windowedSnapshot({
        epoch: 1,
        rowCount: 3,
        tailFromOrdinal: 1,
        tailMessages: [openRow, userMessage("u-2", 12)],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot({
        ...replacement,
        snapshot: {
          ...replacement.snapshot,
          runStatus: "running",
          activeTurn: runningTurn("t-9"),
        },
      });
      harness.flushDeltas();

      expect(requestRowSummary(harness)).toEqual({
        blocksVersion: 3,
        outcome: "answered",
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it("scrolling through history does not spend the streaming row's repair budget", () => {
    // The reader scrolls away between a demotion and its re-plan, so the request
    // the planner mints next is for scrollback - which owes nothing and repairs
    // nothing. Charging the budget for those spent it on history: by the time
    // the reader came back to the streaming row there were no rounds left, and a
    // write that overtook its answer went unrepaired. Only a request covering
    // the rows the demotion opened is a repair.
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      // Three row-10 requests outstanding, each followed by a history request
      // that takes the dedup slot.
      const rowTenRequestIds: string[] = [];
      let historyOrdinal = 14;
      for (let pass = 0; pass < 3; pass += 1) {
        harness.handle.store
          .getState()
          .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
        rowTenRequestIds.push(harness.lastRangeRequestId());
        historyOrdinal += 1;
        harness.handle.store.getState().reportVisibleTranscriptRange({
          fromOrdinal: historyOrdinal,
          toOrdinal: historyOrdinal + 1,
        });
      }

      streamTextDelta(harness, " missed");
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      // Each row-10 answer demotes while the reader is in history, so its
      // re-plan is deduplicated and the NEXT request minted is scrollback.
      for (const requestId of rowTenRequestIds) {
        harness.callbacks().onRange(
          rangeFrame({
            requestId,
            epoch: 1,
            fromOrdinal: 10,
            rowIds: [assistantRowId("t-9")],
            messages: [turnBodyAt("before", 1)],
          }),
        );
        historyOrdinal += 1;
        harness.handle.store.getState().reportVisibleTranscriptRange({
          fromOrdinal: historyOrdinal,
          toOrdinal: historyOrdinal + 1,
        });
      }

      // Back to the streaming row, where a write overtakes the answer.
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const returnRequestId = harness.lastRangeRequestId();
      streamTextDelta(harness, " later");
      harness.callbacks().onIndexChanged(streamingRowEcho(2));

      harness.callbacks().onRange(
        rangeFrame({
          requestId: returnRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before missed", 2)],
        }),
      );

      // Rounds are still available, so the repair goes out and recovers.
      const repairId = harness.lastRangeRequestId();
      expect(repairId).not.toBe(returnRequestId);
      harness.callbacks().onRange(
        rangeFrame({
          requestId: repairId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before missed later", 3)],
        }),
      );

      expect(publishedTurnText(harness)).toBe("before missed later");
    } finally {
      harness.handle.dispose();
    }
  });

  it("protects the drawn body from an old answer once no repair can follow", () => {
    // Forfeiting the held copy's authority buys a repair: the served body may be
    // older than what is drawn, and the catch-up afterwards is what makes that
    // acceptable. Past the cap no catch-up comes, so an answer still in flight
    // from before the write would replace the best body the client has with a
    // worse one and nothing would put it back.
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const stragglerId = harness.lastRangeRequestId();
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 12, toOrdinal: 13 });
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      let requestId = harness.lastRangeRequestId();

      streamTextDelta(harness, " missed");
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      // Every catch-up is overtaken, so the budget runs out. Versionless
      // throughout: nothing on the records can order these copies.
      for (let round = 1; round <= 6; round += 1) {
        harness.callbacks().onRange(
          rangeFrame({
            requestId,
            epoch: 1,
            fromOrdinal: 10,
            rowIds: [assistantRowId("t-9")],
            messages: [versionlessTurnBody(`slice-${round}`)],
          }),
        );
        const next = harness.lastRangeRequestId();
        if (next === requestId) break;
        requestId = next;
        streamTextDelta(harness, ` later-${round}`);
        harness.callbacks().onIndexChanged(streamingRowEcho(round + 1));
      }
      const exhaustedText = publishedTurnText(harness);
      const exhaustedRequests = harness.rangeRequests.length;

      // The straggler, sliced before any of it.
      harness.callbacks().onRange(
        rangeFrame({
          requestId: stragglerId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [versionlessTurnBody("before")],
        }),
      );

      // The drawn body is not rolled backward, and nothing restarts the rounds.
      expect(publishedTurnText(harness)).toBe(exhaustedText);
      expect(harness.rangeRequests).toHaveLength(exhaustedRequests);
    } finally {
      harness.handle.dispose();
    }
  });

  it("an event the reducer rejects for another turn is not a write to this one", () => {
    // The mark is evidence about the STREAMING turn's body. A late
    // `usage.updated` from a previous turn is rejected by the reducer and
    // changes nothing, so counting it as a write retired a catch-up answer that
    // was current and spent a round asking the host to re-send an unchanged
    // body.
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const firstRequestId = harness.lastRangeRequestId();
      streamTextDelta(harness, " missed");
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      harness.callbacks().onRange(
        rangeFrame({
          requestId: firstRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before", 1)],
        }),
      );
      const catchUpRequestId = harness.lastRangeRequestId();
      expect(catchUpRequestId).not.toBe(firstRequestId);

      // Valid frame, previous turn, rejected by the reducer.
      harness.callbacks().onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "usage.updated",
          blockId: "usage-t-8",
          turnId: "t-8",
          timestamp: 6,
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        },
      });

      harness.callbacks().onRange(
        rangeFrame({
          requestId: catchUpRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before missed", 2)],
        }),
      );

      // The stream was quiet, so this answer is final: no third request.
      expect(publishedTurnText(harness)).toBe("before missed");
      expect(harness.lastRangeRequestId()).toBe(catchUpRequestId);
    } finally {
      harness.handle.dispose();
    }
  });

  it("installs the LAST authorised repair's own answer", () => {
    // The boundary between "may I authorise another repair" and "is this answer
    // the repair I authorised". Rounds are charged when a request is sent, so by
    // the time the third one's answer arrives the budget already reads as spent.
    // Asking the budget question there rejected the very body that repair went
    // out to fetch and certified the torn copy in its place - the whole episode
    // spending three round trips and then discarding the answer that closed it.
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const firstRequestId = harness.lastRangeRequestId();
      streamTextDelta(harness, " missed");
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      // A seats `before` and asks for B.
      harness.callbacks().onRange(
        rangeFrame({
          requestId: firstRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [versionlessTurnBody("before")],
        }),
      );

      // Two overtaken repairs, which spend the first two rounds.
      const overtaken = [
        { delta: " later-1", slice: "before missed" },
        { delta: " later-2", slice: "before missed later-1" },
      ];
      let requestId = harness.lastRangeRequestId();
      overtaken.forEach((step, index) => {
        streamTextDelta(harness, step.delta);
        harness.callbacks().onIndexChanged(streamingRowEcho(index + 2));
        harness.callbacks().onRange(
          rangeFrame({
            requestId,
            epoch: 1,
            fromOrdinal: 10,
            rowIds: [assistantRowId("t-9")],
            messages: [versionlessTurnBody(step.slice)],
          }),
        );
        const next = harness.lastRangeRequestId();
        expect(next).not.toBe(requestId);
        requestId = next;
      });

      // The third and last permitted repair, asked and answered across a quiet
      // stream, carrying everything.
      harness.callbacks().onRange(
        rangeFrame({
          requestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [versionlessTurnBody("before missed later-1 later-2")],
        }),
      );

      expect(publishedTurnText(harness)).toBe("before missed later-1 later-2");
      // And it settled: no fourth request, and the row is fresh.
      expect(harness.lastRangeRequestId()).toBe(requestId);
      const settled = harness.handle.store.getState().transcriptWindow;
      expect(settled.spans.some((span) => span.fromOrdinal === 10)).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it("reconciles SEVERAL writes buffered across a whole repair episode", () => {
    // The flush seam again, widened: two writes sit in the coordinator's buffer
    // across an entire repair round rather than one across a single seat. The
    // drain has to apply both before the fold, the version comparison has to see
    // the body they produced, and the episode still has to converge on the full
    // text - not on the catch-up's older slice, and not on it twice.
    const harness = createDeferredFlushHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const firstRequestId = harness.lastRangeRequestId();

      // Dropped: flushed while nothing holds the turn.
      streamTextDelta(harness, " missed");
      harness.flushDeltas();
      harness.callbacks().onIndexChanged(streamingRowEcho(1));

      harness.callbacks().onRange(
        rangeFrame({
          requestId: firstRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before", 1)],
        }),
      );
      const catchUpRequestId = harness.lastRangeRequestId();
      expect(catchUpRequestId).not.toBe(firstRequestId);

      // Two writes the client has but has not applied, spanning the catch-up.
      streamTextDelta(harness, " later-1");
      harness.callbacks().onIndexChanged(streamingRowEcho(2));
      streamTextDelta(harness, " later-2");
      harness.callbacks().onIndexChanged(streamingRowEcho(3));

      harness.callbacks().onRange(
        rangeFrame({
          requestId: catchUpRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before missed", 2)],
        }),
      );

      // The drain applied both buffered writes before the seat, so the drawn
      // body carries them and the older slice does not displace it.
      expect(publishedTurnText(harness)).toBe("before later-1 later-2");
      const repairId = harness.lastRangeRequestId();
      expect(repairId).not.toBe(catchUpRequestId);

      // The quiet repair carries everything the host has.
      harness.callbacks().onRange(
        rangeFrame({
          requestId: repairId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [turnBodyAt("before missed later-1 later-2", 4)],
        }),
      );
      harness.flushDeltas();

      expect(publishedTurnText(harness)).toBe("before missed later-1 later-2");
      expect(harness.lastRangeRequestId()).toBe(repairId);
    } finally {
      harness.handle.dispose();
    }
  });

  it("does not roll the drawn body back for an answer that can queue no repair", () => {
    // A STEER row of the streaming turn carries the whole turn's records - its
    // projection sources the turn's messages - so an answer serving only that
    // row passes the records test. But it is not one of the turn's ASSISTANT
    // rows, so it yields no ordinal to retire: the demotion never happens, no
    // repair is queued, and nothing is logged. Forfeiting the held copy's
    // authority there installed an older served body over the drawn one with no
    // gap left to re-request it - silently, and only for versionless bodies.
    // No repair possible means no forfeit.
    const harness = createWindowedHarness();
    try {
      seatSplitTurnTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const firstRequestId = harness.lastRangeRequestId();
      streamTextDelta(harness, " missed");
      // Named with the SLICE's row id: a bare `assistant:` id would contradict
      // this skeleton and void the index instead of echoing.
      harness.callbacks().onIndexChanged(
        indexChangedFrame({
          epoch: 1,
          rowCount: 40,
          indexRevision: 1,
          changes: [
            {
              type: "updated",
              entries: [
                {
                  ordinal: 10,
                  entry: {
                    rowId: assistantSliceRowId("t-9", 0, true),
                    createdAt: 10,
                    role: "assistant",
                    byteLength: 4096,
                    bodyDigest: "d10-echo",
                  },
                },
              ],
            },
          ],
        }),
      );

      // The turn is unsound and its body is drawn from the stream.
      harness.callbacks().onRange(
        rangeFrame({
          requestId: firstRequestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantSliceRowId("t-9", 0, true)],
          messages: [versionlessTurnBody("before")],
        }),
      );
      streamTextDelta(harness, " later");
      const drawn = publishedTurnText(harness);
      expect(drawn).toBe("before later");
      const repair = harness.rangeRequests.at(-1);
      expect(repair).toMatchObject({ fromOrdinal: 10, toOrdinal: 10 });
      harness.handle.store.getState().requestFindReadOrdinal(11);
      const steer = harness.rangeRequests.at(-1);
      if (steer === undefined) throw new Error("Expected a steer request");
      expect(steer).toMatchObject({ fromOrdinal: 11, toOrdinal: 11 });
      expect(steer.requestId).not.toBe(repair?.requestId);
      const requestsBefore = harness.rangeRequests.length;

      harness.callbacks().onRange(
        rangeFrame({
          requestId: steer.requestId,
          epoch: 1,
          fromOrdinal: 11,
          rowIds: ["steer:q-9"],
          messages: [versionlessTurnBody("before missed")],
        }),
      );

      // The drawn body survives. Rolling it back would be a regression against
      // base, and the branch that did it queued nothing to put it right.
      expect(publishedTurnText(harness)).toBe(drawn);
      // The steer answer creates no obligation of its own: the only request
      // minted after it is the re-ask for ordinal 10, the turn's own row, whose
      // repair was owed before this answer and which this answer did not serve.
      expect(harness.rangeRequests.length).toBe(requestsBefore + 1);
      const reAsk = harness.rangeRequests.at(-1);
      expect(reAsk?.fromOrdinal).toBe(10);
      expect(reAsk?.toOrdinal).toBe(10);
    } finally {
      harness.handle.dispose();
    }
  });

  it("a streaming echo against a HELD turn owes no refresh", () => {
    // The refresh exists only for the unheld seat. When the tail already
    // holds the turn, the deltas rewrote that copy in place, so the answer is
    // current and seats once with nothing further asked.
    const harness = createWindowedHarness();
    try {
      seatedTailHoldingTurn(harness, "t-9");
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const requestId = harness.lastRangeRequestId();

      for (let revision = 1; revision <= 3; revision += 1) {
        harness.callbacks().onIndexChanged(streamingRowEcho(revision));
      }
      harness.callbacks().onRange(
        rangeFrame({
          requestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("t-9")],
          messages: [assistantWithBlocks("assistant-10", 10, "t-9", [])],
        }),
      );

      const window = harness.handle.store.getState().transcriptWindow;
      expect(window.spans.some((span) => span.fromOrdinal === 10)).toBe(true);
      expect(harness.rangeRequests).toHaveLength(1);
    } finally {
      harness.handle.dispose();
    }
  });

  // The ninth read retires the two oldest. Four more pairs also displace
  // the original send time from the eight-entry history.
  const advanceUnansweredReads = (
    read: (fromOrdinal: number) => void,
    reads: number,
  ): number => {
    let settledMs = 0;
    for (let i = 0; i < reads; i++) {
      read(i < 10 ? i : i + 1);
      if (i > 0) {
        const waitMs = i === 1 ? 100 : 750;
        vi.advanceTimersByTime(waitMs);
        settledMs += waitMs;
      }
    }
    return settledMs;
  };

  // Nothing tracks these answers' rows, and no index has arrived to judge
  // them by.
  const JUDGED_BY_INDEX: ReadonlySet<string> = new Set([
    "epoch-changed",
    "reindexed",
    "reset",
    "evicted",
    "untracked",
  ]);

  it.each([
    "epoch-changed",
    "reindexed",
    "reset",
    "evicted",
    "untracked",
    "finished-turn",
    "indexed-record",
    "partial-rewrite",
  ] as const)(
    "logs the original range age and rejection reason (%s)",
    (reason) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const held = JUDGED_BY_INDEX.has(reason);
      const log = vi
        .spyOn(appLogger, held ? "info" : "warn")
        .mockImplementation(() => {});
      const harness = createWindowedHarness();
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const read = (fromOrdinal: number) =>
          store.getState().reportVisibleTranscriptRange({
            fromOrdinal,
            toOrdinal: fromOrdinal + 1,
          });
        cb.onWindowedSnapshot(
          windowedSnapshot({
            epoch: 1,
            rowCount: 40,
            tailFromOrdinal: 20,
            tailMessages: [userMessage("row-20", 20)],
            accumulatedFileChangeCount: 0,
            indexRevision: 0,
          }),
        );
        if (reason === "finished-turn") raiseActiveTurn(cb, "t-9");
        read(10);
        const requestId = harness.lastRangeRequestId();
        vi.advanceTimersByTime(40);
        let settledMs = 0;
        let rowId = assistantRowId("t-9");
        if (reason === "epoch-changed" || reason === "reindexed") {
          cb.onIndexChanged(
            indexChangedFrame({
              epoch: reason === "epoch-changed" ? 2 : 1,
              rowCount: 40,
              indexRevision: 1,
              changes: [{ type: "reindexed" }],
            }),
          );
        } else if (reason === "reset") {
          seatedTail(harness);
        } else if (reason === "evicted" || reason === "untracked") {
          settledMs = advanceUnansweredReads(
            read,
            reason === "evicted" ? 8 : 12,
          );
        } else if (reason === "finished-turn") {
          streamTextDelta(harness, " newer");
          completeActiveTurn(cb);
        } else {
          // The sibling is unknown when the update arrives. Only an
          // assistant update records a revision against the turn key.
          const skeleton = splitTurnSkeleton();
          const entries = skeleton.chunk.entries;
          rowId = entries[10].rowId;
          const ordinal = reason === "indexed-record" ? 12 : 11;
          const entry: RowSkeletonEntry = {
            ...entries[ordinal],
            role: ordinal === 12 ? "assistant" : "user",
            createdAt: 10,
          };
          entries[ordinal] = entry;
          cb.onIndexChanged(
            indexChangedFrame({
              epoch: 1,
              rowCount: 40,
              indexRevision: 1,
              changes: [{ type: "updated", entries: [{ ordinal, entry }] }],
            }),
          );
          cb.onSkeletonChunk(skeleton);
          expect(store.getState().transcriptWindow.skeletonComplete).toBe(true);
        }
        vi.advanceTimersByTime(31);
        cb.onRange(
          rangeFrame({
            requestId,
            epoch: 1,
            fromOrdinal: 10,
            rowIds: [rowId],
            messages: [versionlessTurnBody("before")],
          }),
        );
        expect(publishedTurnText(harness)).toBeUndefined();
        expect(log).toHaveBeenCalledWith(
          held
            ? "[transcript] held a range answer until the index is complete"
            : "[transcript] discarded a range answer as stale",
          expect.objectContaining({
            requestId,
            reason,
            rows: 1,
            sendToAnswerMs: reason === "untracked" ? null : 71 + settledMs,
          }),
        );
      } finally {
        harness.handle.dispose();
        log.mockRestore();
        vi.useRealTimers();
      }
    },
  );

  it("logs every discarded range answer", () => {
    // A discarded answer has no other trace on screen or in the desktop log;
    // the placeholder it would have filled looks like one nothing has asked
    // for yet. The warning is the only way the loop above is diagnosable
    // from outside.
    const warn = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
    const info = vi.spyOn(appLogger, "info").mockImplementation(() => {});
    const harness = createWindowedHarness();
    try {
      seatedTail(harness);
      raiseActiveTurn(harness.callbacks(), "t-9");

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
      const requestId = harness.lastRangeRequestId();

      // A different turn's row: not an echo, so the in-flight request is
      // superseded and its answer must be discarded - and logged.
      harness.callbacks().onIndexChanged(
        indexChangedFrame({
          epoch: 1,
          rowCount: 40,
          indexRevision: 1,
          changes: [
            {
              type: "updated",
              entries: [
                {
                  ordinal: 10,
                  entry: {
                    rowId: assistantRowId("other-turn"),
                    createdAt: 10,
                    role: "assistant",
                    byteLength: 4096,
                    bodyDigest: "d10-other",
                  },
                },
              ],
            },
          ],
        }),
      );
      harness.callbacks().onRange(
        rangeFrame({
          requestId,
          epoch: 1,
          fromOrdinal: 10,
          rowIds: [assistantRowId("other-turn")],
          messages: [assistantWithBlocks("assistant-10", 10, "other-turn", [])],
        }),
      );

      expect(warn).toHaveBeenCalledWith(
        "[transcript] discarded a range answer as stale",
        expect.objectContaining({
          chatId: CHAT_ID,
          requestId,
          epoch: 1,
          fromOrdinal: 10,
          rows: 1,
          awaited: true,
          reason: "updated",
        }),
      );

      // An answer framed against an epoch this window has left waits for the
      // index to judge it, and is logged under its own reason.
      const lateRequestId = harness.lastRangeRequestId();
      harness.callbacks().onRange(
        rangeFrame({
          requestId: lateRequestId,
          epoch: 0,
          fromOrdinal: 10,
          rowIds: [assistantRowId("other-turn")],
          messages: [assistantWithBlocks("assistant-10", 10, "other-turn", [])],
        }),
      );
      expect(info).toHaveBeenCalledWith(
        "[transcript] held a range answer until the index is complete",
        expect.objectContaining({
          requestId: lateRequestId,
          reason: "older-index",
        }),
      );
    } finally {
      warn.mockRestore();
      info.mockRestore();
      harness.handle.dispose();
    }
  });
});

describe("accumulated-change chunks", () => {
  it("assembles chunks in order and lets a fresh first chunk replace the set", () => {
    const harness = createWindowedHarness();
    try {
      const summary = (filePath: string): ChatAccumulatedFileChangeSummary => ({
        filePath,
        operation: "edit",
        diffSource: "snapshot",
        reason: "snapshot",
        undoable: true,
        hasContents: true,
        digest: `d-${filePath}`,
        counts: { additions: 1, deletions: 0 },
      });

      // The chunks follow a windowed snapshot on the wire, and the store now
      // requires that: a chunk arriving on a session that has NOT negotiated
      // the windowed line is a straggler from an abandoned epoch, and seating
      // it would leave the panel serving rows the legacy line has no way to
      // clear.
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0)],
          accumulatedFileChangeCount: 3,
        }),
      );
      const ownedBeforeAssembly =
        getProcessMemoryRuntime().chatWindows.estimatedOwnedStateHeapBytes();

      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 0,
          generation: 1,
          summaries: [summary("a.ts"), summary("b.ts")],
          isFinal: false,
        },
      });
      expect(
        harness.handle.store.getState().accumulatedFileChangeSummaries,
      ).toEqual([]);
      expect(
        getProcessMemoryRuntime().chatWindows.estimatedOwnedStateHeapBytes(),
      ).toBeGreaterThan(ownedBeforeAssembly);
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 2,
          generation: 1,
          summaries: [summary("c.ts")],
          isFinal: true,
        },
      });
      expect(
        harness.handle.store
          .getState()
          .accumulatedFileChangeSummaries.map((entry) => entry.filePath),
      ).toEqual(["a.ts", "b.ts", "c.ts"]);

      // A re-streamed set starts at 0 and must REPLACE, not append - otherwise
      // a reconnect doubles every row the panel shows.
      //
      // The snapshot that carries the new epoch comes first, because on the
      // wire it always does: the host emits these chunks only from
      // `reconcileWindowedIndex`, which runs inside
      // `emitWindowedSnapshotToSubscriber` and after the snapshot frame. A
      // chunk naming an epoch the client has never been told about is
      // therefore not a re-stream but a straggler, and is dropped as one.
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 5,
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0)],
          accumulatedFileChangeCount: 1,
        }),
      );
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 5,
          fromIndex: 0,
          generation: 2,
          summaries: [summary("z.ts")],
          isFinal: true,
        },
      });
      expect(
        harness.handle.store
          .getState()
          .accumulatedFileChangeSummaries.map((entry) => entry.filePath),
      ).toEqual(["z.ts"]);
    } finally {
      harness.handle.dispose();
    }
  });

  /**
   * A chunk that starts PAST the assembled end is one whose predecessor was
   * dropped. `slice(0, fromIndex)` cannot say so - on a shorter array it
   * returns the whole thing and appends, so every entry from there on sits
   * BELOW the index the host gave it and the panel attributes each row's
   * digest and counts to the wrong file.
   */
  it("drops an accumulated chunk whose predecessor was lost, rather than misplacing it", () => {
    const harness = createWindowedHarness();
    try {
      const summary = (filePath: string): ChatAccumulatedFileChangeSummary => ({
        filePath,
        operation: "edit",
        diffSource: "snapshot",
        reason: "snapshot",
        undoable: true,
        hasContents: true,
        digest: `d-${filePath}`,
        counts: { additions: 1, deletions: 0 },
      });
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0)],
          accumulatedFileChangeCount: 4,
        }),
      );
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 0,
          generation: 1,
          summaries: [summary("a.ts")],
          isFinal: false,
        },
      });
      // fromIndex 3 against an assembled length of 1: chunk 2 never arrived.
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 3,
          generation: 1,
          summaries: [summary("d.ts")],
          isFinal: true,
        },
      });

      const state = harness.handle.store.getState();
      // "d.ts" is NOT seated at index 1 wearing "b.ts"'s position - and the
      // partial assembly ("a.ts" alone, 1 of 4) is never published either: a
      // generation is assembled off-screen and swaps in only once whole, so
      // the panel shows the previous complete set (here: nothing) rather than
      // flashing a partial replacement.
      expect(
        state.accumulatedFileChangeSummaries.map((entry) => entry.filePath),
      ).toEqual([]);
      // And the shortfall stays visible, which is what holds "Review all" back.
      expect(
        state.accumulatedFileChangeCount -
          state.accumulatedFileChangeSummaries.length,
      ).toBe(4);
      // Dropping alone would strand the panel: the host records the set it
      // just sent, so a chunk lost in transit leaves it believing this
      // subscriber holds that generation - ordinary traffic over an unchanged
      // set sends nothing. The resnapshot is the restart.
      expect(harness.resnapshotCount()).toBe(1);
    } finally {
      harness.handle.dispose();
    }
  });

  /**
   * A replacement generation assembles off-screen and swaps in atomically.
   * Publishing its first chunk repainted the panel with a partial set - the
   * "2 files changed" flash mid-restream over a complete 6-file set - so the
   * previous complete generation stays published until the replacement
   * reaches the authoritative count.
   */
  it("holds the previous complete summary set until the replacement generation is whole", () => {
    const harness = createWindowedHarness();
    try {
      const summary = (filePath: string): ChatAccumulatedFileChangeSummary => ({
        filePath,
        operation: "edit",
        diffSource: "snapshot",
        reason: "snapshot",
        undoable: true,
        hasContents: true,
        digest: `d-${filePath}`,
        counts: { additions: 1, deletions: 0 },
      });
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0)],
          accumulatedFileChangeCount: 3,
        }),
      );
      // Generation 1 completes and publishes.
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 0,
          generation: 1,
          summaries: [summary("a.ts"), summary("b.ts"), summary("c.ts")],
          isFinal: true,
        },
      });
      expect(
        harness.handle.store
          .getState()
          .accumulatedFileChangeSummaries.map((entry) => entry.filePath),
      ).toEqual(["a.ts", "b.ts", "c.ts"]);
      expect(
        harness.handle.store.getState().accumulatedSummaryGenerationSeated,
      ).toBe(true);

      // Generation 2's first chunk covers 1 of 3: the published set must not
      // move, and the un-seated flag is what keeps the completion watchdog
      // measuring the assembly rather than the retained array.
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 0,
          generation: 2,
          summaries: [summary("x.ts")],
          isFinal: false,
        },
      });
      expect(
        harness.handle.store
          .getState()
          .accumulatedFileChangeSummaries.map((entry) => entry.filePath),
      ).toEqual(["a.ts", "b.ts", "c.ts"]);
      expect(
        harness.handle.store.getState().accumulatedSummaryGenerationSeated,
      ).toBe(false);

      // The generation completes to the authoritative count: the set swaps
      // atomically.
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 1,
          generation: 2,
          summaries: [summary("y.ts"), summary("z.ts")],
          isFinal: true,
        },
      });
      expect(
        harness.handle.store
          .getState()
          .accumulatedFileChangeSummaries.map((entry) => entry.filePath),
      ).toEqual(["x.ts", "y.ts", "z.ts"]);
      expect(
        harness.handle.store.getState().accumulatedSummaryGenerationSeated,
      ).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  /**
   * The un-seat this store used to skip. A chunk of a LATER generation whose
   * `fromIndex` is not 0 cannot itself seat - its predecessors, including that
   * generation's own first chunk, were dropped - but the generation WAS
   * observed on the ledger, so the trust flags must publish that a
   * replacement is running. The previous shape returned before publishing,
   * leaving `accumulatedSummaryGenerationSeated` vouching for the SUPERSEDED
   * generation while its replacement was already known to be in flight.
   */
  it("un-seats when a later generation's chunk cannot itself seat", () => {
    const harness = createWindowedHarness();
    try {
      const summary = (filePath: string): ChatAccumulatedFileChangeSummary => ({
        filePath,
        operation: "edit",
        diffSource: "snapshot",
        reason: "snapshot",
        undoable: true,
        hasContents: true,
        digest: `d-${filePath}`,
        counts: { additions: 1, deletions: 0 },
      });
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0)],
          accumulatedFileChangeCount: 3,
        }),
      );
      // Generation 1 completes and seats.
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 0,
          generation: 1,
          summaries: [summary("a.ts"), summary("b.ts"), summary("c.ts")],
          isFinal: true,
        },
      });
      expect(
        harness.handle.store.getState().accumulatedSummaryGenerationSeated,
      ).toBe(true);

      const before = harness.resnapshotCount();

      // Generation 2's first OBSERVED chunk is not index 0: everything before
      // it in that generation - including its real first chunk - was dropped.
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 1,
          generation: 2,
          summaries: [summary("y.ts")],
          isFinal: false,
        },
      });

      // The published set is unchanged - the chunk cannot seat at the wrong
      // offset - but the trust flags must stop vouching for it as settled.
      expect(
        harness.handle.store
          .getState()
          .accumulatedFileChangeSummaries.map((entry) => entry.filePath),
      ).toEqual(["a.ts", "b.ts", "c.ts"]);
      expect(
        harness.handle.store.getState().accumulatedSummaryGenerationSeated,
      ).toBe(false);
      expect(
        harness.handle.store.getState().accumulatedSummaryAssemblyStarted,
      ).toBe(true);
      // And the restream is what recovers the dropped predecessor.
      expect(harness.resnapshotCount()).toBe(before + 1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("does not seat a non-final chunk whose length matches a transiently stale count", () => {
    // `accumulatedFileChangeCount` is an aux field and aux is
    // last-write-wins, so a delayed same-epoch snapshot restores an older,
    // smaller count for a frame. A non-final prefix of the generation being
    // assembled can have exactly that length - and publishing on the
    // coincidence seats the generation permanently: later chunks push the
    // assembly past the count, it never matches again, the flag is never
    // cleared, and the completion watchdog then measures the published prefix
    // against the stale count, agrees, and disarms. The rest of the summaries
    // are hidden for the life of the connection.
    const harness = createWindowedHarness();
    try {
      const summary = (filePath: string): ChatAccumulatedFileChangeSummary => ({
        filePath,
        operation: "edit",
        diffSource: "snapshot",
        reason: "snapshot",
        undoable: true,
        hasContents: true,
        digest: `d-${filePath}`,
        counts: { additions: 1, deletions: 0 },
      });
      const snapshotWithCount = (count: number): void => {
        harness.callbacks().onWindowedSnapshot(
          windowedSnapshot({
            epoch: 4,
            rowCount: 1,
            indexRevision: 0,
            tailFromOrdinal: 0,
            tailMessages: [userMessage("m-0", 0)],
            accumulatedFileChangeCount: count,
          }),
        );
      };
      const chunk = (
        fromIndex: number,
        summaries: readonly ChatAccumulatedFileChangeSummary[],
        isFinal: boolean,
      ): void => {
        harness.callbacks().onAccumulatedChanges({
          kind: "accumulatedChanges",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          chunk: {
            epoch: 4,
            fromIndex,
            generation: 2,
            summaries: [...summaries],
            isFinal,
          },
        });
      };

      snapshotWithCount(3);
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 0,
          generation: 1,
          summaries: [summary("a.ts"), summary("b.ts"), summary("c.ts")],
          isFinal: true,
        },
      });
      expect(
        harness.handle.store.getState().accumulatedSummaryGenerationSeated,
      ).toBe(true);

      // The delayed snapshot rewinds the count to a length the next prefix
      // happens to match.
      snapshotWithCount(1);
      chunk(0, [summary("x.ts")], false);

      expect(
        harness.handle.store
          .getState()
          .accumulatedFileChangeSummaries.map((entry) => entry.filePath),
      ).toEqual(["a.ts", "b.ts", "c.ts"]);
      expect(
        harness.handle.store.getState().accumulatedSummaryGenerationSeated,
      ).toBe(false);

      // The gate blocks a coincidence, not a completion. The count is STILL
      // the stale `1` here and the assembly is now two entries long, and the
      // final chunk publishes anyway: `isFinal` is the host declaring the
      // generation whole, which is the one thing an aux field cannot say.
      //
      // Refusing here instead would strand a complete generation the client
      // already holds behind a transient value - the previous set rendering
      // indefinitely with no route back, since the host believes this
      // subscriber was already sent this generation and re-sends nothing.
      chunk(1, [summary("y.ts")], true);

      expect(
        harness.handle.store.getState().accumulatedSummaryGenerationSeated,
      ).toBe(true);
      expect(
        harness.handle.store
          .getState()
          .accumulatedFileChangeSummaries.map((entry) => entry.filePath),
      ).toEqual(["x.ts", "y.ts"]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps the watchdog armed when an aux re-broadcast rewinds the count mid-assembly", () => {
    // The count is aux and aux is last-write-wins, so an aux-only re-broadcast
    // can restore an older, smaller value for a frame - zero, before the first
    // generation has published anything. Measuring completeness against THAT
    // agrees with the still-empty published array (`0 !== 0` is false) and
    // disarms the stall watchdog on a generation that delivered nothing, so
    // the summaries stay hidden for the rest of the connection.
    //
    // What proves a delivery is owed is holding an assembly no chunk has
    // vouched for, and that is true whatever the count currently says.
    vi.useFakeTimers();
    const harness = createWindowedHarness();
    try {
      const snapshotWithCount = (
        count: number,
        indexRevision: number | null,
      ): void => {
        harness.callbacks().onWindowedSnapshot(
          windowedSnapshot({
            epoch: 6,
            rowCount: 1,
            tailFromOrdinal: 0,
            tailMessages: [userMessage("m-0", 0)],
            accumulatedFileChangeCount: count,
            indexRevision,
          }),
        );
      };

      snapshotWithCount(3, null);
      harness.callbacks().onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 6,
          fromOrdinal: 0,
          entries: [
            {
              rowId: "row-0",
              createdAt: 1,
              role: "user",
              byteLength: 10,
              bodyDigest: "d0",
            },
          ],
          isFinal: true,
        },
      });
      const before = harness.resnapshotCount();

      // The first generation opens and then STOPS - its last frame is lost.
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 6,
          fromIndex: 0,
          generation: 1,
          summaries: [
            {
              filePath: "a.ts",
              operation: "edit",
              diffSource: "snapshot",
              reason: "snapshot",
              undoable: true,
              hasContents: true,
              digest: "d-a.ts",
              counts: { additions: 1, deletions: 0 },
            },
          ],
          isFinal: false,
        },
      });

      // At a LIVE revision, so it carries no chunks and leaves the assembly in
      // place - the one shape that can rewind the count without also
      // announcing the re-stream that would repair it.
      snapshotWithCount(0, 1);

      // Exactly one idle window. The watchdog re-arms behind its own
      // resnapshot, so a longer advance would count the retries too and say
      // nothing about whether the FIRST deadline survived the rewind.
      vi.advanceTimersByTime(STREAM_COMPLETION_TIMEOUT_MS + 1);

      expect(harness.resnapshotCount()).toBe(before + 1);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  /**
   * An aux-only re-broadcast - a queue change, an approval - re-sends the
   * snapshot against summaries the host has already sent, and it never re-sends
   * an unchanged set. So a snapshot is not proof that a re-stream is coming,
   * and clearing the assembled summaries on one empties the panel for the rest
   * of the session while the header goes on counting files it can no longer
   * list.
   */
  it("keeps the assembled summaries across an aux-only snapshot re-broadcast", () => {
    const harness = createWindowedHarness();
    try {
      const summary = (filePath: string): ChatAccumulatedFileChangeSummary => ({
        filePath,
        operation: "edit",
        diffSource: "snapshot",
        reason: "snapshot",
        undoable: true,
        hasContents: true,
        digest: `d-${filePath}`,
        counts: { additions: 1, deletions: 0 },
      });
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 1,
          indexRevision: 0,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0)],
          accumulatedFileChangeCount: 1,
        }),
      );
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 0,
          generation: 1,
          summaries: [summary("a.ts")],
          isFinal: true,
        },
      });
      // Same epoch, same rows: nothing here re-streams the summaries.
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 1,
          indexRevision: 0,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0)],
          accumulatedFileChangeCount: 1,
        }),
      );

      expect(
        harness.handle.store
          .getState()
          .accumulatedFileChangeSummaries.map((entry) => entry.filePath),
      ).toEqual(["a.ts"]);
    } finally {
      harness.handle.dispose();
    }
  });

  /**
   * The generation counter is the host's PER-SUBSCRIBER one, so a reconnect
   * mints a fresh subscriber that starts over at 1 - and one re-stream per
   * subscriber is the modal case, which makes `1 == 1` the modal collision.
   * A colliding generation reads as "the stream I am already assembling", so
   * the new stream's chunks splice into the RETAINED previous-generation array.
   *
   * The failure needs all three: a reconnect, a colliding generation, AND the
   * new stream's index-0 chunk dropped. With that chunk delivered the array is
   * rebuilt correctly on its own (`slice(0, 0) + summaries`), which is why a
   * plain reconnect fixture passes against the bug.
   */
  it("does not splice a restarted generation into the array a previous connection left", () => {
    const harness = createWindowedHarness();
    try {
      const summary = (filePath: string): ChatAccumulatedFileChangeSummary => ({
        filePath,
        operation: "edit",
        diffSource: "snapshot",
        reason: "snapshot",
        undoable: true,
        hasContents: true,
        digest: `d-${filePath}`,
        counts: { additions: 1, deletions: 0 },
      });
      const connectedSnapshot = (): void => {
        harness.callbacks().onWindowedSnapshot(
          windowedSnapshot({
            epoch: 4,
            rowCount: 1,
            tailFromOrdinal: 0,
            tailMessages: [userMessage("m-0", 0)],
            accumulatedFileChangeCount: 3,
          }),
        );
      };

      // First connection: a complete stream from the first subscriber's
      // generation 1.
      connectedSnapshot();
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 0,
          generation: 1,
          summaries: [summary("a.ts"), summary("b.ts")],
          isFinal: false,
        },
      });
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 2,
          generation: 1,
          summaries: [summary("c.ts")],
          isFinal: true,
        },
      });
      expect(
        harness.handle.store
          .getState()
          .accumulatedFileChangeSummaries.map((entry) => entry.filePath),
      ).toEqual(["a.ts", "b.ts", "c.ts"]);

      // The reconnect. Same transcript, so the same epoch - `indexRevision`
      // is null because the host holds no index for the NEW subscriber and is
      // about to rebuild one.
      connectedSnapshot();
      const resnapshotsBeforeTheGap = harness.resnapshotCount();

      // The second subscriber's index-0 chunk - `["x.ts", "y.ts"]` - is
      // DROPPED here, and its generation restarted at 1.
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 2,
          generation: 1,
          summaries: [summary("z.ts")],
          isFinal: true,
        },
      });

      const state = harness.handle.store.getState();
      // NOT ["a.ts", "b.ts", "z.ts"] - a prefix of the previous connection's
      // set wearing the new one's tail, at exactly the authoritative length, so
      // both the gap check and the count watchdog would read it as healthy
      // while every content fetch against the stale digests returns `stale`.
      expect(
        state.accumulatedFileChangeSummaries.map((entry) => entry.filePath),
      ).toEqual(["a.ts", "b.ts", "c.ts"]);
      // And the recovery is asked for, because nothing on the ordinary path
      // re-sends these chunks.
      expect(harness.resnapshotCount()).toBe(resnapshotsBeforeTheGap + 1);
    } finally {
      harness.handle.dispose();
    }
  });

  /**
   * The other half of the same fix, and the reason the reset is keyed on
   * `indexRevision === null` rather than on "a snapshot arrived".
   *
   * An aux-only re-broadcast reports the revision the host is HOLDING for this
   * subscriber and sends no chunks at all. Resetting the tracker there would
   * make the next chunk of the stream still in flight look like a foreign
   * generation and buy a `requestSummaryRestream()` - once per aux frame, for
   * as long as aux traffic keeps arriving during a long summary stream.
   */
  it("keeps assembling across a held-revision snapshot instead of restreaming", () => {
    const harness = createWindowedHarness();
    try {
      const summary = (filePath: string): ChatAccumulatedFileChangeSummary => ({
        filePath,
        operation: "edit",
        diffSource: "snapshot",
        reason: "snapshot",
        undoable: true,
        hasContents: true,
        digest: `d-${filePath}`,
        counts: { additions: 1, deletions: 0 },
      });
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0)],
          accumulatedFileChangeCount: 3,
        }),
      );
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 0,
          generation: 1,
          summaries: [summary("a.ts"), summary("b.ts")],
          isFinal: false,
        },
      });

      // The aux-only frame, mid-stream. The revision matches the one this
      // client holds, so the window is untouched and no skeleton follows.
      const auxFrame = windowedSnapshot({
        epoch: 4,
        rowCount: 1,
        tailFromOrdinal: 0,
        tailMessages: [userMessage("m-0", 0)],
        accumulatedFileChangeCount: 3,
      });
      harness.callbacks().onWindowedSnapshot({
        ...auxFrame,
        snapshot: { ...auxFrame.snapshot, indexRevision: 0 },
      });

      // The rest of the stream that was already on the wire.
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 2,
          generation: 1,
          summaries: [summary("c.ts")],
          isFinal: true,
        },
      });

      expect(
        harness.handle.store
          .getState()
          .accumulatedFileChangeSummaries.map((entry) => entry.filePath),
      ).toEqual(["a.ts", "b.ts", "c.ts"]);
      expect(harness.resnapshotCount()).toBe(0);
    } finally {
      harness.handle.dispose();
    }
  });

  it("drops a chunk from an abandoned epoch instead of letting it replace the set", () => {
    // These are the one windowed stream whose chunks never pass through a
    // function holding the epoch - `applySkeletonChunk` and `applyRangeResponse`
    // both open with that comparison and can, because they fold into the
    // window; these land in a store field of their own.
    //
    // A stale chunk is not merely ignorable noise. It begins at index 0, which
    // this handler reads as "a fresh set starts here", so an abandoned epoch's
    // paths and digests would REPLACE the current ones - and at a matching
    // length the completeness check would call that the whole story.
    const harness = createWindowedHarness();
    try {
      const summary = (filePath: string): ChatAccumulatedFileChangeSummary => ({
        filePath,
        operation: "edit",
        diffSource: "snapshot",
        reason: "snapshot",
        undoable: true,
        hasContents: true,
        digest: `d-${filePath}`,
        counts: { additions: 1, deletions: 0 },
      });
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0)],
          accumulatedFileChangeCount: 1,
        }),
      );
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 0,
          generation: 1,
          summaries: [summary("current.ts")],
          isFinal: true,
        },
      });

      // A resnapshot rebases the transcript onto a new coordinate space.
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 5,
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [userMessage("m-0", 0)],
          accumulatedFileChangeCount: 1,
        }),
      );

      // Still in flight when the epoch turned over.
      harness.callbacks().onAccumulatedChanges({
        kind: "accumulatedChanges",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromIndex: 0,
          generation: 1,
          summaries: [summary("abandoned.ts")],
          isFinal: true,
        },
      });

      expect(
        harness.handle.store
          .getState()
          .accumulatedFileChangeSummaries.map((entry) => entry.filePath),
      ).toEqual(["current.ts"]);
    } finally {
      harness.handle.dispose();
    }
  });
});

describe("a record that arrives with no ordinal", () => {
  /**
   * The host emits `messageAccepted` / `eventAppended` the moment the append
   * commits, and moves the INDEX only on its next snapshot - verified against
   * `chat-session-manager.ts`, where the accept path broadcasts the body and
   * calls no `broadcastSnapshot`. So a record genuinely exists on the client
   * with nowhere in the ordinal space to live, and it has to survive every
   * windowed frame that arrives before the index catches up.
   */
  function seatHydratedSnapshot(harness: WindowedHarness): void {
    harness.callbacks().onWindowedSnapshot(
      windowedSnapshot({
        epoch: 4,
        rowCount: 1,
        tailFromOrdinal: 0,
        tailMessages: [userMessage("m-0", 0)],
        accumulatedFileChangeCount: 0,
      }),
    );
  }

  it("survives a skeleton chunk, which is what the old code got wrong", () => {
    // Before write-through, `onMessageAccepted` appended to `state.messages`
    // and the next `publishWindowedTranscript` - triggered by ANY windowed
    // frame - rebuilt that array from the window and dropped it.
    const harness = createWindowedHarness();
    try {
      seatHydratedSnapshot(harness);
      harness.callbacks().onMessageAccepted({
        kind: "messageAccepted",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        message: acceptedMessage("m-live", 9),
      });
      expect(
        harness.handle.store
          .getState()
          .messages.map((message) => message.messageId),
      ).toEqual(["m-0", "m-live"]);

      harness.callbacks().onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromOrdinal: 0,
          entries: [
            {
              rowId: "m-0",
              createdAt: 0,
              role: "user",
              byteLength: 10,
              bodyDigest: "d0",
            },
          ],
          isFinal: true,
        },
      });

      expect(
        harness.handle.store
          .getState()
          .messages.map((message) => message.messageId),
      ).toEqual(["m-0", "m-live"]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("routes an appended EVENT the same way", () => {
    // Same defect class as the message above, and it needs its own case: the
    // two appliers are separate branches, so a fix to one leaves the other
    // writing into an array the next frame rebuilds.
    const harness = createWindowedHarness();
    try {
      seatHydratedSnapshot(harness);
      harness.callbacks().onEventAppended({
        kind: "eventAppended",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          eventId: "e-live",
          type: "turn.completed",
          timestamp: 9,
          clientActionId: null,
          actor: null,
          message: null,
          turnId: "turn-1",
          messageId: null,
          queueItemId: null,
          approvalId: null,
          blockId: null,
          severity: "info",
          metadata: null,
        },
      });
      expect(
        harness.handle.store.getState().events.map((event) => event.eventId),
      ).toEqual(["e-live"]);

      harness.callbacks().onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 4,
          fromOrdinal: 0,
          entries: [
            {
              rowId: "row-0",
              createdAt: 1,
              role: "user",
              byteLength: 10,
              bodyDigest: "d0",
            },
          ],
          isFinal: true,
        },
      });

      expect(
        harness.handle.store.getState().events.map((event) => event.eventId),
      ).toEqual(["e-live"]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("is superseded, not duplicated, once a range brings the placed copy", () => {
    const harness = createWindowedHarness();
    try {
      seatHydratedSnapshot(harness);
      harness.callbacks().onMessageAccepted({
        kind: "messageAccepted",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        message: acceptedMessage("m-live", 9),
      });

      // The index catches up and names a row for it. That un-hydrates the
      // tail, which is what makes the client ask - a `range` only ever arrives
      // in answer to a `loadRange`, so the fetch has to be real for the
      // response below to be one the host could send.
      harness.callbacks().onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 4,
        rowCount: 2,
        indexRevision: 1,
        changes: [
          {
            type: "appended",
            entries: [
              {
                rowId: "row-1",
                createdAt: 9,
                role: "user",
                byteLength: 128,
                bodyDigest: "d1",
              },
            ],
          },
        ],
      });
      expect(harness.rangeRequests).toHaveLength(1);

      // The host's own copy, now with an ordinal.
      harness.callbacks().onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          requestId: harness.lastRangeRequestId(),
          epoch: 4,
          fromOrdinal: 0,
          rowIds: ["row-0", "row-1"],
          messages: [userMessage("m-0", 0), userMessage("m-live", 9)],
          events: [],
          rowContext: {},
          reachedStart: true,
          reachedEnd: true,
        },
      });

      const state = harness.handle.store.getState();
      expect(state.messages.map((message) => message.messageId)).toEqual([
        "m-0",
        "m-live",
      ]);
      // Pruned rather than kept alongside: a live copy that outlived its
      // hydration would reappear the moment its span was evicted.
      expect(state.transcriptWindow.liveMessages).toEqual([]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps an unplaced acceptance through a rebase until a later snapshot confirms omission", () => {
    const harness = createWindowedHarness();
    try {
      seatHydratedSnapshot(harness);
      harness.callbacks().onMessageAccepted({
        kind: "messageAccepted",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        message: acceptedMessage("m-live", 9),
      });
      expect(
        harness.handle.store.getState().transcriptWindow.liveMessages,
      ).toHaveLength(1);

      harness.callbacks().onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 5,
        rowCount: 1,
        indexRevision: 1,
        changes: [{ type: "reindexed" }],
      });

      // Acceptance can overtake the preceding index. An unplaced message
      // has no old ordinal to invalidate and must survive the first snapshot.
      const visibleIds = () =>
        harness.handle.store
          .getState()
          .messages.map((message) => message.messageId);
      expect(visibleIds()).toEqual(["m-0", "m-live"]);
      const replacement = windowedSnapshot({
        epoch: 5,
        rowCount: 1,
        tailFromOrdinal: 0,
        tailMessages: [userMessage("m-0", 0)],
        accumulatedFileChangeCount: 0,
      });
      harness.callbacks().onWindowedSnapshot(replacement);
      harness.callbacks().onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 5,
          fromOrdinal: 0,
          entries: [
            {
              rowId: "m-0",
              createdAt: 0,
              role: "user",
              byteLength: 10,
              bodyDigest: "d0",
            },
          ],
          isFinal: true,
        },
      });
      expect(visibleIds()).toEqual(["m-0", "m-live"]);
      harness.callbacks().onWindowedSnapshot(replacement);
      expect(visibleIds()).toEqual(["m-0"]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("does not take the window path on the legacy line", () => {
    // No windowed snapshot ever arrived, so `messageAccepted` must still
    // append to `state.messages` exactly as it always has.
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onMessageAccepted({
        kind: "messageAccepted",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        message: acceptedMessage("m-legacy", 1),
      });
      const state = harness.handle.store.getState();
      expect(state.messages.map((message) => message.messageId)).toEqual([
        "m-legacy",
      ]);
      expect(state.transcriptWindow.liveMessages).toEqual([]);
    } finally {
      harness.handle.dispose();
    }
  });
});

/**
 * A row-targeted delta names a row that ALREADY has an ordinal, which is what
 * separates these from `messageAccepted`: the question is not where the record
 * goes, it is whether the write survives.
 *
 * On this line it only survives in the WINDOW. `state.messages` is rebuilt from
 * the window by the next windowed frame of any kind, so an applier that spliced
 * the published array would look correct until the next frame - and the next
 * frame is a skeleton chunk on any reconnect, or simply the next appended
 * event.
 */
describe("a row-targeted delta on the windowed line", () => {
  function resolutionCount(harness: WindowedHarness): number {
    const row = harness.handle.store
      .getState()
      .messages.find((message) => message.messageId === "a-1");
    if (row === undefined || row.role !== "assistant") return -1;
    return row.imageResolutions.length;
  }

  function seedAndResolve(harness: WindowedHarness): void {
    harness.callbacks().onWindowedSnapshot(
      windowedSnapshot({
        epoch: 4,
        rowCount: 2,
        tailFromOrdinal: 0,
        tailMessages: [userMessage("m-1", 1), assistantMessage("a-1", 2)],
        accumulatedFileChangeCount: 0,
      }),
    );
    harness.callbacks().onBlockDelta(
      createImageResolutionUpdatedFrame({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "image_resolution.updated",
          blockId: "a-1",
          messageId: "a-1",
          timestamp: 3,
          turnId: "turn-1",
          entry: {
            source: "chart.png",
            canonicalSource: "chart.png",
            state: "resolved",
            attachmentHash: "hash-1",
            mediaType: "image/png",
            width: null,
            height: null,
          },
        },
      }),
    );
  }

  it("survives the republish that the next windowed frame performs", () => {
    const harness = createWindowedHarness();
    try {
      seedAndResolve(harness);
      expect(resolutionCount(harness)).toBe(1);

      // The frame that used to erase it. Any windowed frame would do; an
      // appended event is the one that needs no reconnect to arrive.
      harness.callbacks().onEventAppended(appendedEvent("e-1"));

      expect(resolutionCount(harness)).toBe(1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("carries a steer-split block through to the frozen row, and keeps it", () => {
    // Consumer 10. Three appliers share `rewriteMessageInPlace`, and sharing a
    // helper is not the same as using it - a mutation that un-wires THIS one
    // passed every test until this existed.
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 3,
          tailFromOrdinal: 0,
          tailMessages: [
            assistantWithBlocks("a-frozen", 1, "turn-1", [
              {
                type: "text",
                blockId: "b-1",
                status: "streaming",
                timestamp: 1,
                text: "before",
                providerNotice: null,
              },
            ]),
            // The steer bubble sits between the split siblings.
            userMessage("m-steer", 2),
            assistantWithBlocks("a-continuation", 3, "turn-1", []),
          ],
          accumulatedFileChangeCount: 0,
        }),
      );
      raiseActiveTurn(harness.callbacks(), "turn-1");

      harness.callbacks().onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "text.delta",
          blockId: "b-1",
          timestamp: 4,
          delta: " and after",
        },
      });

      const frozenBlock = (): AssistantBlocks[number] | undefined =>
        blockOf(
          harness.handle.store
            .getState()
            .messages.find((message) => message.messageId === "a-frozen"),
          "b-1",
        );
      const carried = frozenBlock();
      expect(carried?.type === "text" ? carried.text : "").toBe(
        "before and after",
      );

      harness.callbacks().onEventAppended(appendedEvent("e-carry"));
      const survived = frozenBlock();
      expect(survived?.type === "text" ? survived.text : "").toBe(
        "before and after",
      );
    } finally {
      harness.handle.dispose();
    }
  });

  it("routes a detached background terminal to its settled row, and keeps it", () => {
    // Consumer 8, the third applier. Its owner row belongs to an ALREADY
    // SETTLED turn, which is what makes it a row-targeted delta at arbitrary
    // history rather than a tail write.
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [
            assistantWithBlocks("a-settled", 2, "turn-settled", [
              {
                type: "command",
                blockId: "bg-command",
                status: "streaming",
                timestamp: 2,
                command: "sleep 20 && echo done",
                cwd: "/tmp",
                exitCode: null,
                backgroundTask: true,
                stopped: false,
              },
            ]),
          ],
          accumulatedFileChangeCount: 0,
        }),
      );
      raiseActiveTurn(harness.callbacks(), "turn-1");

      harness.callbacks().onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "command.completed",
          blockId: "bg-command",
          timestamp: 30,
          command: "sleep 20 && echo done",
          exitCode: 0,
          backgroundTask: true,
        },
      });

      const settledBlock = (): AssistantBlocks[number] | undefined =>
        blockOf(
          harness.handle.store
            .getState()
            .messages.find((message) => message.messageId === "a-settled"),
          "bg-command",
        );
      const completed = settledBlock();
      expect(completed?.type === "command" ? completed.exitCode : null).toBe(0);

      harness.callbacks().onEventAppended(appendedEvent("e-detached"));
      const survived = settledBlock();
      expect(survived?.type === "command" ? survived.exitCode : null).toBe(0);
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps the ACTIVE turn's streamed blocks across an appended event", () => {
    // Consumer 11a - missed by the sweep, and the worst of the set. This row
    // is at the tail and hydrated by construction, which is exactly why the
    // bug reads as impossible: being hydrated is what makes the write LAND,
    // not what makes it SURVIVE. Every mid-turn event republished `messages`
    // from the window and took the streamed text with it.
    const harness = createWindowedHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 4,
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [
            assistantWithBlocks("a-live", 1, "turn-1", [
              {
                type: "text",
                blockId: "b-live",
                status: "streaming",
                timestamp: 1,
                text: "start",
                providerNotice: null,
              },
            ]),
          ],
          accumulatedFileChangeCount: 0,
        }),
      );
      raiseActiveTurn(harness.callbacks(), "turn-1");

      harness.callbacks().onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "text.delta",
          blockId: "b-live",
          timestamp: 4,
          delta: " and more",
        },
      });

      const streamedText = (): string => {
        const block = blockOf(
          harness.handle.store
            .getState()
            .messages.find((message) => message.messageId === "a-live"),
          "b-live",
        );
        return block?.type === "text" ? block.text : "";
      };
      expect(streamedText()).toBe("start and more");

      harness.callbacks().onEventAppended(appendedEvent("e-mid-turn"));
      expect(streamedText()).toBe("start and more");

      // And it took the DEFERRED charge. Both charge modes are behaviourally
      // identical - the eager one is simply the wrong cost on a growing row
      // written per delta - so nothing else here can tell them apart, and a
      // silent switch back to eager would be an invisible regression.
      expect(
        harness.handle.store.getState().transcriptWindow
          .unsettledByteMessageIds,
      ).toEqual(["a-live"]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("lands in the window itself, not only in the published array", () => {
    // The stronger statement, and the one that does not depend on which frame
    // happens to arrive next: the span holding the row carries the resolution.
    const harness = createWindowedHarness();
    try {
      seedAndResolve(harness);
      const window = harness.handle.store.getState().transcriptWindow;
      const span = window.spans[0];
      const row = spanMessages(window, span).find(
        (message) => message.messageId === "a-1",
      );
      expect(
        row?.role === "assistant" ? row.imageResolutions : [],
      ).toHaveLength(1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps a persisted working row seated across turnId rename, late same-epoch range, and reindexed void", () => {
    const harness = createWindowedHarness();
    try {
      const LAUNCH_TURN = "turn:launch-1";
      const PROVIDER_TURN = "provider-uuid-1";
      const launchRowId = assistantRowId(LAUNCH_TURN);
      const providerRowId = assistantRowId(PROVIDER_TURN);
      const u0 = userMessage("u-0", 1);
      const u1 = userMessage("u-1", 2);
      const emptyAssistant = assistantWithBlocks("m-asst", 3, LAUNCH_TURN, []);

      harness.callbacks().onWindowedSnapshot(
        windowedSnapshot({
          epoch: 1,
          rowCount: 3,
          tailFromOrdinal: 0,
          tailMessages: [u0, u1, emptyAssistant],
          accumulatedFileChangeCount: 0,
        }),
      );
      harness.callbacks().onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 1,
          fromOrdinal: 0,
          entries: [
            {
              rowId: "u-0",
              role: "user",
              createdAt: 1,
              byteLength: 10,
              bodyDigest: "d0",
            },
            {
              rowId: "u-1",
              role: "user",
              createdAt: 2,
              byteLength: 10,
              bodyDigest: "d1",
            },
            {
              rowId: launchRowId,
              role: "assistant",
              createdAt: 3,
              byteLength: 10,
              bodyDigest: "d2",
            },
          ],
          isFinal: true,
        },
      });
      raiseActiveTurn(harness.callbacks(), LAUNCH_TURN);

      // Anchor resolution updates u-1: demotes the wider span to staleSpans.
      harness.callbacks().onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        rowCount: 3,
        indexRevision: 1,
        changes: [
          {
            type: "updated",
            entries: [
              {
                ordinal: 1,
                entry: {
                  rowId: "u-1",
                  role: "user",
                  createdAt: 2,
                  byteLength: 12,
                  bodyDigest: "d1-anchored",
                },
              },
            ],
          },
        ],
      });
      // Seat a narrower fresh span [1, 3) so staleSpans still backs m-asst
      // alongside the fresh span.
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 1, toOrdinal: 3 });
      const narrowReqId = harness.lastRangeRequestId();
      harness.callbacks().onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          requestId: narrowReqId,
          epoch: 1,
          fromOrdinal: 1,
          rowIds: ["u-1", launchRowId],
          rowContext: {},
          messages: [u1, emptyAssistant],
          events: [],
          reachedStart: false,
          reachedEnd: true,
        },
      });

      // Queue an in-flight same-epoch range covering ordinal 0..3 BEFORE the rename.
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 3 });
      const inflightReqId = harness.lastRangeRequestId();
      expect(inflightReqId).not.toBe(narrowReqId);

      // Host broadcasts turnStateChanged renaming provisional launch turnId to provider UUID.
      raiseActiveTurn(harness.callbacks(), PROVIDER_TURN);

      const afterRename = harness.handle.store.getState();
      const remappedRecord = afterRename.messages.find(
        (m) => m.messageId === "m-asst",
      );
      expect(
        remappedRecord?.role === "assistant" ? remappedRecord.turnId : null,
      ).toBe(PROVIDER_TURN);
      // Wire skeleton stays host-authoritative (still names the launch id).
      expect(afterRename.transcriptWindow.skeleton[2]?.rowId).toBe(launchRowId);

      const renderedWorking = (): readonly ChatMessageModel[] => [
        {
          ...makeMessage(0, "user"),
          id: "u-0",
          persistentMessageId: "u-0",
        },
        {
          ...makeMessage(1, "user"),
          id: "u-1",
          persistentMessageId: "u-1",
        },
        {
          ...makeMessage(2, "assistant"),
          id: providerRowId,
          persistentMessageId: "m-asst",
          content: "",
          segments: [],
          statusLabel: null,
          runState: "running",
        },
      ];

      const rowsAfterRename = transcriptListRows({
        window: afterRename.transcriptWindow,
        rendered: renderedWorking(),
        splitLongTurns: true,
        oldHistory: null,
      });
      expect(rowsAfterRename).toHaveLength(3);
      expect(rowsAfterRename[2]).toMatchObject({
        kind: "hydrated",
        key: providerRowId,
        ordinal: 2,
      });

      // A late same-epoch range response framed before the rename (still naming
      // launchRowId) must NOT void the window.
      harness.callbacks().onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          requestId: inflightReqId,
          epoch: 1,
          fromOrdinal: 0,
          rowIds: ["u-0", "u-1", launchRowId],
          rowContext: {},
          messages: [u0, u1, emptyAssistant],
          events: [],
          reachedStart: true,
          reachedEnd: true,
        },
      });
      const afterLateRange = harness.handle.store.getState();
      expect(afterLateRange.transcriptWindow.invalidated).toBe(false);
      // The delayed launch range must not revert the held active assistant's turnId.
      const keptRecord = afterLateRange.messages.find(
        (m) => m.messageId === "m-asst",
      );
      expect(keptRecord?.role === "assistant" ? keptRecord.turnId : null).toBe(
        PROVIDER_TURN,
      );

      // When the host's reindexed epoch voids the window, the working row
      // stays seated in place across the void without a shimmer placeholder.
      harness.callbacks().onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 2,
        rowCount: 3,
        indexRevision: 2,
        changes: [{ type: "reindexed" }],
      });
      const afterVoid = harness.handle.store.getState().transcriptWindow;
      expect(afterVoid.invalidated).toBe(true);
      const rowsAfterVoid = transcriptListRows({
        window: afterVoid,
        rendered: renderedWorking(),
        splitLongTurns: true,
        oldHistory: null,
      });
      expect(rowsAfterVoid).toHaveLength(3);
      expect(rowsAfterVoid[2]).toMatchObject({
        kind: "hydrated",
        key: providerRowId,
        ordinal: 2,
      });
    } finally {
      harness.handle.dispose();
    }
  });
});

/**
 * A person's reaction sent before a reconnect, which the new connection's
 * windowed snapshot does not show: it settles either way and releases its
 * turn. It is said lost when the tail holds the bot's message it names; when
 * that message is older than the tail the snapshot cannot say, so the person
 * reads that it may not have been sent.
 */
describe("a person's reaction a windowed snapshot does not show", () => {
  const SETTINGS = {
    ultracode: false,
    harnessId: "codex",
    model: "gpt-5-codex",
    permissionMode: "supervised",
    reasoningEffort: "high",
    serviceTier: null,
    agentMode: "epic",
    profileId: null,
  } as const;

  /** The newest 20 of 40 rows, `m-20` to `m-39`. */
  function tailOfTwenty(): readonly OpenMessage[] {
    return Array.from({ length: 20 }, (_, index) =>
      userMessage(`m-${String(20 + index)}`, 20 + index),
    );
  }

  function windowedAtTail(): Parameters<
    ChatStreamCallbacks["onWindowedSnapshot"]
  >[0] {
    return windowedSnapshot({
      epoch: 1,
      rowCount: 40,
      tailFromOrdinal: 20,
      tailMessages: tailOfTwenty(),
      accumulatedFileChangeCount: 0,
    });
  }

  /** Sends a reaction (`emoji`, `null` for a clear) to the bot's message `onMessageId`, then reconnects onto the tail. */
  function reconnectedAfterReacting(
    onMessageId: string,
    emoji: PersonReactionEmoji | null,
  ): WindowedHarness {
    const harness = createWindowedHarness();
    const callbacks = harness.callbacks();
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(windowedAtTail());
    harness.handle.store.getState().sendMessage({
      content: sendable(
        personReactionContent({
          onMessageId,
          onBlockId: "block-1",
          emoji,
        }),
      ),
      sender: { type: "user", userId: OWNER_ID },
      settings: SETTINGS,
      attachments: [],
      deliveryPolicy: "auto",
      restore: null,
    });
    expect(
      Object.keys(harness.handle.store.getState().pendingActions),
    ).toHaveLength(1);
    expect(harness.handle.store.getState().pendingTurn).not.toBeNull();

    callbacks.onConnectionStatus("reconnecting", null, null, null);
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(windowedAtTail());
    return harness;
  }

  function reactionNotices(harness: WindowedHarness): string[] {
    return harness.handle.store
      .getState()
      .errorNotices.filter((notice) =>
        notice.code.startsWith("PERSON_REACTION_"),
      )
      .map((notice) => `${notice.code}: ${notice.message}`);
  }

  function loadOlderReactionRows(
    harness: WindowedHarness,
    priorReaction: PersonReactionEmoji | null,
  ): void {
    harness.handle.store.getState().reportVisibleTranscriptRange({
      fromOrdinal: 3,
      toOrdinal: 5,
    });
    const request = harness.rangeRequests.at(-1);
    if (request === undefined) throw new Error("Expected the older range");
    expect(request).toMatchObject({ fromOrdinal: 3, toOrdinal: 4 });
    const reply = assistantWithBlocks("m-3", 3, "reaction-target-turn", [
      toolCallBlockSchema.parse({
        type: "tool_call",
        blockId: "block-1",
        timestamp: 3,
        status: "completed",
        toolName: "mcp__traycer_a2a__traycer_send_message",
        error: null,
        agentMessageSend: {
          receiverAgentId: COURIER_PERSON_RECIPIENT,
          message: "The bot reply",
          responseId: null,
          expectReply: false,
        },
      }),
    ]);
    const prior = userMessage("m-4", 4);
    if (prior.role !== "user") throw new Error("Expected a user record");
    const stored: OpenMessage =
      priorReaction === null
        ? prior
        : {
            ...prior,
            role: "user",
            message: {
              kind: "user",
              content: personReactionContent({
                onMessageId: "m-3",
                onBlockId: "block-1",
                emoji: priorReaction,
              }),
              browserAnnotations: [],
            },
          };
    const input = {
      chatId: CHAT_ID,
      activeTurnId: null,
      messages: [reply, stored],
      events: [],
    };
    const rowIds = projectTranscriptRows(input).map(({ rowId }) => rowId);
    harness.callbacks().onRange({
      kind: "range",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      range: {
        requestId: request.requestId,
        epoch: request.epoch,
        fromOrdinal: request.fromOrdinal,
        rowIds,
        messages: input.messages,
        events: [],
        rowContext: {},
        reachedStart: false,
        reachedEnd: false,
      },
    });
  }

  it.each([
    ["a lost Heart", "❤️", null],
    ["a lost clear of a stored 👍", null, "👍"],
    ["a lost replacement of a stored 👍 by ❤️", "❤️", "👍"],
  ] as const)(
    "says %s on a message older than the tail may not have been sent, once, and releases its turn",
    (_name, emoji, priorReaction) => {
      const harness = reconnectedAfterReacting("m-3", emoji);
      try {
        const state = harness.handle.store.getState();
        expect(state.pendingActions).toEqual({});
        expect(state.pendingUserMessages).toEqual([]);
        expect(state.pendingTurn).toBeNull();
        expect(reactionNotices(harness)).toEqual([
          "PERSON_REACTION_UNCONFIRMED: The reaction may not have been sent.",
        ]);

        loadOlderReactionRows(harness, priorReaction);

        const records = harness.handle.store.getState().messages;
        expect(
          blockOf(
            records.find(({ messageId }) => messageId === "m-3"),
            "block-1",
          ),
        ).toMatchObject({
          type: "tool_call",
          agentMessageSend: {
            receiverAgentId: COURIER_PERSON_RECIPIENT,
            message: "The bot reply",
          },
        });
        const reactions = records.flatMap((record) => {
          if (record.role !== "user" || record.message.kind !== "user")
            return [];
          const reaction = personReactionOfContent(record.message.content);
          return reaction?.onMessageId === "m-3" &&
            reaction.onBlockId === "block-1"
            ? [reaction.emoji]
            : [];
        });
        expect(reactions).toEqual(
          priorReaction === null ? [] : [priorReaction],
        );

        expect(reactionNotices(harness)).toHaveLength(1);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("says one lost once when the tail holds the message it names", () => {
    const harness = reconnectedAfterReacting("m-30", "👍");
    try {
      const state = harness.handle.store.getState();
      expect(state.pendingActions).toEqual({});
      expect(state.pendingTurn).toBeNull();
      expect(reactionNotices(harness)).toEqual([
        "PERSON_REACTION_NOT_CONFIRMED: Couldn't send the reaction.",
      ]);
    } finally {
      harness.handle.dispose();
    }
  });
});

describe("indexed positional turn repair", () => {
  function textBlock(blockId: string, text: string): AssistantBlocks[number] {
    return {
      type: "text",
      blockId,
      timestamp: 2,
      status: "completed",
      text,
      providerNotice: null,
    };
  }

  const steerBlock = (
    messageId: string,
    timestamp: number,
  ): AssistantBlocks[number] => ({
    type: "steer",
    blockId: "steer-" + messageId,
    timestamp,
    status: "completed",
    queueItemId: "queue-" + messageId,
    messageId,
    content: { type: "doc" },
    mode: "safe_point",
    sender: null,
  });

  interface PublishedTranscript {
    readonly entries: readonly RowSkeletonEntry[];
    readonly rows: readonly TranscriptRowDescriptor[];
    readonly lookup: TranscriptRecordLookup<OpenMessage, OpenChatEvent>;
  }

  function transcript(
    messages: OpenMessage[],
    activeTurnId: string | null,
  ): PublishedTranscript {
    return transcriptWithEvents(messages, activeTurnId, []);
  }

  function transcriptWithEvents(
    messages: OpenMessage[],
    activeTurnId: string | null,
    events: OpenChatEvent[],
  ): PublishedTranscript {
    const input = { chatId: CHAT_ID, activeTurnId, messages, events };
    return {
      entries: buildRowSkeleton(input, () => "", null),
      rows: projectTranscriptRows(input),
      lookup: buildTranscriptRecordLookup(messages, events),
    };
  }

  function deliverChunk(
    callbacks: ChatStreamCallbacks,
    fromOrdinal: number,
    entries: readonly RowSkeletonEntry[],
    isFinal: boolean,
  ): void {
    callbacks.onSkeletonChunk({
      kind: "skeletonChunk",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chunk: { epoch: 1, fromOrdinal, entries: [...entries], isFinal },
    });
  }

  function deliverUpdate(
    callbacks: ChatStreamCallbacks,
    rowCount: number,
    ordinal: number,
    entry: RowSkeletonEntry,
  ): void {
    callbacks.onIndexChanged({
      kind: "indexChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      epoch: 1,
      rowCount,
      indexRevision: 1,
      changes: [{ type: "updated", entries: [{ ordinal, entry }] }],
    });
  }

  function answer(
    callbacks: ChatStreamCallbacks,
    source: PublishedTranscript,
    request: ChatLoadRangeRequest,
  ) {
    const served = sliceTranscriptRange(
      source.rows,
      source.lookup,
      request,
      null,
    );
    callbacks.onRange({
      kind: "range",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      range: {
        ...served,
        requestId: request.requestId,
        epoch: request.epoch,
        rowIds: [...served.rowIds],
        messages: [...served.messages],
        events: [...served.events],
        incompleteRowIds: [...served.incompleteRowIds],
      },
    });
    return served;
  }

  function latestRequest(harness: WindowedHarness): ChatLoadRangeRequest {
    const request = harness.rangeRequests.at(-1);
    if (request === undefined) throw new Error("No range request");
    return request;
  }

  function publishTail(
    harness: WindowedHarness,
    view: PublishedTranscript,
    indexRevision: number | null,
    named: boolean,
  ): WindowedSnapshotFrame["snapshot"]["tail"] {
    const { rowIds, ...tail } = sliceTranscriptTail(
      view.rows,
      view.lookup,
      TRANSCRIPT_TAIL_MAX_BYTES,
      null,
    );
    expect(rowIds).toEqual(
      view.entries.slice(tail.fromOrdinal).map(({ rowId }) => rowId),
    );
    const frame = windowedSnapshot({
      epoch: 1,
      rowCount: view.entries.length,
      tailFromOrdinal: tail.fromOrdinal,
      tailMessages: tail.messages,
      accumulatedFileChangeCount: 0,
      indexRevision,
    });
    const activeTurn = harness.handle.store.getState().activeTurn;
    const served = {
      ...tail,
      ...(named ? { rowIds: [...rowIds] } : {}),
      messages: [...tail.messages],
      events: [...tail.events],
      incompleteRowIds: [...tail.incompleteRowIds],
    };
    harness.callbacks().onWindowedSnapshot({
      ...frame,
      snapshot: {
        ...frame.snapshot,
        activeTurn,
        runStatus: activeTurn === null ? "idle" : "running",
        tail: served,
      },
    });
    return served;
  }

  function openConfirmedTranscript(
    harness: WindowedHarness,
    view: PublishedTranscript,
  ): void {
    publishTail(harness, view, null, true);
    const callbacks = harness.callbacks();
    deliverChunk(callbacks, 0, view.entries, true);
    const store = harness.handle.store;
    for (let check = 0; check < view.entries.length; check += 1) {
      if (store.getState().transcriptWindow.passiveFollowBodyFences.size === 0)
        break;
      store.getState().requestPassiveFollowBodyProof(0, "reader");
      answer(callbacks, view, latestRequest(harness));
    }
    expect(store.getState().transcriptWindow.passiveFollowBodyFences.size).toBe(
      0,
    );
  }

  it.each(["current", "refresh", "cancel", "lost twice"] as const)(
    "bounds saved-part destination proof to the indexed final row (%s)",
    (scenario) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const store = harness.handle.store;
        const cb = harness.callbacks();
        const first = userMessage("first-reader", 1);
        const owner = assistantWithBlocks("served-owner", 2, "served-turn", [
          textBlock("first-only", "The saved segment is absent"),
        ]);
        const middle = Array.from({ length: 40 }, (_unused, i) =>
          userMessage(`cold-middle-${i}`, i + 3),
        );
        const last = assistantWithBlocks(
          "final-reader-body",
          100,
          "final-turn",
          [textBlock("final-body", "The actual newest answer")],
        );
        const view = transcript(
          [
            first,
            owner,
            ...middle,
            oversizedMessage("tail-budget-cut", 90),
            last,
          ],
          null,
        );
        const ordinal = view.entries.length - 1;
        const entry = view.entries[ordinal];
        const row = {
          ordinal,
          key: entry.rowId,
          model: { id: last.messageId },
        };
        const window = () => store.getState().transcriptWindow;
        const provesDestination = () =>
          currentWindowCanProveRow(window(), window(), row);
        const reader = "saved-part-destination";
        openConfirmedTranscript(harness, view);
        if (!window().records.messages.has(owner.messageId)) {
          store.getState().requestFindReadOrdinal(1);
          const ownerRead = latestRequest(harness);
          expect(ownerRead).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
          answer(cb, view, ownerRead);
          store.getState().requestFindReadOrdinal(null);
        }
        expect(window().records.messages.has(owner.messageId)).toBe(true);
        expect(
          transcriptHydrationGaps(window(), {
            fromOrdinal: 2,
            toOrdinal: ordinal,
          }).length,
        ).toBeGreaterThan(0);
        expect(provesDestination()).toBe(true);

        const initialCount = harness.rangeRequests.length;
        if (scenario !== "current") {
          store.setState({
            transcriptWindow: {
              ...window(),
              passiveFollowBodyFences: new Map([[ordinal, entry.rowId]]),
            },
          });
          expect(provesDestination()).toBe(false);
        }
        const requestTail = () =>
          store.getState().requestPassiveFollowBodyProof(ordinal, reader);
        requestTail();
        requestTail();
        if (scenario === "current") {
          expect(harness.rangeRequests).toHaveLength(initialCount);
          return;
        }
        expect(harness.rangeRequests).toHaveLength(initialCount + 1);
        const proofRead = latestRequest(harness);
        expect(proofRead).toMatchObject({
          fromOrdinal: ordinal,
          toOrdinal: ordinal,
        });
        if (scenario === "refresh") {
          answer(cb, view, proofRead);
          expect(provesDestination()).toBe(true);
          store.getState().completePassiveFollowBodyProof(reader);
        }
        if (scenario === "cancel") {
          store.getState().completePassiveFollowBodyProof(reader);
        }
        if (scenario === "lost twice") {
          vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
          expect(harness.rangeRequests).toHaveLength(initialCount + 2);
          const wake = latestRequest(harness);
          expect(wake.requestId).not.toBe(proofRead.requestId);
          expect(wake).toMatchObject({
            fromOrdinal: ordinal,
            toOrdinal: ordinal,
          });
          requestTail();
        }
        vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        expect(harness.rangeRequests).toHaveLength(
          initialCount + (scenario === "lost twice" ? 2 : 1),
        );
        expect(provesDestination()).toBe(scenario === "refresh");
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each(["current absence", "overtaken once", "overtaken twice"] as const)(
    "refreshes an exact withheld final absence without another index frame (%s)",
    (scenario) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("withheld-absence-reader", 1);
        const assistant = assistantWithBlocks(
          "withheld-absence-body",
          2,
          "t-9",
          [textBlock("answer", "Current answer")],
        );
        const current = transcript([reader, assistant], null);
        const missing = {
          ...current,
          lookup: buildTranscriptRecordLookup([reader], []),
        };
        const entry = current.entries[1];
        const row = { ordinal: 1, key: entry.rowId };
        const window = () => store.getState().transcriptWindow;
        const provesAbsence = () =>
          currentWindowCanProveUnavailable(window(), window(), row);
        const write = (delta: string): void => {
          cb.onBlockDelta({
            kind: "blockDelta",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            event: {
              type: "text.delta",
              blockId: "answer",
              timestamp: 2,
              delta,
            },
          });
        };
        openConfirmedTranscript(harness, transcript([reader], null));
        raiseActiveTurn(cb, "t-9");
        cb.onIndexChanged({
          kind: "indexChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          epoch: 1,
          rowCount: 2,
          indexRevision: 1,
          changes: [{ type: "appended", entries: [entry] }],
        });
        const original = latestRequest(harness);
        expect(original).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
        const release = store.getState().holdTranscriptOrdinal(1);
        expect(answer(cb, missing, original).incompleteRowIds).toEqual([
          entry.rowId,
        ]);
        expect(provesAbsence()).toBe(true);
        write("Current answer");
        if (scenario === "current absence") completeActiveTurn(cb);
        expect(window().skeletonComplete).toBe(true);
        expect(window().unavailableRowProofWithheld.get(1)).toBe(entry.rowId);
        expect(provesAbsence()).toBe(false);
        expect(planTranscriptHydration(window(), null, [1])).toBeNull();

        const before = harness.rangeRequests.length;
        const demand = () =>
          store.getState().requestPassiveFollowBodyProof(1, "parked-reader");
        demand();
        demand();
        expect(harness.rangeRequests).toHaveLength(before + 1);
        const first = latestRequest(harness);
        expect(first).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
        expect(first.requestId).not.toBe(original.requestId);
        if (scenario !== "current absence") write(" after the proof request");
        answer(cb, missing, first);

        if (scenario !== "current absence") {
          expect(provesAbsence()).toBe(false);
          expect(harness.rangeRequests).toHaveLength(before + 2);
          const replacement = latestRequest(harness);
          expect(replacement).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
          expect(replacement.requestId).not.toBe(first.requestId);
          if (scenario === "overtaken twice") write(" after the replacement");
          completeActiveTurn(cb);
          answer(cb, missing, replacement);
        }
        expect(provesAbsence()).toBe(scenario !== "overtaken twice");
        const expectedReads = before + (scenario === "current absence" ? 1 : 2);
        expect(harness.rangeRequests).toHaveLength(expectedReads);
        demand();
        vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        demand();
        expect(harness.rangeRequests).toHaveLength(expectedReads);
        store.getState().completePassiveFollowBodyProof("parked-reader");
        release();
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  interface MeasuredAssistantSuffix {
    readonly proof: boolean;
    readonly text: readonly string[] | undefined;
    readonly interviews?:
      | readonly { readonly outcome: string | null; readonly status: string }[]
      | undefined;
  }

  function measuredAssistantSuffix(
    state: ChatSessionState,
    readerId: string,
    assistantId: string,
  ): MeasuredAssistantSuffix {
    const window = state.transcriptWindow;
    const display: RenderedMessagesDisplayContext = {
      resolveUserSenderLabel: () => "You",
      resolveUserSenderAvatarUrl: () => null,
      resolveAgentSenderDisplay: () => ({
        senderLabel: "Agent",
        providerLabel: "",
        modelLabel: null,
      }),
      resolveAgentReasoningLabel: () => null,
      resolveAgentServiceTierLabel: () => null,
      contentBlocksPreview: () => "",
    };
    const body = renderHook(() =>
      useRenderedMessages(
        {
          messages: state.messages,
          events: state.events,
          rowContext: state.transcriptRowContext,
          setupCardWindows: [],
          pendingUserMessages: [],
          withdrawnMessageId: null,
          liveAssistantMessage: null,
          activeTurn: null,
          runStatus: "idle",
          epicId: EPIC_ID,
          ownerId: CHAT_ID,
          ownerKind: "chat",
          viewTabId: "append-proof",
        },
        display,
      ),
    );
    const node = document.createElement("div");
    document.body.append(node);
    try {
      const rows = transcriptListRows({
        window,
        rendered: body.result.current,
        splitLongTurns: false,
        oldHistory: null,
      });
      const elements = rows.map((row) => {
        const element = document.createElement("div");
        vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
          new DOMRect(0, 0, 400, 100),
        );
        if (row.kind === "hydrated") {
          element.dataset.rowKey = row.key;
          element.dataset.followStamp = renderedRowStamp(row.model);
        }
        node.append(element);
        return element;
      });
      const segments = body.result.current.find(
        (row) => row.id === assistantId,
      )?.segments;
      const text = segments?.flatMap((segment) =>
        segment.kind === "text" ? [segment.markdown] : [],
      );
      const interviews = segments?.flatMap((segment) =>
        segment.kind === "interview"
          ? [{ outcome: segment.outcome, status: segment.status }]
          : [],
      );
      return {
        text,
        ...(interviews !== undefined && interviews.length > 0
          ? { interviews }
          : {}),
        proof: renderedTailIsCurrent(
          {
            getScrollableNode: () => node,
            getState: () => ({
              data: rows,
              indexByKey: (id) => rows.findIndex((row) => row.key === id),
              keyAtIndex: (index) => rows[index].key,
              elementAtIndex: (index) => elements[index],
              sizeAtIndex: () => 100,
            }),
          },
          rows,
          readerId,
          {
            indexedRowCount: window.rowCount,
            isCurrent: (row, element) =>
              row.kind === "hydrated" &&
              element.dataset.rowKey === row.key &&
              element.dataset.followStamp === renderedRowStamp(row.model) &&
              currentWindowCanProveRow(window, window, row),
          },
        ),
      };
    } finally {
      node.remove();
      body.unmount();
    }
  }

  it.each(["user row", "persisted steer", "live-updated body"] as const)(
    "settles a combined active update and append (%s)",
    (scenario) => {
      const harness = createWindowedHarness();
      try {
        const callbacks = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("append-reader", 1);
        const steer = userMessage("append-steer", 3);
        const added = userMessage("append-next", 5);
        const live = scenario === "live-updated body";
        const persistedSteer = scenario === "persisted steer";
        const projectionTurn = persistedSteer ? "t-9" : null;
        const assistant = (suffix: string, addedSteer: boolean): OpenMessage =>
          assistantWithBlocks("append-shared", 2, "t-9", [
            { ...textBlock("opening", "Unchanged opening"), timestamp: 2 },
            steerBlock(steer.messageId, 3),
            {
              ...textBlock("last", suffix),
              timestamp: 4,
              status: live ? "streaming" : "completed",
            },
            ...(addedSteer ? [steerBlock(added.messageId, 5)] : []),
          ]);
        const old = assistant("Old last slice", false);
        const oldView = transcript([reader, old, steer], projectionTurn);
        openConfirmedTranscript(harness, oldView);
        raiseActiveTurn(callbacks, "t-9");

        let current = assistant("Current last slice", persistedSteer);
        if (live) {
          callbacks.onBlockDelta({
            kind: "blockDelta",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            event: {
              type: "text.delta",
              blockId: "last",
              timestamp: 6,
              delta: " plus live",
            },
          });
          const authored = store
            .getState()
            .transcriptWindow.records.messages.get(old.messageId)?.record;
          if (authored?.role !== "assistant")
            throw new Error("expected live-updated record");
          current = authored;
        }

        const next = transcript(
          [reader, current, steer, added],
          projectionTurn,
        );
        const ordinal = oldView.entries.length - 1;
        const entry = next.entries[ordinal];
        expect(ordinal).toBe(3);
        expect(next.entries.slice(0, ordinal)).toEqual(
          oldView.entries.slice(0, ordinal),
        );
        expect(entry.bodyDigest).not.toBe(oldView.entries[ordinal].bodyDigest);
        const indexRevision = store.getState().transcriptWindow.indexRevision;
        publishTail(harness, next, indexRevision, false);
        const staged = store.getState().transcriptWindow;
        expect(staged.skeletonComplete).toBe(false);
        expect(
          staged.spans.some((span) =>
            span.positionalServesByOrdinal?.has(ordinal),
          ),
        ).toBe(true);
        expect(
          blockOf(staged.records.messages.get(old.messageId)?.record, "last"),
        ).toEqual(blockOf(live ? current : old, "last"));

        const requests = harness.rangeRequests.length;
        callbacks.onIndexChanged({
          kind: "indexChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          epoch: 1,
          rowCount: next.entries.length,
          indexRevision: indexRevision + 1,
          changes: [
            { type: "updated", entries: [{ ordinal, entry }] },
            {
              type: "appended",
              entries: [...next.entries.slice(oldView.entries.length)],
            },
          ],
        });
        const waiting = store.getState().transcriptWindow;
        const row = { key: entry.rowId, ordinal, model: { id: entry.rowId } };
        expect(waiting.skeletonComplete).toBe(true);
        expect(currentWindowCanProveRow(waiting, waiting, row)).toBe(live);
        if (live) {
          expect(harness.rangeRequests).toHaveLength(requests);
          expect(
            blockOf(
              waiting.records.messages.get(current.messageId)?.record,
              "last",
            ),
          ).toMatchObject({ text: "Old last slice plus live" });
          return;
        }

        store.getState().requestFindReadOrdinal(ordinal);
        const request = latestRequest(harness);
        expect(request).toMatchObject({
          fromOrdinal: ordinal,
          toOrdinal: ordinal,
        });
        const served = answer(callbacks, next, request);
        const currentBlock = blockOf(current, "last");
        expect(
          blockOf(
            served.messages.find(
              ({ messageId }) => messageId === current.messageId,
            ),
            "last",
          ),
        ).toEqual(currentBlock);
        const installed = store.getState().transcriptWindow;
        if (!persistedSteer) completeActiveTurn(callbacks);
        const rendered = persistedSteer
          ? undefined
          : measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              entry.rowId,
            );
        expect({
          rendered,
          text: blockOf(
            installed.records.messages.get(current.messageId)?.record,
            "last",
          ),
          proof: currentWindowCanProveRow(installed, installed, row),
          retry: planTranscriptHydration(
            installed,
            { fromOrdinal: ordinal, toOrdinal: ordinal + 1 },
            [],
          ),
        }).toEqual({
          text: currentBlock,
          proof: true,
          retry: null,
          rendered: persistedSteer
            ? undefined
            : { text: ["Current last slice"], proof: true },
        });
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("keeps persisted steer records when a same-epoch rebuild splits a retained span", () => {
    const harness = createWindowedHarness();
    try {
      const store = harness.handle.store;
      const callbacks = harness.callbacks();
      const reader = userMessage("split-span-reader", 1);
      const first = userMessage("split-span-first-steer", 3);
      const second = userMessage("split-span-second-steer", 5);
      const tail = userMessage("split-span-tail", 8);
      const siblingBlocks = [
        steerBlock(first.messageId, 3),
        { ...textBlock("middle", "Same middle"), timestamp: 4 },
        steerBlock(second.messageId, 5),
        { ...textBlock("end", "Same end"), timestamp: 6 },
      ];
      const body = (opening: string) =>
        assistantWithBlocks("split-span-answer", 2, "split-span-turn", [
          textBlock("opening", opening),
          ...siblingBlocks,
        ]);
      const old = transcript(
        [reader, body("Old opening"), first, second, tail],
        null,
      );
      const current = transcript(
        [reader, body("Updated opening"), first, second, tail],
        null,
      );
      openConfirmedTranscript(harness, old);
      const window = () => store.getState().transcriptWindow;
      const ids = old.entries.map(({ rowId }) => rowId);
      expect(window().spans.map(({ rowIds }) => rowIds)).toEqual([ids]);
      expect(old.entries[1].bodyDigest).not.toBe(current.entries[1].bodyDigest);
      expect(current.entries.slice(2)).toEqual(old.entries.slice(2));
      expect(ids[2]).toBe(first.messageId);
      expect(ids[4]).toBe(second.messageId);

      const serve = sliceTranscriptTail(
        current.rows,
        current.lookup,
        512,
        null,
      );
      expect(serve.rowIds).toEqual([tail.messageId]);
      const snapshot = windowedSnapshot({
        epoch: 1,
        rowCount: current.entries.length,
        tailFromOrdinal: serve.fromOrdinal,
        tailMessages: serve.messages,
        accumulatedFileChangeCount: 0,
      });
      callbacks.onWindowedSnapshot({
        ...snapshot,
        snapshot: {
          ...snapshot.snapshot,
          tail: openChatTranscriptWindowSchema.parse(serve),
        },
      });
      deliverChunk(callbacks, 0, current.entries, true);

      const changedRowId = ids[1];
      expect(window().staleSpans.map(({ rowIds }) => rowIds)).toContainEqual([
        changedRowId,
      ]);
      expect(
        transcriptHydrationGaps(window(), {
          fromOrdinal: 0,
          toOrdinal: ids.length,
        }),
      ).toEqual([{ fromOrdinal: 1, toOrdinal: 2 }]);
      for (const steer of [first, second]) {
        const retained = window().spans.find(({ rowIds }) =>
          rowIds.includes(steer.messageId),
        );
        expect(retained?.messageIds).toEqual(
          expect.arrayContaining([
            "split-span-answer",
            first.messageId,
            second.messageId,
          ]),
        );
        expect(window().records.messages.get(steer.messageId)?.record).toEqual(
          steer,
        );
        expect(store.getState().messages).toContainEqual(steer);
      }
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps already-current staged text when a live write overtakes an early versionless reply", () => {
    const harness = createWindowedHarness();
    try {
      const callbacks = harness.callbacks();
      const reader = userMessage("split-reader", 1);
      const steer = userMessage("split-steered", 3);
      const steering: AssistantBlocks[number] = {
        type: "steer",
        blockId: "steer",
        timestamp: 3,
        status: "completed",
        queueItemId: "queue",
        messageId: steer.messageId,
        content: { type: "doc" },
        mode: "safe_point",
        sender: null,
      };
      const old = assistantWithBlocks("split-answer", 2, "t-9", [
        { ...textBlock("opening", "Same opening"), timestamp: 2 },
        steering,
        {
          ...textBlock("last", "Old last slice"),
          timestamp: 4,
          status: "streaming",
        },
      ]);
      const current = assistantWithBlocks("split-answer", 2, "t-9", [
        { ...textBlock("opening", "Same opening"), timestamp: 2 },
        steering,
        {
          ...textBlock("last", "Current last slice"),
          timestamp: 4,
          status: "streaming",
        },
      ]);
      const oldView = transcript([reader, old, steer], null);
      const newView = transcript([reader, current, steer], null);
      const ordinal = oldView.entries.length - 1;
      expect(oldView.entries.length).toBe(4);
      expect(oldView.entries.slice(0, ordinal)).toEqual(
        newView.entries.slice(0, ordinal),
      );
      expect(oldView.entries[ordinal].bodyDigest).not.toBe(
        newView.entries[ordinal].bodyDigest,
      );
      const { rowIds, ...tail } = sliceTranscriptRange(
        newView.rows,
        newView.lookup,
        { fromOrdinal: 2, toOrdinal: 3, maxBytes: TRANSCRIPT_TAIL_MAX_BYTES },
        null,
      );
      expect(rowIds).toEqual(
        oldView.entries.slice(2).map((entry) => entry.rowId),
      );
      const open = windowedSnapshot({
        epoch: 1,
        rowCount: 4,
        tailFromOrdinal: tail.fromOrdinal,
        tailMessages: tail.messages,
        accumulatedFileChangeCount: 0,
      });
      callbacks.onWindowedSnapshot({
        ...open,
        snapshot: {
          ...open.snapshot,
          tail: {
            ...tail,
            messages: [...tail.messages],
            events: [...tail.events],
            incompleteRowIds: [...tail.incompleteRowIds],
          },
        },
      });
      deliverChunk(callbacks, 0, oldView.entries.slice(0, ordinal), false);
      raiseActiveTurn(callbacks, "t-9");
      deliverUpdate(callbacks, 4, ordinal, newView.entries[ordinal]);
      const store = harness.handle.store;
      store.getState().requestFindReadOrdinal(1);
      const pending = latestRequest(harness);
      expect(pending).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
      expect(store.getState().transcriptWindow.skeletonComplete).toBe(false);
      callbacks.onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "text.delta",
          blockId: "last",
          timestamp: 6,
          delta: " plus live",
        },
      });
      const textNow = () =>
        blockOf(
          store
            .getState()
            .messages.find(({ messageId }) => messageId === current.messageId),
          "last",
        );
      expect(textNow()).toMatchObject({ text: "Current last slice plus live" });
      const served = answer(callbacks, newView, pending);
      expect(
        blockOf(
          served.messages.find(
            ({ messageId }) => messageId === current.messageId,
          ),
          "last",
        ),
      ).toMatchObject({ text: "Current last slice" });
      expect(textNow()).toMatchObject({ text: "Current last slice plus live" });
    } finally {
      harness.handle.dispose();
    }
  });

  it.each([
    { early: false, authority: "update", previous: "cold" },
    { early: true, authority: "update", previous: "cold" },
    { early: false, authority: "chunk", previous: "cold" },
    { early: true, authority: "chunk", previous: "cold" },
    { early: false, authority: "chunk", previous: "positional" },
    { early: false, authority: "chunk", previous: "named" },
  ] as const)(
    "installs the current versionless body (index=$authority, earlier reply=$early, snapshot=$previous)",
    ({ early, authority, previous }) => {
      const harness = createWindowedHarness();
      try {
        const callbacks = harness.callbacks();
        const reader = userMessage("split-reader", 1);
        const steer = userMessage("split-steered", 3);
        const steering: AssistantBlocks[number] = {
          type: "steer",
          blockId: "steer",
          timestamp: 3,
          status: "completed",
          queueItemId: "queue",
          messageId: steer.messageId,
          content: { type: "doc" },
          mode: "safe_point",
          sender: null,
        };
        const old = assistantWithBlocks("split-answer", 2, "t-9", [
          { ...textBlock("opening", "Same opening"), timestamp: 2 },
          steering,
          { ...textBlock("last", "Old last slice"), timestamp: 4 },
        ]);
        const current = assistantWithBlocks("split-answer", 2, "t-9", [
          { ...textBlock("opening", "Same opening"), timestamp: 2 },
          steering,
          { ...textBlock("last", "Current last slice"), timestamp: 4 },
        ]);
        const oldView = transcript([reader, old, steer], null);
        const newView = transcript([reader, current, steer], null);
        const ordinal = oldView.entries.length - 1;
        expect(oldView.entries.length).toBe(4);
        expect(oldView.entries.slice(0, ordinal)).toEqual(
          newView.entries.slice(0, ordinal),
        );
        expect(oldView.entries[ordinal].bodyDigest).not.toBe(
          newView.entries[ordinal].bodyDigest,
        );
        const named = previous === "named";
        const warm = previous !== "cold";
        if (warm) {
          openConfirmedTranscript(harness, oldView);
          raiseActiveTurn(callbacks, "t-9");
        }
        const tailView = warm ? newView : oldView;
        const { rowIds, ...tail } = early
          ? sliceTranscriptRange(
              tailView.rows,
              tailView.lookup,
              {
                fromOrdinal: 2,
                toOrdinal: 3,
                maxBytes: TRANSCRIPT_TAIL_MAX_BYTES,
              },
              null,
            )
          : sliceTranscriptTail(
              tailView.rows,
              tailView.lookup,
              TRANSCRIPT_TAIL_MAX_BYTES,
              null,
            );
        expect(rowIds).toEqual(
          oldView.entries.slice(early ? 2 : 0).map((entry) => entry.rowId),
        );
        const open = windowedSnapshot({
          epoch: 1,
          rowCount: 4,
          tailFromOrdinal: tail.fromOrdinal,
          tailMessages: tail.messages,
          accumulatedFileChangeCount: 0,
        });
        callbacks.onWindowedSnapshot({
          ...open,
          snapshot: {
            ...open.snapshot,
            tail: {
              ...tail,
              ...(named ? { rowIds: [...rowIds] } : {}),
              messages: [...tail.messages],
              events: [...tail.events],
              incompleteRowIds: [...tail.incompleteRowIds],
            },
          },
        });
        deliverChunk(callbacks, 0, oldView.entries.slice(0, ordinal), false);
        raiseActiveTurn(callbacks, "t-9");
        if (authority === "update")
          deliverUpdate(callbacks, 4, ordinal, newView.entries[ordinal]);
        if (early) {
          const store = harness.handle.store;
          store.getState().requestFindReadOrdinal(1);
          const pending = latestRequest(harness);
          expect(pending).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
          expect(store.getState().transcriptWindow.skeletonComplete).toBe(
            false,
          );
          answer(callbacks, newView, pending);
          expect(
            blockOf(
              store
                .getState()
                .transcriptWindow.records.messages.get(current.messageId)
                ?.record,
              "last",
            ),
          ).toEqual(blockOf(current, "last"));
          store.getState().requestFindReadOrdinal(null);
        }
        const tailEntries =
          authority === "update" ? oldView.entries : newView.entries;
        deliverChunk(callbacks, ordinal, tailEntries.slice(ordinal), true);
        const waiting = harness.handle.store.getState().transcriptWindow;
        expect(waiting.skeleton[ordinal]).toEqual(newView.entries[ordinal]);
        if (!early || authority === "chunk") {
          expect(
            blockOf(
              waiting.records.messages.get(old.messageId)?.record,
              "last",
            ),
          ).toEqual(blockOf(early ? current : old, "last"));
          if (authority === "chunk") {
            const rowId = newView.entries[ordinal].rowId;
            expect(
              currentWindowCanProveRow(waiting, waiting, {
                key: rowId,
                ordinal,
                model: { id: rowId },
              }),
            ).toBe(false);
            expect(waiting.passiveFollowBodyFences.get(ordinal)).toEqual(rowId);
            const count = harness.rangeRequests.length;
            harness.handle.store
              .getState()
              .requestPassiveFollowBodyProof(ordinal, "reader");
            expect(harness.rangeRequests).toHaveLength(count + 1);
          }
          const repair = latestRequest(harness);
          expect(repair).toMatchObject({
            fromOrdinal: ordinal,
            toOrdinal: ordinal,
          });
          const served = answer(callbacks, newView, repair);
          expect(
            blockOf(
              served.messages.find(
                ({ messageId }) => messageId === current.messageId,
              ),
              "last",
            ),
          ).toEqual(blockOf(current, "last"));
        }
        const settled = harness.handle.store.getState().transcriptWindow;
        const rowId = newView.entries[ordinal].rowId;
        expect({
          body: blockOf(
            settled.records.messages.get(current.messageId)?.record,
            "last",
          ),
          proved: currentWindowCanProveRow(settled, settled, {
            key: rowId,
            ordinal,
            model: { id: rowId },
          }),
          plan: planTranscriptHydration(
            settled,
            { fromOrdinal: ordinal, toOrdinal: ordinal + 1 },
            [],
          ),
        }).toEqual({
          body: blockOf(current, "last"),
          proved: true,
          plan: null,
        });
      } finally {
        harness.handle.dispose();
      }
    },
  );
  it.each([
    ["answered", "still active"],
    ["failed", "still active"],
    ["answered", "turn settled"],
    ["failed", "turn settled"],
    ["answered", "successor active"],
    ["failed", "lifecycle after turn settled"],
    ["answered", "settled index observed"],
    ["answered", "newer sibling"],
    ["failed", "newer sibling"],
  ] as const)(
    "retains the %s interview settlement when the range arrives with %s",
    (outcome, order) => {
      const harness = createWindowedHarness();
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("interview-reader", 1);
        const steer = userMessage("interview-steered", 3);
        const question: AssistantBlocks[number] = {
          type: "interview",
          blockId: "interview-block",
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
        const prefix = [
          textBlock("interview-prefix", "Same prefix"),
          steerBlock(steer.messageId, 3),
        ];
        const before = assistantWithBlocks("interview-assistant", 2, "t-9", [
          ...prefix,
          { ...textBlock("interview-response", "Earlier body"), timestamp: 4 },
          question,
        ]);
        const unversioned = assistantWithBlocks(
          "interview-assistant",
          2,
          "t-9",
          [
            ...prefix,
            {
              ...textBlock("interview-response", "Indexed body"),
              timestamp: 4,
            },
            question,
          ],
        );
        if (unversioned.role !== "assistant")
          throw new Error("expected assistant");
        const current =
          order === "newer sibling"
            ? { ...unversioned, blocksVersion: 4 }
            : unversioned;
        const preIndex = transcript([reader, before, steer], null);
        const nowIndexed = transcript([reader, current, steer], null);
        expect(nowIndexed.entries).toHaveLength(4);
        expect(nowIndexed.entries.slice(0, 3)).toEqual(
          preIndex.entries.slice(0, 3),
        );
        expect(nowIndexed.entries[3].bodyDigest).not.toBe(
          preIndex.entries[3].bodyDigest,
        );
        const { rowIds, ...tail } = sliceTranscriptRange(
          nowIndexed.rows,
          nowIndexed.lookup,
          { fromOrdinal: 3, toOrdinal: 3, maxBytes: TRANSCRIPT_TAIL_MAX_BYTES },
          null,
        );
        expect(rowIds).toEqual([nowIndexed.entries[3].rowId]);
        const snapshot = windowedSnapshot({
          epoch: 1,
          rowCount: 4,
          tailFromOrdinal: 3,
          tailMessages: tail.messages,
          accumulatedFileChangeCount: 0,
        });
        cb.onWindowedSnapshot({
          ...snapshot,
          snapshot: {
            ...snapshot.snapshot,
            tail: {
              ...tail,
              messages: [...tail.messages],
              events: [...tail.events],
              incompleteRowIds: [...tail.incompleteRowIds],
            },
          },
        });
        deliverChunk(cb, 0, preIndex.entries.slice(0, 3), false);
        raiseActiveTurn(cb, "t-9");
        const wire =
          order === "newer sibling"
            ? transcript(
                [
                  reader,
                  {
                    ...current,
                    blocksVersion: 5,
                    blocks: [
                      ...prefix,
                      {
                        ...textBlock(
                          "interview-response",
                          "Indexed body with further sibling text",
                        ),
                        timestamp: 4,
                      },
                      question,
                    ],
                  },
                  steer,
                ],
                null,
              )
            : nowIndexed;
        deliverUpdate(cb, 4, 3, wire.entries[3]);
        if (order === "newer sibling") {
          const held = store
            .getState()
            .messages.find(
              (message) => message.messageId === current.messageId,
            );
          expect(held?.role === "assistant" && held.blocksVersion).toBe(4);
          expect(
            store.getState().transcriptWindow.passiveFollowBodyFences.get(3),
          ).toBe(wire.entries[3].rowId);
        }
        store.getState().requestFindReadOrdinal(2);
        const request = latestRequest(harness);
        expect(request).toMatchObject({ fromOrdinal: 2, toOrdinal: 2 });
        expect(store.getState().transcriptWindow.skeletonComplete).toBe(false);
        const installedQuestion = () =>
          blockOf(
            store
              .getState()
              .messages.find(
                (message) => message.messageId === current.messageId,
              ),
            question.blockId,
          );
        expect(installedQuestion()).toMatchObject({ status: "streaming" });
        const settlement = {
          hasBinaryPayload: false as const,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          blockId: question.blockId,
          resolvedAt: 6,
          settlementId: "foreground-interview",
          settlementSource: "gui" as const,
          delivery: null,
        };
        if (order === "lifecycle after turn settled") completeActiveTurn(cb);
        if (outcome === "answered") {
          cb.onInterviewAnswered({
            ...settlement,
            kind: "interviewAnswered",
            answers: [
              {
                questionId: null,
                question: "Which database?",
                values: ["PostgreSQL"],
                notes: null,
                selection: null,
              },
            ],
          });
        } else {
          cb.onInterviewErrored({
            ...settlement,
            kind: "interviewErrored",
            outcome,
            draftAnswers: [],
            reason: "Interview failed",
          });
        }
        const lifecycle = {
          status: outcome === "answered" ? "completed" : "errored",
          outcome,
        };
        expect(installedQuestion()).toMatchObject(lifecycle);
        if (
          [
            "turn settled",
            "successor active",
            "settled index observed",
          ].includes(order)
        ) {
          completeActiveTurn(cb);
          expect(store.getState().activeTurn).toBeNull();
        }
        if (order === "successor active") {
          raiseActiveTurn(cb, "next-turn");
          expect(store.getState().activeTurn?.turnId).toBe("next-turn");
        }
        if (order === "settled index observed") {
          const installed = store
            .getState()
            .messages.find(
              (message) => message.messageId === current.messageId,
            );
          if (installed === undefined)
            throw new Error("missing settled assistant");
          const settledIndex = transcript([reader, installed, steer], null);
          cb.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: 4,
            indexRevision: 2,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 3, entry: settledIndex.entries[3] }],
              },
            ],
          });
          store.getState().requestFindReadOrdinal(3);
          const currentRequest = latestRequest(harness);
          expect(currentRequest.requestId).not.toBe(request.requestId);
          answer(cb, settledIndex, currentRequest);
          expect(installedQuestion()).toMatchObject(lifecycle);
        }
        const served = answer(cb, wire, request);
        expect(served.rowIds).toEqual([steer.messageId]);
        expect(served.incompleteRowIds).toEqual([]);
        expect(
          blockOf(
            served.messages.find(
              (message) => message.messageId === current.messageId,
            ),
            question.blockId,
          ),
        ).toMatchObject({ status: "streaming" });
        const observed = installedQuestion();
        const currentBody = store
          .getState()
          .messages.find((message) => message.messageId === current.messageId);
        expect(observed).toMatchObject(lifecycle);
        if (order === "newer sibling") {
          expect(blockOf(currentBody, "interview-response")).toMatchObject({
            text: "Indexed body with further sibling text",
          });
        }
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each(["replacement", "late original", "both lost", "released reader"])(
    "bounds replacement of a lost passive range (%s)",
    (scenario) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const callbacks = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("lost-proof-reader", 1);
        const viewOf = (text: string) =>
          transcript(
            [
              reader,
              assistantWithBlocks("lost-proof-body", 2, "t-9", [
                textBlock("answer", text),
              ]),
            ],
            null,
          );
        const current = viewOf("Current answer");
        openConfirmedTranscript(harness, viewOf("Old answer"));
        publishTail(harness, current, null, true);
        deliverChunk(callbacks, 0, current.entries, true);
        const requestCount = harness.rangeRequests.length;
        const ordinal = 1;
        const rowId = current.entries[ordinal].rowId;
        const prove = () => {
          const state = store.getState();
          const window = state.transcriptWindow;
          const proven = currentWindowCanProveRow(window, window, {
            key: rowId,
            ordinal,
            model: { id: rowId },
          });
          if (!proven)
            state.requestPassiveFollowBodyProof(ordinal, reader.messageId);
          return proven;
        };
        expect(
          planTranscriptHydration(
            store.getState().transcriptWindow,
            { fromOrdinal: 0, toOrdinal: 2 },
            [],
          ),
        ).toBeNull();
        expect(prove()).toBe(false);
        const original = latestRequest(harness);
        expect(original).toMatchObject({
          fromOrdinal: ordinal,
          toOrdinal: ordinal,
        });
        vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
        expect(harness.rangeRequests).toHaveLength(requestCount + 1);
        if (scenario === "released reader") {
          store.getState().completePassiveFollowBodyProof(reader.messageId);
          vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          expect(harness.rangeRequests).toHaveLength(requestCount + 1);
          answer(callbacks, current, original);
          expect(prove()).toBe(true);
          return;
        }
        vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS);
        expect(harness.rangeRequests).toHaveLength(requestCount + 2);
        const replacement = latestRequest(harness);
        expect(replacement).toMatchObject({
          fromOrdinal: ordinal,
          toOrdinal: ordinal,
        });
        expect(replacement.requestId).not.toBe(original.requestId);
        if (scenario === "both lost") {
          vi.advanceTimersByTime(6 * HYDRATION_REQUEST_TIMEOUT_MS);
          expect(prove()).toBe(false);
        } else {
          answer(
            callbacks,
            current,
            scenario === "late original" ? original : replacement,
          );
          expect(prove()).toBe(true);
          expect(
            blockOf(
              store
                .getState()
                .messages.find(
                  (message) => message.messageId === "lost-proof-body",
                ),
              "answer",
            ),
          ).toMatchObject({ text: "Current answer" });
        }
        expect(harness.rangeRequests).toHaveLength(requestCount + 2);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each(["Find", "jump", "held read"] as const)(
    "services queued passive proof when a %s is released without a reply",
    (owner) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const store = harness.handle.store;
        const callbacks = harness.callbacks();
        const reader = userMessage("queued-proof-reader", 3);
        const body = assistantWithBlocks("queued-proof-body", 4, "proof-turn", [
          textBlock("answer", "Current queued answer"),
        ]);
        const view = transcript(
          [
            userMessage("unanswered-required-row", 1),
            oversizedMessage("queued-proof-tail-cut", 2),
            reader,
            body,
          ],
          null,
        );
        publishTail(harness, view, null, true);
        deliverChunk(callbacks, 0, view.entries, true);
        const state = store.getState;
        const requestRequired = () => {
          if (owner === "held read") return state().holdTranscriptOrdinal(0);
          const request =
            owner === "Find"
              ? state().requestFindReadOrdinal
              : state().requestTranscriptOrdinal;
          request(0);
          return () => request(null);
        };
        const release = requestRequired();
        const ordinary = latestRequest(harness);
        expect(ordinary).toMatchObject({ fromOrdinal: 0, toOrdinal: 0 });

        const { rowId } = view.entries[3];
        const window = () => state().transcriptWindow;
        const provesTarget = () =>
          currentWindowCanProveRow(window(), window(), {
            key: rowId,
            ordinal: 3,
            model: { id: rowId },
          });
        expect(provesTarget()).toBe(false);
        const count = harness.rangeRequests.length;
        const demand = () =>
          state().requestPassiveFollowBodyProof(2, reader.messageId);
        demand();
        expect(harness.rangeRequests).toHaveLength(count);

        release();
        expect(harness.rangeRequests).toHaveLength(count + 1);
        const passive = latestRequest(harness);
        expect(passive).toMatchObject({ fromOrdinal: 2, toOrdinal: 3 });
        expect(passive.requestId).not.toBe(ordinary.requestId);
        release();
        answerDecodedRange(callbacks, view, ordinary);
        const releasedId = view.entries[0].rowId;
        expect(
          currentWindowCanProveRow(window(), window(), {
            key: releasedId,
            ordinal: 0,
            model: { id: releasedId },
          }),
        ).toBe(false);
        expect(provesTarget()).toBe(false);
        expect(harness.rangeRequests).toHaveLength(count + 1);

        answerDecodedRange(callbacks, view, passive);
        expect(provesTarget()).toBe(true);
        expect(
          measuredAssistantSuffix(state(), reader.messageId, rowId),
        ).toMatchObject({
          text: ["Current queued answer"],
          proof: true,
        });
        demand();
        vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        expect(harness.rangeRequests).toHaveLength(count + 1);
        state().completePassiveFollowBodyProof(reader.messageId);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  function provisionalInterviewFixture(
    harness: WindowedHarness,
    continuation:
      | string
      | readonly { readonly blockId: string; readonly text: string }[],
  ) {
    const callbacks = harness.callbacks();
    const store = harness.handle.store;
    const reader = userMessage("provisional-interview-reader", 1);
    const turnId = "t-9";
    const blockId = "provisional-interview";
    openConfirmedTranscript(harness, transcript([reader], null));
    raiseActiveTurn(callbacks, turnId);
    const sendText = (id: string, text: string, timestamp: number): void => {
      const meta = {
        kind: "blockDelta" as const,
        hasBinaryPayload: false as const,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
      };
      callbacks.onBlockDelta({
        ...meta,
        event: { type: "text.delta", blockId: id, timestamp, delta: text },
      });
      callbacks.onBlockDelta({
        ...meta,
        event: { type: "text.completed", blockId: id, timestamp },
      });
    };
    sendText("provisional-sibling", "Sibling text", 3);
    callbacks.onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      event: {
        type: "interview.requested",
        blockId,
        timestamp: 4,
        toolName: "AskUserQuestion",
        questions: [],
      },
    });
    callbacks.onInterviewRequested({
      kind: "interviewRequested",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      blockId,
      requestedAt: 4,
    });
    const inProgress = store.getState().liveAssistantMessage;
    expect(inProgress?.blocks[1]).toMatchObject({
      type: "interview",
      status: "streaming",
    });
    if (inProgress === null)
      throw new Error("Expected the provisional interview");
    const messageId = "durable-interview-message";
    const durable = assistantWithBlocks(messageId, 3, turnId, [
      ...inProgress.blocks,
    ]);
    const view = transcript([reader, durable], null);
    const rowId = view.entries[1].rowId;
    callbacks.onIndexChanged({
      kind: "indexChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      epoch: 1,
      rowCount: 2,
      indexRevision: 1,
      changes: [{ type: "appended", entries: [view.entries[1]] }],
    });
    const older = latestRequest(harness);
    expect(older).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
    expect(store.getState().messages.some((m) => m.role === "assistant")).toBe(
      false,
    );
    callbacks.onInterviewAnswered({
      kind: "interviewAnswered",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      blockId,
      answers: [
        {
          questionId: null,
          question: "Which database?",
          values: ["PostgreSQL"],
          notes: null,
          selection: null,
        },
      ],
      resolvedAt: 5,
      settlementId: "provisional-settlement",
      settlementSource: "gui",
      delivery: null,
    });
    const answered = store.getState().liveAssistantMessage;
    expect(answered?.blocks[1]).toMatchObject({
      status: "completed",
      outcome: "answered",
    });
    if (answered === null)
      throw new Error("Expected a settled provisional row");
    const siblings =
      typeof continuation === "string"
        ? [{ blockId: "provisional-continuation", text: continuation }]
        : continuation;
    for (const [index, { blockId: id, text }] of siblings.entries()) {
      sendText(id, text, 6 + index);
    }
    completeActiveTurn(callbacks);
    expect(store.getState().activeTurn).toBeNull();
    const afterIdle = store
      .getState()
      .messages.find((m) => m.role === "assistant");
    expect(afterIdle?.messageId).not.toBe(messageId);
    expect(blockOf(afterIdle, blockId)).toMatchObject({
      outcome: "answered",
    });
    if (afterIdle?.role !== "assistant")
      throw new Error("Expected the settled provisional assistant");
    return {
      afterIdle,
      blockId,
      callbacks,
      durable,
      messageId,
      older,
      reader,
      rowId,
      store,
      view,
    };
  }

  it.each([
    { serve: "named", evicted: false },
    { serve: "range", evicted: false },
    { serve: "named", evicted: true },
    { serve: "range", evicted: true },
  ] as const)(
    "withholds proof when a matching decision serves an older sibling ($serve, evicted=$evicted)",
    ({ serve, evicted }) => {
      const harness = createWindowedHarness();
      try {
        const continuation = "Continued answer from the live turn";
        const {
          afterIdle,
          callbacks,
          messageId,
          older,
          reader,
          rowId,
          store,
          view,
        } = provisionalInterviewFixture(harness, continuation);
        const witnessText = "Matching packet seated";
        const witness = textBlock("direct-handoff-witness", witnessText);
        const short = {
          ...afterIdle,
          messageId,
          blocksVersion: 20,
          blocks: [
            ...afterIdle.blocks.map((block) =>
              block.type === "text" &&
              block.blockId === "provisional-continuation"
                ? {
                    ...block,
                    text: "Continued",
                    timestamp: block.timestamp - 1,
                  }
                : block,
            ),
            witness,
          ],
        };
        let suffix: readonly OpenMessage[] = [];
        const publishIndex = (body: OpenMessage, indexRevision: number) => {
          const published = transcript([reader, body, ...suffix], null);
          const entry = published.entries[1];
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: published.entries.length,
            indexRevision,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry }],
              },
            ],
          });
          return published;
        };
        const direct = publishIndex(short, 2);
        if (serve === "range") {
          answer(callbacks, view, older);
          store.getState().requestFindReadOrdinal(1);
          const admitted = latestRequest(harness);
          expect(admitted.requestId).not.toBe(older.requestId);
          expect(admitted.toOrdinal).toBe(1);
          expect(
            store.getState().transcriptWindow.passiveFollowBodyFences.has(1),
          ).toBe(false);
          answer(callbacks, direct, admitted);
          store.getState().requestFindReadOrdinal(null);
        } else {
          expect(
            store.getState().transcriptWindow.passiveFollowBodyFences.has(1),
          ).toBe(false);
          publishTail(harness, direct, 2, true);
        }
        const installed = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(installed.text).toContain(witnessText);
        expect(installed.interviews).toEqual([
          { outcome: "answered", status: "completed" },
        ]);
        expect
          .soft(installed.text)
          .toEqual(["Sibling text", continuation, witnessText]);
        expect.soft(installed.proof).toBe(false);

        expect(
          store.getState().transcriptWindow.passiveFollowBodyFences.get(1),
        ).toBe(rowId);

        const nextRevision = evicted ? 4 : 3;
        if (evicted) {
          suffix = [
            userMessage("prefix-gap", 200),
            userMessage("prefix-tail", 201),
          ];
          const extended = transcript([reader, short, ...suffix], null);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: extended.entries.length,
            indexRevision: 3,
            changes: [{ type: "appended", entries: extended.entries.slice(2) }],
          });
          store.getState().requestFindReadOrdinal(3);
          const messagesById = new Map(extended.lookup.messagesById);
          messagesById.delete("prefix-gap");
          const tail = answer(
            callbacks,
            { ...extended, lookup: { ...extended.lookup, messagesById } },
            latestRequest(harness),
          );
          expect(tail.rowIds).toContain(extended.entries[3].rowId);
          store.getState().requestFindReadOrdinal(null);
          const resident = store.getState().transcriptWindow;
          expect(resident.records.messages.has(messageId)).toBe(true);
          const cold = evictTranscriptWindowToEstimatedBudget(resident, 0, {
            visible: null,
            required: [],
            recordOverheadBytes: 0,
          });
          expect(cold.records.messages.has(messageId)).toBe(false);
          expect(
            cold.liveMessages.some(
              (message) => message.messageId === messageId,
            ),
          ).toBe(false);
          store.setState({ transcriptWindow: cold });
        }
        const nextWitness = "Another admitted short body";
        const repeated = {
          ...short,
          blocksVersion: 21,
          blocks: [
            ...short.blocks,
            textBlock("repeated-handoff-witness", nextWitness),
          ],
        };
        const firstRequestId = latestRequest(harness).requestId;
        const repeatedView = publishIndex(repeated, nextRevision);
        if (serve === "range") {
          if (evicted)
            store
              .getState()
              .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 4 });
          else store.getState().requestFindReadOrdinal(1);
          const retry = latestRequest(harness);
          expect(retry.requestId).not.toBe(firstRequestId);
          expect(retry.fromOrdinal).toBeLessThanOrEqual(1);
          expect(retry.toOrdinal).toBeGreaterThanOrEqual(1);
          answer(callbacks, repeatedView, retry);
          store.getState().requestFindReadOrdinal(null);
        } else {
          publishTail(harness, repeatedView, nextRevision, true);
        }
        const reseated = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(reseated.text).toContain(nextWitness);
        expect(reseated.interviews).toEqual([
          { outcome: "answered", status: "completed" },
        ]);
        expect
          .soft(reseated.text)
          .toEqual([
            "Sibling text",
            evicted ? "Continued" : continuation,
            witnessText,
            nextWitness,
          ]);
        expect.soft(reseated.proof).toBe(false);
        expect
          .soft(
            store.getState().transcriptWindow.passiveFollowBodyFences.get(1),
          )
          .toBe(rowId);

        const caughtUp = {
          ...repeated,
          blocksVersion: 22,
          blocks: [
            ...afterIdle.blocks,
            witness,
            textBlock("repeated-handoff-witness", nextWitness),
          ],
        };
        const currentRevision = nextRevision + 1;
        publishTail(
          harness,
          publishIndex(caughtUp, currentRevision),
          currentRevision,
          true,
        );
        const final = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(final.text).toEqual([
          "Sibling text",
          continuation,
          witnessText,
          nextWitness,
        ]);
        expect(final.proof).toBe(true);
        expect(
          store.getState().transcriptWindow.retainedAssistantSiblings.size,
        ).toBe(0);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each(["named", "positional"] as const)(
    "keeps a retained prefix after an unconfirmed named tail and a short %s tail",
    (olderServe) => {
      const harness = createWindowedHarness();
      try {
        const continuation = "Continued answer protected across rebuild";
        const { afterIdle, callbacks, messageId, reader, rowId, store } =
          provisionalInterviewFixture(harness, continuation);
        const { blocksVersion: _blocksVersion, ...settled } = afterIdle;
        const full = { ...settled, messageId };
        const short = {
          ...full,
          blocks: full.blocks.map((block) =>
            block.type === "text" &&
            block.blockId === "provisional-continuation"
              ? { ...block, text: "Continued", timestamp: block.timestamp - 1 }
              : block,
          ),
        };
        const publishIndex = (body: OpenMessage, indexRevision: number) => {
          const view = transcript([reader, body], null);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: view.entries.length,
            indexRevision,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: view.entries[1] }],
              },
            ],
          });
          return view;
        };
        const window = () => store.getState().transcriptWindow;
        const measured = () =>
          measuredAssistantSuffix(store.getState(), reader.messageId, rowId);
        const text = ["Sibling text", continuation];

        publishTail(harness, publishIndex(short, 2), 2, true);
        expect(window().retainedAssistantSiblings.has(messageId)).toBe(true);
        expect(measured()).toMatchObject({ text, proof: false });

        const rebuild = transcript([reader, full], null);
        publishTail(harness, rebuild, null, true);
        expect(window().skeletonComplete).toBe(false);
        expect
          .soft(window().retainedAssistantSiblings.has(messageId))
          .toBe(true);
        deliverChunk(callbacks, 0, rebuild.entries, true);
        expect(window().skeletonComplete).toBe(true);

        const witnessText = "Later tail was seated";
        const witness = textBlock("later-short-witness", witnessText);
        const older = { ...short, blocks: [...short.blocks, witness] };
        publishTail(harness, publishIndex(older, 3), 3, olderServe === "named");
        expect.soft(measured()).toMatchObject({
          text: [...text, witnessText],
          interviews: [{ outcome: "answered", status: "completed" }],
          proof: false,
        });
        expect
          .soft(window().retainedAssistantSiblings.has(messageId))
          .toBe(true);

        const current = { ...full, blocks: [...full.blocks, witness] };
        publishTail(harness, publishIndex(current, 4), 4, true);
        expect(measured()).toMatchObject({
          text: [...text, witnessText],
          interviews: [{ outcome: "answered", status: "completed" }],
          proof: true,
        });
        expect(window().retainedAssistantSiblings.has(messageId)).toBe(false);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each([
    { phase: "held revision", body: "shorter" },
    { phase: "same-epoch rebuild", body: "shorter" },
    { phase: "held revision", body: "missing sibling" },
  ] as const)(
    "keeps a retained sibling through a versionless positional tail at $phase ($body)",
    ({ phase, body }) => {
      const harness = createWindowedHarness();
      try {
        const continuation = "Continued answer from the live turn";
        const { afterIdle, callbacks, messageId, reader, rowId, store } =
          provisionalInterviewFixture(harness, continuation);
        const short = {
          ...afterIdle,
          messageId,
          blocksVersion: 20,
          blocks: afterIdle.blocks.map((block) =>
            block.type === "text" &&
            block.blockId === "provisional-continuation"
              ? { ...block, text: "Continued", timestamp: block.timestamp - 1 }
              : block,
          ),
        };
        const publishIndex = (body: OpenMessage, indexRevision: number) => {
          const view = transcript([reader, body], null);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: view.entries.length,
            indexRevision,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: view.entries[1] }],
              },
            ],
          });
          return view;
        };
        const installedBlocks = () =>
          store.getState().transcriptWindow.records.messages.get(messageId)
            ?.record;
        const measured = () =>
          measuredAssistantSuffix(store.getState(), reader.messageId, rowId);

        publishTail(harness, publishIndex(short, 2), 2, true);
        expect(
          blockOf(installedBlocks(), "provisional-continuation"),
        ).toMatchObject({
          text: continuation,
        });
        expect(measured().proof).toBe(false);
        expect(
          store
            .getState()
            .transcriptWindow.retainedAssistantSiblings.has(messageId),
        ).toBe(true);
        expect(store.getState().transcriptWindow.liveMessages).toHaveLength(0);

        const witnessText = "Positional body seated";
        const witness = textBlock("positional-tail-witness", witnessText);
        const { blocksVersion: _blocksVersion, ...oldBody } = short;
        const blocks =
          body === "shorter"
            ? oldBody.blocks
            : oldBody.blocks.filter(
                (block) => block.blockId !== "provisional-continuation",
              );
        const positional = { ...oldBody, blocks: [...blocks, witness] };
        const view = publishIndex(positional, 3);
        const { rowIds, ...tail } = sliceTranscriptTail(
          view.rows,
          view.lookup,
          TRANSCRIPT_TAIL_MAX_BYTES,
          null,
        );
        expect(rowIds).toContain(rowId);
        const frame = windowedSnapshot({
          epoch: 1,
          rowCount: view.entries.length,
          tailFromOrdinal: tail.fromOrdinal,
          tailMessages: tail.messages,
          accumulatedFileChangeCount: 0,
          indexRevision: phase === "held revision" ? 3 : null,
        });
        const decoded = openChatTranscriptWindowSchema.parse(tail);
        expect(decoded.rowIds).toBeUndefined();
        const priorClock = store.getState().transcriptWindow.clock;
        callbacks.onWindowedSnapshot({
          ...frame,
          snapshot: { ...frame.snapshot, tail: decoded },
        });
        expect(store.getState().transcriptWindow.clock).toBeGreaterThan(
          priorClock,
        );
        const expectedWitness = body === "shorter" ? [witnessText] : [];
        if (body === "shorter")
          expect(blockOf(installedBlocks(), witness.blockId)).toEqual(witness);
        expect
          .soft(blockOf(installedBlocks(), "provisional-continuation"))
          .toMatchObject({
            text: continuation,
          });
        if (phase === "same-epoch rebuild")
          deliverChunk(callbacks, 0, view.entries, true);
        const withheld = measured();
        expect
          .soft(withheld.text)
          .toEqual(["Sibling text", continuation, ...expectedWitness]);
        expect(withheld.interviews).toEqual([
          { outcome: "answered", status: "completed" },
        ]);
        expect(withheld.proof).toBe(false);

        const caughtUp = {
          ...positional,
          blocks: [...afterIdle.blocks, witness],
        };
        publishTail(harness, publishIndex(caughtUp, 4), 4, true);
        const current = measured();
        expect(current.text).toEqual([
          "Sibling text",
          continuation,
          witnessText,
        ]);
        expect(current.interviews).toEqual([
          { outcome: "answered", status: "completed" },
        ]);
        expect(current.proof).toBe(true);
        expect(
          store.getState().transcriptWindow.retainedAssistantSiblings.size,
        ).toBe(0);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each(["moved", "duplicated", "removed", "record replaced"] as const)(
    "keeps retained sibling proof tied to current ownership (%s)",
    (identity) => {
      const harness = createWindowedHarness();
      try {
        const continuation = "Continued answer before index recovery";
        const { afterIdle, callbacks, messageId, reader, rowId, store } =
          provisionalInterviewFixture(harness, continuation);
        const short = {
          ...afterIdle,
          messageId,
          blocksVersion: 20,
          blocks: afterIdle.blocks.map((block) =>
            block.type === "text" &&
            block.blockId === "provisional-continuation"
              ? { ...block, text: "Continued", timestamp: block.timestamp - 1 }
              : block,
          ),
        };
        const held = transcript([reader, short], null);
        callbacks.onIndexChanged({
          kind: "indexChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          epoch: 1,
          rowCount: 2,
          indexRevision: 2,
          changes: [
            {
              type: "updated",
              entries: [{ ordinal: 1, entry: held.entries[1] }],
            },
          ],
        });
        publishTail(harness, held, 2, true);
        expect(
          store.getState().transcriptWindow.passiveFollowBodyFences.get(1),
        ).toBe(rowId);

        if (identity === "record replaced") {
          const replacementText = "Current text from the replacement record";
          const replacement = {
            ...short,
            messageId: "replacement-durable-assistant",
            blocksVersion: 21,
            blocks: [textBlock("replacement-body", replacementText)],
          };
          const current = transcript([reader, replacement], null);
          expect(current.entries[1].rowId).toBe(rowId);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: 2,
            indexRevision: 3,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: current.entries[1] }],
              },
            ],
          });
          publishTail(harness, current, 3, true);
          const installed = measuredAssistantSuffix(
            store.getState(),
            reader.messageId,
            rowId,
          );
          expect(installed.text).toEqual([replacementText]);
          expect
            .soft(
              store
                .getState()
                .transcriptWindow.retainedAssistantSiblings.has(messageId),
            )
            .toBe(false);
          expect.soft(installed.proof).toBe(true);
          return;
        }

        const inserted = userMessage("inserted-ahead-of-sibling", 2);
        const final =
          identity === "removed"
            ? userMessage("replacement-of-sibling", 3)
            : short;
        const replacement = transcript([reader, inserted, final], null);
        const entries = replacement.entries.slice();
        if (identity === "duplicated") entries[1] = entries[2];
        callbacks.onIndexChanged({
          kind: "indexChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          epoch: 1,
          rowCount: entries.length,
          indexRevision: 3,
          changes: [{ type: "reindexed" }],
        });
        expect(store.getState().transcriptWindow.invalidated).toBe(true);
        expect(
          store
            .getState()
            .transcriptWindow.retainedAssistantSiblings.has(messageId),
        ).toBe(true);
        publishTail(harness, replacement, null, true);
        deliverChunk(callbacks, 0, entries.slice(0, 2), false);
        expect(
          store
            .getState()
            .transcriptWindow.retainedAssistantSiblings.has(messageId),
        ).toBe(true);
        deliverChunk(callbacks, 2, entries.slice(2), true);
        const settled = store.getState().transcriptWindow;
        expect(settled.skeletonComplete).toBe(true);
        const scoped =
          settled.retainedAssistantSiblings.get(messageId)?.prefixes[0]?.rows;
        if (identity === "removed") {
          expect(scoped).toBeUndefined();
          publishTail(harness, replacement, 3, true);
          const current = store.getState().transcriptWindow;
          expect(
            currentWindowCanProveRow(current, current, {
              key: entries[2].rowId,
              ordinal: 2,
              model: { id: entries[2].rowId },
            }),
          ).toBe(true);
        } else {
          expect([...(scoped ?? [])]).toEqual(
            identity === "duplicated"
              ? [
                  [1, rowId],
                  [2, rowId],
                ]
              : [[2, rowId]],
          );
          expect(
            currentWindowCanProveRow(settled, settled, {
              key: rowId,
              ordinal: 2,
              model: { id: rowId },
            }),
          ).toBe(false);
        }
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("bounds pending sibling evidence and fails closed only across overflowed rows", () => {
    const harness = createWindowedHarness();
    try {
      const continuation = "Continued answer";
      const { afterIdle, callbacks, messageId, reader, rowId, store } =
        provisionalInterviewFixture(harness, continuation);
      const live = Array.from(
        { length: MAX_RETAINED_ASSISTANT_SIBLING_PREFIXES + 1 },
        (_, index) => {
          const turnId =
            index === 0
              ? assistantTurnKey(afterIdle)
              : `capacity-turn-${index}`;
          return {
            ...afterIdle,
            messageId: transientLiveAssistantMessageId(turnId),
            turnId,
            startedAt: index + 3,
            timestamp: index + 3,
          };
        },
      );
      const full = live.map((message, index) => ({
        ...message,
        messageId: index === 0 ? messageId : `capacity-record-${index}`,
        blocksVersion: 20,
      }));
      const short = full.map((message) => ({
        ...message,
        blocks: message.blocks.map((block) =>
          block.type === "text" && block.blockId === "provisional-continuation"
            ? { ...block, text: "Continued", timestamp: block.timestamp - 1 }
            : block,
        ),
      }));
      const first = transcript([reader, ...short], null);
      store.setState({
        transcriptWindow: {
          ...store.getState().transcriptWindow,
          liveMessages: live,
        },
      });
      callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        rowCount: first.entries.length,
        indexRevision: 2,
        changes: [
          {
            type: "updated",
            entries: [{ ordinal: 1, entry: first.entries[1] }],
          },
          { type: "appended", entries: first.entries.slice(2) },
        ],
      });
      publishTail(harness, first, 2, true);

      const window = () => store.getState().transcriptWindow;
      const count = [...window().retainedAssistantSiblings.values()].reduce(
        (sum, { prefixes }) => sum + prefixes.length,
        0,
      );
      expect(count).toBe(MAX_RETAINED_ASSISTANT_SIBLING_PREFIXES);
      expect(window().untrackedRetainedSiblingRows).toEqual(new Set([rowId]));

      const caughtUp = transcript([reader, ...full], null);
      callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        rowCount: caughtUp.entries.length,
        indexRevision: 3,
        changes: [
          {
            type: "updated",
            entries: caughtUp.entries
              .slice(1)
              .map((entry, index) => ({ ordinal: index + 1, entry })),
          },
        ],
      });
      publishTail(harness, caughtUp, 3, true);
      const current = window();
      expect(current.retainedAssistantSiblings.size).toBe(0);
      expect(current.untrackedRetainedSiblingRows).toEqual(new Set([rowId]));
      const terminal = caughtUp.entries.length - 1;
      const terminalRow = caughtUp.entries[terminal].rowId;
      expect(
        currentWindowCanProveRow(current, current, {
          key: terminalRow,
          ordinal: terminal,
          model: { id: terminalRow },
        }),
      ).toBe(true);
      expect(
        currentWindowCanProveRow(current, current, {
          key: rowId,
          ordinal: 1,
          model: { id: rowId },
        }),
      ).toBe(false);
      expect(
        planPassiveFollowBodyRefresh(current, {
          fromOrdinal: 1,
          toOrdinal: current.rowCount,
        }),
      ).toBeNull();
      const sent = harness.rangeRequests.length;
      store
        .getState()
        .requestPassiveFollowBodyProof(1, "capacity-older-reader");
      store
        .getState()
        .requestPassiveFollowBodyProof(1, "capacity-older-reader");
      expect(harness.rangeRequests).toHaveLength(sent);
      expect(estimatedTranscriptWindowBytes(current)).toBeGreaterThan(
        estimatedTranscriptWindowBytes({
          ...current,
          untrackedRetainedSiblingRows: new Set(),
        }),
      );

      const reindexed = applyIndexChange(current, {
        epoch: 2,
        rowCount: current.rowCount,
        indexRevision: 1,
        changes: [{ type: "reindexed" }],
        activeTurnId: null,
      });
      expect(reindexed.untrackedRetainedSiblingRows.size).toBe(0);

      callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        rowCount: caughtUp.entries.length,
        indexRevision: 4,
        changes: [{ type: "reindexed" }],
      });
      expect(window().untrackedRetainedSiblingRows.has(rowId)).toBe(true);
      const shifted = [...caughtUp.entries];
      [shifted[1], shifted[2]] = [shifted[2], shifted[1]];
      publishTail(harness, caughtUp, null, true);
      deliverChunk(callbacks, 0, shifted, true);
      expect(window().skeleton[2]?.rowId).toBe(rowId);
      expect(window().untrackedRetainedSiblingRows.has(rowId)).toBe(true);
      expect(
        planPassiveFollowBodyRefresh(window(), {
          fromOrdinal: 2,
          toOrdinal: current.rowCount,
        }),
      ).toBeNull();

      const trimmed = transcript([reader, ...full.slice(1)], null);
      publishTail(harness, trimmed, null, true);
      deliverChunk(callbacks, 0, trimmed.entries, true);
      expect(window().untrackedRetainedSiblingRows.size).toBe(0);
    } finally {
      harness.handle.dispose();
    }
  });

  it.each([
    { facts: 128, retirement: "matching prefixes" },
    { facts: 129, retirement: "row removal" },
    { facts: 129, retirement: "new epoch" },
  ] as const)(
    "checks $facts retained sibling facts on one row through $retirement",
    ({ facts, retirement }) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const siblings = Array.from({ length: facts }, (_, index) => ({
          blockId: `sibling-${index}`,
          text: `Partial ${index} plus its continuation`,
        }));
        const shortText = new Map(
          siblings.map(({ blockId }, index) => [blockId, `Partial ${index}`]),
        );
        const { afterIdle, callbacks, messageId, reader, rowId, store } =
          provisionalInterviewFixture(harness, siblings);
        const full = { ...afterIdle, messageId, blocksVersion: 20 };
        const short = {
          ...full,
          blocks: full.blocks.map((block) => {
            const text = shortText.get(block.blockId);
            return block.type === "text" && text !== undefined
              ? { ...block, text, timestamp: block.timestamp - 1 }
              : block;
          }),
        };
        const window = () => store.getState().transcriptWindow;
        const installed = () => {
          const record = window().records.messages.get(messageId)?.record;
          if (record?.role !== "assistant")
            throw new Error("Expected the seated assistant");
          return record;
        };
        const provesSuffix = () =>
          measuredAssistantSuffix(store.getState(), reader.messageId, rowId)
            .proof;
        const index = (
          view: PublishedTranscript,
          indexRevision: number,
          changes: Parameters<
            ChatStreamCallbacks["onIndexChanged"]
          >[0]["changes"],
        ) =>
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: view.entries.length,
            indexRevision,
            changes,
          });
        const updateBody = (view: PublishedTranscript, revision: number) =>
          index(view, revision, [
            {
              type: "updated",
              entries: [{ ordinal: 1, entry: view.entries[1] }],
            },
          ]);

        const first = transcript([reader, short], null);
        expect(first.entries.map((entry) => entry.rowId)).toEqual([
          reader.messageId,
          rowId,
        ]);
        updateBody(first, 2);
        publishTail(harness, first, 2, true);
        expect(installed().blocks).toEqual(full.blocks);
        expect(provesSuffix()).toBe(false);

        if (retirement === "matching prefixes") {
          expect(
            window().retainedAssistantSiblings.get(messageId)?.prefixes,
          ).toHaveLength(128);
          expect(window().untrackedRetainedSiblingRows.size).toBe(0);
          const caughtUp = transcript([reader, full], null);
          updateBody(caughtUp, 3);
          publishTail(harness, caughtUp, 3, true);
          expect(window().retainedAssistantSiblings.size).toBe(0);
          expect(provesSuffix()).toBe(true);
          return;
        }

        expect(window().retainedAssistantSiblings.size).toBe(0);
        expect(window().untrackedRetainedSiblingRows).toEqual(new Set([rowId]));
        // A separate tail span leaves the assistant body eligible for eviction.
        const gap = userMessage("overflow-gap", 200);
        const terminal = userMessage("overflow-terminal", 201);
        const appended = transcript([reader, short, gap, terminal], null);
        index(appended, 3, [
          { type: "appended", entries: appended.entries.slice(2) },
        ]);
        store.getState().requestFindReadOrdinal(3);
        const messagesById = new Map(appended.lookup.messagesById);
        messagesById.delete(gap.messageId);
        answer(
          callbacks,
          { ...appended, lookup: { ...appended.lookup, messagesById } },
          latestRequest(harness),
        );
        store.getState().requestFindReadOrdinal(null);
        const cold = evictTranscriptWindowToEstimatedBudget(window(), 0, {
          visible: null,
          required: [],
          recordOverheadBytes: 0,
        });
        expect(cold.records.messages.has(messageId)).toBe(false);
        expect(cold.liveMessages).toEqual([]);
        store.setState({ transcriptWindow: cold });

        const witness = textBlock("overflow-replay", "Another indexed write");
        const stale = {
          ...short,
          blocksVersion: 21,
          blocks: [...short.blocks, witness],
        };
        const staleView = transcript([reader, stale, gap, terminal], null);
        const caughtUp = transcript(
          [
            reader,
            { ...full, blocksVersion: 22, blocks: [...full.blocks, witness] },
            gap,
            terminal,
          ],
          null,
        );
        updateBody(staleView, 4);
        const named = publishTail(harness, staleView, 4, true);
        expect(named.rowIds).toContain(rowId);
        expect(named.incompleteRowIds).toEqual([]);
        expect(window().skeletonComplete).toBe(true);
        expect(window().indexRevision).toBe(4);
        expect(window().skeleton[1]).toEqual(staleView.entries[1]);
        const indexedDigest = window().skeleton[1]?.bodyDigest;
        expect(indexedDigest).not.toBe(first.entries[1].bodyDigest);
        expect(indexedDigest).not.toBe(caughtUp.entries[1].bodyDigest);
        const wire = transcript(named.messages, null);
        expect(wire.entries[1].bodyDigest).toBe(indexedDigest);
        expect(installed()).toEqual(stale);
        expect(
          transcript([reader, installed(), gap, terminal], null).entries[1]
            .bodyDigest,
        ).toBe(indexedDigest);
        expect(window().passiveFollowBodyFences.get(1)).toBeUndefined();
        expect(provesSuffix(), "short body with the current digest").toBe(
          false,
        );

        const requests = harness.rangeRequests.length;
        const resnapshots = harness.resnapshotCount();
        const demand = () =>
          store.getState().requestPassiveFollowBodyProof(1, reader.messageId);
        demand();
        demand();
        vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        expect(harness.rangeRequests).toHaveLength(requests);
        expect(harness.resnapshotCount()).toBe(resnapshots);

        updateBody(caughtUp, 5);
        const currentTail = publishTail(harness, caughtUp, 5, true);
        expect(installed().blocks).toEqual([...full.blocks, witness]);
        expect(window().untrackedRetainedSiblingRows).toEqual(new Set([rowId]));
        expect(provesSuffix()).toBe(false);
        const caughtUpRequests = harness.rangeRequests.length;
        demand();
        expect(harness.rangeRequests).toHaveLength(caughtUpRequests);
        expect(harness.resnapshotCount()).toBe(resnapshots);

        const epoch = retirement === "new epoch" ? 2 : 1;
        const next =
          retirement === "new epoch"
            ? caughtUp
            : transcript([reader, gap, terminal], null);
        if (epoch === 1) {
          index(next, 6, [{ type: "reindexed" }]);
          publishTail(harness, next, null, true);
          deliverChunk(callbacks, 0, next.entries.slice(0, 1), false);
          expect(window().untrackedRetainedSiblingRows).toEqual(
            new Set([rowId]),
          );
          deliverChunk(callbacks, 1, next.entries.slice(1), true);
          publishTail(harness, next, 6, true);
        } else {
          const frame = windowedSnapshot({
            epoch,
            rowCount: next.entries.length,
            tailFromOrdinal: currentTail.fromOrdinal,
            tailMessages: currentTail.messages,
            accumulatedFileChangeCount: 0,
          });
          callbacks.onWindowedSnapshot({
            ...frame,
            snapshot: { ...frame.snapshot, tail: currentTail },
          });
          callbacks.onSkeletonChunk({
            kind: "skeletonChunk",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            chunk: {
              epoch,
              fromOrdinal: 0,
              entries: [...next.entries],
              isFinal: true,
            },
          });
          callbacks.onWindowedSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              tail: currentTail,
              indexRevision: 1,
            },
          });
        }
        const current = window();
        expect(current.epoch).toBe(epoch);
        expect(current.skeletonComplete).toBe(true);
        expect(current.untrackedRetainedSiblingRows.size).toBe(0);
        const row = next.entries[1].rowId;
        expect(
          currentWindowCanProveRow(current, current, {
            key: row,
            ordinal: 1,
            model: { id: row },
          }),
        ).toBe(true);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each(["named", "range"] as const)(
    "keeps a newer sibling until the corrected %s body catches up",
    (serve) => {
      const harness = createWindowedHarness();
      try {
        const continuation = "Continued answer from a newer live delta";
        const {
          afterIdle,
          blockId,
          callbacks,
          durable,
          messageId,
          older,
          reader,
          rowId,
          store,
        } = provisionalInterviewFixture(harness, continuation);
        if (durable.role !== "assistant")
          throw new Error("Expected the durable assistant");
        const opening = durable.blocks.find(
          (block) => block.blockId === blockId,
        );
        if (opening?.type !== "interview")
          throw new Error("Expected the opening interview");
        const settled = afterIdle.blocks.find(
          (block) => block.blockId === blockId,
        );
        if (settled?.type !== "interview")
          throw new Error("Expected the settled interview");
        const waiting = {
          ...afterIdle,
          messageId,
          blocksVersion: 20,
          blocks: afterIdle.blocks.map((block) => {
            if (
              block.type === "text" &&
              block.blockId === "provisional-continuation"
            )
              return {
                ...block,
                text: "Continued",
                timestamp: block.timestamp - 1,
              };
            if (block.type === "interview" && block.blockId === blockId)
              return { ...opening, blockId: "unrelated-interview" };
            return block;
          }),
        };
        const publishIndex = (body: OpenMessage, indexRevision: number) => {
          const published = transcript([reader, body], null);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: 2,
            indexRevision,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: published.entries[1] }],
              },
            ],
          });
          return published;
        };
        const first = publishIndex(waiting, 2);
        publishTail(harness, first, 2, true);
        const before = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(before.text).toEqual(["Sibling text", continuation]);
        expect(before.proof).toBe(false);
        expect(before.interviews).toEqual([
          { outcome: null, status: "streaming" },
          { outcome: "answered", status: "completed" },
        ]);
        expect(
          store
            .getState()
            .transcriptWindow.liveMessages.some(
              (message) =>
                blockOf(message, "provisional-continuation") !== undefined,
            ),
        ).toBe(false);

        const witness = "The corrected owner packet landed";
        const corrected = {
          ...waiting,
          blocksVersion: 21,
          blocks: [
            ...waiting.blocks.map((block) =>
              block.type === "interview" &&
              block.blockId === "unrelated-interview"
                ? settled
                : block,
            ),
            textBlock("owner-witness", witness),
          ],
        };
        const second = publishIndex(corrected, 3);
        answer(callbacks, first, older);
        if (serve === "range") {
          store
            .getState()
            .requestPassiveFollowBodyProof(1, "handoff-after-named");
          const admitted = latestRequest(harness);
          expect(admitted.requestId).not.toBe(older.requestId);
          expect(admitted.toOrdinal).toBe(1);
          answer(callbacks, second, admitted);
        } else {
          publishTail(harness, second, 3, true);
        }
        const seated = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(seated.text).toContain(witness);
        expect(seated.interviews).toEqual([
          { outcome: "answered", status: "completed" },
        ]);
        expect
          .soft(seated.text)
          .toEqual(["Sibling text", continuation, witness]);
        expect.soft(seated.proof).toBe(false);

        const caughtUp = {
          ...corrected,
          blocksVersion: 22,
          blocks: [...afterIdle.blocks, textBlock("owner-witness", witness)],
        };
        publishTail(harness, publishIndex(caughtUp, 4), 4, true);
        const final = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(final.text).toEqual(["Sibling text", continuation, witness]);
        expect(final.proof).toBe(true);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("waits for matching referenced image resolution before confirming a sibling prefix", () => {
    const harness = createWindowedHarness();
    try {
      const continuation = "Continued answer with ![Diagram](diagram.png)";
      const {
        afterIdle,
        callbacks,
        messageId,
        older,
        reader,
        rowId,
        store,
        view,
      } = provisionalInterviewFixture(harness, continuation);
      const short = {
        ...afterIdle,
        messageId,
        blocksVersion: 20,
        blocks: afterIdle.blocks.map((block) =>
          block.type === "text" && block.blockId === "provisional-continuation"
            ? { ...block, text: "Continued", timestamp: block.timestamp - 1 }
            : block,
        ),
      };
      const publishIndex = (body: OpenMessage, indexRevision: number) => {
        const projected = transcript([reader, body], null);
        callbacks.onIndexChanged({
          kind: "indexChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          epoch: 1,
          rowCount: 2,
          indexRevision,
          changes: [
            {
              type: "updated",
              entries: [{ ordinal: 1, entry: projected.entries[1] }],
            },
          ],
        });
        return projected;
      };
      publishTail(harness, publishIndex(short, 2), 2, true);
      expect(
        store
          .getState()
          .transcriptWindow.retainedAssistantSiblings.has(messageId),
      ).toBe(true);

      const resolution = {
        source: "./diagram.png",
        canonicalSource: "diagram.png",
        state: "resolved" as const,
        attachmentHash: "b".repeat(64),
        mediaType: "image/png" as const,
        width: null,
        height: null,
      };
      callbacks.onBlockDelta(
        createImageResolutionUpdatedFrame({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "image_resolution.updated",
            blockId: messageId,
            messageId,
            turnId: assistantTurnKey(afterIdle),
            timestamp: 200,
            entry: resolution,
          },
        }),
      );
      const olderImageBody = {
        ...short,
        blocksVersion: 19,
        blocks: afterIdle.blocks,
        imageResolutions: [{ ...resolution, attachmentHash: "a".repeat(64) }],
      };
      const olderImage = publishIndex(olderImageBody, 3);
      answer(callbacks, view, older);
      store.getState().requestFindReadOrdinal(1);
      const currentRead = latestRequest(harness);
      expect(currentRead.requestId).not.toBe(older.requestId);
      answer(callbacks, olderImage, currentRead);
      store.getState().requestFindReadOrdinal(null);
      const waiting = store.getState().transcriptWindow;
      expect(waiting.records.messages.get(messageId)?.record).toMatchObject({
        imageResolutions: [resolution],
      });
      const seated = measuredAssistantSuffix(
        store.getState(),
        reader.messageId,
        rowId,
      );
      expect(seated.text).toEqual(["Sibling text", continuation]);
      expect(seated.proof).toBe(false);
      expect(waiting.retainedAssistantSiblings.has(messageId)).toBe(true);

      const currentBody = {
        ...olderImageBody,
        blocksVersion: 21,
        imageResolutions: [resolution],
      };
      publishTail(harness, publishIndex(currentBody, 4), 4, true);
      expect(
        store.getState().transcriptWindow.retainedAssistantSiblings.size,
      ).toBe(0);
      const confirmed = measuredAssistantSuffix(
        store.getState(),
        reader.messageId,
        rowId,
      );
      expect(confirmed.text).toEqual(["Sibling text", continuation]);
      expect(confirmed.interviews).toEqual([
        { outcome: "answered", status: "completed" },
      ]);
      expect(confirmed.proof).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it.each(
    (["named", "range"] as const).flatMap((serve) =>
      [
        { source: "diagram.png", canonicalSource: null, changed: false },
        {
          source: "my%20diagram.png",
          canonicalSource: "my diagram.png",
          changed: false,
        },
        {
          source: "my%2520diagram.png",
          canonicalSource: "my diagram.png",
          changed: true,
        },
      ].map((image) => ({ serve, ...image })),
    ),
  )(
    "reconciles an image sibling in a $serve serve ($source, referenced resolution changed=$changed)",
    ({ serve, source, canonicalSource, changed }) => {
      const harness = createWindowedHarness();
      try {
        const continuation =
          "Continued answer with a diagram\n\n![Diagram](" + source + ")";
        const {
          afterIdle,
          blockId,
          callbacks,
          durable,
          messageId,
          older,
          reader,
          rowId,
          store,
        } = provisionalInterviewFixture(harness, continuation);
        if (durable.role !== "assistant")
          throw new Error("Expected the durable assistant");
        const opening = durable.blocks.find(
          (block) => block.blockId === blockId,
        );
        if (opening?.type !== "interview")
          throw new Error("Expected the opening interview");
        const short = {
          ...afterIdle,
          messageId,
          blocks: afterIdle.blocks.map((block) => {
            if (
              block.type === "text" &&
              block.blockId === "provisional-continuation"
            )
              return {
                ...block,
                text: "Continued",
                timestamp: block.timestamp - 1,
              };
            if (block.type === "interview" && block.blockId === blockId)
              return { ...opening, blockId: "unrelated-interview" };
            return block;
          }),
        };
        const publishIndex = (body: OpenMessage, indexRevision: number) => {
          const published = transcript([reader, body], null);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: 2,
            indexRevision,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: published.entries[1] }],
              },
            ],
          });
          return published;
        };
        const first = publishIndex(short, 2);
        publishTail(harness, first, 2, true);
        const before = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(before.text).toEqual(["Sibling text", continuation]);
        expect(before.proof).toBe(false);

        const image =
          canonicalSource === null
            ? null
            : {
                source: "./" + source,
                canonicalSource,
                width: 160,
                height: 90,
                state: "resolved" as const,
                attachmentHash: "a".repeat(64),
                mediaType: "image/png" as const,
              };
        if (image !== null) {
          callbacks.onBlockDelta(
            createImageResolutionUpdatedFrame({
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              event: {
                type: "image_resolution.updated",
                blockId: messageId,
                messageId,
                turnId: assistantTurnKey(afterIdle),
                timestamp: 200,
                entry: image,
              },
            }),
          );
          expect(
            store.getState().transcriptWindow.records.messages.get(messageId)
              ?.record,
          ).toMatchObject({ imageResolutions: [image] });
        }
        const unrelated = "A second image\n\n![Graph](other.png)";
        const secondBody = {
          ...short,
          imageResolutions: [
            ...(image === null
              ? []
              : [
                  {
                    ...image,
                    attachmentHash: changed
                      ? "c".repeat(64)
                      : image.attachmentHash,
                  },
                ]),
            {
              source: "other.png",
              canonicalSource: "other.png",
              width: 160,
              height: 90,
              state: "resolved" as const,
              attachmentHash: "b".repeat(64),
              mediaType: "image/png" as const,
            },
          ],
          blocks: [...short.blocks, textBlock("second-image", unrelated)],
        };
        const second = publishIndex(secondBody, 3);
        answer(callbacks, first, older);
        if (serve === "range") {
          store
            .getState()
            .requestPassiveFollowBodyProof(1, "image-after-named");
          const admitted = latestRequest(harness);
          expect(admitted.requestId).not.toBe(older.requestId);
          expect(admitted.toOrdinal).toBe(1);
          answer(callbacks, second, admitted);
        } else {
          publishTail(harness, second, 3, true);
        }
        const seated = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          rowId,
        );
        expect(
          store.getState().transcriptWindow.records.messages.get(messageId)
            ?.record,
        ).toMatchObject({ imageResolutions: secondBody.imageResolutions });
        expect(seated.text).toEqual([
          "Sibling text",
          changed ? "Continued" : continuation,
          unrelated,
        ]);
        expect(seated.interviews).toEqual([
          { outcome: null, status: "streaming" },
          { outcome: "answered", status: "completed" },
        ]);
        expect(seated.proof).toBe(false);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each([
    "range pending at turn end",
    "fresh authority before old range",
  ] as const)(
    "preserves an interview settled on the provisional live row (%s)",
    (order) => {
      const harness = createWindowedHarness();
      try {
        const {
          afterIdle,
          blockId,
          callbacks,
          messageId,
          older,
          reader,
          rowId,
          store,
          view,
        } = provisionalInterviewFixture(harness, "Continued answer");
        if (order === "fresh authority before old range") {
          const now = transcript([reader, { ...afterIdle, messageId }], null);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: 2,
            indexRevision: 2,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: now.entries[1] }],
              },
            ],
          });
          answer(callbacks, view, older);
          expect(
            store
              .getState()
              .messages.some((message) => message.messageId === messageId),
          ).toBe(false);
          const fresh = latestRequest(harness);
          expect(fresh.requestId).not.toBe(older.requestId);
          answer(callbacks, now, fresh);
        }
        answer(callbacks, view, older);
        const state = store.getState();
        const installed = blockOf(
          state.messages.find((m) => m.messageId === messageId),
          blockId,
        );
        const measured = measuredAssistantSuffix(
          state,
          reader.messageId,
          rowId,
        );
        expect({
          outcome:
            installed?.type === "interview" ? installed.outcome : undefined,
          status: installed?.status,
          proof: measured.proof,
          rendered: measured.interviews,
          text: measured.text,
        }).toEqual({
          outcome: "answered",
          text: ["Sibling text", "Continued answer"],
          status: "completed",
          proof: order === "fresh authority before old range",
          rendered: [{ outcome: "answered", status: "completed" }],
        });
      } finally {
        harness.handle.dispose();
      }
    },
  );

  const relatedImageFixture = (state: string) => {
    if (state === "unmatched with normalized unicode image")
      return {
        text: "![Output](https://example.com/図.png)",
        canonical: "https://example.com/%E5%9B%B3.png",
        source: "https://example.com/%E5%9B%B3.png",
      };
    if (state === "unmatched with related alias image")
      return {
        text: "![Output](agent-output.png)",
        canonical: "agent-output.png",
        source: "./agent-output.png",
      };
    return {
      text: "![Output](agent-output.png)",
      canonical: "agent-output.png",
      source: "agent-output.png",
    };
  };

  it.each([
    "pending",
    "current",
    "unmatched",
    "unmatched with earlier wire text",
    "unmatched with later wire text",
    "unmatched with unrelated resolved image",
    "unmatched with related resolved image",
    "unmatched with related alias image",
    "unmatched with normalized unicode image",
    "unmatched through a verified range read",
    "unmatched with earlier wire text through a verified range read",
  ] as const)(
    "preserves an interview settled on the provisional live row after a named snapshot (%s)",
    (bodyState) => {
      const harness = createWindowedHarness();
      try {
        const relatedImage = [
          "unmatched with related resolved image",
          "unmatched with related alias image",
          "unmatched with normalized unicode image",
        ].includes(bodyState);
        const {
          text: imageText,
          canonical: imageSource,
          source: wireImageSource,
        } = relatedImageFixture(bodyState);
        const continuation = relatedImage
          ? `Continued answer

${imageText}`
          : "Continued answer";
        const {
          afterIdle,
          blockId,
          callbacks,
          durable,
          messageId,
          older,
          reader,
          rowId,
          store,
        } = provisionalInterviewFixture(harness, continuation);
        if (durable.role !== "assistant")
          throw new Error("Expected the durable assistant record");
        const unmatched = bodyState.startsWith("unmatched");
        const pending = bodyState === "pending";
        const opening = durable.blocks.find(
          (block) => block.blockId === blockId,
        );
        if (opening === undefined)
          throw new Error("Expected the pending opening");
        const laterText = bodyState === "unmatched with later wire text";
        const earlierText = bodyState.startsWith(
          "unmatched with earlier wire text",
        );
        const withImage =
          bodyState === "unmatched with unrelated resolved image";
        const imageResolutionChanges = withImage || relatedImage;
        const withRange = bodyState.endsWith("through a verified range read");
        const expectedText = laterText
          ? "Continued answer from the host"
          : continuation;
        const current = {
          ...afterIdle,
          messageId,
          blocks: afterIdle.blocks.map((block) =>
            laterText &&
            block.type === "text" &&
            block.blockId === "provisional-continuation"
              ? { ...block, text: expectedText, timestamp: block.timestamp + 1 }
              : block,
          ),
        };
        const openingBody = (): typeof current => ({
          ...current,
          imageResolutions: imageResolutionChanges
            ? [
                {
                  source: wireImageSource,
                  canonicalSource: imageSource,
                  width: 160,
                  height: 90,
                  state: "resolved" as const,
                  attachmentHash: "a".repeat(64),
                  mediaType: "image/png",
                },
              ]
            : current.imageResolutions,
          blocks: [
            ...current.blocks.map((block) => {
              if (block.blockId === blockId) {
                return {
                  ...opening,
                  blockId: unmatched ? "unrelated-opening" : blockId,
                };
              }
              if (
                earlierText &&
                block.type === "text" &&
                block.blockId === "provisional-continuation"
              )
                return {
                  ...block,
                  text: "Continued",
                  timestamp: block.timestamp - 1,
                };
              return block;
            }),
            ...(withImage ? [textBlock("independent-image", imageText)] : []),
          ],
        });
        const wire = pending || unmatched ? openingBody() : current;
        const seatSnapshot = (body: OpenMessage, revision: number): void => {
          const published = transcript([reader, body], null);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: 2,
            indexRevision: revision,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: published.entries[1] }],
              },
            ],
          });
          publishTail(harness, published, revision, true);
        };
        const check = (proof: boolean): void => {
          const state = store.getState();
          const record =
            state.transcriptWindow.records.messages.get(messageId)?.record;
          expect(blockOf(record, blockId)).toMatchObject({
            outcome: "answered",
            status: "completed",
            answers: [{ values: ["PostgreSQL"] }],
          });
          expect(
            state.messages
              .filter((message) => blockOf(message, blockId) !== undefined)
              .map(({ messageId: id }) => id),
          ).toEqual([messageId]);
          expect(
            measuredAssistantSuffix(state, reader.messageId, rowId),
          ).toEqual({
            proof,
            interviews: [{ outcome: "answered", status: "completed" }],
            text: ["Sibling text", expectedText],
          });
        };
        seatSnapshot(wire, 2);
        if (unmatched) {
          const state = store.getState();
          const placed =
            state.transcriptWindow.records.messages.get(messageId)?.record;
          expect(blockOf(placed, "unrelated-opening")).toMatchObject({
            outcome: null,
            status: "streaming",
          });
          const provisional = state.transcriptWindow.liveMessages.find(
            (message) => message.messageId === afterIdle.messageId,
          );
          expect(blockOf(provisional, blockId)).toMatchObject({
            outcome: "answered",
            status: "completed",
          });
          expect(
            state.messages.filter(
              (message) => blockOf(message, blockId) !== undefined,
            ),
          ).toHaveLength(1);
          const checkImageSibling = (): void => {
            const measured = measuredAssistantSuffix(
              state,
              reader.messageId,
              rowId,
            );
            expect(measured.proof).toBe(false);
            expect(measured.interviews).toEqual([
              { outcome: null, status: "streaming" },
              { outcome: "answered", status: "completed" },
            ]);
            const text = measured.text?.join("\n") ?? "";
            expect(text).toContain(imageText);
            expect(text.match(/Sibling text/gu)).toHaveLength(1);
            if (relatedImage) {
              expect(
                blockOf(provisional, "provisional-continuation"),
              ).toMatchObject({
                text: continuation,
              });
            } else {
              expect(text.match(/Continued answer/gu)).toHaveLength(1);
            }
            expect(placed).toMatchObject({
              imageResolutions: [
                {
                  source: wireImageSource,
                  state: "resolved",
                },
              ],
            });
          };
          if (imageResolutionChanges) {
            checkImageSibling();
            seatSnapshot(
              {
                ...current,
                imageResolutions: wire.imageResolutions,
                blocks: [
                  ...current.blocks,
                  ...wire.blocks.filter(
                    ({ blockId: id }) => id === "independent-image",
                  ),
                ],
              },
              3,
            );
            const recovered = measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              rowId,
            );
            expect(recovered.proof).toBe(true);
            expect(recovered.interviews).toEqual([
              { outcome: "answered", status: "completed" },
            ]);
            expect(
              recovered.text?.join("\n").match(/Continued answer/gu),
            ).toHaveLength(1);
            return;
          }
          expect(
            measuredAssistantSuffix(state, reader.messageId, rowId),
          ).toEqual({
            proof: false,
            interviews: [
              { outcome: null, status: "streaming" },
              { outcome: "answered", status: "completed" },
            ],
            text: ["Sibling text", expectedText],
          });
          publishTail(harness, transcript([reader, wire], null), 2, true);
          expect(
            measuredAssistantSuffix(store.getState(), reader.messageId, rowId),
          ).toEqual({
            proof: false,
            interviews: [
              { outcome: null, status: "streaming" },
              { outcome: "answered", status: "completed" },
            ],
            text: ["Sibling text", expectedText],
          });
          if (withRange) {
            const witness = "The range just seated this text";
            const latest = transcript(
              [
                reader,
                {
                  ...wire,
                  blocks: [...wire.blocks, textBlock("range-witness", witness)],
                },
              ],
              null,
            );
            callbacks.onIndexChanged({
              kind: "indexChanged",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              epoch: 1,
              rowCount: 2,
              indexRevision: 3,
              changes: [
                {
                  type: "updated",
                  entries: [{ ordinal: 1, entry: latest.entries[1] }],
                },
              ],
            });
            answer(callbacks, transcript([reader, wire], null), older);
            store.getState().requestPassiveFollowBodyProof(1, "review-range");
            const admitted = latestRequest(harness);
            expect(admitted.requestId).not.toBe(older.requestId);
            expect(admitted.toOrdinal).toBe(1);
            answer(callbacks, latest, admitted);
            const measured = measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              rowId,
            );
            const text = measured.text?.join("\n") ?? "";
            expect(text).toContain(witness);
            expect.soft(measured.proof).toBe(false);
            expect.soft(text.match(/Sibling text/gu)).toHaveLength(1);
            expect.soft(text).toContain(expectedText);
            expect(measured.interviews).toEqual([
              { outcome: null, status: "streaming" },
              { outcome: "answered", status: "completed" },
            ]);
            return;
          }
          seatSnapshot(current, 3);
          check(true);
          return;
        }
        check(!pending);
        if (pending) {
          // A second pending serve still owes the same durable decision.
          publishTail(harness, transcript([reader, wire], null), 2, true);
          check(false);
          seatSnapshot(current, 3);
          check(true);
        }
      } finally {
        harness.handle.dispose();
      }
    },
  );

  const pendingDelivery: InterviewSettlement = {
    settlementId: "served-gui-settlement",
    source: "gui",
    outcome: "answered",
    answers: [
      {
        questionId: null,
        question: "Which database?",
        values: ["SQLite"],
        notes: null,
        selection: null,
      },
    ],
    draftAnswers: [],
    reason: null,
    diagnostic: null,
    delivery: {
      deliveryId: "served-delivery",
      status: "pending",
      generation: 0,
      retryable: true,
    },
    timestamp: 7,
  };

  function settledInterviewBlock(
    base: InterviewBlock,
    change: InterviewSettlement,
  ): InterviewBlock {
    return { ...base, ...applyInterviewSettlement(base, change).patch };
  }

  function publishInterviewSettlement(
    cb: ChatStreamCallbacks,
    change: InterviewSettlement,
  ) {
    const base = {
      hasBinaryPayload: false as const,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      blockId: waitingInterview.blockId,
      settlementId: change.settlementId,
      settlementSource: change.source,
      delivery: change.delivery,
      resolvedAt: change.timestamp,
    };
    if (change.outcome === "answered") {
      cb.onInterviewAnswered({
        ...base,
        kind: "interviewAnswered",
        answers: change.answers,
      });
      return;
    }
    cb.onInterviewErrored({
      ...base,
      kind: "interviewErrored",
      outcome: change.outcome,
      draftAnswers: change.draftAnswers,
      reason: change.reason ?? "Interview unavailable",
    });
  }

  function prepareInterviewReply(
    harness: WindowedHarness,
    version: number | undefined,
  ) {
    const store = harness.handle.store;
    const cb = harness.callbacks();
    const reader = userMessage("served-reader", 1);
    const steer = userMessage("served-steer", 3);
    const assistantId = "served-assistant";
    const turnId = "served-turn";
    const view = (
      text: string,
      interview: InterviewBlock,
      blocksVersion: number | undefined,
    ) => {
      const record = assistantWithBlocks(assistantId, 2, turnId, [
        textBlock("served-prefix", "Same prefix"),
        steerBlock(steer.messageId, 3),
        {
          ...textBlock("served-after-steer", text),
          timestamp: 4,
          status: "streaming",
        },
        interview,
      ]);
      if (record.role !== "assistant") throw new Error("expected assistant");
      return transcript(
        [
          reader,
          blocksVersion === undefined ? record : { ...record, blocksVersion },
          steer,
        ],
        null,
      );
    };
    const indexed = view("Indexed text", waitingInterview, version);
    openConfirmedTranscript(
      harness,
      view("Earlier text", waitingInterview, version),
    );
    return {
      cb,
      store,
      reader,
      steer,
      turnId,
      indexed,
      view,
      start: (active: boolean) => {
        if (active) raiseActiveTurn(cb, turnId);
        publishTail(harness, indexed, null, true);
        deliverChunk(cb, 0, indexed.entries, true);
        expect(indexed.entries).toHaveLength(4);
        expect(
          store.getState().transcriptWindow.passiveFollowBodyFences.get(3),
        ).toBe(indexed.entries[3].rowId);
      },
      installed: () =>
        blockOf(
          store
            .getState()
            .messages.find((message) => message.messageId === assistantId),
          waitingInterview.blockId,
        ),
      proof: () => {
        const window = store.getState().transcriptWindow;
        const rowId = indexed.entries[3].rowId;
        return currentWindowCanProveRow(window, window, {
          key: rowId,
          ordinal: 3,
          model: { id: rowId },
        });
      },
      ask: () =>
        store.getState().requestPassiveFollowBodyProof(3, reader.messageId),
    };
  }

  const deliveredAnswer = {
    deliveryId: "served-delivery",
    status: "delivered",
    generation: 0,
    retryable: false,
  } as const;

  it.each([
    "current version only",
    "comparable versions",
    "canonical GUI answer",
  ] as const)("late served authority after idle (%s)", (scenario) => {
    const harness = createWindowedHarness();
    try {
      const initialVersion = scenario === "comparable versions" ? 4 : undefined;
      const fixture = prepareInterviewReply(harness, initialVersion);
      fixture.start(true);
      const count = harness.rangeRequests.length;
      fixture.ask();
      const original = latestRequest(harness);
      expect(harness.rangeRequests).toHaveLength(count + 1);
      expect(original).toMatchObject({ fromOrdinal: 3, toOrdinal: 3 });
      const observed: InterviewSettlement =
        scenario === "canonical GUI answer"
          ? {
              ...pendingDelivery,
              settlementId: "served-runtime-failure",
              source: "runtime",
              outcome: "failed",
              reason: "Runtime stopped",
              answers: [],
              delivery: null,
            }
          : pendingDelivery;
      fixture.cb.onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: {
          type: "text.delta",
          blockId: "served-after-steer",
          timestamp: 6,
          delta: " with live text",
        },
      });
      completeActiveTurn(fixture.cb);
      expect(fixture.store.getState().activeTurn).toBeNull();
      publishInterviewSettlement(fixture.cb, observed);
      expect(fixture.installed()).toMatchObject({
        outcome: observed.outcome,
        delivery: observed.delivery,
      });
      const persisted = settledInterviewBlock(
        settledInterviewBlock(waitingInterview, observed),
        {
          ...pendingDelivery,
          delivery: deliveredAnswer,
          timestamp: 8,
        },
      );
      const servedVersion = scenario === "comparable versions" ? 9 : 5;
      if (scenario === "comparable versions") {
        const held = fixture.store
          .getState()
          .messages.find((message) => message.messageId === "served-assistant");
        expect(held?.role === "assistant" && held.blocksVersion).toBeLessThan(
          servedVersion,
        );
      }
      const wire = fixture.view(
        "Indexed text with live text",
        persisted,
        servedVersion,
      );
      const served = answer(fixture.cb, wire, original);
      expect(served.rowIds).toEqual([fixture.indexed.entries[3].rowId]);
      expect(served.incompleteRowIds).toEqual([]);
      expect(
        blockOf(
          served.messages.find(({ role }) => role === "assistant"),
          waitingInterview.blockId,
        ),
      ).toMatchObject({ outcome: "answered", delivery: deliveredAnswer });
      expect(fixture.installed()).toMatchObject({
        outcome: "answered",
        settlement: { settlementId: pendingDelivery.settlementId },
        delivery: deliveredAnswer,
      });
      const selected = fixture.store
        .getState()
        .messages.find(({ messageId }) => messageId === "served-assistant");
      expect(blockOf(selected, "served-after-steer")).toMatchObject({
        text:
          scenario === "comparable versions"
            ? "Indexed text with live text"
            : "Earlier text with live text",
      });
      expect(fixture.proof()).toBe(scenario === "comparable versions");
    } finally {
      harness.handle.dispose();
    }
  });

  it.each([
    "original first",
    "current first",
    "current first with both versions",
  ] as const)("two real served interview bodies (%s)", (order) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const harness = createWindowedHarness();
    try {
      const fixture = prepareInterviewReply(harness, undefined);
      fixture.start(false);
      expect(fixture.store.getState().activeTurn).toBeNull();
      const count = harness.rangeRequests.length;
      fixture.ask();
      const older = latestRequest(harness);
      expect(harness.rangeRequests).toHaveLength(count + 1);
      publishInterviewSettlement(fixture.cb, pendingDelivery);
      expect(fixture.installed()).toMatchObject({
        delivery: pendingDelivery.delivery,
      });
      const earliest = settledInterviewBlock(waitingInterview, pendingDelivery);
      const latest = settledInterviewBlock(earliest, {
        ...pendingDelivery,
        delivery: deliveredAnswer,
        timestamp: 8,
      });
      const oldWire = fixture.view(
        "Indexed text",
        earliest,
        order === "current first with both versions" ? 4 : undefined,
      );
      const currentWire = fixture.view("Indexed text", latest, 5);
      vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
      fixture.ask();
      const newer = latestRequest(harness);
      expect(harness.rangeRequests).toHaveLength(count + 2);
      expect(newer).toMatchObject({
        fromOrdinal: older.fromOrdinal,
        toOrdinal: older.toOrdinal,
      });
      expect(newer.requestId).not.toBe(older.requestId);
      const deliver = (
        source: PublishedTranscript,
        request: ChatLoadRangeRequest,
      ) => {
        const served = answer(fixture.cb, source, request);
        expect(served.rowIds).toEqual([fixture.indexed.entries[3].rowId]);
        expect(served.incompleteRowIds).toEqual([]);
      };
      if (order === "original first") {
        deliver(oldWire, older);
        expect(fixture.installed()).toMatchObject({
          delivery: pendingDelivery.delivery,
        });
        deliver(currentWire, newer);
      } else {
        deliver(currentWire, newer);
        expect(fixture.installed()).toMatchObject({
          delivery: deliveredAnswer,
        });
        expect(fixture.proof()).toBe(true);
        deliver(oldWire, older);
      }
      expect(fixture.proof()).toBe(true);
      expect(fixture.installed()).toMatchObject({ delivery: deliveredAnswer });
      expect(harness.rangeRequests).toHaveLength(count + 2);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it.each(["overtaken", "current"] as const)(
    "idle lifecycle passive reply (%s)",
    (replyBody) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const fixture = prepareInterviewReply(harness, undefined);
        fixture.start(false);
        const count = harness.rangeRequests.length;
        expect(fixture.store.getState().activeTurn).toBeNull();
        expect(
          planTranscriptHydration(
            fixture.store.getState().transcriptWindow,
            null,
            [],
          ),
        ).toBeNull();
        fixture.ask();
        const original = latestRequest(harness);
        expect(harness.rangeRequests).toHaveLength(count + 1);
        publishInterviewSettlement(fixture.cb, pendingDelivery);
        const current = fixture.view(
          "Indexed text",
          settledInterviewBlock(waitingInterview, pendingDelivery),
          5,
        );
        const served = answer(
          fixture.cb,
          replyBody === "current" ? current : fixture.indexed,
          original,
        );
        expect(served.rowIds).toEqual([fixture.indexed.entries[3].rowId]);
        expect(served.incompleteRowIds).toEqual([]);
        expect(fixture.installed()).toMatchObject({ outcome: "answered" });
        expect(fixture.proof()).toBe(replyBody === "current");
        vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        if (replyBody === "current") {
          expect(harness.rangeRequests).toHaveLength(count + 1);
          return;
        }
        expect(harness.rangeRequests).toHaveLength(count + 2);
        const replacement = latestRequest(harness);
        expect(replacement.requestId).not.toBe(original.requestId);
        expect(replacement).toMatchObject({ fromOrdinal: 3, toOrdinal: 3 });
        answer(fixture.cb, current, replacement);
        expect(fixture.installed()).toMatchObject({ outcome: "answered" });
        expect(fixture.proof()).toBe(true);
        vi.advanceTimersByTime(4 * HYDRATION_REQUEST_TIMEOUT_MS);
        expect(harness.rangeRequests).toHaveLength(count + 2);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each(["pending", "runtime resolved"] as const)(
    "replay GUI settlement into a higher-version reply (%s)",
    (wireOutcome) => {
      const harness = createWindowedHarness();
      try {
        const fixture = prepareInterviewReply(harness, 4);
        fixture.start(false);
        const count = harness.rangeRequests.length;
        fixture.ask();
        const original = latestRequest(harness);
        expect(harness.rangeRequests).toHaveLength(count + 1);
        const runtime: InterviewSettlement = {
          ...pendingDelivery,
          settlementId: "served-runtime-settlement",
          source: "runtime",
          outcome: "answered",
          answers: [
            {
              questionId: null,
              question: "Which database?",
              values: ["PostgreSQL"],
              notes: null,
              selection: null,
            },
          ],
          delivery: null,
          timestamp: 6,
        };
        const oldBlock =
          wireOutcome === "pending"
            ? waitingInterview
            : settledInterviewBlock(waitingInterview, runtime);
        const expected = settledInterviewBlock(oldBlock, pendingDelivery);
        expect(expected).toMatchObject({
          answers: pendingDelivery.answers,
          delivery: pendingDelivery.delivery,
        });
        publishInterviewSettlement(fixture.cb, pendingDelivery);
        expect(fixture.installed()).toMatchObject({
          answers: pendingDelivery.answers,
          delivery: pendingDelivery.delivery,
        });
        const wire = fixture.view(
          "Indexed text with a later sibling",
          oldBlock,
          5,
        );
        const served = answer(fixture.cb, wire, original);
        expect(served.rowIds).toEqual([fixture.indexed.entries[3].rowId]);
        expect(served.incompleteRowIds).toEqual([]);
        expect(
          served.messages.find(({ role }) => role === "assistant"),
        ).toMatchObject({ blocksVersion: 5 });
        const selected = fixture.store
          .getState()
          .messages.find(({ messageId }) => messageId === "served-assistant");
        expect(blockOf(selected, "served-after-steer")).toMatchObject({
          text: "Indexed text with a later sibling",
        });
        expect({
          installed: fixture.installed(),
          proof: fixture.proof(),
        }).toMatchObject({
          installed: {
            outcome: "answered",
            answers: pendingDelivery.answers,
            settlement: { settlementId: pendingDelivery.settlementId },
            delivery: pendingDelivery.delivery,
          },
          proof: false,
        });
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("replay stays with the record that owns the exact settlement", () => {
    const harness = createWindowedHarness();
    try {
      const cb = harness.callbacks();
      const store = harness.handle.store;
      const reader = userMessage("owner-reader", 1);
      const steer = userMessage("owner-steer", 3);
      const ownerPending = settledInterviewBlock(
        waitingInterview,
        pendingDelivery,
      );
      const pendingTwin = {
        ...waitingInterview,
        timestamp: 8,
        questions: waitingInterview.questions.map((question) => ({
          ...question,
          question: "Which server?",
        })),
      };
      const view = (text: string) =>
        transcript(
          [
            reader,
            assistantWithBlocks("exact-owner", 2, "shared-owner-turn", [
              ownerPending,
              steerBlock(steer.messageId, 3),
            ]),
            steer,
            assistantWithBlocks("pending-twin", 4, "shared-owner-turn", [
              { ...textBlock("owner-later-text", text), timestamp: 6 },
              pendingTwin,
            ]),
          ],
          null,
        );
      const earlier = view("Earlier body");
      const indexed = view("Indexed body");
      openConfirmedTranscript(harness, earlier);
      publishTail(harness, indexed, null, true);
      deliverChunk(cb, 0, indexed.entries, true);
      expect(indexed.entries).toHaveLength(4);
      expect(
        store.getState().transcriptWindow.passiveFollowBodyFences.get(3),
      ).toBe(indexed.entries[3].rowId);
      const before = harness.rangeRequests.length;
      store.getState().requestPassiveFollowBodyProof(3, reader.messageId);
      const original = latestRequest(harness);
      expect(harness.rangeRequests).toHaveLength(before + 1);
      expect(original).toMatchObject({ fromOrdinal: 3, toOrdinal: 3 });
      const installed = (id: string) =>
        blockOf(
          store.getState().messages.find(({ messageId }) => messageId === id),
          waitingInterview.blockId,
        );
      publishInterviewSettlement(cb, {
        ...pendingDelivery,
        delivery: deliveredAnswer,
      });
      expect(installed("exact-owner")).toMatchObject({
        delivery: deliveredAnswer,
      });
      expect(installed("pending-twin")).toEqual(pendingTwin);
      const served = answer(cb, indexed, original);
      expect(served.rowIds).toEqual([indexed.entries[3].rowId]);
      expect(served.incompleteRowIds).toEqual([]);
      expect(
        served.messages
          .filter(({ role }) => role === "assistant")
          .map(({ messageId }) => messageId),
      ).toEqual(["exact-owner", "pending-twin"]);
      expect(installed("pending-twin")).toEqual(pendingTwin);
      expect(installed("exact-owner")).toMatchObject({
        delivery: deliveredAnswer,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it.each([
    { source: "gui", order: "requested during turn" },
    { source: "gui", order: "requested after idle" },
    { source: "runtime", order: "requested during turn" },
  ] as const)(
    "keeps the provisional answer when an older $source interview shares the opening ($order)",
    ({ source, order }) => {
      const harness = createWindowedHarness();
      try {
        const callbacks = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("repeat-reader", 1);
        const turnId = "repeat-turn";
        openConfirmedTranscript(harness, transcript([reader], null));
        raiseActiveTurn(callbacks, turnId);
        const first = settledInterviewBlock(waitingInterview, {
          ...pendingDelivery,
          settlementId: "earlier-accepted",
          source,
          answers: pendingDelivery.answers.map((answer) => ({
            ...answer,
            values: ["SQLite"],
          })),
          delivery: null,
          timestamp: 5,
        });
        const previous = assistantWithBlocks("earlier-durable", 2, turnId, [
          first,
        ]);
        const prior = transcript([reader, previous], null);
        const requestEarlierBody = () => {
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: 2,
            indexRevision: 1,
            changes: [{ type: "appended", entries: [prior.entries[1]] }],
          });
          const request = latestRequest(harness);
          expect(request).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
          return request;
        };
        const pending =
          order === "requested during turn" ? requestEarlierBody() : null;
        expect(
          store.getState().messages.some(({ role }) => role === "assistant"),
        ).toBe(false);
        callbacks.onBlockDelta({
          kind: "blockDelta",
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          hasBinaryPayload: false,
          event: {
            type: "interview.requested",
            blockId: first.blockId,
            timestamp: 7,
            toolName: "AskUserQuestion",
            questions: first.questions,
          },
        });
        callbacks.onInterviewRequested({
          kind: "interviewRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          blockId: first.blockId,
          requestedAt: 7,
        });
        publishInterviewSettlement(callbacks, {
          ...pendingDelivery,
          settlementId: "latest-accepted",
          answers: pendingDelivery.answers.map((answer) => ({
            ...answer,
            values: ["PostgreSQL"],
          })),
          delivery: null,
          timestamp: 8,
        });
        completeActiveTurn(callbacks);
        const provisional = store
          .getState()
          .messages.find(({ role }) => role === "assistant");
        expect(blockOf(provisional, first.blockId)).toMatchObject({
          answers: [{ values: ["PostgreSQL"] }],
          settlement: { settlementId: "latest-accepted" },
        });
        const raw = answer(callbacks, prior, pending ?? requestEarlierBody());
        expect(raw.messages).toEqual([previous]);
        expect(raw.incompleteRowIds).toEqual([]);
        const observed = store
          .getState()
          .messages.flatMap((message) =>
            message.role === "assistant" ? message.blocks : [],
          )
          .filter((block) => block.type === "interview");
        const measured = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          prior.entries[1].rowId,
        );
        const latest = {
          settlementId: "latest-accepted",
          values: ["PostgreSQL"],
        };
        expect({
          proof: measured.proof,
          answers: observed.map(({ settlement, answers }) => ({
            settlementId: settlement?.settlementId,
            values: answers.flatMap(({ values }) => values),
          })),
        }).toEqual({
          proof: false,
          answers:
            source === "runtime"
              ? [latest]
              : [
                  { settlementId: "earlier-accepted", values: ["SQLite"] },
                  latest,
                ],
        });
        const currentBlock = blockOf(provisional, first.blockId);
        if (currentBlock?.type !== "interview")
          throw new Error("Missing provisional interview");
        const durable =
          source === "gui"
            ? [
                previous,
                assistantWithBlocks("current-durable", 6, turnId, [
                  currentBlock,
                ]),
              ]
            : [
                assistantWithBlocks(previous.messageId, 2, turnId, [
                  currentBlock,
                ]),
              ];
        const current = transcript([reader, ...durable], null);
        expect(current.entries).toHaveLength(2);
        deliverUpdate(callbacks, current.entries.length, 1, current.entries[1]);
        store.getState().requestPassiveFollowBodyProof(0, reader.messageId);
        expect(
          answer(callbacks, current, latestRequest(harness)).messages,
        ).toEqual(durable);
        const installed = store
          .getState()
          .messages.filter(({ role }) => role === "assistant");
        expect(installed).toEqual(durable);
        expect(
          measuredAssistantSuffix(
            store.getState(),
            reader.messageId,
            current.entries[1].rowId,
          ),
        ).toMatchObject({
          proof: true,
          interviews: durable.map(() => ({
            outcome: "answered",
            status: "completed",
          })),
        });
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each(["older last", "older last, versioned", "older first"] as const)(
    "keeps repaired runtime answers under their original settlement (%s)",
    (order) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const versioned = order === "older last, versioned";
        const fixture = prepareInterviewReply(
          harness,
          versioned ? 3 : undefined,
        );
        fixture.start(false);
        const count = harness.rangeRequests.length;
        fixture.ask();
        const original = latestRequest(harness);
        const first = {
          type: "interview.resolved" as const,
          timestamp: 6,
          blockId: waitingInterview.blockId,
          answers: [],
        };
        const firstRuntime = accumulateTurnContent(
          { blocks: [waitingInterview], blocksVersion: 3 },
          first,
        );
        const filled = accumulateTurnContent(firstRuntime, {
          ...first,
          timestamp: 7,
          answers: pendingDelivery.answers,
        });
        const emptyBlock = firstRuntime.blocks[0];
        const filledBlock = filled.blocks[0];
        if (
          emptyBlock.type !== "interview" ||
          filledBlock.type !== "interview" ||
          emptyBlock.settlement === null
        )
          throw new Error("Expected runtime interview facts");
        expect(emptyBlock).toMatchObject({ outcome: "answered", answers: [] });
        expect(filledBlock).toMatchObject({
          settlement: emptyBlock.settlement,
          answers: pendingDelivery.answers,
        });
        publishInterviewSettlement(fixture.cb, {
          ...pendingDelivery,
          timestamp: first.timestamp,
          settlementId: emptyBlock.settlement.settlementId,
          source: "runtime",
          delivery: null,
          answers: [],
        });
        expect(fixture.installed()).toEqual(emptyBlock);
        const older = fixture.view(
          "Indexed text",
          emptyBlock,
          versioned ? firstRuntime.blocksVersion : undefined,
        );
        const current = fixture.view(
          "Indexed text",
          filledBlock,
          versioned ? filled.blocksVersion : undefined,
        );
        vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
        fixture.ask();
        const replacement = latestRequest(harness);
        expect(harness.rangeRequests).toHaveLength(count + 2);
        expect(replacement.requestId).not.toBe(original.requestId);
        expect([original, replacement]).toMatchObject([
          { fromOrdinal: 3, toOrdinal: 3 },
          { fromOrdinal: 3, toOrdinal: 3 },
        ]);
        const deliver = (
          wire: PublishedTranscript,
          request: ChatLoadRangeRequest,
        ) => {
          const served = answer(fixture.cb, wire, request);
          expect(served.rowIds).toEqual([fixture.indexed.entries[3].rowId]);
          expect(served.incompleteRowIds).toEqual([]);
        };
        if (order === "older first") deliver(older, original);
        deliver(current, replacement);
        expect({ block: fixture.installed(), proof: fixture.proof() }).toEqual({
          block: filledBlock,
          proof: true,
        });
        if (order !== "older first") deliver(older, original);
        const measured = measuredAssistantSuffix(
          fixture.store.getState(),
          fixture.reader.messageId,
          fixture.indexed.entries[3].rowId,
        );
        expect({ block: fixture.installed(), ...measured }).toEqual({
          block: filledBlock,
          interviews: [{ outcome: "answered", status: "completed" }],
          text: ["Indexed text"],
          proof: true,
        });
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each([
    {
      name: "first overtaken",
      before: [],
      during: [1],
      end: 2,
      replies: [[1, 1]],
      twice: false,
    },
    {
      name: "second overtaken",
      before: [],
      during: [2],
      end: 2,
      replies: [[2, 2]],
      twice: false,
    },
    {
      name: "second overtaken twice",
      before: [],
      during: [2],
      end: 2,
      replies: [[2, 2]],
      twice: true,
    },
    {
      name: "both overtaken, then second overtaken again",
      before: [],
      during: [1, 2],
      end: 2,
      replies: [[1, 2]],
      twice: true,
    },
    {
      name: "both current",
      before: [],
      during: [2],
      end: 2,
      replies: [],
      twice: false,
    },
    {
      name: "later overtaken behind pre-settled first",
      before: [1],
      during: [2],
      end: 2,
      replies: [[2, 2]],
      twice: false,
    },
    {
      name: "second retry is lost behind a spent first row",
      before: [1],
      during: [2, 3],
      end: 3,
      replies: [[3, 3]],
      twice: false,
      lost: true,
    },
    {
      name: "final retry is lost after a required find displaces its wait",
      before: [1],
      during: [2, 3],
      end: 3,
      replies: [[3, 3]],
      twice: false,
      lost: true,
      displace: "find reply",
    },
    {
      name: "final retry is lost after a find is cancelled",
      before: [1],
      during: [2, 3],
      end: 3,
      replies: [[3, 3]],
      twice: false,
      lost: true,
      displace: "cancel",
    },
    {
      name: "late original while the resumed replacement owns the wait",
      before: [1],
      during: [2, 3],
      end: 3,
      replies: [[3, 3]],
      twice: false,
      lost: true,
      displace: "find reply",
      lateBeforeNext: true,
    },
    {
      name: "a second lost continuation releases a fourth row",
      before: [1],
      during: [2, 3, 4],
      end: 4,
      replies: [[4, 4]],
      twice: false,
      lost: true,
      displace: "cancel",
      chainLoss: true,
    },
    {
      name: "two later retries behind pre-settled first",
      before: [1],
      during: [2, 3],
      end: 3,
      replies: [
        [2, 2],
        [3, 3],
      ],
      twice: false,
    },
  ])(
    "retries the affected row of a passive idle range ($name)",
    ({
      before,
      during,
      end,
      replies,
      twice,
      lost,
      displace,
      lateBeforeNext,
      chainLoss,
    }) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("passive-idle-reader", 1);
        const findPrefix: OpenMessage | null =
          displace === undefined
            ? null
            : {
                role: "user",
                messageId: "older-find-record",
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
                            text: "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
                          },
                        ],
                      },
                    ],
                  },
                  browserAnnotations: [],
                },
                timestamp: 0,
                sessionAnchor: null,
              };
        const shift = findPrefix === null ? 0 : 1;
        const wireOrdinal = (ordinal: number) => ordinal + shift;
        const ordinals = Array.from({ length: end }, (_, index) => index + 1);
        const targets = [...before, ...during];
        const target = during[during.length - 1];
        const waiting = (ordinal: number) => ({
          ...waitingInterview,
          blockId: "passive-idle-interview-" + ordinal,
        });
        const settled = settledInterviewBlock(waiting(target), pendingDelivery);
        const publish = (ordinal: number, change: InterviewSettlement) =>
          cb.onInterviewAnswered({
            kind: "interviewAnswered",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            blockId: waiting(ordinal).blockId,
            answers: change.answers,
            settlementId: change.settlementId,
            settlementSource: change.source,
            delivery: change.delivery,
            resolvedAt: change.timestamp,
          });
        const blocksFor = (
          ordinal: number,
          prefix: string,
          lifecycle: InterviewSettlement | null,
        ) => {
          const text = textBlock(
            "passive-idle-text-" + ordinal,
            prefix + ordinal,
          );
          if (!targets.includes(ordinal)) return [text];
          const opening = waiting(ordinal);
          return [
            text,
            lifecycle === null
              ? opening
              : settledInterviewBlock(opening, lifecycle),
          ];
        };
        const view = (prefix: string, lifecycle: InterviewSettlement | null) =>
          transcript(
            [
              ...(findPrefix === null ? [] : [findPrefix]),
              reader,
              ...ordinals.map((ordinal) =>
                assistantWithBlocks(
                  "passive-idle-assistant-" + ordinal,
                  ordinal + 1,
                  "passive-idle-turn-" + ordinal,
                  blocksFor(ordinal, prefix, lifecycle),
                ),
              ),
            ],
            null,
          );
        const earlier = view("Earlier ", null);
        const confirmInitialReader = () => {
          if (findPrefix === null) {
            openConfirmedTranscript(harness, earlier);
          } else {
            publishTail(harness, earlier, null, true);
            deliverChunk(cb, 0, earlier.entries, true);
            for (let pass = 0; pass < earlier.entries.length; pass += 1) {
              if (
                store.getState().transcriptWindow.passiveFollowBodyFences
                  .size === 0
              )
                break;
              store
                .getState()
                .requestPassiveFollowBodyProof(shift, reader.messageId);
              answer(cb, earlier, latestRequest(harness));
            }
            expect(
              store.getState().transcriptWindow.passiveFollowBodyFences.size,
            ).toBe(0);
            expect(
              store
                .getState()
                .transcriptWindow.records.messages.has(findPrefix.messageId),
            ).toBe(false);
          }
        };
        confirmInitialReader();
        const indexed = view("Indexed ", null);
        publishTail(harness, indexed, null, true);
        deliverChunk(cb, 0, indexed.entries, true);
        const windowAt = () => store.getState().transcriptWindow;
        const rowId = indexed.entries[wireOrdinal(target)].rowId;
        const fences = () =>
          [...windowAt().passiveFollowBodyFences.keys()]
            .map((ordinal) => ordinal - shift)
            .sort();
        const proof = () =>
          currentWindowCanProveRow(windowAt(), windowAt(), {
            key: rowId,
            ordinal: wireOrdinal(target),
            model: { id: rowId },
          });
        expect(fences()).toEqual(ordinals);
        expect(store.getState().activeTurn).toBeNull();
        expect(planTranscriptHydration(windowAt(), null, [])).toBeNull();
        for (const ordinal of before) publish(ordinal, pendingDelivery);
        const count = harness.rangeRequests.length;
        store
          .getState()
          .requestPassiveFollowBodyProof(wireOrdinal(1), reader.messageId);
        const original = latestRequest(harness);
        expect(harness.rangeRequests).toHaveLength(count + 1);
        expect(original).toMatchObject({
          fromOrdinal: wireOrdinal(1),
          toOrdinal: wireOrdinal(end),
        });
        for (const ordinal of during) publish(ordinal, pendingDelivery);
        const installed = () =>
          blockOf(
            store
              .getState()
              .messages.find(
                ({ messageId }) =>
                  messageId === "passive-idle-assistant-" + target,
              ),
            waiting(target).blockId,
          );
        const fresh = view("Indexed ", pendingDelivery);
        const served = answer(
          cb,
          replies.length === 0 ? fresh : indexed,
          original,
        );
        expect(served.rowIds).toEqual(
          indexed.entries.slice(wireOrdinal(1)).map(({ rowId }) => rowId),
        );
        expect(served.incompleteRowIds).toEqual([]);
        expect(installed()).toEqual(settled);
        expect(fences()).toEqual(replies.length === 0 ? [] : targets);
        expect(planTranscriptHydration(windowAt(), null, [])).toBeNull();
        const lostRetry =
          lost === true ? harness.rangeRequests[count + 1] : undefined;
        const displaceRetryWithFind = () => {
          if (findPrefix !== null) {
            expect(windowAt().records.messages.has(findPrefix.messageId)).toBe(
              false,
            );
            store.getState().requestFindReadOrdinal(0);
            const find = latestRequest(harness);
            expect(find).toMatchObject({ fromOrdinal: 0, toOrdinal: 0 });
            expect(find.requestId).not.toBe(lostRetry?.requestId);
            if (displace === "find reply") {
              expect(answer(cb, indexed, find).incompleteRowIds).toEqual([]);
              expect(
                windowAt().records.messages.has(findPrefix.messageId),
              ).toBe(true);
            }
            const beforeRelease = windowAt();
            store.getState().requestFindReadOrdinal(null);
            expect(windowAt()).toBe(beforeRelease);
            expect(planTranscriptHydration(windowAt(), null, [])).toBeNull();
            expect(fences()).toEqual(targets);
          }
        };
        const waitForContinuation = () => {
          if (lost === true) {
            expect(lostRetry).toMatchObject({
              fromOrdinal: wireOrdinal(2),
              toOrdinal: wireOrdinal(2),
            });
            displaceRetryWithFind();
            if (displace === undefined) {
              vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS - 1);
              expect(harness.rangeRequests).toHaveLength(count + 2 + shift);
              vi.advanceTimersByTime(1);
            } else if (lateBeforeNext === true) {
              const next = harness.rangeRequests[count + 3];
              expect(next).toMatchObject({
                fromOrdinal: wireOrdinal(3),
                toOrdinal: wireOrdinal(3),
              });
              if (lostRetry === undefined)
                throw new Error("Expected a displaced reply");
              const sent = harness.rangeRequests.length;
              answer(cb, fresh, lostRetry);
              const seated = windowAt();
              answer(cb, fresh, lostRetry);
              expect(windowAt()).toBe(seated);
              store
                .getState()
                .requestPassiveFollowBodyProof(
                  wireOrdinal(1),
                  reader.messageId,
                );
              expect(harness.rangeRequests).toHaveLength(sent);
              expect(fences()).toEqual([1, 3]);
            } else if (chainLoss === true) {
              const next = harness.rangeRequests[count + 3];
              expect(next).toMatchObject({
                fromOrdinal: wireOrdinal(3),
                toOrdinal: wireOrdinal(3),
              });
              vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS - 1);
              expect(harness.rangeRequests).toHaveLength(count + 4);
              vi.advanceTimersByTime(1);
              expect(planTranscriptHydration(windowAt(), null, [])).toBeNull();
            } else {
              vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
            }
          } else {
            vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          }
        };
        waitForContinuation();
        const delivery = {
          ...pendingDelivery,
          delivery: deliveredAnswer,
          timestamp: 8,
        };
        for (const [offset, [fromOrdinal, toOrdinal]] of replies.entries()) {
          const retry =
            harness.rangeRequests[
              count +
                1 +
                Number(lost === true) +
                shift +
                Number(chainLoss === true) +
                offset
            ];
          expect(retry).toMatchObject({
            fromOrdinal: wireOrdinal(fromOrdinal),
            toOrdinal: wireOrdinal(toOrdinal),
          });
          expect(retry.requestId).not.toBe(original.requestId);
          if (twice) publish(target, delivery);
          answer(cb, fresh, retry);
        }
        expect(installed()).toEqual(
          twice ? settledInterviewBlock(settled, delivery) : settled,
        );
        if (lostRetry !== undefined && lateBeforeNext !== true) {
          expect(fences()).toEqual(chainLoss === true ? [1, 2, 3] : [1, 2]);
          expect(planTranscriptHydration(windowAt(), null, [])).toBeNull();
          answer(cb, fresh, lostRetry);
          expect(fences()).toEqual(chainLoss === true ? [1, 3] : [1]);
        }
        expect(proof()).toBe(!twice);
        expect(
          measuredAssistantSuffix(store.getState(), reader.messageId, rowId)
            .proof,
        ).toBe(!twice && before.length === 0);
        vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        expect(harness.rangeRequests).toHaveLength(
          count +
            1 +
            replies.length +
            Number(lost === true) +
            shift +
            Number(chainLoss === true),
        );
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it("keeps two settlements separate when a durable record repeats a block id", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createWindowedHarness();
    try {
      const cb = harness.callbacks();
      const store = harness.handle.store;
      const reader = userMessage("reuse-question-reader", 1);
      const owner = "reuse-question-record";
      const turn = "reuse-question-turn";
      const otherQuestion = {
        ...waitingInterview.questions[0],
        question: "Which migration?",
      };
      const otherInterview: InterviewBlock = {
        ...waitingInterview,
        questions: [...waitingInterview.questions, otherQuestion],
        timestamp: 8,
      };
      const firstResolution = settledInterviewBlock(waitingInterview, {
        ...pendingDelivery,
        settlementId: "first-runtime-settlement",
        source: "runtime",
        delivery: null,
      });
      const secondAnswer: InterviewSettlement = {
        ...pendingDelivery,
        timestamp: 9,
        answers: [
          { ...pendingDelivery.answers[0], values: ["Postgres"] },
          {
            ...pendingDelivery.answers[0],
            question: otherQuestion.question,
            values: ["Alembic"],
          },
        ],
      };
      const view = (text: string, blocks: readonly InterviewBlock[]) =>
        transcript(
          [
            reader,
            openAssistantMessageSchema.parse(
              assistantWithBlocks(owner, 2, turn, [
                textBlock("reuse-sibling", text),
                ...blocks,
              ]),
            ),
          ],
          null,
        );
      const stale = view("Stale range still has the first opening", [
        waitingInterview,
      ]);
      const current = view("New range has two interviews", [
        firstResolution,
        otherInterview,
      ]);
      openConfirmedTranscript(
        harness,
        view("Before index change", [waitingInterview]),
      );
      publishTail(harness, stale, null, true);
      deliverChunk(cb, 0, stale.entries, true);
      const count = harness.rangeRequests.length;
      const ask = () =>
        store.getState().requestPassiveFollowBodyProof(1, reader.messageId);
      ask();
      const original = latestRequest(harness);
      vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
      ask();
      const replacement = latestRequest(harness);
      expect(harness.rangeRequests).toHaveLength(count + 2);
      expect([original, replacement]).toMatchObject([
        { fromOrdinal: 1, toOrdinal: 1 },
        { fromOrdinal: 1, toOrdinal: 1 },
      ]);
      expect(answer(cb, current, replacement).incompleteRowIds).toEqual([]);
      cb.onInterviewRequested({
        kind: "interviewRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        blockId: waitingInterview.blockId,
        requestedAt: otherInterview.timestamp,
      });
      publishInterviewSettlement(cb, secondAnswer);
      const read = () => {
        const record = store
          .getState()
          .messages.find(({ messageId }) => messageId === owner);
        if (record?.role !== "assistant") throw new Error("Expected assistant");
        return record.blocks.filter((block) => block.type === "interview");
      };
      expect(read()).toEqual([
        firstResolution,
        settledInterviewBlock(otherInterview, secondAnswer),
      ]);
      expect(answer(cb, stale, original).incompleteRowIds).toEqual([]);
      expect(read()).toEqual([
        firstResolution,
        settledInterviewBlock(otherInterview, secondAnswer),
      ]);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps the narrower settled questions and text from the higher version", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createWindowedHarness();
    try {
      const cb = harness.callbacks();
      const store = harness.handle.store;
      const reader = userMessage("contracted-question-reader", 1);
      const owner = "contracted-question-record";
      const turn = "contracted-question-turn";
      const opening = {
        type: "interview.requested" as const,
        blockId: waitingInterview.blockId,
        timestamp: 3,
        toolName: "AskUserQuestion",
        questions: [
          ...waitingInterview.questions,
          {
            ...waitingInterview.questions[0],
            question: "Removed before answer",
          },
        ],
      };
      const earlier = accumulateTurnContent(
        { blocks: [], blocksVersion: 0 },
        opening,
      );
      const later = accumulateTurnContent(earlier, {
        ...opening,
        timestamp: 4,
        questions: waitingInterview.questions,
      });
      const view = (text: string, body: typeof earlier) => {
        const message = assistantWithBlocks(owner, 2, turn, [
          textBlock("contracted-sibling", text),
          ...body.blocks,
        ]);
        if (message.role !== "assistant") throw new Error("Expected assistant");
        return transcript(
          [reader, { ...message, blocksVersion: body.blocksVersion }],
          null,
        );
      };
      const stale = view("Old range contains earlier framing", earlier);
      const current = view("Retained text at the larger version", later);
      openConfirmedTranscript(harness, view("Before index change", earlier));
      publishTail(harness, current, null, true);
      deliverChunk(cb, 0, current.entries, true);
      const count = harness.rangeRequests.length;
      const ask = () =>
        store.getState().requestPassiveFollowBodyProof(1, reader.messageId);
      ask();
      const original = latestRequest(harness);
      vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
      ask();
      const replacement = latestRequest(harness);
      expect(harness.rangeRequests).toHaveLength(count + 2);
      expect([original, replacement]).toMatchObject([
        { fromOrdinal: 1, toOrdinal: 1 },
        { fromOrdinal: 1, toOrdinal: 1 },
      ]);
      expect(answer(cb, current, replacement).incompleteRowIds).toEqual([]);
      cb.onInterviewRequested({
        kind: "interviewRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        blockId: waitingInterview.blockId,
        requestedAt: 4,
      });
      publishInterviewSettlement(cb, pendingDelivery);
      const read = () =>
        store.getState().messages.find(({ messageId }) => messageId === owner);
      expect(read()).toMatchObject({ blocksVersion: later.blocksVersion });
      expect(blockOf(read(), waitingInterview.blockId)).toMatchObject({
        outcome: "answered",
        questions: waitingInterview.questions,
      });
      expect(answer(cb, stale, original).incompleteRowIds).toEqual([]);
      expect({
        interview: blockOf(read(), waitingInterview.blockId),
        text: blockOf(read(), "contracted-sibling"),
        windowValid: !store.getState().transcriptWindow.invalidated,
      }).toMatchObject({
        interview: {
          outcome: "answered",
          questions: waitingInterview.questions,
          answers: pendingDelivery.answers,
        },
        text: { text: "Retained text at the larger version" },
        windowValid: true,
      });
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it.each([
    "enriched questions",
    "expanded questions",
    "same questions",
  ] as const)(
    "preserves the durable answer across a pending-body reply (%s)",
    (scenario) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("interview-framing-reader", 1);
        const owner = "interview-framing-record";
        const turn = "interview-framing-turn";
        const questions =
          scenario === "expanded questions"
            ? [
                ...waitingInterview.questions,
                {
                  ...waitingInterview.questions[0],
                  question: "Which migration?",
                },
              ]
            : waitingInterview.questions;
        const settlement = {
          ...pendingDelivery,
          answers:
            scenario === "expanded questions"
              ? [
                  ...pendingDelivery.answers,
                  {
                    ...pendingDelivery.answers[0],
                    question: "Which migration?",
                    values: ["Alembic"],
                  },
                ]
              : pendingDelivery.answers,
        };
        const firstRequest = {
          type: "interview.requested" as const,
          blockId: waitingInterview.blockId,
          timestamp: 3,
          toolName: "AskUserQuestion",
          questions:
            scenario === "enriched questions" ? [] : waitingInterview.questions,
        };
        const partial = accumulateTurnContent(
          { blocks: [], blocksVersion: 0 },
          firstRequest,
        );
        const full = accumulateTurnContent(partial, {
          ...firstRequest,
          timestamp: 4,
          questions,
        });
        const before = partial.blocks[0];
        const after = full.blocks[0];
        if (before.type !== "interview" || after.type !== "interview")
          throw new Error("Expected interview");
        expect(before.questions).toEqual(firstRequest.questions);
        expect(after.questions).toEqual(questions);
        const view = (text: string, block: InterviewBlock) =>
          transcript(
            [
              reader,
              assistantWithBlocks(owner, 2, turn, [
                textBlock("framing-text", text),
                block,
              ]),
            ],
            null,
          );
        const indexed = view("Current text", before);
        openConfirmedTranscript(harness, view("Earlier text", before));
        publishTail(harness, indexed, null, true);
        deliverChunk(cb, 0, indexed.entries, true);
        const count = harness.rangeRequests.length;
        const ask = () =>
          store.getState().requestPassiveFollowBodyProof(1, reader.messageId);
        ask();
        const original = latestRequest(harness);
        vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
        ask();
        const current = latestRequest(harness);
        expect(harness.rangeRequests).toHaveLength(count + 2);
        expect(current.requestId).not.toBe(original.requestId);
        const read = () =>
          blockOf(
            store
              .getState()
              .messages.find(({ messageId }) => messageId === owner),
            waitingInterview.blockId,
          );
        expect(
          answer(cb, view("Current text", after), current).incompleteRowIds,
        ).toEqual([]);
        expect(read()).toEqual(after);
        cb.onInterviewRequested({
          kind: "interviewRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          blockId: waitingInterview.blockId,
          requestedAt: 4,
        });
        publishInterviewSettlement(cb, settlement);
        expect(read()).toEqual(settledInterviewBlock(after, settlement));
        expect(store.getState().pendingInterviews).toEqual([]);
        const old = answer(cb, indexed, original);
        expect(old.rowIds).toEqual([indexed.entries[1].rowId]);
        expect(old.incompleteRowIds).toEqual([]);
        const measured = measuredAssistantSuffix(
          store.getState(),
          reader.messageId,
          indexed.entries[1].rowId,
        );
        expect({
          installed: read(),
          rendered: measured.interviews,
        }).toMatchObject({
          installed: {
            status: "completed",
            outcome: "answered",
            answers: settlement.answers,
            questions,
          },
          rendered: [{ status: "completed", outcome: "answered" }],
        });
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each(["overtaken", "in-order", "overtaken twice"] as const)(
    "recovers a fenced opening with a bounded read when its reply is %s",
    (scenario) => {
      const harness = createWindowedHarness();
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("overtaken-reader", 1);
        const steer = userMessage("overtaken-steered", 3);
        const make = (first: string, last: string) =>
          assistantWithBlocks("overtaken-assistant", 2, "t-9", [
            textBlock("overtaken-prefix", first),
            steerBlock(steer.messageId, 3),
            {
              ...textBlock("overtaken-last", last),
              status: "streaming",
              timestamp: 4,
            },
          ]);
        const old = make("Stale opening", "Streaming suffix");
        const current = make("Indexed opening", "Streaming suffix");
        const afterLive = make("Indexed opening", "Streaming suffix and live");
        const before = transcript([reader, old, steer], null);
        const indexed = transcript([reader, current, steer], null);
        const live = transcript([reader, afterLive, steer], null);
        expect(indexed.entries).toHaveLength(4);
        expect(indexed.entries[1].bodyDigest).not.toBe(
          before.entries[1].bodyDigest,
        );
        expect(live.entries[1].bodyDigest).toBe(indexed.entries[1].bodyDigest);
        openConfirmedTranscript(harness, before);
        raiseActiveTurn(cb, "t-9");
        publishTail(harness, indexed, null, true);
        deliverChunk(cb, 0, indexed.entries, true);
        const readBody = (id: string) =>
          blockOf(
            store
              .getState()
              .messages.find(
                (message) => message.messageId === current.messageId,
              ),
            id,
          );
        expect(readBody("overtaken-prefix")).toMatchObject({
          text: "Stale opening",
        });
        const ordinal = 1;
        const rowId = indexed.entries[ordinal].rowId;
        const proof = () => {
          const window = store.getState().transcriptWindow;
          return currentWindowCanProveRow(window, window, {
            key: rowId,
            ordinal,
            model: { id: rowId },
          });
        };
        const probe = () =>
          store
            .getState()
            .requestPassiveFollowBodyProof(ordinal, reader.messageId);
        const writeSuffix = (delta: string, timestamp: number): void => {
          cb.onBlockDelta({
            kind: "blockDelta",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            event: {
              type: "text.delta",
              blockId: "overtaken-last",
              timestamp,
              delta,
            },
          });
        };
        const beforeRequests = harness.rangeRequests.length;
        expect(proof()).toBe(false);
        probe();
        const first = latestRequest(harness);
        expect(first).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
        expect(harness.rangeRequests).toHaveLength(beforeRequests + 1);
        if (scenario !== "in-order") writeSuffix(" and live", 7);
        answer(cb, indexed, first);
        if (scenario === "in-order") {
          expect(readBody("overtaken-prefix")).toMatchObject({
            text: "Indexed opening",
          });
          expect(proof()).toBe(true);
          return;
        }
        expect(readBody("overtaken-last")).toMatchObject({
          text: "Streaming suffix and live",
        });
        const after = store.getState().transcriptWindow;
        expect(readBody("overtaken-prefix")).toMatchObject({
          text: "Stale opening",
        });
        expect(proof()).toBe(false);
        expect(
          planTranscriptHydration(after, { fromOrdinal: 0, toOrdinal: 4 }, []),
        ).toBeNull();
        probe();
        expect(harness.rangeRequests).toHaveLength(beforeRequests + 2);
        if (scenario === "overtaken twice") {
          writeSuffix(" again", 8);
          answer(cb, live, latestRequest(harness));
          expect(readBody("overtaken-last")).toMatchObject({
            text: "Streaming suffix and live again",
          });
          expect(proof()).toBe(false);
          probe();
        } else {
          answer(cb, live, latestRequest(harness));
          expect(readBody("overtaken-prefix")).toMatchObject({
            text: "Indexed opening",
          });
          expect(readBody("overtaken-last")).toMatchObject({
            text: "Streaming suffix and live",
          });
          expect(proof()).toBe(true);
        }
        expect(harness.rangeRequests).toHaveLength(beforeRequests + 2);
      } finally {
        harness.handle.dispose();
      }
    },
  );
  it.each([
    "quiet retry",
    "late overtaken original",
    "turn settled before original",
  ] as const)(
    "retains live writes without an ordinary hydration gap (%s)",
    (scenario) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const reader = userMessage("overtaken-reader", 1);
        const steer = userMessage("overtaken-steered", 3);
        const make = (first: string, last: string) =>
          assistantWithBlocks("overtaken-assistant", 2, "t-9", [
            textBlock("overtaken-prefix", first),
            steerBlock(steer.messageId, 3),
            {
              ...textBlock("overtaken-last", last),
              status: "streaming",
              timestamp: 4,
            },
          ]);
        const old = make("Stale opening", "Streaming suffix");
        const current = make("Indexed opening", "Streaming suffix");
        const afterLive = make("Indexed opening", "Streaming suffix and live");
        const before = transcript([reader, old, steer], null);
        const indexed = transcript([reader, current, steer], null);
        const live = transcript([reader, afterLive, steer], null);
        expect(indexed.entries).toHaveLength(4);
        expect(indexed.entries[1].bodyDigest).not.toBe(
          before.entries[1].bodyDigest,
        );
        expect(live.entries[1].bodyDigest).toBe(indexed.entries[1].bodyDigest);
        openConfirmedTranscript(harness, before);
        raiseActiveTurn(cb, "t-9");
        publishTail(harness, indexed, null, true);
        deliverChunk(cb, 0, indexed.entries, true);
        const readBody = (id: string) =>
          blockOf(
            store
              .getState()
              .messages.find(
                (message) => message.messageId === current.messageId,
              ),
            id,
          );
        expect(readBody("overtaken-prefix")).toMatchObject({
          text: "Stale opening",
        });
        const ordinal = 1;
        const rowId = indexed.entries[ordinal].rowId;
        const proof = () => {
          const window = store.getState().transcriptWindow;
          return currentWindowCanProveRow(window, window, {
            key: rowId,
            ordinal,
            model: { id: rowId },
          });
        };
        const probe = () =>
          store
            .getState()
            .requestPassiveFollowBodyProof(ordinal, reader.messageId);
        const writeSuffix = (delta: string, timestamp: number): void => {
          cb.onBlockDelta({
            kind: "blockDelta",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            event: {
              type: "text.delta",
              blockId: "overtaken-last",
              timestamp,
              delta,
            },
          });
        };
        const beforeRequests = harness.rangeRequests.length;
        expect(proof()).toBe(false);
        probe();
        const first = latestRequest(harness);
        expect(first).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
        expect(harness.rangeRequests).toHaveLength(beforeRequests + 1);
        writeSuffix(" and live", 7);
        if (scenario === "turn settled before original") completeActiveTurn(cb);
        if (scenario === "late overtaken original") {
          vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
          expect(harness.rangeRequests).toHaveLength(beforeRequests + 2);
        }
        answer(cb, indexed, first);
        expect(readBody("overtaken-last")).toMatchObject({
          text: "Streaming suffix and live",
        });
        const after = store.getState().transcriptWindow;
        expect(after.passiveFollowBodyFences.get(ordinal)).toBe(rowId);
        expect(proof()).toBe(false);
        expect(
          planTranscriptHydration(after, { fromOrdinal: 0, toOrdinal: 4 }, []),
        ).toBeNull();
        // There has been no re-probe since the overtaken reply. Its own
        // settlement must have opened the bounded retry if it was not pending.
        expect(harness.rangeRequests).toHaveLength(beforeRequests + 2);
        const fresh = latestRequest(harness);
        expect(fresh.requestId).not.toBe(first.requestId);
        answer(cb, live, fresh);
        expect(proof()).toBe(true);
        answer(cb, indexed, first);
        expect(proof()).toBe(true);
        expect(readBody("overtaken-prefix")).toMatchObject({
          text: "Indexed opening",
        });
        expect(readBody("overtaken-last")).toMatchObject({
          text: "Streaming suffix and live",
        });
        expect(harness.rangeRequests).toHaveLength(beforeRequests + 2);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );
  interface InterviewProgressCase {
    readonly name: string;
    readonly layout?: "steered" | "stopped" | "unrelated";
    readonly index?: "partial" | "complete-before-reply";
    readonly held?: boolean;
    readonly authority?:
      | "runtime"
      | "runtime settlement"
      | "GUI settlement"
      | "GUI settlement after framing"
      | "different settlement"
      | "different delivery item";
    readonly retireOriginal?: boolean;
    readonly sameTurnReusedBlock?: boolean;
    readonly intermediate?:
      | "runtime failure"
      | "pending delivery"
      | "reconciled delivery"
      | "reconciled delivered item"
      | "reconciled delivering item"
      | "same delivering item"
      | "cached delivered item corrected to delivering";
  }

  const interviewProgressCases: readonly InterviewProgressCase[] = [
    { name: "evicted" },
    { name: "held", held: true },
    { name: "sibling range", layout: "steered" },
    { name: "cold sibling range", layout: "steered", index: "partial" },
    {
      name: "cold sibling completes after delivered",
      layout: "steered",
      index: "complete-before-reply",
    },
    { name: "stopped sibling range", layout: "stopped" },
    { name: "stopped sibling still held", layout: "stopped", held: true },
    { name: "unrelated range", layout: "unrelated" },
    { name: "range entry evicted", layout: "steered", retireOriginal: true },
    { name: "runtime answer evicted", authority: "runtime" },
    {
      name: "runtime settlement evicted before a pending reply",
      authority: "runtime settlement",
    },
    {
      name: "runtime answers in a cold stopped sibling",
      authority: "runtime",
      layout: "stopped",
      index: "partial",
    },
    {
      name: "GUI settlement and delivery evicted before a pending reply",
      authority: "GUI settlement",
    },
    {
      name: "accepted GUI answer replaces an earlier acquired runtime failure",
      authority: "GUI settlement",
      intermediate: "runtime failure",
    },
    {
      name: "an acquired GUI answer advances to delivered before eviction",
      authority: "GUI settlement",
      intermediate: "pending delivery",
    },
    {
      name: "host-reconciled delivery item survives eviction",
      authority: "GUI settlement",
      intermediate: "reconciled delivery",
    },
    {
      name: "a newer delivered item replaces an older delivered identity before eviction",
      authority: "GUI settlement",
      intermediate: "reconciled delivered item",
    },
    {
      name: "reconciled item survives eviction while delivery is in progress",
      authority: "GUI settlement",
      intermediate: "reconciled delivering item",
    },
    {
      name: "a superseded delivered item cannot certify delivery of the replacement",
      authority: "GUI settlement",
      intermediate: "cached delivered item corrected to delivering",
    },
    {
      name: "same item delivery progress survives eviction",
      authority: "GUI settlement",
      intermediate: "same delivering item",
    },
    {
      name: "GUI settlement evicted before a partial pending opening",
      authority: "GUI settlement after framing",
    },
    {
      name: "GUI settlement cannot carry to an unrelated pending interview",
      authority: "GUI settlement",
      layout: "unrelated",
      index: "partial",
    },
    { name: "runtime answer held", authority: "runtime", held: true },
    {
      name: "reused block and settlement in different records of one turn",
      authority: "runtime",
      sameTurnReusedBlock: true,
    },
    {
      name: "unindexed unrelated runtime interview",
      authority: "runtime",
      layout: "unrelated",
      index: "partial",
    },
    { name: "different settlement", authority: "different settlement" },
    { name: "different delivery item", authority: "different delivery item" },
  ];

  function interviewProgressBlocks(
    authority: InterviewProgressCase["authority"],
  ) {
    if (authority === "runtime" || authority === "runtime settlement") {
      const event = {
        type: "interview.resolved" as const,
        timestamp: 6,
        blockId: waitingInterview.blockId,
        answers: [],
      };
      const first = accumulateTurnContent(
        { blocks: [waitingInterview], blocksVersion: 3 },
        event,
      );
      const second = accumulateTurnContent(first, {
        ...event,
        timestamp: 7,
        answers: pendingDelivery.answers,
      });
      const waiting = first.blocks[0];
      const learned = second.blocks[0];
      if (waiting.type !== "interview" || learned.type !== "interview")
        throw new Error("Expected runtime interview");
      expect(waiting).toMatchObject({ outcome: "answered", answers: [] });
      expect(learned).toMatchObject({
        settlement: waiting.settlement,
        answers: pendingDelivery.answers,
      });
      expect(learned.settlement?.source).toBe("runtime");
      return {
        waiting:
          authority === "runtime settlement" ? waitingInterview : waiting,
        learned,
      };
    }
    if (
      authority === "GUI settlement" ||
      authority === "GUI settlement after framing"
    )
      return {
        waiting:
          authority === "GUI settlement after framing"
            ? { ...waitingInterview, questions: [] }
            : waitingInterview,
        learned: settledInterviewBlock(waitingInterview, {
          ...pendingDelivery,
          delivery: deliveredAnswer,
          timestamp: 8,
        }),
      };
    if (pendingDelivery.delivery === null)
      throw new Error("Expected pending delivery fixture");
    return {
      waiting: settledInterviewBlock(waitingInterview, {
        ...pendingDelivery,
        settlementId:
          authority === "different settlement"
            ? "old-settlement"
            : pendingDelivery.settlementId,
        delivery:
          authority === "different delivery item"
            ? { ...pendingDelivery.delivery, deliveryId: "other-delivery" }
            : pendingDelivery.delivery,
      }),
      learned: settledInterviewBlock(waitingInterview, {
        ...pendingDelivery,
        delivery: deliveredAnswer,
        timestamp: 8,
      }),
    };
  }

  interface InterviewProgressFixture {
    readonly reader: OpenMessage;
    readonly owner: string;
    readonly gapId: string;
    readonly tail: OpenMessage;
    readonly waiting: InterviewBlock;
    readonly learned: InterviewBlock;
    readonly old: PublishedTranscript;
    readonly fresh: PublishedTranscript;
    readonly intermediate: {
      readonly block: InterviewBlock;
      readonly view: PublishedTranscript;
    } | null;
    readonly originalOrdinal: number;
    readonly currentOrdinal: number;
  }

  function interviewProgressFixture(
    scenario: InterviewProgressCase,
  ): InterviewProgressFixture {
    const reader = userMessage("range-delivery-reader", 1);
    const owner = "range-delivery-record";
    const turnId = "range-delivery-turn";
    const gapId = "range-delivery-gap";
    const tail = userMessage("range-delivery-tail", 4);
    const gapText = textBlock(
      "separate-delivery-tail",
      "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
    );
    const steer = userMessage("range-delivery-steer", 3);
    const stopped = scenario.layout === "stopped";
    const stop: OpenChatEvent = {
      type: "turn.stopped",
      eventId: "range-delivery-stop",
      timestamp: 3,
      clientActionId: null,
      actor: null,
      message: null,
      turnId,
      messageId: reader.messageId,
      queueItemId: null,
      approvalId: null,
      blockId: null,
      severity: "info",
      metadata: null,
    };
    const { waiting, learned: latest } = interviewProgressBlocks(
      scenario.authority,
    );
    const delivering = [
      "reconciled delivering item",
      "same delivering item",
      "cached delivered item corrected to delivering",
    ].some((stage) => stage === scenario.intermediate);
    const finalDelivery = delivering
      ? { ...deliveredAnswer, status: "delivering" as const }
      : deliveredAnswer;
    const learned = delivering
      ? settledInterviewBlock(waitingInterview, {
          ...pendingDelivery,
          timestamp: 8,
          delivery: finalDelivery,
        })
      : latest;
    const view = (block: InterviewBlock, text: string) => {
      const blocks: AssistantBlocks[number][] = [
        textBlock("delivery-range-text", text),
        block,
      ];
      const marker = steerBlock(steer.messageId, 3);
      if (stopped) blocks.push(marker);
      else if (scenario.layout !== undefined)
        blocks.unshift(textBlock("delivery-range-opening", "Opening"), marker);
      const gapBlocks =
        scenario.layout === "unrelated" ? [gapText, block] : [gapText];
      return transcriptWithEvents(
        [
          reader,
          assistantWithBlocks(owner, 2, turnId, blocks),
          ...(scenario.sameTurnReusedBlock === true
            ? [
                assistantWithBlocks("another-interview-owner", 2, turnId, [
                  waiting,
                ]),
              ]
            : []),
          ...(scenario.layout === undefined ? [] : [steer]),
          assistantWithBlocks(gapId, 3, "range-delivery-gap-turn", gapBlocks),
          tail,
        ],
        null,
        stopped ? [stop] : [],
      );
    };
    let intermediateBlock: InterviewBlock | null = null;
    if (
      scenario.intermediate === "reconciled delivery" ||
      scenario.intermediate === "reconciled delivered item" ||
      delivering
    ) {
      if (pendingDelivery.delivery === null)
        throw new Error("Expected pending delivery");
      intermediateBlock = settledInterviewBlock(waitingInterview, {
        ...pendingDelivery,
        delivery: {
          ...(scenario.intermediate === "reconciled delivered item" ||
          scenario.intermediate ===
            "cached delivered item corrected to delivering"
            ? deliveredAnswer
            : pendingDelivery.delivery),
          deliveryId:
            scenario.intermediate === "same delivering item"
              ? finalDelivery.deliveryId
              : "superseded-cached-item",
        },
      });
      const corrected = reconcileInterviewDelivery(intermediateBlock, {
        settlementId: pendingDelivery.settlementId,
        delivery: finalDelivery,
        timestamp: 8,
      });
      expect(corrected.changed).toBe(true);
      expect({ ...intermediateBlock, ...corrected.patch }).toEqual(learned);
    } else if (scenario.intermediate !== undefined) {
      intermediateBlock = settledInterviewBlock(
        waitingInterview,
        scenario.intermediate === "pending delivery"
          ? pendingDelivery
          : {
              ...pendingDelivery,
              source: "runtime",
              settlementId: "runtime-lifecycle-failure",
              outcome: "failed",
              reason: "Provider concluded the request.",
              answers: [],
              delivery: null,
              timestamp: 6,
            },
      );
      expect(
        settledInterviewBlock(intermediateBlock, {
          ...pendingDelivery,
          delivery: deliveredAnswer,
          timestamp: 8,
        }),
      ).toEqual(learned);
    }
    const originalOrdinal = { plain: 1, steered: 2, stopped: 3, unrelated: 4 }[
      scenario.layout ?? "plain"
    ];
    return {
      reader,
      owner,
      gapId,
      tail,
      waiting,
      learned,
      old: view(waiting, "Text on the original"),
      fresh: view(learned, "Text on the replacement"),
      intermediate:
        intermediateBlock === null
          ? null
          : {
              block: intermediateBlock,
              view: view(intermediateBlock, "Text on the first replacement"),
            },
      originalOrdinal,
      currentOrdinal: stopped ? 2 : 1,
    };
  }

  function interviewInStore(harness: WindowedHarness, messageId: string) {
    return blockOf(
      harness.handle.store
        .getState()
        .messages.find((message) => message.messageId === messageId),
      waitingInterview.blockId,
    );
  }

  function proveInterviewAfterTailRead(
    harness: WindowedHarness,
    fixture: InterviewProgressFixture,
  ): void {
    const { old, fresh, tail, originalOrdinal } = fixture;
    const store = harness.handle.store;
    const tailOrdinal = old.entries.length - 1;
    const rowIsCurrent = (ordinal: number) => {
      const window = store.getState().transcriptWindow;
      const key = old.entries[ordinal].rowId;
      return currentWindowCanProveRow(window, window, {
        key,
        ordinal,
        model: { id: key },
      });
    };
    if (!rowIsCurrent(tailOrdinal)) {
      const count = harness.rangeRequests.length;
      store
        .getState()
        .requestPassiveFollowBodyProof(tailOrdinal, tail.messageId);
      expect(harness.rangeRequests).toHaveLength(count + 1);
      const tailRequest = latestRequest(harness);
      expect(tailRequest).toMatchObject({
        fromOrdinal: tailOrdinal,
        toOrdinal: tailOrdinal,
      });
      answer(harness.callbacks(), fresh, tailRequest);
    }
    expect(rowIsCurrent(originalOrdinal)).toBe(true);
  }

  function checkLateInterviewRange(input: {
    readonly scenario: InterviewProgressCase;
    readonly harness: WindowedHarness;
    readonly original: ChatLoadRangeRequest;
    readonly fixture: InterviewProgressFixture;
  }): void {
    const { scenario, harness, original, fixture } = input;
    const { owner, gapId, waiting, learned, old, originalOrdinal } = fixture;
    const store = harness.handle.store;
    const served = answer(harness.callbacks(), old, original);
    expect(served.rowIds).toEqual([old.entries[originalOrdinal].rowId]);
    expect(served.incompleteRowIds).toEqual([]);
    if (
      scenario.index === "complete-before-reply" ||
      scenario.retireOriginal === true
    ) {
      expect(
        store.getState().transcriptWindow.records.messages.has(owner),
      ).toBe(false);
      return;
    }
    if (scenario.layout === "unrelated") {
      expect(
        store.getState().transcriptWindow.records.messages.has(owner),
      ).toBe(false);
      expect(interviewInStore(harness, gapId)).toEqual(waiting);
      return;
    }
    const learnedSettlement =
      scenario.authority === "runtime settlement" ||
      scenario.authority === "GUI settlement" ||
      scenario.authority === "GUI settlement after framing";
    if (
      (scenario.authority === "runtime" || learnedSettlement) &&
      scenario.held !== true &&
      scenario.index === undefined
    )
      proveInterviewAfterTailRead(harness, fixture);
    if (learnedSettlement) {
      // Seat the rest of the suffix with narrow reads that cannot replace the
      // interview's record. Measurement must use the actual replayed body.
      const cb = harness.callbacks();
      for (const ordinal of [0, old.entries.length - 2]) {
        store.getState().requestFindReadOrdinal(ordinal);
        const request = latestRequest(harness);
        expect(request).toMatchObject({
          fromOrdinal: ordinal,
          toOrdinal: ordinal,
        });
        answer(cb, old, request);
      }
      store.getState().requestFindReadOrdinal(null);
      expect(
        measuredAssistantSuffix(
          store.getState(),
          fixture.reader.messageId,
          old.entries[originalOrdinal].rowId,
        ),
      ).toMatchObject({
        proof: true,
        interviews: [{ outcome: "answered", status: "completed" }],
      });
    }
    if (scenario.sameTurnReusedBlock === true)
      expect(interviewInStore(harness, "another-interview-owner")).toEqual(
        waiting,
      );
    const differentAuthority =
      scenario.authority === "different settlement" ||
      scenario.authority === "different delivery item";
    expect(interviewInStore(harness, owner)).toEqual(
      differentAuthority ? waiting : learned,
    );
    expect(
      blockOf(
        store.getState().messages.find(({ messageId }) => messageId === owner),
        "delivery-range-text",
      ),
    ).toMatchObject({ text: "Text on the original" });
  }

  it.each([
    { caseName: "no write", written: false, projected: true },
    { caseName: "write and current decision", written: true, projected: true },
    {
      caseName: "write and pending projection",
      written: true,
      projected: false,
    },
  ])(
    "old shared reply after an acknowledged interview ($caseName)",
    ({ written, projected }) => {
      const harness = createWindowedHarness();
      const cb = harness.callbacks();
      const store = harness.handle.store;
      try {
        const fixture = interviewProgressFixture({
          name: "late shared body",
          layout: "steered",
          authority: "GUI settlement",
        });
        const {
          owner,
          old,
          fresh,
          learned,
          waiting,
          originalOrdinal,
          currentOrdinal,
        } = fixture;
        const turnId = "range-delivery-turn";
        const committed = (view: PublishedTranscript) =>
          [...view.lookup.messagesById.values()].find(
            (m) => m.messageId === owner,
          );
        const currentOwner = committed(fresh);
        if (currentOwner?.role !== "assistant")
          throw new Error("missing current owner");
        const answerText = "Text after the streaming write";
        const current = transcript(
          [...fresh.lookup.messagesById.values()].map((message) =>
            message === currentOwner
              ? {
                  ...currentOwner,
                  blocks: currentOwner.blocks.map((block) => {
                    if (
                      block.type === "text" &&
                      block.blockId === "delivery-range-text"
                    )
                      return { ...block, text: answerText };
                    return !projected && block.type === "interview"
                      ? waiting
                      : block;
                  }),
                }
              : message,
          ),
          null,
        );
        openConfirmedTranscript(harness, old);
        expect(store.getState().transcriptWindow.skeletonComplete).toBe(true);
        expect(
          store.getState().transcriptWindow.records.messages.has(owner),
        ).toBe(false);

        raiseActiveTurn(cb, turnId);
        store.getState().requestFindReadOrdinal(originalOrdinal);
        const original = latestRequest(harness);
        store.getState().requestFindReadOrdinal(currentOrdinal);
        const delivery = latestRequest(harness);
        store.getState().requestFindReadOrdinal(null);
        expect(original).toMatchObject({
          fromOrdinal: originalOrdinal,
          toOrdinal: originalOrdinal,
        });
        expect(delivery).toMatchObject({
          fromOrdinal: currentOrdinal,
          toOrdinal: currentOrdinal,
        });
        expect(delivery.requestId).not.toBe(original.requestId);

        const learnedServe = answerDecodedRange(cb, fresh, delivery);
        expect(learnedServe.rowIds).toEqual([
          fresh.entries[currentOrdinal].rowId,
        ]);
        expect(learnedServe.messages).toContainEqual(currentOwner);
        expect(interviewInStore(harness, owner)).toEqual(learned);
        const assistantRow = current.entries[originalOrdinal + 1];
        expect(assistantRow.role).toBe("assistant");
        expect(assistantRow.bodyDigest).not.toBe(
          fresh.entries[originalOrdinal + 1].bodyDigest,
        );

        const accountant = getProcessMemoryRuntime().accountant;
        const planeId = BUDGET_PLANE_IDS.chatWindows;
        const pressureId = "review-written-after-decision";
        const plane = accountant
          .snapshot()
          .planes.find((entry) => entry.planeId === planeId);
        if (plane === undefined) throw new Error("missing budget");
        try {
          accountant.settle(planeId, pressureId, plane.softLimitBytes);
          accountant.reconcile(planeId);
          expect(
            store.getState().transcriptWindow.records.messages.has(owner),
          ).toBe(false);
        } finally {
          accountant.release(planeId, pressureId);
        }

        if (written) {
          deliverUpdate(
            cb,
            current.entries.length,
            originalOrdinal + 1,
            assistantRow,
          );
          expect(
            store.getState().transcriptWindow.skeleton[originalOrdinal + 1],
          ).toEqual(assistantRow);
        }
        completeActiveTurn(cb);
        expect(store.getState().activeTurn).toBeNull();
        const obsolete = answerDecodedRange(cb, old, original);
        expect(obsolete.rowIds).toEqual([old.entries[originalOrdinal].rowId]);
        expect(obsolete.incompleteRowIds).toEqual([]);
        expect(obsolete.messages).toContainEqual(committed(old));
        const hasSteerSpan = () =>
          store
            .getState()
            .transcriptWindow.spans.some(({ rowIds }) =>
              rowIds.includes(old.entries[originalOrdinal].rowId),
            );
        if (!written) {
          expect(hasSteerSpan()).toBe(true);
          expect(interviewInStore(harness, owner)).toEqual(learned);
          return;
        }
        const installed = store
          .getState()
          .transcriptWindow.records.messages.get(owner)?.record;
        expect({
          hydrated: hasSteerSpan(),
          text: blockOf(installed, "delivery-range-text"),
        }).toEqual({ hydrated: false, text: undefined });
        store.getState().requestFindReadOrdinal(originalOrdinal);
        const retry = latestRequest(harness);
        expect(retry).toMatchObject({
          fromOrdinal: originalOrdinal,
          toOrdinal: originalOrdinal,
        });
        expect(retry.requestId).not.toBe(original.requestId);
        answerDecodedRange(cb, current, retry);
        expect(hasSteerSpan()).toBe(true);
        expect(interviewInStore(harness, owner)).toEqual(learned);
        expect(
          blockOf(
            store.getState().transcriptWindow.records.messages.get(owner)
              ?.record,
            "delivery-range-text",
          ),
        ).toMatchObject({ text: answerText });
        if (!projected) {
          expect(blockOf(committed(current), waiting.blockId)).toEqual(waiting);
          const ordinal = originalOrdinal + 1;
          const rowId = assistantRow.rowId;
          const provesBody = () => {
            const { transcriptWindow } = store.getState();
            return currentWindowCanProveRow(
              transcriptWindow,
              transcriptWindow,
              {
                key: rowId,
                ordinal,
                model: { id: rowId },
              },
            );
          };
          expect(
            store
              .getState()
              .transcriptWindow.passiveFollowBodyFences.get(ordinal),
          ).toBe(rowId);
          store.getState().requestFindReadOrdinal(ordinal);
          answerDecodedRange(cb, current, latestRequest(harness));
          expect(interviewInStore(harness, owner)).toEqual(learned);
          expect(provesBody()).toBe(false);
          const confirmed = transcript(
            [...current.lookup.messagesById.values()].map((message) =>
              message.role === "assistant" && message.messageId === owner
                ? {
                    ...message,
                    blocks: message.blocks.map((block) =>
                      block.type === "interview" ? learned : block,
                    ),
                  }
                : message,
            ),
            null,
          );
          cb.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: confirmed.entries.length,
            indexRevision: 2,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal, entry: confirmed.entries[ordinal] }],
              },
            ],
          });
          expect(store.getState().transcriptWindow.skeleton[ordinal]).toEqual(
            confirmed.entries[ordinal],
          );
          answerDecodedRange(cb, confirmed, latestRequest(harness));
          expect(interviewInStore(harness, owner)).toEqual(learned);
          expect(provesBody()).toBe(true);
        }
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each(interviewProgressCases)(
    "keeps interview progress first learned from a newer range ($name)",
    (scenario) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      const accountant = getProcessMemoryRuntime().accountant;
      const planeId = BUDGET_PLANE_IDS.chatWindows;
      const pressureId = "interview-delivery-range-pressure";
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const fixture = interviewProgressFixture(scenario);
        const {
          reader,
          owner,
          tail,
          learned,
          old,
          fresh,
          originalOrdinal,
          currentOrdinal,
        } = fixture;
        const window = () => store.getState().transcriptWindow;
        const slice = sliceTranscriptTail(
          old.rows,
          old.lookup,
          TRANSCRIPT_TAIL_MAX_BYTES,
          null,
        );
        expect(slice.rowIds).toEqual([tail.messageId]);
        const opening = windowedSnapshot({
          epoch: 1,
          rowCount: old.entries.length,
          tailFromOrdinal: slice.fromOrdinal,
          tailMessages: slice.messages,
          accumulatedFileChangeCount: 0,
        });
        cb.onWindowedSnapshot({
          ...opening,
          snapshot: {
            ...opening.snapshot,
            tail: {
              ...slice,
              rowIds: [...slice.rowIds],
              messages: [...slice.messages],
              events: [...slice.events],
              incompleteRowIds: [...slice.incompleteRowIds],
            },
          },
        });
        const partial = scenario.index !== undefined;
        deliverChunk(
          cb,
          0,
          partial ? old.entries.slice(0, 2) : old.entries,
          !partial,
        );
        expect(window().records.messages.has(owner)).toBe(false);
        if (partial) expect(window().skeleton[originalOrdinal]).toBeUndefined();
        if (scenario.layout === "stopped")
          expect(old.rows[originalOrdinal].source).toMatchObject({
            kind: "assistant-slice",
            synthesizedBoundary: true,
          });
        const count = harness.rangeRequests.length;
        const ask = () =>
          store.getState().requestPassiveFollowBodyProof(1, reader.messageId);
        if (scenario.layout === undefined) ask();
        else store.getState().requestFindReadOrdinal(originalOrdinal);
        const original = latestRequest(harness);
        if (scenario.layout === undefined) {
          vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
          ask();
        } else {
          store.getState().requestFindReadOrdinal(currentOrdinal);
          store.getState().requestFindReadOrdinal(null);
        }
        const current = latestRequest(harness);
        expect(harness.rangeRequests).toHaveLength(count + 2);
        expect(current.requestId).not.toBe(original.requestId);
        expect([original, current]).toMatchObject([
          { fromOrdinal: originalOrdinal, toOrdinal: originalOrdinal },
          { fromOrdinal: currentOrdinal, toOrdinal: currentOrdinal },
        ]);
        const evict = () => {
          const plane = accountant
            .snapshot()
            .planes.find((entry) => entry.planeId === planeId);
          if (plane === undefined)
            throw new Error("Expected transcript budget");
          const skeleton = window().skeleton;
          accountant.settle(planeId, pressureId, plane.softLimitBytes);
          accountant.reconcile(planeId);
          expect(window().records.messages.has(owner)).toBe(false);
          expect(window().skeleton).toBe(skeleton);
          accountant.release(planeId, pressureId);
        };
        const intermediate = fixture.intermediate;
        if (intermediate !== null) {
          expect(
            answer(cb, intermediate.view, current).incompleteRowIds,
          ).toEqual([]);
          expect(interviewInStore(harness, owner)).toEqual(intermediate.block);
          evict();
          store.getState().requestFindReadOrdinal(currentOrdinal);
          const finalRead = latestRequest(harness);
          expect(finalRead).toMatchObject({
            fromOrdinal: currentOrdinal,
            toOrdinal: currentOrdinal,
          });
          expect(finalRead.requestId).not.toEqual(current.requestId);
          store.getState().requestFindReadOrdinal(null);
          expect(answer(cb, fresh, finalRead).incompleteRowIds).toEqual([]);
        } else {
          const accepted = answer(cb, fresh, current);
          expect(accepted.incompleteRowIds).toEqual([]);
          if (scenario.layout === "stopped")
            expect(accepted.events).toEqual([]);
        }
        expect(interviewInStore(harness, owner)).toEqual(learned);
        if (scenario.held !== true) evict();
        if (scenario.index === "complete-before-reply") {
          deliverChunk(cb, 2, old.entries.slice(2), true);
          expect(window().skeletonComplete).toBe(true);
        }
        if (scenario.retireOriginal === true) {
          // Same-range reads reuse their live wait. Expire each wait so the
          // ledger cap is exercised with genuinely new requests.
          for (let index = 0; index < 8; index += 1) {
            store.getState().requestFindReadOrdinal(index % 2 === 0 ? 0 : 3);
            vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
          }
          store.getState().requestFindReadOrdinal(null);
        }
        checkLateInterviewRange({ scenario, harness, original, fixture });
      } finally {
        accountant.release(planeId, pressureId);
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );
  it.each(["persisted steer", "assistant slice", "current steer"] as const)(
    "proves the shared assistant body only after a current serve (%s)",
    (seat) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createWindowedHarness();
      try {
        const cb = harness.callbacks();
        const store = harness.handle.store;
        const fixture = interviewProgressFixture({
          name: seat,
          layout: "steered",
          authority: "GUI settlement",
        });
        const { owner, reader, tail } = fixture;
        const rewrite = (
          view: PublishedTranscript,
          change: (
            record: Extract<OpenMessage, { role: "assistant" }>,
          ) => OpenMessage,
        ) =>
          transcriptWithEvents(
            [...view.lookup.messagesById.values()].map((record) =>
              record.role === "assistant" && record.messageId === owner
                ? change(record)
                : record,
            ),
            null,
            [...view.lookup.eventsById.values()],
          );
        const before = rewrite(fixture.old, (record) => ({
          ...record,
          blocks: record.blocks.filter(({ type }) => type !== "interview"),
        }));
        const after = rewrite(fixture.fresh, (record) => ({
          ...record,
          blocksVersion: 2,
        }));
        const oldOrdinal =
          seat === "assistant slice"
            ? fixture.currentOrdinal
            : fixture.originalOrdinal;
        const slice = sliceTranscriptTail(
          before.rows,
          before.lookup,
          TRANSCRIPT_TAIL_MAX_BYTES,
          null,
        );
        expect(slice.rowIds).toEqual([tail.messageId]);
        const opening = windowedSnapshot({
          epoch: 1,
          rowCount: before.entries.length,
          tailFromOrdinal: slice.fromOrdinal,
          tailMessages: slice.messages,
          accumulatedFileChangeCount: 0,
        });
        cb.onWindowedSnapshot({
          ...opening,
          snapshot: {
            ...opening.snapshot,
            tail: {
              ...slice,
              rowIds: [...slice.rowIds],
              messages: [...slice.messages],
              events: [...slice.events],
              incompleteRowIds: [...slice.incompleteRowIds],
            },
          },
        });
        deliverChunk(cb, 0, before.entries, true);
        const ask = (ordinal: number) => {
          store.getState().requestFindReadOrdinal(ordinal);
          const request = latestRequest(harness);
          expect(request).toMatchObject({
            fromOrdinal: ordinal,
            toOrdinal: ordinal,
          });
          store.getState().requestFindReadOrdinal(null);
          return request;
        };
        const late = ask(oldOrdinal);
        for (let ordinal = 0; ordinal < slice.fromOrdinal; ordinal += 1) {
          if (ordinal !== oldOrdinal)
            expect(
              answerDecodedRange(cb, after, ask(ordinal)).incompleteRowIds,
            ).toEqual([]);
        }
        expect(interviewInStore(harness, owner)).toEqual(fixture.learned);
        const tailReadCount = harness.rangeRequests.length;
        store
          .getState()
          .requestPassiveFollowBodyProof(slice.fromOrdinal, tail.messageId);
        expect(harness.rangeRequests).toHaveLength(tailReadCount + 1);
        const tailRead = latestRequest(harness);
        expect(tailRead).toMatchObject({
          fromOrdinal: slice.fromOrdinal,
          toOrdinal: slice.fromOrdinal,
        });
        expect(
          answerDecodedRange(cb, after, tailRead).incompleteRowIds,
        ).toEqual([]);
        const oldReply = answerDecodedRange(
          cb,
          seat === "current steer" ? after : before,
          late,
        );
        expect(oldReply.incompleteRowIds).toEqual([]);
        expect(
          oldReply.messages.some(({ messageId }) => messageId === owner),
        ).toBe(true);
        const laterSlice = fixture.originalOrdinal + 1;
        const measure = () =>
          measuredAssistantSuffix(
            store.getState(),
            reader.messageId,
            after.entries[laterSlice].rowId,
          );
        const window = () => store.getState().transcriptWindow;
        if (seat !== "current steer") {
          expect(measure().proof).toBe(false);
          const repairs = [fixture.currentOrdinal, laterSlice];
          expect([...window().passiveFollowBodyFences.keys()].sort()).toEqual(
            repairs,
          );
          const nextTurn = slice.fromOrdinal - 1;
          const key = before.entries[nextTurn].rowId;
          expect(
            currentWindowCanProveRow(window(), window(), {
              key,
              ordinal: nextTurn,
              model: { id: key },
            }),
          ).toBe(true);

          for (const ordinal of repairs) {
            const count = harness.rangeRequests.length;
            store
              .getState()
              .requestPassiveFollowBodyProof(
                fixture.currentOrdinal,
                reader.messageId,
              );
            expect(harness.rangeRequests).toHaveLength(count + 1);
            const repair = latestRequest(harness);
            expect(repair).toMatchObject({
              fromOrdinal: ordinal,
              toOrdinal: ordinal,
            });
            expect(
              answerDecodedRange(cb, after, repair).incompleteRowIds,
            ).toEqual([]);
          }
        }
        expect(window().passiveFollowBodyFences.size).toBe(0);
        expect(interviewInStore(harness, owner)).toEqual(fixture.learned);
        expect(measure().proof).toBe(true);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  function answerDecodedRange(
    cb: ChatStreamCallbacks,
    source: PublishedTranscript,
    request: ChatLoadRangeRequest,
  ) {
    const served = sliceTranscriptRange(
      source.rows,
      source.lookup,
      request,
      null,
    );
    const range = openChatRangeResponseSchema.parse({
      ...served,
      requestId: request.requestId,
      epoch: request.epoch,
    });
    cb.onRange({
      kind: "range",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      range,
    });
    return served;
  }

  function withInterviewRangeReplies(
    initial: readonly InterviewBlock[],
    stopped: boolean,
    run: (fixture: {
      readonly view: (
        interviews: readonly InterviewBlock[],
        text: string,
      ) => PublishedTranscript;
      readonly original: ChatLoadRangeRequest;
      readonly replacement: () => ChatLoadRangeRequest;
      readonly cb: ChatStreamCallbacks;
      readonly read: () => readonly InterviewBlock[];
      readonly evict: () => void;
      readonly old: PublishedTranscript;
      readonly siblingText: () => AssistantBlocks[number] | undefined;
      readonly imageState: () => string | undefined;
      readonly measure: () => MeasuredAssistantSuffix;
      readonly passiveProof: () => void;
      readonly readOrdinal: (ordinal: number) => ChatLoadRangeRequest;
      readonly rebase: (source: PublishedTranscript, epoch: number) => void;
      readonly requests: readonly ChatLoadRangeRequest[];
      readonly window: () => ChatSessionState["transcriptWindow"];
    }) => void,
  ): void {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const harness = createWindowedHarness();
    const accountant = getProcessMemoryRuntime().accountant;
    const planeId = BUDGET_PLANE_IDS.chatWindows;
    const pressure = "review-interview-pressure";
    try {
      const reader = userMessage("review-reader", 1);
      const owner = "review-interview-record";
      const turn = "review-interview-turn";
      const steer = userMessage("review-steer", 3);
      const tail = userMessage("review-tail", 6);
      const gap = assistantWithBlocks("review-gap", 5, "review-gap-turn", [
        textBlock("review-bulk", "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1)),
      ]);
      const stoppedEvents: OpenChatEvent[] = stopped
        ? [
            {
              type: "turn.stopped",
              eventId: "review-stop",
              timestamp: 3,
              clientActionId: null,
              actor: null,
              message: null,
              turnId: turn,
              messageId: reader.messageId,
              queueItemId: null,
              approvalId: null,
              blockId: null,
              severity: "info",
              metadata: null,
            },
          ]
        : [];
      const view = (interviews: readonly InterviewBlock[], text: string) =>
        transcriptWithEvents(
          [
            reader,
            openAssistantMessageSchema.parse(
              assistantWithBlocks(owner, 2, turn, [
                textBlock("review-sibling", text),
                ...interviews,
                ...(stopped ? [steerBlock(steer.messageId, 3)] : []),
              ]),
            ),
            ...(stopped ? [steer] : []),
            gap,
            tail,
          ],
          null,
          stoppedEvents,
        );
      const old = view(initial, "Original sibling");
      const cb = harness.callbacks();
      const store = harness.handle.store;
      const publishIndex = (
        source: PublishedTranscript,
        epoch: number,
        entryCount: number,
      ) => {
        const tailSlice = sliceTranscriptTail(
          source.rows,
          source.lookup,
          TRANSCRIPT_TAIL_MAX_BYTES,
          null,
        );
        expect(tailSlice.rowIds).toEqual([tail.messageId]);
        const opening = windowedSnapshot({
          epoch,
          rowCount: source.entries.length,
          tailFromOrdinal: tailSlice.fromOrdinal,
          tailMessages: tailSlice.messages,
          accumulatedFileChangeCount: 0,
        });
        cb.onWindowedSnapshot({
          ...opening,
          snapshot: {
            ...opening.snapshot,
            tail: {
              ...tailSlice,
              rowIds: [...tailSlice.rowIds],
              messages: [...tailSlice.messages],
              events: [...tailSlice.events],
              incompleteRowIds: [...tailSlice.incompleteRowIds],
            },
          },
        });
        cb.onSkeletonChunk({
          kind: "skeletonChunk",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          chunk: {
            epoch,
            fromOrdinal: 0,
            entries: source.entries.slice(0, entryCount),
            isFinal: entryCount === source.entries.length,
          },
        });
      };
      publishIndex(old, 1, stopped ? 2 : old.entries.length);
      const readOrdinal = (ordinal: number) => {
        const count = harness.rangeRequests.length;
        store.getState().requestFindReadOrdinal(ordinal);
        const request = latestRequest(harness);
        expect(harness.rangeRequests).toHaveLength(count + 1);
        expect(request).toMatchObject({
          fromOrdinal: ordinal,
          toOrdinal: ordinal,
        });
        store.getState().requestFindReadOrdinal(null);
        return request;
      };
      const originalOrdinal = stopped ? 3 : 1;
      if (stopped) {
        expect(
          store.getState().transcriptWindow.skeleton[originalOrdinal],
        ).toBeUndefined();
        expect(old.rows[originalOrdinal].source).toMatchObject({
          synthesizedBoundary: true,
        });
      }
      const original = readOrdinal(originalOrdinal);
      const replacement = () => {
        vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
        const request = readOrdinal(stopped ? 2 : 1);
        expect(request.requestId).not.toBe(original.requestId);
        return request;
      };
      const record = () =>
        store.getState().messages.find(({ messageId }) => messageId === owner);
      const read = () => {
        const message = record();
        if (message?.role !== "assistant")
          throw new Error("Expected range to seat the record");
        return message.blocks.filter((block) => block.type === "interview");
      };
      const evict = () => {
        const plane = accountant
          .snapshot()
          .planes.find((entry) => entry.planeId === planeId);
        if (plane === undefined) throw new Error("Expected transcript budget");
        const skeleton = store.getState().transcriptWindow.skeleton;
        expect(
          store.getState().transcriptWindow.records.messages.has(owner),
        ).toBe(true);
        accountant.settle(planeId, pressure, plane.softLimitBytes);
        accountant.reconcile(planeId);
        expect(
          store.getState().transcriptWindow.records.messages.has(owner),
        ).toBe(false);
        expect(store.getState().transcriptWindow.skeleton).toBe(skeleton);
        accountant.release(planeId, pressure);
      };
      run({
        view,
        original,
        replacement,
        cb,
        read,
        evict,
        old,
        siblingText: () => blockOf(record(), "review-sibling"),
        passiveProof: () =>
          store
            .getState()
            .requestPassiveFollowBodyProof(originalOrdinal, reader.messageId),
        readOrdinal,
        rebase: (source, epoch) =>
          publishIndex(source, epoch, source.entries.length),
        requests: harness.rangeRequests,
        window: () => store.getState().transcriptWindow,
        imageState: () => {
          const message = record();
          return message?.role === "assistant"
            ? message.imageResolutions[0]?.state
            : undefined;
        },
        measure: () => {
          const tailOrdinal = old.entries.length - 1;
          const current = (ordinal: number) => {
            const window = store.getState().transcriptWindow;
            const key = old.entries[ordinal].rowId;
            return currentWindowCanProveRow(window, window, {
              key,
              ordinal,
              model: { id: key },
            });
          };
          if (!current(tailOrdinal)) {
            const requests = harness.rangeRequests.length;
            store
              .getState()
              .requestPassiveFollowBodyProof(tailOrdinal, tail.messageId);
            expect(harness.rangeRequests).toHaveLength(requests + 1);
            const request = latestRequest(harness);
            expect(request).toMatchObject({
              fromOrdinal: tailOrdinal,
              toOrdinal: tailOrdinal,
            });
            answerDecodedRange(cb, old, request);
          }
          for (const ordinal of [0, tailOrdinal - 1])
            if (!current(ordinal))
              answerDecodedRange(cb, old, readOrdinal(ordinal));
          return measuredAssistantSuffix(
            store.getState(),
            reader.messageId,
            old.entries[originalOrdinal].rowId,
          );
        },
      });
    } finally {
      accountant.release(planeId, pressure);
      harness.handle.dispose();
      vi.useRealTimers();
    }
  }

  function runtimeInterviewAnswer(base: InterviewBlock): InterviewBlock {
    const { blocks } = accumulateTurnContent(
      { blocks: [base], blocksVersion: 0 },
      {
        type: "interview.resolved",
        blockId: base.blockId,
        timestamp: 6,
        answers: pendingDelivery.answers,
      },
    );
    const [block] = blocks;
    if (block.type !== "interview") throw new Error("Expected runtime answer");
    return block;
  }

  it.each(["answered", "skipped"] as const)(
    "an evicted GUI %s supersedes the prior runtime authority",
    (outcome) => {
      const runtime = runtimeInterviewAnswer(waitingInterview);
      const gui = settledInterviewBlock(runtime, {
        ...pendingDelivery,
        outcome,
        answers:
          outcome === "answered"
            ? [{ ...pendingDelivery.answers[0], values: ["Postgres"] }]
            : [],
        draftAnswers: outcome === "skipped" ? pendingDelivery.answers : [],
        reason: outcome === "skipped" ? "I will decide later" : null,
        delivery: outcome === "answered" ? deliveredAnswer : null,
      });
      expect(gui.settlement?.source).toBe("gui");
      withInterviewRangeReplies(
        [runtime],
        false,
        ({ view, original, replacement, cb, read, evict, old, measure }) => {
          expect(
            answerDecodedRange(
              cb,
              view([gui], "New GUI decision"),
              replacement(),
            ).incompleteRowIds,
          ).toEqual([]);
          expect(read()).toEqual([gui]);
          evict();
          expect(
            answerDecodedRange(cb, old, original).incompleteRowIds,
          ).toEqual([]);
          expect(read()[0]).toMatchObject({
            settlement: gui.settlement,
            outcome,
            answers: gui.answers,
            draftAnswers: gui.draftAnswers,
            error: gui.error,
            delivery: gui.delivery,
          });
          expect(measure()).toMatchObject({
            proof: true,
            interviews: [{ outcome, status: gui.status }],
          });
        },
      );
    },
  );

  it("later runtime framing for the same settlement survives eviction", () => {
    const partial: InterviewBlock = { ...waitingInterview, questions: [] };
    const bare = runtimeInterviewAnswer(partial);
    const { blocks } = accumulateTurnContent(
      { blocks: [bare], blocksVersion: 2 },
      {
        type: "interview.requested",
        blockId: partial.blockId,
        timestamp: 8,
        toolName: "AskUserQuestion",
        questions: waitingInterview.questions,
      },
    );
    const [framed] = blocks;
    if (framed.type !== "interview")
      throw new Error("Expected enriched framing");
    expect(framed.questions).toEqual(waitingInterview.questions);
    expect(framed.settlement).toEqual(bare.settlement);
    withInterviewRangeReplies(
      [partial],
      false,
      ({ view, original, replacement, cb, read, evict, old, measure }) => {
        expect(
          answerDecodedRange(
            cb,
            view([bare], "First runtime answer"),
            replacement(),
          ).incompleteRowIds,
        ).toEqual([]);
        expect(read()).toEqual([bare]);
        evict();
        expect(
          answerDecodedRange(
            cb,
            view([framed], "Framed runtime answer"),
            replacement(),
          ).incompleteRowIds,
        ).toEqual([]);
        expect(read()).toEqual([framed]);
        evict();
        expect(answerDecodedRange(cb, old, original).incompleteRowIds).toEqual(
          [],
        );
        expect(read()[0]).toMatchObject({
          outcome: "answered",
          settlement: bare.settlement,
          answers: bare.answers,
          questions: framed.questions,
        });
        expect(measure()).toMatchObject({ proof: true });
      },
    );
  });

  it("settled runtime framing survives a rewritten question header in an obsolete opening", () => {
    const request = {
      type: "interview.requested" as const,
      blockId: waitingInterview.blockId,
      toolName: "AskUserQuestion",
      timestamp: 4,
      questions: [{ ...waitingInterview.questions[0], header: "Before" }],
    };
    const first = accumulateTurnContent(
      { blocks: [], blocksVersion: 0 },
      request,
    );
    const updated = accumulateTurnContent(first, {
      ...request,
      timestamp: 5,
      questions: waitingInterview.questions,
    });
    const [earlier] = first.blocks;
    const [later] = updated.blocks;
    if (earlier.type !== "interview" || later.type !== "interview")
      throw new Error("Expected same pending interview");
    const settled = runtimeInterviewAnswer(later);
    withInterviewRangeReplies(
      [earlier],
      false,
      ({ view, original, replacement, cb, read, evict, old, measure }) => {
        expect(
          answerDecodedRange(
            cb,
            view([settled], "Answered after the host changed the header"),
            replacement(),
          ).incompleteRowIds,
        ).toEqual([]);
        expect(read()).toEqual([settled]);
        evict();
        expect(answerDecodedRange(cb, old, original).incompleteRowIds).toEqual(
          [],
        );
        expect(read()[0]).toMatchObject({
          settlement: settled.settlement,
          outcome: "answered",
          answers: settled.answers,
          questions: settled.questions,
        });
        expect(measure()).toMatchObject({ proof: true });
      },
    );
  });

  it("accepted GUI Skip preserves its reason and draft through a cold stopped sibling", () => {
    const skipped = settledInterviewBlock(waitingInterview, {
      ...pendingDelivery,
      outcome: "skipped",
      answers: [],
      draftAnswers: pendingDelivery.answers,
      reason: "Review the defaults later",
      delivery: null,
    });
    withInterviewRangeReplies(
      [waitingInterview],
      true,
      ({ view, original, replacement, cb, read, evict, old, siblingText }) => {
        const current = answerDecodedRange(
          cb,
          view([skipped], "Later Skip"),
          replacement(),
        );
        expect(current.events).toEqual([]);
        expect(current.incompleteRowIds).toEqual([]);
        expect(read()).toEqual([skipped]);
        evict();
        const delayed = answerDecodedRange(cb, old, original);
        expect(delayed.events.map(({ type }) => type)).toContain(
          "turn.stopped",
        );
        expect(delayed.incompleteRowIds).toEqual([]);
        expect(read()).toEqual([skipped]);
        expect(siblingText()).toMatchObject({ text: "Original sibling" });
      },
    );
  });

  it.each([
    { outcome: "answered", evicted: false },
    { outcome: "skipped", evicted: false },
    { outcome: "answered", evicted: true },
  ] as const)(
    "does not transfer $outcome across schema-valid reused blocks (evicted=$evicted)",
    ({ outcome, evicted }) => {
      const first: InterviewBlock = {
        ...waitingInterview,
        questions: [
          { ...waitingInterview.questions[0], question: "Which region?" },
        ],
        timestamp: 6,
      };
      const second: InterviewBlock = { ...waitingInterview, timestamp: 7 };
      const settlement: InterviewSettlement = {
        ...pendingDelivery,
        outcome,
        settlementId: "later-owner",
        answers:
          outcome === "answered"
            ? [{ ...pendingDelivery.answers[0], values: ["Postgres"] }]
            : [],
        draftAnswers: outcome === "skipped" ? pendingDelivery.answers : [],
        reason: outcome === "skipped" ? "Skip only the second interview" : null,
        delivery: outcome === "answered" ? deliveredAnswer : null,
        timestamp: 9,
      };
      withInterviewRangeReplies(
        [waitingInterview],
        false,
        ({ view, original, replacement, cb, read, old, evict, measure }) => {
          expect(
            answerDecodedRange(
              cb,
              view([first, second], "Two interviews on the latest record"),
              replacement(),
            ).incompleteRowIds,
          ).toEqual([]);
          expect(read()).toEqual([first, second]);
          cb.onInterviewRequested({
            kind: "interviewRequested",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            blockId: second.blockId,
            requestedAt: second.timestamp,
          });
          publishInterviewSettlement(cb, settlement);
          const current = [first, settledInterviewBlock(second, settlement)];
          expect(read()).toEqual(current);
          if (evicted) evict();
          expect(
            answerDecodedRange(cb, old, original).incompleteRowIds,
          ).toEqual([]);
          expect(read()).toEqual(evicted ? [waitingInterview] : current);
          expect(measure().proof).toBe(false);
        },
      );
    },
  );

  it.each(["current repair", "lost repair", "ambiguous repair"] as const)(
    "rechecks an ambiguous evicted opening without an ordinary gap (%s)",
    (repair) => {
      const other = {
        ...waitingInterview,
        questions: [
          { ...waitingInterview.questions[0], question: "Which region?" },
        ],
        timestamp: 7,
      };
      const first = runtimeInterviewAnswer(waitingInterview);
      const second = settledInterviewBlock(other, {
        ...pendingDelivery,
        settlementId: "other-interview",
        answers: [
          {
            ...pendingDelivery.answers[0],
            question: "Which region?",
            values: ["Europe"],
          },
        ],
        delivery: null,
        timestamp: 8,
      });
      withInterviewRangeReplies([waitingInterview], false, (fixture) => {
        const {
          view,
          original,
          cb,
          read,
          evict,
          old,
          passiveProof,
          readOrdinal,
          requests,
          window,
          measure,
        } = fixture;
        expect(answerDecodedRange(cb, old, original).incompleteRowIds).toEqual(
          [],
        );
        evict();
        const openingCount = requests.length;
        passiveProof();
        expect(requests).toHaveLength(openingCount + 1);
        const originalPassive = requests[openingCount];
        expect(originalPassive).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
        vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
        const complete = view([first, second], "Both opening bodies");
        const ordinary = readOrdinal(1);
        expect(ordinary.requestId).not.toBe(originalPassive.requestId);
        expect(
          answerDecodedRange(cb, complete, ordinary).incompleteRowIds,
        ).toEqual([]);
        expect(read()).toEqual([first, second]);
        evict();
        // Measure the surrounding rows before the ambiguous reply can start its repair.
        expect(measure().proof).toBe(false);
        const stillUnconfirmed = requests.length;
        expect(
          answerDecodedRange(cb, old, originalPassive).incompleteRowIds,
        ).toEqual([]);
        expect(read()).toEqual([waitingInterview]);
        expect(measure().proof).toBe(false);
        expect(planTranscriptHydration(window(), null, [])).toBeNull();
        expect(requests.slice(stillUnconfirmed)).toEqual([
          expect.objectContaining({ fromOrdinal: 1, toOrdinal: 1 }),
        ]);
        const retry = requests[stillUnconfirmed];
        expect(retry.requestId).not.toBe(originalPassive.requestId);
        const beforeDuplicate = window();
        answerDecodedRange(cb, old, originalPassive);
        expect(window()).toBe(beforeDuplicate);
        if (repair === "current repair") {
          answerDecodedRange(cb, complete, retry);
          expect(read()).toEqual([first, second]);
          expect(measure().proof).toBe(true);
        }
        if (repair === "ambiguous repair") {
          answerDecodedRange(cb, old, retry);
          expect(read()).toEqual([waitingInterview]);
        }
        vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        if (repair !== "current repair") {
          passiveProof();
          expect(measure().proof).toBe(false);
        }
        expect(requests).toHaveLength(stillUnconfirmed + 1);
      });
    },
  );

  it("in-place GUI answer and delivery frames survive eviction", () => {
    withInterviewRangeReplies(
      [waitingInterview],
      false,
      ({ view, original, replacement, cb, read, evict, old }) => {
        expect(
          answerDecodedRange(
            cb,
            view([waitingInterview], "Pending response"),
            replacement(),
          ).incompleteRowIds,
        ).toEqual([]);
        cb.onInterviewRequested({
          kind: "interviewRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          blockId: waitingInterview.blockId,
          requestedAt: waitingInterview.timestamp,
        });
        publishInterviewSettlement(cb, pendingDelivery);
        expect(read()).toEqual([
          settledInterviewBlock(waitingInterview, pendingDelivery),
        ]);
        const delivered = {
          ...pendingDelivery,
          delivery: deliveredAnswer,
          timestamp: 9,
        };
        publishInterviewSettlement(cb, delivered);
        const expected = settledInterviewBlock(waitingInterview, delivered);
        expect(read()).toEqual([expected]);
        evict();
        expect(answerDecodedRange(cb, old, original).incompleteRowIds).toEqual(
          [],
        );
        expect(read()).toEqual([expected]);
      },
    );
  });

  it("an identical settlement id from another source cannot import delivery", () => {
    const runtime = runtimeInterviewAnswer(waitingInterview);
    if (runtime.settlement === null)
      throw new Error("Expected runtime authority");
    const gui = settledInterviewBlock(waitingInterview, {
      ...pendingDelivery,
      settlementId: runtime.settlement.settlementId,
      delivery: deliveredAnswer,
      timestamp: 9,
    });
    withInterviewRangeReplies(
      [runtime],
      false,
      ({ view, original, replacement, cb, read, evict, old }) => {
        expect(
          answerDecodedRange(cb, view([gui], "Distinct source"), replacement())
            .incompleteRowIds,
        ).toEqual([]);
        expect(read()).toEqual([gui]);
        evict();
        expect(answerDecodedRange(cb, old, original).incompleteRowIds).toEqual(
          [],
        );
        expect(read()).toEqual([runtime]);
      },
    );
  });
  describe("cold authority", () => {
    function versionedInterviewOwner(
      messageId: string,
      turnId: string,
      block: InterviewBlock,
      blocksVersion: number,
    ): OpenMessage {
      return openAssistantMessageSchema.parse({
        ...assistantWithBlocks(messageId, 4, turnId, [
          textBlock("review-fixed-text", "Fixed assistant body"),
          block,
        ]),
        blocksVersion,
      });
    }

    function interviewDecisionEvents(
      turnId: string,
      outcome: "answered" | "skipped",
    ): {
      readonly opened: OpenChatEvent;
      readonly resolved: OpenChatEvent;
      readonly decision: InterviewSettlement;
      readonly accepted: InterviewBlock;
    } {
      const decision: InterviewSettlement = {
        ...pendingDelivery,
        outcome,
        answers: outcome === "answered" ? pendingDelivery.answers : [],
        draftAnswers: outcome === "skipped" ? pendingDelivery.answers : [],
        reason: outcome === "skipped" ? "Save the draft" : null,
        delivery: outcome === "answered" ? pendingDelivery.delivery : null,
      };
      const opened: OpenChatEvent = {
        type: "interview.requested",
        eventId: "review-read-lifetime-opened",
        timestamp: waitingInterview.timestamp,
        clientActionId: null,
        actor: null,
        message: null,
        turnId,
        messageId: null,
        queueItemId: null,
        approvalId: null,
        blockId: waitingInterview.blockId,
        severity: "info",
        metadata: null,
      };
      const resolved: OpenChatEvent = {
        ...opened,
        type:
          outcome === "answered" ? "interview.resolved" : "interview.errored",
        eventId: "review-read-lifetime-settled",
        timestamp: decision.timestamp,
        clientActionId: "review-read-lifetime-action",
        actor: { type: "user", userId: OWNER_ID },
        message:
          outcome === "answered"
            ? "Interview completed."
            : "Interview skipped.",
        turnId: null,
        severity: outcome === "answered" ? "info" : "warning",
        metadata: { interviewSettlement: decision },
      };
      return {
        opened,
        resolved,
        decision,
        accepted: settledInterviewBlock(waitingInterview, decision),
      };
    }

    function publishNamedInterviewTail(
      cb: ChatStreamCallbacks,
      source: PublishedTranscript,
      location: {
        readonly from: number;
        readonly epoch: number;
        readonly revision: number | null;
      },
    ) {
      const { from, epoch, revision } = location;
      const slice = sliceTranscriptTail(
        source.rows.slice(from),
        source.lookup,
        TRANSCRIPT_TAIL_MAX_BYTES,
        null,
      );
      const fromOrdinal = from + slice.fromOrdinal;
      const frame = windowedSnapshot({
        epoch,
        indexRevision: revision,
        rowCount: source.entries.length,
        tailFromOrdinal: fromOrdinal,
        tailMessages: slice.messages,
        accumulatedFileChangeCount: 0,
      });
      cb.onWindowedSnapshot({
        ...frame,
        snapshot: {
          ...frame.snapshot,
          tail: {
            ...slice,
            fromOrdinal,
            rowIds: [...slice.rowIds],
            messages: [...slice.messages],
            events: [...slice.events],
            incompleteRowIds: [...slice.incompleteRowIds],
          },
        },
      });
      return { ...slice, fromOrdinal };
    }

    function emitInterviewDecision(
      cb: ChatStreamCallbacks,
      resolved: OpenChatEvent,
      decision: InterviewSettlement,
    ): void {
      cb.onInterviewRequested({
        kind: "interviewRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        requestedAt: waitingInterview.timestamp,
        blockId: waitingInterview.blockId,
      });
      cb.onEventAppended({
        kind: "eventAppended",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        event: resolved,
      });
      publishInterviewSettlement(cb, decision);
    }

    function evictInterviewAfterAppend(
      harness: WindowedHarness,
      append: PublishedTranscript,
      owner: string,
    ): void {
      const cb = harness.callbacks();
      const window = () => harness.handle.store.getState().transcriptWindow;
      // The append leaves the old inline span outside the protected tail.
      const requestOffset = harness.rangeRequests.length;
      const before = window();
      cb.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: before.epoch,
        indexRevision: before.indexRevision + 1,
        rowCount: append.entries.length,
        changes: [{ type: "appended", entries: append.entries.slice(-1) }],
      });
      expect(window().rowCount).toBe(append.entries.length);
      evictInterviewRecords(harness, [owner]);
      if (harness.rangeRequests.length === requestOffset)
        vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
      expect(harness.rangeRequests).toHaveLength(requestOffset + 1);
      const newTail = latestRequest(harness);
      const last = append.entries.length - 1;
      expect(newTail).toMatchObject({ fromOrdinal: last, toOrdinal: last });
      expect(answerDecodedRange(cb, append, newTail).incompleteRowIds).toEqual(
        [],
      );
      const afterRetirement = window();
      answerDecodedRange(cb, append, newTail);
      expect(window()).toBe(afterRetirement);
    }

    it.each([
      { lifetime: "never", outcome: "answered", seat: "held", body: "pending" },
      { lifetime: "never", outcome: "answered", seat: "held", body: "current" },
      {
        lifetime: "never",
        outcome: "skipped",
        seat: "evicted",
        body: "pending",
      },
      {
        lifetime: "never",
        outcome: "skipped",
        seat: "evicted",
        body: "current",
      },
      {
        lifetime: "retired",
        outcome: "answered",
        seat: "evicted",
        body: "pending",
      },
      {
        lifetime: "retired",
        outcome: "answered",
        seat: "evicted",
        body: "current",
      },
      {
        lifetime: "retired",
        outcome: "skipped",
        seat: "held",
        body: "pending",
      },
      {
        lifetime: "retired",
        outcome: "skipped",
        seat: "held",
        body: "current",
      },
      {
        lifetime: "open",
        outcome: "answered",
        seat: "evicted",
        body: "pending",
      },
      { lifetime: "open", outcome: "skipped", seat: "held", body: "pending" },
      {
        lifetime: "never",
        outcome: "answered",
        seat: "held",
        body: "pending through range",
      },
      {
        lifetime: "retired",
        outcome: "skipped",
        seat: "evicted",
        body: "pending through range",
      },
      {
        lifetime: "never",
        outcome: "skipped",
        seat: "evicted",
        body: "different record",
      },
    ] as const)(
      "retains a live $outcome through a $body named tail ($lifetime read, $seat)",
      ({ lifetime, outcome, seat, body }) => {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "performance"],
        });
        const harness = createWindowedHarness();
        try {
          const owner = "review-read-lifetime-owner";
          const turn = "review-read-lifetime-turn";
          const reader = userMessage("review-read-lifetime-reader", 3);
          const tail = userMessage("review-read-lifetime-tail", 6);
          const largePrefix = assistantWithBlocks(
            "review-unchanged-prefix",
            2,
            "review-unchanged-prefix-turn",
            [
              textBlock(
                "review-unchanged-prefix-text",
                "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
              ),
            ],
          );
          const appended = userMessage("review-read-lifetime-append", 8);
          const { opened, resolved, decision, accepted } =
            interviewDecisionEvents(turn, outcome);
          const source = (
            block: InterviewBlock,
            events: OpenChatEvent[],
            next: OpenMessage[],
          ) =>
            transcriptWithEvents(
              [
                largePrefix,
                reader,
                versionedInterviewOwner(
                  owner,
                  turn,
                  block,
                  block === accepted ? 4 : 3,
                ),
                tail,
                ...next,
              ],
              null,
              events,
            );
          const initial = source(waitingInterview, [opened], []);
          const cb = harness.callbacks();
          const store = harness.handle.store;
          const window = () => store.getState().transcriptWindow;
          const assistant = initial.entries[2].rowId;
          const indexProof = () =>
            currentWindowCanProveRow(window(), window(), {
              ordinal: 2,
              key: assistant,
              model: { id: assistant },
            });
          publishTail(harness, initial, null, true);
          deliverChunk(cb, 0, initial.entries, true);
          expect(window().skeletonComplete).toBe(true);
          publishTail(harness, initial, window().indexRevision, true);
          expect(indexProof()).toBe(true);
          expect(store.getState().activeTurn).toBeNull();
          expect(interviewInStore(harness, owner)).toEqual(waitingInterview);
          expect(harness.rangeRequests).toHaveLength(0);

          const earlier =
            lifetime === "never" ? null : readInterviewRange(harness, 0);
          emitInterviewDecision(cb, resolved, decision);
          expect(interviewInStore(harness, owner)).toEqual(accepted);
          expect(window().passiveFollowBodyFences.size).toBe(0);
          expect(harness.rangeRequests).toHaveLength(earlier === null ? 0 : 1);
          if (lifetime === "retired") {
            const closed = latestRequest(harness);
            expect(
              answerDecodedRange(cb, initial, closed).incompleteRowIds,
            ).toEqual([]);
            const afterRetirement = window();
            answerDecodedRange(cb, initial, closed);
            expect(window()).toBe(afterRetirement);
            expect(harness.rangeRequests).toEqual([closed]);
          }

          if (seat === "evicted")
            evictInterviewAfterAppend(
              harness,
              source(waitingInterview, [opened], [appended]),
              owner,
            );

          const stage = window();
          expect(stage.skeletonComplete).toBe(true);
          expect(stage.passiveFollowBodyFences.size).toBe(0);
          const suffix = seat === "evicted" ? [appended] : [];
          const pending = source(waitingInterview, [opened, resolved], suffix);
          const current = source(accepted, [opened, resolved], suffix);
          const replacementId = "replacement-interview-owner";
          let publication = body === "current" ? current : pending;
          if (body === "different record")
            publication = transcriptWithEvents(
              [...pending.lookup.messagesById.values()].map((record) =>
                record.messageId === owner
                  ? { ...record, messageId: replacementId }
                  : record,
              ),
              null,
              [opened, resolved],
            );
          expect(pending.entries[2].bodyDigest).not.toBe(
            stage.skeleton[2]?.bodyDigest,
          );
          const publish = (view: PublishedTranscript) =>
            publishNamedInterviewTail(cb, view, {
              from: 2,
              epoch: stage.epoch,
              revision: window().indexRevision,
            });
          const served = publish(publication);
          expect(served.fromOrdinal).toBe(2);
          expect(served.incompleteRowIds).toEqual([]);
          expect(served.rowIds).toContain(assistant);
          expect(served.events).toContainEqual(resolved);
          expect(window().indexRevision).toBe(stage.indexRevision);

          if (seat === "evicted")
            expect(
              answerDecodedRange(cb, initial, readInterviewRange(harness, 1))
                .incompleteRowIds,
            ).toEqual([]);
          const observedDecision = () => {
            const measured = measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              assistant,
            );
            return {
              installed: interviewInStore(
                harness,
                body === "different record" ? replacementId : owner,
              ),
              indexed: indexProof(),
              measured: measured.proof,
              rendered: measured.interviews,
              fence: window().passiveFollowBodyFences.get(2),
            };
          };
          const initialDecision = observedDecision();
          const confirmed = body === "current" || body === "different record";
          const installed =
            body === "different record" ? waitingInterview : accepted;
          const expected = {
            installed,
            indexed: confirmed,
            measured: confirmed,
            rendered: [
              { outcome: installed.outcome, status: installed.status },
            ],
            fence: confirmed ? undefined : assistant,
          };
          if (body === "pending through range") {
            store
              .getState()
              .reportVisibleTranscriptRange({ fromOrdinal: 2, toOrdinal: 3 });
            const beforeUpdate = harness.rangeRequests.length;
            cb.onIndexChanged({
              kind: "indexChanged",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              epoch: stage.epoch,
              indexRevision: stage.indexRevision + 1,
              rowCount: pending.entries.length,
              changes: [
                {
                  type: "updated",
                  entries: [{ ordinal: 2, entry: pending.entries[2] }],
                },
              ],
            });
            expect(harness.rangeRequests).toHaveLength(beforeUpdate + 1);
            expect(window().skeleton[2]?.bodyDigest).toBe(
              pending.entries[2].bodyDigest,
            );
            const ranged = latestRequest(harness);
            expect(ranged.fromOrdinal).toBeLessThanOrEqual(2);
            expect(ranged.toOrdinal).toBeGreaterThanOrEqual(2);
            expect(
              answerDecodedRange(cb, pending, ranged).incompleteRowIds,
            ).toEqual([]);
            expect(observedDecision()).toEqual(expected);
            const passiveOffset = harness.rangeRequests.length;
            store.getState().requestPassiveFollowBodyProof(2, reader.messageId);
            expect(harness.rangeRequests).toHaveLength(passiveOffset + 1);
            const passive = latestRequest(harness);
            expect(passive).toMatchObject({ fromOrdinal: 2, toOrdinal: 2 });
            expect(
              answerDecodedRange(cb, pending, passive).incompleteRowIds,
            ).toEqual([]);
            expect(observedDecision()).toEqual(expected);
            vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
            store.getState().requestPassiveFollowBodyProof(2, reader.messageId);
            expect(harness.rangeRequests).toHaveLength(passiveOffset + 1);
            publish(current);
            expect(observedDecision()).toEqual({
              ...expected,
              indexed: true,
              measured: true,
              fence: undefined,
            });
          }
          expect(initialDecision).toEqual(expected);

          if (body === "current") {
            // A confirmed fact cannot challenge a later, different opening in the same record.
            const opening = {
              ...waitingInterview,
              blockId: "next-interview-opening",
            };
            const next = source(opening, [], suffix);
            const later = transcriptWithEvents(
              [...next.lookup.messagesById.values()].map((record) =>
                record.role === "assistant" && record.messageId === owner
                  ? { ...record, blocksVersion: 5 }
                  : record,
              ),
              null,
              [],
            );
            publish(later);
            expect(
              blockOf(
                store
                  .getState()
                  .messages.find(({ messageId }) => messageId === owner),
                opening.blockId,
              ),
            ).toEqual(opening);
            expect(indexProof()).toBe(true);
            expect(window().passiveFollowBodyFences.has(2)).toBe(false);
          }
        } finally {
          harness.handle.dispose();
          vi.useRealTimers();
        }
      },
    );

    function answerRebuildProofRead(
      harness: WindowedHarness,
      source: PublishedTranscript,
      ordinal: number,
      reader: string,
    ): boolean {
      const offset = harness.rangeRequests.length;
      harness.handle.store
        .getState()
        .requestPassiveFollowBodyProof(ordinal, reader);
      if (harness.rangeRequests.length === offset) return false;
      expect(harness.rangeRequests).toHaveLength(offset + 1);
      const reply = latestRequest(harness);
      expect(reply.fromOrdinal).toBeLessThanOrEqual(ordinal);
      expect(reply.toOrdinal).toBeGreaterThanOrEqual(ordinal);
      expect(
        answerDecodedRange(harness.callbacks(), source, reply).incompleteRowIds,
      ).toEqual([]);
      return true;
    }

    function requestInterviewRebuild(
      harness: WindowedHarness,
      source: PublishedTranscript,
      epoch: number,
      restart: "same epoch" | "requested" | "reindexed" | "new epoch",
    ): void {
      if (restart === "same epoch") return;
      const store = harness.handle.store;
      const stage = store.getState().transcriptWindow;
      const before = harness.resnapshotCount();
      harness.callbacks().onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch,
        rowCount: source.entries.length,
        indexRevision: stage.indexRevision + (restart === "reindexed" ? 1 : 2),
        changes:
          restart === "reindexed"
            ? [{ type: "reindexed" }]
            : [
                {
                  type: "updated",
                  entries: [{ ordinal: 2, entry: source.entries[2] }],
                },
              ],
      });
      expect(harness.resnapshotCount()).toBe(before + 1);
      expect(store.getState().transcriptWindow).toMatchObject({
        epoch,
        invalidated: true,
      });
    }

    function completeInterviewRebuild(
      harness: WindowedHarness,
      source: PublishedTranscript,
      input: {
        readonly epoch: number;
        readonly oldRequest: ChatLoadRangeRequest | null;
        readonly readerId: string;
      },
    ): void {
      const cb = harness.callbacks();
      const window = () => harness.handle.store.getState().transcriptWindow;
      cb.onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: input.epoch,
          fromOrdinal: 0,
          entries: [...source.entries],
          isFinal: true,
        },
      });
      expect(window().skeletonComplete).toBe(true);
      if (input.oldRequest !== null) {
        const rebuilt = window();
        const reply = answerDecodedRange(cb, source, input.oldRequest);
        expect(reply.incompleteRowIds).toEqual([]);
        expect(window()).toBe(rebuilt);
      }

      const from = window().passiveFollowBodyFences.has(1) ? 1 : 2;
      answerRebuildProofRead(harness, source, from, input.readerId);
    }

    it.each([
      ...(["answered", "skipped"] as const).flatMap((outcome) =>
        [false, true].map((unrelatedRead) => ({
          outcome,
          body: "pending" as const,
          unrelatedRead,
        })),
      ),
      { outcome: "answered", body: "current", unrelatedRead: false },
      { outcome: "skipped", body: "different owner", unrelatedRead: true },
    ] as const)(
      "checks a concrete $body tail during index recovery after a live $outcome (unrelated read=$unrelatedRead)",
      ({ outcome, body, unrelatedRead }) => {
        const harness = createWindowedHarness();
        try {
          const cb = harness.callbacks();
          const store = harness.handle.store;
          const window = () => store.getState().transcriptWindow;
          const owner = "concrete-rebuild-owner";
          const turn = "concrete-rebuild-turn";
          const reader = userMessage("concrete-rebuild-reader", 3);
          const tail = userMessage("concrete-rebuild-tail", 6);
          const prefix = assistantWithBlocks(
            "concrete-rebuild-prefix",
            2,
            "concrete-rebuild-prefix-turn",
            [
              textBlock(
                "concrete-rebuild-prefix-text",
                "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
              ),
            ],
          );
          const { opened, resolved, decision, accepted } =
            interviewDecisionEvents(turn, outcome);
          const source = (
            messageId: string,
            block: InterviewBlock,
            events: OpenChatEvent[],
          ) =>
            transcriptWithEvents(
              [
                prefix,
                reader,
                versionedInterviewOwner(
                  messageId,
                  turn,
                  block,
                  block === accepted ? 4 : 3,
                ),
                tail,
              ],
              null,
              events,
            );
          const sameOwner = body !== "different owner";
          const publishedOwner = sameOwner
            ? owner
            : "replacement-concrete-rebuild-owner";
          const initial = source(owner, waitingInterview, [opened]);
          const current = source(owner, accepted, [opened, resolved]);
          const publication =
            body === "current"
              ? current
              : source(
                  publishedOwner,
                  waitingInterview,
                  sameOwner ? [opened, resolved] : [opened],
                );
          const rowId = initial.entries[2].rowId;
          const observe = () => {
            const suffix = measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              rowId,
            );
            return {
              installed: interviewInStore(harness, publishedOwner),
              rendered: suffix.interviews,
              indexed: currentWindowCanProveRow(window(), window(), {
                ordinal: 2,
                key: rowId,
                model: { id: rowId },
              }),
              measured: suffix.proof,
            };
          };

          publishTail(harness, initial, null, true);
          deliverChunk(cb, 0, initial.entries, true);
          publishTail(harness, initial, window().indexRevision, true);
          expect(observe().measured).toBe(true);
          expect(harness.rangeRequests).toHaveLength(0);
          const oldRequest = unrelatedRead
            ? readInterviewRange(harness, 0)
            : null;
          const epoch = window().epoch;
          requestInterviewRebuild(harness, publication, epoch, "requested");
          const revision = window().indexRevision;
          emitInterviewDecision(cb, resolved, decision);
          expect(interviewInStore(harness, owner)).toEqual(accepted);

          const concrete = publishNamedInterviewTail(cb, publication, {
            from: 0,
            epoch,
            revision,
          });
          expect(concrete.rowIds).toContain(rowId);
          expect(concrete.incompleteRowIds).toEqual([]);
          expect(
            concrete.events.some(({ eventId }) => eventId === resolved.eventId),
          ).toBe(sameOwner);
          expect(window()).toMatchObject({
            invalidated: false,
            skeletonComplete: false,
            indexRevision: revision,
          });
          const atConcrete = observe();

          publishNamedInterviewTail(cb, publication, {
            from: 0,
            epoch,
            revision: null,
          });
          const atRebuild = observe();
          completeInterviewRebuild(harness, publication, {
            epoch,
            oldRequest,
            readerId: reader.messageId,
          });
          const afterRead = observe();

          const installed = sameOwner ? accepted : waitingInterview;
          const beforeProof = {
            installed,
            rendered: [
              { outcome: installed.outcome, status: installed.status },
            ],
            indexed: false,
            measured: false,
          };
          expect(atRebuild).toEqual(beforeProof);
          if (body === "pending") {
            publishNamedInterviewTail(cb, current, {
              from: 2,
              epoch,
              revision: window().indexRevision,
            });
            expect(observe()).toEqual({
              ...beforeProof,
              indexed: true,
              measured: true,
            });
          }
          expect(afterRead).toEqual({
            ...beforeProof,
            indexed: body !== "pending",
            measured: body !== "pending",
          });
          expect(atConcrete).toEqual(beforeProof);
        } finally {
          harness.handle.dispose();
        }
      },
    );

    const beforeRebuildDecisions = [
      {
        outcome: "answered",
        seat: "held",
        body: "pending",
        restart: "same epoch",
      },
      {
        outcome: "skipped",
        seat: "held",
        body: "pending",
        restart: "same epoch",
      },
      {
        outcome: "answered",
        seat: "evicted",
        body: "pending",
        restart: "same epoch",
      },
      {
        outcome: "skipped",
        seat: "evicted",
        body: "pending",
        restart: "same epoch",
      },
      {
        outcome: "answered",
        seat: "held",
        body: "pending",
        restart: "requested",
      },
      {
        outcome: "skipped",
        seat: "held",
        body: "pending",
        restart: "requested",
      },
      {
        outcome: "answered",
        seat: "evicted",
        body: "pending",
        restart: "requested",
      },
      {
        outcome: "skipped",
        seat: "evicted",
        body: "pending",
        restart: "requested",
      },
      {
        outcome: "answered",
        seat: "held",
        body: "current",
        restart: "requested",
      },
      {
        outcome: "skipped",
        seat: "evicted",
        body: "current",
        restart: "same epoch",
      },
      {
        outcome: "answered",
        seat: "evicted",
        body: "pending",
        restart: "new epoch",
      },
      {
        outcome: "skipped",
        seat: "evicted",
        body: "different owner",
        restart: "same epoch",
      },
    ] as const;

    const duringRebuildDecisions = [
      ...(["requested", "reindexed"] as const).flatMap((restart) =>
        (["answered", "skipped"] as const).flatMap((outcome) =>
          [false, true].map((unrelatedRead) => ({
            outcome,
            restart,
            body: "pending" as const,
            decisionAt: "void" as const,
            unrelatedRead,
          })),
        ),
      ),
      {
        outcome: "answered",
        restart: "requested",
        body: "current",
        decisionAt: "void",
        unrelatedRead: false,
      },
      {
        outcome: "skipped",
        restart: "reindexed",
        body: "current",
        decisionAt: "void",
        unrelatedRead: true,
      },
      {
        outcome: "answered",
        restart: "reindexed",
        body: "pending",
        decisionAt: "skeleton",
        unrelatedRead: false,
      },
      {
        outcome: "skipped",
        restart: "requested",
        body: "pending",
        decisionAt: "skeleton",
        unrelatedRead: true,
      },
      {
        outcome: "answered",
        restart: "new epoch",
        body: "pending",
        decisionAt: "void",
        unrelatedRead: true,
      },
      {
        outcome: "skipped",
        restart: "reindexed",
        body: "different owner",
        decisionAt: "void",
        unrelatedRead: false,
      },
    ] as const;

    it.each([
      ...beforeRebuildDecisions.map((test) => ({
        ...test,
        decisionAt: "before" as const,
        unrelatedRead: test.restart === "requested",
      })),
      ...duringRebuildDecisions.map((test) => ({
        ...test,
        seat: "held" as const,
      })),
    ])(
      "checks a $body rebuild tail for a live $outcome (decision=$decisionAt, $restart, $seat, unrelated read=$unrelatedRead)",
      ({ outcome, seat, body, restart, decisionAt, unrelatedRead }) => {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "performance"],
        });
        const harness = createWindowedHarness();
        try {
          const owner = "review-read-lifetime-owner";
          const turn = "review-read-lifetime-turn";
          const reader = userMessage("review-read-lifetime-reader", 3);
          const tail = userMessage("review-read-lifetime-tail", 6);
          const largePrefix = assistantWithBlocks(
            "review-unchanged-prefix",
            2,
            "review-unchanged-prefix-turn",
            [
              textBlock(
                "review-unchanged-prefix-text",
                "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
              ),
            ],
          );
          const appended = userMessage("review-read-lifetime-append", 8);
          const { opened, resolved, decision, accepted } =
            interviewDecisionEvents(turn, outcome);
          const source = (
            block: InterviewBlock,
            events: OpenChatEvent[],
            next: OpenMessage[],
          ) =>
            transcriptWithEvents(
              [
                largePrefix,
                reader,
                versionedInterviewOwner(
                  owner,
                  turn,
                  block,
                  block === accepted ? 4 : 3,
                ),
                tail,
                ...next,
              ],
              null,
              events,
            );
          const initial = source(waitingInterview, [opened], []);
          const cb = harness.callbacks();
          const store = harness.handle.store;
          const window = () => store.getState().transcriptWindow;
          const assistant = initial.entries[2].rowId;
          const indexProof = () =>
            currentWindowCanProveRow(window(), window(), {
              ordinal: 2,
              key: assistant,
              model: { id: assistant },
            });
          publishTail(harness, initial, null, true);
          deliverChunk(cb, 0, initial.entries, true);
          expect(window().skeletonComplete).toBe(true);
          publishTail(harness, initial, window().indexRevision, true);
          expect(indexProof()).toBe(true);
          expect(store.getState().activeTurn).toBeNull();
          expect(interviewInStore(harness, owner)).toEqual(waitingInterview);
          expect(harness.rangeRequests).toHaveLength(0);

          const settleInterview = () => {
            expect(interviewInStore(harness, owner)).toEqual(waitingInterview);
            emitInterviewDecision(cb, resolved, decision);
            expect(interviewInStore(harness, owner)).toEqual(accepted);
          };
          if (decisionAt === "before") {
            settleInterview();
            expect(window().passiveFollowBodyFences.size).toBe(0);
            expect(harness.rangeRequests).toHaveLength(0);
          }

          if (seat === "evicted")
            evictInterviewAfterAppend(
              harness,
              source(waitingInterview, [opened], [appended]),
              owner,
            );

          const stage = window();
          const epoch = restart === "new epoch" ? stage.epoch + 1 : stage.epoch;
          const sameOwner = body !== "different owner";
          const sameAuthority = sameOwner && epoch === stage.epoch;
          const suffix = seat === "evicted" ? [appended] : [];
          const pending = source(waitingInterview, [opened, resolved], suffix);
          const current = source(accepted, [opened, resolved], suffix);
          const replacementId = "rebuild-interview-owner";
          let publication = body === "current" ? current : pending;
          if (!sameOwner)
            publication = transcriptWithEvents(
              [...pending.lookup.messagesById.values()].map((record) =>
                record.messageId === owner
                  ? { ...record, messageId: replacementId }
                  : record,
              ),
              null,
              [opened, resolved],
            );

          const oldRequest = unrelatedRead
            ? readInterviewRange(harness, 0)
            : null;
          requestInterviewRebuild(harness, publication, epoch, restart);
          if (decisionAt === "void") settleInterview();

          const packed = publishNamedInterviewTail(cb, publication, {
            from: 0,
            epoch,
            revision: null,
          });
          expect(packed.rowIds).toContain(assistant);
          expect(packed.events).toContainEqual(resolved);
          expect(packed.incompleteRowIds).toEqual([]);
          expect(window().epoch).toBe(epoch);
          expect(window().skeletonComplete).toBe(false);
          if (decisionAt === "skeleton") settleInterview();
          const installedAtSnapshot = interviewInStore(
            harness,
            sameOwner ? owner : replacementId,
          );
          completeInterviewRebuild(harness, publication, {
            epoch,
            oldRequest,
            readerId: reader.messageId,
          });
          const observed = () => ({
            installed: interviewInStore(
              harness,
              sameOwner ? owner : replacementId,
            ),
            indexed: indexProof(),
            measured: measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              assistant,
            ).proof,
            fence: window().passiveFollowBodyFences.get(2),
          });
          const afterRestream = observed();
          const stale = body === "pending" && sameAuthority;
          if (stale) {
            answerRebuildProofRead(harness, publication, 2, reader.messageId);
            const requests = harness.rangeRequests.length;
            vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
            expect(harness.rangeRequests).toHaveLength(requests);
            expect(
              answerRebuildProofRead(harness, publication, 2, reader.messageId),
            ).toBe(false);
            publishNamedInterviewTail(cb, current, {
              from: 2,
              epoch,
              revision: window().indexRevision,
            });
            expect(observed()).toEqual({
              installed: accepted,
              indexed: true,
              measured: true,
              fence: undefined,
            });
          }
          const installed = sameAuthority ? accepted : waitingInterview;
          expect(afterRestream).toEqual({
            installed,
            indexed: !stale,
            measured: !stale,
            fence: stale ? assistant : undefined,
          });
          expect(installedAtSnapshot).toEqual(installed);
        } finally {
          harness.handle.dispose();
          vi.useRealTimers();
        }
      },
    );

    it.each([
      { outcome: "answered", body: "pending" },
      { outcome: "answered", body: "current" },
      { outcome: "skipped", body: "pending" },
      { outcome: "skipped", body: "current" },
    ] as const)(
      "a named $body tail checks a live $outcome before the first fence",
      ({ outcome, body }) => {
        withInterviewRangeReplies(
          [waitingInterview],
          false,
          ({
            cb,
            old,
            view,
            replacement,
            read,
            evict,
            measure,
            window,
            original,
            passiveProof,
            readOrdinal,
            requests,
          }) => {
            const decision = {
              ...pendingDelivery,
              outcome,
              answers: outcome === "answered" ? pendingDelivery.answers : [],
              draftAnswers:
                outcome === "skipped" ? pendingDelivery.answers : [],
              reason: outcome === "skipped" ? "Save the draft for later" : null,
              delivery:
                outcome === "answered" ? pendingDelivery.delivery : null,
            };
            const accepted = settledInterviewBlock(waitingInterview, decision);
            const opened: OpenChatEvent = {
              type: "interview.requested",
              eventId: "cold-before-fence-request",
              timestamp: waitingInterview.timestamp,
              clientActionId: null,
              actor: null,
              message: null,
              turnId: "review-interview-turn",
              messageId: null,
              queueItemId: null,
              approvalId: null,
              blockId: waitingInterview.blockId,
              severity: "info",
              metadata: null,
            };
            const resolved: OpenChatEvent = {
              ...opened,
              type: "interview.resolved",
              eventId: "cold-before-fence-resolution",
              turnId: null,
              timestamp: decision.timestamp,
              metadata: { interviewSettlement: decision },
            };
            const openingRange = replacement();
            expect(openingRange.requestId).not.toBe(original.requestId);
            expect(
              answerDecodedRange(cb, old, openingRange).incompleteRowIds,
            ).toEqual([]);
            cb.onInterviewRequested({
              kind: "interviewRequested",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              requestedAt: waitingInterview.timestamp,
              blockId: waitingInterview.blockId,
            });
            for (const event of [opened, resolved]) {
              cb.onEventAppended({
                kind: "eventAppended",
                hasBinaryPayload: false,
                epicId: EPIC_ID,
                chatId: CHAT_ID,
                event,
              });
            }
            publishInterviewSettlement(cb, decision);
            expect(read()).toEqual([accepted]);
            evict();
            const stage = window();
            expect(stage.skeletonComplete).toBe(true);
            expect(stage.passiveFollowBodyFences.has(1)).toBe(false);

            const publication = (
              block: InterviewBlock,
              later: OpenMessage | null,
            ) => {
              const projected = view([block], "Original sibling");
              // A shorter later row lets this bounded snapshot include the
              // interview that was outside the initial tail.
              const messages = [...projected.lookup.messagesById.values()].map(
                (message) =>
                  message.role === "assistant" &&
                  message.messageId === "review-gap"
                    ? {
                        ...message,
                        blocks: [textBlock("review-bulk", "Shorter tail")],
                      }
                    : message,
              );
              if (later !== null) messages.push(later);
              return transcriptWithEvents(messages, null, [opened, resolved]);
            };
            const auxiliary = (source: PublishedTranscript) => {
              const slice = sliceTranscriptTail(
                source.rows,
                source.lookup,
                TRANSCRIPT_TAIL_MAX_BYTES,
                null,
              );
              expect(slice.rowIds).toContain(old.entries[1].rowId);
              expect(slice.incompleteRowIds).toEqual([]);
              expect(slice.events.map(({ eventId }) => eventId)).toContain(
                resolved.eventId,
              );
              const frame = windowedSnapshot({
                epoch: stage.epoch,
                indexRevision: window().indexRevision,
                rowCount: source.entries.length,
                tailFromOrdinal: slice.fromOrdinal,
                tailMessages: slice.messages,
                accumulatedFileChangeCount: 0,
              });
              cb.onWindowedSnapshot({
                ...frame,
                snapshot: {
                  ...frame.snapshot,
                  tail: {
                    ...slice,
                    rowIds: [...slice.rowIds],
                    messages: [...slice.messages],
                    events: [...slice.events],
                    incompleteRowIds: [...slice.incompleteRowIds],
                  },
                },
              });
            };
            const pending = publication(waitingInterview, null);
            const current = publication(accepted, null);
            expect(pending.entries[1].bodyDigest).not.toBe(
              stage.skeleton[1]?.bodyDigest,
            );
            auxiliary(body === "current" ? current : pending);
            expect(window().indexRevision).toBe(stage.indexRevision);
            expect({
              proof: measure().proof,
              installed: read(),
              fence: window().passiveFollowBodyFences.get(1),
            }).toEqual({
              proof: body === "current",
              installed: [accepted],
              fence: body === "current" ? undefined : old.entries[1].rowId,
            });
            if (body === "pending") {
              // The snapshot is the first challenge. Retiring the old read
              // cannot retire the decision while the snapshot stays fenced.
              expect(
                answerDecodedRange(cb, pending, original).incompleteRowIds,
              ).toEqual([]);
              expect(read()).toEqual([accepted]);
              expect(measure().proof).toBe(false);
              const offset = requests.length;
              passiveProof();
              expect(requests).toHaveLength(offset + 1);
              const reread = requests[offset];
              expect(reread).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
              expect(
                answerDecodedRange(cb, pending, reread).incompleteRowIds,
              ).toEqual([]);
              expect(read()).toEqual([accepted]);
              vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
              passiveProof();
              expect(requests).toHaveLength(offset + 1);
              expect(window().passiveFollowBodyFences.get(1)).toBe(
                old.entries[1].rowId,
              );

              // The append leaves the old inline span outside the protected tail.
              const later = userMessage("cold-before-fence-later", 7);
              const appended = publication(waitingInterview, later);
              const beforeAppend = requests.length;
              cb.onIndexChanged({
                kind: "indexChanged",
                hasBinaryPayload: false,
                epicId: EPIC_ID,
                chatId: CHAT_ID,
                epoch: stage.epoch,
                indexRevision: stage.indexRevision + 1,
                rowCount: appended.entries.length,
                changes: [
                  { type: "appended", entries: appended.entries.slice(-1) },
                ],
              });
              expect(requests).toHaveLength(beforeAppend + 1);
              const tailRead = requests[beforeAppend];
              expect(tailRead).toMatchObject({ fromOrdinal: 4, toOrdinal: 4 });
              evict();
              answerDecodedRange(cb, appended, tailRead);
              const find = readOrdinal(1);
              expect(
                answerDecodedRange(cb, appended, find).incompleteRowIds,
              ).toEqual([]);
              expect(read()).toEqual([accepted]);
              expect(window().passiveFollowBodyFences.get(1)).toBe(
                old.entries[1].rowId,
              );

              auxiliary(publication(accepted, later));
              expect(read()).toEqual([accepted]);
              expect(measure().proof).toBe(true);
              expect(window().passiveFollowBodyFences.has(1)).toBe(false);
              const confirmed = window();
              answerDecodedRange(cb, pending, reread);
              expect(window()).toBe(confirmed);
            }
          },
        );
      },
    );

    it.each([
      { outcome: "answered", feed: "range", body: "pending" },
      { outcome: "skipped", feed: "range", body: "pending" },
      { outcome: "answered", feed: "range", body: "current" },
      { outcome: "skipped", feed: "range", body: "current" },
      { outcome: "answered", feed: "snapshot", body: "pending" },
      { outcome: "skipped", feed: "snapshot", body: "pending" },
    ] as const)(
      "retains the $outcome interview while a $body $feed checks the indexed body",
      ({ outcome, feed, body }) => {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "performance"],
        });
        const harness = createWindowedHarness();
        try {
          const reader = userMessage("fenced-reader", 1);
          const owner = "fenced-assistant";
          const tail = userMessage("fenced-tail", 6);
          const gap = assistantWithBlocks("fenced-gap", 5, "fenced-gap-turn", [
            textBlock(
              "fenced-gap-text",
              "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
            ),
          ]);
          const decision: InterviewSettlement = {
            ...pendingDelivery,
            outcome,
            answers: outcome === "answered" ? pendingDelivery.answers : [],
            draftAnswers: outcome === "skipped" ? pendingDelivery.answers : [],
            reason: outcome === "skipped" ? "Keep the draft" : null,
            delivery: outcome === "answered" ? deliveredAnswer : null,
          };
          const accepted = settledInterviewBlock(waitingInterview, decision);
          const view = (
            interview: InterviewBlock,
            text: string,
            version: number,
          ) =>
            transcript(
              [
                reader,
                openAssistantMessageSchema.parse({
                  ...assistantWithBlocks(owner, 2, "fenced-turn", [
                    textBlock("fenced-text", text),
                    interview,
                  ]),
                  blocksVersion: version,
                }),
                gap,
                tail,
              ],
              null,
            );
          const warm = view(waitingInterview, "Old text", 1);
          const pending = view(waitingInterview, "Indexed text", 2);
          const current = view(accepted, "Indexed text", 3);
          const cb = harness.callbacks();
          const store = harness.handle.store;
          const window = () => store.getState().transcriptWindow;
          const installed = () => {
            const record = window().records.messages.get(owner)?.record;
            if (record?.role !== "assistant")
              throw new Error("Missing assistant");
            return record.blocks.find(
              (block): block is InterviewBlock => block.type === "interview",
            );
          };
          openConfirmedTranscript(harness, warm);
          expect(
            answerDecodedRange(cb, warm, readInterviewRange(harness, 1))
              .incompleteRowIds,
          ).toEqual([]);
          publishTail(harness, pending, null, true);
          deliverChunk(cb, 0, pending.entries, true);
          const rowId = pending.entries[1].rowId;
          const proof = () =>
            currentWindowCanProveRow(window(), window(), {
              ordinal: 1,
              key: rowId,
              model: { id: rowId },
            });
          expect(window().passiveFollowBodyFences.get(1)).toBe(rowId);
          const beginProof = () => {
            const rangeCount = harness.rangeRequests.length;
            store.getState().requestPassiveFollowBodyProof(1, reader.messageId);
            const original = latestRequest(harness);
            expect(harness.rangeRequests).toHaveLength(rangeCount + 1);
            expect(original).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
            return original;
          };
          const original = feed === "range" ? beginProof() : null;

          cb.onInterviewRequested({
            kind: "interviewRequested",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            requestedAt: waitingInterview.timestamp,
            blockId: waitingInterview.blockId,
          });
          expect(installed()).toEqual(waitingInterview);
          publishInterviewSettlement(cb, decision);
          expect(installed()).toEqual(accepted);

          if (original === null) {
            const publish = (source: PublishedTranscript) => {
              const records = [...source.lookup.messagesById.values()].map(
                (record) =>
                  record.role === "assistant" &&
                  record.messageId === gap.messageId
                    ? {
                        ...record,
                        blocks: [textBlock("fenced-gap-text", "Shorter tail")],
                      }
                    : record,
              );
              publishTail(
                harness,
                transcript(records, null),
                window().indexRevision,
                true,
              );
            };
            publish(pending);
            expect(installed()).toEqual(accepted);
            expect(
              measuredAssistantSuffix(store.getState(), reader.messageId, rowId)
                .proof,
            ).toBe(false);
            publish(current);
            expect(installed()).toEqual(accepted);
            expect(
              measuredAssistantSuffix(store.getState(), reader.messageId, rowId)
                .proof,
            ).toBe(true);
            expect(window().passiveFollowBodyFences.has(1)).toBe(false);
            return;
          }
          const retryCount = harness.rangeRequests.length;
          expect(
            answerDecodedRange(cb, pending, original).incompleteRowIds,
          ).toEqual([]);
          expect(installed()).toEqual(accepted);
          expect(proof()).toBe(false);
          expect(window().passiveFollowBodyFences.get(1)).toBe(rowId);
          expect(harness.rangeRequests).toHaveLength(retryCount + 1);
          const retry = latestRequest(harness);
          expect(retry.requestId).not.toBe(original.requestId);
          expect(retry).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
          evictInterviewRecords(harness, [owner]);

          const confirmed = body === "current";
          expect(
            answerDecodedRange(cb, confirmed ? current : pending, retry)
              .incompleteRowIds,
          ).toEqual([]);
          for (const ordinal of [0, 2, 3]) {
            const key = current.entries[ordinal].rowId;
            if (
              currentWindowCanProveRow(window(), window(), {
                ordinal,
                key,
                model: { id: key },
              })
            )
              continue;
            expect(
              answerDecodedRange(
                cb,
                pending,
                readInterviewRange(harness, ordinal),
              ).incompleteRowIds,
            ).toEqual([]);
          }
          expect({
            indexed: proof(),
            measured: measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              rowId,
            ).proof,
            block: installed(),
            fence: window().passiveFollowBodyFences.get(1),
          }).toEqual({
            indexed: confirmed,
            measured: confirmed,
            block: accepted,
            fence: confirmed ? undefined : rowId,
          });
          const spent = harness.rangeRequests.length;
          vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          store.getState().requestPassiveFollowBodyProof(1, reader.messageId);
          expect(harness.rangeRequests).toHaveLength(spent);
        } finally {
          harness.handle.dispose();
          vi.useRealTimers();
        }
      },
    );

    it.each(["pending", "current"] as const)(
      "checks a retained decision against a %s range after an event-only digest change",
      (kind) => {
        withInterviewRangeReplies(
          [waitingInterview],
          false,
          ({
            old,
            original,
            replacement,
            cb,
            view,
            read,
            readOrdinal,
            evict,
            measure,
            window,
          }) => {
            const decision = { ...pendingDelivery, delivery: deliveredAnswer };
            const accepted = settledInterviewBlock(waitingInterview, decision);
            const opened: OpenChatEvent = {
              type: "interview.requested",
              eventId: "review-digest-open",
              timestamp: waitingInterview.timestamp,
              clientActionId: null,
              actor: null,
              message: null,
              turnId: "review-interview-turn",
              messageId: null,
              queueItemId: null,
              approvalId: null,
              blockId: waitingInterview.blockId,
              severity: "info",
              metadata: null,
            };
            const resolved: OpenChatEvent = {
              ...opened,
              type: "interview.resolved",
              eventId: "review-digest-resolve",
              turnId: null,
              timestamp: decision.timestamp,
              metadata: { interviewSettlement: decision },
            };
            const events = [opened, resolved];
            const pendingRecords = [...old.lookup.messagesById.values()];
            const pending = transcriptWithEvents(pendingRecords, null, events);
            const current = transcriptWithEvents(
              [
                ...view(
                  [accepted],
                  "Original sibling",
                ).lookup.messagesById.values(),
              ],
              null,
              events,
            );
            const row = old.entries[1];
            expect(pending.entries[1]).toMatchObject({
              rowId: row.rowId,
              role: row.role,
            });
            expect(pending.entries[1].bodyDigest).not.toBe(row.bodyDigest);
            expect([...pending.lookup.messagesById.values()]).toEqual(
              pendingRecords,
            );

            expect(
              answerDecodedRange(cb, old, replacement()).incompleteRowIds,
            ).toEqual([]);
            cb.onInterviewRequested({
              kind: "interviewRequested",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              requestedAt: waitingInterview.timestamp,
              blockId: waitingInterview.blockId,
            });
            for (const event of events) {
              cb.onEventAppended({
                kind: "eventAppended",
                hasBinaryPayload: false,
                epicId: EPIC_ID,
                chatId: CHAT_ID,
                event,
              });
            }
            publishInterviewSettlement(cb, decision);
            expect(read()).toEqual([accepted]);
            evict();
            const preopening = view([], "Original sibling");
            expect(
              answerDecodedRange(cb, preopening, original).incompleteRowIds,
            ).toEqual([]);
            expect(window().passiveFollowBodyFences.get(1)).toBe(row.rowId);
            expect(window().skeleton[1]?.bodyDigest).toBe(row.bodyDigest);
            expect(read()).toEqual([]);
            evict();

            const confirmed = kind === "current";
            const body = confirmed ? current : pending;
            deliverUpdate(cb, old.entries.length, 1, body.entries[1]);
            expect(window().epoch).toBe(original.epoch);
            expect(window().skeleton[1]).toMatchObject({
              rowId: row.rowId,
              bodyDigest: body.entries[1].bodyDigest,
            });
            const range = answerDecodedRange(cb, body, readOrdinal(1));
            expect(range.rowIds).toEqual([row.rowId]);
            expect(range.incompleteRowIds).toEqual([]);
            expect(range.events.map(({ eventId }) => eventId)).toContain(
              resolved.eventId,
            );
            expect({ proof: measure().proof, block: read()[0] }).toEqual({
              proof: confirmed,
              block: accepted,
            });
          },
        );
      },
    );

    it.each([
      { outcome: "answered", body: "pending", source: "live" },
      { outcome: "skipped", body: "pre-opening", source: "live" },
      { outcome: "answered", body: "current", source: "live" },
      { outcome: "skipped", body: "current", source: "live" },
      { outcome: "skipped", body: "pre-opening", source: "range" },
      { outcome: "skipped", body: "distinct opening", source: "live" },
      { outcome: "skipped", body: "current then late range", source: "range" },
    ] as const)(
      "checks a named auxiliary tail after a $source $outcome ($body)",
      ({ outcome, body, source }) => {
        withInterviewRangeReplies(
          [],
          false,
          ({
            cb,
            old,
            view,
            original,
            replacement,
            read,
            evict,
            passiveProof,
            requests,
            measure,
            window,
          }) => {
            const decision = {
              ...pendingDelivery,
              outcome,
              answers: outcome === "answered" ? pendingDelivery.answers : [],
              draftAnswers:
                outcome === "skipped" ? pendingDelivery.answers : [],
              reason: outcome === "skipped" ? "Save the draft for later" : null,
              delivery: outcome === "answered" ? deliveredAnswer : null,
            };
            const installed = settledInterviewBlock(waitingInterview, decision);
            const pending = view([waitingInterview], "Pending");
            const current = view([installed], "Current");
            if (source === "live") {
              expect(
                answerDecodedRange(cb, pending, replacement()).incompleteRowIds,
              ).toEqual([]);
              cb.onInterviewRequested({
                kind: "interviewRequested",
                hasBinaryPayload: false,
                epicId: EPIC_ID,
                chatId: CHAT_ID,
                blockId: waitingInterview.blockId,
                requestedAt: waitingInterview.timestamp,
              });
              publishInterviewSettlement(cb, decision);
            } else {
              expect(
                answerDecodedRange(cb, current, replacement()).incompleteRowIds,
              ).toEqual([]);
            }
            expect(read()).toEqual([installed]);
            evict();
            expect(
              answerDecodedRange(cb, old, original).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual([]);
            expect(measure().proof).toBe(false);
            const stage = window();
            expect(stage.skeletonComplete).toBe(true);
            expect(stage.passiveFollowBodyFences.get(1)).toBe(
              old.entries[1].rowId,
            );

            const auxiliary = (source: PublishedTranscript) => {
              // A smaller later row lets the same-epoch snapshot serve the earlier
              // assistant in its bounded tail.
              const records = [...source.lookup.messagesById.values()].map(
                (record) =>
                  record.role === "assistant" &&
                  record.messageId === "review-gap"
                    ? {
                        ...record,
                        blocks: [textBlock("review-bulk", "Shorter tail")],
                      }
                    : record,
              );
              const next = transcript(records, null);
              const slice = sliceTranscriptTail(
                next.rows,
                next.lookup,
                TRANSCRIPT_TAIL_MAX_BYTES,
                null,
              );
              expect(slice.rowIds).toContain(old.entries[1].rowId);
              expect(slice.incompleteRowIds).toEqual([]);
              const frame = windowedSnapshot({
                epoch: stage.epoch,
                indexRevision: stage.indexRevision,
                rowCount: stage.rowCount,
                tailFromOrdinal: slice.fromOrdinal,
                tailMessages: slice.messages,
                accumulatedFileChangeCount: 0,
              });
              cb.onWindowedSnapshot({
                ...frame,
                snapshot: {
                  ...frame.snapshot,
                  tail: {
                    ...slice,
                    rowIds: [...slice.rowIds],
                    messages: [...slice.messages],
                    events: [...slice.events],
                    incompleteRowIds: [...slice.incompleteRowIds],
                  },
                },
              });
              expect(window().epoch).toBe(stage.epoch);
              expect(window().indexRevision).toBe(stage.indexRevision);
              return measure();
            };
            if (body === "distinct opening") {
              const opening = {
                ...waitingInterview,
                blockId: "distinct-interview",
              };
              const replacementId = "replacement-interview-record";
              const distinct = view([opening], "A different opening");
              const replacement = transcript(
                [...distinct.lookup.messagesById.values()].map((record) =>
                  record.messageId === "review-interview-record"
                    ? { ...record, messageId: replacementId }
                    : record,
                ),
                null,
              );
              expect(auxiliary(replacement)).toMatchObject({
                proof: true,
                interviews: [{ outcome: null, status: opening.status }],
              });
              const seated =
                window().records.messages.get(replacementId)?.record;
              expect(
                seated?.role === "assistant"
                  ? seated.blocks.filter(({ type }) => type === "interview")
                  : [],
              ).toEqual([opening]);
              expect(window().passiveFollowBodyFences.has(1)).toBe(false);
              return;
            }
            if (body === "pending" || body === "pre-opening") {
              const earlier = auxiliary(body === "pending" ? pending : old);
              expect(earlier.proof).toBe(false);
              expect(window().passiveFollowBodyFences.get(1)).toBe(
                old.entries[1].rowId,
              );
              expect(read()).toEqual(body === "pending" ? [installed] : []);
            }
            const unresolved = () => {
              const offset = requests.length;
              passiveProof();
              expect(requests).toHaveLength(offset + 1);
              return requests[offset];
            };
            const late =
              body === "current then late range" ? unresolved() : null;
            expect(auxiliary(current)).toMatchObject({
              proof: true,
              interviews: [{ outcome, status: installed.status }],
            });
            expect(read()).toEqual([installed]);
            expect(window().passiveFollowBodyFences.has(1)).toBe(false);
            if (late !== null) {
              const appended = transcript(
                [
                  ...current.lookup.messagesById.values(),
                  userMessage("new-tail-row", 11),
                ],
                null,
              );
              cb.onIndexChanged({
                kind: "indexChanged",
                hasBinaryPayload: false,
                epicId: EPIC_ID,
                chatId: CHAT_ID,
                epoch: stage.epoch,
                indexRevision: stage.indexRevision + 1,
                rowCount: appended.entries.length,
                changes: [
                  { type: "appended", entries: appended.entries.slice(-1) },
                ],
              });
              evict();
              expect(
                answerDecodedRange(cb, pending, late).incompleteRowIds,
              ).toEqual([]);
              expect(read()).toEqual([installed]);
            }
          },
        );
      },
    );

    it.each([
      { source: "live", outcome: "answered", body: "earlier", read: "passive" },
      { source: "live", outcome: "answered", body: "current", read: "passive" },
      { source: "live", outcome: "skipped", body: "earlier", read: "passive" },
      { source: "live", outcome: "skipped", body: "current", read: "passive" },
      { source: "live", outcome: "skipped", body: "earlier", read: "find" },
      { source: "live", outcome: "skipped", body: "current", read: "find" },
      { source: "live", outcome: "skipped", body: "rebased", read: "passive" },
      { source: "range", outcome: "skipped", body: "earlier", read: "passive" },
      { source: "range", outcome: "skipped", body: "earlier", read: "find" },
    ] as const)(
      "keeps proof fenced until a current body confirms a $source GUI $outcome ($read, $body)",
      ({ source, outcome, body, read: readKind }) => {
        withInterviewRangeReplies(
          [],
          false,
          ({
            old,
            original,
            replacement,
            cb,
            view,
            read,
            evict,
            passiveProof,
            readOrdinal,
            rebase,
            requests,
            measure,
            window,
          }) => {
            const before = updateColdRecord(old, (record) => ({
              ...record,
              blocksVersion: 1,
            }));
            const decision = {
              ...pendingDelivery,
              outcome,
              answers: outcome === "answered" ? pendingDelivery.answers : [],
              draftAnswers:
                outcome === "skipped" ? pendingDelivery.answers : [],
              reason: outcome === "skipped" ? "Keep this draft" : null,
              delivery: outcome === "answered" ? deliveredAnswer : null,
            };
            const accepted = settledInterviewBlock(waitingInterview, decision);
            const current = updateColdRecord(
              view([accepted], "Current decision"),
              (record) => ({
                ...record,
                blocksVersion: 3,
              }),
            );
            if (source === "live") {
              const pending = updateColdRecord(
                view([waitingInterview], "Pending"),
                (record) => ({
                  ...record,
                  blocksVersion: 2,
                }),
              );
              expect(
                answerDecodedRange(cb, pending, replacement()).incompleteRowIds,
              ).toEqual([]);
              cb.onInterviewRequested({
                kind: "interviewRequested",
                hasBinaryPayload: false,
                epicId: EPIC_ID,
                chatId: CHAT_ID,
                blockId: waitingInterview.blockId,
                requestedAt: waitingInterview.timestamp,
              });
              publishInterviewSettlement(cb, decision);
            } else {
              expect(
                answerDecodedRange(cb, current, replacement()).incompleteRowIds,
              ).toEqual([]);
            }
            expect(read()).toEqual([accepted]);
            evict();

            expect(
              answerDecodedRange(cb, before, original).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual([]);
            expect(window().passiveFollowBodyFences.get(1)).toBe(
              before.entries[1].rowId,
            );
            if (readKind === "passive") expect(measure().proof).toBe(false);

            const offset = requests.length;
            if (readKind === "find") {
              evict();
              readOrdinal(1);
            } else {
              passiveProof();
            }
            expect(requests).toHaveLength(offset + 1);
            const repair = requests[offset];
            expect(repair.requestId).not.toBe(original.requestId);
            expect(repair).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
            if (body === "rebased") {
              const epoch = 2;
              rebase(before, epoch);
              expect(window().epoch).toBe(epoch);
              const fresh = readOrdinal(1);
              expect(fresh.requestId).not.toBe(repair.requestId);
              const beforeLate = window();
              answerDecodedRange(cb, current, { ...repair, epoch });
              expect(window()).toBe(beforeLate);
              expect(
                answerDecodedRange(cb, before, fresh).incompleteRowIds,
              ).toEqual([]);
              expect(read()).toEqual([]);
              expect(measure().proof).toBe(true);
              expect(window().passiveFollowBodyFences.size).toBe(0);
              const settledCount = requests.length;
              vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
              expect(requests).toHaveLength(settledCount);
              return;
            }
            const shouldProve = body === "current";
            expect(
              answerDecodedRange(cb, shouldProve ? current : before, repair)
                .incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual(shouldProve ? [accepted] : []);
            expect(measure()).toMatchObject(
              shouldProve
                ? {
                    proof: true,
                    interviews: [{ outcome, status: accepted.status }],
                  }
                : { proof: false },
            );
            expect(window().passiveFollowBodyFences.get(1)).toBe(
              shouldProve ? undefined : before.entries[1].rowId,
            );
            const settledCount = requests.length;
            const proved = window();
            answerDecodedRange(cb, before, original);
            expect(window()).toBe(proved);
            vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
            if (readKind === "passive") passiveProof();
            expect(requests).toHaveLength(settledCount);
            expect(measure().proof).toBe(shouldProve);
          },
        );
      },
    );

    it.each([
      { outcome: "answered", body: "current", rebase: false },
      { outcome: "skipped", body: "current", rebase: false },
      { outcome: "answered", body: "pre-opening", rebase: false },
      { outcome: "skipped", body: "pre-opening", rebase: false },
      { outcome: "skipped", body: "pre-opening", rebase: true },
    ] as const)(
      "shared assistant rereads preserve proof authority after a steer reply ($outcome, $body, rebase=$rebase)",
      ({ outcome, body, rebase }) => {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "performance"],
        });
        const harness = createWindowedHarness();
        try {
          const { owner, old, fresh, reader, learned, tail } =
            interviewProgressFixture({
              name: "persisted steer with a passive continuation",
              layout: "steered",
              authority: "GUI settlement",
            });
          const accepted =
            outcome === "answered"
              ? learned
              : settledInterviewBlock(waitingInterview, {
                  ...pendingDelivery,
                  outcome: "skipped",
                  answers: [],
                  draftAnswers: pendingDelivery.answers,
                  reason: "Retain the draft",
                  delivery: null,
                });
          const before = transcriptWithEvents(
            [...old.lookup.messagesById.values()].map((record) =>
              record.role === "assistant" && record.messageId === owner
                ? openAssistantMessageSchema.parse({
                    ...record,
                    blocks: record.blocks.filter(
                      ({ type }) => type !== "interview",
                    ),
                    blocksVersion: undefined,
                  })
                : record,
            ),
            null,
            [...old.lookup.eventsById.values()],
          );
          const current = transcriptWithEvents(
            [...fresh.lookup.messagesById.values()].map((record) =>
              record.role === "assistant" && record.messageId === owner
                ? {
                    ...record,
                    blocksVersion: 4,
                    blocks: record.blocks.map((block) =>
                      block.type === "interview" ? accepted : block,
                    ),
                  }
                : record,
            ),
            null,
            [...fresh.lookup.eventsById.values()],
          );
          const steer = before.rows.findIndex(
            ({ source }) => source.kind === "steer",
          );
          const ownerSlices = [steer - 1, steer + 1];
          expect(steer).toBe(2);
          expect(before.entries.map(({ rowId }) => rowId)).toEqual(
            current.entries.map(({ rowId }) => rowId),
          );
          const store = harness.handle.store;
          const cb = harness.callbacks();
          const window = () => store.getState().transcriptWindow;
          const measure = () =>
            measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              current.entries[steer + 1].rowId,
            );
          const currentRow = (ordinal: number) => {
            const key = before.entries[ordinal].rowId;
            return currentWindowCanProveRow(window(), window(), {
              key,
              ordinal,
              model: { id: key },
            });
          };
          const ordinary = (ordinal: number) =>
            answerDecodedRange(
              cb,
              current,
              readInterviewRange(harness, ordinal),
            );
          const demand = (ordinal: number, readerId: string) =>
            store.getState().requestPassiveFollowBodyProof(ordinal, readerId);

          publishTail(harness, before, null, true);
          deliverChunk(cb, 0, before.entries, true);
          const originalOffset = harness.rangeRequests.length;
          demand(steer, reader.messageId);
          expect(harness.rangeRequests).toHaveLength(originalOffset + 1);
          const original = latestRequest(harness);
          expect(original).toMatchObject({
            fromOrdinal: steer,
            toOrdinal: steer,
          });
          expect(ordinary(steer - 1).incompleteRowIds).toEqual([]);
          expect(interviewInStore(harness, owner)).toEqual(accepted);
          evictInterviewRecords(harness, [owner]);
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
          const tailOrdinal = before.entries.length - 1;
          for (let ordinal = 0; ordinal < tailOrdinal; ordinal += 1)
            expect(ordinary(ordinal).incompleteRowIds).toEqual([]);
          if (!currentRow(tailOrdinal)) {
            demand(tailOrdinal, tail.messageId);
            expect(
              answerDecodedRange(cb, current, latestRequest(harness))
                .incompleteRowIds,
            ).toEqual([]);
          }
          expect(interviewInStore(harness, owner)).toEqual(accepted);
          expect(measure()).toMatchObject({
            proof: true,
            interviews: [{ outcome, status: accepted.status }],
          });

          const oldSteer = answerDecodedRange(cb, before, original);
          expect(oldSteer.rowIds).toEqual([before.entries[steer].rowId]);
          expect(oldSteer.incompleteRowIds).toEqual([]);
          expect(oldSteer.messages).toContainEqual(
            before.lookup.messagesById.get(owner),
          );
          expect(interviewInStore(harness, owner)).toBeUndefined();
          expect(measure().proof).toBe(false);
          expect([...window().passiveFollowBodyFences.keys()].sort()).toEqual(
            ownerSlices,
          );

          const latest = body === "current";
          const rereadOffset = harness.rangeRequests.length;
          for (const ordinal of ownerSlices) {
            demand(ordinal, reader.messageId);
            const repair = latestRequest(harness);
            expect(repair.requestId).not.toBe(original.requestId);
            expect(repair).toMatchObject({
              fromOrdinal: ordinal,
              toOrdinal: ordinal,
            });
            expect(
              answerDecodedRange(cb, latest ? current : before, repair)
                .incompleteRowIds,
            ).toEqual([]);
          }
          expect(harness.rangeRequests).toHaveLength(
            rereadOffset + ownerSlices.length,
          );
          expect(interviewInStore(harness, owner)).toEqual(
            latest ? accepted : undefined,
          );
          expect(measure().proof).toBe(latest);
          expect(measure().interviews).toEqual(
            latest ? [{ outcome, status: accepted.status }] : undefined,
          );
          expect(ownerSlices.map(currentRow)).toEqual([latest, latest]);
          expect([...window().passiveFollowBodyFences.keys()].sort()).toEqual(
            latest ? [] : ownerSlices,
          );
          vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          expect(harness.rangeRequests).toHaveLength(
            rereadOffset + ownerSlices.length,
          );
          if (rebase) {
            const slice = sliceTranscriptTail(
              before.rows,
              before.lookup,
              TRANSCRIPT_TAIL_MAX_BYTES,
              null,
            );
            const snapshot = windowedSnapshot({
              epoch: 2,
              rowCount: before.entries.length,
              tailFromOrdinal: slice.fromOrdinal,
              tailMessages: slice.messages,
              accumulatedFileChangeCount: 0,
            });
            cb.onWindowedSnapshot({
              ...snapshot,
              snapshot: {
                ...snapshot.snapshot,
                tail: {
                  ...slice,
                  rowIds: [...slice.rowIds],
                  messages: [...slice.messages],
                  events: [...slice.events],
                  incompleteRowIds: [...slice.incompleteRowIds],
                },
              },
            });
            cb.onSkeletonChunk({
              kind: "skeletonChunk",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              chunk: {
                epoch: 2,
                fromOrdinal: 0,
                entries: [...before.entries],
                isFinal: true,
              },
            });
            expect(window().epoch).toBe(2);
            for (let ordinal = 0; ordinal < tailOrdinal; ordinal += 1) {
              if (!currentRow(ordinal))
                expect(
                  answerDecodedRange(
                    cb,
                    before,
                    readInterviewRange(harness, ordinal),
                  ).incompleteRowIds,
                ).toEqual([]);
            }
            if (!currentRow(tailOrdinal)) {
              demand(tailOrdinal, tail.messageId);
              expect(
                answerDecodedRange(cb, before, latestRequest(harness))
                  .incompleteRowIds,
              ).toEqual([]);
            }
            expect(interviewInStore(harness, owner)).toBeUndefined();
            expect(window().passiveFollowBodyFences.size).toBe(0);
            expect(measure().proof).toBe(true);
          }
        } finally {
          harness.handle.dispose();
          vi.useRealTimers();
        }
      },
    );

    it.each([
      { boundary: "truncated", body: "earlier" },
      { boundary: "truncated", body: "current" },
      { boundary: "full", body: "earlier" },
    ] as const)(
      "retains a newer decision on the second turn of a $boundary reread ($body)",
      ({ boundary, body }) => {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "performance"],
        });
        const harness = createWindowedHarness();
        try {
          const reader = userMessage("overlap-reader", 1);
          const tail = userMessage("overlap-tail", 6);
          const owners = ["overlap-first", "overlap-second"] as const;
          const gap = assistantWithBlocks(
            "overlap-gap",
            5,
            "overlap-gap-turn",
            [textBlock("overlap-gap-text", "x".repeat(1024 * 1024 + 1))],
          );
          const answer = settledInterviewBlock(
            waitingInterview,
            pendingDelivery,
          );
          const skip = settledInterviewBlock(
            { ...waitingInterview, blockId: "overlap-skip" },
            {
              ...pendingDelivery,
              settlementId: "overlap-skip-settlement",
              outcome: "skipped",
              answers: [],
              draftAnswers: pendingDelivery.answers,
              reason: "Review the draft",
              delivery: null,
            },
          );
          const finalAnswer = settledInterviewBlock(
            { ...waitingInterview, blockId: "overlap-final-answer" },
            {
              ...pendingDelivery,
              settlementId: "overlap-final-settlement",
              delivery: deliveredAnswer,
              timestamp: 9,
            },
          );
          const view = (
            label: string,
            decisions: readonly [
              readonly InterviewBlock[],
              readonly InterviewBlock[],
            ],
            pad: boolean,
          ) =>
            transcript(
              [
                reader,
                ...owners.map((owner, index) =>
                  openAssistantMessageSchema.parse({
                    ...assistantWithBlocks(owner, 2 + index, owner + "-turn", [
                      textBlock(owner + "-text", label),
                      ...decisions[index],
                      ...(pad
                        ? [textBlock(owner + "-pad", "x".repeat(560_000))]
                        : []),
                    ]),
                    blocksVersion: 1 + 2 * decisions[index].length,
                  }),
                ),
                gap,
                tail,
              ],
              null,
            );
          const warm = view("Warm", [[], []], false);
          const before = view("Pre-opening", [[], []], false);
          const accepted = view("Accepted", [[answer], [skip]], false);
          const newer = view(
            "Both accepted",
            [[answer], [skip, finalAnswer]],
            false,
          );
          const store = harness.handle.store;
          const cb = harness.callbacks();
          const window = () => store.getState().transcriptWindow;
          const currentRow = (ordinal: number) => {
            const key = before.entries[ordinal].rowId;
            return currentWindowCanProveRow(window(), window(), {
              key,
              ordinal,
              model: { id: key },
            });
          };
          const measure = () =>
            measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              before.entries[2].rowId,
            );
          const seated = (index: 0 | 1) => {
            const record = window().records.messages.get(owners[index])?.record;
            if (record?.role !== "assistant")
              throw new Error("Missing seated assistant");
            return record.blocks.filter(({ type }) => type === "interview");
          };
          const read = (ordinal: number, source: PublishedTranscript) =>
            answerDecodedRange(
              cb,
              source,
              readInterviewRange(harness, ordinal),
            );
          const restoreUnchanged = () => {
            for (const ordinal of [0, 3])
              if (!currentRow(ordinal))
                expect(read(ordinal, before).incompleteRowIds).toEqual([]);
          };
          const demand = (ordinal: number) =>
            store
              .getState()
              .requestPassiveFollowBodyProof(ordinal, reader.messageId);

          openConfirmedTranscript(harness, warm);
          for (const [index, owner] of owners.entries())
            if (!window().records.messages.has(owner)) read(index + 1, warm);
          publishTail(harness, before, null, true);
          deliverChunk(cb, 0, before.entries, true);
          expect([...window().passiveFollowBodyFences.keys()].sort()).toEqual([
            1, 2,
          ]);
          if (!currentRow(0)) read(0, before);
          const originalOffset = harness.rangeRequests.length;
          demand(0);
          expect(harness.rangeRequests).toHaveLength(originalOffset + 1);
          const original = latestRequest(harness);
          expect(original).toMatchObject({ fromOrdinal: 1, toOrdinal: 2 });
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
          for (const ordinal of [1, 2])
            expect(read(ordinal, accepted).incompleteRowIds).toEqual([]);
          expect(seated(0)).toEqual([answer]);
          expect(seated(1)).toEqual([skip]);
          evictInterviewRecords(harness, owners);
          restoreUnchanged();

          const retryOffset = harness.rangeRequests.length;
          expect(
            answerDecodedRange(cb, before, original).incompleteRowIds,
          ).toEqual([]);
          expect(harness.rangeRequests).toHaveLength(retryOffset + 1);
          const retry = latestRequest(harness);
          expect(retry.requestId).not.toBe(original.requestId);
          expect(retry).toMatchObject({ fromOrdinal: 1, toOrdinal: 2 });

          // While the replacement is outstanding, accept a distinct interview
          // on row two, then evict the body without changing its index identity.
          evictInterviewRecords(harness, owners);
          restoreUnchanged();
          const oldSecond = readInterviewRange(harness, 2);
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
          expect(read(2, newer).incompleteRowIds).toEqual([]);
          expect(seated(1)).toEqual([skip, finalAnswer]);
          evictInterviewRecords(harness, [owners[1]]);
          restoreUnchanged();
          expect(
            answerDecodedRange(cb, accepted, oldSecond).incompleteRowIds,
          ).toEqual([]);
          expect(seated(1)).toEqual([skip]);
          expect(currentRow(2)).toBe(false);
          expect(measure().proof).toBe(false);

          const continuationOffset = harness.rangeRequests.length;
          const prefix = answerDecodedRange(
            cb,
            boundary === "truncated"
              ? view("Replacement", [[answer], [skip]], true)
              : accepted,
            retry,
          );
          if (boundary === "truncated") {
            expect(prefix.truncatedAtOrdinal).toBe(2);
            expect(prefix.rowIds).toEqual([before.entries[1].rowId]);
            expect(harness.rangeRequests).toHaveLength(continuationOffset + 1);
            const continuation = latestRequest(harness);
            expect(continuation.requestId).not.toBe(retry.requestId);
            expect(continuation).toMatchObject({
              fromOrdinal: 2,
              toOrdinal: 2,
            });
            expect(
              answerDecodedRange(
                cb,
                body === "current" ? newer : accepted,
                continuation,
              ).incompleteRowIds,
            ).toEqual([]);
          } else {
            expect(prefix.truncatedAtOrdinal).toBeUndefined();
            expect(prefix.rowIds).toEqual(
              before.entries.slice(1, 3).map(({ rowId }) => rowId),
            );
            expect(harness.rangeRequests).toHaveLength(continuationOffset);
          }
          expect(seated(0)).toEqual([answer]);
          const latest = body === "current";
          expect(seated(1)).toEqual(latest ? [skip, finalAnswer] : [skip]);
          expect(measure()).toMatchObject({
            proof: latest,
            interviews: [
              { outcome: "skipped", status: skip.status },
              ...(latest
                ? [{ outcome: "answered", status: finalAnswer.status }]
                : []),
            ],
          });
          expect(currentRow(2)).toBe(latest);
          const finished = harness.rangeRequests.length;
          vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          if (!latest) demand(2);
          expect(harness.rangeRequests).toHaveLength(finished);
        } finally {
          harness.handle.dispose();
          vi.useRealTimers();
        }
      },
    );

    it.each([
      { outcome: "answered", replacementBody: "earlier" },
      { outcome: "skipped", replacementBody: "earlier" },
      { outcome: "answered", replacementBody: "current" },
    ] as const)(
      "preserves GUI authority through a passive timeout after $outcome ($replacementBody)",
      ({ outcome, replacementBody }) => {
        withInterviewRangeReplies([], false, (fixture) => {
          const {
            old,
            original,
            cb,
            view,
            read,
            evict,
            passiveProof,
            requests,
            readOrdinal,
            measure,
            window,
          } = fixture;
          const before = updateColdRecord(old, (record) => ({
            ...record,
            blocksVersion: 1,
          }));
          const accepted = settledInterviewBlock(waitingInterview, {
            ...pendingDelivery,
            outcome,
            answers: outcome === "answered" ? pendingDelivery.answers : [],
            draftAnswers: outcome === "skipped" ? pendingDelivery.answers : [],
            reason: outcome === "skipped" ? "Retain the draft" : null,
            delivery: outcome === "answered" ? deliveredAnswer : null,
          });
          const current = updateColdRecord(
            view([accepted], "Decision"),
            (record) => ({
              ...record,
              blocksVersion: 3,
            }),
          );
          answerDecodedRange(cb, before, original);
          evict();

          const firstOffset = requests.length;
          passiveProof();
          expect(requests).toHaveLength(firstOffset + 1);
          const first = requests[firstOffset];
          expect(first).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);

          const later = readOrdinal(1);
          expect(later.requestId).not.toBe(first.requestId);
          expect(
            answerDecodedRange(cb, current, later).incompleteRowIds,
          ).toEqual([]);
          expect(read()).toEqual([accepted]);
          evict();
          expect(measure().proof).toBe(false);

          const retryOffset = requests.length;
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS);
          expect(requests).toHaveLength(retryOffset + 1);
          const retry = requests[retryOffset];
          expect(retry).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
          expect(retry.requestId).not.toBe(first.requestId);
          expect(
            answerDecodedRange(cb, before, first).incompleteRowIds,
          ).toEqual([]);
          expect(read()).toEqual([]);
          expect(measure().proof).toBe(false);
          expect(planTranscriptHydration(window(), null, [])).toBeNull();
          expect(requests).toHaveLength(retryOffset + 1);

          const retryBody = replacementBody === "current" ? current : before;
          expect(
            answerDecodedRange(cb, retryBody, retry).incompleteRowIds,
          ).toEqual([]);
          if (replacementBody === "current") {
            expect(read()).toEqual([accepted]);
            expect(measure().proof).toBe(true);
          } else {
            expect(read()).toEqual([]);
            expect(measure().proof).toBe(false);
          }
          vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          expect(requests).toHaveLength(retryOffset + 1);
        });
      },
    );

    function readInterviewRange(harness: WindowedHarness, ordinal: number) {
      const store = harness.handle.store;
      const count = harness.rangeRequests.length;
      store.getState().requestFindReadOrdinal(ordinal);
      const request = latestRequest(harness);
      store.getState().requestFindReadOrdinal(null);
      expect(harness.rangeRequests).toHaveLength(count + 1);
      expect(request).toMatchObject({
        fromOrdinal: ordinal,
        toOrdinal: ordinal,
      });
      return request;
    }

    function evictInterviewRecords(
      harness: WindowedHarness,
      owners: readonly string[],
    ) {
      const accountant = getProcessMemoryRuntime().accountant;
      const planeId = BUDGET_PLANE_IDS.chatWindows;
      const pressure = "passive-interview-range-pressure";
      const window = () => harness.handle.store.getState().transcriptWindow;
      const plane = accountant
        .snapshot()
        .planes.find((entry) => entry.planeId === planeId);
      if (plane === undefined) throw new Error("Missing transcript budget");
      for (const owner of owners)
        expect(window().records.messages.has(owner)).toBe(true);
      const skeleton = window().skeleton;
      try {
        accountant.settle(planeId, pressure, plane.softLimitBytes);
        accountant.reconcile(planeId);
        for (const owner of owners)
          expect(window().records.messages.has(owner)).toBe(false);
        expect(window().skeleton).toBe(skeleton);
      } finally {
        accountant.release(planeId, pressure);
      }
    }

    it.each([
      { retryBody: "current", firstToAnswer: "narrow" },
      { retryBody: "current", firstToAnswer: "wide" },
      { retryBody: "pre-opening", firstToAnswer: "narrow" },
      { retryBody: "pre-opening", firstToAnswer: "wide" },
    ] as const)(
      "a narrowed passive reread retains the overlapping evidence ($retryBody, $firstToAnswer answers first)",
      ({ retryBody, firstToAnswer }) => {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "performance"],
        });
        const harness = createWindowedHarness();
        try {
          const reader = userMessage("review-adjacent-reader", 1);
          const tail = userMessage("review-adjacent-tail", 6);
          const owners = [
            "review-adjacent-first",
            "review-adjacent-second",
          ] as const;
          const gap = assistantWithBlocks(
            "review-adjacent-gap",
            5,
            "review-adjacent-gap-turn",
            [
              textBlock(
                "review-adjacent-bulk",
                "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
              ),
            ],
          );
          const first = settledInterviewBlock(
            waitingInterview,
            pendingDelivery,
          );
          const second = settledInterviewBlock(
            {
              ...waitingInterview,
              blockId: "review-adjacent-second-interview",
            },
            {
              ...pendingDelivery,
              settlementId: "review-adjacent-second-settlement",
              delivery: null,
            },
          );
          const view = (label: string, decisions: readonly boolean[]) =>
            transcript(
              [
                reader,
                ...owners.map((owner, index) =>
                  openAssistantMessageSchema.parse({
                    ...assistantWithBlocks(owner, index + 2, owner + "-turn", [
                      textBlock(owner + "-text", label),
                      ...(decisions[index]
                        ? [index === 0 ? first : second]
                        : []),
                    ]),
                    blocksVersion: decisions[index] ? 4 : 1,
                  }),
                ),
                gap,
                tail,
              ],
              null,
            );
          const warm = view("First body", [false, false]);
          const indexed = view("Body before either interview opened", [
            false,
            false,
          ]);
          const fresh = view("Current body", [true, true]);
          const stillUnconfirmed = view("Retry body", [true, false]);
          const store = harness.handle.store;
          const cb = harness.callbacks();
          const window = () => store.getState().transcriptWindow;
          const currentRow = (ordinal: number) => {
            const key = indexed.entries[ordinal].rowId;
            return currentWindowCanProveRow(window(), window(), {
              key,
              ordinal,
              model: { id: key },
            });
          };
          const proof = () =>
            measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              indexed.entries[2].rowId,
            ).proof;

          openConfirmedTranscript(harness, warm);
          for (const ordinal of [1, 2])
            if (!window().records.messages.has(owners[ordinal - 1]))
              answerDecodedRange(
                cb,
                warm,
                readInterviewRange(harness, ordinal),
              );
          expect(
            owners.every((owner) => window().records.messages.has(owner)),
          ).toBe(true);

          publishTail(harness, indexed, null, true);
          deliverChunk(cb, 0, indexed.entries, true);
          expect([...window().passiveFollowBodyFences.keys()].sort()).toEqual([
            1, 2,
          ]);
          if (!currentRow(0))
            answerDecodedRange(cb, indexed, readInterviewRange(harness, 0));
          expect(currentRow(0)).toBe(true);
          const firstOffset = harness.rangeRequests.length;
          store.getState().requestPassiveFollowBodyProof(0, reader.messageId);
          expect(harness.rangeRequests).toHaveLength(firstOffset + 1);
          const original = latestRequest(harness);
          expect(original).toMatchObject({ fromOrdinal: 1, toOrdinal: 2 });
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
          const oldSingle = readInterviewRange(harness, 2);
          expect(oldSingle.requestId).not.toBe(original.requestId);
          // Main reuses an unchanged in-flight read. Let that wait expire so
          // the next read really is a distinct overlapping request.
          const beforeReuse = harness.rangeRequests.length;
          store.getState().requestFindReadOrdinal(2);
          expect(harness.rangeRequests).toHaveLength(beforeReuse);
          store.getState().requestFindReadOrdinal(null);
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
          for (const ordinal of [1, 2]) {
            const serve = answerDecodedRange(
              cb,
              fresh,
              readInterviewRange(harness, ordinal),
            );
            expect(serve.incompleteRowIds).toEqual([]);
          }
          expect(interviewInStore(harness, owners[0])).toEqual(first);
          expect(
            store
              .getState()
              .messages.find(({ messageId }) => messageId === owners[1]),
          ).toMatchObject({
            blocks: [expect.objectContaining({ type: "text" }), second],
          });
          evictInterviewRecords(harness, owners);
          for (const ordinal of [0, 1, 3])
            if (!currentRow(ordinal))
              answerDecodedRange(
                cb,
                fresh,
                readInterviewRange(harness, ordinal),
              );
          expect(currentRow(1)).toBe(true);
          expect(
            answerDecodedRange(cb, indexed, oldSingle).incompleteRowIds,
          ).toEqual([]);
          expect([...window().passiveFollowBodyFences.keys()]).toEqual([2]);
          expect(planTranscriptHydration(window(), null, [])).toBeNull();
          expect(proof()).toBe(false);

          const retryOffset = harness.rangeRequests.length;
          // The mounted, fenced second row is now the first proof failure.
          store.getState().requestPassiveFollowBodyProof(2, reader.messageId);
          expect(harness.rangeRequests).toHaveLength(retryOffset + 1);
          const retry = latestRequest(harness);
          expect(retry.requestId).not.toBe(original.requestId);
          expect(retry).toMatchObject({ fromOrdinal: 2, toOrdinal: 2 });
          const deliverWide = () => {
            const count = harness.rangeRequests.length;
            expect(
              answerDecodedRange(cb, indexed, original).incompleteRowIds,
            ).toEqual([]);
            expect(harness.rangeRequests).toHaveLength(count);
          };
          if (firstToAnswer === "wide") {
            deliverWide();
            expect(currentRow(2)).toBe(false);
          }
          const retrySource =
            retryBody === "current" ? fresh : stillUnconfirmed;
          expect(
            answerDecodedRange(cb, retrySource, retry).incompleteRowIds,
          ).toEqual([]);
          expect(interviewInStore(harness, owners[0])).toEqual(first);
          const seatedSecond = window().records.messages.get(owners[1])?.record;
          expect(seatedSecond).toMatchObject({
            role: "assistant",
            blocks: [
              expect.objectContaining({ type: "text" }),
              ...(retryBody === "current" ? [second] : []),
            ],
          });
          expect(currentRow(1)).toBe(true);
          expect({ secondCurrent: currentRow(2), proof: proof() }).toEqual({
            secondCurrent: retryBody === "current",
            proof: retryBody === "current",
          });
          if (firstToAnswer === "narrow") deliverWide();
          expect(currentRow(1)).toBe(true);
          if (retryBody === "pre-opening") {
            const confirm = latestRequest(harness);
            expect(confirm.requestId).not.toBe(retry.requestId);
            expect(confirm).toMatchObject({ fromOrdinal: 2, toOrdinal: 2 });
            expect(harness.rangeRequests).toHaveLength(retryOffset + 2);
            expect(
              answerDecodedRange(cb, fresh, confirm).incompleteRowIds,
            ).toEqual([]);
          } else {
            expect(harness.rangeRequests).toHaveLength(retryOffset + 1);
          }
          expect(
            window().records.messages.get(owners[1])?.record,
          ).toMatchObject({
            blocks: [expect.objectContaining({ type: "text" }), second],
          });
          expect(proof()).toBe(true);
          const done = harness.rangeRequests.length;
          vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          expect(harness.rangeRequests).toHaveLength(done);
        } finally {
          harness.handle.dispose();
          vi.useRealTimers();
        }
      },
    );

    it.each([
      "current",
      "second pre-opening",
      "lost retry",
      "truncated retry",
    ] as const)(
      "a contiguous passive retry keeps interview authority on both turns (%s)",
      (retryBody) => {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "performance"],
        });
        const harness = createWindowedHarness();
        try {
          const reader = userMessage("review-adjacent-reader", 1);
          const tail = userMessage("review-adjacent-tail", 6);
          const owners = [
            "review-adjacent-first",
            "review-adjacent-second",
          ] as const;
          const gap = assistantWithBlocks(
            "review-adjacent-gap",
            5,
            "review-adjacent-gap-turn",
            [
              textBlock(
                "review-adjacent-bulk",
                "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES + 1),
              ),
            ],
          );
          const first = settledInterviewBlock(
            waitingInterview,
            pendingDelivery,
          );
          const second = settledInterviewBlock(
            {
              ...waitingInterview,
              blockId: "review-adjacent-second-interview",
            },
            {
              ...pendingDelivery,
              settlementId: "review-adjacent-second-settlement",
              delivery: null,
            },
          );
          const view = (label: string, decisions: readonly boolean[]) =>
            transcript(
              [
                reader,
                ...owners.map((owner, index) =>
                  openAssistantMessageSchema.parse({
                    ...assistantWithBlocks(owner, index + 2, owner + "-turn", [
                      textBlock(owner + "-text", label),
                      ...(decisions[index]
                        ? [index === 0 ? first : second]
                        : []),
                    ]),
                    blocksVersion: decisions[index] ? 4 : 1,
                  }),
                ),
                gap,
                tail,
              ],
              null,
            );
          const warm = view("First body", [false, false]);
          const indexed = view("Body before either interview opened", [
            false,
            false,
          ]);
          const fresh = view("Current body", [true, true]);
          const stillUnconfirmed = view("Retry body", [true, false]);
          const store = harness.handle.store;
          const cb = harness.callbacks();
          const window = () => store.getState().transcriptWindow;
          const currentRow = (ordinal: number) => {
            const key = indexed.entries[ordinal].rowId;
            return currentWindowCanProveRow(window(), window(), {
              key,
              ordinal,
              model: { id: key },
            });
          };
          const proof = () =>
            measuredAssistantSuffix(
              store.getState(),
              reader.messageId,
              indexed.entries[2].rowId,
            ).proof;

          openConfirmedTranscript(harness, warm);
          for (const ordinal of [1, 2])
            if (!window().records.messages.has(owners[ordinal - 1]))
              answerDecodedRange(
                cb,
                warm,
                readInterviewRange(harness, ordinal),
              );
          expect(
            owners.every((owner) => window().records.messages.has(owner)),
          ).toBe(true);

          publishTail(harness, indexed, null, true);
          deliverChunk(cb, 0, indexed.entries, true);
          expect([...window().passiveFollowBodyFences.keys()].sort()).toEqual([
            1, 2,
          ]);
          if (!currentRow(0))
            answerDecodedRange(cb, indexed, readInterviewRange(harness, 0));
          expect(currentRow(0)).toBe(true);
          const firstOffset = harness.rangeRequests.length;
          store.getState().requestPassiveFollowBodyProof(0, reader.messageId);
          expect(harness.rangeRequests).toHaveLength(firstOffset + 1);
          const original = latestRequest(harness);
          expect(original).toMatchObject({ fromOrdinal: 1, toOrdinal: 2 });
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
          for (const ordinal of [1, 2]) {
            const serve = answerDecodedRange(
              cb,
              fresh,
              readInterviewRange(harness, ordinal),
            );
            expect(serve.incompleteRowIds).toEqual([]);
          }
          expect(interviewInStore(harness, owners[0])).toEqual(first);
          expect(
            store
              .getState()
              .messages.find(({ messageId }) => messageId === owners[1]),
          ).toMatchObject({
            blocks: [expect.objectContaining({ type: "text" }), second],
          });
          evictInterviewRecords(harness, owners);
          for (const ordinal of [0, 3])
            if (!currentRow(ordinal))
              answerDecodedRange(
                cb,
                indexed,
                readInterviewRange(harness, ordinal),
              );

          expect(proof()).toBe(false);
          const retryOffset = harness.rangeRequests.length;
          expect(
            answerDecodedRange(cb, indexed, original).incompleteRowIds,
          ).toEqual([]);
          expect(
            [1, 2].map((ordinal) =>
              window().passiveFollowBodyFences.get(ordinal),
            ),
          ).toEqual(indexed.entries.slice(1, 3).map(({ rowId }) => rowId));
          expect(planTranscriptHydration(window(), null, [])).toBeNull();
          expect(harness.rangeRequests).toHaveLength(retryOffset + 1);
          const retry = latestRequest(harness);
          expect(retry.requestId).not.toBe(original.requestId);

          if (retryBody === "lost retry") {
            vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
            store.getState().requestPassiveFollowBodyProof(0, reader.messageId);
            expect(harness.rangeRequests).toHaveLength(retryOffset + 1);
            expect(proof()).toBe(false);
            return;
          }
          const shouldProve = retryBody !== "second pre-opening";
          const retrySource = shouldProve ? fresh : stillUnconfirmed;
          expect(
            answerDecodedRange(
              cb,
              retrySource,
              retryBody === "truncated retry"
                ? { ...retry, maxBytes: 1 }
                : retry,
            ).incompleteRowIds,
          ).toEqual([]);
          expect(retry).toMatchObject({ fromOrdinal: 1, toOrdinal: 2 });
          if (retryBody === "truncated retry") {
            expect(currentRow(1)).toBe(true);
            expect(currentRow(2)).toBe(false);
            const continuation = latestRequest(harness);
            expect(continuation.requestId).not.toBe(retry.requestId);
            expect(continuation).toMatchObject({
              fromOrdinal: 2,
              toOrdinal: 2,
            });
            expect(
              answerDecodedRange(cb, fresh, continuation).incompleteRowIds,
            ).toEqual([]);
          }
          expect(interviewInStore(harness, owners[0])).toEqual(first);
          const seatedSecond = window().records.messages.get(owners[1])?.record;
          expect(seatedSecond).toMatchObject({
            role: "assistant",
            blocks: [
              expect.objectContaining({ type: "text" }),
              ...(shouldProve ? [second] : []),
            ],
          });
          expect(currentRow(1)).toBe(true);
          expect({ secondCurrent: currentRow(2), proof: proof() }).toEqual({
            secondCurrent: shouldProve,
            proof: shouldProve,
          });
          vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          if (!shouldProve)
            store.getState().requestPassiveFollowBodyProof(0, reader.messageId);
          expect(harness.rangeRequests).toHaveLength(
            retryOffset + (retryBody === "truncated retry" ? 2 : 1),
          );
        } finally {
          harness.handle.dispose();
          vi.useRealTimers();
        }
      },
    );

    it.each(["answered", "skipped"] as const)(
      "replays installed GUI %s after runtime authority and two evictions",
      (outcome) => {
        const partial = { ...waitingInterview, questions: [] };
        const runtime = runtimeInterviewAnswer(partial);
        const { blocks } = accumulateTurnContent(
          { blocks: [runtime], blocksVersion: 2 },
          {
            type: "interview.requested",
            blockId: runtime.blockId,
            questions: waitingInterview.questions,
            toolName: "AskUserQuestion",
            timestamp: 7,
          },
        );
        const [enriched] = blocks;
        if (enriched.type !== "interview")
          throw new Error("Expected enriched runtime interview");
        const gui = settledInterviewBlock(enriched, {
          ...pendingDelivery,
          outcome,
          answers:
            outcome === "answered"
              ? [{ ...pendingDelivery.answers[0], values: ["Postgres"] }]
              : [],
          draftAnswers: outcome === "skipped" ? pendingDelivery.answers : [],
          reason: outcome === "skipped" ? "Keep my draft" : null,
          delivery: deliveredAnswer,
          timestamp: 8,
        });
        withInterviewRangeReplies(
          [partial],
          false,
          ({ view, original, replacement, cb, read, evict, old, measure }) => {
            expect(
              answerDecodedRange(
                cb,
                view([runtime], "First runtime decision"),
                replacement(),
              ).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual([runtime]);
            evict();
            expect(
              answerDecodedRange(
                cb,
                view([gui], "Accepted GUI decision"),
                replacement(),
              ).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual([gui]);
            evict();
            expect(
              answerDecodedRange(cb, old, original).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual([gui]);
            expect(measure()).toMatchObject({
              proof: true,
              interviews: [{ outcome, status: gui.status }],
            });
          },
        );
      },
    );
    it.each([
      { status: "pending", versioned: false },
      { status: "failed", versioned: false },
      { status: "delivered", versioned: false },
      { status: "delivering", versioned: true },
    ] as const)(
      "retains a host-reconciled $status delivery identity after eviction (versioned=$versioned)",
      ({ status, versioned }) => {
        const first = settledInterviewBlock(waitingInterview, pendingDelivery);
        const delivery = {
          deliveryId: "interview-delivery:account-move:served-gui-settlement",
          status,
          generation: 0,
          retryable: status !== "delivered",
        };
        const correction = reconcileInterviewDelivery(first, {
          settlementId: pendingDelivery.settlementId,
          delivery,
          timestamp: versioned ? first.timestamp : 8,
        });
        expect(correction.changed).toBe(true);
        const reconciled: InterviewBlock = { ...first, ...correction.patch };
        withInterviewRangeReplies(
          [waitingInterview],
          false,
          ({ view, original, replacement, cb, read, evict, old, measure }) => {
            const originalItem = view([first], "First outbox projection");
            const reconciledItem = view([reconciled], "Outbox replacement");
            const firstView = versioned
              ? updateColdRecord(originalItem, (record) => ({
                  ...record,
                  blocksVersion: 1,
                }))
              : originalItem;
            const currentView = versioned
              ? updateColdRecord(reconciledItem, (record) => ({
                  ...record,
                  blocksVersion: 2,
                }))
              : reconciledItem;
            answerDecodedRange(cb, firstView, replacement());
            expect(read()).toEqual([first]);
            evict();
            answerDecodedRange(cb, currentView, replacement());
            expect(read()).toEqual([reconciled]);
            evict();
            if (versioned) {
              // The wire still explicitly names this item. Its older record
              // version cannot reverse the established correction for replay.
              const late = { ...first, timestamp: first.timestamp + 1 };
              answerDecodedRange(
                cb,
                updateColdRecord(
                  view([late], "Older outbox projection"),
                  (record) => ({
                    ...record,
                    blocksVersion: 1,
                  }),
                ),
                replacement(),
              );
              expect(read()[0].delivery).toEqual(first.delivery);
              evict();
            }
            answerDecodedRange(cb, old, original);
            expect({ block: read()[0], proof: measure().proof }).toMatchObject({
              block: {
                settlement: reconciled.settlement,
                outcome: "answered",
                delivery,
              },
              proof: true,
            });
          },
        );
      },
    );

    it.each([false, true])(
      "withholds a singleton after range-only duplicate evidence has no unique exact authority (shared settlement=%s)",
      (sharedSettlement) => {
        const first: InterviewBlock = {
          ...waitingInterview,
          questions: [
            {
              ...waitingInterview.questions[0],
              header: "First current opening",
            },
          ],
          timestamp: 6,
        };
        const second: InterviewBlock = { ...waitingInterview, timestamp: 7 };
        const complete = sharedSettlement
          ? [first, second].map((opening) =>
              settledInterviewBlock(opening, pendingDelivery),
            )
          : [first, second];
        withInterviewRangeReplies(
          [waitingInterview],
          false,
          ({ view, original, replacement, cb, read, evict, old, measure }) => {
            answerDecodedRange(
              cb,
              view(complete, "Both same-ID interview blocks"),
              replacement(),
            );
            expect(read()).toEqual(complete);
            evict();
            answerDecodedRange(cb, old, original);
            expect(read()).toEqual([waitingInterview]);
            expect(measure().proof).toBe(false);
          },
        );
      },
    );

    it.each([false, true])(
      "requires distinguishable delivery across an intermediate duplicate group (same settlement=%s)",
      (sharedSettlement) => {
        const first: InterviewBlock = {
          ...waitingInterview,
          questions: [
            { ...waitingInterview.questions[0], header: "First opening" },
          ],
        };
        const second: InterviewBlock = { ...waitingInterview, timestamp: 7 };
        const prior = settledInterviewBlock(first, pendingDelivery);
        const latest = settledInterviewBlock(prior, {
          ...pendingDelivery,
          delivery: deliveredAnswer,
          timestamp: 9,
        });
        withInterviewRangeReplies(
          sharedSettlement ? [prior] : [prior, second],
          false,
          ({
            view,
            original,
            replacement,
            cb,
            read,
            evict,
            old,
            measure,
            window: currentWindow,
          }) => {
            const middle = replacement();
            const current = replacement();
            answerDecodedRange(
              cb,
              view([latest, second], "Delivered"),
              current,
            );
            expect(read()).toEqual([latest, second]);
            evict();
            const intermediate = sharedSettlement
              ? [prior, settledInterviewBlock(second, pendingDelivery)]
              : [first, second];
            answerDecodedRange(
              cb,
              view(intermediate, "Older complete group"),
              middle,
            );
            expect(read()).toEqual(intermediate);
            const key = old.entries[1].rowId;
            const window = currentWindow();
            if (!sharedSettlement)
              expect(
                currentWindowCanProveRow(window, window, {
                  key,
                  ordinal: 1,
                  model: { id: key },
                }),
              ).toBe(false);
            evict();
            answerDecodedRange(cb, old, original);
            expect({ blocks: read(), proof: measure().proof }).toMatchObject({
              blocks: sharedSettlement ? [prior] : [latest, second],
              proof: !sharedSettlement,
            });
          },
        );
      },
    );

    function updateColdRecord(
      source: PublishedTranscript,
      write: (
        record: Extract<OpenMessage, { role: "assistant" }>,
      ) => OpenMessage,
    ): PublishedTranscript {
      return transcriptWithEvents(
        [...source.lookup.messagesById.values()].map((record) =>
          record.role === "assistant" &&
          record.messageId === "review-interview-record"
            ? write(record)
            : record,
        ),
        null,
        [...source.lookup.eventsById.values()],
      );
    }

    it.each([
      { evicted: false, outcome: "answered" },
      { evicted: true, outcome: "answered" },
      { evicted: true, outcome: "skipped" },
    ] as const)(
      "does not prove a lower-version copy before the host opened the GUI $outcome (evicted=$evicted)",
      ({ evicted, outcome }) => {
        withInterviewRangeReplies(
          [],
          false,
          ({
            original,
            replacement,
            cb,
            read,
            evict,
            old,
            measure,
            passiveProof,
            requests,
          }) => {
            const obsolete = updateColdRecord(old, (record) => ({
              ...record,
              blocksVersion: 1,
            }));
            const fresh = updateColdRecord(obsolete, (record) => {
              const opened = accumulateTurnContent(
                { blocks: record.blocks, blocksVersion: 1 },
                {
                  type: "interview.requested",
                  blockId: waitingInterview.blockId,
                  questions: waitingInterview.questions,
                  toolName: "AskUserQuestion",
                  timestamp: 5,
                },
              );
              const interview = opened.blocks.find(
                (block) => block.type === "interview",
              );
              if (interview === undefined)
                throw new Error("Expected runtime opening");
              const settled = settledInterviewBlock(interview, {
                ...pendingDelivery,
                outcome,
                reason: outcome === "skipped" ? "Keep the defaults" : null,
                draftAnswers:
                  outcome === "skipped" ? pendingDelivery.answers : [],
                delivery: outcome === "answered" ? deliveredAnswer : null,
              });
              return {
                ...record,
                blocksVersion: opened.blocksVersion + 1,
                blocks: opened.blocks.map((block) =>
                  block === interview ? settled : block,
                ),
              };
            });
            expect(
              answerDecodedRange(cb, fresh, replacement()).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toMatchObject([
              { outcome, settlement: { source: "gui" } },
            ]);
            if (evicted) evict();
            expect(
              answerDecodedRange(cb, obsolete, original).incompleteRowIds,
            ).toEqual([]);
            if (!evicted) {
              expect(read()).toMatchObject([
                { outcome, settlement: { source: "gui" } },
              ]);
              expect(measure().proof).toBe(true);
              return;
            }
            expect(measure().proof).toBe(false);
            const count = requests.length;
            passiveProof();
            expect(requests).toHaveLength(count + 1);
            const current = requests[count];
            expect(current).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
            answerDecodedRange(cb, fresh, current);
            expect(read()).toMatchObject([
              {
                outcome,
                settlement: { source: "gui" },
                ...(outcome === "answered"
                  ? {
                      answers: pendingDelivery.answers,
                      delivery: deliveredAnswer,
                    }
                  : {
                      draftAnswers: pendingDelivery.answers,
                      error: "Keep the defaults",
                    }),
              },
            ]);
            expect(measure().proof).toBe(true);
          },
        );
      },
    );

    it.each([
      { wireVersion: undefined, retained: true },
      { wireVersion: 2, retained: true },
      { wireVersion: 3, retained: false },
    ])(
      "uses the complete held record for an incomparable or equal reused-ID reply (version=$wireVersion)",
      ({ wireVersion, retained }) => {
        const first = settledInterviewBlock(waitingInterview, pendingDelivery);
        const second: InterviewBlock = {
          ...waitingInterview,
          questions: [
            { ...waitingInterview.questions[0], header: "Other opening" },
          ],
        };
        const complete: readonly InterviewBlock[] = [first, second];
        const image = {
          source: "figure.png",
          canonicalSource: "figure.png",
          state: "resolved" as const,
          attachmentHash: "a".repeat(64),
          mediaType: "image/png" as const,
          width: 10,
          height: 10,
        };
        const delivered = settledInterviewBlock(first, {
          ...pendingDelivery,
          delivery: deliveredAnswer,
          timestamp: 9,
        });
        withInterviewRangeReplies(
          [first],
          false,
          ({
            view,
            original,
            replacement,
            cb,
            read,
            siblingText,
            imageState,
            measure,
          }) => {
            const current = updateColdRecord(
              view(complete, "Complete held sibling"),
              (record) => ({
                ...record,
                blocksVersion: 2,
                imageResolutions: [image],
              }),
            );
            const wire = updateColdRecord(
              view([delivered], "Text on singleton wire"),
              (record) => ({
                ...record,
                ...(wireVersion === undefined
                  ? {}
                  : { blocksVersion: wireVersion }),
                imageResolutions: [
                  {
                    ...image,
                    state: "consent-required",
                    attachmentHash: null,
                    mediaType: null,
                  },
                ],
              }),
            );
            expect(
              answerDecodedRange(cb, current, replacement()).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual(complete);
            expect(
              answerDecodedRange(cb, wire, original).incompleteRowIds,
            ).toEqual([]);
            expect(read()).toEqual(
              retained ? [delivered, second] : [delivered],
            );
            expect(siblingText()).toMatchObject({
              text: retained
                ? "Complete held sibling"
                : "Text on singleton wire",
            });
            expect(imageState()).toBe(
              retained ? "resolved" : "consent-required",
            );
            expect(measure().proof).toBe(!retained);
          },
        );
      },
    );

    it("coalesces repeated same-ID interview requests through the production accumulator", () => {
      const request = {
        type: "interview.requested" as const,
        blockId: waitingInterview.blockId,
        toolName: "AskUserQuestion",
        timestamp: 5,
        questions: waitingInterview.questions,
      };
      const first = accumulateTurnContent(
        { blocks: [], blocksVersion: 0 },
        request,
      );
      const questions = [
        { ...request.questions[0], header: "Edited in place" },
      ];
      const second = accumulateTurnContent(first, {
        ...request,
        timestamp: 6,
        questions,
      });
      expect(second.blocks).toMatchObject([
        { type: "interview", questions, status: "streaming" },
      ]);
      const settled = accumulateTurnContent(second, {
        type: "interview.resolved",
        blockId: request.blockId,
        timestamp: 7,
        answers: pendingDelivery.answers,
      });
      expect(
        accumulateTurnContent(settled, { ...request, timestamp: 8 }).blocks,
      ).toEqual(settled.blocks);
      expect(settled.blocks).toMatchObject([
        { type: "interview", questions, outcome: "answered" },
      ]);
    });
  });
});

describe("passive follow repair for hidden bot rows", () => {
  it.each([
    "budget",
    "superseded",
    "control",
    "late",
    "displaced",
    "expired-superseded",
    "superseded-expired",
    "displaced-then-superseded",
  ] as const)("settles a hidden proof read (%s)", (scenario) => {
    const harness = createWindowedHarness();
    const node = document.createElement("div");
    const child = document.createElement("div");
    node.append(child);
    document.body.append(node);
    const box = new DOMRect(0, 0, 100, 100);
    vi.spyOn(child, "getBoundingClientRect").mockReturnValue(box);
    const callbacks = harness.callbacks();
    const store = harness.handle.store;
    const reader = userMessage("only-drawn-reader", 1);
    const base = assistantMessage("large-shared-record", 2);
    if (base.role !== "assistant") throw new Error("Expected assistant record");
    const exceedsBudget =
      scenario === "budget" || scenario === "late" || scenario === "displaced";
    const blockSize = exceedsBudget
      ? TRANSCRIPT_WINDOW_MAX_BYTES + 1
      : TRANSCRIPT_TAIL_MAX_BYTES + 1;
    const hiddenUsers: OpenMessage[] = [];
    const blocks: AssistantBlocks[number][] = [];
    for (let index = 0; index < 12; index += 1) {
      const user = userMessage(`agent-steered-${index}`, 2 * index + 3);
      if (user.role !== "user") throw new Error("Expected user record");
      hiddenUsers.push({
        ...user,
        sender: base.sender,
        message: {
          kind: "agent",
          content: { type: "text", text: "Internal steer" },
          fromAgentId: "agent-2",
          senderTitle: null,
          senderHarnessId: null,
          reply: { expectsReply: false },
        },
      });
      blocks.push({
        type: "text",
        blockId: `invisible-prose-${index}`,
        timestamp: 2 * index + 2,
        status: "completed",
        text: index === 0 ? "x".repeat(blockSize) : "Internal prose",
        providerNotice: null,
      });
      blocks.push({
        type: "steer",
        blockId: `invisible-steer-${index}`,
        timestamp: 2 * index + 3,
        status: "completed",
        queueItemId: `queue-${index}`,
        messageId: user.messageId,
        content: { type: "doc" },
        mode: "safe_point",
        sender: base.sender,
      });
    }
    const assistant: OpenMessage = { ...base, startedAt: null, blocks };
    const input = {
      chatId: CHAT_ID,
      activeTurnId: null,
      messages: [reader, assistant, ...hiddenUsers],
      events: [],
    };
    const entries = buildRowSkeleton(input, () => "", null);
    let projected = projectTranscriptRows(input);
    let lookup = buildTranscriptRecordLookup(input.messages, []);
    const tail = sliceTranscriptTail(
      projected,
      lookup,
      TRANSCRIPT_TAIL_MAX_BYTES,
      null,
    );
    const first = entries[1];
    expect(entries.length).toBe(25);
    expect(courierHidesUnloadedRow(first)).toBe(false);
    expect(courierHidesUnloadedRow(entries.at(-1) ?? null)).toBe(true);
    expect(projected[1].context).toEqual({ legacyRowAnchorAt: 1 });
    expect(tail.rowIds).toEqual([]);
    const display: RenderedMessagesDisplayContext = {
      resolveUserSenderLabel: () => "You",
      resolveUserSenderAvatarUrl: () => null,
      resolveAgentSenderDisplay: () => ({
        senderLabel: "Bot",
        providerLabel: "",
        modelLabel: null,
      }),
      resolveAgentReasoningLabel: () => null,
      resolveAgentServiceTierLabel: () => null,
      contentBlocksPreview: () => "",
    };
    const latest = (): ChatLoadRangeRequest => {
      const request = harness.rangeRequests.at(-1);
      if (request === undefined) throw new Error("Expected request");
      return request;
    };
    const deliver = (request: ChatLoadRangeRequest): void => {
      const reply = sliceTranscriptRange(projected, lookup, request, null);
      expect(reply.incompleteRowIds).toEqual([]);
      callbacks.onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          ...reply,
          requestId: request.requestId,
          epoch: request.epoch,
          rowIds: [...reply.rowIds],
          messages: [...reply.messages],
          events: [...reply.events],
          incompleteRowIds: [...reply.incompleteRowIds],
        },
      });
    };
    const modelInput = () => {
      const state = store.getState();
      return {
        messages: state.messages,
        events: state.events,
        rowContext: state.transcriptRowContext,
        pendingUserMessages: [],
        withdrawnMessageId: null,
        liveAssistantMessage: null,
        activeTurn: null,
        runStatus: "idle" as const,
        setupCardWindows: [],
        epicId: EPIC_ID,
        ownerId: CHAT_ID,
        ownerKind: "chat" as const,
        viewTabId: "test",
      };
    };
    try {
      const opening = windowedSnapshot({
        epoch: 1,
        rowCount: entries.length,
        tailFromOrdinal: tail.fromOrdinal,
        tailMessages: [],
        accumulatedFileChangeCount: 0,
      });
      callbacks.onWindowedSnapshot({
        ...opening,
        snapshot: {
          ...opening.snapshot,
          tail: {
            ...tail,
            rowIds: [],
            messages: [],
            events: [],
            incompleteRowIds: [],
          },
        },
      });
      callbacks.onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 1,
          fromOrdinal: 0,
          entries: [...entries],
          isFinal: true,
        },
      });
      store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 1 });
      for (let frame = 0; frame < 6; frame += 1) {
        const window = store.getState().transcriptWindow;
        if (
          isTailHydrated(window) &&
          window.records.messages.has(reader.messageId)
        )
          break;
        deliver(latest());
      }
      const initial = store.getState().transcriptWindow;
      expect(isTailHydrated(initial)).toBe(true);
      expect(initial.records.messages.has(assistant.messageId)).toBe(true);
      expect(
        initial.spans.some(({ rowIds }) => rowIds.includes(first.rowId)),
      ).toBe(false);
      expect(
        planTranscriptHydration(initial, { fromOrdinal: 0, toOrdinal: 1 }, []),
      ).toBeNull();
      const initialRequests = harness.rangeRequests.length;
      const proofRequests = () =>
        harness.rangeRequests
          .slice(initialRequests)
          .filter(({ fromOrdinal }) => fromOrdinal >= 1 && fromOrdinal <= 3)
          .map(({ fromOrdinal, toOrdinal }) => [fromOrdinal, toOrdinal]);
      const model = renderHook(
        ({ input }) => useRenderedMessages(input, display),
        {
          initialProps: { input: modelInput() },
        },
      );
      try {
        const prove = () => {
          model.rerender({ input: modelInput() });
          const { transcriptWindow: window, requestPassiveFollowBodyProof } =
            store.getState();
          const messages = model.result.current;
          const drawn = projectCourierTranscript({
            exchangePeers: NO_EXCHANGE_PEERS,
            messages,
            judgingApprovalIds: new Set(),
          });
          const drawnIds = new Set(drawn.map(({ id }) => id));
          const withheldRowIds = new Set(
            messages.filter(({ id }) => !drawnIds.has(id)).map(({ id }) => id),
          );
          expect(withheldRowIds.has(first.rowId)).toBe(true);
          // With a hydrated tail and no greeting or history cut, the production
          // view keeps every undecided placeholder and masks withheld models.
          const rows = transcriptRowsForView(
            transcriptListRows({
              window,
              rendered: drawn,
              splitLongTurns: false,
              oldHistory: null,
            }),
            { withheldRowIds, hidesUnloadedRow: courierHidesUnloadedRow },
          );
          expect(rows.map(({ key }) => key)).toEqual([reader.messageId]);
          expect(visibleOrdinalRange(rows, 0, rows.length)).toEqual({
            fromOrdinal: 0,
            toOrdinal: 1,
          });
          return renderedTailIsCurrent(
            {
              getScrollableNode: () => node,
              getState: () => ({
                data: rows,
                indexByKey: () => 0,
                keyAtIndex: (index) => rows[index].key,
                elementAtIndex: () => child,
                sizeAtIndex: () => 100,
              }),
            },
            rows,
            reader.messageId,
            {
              indexedRowCount: window.rowCount,
              omittedOrdinals: currentFollowOmittedOrdinals(
                window,
                withheldRowIds,
              ),
              isIndexedGapOmitted: (ordinal) =>
                currentFollowIndexGapCanBeOmitted(
                  window,
                  ordinal,
                  courierHidesUnloadedRow,
                  (fromOrdinal) =>
                    requestPassiveFollowBodyProof(
                      fromOrdinal,
                      reader.messageId,
                    ),
                ),
              isCurrent: (row) =>
                row.kind === "hydrated" &&
                currentWindowCanProveRow(window, window, {
                  ...row,
                  hidesIndexedRow: courierHidesUnloadedRow,
                }),
            },
          );
        };
        const deliverDisplacedRead = (): void => {
          const passive = latest();
          expect(proofRequests()).toEqual([[1, 1]]);
          expect(
            initial.spans.some((span) =>
              span.rowIds.includes(entries[2].rowId),
            ),
          ).toBe(false);
          store.getState().requestFindReadOrdinal(2);
          const ordinary = latest();
          expect(proofRequests()).toEqual([
            [1, 1],
            [2, 2],
          ]);
          deliver(passive);
          expect(proofRequests()).toEqual([
            [1, 1],
            [2, 2],
          ]);
          deliver(ordinary);
          expect(
            store
              .getState()
              .transcriptWindow.spans.some((span) =>
                span.rowIds.includes(entries[2].rowId),
              ),
          ).toBe(true);
          expect(
            store
              .getState()
              .transcriptWindow.spans.some((span) =>
                span.rowIds.includes(first.rowId),
              ),
          ).toBe(false);
          expect(proofRequests()).toEqual([
            [1, 1],
            [2, 2],
          ]);
        };
        const displacedFirst = scenario === "displaced-then-superseded";
        const hiddenReads = () =>
          proofRequests().filter(([from]) => from === 1);
        const deliverSupersededRead = (): void => {
          const obsolete = latest();
          if (displacedFirst) {
            store.getState().reportVisibleTranscriptRange(null);
            store.getState().requestFindReadOrdinal(2);
            expect(latest()).toMatchObject({ fromOrdinal: 2, toOrdinal: 2 });
            expect(latest().requestId).not.toBe(obsolete.requestId);
            store.getState().requestFindReadOrdinal(null);
          }
          const oldProjected = projected;
          const oldLookup = lookup;
          const deliverObsolete = () => {
            const currentProjected = projected;
            const currentLookup = lookup;
            projected = oldProjected;
            lookup = oldLookup;
            deliver(obsolete);
            projected = currentProjected;
            lookup = currentLookup;
          };
          const changed = {
            ...assistant,
            blocks: blocks.map((block, index) =>
              index === 0 && block.type === "text"
                ? { ...block, text: block.text + "updated" }
                : block,
            ),
          };
          const next = {
            ...input,
            messages: [reader, changed, ...hiddenUsers],
          };
          const freshEntry = buildRowSkeleton(next, () => "", null)[1];
          expect(freshEntry.bodyDigest).not.toBe(first.bodyDigest);
          callbacks.onIndexChanged({
            kind: "indexChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            epoch: 1,
            rowCount: entries.length,
            indexRevision: 1,
            changes: [
              {
                type: "updated",
                entries: [{ ordinal: 1, entry: freshEntry }],
              },
            ],
          });
          // Main invalidates the mounted tail when it shares the changed
          // record. Answer ordinary reads with the current body, while the
          // original passive response still carries its old body.
          projected = projectTranscriptRows(next);
          lookup = buildTranscriptRecordLookup(next.messages, []);
          if (displacedFirst) {
            expect(latest()).toMatchObject({
              fromOrdinal: 5,
              toOrdinal: entries.length - 1,
            });
            expect(hiddenReads()).toEqual([[1, 1]]);
          }
          const served = new Set<string>();
          for (let count = 0; count < 4; count += 1) {
            const request = latest();
            if (
              request.requestId === obsolete.requestId ||
              request.fromOrdinal === 1 ||
              served.has(request.requestId)
            )
              break;
            served.add(request.requestId);
            deliver(request);
          }
          if (expiresLast) {
            expect(isTailHydrated(store.getState().transcriptWindow)).toBe(
              true,
            );
            vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
            // The original response and a new proof check are not needed to
            // wake the displaced, superseded demand.
            expect(hiddenReads()).toEqual([
              [1, 1],
              [1, 1],
            ]);
          }
          const before = store.getState().transcriptWindow;
          deliverObsolete();
          expect(store.getState().transcriptWindow).toBe(before);
          expect(hiddenReads()).toEqual([
            [1, 1],
            [1, 1],
          ]);
          const retry = harness.rangeRequests.findLast(
            ({ fromOrdinal, toOrdinal }) =>
              fromOrdinal === 1 && toOrdinal === 1,
          );
          if (retry === undefined) throw new Error("Expected replacement read");
          expect(retry.requestId).not.toBe(obsolete.requestId);
          deliverObsolete();
          expect(hiddenReads()).toHaveLength(2);
        };
        const expiresFirst =
          scenario === "late" || scenario === "expired-superseded";
        const expiresLast = scenario === "superseded-expired" || displacedFirst;
        const usesTimer = expiresFirst || expiresLast;
        if (usesTimer) vi.useFakeTimers();
        const verifyProofReplies = (): void => {
          expect(prove()).toBe(false);
          if (expiresFirst) {
            vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
            expect(proofRequests()).toEqual([[1, 1]]);
          }
          if (scenario === "late") {
            expect(prove()).toBe(false);
            expect(proofRequests()).toEqual([[1, 1]]);
          }
          if (scenario === "displaced") {
            deliverDisplacedRead();
            return;
          }
          if (
            scenario === "superseded" ||
            scenario === "expired-superseded" ||
            expiresLast
          )
            deliverSupersededRead();
          if (!exceedsBudget) {
            expect(latest()).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
            deliver(latest());
            expect(
              store
                .getState()
                .transcriptWindow.spans.some(({ rowIds }) =>
                  rowIds.includes(first.rowId),
                ),
            ).toBe(true);
            expect(prove()).toBe(false);
            expect(proofRequests().slice(-2)).toEqual([
              [1, 1],
              [3, 3],
            ]);
            deliver(latest());
            const expectedHiddenReads = scenario === "control" ? 2 : 3;
            const findReads = displacedFirst ? 1 : 0;
            expect(proofRequests()).toHaveLength(
              expectedHiddenReads + findReads,
            );
            if (displacedFirst) {
              // Returning to the viewport repairs ordinary rows that were
              // left cold when the Find wait was released. The passive
              // replacement and the next hidden read have already arrived.
              store.getState().reportVisibleTranscriptRange({
                fromOrdinal: 0,
                toOrdinal: 3,
              });
              const served = new Set<string>();
              for (let count = 0; count < 2; count += 1) {
                const request = latest();
                if (
                  request.fromOrdinal === 1 ||
                  request.fromOrdinal === 3 ||
                  served.has(request.requestId)
                )
                  break;
                served.add(request.requestId);
                deliver(request);
              }
            }
            expect(prove()).toBe(true);
            if (displacedFirst) {
              vi.advanceTimersByTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
              expect(prove()).toBe(true);
              expect(hiddenReads()).toHaveLength(2);
            }
            return;
          }
          const before = store.getState().transcriptWindow;
          deliver(latest());
          const after = store.getState().transcriptWindow;
          expect(after.records.messages.has(assistant.messageId)).toBe(true);
          expect(after.spans.map(({ rowIds }) => rowIds)).toEqual(
            before.spans.map(({ rowIds }) => rowIds),
          );
          expect(after.spans).not.toBe(before.spans);
          expect(prove()).toBe(false);
          expect(proofRequests()).toEqual([[1, 1]]);
        };
        verifyProofReplies();
      } finally {
        model.unmount();
        vi.useRealTimers();
      }
    } finally {
      node.remove();
      harness.handle.dispose();
    }
  });
  it.each(["one gap fits", "both gaps fit", "eviction after proof"])(
    "limits passive Courier reads to one measured proof attempt (%s)",
    (scenario) => {
      const bothFit = scenario !== "one gap fits";
      const harness = createWindowedHarness();
      const store = harness.handle.store;
      const callbacks = harness.callbacks();
      const reader = userMessage("cycle-reader", 1);
      const makeTurn = (id: string, at: number) => {
        const assistant = assistantMessage(`cycle-${id}`, at);
        const steer = userMessage(`steer-${id}`, at + 1);
        if (assistant.role !== "assistant" || steer.role !== "user")
          throw new Error("Expected an assistant and a steer record");
        const recordedUser: OpenMessage = {
          ...steer,
          sender: assistant.sender,
          message: {
            kind: "agent",
            content: { type: "text", text: "Internal steer" },
            fromAgentId: "agent-2",
            senderTitle: null,
            senderHarnessId: null,
            reply: { expectsReply: false },
          },
        };
        const recordedAssistant: OpenMessage = {
          ...assistant,
          turnId: id,
          startedAt: null,
          blocks: [
            {
              type: "text",
              blockId: `prose-${id}`,
              timestamp: at,
              status: "completed",
              text: "x".repeat(2 * 1024 * 1024),
              providerNotice: null,
            },
            {
              type: "steer",
              blockId: `steer-${id}`,
              timestamp: at + 1,
              status: "completed",
              queueItemId: `queue-${id}`,
              messageId: steer.messageId,
              content: { type: "doc" },
              mode: "safe_point",
              sender: assistant.sender,
            },
          ],
        };
        return [recordedAssistant, recordedUser];
      };
      const a = makeTurn("cycle-a", 2);
      const b = makeTurn("cycle-b", 10);
      const hiddenTail = {
        ...b[1],
        messageId: "hidden-cycle-tail",
        timestamp: 20,
      };
      const messages = [reader, ...a, ...b, hiddenTail];
      const publication = {
        chatId: CHAT_ID,
        activeTurnId: null,
        messages,
        events: [],
      };
      const rows = projectTranscriptRows(publication);
      const entries = buildRowSkeleton(publication, () => "", null);
      const lookup = buildTranscriptRecordLookup(messages, []);
      const first = entries[1],
        second = entries[3];
      const node = document.createElement("div");
      const child = document.createElement("div");
      document.body.append(node);
      node.append(child);
      Object.defineProperty(node, "clientHeight", {
        value: 100,
        configurable: true,
      });
      child.getBoundingClientRect = () =>
        DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 100 });
      node.getBoundingClientRect = () => child.getBoundingClientRect();
      const runtime = getProcessMemoryRuntime();
      const pressureId = "cold-review-other-chat";
      const planeId = BUDGET_PLANE_IDS.chatWindows;
      const releases: (() => void)[] = [];
      const latest = () => {
        const request = harness.rangeRequests.at(-1);
        if (request === undefined) throw new Error("Expected a range request");
        return request;
      };
      const deliver = (request: ChatLoadRangeRequest) => {
        const reply = sliceTranscriptRange(rows, lookup, request, null);
        expect(reply.incompleteRowIds).toEqual([]);
        callbacks.onRange({
          kind: "range",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          range: {
            ...reply,
            requestId: request.requestId,
            epoch: request.epoch,
            rowIds: [...reply.rowIds],
            messages: [...reply.messages],
            events: [...reply.events],
            incompleteRowIds: [...reply.incompleteRowIds],
          },
        });
      };
      const display: RenderedMessagesDisplayContext = {
        resolveUserSenderLabel: () => "You",
        resolveUserSenderAvatarUrl: () => null,
        resolveAgentSenderDisplay: () => ({
          senderLabel: "Bot",
          providerLabel: "",
          modelLabel: null,
        }),
        resolveAgentReasoningLabel: () => null,
        resolveAgentServiceTierLabel: () => null,
        contentBlocksPreview: () => "",
      };
      const modelInput = () => {
        const state = store.getState();
        return {
          messages: state.messages,
          events: state.events,
          rowContext: state.transcriptRowContext,
          pendingUserMessages: [],
          withdrawnMessageId: null,
          liveAssistantMessage: null,
          activeTurn: null,
          runStatus: "idle" as const,
          setupCardWindows: [],
          epicId: EPIC_ID,
          ownerId: CHAT_ID,
          ownerKind: "chat" as const,
          viewTabId: "cycle",
        };
      };
      try {
        expect(entries.map(({ role }) => role)).toEqual([
          "user",
          "assistant",
          "user",
          "assistant",
          "user",
          "user",
        ]);
        expect(courierHidesUnloadedRow(entries[2])).toBe(true);
        expect(courierHidesUnloadedRow(entries[4])).toBe(true);
        const tail = sliceTranscriptTail(
          rows,
          lookup,
          TRANSCRIPT_TAIL_MAX_BYTES,
          null,
        );
        expect(tail.rowIds).toEqual([hiddenTail.messageId]);
        const opening = windowedSnapshot({
          epoch: 1,
          rowCount: entries.length,
          tailFromOrdinal: tail.fromOrdinal,
          tailMessages: tail.messages,
          accumulatedFileChangeCount: 0,
        });
        callbacks.onWindowedSnapshot({
          ...opening,
          snapshot: {
            ...opening.snapshot,
            tail: {
              ...tail,
              rowIds: [...tail.rowIds],
              messages: [...tail.messages],
              events: [...tail.events],
              incompleteRowIds: [...tail.incompleteRowIds],
            },
          },
        });
        callbacks.onSkeletonChunk({
          kind: "skeletonChunk",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          chunk: {
            epoch: 1,
            fromOrdinal: 0,
            entries: [...entries],
            isFinal: true,
          },
        });
        store
          .getState()
          .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 1 });
        releases.push(store.getState().holdTranscriptOrdinal(2));
        releases.push(store.getState().holdTranscriptOrdinal(4));
        for (let frame = 0; frame < 12; frame += 1) {
          const window = store.getState().transcriptWindow;
          if (
            isTailHydrated(window) &&
            window.records.messages.has(reader.messageId) &&
            window.spans.some((span) =>
              span.rowIds.includes(entries[2].rowId),
            ) &&
            window.spans.some((span) => span.rowIds.includes(entries[4].rowId))
          )
            break;
          deliver(latest());
        }
        // The visible reader request can be displaced by the two held rows.
        // Main resumes that existing wait instead of sending it a second time.
        if (
          !store
            .getState()
            .transcriptWindow.spans.some((span) =>
              span.rowIds.includes(reader.messageId),
            )
        ) {
          const readerRequest = harness.rangeRequests.find(
            (request) => request.fromOrdinal === 0 && request.toOrdinal === 0,
          );
          if (readerRequest === undefined)
            throw new Error("Missing visible reader request");
          deliver(readerRequest);
        }
        const initial = store.getState().transcriptWindow;
        expect(initial.spans.map(({ fromOrdinal }) => fromOrdinal)).toEqual([
          0, 2, 4, 5,
        ]);
        const plane = runtime.accountant
          .snapshot()
          .planes.find((entry) => entry.planeId === planeId);
        if (!plane) throw new Error("Expected chat-window budget");
        const contextBytes = (ordinal: number) =>
          new TextEncoder().encode(
            JSON.stringify({ [entries[ordinal].rowId]: rows[ordinal].context }),
          ).length;
        const contexts = [contextBytes(1), contextBytes(3)];
        const headroom = bothFit
          ? contexts[0] + contexts[1]
          : Math.max(...contexts);
        runtime.accountant.settle(
          planeId,
          pressureId,
          plane.softLimitBytes - plane.settledBytes - headroom,
        );
        const count = harness.rangeRequests.length;
        const targets = () =>
          harness.rangeRequests
            .slice(count)
            .map(({ fromOrdinal }) => fromOrdinal);
        const model = renderHook(
          ({ input }) => useRenderedMessages(input, display),
          {
            initialProps: { input: modelInput() },
          },
        );
        try {
          const prove = () => {
            model.rerender({ input: modelInput() });
            const { transcriptWindow: window, requestPassiveFollowBodyProof } =
              store.getState();
            const rendered = model.result.current;
            const visible = projectCourierTranscript({
              exchangePeers: NO_EXCHANGE_PEERS,
              messages: rendered,
              judgingApprovalIds: new Set(),
            });
            const drawn = new Set(visible.map(({ id }) => id));
            const withheldRowIds = new Set(
              rendered.filter(({ id }) => !drawn.has(id)).map(({ id }) => id),
            );
            expect(
              withheldRowIds.has(first.rowId) &&
                withheldRowIds.has(second.rowId),
            ).toBe(true);
            const listRows = transcriptRowsForView(
              transcriptListRows({
                window,
                rendered: visible,
                splitLongTurns: false,
                oldHistory: null,
              }),
              { withheldRowIds, hidesUnloadedRow: courierHidesUnloadedRow },
            );
            expect(listRows.map(({ key }) => key)).toEqual([reader.messageId]);
            return renderedTailIsCurrent(
              {
                getScrollableNode: () => node,
                getState: () => ({
                  data: listRows,
                  indexByKey: () => 0,
                  keyAtIndex: (index) => listRows[index].key,
                  elementAtIndex: () => child,
                  sizeAtIndex: () => 100,
                }),
              },
              listRows,
              reader.messageId,
              {
                indexedRowCount: window.rowCount,
                onProven: () =>
                  store
                    .getState()
                    .completePassiveFollowBodyProof(reader.messageId),
                omittedOrdinals: currentFollowOmittedOrdinals(
                  window,
                  withheldRowIds,
                ),
                isIndexedGapOmitted: (ordinal) =>
                  currentFollowIndexGapCanBeOmitted(
                    window,
                    ordinal,
                    courierHidesUnloadedRow,
                    (fromOrdinal) =>
                      requestPassiveFollowBodyProof(
                        fromOrdinal,
                        reader.messageId,
                      ),
                  ),
                isCurrent: (row) =>
                  row.kind === "hydrated" &&
                  currentWindowCanProveRow(window, window, {
                    ...row,
                    hidesIndexedRow: courierHidesUnloadedRow,
                  }),
              },
            );
          };
          const currentWindow = () => store.getState().transcriptWindow;
          const fresh = (ordinal: number) =>
            currentWindow().spans.some(
              (span) =>
                span.rowIds[ordinal - span.fromOrdinal] ===
                entries[ordinal].rowId,
            );
          expect(prove()).toBe(false);
          expect(targets()).toEqual([1]);
          deliver(latest());
          expect([fresh(1), fresh(3)]).toEqual([true, false]);
          expect(prove()).toBe(false);
          expect(targets()).toEqual([1, 3]);
          deliver(latest());
          expect([fresh(1), fresh(3)]).toEqual([bothFit, true]);
          expect(currentWindow().skeleton).toBe(initial.skeleton);
          expect(
            planTranscriptHydration(
              currentWindow(),
              { fromOrdinal: 0, toOrdinal: 1 },
              [2, 4],
            ),
          ).toBeNull();
          expect(prove()).toBe(bothFit);
          if (!bothFit && targets().length > 2) {
            deliver(latest());
            expect([fresh(1), fresh(3)]).toEqual([true, false]);
            expect(prove()).toBe(false);
          }
          expect(targets()).toEqual([1, 3]);

          if (scenario === "eviction after proof") {
            runtime.accountant.settle(
              planeId,
              pressureId,
              plane.softLimitBytes - plane.settledBytes - Math.max(...contexts),
            );
            runtime.accountant.reconcile(planeId);
            const evicted = fresh(1) ? 3 : 1;
            expect([fresh(1), fresh(3)].filter(Boolean)).toHaveLength(1);
            expect(currentWindow().skeleton).toBe(initial.skeleton);
            expect(currentWindow().indexRevision).toBe(initial.indexRevision);
            runtime.accountant.release(planeId, pressureId);
            expect(
              planTranscriptHydration(
                currentWindow(),
                { fromOrdinal: 0, toOrdinal: 1 },
                [2, 4],
              ),
            ).toBeNull();
            expect(prove()).toBe(false);
            expect(targets()).toEqual([1, 3, evicted]);
            deliver(latest());
            expect(prove()).toBe(true);
            expect(targets()).toEqual([1, 3, evicted]);
          }
        } finally {
          model.unmount();
        }
      } finally {
        runtime.accountant.release(planeId, pressureId);
        for (const release of releases) release();
        node.remove();
        harness.handle.dispose();
      }
    },
  );
});
