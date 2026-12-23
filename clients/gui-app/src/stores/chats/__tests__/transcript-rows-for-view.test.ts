import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { describe, expect, it } from "vitest";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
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
  transcriptRowsForView,
  type TranscriptListRow,
  type TranscriptRowView,
} from "@/stores/chats/transcript-list-rows";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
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
  readonly shown: readonly TranscriptListRow[];
} {
  const drawn = projectCourierTranscript({
    exchangePeers: NO_EXCHANGE_PEERS,
    messages: input.all,
    judgingApprovalIds: new Set(),
  });
  const drawnIds = new Set(drawn.map((row) => row.id));
  const view: TranscriptRowView = {
    withheldRowIds: new Set(
      input.all.filter((row) => !drawnIds.has(row.id)).map((row) => row.id),
    ),
    hidesUnloadedRow: courierHidesUnloadedRow,
  };
  const full = transcriptListRows({
    window: input.window,
    rendered: drawn,
    splitLongTurns: false,
    oldHistory: null,
  });
  return { full, shown: transcriptRowsForView(full, view) };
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

  it("keeps the placeholder of a new bot's unloaded greeting instruction, beside the agent message it leaves out", () => {
    const greeting = agentRecord(botGreetingMessageId("chat-1"), 2);
    const { shown } = botsView({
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
    // it is read through it, so it loads like main; the agent's message goes.
    expect(plan(shown)).toEqual(["row:0", "hole:1"]);
  });

  it("keeps the placeholder of an unloaded bot turn, between drawn rows and at the end", () => {
    const { full, shown } = botsView({
      window: windowOf({
        rowCount: 4,
        spans: [span(0, ["p-0"]), span(2, ["p-2"])],
        skeleton: [
          entryOf(P0),
          skeletonEntry("t-1"),
          entryOf(P2),
          skeletonEntry("t-2"),
        ],
        skeletonComplete: true,
        invalidated: false,
      }),
      all: [personModel("p-0"), personModel("p-2")],
    });

    expect(plan(shown)).toEqual(plan(full));
    expect(plan(shown)).toEqual(["row:0", "hole:1", "row:2", "hole:3"]);
  });

  it("keeps the placeholder of a person's unloaded message at the end", () => {
    const { shown } = botsView({
      window: windowOf({
        rowCount: 2,
        spans: [span(0, ["p-0"])],
        skeleton: [entryOf(P0), entryOf(personRecord("p-new", 5))],
        skeletonComplete: true,
        invalidated: false,
      }),
      all: [personModel("p-0")],
    });

    expect(plan(shown)).toEqual(["row:0", "hole:1"]);
  });

  it("leaves no placeholder for an unloaded reaction to a send", () => {
    const { shown } = botsView({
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
  });

  it("keeps the placeholder of a person's unloaded message between drawn rows", () => {
    const { shown } = botsView({
      window: windowOf({
        rowCount: 3,
        spans: [span(0, ["p-0"]), span(2, ["p-2"])],
        skeleton: [entryOf(P0), entryOf(personRecord("p-1", 2)), entryOf(P2)],
        skeletonComplete: true,
        invalidated: false,
      }),
      all: [personModel("p-0"), personModel("p-2")],
    });

    expect(plan(shown)).toEqual(["row:0", "hole:1", "row:2"]);
  });

  it("is the list itself when the view is the whole transcript", () => {
    const window = windowOf({
      rowCount: 2,
      spans: [span(0, ["p-0"])],
      skeleton: [entryOf(P0), skeletonEntry("t-1")],
      skeletonComplete: true,
      invalidated: false,
    });
    const full = transcriptListRows({
      window,
      rendered: [personModel("p-0")],
      splitLongTurns: false,
      oldHistory: null,
    });

    expect(transcriptRowsForView(full, null)).toBe(full);
  });
});

describe("courierHidesUnloadedRow agrees with the projection of the same record", () => {
  function projectedAway(record: ChatMessageModel): boolean {
    return (
      projectCourierTranscript({
        exchangePeers: NO_EXCHANGE_PEERS,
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
