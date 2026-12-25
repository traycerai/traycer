import { describe, expect, it } from "vitest";
import { chat, HOST, thread } from "../../../task/__tests__/fixtures";
import { settingsSource } from "../settings-source";

const ELSEWHERE = "host-elsewhere";

describe("settingsSource", () => {
  it("gives a thread its bot's settings over a newer chat and a remembered run", () => {
    const rows = [
      chat("bot", { hostId: ELSEWHERE }),
      chat("newer", { createdAt: 9 }),
      thread("t", "bot", {}),
    ];
    expect(settingsSource(rows, "t", HOST, true)).toEqual({
      id: "bot",
      hostId: ELSEWHERE,
      isThread: true,
    });
  });

  it("prefers this computer's newest chat to a newer one elsewhere, never itself", () => {
    const rows = [
      chat("old", { createdAt: 1 }),
      chat("here", { createdAt: 2 }),
      chat("elsewhere", { createdAt: 3, hostId: ELSEWHERE }),
      chat("self", { createdAt: 4 }),
    ];
    expect(settingsSource(rows, "self", HOST, false)).toEqual({
      id: "here",
      hostId: HOST,
      isThread: false,
    });
  });

  it("falls back to another computer when this one has no other chat", () => {
    const rows = [
      chat("elsewhere", { hostId: ELSEWHERE }),
      chat("self", { createdAt: 2 }),
    ];
    expect(settingsSource(rows, "self", HOST, false)?.id).toBe("elsewhere");
  });

  it("borrows nothing for a bot when a last run is remembered", () => {
    const rows = [chat("other", {}), chat("self", {})];
    expect(settingsSource(rows, "self", HOST, true)).toBeNull();
  });
});
