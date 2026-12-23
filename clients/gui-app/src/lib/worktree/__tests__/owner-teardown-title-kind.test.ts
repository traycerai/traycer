import { describe, expect, it } from "vitest";
import { teardownOwnerDisplayName } from "../owner-teardown-snapshot";

describe("teardownOwnerDisplayName treats every untitled name as no name", () => {
  it.each(["New bot", "New thread", "Untitled agent", "Untitled chat", ""])(
    "names a chat labelled %j as This agent",
    (label) => {
      expect(teardownOwnerDisplayName(label)).toBe("This agent");
    },
  );

  it.each(["  New bot  ", "\tNew thread\n"])(
    "ignores the whitespace around %j",
    (label) => {
      expect(teardownOwnerDisplayName(label)).toBe("This agent");
    },
  );

  it("keeps a real title, even one that merely contains an untitled name", () => {
    expect(teardownOwnerDisplayName("Fix login")).toBe("Fix login");
    expect(teardownOwnerDisplayName("New bot for triage")).toBe(
      "New bot for triage",
    );
  });
});
