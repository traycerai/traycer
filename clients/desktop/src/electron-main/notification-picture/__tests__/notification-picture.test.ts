import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodePng, encodePng } from "../png-rgba";

const electron = vi.hoisted(() => ({
  created: [] as Array<{ png: Buffer; empty: boolean }>,
  createFromBuffer: vi.fn(),
  createFromPath: vi.fn(),
  emptyBuffers: false,
  theme: { shouldUseDarkColors: false },
}));

vi.mock("electron", () => ({
  nativeTheme: electron.theme,
  nativeImage: {
    createFromBuffer: electron.createFromBuffer,
    createFromPath: electron.createFromPath,
  },
}));

vi.mock("../../app/logger", () => ({ log: { warn: vi.fn(), info: vi.fn() } }));

vi.mock("../../config/desktop-config", () => ({
  resolveDesktopConfig: () => ({ iconPath: "/app/icon.png" }),
}));

/** An icon whose 44 pixel PNG is a solid colour. */
function iconImage(rgba: number[]) {
  const data = new Uint8Array(44 * 44 * 4);
  for (let i = 0; i < 44 * 44; i++) data.set(rgba, i * 4);
  const png = encodePng({ width: 44, height: 44, data });
  return {
    isEmpty: () => false,
    resize: vi.fn(() => ({ toPNG: () => png })),
  };
}

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

function stubPlatform(platform: string): void {
  Object.defineProperty(process, "platform", { value: platform });
}

beforeEach(() => {
  vi.resetModules();
  electron.created = [];
  electron.emptyBuffers = false;
  electron.theme.shouldUseDarkColors = false;
  electron.createFromBuffer.mockReset();
  electron.createFromPath.mockReset();
  electron.createFromBuffer.mockImplementation((png: Buffer) => {
    electron.created.push({ png, empty: electron.emptyBuffers });
    return { png, isEmpty: () => electron.emptyBuffers };
  });
});

afterEach(() => {
  if (originalPlatform !== undefined) {
    Object.defineProperty(process, "platform", originalPlatform);
  }
});

async function load() {
  return import("../notification-picture");
}

function lastPixel(index: number, x: number, y: number): number[] {
  const raster = decodePng(electron.created[index].png);
  const at = (y * raster.width + x) * 4;
  return [...raster.data.subarray(at, at + 4)];
}

describe("notificationPicture", () => {
  it("lays the app icon on the lower right corner on linux", async () => {
    stubPlatform("linux");
    electron.createFromPath.mockReturnValue(iconImage([200, 100, 50, 255]));
    const { notificationPicture } = await load();

    const image = notificationPicture({ kind: "thread" });

    expect(image).not.toBeNull();
    expect(electron.createFromPath).toHaveBeenCalledWith("/app/icon.png");
    expect(lastPixel(0, 127, 127)).toEqual([200, 100, 50, 255]);
    expect(lastPixel(0, 128 - 44, 128 - 44)).toEqual([200, 100, 50, 255]);
    // The thread mark is empty at the top left: no badge there.
    expect(lastPixel(0, 0, 0)[3]).toBe(0);
  });

  it.each(["darwin", "win32"])("draws no badge on %s", async (platform) => {
    stubPlatform(platform);
    const { notificationPicture } = await load();

    expect(notificationPicture({ kind: "thread" })).not.toBeNull();

    expect(electron.createFromPath).not.toHaveBeenCalled();
    expect(lastPixel(0, 127, 127)[3]).toBe(0);
  });

  it("returns the cached picture for the same mark", async () => {
    stubPlatform("darwin");
    const { notificationPicture } = await load();

    const first = notificationPicture({ kind: "agent" });
    const second = notificationPicture({ kind: "agent" });
    const other = notificationPicture({ kind: "thread" });

    expect(second).toBe(first);
    expect(other).not.toBe(first);
    expect(electron.createFromBuffer).toHaveBeenCalledTimes(2);
  });

  it("draws a mascot in ink again once the theme flips", async () => {
    stubPlatform("darwin");
    const { notificationPicture } = await load();
    const appearance = { mark: null, color: "currentColor" };
    const mark = { kind: "bot", botChatId: "bot", appearance } as const;

    notificationPicture(mark);
    electron.theme.shouldUseDarkColors = true;
    notificationPicture(mark);

    const inks = electron.created.map(({ png }) => {
      const { data } = decodePng(png);
      const solid = data.findIndex((v, at) => at % 4 === 3 && v === 255);
      return data[solid - 1];
    });
    expect(inks).toEqual([0, 255]);
  });

  it("returns null for an empty image and does not cache it", async () => {
    stubPlatform("darwin");
    electron.emptyBuffers = true;
    const { notificationPicture } = await load();

    expect(notificationPicture({ kind: "thread" })).toBeNull();
    electron.emptyBuffers = false;
    expect(notificationPicture({ kind: "thread" })).not.toBeNull();
  });

  it("still draws the picture, without a badge, when the app icon cannot be read", async () => {
    stubPlatform("linux");
    electron.createFromPath.mockImplementation(() => {
      throw new Error("no icon");
    });
    const { notificationPicture } = await load();

    expect(notificationPicture({ kind: "agent" })).not.toBeNull();
    expect(lastPixel(0, 127, 127)[3]).toBe(0);
  });

  it("draws without a badge when the app icon is empty", async () => {
    stubPlatform("linux");
    electron.createFromPath.mockReturnValue({ isEmpty: () => true });
    const { notificationPicture } = await load();

    expect(notificationPicture({ kind: "agent" })).not.toBeNull();
    expect(lastPixel(0, 127, 127)[3]).toBe(0);
  });

  it("returns null when drawing throws", async () => {
    stubPlatform("darwin");
    electron.createFromBuffer.mockImplementation(() => {
      throw new Error("boom");
    });
    const { notificationPicture } = await load();

    expect(notificationPicture({ kind: "thread" })).toBeNull();
  });
});
