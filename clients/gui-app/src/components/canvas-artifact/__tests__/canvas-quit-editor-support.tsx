import { expect, vi } from "vitest";
import "fake-indexeddb/auto";
import "../../../../__tests__/test-browser-apis";
import {
  createElement as el,
  useLayoutEffect,
  type ComponentType,
  type ReactNode,
} from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { NodeProps } from "@xyflow/react";
import type { CanvasFlowNode } from "../canvas-node-context";
import { useRecordsCanvasLayout } from "../use-canvas-layout";
import {
  canvasSnapshot,
  createCanvasStreamClient,
} from "./canvas-records-test-support";
import type {
  CanvasStreamClient,
  RecordsCanvasLayoutStore,
} from "../records-canvas-layout-store";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QuitInterceptBridge } from "@/components/layout/bridges/quit-intercept-bridge";

// Only the geometry is simulated. The real editor renders its nodes inside
// this pane and handles the focused note's blur on detachment.
vi.mock("@xyflow/react", async () => {
  const { createElement, useEffect } = await import("react");
  return {
    ReactFlow: ({
      nodes,
      nodeTypes,
      onInit,
      children,
    }: {
      nodes: CanvasFlowNode[];
      nodeTypes: Readonly<
        Record<string, ComponentType<NodeProps<CanvasFlowNode>>>
      >;
      onInit: (flow: object) => void;
      children: ReactNode;
    }) => {
      useEffect(
        () =>
          onInit({
            screenToFlowPosition: (point: object) => point,
            zoomTo: () => undefined,
            setCenter: () => undefined,
            fitView: () => undefined,
            setViewport: () => Promise.resolve(true),
          }),
        [onInit],
      );
      return createElement(
        "div",
        {
          className: "react-flow__pane",
          role: "group",
          "aria-label": "Canvas workspace",
        },
        ...nodes.flatMap((node) =>
          node.type
            ? [
                createElement(nodeTypes[node.type], {
                  key: node.id,
                  id: node.id,
                  type: node.type,
                  data: node.data,
                  selected: node.selected ?? false,
                  dragging: false,
                  zIndex: node.zIndex ?? 0,
                  selectable: true,
                  deletable: false,
                  draggable: true,
                  isConnectable: false,
                  positionAbsoluteX: node.position.x,
                  positionAbsoluteY: node.position.y,
                }),
              ]
            : [],
        ),
        children,
      );
    },
    Background: () => null,
    NodeResizer: () => null,
    NodeToolbar: ({ children }: { children: ReactNode }) => children,
    Position: { Top: "top" },
    useStore: <T,>(selector: (value: { transform: number[] }) => T) =>
      selector({ transform: [0, 0, 1] }),
  };
});

const { CanvasArtifactEditor } = await import("../canvas-artifact-editor");
export function mountCanvasQuitEditor(epicId: string) {
  const mounted: { current: RecordsCanvasLayoutStore | null } = {
    current: null,
  };
  function Editor({ client }: { client: CanvasStreamClient }) {
    const store = useRecordsCanvasLayout(client, epicId, "art-1", {
      retain: null,
      hostId: "test-host",
      editorId: "tile-B",
      identity: "owner-one",
      generation: null,
      viewOnly: false,
      owner: () => "owner-one",
    });
    useLayoutEffect(() => {
      mounted.current = store;
      return () => {
        mounted.current = null;
      };
    }, [store]);
    if (!store) return null;
    return el(CanvasArtifactEditor, {
      artifactId: "art-1",
      store,
      awareness: null,
      user: { name: "Ada", color: "#112233" },
      sourceForBoard: () => null,
      boardFiles: null,
      frameEvents: null,
      liveSlotBudget: 0,
      boardByteLengths: null,
    });
  }
  const live = () => {
    if (!mounted.current) throw new Error("Missing B store");
    return mounted.current;
  };
  const exit = render(el(QuitInterceptBridge));
  const { client, sessions } = createCanvasStreamClient();
  const editor = render(
    el(
      EpicViewTabContext.Provider,
      { value: "tab-B" },
      el(TooltipProvider, null, el(Editor, { client })),
    ),
  );
  const stream = sessions[0];
  const original = canvasSnapshot("Project flow", false);
  if (original.kind !== "snapshot") throw new Error("Expected canvas snapshot");
  act(() => stream.emit(original));
  const text = () => live().getLatestLayout().notes.n1.text;

  return {
    text,
    readOnly: () => live().getSnapshot().readOnly,
    visibleNote: (draft: string) => screen.getByText(draft),
    editAndDetach(draft: string) {
      fireEvent.doubleClick(
        within(
          screen.getByRole("group", { name: "Canvas workspace" }),
        ).getByRole("button", { name: "Edit sticky note" }),
      );
      const input = screen.getByRole("textbox", { name: "Sticky note text" });
      expect(document.activeElement).toBe(input);
      const blurred = vi.fn();
      input.addEventListener("blur", blurred);
      fireEvent.change(input, { target: { value: draft } });
      act(() => stream.setHostAttached(false));
      expect(blurred).toHaveBeenCalledOnce();
    },
    get sent() {
      return stream.sent;
    },
    get closed() {
      return stream.closed;
    },
    get hostAttached() {
      return stream.hostAttached;
    },
    reconnect() {
      act(() => stream.setHostAttached(true));
    },
    echo(draft: string) {
      act(() =>
        stream.emit({
          ...original,
          revision: 2,
          snapshot: {
            ...original.snapshot,
            notes: { n1: { ...original.snapshot.notes.n1, text: draft } },
          },
        }),
      );
    },
    dispose() {
      exit.unmount();
      editor.unmount();
    },
  };
}
