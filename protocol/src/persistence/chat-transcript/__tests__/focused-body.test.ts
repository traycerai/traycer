import { beforeEach, describe, expect, it } from "vitest";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/roles";
import {
  focusedTurnBody,
  type FocusedTurnBody,
} from "@traycer/protocol/persistence/chat-transcript/focused-body";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { personRecordCopy } from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import { richTextCopy } from "@traycer/protocol/persistence/chat-transcript/focused-rich-text";
import type { FocusedTurnSlice } from "@traycer/protocol/persistence/chat-transcript/focused-turn";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type {
  OpenChatEvent,
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  artifactOperation,
  assistantTurnWith,
  blockBase,
  chat,
  commandBlock,
  eventOf,
  PERSON_SENDER,
  resetBlockSeq,
  sendToPerson,
  steer,
  subagent,
  SYSTEM_AGENT_SENDER,
  text,
  toolCall,
  userMessageWith,
} from "./support/focused-records";

const PLAIN_DOC = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

function buildTurnBody(
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
  turnKey: string,
): FocusedTurnBody {
  const body = buildTurnBodyOrNull(messages, events, turnKey);
  if (body === null) throw new Error("expected a body");
  return body;
}

function buildTurnBodyOrNull(
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
  turnKey: string,
): FocusedTurnBody | null {
  const rows = projectTranscriptRows(chat(messages, events));
  const { turns } = focusedRowClasses(rows, messages, events);
  const models = turns.get(turnKey);
  if (models === "unknown") {
    throw new Error(`turn ${turnKey} classified as unknown`);
  }
  const slices: FocusedTurnSlice[] = rows.flatMap((row) =>
    row.source.kind === "assistant-slice" && row.source.turnKey === turnKey
      ? [
          {
            chunkIndex: row.source.chunkIndex,
            split: row.source.split,
            blockIds: row.source.blockIds,
          },
        ]
      : [],
  );
  const records = messages.filter(
    (
      message,
    ): message is Extract<OpenMessage, { readonly role: "assistant" }> =>
      message.role === "assistant",
  );
  const steeredUsers = new Map(
    messages
      .filter(
        (message): message is Extract<OpenMessage, { readonly role: "user" }> =>
          message.role === "user",
      )
      .map((message) => [message.messageId, message] as const),
  );
  return focusedTurnBody({
    turnKey,
    slices,
    records,
    steeredUsers,
    events,
    models: models ?? new Map(),
  });
}

function assistantBlocksOf(body: FocusedTurnBody): readonly OpenContentBlock[] {
  return body.records.flatMap((record) =>
    record.role === "assistant" ? record.blocks : [],
  );
}

beforeEach(() => {
  resetBlockSeq();
});

describe("focusedTurnBody", () => {
  it("keeps a steered request answer record with neutral content and preserves the steer row", () => {
    const answerRecord = userMessageWith(
      "request-answer:q1",
      SYSTEM_AGENT_SENDER,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "PRIVATE-SYSTEM-INSTRUCTION" }],
          },
        ],
      },
      {},
    );
    const turn = assistantTurnWith(
      [
        sendToPerson({ blockId: "send-1" }),
        steer({
          blockId: "steer-1",
          queueItemId: "q-1",
          messageId: "request-answer:q1",
          sender: SYSTEM_AGENT_SENDER,
        }),
        sendToPerson({ blockId: "send-2" }),
      ],
      "t-1",
      {},
    );

    const body = buildTurnBody([answerRecord, turn], [], "t-1");
    const userCopy = body.records.find(
      (record) =>
        record.role === "user" && record.messageId === "request-answer:q1",
    );
    expect(userCopy).toBeDefined();
    expect(JSON.stringify(body.records)).not.toContain(
      "PRIVATE-SYSTEM-INSTRUCTION",
    );
    if (userCopy !== undefined && userCopy.role === "user") {
      expect(userCopy.message).toEqual({
        kind: "agent",
        content: { type: "doc" },
        fromAgentId: "traycer:system",
        senderTitle: null,
        senderHarnessId: null,
        reply: { expectsReply: false },
      });
    }

    const projectedFromBody = projectTranscriptRows(
      chat(body.records, body.events),
    );
    expect(projectedFromBody.map((row) => row.rowId)).toContain(
      "request-answer:q1",
    );
  });

  it("orders slice partIds with HTML/canvas artifact cards placed by timestamp", () => {
    const turn = assistantTurnWith(
      [
        sendToPerson({ blockId: "send-early", timestamp: 10, startedAt: 10 }),
        sendToPerson({ blockId: "send-late", timestamp: 30, startedAt: 30 }),
        artifactOperation({
          blockId: "art-html",
          kind: "html",
          operation: "create",
          timestamp: 15,
        }),
      ],
      "t-art",
      {},
    );

    const body = buildTurnBody([turn], [], "t-art");
    expect(body.slices.get(0)?.partIds).toEqual([
      "send-early",
      "art-html",
      "send-late",
    ]);
  });

  it("keeps slice versions stable under private progress and moving timestamps while the turn runs", () => {
    const before = assistantTurnWith(
      [
        subagent({
          blockId: "sub-1",
          progressUpdates: ["step 1"],
          timestamp: 10,
        }),
        text({ blockId: "hidden-prose", text: "draft 1", timestamp: 12 }),
        sendToPerson({ blockId: "send-1", timestamp: 15 }),
      ],
      "t-run",
      { startedAt: 5, timestamp: 20 },
    );
    const after = assistantTurnWith(
      [
        subagent({
          blockId: "sub-1",
          progressUpdates: ["step 1", "step 2", "step 3"],
          timestamp: 99,
        }),
        text({
          blockId: "hidden-prose",
          text: "draft 1 with more private words",
          timestamp: 100,
        }),
        sendToPerson({ blockId: "send-1", timestamp: 15 }),
      ],
      "t-run",
      {
        startedAt: 5,
        timestamp: 200,
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      },
    );

    const bodyBefore = buildTurnBody([before], [], "t-run");
    const bodyAfter = buildTurnBody([after], [], "t-run");
    expect(bodyAfter.slices.get(0)?.version).toBe(
      bodyBefore.slices.get(0)?.version,
    );
  });

  it("filters person steers via richTextCopy, and strips agent steer senders/content", () => {
    const personDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { draft: "PRIVATE-D" },
          content: [{ type: "text", text: "steer text" }],
        },
      ],
    };
    const personRecord = userMessageWith(
      "m-p-steer",
      PERSON_SENDER,
      personDoc,
      {},
    );
    const agentSender = {
      type: "agent",
      harnessId: "codex",
      agentId: "worker-7",
      displayName: "PRIVATE-N",
      reply: { expectsReply: true, responseId: "PRIVATE-R" },
      inReplyTo: "PRIVATE-IN",
    };
    const agentSteerRecord = userMessageWith(
      "m-agent-steer",
      agentSender,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "PRIVATE-AGENT-MSG" }],
          },
        ],
      },
      {},
    );
    const turn = assistantTurnWith(
      [
        sendToPerson({ blockId: "send-1" }),
        steer({
          blockId: "steer-person",
          queueItemId: "q-p",
          messageId: "m-p-steer",
          sender: PERSON_SENDER,
          content: personDoc,
        }),
        steer({
          blockId: "steer-agent",
          queueItemId: "q-a",
          messageId: "m-agent-steer",
          sender: agentSender,
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "PRIVATE-STEER-TEXT" }],
              },
            ],
          },
        }),
        sendToPerson({ blockId: "send-2" }),
      ],
      "t-steers",
      {},
    );

    const body = buildTurnBody(
      [personRecord, agentSteerRecord, turn],
      [],
      "t-steers",
    );
    const blocks = assistantBlocksOf(body);
    const personSteerCopy = blocks.find(
      (block) => block.blockId === "steer-person",
    );
    const agentSteerCopy = blocks.find(
      (block) => block.blockId === "steer-agent",
    );
    if (
      personSteerCopy === undefined ||
      personSteerCopy.type !== "steer" ||
      agentSteerCopy === undefined ||
      agentSteerCopy.type !== "steer"
    ) {
      throw new Error("expected copied steer blocks");
    }

    expect(personSteerCopy.content).toEqual(richTextCopy(personDoc));
    expect(agentSteerCopy.sender).toEqual({
      type: "agent",
      harnessId: "traycer",
      agentId: "worker-7",
      displayName: null,
      reply: { expectsReply: false },
      inReplyTo: null,
    });
    expect(agentSteerCopy.content).toEqual({ type: "doc" });

    const json = JSON.stringify(body.records);
    for (const marker of [
      "PRIVATE-D",
      "PRIVATE-N",
      "PRIVATE-R",
      "PRIVATE-IN",
      "PRIVATE-STEER-TEXT",
      "PRIVATE-AGENT-MSG",
    ]) {
      expect(json).not.toContain(marker);
    }
  });

  describe("steered records by sender", () => {
    function steeredBody(
      messageId: string,
      sender: unknown,
      text: string,
    ): {
      readonly body: FocusedTurnBody;
      readonly original: Extract<OpenMessage, { readonly role: "user" }>;
    } {
      const content = {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      };
      const original = userMessageWith(messageId, sender, content, {});
      const turn = assistantTurnWith(
        [
          sendToPerson({ blockId: "send-1" }),
          steer({
            blockId: "steer-1",
            queueItemId: "q-1",
            messageId,
            sender,
          }),
          sendToPerson({ blockId: "send-2" }),
        ],
        "t-1",
        {},
      );
      return { body: buildTurnBody([original, turn], [], "t-1"), original };
    }

    it("leaves out a steered record sent by another agent", () => {
      const { body } = steeredBody(
        "msg-a1",
        { ...SYSTEM_AGENT_SENDER, agentId: "agent-1" },
        "PRIVATE-AGENT",
      );
      expect(
        body.records.some(
          (record) => record.role === "user" && record.messageId === "msg-a1",
        ),
      ).toBe(false);
      expect(JSON.stringify(body.records)).not.toContain("PRIVATE-AGENT");
    });

    it("keeps a steered system request answer as an identity-only copy", () => {
      const { body, original } = steeredBody(
        "request-answer:r1",
        { ...SYSTEM_AGENT_SENDER, agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID },
        "PRIVATE-INSTR",
      );
      const expected = personRecordCopy(original);
      if (expected === null) {
        throw new Error("expected a copy of the system request answer");
      }
      expect(
        body.records.find(
          (record) =>
            record.role === "user" && record.messageId === "request-answer:r1",
        ),
      ).toEqual(expected);
      expect(JSON.stringify(body.records)).not.toContain("PRIVATE-INSTR");
    });

    it("keeps the content of a steered person record whose id looks like a request answer", () => {
      const { body } = steeredBody("request-answer:p1", PERSON_SENDER, "mine");
      const copy = body.records.find(
        (record) =>
          record.role === "user" && record.messageId === "request-answer:p1",
      );
      expect(copy).toBeDefined();
      expect(JSON.stringify(copy)).toContain("mine");
    });
  });

  it("keeps leading autonomous_resume metadata while stripping its triggers and extra stored keys", () => {
    const parsedTurn = assistantTurnWith(
      [
        blockBase("autonomous_resume", {
          blockId: "res-1",
          parentBlockId: null,
          timestamp: 12,
          deliveryPlacement: "turn_start",
          triggers: [
            {
              kind: "wakeup",
              title: "PRIVATE-TRIG",
              status: "completed",
              summary: "PRIVATE-TRIG-SUMMARY",
            },
          ],
        }),
        sendToPerson({ blockId: "send-after-resume", timestamp: 20 }),
      ],
      "t-resume",
      {},
    );
    const [baseResume, sendBlock] = parsedTurn.blocks;
    if (baseResume === undefined || sendBlock === undefined) {
      throw new Error("expected resume and send blocks in fixture");
    }
    const resumeWithExtras = {
      ...baseResume,
      wakeTriggers: [{ note: "PRIVATE-WAKE" }],
      extra: "PRIVATE-EXTRA",
    };
    const turn: OpenMessage = {
      ...parsedTurn,
      blocks: [resumeWithExtras, sendBlock],
    };

    const body = buildTurnBody([turn], [], "t-resume");
    const resumeCopy = assistantBlocksOf(body).find(
      (block) => block.blockId === "res-1",
    );
    if (resumeCopy === undefined || resumeCopy.type !== "autonomous_resume") {
      throw new Error("expected autonomous_resume block in body");
    }
    expect(resumeCopy.blockId).toBe("res-1");
    expect(resumeCopy.timestamp).toBe(12);
    expect(resumeCopy.deliveryPlacement).toBe("turn_start");
    expect(resumeCopy.triggers).toEqual([]);
    expect(Object.keys(resumeCopy).sort()).toEqual([
      "blockId",
      "deliveryPlacement",
      "parentBlockId",
      "status",
      "timestamp",
      "triggers",
      "type",
    ]);
    const json = JSON.stringify(body.records);
    expect(json).not.toContain("PRIVATE-TRIG");
    expect(json).not.toContain("PRIVATE-TRIG-SUMMARY");
    expect(json).not.toContain("PRIVATE-WAKE");
    expect(json).not.toContain("PRIVATE-EXTRA");
  });

  it("builds a body for a steer-only turn with no drawn slices", () => {
    const personSteer = userMessageWith(
      "m-steer-1",
      PERSON_SENDER,
      PLAIN_DOC,
      {},
    );
    const turn = assistantTurnWith(
      [
        steer({
          blockId: "s-1",
          queueItemId: "q-1",
          messageId: "m-steer-1",
          sender: PERSON_SENDER,
          content: PLAIN_DOC,
        }),
      ],
      "t-steer-only",
      {},
    );

    const body = buildTurnBody([personSteer, turn], [], "t-steer-only");
    expect(body.slices.size).toBe(0);
    expect(assistantBlocksOf(body).map((block) => block.blockId)).toEqual([
      "s-1",
    ]);
    expect(
      body.records.some(
        (record) => record.role === "user" && record.messageId === "m-steer-1",
      ),
    ).toBe(true);
  });

  it("replaces card ancestors with constant-named stubs (subagent and card)", () => {
    const turn = assistantTurnWith(
      [
        subagent({
          blockId: "sub-anc",
          name: "PRIVATE-SUBAGENT-NAME",
          task: "PRIVATE-TASK",
        }),
        sendToPerson({ blockId: "send-sub", parentBlockId: "sub-anc" }),
        toolCall({
          blockId: "tool-anc",
          toolName: "PRIVATE-TOOL-NAME",
        }),
        sendToPerson({ blockId: "send-tool", parentBlockId: "tool-anc" }),
      ],
      "t-stubs",
      {},
    );

    const body = buildTurnBody([turn], [], "t-stubs");
    const blocks = assistantBlocksOf(body);
    const subStub = blocks.find((block) => block.blockId === "sub-anc");
    const toolStub = blocks.find((block) => block.blockId === "tool-anc");

    expect(subStub?.type).toBe("subagent");
    if (subStub?.type === "subagent") {
      expect(subStub.name).toBe("subagent");
    }
    expect(toolStub?.type).toBe("tool_call");
    if (toolStub?.type === "tool_call") {
      expect(toolStub.toolName).toBe("card");
    }
    const json = JSON.stringify(body.records);
    expect(json).not.toContain("PRIVATE-SUBAGENT-NAME");
    expect(json).not.toContain("PRIVATE-TASK");
    expect(json).not.toContain("PRIVATE-TOOL-NAME");
  });

  it("preserves block type on PR stand-ins (tool_call stays tool_call, command stays command)", () => {
    const turn = assistantTurnWith(
      [
        toolCall({
          blockId: "pr-tool",
          toolName: "mcp__github__create_pull_request",
          inputDetail: {
            kind: "fields",
            entries: [
              { key: "owner", label: "Owner", value: "Owner" },
              { key: "repo", label: "Repo", value: "Repo" },
            ],
          },
        }),
        commandBlock({
          blockId: "pr-cmd",
          command: "gh pr create --repo Owner/Repo --title secret",
          cwd: "private/dir",
        }),
      ],
      "t-pr",
      {},
    );

    const body = buildTurnBody([turn], [], "t-pr");
    const blocks = assistantBlocksOf(body);
    const toolStandIn = blocks.find((block) => block.blockId === "pr-tool");
    const cmdStandIn = blocks.find((block) => block.blockId === "pr-cmd");

    expect(toolStandIn?.type).toBe("tool_call");
    if (toolStandIn?.type === "tool_call") {
      expect(toolStandIn.toolName).toBe("create_pull_request");
    }
    expect(cmdStandIn?.type).toBe("command");
    if (cmdStandIn?.type === "command") {
      expect(cmdStandIn.command).toBe("gh pr create --repo owner/repo");
      expect(cmdStandIn.cwd).toBeNull();
    }
  });
});

describe("focusedTurnBody envelope copies", () => {
  function timestampOf(body: FocusedTurnBody): number {
    const record = body.records.find((r) => r.role === "assistant");
    if (record === undefined) throw new Error("expected an assistant record");
    return record.timestamp;
  }

  it("stamps a running turn's record with its start and a finished turn's with its own time", () => {
    const record = assistantTurnWith(
      [sendToPerson({ blockId: "send-1" })],
      "t-7",
      { startedAt: 1000, timestamp: 1800 },
    );
    expect(timestampOf(buildTurnBody([record], [], "t-7"))).toBe(1000);
    const completed = eventOf("turn.completed", {
      eventId: "e-done",
      turnId: "t-7",
      timestamp: 2000,
    });
    expect(timestampOf(buildTurnBody([record], [completed], "t-7"))).toBe(1800);
  });

  it("keeps its own timestamp on a running record with no turn id", () => {
    const record = assistantTurnWith(
      [sendToPerson({ blockId: "send-1" })],
      "t-null",
      { turnId: null, startedAt: 1000, timestamp: 1800 },
    );
    const body = buildTurnBody([record], [], "t-null");
    expect(timestampOf(body)).toBe(1800);
  });

  it("keeps the records and slice versions equal while a turn runs and only its timestamp moves", () => {
    const at = (timestamp: number) =>
      buildTurnBody(
        [
          assistantTurnWith([sendToPerson({ blockId: "send-1" })], "t-7", {
            startedAt: 1000,
            timestamp,
          }),
        ],
        [],
        "t-7",
      );
    const early = at(1800);
    const late = at(2400);
    expect(JSON.stringify(late.records)).toBe(JSON.stringify(early.records));
    expect(late.slices.get(0)?.version).toBe(early.slices.get(0)?.version);
  });
});
