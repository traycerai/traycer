/**
 * What moving the camera costs, and which view the canvas keeps when something
 * else moves it. The real React Flow runs, and wheel events reach the editor's
 * own handlers. Only the sandboxed page inside a board is a stand-in.
 */
import {
  act,
  cleanup,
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
import type { NodeProps } from "@xyflow/react";
import type {
  SandboxFrameProps,
  SandboxSource,
} from "@/components/sandbox/sandbox-frame";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CanvasArtifactEditor } from "../canvas-artifact-editor";
import type { CanvasCommentView } from "../canvas-frame-registry";
import type { CanvasFlowNode } from "../canvas-node-context";
import { applyWheelStep } from "../canvas-wheel";
import { ARTIFACT_ID, storeFromFixture } from "./canvas-fixtures";

const drawn = vi.hoisted((): string[] => []);
/** Each board's page by the board's name, to play its part. */
const pages = vi.hoisted(() => new Map<string, SandboxFrameProps>());

vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: SandboxFrameProps) => {
    pages.set(props.title, props);
    return <iframe title={props.title} ref={props.ref} />;
  },
}));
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

const HOME = "boards/home.html";
const CHECKOUT = "boards/checkout.html";
const RECEIPT = "boards/receipt.html";
const BOARDS = [HOME, CHECKOUT, RECEIPT];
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
  readonly onCanvasView: Mock<(view: CanvasCommentView | null) => void>;
}

function mountEditor(): Mounted {
  const onCanvasView = vi.fn<(view: CanvasCommentView | null) => void>();
  const store = storeFromFixture({
    pages: [
      { id: "page-1", name: "Flow" },
      { id: "page-2", name: "Details" },
    ],
    boards: {
      ...Object.fromEntries(
        BOARDS.map((path, index) => [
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
    order: [...BOARDS, DETAILS],
  });
  render(
    <TooltipProvider>
      <CanvasArtifactEditor
        artifactId={ARTIFACT_ID}
        store={store}
        user={{ name: "Ada", color: "#112233" }}
        sourceForBoard={sourceForBoard}
        boardFiles={null}
        frameEvents={{
          onBridge: vi.fn(),
          onStatus: vi.fn(),
          onEditPointer: vi.fn(),
          onCanvasView,
        }}
        liveSlotBudget={BOARDS.length}
        boardByteLengths={null}
      />
    </TooltipProvider>,
  );
  // React Flow hands its instance over in a timer, and no wheel moves the
  // camera before that.
  act(() => {
    vi.advanceTimersByTime(1);
  });
  return { onCanvasView };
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

beforeEach(() => {
  vi.useFakeTimers();
  // A reveal waits for a canvas that has a size.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
});
afterEach(() => {
  cleanup();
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
    "draws no board, note or frame again for $move, and sets no new canvas view",
    ({ wheel, quietMs }) => {
      const { onCanvasView } = mountEditor();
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
  const revealSpot = (mounted: Mounted): void => {
    act(() => {
      viewOf(mounted).revealCanvasPin("page-2", {
        box: { x: 5000, y: 3000 },
        stacked: 0,
      });
    });
  };
  const revealBoard = (mounted: Mounted): void => {
    act(() => {
      viewOf(mounted).revealBoard(DETAILS);
    });
  };

  function moveWhileZooming(go: (mounted: Mounted) => void): void {
    const mounted = mountEditor();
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
    mountEditor();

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
    mountEditor();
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
