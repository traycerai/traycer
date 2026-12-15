import { describe, expect, it, vi } from "vitest";
import type {
  OpenChatEvent,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  chunkRowSkeleton,
  openChatTranscriptWindowSchema,
  SKELETON_CHUNK_MAX_BYTES,
  type OpenChatRangeResponse,
  type OpenChatTranscriptWindow,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptRange,
  sliceTranscriptTail,
  TRANSCRIPT_RANGE_MAX_BYTES,
  TRANSCRIPT_TAIL_MAX_BYTES,
  type TranscriptRangeSlice,
  type TranscriptRecordLookup,
  type TranscriptTailSlice,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import {
  assistantRowId,
  projectTranscriptRows,
  setupCardRowId,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";
import { partitionSetupCardWindows } from "@traycer/protocol/persistence/chat-transcript/setup-card-windows";
import {
  buildSetupCardRows,
  setupCardWindowsWithOwnedEvents,
} from "@/stores/chats/setup-card-rows";
import {
  transcriptListRows,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import {
  transcriptReadyStretches,
  type TranscriptReadyView,
} from "@/stores/chats/transcript-ready-rows";
import { createRecoveryLedger } from "@/stores/chats/recovery-ledger";
import {
  applyIndexChange,
  applyRangeResponse,
  applySkeletonChunk,
  applyWindowedSnapshot,
  appendLiveRecords,
  emptyTranscriptWindow,
  evictTranscriptWindowToBudget,
  hydratedRecords,
  planPassiveFollowBodyRefresh,
  planTranscriptHydration,
  recordSharingOrdinals,
  restreamBodyObservations,
  spanEvents,
  spanMessages,
  transcriptHydrationGaps,
  withholdUnavailableProofForTurn,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  currentFollowIndexGapCanBeOmitted,
  currentFollowOmittedOrdinals,
  currentWindowCanProveRow,
  currentWindowCanProveUnavailable,
  hasCurrentUnavailableDeclaration,
} from "../chat-follow-window-proof";
import {
  renderedRowStamp,
  renderedTailIsCurrent,
} from "../chat-rendered-tail-proof";
import {
  courierHidesUnloadedRow,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import { makeMessage } from "./chat-message-fixtures";

const EPOCH = 2;

type AssistantMessage = Extract<OpenMessage, { role: "assistant" }>;

function user(messageId: string, timestamp: number, text: string): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "me" },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      browserAnnotations: [],
    },
    timestamp,
    sessionAnchor: null,
  };
}

function event(input: {
  readonly id: string;
  readonly type: OpenChatEvent["type"];
  readonly timestamp: number;
  readonly turnId: string | null;
  readonly metadata: Record<string, string> | null;
}): OpenChatEvent {
  return {
    eventId: input.id,
    type: input.type,
    timestamp: input.timestamp,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: input.turnId,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: input.metadata,
  };
}

function assistant(timestamp: number): AssistantMessage {
  return {
    role: "assistant",
    messageId: "answer-record",
    turnId: "answer",
    timestamp,
    startedAt: timestamp,
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [],
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function textBlock(
  blockId: string,
  timestamp: number,
  text: string,
): AssistantMessage["blocks"][number] {
  return {
    type: "text",
    blockId,
    timestamp,
    status: "completed",
    text,
    providerNotice: null,
  };
}

interface Publication {
  readonly rows: readonly TranscriptRowDescriptor[];
  readonly entries: readonly RowSkeletonEntry[];
  readonly snapshot: {
    readonly epoch: number;
    readonly rowCount: number;
    readonly indexRevision: null;
    readonly tail: OpenChatTranscriptWindow;
  };
  range(fromOrdinal: number, toOrdinal: number): OpenChatRangeResponse;
}

function rangeReply(
  rows: readonly TranscriptRowDescriptor[],
  lookup: TranscriptRecordLookup<OpenMessage, OpenChatEvent>,
  fromOrdinal: number,
  toOrdinal: number,
): OpenChatRangeResponse {
  const slice = sliceTranscriptRange(
    rows,
    lookup,
    { fromOrdinal, toOrdinal, maxBytes: TRANSCRIPT_RANGE_MAX_BYTES },
    null,
  );
  return {
    requestId: "range",
    epoch: EPOCH,
    ...slice,
    rowIds: [...slice.rowIds],
    incompleteRowIds: [...slice.incompleteRowIds],
    messages: [...slice.messages],
    events: [...slice.events],
  };
}

function publication(
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
): Publication {
  const input = { chatId: "chat", activeTurnId: null, messages, events };
  const rows = projectTranscriptRows(input);
  const entries = buildRowSkeleton(input, transcriptPreviewProjection, null);
  const lookup = buildTranscriptRecordLookup(messages, events);
  const tail = sliceTranscriptTail(
    rows,
    lookup,
    TRANSCRIPT_TAIL_MAX_BYTES,
    null,
  );
  return {
    rows,
    entries,
    snapshot: {
      epoch: EPOCH,
      rowCount: rows.length,
      indexRevision: null,
      tail: {
        ...tail,
        rowIds: [...tail.rowIds],
        incompleteRowIds: [...tail.incompleteRowIds],
        messages: [...tail.messages],
        events: [...tail.events],
      },
    },
    range(fromOrdinal: number, toOrdinal: number): OpenChatRangeResponse {
      return rangeReply(rows, lookup, fromOrdinal, toOrdinal);
    },
  };
}

function complete(
  window: TranscriptWindow,
  entries: readonly RowSkeletonEntry[],
): TranscriptWindow {
  return chunkRowSkeleton(entries, SKELETON_CHUNK_MAX_BYTES).reduce(
    (next, part) =>
      applySkeletonChunk(next, {
        ...part,
        entries: [...part.entries],
        epoch: EPOCH,
      }),
    window,
  );
}

function confirmedOpening(source: Publication): TranscriptWindow {
  const window = complete(
    applyWindowedSnapshot(emptyTranscriptWindow(), source.snapshot, null, null),
    source.entries,
  );
  return applyRangeResponse(
    window,
    source.range(source.snapshot.tail.fromOrdinal, source.entries.length - 1),
    null,
    null,
  );
}

function twoSetupWindows(): OpenChatEvent[] {
  return [
    event({
      id: "a-start",
      type: "setup.running",
      timestamp: 100,
      turnId: null,
      metadata: { workspacePath: "/first" },
    }),
    event({
      id: "a-ready",
      type: "setup.succeeded",
      timestamp: 120,
      turnId: null,
      metadata: { workspacePath: "/first" },
    }),
    event({
      id: "missing",
      type: "worktree.missing",
      timestamp: 140,
      turnId: null,
      metadata: { workspacePath: "/first" },
    }),
    event({
      id: "b-start",
      type: "setup.running",
      timestamp: 200,
      turnId: null,
      metadata: { workspacePath: "/second" },
    }),
    event({
      id: "b-ready",
      type: "setup.succeeded",
      timestamp: 220,
      turnId: null,
      metadata: { workspacePath: "/second" },
    }),
  ];
}

function setupCardModels(
  window: TranscriptWindow,
  events: readonly OpenChatEvent[],
) {
  const identities = partitionSetupCardWindows(events).map(
    (window, windowIndex) => ({
      windowIndex,
      createdAt: window.createdAt,
      closedAt: window.closedAt,
      isActive: window.isActive,
      isGenesisPin: window.isGenesisPin,
      hasCreatingEvent: window.hasCreatingEvent,
    }),
  );
  return buildSetupCardRows(
    hydratedRecords(window).events,
    { epicId: "epic", ownerKind: "chat", ownerId: "chat" },
    setupCardWindowsWithOwnedEvents(identities, "chat", window),
  );
}

function drawnSetupCards(
  window: TranscriptWindow,
  events: readonly OpenChatEvent[],
): number[] {
  return setupCardModels(window, events).map((card) => card.windowIndex);
}

function setupTranscriptRows(
  window: TranscriptWindow,
  events: readonly OpenChatEvent[],
): readonly TranscriptListRow[] {
  const messages = hydratedRecords(window).messages.map((message) => ({
    ...makeMessage(0, message.role),
    id:
      message.role === "assistant"
        ? assistantRowId(assistantTurnKey(message))
        : message.messageId,
    persistentMessageId: message.messageId,
    createdAt: message.timestamp,
  }));
  const cards = setupCardModels(window, events).map((card) => ({
    ...makeMessage(0, "system"),
    id: setupCardRowId("chat", card.windowIndex, card.createdAt),
    createdAt: card.createdAt,
    segments: [
      {
        id: "setup-card",
        kind: "setup-card" as const,
        model: card.model,
        viewTabId: "tab",
        anchorMessageId: card.triggeringMessageId,
        isGenesisPin: card.isGenesisPin,
      },
    ],
  }));
  return transcriptListRows({
    window,
    rendered: [...messages, ...cards],
    splitLongTurns: false,
    oldHistory: null,
  });
}

describe("retained bodies across skeleton restreams", () => {
  it.each(["existing window", "empty window"])(
    "refetches an inline body whose digest overtook an interrupted rebuild from an %s",
    (initial) => {
      const history = Array.from({ length: 1_100 }, (_unused, index) =>
        user(`history-${index}`, index + 1, "history ".repeat(40)),
      );
      const skeleton = publication(history, []).entries;
      const cutoff = chunkRowSkeleton(skeleton, SKELETON_CHUNK_MAX_BYTES)[0]
        .entries.length;
      const prefix = history.slice(0, cutoff - 4);
      const imageAt = cutoff;
      const suffix = Array.from({ length: 12 }, (_unused, index) =>
        user(`later-${index}`, imageAt + index + 1, "short row"),
      );
      const source = "figure.png";
      const image = { source, canonicalSource: source, width: 10, height: 10 };
      const oldBody: AssistantMessage = {
        ...assistant(imageAt),
        blocks: [textBlock("figure", imageAt, "![figure](figure.png)")],
        imageResolutions: [
          {
            ...image,
            state: "consent-required",
            attachmentHash: null,
            mediaType: null,
          },
        ],
      };
      const newBody: AssistantMessage = {
        ...oldBody,
        imageResolutions: [
          {
            ...image,
            state: "resolved",
            attachmentHash: "a".repeat(64),
            mediaType: "image/png",
          },
        ],
      };
      const before = publication([...prefix, oldBody, ...suffix], []);
      const after = publication(
        [
          ...prefix,
          newBody,
          ...suffix,
          user(
            "large-new-row",
            imageAt + 20,
            "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES),
          ),
          user("current-tail", imageAt + 21, "tail"),
        ],
        [],
      );
      const ordinal = prefix.length;
      const rowId = after.entries[ordinal].rowId;
      const target = { key: rowId, ordinal, model: { id: rowId } };
      const targetRange = { fromOrdinal: ordinal, toOrdinal: ordinal + 1 };
      expect(before.snapshot.tail.rowIds).toContain(rowId);
      expect(after.snapshot.tail.rowIds).toEqual(["current-tail"]);
      expect(before.entries[ordinal].bodyDigest).not.toBe(
        after.entries[ordinal].bodyDigest,
      );
      const first = chunkRowSkeleton(
        after.entries.slice(0, before.entries.length),
        SKELETON_CHUNK_MAX_BYTES,
      )[0];
      expect(first.isFinal).toBe(false);
      expect(first.entries[ordinal]).toEqual(after.entries[ordinal]);

      const empty = emptyTranscriptWindow();
      const opening = applyWindowedSnapshot(empty, before.snapshot, null, null);
      const firstStream =
        initial === "empty window"
          ? opening
          : applyWindowedSnapshot(
              confirmedOpening(before),
              before.snapshot,
              null,
              null,
            );
      const interrupted = applySkeletonChunk(firstStream, {
        ...first,
        epoch: EPOCH,
        entries: [...first.entries],
      });
      const replacement = applyWindowedSnapshot(
        interrupted,
        after.snapshot,
        null,
        null,
      );
      const restarted = complete(replacement, after.entries);

      expect
        .soft(currentWindowCanProveRow(restarted, restarted, target))
        .toBe(false);
      expect
        .soft(planTranscriptHydration(restarted, targetRange, []))
        .toEqual(targetRange);

      const currentRange = after.range(ordinal, ordinal);
      const currentTail = after.range(
        after.entries.length - 1,
        after.entries.length - 1,
      );
      const refreshed = applyRangeResponse(
        applyRangeResponse(restarted, currentRange, null, null),
        currentTail,
        null,
        null,
      );
      expect(currentWindowCanProveRow(refreshed, refreshed, target)).toBe(true);
      expect(
        hydratedRecords(refreshed).messages.find(
          (record) => record.messageId === newBody.messageId,
        ),
      ).toBe(newBody);
      const servedBeforeFinal = complete(
        applyRangeResponse(replacement, currentRange, null, null),
        after.entries,
      );
      expect(
        planTranscriptHydration(
          applyRangeResponse(servedBeforeFinal, currentTail, null, null),
          targetRange,
          [],
        ),
      ).toBeNull();
    },
  );

  it.each([
    { visible: 0, cold: 2, card: 0, eventIds: ["a-start", "a-ready"] },
    { visible: 2, cold: 0, card: 1, eventIds: ["b-start", "b-ready"] },
  ])(
    "retains only setup $card after a neighboring span is evicted",
    ({ visible, cold, card, eventIds }) => {
      const events = twoSetupWindows();
      const suffix = [
        user("barrier", 300, "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES)),
        user("tail", 301, "tail"),
      ];
      const before = publication(
        [user("reader", 150, "original"), ...suffix],
        events,
      );
      const after = publication(
        [user("reader", 150, "changed"), ...suffix],
        events,
      );
      const open = (view: typeof before): TranscriptWindow =>
        complete(
          applyWindowedSnapshot(
            emptyTranscriptWindow(),
            view.snapshot,
            null,
            null,
          ),
          view.entries,
        );
      expect(after.snapshot.tail.rowIds).toEqual(["tail"]);
      const initial = applyRangeResponse(
        open(before),
        before.range(0, 2),
        null,
        null,
      );
      const rebuilding = applyWindowedSnapshot(
        initial,
        after.snapshot,
        null,
        null,
      );
      const rebuilt = complete(
        applyRangeResponse(rebuilding, after.range(2, 2), null, null),
        after.entries,
      );
      const control = applyRangeResponse(
        open(after),
        after.range(visible, visible),
        null,
        null,
      );
      const visibleRange = { fromOrdinal: visible, toOrdinal: visible + 1 };
      const coldRange = { fromOrdinal: cold, toOrdinal: cold + 1 };
      const evicted = evictTranscriptWindowToBudget(
        rebuilt,
        control.hydratedBytes,
        visibleRange,
        [],
      );
      expect(evicted.hydratedBytes).toBe(control.hydratedBytes);
      expect(transcriptHydrationGaps(evicted, coldRange)).toEqual([coldRange]);
      expect(drawnSetupCards(evicted, events)).toEqual([card]);
      expect(
        hydratedRecords(evicted).events.map((record) => record.eventId),
      ).toEqual(eventIds);
      expect(planTranscriptHydration(evicted, visibleRange, [])).toBeNull();
    },
  );

  it.each(["range", "snapshot"])(
    "keeps a setup card served by a partial %s after the other card is evicted",
    (delivery) => {
      const events = twoSetupWindows();
      const publicationView = publication(
        [user("reader", 150, "reader")],
        events,
      );
      const lookup = buildTranscriptRecordLookup([], events);
      const wire =
        delivery === "range"
          ? sliceTranscriptRange(
              publicationView.rows,
              lookup,
              {
                fromOrdinal: 0,
                toOrdinal: 2,
                maxBytes: TRANSCRIPT_RANGE_MAX_BYTES,
              },
              null,
            )
          : sliceTranscriptTail(
              publicationView.rows,
              lookup,
              TRANSCRIPT_TAIL_MAX_BYTES,
              null,
            );
      expect(wire.incompleteRowIds).toEqual(["reader"]);
      expect(wire.events.map((record) => record.eventId)).toEqual([
        "a-start",
        "a-ready",
        "b-start",
        "b-ready",
      ]);
      const normalized = {
        ...wire,
        rowIds: [...wire.rowIds],
        incompleteRowIds: [...wire.incompleteRowIds],
        messages: [...wire.messages],
        events: [...wire.events],
      };
      const snapshot = publicationView.snapshot;
      const opening = applyWindowedSnapshot(
        emptyTranscriptWindow(),
        "reachedEnd" in wire
          ? {
              ...snapshot,
              tail: {
                fromOrdinal: snapshot.rowCount,
                rowIds: [],
                messages: [],
                events: [],
              },
            }
          : { ...snapshot, tail: normalized },
        null,
        null,
      );
      const indexed = complete(opening, publicationView.entries);
      const loaded =
        "reachedEnd" in wire
          ? applyRangeResponse(
              indexed,
              {
                ...wire,
                ...normalized,
                requestId: "mixed-setup",
                epoch: EPOCH,
                reachedStart: wire.fromOrdinal === 0,
                reachedEnd: wire.reachedEnd === true,
              },
              null,
              null,
            )
          : indexed;
      const visible = { fromOrdinal: 2, toOrdinal: 3 };
      const earlier = { fromOrdinal: 0, toOrdinal: 1 };
      const evicted = evictTranscriptWindowToBudget(loaded, 0, visible, []);
      expect(transcriptHydrationGaps(evicted, earlier)).toEqual([earlier]);
      expect(planTranscriptHydration(evicted, visible, [])).toBeNull();
      expect(drawnSetupCards(evicted, events)).toEqual([1]);
      expect(
        hydratedRecords(evicted).events.map((record) => record.eventId),
      ).toEqual(["b-start", "b-ready"]);
    },
  );

  it("keeps shared turn records on the surviving assistant slice through eviction", () => {
    const body: AssistantMessage = {
      ...assistant(10),
      startedAt: null,
      blocks: [
        textBlock("opening", 10, "before"),
        {
          type: "steer",
          blockId: "steer",
          timestamp: 11,
          status: "completed",
          queueItemId: "queue",
          messageId: "steered",
          content: { type: "doc" },
          mode: "safe_point",
          sender: null,
        },
        textBlock("last", 12, "after"),
      ],
    };
    const stopped = event({
      id: "stopped",
      type: "turn.stopped",
      timestamp: 13,
      turnId: body.turnId,
      metadata: null,
    });
    const suffix = [
      user("barrier", 15, "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES)),
      user("tail", 16, "tail"),
    ];
    const oldSteer = user("steered", 11, "first");
    const before = publication([body, oldSteer, ...suffix], [stopped]);
    const after = publication(
      [body, user("steered", 11, "second"), ...suffix],
      [stopped],
    );
    const contentRowIds = before.entries
      .slice(0, 3)
      .map((entry) => entry.rowId);
    expect(contentRowIds).toEqual([
      "assistant:answer:part:0",
      "steered",
      "assistant:answer:part:1",
    ]);
    const loaded = applyRangeResponse(
      confirmedOpening(before),
      before.range(0, 2),
      null,
      null,
    );
    const rebuilt = complete(
      applyWindowedSnapshot(loaded, after.snapshot, null, null),
      after.entries,
    );
    const visible = { fromOrdinal: 2, toOrdinal: 3 };
    const evicted = evictTranscriptWindowToBudget(rebuilt, 0, visible, []);
    const surviving = evicted.spans.find((span) =>
      span.rowIds.includes(contentRowIds[2]),
    );
    expect(surviving).toBeDefined();
    if (surviving === undefined) return;
    expect(
      transcriptHydrationGaps(evicted, { fromOrdinal: 0, toOrdinal: 2 }),
    ).toEqual([{ fromOrdinal: 0, toOrdinal: 2 }]);
    expect(spanMessages(evicted, surviving)).toEqual([body, oldSteer]);
    expect(spanEvents(evicted, surviving)).toEqual([stopped]);
    expect(planTranscriptHydration(evicted, visible, [])).toBeNull();
  });
});

describe("independent setup event ownership", () => {
  function mixedSetupPublication(
    events: readonly OpenChatEvent[],
    readerTime: number,
  ) {
    const view = publication([user("reader", readerTime, "reader")], events);
    const lookup = buildTranscriptRecordLookup([], events);
    const range = sliceTranscriptRange(
      view.rows,
      lookup,
      { fromOrdinal: 0, toOrdinal: 2, maxBytes: TRANSCRIPT_RANGE_MAX_BYTES },
      null,
    );
    const tail = sliceTranscriptTail(
      view.rows,
      lookup,
      TRANSCRIPT_TAIL_MAX_BYTES,
      null,
    );
    expect(range.incompleteRowIds).toEqual(["reader"]);
    expect(tail.incompleteRowIds).toEqual(["reader"]);
    expect(range.rowIds[1]).toBe("reader");
    expect(
      range.events.some((event) => event.type === "worktree.missing"),
    ).toBe(false);
    return { view, range, tail };
  }

  function mixedSetupWindow(
    input: {
      view: Publication;
      range: TranscriptRangeSlice<OpenMessage, OpenChatEvent>;
      tail: TranscriptTailSlice<OpenMessage, OpenChatEvent>;
    },
    delivery: "snapshot" | "range",
  ): TranscriptWindow {
    const { view, range, tail } = input;
    const index = complete(
      applyWindowedSnapshot(
        emptyTranscriptWindow(),
        {
          ...view.snapshot,
          tail:
            delivery === "snapshot"
              ? {
                  ...tail,
                  rowIds: [...tail.rowIds],
                  incompleteRowIds: [...tail.incompleteRowIds],
                  messages: [...tail.messages],
                  events: [...tail.events],
                }
              : {
                  fromOrdinal: view.entries.length,
                  rowIds: [],
                  messages: [],
                  events: [],
                },
        },
        null,
        null,
      ),
      view.entries,
    );
    return delivery === "snapshot"
      ? index
      : applyRangeResponse(
          index,
          {
            ...range,
            requestId: "mixed",
            epoch: EPOCH,
            rowIds: [...range.rowIds],
            incompleteRowIds: [...range.incompleteRowIds],
            messages: [...range.messages],
            events: [...range.events],
          },
          null,
          null,
        );
  }

  it.each(["snapshot", "range"] as const)(
    "retains a later setup card's first workspace when the inferred cut is late in a mixed %s",
    (delivery) => {
      const [aStart, aReady, missing, bStart, bReady] = twoSetupWindows();
      const bOther = {
        ...bStart,
        eventId: "b-first-path",
        metadata: { workspacePath: "/first" },
      };
      const events = [
        aStart,
        aReady,
        missing,
        bStart,
        bOther,
        { ...bReady, metadata: { workspacePath: "/first" } },
      ];
      const mixed = mixedSetupPublication(events, 150);
      const expected = ["b-start", "b-first-path", "b-ready"];
      expect(
        partitionSetupCardWindows(events)[1].events.map(
          (event) => event.eventId,
        ),
      ).toEqual(expected);
      expect(
        partitionSetupCardWindows(mixed.range.events).map((window) => [
          window.createdAt,
          window.events.map((event) => event.eventId),
        ]),
      ).toEqual([
        [100, ["a-start", "a-ready", "b-start"]],
        [200, ["b-first-path", "b-ready"]],
      ]);
      const visible = { fromOrdinal: 2, toOrdinal: 3 };
      const loaded = mixedSetupWindow(mixed, delivery);
      const evicted = evictTranscriptWindowToBudget(loaded, 0, visible, []);
      expect(
        transcriptHydrationGaps(evicted, { fromOrdinal: 0, toOrdinal: 1 }),
      ).toEqual([{ fromOrdinal: 0, toOrdinal: 1 }]);
      expect(planTranscriptHydration(evicted, visible, [])).toBeNull();
      const published = hydratedRecords(evicted).events.map(
        (event) => event.eventId,
      );
      const workspaces = setupCardModels(evicted, events)
        .find((card) => card.windowIndex === 1)
        ?.model.workspaces.map((workspace) => workspace.workspacePath);
      expect({ published, workspaces }).toEqual({
        published: expected,
        workspaces: ["/second", "/first"],
      });
      expect(drawnSetupCards(evicted, events)).toEqual([1]);
    },
  );

  it("draws the later card at its own ordinal after evicting an equal-start sibling with an observed cut", () => {
    const [aStart, aReady, missing, bStart, bReady] = twoSetupWindows();
    const events = [
      aStart,
      { ...aReady, timestamp: 100 },
      { ...missing, timestamp: 100 },
      { ...bStart, timestamp: 100, metadata: aStart.metadata },
      { ...bReady, metadata: aStart.metadata },
    ];
    const mixed = mixedSetupPublication(events, 99);
    expect(mixed.range.rowIds).toEqual([
      "setup-card:chat:0:100",
      "reader",
      "setup-card:chat:1:100",
    ]);
    expect(partitionSetupCardWindows(mixed.range.events)).toHaveLength(2);
    const loaded = mixedSetupWindow(mixed, "range");
    expect(drawnSetupCards(loaded, events)).toEqual([0, 1]);
    const visible = { fromOrdinal: 2, toOrdinal: 3 };
    const evicted = evictTranscriptWindowToBudget(loaded, 0, visible, []);
    expect(
      hydratedRecords(evicted).events.map((event) => event.eventId),
    ).toEqual(["b-start", "b-ready"]);
    expect(planTranscriptHydration(evicted, visible, [])).toBeNull();
    const rendered = setupCardModels(evicted, events).map((card) => ({
      ...makeMessage(0, "system"),
      id: setupCardRowId("chat", card.windowIndex, card.createdAt),
      createdAt: card.createdAt,
      segments: [
        {
          id: "setup-card",
          kind: "setup-card" as const,
          model: card.model,
          viewTabId: "tab",
          anchorMessageId: card.triggeringMessageId,
          isGenesisPin: card.isGenesisPin,
        },
      ],
    }));
    const placed = transcriptListRows({
      window: evicted,
      rendered,
      splitLongTurns: false,
      oldHistory: null,
    })
      .filter((row) => row.kind === "hydrated")
      .map((row) => [row.key, row.ordinal]);
    expect(placed).toContainEqual(["setup-card:chat:1:100", 2]);
  });

  it.each([
    { visible: 0, cold: 2, expected: ["a-start", "a-ready"] },
    { visible: 2, cold: 0, expected: ["b-start", "b-ready"] },
  ])(
    "keeps exact ownership for setup ordinal $visible after an unresolved overlapping serve",
    ({ visible, cold, expected }) => {
      const [aStart, aReady, missing, bStart, bReady] = twoSetupWindows();
      const events = [
        aStart,
        { ...aReady, timestamp: 200, message: "a".repeat(24 * 1024) },
        { ...missing, timestamp: 200 },
        bStart,
        bReady,
      ];
      const suffix = [
        user("barrier", 300, "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES)),
        user("tail", 301, "tail"),
      ];
      const before = publication(
        [user("reader", 150, "old"), ...suffix],
        events,
      );
      const after = publication(
        [user("reader", 150, "new"), ...suffix],
        events,
      );
      const starting = confirmedOpening(before);
      const seat = (window: TranscriptWindow, from: number, to: number) =>
        applyRangeResponse(window, before.range(from, to), null, null);
      const seatedSeparately = seat(seat(seat(starting, 0, 0), 2, 2), 1, 1);
      expect(seatedSeparately.spans[0].rowIds).toEqual(
        before.entries.slice(0, 3).map((entry) => entry.rowId),
      );
      expect(partitionSetupCardWindows(before.range(0, 2).events)).toHaveLength(
        1,
      );
      const visibleRange = { fromOrdinal: visible, toOrdinal: visible + 1 };
      const coldRange = { fromOrdinal: cold, toOrdinal: cold + 1 };
      const direct = seat(starting, visible, visible);
      const evict = (window: TranscriptWindow) =>
        evictTranscriptWindowToBudget(
          complete(
            applyWindowedSnapshot(window, after.snapshot, null, null),
            after.entries,
          ),
          direct.hydratedBytes,
          visibleRange,
          [],
        );
      const compare = (window: TranscriptWindow) => ({
        bytes: window.hydratedBytes,
        events: hydratedRecords(window).events.map((event) => event.eventId),
        coldGaps: transcriptHydrationGaps(window, coldRange),
        visiblePlan: planTranscriptHydration(window, visibleRange, []),
      });
      const expectedResult = {
        bytes: direct.hydratedBytes,
        events: expected,
        coldGaps: [coldRange],
        visiblePlan: null,
      };
      expect(compare(evict(seatedSeparately))).toEqual(expectedResult);
      const actual = compare(evict(seat(seatedSeparately, 0, 2)));
      expect(actual).toEqual(expectedResult);
    },
  );
});

it("draws a retained setup card beside an equal-start cold card and folds its next live event", () => {
  const [aStart, aReady, missing, bStart, bReady] = twoSetupWindows();
  const events = [
    aStart,
    { ...aReady, timestamp: 100 },
    { ...missing, timestamp: 100 },
    { ...bStart, timestamp: 100, metadata: aStart.metadata },
    { ...bReady, metadata: aStart.metadata },
  ];
  const view = publication([user("reader", 99, "reader")], events);
  const wire = sliceTranscriptRange(
    view.rows,
    buildTranscriptRecordLookup([], events),
    { fromOrdinal: 0, toOrdinal: 2, maxBytes: TRANSCRIPT_RANGE_MAX_BYTES },
    null,
  );
  expect(wire.rowIds).toEqual([
    "setup-card:chat:0:100",
    "reader",
    "setup-card:chat:1:100",
  ]);
  expect(wire.incompleteRowIds).toEqual(["reader"]);
  const indexed = complete(
    applyWindowedSnapshot(
      emptyTranscriptWindow(),
      {
        ...view.snapshot,
        tail: {
          fromOrdinal: view.entries.length,
          rowIds: [],
          messages: [],
          events: [],
        },
      },
      null,
      null,
    ),
    view.entries,
  );
  const loaded = applyRangeResponse(
    indexed,
    {
      ...wire,
      requestId: "equal-time-setup",
      epoch: EPOCH,
      rowIds: [...wire.rowIds],
      incompleteRowIds: [...wire.incompleteRowIds],
      messages: [...wire.messages],
      events: [...wire.events],
    },
    null,
    null,
  );
  expect(drawnSetupCards(loaded, events)).toEqual([0, 1]);
  const visible = { fromOrdinal: 2, toOrdinal: 3 };
  const evicted = evictTranscriptWindowToBudget(loaded, 0, visible, []);
  expect(hydratedRecords(evicted).events.map((event) => event.eventId)).toEqual(
    ["b-start", "b-ready"],
  );
  expect(planTranscriptHydration(evicted, visible, [])).toBeNull();

  const live = appendLiveRecords(evicted, {
    messages: [],
    events: [
      event({
        id: "b-extra-workspace",
        type: "setup.running",
        timestamp: 230,
        turnId: null,
        metadata: { workspacePath: "/extra" },
      }),
    ],
  });
  const rows = setupTranscriptRows(live, events);
  const placed = rows.find(
    (row) => row.kind === "hydrated" && row.ordinal === 2,
  );
  expect(placed?.key).toBe("setup-card:chat:1:100");
  const segment =
    placed?.kind === "hydrated" ? placed.model.segments[0] : undefined;
  expect(
    segment?.kind === "setup-card" &&
      segment.model.workspaces.map((workspace) => workspace.workspacePath),
  ).toEqual(["/first", "/extra"]);
});

describe("passive proof after the final skeleton chunk", () => {
  const original = {
    ...assistant(2),
    blocks: [textBlock("reply", 2, "the old reply")],
  };
  const replacement = {
    ...original,
    blocks: [textBlock("reply", 2, "the replacement reply during the stream")],
  };
  const prompt = user("prompt", 1, "question");
  const before = publication([prompt, original], []);
  const after = publication([prompt, replacement], []);
  const key = after.entries[1].rowId;
  const tail = { key, ordinal: 1, model: { id: key } };
  const range = { fromOrdinal: 1, toOrdinal: 2 };
  const cold = () =>
    applyWindowedSnapshot(emptyTranscriptWindow(), before.snapshot, null, null);
  const start = () =>
    applyWindowedSnapshot(
      confirmedOpening(before),
      before.snapshot,
      null,
      null,
    );

  it.each(["unchanged", "overtaken"])(
    "revalidates a %s first stream with one covered range and no index replay",
    (kind) => {
      const opening = cold();
      const effective = kind === "unchanged" ? before : after;
      const finished = complete(opening, effective.entries);
      expect(hydratedRecords(finished).messages).toEqual([prompt, original]);
      const covered = { fromOrdinal: 0, toOrdinal: 2 };
      expect(transcriptHydrationGaps(finished, covered)).toEqual([]);
      expect(currentWindowCanProveRow(finished, finished, tail)).toBe(false);
      const planned = planPassiveFollowBodyRefresh(finished, covered);
      expect(planned).toEqual(covered);
      const current = applyRangeResponse(
        finished,
        effective.range(0, 1),
        null,
        null,
      );
      expect(current.indexRevisionRebuilding).toBe(true);
      expect(currentWindowCanProveRow(current, current, tail)).toBe(true);
      expect(planPassiveFollowBodyRefresh(current, covered)).toBeNull();
    },
  );

  it("finishes a proof refresh without retrying a current unavailable row", () => {
    const finished = complete(cold(), before.entries);
    const completeRange = before.range(0, 1);
    const unavailable = applyRangeResponse(
      finished,
      {
        ...completeRange,
        messages: [prompt],
        incompleteRowIds: [key],
      },
      null,
      null,
    );
    expect(currentWindowCanProveRow(unavailable, unavailable, tail)).toBe(
      false,
    );
    expect(
      currentWindowCanProveUnavailable(unavailable, unavailable, tail),
    ).toBe(true);
    expect(
      planPassiveFollowBodyRefresh(unavailable, {
        fromOrdinal: 0,
        toOrdinal: 2,
      }),
    ).toBeNull();
  });

  it("keeps the old measured tail drawable and withholds passive proof after the changed final chunk", () => {
    const rebuilding = start();
    const finished = complete(rebuilding, after.entries);
    expect(finished.skeletonComplete).toBe(true);
    expect(hydratedRecords(finished).messages).toEqual([prompt, original]);
    expect(transcriptHydrationGaps(finished, range)).toEqual([]);
    expect.soft(currentWindowCanProveRow(finished, finished, tail)).toBe(false);
    expect(planPassiveFollowBodyRefresh(finished, range)).toEqual(range);

    const replayed = applyWindowedSnapshot(
      finished,
      { ...after.snapshot, indexRevision: finished.indexRevision },
      null,
      null,
    );
    expect(hydratedRecords(replayed).messages).toEqual([prompt, replacement]);
    expect(currentWindowCanProveRow(replayed, replayed, tail)).toBe(true);
  });

  it("preserves proof on idle completion when no revision or follow range will arrive", () => {
    const finished = complete(start(), before.entries);
    expect(finished.indexRevisionRebuilding).toBe(true);
    expect(currentWindowCanProveRow(finished, finished, tail)).toBe(true);
    expect(planPassiveFollowBodyRefresh(finished, range)).toBeNull();
  });

  it.each(["known digest", "first index"])(
    "keeps a pre-observation range stale across index-only replay and a current range seat from the %s",
    (initial) => {
      const rebuilding = initial === "known digest" ? start() : cold();
      const ledger = createRecoveryLedger();
      ledger.openRange({ requestId: "older", epoch: EPOCH, range });
      const changed = {
        epoch: EPOCH,
        fromOrdinal: 0,
        entries: [...after.entries],
        isFinal: true,
      };
      const finished = applySkeletonChunk(rebuilding, changed);
      ledger.markRangesSuperseded({
        epoch: EPOCH,
        invalidated: recordSharingOrdinals(
          rebuilding,
          restreamBodyObservations(rebuilding, changed),
        ),
      });
      const replayed = applyIndexChange(finished, {
        epoch: EPOCH,
        indexRevision: 1,
        rowCount: after.entries.length,
        changes: [
          {
            type: "updated",
            entries: [
              { ordinal: tail.ordinal, entry: after.entries[tail.ordinal] },
            ],
          },
        ],
        activeTurnId: replacement.turnId,
      });
      expect(currentWindowCanProveRow(replayed, replayed, tail)).toBe(false);
      expect(
        ledger.rangeAnswerIsStale({
          requestId: "older",
          fromOrdinal: 1,
          servedCount: 1,
        }),
      ).toBe(true);

      const now = { ...after.range(1, 1), requestId: "current" };
      ledger.openRange({ requestId: now.requestId, epoch: EPOCH, range });
      expect(
        ledger.rangeAnswerIsStale({
          requestId: now.requestId,
          fromOrdinal: now.fromOrdinal,
          servedCount: now.rowIds.length,
        }),
      ).toBe(false);
      const current = applyRangeResponse(replayed, now, null, null);
      expect(hydratedRecords(current).messages).toEqual([prompt, replacement]);
      expect(currentWindowCanProveRow(current, current, tail)).toBe(true);
      expect(
        ledger.rangeAnswerIsStale({
          requestId: "older",
          fromOrdinal: 1,
          servedCount: 1,
        }),
      ).toBe(true);
    },
  );

  it("does not withhold an independent tail or wait for a nonexistent replay", () => {
    const unchangedTail = user("another", 3, "new question");
    const older = publication([prompt, original, unchangedTail], []);
    const latest = publication([prompt, replacement, unchangedTail], []);
    const first = confirmedOpening(older);
    const finished = complete(
      applyWindowedSnapshot(first, latest.snapshot, null, null),
      latest.entries,
    );
    const ownTail = {
      key: unchangedTail.messageId,
      ordinal: 2,
      model: { id: unchangedTail.messageId },
    };

    expect(currentWindowCanProveRow(finished, finished, ownTail)).toBe(true);
    expect(currentWindowCanProveRow(finished, finished, tail)).toBe(false);
    expect(planPassiveFollowBodyRefresh(finished, range)).toEqual(range);
    const confirmed = applyRangeResponse(
      finished,
      latest.range(1, 1),
      null,
      null,
    );
    expect(currentWindowCanProveRow(confirmed, confirmed, tail)).toBe(true);
    expect(planPassiveFollowBodyRefresh(confirmed, range)).toBeNull();
  });
});

describe("independent setup event ownership", () => {
  function mixedSetupPublication(
    events: readonly OpenChatEvent[],
    readerTime: number,
  ) {
    const view = publication([user("reader", readerTime, "reader")], events);
    const lookup = buildTranscriptRecordLookup([], events);
    const range = sliceTranscriptRange(
      view.rows,
      lookup,
      { fromOrdinal: 0, toOrdinal: 2, maxBytes: TRANSCRIPT_RANGE_MAX_BYTES },
      null,
    );
    const tail = sliceTranscriptTail(
      view.rows,
      lookup,
      TRANSCRIPT_TAIL_MAX_BYTES,
      null,
    );
    expect(range.incompleteRowIds).toEqual(["reader"]);
    expect(tail.incompleteRowIds).toEqual(["reader"]);
    expect(range.rowIds[1]).toBe("reader");
    expect(
      range.events.some((event) => event.type === "worktree.missing"),
    ).toBe(false);
    return { view, range, tail };
  }

  function mixedSetupWindow(
    input: {
      readonly view: Publication;
      readonly range: TranscriptRangeSlice<OpenMessage, OpenChatEvent>;
      readonly tail: TranscriptTailSlice<OpenMessage, OpenChatEvent>;
    },
    delivery: "snapshot" | "range",
  ): TranscriptWindow {
    const { view, range, tail } = input;
    const opening = applyWindowedSnapshot(
      emptyTranscriptWindow(),
      {
        ...view.snapshot,
        tail:
          delivery === "snapshot"
            ? {
                ...tail,
                rowIds: [...tail.rowIds],
                incompleteRowIds: [...tail.incompleteRowIds],
                messages: [...tail.messages],
                events: [...tail.events],
              }
            : {
                fromOrdinal: view.entries.length,
                rowIds: [],
                messages: [],
                events: [],
              },
      },
      null,
      null,
    );
    const index =
      delivery === "snapshot"
        ? applySkeletonChunk(
            applySkeletonChunk(opening, {
              epoch: EPOCH,
              fromOrdinal: 0,
              entries: view.entries.slice(0, 2),
              isFinal: false,
            }),
            {
              epoch: EPOCH,
              fromOrdinal: 2,
              entries: view.entries.slice(2),
              isFinal: true,
            },
          )
        : complete(opening, view.entries);
    return delivery === "snapshot"
      ? index
      : applyRangeResponse(
          index,
          {
            ...range,
            requestId: "mixed",
            epoch: EPOCH,
            rowIds: [...range.rowIds],
            incompleteRowIds: [...range.incompleteRowIds],
            messages: [...range.messages],
            events: [...range.events],
          },
          null,
          null,
        );
  }

  // The legacy digests were published by the host-v1.3.1 skeleton builder
  // for these fixtures. The range and byte sizes still use the shared producer.
  it.each([
    {
      name: "the v1.3.1 format",
      sameStart: false,
      digests: ["itr1zp0ajsqcv", "1qvjdop1fa6k1l"],
      owned: true,
    },
    {
      name: "the v1.3.1 format with equal starts",
      sameStart: true,
      digests: ["31nkoj0gziwfl", "t4cs860qksd2i"],
      owned: true,
    },
    {
      name: "an unrecognized format with equal starts",
      sameStart: true,
      digests: ["unrecognized", "unrecognized"],
      owned: false,
    },
  ])(
    "seats setup ownership in a mixed range with $name",
    ({ sameStart, digests, owned }) => {
      const [aStart, aReady, missing, bStart, bReady] = twoSetupWindows();
      const events = [
        aStart,
        {
          ...aReady,
          timestamp: sameStart ? 100 : aReady.timestamp,
          message: "a".repeat(24 * 1024),
        },
        { ...missing, timestamp: sameStart ? 100 : missing.timestamp },
        { ...bStart, timestamp: sameStart ? 100 : bStart.timestamp },
        bReady,
      ];
      const mixed = mixedSetupPublication(events, sameStart ? 99 : 150);
      let setupIndex = 0;
      const entries = mixed.view.entries.map((entry) =>
        entry.rowId.startsWith("setup-card:")
          ? { ...entry, bodyDigest: digests[setupIndex++] }
          : entry,
      );
      const loaded = mixedSetupWindow(
        { ...mixed, view: { ...mixed.view, entries } },
        "range",
      );
      const visible = { fromOrdinal: 2, toOrdinal: 3 };
      const evicted = evictTranscriptWindowToBudget(loaded, 0, visible, []);
      expect(
        transcriptHydrationGaps(evicted, { fromOrdinal: 0, toOrdinal: 1 }),
      ).toEqual([{ fromOrdinal: 0, toOrdinal: 1 }]);
      expect(planTranscriptHydration(evicted, visible, [])).toEqual(
        owned ? null : visible,
      );
      expect(
        hydratedRecords(evicted).events.map((event) => event.eventId),
      ).toEqual(
        owned
          ? ["b-start", "b-ready"]
          : ["a-start", "a-ready", "b-start", "b-ready"],
      );
      const directRange = sliceTranscriptRange(
        mixed.view.rows,
        buildTranscriptRecordLookup([], events),
        { fromOrdinal: 2, toOrdinal: 2, maxBytes: TRANSCRIPT_RANGE_MAX_BYTES },
        null,
      );
      const direct = mixedSetupWindow(
        { ...mixed, range: directRange, view: { ...mixed.view, entries } },
        "range",
      );
      expect(evicted.hydratedBytes).toBe(
        direct.hydratedBytes + (owned ? 0 : entries[0].byteLength),
      );
    },
  );

  it.each([
    { visible: 0, cold: 2, expected: ["a-start", "a-ready"], known: "both" },
    { visible: 2, cold: 0, expected: ["b-start", "b-ready"], known: "both" },
    { visible: 2, cold: 0, expected: ["b-start", "b-ready"], known: "one" },
  ])(
    "keeps exact ownership for setup ordinal $visible after an unresolved overlapping serve with $known established groups",
    ({ visible, cold, expected, known }) => {
      const [aStart, aReady, missing, bStart, bReady] = twoSetupWindows();
      const events = [
        aStart,
        { ...aReady, timestamp: 200, message: "a".repeat(24 * 1024) },
        { ...missing, timestamp: 200 },
        bStart,
        bReady,
      ];
      const suffix = [
        user("barrier", 300, "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES)),
        user("tail", 301, "tail"),
      ];
      // A host can use a different digest derivation. Single-card replies
      // still establish ownership and an unchanged reply must not erase it.
      const withLegacySetupDigest = (source: Publication): Publication => ({
        ...source,
        entries: source.entries.map((entry) =>
          entry.rowId.startsWith("setup-card:")
            ? { ...entry, bodyDigest: "legacy-setup" }
            : entry,
        ),
      });
      const before = withLegacySetupDigest(
        publication([user("reader", 150, "old"), ...suffix], events),
      );
      const after = withLegacySetupDigest(
        publication([user("reader", 150, "new"), ...suffix], events),
      );
      const starting = confirmedOpening(before);
      const seat = (window: TranscriptWindow, from: number, to: number) =>
        applyRangeResponse(window, before.range(from, to), null, null);
      const seatedSeparately =
        known === "both"
          ? seat(seat(seat(starting, 0, 0), 2, 2), 1, 1)
          : seat(seat(starting, 0, 2), visible, visible);
      expect(seatedSeparately.spans[0].rowIds).toEqual(
        before.entries.slice(0, 3).map((entry) => entry.rowId),
      );
      expect(partitionSetupCardWindows(before.range(0, 2).events)).toHaveLength(
        1,
      );
      const visibleRange = { fromOrdinal: visible, toOrdinal: visible + 1 };
      const coldRange = { fromOrdinal: cold, toOrdinal: cold + 1 };
      const direct = seat(starting, visible, visible);
      const evict = (window: TranscriptWindow) =>
        evictTranscriptWindowToBudget(
          complete(
            applyWindowedSnapshot(window, after.snapshot, null, null),
            after.entries,
          ),
          direct.hydratedBytes,
          visibleRange,
          [],
        );
      const compare = (window: TranscriptWindow) => ({
        bytes: window.hydratedBytes,
        events: hydratedRecords(window).events.map((event) => event.eventId),
        coldGaps: transcriptHydrationGaps(window, coldRange),
        visiblePlan: planTranscriptHydration(window, visibleRange, []),
      });
      const expectedResult = {
        bytes: direct.hydratedBytes,
        events: expected,
        coldGaps: [coldRange],
        visiblePlan: null,
      };
      expect(compare(evict(seatedSeparately))).toEqual(expectedResult);
      const actual = compare(evict(seat(seatedSeparately, 0, 2)));
      expect(actual).toEqual(expectedResult);
    },
  );
});

it.each(["snapshot", "range", "split snapshot before index"] as const)(
  "keeps a setup record served before the matching index update in a mixed %s",
  (delivery) => {
    const initialEvents = twoSetupWindows();
    const reader = user("reader", 150, "reader");
    const initial = publication([reader], initialEvents);
    const bAdded = event({
      id: "b-added",
      type: "setup.running",
      timestamp: 230,
      turnId: null,
      metadata: { workspacePath: "/third" },
    });
    const currentEvents = [...initialEvents, bAdded];
    const current = publication([reader], currentEvents);
    expect(current.entries.map((entry) => entry.rowId)).toEqual(
      initial.entries.map((entry) => entry.rowId),
    );
    expect(current.entries[2].bodyDigest).not.toBe(
      initial.entries[2].bodyDigest,
    );
    const lookup = buildTranscriptRecordLookup([], currentEvents);
    const emptyTail = {
      fromOrdinal: initial.entries.length,
      rowIds: [],
      messages: [],
      events: [],
    };
    const indexed = complete(
      applyWindowedSnapshot(
        emptyTranscriptWindow(),
        { ...initial.snapshot, tail: emptyTail },
        null,
        null,
      ),
      initial.entries,
    );
    const wire =
      delivery !== "range"
        ? sliceTranscriptTail(
            current.rows,
            lookup,
            TRANSCRIPT_TAIL_MAX_BYTES,
            null,
          )
        : sliceTranscriptRange(
            current.rows,
            lookup,
            {
              fromOrdinal: 0,
              toOrdinal: 2,
              maxBytes: TRANSCRIPT_RANGE_MAX_BYTES,
            },
            null,
          );
    expect(wire.incompleteRowIds).toEqual(["reader"]);
    expect(wire.events.map((entry) => entry.eventId)).toEqual([
      "a-start",
      "a-ready",
      "b-start",
      "b-ready",
      "b-added",
    ]);
    const records = {
      fromOrdinal: wire.fromOrdinal,
      rowIds: [...wire.rowIds],
      incompleteRowIds: [...wire.incompleteRowIds],
      messages: [...wire.messages],
      events: [...wire.events],
      rowContext: wire.rowContext,
    };
    const visible = { fromOrdinal: 2, toOrdinal: 3 };
    const seated =
      delivery === "range"
        ? applyRangeResponse(
            indexed,
            { ...current.range(0, 2), ...records },
            null,
            null,
          )
        : applyWindowedSnapshot(
            delivery === "snapshot" ? indexed : emptyTranscriptWindow(),
            {
              ...current.snapshot,
              indexRevision:
                delivery === "snapshot" ? indexed.indexRevision : null,
              tail: records,
            },
            null,
            null,
          );
    const completeSeat =
      delivery === "split snapshot before index"
        ? applySkeletonChunk(
            evictTranscriptWindowToBudget(
              applySkeletonChunk(seated, {
                epoch: EPOCH,
                fromOrdinal: 0,
                entries: initial.entries.slice(0, 2),
                isFinal: false,
              }),
              0,
              visible,
              [],
            ),
            {
              epoch: EPOCH,
              fromOrdinal: 2,
              entries: initial.entries.slice(2),
              isFinal: true,
            },
          )
        : seated;
    const evicted = evictTranscriptWindowToBudget(completeSeat, 0, visible, []);
    expect(planTranscriptHydration(evicted, visible, [])).toBeNull();
    expect(
      hydratedRecords(evicted).events.map((entry) => entry.eventId),
    ).toEqual(["b-start", "b-ready", "b-added"]);
  },
);

it.each([
  { visible: 0, from: 0, to: 2, expected: ["a-start", "a-ready"] },
  { visible: 4, from: 2, to: 4, expected: ["c-start", "c-ready"] },
])(
  "preserves ordinal $visible exact ownership across a contained ambiguous overlap",
  ({ visible, from, to, expected }) => {
    const [aStart, aReady, aMissing, bStart, bReady] = twoSetupWindows();
    const events = [
      aStart,
      { ...aReady, message: "a".repeat(8 * 1024) },
      aMissing,
      bStart,
      { ...bReady, message: "b".repeat(12 * 1024) },
      { ...aMissing, eventId: "b-missing", timestamp: 240 },
      {
        ...bStart,
        eventId: "c-start",
        timestamp: 300,
        metadata: { workspacePath: "/third" },
      },
      {
        ...bReady,
        eventId: "c-ready",
        timestamp: 330,
        metadata: { workspacePath: "/third" },
      },
    ];
    const barrier = user("barrier", 400, "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES));
    const tail = user("tail", 401, "tail");
    const withPriorDigest = (text: string): Publication => {
      const source = publication(
        [
          user("reader-a", 150, text),
          user("reader-b", 250, text),
          barrier,
          tail,
        ],
        events,
      );
      return {
        ...source,
        entries: source.entries.map((entry) =>
          entry.rowId.startsWith("setup-card:")
            ? { ...entry, bodyDigest: "legacy-" + entry.bodyDigest }
            : entry,
        ),
      };
    };
    const before = withPriorDigest("old");
    const after = withPriorDigest("new");
    expect(before.entries.slice(0, 5).map((entry) => entry.rowId)).toEqual([
      "setup-card:chat:0:100",
      "reader-a",
      "setup-card:chat:1:200",
      "reader-b",
      "setup-card:chat:2:300",
    ]);
    expect(
      partitionSetupCardWindows(before.range(from, to).events),
    ).toHaveLength(1);
    const opening = confirmedOpening(before);
    const seat = (window: TranscriptWindow, first: number, last: number) =>
      applyRangeResponse(window, before.range(first, last), null, null);
    const direct = seat(opening, visible, visible);
    const established = seat(seat(opening, 0, 4), visible, visible);
    expect(established.spans[0].rowIds).toEqual(
      before.entries.slice(0, 5).map((entry) => entry.rowId),
    );
    const visibleRange = { fromOrdinal: visible, toOrdinal: visible + 1 };
    const restreamed = (seated: TranscriptWindow) =>
      evictTranscriptWindowToBudget(
        complete(
          applyWindowedSnapshot(seated, after.snapshot, null, null),
          after.entries,
        ),
        direct.hydratedBytes,
        visibleRange,
        [],
      );
    const result = (window: TranscriptWindow) => ({
      bytes: window.hydratedBytes,
      events: hydratedRecords(window).events.map((entry) => entry.eventId),
      planned: planTranscriptHydration(window, visibleRange, []),
    });
    const expectedResult = {
      bytes: direct.hydratedBytes,
      events: expected,
      planned: null,
    };
    expect(result(restreamed(established))).toEqual(expectedResult);
    expect(result(restreamed(seat(established, from, to)))).toEqual(
      expectedResult,
    );

    const overlap = before.range(from, to);
    const changed = restreamed(
      applyRangeResponse(
        established,
        {
          ...overlap,
          events: overlap.events.map((event) =>
            event.eventId === expected[1]
              ? { ...event, message: "a changed body in the overlap" }
              : event,
          ),
        },
        null,
        null,
      ),
    );
    const retained = hydratedRecords(changed).events;
    expect(
      retained.find((event) => event.eventId === expected[1])?.message,
    ).toBe("a changed body in the overlap");
    expect(retained.some((event) => event.eventId === "b-ready")).toBe(true);
  },
);

it("keeps the partial later setup card off the prior complete card", () => {
  const [aStart, aReady, missing, bStart, bReady] = twoSetupWindows();
  const cStart = {
    ...bStart,
    eventId: "c-start",
    timestamp: 300,
    metadata: { workspacePath: "/third" },
  };
  const cReady = {
    ...cStart,
    type: "setup.succeeded" as const,
    eventId: "c-ready",
    timestamp: 330,
  };
  const events = [
    aStart,
    aReady,
    missing,
    bStart,
    bReady,
    { ...missing, eventId: "b-missing", timestamp: 250 },
    cStart,
    cReady,
  ];
  const reader = user("reader", 150, "reader");
  const view = publication([reader], events);
  const opening = complete(
    applyWindowedSnapshot(
      emptyTranscriptWindow(),
      {
        ...view.snapshot,
        tail: {
          fromOrdinal: view.entries.length,
          rowIds: [],
          messages: [],
          events: [],
        },
      },
      null,
      null,
    ),
    view.entries,
  );
  const wire = sliceTranscriptRange(
    view.rows,
    buildTranscriptRecordLookup(
      [],
      events.filter((entry) => entry !== cReady),
    ),
    { fromOrdinal: 0, toOrdinal: 3, maxBytes: TRANSCRIPT_RANGE_MAX_BYTES },
    null,
  );
  expect(wire.incompleteRowIds).toEqual(["reader", "setup-card:chat:2:300"]);
  const window = applyRangeResponse(
    opening,
    {
      ...view.range(0, 3),
      ...wire,
      rowIds: [...wire.rowIds],
      incompleteRowIds: [...wire.incompleteRowIds],
      messages: [...wire.messages],
      events: [...wire.events],
    },
    null,
    null,
  );
  const model = setupCardModels(window, events).find(
    (card) => card.windowIndex === 1,
  );
  expect(
    model?.model.workspaces.map((workspace) => workspace.workspacePath),
  ).toEqual(["/second"]);
  expect(
    hydratedRecords(window).events.some((entry) => entry.eventId === "c-start"),
  ).toBe(true);
});

it("keeps a live completion on the later cold equal-start setup card", () => {
  const [aStart, aReady, missing, bStart, bReady] = twoSetupWindows();
  const events = [
    aStart,
    { ...aReady, timestamp: 100 },
    { ...missing, timestamp: 100 },
    { ...bStart, timestamp: 100 },
  ];
  const view = publication(
    [
      user("reader", 99, "reader"),
      user("barrier", 300, "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES)),
      user("tail", 301, "tail"),
    ],
    events,
  );
  expect(view.snapshot.tail.rowIds).toEqual(["tail"]);
  const indexed = confirmedOpening(view);
  const held = applyRangeResponse(indexed, view.range(0, 0), null, null);
  expect(hydratedRecords(held).events.map((event) => event.eventId)).toEqual([
    "a-start",
    "a-ready",
  ]);
  expect(view.entries[2].rowId).toBe("setup-card:chat:1:100");
  const cards = (window: TranscriptWindow) =>
    setupCardModels(window, events).map((card) => ({
      window: card.windowIndex,
      isActive: card.isActive,
      workspaces: card.model.workspaces.map(
        (workspace) => workspace.workspacePath,
      ),
    }));
  const historical = { window: 0, isActive: false, workspaces: ["/first"] };
  expect(cards(held)).toEqual([historical]);

  const live = appendLiveRecords(held, { messages: [], events: [bReady] });
  expect(cards(live)).toEqual([
    historical,
    { window: 1, isActive: true, workspaces: ["/second"] },
  ]);
});

describe("passive proof during mixed setup hydration", () => {
  function indexedWithoutBodies(source: Publication): TranscriptWindow {
    return complete(
      applyWindowedSnapshot(
        emptyTranscriptWindow(),
        {
          ...source.snapshot,
          tail: {
            fromOrdinal: source.entries.length,
            rowIds: [],
            messages: [],
            events: [],
          },
        },
        null,
        null,
      ),
      source.entries,
    );
  }

  function measuredTailIsCurrent(
    window: TranscriptWindow,
    rows: readonly TranscriptListRow[],
    readerId: string,
  ): boolean {
    return measuredViewTailIsCurrent(window, rows, readerId, undefined);
  }

  function readyTailRows(
    rows: readonly TranscriptListRow[],
    view: TranscriptReadyView,
    window: TranscriptWindow,
  ): readonly TranscriptListRow[] {
    const { stretches } = transcriptReadyStretches({
      rows,
      view,
      rowCount: window.rowCount,
      skeleton: window.skeleton,
      remembered: new Map(),
    });
    return stretches[stretches.length - 1].rows;
  }

  function measuredViewTailIsCurrent(
    window: TranscriptWindow,
    rows: readonly TranscriptListRow[],
    readerId: string,
    view: TranscriptReadyView | undefined,
  ): boolean {
    const withheldRowIds = view?.withheldRowIds;
    const hidesIndexedRow = view?.hidesIndexedRow;
    const node = document.createElement("div");
    document.body.append(node);
    try {
      const elements = rows.map((row) => {
        const element = document.createElement("div");
        vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
          new DOMRect(0, 0, 400, 100),
        );
        const body = document.createElement("div");
        if (row.kind === "hydrated") {
          body.dataset.rowKey = row.key;
          body.dataset.followStamp = renderedRowStamp(row.model);
        } else if (row.kind === "placeholder" && row.unavailable === true) {
          body.dataset.followUnavailable = renderedRowStamp(row);
        }
        element.append(body);
        node.append(element);
        return element;
      });
      return renderedTailIsCurrent(
        {
          getScrollableNode: () => node,
          getState: () => ({
            data: rows,
            indexByKey: (key) => rows.findIndex((row) => row.key === key),
            keyAtIndex: (index) => rows[index].key,
            elementAtIndex: (index) => elements[index],
            sizeAtIndex: () => 100,
          }),
        },
        rows,
        readerId,
        {
          indexedRowCount: window.rowCount,
          omittedOrdinals: currentFollowOmittedOrdinals(window, withheldRowIds),
          isIndexedGapOmitted: (ordinal) =>
            currentFollowIndexGapCanBeOmitted(
              window,
              ordinal,
              view === undefined
                ? undefined
                : (entry) =>
                    view.hidesIndexedRow(entry) ||
                    hasCurrentUnavailableDeclaration(
                      window,
                      ordinal,
                      entry.rowId,
                    ),
              () => {},
            ),
          isCurrent: (row, element) => {
            const body = element.firstElementChild;
            if (body === null) return false;
            if (row.kind === "hydrated") {
              return (
                currentWindowCanProveRow(window, window, {
                  ...row,
                  hidesIndexedRow,
                }) &&
                body.getAttribute("data-row-key") === row.key &&
                body.getAttribute("data-follow-stamp") ===
                  renderedRowStamp(row.model)
              );
            }
            return (
              row.kind === "placeholder" &&
              row.unavailable === true &&
              row.provenance === "index" &&
              currentWindowCanProveUnavailable(window, window, {
                ...row,
                hidesIndexedRow,
              }) &&
              body.getAttribute("data-follow-unavailable") ===
                renderedRowStamp(row)
            );
          },
        },
      );
    } finally {
      node.remove();
    }
  }

  function setupWorkspacesIn(
    rows: readonly TranscriptListRow[],
    rowId: string,
  ) {
    const row = rows.find((entry) => entry.key === rowId);
    const segment =
      row?.kind === "hydrated" ? row.model.segments[0] : undefined;
    return segment?.kind === "setup-card"
      ? segment.model.workspaces.map(({ workspacePath, state }) => [
          workspacePath,
          state,
        ])
      : undefined;
  }

  describe("live setup after a retained lifecycle", () => {
    function restreamWithRetainedSetup(
      historical: readonly OpenChatEvent[],
      published: readonly OpenChatEvent[],
    ) {
      const reader = user(
        "reader-before-setup",
        80,
        "r".repeat(TRANSCRIPT_TAIL_MAX_BYTES),
      );
      const removed = [20, 30, 40, 50].map((timestamp) =>
        user(`removed-${timestamp}`, timestamp, "old"),
      );
      const previous = publication([...removed, reader], historical);
      const next = publication([reader], published);
      const tailOrdinal = next.entries.length - 1;
      const tail = next.entries[tailOrdinal];
      expect(next.snapshot.tail.rowIds).toEqual([tail.rowId]);
      const held = applyRangeResponse(
        indexedWithoutBodies(previous),
        previous.range(removed.length, removed.length + 1),
        null,
        null,
      );
      const epoch = EPOCH + 1;
      const open = (window: TranscriptWindow) =>
        applyRangeResponse(
          applySkeletonChunk(
            applyWindowedSnapshot(
              window,
              { ...next.snapshot, epoch },
              null,
              null,
            ),
            {
              epoch,
              fromOrdinal: 0,
              entries: [...next.entries],
              isFinal: true,
            },
          ),
          { ...next.range(tailOrdinal, tailOrdinal), epoch },
          null,
          null,
        );
      return {
        cold: open(emptyTranscriptWindow()),
        warm: open(held),
        tailId: tail.rowId,
        tailOrdinal,
        reader,
        epoch,
      };
    }

    it("keeps a genuine live rebind visible until the index names it", () => {
      const [aStart, aReady, missing, bStart, bReady] = twoSetupWindows();
      const historical = [
        { ...aStart, type: "setup.creating" as const },
        { ...aReady, message: "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES) },
        { ...bReady, eventId: "a-second-ready", timestamp: 130 },
      ];
      const published = [
        ...historical,
        missing,
        { ...bStart, metadata: { workspacePath: "/third" } },
        bReady,
        {
          ...bStart,
          eventId: "b-added-first",
          timestamp: 230,
          metadata: { workspacePath: "/first" },
        },
      ];
      const rebind = { ...bStart, eventId: "second-rebind", timestamp: 250 };
      const authoritative = partitionSetupCardWindows([...published, rebind]);
      expect(authoritative.map((card) => card.events.at(-1)?.eventId)).toEqual([
        "a-second-ready",
        "b-added-first",
        rebind.eventId,
      ]);
      const { cold, warm, tailId } = restreamWithRetainedSetup(
        historical,
        published,
      );
      expect(
        hydratedRecords(warm).events.map(({ eventId }) => eventId),
      ).toEqual([
        "b-start",
        "b-ready",
        "b-added-first",
        "a-start",
        "a-ready",
        "a-second-ready",
      ]);
      expect(
        measuredTailIsCurrent(
          warm,
          setupTranscriptRows(warm, published),
          tailId,
        ),
      ).toBe(true);

      const rebindId = setupCardRowId("chat", 2, rebind.timestamp);
      const inspect = (window: TranscriptWindow) => {
        const current = appendLiveRecords(window, {
          messages: [],
          events: [rebind],
        });
        const rows = setupTranscriptRows(current, published);
        return {
          activeWorkspaces: setupWorkspacesIn(rows, tailId),
          rebindWorkspaces: setupWorkspacesIn(rows, rebindId) ?? null,
          proof: measuredTailIsCurrent(current, rows, tailId),
        };
      };
      const expected = {
        activeWorkspaces: [
          ["/third", "setting-up"],
          ["/second", "ready"],
          ["/first", "setting-up"],
        ],
        rebindWorkspaces: [["/second", "setting-up"]],
        proof: false,
      };
      expect(inspect(cold)).toEqual(expected);
      expect(inspect(warm)).toEqual(expected);
    });

    it.each([100, 200])(
      "keeps a live workspace on the active setup card starting at %i",
      (start) => {
        const [aStart, aReady, missing, rawBStart] = twoSetupWindows();
        const historical = [
          { ...aStart, type: "setup.creating" as const },
          {
            ...aReady,
            timestamp: aStart.timestamp,
            message: "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES),
          },
        ];
        const bStart = { ...rawBStart, timestamp: start };
        const published = [
          ...historical,
          { ...missing, timestamp: aStart.timestamp },
          bStart,
        ];
        const added = {
          ...bStart,
          eventId: "b-added-first",
          metadata: { workspacePath: "/first" },
        };
        const latest = [...published, added];
        expect(
          partitionSetupCardWindows(latest).map((card) =>
            card.events.map(({ eventId }) => eventId),
          ),
        ).toEqual([
          ["a-start", "a-ready"],
          ["b-start", "b-added-first"],
        ]);
        const { cold, warm, tailId, tailOrdinal, reader, epoch } =
          restreamWithRetainedSetup(historical, published);
        expect(
          hydratedRecords(warm).events.map(({ eventId }) => eventId),
        ).toEqual(["b-start", "a-start", "a-ready"]);
        const append = (window: TranscriptWindow) =>
          appendLiveRecords(window, { messages: [], events: [added] });
        const current = append(warm);
        const refreshed = applyRangeResponse(
          current,
          {
            ...publication([reader], latest).range(tailOrdinal, tailOrdinal),
            epoch,
          },
          null,
          null,
        );
        const inspect = (window: TranscriptWindow) => {
          const rows = setupTranscriptRows(window, published);
          return {
            activeWorkspaces: setupWorkspacesIn(rows, tailId),
            unplaced: rows
              .filter((row) => row.ordinal === null)
              .map(({ key }) => key),
            proof: measuredTailIsCurrent(window, rows, tailId),
          };
        };
        const expected = {
          activeWorkspaces: [
            ["/second", "setting-up"],
            ["/first", "setting-up"],
          ],
          unplaced: [],
          proof: true,
        };
        expect(inspect(append(cold))).toEqual(expected);
        expect(inspect(refreshed)).toEqual(expected);
        expect(inspect(current)).toEqual(expected);
      },
    );
  });

  it("keeps the complete earlier card's completion through a later card's partial serve", () => {
    const [aStart, aReady, missing, bStart, bReady] = twoSetupWindows();
    const events = [
      aStart,
      { ...aReady, timestamp: bStart.timestamp },
      { ...missing, timestamp: bStart.timestamp },
      bStart,
      bReady,
    ];
    const view = publication([], events);
    const [aRow, bRow] = view.entries;
    const partial = rangeReply(
      view.rows,
      buildTranscriptRecordLookup([], events.slice(0, -1)),
      0,
      1,
    );
    expect(partial.incompleteRowIds).toEqual([bRow.rowId]);
    expect(partial.events.map((record) => record.eventId)).toEqual([
      "a-start",
      "a-ready",
      "b-start",
    ]);
    const mixed = applyRangeResponse(
      indexedWithoutBodies(view),
      partial,
      null,
      null,
    );
    const mixedRows = setupTranscriptRows(mixed, events);
    const earlierWorkspaces = [["/first", "ready"]];
    expect
      .soft(measuredTailIsCurrent(mixed, mixedRows, aRow.rowId))
      .toBe(false);
    expect
      .soft(setupWorkspacesIn(mixedRows, aRow.rowId))
      .toEqual(earlierWorkspaces);

    const covered = { fromOrdinal: 0, toOrdinal: 2 };
    const missingEarlier = rangeReply(
      view.rows,
      buildTranscriptRecordLookup(
        [],
        events.filter((entry) => entry.eventId !== aReady.eventId),
      ),
      0,
      0,
    );
    expect(missingEarlier.incompleteRowIds).toEqual([aRow.rowId]);
    const retry = applyRangeResponse(mixed, missingEarlier, null, null);
    expect(planPassiveFollowBodyRefresh(retry, covered)).toBeNull();
    expect(planTranscriptHydration(retry, covered, [])).toBeNull();

    const later = applyRangeResponse(mixed, view.range(1, 1), null, null);
    const laterRows = setupTranscriptRows(later, events);
    expect
      .soft(setupWorkspacesIn(laterRows, aRow.rowId))
      .toEqual(earlierWorkspaces);
    expect
      .soft(setupWorkspacesIn(laterRows, bRow.rowId))
      .toEqual([["/second", "ready"]]);

    expect(measuredTailIsCurrent(later, laterRows, aRow.rowId)).toBe(true);
  });

  it("keeps the later equal-start card in the measured suffix when the earlier card is partial", () => {
    const [aStart, aReady, missing, bStart] = twoSetupWindows();
    const events = [
      aStart,
      { ...aReady, timestamp: 100 },
      { ...missing, timestamp: 100 },
      { ...bStart, timestamp: 100 },
    ];
    const reader = user("reader", 99, "reader");
    const tail = user("tail", 301, "tail");
    const messages = [reader, tail];
    const view = publication(messages, events);
    const earlierId = setupCardRowId("chat", 0, 100);
    const laterId = setupCardRowId("chat", 1, 100);
    const partial = rangeReply(
      view.rows,
      buildTranscriptRecordLookup(
        messages,
        events.filter((entry) => entry.eventId !== aReady.eventId),
      ),
      0,
      3,
    );
    expect(partial.rowIds).toEqual([
      earlierId,
      reader.messageId,
      laterId,
      tail.messageId,
    ]);
    expect(partial.incompleteRowIds).toEqual([earlierId]);
    expect(partial.events.map((record) => record.eventId)).toEqual([
      "a-start",
      "b-start",
    ]);
    const mixed = applyRangeResponse(
      indexedWithoutBodies(view),
      partial,
      null,
      null,
    );
    const mixedRows = setupTranscriptRows(mixed, events);
    expect
      .soft(measuredTailIsCurrent(mixed, mixedRows, reader.messageId))
      .toBe(false);
    const readerIndex = mixedRows.findIndex(
      (row) => row.key === reader.messageId,
    );
    expect
      .soft(mixedRows.slice(readerIndex).map((row) => row.key))
      .toEqual([reader.messageId, laterId, tail.messageId]);
    const laterWorkspaces = [["/second", "setting-up"]];
    expect.soft(setupWorkspacesIn(mixedRows, laterId)).toEqual(laterWorkspaces);
    const laterRange = { fromOrdinal: 2, toOrdinal: 3 };
    expect
      .soft(
        planPassiveFollowBodyRefresh(mixed, {
          fromOrdinal: 1,
          toOrdinal: view.entries.length,
        }),
      )
      .toEqual(laterRange);

    const confirmed = applyRangeResponse(
      mixed,
      view.range(laterRange.fromOrdinal, laterRange.toOrdinal - 1),
      null,
      null,
    );
    const confirmedRows = setupTranscriptRows(confirmed, events);
    expect(setupWorkspacesIn(confirmedRows, laterId)).toEqual(laterWorkspaces);
    expect(
      measuredTailIsCurrent(confirmed, confirmedRows, reader.messageId),
    ).toBe(true);
  });

  it("keeps surplus from a retained stale range off the confirmed tail card", () => {
    const worktreeEvent = (
      id: string,
      type: OpenChatEvent["type"],
      timestamp: number,
      workspacePath: string,
    ) =>
      event({ id, type, timestamp, turnId: null, metadata: { workspacePath } });
    const events = [
      ...twoSetupWindows(),
      worktreeEvent("b-missing", "worktree.missing", 240, "/second"),
      worktreeEvent("c-start", "setup.running", 300, "/third"),
      worktreeEvent("c-ready", "setup.succeeded", 400, "/third"),
      worktreeEvent("c-missing", "worktree.missing", 400, "/third"),
      worktreeEvent("d-start", "setup.running", 400, "/fourth"),
      worktreeEvent("d-ready", "setup.succeeded", 420, "/fourth"),
    ];
    const middle = user("middle", 260, "Before");
    const view = publication([middle], events);
    const [earlier, , , incomplete, tail] = view.entries;
    const firstPartial = rangeReply(
      view.rows,
      buildTranscriptRecordLookup(
        [middle],
        events.filter(({ eventId }) => eventId !== "c-start"),
      ),
      1,
      3,
    );
    expect(firstPartial.incompleteRowIds).toEqual([incomplete.rowId]);
    const confirmedTail = applyRangeResponse(
      indexedWithoutBodies(view),
      view.range(4, 4),
      null,
      null,
    );
    const held = applyRangeResponse(confirmedTail, firstPartial, null, null);

    // The message still draws from the stale span after the card is re-served.
    const edited = user(middle.messageId, middle.timestamp, "After");
    const updated = publication([edited], events);
    const stale = applyIndexChange(held, {
      epoch: EPOCH,
      indexRevision: held.indexRevision + 1,
      rowCount: updated.entries.length,
      changes: [
        {
          type: "updated",
          entries: [{ ordinal: 2, entry: updated.entries[2] }],
        },
      ],
      activeTurnId: null,
    });
    const secondPartial = rangeReply(
      updated.rows,
      buildTranscriptRecordLookup(
        [edited],
        events.filter(({ eventId }) => eventId !== "a-ready"),
      ),
      0,
      1,
    );
    expect(secondPartial.incompleteRowIds).toEqual([earlier.rowId]);
    const newest = applyRangeResponse(stale, secondPartial, null, null);
    const rows = setupTranscriptRows(newest, events);
    expect(rows.find((row) => row.key === middle.messageId)?.kind).toBe(
      "hydrated",
    );
    expect({
      workspaces: setupWorkspacesIn(rows, tail.rowId),
      proven: measuredTailIsCurrent(newest, rows, tail.rowId),
    }).toEqual({
      workspaces: [["/fourth", "ready"]],
      proven: true,
    });
  });

  it("keeps an earlier card's ownership when a complete inline tail overtakes the index", () => {
    const [aStart, aReady, missing, bStart, bReady] = twoSetupWindows();
    const earlierEvents = [
      aStart,
      { ...aReady, timestamp: bStart.timestamp },
      { ...missing, timestamp: bStart.timestamp },
      bStart,
      bReady,
    ];
    const bAdded = event({
      id: "b-added",
      type: "setup.running",
      timestamp: 230,
      turnId: null,
      metadata: { workspacePath: "/third" },
    });
    const events = [...earlierEvents, bAdded];
    const earlier = publication([], earlierEvents);
    const current = publication([], events);
    const [aRow, bRow] = current.entries;
    expect(current.snapshot.tail.rowIds).toEqual([aRow.rowId, bRow.rowId]);
    expect(current.snapshot.tail.incompleteRowIds).toEqual([]);
    expect(bRow.bodyDigest).not.toBe(earlier.entries[1].bodyDigest);
    const stale = complete(
      applyWindowedSnapshot(
        emptyTranscriptWindow(),
        current.snapshot,
        null,
        null,
      ),
      earlier.entries,
    );
    const staleRows = setupTranscriptRows(stale, events);
    const laterWorkspaces = [
      ["/second", "ready"],
      ["/third", "setting-up"],
    ];
    expect
      .soft(measuredTailIsCurrent(stale, staleRows, aRow.rowId))
      .toBe(false);
    expect
      .soft(setupWorkspacesIn(staleRows, aRow.rowId))
      .toEqual([["/first", "ready"]]);
    expect
      .soft(setupWorkspacesIn(staleRows, bRow.rowId))
      .toEqual(laterWorkspaces);

    const updated = applyIndexChange(stale, {
      epoch: EPOCH,
      indexRevision: stale.indexRevision + 1,
      rowCount: current.entries.length,
      changes: [{ type: "updated", entries: [{ ordinal: 1, entry: bRow }] }],
      activeTurnId: null,
    });
    expect(updated.skeleton[1]?.bodyDigest).toBe(bRow.bodyDigest);
    const later = applyRangeResponse(updated, current.range(1, 1), null, null);
    const confirmed = applyRangeResponse(
      later,
      current.range(0, 0),
      null,
      null,
    );
    const confirmedRows = setupTranscriptRows(confirmed, events);
    expect(setupWorkspacesIn(confirmedRows, aRow.rowId)).toEqual([
      ["/first", "ready"],
    ]);
    expect(setupWorkspacesIn(confirmedRows, bRow.rowId)).toEqual(
      laterWorkspaces,
    );
    expect(measuredTailIsCurrent(confirmed, confirmedRows, aRow.rowId)).toBe(
      true,
    );
  });

  describe("coalesced partial setup ranges", () => {
    const confirmedEvents = [
      "b-start",
      "b-ready",
      "c-start",
      "c-ready",
      "e-start",
      "e-ready",
    ];
    const tailWorkspaces = [["/fifth", "ready"]];

    function heldEventIds(window: TranscriptWindow): string[] {
      return hydratedRecords(window)
        .events.map((record) => record.eventId)
        .sort();
    }

    function rowBodyIsCurrent(
      window: TranscriptWindow,
      rows: readonly TranscriptListRow[],
      rowId: string,
    ): boolean {
      const row = rows.find((entry) => entry.key === rowId);
      return (
        row?.kind === "hydrated" &&
        currentWindowCanProveRow(window, window, row)
      );
    }

    function coalescedRanges() {
      const [aStart, aReady, aMissing, bStart, bReady] = twoSetupWindows();
      const setupEvent = (
        id: string,
        type: OpenChatEvent["type"],
        timestamp: number,
        workspacePath: string,
      ) =>
        event({
          id,
          type,
          timestamp,
          turnId: null,
          metadata: { workspacePath },
        });
      const events = [
        aStart,
        aReady,
        aMissing,
        bStart,
        bReady,
        setupEvent("b-missing", "worktree.missing", 260, "/second"),
        setupEvent("c-start", "setup.running", 300, "/third"),
        setupEvent("c-ready", "setup.succeeded", 320, "/third"),
        setupEvent("c-missing", "worktree.missing", 330, "/third"),
        setupEvent("d-start", "setup.running", 350, "/fourth"),
        setupEvent("d-ready", "setup.succeeded", 400, "/fourth"),
        setupEvent("d-missing", "worktree.missing", 400, "/fourth"),
        setupEvent("e-start", "setup.running", 400, "/fifth"),
        setupEvent("e-ready", "setup.succeeded", 420, "/fifth"),
      ];
      const view = publication([], events);
      const [a, b, c, d, e] = view.entries;
      const partialRange = (
        fromOrdinal: number,
        toOrdinal: number,
        missingEventId: string,
      ) =>
        rangeReply(
          view.rows,
          buildTranscriptRecordLookup(
            [],
            events.filter((record) => record.eventId !== missingEventId),
          ),
          fromOrdinal,
          toOrdinal,
        );
      const earlier = partialRange(0, 1, aReady.eventId);
      const later = partialRange(2, 3, "d-start");
      expect(earlier.incompleteRowIds).toEqual([a.rowId]);
      expect(later.incompleteRowIds).toEqual([d.rowId]);
      expect(earlier.events.map((record) => record.eventId)).toEqual([
        "a-start",
        "b-start",
        "b-ready",
      ]);
      expect(later.events.map((record) => record.eventId)).toEqual([
        "c-start",
        "c-ready",
        "d-ready",
      ]);

      const tail = applyRangeResponse(
        indexedWithoutBodies(view),
        view.range(4, 4),
        null,
        null,
      );
      const right = applyRangeResponse(tail, later, null, null);
      expect(
        setupWorkspacesIn(setupTranscriptRows(right, events), e.rowId),
      ).toEqual(tailWorkspaces);
      const mixed = applyRangeResponse(right, earlier, null, null);
      expect(mixed.spans.map((span) => span.rowIds)).toEqual([
        [b.rowId, c.rowId],
        [e.rowId],
      ]);
      return { view, events, partialRange, mixed };
    }

    it.each([
      {
        first: "B",
        firstOrdinal: 1,
        waitingOrdinal: 2,
        remainingSurplus: "d-ready",
      },
      {
        first: "C",
        firstOrdinal: 2,
        waitingOrdinal: 1,
        remainingSurplus: "a-start",
      },
    ])(
      "keeps the confirmed tail correct when $first is repaired before its neighbor",
      ({ firstOrdinal, waitingOrdinal, remainingSurplus }) => {
        const { view, events, mixed } = coalescedRanges();
        const [, b, c, , e] = view.entries;
        const rows = setupTranscriptRows(mixed, events);
        expect(heldEventIds(mixed)).toEqual(
          [...confirmedEvents, "a-start", "d-ready"].sort(),
        );
        expect.soft(setupWorkspacesIn(rows, e.rowId)).toEqual(tailWorkspaces);
        expect(measuredTailIsCurrent(mixed, rows, e.rowId)).toBe(true);
        expect(measuredTailIsCurrent(mixed, rows, b.rowId)).toBe(false);

        const firstConfirmed = applyRangeResponse(
          mixed,
          view.range(firstOrdinal, firstOrdinal),
          null,
          null,
        );
        const firstRows = setupTranscriptRows(firstConfirmed, events);
        expect
          .soft(heldEventIds(firstConfirmed))
          .toEqual([...confirmedEvents, remainingSurplus].sort());
        expect(
          rowBodyIsCurrent(
            firstConfirmed,
            firstRows,
            view.entries[firstOrdinal].rowId,
          ),
        ).toBe(true);
        const waitingRow = view.entries[waitingOrdinal].rowId;
        expect(rowBodyIsCurrent(firstConfirmed, firstRows, waitingRow)).toBe(
          false,
        );
        expect(
          planPassiveFollowBodyRefresh(firstConfirmed, {
            fromOrdinal: 1,
            toOrdinal: view.entries.length,
          }),
        ).toEqual({
          fromOrdinal: waitingOrdinal,
          toOrdinal: waitingOrdinal + 1,
        });
        expect
          .soft(setupWorkspacesIn(firstRows, e.rowId))
          .toEqual(tailWorkspaces);
        expect(measuredTailIsCurrent(firstConfirmed, firstRows, e.rowId)).toBe(
          true,
        );
        expect(measuredTailIsCurrent(firstConfirmed, firstRows, b.rowId)).toBe(
          false,
        );
        expect(measuredTailIsCurrent(firstConfirmed, firstRows, c.rowId)).toBe(
          firstOrdinal === 2,
        );

        const confirmed = applyRangeResponse(
          firstConfirmed,
          view.range(waitingOrdinal, waitingOrdinal),
          null,
          null,
        );
        const confirmedRows = setupTranscriptRows(confirmed, events);
        expect(heldEventIds(confirmed)).toEqual([...confirmedEvents].sort());
        expect(setupWorkspacesIn(confirmedRows, b.rowId)).toEqual([
          ["/second", "ready"],
        ]);
        expect(setupWorkspacesIn(confirmedRows, c.rowId)).toEqual([
          ["/third", "ready"],
        ]);
        expect(setupWorkspacesIn(confirmedRows, e.rowId)).toEqual(
          tailWorkspaces,
        );
        expect(measuredTailIsCurrent(confirmed, confirmedRows, b.rowId)).toBe(
          true,
        );
      },
    );

    it("retires the old surplus when a new partial range serves the same cards", () => {
      const { view, events, mixed, partialRange } = coalescedRanges();
      const [, b, c, d, e] = view.entries;
      const replacement = partialRange(2, 3, "d-ready");
      expect(replacement.incompleteRowIds).toEqual([d.rowId]);
      expect(replacement.events.map((record) => record.eventId)).toEqual([
        "c-start",
        "c-ready",
        "d-start",
      ]);

      const replaced = applyRangeResponse(mixed, replacement, null, null);
      expect(replaced.records.events.has("d-ready")).toBe(false);
      const rows = setupTranscriptRows(replaced, events);
      expect
        .soft(heldEventIds(replaced))
        .toEqual([...confirmedEvents, "a-start", "d-start"].sort());
      expect(rowBodyIsCurrent(replaced, rows, b.rowId)).toBe(false);
      expect(rowBodyIsCurrent(replaced, rows, c.rowId)).toBe(false);
      expect.soft(setupWorkspacesIn(rows, e.rowId)).toEqual(tailWorkspaces);
      expect(measuredTailIsCurrent(replaced, rows, e.rowId)).toBe(true);
    });
  });

  describe("positional tails across skeleton chunks", () => {
    it.each(["fuller", "shorter"] as const)(
      "keeps the %s positional tail when its second card is renamed in a later production-sized chunk",
      (mode) => {
        const fork = event({
          id: "forked",
          type: "chat.forked",
          timestamp: 1,
          turnId: null,
          metadata: null,
        });
        const oldEvents = [fork, ...twoSetupWindows()];
        const newEvents = oldEvents.map((record) =>
          record.eventId === "b-start"
            ? { ...record, eventId: "replacement-b-start", timestamp: 201 }
            : record,
        );
        const history = Array.from({ length: 1_200 }, (_, index) =>
          user(`history-${index}`, 50, "small history ".repeat(8)),
        );
        const cut = chunkRowSkeleton(
          publication(history, []).entries,
          SKELETON_CHUNK_MAX_BYTES,
        )[0].entries.length;
        const displaced = mode === "shorter";
        const prefix = history.slice(0, cut - (displaced ? 5 : 0));
        const divider = (text: string) => user("before-both-cards", 90, text);
        const interstitial = displaced
          ? Array.from({ length: 10 }, (_, index) =>
              user(`page-${index}`, 95, "short"),
            )
          : [];
        const old = publication(
          [...prefix, divider("short"), ...interstitial],
          oldEvents,
        );
        const fresh = publication(
          [
            ...prefix,
            divider(
              displaced ? "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES) : "short",
            ),
            ...interstitial,
          ],
          newEvents,
        );
        const firstOrdinal = fresh.entries.length - 2;
        const lastOrdinal = fresh.entries.length - 1;
        expect(fresh.entries[firstOrdinal].rowId).toBe(
          old.entries[firstOrdinal].rowId,
        );
        expect(fresh.entries[lastOrdinal].rowId).not.toBe(
          old.entries[lastOrdinal].rowId,
        );

        const chunks = chunkRowSkeleton(
          fresh.entries,
          SKELETON_CHUNK_MAX_BYTES,
        );
        expect(chunks).toHaveLength(2);
        expect(chunks[1].fromOrdinal).toBeGreaterThan(
          fresh.snapshot.tail.fromOrdinal,
        );
        expect(chunks[1].fromOrdinal).toBeLessThanOrEqual(lastOrdinal);
        expect(
          fresh.snapshot.tail.fromOrdinal > old.snapshot.tail.fromOrdinal,
        ).toBe(displaced);

        const oldWindow = confirmedOpening(old);
        const { rowIds: declared, ...tail } = fresh.snapshot.tail;
        expect(declared).toContain(fresh.entries[lastOrdinal].rowId);
        const restarted = applyWindowedSnapshot(
          oldWindow,
          { ...fresh.snapshot, tail },
          null,
          null,
        );
        const nameOfLastOrdinal = (window: TranscriptWindow) =>
          window.spans
            .filter((span) => span.fromOrdinal <= lastOrdinal)
            .map((span) => span.rowIds.at(lastOrdinal - span.fromOrdinal))
            .find((rowId) => rowId !== undefined);
        const initialName = nameOfLastOrdinal(restarted);
        const first = applySkeletonChunk(restarted, {
          epoch: EPOCH,
          ...chunks[0],
          entries: [...chunks[0].entries],
        });
        const prematurelyNamed = nameOfLastOrdinal(first);
        const finished = applySkeletonChunk(first, {
          epoch: EPOCH,
          ...chunks[1],
          entries: [...chunks[1].entries],
        });
        const rows = setupTranscriptRows(finished, newEvents);
        const id = fresh.entries[lastOrdinal].rowId;
        const fetched = applyRangeResponse(
          finished,
          fresh.range(firstOrdinal, lastOrdinal),
          null,
          null,
        );
        expect(
          measuredTailIsCurrent(
            fetched,
            setupTranscriptRows(fetched, newEvents),
            id,
          ),
        ).toBe(true);
        expect({
          initialName,
          prematurelyNamed,
          currentBody: setupWorkspacesIn(rows, id) ?? null,
          requiredHydration: planTranscriptHydration(
            finished,
            {
              fromOrdinal: firstOrdinal,
              toOrdinal: lastOrdinal + 1,
            },
            [],
          ),
          measured: measuredTailIsCurrent(finished, rows, id),
        }).toEqual({
          initialName: "",
          prematurelyNamed: "",
          currentBody: [["/second", "ready"]],
          requiredHydration: null,
          measured: true,
        });
      },
    );
  });

  it("keeps an unchanged and measured prefix current when a growing positional card makes the tail shorter", () => {
    const earlierEvents = twoSetupWindows();
    const updatedEvents = earlierEvents.map((record) =>
      record.eventId === "b-ready"
        ? {
            ...record,
            eventId: "b-current-completion",
            metadata: {
              workspacePath: "/second",
              output: "x".repeat(120_000),
            },
          }
        : record,
    );
    const reader = user("previously-measured-reader", 160, "r".repeat(160_000));
    const earlier = publication([reader], earlierEvents);
    const updated = publication([reader], updatedEvents);
    expect(earlier.snapshot.tail.fromOrdinal).toBe(0);
    expect(updated.snapshot.tail.fromOrdinal).toBe(2);
    expect(updated.entries[1]).toEqual(earlier.entries[1]);
    expect(updated.entries[2].rowId).toBe(earlier.entries[2].rowId);
    expect(updated.entries[2].bodyDigest).not.toBe(
      earlier.entries[2].bodyDigest,
    );

    const oldWindow = confirmedOpening(earlier);
    expect(
      measuredTailIsCurrent(
        oldWindow,
        setupTranscriptRows(oldWindow, earlierEvents),
        reader.messageId,
      ),
    ).toBe(true);
    const { rowIds, ...tail } = updated.snapshot.tail;
    expect(rowIds).toEqual([updated.entries[2].rowId]);
    const indexed = complete(
      applyWindowedSnapshot(
        oldWindow,
        { ...updated.snapshot, tail },
        null,
        null,
      ),
      updated.entries,
    );
    const current = applyRangeResponse(
      indexed,
      updated.range(2, 2),
      null,
      null,
    );
    const rows = setupTranscriptRows(current, updatedEvents);
    expect(rows.find((row) => row.key === reader.messageId)?.kind).toBe(
      "hydrated",
    );
    expect(measuredTailIsCurrent(current, rows, updated.entries[2].rowId)).toBe(
      true,
    );
    expect({
      proofFromUnchangedReader: measuredTailIsCurrent(
        current,
        rows,
        reader.messageId,
      ),
      visibleRangeRequest: planTranscriptHydration(
        current,
        { fromOrdinal: 1, toOrdinal: 3 },
        [],
      ),
    }).toEqual({
      proofFromUnchangedReader: true,
      visibleRangeRequest: null,
    });
  });

  it("accounts for a complete positional suffix row next to a declared unavailable final row", () => {
    const reader = user("measured-large-reader", 10, "r".repeat(1_100_000));
    const message = user("current-small-prompt", 20, "A complete current row");
    const missing = user(
      "declared-unavailable",
      30,
      "This row was not returned",
    );
    const view = publication([reader, message, missing], []);
    const initial = applyRangeResponse(
      confirmedOpening(view),
      view.range(0, 0),
      null,
      null,
    );
    expect(initial.spans.map((span) => span.rowIds)).toEqual([
      [reader.messageId],
      [message.messageId, missing.messageId],
    ]);
    expect(
      measuredTailIsCurrent(
        initial,
        setupTranscriptRows(initial, []),
        reader.messageId,
      ),
    ).toBe(true);
    const { rowIds, ...partial } = sliceTranscriptTail(
      view.rows,
      buildTranscriptRecordLookup([reader, message], []),
      TRANSCRIPT_TAIL_MAX_BYTES,
      null,
    );
    expect(rowIds).toEqual([message.messageId, missing.messageId]);
    expect(partial.incompleteRowIds).toEqual([missing.messageId]);
    const positional = openChatTranscriptWindowSchema.parse(partial);
    expect(positional.rowIds).toBeUndefined();
    const inspect = (next: TranscriptWindow) => {
      const rows = setupTranscriptRows(next, []);
      return {
        measured: measuredTailIsCurrent(next, rows, reader.messageId),
        declared: next.unavailableRowIds,
        planned: planTranscriptHydration(
          next,
          { fromOrdinal: 1, toOrdinal: 3 },
          [],
        ),
        rows: rows.map((row) =>
          row.kind === "placeholder"
            ? [row.key, row.kind, row.unavailable ?? false]
            : [row.key, row.kind],
        ),
      };
    };
    const expected = {
      measured: true,
      declared: [missing.messageId],
      planned: null,
      rows: [
        [reader.messageId, "hydrated"],
        [message.messageId, "hydrated"],
        [missing.messageId, "placeholder", true],
      ],
    };
    const snapshot = (
      tail: OpenChatTranscriptWindow,
      indexRevision: null | number,
    ) =>
      applyWindowedSnapshot(
        initial,
        { ...view.snapshot, tail, indexRevision },
        null,
        null,
      );
    const named = snapshot({ ...positional, rowIds: [...rowIds] }, null);
    const staged = snapshot(positional, null);
    expect(inspect(complete(named, view.entries))).toEqual(expected);
    expect(inspect(snapshot(positional, initial.indexRevision))).toEqual(
      expected,
    );
    expect(inspect(complete(staged, view.entries))).toEqual(expected);

    const { rowIds: allUnavailableIds, ...allUnavailable } =
      sliceTranscriptTail(
        view.rows,
        buildTranscriptRecordLookup([reader], []),
        TRANSCRIPT_TAIL_MAX_BYTES,
        null,
      );
    expect(allUnavailableIds).toEqual([message.messageId, missing.messageId]);
    expect(allUnavailable.messages).toEqual([]);
    expect(
      inspect(
        complete(
          snapshot(openChatTranscriptWindowSchema.parse(allUnavailable), null),
          view.entries,
        ),
      ),
    ).toEqual({
      measured: true,
      declared: [message.messageId, missing.messageId],
      planned: null,
      rows: [
        [reader.messageId, "hydrated"],
        [message.messageId, "placeholder", true],
        [missing.messageId, "placeholder", true],
      ],
    });

    const prefix = applySkeletonChunk(staged, {
      epoch: EPOCH,
      fromOrdinal: 0,
      isFinal: false,
      entries: view.entries.slice(0, 2),
    });
    const updated = applyRangeResponse(prefix, view.range(2, 2), null, null);
    const finished = applySkeletonChunk(updated, {
      epoch: EPOCH,
      fromOrdinal: 2,
      isFinal: true,
      entries: [view.entries[2]],
    });
    expect(inspect(finished)).toEqual({
      measured: true,
      declared: [],
      planned: null,
      rows: [
        [reader.messageId, "hydrated"],
        [message.messageId, "hydrated"],
        [missing.messageId, "hydrated"],
      ],
    });

    const replacement = user(
      "renamed-final-prompt",
      missing.timestamp,
      "Current identity",
    );
    const renamed = publication([reader, message, replacement], []);
    expect(inspect(complete(staged, renamed.entries))).toEqual({
      measured: false,
      declared: [],
      planned: { fromOrdinal: 2, toOrdinal: 3 },
      rows: [
        [reader.messageId, "hydrated"],
        [message.messageId, "hydrated"],
        [replacement.messageId, "placeholder", false],
      ],
    });
  });

  it("expires staged positional absence when a newer digest names the same row", () => {
    const reader = user("absence-reader", 10, "r".repeat(1_100_000));
    const prompt = user("absence-prompt", 20, "A complete suffix prompt");
    const missing = user("absence-final", 30, "Old body");
    const replacement = user(missing.messageId, missing.timestamp, "New body");
    const old = publication([reader, prompt, missing], []);
    const current = publication([reader, prompt, replacement], []);
    const initial = applyRangeResponse(
      confirmedOpening(old),
      old.range(0, 0),
      null,
      null,
    );
    const { rowIds, ...partial } = sliceTranscriptTail(
      old.rows,
      buildTranscriptRecordLookup([reader, prompt], []),
      TRANSCRIPT_TAIL_MAX_BYTES,
      null,
    );
    expect(rowIds).toEqual([prompt.messageId, missing.messageId]);
    expect(partial.incompleteRowIds).toEqual([missing.messageId]);
    expect(current.entries[2].rowId).toBe(old.entries[2].rowId);
    expect(current.entries[2].bodyDigest).not.toBe(old.entries[2].bodyDigest);
    const positional = openChatTranscriptWindowSchema.parse(partial);
    const stage = (tail: OpenChatTranscriptWindow) =>
      applyWindowedSnapshot(initial, { ...old.snapshot, tail }, null, null);
    const inspect = (window: TranscriptWindow) => {
      const rows = setupTranscriptRows(window, []);
      return {
        measured: measuredTailIsCurrent(window, rows, reader.messageId),
        absent: window.unavailableRowIds,
        target: rows.find((row) => row.key === missing.messageId)?.kind,
        planned: planTranscriptHydration(
          window,
          { fromOrdinal: 2, toOrdinal: 3 },
          [],
        ),
      };
    };
    const unchanged = complete(stage(positional), old.entries);
    expect(inspect(unchanged)).toEqual({
      measured: true,
      absent: [missing.messageId],
      target: "placeholder",
      planned: null,
    });
    const expected = {
      measured: false,
      absent: [],
      target: "placeholder",
      planned: { fromOrdinal: 2, toOrdinal: 3 },
    };
    expect(
      inspect(
        complete(
          stage({ ...positional, rowIds: [...rowIds] }),
          current.entries,
        ),
      ),
    ).toEqual(expected);
    const updated = complete(stage(positional), current.entries);
    const repaired = applyRangeResponse(
      updated,
      current.range(2, 2),
      null,
      null,
    );
    expect(inspect(repaired)).toEqual({
      measured: true,
      absent: [],
      target: "hydrated",
      planned: null,
    });
    expect(inspect(updated)).toEqual(expected);
  });

  it("withholds staged positional absence overtaken by a turn write", () => {
    const reader = user("absence-writer-reader", 10, "r".repeat(1_100_000));
    const prompt = user(
      "absence-writer-prompt",
      20,
      "A complete suffix prompt",
    );
    const answer = {
      ...assistant(30),
      blocks: [textBlock("old-answer", 30, "Old answer")],
    };
    if (answer.turnId === null) throw new Error("expected turn id");
    const view = publication([reader, prompt, answer], []);
    const initial = applyRangeResponse(
      confirmedOpening(view),
      view.range(0, 0),
      null,
      null,
    );
    const { rowIds, ...partial } = sliceTranscriptTail(
      view.rows,
      buildTranscriptRecordLookup([reader, prompt], []),
      TRANSCRIPT_TAIL_MAX_BYTES,
      null,
    );
    expect(rowIds).toEqual([prompt.messageId, view.entries[2].rowId]);
    expect(partial.incompleteRowIds).toEqual([view.entries[2].rowId]);
    const positional = openChatTranscriptWindowSchema.parse(partial);
    const stage = (tail: OpenChatTranscriptWindow) =>
      applyWindowedSnapshot(initial, { ...view.snapshot, tail }, null, null);
    const measured = (window: TranscriptWindow) =>
      measuredTailIsCurrent(
        window,
        setupTranscriptRows(window, []),
        reader.messageId,
      );
    const named = stage({ ...positional, rowIds: [...rowIds] });
    expect(
      measured(
        complete(
          withholdUnavailableProofForTurn(named, answer.turnId),
          view.entries,
        ),
      ),
    ).toBe(false);
    const staged = stage(positional);
    expect(measured(complete(staged, view.entries))).toBe(true);
    expect(
      measured(
        complete(
          withholdUnavailableProofForTurn(staged, "unrelated"),
          view.entries,
        ),
      ),
    ).toBe(true);
    const finished = complete(
      withholdUnavailableProofForTurn(staged, answer.turnId),
      view.entries,
    );
    expect(
      measured(applyRangeResponse(finished, view.range(2, 2), null, null)),
    ).toBe(true);
    expect(measured(finished)).toBe(false);

    const ready = applyWindowedSnapshot(
      initial,
      {
        ...view.snapshot,
        indexRevision: initial.indexRevision,
        tail: positional,
      },
      null,
      null,
    );
    expect(measured(ready)).toBe(true);
    expect(
      measured(withholdUnavailableProofForTurn(ready, answer.turnId)),
    ).toBe(false);

    const laterAbsent = rangeReply(
      view.rows,
      buildTranscriptRecordLookup([reader, prompt], []),
      2,
      2,
    );
    const laterNamed = applyRangeResponse(
      withholdUnavailableProofForTurn(staged, answer.turnId),
      laterAbsent,
      null,
      null,
    );
    expect(measured(complete(laterNamed, view.entries))).toBe(true);
  });

  it("settles a mixed positional tail when an append supplies its final identities", () => {
    const reader = user("append-reader", 10, "Known reader");
    const available = user("append-complete", 20, "A complete appended row");
    const missing = user("append-unavailable", 30, "Unavailable record");
    const previous = confirmedOpening(publication([reader], []));
    const view = publication([reader, available, missing], []);
    const { rowIds, ...partial } = sliceTranscriptTail(
      view.rows,
      buildTranscriptRecordLookup([reader, available], []),
      TRANSCRIPT_TAIL_MAX_BYTES,
      null,
    );
    expect(rowIds).toEqual([
      reader.messageId,
      available.messageId,
      missing.messageId,
    ]);
    expect(partial.incompleteRowIds).toEqual([missing.messageId]);
    const opened = applyWindowedSnapshot(
      previous,
      {
        ...view.snapshot,
        indexRevision: previous.indexRevision,
        tail: openChatTranscriptWindowSchema.parse(partial),
      },
      null,
      null,
    );
    const indexed = applyIndexChange(opened, {
      activeTurnId: null,
      epoch: EPOCH,
      rowCount: view.entries.length,
      indexRevision: previous.indexRevision + 1,
      changes: [{ type: "appended", entries: [...view.entries.slice(1)] }],
    });
    const rows = setupTranscriptRows(indexed, []);
    expect({
      rows: rows.map((row) => [row.key, row.kind, row.ordinal]),
      declared: indexed.unavailableRowIds,
      planned: planTranscriptHydration(
        indexed,
        { fromOrdinal: 0, toOrdinal: 3 },
        [],
      ),
      proof: measuredTailIsCurrent(indexed, rows, reader.messageId),
    }).toEqual({
      rows: [
        [reader.messageId, "hydrated", 0],
        [available.messageId, "hydrated", 1],
        [missing.messageId, "placeholder", 2],
      ],
      declared: [missing.messageId],
      planned: null,
      proof: true,
    });

    const replacement = user("append-renamed", missing.timestamp, "A real gap");
    const renamed = publication([reader, available, replacement], []);
    const gap = applyIndexChange(opened, {
      activeTurnId: null,
      epoch: EPOCH,
      rowCount: renamed.entries.length,
      indexRevision: previous.indexRevision + 1,
      changes: [{ type: "appended", entries: [...renamed.entries.slice(1)] }],
    });
    const gapRows = setupTranscriptRows(gap, []);
    expect({
      missing: gapRows.find((row) => row.key === replacement.messageId)?.kind,
      declared: gap.unavailableRowIds,
      plan: planTranscriptHydration(gap, { fromOrdinal: 2, toOrdinal: 3 }, []),
      proof: measuredTailIsCurrent(gap, gapRows, reader.messageId),
    }).toEqual({
      missing: "placeholder",
      declared: [],
      plan: { fromOrdinal: 2, toOrdinal: 3 },
      proof: false,
    });
  });

  it.each([false, true])(
    "keeps the served prefix through a shorter positional restart only while its digest matches (rewritten=%s)",
    (rewritten) => {
      const reader = user(
        "restart-reader",
        5,
        "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES),
      );
      const old = user("old-prefix", 10, "Prior identity");
      const size = Math.floor(TRANSCRIPT_TAIL_MAX_BYTES * 0.6);
      const prefix = user("new-prefix", 10, "y".repeat(size));
      const small = user("last-slot", 15, "Small");
      const grown = user(small.messageId, small.timestamp, "z".repeat(size));
      const previous = publication([reader, old, small], []);
      const first = publication([reader, prefix, small], []);
      const finalPrefix = rewritten
        ? user(prefix.messageId, prefix.timestamp, "w".repeat(size))
        : prefix;
      const second = publication([reader, finalPrefix, grown], []);
      expect(first.snapshot.tail.rowIds).toEqual([
        prefix.messageId,
        small.messageId,
      ]);
      expect(second.snapshot.tail.rowIds).toEqual([grown.messageId]);
      const positional = (view: Publication) => {
        const { rowIds: _rowIds, ...tail } = view.snapshot.tail;
        return {
          ...view.snapshot,
          tail: openChatTranscriptWindowSchema.parse(tail),
        };
      };
      const warm = applyRangeResponse(
        confirmedOpening(previous),
        previous.range(0, 0),
        null,
        null,
      );
      const firstServe = applyWindowedSnapshot(
        warm,
        positional(first),
        null,
        null,
      );
      const restarted = applyWindowedSnapshot(
        firstServe,
        positional(second),
        null,
        null,
      );
      const indexed = complete(restarted, second.entries);
      const confirmed = applyRangeResponse(
        indexed,
        second.range(2, 2),
        null,
        null,
      );
      const rows = setupTranscriptRows(confirmed, []);
      expect({
        renderedRecordIds: hydratedRecords(confirmed).messages.map(
          ({ messageId }) => messageId,
        ),
        rows: rows.map((row) => [row.key, row.kind, row.ordinal]),
        planned: planTranscriptHydration(
          confirmed,
          { fromOrdinal: 1, toOrdinal: 2 },
          [],
        ),
        proof: measuredTailIsCurrent(confirmed, rows, reader.messageId),
      }).toEqual({
        renderedRecordIds: rewritten
          ? [reader.messageId, grown.messageId]
          : [reader.messageId, prefix.messageId, grown.messageId],
        rows: [
          [reader.messageId, "hydrated", 0],
          [prefix.messageId, rewritten ? "placeholder" : "hydrated", 1],
          [grown.messageId, "hydrated", 2],
        ],
        planned: rewritten ? { fromOrdinal: 1, toOrdinal: 2 } : null,
        proof: !rewritten,
      });
      if (rewritten) {
        const repaired = applyRangeResponse(
          confirmed,
          second.range(1, 1),
          null,
          null,
        );
        expect(
          measuredTailIsCurrent(
            repaired,
            setupTranscriptRows(repaired, []),
            reader.messageId,
          ),
        ).toBe(true);
      }
    },
  );

  it("proves the measured bot suffix across an intentionally omitted internal answer", () => {
    const reader = user("bot-reader", 5, "A request");
    const answer: AssistantMessage = {
      ...assistant(10),
      blocks: [textBlock("internal-prose", 10, "Only internal prose")],
    };
    const latest = user("bot-latest", 15, "Another request");
    const view = publication([reader, answer, latest], []);
    const window = confirmedOpening(view);
    const [readerId, hiddenId, latestId] = view.entries.map(
      (entry) => entry.rowId,
    );
    const raw = [
      {
        ...makeMessage(0, "user"),
        id: readerId,
        persistentMessageId: reader.messageId,
      },
      {
        ...makeMessage(0, "assistant"),
        id: hiddenId,
        persistentMessageId: answer.messageId,
        segments: [
          {
            id: "internal-prose",
            kind: "text" as const,
            markdown: "Only internal prose",
            isStreaming: false,
          },
        ],
      },
      {
        ...makeMessage(0, "user"),
        id: latestId,
        persistentMessageId: latest.messageId,
      },
    ];
    const drawn = projectCourierTranscript({
      messages: raw,
      judgingApprovalIds: new Set(),
    });
    const list = transcriptListRows({
      window,
      rendered: drawn,
      splitLongTurns: false,
      oldHistory: null,
    });
    const withheldRowIds = new Set(
      raw
        .filter((message) => !drawn.some(({ id }) => id === message.id))
        .map(({ id }) => id),
    );
    const rowView: TranscriptReadyView = {
      withheldRowIds,
      hidesIndexedRow: courierHidesUnloadedRow,
      hasFreshBody: () => true,
      hidesByOwnBody: () => true,
    };
    const rows = readyTailRows(list, rowView, window);
    expect(rows.map((row) => [row.key, row.ordinal])).toEqual([
      [readerId, 0],
      [latestId, 2],
    ]);
    expect(measuredTailIsCurrent(window, rows, readerId)).toBe(false);
    expect(measuredViewTailIsCurrent(window, rows, readerId, rowView)).toBe(
      true,
    );

    const withoutAnswer = applyRangeResponse(
      applyRangeResponse(
        indexedWithoutBodies(view),
        view.range(0, 0),
        null,
        null,
      ),
      view.range(2, 2),
      null,
      null,
    );
    const incomplete = readyTailRows(
      transcriptListRows({
        window: withoutAnswer,
        rendered: drawn,
        splitLongTurns: false,
        oldHistory: null,
      }),
      rowView,
      withoutAnswer,
    );
    expect(incomplete.map((row) => row.key)).toEqual([readerId, latestId]);
    expect(
      measuredViewTailIsCurrent(withoutAnswer, incomplete, readerId, rowView),
    ).toBe(false);
  });

  function positional(view: Publication) {
    const { rowIds: _rowIds, ...tail } = view.snapshot.tail;
    return {
      ...view.snapshot,
      tail: openChatTranscriptWindowSchema.parse(tail),
    };
  }

  it.each(["cold", "warm before naming", "warm after naming"])(
    "keeps the exact-body prefix through a shorter restart (%s)",
    (history) => {
      const reader = user(
        "restart-reader",
        5,
        "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES),
      );
      const old = user("old-prefix", 10, "Prior identity");
      const size = Math.floor(TRANSCRIPT_TAIL_MAX_BYTES * 0.6);
      const prefix = user("new-prefix", 10, "y".repeat(size));
      const small = user("last-slot", 15, "Small");
      const grown = user(small.messageId, small.timestamp, "z".repeat(size));
      const previous = publication([reader, old, small], []);
      const first = publication([reader, prefix, small], []);
      const second = publication([reader, prefix, grown], []);
      expect(first.snapshot.tail.rowIds).toEqual([
        prefix.messageId,
        small.messageId,
      ]);
      expect(second.snapshot.tail.rowIds).toEqual([grown.messageId]);
      expect(first.entries[1]).toEqual(second.entries[1]);

      const initial =
        history === "cold"
          ? emptyTranscriptWindow()
          : applyRangeResponse(
              confirmedOpening(previous),
              previous.range(0, 0),
              null,
              null,
            );
      const firstServe = applyWindowedSnapshot(
        initial,
        positional(first),
        null,
        null,
      );
      const interrupted =
        history === "warm after naming"
          ? applySkeletonChunk(firstServe, {
              epoch: EPOCH,
              fromOrdinal: 0,
              isFinal: false,
              entries: [...first.entries.slice(0, 2)],
            })
          : firstServe;
      const restarted = applyWindowedSnapshot(
        interrupted,
        positional(second),
        null,
        null,
      );
      const indexed = complete(restarted, second.entries);
      // Confirm the new tail independently, so any failure belongs to the prefix.
      const confirmed = applyRangeResponse(
        indexed,
        second.range(2, 2),
        null,
        null,
      );
      const row = {
        key: prefix.messageId,
        ordinal: 1,
        model: { id: prefix.messageId },
      };
      const requested = planTranscriptHydration(
        confirmed,
        { fromOrdinal: 1, toOrdinal: 2 },
        [],
      );
      expect(requested).toBeNull();
      expect(
        setupTranscriptRows(confirmed, []).find(
          ({ key }) => key === prefix.messageId,
        )?.kind,
      ).toBe("hydrated");
      expect(currentWindowCanProveRow(confirmed, confirmed, row)).toBe(true);
    },
  );

  function agentPrompt(messageId: string, timestamp: number): OpenMessage {
    const base = user(messageId, timestamp, "");
    if (base.role !== "user") throw new Error("expected user fixture");
    return {
      ...base,
      role: "user",
      sender: assistant(0).sender,
      message: {
        kind: "agent",
        content: { type: "text", text: "Agent status" },
        fromAgentId: "codex",
        senderTitle: null,
        senderHarnessId: null,
        reply: { expectsReply: false },
      },
    };
  }

  it.each([false, true])(
    "counts index-declared bot omissions without accepting a masked unresolved body (stable=%s)",
    (stable) => {
      const reader = user("bot-reader", 5, "A request");
      const hidden = stable
        ? agentPrompt("agent-message", 10)
        : {
            ...assistant(10),
            blocks: [textBlock("hidden-prose", 10, "Only internal prose")],
          };
      const latest = user("bot-latest", 15, "Another request");
      const view = publication([reader, hidden, latest], []);
      const [readerId, hiddenId, latestId] = view.entries.map(
        ({ rowId }) => rowId,
      );
      expect(courierHidesUnloadedRow(view.entries[1])).toBe(stable);
      const partial = rangeReply(
        view.rows,
        buildTranscriptRecordLookup([reader, latest], []),
        0,
        2,
      );
      expect(partial.incompleteRowIds).toEqual([hiddenId]);
      const window = applyRangeResponse(
        indexedWithoutBodies(view),
        partial,
        null,
        null,
      );
      const absent = { key: hiddenId, ordinal: 1 };
      expect(currentWindowCanProveUnavailable(window, window, absent)).toBe(
        true,
      );
      expect(
        planTranscriptHydration(window, { fromOrdinal: 0, toOrdinal: 3 }, []),
      ).toBeNull();
      const rowView: TranscriptReadyView = {
        withheldRowIds: new Set<string>(),
        hidesIndexedRow: stable ? courierHidesUnloadedRow : () => false,
        hasFreshBody: () => true,
        hidesByOwnBody: () => true,
      };
      const shown = readyTailRows(
        setupTranscriptRows(window, []),
        rowView,
        window,
      );
      expect(shown.map(({ key }) => key)).toEqual([readerId, latestId]);
      expect(measuredViewTailIsCurrent(window, shown, readerId, rowView)).toBe(
        true,
      );
    },
  );

  it("refuses to count an unavailable bot omission whose declaration proof is withheld", () => {
    const reader = user("bot-reader", 5, "A request");
    const hidden = {
      ...assistant(10),
      blocks: [textBlock("hidden-prose", 10, "Only internal prose")],
    };
    if (hidden.turnId === null) throw new Error("expected turn id");
    const latest = user("bot-latest", 15, "Another request");
    const view = publication([reader, hidden, latest], []);
    const [readerId, hiddenId, latestId] = view.entries.map(
      ({ rowId }) => rowId,
    );
    expect(courierHidesUnloadedRow(view.entries[1])).toBe(false);
    const partial = rangeReply(
      view.rows,
      buildTranscriptRecordLookup([reader, latest], []),
      0,
      2,
    );
    expect(partial.incompleteRowIds).toEqual([hiddenId]);
    const window = withholdUnavailableProofForTurn(
      applyRangeResponse(indexedWithoutBodies(view), partial, null, null),
      hidden.turnId,
    );
    expect(hasCurrentUnavailableDeclaration(window, 1, hiddenId)).toBe(false);
    const rowView: TranscriptReadyView = {
      withheldRowIds: new Set<string>(),
      hidesIndexedRow: () => false,
      hasFreshBody: () => true,
      hidesByOwnBody: () => true,
    };
    const shown = readyTailRows(
      setupTranscriptRows(window, []),
      rowView,
      window,
    );
    expect(shown.map(({ key }) => key)).toEqual([readerId, latestId]);
    expect(measuredViewTailIsCurrent(window, shown, readerId, rowView)).toBe(
      false,
    );
  });

  it("proves the bot bottom when the unloaded final ordinal is structurally hidden", () => {
    const reader = user("last-visible", 5, "The visible tail");
    const internal = agentPrompt("hidden-final", 10);
    const view = publication([reader, internal], []);
    const ready = applyRangeResponse(
      indexedWithoutBodies(view),
      view.range(0, 0),
      null,
      null,
    );
    const rowView: TranscriptReadyView = {
      withheldRowIds: new Set<string>(),
      hidesIndexedRow: courierHidesUnloadedRow,
      hasFreshBody: () => true,
      hidesByOwnBody: () => true,
    };
    const rows = readyTailRows(setupTranscriptRows(ready, []), rowView, ready);
    expect(rows.map(({ key }) => key)).toEqual([reader.messageId]);
    expect(
      measuredViewTailIsCurrent(ready, rows, reader.messageId, rowView),
    ).toBe(true);
  });

  it.each([false, true])(
    "confirms the selected versionless copy only if its published digest matches (held body current=%s)",
    (heldCurrent) => {
      const reader = user("indexed-proof-reader", 5, "Reader");
      const oldBody = {
        ...assistant(10),
        blocks: [textBlock("answer", 10, "Old answer")],
      };
      const newBody = {
        ...oldBody,
        blocks: [textBlock("answer", 10, "Current answer")],
      };
      const old = publication([reader, oldBody], []);
      const current = publication([reader, newBody], []);
      const held = heldCurrent ? current : old;
      const wire = heldCurrent ? old : current;
      const window = complete(
        applyWindowedSnapshot(confirmedOpening(old), held.snapshot, null, null),
        current.entries,
      );
      const key = current.entries[1].rowId;
      expect(window.passiveFollowBodyFences.get(1)).toBe(key);

      const selected = applyRangeResponse(
        window,
        wire.range(1, 1),
        oldBody.turnId,
        null,
      );
      expect(
        hydratedRecords(selected).messages.find(
          ({ role }) => role === "assistant",
        ),
      ).toEqual(heldCurrent ? newBody : oldBody);
      expect(
        measuredTailIsCurrent(selected, setupTranscriptRows(selected, []), key),
      ).toBe(heldCurrent);
    },
  );

  it("requests a narrow body refresh for a digest-fenced masked row", () => {
    const reader = user("bot-reader", 5, "A request");
    const oldBody = {
      ...assistant(10),
      blocks: [textBlock("hidden-prose", 10, "Only internal prose")],
    };
    const updatedBody = {
      ...oldBody,
      blocks: [textBlock("hidden-prose", 10, "New internal prose")],
    };
    const latest = user("bot-latest", 15, "Another request");
    const before = publication([reader, oldBody, latest], []);
    const after = publication([reader, updatedBody, latest], []);
    const [readerId, hiddenId, latestId] = before.entries.map(
      ({ rowId }) => rowId,
    );
    const window = complete(
      applyWindowedSnapshot(
        confirmedOpening(before),
        positional(before),
        null,
        null,
      ),
      after.entries,
    );
    expect(window.passiveFollowBodyFences.get(1)).toBe(hiddenId);
    const raw = [
      makeMessage(0, "user"),
      {
        ...makeMessage(0, "assistant"),
        segments: [
          {
            id: "prose",
            kind: "text" as const,
            markdown: "Only internal prose",
            isStreaming: false,
          },
        ],
      },
      makeMessage(0, "user"),
    ].map((model, index) => ({ ...model, id: before.entries[index].rowId }));
    const projected = projectCourierTranscript({
      messages: raw,
      judgingApprovalIds: new Set(),
    });
    const rowView: TranscriptReadyView = {
      withheldRowIds: new Set([hiddenId]),
      hidesIndexedRow: courierHidesUnloadedRow,
      hasFreshBody: () => true,
      hidesByOwnBody: () => true,
    };
    const rows = readyTailRows(
      transcriptListRows({
        window,
        rendered: projected,
        splitLongTurns: false,
        oldHistory: null,
      }),
      rowView,
      window,
    );
    expect(rows.map(({ key }) => key)).toEqual([readerId, latestId]);
    expect(
      planTranscriptHydration(window, { fromOrdinal: 0, toOrdinal: 3 }, []),
    ).toBeNull();
    expect(
      planPassiveFollowBodyRefresh(window, { fromOrdinal: 0, toOrdinal: 3 }),
    ).toEqual({
      fromOrdinal: 1,
      toOrdinal: 2,
    });
    // The missing ordinal has no row callback that could ask for its body.
    const node = document.createElement("div");
    document.body.append(node);
    try {
      const isCurrent = vi.fn(() => true);
      const request = vi.fn();
      const proof = {
        isCurrent,
        indexedRowCount: window.rowCount,
        omittedOrdinals: currentFollowOmittedOrdinals(
          window,
          rowView.withheldRowIds,
        ),
        isIndexedGapOmitted: (ordinal: number) =>
          currentFollowIndexGapCanBeOmitted(
            window,
            ordinal,
            undefined,
            request,
          ),
      };
      expect(
        renderedTailIsCurrent(
          {
            getScrollableNode: () => node,
            getState: () => ({
              data: rows,
              indexByKey: () => 0,
              keyAtIndex: (index) => rows[index].key,
              elementAtIndex: () => node,
              sizeAtIndex: () => 100,
            }),
          },
          rows,
          readerId,
          proof,
        ),
      ).toBe(false);
      expect(isCurrent).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledExactlyOnceWith(1);
    } finally {
      node.remove();
    }
    const repaired = applyRangeResponse(window, after.range(1, 1), null, null);
    expect(measuredViewTailIsCurrent(repaired, rows, readerId, rowView)).toBe(
      true,
    );
  });

  it.each([false, true])(
    "withdraws positional absence when the first indexed digest is an accepted streaming update (live write=%s)",
    (sawWrite) => {
      const reader = user("absence-update-reader", 5, "Reader");
      const oldBody = {
        ...assistant(10),
        blocks: [textBlock("answer", 10, "Before the update")],
      };
      if (oldBody.turnId === null) throw new Error("expected turn id");
      const newBody = {
        ...oldBody,
        blocks: [textBlock("answer", 10, "After the update")],
      };
      const old = publication([reader, oldBody], []);
      const current = publication([reader, newBody], []);
      const answer = current.entries[1];
      expect(old.entries[1].rowId).toBe(answer.rowId);
      expect(old.entries[1].bodyDigest).not.toBe(answer.bodyDigest);
      const { rowIds, ...partial } = sliceTranscriptTail(
        old.rows,
        buildTranscriptRecordLookup([reader], []),
        TRANSCRIPT_TAIL_MAX_BYTES,
        null,
      );
      expect(rowIds).toEqual([reader.messageId, answer.rowId]);
      expect(partial.incompleteRowIds).toEqual([answer.rowId]);
      const staging = applyWindowedSnapshot(
        emptyTranscriptWindow(),
        {
          ...old.snapshot,
          tail: openChatTranscriptWindowSchema.parse(partial),
        },
        oldBody.turnId,
        null,
      );
      const first = applySkeletonChunk(staging, {
        epoch: EPOCH,
        fromOrdinal: 0,
        entries: [current.entries[0]],
        isFinal: false,
      });
      expect(first.skeleton[1]).toBeUndefined();
      const pending = sawWrite
        ? withholdUnavailableProofForTurn(first, oldBody.turnId)
        : first;
      const overtaken = applyIndexChange(pending, {
        epoch: EPOCH,
        rowCount: 2,
        indexRevision: 1,
        activeTurnId: oldBody.turnId,
        changes: [
          { type: "updated", entries: [{ ordinal: 1, entry: answer }] },
        ],
      });
      expect(overtaken.skeletonComplete).toBe(false);
      expect(overtaken.skeleton[1]).toBe(answer);
      const final = applySkeletonChunk(overtaken, {
        epoch: EPOCH,
        fromOrdinal: 1,
        entries: [answer],
        isFinal: true,
      });
      const ready = applyRangeResponse(final, current.range(0, 0), null, null);
      const state = {
        absent: ready.unavailableRowIds,
        withheld: [...ready.unavailableRowProofWithheld],
        plan: planTranscriptHydration(
          ready,
          { fromOrdinal: 1, toOrdinal: 2 },
          [],
        ),
        proof: measuredTailIsCurrent(
          ready,
          setupTranscriptRows(ready, []),
          reader.messageId,
        ),
      };
      expect(state).toEqual({
        absent: [],
        withheld: [],
        plan: { fromOrdinal: 1, toOrdinal: 2 },
        proof: false,
      });
    },
  );

  it.each([false, true])(
    "opens a hydration gap when append names a different row than a positional body (mixed=%s)",
    (mixed) => {
      const reader = user(
        "append-reader",
        5,
        "r".repeat(TRANSCRIPT_TAIL_MAX_BYTES),
      );
      const original = user("original", 10, "An old appended identity");
      const renamed = user("renamed", 10, "Current appended identity");
      const final = user("last", 15, "Current last body");
      const before = publication([reader], []);
      const stale = publication([reader, original, final], []);
      const current = publication([reader, renamed, final], []);
      const { rowIds, ...tail } = sliceTranscriptTail(
        stale.rows,
        buildTranscriptRecordLookup(
          mixed ? [reader, original] : [reader, original, final],
          [],
        ),
        TRANSCRIPT_TAIL_MAX_BYTES,
        null,
      );
      expect(rowIds).toEqual([original.messageId, final.messageId]);
      expect(tail.incompleteRowIds).toEqual(mixed ? [final.messageId] : []);
      expect(tail.fromOrdinal).toBe(1);
      const old = applyRangeResponse(
        confirmedOpening(before),
        before.range(0, 0),
        null,
        null,
      );
      const staged = applyWindowedSnapshot(
        old,
        {
          epoch: EPOCH,
          rowCount: 3,
          indexRevision: old.indexRevision,
          tail: openChatTranscriptWindowSchema.parse(tail),
        },
        null,
        null,
      );
      const appended = applyIndexChange(staged, {
        epoch: EPOCH,
        rowCount: 3,
        indexRevision: old.indexRevision + 1,
        activeTurnId: null,
        changes: [{ type: "appended", entries: [...current.entries.slice(1)] }],
      });
      const range = { fromOrdinal: 1, toOrdinal: 2 };
      const state = {
        complete: appended.skeletonComplete,
        spans: appended.spans.map(({ fromOrdinal, rowIds }) => ({
          fromOrdinal,
          rowIds,
        })),
        absent: appended.unavailableRowIds,
        plan: planTranscriptHydration(appended, range, []),
        fences: [...appended.passiveFollowBodyFences],
        rendered: setupTranscriptRows(appended, []).map(
          ({ key, kind, ordinal }) => [key, kind, ordinal],
        ),
        proof: measuredTailIsCurrent(
          appended,
          setupTranscriptRows(appended, []),
          reader.messageId,
        ),
      };
      expect(state.plan).toEqual(range);
    },
  );

  it.each([false, true])(
    "keeps digest-identical restart prefix when context comes from an earlier unserved prompt (legacy=%s)",
    (legacy) => {
      const reader = user(
        "context-reader",
        5,
        "r".repeat(TRANSCRIPT_TAIL_MAX_BYTES),
      );
      const old = user("old-prefix", 10, "Prior identity");
      const size = Math.floor(TRANSCRIPT_TAIL_MAX_BYTES * 0.6);
      const [prefix] = openChatTranscriptWindowSchema.parse({
        fromOrdinal: 0,
        messages: [
          {
            ...assistant(10),
            startedAt: legacy ? null : 10,
            blocks: [textBlock("answer", 10, "a".repeat(size))],
          },
        ],
        events: [],
      }).messages;
      const small = user("last-slot", 15, "Small");
      const grown = user(small.messageId, small.timestamp, "z".repeat(size));
      const previous = publication([reader, old, small], []);
      const first = publication([reader, prefix, small], []);
      const second = publication([reader, prefix, grown], []);
      const rowId = first.entries[1].rowId;
      expect(rowId).toBe("assistant:answer");
      expect(first.snapshot.tail.rowIds).toEqual([rowId, small.messageId]);
      expect(second.snapshot.tail.rowIds).toEqual([grown.messageId]);
      expect(first.entries[1]).toEqual(second.entries[1]);
      expect(first.snapshot.tail.rowContext?.[rowId]).toEqual(
        legacy ? { legacyRowAnchorAt: reader.timestamp } : undefined,
      );
      const firstServe = applyWindowedSnapshot(
        confirmedOpening(previous),
        positional(first),
        null,
        null,
      );
      const restarted = applyWindowedSnapshot(
        firstServe,
        positional(second),
        null,
        null,
      );
      const retained = restarted.spans.find((span) => span.fromOrdinal === 1);
      expect(retained?.rowContext[rowId]).toEqual(
        first.snapshot.tail.rowContext?.[rowId],
      );
      if (retained === undefined) throw new Error("missing retained prefix");
      expect(
        spanMessages(restarted, retained).find(
          ({ messageId }) => messageId === prefix.messageId,
        ),
      ).toEqual(prefix);
      const local = publication(
        spanMessages(restarted, retained),
        spanEvents(restarted, retained),
      );
      const localRow = local.rows.find((row) => row.rowId === rowId);
      if (legacy) {
        expect(localRow?.context.legacyRowAnchorAt).toBeGreaterThan(
          reader.timestamp,
        );
      } else {
        expect(localRow?.context).toEqual({});
      }
      expect(
        local.entries.find((entry) => entry.rowId === rowId)?.bodyDigest ===
          first.entries[1].bodyDigest,
      ).toBe(!legacy);
      const indexed = complete(restarted, second.entries);
      const confirmed = applyRangeResponse(
        indexed,
        second.range(2, 2),
        null,
        null,
      );
      const range = { fromOrdinal: 1, toOrdinal: 2 };
      const record = confirmed.records.messages.get(prefix.messageId);
      expect(planTranscriptHydration(confirmed, range, [])).toBeNull();
      expect(record?.record.messageId).toBe(prefix.messageId);
    },
  );

  it.each([
    { newerServe: false, olderChunk: false },
    { newerServe: false, olderChunk: true },
    { newerServe: true, olderChunk: true },
  ])(
    "keeps accepted index authority over positional bodies (newer serve=$newerServe, older chunk=$olderChunk)",
    ({ newerServe, olderChunk }) => {
      const reader = user("echo-reader", 5, "Reader");
      const [oldBody, newBody] = openChatTranscriptWindowSchema.parse({
        fromOrdinal: 0,
        events: [],
        messages: ["Before the update", "New indexed answer"].map((text) => ({
          ...assistant(10),
          blocks: [textBlock("answer", 10, text)],
        })),
      }).messages;
      if (oldBody.role !== "assistant" || newBody.role !== "assistant")
        throw new Error("expected assistant records");
      const old = publication([reader, oldBody], []);
      const current = publication([reader, newBody], []);
      const answer = current.entries[1];
      expect(old.entries[1].bodyDigest).not.toBe(answer.bodyDigest);
      const staging = applyWindowedSnapshot(
        emptyTranscriptWindow(),
        positional(newerServe ? current : old),
        oldBody.turnId,
        null,
      );
      const first = applySkeletonChunk(staging, {
        epoch: EPOCH,
        fromOrdinal: 0,
        entries: [current.entries[0]],
        isFinal: false,
      });
      expect(first.skeleton[1]).toBeUndefined();
      const overtaken = applyIndexChange(first, {
        epoch: EPOCH,
        rowCount: 2,
        indexRevision: 1,
        activeTurnId: oldBody.turnId,
        changes: [
          { type: "updated", entries: [{ ordinal: 1, entry: answer }] },
        ],
      });
      const final = applySkeletonChunk(overtaken, {
        epoch: EPOCH,
        fromOrdinal: 1,
        entries: [olderChunk ? old.entries[1] : answer],
        isFinal: true,
      });
      expect(final.skeletonComplete).toBe(true);
      expect(final.skeleton[1]).toEqual(answer);
      expect(final.positionalIndexUpdates).toBeUndefined();
      const ready = applyRangeResponse(final, current.range(0, 0), null, null);

      const state = {
        normal: planTranscriptHydration(
          ready,
          { fromOrdinal: 1, toOrdinal: 2 },
          [],
        ),
        proof: measuredTailIsCurrent(
          ready,
          setupTranscriptRows(ready, []),
          reader.messageId,
        ),
        passive: planPassiveFollowBodyRefresh(ready, {
          fromOrdinal: 0,
          toOrdinal: 2,
        }),
      };
      expect(state.proof).toBe(newerServe);
      expect(state.normal ?? state.passive).toEqual(
        newerServe
          ? null
          : {
              fromOrdinal: 1,
              toOrdinal: 2,
            },
      );
      const repaired = applyRangeResponse(
        ready,
        current.range(1, 1),
        null,
        null,
      );
      expect(
        measuredTailIsCurrent(
          repaired,
          setupTranscriptRows(repaired, []),
          reader.messageId,
        ),
      ).toBe(true);
    },
  );

  it.each(["stale", "absent", "current"] as const)(
    "treats an update as first authority when the carried digest matches (%s positional body)",
    (kind) => {
      const reader = user("carried-digest-reader", 5, "Known reader");
      const bodies = openChatTranscriptWindowSchema.parse({
        fromOrdinal: 0,
        messages: ["Older positional text", "Current indexed text"].map(
          (text) => ({
            ...assistant(10),
            blocks: [textBlock("body", 10, text)],
          }),
        ),
        events: [],
      }).messages;
      const [oldBody, body] = bodies;
      if (oldBody.role !== "assistant" || body.role !== "assistant")
        throw new Error("expected replies");
      const published = {
        ...body,
        usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
      };
      const prior = publication([reader, body], []);
      const staged = kind === "current" ? body : oldBody;
      const positional = publication([reader, staged], []);
      const current = publication([reader, published], []);
      const target = current.entries[1];
      expect(prior.entries[1].bodyDigest).toBe(target.bodyDigest);
      expect(prior.entries[1]).not.toEqual(target);
      expect(positional.entries[1].bodyDigest === target.bodyDigest).toBe(
        kind === "current",
      );
      const warm = applyRangeResponse(
        indexedWithoutBodies(prior),
        prior.range(0, 0),
        null,
        null,
      );
      expect(
        hydratedRecords(warm).messages.map(({ messageId }) => messageId),
      ).toEqual([reader.messageId]);
      const positionalTail = sliceTranscriptTail(
        positional.rows,
        buildTranscriptRecordLookup(
          kind === "absent" ? [reader] : [reader, staged],
          [],
        ),
        TRANSCRIPT_TAIL_MAX_BYTES,
        null,
      );
      const { rowIds, ...tail } = positionalTail;
      expect(rowIds).toEqual([reader.messageId, target.rowId]);
      expect(tail.incompleteRowIds).toEqual(
        kind === "absent" ? [target.rowId] : [],
      );
      const started = applyWindowedSnapshot(
        warm,
        {
          ...positional.snapshot,
          tail: openChatTranscriptWindowSchema.parse(tail),
        },
        body.turnId,
        null,
      );
      const prefix = applySkeletonChunk(started, {
        epoch: EPOCH,
        fromOrdinal: 0,
        entries: [current.entries[0]],
        isFinal: false,
      });
      expect(prefix.skeletonStreamCoveredThrough).toBe(1);
      expect(prefix.skeleton[1]).toEqual(prior.entries[1]);
      const updated = applyIndexChange(prefix, {
        epoch: EPOCH,
        rowCount: 2,
        indexRevision: prefix.indexRevision + 1,
        activeTurnId: body.turnId,
        changes: [
          { type: "updated", entries: [{ ordinal: 1, entry: target }] },
        ],
      });
      expect(updated.skeleton[1]).toEqual(target);
      expect(updated.indexRevision).toBe(prefix.indexRevision + 1);
      const finished = applySkeletonChunk(updated, {
        epoch: EPOCH,
        fromOrdinal: 1,
        entries: [target],
        isFinal: true,
      });
      const rows = setupTranscriptRows(finished, []);
      const observed = {
        fresh: measuredTailIsCurrent(finished, rows, reader.messageId),
        declared: finished.unavailableRowIds,
        normalRetry: planTranscriptHydration(
          finished,
          { fromOrdinal: 1, toOrdinal: 2 },
          [],
        ),
        passiveRetry: planPassiveFollowBodyRefresh(finished, {
          fromOrdinal: 1,
          toOrdinal: 2,
        }),
      };
      expect(observed.declared).toEqual([]);
      if (kind === "current") {
        expect(observed.fresh).toBe(true);
        expect(observed.normalRetry ?? observed.passiveRetry).toBeNull();
        return;
      }
      const fresh = applyRangeResponse(
        finished,
        current.range(1, 1),
        null,
        null,
      );
      expect(
        measuredTailIsCurrent(
          fresh,
          setupTranscriptRows(fresh, []),
          reader.messageId,
        ),
      ).toBe(true);
      expect(observed.fresh).toBe(false);
      expect(observed.normalRetry ?? observed.passiveRetry).toEqual({
        fromOrdinal: 1,
        toOrdinal: 2,
      });
    },
  );

  describe("setup serve lifetime", () => {
    function positionalSnapshot(source: Publication) {
      const { rowIds: _rowIds, ...tail } = source.snapshot.tail;
      return { ...source.snapshot, tail };
    }

    it.each([0, 1])(
      "places a current completion on the published active card with stale ordinals (close plus %i)",
      (afterClose) => {
        const [aStart, aReady, missing, bStart, bReady] = twoSetupWindows();
        const closedAt = aStart.timestamp;
        const earlier = [
          { ...aStart, type: "setup.creating" as const },
          {
            ...aReady,
            timestamp: closedAt,
            message: "x".repeat(TRANSCRIPT_TAIL_MAX_BYTES),
          },
        ];
        const later = [
          ...earlier,
          { ...missing, timestamp: closedAt },
          { ...bStart, timestamp: aStart.timestamp },
        ];
        const completion = { ...bReady, timestamp: closedAt + afterClose };
        const reader = user(
          "reader-before-setup",
          80,
          "a".repeat(TRANSCRIPT_TAIL_MAX_BYTES),
        );
        const removed = [20, 30, 40, 50].map((at) =>
          user(`removed-${at}`, at, "removed"),
        );
        const old = publication([...removed, reader], earlier);
        const next = publication([reader], later);
        const [read, a, b] = next.entries;
        expect(read.rowId).toBe(reader.messageId);
        expect(next.snapshot.tail.rowIds).toEqual([b.rowId]);
        expect(old.entries.slice(-2).map(({ rowId }) => rowId)).toEqual([
          read.rowId,
          a.rowId,
        ]);
        expect(
          partitionSetupCardWindows([...later, completion]).map((card) => ({
            closedAt: card.closedAt,
            eventIds: card.events.map(({ eventId }) => eventId),
          })),
        ).toEqual([
          { closedAt, eventIds: ["a-start", "a-ready"] },
          { closedAt: null, eventIds: ["b-start", "b-ready"] },
        ]);
        const held = applyRangeResponse(
          indexedWithoutBodies(old),
          old.range(removed.length, removed.length + 1),
          null,
          null,
        );

        const epoch = EPOCH + 1;
        const opened = (prior: TranscriptWindow) =>
          applyRangeResponse(
            applySkeletonChunk(
              applyWindowedSnapshot(
                prior,
                { ...next.snapshot, epoch },
                null,
                null,
              ),
              {
                epoch,
                fromOrdinal: 0,
                entries: [...next.entries],
                isFinal: true,
              },
            ),
            { ...next.range(2, 2), epoch },
            null,
            null,
          );
        const live = (window: TranscriptWindow) =>
          appendLiveRecords(window, {
            messages: [],
            events: [completion],
          });
        const cold = live(opened(emptyTranscriptWindow()));
        const coldRows = setupTranscriptRows(cold, [...later, completion]);
        expect(setupWorkspacesIn(coldRows, b.rowId)).toEqual([
          ["/second", "ready"],
        ]);
        expect(measuredTailIsCurrent(cold, coldRows, b.rowId)).toBe(true);

        const unconfirmed = live(
          applyRangeResponse(
            indexedWithoutBodies(next),
            next.range(1, 1),
            null,
            null,
          ),
        );
        const unconfirmedRows = setupTranscriptRows(unconfirmed, [
          ...later,
          completion,
        ]);
        expect(
          measuredTailIsCurrent(unconfirmed, unconfirmedRows, b.rowId),
        ).toBe(false);

        const warm = opened(held);
        expect(warm.staleSpans[0]?.fromOrdinal).toBe(removed.length);
        expect(warm.spans[0]?.fromOrdinal).toBe(2);
        expect(
          hydratedRecords(warm).events.map(({ eventId }) => eventId),
        ).toEqual(["b-start", "a-start", "a-ready"]);
        const current = live(warm);
        const refreshed = applyRangeResponse(
          current,
          { ...next.range(0, 1), epoch },
          null,
          null,
        );
        expect(refreshed.staleSpans).toEqual([]);
        const refreshedRows = setupTranscriptRows(refreshed, [
          ...later,
          completion,
        ]);
        expect(setupWorkspacesIn(refreshedRows, a.rowId)).toEqual([
          ["/first", "ready"],
        ]);
        expect(setupWorkspacesIn(refreshedRows, b.rowId)).toEqual([
          ["/second", "ready"],
        ]);
        expect(measuredTailIsCurrent(refreshed, refreshedRows, b.rowId)).toBe(
          true,
        );
        const rows = setupTranscriptRows(current, [...later, completion]);
        expect({
          closed: setupWorkspacesIn(rows, a.rowId),
          active: setupWorkspacesIn(rows, b.rowId),
          proof: measuredTailIsCurrent(current, rows, b.rowId),
        }).toEqual({
          closed: [["/first", "ready"]],
          active: [["/second", "ready"]],
          proof: true,
        });
      },
    );

    it.each([
      { priorOwner: "an earlier surviving card", sameRow: false },
      { priorOwner: "the same superseded card", sameRow: true },
    ])(
      "uses the fresh serve order when $priorOwner shares the completion",
      ({ sameRow }) => {
        const freshEvents = twoSetupWindows();
        const [aStart, aReady, missing, bStart, completion] = freshEvents;
        const oldEvents = sameRow
          ? [
              aStart,
              aReady,
              missing,
              { ...bStart, eventId: "old-b-start" },
              completion,
            ]
          : [aStart, aReady, completion];
        const middle = user(
          "reader-between-cards",
          160,
          "a".repeat(TRANSCRIPT_TAIL_MAX_BYTES),
        );
        const old = publication([middle], oldEvents);
        const fresh = publication([middle], freshEvents);
        const [prior, , tail] = fresh.entries;
        const oldOwner = sameRow ? old.entries[2] : old.entries[0];
        const replacement = sameRow ? tail : prior;
        expect(oldOwner.rowId).toBe(replacement.rowId);
        expect(oldOwner.bodyDigest).not.toBe(replacement.bodyDigest);

        const oldSeat = applyRangeResponse(
          indexedWithoutBodies(old),
          old.range(sameRow ? 1 : 0, sameRow ? 2 : 1),
          null,
          null,
        );
        const newEpoch = EPOCH + 1;
        const wire = { ...fresh.range(2, 2), epoch: newEpoch };
        expect(fresh.snapshot.tail.rowIds).toEqual([tail.rowId]);
        const snapshot = { ...fresh.snapshot, epoch: newEpoch };
        const after = (window: TranscriptWindow) =>
          applyRangeResponse(
            applySkeletonChunk(
              applyWindowedSnapshot(window, snapshot, null, null),
              {
                epoch: newEpoch,
                fromOrdinal: 0,
                isFinal: true,
                entries: [...fresh.entries],
              },
            ),
            wire,
            null,
            null,
          );
        const cold = after(emptyTranscriptWindow());
        const coldRows = setupTranscriptRows(cold, freshEvents);
        expect({
          workspaces: setupWorkspacesIn(coldRows, tail.rowId),
          proof: measuredTailIsCurrent(cold, coldRows, tail.rowId),
        }).toEqual({ workspaces: [["/second", "ready"]], proof: true });

        const confirmed = after(oldSeat);
        const rows = setupTranscriptRows(confirmed, freshEvents);
        expect(confirmed.spans[0].setupEventIdsByRow?.get(tail.rowId)).toEqual([
          "b-start",
          completion.eventId,
        ]);
        expect(
          confirmed.staleSpans[0].setupEventIdsByRow?.get(oldOwner.rowId),
        ).toContain(completion.eventId);
        expect(rows.find((row) => row.key === middle.messageId)?.kind).toBe(
          "hydrated",
        );

        const refreshed = applyRangeResponse(
          confirmed,
          { ...fresh.range(sameRow ? 1 : 0, 1), epoch: newEpoch },
          null,
          null,
        );
        const refreshedRows = setupTranscriptRows(refreshed, freshEvents);
        expect(refreshed.staleSpans).toEqual([]);
        expect(setupWorkspacesIn(refreshedRows, tail.rowId)).toEqual([
          ["/second", "ready"],
        ]);
        expect(refreshed.records.events.has(completion.eventId)).toBe(true);
        expect(refreshed.records.events.has("old-b-start")).toBe(false);
        expect(
          measuredTailIsCurrent(refreshed, refreshedRows, tail.rowId),
        ).toBe(true);

        expect({
          workspaces: setupWorkspacesIn(rows, tail.rowId),
          proof: measuredTailIsCurrent(confirmed, rows, tail.rowId),
        }).toEqual({ workspaces: [["/second", "ready"]], proof: true });
      },
    );

    it.each(["full", "shorter"] as const)(
      "seats a %s positional restart after the old stream named a different setup row",
      (extent) => {
        const served = twoSetupWindows();
        const old = publication([], served);
        const initial = applyWindowedSnapshot(
          emptyTranscriptWindow(),
          positionalSnapshot(old),
          null,
          null,
        );
        const prefix = applySkeletonChunk(initial, {
          epoch: EPOCH,
          fromOrdinal: 0,
          isFinal: false,
          entries: [old.entries[0]],
        });

        const records = served.map((record) =>
          record.eventId === "a-start"
            ? { ...record, eventId: "fresh-a-start", timestamp: 101 }
            : record,
        );
        const replacement = publication([], records);
        expect(replacement.entries[0].rowId).not.toBe(old.entries[0].rowId);
        expect(replacement.entries[1].rowId).toBe(old.entries[1].rowId);
        const snapshot = positionalSnapshot(replacement);
        const { rowIds, ...shortTail } = sliceTranscriptTail(
          replacement.rows,
          buildTranscriptRecordLookup([], records),
          800,
          null,
        );
        expect(rowIds).toEqual([replacement.entries[1].rowId]);
        const restarted = applyWindowedSnapshot(
          prefix,
          extent === "full"
            ? snapshot
            : {
                ...snapshot,
                tail: {
                  ...shortTail,
                  incompleteRowIds: [...shortTail.incompleteRowIds],
                  events: [...shortTail.events],
                  messages: [...shortTail.messages],
                },
              },
          null,
          null,
        );
        const restartedPrefix = applySkeletonChunk(restarted, {
          epoch: EPOCH,
          fromOrdinal: 0,
          isFinal: false,
          entries: [replacement.entries[0]],
        });
        const finished = applySkeletonChunk(restartedPrefix, {
          epoch: EPOCH,
          fromOrdinal: 1,
          isFinal: true,
          entries: [replacement.entries[1]],
        });
        expect(finished.skeletonComplete).toBe(true);
        expect({
          cards: drawnSetupCards(finished, records),
          bodyHydration: planTranscriptHydration(
            finished,
            {
              fromOrdinal: 0,
              toOrdinal: 2,
            },
            [],
          ),
        }).toEqual(
          extent === "full"
            ? { cards: [0, 1], bodyHydration: null }
            : { cards: [1], bodyHydration: { fromOrdinal: 0, toOrdinal: 1 } },
        );
        const tail = replacement.entries[1].rowId;
        const confirmed = applyRangeResponse(
          finished,
          replacement.range(1, 1),
          null,
          null,
        );
        const rows = setupTranscriptRows(confirmed, records);
        expect(setupWorkspacesIn(rows, tail)).toEqual([["/second", "ready"]]);
        expect(measuredTailIsCurrent(confirmed, rows, tail)).toBe(true);
      },
    );

    it.each([
      { timestamp: 230, matchesStart: false },
      { timestamp: 200, matchesStart: true },
    ])(
      "keeps a provisional event with stamp $timestamp off the confirmed tail",
      ({ timestamp, matchesStart }) => {
        const freshEvents = twoSetupWindows();
        const obsolete = event({
          id: "old-live-completion",
          type: "setup.succeeded",
          timestamp,
          turnId: null,
          metadata: { workspacePath: "/obsolete" },
        });
        const middle = user(
          "reader-before-live-card",
          160,
          "a".repeat(TRANSCRIPT_TAIL_MAX_BYTES),
        );
        const view = publication([middle], freshEvents);
        const tail = view.entries[2];
        expect(view.snapshot.tail.rowIds).toEqual([tail.rowId]);
        const before = complete(
          applyWindowedSnapshot(
            emptyTranscriptWindow(),
            view.snapshot,
            null,
            null,
          ),
          view.entries,
        );
        const claimedOldEvent = appendLiveRecords(before, {
          messages: [],
          events: [obsolete],
        });
        const nextEpoch = EPOCH + 1;
        const reply = { ...view.range(2, 2), epoch: nextEpoch };
        const replacement = applyWindowedSnapshot(
          claimedOldEvent,
          {
            ...view.snapshot,
            epoch: nextEpoch,
          },
          null,
          null,
        );
        const indexed = applySkeletonChunk(replacement, {
          epoch: nextEpoch,
          fromOrdinal: 0,
          isFinal: true,
          entries: [...view.entries],
        });
        const fresh = applyRangeResponse(indexed, reply, null, null);
        const rows = setupTranscriptRows(fresh, freshEvents);
        expect(fresh.snapshotProvisionalEventIds).toContain(obsolete.eventId);
        expect(fresh.spans[0].setupEventIdsByRow?.get(tail.rowId)).toEqual([
          "b-start",
          "b-ready",
        ]);
        expect({
          body: setupWorkspacesIn(rows, tail.rowId),
          proof: measuredTailIsCurrent(fresh, rows, tail.rowId),
        }).toEqual({ body: [["/second", "ready"]], proof: true });

        const auxiliary = applyWindowedSnapshot(
          fresh,
          {
            ...view.snapshot,
            epoch: nextEpoch,
            indexRevision: fresh.indexRevision,
          },
          null,
          null,
        );
        const afterAux = setupTranscriptRows(auxiliary, freshEvents);
        expect(
          auxiliary.snapshotProvisionalEventIds.includes(obsolete.eventId),
        ).toBe(matchesStart);
        expect(
          auxiliary.liveEvents.some(
            ({ eventId }) => eventId === obsolete.eventId,
          ),
        ).toBe(matchesStart);
        expect(setupWorkspacesIn(afterAux, tail.rowId)).toEqual([
          ["/second", "ready"],
        ]);
        expect(measuredTailIsCurrent(auxiliary, afterAux, tail.rowId)).toBe(
          true,
        );

        const currentCompletion = {
          ...obsolete,
          eventId: "current-completion",
          timestamp: 260,
          metadata: { workspacePath: "/current" },
        };
        const withLiveCompletion = appendLiveRecords(auxiliary, {
          messages: [],
          events: [currentCompletion],
        });
        expect(
          setupWorkspacesIn(
            setupTranscriptRows(withLiveCompletion, freshEvents),
            tail.rowId,
          ),
        ).toEqual([
          ["/second", "ready"],
          ["/current", "ready"],
        ]);

        const authorizedEvents = [...freshEvents, obsolete];
        const authorized = publication([middle], authorizedEvents);
        expect(authorized.entries[2].rowId).toBe(tail.rowId);
        const latest = applyIndexChange(auxiliary, {
          epoch: nextEpoch,
          rowCount: authorized.entries.length,
          indexRevision: auxiliary.indexRevision + 1,
          activeTurnId: null,
          changes: [
            {
              type: "updated",
              entries: [{ ordinal: 2, entry: authorized.entries[2] }],
            },
          ],
        });
        const served = applyRangeResponse(
          latest,
          { ...authorized.range(2, 2), epoch: nextEpoch },
          null,
          null,
        );
        const servedRows = setupTranscriptRows(served, authorizedEvents);
        expect(served.snapshotProvisionalEventIds).toEqual([]);
        expect(served.liveEvents).toEqual([]);
        expect(setupWorkspacesIn(servedRows, tail.rowId)).toEqual([
          ["/second", "ready"],
          ["/obsolete", "ready"],
        ]);
        expect(measuredTailIsCurrent(served, servedRows, tail.rowId)).toBe(
          true,
        );
      },
    );

    it("attributes all positional tail records when its setup identities stream separately", () => {
      const events = twoSetupWindows();
      const view = publication([], events);
      const chunks = chunkRowSkeleton(view.entries, 1);
      expect(chunks.map((chunk) => chunk.entries.length)).toEqual([1, 1]);
      const opened = applyWindowedSnapshot(
        emptyTranscriptWindow(),
        positionalSnapshot(view),
        null,
        null,
      );
      expect(opened.spans[0].rowIds).toEqual(["", ""]);
      const [firstChunk, lastChunk] = chunks;
      const prefix = applySkeletonChunk(opened, {
        ...firstChunk,
        entries: [...firstChunk.entries],
        epoch: EPOCH,
      });
      const firstRows = setupTranscriptRows(prefix, events);
      expect(setupWorkspacesIn(firstRows, view.entries[0].rowId)).toEqual([
        ["/first", "ready"],
      ]);
      expect(
        measuredTailIsCurrent(prefix, firstRows, view.entries[0].rowId),
      ).toBe(false);
      const finished = applySkeletonChunk(prefix, {
        ...lastChunk,
        entries: [...lastChunk.entries],
        epoch: EPOCH,
      });
      expect(finished.skeletonComplete).toBe(true);
      expect({
        cards: drawnSetupCards(finished, events),
        planned: planTranscriptHydration(finished, null, []),
      }).toEqual({
        cards: [0, 1],
        planned: null,
      });
    });

    it("keeps incoming positional tail records when an interrupted skeleton stream restarts", () => {
      const events = twoSetupWindows();
      const view = publication([], events);
      const snapshot = positionalSnapshot(view);
      const opened = applyWindowedSnapshot(
        emptyTranscriptWindow(),
        snapshot,
        null,
        null,
      );
      const first = applySkeletonChunk(opened, {
        fromOrdinal: 0,
        entries: [view.entries[0]],
        isFinal: false,
        epoch: EPOCH,
      });
      const restarted = applyWindowedSnapshot(first, snapshot, null, null);
      const finished = complete(restarted, view.entries);
      expect({
        records: hydratedRecords(restarted).events.map(
          (record) => record.eventId,
        ),
        cards: drawnSetupCards(finished, events),
      }).toEqual({
        records: ["a-start", "a-ready", "b-start", "b-ready"],
        cards: [0, 1],
      });
    });

    it("reclaims replaced positional records across repeated interrupted restarts", () => {
      const versions = [0, 1, 2, 3].map((version) =>
        twoSetupWindows().map((record) =>
          record.eventId.startsWith("b-")
            ? { ...record, eventId: `${record.eventId}-${version}` }
            : record,
        ),
      );
      const chargedBytes = new Set<number>();
      let held = emptyTranscriptWindow();
      for (const events of versions) {
        const view = publication([], events);
        held = applyWindowedSnapshot(
          held,
          positionalSnapshot(view),
          null,
          null,
        );
        held = applySkeletonChunk(held, {
          epoch: EPOCH,
          fromOrdinal: 0,
          entries: [view.entries[0]],
          isFinal: false,
        });
        expect([...held.records.events.keys()].sort()).toEqual(
          partitionSetupCardWindows(events)
            .flatMap((card) => card.events.map(({ eventId }) => eventId))
            .sort(),
        );
        chargedBytes.add(held.hydratedBytes);
      }
      expect(chargedBytes.size).toBe(1);
      const newest = versions[versions.length - 1];
      const view = publication([], newest);
      const finished = applySkeletonChunk(held, {
        epoch: EPOCH,
        fromOrdinal: 1,
        entries: [view.entries[1]],
        isFinal: true,
      });
      expect(drawnSetupCards(finished, newest)).toEqual([0, 1]);
      expect(planTranscriptHydration(finished, null, [])).toBeNull();
    });

    it("seats a positional snapshot immediately when its full index is already current", () => {
      const events = twoSetupWindows();
      const view = publication([], events);
      const indexed = indexedWithoutBodies(view);
      const seated = applyWindowedSnapshot(
        indexed,
        { ...positionalSnapshot(view), indexRevision: indexed.indexRevision },
        null,
        null,
      );
      const rows = setupTranscriptRows(seated, events);
      expect(drawnSetupCards(seated, events)).toEqual([0, 1]);
      expect(measuredTailIsCurrent(seated, rows, view.entries[0].rowId)).toBe(
        true,
      );
    });

    it.each([
      { variant: "deleted owner", sameRow: false, reusesCompletion: false },
      { variant: "superseded owner", sameRow: true, reusesCompletion: false },
      {
        variant: "reassigned completion",
        sameRow: false,
        reusesCompletion: true,
      },
    ])(
      "keeps a freshly confirmed tail correct after reindexing a $variant",
      ({ sameRow, reusesCompletion }) => {
        const oldEvents = twoSetupWindows();
        const middle = user("middle", 160, "Survives");
        const old = publication([middle], oldEvents);
        const staleSeat = applyRangeResponse(
          indexedWithoutBodies(old),
          old.range(1, 2),
          null,
          null,
        );
        expect(staleSeat.spans[0].rowIds).toEqual([
          middle.messageId,
          old.entries[2].rowId,
        ]);

        const [aStart, aReady, missing, bStart, bReady] = oldEvents;
        const freshStart = {
          ...bStart,
          eventId: "new-start",
          timestamp: sameRow ? bStart.timestamp : 190,
          metadata: { workspacePath: "/fresh" },
        };
        const freshReady = reusesCompletion
          ? bReady
          : {
              ...bReady,
              eventId: "new-ready",
              metadata: { workspacePath: "/fresh" },
            };
        const freshIds = [freshStart.eventId, freshReady.eventId].sort();
        const freshEvents = [aStart, aReady, missing, freshStart, freshReady];
        const fresh = publication([middle], freshEvents);
        const tail = fresh.entries[2];
        expect(tail.rowId === old.entries[2].rowId).toBe(sameRow);
        const freshRange = fresh.range(2, 2);
        const seat = applyWindowedSnapshot(
          staleSeat,
          {
            ...fresh.snapshot,
            epoch: EPOCH + 1,
            tail: freshRange,
          },
          null,
          null,
        );
        const finished = applySkeletonChunk(seat, {
          fromOrdinal: 0,
          entries: [...fresh.entries],
          isFinal: true,
          epoch: EPOCH + 1,
        });
        const confirmed = applyRangeResponse(
          finished,
          {
            ...freshRange,
            epoch: EPOCH + 1,
          },
          null,
          null,
        );
        const rows = setupTranscriptRows(confirmed, freshEvents);
        expect(rows.find((row) => row.key === middle.messageId)?.kind).toBe(
          "hydrated",
        );
        expect({
          workspaces: setupWorkspacesIn(rows, tail.rowId),
          proof: measuredTailIsCurrent(confirmed, rows, tail.rowId),
        }).toEqual({
          workspaces: reusesCompletion
            ? [
                ["/fresh", "setting-up"],
                ["/second", "ready"],
              ]
            : [["/fresh", "ready"]],
          proof: true,
        });
        const retainedIds = sameRow
          ? [...freshIds, bStart.eventId, bReady.eventId].sort()
          : freshIds;
        expect([...finished.records.events.keys()].sort()).toEqual(retainedIds);

        const replacedMessage = applyRangeResponse(
          confirmed,
          { ...fresh.range(1, 1), epoch: EPOCH + 1 },
          null,
          null,
        );
        expect(replacedMessage.staleSpans).toEqual([]);
        expect([...replacedMessage.records.events.keys()].sort()).toEqual(
          freshIds,
        );
      },
    );

    it("does not certify the tail with surplus from a re-served predecessor in a coalesced span", () => {
      const [xStart, xReady, xMissing, yStart, yReady] = twoSetupWindows();
      const worktreeEvent = (
        id: string,
        type: OpenChatEvent["type"],
        timestamp: number,
        workspacePath: string,
      ) =>
        event({
          id,
          type,
          timestamp,
          turnId: null,
          metadata: { workspacePath },
        });
      const yMissing = worktreeEvent(
        "y-missing",
        "worktree.missing",
        230,
        "/second",
      );
      const aStart = worktreeEvent(
        "third-start",
        "setup.running",
        300,
        "/third",
      );
      const aObsolete = worktreeEvent(
        "third-obsolete",
        "setup.succeeded",
        310,
        "/obsolete",
      );
      const aReady = worktreeEvent(
        "third-ready",
        "setup.succeeded",
        320,
        "/third",
      );
      const aMissing = worktreeEvent(
        "third-missing",
        "worktree.missing",
        330,
        "/third",
      );
      const bStart = worktreeEvent("tail-start", "setup.running", 340, "/tail");
      const bReady = worktreeEvent(
        "tail-ready",
        "setup.succeeded",
        350,
        "/tail",
      );
      const events = [
        xStart,
        xReady,
        xMissing,
        yStart,
        yReady,
        yMissing,
        aStart,
        aObsolete,
        aReady,
        aMissing,
        bStart,
        bReady,
      ];
      const view = publication([], events);
      const [x, y, a, b] = view.entries;
      const older = rangeReply(
        view.rows,
        buildTranscriptRecordLookup(
          [],
          events.filter((record) => record.eventId !== xReady.eventId),
        ),
        0,
        1,
      );
      const newer = rangeReply(
        view.rows,
        buildTranscriptRecordLookup(
          [],
          events.filter((record) => record.eventId !== aReady.eventId),
        ),
        2,
        3,
      );
      expect(older.incompleteRowIds).toEqual([x.rowId]);
      expect(newer.incompleteRowIds).toEqual([a.rowId]);
      expect(newer.events.map(({ eventId }) => eventId)).toEqual([
        aStart.eventId,
        aObsolete.eventId,
        bStart.eventId,
        bReady.eventId,
      ]);
      const held = applyRangeResponse(
        applyRangeResponse(indexedWithoutBodies(view), older, null, null),
        newer,
        null,
        null,
      );
      expect(held.spans.map(({ rowIds }) => rowIds)).toEqual([
        [y.rowId],
        [b.rowId],
      ]);
      const updatedEvents = events.filter(
        (record) => record.eventId !== aObsolete.eventId,
      );
      const updated = publication([], updatedEvents);
      expect(updated.entries.map(({ rowId }) => rowId)).toEqual(
        view.entries.map(({ rowId }) => rowId),
      );
      expect(updated.entries[2].bodyDigest).not.toBe(a.bodyDigest);
      const revised = applyIndexChange(held, {
        epoch: EPOCH,
        rowCount: updated.entries.length,
        indexRevision: held.indexRevision + 1,
        activeTurnId: null,
        changes: [
          {
            type: "updated",
            entries: [{ ordinal: 2, entry: updated.entries[2] }],
          },
        ],
      });
      const joined = applyRangeResponse(
        revised,
        updated.range(2, 2),
        null,
        null,
      );
      expect(joined.spans.map(({ rowIds }) => rowIds)).toEqual([
        [y.rowId, a.rowId, b.rowId],
      ]);
      const rows = setupTranscriptRows(joined, updatedEvents);
      expect({
        workspaces: setupWorkspacesIn(rows, b.rowId),
        proof: measuredTailIsCurrent(joined, rows, b.rowId),
      }).toEqual({
        workspaces: [["/tail", "ready"]],
        proof: false,
      });

      const tailConfirmed = applyRangeResponse(
        joined,
        updated.range(3, 3),
        null,
        null,
      );
      const tailRows = setupTranscriptRows(tailConfirmed, updatedEvents);
      expect(tailConfirmed.records.events.has(aObsolete.eventId)).toBe(false);
      expect(tailConfirmed.records.events.has(xStart.eventId)).toBe(true);
      expect(setupWorkspacesIn(tailRows, b.rowId)).toEqual([
        ["/tail", "ready"],
      ]);
      expect(measuredTailIsCurrent(tailConfirmed, tailRows, b.rowId)).toBe(
        true,
      );

      const bothConfirmed = applyRangeResponse(
        tailConfirmed,
        updated.range(1, 1),
        null,
        null,
      );
      expect([...bothConfirmed.records.events.keys()].sort()).toEqual(
        [yStart, yReady, aStart, aReady, bStart, bReady]
          .map(({ eventId }) => eventId)
          .sort(),
      );
    });
  });
});
