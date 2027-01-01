/**
 * An iPhone's browser says "like Mac OS X". The platform answer is read from
 * the browser's name when its file loads, so each case loads it afresh.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15";

describe("isMac on an iPhone", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("is false on the website and unchanged in other shells", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPHONE);
    vi.resetModules();
    const { isMac } = await import("@/lib/keybindings/platform");
    const { setWebApp } = await import("@/lib/mobile-app");

    expect(isMac()).toBe(true);
    setWebApp(true);
    expect(isMac()).toBe(false);
  });
});
