import { describe, expect, it } from "vitest";
import { getRecordSchema } from "@traycer/protocol/framework/index";
import { chatSyncReaderFloorForTranscriptMessages } from "@traycer/protocol/persistence/chat-sync/head";
import { definePreservedVariant } from "@traycer/protocol/persistence/chat-sync/passthrough";
import {
  chatShardReaderSchema,
  encodeChatShard,
} from "@traycer/protocol/persistence/chat-sync/shard";
import { CHAT_SYNC_SCHEMA_VERSION } from "@traycer/protocol/persistence/chat-sync/version";
import {
  approvalBlockSchemaPreOutsideConversations,
  toolCallBlockSchemaPreOutsideConversations,
} from "@traycer/protocol/persistence/epic/content-blocks";
import {
  connectorPostStampSchema,
  externalMessagePlaceSchema,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import { persistenceRecordRegistry } from "@traycer/protocol/persistence/registry";
import {
  assistantRow,
  toolCallBlock,
} from "../../../host/agent/gui/__tests__/chat-subscribe-frame-fixtures";
import {
  APPROVAL_BLOCK,
  EXTERNAL_MESSAGE,
  externalRow,
  STAMPS,
} from "../../../host/agent/gui/__tests__/outside-conversations-fixtures";

const STAMPED_ROW = assistantRow([toolCallBlock("post-1", STAMPS)]);
const EXTERNAL_ROW = externalRow(EXTERNAL_MESSAGE);

function publish(row: Record<string, unknown>) {
  return encodeChatShard(
    getRecordSchema(persistenceRecordRegistry, "chat-shard", "latest").parse({
      schemaVersion: CHAT_SYNC_SCHEMA_VERSION,
      chatId: "chat-1",
      section: "messages",
      messages: [row],
      events: [],
      hostPrivate: null,
    }),
  );
}

describe("chat-sync and conversations outside Traycer", () => {
  it("lets a reader without the stamps write the block out unchanged", () => {
    const [message] = chatShardReaderSchema.parse(
      publish(STAMPED_ROW),
    ).messages;
    if (message.value?.role !== "assistant") {
      throw new Error("expected the assistant message");
    }
    const raw = message.value.blocks[0].raw;
    const older = definePreservedVariant({
      discriminant: "type",
      knownVariants: ["tool_call"],
      knownSchema: toolCallBlockSchemaPreOutsideConversations,
      label: "content block",
    });
    const view = older.parse(raw);

    for (const key of Object.keys(STAMPS)) {
      expect(view.value).not.toHaveProperty(key);
    }
    expect(older.encode(view)).toMatchObject(STAMPS);
    expect(older.encode(view)).toEqual(raw);
  });

  it("lets a reader without the connector line write an approval out unchanged", () => {
    const stamped = {
      ...APPROVAL_BLOCK,
      connectorLine: STAMPS.connectorLine,
    };
    const [message] = chatShardReaderSchema.parse(
      publish(assistantRow([stamped])),
    ).messages;
    if (message.value?.role !== "assistant") {
      throw new Error("expected the assistant message");
    }
    const raw = message.value.blocks[0].raw;
    const older = definePreservedVariant({
      discriminant: "type",
      knownVariants: ["approval"],
      knownSchema: approvalBlockSchemaPreOutsideConversations,
      label: "content block",
    });
    const view = older.parse(raw);

    expect(view.value).not.toHaveProperty("connectorLine");
    expect(older.encode(view)).toMatchObject({
      connectorLine: STAMPS.connectorLine,
    });
    expect(older.encode(view)).toEqual(raw);
  });

  it("publishes and reopens an external message with its new keys", () => {
    const [message] = chatShardReaderSchema.parse(
      publish(EXTERNAL_ROW),
    ).messages;
    if (message.value?.role !== "user") {
      throw new Error("expected the user message");
    }
    expect(message.value.message).toEqual(EXTERNAL_MESSAGE);
    expect(message.raw).toMatchObject({ message: EXTERNAL_MESSAGE });
  });

  it("raises no reader floor for the stamps, and keeps an external message's at 1.22", () => {
    expect(chatSyncReaderFloorForTranscriptMessages([STAMPED_ROW])).toBeNull();
    expect(chatSyncReaderFloorForTranscriptMessages([EXTERNAL_ROW])).toEqual({
      major: 1,
      minor: 22,
    });
  });

  it.each([
    {
      record: "a message's place",
      schema: externalMessagePlaceSchema,
      stored: EXTERNAL_MESSAGE.place,
    },
    {
      record: "a post",
      schema: connectorPostStampSchema,
      stored: STAMPS.connectorPost,
    },
  ])(
    "reads $record without the thread's reference, and drops only one past its length",
    ({ schema, stored }) => {
      const { threadReference, ...older } = stored;

      expect(threadReference).toBe("ENG-42");
      expect(schema.parse(older)).toEqual(older);
      expect(
        schema.parse({ ...older, threadReference: "K".repeat(101) }),
      ).toEqual(older);
    },
  );
});
