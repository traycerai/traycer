import { describe, expect, it } from "vitest";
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

  it("preserves >36-char focusArtifactId raw so non-chat specs/reviews are not mangled before record lookup", () => {
    const longSpecId = `${"t".repeat(36)}-spec`;
    const longReviewId = `${"t".repeat(36)}-plan-review`;
    const longChatId = `${"t".repeat(36)}-phase-conversation`;
    const search = (focusArtifactId: string) =>
      normalizeEpicFocusSearch({ focusArtifactId }).focusArtifactId;

    expect(search(` ${longSpecId} `)).toBe(longSpecId);
    expect(search(longReviewId)).toBe(longReviewId);
    expect(search(` ${longChatId} `)).toBe(longChatId);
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
