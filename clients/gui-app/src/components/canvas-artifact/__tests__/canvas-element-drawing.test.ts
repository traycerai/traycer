import { afterEach, describe, expect, it, vi } from "vitest";
import { pngBytesWithHeader } from "@/lib/composer/__tests__/composer-image-preparation-fixtures";
import { drawPickedElement } from "../canvas-element-drawing";
import type { DrawnElement } from "@/lib/sandbox/draw-element";
import {
  BOARD_PATH,
  SCRIPT_MADE,
  disposeBridges,
  drawingOf,
  mountedTestBoard,
  realBridge,
  type MountedTestBoard,
} from "./canvas-edit-test-support";
import { pageView } from "../test-support/page-view";

// What a page draws of a picked element, as a send takes it. The drawing is
// read and decoded for real; the page's answer is what each test gives.

/** Where the board lies on its canvas. */
const BOARD_FRAME = { x: 0, y: 0, w: 640, h: 360 };

/** The ways another page takes the place of the pressed element's. */
const REPLACEMENTS = [
  "another frame and bridge",
  "a new document in the same frame",
  "a page asked for in the same frame",
] as const;

interface Pane {
  readonly first: MountedTestBoard;
  readonly second: MountedTestBoard;
  readonly replaceBy: (replacement: (typeof REPLACEMENTS)[number]) => void;
}

/** A pane that shows the first board until a test has its page replaced. */
function pane(): Pane {
  const first = mountedTestBoard(realBridge());
  const second = mountedTestBoard(realBridge());
  return {
    first,
    second,
    replaceBy: (replacement) => {
      switch (replacement) {
        case "another frame and bridge":
          first.registry.update(BOARD_PATH, {
            frame: second.frame,
            bridge: second.bridge,
          });
          break;
        case "a new document in the same frame":
          vi.spyOn(first.bridge, "servedDocumentGeneration").mockReturnValue(7);
          break;
        case "a page asked for in the same frame":
          vi.spyOn(first.bridge, "isBeingReplaced").mockReturnValue(true);
          break;
      }
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  disposeBridges();
  document.body.replaceChildren();
});

describe("a drawing its page gives", () => {
  it("is taken as it is, up to 2,000 pixels across", async () => {
    const mounted = mountedTestBoard(realBridge());
    const drawing = pngBytesWithHeader(2000, 1500, 64);
    mounted.draw.mockResolvedValue(drawingOf(drawing));

    await expect(
      drawPickedElement(mounted.registry, SCRIPT_MADE),
    ).resolves.toEqual(drawing);
  });

  it.each<readonly [string, number, boolean]>([
    ["is taken of an element in its board's page", 40, true],
    ["is none for one that the page says is out of it", 2000, false],
  ])("%s", async (_, x, isTaken) => {
    // jsdom paints nothing: here no mark covers anything.
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext = () => ({
          scale: () => undefined,
          translate: () => undefined,
          getImageData: () => ({ data: new Uint8ClampedArray(4) }),
        });
      },
    );
    const mounted = mountedTestBoard(realBridge());
    const boards = new Map([[BOARD_PATH, { page: "", frame: BOARD_FRAME }]]);
    mounted.registry.setView(
      pageView({
        page: "",
        placedBoards: boards,
        placedOn: () => ({ notes: new Map(), boards }),
      }),
    );
    const drawing = pngBytesWithHeader(10, 10, 64);
    mounted.draw.mockResolvedValue({
      ...drawingOf(drawing),
      box: { ...SCRIPT_MADE.element.box, x },
    });

    await expect(
      drawPickedElement(mounted.registry, SCRIPT_MADE),
    ).resolves.toEqual(isTaken ? drawing : null);
  });

  /** A header as a PNG has it, under another signature. */
  const notPng = pngBytesWithHeader(10, 10, 64);
  notPng[1] = 0x00;

  it.each([
    ["says it is a PNG and is none", notPng, 0],
    ["says it is 2,001 pixels across", pngBytesWithHeader(2001, 10, 64), 0],
    ["cannot be decoded", pngBytesWithHeader(10, 10, 64), 1],
  ])("is none where it %s", async (_name, drawing, decodes) => {
    const mounted = mountedTestBoard(realBridge());
    mounted.draw.mockResolvedValue(drawingOf(drawing));
    const decode = vi.spyOn(globalThis, "createImageBitmap");
    if (decodes > 0) decode.mockRejectedValue(new Error("undecodable"));

    await expect(
      drawPickedElement(mounted.registry, SCRIPT_MADE),
    ).resolves.toBeNull();
    // A small file can say that it is a huge one: its header is read first.
    expect(decode).toHaveBeenCalledTimes(decodes);
  });

  it("is none where it is still being decoded after half a second", async () => {
    vi.useFakeTimers();
    const mounted = mountedTestBoard(realBridge());
    mounted.draw.mockResolvedValue(drawingOf(pngBytesWithHeader(12, 10, 64)));
    vi.spyOn(globalThis, "createImageBitmap").mockReturnValueOnce(
      new Promise<ImageBitmap>(() => undefined),
    );
    const done = vi.fn();
    void drawPickedElement(mounted.registry, SCRIPT_MADE).then(done);

    await vi.advanceTimersByTimeAsync(499);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledExactlyOnceWith(null);
  });
});

describe("a page replaced after its drawing was asked for", () => {
  it.each(REPLACEMENTS)(
    "drops a drawing that arrives after %s took the page's place",
    async (replacement) => {
      const shown = pane();
      const drawing = Promise.withResolvers<DrawnElement | null>();
      shown.first.draw.mockReturnValue(drawing.promise);
      const drawn = drawPickedElement(shown.first.registry, SCRIPT_MADE);

      shown.replaceBy(replacement);
      drawing.resolve(drawingOf(pngBytesWithHeader(10, 10, 64)));

      await expect(drawn).resolves.toBeNull();
      expect(shown.second.draw).not.toHaveBeenCalled();
    },
  );

  it("drops a drawing that was still being decoded then", async () => {
    const shown = pane();
    shown.first.draw.mockResolvedValue(
      drawingOf(pngBytesWithHeader(10, 10, 64)),
    );
    const asked = Promise.withResolvers<void>();
    const decoded = Promise.withResolvers<ImageBitmap>();
    vi.spyOn(globalThis, "createImageBitmap").mockImplementationOnce(() => {
      asked.resolve();
      return decoded.promise;
    });
    const drawn = drawPickedElement(shown.first.registry, SCRIPT_MADE);
    await asked.promise;

    shown.replaceBy("a new document in the same frame");
    decoded.resolve({ width: 10, height: 10, close: () => undefined });

    await expect(drawn).resolves.toBeNull();
  });
});
