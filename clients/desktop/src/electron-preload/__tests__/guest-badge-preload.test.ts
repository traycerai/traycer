import { afterEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  contextBridge: {
    executeInMainWorld: ({ func }: { func: () => void }) => {
      func();
    },
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

it("leaves a page's navigator without the Badging API only", async () => {
  const methods = {
    setAppBadge: () => {},
    clearAppBadge: () => {},
    sendBeacon: () => {},
  };
  vi.stubGlobal("navigator", Object.create(methods));

  await import("../guest-badge-preload");

  expect("setAppBadge" in navigator).toBe(false);
  expect("clearAppBadge" in navigator).toBe(false);
  expect("sendBeacon" in navigator).toBe(true);
});
