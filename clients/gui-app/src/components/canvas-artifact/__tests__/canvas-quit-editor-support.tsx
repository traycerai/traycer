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
import type { RecordsCanvasLayoutStore } from "../records-canvas-layout-store";
import {
  getOpenEpicRegistry,
  handleHostIds,
  handleStreamClients,
} from "@/lib/registries/epic-session-registry";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QuitInterceptBridge } from "@/components/layout/bridges/quit-intercept-bridge";

// Only the geometry is simulated. The real editor renders its nodes inside
// this pane and hands on the focused note's text when it is left.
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
/** The editor of a canvas in the open task `epicId`, on a computer of its own. */
export function mountCanvasQuitEditor(epicId: string) {
  const mounted: { current: RecordsCanvasLayoutStore | null } = {
    current: null,
  };
  function Editor() {
    const store = useRecordsCanvasLayout(epicId, "art-1")?.store ?? null;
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
  const { client, sessions } = createCanvasStreamClient(1);
  const task = getOpenEpicRegistry().peek(epicId);
  if (task === null) throw new Error("The task is not open");
  handleHostIds.set(task, "computer");
  handleStreamClients.set(task, client as never);
  const editor = render(
    el(
      EpicViewTabContext.Provider,
      { value: "tab-B" },
      el(TooltipProvider, null, el(Editor)),
    ),
  );
  const stream = sessions[0];
  const original = canvasSnapshot("Project flow", false);
  act(() => stream.emit(original));
  const text = () => live().getLatestLayout().notes.n1.text;

  return {
    text,
    readOnly: () => live().getSnapshot().readOnly,
    visibleNote: (draft: string) => screen.getByText(draft),
    /** Types while the computer goes away, and leaves the note after that. */
    editAndDrop(draft: string) {
      fireEvent.doubleClick(
        within(
          screen.getByRole("group", { name: "Canvas workspace" }),
        ).getByRole("button", { name: "Edit sticky note" }),
      );
      const input = screen.getByRole("textbox", { name: "Sticky note text" });
      expect(document.activeElement).toBe(input);
      fireEvent.change(input, { target: { value: draft } });
      act(() => stream.transition("reconnecting", null, null));
      fireEvent.blur(input);
    },
    get sent() {
      return stream.sent;
    },
    get closed() {
      return stream.closed;
    },
    reconnect() {
      act(() => {
        stream.transition("open", null, null);
        stream.emit(original);
      });
    },
    /** The computer has the edit: it is in the snapshot, and answered. */
    answer(draft: string) {
      act(() =>
        stream.emit({
          ...original,
          revision: 2,
          position: 11,
          answeredEditSeq: 1,
          savedEditSeq: 1,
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
