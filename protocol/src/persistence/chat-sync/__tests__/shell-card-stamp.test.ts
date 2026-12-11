import { describe, expect, it } from "vitest";
import { definePreservedVariant } from "@traycer/protocol/persistence/chat-sync/passthrough";
import {
  chatShardReaderSchema,
  encodeChatShard,
  serializeChatShard,
} from "@traycer/protocol/persistence/chat-sync/shard";
import {
  contentBlockSchema,
  toolCallBlockSchemaPreRemoteShell,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { z } from "zod";
import {
  completedToolCall,
  publishedBlock,
  shardWithBlock,
} from "./tool-call-shard-fixtures";

// A start card as stored before 1.18, and the same card once the host stamped it.
const BEFORE = {
  event: "started",
  commandId: "cmd-1",
  description: "test run",
  monitoring: true,
  cwd: "/repo",
} as const;
const STAMPS = {
  hostId: "host-shell",
  lastStatus: {
    state: "exited",
    exitCode: 1,
    signal: null,
    exitedAtMs: 20,
  },
  deleted: false,
} as const;

describe("shell card stamps in chat-sync 1.18", () => {
  it("publishes host, last status and deleted, and keeps them in an older reader's raw block", () => {
    const shard = shardWithBlock(
      completedToolCall("traycer_run_shell", {
        managedCommand: { ...BEFORE, ...STAMPS },
      }),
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
    expect(reloadedCall.managedCommand).toEqual({ ...BEFORE, ...STAMPS });

    const olderBlockReader = definePreservedVariant({
      discriminant: "type",
      knownVariants: ["tool_call"],
      knownSchema: toolCallBlockSchemaPreRemoteShell,
      label: "content block",
    });
    const oldView = olderBlockReader.parse(publishedBlock(published));

    expect(oldView.value).toMatchObject({ managedCommand: BEFORE });
    expect(oldView.value).not.toHaveProperty("managedCommand.hostId");
    expect(z.encode(olderBlockReader, oldView)).toMatchObject({
      managedCommand: STAMPS,
    });
  });

  it("reads a card stored before the stamps existed, and a restart card that names its host and reads deleted", () => {
    const stored = completedToolCall("traycer_run_shell", {
      managedCommand: BEFORE,
    });
    expect(stored.managedCommand).toEqual(BEFORE);

    const restart = {
      event: "restarted",
      commandId: "cmd-1",
      description: "test run",
      monitoring: true,
      effectiveCommand: "bun test",
      effectiveCwd: "/repo",
      commandChanged: false,
      cwdChanged: false,
      outcome: { state: "running", pid: 7, startedAtMs: 30 },
      hostId: "host-shell",
      deleted: true,
    };
    const block = contentBlockSchema.parse({
      ...stored,
      managedCommand: restart,
    });
    expect(block).toMatchObject({ managedCommand: restart });
  });
});
