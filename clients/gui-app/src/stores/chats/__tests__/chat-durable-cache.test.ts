// Reopening a chat must refresh its recency even if it is rarely saved.
import { describe, expect, it } from "vitest";
import { createChatDurableCache } from "@/stores/chats/chat-durable-cache";

function id(chatId: string): { epicId: string; chatId: string } {
  return { epicId: "epic-f6", chatId };
}

describe("createChatDurableCache LRU (ticket 15 review F6)", () => {
  it("refreshes recency on get(), not just set() - a read-but-not-rewritten entry survives eviction", () => {
    const cache = createChatDurableCache<string>(2);
    cache.set(id("a"), "value-a");
    cache.set(id("b"), "value-b");
    expect(cache.get(id("a"))).toBe("value-a");
    cache.set(id("c"), "value-c");
    expect(cache.get(id("a"))).toBe("value-a");
    expect(cache.get(id("b"))).toBeUndefined();
    expect(cache.get(id("c"))).toBe("value-c");
  });
});
