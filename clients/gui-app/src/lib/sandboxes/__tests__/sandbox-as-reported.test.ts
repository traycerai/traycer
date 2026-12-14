import { describe, expect, it } from "vitest";
import { sandboxAsReported } from "@traycer-clients/shared/sandboxes/sandbox-as-reported";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

const REPORTED = sandboxSummaryFixture({
  guestConfigured: false,
  guestConfigFailureReason: "disk full",
  phase: "degraded",
  routes: [{ route: "github", state: "ready", code: null }],
});

describe("sandboxAsReported", () => {
  it("withholds what the host last reported about its guest while the host is offline", () => {
    expect(sandboxAsReported(REPORTED, true)).toEqual({
      ...REPORTED,
      guestConfigured: null,
      guestConfigFailureReason: null,
      phase: null,
      routes: null,
    });
  });

  it("returns the same row while the host is not offline", () => {
    expect(sandboxAsReported(REPORTED, false)).toBe(REPORTED);
  });
});
