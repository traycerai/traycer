import { describe, expect, it } from "vitest";
import {
  splitConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  chatFindUpgradeV10ToV11,
  chatFindV11,
} from "@traycer/protocol/host/chat-find/contracts";
import {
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
  cursor: null,
  limit: 20,
  kinds: ["person"],
};

describe("chat.find is optional, not floor", () => {
  it("is served at 1.1 with an unsupported degrade", () => {
    expect(hostRpcRegistry[METHOD].degrade).toEqual({ kind: "unsupported" });
    expect(hostRpcRegistry[METHOD][1].versions[1]?.contract).toBe(chatFindV11);

    const split = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    expect(split.optionalManifest[METHOD]).toEqual({ major: 1, minor: 1 });
    expect(split.manifest[METHOD]).toBeUndefined();
  });
});

describe("chat.find between a 1.0 and a 1.1 side", () => {
  it("does not credit a 1.0 host with looking in question cards", () => {
    const upgraded = chatFindUpgradeV10ToV11.upgradeResponse({
      hits: [],
      nextCursor: null,
    });

    expect(upgraded.searchedKinds).toContain("reply");
    expect(upgraded.searchedKinds).not.toContain("question");
  });

  it("takes a kind this build has not heard of", () => {
    expect(
      chatFindRequestSchema.safeParse({ ...baseRequest, kinds: ["later"] })
        .success,
    ).toBe(true);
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
  ])("rejects %s", (_name, patch) => {
    expect(
      chatFindRequestSchema.safeParse({ ...baseRequest, ...patch }).success,
    ).toBe(false);
  });
});
