import type { IpcMainInvokeEvent } from "electron";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const electronMock = vi.hoisted(() => ({
  fromWebContents: vi.fn(),
}));

vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents: electronMock.fromWebContents },
}));

import { captureWindowRegion } from "../window-capture";

const PNG_BYTES = Uint8Array.from([137, 80, 78, 71]);
const SQUARE = { x: 0, y: 0, width: 10, height: 10, edges: "cover" };

interface Harness {
  readonly capturePage: Mock;
  readonly invoke: (input: unknown) => Promise<ArrayBuffer | null>;
}

/** `ownerWebContents` is what the window reports as its own; it differs from the sender to model a foreign frame. */
function harness(options: {
  readonly zoom: number;
  readonly content: readonly [number, number];
  readonly imageEmpty: boolean;
  readonly windowOwnsSender: boolean;
  readonly windowFound: boolean;
}): Harness {
  const capturePage = vi.fn(async () => ({
    isEmpty: () => options.imageEmpty,
    toPNG: () => Buffer.from(PNG_BYTES),
  }));
  const sender = { getZoomFactor: () => options.zoom, capturePage };
  const window = {
    isDestroyed: () => false,
    webContents: options.windowOwnsSender ? sender : {},
    getContentSize: () => [...options.content],
  };
  electronMock.fromWebContents.mockReturnValue(
    options.windowFound ? window : null,
  );
  return {
    capturePage,
    invoke: (input) => {
      // Only `sender` is read; the rest of the Electron event is irrelevant here.
      const event: IpcMainInvokeEvent = Object.assign(Object.create(null), {
        sender,
      });
      return captureWindowRegion(event, input);
    },
  };
}

function ordinary(overrides: Partial<Parameters<typeof harness>[0]>): Harness {
  return harness({
    zoom: 1,
    content: [1000, 800],
    imageEmpty: false,
    windowOwnsSender: true,
    windowFound: true,
    ...overrides,
  });
}

beforeEach(() => {
  electronMock.fromWebContents.mockReset();
});

describe("captureWindowRegion", () => {
  it("captures the requested rect and returns the PNG bytes", async () => {
    const { invoke, capturePage } = ordinary({});

    const bytes = await invoke({
      x: 10,
      y: 20,
      width: 100,
      height: 50,
      edges: "cover",
    });

    expect(capturePage).toHaveBeenCalledWith({
      x: 10,
      y: 20,
      width: 100,
      height: 50,
    });
    expect(bytes === null ? [] : [...new Uint8Array(bytes)]).toEqual([
      ...PNG_BYTES,
    ]);
  });

  it("converts CSS pixels to device pixels with the page zoom, widening to whole pixels", async () => {
    const { invoke, capturePage } = ordinary({ zoom: 1.5 });

    await invoke({ x: 10, y: 10, width: 100.2, height: 50, edges: "cover" });

    // floor(15), floor(15); right ceil(165.3) = 166, bottom ceil(90) = 90.
    expect(capturePage).toHaveBeenCalledWith({
      x: 15,
      y: 15,
      width: 151,
      height: 75,
    });
  });

  // In CSS pixels its edges are 10.25 and 1000.25 across, 20.25 and 520.75
  // down; rounding outward would send 1001 and 1201 as the right edge.
  it.each([
    [1, { x: 11, y: 21, width: 989, height: 499 }],
    [1.2, { x: 13, y: 25, width: 1187, height: 599 }],
  ])(
    "takes only the whole pixels inside an inside rect, at zoom %s",
    async (zoom, asked) => {
      // Wider than the rect, so that the window does not cut it for us.
      const { invoke, capturePage } = ordinary({
        zoom,
        content: [1600, 1000],
      });

      await invoke({
        x: 10.25,
        y: 20.25,
        width: 990,
        height: 500.5,
        edges: "inside",
      });

      expect(capturePage).toHaveBeenCalledWith(asked);
    },
  );

  it("covers the whole of a zoomed window for the share picture", async () => {
    const { invoke, capturePage } = ordinary({ zoom: 1.2 });

    // The page's own size is the window's cut down: 1000 / 1.2 and 800 / 1.2.
    await invoke({ x: 0, y: 0, width: 833, height: 666, edges: "cover" });

    expect(capturePage).toHaveBeenCalledWith({
      x: 0,
      y: 0,
      width: 1000,
      height: 800,
    });
  });

  it("answers no bytes, and captures nothing, when an inside rect holds no whole pixel", async () => {
    const { invoke, capturePage } = ordinary({});

    const bytes = await invoke({
      x: 10.25,
      y: 10,
      width: 0.5,
      height: 20,
      edges: "inside",
    });

    expect(bytes?.byteLength).toBe(0);
    expect(capturePage).not.toHaveBeenCalled();
  });

  it("clamps a rect that spills past the content area to the window", async () => {
    const { invoke, capturePage } = ordinary({ content: [200, 100] });

    await invoke({ x: -30, y: 50, width: 500, height: 500, edges: "cover" });

    expect(capturePage).toHaveBeenCalledWith({
      x: 0,
      y: 50,
      width: 200,
      height: 50,
    });
  });

  it("refuses a rect wholly outside the window without capturing", async () => {
    const { invoke, capturePage } = ordinary({ content: [200, 100] });

    for (const x of [300, -80])
      expect(
        await invoke({ x, y: 10, width: 50, height: 50, edges: "cover" }),
      ).toBeNull();
    expect(capturePage).not.toHaveBeenCalled();
  });

  it("refuses malformed or empty rects", async () => {
    const { invoke, capturePage } = ordinary({});

    for (const input of [
      null,
      "rect",
      { x: 0, y: 0, width: 10, edges: "cover" },
      { x: 0, y: 0, width: Number.NaN, height: 10, edges: "cover" },
      {
        x: 0,
        y: 0,
        width: Number.POSITIVE_INFINITY,
        height: 10,
        edges: "cover",
      },
      { x: "0", y: 0, width: 10, height: 10, edges: "cover" },
      { x: 0, y: 0, width: 0, height: 10, edges: "cover" },
      { x: 0, y: 0, width: 10, height: -1, edges: "cover" },
      { x: 0, y: 0, width: 10, height: 10, edges: "outside" },
    ]) {
      expect(await invoke(input)).toBeNull();
    }
    expect(capturePage).not.toHaveBeenCalled();
  });

  it("captures only the window that owns the requesting web contents", async () => {
    const foreign = ordinary({ windowOwnsSender: false });
    expect(await foreign.invoke(SQUARE)).toBeNull();
    expect(foreign.capturePage).not.toHaveBeenCalled();

    const noWindow = ordinary({ windowFound: false });
    expect(await noWindow.invoke(SQUARE)).toBeNull();
    expect(noWindow.capturePage).not.toHaveBeenCalled();
  });

  it("returns null when the capture produced no image", async () => {
    const { invoke, capturePage } = ordinary({ imageEmpty: true });

    expect(await invoke(SQUARE)).toBeNull();
    expect(capturePage).toHaveBeenCalledTimes(1);
  });
});
