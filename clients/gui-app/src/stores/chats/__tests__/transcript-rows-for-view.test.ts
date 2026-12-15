import { describe, expect, it } from "vitest";
import {
  botGreetingMessageId,
  isBotGreetingMessageId,
} from "@traycer/protocol/host/courier/constants";
import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import { courierGreetingEndRowId } from "@/lib/bots-in-tasks/bot-greeting-row";
import {
  courierHidesUnloadedRow,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import {
  model,
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  transcriptListRows,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import {
  NO_READY_EDGE_ALLOWANCE,
  readyStretchDemand,
  readyStretchEdges,
  transcriptReadyStretches,
  type TranscriptReadyRows,
  type TranscriptReadyStretch,
  type TranscriptReadyView,
} from "@/stores/chats/transcript-ready-rows";
import {
  EAGER_TAIL_ROW_COUNT,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";

function personRecord(messageId: string, timestamp: number): Message {
  return messageSchema.parse({
    role: "user",
    messageId,
    sender: { type: "user", userId: "u-1" },
    message: { kind: "user", content: { type: "text", text: "hello" } },
    timestamp,
    sessionAnchor: null,
  });
}

function agentRecord(messageId: string, timestamp: number): Message {
  return messageSchema.parse({
    role: "user",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: "Other bot",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    message: {
      kind: "agent",
      content: { type: "text", text: "status?" },
      fromAgentId: "agent-1",
      senderTitle: null,
      senderHarnessId: null,
      reply: { expectsReply: false },
    },
    timestamp,
    sessionAnchor: null,
  });
}

/** The index entry the host's own builder writes for one user record. */
function entryOf(record: Message): RowSkeletonEntry {
  const [entry] = buildRowSkeleton(
    { messages: [record], events: [], activeTurnId: null, chatId: "chat-1" },
    () => "hello",
    null,
  );
  return entry;
}

function personModel(id: string): ChatMessageModel {
  return { ...model(id), role: "user", content: "hello" };
}

function agentModel(id: string): ChatMessageModel {
  return {
    ...model(id),
    role: "user",
    content: "status?",
    agentSenderInfo: {
      agentId: "agent-1",
      senderTitle: null,
      expectReply: false,
      responseId: null,
    },
  };
}

/** A bot turn that only ran tools: the bots view has nothing to draw for it. */
function toolOnlyTurn(id: string): ChatMessageModel {
  return model(id);
}

/** What the bots view builds from the renderer's rows and the window. */
function botsView(input: {
  readonly window: TranscriptWindow;
  readonly all: readonly ChatMessageModel[];
}): {
  readonly full: readonly TranscriptListRow[];
  readonly ready: TranscriptReadyRows;
  readonly stretch: TranscriptReadyStretch;
  readonly shown: readonly TranscriptListRow[];
} {
  const drawn = projectCourierTranscript({
    messages: input.all,
    judgingApprovalIds: new Set(),
  });
  const drawnIds = new Set(drawn.map((row) => row.id));
  const view: TranscriptReadyView = {
    withheldRowIds: new Set(
      input.all.filter((row) => !drawnIds.has(row.id)).map((row) => row.id),
    ),
    hidesIndexedRow: courierHidesUnloadedRow,
    hasFreshBody: () => true,
    hidesByOwnBody: () => true,
  };
  const full = transcriptListRows({
    window: input.window,
    rendered: drawn,
    splitLongTurns: false,
    oldHistory: null,
  });
  const ready = transcriptReadyStretches({
    rows: full,
    view,
    rowCount: input.window.rowCount,
    skeleton: input.window.skeleton,
    remembered: new Map(),
  });
  const stretch = ready.stretches[ready.stretches.length - 1];
  return { full, ready, stretch, shown: stretch.rows };
}

function plan(rows: readonly TranscriptListRow[]): readonly string[] {
  return rows.map(
    (row) => `${row.kind === "hydrated" ? "row" : "hole"}:${row.ordinal}`,
  );
}

const P0 = personRecord("p-0", 1);
const P2 = personRecord("p-2", 3);
const AGENT = agentRecord("a-1", 2);
const AGENT_2 = agentRecord("a-2", 3);

describe("the bots view's list leaves out the rows it hides", () => {
  it("draws no row for a message another agent sent that is held only as a live record at the end", () => {
    const window = windowOf({
      rowCount: 2,
      spans: [span(0, ["p-0"])],
      skeleton: [entryOf(P0), entryOf(AGENT)],
      skeletonComplete: true,
      invalidated: false,
      liveMessages: [AGENT],
    });
    const { full, shown } = botsView({
      window,
      all: [personModel("p-0"), agentModel("a-1")],
    });

    // Without the view the row at ordinal 1 is a placeholder: the bots
    // projection dropped its model, so nothing seats the held record.
    expect(plan(full)).toEqual(["row:0", "hole:1"]);
    expect(plan(shown)).toEqual(["row:0"]);
  });

  it("draws no row for a bot turn with nothing for the person that is held as a live record", () => {
    const turn = toolOnlyTurn("turn-1");
    const window = windowOf({
      rowCount: 3,
      spans: [span(0, ["p-0"]), span(2, ["p-2"])],
      // The index says nothing that marks the row as hidden: only the held
      // body, which the projection dropped, withholds it.
      skeleton: [entryOf(P0), skeletonEntry("turn-1"), entryOf(P2)],
      skeletonComplete: true,
      invalidated: false,
      // The record a held turn stands on; only its id matters here.
      liveMessages: [personRecord("turn-1", 2)],
    });
    const { full, shown } = botsView({
      window,
      all: [personModel("p-0"), turn, personModel("p-2")],
    });

    expect(plan(full)).toEqual(["row:0", "hole:1", "row:2"]);
    expect(plan(shown)).toEqual(["row:0", "row:2"]);
  });

  it("draws no row for an unloaded message another agent sent, at the end or between drawn rows", () => {
    const window = windowOf({
      rowCount: 4,
      spans: [span(0, ["p-0"]), span(3, ["p-2"])],
      skeleton: [entryOf(P0), entryOf(AGENT), entryOf(AGENT_2), entryOf(P2)],
      skeletonComplete: true,
      invalidated: false,
    });
    const between = botsView({
      window,
      all: [personModel("p-0"), personModel("p-2")],
    });
    expect(plan(between.full)).toEqual(["row:0", "hole:1", "hole:2", "row:3"]);
    expect(plan(between.shown)).toEqual(["row:0", "row:3"]);

    const atEnd = botsView({
      window: windowOf({
        rowCount: 3,
        spans: [span(0, ["p-0"])],
        skeleton: [entryOf(P0), entryOf(AGENT), entryOf(AGENT_2)],
        skeletonComplete: true,
        invalidated: false,
      }),
      all: [personModel("p-0")],
    });
    expect(plan(atEnd.shown)).toEqual(["row:0"]);
  });

  it("leaves a new bot's unloaded greeting instruction undecided while omitting an agent message beside it", () => {
    const greeting = agentRecord(botGreetingMessageId("chat-1"), 2);
    const { ready, shown } = botsView({
      window: windowOf({
        rowCount: 3,
        spans: [span(0, ["p-0"])],
        skeleton: [entryOf(P0), entryOf(greeting), entryOf(AGENT_2)],
        skeletonComplete: true,
        invalidated: false,
      }),
      all: [personModel("p-0")],
    });

    // The greeting row is not drawn once loaded, but the greeting turn after
    // it is read through it, so it stays undecided while the agent message is omitted.
    expect(plan(shown)).toEqual(["row:0"]);
    expect(ready.undecidedOrdinals).toEqual([1]);
  });

  it("leaves no placeholder for an unloaded reaction to a send", () => {
    const { ready, stretch, shown } = botsView({
      window: windowOf({
        rowCount: 2,
        spans: [span(0, ["p-0"])],
        skeleton: [
          entryOf(P0),
          { ...entryOf(personRecord("p-r", 5)), personReaction: true },
        ],
        skeletonComplete: true,
        invalidated: false,
      }),
      all: [personModel("p-0")],
    });

    expect(plan(shown)).toEqual(["row:0"]);
    expect(ready.undecidedOrdinals).toEqual([]);
    expect(stretch.loadingAbove).toBeNull();
  });
});

describe("courierHidesUnloadedRow agrees with the projection of the same record", () => {
  function projectedAway(record: ChatMessageModel): boolean {
    return (
      projectCourierTranscript({
        messages: [record],
        judgingApprovalIds: new Set(),
      }).length === 0
    );
  }

  it.each([
    ["a message another agent sent", agentRecord("a-1", 1), agentModel("a-1")],
    ["a person's message", personRecord("p-1", 1), personModel("p-1")],
    [
      "the message an answer to a request is delivered in",
      agentRecord("request-answer:req-1", 1),
      agentModel("request-answer:req-1"),
    ],
  ])("for %s", (_name, record, rendered) => {
    expect(courierHidesUnloadedRow(entryOf(record))).toBe(
      projectedAway(rendered),
    );
  });

  it("does not hide a new bot's greeting instruction, though Traycer sent it", () => {
    const greeting = entryOf(agentRecord(botGreetingMessageId("chat-1"), 1));

    expect(greeting.sentByAgent).toBe(true);
    expect(courierHidesUnloadedRow(greeting)).toBe(false);
  });

  it("does not hide a person's reaction to a send, which is drawn once loaded", () => {
    expect(
      courierHidesUnloadedRow({
        ...entryOf(personRecord("p-1", 1)),
        personReaction: true,
      }),
    ).toBe(false);
  });

  it("leaves a row that is not a user row to its body", () => {
    expect(courierHidesUnloadedRow(skeletonEntry("t-1"))).toBe(false);
  });
});

describe("courierGreetingEndRowId", () => {
  function endRow(
    skeleton: readonly (RowSkeletonEntry | undefined)[],
  ): string | null {
    return courierGreetingEndRowId({
      skeleton,
      carriedSkeleton: [],
      rowCount: skeleton.length,
    });
  }

  const greeting = entryOf(agentRecord(botGreetingMessageId("chat-1"), 1));

  it("is null when the index does not open with the greeting instruction", () => {
    expect(endRow([entryOf(P0), entryOf(P2)])).toBeNull();
    expect(endRow([])).toBeNull();
    expect(endRow([undefined, entryOf(P0)])).toBeNull();
  });

  it("is the first user row after the greeting, even one another agent sent, skipping assistant rows", () => {
    expect(
      endRow([greeting, skeletonEntry("t-1"), entryOf(AGENT), entryOf(P2)]),
    ).toBe("a-1");
    expect(endRow([greeting, skeletonEntry("t-1"), entryOf(P2)])).toBe("p-2");
  });

  it("is null while no user row follows the greeting yet", () => {
    expect(endRow([greeting, skeletonEntry("t-1"), undefined])).toBeNull();
  });
});

describe("a person's message steered into a running turn", () => {
  it("stays drawn at its ordinal once a range for the next slice of the turn carries its record", () => {
    // The range that serves the slice after the steer carries every steered
    // record of the turn, so the live copy is retired while no span draws the
    // message's own row.
    const steered = personRecord("steer-1", 2);
    const window = windowOf({
      rowCount: 3,
      spans: [
        span(0, ["p-0"]),
        { ...span(2, ["turn-slice-2"]), messages: [steered] },
      ],
      skeleton: [entryOf(P0), entryOf(steered), skeletonEntry("turn-slice-2")],
      skeletonComplete: true,
      invalidated: false,
    });
    const rows = transcriptListRows({
      window,
      rendered: [
        personModel("p-0"),
        personModel("steer-1"),
        model("turn-slice-2"),
      ],
      splitLongTurns: false,
      oldHistory: null,
    });

    expect(plan(rows)).toEqual(["row:0", "row:1", "row:2"]);
  });

  it("is still a placeholder while the window holds no record for it", () => {
    const window = windowOf({
      rowCount: 3,
      spans: [span(0, ["p-0"]), span(2, ["turn-slice-2"])],
      skeleton: [
        entryOf(P0),
        entryOf(personRecord("steer-1", 2)),
        skeletonEntry("turn-slice-2"),
      ],
      skeletonComplete: true,
      invalidated: false,
    });
    const rows = transcriptListRows({
      window,
      rendered: [
        personModel("p-0"),
        personModel("steer-1"),
        model("turn-slice-2"),
      ],
      splitLongTurns: false,
      oldHistory: null,
    });

    expect(plan(rows)).toEqual(["row:0", "hole:1", "row:2"]);
  });
});

describe("stale hidden-row memory under the bots view rules", () => {
  function courierReadyView(
    window: TranscriptWindow,
    withheldRowIds: ReadonlySet<string>,
  ): TranscriptReadyView {
    const greetingEndRowId = courierGreetingEndRowId(window);
    return {
      withheldRowIds,
      hidesIndexedRow: (entry) =>
        entry.rowId !== greetingEndRowId && courierHidesUnloadedRow(entry),
      hasFreshBody: () => true,
      hidesByOwnBody: (rowId) =>
        rowId !== greetingEndRowId &&
        !isBotGreetingMessageId(rowId) &&
        requestIdOfAnswerMessage(rowId) === null,
    };
  }

  function personRange(fromOrdinal: number, toOrdinal: number) {
    const entries: RowSkeletonEntry[] = [];
    const ids: string[] = [];
    const models: ChatMessageModel[] = [];
    for (let ordinal = fromOrdinal; ordinal < toOrdinal; ordinal += 1) {
      const id = `p-${String(ordinal)}`;
      ids.push(id);
      entries.push(entryOf(personRecord(id, ordinal + 1)));
      models.push(personModel(id));
    }
    return { entries, ids, models };
  }

  it("does not remember a request-answer row hidden beside its request card, so eviction asks for it again", () => {
    const rowCount = EAGER_TAIL_ROW_COUNT + 6;
    const answerId = "request-answer:req-1";
    const tail = personRange(3, rowCount);
    const skeleton: RowSkeletonEntry[] = [
      entryOf(P0),
      skeletonEntry("turn-req"),
      entryOf(agentRecord(answerId, 2)),
      ...tail.entries,
    ];
    const allIds = ["p-0", "turn-req", answerId, ...tail.ids];
    const drawnModels = [personModel("p-0"), model("turn-req"), ...tail.models];
    const loadedWindow = windowOf({
      rowCount,
      spans: [span(0, allIds)],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    });
    const initial = transcriptReadyStretches({
      rows: transcriptListRows({
        window: loadedWindow,
        rendered: drawnModels,
        splitLongTurns: false,
        oldHistory: null,
      }),
      view: courierReadyView(loadedWindow, new Set([answerId])),
      rowCount,
      skeleton: loadedWindow.skeleton,
      remembered: new Map(),
    });
    expect(initial.hiddenByBody.has(2)).toBe(false);

    const evictedWindow = windowOf({
      rowCount,
      spans: [span(0, ["p-0", "turn-req"]), span(3, tail.ids)],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    });
    const afterEviction = transcriptReadyStretches({
      rows: transcriptListRows({
        window: evictedWindow,
        rendered: drawnModels,
        splitLongTurns: false,
        oldHistory: null,
      }),
      view: courierReadyView(evictedWindow, new Set()),
      rowCount,
      skeleton: evictedWindow.skeleton,
      remembered: initial.hiddenByBody,
    });
    expect(afterEviction.undecidedOrdinals).toEqual([2]);
    const endStretch =
      afterEviction.stretches[afterEviction.stretches.length - 1];
    expect(endStretch.loadingAbove).toBe(2);
    const edges = readyStretchEdges(
      evictedWindow,
      afterEviction,
      endStretch,
      NO_READY_EDGE_ALLOWANCE,
    );
    const demand = readyStretchDemand({
      edges,
      visible: { fromOrdinal: 3, toOrdinal: 6 },
      atTop: true,
      atBottom: false,
    });
    expect(demand).not.toBeNull();
    expect(
      demand !== null && demand.fromOrdinal <= 2 && demand.toOrdinal > 2,
    ).toBe(true);
  });

  it("does not remember the greeting row or the row ending the greeting turn, so eviction makes both undecided", () => {
    const rowCount = EAGER_TAIL_ROW_COUNT + 6;
    const greetingId = botGreetingMessageId("chat-1");
    const greetingEndId = "a-end";
    const tail = personRange(3, rowCount);
    const skeleton: RowSkeletonEntry[] = [
      entryOf(agentRecord(greetingId, 1)),
      skeletonEntry("turn-greeting"),
      entryOf(agentRecord(greetingEndId, 2)),
      ...tail.entries,
    ];
    const allIds = [greetingId, "turn-greeting", greetingEndId, ...tail.ids];
    const drawnModels = [model("turn-greeting"), ...tail.models];
    const loadedWindow = windowOf({
      rowCount,
      spans: [span(0, allIds)],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    });
    expect(courierGreetingEndRowId(loadedWindow)).toBe(greetingEndId);

    const initial = transcriptReadyStretches({
      rows: transcriptListRows({
        window: loadedWindow,
        rendered: drawnModels,
        splitLongTurns: false,
        oldHistory: null,
      }),
      view: courierReadyView(
        loadedWindow,
        new Set([greetingId, greetingEndId]),
      ),
      rowCount,
      skeleton: loadedWindow.skeleton,
      remembered: new Map(),
    });
    expect(initial.hiddenByBody.has(0)).toBe(false);
    expect(initial.hiddenByBody.has(2)).toBe(false);

    const evictedWindow = windowOf({
      rowCount,
      spans: [span(1, ["turn-greeting"]), span(3, tail.ids)],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    });
    const afterEviction = transcriptReadyStretches({
      rows: transcriptListRows({
        window: evictedWindow,
        rendered: drawnModels,
        splitLongTurns: false,
        oldHistory: null,
      }),
      view: courierReadyView(evictedWindow, new Set()),
      rowCount,
      skeleton: evictedWindow.skeleton,
      remembered: initial.hiddenByBody,
    });
    expect(afterEviction.undecidedOrdinals).toEqual([0, 2]);
    const endStretch =
      afterEviction.stretches[afterEviction.stretches.length - 1];
    expect(endStretch.loadingAbove).toBe(2);
  });

  it("re-decides a judge-held approval row once its bodyDigest changes and draws it after reload", () => {
    const rowCount = EAGER_TAIL_ROW_COUNT + 6;
    const prefix = personRange(0, 3);
    const tail = personRange(4, rowCount);
    const approvalId = "turn-approval";
    const judgingEntry: RowSkeletonEntry = {
      ...skeletonEntry(approvalId),
      bodyDigest: "d-judging",
    };
    const decidedEntry: RowSkeletonEntry = {
      ...judgingEntry,
      bodyDigest: "d-decided",
    };
    const judgingSkeleton = [...prefix.entries, judgingEntry, ...tail.entries];
    const loadedWindow = windowOf({
      rowCount,
      spans: [span(0, [...prefix.ids, approvalId, ...tail.ids])],
      skeleton: judgingSkeleton,
      skeletonComplete: true,
      invalidated: false,
    });
    const baseDrawn = [...prefix.models, ...tail.models];
    const initial = transcriptReadyStretches({
      rows: transcriptListRows({
        window: loadedWindow,
        rendered: baseDrawn,
        splitLongTurns: false,
        oldHistory: null,
      }),
      view: courierReadyView(loadedWindow, new Set([approvalId])),
      rowCount,
      skeleton: loadedWindow.skeleton,
      remembered: new Map(),
    });
    expect(initial.hiddenByBody.get(3)).toBe(judgingEntry);

    const decidedColdWindow = windowOf({
      rowCount,
      spans: [span(0, prefix.ids), span(4, tail.ids)],
      skeleton: [...prefix.entries, decidedEntry, ...tail.entries],
      skeletonComplete: true,
      invalidated: false,
    });
    const afterDecision = transcriptReadyStretches({
      rows: transcriptListRows({
        window: decidedColdWindow,
        rendered: baseDrawn,
        splitLongTurns: false,
        oldHistory: null,
      }),
      view: courierReadyView(decidedColdWindow, new Set()),
      rowCount,
      skeleton: decidedColdWindow.skeleton,
      remembered: initial.hiddenByBody,
    });
    expect(afterDecision.undecidedOrdinals).toEqual([3]);
    expect(
      afterDecision.stretches[afterDecision.stretches.length - 1].loadingAbove,
    ).toBe(3);

    const reloadedWindow = windowOf({
      rowCount,
      spans: [span(0, [...prefix.ids, approvalId, ...tail.ids])],
      skeleton: [...prefix.entries, decidedEntry, ...tail.entries],
      skeletonComplete: true,
      invalidated: false,
    });
    const afterReload = transcriptReadyStretches({
      rows: transcriptListRows({
        window: reloadedWindow,
        rendered: [...prefix.models, model(approvalId), ...tail.models],
        splitLongTurns: false,
        oldHistory: null,
      }),
      view: courierReadyView(reloadedWindow, new Set()),
      rowCount,
      skeleton: reloadedWindow.skeleton,
      remembered: afterDecision.hiddenByBody,
    });
    expect(afterReload.undecidedOrdinals).toEqual([]);
    expect(afterReload.stretches).toHaveLength(1);
    expect(
      afterReload.stretches[0].rows.some((row) => row.key === approvalId),
    ).toBe(true);
  });
});
