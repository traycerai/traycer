// Where a canvas says a comment's spot is, from the draft and what the canvas
// draws now, and where the box goes by it. What needs real layout is in
// `browser-tests/canvas-comment-box.spec.ts`.
import { act, cleanup, renderHook } from "@testing-library/react";
import { useMemo } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import { createDeferred } from "@/components/comments/__tests__/comment-submit-test-support";
import { useBoxBesideSpot } from "@/components/comments/use-box-beside-spot";
import { watchReader } from "@/lib/comments/comment-editor-registry";
import { pendingDraft } from "@/lib/comments/__tests__/pending-comment-test-support";
import { isRecord } from "@/lib/editor/prosemirror-json";
import type { StackedPin } from "@/lib/comments/stack-comment-pins";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { CanvasElementPlace } from "@/lib/sandbox/canvas-bridge";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";
import { useCanvasCommentedSurface } from "../canvas-commented-surface";
import { canvasDrawnItems, noteFrame } from "../canvas-model";
import type { CanvasFlowNode } from "../canvas-node-context";
import type { CanvasSelection } from "../canvas-selection-store";
import {
  NO_COMMENTED_PAGES,
  useCommentedInPage,
  type CommentedInPage,
} from "../commented-in-page";
import {
  BOARD_PATH,
  disposeBridges,
  placeInView,
  realBridge,
  recordingBridge,
  registryServing,
  textSelection,
} from "./canvas-edit-test-support";
import { BOARD, layout, NOTE } from "./canvas-peer-test-support";

/** The canvas at no pan and no zoom, so a place on it is a place in its pane. */
const SEEN = {
  subscribe: () => () => undefined,
  current: () => ({ x: 0, y: 0, zoom: 1 }),
};

const watchReaderHere = () =>
  watchReader({ epicId: "epic", viewTabId: "tab", tileInstanceId: "tile" });
const revealNothing = () => undefined;
const revealPoint = vi.fn<(page: string, point: StackedPin) => void>();

interface Drawn {
  readonly snapshot: CanvasLayoutSnapshot;
  readonly nodes: readonly CanvasFlowNode[];
}

/** What the canvas draws of its layout, as its editor works that out. */
function useDrawnItems(snapshot: CanvasLayoutSnapshot) {
  return useMemo(() => canvasDrawnItems(snapshot, null), [snapshot]);
}

function surfaceOver(drawn: Drawn, inPage: CommentedInPage, page: string) {
  const stageRef = { current: document.createElement("div") };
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
        revealPoint,
        takeEscape: () => false,
        inPage,
      }),
    { initialProps: drawn },
  );
}

afterEach(() => {
  cleanup();
  disposeBridges();
  revealPoint.mockClear();
  vi.useRealTimers();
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
        { ...NO_COMMENTED_PAGES, placeOf: () => placeInView(now) },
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
          takeEscape: () => false,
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

/** What the page says of the element, asked through `bridge` as the app asks. */
function inPageThrough(
  bridge: SandboxBridgeHost,
  readDraft: () => AnchoredCommentDraft,
) {
  const registry = registryServing(bridge, "sha-served");
  const hook = renderHook(
    (selection: CanvasSelection | null) =>
      useCommentedInPage({
        registry,
        watchReader: watchReaderHere,
        selection,
        readDraft,
        hasLeft: () => false,
        onShown: () => undefined,
        onLost: () => undefined,
      }),
    { initialProps: readDraft().selection },
  );
  return { ...hook, registry };
}

describe("a comment on an element whose board's page is asked to bring it into view", () => {
  it("moves the canvas to where the element last was, half a second on, when the page does not answer", async () => {
    vi.useFakeTimers();
    const bridge = realBridge();
    bridge.receive({
      jsonrpc: "2.0",
      method: "traycer/notifications/document-ready",
      params: { nonce: "n", height: 120 },
    });
    const pressed = { x: 0, y: 0, width: 400, height: 20 };
    vi.spyOn(bridge, "watchElementPlace").mockResolvedValue(
      placeInView({ ...pressed, y: 300 }),
    );
    const selection = textSelection(null, { box: pressed });
    const draft = pendingDraft({ selection, rect: pressed });
    const inPage = inPageThrough(bridge, () => draft);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const { result } = surfaceOver(
      {
        snapshot: layout({}, { [BOARD_PATH]: BOARD["a.html"] }),
        nodes: [],
      },
      inPage.result.current,
      "",
    );

    act(() => result.current.bringIntoView(draft));
    await act(() => vi.advanceTimersByTimeAsync(499));
    expect(revealPoint).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));

    expect(revealPoint).toHaveBeenCalledExactlyOnceWith("", {
      box: { x: 200, y: 310 },
      stacked: 0,
    });
  });

  function readyBridge(): SandboxBridgeHost {
    const bridge = realBridge();
    vi.spyOn(bridge, "status", "get").mockReturnValue("ready");
    return bridge;
  }

  it("keeps the place of the element the comment has moved to, when the page answers late for the one before", async () => {
    const bridge = readyBridge();
    const before = placeInView({ x: 0, y: 100, width: 50, height: 20 });
    const after = placeInView({ x: 0, y: 200, width: 50, height: 20 });
    vi.spyOn(bridge, "watchElementPlace").mockImplementation((locator) =>
      Promise.resolve(
        "tid" in locator && locator.tid === "before" ? before : after,
      ),
    );
    const answer = createDeferred<CanvasElementPlace | null>();
    vi.spyOn(bridge, "keepElementInView").mockReturnValue(answer.promise);
    const first = textSelection(null, { tid: "before" });
    const second = textSelection(null, { tid: "after" });
    let draft = pendingDraft({ selection: first });
    const inPage = inPageThrough(bridge, () => draft);
    await act(() => Promise.resolve());
    const revealed = inPage.result.current.reveal();

    draft = pendingDraft({ selection: second });
    inPage.rerender(second);
    await act(() => Promise.resolve());
    expect(inPage.result.current.placeOf(second)).toEqual(after);
    await act(async () => {
      answer.resolve(before);
      await revealed;
    });

    expect(inPage.result.current.placeOf(second)).toEqual(after);
  });

  it("has the element where its page's scroll left it, from the one answer to that", async () => {
    const bridge = readyBridge();
    const before = placeInView({ x: 0, y: 100, width: 50, height: 20 });
    const after = placeInView({ x: 0, y: 200, width: 50, height: 20 });
    // The page says where the element is once, and never again.
    vi.spyOn(bridge, "watchElementPlace")
      .mockResolvedValueOnce(before)
      .mockReturnValue(new Promise(() => undefined));
    vi.spyOn(bridge, "keepElementInView").mockResolvedValue(after);
    const selection = textSelection(null, {});
    const draft = pendingDraft({ selection });
    const inPage = inPageThrough(bridge, () => draft);
    await act(() => Promise.resolve());
    expect(inPage.result.current.placeOf(selection)).toEqual(before);
    const finished = vi.fn<(isOpen: boolean) => void>();

    await act(async () => {
      void inPage.result.current.reveal().then(finished);
      await Promise.resolve();
    });

    expect(finished).toHaveBeenCalledExactlyOnceWith(true);
    expect(inPage.result.current.placeOf(selection)).toEqual(after);
  });

  it("moves the canvas only for the last press of a line pressed again before its page has answered", async () => {
    const bridge = readyBridge();
    const place = placeInView({ x: 0, y: 300, width: 400, height: 20 });
    vi.spyOn(bridge, "watchElementPlace").mockResolvedValue(place);
    const answers = [
      createDeferred<CanvasElementPlace | null>(),
      createDeferred<CanvasElementPlace | null>(),
    ];
    vi.spyOn(bridge, "keepElementInView")
      .mockReturnValueOnce(answers[0].promise)
      .mockReturnValueOnce(answers[1].promise);
    const selection = textSelection(null, {});
    const draft = pendingDraft({ selection });
    const inPage = inPageThrough(bridge, () => draft);
    await act(() => Promise.resolve());
    const { result } = surfaceOver(
      {
        snapshot: layout({}, { [BOARD_PATH]: BOARD["a.html"] }),
        nodes: [],
      },
      inPage.result.current,
      "",
    );
    act(() => result.current.bringIntoView(draft));
    act(() => result.current.bringIntoView(draft));

    await act(async () => {
      answers[0].resolve(place);
      await Promise.resolve();
    });
    expect(revealPoint).not.toHaveBeenCalled();
    await act(async () => {
      answers[1].resolve(place);
      await Promise.resolve();
    });

    expect(revealPoint).toHaveBeenCalledOnce();
  });

  it("moves the canvas once for two presses of a line with the board's page gone between them", async () => {
    const bridge = readyBridge();
    const place = placeInView({ x: 0, y: 300, width: 400, height: 20 });
    vi.spyOn(bridge, "watchElementPlace").mockResolvedValue(place);
    const answer = createDeferred<CanvasElementPlace | null>();
    vi.spyOn(bridge, "keepElementInView").mockReturnValue(answer.promise);
    const selection = textSelection(null, {});
    const draft = pendingDraft({ selection });
    const inPage = inPageThrough(bridge, () => draft);
    await act(() => Promise.resolve());
    const { result } = surfaceOver(
      {
        snapshot: layout({}, { [BOARD_PATH]: BOARD["a.html"] }),
        nodes: [],
      },
      inPage.result.current,
      "",
    );
    act(() => result.current.bringIntoView(draft));

    // As a board far from view lets go of its page.
    act(() =>
      inPage.registry.update(BOARD_PATH, { bridge: null, sha256: null }),
    );
    await act(async () => {
      result.current.bringIntoView(draft);
      await Promise.resolve();
    });
    await act(async () => {
      answer.resolve(place);
      await Promise.resolve();
    });

    expect(revealPoint).toHaveBeenCalledOnce();
  });
});

describe("what a comment's line asks of its page", () => {
  const sight = {
    jsonrpc: "2.0",
    method: "traycer/canvas/sight",
    params: { nonce: "n" },
  };

  function isLinesQuestion(message: unknown): message is { id: string } {
    return (
      isRecord(message) &&
      message.method === "traycer/canvas/element-box" &&
      isRecord(message.params) &&
      message.params.watchesSight === true
    );
  }

  // A page can say its sight has changed many times before it answers once.
  it("asks again for a page's word of a change of sight once the question out is answered, not beside it", async () => {
    vi.useFakeTimers();
    const { bridge, posted } = recordingBridge();
    bridge.receive({
      jsonrpc: "2.0",
      method: "traycer/notifications/document-ready",
      params: { nonce: "n", height: 120 },
    });
    const draft = pendingDraft({ selection: textSelection(null, {}) });
    const inPage = inPageThrough(bridge, () => draft);
    const asked = () => posted.filter(isLinesQuestion);
    /** The page says so, and the frame it is told in passes, short of a poll. */
    const sayChanged = () =>
      act(async () => {
        bridge.receive(sight);
        await vi.advanceTimersByTimeAsync(20);
      });
    const answer = (question: { id: string }) =>
      act(async () => {
        bridge.receive({
          jsonrpc: "2.0",
          id: question.id,
          result: {
            box: { x: 0, y: 0, width: 50, height: 20 },
            drawn: true,
            cutOff: false,
            nonce: "n",
          },
        });
        await vi.advanceTimersByTimeAsync(0);
      });

    await sayChanged();
    expect(asked()).toHaveLength(1);

    await answer(asked()[0]);
    expect(asked()).toHaveLength(2);

    // With nothing out, and the comment no longer asked about.
    await answer(asked()[1]);
    inPage.rerender(null);
    await sayChanged();
    expect(asked()).toHaveLength(2);
  });
});
