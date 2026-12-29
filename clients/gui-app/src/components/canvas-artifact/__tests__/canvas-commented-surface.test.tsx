// Where a canvas says a comment's spot is, from the draft and what the canvas
// draws now, and where the box goes by it. What needs real layout is in
// `browser-tests/canvas-comment-box.spec.ts`.
import { cleanup, renderHook } from "@testing-library/react";
import { useMemo } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import { useBoxBesideSpot } from "@/components/comments/use-box-beside-spot";
import { pendingDraft } from "@/lib/comments/__tests__/pending-comment-test-support";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";
import { useCanvasCommentedSurface } from "../canvas-commented-surface";
import { canvasDrawnItems, noteFrame } from "../canvas-model";
import type { CanvasFlowNode } from "../canvas-node-context";
import { NO_COMMENTED_PAGES, type CommentedInPage } from "../commented-in-page";
import { textSelection } from "./canvas-edit-test-support";
import { BOARD, layout, NOTE } from "./canvas-peer-test-support";

/** The canvas at no pan and no zoom, so a place on it is a place in its pane. */
const SEEN = {
  subscribe: () => () => undefined,
  current: () => ({ x: 0, y: 0, zoom: 1 }),
};

const revealNothing = () => undefined;

interface Drawn {
  readonly snapshot: CanvasLayoutSnapshot;
  readonly nodes: readonly CanvasFlowNode[];
}

/** What the canvas draws of its layout, as its editor works that out. */
function useDrawnItems(snapshot: CanvasLayoutSnapshot) {
  return useMemo(() => canvasDrawnItems(snapshot, null), [snapshot]);
}

function surfaceOver(drawn: Drawn, inPage: CommentedInPage, page: string) {
  const stageRef = { current: null };
  return renderHook(
    ({ snapshot, nodes }: Drawn) =>
      useCanvasCommentedSurface({
        snapshot,
        drawnItems: useDrawnItems(snapshot),
        nodes,
        page,
        stageRef,
        seen: SEEN,
        fullscreenBoard: null,
        revealBoard: revealNothing,
        revealPoint: revealNothing,
        inPage,
      }),
    { initialProps: drawn },
  );
}

afterEach(() => {
  cleanup();
});

describe("a comment on an element that has changed shape", () => {
  const BOX = { x: 0, y: 0, width: 400, height: 20 };

  // The press is the element's own box, or words selected within it.
  const WORDS = { x: 100, y: 5, width: 50, height: 10 };

  it.each([
    {
      press: BOX,
      now: { x: 0, y: 0, width: 400, height: 60 },
      spot: { x: 0, y: 0, width: 400, height: 60 },
    },
    {
      press: BOX,
      now: { x: 0, y: 0, width: 200, height: 40 },
      spot: { x: 0, y: 0, width: 200, height: 40 },
    },
    {
      press: WORDS,
      now: { x: 0, y: 0, width: 200, height: 60 },
      spot: { x: 50, y: 15, width: 25, height: 30 },
    },
  ])(
    "is on $spot.width by $spot.height of it once it is $now.width by $now.height",
    ({ press, now, spot }) => {
      const selection = {
        ...textSelection(null, { box: BOX }),
        boardPath: "a.html",
      };
      const draft = pendingDraft({
        artifactId: selection.artifactId,
        selection,
        rect: { ...press },
      });
      // The page now has the element at `now`.
      const { result } = surfaceOver(
        { snapshot: layout({}, BOARD), nodes: [] },
        { placeOf: () => now, subscribe: () => () => undefined },
        "",
      );

      expect(result.current.locate(draft)).toMatchObject({
        pressed: spot,
        whole: spot,
      });
    },
  );
});

describe("a comment on a drawn item that has moved since the press", () => {
  const PRESSED_AT = { x: 100, y: 520 };
  const MOVED_TO = { x: 300, y: 420 };

  const itemSavedAt = (at: { x: number; y: number }) =>
    layout({ n: { ...NOTE.n, ...at } }, {});

  /** The item as the canvas draws it, which a drag moves before any save. */
  const itemDrawnAt = (at: { x: number; y: number }): CanvasFlowNode => ({
    id: "note:n",
    position: at,
    data: { path: "n", board: null, note: NOTE.n, live: false, play: false },
  });

  /** A press 30 across and 20 down from the item's corner. */
  const pressOnItem = (): AnchoredCommentDraft =>
    pendingDraft({
      anchor: {
        kind: "canvas-point",
        page: "",
        noteId: "n",
        x: 130,
        y: 540,
        label: "note",
      },
      rect: { x: 130, y: 540, width: 0, height: 0 },
    });

  /** All of the item where it is at, which is more than the press on it. */
  const wholeAt = (at: { x: number; y: number }) => {
    const { w, h } = noteFrame(NOTE.n);
    return { x: at.x, y: at.y, width: w, height: h };
  };

  const onItemAtItsNewPlace = {
    pressed: { x: 330, y: 440, width: 0, height: 0 },
    whole: wholeAt(MOVED_TO),
  };

  it("is on the item where a save has put it", () => {
    const draft = pressOnItem();
    const { result, rerender } = surfaceOver(
      { snapshot: itemSavedAt(PRESSED_AT), nodes: [] },
      NO_COMMENTED_PAGES,
      "",
    );
    expect(result.current.locate(draft)).toMatchObject({
      pressed: draft.rect,
      whole: wholeAt(PRESSED_AT),
    });

    rerender({ snapshot: itemSavedAt(MOVED_TO), nodes: [] });

    expect(result.current.locate(draft)).toMatchObject(onItemAtItsNewPlace);
  });

  // The canvas draws it there.
  it("is on the first page for an item that names a page the canvas no longer has", () => {
    const snapshot: CanvasLayoutSnapshot = {
      ...layout({ n: { ...NOTE.n, ...PRESSED_AT, page: "removed" } }, {}),
      pages: [
        { id: "first", name: "First", pos: "a0" },
        { id: "second", name: "Second", pos: "a1" },
      ],
    };
    const draft = pressOnItem();
    const { result } = surfaceOver(
      { snapshot, nodes: [] },
      NO_COMMENTED_PAGES,
      "first",
    );

    expect(result.current.locate(draft)).toMatchObject({
      pressed: draft.rect,
      whole: wholeAt(PRESSED_AT),
    });
  });

  // A new surface would have the box choose its side again.
  it("is on the item where a drag has it, and says so without being made anew", () => {
    const draft = pressOnItem();
    const snapshot = itemSavedAt(PRESSED_AT);
    const { result, rerender } = surfaceOver(
      { snapshot, nodes: [itemDrawnAt(PRESSED_AT)] },
      NO_COMMENTED_PAGES,
      "",
    );
    const surface = result.current;
    expect(surface.locate(draft)).toMatchObject({
      pressed: draft.rect,
      whole: wholeAt(PRESSED_AT),
    });
    const moved = vi.fn<() => void>();
    surface.onMove(moved);

    rerender({ snapshot, nodes: [itemDrawnAt(MOVED_TO)] });

    expect(moved).toHaveBeenCalledOnce();
    expect(surface.locate(draft)).toMatchObject(onItemAtItsNewPlace);
    expect(result.current).toBe(surface);
  });
});

describe("the box of a comment whose page of the canvas is not shown", () => {
  /** An 800 by 600 pane and a 200 by 100 box, sizes jsdom does not work out. */
  function paneAndBox() {
    const pane = document.createElement("div");
    pane.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    const box = document.createElement("div");
    Object.defineProperties(box, {
      offsetWidth: { value: 200 },
      offsetHeight: { value: 100 },
    });
    return { stageRef: { current: pane }, boxRef: { current: box } };
  }

  const pinOn = (page: string): AnchoredCommentDraft =>
    pendingDraft({
      anchor: { kind: "canvas-point", page, x: 100, y: 100, label: "pin" },
      rect: { x: 100, y: 100, width: 0, height: 0 },
    });

  it("is in the middle of the pane, not where the comment before it was", () => {
    const { stageRef, boxRef } = paneAndBox();
    const snapshot: CanvasLayoutSnapshot = {
      ...layout({}, {}),
      pages: [
        { id: "shown", name: "Shown", pos: "a0" },
        { id: "turned-away", name: "Turned away", pos: "a1" },
      ],
    };
    const { rerender } = renderHook(
      (draft: AnchoredCommentDraft) => {
        const surface = useCanvasCommentedSurface({
          snapshot,
          drawnItems: useDrawnItems(snapshot),
          nodes: [],
          page: "shown",
          stageRef,
          seen: SEEN,
          fullscreenBoard: null,
          revealBoard: revealNothing,
          revealPoint: revealNothing,
          inPage: NO_COMMENTED_PAGES,
        });
        useBoxBesideSpot({
          boxRef,
          draft,
          surface,
          place: { docked: false, container: document.body },
        });
      },
      { initialProps: pinOn("shown") },
    );
    expect(boxRef.current.style.transform).toBe("translate3d(100px, 108px, 0)");

    rerender(pinOn("turned-away"));

    expect(boxRef.current.style.transform).toBe("translate3d(400px, 308px, 0)");
  });
});
