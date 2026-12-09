import { describe, expect, it } from "vitest";
import { definePreservedVariant } from "@traycer/protocol/persistence/chat-sync/passthrough";
import {
  chatShardReaderSchema,
  encodeChatShard,
  serializeChatShard,
} from "@traycer/protocol/persistence/chat-sync/shard";
import { CHAT_SYNC_SCHEMA_VERSION } from "@traycer/protocol/persistence/chat-sync/version";
import { toolCallBlockSchemaPreSandbox } from "@traycer/protocol/persistence/epic/content-blocks";
import { z } from "zod";
import {
  completedToolCall,
  publishedBlock,
  shardWithBlock,
} from "./tool-call-shard-fixtures";

const STAMP = {
  sandboxId: "sandbox-1",
  hostId: "host-1",
  name: "Build machine",
  os: "linux",
  cpus: 4,
  memoryMb: 8192,
} as const;

describe("sandbox creation stamp in chat-sync", () => {
  it("publishes the stamp and keeps it in an older reader's raw block", () => {
    const shard = shardWithBlock(
      completedToolCall("traycer_sandbox_create", { sandbox: STAMP }),
    );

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
    expect(reloadedCall.sandbox).toEqual(STAMP);
    expect(published).toMatchObject({
      schemaVersion: CHAT_SYNC_SCHEMA_VERSION,
      messages: [{ blocks: [{ sandbox: STAMP }] }],
    });

    const olderBlockReader = definePreservedVariant({
      discriminant: "type",
      knownVariants: ["tool_call"],
      knownSchema: toolCallBlockSchemaPreSandbox,
      label: "content block",
    });
    const oldView = olderBlockReader.parse(publishedBlock(published));

    expect(oldView.value).not.toHaveProperty("sandbox");
    expect(oldView.raw).toMatchObject({ sandbox: STAMP });
    expect(z.encode(olderBlockReader, oldView)).toMatchObject({
      sandbox: STAMP,
    });
  });
});
