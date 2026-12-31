// The one read of a commented element's place that its picture is taken by:
// what a page says is used only while the window still shows the page asked.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeferred } from "@/components/comments/__tests__/comment-submit-test-support";
import { pendingDraft } from "@/lib/comments/__tests__/pending-comment-test-support";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { CanvasElementPlace } from "@/lib/sandbox/canvas-bridge";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";
import {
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

const PLACE = { x: 40, y: 100, width: 200, height: 24, isCutOff: true };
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
  readonly answer: (place: CanvasElementPlace | null) => void;
  readonly asked: () => number;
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
  const answer = createDeferred<CanvasElementPlace | null>();
  const watch = vi
    .spyOn(bridge, "watchElementPlace")
    .mockReturnValue(answer.promise);
  const registry = registryServing(bridge, PICKED_ON);
  const frame = document.createElement("iframe");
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
    asked: () => watch.mock.calls.length,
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
  it("is the frame and the place, cut off or not, when nothing changes", async () => {
    const board = mountedBoard();

    const now = await readOf(board);

    expect({ frame: now.frame, place: now.place }).toEqual({
      frame: board.frame,
      place: PLACE,
    });
    expect(now.isOnShow()).toBe(true);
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

  it.each(["not-there", "not-drawn"] as const)(
    "is nothing when the page says the element is %s",
    async (said) => {
      const board = mountedBoard();
      const read = commentedElementNow(board.registry, draftOn("t"));

      board.answer(said);

      await expect(read).resolves.toBeNull();
    },
  );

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
