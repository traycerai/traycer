import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { NodeProps } from "@xyflow/react";
import {
  flush,
  installServedPageHooks,
  onScreen,
  pageIn,
  readSpan,
  runnerHost,
  waitingFrameIn,
} from "@/components/sandbox/__tests__/served-page-test-support";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { CanvasArtifactEditor } from "../canvas-artifact-editor";
import type { CanvasFlowNode } from "../canvas-node-context";
import { ARTIFACT_ID, storeFromFixture } from "./canvas-fixtures";

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/lib/sandbox/artifact-serving", async (importOriginal) => {
  const { spiedArtifactServing } =
    await import("@/components/sandbox/__tests__/served-page-test-support");
  return spiedArtifactServing(await importOriginal());
});

interface MockFlowProps {
  readonly nodes: CanvasFlowNode[];
  readonly nodeTypes: Readonly<
    Record<string, ComponentType<NodeProps<CanvasFlowNode>>>
  >;
  readonly children: ReactNode;
}
// xyflow measures a real layout, which jsdom has not: the stand-in renders the
// editor's nodes through the editor's own node renderers.
vi.mock("@xyflow/react", () => ({
  ReactFlow: (props: MockFlowProps) => (
    <div role="group" aria-label="Canvas pane">
      {props.nodes.map((node) => {
        const type = node.type ?? "board";
        const NodeRenderer = props.nodeTypes[type];
        return (
          <NodeRenderer
            key={node.id}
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
        );
      })}
      {props.children}
    </div>
  ),
  Background: () => null,
  NodeResizer: () => null,
  NodeToolbar: () => null,
  Position: { Top: "top" },
  useStore: (select: (state: { transform: number[] }) => unknown) =>
    select({ transform: [0, 0, 1] }),
}));

installServedPageHooks();

const BOARD = "boards/home.html";
const TITLE = "Home";

function boardSource(sha256: string): SandboxSource {
  return {
    kind: "artifact",
    canvas: true,
    artifactId: ARTIFACT_ID,
    treePath: "",
    entryPath: BOARD,
    manifest: {
      files: {
        [BOARD]: {
          sha256,
          byteLength: 0,
          mediaType: "text/html",
          status: "published",
        },
      },
    },
    readSpan,
    resolveOutsideReference: () => null,
  };
}

/** The real editor with its one board served, and the board's file moved on. */
async function playBoardDuringReload() {
  const host = runnerHost();
  const store = storeFromFixture({
    pages: [{ id: "page-1", name: "Flow" }],
    boards: { [BOARD]: { x: 0, y: 0, w: 640, h: 480, title: TITLE } },
    notes: {},
    order: [BOARD],
  });
  const tree = (source: SandboxSource) => (
    <RunnerHostContext.Provider value={host}>
      <TooltipProvider>
        <CanvasArtifactEditor
          artifactId={ARTIFACT_ID}
          store={store}
          user={{ name: "Ada", color: "#112233" }}
          sourceForBoard={() => source}
          boardFiles={null}
          frameEvents={null}
          liveSlotBudget={1}
          boardByteLengths={null}
        />
      </TooltipProvider>
    </RunnerHostContext.Provider>
  );
  const view = render(tree(boardSource("entry-1")));
  await flush();
  const first = pageIn(onScreen(TITLE));
  await first.serve();

  view.rerender(tree(boardSource("entry-2")));
  await flush();
  const next = pageIn(waitingFrameIn(document.body));
  fireEvent.click(
    screen.getByRole("button", { name: `Play ${TITLE} on canvas` }),
  );
  await flush();
  expect(document.activeElement).toBe(first.iframe);
  return { first, next };
}

describe("<CanvasArtifactEditor /> a playing board that reloads", () => {
  it("gives the keyboard the old page had to the page that replaces it", async () => {
    const { next } = await playBoardDuringReload();

    await next.serve();

    expect(onScreen(TITLE)).toBe(next.iframe);
    expect(document.activeElement).toBe(next.iframe);
  });

  it("leaves the keyboard in a field it moved to before the swap", async () => {
    const { next } = await playBoardDuringReload();
    const field = document.createElement("input");
    document.body.append(field);
    act(() => field.focus());

    await next.serve();

    expect(onScreen(TITLE)).toBe(next.iframe);
    expect(document.activeElement).toBe(field);
  });
});
