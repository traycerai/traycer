// The one read of a commented element's place that its picture is taken by:
// what a page says is used only while the window still shows the page asked,
// and a photograph is allowed only of an element that is where it was picked.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeferred } from "@/components/comments/__tests__/comment-submit-test-support";
import { pendingDraft } from "@/lib/comments/__tests__/pending-comment-test-support";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";
import {
  commentedElementGuard,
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
  vi.useRealTimers();
  disposeBridges();
});

/** The element's box as `textSelection` picked it. */
const PICKED = textSelection(null, {}).element.box;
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
  readonly answer: (box: CanvasBox | null) => void;
  readonly asked: () => number;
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
  const answer = createDeferred<CanvasBox | null>();
  const ask = vi.spyOn(bridge, "elementBox").mockReturnValue(answer.promise);
  const registry = registryServing(bridge, PICKED_ON);
  const frame = document.createElement("iframe");
  let isVisible = true;
  // What jsdom does not have.
  Object.defineProperty(frame, "checkVisibility", {
    value: (options: CheckVisibilityOptions | undefined) =>
      isVisible || options?.checkVisibilityCSS !== true,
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
  board.answer(PICKED);
  const now = await read;
  if (now === null) throw new Error("the page was not heard");
  return now;
}

describe("where a commented element is, asked of its page", () => {
  it("is in its place, and the page on show, when nothing changes", async () => {
    const board = mountedBoard();

    const { isOnShow, ...read } = await readOf(board);

    expect(read).toEqual({ isInPlace: true });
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
    board.answer(PICKED);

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
  it("is nothing when the page has not answered in 500 ms", async () => {
    vi.useFakeTimers();
    const board = mountedBoard();
    const settled = vi.fn();
    void commentedElementNow(board.registry, draftOn("t")).then(settled);

    await vi.advanceTimersByTimeAsync(499);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(settled).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("is nothing when the page has no box for the element", async () => {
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

/** The picked element's box as the page has it now, changed by this much. */
const now = (changed: Partial<CanvasBox>): CanvasBox => ({
  ...PICKED,
  ...changed,
});

describe("whether a commented element is where it was picked", () => {
  it.each<readonly [string, CanvasBox, boolean]>([
    ["has the same box", now({}), true],
    ["is a little further across", now({ x: PICKED.x + 0.01 }), false],
    ["is a little further down", now({ y: PICKED.y + 0.01 }), false],
    ["is a little wider", now({ width: PICKED.width + 0.01 }), false],
    ["is a little taller", now({ height: PICKED.height + 0.01 }), false],
    ["has an empty box there", now({ width: 0, height: 0 }), false],
    [
      "has an empty box at the page's corner",
      { x: 0, y: 0, width: 0, height: 0 },
      false,
    ],
  ])("is told of one that %s", async (_, box, isInPlace) => {
    const board = mountedBoard();
    const read = commentedElementNow(board.registry, draftOn("t"));

    board.answer(box);

    await expect(read).resolves.toMatchObject({ isInPlace });
  });
});

describe("the guard of a commented element's photograph", () => {
  it.each<readonly [string, CanvasBox, boolean]>([
    ["allows one of the element in its place", now({}), true],
    ["allows none of one that moved", now({ y: PICKED.y + 1 }), false],
  ])("%s", async (_, box, isAllowed) => {
    const board = mountedBoard();
    const allowed = commentedElementGuard(
      board.registry,
      draftOn("t"),
    ).allows();

    board.answer(box);

    await expect(allowed).resolves.toBe(isAllowed);
  });

  it("does not still allow one that it was never asked about", () => {
    const board = mountedBoard();

    const guard = commentedElementGuard(board.registry, draftOn("t"));

    expect(guard.stillAllows()).toBe(false);
  });

  it("still allows only while the window shows the page it asked", async () => {
    const board = mountedBoard();
    const guard = commentedElementGuard(board.registry, draftOn("t"));
    const allowed = guard.allows();
    board.answer(PICKED);
    await allowed;
    expect(guard.stillAllows()).toBe(true);

    board.conceal();

    expect(guard.stillAllows()).toBe(false);
  });
});
