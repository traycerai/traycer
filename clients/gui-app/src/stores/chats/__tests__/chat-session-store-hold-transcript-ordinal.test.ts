import { moveJumpHold, setBlockingRead } from "./jump-hydration-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type {
  ChatLoadRangeRequest,
  ChatTranscriptDerived,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  HYDRATION_REQUEST_TIMEOUT_MS,
  MAX_OUTSTANDING_HYDRATION_REQUESTS,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { TRANSCRIPT_WINDOW_MAX_BYTES } from "@/stores/chats/transcript-window";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { appLogger } from "@/lib/logger";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { RecordFingerprintMemo } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import { skeletonResumeBlockDigest } from "@traycer/protocol/persistence/chat-transcript/skeleton-resume";

/**
 * `holdTranscriptOrdinal` is REQUIRED hydration for as long as a surface
 * outside the transcript shows the row (a bot thread's post in its panel),
 * never a viewport move. Each hold is its own entry, so two surfaces on one
 * row release independently.
 * Driven through the real store and its real planner; only the stream client
 * is a double, recording every `loadRange` the store sends.
 */
const EPIC_ID = "epic-hold";
const CHAT_ID = "chat-hold";
const OWNER_ID = "owner-hold";

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

function userMessage(messageId: string, timestamp: number): Message {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp,
    sessionAnchor: null,
  };
}

interface Harness {
  readonly handle: ChatSessionStoreHandle;
  readonly rangeRequests: ChatLoadRangeRequest[];
  callbacks(): ChatStreamCallbacks;
  setRequestObserver(
    observer: ((request: ChatLoadRangeRequest) => void) | null,
  ): void;
}

function createHarness(): Harness {
  return createHarnessOnLine(null);
}
function createHarnessOnLine(line: number | null): Harness {
  const rangeRequests: ChatLoadRangeRequest[] = [];
  let callbacks: ChatStreamCallbacks | null = null;
  let requestObserver: ((request: ChatLoadRangeRequest) => void) | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-hold",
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
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: (request) => {
          rangeRequests.push(request);
          requestObserver?.(request);
        },
        requestResnapshot: () => undefined,
        heldRecordsLine: () => line,
        close: () => undefined,
      };
    },
  });
  return {
    handle,
    rangeRequests,
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
    setRequestObserver: (observer) => {
      requestObserver = observer;
    },
  };
}

function buildWindowedSnapshot(input: {
  readonly epoch: number;
  readonly rowCount: number;
  readonly tailFromOrdinal: number;
  readonly tailMessages: readonly Message[];
  readonly pendingInterviews: readonly {
    readonly blockId: string;
    readonly requestedAt: number;
  }[];
  readonly interviewAnswerability: readonly {
    readonly blockId: string;
    readonly ordinal: number | null;
  }[];
  readonly bot: boolean;
}): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  const derived: ChatTranscriptDerived = {
    latestAssistantUsage: null,
    pinnedTodo: null,
    pinnedTaskTodoItems: [],
    latestForkableAssistantMessageId: null,
    restorableSetupInterruption: null,
    interviewAnswerability: [...input.interviewAnswerability],
    latestAssistantAuthFailureTurnKey: null,
    setupCardWindows: [],
  };
  const baseSnapshot = {
    chat: {
      id: CHAT_ID,
      parentId: null,
      userId: OWNER_ID,
      hostId: "host-hold",
      title: "Hold",
      createdAt: 1,
      updatedAt: 1,
      isTitleEditedByUser: false,
      settings: null,
      archivedAt: null,
      activeSessionChain: null,
      claudePendingWakes: [],
      pinnedUserProviderHandle: null,
    },
    access: { role: "owner" as const, ownerUserId: OWNER_ID, canAct: true },
    queue: { status: "idle" as const, items: [] },
    runStatus: "idle" as const,
    activeTurn: null,
    pendingApprovals: [],
    pendingInterviews: [...input.pendingInterviews],
    pendingRequests: [],
    worktreeBinding: null,
    missingWorktreePaths: [],
    pendingFileEditApprovals: [],
    accumulatedFileChangeCount: 0,
    managedCommands: [],
    heldUpdates: [],
    portForwards: [],
    transcriptEpoch: input.epoch,
    rowCount: input.rowCount,
    indexRevision: null,
    tail: {
      fromOrdinal: input.tailFromOrdinal,
      messages: [...input.tailMessages],
      events: [],
    },
    derived,
  };
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: input.bot
      ? {
          ...baseSnapshot,
          chatRole: { kind: "bot" },
          accessVerdict: { kind: "allowed" },
          publication: { kind: "published" },
        }
      : baseSnapshot,
  };
}

/** 40 rows, the tail (20..39) hydrated, and the reader parked on it. */
function primeWindowAtTail(
  harness: Harness,
  rowCount: number,
  tailFromOrdinal: number,
  tailMessage: Message,
): void {
  harness.callbacks().onWindowedSnapshot(
    buildWindowedSnapshot({
      epoch: 1,
      rowCount,
      tailFromOrdinal,
      tailMessages: [tailMessage],
      pendingInterviews: [],
      interviewAnswerability: [],
      bot: false,
    }),
  );
  // A visible range wholly inside the hydrated tail: the viewport asks for
  // nothing, so any request after this is the find read's alone.
  harness.handle.store
    .getState()
    .reportVisibleTranscriptRange({ fromOrdinal: 30, toOrdinal: 40 });
}

function skeletonEntry(ordinal: number): RowSkeletonEntry {
  return {
    rowId: `row-${ordinal}`,
    createdAt: ordinal,
    role: "user",
    byteLength: 128,
    bodyDigest: `d${ordinal}`,
  };
}

function primeIndexedBotAtTail(
  harness: Harness,
  rowCount: number,
  tailFromOrdinal: number,
  epoch: number,
): void {
  harness.callbacks().onWindowedSnapshot(
    buildWindowedSnapshot({
      epoch,
      rowCount,
      tailFromOrdinal,
      tailMessages: Array.from(
        { length: rowCount - tailFromOrdinal },
        (_unused, index) => {
          const ordinal = tailFromOrdinal + index;
          return userMessage(`row-${ordinal}`, ordinal);
        },
      ),
      pendingInterviews: [],
      interviewAnswerability: [],
      bot: true,
    }),
  );
  harness.callbacks().onSkeletonChunk({
    kind: "skeletonChunk",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    chunk: {
      epoch,
      fromOrdinal: 0,
      entries: Array.from({ length: rowCount }, (_unused, ordinal) =>
        skeletonEntry(ordinal),
      ),
      isFinal: true,
    },
  });
}

function deliverRangeResponse(
  harness: Harness,
  request: ChatLoadRangeRequest,
  rowCount: number,
): void {
  const count = request.toOrdinal - request.fromOrdinal + 1;
  harness.callbacks().onRange({
    kind: "range",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    range: {
      requestId: request.requestId,
      epoch: request.epoch,
      fromOrdinal: request.fromOrdinal,
      rowIds: Array.from(
        { length: count },
        (_unused, index) => `row-${request.fromOrdinal + index}`,
      ),
      messages: Array.from({ length: count }, (_unused, index) => {
        const ordinal = request.fromOrdinal + index;
        return userMessage(`row-${ordinal}`, ordinal);
      }),
      events: [],
      rowContext: {},
      reachedStart: request.fromOrdinal === 0,
      reachedEnd: request.toOrdinal + 1 === rowCount,
    },
  });
}

function hasOrdinalInSpans(harness: Harness, ordinal: number): boolean {
  return harness.handle.store
    .getState()
    .transcriptWindow.spans.some(
      (span) =>
        ordinal >= span.fromOrdinal &&
        ordinal < span.fromOrdinal + span.rowIds.length,
    );
}

function oversizedUserMessage(messageId: string, timestamp: number): Message {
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
                text: "x".repeat(TRANSCRIPT_WINDOW_MAX_BYTES + 1024),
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

describe("chat-session-store - held transcript ordinals", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    "original",
    "delta-before-confirmation",
    "delta-after-confirmation",
    "timeout-late-successes",
    "advanced-before-confirmation",
  ] as const)(
    "offers certified coverage on a cold scroll range: %s",
    (deliveryOrder) => {
      if (deliveryOrder === "timeout-late-successes") {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "performance"],
        });
      }
      const harness = createHarnessOnLine(79);
      try {
        const blocks: unknown[] = [];
        const users: Message[] = [];
        for (let i = 0; i < 39; i += 1) {
          const messageId = `steer-${i}`;
          blocks.push({
            blockId: `text-${i}`,
            timestamp: i + 1,
            status: "completed",
            type: "text",
            text: "x".repeat(36000),
            providerNotice: null,
          });
          blocks.push({
            blockId: `steer-block-${i}`,
            timestamp: i + 1,
            status: "completed",
            type: "steer",
            queueItemId: `queue-${i}`,
            messageId,
            content: CONTENT,
            mode: "safe_point",
            sender: null,
          });
          users.push(userMessage(messageId, i + 1));
        }
        blocks.push({
          blockId: "terminal-text",
          timestamp: 40,
          status: "streaming",
          type: "text",
          text: "last part",
          providerNotice: null,
        });
        const assistant = messageSchema.parse({
          role: "assistant",
          messageId: "held-assistant",
          blocksVersion: 9,
          sender: {
            type: "agent",
            harnessId: "codex",
            agentId: "agent-held",
            displayName: null,
            reply: { expectsReply: false },
            inReplyTo: null,
          },
          blocks,
          startedAt: 1,
          timestamp: 30,
          turnId: "held-turn",
          usage: null,
          reasoningEffort: null,
          serviceTier: null,
          imageResolutions: [],
        });
        const messages = [assistant, ...users];
        const input = {
          chatId: CHAT_ID,
          activeTurnId: "held-turn",
          messages,
          events: [],
        };
        const rows = projectTranscriptRows(input);
        const skeleton = buildRowSkeleton(
          input,
          transcriptPreviewProjection,
          new RecordFingerprintMemo(),
        );
        expect(rows).toHaveLength(79);
        const base = buildWindowedSnapshot({
          epoch: 1,
          rowCount: rows.length,
          tailFromOrdinal: rows.length,
          tailMessages: [],
          pendingInterviews: [],
          interviewAnswerability: [],
          bot: false,
        });
        harness.callbacks().onWindowedSnapshot({
          ...base,
          snapshot: {
            ...base.snapshot,
            indexRevision: 1,
            runStatus: "running",
            activeTurn: {
              agentMode: "regular",
              sameTurnSteeringSupported: false,
              turnId: "held-turn",
              status: "running",
              harnessId: "codex",
              model: "test",
              profileId: null,
              userMessageId: "prompt",
              startedAt: 1,
              updatedAt: 30,
              reasoningEffort: null,
              serviceTier: null,
            },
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
            entries: [...skeleton],
            isFinal: true,
          },
        });
        harness.handle.store
          .getState()
          .reportVisibleTranscriptRange({ fromOrdinal: 60, toOrdinal: 80 });
        const first = harness.rangeRequests.at(-1);
        if (!first) throw new Error("expected initial native range request");
        expect(first.heldTurn).toBeUndefined();
        harness.callbacks().onRange({
          kind: "range",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          range: {
            requestId: first.requestId,
            epoch: 1,
            fromOrdinal: first.fromOrdinal,
            rowIds: rows
              .slice(first.fromOrdinal, first.toOrdinal + 1)
              .map((row) => row.rowId),
            messages,
            events: [],
            rowContext: {},
            reachedStart: first.fromOrdinal === 0,
            reachedEnd: first.toOrdinal + 1 === rows.length,
            heldTurn: {
              kind: "coverage",
              generation: "seat-1",
              turnId: "held-turn",
              messageId: assistant.messageId,
              blocksVersion: 9,
              digest: skeletonResumeBlockDigest(skeleton),
              fromOrdinal: 0,
              count: rows.length,
            },
          },
        });
        harness.handle.store
          .getState()
          .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 20 });
        const second = harness.rangeRequests.at(-1);
        expect(second?.heldTurn).toMatchObject({
          turnId: "held-turn",
          messageId: assistant.messageId,
          blocksVersion: 9,
        });
        if (!second?.heldTurn) throw new Error("expected held-turn offer");
        const deliverDelta = () =>
          harness.callbacks().onBlockDelta({
            kind: "blockDelta",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            event: {
              type: "text.delta",
              blockId: "terminal-text",
              timestamp: 41,
              delta: " arrived on the stream",
            },
          });
        if (
          deliveryOrder === "delta-before-confirmation" ||
          deliveryOrder === "advanced-before-confirmation"
        ) {
          deliverDelta();
        }
        const unchanged = {
          requestId: second.requestId,
          epoch: second.epoch,
          fromOrdinal: second.fromOrdinal,
          rowIds: rows
            .slice(second.fromOrdinal, second.toOrdinal + 1)
            .map((row) => row.rowId),
          messages: [],
          events: [],
          rowContext: {},
          reachedStart: second.fromOrdinal === 0,
          reachedEnd: second.toOrdinal + 1 === rows.length,
          heldTurn: {
            ...second.heldTurn,
            ...(deliveryOrder === "advanced-before-confirmation"
              ? { blocksVersion: 10 }
              : {}),
            kind: "unchanged" as const,
          },
        };
        const receive = () => {
          if (deliveryOrder === "timeout-late-successes") {
            // No writes: let the offered range expire just past 30s. The retry
            // is native, and the original offer still has no seated body.
            vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 100);
            expect(harness.rangeRequests).toHaveLength(3);
            const firstRetry = harness.rangeRequests[2];
            expect(firstRetry).toMatchObject({
              fromOrdinal: second.fromOrdinal,
              toOrdinal: second.toOrdinal,
            });
            expect(firstRetry.heldTurn).toBeUndefined();
            expect(hasOrdinalInSpans(harness, second.fromOrdinal)).toBe(false);
          }
          harness.callbacks().onRange({
            kind: "range",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            range: unchanged,
          });
          if (deliveryOrder === "timeout-late-successes") {
            // A syntactically successful unchanged answer from the expired
            // offered request cannot settle the native retry.
            expect(hasOrdinalInSpans(harness, second.fromOrdinal)).toBe(false);
            expect(harness.rangeRequests).toHaveLength(3);
            const firstRetry = harness.rangeRequests[2];

            // The native retry expires just after its own wait. The subsequent
            // attempt is also native; its successful body response eventually
            // seats the row despite there having been no transcript writes.
            vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
            expect(harness.rangeRequests).toHaveLength(4);
            const secondRetry = harness.rangeRequests[3];
            expect(secondRetry).toMatchObject({
              fromOrdinal: second.fromOrdinal,
              toOrdinal: second.toOrdinal,
            });
            expect(secondRetry.heldTurn).toBeUndefined();
            // The first native retry's successful body response is now late.
            // Use this pilot's actual projected records and row IDs.
            harness.callbacks().onRange({
              kind: "range",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              range: {
                requestId: firstRetry.requestId,
                epoch: firstRetry.epoch,
                fromOrdinal: firstRetry.fromOrdinal,
                rowIds: rows
                  .slice(firstRetry.fromOrdinal, firstRetry.toOrdinal + 1)
                  .map((row) => row.rowId),
                messages,
                events: [],
                rowContext: {},
                reachedStart: firstRetry.fromOrdinal === 0,
                reachedEnd: firstRetry.toOrdinal + 1 === rows.length,
              },
            });
            expect(hasOrdinalInSpans(harness, second.fromOrdinal)).toBe(true);
          }
        };
        receive();
        const checkDelivery = () => {
          if (deliveryOrder === "advanced-before-confirmation") {
            expect(harness.rangeRequests).toHaveLength(2);
            expect(hasOrdinalInSpans(harness, second.fromOrdinal)).toBe(true);
            const writer = harness.handle.store
              .getState()
              .transcriptWindow.records.messages.get(
                assistant.messageId,
              )?.record;
            if (writer?.role !== "assistant") {
              throw new Error("expected current assistant writer in ledger");
            }
            expect(writer.blocksVersion).toBe(10);
          } else if (deliveryOrder === "delta-before-confirmation") {
            expect(harness.rangeRequests).toHaveLength(3);
            const retry = harness.rangeRequests.at(-1);
            expect(retry).toMatchObject({
              fromOrdinal: second.fromOrdinal,
              toOrdinal: second.toOrdinal,
            });
            expect(retry?.heldTurn).toBeUndefined();
            expect(hasOrdinalInSpans(harness, second.fromOrdinal)).toBe(false);
            const count = harness.rangeRequests.length;
            harness.callbacks().onRange({
              kind: "range",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              range: unchanged,
            });
            expect(harness.rangeRequests).toHaveLength(count);
            expect(hasOrdinalInSpans(harness, second.fromOrdinal)).toBe(false);
          } else if (deliveryOrder !== "timeout-late-successes") {
            if (deliveryOrder === "delta-after-confirmation") deliverDelta();
            expect(hasOrdinalInSpans(harness, second.fromOrdinal)).toBe(true);
            expect(harness.rangeRequests).toHaveLength(2);
          }
        };
        checkDelivery();
        const spanCount =
          harness.handle.store.getState().transcriptWindow.spans.length;
        // A duplicate answer has no pending request and cannot seat twice.
        harness.callbacks().onRange({
          kind: "range",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          range: unchanged,
        });
        expect(
          harness.handle.store.getState().transcriptWindow.spans,
        ).toHaveLength(spanCount);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("hydrates the held row without a viewport move or a jump", () => {
    const harness = createHarness();
    try {
      primeWindowAtTail(harness, 40, 20, userMessage("tail", 20));
      expect(harness.rangeRequests).toEqual([]);

      harness.handle.store.getState().holdTranscriptOrdinal(5);

      const state = harness.handle.store.getState();
      expect(state.heldReadOrdinals).toEqual([5]);
      expect(state.heldJumpOrdinals).toEqual([]);
      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 5,
        toOrdinal: 5,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps asking for the row while any hold on it stands, and stops after the last release", () => {
    vi.useFakeTimers();
    const harness = createHarness();
    try {
      primeWindowAtTail(harness, 40, 20, userMessage("tail", 20));
      const releaseFirst = harness.handle.store
        .getState()
        .holdTranscriptOrdinal(5);
      const releaseSecond = harness.handle.store
        .getState()
        .holdTranscriptOrdinal(5);
      expect(harness.rangeRequests).toHaveLength(1);

      // Reporting a disjoint warm tail must not postpone the held row's retry.
      vi.advanceTimersByTime(10_000);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 31, toOrdinal: 40 });
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS - 10_000 - 1);
      expect(harness.rangeRequests).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 5,
        toOrdinal: 5,
      });

      releaseFirst();
      // A second release of the same hold changes nothing.
      releaseFirst();
      expect(harness.handle.store.getState().heldReadOrdinals).toEqual([5]);
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
      expect(harness.rangeRequests).toHaveLength(3);
      expect(harness.rangeRequests[2]).toMatchObject({
        fromOrdinal: 5,
        toOrdinal: 5,
      });

      releaseSecond();
      expect(harness.handle.store.getState().heldReadOrdinals).toEqual([]);
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
      expect(harness.rangeRequests).toHaveLength(3);
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps every hold through a legacy downgrade, and only each surface's own release ends its hold", () => {
    const harness = createHarness();
    try {
      primeWindowAtTail(harness, 40, 20, userMessage("tail", 20));
      const releaseFirst = harness.handle.store
        .getState()
        .holdTranscriptOrdinal(5);
      const releaseSecond = harness.handle.store
        .getState()
        .holdTranscriptOrdinal(5);
      expect(harness.handle.store.getState().heldReadOrdinals).toEqual([5, 5]);

      harness.callbacks().onSnapshot({
        kind: "snapshot",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        snapshot: {
          chat: {
            id: CHAT_ID,
            parentId: null,
            userId: OWNER_ID,
            hostId: "host-hold",
            title: "Hold",
            createdAt: 1,
            updatedAt: 2,
            isTitleEditedByUser: false,
            settings: null,
            archivedAt: null,
            activeSessionChain: null,
            claudePendingWakes: [],
            pinnedUserProviderHandle: null,
            messages: [userMessage("legacy", 2)],
            events: [],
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
          accumulatedFileChanges: [],
          managedCommands: [],
          heldUpdates: [],
          portForwards: [],
          pendingFallback: undefined,
          pendingReturn: undefined,
          thinkingTokensEstimate: undefined,
        },
      });
      const downgraded = harness.handle.store.getState();
      expect(downgraded.transcriptDerived).toBeNull();
      expect(downgraded.heldReadOrdinals).toEqual([5, 5]);

      releaseFirst();
      expect(harness.handle.store.getState().heldReadOrdinals).toEqual([5]);
      releaseFirst();
      expect(harness.handle.store.getState().heldReadOrdinals).toEqual([5]);
      releaseSecond();
      expect(harness.handle.store.getState().heldReadOrdinals).toEqual([]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("is held apart from a find read: releasing the hold leaves the read", () => {
    const harness = createHarness();
    try {
      primeWindowAtTail(harness, 40, 20, userMessage("tail", 20));
      harness.handle.store.getState().requestFindReadOrdinal(6);
      const release = harness.handle.store.getState().holdTranscriptOrdinal(5);
      release();

      const state = harness.handle.store.getState();
      expect(state.findReadOrdinal).toBe(6);
      expect(state.heldReadOrdinals).toEqual([]);
    } finally {
      harness.handle.dispose();
    }
  });
  it.each(["jump", "requestFindReadOrdinal"] as const)(
    "another reader's %s for a cold row asks at once, while the first hold stays",
    (request) => {
      const harness = createHarness();
      try {
        primeWindowAtTail(harness, 40, 20, userMessage("tail", 20));
        harness.handle.store.getState().holdTranscriptOrdinal(5);
        expect(harness.rangeRequests).toHaveLength(1);

        setBlockingRead(harness.handle.store.getState(), request, 15);

        expect(harness.rangeRequests).toHaveLength(2);
        expect(harness.rangeRequests[1]).toMatchObject({
          fromOrdinal: 15,
          toOrdinal: 15,
        });
        expect(harness.handle.store.getState().heldReadOrdinals).toEqual([5]);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each(["jump", "requestFindReadOrdinal"] as const)(
    "a held cold row asks as soon as an earlier %s for another cold row clears",
    (request) => {
      const harness = createHarness();
      try {
        primeWindowAtTail(harness, 40, 20, userMessage("tail", 20));
        setBlockingRead(harness.handle.store.getState(), request, 15);
        expect(harness.rangeRequests).toHaveLength(1);
        expect(harness.rangeRequests[0]).toMatchObject({
          fromOrdinal: 15,
          toOrdinal: 15,
        });
        harness.handle.store.getState().holdTranscriptOrdinal(5);
        const before = harness.rangeRequests.length;

        setBlockingRead(harness.handle.store.getState(), request, null);

        expect(harness.rangeRequests).toHaveLength(before + 1);
        expect(harness.rangeRequests.at(-1)).toMatchObject({
          fromOrdinal: 5,
          toOrdinal: 5,
        });
        expect(harness.handle.store.getState().heldReadOrdinals).toEqual([5]);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("keeps a held row hydrated through a snapshot that pushes the window over budget", () => {
    const harness = createHarness();
    try {
      primeWindowAtTail(harness, 40, 20, userMessage("tail", 20));
      harness.handle.store.getState().holdTranscriptOrdinal(5);
      const request = harness.rangeRequests[0];
      expect(request).toMatchObject({ fromOrdinal: 5, toOrdinal: 5 });
      // A disjoint visible tail is reported after the hold and asks for
      // nothing; the held row's request is still the only one.
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 31, toOrdinal: 40 });
      expect(harness.rangeRequests).toHaveLength(1);
      harness.callbacks().onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          requestId: request.requestId,
          epoch: 1,
          fromOrdinal: 5,
          rowIds: ["row-5"],
          messages: [oversizedUserMessage("held", 5)],
          events: [],
          rowContext: {},
          reachedStart: false,
          reachedEnd: false,
        },
      });
      const heldSpan = (): boolean =>
        harness.handle.store
          .getState()
          .transcriptWindow.spans.some((span) => span.fromOrdinal === 5);
      expect(heldSpan()).toBe(true);

      // A new tail row larger than the whole budget: the snapshot path is
      // over budget and may only drop what is not protected.
      primeWindowAtTail(harness, 41, 21, oversizedUserMessage("huge", 21));

      expect(harness.handle.store.getState().heldReadOrdinals).toEqual([5]);
      expect(heldSpan()).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  const FAST_SCROLL_TOPS = [281, 267, 253, 239, 225, 211, 197, 183, 169, 155];

  interface FifoScrollRecorder {
    readonly inFlight: Set<string>;
    maxConcurrent(): number;
    stop(): void;
  }

  function attachFifoHostResponder(
    harness: Harness,
    rowCount: number,
    policy: (
      request: ChatLoadRangeRequest,
      requestNumber: number,
    ) =>
      | { readonly action: "fifo" }
      | { readonly action: "delay"; readonly delayMs: number }
      | { readonly action: "drop" },
  ): FifoScrollRecorder {
    let active = true;
    const inFlight = new Set<string>();
    let maxConcurrent = 0;
    let fifoNextReplyAt = 0;
    let requestCount = 0;
    harness.setRequestObserver((request) => {
      requestCount += 1;
      inFlight.add(request.requestId);
      maxConcurrent = Math.max(maxConcurrent, inFlight.size);
      const decision = policy(request, requestCount);
      if (decision.action === "drop") return;
      let delayMs = 0;
      if (decision.action === "delay") {
        delayMs = decision.delayMs;
      } else {
        fifoNextReplyAt = Math.max(performance.now(), fifoNextReplyAt) + 350;
        delayMs = Math.max(0, fifoNextReplyAt - performance.now());
      }
      window.setTimeout(() => {
        if (!active) return;
        inFlight.delete(request.requestId);
        deliverRangeResponse(harness, request, rowCount);
      }, delayMs);
    });
    return {
      inFlight,
      maxConcurrent: () => maxConcurrent,
      stop: () => {
        active = false;
      },
    };
  }

  function scrollUpFromTailWithMovingHold(
    harness: Harness,
    recorder: FifoScrollRecorder,
    stepMs: number,
    testHoldFirstWhenBusy: boolean,
  ): void {
    primeIndexedBotAtTail(harness, 300, 280, 1);
    const store = harness.handle.store.getState();
    store.reportVisibleTranscriptRange({ fromOrdinal: 282, toOrdinal: 300 });

    let releaseHold: (() => void) | null = null;
    let testedHoldFirst = false;
    for (const [index, top] of FAST_SCROLL_TOPS.entries()) {
      const visible = { fromOrdinal: top, toOrdinal: Math.min(300, top + 18) };
      releaseHold?.();
      if (
        testHoldFirstWhenBusy &&
        !testedHoldFirst &&
        recorder.inFlight.size >= 2
      ) {
        testedHoldFirst = true;
        releaseHold = store.holdReaderTranscriptOrdinal(top);
        store.reportVisibleTranscriptRange(visible);
      } else {
        store.reportVisibleTranscriptRange(visible);
        releaseHold = store.holdReaderTranscriptOrdinal(top);
      }
      if (index < FAST_SCROLL_TOPS.length - 1) vi.advanceTimersByTime(stepMs);
    }
  }

  function expectRestingViewportFilledWithoutSingletons(
    harness: Harness,
    maxConcurrent: number,
    restingTop: number,
    viewportRows: number,
  ): void {
    expect(harness.rangeRequests.length).toBeGreaterThan(0);
    expect(
      harness.rangeRequests.every(
        (request) => request.toOrdinal > request.fromOrdinal,
      ),
    ).toBe(true);
    expect(maxConcurrent).toBeLessThan(MAX_OUTSTANDING_HYDRATION_REQUESTS);
    expect(harness.handle.store.getState().readerHeldOrdinals).toEqual([
      restingTop,
    ]);
    for (
      let ordinal = restingTop;
      ordinal < restingTop + viewportRows;
      ordinal += 1
    ) {
      expect(hasOrdinalInSpans(harness, ordinal)).toBe(true);
    }
  }

  it.each([65, 140])(
    "coalesces fast upward scroll with moving held anchors on %d ms steps instead of flooding singletons",
    (stepMs) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createHarness();
      const recorder = attachFifoHostResponder(harness, 300, () => ({
        action: "fifo",
      }));
      try {
        scrollUpFromTailWithMovingHold(harness, recorder, stepMs, true);
        vi.advanceTimersByTime(6_000);

        expectRestingViewportFilledWithoutSingletons(
          harness,
          recorder.maxConcurrent(),
          155,
          18,
        );
        const countAfterFill = harness.rangeRequests.length;
        vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS);
        expect(harness.rangeRequests).toHaveLength(countAfterFill);
      } finally {
        recorder.stop();
        harness.handle.dispose();
      }
    },
  );

  it("fills the resting viewport after delayed and dropped requests during fast scroll", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createHarness();
    let delayedRequest: ChatLoadRangeRequest | null = null;
    let droppedIntermediate: ChatLoadRangeRequest | null = null;
    let droppedRestingRequest: ChatLoadRangeRequest | null = null;
    const recorder = attachFifoHostResponder(
      harness,
      300,
      (request, requestNumber) => {
        if (requestNumber === 1) {
          delayedRequest = request;
          return { action: "delay", delayMs: 1_500 };
        }
        if (requestNumber === 2) {
          droppedIntermediate = request;
          return { action: "drop" };
        }
        if (
          droppedRestingRequest === null &&
          request.fromOrdinal <= 155 &&
          request.toOrdinal >= 155
        ) {
          droppedRestingRequest = request;
          return { action: "drop" };
        }
        return { action: "fifo" };
      },
    );
    try {
      scrollUpFromTailWithMovingHold(harness, recorder, 65, false);

      // Let delayed request[0] finish and settle fire while dropped read[1] is open.
      vi.advanceTimersByTime(2_000);
      expect(delayedRequest).not.toBeNull();
      expect(droppedIntermediate).not.toBeNull();
      expect(hasOrdinalInSpans(harness, 265)).toBe(true);
      expect(droppedRestingRequest).not.toBeNull();
      expect(hasOrdinalInSpans(harness, 155)).toBe(false);

      // Timeout retries the dropped resting request and fills the resting window.
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1_500);
      expectRestingViewportFilledWithoutSingletons(
        harness,
        recorder.maxConcurrent(),
        155,
        18,
      );
    } finally {
      recorder.stop();
      harness.handle.dispose();
    }
  });

  it("fills a wholly cold 120 ms upward scroll behind 350 ms FIFO service with delayed/dropped progress without cap eviction or 10 s stall", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const warn = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
    const harness = createHarness();
    const recorder = attachFifoHostResponder(
      harness,
      500,
      (_request, requestNumber) => {
        if (requestNumber === 1) return { action: "delay", delayMs: 1_000 };
        if (requestNumber === 3) return { action: "drop" };
        return { action: "fifo" };
      },
    );
    try {
      primeIndexedBotAtTail(harness, 500, 480, 1);
      const store = harness.handle.store.getState();
      const coldTops = Array.from(
        { length: 25 },
        (_unused, step) => 379 - step * 6,
      );
      let releaseHold: (() => void) | null = null;
      for (const [index, top] of coldTops.entries()) {
        store.reportVisibleTranscriptRange({
          fromOrdinal: top,
          toOrdinal: top + 18,
        });
        vi.advanceTimersByTime(16);
        releaseHold?.();
        releaseHold = store.holdReaderTranscriptOrdinal(top);
        if (index < coldTops.length - 1) vi.advanceTimersByTime(104);
      }

      vi.advanceTimersByTime(2_500);
      expectRestingViewportFilledWithoutSingletons(
        harness,
        recorder.maxConcurrent(),
        235,
        18,
      );
      expect(recorder.maxConcurrent()).toBeLessThanOrEqual(4);
      expect(warn).not.toHaveBeenCalled();

      const countAfterFill = harness.rangeRequests.length;
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS);
      expect(harness.rangeRequests).toHaveLength(countAfterFill);
    } finally {
      warn.mockRestore();
      recorder.stop();
      harness.handle.dispose();
    }
  });

  function startThreeOpenColdViewportReads(harness: Harness): void {
    primeIndexedBotAtTail(harness, 500, 480, 1);
    const store = harness.handle.store.getState();
    store.reportVisibleTranscriptRange({ fromOrdinal: 379, toOrdinal: 397 });
    vi.advanceTimersByTime(120);
    store.reportVisibleTranscriptRange({ fromOrdinal: 373, toOrdinal: 391 });
    vi.advanceTimersByTime(120);
    store.reportVisibleTranscriptRange({ fromOrdinal: 367, toOrdinal: 385 });
    vi.advanceTimersByTime(100);
    expect(harness.rangeRequests).toHaveLength(3);
    vi.advanceTimersByTime(20);
    store.reportVisibleTranscriptRange({ fromOrdinal: 361, toOrdinal: 379 });
    vi.advanceTimersByTime(120);
    store.reportVisibleTranscriptRange({ fromOrdinal: 355, toOrdinal: 373 });
  }

  it("anchors the 750 ms pressure escape against unrelated required reads and wakes promptly on completion", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const escapeHarness = createHarness();
    const completionHarness = createHarness();
    try {
      // Unrelated required read and its reply do not push latestViewportSentAt (340 + 750 = 1090).
      startThreeOpenColdViewportReads(escapeHarness);
      vi.advanceTimersByTime(120);
      moveJumpHold(escapeHarness.handle.store.getState(), 5);
      expect(escapeHarness.rangeRequests).toHaveLength(4);
      vi.advanceTimersByTime(100);
      deliverRangeResponse(escapeHarness, escapeHarness.rangeRequests[3], 500);

      vi.advanceTimersByTime(389);
      expect(escapeHarness.rangeRequests).toHaveLength(4);
      vi.advanceTimersByTime(1);
      expect(escapeHarness.rangeRequests).toHaveLength(5);
      expect(escapeHarness.rangeRequests[4]).toMatchObject({
        fromOrdinal: 355,
        toOrdinal: 374,
      });

      // Completing an open viewport read drops pressure 3 -> 2 and shortens the settle timer from 1090 to 580.
      startThreeOpenColdViewportReads(completionHarness);
      vi.advanceTimersByTime(40);
      deliverRangeResponse(
        completionHarness,
        completionHarness.rangeRequests[0],
        500,
      );
      vi.advanceTimersByTime(59);
      expect(completionHarness.rangeRequests).toHaveLength(3);
      vi.advanceTimersByTime(1);
      expect(completionHarness.rangeRequests).toHaveLength(4);
      // The other two reads still cover rows 367 through 378.
      expect(completionHarness.rangeRequests.slice(1)).toMatchObject([
        { fromOrdinal: 373, toOrdinal: 378 },
        { fromOrdinal: 367, toOrdinal: 372 },
        { fromOrdinal: 355, toOrdinal: 366 },
      ]);
      vi.advanceTimersByTime(510);
      expect(completionHarness.rangeRequests).toHaveLength(4);
    } finally {
      escapeHarness.handle.dispose();
      completionHarness.handle.dispose();
    }
  });

  it("anchors pending-cap pressure to viewport sends only (including time 0 and overtaken viewport reads) and uses 100 ms when no viewport read is pending", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const timeZeroHarness = createHarness();
    const overtakenHarness = createHarness();
    const noViewportHarness = createHarness();
    try {
      // 1. One viewport read at t = 0 plus 5 later required reads (pending = 6):
      //    deadline anchors to 0 + 750 = 750 (not slid to 500 + 750 = 1250, and t = 0 is preserved).
      primeIndexedBotAtTail(timeZeroHarness, 500, 480, 1);
      const timeZeroStore = timeZeroHarness.handle.store.getState();
      timeZeroStore.reportVisibleTranscriptRange({
        fromOrdinal: 379,
        toOrdinal: 397,
      });
      expect(timeZeroHarness.rangeRequests).toHaveLength(1);
      vi.advanceTimersByTime(160);
      for (const ordinal of [1, 2, 3, 4]) {
        moveJumpHold(timeZeroStore, ordinal);
      }
      vi.advanceTimersByTime(340);
      moveJumpHold(timeZeroStore, 5);
      // Clear jump hold so required hydration does not shadow the next visible gap.
      moveJumpHold(timeZeroStore, null);
      expect(timeZeroHarness.rangeRequests).toHaveLength(6);

      vi.advanceTimersByTime(100);
      timeZeroStore.reportVisibleTranscriptRange({
        fromOrdinal: 355,
        toOrdinal: 373,
      });
      vi.advanceTimersByTime(149);
      expect(timeZeroHarness.rangeRequests).toHaveLength(6);
      vi.advanceTimersByTime(1);
      expect(timeZeroHarness.rangeRequests).toHaveLength(7);
      expect(timeZeroHarness.rangeRequests[6]).toMatchObject({
        fromOrdinal: 355,
        toOrdinal: 374,
      });

      // 2. Six overtaken viewport reads occupying ledger slots (latest at t = 300)
      //    stay bounded to 300 + 750 = 1050 without sliding on a t = 500 required read.
      vi.setSystemTime(0);
      const tStart = performance.now();
      primeIndexedBotAtTail(overtakenHarness, 500, 480, 1);
      const overtakenStore = overtakenHarness.handle.store.getState();
      const supersedeBatch = (
        firstTop: number,
        secondTop: number,
        indexRevision: number,
      ): void => {
        overtakenStore.reportVisibleTranscriptRange({
          fromOrdinal: firstTop,
          toOrdinal: firstTop + 18,
        });
        overtakenStore.reportVisibleTranscriptRange({
          fromOrdinal: secondTop,
          toOrdinal: secondTop + 18,
        });
        overtakenStore.reportVisibleTranscriptRange({
          fromOrdinal: 482,
          toOrdinal: 500,
        });
        overtakenHarness.callbacks().onIndexChanged({
          kind: "indexChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          epoch: 1,
          rowCount: 500,
          indexRevision,
          changes: [
            {
              type: "updated",
              entries: [
                {
                  ordinal: firstTop,
                  entry: {
                    ...skeletonEntry(firstTop),
                    bodyDigest: `rev-${indexRevision}-a`,
                  },
                },
                {
                  ordinal: secondTop,
                  entry: {
                    ...skeletonEntry(secondTop),
                    bodyDigest: `rev-${indexRevision}-b`,
                  },
                },
              ],
            },
          ],
        });
      };
      supersedeBatch(379, 355, 1);
      vi.advanceTimersByTime(120);
      supersedeBatch(331, 307, 2);
      vi.advanceTimersByTime(180);
      supersedeBatch(283, 259, 3);
      expect(performance.now() - tStart).toBe(300);
      expect(overtakenHarness.rangeRequests).toHaveLength(6);

      vi.advanceTimersByTime(200);
      moveJumpHold(overtakenStore, 5);
      moveJumpHold(overtakenStore, null);
      expect(overtakenHarness.rangeRequests).toHaveLength(7);

      vi.advanceTimersByTime(100);
      overtakenStore.reportVisibleTranscriptRange({
        fromOrdinal: 235,
        toOrdinal: 253,
      });
      vi.advanceTimersByTime(449);
      expect(overtakenHarness.rangeRequests).toHaveLength(7);
      vi.advanceTimersByTime(1);
      expect(overtakenHarness.rangeRequests).toHaveLength(8);
      expect(overtakenHarness.rangeRequests[7]).toMatchObject({
        fromOrdinal: 235,
        toOrdinal: 254,
      });

      // 3. Six pending non-viewport reads with zero pending viewport reads use the usual 100 ms settle.
      primeIndexedBotAtTail(noViewportHarness, 500, 480, 1);
      const noViewportStore = noViewportHarness.handle.store.getState();
      for (const ordinal of [1, 2, 3, 4, 5, 6]) {
        moveJumpHold(noViewportStore, ordinal);
        vi.advanceTimersByTime(80);
      }
      moveJumpHold(noViewportStore, null);
      expect(noViewportHarness.rangeRequests).toHaveLength(6);

      noViewportStore.reportVisibleTranscriptRange({
        fromOrdinal: 355,
        toOrdinal: 373,
      });
      vi.advanceTimersByTime(99);
      expect(noViewportHarness.rangeRequests).toHaveLength(6);
      vi.advanceTimersByTime(1);
      expect(noViewportHarness.rangeRequests).toHaveLength(7);
      expect(noViewportHarness.rangeRequests[6]).toMatchObject({
        fromOrdinal: 355,
        toOrdinal: 374,
      });
    } finally {
      timeZeroHarness.handle.dispose();
      overtakenHarness.handle.dispose();
      noViewportHarness.handle.dispose();
    }
  });

  it.each(["jump", "requestFindReadOrdinal"] as const)(
    "keeps blocking %s ahead of settled visible gaps and passive holds while viewport reads are busy",
    (requestMethod) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createHarness();
      try {
        primeIndexedBotAtTail(harness, 100, 80, 1);
        const store = harness.handle.store.getState();
        store.reportVisibleTranscriptRange({ fromOrdinal: 60, toOrdinal: 65 });
        store.reportVisibleTranscriptRange({ fromOrdinal: 35, toOrdinal: 40 });
        expect(harness.rangeRequests).toHaveLength(2);

        store.holdReaderTranscriptOrdinal(5);
        store.reportVisibleTranscriptRange({ fromOrdinal: 15, toOrdinal: 20 });
        expect(harness.rangeRequests).toHaveLength(2);

        setBlockingRead(store, requestMethod, 8);
        expect(harness.rangeRequests).toHaveLength(3);
        expect(harness.rangeRequests[2]).toMatchObject({
          fromOrdinal: 8,
          toOrdinal: 8,
        });
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("prioritizes a pending interview ahead of a cold visible gap and both ahead of a passive hold", () => {
    const harness = createHarness();
    try {
      harness.callbacks().onWindowedSnapshot(
        buildWindowedSnapshot({
          epoch: 1,
          rowCount: 80,
          tailFromOrdinal: 60,
          tailMessages: [userMessage("row-60", 60)],
          pendingInterviews: [{ blockId: "ask-1", requestedAt: 10 }],
          interviewAnswerability: [{ blockId: "ask-1", ordinal: 8 }],
          bot: false,
        }),
      );
      const store = harness.handle.store.getState();
      store.holdReaderTranscriptOrdinal(5);
      store.reportVisibleTranscriptRange({ fromOrdinal: 20, toOrdinal: 25 });

      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 8,
        toOrdinal: 8,
      });

      deliverRangeResponse(harness, harness.rangeRequests[0], 80);
      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 20,
        toOrdinal: 24,
      });

      deliverRangeResponse(harness, harness.rangeRequests[1], 80);
      expect(harness.rangeRequests).toHaveLength(3);
      expect(harness.rangeRequests[2]).toMatchObject({
        fromOrdinal: 5,
        toOrdinal: 5,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it("defers a passive held ordinal covered by an in-flight read while idle for 750 ms, unlike a required read", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createHarness();
    try {
      primeIndexedBotAtTail(harness, 80, 60, 1);
      const store = harness.handle.store.getState();
      store.reportVisibleTranscriptRange({ fromOrdinal: 62, toOrdinal: 80 });
      store.reportVisibleTranscriptRange({ fromOrdinal: 61, toOrdinal: 80 });
      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 40,
        toOrdinal: 59,
      });

      store.holdReaderTranscriptOrdinal(45);
      expect(harness.rangeRequests).toHaveLength(1);

      vi.advanceTimersByTime(749);
      expect(harness.rangeRequests).toHaveLength(1);

      vi.advanceTimersByTime(1);
      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 45,
        toOrdinal: 45,
      });

      // A required jump skips the 750 ms hold and fires immediately.
      moveJumpHold(store, 46);
      expect(harness.rangeRequests).toHaveLength(3);
      expect(harness.rangeRequests[2]).toMatchObject({
        fromOrdinal: 46,
        toOrdinal: 46,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it("wakes a standing offscreen hold 100 ms after clearing the viewport behind two lost reads, retries at 30 s, and seats a late reply", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createHarness();
    try {
      primeIndexedBotAtTail(harness, 80, 60, 1);
      const store = harness.handle.store.getState();
      store.reportVisibleTranscriptRange({ fromOrdinal: 40, toOrdinal: 45 });
      store.reportVisibleTranscriptRange({ fromOrdinal: 15, toOrdinal: 20 });
      expect(harness.rangeRequests).toHaveLength(2);

      store.holdReaderTranscriptOrdinal(5);
      store.reportVisibleTranscriptRange(null);
      expect(harness.rangeRequests).toHaveLength(2);

      vi.advanceTimersByTime(99);
      expect(harness.rangeRequests).toHaveLength(2);
      vi.advanceTimersByTime(1);
      expect(harness.rangeRequests).toHaveLength(3);
      const firstHoldRequest = harness.rangeRequests[2];
      expect(firstHoldRequest).toMatchObject({
        fromOrdinal: 5,
        toOrdinal: 5,
      });

      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS - 1);
      expect(harness.rangeRequests).toHaveLength(3);
      vi.advanceTimersByTime(1);
      expect(harness.rangeRequests).toHaveLength(4);
      expect(harness.rangeRequests[3]).toMatchObject({
        fromOrdinal: 5,
        toOrdinal: 5,
      });

      deliverRangeResponse(harness, firstHoldRequest, 80);
      expect(hasOrdinalInSpans(harness, 5)).toBe(true);
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
      expect(harness.rangeRequests).toHaveLength(4);
    } finally {
      harness.handle.dispose();
    }
  });

  it("plans the other tab’s jump row when the first tab releases its hold", () => {
    const harness = createHarness();
    try {
      primeIndexedBotAtTail(harness, 80, 60, 1);
      const store = harness.handle.store.getState();
      const releaseFirst = store.holdJumpTranscriptOrdinal(5);
      store.holdJumpTranscriptOrdinal(6);
      const requestedOrdinals = () =>
        harness.rangeRequests.map(({ fromOrdinal, toOrdinal }) => [
          fromOrdinal,
          toOrdinal,
        ]);
      expect(requestedOrdinals()).toEqual([[5, 5]]);

      releaseFirst();

      expect(harness.handle.store.getState().heldJumpOrdinals).toEqual([6]);
      expect(requestedOrdinals()).toEqual([
        [5, 5],
        [6, 6],
      ]);
      deliverRangeResponse(harness, harness.rangeRequests[1], 80);
      expect(hasOrdinalInSpans(harness, 6)).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it("replans a remaining offscreen hold on release and restores a standing hold across a warm-tail snapshot", () => {
    const harness = createHarness();
    try {
      primeIndexedBotAtTail(harness, 80, 60, 1);
      const store = harness.handle.store.getState();
      store.reportVisibleTranscriptRange({ fromOrdinal: 65, toOrdinal: 80 });

      const releaseFirst = store.holdReaderTranscriptOrdinal(5);
      store.holdReaderTranscriptOrdinal(6);
      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 5,
        toOrdinal: 5,
      });

      releaseFirst();
      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 6,
        toOrdinal: 6,
      });

      // Reconnecting on a warm-tail snapshot keeps the standing offscreen hold alive.
      harness.callbacks().onWindowedSnapshot(
        buildWindowedSnapshot({
          epoch: 2,
          rowCount: 80,
          tailFromOrdinal: 60,
          tailMessages: [userMessage("row-60", 60)],
          pendingInterviews: [],
          interviewAnswerability: [],
          bot: true,
        }),
      );
      expect(
        harness.rangeRequests
          .slice(2)
          .map((request) => [
            request.epoch,
            request.fromOrdinal,
            request.toOrdinal,
          ]),
      ).toEqual([[2, 6, 6]]);
      deliverRangeResponse(harness, harness.rangeRequests[2], 80);
      expect(hasOrdinalInSpans(harness, 6)).toBe(true);

      // Over-budget snapshot eviction must keep seated reader-held spans.
      harness.callbacks().onWindowedSnapshot(
        buildWindowedSnapshot({
          epoch: 2,
          rowCount: 81,
          tailFromOrdinal: 61,
          tailMessages: [oversizedUserMessage("huge", 61)],
          pendingInterviews: [],
          interviewAnswerability: [],
          bot: true,
        }),
      );
      expect(harness.handle.store.getState().readerHeldOrdinals).toEqual([6]);
      expect(hasOrdinalInSpans(harness, 6)).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it("hydrates a parked restore hold immediately while a visible gap stays dropped", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createHarness();
    try {
      primeIndexedBotAtTail(harness, 80, 60, 1);
      const store = harness.handle.store.getState();
      store.reportVisibleTranscriptRange({ fromOrdinal: 58, toOrdinal: 80 });
      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 58,
        toOrdinal: 59,
      });

      store.holdTranscriptOrdinal(5);
      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 5,
        toOrdinal: 5,
      });

      // Row 5 keeps retry priority across 30 s if still cold; late answer seats it and unblocks [58, 59].
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS);
      expect(harness.rangeRequests).toHaveLength(3);
      expect(harness.rangeRequests[2]).toMatchObject({
        fromOrdinal: 5,
        toOrdinal: 5,
      });

      deliverRangeResponse(harness, harness.rangeRequests[1], 80);
      expect(hasOrdinalInSpans(harness, 5)).toBe(true);
      expect(harness.rangeRequests).toHaveLength(4);
      expect(harness.rangeRequests[3]).toMatchObject({
        fromOrdinal: 58,
        toOrdinal: 59,
      });
    } finally {
      harness.handle.dispose();
    }
  });
});

describe("chat-session-store - a run of held transcript ordinals", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks for neighbouring rows in one range", () => {
    const harness = createHarness();
    try {
      primeWindowAtTail(harness, 40, 20, userMessage("tail", 20));

      harness.handle.store.getState().holdTranscriptOrdinals([5, 6, 7]);

      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 5,
        toOrdinal: 7,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it("asks for the rows an answer stopped short of", () => {
    const harness = createHarness();
    try {
      primeWindowAtTail(harness, 40, 20, userMessage("tail", 20));
      harness.handle.store.getState().holdTranscriptOrdinals([5, 6, 7]);

      deliverRangeResponse(
        harness,
        { ...harness.rangeRequests[0], toOrdinal: 5 },
        40,
      );

      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 6,
        toOrdinal: 7,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it("asks for nothing more once released, however much is still missing", () => {
    vi.useFakeTimers();
    const harness = createHarness();
    try {
      primeWindowAtTail(harness, 40, 20, userMessage("tail", 20));
      const release = harness.handle.store
        .getState()
        .holdTranscriptOrdinals([5, 6, 7]);

      release();
      deliverRangeResponse(
        harness,
        { ...harness.rangeRequests[0], toOrdinal: 5 },
        40,
      );
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);

      expect(harness.handle.store.getState().heldReadOrdinals).toEqual([]);
      expect(harness.rangeRequests).toHaveLength(1);
    } finally {
      harness.handle.dispose();
    }
  });

  it.each(["jump", "requestFindReadOrdinal"] as const)(
    "asks for the single row of a %s next to held rows",
    (request) => {
      const harness = createHarness();
      try {
        harness.handle.store.getState().holdTranscriptOrdinals([5, 6, 7]);
        setBlockingRead(harness.handle.store.getState(), request, 8);
        primeWindowAtTail(harness, 40, 20, userMessage("tail", 20));

        expect(harness.rangeRequests[0]).toMatchObject({
          fromOrdinal: 8,
          toOrdinal: 8,
        });
      } finally {
        harness.handle.dispose();
      }
    },
  );
});
