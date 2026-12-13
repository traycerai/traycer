import { describe, expect, it } from "vitest";
import {
  CHAT_DESCRIPTION_MAX_LENGTH,
  chatDescriptionSchema,
  setChatDescriptionRequestSchema,
} from "@traycer/protocol/host/epic/chat-description";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";

describe("chat description", () => {
  it("accepts 500 characters, refuses 501 and refuses empty", () => {
    expect(CHAT_DESCRIPTION_MAX_LENGTH).toBe(500);
    expect(chatDescriptionSchema.safeParse("a".repeat(500)).success).toBe(true);
    expect(chatDescriptionSchema.safeParse("a".repeat(501)).success).toBe(
      false,
    );
    expect(chatDescriptionSchema.safeParse("").success).toBe(false);
  });

  it("the set request accepts null to clear and refuses a missing description", () => {
    const base = { epicId: "epic-1", chatId: "chat-1" };
    expect(
      setChatDescriptionRequestSchema.safeParse({ ...base, description: null })
        .success,
    ).toBe(true);
    expect(
      setChatDescriptionRequestSchema.safeParse({
        ...base,
        description: "Triages issues",
      }).success,
    ).toBe(true);
    expect(setChatDescriptionRequestSchema.safeParse(base).success).toBe(false);
    expect(
      setChatDescriptionRequestSchema.safeParse({ ...base, description: "" })
        .success,
    ).toBe(false);
  });

  it("registers epic.setChatDescription as an unsupported-degrading optional method", () => {
    const entry = hostRpcRegistry["epic.setChatDescription"];
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(entry[1].latestMinor).toBe(0);
  });
});
