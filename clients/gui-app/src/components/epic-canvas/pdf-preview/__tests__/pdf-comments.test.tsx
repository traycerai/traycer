import { useRef } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  clearCommentEditorRegistryForTests,
  requestCommentThreadAnchorReveal,
} from "@/lib/comments/comment-editor-registry";
import {
  personChoosesTile,
  putTileInFront,
  registerShownSurface,
  showTiles,
} from "@/lib/comments/__tests__/comment-tile-test-support";
import {
  EMPTY_ANCHOR_POSITION_MAP,
  useArtifactAnchorPositions,
} from "@/stores/comments/anchor-positions-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import {
  activateTile,
  leaveEveryTile,
} from "@/stores/tile-find/test-support/activate-tile";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { toast } from "sonner";
import { openCommentThread } from "@/lib/comments/open-comment-thread";
import { PdfComments } from "../pdf-comments";

vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
const feed = vi.hoisted(() => ({
  threads: [] as {
    threadId: string;
    resolved: boolean;
    data:
      | {
          anchorKind: "element";
          artboard: string;
          elementId: string;
          label: string;
        }
      | { quotedText: string };
  }[],
}));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => feed.threads,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
// The box's own behavior is another test's subject. What it is told is part of
// the page commented on is this one's.
const popover = vi.hoisted(() => ({
  isOnPage: null as ((target: Element) => boolean) | null,
}));
vi.mock("@/components/comments/anchored-draft-popover", () => ({
  AnchoredDraftPopover: (props: {
    readonly isOnPage: (target: Element) => boolean;
  }) => {
    popover.isOnPage = props.isOnPage;
    return null;
  },
}));

const scope = {
  epicId: "pdf-epic",
  artifactId: "pdf",
  tileId: "pdf-tile",
  viewTabId: "pdf-tab",
  sha256: "a".repeat(64),
};

interface SurfaceProps {
  readonly tileId: string;
  /** Whether the viewer has drawn the pages; the PDF's page count can precede it. */
  readonly ready: boolean;
  readonly pageCount: number;
}

function Surface(props: SurfaceProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <PdfComments
        scope={{ ...scope, tileId: props.tileId }}
        containerRef={containerRef}
        ready={props.ready}
        rotation={0}
        pageCount={props.pageCount}
      />
      <div ref={containerRef} data-testid="pdf-test-viewer">
        {props.ready ? (
          <div
            className="page"
            data-page-number="1"
            data-testid="pdf-test-page"
          >
            <div className="textLayer">
              <span>Revenue forecast</span>
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}

/** A thread opened from the list, for the first PDF tile to show. */
function openThreadPlace(threadId: string): void {
  act(() => {
    useCommentThreadsStore.getState().setActiveThread(scope.epicId, threadId);
    requestCommentThreadAnchorReveal(
      { ...scope, tileInstanceId: scope.tileId },
      threadId,
    );
  });
}

/** One tile's PDF with its comments on, and the page its pins are drawn on. */
function openCommentsIn(tileId: string): HTMLElement {
  const view = within(
    render(<Surface tileId={tileId} ready pageCount={1} />).container,
  );
  const page = view.getByTestId("pdf-test-page");
  page.getBoundingClientRect = () => new DOMRect(10, 20, 200, 300);
  Object.defineProperties(page, {
    clientWidth: { value: 200 },
    clientHeight: { value: 300 },
  });
  fireEvent.click(view.getByRole("button", { name: /^Comments/ }));
  return page;
}

function openComments(): HTMLElement {
  putTileInFront(scope.viewTabId, scope.tileId);
  return openCommentsIn(scope.tileId);
}

afterEach(() => {
  cleanup();
  feed.threads = [];
  useCommentThreadsStore.getState().setActiveThread(scope.epicId, null);
  document.getSelection()?.removeAllRanges();
  useAnchoredDraftStore.getState().clearDrafts();
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  leaveEveryTile();
  clearCommentEditorRegistryForTests();
});

it("uses the selected text and page coordinates for the comment draft", () => {
  openComments();
  const range = document.createRange();
  range.selectNodeContents(screen.getByText("Revenue forecast"));
  range.getBoundingClientRect = () => new DOMRect(30, 50, 100, 30);
  act(() => {
    document.getSelection()?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Comment on selected text" }),
  );
  expect(useAnchoredDraftStore.getState().byEpicId[scope.epicId]).toMatchObject(
    {
      artifactType: "file",
      quotedText: "Revenue forecast",
      anchor: {
        artboard: "Page 1",
        elementId: scope.sha256 + ":pdf:1000:1000:6000:2000",
      },
    },
  );
});

it("tells the comment box that the PDF's pages are the page, and its comment controls are not", () => {
  const page = openComments();
  const range = document.createRange();
  range.selectNodeContents(screen.getByText("Revenue forecast"));
  range.getBoundingClientRect = () => new DOMRect(30, 50, 100, 30);
  act(() => {
    document.getSelection()?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Comment on selected text" }),
  );

  expect([
    popover.isOnPage?.(within(page).getByText("Revenue forecast")),
    popover.isOnPage?.(screen.getByRole("button", { name: /^Comments/ })),
  ]).toEqual([true, false]);
});

function pointer(
  target: HTMLElement,
  type: string,
  clientX: number,
  clientY: number,
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    clientX,
    clientY,
    button: 0,
  });
  Object.defineProperties(event, {
    isPrimary: { value: true },
    pointerId: { value: 1 },
  });
  fireEvent(target, event);
}

it.each([0, 15])(
  "opens a region draft after scrolling %ipx during a drag",
  (scroll) => {
    const page = openComments();
    const container = page.parentElement;
    if (container === null) throw new Error("Missing viewer container");
    container.setPointerCapture = vi.fn();
    container.hasPointerCapture = () => true;
    container.releasePointerCapture = vi.fn();
    fireEvent.click(
      screen.getByRole("button", { name: "Draw a comment area" }),
    );
    pointer(page, "pointerdown", 30, 50);
    page.getBoundingClientRect = () => new DOMRect(10, 20 - scroll, 200, 300);
    pointer(container, "pointerup", 130, 80 - scroll);
    expect(
      useAnchoredDraftStore.getState().byEpicId[scope.epicId],
    ).toMatchObject({
      quotedText: "",
      anchor: {
        artboard: "Page 1",
        elementId: scope.sha256 + ":pdf:1000:1000:6000:2000",
      },
    });
  },
);

const savedThread = {
  threadId: "saved",
  resolved: false,
  data: {
    anchorKind: "element" as const,
    artboard: "Page 1",
    elementId: scope.sha256 + ":pdf:1000:1000:6000:2000",
    label: "Page 1 · Forecast",
  },
};

const readerThread = {
  threadId: "from-a-reader",
  resolved: false,
  data: { quotedText: "" },
};

it.each([
  {
    what: "an open thread with no place on the file",
    threads: [savedThread, readerThread],
    shown: true,
  },
  {
    what: "only threads placed on it",
    threads: [savedThread],
    shown: false,
  },
  {
    what: "its one unplaced thread resolved",
    threads: [savedThread, { ...readerThread, resolved: true }],
    shown: false,
  },
])(
  "opens the Comments panel when Comments is pressed with $what: $shown",
  ({ threads, shown }) => {
    feed.threads = threads;

    openComments();

    expect(
      useLeftPanelStore.getState().commentsActiveByTabId[scope.viewTabId] ??
        false,
    ).toBe(shown);
  },
);

it("opens a saved pin and reveals it from the sidebar only on its revision", () => {
  feed.threads = [
    savedThread,
    {
      threadId: "earlier",
      resolved: false,
      data: {
        anchorKind: "element",
        artboard: "Page 1",
        elementId: "b".repeat(64) + ":pdf:1000:1000:6000:2000",
        label: "Page 1 · Earlier revision",
      },
    },
  ];
  const page = openComments();
  const container = page.parentElement;
  if (container === null) throw new Error("Missing viewer container");
  const scroll = vi.fn();
  container.scrollBy = scroll;
  fireEvent.click(
    screen.getByRole("button", { name: "Show comment on Page 1 · Forecast" }),
  );
  expect(useCommentThreadsStore.getState().activeByEpicId[scope.epicId]).toBe(
    "saved",
  );
  scroll.mockClear();
  openThreadPlace("earlier");
  expect(scroll).not.toHaveBeenCalled();
  openThreadPlace("saved");
  expect(scroll).toHaveBeenCalledWith({ top: 65, left: 80 });
});

it.each(["pdf-tile", "pdf-tile-second"])(
  "scrolls only the pane a pin was pressed in, of two that show the PDF: %s",
  (pressed) => {
    feed.threads = [savedThread];
    const panes = ["pdf-tile", "pdf-tile-second"].map((tileId) => {
      const page = openCommentsIn(tileId);
      const container = page.parentElement;
      if (container === null) throw new Error("Missing viewer container");
      const scroll = vi.fn();
      container.scrollBy = scroll;
      return { tileId, page, scroll };
    });
    // The first stays in front, as on a phone that shows two tiles.
    showTiles(scope.viewTabId, ["pdf-tile", "pdf-tile-second"], "pdf-tile");
    act(() => activateTile(pressed, scope.artifactId));

    for (const { tileId, page } of panes)
      if (tileId === pressed)
        fireEvent.click(
          within(page).getByRole("button", {
            name: "Show comment on Page 1 · Forecast",
          }),
        );

    expect(panes.map(({ scroll }) => scroll.mock.calls.length > 0)).toEqual(
      panes.map(({ tileId }) => tileId === pressed),
    );
  },
);

it.each([
  { holds: "another artifact", artifactInA: "another-artifact" },
  { holds: "the same artifact", artifactInA: scope.artifactId },
])(
  "shows a pressed pin's place in its own tile, with $holds in the tile in front",
  ({ artifactInA }) => {
    feed.threads = [savedThread];
    showTiles(scope.viewTabId, ["A", "B"], "A");
    const inA = vi.fn(() => true);
    registerShownSurface(
      { epicId: scope.epicId, artifactId: artifactInA, tileInstanceId: "A" },
      inA,
    );
    const page = openCommentsIn("B");
    const container = page.parentElement;
    if (container === null) throw new Error("Missing viewer container");
    const scroll = vi.fn();
    container.scrollBy = scroll;

    fireEvent.click(
      within(page).getByRole("button", {
        name: "Show comment on Page 1 · Forecast",
      }),
    );

    expect(scroll).toHaveBeenCalledWith({ top: 65, left: 80 });
    expect(inA).not.toHaveBeenCalled();
  },
);

/** What a PDF opened on a comment gets, one thing after another. */
type Arrival = "page count" | "pages" | "threads" | "request";

it.each<{ readonly order: readonly Arrival[] }>([
  { order: ["threads", "request", "page count", "pages"] },
  { order: ["request", "page count", "pages", "threads"] },
  { order: ["page count", "pages", "threads", "request"] },
])(
  "scrolls to the requested comment once when a PDF gets, in turn, $order",
  ({ order }) => {
    let ready = false;
    let pageCount = 0;
    const surface = () => (
      <Surface tileId={scope.tileId} ready={ready} pageCount={pageCount} />
    );
    useCommentThreadsStore
      .getState()
      .setActiveThread(scope.epicId, savedThread.threadId);
    putTileInFront(scope.viewTabId, scope.tileId);
    const view = render(surface());
    const scroll = vi.fn();
    screen.getByTestId("pdf-test-viewer").scrollBy = scroll;

    for (const arrival of order) {
      act(() => {
        if (arrival === "request") {
          requestCommentThreadAnchorReveal(
            { ...scope, tileInstanceId: scope.tileId },
            savedThread.threadId,
          );
          return;
        }
        if (arrival === "page count") pageCount = 1;
        if (arrival === "pages") ready = true;
        if (arrival === "threads") feed.threads = [savedThread];
        view.rerender(surface());
      });
    }

    expect(scroll).toHaveBeenCalledTimes(1);
  },
);

it.each([
  { what: "stays in the first", goesToSecond: false, scrolls: [1, 0] },
  { what: "goes to the second", goesToSecond: true, scrolls: [0, 0] },
])(
  "leaves a thread's place to the named tile while its pages load, and the person $what",
  ({ goesToSecond, scrolls }) => {
    feed.threads = [savedThread];
    const tiles = ["pdf-tile", "pdf-tile-second"];
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(scope.viewTabId, scope.epicId, "Task");
    showTiles(scope.viewTabId, tiles, tiles[0]);
    const views = tiles.map((tileId, index) => {
      const view = render(
        <Surface tileId={tileId} ready={index === 1} pageCount={index} />,
      );
      const scroll = vi.fn();
      within(view.container).getByTestId("pdf-test-viewer").scrollBy = scroll;
      return { view, scroll };
    });
    openThreadPlace(savedThread.threadId);

    if (goesToSecond)
      act(() => personChoosesTile(scope.epicId, scope.viewTabId, tiles[1]));
    views[0].view.rerender(<Surface tileId={tiles[0]} ready pageCount={1} />);

    expect(views.map(({ scroll }) => scroll.mock.calls.length)).toEqual(
      scrolls,
    );
  },
);

it("moves nothing and raises no toast for a deleted thread, and still brings the next opened thread into view", () => {
  feed.threads = [savedThread];
  putTileInFront(scope.viewTabId, scope.tileId);
  render(<Surface tileId={scope.tileId} ready pageCount={1} />);
  const scroll = vi.fn();
  screen.getByTestId("pdf-test-viewer").scrollBy = scroll;
  const toasts = toast.getHistory().length;
  const open = (threadId: string): void => {
    act(() =>
      openCommentThread(
        { ...scope, tileInstanceId: scope.tileId, usesModal: false },
        threadId,
      ),
    );
  };

  open("deleted-thread");

  expect(scroll).not.toHaveBeenCalled();
  expect(
    screen
      .getByRole("button", { name: /^Comments/ })
      .getAttribute("aria-pressed"),
  ).toBe("false");
  expect(toast.getHistory()).toHaveLength(toasts);

  open(savedThread.threadId);

  expect(scroll).toHaveBeenCalledOnce();
});

it("says nothing of where threads are until the pages are drawn", () => {
  feed.threads = [savedThread];
  const positions = renderHook(() =>
    useArtifactAnchorPositions(scope.epicId, scope.artifactId),
  );
  const view = render(
    <Surface tileId={scope.tileId} ready={false} pageCount={1} />,
  );
  expect(positions.result.current).toBe(EMPTY_ANCHOR_POSITION_MAP);

  view.rerender(<Surface tileId={scope.tileId} ready pageCount={1} />);

  expect([...positions.result.current.positions.keys()]).toEqual([
    savedThread.threadId,
  ]);
});
