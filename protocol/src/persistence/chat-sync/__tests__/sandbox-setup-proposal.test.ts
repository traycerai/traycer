import { describe, expect, it } from "vitest";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { runtimeEventSchema } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { definePreservedVariant } from "@traycer/protocol/persistence/chat-sync/passthrough";
import {
  chatShardReaderSchema,
  encodeChatShard,
  serializeChatShard,
} from "@traycer/protocol/persistence/chat-sync/shard";
import { CHAT_SYNC_SCHEMA_VERSION } from "@traycer/protocol/persistence/chat-sync/version";
import { toolCallBlockSchemaPreSandboxSetupProposal } from "@traycer/protocol/persistence/epic/content-blocks";
import { getRecordSchema } from "@traycer/protocol/framework/index";
import { persistenceRecordRegistry } from "@traycer/protocol/persistence/registry";
import {
  sandboxSetupProposalStamp,
  sandboxSetupProposeToolCallCompleted,
  sandboxSetupProposeToolCallStarted,
} from "../../../host/__tests__/__fixtures__/sandbox-setup";
import { z } from "zod";

const registeredChatShardSchema = getRecordSchema(
  persistenceRecordRegistry,
  "chat-shard",
  "latest",
);

function accumulatedProposalCall() {
  const started = runtimeEventSchema.parse(sandboxSetupProposeToolCallStarted);
  const completed = runtimeEventSchema.parse(
    sandboxSetupProposeToolCallCompleted,
  );
  if (
    started.type !== "tool_call.started" ||
    completed.type !== "tool_call.completed"
  ) {
    throw new Error("expected Propose lifecycle events");
  }
  const blocks = accumulateEvent(accumulateEvent([], started), completed);
  const call = blocks.find((block) => block.type === "tool_call");
  if (call?.type !== "tool_call") {
    throw new Error("expected the accumulated Propose tool call");
  }
  return call;
}

describe("sandbox setup proposal stamp in chat-sync", () => {
  it("round-trips the live leaf and retains it for a pre-stamp reader", () => {
    const call = accumulatedProposalCall();
    const assistantMessage = {
      role: "assistant",
      messageId: "assistant-propose-1",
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
      turnId: "turn-propose-1",
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    };
    const shard = registeredChatShardSchema.parse({
      schemaVersion: CHAT_SYNC_SCHEMA_VERSION,
      chatId: "chat-propose-1",
      section: "messages",
      messages: [assistantMessage],
      events: [],
      hostPrivate: null,
    });

    const published = encodeChatShard(shard);
    const wire: unknown = JSON.parse(serializeChatShard(shard));
    const reloaded = chatShardReaderSchema.parse(wire);
    const reloadedMessage = reloaded.messages[0]?.value;
    if (reloadedMessage?.role !== "assistant") {
      throw new Error("expected the chat-sync assistant message");
    }
    const reloadedCall = reloadedMessage.blocks[0]?.value;
    if (reloadedCall?.type !== "tool_call") {
      throw new Error("expected the chat-sync Propose tool call");
    }
    expect(reloadedCall.sandboxSetupProposal).toEqual(
      sandboxSetupProposalStamp,
    );
    expect(published).toMatchObject({
      schemaVersion: CHAT_SYNC_SCHEMA_VERSION,
      messages: [
        {
          blocks: [{ sandboxSetupProposal: sandboxSetupProposalStamp }],
        },
      ],
    });

    const rawMessage = z
      .record(z.string(), z.unknown())
      .parse(z.array(z.unknown()).parse(published.messages)[0]);
    const rawBlock = z
      .record(z.string(), z.unknown())
      .parse(z.array(z.unknown()).parse(rawMessage.blocks)[0]);
    const preStampBlockReader = definePreservedVariant({
      discriminant: "type",
      knownVariants: ["tool_call"],
      knownSchema: toolCallBlockSchemaPreSandboxSetupProposal,
      label: "content block",
    });
    const oldView = preStampBlockReader.parse(rawBlock);

    expect(oldView.value).not.toHaveProperty("sandboxSetupProposal");
    expect(oldView.raw).toMatchObject({
      sandboxSetupProposal: sandboxSetupProposalStamp,
    });
    expect(z.encode(preStampBlockReader, oldView)).toMatchObject({
      sandboxSetupProposal: sandboxSetupProposalStamp,
    });
  });
});
