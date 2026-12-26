import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { openWithSystemHandler, logCalls } = vi.hoisted(() => ({
  openWithSystemHandler: vi.fn<(url: string) => Promise<void>>(),
  logCalls: [] as Array<{
    readonly level: string;
    readonly args: readonly unknown[];
  }>,
}));

vi.mock("electron", () => ({
  session: {},
}));

vi.mock("../open-external", () => ({ openWithSystemHandler }));

vi.mock("../logger", () => ({
  log: {
    warn: (...args: unknown[]) => logCalls.push({ level: "warn", args }),
    error: (...args: unknown[]) => logCalls.push({ level: "error", args }),
    info: (...args: unknown[]) => logCalls.push({ level: "info", args }),
    debug: (...args: unknown[]) => logCalls.push({ level: "debug", args }),
  },
}));

import { installNavigationGuard, safelyOpenExternal } from "../security";

class FakeNavigationContents extends EventEmitter {
  getURL(): string {
    return "app://renderer/index.html";
  }
}

describe("safelyOpenExternal connector return rejection", () => {
  beforeEach(() => {
    openWithSystemHandler.mockReset();
    logCalls.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects an app return scheme before calling the OS and logs no link payload", async () => {
    const privateLink =
      "traycer://connector/return#recorded-fake-receipt-and-code";

    await expect(safelyOpenExternal(privateLink)).resolves.toBe(false);

    expect(openWithSystemHandler).not.toHaveBeenCalled();
    expect(logCalls).toEqual([
      { level: "warn", args: ["[security] openExternal rejected: scheme"] },
    ]);
  });

  it.each(["file:///etc/passwd", "javascript:alert(1)"])(
    "never passes a dangerous scheme (%s) to the system handler",
    async (url) => {
      await expect(safelyOpenExternal(url)).resolves.toBe(false);

      expect(openWithSystemHandler).not.toHaveBeenCalled();
    },
  );

  it("does not log private link details when an allowed external open fails", async () => {
    openWithSystemHandler.mockRejectedValueOnce(
      new Error("recorded fake callback with code and receipt"),
    );
    const privateUrl =
      "https://example.invalid/path?code=recorded-fake-code&receipt=recorded-fake-receipt";

    await expect(safelyOpenExternal(privateUrl)).resolves.toBe(false);

    expect(openWithSystemHandler).toHaveBeenCalledWith(privateUrl);
    expect(logCalls).toEqual([
      { level: "error", args: ["[security] openExternal failed"] },
    ]);
  });

  it("logs no unparseable URL bytes", async () => {
    const privateUrl = "not a URL with recorded-fake-code";

    await expect(safelyOpenExternal(privateUrl)).resolves.toBe(false);

    expect(openWithSystemHandler).not.toHaveBeenCalled();
    expect(logCalls).toEqual([
      {
        level: "warn",
        args: ["[security] openExternal rejected: unparseable"],
      },
    ]);
  });

  it("blocks cross-origin renderer navigation with a URL-free log", () => {
    const webContents = new FakeNavigationContents() as WebContents;
    const preventDefault = vi.fn();
    const privateUrl =
      "https://example.invalid/path?code=recorded-fake-code&receipt=recorded-fake-receipt";
    installNavigationGuard(webContents);

    webContents.emit("will-navigate", { preventDefault }, privateUrl);

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(openWithSystemHandler).toHaveBeenCalledWith(privateUrl);
    expect(logCalls).toEqual([
      { level: "warn", args: ["[security] navigation blocked"] },
    ]);
  });
});
