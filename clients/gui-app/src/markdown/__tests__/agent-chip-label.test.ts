import { describe, expect, it } from "vitest";
import { titleOrUntitled } from "@/markdown/components/agent-chip-label";

describe("titleOrUntitled", () => {
  it.each([
    ["bot", "New bot"],
    ["thread", "New thread"],
    ["agent", "Untitled worker"],
    ["chat", "Untitled agent"],
  ] as const)("names an untitled %s %s", (kind, expected) => {
    expect(titleOrUntitled(null, kind)).toBe(expected);
    expect(titleOrUntitled("", kind)).toBe(expected);
    expect(titleOrUntitled("  \n", kind)).toBe(expected);
  });

  it.each(["bot", "thread", "agent", "chat"] as const)(
    "keeps a title, whatever the %s kind",
    (kind) => {
      expect(titleOrUntitled("Release plan", kind)).toBe("Release plan");
    },
  );
});
