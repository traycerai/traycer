import { describe, expect, it, vi } from "vitest";
import { createImageResolutionUpdatedFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import { BUDGET_PLANE_IDS } from "@traycer-clients/shared/replica-runtime";
import type { CodexGoal } from "@traycer/protocol/host/agent/gui/codex-goal";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { TRANSCRIPT_RANGE_MAX_BYTES } from "@traycer/protocol/persistence/chat-transcript/read-range";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  HYDRATION_REQUEST_TIMEOUT_MS,
  MAX_OUTSTANDING_HYDRATION_REQUESTS,
  MAX_WATCHDOG_RESTREAMS_PER_EPOCH,
  STREAM_COMPLETION_TIMEOUT_MS,
} from "@/stores/chats/chat-session-store";
import {
  spanTouchStamp,
  TRANSCRIPT_WINDOW_MAX_BYTES,
} from "@/stores/chats/transcript-window";
import { getProcessMemoryRuntime } from "@/stores/replica-memory/process-memory-accountant";
import { CHAT_WINDOWS_SOFT_LIMIT_BYTES } from "@/stores/replica-memory/budget-limits";
import {
  CHAT_ID,
  EPIC_ID,
  HELD_LINE,
  OLD_TURN,
  OLD_TURN_ROWS,
  OWNER_ID,
  OVER_ONE_FRAME,
  PENDING_QUESTION,
  SAVED_ROW,
  TWENTY_MB,
  answerOldTurnAsks,
  createViewportHarness,
  createViewportHarnessOn,
  deliverHeld,
  hostHeldAnswer,
  hostSkeleton,
  hostSnapshot,
  hostTag,
  hostTranscript,
  indexChanged,
  oldTurnOf,
  oldTurnRequests,
  openAtSavedRow,
  rebuildAt,
  reindexTo,
  seatedOldTurn,
  snapshot,
  streamingEcho,
  userMessage,
  type HostTranscript,
  type OldTurnDelivery,
  type ViewportHarness,
} from "./held-records-host-fixture";

/** A `range` frame answering a NAMED request, for tests about identity. */
function rangeAnswering(
  requestId: string,
  fromOrdinal: number,
  toOrdinal: number,
): Parameters<ChatStreamCallbacks["onRange"]>[0] {
  return {
    kind: "range",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    range: {
      requestId,
      epoch: 1,
      fromOrdinal,
      rowIds: Array.from(
        { length: toOrdinal - fromOrdinal },
        (_unused, index) => `row-${fromOrdinal + index}`,
      ),
      messages: [userMessage(`m-${fromOrdinal}`, fromOrdinal)],
      events: [],
      rowContext: {},
      reachedStart: fromOrdinal === 0,
      reachedEnd: toOrdinal === 40,
    },
  };
}

/** The ordinary case: the host answers whatever the client last asked for. */
function range(
  harness: ViewportHarness,
  fromOrdinal: number,
  toOrdinal: number,
): Parameters<ChatStreamCallbacks["onRange"]>[0] {
  return rangeAnswering(harness.lastRangeRequestId(), fromOrdinal, toOrdinal);
}

/** A single user message whose serialized body alone exceeds the window budget. */
function hugeUserMessage(messageId: string, timestamp: number): Message {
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

function rangeWithMessages(
  harness: ViewportHarness,
  fromOrdinal: number,
  rowIds: readonly string[],
  messages: readonly Message[],
): Parameters<ChatStreamCallbacks["onRange"]>[0] {
  return {
    kind: "range",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    range: {
      requestId: harness.lastRangeRequestId(),
      epoch: 1,
      fromOrdinal,
      rowIds: [...rowIds],
      messages: [...messages],
      events: [],
      rowContext: {},
      reachedStart: fromOrdinal === 0,
      reachedEnd: false,
    },
  };
}

/** The legacy (pre-windowed) `chat.subscribe` snapshot shape - the whole
 * transcript rides inline on `snapshot.chat.messages`/`events`, with no
 * `tail`/`rowCount`/`derived`. */
function legacySnapshot(
  messages: readonly Message[],
): Parameters<ChatStreamCallbacks["onSnapshot"]>[0] {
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
        hostId: "host-viewport",
        title: "Viewport hydration",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        archivedAt: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        pinnedUserProviderHandle: null,
        messages: [...messages],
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
    },
  };
}

/**
 * The skeleton entry the host publishes for `row-<ordinal>`.
 *
 * The row id is derived from the ordinal so a delta and a `range` response
 * built by these helpers agree on identity - which is what makes the
 * out-of-order tests below about STALENESS rather than about the row-id check
 * that already exists.
 */
function skeletonEntry(ordinal: number): RowSkeletonEntry {
  return {
    rowId: `row-${ordinal}`,
    createdAt: ordinal,
    role: "user",
    byteLength: 128,
    bodyDigest: `d${ordinal}`,
  };
}

/** The same row, rewritten in place: same id, new size. */
function updatedEntry(ordinal: number): {
  readonly ordinal: number;
  readonly entry: RowSkeletonEntry;
} {
  return { ordinal, entry: { ...skeletonEntry(ordinal), byteLength: 4096 } };
}

function accumulatedChanges(
  filePath: string,
): Parameters<ChatStreamCallbacks["onAccumulatedChanges"]>[0] {
  return {
    kind: "accumulatedChanges",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    chunk: {
      epoch: 1,
      fromIndex: 0,
      generation: 1,
      summaries: [
        {
          filePath,
          operation: "edit",
          diffSource: "snapshot",
          reason: "snapshot",
          undoable: true,
          hasContents: true,
          digest: `d-${filePath}`,
          counts: { additions: 1, deletions: 0 },
        },
      ],
      isFinal: true,
    },
  };
}

/** A skeleton chunk covering `[fromOrdinal, toOrdinal)`. */
function skeletonChunk(
  fromOrdinal: number,
  toOrdinal: number,
  isFinal: boolean,
): Parameters<ChatStreamCallbacks["onSkeletonChunk"]>[0] {
  return {
    kind: "skeletonChunk",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    chunk: {
      epoch: 1,
      fromOrdinal,
      entries: Array.from({ length: toOrdinal - fromOrdinal }, (_u, index) =>
        skeletonEntry(fromOrdinal + index),
      ),
      isFinal,
    },
  };
}

/**
 * An aux-only rebroadcast: same epoch, same rows, a HELD index revision.
 *
 * This is what a queue change or an approval produces - the host re-sends the
 * snapshot against an unchanged skeleton and streams nothing. `indexRevision`
 * is the discriminator (`null` would be the host announcing a rebuild), and it
 * matches what the client already holds, because a revision that ran AHEAD is a
 * different frame entirely: it means deltas were lost and the window voids.
 */
function auxRebroadcast(input: {
  readonly rowCount: number;
  readonly tailFromOrdinal: number;
  readonly tailMessages: readonly Message[];
}): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  const bootstrap = snapshot(input);
  return {
    ...bootstrap,
    snapshot: { ...bootstrap.snapshot, indexRevision: 0 },
  };
}

/**
 * A skeleton whose ordinals 10-12 are ONE steered turn: two assistant slices
 * with the steer bubble between them. Every other ordinal stays an ordinary
 * user row, so the turn has a real boundary on both sides.
 */
const TURN_ROW_IDS: ReadonlyMap<number, string> = new Map([
  [10, "assistant:t-9:part:0"],
  [11, "steer:q-9"],
  [12, "assistant:t-9:part:1"],
]);

function turnSkeletonChunk(): Parameters<
  ChatStreamCallbacks["onSkeletonChunk"]
>[0] {
  const chunk = skeletonChunk(0, 40, true);
  return {
    ...chunk,
    chunk: {
      ...chunk.chunk,
      entries: chunk.chunk.entries.map((entry, ordinal) => {
        const rowId = TURN_ROW_IDS.get(ordinal);
        return rowId === undefined ? entry : { ...entry, rowId };
      }),
    },
  };
}

/** A `range` answering a NAMED request with the row ids the skeleton names. */
function turnRangeAnswering(
  requestId: string,
  fromOrdinal: number,
  toOrdinal: number,
  messages: readonly Message[],
): Parameters<ChatStreamCallbacks["onRange"]>[0] {
  const answer = rangeAnswering(requestId, fromOrdinal, toOrdinal);
  return {
    ...answer,
    range: {
      ...answer.range,
      rowIds: answer.range.rowIds.map(
        (rowId, index) => TURN_ROW_IDS.get(fromOrdinal + index) ?? rowId,
      ),
      messages: [...messages],
    },
  };
}

function hydrateTail(harness: ViewportHarness): void {
  harness.callbacks().onWindowedSnapshot(
    snapshot({
      rowCount: 40,
      tailFromOrdinal: 20,
      tailMessages: [userMessage("tail", 20)],
    }),
  );
}

function hydrateBot(harness: ViewportHarness): void {
  hydrateBotSnapshot(harness, {
    rowCount: 80,
    tailFromOrdinal: 75,
    tailMessages: [userMessage("tail", 75)],
  });
}

function hydrateBotSnapshot(
  harness: ViewportHarness,
  input: Parameters<typeof snapshot>[0],
): void {
  const frame = snapshot(input);
  harness.callbacks().onWindowedSnapshot({
    ...frame,
    snapshot: {
      ...frame.snapshot,
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
    },
  });
}

function hydrateIndexedBot(harness: ViewportHarness, rowCount: number): void {
  hydrateBotWithSkeleton(harness, rowCount, true, () => 128);
}

function hydrateBotWithSkeleton(
  harness: ViewportHarness,
  rowCount: number,
  completeSkeleton: boolean,
  byteLengthAt: (ordinal: number) => number,
): void {
  const tailFromOrdinal = rowCount - 20;
  hydrateBotSnapshot(harness, {
    rowCount,
    tailFromOrdinal,
    tailMessages: Array.from({ length: 20 }, (_unused, index) => {
      const ordinal = tailFromOrdinal + index;
      return userMessage(`row-${ordinal}`, ordinal);
    }),
  });
  const chunk = skeletonChunk(0, rowCount, completeSkeleton);
  harness.callbacks().onSkeletonChunk({
    ...chunk,
    chunk: {
      ...chunk.chunk,
      entries: chunk.chunk.entries.map((entry, ordinal) => ({
        ...entry,
        byteLength: byteLengthAt(ordinal),
      })),
    },
  });
}

function deliverRequestedRange(
  harness: ViewportHarness,
  request: ChatLoadRangeRequest,
): void {
  harness.deliverRange(
    rangeAnswering(
      request.requestId,
      request.fromOrdinal,
      request.toOrdinal + 1,
    ),
  );
}

const VIEWPORT_DEMAND_QUIET_MS = 100;
const VIEWPORT_PRESSURE_SETTLE_MS = 750;
function scrollOverlappingRows(harness: ViewportHarness): void {
  const report = harness.handle.store.getState().reportVisibleTranscriptRange;
  for (let fromOrdinal = 1; fromOrdinal <= 11; fromOrdinal += 1)
    report({ fromOrdinal, toOrdinal: fromOrdinal + 8 });
}

describe("chat session viewport hydration", () => {
  it("requests an unhydrated tail when a snapshot has no tail bodies", () => {
    const harness = createViewportHarness();
    try {
      harness
        .callbacks()
        .onWindowedSnapshot(
          snapshot({ rowCount: 40, tailFromOrdinal: 40, tailMessages: [] }),
        );

      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]).toMatchObject({
        epoch: 1,
        fromOrdinal: 20,
        toOrdinal: 39,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it("requests a visible middle gap once the snapshot tail is hydrated", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 20 });

      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 10,
        toOrdinal: 19,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  /**
   * Two `toOrdinal`s with two meanings, and the store is where they meet.
   *
   * `OrdinalRange.toOrdinal` (the viewport report, the planner, the gaps) is
   * EXCLUSIVE. `ChatLoadRangeRequest.toOrdinal` (the wire, and the
   * `sliceTranscriptRange` that serves it) is INCLUSIVE at both ends. Passing
   * the planner's value straight through asks for one row more than the plan
   * on every single request - which at a gap boundary is the first row of the
   * span already held, so it also drags a body the client did not need across
   * the wire.
   *
   * Asserted as an exact width rather than as `toOrdinal: 19`, because that is
   * the property that matters and it survives the numbers changing.
   */
  it("converts the planner's exclusive bound to the wire's inclusive one", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 20 });

      expect(harness.rangeRequests).toHaveLength(1);
      const request = harness.rangeRequests[0];
      // Ten rows visible, so ten rows requested - inclusive of both bounds.
      expect(request.toOrdinal - request.fromOrdinal + 1).toBe(10);
      expect(request.fromOrdinal).toBe(10);
    } finally {
      harness.handle.dispose();
    }
  });

  it("deduplicates a repeated report while its range is in flight", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      const report = { fromOrdinal: 10, toOrdinal: 20 };
      harness.handle.store.getState().reportVisibleTranscriptRange(report);
      harness.handle.store.getState().reportVisibleTranscriptRange(report);

      expect(harness.rangeRequests).toHaveLength(1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("plans the remaining gap after a partial range response", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      const report = { fromOrdinal: 10, toOrdinal: 20 };
      harness.handle.store.getState().reportVisibleTranscriptRange(report);
      harness.callbacks().onRange(range(harness, 10, 15));

      // The response clears the old in-flight request and immediately plans
      // the still-visible remainder. Re-reporting that same range is then
      // deduplicated against the new request.
      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 15,
        toOrdinal: 19,
      });
      harness.handle.store.getState().reportVisibleTranscriptRange(report);
      expect(harness.rangeRequests).toHaveLength(2);
    } finally {
      harness.handle.dispose();
    }
  });

  it("does not request when the visible range is cleared", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.handle.store.getState().reportVisibleTranscriptRange(null);
      expect(harness.rangeRequests).toEqual([]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("does not request a fully hydrated visible range", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 20 });
      expect(harness.rangeRequests).toHaveLength(1);
      harness.callbacks().onRange(range(harness, 10, 20));

      // The whole visible span is now held, so seating it plans nothing
      // further and re-reporting it asks for nothing.
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 12, toOrdinal: 18 });
      expect(harness.rangeRequests).toHaveLength(1);
    } finally {
      harness.handle.dispose();
    }
  });
});

describe("chat session viewport hydration: viewport demand under pressure", () => {
  it("coalesces rapid scrolling and lets a required jump take priority", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      scrollOverlappingRows(harness);
      expect(harness.rangeRequests).toMatchObject([
        { fromOrdinal: 1, toOrdinal: 8 },
        { fromOrdinal: 2, toOrdinal: 9 },
      ]);
      harness.handle.store.getState().holdJumpTranscriptOrdinal(0);
      const jump = harness.rangeRequests[2];
      expect(harness.rangeRequests).toHaveLength(3);
      expect(jump).toMatchObject({ fromOrdinal: 0, toOrdinal: 0 });

      const first = harness.rangeRequests[0];
      deliverRequestedRange(harness, first);
      expect(harness.rangeRequests).toHaveLength(3);

      deliverRequestedRange(harness, jump);
      const latest = harness.rangeRequests[3];
      expect(harness.rangeRequests).toHaveLength(4);
      expect(latest).toMatchObject({ fromOrdinal: 11, toOrdinal: 18 });
      deliverRequestedRange(harness, latest);
      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.spans.some(
            (span) =>
              span.rowIds.includes("row-11") && span.rowIds.includes("row-18"),
          ),
      ).toBe(true);

      vi.advanceTimersByTime(VIEWPORT_DEMAND_QUIET_MS);
      expect(harness.rangeRequests).toHaveLength(4);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("falls back after lost replies, resetting only for a changed viewport", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      scrollOverlappingRows(harness);
      const report =
        harness.handle.store.getState().reportVisibleTranscriptRange;
      vi.advanceTimersByTime(VIEWPORT_DEMAND_QUIET_MS / 2);
      const changed = { fromOrdinal: 12, toOrdinal: 20 };
      report(changed);
      vi.advanceTimersByTime(VIEWPORT_DEMAND_QUIET_MS / 2 - 1);
      report(changed);
      vi.advanceTimersByTime(1);
      expect(harness.rangeRequests).toHaveLength(2);
      vi.advanceTimersByTime(VIEWPORT_DEMAND_QUIET_MS / 2 - 1);
      expect(harness.rangeRequests).toHaveLength(2);
      vi.advanceTimersByTime(1);
      expect(harness.rangeRequests).toHaveLength(3);
      expect(harness.rangeRequests[2]).toMatchObject({
        fromOrdinal: 12,
        toOrdinal: 19,
      });
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("drops deferred demand when the viewport clears or the store is disposed", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const cleared = createViewportHarness();
    const disposed = createViewportHarness();
    try {
      for (const harness of [cleared, disposed]) {
        hydrateTail(harness);
        scrollOverlappingRows(harness);
      }

      cleared.handle.store.getState().reportVisibleTranscriptRange(null);
      disposed.handle.dispose();
      vi.advanceTimersByTime(VIEWPORT_DEMAND_QUIET_MS);

      expect(cleared.rangeRequests).toHaveLength(2);
      expect(disposed.rangeRequests).toHaveLength(2);
    } finally {
      cleared.handle.dispose();
      disposed.handle.dispose();
      vi.useRealTimers();
    }
  });
});

describe("chat session viewport hydration: bot viewport read-ahead", () => {
  it.each(["head", "middle", "end", "transient", "overlap"])(
    "replans %s demand while a page is still pending",
    (where) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const harness = createViewportHarness();
      try {
        hydrateIndexedBot(harness, 200);
        const report =
          harness.handle.store.getState().reportVisibleTranscriptRange;
        const end = { fromOrdinal: 177, toOrdinal: 180, readAheadFrom: 100 };
        const away =
          where === "overlap"
            ? { fromOrdinal: 98, toOrdinal: 104 }
            : { fromOrdinal: 58, toOrdinal: 63 };
        const other =
          where === "head" || where === "transient"
            ? { fromOrdinal: 0, toOrdinal: 20 }
            : away;
        report(where === "end" ? other : end);
        report(null);
        report(where === "end" ? end : other);
        expect(harness.rangeRequests).toHaveLength(1);
        if (where === "transient") report(end);
        vi.advanceTimersByTime(VIEWPORT_DEMAND_QUIET_MS);
        if (where === "transient")
          expect(harness.rangeRequests).toHaveLength(1);
        else
          expect(harness.rangeRequests[1]?.fromOrdinal).toBe(
            where === "end" ? 100 : other.fromOrdinal,
          );
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it("widens a silent tail only up to the previous seat, and retries the screen alone after truncation", () => {
    const harness = createViewportHarness();
    try {
      hydrateIndexedBot(harness, 200);
      const state = harness.handle.store.getState();
      state.holdJumpTranscriptOrdinal(150);
      deliverRequestedRange(harness, harness.rangeRequests[0]);
      const visible = { fromOrdinal: 177, toOrdinal: 180 };
      const hint = { ...visible, readAheadFrom: 100 };
      state.reportVisibleTranscriptRange(hint);
      const cut = harness.rangeRequests[1];
      expect(cut).toMatchObject({ fromOrdinal: 151, toOrdinal: 179 });
      state.reportVisibleTranscriptRange(visible);
      state.reportVisibleTranscriptRange(hint);
      expect(harness.rangeRequests).toHaveLength(2);
      const answer = rangeAnswering(cut.requestId, 151, 154);
      harness.deliverRange({
        ...answer,
        range: { ...answer.range, truncatedAtOrdinal: 154 },
      });
      expect(harness.rangeRequests[2]).toMatchObject({
        fromOrdinal: 177,
        toOrdinal: 179,
      });
      state.reportVisibleTranscriptRange(visible);
      state.reportVisibleTranscriptRange(hint);
      expect(harness.rangeRequests).toHaveLength(3);
    } finally {
      harness.handle.dispose();
    }
  });

  it("loads the next bot rows while protecting only the visible range", () => {
    const harness = createViewportHarness();
    try {
      hydrateBot(harness);

      const visible = { fromOrdinal: 10, toOrdinal: 12 };
      harness.handle.store.getState().reportVisibleTranscriptRange(visible);
      const request = harness.rangeRequests[0];
      expect(request).toMatchObject({ fromOrdinal: 10, toOrdinal: 29 });
      deliverRequestedRange(harness, request);

      expect(harness.rangeRequests).toHaveLength(1);
      expect(
        harness.handle.store.getState().transcriptWindow.visibleOrdinals,
      ).toEqual(visible);
      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.spans.some(
            (span) =>
              span.rowIds.includes("row-10") && span.rowIds.includes("row-29"),
          ),
      ).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it("reads a run of rows above the end while the index still streams, and only the visible gap once an answer is cut short", () => {
    const harness = createViewportHarness();
    try {
      hydrateBotWithSkeleton(harness, 200, false, () => 128);
      const report =
        harness.handle.store.getState().reportVisibleTranscriptRange;
      report({ fromOrdinal: 177, toOrdinal: 200 });
      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 160,
        toOrdinal: 179,
      });
      deliverRequestedRange(harness, harness.rangeRequests[0]);
      expect(harness.rangeRequests).toHaveLength(1);

      report({ fromOrdinal: 157, toOrdinal: 200 });
      const cut = harness.rangeRequests[1];
      expect(cut).toMatchObject({ fromOrdinal: 140, toOrdinal: 159 });
      const answer = rangeAnswering(cut.requestId, 140, 142);
      harness.deliverRange({
        ...answer,
        range: { ...answer.range, truncatedAtOrdinal: 142 },
      });
      expect(harness.rangeRequests).toHaveLength(3);
      expect(harness.rangeRequests[2]).toMatchObject({
        fromOrdinal: 157,
        toOrdinal: 159,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it("stops read-ahead at a hydrated span and keeps required jumps single-row", () => {
    const harness = createViewportHarness();
    try {
      hydrateBot(harness);
      harness.handle.store.getState().holdJumpTranscriptOrdinal(16);
      const seed = harness.rangeRequests[0];
      expect(seed).toMatchObject({ fromOrdinal: 16, toOrdinal: 16 });
      deliverRequestedRange(harness, seed);

      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 12 });
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 10,
        toOrdinal: 15,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps read-ahead out of the live tail", () => {
    const harness = createViewportHarness();
    try {
      hydrateBot(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 55, toOrdinal: 58 });

      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 55,
        toOrdinal: 59,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it("retries only the visible gap after an extended answer goes stale", () => {
    const harness = createViewportHarness();
    try {
      hydrateBot(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 1, toOrdinal: 3 });
      const extended = harness.rangeRequests[0];
      expect(extended).toMatchObject({ fromOrdinal: 1, toOrdinal: 20 });
      const changeOffscreenRow = (indexRevision: number): void => {
        harness.deliverIndexChanged(
          indexChanged({
            epoch: 1,
            rowCount: 80,
            indexRevision,
            changes: [
              {
                type: "updated",
                entries: [
                  {
                    ordinal: 10,
                    entry: {
                      ...skeletonEntry(10),
                      bodyDigest: `change-${indexRevision}`,
                    },
                  },
                ],
              },
            ],
          }),
        );
      };
      changeOffscreenRow(1);
      deliverRequestedRange(harness, extended);
      const visibleRead = harness.rangeRequests[1];
      expect(visibleRead).toMatchObject({ fromOrdinal: 1, toOrdinal: 2 });
      changeOffscreenRow(2);
      deliverRequestedRange(harness, visibleRead);

      expect(harness.rangeRequests).toHaveLength(2);
      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.spans.some(
            (span) =>
              span.rowIds.includes("row-1") && span.rowIds.includes("row-2"),
          ),
      ).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });
});

describe("chat session viewport hydration: older history lookback", () => {
  const UPCOMING_READ_SUPPRESS_MS = 750;

  function activeTurnFrame(
    turnId: string,
  ): Parameters<ChatStreamCallbacks["onTurnStateChanged"]>[0] {
    return {
      kind: "turnStateChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      runStatus: "running",
      activeTurn: {
        agentMode: "regular",
        sameTurnSteeringSupported: false,
        turnId,
        status: "running",
        harnessId: "claude",
        model: "claude-sonnet",
        profileId: null,
        userMessageId: "row-23",
        startedAt: 1,
        updatedAt: 1,
        reasoningEffort: null,
        serviceTier: null,
      },
    };
  }

  function hasHydratedRowIds(
    harness: ViewportHarness,
    fromOrdinal: number,
    toOrdinal: number,
  ): boolean {
    const spans = harness.handle.store.getState().transcriptWindow.spans;
    return spans.some(
      (span) =>
        span.rowIds.includes(`row-${fromOrdinal}`) &&
        span.rowIds.includes(`row-${toOrdinal - 1}`),
    );
  }

  it("requests bounded adaptive lookback on overlapping upward scroll without repeating on reply", () => {
    const harness = createViewportHarness();
    try {
      hydrateIndexedBot(harness, 300);
      const report =
        harness.handle.store.getState().reportVisibleTranscriptRange;
      report({ fromOrdinal: 282, toOrdinal: 300 });
      expect(harness.rangeRequests).toHaveLength(0);

      // Stationary lower edge (collapsed bot rows at bottom): 20-row lookback.
      report({ fromOrdinal: 281, toOrdinal: 300 });
      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 260,
        toOrdinal: 279,
      });
      deliverRequestedRange(harness, harness.rangeRequests[0]);
      expect(harness.rangeRequests).toHaveLength(1);

      // Small upward step (moved=3) floors moving lookback at 50 unhydrated rows.
      report({ fromOrdinal: 278, toOrdinal: 295 });
      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 210,
        toOrdinal: 259,
      });
      deliverRequestedRange(harness, harness.rangeRequests[1]);
      expect(harness.rangeRequests).toHaveLength(2);

      // Medium upward step (moved=14) scales lookback to 5 * 14 = 70 rows.
      report({ fromOrdinal: 264, toOrdinal: 281 });
      expect(harness.rangeRequests).toHaveLength(3);
      expect(harness.rangeRequests[2]).toMatchObject({
        fromOrdinal: 140,
        toOrdinal: 209,
      });
      deliverRequestedRange(harness, harness.rangeRequests[2]);
      expect(harness.rangeRequests).toHaveLength(3);

      // Large upward step (moved=49) clamps lookback at 80 rows.
      report({ fromOrdinal: 215, toOrdinal: 265 });
      expect(harness.rangeRequests).toHaveLength(4);
      expect(harness.rangeRequests[3]).toMatchObject({
        fromOrdinal: 60,
        toOrdinal: 139,
      });
      deliverRequestedRange(harness, harness.rangeRequests[3]);
      expect(harness.rangeRequests).toHaveLength(4);
    } finally {
      harness.handle.dispose();
    }
  });

  it("stops speculative lookback at the byte budget while still allowing a single oversized adjacent row", () => {
    const harness = createViewportHarness();
    try {
      hydrateBotWithSkeleton(harness, 100, true, (ordinal) => {
        if (ordinal === 76 || ordinal === 77)
          return TRANSCRIPT_RANGE_MAX_BYTES / 2;
        if (ordinal === 75) return TRANSCRIPT_RANGE_MAX_BYTES;
        return 128;
      });
      const report =
        harness.handle.store.getState().reportVisibleTranscriptRange;
      report({ fromOrdinal: 85, toOrdinal: 100 });
      report({ fromOrdinal: 82, toOrdinal: 97 });
      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 77,
        toOrdinal: 79,
      });
      deliverRequestedRange(harness, harness.rangeRequests[0]);

      report({ fromOrdinal: 79, toOrdinal: 94 });
      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 76,
        toOrdinal: 76,
      });
      deliverRequestedRange(harness, harness.rangeRequests[1]);

      report({ fromOrdinal: 77, toOrdinal: 92 });
      expect(harness.rangeRequests).toHaveLength(3);
      expect(harness.rangeRequests[2]).toMatchObject({
        fromOrdinal: 75,
        toOrdinal: 75,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it("skips speculative lookback on incomplete skeletons, beyond the watermark, on downward moves, on disjoint jumps, and while a prefetch is live", () => {
    const partial = createViewportHarness();
    const complete = createViewportHarness();
    try {
      hydrateBotWithSkeleton(partial, 120, false, () => 128);
      partial.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 105, toOrdinal: 120 });
      partial.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 102, toOrdinal: 117 });
      expect(partial.rangeRequests).toHaveLength(0);

      hydrateIndexedBot(complete, 120);
      const report =
        complete.handle.store.getState().reportVisibleTranscriptRange;
      report({ fromOrdinal: 112, toOrdinal: 120 });
      // Stationary lower edge outside the 10-row watermark does not preload.
      report({ fromOrdinal: 111, toOrdinal: 120 });
      expect(complete.rangeRequests).toHaveLength(0);

      report({ fromOrdinal: 102, toOrdinal: 120 });
      expect(complete.rangeRequests).toHaveLength(1);
      expect(complete.rangeRequests[0]).toMatchObject({
        fromOrdinal: 80,
        toOrdinal: 99,
      });
      deliverRequestedRange(complete, complete.rangeRequests[0]);

      // Disjoint move to [82, 100) and downward move to [88, 108) do not preload.
      report({ fromOrdinal: 82, toOrdinal: 100 });
      report({ fromOrdinal: 88, toOrdinal: 108 });
      expect(complete.rangeRequests).toHaveLength(1);

      // Disjoint jump asks only the visible/bot-read-ahead span, never a speculative older page.
      report({ fromOrdinal: 60, toOrdinal: 75 });
      expect(complete.rangeRequests).toHaveLength(2);
      expect(complete.rangeRequests[1]).toMatchObject({
        fromOrdinal: 60,
        toOrdinal: 79,
      });
      deliverRequestedRange(complete, complete.rangeRequests[1]);
      expect(complete.rangeRequests).toHaveLength(2);

      // An unexpired live prefetch suppresses another overlapping upward prefetch.
      report({ fromOrdinal: 64, toOrdinal: 79 });
      report({ fromOrdinal: 62, toOrdinal: 77 });
      expect(complete.rangeRequests).toHaveLength(3);
      expect(complete.rangeRequests[2]).toMatchObject({
        fromOrdinal: 10,
        toOrdinal: 59,
      });
      report({ fromOrdinal: 61, toOrdinal: 76 });
      expect(complete.rangeRequests).toHaveLength(3);
    } finally {
      partial.handle.dispose();
      complete.handle.dispose();
    }
  });

  it("prioritizes visible/required reads over open or truncated speculation and skips suppression when byte hints or updates disqualify the covering read", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const truncatedHarness = createViewportHarness();
    const supersededHarness = createViewportHarness();
    const oversizedHarness = createViewportHarness();
    try {
      // Required jump priority and immediate visible wake on truncated prefetch.
      hydrateIndexedBot(truncatedHarness, 200);
      const reportTruncated =
        truncatedHarness.handle.store.getState().reportVisibleTranscriptRange;
      reportTruncated({ fromOrdinal: 185, toOrdinal: 200 });
      reportTruncated({ fromOrdinal: 182, toOrdinal: 197 });
      const prefetch = truncatedHarness.rangeRequests[0];
      expect(prefetch).toMatchObject({ fromOrdinal: 130, toOrdinal: 179 });

      truncatedHarness.handle.store.getState().holdJumpTranscriptOrdinal(176);
      expect(truncatedHarness.rangeRequests).toHaveLength(2);
      expect(truncatedHarness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 176,
        toOrdinal: 176,
      });
      deliverRequestedRange(
        truncatedHarness,
        truncatedHarness.rangeRequests[1],
      );

      reportTruncated({ fromOrdinal: 174, toOrdinal: 190 });
      expect(truncatedHarness.rangeRequests).toHaveLength(2);

      const truncated = rangeAnswering(prefetch.requestId, 130, 150);
      truncatedHarness.callbacks().onRange({
        ...truncated,
        range: { ...truncated.range, truncatedAtOrdinal: 150 },
      });
      expect(truncatedHarness.rangeRequests).toHaveLength(3);
      expect(truncatedHarness.rangeRequests[2]).toMatchObject({
        fromOrdinal: 174,
        toOrdinal: 175,
      });

      // Superseded covering prefetch does not suppress visible demand.
      hydrateIndexedBot(supersededHarness, 200);
      const reportSuperseded =
        supersededHarness.handle.store.getState().reportVisibleTranscriptRange;
      reportSuperseded({ fromOrdinal: 185, toOrdinal: 200 });
      reportSuperseded({ fromOrdinal: 182, toOrdinal: 197 });
      expect(supersededHarness.rangeRequests).toHaveLength(1);
      supersededHarness.deliverIndexChanged(
        indexChanged({
          epoch: 1,
          rowCount: 200,
          indexRevision: 1,
          changes: [{ type: "updated", entries: [updatedEntry(140)] }],
        }),
      );
      reportSuperseded({ fromOrdinal: 175, toOrdinal: 190 });
      expect(supersededHarness.rangeRequests).toHaveLength(2);
      expect(supersededHarness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 175,
        toOrdinal: 179,
      });

      // Covering read whose byte hint reaches TRANSCRIPT_RANGE_MAX_BYTES does
      // not suppress visible demand.
      hydrateBotWithSkeleton(oversizedHarness, 200, true, (ordinal) =>
        ordinal === 140 ? TRANSCRIPT_RANGE_MAX_BYTES : 128,
      );
      const reportOversized =
        oversizedHarness.handle.store.getState().reportVisibleTranscriptRange;
      reportOversized({ fromOrdinal: 140, toOrdinal: 180 });
      expect(oversizedHarness.rangeRequests).toHaveLength(1);
      reportOversized({ fromOrdinal: 170, toOrdinal: 180 });
      expect(oversizedHarness.rangeRequests).toHaveLength(2);
      expect(oversizedHarness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 170,
        toOrdinal: 179,
      });
    } finally {
      truncatedHarness.handle.dispose();
      supersededHarness.handle.dispose();
      oversizedHarness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("briefly suppresses duplicate visible demand behind a covering prefetch for 750 ms, replans on seat, and falls back at 750 ms while keeping late seating", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createViewportHarness();
    try {
      hydrateIndexedBot(harness, 240);
      const report =
        harness.handle.store.getState().reportVisibleTranscriptRange;
      report({ fromOrdinal: 225, toOrdinal: 240 });
      report({ fromOrdinal: 222, toOrdinal: 237 });
      const prefetch1 = harness.rangeRequests[0];
      expect(prefetch1).toMatchObject({ fromOrdinal: 170, toOrdinal: 219 });

      // Scrolling up into prefetch1 within 750 ms suppresses a duplicate read.
      vi.advanceTimersByTime(100);
      report({ fromOrdinal: 215, toOrdinal: 230 });
      expect(harness.rangeRequests).toHaveLength(1);

      // Seating prefetch1 satisfies [215, 220) and immediately replans the next page.
      deliverRequestedRange(harness, prefetch1);
      expect(harness.rangeRequests).toHaveLength(2);
      const prefetch2 = harness.rangeRequests[1];
      expect(prefetch2).toMatchObject({ fromOrdinal: 120, toOrdinal: 169 });

      // Dropping prefetch2 only suppresses [165, 170) until 750 ms after send.
      vi.advanceTimersByTime(100);
      report({ fromOrdinal: 165, toOrdinal: 180 });
      expect(harness.rangeRequests).toHaveLength(2);
      vi.advanceTimersByTime(UPCOMING_READ_SUPPRESS_MS - 100 - 1);
      expect(harness.rangeRequests).toHaveLength(2);

      vi.advanceTimersByTime(1);
      expect(harness.rangeRequests).toHaveLength(3);
      expect(harness.rangeRequests[2]).toMatchObject({
        fromOrdinal: 165,
        toOrdinal: 169,
      });
      deliverRequestedRange(harness, harness.rangeRequests[2]);

      // Late arrival of prefetch2 still seats cleanly.
      deliverRequestedRange(harness, prefetch2);
      expect(hasHydratedRowIds(harness, 120, 170)).toBe(true);

      // Clearing visible range cancels an armed upcomingReadTimer.
      report({ fromOrdinal: 122, toOrdinal: 137 });
      report({ fromOrdinal: 120, toOrdinal: 135 });
      expect(harness.rangeRequests).toHaveLength(4);
      expect(harness.rangeRequests[3]).toMatchObject({
        fromOrdinal: 70,
        toOrdinal: 119,
      });
      vi.advanceTimersByTime(100);
      report({ fromOrdinal: 115, toOrdinal: 130 });
      expect(harness.rangeRequests).toHaveLength(4);
      report(null);
      vi.advanceTimersByTime(UPCOMING_READ_SUPPRESS_MS);
      expect(harness.rangeRequests).toHaveLength(4);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("a lost speculative request stops blocking future speculation after 30 s, retains late seating, and does not loop", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createViewportHarness();
    const blockedHarness = createViewportHarness();
    try {
      hydrateIndexedBot(harness, 240);
      const report =
        harness.handle.store.getState().reportVisibleTranscriptRange;
      report({ fromOrdinal: 225, toOrdinal: 240 });
      report({ fromOrdinal: 222, toOrdinal: 237 });
      const lostPrefetch = harness.rangeRequests[0];
      expect(lostPrefetch).toMatchObject({ fromOrdinal: 170, toOrdinal: 219 });

      // Passing 30 s on an idle viewport does not loop/retry the speculative read.
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
      expect(harness.rangeRequests).toHaveLength(1);

      // Future speculation in another region is no longer blocked by the expired mark.
      report({ fromOrdinal: 140, toOrdinal: 155 });
      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 140,
        toOrdinal: 159,
      });
      deliverRequestedRange(harness, harness.rangeRequests[1]);
      report({ fromOrdinal: 143, toOrdinal: 155 });
      report({ fromOrdinal: 141, toOrdinal: 154 });
      expect(harness.rangeRequests).toHaveLength(3);
      expect(harness.rangeRequests[2]).toMatchObject({
        fromOrdinal: 90,
        toOrdinal: 139,
      });
      deliverRequestedRange(harness, harness.rangeRequests[2]);

      // The lost speculative request still seats if its answer arrives after 30 s.
      deliverRequestedRange(harness, lostPrefetch);
      expect(hasHydratedRowIds(harness, 170, 220)).toBe(true);
      report({ fromOrdinal: 175, toOrdinal: 190 });
      expect(harness.rangeRequests).toHaveLength(3);

      vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS);
      expect(harness.rangeRequests).toHaveLength(3);

      // Before 30 s an open speculative request still blocks another prefetch.
      hydrateIndexedBot(blockedHarness, 240);
      const reportBlocked =
        blockedHarness.handle.store.getState().reportVisibleTranscriptRange;
      reportBlocked({ fromOrdinal: 225, toOrdinal: 240 });
      reportBlocked({ fromOrdinal: 222, toOrdinal: 237 });
      expect(blockedHarness.rangeRequests).toHaveLength(1);
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS - 1);
      reportBlocked({ fromOrdinal: 221, toOrdinal: 236 });
      expect(blockedHarness.rangeRequests).toHaveLength(1);
    } finally {
      harness.handle.dispose();
      blockedHarness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("falls back at 750 ms when an in-flight speculative read matches the visible gap exactly", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createViewportHarness();
    try {
      hydrateIndexedBot(harness, 24);
      const report =
        harness.handle.store.getState().reportVisibleTranscriptRange;
      report({ fromOrdinal: 7, toOrdinal: 24 });
      report({ fromOrdinal: 6, toOrdinal: 23 });
      expect(harness.rangeRequests).toHaveLength(1);
      const speculative = harness.rangeRequests[0];
      expect(speculative).toMatchObject({ fromOrdinal: 0, toOrdinal: 3 });

      // Visible [0, 17) has exact cold gap [0, 4). It must only wait for the
      // 750 ms upcoming-read fallback rather than deduping for 30 s.
      vi.advanceTimersByTime(100);
      report({ fromOrdinal: 0, toOrdinal: 17 });
      expect(harness.rangeRequests).toHaveLength(1);
      vi.advanceTimersByTime(UPCOMING_READ_SUPPRESS_MS - 100 - 1);
      expect(harness.rangeRequests).toHaveLength(1);

      vi.advanceTimersByTime(1);
      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 0,
        toOrdinal: 3,
      });

      deliverRequestedRange(harness, speculative);
      expect(hasHydratedRowIds(harness, 0, 4)).toBe(true);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("does not resume a displaced speculative read for 30 s, while keeping displaced regular exact dedup intact", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const speculativeHarness = createViewportHarness();
    const regularHarness = createViewportHarness();
    try {
      // Displaced speculative read: seed [4, 24) and [25, 45) hydrated, leaving
      // row 24 unhydrated so a jump to 24 displaces speculative [0, 4).
      hydrateIndexedBot(speculativeHarness, 45);
      const reportSpeculative =
        speculativeHarness.handle.store.getState().reportVisibleTranscriptRange;
      reportSpeculative({ fromOrdinal: 4, toOrdinal: 6 });
      expect(speculativeHarness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 4,
        toOrdinal: 23,
      });
      deliverRequestedRange(
        speculativeHarness,
        speculativeHarness.rangeRequests[0],
      );

      reportSpeculative({ fromOrdinal: 7, toOrdinal: 24 });
      reportSpeculative({ fromOrdinal: 6, toOrdinal: 23 });
      expect(speculativeHarness.rangeRequests).toHaveLength(2);
      expect(speculativeHarness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 0,
        toOrdinal: 3,
      });

      speculativeHarness.handle.store.getState().holdJumpTranscriptOrdinal(24);
      expect(speculativeHarness.rangeRequests).toHaveLength(3);
      expect(speculativeHarness.rangeRequests[2]).toMatchObject({
        fromOrdinal: 24,
        toOrdinal: 24,
      });
      deliverRequestedRange(
        speculativeHarness,
        speculativeHarness.rangeRequests[2],
      );

      vi.advanceTimersByTime(100);
      reportSpeculative({ fromOrdinal: 0, toOrdinal: 17 });
      expect(speculativeHarness.rangeRequests).toHaveLength(3);
      vi.advanceTimersByTime(UPCOMING_READ_SUPPRESS_MS - 100 - 1);
      expect(speculativeHarness.rangeRequests).toHaveLength(3);

      vi.advanceTimersByTime(1);
      expect(speculativeHarness.rangeRequests).toHaveLength(4);
      expect(speculativeHarness.rangeRequests[3]).toMatchObject({
        fromOrdinal: 0,
        toOrdinal: 3,
      });

      // Displaced regular visible read still deduplicates for the full 30 s.
      hydrateTail(regularHarness);
      const reportRegular =
        regularHarness.handle.store.getState().reportVisibleTranscriptRange;
      reportRegular({ fromOrdinal: 10, toOrdinal: 20 });
      expect(regularHarness.rangeRequests).toHaveLength(1);
      reportRegular({ fromOrdinal: 25, toOrdinal: 35 });
      regularHarness.handle.store.getState().holdJumpTranscriptOrdinal(5);
      expect(regularHarness.rangeRequests).toHaveLength(2);
      deliverRequestedRange(regularHarness, regularHarness.rangeRequests[1]);

      vi.advanceTimersByTime(UPCOMING_READ_SUPPRESS_MS + 250);
      reportRegular({ fromOrdinal: 10, toOrdinal: 20 });
      vi.advanceTimersByTime(UPCOMING_READ_SUPPRESS_MS);
      expect(regularHarness.rangeRequests).toHaveLength(2);
    } finally {
      speculativeHarness.handle.dispose();
      regularHarness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("during an active turn, speculative exact-match reads do not block visible demand or lose late seating while regular exact dedup stays intact", () => {
    const speculativeHarness = createViewportHarness();
    const regularHarness = createViewportHarness();
    const turnFrame = activeTurnFrame("t-active");
    try {
      hydrateIndexedBot(speculativeHarness, 24);
      speculativeHarness.callbacks().onTurnStateChanged(turnFrame);
      const reportSpeculative =
        speculativeHarness.handle.store.getState().reportVisibleTranscriptRange;
      reportSpeculative({ fromOrdinal: 7, toOrdinal: 24 });
      reportSpeculative({ fromOrdinal: 6, toOrdinal: 23 });
      expect(speculativeHarness.rangeRequests).toHaveLength(1);
      const speculative = speculativeHarness.rangeRequests[0];
      expect(speculative).toMatchObject({ fromOrdinal: 0, toOrdinal: 3 });

      reportSpeculative({ fromOrdinal: 0, toOrdinal: 17 });
      expect(speculativeHarness.rangeRequests).toHaveLength(2);
      expect(speculativeHarness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 0,
        toOrdinal: 3,
      });

      deliverRequestedRange(speculativeHarness, speculative);
      expect(hasHydratedRowIds(speculativeHarness, 0, 4)).toBe(true);

      hydrateTail(regularHarness);
      regularHarness.callbacks().onTurnStateChanged(turnFrame);
      const reportRegular =
        regularHarness.handle.store.getState().reportVisibleTranscriptRange;
      reportRegular({ fromOrdinal: 10, toOrdinal: 20 });
      expect(regularHarness.rangeRequests).toHaveLength(1);
      reportRegular({ fromOrdinal: 25, toOrdinal: 35 });
      reportRegular({ fromOrdinal: 10, toOrdinal: 20 });
      expect(regularHarness.rangeRequests).toHaveLength(1);
    } finally {
      speculativeHarness.handle.dispose();
      regularHarness.handle.dispose();
    }
  });

  it("flushes an already-held visible gap immediately when an active turn starts with no duplicate at the former 750 ms deadline", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createViewportHarness();
    try {
      hydrateIndexedBot(harness, 240);
      const report =
        harness.handle.store.getState().reportVisibleTranscriptRange;
      report({ fromOrdinal: 225, toOrdinal: 240 });
      report({ fromOrdinal: 222, toOrdinal: 237 });
      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 170,
        toOrdinal: 219,
      });

      vi.advanceTimersByTime(100);
      report({ fromOrdinal: 215, toOrdinal: 230 });
      expect(harness.rangeRequests).toHaveLength(1);

      harness.callbacks().onTurnStateChanged(activeTurnFrame("t-active"));
      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 215,
        toOrdinal: 219,
      });

      vi.advanceTimersByTime(UPCOMING_READ_SUPPRESS_MS);
      expect(harness.rangeRequests).toHaveLength(2);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });
});

describe("chat session viewport hydration: review fixes", () => {
  it.each([
    "local window",
    "shared process budget",
    "last-first",
    "required-first",
    "incomplete",
    "deadline",
    "four-row siblings",
  ])("advances past an evicted prefix (%s)", (mode) => {
    const shared = mode === "shared process budget";
    const siblings = mode === "four-row siblings";
    const rowIds = siblings
      ? [
          "row-0",
          "assistant:turn-1",
          "assistant:turn-2:part:0",
          "assistant:turn-2:part:1",
        ]
      : ["row-0", "assistant:turn-1", "assistant:turn-2"];
    const rowCount = rowIds.length;
    const textBytes = shared
      ? 2 * 1024 * 1024
      : TRANSCRIPT_WINDOW_MAX_BYTES + 1024;
    if (mode === "deadline") vi.useFakeTimers();
    const harness = createViewportHarness();
    const memory = getProcessMemoryRuntime();
    const primerHolderId = "primer:viewport-eager-prefix";
    try {
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 1 });
      harness
        .callbacks()
        .onWindowedSnapshot(
          snapshot({ rowCount, tailFromOrdinal: rowCount, tailMessages: [] }),
        );
      const chunk = skeletonChunk(0, rowCount, true);
      harness.callbacks().onSkeletonChunk({
        ...chunk,
        chunk: {
          ...chunk.chunk,
          entries: chunk.chunk.entries.map((entry, index) => ({
            ...entry,
            rowId: rowIds[index],
            role: index === 0 ? "user" : "assistant",
          })),
        },
      });

      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 0,
        toOrdinal: rowCount - 1,
      });
      // The final skeleton supersedes the earlier positional request.
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 0,
        toOrdinal: rowCount - 1,
      });
      const first = rangeWithMessages(
        harness,
        0,
        [rowIds[0]],
        [userMessage("row-0", 0)],
      );
      harness.callbacks().onRange({
        ...first,
        range: { ...first.range, truncatedAtOrdinal: 1 },
      });
      expect(harness.rangeRequests).toHaveLength(3);
      expect(harness.rangeRequests[2]).toMatchObject({
        fromOrdinal: 1,
        toOrdinal: rowCount - 1,
      });

      const assistant = (turnId: string, text: string): Message => ({
        role: "assistant",
        messageId: turnId,
        sender: {
          type: "agent",
          harnessId: "claude",
          agentId: "claude-sonnet-4",
          displayName: "Claude Sonnet 4",
          reply: { expectsReply: false },
          inReplyTo: null,
        },
        blocks: [
          {
            type: "text",
            blockId: turnId,
            status: "completed",
            timestamp: 1,
            text,
            providerNotice: null,
          },
        ],
        startedAt: 1,
        timestamp: 1,
        turnId,
        usage: null,
        reasoningEffort: null,
        serviceTier: null,
        envCredentialVar: null,
        imageResolutions: [],
      });
      if (shared) {
        // Reserve all but 1 MiB in the shared budget without allocating it.
        memory.accountant.settle(
          BUDGET_PLANE_IDS.chatWindows,
          primerHolderId,
          CHAT_WINDOWS_SOFT_LIMIT_BYTES - 1024 * 1024,
        );
      }
      const oversized = rangeWithMessages(
        harness,
        1,
        [rowIds[1]],
        [assistant("turn-1", "x".repeat(textBytes))],
      );
      harness.callbacks().onRange({
        ...oversized,
        range: { ...oversized.range, truncatedAtOrdinal: 2 },
      });

      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.spans.some((span) =>
            span.rowIds.includes(rowIds[1]),
          ),
      ).toBe(false);
      expect(harness.rangeRequests).toHaveLength(4);
      expect(harness.rangeRequests[3]).toMatchObject({
        fromOrdinal: 2,
        toOrdinal: rowCount - 1,
      });

      if (!shared && mode !== "local window") {
        const last = rangeWithMessages(
          harness,
          2,
          rowIds.slice(2),
          siblings ? [assistant("turn-2", "x".repeat(2 * 1024 * 1024))] : [],
        );
        const incompleteLast = {
          ...last,
          range: {
            ...last.range,
            incompleteRowIds: [rowIds[2]],
            reachedEnd: true,
          },
        };
        if (mode === "incomplete") {
          harness.callbacks().onRange(incompleteLast);
          expect(harness.rangeRequests).toHaveLength(4);
          return;
        }
        if (mode === "deadline")
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS / 2);
        harness.handle.store.getState().holdJumpTranscriptOrdinal(1);
        expect(harness.rangeRequests).toHaveLength(5);
        expect(harness.rangeRequests[4]).toMatchObject({
          fromOrdinal: 1,
          toOrdinal: 1,
        });
        const needed = rangeWithMessages(
          harness,
          1,
          [rowIds[1]],
          [assistant("turn-1", "Required reply")],
        );
        if (mode === "last-first") harness.callbacks().onRange(incompleteLast);
        harness.callbacks().onRange(needed);
        expect(harness.handle.store.getState().messages).toContainEqual(
          expect.objectContaining({ messageId: "turn-1" }),
        );
        expect(harness.rangeRequests).toHaveLength(5);
        if (mode === "required-first") {
          harness.callbacks().onRange(incompleteLast);
          expect(harness.rangeRequests).toHaveLength(5);
        }
        if (siblings) {
          harness.callbacks().onRange({
            ...last,
            range: { ...last.range, reachedEnd: true },
          });
          expect(harness.handle.store.getState().messages).toContainEqual(
            expect.objectContaining({ messageId: "turn-2" }),
          );
          expect(
            harness.handle.store
              .getState()
              .transcriptWindow.spans.some((span) =>
                rowIds.slice(2).every((id) => span.rowIds.includes(id)),
              ),
          ).toBe(true);
          expect(harness.rangeRequests).toHaveLength(5);
        }
        if (mode === "deadline") {
          vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS / 2 - 1);
          expect(harness.rangeRequests).toHaveLength(5);
          vi.advanceTimersByTime(1);
          expect(harness.rangeRequests).toHaveLength(6);
          expect(harness.rangeRequests[5]).toMatchObject({
            fromOrdinal: 2,
            toOrdinal: 2,
          });
        }
        return;
      }
      const final = rangeWithMessages(
        harness,
        2,
        [rowIds[2]],
        [assistant("turn-2", "Final reply")],
      );
      harness.callbacks().onRange({
        ...final,
        range: { ...final.range, reachedEnd: true },
      });
      expect(harness.handle.store.getState().messages).toContainEqual(
        expect.objectContaining({ messageId: "turn-2" }),
      );
      expect(harness.rangeRequests).toHaveLength(4);
    } finally {
      harness.handle.dispose();
      if (mode === "deadline") vi.useRealTimers();
      if (shared) {
        memory.accountant.release(BUDGET_PLANE_IDS.chatWindows, primerHolderId);
      }
    }
  });

  it("an oversized visible range response is not evict-looped", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 5, toOrdinal: 6 });
      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 5,
        toOrdinal: 5,
      });

      // A single row whose serialized body alone exceeds the whole window
      // budget - a legal host response (the range read always serves the
      // first requested row whatever it costs).
      harness
        .callbacks()
        .onRange(
          rangeWithMessages(
            harness,
            5,
            ["row-5"],
            [hugeUserMessage("m-huge", 5)],
          ),
        );

      const messages = harness.handle.store.getState().messages;
      expect(messages.some((message) => message.messageId === "m-huge")).toBe(
        true,
      );

      // The plan is now satisfied - no new (or repeated) range request
      // follows, even though the span the reader is looking at alone blows
      // the byte budget. A re-request here would be the evict-loop this
      // fix exists to prevent.
      expect(harness.rangeRequests).toHaveLength(1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("seats an answer that arrived after its request timed out", () => {
    // The failure this pins is a LOOP, not a dropped frame, so the assertion
    // has to bound the retries rather than check one response.
    //
    // A range response is deliberately unbounded for a single folded row (see
    // `read-range.ts`) and rides the relay's BULK lane, so taking longer than
    // the client's deadline is an ordinary slow answer. When the timeout
    // released the slot AND forgot the request, that answer was rejected on
    // arrival for having an untracked id - and its replacement re-armed the
    // same deadline, so a link that is merely slow discarded every answer it
    // ever produced and minted one more request per discard. The gap never
    // hydrated and nothing in the store noticed.
    vi.useFakeTimers();
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 20 });
      const slowRequestId = harness.lastRangeRequestId();

      // Long enough for the deadline to fire and the plan to be re-issued.
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]?.requestId).not.toBe(slowRequestId);

      // The FIRST request is answered - late, but describing exactly the rows
      // that were asked for, in an epoch nothing has invalidated.
      harness.callbacks().onRange(rangeAnswering(slowRequestId, 10, 20));

      // Seated: a report fully inside the now-hydrated span asks for nothing.
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 12, toOrdinal: 18 });
      expect(harness.rangeRequests).toHaveLength(2);

      // And the loop is closed at the other end too: letting the second
      // request's own deadline elapse re-asks nothing, because the rows it
      // covered are no longer a gap.
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
      expect(harness.rangeRequests).toHaveLength(2);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("discards a late answer whose rows a reindex invalidated", () => {
    // The other side of the same change. Keeping a timed-out request eligible
    // must not make it eligible unconditionally: supersession is tracked per
    // REQUEST, so a frame that invalidates the rows in the air still has to
    // reject the answer when it lands - otherwise the fix for the loop would
    // seat a body frozen at a previous revision, which is the hazard the
    // request ledger exists to prevent in the first place.
    vi.useFakeTimers();
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 20 });
      const slowRequestId = harness.lastRangeRequestId();

      // Past the timeout, so the slow request is no longer the one holding the
      // dedup slot - which is the state this case is about.
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);

      // A reindex lands while BOTH requests are outstanding. It supersedes the
      // timed-out one as much as the current one.
      harness.callbacks().onIndexChanged(
        indexChanged({
          epoch: 1,
          rowCount: 40,
          indexRevision: 1,
          changes: [{ type: "reindexed" }],
        }),
      );

      harness.callbacks().onRange(rangeAnswering(slowRequestId, 10, 20));

      // Asserted on the WINDOW, because the two request-count assertions that
      // used to stand here could not fail. `rangeRequests.length` is compared
      // against a number read from that same growing array, and the follow-up
      // was satisfied by the `reindexed` frame's own resnapshot whether or not
      // the late answer was seated.
      //
      // What actually has to hold is that nothing was seated: the superseded
      // body must not be holding these rows, so the span is still a gap.
      const window = harness.handle.store.getState().transcriptWindow;
      expect(window.spans.some((span) => span.fromOrdinal === 10)).toBe(false);
      // Recovery is the resnapshot the reindex already asked for, and it is
      // asserted rather than assumed. Note what must NOT be asserted here: a
      // further `reportVisibleTranscriptRange` mints nothing, because the
      // resnapshot latch suppresses a duplicate while one is outstanding. A
      // "it asks again" assertion would therefore have to be written loosely
      // enough to pass on traffic the reindex itself produced - which is how
      // the two assertions this replaced came to be unfalsifiable.
      expect(harness.handle.store.getState().transcriptWindow.invalidated).toBe(
        true,
      );
      expect(harness.resnapshotCount()).toBeGreaterThan(0);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("restreams when a skeleton stops before its final chunk", () => {
    // The class: a chunked delivery closes its loop only when the final chunk
    // ARRIVES. `applySkeletonChunk` reads completeness off `chunk.isFinal`, so
    // losing exactly the last frame leaves `skeletonComplete` false forever -
    // and the module's own comment says what that is worth: "`skeletonComplete`
    // merely goes false, which requests no repair."
    vi.useFakeTimers();
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      const before = harness.resnapshotCount();

      // Two chunks arrive; the third, carrying `isFinal`, never does.
      harness.callbacks().onSkeletonChunk(skeletonChunk(0, 10, false));
      harness.callbacks().onSkeletonChunk(skeletonChunk(10, 20, false));

      // Still within the idle window: a stream that is merely slow must not be
      // torn down and re-sent, which is the whole reason this is an IDLE
      // timeout re-armed per chunk rather than one deadline for the stream.
      vi.advanceTimersByTime(STREAM_COMPLETION_TIMEOUT_MS - 1);
      expect(harness.resnapshotCount()).toBe(before);

      vi.advanceTimersByTime(2);
      expect(harness.resnapshotCount()).toBe(before + 1);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("stops restreaming a skeleton that keeps stalling", () => {
    // The bound. A resnapshot restarts the very stream whose stall triggered
    // it, so without a cap a link that keeps dropping the last frame gets an
    // unbounded restream loop - the same shape as the range-request loop this
    // store shipped once, and the reason that fix needed a bounding test too.
    vi.useFakeTimers();
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      const before = harness.resnapshotCount();

      // Each round: a chunk arrives, the stream stalls, the watchdog fires.
      for (
        let round = 0;
        round < MAX_WATCHDOG_RESTREAMS_PER_EPOCH + 3;
        round += 1
      ) {
        harness.callbacks().onSkeletonChunk(skeletonChunk(0, 10, false));
        vi.advanceTimersByTime(STREAM_COMPLETION_TIMEOUT_MS + 1);
      }

      expect(harness.resnapshotCount() - before).toBe(
        MAX_WATCHDOG_RESTREAMS_PER_EPOCH,
      );
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("does not restream a skeleton that completed", () => {
    // The negative that keeps the watchdog from firing on every healthy chat.
    vi.useFakeTimers();
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      const before = harness.resnapshotCount();

      harness.callbacks().onSkeletonChunk(skeletonChunk(0, 20, false));
      harness.callbacks().onSkeletonChunk(skeletonChunk(20, 40, true));

      vi.advanceTimersByTime(STREAM_COMPLETION_TIMEOUT_MS * 3);
      expect(harness.resnapshotCount()).toBe(before);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("restreams when the SOLE skeleton chunk is the one that is lost", () => {
    // The hole an earlier receipt gate left, and the reason the watchdog now
    // reads the snapshot's totals instead. That gate only monitored a stream
    // which had delivered something, so it saw a stream that stopped part way
    // and was blind to one that never started - losing the whole skeleton was
    // invisible while losing its last frame was caught.
    //
    // "No chunk" is unambiguous evidence of loss rather than of a chat with
    // nothing to send: `chunkRowSkeleton` yields one empty final chunk for an
    // EMPTY skeleton precisely so the two are distinguishable, and the host
    // streams it behind every bootstrap snapshot.
    vi.useFakeTimers();
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      const before = harness.resnapshotCount();

      vi.advanceTimersByTime(STREAM_COMPLETION_TIMEOUT_MS - 1);
      expect(harness.resnapshotCount()).toBe(before);

      vi.advanceTimersByTime(2);
      expect(harness.resnapshotCount()).toBe(before + 1);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("restreams when the summary stream's first chunk never arrives", () => {
    // The same hole on the other stream, and it did not need the summaries to
    // be unlucky on their own: under a receipt gate the summaries were watched
    // only once a summary chunk had landed, so a skeleton that completed
    // perfectly left a summary stream that lost its opening chunk unmonitored.
    vi.useFakeTimers();
    const harness = createViewportHarness();
    try {
      const base = snapshot({
        rowCount: 40,
        tailFromOrdinal: 20,
        tailMessages: [userMessage("tail", 20)],
      });
      harness.callbacks().onWindowedSnapshot({
        ...base,
        snapshot: { ...base.snapshot, accumulatedFileChangeCount: 3 },
      });
      // The skeleton is healthy and complete, so it can indict nothing. The
      // only thing outstanding is the file list the snapshot promised.
      harness.callbacks().onSkeletonChunk(skeletonChunk(0, 40, true));
      const before = harness.resnapshotCount();

      vi.advanceTimersByTime(STREAM_COMPLETION_TIMEOUT_MS + 1);

      expect(harness.resnapshotCount()).toBe(before + 1);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("retries a summary resnapshot that was dropped, and still stops at the cap", () => {
    // The recovery had a hole exactly where it was needed: when the resnapshot
    // ITSELF is dropped. Its timeout releases the dedup latch and calls
    // `requestPlannedHydration`, which retries only what it can see in the
    // transcript - an invalidated window, or a visible gap. A summary-only
    // stall is neither: that transcript is valid and fully hydrated here, so
    // the planner asks for nothing.
    //
    // Meanwhile the watchdog timer that started the recovery has fired and
    // cleared itself, and it is re-armed only by delivery progress or a
    // snapshot - neither of which is coming, since a dropped resnapshot is the
    // premise. So the retry budget read as unspent while nothing would ever
    // spend it, and the file list stayed short for the life of the connection.
    //
    // Both halves are pinned here deliberately: a retry loop whose bound is
    // untested is the failure mode this store has shipped before.
    vi.useFakeTimers();
    const harness = createViewportHarness();
    try {
      const base = snapshot({
        rowCount: 40,
        tailFromOrdinal: 20,
        tailMessages: [userMessage("tail", 20)],
      });
      harness.callbacks().onWindowedSnapshot({
        ...base,
        snapshot: { ...base.snapshot, accumulatedFileChangeCount: 3 },
      });
      harness.callbacks().onSkeletonChunk(skeletonChunk(0, 40, true));
      const before = harness.resnapshotCount();

      // The stall is noticed and the first resnapshot goes out.
      vi.advanceTimersByTime(STREAM_COMPLETION_TIMEOUT_MS + 1);
      expect(harness.resnapshotCount()).toBe(before + 1);

      // Nothing answers it. Each round is the request's own deadline expiring,
      // then the re-armed watchdog reaching its own - and the loop must run
      // past the cap to prove the cap is what stops it, not the arithmetic.
      for (
        let round = 0;
        round < MAX_WATCHDOG_RESTREAMS_PER_EPOCH + 3;
        round += 1
      ) {
        vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
        vi.advanceTimersByTime(STREAM_COMPLETION_TIMEOUT_MS + 1);
      }

      expect(harness.resnapshotCount() - before).toBe(
        MAX_WATCHDOG_RESTREAMS_PER_EPOCH,
      );
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("stops retrying once the resnapshot is answered", () => {
    // The other direction, so the re-arm cannot become a timer that outlives
    // its reason: a snapshot that completes the delivery disarms the watchdog
    // through the same `readCompleteness` check every other arm site uses.
    vi.useFakeTimers();
    const harness = createViewportHarness();
    try {
      const base = snapshot({
        rowCount: 40,
        tailFromOrdinal: 20,
        tailMessages: [userMessage("tail", 20)],
      });
      harness.callbacks().onWindowedSnapshot({
        ...base,
        snapshot: { ...base.snapshot, accumulatedFileChangeCount: 0 },
      });
      harness.callbacks().onSkeletonChunk(skeletonChunk(0, 40, true));
      const before = harness.resnapshotCount();

      vi.advanceTimersByTime(
        (STREAM_COMPLETION_TIMEOUT_MS + HYDRATION_REQUEST_TIMEOUT_MS + 2) * 4,
      );

      expect(harness.resnapshotCount()).toBe(before);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("a legacy snapshot after a windowed one resets the line", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      expect(harness.handle.store.getState().transcriptWindow.rowCount).toBe(
        40,
      );

      harness
        .callbacks()
        .onSnapshot(legacySnapshot([userMessage("legacy-1", 1)]));

      const afterLegacy = harness.handle.store.getState();
      expect(afterLegacy.transcriptDerived).toBeNull();
      expect(afterLegacy.transcriptWindow.rowCount).toBe(0);
      expect(afterLegacy.messages.map((message) => message.messageId)).toEqual([
        "legacy-1",
      ]);

      // A straggler windowed frame for the abandoned epoch must be ignored
      // outright - it must not touch `messages` or rebuild windowed state.
      // Named explicitly rather than through `range`: the point is that the
      // `!windowedLine` guard drops this before request identity is even
      // consulted, and the downgraded session has nothing outstanding to name.
      harness.callbacks().onRange(rangeAnswering("straggler", 10, 15));

      const finalState = harness.handle.store.getState();
      expect(finalState.messages.map((message) => message.messageId)).toEqual([
        "legacy-1",
      ]);
      expect(finalState.transcriptWindow.rowCount).toBe(0);
      expect(finalState.transcriptDerived).toBeNull();
    } finally {
      harness.handle.dispose();
    }
  });

  // The upgrade, which a kept store now meets: the chat's scope no longer
  // carries the host version, so a host restarted onto a build that serves the
  // windowed snapshot hands it to the store that held the legacy one, rather
  // than to a new store. The downgrade is the test above.
  it("a windowed snapshot after a legacy one seats the windowed line on the same store", () => {
    const harness = createViewportHarness();
    try {
      harness
        .callbacks()
        .onSnapshot(legacySnapshot([userMessage("legacy-1", 1)]));
      expect(harness.handle.store.getState().transcriptWindow.rowCount).toBe(0);

      hydrateTail(harness);

      const upgraded = harness.handle.store.getState();
      expect(upgraded.transcriptWindow.rowCount).toBe(40);
      expect(upgraded.transcriptDerived).not.toBeNull();
      expect(
        upgraded.messages.map((message) => message.messageId),
      ).not.toContain("legacy-1");
      // The windowed line is live: a visible gap is planned and requested.
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 20 });
      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 10,
        toOrdinal: 19,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it("ignores a straggling accumulated-change chunk after the downgrade", () => {
    const harness = createViewportHarness();
    try {
      // The snapshot must PROMISE the summary the chunk delivers - but not
      // because the count gates publication. A final chunk publishes at any
      // count. What a count of 0 would change is the WATCHDOG:
      // `chunkedDeliveryIncomplete` measures the published length against
      // `accumulatedFileChangeCount`, so 0-against-1 keeps it armed and its
      // fire adds a `resnapshot` this test's own count would then include.
      const base = snapshot({
        rowCount: 40,
        tailFromOrdinal: 20,
        tailMessages: [userMessage("tail", 20)],
      });
      harness.callbacks().onWindowedSnapshot({
        ...base,
        snapshot: { ...base.snapshot, accumulatedFileChangeCount: 1 },
      });
      harness.callbacks().onAccumulatedChanges(accumulatedChanges("a.ts"));
      expect(
        harness.handle.store.getState().accumulatedFileChangeSummaries,
      ).toHaveLength(1);

      harness
        .callbacks()
        .onSnapshot(legacySnapshot([userMessage("legacy-1", 1)]));
      expect(
        harness.handle.store.getState().accumulatedFileChangeSummaries,
      ).toEqual([]);

      // The legacy line's authoritative set is `accumulatedFileChanges`, and
      // the downgrade cleared these once. Nothing clears them a second time,
      // so a chunk seated here would leave the panel serving rows from the
      // abandoned windowed epoch for the life of the session.
      harness.callbacks().onAccumulatedChanges(accumulatedChanges("b.ts"));

      expect(
        harness.handle.store.getState().accumulatedFileChangeSummaries,
      ).toEqual([]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("applies the byte budget when a snapshot seats a new tail", () => {
    // `insertSpan` has exactly two callers - the snapshot
    // tail and a range response - and only the range path ran the budget. A
    // reader who hydrates scrollback and then stops scrolling still receives a
    // snapshot per completed turn, so the cache grew across snapshots with
    // nothing ever enforcing TRANSCRIPT_WINDOW_MAX_BYTES.
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      // The reader scrolls back and hydrates a span. It survives `onRange`'s
      // own eviction only because it is what the viewport is showing.
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 5, toOrdinal: 6 });
      harness
        .callbacks()
        .onRange(
          rangeWithMessages(
            harness,
            5,
            ["row-5"],
            [hugeUserMessage("m-huge", 5)],
          ),
        );
      const seeded = harness.handle.store.getState().transcriptWindow;
      expect(seeded.spans.some((held) => held.fromOrdinal === 5)).toBe(true);
      expect(seeded.hydratedBytes).toBeGreaterThan(TRANSCRIPT_WINDOW_MAX_BYTES);

      // The reader returns to the tail, so that span is now cold. Reporting a
      // viewport does not itself evict - only a seat does.
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 20, toOrdinal: 21 });
      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.spans.some((held) => held.fromOrdinal === 5),
      ).toBe(true);

      // A later turn completes. No range is requested - only a snapshot
      // arrives - which is precisely the path that used to skip the budget.
      harness.callbacks().onWindowedSnapshot(
        snapshot({
          rowCount: 41,
          tailFromOrdinal: 21,
          tailMessages: [userMessage("tail-2", 21)],
        }),
      );

      const after = harness.handle.store.getState().transcriptWindow;
      expect(after.hydratedBytes).toBeLessThanOrEqual(
        TRANSCRIPT_WINDOW_MAX_BYTES,
      );
      // The cold oversized span is what went; the freshly seated tail stays.
      expect(after.spans.some((held) => held.fromOrdinal === 5)).toBe(false);
      expect(after.spans.length).toBeGreaterThan(0);
    } finally {
      harness.handle.dispose();
    }
  });

  it("the viewport report warms the visible span", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 15 });
      // A plain user row's id IS its message's id in production
      // (`row-projection.ts`), which is what lets the warmth bump below find a
      // record to touch - `range()`'s shared `rangeAnswering` fixture names
      // only one message ("m-<fromOrdinal>") for a five-row response, so it is
      // not representative here and this test builds its own instead.
      harness
        .callbacks()
        .onRange(
          rangeWithMessages(
            harness,
            10,
            ["row-10", "row-11", "row-12", "row-13", "row-14"],
            [userMessage("row-10", 10)],
          ),
        );
      // The reader leaves that scrollback for the tail, which is what makes
      // coming back to it the interesting event.
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 20, toOrdinal: 21 });
      const beforeWindow = harness.handle.store.getState().transcriptWindow;
      const beforeSpan = beforeWindow.spans.find(
        (span) => span.fromOrdinal === 10,
      );
      const before =
        beforeSpan !== undefined
          ? spanTouchStamp(beforeWindow, beforeSpan)
          : undefined;
      expect(before).toBeDefined();

      // Already hydrated, so reporting it visible plans no new fetch...
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 15 });
      expect(harness.rangeRequests).toHaveLength(1);

      // ...but it does warm the span's LRU clock, which is what keeps it from
      // reading as coldest the next time eviction runs.
      const afterWindow = harness.handle.store.getState().transcriptWindow;
      const afterSpan = afterWindow.spans.find(
        (span) => span.fromOrdinal === 10,
      );
      const after =
        afterSpan !== undefined
          ? spanTouchStamp(afterWindow, afterSpan)
          : undefined;
      expect(after ?? -1).toBeGreaterThan(before ?? -1);
    } finally {
      harness.handle.dispose();
    }
  });
});

/**
 * A `range` answer is the one frame on this line that can be reordered behind
 * the deltas that invalidate it: an oversized response goes to the relay's
 * BULK lane while `indexChanged` stays INTERACTIVE. These pin what the client
 * does when that happens.
 */
describe("chat session viewport hydration: a range answered out of order", () => {
  it("discards an answer an `updated` staled while it was in flight", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 20 });
      expect(harness.rangeRequests).toHaveLength(1);

      // The interactive delta overtakes the bulk answer. Its row id is
      // UNCHANGED, which is not incidental - `diffRowSkeleton` emits a
      // `reindexed` for a row id that moved, so an `updated` always keeps both
      // the epoch and the id. Neither of `applyRangeResponse`'s checks can see
      // this; only the in-flight bookkeeping can.
      harness.callbacks().onIndexChanged(
        indexChanged({
          epoch: 1,
          rowCount: 40,
          indexRevision: 1,
          changes: [{ type: "updated", entries: [updatedEntry(12)] }],
        }),
      );
      harness.callbacks().onRange(range(harness, 10, 20));

      const window = harness.handle.store.getState().transcriptWindow;
      expect(window.spans.some((span) => span.fromOrdinal === 10)).toBe(false);
      // ...and the ordinals are asked for again rather than left as a hole.
      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 10,
        toOrdinal: 19,
      });
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps an answer when the `updated` fell outside what it served", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 20 });

      // Ordinal 5 is neither held nor requested, so this answer is still
      // current. Discarding on ANY update would make an active turn - which
      // updates its streaming row constantly - starve every scrollback fetch.
      harness.callbacks().onIndexChanged(
        indexChanged({
          epoch: 1,
          rowCount: 40,
          indexRevision: 1,
          changes: [{ type: "updated", entries: [updatedEntry(5)] }],
        }),
      );
      harness.callbacks().onRange(range(harness, 10, 20));

      const window = harness.handle.store.getState().transcriptWindow;
      expect(window.spans.some((span) => span.fromOrdinal === 10)).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it("seats an answer to a request it has already replaced", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 20 });
      const firstRequestId = harness.lastRangeRequestId();
      // The reader scrolls to the top before the first answer lands, so the
      // dedup slot now tracks a different ask.
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 5 });
      expect(harness.rangeRequests).toHaveLength(2);

      harness.callbacks().onRange(rangeAnswering(firstRequestId, 10, 20));

      // Seated. This assertion used to read `false`, on the rationale that the
      // client "stopped tracking what happened to ordinals 10-19 the moment it
      // replaced the request" - and that was true while one slot held both the
      // dedup key and the staleness record.
      //
      // It is not true now: supersession is recorded per REQUEST, and
      // `supersedeInFlightHydration` marks every outstanding one, so the
      // client can still say whether these rows went stale. Nothing did, so
      // the bodies are current and already paid for on the wire - dropping
      // them would buy a round trip and nothing else. `discards a late answer
      // whose rows a reindex invalidated` is the case where the record earns
      // its keep and the answer IS dropped.
      const window = harness.handle.store.getState().transcriptWindow;
      expect(window.spans.some((span) => span.fromOrdinal === 10)).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it.each([
    {
      label: "queue steer and rewritten slice",
      partial: null,
      persisted: false,
      updated: 12,
    },
    {
      label: "persisted agent steer and rewritten slice",
      partial: null,
      persisted: true,
      updated: 12,
    },
    {
      label: "a rewrite that first names a missing sibling",
      partial: 12,
      persisted: true,
      updated: 12,
    },
    {
      label: "a rewrite across a missing steer before the index completes",
      partial: 11,
      persisted: true,
      updated: 12,
    },
    {
      label: "a previously seated slice across a missing steer",
      partial: 11,
      persisted: true,
      updated: 12,
      seated: true,
    },
    {
      label: "rewritten persisted agent steer",
      partial: null,
      persisted: true,
      updated: 11,
    },
  ])(
    "discards an answer carrying records of a rewritten sibling: $label",
    (scenario) => {
      const { partial, persisted, updated } = scenario;
      // The ordinals a request asked for are not the rows its answer can be stale
      // in. A range serves a row from its TURN's shared records, so an answer for
      // slice 0 carries the same message record slice 1 renders from - and an
      // `updated` naming only slice 1 leaves an ordinal-keyed intersection empty.
      //
      // Seating it covers slice 0 with pre-update records while slice 1, which
      // need never be visible, is the only row anything would re-ask for.
      const harness = createViewportHarness();
      try {
        hydrateTail(harness);
        const chunk = turnSkeletonChunk();
        const entries: RowSkeletonEntry[] = chunk.chunk.entries.map(
          (entry, ordinal) => {
            if (!persisted || ordinal < 10 || ordinal > 12) return entry;
            return {
              ...entry,
              rowId: ordinal === 11 ? "agent-msg-1" : entry.rowId,
              createdAt: 10,
              role: ordinal === 11 ? "user" : "assistant",
              ...(ordinal === 11 ? { sentByAgent: true } : {}),
            };
          },
        );
        harness.callbacks().onSkeletonChunk({
          ...chunk,
          chunk: {
            ...chunk.chunk,
            entries: partial === null ? entries : entries.slice(0, partial),
            isFinal: partial === null,
          },
        });
        // The final skeleton may replace the snapshot's provisional tail.
        // Settle that request before asking for the middle-row witness.
        const tailRequest = harness.rangeRequests.at(-1);
        if (tailRequest?.fromOrdinal === 20) {
          harness
            .callbacks()
            .onRange(
              turnRangeAnswering(tailRequest.requestId, 20, 40, [
                userMessage("tail", 20),
              ]),
            );
        }
        harness.handle.store
          .getState()
          .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
        expect(harness.rangeRequests.at(-1)).toMatchObject({ fromOrdinal: 10 });
        const reply = turnRangeAnswering(harness.lastRangeRequestId(), 10, 11, [
          userMessage("shared-turn-record", 10),
        ]);
        const seated = "seated" in scenario && scenario.seated;
        if (seated) {
          harness.callbacks().onRange(reply);
          const before = harness.handle.store.getState().transcriptWindow;
          expect(before.spans.some((span) => span.fromOrdinal === 10)).toBe(
            true,
          );
        }

        harness.callbacks().onIndexChanged(
          indexChanged({
            epoch: 1,
            rowCount: 40,
            indexRevision: 1,
            changes: [
              {
                type: "updated",
                entries: [
                  {
                    ordinal: updated,
                    entry: { ...entries[updated], byteLength: 4096 },
                  },
                ],
              },
            ],
          }),
        );

        if (partial !== null) {
          harness.callbacks().onSkeletonChunk({
            ...chunk,
            chunk: {
              ...chunk.chunk,
              fromOrdinal: partial,
              entries: entries.slice(partial),
              isFinal: true,
            },
          });
        }

        if (!seated) harness.callbacks().onRange(reply);

        // Asserted on the WINDOW, not on a request count: the failure this pins
        // is a body that seats and then renders forever, and a count says
        // nothing about which bodies are held.
        const window = harness.handle.store.getState().transcriptWindow;
        expect(window.spans.some((span) => span.fromOrdinal === 10)).toBe(
          false,
        );
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("invalidates a queued steer’s own turn when another updated turn also reaches that steer", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      const chunk = turnSkeletonChunk();
      const entries = [...chunk.chunk.entries];
      entries[10] = {
        ...entries[10],
        rowId: "assistant:other",
        role: "assistant",
        createdAt: 100,
      };
      entries[11] = { ...entries[11], role: "user", createdAt: 200 };
      entries[12] = { ...entries[12], role: "assistant", createdAt: 200 };
      harness
        .callbacks()
        .onSkeletonChunk({ ...chunk, chunk: { ...chunk.chunk, entries } });
      const tailRequest = harness.rangeRequests.at(-1);
      if (tailRequest?.fromOrdinal === 20) {
        harness
          .callbacks()
          .onRange(
            turnRangeAnswering(tailRequest.requestId, 20, 40, [
              userMessage("tail", 20),
            ]),
          );
      }
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 12, toOrdinal: 13 });
      expect(harness.rangeRequests.at(-1)).toMatchObject({ fromOrdinal: 12 });
      const requestId = harness.lastRangeRequestId();
      harness.callbacks().onIndexChanged(
        indexChanged({
          epoch: 1,
          rowCount: 40,
          indexRevision: 1,
          changes: [
            {
              type: "updated",
              entries: [10, 11].map((ordinal) => ({
                ordinal,
                entry: { ...entries[ordinal], byteLength: 4096 },
              })),
            },
          ],
        }),
      );
      harness
        .callbacks()
        .onRange(
          turnRangeAnswering(requestId, 12, 13, [userMessage("old-copy", 200)]),
        );
      const held = harness.handle.store.getState().transcriptWindow;
      expect(held.spans.some((span) => span.fromOrdinal === 12)).toBe(false);
    } finally {
      harness.handle.dispose();
    }
  });

  it.each([true, false])(
    "still seats an answer when the rewritten row shares no turn with it (complete index %s)",
    (complete) => {
      // The bound. Widening to the turn must not become "discard whatever is in
      // flight": a rewritten user row elsewhere in the transcript shares no
      // records with this answer, and dropping it would cost a round trip per
      // unrelated edit.
      const harness = createViewportHarness();
      try {
        hydrateTail(harness);
        const chunk = turnSkeletonChunk();
        harness.callbacks().onSkeletonChunk(
          complete
            ? chunk
            : {
                ...chunk,
                chunk: {
                  ...chunk.chunk,
                  entries: chunk.chunk.entries.slice(0, 13),
                  isFinal: false,
                },
              },
        );
        harness.handle.store
          .getState()
          .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 11 });
        const sliceRequestId = harness.lastRangeRequestId();

        harness.callbacks().onIndexChanged(
          indexChanged({
            epoch: 1,
            rowCount: 40,
            indexRevision: 1,
            changes: [{ type: "updated", entries: [updatedEntry(30)] }],
          }),
        );

        harness
          .callbacks()
          .onRange(
            turnRangeAnswering(sliceRequestId, 10, 11, [
              userMessage("shared-turn-record", 10),
            ]),
          );

        const window = harness.handle.store.getState().transcriptWindow;
        expect(window.spans.some((span) => span.fromOrdinal === 10)).toBe(true);
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("keeps tracking the replacement, so a discarded answer mints no new request", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 20 });
      const firstRequestId = harness.lastRangeRequestId();
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 5 });
      const secondRequestId = harness.lastRangeRequestId();
      expect(harness.rangeRequests).toHaveLength(2);

      harness.callbacks().onRange(rangeAnswering(firstRequestId, 10, 20));

      // The replacement is still on the wire. Forgetting it here re-issues the
      // same ask under a new id, whose answer then finds the slot mismatched
      // again - one new request per answer, forever, with the gap never
      // hydrating. The re-plan must dedupe against the request still tracked.
      expect(harness.rangeRequests).toHaveLength(2);

      // And the replacement still answers normally afterwards.
      harness.callbacks().onRange(rangeAnswering(secondRequestId, 0, 5));
      const window = harness.handle.store.getState().transcriptWindow;
      expect(window.spans.some((span) => span.fromOrdinal === 0)).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });
});

describe("chat session viewport hydration: alternating viewports before the first answer", () => {
  const savedRow = { fromOrdinal: 12, toOrdinal: 13 };
  const viewport = { fromOrdinal: 5, toOrdinal: 18 };

  it("reuses the saved row until its original deadline and accepts a late answer", () => {
    vi.useFakeTimers();
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      const report =
        harness.handle.store.getState().reportVisibleTranscriptRange;
      report(savedRow);
      const originalId = harness.lastRangeRequestId();
      vi.advanceTimersByTime(10_000);
      report(viewport);
      vi.advanceTimersByTime(10_000);
      report(savedRow);
      report(viewport);
      report(savedRow);

      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[0]).toMatchObject({
        requestId: originalId,
        fromOrdinal: 12,
        toOrdinal: 12,
      });
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 5,
        toOrdinal: 17,
      });

      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS - 20_000 - 1);
      expect(harness.rangeRequests).toHaveLength(2);

      vi.advanceTimersByTime(1);
      expect(harness.rangeRequests).toHaveLength(3);
      expect(harness.rangeRequests[2]).toMatchObject({
        fromOrdinal: 12,
        toOrdinal: 12,
      });
      expect(harness.lastRangeRequestId()).not.toBe(originalId);

      harness.callbacks().onRange(rangeAnswering(originalId, 12, 13));
      const window = harness.handle.store.getState().transcriptWindow;
      expect(window.spans.some((span) => span.fromOrdinal === 12)).toBe(true);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("requests the saved row again after an update supersedes it off screen", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      const report =
        harness.handle.store.getState().reportVisibleTranscriptRange;
      report(savedRow);
      const staleId = harness.lastRangeRequestId();
      report(viewport);
      harness.callbacks().onIndexChanged(
        indexChanged({
          epoch: 1,
          rowCount: 40,
          indexRevision: 1,
          changes: [{ type: "updated", entries: [updatedEntry(12)] }],
        }),
      );
      report(savedRow);

      const fresh = harness.rangeRequests.at(-1);
      expect(fresh).toMatchObject({ fromOrdinal: 12, toOrdinal: 12 });
      expect(harness.lastRangeRequestId()).not.toBe(staleId);

      harness.callbacks().onRange(rangeAnswering(staleId, 12, 13));
      const window = harness.handle.store.getState().transcriptWindow;
      expect(window.spans.some((span) => span.fromOrdinal === 12)).toBe(false);
    } finally {
      harness.handle.dispose();
    }
  });
});

/**
 * The other half of the same rule the ledger already follows.
 *
 * An aux-only rebroadcast is not a connection reset, so it must leave BOTH
 * records of an outstanding request alone. Keeping the ledger while releasing
 * the dedup slot is the shape that reads as conservative and destroys the
 * answer: the released slot permits a re-plan of a range that is still being
 * answered, and the requests that re-plan mints push the original's ledger
 * entry out of a capped map.
 */
describe("chat session viewport hydration: aux rebroadcasts while a range is in flight", () => {
  const AUX_FRAMES = MAX_OUTSTANDING_HYDRATION_REQUESTS + 1;

  it("mints no duplicate request, and the original answer still seats", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 20 });
      expect(harness.rangeRequests).toHaveLength(1);
      const inFlightRequestId = harness.lastRangeRequestId();

      // A steady drip of queue changes and approvals while the answer is still
      // travelling - on the BULK lane, which is where a megabyte of bodies goes
      // and where it can be overtaken by every one of these.
      for (let frame = 0; frame < AUX_FRAMES; frame += 1) {
        harness.callbacks().onWindowedSnapshot(
          auxRebroadcast({
            rowCount: 40,
            tailFromOrdinal: 20,
            tailMessages: [userMessage("tail", 20)],
          }),
        );
      }

      // The gap is still a gap, so the planner still wants it; the slot is what
      // says it has already been asked for.
      expect(harness.rangeRequests).toHaveLength(1);

      harness.callbacks().onRange(rangeAnswering(inFlightRequestId, 10, 20));

      // Its ledger entry survived the aux traffic, so the answer is seated
      // rather than discarded as untracked.
      const window = harness.handle.store.getState().transcriptWindow;
      expect(window.spans.some((span) => span.fromOrdinal === 10)).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it("still releases the slot when the rebuild signal says the request died", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 20 });
      expect(harness.rangeRequests).toHaveLength(1);

      // A reconnect: a fresh subscriber holds no index, which reaches the
      // client as `indexRevision: null`. The request really did die with the
      // previous connection, and the epoch survives one - so a slot kept here
      // would suppress the identical re-plan forever and strand the gap.
      harness.callbacks().onWindowedSnapshot(
        snapshot({
          rowCount: 40,
          tailFromOrdinal: 20,
          tailMessages: [userMessage("tail", 20)],
        }),
      );

      expect(harness.rangeRequests).toHaveLength(2);
      expect(harness.rangeRequests[1]).toMatchObject({
        fromOrdinal: 10,
        toOrdinal: 19,
      });
    } finally {
      harness.handle.dispose();
    }
  });
});

/**
 * The recovery ledger's rebuild boundary: an accepted rebuild announcement
 * subsumes every open range entry at once, and the answer to a
 * pre-boundary request must never seat - it is indistinguishable from a
 * post-boundary slice of current state, because the host slices at answer
 * time. Rejecting it by REQUEST ID (never by content) is the only thing that
 * can tell the two apart, and the planner that re-derives the same gap under
 * a fresh id is what proves the obligation was carried rather than dropped.
 */
describe("chat session viewport hydration: the rebuild boundary subsumes in-flight ranges", () => {
  it("discards the pre-boundary answer for the old request id, but seats the replanned one", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 10, toOrdinal: 20 });
      expect(harness.rangeRequests).toHaveLength(1);
      const oldRequestId = harness.lastRangeRequestId();

      // An accepted rebuild announcement at the SAME epoch - `snapshot()`
      // always frames `indexRevision: null`, the boundary's discriminator,
      // not a new epoch. It subsumes every open range entry, and the planner
      // (never gated on the boundary) immediately re-derives the same gap
      // under a fresh id.
      harness.callbacks().onWindowedSnapshot(
        snapshot({
          rowCount: 40,
          tailFromOrdinal: 20,
          tailMessages: [userMessage("tail", 20)],
        }),
      );
      expect(harness.rangeRequests).toHaveLength(2);
      const newRequestId = harness.lastRangeRequestId();
      expect(newRequestId).not.toBe(oldRequestId);

      // The OLD request's answer lands. A pre-boundary-framed answer is
      // indistinguishable from a post-boundary slice of current state by
      // CONTENT alone, so only the id absent from the ledger says so - it
      // must not seat, whatever rows it claims to carry.
      harness.callbacks().onRange(rangeAnswering(oldRequestId, 10, 20));
      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.spans.some((span) => span.fromOrdinal === 10),
      ).toBe(false);
      // Discarding it does not mint a THIRD request: the replanned one is
      // still tracked as in flight, so the re-plan the discard triggers
      // dedupes against it.
      expect(harness.rangeRequests).toHaveLength(2);

      // The NEW (post-boundary) request's own answer seats normally.
      harness.callbacks().onRange(range(harness, 10, 20));
      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.spans.some((span) => span.fromOrdinal === 10),
      ).toBe(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps planning gaps in the delivered prefix while the rebuild's skeleton is still incomplete", () => {
    // The boundary opens a `skeleton-completion` entry to carry the subsumed
    // obligations to a guaranteed close, but the planner must NOT be gated on
    // that entry - gating it would strand the delivered prefix behind a close
    // that never comes if the stream stalls into abandonment.
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      // The rebuild announcement. Nothing is visible yet and the tail is
      // already hydrated, so it plans nothing on its own.
      harness.callbacks().onWindowedSnapshot(
        snapshot({
          rowCount: 40,
          tailFromOrdinal: 20,
          tailMessages: [userMessage("tail", 20)],
        }),
      );
      expect(harness.rangeRequests).toEqual([]);

      // A partial, non-final skeleton chunk: the rebuild has not finished.
      harness.callbacks().onSkeletonChunk(skeletonChunk(0, 10, false));
      expect(
        harness.handle.store.getState().transcriptWindow.skeletonComplete,
      ).toBe(false);

      // A gap INSIDE the delivered prefix [0, 10) is still asked for.
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 2, toOrdinal: 5 });
      expect(harness.rangeRequests).toHaveLength(1);
      expect(harness.rangeRequests[0]).toMatchObject({
        fromOrdinal: 2,
        toOrdinal: 4,
      });

      // ...and its answer SEATS while `skeletonComplete` is still false - the
      // stalled rebuild's own close condition never gated this plan.
      harness.callbacks().onRange(range(harness, 2, 5));
      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.spans.some((span) => span.fromOrdinal === 2),
      ).toBe(true);
      expect(
        harness.handle.store.getState().transcriptWindow.skeletonComplete,
      ).toBe(false);
    } finally {
      harness.handle.dispose();
    }
  });
});

/**
 * The ledger's outstanding-request cap: binding it is a SUPERSEDE-AND-REPLAN,
 * never silent trust. The evicted oldest entries are replaced by one NEW
 * wider request covering their rows; a response to an evicted id is discarded
 * exactly as any unrecorded response is, and only the wider request's own
 * accepted answer closes its entry.
 */
describe("chat session viewport hydration: the outstanding-request cap supersedes and replans", () => {
  it("replaces evicted entries with one wider request, discards their late answers, and seats the wider one", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);

      // Mint MAX_OUTSTANDING_HYDRATION_REQUESTS + 1 distinct one-row range
      // requests, one per report - each targets an ordinal nothing has
      // fetched yet, so every call plans a fresh id. The ledger keeps every
      // entry even though only the latest holds the in-flight dedup slot (see
      // `requestPlannedHydration`'s own doc: "a differently-planned request
      // does not make the earlier answer wrong, only unawaited"), so the
      // LAST report is what binds the cap.
      for (
        let ordinal = 0;
        ordinal <= MAX_OUTSTANDING_HYDRATION_REQUESTS;
        ordinal += 1
      ) {
        harness.handle.store.getState().reportVisibleTranscriptRange({
          fromOrdinal: ordinal,
          toOrdinal: ordinal + 1,
        });
        vi.advanceTimersByTime(VIEWPORT_PRESSURE_SETTLE_MS + 1);
      }

      // One ordinary request per report, plus the ONE wider replacement
      // request the cap-binding report also sent.
      const ordinaryCount = MAX_OUTSTANDING_HYDRATION_REQUESTS + 1;
      expect(harness.rangeRequests).toHaveLength(ordinaryCount + 1);

      // The two OLDEST entries (ordinals 0 and 1) are what the cap evicted.
      const evictedRequestId = harness.rangeRequests[0].requestId;
      const secondEvictedRequestId = harness.rangeRequests[1].requestId;
      const replacement = harness.rangeRequests[ordinaryCount];
      // Covers exactly the evicted entries' rows: ordinals [0, 2).
      expect(replacement).toMatchObject({ fromOrdinal: 0, toOrdinal: 1 });
      expect(replacement.requestId).not.toBe(evictedRequestId);
      expect(replacement.requestId).not.toBe(secondEvictedRequestId);

      // A response to an evicted id is discarded outright - its ledger entry
      // is gone, so nothing recorded what happened to those ordinals while it
      // was in the air.
      harness.callbacks().onRange(rangeAnswering(evictedRequestId, 0, 1));
      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.spans.some((span) => span.fromOrdinal === 0),
      ).toBe(false);
      // No new request was minted for it: the wider replacement already
      // carries the obligation, and the re-plan the discard triggers dedupes
      // against whatever currently holds the in-flight slot.
      expect(harness.rangeRequests).toHaveLength(ordinaryCount + 1);

      // The wider replacement's own answer seats normally.
      harness.callbacks().onRange(rangeAnswering(replacement.requestId, 0, 2));
      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.spans.some((span) => span.fromOrdinal === 0),
      ).toBe(true);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });
});

describe("chat session viewport hydration: resnapshot after invalidation", () => {
  it("asks once per abandoned epoch however many frames follow", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      // A `reindexed` voids the index and advances the epoch with it.
      harness.callbacks().onIndexChanged(
        indexChanged({
          epoch: 2,
          rowCount: 40,
          indexRevision: 1,
          changes: [{ type: "reindexed" }],
        }),
      );
      expect(harness.resnapshotCount()).toBe(1);

      // Invalidation is sticky until a snapshot clears it, and every windowed
      // callback ends in the same planner - so without a latch each of these
      // sends another full-snapshot request.
      harness.callbacks().onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 2,
          fromOrdinal: 0,
          entries: [skeletonEntry(0)],
          isFinal: false,
        },
      });
      harness.callbacks().onIndexChanged(
        indexChanged({
          epoch: 2,
          rowCount: 41,
          indexRevision: 2,
          changes: [{ type: "appended", entries: [skeletonEntry(40)] }],
        }),
      );

      expect(harness.resnapshotCount()).toBe(1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("re-arms once a snapshot answers", () => {
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.callbacks().onIndexChanged(
        indexChanged({
          epoch: 2,
          rowCount: 40,
          indexRevision: 1,
          changes: [{ type: "reindexed" }],
        }),
      );
      expect(harness.resnapshotCount()).toBe(1);

      hydrateTail(harness);
      harness.callbacks().onIndexChanged(
        indexChanged({
          epoch: 3,
          rowCount: 40,
          indexRevision: 1,
          changes: [{ type: "reindexed" }],
        }),
      );

      // A latch that outlived the snapshot would strand the session on a void
      // index with no way left to ask for a good one.
      expect(harness.resnapshotCount()).toBe(2);
    } finally {
      harness.handle.dispose();
    }
  });

  it("a refused same-epoch straggler snapshot does not fire the authority boundary", () => {
    // The boundary (`clearInFlightHydration` + `recovery.authorityBoundary` +
    // `imageWitnesses.invalidateAll()`) used to be gated only on the FRAME's
    // own claim (`indexRevision === null || rebased || window.invalidated`),
    // never on whether the fold actually ACCEPTED the frame. A same-epoch
    // straggler - a concrete `indexRevision` BEHIND what this client already
    // holds - is refused by `applyWindowedSnapshot` outright
    // (`classifySnapshotRevision` returns "straggler", and the fold returns
    // its input window BY IDENTITY). But with that window still `invalidated`
    // from the void below, the old ungated check read `window.invalidated` as
    // true and fired the boundary anyway - closing the open resnapshot dedup
    // entry for a frame that moved nothing. The very next planned-hydration
    // pass (this handler's own trailing `requestPlannedHydration()`, or any
    // later replan) then found the entry gone and sent a redundant
    // `requestResnapshot` - one per straggler.
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.callbacks().onIndexChanged(
        indexChanged({
          epoch: 2,
          rowCount: 40,
          indexRevision: 1,
          changes: [{ type: "reindexed" }],
        }),
      );
      expect(harness.resnapshotCount()).toBe(1);

      // A void arms `indexRevisionRebuilding` for one frame's exemption from
      // the revision-direction rules (the counter behind the NEXT frame may
      // not be the counter this window holds). An ordinary follow-up delta
      // spends that exemption and advances the held revision to 2, without
      // touching `invalidated` - exactly "asks once per abandoned epoch"
      // above's second frame - so the straggler below is judged against a
      // revision the direction rules actually compare.
      harness.callbacks().onIndexChanged(
        indexChanged({
          epoch: 2,
          rowCount: 41,
          indexRevision: 2,
          changes: [{ type: "appended", entries: [skeletonEntry(40)] }],
        }),
      );
      expect(harness.resnapshotCount()).toBe(1);

      // Same epoch (2), with a concrete `indexRevision` (1) BEHIND the 2 this
      // client now holds - a straggler, refused whole.
      const bootstrap = snapshot({
        rowCount: 41,
        tailFromOrdinal: 20,
        tailMessages: [userMessage("tail-late", 20)],
      });
      harness.callbacks().onWindowedSnapshot({
        ...bootstrap,
        snapshot: {
          ...bootstrap.snapshot,
          transcriptEpoch: 2,
          indexRevision: 1,
        },
      });
      // The refused frame's own trailing replan must not have fired the
      // boundary and re-sent.
      expect(harness.resnapshotCount()).toBe(1);

      // A later, independent replan must still find the SAME open entry - not
      // a fresh one a wrongly-fired boundary would have permitted.
      harness.handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 5, toOrdinal: 10 });
      expect(harness.resnapshotCount()).toBe(1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps a newer codexGoal across a refused same-epoch straggler snapshot while applying accepted snapshots including null", () => {
    const olderGoal: CodexGoal = {
      objective: "Initial goal",
      status: "active",
      tokenBudget: 50_000,
      tokensUsed: 500,
      timeUsedSeconds: 10,
      updatedAt: 1_766_000_000,
    };
    const newerGoal: CodexGoal = {
      ...olderGoal,
      objective: "Newer goal from change frame",
      status: "paused",
      updatedAt: 1_766_000_100,
    };
    const acceptedGoal: CodexGoal = {
      ...newerGoal,
      objective: "Accepted revision 3 goal",
      status: "complete",
      updatedAt: 1_766_000_200,
    };
    const harness = createViewportHarness();
    try {
      hydrateTail(harness);
      harness.callbacks().onIndexChanged(
        indexChanged({
          epoch: 2,
          rowCount: 40,
          indexRevision: 1,
          changes: [{ type: "reindexed" }],
        }),
      );
      harness.callbacks().onIndexChanged(
        indexChanged({
          epoch: 2,
          rowCount: 41,
          indexRevision: 2,
          changes: [{ type: "appended", entries: [skeletonEntry(40)] }],
        }),
      );

      const base = snapshot({
        rowCount: 41,
        tailFromOrdinal: 20,
        tailMessages: [userMessage("tail-goal", 20)],
      });
      const goalSnapshot = (
        indexRevision: number,
        codexGoal: CodexGoal | null,
      ) => ({
        ...base,
        snapshot: {
          ...base.snapshot,
          transcriptEpoch: 2,
          indexRevision,
          codexGoal,
        },
      });

      harness.callbacks().onWindowedSnapshot(goalSnapshot(2, olderGoal));
      expect(harness.handle.store.getState().codexGoal).toEqual(olderGoal);

      harness.callbacks().onCodexGoalChanged({
        kind: "codexGoalChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        codexGoal: newerGoal,
      });
      expect(harness.handle.store.getState().codexGoal).toEqual(newerGoal);

      harness.callbacks().onWindowedSnapshot(goalSnapshot(1, olderGoal));
      expect(harness.handle.store.getState().codexGoal).toEqual(newerGoal);

      harness.callbacks().onWindowedSnapshot(goalSnapshot(1, null));
      expect(harness.handle.store.getState().codexGoal).toEqual(newerGoal);

      harness.callbacks().onWindowedSnapshot(goalSnapshot(3, acceptedGoal));
      expect(harness.handle.store.getState().codexGoal).toEqual(acceptedGoal);

      harness.callbacks().onWindowedSnapshot(goalSnapshot(4, null));
      expect(harness.handle.store.getState().codexGoal).toBeNull();
    } finally {
      harness.handle.dispose();
    }
  });

  // The control half - an ACCEPTED rebuild announcement (same epoch,
  // `indexRevision: null`) DOES close the entry, so a later void sends a
  // fresh `requestResnapshot` - is already pinned above by "re-arms once a
  // snapshot answers".
});

type RangeAnswer = Parameters<ChatStreamCallbacks["onRange"]>[0];

/** `answer` with its omission of the old turn naming `tag`. */
function retaggedOmission(answer: RangeAnswer, tag: string): RangeAnswer {
  const omitted = answer.range.omitted ?? [];
  if (!omitted.some(({ id }) => id === "old-turn"))
    throw new Error("Expected the answer to omit the old turn");
  return {
    ...answer,
    range: {
      ...answer.range,
      omitted: omitted.map((entry) =>
        entry.id === "old-turn" ? { ...entry, tag } : entry,
      ),
    },
  };
}

/** `answer` as a host below 1.60 sends it: no tags, nothing left out. */
function belowHeldLine(answer: RangeAnswer): RangeAnswer {
  const { recordTags: _tags, omitted: _omitted, ...range } = answer.range;
  return { ...answer, range };
}

describe("chat session viewport hydration: a read made while the client holds an unchanged settled turn omits its body", () => {
  it("asks again without the body when an index change discards the answer in flight", () => {
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const harness = createViewportHarnessOn(HELD_LINE);
    try {
      const first = openAtSavedRow(harness, host);
      reindexTo(harness, host, 2);
      // Encoded before the void and delivered after it: discarded as stale.
      const deliveries = [deliverHeld(harness, host, first)];
      expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();

      rebuildAt(harness, host, 2, OLD_TURN_ROWS.fromOrdinal);
      answerOldTurnAsks(harness, host, deliveries);

      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
      expect(deliveries.length).toBeGreaterThan(1);
      expect(deliveries.filter(({ carried }) => carried)).toEqual([
        deliveries[0],
      ]);
      for (const later of deliveries.slice(1))
        expect(later).toMatchObject({ omitted: true });
    } finally {
      harness.handle.dispose();
    }
  });

  it.each([
    { cut: "at the turn's edge", split: OLD_TURN_ROWS.fromOrdinal },
    { cut: "right after the saved row", split: SAVED_ROW + 1 },
  ])(
    "asks again without the body after a seat, a `reindexed` and a rebuild cut $cut",
    ({ split }) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const harness = createViewportHarnessOn(HELD_LINE);
      try {
        const deliveries = [
          deliverHeld(harness, host, openAtSavedRow(harness, host)),
        ];
        expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));

        reindexTo(harness, host, 2);
        rebuildAt(harness, host, 2, split);
        answerOldTurnAsks(harness, host, deliveries);

        expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
        expect(deliveries.length).toBeGreaterThan(1);
        expect(deliveries.filter(({ carried }) => carried)).toEqual([
          deliveries[0],
        ]);
        for (const later of deliveries.slice(1))
          expect(later).toMatchObject({ omitted: true });
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it.each(["slice", "image"] as const)(
    "downloads the turn once more when it really changed (%s), then omits the new copy",
    (edit) => {
      const before = hostTranscript("none", OVER_ONE_FRAME);
      const after = hostTranscript(edit, OVER_ONE_FRAME);
      const harness = createViewportHarnessOn(HELD_LINE);
      try {
        const deliveries = [
          deliverHeld(harness, before, openAtSavedRow(harness, before)),
        ];
        reindexTo(harness, after, 2);
        rebuildAt(harness, after, 2, OLD_TURN_ROWS.fromOrdinal);
        answerOldTurnAsks(harness, after, deliveries);

        const oldTag = hostTag(oldTurnOf(before));
        const newTag = hostTag(oldTurnOf(after));
        // The asks already out when the changed copy landed declared the old
        // one and got the turn whole; every later one declared the new copy.
        const asks = deliveries.slice(1);
        const outstanding = asks.filter(
          ({ declaredTag }) => declaredTag === oldTag,
        );
        expect(outstanding.length).toBeGreaterThan(0);
        for (const ask of outstanding)
          expect(ask).toMatchObject({ carried: true });
        const later = asks.slice(outstanding.length);
        expect(later.length).toBeGreaterThan(0);
        for (const ask of later)
          expect(ask).toMatchObject({ declaredTag: newTag, omitted: true });
        expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(after));

        reindexTo(harness, after, 3);
        rebuildAt(harness, after, 3, OLD_TURN_ROWS.fromOrdinal);
        const settled = deliveries.length;
        answerOldTurnAsks(harness, after, deliveries);
        expect(deliveries.length).toBeGreaterThan(settled);
        for (const ask of deliveries.slice(settled))
          expect(ask).toMatchObject({ declaredTag: newTag, omitted: true });
        expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(after));
      } finally {
        harness.handle.dispose();
      }
    },
  );

  it("keeps the turn's body when only a steer between its slices changed", () => {
    const before = hostTranscript("none", OVER_ONE_FRAME);
    const after = hostTranscript("steer", OVER_ONE_FRAME);
    const harness = createViewportHarnessOn(HELD_LINE);
    try {
      const deliveries = [
        deliverHeld(harness, before, openAtSavedRow(harness, before)),
      ];
      reindexTo(harness, after, 2);
      rebuildAt(harness, after, 2, OLD_TURN_ROWS.fromOrdinal);
      answerOldTurnAsks(harness, after, deliveries);
      for (const ordinal of [12, 13, 14])
        harness.handle.store.getState().reportVisibleTranscriptRange({
          fromOrdinal: ordinal,
          toOrdinal: ordinal + 1,
        });
      answerOldTurnAsks(harness, after, deliveries);

      expect(deliveries.filter(({ carried }) => carried)).toEqual([
        deliveries[0],
      ]);
      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.records.messages.get("s-2")?.record,
      ).toEqual(after.lookup.messagesById.get("s-2"));
    } finally {
      harness.handle.dispose();
    }
  });

  it("declares the turn for a steer row inside a run of steers", () => {
    const host = hostTranscript("steer-run", OVER_ONE_FRAME);
    expect(host.rows.map((row) => row.source.kind).slice(11, 16)).toEqual([
      "assistant-slice",
      "steer",
      "steer",
      "steer",
      "assistant-slice",
    ]);
    const harness = createViewportHarnessOn(HELD_LINE);
    try {
      const deliveries = [
        deliverHeld(harness, host, openAtSavedRow(harness, host)),
      ];
      reindexTo(harness, host, 2);
      // The saved row is the middle steer; the index names nothing after it
      // yet, so only the steers before it lead to the turn.
      rebuildAt(harness, host, 2, SAVED_ROW + 1);
      answerOldTurnAsks(harness, host, deliveries);

      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
      expect(deliveries.length).toBeGreaterThan(1);
      expect(deliveries.filter(({ carried }) => carried)).toEqual([
        deliveries[0],
      ]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("asks for the siblings of a 20 MB turn without its body", () => {
    const host = hostTranscript("none", TWENTY_MB);
    const harness = createViewportHarnessOn(HELD_LINE);
    try {
      const deliveries = [
        deliverHeld(harness, host, openAtSavedRow(harness, host)),
      ];
      answerOldTurnAsks(harness, host, deliveries);
      reindexTo(harness, host, 2);
      rebuildAt(harness, host, 2, SAVED_ROW + 1);
      answerOldTurnAsks(harness, host, deliveries);

      for (const ordinal of [12, 13, 14, 15])
        expect(seatedOldTurn(harness, ordinal)).toEqual(oldTurnOf(host));
      expect(deliveries.length).toBeGreaterThan(1);
      expect(deliveries.filter(({ carried }) => carried)).toEqual([
        deliveries[0],
      ]);
      for (const later of deliveries.slice(1))
        expect(later).toMatchObject({ omitted: true });
    } finally {
      harness.handle.dispose();
    }
  });

  it("asks again without the body when a Find read's answer is discarded by a rebuild", () => {
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const harness = createViewportHarnessOn(HELD_LINE);
    try {
      harness.callbacks().onWindowedSnapshot(hostSnapshot(host, 1));
      harness.callbacks().onSkeletonChunk(
        hostSkeleton(host, 1, {
          fromOrdinal: 0,
          toOrdinal: host.rows.length,
        }),
      );
      harness
        .callbacks()
        .onIndexChanged(
          streamingEcho(host, { indexRevision: 1, rowCount: host.rows.length }),
        );
      harness.handle.store.getState().requestFindReadOrdinal(SAVED_ROW);
      const [first] = oldTurnRequests(harness);
      expect(first).toMatchObject({ fromOrdinal: SAVED_ROW });

      reindexTo(harness, host, 2);
      const deliveries = [deliverHeld(harness, host, first)];
      rebuildAt(harness, host, 2, SAVED_ROW + 1);
      answerOldTurnAsks(harness, host, deliveries);

      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
      expect(deliveries.length).toBeGreaterThan(1);
      expect(deliveries.filter(({ carried }) => carried)).toEqual([
        deliveries[0],
      ]);
      for (const later of deliveries.slice(1))
        expect(later).toMatchObject({ omitted: true });
    } finally {
      harness.handle.dispose();
    }
  });

  it("declares every record of a 20 MB turn the window held before a void", () => {
    const host = hostTranscript("none", TWENTY_MB);
    const harness = createViewportHarnessOn(HELD_LINE);
    try {
      const deliveries = [
        deliverHeld(harness, host, openAtSavedRow(harness, host)),
      ];
      reindexTo(harness, host, 2);
      rebuildAt(harness, host, 2, OLD_TURN_ROWS.fromOrdinal);
      const answered = new Set(deliveries.map(({ requestId }) => requestId));
      const reask = oldTurnRequests(harness).find(
        ({ requestId }) => !answered.has(requestId),
      );
      if (reask === undefined) throw new Error("Expected a re-ask");
      const turnRecords = ["old-turn", "s-1", "s-2", "s-3"];
      expect((reask.held ?? []).map(({ id }) => id)).toEqual(
        expect.arrayContaining(turnRecords),
      );
      deliveries.push(deliverHeld(harness, host, reask));
      answerOldTurnAsks(harness, host, deliveries);

      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
      expect(deliveries.filter(({ carried }) => carried)).toEqual([
        deliveries[0],
      ]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("drops an answer that omits a record its read did not declare, and asks again only when that read's deadline passes", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const harness = createViewportHarnessOn(HELD_LINE);
    try {
      const first = openAtSavedRow(harness, host);
      expect(first).not.toHaveProperty("held");
      const whole = hostHeldAnswer(host, first);
      const { messages } = whole.range;
      const { "old-turn": _tag, ...messageTags } =
        whole.range.recordTags?.messages ?? {};
      const asked = harness.requests().length;
      harness.deliverRange({
        ...whole,
        range: {
          ...whole.range,
          messages: messages.filter(
            ({ messageId }) => messageId !== "old-turn",
          ),
          recordTags: {
            messages: messageTags,
            events: { ...whole.range.recordTags?.events },
          },
          omitted: [
            {
              kind: "message",
              id: "old-turn",
              tag: hostTag(oldTurnOf(host)),
              index: messages.findIndex(
                ({ messageId }) => messageId === "old-turn",
              ),
            },
          ],
        },
      });
      expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();
      expect(harness.requests()).toHaveLength(asked);
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS - 1);
      expect(harness.requests()).toHaveLength(asked);

      vi.advanceTimersByTime(2);
      const asks = harness.requests().slice(asked);
      expect(asks).toHaveLength(1);
      expect(asks[0]).not.toHaveProperty("held");
      deliverHeld(harness, host, asks[0]);
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("drops an answer with an omission below 1.60 each time it comes, and asks again only when the read's deadline passes", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const harness = createViewportHarness();
    try {
      const read = openAtSavedRow(harness, host);
      const whole = belowHeldLine(hostHeldAnswer(host, read));
      const [first, ...rest] = whole.range.messages;
      const bad: RangeAnswer = {
        ...whole,
        range: {
          ...whole.range,
          messages: rest,
          omitted: [
            { kind: "message", id: first.messageId, tag: "unknown", index: 0 },
          ],
        },
      };
      const asked = harness.requests().length;
      harness.deliverRange(bad);
      harness.deliverRange(bad);
      expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();
      expect(harness.requests()).toHaveLength(asked);
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS - 1);
      expect(harness.requests()).toHaveLength(asked);

      vi.advanceTimersByTime(2);
      const asks = harness.requests().slice(asked);
      expect(asks).toHaveLength(1);
      harness.deliverRange(belowHeldLine(hostHeldAnswer(host, asks[0])));
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it.each([
    {
      rule: "also serves it whole",
      forge: (answer: RangeAnswer, host: HostTranscript): RangeAnswer => ({
        ...answer,
        range: {
          ...answer.range,
          messages: [...answer.range.messages, oldTurnOf(host)],
        },
      }),
    },
    {
      rule: "also tags it whole",
      forge: (answer: RangeAnswer): RangeAnswer => ({
        ...answer,
        range: {
          ...answer.range,
          recordTags: {
            messages: {
              ...answer.range.recordTags?.messages,
              "old-turn": "forged",
            },
            events: { ...answer.range.recordTags?.events },
          },
        },
      }),
    },
    {
      rule: "names a tag other than the declared one",
      forge: (answer: RangeAnswer): RangeAnswer =>
        retaggedOmission(answer, "unknown"),
    },
    {
      rule: "places it past the complete array",
      forge: (answer: RangeAnswer): RangeAnswer => ({
        ...answer,
        range: {
          ...answer.range,
          omitted: (answer.range.omitted ?? []).map((entry) =>
            entry.id === "old-turn"
              ? { ...entry, index: answer.range.messages.length + 1 }
              : entry,
          ),
        },
      }),
    },
  ])(
    "drops an answer that omits the turn and $rule, seats nothing, and asks again declaring nothing when the read's deadline passes",
    ({ forge }) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const harness = createViewportHarnessOn(HELD_LINE);
      try {
        deliverHeld(harness, host, openAtSavedRow(harness, host));
        reindexTo(harness, host, 2);
        rebuildAt(harness, host, 2, OLD_TURN_ROWS.fromOrdinal);
        const read = harness.requests().at(-1);
        if (read === undefined) throw new Error("Expected a declared read");
        const answer = hostHeldAnswer(host, read);
        expect(answer.range.omitted?.map(({ id }) => id)).toContain("old-turn");
        const asked = harness.requests().length;
        harness.deliverRange(forge(answer, host));
        expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();
        vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS - 1);
        expect(harness.requests()).toHaveLength(asked);

        vi.advanceTimersByTime(2);
        const asks = harness.requests().slice(asked);
        expect(asks).toHaveLength(1);
        expect(asks[0]).not.toHaveProperty("held");
        expect(deliverHeld(harness, host, asks[0])).toMatchObject({
          carried: true,
        });
        expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    },
  );

  it("declares again after a reconnect that lost the connection, never after a resume that held it", () => {
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const harness = createViewportHarnessOn(HELD_LINE);
    const declaringAsks = (epoch: number): readonly boolean[] => {
      const asked = harness.requests().length;
      reindexTo(harness, host, epoch);
      rebuildAt(harness, host, epoch, OLD_TURN_ROWS.fromOrdinal);
      return harness
        .requests()
        .slice(asked)
        .map(({ held }) => (held ?? []).some(({ id }) => id === "old-turn"));
    };
    try {
      deliverHeld(harness, host, openAtSavedRow(harness, host));
      expect(declaringAsks(2)).toContain(true);
      const read = harness.requests().at(-1);
      if (read === undefined) throw new Error("Expected a declared read");
      harness.deliverRange(
        retaggedOmission(hostHeldAnswer(host, read), "unknown"),
      );

      const status = harness.callbacks().onConnectionStatus;
      status("reconnecting", null, null, "held");
      status("open", null, null, "held");
      const resumed = declaringAsks(3);
      expect(resumed.length).toBeGreaterThan(0);
      expect(resumed).not.toContain(true);

      status("reconnecting", null, null, null);
      status("open", null, null, null);
      expect(declaringAsks(4)).toContain(true);
    } finally {
      harness.handle.dispose();
    }
  });

  it("charges a copy only an evicted request declared until its late answer arrives", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const before = hostTranscript("none", OVER_ONE_FRAME);
    const after = hostTranscript("slice", OVER_ONE_FRAME);
    const harness = createViewportHarnessOn(HELD_LINE);
    const { chatWindows } = getProcessMemoryRuntime();
    try {
      const deliveries = [
        deliverHeld(harness, before, openAtSavedRow(harness, before)),
      ];
      reindexTo(harness, before, 2);
      rebuildAt(harness, before, 2, OLD_TURN_ROWS.fromOrdinal);
      const [kept] = oldTurnRequests(harness).slice(1);
      const oldTag = hostTag(oldTurnOf(before));
      expect(kept.held).toContainEqual({
        kind: "message",
        id: "old-turn",
        tag: oldTag,
      });
      // `kept` stays unanswered: `answerOldTurnAsks` skips what this names.
      deliveries.push({
        requestId: kept.requestId,
        declaredTag: oldTag,
        carried: false,
        omitted: false,
      });
      harness.deliverIndexChanged(
        indexChanged({
          epoch: 2,
          rowCount: after.rows.length,
          indexRevision: 3,
          changes: [
            {
              type: "updated",
              entries: after.entries
                .slice(OLD_TURN_ROWS.fromOrdinal, OLD_TURN_ROWS.toOrdinal)
                .map((entry, at) => ({
                  ordinal: OLD_TURN_ROWS.fromOrdinal + at,
                  entry,
                })),
            },
          ],
        }),
      );
      const beforeReplacement = chatWindows.rawOwnedStateBytes();
      answerOldTurnAsks(harness, after, deliveries);
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(after));
      // The replacement now also retains its page metadata. Compare with
      // that same page after the late answer releases the old copy.
      const pinned = chatWindows.rawOwnedStateBytes();
      expect(pinned - beforeReplacement).toBeGreaterThanOrEqual(
        recordByteLength(oldTurnOf(before)),
      );

      // Reads nobody answers, until the ledger's cap evicts `kept`.
      for (
        let ordinal = 0;
        ordinal < MAX_OUTSTANDING_HYDRATION_REQUESTS;
        ordinal += 1
      ) {
        harness.handle.store.getState().reportVisibleTranscriptRange({
          fromOrdinal: ordinal,
          toOrdinal: ordinal + 1,
        });
        vi.advanceTimersByTime(VIEWPORT_PRESSURE_SETTLE_MS + 1);
      }
      const wider = harness.requests().at(-1);
      expect(wider?.fromOrdinal).toBeLessThanOrEqual(SAVED_ROW);
      expect(wider?.held).toContainEqual({
        kind: "message",
        id: "old-turn",
        tag: hostTag(oldTurnOf(after)),
      });
      expect(chatWindows.rawOwnedStateBytes()).toBe(pinned);
      harness.deliverRange(hostHeldAnswer(before, kept));
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(after));
      expect(pinned - chatWindows.rawOwnedStateBytes()).toBe(
        recordByteLength(oldTurnOf(before)),
      );
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("downloads the turn whole once while more asks than the ledger holds each declare it", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const harness = createViewportHarnessOn(HELD_LINE);
    try {
      const deliveries = [
        deliverHeld(harness, host, openAtSavedRow(harness, host)),
      ];
      reindexTo(harness, host, 2);
      rebuildAt(harness, host, 2, OLD_TURN_ROWS.fromOrdinal);
      for (
        let revision = 3;
        revision <= 3 + MAX_OUTSTANDING_HYDRATION_REQUESTS;
        revision += 1
      ) {
        vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 1);
        harness.deliverIndexChanged({
          ...streamingEcho(host, {
            indexRevision: revision,
            rowCount: host.rows.length,
          }),
          epoch: 2,
        });
      }
      const answered = new Set(deliveries.map(({ requestId }) => requestId));
      const concurrent = oldTurnRequests(harness).filter(
        ({ requestId }) => !answered.has(requestId),
      );
      expect(concurrent.length).toBeGreaterThan(
        MAX_OUTSTANDING_HYDRATION_REQUESTS,
      );
      for (const ask of concurrent) {
        expect((ask.held ?? []).map(({ id }) => id)).toContain("old-turn");
        const asked = harness.requests().length;
        deliveries.push(deliverHeld(harness, host, ask));
        // An answer taken as malformed would stop the connection declaring.
        for (const next of harness.requests().slice(asked))
          expect((next.held ?? []).map(({ id }) => id)).toContain("old-turn");
      }
      answerOldTurnAsks(harness, host, deliveries);
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));

      // A fresh read of the unchanged turn still declares it.
      const late = deliveries.length;
      reindexTo(harness, host, 3);
      rebuildAt(harness, host, 3, OLD_TURN_ROWS.fromOrdinal);
      answerOldTurnAsks(harness, host, deliveries);
      const fresh = deliveries.slice(late);
      expect(fresh.length).toBeGreaterThan(0);
      for (const read of fresh)
        expect(read).toMatchObject({
          declaredTag: hostTag(oldTurnOf(host)),
          carried: false,
          omitted: true,
        });

      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
      expect(deliveries.filter(({ carried }) => carried)).toEqual([
        deliveries[0],
      ]);
    } finally {
      harness.handle.dispose();
      vi.useRealTimers();
    }
  });

  it("charges the cache's copy at once when an interview answer rewrites the shared turn", () => {
    const host = hostTranscript("interview", OVER_ONE_FRAME);
    const harness = createViewportHarnessOn(HELD_LINE);
    try {
      deliverHeld(harness, host, openAtSavedRow(harness, host));
      const seated = oldTurnOf(host);
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(seated);
      const { chatWindows } = getProcessMemoryRuntime();
      const before = chatWindows.rawOwnedStateBytes();

      harness.callbacks().onInterviewAnswered({
        kind: "interviewAnswered",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        blockId: PENDING_QUESTION,
        resolvedAt: 100,
        settlementId: "settled-question",
        settlementSource: "gui",
        delivery: null,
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

      const answered = harness.handle.store
        .getState()
        .transcriptWindow.records.messages.get("old-turn")?.record;
      expect(answered).not.toBe(seated);
      expect(
        answered?.role === "assistant" ? answered.blocks : [],
      ).toContainEqual(
        expect.objectContaining({
          blockId: PENDING_QUESTION,
          answers: [expect.objectContaining({ values: ["PostgreSQL"] })],
        }),
      );
      expect(chatWindows.rawOwnedStateBytes() - before).toBeGreaterThanOrEqual(
        OVER_ONE_FRAME,
      );
    } finally {
      harness.handle.dispose();
    }
  });

  describe("a passive follow-body proof read of a turn only the cache holds", () => {
    const FENCED_ROW = SAVED_ROW;

    /**
     * Seat the turn, leave it, and fence its row as a passive follow reader
     * would: the cache holds the turn and the window does not. Returns the
     * first proof read, which declares the turn.
     */
    function fenceLeftTurn(
      harness: ViewportHarness,
      host: HostTranscript,
      deliveries: OldTurnDelivery[],
    ): ChatLoadRangeRequest {
      const { store } = harness.handle;
      harness.deliverSnapshot(hostSnapshot(host, 1));
      harness.deliverSkeleton(
        hostSkeleton(host, 1, {
          fromOrdinal: 0,
          toOrdinal: host.rows.length,
        }),
      );
      const release = store.getState().holdTranscriptOrdinal(SAVED_ROW);
      store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 12, toOrdinal: 16 });
      harness.deliverIndexChanged(
        streamingEcho(host, { indexRevision: 1, rowCount: host.rows.length }),
      );
      deliveries.push(deliverHeld(harness, host, oldTurnRequests(harness)[0]));
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));

      release();
      store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 2 });
      reindexTo(harness, host, 2);
      rebuildAt(harness, host, 2, OLD_TURN_ROWS.fromOrdinal);
      const answered = new Set(deliveries.map(({ requestId }) => requestId));
      for (const read of harness.requests())
        if (!answered.has(read.requestId))
          deliveries.push(deliverHeld(harness, host, read));
      expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();

      const { transcriptWindow } = store.getState();
      store.setState({
        transcriptWindow: {
          ...transcriptWindow,
          passiveFollowBodyFences: new Map([
            [FENCED_ROW, host.entries[FENCED_ROW].rowId],
          ]),
        },
      });
      const asked = harness.requests().length;
      store.getState().requestPassiveFollowBodyProof(FENCED_ROW, "reader");
      expect(harness.requests()).toHaveLength(asked + 1);
      const first = harness.requests().at(-1);
      if (first === undefined) throw new Error("Expected a proof read");
      expect(first).toMatchObject({
        fromOrdinal: FENCED_ROW,
        toOrdinal: FENCED_ROW,
      });
      expect((first.held ?? []).map(({ id }) => id)).toContain("old-turn");
      return first;
    }

    /** As {@link fenceLeftTurn}, losing the first read; returns it and its replacement. */
    function loseFirstProofRead(
      harness: ViewportHarness,
      host: HostTranscript,
      deliveries: OldTurnDelivery[],
    ): {
      readonly first: ChatLoadRangeRequest;
      readonly replacement: ChatLoadRangeRequest;
    } {
      const first = fenceLeftTurn(harness, host, deliveries);
      vi.advanceTimersByTime(2 * HYDRATION_REQUEST_TIMEOUT_MS + 1);
      const replacement = harness.requests().at(-1);
      if (replacement === undefined || replacement === first)
        throw new Error("Expected a replacement proof read");
      expect((replacement.held ?? []).map(({ id }) => id)).toContain(
        "old-turn",
      );
      return { first, replacement };
    }

    function fenceAt(harness: ViewportHarness): string | undefined {
      return harness.handle.store
        .getState()
        .transcriptWindow.passiveFollowBodyFences.get(FENCED_ROW);
    }

    it("restores the turn from the lost first read's omission when it lands after the replacement went out", () => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const harness = createViewportHarnessOn(HELD_LINE);
      try {
        const deliveries: OldTurnDelivery[] = [];
        const { first } = loseFirstProofRead(harness, host, deliveries);
        const asked = harness.requests().length;
        deliveries.push(deliverHeld(harness, host, first));

        expect(deliveries.at(-1)).toMatchObject({ omitted: true });
        expect(seatedOldTurn(harness, FENCED_ROW)).toEqual(oldTurnOf(host));
        expect(fenceAt(harness)).toBeUndefined();
        expect(harness.requests()).toHaveLength(asked);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    });

    it("restores the turn from the last read's omission when it lands past that read's deadline", () => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const harness = createViewportHarnessOn(HELD_LINE);
      try {
        const deliveries: OldTurnDelivery[] = [];
        const { replacement } = loseFirstProofRead(harness, host, deliveries);
        expect(fenceAt(harness)).toBeDefined();

        vi.advanceTimersByTime(31_000);
        deliveries.push(deliverHeld(harness, host, replacement));

        expect(deliveries.at(-1)).toMatchObject({ omitted: true });
        expect(seatedOldTurn(harness, FENCED_ROW)).toEqual(oldTurnOf(host));
        expect(fenceAt(harness)).toBeUndefined();
        expect(deliveries.filter(({ carried }) => carried)).toEqual([
          deliveries[0],
        ]);
      } finally {
        harness.handle.dispose();
        vi.useRealTimers();
      }
    });
  });

  it("charges the cache's now-unshared copy when an image resolution rewrites the seated turn under the window's limit", () => {
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const harness = createViewportHarnessOn(HELD_LINE);
    try {
      deliverHeld(harness, host, openAtSavedRow(harness, host));
      const seated = oldTurnOf(host);
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(seated);
      const { chatWindows } = getProcessMemoryRuntime();
      const before = chatWindows.rawOwnedStateBytes();

      harness.callbacks().onBlockDelta(
        createImageResolutionUpdatedFrame({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "image_resolution.updated",
            blockId: "head",
            messageId: "old-turn",
            timestamp: 100,
            turnId: OLD_TURN,
            entry: {
              source: "figure.png",
              canonicalSource: "figure.png",
              state: "resolved",
              attachmentHash: "b".repeat(64),
              mediaType: "image/png",
              width: 10,
              height: 10,
            },
          },
        }),
      );

      const { transcriptWindow } = harness.handle.store.getState();
      const resolved =
        transcriptWindow.records.messages.get("old-turn")?.record;
      expect(resolved).not.toBe(seated);
      expect(
        resolved?.role === "assistant" ? resolved.imageResolutions : [],
      ).toContainEqual(
        expect.objectContaining({
          state: "resolved",
          attachmentHash: "b".repeat(64),
        }),
      );
      expect(transcriptWindow.hydratedBytes).toBeLessThan(
        TRANSCRIPT_WINDOW_MAX_BYTES,
      );
      expect(chatWindows.rawOwnedStateBytes() - before).toBeGreaterThanOrEqual(
        OVER_ONE_FRAME,
      );
    } finally {
      harness.handle.dispose();
    }
  });

  it("declares a steer served whole next to the restored turn when a later ask reaches the turn", () => {
    const before = hostTranscript("none", OVER_ONE_FRAME);
    const after = hostTranscript("steer", OVER_ONE_FRAME);
    const harness = createViewportHarnessOn(HELD_LINE);
    try {
      const deliveries = [
        deliverHeld(harness, before, openAtSavedRow(harness, before)),
      ];
      reindexTo(harness, after, 2);
      rebuildAt(harness, after, 2, OLD_TURN_ROWS.fromOrdinal);
      answerOldTurnAsks(harness, after, deliveries);
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(after));

      const settled = harness.requests().length;
      reindexTo(harness, after, 3);
      rebuildAt(harness, after, 3, OLD_TURN_ROWS.fromOrdinal);
      const asks = harness.requests().slice(settled);
      expect(asks.length).toBeGreaterThan(0);
      const changedSteer = after.lookup.messagesById.get("s-2");
      if (changedSteer === undefined) throw new Error("Expected the steer");
      for (const ask of asks)
        expect(ask.held).toEqual(
          expect.arrayContaining([
            { kind: "message", id: "s-2", tag: hostTag(changedSteer) },
            expect.objectContaining({ kind: "message", id: "old-turn" }),
          ]),
        );
      answerOldTurnAsks(harness, after, deliveries);
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(after));
      expect(
        harness.handle.store
          .getState()
          .transcriptWindow.records.messages.get("s-2")?.record,
      ).toEqual(changedSteer);
      expect(deliveries.filter(({ carried }) => carried)).toEqual([
        deliveries[0],
      ]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("declares nothing below 1.60", () => {
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const harness = createViewportHarness();
    try {
      harness
        .callbacks()
        .onRange(
          belowHeldLine(hostHeldAnswer(host, openAtSavedRow(harness, host))),
        );
      reindexTo(harness, host, 2);
      rebuildAt(harness, host, 2, OLD_TURN_ROWS.fromOrdinal);
      expect(oldTurnRequests(harness).length).toBeGreaterThan(1);
      expect(
        harness.rangeRequests.filter(({ held }) => held !== undefined),
      ).toEqual([]);
    } finally {
      harness.handle.dispose();
    }
  });
});
