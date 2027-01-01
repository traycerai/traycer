import { describe, expect, it } from "vitest";
import { providerNoticeKindSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import { isFallbackNoticeKind } from "@/components/chat/fallback/fallback-notice-kinds";

describe("isFallbackNoticeKind", () => {
  it("is true for every fallback-engine notice kind and false for every other provider notice", () => {
    // Pin known kinds so a rename cannot silently empty the loop's coverage.
    expect(providerNoticeKindSchema.options).toContain("fallback_applied");
    expect(providerNoticeKindSchema.options).toContain("fallback_wait_resumed");
    expect(providerNoticeKindSchema.options).toContain("fallback_settled");
    expect(providerNoticeKindSchema.options).toContain("fallback_returned");
    expect(providerNoticeKindSchema.options).toContain(
      "fallback_return_blocked",
    );

    let trueCount = 0;
    for (const kind of providerNoticeKindSchema.options) {
      // The prefix catches new kinds missing from the GUI set. The count
      // independently catches a change in the schema's fallback kinds.
      const expected = kind.startsWith("fallback_");
      if (expected) trueCount += 1;
      expect(isFallbackNoticeKind(kind)).toBe(expected);
    }
    expect(trueCount).toBe(5);
  });
});
