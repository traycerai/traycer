import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import { beforeEach, describe, expect, it } from "vitest";
import { RETRY_IN_PROGRESS_ERROR_CODE } from "@traycer/protocol/host/agent/gui/retry-feedback";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import { judgeInterviewAnswerability } from "@traycer/protocol/persistence/chat-transcript/interview-answerability";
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
  assistantTurnWith,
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
  toolCall,
  userMessage,
  userMessageWith,
  REACTION_STAMP,
  type Block,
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
  const { classes } = focusedRowClasses(rows, messages, events, null);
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
    expect(byId.get("m-agent")).toBe("exchange");
    expect(byId.get("request-answer:r1")).toBe("drawn");
    expect(byId.get("m-react")).toBe("decoration");
    expect(byId.get("m-missing")).toBe("full");
  });

  it("classes a person's reaction as a decoration even under a request-answer id", () => {
    const reaction = userMessage(
      "request-answer:abc",
      PERSON_SENDER,
      REACTION_CONTENT,
    );
    const plain = userMessage(
      "request-answer:p",
      PERSON_SENDER,
      PLAIN_TEXT_CONTENT,
    );
    const delivered = userMessage(
      "request-answer:x",
      AGENT_SENDER,
      PLAIN_TEXT_CONTENT,
    );
    const messages = [reaction, plain, delivered];
    const byId = classesByRowId(
      projectTranscriptRows(chat(messages, [])),
      messages,
      [],
    );
    expect(byId.get("request-answer:abc")).toBe("decoration");
    expect(byId.get("request-answer:p")).toBe("drawn");
    expect(byId.get("request-answer:x")).toBe("drawn");
  });

  describe("checked turns", () => {
    function simpleTurn() {
      const turn = assistantTurnWith(
        [sendToPerson({ blockId: "send-1" }), approval({ blockId: "ap-1" })],
        "t-checked",
        {},
      );
      const messages = [turn];
      const rows = projectTranscriptRows(chat(messages, []));
      return { turn, messages, rows };
    }

    function checkedOf(
      rows: readonly TranscriptRowDescriptor[],
      messages: readonly OpenMessage[],
      events: readonly OpenChatEvent[],
      turnKey: string,
    ) {
      const checked = focusedRowClasses(
        rows,
        messages,
        events,
        null,
      ).checked.get(turnKey);
      if (checked === undefined || checked === "unknown") {
        throw new Error(`expected a checked turn for ${turnKey}`);
      }
      return checked;
    }

    it("shares no record with the records given, and keeps its own copy when they change", () => {
      const { turn, messages, rows } = simpleTurn();
      const checked = checkedOf(rows, messages, [], "t-checked");
      const record = checked.records[0];
      expect(record).not.toBe(turn);
      expect(record).toEqual(turn);

      const send = turn.blocks.find((block) => block.blockId === "send-1");
      if (send === undefined || send.type !== "tool_call") {
        throw new Error("expected the send block");
      }
      const before = JSON.stringify(checked.records);
      if (
        send.agentMessageSend === undefined ||
        send.agentMessageSend === null
      ) {
        throw new Error("expected a send");
      }
      send.agentMessageSend.message = "changed after the call";
      expect(JSON.stringify(checked.records)).toBe(before);
    });

    it("hands each call its own models", () => {
      const { messages, rows } = simpleTurn();
      const first = checkedOf(rows, messages, [], "t-checked");
      const slice = first.models.get(0);
      if (slice === undefined) throw new Error("expected a slice model");
      Array.prototype.push.call(slice.drawnIds, "intruder");
      Array.prototype.push.call(slice.pendingApprovalIds, "intruder");

      const second = checkedOf(rows, messages, [], "t-checked").models.get(0);
      expect(second?.drawnIds).not.toContain("intruder");
      expect(second?.pendingApprovalIds).not.toContain("intruder");
    });

    it("carries the turn's slices, steered users and events", () => {
      const steered = userMessage("m-s", PERSON_SENDER, PLAIN_TEXT_CONTENT);
      const turn = assistantTurn(
        [
          sendToPerson({ blockId: "send-0" }),
          steer({ blockId: "s-1", queueItemId: "q-1", messageId: "m-s" }),
          sendToPerson({ blockId: "send-1" }),
        ],
        "t-full-checked",
      );
      const completed = eventOf("turn.completed", {
        eventId: "e-complete",
        turnId: "t-full-checked",
        timestamp: 20,
      });
      const messages = [steered, turn];
      const rows = projectTranscriptRows(chat(messages, [completed]));
      const checked = checkedOf(rows, messages, [completed], "t-full-checked");
      expect(checked.slices.length).toBeGreaterThan(0);
      expect(checked.steeredUsers.has("m-s")).toBe(true);
      expect(checked.events.map((event) => event.eventId)).toEqual([
        "e-complete",
      ]);
    });
  });

  it("classes person steer, agent steer, and steered request answer when all records are present", () => {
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
        sendToPerson({ blockId: "send-end" }),
      ],
      "t-steer",
    );

    const allMessages = [personSteer, agentSteer, answerSteer, turn];
    const rows = projectTranscriptRows(chat(allMessages, []));
    const byId = classesByRowId(rows, allMessages, []);

    expect(byId.get("m-steer-person")).toBe("drawn");
    expect(byId.get("m-steer-agent")).toBe("exchange");
    expect(byId.get("request-answer:q1")).toBe("drawn");
  });

  it("classes every row of a turn as full when a steered record is missing", () => {
    const personSteer = userMessage(
      "m-steer-person",
      PERSON_SENDER,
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
          messageId: "m-steer-missing",
        }),
        sendToPerson({ blockId: "send-end" }),
      ],
      "t-steer-missing",
    );

    const rows = projectTranscriptRows(
      chat([personSteer, missingSteer, turn], []),
    );
    const { classes, turns } = focusedRowClasses(
      rows,
      [personSteer, turn],
      [],
      null,
    );

    expect(classes.every((cls) => cls === "full")).toBe(true);
    expect(turns.get("t-steer-missing")).toBe("unknown");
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
    expect(byId.get("steer:q-agent")).toBe("exchange");
    // An unsigned block with no record: the app draws a person's bubble.
    expect(byId.get("steer:q-null")).toBe("drawn");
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

  it("classes notification anchor as drawn, stopped as full and forked as none, and a running setup as pending", () => {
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
    expect(byKind.get("stopped-turn")).toBe("full");
    expect(byKind.get("forked-chat-link")).toBe("none");
    expect(byKind.get("setup-card")).toBe("pending");
  });

  describe("the worktree setup line", () => {
    function setupEvent(
      type: string,
      eventId: string,
      workspacePath: string,
    ): OpenChatEvent {
      return eventOf(type, { eventId, metadata: { workspacePath } });
    }
    const running = setupEvent("setup.running", "e-run", "repo-a");
    const failed = setupEvent("setup.failed", "e-fail", "repo-a");
    const otherRunning = setupEvent("setup.running", "e-run-b", "repo-b");
    const retried = setupEvent("setup.running", "e-retry", "repo-a");
    const succeeded = setupEvent("setup.succeeded", "e-done", "repo-a");
    const cancelled = setupEvent("setup.cancelled", "e-stop", "repo-a");
    const missing = eventOf("worktree.missing", { eventId: "e-missing" });

    function setupClasses(
      events: readonly OpenChatEvent[],
      records: readonly OpenChatEvent[],
    ): readonly string[] {
      const rows = projectTranscriptRows(chat([], events));
      return [...classesByRowId(rows, [], records).values()];
    }

    it.each([
      ["running then failed", [running, failed], "drawn"],
      [
        "one workspace failed before another's last event",
        [running, failed, otherRunning],
        "drawn",
      ],
      ["a retry running after a failure", [failed, retried], "drawn"],
      ["a retry that succeeded", [failed, retried, succeeded], "none"],
      ["a failure then cancelled", [failed, cancelled], "none"],
      [
        "a run after a cancelled failure",
        [failed, cancelled, retried],
        "pending",
      ],
      ["a first run", [running], "pending"],
      [
        "one workspace's first run beside another's settled retry",
        [otherRunning, failed, retried, succeeded],
        "pending",
      ],
      ["failed then closed", [failed, missing], "none"],
      [
        "a workspace still being created",
        [setupEvent("setup.creating", "e-create", "repo-a")],
        "pending",
      ],
      [
        "a workspace created and now setting up",
        [setupEvent("setup.creating", "e-create", "repo-a"), running],
        "pending",
      ],
    ])("classes %s", (_name, events, expected) => {
      expect(setupClasses(events, events)).toEqual([expected]);
    });

    it.each([
      ["a live window missing a record", [running, failed], [running], "full"],
      [
        "a live window with a record given twice",
        [running, failed],
        [running, failed, failed],
        "full",
      ],
      [
        "a closed window missing a record",
        [running, failed, missing],
        [running, missing],
        "none",
      ],
    ])("classes %s", (_name, events, records, expected) => {
      expect(setupClasses(events, records)).toEqual([expected]);
    });
  });

  it("classes pending the row a waiting question under a subagent is answered on", () => {
    const steered = userMessage("m-mid", PERSON_SENDER, PLAIN_TEXT_CONTENT);
    const turn = assistantTurnWith(
      [
        subagent({ blockId: "sub" }),
        steer({ blockId: "s-1", queueItemId: "q-1", messageId: "m-mid" }),
        interview({
          blockId: "iv",
          status: "streaming",
          parentBlockId: "sub",
        }),
      ],
      "t-nested-question",
      {},
    );
    const messages = [steered, turn];
    const rows = projectTranscriptRows(chat(messages, []));
    const blocksById = new Map(
      turn.blocks.map((block) => [block.blockId, block]),
    );

    const [question] = judgeInterviewAnswerability(rows, blocksById, ["iv"]);
    const { classes } = focusedRowClasses(rows, messages, [], null);

    expect(classes).toEqual(["none", "drawn", "pending"]);
    expect(question.ordinal).toBe(2);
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
    const { classes, turns } = focusedRowClasses(rows, messages, [], null);

    expect(rows.map((row) => row.rowId)).toEqual(["m-only-1", "m-only-2"]);
    expect(classes).toEqual(["drawn", "exchange"]);
    expect(turns.get("t-steers-only")).toEqual(new Map());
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
      eventOf("setup.running", {
        eventId: "e-setup-run",
        timestamp: 30,
        metadata: { workspacePath: "repo" },
      }),
      eventOf("setup.failed", {
        eventId: "e-setup-fail",
        timestamp: 31,
        metadata: { workspacePath: "repo" },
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
    const whole = focusedRowClasses(wholeRows, messages, events, null);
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
        null,
      );
      unitRows.forEach((row, index) => {
        unitByRowId.set(row.rowId, unitResult.classes[index]);
      });
      for (const [turnKey, model] of unitResult.turns) {
        unitTurns.set(turnKey, model);
      }
    }

    const setupRowId = wholeRows.find(
      (row) => row.source.kind === "setup-card",
    )?.rowId;
    expect(wholeByRowId.get(setupRowId ?? "")).toBe("drawn");
    expect(unitByRowId).toEqual(wholeByRowId);
    expect(drawnIdsByTurn(unitTurns)).toEqual(drawnIdsByTurn(whole.turns));
  });

  describe("incomplete or malformed slice runs", () => {
    function twoSliceTurn() {
      const steerMsg = userMessage("m-s", PERSON_SENDER, PLAIN_TEXT_CONTENT);
      const turn = assistantTurn(
        [
          sendToPerson({ blockId: "send-0" }),
          steer({ blockId: "s-1", queueItemId: "q-1", messageId: "m-s" }),
          sendToPerson({ blockId: "send-1" }),
        ],
        "t-slices",
      );
      const messages = [steerMsg, turn];
      const rows = projectTranscriptRows(chat(messages, []));
      return { messages, rows };
    }

    it("classes every slice as full and returns unknown when a chunkIndex repeats", () => {
      const { messages, rows } = twoSliceTurn();
      const firstChunk = rows.find(
        (row) => row.source.kind === "assistant-slice",
      );
      if (
        firstChunk === undefined ||
        firstChunk.source.kind !== "assistant-slice"
      ) {
        throw new Error("expected first assistant slice");
      }
      const targetChunkIndex = firstChunk.source.chunkIndex;
      const duplicatedRows = rows.map((row) =>
        row.source.kind === "assistant-slice" &&
        row.source.chunkIndex !== targetChunkIndex
          ? {
              ...row,
              source: { ...row.source, chunkIndex: targetChunkIndex },
            }
          : row,
      );

      const { classes, turns } = focusedRowClasses(
        duplicatedRows,
        messages,
        [],
        null,
      );
      const sliceClasses = duplicatedRows.flatMap((row, index) =>
        row.source.kind === "assistant-slice" ? [classes[index]] : [],
      );
      expect(sliceClasses).toEqual(["full", "full"]);
      expect(turns.get("t-slices")).toBe("unknown");
    });

    it("keeps the remaining slice's whole-row class when an earlier chunk is omitted", () => {
      const { messages, rows } = twoSliceTurn();
      const wholeById = classesByRowId(rows, messages, []);
      const withoutFirstSlice = rows.filter(
        (row) =>
          !(
            row.source.kind === "assistant-slice" && row.source.chunkIndex === 0
          ),
      );

      const { classes, turns } = focusedRowClasses(
        withoutFirstSlice,
        messages,
        [],
        null,
      );
      const remainingSlice = withoutFirstSlice.find(
        (row) => row.source.kind === "assistant-slice",
      );
      const remainingIndex = withoutFirstSlice.findIndex(
        (row) => row.source.kind === "assistant-slice",
      );
      expect(remainingSlice).toBeDefined();
      expect(classes[remainingIndex]).toBe(
        wholeById.get(remainingSlice?.rowId ?? ""),
      );
      expect(turns.get("t-slices")).not.toBe("unknown");
    });

    it("keeps normal non-full classes for the untouched two-slice turn", () => {
      const { messages, rows } = twoSliceTurn();
      const { classes, turns } = focusedRowClasses(rows, messages, [], null);
      const sliceClasses = rows.flatMap((row, index) =>
        row.source.kind === "assistant-slice" ? [classes[index]] : [],
      );
      expect(sliceClasses).toEqual(["drawn", "drawn"]);
      expect(turns.get("t-slices")).not.toBe("unknown");
    });
  });

  it("tracks turn.started -> turn.completed -> turn.started lifecycle for a codex retry child on a send", () => {
    const baseTurn = assistantTurn(
      [
        sendToPerson({ blockId: "send-1" }),
        errorBlock({
          blockId: "retry-1",
          parentBlockId: "send-1",
          code: RETRY_IN_PROGRESS_ERROR_CODE,
          message: "Reconnecting 1/3",
        }),
      ],
      "t-codex",
    );
    const codexTurn = messageSchema.parse({
      ...baseTurn,
      sender: { ...AGENT_SENDER, harnessId: "codex" },
    });

    const started1 = eventOf("turn.started", {
      eventId: "e-start-1",
      turnId: "t-codex",
      timestamp: 1,
    });
    const completed = eventOf("turn.completed", {
      eventId: "e-done-1",
      turnId: "t-codex",
      timestamp: 2,
    });
    const started2 = eventOf("turn.started", {
      eventId: "e-start-2",
      turnId: "t-codex",
      timestamp: 3,
    });

    const classify = (events: readonly OpenChatEvent[]) => {
      const rows = projectTranscriptRows(chat([codexTurn], events));
      const { classes } = focusedRowClasses(rows, [codexTurn], events, null);
      const index = rows.findIndex(
        (row) => row.source.kind === "assistant-slice",
      );
      return classes[index];
    };

    expect(classify([started1])).toBe("none");
    expect(classify([started1, completed])).toBe("drawn");
    expect(classify([started1, completed, started2])).toBe("none");
  });

  describe("whole-turn validation before classifying any row", () => {
    function homedBaseTurn(events: readonly OpenChatEvent[]) {
      const agentSteer = userMessage(
        "m-agent-steer",
        AGENT_SENDER,
        PLAIN_TEXT_CONTENT,
      );
      const turn = assistantTurn(
        [
          subagent({ blockId: "card" }),
          steer({
            blockId: "s-1",
            queueItemId: "q-1",
            messageId: "m-agent-steer",
          }),
          sendToPerson({ blockId: "send", parentBlockId: "card" }),
        ],
        "t-base",
      );
      const messages = [agentSteer, turn];
      const rows = projectTranscriptRows(chat(messages, events));
      return { agentSteer, turn, messages, rows };
    }

    it("keeps part 0 drawn when part 1's descriptor is omitted from the requested rows", () => {
      const { messages, rows } = homedBaseTurn([]);
      const wholeById = classesByRowId(rows, messages, []);
      const withoutPart1 = rows.filter(
        (row) =>
          !(
            row.source.kind === "assistant-slice" && row.source.chunkIndex === 1
          ),
      );
      const subsetById = classesByRowId(withoutPart1, messages, []);
      expect(subsetById.get("assistant:t-base:part:0")).toBe("drawn");
      expect(subsetById.get("assistant:t-base:part:0")).toBe(
        wholeById.get("assistant:t-base:part:0"),
      );
    });

    it("classes all of T's rows as full when part 1 is given empty blockIds", () => {
      const { messages, rows } = homedBaseTurn([]);
      const emptiedPart1 = rows.map((row) =>
        row.source.kind === "assistant-slice" && row.source.chunkIndex === 1
          ? { ...row, source: { ...row.source, blockIds: [] } }
          : row,
      );
      const { classes, turns } = focusedRowClasses(
        emptiedPart1,
        messages,
        [],
        null,
      );
      expect(classes).toEqual(["full", "full", "full"]);
      expect(turns.get("t-base")).toBe("unknown");
    });

    it("classes all of T's rows as full when blockIds of parts 0 and 1 are swapped", () => {
      const { messages, rows } = homedBaseTurn([]);
      const part0 = rows.find(
        (row) =>
          row.source.kind === "assistant-slice" && row.source.chunkIndex === 0,
      );
      const part1 = rows.find(
        (row) =>
          row.source.kind === "assistant-slice" && row.source.chunkIndex === 1,
      );
      if (
        part0?.source.kind !== "assistant-slice" ||
        part1?.source.kind !== "assistant-slice"
      ) {
        throw new Error("expected two assistant slices");
      }
      const p0Ids = part0.source.blockIds;
      const p1Ids = part1.source.blockIds;
      const swapped = rows.map((row) => {
        if (row.source.kind !== "assistant-slice") return row;
        return {
          ...row,
          source: {
            ...row.source,
            blockIds: row.source.chunkIndex === 0 ? p1Ids : p0Ids,
          },
        };
      });
      const { classes, turns } = focusedRowClasses(swapped, messages, [], null);
      expect(classes).toEqual(["full", "full", "full"]);
      expect(turns.get("t-base")).toBe("unknown");
    });

    it("classes all of T's rows as full when slice sources disagree on decoratingEventIds", () => {
      const done = eventOf("turn.completed", {
        eventId: "e-done",
        turnId: "t-base",
        timestamp: 20,
      });
      const { messages, rows } = homedBaseTurn([done]);
      const disagreeing = rows.map((row) =>
        row.source.kind === "assistant-slice" && row.source.chunkIndex === 0
          ? {
              ...row,
              source: { ...row.source, decoratingEventIds: ["e-missing"] },
            }
          : row,
      );
      const { classes, turns } = focusedRowClasses(
        disagreeing,
        messages,
        [done],
        null,
      );
      expect(classes).toEqual(["full", "full", "full"]);
      expect(turns.get("t-base")).toBe("unknown");
    });

    it("classes all of T's rows as full when a steered messageId resolves to an assistant record", () => {
      const { turn, rows } = homedBaseTurn([]);
      const wrongRole = messageSchema.parse({
        ...assistantTurn([text({ blockId: "other-b" })], "t-other"),
        messageId: "m-agent-steer",
      });
      const { classes, turns } = focusedRowClasses(
        rows,
        [wrongRole, turn],
        [],
        null,
      );
      expect(classes).toEqual(["full", "full", "full"]);
      expect(turns.get("t-base")).toBe("unknown");
    });

    it("classes a steers-only agent turn's steer row as full when its assistant record is missing", () => {
      const agentSteer = userMessage(
        "m-agent-only",
        AGENT_SENDER,
        PLAIN_TEXT_CONTENT,
      );
      const turn = assistantTurn(
        [
          steer({
            blockId: "s-1",
            queueItemId: "q-1",
            messageId: "m-agent-only",
          }),
        ],
        "t-agent-steers-only",
      );
      const rows = projectTranscriptRows(chat([agentSteer, turn], []));
      const { classes, turns } = focusedRowClasses(
        rows,
        [agentSteer],
        [],
        null,
      );
      expect(classes).toEqual(["full"]);
      expect(turns.get("t-agent-steers-only")).toBe("unknown");
    });

    it("classes a turn's rows as full when a record id is supplied twice in messages", () => {
      const { agentSteer, turn, rows } = homedBaseTurn([]);
      const { classes, turns } = focusedRowClasses(
        rows,
        [agentSteer, turn, turn],
        [],
        null,
      );
      expect(classes).toEqual(["full", "full", "full"]);
      expect(turns.get("t-base")).toBe("unknown");
    });

    it("keeps normal classes for full T, a stopped turn with a synthesized boundary row, and a steers-only person turn", () => {
      const { messages, rows } = homedBaseTurn([]);
      const fullT = classesByRowId(rows, messages, []);
      expect(fullT.get("assistant:t-base:part:0")).toBe("drawn");
      expect(fullT.get("m-agent-steer")).toBe("exchange");
      expect(fullT.get("assistant:t-base:part:1")).toBe("none");

      const personSteer = userMessage(
        "m-stop-steer",
        PERSON_SENDER,
        PLAIN_TEXT_CONTENT,
      );
      const stoppedTurn = assistantTurn(
        [
          sendToPerson({ blockId: "send-before-stop" }),
          steer({
            blockId: "s-stop",
            queueItemId: "q-stop",
            messageId: "m-stop-steer",
          }),
        ],
        "t-stopped-steer",
      );
      const stoppedEvent = eventOf("turn.stopped", {
        eventId: "e-stop",
        turnId: "t-stopped-steer",
        timestamp: 20,
      });
      const stoppedRows = projectTranscriptRows(
        chat([personSteer, stoppedTurn], [stoppedEvent]),
      );
      expect(stoppedRows.map((row) => row.rowId)).toEqual([
        "assistant:t-stopped-steer:part:0",
        "m-stop-steer",
        "assistant:t-stopped-steer:part:1",
      ]);
      const stoppedClasses = focusedRowClasses(
        stoppedRows,
        [personSteer, stoppedTurn],
        [stoppedEvent],
        null,
      );
      expect(stoppedClasses.classes).toEqual(["drawn", "drawn", "full"]);

      const onlyPerson = userMessage(
        "m-person-only",
        PERSON_SENDER,
        PLAIN_TEXT_CONTENT,
      );
      const steersOnlyPerson = assistantTurn(
        [
          steer({
            blockId: "s-only",
            queueItemId: "q-only",
            messageId: "m-person-only",
          }),
        ],
        "t-person-steers-only",
      );
      const onlyRows = projectTranscriptRows(
        chat([onlyPerson, steersOnlyPerson], []),
      );
      const onlyResult = focusedRowClasses(
        onlyRows,
        [onlyPerson, steersOnlyPerson],
        [],
        null,
      );
      expect(onlyResult.classes).toEqual(["drawn"]);
      expect(onlyResult.turns.get("t-person-steers-only")).toEqual(new Map());
    });

    it("classes every row as full when an extra assistant record of the same turn key is supplied", () => {
      const { agentSteer, turn, rows } = homedBaseTurn([]);
      const recordB = messageSchema.parse({
        ...assistantTurn([sendToPerson({ blockId: "send-extra" })], "t-base"),
        messageId: "m-t-base-b",
        timestamp: 20,
      });

      const withExtra = focusedRowClasses(
        rows,
        [agentSteer, turn, recordB],
        [],
        null,
      );
      expect(withExtra.classes).toEqual(["full", "full", "full"]);
      expect(withExtra.turns.get("t-base")).toBe("unknown");

      const control = classesByRowId(rows, [agentSteer, turn], []);
      expect(control.get("assistant:t-base:part:0")).toBe("drawn");
    });

    it("classes a turn as full when extra decorating events are supplied that were not in the projected row", () => {
      const baseTurn = assistantTurn(
        [
          sendToPerson({ blockId: "send-r" }),
          errorBlock({
            blockId: "retry-r",
            parentBlockId: "send-r",
            code: RETRY_IN_PROGRESS_ERROR_CODE,
            message: "Reconnecting 1/3",
          }),
        ],
        "t-codex-replay",
      );
      const codexTurn = messageSchema.parse({
        ...baseTurn,
        sender: { ...AGENT_SENDER, harnessId: "codex" },
      });
      const started = eventOf("turn.started", {
        eventId: "e-start-r",
        turnId: "t-codex-replay",
        timestamp: 1,
      });
      const completed = eventOf("turn.completed", {
        eventId: "e-done-r",
        turnId: "t-codex-replay",
        timestamp: 2,
      });

      const rows = projectTranscriptRows(chat([codexTurn], [started]));

      const replayed = focusedRowClasses(
        rows,
        [codexTurn],
        [started, completed],
        null,
      );
      expect(replayed.classes).toEqual(["full"]);
      expect(replayed.turns.get("t-codex-replay")).toBe("unknown");

      const control = focusedRowClasses(rows, [codexTurn], [started], null);
      expect(control.classes).toEqual(["none"]);
    });

    it("classes a notification-anchor row as full when its event is duplicated or not a valid anchor, and drawn when valid", () => {
      const validAnchor = eventOf("send.failed", {
        eventId: "e-anchor-check",
        timestamp: 2,
        message: "delivery failed",
        metadata: { notificationAnchor: true, code: "SEND_FAILED" },
      });
      const nonAnchorSameId = eventOf("send.failed", {
        eventId: "e-anchor-check",
        timestamp: 2,
        message: "delivery failed",
        metadata: { code: "SEND_FAILED" },
      });
      const rows = projectTranscriptRows(chat([], [validAnchor]));
      expect(rows.map((row) => row.source.kind)).toEqual([
        "notification-anchor",
      ]);

      expect(
        focusedRowClasses(rows, [], [validAnchor, validAnchor], null).classes,
      ).toEqual(["full"]);
      expect(
        focusedRowClasses(rows, [], [nonAnchorSameId], null).classes,
      ).toEqual(["full"]);
      expect(focusedRowClasses(rows, [], [validAnchor], null).classes).toEqual([
        "drawn",
      ]);
    });
  });
});

describe("focusedRowClasses exchange rows", () => {
  const agent = (agentId: string): typeof AGENT_SENDER => ({
    ...AGENT_SENDER,
    agentId,
  });
  const sendTo = (
    blockId: string,
    receiverAgentId: string,
    extra: Block,
  ): Block =>
    toolCall({
      blockId,
      toolName: "traycer_send_message",
      agentMessageSend: {
        receiverAgentId,
        message: "note",
        responseId: null,
        expectReply: false,
      },
      ...extra,
    });

  function answersOf(
    messages: readonly OpenMessage[],
    events: readonly OpenChatEvent[],
  ) {
    const rows = projectTranscriptRows(chat(messages, events));
    const { classes, exchangeAgentIds } = focusedRowClasses(
      rows,
      messages,
      events,
      null,
    );
    return new Map(
      rows.map((row, index) => [
        row.rowId,
        { rowClass: classes[index], ids: exchangeAgentIds[index] },
      ]),
    );
  }

  it("names the sender of an agent's message and of Traycer's own", () => {
    const answers = answersOf(
      [
        userMessage("m-agent", agent("bot-2"), PLAIN_TEXT_CONTENT),
        userMessage("m-system", SYSTEM_AGENT_SENDER, PLAIN_TEXT_CONTENT),
        userMessage("m-person", PERSON_SENDER, PLAIN_TEXT_CONTENT),
      ],
      [],
    );

    expect(answers.get("m-agent")).toEqual({
      rowClass: "exchange",
      ids: ["bot-2"],
    });
    expect(answers.get("m-system")).toEqual({
      rowClass: "exchange",
      ids: ["traycer:system"],
    });
    expect(answers.get("m-person")).toEqual({ rowClass: "drawn", ids: null });
  });

  it("keeps a new bot's greeting instruction whole", () => {
    const greeting = userMessage(
      botGreetingMessageId("chat-1"),
      SYSTEM_AGENT_SENDER,
      PLAIN_TEXT_CONTENT,
    );

    expect(
      answersOf([greeting], []).get(botGreetingMessageId("chat-1"))?.rowClass,
    ).toBe("full");
  });

  it("names each receiver of a slice's sends once, in order, by the receipt's id", () => {
    const turn = assistantTurn(
      [
        sendTo("send-1", "bot-b", {}),
        sendTo("send-2", "bot-a", {}),
        sendTo("send-3", "bot-b", {}),
        sendTo("send-4", "bot", {
          agentMessageReceipt: {
            receiverAgentId: "bot-full-id",
            messageId: "received-4",
          },
        }),
      ],
      "t-sends",
    );

    expect(answersOf([turn], []).get("assistant:t-sends")).toEqual({
      rowClass: "exchange",
      ids: ["bot-b", "bot-a", "bot-full-id"],
    });
  });

  it.each([
    ["a refused send", { status: "errored", error: "refused" }, "exchange"],
    [
      "a delivery that expired",
      {
        status: "streaming",
        agentMessageDelivery: {
          targetHostId: "host-2",
          eventId: "event-1",
          state: "expired",
        },
      },
      "exchange",
    ],
    ["a send still going out", { status: "streaming" }, "none"],
  ])("classes %s", (_name, extra, expected) => {
    const turn = assistantTurn([sendTo("send-1", "bot-2", extra)], "t-one");

    expect(answersOf([turn], []).get("assistant:t-one")?.rowClass).toBe(
      expected,
    );
  });

  it("names the agents of a row drawn beside a reaction mark", () => {
    const turn = assistantTurn(
      [
        toolCall({
          blockId: "react",
          toolName: "traycer_react",
          personReaction: REACTION_STAMP,
        }),
        sendTo("send-1", "bot-2", {}),
      ],
      "t-mark",
    );

    expect(answersOf([turn], []).get("assistant:t-mark")).toEqual({
      rowClass: "decoration",
      ids: ["bot-2"],
    });
  });

  it("keeps every row before the cut whole and unchecked, and classes the row at the cut as usual", () => {
    const before = userMessageWith("m-old", PERSON_SENDER, PLAIN_TEXT_CONTENT, {
      timestamp: 10,
    });
    const oldTurn = assistantTurnWith(
      [sendToPerson({ blockId: "old-send" }), sendTo("old-bot", "bot-2", {})],
      "t-old",
      { startedAt: 20, timestamp: 30 },
    );
    const atCut = userMessageWith("m-cut", PERSON_SENDER, PLAIN_TEXT_CONTENT, {
      timestamp: 100,
    });
    const messages = [before, oldTurn, atCut];
    const rows = projectTranscriptRows(chat(messages, []));
    const { classes, turns, checked, exchangeAgentIds } = focusedRowClasses(
      rows,
      messages,
      [],
      100,
    );

    expect(rows.map((row) => row.rowId)).toEqual([
      "m-old",
      "assistant:t-old",
      "m-cut",
    ]);
    expect(classes).toEqual(["full", "full", "drawn"]);
    expect(exchangeAgentIds).toEqual([null, null, null]);
    expect(turns.get("t-old")).toBe("unknown");
    expect(checked.get("t-old")).toBe("unknown");
  });
});

describe("focusedRowClasses imported chat marker", () => {
  it("keeps the marker whole", () => {
    const events = [
      eventOf("chat.imported", {
        eventId: "e-imported",
        metadata: {
          sourceProvider: "claude",
          nativeSessionId: "session-1",
          importedAt: 5,
          sourceCwd: "/work",
        },
      }),
    ];
    const rows = projectTranscriptRows(chat([], events));

    expect(rows.map((row) => row.source.kind)).toEqual([
      "imported-chat-marker",
    ]);
    expect(focusedRowClasses(rows, [], events, null).classes).toEqual(["full"]);
  });
});
