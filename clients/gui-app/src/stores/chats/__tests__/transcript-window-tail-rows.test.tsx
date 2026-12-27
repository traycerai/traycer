import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { describe, expect, it } from "vitest";
import {
  editClearsQuotedMessage,
  messagesInEditOrder,
  editClearsLaterMessages,
} from "@/lib/chat/person-edit-gate";
import { model, windowOf } from "./transcript-list-rows-fixtures";
import { renderHook } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  AgentSender,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  appendLiveRecords,
  applyIndexChange,
  applyRangeResponse,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  hydratedRecords,
  planTranscriptHydration,
  holdsEveryRecordFrom,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
} from "@/stores/chats/rendered-messages";
import {
  courierHidesUnloadedRow,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import {
  heldOrdinalLookup,
  transcriptListRows,
  transcriptRowsForView,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import { buildPinnedTodoRenderState } from "@/components/chat/chat-pinned-todos";
import type { ChatMessage } from "@/stores/composer/chat-store";

const BINDING = {
  epicId: "epic-1",
  ownerId: "bot-1",
  ownerKind: "chat" as const,
  viewTabId: "tab-1",
};

const DISPLAY_CONTEXT: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: (sender) =>
    sender.type === "agent" ? (sender.displayName ?? "Agent") : "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Bot",
    providerLabel: "Claude",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function personMsg(
  id: string,
  text: string,
  timestamp: number,
): Extract<Message, { role: "user" }> {
  return {
    role: "user",
    messageId: id,
    sender: { type: "user", userId: "owner-1" },
    message: { kind: "user", content: doc(text), browserAnnotations: [] },
    timestamp,
    sessionAnchor: null,
  };
}

function agentSender(agentId: string): AgentSender {
  return {
    type: "agent",
    harnessId: "claude",
    agentId,
    displayName: `Worker ${agentId}`,
    reply: { expectsReply: false },
    inReplyTo: null,
  };
}

function agentSentMsg(
  id: string,
  agentId: string,
  text: string,
  timestamp: number,
): Extract<Message, { role: "user" }> {
  return {
    role: "user",
    messageId: id,
    sender: agentSender(agentId),
    message: { kind: "user", content: doc(text), browserAnnotations: [] },
    timestamp,
    sessionAnchor: null,
  };
}

function hiddenAssistantMsg(
  id: string,
  turnId: string,
  text: string,
  timestamp: number,
): Extract<Message, { role: "assistant" }> {
  return {
    role: "assistant",
    messageId: id,
    turnId,
    sender: agentSender("bot-1"),
    blocks: [
      {
        blockId: `${id}-text`,
        type: "text",
        status: "completed",
        timestamp,
        text,
        providerNotice: null,
      },
    ],
    startedAt: timestamp,
    timestamp,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function renderedOf(window: TranscriptWindow): readonly ChatMessage[] {
  const { messages, events, rowContext } = hydratedRecords(window);
  return renderHook(() =>
    useRenderedMessages(
      {
        ...BINDING,
        messages,
        events,
        rowContext,
        pendingUserMessages: [],
        withdrawnMessageId: null,
        liveAssistantMessage: null,
        activeTurn: null,
        runStatus: "idle",
        setupCardWindows: [],
      },
      DISPLAY_CONTEXT,
    ),
  ).result.current;
}

/** The bots view's list, through the real chain; `withView: false` stops
 *  before the view's filter. */
function botsRows(
  window: TranscriptWindow,
  withView: boolean,
): readonly TranscriptListRow[] {
  const all = renderedOf(window);
  const drawn = projectCourierTranscript({
    exchangePeers: NO_EXCHANGE_PEERS,
    messages: all,
    judgingApprovalIds: new Set<string>(),
  });
  const rows = transcriptListRows({
    window,
    rendered: drawn,
    splitLongTurns: true,
    oldHistory: null,
  });
  if (!withView) return rows;
  const drawnIds = new Set(drawn.map((row) => row.id));
  return transcriptRowsForView(rows, {
    withheldRowIds: new Set(
      all.filter((row) => !drawnIds.has(row.id)).map((row) => row.id),
    ),
    hidesUnloadedRow: courierHidesUnloadedRow,
  });
}

function plan(rows: readonly TranscriptListRow[]): readonly string[] {
  return rows.map((row) => `${row.kind}:${row.key}`);
}

function skelUser(
  rowId: string,
  createdAt: number,
  preview: string,
  byteLength: number,
): RowSkeletonEntry {
  return {
    rowId,
    createdAt,
    role: "user",
    byteLength,
    bodyDigest: `d-${rowId}`,
    preview,
  };
}

function skelAgent(
  rowId: string,
  createdAt: number,
  byteLength: number,
): RowSkeletonEntry {
  return {
    rowId,
    createdAt,
    role: "user",
    byteLength,
    bodyDigest: `d-${rowId}`,
    sentByAgent: true,
  };
}

function skelAssistant(
  turnId: string,
  createdAt: number,
  byteLength: number,
): RowSkeletonEntry {
  return {
    rowId: `assistant:${turnId}`,
    createdAt,
    role: "assistant",
    byteLength,
    bodyDigest: `d-assistant:${turnId}`,
  };
}

/** A chat of one earlier person message and one hidden agent message, then the
 *  person's newest message, an agent message and a bot turn, all held live and
 *  named by the index. */
function chatWithLiveTail(): TranscriptWindow {
  const uPrev = personMsg("u-prev", "Owner previous sent bubble", 1000);
  const aOld = agentSentMsg("a-old", "worker-0", "old hidden worker msg", 1100);
  let win = applyWindowedSnapshot(
    emptyTranscriptWindow(),
    {
      epoch: 1,
      rowCount: 2,
      indexRevision: 1,
      tail: {
        fromOrdinal: 0,
        rowIds: ["u-prev", "a-old"],
        messages: [uPrev, aOld],
        events: [],
      },
    },
    null,
    null,
  );
  win = applySkeletonChunk(win, {
    epoch: 1,
    fromOrdinal: 0,
    entries: [
      skelUser("u-prev", 1000, "Owner previous sent bubble", 128),
      skelAgent("a-old", 1100, 400),
    ],
    isFinal: true,
  });
  win = appendLiveRecords(win, {
    messages: [
      personMsg("u-new", "Owner newest message first line...", 2000),
      agentSentMsg("a-new", "worker-1", "worker msg", 2100),
      hiddenAssistantMsg("bot-new", "turn-2", "tool work", 2200),
    ],
    events: [],
  });
  return applyIndexChange(win, {
    epoch: 1,
    rowCount: 5,
    indexRevision: 2,
    changes: [
      {
        type: "appended",
        entries: [
          skelUser("u-new", 2000, "Owner newest message first line...", 128),
          skelAssistant("turn-2", 2100, 44),
          skelAgent("a-new", 2200, 400),
        ],
      },
    ],
    activeTurnId: null,
  });
}

function reindexedAt(
  win: TranscriptWindow,
  epoch: number,
  rowCount: number,
): TranscriptWindow {
  return applyIndexChange(win, {
    epoch,
    rowCount,
    indexRevision: 1,
    changes: [{ type: "reindexed" }],
    activeTurnId: null,
  });
}

describe("the bots view during a void", () => {
  it("draws no placeholder for a row it hides, and keeps the person's newest message in its seat", () => {
    // A real void at the next epoch, as a finished turn's renumbering sends.
    const voided = reindexedAt(chatWithLiveTail(), 2, 5);
    expect(voided.invalidated).toBe(true);

    // The list alone draws every row not held as a placeholder.
    expect(plan(botsRows(voided, false))).toEqual([
      "hydrated:u-prev",
      "placeholder:a-old",
      "hydrated:u-new",
      "placeholder:assistant:turn-2",
      "placeholder:a-new",
    ]);
    const shown = botsRows(voided, true);
    // The hidden rows draw nothing - the old one whose body the stale tier
    // holds, and the agent's message the index marks - and the bot turn that
    // is not loaded keeps its placeholder.
    expect(plan(shown)).toEqual([
      "hydrated:u-prev",
      "hydrated:u-new",
      "placeholder:assistant:turn-2",
    ]);
    expect(shown[1].ordinal).toBe(2);
  });

  it("keeps a send accepted before its append through a nonempty reindex only", () => {
    const accepted = appendLiveRecords(chatWithLiveTail(), {
      messages: [personMsg("accepted", "Awaiting the index", 3000)],
      events: [],
    });
    const voided = reindexedAt(accepted, 2, 6);
    expect(plan(botsRows(voided, true)).at(-1)).toBe("hydrated:accepted");
    expect(botsRows(reindexedAt(voided, 3, 0), true)).toEqual([]);
    const later = applyWindowedSnapshot(
      voided,
      {
        epoch: 2,
        rowCount: 6,
        indexRevision: null,
        tail: {
          fromOrdinal: 5,
          rowIds: ["later"],
          messages: [personMsg("later", "Sent afterwards", 4000)],
          events: [],
        },
      },
      null,
      null,
    );
    expect(plan(botsRows(later, true)).slice(-2)).toEqual([
      "hydrated:accepted",
      "hydrated:later",
    ]);
    expect(holdsEveryRecordFrom(later, "accepted")).toBe(false);
    expect(
      editClearsQuotedMessage({
        transcriptWindow: later,
        messages: messagesInEditOrder(
          hydratedRecords(later).messages,
          later.skeleton,
        ),
        editedMessageId: "accepted",
        quoted: { kind: "message", messageId: "later" },
      }),
    ).toBe(true);
    expect(plan(botsRows(reindexedAt(later, 3, 6), true)).slice(-2)).toEqual([
      "hydrated:accepted",
      "hydrated:later",
    ]);
  });

  it("retains a named inline send on shrink before any index chunk", () => {
    const message = personMsg("accepted", "Awaiting the index", 3000);
    const accepted = appendLiveRecords(emptyTranscriptWindow(), {
      messages: [message],
      events: [],
    });
    const served = applyWindowedSnapshot(
      accepted,
      {
        epoch: 2,
        rowCount: 6,
        indexRevision: null,
        tail: {
          fromOrdinal: 5,
          rowIds: ["accepted"],
          messages: [message],
          events: [],
        },
      },
      null,
      null,
    );
    const display = (win: TranscriptWindow) =>
      botsRows(win, true)
        .filter((row) => row.key === "accepted")
        .map((row) => [row.kind, row.ordinal]);
    expect(display(served)).toEqual([["hydrated", 5]]);
    const shorter = reindexedAt(served, 3, 5);
    expect(display(shorter)).toEqual([["hydrated", null]]);
    expect(holdsEveryRecordFrom(shorter, "accepted")).toBe(false);
  });

  it.each([
    { time: 1500, before: false },
    { time: 2000, before: true },
    { time: 3000, before: true },
  ])(
    "keeps a displaced send in order as its old seat loads at $time",
    ({ time, before }) => {
      const replacing = applyWindowedSnapshot(
        reindexedAt(chatWithLiveTail(), 2, 4),
        {
          epoch: 2,
          rowCount: 4,
          indexRevision: null,
          tail: { fromOrdinal: 4, rowIds: [], messages: [], events: [] },
        },
        null,
        null,
      );
      const cold = applySkeletonChunk(replacing, {
        epoch: 2,
        fromOrdinal: 0,
        entries: [
          skelUser("u-prev", 1000, "Owner previous sent bubble", 128),
          skelAgent("a-old", 1100, 400),
          skelUser("replacement", time, "Another message", 128),
        ],
        isFinal: false,
      });
      const positions = (win: TranscriptWindow) =>
        botsRows(win, true)
          .filter((row) => row.key === "u-new" || row.key === "replacement")
          .map((row) => [row.key, row.kind, row.ordinal]);
      const expected = (kind: "placeholder" | "hydrated") => {
        const send = ["u-new", "hydrated", null];
        const replacement = ["replacement", kind, 2];
        return before ? [send, replacement] : [replacement, send];
      };
      expect(positions(cold)).toEqual(expected("placeholder"));
      const warm = applyRangeResponse(
        cold,
        {
          requestId: "replacement",
          incompleteRowIds: [],
          epoch: 2,
          fromOrdinal: 2,
          rowIds: ["replacement"],
          messages: [personMsg("replacement", "Another message", time)],
          events: [],
          rowContext: {},
          reachedStart: false,
          reachedEnd: false,
        },
        null,
        null,
      );
      expect(positions(warm)).toEqual(expected("hydrated"));
    },
  );

  it("keeps a displaced send outside the hydration range until a shorter index places it", () => {
    const voided = reindexedAt(chatWithLiveTail(), 2, 2);
    const oldSend = (win: TranscriptWindow) =>
      botsRows(win, true)
        .filter((row) => row.key === "u-new")
        .map((row) => [row.kind, row.ordinal]);
    expect(oldSend(voided)).toEqual([["hydrated", null]]);
    const replacing = applyWindowedSnapshot(
      voided,
      {
        epoch: 2,
        rowCount: 2,
        indexRevision: null,
        tail: { fromOrdinal: 2, rowIds: [], messages: [], events: [] },
      },
      null,
      null,
    );
    expect(oldSend(replacing)).toEqual([["hydrated", null]]);
    const first = skelUser("u-prev", 1000, "Owner previous sent bubble", 128);
    const partial = applySkeletonChunk(replacing, {
      epoch: 2,
      fromOrdinal: 0,
      entries: [first],
      isFinal: false,
    });
    const interrupted = reindexedAt(partial, 3, 2);
    expect(oldSend(interrupted)).toEqual([["hydrated", null]]);
    const resumed = applyWindowedSnapshot(
      interrupted,
      {
        epoch: 3,
        rowCount: 2,
        indexRevision: null,
        tail: { fromOrdinal: 2, rowIds: [], messages: [], events: [] },
      },
      null,
      null,
    );
    expect(oldSend(resumed)).toEqual([["hydrated", null]]);
    const placed = applySkeletonChunk(resumed, {
      epoch: 3,
      fromOrdinal: 0,
      entries: [first, skelUser("u-new", 2000, "Newest message", 128)],
      isFinal: true,
    });
    expect(oldSend(placed)).toEqual([["hydrated", 1]]);
    expect(holdsEveryRecordFrom(placed, "u-new")).toBe(false);
  });

  it("keeps an unseated steer between its equal-time siblings", () => {
    const steer = (id: string): ChatMessage => ({
      ...model(id),
      role: "user",
      steerBadge: { status: "steered", mode: "safe_point" },
    });
    const rows = transcriptListRows({
      window: windowOf({
        rowCount: 2,
        spans: [
          {
            fromOrdinal: 0,
            rowIds: ["first", "last"],
            messages: [personMsg("middle", "Steered", 1000)],
          },
        ],
        skeleton: [],
        skeletonComplete: false,
        invalidated: false,
        carriedSkeleton: ["removed", "first", "middle", "last"].map((id) =>
          skelUser(id, 1000, id, 128),
        ),
      }),
      rendered: ["first", "middle", "last"].map(steer),
      splitLongTurns: true,
      oldHistory: null,
    });
    expect(plan(rows)).toEqual([
      "hydrated:first",
      "hydrated:middle",
      "hydrated:last",
    ]);
  });

  it("keeps an unseated steer before an equal-time sibling that is still loading", () => {
    const steer = (id: string): ChatMessage => ({
      ...model(id),
      role: "user",
      steerBadge: { status: "steered", mode: "safe_point" },
    });
    const rows = transcriptListRows({
      window: windowOf({
        rowCount: 2,
        spans: [
          {
            fromOrdinal: 0,
            rowIds: ["first"],
            messages: [personMsg("middle", "Steered", 1000)],
          },
        ],
        skeleton: ["first", "last"].map((id) => skelUser(id, 1000, id, 128)),
        skeletonComplete: false,
        invalidated: false,
        carriedSkeleton: ["removed", "first", "middle", "last"].map((id) =>
          skelUser(id, 1000, id, 128),
        ),
      }),
      rendered: ["first", "middle"].map(steer),
      splitLongTurns: true,
      oldHistory: null,
    });
    expect(plan(rows)).toEqual([
      "hydrated:first",
      "hydrated:middle",
      "placeholder:last",
    ]);
  });

  it("does not order an unseated steer by a seat from an older index", () => {
    const steer = (id: string): ChatMessage => ({
      ...model(id),
      role: "user",
      steerBadge: { status: "steered", mode: "safe_point" },
    });
    // The carry is a newer partial index that shifted `first` to seat 2;
    // the steer's seat 1 survives from the index before it.
    const rows = transcriptListRows({
      window: {
        ...windowOf({
          rowCount: 1,
          spans: [
            {
              fromOrdinal: 0,
              rowIds: ["first"],
              messages: [personMsg("middle", "Steered", 1000)],
            },
          ],
          skeleton: [],
          skeletonComplete: false,
          invalidated: false,
          carriedSkeleton: ["h0", "h1", "first"].map((id) =>
            skelUser(id, 1000, id, 128),
          ),
        }),
        interruptedSendOrdinals: new Map([
          ["middle", { ordinal: 1, createdAt: 1000 }],
        ]),
      },
      rendered: ["first", "middle"].map(steer),
      splitLongTurns: true,
      oldHistory: null,
    });
    expect(plan(rows).filter((key) => key.startsWith("hydrated:"))).toEqual([
      "hydrated:first",
      "hydrated:middle",
    ]);
  });

  it.each([
    { voidFirst: true, retained: true, rowCount: 3, multi: false },
    { voidFirst: true, retained: false, rowCount: 3, multi: false },
    { voidFirst: false, retained: true, rowCount: 3, multi: false },
    { voidFirst: false, retained: false, rowCount: 3, multi: false },
    { voidFirst: true, retained: true, rowCount: 2, multi: false },
    { voidFirst: false, retained: true, rowCount: 3, multi: true },
  ])(
    "only displays a previously indexed send if the new index retains it (void first $voidFirst, retained $retained, rows $rowCount, multi-row tail $multi)",
    ({ voidFirst, retained, rowCount, multi }) => {
      const initial = chatWithLiveTail();
      const later = personMsg("v", "Later message", 4000);
      let win = applyWindowedSnapshot(
        voidFirst ? reindexedAt(initial, 2, rowCount) : initial,
        {
          epoch: 2,
          rowCount,
          indexRevision: null,
          tail: {
            fromOrdinal: rowCount - (multi ? 2 : 1),
            rowIds: multi ? ["cold", "v"] : ["v"],
            messages: multi
              ? [personMsg("cold", "Middle message", 3000), later]
              : [later],
            events: [],
          },
        },
        null,
        null,
      );
      // The new tail has taken the old seat, but the replacement index
      // has not yet told us where the send moved or whether it was deleted.
      expect(plan(botsRows(win, true)).slice(multi ? -3 : -2)).toEqual([
        "hydrated:u-new",
        ...(multi ? ["hydrated:cold"] : []),
        "hydrated:v",
      ]);
      win = applySkeletonChunk(win, {
        epoch: 2,
        fromOrdinal: 0,
        entries: [
          skelUser(
            retained ? "u-new" : "replacement",
            2000,
            "Newest message",
            128,
          ),
          ...(rowCount === 3
            ? [skelUser("cold", 3000, "Unloaded message", 128)]
            : []),
          skelUser("v", 4000, "Later message", 128),
        ],
        isFinal: true,
      });

      const records = hydratedRecords(win);
      const rows = botsRows(win, true);
      if (retained) {
        expect(holdsEveryRecordFrom(win, "u-new")).toBe(false);
        expect(
          records.messages.some((message) => message.messageId === "u-new"),
        ).toBe(true);
        expect(plan(rows)).toEqual([
          "hydrated:u-new",
          ...(rowCount === 3
            ? [multi ? "hydrated:cold" : "placeholder:cold"]
            : []),
          "hydrated:v",
        ]);
        expect(rows[0].ordinal).toBe(0);
        const messages = messagesInEditOrder(records.messages, win.skeleton);
        expect(
          editClearsLaterMessages({
            messages,
            transcriptWindow: win,
            messageId: "v",
          }),
        ).toBe(false);
        const clears = (editedMessageId: string, messageId: string) =>
          editClearsQuotedMessage({
            messages,
            transcriptWindow: win,
            editedMessageId,
            quoted: { kind: "message", messageId },
          });
        expect(clears("u-new", "v")).toBe(true);
        expect(clears("v", "u-new")).toBe(false);
      } else {
        expect(
          records.messages.some((message) => message.messageId === "u-new"),
        ).toBe(false);
        expect(plan(rows)).toEqual([
          "placeholder:replacement",
          "placeholder:cold",
          "hydrated:v",
        ]);
      }
    },
  );

  it("clears a pending quote of a bot block after a displaced send", () => {
    const thread = applyWindowedSnapshot(
      chatWithLiveTail(),
      {
        epoch: 2,
        rowCount: 2,
        indexRevision: null,
        tail: {
          fromOrdinal: 1,
          rowIds: ["assistant:reply"],
          messages: [hiddenAssistantMsg("bot", "reply", "A later reply", 3000)],
          events: [],
        },
      },
      null,
      null,
    );
    const win = applySkeletonChunk(thread, {
      epoch: 2,
      fromOrdinal: 0,
      isFinal: true,
      entries: [
        skelUser("u-new", 2000, "Newest message", 128),
        skelAssistant("reply", 3000, 128),
      ],
    });
    const messages = messagesInEditOrder(
      hydratedRecords(win).messages,
      win.skeleton,
    );
    expect(
      editClearsQuotedMessage({
        transcriptWindow: win,
        messages,
        editedMessageId: "u-new",
        quoted: { kind: "block", blockId: "bot-text" },
      }),
    ).toBe(true);
  });

  function sendBlocks(blockId: string, timestamp: number, message: string) {
    const agentMessageSend = {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message,
      responseId: null,
      expectReply: false,
    };
    const send = {
      blockId,
      timestamp,
      toolName: "mcp__traycer_a2a__traycer_send_message",
      agentMessageSend,
    };
    return accumulateEvent(
      accumulateEvent([], {
        ...send,
        type: "tool_call.started",
        input: { receiverAgentId: COURIER_PERSON_RECIPIENT, message },
      }),
      { ...send, type: "tool_call.completed", imageResults: [] },
    );
  }

  function splitRecords() {
    const first = {
      ...hiddenAssistantMsg("a", "t", "Before the steer", 1000),
      blocks: sendBlocks("a-send", 1000, "Before the steer"),
    };
    const steer = personMsg("s", "Steer", 2000);
    const next = hiddenAssistantMsg("b", "t", "After the steer", 3000);
    const continuation: typeof next = {
      ...next,
      startedAt: 1000,
      blocks: [
        {
          type: "steer",
          blockId: "steer-s",
          status: "completed",
          timestamp: 2000,
          queueItemId: "q",
          messageId: "s",
          content: doc("Steer"),
          mode: "safe_point",
          sender: null,
        },
        ...sendBlocks("b-send", 3000, "After the steer"),
      ],
    };
    return { first, steer, continuation };
  }
  it.each([true, false])(
    "places a reply before its only seated steer (persisted %s)",
    (persisted) => {
      const { first, steer, continuation } = splitRecords();
      const key = persisted ? "s" : "steer:q";
      const last = { ...continuation, blocks: continuation.blocks.slice(0, 1) };
      const messages = persisted ? [first, last, steer] : [first, last];
      const win = windowOf({
        rowCount: 2,
        skeleton: [],
        skeletonComplete: false,
        invalidated: false,
        spans: [{ fromOrdinal: 1, rowIds: [key], messages }],
      });
      const keys = (window: TranscriptWindow) =>
        botsRows(window, true)
          .filter((row) => row.kind === "hydrated")
          .map((row) => row.key);
      expect(keys(win)).toEqual(["assistant:t:part:0", key]);
      expect(
        keys({ ...win, invalidated: true, liveMessages: messages }),
      ).toEqual(["assistant:t:part:0", key]);
    },
  );
  it("keeps both consecutive steers after their first slice, even with a displaced send", () => {
    const { first, steer, continuation } = splitRecords();
    const block = continuation.blocks[0];
    if (block.type !== "steer") throw new Error("Expected a steer");
    const reply = {
      ...continuation,
      blocks: [
        block,
        {
          ...block,
          blockId: "second",
          queueItemId: "second",
          messageId: "absent",
        },
        ...continuation.blocks.slice(1),
      ],
    };
    const later = personMsg("later", "other send", 5000);
    const win = windowOf({
      rowCount: 4,
      skeleton: [],
      skeletonComplete: false,
      invalidated: false,
      spans: [
        {
          fromOrdinal: 2,
          rowIds: ["steer:second", "assistant:t:part:1"],
          messages: [first, reply, steer],
        },
      ],
      liveMessages: [later],
    });
    for (const snapshotProvisionalMessageIds of [[], ["s"]]) {
      const rows = botsRows(
        { ...win, snapshotProvisionalMessageIds },
        true,
      ).filter((row) => row.kind === "hydrated");
      expect(rows.map((row) => row.key)).toEqual([
        "assistant:t:part:0",
        "s",
        "steer:second",
        "assistant:t:part:1",
        "later",
      ]);
      expect(rows.map((row) => row.ordinal)).toEqual([null, null, 2, 3, null]);
    }
  });

  function splitReply() {
    const { first, steer, continuation } = splitRecords();
    return windowOf({
      rowCount: 3,
      skeletonComplete: true,
      invalidated: false,
      skeleton: [
        skelAssistant("t:part:0", 1000, 128),
        skelUser("s", 1000, "Steer", 128),
        skelAssistant("t:part:1", 1000, 128),
      ],
      staleSpans: [
        {
          fromOrdinal: 0,
          rowIds: ["assistant:t", "s"],
          messages: [first, steer],
        },
      ],
      spans: [
        {
          fromOrdinal: 2,
          rowIds: ["assistant:t:part:1"],
          messages: [first, continuation, steer],
        },
      ],
    });
  }

  it("keeps a bot send visible from the served continuation while its own row is loading", () => {
    const win = { ...splitReply(), staleSpans: [] };
    const key = "assistant:t:part:0";
    expect(plan(botsRows(win, true))).toEqual([
      "hydrated:" + key,
      "hydrated:s",
      "hydrated:assistant:t:part:1",
    ]);
    expect(
      planTranscriptHydration(win, { fromOrdinal: 0, toOrdinal: 1 }, []),
    ).toEqual({ fromOrdinal: 0, toOrdinal: 1 });
    const voided = reindexedAt(win, 2, 3);
    expect(plan(botsRows(voided, true))).toContain("hydrated:" + key);
    const stale = { ...win, staleSpans: win.spans, spans: [] };
    expect(plan(botsRows(stale, true))).toContain("hydrated:" + key);
    const refused = {
      ...win,
      unavailableRowIds: [key],
      unavailableRowOrdinals: [0],
    };
    expect(plan(botsRows(refused, true))).toContain("placeholder:" + key);
    const otherAnchor = {
      ...win,
      skeleton: [skelAssistant("t:part:0", 999, 128), ...win.skeleton.slice(1)],
    };
    expect(plan(botsRows(otherAnchor, true))).toContain("placeholder:" + key);
  });

  // A steer whose own message record is gone: its words, sender and time are
  // in the turn's steer block alone, and the index names it by queue item.
  function recordlessSteerReply() {
    const { first, continuation } = splitRecords();
    const reply = {
      ...continuation,
      blocks: continuation.blocks.map((block) =>
        block.type === "steer"
          ? { ...block, sender: agentSender("worker-1") }
          : block,
      ),
    };
    const only = (fromOrdinal: number, rowId: string) =>
      windowOf({
        rowCount: 3,
        skeletonComplete: true,
        invalidated: false,
        skeleton: [
          skelAssistant("t:part:0", 1000, 128),
          skelUser("steer:q", 1000, "Steer", 128),
          skelAssistant("t:part:1", 1000, 128),
        ],
        spans: [{ fromOrdinal, rowIds: [rowId], messages: [first, reply] }],
      });
    return {
      fromSibling: only(2, "assistant:t:part:1"),
      fromOwnRange: only(1, "steer:q"),
    };
  }

  // The chat's own list: the bots view hides a message another agent sent.
  function steerRow(window: TranscriptWindow): TranscriptListRow | undefined {
    return transcriptListRows({
      window,
      rendered: renderedOf(window),
      splitLongTurns: true,
      oldHistory: null,
    }).find((row) => row.key === "steer:q");
  }

  it("draws a steer without a message record from its held turn as its own range draws it", () => {
    const { fromSibling, fromOwnRange } = recordlessSteerReply();

    const drawn = steerRow(fromSibling);
    expect(drawn).toMatchObject({
      kind: "hydrated",
      ordinal: 1,
      model: {
        content: "Steer",
        senderLabel: "Worker worker-1",
        sentAt: 2000,
        createdAt: 1000,
      },
    });
    expect(drawn).toEqual(steerRow(fromOwnRange));
    // Its own range is still asked for.
    expect(
      planTranscriptHydration(
        fromSibling,
        { fromOrdinal: 1, toOrdinal: 2 },
        [],
      ),
    ).toEqual({ fromOrdinal: 1, toOrdinal: 2 });
  });

  it("keeps a steer without a message record drawn while its turn is updated or the index replaced", () => {
    const { fromSibling: win } = recordlessSteerReply();
    const drawn = steerRow(win);

    expect(steerRow({ ...win, staleSpans: win.spans, spans: [] })).toEqual(
      drawn,
    );
    expect(steerRow(reindexedAt(win, 2, 3))).toEqual(drawn);
  });

  it("leaves a steer without a message record a placeholder when it is refused or its turn is not held whole", () => {
    const { fromSibling: win } = recordlessSteerReply();
    const [served] = win.spans;

    for (const other of [
      { ...win, unavailableRowIds: ["steer:q"] },
      { ...win, unavailableRowOrdinals: [1] },
      { ...win, spans: [{ ...served, messageIds: ["b"] }] },
      {
        ...win,
        skeleton: [
          win.skeleton[0],
          skelUser("steer:q", 999, "Steer", 128),
          win.skeleton[2],
        ],
      },
    ]) {
      expect(steerRow(other)?.kind).toBe("placeholder");
    }
  });

  type ReplyBlock = Extract<Message, { role: "assistant" }>["blocks"][number];

  function textBlock(
    blockId: string,
    text: string,
    parentBlockId: string | null,
  ): ReplyBlock {
    return {
      blockId,
      type: "text",
      status: "completed",
      timestamp: 1000,
      text,
      providerNotice: null,
      parentBlockId,
    };
  }

  /**
   * Only the newest slice of a running turn is served, under a row of an
   * earlier turn. Above it are three steers with a slice before each: a
   * person's, an agent's, and one whose message record is gone. The first slice
   * is a card, and `middle` is the second.
   */
  function newestRowOfTurn(middle: readonly ReplyBlock[]) {
    const steer = (name: string): ReplyBlock => ({
      type: "steer",
      blockId: `block-${name}`,
      status: "completed",
      timestamp: 2000,
      queueItemId: name,
      messageId: name,
      content: doc(name),
      mode: "safe_point",
      sender: null,
    });
    const reply = {
      ...hiddenAssistantMsg("a", "t", "", 1000),
      blocks: [
        {
          type: "subagent" as const,
          blockId: "card",
          status: "completed" as const,
          timestamp: 1000,
          name: "Helper",
          agentType: null,
          task: "Help",
          progressUpdates: [],
          result: "Done",
          startedAt: null,
          spawnToolCallId: null,
          stopped: false,
          workflowMeta: null,
        },
        steer("person"),
        ...middle,
        steer("agent"),
        textBlock("third", "Third", null),
        steer("gone"),
        textBlock("last", "Last", null),
      ],
    };
    const messages = [
      reply,
      personMsg("person", "person", 2000),
      agentSentMsg("agent", "worker-1", "agent", 2000),
    ];
    const window = windowOf({
      rowCount: 8,
      skeletonComplete: true,
      invalidated: false,
      skeleton: [
        skelUser("before", 500, "Before", 128),
        skelAssistant("t:part:0", 1000, 128),
        skelUser("person", 1000, "person", 128),
        skelAssistant("t:part:1", 1000, 128),
        skelAgent("agent", 1000, 128),
        skelAssistant("t:part:2", 1000, 128),
        skelUser("steer:gone", 1000, "gone", 128),
        skelAssistant("t:part:3", 1000, 128),
      ],
      spans: [{ fromOrdinal: 7, rowIds: ["assistant:t:part:3"], messages }],
    });
    return { window, reply };
  }

  /** The ordinals the chat's list draws a body at, and those the lookup names. */
  function drawnAndHeld(window: TranscriptWindow) {
    const drawn = transcriptListRows({
      window,
      rendered: buildPinnedTodoRenderState(renderedOf(window), {
        kind: "derive",
      }).messages,
      splitLongTurns: true,
      oldHistory: null,
    }).flatMap((row) =>
      row.kind === "hydrated" && row.ordinal !== null ? [row.ordinal] : [],
    );
    const holds = heldOrdinalLookup(window);
    return {
      drawn: [...new Set(drawn)],
      held: window.skeleton.flatMap((_, ordinal) =>
        holds(ordinal) ? [ordinal] : [],
      ),
    };
  }

  it("names every row the list draws from the turn of a served row, and no row before it", () => {
    const { window, reply } = newestRowOfTurn([
      textBlock("second", "Second", null),
    ]);
    const whole = [1, 2, 3, 4, 5, 6, 7];

    expect(drawnAndHeld(window)).toEqual({ drawn: whole, held: whole });
    // While an update has demoted the serving span.
    expect(
      drawnAndHeld({ ...window, staleSpans: window.spans, spans: [] }),
    ).toEqual({ drawn: whole, held: whole });
    // The turn's newest record is still a live copy, which no span references.
    // A steer without a record is then not drawn, so it is not named either.
    const withLive = {
      ...window,
      liveMessages: [
        {
          ...reply,
          messageId: "b",
          blocks: [textBlock("live", "Live", null)],
        },
      ],
    };
    const allButGone = whole.filter((ordinal) => ordinal !== 6);
    expect(drawnAndHeld(withLive)).toEqual({
      drawn: allButGone,
      held: allButGone,
    });
  });

  it("names no row the list leaves a placeholder", () => {
    const { window } = newestRowOfTurn([textBlock("second", "Second", null)]);
    // The span of a voided index draws its own row, and none beside it.
    expect(
      drawnAndHeld({
        ...window,
        invalidated: true,
        staleSpans: window.spans,
        spans: [],
      }),
    ).toEqual({ drawn: [7], held: [] });
    const [served] = window.spans;
    const refused = {
      ...window,
      unavailableRowIds: ["steer:gone"],
      unavailableRowOrdinals: [3],
    };
    expect(drawnAndHeld(refused)).toEqual({
      drawn: [1, 2, 4, 5, 7],
      held: [1, 2, 4, 5, 7],
    });
    const otherTime = {
      ...window,
      skeleton: window.skeleton.map((entry) =>
        entry?.rowId === "assistant:t:part:1" || entry?.rowId === "steer:gone"
          ? { ...entry, createdAt: 999 }
          : entry,
      ),
    };
    expect(drawnAndHeld(otherTime)).toEqual({
      drawn: [1, 2, 4, 5, 7],
      held: [1, 2, 4, 5, 7],
    });
    // The list seats the served row itself; the lookup answers for the others.
    const notWhole = {
      ...window,
      spans: [{ ...served, messageIds: ["person", "agent"] }],
      staleSpans: [{ ...served, rowIds: ["other"] }],
    };
    expect(drawnAndHeld(notWhole)).toEqual({ drawn: [2, 4, 7], held: [2, 4] });
  });

  it.each([
    ["has no text", [textBlock("empty", "", null)]],
    ["belongs to a card above", [textBlock("child", "Child", "card")]],
    [
      "holds only a todo list",
      [
        {
          type: "todo" as const,
          blockId: "todo",
          status: "completed" as const,
          timestamp: 1000,
          items: [],
        },
      ],
    ],
  ])("names no slice that %s", (_, middle) => {
    expect(drawnAndHeld(newestRowOfTurn(middle).window)).toEqual({
      drawn: [1, 2, 4, 5, 6, 7],
      held: [1, 2, 4, 5, 6, 7],
    });
  });

  it.each(["sibling", "inline"])(
    "keeps both replies in order during a shrink and interrupted replacement (%s)",
    (source) => {
      const win = splitReply();
      const prefix = Array.from({ length: 4 }, (_, i) =>
        skelUser("old-" + String(i), i, "Old", 128),
      );
      const extended = {
        ...win,
        rowCount: 7,
        skeleton: [...prefix, ...win.skeleton],
        staleSpans: [],
        spans: [{ ...win.spans[0], fromOrdinal: 6 }],
      };
      const original =
        source === "sibling"
          ? extended
          : {
              ...extended,
              skeleton: [],
              skeletonComplete: false,
              spans: [
                {
                  ...win.spans[0],
                  fromOrdinal: 4,
                  rowIds: ["assistant:t:part:0", "s", "assistant:t:part:1"],
                },
              ],
            };
      const voided = reindexedAt(original, 2, 3);

      const held = (w: TranscriptWindow) =>
        botsRows(w, true)
          .filter((row) => row.kind === "hydrated")
          .map((row) => [row.key, row.ordinal]);
      const expected = [
        ["assistant:t:part:0", null],
        ["s", null],
        ["assistant:t:part:1", null],
      ];
      expect(held(voided)).toEqual(expected);
      const replacing = applyWindowedSnapshot(
        voided,
        {
          epoch: 2,
          rowCount: 3,
          indexRevision: null,
          tail: { fromOrdinal: 3, rowIds: [], messages: [], events: [] },
        },
        null,
        null,
      );
      const partial = applySkeletonChunk(replacing, {
        epoch: 2,
        fromOrdinal: 0,
        entries: [prefix[0]],
        isFinal: false,
      });
      expect(held(reindexedAt(partial, 3, 3))).toEqual(expected);
    },
  );

  it("keeps a quote of the earlier bot reply when a continuation contains only a later steer", () => {
    const { first, steer, continuation } = splitRecords();
    const marker = continuation.blocks.find((block) => block.type === "steer");
    if (marker === undefined) throw new Error("missing first steer");
    const last = {
      ...hiddenAssistantMsg("c", "t", "", 1000),
      blocks: [
        {
          ...marker,
          blockId: "s2-block",
          messageId: "s2",
          queueItemId: "q2",
          timestamp: 4000,
        },
      ],
    };
    const win = windowOf({
      rowCount: 4,
      skeletonComplete: true,
      invalidated: false,
      skeleton: [...splitReply().skeleton, skelUser("s2", 1000, "later", 128)],
      spans: [
        {
          fromOrdinal: 0,
          rowIds: ["assistant:t:part:0", "s", "assistant:t:part:1", "s2"],
          messages: [
            first,
            continuation,
            last,
            steer,
            personMsg("s2", "later", 4000),
          ],
        },
      ],
    });
    expect(
      editClearsQuotedMessage({
        messages: hydratedRecords(win).messages,
        transcriptWindow: win,
        editedMessageId: "s2",
        quoted: { kind: "block", blockId: "b-send" },
      }),
    ).toBe(false);
  });

  it.each(["before the index", "with fresh records", "with a carried span"])(
    "orders a continuation and its quoted block after the persisted steer %s",
    (phase) => {
      const base = splitReply();
      let win = base;
      if (phase === "before the index")
        win = { ...base, skeleton: [], skeletonComplete: false };
      if (phase === "with fresh records")
        win = {
          ...base,
          staleSpans: [],
          spans: [
            {
              ...base.spans[0],
              fromOrdinal: 0,
              rowIds: ["assistant:t:part:0", "s", "assistant:t:part:1"],
            },
          ],
        };
      const messages = messagesInEditOrder(
        hydratedRecords(win).messages,
        win.skeleton,
      );
      expect(
        editClearsLaterMessages({
          messages,
          transcriptWindow: win,
          messageId: "s",
        }),
      ).toBe(true);
      const clears = (blockId: string) =>
        editClearsQuotedMessage({
          messages: hydratedRecords(win).messages,
          transcriptWindow: win,
          editedMessageId: "s",
          quoted: { kind: "block", blockId },
        });
      expect(clears("a-send")).toBe(false);
      expect(clears("b-send")).toBe(true);
    },
  );

  it("keeps the preview of the person's message when a range answers it as incomplete", () => {
    let win = applyWindowedSnapshot(
      emptyTranscriptWindow(),
      {
        epoch: 1,
        rowCount: 2,
        indexRevision: 1,
        tail: {
          fromOrdinal: 0,
          rowIds: ["u-0"],
          messages: [personMsg("u-0", "Earlier message", 1000)],
          events: [],
        },
      },
      null,
      null,
    );
    win = applySkeletonChunk(win, {
      epoch: 1,
      fromOrdinal: 0,
      entries: [
        skelUser("u-0", 1000, "Earlier message", 128),
        skelUser("u-1", 2000, "The message just sent", 128),
      ],
      isFinal: true,
    });
    win = applyRangeResponse(
      win,
      {
        requestId: "r-1",
        epoch: 1,
        fromOrdinal: 1,
        rowIds: ["u-1"],
        incompleteRowIds: ["u-1"],
        messages: [],
        events: [],
        rowContext: {},
        reachedStart: false,
        reachedEnd: true,
      },
      null,
      null,
    );

    const shown = botsRows(win, true);

    expect(plan(shown)).toEqual(["hydrated:u-0", "placeholder:u-1"]);
    const sent = shown[1];
    expect(sent.kind === "placeholder" ? sent.entry?.preview : null).toBe(
      "The message just sent",
    );
  });
});
