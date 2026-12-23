import { describe, expect, it } from "vitest";
import { CHAT_SET_ASIDE_CODE } from "@traycer/protocol/host/agent/gui/subscribe";

/**
 * The code a host closes a chat stream with when its task's update set the
 * chat aside. The app reads it by this spelling: a host and an app that
 * disagree on it would show the chat as damaged.
 */
describe("CHAT_SET_ASIDE_CODE", () => {
  it("is the string the app recognises", () => {
    expect(CHAT_SET_ASIDE_CODE).toBe("CHAT_SET_ASIDE");
  });
});
