import { beforeEach, describe, expect, it } from "vitest";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import {
  focusedRowClasses,
  type FocusedTurnModels,
} from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import {
  foldTranscriptRowsInMemory,
  projectTranscriptRows,
  sortedTranscriptFoldRows,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type {
  OpenChatEvent,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  AGENT_SENDER,
  approval,
  assistantTurn,
  chat,
  errorBlock,
  eventOf,
  interview,
  PERSON_SENDER,
  resetBlockSeq,
  sendToPerson,
  steer,
  subagent,
  SYSTEM_AGENT_SENDER,
  text,
  userMessage,
} from "./support/focused-records";

const PLAIN_TEXT_CONTENT = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

const REACTION_CONTENT = personReactionContent({
  onMessageId: "m-t1",
  onBlockId: "send-1",
  emoji: "\u{1F44D}",
});

function classesByRowId(
  rows: readonly TranscriptRowDescriptor[],
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
): ReadonlyMap<string, string> {
  const { classes } = focusedRowClasses(rows, messages, events);
  return new Map(rows.map((row, index) => [row.rowId, classes[index]]));
}

function drawnIdsByTurn(
  turns: ReadonlyMap<string, FocusedTurnModels>,
): ReadonlyMap<string, ReadonlyMap<number, readonly string[]> | "unknown"> {
  const result = new Map<
    string,
    ReadonlyMap<number, readonly string[]> | "unknown"
  >();
  for (const [turnKey, model] of turns) {
    if (model === "unknown") {
      result.set(turnKey, "unknown");
      continue;
    }
    const perSlice = new Map<number, readonly string[]>();
    for (const [chunkIndex, slice] of model) {
      perSlice.set(chunkIndex, slice.drawnIds);
    }
    result.set(turnKey, perSlice);
  }
  return result;
}

beforeEach(() => {
  resetBlockSeq();
});

describe("focusedRowClasses", () => {
  it("classes user rows for person, agent, request answer, reaction, and missing record", () => {
    const person = userMessage("m-person", PERSON_SENDER, PLAIN_TEXT_CONTENT);
    const agent = userMessage("m-agent", AGENT_SENDER, PLAIN_TEXT_CONTENT);
    const answer = userMessage(
      "request-answer:r1",
      SYSTEM_AGENT_SENDER,
      PLAIN_TEXT_CONTENT,
    );
    const reaction = userMessage("m-react", PERSON_SENDER, REACTION_CONTENT);
    const missing = userMessage("m-missing", PERSON_SENDER, PLAIN_TEXT_CONTENT);

    const allMessages = [person, agent, answer, reaction, missing];
    const rows = projectTranscriptRows(chat(allMessages, []));
    const byId = classesByRowId(rows, [person, agent, answer, reaction], []);

    expect(byId.get("m-person")).toBe("drawn");
    expect(byId.get("m-agent")).toBe("none");
    expect(byId.get("request-answer:r1")).toBe("drawn");
    expect(byId.get("m-react")).toBe("decoration");
    expect(byId.get("m-missing")).toBe("full");
  });

  it("classes person steer, agent steer, steered request answer, and missing steer record", () => {
    const personSteer = userMessage(
      "m-steer-person",
      PERSON_SENDER,
      PLAIN_TEXT_CONTENT,
    );
    const agentSteer = userMessage(
      "m-steer-agent",
      AGENT_SENDER,
      PLAIN_TEXT_CONTENT,
    );
    const answerSteer = userMessage(
      "request-answer:q1",
      SYSTEM_AGENT_SENDER,
      PLAIN_TEXT_CONTENT,
    );
    const missingSteer = userMessage(
      "m-steer-missing",
      PERSON_SENDER,
      PLAIN_TEXT_CONTENT,
    );
    const turn = assistantTurn(
      [
        text({ blockId: "t-0" }),
        steer({
          blockId: "s-1",
          queueItemId: "q-1",
          messageId: "m-steer-person",
        }),
        steer({
          blockId: "s-2",
          queueItemId: "q-2",
          messageId: "m-steer-agent",
        }),
        steer({
          blockId: "s-3",
          queueItemId: "q-3",
          messageId: "request-answer:q1",
        }),
        steer({
          blockId: "s-4",
          queueItemId: "q-4",
          messageId: "m-steer-missing",
        }),
        sendToPerson({ blockId: "send-end" }),
      ],
      "t-steer",
    );

    const allMessages = [
      personSteer,
      agentSteer,
      answerSteer,
      missingSteer,
      turn,
    ];
    const rows = projectTranscriptRows(chat(allMessages, []));
    const byId = classesByRowId(
      rows,
      [personSteer, agentSteer, answerSteer, turn],
      [],
    );

    expect(byId.get("m-steer-person")).toBe("drawn");
    expect(byId.get("m-steer-agent")).toBe("none");
    expect(byId.get("request-answer:q1")).toBe("drawn");
    expect(byId.get("m-steer-missing")).toBe("full");
  });

  it("classes orphaned steers by block sender and reaction content", () => {
    const turn = assistantTurn(
      [
        steer({
          blockId: "s-person",
          queueItemId: "q-person",
          messageId: "m-gone-1",
          sender: PERSON_SENDER,
          content: PLAIN_TEXT_CONTENT,
        }),
        steer({
          blockId: "s-agent",
          queueItemId: "q-agent",
          messageId: "m-gone-2",
          sender: AGENT_SENDER,
          content: PLAIN_TEXT_CONTENT,
        }),
        steer({
          blockId: "s-null",
          queueItemId: "q-null",
          messageId: "m-gone-3",
          sender: null,
          content: PLAIN_TEXT_CONTENT,
        }),
        steer({
          blockId: "s-react",
          queueItemId: "q-react",
          messageId: "m-gone-4",
          sender: PERSON_SENDER,
          content: REACTION_CONTENT,
        }),
      ],
      "t-orphan",
    );

    const rows = projectTranscriptRows(chat([turn], []));
    const byId = classesByRowId(rows, [turn], []);

    expect(byId.get("steer:q-person")).toBe("drawn");
    expect(byId.get("steer:q-agent")).toBe("none");
    expect(byId.get("steer:q-null")).toBe("full");
    expect(byId.get("steer:q-react")).toBe("decoration");
  });

  it("classes all slices of a turn as full when a turn record or decorating event is missing", () => {
    const steerMsg = userMessage("m-s", PERSON_SENDER, PLAIN_TEXT_CONTENT);
    const turn = assistantTurn(
      [
        sendToPerson({ blockId: "send-0" }),
        steer({ blockId: "s-1", queueItemId: "q-1", messageId: "m-s" }),
        sendToPerson({ blockId: "send-1" }),
      ],
      "t-1",
    );
    const completed = eventOf("turn.completed", {
      eventId: "e-complete",
      turnId: "t-1",
      timestamp: 20,
    });

    const rows = projectTranscriptRows(chat([steerMsg, turn], [completed]));
    const sliceIds = rows
      .filter((row) => row.source.kind === "assistant-slice")
      .map((row) => row.rowId);
    expect(sliceIds.length).toBe(2);

    const missingTurnRecord = classesByRowId(rows, [steerMsg], [completed]);
    for (const id of sliceIds) {
      expect(missingTurnRecord.get(id)).toBe("full");
    }

    const missingEvent = classesByRowId(rows, [steerMsg, turn], []);
    for (const id of sliceIds) {
      expect(missingEvent.get(id)).toBe("full");
    }
  });

  it("classes notification anchor as drawn and stopped, forked, and setup rows as none", () => {
    const trigger = userMessage("m-trigger", PERSON_SENDER, PLAIN_TEXT_CONTENT);
    const anchor = eventOf("send.failed", {
      eventId: "e-anchor",
      timestamp: 2,
      message: "delivery failed",
      metadata: { notificationAnchor: true, code: "SEND_FAILED" },
    });
    const stopped = eventOf("turn.stopped", {
      eventId: "e-stopped",
      turnId: "t-stopped",
      messageId: "m-trigger",
      timestamp: 3,
    });
    const forked = eventOf("chat.forked", {
      eventId: "e-forked",
      timestamp: 4,
      metadata: {
        sourceChatId: "chat-0",
        sourceHostId: "host-0",
        sourceChatTitle: "Origin",
      },
    });
    const setup = eventOf("setup.running", {
      eventId: "e-setup",
      timestamp: 5,
      metadata: { workspacePath: "repo" },
    });

    const events = [anchor, stopped, forked, setup];
    const rows = projectTranscriptRows(chat([trigger], events));
    const byId = classesByRowId(rows, [trigger], events);

    const byKind = new Map(
      rows.map((row) => [row.source.kind, byId.get(row.rowId)]),
    );
    expect(byKind.get("notification-anchor")).toBe("drawn");
    expect(byKind.get("stopped-turn")).toBe("none");
    expect(byKind.get("forked-chat-link")).toBe("none");
    expect(byKind.get("setup-card")).toBe("none");
  });

  it("handles a turn made only of steers", () => {
    const personSteer = userMessage(
      "m-only-1",
      PERSON_SENDER,
      PLAIN_TEXT_CONTENT,
    );
    const agentSteer = userMessage(
      "m-only-2",
      AGENT_SENDER,
      PLAIN_TEXT_CONTENT,
    );
    const turn = assistantTurn(
      [
        steer({ blockId: "s-1", queueItemId: "q-1", messageId: "m-only-1" }),
        steer({ blockId: "s-2", queueItemId: "q-2", messageId: "m-only-2" }),
      ],
      "t-steers-only",
    );

    const messages = [personSteer, agentSteer, turn];
    const rows = projectTranscriptRows(chat(messages, []));
    const { classes, turns } = focusedRowClasses(rows, messages, []);

    expect(rows.map((row) => row.rowId)).toEqual(["m-only-1", "m-only-2"]);
    expect(classes).toEqual(["drawn", "none"]);
    expect(turns.size).toBe(0);
  });

  it("matches whole-chat and per-fold-unit classes and turn drawnIds on a mixed transcript", () => {
    const u1 = userMessage("m-u1", PERSON_SENDER, PLAIN_TEXT_CONTENT);
    const u2 = userMessage("m-u2", AGENT_SENDER, PLAIN_TEXT_CONTENT);
    const steerPerson = userMessage(
      "m-steer-1",
      PERSON_SENDER,
      PLAIN_TEXT_CONTENT,
    );
    const t1 = assistantTurn(
      [
        subagent({ blockId: "card-1" }),
        steer({ blockId: "s-1", queueItemId: "q-1", messageId: "m-steer-1" }),
        sendToPerson({ blockId: "send-lifted", parentBlockId: "card-1" }),
        errorBlock({ blockId: "err-1" }),
      ],
      "t-1",
    );
    const t2 = assistantTurn(
      [
        interview({ blockId: "iv-1", status: "streaming" }),
        approval({
          blockId: "ap-1",
          decision: { approved: true, reason: null },
        }),
      ],
      "t-2",
    );
    const reaction = userMessage("m-react", PERSON_SENDER, REACTION_CONTENT);

    const messages = [u1, u2, steerPerson, t1, t2, reaction];
    const events = [
      eventOf("turn.completed", {
        eventId: "e-done-1",
        turnId: "t-1",
        timestamp: 20,
      }),
      eventOf("send.failed", {
        eventId: "e-notif",
        timestamp: 25,
        message: "failed",
        metadata: { notificationAnchor: true, code: "ERR" },
      }),
    ];

    const folded = foldTranscriptRowsInMemory({
      chatId: "chat-1",
      activeTurnId: null,
      messages: messages.map((message, position) => ({ position, message })),
      events: events.map((event, position) => ({ position, event })),
    });
    const wholeRows = sortedTranscriptFoldRows(folded.units).map(
      (row) => row.descriptor,
    );
    const whole = focusedRowClasses(wholeRows, messages, events);
    const wholeByRowId = new Map(
      wholeRows.map((row, index) => [row.rowId, whole.classes[index]]),
    );

    const unitByRowId = new Map<string, string>();
    const unitTurns = new Map<string, FocusedTurnModels>();
    for (const unit of folded.units) {
      const unitRows = unit.rows.map((row) => row.descriptor);
      const unitResult = focusedRowClasses(
        unitRows,
        unit.messages,
        unit.events,
      );
      unitRows.forEach((row, index) => {
        unitByRowId.set(row.rowId, unitResult.classes[index]);
      });
      for (const [turnKey, model] of unitResult.turns) {
        unitTurns.set(turnKey, model);
      }
    }

    expect(unitByRowId).toEqual(wholeByRowId);
    expect(drawnIdsByTurn(unitTurns)).toEqual(drawnIdsByTurn(whole.turns));
  });
});
