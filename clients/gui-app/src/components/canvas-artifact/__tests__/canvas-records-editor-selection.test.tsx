import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useEffect, type ComponentType, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NodeChange, NodeProps } from "@xyflow/react";
import {
  canvasSnapshot,
  createCanvasStreamClient,
} from "./canvas-records-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { CanvasFlowNode } from "../canvas-node-context";
import { CanvasArtifactEditor } from "../canvas-artifact-editor";
import type { CanvasLayoutStorePort } from "../canvas-layout-store";
import type { CanvasStreamClient } from "../records-canvas-layout-store";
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
      const noteNodes = nodes.map((node) => {
        if (!node.data.note || !node.type) return null;
        const NoteNode = nodeTypes[node.type];
        return (
          <NoteNode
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
          {noteNodes}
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

let liveStore: CanvasLayoutStorePort | null = null;

function LiveEditor({ client }: { readonly client: CanvasStreamClient }) {
  const store = useRecordsCanvasLayout(client, "epic-1", "art-1");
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

afterEach(() => {
  cleanup();
  mockFlow.nodes = [];
  mockFlow.onNodesChange = null;
});

describe("the Records canvas editor across a held reconnect", () => {
  it("restores board and note selection after a held reconnect without accepting offline edits", () => {
    const { client, sessions } = createCanvasStreamClient();
    render(
      <TooltipProvider>
        <LiveEditor client={client} />
      </TooltipProvider>,
    );

    expect(sessions).toHaveLength(1);
    expect(sessions[0].method).toBe("canvas.subscribe");
    expect(sessions[0].params).toEqual({
      epicId: "epic-1",
      artifactId: "art-1",
    });
    act(() => sessions[0].emit(canvasSnapshot("Project flow", false)));

    const boardId = "board:boards/overview.html";
    const noteId = "note:n1";
    expect(node(boardId).selected).toBe(false);
    expect(node(noteId).selected).toBe(false);
    selectNodes([boardId, noteId]);
    expect(node(boardId).selected).toBe(true);
    expect(node(noteId).selected).toBe(true);

    act(() => sessions[0].transition("reconnecting", "held", null));
    expect(sessions).toHaveLength(1);
    expect(mountedStore().getSnapshot().readOnly).toBe(true);
    expect(node(boardId).selected).toBe(false);
    expect(node(noteId).selected).toBe(false);

    act(() => sessions[0].emit(canvasSnapshot("Straggler snapshot", false)));
    expect(mountedStore().getSnapshot().readOnly).toBe(true);
    expect(node(boardId).selected).toBe(false);
    expect(node(noteId).selected).toBe(false);

    mountedStore().renameBoard("boards/overview.html", "blocked during hold");
    expect(sessions[0].sent).toHaveLength(0);

    act(() => sessions[0].transition("open", "continued", null));
    expect(sessions).toHaveLength(1);
    expect(mountedStore().getSnapshot().readOnly).toBe(false);
    expect(node(boardId).selected).toBe(true);
    expect(node(noteId).selected).toBe(true);

    mountedStore().renameBoard(
      "boards/overview.html",
      "allowed after continued open",
    );
    expect(sessions[0].sent).toMatchObject([
      {
        kind: "setBoardMetadata",
        boardPath: "boards/overview.html",
        patch: { title: "allowed after continued open" },
      },
    ]);
  });
  it("keeps both drafts through two brief disconnects without replaying edits", () => {
    const { client, sessions } = createCanvasStreamClient();
    const tree = (source: CanvasStreamClient) => (
      <TooltipProvider>
        <LiveEditor client={source} />
      </TooltipProvider>
    );
    const view = render(tree(client));
    const session = sessions[0];
    act(() => session.emit(canvasSnapshot("Project flow", false)));
    const edit = (text: string) => {
      fireEvent.doubleClick(
        screen.getByRole("button", { name: "Edit sticky note" }),
      );
      const editor = screen.getByRole("textbox", { name: "Sticky note text" });
      fireEvent.change(editor, { target: { value: text } });
      return editor;
    };
    const draft = () =>
      screen.getByRole("textbox", { name: "Unsaved note text" });
    const first = edit("First unsent note");
    act(() => session.setHostAttached(false));
    expect(
      screen.queryByRole("textbox", { name: "Sticky note text" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit sticky note" }),
    ).toBeNull();
    fireEvent.blur(first);
    expect(screen.getByRole("alert").textContent).toContain(
      "Note changes weren’t saved",
    );
    expect(draft()).toHaveProperty("readOnly", true);
    expect(draft()).toHaveProperty("value", "First unsent note");
    expect(session.sent).toEqual([]);
    act(() => session.setHostAttached(true));
    expect(session.sent).toEqual([]);

    const second = edit("Second unsent note");
    act(() => {
      session.setHostAttached(false);
      fireEvent.blur(second);
    });
    expect(mountedStore().getSnapshot().readOnly).toBe(true);
    expect(draft()).toHaveProperty("value", "Second unsent note");
    expect(session.sent).toEqual([]);
    act(() => session.setHostAttached(true));
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss unsaved note" }),
    );
    expect(draft()).toHaveProperty("value", "First unsent note");
    expect(sessions).toHaveLength(1);
    expect(session.sent).toEqual([]);

    fireEvent.blur(edit("Deliberate new edit"));
    expect(session.sent).toMatchObject([
      {
        kind: "updateNote",
        noteId: "n1",
        patch: { text: "Deliberate new edit" },
      },
    ]);
    act(() => session.emit(canvasSnapshot("View only", true)));
    expect(session.sent).toHaveLength(1);
    const replacement = createCanvasStreamClient();
    view.rerender(tree(replacement.client));
    expect(session.attachmentListenerCount()).toBe(0);
    act(() =>
      replacement.sessions[0].emit(canvasSnapshot("Replacement", false)),
    );
    expect(
      screen.queryByRole("textbox", { name: "Unsaved note text" }),
    ).toBeNull();
    expect(replacement.sessions[0].sent).toEqual([]);
  });
});
