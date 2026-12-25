import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  contentBlockSchema,
  type ContentBlock,
} from "@traycer/protocol/persistence/epic/content-blocks";
import {
  chatRunSettingsSchema,
  type ChatRunSettings,
} from "@traycer/protocol/persistence/epic/foundation";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";

export const sampleUserId = "sample-person";
/** Whose messages the sample's are while nobody is signed in. */
export const sampleProfile = {
  userId: sampleUserId,
  userName: "You",
  email: "",
};
export const sampleModel = "claude-opus-5-6";

export const sampleSettings: ChatRunSettings = chatRunSettingsSchema.parse({
  harnessId: "claude",
  model: sampleModel,
  permissionMode: "auto",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
});

type AssistantMessage = Extract<Message, { role: "assistant" }>;
export type UserMessage = Extract<Message, { role: "user" }>;

function parsed<Type extends ContentBlock["type"]>(
  type: Type,
  fields: object,
): Extract<ContentBlock, { type: Type }> {
  const block = contentBlockSchema.parse({
    type,
    blockId: "",
    status: "completed",
    timestamp: 0,
    ...fields,
  });
  if (!isType(block, type)) throw new Error(`Not a ${type} block.`);
  return block;
}
function isType<Type extends ContentBlock["type"]>(
  block: ContentBlock,
  type: Type,
): block is Extract<ContentBlock, { type: Type }> {
  return block.type === type;
}

// Each record is a copy of one the schema parsed: a long history costs no
// parsing, and every copy keeps the key order the index digests depend on.
const textBlock = parsed("text", { text: "", providerNotice: null });
const toolBlock = parsed("tool_call", { toolName: "", error: null });
const commandBlock = parsed("command", {
  command: "",
  cwd: null,
  exitCode: 0,
});
const turn = messageSchema.parse({
  role: "assistant",
  messageId: "template",
  sender: {
    type: "agent",
    harnessId: "claude",
    agentId: sampleModel,
    displayName: null,
    reply: { expectsReply: false },
    inReplyTo: null,
  },
  blocks: [],
  startedAt: 0,
  timestamp: 0,
  turnId: "template",
  blocksVersion: 1,
  usage: null,
  reasoningEffort: null,
  serviceTier: null,
  envCredentialVar: null,
  imageResolutions: [],
});
const person = messageSchema.parse({
  role: "user",
  messageId: "template",
  sender: { type: "user", userId: sampleUserId },
  message: { kind: "user", content: { type: "doc" }, browserAnnotations: [] },
  timestamp: 0,
  sessionAnchor: null,
});

export function text(id: string, at: number, value: string): ContentBlock {
  return { ...textBlock, blockId: id, timestamp: at, text: value };
}

export function toolCall(
  id: string,
  at: number,
  name: string,
  summary: string,
): ContentBlock {
  return {
    ...toolBlock,
    blockId: id,
    timestamp: at,
    toolName: name,
    inputSummary: summary,
    startedAt: at,
    endedAt: at + 400,
  };
}

export function command(id: string, at: number, line: string): ContentBlock {
  return { ...commandBlock, blockId: id, timestamp: at, command: line };
}

/** What a bot sends the person: the only prose of its a Focused chat shows. */
export function personMessage(message: string) {
  return {
    receiverAgentId: COURIER_PERSON_RECIPIENT,
    message,
    responseId: null,
    expectReply: false,
  };
}

export const sendTool = "traycer_send_message";

export function botMessage(
  id: string,
  at: number,
  message: string,
): ContentBlock {
  return {
    ...toolBlock,
    blockId: id,
    timestamp: at,
    toolName: sendTool,
    agentMessageSend: personMessage(message),
    startedAt: at,
    endedAt: at,
  };
}

export function turnRecord(
  turnId: string,
  startedAt: number,
  endedAt: number,
  blocks: readonly ContentBlock[],
): AssistantMessage {
  if (turn.role !== "assistant") throw new Error("Not a turn.");
  return {
    ...turn,
    messageId: `${turnId}:record`,
    turnId,
    startedAt,
    timestamp: endedAt,
    blocks: [...blocks],
  };
}

export function personRecord(
  messageId: string,
  at: number,
  content: JsonContent,
): UserMessage {
  if (person.role !== "user") throw new Error("Not a person's message.");
  return {
    ...person,
    messageId,
    timestamp: at,
    message: { kind: "user", content, browserAnnotations: [] },
  };
}

/** What tells an agent that the person answered its request. */
export function answerRecord(requestId: string, at: number): UserMessage {
  if (person.role !== "user") throw new Error("Not a person's message.");
  const sender = {
    agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
    reply: { expectsReply: false as const },
  };
  return {
    ...person,
    messageId: `request-answer:${requestId}`,
    timestamp: at,
    sender: {
      type: "agent",
      harnessId: "claude",
      displayName: null,
      inReplyTo: null,
      ...sender,
    },
    message: {
      kind: "agent",
      content: paragraphs("The person answered."),
      fromAgentId: sender.agentId,
      senderTitle: null,
      senderHarnessId: null,
      reply: sender.reply,
    },
  };
}

export function paragraphs(value: string): JsonContent {
  return {
    type: "doc",
    content: value.split("\n").map((line) => ({
      type: "paragraph",
      content: line === "" ? [] : [{ type: "text", text: line }],
    })),
  };
}

export function activeTurn(
  turnId: string,
  userMessageId: string,
  at: number,
): ChatActiveTurn {
  return {
    turnId,
    userMessageId,
    status: "running",
    harnessId: "claude",
    model: sampleModel,
    profileId: null,
    agentMode: "regular",
    sameTurnSteeringSupported: true,
    startedAt: at,
    updatedAt: at,
    reasoningEffort: null,
    serviceTier: null,
  };
}
