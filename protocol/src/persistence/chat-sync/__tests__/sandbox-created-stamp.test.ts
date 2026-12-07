import { describe, expect, it } from "vitest";
import { getRecordSchema } from "@traycer/protocol/framework/index";
import { definePreservedVariant } from "@traycer/protocol/persistence/chat-sync/passthrough";
import {
  chatShardReaderSchema,
  encodeChatShard,
  serializeChatShard,
} from "@traycer/protocol/persistence/chat-sync/shard";
import { CHAT_SYNC_SCHEMA_VERSION } from "@traycer/protocol/persistence/chat-sync/version";
import {
  contentBlockSchema,
  toolCallBlockSchemaPreSandbox,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { persistenceRecordRegistry } from "@traycer/protocol/persistence/registry";
import { z } from "zod";

const STAMP = {
  sandboxId: "sandbox-1",
  hostId: "host-1",
  name: "Build machine",
  os: "linux",
  cpus: 4,
  memoryMb: 8192,
} as const;

const registeredChatShardSchema = getRecordSchema(
  persistenceRecordRegistry,
  "chat-shard",
  "latest",
);

describe("sandbox creation stamp in chat-sync 1.17", () => {
  it("publishes the stamp at 1.17 or later and keeps it in an older reader's raw block", () => {
    const call = contentBlockSchema.parse({
      type: "tool_call",
      blockId: "block-1",
      status: "completed",
      timestamp: 5,
      toolName: "traycer_sandbox_create",
      inputSummary: null,
      inputDetail: null,
      taskTodoItems: null,
      error: null,
      agentMessageSend: null,
      managedCommand: null,
      sandbox: STAMP,
      progress: null,
      backgroundOutput: null,
      startedAt: 4,
      endedAt: 5,
      backgroundTask: false,
      stopped: false,
      imageResults: [],
    });
    if (call.type !== "tool_call") {
      throw new Error("expected a tool call block");
    }
    const shard = registeredChatShardSchema.parse({
      schemaVersion: CHAT_SYNC_SCHEMA_VERSION,
      chatId: "chat-sandbox-1",
      section: "messages",
      messages: [
        {
          role: "assistant",
          messageId: "assistant-sandbox-1",
          sender: {
            type: "agent",
            harnessId: "claude",
            agentId: "agent-1",
            displayName: "Coder",
            reply: { expectsReply: false },
            inReplyTo: null,
          },
          blocks: [call],
          startedAt: 1_700_000_000_000,
          timestamp: 1_700_000_000_001,
          turnId: "turn-sandbox-1",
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

    const published = encodeChatShard(shard);
    const reloaded = chatShardReaderSchema.parse(
      JSON.parse(serializeChatShard(shard)),
    );
    const reloadedMessage = reloaded.messages[0]?.value;
    if (reloadedMessage?.role !== "assistant") {
      throw new Error("expected the chat-sync assistant message");
    }
    const reloadedCall = reloadedMessage.blocks[0]?.value;
    if (reloadedCall?.type !== "tool_call") {
      throw new Error("expected the chat-sync tool call");
    }
    // The stamp came in at 1.17; a later line still publishes it.
    expect(CHAT_SYNC_SCHEMA_VERSION.minor).toBeGreaterThanOrEqual(17);
    expect(reloadedCall.sandbox).toEqual(STAMP);
    expect(published).toMatchObject({
      schemaVersion: CHAT_SYNC_SCHEMA_VERSION,
      messages: [{ blocks: [{ sandbox: STAMP }] }],
    });

    const rawMessage = z
      .record(z.string(), z.unknown())
      .parse(z.array(z.unknown()).parse(published.messages)[0]);
    const rawBlock = z
      .record(z.string(), z.unknown())
      .parse(z.array(z.unknown()).parse(rawMessage.blocks)[0]);
    const olderBlockReader = definePreservedVariant({
      discriminant: "type",
      knownVariants: ["tool_call"],
      knownSchema: toolCallBlockSchemaPreSandbox,
      label: "content block",
    });
    const oldView = olderBlockReader.parse(rawBlock);

    expect(oldView.value).not.toHaveProperty("sandbox");
    expect(oldView.raw).toMatchObject({ sandbox: STAMP });
    expect(z.encode(olderBlockReader, oldView)).toMatchObject({
      sandbox: STAMP,
    });
  });
});
