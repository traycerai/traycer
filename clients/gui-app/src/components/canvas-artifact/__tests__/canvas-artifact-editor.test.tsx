import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { useEffect, type ComponentType, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { NodeChange, NodeProps, Rect } from "@xyflow/react";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import type { CanvasBoardFrame } from "@traycer/protocol/persistence/epic/canvas-layout";
import { TooltipProvider } from "@/components/ui/tooltip";
import { expectFocusRingInset } from "@/components/ui/__tests__/dialog-scroll-layout-assertions";
import { CanvasArtifactEditor } from "../canvas-artifact-editor";
import { useCanvasSelectionStore } from "../canvas-selection-store";
import { CANVAS_STRETCHED_ATTRIBUTE } from "../canvas-wheel";
import type { CanvasFrameEvents } from "../canvas-frame";
import type { CanvasCommentView } from "../canvas-frame-registry";
import type { CanvasFlowNode } from "../canvas-node-context";
import {
  ARTIFACT_ID,
  snapshotFromFixture,
  storeFromFixture,
  type CanvasFixtureFile,
  type FixtureCanvasStore,
} from "./canvas-fixtures";

type DragStop = (
  event: MouseEvent,
  node: CanvasFlowNode,
  nodes: CanvasFlowNode[],
) => void;

interface ResizeFrame {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
type ResizeEnd = (event: MouseEvent, frame: ResizeFrame) => void;

type FlowViewport = {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
};
type MoveHandler = (
  event: MouseEvent | TouchEvent | null,
  viewport: FlowViewport,
) => void;

interface MockFlowProps {
  readonly nodes: CanvasFlowNode[];
  readonly nodeTypes: Readonly<
    Record<string, ComponentType<NodeProps<CanvasFlowNode>>>
  >;
  readonly onNodeDragStop: DragStop;
  readonly onNodesChange: (changes: NodeChange<CanvasFlowNode>[]) => void;
  readonly onNodeClick: (event: MouseEvent, node: CanvasFlowNode) => void;
  readonly onPaneClick: (event: MouseEvent) => void;
  readonly noPanClassName?: string;
  readonly viewport: FlowViewport;
  readonly onInit: (flow: FakeFlowInstance) => void;
  readonly onMove?: MoveHandler;
  readonly onMoveStart?: MoveHandler;
  readonly onMoveEnd?: MoveHandler;
  readonly children: ReactNode;
}

// The instance methods the editor calls on xyflow's handle. The pane reports
// one on mount; the zoom menu stays disabled until it does.
interface FakeFlowInstance {
  readonly screenToFlowPosition: (point: { x: number; y: number }) => {
    x: number;
    y: number;
  };
  readonly zoomTo: (zoom: number) => void;
  readonly setCenter: (x: number, y: number, options: object) => void;
  readonly getNodesBounds: (ids: string[]) => Rect;
  readonly setViewport: (viewport: FlowViewport) => Promise<boolean>;
}

// xyflow measures a real layout and owns pointer dragging and resizing,
// neither of which jsdom has. The mock keeps what the editor is responsible
// for: it renders the nodes the editor produced through the editor's own node
// renderers, and it hands the test the callbacks xyflow would call: the node
// changes it streams while a gesture is in flight, the drag-stop, each node's
// resize-end (the resizer learns its node from context, as the real one
// does), and the move lifecycle. `setViewport` mirrors xyflow's own
// behavior for a programmatic set: it fires `onMove` then `onMoveEnd`
// synchronously with the new viewport, which is what lets the editor's own
// "programmatic wheel moves fire end on every frame" comment hold in a test.
// React Flow reports the viewport the editor last rendered, unless a test
// pins `reportedViewport` to play a React Flow that has yet to catch up.
interface FlowCapture {
  nodes: CanvasFlowNode[];
  dragStop: DragStop | null;
  onNodesChange: MockFlowProps["onNodesChange"] | null;
  onNodeClick: MockFlowProps["onNodeClick"] | null;
  onPaneClick: MockFlowProps["onPaneClick"] | null;
  noPanClassName: string | undefined;
  viewport: FlowViewport | null;
  resizeEnds: Map<string, ResizeEnd>;
  zoomTo: Mock<(zoom: number) => void>;
  setCenter: Mock<(x: number, y: number, options: object) => void>;
  getNodesBounds: Mock<(ids: string[]) => Rect>;
  setViewport: Mock<(viewport: FlowViewport) => void>;
  reportedViewport: FlowViewport | null;
  onMove: MoveHandler | null;
  onMoveStart: MoveHandler | null;
  onMoveEnd: MoveHandler | null;
}
const flow: FlowCapture = vi.hoisted(() => ({
  nodes: [],
  dragStop: null,
  onNodesChange: null,
  onNodeClick: null,
  onPaneClick: null,
  noPanClassName: undefined,
  viewport: null,
  resizeEnds: new Map<string, ResizeEnd>(),
  zoomTo: vi.fn<(zoom: number) => void>(),
  setCenter: vi.fn<(x: number, y: number, options: object) => void>(),
  getNodesBounds: vi.fn<(ids: string[]) => Rect>(() => ({
    x: 0,
    y: 0,
    width: 640,
    height: 480,
  })),
  setViewport: vi.fn<(viewport: FlowViewport) => void>(),
  reportedViewport: null,
  onMove: null,
  onMoveStart: null,
  onMoveEnd: null,
}));

vi.mock("@/hooks/agent/use-image-waits-for-computer", () => ({
  useImageWaitsForComputer: () => null,
}));
vi.mock("@xyflow/react", async (importOriginal) => {
  const { getViewportForBounds } =
    await importOriginal<typeof import("@xyflow/react")>();
  const { createContext, useContext, useEffect } = await import("react");
  const NodeIdContext = createContext<string | null>(null);
  return {
    getViewportForBounds,
    ReactFlow: (props: MockFlowProps) => {
      const { onInit } = props;
      useEffect(
        () =>
          onInit({
            screenToFlowPosition: (point) => point,
            zoomTo: flow.zoomTo,
            setCenter: flow.setCenter,
            getNodesBounds: flow.getNodesBounds,
            setViewport: (next) => {
              flow.setViewport(next);
              flow.onMove?.(null, next);
              flow.onMoveEnd?.(null, next);
              return Promise.resolve(true);
            },
          }),
        [onInit],
      );
      flow.nodes = props.nodes;
      flow.dragStop = props.onNodeDragStop;
      flow.onNodesChange = props.onNodesChange;
      flow.onNodeClick = props.onNodeClick;
      flow.onPaneClick = props.onPaneClick;
      flow.noPanClassName = props.noPanClassName;
      flow.viewport = props.viewport;
      flow.onMove = props.onMove ?? null;
      flow.onMoveStart = props.onMoveStart ?? null;
      flow.onMoveEnd = props.onMoveEnd ?? null;
      return (
        <div role="group" aria-label="Canvas pane" className="react-flow__pane">
          {props.nodes.map((node) => {
            const type = node.type ?? "board";
            const NodeRenderer = props.nodeTypes[type];
            return (
              <NodeIdContext.Provider key={node.id} value={node.id}>
                <div data-id={node.id}>
                  <NodeRenderer
                    id={node.id}
                    data={node.data}
                    type={type}
                    selected={node.selected ?? false}
                    dragging={false}
                    zIndex={node.zIndex ?? 0}
                    selectable
                    deletable={false}
                    draggable
                    isConnectable={false}
                    positionAbsoluteX={node.position.x}
                    positionAbsoluteY={node.position.y}
                  />
                </div>
              </NodeIdContext.Provider>
            );
          })}
          {props.children}
        </div>
      );
    },
    Background: () => null,
    // The store's transform is the viewport React Flow has drawn: the one
    // the editor last rendered, unless a test pins an older one.
    useViewportStore: <T,>(
      selector: (state: { transform: number[] }) => T,
    ): T => {
      const shown = flow.reportedViewport ??
        flow.viewport ?? { x: 0, y: 0, zoom: 1 };
      return selector({ transform: [shown.x, shown.y, shown.zoom] });
    },
    NodeToolbar: (props: { children: ReactNode }) => props.children,
    Position: { Top: "top" },
    NodeResizer: (props: { onResizeEnd?: ResizeEnd }) => {
      const nodeId = useContext(NodeIdContext);
      const { onResizeEnd } = props;
      useEffect(() => {
        if (nodeId !== null && onResizeEnd !== undefined)
          flow.resizeEnds.set(nodeId, onResizeEnd);
      }, [nodeId, onResizeEnd]);
      return null;
    },
  };
});

const HOME = "boards/home.html";
const CHECKOUT = "boards/checkout.html";
const DETAILS = "boards/details.html";

// Where a canvas whose first board sits at the canvas origin opens: that board
// at the landing spot, at the landing zoom.
const LANDING_VIEW = { x: 60, y: 150, zoom: 0.6 };

const file: CanvasFixtureFile = {
  pages: [
    { id: "page-1", name: "Flow" },
    { id: "page-2", name: "Details" },
  ],
  boards: {
    [HOME]: { x: 0, y: 0, w: 1280, h: 800, title: "Home" },
    [CHECKOUT]: { x: 1400, y: 0, w: 640, h: 480, title: "Checkout" },
    [DETAILS]: { x: 0, y: 0, w: 640, h: 480, title: "Specs", page: "page-2" },
  },
  notes: {
    "note-1": { type: "sticky", x: 100, y: 200, text: "start here" },
  },
  order: [HOME, CHECKOUT, DETAILS],
};

function moveHomeElsewhere(
  store: FixtureCanvasStore,
  frame: CanvasBoardFrame,
): void {
  store.changeElsewhere((layout) => ({
    ...layout,
    boards: { ...layout.boards, [HOME]: { ...layout.boards[HOME], ...frame } },
  }));
}

interface Mounted {
  readonly store: FixtureCanvasStore;
  readonly sourceForBoard: Mock<(path: string) => SandboxSource | null>;
}

function editorElement(
  store: FixtureCanvasStore,
  sourceForBoard: (path: string) => SandboxSource | null,
  frameEvents: CanvasFrameEvents | null,
  options: {
    readonly liveSlotBudget: number;
    readonly boardFiles?: ReadonlySet<string>;
  },
): ReactNode {
  return (
    <CanvasArtifactEditor
      artifactId={ARTIFACT_ID}
      store={store}
      user={{ name: "Ada", color: "#112233" }}
      sourceForBoard={sourceForBoard}
      boardFiles={options.boardFiles ?? null}
      frameEvents={frameEvents}
      liveSlotBudget={options.liveSlotBudget}
      boardByteLengths={null}
    />
  );
}

function mountEditorWrapped(
  wrap: (editor: ReactNode) => ReactNode,
  frameEvents: CanvasFrameEvents | null,
): Mounted {
  const store = storeFromFixture(file);
  const sourceForBoard = vi.fn<(path: string) => SandboxSource | null>(
    () => null,
  );
  render(
    <TooltipProvider>
      {wrap(
        editorElement(store, sourceForBoard, frameEvents, {
          liveSlotBudget: 0,
        }),
      )}
    </TooltipProvider>,
  );
  return { store, sourceForBoard };
}

function mountEditor(): Mounted {
  return mountEditorWrapped((editor) => editor, null);
}

function mountEditorWithEvents(frameEvents: CanvasFrameEvents): Mounted {
  return mountEditorWrapped((editor) => editor, frameEvents);
}

function canvasFrameEvents(
  overrides: Partial<CanvasFrameEvents>,
): CanvasFrameEvents {
  return {
    onBridge: vi.fn(),
    onStatus: vi.fn(),
    onEditPointer: vi.fn(),
    ...overrides,
  };
}

// The canvas is opened from inside dialogs (settings, the proof harness), so
// an ancestor with role=dialog must not make the canvas think it is a dialog.
function mountEditorInDialog(): Mounted {
  return mountEditorWrapped(
    (editor) => (
      <div role="dialog" aria-label="Settings">
        {editor}
      </div>
    ),
    null,
  );
}

function nodeNamed(id: string): CanvasFlowNode {
  const node = flow.nodes.find((candidate) => candidate.id === id);
  if (node === undefined) throw new Error(`no node ${id} on the canvas`);
  return node;
}

function finishDrag(node: CanvasFlowNode, x: number, y: number): void {
  const dragStop = flow.dragStop;
  if (dragStop === null) throw new Error("the canvas never mounted");
  const moved = { ...node, position: { x, y } };
  act(() => {
    dragStop(new MouseEvent("mouseup"), moved, [moved]);
  });
}

function streamChanges(changes: NodeChange<CanvasFlowNode>[]): void {
  const onNodesChange = flow.onNodesChange;
  if (onNodesChange === null) throw new Error("the canvas never mounted");
  act(() => {
    onNodesChange(changes);
  });
}

function clickNode(id: string): void {
  const onNodeClick = flow.onNodeClick;
  if (onNodeClick === null) throw new Error("the canvas never mounted");
  act(() => {
    onNodeClick(new MouseEvent("click"), nodeNamed(id));
  });
}

// The resize-end callback a node handed xyflow right now. A gesture keeps the
// callback it started with, however long it takes, so tests that want a late
// or stale commit take this before changing anything.
function resizeEndAtGestureStart(id: string): ResizeEnd {
  const resizeEnd = flow.resizeEnds.get(id);
  if (resizeEnd === undefined) throw new Error(`no resizer for ${id}`);
  return resizeEnd;
}

function callResizeEnd(resizeEnd: ResizeEnd, frame: ResizeFrame): void {
  act(() => {
    resizeEnd(new MouseEvent("mouseup"), frame);
  });
}

function finishResize(id: string, frame: ResizeFrame): void {
  callResizeEnd(resizeEndAtGestureStart(id), frame);
}

function frameOfNode(id: string): ResizeFrame {
  const node = nodeNamed(id);
  return {
    x: node.position.x,
    y: node.position.y,
    width: node.width ?? Number.NaN,
    height: node.height ?? Number.NaN,
  };
}

afterEach(() => {
  cleanup();
  flow.nodes = [];
  flow.dragStop = null;
  flow.onNodesChange = null;
  flow.onNodeClick = null;
  flow.noPanClassName = undefined;
  flow.resizeEnds.clear();
  flow.zoomTo.mockClear();
  flow.setCenter.mockClear();
  flow.getNodesBounds.mockClear();
  flow.setViewport.mockClear();
  flow.reportedViewport = null;
  flow.viewport = null;
  flow.onMove = null;
  flow.onMoveStart = null;
  flow.onMoveEnd = null;
});

async function openZoomMenu(user: UserEvent) {
  await user.click(screen.getByRole("button", { name: /, zoom$/ }));
}

// The zoom menu items carry their shortcut in the accessible name.
async function chooseFromZoomMenu(user: UserEvent, name: RegExp) {
  await openZoomMenu(user);
  await user.click(screen.getByRole("menuitem", { name }));
}

function openPageMenu(): void {
  fireEvent.click(screen.getByRole("button", { name: "Pages" }));
}

// The board's name strip, not the preview that repeats the title.
function boardNameText(title: string): HTMLElement {
  const header = screen
    .getAllByText(title)
    .find((element) => element.closest("[data-canvas-board-handle]") !== null);
  if (header === undefined) throw new Error(`no board header for ${title}`);
  return header;
}

function startRenamingBoard(title: string): HTMLElement {
  fireEvent.doubleClick(boardNameText(title));
  return screen.getByRole("textbox", { name: "Board name" });
}

it("opens the current canvas page in the expanded view", async () => {
  const user = userEvent.setup();
  mountEditor();
  openPageMenu();
  fireEvent.click(screen.getByRole("button", { name: "Details" }));
  await user.click(screen.getByRole("button", { name: "Expand" }));
  const dialog = screen.getByRole("dialog", { name: "Canvas" });
  expect(
    within(dialog).getByRole("img", { name: "Specs preview" }),
  ).toBeTruthy();
  expect(within(dialog).queryByRole("button", { name: "Expand" })).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(screen.getByRole("img", { name: "Specs preview" })).toBeTruthy();
});

it("cancels the active tool before Escape closes the expanded canvas", async () => {
  const user = userEvent.setup();
  mountEditor();
  await user.click(screen.getByRole("button", { name: "Expand" }));
  const dialog = screen.getByRole("dialog", { name: "Canvas" });
  await user.click(within(dialog).getByRole("button", { name: "Hand (H)" }));
  expect(
    within(dialog)
      .getByRole("button", { name: "Hand (H)" })
      .getAttribute("aria-pressed"),
  ).toBe("true");

  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog", { name: "Canvas" })).toBeTruthy();
  expect(
    within(dialog)
      .getByRole("button", { name: "Select (V)" })
      .getAttribute("aria-pressed"),
  ).toBe("true");

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("clears a selected note before Escape closes the expanded canvas", async () => {
  const user = userEvent.setup();
  mountEditor();
  await user.click(screen.getByRole("button", { name: "Expand" }));
  streamChanges([{ type: "select", id: "note:note-1", selected: true }]);
  expect(nodeNamed("note:note-1").selected).toBe(true);

  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog", { name: "Canvas" })).toBeTruthy();
  expect(nodeNamed("note:note-1").selected).toBe(false);

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("commits a sticky note on Escape without closing the expanded canvas", async () => {
  const user = userEvent.setup();
  const { store } = mountEditor();
  await user.click(screen.getByRole("button", { name: "Expand" }));
  const dialog = screen.getByRole("dialog", { name: "Canvas" });
  fireEvent.doubleClick(
    within(dialog).getByRole("button", { name: "Edit sticky note" }),
  );
  const textarea = within(dialog).getByRole("textbox", {
    name: "Sticky note text",
  });
  await user.clear(textarea);
  await user.type(textarea, "Saved note");
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog", { name: "Canvas" })).toBeTruthy();
  expect(store.getSnapshot().layout.notes["note-1"].text).toBe("Saved note");
});

describe("CanvasArtifactEditor opening a board in full view", () => {
  it("skips missing board files in the picker and exits when the selected file disappears", async () => {
    const user = userEvent.setup();
    const store = storeFromFixture(file);
    const view = render(
      <TooltipProvider>
        {editorElement(store, () => null, null, {
          liveSlotBudget: 0,
          boardFiles: new Set([HOME, DETAILS]),
        })}
      </TooltipProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Play Home fullscreen" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Next board" }));

    expect(
      screen.getByRole("button", { name: "Choose board" }).textContent,
    ).toBe("Specs");
    await user.click(screen.getByRole("button", { name: "Choose board" }));
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Home", "Specs"]);
    await user.click(screen.getByRole("menuitem", { name: "Home" }));
    fireEvent.keyDown(document.body, { code: "ArrowRight" });
    expect(
      screen.getByRole("button", { name: "Choose board" }).textContent,
    ).toBe("Specs");

    view.rerender(
      <TooltipProvider>
        {editorElement(store, () => null, null, {
          liveSlotBudget: 0,
          boardFiles: new Set([HOME]),
        })}
      </TooltipProvider>,
    );
    expect(screen.queryByRole("button", { name: "Back to canvas" })).toBeNull();
  });

  it("names the button for the board and shows Open board with the Focus icon rather than Expand's", async () => {
    mountEditor();
    const open = screen.getByRole("button", { name: "Play Home fullscreen" });

    expect(open.querySelector(".lucide-focus")).not.toBeNull();
    expect(open.querySelector(".lucide-expand")).toBeNull();
    await userEvent.setup().hover(open);
    expect((await screen.findByRole("tooltip")).textContent).toBe("Open board");
  });

  it("raises the canvas without leaving board full view, and Close returns to it with Expand holding focus", async () => {
    const user = userEvent.setup();
    mountEditor();
    fireEvent.click(
      screen.getByRole("button", { name: "Play Home fullscreen" }),
    );

    await user.click(screen.getByRole("button", { name: "Expand" }));

    const dialog = screen.getByRole("dialog", { name: "Canvas" });
    expect(
      within(dialog).getByRole("button", { name: "Back to canvas" }),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Choose board" }).textContent,
    ).toBe("Home");
    expect(
      within(dialog)
        .getByRole("button", { name: "Fit" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(within(dialog).queryByRole("button", { name: "Expand" })).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Back to canvas" })).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Expand" }),
    );
  });
});

// A board that full view has run stays loaded as another page is shown, and is
// drawn among the boards in reading order: before that page's own.
describe("CanvasArtifactEditor boards of another page, still loaded", () => {
  const PRICING = "boards/pricing.html";
  const threeThenOne: CanvasFixtureFile = {
    ...file,
    boards: {
      ...file.boards,
      [PRICING]: { x: 2100, y: 0, w: 640, h: 480, title: "Pricing" },
    },
    notes: {
      "note-2": {
        type: "sticky",
        page: "page-2",
        x: 100,
        y: 200,
        text: "on specs",
      },
    },
    order: [HOME, CHECKOUT, PRICING, DETAILS],
  };

  it("keeps a note above the shown page's board", () => {
    render(
      <TooltipProvider>
        {editorElement(storeFromFixture(threeThenOne), () => null, null, {
          liveSlotBudget: 8,
        })}
      </TooltipProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Play Home fullscreen" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Next board" }));
    fireEvent.click(screen.getByRole("button", { name: "Next board" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to canvas" }));
    openPageMenu();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));

    // Still loaded, with the other page shown.
    expect(flow.nodes.map((node) => node.id)).toContain(`board:${PRICING}`);
    expect(nodeNamed("note:note-2").zIndex).toBeGreaterThan(
      nodeNamed(`board:${DETAILS}`).zIndex ?? 0,
    );
  });
});

describe("CanvasArtifactEditor pages and boards", () => {
  it("names the current page on the menu button and marks it in the list", () => {
    mountEditor();
    expect(screen.getByRole("button", { name: "Pages" }).textContent).toBe(
      "Flow",
    );
    openPageMenu();
    const pageList = screen.getByRole("list", { name: "Canvas pages" });
    expectFocusRingInset(pageList, ["-m-1", "p-1"]);
    const pages = within(pageList);
    expect(
      pages.getByRole("button", { name: "Flow" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(
      pages
        .getByRole("button", { name: "Details" })
        .hasAttribute("aria-current"),
    ).toBe(false);
  });

  it("shows placeholders for the current page's boards only", () => {
    const { sourceForBoard } = mountEditor();
    expect(screen.getByRole("img", { name: "Home preview" })).toBeDefined();
    expect(screen.getByRole("img", { name: "Checkout preview" })).toBeDefined();
    expect(screen.queryByRole("img", { name: "Specs preview" })).toBeNull();
    // With no live budget no board should ever ask for a source to run.
    expect(sourceForBoard).not.toHaveBeenCalled();
  });

  it("renames a board by double-clicking its name", () => {
    const { store } = mountEditor();
    const input = startRenamingBoard("Home");
    fireEvent.change(input, { target: { value: "Landing" } });
    fireEvent.blur(input);

    expect(store.getSnapshot().layout.boards[HOME].title).toBe("Landing");
    expect(screen.getByRole("img", { name: "Landing preview" })).toBeDefined();
  });

  it("starts play from a board's own Play button without persisting anything", () => {
    const { store } = mountEditor();
    const before = store.getSnapshot().layout.boards[HOME];
    fireEvent.click(
      screen.getByRole("button", { name: "Play Home on canvas" }),
    );

    // Play is a view, not a document edit: nothing about the board changed.
    expect(store.getSnapshot().layout.boards[HOME]).toEqual(before);
    // Play is per board: this board's button becomes its stop control while
    // every other board keeps its own Play, and the toolbar stays up.
    expect(
      screen.getByRole("button", { name: "Stop Home (Escape)" }),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Play Checkout on canvas" }),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Select (V)" })).toBeDefined();
    // Starting play leaves the camera where the reader put it.
    expect(flow.setCenter).not.toHaveBeenCalled();
  });

  it("plays one board at a time: playing another moves the stop control", () => {
    mountEditor();
    fireEvent.click(
      screen.getByRole("button", { name: "Play Home on canvas" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Play Checkout on canvas" }),
    );

    expect(
      screen.getByRole("button", { name: "Play Home on canvas" }),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Stop Checkout (Escape)" }),
    ).toBeDefined();
  });

  it("stops play on Escape, with the camera untouched either way", () => {
    mountEditor();
    fireEvent.click(
      screen.getByRole("button", { name: "Play Home on canvas" }),
    );

    fireEvent.keyDown(screen.getByLabelText("Canvas"), { code: "Escape" });

    expect(
      screen.queryByRole("button", { name: "Stop Home (Escape)" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Play Home on canvas" }),
    ).toBeDefined();
    expect(flow.setCenter).not.toHaveBeenCalled();
    expect(flow.setViewport).not.toHaveBeenCalled();
  });
});

describe("CanvasArtifactEditor page menu", () => {
  it("switches the boards and closes when another page is chosen", () => {
    mountEditor();
    openPageMenu();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));

    expect(screen.getByRole("img", { name: "Specs preview" })).toBeDefined();
    expect(screen.queryByRole("img", { name: "Home preview" })).toBeNull();
    expect(screen.getByRole("button", { name: "Pages" }).textContent).toBe(
      "Details",
    );
    expect(screen.queryByRole("list", { name: "Canvas pages" })).toBeNull();
  });

  it("adds a page, switches to it and closes", () => {
    const { store } = mountEditor();
    openPageMenu();
    fireEvent.click(screen.getByRole("button", { name: "New page" }));

    expect(store.getSnapshot().layout.pages).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Pages" }).textContent).toBe(
      "Page 3",
    );
    expect(screen.queryByRole("img", { name: "Home preview" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Canvas pages" })).toBeNull();
  });

  it("renames a page inline from its actions menu", async () => {
    const user = userEvent.setup();
    const { store } = mountEditor();
    openPageMenu();
    await user.click(
      screen.getByRole("button", { name: "Actions for Details" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Rename" }));

    const input = screen.getByRole("textbox", { name: "Page name" });
    fireEvent.change(input, { target: { value: "Specs" } });
    fireEvent.keyDown(input, { code: "Enter" });
    // Enter blurs the field, which is what commits.
    fireEvent.blur(input);

    expect(store.getSnapshot().layout.pages.map((item) => item.name)).toEqual([
      "Flow",
      "Specs",
    ]);
    expect(screen.queryByRole("textbox", { name: "Page name" })).toBeNull();
  });

  it("keeps the old name when the rename is cancelled", async () => {
    const user = userEvent.setup();
    const { store } = mountEditor();
    openPageMenu();
    await user.click(
      screen.getByRole("button", { name: "Actions for Details" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Rename" }));

    const input = screen.getByRole("textbox", { name: "Page name" });
    fireEvent.change(input, { target: { value: "Specs" } });
    fireEvent.keyDown(input, { code: "Escape" });
    fireEvent.blur(input);

    expect(store.getSnapshot().layout.pages.map((item) => item.name)).toEqual([
      "Flow",
      "Details",
    ]);
  });

  it("deletes a page from its actions menu, and not the last one", async () => {
    const user = userEvent.setup();
    const { store } = mountEditor();
    openPageMenu();
    await user.click(
      screen.getByRole("button", { name: "Actions for Details" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(store.getSnapshot().layout.pages.map((item) => item.name)).toEqual([
      "Flow",
    ]);

    await user.click(screen.getByRole("button", { name: "Actions for Flow" }));
    expect(
      screen
        .getByRole("menuitem", { name: "Delete" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });
});

describe("CanvasArtifactEditor drag end", () => {
  it("writes the dropped position of a board and keeps its size", () => {
    const { store } = mountEditor();
    finishDrag(nodeNamed(`board:${HOME}`), 300, 40);

    expect(store.getSnapshot().layout.boards[HOME]).toMatchObject({
      x: 300,
      y: 40,
      w: 1280,
      h: 800,
    });
  });

  it("moves a note by the distance it was dragged", () => {
    const { store } = mountEditor();
    finishDrag(nodeNamed("note:note-1"), 130, 260);

    expect(store.getSnapshot().layout.notes["note-1"]).toMatchObject({
      x: 130,
      y: 260,
    });
  });

  it("does not write anything for a node that is no longer in the layout", () => {
    const { store } = mountEditor();
    const stale = nodeNamed(`board:${HOME}`);
    const before = store.getSnapshot().layout;
    finishDrag(
      { ...stale, data: { ...stale.data, path: "boards/gone.html" } },
      5,
      5,
    );
    expect(store.getSnapshot().layout.boards).toEqual(before.boards);
  });

  it("makes a drag undoable from the zoom menu", async () => {
    const user = userEvent.setup();
    const { store } = mountEditor();
    await openZoomMenu(user);
    expect(
      screen
        .getByRole("menuitem", { name: /^Undo/ })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    await user.keyboard("{Escape}");

    finishDrag(nodeNamed(`board:${HOME}`), 300, 40);
    await openZoomMenu(user);
    expect(
      screen
        .getByRole("menuitem", { name: /^Undo/ })
        .hasAttribute("aria-disabled"),
    ).toBe(false);

    await user.click(screen.getByRole("menuitem", { name: /^Undo/ }));
    expect(store.getSnapshot().layout.boards[HOME]).toMatchObject({
      x: 0,
      y: 0,
    });
  });

  it("undoes with the keyboard", () => {
    const { store } = mountEditor();
    finishDrag(nodeNamed(`board:${HOME}`), 300, 40);

    fireEvent.keyDown(screen.getByLabelText("Canvas"), {
      code: "KeyZ",
      ctrlKey: true,
    });
    expect(store.getSnapshot().layout.boards[HOME]).toMatchObject({
      x: 0,
      y: 0,
    });
  });
});

describe("CanvasArtifactEditor tool shortcuts", () => {
  it("selects the tool for a pressed key", () => {
    mountEditor();
    const canvas = screen.getByLabelText("Canvas");
    fireEvent.keyDown(canvas, { code: "KeyR" });
    expect(
      screen
        .getByRole("button", { name: "Rectangle (R)" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.keyDown(canvas, { code: "Escape" });
    expect(
      screen
        .getByRole("button", { name: "Select (V)" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("returns to Select on Escape without stopping the key", () => {
    mountEditor();
    fireEvent.keyDown(screen.getByLabelText("Canvas"), { code: "KeyR" });
    // The selection provider steps the selection out on this same key, so it
    // has to reach whatever sits under the canvas root.
    const reached = vi.fn<(event: Event) => void>();
    const pane = screen.getByRole("group", { name: "Canvas pane" });
    pane.addEventListener("keydown", reached);

    const notPrevented = fireEvent.keyDown(pane, { code: "Escape" });

    expect(reached).toHaveBeenCalledOnce();
    expect(notPrevented).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Select (V)" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("leaves the keys alone while a name is being typed", () => {
    mountEditor();
    fireEvent.keyDown(startRenamingBoard("Home"), { code: "KeyR" });
    expect(
      screen
        .getByRole("button", { name: "Rectangle (R)" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });
});

describe("CanvasArtifactEditor in a narrow desktop window", () => {
  const width = window.innerWidth;
  const setWidth = (value: number): void => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value });
  };
  afterEach(() => setWidth(width));

  // The phone's one row is for a canvas that is only viewed, which this is not.
  it("keeps the drawing tools of a canvas that can be edited", () => {
    setWidth(500);
    mountEditor();

    expect(screen.getByRole("button", { name: "Rectangle (R)" })).toBeTruthy();
    expect(
      screen.queryByRole("toolbar", { name: "Canvas controls" }),
    ).toBeNull();
  });
});

describe("CanvasArtifactEditor board frames in play", () => {
  function overlayCount(): number {
    return document.querySelectorAll("[data-canvas-frame-overlay]").length;
  }

  it("shields every board by default", () => {
    mountEditor();
    expect(overlayCount()).toBe(2);
  });

  it("lifts the shield from the playing board only; the others stay editable", () => {
    mountEditor();
    fireEvent.click(
      screen.getByRole("button", { name: "Play Home on canvas" }),
    );
    expect(overlayCount()).toBe(1);
  });

  it("brings the playing board's shield back when its stop control is used", () => {
    mountEditor();
    fireEvent.click(
      screen.getByRole("button", { name: "Play Home on canvas" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Stop Home (Escape)" }));
    expect(overlayCount()).toBe(2);
  });
});

describe("CanvasArtifactEditor resize", () => {
  const boardId = `board:${HOME}`;

  // The order xyflow 12 reports a top/left resize in: one batch with the new
  // origin (a position change that carries no `dragging` flag) and the new
  // size, then the resizer's end callback, then a dimensions change that says
  // the gesture is over.
  function streamTopLeftResize(): void {
    streamChanges([
      { type: "position", id: boardId, position: { x: 80, y: 50 } },
      {
        type: "dimensions",
        id: boardId,
        resizing: true,
        setAttributes: true,
        dimensions: { width: 1000, height: 700 },
      },
    ]);
  }

  it("keeps the new origin and size while a top-left resize is in flight", () => {
    const { store } = mountEditor();
    // xyflow reports a top/left drag as a size change and a position change in
    // the same batch, and the position change carries no `dragging` flag.
    streamTopLeftResize();

    expect(frameOfNode(boardId)).toEqual({
      x: 80,
      y: 50,
      width: 1000,
      height: 700,
    });
    expect(store.getSnapshot().layout.boards[HOME]).toMatchObject({
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
    });
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("keeps the in-flight origin when xyflow only re-measures the node", () => {
    mountEditor();
    streamTopLeftResize();
    streamChanges([
      {
        type: "dimensions",
        id: boardId,
        dimensions: { width: 1000, height: 700 },
      },
    ]);
    expect(frameOfNode(boardId)).toEqual({
      x: 80,
      y: 50,
      width: 1000,
      height: 700,
    });
  });

  it("ignores a measurement of a node nobody is resizing", () => {
    const { store } = mountEditor();
    streamChanges([
      {
        type: "dimensions",
        id: boardId,
        dimensions: { width: 1280, height: 800 },
      },
    ]);
    expect(frameOfNode(boardId)).toEqual({
      x: 0,
      y: 0,
      width: 1280,
      height: 800,
    });
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("remembers what xyflow measured without changing the authored size", () => {
    const { store } = mountEditor();
    // The measured size differs from the authored one so the two cannot be
    // mistaken for each other.
    streamChanges([
      {
        type: "dimensions",
        id: boardId,
        dimensions: { width: 1300, height: 820 },
      },
    ]);
    expect(nodeNamed(boardId).measured).toEqual({ width: 1300, height: 820 });
    expect(frameOfNode(boardId)).toEqual({
      x: 0,
      y: 0,
      width: 1280,
      height: 800,
    });

    // Selecting rebuilds the controlled node. If the measurement were dropped,
    // the resizer would start the next gesture from 0 by 0 and an outward drag
    // would collapse the board.
    streamChanges([{ type: "select", id: boardId, selected: true }]);
    expect(nodeNamed(boardId).selected).toBe(true);
    expect(nodeNamed(boardId).measured).toEqual({ width: 1300, height: 820 });
    expect(frameOfNode(boardId)).toEqual({
      x: 0,
      y: 0,
      width: 1280,
      height: 800,
    });
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("tracks the measured size with the size while a resize is in flight", () => {
    mountEditor();
    streamChanges([
      {
        type: "dimensions",
        id: boardId,
        dimensions: { width: 1300, height: 820 },
      },
    ]);
    streamTopLeftResize();
    expect(nodeNamed(boardId).measured).toEqual({ width: 1000, height: 700 });
    expect(frameOfNode(boardId)).toEqual({
      x: 80,
      y: 50,
      width: 1000,
      height: 700,
    });
  });

  it("writes the geometry once on resize end", () => {
    const { store } = mountEditor();
    streamTopLeftResize();
    finishResize(boardId, { x: 80, y: 50, width: 1000, height: 700 });

    expect(store.getSnapshot().layout.boards[HOME]).toMatchObject({
      x: 80,
      y: 50,
      w: 1000,
      h: 700,
    });
  });

  it("follows the document again after the gesture ends", () => {
    const { store } = mountEditor();
    streamTopLeftResize();
    finishResize(boardId, { x: 80, y: 50, width: 1000, height: 700 });
    streamChanges([{ type: "dimensions", id: boardId, resizing: false }]);
    expect(frameOfNode(boardId)).toEqual({
      x: 80,
      y: 50,
      width: 1000,
      height: 700,
    });

    // A peer moves the board. A leftover local override would hide this.
    act(() => {
      moveHomeElsewhere(store, { x: 5, y: 6, w: 700, h: 500 });
    });
    expect(frameOfNode(boardId)).toEqual({
      x: 5,
      y: 6,
      width: 700,
      height: 500,
    });
  });

  it("makes a finished resize one undo step", async () => {
    const { store } = mountEditor();
    finishResize(boardId, { x: 80, y: 50, width: 1000, height: 700 });
    await chooseFromZoomMenu(userEvent.setup(), /^Undo/);
    expect(store.getSnapshot().layout.boards[HOME]).toMatchObject({
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
    });
  });
});

describe("where the editor says the things of the page on show are", () => {
  const boardId = `board:${HOME}`;
  const noteId = "note:note-1";

  /** Mounts the editor, and answers with a read of its places as of then. */
  function mountForPlaces() {
    const onCanvasView = vi.fn<(view: CanvasCommentView | null) => void>();
    mountEditorWithEvents(canvasFrameEvents({ onCanvasView }));
    return () => {
      const view = onCanvasView.mock.lastCall?.[0];
      if (!view || view.page === null) throw new Error("no canvas is on show");
      const { boards, notes } = view.placedOn(view.page);
      return {
        board: boards.get(HOME)?.frame,
        note: notes.get("note-1")?.frame,
      };
    };
  }

  it("is where a drag has them while it lasts", () => {
    const places = mountForPlaces();

    streamChanges([
      {
        type: "position",
        id: boardId,
        position: { x: 300, y: 40 },
        dragging: true,
      },
      {
        type: "position",
        id: noteId,
        position: { x: 130, y: 260 },
        dragging: true,
      },
    ]);

    expect(places()).toMatchObject({
      board: { x: 300, y: 40 },
      note: { x: 130, y: 260 },
    });
  });

  it("is where a resize has them while it lasts", () => {
    const places = mountForPlaces();

    streamChanges(
      [
        { id: boardId, x: 80, y: 50, width: 1000, height: 700 },
        { id: noteId, x: 90, y: 190, width: 300, height: 240 },
      ].flatMap(({ id, x, y, width, height }) => [
        { type: "position" as const, id, position: { x, y } },
        {
          type: "dimensions" as const,
          id,
          resizing: true,
          setAttributes: true,
          dimensions: { width, height },
        },
      ]),
    );

    expect(places()).toEqual({
      board: { x: 80, y: 50, w: 1000, h: 700 },
      note: { x: 90, y: 190, w: 300, h: 240 },
    });
  });
});

describe("CanvasArtifactEditor drag in flight", () => {
  const boardId = `board:${HOME}`;

  it("shows the dragged position without writing to the document", () => {
    const { store } = mountEditor();
    streamChanges([
      {
        type: "position",
        id: boardId,
        position: { x: 300, y: 40 },
        dragging: true,
      },
    ]);

    expect(nodeNamed(boardId).position).toEqual({ x: 300, y: 40 });
    expect(store.getSnapshot().layout.boards[HOME]).toMatchObject({
      x: 0,
      y: 0,
    });
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("commits once on drag stop and then follows the document", () => {
    const { store } = mountEditor();
    streamChanges([
      {
        type: "position",
        id: boardId,
        position: { x: 300, y: 40 },
        dragging: true,
      },
    ]);
    const dragged = nodeNamed(boardId);
    streamChanges([
      {
        type: "position",
        id: boardId,
        position: { x: 300, y: 40 },
        dragging: false,
      },
    ]);
    finishDrag(dragged, 300, 40);

    expect(store.getSnapshot().layout.boards[HOME]).toMatchObject({
      x: 300,
      y: 40,
      w: 1280,
      h: 800,
    });
    expect(nodeNamed(boardId).position).toEqual({ x: 300, y: 40 });

    act(() => {
      moveHomeElsewhere(store, { x: 9, y: 9, w: 1280, h: 800 });
    });
    expect(nodeNamed(boardId).position).toEqual({ x: 9, y: 9 });
  });
});

describe.each([
  ["on its own", mountEditor],
  ["inside a dialog", mountEditorInDialog],
])("CanvasArtifactEditor focus %s", (_label, mount) => {
  function focusedElement(): Element {
    const focused = document.activeElement;
    if (focused === null) throw new Error("nothing has focus");
    return focused;
  }

  it("takes focus when the pane is pressed", () => {
    mount();
    expect(document.activeElement).toBe(document.body);

    fireEvent.pointerDown(screen.getByRole("group", { name: "Canvas pane" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Canvas"));
  });

  it("takes focus when a board is pressed", () => {
    mount();
    fireEvent.pointerDown(screen.getByRole("img", { name: "Home preview" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Canvas"));
  });

  it("undoes and redoes from the keyboard after the pane was pressed", () => {
    const { store } = mount();
    finishDrag(nodeNamed(`board:${HOME}`), 300, 40);
    fireEvent.pointerDown(screen.getByRole("group", { name: "Canvas pane" }));

    fireEvent.keyDown(focusedElement(), { code: "KeyZ", ctrlKey: true });
    expect(store.getSnapshot().layout.boards[HOME]).toMatchObject({
      x: 0,
      y: 0,
    });

    fireEvent.keyDown(focusedElement(), {
      code: "KeyZ",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(store.getSnapshot().layout.boards[HOME]).toMatchObject({
      x: 300,
      y: 40,
    });
  });

  it("switches tools from the keyboard after the pane was pressed", () => {
    mount();
    fireEvent.pointerDown(screen.getByRole("group", { name: "Canvas pane" }));
    fireEvent.keyDown(focusedElement(), { code: "KeyR" });
    expect(
      screen
        .getByRole("button", { name: "Rectangle (R)" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("leaves focus in a text field that is pressed", () => {
    mount();
    const input = startRenamingBoard("Home");
    // The field selects its text on mount; jsdom's select() does not move
    // focus the way a browser's does.
    act(() => input.focus());

    fireEvent.pointerDown(input);
    expect(document.activeElement).toBe(input);
  });

  it("leaves focus in the note editor and keeps its keys to itself", () => {
    const { store } = mount();
    finishDrag(nodeNamed(`board:${HOME}`), 300, 40);
    fireEvent.doubleClick(
      screen.getByRole("button", { name: "Edit sticky note" }),
    );
    const textarea = screen.getByRole("textbox", { name: "Sticky note text" });
    expect(document.activeElement).toBe(textarea);

    fireEvent.pointerDown(textarea);
    expect(document.activeElement).toBe(textarea);
    fireEvent.keyDown(textarea, { code: "KeyZ", ctrlKey: true });
    expect(store.getSnapshot().layout.boards[HOME]).toMatchObject({
      x: 300,
      y: 40,
    });
  });

  it("does not undo or switch tools while typing in a text field", () => {
    const { store } = mount();
    finishDrag(nodeNamed(`board:${HOME}`), 300, 40);
    const input = startRenamingBoard("Home");

    fireEvent.keyDown(input, { code: "KeyZ", ctrlKey: true });
    fireEvent.keyDown(input, { code: "KeyR" });

    expect(store.getSnapshot().layout.boards[HOME]).toMatchObject({
      x: 300,
      y: 40,
    });
    expect(
      screen
        .getByRole("button", { name: "Rectangle (R)" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });
});

describe.each([
  ["on its own", mountEditor],
  ["inside a dialog", mountEditorInDialog],
])("CanvasArtifactEditor keyboard after an edit %s", (_label, mount) => {
  const noteText = (store: FixtureCanvasStore, id: string) =>
    store.getSnapshot().layout.notes[id].text;

  function expectCanvasHasKeyboard(): void {
    expect(document.activeElement).toBe(screen.getByLabelText("Canvas"));
  }

  it("brings a deleted note back with the next undo", async () => {
    const user = userEvent.setup();
    const { store } = mount();
    await user.click(screen.getByRole("button", { name: "Edit sticky note" }));
    streamChanges([{ type: "select", id: "note:note-1", selected: true }]);

    await user.keyboard("{Delete}");
    expect(store.getSnapshot().layout.notes).toEqual({});
    expectCanvasHasKeyboard();

    await user.keyboard("{Control>}z{/Control}");
    expect(noteText(store, "note-1")).toBe("start here");
  });

  it("undoes the text of a note left with Escape", async () => {
    const user = userEvent.setup();
    const { store } = mount();
    await user.dblClick(
      screen.getByRole("button", { name: "Edit sticky note" }),
    );
    await user.keyboard(" and here{Escape}");
    expect(noteText(store, "note-1")).toBe("start here and here");
    expectCanvasHasKeyboard();

    await user.keyboard("{Control>}z{/Control}");
    expect(noteText(store, "note-1")).toBe("start here");
  });

  it("undoes the text of a title left with Enter", async () => {
    const user = userEvent.setup();
    const { store } = mount();
    act(() =>
      store.addNote("title-1", { type: "title", x: 0, y: 0, text: "One" }),
    );
    await user.dblClick(screen.getByRole("button", { name: "Edit title" }));
    await user.keyboard(" two{Enter}");
    expect(noteText(store, "title-1")).toBe("One two");
    expectCanvasHasKeyboard();

    await user.keyboard("{Control>}z{/Control}");
    expect(noteText(store, "title-1")).toBe("One");
  });

  it("undoes a board's name left with Enter", async () => {
    const user = userEvent.setup();
    const { store } = mount();
    const input = startRenamingBoard("Home");
    act(() => input.focus());
    // The field selects the old name, so typing replaces it.
    await user.keyboard("Start{Enter}");
    expect(store.getSnapshot().layout.boards[HOME].title).toBe("Start");
    expectCanvasHasKeyboard();

    await user.keyboard("{Control>}z{/Control}");
    expect(store.getSnapshot().layout.boards[HOME].title).toBe("Home");
  });

  it("hears undo after a board's name was left with Escape", async () => {
    const user = userEvent.setup();
    const { store } = mount();
    finishDrag(nodeNamed(`board:${HOME}`), 300, 40);
    const input = startRenamingBoard("Home");
    act(() => input.focus());
    await user.keyboard("Start{Escape}");
    expect(store.getSnapshot().layout.boards[HOME].title).toBe("Home");
    expectCanvasHasKeyboard();

    await user.keyboard("{Control>}z{/Control}");
    expect(store.getSnapshot().layout.boards[HOME]).toMatchObject({
      x: 0,
      y: 0,
    });
  });

  it("redoes the note that undo has just removed", async () => {
    const user = userEvent.setup();
    const { store } = mount();
    act(() =>
      store.addNote("note-2", { type: "sticky", x: 0, y: 0, text: "new" }),
    );
    await user.click(screen.getByText("new"));

    await user.keyboard("{Control>}z{/Control}");
    expect(store.getSnapshot().layout.notes["note-2"]).toBeUndefined();
    expectCanvasHasKeyboard();

    await user.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    expect(noteText(store, "note-2")).toBe("new");
  });

  it("leaves the keyboard on a note that undo keeps", async () => {
    const user = userEvent.setup();
    const { store } = mount();
    finishDrag(nodeNamed("note:note-1"), 130, 260);
    const note = screen.getByRole("button", { name: "Edit sticky note" });
    act(() => note.focus());

    await user.keyboard("{Control>}z{/Control}");
    expect(store.getSnapshot().layout.notes["note-1"]).toMatchObject({
      x: 100,
      y: 200,
    });
    expect(document.activeElement).toBe(note);
  });

  it("leaves the keyboard in the field whose press ends the typing in a note", async () => {
    const user = userEvent.setup();
    render(<input aria-label="Elsewhere" />);
    const { store } = mount();
    await user.dblClick(
      screen.getByRole("button", { name: "Edit sticky note" }),
    );
    await user.keyboard(" and here");

    const elsewhere = screen.getByRole("textbox", { name: "Elsewhere" });
    await user.click(elsewhere);
    expect(noteText(store, "note-1")).toBe("start here and here");
    expect(document.activeElement).toBe(elsewhere);

    await user.keyboard("r{Control>}z{/Control}");
    expect(document.activeElement).toBe(elsewhere);
    expect(noteText(store, "note-1")).toBe("start here and here");
  });
});

describe("CanvasArtifactEditor board shield and panning", () => {
  it("lets a drag over an unmarked board pan in Hand mode", () => {
    mountEditor();
    fireEvent.click(screen.getByRole("button", { name: "Hand (H)" }));
    // The edit shield gives way to a layer that passes drags to the canvas.
    expect(
      document.querySelectorAll("[data-canvas-frame-overlay]"),
    ).toHaveLength(0);
    const noPan = flow.noPanClassName ?? "nopan";
    expect(
      screen.getByRole("img", { name: "Home preview" }).closest(`.${noPan}`),
    ).toBeNull();
  });

  it("keeps comment pins mounted over a board in Hand mode", () => {
    mountEditorWithEvents(
      canvasFrameEvents({
        renderOverlay: (path, editing) => (
          <div data-testid={`pins-${path}`} data-editing={String(editing)} />
        ),
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Hand (H)" }));

    expect(
      document.querySelectorAll("[data-canvas-frame-overlay]"),
    ).toHaveLength(0);
    for (const path of [HOME, CHECKOUT])
      expect(
        screen.getByTestId(`pins-${path}`).getAttribute("data-editing"),
      ).toBe("false");
  });

  it("pans while Space is held, whatever the tool", () => {
    mountEditor();
    const canvas = screen.getByLabelText("Canvas");
    expect(
      document.querySelectorAll("[data-canvas-frame-overlay]"),
    ).toHaveLength(2);
    fireEvent.keyDown(canvas, { code: "Space" });
    expect(
      document.querySelectorAll("[data-canvas-frame-overlay]"),
    ).toHaveLength(0);
    fireEvent.keyUp(canvas, { code: "Space" });
    expect(
      document.querySelectorAll("[data-canvas-frame-overlay]"),
    ).toHaveLength(2);
  });
});

describe("CanvasArtifactEditor late resize commits", () => {
  const noteId = "note:note-1";
  const frame: ResizeFrame = { x: 50, y: 100, width: 100, height: 150 };

  it("does not bring back a note a peer deleted mid-gesture", () => {
    const { store } = mountEditor();
    const gestureStart = resizeEndAtGestureStart(noteId);
    act(() => {
      store.changeElsewhere((layout) => ({ ...layout, notes: {} }));
    });

    callResizeEnd(gestureStart, frame);

    expect(store.getLatestLayout().notes).not.toHaveProperty("note-1");
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("commits against the note as it is now, not as it was when the gesture began", () => {
    const { store } = mountEditor();
    const gestureStart = resizeEndAtGestureStart(noteId);
    // A peer turns the sticky into an arrow that points up and to the left.
    act(() => {
      store.changeElsewhere((layout) => ({
        ...layout,
        notes: {
          "note-1": { type: "arrow", x: 150, y: 250, x2: 50, y2: 100 },
        },
      }));
    });

    callResizeEnd(gestureStart, frame);

    expect(store.getLatestLayout().notes["note-1"]).toMatchObject({
      type: "arrow",
      x: 150,
      y: 250,
      x2: 50,
      y2: 100,
    });
  });

  it("writes nothing once the editor is gone", () => {
    const { store } = mountEditor();
    const gestureStart = resizeEndAtGestureStart(`board:${HOME}`);
    cleanup();

    callResizeEnd(gestureStart, { x: 80, y: 50, width: 1000, height: 700 });

    expect(store.getLatestLayout().boards[HOME]).toMatchObject({
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
    });
  });

  it("writes nothing once the store is disposed, even before the editor unmounts", () => {
    const { store } = mountEditor();
    const gestureStart = resizeEndAtGestureStart(`board:${HOME}`);
    store.dispose();

    callResizeEnd(gestureStart, { x: 80, y: 50, width: 1000, height: 700 });

    expect(store.getLatestLayout().boards[HOME]).toMatchObject({
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
    });
  });

  it("writes to neither store when the editor moved to another store", () => {
    const first = storeFromFixture(file);
    const second = storeFromFixture(file);
    const sourceForBoard = vi.fn<(path: string) => SandboxSource | null>(
      () => null,
    );
    const { rerender } = render(
      <TooltipProvider>
        {editorElement(first, sourceForBoard, null, { liveSlotBudget: 0 })}
      </TooltipProvider>,
    );
    const gestureStart = resizeEndAtGestureStart(`board:${HOME}`);
    rerender(
      <TooltipProvider>
        {editorElement(second, sourceForBoard, null, { liveSlotBudget: 0 })}
      </TooltipProvider>,
    );

    callResizeEnd(gestureStart, { x: 80, y: 50, width: 1000, height: 700 });

    for (const store of [first, second]) {
      expect(store.getLatestLayout().boards[HOME]).toMatchObject({
        x: 0,
        y: 0,
        w: 1280,
        h: 800,
      });
    }
  });

  it("writes nothing for a node that left the canvas with its page", () => {
    const { store } = mountEditor();
    const gestureStart = resizeEndAtGestureStart(`board:${HOME}`);
    openPageMenu();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));

    callResizeEnd(gestureStart, { x: 80, y: 50, width: 1000, height: 700 });

    expect(store.getLatestLayout().boards[HOME]).toMatchObject({
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
    });
    expect(store.getSnapshot().canUndo).toBe(false);
  });
});

describe("CanvasArtifactEditor clicking a board", () => {
  it("reports it to the current events, and to none on a view-only canvas", () => {
    const store = storeFromFixture(file);
    const sourceForBoard = vi.fn<(path: string) => SandboxSource | null>(
      () => null,
    );
    const editorReporting = (
      onBoardSelect: (path: string | null) => void,
    ): ReactNode => (
      <TooltipProvider>
        {editorElement(
          store,
          sourceForBoard,
          canvasFrameEvents({ onBoardSelect }),
          { liveSlotBudget: 0 },
        )}
      </TooltipProvider>
    );
    const earlier = vi.fn();
    const current = vi.fn();
    const { rerender } = render(editorReporting(earlier));
    rerender(editorReporting(current));

    clickNode(`board:${HOME}`);

    expect(earlier).not.toHaveBeenCalled();
    expect(current.mock.calls).toEqual([[HOME]]);
    current.mockClear();

    act(() => store.peer.last.readOnlySnapshot(store.getLatestLayout(), 2));
    clickNode(`board:${HOME}`);

    expect(current).not.toHaveBeenCalled();
  });
});

describe("CanvasArtifactEditor commenting on a canvas that may only be viewed", () => {
  function pressBlankCanvas(): void {
    const onPaneClick = flow.onPaneClick;
    if (onPaneClick === null) throw new Error("the canvas never mounted");
    act(() => {
      onPaneClick(new MouseEvent("click"));
    });
  }

  it("takes a press on blank canvas for a comment while Comments is on, and for nothing while it is off", () => {
    const onPaneComment = vi.fn();
    const onBoardSelect = vi.fn();
    const onCanvasView = vi.fn<(view: CanvasCommentView | null) => void>();
    const { store } = mountEditorWithEvents(
      canvasFrameEvents({
        commentsEnabled: true,
        onPaneComment,
        onBoardSelect,
        onCanvasView,
      }),
    );
    act(() => store.peer.last.readOnlySnapshot(store.getLatestLayout(), 2));
    onBoardSelect.mockClear();

    pressBlankCanvas();

    expect(onPaneComment).not.toHaveBeenCalled();
    expect(onBoardSelect).not.toHaveBeenCalled();

    // What the tile's Comments button does.
    act(() => onCanvasView.mock.calls.at(-1)?.[0]?.setCommenting(true));
    pressBlankCanvas();

    expect(onPaneComment).toHaveBeenCalledTimes(1);
  });
});

describe("CanvasArtifactEditor placing items", () => {
  const FROM = { x: 10, y: 10 };
  const TO = { x: 110, y: 90 };

  // jsdom has no pointer capture, which the drawing layer asks for.
  beforeEach(() => {
    HTMLElement.prototype.setPointerCapture = vi.fn();
  });

  function drawWith(tool: string): void {
    const layer = screen.getByLabelText(`Draw ${tool}`);
    fireEvent.pointerDown(layer, {
      button: 0,
      pointerId: 1,
      clientX: FROM.x,
      clientY: FROM.y,
    });
    fireEvent.pointerUp(layer, { pointerId: 1, clientX: TO.x, clientY: TO.y });
  }

  function pressed(name: string): string | null {
    return screen.getByRole("button", { name }).getAttribute("aria-pressed");
  }

  function noteTypes(store: FixtureCanvasStore): (string | undefined)[] {
    return Object.values(store.getSnapshot().layout.notes).map(
      (note) => note.type,
    );
  }

  it("keeps the shape shortcut in the toolbar slot after returning to Select", () => {
    const { store } = mountEditorWithEvents(canvasFrameEvents({}));
    const canvas = screen.getByLabelText("Canvas");
    fireEvent.keyDown(canvas, { code: "KeyO" });
    drawWith("oval");
    expect(noteTypes(store)).toContain("oval");
    fireEvent.keyDown(canvas, { code: "KeyV" });
    expect(pressed("Select (V)")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Oval (O)" }));
    expect(pressed("Oval (O)")).toBe("true");
  });

  it("goes back to Select once a shape is placed, and selects it", () => {
    const onBoardSelect = vi.fn();
    const { store } = mountEditorWithEvents(
      canvasFrameEvents({ onBoardSelect }),
    );
    fireEvent.keyDown(screen.getByLabelText("Canvas"), { code: "KeyR" });
    expect(pressed("Rectangle (R)")).toBe("true");

    drawWith("rect");

    expect(noteTypes(store)).toContain("rect");
    expect(pressed("Select (V)")).toBe("true");
    expect(pressed("Rectangle (R)")).toBe("false");
    expect(screen.queryByLabelText("Draw rect")).toBeNull();
    // The new shape replaces any board that was selected.
    expect(onBoardSelect).toHaveBeenCalledWith(null);
  });

  it("keeps the pen active after a stroke", () => {
    const onBoardSelect = vi.fn();
    const { store } = mountEditorWithEvents(
      canvasFrameEvents({ onBoardSelect }),
    );
    fireEvent.keyDown(screen.getByLabelText("Canvas"), { code: "KeyP" });

    drawWith("pen");
    drawWith("pen");

    expect(noteTypes(store).filter((type) => type === "pen")).toHaveLength(2);
    expect(pressed("Pen (P)")).toBe("true");
    expect(screen.getByLabelText("Draw pen")).toBeDefined();
    expect(onBoardSelect).not.toHaveBeenCalled();
  });

  it("keeps a pen stroke owned by its initiating pointer", () => {
    const { store } = mountEditorWithEvents(canvasFrameEvents({}));
    fireEvent.keyDown(screen.getByLabelText("Canvas"), { code: "KeyP" });
    const layer = screen.getByLabelText("Draw pen");
    fireEvent.pointerDown(layer, {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerDown(layer, {
      button: 0,
      pointerId: 2,
      clientX: 500,
      clientY: 500,
    });
    fireEvent.pointerMove(layer, {
      pointerId: 2,
      clientX: 700,
      clientY: 700,
    });
    fireEvent.pointerUp(layer, {
      pointerId: 2,
      clientX: 700,
      clientY: 700,
    });
    fireEvent.pointerMove(layer, {
      pointerId: 1,
      clientX: 110,
      clientY: 90,
    });
    fireEvent.pointerUp(layer, {
      pointerId: 1,
      clientX: 110,
      clientY: 90,
    });

    const pens = Object.values(store.getSnapshot().layout.notes).filter(
      (note) => note.type === "pen",
    );
    expect(pens).toMatchObject([
      { ...FROM, w: TO.x - FROM.x, h: TO.y - FROM.y },
    ]);
  });

  it("opens a placed sticky note for typing", () => {
    mountEditor();
    fireEvent.keyDown(screen.getByLabelText("Canvas"), { code: "KeyN" });

    drawWith("sticky");

    expect(pressed("Select (V)")).toBe("true");
    expect(screen.getByRole("textbox", { name: "Sticky note text" })).toBe(
      document.activeElement,
    );
  });

  function textsOf(
    store: FixtureCanvasStore,
    type: "sticky" | "title",
  ): (string | undefined)[] {
    return Object.values(store.getSnapshot().layout.notes)
      .filter((note) => note.type === type)
      .map((note) => note.text);
  }

  function openNewText(): void {
    fireEvent.keyDown(screen.getByLabelText("Canvas"), { code: "KeyT" });
    drawWith("title");
  }

  function openWrittenText(store: FixtureCanvasStore): void {
    act(() => store.addNote("title-1", { type: "title", text: "Total" }));
    fireEvent.doubleClick(screen.getByRole("button", { name: "Edit title" }));
  }

  // A Text is its words and nothing else: left without any, it would stay on
  // the canvas as a placeholder nobody wrote.
  it.each([
    { left: "a new one untyped", open: openNewText, typed: null, texts: [] },
    {
      left: "a new one typed into",
      open: openNewText,
      typed: "Checkout",
      texts: ["Checkout"],
    },
    {
      left: "one cleared down to a space",
      open: openWrittenText,
      typed: " ",
      texts: [],
    },
    {
      left: "one opened and not changed",
      open: openWrittenText,
      typed: null,
      texts: ["Total"],
    },
  ])(
    "keeps a Text only while it has words: $left",
    ({ open, typed, texts }) => {
      const { store } = mountEditor();
      open(store);
      const field = screen.getByRole("textbox", { name: "Title text" });
      if (typed !== null) fireEvent.change(field, { target: { value: typed } });

      fireEvent.keyDown(field, { code: "Escape" });

      expect(screen.queryByRole("textbox", { name: "Title text" })).toBeNull();
      expect(textsOf(store, "title")).toEqual(texts);
    },
  );

  it("keeps a sticky note left empty", () => {
    const { store } = mountEditor();
    fireEvent.keyDown(screen.getByLabelText("Canvas"), { code: "KeyN" });
    drawWith("sticky");

    fireEvent.keyDown(
      screen.getByRole("textbox", { name: "Sticky note text" }),
      { code: "Escape" },
    );

    expect(
      screen.queryByRole("textbox", { name: "Sticky note text" }),
    ).toBeNull();
    expect(textsOf(store, "sticky")).toEqual(["start here", ""]);
  });

  it("leaves only a mark's ink to take the pointer, and a note its whole box", () => {
    const { store } = mountEditor();

    act(() => {
      for (const type of [
        "title",
        "image",
        "rect",
        "oval",
        "line",
        "arrow",
        "pen",
      ] as const)
        store.addNote(type, { type });
    });

    expect(
      Object.fromEntries(
        flow.nodes
          .filter((node) => node.data.note !== null)
          .map((node) => [node.type, node.style?.pointerEvents]),
      ),
    ).toStrictEqual({
      sticky: undefined,
      title: undefined,
      image: undefined,
      rect: "none",
      oval: "none",
      line: "none",
      arrow: "none",
      pen: "none",
    });
  });

  const MARKS = ["rect", "oval", "line", "arrow", "pen"] as const;

  function pressCanvasKey(code: string): void {
    fireEvent.keyDown(screen.getByLabelText("Canvas"), { code });
  }

  // The select tool picks a mark and comment mode comments on it. Anywhere else
  // a press on its line does nothing to it, so the band would only keep the
  // press from what is under it.
  it.each([
    { where: "with the select tool", arm: () => undefined, banded: MARKS },
    {
      where: "with the hand tool",
      arm: () => pressCanvasKey("KeyH"),
      banded: [],
    },
    {
      where: "in comment mode",
      arm: () => pressCanvasKey("KeyC"),
      banded: MARKS,
    },
    {
      where: "on a view-only canvas",
      arm: (store: FixtureCanvasStore) =>
        act(() => store.peer.last.readOnlySnapshot(store.getLatestLayout(), 2)),
      banded: [],
    },
  ])(
    "lays a band over a mark's line only where a press acts on it: $where",
    ({ arm, banded }) => {
      const { store } = mountEditorWithEvents(
        canvasFrameEvents({ commentsEnabled: true }),
      );
      act(() => {
        for (const type of MARKS) store.addNote(type, { type });
      });

      arm(store);

      expect(
        Array.from(
          document.querySelectorAll("[data-id^='note:'] [pointer-events]"),
          (band) => band.closest("[data-id]")?.getAttribute("data-id"),
        ),
      ).toEqual(banded.map((type) => `note:${type}`));
    },
  );

  // A line of no length, or a mark of no width or colour, shows no ink: a
  // comment there is for what is under it. An arrow of no length still paints
  // its head, and a faint colour still shows.
  it.each([
    {
      where: "with the select tool",
      arm: () => undefined,
      banded: [
        "unstroked-box",
        "line-of-no-length",
        "arrow-of-no-length",
        "uncoloured-box",
        "transparent-oval",
        "clear-line",
        "faint-box",
      ],
    },
    {
      where: "in comment mode",
      arm: () => pressCanvasKey("KeyC"),
      banded: ["arrow-of-no-length", "faint-box"],
    },
  ])(
    "bands a mark that shows no ink to be picked, not commented on: $where",
    ({ arm, banded }) => {
      const { store } = mountEditorWithEvents(
        canvasFrameEvents({ commentsEnabled: true }),
      );
      const noLength = { x: 40, y: 40, x2: 40, y2: 40 };
      act(() => {
        store.addNote("unstroked-box", { type: "rect", size: 0 });
        store.addNote("line-of-no-length", { type: "line", ...noLength });
        store.addNote("arrow-of-no-length", { type: "arrow", ...noLength });
        store.addNote("uncoloured-box", { type: "rect", color: "None" });
        store.addNote("transparent-oval", {
          type: "oval",
          color: "transparent",
        });
        store.addNote("clear-line", { type: "line", color: "#ff000000" });
        store.addNote("faint-box", { type: "rect", color: "rgb(0 0 0 / 0.5)" });
      });

      arm();

      expect(
        Array.from(
          document.querySelectorAll("[data-id^='note:'] [pointer-events]"),
          (band) => band.closest("[data-id]")?.getAttribute("data-id"),
        ),
      ).toEqual(banded.map((id) => `note:${id}`));
    },
  );
});

describe("CanvasArtifactEditor revealing a canvas point", () => {
  it("leaves a fullscreen board before centering the spot, since point pins live outside every board", () => {
    let view: CanvasCommentView | null = null;
    mountEditorWithEvents(
      canvasFrameEvents({
        onCanvasView: (next) => {
          view = next;
        },
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Play Home fullscreen" }),
    );
    expect(
      screen.getByRole("button", { name: "Back to canvas" }),
    ).toBeDefined();

    let revealed = false;
    act(() => {
      revealed =
        view?.revealCanvasPin(
          "page-1",
          {
            box: { x: 120, y: 80 },
            stacked: 0,
          },
          null,
        ) ?? false;
    });

    expect(revealed).toBe(true);
    expect(screen.queryByRole("button", { name: "Back to canvas" })).toBeNull();
    // While fullscreen, the flow's own move events are ignored, so setCenter
    // would be snapped back by the controlled viewport; the reveal writes the
    // centered viewport through the controlled state instead. jsdom measures
    // the stage at 0x0, so the centered origin is -point * zoom.
    expect(flow.setCenter).not.toHaveBeenCalled();
    expect(flow.viewport).toEqual({ x: -120 * 0.6, y: -80 * 0.6, zoom: 0.6 });
  });
});

describe("CanvasArtifactEditor where a page's view lands", () => {
  // Where a page's first board's top-left sits on screen once it has landed.
  const landedOn = (board: { x: number; y: number }): FlowViewport => ({
    x: LANDING_VIEW.x - board.x * LANDING_VIEW.zoom,
    y: LANDING_VIEW.y - board.y * LANDING_VIEW.zoom,
    zoom: LANDING_VIEW.zoom,
  });
  const frame = (x: number, y: number) => ({ x, y, w: 640, h: 480 });
  const onPage = (x: number, y: number, page: string) => ({
    ...frame(x, y),
    page,
  });
  const FIRST = "boards/first.html";
  const SECOND = "boards/second.html";
  const ELSEWHERE = "boards/elsewhere.html";
  const ONE_PAGE = [{ id: "page-1", name: "Flow" }];
  const TWO_PAGES = [
    { id: "page-1", name: "Flow" },
    { id: "page-2", name: "Details" },
  ];

  function mountLayout(layout: CanvasFixtureFile): FixtureCanvasStore {
    const store = storeFromFixture(layout);
    mountStore(store);
    return store;
  }
  function mountStore(store: FixtureCanvasStore): void {
    render(
      <TooltipProvider>
        {editorElement(
          store,
          vi.fn<(path: string) => SandboxSource | null>(() => null),
          null,
          { liveSlotBudget: 0 },
        )}
      </TooltipProvider>,
    );
  }
  // A peer's edit, as the layout arrives after the canvas has opened.
  function layoutChanges(store: FixtureCanvasStore, next: CanvasFixtureFile) {
    act(() => {
      store.changeElsewhere(() => snapshotFromFixture(next));
    });
  }
  // A person's pan, which xyflow reports with a real event.
  function personPansTo(viewport: FlowViewport): void {
    act(() => {
      flow.onMoveStart?.(new MouseEvent("mousedown"), viewport);
      flow.onMove?.(new MouseEvent("mousemove"), viewport);
      flow.onMoveEnd?.(new MouseEvent("mouseup"), viewport);
    });
  }
  function showPage(name: string): void {
    openPageMenu();
    fireEvent.click(screen.getByRole("button", { name }));
  }
  const PANNED = { x: -5, y: -6, zoom: 0.6 };

  it("opens on the first board in reading order, not the top-left-most one", () => {
    mountLayout({
      pages: ONE_PAGE,
      boards: { [FIRST]: frame(3000, 2000), [SECOND]: frame(0, 0) },
      notes: {},
      order: [FIRST, SECOND],
    });

    expect(flow.viewport).toEqual(landedOn({ x: 3000, y: 2000 }));
  });

  it("lands each page on its own first board, and restores the view left on a page the person moved", () => {
    mountLayout({
      pages: TWO_PAGES,
      boards: {
        [FIRST]: frame(3000, 2000),
        [ELSEWHERE]: onPage(500, 800, "page-2"),
      },
      notes: {},
      order: [FIRST, ELSEWHERE],
    });
    personPansTo(PANNED);

    showPage("Details");
    expect(flow.viewport).toEqual(landedOn({ x: 500, y: 800 }));

    showPage("Flow");
    expect(flow.viewport).toEqual(PANNED);
  });

  it("lands a page the person never moved on the boards it has by the time it is shown again", () => {
    const store = mountLayout({
      pages: TWO_PAGES,
      boards: {
        [FIRST]: frame(3000, 2000),
        [ELSEWHERE]: onPage(500, 800, "page-2"),
      },
      notes: {},
      order: [FIRST, ELSEWHERE],
    });
    showPage("Details");

    layoutChanges(store, {
      pages: TWO_PAGES,
      boards: {
        [FIRST]: frame(3000, 2000),
        [SECOND]: frame(100, 200),
        [ELSEWHERE]: onPage(500, 800, "page-2"),
      },
      notes: {},
      order: [SECOND, FIRST, ELSEWHERE],
    });
    showPage("Flow");

    expect(flow.viewport).toEqual(landedOn({ x: 100, y: 200 }));
  });

  describe("on a page that was empty when it landed", () => {
    const EMPTY: CanvasFixtureFile = {
      pages: ONE_PAGE,
      boards: {},
      notes: {},
      order: [],
    };
    const firstArrives: CanvasFixtureFile = {
      pages: ONE_PAGE,
      boards: { [FIRST]: frame(1000, 500) },
      notes: {},
      order: [FIRST],
    };

    it("lands on its first board once it arrives, and stays put for a board that comes before it", () => {
      const store = mountLayout(EMPTY);
      expect(flow.viewport).toEqual(landedOn({ x: 0, y: 0 }));

      layoutChanges(store, firstArrives);
      expect(flow.viewport).toEqual(landedOn({ x: 1000, y: 500 }));

      layoutChanges(store, {
        ...firstArrives,
        boards: { ...firstArrives.boards, [SECOND]: frame(0, 0) },
        order: [SECOND, FIRST],
      });
      expect(flow.viewport).toEqual(landedOn({ x: 1000, y: 500 }));
    });

    it("leaves the view where the person put it", () => {
      const store = mountLayout(EMPTY);
      personPansTo(PANNED);

      layoutChanges(store, firstArrives);

      expect(flow.viewport).toEqual(PANNED);
    });
  });

  it("leaves the view alone when a board is added to a page that already has boards", () => {
    const store = mountLayout({
      pages: ONE_PAGE,
      boards: { [FIRST]: frame(3000, 2000) },
      notes: {},
      order: [FIRST],
    });
    const landed = flow.viewport;

    layoutChanges(store, {
      pages: ONE_PAGE,
      boards: { [FIRST]: frame(3000, 2000), [SECOND]: frame(0, 0) },
      notes: {},
      order: [SECOND, FIRST],
    });

    expect(flow.viewport).toEqual(landed);
  });

  it("starts over at the landing when the canvas is opened again", () => {
    const store = mountLayout({
      pages: ONE_PAGE,
      boards: { [FIRST]: frame(3000, 2000) },
      notes: {},
      order: [FIRST],
    });
    personPansTo(PANNED);
    expect(flow.viewport).toEqual(PANNED);

    cleanup();
    mountStore(store);

    expect(flow.viewport).toEqual(landedOn({ x: 3000, y: 2000 }));
  });

  it("lands on the first board of pages that arrive after the canvas opened", () => {
    const store = mountLayout({ pages: [], boards: {}, notes: {}, order: [] });

    layoutChanges(store, {
      pages: ONE_PAGE,
      boards: { [FIRST]: frame(1000, 500) },
      notes: {},
      order: [FIRST],
    });

    expect(flow.viewport).toEqual(landedOn({ x: 1000, y: 500 }));
  });
});

describe("CanvasArtifactEditor zoom menu", () => {
  it("reads the viewport zoom and zooms to a preset", async () => {
    const user = userEvent.setup();
    mountEditor();
    expect(screen.getByRole("button", { name: "60%, zoom" })).toBeDefined();

    await chooseFromZoomMenu(user, /^200%$/);
    expect(flow.zoomTo).toHaveBeenCalledWith(2);
  });

  it("fits only the current page's boards and notes, not an off-page board the live budget still retains", async () => {
    const store = storeFromFixture(file);
    const sourceForBoard = vi.fn<(path: string) => SandboxSource | null>(
      () => null,
    );
    render(
      <TooltipProvider>
        <CanvasArtifactEditor
          artifactId={ARTIFACT_ID}
          store={store}
          user={{ name: "Ada", color: "#112233" }}
          sourceForBoard={sourceForBoard}
          boardFiles={null}
          frameEvents={null}
          liveSlotBudget={2}
          boardByteLengths={null}
        />
      </TooltipProvider>,
    );
    const user = userEvent.setup();

    // Visit Details (the other page's board) once, then leave its page -
    // the live-frame budget keeps it mounted off-page, which is exactly the
    // board Fit must not measure.
    openPageMenu();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Play Specs fullscreen" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Back to canvas" }));
    openPageMenu();
    fireEvent.click(screen.getByRole("button", { name: "Flow" }));

    await chooseFromZoomMenu(user, /^Fit to screen$/);

    expect(flow.getNodesBounds).toHaveBeenCalledOnce();
    const fitted = flow.getNodesBounds.mock.calls[0][0];
    expect(fitted).toEqual(
      expect.arrayContaining([
        `board:${HOME}`,
        `board:${CHECKOUT}`,
        "note:note-1",
      ]),
    );
    expect(fitted).toHaveLength(3);
  });
});

describe("CanvasArtifactEditor reading order jump", () => {
  it("closes the menu once a board is clicked", () => {
    mountEditor();
    openPageMenu();
    const order = screen.getByRole("list", { name: "Board reading order" });
    fireEvent.click(
      within(order).getByRole("button", { name: /^2\s*Checkout$/ }),
    );

    expect(screen.queryByRole("list", { name: "Canvas pages" })).toBeNull();
  });
});

describe("CanvasArtifactEditor wheel settling", () => {
  // Far enough apart that neither ever falls in the other's distance tier by
  // accident; the exact numbers are chosen so one wheel tick (capped at 80px)
  // already flips which board is nearest the viewport centre (see the
  // comment at each `it` for the arithmetic that was checked by hand).
  const NEAR = "boards/near.html";
  const FAR = "boards/far.html";
  const wheelFile: CanvasFixtureFile = {
    pages: [{ id: "page-1", name: "Flow" }],
    boards: {
      [NEAR]: { x: 0, y: 0, w: 100, h: 100 },
      [FAR]: { x: 1200, y: 0, w: 100, h: 100 },
    },
    notes: {},
    order: [NEAR, FAR],
  };

  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe(): void {}
        disconnect(): void {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function mountWheelEditor(): Mounted {
    const store = storeFromFixture(wheelFile);
    const sourceForBoard = vi.fn<(path: string) => SandboxSource | null>(
      () => null,
    );
    render(
      <TooltipProvider>
        <CanvasArtifactEditor
          artifactId={ARTIFACT_ID}
          store={store}
          user={{ name: "Ada", color: "#112233" }}
          sourceForBoard={sourceForBoard}
          boardFiles={null}
          frameEvents={null}
          liveSlotBudget={1}
          boardByteLengths={null}
        />
      </TooltipProvider>,
    );
    return { store, sourceForBoard };
  }

  // The native wheel listener lives on the stage div that holds ReactFlow,
  // one level inside the "Canvas" labelled application region - not on that
  // region itself, which only owns keyboard and focus handling.
  function stageElement(): HTMLElement {
    const pane = screen.getByRole("group", { name: "Canvas pane" });
    const stage = pane.parentElement?.parentElement;
    if (stage === null || stage === undefined)
      throw new Error("could not find the canvas stage");
    return stage;
  }

  // A wheel event only queues its move; the next animation frame applies it.
  function applyWheelFrame(): void {
    act(() => {
      vi.advanceTimersToNextFrame();
    });
  }

  // A zoom gesture reaches React Flow once it has been quiet for 120ms.
  function settleZoomGesture(): void {
    act(() => {
      vi.advanceTimersByTime(120);
    });
  }

  it("keeps the near board live at mount, before any gesture", () => {
    const { sourceForBoard } = mountWheelEditor();
    expect(sourceForBoard).toHaveBeenCalledWith(NEAR);
    expect(sourceForBoard).not.toHaveBeenCalledWith(FAR);
  });

  it("does not re-settle the live set on every wheel pan tick, only once the gesture settles", () => {
    const { sourceForBoard } = mountWheelEditor();
    const stage = stageElement();

    // One capped (80px) horizontal tick already moves the viewport centre
    // from (566.67, 250) to (700, 250) - nearer FAR's centre (1250, 50) than
    // NEAR's (50, 50) by squared distance (342500 vs 462500).
    fireEvent.wheel(stage, { deltaX: 4000, deltaY: 0 });
    expect(sourceForBoard).not.toHaveBeenCalledWith(FAR);

    act(() => {
      vi.advanceTimersByTime(199);
    });
    expect(sourceForBoard).not.toHaveBeenCalledWith(FAR);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(sourceForBoard).toHaveBeenCalledWith(FAR);
  });

  it("restarts the settle timer on each further tick instead of settling mid-gesture", () => {
    const { sourceForBoard } = mountWheelEditor();
    const stage = stageElement();

    fireEvent.wheel(stage, { deltaX: 4000, deltaY: 0 });
    act(() => {
      vi.advanceTimersByTime(150);
    });
    // A second tick before the first settles must push the deadline out
    // again, not let the first timer land on top of the new position.
    fireEvent.wheel(stage, { deltaX: 4000, deltaY: 0 });
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(sourceForBoard).not.toHaveBeenCalledWith(FAR);

    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(sourceForBoard).toHaveBeenCalledWith(FAR);
  });

  it("does not re-settle the live set on every wheel zoom tick either", () => {
    const { sourceForBoard } = mountWheelEditor();
    const stage = stageElement();

    // A maximal zoom-out tick (deltaY clamped to 240) pivoted at the
    // viewport's own origin shrinks the zoom to ~0.292 and moves the centre
    // to (1269.62, 777.22) - nearer FAR (529229) than NEAR (2016322).
    fireEvent.wheel(stage, { deltaY: 4000, ctrlKey: true });
    expect(sourceForBoard).not.toHaveBeenCalledWith(FAR);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(sourceForBoard).toHaveBeenCalledWith(FAR);
  });

  it("cancels the pending settle on a genuine move-start, so that move's own end settles immediately", () => {
    const { sourceForBoard } = mountWheelEditor();
    const stage = stageElement();

    fireEvent.wheel(stage, { deltaX: 4000, deltaY: 0 });
    applyWheelFrame();
    expect(sourceForBoard).not.toHaveBeenCalledWith(FAR);
    const panned = flow.viewport;
    if (panned === null) throw new Error("the canvas never panned");

    act(() => {
      // xyflow reports a real drag starting with a non-null event.
      flow.onMoveStart?.(new MouseEvent("mousedown"), panned);
      flow.onMoveEnd?.(new MouseEvent("mouseup"), panned);
    });

    // Settled immediately, with no 200ms wait.
    expect(sourceForBoard).toHaveBeenCalledWith(FAR);
  });

  it("leaves the pending settle running for a programmatic (null-event) move-start", () => {
    const { sourceForBoard } = mountWheelEditor();
    const stage = stageElement();

    fireEvent.wheel(stage, { deltaX: 4000, deltaY: 0 });
    applyWheelFrame();
    const panned = flow.viewport;
    if (panned === null) throw new Error("the canvas never panned");

    act(() => {
      flow.onMoveStart?.(null, panned);
      flow.onMoveEnd?.(null, panned);
    });
    expect(sourceForBoard).not.toHaveBeenCalledWith(FAR);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(sourceForBoard).toHaveBeenCalledWith(FAR);
  });

  it("leaves the pending settle running for xyflow's synthetic {sync: true} move-start", () => {
    // xyflow's own controlled-viewport sync also starts a move, with a
    // plain `{ sync: true }` object standing in for the event - not an
    // Event instance, and not null either, so a guard that only excludes
    // `null` would wrongly treat it as a real gesture. The library's
    // declared type is `MouseEvent | TouchEvent | null`, so this call goes
    // through Reflect.apply to hand the handler a shape outside that type.
    const { sourceForBoard } = mountWheelEditor();
    const stage = stageElement();

    fireEvent.wheel(stage, { deltaX: 4000, deltaY: 0 });
    applyWheelFrame();
    const panned = flow.viewport;
    if (panned === null) throw new Error("the canvas never panned");
    const onMoveStart = flow.onMoveStart;
    const onMoveEnd = flow.onMoveEnd;
    if (onMoveStart === null || onMoveEnd === null)
      throw new Error("the canvas never wired its move handlers");

    act(() => {
      Reflect.apply(onMoveStart, undefined, [{ sync: true }, panned]);
      Reflect.apply(onMoveEnd, undefined, [{ sync: true }, panned]);
    });
    expect(sourceForBoard).not.toHaveBeenCalledWith(FAR);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(sourceForBoard).toHaveBeenCalledWith(FAR);
  });

  it("keeps the newer viewport and settles its boards when a lagging {sync: true} end replaces the real move-end", () => {
    const { sourceForBoard } = mountWheelEditor();
    const opening = flow.viewport;
    if (opening === null) throw new Error("the canvas never opened");

    // Pan by hand onto FAR without delivering the mouseup's own onMoveEnd:
    // xyflow shares one 0ms end timer across real moves and syncs, so a lagging
    // sync clears the real end timer and delivers only its own `{ sync: true }` end.
    const panned = { x: -400, y: 100, zoom: 0.6 };
    act(() => {
      flow.onMoveStart?.(new MouseEvent("mousedown"), opening);
      flow.onMove?.(new MouseEvent("mousemove"), panned);
    });
    expect(sourceForBoard).not.toHaveBeenCalledWith(FAR);

    const onMove = flow.onMove;
    const onMoveEnd = flow.onMoveEnd;
    if (onMove === null || onMoveEnd === null)
      throw new Error("the canvas never wired its move handlers");
    act(() => {
      Reflect.apply(onMove, undefined, [{ sync: true }, opening]);
      Reflect.apply(onMoveEnd, undefined, [{ sync: true }, opening]);
    });

    expect(flow.viewport).toEqual(panned);
    expect(sourceForBoard).toHaveBeenCalledWith(FAR);
  });

  it("hands React Flow a queued pan when the settle comes before any animation frame", () => {
    // A hidden window or a compositor waiting on the GPU delivers no frame
    // while timers keep running.
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    const { sourceForBoard } = mountWheelEditor();

    fireEvent.wheel(stageElement(), { deltaX: 4000, deltaY: 0 });
    expect(flow.setViewport).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(200);
    });

    // One capped tick pans 80px; the settle picks live boards for that same
    // viewport, so the canvas must be showing it.
    expect(flow.setViewport).toHaveBeenCalledOnce();
    expect(flow.setViewport).toHaveBeenCalledWith({
      ...LANDING_VIEW,
      x: LANDING_VIEW.x - 80,
    });
    expect(sourceForBoard).toHaveBeenCalledWith(FAR);
  });

  it("does not hand React Flow a pan again when the settle follows its frame", () => {
    mountWheelEditor();

    fireEvent.wheel(stageElement(), { deltaX: 40, deltaY: 0 });
    applyWheelFrame();
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(flow.setViewport).toHaveBeenCalledOnce();
  });

  it("cancels the pending settle when the zoom menu is used mid-gesture", () => {
    const { sourceForBoard } = mountWheelEditor();
    const stage = stageElement();

    fireEvent.wheel(stage, { deltaX: 4000, deltaY: 0 });
    fireEvent.pointerDown(screen.getByRole("button", { name: /, zoom$/ }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(screen.getByRole("menuitem", { name: /^Fit to screen$/ }));
    expect(sourceForBoard).not.toHaveBeenCalledWith(FAR);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    // The pane has no size in this harness, so Fit moves nothing and the
    // cancelled wheel settle must not have fired on its own.
    expect(sourceForBoard).not.toHaveBeenCalledWith(FAR);
  });

  describe("one camera move per animation frame", () => {
    // jsdom lays the stage out at the screen's origin.
    it("adds up the wheel events of a frame, each capped on its own, into a single move", () => {
      mountWheelEditor();
      const stage = stageElement();

      fireEvent.wheel(stage, { deltaX: 30, deltaY: 10 });
      fireEvent.wheel(stage, { deltaX: 30, deltaY: -4 });
      // A momentum tail: capped at 80, as it would be arriving alone.
      fireEvent.wheel(stage, { deltaX: 4000, deltaY: 0 });
      expect(flow.setViewport).not.toHaveBeenCalled();

      applyWheelFrame();

      expect(flow.setViewport).toHaveBeenCalledOnce();
      const moved = {
        ...LANDING_VIEW,
        x: LANDING_VIEW.x - 30 - 30 - 80,
        y: LANDING_VIEW.y - 10 + 4,
      };
      expect(flow.setViewport).toHaveBeenCalledWith(moved);
      expect(flow.viewport).toEqual(moved);
    });

    it("zooms about each event's own point, in the order the events came", () => {
      mountWheelEditor();
      const stage = stageElement();

      fireEvent.wheel(stage, {
        deltaY: -100,
        ctrlKey: true,
        clientX: 200,
        clientY: 100,
      });
      fireEvent.wheel(stage, { deltaX: 50, deltaY: 0 });
      fireEvent.wheel(stage, {
        deltaY: -100,
        ctrlKey: true,
        clientX: 400,
        clientY: 300,
      });
      applyWheelFrame();
      settleZoomGesture();

      // Each zoom keeps the canvas point under its pointer where it was.
      const step = Math.exp(0.3);
      const first = {
        x: 200 - (200 - LANDING_VIEW.x) * step,
        y: 100 - (100 - LANDING_VIEW.y) * step,
        zoom: LANDING_VIEW.zoom * step,
      };
      const panned = { ...first, x: first.x - 50 };
      expect(flow.setViewport).toHaveBeenCalledOnce();
      const moved = flow.setViewport.mock.calls[0][0];
      expect(moved.zoom).toBeCloseTo(panned.zoom * step, 10);
      expect(moved.x).toBeCloseTo(400 - (400 - panned.x) * step, 10);
      expect(moved.y).toBeCloseTo(300 - (300 - panned.y) * step, 10);
    });

    it("builds each frame on the last one even while React Flow still reports an older viewport", () => {
      mountWheelEditor();
      const stage = stageElement();
      // React Flow reports a viewport only once React has rendered it; a
      // busy canvas can be frames behind the wheel.
      flow.reportedViewport = LANDING_VIEW;

      fireEvent.wheel(stage, { deltaX: 40, deltaY: 0 });
      applyWheelFrame();
      fireEvent.wheel(stage, { deltaX: 40, deltaY: 0 });
      applyWheelFrame();

      expect(flow.setViewport).toHaveBeenLastCalledWith({
        ...LANDING_VIEW,
        x: LANDING_VIEW.x - 40 - 40,
      });
    });

    it("starts again from React Flow's viewport once another camera move has taken over", () => {
      mountWheelEditor();
      const stage = stageElement();
      fireEvent.wheel(stage, { deltaX: 40, deltaY: 0 });
      applyWheelFrame();

      // A drag pans the canvas somewhere else entirely.
      const dragged = { x: 500, y: 500, zoom: 0.6 };
      act(() => {
        flow.onMoveStart?.(new MouseEvent("mousedown"), dragged);
        flow.onMove?.(new MouseEvent("mousemove"), dragged);
        flow.onMoveEnd?.(new MouseEvent("mouseup"), dragged);
      });
      fireEvent.wheel(stage, { deltaX: 40, deltaY: 0 });
      applyWheelFrame();

      expect(flow.setViewport).toHaveBeenLastCalledWith({
        x: 460,
        y: 500,
        zoom: 0.6,
      });
    });

    it("drops a move still queued when the editor unmounts", () => {
      mountWheelEditor();
      fireEvent.wheel(stageElement(), { deltaX: 40, deltaY: 0 });

      cleanup();
      vi.advanceTimersToNextFrame();

      expect(flow.setViewport).not.toHaveBeenCalled();
    });
  });

  describe("a finger pinch", () => {
    const PINCH_OUT = { x: 40, y: 90, zoom: 0.8 };
    const PINCH_WIDER = { x: 20, y: 80, zoom: 1 };
    // Zoomed out and panned right: FAR is on screen and nearest the centre.
    const TOWARDS_FAR = { x: -300, y: 0, zoom: 0.5 };

    // xyflow reports a touch move with the browser's own TouchEvent.
    function pinchTo(viewport: FlowViewport): void {
      act(() => {
        flow.onMove?.(new TouchEvent("touchmove"), viewport);
      });
    }
    function liftFingers(viewport: FlowViewport): void {
      act(() => {
        flow.onMoveEnd?.(new TouchEvent("touchend"), viewport);
      });
    }
    // The gesture scales React Flow's pane, which holds the boards.
    function zoomLayer(): HTMLElement {
      return screen.getByRole("group", { name: "Canvas pane" });
    }

    it("keeps the viewport React Flow is given until the fingers have been quiet for 120ms, and shows the zoom on the layer meanwhile", () => {
      mountWheelEditor();

      pinchTo(PINCH_OUT);
      applyWheelFrame();
      pinchTo(PINCH_WIDER);
      applyWheelFrame();

      expect(zoomLayer().style.transform).toMatch(/scale\(/);
      expect(flow.viewport).toEqual(LANDING_VIEW);
      expect(flow.setViewport).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(103);
      });
      expect(flow.viewport).toEqual(LANDING_VIEW);

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(flow.setViewport).toHaveBeenCalledOnce();
      expect(flow.viewport).toEqual(PINCH_WIDER);
      expect(zoomLayer().style.transform).toBe("");
    });

    it("keeps a pinch that has stopped changing the zoom on the layer, and a lift of the fingers does not draw it", () => {
      mountWheelEditor();

      pinchTo(PINCH_OUT);
      liftFingers({ ...PINCH_OUT, x: 30 });
      applyWheelFrame();

      expect(flow.viewport).toEqual(LANDING_VIEW);
      expect(zoomLayer().style.transform).toMatch(/scale\(/);

      settleZoomGesture();
      expect(flow.viewport).toEqual({ ...PINCH_OUT, x: 30 });
    });

    it("picks the live boards once the pinch has been quiet for 200ms, not on each move or on the lift", () => {
      const { sourceForBoard } = mountWheelEditor();

      pinchTo({ x: -100, y: 50, zoom: 0.55 });
      applyWheelFrame();
      pinchTo(TOWARDS_FAR);
      applyWheelFrame();
      liftFingers(TOWARDS_FAR);
      expect(sourceForBoard).not.toHaveBeenCalledWith(FAR);

      // The redraw at 120ms does not pick them either.
      settleZoomGesture();
      expect(flow.viewport).toEqual(TOWARDS_FAR);
      expect(sourceForBoard).not.toHaveBeenCalledWith(FAR);

      act(() => {
        vi.advanceTimersByTime(79);
      });
      expect(sourceForBoard).not.toHaveBeenCalledWith(FAR);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(sourceForBoard).toHaveBeenCalledWith(FAR);
    });

    it("picks the live boards where a one-finger pan ended when it follows the pinch before the settle", () => {
      const { sourceForBoard } = mountWheelEditor();
      const pinched = { x: 300, y: 100, zoom: 0.5 };

      pinchTo(pinched);
      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(flow.viewport).toEqual(pinched);

      // Same zoom, no pinch held: the pan goes straight to the viewport.
      pinchTo(TOWARDS_FAR);
      liftFingers(TOWARDS_FAR);
      expect(flow.viewport).toEqual(TOWARDS_FAR);
      act(() => {
        vi.advanceTimersByTime(49);
      });
      expect(sourceForBoard).not.toHaveBeenCalledWith(FAR);

      // The settle runs 200ms after the pinch's last move.
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(sourceForBoard).toHaveBeenCalledWith(FAR);
    });

    it("hands a one-finger pan, with the zoom unchanged and no pinch held, straight to the viewport", () => {
      const { sourceForBoard } = mountWheelEditor();
      const panned = { x: -300, y: 100, zoom: 0.6 };

      pinchTo(panned);

      expect(flow.viewport).toEqual(panned);
      expect(zoomLayer().style.transform).toBe("");
      expect(flow.setViewport).not.toHaveBeenCalled();

      // A pan is settled by its own end, as before.
      liftFingers(panned);
      expect(sourceForBoard).toHaveBeenCalledWith(FAR);
    });

    it("hands a mouse move that changes the zoom straight to the viewport", () => {
      mountWheelEditor();

      act(() => {
        flow.onMove?.(new MouseEvent("mousemove"), PINCH_OUT);
      });

      expect(flow.viewport).toEqual(PINCH_OUT);
      expect(zoomLayer().style.transform).toBe("");
    });
  });
});

describe("CanvasArtifactEditor zoom gestures", () => {
  // The gesture scales what is already drawn and React Flow redraws once, at
  // the end.
  const STEP = Math.exp(0.3);
  const ZOOM_IN = { deltaY: -100, ctrlKey: true, clientX: 200, clientY: 100 };

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function pane(): HTMLElement {
    return screen.getByRole("group", { name: "Canvas pane" });
  }
  // The gesture scales React Flow's pane, which holds the boards, and the
  // overlay layer after it, which holds the cursors and comment pins.
  function overlayLayer(): HTMLElement {
    const element = pane().nextElementSibling;
    if (!(element instanceof HTMLElement))
      throw new Error("could not find the overlay layer");
    return element;
  }
  function transformOf(value: string): {
    x: number;
    y: number;
    scale: number;
  } {
    const match = /^translate\((.+)px, (.+)px\) scale\((.+)\)$/.exec(value);
    if (match === null) throw new Error(`not a layer transform: "${value}"`);
    return {
      x: Number(match[1]),
      y: Number(match[2]),
      scale: Number(match[3]),
    };
  }
  function layerTransform(): { x: number; y: number; scale: number } {
    return transformOf(pane().style.transform);
  }
  function frame(): void {
    act(() => {
      vi.advanceTimersToNextFrame();
    });
  }
  function wait(ms: number): void {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  it("scales the drawn canvas about the pointer and tells React Flow only once the gesture is quiet", () => {
    mountEditor();
    fireEvent.wheel(pane(), ZOOM_IN);
    frame();

    // Scaling about (200, 100) keeps that point of the picture in place.
    const shown = layerTransform();
    expect(shown.scale).toBeCloseTo(STEP, 10);
    expect(shown.x).toBeCloseTo(200 * (1 - STEP), 10);
    expect(shown.y).toBeCloseTo(100 * (1 - STEP), 10);
    expect(pane().style.willChange).toBe("transform");
    expect(overlayLayer().style.transform).toBe(pane().style.transform);
    expect(flow.setViewport).not.toHaveBeenCalled();
    expect(flow.viewport).toEqual(LANDING_VIEW);

    // 120ms after the wheel event, not after the frame that drew it.
    wait(103);
    expect(flow.setViewport).not.toHaveBeenCalled();
    wait(1);

    expect(flow.setViewport).toHaveBeenCalledOnce();
    expect(flow.viewport?.zoom).toBeCloseTo(0.6 * STEP, 10);
    expect(flow.viewport?.x).toBeCloseTo(200 - 140 * STEP, 10);
    // The layer lets go in the render that draws the real viewport.
    expect(pane().style.transform).toBe("");
    expect(pane().style.willChange).toBe("");
    expect(overlayLayer().style.transform).toBe("");
  });

  it.each([
    ["minimum", 4000, 0.05],
    ["maximum", -4000, 4],
  ])(
    "lets go of the layer after a gesture runs into the %s zoom, and after pinching on at it",
    (_limit, deltaY, zoom) => {
      mountEditor();
      for (let step = 0; step < 6; step += 1)
        fireEvent.wheel(pane(), { ...ZOOM_IN, deltaY });
      frame();
      wait(120);
      expect(flow.setViewport).toHaveBeenCalledOnce();
      expect(flow.viewport?.zoom).toBe(zoom);
      expect(pane().style.transform).toBe("");

      // Nothing changes at the limit, so React Flow has nothing to redraw.
      fireEvent.wheel(pane(), { ...ZOOM_IN, deltaY });
      frame();
      wait(120);
      expect(flow.viewport?.zoom).toBe(zoom);
      expect(pane().style.transform).toBe("");
      expect(pane().style.willChange).toBe("");
    },
  );

  it("lets go of the layer when React Flow draws a viewport other than the one it was handed", () => {
    mountEditor();
    fireEvent.wheel(pane(), ZOOM_IN);
    frame();
    // React Flow settles somewhere else: a limit of its own, a rounding.
    flow.reportedViewport = { x: 10, y: 20, zoom: 0.7 };

    wait(120);

    // Kept over a drawing it does not match, the layer would show the
    // canvas transformed twice.
    expect(flow.setViewport).toHaveBeenCalledOnce();
    expect(pane().style.transform).toBe("");
    expect(pane().style.willChange).toBe("");
  });

  it("holds the redraw back for as long as wheel events keep coming", () => {
    mountEditor();
    fireEvent.wheel(pane(), ZOOM_IN);
    wait(100);
    fireEvent.wheel(pane(), ZOOM_IN);
    wait(119);
    expect(flow.setViewport).not.toHaveBeenCalled();
    expect(layerTransform().scale).toBeCloseTo(STEP * STEP, 10);

    wait(1);
    expect(flow.setViewport).toHaveBeenCalledOnce();
    expect(flow.viewport?.zoom).toBeCloseTo(0.6 * STEP * STEP, 10);
  });

  it("carries a pan that joins the gesture on the layer and redraws both together", () => {
    mountEditor();
    fireEvent.wheel(pane(), ZOOM_IN);
    frame();
    const zoomed = layerTransform();

    fireEvent.wheel(pane(), { deltaX: 50, deltaY: -20 });
    frame();

    expect(flow.setViewport).not.toHaveBeenCalled();
    expect(layerTransform().x).toBeCloseTo(zoomed.x - 50, 10);
    expect(layerTransform().y).toBeCloseTo(zoomed.y + 20, 10);

    wait(120);
    expect(flow.setViewport).toHaveBeenCalledOnce();
    expect(flow.viewport?.x).toBeCloseTo(200 - 140 * STEP - 50, 10);
    expect(flow.viewport?.y).toBeCloseTo(
      100 - (100 - LANDING_VIEW.y) * STEP + 20,
      10,
    );
    expect(pane().style.transform).toBe("");
  });

  it("follows React Flow when it draws an earlier pan under a zoom in progress", () => {
    mountEditor();
    // React Flow has yet to draw anything past the starting viewport.
    flow.reportedViewport = LANDING_VIEW;
    fireEvent.wheel(pane(), { deltaX: 40, deltaY: 0 });
    frame();
    fireEvent.wheel(pane(), ZOOM_IN);
    frame();
    // The layer shows the pan too: React Flow has not drawn it.
    expect(layerTransform().x).toBeCloseTo(200 * (1 - STEP) - 40 * STEP, 10);

    // The pan lands. The layer keeps the same picture over the new drawing.
    const panLanded = { ...LANDING_VIEW, x: LANDING_VIEW.x - 40 };
    flow.reportedViewport = panLanded;
    act(() => {
      flow.onMove?.(null, panLanded);
    });

    expect(layerTransform().x).toBeCloseTo(200 * (1 - STEP), 10);
    expect(layerTransform().scale).toBeCloseTo(STEP, 10);
  });

  it("lets go of the layer when the gesture ends where it began, with nothing for React Flow to redraw", () => {
    mountEditor();
    fireEvent.wheel(pane(), ZOOM_IN);
    frame();
    fireEvent.wheel(pane(), { ...ZOOM_IN, deltaY: 100 });
    frame();
    expect(pane().style.willChange).toBe("transform");

    wait(120);

    expect(pane().style.transform).toBe("");
    expect(pane().style.willChange).toBe("");
  });

  it("hands React Flow the zoom on screen before another camera move starts from it", () => {
    mountEditor();
    fireEvent.wheel(pane(), ZOOM_IN);
    frame();

    fireEvent.pointerDown(screen.getByRole("button", { name: /, zoom$/ }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(screen.getByRole("menuitem", { name: /^Fit to screen$/ }));

    expect(flow.setViewport).toHaveBeenCalledOnce();
    expect(flow.setViewport.mock.calls[0][0].zoom).toBeCloseTo(0.6 * STEP, 10);
    expect(flow.setViewport.mock.invocationCallOrder[0]).toBeLessThan(
      flow.getNodesBounds.mock.invocationCallOrder[0],
    );
    expect(pane().style.transform).toBe("");
    // Nothing is left to redraw later.
    wait(200);
    expect(flow.setViewport).toHaveBeenCalledOnce();
  });

  it("redraws nothing for a gesture the editor unmounted under", () => {
    mountEditor();
    fireEvent.wheel(pane(), ZOOM_IN);
    frame();

    cleanup();
    vi.advanceTimersByTime(200);

    expect(flow.setViewport).not.toHaveBeenCalled();
  });

  /** Whether each of the zoom layers is marked as stretched. */
  function stretched(): boolean[] {
    return [pane(), overlayLayer()].map((layer) =>
      layer.hasAttribute(CANVAS_STRETCHED_ATTRIBUTE),
    );
  }
  /** The next frame, and what waits for it. */
  async function presented(): Promise<void> {
    frame();
    await act(() => Promise.resolve());
  }
  /** Zooms, and lets the layers go: the redraw is 120ms after the wheel. */
  function zoomAndLetGo(): void {
    fireEvent.wheel(pane(), ZOOM_IN);
    frame();
    wait(103);
    wait(1);
    expect(pane().style.transform).toBe("");
  }

  it("marks its layers as stretched from the first stretched frame until two frames after they let go", async () => {
    mountEditor();
    fireEvent.wheel(pane(), ZOOM_IN);
    frame();
    expect(stretched()).toEqual([true, true]);

    wait(103);
    wait(1);
    // They let go here, and the stretched pixels are still on the screen.
    expect(pane().style.transform).toBe("");
    expect(stretched()).toEqual([true, true]);
    await presented();
    expect(stretched()).toEqual([true, true]);
    await presented();
    expect(stretched()).toEqual([false, false]);
  });

  it("keeps the mark for a zoom that begins before the last stretch has left the screen", async () => {
    mountEditor();
    zoomAndLetGo();
    await presented();

    fireEvent.wheel(pane(), ZOOM_IN);
    // Its first stretched frame, in which the wait for the last one ends.
    await presented();

    expect(stretched()).toEqual([true, true]);
  });

  it("marks no layer for a pan", () => {
    mountEditor();
    fireEvent.wheel(pane(), { deltaX: 40, deltaY: 20 });
    frame();

    expect(stretched()).toEqual([false, false]);
  });
});

describe("CanvasArtifactEditor wheel moves under fullscreen", () => {
  it("lets go of a zoom in progress when a board goes fullscreen, and comes back to the zoomed view", () => {
    mountEditor();
    const pane = screen.getByRole("group", { name: "Canvas pane" });
    fireEvent.wheel(pane, { deltaY: -100, ctrlKey: true });
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    expect(pane.style.transform).not.toBe("");

    fireEvent.click(
      screen.getByRole("button", { name: "Play Home fullscreen" }),
    );

    // The fullscreen board must not be drawn through the gesture's scale.
    expect(pane.style.transform).toBe("");
    expect(flow.setViewport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Back to canvas" }));
    expect(flow.viewport?.zoom).toBeCloseTo(0.6 * Math.exp(0.3), 10);
  });

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("drops a move queued just before a board went fullscreen, which owns the viewport from then on", () => {
    mountEditor();
    const pane = screen.getByRole("group", { name: "Canvas pane" });
    fireEvent.wheel(pane, { deltaX: 40, deltaY: 0 });

    fireEvent.click(
      screen.getByRole("button", { name: "Play Home fullscreen" }),
    );
    act(() => {
      vi.advanceTimersToNextFrame();
    });

    expect(flow.setViewport).not.toHaveBeenCalled();
  });
});

describe("CanvasArtifactEditor hidden-pane geometry", () => {
  let resizeCallback: (() => void) | null = null;
  let width = 800;
  let height = 600;

  beforeEach(() => {
    width = 800;
    height = 600;
    resizeCallback = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resizeCallback = callback;
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      () => height,
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // The canvas lands on A, so the real (800x600) viewport centres on canvas
  // (416.67, 30), and a collapsed (0x0) one degenerates to a point at its
  // corner, canvas (-250, -470). The real size selects {B, C}; a
  // naively-trusted 0x0 would select {A, B} instead, evicting C and bringing A
  // live, which is what this test watches for.
  const A = "boards/a.html";
  const B = "boards/b.html";
  const C = "boards/c.html";
  const geometryFile: CanvasFixtureFile = {
    pages: [{ id: "page-1", name: "Flow" }],
    boards: {
      [A]: { x: -150, y: -220, w: 100, h: 100 },
      [B]: { x: 183, y: 33, w: 100, h: 100 },
      [C]: { x: 520, y: 285, w: 100, h: 100 },
    },
    notes: {},
    order: [A, B, C],
  };

  function mountGeometryEditor(): Mounted {
    const store = storeFromFixture(geometryFile);
    const sourceForBoard = vi.fn<(path: string) => SandboxSource | null>(
      () => null,
    );
    render(
      <TooltipProvider>
        <CanvasArtifactEditor
          artifactId={ARTIFACT_ID}
          store={store}
          user={{ name: "Ada", color: "#112233" }}
          sourceForBoard={sourceForBoard}
          boardFiles={null}
          frameEvents={null}
          liveSlotBudget={2}
          boardByteLengths={null}
        />
      </TooltipProvider>,
    );
    return { store, sourceForBoard };
  }

  it("keeps the real-size selection resident through a hide, a stale 0x0 remeasure on reveal, and the real remeasure after", () => {
    const { sourceForBoard } = mountGeometryEditor();
    // Before the first ResizeObserver measurement ever lands, `size` starts
    // at {0, 0} like any other render - there is no prior real size for
    // the guard to preserve yet, so A is expectedly requested once during
    // that very first paint. What matters from here on is that the editor
    // settles on {B, C} and stays there.
    expect(sourceForBoard).toHaveBeenCalledWith(B);
    expect(sourceForBoard).toHaveBeenCalledWith(C);
    sourceForBoard.mockClear();

    // The pane is hidden with display:none, which jsdom's layout has no
    // notion of; the only observable effect here is the size this editor
    // measures collapsing to 0x0. Unguarded, this would select {B, A} -
    // evicting C and requesting A.
    width = 0;
    height = 0;
    act(() => {
      resizeCallback?.();
    });
    expect(sourceForBoard).not.toHaveBeenCalled();

    // Revealed, but the observer's own first callback still catches the
    // pane mid-layout at 0x0 - a stale reading that must not be trusted
    // either.
    act(() => {
      resizeCallback?.();
    });
    expect(sourceForBoard).not.toHaveBeenCalled();

    // The real post-layout measurement finally arrives, back to the exact
    // size at mount: the same two boards stay resident, nothing is evicted
    // or re-requested.
    width = 800;
    height = 600;
    act(() => {
      resizeCallback?.();
    });
    expect(sourceForBoard).not.toHaveBeenCalled();
  });
});

describe("an expanded canvas is the same editor the tile rendered", () => {
  interface Expandable {
    readonly store: FixtureCanvasStore;
    readonly frameEvents: CanvasFrameEvents | null;
    readonly viewOnly: boolean;
  }

  function mountExpandable(overrides: Partial<Expandable>): FixtureCanvasStore {
    const options: Expandable = {
      store: storeFromFixture(file),
      frameEvents: null,
      viewOnly: false,
      ...overrides,
    };
    render(
      <TooltipProvider>
        <CanvasArtifactEditor
          artifactId={ARTIFACT_ID}
          store={options.store}
          user={{ name: "Ada", color: "#112233" }}
          sourceForBoard={() => null}
          boardFiles={null}
          frameEvents={options.frameEvents}
          liveSlotBudget={0}
          boardByteLengths={null}
          viewOnly={options.viewOnly}
        />
      </TooltipProvider>,
    );
    return options.store;
  }

  function expandCanvas(): HTMLElement {
    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    return screen.getByRole("dialog", { name: "Canvas" });
  }

  /** Every control the toolbar offers, bar the pair that raise and lower it. */
  function controlNames(scope: HTMLElement): string[] {
    return within(scope)
      .getAllByRole("button")
      .map((control) => control.getAttribute("aria-label") ?? "")
      .filter((name) => name !== "" && name !== "Expand" && name !== "Close");
  }

  function pageMenuNames(scope: HTMLElement): string {
    return String(
      within(scope).getByRole("button", { name: "Pages" }).textContent,
    );
  }

  afterEach(() => {
    act(() => useCanvasSelectionStore.getState().clear());
  });

  describe("presence", () => {
    it("shows a collaborator's cursor on the expanded canvas", () => {
      const store = mountExpandable({});
      const dialog = expandCanvas();

      act(() =>
        store.peer.last.cursors([
          {
            page: "page-1",
            x: 10,
            y: 20,
            user: { name: "Grace", color: "#aabbcc" },
          },
        ]),
      );

      expect(within(dialog).getByText("Grace")).toBeTruthy();
    });

    it("publishes the reader's own pointer from the expanded canvas, and takes it back when it leaves", () => {
      const store = mountExpandable({});
      const pane = within(expandCanvas()).getByRole("group", {
        name: "Canvas pane",
      });

      fireEvent.pointerMove(pane, { clientX: 40, clientY: 50 });
      expect(store.peer.last.sent).toMatchObject([
        { kind: "presence.cursor", page: "page-1", user: { name: "Ada" } },
      ]);

      fireEvent.pointerLeave(pane);
      expect(store.peer.last.sent.at(-1)).toMatchObject({
        kind: "presence.cursor.clear",
      });
    });
  });

  describe("the frame events the tile passed in", () => {
    it("renders the tile's toolbar controls in the expanded toolbar and runs them", () => {
      const toggled = vi.fn();
      mountExpandable({
        frameEvents: canvasFrameEvents({
          commentsEnabled: true,
          renderToolbarControls: () => (
            <button type="button" onClick={toggled}>
              Comments
            </button>
          ),
        }),
      });
      const dialog = expandCanvas();

      fireEvent.click(within(dialog).getByRole("button", { name: "Comments" }));

      expect(toggled).toHaveBeenCalledTimes(1);
    });

    it("arms comment mode from the expanded canvas on the one registered view", () => {
      const onCanvasView = vi.fn<(view: CanvasCommentView | null) => void>();
      mountExpandable({
        frameEvents: canvasFrameEvents({ commentsEnabled: true, onCanvasView }),
      });
      const dialog = expandCanvas();
      const lastView = (): CanvasCommentView | null =>
        onCanvasView.mock.calls.at(-1)?.[0] ?? null;
      expect(lastView()?.commenting).toBe(false);

      fireEvent.keyDown(within(dialog).getByLabelText("Canvas"), {
        code: "KeyC",
      });

      expect(lastView()?.commenting).toBe(true);
    });
  });

  describe("the view it publishes", () => {
    it("names a board without a file in its order, but not among the drawn ones", () => {
      const onCanvasView = vi.fn<(view: CanvasCommentView | null) => void>();
      render(
        <TooltipProvider>
          <CanvasArtifactEditor
            artifactId={ARTIFACT_ID}
            store={storeFromFixture(file)}
            user={{ name: "Ada", color: "#112233" }}
            sourceForBoard={() => null}
            boardFiles={new Set([HOME, DETAILS])}
            frameEvents={canvasFrameEvents({
              commentsEnabled: true,
              onCanvasView,
            })}
            liveSlotBudget={0}
            boardByteLengths={null}
          />
        </TooltipProvider>,
      );

      const view = onCanvasView.mock.calls.at(-1)?.[0];
      expect(view?.order).toContain(CHECKOUT);
      expect(view?.drawn).toEqual({
        pages: ["page-1", "page-2"],
        boards: [HOME, DETAILS],
      });
    });
  });

  describe("the Pages popover", () => {
    it("opens inside the raised surface and takes the first Escape, leaving the second to lower the surface", async () => {
      const user = userEvent.setup();
      mountExpandable({});
      const dialog = expandCanvas();

      await user.click(within(dialog).getByRole("button", { name: "Pages" }));
      const pages = screen.getByRole("list", { name: "Canvas pages" });
      expect(dialog.contains(pages)).toBe(true);

      await user.keyboard("{Escape}");
      expect(screen.queryByRole("list", { name: "Canvas pages" })).toBeNull();
      expect(screen.getByRole("dialog", { name: "Canvas" })).toBeTruthy();

      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  describe("continuity", () => {
    it("is never unmounted by expanding or collapsing, and carries the reader's state both ways", () => {
      const mounted = vi.fn();
      function MountProbe(): ReactNode {
        useEffect(() => {
          mounted();
        }, []);
        return null;
      }
      mountExpandable({
        frameEvents: canvasFrameEvents({
          renderToolbarControls: () => <MountProbe />,
        }),
      });
      fireEvent.click(screen.getByRole("button", { name: "Hand (H)" }));

      const dialog = expandCanvas();
      expect(
        within(dialog)
          .getByRole("button", { name: "Hand (H)" })
          .getAttribute("aria-pressed"),
      ).toBe("true");
      fireEvent.click(within(dialog).getByRole("button", { name: "Pages" }));
      const details = screen.getByRole("button", { name: "Details" });
      expect(dialog.contains(details)).toBe(true);
      fireEvent.click(details);
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Rectangle (R)" }),
      );
      fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(pageMenuNames(document.body)).toBe("Details");
      expect(
        screen
          .getByRole("button", { name: "Rectangle (R)" })
          .getAttribute("aria-pressed"),
      ).toBe("true");
      // The toolbar is part of the editor, so a rebuilt editor would mount it again.
      expect(mounted).toHaveBeenCalledTimes(1);
    });
  });

  describe("the gates", () => {
    it("offers a view-only canvas exactly the controls inline and expanded, and no way to edit a note", () => {
      mountExpandable({ viewOnly: true });
      const inline = controlNames(document.body);

      const dialog = expandCanvas();

      expect(controlNames(dialog)).toEqual(inline);
      expect(
        within(dialog).queryByRole("button", { name: "Rectangle (R)" }),
      ).toBeNull();
      fireEvent.doubleClick(within(dialog).getByText("start here"));
      expect(
        within(dialog).queryByRole("textbox", { name: "Sticky note text" }),
      ).toBeNull();
    });

    it("refuses comment mode on a canvas that cannot take comments, expanded or not", () => {
      const onCanvasView = vi.fn<(view: CanvasCommentView | null) => void>();
      mountExpandable({
        frameEvents: canvasFrameEvents({
          commentsEnabled: false,
          onCanvasView,
        }),
      });
      const dialog = expandCanvas();

      fireEvent.keyDown(within(dialog).getByLabelText("Canvas"), {
        code: "KeyC",
      });

      expect(onCanvasView.mock.calls.at(-1)?.[0]?.commenting).toBe(false);
    });

    it("keeps a view-only canvas from selecting a note", () => {
      mountExpandable({ viewOnly: true });
      expandCanvas();

      streamChanges([{ type: "select", id: "note:note-1", selected: true }]);

      expect(flow.nodes.find(({ id }) => id === "note:note-1")?.selected).toBe(
        false,
      );
    });
  });
});
