import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clampScreencastDpr,
  screencastProfile,
} from "@/lib/browser-view/sessions/screencast-profile";
import { setMobileApp, setWebApp } from "@/lib/mobile-app";

afterEach(() => {
  setMobileApp(false);
  setWebApp(false);
  vi.restoreAllMocks();
});

describe("screencastProfile", () => {
  it("reports the device ratio unchanged off the installed app", () => {
    setMobileApp(false);
    const profile = screencastProfile();
    expect(profile.maxDpr).toBeNull();
    expect(clampScreencastDpr(profile, 3)).toBe(3);
    expect(clampScreencastDpr(profile, 1)).toBe(1);
  });

  it("clamps a phone's device ratio so the host stops sizing frames at 3x", () => {
    setMobileApp(true);
    const profile = screencastProfile();
    expect(clampScreencastDpr(profile, 3)).toBe(1.5);
  });

  it.each([
    { web: true, maxDpr: 1.5 },
    { web: false, maxDpr: null },
  ])(
    "with a finger, asks for a phone's picture on the website only (web: $web)",
    ({ web, maxDpr }) => {
      const real = window.matchMedia.bind(window);
      vi.spyOn(window, "matchMedia").mockImplementation((query) =>
        Object.defineProperty(real(query), "matches", {
          configurable: true,
          value: query === "(pointer: coarse)",
        }),
      );
      setWebApp(web);

      expect(screencastProfile().maxDpr).toBe(maxDpr);
    },
  );

  it("never raises a ratio the device reports below the ceiling", () => {
    setMobileApp(true);
    expect(clampScreencastDpr(screencastProfile(), 1)).toBe(1);
  });

  it("asks a phone for a cheaper frame than a desktop tile", () => {
    setMobileApp(false);
    const desktop = screencastProfile();
    setMobileApp(true);
    const mobile = screencastProfile();
    expect(mobile.quality).toBeLessThan(desktop.quality);
  });

  it("costs a phone frame a fraction of an unclamped one", () => {
    setMobileApp(true);
    const profile = screencastProfile();
    const viewport = { width: 390, height: 844 };
    const clamped =
      Math.min(
        viewport.width * clampScreencastDpr(profile, 3),
        profile.maxWidth,
      ) *
      Math.min(
        viewport.height * clampScreencastDpr(profile, 3),
        profile.maxHeight,
      );
    const unclamped = viewport.width * 3 * (viewport.height * 3);
    expect(clamped * 3).toBeLessThan(unclamped);
  });

  it.each([
    { name: "portrait", width: 390, height: 844 },
    { name: "landscape", width: 844, height: 390 },
  ])("keeps a rotated phone's pixel density in $name", ({ width, height }) => {
    setMobileApp(true);
    const profile = screencastProfile();
    const dpr = clampScreencastDpr(profile, 3);
    const frameWidth = Math.min(width * dpr, profile.maxWidth);
    const frameHeight = Math.min(height * dpr, profile.maxHeight);
    expect(frameWidth / width).toBe(dpr);
    expect(frameHeight / height).toBe(dpr);
  });
});
