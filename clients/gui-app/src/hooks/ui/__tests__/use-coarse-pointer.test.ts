import { afterEach, describe, expect, it, vi } from "vitest";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  isCoarsePointer,
  isPhoneOrTabletBrowser,
} from "@/hooks/ui/use-coarse-pointer";

const platform = vi.hoisted(() => ({ mac: false }));
vi.mock("@/lib/keybindings/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/keybindings/platform")>()),
  isMac: () => platform.mac,
}));

const realMatchMedia = window.matchMedia.bind(window);

function answerEveryQuery(matches: boolean): void {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string): MediaQueryList =>
      Object.defineProperty(realMatchMedia(query), "matches", {
        configurable: true,
        value: matches,
      }),
  );
}

afterEach(() => {
  setPhoneLayoutOnly(false);
  vi.restoreAllMocks();
});

// `isCoarsePointer` is the imperative read of the same snapshot the hook uses.
describe("coarse pointer snapshot", () => {
  it("follows the media query in a browser window", () => {
    answerEveryQuery(false);
    expect(isCoarsePointer()).toBe(false);

    answerEveryQuery(true);
    expect(isCoarsePointer()).toBe(true);
  });

  it("is coarse in the installed app even when a stylus reads as fine", () => {
    setPhoneLayoutOnly(true);
    answerEveryQuery(false);

    expect(isCoarsePointer()).toBe(true);
  });
});

describe("isPhoneOrTabletBrowser", () => {
  afterEach(() => {
    platform.mac = false;
    Reflect.deleteProperty(navigator, "maxTouchPoints");
  });

  it.each([
    { device: "a finger", coarse: true, mac: false, touches: 5, is: true },
    { device: "a mouse", coarse: false, mac: false, touches: 0, is: false },
    {
      device: "an iPad with a trackpad",
      coarse: false,
      mac: true,
      touches: 5,
      is: true,
    },
    { device: "a real Mac", coarse: false, mac: true, touches: 0, is: false },
  ])("answers $is for $device", ({ coarse, mac, touches, is }) => {
    answerEveryQuery(coarse);
    platform.mac = mac;
    Object.defineProperty(navigator, "maxTouchPoints", {
      configurable: true,
      value: touches,
    });

    expect(isPhoneOrTabletBrowser()).toBe(is);
  });
});
