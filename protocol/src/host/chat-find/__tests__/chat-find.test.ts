import { describe, expect, it } from "vitest";
import {
  splitConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  chatFindUpgradeV10ToV11,
  chatFindUpgradeV11ToV12,
  chatFindV10,
  chatFindV11,
  chatFindV12,
} from "@traycer/protocol/host/chat-find/contracts";
import {
  CHAT_FIND_MAX_IDS,
  CHAT_FIND_MAX_PAGE_SIZE,
  CHAT_FIND_MAX_QUERY_CHARS,
  chatFindRequestSchema,
} from "@traycer/protocol/host/chat-find/schemas";

const METHOD = "chat.find";

const baseRequest = {
  epicId: "epic-1",
  chatId: "chat-1",
  query: "hello",
  matchCase: false,
  corpus: "conversation" as const,
  cursor: null,
  limit: 20,
};

describe("chat.find is optional, not floor", () => {
  it("is served at 1.0, 1.1 and 1.2 with an unsupported degrade", () => {
    expect(hostRpcRegistry[METHOD].degrade).toEqual({ kind: "unsupported" });
    expect(hostRpcRegistry[METHOD][1].versions[0]?.contract).toBe(chatFindV10);
    expect(hostRpcRegistry[METHOD][1].versions[1]?.contract).toBe(chatFindV11);
    expect(hostRpcRegistry[METHOD][1].versions[2]?.contract).toBe(chatFindV12);

    const split = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    expect(split.optionalManifest[METHOD]).toEqual({ major: 1, minor: 2 });
    expect(split.manifest[METHOD]).toBeUndefined();
  });
});

describe("chat.find 1.0 to 1.1", () => {
  it("reads a 1.0 request as one for the whole transcript", () => {
    const { corpus: _corpus, ...request } = baseRequest;
    expect(chatFindUpgradeV10ToV11.upgradeRequest(request)).toEqual({
      ...request,
      corpus: "transcript",
    });
  });
});

describe("chat.find 1.1 to 1.2", () => {
  it("leaves a 1.1 request as it is, naming no ids", () => {
    expect(chatFindUpgradeV11ToV12.upgradeRequest(baseRequest)).toEqual(
      baseRequest,
    );
  });
});

describe("chatFindRequestSchema bounds", () => {
  it("accepts a query and a limit at their caps", () => {
    expect(
      chatFindRequestSchema.safeParse({
        ...baseRequest,
        query: "a".repeat(CHAT_FIND_MAX_QUERY_CHARS),
        limit: CHAT_FIND_MAX_PAGE_SIZE,
      }).success,
    ).toBe(true);
  });

  it.each([
    ["an empty query", { query: "" }],
    [
      "a query over the cap",
      { query: "a".repeat(CHAT_FIND_MAX_QUERY_CHARS + 1) },
    ],
    ["limit 0", { limit: 0 }],
    ["a limit over the cap", { limit: CHAT_FIND_MAX_PAGE_SIZE + 1 }],
    [
      "more ids than the cap",
      { ids: Array.from({ length: CHAT_FIND_MAX_IDS + 1 }, () => "chat-2") },
    ],
  ])("rejects %s", (_name, patch) => {
    expect(
      chatFindRequestSchema.safeParse({ ...baseRequest, ...patch }).success,
    ).toBe(false);
  });
});
