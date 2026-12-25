import { describe, expect, it } from "vitest";
import {
  epicListChatRecordsUpgradeV110ToV111,
  epicListChatRecordsUpgradeV111ToV112,
  epicListChatRecordsUpgradeV112ToV113,
  epicListChatRecordsUpgradeV113ToV114,
  epicListChatRecordsUpgradeV17ToV18,
  epicListChatRecordsV111,
  epicListChatRecordsV112,
  epicListChatRecordsV113,
  epicListChatRecordsV114,
  epicListChatRecordsV115,
  epicListChatRecordsV17,
  epicListChatRecordsV18,
} from "@traycer/protocol/host/epic/contracts";
import {
  chatRecordSummaryV110Schema,
  chatRecordSummaryV111Schema,
  chatRecordSummaryV113Schema,
  chatRecordSummaryV114Schema,
  chatRecordSummaryV17Schema,
  hostChatRecordsSubscribeServerFrameSchemaV112,
  hostChatRecordsSubscribeServerFrameSchemaV113,
  hostChatRecordsSubscribeServerFrameSchemaV114,
  externalThreadOriginSchema,
  hostChatRecordsSubscribeServerFrameSchemaV16,
  hostChatRecordsSubscribeServerFrameSchemaV17,
  hostChatRecordsSubscribeV16,
  hostChatRecordsSubscribeV17,
  chatRecordSummaryV112Schema,
  listChatRecordsResponseV111Schema,
  listChatRecordsResponseV112Schema,
  listChatRecordsResponseV113Schema,
  listChatRecordsResponseV114Schema,
  listChatRecordsResponseV115Schema,
  listChatRecordsResponseV17Schema,
  listChatRecordsResponseV18Schema,
} from "@traycer/protocol/host/epic/chat-records";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";

const stamp = { epoch: "epoch-1", revision: 3, touchRevision: 1 };
const row = {
  chatId: "chat-1",
  ownerUserId: "user-1",
  originHostId: "host-1",
  title: "Protocol layer",
  isTitleEditedByUser: true,
  parentChatId: null,
  createdAt: 1_753_000_000_000,
  updatedAt: 1_753_000_100_000,
  archived: false,
  archivedAt: null,
  runSettingsSummary: "claude",
  revision: 7,
  visibility: "private",
  origin: "own",
  docResident: false,
  evicted: false,
  starterUserId: "user-1",
  pendingMove: true,
  initialPermissionMode: "full_access",
} as const;

describe("pending chat-record protocol", () => {
  it("installs list minor 7 and requires pendingMove on rows", () => {
    expect(epicListChatRecordsV17.schemaVersion).toEqual({
      major: 1,
      minor: 7,
    });
    expect(chatRecordSummaryV17Schema.parse(row)).toEqual(row);
    const { pendingMove: _pendingMove, ...missingPendingMove } = row;
    expect(
      chatRecordSummaryV17Schema.safeParse(missingPendingMove).success,
    ).toBe(false);
    expect(
      chatRecordSummaryV17Schema.parse({
        ...row,
        initialPermissionMode: null,
      }).initialPermissionMode,
    ).toBeNull();
    const { initialPermissionMode: _initialPermissionMode, ...withoutMode } =
      row;
    expect(chatRecordSummaryV17Schema.parse(withoutMode)).not.toHaveProperty(
      "initialPermissionMode",
    );
    expect(
      chatRecordSummaryV17Schema.safeParse({
        ...row,
        initialPermissionMode: "unknown-mode",
      }).success,
    ).toBe(false);
    expect(
      listChatRecordsResponseV17Schema.parse({
        kind: "snapshot",
        listStamp: stamp,
        chats: [row],
        publicationRedirectRevision: null,
      }).kind,
    ).toBe("snapshot");
  });
});

describe("epic.listChatRecords@1.8 publicId", () => {
  const snapshotWith = (chats: readonly Record<string, unknown>[]) => ({
    kind: "snapshot" as const,
    listStamp: stamp,
    chats,
    publicationRedirectRevision: null,
  });

  it("a row states publicId as a string or null, refuses a row without the key, and refuses an empty one", () => {
    for (const publicId of ["agt-public-1", null]) {
      const snapshot = snapshotWith([{ ...row, publicId }]);
      expect(listChatRecordsResponseV18Schema.parse(snapshot)).toEqual(
        snapshot,
      );
    }
    expect(
      listChatRecordsResponseV18Schema.safeParse(snapshotWith([row])).success,
    ).toBe(false);
    expect(
      listChatRecordsResponseV18Schema.safeParse(
        snapshotWith([{ ...row, publicId: "" }]),
      ).success,
    ).toBe(false);
  });

  it("a @1.8 snapshot reparsed under the @1.7 schema loses publicId and keeps pendingMove", () => {
    const parsed = listChatRecordsResponseV17Schema.parse(
      snapshotWith([{ ...row, publicId: "agt-public-1" }]),
    );
    if (parsed.kind !== "snapshot") throw new Error("expected a snapshot");
    expect(parsed.chats).toEqual([row]);
    expect(Object.hasOwn(parsed.chats[0] ?? {}, "publicId")).toBe(false);
  });

  it("the upgrade from @1.7 states null on every row of a snapshot and leaves the unchanged arm as it was", () => {
    const snapshot = listChatRecordsResponseV17Schema.parse(
      snapshotWith([row]),
    );
    const upgraded =
      epicListChatRecordsUpgradeV17ToV18.upgradeResponse(snapshot);
    expect(upgraded).toEqual({
      ...snapshot,
      chats: [{ ...row, publicId: null }],
    });
    const reparsed = listChatRecordsResponseV18Schema.parse(upgraded);
    if (reparsed.kind !== "snapshot") throw new Error("expected a snapshot");
    expect(reparsed.chats[0]?.publicId).toBeNull();

    const unchanged = {
      kind: "unchanged" as const,
      listStamp: stamp,
      touched: [],
      publicationRedirectRevision: null,
    };
    expect(
      epicListChatRecordsUpgradeV17ToV18.upgradeResponse(unchanged),
    ).toEqual(unchanged);
  });

  it("the request is unchanged and the registry installs @1.8 above @1.7", () => {
    const request = {
      epicId: "epic-1",
      hasDocReplica: true,
      knownRevision: stamp,
    };
    expect(epicListChatRecordsUpgradeV17ToV18.upgradeRequest(request)).toEqual(
      request,
    );
    expect(epicListChatRecordsV18.schemaVersion).toEqual({
      major: 1,
      minor: 8,
    });
    const line = hostRpcRegistry["epic.listChatRecords"][1];
    expect(line.latestMinor).toBe(16);
    expect(line.versions[7]?.contract).toBe(epicListChatRecordsV17);
    expect(line.versions[8]?.contract).toBe(epicListChatRecordsV18);
    expect(line.versions[8]?.upgradeFromPreviousVersion).toBe(
      epicListChatRecordsUpgradeV17ToV18,
    );
  });
});

describe("epic.listChatRecords@1.12 external thread metadata", () => {
  const external = {
    provider: "slack",
    conversationId: "conversation-1",
    title: "Release discussion",
    url: "https://app.slack.com/archives/C123/p456",
  } as const;
  const threadRow = {
    ...row,
    publicId: null,
    threadOf: "bot-chat-1",
    chatKind: "thread",
    external,
  } as const;
  const snapshot = {
    kind: "snapshot" as const,
    listStamp: stamp,
    chats: [threadRow],
    publicationRedirectRevision: null,
  };

  it("preserves public HTTPS metadata on @1.12 and strips only external on @1.11", () => {
    expect(externalThreadOriginSchema.parse(external)).toEqual(external);
    const current = listChatRecordsResponseV112Schema.parse(snapshot);
    if (current.kind !== "snapshot") throw new Error("expected a snapshot");
    expect(current.chats[0]).toEqual(threadRow);

    const previous = listChatRecordsResponseV111Schema.parse(snapshot);
    if (previous.kind !== "snapshot") throw new Error("expected a snapshot");
    const { external: _external, ...legacyThreadRow } = threadRow;
    expect(previous.chats).toEqual([legacyThreadRow]);
    expect(previous.chats[0]?.threadOf).toBe("bot-chat-1");
    expect(previous.chats[0]).not.toHaveProperty("external");
    expect(previous.chats[0]).not.toHaveProperty("anchorMessageId");
    expect(previous.chats[0]).not.toHaveProperty("anchorAt");
  });

  it("keeps external optional and registers the @1.12 list minor", () => {
    const { external: _external, ...withoutExternal } = threadRow;
    expect(chatRecordSummaryV112Schema.parse(withoutExternal)).toEqual(
      withoutExternal,
    );
    expect(chatRecordSummaryV111Schema.parse(threadRow)).toEqual(
      withoutExternal,
    );

    const line = hostRpcRegistry["epic.listChatRecords"][1];
    expect(epicListChatRecordsV112.schemaVersion).toEqual({
      major: 1,
      minor: 12,
    });
    expect(line.latestMinor).toBe(16);
    expect(line.versions[11]?.contract).toBe(epicListChatRecordsV111);
    expect(line.versions[12]?.contract).toBe(epicListChatRecordsV112);
    expect(line.versions[12]?.upgradeFromPreviousVersion).toBe(
      epicListChatRecordsUpgradeV111ToV112,
    );
  });

  it("accepts only credential-free HTTPS permalinks without query or fragment", () => {
    for (const url of [
      "https://user:pass@app.slack.com/archives/C123/p456",
      "https://app.slack.com/archives/C123/p456?key=value",
      "https://app.slack.com/archives/C123/p456#signature",
    ]) {
      expect(
        externalThreadOriginSchema.safeParse({ ...external, url }).success,
      ).toBe(false);
    }
  });

  it("accepts a webhook external origin whose URL is unavailable", () => {
    const webhookExternal = {
      ...external,
      provider: "webhook",
      url: null,
    } as const;
    const webhookRow = { ...threadRow, external: webhookExternal };

    expect(externalThreadOriginSchema.parse(webhookExternal)).toEqual(
      webhookExternal,
    );
    const response = listChatRecordsResponseV112Schema.parse({
      ...snapshot,
      chats: [webhookRow],
    });
    if (response.kind !== "snapshot") throw new Error("expected a snapshot");
    expect(response.chats[0]?.external?.url).toBeNull();
  });

  it("requires external metadata to remain an unanchored thread of its bot", () => {
    const { threadOf: _threadOf, ...withoutParent } = threadRow;
    expect(
      listChatRecordsResponseV112Schema.safeParse({
        ...snapshot,
        chats: [withoutParent],
      }).success,
    ).toBe(false);
    for (const anchor of [{ anchorMessageId: "message-1" }, { anchorAt: 1 }]) {
      expect(
        listChatRecordsResponseV112Schema.safeParse({
          ...snapshot,
          chats: [{ ...threadRow, ...anchor }],
        }).success,
      ).toBe(false);
    }
  });

  it("rejects external metadata on a non-thread chat kind", () => {
    expect(
      listChatRecordsResponseV112Schema.safeParse({
        ...snapshot,
        chats: [{ ...threadRow, chatKind: "bot" }],
      }).success,
    ).toBe(false);
  });
});

describe("host.chatRecords.subscribe@1.7 publicId", () => {
  const {
    docResident: _docResident,
    evicted: _evicted,
    ...withoutListOnly
  } = row;
  const streamRow = { ...withoutListOnly, head: null };
  const upsert = {
    kind: "upsert" as const,
    hasBinaryPayload: false as const,
    epicId: "epic-1",
    chatId: streamRow.chatId,
    revision: streamRow.revision,
    listRevision: { epoch: stamp.epoch, revision: stamp.revision },
    record: { ...streamRow, publicId: "agt-public-1" },
  };

  it("the @1.7 upsert states publicId as a string or null, refuses a record without the key, and refuses an empty one", () => {
    for (const publicId of ["agt-public-1", null]) {
      const frame = hostChatRecordsSubscribeServerFrameSchemaV17.parse({
        ...upsert,
        record: { ...upsert.record, publicId },
      });
      if (frame.kind !== "upsert") throw new Error("expected upsert");
      expect(frame.record.publicId).toBe(publicId);
    }
    expect(
      hostChatRecordsSubscribeServerFrameSchemaV17.safeParse({
        ...upsert,
        record: { ...upsert.record, publicId: "" },
      }).success,
    ).toBe(false);
    expect(
      hostChatRecordsSubscribeServerFrameSchemaV17.safeParse({
        ...upsert,
        record: streamRow,
      }).success,
    ).toBe(false);
  });

  it("the @1.6 set strips publicId and stays installed at minor 6, with @1.7 at minor 7", () => {
    const v16 = hostChatRecordsSubscribeServerFrameSchemaV16.parse(upsert);
    if (v16.kind !== "upsert") throw new Error("expected upsert");
    expect(Object.hasOwn(v16.record, "publicId")).toBe(false);
    expect(v16.record.pendingMove).toBe(true);
    const line = hostStreamRpcRegistry["host.chatRecords.subscribe"][1];
    expect(line.latestMinor).toBe(15);
    expect(line.versions[6]?.contract).toBe(hostChatRecordsSubscribeV16);
    expect(line.versions[7]?.contract).toBe(hostChatRecordsSubscribeV17);
  });
});

describe("epic.listChatRecords@1.11 description", () => {
  const botRow = {
    ...row,
    publicId: null,
    threadOf: "chat-bot",
    anchorMessageId: "message-1",
    anchorAt: 5,
    chatKind: "thread",
  } as const;
  const described = { ...botRow, description: "Triages new issues" };

  it("a @1.11 row keeps the description and a @1.10 reader of the same row drops it", () => {
    expect(chatRecordSummaryV111Schema.parse(described)).toEqual(described);
    expect(chatRecordSummaryV110Schema.parse(described)).toEqual(botRow);
    expect(
      chatRecordSummaryV111Schema.safeParse({ ...botRow, description: "" })
        .success,
    ).toBe(false);
  });

  it("a snapshot keeps the description per row, and a @1.10 host's rows upgrade unchanged", () => {
    const snapshot = {
      kind: "snapshot",
      listStamp: stamp,
      chats: [described, botRow],
      publicationRedirectRevision: null,
    } as const;
    const parsed = listChatRecordsResponseV111Schema.parse(snapshot);
    expect(parsed).toEqual(snapshot);
    const older = { ...snapshot, chats: [botRow] };
    expect(epicListChatRecordsUpgradeV110ToV111.upgradeResponse(older)).toEqual(
      older,
    );
  });

  it("installs @1.11 above @1.10 with the request unchanged", () => {
    expect(epicListChatRecordsV111.schemaVersion).toEqual({
      major: 1,
      minor: 11,
    });
    const line = hostRpcRegistry["epic.listChatRecords"][1];
    expect(line.versions[11]?.contract).toBe(epicListChatRecordsV111);
    expect(line.versions[11]?.upgradeFromPreviousVersion).toBe(
      epicListChatRecordsUpgradeV110ToV111,
    );
  });
});

describe("epic.listChatRecords@1.13 transfer watermark", () => {
  const rowV112 = { ...row, publicId: null } as const;

  it("requires ownerEpoch as a non-negative integer, unstated or null, and @1.12 strips it for an older client", () => {
    for (const ownerEpoch of [0, 4, "unstated", null] as const) {
      const watermarked = { ...rowV112, ownerEpoch };
      expect(chatRecordSummaryV113Schema.parse(watermarked)).toEqual(
        watermarked,
      );
      expect(chatRecordSummaryV112Schema.parse(watermarked)).toEqual(rowV112);
    }
    expect(chatRecordSummaryV113Schema.safeParse(rowV112).success).toBe(false);
    for (const bad of [-1, 1.5, "unknown"]) {
      expect(
        chatRecordSummaryV113Schema.safeParse({ ...rowV112, ownerEpoch: bad })
          .success,
      ).toBe(false);
    }
  });

  it("upgrades a @1.12 host snapshot with ownerEpoch null on each row and leaves unchanged answers as they are", () => {
    const olderSnapshot = listChatRecordsResponseV112Schema.parse({
      kind: "snapshot",
      listStamp: stamp,
      chats: [rowV112],
      publicationRedirectRevision: null,
    });
    const upgraded =
      epicListChatRecordsUpgradeV112ToV113.upgradeResponse(olderSnapshot);
    expect(listChatRecordsResponseV113Schema.parse(upgraded)).toEqual({
      ...olderSnapshot,
      chats: [{ ...rowV112, ownerEpoch: null }],
    });

    const unchanged = listChatRecordsResponseV112Schema.parse({
      kind: "unchanged",
      listStamp: stamp,
      touched: [],
      publicationRedirectRevision: null,
    });
    expect(
      epicListChatRecordsUpgradeV112ToV113.upgradeResponse(unchanged),
    ).toEqual(unchanged);

    const line = hostRpcRegistry["epic.listChatRecords"][1];
    expect(line.versions[13]?.contract).toBe(epicListChatRecordsV113);
    expect(line.versions[13]?.upgradeFromPreviousVersion).toBe(
      epicListChatRecordsUpgradeV112ToV113,
    );
  });
});

describe("epic.listChatRecords@1.14 and host.chatRecords.subscribe@1.13 first message", () => {
  const rowV113 = { ...row, publicId: null, ownerEpoch: 2 } as const;

  it("takes firstMessageAt as a non-negative integer or null, keeps it absent when unsaid, and the older line strips it", () => {
    for (const firstMessageAt of [0, 1_700_000_000_000, null] as const) {
      const stated = { ...rowV113, firstMessageAt };
      expect(chatRecordSummaryV114Schema.parse(stated)).toEqual(stated);
      expect(chatRecordSummaryV113Schema.parse(stated)).toEqual(rowV113);
    }
    expect(chatRecordSummaryV114Schema.parse(rowV113)).not.toHaveProperty(
      "firstMessageAt",
    );
    for (const bad of [-1, 1.5, "never"]) {
      expect(
        chatRecordSummaryV114Schema.safeParse({
          ...rowV113,
          firstMessageAt: bad,
        }).success,
      ).toBe(false);
    }
  });

  it("upgrades a @1.13 host snapshot with firstMessageAt absent, never null", () => {
    const olderSnapshot = listChatRecordsResponseV113Schema.parse({
      kind: "snapshot",
      listStamp: stamp,
      chats: [rowV113],
      publicationRedirectRevision: null,
    });
    const upgraded = listChatRecordsResponseV114Schema.parse(
      epicListChatRecordsUpgradeV113ToV114.upgradeResponse(olderSnapshot),
    );
    expect(upgraded).toEqual(olderSnapshot);
    expect(
      upgraded.kind === "snapshot" ? upgraded.chats[0] : null,
    ).not.toHaveProperty("firstMessageAt");

    const line = hostRpcRegistry["epic.listChatRecords"][1];
    expect(line.versions[14]?.contract).toBe(epicListChatRecordsV114);
    expect(line.versions[14]?.upgradeFromPreviousVersion).toBe(
      epicListChatRecordsUpgradeV113ToV114,
    );
  });

  it("carries firstMessageAt on a @1.13 stream upsert, which a @1.12 subscriber strips", () => {
    const upsert = {
      kind: "upsert",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: rowV113.chatId,
      revision: rowV113.revision,
      listRevision: { epoch: stamp.epoch, revision: stamp.revision },
      record: { ...rowV113, firstMessageAt: null },
    } as const;
    const parsed = hostChatRecordsSubscribeServerFrameSchemaV113.parse(upsert);
    expect(parsed.kind === "upsert" ? parsed.record.firstMessageAt : 0).toBe(
      null,
    );
    const older = hostChatRecordsSubscribeServerFrameSchemaV112.parse(upsert);
    expect(older.kind === "upsert" ? older.record : null).not.toHaveProperty(
      "firstMessageAt",
    );
  });
});

describe("first-message-without-time record minors", () => {
  const stated = { ...row, publicId: null, ownerEpoch: 2 };
  const { docResident: _docResident, evicted: _evicted, ...streamRow } = stated;
  const snapshot = (fact: object) => ({
    kind: "snapshot" as const,
    listStamp: stamp,
    publicationRedirectRevision: null,
    chats: [{ ...stated, ...fact }],
  });
  const upsert = (fact: object) => ({
    kind: "upsert" as const,
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: stated.chatId,
    revision: stated.revision,
    listRevision: { epoch: stamp.epoch, revision: stamp.revision },
    record: { ...streamRow, ...fact },
  });
  const withoutTime = { firstMessageWithoutTime: true };

  it("leaves list 1.14 and stream 1.13 parsing intact", () => {
    expect(
      listChatRecordsResponseV114Schema.parse(snapshot(withoutTime)),
    ).toEqual(snapshot({}));
    expect(
      hostChatRecordsSubscribeServerFrameSchemaV113.parse(upsert(withoutTime)),
    ).toEqual(hostChatRecordsSubscribeServerFrameSchemaV113.parse(upsert({})));
    expect(epicListChatRecordsV114.schemaVersion).toEqual({
      major: 1,
      minor: 14,
    });
  });

  it("accepts only the exclusive literal in list 1.15 and stream 1.14", () => {
    expect(epicListChatRecordsV115.schemaVersion).toEqual({
      major: 1,
      minor: 15,
    });
    expect(
      listChatRecordsResponseV115Schema.parse(snapshot(withoutTime)),
    ).toEqual(snapshot(withoutTime));
    expect(
      hostChatRecordsSubscribeServerFrameSchemaV114.parse(upsert(withoutTime)),
    ).toEqual(upsert(withoutTime));
    expect(listChatRecordsResponseV115Schema.parse(snapshot({}))).toEqual(
      snapshot({}),
    );

    for (const fact of [
      { firstMessageWithoutTime: false },
      { ...withoutTime, firstMessageAt: null },
      { ...withoutTime, firstMessageAt: 0 },
      { firstMessageAt: -2 },
    ]) {
      expect(
        listChatRecordsResponseV115Schema.safeParse(snapshot(fact)).success,
      ).toBe(false);
      expect(
        hostChatRecordsSubscribeServerFrameSchemaV114.safeParse(upsert(fact))
          .success,
      ).toBe(false);
    }
    for (const firstMessageAt of [0, null]) {
      expect(
        listChatRecordsResponseV115Schema.parse(snapshot({ firstMessageAt })),
      ).toEqual(snapshot({ firstMessageAt }));
      expect(
        hostChatRecordsSubscribeServerFrameSchemaV114.parse(
          upsert({ firstMessageAt }),
        ),
      ).toEqual(upsert({ firstMessageAt }));
    }
  });
});
