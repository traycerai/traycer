import { describe, expect, it } from "vitest";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import {
  chatRecordSummaryStreamV16Schema,
  chatRecordSummaryStreamV17Schema,
  chatRecordSummaryStreamV19Schema,
  chatRecordSummaryStreamV110Schema,
  hostChatRecordsSubscribeServerFrameSchemaV16,
  hostChatRecordsSubscribeV16,
  hostChatRecordsSubscribeServerFrameSchemaV110,
  hostChatRecordsSubscribeServerFrameSchemaV19,
  hostChatRecordsSubscribeV19,
  hostChatRecordsSubscribeV110,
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
    // The manifest names the newest installed minor: @1.10, whose chat row
    // adds the description to @1.9's; @1.6 to @1.9 remain installed.
    expect(
      buildStreamManifest(hostStreamRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR)[
        METHOD
      ],
    ).toEqual({ major: 1, minor: 10 });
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
