import { afterEach, describe, expect, it, vi } from "vitest";
import { setMobileApp } from "@/lib/mobile-app";

const platformMock = vi.hoisted(() => ({ isMac: false }));
vi.mock("@/lib/keybindings/platform", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/keybindings/platform")>();
  return { ...actual, isMac: () => platformMock.isMac };
});

import {
  advertisedChord,
  browserKeepsChord,
} from "@/lib/keybindings/shortcut-hints";

const BROWSER_RESERVED_CHORDS = [
  "mod+n",
  "mod+shift+n",
  "mod+t",
  "mod+shift+t",
  "mod+w",
  "mod+shift+w",
] as const;

describe("browserKeepsChord and advertisedChord", () => {
  afterEach(() => {
    delete (window as { runnerHost?: unknown }).runnerHost;
    setMobileApp(false);
    platformMock.isMac = false;
  });

  it("hides all six browser-reserved chords in a browser tab and keeps non-reserved ones", () => {
    for (const chord of BROWSER_RESERVED_CHORDS) {
      expect(browserKeepsChord(chord)).toBe(true);
      expect(advertisedChord(chord)).toBeNull();
    }
    expect(browserKeepsChord("mod+shift+e")).toBe(false);
    expect(advertisedChord("mod+shift+e")).toBe("mod+shift+e");
    expect(advertisedChord(null)).toBeNull();
  });

  it("keeps reserved chords on desktop where the shell delivers them", () => {
    (window as { runnerHost?: unknown }).runnerHost = {};

    expect(browserKeepsChord("mod+n")).toBe(false);
    expect(advertisedChord("mod+n")).toBe("mod+n");
  });

  it("does not treat the installed mobile app as a browser tab", () => {
    setMobileApp(true);

    expect(browserKeepsChord("mod+n")).toBe(false);
  });

  it("treats stored ctrl+n as reserved off macOS after canonicalization", () => {
    platformMock.isMac = false;

    expect(browserKeepsChord("ctrl+n")).toBe(true);
    expect(advertisedChord("ctrl+n")).toBeNull();
  });

  it("keeps reserved chords in an installed app window (display-mode: standalone) and hides them in a browser tab", () => {
    const originalMatchMedia = window.matchMedia;
    let activeDisplayMode: "standalone" | "browser" = "standalone";
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query === `(display-mode: ${activeDisplayMode})`,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });

    try {
      expect(browserKeepsChord("mod+n")).toBe(false);
      expect(advertisedChord("mod+n")).toBe("mod+n");

      activeDisplayMode = "browser";
      expect(browserKeepsChord("mod+n")).toBe(true);
      expect(advertisedChord("mod+n")).toBeNull();
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });
});
