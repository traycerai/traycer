import { beforeEach, describe, expect, it } from "vitest";
import { profileLabelFromSnapshot } from "@traycer/protocol/host/agent/gui/profile-label";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import {
  focusedTurnBody,
  type FocusedTurnBody,
  type FocusedTurnDeclineReason,
  type FocusedTurnInput,
} from "@traycer/protocol/persistence/chat-transcript/focused-body";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { personRecordCopy } from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import {
  isTextLeftOut,
  richTextCopy,
} from "@traycer/protocol/persistence/chat-transcript/focused-rich-text";
import type { FocusedTurnSlice } from "@traycer/protocol/persistence/chat-transcript/focused-turn";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type {
  OpenChatEvent,
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  approval,
  ARTIFACT_STAMP,
  artifactOperation,
  assistantTurnWith,
  blockBase,
  chat,
  commandBlock,
  errorBlock,
  eventOf,
  fileChange,
  interview,
  INPUT_REQUEST_STAMP,
  PERMISSION_REQUEST_STAMP,
  PERSON_SENDER,
  REACTION_STAMP,
  reasoning,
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

function turnInputOf(
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
  turnKey: string,
  live: boolean,
): FocusedTurnInput {
  const rows = projectTranscriptRows(chat(messages, events));
  const { turns } = focusedRowClasses(rows, messages, events, null);
  const models = turns.get(turnKey);
  if (models === undefined || models === "unknown") {
    throw new Error(`turn ${turnKey} has no slice models`);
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
  return {
    turnKey,
    slices,
    records,
    steeredUsers,
    events,
    models,
    live,
    outside: false,
  };
}

function declinedOf(
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
  turnKey: string,
  live: boolean,
): FocusedTurnDeclineReason {
  const result = focusedTurnBody(turnInputOf(messages, events, turnKey, live));
  if (!("declined" in result)) throw new Error("expected a declined turn");
  return result.declined;
}

function bodyOf(input: FocusedTurnInput): FocusedTurnBody {
  const result = focusedTurnBody(input);
  if ("declined" in result) {
    throw new Error(`expected a body, declined: ${result.declined}`);
  }
  return result;
}

function buildTurnBody(
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
  turnKey: string,
  live: boolean,
): FocusedTurnBody {
  return bodyOf(turnInputOf(messages, events, turnKey, live));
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
  it.each([true, false])(
    "keeps only the browser reference and a generic label in a card-only slice (live %s)",
    (live) => {
      const reference = {
        hostId: "studio",
        sessionId: "trail",
        profile: "primary",
        tabId: "search",
        title: "Saved page",
      };
      function slice(tabId: string) {
        const turn = assistantTurnWith(
          [
            text({
              blockId: "card",
              timestamp: 32,
              text: "PRIVATE PROSE",
              browserSession: { ...reference, tabId },
            }),
          ],
          "t-card",
          {},
        );
        return buildTurnBody([turn], [], "t-card", live);
      }
      const body = slice("search");
      expect(body.slices.get(0)?.partIds).toEqual(["card"]);
      expect(assistantBlocksOf(body)).toMatchObject([
        {
          blockId: "card",
          timestamp: 32,
          type: "text",
          text: "Browser · Primary",
          browserSession: reference,
        },
      ]);
      expect(slice("map").slices.get(0)?.version).not.toBe(
        body.slices.get(0)?.version,
      );
    },
  );

  it("keeps the final browser reference and the preceding words on an outside turn", () => {
    const browserSession = {
      hostId: "studio",
      sessionId: "trail",
      tabId: "map",
      profile: "primary",
    };
    const turn = assistantTurnWith(
      [
        text({ blockId: "words", text: "Answer" }),
        text({ blockId: "card", text: "Browser · Primary", browserSession }),
      ],
      "t-outside",
      {},
    );
    const body = bodyOf({
      ...turnInputOf([turn], [], "t-outside", false),
      outside: true,
    });
    expect(assistantBlocksOf(body)).toMatchObject([
      { blockId: "words", text: "Answer" },
      { blockId: "card", browserSession },
    ]);
  });

  it("keeps a browser alongside a reply without revealing private text", () => {
    const browserSession = {
      hostId: "studio",
      sessionId: "trail",
      profile: "isolated",
      tabId: "map",
    };
    const turn = assistantTurnWith(
      [
        text({ blockId: "hidden", text: "private draft" }),
        text({ blockId: "card", text: "private words", browserSession }),
        sendToPerson({ blockId: "sent" }),
      ],
      "t-card",
      {},
    );
    const body = buildTurnBody([turn], [], "t-card", false);
    expect(body.slices.get(0)?.partIds).toEqual(["card", "sent"]);
    expect(assistantBlocksOf(body)).toContainEqual(
      expect.objectContaining({ text: "Browser · Isolated", browserSession }),
    );
    expect(JSON.stringify(body.records)).not.toContain("private");
  });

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

    const body = buildTurnBody([answerRecord, turn], [], "t-1", false);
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

    const body = buildTurnBody([turn], [], "t-art", false);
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

    const bodyBefore = buildTurnBody([before], [], "t-run", true);
    const bodyAfter = buildTurnBody([after], [], "t-run", true);
    expect(bodyAfter.slices.get(0)?.version).toBe(
      bodyBefore.slices.get(0)?.version,
    );
  });

  it("keeps a person steer's content whole, and marks an agent steer's text left out", () => {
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
                content: [{ type: "text", text: "agent words" }],
              },
            ],
          },
        }),
        sendToPerson({ blockId: "send-2" }),
      ],
      "t-steers",
      {},
    );

    const body = buildTurnBody([personRecord, turn], [], "t-steers", false);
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

    expect(personSteerCopy.content).toEqual(personDoc);
    expect(agentSteerCopy.sender).toEqual({
      type: "agent",
      harnessId: "traycer",
      agentId: "worker-7",
      displayName: null,
      reply: { expectsReply: false },
      inReplyTo: null,
    });
    // No record holds this steer: the row is drawn from the block.
    expect(isTextLeftOut(agentSteerCopy.content)).toBe(true);

    const json = JSON.stringify(body.records);
    for (const marker of [
      "agent words",
      "PRIVATE-N",
      "PRIVATE-R",
      "PRIVATE-IN",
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
      readonly messages: readonly OpenMessage[];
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
      return { messages: [original, turn], original };
    }

    const otherAgent = {
      ...SYSTEM_AGENT_SENDER,
      agentId: "agent-1",
      displayName: "PRIVATE-NAME",
      reply: { expectsReply: true, responseId: "PRIVATE-REPLY" },
    };

    it("copies another agent's steered message by who sent it, its text marked left out", () => {
      const { messages } = steeredBody("msg-a1", otherAgent, "agent words");
      const body = buildTurnBody(messages, [], "t-1", false);
      const copy = body.records.find((record) => record.messageId === "msg-a1");

      if (copy?.role !== "user") throw new Error("expected the record");
      expect(isTextLeftOut(copy.message.content)).toBe(true);
      const json = JSON.stringify(body.records);
      expect(json).toContain("agent-1");
      expect(json).not.toContain("agent words");
      expect(json).not.toContain("PRIVATE-");
    });

    it("sends another agent's steered message under a request-answer id whole", () => {
      const { messages, original } = steeredBody(
        "request-answer:qa",
        otherAgent,
        "agent words",
      );
      const body = buildTurnBody(messages, [], "t-1", false);

      expect(
        body.records.find((record) => record.messageId === "request-answer:qa"),
      ).toEqual(original);
    });

    it("keeps a steered system request answer as an identity-only copy", () => {
      const { messages, original } = steeredBody(
        "request-answer:r1",
        { ...SYSTEM_AGENT_SENDER, agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID },
        "PRIVATE-INSTR",
      );
      const body = buildTurnBody(messages, [], "t-1", false);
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
      const { messages } = steeredBody(
        "request-answer:p1",
        PERSON_SENDER,
        "mine",
      );
      const body = buildTurnBody(messages, [], "t-1", false);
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

    const body = buildTurnBody([turn], [], "t-resume", false);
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

    const body = buildTurnBody([personSteer, turn], [], "t-steer-only", false);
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

    const body = buildTurnBody([turn], [], "t-stubs", false);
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

  it("reduces PR creation tools and commands to an empty run without display parts", () => {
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

    const body = buildTurnBody([turn], [], "t-pr", false);
    expect(body.slices.get(0)?.partIds).toEqual([]);
    expect(assistantBlocksOf(body)).toMatchObject([{ type: "text", text: "" }]);
  });
});

describe("focusedTurnBody envelope copies", () => {
  it("moves slice version on settled cost changes only when the turn draws a person bubble", () => {
    const completed = eventOf("turn.completed", {
      eventId: "e-done",
      turnId: "t-done",
      timestamp: 50,
    });
    const turnA = assistantTurnWith(
      [sendToPerson({ blockId: "send-1" })],
      "t-done",
      {
        usage: {
          inputTokens: 10,
          outputTokens: 5,
          totalTokens: 15,
          costUsd: 0.1,
        },
      },
    );
    const turnB = assistantTurnWith(
      [sendToPerson({ blockId: "send-1" })],
      "t-done",
      {
        usage: {
          inputTokens: 100,
          outputTokens: 50,
          totalTokens: 150,
          costUsd: 0.2,
        },
      },
    );

    const bodyA = buildTurnBody([turnA], [completed], "t-done", false);
    const bodyB = buildTurnBody([turnB], [completed], "t-done", false);
    expect(bodyB.slices.get(0)?.version).not.toBe(bodyA.slices.get(0)?.version);

    const completedNoBubble = eventOf("turn.completed", {
      eventId: "e-done-nb",
      turnId: "t-no-bubble",
      timestamp: 50,
    });
    const noBubbleA = assistantTurnWith(
      [
        artifactOperation({
          blockId: "art-1",
          kind: "html",
          operation: "create",
          timestamp: 10,
        }),
      ],
      "t-no-bubble",
      {
        usage: {
          inputTokens: 10,
          outputTokens: 5,
          totalTokens: 15,
          costUsd: 0.1,
        },
      },
    );
    const noBubbleB = assistantTurnWith(
      [
        artifactOperation({
          blockId: "art-1",
          kind: "html",
          operation: "create",
          timestamp: 10,
        }),
      ],
      "t-no-bubble",
      {
        usage: {
          inputTokens: 100,
          outputTokens: 50,
          totalTokens: 150,
          costUsd: 0.2,
        },
      },
    );

    const bodyNoBubbleA = buildTurnBody(
      [noBubbleA],
      [completedNoBubble],
      "t-no-bubble",
      false,
    );
    const bodyNoBubbleB = buildTurnBody(
      [noBubbleB],
      [completedNoBubble],
      "t-no-bubble",
      false,
    );
    expect(bodyNoBubbleB.slices.get(0)?.version).toBe(
      bodyNoBubbleA.slices.get(0)?.version,
    );
    expect(JSON.stringify(bodyNoBubbleB)).toBe(JSON.stringify(bodyNoBubbleA));
    for (const record of bodyNoBubbleB.records) {
      if (record.role === "assistant") {
        expect(record.usage).toBeNull();
      }
    }
  });

  it("derives turn details across records, keeps the recorded cost while running, and resolves profile label fallbacks", () => {
    const rec1 = assistantTurnWith(
      [text({ blockId: "draft-1", text: "working", timestamp: 5 })],
      "t-multi",
      {
        messageId: "m-rec-1",
        sender: {
          type: "agent",
          harnessId: "claude",
          agentId: "m1",
          displayName: "M1",
          reply: { expectsReply: false },
          inReplyTo: null,
        },
        reasoningEffort: null,
        serviceTier: "fast",
        envCredentialVar: null,
        turnProfile: { profileId: "p1", labelSnapshot: "Old" },
        usage: {
          inputTokens: 10,
          outputTokens: 5,
          totalTokens: 15,
          costUsd: 1,
        },
      },
    );
    const rec2 = assistantTurnWith(
      [sendToPerson({ blockId: "send-multi", timestamp: 20 })],
      "t-multi",
      {
        messageId: "m-rec-2",
        sender: {
          type: "agent",
          harnessId: "claude",
          agentId: "m2",
          displayName: "M2",
          reply: { expectsReply: false },
          inReplyTo: null,
        },
        reasoningEffort: "high",
        serviceTier: "slow",
        envCredentialVar: "KEY_A",
        turnProfile: { profileId: "p2", labelSnapshot: "Work" },
        usage: {
          inputTokens: 20,
          outputTokens: 10,
          totalTokens: 30,
          costUsd: 7.43,
        },
      },
    );
    const completed = eventOf("turn.completed", {
      eventId: "e-multi-done",
      turnId: "t-multi",
      timestamp: 30,
    });

    const endedBody = buildTurnBody(
      [rec1, rec2],
      [completed],
      "t-multi",
      false,
    );
    const assistantCopies = endedBody.records.filter(
      (
        record,
      ): record is Extract<OpenMessage, { readonly role: "assistant" }> =>
        record.role === "assistant",
    );
    expect(assistantCopies).toHaveLength(2);
    for (const copy of assistantCopies) {
      expect(copy.sender.agentId).toBe("m1");
      expect(copy.sender.displayName).toBe("M1");
      expect(copy.reasoningEffort).toBe("high");
      expect(copy.serviceTier).toBe("fast");
      expect(copy.envCredentialVar).toBe("KEY_A");
      expect(copy.turnProfile).toEqual({
        profileId: "-",
        labelSnapshot: "Work",
      });
      expect(copy.usage).toEqual({
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 7.43,
      });
    }
    const endedJson = JSON.stringify(endedBody.records);
    for (const marker of ["p1", "p2", "Old", "m2"]) {
      expect(endedJson).not.toContain(marker);
    }

    const runningBody = buildTurnBody([rec1, rec2], [], "t-multi", true);
    for (const record of runningBody.records) {
      if (record.role === "assistant") {
        expect(record.usage).toEqual({
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          costUsd: 7.43,
        });
      }
    }

    const recordedNoSnapshot = assistantTurnWith(
      [sendToPerson({ blockId: "send-prof-1" })],
      "t-prof-1",
      {
        turnProfile: { profileId: "p", labelSnapshot: null },
      },
    );
    const profBody1 = buildTurnBody([recordedNoSnapshot], [], "t-prof-1", true);
    const profRec1 = profBody1.records[0];
    if (profRec1 === undefined || profRec1.role !== "assistant") {
      throw new Error("expected assistant copy for t-prof-1");
    }
    expect(profRec1.turnProfile?.labelSnapshot).toBe(
      profileLabelFromSnapshot({ profileId: "p", labelSnapshot: null }),
    );
    expect(profRec1.turnProfile?.labelSnapshot).toBe("profile");

    const terminalAccount = assistantTurnWith(
      [sendToPerson({ blockId: "send-prof-2" })],
      "t-prof-2",
      {
        turnProfile: { profileId: null, labelSnapshot: null },
      },
    );
    const profBody2 = buildTurnBody([terminalAccount], [], "t-prof-2", true);
    const profRec2 = profBody2.records[0];
    if (profRec2 === undefined || profRec2.role !== "assistant") {
      throw new Error("expected assistant copy for t-prof-2");
    }
    expect(profRec2.turnProfile?.labelSnapshot).toBe(
      profileLabelFromSnapshot({ profileId: null, labelSnapshot: null }),
    );
    expect(profRec2.turnProfile?.labelSnapshot).toBe("Local sign-in");
  });

  function bubbleTurn(extra: Record<string, unknown>) {
    return assistantTurnWith([sendToPerson({ blockId: "send-1" })], "t-env", {
      ...extra,
    });
  }

  it("declines the turn when its credential variable is not a variable name", () => {
    expect(
      declinedOf(
        [bubbleTurn({ envCredentialVar: "BAD VAR;x" })],
        [],
        "t-env",
        false,
      ),
    ).toBe("envelope");
  });

  it("copies a valid credential variable onto the records", () => {
    const body = buildTurnBody(
      [bubbleTurn({ envCredentialVar: "OPENAI_API_KEY" })],
      [],
      "t-env",
      false,
    );
    const assistants = body.records.filter(
      (record) => record.role === "assistant",
    );
    expect(assistants.length).toBeGreaterThan(0);
    for (const record of assistants) {
      expect(record.envCredentialVar).toBe("OPENAI_API_KEY");
    }
  });

  function timestampOf(body: FocusedTurnBody): number {
    const record = body.records.find((r) => r.role === "assistant");
    if (record === undefined) throw new Error("expected an assistant record");
    return record.timestamp;
  }

  it("stamps a live turn's record with its start and a finished turn's with its own time", () => {
    const record = assistantTurnWith(
      [sendToPerson({ blockId: "send-1" })],
      "t-7",
      { startedAt: 1000, timestamp: 1800 },
    );
    expect(timestampOf(buildTurnBody([record], [], "t-7", true))).toBe(1000);
    expect(timestampOf(buildTurnBody([record], [], "t-7", false))).toBe(1800);
  });

  it("keeps its own timestamp on a live record with no turn id, keyed by its legacy time", () => {
    const record = assistantTurnWith(
      [sendToPerson({ blockId: "send-1" })],
      "unused",
      { turnId: null, startedAt: 1000, timestamp: 1800 },
    );
    expect(timestampOf(buildTurnBody([record], [], "ts:1800", true))).toBe(
      1800,
    );
  });

  it("keeps the app's active turn, not its events, as whether the turn runs", () => {
    const send = [sendToPerson({ blockId: "send-1" })];
    const inactive = assistantTurnWith(send, "t-7", {
      startedAt: 1,
      timestamp: 50,
    });
    // No terminal event, yet the chat's active turn is another one.
    expect(timestampOf(buildTurnBody([inactive], [], "t-7", false))).toBe(50);

    // started, interrupted, started again: the turn runs, so only what it
    // draws moves its copy.
    const events = [
      eventOf("turn.started", { eventId: "e-1", turnId: "t-7", timestamp: 2 }),
      eventOf("turn.interrupted", {
        eventId: "e-2",
        turnId: "t-7",
        timestamp: 3,
      }),
      eventOf("turn.started", { eventId: "e-3", turnId: "t-7", timestamp: 4 }),
    ];
    const at = (timestamp: number) =>
      buildTurnBody(
        [assistantTurnWith(send, "t-7", { startedAt: 1, timestamp })],
        events,
        "t-7",
        true,
      );
    const early = at(50);
    const late = at(90);
    expect(JSON.stringify(late.records)).toBe(JSON.stringify(early.records));
    expect(late.slices.get(0)?.version).toBe(early.slices.get(0)?.version);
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
        true,
      );
    const early = at(1800);
    const late = at(2400);
    expect(JSON.stringify(late.records)).toBe(JSON.stringify(early.records));
    expect(late.slices.get(0)?.version).toBe(early.slices.get(0)?.version);
  });
});

describe("focusedTurnBody declines", () => {
  const SETTLED = {
    outcome: "denied",
    at: 5,
    by: "owner",
    answers: [],
    note: "no",
  };

  it("declines a reaction, and its clear, on a call nested under a card", () => {
    for (const emoji of [REACTION_STAMP.emoji, null]) {
      const turn = assistantTurnWith(
        [
          toolCall({ blockId: "card" }),
          toolCall({
            blockId: "react",
            parentBlockId: "card",
            personReaction: { messageId: "m-1", emoji },
          }),
        ],
        "t-react",
        {},
      );
      expect(declinedOf([turn], [], "t-react", false)).toBe("nested-reaction");
    }
  });

  it("declines a settled request raised by a block the body does not draw", () => {
    const turn = assistantTurnWith(
      [
        subagent({ blockId: "sub-1" }),
        fileChange({
          blockId: "edit:file-change:0",
          filePath: "first.ts",
          parentBlockId: "sub-1",
          request: { ...PERMISSION_REQUEST_STAMP, settlement: SETTLED },
        }),
        sendToPerson({ blockId: "send-1" }),
      ],
      "t-unkept",
      {},
    );
    expect(declinedOf([turn], [], "t-unkept", false)).toBe("unkept-request");
  });

  it("declines a settled request whose copied block lost the settlement", () => {
    const settledStamp = {
      ...PERMISSION_REQUEST_STAMP,
      settlement: { ...SETTLED, note: "keep the original" },
    };
    const answerRecord = userMessageWith(
      `request-answer:${settledStamp.requestId}`,
      SYSTEM_AGENT_SENDER,
      PLAIN_DOC,
      {},
    );
    const steerBlock = steer({
      blockId: "answer-steer",
      messageId: `request-answer:${settledStamp.requestId}`,
      sender: SYSTEM_AGENT_SENDER,
    });
    const turnOf = (middle: Record<string, unknown>) =>
      assistantTurnWith(
        [
          sendToPerson({ blockId: "send-a" }),
          middle,
          steerBlock,
          sendToPerson({ blockId: "send-c" }),
        ],
        "t-lost",
        {},
      );
    const openApproval = approval({
      blockId: "ap",
      decision: null,
      request: settledStamp,
    });
    const artifactCall = toolCall({
      blockId: "art-call",
      artifact: ARTIFACT_STAMP,
      request: settledStamp,
    });
    for (const middle of [openApproval, artifactCall]) {
      expect(
        declinedOf([answerRecord, turnOf(middle)], [], "t-lost", true),
      ).toBe("unkept-request");
    }
  });

  it("declines when a drawn part's card ancestor is missing from the records", () => {
    const first = assistantTurnWith(
      [subagent({ blockId: "card-b" })],
      "t-anc",
      { messageId: "m1" },
    );
    const second = assistantTurnWith(
      [
        steer({
          blockId: "steer-1",
          messageId: "m-gone",
          sender: PERSON_SENDER,
          content: PLAIN_DOC,
        }),
        sendToPerson({ blockId: "send-a", parentBlockId: "card-b" }),
      ],
      "t-anc",
      { messageId: "m2", timestamp: 20 },
    );
    const input = turnInputOf([first, second], [], "t-anc", false);
    expect(bodyOf(input).records.length).toBeGreaterThan(0);
    expect(focusedTurnBody({ ...input, records: [second] })).toEqual({
      declined: "missing-input",
    });
  });

  it("declines when a selected block or a slice's model is missing", () => {
    const turn = assistantTurnWith(
      [sendToPerson({ blockId: "send-1" })],
      "t-miss",
      {},
    );
    const input = turnInputOf([turn], [], "t-miss", false);
    const model = input.models.get(0);
    if (model === undefined) throw new Error("expected a model");

    const selectsMissing = new Map([
      [0, { ...model, drawnIds: [...model.drawnIds, "not-in-records"] }],
    ]);
    expect(focusedTurnBody({ ...input, models: selectsMissing })).toEqual({
      declined: "missing-input",
    });
    expect(focusedTurnBody({ ...input, models: new Map() })).toEqual({
      declined: "missing-input",
    });
  });

  it("declines when the copy would name other agents or place the recovery actions elsewhere", () => {
    const input = turnInputOf(
      [assistantTurnWith([sendToPerson({ blockId: "send-1" })], "t-other", {})],
      [],
      "t-other",
      false,
    );
    const model = input.models.get(0);
    if (model === undefined) throw new Error("expected a model");

    for (const other of [
      { exchangeAgentIds: ["bot-2"] },
      { manualRungAnchorId: "error-1" },
      { routingSettledNoticeId: "notice-1" },
    ]) {
      expect(
        focusedTurnBody({
          ...input,
          models: new Map([[0, { ...model, ...other }]]),
        }),
      ).toEqual({ declined: "other-order" });
    }
  });

  it("declines a turn holding a recovery reply", () => {
    const turn = assistantTurnWith(
      [
        text({
          blockId: "recovery",
          externalReply: { sendId: "send-1", status: "posted" },
        }),
      ],
      "t-full",
      {},
    );

    expect(declinedOf([turn], [], "t-full", false)).toBe("whole-row");
  });

  it("copies a send to an agent by its receiver and outcome, never its words", () => {
    const turn = assistantTurnWith(
      [
        toolCall({
          blockId: "send-agent",
          toolName: "traycer_send_message",
          status: "errored",
          error: "PRIVATE-ERROR",
          inputSummary: "PRIVATE-INPUT",
          agentMessageSend: {
            receiverAgentId: "bot-2",
            message: "PRIVATE-WORDS",
            responseId: "PRIVATE-RESPONSE",
            expectReply: true,
          },
          agentMessageReceipt: {
            receiverAgentId: "bot-2",
            messageId: "received-1",
          },
          agentMessageDelivery: {
            targetHostId: "PRIVATE-HOST",
            eventId: "PRIVATE-EVENT",
            state: "failed",
          },
        }),
      ],
      "t-agent-send",
      {},
    );
    const body = buildTurnBody([turn], [], "t-agent-send", false);
    const [copy] = assistantBlocksOf(body);
    if (copy?.type !== "tool_call") throw new Error("expected the send");

    expect(copy.agentMessageSend).toEqual({
      receiverAgentId: "bot-2",
      message: "",
      responseId: null,
      expectReply: false,
    });
    expect(copy.agentMessageReceipt).toEqual({
      receiverAgentId: "bot-2",
      messageId: "received-1",
    });
    expect(copy.agentMessageDelivery?.state).toBe("failed");
    expect(copy.error).not.toBeNull();
    expect(JSON.stringify(body.records)).not.toContain("PRIVATE-");
    expect(body.slices.get(0)?.partIds).toEqual(["send-agent"]);
    expect(body.slices.get(0)?.exchangeAgentIds).toEqual(["bot-2"]);
  });
});

describe("focusedTurnBody versions", () => {
  const versionOfTurn = (blocks: readonly Record<string, unknown>[]) =>
    buildTurnBody(
      [assistantTurnWith(blocks, "t-v", { startedAt: 1, timestamp: 90 })],
      [],
      "t-v",
      false,
    ).slices.get(0)?.version;

  it("invalidates a hidden slice when a sandbox card appears, without digesting the tool input", () => {
    const call = toolCall({ blockId: "created", timestamp: 10 });
    const sandbox = {
      sandboxId: "sandbox-1",
      hostId: "host-1",
      name: "Workspace",
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
    };
    function layout(block: Record<string, unknown>) {
      const slice = buildTurnBody(
        [assistantTurnWith([block], "t-sandbox", {})],
        [],
        "t-sandbox",
        false,
      ).slices.get(0);
      if (slice === undefined) throw new Error("Missing sandbox slice");
      return slice;
    }

    const hidden = layout(call);
    const visible = layout({ ...call, sandbox });
    expect(hidden.focusedClass).toBe("none");
    expect(visible.focusedClass).toBe("drawn");
    expect(visible.version).not.toBe(hidden.version);
    expect(layout({ ...call, sandbox, inputSummary: "private" }).version).toBe(
      visible.version,
    );
    expect(
      layout({ ...call, sandbox: { ...sandbox, name: "Renamed" } }).version,
    ).not.toBe(visible.version);
  });

  it("moves with the leading resume divider's time", () => {
    const withResumeAt = (timestamp: number) =>
      versionOfTurn([
        blockBase("autonomous_resume", {
          blockId: "res-1",
          parentBlockId: null,
          timestamp,
          deliveryPlacement: "turn_start",
          triggers: [],
        }),
        sendToPerson({ blockId: "send-1", timestamp: 30 }),
      ]);
    expect(withResumeAt(10)).not.toBe(withResumeAt(25));
  });

  it("moves with the root card an inner card sits under", () => {
    const under = (root: string) =>
      versionOfTurn([
        subagent({ blockId: "root-a" }),
        subagent({ blockId: "root-b" }),
        sendToPerson({ blockId: "send-a", parentBlockId: "root-a" }),
        sendToPerson({ blockId: "send-b", parentBlockId: "root-b" }),
        subagent({ blockId: "inner", parentBlockId: root }),
        sendToPerson({ blockId: "send-inner", parentBlockId: "inner" }),
      ]);
    expect(under("root-a")).not.toBe(under("root-b"));
  });

  it("moves with the record a send is in, its block ids unchanged", () => {
    const split = (firstRecordBlocks: number) => {
      const blocks = [
        sendToPerson({ blockId: "send-a", timestamp: 10 }),
        sendToPerson({ blockId: "send-b", timestamp: 20 }),
        sendToPerson({ blockId: "send-c", timestamp: 30 }),
      ];
      const first = assistantTurnWith(
        blocks.slice(0, firstRecordBlocks),
        "t-v",
        { messageId: "m1", startedAt: 1, timestamp: 40 },
      );
      const second = assistantTurnWith(blocks.slice(firstRecordBlocks), "t-v", {
        messageId: "m2",
        startedAt: 1,
        timestamp: 50,
      });
      return buildTurnBody([first, second], [], "t-v", false).slices.get(0)
        ?.version;
    };
    expect(split(1)).not.toBe(split(2));
  });

  it("moves with a different visible part, and not with an invisible private block's text", () => {
    const private_ = (draft: string) =>
      versionOfTurn([
        text({ blockId: "private", text: draft, timestamp: 5 }),
        sendToPerson({ blockId: "send-1", timestamp: 30 }),
      ]);
    expect(private_("first draft")).toBe(private_("a second draft"));
    expect(versionOfTurn([sendToPerson({ blockId: "send-1" })])).not.toBe(
      versionOfTurn([sendToPerson({ blockId: "send-2" })]),
    );
  });

  it("keeps a send's version under private work inside an emptied run", () => {
    const versionWith = (hidden: readonly Record<string, unknown>[]) =>
      buildTurnBody(
        [
          assistantTurnWith(
            [
              ...hidden,
              steer({
                blockId: "steer-1",
                messageId: "m-gone",
                sender: PERSON_SENDER,
                content: PLAIN_DOC,
              }),
              sendToPerson({ blockId: "send-a" }),
            ],
            "t-run-v",
            { startedAt: 1, timestamp: 90 },
          ),
        ],
        [],
        "t-run-v",
        true,
      ).slices.get(0)?.version;
    const base = versionWith([text({ blockId: "d", text: "first draft" })]);
    expect(base).toBeDefined();
    expect(versionWith([text({ blockId: "d", text: "edited draft" })])).toBe(
      base,
    );
    expect(
      versionWith([
        text({ blockId: "d0", text: "earlier draft" }),
        text({ blockId: "d", text: "first draft" }),
      ]),
    ).toBe(base);
  });
});

describe("focusedTurnBody assembly", () => {
  it("names the folded sibling edits and keeps their whole paths", () => {
    const steerUser = userMessageWith("m-s", PERSON_SENDER, PLAIN_DOC, {});
    const turn = assistantTurnWith(
      [
        fileChange({
          blockId: "ap:file-change:0",
          filePath: "/work/repo/src/first.ts",
          request: PERMISSION_REQUEST_STAMP,
        }),
        fileChange({
          blockId: "ap:file-change:1",
          filePath: "/work/repo/src/deep/one.ts",
          request: null,
        }),
        fileChange({
          blockId: "ap:file-change:2",
          filePath: "/work/repo/src/deep/two.ts",
          request: null,
        }),
        steer({
          blockId: "s-1",
          queueItemId: "q-1",
          messageId: "m-s",
          sender: PERSON_SENDER,
        }),
        fileChange({
          blockId: "ap:file-change:3",
          filePath: "/work/repo/src/other-slice.ts",
          request: null,
        }),
        sendToPerson({ blockId: "send-2" }),
      ],
      "t-fold-ids",
      {},
    );

    const body = buildTurnBody([steerUser, turn], [], "t-fold-ids", false);
    expect(body.foldedEditIds).toEqual([
      "ap:file-change:1",
      "ap:file-change:2",
    ]);
    expect(body.foldedEditIds).not.toContain("ap:file-change:0");
    const paths = new Map(
      assistantBlocksOf(body).flatMap((block) =>
        block.type === "file_change"
          ? [[block.blockId, block.filePath] as const]
          : [],
      ),
    );
    expect(paths.get("ap:file-change:1")).toBe("/work/repo/src/deep/one.ts");
    expect(paths.get("ap:file-change:2")).toBe("/work/repo/src/deep/two.ts");
  });

  it("keeps folded file-edit siblings only within the same slice", () => {
    const steerUser = userMessageWith("m-s", PERSON_SENDER, PLAIN_DOC, {});
    const turn = assistantTurnWith(
      [
        fileChange({
          blockId: "ap:file-change:0",
          filePath: "first.ts",
          request: PERMISSION_REQUEST_STAMP,
        }),
        fileChange({
          blockId: "ap:file-change:1",
          filePath: "sibling-same-slice.ts",
          request: null,
        }),
        steer({
          blockId: "s-1",
          queueItemId: "q-1",
          messageId: "m-s",
          sender: PERSON_SENDER,
        }),
        fileChange({
          blockId: "ap:file-change:2",
          filePath: "sibling-other-slice.ts",
          request: null,
        }),
        sendToPerson({ blockId: "send-2" }),
      ],
      "t-fold",
      {},
    );

    const body = buildTurnBody([steerUser, turn], [], "t-fold", false);
    const ids = assistantBlocksOf(body).map((block) => block.blockId);
    expect(ids).toContain("ap:file-change:0");
    expect(ids).toContain("ap:file-change:1");
    expect(ids).not.toContain("ap:file-change:2");
  });

  it("copies a request card's folded sibling edits whole, and a sibling's path moves the slice version", () => {
    const turnWith = (siblingPath: string) =>
      assistantTurnWith(
        [
          fileChange({
            blockId: "ask:file-change:0",
            filePath: "first.ts",
            request: PERMISSION_REQUEST_STAMP,
          }),
          fileChange({
            blockId: "ask:file-change:1",
            filePath: siblingPath,
          }),
        ],
        "t-fold",
        {},
      );
    const body = buildTurnBody(
      [turnWith("/work/repo/src/next.ts")],
      [],
      "t-fold",
      false,
    );
    expect(body.foldedEditIds).toEqual(["ask:file-change:1"]);
    const sibling = assistantBlocksOf(body).find(
      (block) => block.blockId === "ask:file-change:1",
    );
    if (sibling === undefined || sibling.type !== "file_change") {
      throw new Error("expected the sibling file edit copy");
    }
    expect(sibling.filePath).toBe("/work/repo/src/next.ts");
    const other = buildTurnBody(
      [turnWith("/work/repo/src/renamed.ts")],
      [],
      "t-fold",
      false,
    );
    expect(other.slices.get(0)?.version).not.toBe(body.slices.get(0)?.version);
  });

  it("keeps a stub for an emptied run, so the run still plans as a slice", () => {
    const turn = assistantTurnWith(
      [
        sendToPerson({ blockId: "send-1" }),
        steer({
          blockId: "steer-1",
          messageId: "m-gone",
          sender: PERSON_SENDER,
          content: PLAIN_DOC,
        }),
        reasoning({ blockId: "private-run" }),
      ],
      "t-empty",
      {},
    );
    const stub = assistantBlocksOf(
      buildTurnBody([turn], [], "t-empty", false),
    ).find((block) => block.blockId === "private-run");
    expect(stub?.type).toBe("text");
    if (stub?.type === "text") expect(stub.text).toBe("");
  });

  it("returns the decorating events, and the encoded size of records and events", () => {
    const turn = assistantTurnWith(
      [sendToPerson({ blockId: "send-1", agentMessageSend: undefined })],
      "t-ev",
      { startedAt: 1, timestamp: 10 },
    );
    const completed = eventOf("turn.completed", {
      eventId: "e-done",
      turnId: "t-ev",
      timestamp: 20,
    });
    const body = buildTurnBody([turn], [completed], "t-ev", false);
    expect(body.events.map((event) => event.type)).toEqual(["turn.completed"]);
    const encoder = new TextEncoder();
    expect(body.bytes).toBe(
      encoder.encode(JSON.stringify(body.records)).length +
        encoder.encode(JSON.stringify(body.events)).length,
    );
  });

  it("counts the UTF-8 bytes of multi-byte text, not its characters", () => {
    const turn = assistantTurnWith(
      [
        sendToPerson({
          blockId: "send-1",
          agentMessageSend: {
            receiverAgentId: "person",
            message: "café ✓ \u{1F44D}",
            responseId: null,
            expectReply: false,
          },
        }),
      ],
      "t-utf",
      {},
    );
    const body = buildTurnBody([turn], [], "t-utf", false);
    const json = JSON.stringify(body.records) + JSON.stringify(body.events);
    expect(json).toContain("é");
    expect(body.bytes).toBe(new TextEncoder().encode(json).length);
    expect(body.bytes).toBeGreaterThan(json.length);
  });

  it("keeps a person steer's sender and an orphan steer's text", () => {
    const turn = assistantTurnWith(
      [
        sendToPerson({ blockId: "send-1" }),
        steer({
          blockId: "steer-orphan",
          queueItemId: "q-o",
          messageId: "m-gone",
          sender: PERSON_SENDER,
          content: PLAIN_DOC,
        }),
        sendToPerson({ blockId: "send-2" }),
      ],
      "t-orphan",
      {},
    );
    const copy = assistantBlocksOf(
      buildTurnBody([turn], [], "t-orphan", false),
    ).find((block) => block.blockId === "steer-orphan");
    if (copy === undefined || copy.type !== "steer") {
      throw new Error("expected the steer copy");
    }
    expect(copy.sender).toEqual(PERSON_SENDER);
    expect(copy.content).toEqual(richTextCopy(PLAIN_DOC));
    expect(JSON.stringify(copy.content)).toContain("hi");
  });

  it("keeps a nested subagent stub's parent link", () => {
    const turn = assistantTurnWith(
      [
        subagent({ blockId: "outer" }),
        subagent({ blockId: "inner", parentBlockId: "outer" }),
        sendToPerson({ blockId: "send-1", parentBlockId: "inner" }),
      ],
      "t-nest",
      {},
    );
    const blocks = assistantBlocksOf(
      buildTurnBody([turn], [], "t-nest", false),
    );
    expect(blocks.find((b) => b.blockId === "inner")?.parentBlockId).toBe(
      "outer",
    );
    expect(blocks.find((b) => b.blockId === "send-1")?.parentBlockId).toBe(
      "inner",
    );
  });

  it("draws every part of a mixed turn, with a copy of each in the records", () => {
    const turn = assistantTurnWith(
      [
        sendToPerson({ blockId: "send-1", timestamp: 10 }),
        artifactOperation({ blockId: "art-1", timestamp: 11 }),
        toolCall({
          blockId: "ask-1",
          timestamp: 12,
          request: INPUT_REQUEST_STAMP,
        }),
        errorBlock({ blockId: "err-1", timestamp: 13 }),
        interview({
          blockId: "interview-1",
          timestamp: 14,
          status: "streaming",
        }),
        approval({ blockId: "approval-1", timestamp: 15, status: "streaming" }),
        toolCall({
          blockId: "react-1",
          timestamp: 16,
          personReaction: { messageId: "m-1", emoji: REACTION_STAMP.emoji },
        }),
        toolCall({
          blockId: "pr-1",
          timestamp: 17,
          toolName: "mcp__github__create_pull_request",
          inputDetail: {
            kind: "fields",
            entries: [
              { key: "owner", label: "Owner", value: "Owner" },
              { key: "repo", label: "Repo", value: "Repo" },
            ],
          },
        }),
      ],
      "t-mix",
      { startedAt: 1, timestamp: 20 },
    );
    const input = turnInputOf([turn], [], "t-mix", true);
    const body = bodyOf(input);
    const partIds = body.slices.get(0)?.partIds ?? [];
    expect(partIds).toEqual([
      "send-1",
      "art-1",
      "ask-1",
      "err-1",
      "interview-1",
      "approval-1",
      "react-1",
    ]);
    const copied = new Set(assistantBlocksOf(body).map((b) => b.blockId));
    for (const id of partIds) expect(copied.has(id)).toBe(true);
    const model = input.models.get(0);
    expect(model?.pendingInterviewIds).toEqual(["interview-1"]);
    expect(model?.pendingApprovalIds).toEqual(["approval-1"]);
  });
});

describe("focusedTurnBody folded edits by the app's rules", () => {
  const STEER_USER = userMessageWith("m-s", PERSON_SENDER, PLAIN_DOC, {});
  const steerBlock = steer({
    blockId: "s-1",
    queueItemId: "q-1",
    messageId: "m-s",
    sender: PERSON_SENDER,
  });
  const asked = (blockId: string, filePath: string, requestId: string) =>
    fileChange({
      blockId,
      filePath,
      request: { ...PERMISSION_REQUEST_STAMP, requestId },
    });

  it("keeps the card a folded edit nests under, across a steer", () => {
    const turn = assistantTurnWith(
      [
        subagent({ blockId: "B" }),
        asked("ap:file-change:0", "first.ts", "r-0"),
        steerBlock,
        fileChange({
          blockId: "ap:file-change:1",
          filePath: "next.ts",
          request: null,
          parentBlockId: "B",
        }),
      ],
      "t-b1",
      {},
    );
    const body = buildTurnBody([STEER_USER, turn], [], "t-b1", false);
    expect(body.foldedEditIds).toEqual(["ap:file-change:1"]);
    const copies = assistantBlocksOf(body);
    expect(copies.map((block) => block.blockId)).toContain("B");
    expect(
      copies.find((block) => block.blockId === "ap:file-change:1")
        ?.parentBlockId,
    ).toBe("B");
  });

  it("keeps every card of a folded edit's parent chain", () => {
    const turn = assistantTurnWith(
      [
        subagent({ blockId: "A" }),
        subagent({ blockId: "B", parentBlockId: "A" }),
        asked("ap:file-change:0", "first.ts", "r-0"),
        steerBlock,
        fileChange({
          blockId: "ap:file-change:1",
          filePath: "next.ts",
          request: null,
          parentBlockId: "B",
        }),
      ],
      "t-b1-deep",
      {},
    );
    const body = buildTurnBody([STEER_USER, turn], [], "t-b1-deep", false);
    expect(body.foldedEditIds).toEqual(["ap:file-change:1"]);
    const ids = assistantBlocksOf(body).map((block) => block.blockId);
    expect(ids).toContain("A");
    expect(ids).toContain("B");
  });

  const foldedWithParents = (
    turnId: string,
    parentOfEdit: string,
    cards: readonly Record<string, unknown>[],
  ) =>
    assistantTurnWith(
      [
        ...cards,
        asked("ap:file-change:0", "first.ts", "r-0"),
        fileChange({
          blockId: "ap:file-change:1",
          filePath: "next.ts",
          request: null,
          parentBlockId: parentOfEdit,
        }),
      ],
      turnId,
      {},
    );

  it("declines a folded edit that names itself as its parent, without hanging", () => {
    const turn = foldedWithParents("t-self", "ap:file-change:1", []);
    expect(declinedOf([turn], [], "t-self", false)).toBe("parent-cycle");
  }, 2000);

  it("declines a folded edit whose card names the edit as its parent", () => {
    const turn = foldedWithParents("t-two", "X", [
      subagent({ blockId: "X", parentBlockId: "ap:file-change:1" }),
    ]);
    expect(declinedOf([turn], [], "t-two", false)).toBe("parent-cycle");
  }, 2000);

  it("declines a folded edit whose parent is in no record", () => {
    const turn = foldedWithParents("t-absent", "ghost", []);
    expect(declinedOf([turn], [], "t-absent", false)).toBe("missing-input");
  }, 2000);

  it("declines a folded edit whose grandparent is in no record", () => {
    const turn = foldedWithParents("t-grand", "B", [
      subagent({ blockId: "B", parentBlockId: "ghost" }),
    ]);
    expect(declinedOf([turn], [], "t-grand", false)).toBe("missing-input");
  }, 2000);

  it("declines a slice holding two asking edits of one approval", () => {
    const turn = assistantTurnWith(
      [
        subagent({ blockId: "B" }),
        asked("ap:file-change:0", "first.ts", "r-0"),
        fileChange({
          blockId: "ap:file-change:1",
          filePath: "next.ts",
          request: null,
        }),
        fileChange({
          ...asked("ap:file-change:2", "nested.ts", "r-2"),
          parentBlockId: "B",
        }),
      ],
      "t-b2",
      {},
    );
    expect(declinedOf([turn], [], "t-b2", false)).toBe("folded-edits");
  });

  it("declines when a block a slice names is not in the records", () => {
    const first = assistantTurnWith(
      [asked("ap:file-change:0", "first.ts", "r-0")],
      "t-sf3",
      { messageId: "m-r1" },
    );
    const second = assistantTurnWith(
      [
        fileChange({
          blockId: "ap:file-change:1",
          filePath: "next.ts",
          request: null,
        }),
      ],
      "t-sf3",
      { messageId: "m-r2" },
    );
    const whole = turnInputOf([first, second], [], "t-sf3", false);
    expect(bodyOf(whole).foldedEditIds).toEqual(["ap:file-change:1"]);
    const withheld = { ...whole, records: [first] };
    expect(focusedTurnBody(withheld)).toEqual({ declined: "missing-input" });
  });

  it("does not fold an edit of another approval in the same slice", () => {
    const turn = assistantTurnWith(
      [
        asked("ap:file-change:0", "first.ts", "r-0"),
        fileChange({
          blockId: "other:file-change:1",
          filePath: "next.ts",
          request: null,
        }),
      ],
      "t-wrong-prefix",
      {},
    );
    const body = buildTurnBody([turn], [], "t-wrong-prefix", false);
    expect(body.foldedEditIds).toEqual([]);
    expect(assistantBlocksOf(body).map((block) => block.blockId)).not.toContain(
      "other:file-change:1",
    );
  });

  it("folds by the last marker of a block id", () => {
    const turn = assistantTurnWith(
      [
        asked("a:file-change:b:file-change:0", "first.ts", "r-0"),
        fileChange({
          blockId: "a:file-change:b:file-change:1",
          filePath: "next.ts",
          request: null,
        }),
        fileChange({
          blockId: "a:file-change:c:file-change:1",
          filePath: "decoy.ts",
          request: null,
        }),
      ],
      "t-marker",
      {},
    );
    const body = buildTurnBody([turn], [], "t-marker", false);
    expect(body.foldedEditIds).toEqual(["a:file-change:b:file-change:1"]);
  });
});

describe("focusedTurnBody details", () => {
  const usageOf = (costUsd: number | null) =>
    costUsd === null
      ? null
      : { inputTokens: 1, outputTokens: 1, totalTokens: 2, costUsd };

  function copiesOf(body: FocusedTurnBody) {
    return body.records.flatMap((record) =>
      record.role === "assistant" ? [record] : [],
    );
  }

  it("carries a running turn's recorded cost, and its bytes and versions hold still when only its time moves", () => {
    const at = (timestamp: number) =>
      buildTurnBody(
        [
          assistantTurnWith([sendToPerson({ blockId: "send-1" })], "t-cost", {
            startedAt: 1000,
            timestamp,
            usage: usageOf(3),
          }),
        ],
        [],
        "t-cost",
        true,
      );
    const early = at(1800);
    const late = at(2400);
    for (const copy of copiesOf(early)) expect(copy.usage?.costUsd).toBe(3);
    expect(late.bytes).toBe(early.bytes);
    expect(late.slices.get(0)?.version).toBe(early.slices.get(0)?.version);
  });

  it("gives a turn whose only send carries a request no details, and a lifted send details", () => {
    const extra = { reasoningEffort: "high", usage: usageOf(5) };
    const asking = assistantTurnWith(
      [sendToPerson({ blockId: "send-ask", request: INPUT_REQUEST_STAMP })],
      "t-ask",
      extra,
    );
    for (const copy of copiesOf(buildTurnBody([asking], [], "t-ask", false))) {
      expect(copy.reasoningEffort).toBeNull();
      expect(copy.usage).toBeNull();
    }

    const lifted = assistantTurnWith(
      [
        subagent({ blockId: "card-1" }),
        sendToPerson({ blockId: "send-lifted", parentBlockId: "card-1" }),
      ],
      "t-lifted",
      extra,
    );
    const copies = copiesOf(buildTurnBody([lifted], [], "t-lifted", false));
    expect(copies.length).toBeGreaterThan(0);
    for (const copy of copies) {
      expect(copy.reasoningEffort).toBe("high");
      expect(copy.usage?.costUsd).toBe(5);
    }
  });

  it("takes the first present effort, tier and variable, the last profile and the latest cost", () => {
    const rec1 = assistantTurnWith(
      [text({ blockId: "draft", text: "working" })],
      "t-latest",
      {
        messageId: "m-1",
        reasoningEffort: "low",
        serviceTier: "fast",
        envCredentialVar: "A_VAR",
        turnProfile: { profileId: "p1", labelSnapshot: "Old" },
        usage: usageOf(1),
      },
    );
    const rec2 = assistantTurnWith(
      [sendToPerson({ blockId: "send-latest" })],
      "t-latest",
      {
        messageId: "m-2",
        reasoningEffort: "high",
        serviceTier: "slow",
        envCredentialVar: "B_VAR",
        turnProfile: { profileId: "p2", labelSnapshot: "Work" },
        usage: usageOf(4),
      },
    );
    const rec3 = assistantTurnWith([text({ blockId: "tail" })], "t-latest", {
      messageId: "m-3",
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      usage: null,
    });
    const copies = copiesOf(
      buildTurnBody([rec1, rec2, rec3], [], "t-latest", false),
    );
    expect(copies.length).toBeGreaterThan(0);
    for (const copy of copies) {
      expect(copy.reasoningEffort).toBe("low");
      expect(copy.serviceTier).toBe("fast");
      expect(copy.envCredentialVar).toBe("A_VAR");
      expect(copy.turnProfile?.labelSnapshot).toBe("Work");
      expect(copy.usage?.costUsd).toBe(4);
    }
  });

  it("carries the cost of an interrupted, a stopped and an eventless turn", () => {
    const cases: readonly (readonly [string, readonly OpenChatEvent[]])[] = [
      [
        "t-int",
        [eventOf("turn.interrupted", { eventId: "e-i", turnId: "t-int" })],
      ],
      [
        "t-stop",
        [eventOf("turn.stopped", { eventId: "e-s", turnId: "t-stop" })],
      ],
      ["t-none", []],
    ];
    for (const [turnId, events] of cases) {
      const turn = assistantTurnWith(
        [sendToPerson({ blockId: `send-${turnId}` })],
        turnId,
        { usage: usageOf(2.5) },
      );
      const copies = copiesOf(buildTurnBody([turn], events, turnId, false));
      expect(copies.length).toBeGreaterThan(0);
      for (const copy of copies) expect(copy.usage?.costUsd).toBe(2.5);
    }
  });
});
