import { describe, expect, it } from "vitest";
import {
  chatTitleSearchMatchesRequest,
  chatTitleSearchRankOf,
  chatTitleSearchRequestSchema,
  chatTitleSearchResponseSchema,
  compareChatTitleSearchRanks,
  type ChatTitleSearchHit,
} from "../chat-title-search";

const request = {
  epicId: "task",
  hasDocReplica: false,
  text: " %_ ",
  group: {
    kind: "workers",
    parent: { chatId: "parent", ownerUserId: "viewer", originHostId: "host" },
  },
  roles: ["agent"],
  archived: "only",
  limit: 1,
  after: null,
  scan: null,
};

const olderPrefix: ChatTitleSearchHit = {
  chatId: "a",
  ownerUserId: "owner",
  originHostId: "host",
  role: "agent",
  title: "%_older",
  match: "prefix",
  archived: true,
  createdAt: 2,
  updatedAt: 9,
};
const newerPrefix = { ...olderPrefix, chatId: "b", createdAt: 3 };
const contains: ChatTitleSearchHit = {
  ...olderPrefix,
  chatId: "c",
  title: "has %_ in the middle",
  match: "contains",
  createdAt: 10,
};

describe("task chat title search", () => {
  it("binds a bounded literal query to a role and an exact group", () => {
    expect(chatTitleSearchRequestSchema.parse(request).text).toBe("%_");
    for (const invalid of [
      { ...request, text: " " },
      { ...request, text: "x".repeat(129) },
      { ...request, limit: 201 },
      { ...request, roles: ["agent", "agent"] },
      { ...request, group: { kind: "workers", parent: { chatId: "parent" } } },
    ]) {
      expect(chatTitleSearchRequestSchema.safeParse(invalid).success).toBe(
        false,
      );
    }
  });

  it("ranks prefixes before newer infix hits and ties by exact ID", () => {
    const tiedPrefix = { ...olderPrefix, chatId: "A" };
    expect(
      [contains, olderPrefix, newerPrefix, tiedPrefix]
        .sort(compareChatTitleSearchRanks)
        .map(({ chatId }) => chatId),
    ).toEqual(["b", "A", "a", "c"]);
    expect(
      chatTitleSearchResponseSchema.safeParse({
        kind: "chunk",
        hits: [contains, newerPrefix],
        nextScan: null,
      }).success,
    ).toBe(false);
    expect(
      chatTitleSearchResponseSchema.safeParse({
        kind: "chunk",
        hits: [olderPrefix, { ...olderPrefix, ownerUserId: "other-owner" }],
        nextScan: null,
      }).success,
    ).toBe(false);
  });

  it("allows an empty chunk to continue without reporting a finished search", () => {
    const parsed = chatTitleSearchRequestSchema.parse(request);
    const empty = chatTitleSearchResponseSchema.parse({
      kind: "chunk",
      hits: [],
      nextScan: "continue",
    });
    expect(chatTitleSearchMatchesRequest(parsed, empty)).toBe(true);
    expect(
      chatTitleSearchMatchesRequest(parsed, {
        kind: "chunk",
        hits: [newerPrefix, olderPrefix, contains],
        nextScan: null,
      }),
    ).toBe(false);
    expect(
      chatTitleSearchMatchesRequest(parsed, {
        kind: "chunk",
        hits: [{ ...olderPrefix, archived: false }],
        nextScan: null,
      }),
    ).toBe(false);
    expect(
      chatTitleSearchMatchesRequest(parsed, {
        kind: "chunk",
        hits: [{ ...olderPrefix, role: "thread" }],
        nextScan: null,
      }),
    ).toBe(false);
    const paged = chatTitleSearchRequestSchema.parse({
      ...parsed,
      after: chatTitleSearchRankOf(newerPrefix),
    });
    expect(
      chatTitleSearchMatchesRequest(paged, {
        kind: "chunk",
        hits: [newerPrefix],
        nextScan: null,
      }),
    ).toBe(false);
    expect(
      chatTitleSearchMatchesRequest(paged, {
        kind: "chunk",
        hits: [olderPrefix, contains],
        nextScan: null,
      }),
    ).toBe(true);
  });
  it("keeps incomplete and invalid continuations distinct from a settled page", () => {
    const fresh = chatTitleSearchRequestSchema.parse(request);
    const incomplete = chatTitleSearchResponseSchema.parse({
      kind: "incomplete",
    });
    const invalid = chatTitleSearchResponseSchema.parse({
      kind: "invalid-continuation",
    });
    expect(chatTitleSearchMatchesRequest(fresh, incomplete)).toBe(true);
    expect(chatTitleSearchMatchesRequest(fresh, invalid)).toBe(false);
    expect(
      chatTitleSearchMatchesRequest({ ...fresh, scan: "continue" }, invalid),
    ).toBe(true);
    expect(
      chatTitleSearchResponseSchema.safeParse({
        kind: "incomplete",
        hits: [],
        nextScan: null,
      }).success,
    ).toBe(false);
  });
  it("requires progress and intersects the selected group with the roles", () => {
    const parsed = chatTitleSearchRequestSchema.parse({
      ...request,
      roles: null,
      limit: 200,
      scan: "continue",
    });
    expect(
      chatTitleSearchMatchesRequest(parsed, {
        kind: "chunk",
        hits: [],
        nextScan: "continue",
      }),
    ).toBe(false);
    expect(
      chatTitleSearchMatchesRequest(parsed, {
        kind: "chunk",
        hits: [],
        nextScan: "advanced",
      }),
    ).toBe(true);
    expect(
      chatTitleSearchMatchesRequest(parsed, {
        kind: "chunk",
        hits: [{ ...olderPrefix, role: "bot" }],
        nextScan: null,
      }),
    ).toBe(false);
  });
});
