/**
 * `CanvasCommentIndex` registers the canvas as the place a thread's anchor is
 * revealed. The registration closes over the thread list and the frame
 * registry's view, so a deep link that lands before either exists must be
 * retried when each arrives - the generic registry test cannot see that
 * dependency. The frame registry and the comment editor registry are real; only
 * the thread data seam is faked.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from "vitest";
import {
  attachedElement,
  canvasElement,
  realBridge,
  quotedSelection,
  textSelection,
} from "./canvas-edit-test-support";
import { textDigest } from "@traycer/html-source";
import type { CanvasNote } from "@traycer/protocol/persistence/epic/canvas-layout";
import {
  setTitleLineWidth,
  titleWords,
  useTitleWidths,
} from "../canvas-title-fit";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type { CanvasElementCapture } from "@traycer/protocol/persistence/epic/messages";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { CanvasElement } from "@/lib/sandbox/canvas-bridge";
import {
  CanvasCommentAction,
  CanvasCommentIndex,
  CanvasCommentPins,
  CanvasCommentPointPins,
  CanvasCommentsControl,
} from "@/components/canvas-artifact/canvas-comments";
import type { FrameCommentPins } from "@/components/comments/frame-comment-pins";
import { canvasSourceAuthority } from "@/lib/query-keys/canvas-query-keys";
import {
  CanvasFrameRegistry,
  type CanvasCommentView,
} from "@/components/canvas-artifact/canvas-frame-registry";
import {
  clearCommentEditorRegistryForTests,
  requestAttachedCommentReveal,
  requestCommentThreadAnchorReveal,
} from "@/lib/comments/comment-editor-registry";
import {
  personChoosesTile,
  putTileInFront,
  registerShownSurface,
  showTiles,
  TEST_PANE_ID,
} from "@/lib/comments/__tests__/comment-tile-test-support";
import { openFrameCommentDraft } from "@/lib/comments/open-frame-comment-draft";
import {
  CONTENT,
  pendingDraft,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import { createAppQueryClient } from "@/lib/query-client";
import { useCanvasSelectionStore } from "@/components/canvas-artifact/canvas-selection-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createDeferred } from "@/components/comments/__tests__/comment-submit-test-support";
import { useAnchorPositionsStore } from "@/stores/comments/anchor-positions-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { usePendingCommentStore } from "@/stores/comments/pending-comment-store";
import { TileFindContext } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  activateTile,
  leaveEveryTile,
} from "@/stores/tile-find/test-support/activate-tile";
import { toast } from "sonner";
import { openCommentThread } from "@/lib/comments/open-comment-thread";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { resetNestedFocusNavigationIntentsForTests } from "@/lib/nested-focus-navigation-intent";

const EPIC_ID = "epic-1";
const ARTIFACT_ID = "canvas-1";
const THREAD_ID = "thread-1";
const BOARD = "boards/a.html";

vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
vi.mock("@/lib/comments/open-frame-comment-draft", () => ({
  openFrameCommentDraft: vi.fn(() => Promise.resolve(null)),
}));

// Whether a board's pins are drawn is the gate under test; where each lands
// needs real layout and is held by the browser spec.
vi.mock("@/components/comments/frame-comment-pins", () => ({
  FrameCommentPins: (props: PinsGiven) => {
    mocks.pins = props;
    return <div data-testid="board-pins" />;
  },
}));

type PinsGiven = Pick<
  ComponentProps<typeof FrameCommentPins>,
  "source" | "locateWithoutId"
>;

const mocks = vi.hoisted(() => ({
  threads: null as ReadonlyArray<CommentThreadWire> | null,
  pins: null as PinsGiven | null,
}));

vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => mocks.threads,
}));

const scope = {
  epicId: EPIC_ID,
  artifactId: ARTIFACT_ID,
  artifactTitle: "Canvas",
  artifactType: "canvas" as const,
  hostId: "host-1",
  viewTabId: "tab-1",
};

const draftOwner = { tileId: "tile-1" };

const boardThread: CommentThreadWire = {
  threadId: THREAD_ID,
  resolved: false,
  createdAt: 1,
  comments: [],
  data: {
    createdByUserId: "user-1",
    anchorKind: "element",
    elementId: "hero",
    artboard: BOARD,
  },
};

function viewWith(
  revealBoard: (path: string) => boolean,
  commenting: boolean,
): CanvasCommentView {
  return viewOf(revealBoard, commenting, {});
}

function viewOf(
  revealBoard: (path: string) => boolean,
  commenting: boolean,
  extra: Partial<CanvasCommentView>,
): CanvasCommentView {
  return {
    tool: "select",
    play: false,
    playedBoard: null,
    commenting,
    setCommenting: () => undefined,
    outlinesSelection: true,
    order: [BOARD],
    drawn: { pages: [""], boards: [BOARD] },
    sourceForBoard: () => null,
    revealBoard,
    notePages: new Map(),
    placedBoards: new Map(),
    placedOn: () => ({ notes: new Map(), boards: new Map() }),
    revealCanvasPin: () => true,
    page: null,
    clearNodeSelection: () => undefined,
    ...extra,
  };
}

const PLACE = {
  epicId: EPIC_ID,
  artifactId: ARTIFACT_ID,
  viewTabId: "tab-1",
  tileInstanceId: "tile-1",
};

/** A thread opened from a pin or the list, for tile-1 to show. */
function openPlace(threadId: string): void {
  act(() => {
    useCommentThreadsStore.getState().setActiveThread(EPIC_ID, threadId);
    requestCommentThreadAnchorReveal(PLACE, threadId);
  });
}

function inTile(tileInstanceId: string, children: ReactNode) {
  return (
    <TileFindContext
      value={{ tileInstanceId, registerAdapter: () => () => undefined }}
    >
      {children}
    </TileFindContext>
  );
}

/** Comment surfaces drawn in the tile {@link putTileInFront} puts in front. */
function inFrontTile(children: ReactNode) {
  return inTile("tile-1", children);
}

let registry: CanvasFrameRegistry;

function wrap(children: ReactNode) {
  return (
    <QueryClientProvider client={createAppQueryClient()}>
      {children}
    </QueryClientProvider>
  );
}

function tree(frameRegistry: CanvasFrameRegistry) {
  return wrap(
    inFrontTile(
      <CanvasCommentIndex
        scope={scope}
        registry={frameRegistry}
        draftOwner={draftOwner}
      />,
    ),
  );
}

const wholePageThread: CommentThreadWire = {
  threadId: THREAD_ID,
  resolved: false,
  createdAt: 1,
  comments: [],
  data: { createdByUserId: "user-1", anchorKind: "artifact" },
};

beforeEach(() => {
  registry = new CanvasFrameRegistry();
  mocks.threads = null;
  useCommentThreadsStore.setState({ activeByEpicId: {} });
  useAnchorPositionsStore.setState({ mapByKey: {} });
  putTileInFront("tab-1", "tile-1");
});

afterEach(() => {
  cleanup();
  clearCommentEditorRegistryForTests();
  useCommentThreadsStore.setState({ activeByEpicId: {} });
});

describe("<CanvasCommentIndex /> anchor reveal", () => {
  it("completes a deep link requested before the threads and the view existed, once", () => {
    useCommentThreadsStore.getState().setActiveThread(EPIC_ID, THREAD_ID);
    requestCommentThreadAnchorReveal(PLACE, THREAD_ID);
    const view = render(tree(registry));

    // The thread list has not arrived: nothing to reveal yet.
    const notReady = vi.fn(() => false);
    act(() => registry.setView(viewWith(notReady, false)));
    expect(notReady).not.toHaveBeenCalled();

    // The thread arrives, and its board's view answers that it is not ready.
    mocks.threads = [boardThread];
    view.rerender(tree(registry));
    expect(notReady).toHaveBeenCalledWith(BOARD);

    // A replacement view that is ready takes the reveal.
    const ready = vi.fn(() => true);
    act(() => registry.setView(viewWith(ready, false)));
    expect(ready).toHaveBeenCalledExactlyOnceWith(BOARD);

    // The request is spent: a later view must not pan the canvas again.
    const later = vi.fn(() => true);
    act(() => registry.setView(viewWith(later, false)));
    view.rerender(tree(registry));
    expect(later).not.toHaveBeenCalled();
    expect(ready).toHaveBeenCalledTimes(1);
  });

  it("keeps the first view registered after a second view of the same tile unmounts", () => {
    mocks.threads = [boardThread];
    const firstReveal = vi.fn(() => false);
    const secondReveal = vi.fn(() => true);
    const secondRegistry = new CanvasFrameRegistry();
    registry.setView(viewWith(firstReveal, false));
    secondRegistry.setView(viewWith(secondReveal, false));
    render(tree(registry));
    const second = render(tree(secondRegistry));
    openPlace(THREAD_ID);
    expect(secondReveal).toHaveBeenCalledExactlyOnceWith(BOARD);
    second.unmount();
    firstReveal.mockClear().mockReturnValue(true);

    openPlace(THREAD_ID);
    expect(firstReveal).toHaveBeenCalledExactlyOnceWith(BOARD);
    expect(secondReveal).toHaveBeenCalledTimes(1);
  });

  it("leaves a thread's place to the front tile until that tile has its view", () => {
    mocks.threads = [boardThread];
    const behind = new CanvasFrameRegistry();
    const behindReveal = vi.fn(() => true);
    behind.setView(viewWith(behindReveal, false));
    render(
      wrap(
        <>
          {[
            { tileId: "tile-1", frames: registry },
            { tileId: "tile-2", frames: behind },
          ].map(({ tileId, frames }) => (
            <div key={tileId}>
              {inTile(
                tileId,
                <CanvasCommentIndex
                  scope={scope}
                  registry={frames}
                  draftOwner={{ tileId }}
                />,
              )}
            </div>
          ))}
        </>,
      ),
    );
    openPlace(THREAD_ID);
    expect(behindReveal).not.toHaveBeenCalled();

    const frontReveal = vi.fn(() => true);
    act(() => registry.setView(viewWith(frontReveal, false)));

    expect(frontReveal).toHaveBeenCalledExactlyOnceWith(BOARD);
    expect(behindReveal).not.toHaveBeenCalled();
  });

  it("does not reveal for a thread the user has since moved off", () => {
    useCommentThreadsStore.getState().setActiveThread(EPIC_ID, THREAD_ID);
    requestCommentThreadAnchorReveal(PLACE, THREAD_ID);
    mocks.threads = [boardThread];
    render(tree(registry));
    useCommentThreadsStore.getState().setActiveThread(EPIC_ID, null);

    const ready = vi.fn(() => true);
    act(() => registry.setView(viewWith(ready, false)));

    expect(ready).not.toHaveBeenCalled();
  });
});

describe("<CanvasCommentIndex /> on a surface with no view", () => {
  function twoSurfaces(
    older: CanvasFrameRegistry,
    current: CanvasFrameRegistry,
  ) {
    return wrap(
      inFrontTile(
        <>
          <CanvasCommentIndex
            scope={scope}
            registry={older}
            draftOwner={draftOwner}
          />
          <CanvasCommentIndex
            scope={scope}
            registry={current}
            draftOwner={draftOwner}
          />
        </>,
      ),
    );
  }

  // An older card of the same artifact publishes no view. A whole-page thread
  // names no board, so a registration from it would claim the thread and show
  // nothing, ahead of the surface that can.
  it("leaves a whole-page thread's reveal to the surface that has a view", () => {
    const older = new CanvasFrameRegistry();
    const current = new CanvasFrameRegistry();
    mocks.threads = [wholePageThread];
    render(twoSurfaces(older, current));
    act(() => current.setView(viewWith(() => true, false)));
    // The surface that answers a whole-page reveal lets go of the element it
    // had selected: that is what the reader sees happen.
    act(() =>
      useCanvasSelectionStore.getState().select({
        ...quotedSelection("Hi", 0, 2, { tid: "t" }),
        artifactId: ARTIFACT_ID,
      }),
    );

    openPlace(THREAD_ID);

    expect(useCanvasSelectionStore.getState().selection).toBeNull();
  });

  it("publishes no anchor positions for the artifact until a view exists", () => {
    mocks.threads = [wholePageThread];
    render(tree(registry));

    expect(useAnchorPositionsStore.getState().mapByKey).toEqual({});

    act(() => registry.setView(viewWith(() => true, false)));

    expect(
      useAnchorPositionsStore
        .getState()
        .mapByKey[`${EPIC_ID}::${ARTIFACT_ID}`].positions.get(THREAD_ID),
    ).toBe(0);
  });
});

describe("<CanvasCommentIndex /> showing an attached comment's board", () => {
  /** The view of a surface that draws `drawn`, and what was asked of it. */
  function attachedView(
    drawn: readonly string[],
    extra: Partial<CanvasCommentView>,
  ) {
    const revealBoard = vi.fn(() => true);
    const setCommenting = vi.fn<(enabled: boolean) => void>();
    const view = viewOf(revealBoard, false, {
      drawn: { pages: [""], boards: drawn },
      setCommenting,
      ...extra,
    });
    return { view, revealBoard, setCommenting };
  }

  it.each([
    { artifactType: "canvas" as const, noun: "board" },
    { artifactType: "html" as const, noun: "page" },
  ])(
    "says a $noun the artifact no longer has is gone, once, and moves nothing",
    ({ artifactType, noun }) => {
      const { view, revealBoard, setCommenting } = attachedView([], {
        outlinesSelection: false,
      });
      registry.setView(view);
      render(
        wrap(
          inFrontTile(
            <CanvasCommentIndex
              scope={{ ...scope, artifactType }}
              registry={registry}
              draftOwner={draftOwner}
            />,
          ),
        ),
      );
      const before = toast.getHistory().length;

      act(() =>
        requestAttachedCommentReveal(PLACE, {
          boardPath: BOARD,
          element: attachedElement({}),
          servedSha256: null,
        }),
      );
      act(() => registry.setView({ ...view }));

      expect(
        toast
          .getHistory()
          .slice(before)
          .map((shown) => ("title" in shown ? shown.title : null)),
      ).toEqual([`This ${noun} is no longer in the artifact`]);
      expect(revealBoard).not.toHaveBeenCalled();
      expect(setCommenting).not.toHaveBeenCalled();
    },
  );

  const element = attachedElement({});

  it.each<{
    readonly where: string;
    readonly extra: Partial<CanvasCommentView>;
    readonly on: CanvasElementCapture | null;
    readonly switched: readonly boolean[];
  }>([
    {
      where: "a document being played",
      extra: { play: true },
      on: element,
      switched: [true],
    },
    {
      where: "the board being tried out",
      extra: { playedBoard: BOARD },
      on: element,
      switched: [true],
    },
    {
      where: "a view that does not outline the selection",
      extra: { outlinesSelection: false },
      on: element,
      switched: [true],
    },
    {
      where: "a board the select tool outlines, with another one tried out",
      extra: { playedBoard: "boards/other.html" },
      on: element,
      switched: [],
    },
    {
      where: "a comment on the whole board",
      extra: { playedBoard: BOARD, outlinesSelection: false },
      on: null,
      switched: [],
    },
  ])(
    "brings the board into view and switches comment mode where it is needed: $where",
    ({ extra, on, switched }) => {
      const { view, revealBoard, setCommenting } = attachedView([BOARD], extra);
      registry.setView(view);
      render(tree(registry));

      act(() =>
        requestAttachedCommentReveal(PLACE, {
          boardPath: BOARD,
          element: on,
          servedSha256: null,
        }),
      );

      expect(revealBoard).toHaveBeenCalledExactlyOnceWith(BOARD);
      expect(setCommenting.mock.calls.map(([enabled]) => enabled)).toEqual(
        switched,
      );
    },
  );
});

describe("<CanvasCommentPointPins />", () => {
  const POINT_THREAD: CommentThreadWire = {
    ...boardThread,
    threadId: "point-1",
    data: {
      createdByUserId: "user-1",
      anchorKind: "canvas-point",
      page: "flow",
      x: 100,
      y: 50,
    },
  };
  const VIEWPORT = { x: 30, y: 10, zoom: 2 };

  function pinsTree(page: string) {
    return (
      <QueryClientProvider client={createAppQueryClient()}>
        <CanvasCommentPointPins
          scope={scope}
          registry={registry}
          page={page}
          viewport={VIEWPORT}
          notes={new Map()}
          boards={new Map()}
        />
      </QueryClientProvider>
    );
  }

  it("visits no pinned titles on a pan after the first measurements", () => {
    let visits = 0;
    const titles: CanvasNote[] = [];
    for (let index = 0; index < 20; index++) {
      const note: CanvasNote = { type: "title", text: String(index) };
      Object.defineProperty(titles, index, {
        get() {
          visits++;
          return note;
        },
      });
    }
    const { result, rerender } = renderHook(() => useTitleWidths(titles));
    // Both the drawn title and the offscreen fallback fill the cache
    // without notifying. The next snapshot must still pick up each fill.
    const first = titles[0];
    setTitleLineWidth(first, 40);
    rerender();
    expect(result.current.get(first)).toBe(40);
    const second = titles[1];
    const words = titleWords(second, 200, undefined);
    rerender();
    expect(result.current.get(second)).toBe(words.width);
    const warm = result.current;
    expect(visits).toBeGreaterThan(0);
    visits = 0;
    setTitleLineWidth(first, 40);
    for (let frame = 0; frame < 16; frame++) rerender();
    expect(visits).toBe(0);
    expect(result.current).toBe(warm);

    act(() => setTitleLineWidth(first, 85));
    expect(result.current.get(first)).toBe(85);
    expect(warm.get(first)).toBe(40);
    expect(visits).toBeGreaterThan(0);
    visits = 0;
    rerender();
    expect(visits).toBe(0);
  });

  it("moves only the pin whose font or text changed", () => {
    const first: CanvasNote = { type: "title", text: "One" };
    const second: CanvasNote = { type: "title", text: "Two" };
    const edited: CanvasNote = { type: "title", text: "Second title" };
    const client = createAppQueryClient();
    mocks.threads = ["first", "second"].map((noteId): CommentThreadWire => ({
      ...POINT_THREAD,
      threadId: noteId,
      data: {
        createdByUserId: "user-1",
        anchorKind: "canvas-point",
        page: "flow",
        x: 0,
        y: 0,
        noteId,
      },
    }));
    function pins(right: CanvasNote) {
      const frame = { x: 0, y: 0, w: 200, h: 40 };
      return (
        <QueryClientProvider client={client}>
          <CanvasCommentPointPins
            scope={scope}
            registry={registry}
            boards={new Map()}
            page="flow"
            viewport={{ x: 0, y: 0, zoom: 1 }}
            notes={
              new Map([
                ["first", { note: first, frame }],
                ["second", { note: right, frame: { ...frame, y: 100 } }],
              ])
            }
          />
        </QueryClientProvider>
      );
    }
    const positions = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>("[data-comment-pin]"),
        (pin) => pin.style.left,
      );
    setTitleLineWidth(first, 40);
    setTitleLineWidth(second, 50);
    const view = render(pins(second));
    expect(positions()).toEqual(["44px", "54px"]);
    act(() => setTitleLineWidth(first, 65));
    expect(positions()).toEqual(["69px", "54px"]);
    setTitleLineWidth(edited, 100);
    view.rerender(pins(edited));
    expect(positions()).toEqual(["69px", "104px"]);
  });

  it("pins only this page's canvas-point threads, at their viewport position, whatever the mode", () => {
    mocks.threads = [
      POINT_THREAD,
      {
        ...POINT_THREAD,
        threadId: "elsewhere",
        data: { ...POINT_THREAD.data, page: "other" },
      },
      boardThread,
    ];
    render(pinsTree("flow"));

    const pins = document.querySelectorAll<HTMLElement>("[data-comment-pin]");
    expect(pins).toHaveLength(1);
    expect(pins[0].dataset.commentPin).toBe("point-1");
    expect(pins[0].style.left).toBe("230px");
    expect(pins[0].style.top).toBe("110px");

    fireEvent.click(screen.getByRole("button", { name: /^Open comment/ }));
    expect(useCommentThreadsStore.getState().activeByEpicId[EPIC_ID]).toBe(
      "point-1",
    );
  });

  it.each([
    { holds: "another artifact", artifactInA: "another-artifact" },
    { holds: "the same artifact", artifactInA: ARTIFACT_ID },
  ])(
    "shows a pressed pin's place in its own tile, with $holds in the tile in front",
    ({ artifactInA }) => {
      mocks.threads = [POINT_THREAD];
      showTiles("tab-1", ["A", "B"], "A");
      const inA = vi.fn(() => true);
      registerShownSurface(
        { epicId: EPIC_ID, artifactId: artifactInA, tileInstanceId: "A" },
        inA,
      );
      const revealCanvasPin = vi.fn<CanvasCommentView["revealCanvasPin"]>(
        () => true,
      );
      act(() =>
        registry.setView(viewOf(() => true, false, { revealCanvasPin })),
      );
      render(
        inTile(
          "B",
          <>
            {wrap(
              <CanvasCommentIndex
                scope={scope}
                registry={registry}
                draftOwner={{ tileId: "B" }}
              />,
            )}
            {pinsTree("flow")}
          </>,
        ),
      );

      fireEvent.click(screen.getByRole("button", { name: /^Open comment/ }));

      expect(revealCanvasPin).toHaveBeenCalledExactlyOnceWith(
        "flow",
        expect.objectContaining({ box: { x: 100, y: 50 } }),
        null,
      );
      expect(inA).not.toHaveBeenCalled();
    },
  );
});

/** A comment on the spot (20, 30) of `BOARD`, clicked at (100, 50). */
const BOARD_SPOT_THREAD: CommentThreadWire = {
  ...boardThread,
  threadId: "spot",
  data: {
    createdByUserId: "user-1",
    anchorKind: "canvas-point",
    page: "flow",
    x: 100,
    y: 50,
    board: BOARD,
    boardX: 20,
    boardY: 30,
  },
};

type BoardPlaces = CanvasCommentView["placedBoards"];

function boardAt(x: number, y: number, page: string, w: number): BoardPlaces {
  return new Map([[BOARD, { page, frame: { x, y, w, h: 100 } }]]);
}

describe("<CanvasCommentPointPins /> on a spot of a board", () => {
  const client = createAppQueryClient();
  const pinsTree = (boards: BoardPlaces) => (
    <QueryClientProvider client={client}>
      <CanvasCommentPointPins
        scope={scope}
        registry={registry}
        page="flow"
        viewport={{ x: 30, y: 10, zoom: 2 }}
        notes={new Map()}
        boards={boards}
      />
    </QueryClientProvider>
  );
  const pins = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>("[data-comment-pin]"),
      (pin) => [pin.dataset.commentPin, pin.style.left, pin.style.top],
    );

  beforeEach(() => {
    mocks.threads = [BOARD_SPOT_THREAD];
  });

  it("stands at the board's place plus the offset, and goes where the board goes", () => {
    const view = render(pinsTree(boardAt(500, 300, "flow", 200)));
    expect(pins()).toEqual([["spot", "1070px", "670px"]]);

    view.rerender(pinsTree(boardAt(-40, 70, "flow", 200)));
    expect(pins()).toEqual([["spot", "-10px", "210px"]]);
  });

  it.each([
    { why: "on another page", boards: boardAt(500, 300, "other", 200) },
    { why: "gone", boards: new Map<never, never>() },
    { why: "too small now", boards: boardAt(500, 300, "flow", 10) },
  ])("has no pin while its board is $why", ({ boards }) => {
    render(pinsTree(boards));

    expect(pins()).toEqual([]);
  });

  it("waits for comment mode while its board is tried out, and no other pin does", () => {
    mocks.threads = [
      BOARD_SPOT_THREAD,
      {
        ...BOARD_SPOT_THREAD,
        threadId: "other-board",
        data: { ...BOARD_SPOT_THREAD.data, board: "boards/b.html" },
      },
    ];
    const boards = new Map(boardAt(500, 300, "flow", 200)).set(
      "boards/b.html",
      {
        page: "flow",
        frame: { x: 0, y: 0, w: 200, h: 100 },
      },
    );
    const tryingOut = (commenting: boolean) =>
      act(() =>
        registry.setView(
          viewOf(() => true, commenting, { playedBoard: BOARD }),
        ),
      );
    const shown = () =>
      pins()
        .map(([threadId]) => threadId)
        .sort();

    tryingOut(false);
    render(pinsTree(boards));
    expect(shown()).toEqual(["other-board"]);

    tryingOut(true);
    expect(shown()).toEqual(["other-board", "spot"]);
  });
});

describe("<CanvasCommentIndex /> opening a comment on a spot of the canvas", () => {
  it.each([
    {
      on: "a board, where the board is now",
      thread: BOARD_SPOT_THREAD,
      box: { x: 920, y: 730 },
      board: BOARD,
    },
    {
      on: "no board",
      thread: {
        ...BOARD_SPOT_THREAD,
        data: {
          createdByUserId: "user-1",
          anchorKind: "canvas-point" as const,
          page: "details",
          x: 5,
          y: 6,
        },
      },
      box: { x: 5, y: 6 },
      board: null,
    },
  ])("asks for the pin of a spot on $on", ({ thread, box, board }) => {
    mocks.threads = [thread];
    const revealCanvasPin = vi.fn<CanvasCommentView["revealCanvasPin"]>(
      () => true,
    );
    act(() =>
      registry.setView(
        viewOf(() => true, false, {
          revealCanvasPin,
          placedBoards: boardAt(500, 300, "details", 200),
          // Someone else is dragging the board away from that place.
          placedOn: () => ({
            notes: new Map(),
            boards: boardAt(900, 700, "details", 200),
          }),
        }),
      ),
    );
    render(tree(registry));

    openPlace("spot");

    expect(revealCanvasPin).toHaveBeenCalledExactlyOnceWith(
      "details",
      expect.objectContaining({ box }),
      board,
    );
  });
});

describe("<CanvasCommentPins /> comment mode", () => {
  function boardPinsTree() {
    return (
      <QueryClientProvider client={createAppQueryClient()}>
        <CanvasCommentPins
          scope={scope}
          boardPath={BOARD}
          registry={registry}
        />
      </QueryClientProvider>
    );
  }
  const pinsDrawn = () => screen.queryByTestId("board-pins") !== null;

  beforeEach(() => {
    mocks.threads = [boardThread];
  });

  it("draws a board's pins with comment mode off", () => {
    act(() => registry.setView(viewWith(() => true, false)));
    render(boardPinsTree());

    expect(pinsDrawn()).toBe(true);
  });

  it("hides the pins of the board being tried out until comment mode is on, and not another board's", () => {
    act(() =>
      registry.setView(viewOf(() => true, false, { playedBoard: BOARD })),
    );
    render(boardPinsTree());
    expect(pinsDrawn()).toBe(false);

    act(() =>
      registry.setView(viewOf(() => true, true, { playedBoard: BOARD })),
    );
    expect(pinsDrawn()).toBe(true);

    act(() =>
      registry.setView(
        viewOf(() => true, false, { playedBoard: "boards/other.html" }),
      ),
    );
    expect(pinsDrawn()).toBe(true);
  });

  // An html page names the page being read as its played board, and reads as
  // a played document.
  it("keeps an html page's pins for comment mode", () => {
    act(() =>
      registry.setView(
        viewOf(() => true, false, { play: true, playedBoard: BOARD }),
      ),
    );
    render(boardPinsTree());

    expect(pinsDrawn()).toBe(false);
  });
});

describe("<CanvasCommentPins /> revealing an opened thread's element", () => {
  const OTHER_BOARD = "boards/b.html";
  const otherThread: CommentThreadWire = {
    ...boardThread,
    threadId: "thread-b",
    data: { ...boardThread.data, artboard: OTHER_BOARD },
  };

  /** A board whose page answers, so a reveal is observable on its bridge. */
  function answeringBoard(path: string, into: CanvasFrameRegistry) {
    const bridge = realBridge();
    const revealed = Promise.resolve(true);
    const revealElement = vi
      .spyOn(bridge, "revealElement")
      .mockReturnValue(revealed);
    const describeElement = vi
      .spyOn(bridge, "describeElement")
      .mockResolvedValue(canvasElement({ tid: "hero" }));
    const placed = Promise.resolve({ x: 1, y: 2, width: 30, height: 10 });
    const passageBox = vi.spyOn(bridge, "passageBox").mockReturnValue(placed);
    act(() =>
      into.update(path, {
        bridge,
        readyDocument: 1,
        sha256: "sha-served",
        frame: document.createElement("iframe"),
      }),
    );
    return {
      bridge,
      revealElement,
      describeElement,
      revealed,
      passageBox,
      placed,
    };
  }

  function pinsFor(path: string, from: CanvasFrameRegistry) {
    return <CanvasCommentPins scope={scope} boardPath={path} registry={from} />;
  }

  function openThread(threadId: string): void {
    act(() => openCommentThread({ ...PLACE, usesModal: false }, threadId));
  }

  /** Pins as their tile draws them, beside the surface that shows it a thread. */
  function renderInTile(pins: ReactNode): void {
    render(tree(registry));
    render(wrap(inFrontTile(pins)));
  }

  const panels = useLeftPanelStore.getState();

  beforeEach(() => {
    mocks.threads = [boardThread, otherThread];
    useCanvasSelectionStore.getState().clear();
  });

  afterEach(() => {
    useCanvasSelectionStore.getState().clear();
    useLeftPanelStore.setState(panels);
    leaveEveryTile();
  });

  /** Each tile of a split task has its own view of the canvas. */
  function renderSplit(commenting: boolean) {
    showTiles("tab-1", ["tile-first", "tile-second"], "tile-first");
    return ["tile-first", "tile-second"].map((tileInstanceId) => {
      const paneRegistry = new CanvasFrameRegistry();
      const board = answeringBoard(BOARD, paneRegistry);
      paneRegistry.setView(viewOf(() => true, commenting, {}));
      render(
        wrap(
          inTile(
            tileInstanceId,
            <>
              <CanvasCommentIndex
                scope={scope}
                registry={paneRegistry}
                draftOwner={{ tileId: tileInstanceId }}
              />
              {pinsFor(BOARD, paneRegistry)}
            </>,
          ),
        ),
      );
      return { ...board, registry: paneRegistry };
    });
  }

  function openThreadIn(tileInstanceId: string): void {
    act(() =>
      openCommentThread(
        { ...PLACE, tileInstanceId, usesModal: false },
        THREAD_ID,
      ),
    );
  }

  it.each([{ active: "tile-first" }, { active: "tile-second" }])(
    "brings the element into view only in the tile the thread was opened for, with $active active",
    ({ active }) => {
      const panes = renderSplit(false);
      activateTile(active, ARTIFACT_ID);

      openThreadIn("tile-second");

      expect(
        panes.map((board) => board.revealElement.mock.calls.length),
      ).toEqual([0, 1]);
    },
  );

  /** A press on an element of a board, answered at once. */
  function pickElement(boardPath: string, tid: string): void {
    act(() => {
      const owner = Symbol("press");
      const { beginPick, completePick } = useCanvasSelectionStore.getState();
      completePick(owner, beginPick(owner, ARTIFACT_ID, boardPath), {
        artifactId: ARTIFACT_ID,
        boardPath,
        page: null,
        servedSha256: "sha-served",
        element: canvasElement({ tid }),
        textRange: null,
      });
    });
  }

  const selectedElement = () =>
    useCanvasSelectionStore.getState().selection?.element.tid;

  it("leaves another board's pick alone when a tile that showed the comment replaces its frame", async () => {
    const [first] = renderSplit(true);
    openThreadIn("tile-first");
    await waitFor(() => expect(selectedElement()).toBe("hero"));
    pickElement(OTHER_BOARD, "other");

    const next = answeringBoard(BOARD, first.registry);

    expect(next.revealElement).not.toHaveBeenCalled();
    expect(next.describeElement).not.toHaveBeenCalled();
    expect(selectedElement()).toBe("other");
  });

  it("brings the element into view again each time the same thread is opened", () => {
    const board = answeringBoard(BOARD, registry);
    act(() => registry.setView(viewOf(() => true, false, {})));
    renderInTile(pinsFor(BOARD, registry));

    openThread(THREAD_ID);
    openThread(THREAD_ID);

    expect(board.revealElement.mock.calls).toEqual([
      [{ tid: "hero" }],
      [{ tid: "hero" }],
    ]);
  });

  it("does not bring the element into view again for a new revision of the page or a new view", async () => {
    const board = answeringBoard(BOARD, registry);
    act(() => registry.setView(viewOf(() => true, false, {})));
    renderInTile(pinsFor(BOARD, registry));
    openThread(THREAD_ID);
    await act(() => board.revealed);

    act(() => registry.update(BOARD, { sha256: "sha-next" }));
    act(() => registry.setView(viewOf(() => true, false, {})));

    expect(board.revealElement).toHaveBeenCalledTimes(1);
  });

  it.each([
    { inComments: true, left: undefined },
    { inComments: false, left: "other" },
  ])(
    "touches a selection as the comment is opened, and not once its page gets ready, with comment mode $inComments",
    async ({ inComments, left }) => {
      const [first] = renderSplit(inComments);
      act(() => first.registry.update(BOARD, { readyDocument: null }));
      pickElement(OTHER_BOARD, "other");

      openThreadIn("tile-first");
      expect(selectedElement()).toBe(left);

      const changes: Array<string | null | undefined> = [];
      onTestFinished(
        useCanvasSelectionStore.subscribe(() => {
          changes.push(selectedElement());
        }),
      );
      act(() => first.registry.update(BOARD, { readyDocument: 1 }));
      await act(() => first.revealed);

      expect(first.revealElement).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(changes).toEqual(inComments ? ["hero"] : []));
    },
  );

  it("does not ask a replaced frame for a comment already shown, until it is opened again", async () => {
    const board = answeringBoard(BOARD, registry);
    act(() => registry.setView(viewOf(() => true, false, {})));
    renderInTile(pinsFor(BOARD, registry));
    openThread(THREAD_ID);
    await act(() => board.revealed);

    const next = answeringBoard(BOARD, registry);
    expect(next.revealElement).not.toHaveBeenCalled();
    openThread(THREAD_ID);

    expect(next.revealElement).toHaveBeenCalledExactlyOnceWith({
      tid: "hero",
    });
  });

  it("does not bring a shown comment into view again when the pins are drawn again", async () => {
    const board = answeringBoard(BOARD, registry);
    act(() => registry.setView(viewOf(() => true, false, {})));
    render(tree(registry));
    const pins = render(wrap(inFrontTile(pinsFor(BOARD, registry))));
    openThread(THREAD_ID);
    await act(() => board.revealed);

    pins.unmount();
    render(wrap(inFrontTile(pinsFor(BOARD, registry))));

    expect(board.revealElement).toHaveBeenCalledTimes(1);
  });

  function setPageReady(ready: boolean): void {
    act(() => registry.update(BOARD, { readyDocument: ready ? 1 : null }));
  }

  /** The open thread, asked for while its page can't answer yet. */
  function openBeforeReady() {
    const board = answeringBoard(BOARD, registry);
    setPageReady(false);
    act(() => registry.setView(viewOf(() => true, true, {})));
    renderInTile(pinsFor(BOARD, registry));
    openThread(THREAD_ID);
    return board;
  }

  it("asks a page that was not ready once it is", () => {
    const board = openBeforeReady();
    expect(board.revealElement).not.toHaveBeenCalled();

    setPageReady(true);

    expect(board.revealElement).toHaveBeenCalledExactlyOnceWith({
      tid: "hero",
    });
  });

  it.each([
    {
      since: "the person picked something else",
      happens: () => pickElement(BOARD, "cta"),
    },
    {
      since: "the thread was closed, and its card opened again",
      happens: () => {
        act(() => {
          useCommentThreadsStore.getState().setActiveThread(EPIC_ID, null);
        });
        act(() => {
          useCommentThreadsStore.getState().setActiveThread(EPIC_ID, THREAD_ID);
        });
      },
    },
  ])("does not ask a page that gets ready after $since", ({ happens }) => {
    const board = openBeforeReady();
    happens();

    setPageReady(true);

    expect(board.revealElement).not.toHaveBeenCalled();
  });

  it.each([
    {
      then: "its own element is selected for it",
      happens: async () => {
        setPageReady(true);
        await waitFor(() => expect(selectedElement()).toBe("hero"));
      },
      revealed: [["thread-doc"]],
    },
    {
      then: "the person presses an element",
      happens: () => {
        act(() => {
          useCanvasSelectionStore
            .getState()
            .beginPick(Symbol("press"), ARTIFACT_ID, BOARD);
        });
      },
      revealed: [],
    },
  ])(
    "shows another task's waiting comment unless a person picks: $then",
    async ({ happens, revealed }) => {
      openBeforeReady();
      putTileInFront("tab-2", "tile-doc");
      act(() => {
        useCommentThreadsStore
          .getState()
          .setActiveThread("epic-2", "thread-doc");
        requestCommentThreadAnchorReveal(
          {
            epicId: "epic-2",
            artifactId: "doc-1",
            viewTabId: "tab-2",
            tileInstanceId: "tile-doc",
          },
          "thread-doc",
        );
      });
      await happens();

      const reveal = vi.fn((_threadId: string) => true);
      act(() =>
        registerShownSurface(
          {
            epicId: "epic-2",
            artifactId: "doc-1",
            tileInstanceId: "tile-doc",
          },
          reveal,
        ),
      );

      expect(reveal.mock.calls).toEqual(revealed);
    },
  );

  /** The board's page reports that it stopped working. */
  function failBoard(bridge: SandboxBridgeHost): void {
    vi.spyOn(bridge, "status", "get").mockReturnValue("crashed");
    act(() => registry.setCrashed(BOARD, true));
  }

  function recoverBoard(): void {
    act(() => registry.setCrashed(BOARD, false));
    setPageReady(true);
  }

  it("does not ask a page that failed before it answered, also once it works again", () => {
    const board = openBeforeReady();
    failBoard(board.bridge);

    recoverBoard();

    expect(board.revealElement).not.toHaveBeenCalled();
  });

  it("asks a new page filed over one that had failed", () => {
    failBoard(answeringBoard(BOARD, registry).bridge);
    const next = openBeforeReady();

    recoverBoard();

    expect(next.revealElement).toHaveBeenCalledExactlyOnceWith({ tid: "hero" });
  });

  it.each([{ scrolled: false }, { scrolled: true }])(
    "leaves the comment to the next page when the first, replaced before its answer is taken, answers $scrolled",
    async ({ scrolled }) => {
      const board = answeringBoard(BOARD, registry);
      const first = createDeferred<boolean>();
      board.revealElement.mockReturnValue(first.promise);
      act(() => registry.setView(viewOf(() => true, true, {})));
      renderInTile(pinsFor(BOARD, registry));
      openThread(THREAD_ID);

      // The frame hands back its bridge before the answer is taken.
      await act(async () => {
        first.resolve(scrolled);
        registry.update(BOARD, { bridge: null, readyDocument: null });
        await first.promise;
      });
      const next = answeringBoard(BOARD, registry);

      await waitFor(() => expect(selectedElement()).toBe("hero"));
      expect(next.revealElement).toHaveBeenCalledExactlyOnceWith({
        tid: "hero",
      });
      expect(next.describeElement).toHaveBeenCalledExactlyOnceWith({
        tid: "hero",
      });
    },
  );

  interface AskedPage {
    readonly revealElement: MockInstance<SandboxBridgeHost["revealElement"]>;
  }

  it.each([
    {
      since: "the person picked another element",
      unanswered: "revealElement",
      happens: (page: AskedPage) => {
        pickElement(BOARD, "cta");
        return page;
      },
      described: 0,
      asked: 1,
      selected: "cta",
    },
    {
      since: "the person picked another element",
      unanswered: "describeElement",
      happens: (page: AskedPage) => {
        pickElement(BOARD, "cta");
        return page;
      },
      described: 1,
      asked: 1,
      selected: "cta",
    },
    {
      since: "the person picked an element and let it go",
      unanswered: "describeElement",
      happens: (page: AskedPage) => {
        pickElement(BOARD, "cta");
        act(() => useCanvasSelectionStore.getState().clear());
        return page;
      },
      described: 1,
      asked: 1,
      selected: undefined,
    },
    {
      since: "comment mode was turned off",
      unanswered: "describeElement",
      happens: (page: AskedPage) => {
        act(() => registry.setView(viewOf(() => true, false, {})));
        return page;
      },
      described: 1,
      asked: 1,
      selected: undefined,
    },
    {
      since: "the thread was closed",
      unanswered: "describeElement",
      happens: (page: AskedPage) => {
        act(() => {
          useCommentThreadsStore.getState().setActiveThread(EPIC_ID, null);
        });
        return page;
      },
      described: 1,
      asked: 1,
      selected: undefined,
    },
    {
      since: "the frame was replaced",
      unanswered: "describeElement",
      happens: (): AskedPage => answeringBoard(BOARD, registry),
      described: 1,
      asked: 0,
      selected: undefined,
    },
  ])(
    "selects no comment element once $since while $unanswered is unanswered",
    async ({ unanswered, happens, described, asked, selected }) => {
      const board = answeringBoard(BOARD, registry);
      const shown = createDeferred<boolean>();
      const element = createDeferred<CanvasElement | null>();
      board.revealElement.mockReturnValue(shown.promise);
      board.describeElement.mockReturnValue(element.promise);
      act(() => registry.setView(viewOf(() => true, true, {})));
      renderInTile(pinsFor(BOARD, registry));
      openThread(THREAD_ID);
      const answerReveal = () =>
        act(async () => {
          shown.resolve(true);
          await shown.promise;
        });
      if (unanswered === "describeElement") await answerReveal();
      const pageOnShow = happens(board);

      await answerReveal();
      await act(async () => {
        element.resolve(canvasElement({ tid: "hero" }));
        await element.promise;
      });

      expect(board.describeElement).toHaveBeenCalledTimes(described);
      expect(pageOnShow.revealElement).toHaveBeenCalledTimes(asked);
      expect(selectedElement()).toBe(selected);
    },
  );

  it.each([
    {
      since: "the person went to another tile",
      happens: () => act(() => personChoosesTile(EPIC_ID, "tab-1", "tile-2")),
      described: 0,
      selected: undefined,
    },
    {
      since: "its tile left the screen",
      happens: (leaveScreen: () => void) => leaveScreen(),
      described: 0,
      selected: undefined,
    },
    {
      since: "the person went to another tile and back",
      happens: () => {
        act(() => personChoosesTile(EPIC_ID, "tab-1", "tile-2"));
        act(() => personChoosesTile(EPIC_ID, "tab-1", "tile-1"));
      },
      described: 1,
      selected: "hero",
    },
  ])(
    "scrolls to the comment, selecting it only for a person still there, when $since before the page is ready",
    async ({ happens, described, selected }) => {
      onTestFinished(() => {
        resetNestedFocusNavigationIntentsForTests();
        useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      });
      useEpicCanvasStore.getState().openEpicTabWithId("tab-1", EPIC_ID, "Task");
      showTiles("tab-1", ["tile-1", "tile-2"], "tile-1");
      const board = answeringBoard(BOARD, registry);
      setPageReady(false);
      act(() => registry.setView(viewOf(() => true, true, {})));
      render(tree(registry));
      const client = createAppQueryClient();
      const pins = (onScreen: boolean) => (
        <QueryClientProvider client={client}>
          {inFrontTile(
            <TabBodySelectedContext value={onScreen}>
              {pinsFor(BOARD, registry)}
            </TabBodySelectedContext>,
          )}
        </QueryClientProvider>
      );
      const view = render(pins(true));
      openThread(THREAD_ID);
      happens(() => view.rerender(pins(false)));

      setPageReady(true);
      await act(() => board.revealed);

      expect(board.revealElement).toHaveBeenCalledExactlyOnceWith({
        tid: "hero",
      });
      expect(board.describeElement).toHaveBeenCalledTimes(described);
      await waitFor(() => expect(selectedElement()).toBe(selected));
    },
  );

  const secondSide = (tileInstanceId: string | null): void => {
    act(() => {
      useEpicCanvasStore
        .getState()
        .setMobileSecondaryTile(
          "tab-1",
          tileInstanceId === null
            ? null
            : { instanceId: tileInstanceId, transient: false },
        );
    });
  };

  it.each([
    {
      since: "its side was closed and it was put back",
      happens: () => {
        secondSide(null);
        secondSide("tile-1");
      },
      revealed: [],
    },
    {
      since: "another tile took its side and it was put back",
      happens: () => {
        secondSide("tile-3");
        secondSide("tile-1");
      },
      revealed: [],
    },
    {
      since: "it took the first place",
      happens: () => {
        act(() => {
          useEpicCanvasStore
            .getState()
            .setActiveTileTab("tab-1", TEST_PANE_ID, "tile-1");
        });
        secondSide(null);
      },
      revealed: [[{ tid: "hero" }]],
    },
  ])(
    "ends a waiting comment of a phone's second tile with that side, unless it moves to the first: $since",
    ({ happens, revealed }) => {
      onTestFinished(() => {
        useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      });
      useEpicCanvasStore.getState().openEpicTabWithId("tab-1", EPIC_ID, "Task");
      showTiles("tab-1", ["tile-1", "tile-2", "tile-3"], "tile-2");
      secondSide("tile-1");
      const board = openBeforeReady();

      happens();
      setPageReady(true);

      expect(useCommentThreadsStore.getState().activeByEpicId[EPIC_ID]).toBe(
        THREAD_ID,
      );
      expect(board.revealElement.mock.calls).toEqual(revealed);
    },
  );

  it.each(["revealElement", "describeElement"])(
    "scrolls once for one opening when the board's text lands while %s is unanswered",
    async (unanswered) => {
      mocks.pins = null;
      const sha256 = "1".repeat(64);
      const read = boardSource({
        artifactId: ARTIFACT_ID,
        path: BOARD,
        html: `<main><p data-tid="hero">A</p></main>`,
        sha256,
        deferred: true,
      });
      const board = answeringBoard(BOARD, registry);
      const shown = createDeferred<boolean>();
      const element = createDeferred<CanvasElement | null>();
      board.revealElement.mockReturnValue(shown.promise);
      board.describeElement.mockReturnValue(element.promise);
      act(() => registry.update(BOARD, { source: read.source, sha256 }));
      act(() => registry.setView(viewOf(() => true, true, {})));
      renderInTile(pinsFor(BOARD, registry));
      openThread(THREAD_ID);
      expect(board.revealElement).toHaveBeenCalledTimes(1);
      const answerReveal = () =>
        act(async () => {
          shown.resolve(true);
          await shown.promise;
        });
      if (unanswered === "describeElement") await answerReveal();
      await waitFor(() => expect(read.started()).toBe(true));

      act(() => read.resolve());
      await waitFor(() => expect(mocks.pins?.source).toBeTruthy());
      await answerReveal();
      await act(async () => {
        element.resolve(canvasElement({ tid: "hero" }));
        await element.promise;
      });

      expect(selectedElement()).toBe("hero");
      expect(board.revealElement).toHaveBeenCalledTimes(1);
    },
  );

  it("moves nothing and raises no toast for a deleted thread, and still brings the next opened thread into view", async () => {
    const panels = useLeftPanelStore.getState();
    onTestFinished(() => {
      useLeftPanelStore.setState(panels);
    });
    const board = answeringBoard(BOARD, registry);
    const revealBoard = vi.fn(() => true);
    const revealCanvasPin = vi.fn(() => true);
    registry.setView(viewOf(revealBoard, false, { revealCanvasPin }));
    render(tree(registry));
    render(wrap(inFrontTile(pinsFor(BOARD, registry))));
    const toasts = toast.getHistory().length;
    const open = (threadId: string): void => {
      act(() => openCommentThread({ ...PLACE, usesModal: false }, threadId));
    };

    open("deleted-thread");

    expect(revealBoard).not.toHaveBeenCalled();
    expect(revealCanvasPin).not.toHaveBeenCalled();
    expect(board.revealElement).not.toHaveBeenCalled();
    expect(toast.getHistory()).toHaveLength(toasts);

    open(THREAD_ID);
    await act(() => board.revealed);

    expect(revealBoard).toHaveBeenCalledExactlyOnceWith(BOARD);
    expect(board.revealElement).toHaveBeenCalledExactlyOnceWith({
      tid: "hero",
    });
  });

  it.each([
    { why: "no board is being tried out", playedBoard: null },
    { why: "another board is being tried out", playedBoard: OTHER_BOARD },
  ])(
    "brings the element into view without selecting it outside comment mode, when $why",
    async ({ playedBoard }) => {
      const board = answeringBoard(BOARD, registry);
      act(() => registry.setView(viewOf(() => true, false, { playedBoard })));
      renderInTile(pinsFor(BOARD, registry));

      openThread(THREAD_ID);

      expect(board.revealElement).toHaveBeenCalledExactlyOnceWith({
        tid: "hero",
      });
      await act(() => board.revealed);
      expect(board.describeElement).not.toHaveBeenCalled();
      expect(useCanvasSelectionStore.getState().selection).toBeNull();
    },
  );

  /** A failed comment on the element `boardThread` is on, its pick kept. */
  function addFailedComment(): void {
    usePendingCommentStore.getState().add({
      request: {
        epicId: EPIC_ID,
        artifactType: "canvas",
        artifactId: ARTIFACT_ID,
        content: CONTENT,
        quotedText: "",
        anchor: { kind: "artifact" },
        ids: { threadId: THREAD_ID, commentId: "comment-1" },
      },
      thread: boardThread,
      draft: pendingDraft({
        selection: {
          ...textSelection(null, { tid: null, marker: 12 }),
          artifactId: ARTIFACT_ID,
          boardPath: BOARD,
        },
      }),
      status: { state: "failed", reason: "page-unreadable" },
    });
    onTestFinished(() => usePendingCommentStore.getState().clear());
  }

  it("reveals and selects a failed comment's element by its place once the page lost its id", async () => {
    const board = answeringBoard(BOARD, registry);
    board.revealElement.mockImplementation((locator) =>
      Promise.resolve("marker" in locator),
    );
    addFailedComment();
    act(() => registry.setView(viewOf(() => true, true, {})));
    renderInTile(pinsFor(BOARD, registry));

    openThread(THREAD_ID);

    await vi.waitFor(() =>
      expect(useCanvasSelectionStore.getState().selection).toMatchObject({
        boardPath: BOARD,
      }),
    );
    expect(board.revealElement.mock.calls).toEqual([
      [{ tid: "hero" }],
      [{ marker: 12 }],
    ]);
    expect(board.describeElement).toHaveBeenLastCalledWith({ marker: 12 });
  });

  it("does not scroll back by place when another thread was opened before the id was missed", async () => {
    const board = answeringBoard(BOARD, registry);
    const byId = createDeferred<boolean>();
    board.revealElement.mockImplementation((locator) =>
      "tid" in locator && locator.tid === "hero"
        ? byId.promise
        : board.revealed,
    );
    board.describeElement.mockResolvedValue(canvasElement({ tid: "cta" }));
    mocks.threads = [
      boardThread,
      {
        ...boardThread,
        threadId: "thread-cta",
        data: { ...boardThread.data, elementId: "cta" },
      },
    ];
    addFailedComment();
    act(() => registry.setView(viewOf(() => true, true, {})));
    renderInTile(pinsFor(BOARD, registry));
    openThread(THREAD_ID);
    openThread("thread-cta");
    const selected = () =>
      useCanvasSelectionStore.getState().selection?.element.tid;
    await vi.waitFor(() => expect(selected()).toBe("cta"));

    await act(async () => {
      byId.resolve(false);
      await byId.promise;
    });

    expect(board.revealElement.mock.calls).toEqual([
      [{ tid: "hero" }],
      [{ tid: "cta" }],
    ]);
    expect(selected()).toBe("cta");
  });

  describe("on text a reader of the shared page quoted", () => {
    interface ReturnedBoard {
      readonly passageBox: MockInstance<SandboxBridgeHost["passageBox"]>;
    }

    const READ = "1".repeat(64);
    const ADOPTED = "2".repeat(64);
    const HTML = `<main><h2>Plans</h2><p>Plans start at $10 a month</p></main>`;
    // The quote in its paragraph, with the words beside it as the file has
    // them: those before take in the heading.
    const TEXT = "\nPlans\nPlans start at $10 a month\n";
    const PASSAGE = {
      marker: HTML.indexOf("<p>"),
      length: TEXT.length,
      digest: textDigest(TEXT),
      elementStart: 7,
      elementEnd: 33,
      start: 22,
      end: 25,
    };
    const PLACE = { kind: "passage", passage: PASSAGE };

    /** The open quote's board, its file read at `READ`, its page at `shown`. */
    function boardShowing(shown: string, commenting: boolean) {
      const board = answeringBoard(BOARD, registry);
      const { source } = boardSource({
        artifactId: ARTIFACT_ID,
        path: BOARD,
        html: HTML,
        sha256: READ,
        deferred: false,
      });
      registry.update(BOARD, { source, sha256: shown });
      registry.setView(viewOf(() => true, commenting, {}));
      return { ...board, source };
    }

    beforeEach(() => {
      mocks.pins = null;
      mocks.threads = [
        {
          ...boardThread,
          data: {
            createdByUserId: "user-1",
            anchorKind: "artifact",
            artboard: BOARD,
            quotedText: "$10",
            before: "Plans start at ",
            after: " a month",
          },
        },
      ];
    });

    it("brings the quoted text into view, and not again when an id is added", async () => {
      const board = boardShowing(READ, false);
      renderInTile(pinsFor(BOARD, registry));

      openThread(THREAD_ID);

      await waitFor(() =>
        expect(board.passageBox).toHaveBeenCalledExactlyOnceWith(PASSAGE, true),
      );

      const text = HTML.replace("<main>", `<main data-tid="root">`);
      act(() =>
        registry.update(BOARD, {
          sha256: ADOPTED,
          adoptedText: {
            sha256: ADOPTED,
            text,
            authority: canvasSourceAuthority(board.source),
          },
        }),
      );

      // The id moved the paragraph's start tag, so the place names it anew.
      expect(mocks.pins?.locateWithoutId(THREAD_ID)).toEqual({
        ...PLACE,
        passage: { ...PASSAGE, marker: text.indexOf("<p>") },
      });
      expect(board.passageBox).toHaveBeenCalledTimes(1);
      expect(board.revealElement).not.toHaveBeenCalled();
    });

    it("waits to reveal until the page on show is the revision that was read", async () => {
      const board = boardShowing(ADOPTED, false);
      renderInTile(pinsFor(BOARD, registry));
      openThread(THREAD_ID);
      await waitFor(() => expect(mocks.pins?.source).toBeTruthy());

      expect(mocks.pins?.locateWithoutId(THREAD_ID)).toBeNull();
      expect(board.passageBox).not.toHaveBeenCalled();
      expect(board.revealElement).not.toHaveBeenCalled();

      act(() => registry.update(BOARD, { sha256: READ }));

      await waitFor(() =>
        expect(board.passageBox).toHaveBeenCalledExactlyOnceWith(PASSAGE, true),
      );
      expect(mocks.pins?.locateWithoutId(THREAD_ID)).toEqual(PLACE);
    });

    const UNQUOTED = `<main><h2>Plans</h2><p>Plans are free</p></main>`;

    /** A newer revision of the board's file, which its page now shows. */
    function reviseBoard(html: string, sha256: string): void {
      const { source } = boardSource({
        artifactId: ARTIFACT_ID,
        path: BOARD,
        html,
        sha256,
        deferred: false,
      });
      act(() => registry.update(BOARD, { source, sha256 }));
    }

    const readText = () => mocks.pins?.source?.text;
    const reveals = (board: ReturnedBoard) =>
      board.passageBox.mock.calls.filter(([, reveal]) => reveal);

    it("does not bring a shown quote into view again when the text loses it and has it back", async () => {
      const board = boardShowing(READ, false);
      renderInTile(pinsFor(BOARD, registry));
      openThread(THREAD_ID);
      await waitFor(() => expect(reveals(board)).toHaveLength(1));
      await act(() => board.placed);

      reviseBoard(UNQUOTED, ADOPTED);
      await waitFor(() => expect(readText()).toBe(UNQUOTED));
      const restored = HTML.replace("</main>", "<p>More</p></main>");
      reviseBoard(restored, "3".repeat(64));
      await waitFor(() => expect(readText()).toBe(restored));

      expect(reveals(board)).toHaveLength(1);
    });

    it("moves to no quote that arrives after the page was read without it", async () => {
      const board = boardShowing(READ, false);
      reviseBoard(UNQUOTED, ADOPTED);
      renderInTile(pinsFor(BOARD, registry));
      openThread(THREAD_ID);
      await waitFor(() => expect(readText()).toBe(UNQUOTED));

      reviseBoard(HTML, "3".repeat(64));
      await waitFor(() => expect(readText()).toBe(HTML));

      expect(reveals(board)).toEqual([]);
    });

    it("brings the quoted text into view in comment mode without selecting an element", async () => {
      const board = boardShowing(READ, true);
      renderInTile(pinsFor(BOARD, registry));

      openThread(THREAD_ID);

      await waitFor(() =>
        expect(board.passageBox).toHaveBeenCalledExactlyOnceWith(PASSAGE, true),
      );
      await act(() => board.placed);
      expect(board.describeElement).not.toHaveBeenCalled();
      expect(useCanvasSelectionStore.getState().selection).toBeNull();
    });
  });

  it("in board full view shows and reveals only the played board's pins", async () => {
    const played = answeringBoard(BOARD, registry);
    const behind = answeringBoard(OTHER_BOARD, registry);
    act(() =>
      registry.setView(
        viewOf(() => true, true, { play: true, playedBoard: BOARD }),
      ),
    );
    renderInTile(
      <>
        {pinsFor(BOARD, registry)}
        {pinsFor(OTHER_BOARD, registry)}
      </>,
    );
    expect(screen.getAllByTestId("board-pins")).toHaveLength(1);

    openThread("thread-b");
    expect(behind.revealElement).not.toHaveBeenCalled();
    expect(useCanvasSelectionStore.getState().selection).toBeNull();

    openThread(THREAD_ID);
    expect(played.revealElement).toHaveBeenCalledExactlyOnceWith({
      tid: "hero",
    });
    await waitFor(() =>
      expect(useCanvasSelectionStore.getState().selection?.boardPath).toBe(
        BOARD,
      ),
    );
    expect(behind.revealElement).not.toHaveBeenCalled();
  });
});

describe("<CanvasCommentIndex /> opening a thread", () => {
  function reveal(view: CanvasCommentView): void {
    mocks.threads = [boardThread];
    act(() => registry.setView(view));
    render(tree(registry));
    openPlace(THREAD_ID);
  }

  it("leaves comment mode as it was in the canvas view", () => {
    const setCommenting = vi.fn<(commenting: boolean) => void>();
    const revealBoard = vi.fn(() => true);

    reveal(viewOf(revealBoard, false, { setCommenting }));

    expect(revealBoard).toHaveBeenCalledWith(BOARD);

    expect(setCommenting).not.toHaveBeenCalled();
  });

  it.each([
    { where: "in board full view", extra: { play: true } },
    { where: "on the board playing in place", extra: { playedBoard: BOARD } },
  ])("turns comment mode on $where, so its pin shows", ({ extra }) => {
    const setCommenting = vi.fn<(commenting: boolean) => void>();

    reveal(viewOf(() => true, false, { setCommenting, ...extra }));

    expect(setCommenting).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("leaves the mode alone when another board is the one playing", () => {
    const setCommenting = vi.fn<(commenting: boolean) => void>();

    reveal(
      viewOf(() => true, false, {
        setCommenting,
        playedBoard: "boards/other.html",
      }),
    );

    expect(setCommenting).not.toHaveBeenCalled();
  });
});

describe("<CanvasCommentsControl /> open count", () => {
  function control(fullscreenBoard: string | null) {
    return render(
      <QueryClientProvider client={createAppQueryClient()}>
        <TooltipProvider>
          <CanvasCommentsControl
            scope={scope}
            registry={registry}
            fullscreenBoard={fullscreenBoard}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
  }

  beforeEach(() => {
    mocks.threads = [
      boardThread,
      { ...boardThread, threadId: "resolved", resolved: true },
      {
        ...boardThread,
        threadId: "elsewhere",
        data: { ...boardThread.data, artboard: "boards/b.html" },
      },
    ];
  });

  it("counts the open threads of the full screen board while comment mode is off", () => {
    act(() => registry.setView(viewWith(() => true, false)));
    control(BOARD);

    const button = screen.getByRole("button", { name: "Comments, 1 open" });
    expect(button.textContent).toBe("1");
  });

  it.each([
    { why: "comment mode is on", commenting: true, board: BOARD },
    { why: "it is not in board full view", commenting: false, board: null },
  ])("shows no count when $why", ({ commenting, board }) => {
    act(() => registry.setView(viewWith(() => true, commenting)));
    control(board);

    expect(screen.getByRole("button", { name: "Comments" }).textContent).toBe(
      "",
    );
  });
});

describe("<CanvasCommentAction />", () => {
  it("opens one draft for the element without entering comment mode", () => {
    const setCommenting = vi.fn<(enabled: boolean) => void>();
    act(() =>
      registry.setView({ ...viewWith(() => true, false), setCommenting }),
    );
    const bridge = realBridge();
    registry.update(BOARD, { bridge });
    const selection = quotedSelection("Hello", 0, 5, { tid: "t" });

    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <CanvasCommentAction
          scope={{ ...scope, artifactType: "html" }}
          tileId="tile-1"
          selection={{ ...selection, boardPath: BOARD }}
          registry={registry}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));

    expect(openFrameCommentDraft).toHaveBeenCalledOnce();
    expect(vi.mocked(openFrameCommentDraft).mock.calls[0][0]).toMatchObject({
      epicId: EPIC_ID,
      artifactType: "html",
    });
    expect(vi.mocked(openFrameCommentDraft).mock.calls[0][0].bridge).toBe(
      bridge,
    );
    expect(setCommenting).not.toHaveBeenCalled();
  });
});

interface DeferredBoardRead {
  readonly source: SandboxSource;
  readonly started: () => boolean;
  readonly resolve: () => void;
  readonly fail: () => void;
}

function boardSource(options: {
  readonly artifactId: string;
  readonly path: string;
  readonly html: string;
  readonly sha256: string;
  readonly deferred: boolean;
}): DeferredBoardRead {
  const { artifactId, path, html, sha256, deferred } = options;
  const bytes = new TextEncoder().encode(html);
  let readStarted = false;
  let release: (() => void) | null = null;
  let refuse: ((error: Error) => void) | null = null;
  const gate = deferred
    ? new Promise<void>((resolve, reject) => {
        release = resolve;
        refuse = reject;
      })
    : Promise.resolve();
  const source: SandboxSource = {
    kind: "artifact",
    artifactId,
    treePath: "",
    entryPath: path,
    manifest: {
      files: {
        [path]: {
          sha256,
          byteLength: bytes.length,
          mediaType: "text/html",
        },
      },
    },
    readSpan: async (_sha, offset, length, signal) => {
      signal.throwIfAborted();
      readStarted = true;
      await gate;
      signal.throwIfAborted();
      return {
        bytes: bytes.slice(offset, offset + length),
        totalBytes: bytes.length,
        mediaType: "text/html",
      };
    },
    resolveOutsideReference: () => null,
  };
  return {
    source,
    started: () => readStarted,
    resolve: () => release?.(),
    fail: () => refuse?.(new Error("The file could not be read.")),
  };
}

function anchorPosition(
  artifactId: string,
  threadId: string,
): number | undefined {
  const mapByKey = useAnchorPositionsStore.getState().mapByKey;
  const key = `${EPIC_ID}::${artifactId}`;
  return Object.hasOwn(mapByKey, key)
    ? mapByKey[key].positions.get(threadId)
    : undefined;
}

function isUnread(artifactId: string, threadId: string): boolean {
  const mapByKey = useAnchorPositionsStore.getState().mapByKey;
  const key = `${EPIC_ID}::${artifactId}`;
  return (
    Object.hasOwn(mapByKey, key) && mapByKey[key].unread?.has(threadId) === true
  );
}

describe("<CanvasCommentIndex /> anchor positions across board reloads", () => {
  /** A surface over one board whose first read is held. */
  function renderHeldBoard() {
    mocks.threads = [boardThread];
    const html = `<main><p data-tid="hero">A</p></main>`;
    const board = boardSource({
      artifactId: ARTIFACT_ID,
      path: BOARD,
      html,
      sha256: "1".repeat(64),
      deferred: true,
    });
    registry.setView(
      viewOf(() => true, false, {
        order: [BOARD],
        sourceForBoard: (path) => (path === BOARD ? board.source : null),
      }),
    );
    const queryClient = createAppQueryClient();
    onTestFinished(() => queryClient.clear());
    render(
      <QueryClientProvider client={queryClient}>
        <CanvasCommentIndex
          scope={scope}
          registry={registry}
          draftOwner={draftOwner}
        />
      </QueryClientProvider>,
    );
    return { ...board, offset: html.indexOf('<p data-tid="hero">') };
  }

  it("reports a board's thread as unread while its first read is on the way, and not once it lands", async () => {
    const accounted: boolean[] = [];
    onTestFinished(
      useAnchorPositionsStore.subscribe(() => {
        accounted.push(
          isUnread(ARTIFACT_ID, THREAD_ID) ||
            anchorPosition(ARTIFACT_ID, THREAD_ID) !== undefined,
        );
      }),
    );
    const board = renderHeldBoard();
    await waitFor(() => expect(board.started()).toBe(true));
    expect(isUnread(ARTIFACT_ID, THREAD_ID)).toBe(true);
    expect(anchorPosition(ARTIFACT_ID, THREAD_ID)).toBeUndefined();

    act(() => board.resolve());

    await waitFor(() =>
      expect(anchorPosition(ARTIFACT_ID, THREAD_ID)).toBe(board.offset),
    );
    expect(isUnread(ARTIFACT_ID, THREAD_ID)).toBe(false);
    expect(accounted).not.toContain(false);
  });

  it("stops reporting a board's thread as unread once its read fails", async () => {
    const board = renderHeldBoard();
    await waitFor(() => expect(board.started()).toBe(true));
    expect(isUnread(ARTIFACT_ID, THREAD_ID)).toBe(true);

    act(() => board.fail());

    await waitFor(() => expect(isUnread(ARTIFACT_ID, THREAD_ID)).toBe(false));
    expect(anchorPosition(ARTIFACT_ID, THREAD_ID)).toBeUndefined();
  });

  it.each([
    {
      ends: "lands",
      end: (read: DeferredBoardRead) => read.resolve(),
      moved: true,
    },
    {
      ends: "fails",
      end: (read: DeferredBoardRead) => read.fail(),
      moved: false,
    },
  ])(
    "keeps a board's anchor position, as unread, while its text is re-read, until that read $ends",
    async ({ end, moved }) => {
      mocks.threads = [boardThread];
      const queryClient = createAppQueryClient();
      const v1Html = `<main><p data-tid="hero">A</p></main>`;
      const v2Html = `<main><section>added</section><p data-tid="hero">A</p></main>`;
      const v1Offset = v1Html.indexOf('<p data-tid="hero">');
      const v2Offset = v2Html.indexOf('<p data-tid="hero">');
      const v1 = boardSource({
        artifactId: ARTIFACT_ID,
        path: BOARD,
        html: v1Html,
        sha256: "1".repeat(64),
        deferred: false,
      });
      const v2 = boardSource({
        artifactId: ARTIFACT_ID,
        path: BOARD,
        html: v2Html,
        sha256: "2".repeat(64),
        deferred: true,
      });
      registry.setView(
        viewOf(() => true, false, {
          order: [BOARD],
          sourceForBoard: (path) => (path === BOARD ? v1.source : null),
        }),
      );

      const observed: Array<number | undefined> = [];
      let unsubscribe: (() => void) | null = null;
      try {
        render(
          <QueryClientProvider client={queryClient}>
            <CanvasCommentIndex
              scope={scope}
              registry={registry}
              draftOwner={draftOwner}
            />
          </QueryClientProvider>,
        );
        await waitFor(() =>
          expect(anchorPosition(ARTIFACT_ID, THREAD_ID)).toBe(v1Offset),
        );

        unsubscribe = useAnchorPositionsStore.subscribe(() => {
          observed.push(anchorPosition(ARTIFACT_ID, THREAD_ID));
        });

        act(() =>
          registry.setView(
            viewOf(() => true, false, {
              order: [BOARD],
              sourceForBoard: (path) => (path === BOARD ? v2.source : null),
            }),
          ),
        );
        await waitFor(() => expect(v2.started()).toBe(true));

        expect(anchorPosition(ARTIFACT_ID, THREAD_ID)).toBe(v1Offset);
        expect(observed).not.toContain(undefined);
        expect(isUnread(ARTIFACT_ID, THREAD_ID)).toBe(true);

        act(() => end(v2));
        await waitFor(() =>
          expect(isUnread(ARTIFACT_ID, THREAD_ID)).toBe(false),
        );
        expect(anchorPosition(ARTIFACT_ID, THREAD_ID)).toBe(
          moved ? v2Offset : undefined,
        );
        expect(observed.includes(undefined)).toBe(!moved);
      } finally {
        unsubscribe?.();
        v2.resolve();
        queryClient.clear();
      }
    },
  );

  it("never borrows another board's cached text while a different board loads", async () => {
    const OTHER_BOARD = "boards/b.html";
    const OTHER_THREAD_ID = "thread-2";
    const otherThread: CommentThreadWire = {
      ...boardThread,
      threadId: OTHER_THREAD_ID,
      data: { ...boardThread.data, artboard: OTHER_BOARD },
    };
    mocks.threads = [boardThread, otherThread];
    const queryClient = createAppQueryClient();
    const htmlA = `<main><p data-tid="hero">A</p></main>`;
    const htmlB = `<main><header>B</header><p data-tid="hero">B</p></main>`;
    const boardA = boardSource({
      artifactId: ARTIFACT_ID,
      path: BOARD,
      html: htmlA,
      sha256: "a".repeat(64),
      deferred: false,
    });
    const boardB = boardSource({
      artifactId: ARTIFACT_ID,
      path: OTHER_BOARD,
      html: htmlB,
      sha256: "b".repeat(64),
      deferred: true,
    });
    registry.setView(
      viewOf(() => true, false, {
        order: [BOARD],
        sourceForBoard: (path) => (path === BOARD ? boardA.source : null),
      }),
    );

    try {
      render(
        <QueryClientProvider client={queryClient}>
          <CanvasCommentIndex
            scope={scope}
            registry={registry}
            draftOwner={draftOwner}
          />
        </QueryClientProvider>,
      );
      await waitFor(() =>
        expect(anchorPosition(ARTIFACT_ID, THREAD_ID)).toBe(
          htmlA.indexOf('<p data-tid="hero">'),
        ),
      );

      act(() =>
        registry.setView(
          viewOf(() => true, false, {
            order: [OTHER_BOARD],
            sourceForBoard: (path) =>
              path === OTHER_BOARD ? boardB.source : null,
          }),
        ),
      );
      await waitFor(() => expect(boardB.started()).toBe(true));

      expect(anchorPosition(ARTIFACT_ID, OTHER_THREAD_ID)).toBeUndefined();

      act(() => boardB.resolve());
      await waitFor(() =>
        expect(anchorPosition(ARTIFACT_ID, OTHER_THREAD_ID)).toBe(
          htmlB.indexOf('<p data-tid="hero">'),
        ),
      );
    } finally {
      boardB.resolve();
      queryClient.clear();
    }
  });

  it("never borrows a previous artifact's cached text for the same board path", async () => {
    const OTHER_ARTIFACT_ID = "canvas-2";
    mocks.threads = [boardThread];
    const queryClient = createAppQueryClient();
    const html1 = `<main><p data-tid="hero">One</p></main>`;
    const html2 = `<main><header>Two</header><p data-tid="hero">Two</p></main>`;
    const first = boardSource({
      artifactId: ARTIFACT_ID,
      path: BOARD,
      html: html1,
      sha256: "1".repeat(64),
      deferred: false,
    });
    const second = boardSource({
      artifactId: OTHER_ARTIFACT_ID,
      path: BOARD,
      html: html2,
      sha256: "2".repeat(64),
      deferred: true,
    });
    registry.setView(
      viewOf(() => true, false, {
        order: [BOARD],
        sourceForBoard: (path) => (path === BOARD ? first.source : null),
      }),
    );

    try {
      const rendered = render(
        <QueryClientProvider client={queryClient}>
          <CanvasCommentIndex
            scope={scope}
            registry={registry}
            draftOwner={draftOwner}
          />
        </QueryClientProvider>,
      );
      await waitFor(() =>
        expect(anchorPosition(ARTIFACT_ID, THREAD_ID)).toBe(
          html1.indexOf('<p data-tid="hero">'),
        ),
      );

      const otherRegistry = new CanvasFrameRegistry();
      otherRegistry.setView(
        viewOf(() => true, false, {
          order: [BOARD],
          sourceForBoard: (path) => (path === BOARD ? second.source : null),
        }),
      );
      rendered.rerender(
        <QueryClientProvider client={queryClient}>
          <CanvasCommentIndex
            scope={{ ...scope, artifactId: OTHER_ARTIFACT_ID }}
            registry={otherRegistry}
            draftOwner={draftOwner}
          />
        </QueryClientProvider>,
      );
      await waitFor(() => expect(second.started()).toBe(true));

      expect(anchorPosition(OTHER_ARTIFACT_ID, THREAD_ID)).toBeUndefined();

      act(() => second.resolve());
      await waitFor(() =>
        expect(anchorPosition(OTHER_ARTIFACT_ID, THREAD_ID)).toBe(
          html2.indexOf('<p data-tid="hero">'),
        ),
      );
    } finally {
      second.resolve();
      queryClient.clear();
    }
  });
});
