import { describe, expect, it } from "vitest";
import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";

const UUID_V5 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("cloudChatIdOf", () => {
  it("keeps an id the cloud can hold, a short one and a 36-character one", () => {
    const uuid = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90";
    expect(uuid).toHaveLength(36);
    expect(cloudChatIdOf(uuid)).toBe(uuid);
    expect(cloudChatIdOf("chat-1")).toBe("chat-1");
  });

  it("maps a phase chat id to the value its namespace fixes for good", () => {
    const id = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation";
    expect(id).toHaveLength(55);
    // uuid5 of the id under 9c81e4d5-2569-4d9c-bd3c-685ef23816f4, computed
    // with Python's uuid module.
    expect(cloudChatIdOf(id)).toBe("c8f38387-e5f8-5019-8f4f-a609a3f4f27e");
  });

  it("maps a 37-character id to a 36-character version-5 UUID, stably, and apart from another long id", () => {
    const id = "a".repeat(37);
    const other = "b".repeat(37);
    const mapped = cloudChatIdOf(id);

    expect(mapped).toHaveLength(36);
    expect(mapped).toMatch(UUID_V5);
    expect(cloudChatIdOf(id)).toBe(mapped);
    expect(cloudChatIdOf(other)).not.toBe(mapped);
  });
});
