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
import { toolCallBlockSchemaPreDeferredTriggerProposal } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  assistantRow,
  toolCallBlock,
} from "@traycer/protocol/host/agent/gui/__tests__/chat-subscribe-frame-fixtures";

const STATES = ["waiting", "disconnected", "unavailable", "dismissed"] as const;

function stamp(state: (typeof STATES)[number]) {
  return {
    catalogueId: "sentry",
    scopeKey: "project:checkout-web",
    eventKind: "issue.created",
    filters: { levels: ["fatal"], note: "007" },
    reason: "Find fatal checkout errors.",
    state,
  };
}

function message(state: (typeof STATES)[number]) {
  return assistantRow([
    toolCallBlock("deferred-1", {
      toolName: "traycer_propose_trigger",
      deferredTriggerProposal: stamp(state),
    }),
  ]);
}

function publish(state: (typeof STATES)[number]) {
  return encodeChatShard(
    getRecordSchema(persistenceRecordRegistry, "chat-shard", "latest").parse({
      schemaVersion: CHAT_SYNC_SCHEMA_VERSION,
      chatId: "chat-deferred-1",
      section: "messages",
      messages: [message(state)],
      events: [],
      hostPrivate: null,
    }),
  );
}

const recordsSchema = z.array(z.record(z.string(), z.unknown()));

function rawBlock(published: Record<string, unknown>) {
  const [first] = recordsSchema.parse(published.messages);
  return recordsSchema.parse(first?.blocks)[0];
}

describe("chat-sync waiting trigger compatibility", () => {
  it.each(STATES)(
    "publishes a %s card and reopens and republishes it intact",
    (state) => {
      const published = publish(state);
      expect(rawBlock(published)?.deferredTriggerProposal).toEqual(
        stamp(state),
      );

      const reloaded = chatShardReaderSchema.parse(published);
      const assistant = reloaded.messages[0]?.value;
      const call =
        assistant?.role === "assistant"
          ? assistant.blocks[0]?.value
          : undefined;
      expect(
        call?.type === "tool_call" ? call.deferredTriggerProposal : undefined,
      ).toEqual(stamp(state));
      expect(encodeChatShard(reloaded)).toEqual(published);
      expect(
        chatSyncReaderFloorForTranscriptMessages([message(state)]),
      ).toBeNull();
    },
  );

  it("lets a 1.26-era tool-call reader republish the waiting stamp from raw data", () => {
    const raw = rawBlock(publish("waiting"));
    const readerV126 = definePreservedVariant({
      discriminant: "type",
      knownVariants: ["tool_call"],
      knownSchema: toolCallBlockSchemaPreDeferredTriggerProposal,
      label: "content block",
    });
    const oldView = readerV126.parse(raw);

    expect(oldView.value).not.toHaveProperty("deferredTriggerProposal");
    expect(readerV126.encode(oldView)).toEqual(raw);
    expect(readerV126.encode(oldView)).toHaveProperty(
      "deferredTriggerProposal",
      stamp("waiting"),
    );
  });
});
