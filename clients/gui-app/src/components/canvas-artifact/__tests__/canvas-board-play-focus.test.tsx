import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NodeProps } from "@xyflow/react";
import {
  advance,
  boardPageIn,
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
  useViewportStore: (select: (state: { transform: number[] }) => unknown) =>
    select({ transform: [0, 0, 1] }),
}));

installServedPageHooks();

afterEach(() => {
  for (const input of document.querySelectorAll("body > input")) input.remove();
});

const BOARD = "boards/home.html";
const TITLE = "Home";

function boardSource(
  path: string,
  sha256: string,
  reader: ArtifactReadSpan,
): SandboxSource {
  return {
    kind: "artifact",
    canvas: true,
    artifactId: ARTIFACT_ID,
    treePath: "",
    entryPath: path,
    manifest: {
      files: {
        [path]: {
          sha256,
          byteLength: 0,
          mediaType: "text/html",
          status: "published",
        },
      },
    },
    readSpan: reader,
    resolveOutsideReference: () => null,
  };
}

/** The real editor with its one board served. */
async function mountEditor() {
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
  const view = render(tree(boardSource(BOARD, "entry-1", readSpan)));
  await flush();
  const first = pageIn(onScreen(TITLE));
  await first.serve();
  return {
    store,
    first,
    changeFile: (): void =>
      view.rerender(tree(boardSource(BOARD, "entry-2", readSpan))),
  };
}

const OTHER = "boards/detail.html";
async function twoBoards(host: IRunnerHost, reader: ArtifactReadSpan) {
  const store = storeFromFixture({
    pages: [{ id: "page-1", name: "Flow" }],
    boards: {
      [BOARD]: { x: 0, y: 0, w: 100, h: 100, title: TITLE },
      [OTHER]: { x: 110, y: 0, w: 100, h: 100, title: "Detail" },
    },
    notes: {},
    order: [BOARD, OTHER],
  });
  const bridges = new Map<string, SandboxBridgeHost | null>();
  const status = vi.fn();
  render(
    <RunnerHostContext value={host}>
      <TooltipProvider>
        <CanvasArtifactEditor
          artifactId={ARTIFACT_ID}
          store={store}
          user={{ name: "Reader", color: "#112233" }}
          sourceForBoard={(path) =>
            boardSource(path, path, path === OTHER ? reader : readSpan)
          }
          boardFiles={null}
          frameEvents={{
            onBridge: (path, bridge) => bridges.set(path, bridge),
            onEditPointer: () => undefined,
            onStatus: status,
            renderOverlay: (path) =>
              path === OTHER ? <input aria-label="Comment draft" /> : null,
          }}
          liveSlotBudget={2}
          boardByteLengths={null}
        />
      </TooltipProvider>
    </RunnerHostContext>,
  );
  await flush();
  await boardPageIn(onScreen(TITLE), BOARD).serve();
  return {
    bridges,
    status,
    hide: () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Play Home fullscreen" }),
      ),
    show: () =>
      fireEvent.click(screen.getByRole("button", { name: "Back to canvas" })),
  };
}

it("pauses a hidden board’s retries and notice in full view and releases its pending server", async () => {
  const reader = vi
    .fn<ArtifactReadSpan>()
    .mockResolvedValue({ unavailable: "failed" });
  const { hide, show, status } = await twoBoards(runnerHost(), reader);
  await advance(500);
  hide();
  await advance(16000);
  expect(reader).toHaveBeenCalledTimes(1);
  expect(reader.mock.calls[0][3].aborted).toBe(true);
  expect(status).not.toHaveBeenCalledWith(OTHER, "unavailable");
  show();
  await flush();
  expect(reader).toHaveBeenCalledTimes(2);
  await advance(14499);
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  await advance(1);
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});

it("replaces an unanswered registration when a board returns after 16 s hidden", async () => {
  const host = runnerHost();
  const shell = host.sandboxArtifacts;
  if (!shell) throw new Error("missing serving bridge");
  const retired = Promise.withResolvers<void>();
  const register = vi
    .spyOn(shell, "register")
    .mockResolvedValueOnce(undefined)
    .mockReturnValueOnce(retired.promise);
  const unregister = vi.spyOn(shell, "unregister");
  const reader = vi.fn(readSpan);
  const { bridges, hide, show } = await twoBoards(host, reader);
  await advance(500);
  hide();
  await advance(16000);
  expect(register).toHaveBeenCalledTimes(2);
  expect(reader).not.toHaveBeenCalled();
  show();
  await flush();
  expect(register).toHaveBeenCalledTimes(3);
  const frame = onScreen("Detail");
  await boardPageIn(frame, OTHER).serve();
  const bridge = bridges.get(OTHER);
  expect(bridge?.status).toBe("ready");
  retired.resolve();
  await flush();
  expect(unregister.mock.calls).toEqual([register.mock.calls[1]]);
  expect(reader).toHaveBeenCalledTimes(1);
  expect(onScreen("Detail")).toBe(frame);
  expect(bridges.get(OTHER)).toBe(bridge);
});

it("keeps the frame, scroll and comment draft when another board leaves full view", async () => {
  const { bridges, hide, show } = await twoBoards(runnerHost(), readSpan);
  const page = boardPageIn(onScreen("Detail"), OTHER);
  await page.serve();
  const position = { x: 0, y: 275, lists: [] };
  page.scrolledTo(position);
  const draft = screen.getByLabelText("Comment draft");
  fireEvent.change(draft, { target: { value: "Draft" } });
  hide();
  await advance(16000);
  show();
  await flush();
  expect(onScreen("Detail")).toBe(page.iframe);
  expect(screen.getByLabelText("Comment draft")).toBe(draft);
  expect(draft).toHaveProperty("value", "Draft");
  expect(
    page.requests.some(({ method }) => method === "traycer/canvas/scroll-to"),
  ).toBe(false);
  const scroll = bridges.get(OTHER)?.scrollPosition();
  await flush();
  expect(await scroll).toEqual(position);
});

it("leaves a ready board on its original bridge without a new read through a long full view", async () => {
  const reader = vi.fn(readSpan);
  const { bridges, hide, show, status } = await twoBoards(runnerHost(), reader);
  const page = boardPageIn(onScreen("Detail"), OTHER);
  await page.serve();
  const bridge = bridges.get(OTHER);
  expect(bridge?.status).toBe("ready");
  status.mockClear();
  hide();
  await advance(180000);
  expect(bridges.get(OTHER)).toBe(bridge);
  show();
  await flush();
  expect(reader).toHaveBeenCalledTimes(1);
  expect(bridges.get(OTHER)).toBe(bridge);
  expect(status.mock.calls.filter(([path]) => path === OTHER)).toEqual([]);
});

function play(): void {
  fireEvent.click(
    screen.getByRole("button", { name: `Play ${TITLE} on canvas` }),
  );
}

/** The board's file moved on, and Play pressed while its old page is kept. */
async function playBoardDuringReload() {
  const { first, changeFile } = await mountEditor();
  changeFile();
  await flush();
  const next = pageIn(waitingFrameIn(document.body));
  play();
  await flush();
  expect(document.activeElement).toBe(first.iframe);
  return { first, next };
}

describe("<CanvasArtifactEditor /> closing the Pages menu", () => {
  function choosePage(): void {
    fireEvent.click(screen.getByRole("button", { name: "Pages" }));
    fireEvent.click(screen.getByRole("button", { name: "Flow" }));
  }

  it("returns the keyboard to Pages when nothing else took it", async () => {
    await mountEditor();
    choosePage();
    await flush();

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Pages" }),
    );
  });

  it("leaves the keyboard in a board played before Pages returns focus", async () => {
    const { first } = await mountEditor();
    choosePage();
    // Play before the popover's deferred close autofocus runs.
    play();
    expect(document.activeElement).toBe(first.iframe);

    await flush();

    expect(document.activeElement).toBe(first.iframe);
  });
});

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

  it("leaves the keyboard on the canvas it moved to after a board on it moved", async () => {
    const { store, first, changeFile } = await mountEditor();
    play();
    await flush();
    expect(document.activeElement).toBe(first.iframe);

    // The editor rebuilds its frame events, which hands the same frame back.
    act(() =>
      store.changeElsewhere((layout) => ({
        ...layout,
        boards: { [BOARD]: { ...layout.boards[BOARD], x: 100 } },
      })),
    );
    await flush();
    expect(onScreen(TITLE)).toBe(first.iframe);
    const surface = screen.getByRole("application", { name: "Canvas" });
    act(() => surface.focus());

    changeFile();
    await flush();
    const next = pageIn(waitingFrameIn(document.body));
    await next.serve();

    expect(onScreen(TITLE)).toBe(next.iframe);
    expect(document.activeElement).toBe(surface);
  });
});
