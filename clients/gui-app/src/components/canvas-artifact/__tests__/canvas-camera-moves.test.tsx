/**
 * What moving the camera costs, and which view the canvas keeps when something
 * else moves it. The real React Flow runs, and wheel events reach the editor's
 * own handlers. The sandboxed page inside a board is a stand-in, and comments
 * are left out.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { NodeProps, ReactFlowProps } from "@xyflow/react";
import type {
  SandboxFrameProps,
  SandboxSource,
} from "@/components/sandbox/sandbox-frame";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CanvasArtifactEditor } from "../canvas-artifact-editor";
import type { CanvasFrameEvents } from "../canvas-frame";
import type { CanvasCommentView } from "../canvas-frame-registry";
import type { CanvasFlowNode } from "../canvas-node-context";
import { CanvasSelectionProvider } from "../canvas-selection-provider";
import { CanvasFrameEventsContext } from "../canvas-surface-context";
import { applyWheelStep } from "../canvas-wheel";
import {
  disposeBridges,
  realBridge,
  useReportedSource,
} from "./canvas-edit-test-support";
import {
  ARTIFACT_ID,
  storeFromFixture,
  type FixtureCanvasStore,
} from "./canvas-fixtures";

const drawn = vi.hoisted((): string[] => []);
/** Each board's page by the board's name, to play its part. */
const pages = vi.hoisted(() => new Map<string, SandboxFrameProps>());

vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: SandboxFrameProps) => {
    pages.set(props.title, props);
    useReportedSource(props);
    return <iframe title={props.title} ref={props.ref} />;
  },
}));
vi.mock("../use-artboard-edit", async () =>
  (await import("./canvas-edit-test-support")).artboardEditModule(),
);
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => false,
}));
vi.mock("../canvas-comments", () => ({
  CanvasCommentAction: () => null,
  CanvasCommentIndex: () => null,
  CanvasCommentPins: () => null,
  CanvasCommentPointPins: () => null,
}));
// React Flow draws whatever follows the edges again for a new list of them.
vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  const { memo } = await import("react");
  const EdgeReader = memo(function EdgeReader(): null {
    actual.useEdgesStore((state) => state.edges);
    drawn.push("edges");
    return null;
  });
  return {
    ...actual,
    ReactFlow: ({ children, ...props }: ReactFlowProps<CanvasFlowNode>) => (
      <actual.ReactFlow {...props}>
        {children}
        <EdgeReader />
      </actual.ReactFlow>
    ),
  };
});
// Counted inside the components: a Profiler does not report a draw that only a
// context caused, and a changed context draws every node at once. Not memo
// components, so a draw of React Flow's own wrapper around a node counts too.
vi.mock("../canvas-nodes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../canvas-nodes")>();
  const drawBoard = actual.CanvasBoardNode.type;
  const drawNote = actual.CanvasNoteNode.type;
  return {
    ...actual,
    CanvasBoardNode: (props: NodeProps<CanvasFlowNode>) => {
      drawn.push(props.id);
      return drawBoard(props);
    },
    CanvasNoteNode: (props: NodeProps<CanvasFlowNode>) => {
      drawn.push(props.id);
      return drawNote(props);
    },
  };
});
vi.mock("../canvas-frame", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../canvas-frame")>();
  const drawFrame = actual.CanvasBoardFrame;
  return {
    ...actual,
    CanvasBoardFrame: (props: Parameters<typeof drawFrame>[0]) => {
      drawn.push(`frame:${props.path}`);
      return drawFrame(props);
    },
  };
});
vi.mock("../canvas-editing-overlay", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../canvas-editing-overlay")>();
  const drawOverlay = actual.CanvasEditingOverlay;
  return {
    ...actual,
    CanvasEditingOverlay: (props: Parameters<typeof drawOverlay>[0]) => {
      drawn.push(`editing:${props.boardPath}`);
      return drawOverlay(props);
    },
  };
});
vi.mock("../canvas-selection-overlay", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../canvas-selection-overlay")>();
  const drawOverlay = actual.CanvasSelectionOverlay;
  return {
    ...actual,
    CanvasSelectionOverlay: (props: Parameters<typeof drawOverlay>[0]) => {
      drawn.push(`selection:${props.boardPath}`);
      return drawOverlay(props);
    },
  };
});

const HOME = "boards/home.html";
const CHECKOUT = "boards/checkout.html";
const RECEIPT = "boards/receipt.html";
const BOARDS = [HOME, CHECKOUT, RECEIPT];
const REFUND = "boards/refund.html";
const HELP = "boards/help.html";
const DETAILS = "boards/details.html";

const readSpan = vi.fn();
function sourceForBoard(entryPath: string): SandboxSource {
  return {
    kind: "artifact",
    canvas: true,
    artifactId: ARTIFACT_ID,
    treePath: "",
    entryPath,
    manifest: { files: {} },
    readSpan,
    resolveOutsideReference: () => null,
  };
}

interface Mounted {
  readonly store: FixtureCanvasStore;
  readonly onCanvasView: Mock<(view: CanvasCommentView | null) => void>;
}

function mountEditor({
  boards,
  liveSlotBudget,
}: {
  readonly boards: readonly string[];
  readonly liveSlotBudget: number;
}): Mounted {
  const onCanvasView = vi.fn<(view: CanvasCommentView | null) => void>();
  const store = storeFromFixture({
    pages: [
      { id: "page-1", name: "Flow" },
      { id: "page-2", name: "Details" },
    ],
    boards: {
      ...Object.fromEntries(
        boards.map((path, index) => [
          path,
          { x: index * 700, y: 0, w: 640, h: 480 },
        ]),
      ),
      [DETAILS]: { x: 5000, y: 3000, w: 640, h: 480, page: "page-2" },
    },
    notes: {
      first: { type: "sticky", x: 0, y: 600, text: "start here" },
      second: { type: "sticky", x: 300, y: 600, text: "then here" },
    },
    order: [...boards, DETAILS],
  });
  const frameEvents: CanvasFrameEvents = {
    onBridge: vi.fn(),
    onStatus: vi.fn(),
    onEditPointer: vi.fn(),
    onCanvasView,
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <CanvasFrameEventsContext value={frameEvents}>
          <CanvasSelectionProvider
            draftOwner="camera-tile"
            epicId="epic-1"
            artifactId={ARTIFACT_ID}
            artifactTitle="Camera"
            artifactType="canvas"
            hostId="host-1"
            viewTabId="tab-1"
          >
            <CanvasFrameEventsContext.Consumer>
              {(events) => (
                <CanvasArtifactEditor
                  artifactId={ARTIFACT_ID}
                  store={store}
                  user={{ name: "Ada", color: "#112233" }}
                  sourceForBoard={sourceForBoard}
                  boardFiles={null}
                  frameEvents={events}
                  liveSlotBudget={liveSlotBudget}
                  boardByteLengths={null}
                />
              )}
            </CanvasFrameEventsContext.Consumer>
          </CanvasSelectionProvider>
        </CanvasFrameEventsContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  // React Flow hands its instance over in a timer, and no wheel moves the
  // camera before that.
  act(() => {
    vi.advanceTimersByTime(1);
  });
  return { store, onCanvasView };
}

function element(selector: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(selector);
  if (found === null) throw new Error(`no ${selector} on the canvas`);
  return found;
}
/** The camera React Flow has drawn. */
function drawnCamera(): string {
  return element(".react-flow__viewport").style.transform;
}
function nextFrame(): void {
  act(() => {
    vi.advanceTimersToNextFrame();
  });
}

/** The view the editor last handed out, as the comments layer holds it. */
function viewOf({ onCanvasView }: Mounted): CanvasCommentView {
  const view = onCanvasView.mock.lastCall?.[0] ?? null;
  if (view === null) throw new Error("the editor handed out no view");
  return view;
}
function press(name: string): void {
  fireEvent.click(screen.getByRole("button", { name }));
}
/** Pans by `deltaX` and lets the gesture settle, which picks the live boards. */
function panAndSettle(deltaX: number): void {
  fireEvent.wheel(element(".react-flow__pane"), { deltaX, deltaY: 0 });
  nextFrame();
  act(() => {
    vi.advanceTimersByTime(200);
  });
}
/** The page of the board called `name` arrives and is ready. */
function load(name: string): void {
  const page = pages.get(name);
  if (page === undefined) throw new Error(`${name} has no page`);
  act(() => page.onBridge?.(realBridge()));
  act(() => page.onStatus("ready"));
}
/** Every part of a canvas that has been drawn since `drawn` was emptied. */
function partsDrawn(): string[] {
  return [...new Set(drawn)].sort();
}
/** The parts of one board over its frame, which follow its page. */
function overlaysOf(path: string): string[] {
  return [`editing:${path}`, `selection:${path}`];
}

beforeEach(() => {
  vi.useFakeTimers();
  // A reveal waits for a canvas that has a size.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
});
afterEach(() => {
  cleanup();
  disposeBridges();
  pages.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("moving the camera over a canvas of boards and notes", () => {
  it.each([
    { move: "a pan", wheel: { deltaX: 30, deltaY: 20 }, quietMs: 0 },
    // A zoom is handed to React Flow once it has been quiet this long.
    {
      move: "a zoom",
      wheel: { deltaY: -40, ctrlKey: true, clientX: 200, clientY: 100 },
      quietMs: 120,
    },
  ])(
    "draws no board, note, frame or edge again for $move, and sets no new canvas view",
    ({ wheel, quietMs }) => {
      const { onCanvasView } = mountEditor({
        boards: BOARDS,
        liveSlotBudget: BOARDS.length,
      });
      expect(pages.size).toBe(BOARDS.length);
      drawn.length = 0;
      onCanvasView.mockClear();

      const cameras = new Set([drawnCamera()]);
      for (let step = 0; step < 3; step += 1) {
        fireEvent.wheel(element(".react-flow__pane"), wheel);
        nextFrame();
        act(() => {
          vi.advanceTimersByTime(quietMs);
        });
        cameras.add(drawnCamera());
      }
      // The gesture settles, and the same boards are live as before it.
      act(() => {
        vi.advanceTimersByTime(200);
      });

      expect(cameras.size).toBe(4);
      expect(drawn).toEqual([]);
      expect(onCanvasView).not.toHaveBeenCalled();
    },
  );
});

describe("a change in which boards are live", () => {
  it("draws only the boards that came or went when a pan settles", () => {
    mountEditor({ boards: BOARDS, liveSlotBudget: 2 });
    expect([...pages.keys()].sort()).toEqual(["checkout", "home"]);
    drawn.length = 0;

    panAndSettle(300);

    expect([...pages.keys()].sort()).toEqual(["checkout", "home", "receipt"]);
    expect(partsDrawn()).toEqual(
      [
        `board:${HOME}`,
        `board:${RECEIPT}`,
        `frame:${RECEIPT}`,
        ...overlaysOf(HOME),
        ...overlaysOf(RECEIPT),
      ].sort(),
    );
  });

  it("draws only the board that loaded and the one that takes its turn", () => {
    // Three boards load at a time, so the fourth waits for one to be ready.
    mountEditor({ boards: [...BOARDS, REFUND, HELP], liveSlotBudget: 4 });
    expect([...pages.keys()].sort()).toEqual(["checkout", "home", "receipt"]);
    drawn.length = 0;

    load("home");

    expect(partsDrawn()).toEqual(
      [
        `board:${REFUND}`,
        `frame:${REFUND}`,
        ...overlaysOf(HOME),
        ...overlaysOf(REFUND),
      ].sort(),
    );
    drawn.length = 0;

    load("checkout");

    expect(partsDrawn()).toEqual(overlaysOf(CHECKOUT).sort());
  });
});

describe("a change to one item", () => {
  it("moves a board along with someone else's drag, and draws no other", () => {
    const { store } = mountEditor({
      boards: BOARDS,
      liveSlotBudget: BOARDS.length,
    });
    const dragTo = (x: number, y: number): void =>
      act(() =>
        store.peer.last.drag({
          page: "page-1",
          user: { name: "Grace", color: "#445566" },
          items: [{ kind: "board", id: HOME, x, y }],
        }),
      );
    const home = element(`.react-flow__node[data-id="board:${HOME}"]`);
    drawn.length = 0;

    dragTo(40, 20);
    expect(home.style.transform).toBe("translate(40px,20px)");

    dragTo(90, 70);
    expect(home.style.transform).toBe("translate(90px,70px)");
    expect(partsDrawn()).toEqual(
      [`board:${HOME}`, `frame:${HOME}`, ...overlaysOf(HOME)].sort(),
    );
  });

  it("draws no board when someone else changes a note", () => {
    const { store } = mountEditor({
      boards: BOARDS,
      liveSlotBudget: BOARDS.length,
    });
    drawn.length = 0;

    act(() =>
      store.changeElsewhere((layout) => {
        // Every snapshot is read off the wire, so none of its objects are the
        // ones before it.
        const sent = structuredClone(layout);
        const first = { ...sent.notes.first, text: "start over" };
        return { ...sent, notes: { ...sent.notes, first } };
      }),
    );

    expect(partsDrawn()).toEqual(["note:first"]);
  });

  it("puts the notes on top of each other in the order they are served in", () => {
    const { store } = mountEditor({
      boards: BOARDS,
      liveSlotBudget: BOARDS.length,
    });
    // One in front of another is the later one on the page.
    const shownNotes = (): (string | undefined)[] =>
      [
        ...document.querySelectorAll<HTMLElement>(".react-flow__node-sticky"),
      ].map((note) => note.dataset.id);
    expect(shownNotes()).toEqual(["note:first", "note:second"]);

    act(() =>
      store.changeElsewhere((layout) => {
        const { first, second } = structuredClone(layout.notes);
        return { ...structuredClone(layout), notes: { second, first } };
      }),
    );

    expect(shownNotes()).toEqual(["note:second", "note:first"]);
  });

  it("moves a note along with someone else's drag, and draws no other", () => {
    const { store } = mountEditor({
      boards: BOARDS,
      liveSlotBudget: BOARDS.length,
    });
    const dragTo = (x: number, y: number): void =>
      act(() =>
        store.peer.last.drag({
          page: "page-1",
          user: { name: "Grace", color: "#445566" },
          items: [{ kind: "note", id: "first", x, y }],
        }),
      );
    const first = element('.react-flow__node[data-id="note:first"]');
    drawn.length = 0;

    dragTo(40, 620);
    expect(first.style.transform).toBe("translate(40px,620px)");

    dragTo(90, 670);
    expect(first.style.transform).toBe("translate(90px,670px)");
    expect(partsDrawn()).toEqual(["note:first"]);

    // A drag from the reader's own other window is shown too: of what is
    // theirs, only the pointer is left out.
    act(() =>
      store.peer.last.drag({
        page: "page-1",
        user: { name: "Ada", color: "#112233" },
        items: [{ kind: "note", id: "first", x: 120, y: 700 }],
      }),
    );
    expect(first.style.transform).toBe("translate(120px,700px)");
  });

  it("draws only the note that is picked", () => {
    mountEditor({ boards: BOARDS, liveSlotBudget: BOARDS.length });
    drawn.length = 0;

    fireEvent.click(element('.react-flow__node[data-id="note:first"]'));

    expect(partsDrawn()).toEqual(["note:first"]);
  });
});

describe("a move to another page in the middle of a zoom", () => {
  // The zoom is only on the layer: React Flow, and with it the editor's own
  // state, still has the view from before the gesture.
  const ZOOM = { deltaY: -100, ctrlKey: true, clientX: 200, clientY: 100 };
  const ON_SCREEN = applyWheelStep(
    { x: 60, y: 150, zoom: 0.6 },
    { kind: "zoom", delta: ZOOM.deltaY, point: { x: 200, y: 100 } },
    { x: 0, y: 0 },
  );

  const followLink = (): void => {
    press("Play home on canvas");
    act(() => pages.get("home")?.onRelativeLink?.("details.html"));
  };
  const choosePage = (): void => {
    press("Pages");
    press("Details");
  };
  const revealSpot = (mounted: Mounted): void => {
    act(() => {
      viewOf(mounted).revealCanvasPin(
        "page-2",
        {
          box: { x: 5000, y: 3000 },
          stacked: 0,
        },
        null,
      );
    });
  };
  const revealBoard = (mounted: Mounted): void => {
    act(() => {
      viewOf(mounted).revealBoard(DETAILS);
    });
  };

  function moveWhileZooming(go: (mounted: Mounted) => void): void {
    const mounted = mountEditor({
      boards: BOARDS,
      liveSlotBudget: BOARDS.length,
    });
    const before = drawnCamera();
    fireEvent.wheel(element(".react-flow__pane"), ZOOM);
    nextFrame();
    expect(drawnCamera()).toBe(before);
    go(mounted);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    press("Pages");
    expect(screen.getByRole("button", { name: "Details" }).ariaCurrent).toBe(
      "page",
    );
  }

  it.each([
    { by: "a link in the playing board", go: followLink },
    { by: "the page menu", go: choosePage },
    { by: "a revealed spot", go: revealSpot },
    { by: "a revealed board", go: revealBoard },
  ])("keeps the zoom on screen for the page left by $by", ({ go }) => {
    moveWhileZooming(go);

    press("Flow");

    expect(drawnCamera()).toBe(
      `translate(${ON_SCREEN.x}px,${ON_SCREEN.y}px) scale(${ON_SCREEN.zoom})`,
    );
  });

  it.each([
    { by: "a link in the playing board", go: followLink },
    { by: "a revealed spot", go: revealSpot },
    {
      by: "a spot revealed over a board in full view",
      go: (mounted: Mounted): void => {
        press("Play home fullscreen");
        revealSpot(mounted);
      },
    },
  ])("arrives at the zoom on screen by $by", ({ go }) => {
    moveWhileZooming(go);

    expect(drawnCamera()).toContain(`scale(${ON_SCREEN.zoom})`);
  });
});

describe("revealing a comment's spot on a canvas without pages", () => {
  it.each([
    { page: "", shown: true },
    { page: "page-1", shown: false },
  ])(
    'brings a spot of page "$page" to the middle: $shown',
    ({ page, shown }) => {
      const mounted = mountEditor({ boards: [HOME], liveSlotBudget: 1 });
      act(() =>
        mounted.store.changeElsewhere((layout) => ({ ...layout, pages: [] })),
      );
      const before = drawnCamera();

      act(() => {
        viewOf(mounted).revealCanvasPin(
          page,
          {
            box: { x: 5000, y: 3000 },
            stacked: 0,
          },
          null,
        );
      });
      act(() => {
        vi.advanceTimersByTime(1000);
      });

      // React Flow takes a stage it cannot measure to be 500 by 500.
      expect(drawnCamera()).toBe(
        shown ? "translate(-2750px,-1550px) scale(0.6)" : before,
      );
    },
  );
});

describe("dragging a box selection drawn over the playing board", () => {
  it("moves and saves the other board, and leaves the playing one in place", () => {
    const { store } = mountEditor({
      boards: [HOME, CHECKOUT],
      liveSlotBudget: 2,
    });
    const before = store.getLatestLayout().boards;
    press("Play home on canvas");

    const pane = element(".react-flow__pane");
    const mouse = { button: 0, isPrimary: true, pointerId: 1 };
    fireEvent.pointerDown(pane, { ...mouse, clientX: 50, clientY: 140 });
    fireEvent.pointerMove(pane, { ...mouse, clientX: 900, clientY: 460 });
    fireEvent.pointerUp(pane, { ...mouse, clientX: 900, clientY: 460 });

    const selection = element(".react-flow__nodesselection-rect");
    const inWindow = (event: Event): Event =>
      // The drag reads the event's window, and jsdom's constructor refuses one.
      Object.defineProperty(event, "view", { value: window });
    const grab = { clientX: 600, clientY: 300 };
    const start = { clientX: 630, clientY: 330 };
    const drop = { clientX: 660, clientY: 360 };
    fireEvent(selection, inWindow(createEvent.mouseDown(selection, grab)));
    // The first move only starts the drag.
    fireEvent(document, inWindow(createEvent.mouseMove(document, start)));
    fireEvent(document, inWindow(createEvent.mouseMove(document, drop)));
    fireEvent(document, inWindow(createEvent.mouseUp(document, drop)));
    // Until its timer runs, a finished drag swallows every click in the window.
    act(() => {
      vi.advanceTimersByTime(1);
    });

    // 30 px on the screen after the drag began, on a canvas drawn at 60%.
    const after = store.getLatestLayout().boards;
    expect(after[CHECKOUT]).toEqual({ ...before[CHECKOUT], x: 750, y: 50 });
    expect(after[HOME]).toEqual(before[HOME]);
  });
});

describe("going to a board on the same page", () => {
  it.each([
    {
      by: "a link in the playing board",
      go: (): void => {
        press("Play home on canvas");
        act(() => pages.get("home")?.onRelativeLink?.("checkout.html"));
      },
    },
    {
      by: "the reading order",
      go: (): void => {
        press("Pages");
        fireEvent.click(screen.getByRole("button", { name: /^2\s*checkout$/ }));
      },
    },
  ])("centres it by $by", ({ go }) => {
    mountEditor({ boards: BOARDS, liveSlotBudget: BOARDS.length });

    go();
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    // Checkout's middle, (1020, 240) at zoom 0.6, in the middle of the
    // 500 x 500 React Flow takes a pane to be when nothing is laid out.
    expect(drawnCamera()).toBe("translate(-362px,106px) scale(0.6)");
  });
});

describe("resizing the pane", () => {
  it("draws no board, note or frame again", () => {
    const resized = new Map<Element, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly report: () => void) {}
        observe(target: Element): void {
          resized.set(target, this.report);
        }
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    mountEditor({ boards: BOARDS, liveSlotBudget: BOARDS.length });
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(1100);
    drawn.length = 0;

    // The editor watches a box around React Flow's.
    const canvas = element(".react-flow");
    act(() => {
      for (const [target, report] of resized)
        if (target !== canvas && target.contains(canvas)) report();
    });

    expect(width).toHaveBeenCalled();
    expect(drawn).toEqual([]);
  });
});
