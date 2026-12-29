import { describe, expect, it } from "vitest";
import { z } from "zod";
import { getRecordSchema } from "@traycer/protocol/framework/index";
import { definePreservedVariant } from "@traycer/protocol/persistence/chat-sync/passthrough";
import {
  chatShardReaderSchema,
  encodeChatShard,
} from "@traycer/protocol/persistence/chat-sync/shard";
import { chatSyncReaderFloorForTranscriptMessages } from "@traycer/protocol/persistence/chat-sync/head";
import { CHAT_SYNC_SCHEMA_VERSION } from "@traycer/protocol/persistence/chat-sync/version";
import { persistenceRecordRegistry } from "@traycer/protocol/persistence/registry";
import { toolCallBlockSchemaPreConnectorProposal } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  connectorProposalStampSchema,
  type ConnectorProposalStamp,
  type TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";

const PROPOSAL: ConnectorProposalStamp = {
  catalogueId: "github",
  reason: "Find and summarize relevant GitHub issues.",
  dismissed: false,
};
const TRIGGER_PROPOSAL: TriggerProposalStamp = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  scopeLabel: "checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal"] },
  reason: "Find fatal checkout errors.",
  installSnapshot: {
    state: "connected",
    installKeys: ["sentry-install-a", "sentry-install-b"],
  },
  dismissed: false,
};

const registeredChatShardSchema = getRecordSchema(
  persistenceRecordRegistry,
  "chat-shard",
  "latest",
);

const recordSchema = z.record(z.string(), z.unknown());
const arraySchema = z.array(z.unknown());

function asRecord(value: unknown, label: string): Record<string, unknown> {
  const parsed = recordSchema.safeParse(value);
  if (!parsed.success) throw new Error(`expected object for ${label}`);
  return parsed.data;
}

function asArray(value: unknown, label: string): ReadonlyArray<unknown> {
  const parsed = arraySchema.safeParse(value);
  if (!parsed.success) throw new Error(`expected array for ${label}`);
  return parsed.data;
}

function assistantMessage(triggerProposal: boolean): Record<string, unknown> {
  const proposalBlock = {
    type: "tool_call",
    blockId: "proposal-call-1",
    status: "completed",
    timestamp: 5,
    toolName: triggerProposal
      ? "traycer_propose_trigger"
      : "traycer_propose_connector",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    agentMessageReceipt: null,
    managedCommand: null,
    sandbox: null,
    progress: null,
    backgroundOutput: null,
    startedAt: 4,
    endedAt: 5,
    backgroundTask: false,
    stopped: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    request: null,
    ...(triggerProposal
      ? { triggerProposal: TRIGGER_PROPOSAL }
      : { connectorProposal: PROPOSAL }),
  };
  return {
    role: "assistant",
    messageId: "assistant-proposal-1",
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: "Coder",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [proposalBlock],
    startedAt: 1,
    timestamp: 5,
    turnId: "turn-1",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function rawToolCallFrom(messages: unknown): Record<string, unknown> {
  const [message] = asArray(messages, "messages");
  const [block] = asArray(
    asRecord(message, "assistant message").blocks,
    "blocks",
  );
  return asRecord(block, "tool call");
}

describe("chat-sync connector proposal compatibility", () => {
  it("registers the current chat-shard writer at 1.28", () => {
    const line = persistenceRecordRegistry["chat-shard"][1];
    expect(CHAT_SYNC_SCHEMA_VERSION).toEqual({ major: 1, minor: 28 });
    expect(line.latestMinor).toBe(28);
    expect(line.versions[28].contract.schemaVersion).toBe(
      CHAT_SYNC_SCHEMA_VERSION,
    );
  });

  it("publishes the proposal in the registered current shard and reopens it", () => {
    const shard = registeredChatShardSchema.parse({
      schemaVersion: CHAT_SYNC_SCHEMA_VERSION,
      chatId: "chat-proposal-1",
      section: "messages",
      messages: [assistantMessage(false)],
      events: [],
      hostPrivate: null,
    });
    const published = encodeChatShard(shard);
    expect(rawToolCallFrom(published.messages).connectorProposal).toEqual(
      PROPOSAL,
    );

    const reloaded = chatShardReaderSchema.parse(published);
    const reloadedAssistant = reloaded.messages[0]?.value;
    if (reloadedAssistant?.role !== "assistant") {
      throw new Error("expected the reopened assistant message");
    }
    const call = reloadedAssistant.blocks[0]?.value;
    if (call?.type !== "tool_call") {
      throw new Error("expected the reopened proposal tool call");
    }
    expect(call.connectorProposal).toEqual(PROPOSAL);
  });

  it("lets a 1.22-era tool-call reader republish the proposal from raw data", () => {
    const shard = registeredChatShardSchema.parse({
      schemaVersion: CHAT_SYNC_SCHEMA_VERSION,
      chatId: "chat-proposal-1",
      section: "messages",
      messages: [assistantMessage(false)],
      events: [],
      hostPrivate: null,
    });
    const published = encodeChatShard(shard);
    const rawBlock = rawToolCallFrom(published.messages);
    const readerV122 = definePreservedVariant({
      discriminant: "type",
      knownVariants: ["tool_call"],
      knownSchema: toolCallBlockSchemaPreConnectorProposal,
      label: "content block",
    });
    const oldView = readerV122.parse(rawBlock);

    expect(oldView.value).not.toHaveProperty("connectorProposal");
    expect(oldView.raw).toEqual(rawBlock);
    expect(readerV122.encode(oldView)).toEqual(rawBlock);
    expect(
      asRecord(readerV122.encode(oldView), "republished old tool call")
        .connectorProposal,
    ).toEqual(PROPOSAL);
  });

  it("keeps the rest of the card when it cannot read the repository", () => {
    const stamp = connectorProposalStampSchema.parse({
      ...PROPOSAL,
      repository: { state: "removed", owner: "acme", name: "billing" },
    });

    expect(stamp).toEqual({ ...PROPOSAL, repository: undefined });
  });

  it("does not raise the transcript reader floor for an additive tool-call stamp", () => {
    const row = assistantMessage(false);
    expect(chatSyncReaderFloorForTranscriptMessages([row])).toBeNull();
  });

  it("publishes and reopens the typed trigger proposal without raising the reader floor", () => {
    const shard = registeredChatShardSchema.parse({
      schemaVersion: CHAT_SYNC_SCHEMA_VERSION,
      chatId: "chat-trigger-proposal-1",
      section: "messages",
      messages: [assistantMessage(true)],
      events: [],
      hostPrivate: null,
    });
    const published = encodeChatShard(shard);
    expect(rawToolCallFrom(published.messages).triggerProposal).toEqual(
      TRIGGER_PROPOSAL,
    );

    const reloaded = chatShardReaderSchema.parse(published);
    const reloadedAssistant = reloaded.messages[0]?.value;
    if (reloadedAssistant?.role !== "assistant") {
      throw new Error("expected the reopened assistant message");
    }
    const call = reloadedAssistant.blocks[0]?.value;
    if (call?.type !== "tool_call") {
      throw new Error("expected the reopened trigger proposal tool call");
    }
    expect(call.triggerProposal).toEqual(TRIGGER_PROPOSAL);
    expect(
      chatSyncReaderFloorForTranscriptMessages([assistantMessage(true)]),
    ).toBe(null);
  });
});
