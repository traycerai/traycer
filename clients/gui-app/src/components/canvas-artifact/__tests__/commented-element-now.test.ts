// The one read of a commented element's place that its picture is taken by:
// what a page says is used only while the window still shows the page asked,
// and for a picture only where enough of the element would be in it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeferred } from "@/components/comments/__tests__/comment-submit-test-support";
import { pendingDraft } from "@/lib/comments/__tests__/pending-comment-test-support";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { CanvasPlaceInPicture } from "@/lib/sandbox/canvas-bridge";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";
import {
  commentedElementCapture,
  commentedElementNow,
  type CommentedElementNow,
} from "../commented-element-now";
import type {
  CanvasFrameRegistry,
  CanvasSelectionFrame,
} from "../canvas-frame-registry";
import {
  BOARD_PATH,
  disposeBridges,
  realBridgeWithPages,
  registryServing,
  textSelection,
} from "./canvas-edit-test-support";

afterEach(() => {
  disposeBridges();
});

/** The frame's own size, and where on screen it is. */
const PAGE = { x: 0, y: 0, width: 640, height: 420 };
const ON_SCREEN = new DOMRect(100, 50, PAGE.width, PAGE.height);
/** Left of the window altogether, as a board panned out of its pane is. */
const OFF_SCREEN = new DOMRect(-700, 50, PAGE.width, PAGE.height);
/** A list leaves the element's lower 14px to show in. */
const PLACE: CanvasPlaceInPicture = {
  box: { x: 40, y: 100, width: 200, height: 24 },
  shown: { x: 40, y: 110, width: 200, height: 14 },
  isClipped: false,
};
/** The revision `textSelection` picks on. */
const PICKED_ON = "sha-served";

/** A comment on an element, by its id in the file or, with none, by marker. */
const draftOn = (tid: string | null): AnchoredCommentDraft =>
  pendingDraft({
    anchor: {
      kind: "element",
      artboard: BOARD_PATH,
      elementId: tid,
      label: "p",
    },
    selection: textSelection(null, { tid }),
  });

interface Board {
  readonly registry: CanvasFrameRegistry;
  readonly bridge: SandboxBridgeHost;
  readonly frame: HTMLIFrameElement;
  /** The page's answer, which each case gives when it will. */
  readonly answer: (place: CanvasPlaceInPicture | null) => void;
  readonly asked: () => number;
  /** Moves the frame to where its pane shows none of it. */
  readonly moveOffScreen: () => void;
  /** Keeps the frame's size and place, as a tab behind another does. */
  readonly conceal: () => void;
}

/** A bridge of the kind an HTML artifact's frame has, which can change page. */
const bridgeOfPages = (): SandboxBridgeHost =>
  realBridgeWithPages({
    treePath: "site",
    onNavigate: () => undefined,
    onPageMissing: () => undefined,
    onPageUnreachable: () => undefined,
  });

/** A board that shows the picked page, loaded and ready. */
function mountedBoard(): Board {
  const bridge = bridgeOfPages();
  const answer = createDeferred<CanvasPlaceInPicture | null>();
  const ask = vi
    .spyOn(bridge, "placeInNextPicture")
    .mockReturnValue(answer.promise);
  const registry = registryServing(bridge, PICKED_ON);
  const frame = document.createElement("iframe");
  let onScreen = ON_SCREEN;
  let isVisible = true;
  // What jsdom does not lay out, or does not have.
  Object.defineProperties(frame, {
    clientWidth: { value: PAGE.width },
    clientHeight: { value: PAGE.height },
    getBoundingClientRect: { value: () => onScreen },
    checkVisibility: {
      value: (options: CheckVisibilityOptions | undefined) =>
        isVisible || options?.checkVisibilityCSS !== true,
    },
  });
  // Where the pages of one board are, a page it replaced included.
  document.createElement("div").append(frame);
  registry.update(BOARD_PATH, {
    frame,
    readyDocument: bridge.servedDocumentGeneration(),
  });
  return {
    registry,
    bridge,
    frame,
    answer: answer.resolve,
    asked: () => ask.mock.calls.length,
    moveOffScreen: () => {
      onScreen = OFF_SCREEN;
    },
    conceal: () => {
      isVisible = false;
    },
  };
}

const filed = (
  update: Partial<CanvasSelectionFrame>,
): ((board: Board) => void) => {
  return ({ registry }) => registry.update(BOARD_PATH, update);
};

/** A second frame of the board, beside the one asked. */
const besideIt = (frame: HTMLIFrameElement, attribute: string): void => {
  const other = document.createElement("iframe");
  other.setAttribute(attribute, "");
  frame.after(other);
};

/** What leaves the window showing something else than the page asked. */
const CHANGES: ReadonlyArray<readonly [string, (board: Board) => void]> = [
  [
    "another bridge is filed for the board",
    (board) => filed({ bridge: bridgeOfPages() })(board),
  ],
  [
    "another frame is filed",
    (board) => filed({ frame: document.createElement("iframe") })(board),
  ],
  ["the served revision changes", filed({ sha256: "sha-newer" })],
  ["the page starts to load again, or crashes", filed({ readyDocument: null })],
  [
    // An HTML artifact's frame has its next page before this one is let go.
    "the bridge serves the next page while the registry has this one",
    ({ bridge }) => {
      bridge.frameLoaded();
      bridge.frameLoaded();
    },
  ],
  [
    "the page it replaced is still on top of it",
    ({ frame }) => besideIt(frame, "inert"),
  ],
  ["its tab goes behind another", ({ conceal }) => conceal()],
];

/** Reads where the element is, the page answering at once. */
async function readOf(board: Board): Promise<CommentedElementNow> {
  const read = commentedElementNow(board.registry, draftOn("t"));
  board.answer(PLACE);
  const now = await read;
  if (now === null) throw new Error("the page was not heard");
  return now;
}

describe("where a commented element is, asked of its page", () => {
  it("is the frame and what the page answered, when nothing changes", async () => {
    const board = mountedBoard();

    const { isOnShow, ...read } = await readOf(board);

    expect(read).toEqual({ ...PLACE, frame: board.frame });
    expect(isOnShow()).toBe(true);
    expect(board.asked()).toBe(1);
  });

  it("is still on show with a page that loads behind it", async () => {
    const board = mountedBoard();
    const now = await readOf(board);

    besideIt(board.frame, "data-off-screen");

    expect(now.isOnShow()).toBe(true);
  });

  it.each(CHANGES)("is nothing when, the answer out, %s", async (_, change) => {
    const board = mountedBoard();
    const read = commentedElementNow(board.registry, draftOn("t"));

    change(board);
    board.answer(PLACE);

    await expect(read).resolves.toBeNull();
  });

  it.each(CHANGES)(
    "is no longer on show when, after the answer, %s",
    async (_, change) => {
      const board = mountedBoard();
      const now = await readOf(board);
      expect(now.isOnShow()).toBe(true);

      change(board);

      expect(now.isOnShow()).toBe(false);
    },
  );
  it("is nothing when the page has none to show", async () => {
    const board = mountedBoard();
    const read = commentedElementNow(board.registry, draftOn("t"));

    board.answer(null);

    await expect(read).resolves.toBeNull();
  });

  it.each<readonly [string, string | null, (board: Board) => void]>([
    [
      "an element with no id cannot be told on the changed page",
      null,
      filed({ sha256: "sha-newer" }),
    ],
    ["the board has no bridge", "t", filed({ bridge: null })],
    ["the board has no frame", "t", filed({ frame: null })],
    ["the page is still loading", "t", filed({ readyDocument: null })],
    [
      "its pane shows none of the frame",
      "t",
      ({ moveOffScreen }) => moveOffScreen(),
    ],
  ])(
    "is nothing, and the page is not asked, when %s",
    async (_, tid, change) => {
      const board = mountedBoard();
      change(board);

      const read = commentedElementNow(board.registry, draftOn(tid));

      expect(board.asked()).toBe(0);
      await expect(read).resolves.toBeNull();
    },
  );
});

/** The picture of a commented element, its page answering with this. */
function pictureRect(place: CanvasPlaceInPicture) {
  const board = mountedBoard();
  const capture = commentedElementCapture(board.registry, draftOn("t"));
  if (capture.captureRect === null) throw new Error("it takes no picture");
  const read = capture.captureRect();
  board.answer(place);
  return Promise.resolve(read);
}

/** A part of an element 200 by 24, or all of one of another size. */
const showing = (
  box: { readonly width: number; readonly height: number },
  shown: { readonly width: number; readonly height: number },
): CanvasPlaceInPicture => ({
  box: { x: 40, y: 100, ...box },
  shown: { x: 40, y: 100, ...shown },
  isClipped: false,
});
const WHOLE = { width: 200, height: 24 };

/** The lower 14px of the element with 20px around, on screen. */
const AROUND_SHOWN = { x: 120, y: 140, width: 240, height: 54 };

describe("the picture of a commented element", () => {
  it.each<readonly [string, CanvasPlaceInPicture, typeof AROUND_SHOWN | null]>([
    [
      "takes all of a clipped element that shows in full",
      { ...PLACE, shown: PLACE.box, isClipped: true },
      { x: 120, y: 130, width: 240, height: 64 },
    ],
    [
      "is none for a clipped element that a list cuts",
      { ...PLACE, isClipped: true },
      null,
    ],
    ["takes the part left of an element with no clip", PLACE, AROUND_SHOWN],
  ])("%s", async (_, place, rect) => {
    await expect(pictureRect(place)).resolves.toEqual(rect);
  });

  // The frame is drawn at its own size, so a pixel of the page is one of the
  // screen.
  it.each<readonly [string, CanvasPlaceInPicture, boolean]>([
    ["2px of it down", showing(WHOLE, { width: 200, height: 2 }), true],
    ["1.95px of it down", showing(WHOLE, { width: 200, height: 1.95 }), true],
    ["1.85px of it down", showing(WHOLE, { width: 200, height: 1.85 }), false],
    ["1.85px of it across", showing(WHOLE, { width: 1.85, height: 24 }), false],
    [
      "all of a line 1px thick",
      showing({ width: 200, height: 1 }, { width: 200, height: 1 }),
      true,
    ],
    [
      "half of a line 1px thick",
      showing({ width: 200, height: 1 }, { width: 200, height: 0.5 }),
      false,
    ],
    [
      "an element of no height",
      showing({ width: 200, height: 0 }, { width: 200, height: 0 }),
      true,
    ],
  ])("with %s in view, is taken: $2", async (_, place, isTaken) => {
    await expect(
      pictureRect(place).then((rect) => rect !== null),
    ).resolves.toBe(isTaken);
  });
});
