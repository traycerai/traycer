import { describe, expect, it } from "vitest";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import {
  chatRecordSummaryStreamV16Schema,
  chatRecordSummaryStreamV17Schema,
  chatRecordSummaryStreamV19Schema,
  chatRecordSummaryStreamV110Schema,
  chatRecordSummaryStreamV111Schema,
  chatRecordSummaryStreamV112Schema,
  hostChatRecordsSubscribeServerFrameSchemaV16,
  hostChatRecordsSubscribeServerFrameSchemaV19,
  hostChatRecordsSubscribeServerFrameSchemaV110,
  hostChatRecordsSubscribeServerFrameSchemaV111,
  hostChatRecordsSubscribeServerFrameSchemaV112,
  hostChatRecordsSubscribeV16,
  hostChatRecordsSubscribeV19,
  hostChatRecordsSubscribeV110,
  hostChatRecordsSubscribeV111,
  hostChatRecordsSubscribeV112,
} from "@traycer/protocol/host/epic/chat-records";

const METHOD = "host.chatRecords.subscribe";
const stamp = { epoch: "epoch-1", revision: 3 };

const streamRow = {
  chatId: "chat-1",
  ownerUserId: "user-1",
  originHostId: "host-1",
  title: "A chat",
  isTitleEditedByUser: false,
  parentChatId: null,
  createdAt: 1,
  updatedAt: 2,
  archived: false,
  archivedAt: null,
  runSettingsSummary: "claude",
  revision: 7,
  visibility: "private",
  origin: "own",
  head: null,
  starterUserId: "user-1",
  pendingMove: true,
  initialPermissionMode: "full_access",
} as const;

describe("host.chatRecords.subscribe@1.6", () => {
  it("installs the current stream minor", () => {
    expect(hostChatRecordsSubscribeV16.schemaVersion).toEqual({
      major: 1,
      minor: 6,
    });
    // The manifest names the newest installed minor: @1.12, whose frames state
    // each row's transfer watermark and end one chat identity per removal.
    expect(
      buildStreamManifest(hostStreamRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR)[
        METHOD
      ],
    ).toEqual({ major: 1, minor: 12 });
  });

  it("carries pending chat rows on upsert with the list revision", () => {
    const frame = {
      kind: "upsert",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: streamRow.chatId,
      revision: streamRow.revision,
      listRevision: stamp,
      record: streamRow,
    } as const;

    expect(chatRecordSummaryStreamV16Schema.parse(streamRow)).toEqual(
      streamRow,
    );
    expect(
      chatRecordSummaryStreamV16Schema.parse({
        ...streamRow,
        initialPermissionMode: null,
      }).initialPermissionMode,
    ).toBeNull();
    const { initialPermissionMode: _initialPermissionMode, ...withoutMode } =
      streamRow;
    expect(
      chatRecordSummaryStreamV16Schema.parse(withoutMode),
    ).not.toHaveProperty("initialPermissionMode");
    expect(hostChatRecordsSubscribeServerFrameSchemaV16.parse(frame)).toEqual(
      frame,
    );
  });

  it("requires list revisions on removals and has no terminal-agent frame arms", () => {
    const removal = {
      kind: "remove",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: streamRow.chatId,
      listRevision: stamp,
      reason: "deleted",
    } as const;
    expect(
      hostChatRecordsSubscribeServerFrameSchemaV16.safeParse(removal).success,
    ).toBe(true);
    expect(
      hostChatRecordsSubscribeServerFrameSchemaV16.safeParse({
        ...removal,
        listRevision: undefined,
      }).success,
    ).toBe(false);

    expect(
      hostChatRecordsSubscribeServerFrameSchemaV16.safeParse({
        kind: "tuiUpsert",
        hasBinaryPayload: false,
        epicId: "epic-1",
        tuiAgentId: "agent-1",
        revision: 1,
        record: {},
      }).success,
    ).toBe(false);
  });
});

describe("host.chatRecords.subscribe@1.9", () => {
  const botFacts = {
    threadOf: "chat-bot",
    anchorMessageId: "message-1",
    anchorAt: 5,
    chatKind: "thread",
  } as const;

  it("installs the bot-facts minor above @1.8", () => {
    expect(hostChatRecordsSubscribeV19.schemaVersion).toEqual({
      major: 1,
      minor: 9,
    });
  });

  it("carries the bot facts on the chat row, which a @1.8 subscriber's schema strips", () => {
    const publicIdRow = { ...streamRow, publicId: null };
    const row = { ...publicIdRow, ...botFacts };
    expect(chatRecordSummaryStreamV19Schema.parse(row)).toEqual(row);
    expect(chatRecordSummaryStreamV17Schema.parse(row)).toEqual(publicIdRow);
  });
});

describe("host.chatRecords.subscribe@1.10", () => {
  const row = {
    ...streamRow,
    publicId: null,
    threadOf: "chat-bot",
    anchorMessageId: "message-1",
    anchorAt: 5,
    chatKind: "thread",
  } as const;
  const described = { ...row, description: "Triages new issues" };
  const upsert = (record: object) => ({
    kind: "upsert",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: streamRow.chatId,
    revision: streamRow.revision,
    listRevision: stamp,
    record,
  });

  it("installs the description minor above @1.9", () => {
    expect(hostChatRecordsSubscribeV110.schemaVersion).toEqual({
      major: 1,
      minor: 10,
    });
  });

  it("keeps the description on the chat row, which a @1.9 subscriber's schema strips", () => {
    expect(chatRecordSummaryStreamV110Schema.parse(described)).toEqual(
      described,
    );
    expect(chatRecordSummaryStreamV19Schema.parse(described)).toEqual(row);
  });

  it("keeps the description through the @1.10 upsert frame and strips it from the @1.9 frame", () => {
    const frame = upsert(described);
    const kept = hostChatRecordsSubscribeServerFrameSchemaV110.parse(frame);
    expect(kept.kind === "upsert" && kept.record.description).toBe(
      "Triages new issues",
    );
    const stripped = hostChatRecordsSubscribeServerFrameSchemaV19.parse(frame);
    expect(stripped.kind === "upsert" && stripped.record).not.toHaveProperty(
      "description",
    );
  });

  it("refuses an empty description", () => {
    expect(
      chatRecordSummaryStreamV110Schema.safeParse({ ...row, description: "" })
        .success,
    ).toBe(false);
  });
});

describe("host.chatRecords.subscribe@1.11 external thread metadata", () => {
  const external = {
    provider: "slack",
    conversationId: "conversation-1",
    title: "Release discussion",
    url: "https://app.slack.com/archives/C123/p456",
  } as const;
  const threadRow = {
    ...streamRow,
    publicId: null,
    threadOf: "chat-bot",
    chatKind: "thread",
    external,
  } as const;
  const upsert = {
    kind: "upsert" as const,
    hasBinaryPayload: false as const,
    epicId: "epic-1",
    chatId: threadRow.chatId,
    revision: threadRow.revision,
    listRevision: stamp,
    record: threadRow,
  };

  it("preserves external metadata on @1.11 and strips only external for @1.10", () => {
    const current = hostChatRecordsSubscribeServerFrameSchemaV111.parse(upsert);
    if (current.kind !== "upsert") throw new Error("expected upsert");
    expect(current.record.external).toEqual(external);
    expect(current.record.threadOf).toBe("chat-bot");
    expect(current.record).not.toHaveProperty("anchorMessageId");
    expect(current.record).not.toHaveProperty("anchorAt");

    const previous =
      hostChatRecordsSubscribeServerFrameSchemaV110.parse(upsert);
    if (previous.kind !== "upsert") throw new Error("expected upsert");
    const { external: _external, ...legacyThreadRow } = threadRow;
    expect(previous.record).toEqual(legacyThreadRow);
    expect(previous.record.threadOf).toBe("chat-bot");
    expect(previous.record).not.toHaveProperty("external");
  });

  it("carries an external webhook thread with a null URL", () => {
    const webhookExternal = {
      ...external,
      provider: "webhook",
      url: null,
    } as const;
    const frame = hostChatRecordsSubscribeServerFrameSchemaV111.parse({
      ...upsert,
      record: { ...threadRow, external: webhookExternal },
    });
    if (frame.kind !== "upsert") throw new Error("expected upsert");
    expect(frame.record.external).toEqual(webhookExternal);
  });

  it("requires external metadata to have a parent and null anchors", () => {
    const { threadOf: _threadOf, ...withoutParent } = threadRow;
    expect(
      hostChatRecordsSubscribeServerFrameSchemaV111.safeParse({
        ...upsert,
        record: withoutParent,
      }).success,
    ).toBe(false);
    for (const anchor of [{ anchorMessageId: "message-1" }, { anchorAt: 1 }]) {
      expect(
        hostChatRecordsSubscribeServerFrameSchemaV111.safeParse({
          ...upsert,
          record: { ...threadRow, ...anchor },
        }).success,
      ).toBe(false);
    }
  });

  it("rejects external metadata on a non-thread chat kind", () => {
    expect(
      hostChatRecordsSubscribeServerFrameSchemaV111.safeParse({
        ...upsert,
        record: { ...threadRow, chatKind: "bot" },
      }).success,
    ).toBe(false);
  });

  it("installs @1.11 in the stream registry while retaining @1.10", () => {
    const line = hostStreamRpcRegistry[METHOD][1];
    expect(hostChatRecordsSubscribeV111.schemaVersion).toEqual({
      major: 1,
      minor: 11,
    });
    expect(line.latestMinor).toBe(12);
    expect(line.versions[10]?.contract).toBe(hostChatRecordsSubscribeV110);
    expect(line.versions[11]?.contract).toBe(hostChatRecordsSubscribeV111);
    expect(chatRecordSummaryStreamV111Schema.parse(threadRow)).toEqual(
      threadRow,
    );
    const { external: _external, ...legacyThreadRow } = threadRow;
    expect(chatRecordSummaryStreamV110Schema.parse(threadRow)).toEqual(
      legacyThreadRow,
    );
  });
});

describe("host.chatRecords.subscribe@1.12 identity and transfer watermark", () => {
  const rowV111 = { ...streamRow, publicId: null } as const;

  it("installs @1.12 above @1.11, requires ownerEpoch on rows, and strips it at @1.11", () => {
    const line = hostStreamRpcRegistry[METHOD][1];
    expect(hostChatRecordsSubscribeV112.schemaVersion).toEqual({
      major: 1,
      minor: 12,
    });
    expect(line.versions[12]?.contract).toBe(hostChatRecordsSubscribeV112);

    for (const ownerEpoch of [0, 3, "unstated"] as const) {
      const watermarked = { ...rowV111, ownerEpoch };
      expect(chatRecordSummaryStreamV112Schema.parse(watermarked)).toEqual(
        watermarked,
      );
      expect(chatRecordSummaryStreamV111Schema.parse(watermarked)).toEqual(
        rowV111,
      );
    }
    expect(
      chatRecordSummaryStreamV112Schema.safeParse({
        ...rowV111,
        ownerEpoch: null,
      }).success,
    ).toBe(false);
  });

  it("requires full chat identity and watermark on @1.12 removals and admits moved only at @1.12", () => {
    const removal = {
      kind: "remove" as const,
      hasBinaryPayload: false as const,
      epicId: "epic-1",
      chatId: streamRow.chatId,
      ownerUserId: streamRow.ownerUserId,
      originHostId: streamRow.originHostId,
      ownerEpoch: 2,
      listRevision: stamp,
      reason: "moved" as const,
    };
    expect(
      hostChatRecordsSubscribeServerFrameSchemaV112.parse(removal),
    ).toEqual(removal);
    expect(
      hostChatRecordsSubscribeServerFrameSchemaV111.safeParse({
        kind: "remove",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: streamRow.chatId,
        listRevision: stamp,
        reason: "moved",
      }).success,
    ).toBe(false);
    expect(
      hostChatRecordsSubscribeServerFrameSchemaV112.safeParse({
        ...removal,
        originHostId: "",
      }).success,
    ).toBe(false);
  });
});
