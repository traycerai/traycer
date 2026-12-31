/**
 * A region of the page cut from the picture already on screen. jsdom draws
 * nothing, so the canvas's 2d context and its PNG are faked at the canvas
 * prototype and the test reads what was asked of them.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cropFrameRegion } from "@/lib/browser-view/tiles/frame-region-crop";

const PNG = "data:image/png;base64,cropped";

type Blit = readonly unknown[];

const ownGetContext = Object.getOwnPropertyDescriptor(
  HTMLCanvasElement.prototype,
  "getContext",
);
const ownToDataUrl = Object.getOwnPropertyDescriptor(
  HTMLCanvasElement.prototype,
  "toDataURL",
);

function restoreCanvasProperty(
  name: "getContext" | "toDataURL",
  original: PropertyDescriptor | undefined,
): void {
  if (original === undefined)
    Reflect.deleteProperty(HTMLCanvasElement.prototype, name);
  else Object.defineProperty(HTMLCanvasElement.prototype, name, original);
}

afterEach(() => {
  restoreCanvasProperty("getContext", ownGetContext);
  restoreCanvasProperty("toDataURL", ownToDataUrl);
});

/** A 2d context that records each `drawImage`, and a canvas PNG of `PNG`. */
function recordBlits(): Blit[] {
  const blits: Blit[] = [];
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({
      drawImage: (...args: readonly unknown[]) => {
        blits.push(args);
      },
    }),
  });
  Object.defineProperty(HTMLCanvasElement.prototype, "toDataURL", {
    configurable: true,
    value: (type: string) => (type === "image/png" ? PNG : "wrong type"),
  });
  return blits;
}

function image(width: number, height: number): HTMLImageElement {
  const element = document.createElement("img");
  Object.defineProperty(element, "naturalWidth", { value: width });
  Object.defineProperty(element, "naturalHeight", { value: height });
  return element;
}

function video(width: number, height: number): HTMLVideoElement {
  const element = document.createElement("video");
  Object.defineProperty(element, "videoWidth", { value: width });
  Object.defineProperty(element, "videoHeight", { value: height });
  return element;
}

const FRAME = { width: 800, height: 450 };

describe("cropFrameRegion", () => {
  it("cuts a region of a JPEG still at its pixel scale", () => {
    const blits = recordBlits();
    const still = image(1600, 900);

    const picture = cropFrameRegion(still, FRAME, {
      x: 100,
      y: 50,
      width: 150,
      height: 75,
    });

    expect(picture).toBe(PNG);
    expect(blits).toEqual([[still, 200, 100, 300, 150, 0, 0, 150, 75]]);
  });

  it("scales a padded video frame by its page's one scale on both axes", () => {
    const blits = recordBlits();
    const frame = video(1920, 1088);

    cropFrameRegion(frame, FRAME, { x: 100, y: 50, width: 100, height: 50 });

    // min(1920 / 800, 1088 / 450) = 2.4: the rows below the page are padding.
    expect(blits).toEqual([[frame, 240, 120, 240, 120, 0, 0, 100, 50]]);
  });

  it("keeps a region partly off the page to the page", () => {
    const blits = recordBlits();
    const still = image(800, 450);

    cropFrameRegion(still, FRAME, { x: -20, y: 400, width: 100, height: 100 });

    expect(blits).toEqual([[still, 0, 400, 80, 50, 0, 0, 80, 50]]);
  });

  it("cuts nothing from a region wholly off the page", () => {
    const blits = recordBlits();

    expect(
      cropFrameRegion(image(800, 450), FRAME, {
        x: 900,
        y: 10,
        width: 50,
        height: 50,
      }),
    ).toBeNull();
    expect(blits).toEqual([]);
  });

  it("cuts nothing from a source with no picture yet", () => {
    const blits = recordBlits();

    expect(
      cropFrameRegion(image(0, 0), FRAME, {
        x: 10,
        y: 10,
        width: 50,
        height: 50,
      }),
    ).toBeNull();
    expect(blits).toEqual([]);
  });

  it("draws a large region at 192 pixels on its longest edge", () => {
    const blits = recordBlits();
    const still = image(800, 450);

    cropFrameRegion(still, FRAME, { x: 0, y: 0, width: 400, height: 200 });

    expect(blits).toEqual([[still, 0, 0, 400, 200, 0, 0, 192, 96]]);
  });
});
