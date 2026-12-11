import { describe, expect, it } from "vitest";
import {
  CHAT_SUBSCRIBE_PERSON_REACTION_MINOR,
  chatSubscribeSupportsPersonReaction,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";

describe("the chat line gate, chatSubscribeSupportsPersonReaction", () => {
  it("is no for a line not negotiated yet", () => {
    expect(chatSubscribeSupportsPersonReaction(null)).toBe(false);
  });

  it("is no one minor below the reaction minor", () => {
    expect(
      chatSubscribeSupportsPersonReaction({
        major: 1,
        minor: CHAT_SUBSCRIBE_PERSON_REACTION_MINOR - 1,
      }),
    ).toBe(false);
    expect(chatSubscribeSupportsPersonReaction({ major: 1, minor: 52 })).toBe(
      false,
    );
  });

  it("is no for a major other than 1, however high the minor", () => {
    expect(
      chatSubscribeSupportsPersonReaction({
        major: 2,
        minor: CHAT_SUBSCRIBE_PERSON_REACTION_MINOR,
      }),
    ).toBe(false);
    expect(chatSubscribeSupportsPersonReaction({ major: 0, minor: 99 })).toBe(
      false,
    );
  });

  it("is yes at the reaction minor and above it", () => {
    expect(
      chatSubscribeSupportsPersonReaction({
        major: 1,
        minor: CHAT_SUBSCRIBE_PERSON_REACTION_MINOR,
      }),
    ).toBe(true);
    expect(chatSubscribeSupportsPersonReaction({ major: 1, minor: 60 })).toBe(
      true,
    );
  });
});
