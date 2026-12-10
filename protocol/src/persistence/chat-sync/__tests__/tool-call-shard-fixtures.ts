import { getRecordSchema } from "@traycer/protocol/framework/index";
import { CHAT_SYNC_SCHEMA_VERSION } from "@traycer/protocol/persistence/chat-sync/version";
import { contentBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import type { ToolCallBlock } from "@traycer/protocol/persistence/epic/content-blocks";
import { persistenceRecordRegistry } from "@traycer/protocol/persistence/registry";
import { z } from "zod";

const registeredChatShardSchema = getRecordSchema(
  persistenceRecordRegistry,
  "chat-shard",
  "latest",
);

/** A completed tool-call block at the live schema; `stamps` overrides fields. */
export function completedToolCall(
  toolName: string,
  stamps: Record<string, unknown>,
): ToolCallBlock {
  const call = contentBlockSchema.parse({
    type: "tool_call",
    blockId: "block-1",
    status: "completed",
    timestamp: 5,
    toolName,
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    managedCommand: null,
    progress: null,
    backgroundOutput: null,
    startedAt: 4,
    endedAt: 5,
    backgroundTask: false,
    stopped: false,
    imageResults: [],
    ...stamps,
  });
  if (call.type !== "tool_call") {
    throw new Error("expected a tool call block");
  }
  return call;
}

/** A message shard at the current record version holding one assistant row with `block`. */
export function shardWithBlock(block: ToolCallBlock) {
  return registeredChatShardSchema.parse({
    schemaVersion: CHAT_SYNC_SCHEMA_VERSION,
    chatId: "chat-1",
    section: "messages",
    messages: [
      {
        role: "assistant",
        messageId: "assistant-1",
        sender: {
          type: "agent",
          harnessId: "claude",
          agentId: "agent-1",
          displayName: "Coder",
          reply: { expectsReply: false },
          inReplyTo: null,
        },
        blocks: [block],
        startedAt: 1_700_000_000_000,
        timestamp: 1_700_000_000_001,
        turnId: "turn-1",
        usage: null,
        reasoningEffort: null,
        serviceTier: null,
        envCredentialVar: null,
        imageResolutions: [],
      },
    ],
    events: [],
    hostPrivate: null,
  });
}

/** The first block of a published shard's first message, as stored bytes. */
export function publishedBlock(
  published: Record<string, unknown>,
): Record<string, unknown> {
  const rawMessage = z
    .record(z.string(), z.unknown())
    .parse(z.array(z.unknown()).parse(published.messages)[0]);
  return z
    .record(z.string(), z.unknown())
    .parse(z.array(z.unknown()).parse(rawMessage.blocks)[0]);
}
