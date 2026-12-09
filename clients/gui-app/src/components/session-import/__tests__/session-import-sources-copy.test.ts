import { describe, expect, it } from "vitest";
import { sessionImportSourcesCopy } from "@/components/session-import/session-import-sources-copy";

describe("sessionImportSourcesCopy", () => {
  it("names Antigravity only for a host that imports its chats", () => {
    expect(sessionImportSourcesCopy(false)).toBe(
      "Bring work you already started in Claude Code, Codex, or OpenCode into Traycer as tasks.",
    );
    expect(sessionImportSourcesCopy(true)).toBe(
      "Bring work you already started in Claude Code, Codex, Antigravity, or OpenCode into Traycer as tasks.",
    );
  });
});
