import { beforeEach, describe, expect, it } from "vitest";
import { RETRY_IN_PROGRESS_ERROR_CODE } from "@traycer/protocol/host/agent/gui/retry-feedback";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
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
    expect(byId.get("m-steer-agent")).toBe("none");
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
    const { classes, turns } = focusedRowClasses(rows, [personSteer, turn], []);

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
      );
      const sliceClasses = duplicatedRows.flatMap((row, index) =>
        row.source.kind === "assistant-slice" ? [classes[index]] : [],
      );
      expect(sliceClasses).toEqual(["full", "full"]);
      expect(turns.get("t-slices")).toBe("unknown");
    });

    it("classes the remaining slice as full when an earlier chunk is skipped", () => {
      const { messages, rows } = twoSliceTurn();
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
      );
      const sliceClasses = withoutFirstSlice.flatMap((row, index) =>
        row.source.kind === "assistant-slice" ? [classes[index]] : [],
      );
      expect(sliceClasses).toEqual(["full"]);
      expect(turns.get("t-slices")).toBe("unknown");
    });

    it("keeps normal non-full classes for the untouched two-slice turn", () => {
      const { messages, rows } = twoSliceTurn();
      const { classes, turns } = focusedRowClasses(rows, messages, []);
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
      const { classes } = focusedRowClasses(rows, [codexTurn], events);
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

    it("classes every remaining row of T as full when part 1's descriptor is dropped", () => {
      const { messages, rows } = homedBaseTurn([]);
      const withoutPart1 = rows.filter(
        (row) =>
          !(
            row.source.kind === "assistant-slice" && row.source.chunkIndex === 1
          ),
      );
      const { classes, turns } = focusedRowClasses(withoutPart1, messages, []);
      expect(classes).toEqual(["full", "full"]);
      expect(turns.get("t-base")).toBe("unknown");
    });

    it("classes all of T's rows as full when part 1 is given empty blockIds", () => {
      const { messages, rows } = homedBaseTurn([]);
      const emptiedPart1 = rows.map((row) =>
        row.source.kind === "assistant-slice" && row.source.chunkIndex === 1
          ? { ...row, source: { ...row.source, blockIds: [] } }
          : row,
      );
      const { classes, turns } = focusedRowClasses(emptiedPart1, messages, []);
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
      const { classes, turns } = focusedRowClasses(swapped, messages, []);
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
      const { classes, turns } = focusedRowClasses(disagreeing, messages, [
        done,
      ]);
      expect(classes).toEqual(["full", "full", "full"]);
      expect(turns.get("t-base")).toBe("unknown");
    });

    it("classes all of T's rows as full when a steered messageId resolves to an assistant record", () => {
      const { turn, rows } = homedBaseTurn([]);
      const wrongRole = messageSchema.parse({
        ...assistantTurn([text({ blockId: "other-b" })], "t-other"),
        messageId: "m-agent-steer",
      });
      const { classes, turns } = focusedRowClasses(rows, [wrongRole, turn], []);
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
      const { classes, turns } = focusedRowClasses(rows, [agentSteer], []);
      expect(classes).toEqual(["full"]);
      expect(turns.get("t-agent-steers-only")).toBe("unknown");
    });

    it("classes a turn's rows as full when a record id is supplied twice in messages", () => {
      const { agentSteer, turn, rows } = homedBaseTurn([]);
      const { classes, turns } = focusedRowClasses(
        rows,
        [agentSteer, turn, turn],
        [],
      );
      expect(classes).toEqual(["full", "full", "full"]);
      expect(turns.get("t-base")).toBe("unknown");
    });

    it("keeps normal classes for full T, a stopped turn with a synthesized boundary row, and a steers-only person turn", () => {
      const { messages, rows } = homedBaseTurn([]);
      const fullT = classesByRowId(rows, messages, []);
      expect(fullT.get("assistant:t-base:part:0")).toBe("drawn");
      expect(fullT.get("m-agent-steer")).toBe("none");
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
      );
      expect(stoppedClasses.classes).toEqual(["drawn", "drawn", "none"]);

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
      );
      expect(onlyResult.classes).toEqual(["drawn"]);
      expect(onlyResult.turns.get("t-person-steers-only")).toEqual(new Map());
    });
  });
});
