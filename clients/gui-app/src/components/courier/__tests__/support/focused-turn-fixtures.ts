import { isReplyBubble } from "@traycer/protocol/persistence/chat-transcript/reply-bubble";
import { renderHook } from "@testing-library/react";
import { uncheckedCommandOf } from "@traycer/protocol/host/agent/gui/unchecked-command";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { transcriptRowBodyDigests } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { dashboardPreviewCall } from "@traycer/protocol/persistence/chat-transcript/dashboard-preview-call";
import {
  focusedRowBodies,
  focusedTurnBody,
  type FocusedTurnBody,
  type FocusedTurnDeclined,
} from "@traycer/protocol/persistence/chat-transcript/focused-body";
import {
  focusedRowClasses,
  type FocusedCheckedTurn,
} from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { personRecordCopy } from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import {
  projectTranscriptRows,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  chatEventSchema,
  type ChatEvent,
} from "@traycer/protocol/persistence/epic/chat-events";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import { isUncheckedCommandNotice } from "@/components/chat/segments/unchecked-command-notice";
import {
  courierExchangeOf,
  type CourierExchangePeers,
} from "@/components/courier/courier-bot-exchanges";
import {
  answeredQuestionModel,
  typedAnswer,
  unpagedAnswer,
} from "@/components/courier/courier-answered-question";
import { courierDocumentsOf } from "@/components/courier/courier-documents";
import { pairCourierReactions } from "@/components/courier/courier-reaction-pairing";
import { courierSkillChangesOf } from "@/components/courier/courier-skills";
import {
  courierLiftedSendCard,
  courierLineOpensRun,
  courierSegmentQuote,
  courierSegmentTime,
  joinCourierLinesAcrossRows,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import type {
  ChatMessage,
  InterviewSegment,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

export const CHAT_ID = "chat-1";
export const SIBLING = "bot-sibling";
export const WORKER = "worker-1";
const SYSTEM = "traycer:system";

export const PEER_SETS: ReadonlyArray<{
  readonly name: string;
  readonly peers: CourierExchangePeers;
}> = [
  { name: "no peers", peers: new Map() },
  { name: "the sibling bot", peers: new Map([[SIBLING, SIBLING]]) },
  {
    name: "the sibling bot and the worker",
    peers: new Map([
      [SIBLING, SIBLING],
      [WORKER, WORKER],
    ]),
  },
];

export interface FocusedFixture {
  readonly name: string;
  readonly messages: readonly Message[];
  readonly events: readonly ChatEvent[];
  /** The turns the body declines, by turn key; every other turn is reduced. */
  readonly declined: Readonly<Record<string, string>>;
  /**
   * Rows listed `drawn` that the app draws nothing of: a greeting turn's
   * error, which the projection hides for what the turn before it was, and a
   * skill made and removed again in one turn.
   */
  readonly drawnButHidden: readonly string[];
  /** Where a converted chat's Focused view starts, or `null`. */
  readonly cut: number | null;
  /** Turns that may instead be declined `other-order`. */
  readonly mayDrawInOtherOrder: readonly string[];
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

export type Raw = Record<string, unknown>;

const PERSON = { type: "user", userId: "u-1" } as const;

function agentSender(agentId: string): Raw {
  return {
    type: "agent",
    harnessId: "claude",
    agentId,
    displayName: "Agent name",
    reply: { expectsReply: false },
    inReplyTo: null,
  };
}

export function doc(words: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: words }] }],
  };
}

export function personMessage(
  messageId: string,
  content: unknown,
  timestamp: number,
): Message {
  return messageSchema.parse({
    role: "user",
    messageId,
    sender: PERSON,
    message: { kind: "user", content },
    timestamp,
    sessionAnchor: null,
  });
}

export function agentMessage(
  messageId: string,
  agentId: string,
  words: string,
  timestamp: number,
): Message {
  return messageSchema.parse({
    role: "user",
    messageId,
    sender: agentSender(agentId),
    message: {
      kind: "agent",
      content: doc(words),
      fromAgentId: agentId,
      senderTitle: null,
      senderHarnessId: null,
      reply: { expectsReply: false },
    },
    timestamp,
    sessionAnchor: null,
  });
}

export function assistant(
  turnId: string,
  blocks: readonly Raw[],
  timestamp: number,
): Message {
  return messageSchema.parse({
    role: "assistant",
    messageId: `m-${turnId}`,
    sender: agentSender("agent-self"),
    blocks,
    startedAt: blocks.length === 0 ? timestamp : blocks[0]["timestamp"],
    timestamp,
    turnId,
    usage: null,
    reasoningEffort: "high",
    serviceTier: null,
    imageResolutions: [],
  });
}

function event(
  eventId: string,
  type: string,
  turnId: string,
  timestamp: number,
): ChatEvent {
  return chatEventSchema.parse({
    eventId,
    type,
    timestamp,
    clientActionId: null,
    actor: null,
    message: null,
    turnId,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: null,
  });
}

export function completed(turnId: string, timestamp: number): ChatEvent {
  return event(`e-done-${turnId}`, "turn.completed", turnId, timestamp);
}

function block(
  blockId: string,
  type: string,
  timestamp: number,
  extra: Raw,
): Raw {
  return { blockId, type, timestamp, status: "completed", ...extra };
}

function prose(blockId: string, at: number): Raw {
  return block(blockId, "text", at, {
    text: `PRIVATE prose ${blockId}`,
    providerNotice: null,
  });
}

export function call(blockId: string, at: number, extra: Raw): Raw {
  return block(blockId, "tool_call", at, {
    toolName: "Read",
    error: null,
    inputSummary: `PRIVATE input ${blockId}`,
    ...extra,
  });
}

function send(blockId: string, at: number, receiver: string, extra: Raw): Raw {
  return call(blockId, at, {
    toolName: "traycer_send_message",
    agentMessageSend: {
      receiverAgentId: receiver,
      message: `PRIVATE send ${blockId}`,
      responseId: null,
      expectReply: false,
    },
    ...extra,
  });
}

export function reachedSend(
  blockId: string,
  at: number,
  receiver: string,
): Raw {
  return send(blockId, at, receiver, {
    agentMessageReceipt: {
      receiverAgentId: receiver,
      messageId: `received-${blockId}`,
    },
  });
}

export function sendToPerson(blockId: string, at: number, extra: Raw): Raw {
  return call(blockId, at, {
    toolName: "traycer_send_message",
    agentMessageSend: {
      receiverAgentId: "person",
      message: `For you: ${blockId}`,
      responseId: null,
      expectReply: false,
    },
    ...extra,
  });
}

export function steerBlock(input: {
  readonly blockId: string;
  readonly at: number;
  readonly messageId: string;
  readonly senderAgentId: string | null;
  readonly words: string;
}): Raw {
  return block(input.blockId, "steer", input.at, {
    queueItemId: `q-${input.blockId}`,
    messageId: input.messageId,
    content: doc(input.words),
    mode: "safe_point",
    sender:
      input.senderAgentId === null ? null : agentSender(input.senderAgentId),
  });
}

function subagentCard(blockId: string, at: number): Raw {
  return block(blockId, "subagent", at, {
    name: "helper",
    task: "PRIVATE task",
    progressUpdates: [],
    result: null,
    spawnToolCallId: null,
  });
}

const ARTIFACT_STAMP = {
  artifactId: "art-1",
  title: "Report",
  manifest: { files: {}, capturedAt: 10 },
  originChatId: CHAT_ID,
};

function question(id: string): Raw {
  return {
    questionId: id,
    question: `Which ${id}?`,
    header: null,
    options: [
      { label: "One", description: "", preview: "" },
      { label: "Two", description: "", preview: "" },
    ],
    multiSelect: false,
  };
}

function interviewBlock(blockId: string, at: number, extra: Raw): Raw {
  return block(blockId, "interview", at, {
    toolName: null,
    title: null,
    description: null,
    questions: [question(blockId)],
    answers: [],
    error: null,
    metadata: null,
    outcome: null,
    ...extra,
  });
}

function approvalBlock(blockId: string, at: number, extra: Raw): Raw {
  return block(blockId, "approval", at, {
    toolName: "Bash",
    description: null,
    decision: null,
    ...extra,
  });
}

function errorBlock(blockId: string, at: number): Raw {
  return block(blockId, "error", at, {
    message: "The provider refused",
    recoverable: true,
    code: null,
    failure: { reason: "rate_limit" },
  });
}

function routingNotice(blockId: string, at: number): Raw {
  return block(blockId, "text", at, {
    text: "",
    providerNotice: {
      harnessId: "claude",
      noticeKind: "fallback_settled",
      tone: "warning",
      title: "Switched provider",
      message: null,
      details: [],
      metadata: null,
      receipt: { causeLabel: "Rate limited", steps: [] },
    },
  });
}

function fileEdit(blockId: string, at: number, filePath: string, extra: Raw) {
  return block(blockId, "file_change", at, {
    filePath,
    operation: "edit",
    diffSource: "none",
    reason: "snapshot",
    request: null,
    ...extra,
  });
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function fixtureOf(
  name: string,
  messages: readonly Message[],
  events: readonly ChatEvent[],
): FocusedFixture {
  return {
    name,
    messages,
    events,
    declined: {},
    cut: null,
    drawnButHidden: [],
    mayDrawInOtherOrder: [],
  };
}

const opener = (): Message => personMessage("m-person", doc("Go"), 10);

/** One finished turn `t-1` under the person's opening message. */
function oneTurn(
  name: string,
  blocks: readonly Raw[],
  steered: readonly Message[],
): FocusedFixture {
  return fixtureOf(
    name,
    [opener(), ...steered, assistant("t-1", blocks, 900)],
    [completed("t-1", 901)],
  );
}

const workerSteers = oneTurn(
  "a worker steering several times inside a long turn",
  [
    call("read-1", 100, {}),
    prose("text-1", 110),
    steerBlock({
      blockId: "steer-1",
      at: 120,
      messageId: "m-w1",
      senderAgentId: WORKER,
      words: "Worker report one",
    }),
    call("read-2", 130, {}),
    sendToPerson("tell-1", 140, {}),
    steerBlock({
      blockId: "steer-2",
      at: 150,
      messageId: "m-w2",
      senderAgentId: WORKER,
      words: "Worker report two",
    }),
    steerBlock({
      blockId: "steer-3",
      at: 160,
      messageId: "m-w3",
      senderAgentId: WORKER,
      words: "Worker report three",
    }),
    prose("text-2", 170),
    reachedSend("to-worker", 180, WORKER),
    steerBlock({
      blockId: "steer-4",
      at: 190,
      messageId: "m-w4",
      senderAgentId: WORKER,
      words: "Worker report four",
    }),
    sendToPerson("tell-2", 200, {}),
  ],
  [
    agentMessage("m-w1", WORKER, "Worker report one", 120),
    agentMessage("m-w2", WORKER, "Worker report two", 150),
    agentMessage("m-w3", WORKER, "Worker report three", 160),
    agentMessage("m-w4", WORKER, "Worker report four", 190),
  ],
);

const siblingTraffic = fixtureOf(
  "a sibling bot's messages and the sends to it",
  [
    opener(),
    agentMessage("m-sib-1", SIBLING, "Hello from the sibling", 20),
    assistant("t-reached", [reachedSend("s-reached", 100, SIBLING)], 105),
    assistant(
      "t-refused",
      [
        send("s-refused", 110, SIBLING, {
          status: "errored",
          error: "PRIVATE refusal detail",
        }),
      ],
      115,
    ),
    assistant(
      "t-failed",
      [
        send("s-failed", 120, SIBLING, {
          agentMessageReceipt: {
            receiverAgentId: SIBLING,
            messageId: "received-failed",
          },
          agentMessageDelivery: {
            targetHostId: "PRIVATE-host",
            eventId: "PRIVATE-event",
            state: "failed",
          },
        }),
      ],
      125,
    ),
    assistant(
      "t-expired",
      [
        send("s-expired", 130, SIBLING, {
          agentMessageDelivery: {
            targetHostId: "PRIVATE-host",
            eventId: "PRIVATE-event",
            state: "expired",
          },
        }),
      ],
      135,
    ),
    assistant(
      "t-open",
      [send("s-open", 140, SIBLING, { status: "streaming" })],
      145,
    ),
    assistant(
      "t-pair",
      [
        prose("pair-text-1", 150),
        reachedSend("s-pair-1", 151, SIBLING),
        call("pair-read", 152, {}),
        reachedSend("s-pair-2", 153, SIBLING),
      ],
      155,
    ),
    agentMessage("m-sib-2", SIBLING, "Again", 160),
    agentMessage("m-sib-3", SIBLING, "And again", 161),
  ],
  [
    completed("t-reached", 106),
    completed("t-refused", 116),
    completed("t-failed", 126),
    completed("t-expired", 136),
    completed("t-open", 146),
    completed("t-pair", 156),
  ],
);

const reactionMarkAndSend = oneTurn(
  "a slice with a reaction mark and a send to a bot",
  [
    call("react", 100, {
      toolName: "traycer_react",
      personReaction: { messageId: "m-person", emoji: "\u{1F44D}" },
    }),
    reachedSend("s-bot", 110, SIBLING),
  ],
  [],
);

const oldSteerWithoutRecord = oneTurn(
  "an old steer without a sender and without its record",
  [
    sendToPerson("tell-1", 100, {}),
    steerBlock({
      blockId: "steer-old",
      at: 110,
      messageId: "m-gone",
      senderAgentId: null,
      words: "Do the other thing",
    }),
    sendToPerson("tell-2", 120, {}),
  ],
  [],
);

const oldSteerWithRecord = oneTurn(
  "an old steer without a sender, with its record",
  [
    sendToPerson("tell-1", 100, {}),
    steerBlock({
      blockId: "steer-old",
      at: 110,
      messageId: "m-old",
      senderAgentId: null,
      words: "Do the other thing",
    }),
    steerBlock({
      blockId: "steer-old-agent",
      at: 115,
      messageId: "m-old-agent",
      senderAgentId: null,
      words: "From the sibling",
    }),
    sendToPerson("tell-2", 120, {}),
  ],
  [
    personMessage("m-old", doc("Do the other thing"), 110),
    agentMessage("m-old-agent", SIBLING, "From the sibling", 115),
  ],
);

const questions = fixtureOf(
  "questions answered, skipped and open",
  [
    opener(),
    assistant(
      "t-answered",
      [
        prose("q-text", 100),
        interviewBlock("iv-answered", 101, {
          outcome: "answered",
          answers: [
            {
              questionId: "iv-answered",
              question: "Which iv-answered?",
              values: ["One"],
              notes: null,
            },
          ],
        }),
      ],
      105,
    ),
    assistant(
      "t-skipped",
      [interviewBlock("iv-skipped", 110, { outcome: "skipped" })],
      115,
    ),
    assistant(
      "t-open",
      [interviewBlock("iv-open", 120, { status: "streaming" })],
      125,
    ),
  ],
  [completed("t-answered", 106), completed("t-skipped", 116)],
);

const approvals = fixtureOf(
  "approvals decided and open",
  [
    opener(),
    assistant(
      "t-decided",
      [
        approvalBlock("ap-yes", 100, {
          decision: { approved: true, reason: null },
        }),
        approvalBlock("ap-no", 101, {
          decision: { approved: false, reason: "Not now" },
        }),
      ],
      105,
    ),
    assistant("t-open", [approvalBlock("ap-open", 110, {})], 115),
  ],
  [completed("t-decided", 106)],
);

const failedTurn = oneTurn(
  "the turn's error without a routing notice",
  [prose("text-1", 100), errorBlock("err", 110)],
  [],
);

const routedTurn = oneTurn(
  "the turn's error with a routing notice",
  [prose("text-1", 100), routingNotice("notice", 105), errorBlock("err", 110)],
  [],
);

const reactions = fixtureOf(
  "reactions of the person and of the bot",
  [
    opener(),
    assistant(
      "t-1",
      [
        sendToPerson("tell-1", 100, {}),
        call("react", 110, {
          toolName: "traycer_react",
          personReaction: { messageId: "m-person", emoji: "\u{1F440}" },
        }),
      ],
      115,
    ),
    personMessage(
      "m-reaction",
      personReactionContent({
        onMessageId: "m-t-1",
        onBlockId: "tell-1",
        emoji: "\u{1F44D}",
      }),
      120,
    ),
  ],
  [completed("t-1", 116)],
);

const foldedEdits = oneTurn(
  "folded edits of one approval",
  [
    fileEdit("edit:file-change:0", 100, "a.ts", {
      request: {
        requestId: "req-perm",
        input: null,
        secret: null,
        settlement: null,
      },
    }),
    fileEdit("edit:file-change:1", 101, "b.ts", {}),
    fileEdit("other:file-change:0", 102, "c.ts", {}),
  ],
  [],
);

const artifacts = oneTurn(
  "artifacts from a stamped call and an artifact operation",
  [
    prose("text-1", 100),
    call("stamped", 110, {
      toolName: "WriteArtifact",
      artifact: ARTIFACT_STAMP,
    }),
    sendToPerson("tell-1", 115, {}),
    block("op", "artifact_operation", 120, {
      operation: "create",
      kind: "html",
      artifactId: "art-2",
      title: "Page",
      beforeHash: null,
      afterHash: null,
    }),
  ],
  [],
);

/** A `change` call of the dashboard's tool, with `more` of its input. */
function dashboardCall(
  blockId: string,
  at: number,
  more: Readonly<Record<string, string>>,
  extra: Raw,
): Raw {
  return call(blockId, at, {
    toolName: "mcp__traycer_a2a__traycer_dashboard",
    inputDetail: {
      kind: "fields",
      entries: Object.entries({ action: "change", ...more }).map(
        ([key, value]) => ({ key, label: `The ${key}`, value }),
      ),
    },
    ...extra,
  });
}

const dashboardPreviews = fixtureOf(
  "dashboard previews, and the dashboard's calls that show none",
  [
    opener(),
    assistant(
      "t-preview",
      [
        prose("text-1", 100),
        dashboardCall(
          "preview",
          110,
          { requestId: "request-1", edits: "PRIVATE edits" },
          {},
        ),
      ],
      115,
    ),
    assistant(
      "t-none",
      [
        dashboardCall("no-request", 120, { edits: "PRIVATE edits" }, {}),
        dashboardCall("null-request", 121, { requestId: "null" }, {}),
        dashboardCall(
          "refused",
          122,
          { requestId: "request-2" },
          { error: "PRIVATE error" },
        ),
        dashboardCall(
          "read",
          123,
          { action: "read", requestId: "request-2" },
          {},
        ),
      ],
      125,
    ),
    assistant(
      "t-lifted",
      [
        subagentCard("card", 130),
        dashboardCall(
          "lifted-preview",
          135,
          { requestId: "request-3" },
          { parentBlockId: "card" },
        ),
        sendToPerson("tell-1", 140, {}),
      ],
      145,
    ),
  ],
  [
    completed("t-preview", 116),
    completed("t-none", 126),
    completed("t-lifted", 146),
  ],
);

/** The card the host writes for a skill an agent's tool changed. */
export function skillCard(
  blockId: string,
  at: number,
  tool: "save" | "delete" | "reconcile",
  stamp: Raw,
): Raw {
  return call(blockId, at, {
    toolName: `traycer_${tool}_skill`,
    skillChange: {
      operation: tool === "delete" ? "delete" : "update",
      environmentId: "env-a",
      skillId: "skill-notes",
      version: `version-${blockId}`,
      name: "notes",
      waiting: false,
      ...stamp,
    },
  });
}

const skillChanges = fixtureOf(
  "skills changed, settled, and made and removed again",
  [
    opener(),
    assistant(
      "t-changed",
      [
        prose("text-1", 100),
        skillCard("waits", 110, "save", { waiting: true }),
        call("read-1", 111, {}),
        skillCard("settled", 112, "reconcile", {}),
        sendToPerson("tell-1", 115, {}),
        subagentCard("card", 116),
        {
          ...skillCard("lifted", 117, "save", { skillId: "skill-drafts" }),
          parentBlockId: "card",
        },
      ],
      120,
    ),
    // Joins the line the turn before it ended on.
    assistant(
      "t-settled",
      [skillCard("settled-alone", 130, "reconcile", { skillId: "skill-old" })],
      135,
    ),
    personMessage("m-person-2", doc("And now"), 140),
    assistant(
      "t-made-and-removed",
      [
        skillCard("made", 150, "save", { operation: "create" }),
        skillCard("removed", 151, "delete", {}),
      ],
      155,
    ),
  ],
  [
    completed("t-changed", 121),
    completed("t-settled", 136),
    completed("t-made-and-removed", 156),
  ],
);

const liftedSend = oneTurn(
  "a send lifted out of a subagent's card",
  [
    subagentCard("card", 100),
    prose("text-1", 105),
    sendToPerson("lifted", 110, { parentBlockId: "card" }),
  ],
  [],
);

const liftedAfterSteer = oneTurn(
  "a send lifted out of a subagent's card after a steer",
  [
    subagentCard("card", 100),
    steerBlock({
      blockId: "steer-1",
      at: 105,
      messageId: "m-s1",
      senderAgentId: WORKER,
      words: "Worker report",
    }),
    sendToPerson("lifted", 110, { parentBlockId: "card" }),
  ],
  [agentMessage("m-s1", WORKER, "Worker report", 105)],
);

const requestAnswer = fixtureOf(
  "a request answer by Traycer",
  [
    opener(),
    assistant("t-1", [sendToPerson("tell-1", 100, {})], 105),
    agentMessage("request-answer:req-1", SYSTEM, "The answer", 110),
    assistant(
      "t-2",
      [
        steerBlock({
          blockId: "steer-answer",
          at: 120,
          messageId: "request-answer:req-2",
          senderAgentId: SYSTEM,
          words: "Another answer",
        }),
        sendToPerson("tell-2", 130, {}),
      ],
      135,
    ),
    agentMessage("request-answer:req-2", SYSTEM, "Another answer", 120),
  ],
  [completed("t-1", 106), completed("t-2", 136)],
);

const greetingChat = fixtureOf(
  "a greeting turn followed by a system message",
  [
    agentMessage(botGreetingMessageId(CHAT_ID), SYSTEM, "PRIVATE greet", 10),
    assistant("t-greet", [prose("text-1", 100), errorBlock("err", 110)], 115),
    agentMessage("m-system", SYSTEM, "PRIVATE system words", 120),
    assistant(
      "t-after",
      [
        steerBlock({
          blockId: "steer-sys",
          at: 130,
          messageId: "m-system-steer",
          senderAgentId: SYSTEM,
          words: "PRIVATE sys",
        }),
        errorBlock("err-after", 140),
      ],
      145,
    ),
    agentMessage("m-system-steer", SYSTEM, "PRIVATE sys", 130),
  ],
  [completed("t-greet", 116), completed("t-after", 146)],
);

const greeting: FocusedFixture = {
  ...greetingChat,
  drawnButHidden: ["assistant:t-greet"],
};

const recoveryReply: FocusedFixture = {
  ...oneTurn(
    "a recovery reply",
    [
      block("recovery", "text", 100, {
        text: "Recovered words",
        providerNotice: null,
        externalReply: { sendId: "send-1", status: "posted" },
      }),
      call("read-1", 110, {}),
    ],
    [],
  ),
  declined: { "t-1": "whole-row" },
};

const twoRecordTurn = fixtureOf(
  "a turn of two assistant records",
  [
    opener(),
    agentMessage("m-s1", SIBLING, "Sibling steer", 105),
    assistant(
      "t-1",
      [
        sendToPerson("tell-1", 100, {}),
        steerBlock({
          blockId: "steer-1",
          at: 105,
          messageId: "m-s1",
          senderAgentId: SIBLING,
          words: "Sibling steer",
        }),
      ],
      110,
    ),
    messageSchema.parse({
      ...assistant(
        "t-1",
        [prose("text-2", 120), sendToPerson("tell-2", 130, {})],
        140,
      ),
      messageId: "m-t-1-second",
    }),
  ],
  [completed("t-1", 141)],
);

/** An HTML card the host wrote into the turn after `timestamp`'s work. */
function htmlCard(blockId: string, at: number): Raw {
  return block(blockId, "artifact_operation", at, {
    operation: "create",
    kind: "html",
    artifactId: blockId,
    title: "Page",
    beforeHash: null,
    afterHash: null,
  });
}

function command(blockId: string, at: number): Raw {
  return block(blockId, "command", at, {
    command: "echo PRIVATE",
    cwd: null,
    exitCode: 0,
  });
}

const lateCardAfterCall = oneTurn(
  "a late card after the call that wrote it",
  [call("read-1", 1, {}), sendToPerson("tell-1", 5, {}), htmlCard("card", 2)],
  [],
);

const lateCardBeforeText = oneTurn(
  "a late card before the closing text",
  [
    prose("text-1", 11),
    sendToPerson("tell-1", 12, {}),
    command("command-1", 13),
    htmlCard("card", 5),
  ],
  [],
);

const sweptCard: FocusedFixture = {
  ...oneTurn(
    "a swept card later than every block",
    [
      sendToPerson("tell-1", 1, {}),
      command("command-1", 2),
      interviewBlock("iv", 3, {
        outcome: "answered",
        answers: [
          {
            questionId: "iv",
            question: "Which iv?",
            values: ["One"],
            notes: null,
          },
        ],
      }),
      htmlCard("artifact-create-sweep:1", 50),
    ],
    [],
  ),
  mayDrawInOtherOrder: ["t-1"],
};

const lateCardBesideLift = oneTurn(
  "a late card beside a subagent's lifted send",
  [
    call("read-1", 1, {}),
    subagentCard("sub", 5),
    sendToPerson("lifted", 6, { parentBlockId: "sub" }),
    htmlCard("card", 2),
  ],
  [],
);

const orphanedAgentSteer = oneTurn(
  "an agent's steer whose record is gone",
  [
    sendToPerson("tell-1", 100, {}),
    steerBlock({
      blockId: "steer-lost",
      at: 110,
      messageId: "m-lost",
      senderAgentId: SIBLING,
      words: "Words only the block has",
    }),
    sendToPerson("tell-2", 120, {}),
  ],
  [],
);

function setupEvent(
  eventId: string,
  type: string,
  timestamp: number,
): ChatEvent {
  return chatEventSchema.parse({
    ...event(eventId, type, "t-setup", timestamp),
    turnId: null,
    metadata: { workspacePath: "repo-a" },
  });
}

const CUT = 500;

const convertedChat: FocusedFixture = {
  ...fixtureOf(
    "a converted chat, folded before its cut",
    [
      personMessage("m-old-person", doc("Before bots"), 10),
      agentMessage("m-old-steer", WORKER, "Old worker report", 120),
      assistant(
        "t-old",
        [
          prose("old-text", 100),
          sendToPerson("old-tell", 110, {}),
          steerBlock({
            blockId: "old-steer",
            at: 120,
            messageId: "m-old-steer",
            senderAgentId: WORKER,
            words: "Old worker report",
          }),
          reachedSend("old-to-sibling", 130, SIBLING),
          errorBlock("old-err", 140),
        ],
        150,
      ),
      personMessage("m-first-new", doc("Since bots"), CUT),
      assistant(
        "t-new",
        [
          prose("new-text", 510),
          reachedSend("new-to-sibling", 520, SIBLING),
          sendToPerson("new-tell", 530, {}),
        ],
        540,
      ),
    ],
    [
      setupEvent("e-setup-1", "setup.running", 160),
      setupEvent("e-setup-2", "setup.failed", 170),
      completed("t-old", 180),
      completed("t-new", 550),
    ],
  ),
  cut: CUT,
  declined: { "t-old": "unknown" },
};

/** Words with a node and an attribute a rich-text copy would drop. */
function richDoc(words: string) {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { draft: "kept" },
        content: [{ type: "text", text: words }],
      },
      { type: "unknownWidget", attrs: { note: "kept" } },
    ],
  };
}

function richSteer(blockId: string, at: number, messageId: string): Raw {
  return block(blockId, "steer", at, {
    queueItemId: `q-${blockId}`,
    messageId,
    content: richDoc(blockId),
    mode: "safe_point",
    sender: PERSON,
  });
}

const personContent = fixtureOf(
  "a person's message and steers, with content no copy may drop",
  [
    personMessage("m-rich", richDoc("Go"), 10),
    personMessage("m-rich-steer", richDoc("steer-kept"), 110),
    assistant(
      "t-1",
      [
        sendToPerson("tell-1", 100, {}),
        richSteer("steer-kept", 110, "m-rich-steer"),
        richSteer("steer-lost", 120, "m-rich-lost"),
        sendToPerson("tell-2", 130, {}),
      ],
      140,
    ),
  ],
  [completed("t-1", 141)],
);

/** A settled question whose answer never reached the agent. */
function undelivered(blockId: string, at: number, extra: Raw): Raw {
  return interviewBlock(blockId, at, {
    delivery: {
      deliveryId: `delivery-${blockId}`,
      status: "failed",
      retryable: true,
      generation: 1,
    },
    settlement: { settlementId: `settlement-${blockId}`, source: "gui" },
    ...extra,
  });
}

const failedAnswerDelivery = oneTurn(
  "question cards whose answers failed to deliver",
  [
    undelivered("iv-answered", 100, {
      outcome: "answered",
      answers: [
        {
          questionId: "iv-answered",
          question: "Which iv-answered?",
          values: ["One", "Something typed"],
          notes: null,
        },
      ],
    }),
    undelivered("iv-skipped", 110, { outcome: "skipped" }),
  ],
  [],
);

function fullQuestion(id: string): Raw {
  return {
    questionId: id,
    question: `Which ${id}?`,
    header: `Header ${id}`,
    options: [
      { label: "One", description: `First of ${id}`, preview: "" },
      { label: "Two", description: `Second of ${id}`, preview: "" },
    ],
    multiSelect: false,
  };
}

const waitingFullQuestion = oneTurn(
  "a waiting question that opens the full card",
  [
    interviewBlock("iv-full", 100, {
      status: "streaming",
      questions: [fullQuestion("first"), fullQuestion("second")],
    }),
  ],
  [],
);

export const FOCUSED_FIXTURES: readonly FocusedFixture[] = [
  oneTurn(
    "a browser shortcut between private tool steps",
    [
      call("read", 100, {}),
      block("browser", "text", 110, {
        text: "Browser · Primary",
        providerNotice: null,
        browserSession: {
          hostId: "studio",
          sessionId: "trail",
          tabId: "map",
          profile: "primary",
          title: "Trail map",
        },
      }),
      prose("work", 120),
    ],
    [],
  ),
  workerSteers,
  siblingTraffic,
  reactionMarkAndSend,
  oldSteerWithoutRecord,
  oldSteerWithRecord,
  questions,
  approvals,
  failedTurn,
  routedTurn,
  reactions,
  foldedEdits,
  artifacts,
  dashboardPreviews,
  { ...skillChanges, drawnButHidden: ["assistant:t-made-and-removed"] },
  liftedSend,
  liftedAfterSteer,
  requestAnswer,
  greeting,
  recoveryReply,
  twoRecordTurn,
  lateCardAfterCall,
  lateCardBeforeText,
  sweptCard,
  lateCardBesideLift,
  orphanedAgentSteer,
  convertedChat,
  personContent,
  failedAnswerDelivery,
  waitingFullQuestion,
];

// ---------------------------------------------------------------------------
// A greeting turn and what ends it
// ---------------------------------------------------------------------------

export const OTHER_AGENT = "agent-elsewhere";

/** A new bot's chat whose greeting turn is ended by `third`. */
function greetingEndedBy(third: Message): {
  readonly messages: readonly Message[];
  readonly events: readonly ChatEvent[];
} {
  return {
    messages: [
      agentMessage(botGreetingMessageId(CHAT_ID), SYSTEM, "PRIVATE greet", 10),
      assistant(
        "t-greet",
        [sendToPerson("hello", 100, {}), errorBlock("err-greet", 110)],
        115,
      ),
      third,
      assistant("t-failed", [errorBlock("err-failed", 130)], 135),
      personMessage("m-next", doc("Try again"), 140),
      assistant("t-told", [sendToPerson("tell", 150, {})], 155),
    ],
    events: [
      completed("t-greet", 116),
      completed("t-failed", 136),
      completed("t-told", 156),
    ],
  };
}

export const GREETING_ENDS = [
  {
    name: "a sibling bot's message",
    rowClass: "exchange",
    thirdId: "m-third",
    chat: greetingEndedBy(agentMessage("m-third", SIBLING, "Hi", 120)),
  },
  {
    name: "another agent's message",
    rowClass: "exchange",
    thirdId: "m-third",
    chat: greetingEndedBy(agentMessage("m-third", OTHER_AGENT, "Hi", 120)),
  },
  {
    name: "a person's reaction",
    rowClass: "decoration",
    thirdId: "m-third",
    chat: greetingEndedBy(
      personMessage(
        "m-third",
        personReactionContent({
          onMessageId: "m-t-greet",
          onBlockId: "hello",
          emoji: "\u{1F44D}",
        }),
        120,
      ),
    ),
  },
];

// ---------------------------------------------------------------------------
// The reduced chat
// ---------------------------------------------------------------------------

export interface ReducedTurn {
  readonly turnKey: string;
  /** `null` for a turn the rule does not check, one before the cut. */
  readonly turn: FocusedCheckedTurn | null;
  /** The turn's rows as the whole chat projects them. */
  readonly rows: readonly TranscriptRowDescriptor[];
  readonly body:
    | FocusedTurnBody
    | FocusedTurnDeclined
    | { readonly declined: "unknown" };
}

/** Each turn of a chat with the body the focused view makes of it. */
export function focusedTurns(
  messages: readonly Message[],
  events: readonly ChatEvent[],
  cut: number | null,
): readonly ReducedTurn[] {
  const rows = projectTranscriptRows({
    messages,
    events,
    activeTurnId: null,
    chatId: CHAT_ID,
  });
  const { checked } = focusedRowClasses(rows, messages, events, cut);
  return Array.from(checked, ([turnKey, turn]) => {
    if (turn === "unknown") {
      return { turnKey, turn: null, rows: [], body: { declined: "unknown" } };
    }
    return {
      turnKey,
      turn,
      rows: rows.filter(
        (row) =>
          (row.source.kind === "assistant-slice" ||
            row.source.kind === "steer") &&
          row.source.turnKey === turnKey,
      ),
      body: focusedTurnBody({
        turnKey,
        slices: turn.slices,
        records: turn.records,
        steeredUsers: turn.steeredUsers,
        events: turn.events,
        outside: turn.outside,
        models: turn.models,
        live: false,
      }),
    };
  });
}

export interface ReducedChat {
  readonly messages: readonly Message[];
  readonly events: readonly ChatEvent[];
  readonly reducedTurns: readonly string[];
  readonly declined: Readonly<Record<string, string>>;
}

/** The chat as the focused view is sent it: every turn's body in its place. */
export function reduceChat(
  messages: readonly Message[],
  events: readonly ChatEvent[],
  cut: number | null,
): ReducedChat {
  const copies = new Map<string, Message>();
  const whole = new Set<string>();
  const replacedEvents = new Map<string, ChatEvent | null>();
  const reducedTurns: string[] = [];
  const declined: Record<string, string> = {};
  for (const { turnKey, turn, body } of focusedTurns(messages, events, cut)) {
    if ("declined" in body) {
      declined[turnKey] = body.declined;
      for (const record of turn?.records ?? []) whole.add(record.messageId);
      for (const id of turn?.steeredUsers.keys() ?? []) whole.add(id);
      continue;
    }
    reducedTurns.push(turnKey);
    for (const record of body.records) {
      copies.set(record.messageId, messageSchema.parse(record));
    }
    for (const original of turn?.events ?? []) {
      replacedEvents.set(original.eventId, null);
    }
    for (const copy of body.events) {
      replacedEvents.set(copy.eventId, chatEventSchema.parse(copy));
    }
  }
  return {
    messages: messages.map((message) => {
      const copy = copies.get(message.messageId);
      if (copy !== undefined) return copy;
      if (
        whole.has(message.messageId) ||
        message.role !== "user" ||
        (cut !== null && message.timestamp < cut)
      ) {
        return message;
      }
      const person = personRecordCopy(message);
      return person === null ? message : messageSchema.parse(person);
    }),
    events: events.flatMap((original) => {
      const copy = replacedEvents.get(original.eventId);
      if (copy === undefined) return [original];
      return copy === null ? [] : [copy];
    }),
    reducedTurns,
    declined,
  };
}

/**
 * For each reduced turn, the row digests the body's helper gives (`actual`)
 * and those of the rows the served records project to, under the whole rows'
 * context (`expected`), by row id.
 */
export function reducedRowDigests(
  messages: readonly Message[],
  events: readonly ChatEvent[],
  cut: number | null,
): {
  readonly actual: Readonly<Record<string, string | undefined>>;
  readonly expected: Readonly<Record<string, string | undefined>>;
} {
  const actual: Record<string, string | undefined> = {};
  const expected: Record<string, string | undefined> = {};
  for (const { rows, body } of focusedTurns(messages, events, cut)) {
    if ("declined" in body) continue;
    const served = new Map(
      projectTranscriptRows({
        messages: body.records,
        events: body.events,
        activeTurnId: null,
        chatId: CHAT_ID,
      }).map((row) => [row.rowId, row.source]),
    );
    const digests = transcriptRowBodyDigests(
      rows.flatMap((row) => {
        const source = served.get(row.rowId);
        return source === undefined ? [] : [{ ...row, source }];
      }),
      { messages: body.records, events: body.events },
    );
    const bodies = focusedRowBodies(rows, body);
    for (const row of rows) {
      actual[row.rowId] = bodies?.get(row.rowId)?.bodyDigest;
      // A row the served records do not project reads "missing", never equal.
      expected[row.rowId] = digests.get(row.rowId) ?? "missing";
    }
  }
  return { actual, expected };
}

// ---------------------------------------------------------------------------
// What the app draws of a chat
// ---------------------------------------------------------------------------

const DISPLAY_CONTEXT: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Assistant",
    providerLabel: "Provider",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: (_harness, effort) => effort,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

export interface DrawnView {
  /** The rows the projection keeps, before lines join across rows. */
  readonly projectedIds: readonly string[];
  /** Every drawn row, as a person sees it, and their ids. */
  readonly rows: readonly unknown[];
  readonly joinedIds: readonly string[];
  /** The reaction marks the chat's rows pair into. */
  readonly marks: unknown;
}

export function drawnView(
  messages: readonly Message[],
  events: readonly ChatEvent[],
  peers: CourierExchangePeers,
  cut: number | null,
): DrawnView {
  const rendered = renderedRows(messages, events);
  // The app draws a converted chat's old part classic, whole.
  const isOld = (row: ChatMessage): boolean =>
    cut !== null && row.createdAt < cut;
  const old = rendered.filter(isOld);
  const projected = projectCourierTranscript({
    exchangePeers: peers,
    messages: rendered.filter((row) => !isOld(row)),
    judgingApprovalIds: new Set(),
  });
  const joined = [...old, ...joinCourierLinesAcrossRows(projected, () => true)];
  return {
    projectedIds: [...old, ...projected].map((row) => row.id),
    rows: joined.map(drawnRow),
    joinedIds: joined.map((row) => row.id),
    marks: pairCourierReactions(rendered),
  };
}

/** The chat's rows as the app builds them, before the focused view projects them. */
export function renderedRows(
  messages: readonly Message[],
  events: readonly ChatEvent[],
): readonly ChatMessage[] {
  const input: RenderedMessagesInput = {
    messages: [...messages],
    events: [...events],
    rowContext: {},
    pendingUserMessages: [],
    withdrawnMessageId: null,
    liveAssistantMessage: null,
    activeTurn: null,
    runStatus: "idle",
    setupCardWindows: [],
    epicId: "epic-1",
    ownerId: CHAT_ID,
    ownerKind: "chat",
    viewTabId: "tab-1",
  };
  const { result, unmount } = renderHook(() =>
    useRenderedMessages(input, DISPLAY_CONTEXT),
  );
  const rendered = result.current;
  unmount();
  return rendered;
}

function drawnRow(row: ChatMessage): unknown {
  const fromPerson = row.role === "user" && row.agentSenderInfo === null;
  // Details open from a bubble of the bot's own words.
  const hasBubble = row.segments.some(isReplyBubble);
  // Traycer's own rows never draw their message's words: an answer is drawn
  // from the request's block. Nor does a row drawn as a line, which names who
  // wrote to the bot (`CourierBotExchangeLine`).
  const exchange = courierExchangeOf(row);
  const drawsNoWords =
    exchange !== null || row.agentSenderInfo?.agentId === SYSTEM;
  return {
    id: row.id,
    persistentMessageId: row.persistentMessageId,
    role: row.role,
    content: drawsNoWords ? null : row.content,
    structuredContent: fromPerson ? row.structuredContent : null,
    createdAt: row.createdAt,
    sentAt: row.sentAt,
    completedAt: row.completedAt,
    stopped: row.stopped,
    runState: row.runState,
    steerBadge: row.steerBadge,
    manualRungAnchorId: row.manualRungAnchorId,
    routingSettledNoticeId: row.routingSettledNoticeId,
    agentSenderId: row.agentSenderInfo?.agentId,
    assistantMeta: hasBubble ? row.assistantMeta : null,
    exchange,
    segments: drawsNoWords
      ? []
      : row.segments.map((segment) => drawnSegment(row, segment)),
  };
}

function drawnSegment(row: ChatMessage, segment: MessageSegment): unknown {
  return {
    id: segment.id,
    kind: segment.kind,
    card: courierExchangeOf(segment) === null ? drawnCard(row, segment) : null,
    time: courierSegmentTime(segment),
    quote: courierSegmentQuote(segment),
    exchange: courierExchangeOf(segment),
    documents: courierDocumentsOf(segment),
    skills: courierSkillChangesOf(segment),
    liftedFrom: courierLiftedSendCard(segment),
    opensRun: courierLineOpensRun(segment),
    // What a person's reaction to this bubble names.
    record: isReplyBubble(segment)
      ? (row.sendRecordIds?.get(segment.id) ?? row.persistentMessageId)
      : null,
  };
}

/** What `CourierAnsweredQuestionCard` draws. */
function answeredCard(segment: InterviewSegment): unknown {
  const model = answeredQuestionModel(segment);
  return {
    status: segment.status,
    forkedWithoutAnswer: segment.forkedWithoutAnswer,
    outcome: model.outcome,
    unpaged: unpagedAnswer(model),
    pages: model.pages.map((page) => ({
      question: page.question.question,
      options: page.question.options.map((option) => option.label),
      picked: page.selectedOptionIndices,
      typed: typedAnswer(page),
    })),
  };
}

/** What the tool card draws. */
function toolCard(segment: ToolSegment): unknown {
  return {
    parentId: segment.parentId,
    status: segment.status,
    isStreaming: segment.isStreaming,
    endState: segment.endState,
    stopped: segment.stopped,
    requestId: segment.request?.requestId,
    artifact:
      segment.artifact === null
        ? null
        : {
            artifactId: segment.artifact.artifactId,
            title: segment.artifact.title,
          },
    skillChange: segment.skillChange,
    dashboardPreview: dashboardPreviewCall(segment),
    sandbox: segment.sandbox,
    sandboxSetupProposal: segment.sandboxSetupProposal,
    connectorProposal: segment.connectorProposal,
    triggerProposal: segment.triggerProposal,
    deferredTriggerProposal: segment.deferredTriggerProposal,
  };
}

/** The fields of a segment its card draws. */
function drawnCard(row: ChatMessage, segment: MessageSegment): unknown {
  switch (segment.kind) {
    case "text":
      return segment;
    case "tool":
      return toolCard(segment);
    case "interview":
      return answeredCard(segment);
    case "approval":
      return {
        toolName: segment.toolName,
        decision: segment.decision,
        requestId: segment.request?.requestId,
      };
    case "file_change":
      return {
        filePath: segment.filePath,
        operation: segment.operation,
        requestId: segment.request?.stamp.requestId,
        paths: segment.request?.paths,
      };
    case "error":
      // The settled routing card absorbs the error's words.
      return row.routingSettledNoticeId === undefined ? segment.message : null;
    case "provider_notice":
      // The unchecked-command line draws only the command.
      if (isUncheckedCommandNotice(segment.id)) {
        return { command: uncheckedCommandOf(segment.message) };
      }
      return {
        tone: segment.tone,
        title: segment.title,
        message: segment.message,
        receipt: segment.receipt?.steps,
      };
    case "artifact_operation":
      return {
        operation: segment.operation,
        artifactKind: segment.artifactKind,
        artifactId: segment.artifactId,
        title: segment.title,
        changedAt: segment.changedAt,
      };
    default:
      return segment;
  }
}
