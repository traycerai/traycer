import { describe, expect, it } from "vitest";
import { hostRpcRegistry, hostStreamRpcRegistry } from "../../registry";
import {
  epicListCloudChatsUpgradeV13ToV14,
  epicListCloudChatsUpgradeV12ToV13,
  epicListCloudChatsV14,
  epicListCloudChatsUpgradeV14ToV15,
  epicListCloudChatsV15,
} from "../contracts";
import {
  resolveCloudChatHeadResponseSchema,
  type CloudChatSummary,
} from "../cloud-chat";
import type { CloudChatSummaryV13 } from "../cloud-chat-kind";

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

describe("cloud chat creator attribution on the 1.1 read surfaces", () => {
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

  it("retains creator, explicit null, and legacy omission on the registered list", () => {
    const line = hostRpcRegistry["epic.listCloudChats"][1];
    const v11 = line.versions[1].contract;
    const v10 = line.versions[0].contract;
    const response = {
      chats: [creatorSummary, nullCreatorSummary, SUMMARY],
    };

    const current = v11.responseSchema.parse(response);
    expect(line.latestMinor).toBe(5);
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

    const released = v10.responseSchema.parse(response);
    expect(released.chats[0]).not.toHaveProperty("creatorUserId");
    expect(released.chats[0]).toMatchObject({
      identity: { ownerUserId: "owner-2" },
      visibility: "task",
      isOwnedByViewer: false,
    });
  });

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

  it("keeps head resolution on its frozen 1.0 response schema", () => {
    const line = hostRpcRegistry["epic.resolveCloudChatHead"][1];
    const resolved = line.versions[0].contract.responseSchema.parse({
      chat: creatorSummary,
      outcome: { status: "unpublished" },
    });

    expect(line.latestMinor).toBe(2);
    expect(resolved.chat).not.toHaveProperty("creatorUserId");
    expect(resolved.chat).toMatchObject({
      identity: { ownerUserId: "owner-2" },
      visibility: "task",
      isOwnedByViewer: false,
    });
  });

  it("retains creator states on the registered 1.1 resolve with its outcome invariant", () => {
    const line = hostRpcRegistry["epic.resolveCloudChatHead"][1];
    const responseSchema = line.versions[1].contract.responseSchema;
    const responses = [creatorSummary, nullCreatorSummary, SUMMARY].map(
      (chat) =>
        responseSchema.parse({
          chat,
          outcome: { status: "unpublished" },
        }),
    );

    expect(line.latestMinor).toBe(2);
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

  it("keeps visibility updates on their frozen 1.0 summary schema", () => {
    const line = hostRpcRegistry["epic.setCloudChatVisibility"][1];
    const response = line.versions[0].contract.responseSchema.parse({
      chat: creatorSummary,
    });

    expect(line.latestMinor).toBe(1);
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

  it("drops both keys on the registered 1.2 line, which cannot state them", () => {
    const line = hostRpcRegistry["epic.listCloudChats"][1];

    const released = line.versions[2].contract.responseSchema.parse(response);

    expect(line.versions[2].contract.schemaVersion).toEqual({
      major: 1,
      minor: 2,
    });
    for (const chat of released.chats) {
      expect(chat).not.toHaveProperty("chatKind");
      expect(chat).not.toHaveProperty("threadOf");
    }
  });

  it("refuses a kind the line does not know", () => {
    const line = hostRpcRegistry["epic.listCloudChats"][1];

    const parsed = line.versions[3].contract.responseSchema.safeParse({
      chats: [{ ...BOT_ROW, chatKind: "not-a-kind" }],
    });

    expect(parsed.success).toBe(false);
  });

  it("upgrades a 1.2 response to 1.3 unchanged, and a 1.2 request too", () => {
    const upgraded = epicListCloudChatsUpgradeV12ToV13.upgradeResponse({
      chats: [SUMMARY],
    });
    const request = { taskId: SUMMARY.identity.taskId };

    expect(upgraded).toEqual({ chats: [SUMMARY] });
    expect(epicListCloudChatsUpgradeV12ToV13.upgradeRequest(request)).toEqual(
      request,
    );
  });
});

describe("epic.listCloudChats@1.4 anchorRemovedAt", () => {
  const thread: CloudChatSummaryV13 = {
    ...SUMMARY,
    parentChatId: "22222222-2222-4222-8222-222222222223",
    chatKind: "thread",
    threadOf: "22222222-2222-4222-8222-222222222223",
  };
  const removed = { ...thread, anchorRemovedAt: 9 };
  const line = hostRpcRegistry["epic.listCloudChats"][1];

  it("a 1.4 reader keeps anchorRemovedAt and a 1.3 reader of the same row strips it", () => {
    const response = { chats: [removed, thread] };
    const current = line.versions[4].contract.responseSchema.parse(response);
    expect(current.chats[0].anchorRemovedAt).toBe(9);
    expect(current.chats[1]).not.toHaveProperty("anchorRemovedAt");
    const older = line.versions[3].contract.responseSchema.parse(response);
    expect(older.chats[0]).not.toHaveProperty("anchorRemovedAt");
    expect(older.chats[0]).toMatchObject({ chatKind: "thread" });
  });

  it("refuses a negative or fractional anchorRemovedAt", () => {
    for (const bad of [-1, 1.5]) {
      expect(
        epicListCloudChatsV14.responseSchema.safeParse({
          chats: [{ ...thread, anchorRemovedAt: bad }],
        }).success,
      ).toBe(false);
    }
  });

  it("upgrades a 1.3 response unchanged and registers 1.4", () => {
    const older = { chats: [thread] };
    expect(epicListCloudChatsUpgradeV13ToV14.upgradeResponse(older)).toEqual(
      older,
    );
    expect(line.versions[4].contract).toBe(epicListCloudChatsV14);
    expect(line.versions[4].upgradeFromPreviousVersion).toBe(
      epicListCloudChatsUpgradeV13ToV14,
    );
  });
});

describe("epic.listCloudChats@1.5 lastReplyAt", () => {
  const line = hostRpcRegistry["epic.listCloudChats"][1];

  it("a 1.5 reader keeps lastReplyAt as a time and as null, and a 1.4 reader strips it", () => {
    const response = {
      chats: [
        { ...SUMMARY, lastReplyAt: 9 },
        { ...SUMMARY, lastReplyAt: null },
        SUMMARY,
      ],
    };
    const current = line.versions[5].contract.responseSchema.parse(response);
    expect(current.chats[0].lastReplyAt).toBe(9);
    expect(current.chats[1].lastReplyAt).toBeNull();
    expect(current.chats[2]).not.toHaveProperty("lastReplyAt");
    const older = line.versions[4].contract.responseSchema.parse(response);
    for (const chat of older.chats) {
      expect(chat).not.toHaveProperty("lastReplyAt");
    }
  });

  it("refuses a negative or fractional lastReplyAt", () => {
    for (const bad of [-1, 1.5]) {
      expect(
        epicListCloudChatsV15.responseSchema.safeParse({
          chats: [{ ...SUMMARY, lastReplyAt: bad }],
        }).success,
      ).toBe(false);
    }
  });

  it("upgrades a 1.4 response unchanged and registers 1.5 as the latest", () => {
    const older = { chats: [SUMMARY] };
    expect(epicListCloudChatsUpgradeV14ToV15.upgradeResponse(older)).toEqual(
      older,
    );
    expect(line.latestMinor).toBe(5);
    expect(line.versions[5].contract).toBe(epicListCloudChatsV15);
    expect(line.versions[5].upgradeFromPreviousVersion).toBe(
      epicListCloudChatsUpgradeV14ToV15,
    );
  });
});
