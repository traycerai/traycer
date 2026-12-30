import { createMemoryHistory } from "@tanstack/react-router";
import { routerAdapterFor } from "@/lib/keybindings/router-adapter";
import { useTabRecoveryHistory } from "@/lib/tab-recovery/history";
import { reopenClosedTab } from "@/lib/tab-recovery/reopen";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  resetTabsStoreForTest,
  seedActiveEpicTabInTabsStore,
} from "@/stores/tabs/test-support/tabs-store-fixtures";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createStore } from "zustand/vanilla";
import type { CanvasNote } from "@traycer/protocol/persistence/epic/canvas-layout";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useAnchorPositionsStore } from "@/stores/comments/anchor-positions-store";
import {
  clearCommentEditorRegistryForTests,
  requestCommentThreadAnchorReveal,
} from "@/lib/comments/comment-editor-registry";
import { putTileInFront } from "@/lib/comments/__tests__/comment-tile-test-support";
import {
  composerEditorAt,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import { CanvasArtifactEditor } from "../canvas-artifact-editor";
import { CanvasSelectionProvider } from "../canvas-selection-provider";
import { CanvasFrameEventsContext } from "../canvas-surface-context";
import type { RecordsCanvasLayoutStore } from "../records-canvas-layout-store";
import {
  ARTIFACT_ID,
  storeFromFixture,
  type FixtureCanvasStore,
} from "./canvas-fixtures";

import { ObjectArtifactTile } from "@/components/epic-canvas/renderers/object-artifact-tile";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import { createKeyedLostAnswerHost } from "@/lib/host/test-support/keyed-lost-answer-host";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCanvasSelectionStore } from "../canvas-selection-store";
import {
  canvasElement,
  disposeBridges,
  realBridge,
  textSelection,
} from "./canvas-edit-test-support";
import type { CanvasElement } from "@/lib/sandbox/canvas-bridge";
import type { CanvasFrameEvents } from "../canvas-frame";
import { TileFindContext } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import {
  activateTile,
  leaveEveryTile,
} from "@/stores/tile-find/test-support/activate-tile";

const artifact = {
  id: ARTIFACT_ID,
  kind: "canvas",
  title: "Canvas",
  folderName: "canvas",
  parentId: null,
  artifactRoomId: null,
  createdAt: 0,
  updatedAt: 0,
  status: null,
  createdManually: true,
} as const;
const projections = {
  available: true,
  layout: null as RecordsCanvasLayoutStore | null,
};
vi.mock("@/lib/epic-selectors", async (original) => ({
  ...(await original<typeof import("@/lib/epic-selectors")>()),
  useArtifactById: () => (projections.available ? artifact : null),
}));
vi.mock("../use-canvas-layout", async (original) => ({
  ...(await original<typeof import("../use-canvas-layout")>()),
  useRecordsCanvasLayout: () =>
    projections.layout === null
      ? null
      : { store: projections.layout, failure: null },
}));
vi.mock("@/providers/use-runner-host", async (original) => ({
  ...(await original<typeof import("@/providers/use-runner-host")>()),
  useRunnerHostOrNull: () => ({ menu: { platform: "linux" } }),
}));
vi.mock("@/hooks/epic/use-epic-html-artifact-version", () => ({
  useEpicHtmlArtifactVersion: () => ({ selectedVersion: null }),
  projectedHtmlArtifactSelection: () => null,
}));
vi.mock("@/hooks/epic/use-epic-file-artifact-version", () => ({
  useEpicFileArtifactVersion: () => ({ object: null }),
}));

// The real React Flow runs: the pane press is the thing under test. Only what
// jsdom lacks is stood in for, and the sandboxed board frames render as plain
// elements.

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
const listed = vi.hoisted(() => ({
  threads: [] as CommentThreadWire[],
}));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => listed.threads,
}));
vi.mock("@/providers/use-open-epic-handle", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/providers/use-open-epic-handle")
  >()),
  useOpenEpicHandle: () => ({
    store: createStore(() => ({
      chats: {},
      artifacts: { byId: { [ARTIFACT_ID]: artifact }, allIds: [ARTIFACT_ID] },
    })),
  }),
}));
vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => false,
}));
vi.mock("@/components/comments/anchored-draft-send-to-chat", () => ({
  AnchoredDraftSendToChatSlot: () => null,
}));

class StubResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const DISCARD_QUESTION =
  "Discard this comment draft? Unsaved text will be lost.";

function emptyCanvas() {
  return storeFromFixture({
    pages: [
      { id: "page-1", name: "Flow" },
      { id: "page-2", name: "Details" },
    ],
    boards: {},
    notes: {},
    order: [],
  });
}

/** What the provider last gave the editor, for what a board's page tells it. */
const editorEvents: { current: CanvasFrameEvents | null } = { current: null };

function EditorInProvider() {
  const events = useContext(CanvasFrameEventsContext);
  useEffect(() => {
    editorEvents.current = events;
  }, [events]);
  const [layout] = useState(() => projections.layout ?? emptyCanvas());
  // The editor renders the provider's draft box itself.
  return (
    <CanvasArtifactEditor
      artifactId={ARTIFACT_ID}
      store={layout}
      user={{ name: "Ada", color: "#112233" }}
      sourceForBoard={() => null}
      boardFiles={null}
      frameEvents={events}
      liveSlotBudget={0}
      boardByteLengths={null}
    />
  );
}

/** The canvas as the tile `tileInstanceId` draws it. */
function tree(tileInstanceId: string): ReactNode {
  return (
    <TileFindContext
      value={{ tileInstanceId, registerAdapter: () => () => undefined }}
    >
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <SurfacePresentationBoundary visible focused>
            <CanvasSelectionProvider
              draftOwner={tileInstanceId}
              epicId="epic-1"
              artifactId={ARTIFACT_ID}
              artifactTitle="Canvas"
              artifactType="canvas"
              hostId="host-1"
              viewTabId="tab-1"
            >
              <EditorInProvider />
            </CanvasSelectionProvider>
          </SurfacePresentationBoundary>
        </TooltipProvider>
      </QueryClientProvider>
    </TileFindContext>
  );
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  recordNegotiatedHostManifest("host-1", {
    "epic.createCommentThread": { major: 1, minor: 3 },
  });
});

afterEach(() => {
  cleanup();
  useAnchoredDraftStore.setState({ byEpicId: {} });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  projections.available = true;
  projections.layout = null;
  listed.threads = [];
  leaveEveryTile();
  clearCommentEditorRegistryForTests();
  useCommentThreadsStore.setState({ activeByEpicId: {} });
});

/** The canvas in two tiles of a split task, which draw the same document. */
function renderInTwoTiles(
  layout: FixtureCanvasStore,
): readonly [HTMLElement, HTMLElement] {
  projections.layout = layout;
  const inTile = (tileInstanceId: string): HTMLElement =>
    render(tree(tileInstanceId)).container;
  return [inTile("tile-first"), inTile("tile-second")];
}

function pane(root: ParentNode): HTMLElement {
  const found = root.querySelector<HTMLElement>(".react-flow__pane");
  if (found === null) throw new Error("no canvas pane");
  return found;
}

function drawnItem(noteId: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(
    `.react-flow__node[data-id="note:${noteId}"]`,
  );
  if (node === null) throw new Error(`no drawn item ${noteId}`);
  return node;
}

/**
 * Until React Flow hands the editor its instance, which it does on a timer, a
 * click is recorded where it is in the window and not where it is on the canvas.
 * The zoom control is enabled from then on.
 */
async function canvasStarted(): Promise<void> {
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: /, zoom$/ }).hasAttribute("disabled"),
    ).toBe(false),
  );
}

/** The canvas place under a point of the window, by the view the canvas draws. */
function placeUnder(x: number, y: number): { x: number; y: number } {
  const view = document.querySelector<HTMLElement>(".react-flow__viewport");
  const [panX, panY, zoom] = (
    view?.style.transform.match(/-?[\d.]+/g) ?? []
  ).map(Number);
  return { x: (x - panX) / zoom, y: (y - panY) / zoom };
}

function openDirtyPin(): string {
  render(tree("canvas-tile"));
  fireEvent.click(screen.getByRole("button", { name: /Comment/ }));
  fireEvent.click(pane(document));
  typeIntoEditor(composerEditorAt(0), "pinned words");
  const draftId = useAnchoredDraftStore.getState().byEpicId["epic-1"]?.draftId;
  if (draftId === undefined) throw new Error("the pane click opened no pin");
  return draftId;
}

describe("a press on the canvas pane while comments are on and a draft holds text", () => {
  it("asks nothing at the press and once at the click that pins", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const first = openDirtyPin();

    fireEvent.pointerDown(pane(document), { button: 0 });
    expect(confirm).not.toHaveBeenCalled();

    fireEvent.click(pane(document));

    expect(confirm).toHaveBeenCalledExactlyOnceWith(DISCARD_QUESTION);
    expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]?.draftId).toBe(
      first,
    );
    expect(composerEditorAt(0).getText()).toBe("pinned words");
  });

  it("leaves the draft and its text open when the press is a drag that pins nothing", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const first = openDirtyPin();

    fireEvent.pointerDown(pane(document), {
      button: 0,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerMove(pane(document), { clientX: 300, clientY: 200 });
    fireEvent.pointerUp(pane(document), { clientX: 300, clientY: 200 });

    expect(confirm).not.toHaveBeenCalled();
    expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]?.draftId).toBe(
      first,
    );
    expect(composerEditorAt(0).getText()).toBe("pinned words");
  });

  it("gives the keyboard back to the box when the other pane's canvas was clicked and the question declined", () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const [first, second] = renderInTwoTiles(emptyCanvas());
    for (const view of [first, second])
      fireEvent.click(within(view).getByRole("button", { name: /Comment/ }));
    fireEvent.click(pane(first));
    typeIntoEditor(composerEditorAt(0), "pinned words");
    // Past the focus a new box gives itself.
    act(() => {
      vi.advanceTimersByTime(100);
    });
    const field = composerEditorAt(0).view.dom;
    expect(document.activeElement).toBe(field);
    // The press on the other pane takes the keyboard out of the box.
    act(() => field.blur());

    fireEvent.click(pane(second));
    act(() => {
      vi.advanceTimersByTime(100);
    });

    expect(confirm).toHaveBeenCalledExactlyOnceWith(DISCARD_QUESTION);
    expect(document.activeElement).toBe(field);
    expect(composerEditorAt(0).getText()).toBe("pinned words");
  });
});

describe("a comment on an item drawn on the canvas", () => {
  /** Clicks the drawn item with this id, as React Flow hears a click. */
  function clickItem(noteId: string): HTMLElement {
    const node = drawnItem(noteId);
    fireEvent.click(node);
    return node;
  }

  function renderDrawn(notes: readonly (readonly [string, CanvasNote])[]) {
    const layout = emptyCanvas();
    for (const [noteId, note] of notes) layout.addNote(noteId, note);
    projections.layout = layout;
    render(tree("canvas-tile"));
    return layout;
  }

  it("is tied to the item clicked, and quotes it", () => {
    // A family, a flag and "I want" in Persian.
    const JOINED =
      "\u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u{1F1EE}\u{1F1F3} \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645";
    // Each kind, and the words its thread quotes it by.
    const drawn: readonly (readonly [CanvasNote, string])[] = [
      [{ type: "sticky", text: " Start\nhere " }, 'note "Start here"'],
      // A control character reads as a space.
      [{ type: "title", text: "Pay\u0007now" }, 'text "Pay now"'],
      // What reorders text or cannot be seen is left out. The joiners that
      // hold a family emoji and a Persian word together stay, as do flags.
      [
        {
          type: "title",
          text: `Pa\u00ADy\u202E\u200B\u2060\uFFF9\uFFFF\uD800now ${JOINED}`,
        },
        `text "Paynow ${JOINED}"`,
      ],
      [{ type: "rect" }, "rectangle"],
      [{ type: "oval" }, "oval"],
      [{ type: "line" }, "line"],
      [{ type: "arrow" }, "arrow"],
      [{ type: "pen" }, "pen stroke"],
      [{ type: "image" }, "image"],
      [{ type: "sticky", text: "  " }, "note"],
      // A joiner with nothing before it to join shows nothing.
      [
        { type: "sticky", text: "\u034FPay\n\u200D\u200Cnow" },
        'note "Pay now"',
      ],
      [{ type: "sticky", text: "\u200D \u034F" }, "note"],
      // A letter under more marks than a quote holds is passed over.
      [
        { type: "sticky", text: `Pay no${"w".padEnd(90, "\u0301")}w` },
        'note "Pay now"',
      ],
      // The emoji would end past the 80th code unit, so the quote ends before
      // it, whole, and nothing that follows is pulled up.
      [
        { type: "sticky", text: `${"x".repeat(79)}\u{1F600}y` },
        `note "${"x".repeat(79)}"`,
      ],
    ];
    renderDrawn(drawn.map(([note], index) => [`item-${index}`, note]));
    fireEvent.click(screen.getByRole("button", { name: /Comment/ }));

    const boxes = drawn.map((_item, index) => {
      clickItem(`item-${index}`);
      const draft = useAnchoredDraftStore.getState().byEpicId["epic-1"];
      return { anchor: draft?.anchor, quotedText: draft?.quotedText };
    });

    expect(boxes).toMatchObject(
      drawn.map(([, quote], index) => ({
        anchor: {
          kind: "canvas-point",
          page: "page-1",
          noteId: `item-${index}`,
          label: quote,
        },
        quotedText: quote,
      })),
    );
  });

  it("is not started by a click while comments are off", () => {
    renderDrawn([["box", { type: "rect" }]]);

    const node = clickItem("box");

    // The click did reach the item: it is selected.
    expect(node.classList).toContain("selected");
    expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toBeUndefined();
  });

  it("keeps the words typed for an item clicked again, and moves the comment to the click", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const layout = renderDrawn([
      ["box", { type: "sticky", text: "Start" }],
      ["other", { type: "rect", x: 400 }],
    ]);
    await canvasStarted();
    fireEvent.click(screen.getByRole("button", { name: /Comment/ }));
    fireEvent.click(drawnItem("box"), { clientX: 40, clientY: 30 });
    typeIntoEditor(composerEditorAt(0), "about the box");
    const first = useAnchoredDraftStore.getState().byEpicId["epic-1"]?.draftId;
    // The item is rewritten between the two clicks.
    act(() => layout.updateNote("box", { text: "Start here" }, false));

    fireEvent.click(drawnItem("box"), { clientX: 90, clientY: 70 });

    expect(confirm).not.toHaveBeenCalled();
    const kept = useAnchoredDraftStore.getState().byEpicId["epic-1"];
    expect(kept).toMatchObject({
      draftId: first,
      anchor: {
        noteId: "box",
        ...placeUnder(90, 70),
        label: 'note "Start here"',
      },
      quotedText: 'note "Start here"',
      rect: { ...placeUnder(90, 70), width: 0, height: 0 },
    });
    expect(composerEditorAt(0).getText()).toBe("about the box");

    // Another item's comment would replace these words, so that still asks.
    fireEvent.click(drawnItem("other"), { clientX: 420, clientY: 30 });

    expect(confirm).toHaveBeenCalledExactlyOnceWith(DISCARD_QUESTION);
    expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toEqual(kept);
  });

  /** The drawn items that have an outline on them. */
  function outlinedItems(): (string | null | undefined)[] {
    return Array.from(
      document.querySelectorAll("[data-canvas-selection-outline]"),
      (outline) => outline.closest("[data-id]")?.getAttribute("data-id"),
    );
  }

  // A finger has no pointer to hover with, and the select tool picks a mark
  // by pressing it.
  it.each([
    { pointerType: "mouse", commenting: true, outlined: ["note:box"] },
    { pointerType: "touch", commenting: true, outlined: [] },
    { pointerType: "mouse", commenting: false, outlined: [] },
  ])(
    "outlines an item under a $pointerType, commenting $commenting",
    ({ pointerType, commenting, outlined }) => {
      renderDrawn([["box", { type: "rect" }]]);
      if (commenting)
        fireEvent.click(screen.getByRole("button", { name: /Comment/ }));
      const box = drawnItem("box").firstElementChild;
      if (box === null) throw new Error("the item has no box");

      fireEvent.pointerEnter(box, { pointerType });

      expect(outlinedItems()).toEqual(outlined);
    },
  );

  it("keeps an outline on the item its comment box is open on, in that view of that canvas", () => {
    renderDrawn([
      ["box", { type: "rect" }],
      ["other", { type: "rect", x: 400 }],
    ]);
    fireEvent.click(screen.getByRole("button", { name: /Comment/ }));
    clickItem("box");
    expect(outlinedItems()).toEqual(["note:box"]);
    const draft = useAnchoredDraftStore.getState().byEpicId["epic-1"];
    if (draft === undefined) throw new Error("the click opened no box");

    // A copy of a canvas keeps its items' ids, and another view has its own
    // box.
    for (const elsewhere of [
      { tileId: "another-tile" },
      { artifactId: "another-canvas" },
    ]) {
      act(() =>
        useAnchoredDraftStore
          .getState()
          .setDraft("epic-1", { ...draft, ...elsewhere }),
      );
      expect(outlinedItems()).toEqual([]);
    }
  });

  function threadOn(noteId: string): CommentThreadWire {
    return {
      threadId: `on-${noteId}`,
      resolved: false,
      createdAt: 1,
      comments: [],
      data: {
        createdByUserId: "user-1",
        anchorKind: "canvas-point",
        page: "page-1",
        x: 0,
        y: 0,
        noteId,
      },
    };
  }

  /** The pins drawn, and the threads that still have a place to open. */
  function pinsAndPlaces() {
    const { positions } =
      useAnchorPositionsStore.getState().mapByKey[`epic-1::${ARTIFACT_ID}`];
    return {
      pins: Array.from(document.querySelectorAll("[data-comment-pin]"), (pin) =>
        pin.getAttribute("data-comment-pin"),
      ),
      placed: [...positions.keys()].sort(),
    };
  }

  // A thread with no place is listed as "Anchor missing".
  it("keeps its pin and place only while the item exists", () => {
    listed.threads = [threadOn("away"), threadOn("box")];
    const layout = renderDrawn([
      ["box", { type: "rect" }],
      ["away", { type: "rect", page: "page-2" }],
    ]);
    // An item on another page is not shown here, and is not missing either.
    const both = { pins: ["on-box"], placed: ["on-away", "on-box"] };
    expect(pinsAndPlaces()).toEqual(both);

    act(() => layout.removeNotes(["box"]));
    expect(pinsAndPlaces()).toEqual({ pins: [], placed: ["on-away"] });

    // Undoing the delete puts the item back under its id.
    act(() => layout.addNote("box", { type: "rect" }));
    expect(pinsAndPlaces()).toEqual(both);
  });

  it("moves a pin on a spot of a board with someone else's drag of the board", () => {
    listed.threads = [
      {
        ...threadOn("box"),
        data: {
          createdByUserId: "user-1",
          anchorKind: "canvas-point",
          page: "page-1",
          x: 0,
          y: 0,
          board: "boards/home.html",
          boardX: 40,
          boardY: 30,
        },
      },
    ];
    const layout = storeFromFixture({
      pages: [{ id: "page-1", name: "Flow" }],
      boards: { "boards/home.html": { x: 100, y: 50, w: 300, h: 200 } },
      notes: {},
      order: ["boards/home.html"],
    });
    projections.layout = layout;
    render(tree("canvas-tile"));
    const spot = () => {
      const pin = document.querySelector<HTMLElement>("[data-comment-pin]");
      return [
        parseFloat(pin?.style.left ?? ""),
        parseFloat(pin?.style.top ?? ""),
      ];
    };
    const [left, top] = spot();

    act(() =>
      layout.peer.last.drag({
        page: "page-1",
        user: { name: "Grace", color: "#445566" },
        items: [{ kind: "board", id: "boards/home.html", x: 500, y: 250 }],
      }),
    );

    // 400 across and 200 down on the canvas, at whatever zoom the pane has.
    const [movedLeft, movedTop] = spot();
    expect(movedLeft - left).toBeGreaterThan(0);
    expect((movedTop - top) / (movedLeft - left)).toBeCloseTo(0.5, 6);
  });

  describe("opening a thread from the list", () => {
    /** Gives every canvas drawn from here on an 800x600 pane, on a fake clock. */
    function sizeCanvases(): void {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      // The root text size a pin's rem is measured by.
      document.documentElement.style.fontSize = "16px";
      onTestFinished(() => {
        document.documentElement.style.fontSize = "";
      });
      // React Flow reads the canvas by its offset size.
      for (const [size, pixels] of [
        ["offsetWidth", 800],
        ["offsetHeight", 600],
      ] as const)
        vi.spyOn(HTMLElement.prototype, size, "get").mockReturnValue(pixels);
    }

    /** A drawn canvas of 800x600, on the first page. */
    function openSizedCanvas(
      notes: readonly (readonly [string, CanvasNote])[],
    ): FixtureCanvasStore {
      sizeCanvases();
      const layout = renderDrawn(notes);
      act(() => {
        vi.advanceTimersByTime(100);
      });
      return layout;
    }

    function openThread(threadId: string): void {
      act(() => {
        putTileInFront("tab-1", "canvas-tile");
        useCommentThreadsStore.getState().setActiveThread("epic-1", threadId);
        requestCommentThreadAnchorReveal(
          {
            epicId: "epic-1",
            artifactId: ARTIFACT_ID,
            viewTabId: "tab-1",
            tileInstanceId: "canvas-tile",
          },
          threadId,
        );
      });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
    }

    function pinOf(threadId: string): HTMLElement {
      const pin = document.querySelector<HTMLElement>(
        `[data-comment-pin="${threadId}"]`,
      );
      if (pin === null) throw new Error(`no pin for ${threadId}`);
      return pin;
    }

    function expectSpotAt(threadId: string, x: number, y: number): void {
      const { left, top } = pinOf(threadId).style;
      expect(parseFloat(left)).toBeCloseTo(x, 6);
      expect(parseFloat(top)).toBeCloseTo(y, 6);
    }

    // The threads were started at (0, 0); the item is far from there.
    const FAR_ITEM = [
      "away",
      { type: "rect", page: "page-2", x: 1000, y: 500, w: 200 },
    ] as const;

    it("takes the reader to the item on its page, where it is now", () => {
      listed.threads = [threadOn("away")];
      openSizedCanvas([FAR_ITEM]);

      openThread("on-away");

      // The pin is drawn only on the item's page, and its spot is mid-pane.
      expectSpotAt("on-away", 400, 300);
    });

    it("centers where someone else is dragging the item", () => {
      listed.threads = [threadOn("away")];
      const layout = openSizedCanvas([FAR_ITEM]);
      act(() =>
        layout.peer.last.drag({
          page: "page-2",
          user: { name: "Grace", color: "#445566" },
          items: [{ kind: "note", id: "away", x: 3000, y: 2000 }],
        }),
      );

      openThread("on-away");

      expectSpotAt("on-away", 400, 300);
    });

    /** A board on the second page, which someone else is dragging elsewhere. */
    function openWhileBoardIsDragged(): void {
      sizeCanvases();
      const layout = storeFromFixture({
        pages: [
          { id: "page-1", name: "Flow" },
          { id: "page-2", name: "Details" },
        ],
        boards: {
          "boards/home.html": {
            page: "page-2",
            x: 1000,
            y: 500,
            w: 300,
            h: 200,
          },
        },
        notes: {},
        order: ["boards/home.html"],
      });
      projections.layout = layout;
      render(tree("canvas-tile"));
      act(() => {
        vi.advanceTimersByTime(100);
      });
      act(() =>
        layout.peer.last.drag({
          page: "page-2",
          user: { name: "Grace", color: "#445566" },
          items: [{ kind: "board", id: "boards/home.html", x: 3000, y: 2000 }],
        }),
      );
    }

    it("centers a spot of a board where someone else is dragging the board", () => {
      listed.threads = [
        {
          ...threadOn("away"),
          threadId: "on-spot",
          data: {
            createdByUserId: "user-1",
            anchorKind: "canvas-point",
            page: "page-2",
            x: 0,
            y: 0,
            board: "boards/home.html",
            boardX: 40,
            boardY: 30,
          },
        },
      ];
      openWhileBoardIsDragged();

      openThread("on-spot");

      expectSpotAt("on-spot", 400, 300);
    });

    it("fits the view to where someone else is dragging the board of a commented element", () => {
      listed.threads = [
        {
          ...threadOn("away"),
          threadId: "on-element",
          data: {
            createdByUserId: "user-1",
            anchorKind: "element",
            artboard: "boards/home.html",
            elementId: "hero",
            quotedText: "Hero heading",
          },
        },
      ];
      openWhileBoardIsDragged();

      openThread("on-element");

      const camera =
        /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\) scale\((-?[\d.]+)\)/.exec(
          document.querySelector<HTMLElement>(".react-flow__viewport")?.style
            .transform ?? "",
        );
      if (camera === null) throw new Error("no camera");
      const [x, y, zoom] = camera.slice(1).map(Number);
      // The middle of the 300x200 board at (3000, 2000) is the middle of the pane.
      expect(x + 3150 * zoom).toBeCloseTo(400, 6);
      expect(y + 2100 * zoom).toBeCloseTo(300, 6);
    });

    it.each([
      {
        when: "plays in place",
        press: ["Play Home on canvas"],
        commenting: "true",
      },
      {
        when: "plays in place behind another in full screen",
        press: ["Play Home on canvas", "Play Other fullscreen"],
        commenting: "true",
      },
      {
        when: "rests while another plays in place",
        press: ["Play Other on canvas"],
        commenting: "false",
      },
    ])(
      "shows the pin of a spot on a board that $when",
      ({ press, commenting }) => {
        listed.threads = [
          {
            ...threadOn("away"),
            threadId: "on-spot",
            data: {
              createdByUserId: "user-1",
              anchorKind: "canvas-point",
              page: "page-1",
              x: 0,
              y: 0,
              board: "boards/home.html",
              boardX: 40,
              boardY: 30,
            },
          },
        ];
        sizeCanvases();
        // The editor measures its stage by the client size, and centers a pin
        // by that when it leaves full screen.
        for (const [size, pixels] of [
          ["clientWidth", 800],
          ["clientHeight", 600],
        ] as const)
          vi.spyOn(HTMLElement.prototype, size, "get").mockReturnValue(pixels);
        projections.layout = storeFromFixture({
          pages: [{ id: "page-1", name: "Flow" }],
          boards: {
            "boards/home.html": {
              x: 0,
              y: 0,
              w: 300,
              h: 200,
              title: "Home",
            },
            "boards/other.html": {
              x: 400,
              y: 0,
              w: 300,
              h: 200,
              title: "Other",
            },
          },
          notes: {},
          order: ["boards/home.html", "boards/other.html"],
        });
        render(tree("canvas-tile"));
        act(() => {
          vi.advanceTimersByTime(100);
        });
        for (const name of press)
          fireEvent.click(screen.getByRole("button", { name }));

        openThread("on-spot");

        expectSpotAt("on-spot", 400, 300);
        expect(
          screen.queryByRole("button", { name: "Back to canvas" }),
        ).toBeNull();
        expect(
          screen
            .getByRole("button", { name: "Comments" })
            .getAttribute("aria-pressed"),
        ).toBe(commenting);
      },
    );

    // Pins at one place stack whatever they are on, so the opened one can hang
    // below a pin of something else.
    it.each([
      {
        under: "another item's pin",
        above: threadOn("twin"),
        opened: { ...threadOn("away"), createdAt: 2 },
      },
      {
        under: "an item's pin, for a spot comment",
        above: threadOn("away"),
        opened: {
          ...threadOn("away"),
          threadId: "on-spot",
          createdAt: 2,
          data: {
            createdByUserId: "user-1",
            anchorKind: "canvas-point" as const,
            page: "page-2",
            x: 1200,
            y: 500,
          },
        },
      },
    ])("centers a pin stacked under $under", ({ above, opened }) => {
      listed.threads = [above, opened];
      openSizedCanvas([FAR_ITEM, ["twin", FAR_ITEM[1]]]);

      openThread(opened.threadId);

      // One step of 28px under the spot the two share: mid-pane.
      expectSpotAt(opened.threadId, 400, 272);
      expect(
        pinOf(opened.threadId).style.getPropertyValue("--canvas-pin-drop"),
      ).toBe("1.75rem");
    });

    it("centers the thread's own pin among those stacked on the item", () => {
      listed.threads = [
        { ...threadOn("away"), threadId: "settled", resolved: true },
        { ...threadOn("box"), createdAt: 2 },
        { ...threadOn("away"), threadId: "first", createdAt: 3 },
        { ...threadOn("away"), threadId: "second", createdAt: 4 },
      ];
      openSizedCanvas([FAR_ITEM]);

      openThread("second");

      // It hangs one step under the spot, and a step is 28px: mid-pane.
      expect(pinOf("second").style.getPropertyValue("--canvas-pin-drop")).toBe(
        "1.75rem",
      );
      expectSpotAt("second", 400, 272);

      // A resolved thread is stacked only while it is the one opened, so the
      // oldest one hangs at the top: the shared spot is mid-pane.
      openThread("settled");

      expectSpotAt("first", 400, 300);
    });

    it("moves the pane a pin was pressed in, and leaves the same canvas in the other pane where it was", () => {
      listed.threads = [threadOn("box")];
      sizeCanvases();
      const layout = emptyCanvas();
      layout.addNote("box", { type: "rect", x: 1000, y: 500, w: 200 });
      const panes = renderInTwoTiles(layout);
      act(() => {
        vi.advanceTimersByTime(100);
      });
      const pinIn = (view: HTMLElement): HTMLElement => {
        const pin = view.querySelector<HTMLElement>("[data-comment-pin]");
        if (pin === null) throw new Error("this pane draws no pin");
        return pin;
      };
      const spots = () =>
        panes.map((view) => {
          const { left, top } = pinIn(view).style;
          return [parseFloat(left), parseFloat(top)];
        });
      const [firstSpot, secondSpot] = spots();
      expect(secondSpot).toEqual(firstSpot);
      // The press makes its pane the active one, as it does in the app.
      act(() => {
        activateTile("tile-second", ARTIFACT_ID);
        putTileInFront("tab-1", "tile-second");
      });

      fireEvent.click(pinIn(panes[1]));
      act(() => {
        vi.advanceTimersByTime(1000);
      });

      const [firstAfter, secondAfter] = spots();
      expect(firstAfter).toEqual(firstSpot);
      expect(secondAfter[0]).toBeCloseTo(400, 6);
      expect(secondAfter[1]).toBeCloseTo(300, 6);
    });
  });
});

describe("Escape with a board playing and an element of the canvas picked", () => {
  const BOARD = "boards/home.html";

  afterEach(() => {
    disposeBridges();
    useCanvasSelectionStore.getState().clear();
  });

  /** An element picked by the view `by`, or by none, as an opened comment's is. */
  function pickElement(by: symbol | null): void {
    const selection = {
      ...textSelection(null, {}),
      artifactId: ARTIFACT_ID,
      boardPath: BOARD,
    };
    const state = useCanvasSelectionStore.getState();
    if (by === null) state.select(selection);
    else
      state.completePick(
        by,
        state.beginPick(by, ARTIFACT_ID, BOARD),
        selection,
      );
  }

  it.each([
    { holder: "another view", by: Symbol("another view"), stops: true },
    { holder: "no view", by: null, stops: false },
  ])(
    "stops the board only when the element is not this view's to let go: held by $holder",
    ({ by, stops }) => {
      projections.layout = storeFromFixture({
        pages: [{ id: "page-1", name: "Flow" }],
        boards: { [BOARD]: { x: 0, y: 0, w: 400, h: 300, title: "Home" } },
        notes: {},
        order: [BOARD],
      });
      render(tree("canvas-tile"));
      fireEvent.click(
        screen.getByRole("button", { name: "Play Home on canvas" }),
      );
      act(() => pickElement(by));

      fireEvent.keyDown(screen.getByLabelText("Canvas"), {
        key: "Escape",
        code: "Escape",
      });

      expect(
        screen.queryByRole("button", { name: "Stop Home (Escape)" }) === null,
      ).toBe(stops);
    },
  );

  // Which page a press was on is what says whether its pick is on show, not
  // which page the element selected before it is on. A press in the app selects
  // the board too, and a selected board keeps the key off the board playing by
  // itself, so the page's part is played here with no board selected.
  it("ends at Escape a pick its page has not answered, and leaves the board playing, with an element of another page selected", async () => {
    const other = "boards/other.html";
    const details = "boards/details.html";
    projections.layout = storeFromFixture({
      pages: [
        { id: "page-1", name: "Flow" },
        { id: "page-2", name: "Details" },
      ],
      boards: {
        [BOARD]: { x: 0, y: 0, w: 400, h: 300, title: "Home" },
        [other]: { x: 500, y: 0, w: 400, h: 300, title: "Other" },
        [details]: { x: 0, y: 0, w: 400, h: 300, page: "page-2" },
      },
      notes: {},
      order: [BOARD, other, details],
    });
    render(tree("canvas-tile"));
    fireEvent.click(
      screen.getByRole("button", { name: "Play Home on canvas" }),
    );
    act(() =>
      useCanvasSelectionStore.getState().select({
        ...textSelection(null, {}),
        artifactId: ARTIFACT_ID,
        boardPath: details,
      }),
    );
    const events = editorEvents.current;
    if (events === null) throw new Error("the editor was given no events");
    const bridge = realBridge();
    const answer = Promise.withResolvers<CanvasElement | null>();
    vi.spyOn(bridge, "hitTest").mockReturnValue(answer.promise);
    act(() => {
      events.onBridge(other, bridge);
      events.onServedSource?.(other, "sha-served");
      events.onEditPointer(other, { x: 5, y: 5 });
    });
    expect(useCanvasSelectionStore.getState().pendingPick?.boardPath).toBe(
      other,
    );

    fireEvent.keyDown(screen.getByLabelText("Canvas"), {
      key: "Escape",
      code: "Escape",
    });
    await act(async () => {
      answer.resolve(canvasElement({}));
      await answer.promise;
    });

    expect(
      screen.queryByRole("button", { name: "Stop Home (Escape)" }),
    ).not.toBeNull();
    expect(useCanvasSelectionStore.getState().selection).toBeNull();
  });
});

describe("a click in comment mode while a zoom is under way", () => {
  it("pins on what is under the pointer, not on what was there before", () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    render(tree("canvas-tile"));
    // React Flow hands the editor its instance on a timer after mounting.
    act(() => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.click(screen.getByRole("button", { name: /Comment/ }));
    const pinnedAt = (x: number, y: number) => {
      fireEvent.click(pane(document), { clientX: x, clientY: y });
      const anchor =
        useAnchoredDraftStore.getState().byEpicId["epic-1"]?.anchor;
      if (anchor?.kind !== "canvas-point") throw new Error("nothing pinned");
      return { x: anchor.x, y: anchor.y };
    };
    const before = pinnedAt(500, 300);

    fireEvent.wheel(pane(document), {
      deltaY: -100,
      ctrlKey: true,
      clientX: 200,
      clientY: 100,
    });
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    // The gesture only scales what is drawn so far: this is where the spot
    // first clicked is seen now.
    const [shiftX, shiftY, scale] = (
      pane(document).style.transform.match(/-?[\d.]+/g) ?? []
    ).map(Number);
    expect(scale).toBeGreaterThan(1);
    const after = pinnedAt(shiftX + 500 * scale, shiftY + 300 * scale);

    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });
});

/**
 * The Canvas tile of a task on a computer that saves the first comment and
 * loses the answer.
 */
function tileLosingTheFirstAnswer(createMinor: number) {
  const layout = emptyCanvas();
  projections.layout = layout;
  projections.available = true;
  let threads = 0;
  const sent: unknown[] = [];
  const host = createKeyedLostAnswerHost("pool", (keyed) => {
    const create = keyed("epic.createCommentThread", () => ({
      threadId: `thread-${++threads}`,
      commentId: "comment-1",
    }));
    return {
      "epic.listCollaborators": () => ({
        collaborators: [],
        collaboratorsAvailable: true,
      }),
      "epic.createCommentThread": (params) => {
        sent.push(params);
        return create(params);
      },
    };
  });
  onTestFinished(() => host.dispose());
  mountTestSelectionAuthority({
    hosts: [],
    readyComputers: [],
    pool: "ready",
  });
  useAuthStore.getState().setSignedIn(
    {
      userId: "viewer",
      userName: "Viewer",
      email: "viewer@example.test",
    },
    { userId: "viewer", username: "viewer" },
    [],
  );
  onTestFinished(() => useAuthStore.setState({ status: "signed-out" }));
  recordNegotiatedHostManifest(POOL_HOST_ID, {
    "epic.createCommentThread": { major: 1, minor: createMinor },
  });
  host.fates.push("dropped-ambiguous");
  const client = new QueryClient();
  const tile = (instanceId: string) => (
    <QueryClientProvider client={client}>
      <TabHostContext.Provider value={POOL_HOST_ID}>
        <EpicSessionHostClientContext.Provider value={host.requester}>
          <EpicViewTabContext.Provider value="tab-1">
            <TooltipProvider>
              <SurfacePresentationBoundary visible focused>
                <ObjectArtifactTile
                  epicId="epic-1"
                  node={{
                    type: "canvas",
                    id: ARTIFACT_ID,
                    instanceId,
                    hostId: POOL_HOST_ID,
                    name: "Canvas",
                  }}
                />
              </SurfacePresentationBoundary>
            </TooltipProvider>
          </EpicViewTabContext.Provider>
        </EpicSessionHostClientContext.Provider>
      </TabHostContext.Provider>
    </QueryClientProvider>
  );
  return { layout, tile, host, sent, saved: () => threads };
}

function submitButton(): HTMLElement {
  return within(screen.getByRole("dialog", { name: "New comment" })).getByRole(
    "button",
    { name: "Comment" },
  );
}

describe("an unanswered Canvas pin after the tile remounts", () => {
  it.each([
    { missing: "layout", submission: "unchanged" },
    { missing: "projection", submission: "unchanged" },
    { missing: "layout", submission: "edited" },
  ] as const)(
    "restores the draft when its $missing returns and sends the $submission submission",
    async ({ missing, submission }) => {
      const { layout, tile, host, saved } = tileLosingTheFirstAnswer(3);
      const view = render(tile("original"));
      fireEvent.click(screen.getByRole("button", { name: /Comment/ }));
      fireEvent.click(pane(document));
      typeIntoEditor(composerEditorAt(0), "pinned words");
      fireEvent.click(submitButton());
      await waitFor(() => {
        expect(host.arrivals).toHaveLength(1);
        expect(submitButton().hasAttribute("disabled")).toBe(false);
      });
      if (missing === "layout") projections.layout = null;
      else projections.available = false;
      view.rerender(tile("original"));
      expect(
        screen.getByText(
          missing === "layout" ? "Opening canvas…" : "Artifact unavailable.",
        ),
      ).toBeTruthy();
      expect(screen.queryByRole("dialog", { name: "New comment" })).toBeNull();
      projections.layout = layout;
      projections.available = true;
      if (missing === "projection") {
        view.rerender(tile("other"));
        expect(
          screen.queryByRole("dialog", { name: "New comment" }),
        ).toBeNull();
      }
      view.rerender(tile("original"));
      expect(screen.getByRole("dialog", { name: "New comment" })).toBeTruthy();
      expect(composerEditorAt(0).getText()).toBe("pinned words");
      if (submission === "edited")
        typeIntoEditor(composerEditorAt(0), " revised");
      expect(submitButton().hasAttribute("disabled")).toBe(false);
      fireEvent.click(submitButton());
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "New comment" }),
        ).toBeNull(),
      );
      expect(
        useAnchoredDraftStore.getState().byEpicId["epic-1"],
      ).toBeUndefined();
      expect(host.arrivals).toHaveLength(2);
      const keys = host.arrivals.map((arrival) => arrival.key);
      expect(keys).not.toContain(null);
      const expectedSubmissions = submission === "edited" ? 2 : 1;
      expect(new Set(keys).size).toBe(expectedSubmissions);
      expect(saved()).toBe(expectedSubmissions);
    },
  );
});

describe("a sent comment with no answer, when its drawn item is clicked again", () => {
  /** Comments on the item, loses the answer, and clicks the item elsewhere. */
  async function sendThenClickElsewhere() {
    const { layout, tile, host, sent, saved } = tileLosingTheFirstAnswer(5);
    layout.addNote("box", { type: "rect" });
    render(tile("original"));
    await canvasStarted();
    fireEvent.click(screen.getByRole("button", { name: /Comment/ }));
    fireEvent.click(drawnItem("box"), { clientX: 40, clientY: 30 });
    typeIntoEditor(composerEditorAt(0), "about the box");
    fireEvent.click(submitButton());
    await waitFor(() => {
      expect(host.arrivals).toHaveLength(1);
      expect(submitButton().hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(drawnItem("box"), { clientX: 90, clientY: 70 });

    const retry = async (): Promise<void> => {
      fireEvent.click(submitButton());
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "New comment" }),
        ).toBeNull(),
      );
    };
    return { sent, saved, retry };
  }

  it("repeats the first request when nothing was typed since", async () => {
    const { sent, saved, retry } = await sendThenClickElsewhere();

    await retry();

    expect(sent[1]).toEqual(sent[0]);
    expect(sent[1]).toMatchObject({ anchor: placeUnder(40, 30) });
    expect(saved()).toBe(1);
  });

  it("saves an edited comment where the item was clicked last", async () => {
    const { sent, saved, retry } = await sendThenClickElsewhere();
    typeIntoEditor(composerEditorAt(0), " revised");

    await retry();

    expect(sent[1]).toMatchObject({
      anchor: { noteId: "box", ...placeUnder(90, 70) },
    });
    expect(saved()).toBe(2);
  });
});

it("retires the typed Canvas draft when its task tab closes and recovery restores the tile", async () => {
  const previousCanvas = useEpicCanvasStore.getState();
  const previousHistory = useTabRecoveryHistory.getState();
  onTestFinished(() => {
    resetTabsStoreForTest();
    useEpicCanvasStore.setState(previousCanvas, true);
    useTabRecoveryHistory.setState(previousHistory, true);
  });
  useTabRecoveryHistory.setState({ entries: [], ready: true });
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.openEpicTab("epic-1", "Task");
  const node = {
    type: "canvas",
    id: ARTIFACT_ID,
    instanceId: "canvas-tile",
    name: "Canvas",
    hostId: "host-1",
  } as const;
  canvas.openTileInTab(tabId, node);
  seedActiveEpicTabInTabsStore(tabId);
  const view = render(tree(node.instanceId));
  fireEvent.click(screen.getByRole("button", { name: /Comment/ }));
  fireEvent.click(pane(document));
  typeIntoEditor(composerEditorAt(0), "draft from the closed tab");
  expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]?.tileId).toBe(
    node.instanceId,
  );

  act(() => {
    expect(
      tabCommandCoordinator.closeRefAfterConfirmed({ kind: "epic", id: tabId }),
    ).toBe(true);
  });
  view.unmount();
  expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(tabId);
  await act(() =>
    reopenClosedTab(
      routerAdapterFor({
        state: { location: { pathname: "/" } },
        history: createMemoryHistory(),
        navigate: vi.fn(),
      }),
    ),
  );
  const restored = useEpicCanvasStore.getState();
  expect(restored.openTabOrder).toContain(tabId);
  const tile =
    restored.canvasByTabId[tabId]?.tilesByInstanceId[node.instanceId];
  if (tile === undefined)
    throw new Error("recovery did not restore the Canvas tile");
  render(tree(tile.instanceId));
  expect(screen.queryByRole("dialog", { name: "New comment" })).toBeNull();
  expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toBeUndefined();
});
