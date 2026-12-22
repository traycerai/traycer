import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useEffect, type ComponentType, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NodeChange, NodeProps } from "@xyflow/react";
import {
  canvasSnapshot,
  createCanvasStreamClient,
} from "./canvas-records-test-support";
import { canvasTask } from "./canvas-task-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { CanvasFlowNode } from "../canvas-node-context";
import { CanvasArtifactEditor } from "../canvas-artifact-editor";
import type { CanvasLayoutStorePort } from "../canvas-layout-store";
import { useRecordsCanvasLayout } from "../use-canvas-layout";

interface FlowInstance {
  readonly screenToFlowPosition: (point: { x: number; y: number }) => {
    x: number;
    y: number;
  };
  readonly zoomTo: (zoom: number) => void;
  readonly setCenter: (x: number, y: number, options: object) => void;
  readonly fitView: (options: object) => void;
  readonly setViewport: (viewport: {
    readonly x: number;
    readonly y: number;
    readonly zoom: number;
  }) => Promise<boolean>;
}

interface FlowProps {
  readonly nodes: CanvasFlowNode[];
  readonly nodeTypes: Readonly<
    Record<string, ComponentType<NodeProps<CanvasFlowNode>>>
  >;
  readonly onNodesChange: (changes: NodeChange<CanvasFlowNode>[]) => void;
  readonly onInit: (flow: FlowInstance) => void;
  readonly children: ReactNode;
}

const mockFlow = vi.hoisted(() => ({
  nodes: [] as CanvasFlowNode[],
  onNodesChange: null as
    | ((changes: NodeChange<CanvasFlowNode>[]) => void)
    | null,
}));

vi.mock("@xyflow/react", async () => {
  const { useEffect } = await import("react");
  return {
    ReactFlow: ({
      nodes,
      nodeTypes,
      onNodesChange,
      onInit,
      children,
    }: FlowProps) => {
      useEffect(() => {
        mockFlow.nodes = nodes;
        mockFlow.onNodesChange = onNodesChange;
      }, [nodes, onNodesChange]);
      useEffect(() => {
        onInit({
          screenToFlowPosition: (point) => point,
          zoomTo: () => undefined,
          setCenter: () => undefined,
          fitView: () => undefined,
          setViewport: () => Promise.resolve(true),
        });
      }, [onInit]);
      const renderedNodes = nodes.map((node) => {
        if (!node.type) return null;
        const FlowNode = nodeTypes[node.type];
        return (
          <FlowNode
            key={node.id}
            id={node.id}
            type={node.type}
            data={node.data}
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
        );
      });
      return (
        <div
          className="react-flow__pane"
          role="group"
          aria-label="Canvas workspace"
        >
          {renderedNodes}
          {children}
        </div>
      );
    },
    Background: () => null,
    NodeResizer: () => null,
    NodeToolbar: (props: { readonly children: ReactNode }) => props.children,
    Position: { Top: "top" },
    useStore: <T,>(selector: (state: { transform: number[] }) => T): T =>
      selector({ transform: [0, 0, 1] }),
  };
});

vi.mock("@/lib/registries/epic-session-registry", async (original) => ({
  ...(await original<
    typeof import("@/lib/registries/epic-session-registry")
  >()),
  ...(await import("./canvas-task-test-support")).canvasTaskRegistry,
}));

let liveStore: CanvasLayoutStorePort | null = null;

function LiveEditor() {
  const store = useRecordsCanvasLayout("epic-1", "art-1")?.store ?? null;
  useEffect(() => {
    liveStore = store;
    return () => {
      liveStore = null;
    };
  }, [store]);
  if (store === null) return <div role="status">Opening canvas…</div>;
  return (
    <CanvasArtifactEditor
      artifactId="art-1"
      store={store}
      awareness={null}
      user={{ name: "Ada", color: "#112233" }}
      sourceForBoard={() => null}
      boardFiles={null}
      frameEvents={null}
      liveSlotBudget={0}
      boardByteLengths={null}
    />
  );
}

function mountedStore(): CanvasLayoutStorePort {
  if (liveStore === null) throw new Error("Missing live canvas store");
  return liveStore;
}

function node(id: string): CanvasFlowNode {
  const found = mockFlow.nodes.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`missing canvas node ${id}`);
  return found;
}

function selectNodes(ids: readonly string[]): void {
  const onNodesChange = mockFlow.onNodesChange;
  if (onNodesChange === null)
    throw new Error("Canvas did not mount React Flow");
  act(() => {
    onNodesChange(
      ids.map(
        (id) =>
          ({
            type: "select",
            id,
            selected: true,
          }) satisfies NodeChange<CanvasFlowNode>,
      ),
    );
  });
}

function mountEditor(minor: number) {
  const stream = createCanvasStreamClient(minor);
  canvasTask.serve({ hostId: "computer", client: stream.client });
  render(
    <TooltipProvider>
      <LiveEditor />
    </TooltipProvider>,
  );
  act(() => stream.sessions[0].emit(canvasSnapshot("Project flow", false)));
  return stream;
}

function editNote(): HTMLElement {
  fireEvent.doubleClick(
    screen.getByRole("button", { name: "Edit sticky note" }),
  );
  return screen.getByRole("textbox", { name: "Sticky note text" });
}

function typeInNote(text: string): HTMLElement {
  const editor = editNote();
  fireEvent.change(editor, { target: { value: text } });
  return editor;
}

const BOARD_ID = "board:boards/overview.html";
const NOTE_ID = "note:n1";

beforeEach(() => canvasTask.reset());
afterEach(() => {
  cleanup();
  mockFlow.nodes = [];
  mockFlow.onNodesChange = null;
});

describe("the Records canvas editor when its peer drops or changes", () => {
  it("keeps the selection and the text being typed, and sends it once to the next peer", () => {
    const { sessions } = mountEditor(1);
    selectNodes([BOARD_ID, NOTE_ID]);
    const editor = typeInNote("Typed as the peer drops");

    act(() => canvasTask.serve(null));
    expect(mountedStore().getSnapshot().readOnly).toBe(false);
    const pool = createCanvasStreamClient(1);
    act(() => canvasTask.serve({ hostId: "pool", client: pool.client }));
    act(() => pool.sessions[0].emit(canvasSnapshot("Project flow", false)));
    expect(node(BOARD_ID).selected).toBe(true);
    expect(node(NOTE_ID).selected).toBe(true);
    expect(document.activeElement).toBe(editor);
    expect(editor).toHaveProperty("value", "Typed as the peer drops");

    fireEvent.blur(editor);
    expect(pool.sessions[0].sent).toMatchObject([
      {
        kind: "updateNote",
        noteId: "n1",
        patch: { text: "Typed as the peer drops" },
        editSeq: 1,
      },
    ]);
    expect(sessions[0].sent).toEqual([]);
  });

  it("shows an edit made during a drop at once, and sends it once after the reconnect", () => {
    const { sessions } = mountEditor(1);
    const [session] = sessions;
    act(() => session.transition("reconnecting", null, null));
    fireEvent.blur(typeInNote("Written offline"));
    expect(screen.getByText("Written offline")).toBeTruthy();
    expect(session.sent).toEqual([]);

    act(() => session.transition("open", null, null));
    act(() => session.emit(canvasSnapshot("Project flow", false)));
    act(() => session.emit(canvasSnapshot("Project flow", false)));
    expect(screen.getByText("Written offline")).toBeTruthy();
    expect(session.sent).toMatchObject([
      { kind: "updateNote", patch: { text: "Written offline" } },
    ]);
    expect(sessions).toHaveLength(1);
  });

  it("keeps the text being typed when the stream ends for good, for the next peer", () => {
    const { sessions } = mountEditor(1);
    typeInNote("Typed as the sign-in expired");
    act(() =>
      sessions[0].transition("closed", null, {
        kind: "fatalError",
        details: {
          code: "UNAUTHORIZED",
          reason: "expired",
          incompatibleMethods: null,
          upgradeGuidance: null,
          doorReason: "token_expired",
        },
        signInVerdict: null,
      }),
    );
    expect(mountedStore().getSnapshot().readOnly).toBe(true);
    expect(
      screen.queryByRole("textbox", { name: "Sticky note text" }),
    ).toBeNull();
    expect(screen.getByText("Typed as the sign-in expired")).toBeTruthy();

    const next = createCanvasStreamClient(1);
    act(() => canvasTask.serve({ hostId: "computer", client: next.client }));
    act(() => next.sessions[0].emit(canvasSnapshot("Project flow", false)));
    expect(next.sessions[0].sent).toMatchObject([
      { kind: "updateNote", patch: { text: "Typed as the sign-in expired" } },
    ]);
  });

  it("does not clear a collaborator's text when an untouched note is left after a reconnect", () => {
    const { sessions } = mountEditor(1);
    const [session] = sessions;
    const emitNote = (text: string | undefined) => {
      const frame = canvasSnapshot("Project flow", false);
      if (text === undefined) delete frame.snapshot.notes.n1.text;
      else frame.snapshot.notes.n1.text = text;
      session.emit(frame);
    };
    act(() => emitNote(undefined));
    const untouched = editNote();
    expect(untouched).toHaveProperty("value", "");
    act(() => {
      session.transition("reconnecting", null, null);
      session.transition("open", null, null);
    });
    act(() => emitNote("Ready"));
    fireEvent.blur(untouched);
    expect(session.sent).toEqual([]);
    expect(screen.getByText("Ready")).toBeTruthy();

    fireEvent.blur(typeInNote(""));
    expect(session.sent).toMatchObject([
      { kind: "updateNote", noteId: "n1", patch: { text: "" }, auto: false },
    ]);
  });

  it("is read-only while a computer that speaks only 1.0 is away, and restores the selection", () => {
    const { sessions } = mountEditor(0);
    selectNodes([BOARD_ID, NOTE_ID]);
    act(() => sessions[0].transition("reconnecting", "held", null));
    act(() => sessions[0].emit(canvasSnapshot("Straggler snapshot", false)));
    expect(mountedStore().getSnapshot().readOnly).toBe(true);
    expect(node(BOARD_ID).selected).toBe(false);
    expect(node(NOTE_ID).selected).toBe(false);
    mountedStore().moveItems(
      [{ boardPath: "boards/overview.html", x: 45, y: 55 }],
      [],
    );

    act(() => sessions[0].transition("open", "continued", null));
    expect(mountedStore().getSnapshot().readOnly).toBe(false);
    expect(node(BOARD_ID).selected).toBe(true);
    expect(node(NOTE_ID).selected).toBe(true);
    expect(sessions[0].sent).toEqual([]);
  });
});
