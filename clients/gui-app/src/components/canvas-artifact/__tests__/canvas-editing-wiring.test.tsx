import userEvent from "@testing-library/user-event";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Fragment, type ComponentType, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NodeProps } from "@xyflow/react";
import { parseHtmlSource } from "@traycer/html-source";
import type { EpicEditArtboardResponse } from "@traycer/protocol/host/epic/artboard-edit";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type { SandboxFrameProps } from "@/components/sandbox/sandbox-frame";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type {
  CanvasElement,
  CanvasElementLocator,
} from "@/lib/sandbox/canvas-bridge";
import type {
  CanvasLayoutNode,
  CanvasSiblingLayout,
} from "@/lib/sandbox/canvas-layout-bridge";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving";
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
import type { CanvasFrameRegistry } from "../canvas-frame-registry";
import { useCanvasBoardDocument } from "../use-canvas-board-document";
import { ARTIFACT_ID, storeFromFixture } from "./canvas-fixtures";
import {
  canvasElement,
  disposeBridges,
  failSave,
  loseAnswer,
  pendingSaves,
  realBridge,
  settleSave,
} from "./canvas-edit-test-support";
import {
  FRAME_ACTUAL,
  frameWith,
  installPointerCapture,
} from "./canvas-structure-test-support";

// The whole editing stack runs for real over a real Y.Doc: the surface, the
// selection provider and its registry, the board nodes, the editing overlay,
// the Layers and Tweaks panels, and the document reader behind them. Only the
// boundaries are stand-ins: the sandboxed iframe (the test plays the page by
// calling the props the frame was given), xyflow's measuring, and the host's
// edit transport.

vi.mock("../use-artboard-edit", async () =>
  (await import("./canvas-edit-test-support")).artboardEditModule(),
);
vi.mock("../canvas-annotation-action", () => ({
  CanvasAnnotationAction: () => null,
  CanvasSelectionAction: () => null,
}));
// Comments are a separate surface; this test exercises the editing stack.
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => false,
}));
vi.mock("../canvas-comments", () => ({
  CanvasCommentAction: () => null,
  CanvasCommentIndex: BoardRead,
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

/**
 * Names the board's file the text fields draw with. It reads nothing itself:
 * it shows what they asked for, in the same render as they do.
 */
function BoardRead({ registry }: { readonly registry: CanvasFrameRegistry }) {
  registries.set(ARTIFACT_ID, registry);
  const { data } = useCanvasBoardDocument(ARTIFACT_ID, HOME, registry, false);
  return <span data-testid="board-read">{data?.sha256}</span>;
}

interface MockFlowProps {
  readonly nodes: CanvasFlowNode[];
  readonly nodeTypes: Readonly<
    Record<string, ComponentType<NodeProps<CanvasFlowNode>>>
  >;
  readonly onNodeClick?: (event: MouseEvent, node: CanvasFlowNode) => void;
  readonly children: ReactNode;
}
vi.mock("@xyflow/react", () => ({
  ReactFlow: (props: MockFlowProps) => (
    <div role="group" aria-label="Canvas pane">
      {props.nodes.map((node) => {
        const type = node.type ?? "board";
        const NodeRenderer = props.nodeTypes[type];
        return (
          <Fragment key={node.id}>
            <button
              type="button"
              aria-label={`Pick ${node.id}`}
              onClick={(event) => props.onNodeClick?.(event.nativeEvent, node)}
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
  ),
  Background: () => null,
  MiniMap: () => null,
  NodeResizer: () => null,
  // The node chrome scales with the canvas zoom; the test canvas is unzoomed.
  useStore: (select: (state: { transform: number[] }) => unknown) =>
    select({ transform: [0, 0, 1] }),
}));

const registries = vi.hoisted(() => new Map<string, CanvasFrameRegistry>());
const frames = vi.hoisted(() => new Map<string, SandboxFrameProps>());
vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: SandboxFrameProps) => {
    frames.set(props.title, props);
    return <div data-testid={`frame-${props.title}`} />;
  },
}));

const HOME = "boards/home.html";
const SHA = "a".repeat(64);
const HTML = `<!doctype html><html><head><style>:root{--accent:#ff0000;--gap:12px}</style></head><body><h1 data-tid="headline">Welcome home</h1><p>Plain <b>mixed</b> text</p></body></html>`;
const BYTES = new TextEncoder().encode(HTML);
const PARSED = parseHtmlSource(HTML);
const H1_MARKER = HTML.indexOf("<h1");
const P_MARKER = HTML.indexOf("<p>");
const B_MARKER = HTML.indexOf("<b>");

/** What the page would report for the element whose start tag is at `marker`. */
function pageElement(marker: number): CanvasElement | null {
  const node = PARSED.elements.find((item) => item.startTag?.start === marker);
  if (node === undefined) return null;
  return canvasElement({
    marker,
    tid: node.effectiveTid,
    tagName: node.tagName,
    textPreview: node.tagName === "h1" ? "Welcome home" : "",
    textSnapshot: snapshotOf(node.tagName),
  });
}
/** What the page reports as the element's live text. */
function snapshotOf(tagName: string): CanvasElement["textSnapshot"] {
  if (tagName === "h1")
    return { content: "Welcome home", nodes: ["Welcome home"], textOnly: true };
  if (tagName === "p")
    return {
      content: "Plain mixed text",
      nodes: ["Plain ", " text"],
      textOnly: false,
    };
  return { content: "", nodes: [], textOnly: false };
}
function headline(): CanvasElement {
  const found = pageElement(H1_MARKER);
  if (found === null) throw new Error("fixture has no headline");
  return found;
}
function paragraph(): CanvasElement {
  const found = pageElement(P_MARKER);
  if (found === null) throw new Error("fixture has no paragraph");
  return found;
}

/** The page's answer for a locator: the element it names, or nothing. */
function describedElement(locator: CanvasElementLocator): CanvasElement | null {
  if ("marker" in locator) return pageElement(locator.marker);
  return locator.tid === "headline" ? headline() : null;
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

/** The board's file at another revision, where it differs from `HTML`. */
const boardAt = new Map<string, string>();
const readSpan = vi.fn<ArtifactReadSpan>((hash, offset, length, signal) => {
  signal.throwIfAborted();
  const bytes = new TextEncoder().encode(boardAt.get(hash) ?? HTML);
  return Promise.resolve({
    bytes: bytes.slice(offset, offset + length),
    totalBytes: BYTES.length,
    mediaType: "text/html",
  });
});

const layoutNode = (tagName: string, tid: string | null): CanvasLayoutNode => ({
  marker: HTML.indexOf(`<${tagName}`),
  tid,
  tagName,
  box: { x: 0, y: 0, width: 100, height: 50 },
  position: "static",
  left: 0,
  top: 0,
  cssWidth: 100,
  cssHeight: 50,
  transformed: false,
  order: 0,
  gridPlacement: false,
});
/** Where the page has the headline. */
const HEADLINE_LAYOUT: CanvasSiblingLayout = {
  parent: layoutNode("body", null),
  siblings: [layoutNode("h1", "headline"), layoutNode("p", null)],
  axis: "y",
  reverse: false,
  truncated: false,
};

/** A bridge whose page answers for every element the fixture can describe. */
function pageBridge() {
  const bridge = realBridge();
  const describeElement = vi
    .spyOn(bridge, "describeElement")
    .mockImplementation((locator) =>
      Promise.resolve(describedElement(locator)),
    );
  // The selection overlay keeps asking the page where the selected element is
  // and drops the selection when the page cannot find it, so the page must
  // answer for every element it can describe.
  vi.spyOn(bridge, "elementBox").mockImplementation((locator) => {
    const element = describedElement(locator);
    return Promise.resolve(element === null ? null : element.box);
  });
  const setTextTarget = vi
    .spyOn(bridge, "setTextSelectionTarget")
    .mockResolvedValue(true);
  vi.spyOn(bridge, "setMode").mockResolvedValue(true);
  vi.spyOn(bridge, "siblingLayout").mockResolvedValue(HEADLINE_LAYOUT);
  return { bridge, describeElement, setTextTarget };
}

function mountEditing() {
  const store = storeFromFixture({
    pages: [{ id: "flow", name: "Flow" }],
    boards: { [HOME]: { x: 0, y: 0, w: 640, h: 400, title: "Home" } },
    notes: {},
    order: [HOME],
  });
  const filesAt = (sha256: string): Record<string, ArtifactObjectRef> => ({
    [HOME]: {
      sha256,
      byteLength: BYTES.length,
      mediaType: "text/html",
      status: "local-only",
    },
  });
  const artifactAt = (
    files: Record<string, ArtifactObjectRef>,
  ): ArtifactProjection => ({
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
  });
  const binding: CanvasArtifactFixture = {
    store,
    user: { name: "Ada", color: "#112233" },
    treePath: "wiring",
    readSpan,
    resolveOutsideReference: () => null,
  };
  const { bridge, describeElement, setTextTarget } = pageBridge();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const surface = (files: Record<string, ArtifactObjectRef>) => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <CanvasSelectionProvider
          draftOwner="wiring-tile"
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
              artifact={artifactAt(files)}
            />
          </CanvasArtifactFixtureProvider>
        </CanvasSelectionProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(surface(filesAt(SHA)));
  return {
    bridge,
    describeElement,
    setTextTarget,
    /** The artifact reports the board at another revision, and it reloads. */
    replaceBoard: async (sha256: string): Promise<void> => {
      rerender(surface(filesAt(sha256)));
      losePage();
      await loadPage(pageBridge().bridge);
    },
    /** The artifact reports the board at another revision; nothing loads yet. */
    reportBoard: (sha256: string): void => {
      rerender(surface(filesAt(sha256)));
    },
    /** The board's file is deleted. */
    deleteBoard: (): void => {
      rerender(surface({}));
    },
  };
}

function homeFrame(): SandboxFrameProps {
  const found = frames.get("Home");
  if (found === undefined) throw new Error("the board never rendered a frame");
  return found;
}

/** The board's page is about to be replaced; the person still sees it. */
function losePage(): void {
  act(() => {
    homeFrame().onShown?.(false);
    homeFrame().onBridge?.(null);
  });
}

/**
 * The page loads: it hands over its bridge and reports it is ready. Ready asks
 * the page to describe the selected element; the page answers with an already
 * settled promise, so that answer's continuation is the first microtask the
 * call queued and has run when the awaited act resumes.
 */
async function loadPage(bridge: SandboxBridgeHost): Promise<void> {
  await act(async () => {
    homeFrame().onBridge?.(bridge);
    await Promise.resolve();
  });
  await act(async () => {
    homeFrame().onStatus("ready");
    homeFrame().onShown?.(true);
    await Promise.resolve();
  });
}

function select(selection: CanvasSelection | null): void {
  act(() => {
    if (selection === null) useCanvasSelectionStore.getState().clear();
    else useCanvasSelectionStore.getState().select(selection);
  });
}

beforeEach(() => {
  pendingSaves.length = 0;
  frames.clear();
  readSpan.mockClear();
  boardAt.clear();
  useCanvasSelectionStore.getState().clear();
  // The Layers list is virtualised; jsdom would give it a 0 by 0 viewport.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(360);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(300);
});

afterEach(() => {
  cleanup();
  disposeBridges();
  vi.restoreAllMocks();
  useCanvasSelectionStore.getState().clear();
});

describe("the editing stack over a real canvas document", () => {
  it("gives the live board a frame whose source is the artifact's served file", () => {
    mountEditing();
    const source = homeFrame().source;
    expect(source).toMatchObject({
      kind: "artifact",
      canvas: true,
      entryPath: HOME,
      treePath: "wiring",
    });
  });

  it("points the page's text target at the selected element once the page is ready", async () => {
    const { bridge, setTextTarget } = mountEditing();
    select(selectionOf(headline()));
    await loadPage(bridge);

    expect(setTextTarget).toHaveBeenCalledWith({ tid: "headline" });
  });

  it("clears the page's text target when the selection goes", async () => {
    const { bridge, setTextTarget } = mountEditing();
    select(selectionOf(headline()));
    await loadPage(bridge);

    select(null);
    // Dropping the selection tells the page synchronously, inside the act.
    expect(setTextTarget).toHaveBeenLastCalledWith(null);
  });

  describe("double-click to retype", () => {
    async function selectedAndLoaded() {
      const view = mountEditing();
      select(selectionOf(headline()));
      await loadPage(view.bridge);
      return view;
    }
    const doubleClick = async (element: CanvasElement): Promise<void> => {
      await act(async () => {
        homeFrame().onDoubleClick?.(element);
        await Promise.resolve();
      });
    };

    it("opens the text editor over the selected element, filled with its text", async () => {
      await selectedAndLoaded();
      await doubleClick(headline());

      const field = await screen.findByRole("textbox", {
        name: "Edit element text",
      });
      expect(field).toHaveProperty("value", "Welcome home");
      expect(readSpan).toHaveBeenCalledWith(
        SHA,
        0,
        BYTES.length,
        expect.any(AbortSignal),
      );
    });

    it("saves what is typed against the revision the page was showing", async () => {
      await selectedAndLoaded();
      await doubleClick(headline());
      const field = await screen.findByRole("textbox", {
        name: "Edit element text",
      });
      fireEvent.change(field, { target: { value: "Hello there" } });
      // The editor asks the page for the live text before it saves.
      fireEvent.keyDown(field, { code: "Enter" });
      await waitFor(() => expect(pendingSaves).toHaveLength(1));

      expect(pendingSaves[0].variables.edit).toEqual({
        kind: "set-text-node",
        index: 0,
        expectedText: "Welcome home",
        text: "Hello there",
      });
      expect(pendingSaves[0].variables.selection).toMatchObject({
        boardPath: HOME,
        servedSha256: SHA,
        element: { tid: "headline" },
      });
    });

    it("adopts a double-clicked element that is not the selected one and opens its editor", async () => {
      await selectedAndLoaded();
      await doubleClick(paragraph());

      expect(useCanvasSelectionStore.getState().selection?.element.marker).toBe(
        P_MARKER,
      );
      const field = await screen.findByRole("textbox", {
        name: "Edit element text",
      });
      expect(field).toHaveProperty("value", "Plain mixed text");
    });

    it("opens the whole block, formatting included, when the element has mixed content", async () => {
      const view = mountEditing();
      select(selectionOf(paragraph()));
      await loadPage(view.bridge);
      await doubleClick(paragraph());

      const field = await screen.findByRole("textbox", {
        name: "Edit element text",
      });
      expect(field).toHaveProperty("value", "Plain mixed text");
      expect(
        screen.queryByText("Ask the agent to change this element."),
      ).toBeNull();
    });

    it("saves a change inside formatted text against the inline element that owns it", async () => {
      const view = mountEditing();
      select(selectionOf(paragraph()));
      await loadPage(view.bridge);
      await doubleClick(paragraph());
      const field = await screen.findByRole("textbox", {
        name: "Edit element text",
      });
      fireEvent.change(field, { target: { value: "Plain MIXED text" } });
      fireEvent.keyDown(field, { code: "Enter" });
      await waitFor(() => expect(pendingSaves).toHaveLength(1));

      expect(pendingSaves[0].variables.edit).toEqual({
        kind: "set-text-node",
        index: 0,
        expectedText: "mixed",
        text: "MIXED",
      });
      expect(pendingSaves[0].variables.selection).toMatchObject({
        servedSha256: SHA,
        element: { marker: B_MARKER, tagName: "b", tid: null },
      });
    });

    it("keeps a change that crosses formatted text open instead of saving it", async () => {
      const view = mountEditing();
      select(selectionOf(paragraph()));
      await loadPage(view.bridge);
      await doubleClick(paragraph());
      const field = await screen.findByRole("textbox", {
        name: "Edit element text",
      });
      fireEvent.change(field, { target: { value: "Plain text" } });
      fireEvent.keyDown(field, { code: "Enter" });

      // The refusal is shown once the editor has read the live text.
      expect(
        await screen.findByText(
          "This change crosses formatted text. Ask the agent to change it.",
        ),
      ).toBeDefined();
      expect(pendingSaves).toHaveLength(0);
      expect(field).toHaveProperty("value", "Plain text");
    });

    it("does not open once the selection has moved on", async () => {
      await selectedAndLoaded();
      await doubleClick(headline());
      await screen.findByRole("textbox", { name: "Edit element text" });

      select(selectionOf(paragraph()));
      expect(
        screen.queryByRole("textbox", { name: "Edit element text" }),
      ).toBeNull();
    });
  });

  describe("a retype request belongs to the page that sent it", () => {
    const editor = () =>
      screen.queryByRole("textbox", { name: "Edit element text" });
    const doubleClick = async (element: CanvasElement): Promise<void> => {
      await act(async () => {
        homeFrame().onDoubleClick?.(element);
        await Promise.resolve();
      });
    };
    async function editorOpen() {
      const view = mountEditing();
      select(selectionOf(headline()));
      await loadPage(view.bridge);
      await doubleClick(headline());
      await screen.findByRole("textbox", { name: "Edit element text" });
      return view;
    }
    const retire = async (bridge: SandboxBridgeHost | null): Promise<void> => {
      await act(async () => {
        homeFrame().onBridge?.(bridge);
        await Promise.resolve();
      });
    };

    it("closes the editor when the page's bridge goes away", async () => {
      await editorOpen();
      await retire(null);
      expect(editor()).toBeNull();
    });

    it("keeps the selection through that gap, because its element has a durable tid", async () => {
      await editorOpen();
      await retire(null);
      expect(useCanvasSelectionStore.getState().selection?.element.tid).toBe(
        "headline",
      );
    });

    it("does not reopen for the same bridge coming back with the same revision", async () => {
      const { bridge } = await editorOpen();
      await retire(null);
      await retire(bridge);
      await loadPage(bridge);
      expect(editor()).toBeNull();
    });

    it("does not reopen for a fresh bridge with the same revision", async () => {
      await editorOpen();
      await retire(null);
      const fresh = pageBridge();
      await retire(fresh.bridge);
      await loadPage(fresh.bridge);
      expect(editor()).toBeNull();
    });

    it("opens again for a fresh double-click on the fresh bridge", async () => {
      await editorOpen();
      await retire(null);
      const fresh = pageBridge();
      await loadPage(fresh.bridge);
      await doubleClick(headline());
      expect(
        await screen.findByRole("textbox", { name: "Edit element text" }),
      ).toBeDefined();
    });

    it("ignores a double-click that arrives while there is no bridge", async () => {
      await editorOpen();
      await retire(null);
      await doubleClick(headline());
      const fresh = pageBridge();
      await loadPage(fresh.bridge);
      expect(editor()).toBeNull();
    });

    it("closes the editor when the frame is replaced", async () => {
      await editorOpen();
      const ref = homeFrame().ref;
      if (typeof ref !== "function") throw new Error("no frame callback");
      act(() => {
        ref(document.createElement("iframe"));
      });
      expect(editor()).toBeNull();
    });
  });

  describe("a text the person typed", () => {
    const NEXT = "b".repeat(64);
    const OTHER = "c".repeat(64);
    const savedAs = (sha256After: string): EpicEditArtboardResponse => ({
      ok: true,
      tid: "headline",
      sha256After,
      splices: [],
    });
    const REFUSAL = "The artboard changed. Select the element again and retry.";
    const editors = () =>
      screen.queryAllByRole<HTMLTextAreaElement>("textbox", {
        name: "Edit element text",
      });
    const texts = (): readonly string[] => editors().map(({ value }) => value);
    async function openField(element: CanvasElement) {
      const before = editors().length;
      await act(async () => {
        homeFrame().onDoubleClick?.(element);
        await Promise.resolve();
      });
      await waitFor(() => expect(editors()).toHaveLength(before + 1));
      return editors()[before];
    }
    async function opened() {
      const view = mountEditing();
      await loadPage(view.bridge);
      return { view, field: await openField(headline()) };
    }
    const sends = async (
      field: HTMLTextAreaElement,
      value: string,
      how: "Enter" | "click elsewhere",
    ): Promise<void> => {
      const count = pendingSaves.length + 1;
      fireEvent.change(field, { target: { value } });
      if (how === "Enter") fireEvent.keyDown(field, { code: "Enter" });
      else {
        act(() => field.blur());
        select(null);
      }
      await waitFor(() => expect(pendingSaves).toHaveLength(count));
    };

    it.each(["Enter", "click elsewhere"] as const)(
      "stays on screen after %s until the board shows it",
      async (how) => {
        const { view, field } = await opened();
        await sends(field, "Hello there", how);
        expect(texts()).toEqual(["Hello there"]);

        await settleSave(0, savedAs(NEXT));
        expect(texts()).toEqual(["Hello there"]);

        await view.replaceBoard(NEXT);
        expect(texts()).toEqual([]);
      },
    );

    it("goes on the answer when the board already shows it", async () => {
      const { view, field } = await opened();
      await sends(field, "Hello there", "Enter");
      await view.replaceBoard(NEXT);
      expect(texts()).toEqual(["Hello there"]);

      await settleSave(0, savedAs(NEXT));
      expect(texts()).toEqual([]);
    });

    describe("saved, while the board's next page loads", () => {
      const replacing = async (answer: "before" | "meanwhile") => {
        const { view, field } = await opened();
        await sends(field, "Hello there", "Enter");
        if (answer === "before") await settleSave(0, savedAs(NEXT));
        view.reportBoard(NEXT);
        losePage();
        expect(texts()).toEqual(["Hello there"]);
        act(() => homeFrame().onBridge?.(pageBridge().bridge));
        if (answer === "meanwhile") await settleSave(0, savedAs(NEXT));
        expect(texts()).toEqual(["Hello there"]);
        return view;
      };

      it.each(["before", "meanwhile"] as const)(
        "stays until the person sees that page, with the answer %s",
        async (answer) => {
          await replacing(answer);
          act(() => homeFrame().onShown?.(true));
          expect(texts()).toEqual([]);
        },
      );

      it("goes when the wait is over and no page has come", async () => {
        const { view, field } = await opened();
        await sends(field, "Hello there", "Enter");
        await settleSave(0, savedAs(NEXT));
        view.reportBoard(NEXT);
        losePage();
        act(() => homeFrame().onShown?.(true));
        expect(texts()).toEqual([]);
      });

      it("goes with a board that has no page any more, such as one panned away", async () => {
        await replacing("before");
        act(() =>
          registries
            .get(ARTIFACT_ID)
            ?.update(HOME, { source: null, bridge: null, sha256: null }),
        );
        expect(texts()).toEqual([]);
      });
    });

    it.each(["Enter", "click elsewhere"] as const)(
      "goes on the answer after %s when the file did not change",
      async (how) => {
        const { field } = await opened();
        await sends(field, "Hello there", how);
        await settleSave(0, savedAs(SHA));
        expect(texts()).toEqual([]);
      },
    );

    it.each(["before", "after"] as const)(
      "goes with a board deleted %s the answer",
      async (when) => {
        const { view, field } = await opened();
        await sends(field, "Hello there", "click elsewhere");
        if (when === "after") await settleSave(0, savedAs(NEXT));
        expect(texts()).toEqual(["Hello there"]);

        view.deleteBoard();
        expect(texts()).toEqual([]);
      },
    );

    it.each(["Enter", "click elsewhere"] as const)(
      "says so and keeps the text when the answer never comes after %s",
      async (how) => {
        const { field } = await opened();
        await sends(field, "Hello there", how);
        await failSave(0);

        expect(
          screen.getByText("The change could not be saved. Try again."),
        ).toBeDefined();
        expect(texts()).toEqual(["Hello there"]);
        expect(field.readOnly).toBe(false);

        // The text can be sent again, whatever is selected by now.
        fireEvent.keyDown(field, { code: "Enter" });
        await waitFor(() => expect(pendingSaves).toHaveLength(2));
        expect(pendingSaves[1].variables.edit).toEqual(
          pendingSaves[0].variables.edit,
        );
      },
    );

    it.each(["saved", "not answered"] as const)(
      "takes no typing from the moment it is sent, before it looks so, and is %s",
      async (outcome) => {
        const { field } = await opened();
        fireEvent.change(field, { target: { value: "Hello there" } });
        await act(async () => {
          fireEvent.keyDown(field, { code: "Enter" });
          while (pendingSaves.length === 0) await Promise.resolve();
          // The field is drawn as read-only only after this.
          expect(field.readOnly).toBe(false);
          fireEvent.change(field, { target: { value: "Hello there, you" } });
        });
        expect(field.readOnly).toBe(true);
        expect(texts()).toEqual(["Hello there"]);

        if (outcome === "saved") await settleSave(0, savedAs(NEXT));
        else await loseAnswer(0);
        expect(texts()).toEqual(["Hello there"]);
        // Without an answer, the person can type on.
        expect(field.readOnly).toBe(outcome === "saved");
        fireEvent.change(field, { target: { value: "Hello again" } });
        expect(texts()).toEqual([
          outcome === "saved" ? "Hello there" : "Hello again",
        ]);
      },
    );

    it("stays on Escape from the moment it is sent, so a refusal is seen", async () => {
      const { field } = await opened();
      fireEvent.change(field, { target: { value: "Hello there" } });
      await act(async () => {
        fireEvent.keyDown(field, { code: "Enter" });
        while (pendingSaves.length === 0) await Promise.resolve();
        // The field is drawn as read-only only after this.
        expect(field.readOnly).toBe(false);
        fireEvent.keyDown(field, { code: "Escape" });
      });
      await settleSave(0, { ok: false, reason: "stale", detail: REFUSAL });
      expect(texts()).toEqual(["Hello there"]);
      expect(screen.getByText(REFUSAL)).toBeDefined();
    });

    it("goes on Escape once it is saved, before its board is there", async () => {
      const { field } = await opened();
      await sends(field, "Hello there", "Enter");
      await settleSave(0, savedAs(NEXT));
      expect(texts()).toEqual(["Hello there"]);
      fireEvent.keyDown(field, { code: "Escape" });
      expect(texts()).toEqual([]);
    });

    describe("sent, and never answered", () => {
      const MAY_BE_SAVED =
        "The change may have been saved. Check the page before making another edit.";
      // As long as the headline it replaces, so the file keeps its length.
      const TEXT = "Hello, world";
      const reads = (): readonly string[] =>
        readSpan.mock.calls.map(([sha256]) => sha256);
      /** The app has read the board's file at `sha256` and drawn with it. */
      const boardIsRead = (sha256: string): Promise<void> =>
        waitFor(() =>
          expect(screen.getByTestId("board-read").textContent).toBe(sha256),
        );
      const unanswered = async (
        how: "no answer" | "the pool's word" | "the word that it was saved",
        element: CanvasElement,
        text: string,
      ) => {
        const view = mountEditing();
        await loadPage(view.bridge);
        const field = await openField(element);
        await sends(field, text, "click elsewhere");
        if (how === "no answer") await loseAnswer(0);
        else
          await settleSave(0, {
            ok: false,
            reason:
              how === "the pool's word"
                ? "outcome-unknown"
                : "accepted-pending",
            detail: MAY_BE_SAVED,
          });
        expect(screen.getByText(MAY_BE_SAVED)).toBeDefined();
        expect(texts()).toEqual([text]);
        return { view, field };
      };

      it.each([
        "no answer",
        "the pool's word",
        "the word that it was saved",
      ] as const)("goes once the board has the text, after %s", async (how) => {
        const { view } = await unanswered(how, headline(), TEXT);
        boardAt.set(NEXT, HTML.replace("Welcome home", TEXT));
        await view.replaceBoard(NEXT);
        await waitFor(() => expect(texts()).toEqual([]));
      });

      it("stays with the text in the file until the person sees its page", async () => {
        const { view } = await unanswered("no answer", headline(), TEXT);
        boardAt.set(NEXT, HTML.replace("Welcome home", TEXT));
        view.reportBoard(NEXT);
        losePage();
        act(() => homeFrame().onBridge?.(pageBridge().bridge));
        await boardIsRead(NEXT);
        expect(texts()).toEqual([TEXT]);

        act(() => homeFrame().onShown?.(true));
        expect(texts()).toEqual([]);
      });

      it("goes once the board has no text left, when it was emptied", async () => {
        const { view } = await unanswered("no answer", headline(), "");
        // Spaces after the element keep the file's length.
        boardAt.set(
          NEXT,
          HTML.replace("Welcome home</h1>", `</h1>${" ".repeat(12)}`),
        );
        await view.replaceBoard(NEXT);
        await waitFor(() => expect(texts()).toEqual([]));
      });

      it("still goes once the board has the text, after sending it again was refused", async () => {
        const { view, field } = await unanswered("no answer", headline(), TEXT);
        fireEvent.keyDown(field, { code: "Enter" });
        await waitFor(() => expect(pendingSaves).toHaveLength(2));
        await settleSave(1, { ok: false, reason: "stale", detail: REFUSAL });
        expect(texts()).toEqual([TEXT]);

        boardAt.set(NEXT, HTML.replace("Welcome home", TEXT));
        await view.replaceBoard(NEXT);
        await waitFor(() => expect(texts()).toEqual([]));
      });

      it("stays for an element without an id, whose place can hold another one by now", async () => {
        const { view } = await unanswered(
          "no answer",
          paragraph(),
          "Plain mixed word",
        );
        boardAt.set(NEXT, HTML.replace("</b> text", "</b> word"));
        await view.replaceBoard(NEXT);
        await boardIsRead(NEXT);
        expect(texts()).toEqual(["Plain mixed word"]);
      });

      it("stays with its message on a board without the text, and can be sent again", async () => {
        const { view, field } = await unanswered("no answer", headline(), TEXT);
        boardAt.set(OTHER, HTML.replace("Welcome home", "Someone else"));
        await view.replaceBoard(OTHER);
        await boardIsRead(OTHER);
        expect(texts()).toEqual([TEXT]);
        expect(screen.getByText(MAY_BE_SAVED)).toBeDefined();

        await sends(field, TEXT, "Enter");
        expect(pendingSaves).toHaveLength(2);
      });

      describe("and then typed back as it was", () => {
        const ORIGINAL = "Welcome home";
        /** Only this replaces the text that may be in the file by now. */
        const TAKES_BACK = {
          kind: "set-text-node",
          index: 0,
          expectedText: TEXT,
          text: ORIGINAL,
        };
        const typedBack = async (how: "Enter" | "click elsewhere") => {
          const opened = await unanswered("no answer", headline(), TEXT);
          act(() => opened.field.focus());
          await sends(opened.field, ORIGINAL, how);
          expect(pendingSaves[1].variables.edit).toEqual(TAKES_BACK);
          expect(texts()).toEqual([ORIGINAL]);
          return opened;
        };

        it.each(["Enter", "click elsewhere"] as const)(
          "sends that after %s, and goes with the board that has it",
          async (how) => {
            const { view } = await typedBack(how);
            await settleSave(1, savedAs(NEXT));
            expect(texts()).toEqual([ORIGINAL]);
            await view.replaceBoard(NEXT);
            expect(texts()).toEqual([]);
          },
        );

        it("goes on the answer when the first text was never saved", async () => {
          await typedBack("Enter");
          await settleSave(1, savedAs(SHA));
          expect(texts()).toEqual([]);
        });

        it("stays with its message when that is not answered either, and can be sent again", async () => {
          const { field } = await typedBack("Enter");
          await loseAnswer(1);
          expect(texts()).toEqual([ORIGINAL]);
          expect(screen.getByText(MAY_BE_SAVED)).toBeDefined();

          await sends(field, ORIGINAL, "Enter");
          expect(pendingSaves[2].variables.edit).toEqual(TAKES_BACK);
        });

        it("stays with the refusal when it is refused", async () => {
          const { field } = await typedBack("Enter");
          await settleSave(1, { ok: false, reason: "stale", detail: REFUSAL });
          expect(texts()).toEqual([ORIGINAL]);
          expect(screen.getByText(REFUSAL)).toBeDefined();

          await sends(field, ORIGINAL, "Enter");
          expect(pendingSaves[2].variables.edit).toEqual(TAKES_BACK);
        });
      });

      it("stays when the person has typed on by then", async () => {
        const { view, field } = await unanswered("no answer", headline(), TEXT);
        fireEvent.change(field, { target: { value: `${TEXT}, and more` } });
        boardAt.set(NEXT, HTML.replace("Welcome home", TEXT));
        await view.replaceBoard(NEXT);
        // Nothing is left to look for in the board.
        expect(reads()).not.toContain(NEXT);
        expect(texts()).toEqual([`${TEXT}, and more`]);
      });
    });

    it("waits as long as it takes for a saved text's board, and then goes", async () => {
      const { view, field } = await opened();
      await sends(field, "Hello there", "click elsewhere");
      await settleSave(0, savedAs(NEXT));
      // The connection is away: the same revision comes back first.
      const again = pageBridge();
      act(() => homeFrame().onBridge?.(again.bridge));
      expect(texts()).toEqual(["Hello there"]);

      await view.replaceBoard(NEXT);
      expect(texts()).toEqual([]);
    });

    it.each(["Enter", "click elsewhere"] as const)(
      "keeps the text and the refusal after %s when someone else's change came first",
      async (how) => {
        const { view, field } = await opened();
        await sends(field, "Hello there", how);
        await view.replaceBoard(OTHER);
        await settleSave(0, { ok: false, reason: "stale", detail: REFUSAL });

        expect(screen.getByText(REFUSAL)).toBeDefined();
        expect(texts()).toEqual(["Hello there"]);
      },
    );

    it("goes on Escape after a refusal, and the text can be opened again", async () => {
      const { field } = await opened();
      await sends(field, "Hello there", "click elsewhere");
      await settleSave(0, { ok: false, reason: "stale", detail: REFUSAL });
      fireEvent.keyDown(field, { code: "Escape" });
      expect(texts()).toEqual([]);

      expect((await openField(headline())).value).toBe("Welcome home");
    });

    it("keeps a first text's refusal while a second one is open and saved", async () => {
      const { view, field } = await opened();
      await sends(field, "Hello there", "click elsewhere");
      const second = await openField(paragraph());
      expect(texts()).toEqual(["Hello there", "Plain mixed text"]);

      await settleSave(0, { ok: false, reason: "stale", detail: REFUSAL });
      expect(screen.getByText(REFUSAL)).toBeDefined();
      expect(document.activeElement).toBe(second);

      await sends(second, "Plain MIXED text", "Enter");
      await settleSave(1, savedAs(NEXT));
      await view.replaceBoard(NEXT);
      expect(texts()).toEqual(["Hello there"]);
      expect(screen.getByText(REFUSAL)).toBeDefined();
    });

    describe("typed, and not sent yet when the board is replaced", () => {
      const typedAndReplaced = async (element: CanvasElement) => {
        const view = mountEditing();
        await loadPage(view.bridge);
        const field = await openField(element);
        fireEvent.change(field, { target: { value: "Typed text" } });
        await view.replaceBoard(OTHER);
        return { view, field };
      };

      it("stays with its text, and a field nobody typed in goes", async () => {
        const { field } = await typedAndReplaced(headline());
        expect(texts()).toEqual(["Typed text"]);
        expect(field.isConnected).toBe(true);
        expect(document.activeElement).toBe(field);
        cleanup();

        const { view } = await opened();
        await view.replaceBoard(OTHER);
        expect(texts()).toEqual([]);
      });

      it.each(["Enter", "click elsewhere"] as const)(
        "is saved after %s, and stays until the board shows it",
        async (how) => {
          const { view, field } = await typedAndReplaced(headline());
          await sends(field, "Typed text, and more", how);
          expect(pendingSaves[0].variables.selection.element.tid).toBe(
            "headline",
          );

          await settleSave(0, savedAs(NEXT));
          expect(texts()).toEqual(["Typed text, and more"]);
          await view.replaceBoard(NEXT);
          expect(texts()).toEqual([]);
        },
      );

      it.each([
        ["an element without an id", paragraph, REFUSAL],
        ["an element that is gone", headline, "This element is gone."],
      ])("keeps the text and shows why %s cannot be saved", async (...row) => {
        const [, element, detail] = row;
        const view = mountEditing();
        await loadPage(view.bridge);
        const field = await openField(element());
        const typed = `${field.value}!`;
        fireEvent.change(field, { target: { value: typed } });
        await view.replaceBoard(OTHER);
        await sends(field, typed, "Enter");
        await settleSave(0, { ok: false, reason: "refused", detail });

        expect(screen.getByText(detail)).toBeDefined();
        expect(texts()).toEqual([typed]);
        expect(field.readOnly).toBe(false);
      });

      it("stays while an earlier text's board arrives", async () => {
        const { view, field } = await opened();
        await sends(field, "Hello there", "click elsewhere");
        const second = await openField(paragraph());
        fireEvent.change(second, { target: { value: "Plain MIXED text" } });
        await settleSave(0, savedAs(NEXT));
        await view.replaceBoard(NEXT);
        expect(texts()).toEqual(["Plain MIXED text"]);
        expect(document.activeElement).toBe(second);
      });

      it("goes on Escape, and without a save when the text is back as it was", async () => {
        const { field } = await typedAndReplaced(headline());
        fireEvent.keyDown(field, { code: "Escape" });
        expect(texts()).toEqual([]);
        cleanup();

        const again = await typedAndReplaced(headline());
        fireEvent.change(again.field, { target: { value: "Welcome home" } });
        act(() => again.field.blur());
        expect(texts()).toEqual([]);
        expect(pendingSaves).toHaveLength(0);
      });
    });

    it("gives the keyboard to the canvas when it goes with the keyboard in it", async () => {
      const { view, field } = await opened();
      await sends(field, "Hello there", "Enter");
      expect(document.activeElement).toBe(field);
      await settleSave(0, savedAs(NEXT));
      await view.replaceBoard(NEXT);

      expect(document.activeElement?.hasAttribute("data-canvas-surface")).toBe(
        true,
      );
      expect(pendingSaves).toHaveLength(1);
    });

    it("leaves the keyboard where the person clicked", async () => {
      const { view, field } = await opened();
      await sends(field, "Hello there", "click elsewhere");
      const elsewhere = screen.getByRole("button", {
        name: `Pick board:${HOME}`,
      });
      act(() => elsewhere.focus());
      await settleSave(0, savedAs(NEXT));
      await view.replaceBoard(NEXT);
      expect(document.activeElement).toBe(elsewhere);
    });
  });

  describe("a new size, until the board shows it", () => {
    const AFTER = "b".repeat(64);
    const preview = (): Element | null =>
      document.querySelector("[data-canvas-saving-preview]");

    /** The headline dragged to a new size, with its save on the way. */
    async function resized() {
      installPointerCapture();
      const view = mountEditing();
      select(selectionOf(headline()));
      await loadPage(view.bridge);
      const { ref } = homeFrame();
      if (typeof ref !== "function") throw new Error("the frame has no ref");
      act(() => {
        ref(frameWith(FRAME_ACTUAL));
      });
      const corner = await screen.findByRole("button", {
        name: "Resize element bottom right",
      });
      const at = { button: 0, pointerId: 1 };
      fireEvent.pointerDown(corner, { ...at, clientX: 100, clientY: 50 });
      fireEvent.pointerUp(corner, { ...at, clientX: 140, clientY: 70 });
      await waitFor(() => expect(pendingSaves).toHaveLength(1));
      return view;
    }
    const saved = (): Promise<void> =>
      settleSave(0, {
        ok: true,
        tid: "headline",
        sha256After: AFTER,
        splices: [],
      });

    it.each([
      ["the saved version", AFTER],
      ["somebody else's version", "c".repeat(64)],
    ])("stays until the page of %s is ready", async (_name, sha256) => {
      const { reportBoard } = await resized();
      await saved();
      // Clicking elsewhere does not bring the old size back either.
      select(null);
      expect(preview()).not.toBeNull();

      reportBoard(sha256);
      act(() => homeFrame().onBridge?.(null));
      expect(preview()).not.toBeNull();
      act(() => homeFrame().onBridge?.(pageBridge().bridge));
      expect(preview()).not.toBeNull();
      act(() => homeFrame().onStatus("ready"));
      expect(preview()).toBeNull();
    });

    it("stays when the page is replaced before the answer comes, until it is ready", async () => {
      const { reportBoard } = await resized();
      reportBoard(AFTER);
      act(() => homeFrame().onBridge?.(null));
      act(() => homeFrame().onBridge?.(pageBridge().bridge));
      await saved();
      expect(preview()).not.toBeNull();
      act(() => homeFrame().onStatus("ready"));
      expect(preview()).toBeNull();
    });

    it("goes when the page cannot be shown", async () => {
      await resized();
      await saved();
      act(() => homeFrame().onStatus("crashed"));
      expect(preview()).toBeNull();
    });

    it("goes with its message when nobody answered and the selection goes", async () => {
      await resized();
      await loseAnswer(0);
      expect(preview()).not.toBeNull();
      expect(screen.getByText(/may have been saved/)).toBeTruthy();
      select(null);
      expect(preview()).toBeNull();
    });

    it("goes when nobody answers after the selection went", async () => {
      await resized();
      select(null);
      expect(preview()).not.toBeNull();
      await loseAnswer(0);
      expect(preview()).toBeNull();
    });

    const holdsSpace = (): void => {
      fireEvent.keyDown(screen.getByLabelText("Canvas"), { code: "Space" });
    };
    const takesHand = (): void => {
      fireEvent.click(screen.getByRole("button", { name: "Hand (H)" }));
    };
    it.each([
      ["Space is held", holdsSpace],
      ["the hand tool is taken", takesHand],
    ])("stays while %s, until the board shows it", async (_name, pans) => {
      const { reportBoard } = await resized();
      pans();
      expect(preview()).not.toBeNull();
      await saved();
      expect(preview()).not.toBeNull();
      reportBoard(AFTER);
      act(() => homeFrame().onBridge?.(pageBridge().bridge));
      act(() => homeFrame().onStatus("ready"));
      expect(preview()).toBeNull();
    });

    it("goes when the save is refused while Space is held", async () => {
      await resized();
      holdsSpace();
      await settleSave(0, { ok: false, reason: "stale", detail: "Refused." });
      expect(preview()).toBeNull();
    });

    it("goes when the board is played, and does not come back", async () => {
      await resized();
      await saved();
      const user = userEvent.setup();
      await user.click(
        screen.getByRole("button", { name: "Play Home on canvas" }),
      );
      expect(preview()).toBeNull();
      await user.click(screen.getByRole("button", { name: /^Stop Home/ }));
      expect(preview()).toBeNull();
    });

    it("does not come back with a board that was gone meanwhile", async () => {
      const { deleteBoard, reportBoard } = await resized();
      await saved();
      deleteBoard();
      expect(preview()).toBeNull();
      reportBoard(SHA);
      expect(preview()).toBeNull();
    });
  });

  describe("text that a script changed", () => {
    const CHANGED =
      "This text was changed by a script. Ask the agent to change it.";
    const doubleClick = async (element: CanvasElement): Promise<void> => {
      await act(async () => {
        homeFrame().onDoubleClick?.(element);
        await Promise.resolve();
      });
    };

    it("says so, and opens no editor, when the live text differs from the source", async () => {
      const view = mountEditing();
      select(selectionOf(headline()));
      await loadPage(view.bridge);
      await doubleClick({
        ...headline(),
        textSnapshot: {
          content: "Welcome back",
          nodes: ["Welcome back"],
          textOnly: true,
        },
      });

      expect(await screen.findByText(CHANGED)).toBeDefined();
      expect(
        screen.queryByRole("textbox", { name: "Edit element text" }),
      ).toBeNull();
    });

    it("says so, and opens no editor, when the page sent no snapshot", async () => {
      const view = mountEditing();
      select(selectionOf(headline()));
      await loadPage(view.bridge);
      await doubleClick({ ...headline(), textSnapshot: null });

      expect(await screen.findByText(CHANGED)).toBeDefined();
    });

    it("refuses the save when the text changed after the editor opened", async () => {
      const view = mountEditing();
      select(selectionOf(headline()));
      await loadPage(view.bridge);
      await doubleClick(headline());
      const field = await screen.findByRole("textbox", {
        name: "Edit element text",
      });

      // A script rewrites the heading while the person is typing.
      view.describeElement.mockImplementation((locator) => {
        const original = describedElement(locator);
        return Promise.resolve(
          original === null || original.tagName !== "h1"
            ? original
            : {
                ...original,
                textSnapshot: {
                  content: "Rewritten by a script",
                  nodes: ["Rewritten by a script"],
                  textOnly: true,
                },
              },
        );
      });
      fireEvent.change(field, { target: { value: "Hello there" } });
      fireEvent.keyDown(field, { code: "Enter" });

      // The refusal is shown once the editor has read the rewritten text.
      expect(await screen.findByText(CHANGED)).toBeDefined();
      expect(pendingSaves).toHaveLength(0);
      expect(field).toHaveProperty("value", "Hello there");
    });
  });
});
