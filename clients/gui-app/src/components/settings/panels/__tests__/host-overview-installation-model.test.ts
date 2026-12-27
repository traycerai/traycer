import { afterEach, describe, expect, it, vi } from "vitest";
import {
  abbreviateIdentifier,
  hostAddedDay,
} from "@/components/settings/panels/host-overview-installation-model";

afterEach(() => {
  vi.useRealTimers();
});

describe("hostAddedDay", () => {
  it("uses the Settings date", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 25, 12));
    expect(hostAddedDay(new Date(2026, 9, 24, 8, 35).toISOString())).toBe(
      "24 Oct",
    );
  });

  it("shows an unparsable timestamp as it came", () => {
    expect(hostAddedDay("yesterday-ish")).toBe("yesterday-ish");
  });
});

describe("abbreviateIdentifier", () => {
  it("keeps the head and tail of a long value, and a short one whole", () => {
    expect(abbreviateIdentifier("8f14e45f0000000000000000c9a2")).toBe(
      "8f14e45f…c9a2",
    );
    expect(abbreviateIdentifier("host-a")).toBe("host-a");
  });
});
