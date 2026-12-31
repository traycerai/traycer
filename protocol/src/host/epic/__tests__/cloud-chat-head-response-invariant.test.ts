import { describe, expect, it } from "vitest";
import { hostRpcRegistry, hostStreamRpcRegistry } from "../../registry";
import {
  epicListCloudChatsUpgradeV16ToV17,
  epicResolveCloudChatHeadUpgradeV12ToV13,
} from "../contracts";
import {
  resolveCloudChatHeadResponseSchema,
  type CloudChatSummary,
} from "../cloud-chat";

/**
 * The `chat`/`outcome.status` cross-field invariant is part of the wire
 * contract, not a doc comment: `chat` is null exactly when the outcome is
 * "missing". Every consumer branches on the status while reading `chat`, so a
 * response that violates the pairing must be refused at the schema - the two
 * fields validating independently is precisely what these rows pin against.
 */

const SUMMARY: CloudChatSummary = {
  identity: {
    taskId: "11111111-1111-4111-8111-111111111111",
    chatId: "22222222-2222-4222-8222-222222222222",
    ownerUserId: "user-1",
  },
  ownerHostId: "host-1",
  createdAt: 100,
  visibility: "task",
  title: "Walkthrough",
  isTitleEditedByUser: false,
  parentChatId: null,
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: 300,
  headSha256: null,
  publishedAt: null,
  throughRecordSeq: null,
  isOwnedByViewer: true,
};

describe("resolveCloudChatHeadResponseSchema chat/outcome invariant", () => {
  it("accepts a missing outcome with a null chat", () => {
    const parsed = resolveCloudChatHeadResponseSchema.safeParse({
      chat: null,
      outcome: { status: "missing" },
    });
    expect(parsed.success).toBe(true);
  });

  it("accepts a resolved outcome with its summary", () => {
    const parsed = resolveCloudChatHeadResponseSchema.safeParse({
      chat: SUMMARY,
      outcome: { status: "unpublished" },
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects a missing outcome that smuggles a summary", () => {
    const parsed = resolveCloudChatHeadResponseSchema.safeParse({
      chat: SUMMARY,
      outcome: { status: "missing" },
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects a resolved outcome with no summary", () => {
    const parsed = resolveCloudChatHeadResponseSchema.safeParse({
      chat: null,
      outcome: { status: "unpublished" },
    });
    expect(parsed.success).toBe(false);
  });
});

describe("cloud chat creator attribution on the read surfaces", () => {
  const creatorSummary: CloudChatSummary = {
    ...SUMMARY,
    identity: { ...SUMMARY.identity, ownerUserId: "owner-2" },
    isOwnedByViewer: false,
    creatorUserId: "creator-1",
  };
  const nullCreatorSummary: CloudChatSummary = {
    ...SUMMARY,
    creatorUserId: null,
  };

  it.each([3, 6] as const)(
    "retains creator, explicit null, and omission on list 1.%i",
    (minor) => {
      const line = hostRpcRegistry["epic.listCloudChats"][1];
      const contract = line.versions[minor].contract;
      const response = {
        chats: [creatorSummary, nullCreatorSummary, SUMMARY],
      };

      const current = contract.responseSchema.parse(response);
      expect(current.chats.map((chat) => chat.creatorUserId)).toEqual([
        "creator-1",
        null,
        undefined,
      ]);
      expect(current.chats[2]).not.toHaveProperty("creatorUserId");
      expect(current.chats[0]).toMatchObject({
        identity: { ownerUserId: "owner-2" },
        visibility: "task",
        isOwnedByViewer: false,
      });
    },
  );

  it("retains creator attribution only in the registered 1.1 environment snapshot", () => {
    const line = hostStreamRpcRegistry["environment.chats.subscribe"][1];
    const snapshot = {
      kind: "snapshot",
      hasBinaryPayload: false,
      generation: 1,
      chats: [creatorSummary, nullCreatorSummary, SUMMARY],
    } as const;

    const current = line.versions[1].contract.serverFrameSchema.parse(snapshot);
    expect(current.kind).toBe("snapshot");
    if (current.kind !== "snapshot") {
      throw new Error("Expected an environment chats snapshot");
    }
    expect(current.chats.map((chat) => chat.creatorUserId)).toEqual([
      "creator-1",
      null,
      undefined,
    ]);
    expect(current.chats[2]).not.toHaveProperty("creatorUserId");
    expect(current.chats[0]).toMatchObject({
      identity: { ownerUserId: "owner-2" },
      visibility: "task",
      isOwnedByViewer: false,
    });

    const released =
      line.versions[0].contract.serverFrameSchema.parse(snapshot);
    expect(released.kind).toBe("snapshot");
    if (released.kind !== "snapshot") {
      throw new Error("Expected a released environment chats snapshot");
    }
    expect(released.chats[0]).not.toHaveProperty("creatorUserId");
    expect(released.chats[0]).toMatchObject({
      identity: { ownerUserId: "owner-2" },
      visibility: "task",
      isOwnedByViewer: false,
    });
  });

  it("retains creator states on the registered 1.2 resolve with its outcome invariant", () => {
    const line = hostRpcRegistry["epic.resolveCloudChatHead"][1];
    const responseSchema = line.versions[2].contract.responseSchema;
    const responses = [creatorSummary, nullCreatorSummary, SUMMARY].map(
      (chat) =>
        responseSchema.parse({
          chat,
          outcome: { status: "unpublished" },
        }),
    );

    expect(line.latestMinor).toBe(3);
    expect(responses.map((response) => response.chat?.creatorUserId)).toEqual([
      "creator-1",
      null,
      undefined,
    ]);
    expect(responses.map((response) => response.outcome.status)).toEqual([
      "unpublished",
      "unpublished",
      "unpublished",
    ]);
    expect(responses[0].chat).toMatchObject({
      identity: { ownerUserId: "owner-2" },
      visibility: "task",
      isOwnedByViewer: false,
    });
    expect(responses[2].chat).not.toHaveProperty("creatorUserId");
    expect(
      responseSchema.safeParse({
        chat: creatorSummary,
        outcome: { status: "missing" },
      }).success,
    ).toBe(false);
    expect(
      responseSchema.safeParse({
        chat: null,
        outcome: { status: "missing" },
      }).success,
    ).toBe(true);
  });

  it("keeps visibility updates on their 1.1 summary schema without creatorUserId", () => {
    const line = hostRpcRegistry["epic.setCloudChatVisibility"][1];
    const response = line.versions[1].contract.responseSchema.parse({
      chat: creatorSummary,
    });

    expect(response.chat).not.toHaveProperty("creatorUserId");
    expect(response.chat).toMatchObject({
      identity: { ownerUserId: "owner-2" },
      visibility: "task",
      isOwnedByViewer: false,
    });
  });
});

describe("epic.listCloudChats 1.3 rows state what each chat is", () => {
  const BOT_ROW = {
    ...SUMMARY,
    identity: { ...SUMMARY.identity, ownerUserId: "teammate" },
    isOwnedByViewer: false,
    chatKind: "bot",
  };
  const THREAD_ROW = {
    ...BOT_ROW,
    identity: {
      ...SUMMARY.identity,
      chatId: "thread-1",
      ownerUserId: "teammate",
    },
    chatKind: "thread",
    threadOf: "bot-1",
  };
  const response = { chats: [BOT_ROW, THREAD_ROW, SUMMARY] };

  it("keeps a row's kind and its thread's origin on the registered 1.3 line", () => {
    const line = hostRpcRegistry["epic.listCloudChats"][1];

    const current = line.versions[3].contract.responseSchema.parse(response);

    expect(line.versions[3].contract.schemaVersion).toEqual({
      major: 1,
      minor: 3,
    });
    expect(current.chats[0]).toMatchObject({ chatKind: "bot" });
    expect(current.chats[0]).not.toHaveProperty("threadOf");
    expect(current.chats[1]).toMatchObject({
      chatKind: "thread",
      threadOf: "bot-1",
    });
    expect(current.chats[2]).not.toHaveProperty("chatKind");
    expect(current.chats[2]).not.toHaveProperty("threadOf");
  });

  it("keeps firstMessageAt on 1.4 as a number or null, absent when unsaid, and 1.3 strips it", () => {
    const line = hostRpcRegistry["epic.listCloudChats"][1];
    const stated = {
      chats: [
        { ...THREAD_ROW, firstMessageAt: null },
        { ...BOT_ROW, firstMessageAt: 0 },
        SUMMARY,
        { ...THREAD_ROW, firstMessageWithoutTime: true },
      ],
    };

    const current = line.versions[4].contract.responseSchema.parse(stated);
    expect(current.chats.map((chat) => chat.firstMessageAt)).toEqual([
      null,
      0,
      undefined,
      undefined,
    ]);
    expect(current.chats[2]).not.toHaveProperty("firstMessageAt");
    expect(current.chats[3]).not.toHaveProperty("firstMessageWithoutTime");
    expect(
      line.versions[3].contract.responseSchema.parse(stated).chats[0],
    ).not.toHaveProperty("firstMessageAt");
    expect(
      line.versions[4].contract.responseSchema.safeParse({
        chats: [{ ...THREAD_ROW, firstMessageAt: -1 }],
      }).success,
    ).toBe(false);
    expect(
      line.versions[4].contract.responseSchema.safeParse({
        chats: [{ ...THREAD_ROW, firstMessageAt: -2 }],
      }).success,
    ).toBe(false);
  });

  it("keeps anchorMessageId on 1.4 as an id or null, absent when unsaid, and 1.3 strips it", () => {
    const line = hostRpcRegistry["epic.listCloudChats"][1];
    const stated = {
      chats: [
        { ...THREAD_ROW, anchorMessageId: "message-1" },
        { ...BOT_ROW, anchorMessageId: null },
        SUMMARY,
      ],
    };

    const current = line.versions[4].contract.responseSchema.parse(stated);
    expect(current.chats.map((chat) => chat.anchorMessageId)).toEqual([
      "message-1",
      null,
      undefined,
    ]);
    expect(current.chats[2]).not.toHaveProperty("anchorMessageId");
    expect(
      line.versions[3].contract.responseSchema.parse(stated).chats[0],
    ).not.toHaveProperty("anchorMessageId");
    expect(
      line.versions[4].contract.responseSchema.safeParse({
        chats: [{ ...THREAD_ROW, anchorMessageId: "" }],
      }).success,
    ).toBe(false);
  });

  it("refuses a kind the line does not know", () => {
    const line = hostRpcRegistry["epic.listCloudChats"][1];

    const parsed = line.versions[3].contract.responseSchema.safeParse({
      chats: [{ ...BOT_ROW, chatKind: "not-a-kind" }],
    });

    expect(parsed.success).toBe(false);
  });
  it("keeps chatKind, threadOf and oldHistory on epic.resolveCloudChatHead 1.3 and strips them on 1.2", () => {
    const line = hostRpcRegistry["epic.resolveCloudChatHead"][1];
    const payload = {
      chat: {
        ...THREAD_ROW,
        oldHistory: { version: 1, state: "unfolded" },
      },
      outcome: { status: "unpublished" },
    };

    const current = line.versions[3].contract.responseSchema.parse(payload);
    expect(current.chat).toMatchObject({
      chatKind: "thread",
      threadOf: "bot-1",
      oldHistory: { version: 1, state: "unfolded" },
    });

    const older = line.versions[2].contract.responseSchema.parse(payload);
    expect(older.chat).not.toHaveProperty("chatKind");
    expect(older.chat).not.toHaveProperty("threadOf");
    expect(older.chat).not.toHaveProperty("oldHistory");

    expect(
      epicResolveCloudChatHeadUpgradeV12ToV13.upgradeResponse({
        chat: SUMMARY,
        outcome: { status: "unpublished" },
      }),
    ).toEqual({
      chat: SUMMARY,
      outcome: { status: "unpublished" },
    });
  });
});

describe("cloud-chat first-message-without-time minor", () => {
  const line = hostRpcRegistry["epic.listCloudChats"][1];
  const answer = (fact: object) => ({ chats: [{ ...SUMMARY, ...fact }] });
  const positive = { firstMessageWithoutTime: true };

  it("accepts only literal positive evidence on cloud list 1.5", () => {
    const entry = line.versions[5];
    if (entry === undefined) throw new Error("cloud list 1.5 is missing");
    const schema = entry.contract.responseSchema;
    expect(schema.parse(answer(positive))).toEqual(answer(positive));
    expect(schema.parse(answer({})).chats[0]).not.toHaveProperty(
      "firstMessageWithoutTime",
    );
    for (const fact of [
      { firstMessageWithoutTime: false },
      { ...positive, firstMessageAt: null },
      { ...positive, firstMessageAt: 0 },
      { firstMessageAt: -2 },
    ])
      expect(schema.safeParse(answer(fact)).success).toBe(false);
  });
});

describe("a cloud chat row states the chat's public id", () => {
  const RENAMED = { ...SUMMARY, publicId: "public-1" };
  const SAME = { ...SUMMARY, publicId: null };

  it("keeps an id or null on epic.listCloudChats 1.7 and strips it for a 1.6 peer", () => {
    const { versions } = hostRpcRegistry["epic.listCloudChats"][1];
    const newest = versions[7].contract.responseSchema;
    const stated = { chats: [RENAMED, SAME], sharingDefault: "task" };

    expect(newest.parse(stated)).toStrictEqual(stated);
    expect(versions[6].contract.responseSchema.parse(stated)).toStrictEqual({
      chats: [SUMMARY, SUMMARY],
      sharingDefault: "task",
    });
    for (const row of [SUMMARY, { ...SUMMARY, publicId: "" }]) {
      expect(newest.safeParse({ chats: [row] }).success).toBe(false);
    }
  });

  it("upgrades a 1.6 peer's rows to null and keeps the rest of its answer", () => {
    expect(
      epicListCloudChatsUpgradeV16ToV17.upgradeResponse({
        chats: [SUMMARY],
        sharingDefault: "private",
      }),
    ).toStrictEqual({ chats: [SAME], sharingDefault: "private" });
  });

  it("keeps an id or null on environment.chats.subscribe 1.2 and strips it for a 1.1 peer", () => {
    const { versions } =
      hostStreamRpcRegistry["environment.chats.subscribe"][1];
    const frame = (...chats: readonly object[]) => ({
      kind: "snapshot",
      hasBinaryPayload: false,
      generation: 1,
      chats,
    });
    const newest = versions[2].contract.serverFrameSchema;

    expect(newest.parse(frame(RENAMED, SAME))).toStrictEqual(
      frame(RENAMED, SAME),
    );
    expect(newest.safeParse(frame(SUMMARY)).success).toBe(false);
    expect(
      versions[1].contract.serverFrameSchema.parse(frame(RENAMED, SAME)),
    ).toStrictEqual(frame(SUMMARY, SUMMARY));
  });
});

describe("cloud summaries keep where a chat stood before", () => {
  it.each([
    ["an id", { version: 1, state: "unfolded", parentBefore: "parent-1" }],
    ["null", { version: 1, state: "unfolded", parentBefore: null }],
    ["missing", { version: 1, state: "unfolded" }],
    [
      "madeNew",
      {
        version: 1,
        state: "unfolded",
        parentBefore: "parent-1",
        madeNew: true,
      },
    ],
  ] as const)(
    "round-trips %s through the registered cloud readers",
    (_label, oldHistory) => {
      const summary = { ...SUMMARY, oldHistory };
      const list =
        hostRpcRegistry["epic.listCloudChats"][1].versions[6].contract;
      const listAnswer = { chats: [summary] };
      expect(list.responseSchema.parse(listAnswer)).toStrictEqual(listAnswer);

      const head =
        hostRpcRegistry["epic.resolveCloudChatHead"][1].versions[3].contract;
      const headAnswer = {
        chat: summary,
        outcome: { status: "unpublished" },
      };
      expect(head.responseSchema.parse(headAnswer)).toStrictEqual(headAnswer);
    },
  );
});
