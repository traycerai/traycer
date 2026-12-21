import { act, cleanup, render } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NodeChange } from "@xyflow/react";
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
    ReactFlow: ({ nodes, onNodesChange, onInit, children }: FlowProps) => {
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
      return (
        <div
          className="react-flow__pane"
          role="group"
          aria-label="Canvas workspace"
        >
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
});
