import { afterEach, describe, expect, it, vi } from "vitest";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  publishedChatOwner,
  type PublishedChatRecords,
} from "@/lib/chats/published-chat-owner";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";

const build = vi.hoisted(() => ({ hasPool: true }));

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        build.hasPool
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.NO_POOL_HOST_RPC_TIER_PLAN,
    };
  },
);

const CHAT = { chatId: "chat-1", hostId: "host-1", userId: "user-1" };

function headUnder(userId: string, hostId: string): PublishedChatRecords {
  return {
    chatRecordHeads: {
      [chatRecordKey(userId, hostId, CHAT.chatId)]: {
        headSha256: "a".repeat(64),
        publishedAt: 1,
        throughRecordSeq: 1,
      },
    },
    evictedChatIds: new Set(),
  };
}

const PUBLISHED = headUnder(CHAT.userId, CHAT.hostId);
const DROPPED: PublishedChatRecords = {
  chatRecordHeads: {},
  evictedChatIds: new Set([CHAT.chatId]),
};
const NEITHER: PublishedChatRecords = {
  chatRecordHeads: {},
  evictedChatIds: new Set(),
};

describe("publishedChatOwner", () => {
  afterEach(() => {
    build.hasPool = true;
  });

  it.each([
    { records: "a published head", held: PUBLISHED },
    { records: "no head, but the chat dropped by its host", held: DROPPED },
  ])("is the chat's owner with $records", ({ held }) => {
    expect(publishedChatOwner(held, CHAT.hostId, CHAT)).toBe(CHAT.userId);
  });

  it.each([
    { records: "neither", held: NEITHER },
    {
      records: "a head of another owner's chat under the same id",
      held: headUnder("user-2", CHAT.hostId),
    },
    {
      records: "a head of another host's chat under the same id",
      held: headUnder(CHAT.userId, "host-2"),
    },
  ])("is null with $records", ({ held }) => {
    expect(publishedChatOwner(held, CHAT.hostId, CHAT)).toBeNull();
  });

  it.each([
    { list: "another host's list", listHostId: "host-2" },
    { list: "a list of no known host", listHostId: null },
  ])(
    "takes the word of $list for a published head, not for a dropped chat",
    ({ listHostId }) => {
      expect(publishedChatOwner(PUBLISHED, listHostId, CHAT)).toBe(CHAT.userId);
      expect(publishedChatOwner(DROPPED, listHostId, CHAT)).toBeNull();
    },
  );

  it.each([
    { records: "a published head", held: PUBLISHED },
    { records: "the chat dropped by its host", held: DROPPED },
  ])("is null in a build with no pool, with $records", ({ held }) => {
    build.hasPool = false;

    expect(publishedChatOwner(held, CHAT.hostId, CHAT)).toBeNull();
  });

  it.each([
    { missing: "host", chat: { ...CHAT, hostId: null } },
    { missing: "owner", chat: { ...CHAT, userId: null } },
  ])("is null for a chat with no $missing on record", ({ chat }) => {
    expect(publishedChatOwner(DROPPED, CHAT.hostId, chat)).toBeNull();
  });
});
