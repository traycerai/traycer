import { describe, expect, it, vi } from "vitest";
import {
  assistantRowId,
  assistantSliceRowId,
  projectTranscriptRows,
  queueSteerRowId,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type {
  ChatEvent,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { transientLiveAssistantMessageId } from "@/lib/chat/transient-live-assistant-message-id";
import type {
  ChatMessage as ChatMessageModel,
  MessageSegment,
} from "@/stores/composer/chat-store";
import {
  applyIndexChange,
  applyRangeResponse,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  skeletonOrdinalByRowId,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  createWaitingSendHarness,
  type WaitingSendHarness,
} from "./waiting-send-harness";
import {
  acceptedLocalSend,
  unacceptedLocalSend,
} from "./unaccepted-local-send";
import {
  model,
  skeletonEntry,
  span,
  windowOf,
  type SpanFixture,
} from "./transcript-list-rows-fixtures";
import {
  transcriptListRows,
  unplacedRowKey,
  visibleOrdinalRange,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";

/*
 * A counting PASSTHROUGH, not a stub: every test in this file still runs the
 * real projection, so nothing here relocates the invariant into a fake. The
 * count is only readable by the one test that asserts how many whole-history
 * folds a single render pays.
 */
vi.mock(
  "@traycer/protocol/persistence/chat-transcript/row-projection",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer/protocol/persistence/chat-transcript/row-projection")
      >();
    return {
      ...actual,
      projectTranscriptRows: vi.fn(actual.projectTranscriptRows),
    };
  },
);

/**
 * The merge that makes the transcript list `rowCount` long on the windowed
 * line. What these pin, in order of how badly each would fail in the wild:
 * placement reads the SPANS (so a sparse skeleton cannot duplicate a row), a
 * hydration transition changes the row's `kind` (so no comparator can freeze
 * stale content past it), and rows without an ordinal land after every ordinal.
 */

function textSegment(
  id: string,
  markdown: string,
): Extract<MessageSegment, { kind: "text" }> {
  return { id, kind: "text", markdown, isStreaming: false };
}

function modelWithPersistentMessageId(
  id: string,
  persistentMessageId: string,
): ChatMessageModel {
  return { ...model(id), persistentMessageId };
}

function modelWithoutPersistentMessageId(id: string): ChatMessageModel {
  return { ...model(id), persistentMessageId: null };
}

function pendingModel(id: string): ChatMessageModel {
  return {
    ...modelWithoutPersistentMessageId(id),
    role: "user",
    statusLabel: "Sending",
  };
}

/**
 * An assistant carrying a steer block whose steered USER record is absent.
 *
 * That absence is what makes the projected steer row take a synthesized
 * `steer:<queueItemId>` id rather than the user record's own - so the row is an
 * INFERENCE with no served identity anywhere, which is the case the id-set
 * channels structurally cannot answer.
 */
function steeredAssistant(
  turnId: string,
  queueItemId: string,
): Extract<Message, { role: "assistant" }> {
  return {
    role: "assistant",
    messageId: `assistant-${turnId}`,
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "steer" as const,
        blockId: `steer-${queueItemId}`,
        status: "completed" as const,
        timestamp: 1,
        queueItemId,
        messageId: "absent-steered-user",
        content: { type: "doc" as const },
        mode: "safe_point" as const,
        sender: null,
      },
    ],
    startedAt: 1,
    timestamp: 2,
    turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function liveSplitAssistant(
  turnId: string,
  queueItemId: string,
): Extract<Message, { role: "assistant" }> {
  return {
    ...steeredAssistant(turnId, queueItemId),
    messageId: transientLiveAssistantMessageId(turnId),
    blocks: [
      {
        type: "text",
        blockId: `before-${turnId}`,
        status: "completed",
        timestamp: 1,
        text: "before",
        providerNotice: null,
      },
      {
        type: "steer",
        blockId: `steer-${queueItemId}`,
        status: "completed",
        timestamp: 2,
        queueItemId,
        messageId: `absent-${turnId}`,
        content: { type: "doc" },
        mode: "safe_point",
        sender: null,
      },
      {
        type: "text",
        blockId: `after-${turnId}`,
        status: "completed",
        timestamp: 3,
        text: "after",
        providerNotice: null,
      },
    ],
  };
}

function kinds(rows: readonly TranscriptListRow[]): string[] {
  return rows.map((row) =>
    row.kind === "hydrated" ? `H:${row.key}` : `P:${row.ordinal}`,
  );
}

describe.each([undefined, "focused", "worker"] as const)(
  "an ordinary chat with outsideView %s",
  (outsideView) => {
    it.each(
      [750, 1000, 1250].flatMap((timestamp) =>
        [false, true].flatMap((invalidated) =>
          [false, true].map((loaded) => ({ timestamp, invalidated, loaded })),
        ),
      ),
    )(
      "places unindexed rows around a reply at 1000 (clock $timestamp, invalidated $invalidated, loaded $loaded)",
      ({ timestamp, invalidated, loaded }) => {
        const reply = model("older-reply");
        const window = {
          ...windowOf({
            rowCount: 1,
            spans: loaded ? [span(0, [reply.id])] : [],
            skeleton: [skeletonEntry(reply.id)],
            skeletonComplete: true,
            invalidated,
          }),
          outsideView,
        };
        const prior = loaded ? "H:older-reply" : "P:0";
        const check = (row: ChatMessageModel, expected: string[]) => {
          const rows = transcriptListRows({
            window:
              row.id === "provisional"
                ? { ...window, snapshotProvisionalMessageIds: [row.id] }
                : window,
            rendered: loaded ? [reply, row] : [row],
            splitLongTurns: true,
            oldHistory: null,
          });
          expect(kinds(rows), row.id).toEqual(expected);
        };

        // A person's clock can lag the host even when the send is new.
        const send = { messageId: "sending", text: "New", timestamp };
        check(unacceptedLocalSend(send), [prior, "H:sending"]);
        check(
          {
            ...acceptedLocalSend({ ...send, messageId: "queued" }),
            waitingForTurn: { queueItemId: "q" },
          },
          [prior, "H:queued"],
        );
        check(
          {
            ...pendingModel("restored"),
            createdAt: timestamp,
            statusLabel: "Not sent",
          },
          [prior, "H:restored"],
        );

        // A void index with no live backing withholds these records.
        check(
          {
            ...model("steer:q"),
            createdAt: timestamp,
            role: "user",
            steerBadge: { status: "steered", mode: "safe_point" },
          },
          invalidated ? [prior] : [prior, "H:steer:q"],
        );
        check(
          {
            ...model("assistant:reply"),
            createdAt: timestamp,
            segments: [{ ...textSegment("live", "Reply"), isStreaming: true }],
          },
          invalidated ? [prior] : [prior, "H:assistant:reply"],
        );
        check(
          {
            ...model("assistant:action"),
            createdAt: timestamp,
            segments: [
              {
                kind: "approval",
                id: "ask",
                toolName: "bash",
                description: null,
                inputSummary: null,
                inputDetail: null,
                decision: null,
              },
            ],
          },
          invalidated ? [prior] : [prior, "H:assistant:action"],
        );

        // A row carried from an earlier snapshot does have a host time.
        check(
          { ...model("provisional"), role: "user", createdAt: timestamp },
          timestamp < reply.createdAt
            ? ["H:provisional", prior]
            : [prior, "H:provisional"],
        );
      },
    );
  },
);

describe("transcriptListRows", () => {
  it("keeps a live stopped-turn row visible while the index is invalidated", () => {
    const turnId = "turn-stopped";
    const stopped: ChatEvent = {
      eventId: "stopped-1",
      type: "turn.stopped",
      timestamp: 2,
      clientActionId: null,
      actor: null,
      message: null,
      turnId,
      messageId: "triggering-user",
      queueItemId: null,
      approvalId: null,
      blockId: null,
      severity: "info",
      metadata: { reason: "user_requested", turnHadOutput: false },
    };
    const stoppedRow = {
      ...modelWithoutPersistentMessageId(assistantRowId(turnId)),
      statusLabel: "Completed" as const,
    };
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [],
        skeletonComplete: false,
        invalidated: true,
        liveEvents: [stopped],
      }),
      rendered: [stoppedRow],
    });

    expect(kinds(rows)).toEqual(["P:0", `H:${assistantRowId(turnId)}`]);
  });

  it("keeps a setup card projected from live events while invalidated", () => {
    const setup: ChatEvent = {
      eventId: "setup-live",
      type: "setup.running",
      timestamp: 2,
      clientActionId: null,
      actor: null,
      message: null,
      turnId: null,
      messageId: null,
      queueItemId: null,
      approvalId: null,
      blockId: null,
      severity: "info",
      metadata: { workspacePath: "/workspace" },
    };
    const setupRowId = "setup-card:chat-1:3:2";
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [],
        skeletonComplete: false,
        invalidated: true,
        liveEvents: [setup],
      }),
      rendered: [
        modelWithoutPersistentMessageId("setup-card:chat-1:1:2"),
        modelWithoutPersistentMessageId(setupRowId),
      ],
    });

    expect(kinds(rows)).toEqual(["P:0", `H:${setupRowId}`]);
  });

  it("keeps every same-timestamp setup card projected from live events", () => {
    const setupEvent = (
      eventId: string,
      type: ChatEvent["type"],
    ): ChatEvent => ({
      eventId,
      type,
      timestamp: 2,
      clientActionId: null,
      actor: null,
      message: null,
      turnId: null,
      messageId: null,
      queueItemId: null,
      approvalId: null,
      blockId: null,
      severity: "info",
      metadata: { workspacePath: "/workspace" },
    });
    const firstRowId = "setup-card:chat-1:2:2";
    const secondRowId = "setup-card:chat-1:3:2";
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [],
        skeletonComplete: false,
        invalidated: true,
        liveEvents: [
          setupEvent("setup-live-1", "setup.running"),
          // This boundary splits the same-timestamp setup events into two
          // projected setup-card windows, which is the cardinality under test.
          setupEvent("setup-boundary", "worktree.missing"),
          setupEvent("setup-live-2", "setup.running"),
        ],
      }),
      rendered: [
        modelWithoutPersistentMessageId("setup-card:chat-1:1:2"),
        modelWithoutPersistentMessageId(firstRowId),
        modelWithoutPersistentMessageId(secondRowId),
      ],
    });

    expect(kinds(rows)).toEqual(["P:0", `H:${firstRowId}`, `H:${secondRowId}`]);
  });

  it("leaves a partially-hydrated turn's unserved rows as placeholders", () => {
    // Hydrating ONE row of a steer-split assistant turn
    // pulls the turn's shared records, and rendering those projects EVERY row
    // of the turn. Only `r-2` was served, so `r-3` must stay a placeholder at
    // its own ordinal - appending it as an unplaced row draws it twice, once
    // out of order at the end and once as the placeholder still standing.
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 4,
        spans: [span(2, ["r-2"])],
        skeleton: [
          skeletonEntry("r-0"),
          skeletonEntry("r-1"),
          skeletonEntry("r-2"),
          skeletonEntry("r-3"),
        ],
        skeletonComplete: true,
        invalidated: false,
      }),
      // The renderer produced both halves of the turn from the shared records.
      rendered: [model("r-2"), model("r-3")],
    });

    expect(kinds(rows)).toEqual(["P:0", "P:1", "H:r-2", "P:3"]);
  });

  it("still appends a record the index genuinely does not name", () => {
    // The other side of the same guard: a live/pending record has no skeleton
    // entry, and must keep landing after every ordinal.
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 2,
        spans: [span(0, ["r-0", "r-1"])],
        skeleton: [skeletonEntry("r-0"), skeletonEntry("r-1")],
        skeletonComplete: true,
        invalidated: false,
      }),
      rendered: [model("r-0"), model("r-1"), model("live-turn")],
    });

    expect(kinds(rows)).toEqual(["H:r-0", "H:r-1", "H:live-turn"]);
  });

  it("keeps a transient assistant seated when the skeleton names its projected row", () => {
    const turnId = "turn-1";
    const transientId = transientLiveAssistantMessageId(turnId);
    const transient: Extract<Message, { role: "assistant" }> = {
      role: "assistant",
      messageId: transientId,
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "codex",
        displayName: "Codex",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [],
      startedAt: 1,
      timestamp: 2,
      turnId,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    };
    const projectedRowId = assistantRowId(turnId);
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [skeletonEntry(projectedRowId)],
        skeletonComplete: true,
        invalidated: false,
        liveMessages: [transient],
      }),
      rendered: [modelWithPersistentMessageId(projectedRowId, transientId)],
    });

    expect(kinds(rows)).toEqual([`H:${projectedRowId}`]);
    expect(rows[0].ordinal).toBe(0);
  });

  it("seats every projected slice backed by one transient assistant record", () => {
    const turnId = "turn-split";
    const transientId = transientLiveAssistantMessageId(turnId);
    const firstRowId = assistantSliceRowId(turnId, 0, true);
    const secondRowId = assistantSliceRowId(turnId, 1, true);
    const transient: Extract<Message, { role: "assistant" }> = {
      role: "assistant",
      messageId: transientId,
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "codex",
        displayName: "Codex",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [],
      startedAt: 1,
      timestamp: 2,
      turnId,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    };
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 2,
        spans: [],
        skeleton: [skeletonEntry(firstRowId), skeletonEntry(secondRowId)],
        skeletonComplete: true,
        invalidated: false,
        liveMessages: [transient],
      }),
      rendered: [
        modelWithPersistentMessageId(firstRowId, transientId),
        modelWithPersistentMessageId(secondRowId, transientId),
      ],
    });

    expect(kinds(rows)).toEqual([`H:${firstRowId}`, `H:${secondRowId}`]);
  });

  it("is the identity mapping on the legacy line", () => {
    const rendered = [model("a"), model("b")];

    const rows = transcriptListRows({
      window: null,
      rendered,
      splitLongTurns: true,
      oldHistory: null,
    });

    expect(kinds(rows)).toEqual(["H:a", "H:b"]);
    expect(rows.every((row) => row.ordinal === null)).toBe(true);
  });

  it("fills unhydrated ordinals with placeholders so the list is rowCount long", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 5,
        spans: [span(3, ["r-3", "r-4"])],
        skeleton: [
          skeletonEntry("r-0"),
          skeletonEntry("r-1"),
          skeletonEntry("r-2"),
          skeletonEntry("r-3"),
          skeletonEntry("r-4"),
        ],
        skeletonComplete: true,
        invalidated: false,
      }),
      rendered: [model("r-3"), model("r-4")],
    });

    expect(rows).toHaveLength(5);
    expect(kinds(rows)).toEqual(["P:0", "P:1", "P:2", "H:r-3", "H:r-4"]);
  });

  it("places a hydrated row from its SPAN even when its skeleton slot is a hole", () => {
    // The duplication trap: reading `skeleton[ordinal].rowId` to place rows
    // would fail here, drop `r-1` through to the tail, and render it twice -
    // once as content at the bottom and once as a placeholder at ordinal 1.
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 3,
        spans: [span(1, ["r-1"])],
        skeleton: [skeletonEntry("r-0"), undefined, undefined],
        skeletonComplete: false,
        invalidated: false,
      }),
      rendered: [model("r-1")],
    });

    expect(kinds(rows)).toEqual(["P:0", "H:r-1", "P:2"]);
    expect(rows.filter((row) => row.key === "r-1")).toHaveLength(1);
  });

  it("keys a placeholder on its skeleton rowId, or on the ordinal while it is a hole", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 2,
        spans: [],
        skeleton: [skeletonEntry("r-0"), undefined],
        skeletonComplete: false,
        invalidated: false,
      }),
      rendered: [],
    });

    expect(rows[0].key).toBe("r-0");
    expect(rows[1].key).toBe(unplacedRowKey(1));
    expect(rows[0].kind === "placeholder" && rows[0].entry !== null).toBe(true);
    expect(rows[1].kind === "placeholder" && rows[1].entry === null).toBe(true);
  });

  it("changes a row's kind when it hydrates, which no comparator can look past", () => {
    const skeleton = [skeletonEntry("r-0")];
    const before = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton,
        skeletonComplete: true,
        invalidated: false,
      }),
      rendered: [],
    });
    const after = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [span(0, ["r-0"])],
        skeleton,
        skeletonComplete: true,
        invalidated: false,
      }),
      rendered: [model("r-0")],
    });

    expect(before[0].kind).toBe("placeholder");
    expect(after[0].kind).toBe("hydrated");
    // Same key across the transition, so the list keeps the row's identity and
    // its scroll position rather than remounting it as a new row.
    expect(after[0].key).toBe(before[0].key);
  });

  it("puts rows that own no ordinal after every ordinal", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 2,
        spans: [span(0, ["r-0"])],
        skeleton: [skeletonEntry("r-0"), skeletonEntry("r-1")],
        skeletonComplete: true,
        invalidated: false,
      }),
      // `pending-1` is a live/pending row: no span places it.
      rendered: [model("r-0"), model("pending-1")],
    });

    expect(kinds(rows)).toEqual(["H:r-0", "P:1", "H:pending-1"]);
    expect(rows[2].ordinal).toBe(null);
  });

  it("keeps the ordinal space mounted when the index is void", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 9,
        spans: [span(0, ["r-0"])],
        skeleton: [skeletonEntry("r-0")],
        skeletonComplete: false,
        invalidated: true,
      }),
      rendered: [model("r-0")],
    });

    expect(kinds(rows)).toEqual([
      "H:r-0",
      "P:1",
      "P:2",
      "P:3",
      "P:4",
      "P:5",
      "P:6",
      "P:7",
      "P:8",
    ]);
    expect(rows.slice(1).every((row) => row.kind === "placeholder")).toBe(true);
  });

  it("does not expose a known nonempty void as an empty chat", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 5_000,
        spans: [],
        skeleton: [],
        skeletonComplete: false,
        invalidated: true,
      }),
      rendered: [],
    });

    expect(rows).toHaveLength(5_000);
    expect(rows[0]).toMatchObject({ kind: "placeholder", ordinal: 0 });
    expect(rows.at(-1)).toMatchObject({
      kind: "placeholder",
      ordinal: 4_999,
    });
  });

  it("keeps a span-backed synthetic row in place without appending a duplicate", () => {
    const syntheticId = "forked-chat-link:event-1";
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [span(0, [syntheticId])],
        skeleton: [],
        skeletonComplete: false,
        invalidated: true,
      }),
      rendered: [modelWithoutPersistentMessageId(syntheticId)],
    });

    expect(kinds(rows)).toEqual([`H:${syntheticId}`]);
  });

  it("keeps a skeleton-named live row after void placeholders", () => {
    const liveId = "accepted-user-in-skeleton";
    const liveMessage: Extract<Message, { role: "assistant" }> = {
      role: "assistant",
      messageId: liveId,
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "codex",
        displayName: "Codex",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [],
      startedAt: 1,
      timestamp: 2,
      turnId: "turn-in-skeleton",
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    };
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [skeletonEntry(liveId)],
        skeletonComplete: true,
        invalidated: true,
        liveMessages: [liveMessage],
      }),
      rendered: [modelWithPersistentMessageId(liveId, liveId)],
    });

    expect(kinds(rows)).toEqual(["P:0", `H:${liveId}`]);
    // The placeholder yields the id to the hydrated row rather than draw it
    // twice - see `placeholderRowsFor`.
    expect(rows.map((row) => row.key)).toEqual([unplacedRowKey(0), liveId]);
  });

  it("keeps a genuinely pending null-record row after void placeholders", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [],
        skeletonComplete: false,
        invalidated: true,
      }),
      rendered: [pendingModel("pending-user")],
    });

    expect(kinds(rows)).toEqual(["P:0", "H:pending-user"]);
  });

  it("keeps the reading position and pending send when a range reveals a restart before the snapshot", () => {
    const before = windowOf({
      rowCount: 6,
      skeleton: ["old", "reply", "next", "gap", "later", "tail"].map((id) =>
        skeletonEntry(id),
      ),
      skeletonComplete: true,
      invalidated: false,
      spans: [span(1, ["reply", "next"]), span(5, ["tail"])],
      staleSpans: [span(0, ["old", "reply"])],
    });
    const rendered = [
      model("old"),
      model("reply"),
      model("next"),
      model("tail"),
      pendingModel("send"),
    ];
    const draw = (window: TranscriptWindow) =>
      kinds(
        transcriptListRows({
          window,
          rendered,
          splitLongTurns: true,
          oldHistory: null,
        }),
      );
    // A late range sees a new epoch before the reindex announcement. Unlike
    // applyIndexChange this invalidation leaves the fresh spans in place.
    const interrupted = applyRangeResponse(
      before,
      {
        requestId: "before-restart",
        epoch: before.epoch + 1,
        fromOrdinal: 3,
        rowIds: [],
        messages: [],
        events: [],
        rowContext: {},
        reachedStart: false,
        reachedEnd: false,
      },
      null,
      null,
    );
    expect(interrupted.invalidated).toBe(true);
    expect(draw(before)).toEqual([
      "H:old",
      "H:reply",
      "H:next",
      "P:3",
      "P:4",
      "H:tail",
      "H:send",
    ]);
    expect(draw(interrupted)).toEqual(draw(before));
  });

  it("a send-induced reindex keeps every drawn row on screen through the void", () => {
    // An ordinary send can legitimately re-key a row - a queued steer's
    // `queue-steer:<id>` becomes the persisted messageId, a growing turn's
    // slices re-plan - which fails ordinal preservation, advances the epoch,
    // and voids this client's index. Without the stale tier that rendered the
    // WHOLE chat as placeholders for the void->resnapshot->rehydrate round
    // trip: a full-screen flash on every such send. Each half of the mask is
    // pinned on its own (the fold carries spans into `staleSpans`;
    // `seatStaleRows` draws carries), but the halves have been green together
    // while the composition was broken before - so this feeds the REAL fold's
    // output straight into the real merge.
    const before = windowOf({
      rowCount: 3,
      spans: [span(0, ["u-1", "a-1", "u-2"])],
      skeleton: [
        skeletonEntry("u-1"),
        skeletonEntry("a-1"),
        skeletonEntry("u-2"),
      ],
      skeletonComplete: true,
      invalidated: false,
    });
    const rendered = [model("u-1"), model("a-1"), model("u-2")];
    const drawn = kinds(
      transcriptListRows({
        window: before,
        rendered,
        splitLongTurns: true,
        oldHistory: null,
      }),
    );
    expect(drawn).toEqual(["H:u-1", "H:a-1", "H:u-2"]);

    const voided = applyIndexChange(before, {
      activeTurnId: null,
      epoch: 2,
      rowCount: 3,
      indexRevision: 1,
      changes: [{ type: "reindexed" }],
    });
    expect(voided.invalidated).toBe(true);

    // Same rows under the same keys: the void is invisible, and the list
    // never remounts a row it had already measured.
    expect(
      kinds(
        transcriptListRows({
          window: voided,
          rendered,
          splitLongTurns: true,
          oldHistory: null,
        }),
      ),
    ).toEqual(drawn);
  });

  it("keeps an orphaned steer projected from the live assistant during invalidation", () => {
    const turnId = "turn-live-steer";
    const transientId = transientLiveAssistantMessageId(turnId);
    const transient: Extract<Message, { role: "assistant" }> = {
      role: "assistant",
      messageId: transientId,
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "codex",
        displayName: "Codex",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [
        {
          blockId: "steer-live",
          status: "completed",
          timestamp: 1,
          type: "steer",
          queueItemId: "queue-live",
          messageId: "missing-steered-user",
          content: { type: "doc" },
          mode: "safe_point",
          sender: null,
        },
      ],
      startedAt: 1,
      timestamp: 2,
      turnId,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    };
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [],
        skeletonComplete: false,
        invalidated: true,
        liveMessages: [transient],
      }),
      rendered: [modelWithoutPersistentMessageId("steer:queue-live")],
    });

    expect(kinds(rows)).toEqual(["P:0", "H:steer:queue-live"]);
  });

  it("projects a live steer with its retained span-backed user dependency", () => {
    const turnId = "turn-live-steer-with-user";
    const steeredMessageId = "steered-user";
    const transient: Extract<Message, { role: "assistant" }> = {
      role: "assistant",
      messageId: transientLiveAssistantMessageId(turnId),
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "codex",
        displayName: "Codex",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [
        {
          blockId: "steer-with-user",
          status: "completed",
          timestamp: 1,
          type: "steer",
          queueItemId: "queue-with-user",
          messageId: steeredMessageId,
          content: { type: "doc" },
          mode: "safe_point",
          sender: null,
        },
      ],
      startedAt: 1,
      timestamp: 2,
      turnId,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    };
    const steeredUser: Extract<Message, { role: "user" }> = {
      role: "user",
      messageId: steeredMessageId,
      sender: { type: "user", userId: "owner-1" },
      message: {
        kind: "user",
        content: { type: "doc" },
        browserAnnotations: [],
      },
      timestamp: 1,
      sessionAnchor: null,
    };
    const retainedSpan = {
      ...span(0, [assistantRowId("retained-sibling")]),
      messages: [steeredUser],
    };
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [retainedSpan],
        skeleton: [],
        skeletonComplete: false,
        invalidated: true,
        liveMessages: [transient],
      }),
      rendered: [modelWithoutPersistentMessageId(steeredMessageId)],
    });

    expect(kinds(rows)).toEqual(["P:0", `H:${steeredMessageId}`]);
  });

  it("withholds a sibling slice of a stale-held record from the live tail", () => {
    // A stale span lists only the row ids its partial range SERVED, while one
    // assistant record projects into every slice of its turn. Asking whether a
    // model is stale-backed by row id alone therefore answers "no" for every
    // sibling of a record the tier holds - and before the replacement skeleton
    // names that sibling nothing else catches it either, so pre-rebase history
    // is published as an ordinal-less live-tail row at the wrong end.
    //
    // The counterpart is the test above: a record riding in `span.messages` to
    // render a DIFFERENT row is not itself drawn, so this wider question is
    // asked only about backing, never about whether a row is already drawn.
    const staleAssistant: Extract<Message, { role: "assistant" }> = {
      role: "assistant",
      messageId: "stale-assistant",
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "codex",
        displayName: "Codex",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [],
      startedAt: 1,
      timestamp: 2,
      turnId: "turn-carried",
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    };
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [],
        skeletonComplete: false,
        invalidated: false,
        staleSpans: [
          {
            ...span(0, [assistantRowId("turn-carried")]),
            messages: [staleAssistant],
          },
        ],
      }),
      // A slice projected from that record: its own row id was never served,
      // so only the record it names identifies it as history.
      rendered: [
        modelWithPersistentMessageId("carried-slice", "stale-assistant"),
      ],
    });

    expect(kinds(rows)).toEqual(["P:0"]);
  });

  it("does not retain an unrelated historical orphan steer during invalidation", () => {
    const turnId = "turn-unrelated-live";
    const transient: Extract<Message, { role: "assistant" }> = {
      role: "assistant",
      messageId: transientLiveAssistantMessageId(turnId),
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "codex",
        displayName: "Codex",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [],
      startedAt: 1,
      timestamp: 2,
      turnId,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    };
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [span(0, [""])],
        skeleton: [],
        skeletonComplete: false,
        invalidated: true,
        liveMessages: [transient],
      }),
      rendered: [modelWithoutPersistentMessageId("steer:historical")],
    });

    expect(kinds(rows)).toEqual(["P:0"]);
  });

  it("does not append a synthetic row from an unresolved tail span", () => {
    const syntheticId = "forked-chat-link:event-unresolved";
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [span(0, [""])],
        skeleton: [],
        skeletonComplete: false,
        invalidated: true,
      }),
      rendered: [modelWithoutPersistentMessageId(syntheticId)],
    });

    expect(kinds(rows)).toEqual(["P:0"]);
  });

  it("reuses invalidated placeholder objects across streaming renders", () => {
    const window = windowOf({
      rowCount: 2,
      spans: [],
      skeleton: [],
      skeletonComplete: false,
      invalidated: true,
    });
    const first = transcriptListRows({
      window,
      rendered: [],
      splitLongTurns: true,
      oldHistory: null,
    });
    const streamed = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window,
      rendered: [pendingModel("pending-user")],
    });

    expect(streamed[0]).toBe(first[0]);
    expect(streamed[1]).toBe(first[1]);
  });

  it("drops a span row that claims an ordinal past rowCount", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 2,
        spans: [span(1, ["r-1", "r-2-past-end"])],
        skeleton: [skeletonEntry("r-0"), skeletonEntry("r-1")],
        skeletonComplete: true,
        invalidated: false,
      }),
      rendered: [model("r-1"), model("r-2-past-end")],
    });

    expect(rows).toHaveLength(3);
    // The list stays `rowCount` long; the unplaceable row falls to the tail
    // rather than rendering beyond the end of the transcript.
    expect(kinds(rows)).toEqual(["P:0", "H:r-1", "H:r-2-past-end"]);
  });

  it("keeps a streaming row at the tail when a stale span also backs it", () => {
    // The row cannot take its old ordinal - the replacement skeleton has
    // already filled that slot without naming it - so it reaches the tail
    // gate as unplaced. It is also STREAMING, which makes it the newest thing
    // the client holds, and "stale also backs it" is the ordinary condition
    // for an active row: the turn streaming now is the turn a rebase most
    // recently demoted. Suppressing it here is how an active row disappears
    // until replacement hydration arrives.
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 2,
        spans: [],
        skeleton: [skeletonEntry("r-0"), skeletonEntry("r-1")],
        skeletonComplete: false,
        invalidated: false,
        staleSpans: [span(0, ["streaming-row"])],
      }),
      rendered: [{ ...model("streaming-row"), statusLabel: "Streaming" }],
    });

    expect(kinds(rows)).toEqual(["P:0", "P:1", "H:streaming-row"]);
  });

  describe("working row the skeleton names but no pass seated", () => {
    const working = {
      ...modelWithoutPersistentMessageId("assistant:t1"),
      content: "",
      statusLabel: "Streaming" as const,
      runState: "running" as const,
    };

    it.each([
      {
        name: "past rowCount",
        window: {
          rowCount: 1,
          spans: [span(0, ["u-1"])],
          skeleton: [skeletonEntry("u-1"), skeletonEntry("assistant:t1")],
        },
        rendered: [model("u-1"), working],
        expected: ["H:u-1", "H:assistant:t1"],
      },
      {
        name: "at an ordinal another span row holds",
        window: {
          rowCount: 2,
          spans: [span(0, ["u-0", "u-1"])],
          skeleton: [skeletonEntry("u-0"), skeletonEntry("assistant:t1")],
        },
        rendered: [model("u-0"), model("u-1"), working],
        expected: ["H:u-0", "H:u-1", "H:assistant:t1"],
      },
      {
        name: "at an ordinal suppressed for a withheld span row",
        window: {
          rowCount: 2,
          spans: [span(0, ["u-0", "withheld"])],
          skeleton: [skeletonEntry("u-0"), skeletonEntry("assistant:t1")],
        },
        rendered: [model("u-0"), working],
        expected: ["H:u-0", "H:assistant:t1"],
      },
    ])("draws it at the tail when the skeleton names it $name", (c) => {
      const rows = transcriptListRows({
        splitLongTurns: true,
        oldHistory: null,
        window: windowOf({
          ...c.window,
          skeletonComplete: false,
          invalidated: false,
        }),
        rendered: c.rendered,
      });

      expect(kinds(rows)).toEqual(c.expected);
      // The live tail owns no ordinal slot.
      expect(rows.at(-1)).toMatchObject({ kind: "hydrated", ordinal: null });
    });

    it("seats it at its own ordinal when the skeleton names a free one, with no placeholder and no tail copy", () => {
      const rows = transcriptListRows({
        splitLongTurns: true,
        oldHistory: null,
        window: windowOf({
          rowCount: 2,
          spans: [span(0, ["u-1"])],
          skeleton: [skeletonEntry("u-1"), skeletonEntry("assistant:t1")],
          skeletonComplete: false,
          invalidated: false,
        }),
        rendered: [model("u-1"), working],
      });

      expect(kinds(rows)).toEqual(["H:u-1", "H:assistant:t1"]);
      expect(rows.at(-1)).toMatchObject({ kind: "hydrated", ordinal: 1 });
    });
  });

  describe("persisted active-turn working row (statusLabel: null, runState: running)", () => {
    const persistedWorking: ChatMessageModel = {
      ...modelWithPersistentMessageId("assistant:provider-turn", "m-asst"),
      content: "",
      statusLabel: null,
      runState: "running",
    };

    const remappedAssistantRecord: Extract<Message, { role: "assistant" }> = {
      ...steeredAssistant("provider-turn", "unused"),
      messageId: "m-asst",
      blocks: [],
    };

    it("seats a remapped persisted working row in place when fresh and stale spans still name the provisional id", () => {
      const rows = transcriptListRows({
        splitLongTurns: true,
        oldHistory: null,
        window: windowOf({
          rowCount: 2,
          spans: [
            {
              ...span(0, ["u-1", "assistant:launch-turn"]),
              messages: [remappedAssistantRecord],
            },
          ],
          staleSpans: [
            {
              ...span(0, ["u-1", "assistant:launch-turn"]),
              messages: [remappedAssistantRecord],
            },
          ],
          skeleton: [
            skeletonEntry("u-1"),
            skeletonEntry("assistant:launch-turn"),
          ],
          skeletonComplete: true,
          invalidated: false,
        }),
        rendered: [model("u-1"), persistedWorking],
      });

      expect(kinds(rows)).toEqual(["H:u-1", "H:assistant:provider-turn"]);
      expect(rows[1]).toMatchObject({
        kind: "hydrated",
        key: "assistant:provider-turn",
        ordinal: 1,
      });
    });

    it("draws a persisted working row at the tail when the skeleton names it past rowCount", () => {
      const rows = transcriptListRows({
        splitLongTurns: true,
        oldHistory: null,
        window: windowOf({
          rowCount: 1,
          spans: [span(0, ["u-1"])],
          skeleton: [
            skeletonEntry("u-1"),
            skeletonEntry("assistant:provider-turn"),
          ],
          skeletonComplete: false,
          invalidated: false,
        }),
        rendered: [model("u-1"), persistedWorking],
      });

      expect(kinds(rows)).toEqual(["H:u-1", "H:assistant:provider-turn"]);
      expect(rows.at(-1)).toMatchObject({ kind: "hydrated", ordinal: null });
    });

    it("seats a remapped persisted working row in place across an invalidated reindex void", () => {
      const rows = transcriptListRows({
        splitLongTurns: true,
        oldHistory: null,
        window: windowOf({
          rowCount: 2,
          spans: [],
          staleSpans: [
            {
              ...span(0, ["u-1", "assistant:launch-turn"]),
              messages: [remappedAssistantRecord],
            },
          ],
          skeleton: [],
          carriedSkeleton: [
            skeletonEntry("u-1"),
            skeletonEntry("assistant:launch-turn"),
          ],
          skeletonComplete: false,
          invalidated: true,
        }),
        rendered: [model("u-1"), persistedWorking],
      });

      expect(kinds(rows)).toEqual(["H:u-1", "H:assistant:provider-turn"]);
      expect(rows[1]).toMatchObject({
        kind: "hydrated",
        key: "assistant:provider-turn",
        ordinal: 1,
      });
    });

    it("does not hijack a genuinely withheld historical assistant row in the same span", () => {
      // A pinned-todo-only historical turn still has its own assistant record
      // carrying `old-turn` in the span. Its ordinal stays suppressed and the
      // active working row seats at its own ordinal instead.
      const historicalWithheld: Extract<Message, { role: "assistant" }> = {
        ...steeredAssistant("old-turn", "unused"),
        messageId: "m-old",
        blocks: [],
      };
      const rows = transcriptListRows({
        splitLongTurns: true,
        oldHistory: null,
        window: windowOf({
          rowCount: 3,
          spans: [
            {
              ...span(0, [
                "u-1",
                "assistant:old-turn",
                "assistant:launch-turn",
              ]),
              messages: [historicalWithheld, remappedAssistantRecord],
            },
          ],
          skeleton: [
            skeletonEntry("u-1"),
            skeletonEntry("assistant:old-turn"),
            skeletonEntry("assistant:launch-turn"),
          ],
          skeletonComplete: true,
          invalidated: false,
        }),
        rendered: [model("u-1"), persistedWorking],
      });

      expect(kinds(rows)).toEqual(["H:u-1", "H:assistant:provider-turn"]);
      expect(rows[1]).toMatchObject({
        kind: "hydrated",
        key: "assistant:provider-turn",
        ordinal: 2,
      });
    });

    it("does not match a different slice suffix when seating a remapped active row", () => {
      // A bare active row `assistant:provider-turn` must not seat into a split
      // slice slot `assistant:launch-turn:part:0` (whose suffix is `:part:0`).
      const rows = transcriptListRows({
        splitLongTurns: true,
        oldHistory: null,
        window: windowOf({
          rowCount: 2,
          spans: [
            {
              ...span(0, ["u-1", "assistant:launch-turn:part:0"]),
              messages: [remappedAssistantRecord],
            },
          ],
          skeleton: [
            skeletonEntry("u-1"),
            skeletonEntry("assistant:launch-turn:part:0"),
          ],
          skeletonComplete: true,
          invalidated: false,
        }),
        rendered: [model("u-1"), persistedWorking],
      });

      expect(kinds(rows)).toEqual(["H:u-1", "H:assistant:provider-turn"]);
      expect(rows[1]).toMatchObject({
        kind: "hydrated",
        key: "assistant:provider-turn",
        ordinal: null,
      });
    });
  });

  it("still withholds a stale-only row that nothing live backs", () => {
    // The other half of the same gate, and the reason it exists: pre-rebase
    // history whose place in the new space is unknown stays behind its
    // placeholder rather than being published at the tail, a position it
    // never had.
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 2,
        spans: [],
        skeleton: [skeletonEntry("r-0"), skeletonEntry("r-1")],
        skeletonComplete: false,
        invalidated: false,
        staleSpans: [span(0, ["history-row"])],
      }),
      rendered: [model("history-row")],
    });

    expect(kinds(rows)).toEqual(["P:0", "P:1"]);
  });

  it("suppresses the ordinal of a carried row the index names and the renderer withheld", () => {
    // The same inference the fresh-span pass makes from the same evidence: the
    // tier proves the body is HELD, so a missing model is renderer POLICY
    // (an assistant row whose only segments were lifted into the pinned-todo
    // dock) rather than a row this client is waiting for. Falling through to a
    // placeholder makes a rebase materialize a row that was deliberately
    // absent before it and will be absent again after it.
    //
    // Gated on the replacement index still NAMING the row, which is what
    // separates a withheld row from one the rebase merely re-sliced under new
    // ids - `withholds a sibling slice of a stale-held record from the live
    // tail` is that case, and it must keep its placeholder.
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 2,
        spans: [],
        skeleton: [skeletonEntry("withheld-row"), skeletonEntry("carried-row")],
        skeletonComplete: false,
        invalidated: false,
        staleSpans: [span(0, ["withheld-row", "carried-row"])],
      }),
      rendered: [model("carried-row")],
    });

    expect(kinds(rows)).toEqual(["H:carried-row"]);
  });

  // This pin used to guard "the FRESHEST carry wins a
  // duplicated row", back when `servedAt`/`touchedAt` were independent SCALARS
  // per span - two spans could disagree about a shared row's recency even
  // while (as here) neither carries any backing record at all. Class E moved
  // those clocks onto the per-record LEDGER (`spanServeStamp`/derived from
  // `window.records`), so a span with no `messages`/`events` now derives a
  // serve stamp of 0 regardless of any `servedAt` fixture override - and even
  // if both fixtures DID reference the same messageId for "dup", single
  // ownership means they would read the identical ledger entry and tie
  // anyway (the same dissolution `transcript-window.test.ts`'s "keeps the
  // carry the renderer draws from..." pin already documents). Either way the
  // two carries here tie, and `staleSpansByFreshestServe`'s documented,
  // load-bearing tie-break - stable, earliest-first - is what now decides:
  // the OLDER coordinate wins. This is not a content regression (there is
  // only one copy of "dup" to render, whichever ordinal it lands on), so the
  // test is migrated to pin that actual, deterministic tie-break outcome
  // rather than a freshness rule the ledger no longer has the vocabulary to
  // express.
  it("resolves a duplicated stale row via the tie-break's earliest-span order", () => {
    const older: SpanFixture = {
      ...span(0, ["only-in-old", "dup"]),
      servedAt: 5,
    };
    const newer: SpanFixture = { ...span(4, ["dup"]), servedAt: 9 };
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 6,
        spans: [],
        skeleton: [],
        skeletonComplete: false,
        invalidated: false,
        staleSpans: [older, newer],
      }),
      rendered: [model("only-in-old"), model("dup")],
    });

    // Both carries tie at a derived serve stamp of 0 (see the migration note
    // above), so the stable earliest-first tie-break in
    // `staleSpansByFreshestServe` hands `dup` to `older`'s coordinate (1),
    // not `newer`'s (4). Exactly one "dup" row renders either way.
    expect(kinds(rows)).toEqual([
      "H:only-in-old",
      "H:dup",
      "P:2",
      "P:3",
      "P:4",
      "P:5",
    ]);
  });

  it("withholds a steer row inferred from a turn only the stale tier holds", () => {
    // An INFERRED row was never served, so no id-set fold can contain it: the
    // steer entry `planAssistantTurnRows` emits for a turn holding a steer
    // block takes a synthesized `steer:<queueItemId>` id when the steered user
    // record is absent, and that string appears in no span's `rowIds` and in
    // no record. Both id channels therefore miss, and pre-rebase steer content
    // is published at the live tail - a position it never had.
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [],
        skeletonComplete: false,
        invalidated: false,
        staleSpans: [
          {
            ...span(0, [assistantRowId("turn-steered")]),
            messages: [steeredAssistant("turn-steered", "q-1")],
          },
        ],
      }),
      rendered: [
        modelWithoutPersistentMessageId(queueSteerRowId("q-1")),
        model(assistantRowId("turn-steered")),
      ],
    });

    expect(kinds(rows)).toEqual(["H:" + assistantRowId("turn-steered")]);
  });

  it("projects the whole history ONCE when both tiers ask a steer question", () => {
    // `appendUnplacedRenderedRows` reaches both lookups for a single model: a
    // synthesized steer row answers the stale question through the projection,
    // and is then asked the live one. Both used to project independently, so a
    // render paid two O(history) folds - on the per-token path, in the module
    // arranged to keep that shape off it.
    //
    // Both turn sets have to be non-empty or this passes for the wrong reason:
    // each side skips the fold outright on an empty set, so a fixture with only
    // a stale steer would count one either way. Hence a transient live
    // assistant on a DIFFERENT turn - same turn would make the stale-ONLY
    // scoping delete it and take the stale side back to zero.
    const liveTransient = {
      ...steeredAssistant("turn-live", "q-2"),
      messageId: transientLiveAssistantMessageId("turn-live"),
    };
    vi.mocked(projectTranscriptRows).mockClear();

    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [],
        skeletonComplete: false,
        invalidated: false,
        liveMessages: [liveTransient],
        staleSpans: [
          {
            ...span(0, [assistantRowId("turn-stale")]),
            messages: [steeredAssistant("turn-stale", "q-1")],
          },
        ],
      }),
      rendered: [
        modelWithoutPersistentMessageId(queueSteerRowId("q-1")),
        model(assistantRowId("turn-stale")),
      ],
    });

    // The answer both folds produced, unchanged: the stale-only steer row is
    // withheld from the tail.
    expect(kinds(rows)).toEqual(["H:" + assistantRowId("turn-stale")]);
    expect(vi.mocked(projectTranscriptRows)).toHaveBeenCalledTimes(1);
  });

  it("keeps a steer row whose turn the LIVE tier also holds", () => {
    // The other direction, and the one this pass has twice been bitten by:
    // a turn the live tier also holds is not pre-rebase history, and the turn
    // streaming right now is the turn a rebase most recently demoted. Scoping
    // the steer projection to stale-ONLY turns is what keeps the current row
    // at the tail instead of hiding it until replacement hydration arrives.
    const streaming = steeredAssistant("turn-steered", "q-1");
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [],
        skeletonComplete: false,
        invalidated: false,
        liveMessages: [streaming],
        staleSpans: [
          {
            ...span(0, [assistantRowId("turn-steered")]),
            messages: [streaming],
          },
        ],
      }),
      rendered: [
        modelWithoutPersistentMessageId(queueSteerRowId("q-1")),
        model(assistantRowId("turn-steered")),
      ],
    });

    expect(kinds(rows)).toEqual([
      "H:" + assistantRowId("turn-steered"),
      "H:" + queueSteerRowId("q-1"),
    ]);
  });

  /**
   * A same-turn steer split into TWO host frames, reproduced independently of
   * the host's publish order.
   *
   * The host splits a steered turn into two assistant records around the
   * steered USER record, then re-projects the skeleton so the steer block's
   * row (the steered user's own messageId) sits BETWEEN the split's
   * `:part:0` and `:part:1` slice rows. Observed on staging: the host
   * published `messageAccepted` for the steered user and an index/snapshot
   * BEFORE the steer block existed - so that marker-less skeleton still names
   * the turn as ONE unsplit row (`assistant:<turnId>`) and the steered user's
   * own messageId as an ordinary TOP-LEVEL row at the last ordinal - and only
   * afterward did `blockDelta` add the steer block to the live active-turn
   * assistant. No fresh index/`reindexed` followed before the next paint, so
   * this is the mixed state the client actually rendered from: a stale,
   * marker-less skeleton next to LIVE records that already carry the marker.
   *
   * Two tests below both hand-build `rendered` rather than driving the real
   * `useRenderedMessages` hook: that hook needs a full `RenderedMessagesInput`
   * (pending sends, active turn, display context) that this module's own test
   * suite deliberately never wires in, and every steer fixture already in this
   * file (see `steeredAssistant` above, and the two `projects a live steer...`
   * tests) hand-builds its `rendered` array the same way. The shapes below
   * mirror those exactly: `modelWithPersistentMessageId(sliceId, transientId)`
   * for a slice backed by the live transient assistant record (as in "seats
   * every projected slice backed by one transient assistant record"), and
   * `modelWithoutPersistentMessageId(steeredMessageId)` for the nested steer
   * bubble (as in "projects a live steer with its retained span-backed user
   * dependency") - the row-projection convention that a model answering
   * through the steer channel carries no `persistentMessageId` of its own.
   */
  it("does not seat a mixed-state steer row above its own unplaced turn", () => {
    const turnId = "turn-mixed-steer";
    const queueItemId = "queue-mixed";
    const steeredMessageId = "steered-user-mixed";
    const transientId = transientLiveAssistantMessageId(turnId);

    const steeredUser: Extract<Message, { role: "user" }> = {
      role: "user",
      messageId: steeredMessageId,
      sender: { type: "user", userId: "owner-1" },
      message: {
        kind: "user",
        content: { type: "doc" },
        browserAnnotations: [],
      },
      timestamp: 2,
      sessionAnchor: null,
    };
    // The POST-blockDelta live assistant record: the steer block now sits
    // between two completed text blocks, which is what makes the turn SPLIT
    // (`planAssistantTurnRows`) into `:part:0` / steer / `:part:1` under the
    // canonical projection - the shape the stale skeleton below does not know
    // about yet.
    const transientAssistant: Extract<Message, { role: "assistant" }> = {
      role: "assistant",
      messageId: transientId,
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "codex",
        displayName: "Codex",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [
        {
          type: "text",
          blockId: "block-before",
          status: "completed",
          timestamp: 1,
          text: "before the steer",
          providerNotice: null,
        },
        {
          type: "steer",
          blockId: `steer-${queueItemId}`,
          status: "completed",
          timestamp: 2,
          queueItemId,
          messageId: steeredMessageId,
          content: { type: "doc" },
          mode: "safe_point",
          sender: null,
        },
        {
          type: "text",
          blockId: "block-after",
          status: "completed",
          timestamp: 3,
          text: "after the steer",
          providerNotice: null,
        },
      ],
      startedAt: 1,
      timestamp: 3,
      turnId,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    };

    const part0Id = assistantSliceRowId(turnId, 0, true);
    const part1Id = assistantSliceRowId(turnId, 1, true);
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        spans: [],
        rowCount: 4,
        // STALE / marker-less: the last skeleton the host published before
        // the steer block existed. It still names the turn as one unsplit
        // row and the steered user as an ordinary top-level row at its old
        // ordinal - no entry anywhere for `:part:0` / `:part:1`.
        skeleton: [
          skeletonEntry("prior-user"),
          skeletonEntry(assistantRowId(turnId)),
          skeletonEntry(steeredMessageId),
          skeletonEntry("later-indexed-row"),
        ],
        skeletonComplete: true,
        invalidated: false,
        liveMessages: [steeredUser, transientAssistant],
      }),
      rendered: [
        modelWithPersistentMessageId(part0Id, transientId),
        modelWithoutPersistentMessageId(steeredMessageId),
        modelWithPersistentMessageId(part1Id, transientId),
      ],
    });

    // No duplicate: the steered user's messageId draws exactly one row,
    // whichever position it lands at.
    const steerOccurrences = rows.filter(
      (row) => row.kind === "hydrated" && row.model.id === steeredMessageId,
    ).length;
    expect(steerOccurrences).toBe(1);

    const part0Index = rows.findIndex(
      (row) => row.kind === "hydrated" && row.model.id === part0Id,
    );
    const part1Index = rows.findIndex(
      (row) => row.kind === "hydrated" && row.model.id === part1Id,
    );
    const steerIndex = rows.findIndex(
      (row) => row.kind === "hydrated" && row.model.id === steeredMessageId,
    );

    // The canonical placement (what the host's OWN projection puts here, and
    // what a fresh reindex eventually corrects to): nested inside the turn,
    // after `:part:0` and before `:part:1` - never ahead of the turn's own
    // first row, and never merely adjacent to the row before it.
    expect(steerIndex).toBeGreaterThan(part0Index);
    expect(steerIndex).toBeLessThan(part1Index);
    // A virtualized slice can contain only a LATER member of a tall recovered
    // unit. It must still protect the unit's indexed position.
    expect(visibleOrdinalRange(rows, steerIndex, part1Index + 1)).toEqual({
      fromOrdinal: 1,
      toOrdinal: 2,
    });
    const laterIndex = rows.findIndex(
      (row) =>
        row.kind === "placeholder" && row.entry?.rowId === "later-indexed-row",
    );
    expect(part1Index).toBeLessThan(laterIndex);
  });

  it("merges multiple recovered split turns around surviving indexed rows", () => {
    const firstTurnId = "turn-first-split";
    const secondTurnId = "turn-second-split";
    const firstQueueId = "queue-first-split";
    const secondQueueId = "queue-second-split";
    const firstTransientId = transientLiveAssistantMessageId(firstTurnId);
    const secondTransientId = transientLiveAssistantMessageId(secondTurnId);
    const firstPart0 = assistantSliceRowId(firstTurnId, 0, true);
    const firstPart1 = assistantSliceRowId(firstTurnId, 1, true);
    const secondPart0 = assistantSliceRowId(secondTurnId, 0, true);
    const secondPart1 = assistantSliceRowId(secondTurnId, 1, true);
    const firstSteer = queueSteerRowId(firstQueueId);
    const secondSteer = queueSteerRowId(secondQueueId);

    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 5,
        spans: [],
        skeleton: [
          skeletonEntry("before-both"),
          skeletonEntry(assistantRowId(firstTurnId)),
          skeletonEntry("between-turns"),
          skeletonEntry(assistantRowId(secondTurnId)),
          skeletonEntry("after-both"),
        ],
        skeletonComplete: true,
        invalidated: false,
        liveMessages: [
          liveSplitAssistant(firstTurnId, firstQueueId),
          liveSplitAssistant(secondTurnId, secondQueueId),
        ],
      }),
      rendered: [
        modelWithPersistentMessageId(firstPart0, firstTransientId),
        modelWithoutPersistentMessageId(firstSteer),
        modelWithPersistentMessageId(firstPart1, firstTransientId),
        modelWithPersistentMessageId(secondPart0, secondTransientId),
        modelWithoutPersistentMessageId(secondSteer),
        modelWithPersistentMessageId(secondPart1, secondTransientId),
      ],
    });

    expect(kinds(rows)).toEqual([
      "P:0",
      `H:${firstPart0}`,
      `H:${firstSteer}`,
      `H:${firstPart1}`,
      "P:2",
      `H:${secondPart0}`,
      `H:${secondSteer}`,
      `H:${secondPart1}`,
      "P:4",
    ]);
    expect(
      rows.filter((row) => row.kind === "hydrated").map((row) => row.ordinal),
    ).toEqual([1, 1, 1, 3, 3, 3]);
  });

  it("keeps a stale-carried split row inside its recovered unit", () => {
    const turnId = "turn-stale-carried-split";
    const queueItemId = "queue-stale-carried-split";
    const transientId = transientLiveAssistantMessageId(turnId);
    const assistant = liveSplitAssistant(turnId, queueItemId);
    const part0Id = assistantSliceRowId(turnId, 0, true);
    const part1Id = assistantSliceRowId(turnId, 1, true);
    const steerId = queueSteerRowId(queueItemId);

    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 3,
        spans: [],
        staleSpans: [
          {
            ...span(2, [part0Id]),
            messages: [assistant],
          },
        ],
        skeleton: [
          skeletonEntry("prior-user"),
          skeletonEntry(assistantRowId(turnId)),
          undefined,
        ],
        skeletonComplete: true,
        invalidated: false,
        liveMessages: [assistant],
      }),
      rendered: [
        modelWithPersistentMessageId(part0Id, transientId),
        modelWithoutPersistentMessageId(steerId),
        modelWithPersistentMessageId(part1Id, transientId),
      ],
    });

    expect(kinds(rows)).toEqual([
      "P:0",
      `H:${part0Id}`,
      `H:${steerId}`,
      `H:${part1Id}`,
    ]);
    expect(rows.filter((row) => row.key === part0Id)).toHaveLength(1);
  });

  it("holds a split-turn row a fresh span already seated at its pre-split ordinal", () => {
    // The same mixed state, with the steered user's stale top-level row also
    // SERVED: the client asked for that range while the index was still
    // pre-split, so a fresh span carries the row id at the old ordinal. That
    // span is not newer evidence than the live record - it was built from the
    // same pre-split index - so the hold must outrank it. Seated by the span
    // instead, the row would draw at the stale ordinal AND be barred from the
    // tail unit by `placedRowIds`, which is the original defect reached
    // through the span tier.
    const turnId = "turn-span-seated-steer";
    const queueItemId = "queue-span-seated";
    const steeredMessageId = "steered-user-span-seated";
    const transientId = transientLiveAssistantMessageId(turnId);

    const steeredUser: Extract<Message, { role: "user" }> = {
      role: "user",
      messageId: steeredMessageId,
      sender: { type: "user", userId: "owner-1" },
      message: {
        kind: "user",
        content: { type: "doc" },
        browserAnnotations: [],
      },
      timestamp: 2,
      sessionAnchor: null,
    };
    const transientAssistant: Extract<Message, { role: "assistant" }> = {
      role: "assistant",
      messageId: transientId,
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "codex",
        displayName: "Codex",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [
        {
          type: "text",
          blockId: "block-before",
          status: "completed",
          timestamp: 1,
          text: "before the steer",
          providerNotice: null,
        },
        {
          type: "steer",
          blockId: `steer-${queueItemId}`,
          status: "completed",
          timestamp: 2,
          queueItemId,
          messageId: steeredMessageId,
          content: { type: "doc" },
          mode: "safe_point",
          sender: null,
        },
        {
          type: "text",
          blockId: "block-after",
          status: "completed",
          timestamp: 3,
          text: "after the steer",
          providerNotice: null,
        },
      ],
      startedAt: 1,
      timestamp: 3,
      turnId,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    };

    const part0Id = assistantSliceRowId(turnId, 0, true);
    const part1Id = assistantSliceRowId(turnId, 1, true);
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 3,
        // The served range: the prior user row and, at ordinal 2, the steered
        // user's own row id under the pre-split topology.
        spans: [
          {
            ...span(0, ["prior-user"]),
            messages: [],
          },
          {
            ...span(2, [steeredMessageId]),
            messages: [steeredUser],
          },
        ],
        skeleton: [
          skeletonEntry("prior-user"),
          skeletonEntry(assistantRowId(turnId)),
          skeletonEntry(steeredMessageId),
        ],
        skeletonComplete: true,
        invalidated: false,
        liveMessages: [steeredUser, transientAssistant],
      }),
      rendered: [
        modelWithPersistentMessageId("prior-user", "prior-user"),
        modelWithPersistentMessageId(part0Id, transientId),
        modelWithoutPersistentMessageId(steeredMessageId),
        modelWithPersistentMessageId(part1Id, transientId),
      ],
    });

    const steerOccurrences = rows.filter(
      (row) => row.kind === "hydrated" && row.model.id === steeredMessageId,
    ).length;
    expect(steerOccurrences).toBe(1);

    const part0Index = rows.findIndex(
      (row) => row.kind === "hydrated" && row.model.id === part0Id,
    );
    const part1Index = rows.findIndex(
      (row) => row.kind === "hydrated" && row.model.id === part1Id,
    );
    const steerIndex = rows.findIndex(
      (row) => row.kind === "hydrated" && row.model.id === steeredMessageId,
    );
    expect(steerIndex).toBeGreaterThan(part0Index);
    expect(steerIndex).toBeLessThan(part1Index);
    // The vacated ordinal draws nothing rather than a placeholder: a row is
    // there, and it is being drawn in the recovered unit.
    expect(
      rows.some((row) => row.kind === "placeholder" && row.ordinal === 2),
    ).toBe(false);
  });

  it("lands a pending-blockDelta steer bubble below its turn, not above it", () => {
    // The OTHER half of the same mixed state, timestamped one frame earlier:
    // the host has published `messageAccepted` for the steered user, but
    // `blockDelta` has not yet attached the steer block to the live assistant
    // record. Nothing here disagrees yet - the skeleton's marker-less shape
    // (unsplit turn row, steered user as an ordinary top-level row at the
    // last ordinal) is exactly what the CURRENT live records would also
    // project, so this is the control: the correct placement is below the
    // streaming turn, at the last ordinal. If a future change to the seating
    // rules ever moves it above the turn instead, that IS the staging
    // placement bug reproduced one frame earlier - so this assertion states
    // the correct expectation regardless of which way it fails.
    const turnId = "turn-pre-steer";
    const steeredMessageId = "steered-user-pre";
    const transientId = transientLiveAssistantMessageId(turnId);

    const steeredUser: Extract<Message, { role: "user" }> = {
      role: "user",
      messageId: steeredMessageId,
      sender: { type: "user", userId: "owner-1" },
      message: {
        kind: "user",
        content: { type: "doc" },
        browserAnnotations: [],
      },
      timestamp: 2,
      sessionAnchor: null,
    };
    // PRE-blockDelta: no steer block yet, so the turn is still unsplit.
    const transientAssistant: Extract<Message, { role: "assistant" }> = {
      role: "assistant",
      messageId: transientId,
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "codex",
        displayName: "Codex",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [
        {
          type: "text",
          blockId: "block-streaming",
          status: "streaming",
          timestamp: 1,
          text: "still going",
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
    };

    const assistantId = assistantRowId(turnId);
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 3,
        spans: [],
        skeleton: [
          skeletonEntry("prior-user"),
          skeletonEntry(assistantId),
          skeletonEntry(steeredMessageId),
        ],
        skeletonComplete: true,
        invalidated: false,
        liveMessages: [steeredUser, transientAssistant],
      }),
      rendered: [
        modelWithPersistentMessageId(assistantId, transientId),
        modelWithPersistentMessageId(steeredMessageId, steeredMessageId),
      ],
    });

    const steerOccurrences = rows.filter(
      (row) => row.kind === "hydrated" && row.model.id === steeredMessageId,
    ).length;
    expect(steerOccurrences).toBe(1);

    const assistantIndex = rows.findIndex(
      (row) => row.kind === "hydrated" && row.model.id === assistantId,
    );
    const steerIndex = rows.findIndex(
      (row) => row.kind === "hydrated" && row.model.id === steeredMessageId,
    );

    // Below the streaming turn - the last ordinal, not adjacent to the prior
    // user row above the turn.
    expect(steerIndex).toBeGreaterThan(assistantIndex);
    expect(rows[steerIndex].ordinal).toBe(2);
  });
});

describe("Codex retry row suppression", () => {
  it("withholds a settled retry slice without losing the canonical answer part", () => {
    const part0 = assistantSliceRowId("turn-retry-sparse", 0, true);
    const steer = queueSteerRowId("queue-retry-sparse");
    const part1 = assistantSliceRowId("turn-retry-sparse", 1, true);
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 3,
        spans: [span(0, [part0, steer, part1])],
        skeleton: [
          skeletonEntry(part0),
          skeletonEntry(steer),
          skeletonEntry(part1),
        ],
        skeletonComplete: true,
        invalidated: false,
      }),
      // The renderer has already withheld the settled retry-only part:0 row.
      rendered: [modelWithoutPersistentMessageId(steer), model(part1)],
    });

    expect(
      rows.map((row) => (row.kind === "hydrated" ? row.model.id : row.key)),
    ).toEqual([steer, part1]);
    expect(rows.some((row) => row.key === part0)).toBe(false);
    expect(
      rows.find((row) => row.kind === "hydrated" && row.model.id === part1)
        ?.ordinal,
    ).toBe(2);
  });
});

describe("tier-parameterized backing", () => {
  it("a Sending model the skeleton names with no live record behind it seats at its ordinal", () => {
    // BACKING_CHANNELS' status-label channel is live-only, and seatLiveRecords
    // now consumes the FULL live channel set (not the old row-id/persistent-id
    // subset). A model the renderer itself calls "Sending" is live-backed
    // through that channel alone - no span, no live record, no persistent id
    // needed - so it must seat at the ordinal the skeleton names for it.
    // Under the old two-channel seatLiveRecords this model backed nothing:
    // seating skipped it, and appendUnplacedRenderedRows also skips every
    // model the skeleton names, so it used to vanish behind a bare
    // placeholder instead of ever drawing.
    const pendingRowId = "pending-named-in-skeleton";
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [skeletonEntry(pendingRowId)],
        skeletonComplete: true,
        invalidated: false,
      }),
      rendered: [pendingModel(pendingRowId)],
    });

    expect(kinds(rows)).toEqual([`H:${pendingRowId}`]);
    expect(rows.filter((row) => row.key === pendingRowId)).toHaveLength(1);
  });

  it("a skeleton-named setup card projected from live events seats at its ordinal", () => {
    // The setup-card channel is also live-only and was likewise absent from
    // the old two-channel seatLiveRecords. Mirrors the module's own
    // `projectedLiveSetupRowIds` fixture shape (see "keeps a setup card
    // projected from live events while invalidated" above): one live
    // `setup.*` event projects exactly one setup-card row for window index 0
    // at the event's timestamp, and the rendered model carrying that same
    // synthesized id is the only candidate for that createdAt, so it is the
    // one `projectedLiveSetupRowIds` returns.
    const setup: ChatEvent = {
      eventId: "setup-live-seated",
      type: "setup.running",
      timestamp: 2,
      clientActionId: null,
      actor: null,
      message: null,
      turnId: null,
      messageId: null,
      queueItemId: null,
      approvalId: null,
      blockId: null,
      severity: "info",
      metadata: { workspacePath: "/workspace" },
    };
    const setupRowId = "setup-card:chat-1:0:2";
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [skeletonEntry(setupRowId)],
        skeletonComplete: true,
        invalidated: false,
        liveEvents: [setup],
      }),
      rendered: [modelWithoutPersistentMessageId(setupRowId)],
    });

    expect(kinds(rows)).toEqual([`H:${setupRowId}`]);
    expect(rows[0].ordinal).toBe(0);
  });

  it("a Pending status backs nothing in the stale tier", () => {
    // The status-label channel is declared live-only in BACKING_CHANNELS
    // precisely so a model the renderer calls Pending can never be read as
    // STALE-backed off the label alone. Pin the observable half of that: a
    // Pending model with no record membership in any stale span still reaches
    // the tail (through its own live channel), while a row that genuinely
    // sits ONLY in a stale span, carries no Pending/Streaming label, and has
    // no live backing of its own stays withheld behind its placeholder - the
    // same contrast "still withholds a stale-only row that nothing live
    // backs" pins, with a Pending model added alongside to show the tier
    // boundary does not swallow it too.
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 2,
        spans: [],
        skeleton: [skeletonEntry("r-0"), skeletonEntry("r-1")],
        skeletonComplete: false,
        invalidated: false,
        staleSpans: [span(0, ["history-row"])],
      }),
      rendered: [pendingModel("pending-user"), model("history-row")],
    });

    expect(kinds(rows)).toEqual(["P:0", "P:1", "H:pending-user"]);
  });

  it("a steer-split model with no persistent id resolves through the steer channel on both tiers", () => {
    // The append-tail half of steer eligibility (stale-only suppression vs.
    // live-turn survival) is already pinned by "withholds a steer row
    // inferred from a turn only the stale tier holds" and "keeps a steer row
    // whose turn the LIVE tier also holds" above. What those never exercise
    // is seatLiveRecords: the old two-channel version (row ids + persistent
    // ids) could not answer for a steer row at all, since a steer projection
    // with no steered user record carries neither a row id any span drew nor
    // a persistent id any record owns - only the synthesized `steer:<queueItemId>`
    // id the steer channel matches. Seated at the ordinal the skeleton names
    // for it, exactly like the Pending and setup-card cases above.
    const turnId = "turn-live-steer-seated";
    const transient: Extract<Message, { role: "assistant" }> = {
      role: "assistant",
      messageId: transientLiveAssistantMessageId(turnId),
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "codex",
        displayName: "Codex",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [
        {
          blockId: "steer-seated",
          status: "completed",
          timestamp: 1,
          type: "steer",
          queueItemId: "queue-seated",
          messageId: "missing-steered-user-seated",
          content: { type: "doc" },
          mode: "safe_point",
          sender: null,
        },
      ],
      startedAt: 1,
      timestamp: 2,
      turnId,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    };
    const steerRowId = queueSteerRowId("queue-seated");
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [skeletonEntry(steerRowId)],
        skeletonComplete: true,
        invalidated: false,
        liveMessages: [transient],
      }),
      rendered: [modelWithoutPersistentMessageId(steerRowId)],
    });

    expect(kinds(rows)).toEqual([`H:${steerRowId}`]);
    expect(rows[0].ordinal).toBe(0);
  });
});

/*
 * A send voids the index, and before the carried skeleton every row in the
 * list changed key at once - LegendList then re-walked the whole transcript
 * against sizes it had cached for OTHER rows under the synthetic keys, and the
 * reader jumped. These drive the real folds into the real merge and pin that a
 * row the client can still name keeps its key from the void to completeness.
 */
describe("the carried skeleton through a void", () => {
  function entry(
    rowId: string,
    role: RowSkeletonEntry["role"],
    byteLength: number,
  ): RowSkeletonEntry {
    return {
      rowId,
      createdAt: 1000,
      role,
      byteLength,
      bodyDigest: `d-${rowId}`,
    };
  }

  /** A fresh object per call, as a redelivered chunk would carry. */
  function heterogeneous(rowIds: readonly string[]): RowSkeletonEntry[] {
    return rowIds.map((rowId, index) =>
      entry(rowId, index % 2 === 0 ? "user" : "assistant", 64 << index),
    );
  }

  function userRecord(messageId: string): Extract<Message, { role: "user" }> {
    return {
      role: "user",
      messageId,
      sender: { type: "user", userId: "owner-1" },
      message: {
        kind: "user",
        content: { type: "doc" },
        browserAnnotations: [],
      },
      timestamp: 1,
      sessionAnchor: null,
    };
  }

  function snapshot(
    window: TranscriptWindow,
    epoch: number,
    rowCount: number,
  ): TranscriptWindow {
    return applyWindowedSnapshot(
      window,
      {
        epoch,
        rowCount,
        indexRevision: null,
        tail: { fromOrdinal: rowCount, messages: [], events: [] },
      },
      null,
      null,
    );
  }

  function chunk(
    window: TranscriptWindow,
    fromOrdinal: number,
    entries: readonly RowSkeletonEntry[],
    isFinal: boolean,
  ): TranscriptWindow {
    return applySkeletonChunk(window, {
      epoch: window.epoch,
      fromOrdinal,
      entries: [...entries],
      isFinal,
    });
  }

  function opened(rowIds: readonly string[]): TranscriptWindow {
    return chunk(
      snapshot(emptyTranscriptWindow(), 1, rowIds.length),
      0,
      heterogeneous(rowIds),
      true,
    );
  }

  function reindexed(
    window: TranscriptWindow,
    epoch: number,
    rowCount: number,
  ): TranscriptWindow {
    return applyIndexChange(window, {
      activeTurnId: null,
      epoch,
      rowCount,
      indexRevision: 1,
      changes: [{ type: "reindexed" }],
    });
  }

  function keys(rows: readonly TranscriptListRow[]): string[] {
    return rows.map((row) => row.key);
  }

  function provenances(rows: readonly TranscriptListRow[]): string[] {
    return rows.map((row) =>
      row.kind === "placeholder" ? row.provenance : row.kind,
    );
  }

  function expectUniqueKeys(rows: readonly TranscriptListRow[]): void {
    expect(new Set(keys(rows)).size).toBe(rows.length);
  }

  it("keeps every surviving key from the void through to completeness", () => {
    const ids = ["r-0", "r-1", "r-2", "r-3", "r-4", "r-5"];
    const pending = pendingModel("pending-send");
    const before = opened(ids);
    const beforeRows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: before,
      rendered: [pending],
    });
    expect(keys(beforeRows)).toEqual([...ids, "pending-send"]);

    // The send: one new row, and the index voided under it.
    const voided = reindexed(before, 2, 7);
    expect(voided.invalidated).toBe(true);
    const voidRows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: voided,
      rendered: [pending],
    });
    // The new ordinal is the send itself, so it takes no placeholder.
    expect(keys(voidRows)).toEqual([...ids, "pending-send"]);
    expect(provenances(voidRows)).toEqual([
      ...ids.map(() => "carried"),
      "hydrated",
    ]);
    // Each carried row shows the descriptor the voided index held for it.
    voidRows.slice(0, 6).forEach((row, ordinal) => {
      expect(row.kind === "placeholder" ? row.entry : null).toBe(
        before.skeleton[ordinal],
      );
    });

    const partial = chunk(voided, 0, heterogeneous(["r-0", "r-1"]), false);
    const partialRows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: partial,
      rendered: [pending],
    });
    expect(keys(partialRows)).toEqual(keys(voidRows));
    expect(provenances(partialRows).slice(0, 3)).toEqual([
      "index",
      "index",
      "carried",
    ]);

    const snapshotted = snapshot(partial, 2, 7);
    expect(snapshotted.invalidated).toBe(false);
    const snapshotRows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: snapshotted,
      rendered: [pending],
    });
    expect(keys(snapshotRows)).toEqual(keys(voidRows));

    const ranged = applyRangeResponse(
      snapshotted,
      {
        requestId: "req-0",
        epoch: 2,
        fromOrdinal: 0,
        rowIds: ["r-0", "r-1"],
        incompleteRowIds: [],
        messages: [userRecord("r-0"), userRecord("r-1")],
        events: [],
        rowContext: {},
        reachedStart: true,
        reachedEnd: false,
      },
      null,
      null,
    );
    const hydratedModels = [model("r-0"), model("r-1"), pending];
    const rangeRows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: ranged,
      rendered: hydratedModels,
    });
    expect(keys(rangeRows)).toEqual(keys(voidRows));
    expect(kinds(rangeRows).slice(0, 3)).toEqual(["H:r-0", "H:r-1", "P:2"]);

    // A null-revision snapshot announces a full restream, from ordinal 0.
    const restreaming = chunk(
      ranged,
      0,
      heterogeneous(["r-0", "r-1", "r-2", "r-3"]),
      false,
    );
    const restreamRows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: restreaming,
      rendered: hydratedModels,
    });
    expect(keys(restreamRows)).toEqual(keys(voidRows));
    expect(provenances(restreamRows).slice(2, 6)).toEqual([
      "index",
      "index",
      "carried",
      "carried",
    ]);

    const complete = chunk(
      restreaming,
      4,
      heterogeneous(["r-4", "r-5", "r-6"]),
      true,
    );
    expect(complete.skeletonComplete).toBe(true);
    const completeRows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: complete,
      rendered: hydratedModels,
    });
    expect(keys(completeRows)).toEqual([...ids, "r-6", "pending-send"]);

    for (const rows of [
      voidRows,
      partialRows,
      snapshotRows,
      rangeRows,
      restreamRows,
      completeRows,
    ]) {
      expectUniqueKeys(rows);
      // A carried row is never hydrated by the carry: a new epoch still owes
      // the bodies an authoritative range.
      for (const row of rows) {
        if (row.ordinal !== null && row.ordinal >= 2) {
          expect(row.kind).toBe("placeholder");
        }
      }
    }
  });

  it("bounds prefix and carry ordinal builds across a large rebase and discarded replay", async () => {
    const rowIds = Array.from({ length: 1024 }, (_unused, index) =>
      index === 1022 ? "worker-skills:row-1022" : `row-${index}`,
    );
    const initial = opened(rowIds);
    let prefixBuilds = 0;
    let carryBuilds = 0;
    const countBuilds = (
      skeleton: TranscriptWindow["skeleton"],
      increment: () => void,
    ): TranscriptWindow["skeleton"] =>
      new Proxy(skeleton, {
        get(target, property, receiver): unknown {
          if (property === "forEach") {
            return (
              callback: (
                entry: RowSkeletonEntry | undefined,
                ordinal: number,
                entries: readonly (RowSkeletonEntry | undefined)[],
              ) => void,
            ) => {
              increment();
              target.forEach(callback);
            };
          }
          return Reflect.get(target, property, receiver);
        },
      });
    const observedCarry = countBuilds(initial.skeleton, () => {
      carryBuilds += 1;
    });
    const rebased = reindexed(
      { ...initial, skeleton: observedCarry },
      2,
      rowIds.length,
    );
    const partialChunk = chunk(
      rebased,
      0,
      heterogeneous(rowIds.slice(0, 512)),
      false,
    );
    const observedPrefix = countBuilds(partialChunk.skeleton, () => {
      prefixBuilds += 1;
    });
    const partial = { ...partialChunk, skeleton: observedPrefix };
    expect(partial.skeleton[0]).toBe(initial.skeleton[0]);
    expect(partial.skeleton[511]).toBe(initial.skeleton[511]);
    const rowsFor = (window: TranscriptWindow) =>
      transcriptListRows({
        splitLongTurns: true,
        oldHistory: null,
        window,
        rendered: [],
      });

    const partialRows = rowsFor(partial);
    expect(keys(partialRows)).toEqual(rowIds);
    expect(partialRows[1022]).toMatchObject({
      kind: "placeholder",
      key: "worker-skills:row-1022",
      provenance: "carried",
    });

    const unavailableRows = rowsFor({
      ...partial,
      unavailableRowIds: [rowIds[0]],
      unavailableRowOrdinals: [0],
    });
    expect(unavailableRows[0]).toMatchObject({
      kind: "placeholder",
      key: rowIds[0],
      unavailable: true,
    });
    const availableRows = rowsFor(partial);
    expect(availableRows[0]).toMatchObject({
      kind: "placeholder",
      key: rowIds[0],
    });
    expect(availableRows[0]).not.toHaveProperty("unavailable");

    const drawnWindow = windowOf({
      rowCount: partial.rowCount,
      spans: [
        {
          ...span(1022, ["worker-skills:row-1022"]),
          messages: [userRecord("worker-skills:row-1022")],
        },
      ],
      skeleton: partial.skeleton,
      carriedSkeleton: partial.carriedSkeleton,
      skeletonComplete: false,
      invalidated: false,
    });
    const otherPane = () =>
      transcriptListRows({
        splitLongTurns: true,
        oldHistory: null,
        window: { ...drawnWindow, screenScope: partial.screenScope },
        rendered: [model("worker-skills:row-1022")],
      });
    const drawnRows = otherPane();
    expect(drawnRows[1]).toBe(partialRows[1]);
    expect(
      keys(drawnRows).filter((key) => key === "worker-skills:row-1022"),
    ).toHaveLength(1);
    expect(drawnRows[1022]?.kind).toBe("hydrated");
    expect(rowsFor(partial)[1022]).toEqual(partialRows[1022]);
    expect(otherPane()[1022]?.kind).toBe("hydrated");

    const finished = chunk(
      partial,
      512,
      heterogeneous(rowIds.slice(512)),
      true,
    );
    const finishedRows = rowsFor(finished);
    expect(finishedRows[1]).toBe(partialRows[1]);
    expect(keys(finishedRows)).toEqual(rowIds);
    expect(provenances(finishedRows)).toEqual(rowIds.map(() => "index"));
    expect(finished.skeleton[700]).toBe(initial.skeleton[700]);
    expect(finished.carriedSkeleton).toEqual([]);

    prefixBuilds = 0;
    carryBuilds = 0;
    const discardedRows = rowsFor(partial);
    const replayedRows = rowsFor(partial);
    expect(keys(discardedRows)).toEqual(rowIds);
    expect(keys(replayedRows)).toEqual(rowIds);
    expect(prefixBuilds).toBeLessThanOrEqual(1);
    expect(carryBuilds).toBeLessThanOrEqual(1);
    const prefixOrdinals = skeletonOrdinalByRowId(observedPrefix);
    const carryOrdinals = skeletonOrdinalByRowId(observedCarry);
    expect(skeletonOrdinalByRowId(observedPrefix)).toBe(prefixOrdinals);
    expect(skeletonOrdinalByRowId(observedCarry)).toBe(carryOrdinals);
    expect(prefixOrdinals.get("row-511")).toBe(511);
    expect(carryOrdinals.get("worker-skills:row-1022")).toBe(1022);

    const currentAgain = rowsFor(finished);
    finishedRows.forEach((row, ordinal) => {
      expect(currentAgain[ordinal]).toBe(row);
    });

    await Promise.resolve();

    const prefixAfterIdle = skeletonOrdinalByRowId(observedPrefix);
    const carryAfterIdle = skeletonOrdinalByRowId(observedCarry);
    expect(prefixAfterIdle).not.toBe(prefixOrdinals);
    expect(carryAfterIdle).not.toBe(carryOrdinals);
    expect(prefixBuilds).toBe(2);
    expect(carryBuilds).toBe(2);
  });

  it("gives a renamed row its new seat mid-void without dropping its key", () => {
    // The replacement index inserts a row before the carried range, so every
    // carried ordinal after it is stale. A chunk landing WHILE the window is
    // still invalidated names `a` one ordinal down: its key moves with it, and
    // its old carried seat yields rather than draw it twice.
    const voided = reindexed(opened(["a", "b", "c", "d"]), 2, 5);
    const shifted = chunk(voided, 0, heterogeneous(["new", "a"]), false);
    expect(shifted.invalidated).toBe(true);

    const shiftedRows = transcriptListRows({
      window: shifted,
      rendered: [],
      splitLongTurns: true,
      oldHistory: null,
    });
    expect(keys(shiftedRows)).toEqual([
      "new",
      "a",
      "c",
      "d",
      unplacedRowKey(4),
    ]);
    expect(provenances(shiftedRows)).toEqual([
      "index",
      "index",
      "carried",
      "carried",
      "index",
    ]);

    // `b`'s old seat is authority's now, so it is absent - not duplicated -
    // until the chunk naming it arrives.
    const complete = chunk(shifted, 2, heterogeneous(["b", "c", "d"]), true);
    const completeRows = transcriptListRows({
      window: complete,
      rendered: [],
      splitLongTurns: true,
      oldHistory: null,
    });
    expect(keys(completeRows)).toEqual(["new", "a", "b", "c", "d"]);
    expectUniqueKeys(shiftedRows);
  });

  it("drops a carried row the complete replacement never names", () => {
    const voided = reindexed(opened(["a", "b", "c"]), 2, 2);
    // Ordinals past the new `rowCount` are never emitted.
    expect(
      keys(
        transcriptListRows({
          window: voided,
          rendered: [],
          splitLongTurns: true,
          oldHistory: null,
        }),
      ),
    ).toEqual(["a", "b"]);

    const partial = chunk(voided, 0, heterogeneous(["a"]), false);
    expect(
      keys(
        transcriptListRows({
          window: partial,
          rendered: [],
          splitLongTurns: true,
          oldHistory: null,
        }),
      ),
    ).toEqual(["a", "b"]);

    const complete = chunk(partial, 1, heterogeneous(["c"]), true);
    expect(complete.carriedSkeleton).toEqual([]);
    expect(
      keys(
        transcriptListRows({
          window: complete,
          rendered: [],
          splitLongTurns: true,
          oldHistory: null,
        }),
      ),
    ).toEqual(["a", "c"]);
  });

  it("keeps the first carry through a repeated void", () => {
    const first = reindexed(opened(["a", "b", "c"]), 2, 4);
    const second = reindexed(first, 3, 5);
    expect(
      keys(
        transcriptListRows({
          window: second,
          rendered: [],
          splitLongTurns: true,
          oldHistory: null,
        }),
      ),
    ).toEqual(["a", "b", "c", unplacedRowKey(3), unplacedRowKey(4)]);
  });

  it("keeps the last complete keys across an interrupted replacement", () => {
    const voided = reindexed(opened(["a", "b", "c"]), 2, 3);
    const partial = chunk(voided, 0, heterogeneous(["a"]), false);
    const second = reindexed(partial, 3, 3);
    expect(
      keys(
        transcriptListRows({
          window: second,
          rendered: [],
          splitLongTurns: true,
          oldHistory: null,
        }),
      ),
    ).toEqual(["a", "b", "c"]);
  });

  it("empties the list on a zero-row void and carries nothing past it", () => {
    const zeroed = reindexed(opened(["a", "b"]), 2, 0);
    expect(
      transcriptListRows({
        window: zeroed,
        rendered: [],
        splitLongTurns: true,
        oldHistory: null,
      }),
    ).toEqual([]);

    const refilled = reindexed(zeroed, 3, 2);
    expect(
      keys(
        transcriptListRows({
          window: refilled,
          rendered: [],
          splitLongTurns: true,
          oldHistory: null,
        }),
      ),
    ).toEqual([unplacedRowKey(0), unplacedRowKey(1)]);
  });

  it("does not put a second slot beside a reply moved up by the replacement prefix", () => {
    const window = windowOf({
      rowCount: 4,
      spans: [],
      staleSpans: [span(2, ["held", "next"])],
      skeleton: [skeletonEntry("first"), skeletonEntry("held")],
      carriedSkeleton: ["removed", "first", "held", "next", "last"].map((id) =>
        skeletonEntry(id),
      ),
      skeletonComplete: false,
      invalidated: false,
    });
    const rows = transcriptListRows({
      window,
      rendered: [model("held"), model("next")],
      splitLongTurns: true,
      oldHistory: null,
    });
    expect(keys(rows)).toEqual(["first", "held", "next"]);
    expect(kinds(rows)).toEqual(["P:0", "H:held", "H:next"]);
  });

  it("keeps a hole in the carry an unplaced key", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 3,
        spans: [],
        skeleton: [],
        skeletonComplete: false,
        invalidated: true,
        carriedSkeleton: [skeletonEntry("a"), undefined, skeletonEntry("c")],
      }),
      rendered: [],
    });

    expect(keys(rows)).toEqual(["a", unplacedRowKey(1), "c"]);
    expect(rows[1]).toMatchObject({ entry: null, provenance: "index" });
  });

  it("does not emit a carried entry at an ordinal a split-turn hold suppressed", () => {
    // The live pre-split unit replaces the stale row at its old ordinal, and
    // that ordinal is suppressed. The carry still describes a row there, under
    // an id nothing else draws - so only suppression running first keeps it
    // out of the list.
    const turnId = "turn-carried-split";
    const queueItemId = "queue-carried-split";
    const transientId = transientLiveAssistantMessageId(turnId);
    const assistant = liveSplitAssistant(turnId, queueItemId);
    const part0Id = assistantSliceRowId(turnId, 0, true);
    const part1Id = assistantSliceRowId(turnId, 1, true);
    const steerId = queueSteerRowId(queueItemId);

    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 3,
        spans: [],
        staleSpans: [{ ...span(2, [part0Id]), messages: [assistant] }],
        skeleton: [
          skeletonEntry("prior-user"),
          skeletonEntry(assistantRowId(turnId)),
          undefined,
        ],
        skeletonComplete: false,
        invalidated: false,
        liveMessages: [assistant],
        carriedSkeleton: [undefined, undefined, skeletonEntry("old-row-2")],
      }),
      rendered: [
        modelWithPersistentMessageId(part0Id, transientId),
        modelWithoutPersistentMessageId(steerId),
        modelWithPersistentMessageId(part1Id, transientId),
      ],
    });

    expect(kinds(rows)).toEqual([
      "P:0",
      `H:${part0Id}`,
      `H:${steerId}`,
      `H:${part1Id}`,
    ]);
    expect(keys(rows)).not.toContain("old-row-2");
  });

  it("keeps a turn a steer has split in its place, in order, until the replacement index names its slices", () => {
    const turnId = "turn-split-through-void";
    const queueItemId = "queue-split-through-void";
    const transientId = transientLiveAssistantMessageId(turnId);
    const part0Id = assistantSliceRowId(turnId, 0, true);
    const part1Id = assistantSliceRowId(turnId, 1, true);
    const steerId = queueSteerRowId(queueItemId);
    const before = windowOf({
      rowCount: 2,
      spans: [],
      skeleton: [
        skeletonEntry("prior-user"),
        skeletonEntry(assistantRowId(turnId)),
      ],
      skeletonComplete: true,
      invalidated: false,
      liveMessages: [liveSplitAssistant(turnId, queueItemId)],
    });
    const rowsOf = (window: TranscriptWindow): string[] =>
      keys(
        transcriptListRows({
          window,
          rendered: [
            modelWithPersistentMessageId(part0Id, transientId),
            modelWithoutPersistentMessageId(steerId),
            modelWithPersistentMessageId(part1Id, transientId),
          ],
          splitLongTurns: true,
          oldHistory: null,
        }),
      );
    const drawn = ["prior-user", part0Id, steerId, part1Id];
    expect(rowsOf(before)).toEqual(drawn);

    const voided = reindexed(before, 2, 4);
    expect(voided.invalidated).toBe(true);
    expect(rowsOf(voided)).toEqual(drawn);
    const snapshotted = snapshot(voided, 2, 4);
    expect(rowsOf(snapshotted)).toEqual(drawn);
    expect(
      rowsOf(chunk(snapshotted, 0, drawn.map(skeletonEntry), true)),
    ).toEqual(drawn);
  });

  it("seats a turn still held whole at the first slice the index names, and nothing at the later ones", () => {
    const turnId = "turn-index-split-first";
    const unsplitId = assistantRowId(turnId);
    const rows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: windowOf({
        rowCount: 5,
        spans: [],
        skeleton: [
          skeletonEntry("prior-user"),
          skeletonEntry(assistantSliceRowId(turnId, 0, true)),
          skeletonEntry("steered-user"),
          skeletonEntry(assistantSliceRowId(turnId, 1, true)),
          skeletonEntry("later-row"),
        ],
        skeletonComplete: true,
        invalidated: false,
      }),
      rendered: [
        modelWithPersistentMessageId(
          unsplitId,
          transientLiveAssistantMessageId(turnId),
        ),
      ],
    });
    expect(kinds(rows)).toEqual(["P:0", `H:${unsplitId}`, "P:2", "P:4"]);
  });

  it.each([false, true])(
    "keeps a turn held whole on screen when its first slice is indexed past the end, index void %s",
    (invalidated) => {
      const turnId = "turn-slice-past-end";
      const unsplitId = assistantRowId(turnId);
      const transientId = transientLiveAssistantMessageId(turnId);
      const rows = transcriptListRows({
        splitLongTurns: true,
        oldHistory: null,
        window: windowOf({
          rowCount: 1,
          spans: [],
          skeleton: [
            skeletonEntry("prior-user"),
            skeletonEntry(assistantSliceRowId(turnId, 0, true)),
          ],
          skeletonComplete: true,
          invalidated,
          liveMessages: [liveSplitAssistant(turnId, "queue-past-end")],
        }),
        rendered: [modelWithPersistentMessageId(unsplitId, transientId)],
      });
      expect(kinds(rows)).toEqual(["P:0", `H:${unsplitId}`]);
    },
  );

  it("never draws a live turn twice when the carry also names it", () => {
    // `voidedTranscriptWindow` keeps the transient live assistant so the
    // streaming turn stays on screen, and the index it voided named that
    // turn's row. The turn draws at its carried seat, and nowhere else.
    const turnId = "turn-live-through-void";
    const transientId = transientLiveAssistantMessageId(turnId);
    const transient: Extract<Message, { role: "assistant" }> = {
      ...steeredAssistant(turnId, "unused"),
      messageId: transientId,
      blocks: [],
    };
    const liveRowId = assistantRowId(turnId);
    const before = windowOf({
      rowCount: 2,
      spans: [],
      skeleton: [skeletonEntry("prior-user"), skeletonEntry(liveRowId)],
      skeletonComplete: true,
      invalidated: false,
      liveMessages: [transient],
    });
    const rendered = [modelWithPersistentMessageId(liveRowId, transientId)];

    const voided = reindexed(before, 2, 3);
    expect(voided.liveMessages).toEqual([transient]);
    const voidRows = transcriptListRows({
      window: voided,
      rendered,
      splitLongTurns: true,
      oldHistory: null,
    });
    expect(keys(voidRows)).toEqual([
      "prior-user",
      liveRowId,
      unplacedRowKey(2),
    ]);
    expectUniqueKeys(voidRows);

    // The same through the normal merge once the snapshot clears the void.
    const snapshotRows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: snapshot(voided, 2, 3),
      rendered,
    });
    expect(keys(snapshotRows)).toEqual(keys(voidRows));
    expectUniqueKeys(snapshotRows);
  });

  it("gives a row the skeleton or the carry holds twice one placeholder", () => {
    // A null-revision snapshot restreams into the array it already holds, so a
    // chunk moving `c` earlier leaves its old entry standing behind it - and a
    // void mid-stream returns to the last complete order.
    const restreaming = chunk(
      snapshot(opened(["a", "b", "c", "d"]), 1, 4),
      0,
      heterogeneous(["x", "c"]),
      false,
    );
    expect(restreaming.skeleton.map((held) => held?.rowId)).toEqual([
      "x",
      "c",
      "c",
      "d",
    ]);
    // Before the void the prefix wins over the inherited copy.
    const restreamRows = transcriptListRows({
      splitLongTurns: true,
      oldHistory: null,
      window: restreaming,
      rendered: [],
    });
    expectUniqueKeys(restreamRows);
    expect(keys(restreamRows)).toEqual(["x", "c", unplacedRowKey(2), "d"]);
    expect(restreamRows.filter((row) => row.key === "c")).toEqual([
      expect.objectContaining({ kind: "placeholder", provenance: "index" }),
    ]);

    const voided = reindexed(restreaming, 2, 4);
    expect(voided.carriedSkeleton).toBe(restreaming.carriedSkeleton);

    const rows = transcriptListRows({
      window: voided,
      rendered: [],
      splitLongTurns: true,
      oldHistory: null,
    });
    expectUniqueKeys(rows);
    expect(keys(rows)).toEqual(["a", "b", "c", "d"]);
    expect(rows.filter((row) => row.key === "c")).toEqual([
      expect.objectContaining({ kind: "placeholder", provenance: "carried" }),
    ]);
  });

  it("reuses carried row objects across chunks that do not name them", () => {
    const voided = reindexed(opened(["a", "b", "c"]), 2, 3);
    const voidRows = transcriptListRows({
      window: voided,
      rendered: [],
      splitLongTurns: true,
      oldHistory: null,
    });
    const partial = chunk(voided, 0, heterogeneous(["a"]), false);
    const partialRows = transcriptListRows({
      window: partial,
      rendered: [],
      splitLongTurns: true,
      oldHistory: null,
    });

    expect(partialRows[1]).toBe(voidRows[1]);
    expect(partialRows[2]).toBe(voidRows[2]);
    // And across streaming renders of one window.
    expect(
      transcriptListRows({
        splitLongTurns: true,
        oldHistory: null,
        window: partial,
        rendered: [pendingModel("pending-user")],
      })[2],
    ).toBe(partialRows[2]);
  });

  /**
   * A send the host has stored no message for yet is its own bubble in the
   * list while a reindex voids the window: "Sending", "Sent" after the host's
   * answer, and "Sent" as the host's queue holds it. The rows come from the
   * real store through `useRenderedMessages`.
   */
  describe("a send the host has stored no message for yet", () => {
    function unacknowledgedCopy(): ChatMessageModel {
      const harness = createWaitingSendHarness();
      harness.open(false);
      const sent = harness.send("on its way");
      return unstoredRow(harness, sent.messageId, "Sending");
    }

    function acknowledgedCopy(): ChatMessageModel {
      const harness = createWaitingSendHarness();
      harness.open(false);
      const sent = harness.send("on its way");
      harness.ack(sent.clientActionId, "accepted");
      return unstoredRow(harness, sent.messageId, "Sent");
    }

    function hostQueued(): ChatMessageModel {
      const harness = createWaitingSendHarness();
      harness.open(true);
      const sent = harness.send("on its way");
      harness.ack(sent.clientActionId, "accepted");
      harness.queueAdd(sent.messageId, 3000);
      return unstoredRow(harness, sent.messageId, "Sent");
    }

    function unstoredRow(
      harness: WaitingSendHarness,
      messageId: string,
      label: string,
    ): ChatMessageModel {
      const row = harness.rows().find((message) => message.id === messageId);
      if (row === undefined) throw new Error("the send drew no row");
      expect(row.statusLabel).toBe(label);
      return row;
    }

    const CASES: ReadonlyArray<readonly [string, () => ChatMessageModel]> = [
      ["an unacknowledged copy (Sending)", unacknowledgedCopy],
      ["an acknowledged copy (Sent)", acknowledgedCopy],
      ["a message the host's queue holds (Sent)", hostQueued],
    ];

    it.each(CASES)(
      "keeps %s as its bubble across a reindex, whether or not the index names it",
      (_name, build) => {
        const send = build();
        const ids = ["r-0", "r-1", "r-2", "r-3"];
        const bubble = (rows: readonly TranscriptListRow[]) =>
          rows.filter((row) => row.key === send.id);

        // The index does not name the send: the bubble sits after every row.
        const unnamed = reindexed(opened(ids), 2, ids.length + 1);
        const unnamedRows = transcriptListRows({
          splitLongTurns: true,
          oldHistory: null,
          window: unnamed,
          rendered: [send],
        });
        expect(bubble(unnamedRows).map((row) => row.kind)).toEqual([
          "hydrated",
        ]);

        // The index already names it (the host stored the row's id): the
        // bubble is still drawn, not a placeholder.
        const named = reindexed(opened([...ids, send.id]), 2, ids.length + 1);
        const namedRows = transcriptListRows({
          splitLongTurns: true,
          oldHistory: null,
          window: named,
          rendered: [send],
        });
        expect(bubble(namedRows).map((row) => row.kind)).toEqual(["hydrated"]);
        expectUniqueKeys(namedRows);
      },
    );
  });
});

describe("visibleOrdinalRange", () => {
  const rows = transcriptListRows({
    splitLongTurns: true,
    oldHistory: null,
    window: windowOf({
      rowCount: 4,
      spans: [span(1, ["r-1"])],
      skeleton: [
        skeletonEntry("r-0"),
        skeletonEntry("r-1"),
        skeletonEntry("r-2"),
        skeletonEntry("r-3"),
      ],
      skeletonComplete: true,
      invalidated: false,
    }),
    rendered: [model("r-1"), model("pending")],
  });

  it("spans the ordinals the visible slice covers, end-exclusive", () => {
    expect(visibleOrdinalRange(rows, 1, 3)).toEqual({
      fromOrdinal: 1,
      toOrdinal: 3,
    });
  });

  it("ignores rows with no ordinal", () => {
    // Index 4 is the pending tail row.
    expect(visibleOrdinalRange(rows, 3, 5)).toEqual({
      fromOrdinal: 3,
      toOrdinal: 4,
    });
  });

  it("is null when the slice holds no placed row", () => {
    expect(visibleOrdinalRange(rows, 4, 5)).toBe(null);
  });

  it("clamps a slice that runs past either end", () => {
    expect(visibleOrdinalRange(rows, -10, 99)).toEqual({
      fromOrdinal: 0,
      toOrdinal: 4,
    });
  });

  it("keeps split assistant parts on one ordinal and appends new part keys", () => {
    const turnId = "assistant-turn-parts";
    const firstSegments = [
      textSegment("text-0", "first block"),
      textSegment("text-1", "second block"),
    ];
    const firstMessage = { ...model(turnId), segments: firstSegments };
    const window = windowOf({
      rowCount: 3,
      spans: [span(1, [turnId])],
      skeleton: [
        skeletonEntry("before"),
        skeletonEntry(turnId),
        skeletonEntry("after"),
      ],
      skeletonComplete: true,
      invalidated: false,
    });
    const expand = (message: ChatMessageModel): readonly TranscriptListRow[] =>
      transcriptListRows({
        window,
        rendered: [message],
        splitLongTurns: true,
        oldHistory: null,
      });
    const firstRows = expand(firstMessage);
    const firstParts = firstRows.filter(
      (row): row is Extract<TranscriptListRow, { kind: "hydrated" }> =>
        row.kind === "hydrated",
    );
    expect(firstParts.map((row) => row.key)).toEqual([
      turnId,
      `${turnId}#text-1`,
    ]);
    expect(firstParts.map((row) => row.ordinal)).toEqual([1, 1]);
    expect(firstParts[0]?.model).toBe(firstMessage);
    expect(firstParts[0]?.part).toEqual({ index: 0, count: 2 });

    const laterPartIndex = firstRows.findIndex(
      (row) => row.kind === "hydrated" && row.key === `${turnId}#text-1`,
    );
    expect(
      visibleOrdinalRange(firstRows, laterPartIndex, laterPartIndex + 1),
    ).toEqual({ fromOrdinal: 1, toOrdinal: 2 });

    // Editing the current text block preserves every existing key; a later
    // text block adds one key after them without rekeying either part.
    const grownText = expand({
      ...firstMessage,
      segments: [
        firstSegments[0],
        textSegment("text-1", "second block with more streamed text"),
      ],
    });
    const grownKeys = grownText
      .filter((row) => row.kind === "hydrated")
      .map((row) => row.key);
    expect(grownKeys).toEqual(firstParts.map((row) => row.key));

    const appended = expand({
      ...firstMessage,
      segments: [...firstSegments, textSegment("text-2", "third block")],
    });
    expect(
      appended.filter((row) => row.kind === "hydrated").map((row) => row.key),
    ).toEqual([...grownKeys, `${turnId}#text-2`]);

    const unsplit = transcriptListRows({
      window,
      rendered: [firstMessage],
      splitLongTurns: false,
      oldHistory: null,
    }).filter(
      (row): row is Extract<TranscriptListRow, { kind: "hydrated" }> =>
        row.kind === "hydrated",
    );
    expect(unsplit.map((row) => ({ key: row.key, part: row.part }))).toEqual([
      { key: turnId, part: null },
    ]);
  });
});
