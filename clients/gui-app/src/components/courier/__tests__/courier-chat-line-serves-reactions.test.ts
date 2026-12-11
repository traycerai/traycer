import { describe, expect, it } from "vitest";
import { CHAT_SUBSCRIBE_PERSON_REACTION_MINOR } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { chatLineServesReactions } from "@/components/courier/courier-reactions";

describe("chatLineServesReactions", () => {
  it("is no for a line not negotiated yet", () => {
    expect(chatLineServesReactions(null)).toBe(false);
  });

  it("is no one minor below the reaction minor", () => {
    expect(
      chatLineServesReactions({
        major: 1,
        minor: CHAT_SUBSCRIBE_PERSON_REACTION_MINOR - 1,
      }),
    ).toBe(false);
    expect(chatLineServesReactions({ major: 1, minor: 52 })).toBe(false);
  });

  it("is no for a major other than 1, however high the minor", () => {
    expect(
      chatLineServesReactions({
        major: 2,
        minor: CHAT_SUBSCRIBE_PERSON_REACTION_MINOR,
      }),
    ).toBe(false);
    expect(chatLineServesReactions({ major: 0, minor: 99 })).toBe(false);
  });

  it("is yes at the reaction minor and above it", () => {
    expect(
      chatLineServesReactions({
        major: 1,
        minor: CHAT_SUBSCRIBE_PERSON_REACTION_MINOR,
      }),
    ).toBe(true);
    expect(chatLineServesReactions({ major: 1, minor: 60 })).toBe(true);
  });
});
