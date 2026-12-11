import { describe, expect, it } from "vitest";
import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import { normalizeEpicFocusSearch } from "@/routes/epic-route-search";

describe("normalizeEpicFocusSearch", () => {
  it("trims blank search params before accepting focus state", () => {
    expect(
      normalizeEpicFocusSearch({
        focusedAt: "   ",
        focusArtifactId: "   ",
        focusAgentPublicId: undefined,
        focusThreadId: "\t",
        migrationSource: "phase",
        focusPaneId: " ",
        focusTileInstanceId: "\n",
      }),
    ).toEqual({
      focusedAt: undefined,
      focusArtifactId: undefined,
      focusAgentPublicId: undefined,
      focusThreadId: undefined,
      migrationSource: "phase",
      focusPaneId: undefined,
      focusTileInstanceId: undefined,
    });
  });

  it("trims valid string focus params", () => {
    expect(
      normalizeEpicFocusSearch({
        focusedAt: " 42 ",
        focusArtifactId: " artifact-1 ",
        focusAgentPublicId: undefined,
        focusThreadId: " thread-1 ",
        migrationSource: undefined,
        focusPaneId: " pane-1 ",
        focusTileInstanceId: " tile-1 ",
      }),
    ).toEqual({
      focusedAt: 42,
      focusArtifactId: "artifact-1",
      focusAgentPublicId: undefined,
      focusThreadId: "thread-1",
      migrationSource: undefined,
      focusPaneId: "pane-1",
      focusTileInstanceId: "tile-1",
    });
  });

  it("focuses a pre-cloud chat by its cloud id and any other node by its own id", () => {
    const writtenId = `${"t".repeat(36)}-phase-conversation`;
    const search = (focusArtifactId: string) =>
      normalizeEpicFocusSearch({ focusArtifactId }).focusArtifactId;

    expect(search(` ${writtenId} `)).toBe(cloudChatIdOf(writtenId));
    expect(search("artifact-1")).toBe("artifact-1");
  });

  it("defaults absent nested focus params to undefined", () => {
    expect(normalizeEpicFocusSearch({})).toEqual({
      focusedAt: undefined,
      focusArtifactId: undefined,
      focusAgentPublicId: undefined,
      focusThreadId: undefined,
      migrationSource: undefined,
      focusPaneId: undefined,
      focusTileInstanceId: undefined,
    });
  });
});
