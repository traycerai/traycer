import { describe, expect, it } from "vitest";
import {
  splitConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { releasedMethodNames } from "@traycer/protocol/host/__tests__/__fixtures__/released-method-names";
import {
  chatSearchV10,
  chatSearchV11,
  chatSearchUpgradeV12ToV13,
  chatSearchV12,
  chatSearchV13,
  chatSearchV14,
  chatSearchV15,
} from "@traycer/protocol/host/chat-search/contracts";
import {
  CHAT_SEARCH_MAX_PAGE_SIZE,
  CHAT_SEARCH_MAX_QUERY_CHARS,
  chatSearchRequestSchema,
  chatSearchRequestSchemaV10,
  chatSearchResponseSchema,
  chatSearchResponseSchemaV10,
} from "@traycer/protocol/host/chat-search/schemas";

const METHOD = "chat.search";

const baseRequest = {
  query: "hello",
  scope: { kind: "current-task" as const, epicId: "epic-1" },
  tiers: null,
  roleFilter: "any" as const,
  dateRange: null,
  harness: null,
  mode: "ranked" as const,
  chatCursor: null,
  chatLimit: 20,
  messageCursor: null,
  messageLimit: 20,
};

describe("chat.search is optional, not floor", () => {
  it("is registered at 1.5, keeps the earlier contracts, and has an unsupported degrade", () => {
    expect(chatSearchV10.method).toBe(METHOD);
    expect(chatSearchV10.schemaVersion).toEqual({ major: 1, minor: 0 });
    expect(Object.hasOwn(hostRpcRegistry, METHOD)).toBe(true);
    expect(hostRpcRegistry[METHOD].degrade).toEqual({ kind: "unsupported" });
    expect(chatSearchV11.schemaVersion).toEqual({ major: 1, minor: 1 });
    expect(hostRpcRegistry[METHOD][1].latestMinor).toBe(5);
    expect(hostRpcRegistry[METHOD][1].versions[5]?.contract).toBe(
      chatSearchV15,
    );
    expect(hostRpcRegistry[METHOD][1].versions[4]?.contract).toBe(
      chatSearchV14,
    );
    expect(hostRpcRegistry[METHOD][1].versions[0]?.contract).toBe(
      chatSearchV10,
    );
    expect(hostRpcRegistry[METHOD][1].versions[1]?.contract).toBe(
      chatSearchV11,
    );
    expect(chatSearchV12.schemaVersion).toEqual({ major: 1, minor: 2 });
    expect(hostRpcRegistry[METHOD][1].versions[2]?.contract).toBe(
      chatSearchV12,
    );
    expect(chatSearchV13.schemaVersion).toEqual({ major: 1, minor: 3 });
    expect(hostRpcRegistry[METHOD][1].versions[3]?.contract).toBe(
      chatSearchV13,
    );
  });

  it("stays off the unary released floor and the frozen method-name fixture", () => {
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(METHOD);
    expect(releasedMethodNames).not.toContain(METHOD);
  });

  it("advertises on the optional manifest, not the floor manifest", () => {
    const split = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    expect(split.optionalManifest[METHOD]).toEqual({
      major: 1,
      minor: 5,
    });
    expect(split.manifest[METHOD]).toBeUndefined();
  });
});

describe("chatSearchRequestSchema", () => {
  it("accepts a full valid request for each scope kind", () => {
    expect(chatSearchRequestSchema.safeParse(baseRequest).success).toBe(true);
    expect(
      chatSearchRequestSchema.safeParse({
        ...baseRequest,
        scope: { kind: "all-accessible-tasks" as const },
      }).success,
    ).toBe(true);
    expect(
      chatSearchRequestSchema.safeParse({
        ...baseRequest,
        scope: {
          kind: "chat" as const,
          epicId: "epic-1",
          chatId: "chat-1",
        },
      }).success,
    ).toBe(true);
  });

  it("accepts null tiers, dateRange, harness, and cursors", () => {
    expect(
      chatSearchRequestSchema.safeParse({
        ...baseRequest,
        tiers: null,
        dateRange: null,
        harness: null,
        chatCursor: null,
        messageCursor: null,
      }).success,
    ).toBe(true);
  });

  it("takes the event filter from 1.5 on", () => {
    const request = { ...baseRequest, roleFilter: "event" as const };
    expect(chatSearchV15.requestSchema.safeParse(request).success).toBe(true);
    for (const { requestSchema } of [
      chatSearchV11,
      chatSearchV12,
      chatSearchV13,
      chatSearchV14,
    ]) {
      expect(requestSchema.safeParse(request).success).toBe(false);
    }
  });

  it("rejects a query longer than CHAT_SEARCH_MAX_QUERY_CHARS", () => {
    expect(
      chatSearchRequestSchema.safeParse({
        ...baseRequest,
        query: "a".repeat(CHAT_SEARCH_MAX_QUERY_CHARS + 1),
      }).success,
    ).toBe(false);
  });

  it("rejects chatLimit 0 and CHAT_SEARCH_MAX_PAGE_SIZE + 1", () => {
    expect(
      chatSearchRequestSchema.safeParse({ ...baseRequest, chatLimit: 0 })
        .success,
    ).toBe(false);
    expect(
      chatSearchRequestSchema.safeParse({
        ...baseRequest,
        chatLimit: CHAT_SEARCH_MAX_PAGE_SIZE + 1,
      }).success,
    ).toBe(false);
  });

  it("takes null for either limit on 1.2 and refuses it on 1.1 and 1.0", () => {
    for (const patch of [{ chatLimit: null }, { messageLimit: null }]) {
      const request = { ...baseRequest, ...patch };
      expect(chatSearchV12.requestSchema.safeParse(request).success).toBe(true);
      expect(chatSearchV11.requestSchema.safeParse(request).success).toBe(
        false,
      );
      expect(chatSearchV10.requestSchema.safeParse(request).success).toBe(
        false,
      );
    }
  });

  it("rejects an empty tiers array and an unknown tier", () => {
    expect(
      chatSearchRequestSchema.safeParse({ ...baseRequest, tiers: [] }).success,
    ).toBe(false);
    expect(
      chatSearchRequestSchema.safeParse({
        ...baseRequest,
        tiers: ["bogus"],
      }).success,
    ).toBe(false);
  });

  it("rejects an unknown mode", () => {
    expect(
      chatSearchRequestSchema.safeParse({ ...baseRequest, mode: "bogus" })
        .success,
    ).toBe(false);
  });

  it("rejects current-task scope without epicId", () => {
    expect(
      chatSearchRequestSchema.safeParse({
        ...baseRequest,
        scope: { kind: "current-task" },
      }).success,
    ).toBe(false);
  });

  it("rejects a request missing required fields", () => {
    const { roleFilter: _roleFilter, ...withoutRoleFilter } = baseRequest;
    expect(chatSearchRequestSchema.safeParse(withoutRoleFilter).success).toBe(
      false,
    );
  });
});

describe("chatSearchResponseSchema", () => {
  const chatMatch = {
    epicId: "epic-1",
    ownerUserId: "user-1",
    chatId: "chat-1",
    title: "Chat title",
    lifecycleState: "active" as const,
    updatedAt: 1700000000000,
    titleHighlights: [{ start: 0, end: 4 }],
    messageMatchCount: 2,
    mark: null,
  };

  const messageHit = {
    messageId: "msg-1",
    tier: "user" as const,
    createdAt: 1700000000000,
    interAgent: false,
    truncated: false,
    snippet: { text: "hello world", highlights: [{ start: 0, end: 5 }] },
  };

  const messageMatch = {
    epicId: "epic-1",
    ownerUserId: "user-1",
    chatId: "chat-2",
    title: "Chat title 2",
    lifecycleState: "active" as const,
    updatedAt: 1700000000000,
    matchCount: 1,
    best: messageHit,
    messages: [messageHit],
    mark: null,
  };

  it("carries writers on both lists of hits only from 1.4", () => {
    const writer = {
      kind: "external",
      provider: "slack",
      displayName: "Mia Chen",
      place: {
        name: "#support",
        kind: "public",
        thread: null,
        threadTitle: null,
      },
    };
    const hit = { ...messageHit, writer };
    const response = {
      chatMatches: [],
      chatNextCursor: null,
      messageMatches: [{ ...messageMatch, best: hit, messages: [hit] }],
      messageNextCursor: null,
      indexState: "complete",
    };
    expect(chatSearchResponseSchema.parse(response)).toEqual(response);
    expect(chatSearchV13.responseSchema.parse(response).messageMatches).toEqual(
      [messageMatch],
    );
  });

  it("accepts an empty page", () => {
    expect(
      chatSearchResponseSchema.safeParse({
        chatMatches: [],
        chatNextCursor: null,
        messageMatches: [],
        messageNextCursor: null,
        indexState: "complete",
      }).success,
    ).toBe(true);
  });

  it("accepts a populated page with one chat match and one message match", () => {
    expect(
      chatSearchResponseSchema.safeParse({
        chatMatches: [chatMatch],
        chatNextCursor: null,
        messageMatches: [messageMatch],
        messageNextCursor: null,
        indexState: "partial",
      }).success,
    ).toBe(true);
  });

  const threadMark = {
    chatKind: "thread" as const,
    bot: { chatId: "bot-1", title: "Release bot", appearance: null },
  };

  const { mark: _chatMark, ...chatMatchV12 } = chatMatch;
  const { mark: _messageMark, ...messageMatchV12 } = messageMatch;
  const answerV12 = {
    chatMatches: [chatMatchV12],
    chatNextCursor: null,
    messageMatches: [messageMatchV12],
    messageNextCursor: null,
    indexState: "complete" as const,
  };

  it("parses a thread's mark on a 1.3 answer", () => {
    const answer = {
      ...answerV12,
      chatMatches: [{ ...chatMatch, mark: threadMark }],
      messageMatches: [{ ...messageMatch, mark: threadMark }],
    };
    expect(chatSearchV13.responseSchema.parse(answer)).toEqual(answer);
  });

  it("gives a 1.2 answer upgraded to 1.3 a null mark on both lists", () => {
    const upgraded = chatSearchUpgradeV12ToV13.upgradeResponse(answerV12);
    expect(upgraded.chatMatches).toEqual([{ ...chatMatchV12, mark: null }]);
    expect(upgraded.messageMatches).toEqual([
      { ...messageMatchV12, mark: null },
    ]);
  });

  it("drops the mark from a 1.3 answer read as 1.2", () => {
    expect(
      chatSearchV12.responseSchema.parse({
        ...answerV12,
        chatMatches: [{ ...chatMatch, mark: threadMark }],
        messageMatches: [{ ...messageMatch, mark: threadMark }],
      }),
    ).toStrictEqual(answerV12);
  });

  it("rejects lifecycleState 'deleted'", () => {
    expect(
      chatSearchResponseSchema.safeParse({
        chatMatches: [{ ...chatMatch, lifecycleState: "deleted" }],
        chatNextCursor: null,
        messageMatches: [],
        messageNextCursor: null,
        indexState: "complete",
      }).success,
    ).toBe(false);
  });

  it("rejects an indexState other than complete/partial", () => {
    expect(
      chatSearchResponseSchema.safeParse({
        chatMatches: [],
        chatNextCursor: null,
        messageMatches: [],
        messageNextCursor: null,
        indexState: "stale",
      }).success,
    ).toBe(false);
  });
});

describe("chat.search 1.0 and 1.1 enums", () => {
  const replyHit = {
    messageId: "msg-1",
    tier: "reply" as const,
    createdAt: 1700000000000,
    interAgent: false,
    truncated: false,
    snippet: { text: "hello world", highlights: [{ start: 0, end: 5 }] },
  };
  const replyResponse = {
    chatMatches: [],
    chatNextCursor: null,
    messageMatches: [
      {
        epicId: "epic-1",
        ownerUserId: "user-1",
        chatId: "chat-2",
        title: "Chat title 2",
        lifecycleState: "active" as const,
        updatedAt: 1700000000000,
        matchCount: 1,
        best: replyHit,
        messages: [replyHit],
      },
    ],
    messageNextCursor: null,
    indexState: "complete" as const,
  };

  it("refuses the reply tier and the person role filter on 1.0 and accepts them on 1.1", () => {
    for (const patch of [
      { tiers: ["reply" as const] },
      { roleFilter: "person" as const },
    ]) {
      const request = { ...baseRequest, ...patch };
      expect(chatSearchRequestSchemaV10.safeParse(request).success).toBe(false);
      expect(chatSearchRequestSchema.safeParse(request).success).toBe(true);
    }
  });

  it("refuses a reply hit in a 1.0 response and accepts it in 1.1", () => {
    expect(chatSearchResponseSchemaV10.safeParse(replyResponse).success).toBe(
      false,
    );
    expect(chatSearchV11.responseSchema.safeParse(replyResponse).success).toBe(
      true,
    );
  });
});
