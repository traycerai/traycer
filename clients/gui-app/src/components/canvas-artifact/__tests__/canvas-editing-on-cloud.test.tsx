// The canvas editor on a task whose server is Traycer cloud, or a computer.
// The REAL surface, selection provider, panels and editing overlay over a real
// Y.Doc, with the REAL `useArtboardEdit` over a real `HostClient`: a recording
// transport per peer, the tile's requester naming the pool on the cloud and a
// computer otherwise. Only the boundaries are stand-ins: the sandboxed iframe
// (the test plays the page by calling the props the frame was given) and
// xyflow's measuring.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Fragment, type ComponentType, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NodeProps } from "@xyflow/react";
import type * as Y from "yjs";
import { parseHtmlSource } from "@traycer/html-source";
import {
  openCanvasLayout,
  readCanvasLayout,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { createHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  poolEntry,
  remoteEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { SandboxFrameProps } from "@/components/sandbox/sandbox-frame";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type {
  CanvasElement,
  CanvasElementLocator,
} from "@/lib/sandbox/canvas-bridge";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { CanvasArtifactSurface } from "../canvas-artifact-surface";
import { CanvasSelectionProvider } from "../canvas-selection-provider";
import {
  CanvasArtifactFixtureProvider,
  type CanvasArtifactFixture,
} from "../canvas-surface-context";
import type { CanvasFlowNode } from "../canvas-node-context";
import {
  useCanvasSelectionStore,
  type CanvasSelection,
} from "../canvas-selection-store";
import { ARTIFACT_ID, docFromFixture } from "./canvas-fixtures";
import {
  canvasElement,
  disposeBridges,
  realBridge,
} from "./canvas-edit-test-support";

const mocks = vi.hoisted(() => ({
  tileClient: null as HostClient<HostRpcRegistry> | null,
}));

// The tile's own client: a requester of the pool or of a computer.
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => mocks.tileClient,
}));
// The epic the tile belongs to, read by the edit's request.
vi.mock("@/providers/use-open-epic-handle", async (importOriginal) => {
  const { createStore } = await import("zustand/vanilla");
  const handle = {
    store: createStore(() => ({ epicId: "epic-1", chats: {} })),
  };
  return {
    ...(await importOriginal<
      typeof import("@/providers/use-open-epic-handle")
    >()),
    useOpenEpicHandle: () => handle,
  };
});
// The inspector, which holds the properties panel, the code tab and the tweaks,
// is parked behind a constant; this suite is about what it does on the cloud,
// so it switches the constant on, as the editor's own suite does for its one
// describe that exercises it.
vi.mock("../canvas-model", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../canvas-model")>();
  return Object.defineProperty({ ...actual }, "CANVAS_INSPECTOR_ENABLED", {
    enumerable: true,
    get: () => true,
  });
});
vi.mock("../canvas-annotation-action", () => ({
  CanvasAnnotationAction: () => null,
  CanvasSelectionAction: () => null,
}));
// Comments are a separate surface; this test exercises the editing stack.
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => false,
}));
vi.mock("../canvas-comments", () => ({
  CanvasCommentAction: () => null,
  CanvasCommentIndex: () => null,
  CanvasCommentPins: () => null,
  CanvasCommentPointPins: () => null,
}));
vi.mock("@/components/comments/frame-comments", () => ({
  FrameCommentsToolbar: () => null,
}));
vi.mock("@/components/comments/anchored-draft-popover", () => ({
  AnchoredDraftPopover: () => null,
}));
vi.mock("@/components/ui/agent-spinning-dots", () => ({
  AgentSpinningDots: () => null,
}));

type DragStop = (
  event: MouseEvent,
  node: CanvasFlowNode,
  nodes: CanvasFlowNode[],
) => void;

interface MockFlowProps {
  readonly nodes: CanvasFlowNode[];
  readonly nodeTypes: Readonly<
    Record<string, ComponentType<NodeProps<CanvasFlowNode>>>
  >;
  readonly onNodeClick?: (event: MouseEvent, node: CanvasFlowNode) => void;
  readonly onNodeDragStop?: DragStop;
  readonly children: ReactNode;
}
const flow = vi.hoisted(() => ({
  nodes: [] as CanvasFlowNode[],
  dragStop: null as DragStop | null,
}));
vi.mock("@xyflow/react", () => ({
  ReactFlow: (props: MockFlowProps) => {
    flow.nodes = props.nodes;
    flow.dragStop = props.onNodeDragStop ?? null;
    return (
      <div role="group" aria-label="Canvas pane">
        {props.nodes.map((node) => {
          const type = node.type ?? "board";
          const NodeRenderer = props.nodeTypes[type];
          return (
            <Fragment key={node.id}>
              <button
                type="button"
                aria-label={`Pick ${node.id}`}
                onClick={(event) =>
                  props.onNodeClick?.(event.nativeEvent, node)
                }
              />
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
            </Fragment>
          );
        })}
        {props.children}
      </div>
    );
  },
  Background: () => null,
  MiniMap: () => null,
  NodeResizer: () => null,
  // The node chrome scales with the canvas zoom; the test canvas is unzoomed.
  useStore: (select: (state: { transform: number[] }) => unknown) =>
    select({ transform: [0, 0, 1] }),
}));

const frames = vi.hoisted(() => new Map<string, SandboxFrameProps>());
vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: SandboxFrameProps) => {
    frames.set(props.title, props);
    return <div data-testid={`frame-${props.title}`} />;
  },
}));

const HOME = "boards/home.html";
const SHA = "a".repeat(64);
const HTML = `<!doctype html><html><head><style>:root{--accent:#ff0000;--gap:12px}</style></head><body><h1 data-tid="headline">Welcome home</h1></body></html>`;
const BYTES = new TextEncoder().encode(HTML);
const PARSED = parseHtmlSource(HTML);
const H1_MARKER = HTML.indexOf("<h1");
const COMPUTER = remoteEntry("host-computer", null);

function headline(): CanvasElement {
  const node = PARSED.elements.find(
    (item) => item.startTag?.start === H1_MARKER,
  );
  if (node === undefined) throw new Error("fixture has no headline");
  return canvasElement({
    marker: H1_MARKER,
    tid: node.effectiveTid,
    tagName: node.tagName,
    textPreview: "Welcome home",
    textSnapshot: {
      content: "Welcome home",
      nodes: ["Welcome home"],
      textOnly: true,
    },
  });
}

function selectionOf(element: CanvasElement): CanvasSelection {
  return {
    artifactId: ARTIFACT_ID,
    boardPath: HOME,
    page: null,
    servedSha256: SHA,
    element,
    textRange: null,
  };
}

const readSpan = vi.fn<ArtifactReadSpan>((_hash, offset, length, signal) => {
  signal.throwIfAborted();
  return Promise.resolve({
    bytes: BYTES.slice(offset, offset + length),
    totalBytes: BYTES.length,
    mediaType: "text/html",
  });
});

function pageBridge() {
  const bridge = realBridge();
  const describe_ = (locator: CanvasElementLocator): CanvasElement | null => {
    const isHeadline =
      "marker" in locator
        ? locator.marker === H1_MARKER
        : locator.tid === "headline";
    return isHeadline ? headline() : null;
  };
  vi.spyOn(bridge, "describeElement").mockImplementation((locator) =>
    Promise.resolve(describe_(locator)),
  );
  vi.spyOn(bridge, "elementBox").mockImplementation((locator) =>
    Promise.resolve(describe_(locator)?.box ?? null),
  );
  vi.spyOn(bridge, "setTextSelectionTarget").mockResolvedValue(true);
  vi.spyOn(bridge, "setMode").mockResolvedValue(true);
  return bridge;
}

let messenger: MockHostMessenger<HostRpcRegistry>;
let doc: Y.Doc;

/** A real client over a recording transport, as the tile's requester of `hostId`. */
function startHost(hostId: string): void {
  messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-edit",
    handlers: {
      "epic.editArtboard": () => ({
        ok: true,
        tid: "headline",
        sha256After: "b".repeat(64),
        splices: [],
      }),
    },
  });
  const queryClient = new QueryClient();
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (candidate) => {
      if (candidate === POOL_HOST_ID) return poolEntry;
      return candidate === COMPUTER.hostId ? COMPUTER : null;
    },
    messenger,
    routing: {
      plan: createHostRpcTierPlan(poolEntry),
      selectedHostId: () => null,
      serving: () => ({
        servingPeer: poolEntry,
        servingPeerMethods: null,
        servingPeerEnvironmentId: null,
      }),
    },
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  mocks.tileClient = spine.createRequesterForHostId(hostId);
}

function mountEditing() {
  doc = docFromFixture({
    pages: [{ id: "flow", name: "Flow" }],
    boards: { [HOME]: { x: 0, y: 0, w: 640, h: 400, title: "Home" } },
    notes: {},
    order: [HOME],
  });
  const files: Record<string, ArtifactObjectRef> = {
    [HOME]: {
      sha256: SHA,
      byteLength: BYTES.length,
      mediaType: "text/html",
      status: "local-only",
    },
  };
  const artifact: ArtifactProjection = {
    id: ARTIFACT_ID,
    kind: "canvas",
    title: "Wiring",
    layout: "folder",
    folderName: "wiring",
    parentId: null,
    artifactRoomId: null,
    createdAt: 0,
    updatedAt: 0,
    status: null,
    createdManually: false,
    head: { files, capturedAt: 0 },
  };
  const binding: CanvasArtifactFixture = {
    doc,
    awareness: null,
    user: { name: "Ada", color: "#112233" },
    treePath: "wiring",
    readSpan,
    resolveOutsideReference: () => null,
  };
  const bridge = pageBridge();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <CanvasSelectionProvider
          draftOwner="cloud-tile"
          epicId="epic-1"
          artifactId={ARTIFACT_ID}
          artifactTitle="Wiring"
          artifactType="canvas"
          hostId="host-1"
          viewTabId="tab-1"
        >
          <CanvasArtifactFixtureProvider value={binding}>
            <CanvasArtifactSurface
              epicId="epic-1"
              artifactId={ARTIFACT_ID}
              artifact={artifact}
            />
          </CanvasArtifactFixtureProvider>
        </CanvasSelectionProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return bridge;
}

function homeFrame(): SandboxFrameProps {
  const found = frames.get("Home");
  if (found === undefined) throw new Error("the board never rendered a frame");
  return found;
}

async function loadPage(bridge: SandboxBridgeHost): Promise<void> {
  await act(async () => {
    homeFrame().onBridge?.(bridge);
    await Promise.resolve();
  });
  await act(async () => {
    homeFrame().onStatus("ready");
    await Promise.resolve();
  });
}

function select(selection: CanvasSelection): void {
  act(() => {
    useCanvasSelectionStore.getState().select(selection);
  });
}

async function openTileOn(hostId: string) {
  startHost(hostId);
  const bridge = mountEditing();
  select(selectionOf(headline()));
  await loadPage(bridge);
  // Picking the board opens the inspector on it, over the selected element.
  fireEvent.click(screen.getByRole("button", { name: `Pick board:${HOME}` }));
}

function pasteMarkup(): void {
  fireEvent.paste(screen.getByRole("group", { name: "Canvas pane" }), {
    clipboardData: {
      files: [],
      getData: (type: string) => (type === "text/html" ? "<p>pasted</p>" : ""),
    },
  });
}

function editFrames(): string[] {
  return messenger.calls
    .map((call) => call.method)
    .filter((method) => method === "epic.editArtboard");
}

beforeEach(() => {
  frames.clear();
  readSpan.mockClear();
  useCanvasSelectionStore.getState().clear();
  mountTestSelectionAuthority({ hosts: [], readyComputers: [], pool: "ready" });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(360);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(300);
});

afterEach(() => {
  cleanup();
  disposeBridges();
  vi.restoreAllMocks();
  useCanvasSelectionStore.getState().clear();
  mocks.tileClient = null;
});

describe("the canvas editor on a tile whose task Traycer cloud holds", () => {
  it("shows Connect a computer in the panel and in place of the text editor, disables the properties controls, ignores a paste and sends no edit", async () => {
    await openTileOn(POOL_HOST_ID);

    expect(
      await screen.findAllByTestId("canvas-properties-computer-needed"),
    ).toHaveLength(1);
    const panel = await screen.findByRole("region", {
      name: "Element properties",
    });
    const controls = within(panel).queryAllByRole("textbox");
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) {
      expect(control.hasAttribute("disabled")).toBe(true);
    }

    pasteMarkup();
    act(() => {
      homeFrame().onDoubleClick?.(headline());
    });

    expect(
      await screen.findByTestId("canvas-retype-computer-needed"),
    ).toBeTruthy();
    expect(
      screen.queryByRole("textbox", { name: "Edit element text" }),
    ).toBeNull();
    expect(editFrames()).toEqual([]);
  });

  it("still moves a board: its room update is written", async () => {
    await openTileOn(POOL_HOST_ID);
    const node = flow.nodes.find(
      (candidate) => candidate.id === `board:${HOME}`,
    );
    if (node === undefined || flow.dragStop === null) {
      throw new Error("the canvas never mounted");
    }
    const dragStop = flow.dragStop;
    const moved = { ...node, position: { x: 300, y: 40 } };

    act(() => {
      dragStop(new MouseEvent("mouseup"), moved, [moved]);
    });

    expect(
      readCanvasLayout(openCanvasLayout(doc, ARTIFACT_ID)).boards[HOME],
    ).toMatchObject({ x: 300, y: 40 });
    expect(editFrames()).toEqual([]);
  });
});

describe("the canvas editor on a tile whose task a computer holds", () => {
  it("enables the properties controls and sends an edit to the computer", async () => {
    await openTileOn(COMPUTER.hostId);

    const panel = await screen.findByRole("region", {
      name: "Element properties",
    });
    expect(
      screen.queryByTestId("canvas-properties-computer-needed"),
    ).toBeNull();
    const fields = within(panel).getAllByRole("textbox");
    expect(fields.some((field) => !field.hasAttribute("disabled"))).toBe(true);
    const field = fields.find(
      (candidate) => !candidate.hasAttribute("disabled"),
    );
    if (field === undefined) throw new Error("no enabled field");

    fireEvent.change(field, { target: { value: "20px" } });
    fireEvent.blur(field);

    await waitFor(() => {
      expect(editFrames()).toEqual(["epic.editArtboard"]);
    });
    expect(
      messenger.calls.find((call) => call.method === "epic.editArtboard")
        ?.authority.endpoint.hostId,
    ).toBe(COMPUTER.hostId);
  });

  it("sends a pasted element to the computer as an edit", async () => {
    await openTileOn(COMPUTER.hostId);

    pasteMarkup();

    await waitFor(() => {
      expect(editFrames()).toEqual(["epic.editArtboard"]);
    });
    expect(
      messenger.calls.find((call) => call.method === "epic.editArtboard")
        ?.params,
    ).toMatchObject({
      edit: { kind: "insert-html-after", html: "<p>pasted</p>" },
    });
  });

  it("opens the text editor on a double-click", async () => {
    await openTileOn(COMPUTER.hostId);

    await act(async () => {
      homeFrame().onDoubleClick?.(headline());
      await Promise.resolve();
    });

    expect(
      await screen.findByRole("textbox", { name: "Edit element text" }),
    ).toHaveProperty("value", "Welcome home");
  });
});
