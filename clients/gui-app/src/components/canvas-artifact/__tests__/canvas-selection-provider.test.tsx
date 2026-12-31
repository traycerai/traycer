import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  useContext,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import type { AnchoredDraftTidInsertion } from "@/components/comments/anchored-draft-popover";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import { TileFindContext } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type {
  CanvasElement,
  CanvasElementPlace,
} from "@/lib/sandbox/canvas-bridge";
import type { CanvasFrameEvents } from "../canvas-frame";
import type { CanvasCommentView } from "../canvas-frame-registry";
import {
  canvasCommentView,
  disposeBridges,
  realBridgeWithPages,
  placeInView,
} from "./canvas-edit-test-support";
import { BoardFiles } from "./live-board-test-support";
import { CanvasSelectionOverlay } from "../canvas-selection-overlay";
import { CanvasFrameEventsContext } from "../canvas-surface-context";
import { CanvasSelectionProvider } from "../canvas-selection-provider";
import { useCanvasSelectionStore } from "../canvas-selection-store";
import {
  registerOpenDraftBox,
  useAnchoredDraftStore,
} from "@/stores/comments/anchored-draft-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import {
  clearCommentEditorRegistryForTests,
  countTurn,
  requestCommentThreadAnchorReveal,
} from "@/lib/comments/comment-editor-registry";
import {
  activateTile,
  leaveEveryTile,
} from "@/stores/tile-find/test-support/activate-tile";
import { STILL_COMMENT_SURFACE } from "@/components/comments/test-support/still-comment-surface";
import type { CommentedSurface } from "@/components/comments/commented-surface";

// The panels and annotation action are other tests' subjects, and the real ones
// need the host's edit transport. The editing overlay is stood in for by the
// real selection overlay it wraps, which is what owns the focused shield, the
// Escape it receives, and the report that the board is retired when it leaves
// the tree.
vi.mock("../canvas-editing-overlay", () => ({
  CanvasEditingOverlay: (
    props: ComponentProps<typeof CanvasSelectionOverlay>,
  ) => (
    <CanvasSelectionOverlay
      scope={props.scope}
      boardPath={props.boardPath}
      registry={props.registry}
      pointerInPage={props.pointerInPage}
      onPick={props.onPick}
      onRetire={props.onRetire}
      onEscape={props.onEscape}
      onSelectParent={props.onSelectParent}
    />
  ),
}));
vi.mock("../canvas-annotation-action", () => ({
  CanvasAnnotationAction: () => null,
  CanvasSelectionAction: () => null,
}));
// Comments are a separate surface; these tests exercise ownership of frame picks.
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
const commentsFlag = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => commentsFlag.enabled,
}));
vi.mock("../canvas-comments", () => ({
  CanvasCommentIndex: () => null,
  CanvasCommentPins: () => null,
  CanvasWholeCommentPin: () => null,
}));
// The popover's own behavior is another test's subject. Its insertion callback
// is how the provider learns a comment stamped a tid into the live document, and
// its capture is how the popover learns whether that document is still there.
const popover = vi.hoisted(() => ({
  onTidInserted: null as
    | ((insertion: AnchoredDraftTidInsertion) => Promise<void>)
    | null,
  captureFrameDocument: null as ((path: string) => () => boolean) | null,
  surface: null as CommentedSurface | null,
}));
vi.mock("@/components/comments/anchored-draft-popover", () => ({
  AnchoredDraftPopover: (props: {
    readonly onTidInserted: (
      insertion: AnchoredDraftTidInsertion,
    ) => Promise<void>;
    readonly captureFrameDocument: (path: string) => () => boolean;
    readonly surface: CommentedSurface;
  }) => {
    popover.surface = props.surface;
    popover.onTidInserted = props.onTidInserted;
    popover.captureFrameDocument = props.captureFrameDocument;
    return null;
  },
}));

const BOARD = "boards/home.html";
const OTHER_BOARD = "boards/other.html";
const SHA = "sha-1";

function scope(artifactId: string) {
  return {
    epicId: "epic-1",
    artifactId,
    artifactTitle: artifactId,
    artifactType: "canvas" as const,
    hostId: "host-1",
    viewTabId: "tab-1",
  };
}

function element(selector: string): CanvasElement {
  return {
    marker: 1,
    tid: null,
    tagName: "div",
    selector,
    elementId: null,
    classNames: [],
    textPreview: "",
    ariaRole: null,
    accessibleName: null,
    box: { x: 0, y: 0, width: 10, height: 10 },
    computedStyles: [],
    node: "1",
    generated: false,
  };
}

/** A real bridge; only the page's answer to a hit test is held open by the test. */
function bridge(): SandboxBridgeHost {
  return new SandboxBridgeHost({
    document: {
      kind: "served",
      canvas: true,
      nonce: "n",
      forwardedShortcuts: [],
      pages: null,
    },
    hostContext: {
      theme: "light",
      styles: { variables: {} },
      displayMode: "inline",
      availableDisplayModes: ["inline"],
      platform: "desktop",
    },
    hostVersion: "9.9.9",
    post: () => undefined,
    events: {
      onStatus: () => undefined,
      onSize: () => undefined,
      onOpenLink: () => Promise.resolve(true),
      onShortcut: () => undefined,
      onRequestTeardown: () => undefined,
      onScrollGesture: () => undefined,
      onWheel: () => undefined,
    },
    appRequests: null,
  });
}

/** The page's answer for the document itself, which is the board and not an element. */
function rootElement(tagName: "html" | "body"): CanvasElement {
  return { ...element(tagName), tagName };
}

interface Deferred {
  readonly resolve: (value: CanvasElement | null) => void;
}

/** A provider mounted over a board whose hit test answers only when told to. */
interface MountedProvider {
  readonly host: SandboxBridgeHost;
  readonly events: () => CanvasFrameEvents;
  readonly pick: () => Deferred;
  /** A pick on a board the test has mounted besides the first. */
  readonly pickOn: (path: string) => Deferred;
  readonly setOverlayShown: (shown: boolean) => void;
  /** The shield that takes pointer and key input over the board. */
  readonly shield: () => HTMLElement;
  /** Keys that reached the node wrapping the board, as XYFlow's node wrapper would see them. */
  readonly nodeKeyDowns: Mock<(event: unknown) => void>;
  /** Every path the provider told its parent frame events had been selected as the board. */
  readonly boardSelects: readonly (string | null)[];
  /** The view the provider last passed up, the one the Comments control calls. */
  readonly reportedView: () => CanvasCommentView | null;
  /** Moves the provider's pane in or out of focus without remounting it. */
  readonly setPaneFocused: (focused: boolean) => void;
  readonly unmount: () => void;
}

function mountProvider(artifactId: string): MountedProvider {
  return mountProviderInPane(artifactId, true);
}

/** A provider in a pane that is focused, or one that is not: Escape reaches only a focused pane's. */
function mountProviderInPane(
  artifactId: string,
  paneFocused: boolean,
): MountedProvider {
  return mountProviderView(artifactId, paneFocused, null);
}

/**
 * The same canvas in one of the tiles a split task keeps side by side. Each
 * tile counts its pane as focused; only one of them is the active tile.
 */
function mountProviderInTile(tileInstanceId: string): MountedProvider {
  return mountProviderView("artifact-a", true, tileInstanceId);
}

function mountProviderView(
  artifactId: string,
  paneFocused: boolean,
  tileInstanceId: string | null,
): MountedProvider {
  let captured: CanvasFrameEvents | null = null;
  let showOverlay: (shown: boolean) => void = () => undefined;
  const host = bridge();
  const pending: Deferred[] = [];
  const boardSelects: (string | null)[] = [];
  let reportedView: CanvasCommentView | null = null;
  const nodeKeyDowns = vi.fn<(event: unknown) => void>();
  // The overlay keeps the selection alive by asking the page where it is.
  vi.spyOn(host, "elementBox").mockResolvedValue(element("").box);
  vi.spyOn(host, "hitTest").mockImplementation(
    () =>
      new Promise<CanvasElement | null>((resolve) => {
        pending.push({ resolve });
      }),
  );

  function Probe(): ReactNode {
    const events = useContext(CanvasFrameEventsContext);
    captured = events;
    const [shown, setShown] = useState(true);
    showOverlay = setShown;
    return (
      <div role="presentation" onKeyDown={nodeKeyDowns}>
        {shown ? (events?.renderOverlay?.(BOARD, true) ?? null) : null}
        <textarea aria-label="Note" />
      </div>
    );
  }

  // One client and one parent-events value for every render: a new one would
  // re-run the provider's effects, which retire its selection.
  const queryClient = new QueryClient();
  const parentEvents: CanvasFrameEvents = {
    onBridge: () => undefined,
    onStatus: () => undefined,
    onEditPointer: () => undefined,
    onCanvasView: (view) => {
      reportedView = view;
    },
    onBoardSelect: (path) => {
      boardSelects.push(path);
    },
  };
  const paneTree = (focused: boolean) => (
    <PaneSurfaceActivityContext value={{ visible: true, focused }}>
      <QueryClientProvider client={queryClient}>
        <CanvasFrameEventsContext value={parentEvents}>
          <TileFindContext
            value={
              tileInstanceId === null
                ? null
                : {
                    tileInstanceId,
                    registerAdapter: () => () => undefined,
                  }
            }
          >
            <CanvasSelectionProvider
              {...scope(artifactId)}
              draftOwner={tileInstanceId ?? artifactId}
            >
              <Probe />
            </CanvasSelectionProvider>
          </TileFindContext>
        </CanvasFrameEventsContext>
      </QueryClientProvider>
    </PaneSurfaceActivityContext>
  );
  const view = render(paneTree(paneFocused));
  const events = (): CanvasFrameEvents => {
    if (captured === null) throw new Error("provider events not captured");
    return captured;
  };
  act(() => {
    events().onBridge(BOARD, host);
    events().onServedSource?.(BOARD, SHA);
  });
  const pickOn = (path: string): Deferred => {
    const before = pending.length;
    act(() => {
      events().onEditPointer(path, { x: 5, y: 5 });
    });
    const next = pending.at(before);
    if (next === undefined) throw new Error("the pick never asked the page");
    return next;
  };
  return {
    host,
    events,
    pick: () => pickOn(BOARD),
    pickOn,
    setOverlayShown: (shown) => act(() => showOverlay(shown)),
    shield: () => {
      const found = view.container.querySelector(
        "[data-canvas-selection-overlay] > div",
      );
      if (!(found instanceof HTMLElement)) throw new Error("no shield");
      return found;
    },
    nodeKeyDowns,
    boardSelects,
    reportedView: () => reportedView,
    setPaneFocused: (focused) => view.rerender(paneTree(focused)),
    unmount: view.unmount,
  };
}

async function answer(request: Deferred, value: CanvasElement | null) {
  await act(async () => {
    request.resolve(value);
    await Promise.resolve();
  });
}

function selectedSelector(): string | null {
  return useCanvasSelectionStore.getState().selection?.element.selector ?? null;
}

function resetCommentThreads(): void {
  useCommentThreadsStore.setState({
    activeByEpicId: {},
    hoverByEpicId: {},
    flashByEpicId: {},
    draftByEpicId: {},
    artifactByEpicId: {},
  });
}

beforeEach(() => {
  useCanvasSelectionStore.getState().clear();
  resetCommentThreads();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  commentsFlag.enabled = false;
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useCanvasSelectionStore.getState().clear();
  resetCommentThreads();
  clearCommentEditorRegistryForTests();
  leaveEveryTile();
});

describe("CanvasSelectionProvider picks", () => {
  it("selects the element the page answers with", async () => {
    const provider = mountProvider("artifact-a");

    await answer(provider.pick(), element("div.a"));

    expect(selectedSelector()).toBe("div.a");
  });

  it("ignores a page's late answer once the board's overlay has left (switching to Hand or Play)", async () => {
    const provider = mountProvider("artifact-a");
    const request = provider.pick();

    provider.setOverlayShown(false);
    await answer(request, element("div.late"));

    expect(selectedSelector()).toBeNull();
  });

  it("drops the selection the overlay owned when it leaves", async () => {
    const provider = mountProvider("artifact-a");
    await answer(provider.pick(), element("div.a"));
    expect(selectedSelector()).toBe("div.a");

    provider.setOverlayShown(false);

    expect(selectedSelector()).toBeNull();
  });

  // An element can run past its board's frame, where only part is outlined.
  it("names a hovered element by its own size, not the part in sight", async () => {
    const provider = mountProvider("artifact-a");
    const frame = document.createElement("iframe");
    Object.defineProperty(frame, "clientWidth", { value: 640 });
    Object.defineProperty(frame, "clientHeight", { value: 420 });
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 640, 420),
    );
    vi.spyOn(provider.host, "hitTest").mockResolvedValue({
      ...element("div.tall"),
      box: { x: 10, y: 20, width: 200, height: 900 },
    });
    act(() => {
      provider.events().onFrame?.(BOARD, frame);
    });

    fireEvent.pointerMove(provider.shield(), { clientX: 50, clientY: 50 });

    const badge = await screen.findByText("div · 200×900");
    expect(badge.parentElement?.style.height).toBe("400px");
  });

  it("lets only the newest pick win when two providers compete, whichever answers last", async () => {
    const older = mountProvider("artifact-a");
    const newer = mountProvider("artifact-b");
    const olderRequest = older.pick();
    const newerRequest = newer.pick();

    await answer(newerRequest, element("div.newer"));
    await answer(olderRequest, element("div.older"));

    expect(selectedSelector()).toBe("div.newer");
    expect(useCanvasSelectionStore.getState().selection?.artifactId).toBe(
      "artifact-b",
    );
  });

  it("does not let an older provider's answer land before the newer one's either", async () => {
    const older = mountProvider("artifact-a");
    const newer = mountProvider("artifact-b");
    const olderRequest = older.pick();
    const newerRequest = newer.pick();

    await answer(olderRequest, element("div.older"));
    expect(selectedSelector()).toBeNull();
    await answer(newerRequest, element("div.newer"));

    expect(selectedSelector()).toBe("div.newer");
  });
});

describe("CanvasSelectionProvider copying", () => {
  /** A picked element, with the run of its text the page reports as selected. */
  async function selectText(quote: string): Promise<MountedProvider> {
    const provider = mountProvider("artifact-a");
    await answer(provider.pick(), element("div.a"));
    act(() =>
      provider.events().onTextSelection?.(BOARD, {
        element: element("div.a"),
        start: 0,
        end: quote.length,
        quote,
        rects: [],
      }),
    );
    return provider;
  }

  function copyFrom(target: Element): {
    readonly setData: Mock;
    readonly proceeded: boolean;
  } {
    const setData = vi.fn();
    const proceeded = fireEvent.copy(target, { clipboardData: { setData } });
    return { setData, proceeded };
  }

  // The overlay keeps the parent document's focus, so the page never sees the
  // copy; the provider has to put the quoted text on the clipboard itself.
  it("puts the selected text on the clipboard and keeps the browser from copying", async () => {
    const provider = await selectText("big");

    const { setData, proceeded } = copyFrom(provider.shield());

    expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", "big");
    expect(proceeded).toBe(false);
  });

  it("leaves a copy made in a text field to the browser", async () => {
    await selectText("big");

    const { setData, proceeded } = copyFrom(
      screen.getByRole("textbox", { name: "Note" }),
    );

    expect(setData).not.toHaveBeenCalled();
    expect(proceeded).toBe(true);
  });

  it("leaves the copy to the browser when no text is selected", async () => {
    const provider = mountProvider("artifact-a");
    await answer(provider.pick(), element("div.a"));

    const { setData, proceeded } = copyFrom(provider.shield());

    expect(setData).not.toHaveBeenCalled();
    expect(proceeded).toBe(true);
  });
});

function pressEscape(): void {
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
}

describe("CanvasSelectionProvider board picks", () => {
  it.each(["html", "body"] as const)(
    "treats a click that lands on <%s> as picking the board, not an element",
    async (tagName) => {
      const provider = mountProvider("artifact-a");

      await answer(provider.pick(), rootElement(tagName));

      expect(selectedSelector()).toBeNull();
    },
  );

  it("drops the element that was selected when the next click lands on the page background", async () => {
    const provider = mountProvider("artifact-a");
    await answer(provider.pick(), element("div.a"));
    expect(selectedSelector()).toBe("div.a");

    await answer(provider.pick(), rootElement("body"));

    expect(selectedSelector()).toBeNull();
  });

  it("still selects an ordinary element after a board pick", async () => {
    const provider = mountProvider("artifact-a");
    await answer(provider.pick(), rootElement("html"));

    await answer(provider.pick(), element("div.a"));

    expect(selectedSelector()).toBe("div.a");
  });
});

describe("CanvasSelectionProvider board selection", () => {
  it.each([null, "boards/third.html"])(
    "cancels a pick still waiting on the page when the selected board becomes %s",
    async (path) => {
      const provider = mountProvider("artifact-a");
      const request = provider.pick();
      expect(selectedSelector()).toBeNull();

      act(() => provider.events().onBoardSelect?.(path));
      await answer(request, element("div.late"));

      expect(selectedSelector()).toBeNull();
      expect(provider.boardSelects).toEqual([path]);
    },
  );

  // A click picks on the pointer's release and selects the board after it.
  it("keeps a pick waiting on the board being selected, with an element of another board selected", async () => {
    const provider = mountProvider("artifact-a");
    act(() => {
      provider.events().onBridge(OTHER_BOARD, provider.host);
      provider.events().onServedSource?.(OTHER_BOARD, SHA);
    });
    await answer(provider.pick(), element("div.a"));

    const request = provider.pickOn(OTHER_BOARD);
    act(() => provider.events().onBoardSelect?.(OTHER_BOARD));
    expect(selectedSelector()).toBeNull();
    await answer(request, element("div.b"));

    expect(useCanvasSelectionStore.getState().selection).toMatchObject({
      boardPath: OTHER_BOARD,
      element: { selector: "div.b" },
    });
  });

  it("clears the element that was selected", async () => {
    const provider = mountProvider("artifact-a");
    await answer(provider.pick(), element("div.a"));

    act(() => provider.events().onBoardSelect?.(null));

    expect(selectedSelector()).toBeNull();
  });

  it("clears an element selected on a different board", async () => {
    const provider = mountProvider("artifact-a");
    await answer(provider.pick(), element("div.a"));

    act(() => provider.events().onBoardSelect?.("boards/other.html"));

    expect(selectedSelector()).toBeNull();
  });
});

/**
 * A minimal `onCanvasView` report with comment mode wired to the given spy,
 * matching the shape the toolbar/editor's real view supplies.
 */
/** Stands in for the box of the open draft, to see it given the keyboard. */
function watchOpenBox(): Mock<() => void> {
  const draftId = useAnchoredDraftStore.getState().byEpicId["epic-1"]?.draftId;
  if (draftId === undefined) throw new Error("no comment box is open");
  const focus = vi.fn<() => void>();
  onTestFinished(
    registerOpenDraftBox("epic-1", {
      draftId,
      discard: () => false,
      focus,
    }),
  );
  return focus;
}

function reportCommentingView(
  provider: MountedProvider,
  commenting: boolean,
  setCommenting: Mock<(enabled: boolean) => void>,
): void {
  act(() =>
    provider
      .events()
      .onCanvasView?.(canvasCommentView(commenting, setCommenting, [])),
  );
}

/** A view whose pick can become a comment box, once the page describes it. */
function commentingOnBoard(
  description: Promise<CanvasElement | null>,
): MountedProvider {
  vi.useFakeTimers();
  commentsFlag.enabled = true;
  const provider = mountProvider("artifact-a");
  vi.spyOn(provider.host, "describeElement").mockReturnValue(description);
  act(() => {
    provider.events().onFrame?.(BOARD, document.createElement("iframe"));
  });
  reportCommentingView(provider, true, vi.fn<(enabled: boolean) => void>());
  return provider;
}

/**
 * Lets everything the page has answered reach the draft store, on the test's
 * clock (`commentingOnBoard`): advancing it runs every pending promise, and
 * what they set to run now.
 */
async function settle(): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(0));
}

describe("CanvasSelectionProvider comment mode", () => {
  const EPIC_ID = "epic-1";

  // Turning from the board lets go of the pick, and its page still says what was
  // pressed.
  it.each([
    { held: "nothing selected", before: () => undefined },
    {
      // A chip's selection belongs to no view, so it outlasts the turn.
      held: "an attached comment's element selected",
      before: () =>
        useCanvasSelectionStore.getState().select({
          artifactId: "artifact-a",
          boardPath: BOARD,
          page: null,
          servedSha256: SHA,
          element: element("div.attached"),
          textRange: null,
        }),
    },
  ])(
    "opens no box for a pick answered once the canvas has turned from its board, with $held",
    async ({ before }) => {
      const provider = commentingOnBoard(Promise.resolve(null));
      act(before);
      const picked = provider.pick();
      act(() =>
        provider.events().onCanvasView?.({
          ...canvasCommentView(true, () => undefined, []),
          page: "second",
          placedBoards: new Map([
            [BOARD, { page: "first", frame: { x: 0, y: 0, w: 1, h: 1 } }],
          ]),
        }),
      );

      await answer(picked, element("div.a"));
      await settle();

      expect(
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID],
      ).toBeUndefined();
    },
  );

  it("clears the active comment thread on a pick while commenting, without touching the mode itself", async () => {
    const provider = mountProvider("artifact-a");
    const setCommenting = vi.fn<(enabled: boolean) => void>();
    reportCommentingView(provider, true, setCommenting);
    act(() =>
      useCommentThreadsStore.getState().setActiveThread(EPIC_ID, "thread-1"),
    );

    await answer(provider.pick(), element("div.a"));

    expect(
      useCommentThreadsStore.getState().activeByEpicId[EPIC_ID],
    ).toBeNull();
    expect(setCommenting).not.toHaveBeenCalled();
  });

  it("leaves an active comment thread alone when a pick happens outside comment mode", async () => {
    const provider = mountProvider("artifact-a");
    const setCommenting = vi.fn<(enabled: boolean) => void>();
    reportCommentingView(provider, false, setCommenting);
    act(() =>
      useCommentThreadsStore.getState().setActiveThread(EPIC_ID, "thread-1"),
    );

    await answer(provider.pick(), element("div.a"));

    expect(useCommentThreadsStore.getState().activeByEpicId[EPIC_ID]).toBe(
      "thread-1",
    );
  });

  it("stores a canvas-point draft at the clicked spot's page and canvas coordinates", () => {
    commentsFlag.enabled = true;
    const provider = mountProvider("artifact-a");
    act(() =>
      useCommentThreadsStore.getState().setActiveThread(EPIC_ID, "thread-1"),
    );

    act(() =>
      provider.events().onPaneComment?.({
        canvas: { x: 40, y: -12 },
        page: "flow",
        on: null,
      }),
    );

    const draft = useAnchoredDraftStore.getState().byEpicId[EPIC_ID];
    expect(draft?.anchor).toEqual({
      kind: "canvas-point",
      page: "flow",
      x: 40,
      y: -12,
      label: "Pinned on canvas",
    });
    expect(draft?.rect).toEqual({ x: 40, y: -12, width: 0, height: 0 });
    expect(
      useCommentThreadsStore.getState().activeByEpicId[EPIC_ID],
    ).toBeNull();
  });

  // The board's page answers a click a moment later. A comment started on a
  // drawn item in the meantime keeps its box.
  it("keeps a drawn item's comment box when an earlier board pick answers late", async () => {
    commentsFlag.enabled = true;
    const provider = mountProvider("artifact-a");
    reportCommentingView(provider, true, vi.fn<(enabled: boolean) => void>());
    const pick = provider.pick();

    act(() =>
      provider.events().onPaneComment?.({
        canvas: { x: 40, y: -12 },
        page: "flow",
        on: { noteId: "note-7", quote: "rectangle" },
      }),
    );
    await answer(pick, element("div.late"));

    expect(
      useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.anchor,
    ).toMatchObject({ kind: "canvas-point", noteId: "note-7" });
    expect(selectedSelector()).toBeNull();
  });

  describe("a board pick answered after a comment was started in another view", () => {
    function commentOnItemElsewhere(): void {
      const other = mountProvider("artifact-b");
      act(() =>
        other.events().onPaneComment?.({
          canvas: { x: 40, y: -12 },
          page: "flow",
          on: { noteId: "note-7", quote: "rectangle" },
        }),
      );
    }

    function expectCommentElsewhereKept(): void {
      expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toMatchObject({
        artifactId: "artifact-b",
        anchor: { kind: "canvas-point", noteId: "note-7" },
      });
    }

    it("leaves that comment's box when the page answers the press late", async () => {
      const provider = commentingOnBoard(Promise.resolve(null));
      const pick = provider.pick();

      commentOnItemElsewhere();
      await answer(pick, element("div.late"));
      await settle();

      expectCommentElsewhereKept();
    });

    it("leaves that comment's box when the pick was still being made ready", async () => {
      let answerDescription: (value: CanvasElement | null) => void = () =>
        undefined;
      const provider = commentingOnBoard(
        new Promise((resolve) => {
          answerDescription = resolve;
        }),
      );
      await answer(provider.pick(), element("div.picked"));

      commentOnItemElsewhere();
      act(() => answerDescription(null));
      await settle();

      expectCommentElsewhereKept();
    });

    it("keeps the keyboard from that view's box on a press here", async () => {
      commentsFlag.enabled = true;
      commentOnItemElsewhere();
      const focus = watchOpenBox();
      const provider = commentingOnBoard(Promise.resolve(null));

      await answer(provider.pick(), element("div.a"));
      await settle();
      act(() =>
        provider.events().onPaneComment?.({
          canvas: { x: 10, y: 10 },
          page: "flow",
          on: null,
        }),
      );

      expect(focus).not.toHaveBeenCalled();
      expectCommentElsewhereKept();
    });
  });

  // The page can answer a press on the element commented on once the reader
  // has moved on. Each of these happens while it still describes the element.
  describe("a box kept open by a press the page answers late", () => {
    it.each([
      { meanwhile: "nothing else happens", given: 1, happen: () => undefined },
      {
        meanwhile: "focus moves on",
        given: 0,
        happen: () => screen.getByRole("textbox", { name: "Note" }).focus(),
      },
      {
        meanwhile: "the selection is cleared",
        given: 0,
        happen: () => useCanvasSelectionStore.getState().clear(),
      },
      {
        meanwhile: "Escape lets the element go",
        given: 0,
        happen: (provider: MountedProvider) =>
          fireEvent.keyDown(provider.shield(), { key: "Escape" }),
      },
    ])(
      "is given the keyboard $given times when $meanwhile",
      async ({ given, happen }) => {
        const provider = commentingOnBoard(Promise.resolve(null));
        await answer(provider.pick(), element("div.a"));
        await settle();
        const focus = watchOpenBox();
        let describeAgain: (value: CanvasElement | null) => void = () =>
          undefined;
        vi.spyOn(provider.host, "describeElement").mockReturnValue(
          new Promise((resolve) => {
            describeAgain = resolve;
          }),
        );
        await answer(provider.pick(), element("div.a"));

        act(() => {
          happen(provider);
        });
        act(() => describeAgain(null));
        await settle();

        expect(focus).toHaveBeenCalledTimes(given);
      },
    );
  });

  describe("a page's report of the text selected on it", () => {
    const first = element("div.a");
    const second = { ...element("div.b"), marker: 2 };

    /** A board whose file can be read, as the words selected on it are. */
    function commentingOnReadableBoard(): MountedProvider {
      const provider = commentingOnBoard(Promise.resolve(null));
      const files = new BoardFiles();
      const hash = files.write(BOARD, "<div>big</div>");
      act(() => {
        provider.events().onSource?.(BOARD, files.source(BOARD, hash));
        provider.events().onServedSource?.(BOARD, hash);
      });
      return provider;
    }

    function reportSelected(
      provider: MountedProvider,
      path: string,
      on: CanvasElement,
    ): void {
      act(() =>
        provider.events().onTextSelection?.(path, {
          element: on,
          start: 0,
          end: 3,
          quote: "big",
          rects: [],
        }),
      );
    }

    function commentedElement(): string | undefined {
      return useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.selection
        ?.element.selector;
    }

    // Selecting text picks nothing, so the report belongs to an earlier press.
    it("opens no comment while a later press still waits for the page's answer", async () => {
      const provider = commentingOnReadableBoard();
      await answer(provider.pick(), first);
      await settle();
      const pick = provider.pick();

      reportSelected(provider, BOARD, first);
      await settle();
      await answer(pick, second);
      await settle();

      expect(commentedElement()).toBe("div.b");
    });

    // The reader is selecting in the page, and a press there is what hands
    // the keyboard back to the box.
    it("leaves the keyboard where it is, which a press does not", async () => {
      const provider = commentingOnReadableBoard();
      await answer(provider.pick(), first);
      await settle();
      const focus = watchOpenBox();

      reportSelected(provider, BOARD, first);
      await settle();
      expect(focus).not.toHaveBeenCalled();

      await answer(provider.pick(), first);
      await settle();
      expect(focus).toHaveBeenCalledOnce();
    });

    it.each([
      { about: "the element picked before", path: BOARD, reported: first },
      { about: "another board's element", path: OTHER_BOARD, reported: second },
    ])(
      "moves no box for a late report about $about",
      async ({ path, reported }) => {
        const provider = commentingOnReadableBoard();
        await answer(provider.pick(), first);
        await settle();
        // With the select tool the box stays, and a press only picks.
        reportCommentingView(
          provider,
          false,
          vi.fn<(enabled: boolean) => void>(),
        );
        await answer(provider.pick(), second);
        await settle();

        reportSelected(provider, path, reported);
        await settle();
        expect(commentedElement()).toBe("div.a");

        // A report about the element selected now does move it.
        reportSelected(provider, BOARD, second);
        await settle();
        expect(commentedElement()).toBe("div.b");
      },
    );
  });

  it("turns comment mode off on Escape, alongside the selection - composer lifecycle, not the editor's own state", () => {
    const provider = mountProvider("artifact-a");
    const setCommenting = vi.fn<(enabled: boolean) => void>();
    reportCommentingView(provider, true, setCommenting);

    pressEscape();

    expect(setCommenting).toHaveBeenCalledWith(false);
  });
});

describe("CanvasSelectionProvider turning Comments off", () => {
  const EPIC_ID = "epic-1";
  const DISCARD_QUESTION =
    "Discard this comment draft? Unsaved text will be lost.";

  /** A canvas that went into comment mode, as the Comments control sees it. */
  function commentingProvider(
    setCommenting: Mock<(enabled: boolean) => void>,
  ): MountedProvider {
    const provider = mountProvider("artifact-a");
    reportCommentingView(provider, false, setCommenting);
    reportCommentingView(provider, true, setCommenting);
    return provider;
  }

  function turnCommentsOff(provider: MountedProvider): void {
    const view = provider.reportedView();
    if (view === null) throw new Error("no view was reported");
    act(() => view.setCommenting(false));
  }

  /** The new-comment box a click on blank canvas opens, with or without typed text. */
  function openNewCommentBox(provider: MountedProvider, typed: boolean): void {
    act(() =>
      provider.events().onPaneComment?.({
        canvas: { x: 40, y: -12 },
        page: "flow",
        on: null,
      }),
    );
    const draft = useAnchoredDraftStore.getState().byEpicId[EPIC_ID];
    if (draft === undefined) throw new Error("the click opened no box");
    if (typed)
      act(() =>
        useAnchoredDraftStore.getState().updateDraft(EPIC_ID, draft.draftId, {
          content: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "hi" }] },
            ],
          },
        }),
      );
  }

  it("drops what was picked while commenting, so no edit bar shows", async () => {
    const setCommenting = vi.fn<(enabled: boolean) => void>();
    const provider = commentingProvider(setCommenting);
    await answer(provider.pick(), element("div.a"));
    expect(selectedSelector()).toBe("div.a");

    turnCommentsOff(provider);

    expect(selectedSelector()).toBeNull();
    expect(setCommenting).toHaveBeenCalledWith(false);
  });

  it("still drops a pick made while commenting after the editor republishes its view", async () => {
    const setCommenting = vi.fn<(enabled: boolean) => void>();
    const provider = commentingProvider(setCommenting);
    await answer(provider.pick(), element("div.a"));
    // A viewport change makes the editor report no view and then the view again.
    act(() => provider.events().onCanvasView?.(null));
    reportCommentingView(provider, true, setCommenting);

    turnCommentsOff(provider);

    expect(selectedSelector()).toBeNull();
  });

  it("keeps what was selected before Comments was turned on", async () => {
    const setCommenting = vi.fn<(enabled: boolean) => void>();
    const provider = mountProvider("artifact-a");
    reportCommentingView(provider, false, setCommenting);
    await answer(provider.pick(), element("div.a"));
    reportCommentingView(provider, true, setCommenting);

    turnCommentsOff(provider);

    expect(selectedSelector()).toBe("div.a");
    expect(setCommenting).toHaveBeenCalledWith(false);
  });

  describe("with an unsent comment", () => {
    beforeEach(() => {
      commentsFlag.enabled = true;
    });

    it("asks what Escape asks, and keeps the box, its text and the mode when declined", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      const setCommenting = vi.fn<(enabled: boolean) => void>();
      const provider = commentingProvider(setCommenting);
      openNewCommentBox(provider, true);

      turnCommentsOff(provider);

      expect(confirm).toHaveBeenCalledWith(DISCARD_QUESTION);
      expect(setCommenting).not.toHaveBeenCalled();
      expect(
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.content,
      ).toBeDefined();
    });

    it("closes the box and turns Comments off when the question is accepted", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
      const setCommenting = vi.fn<(enabled: boolean) => void>();
      const provider = commentingProvider(setCommenting);
      openNewCommentBox(provider, true);

      turnCommentsOff(provider);

      expect(confirm).toHaveBeenCalledWith(DISCARD_QUESTION);
      expect(
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID],
      ).toBeUndefined();
      expect(setCommenting).toHaveBeenCalledWith(false);
    });

    it("closes an empty box without asking", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      const setCommenting = vi.fn<(enabled: boolean) => void>();
      const provider = commentingProvider(setCommenting);
      openNewCommentBox(provider, false);

      turnCommentsOff(provider);

      expect(confirm).not.toHaveBeenCalled();
      expect(
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID],
      ).toBeUndefined();
      expect(setCommenting).toHaveBeenCalledWith(false);
    });
  });
});

describe("CanvasSelectionProvider Escape", () => {
  it("clears the element first and the board only on the next press", async () => {
    const provider = mountProvider("artifact-a");
    await answer(provider.pick(), element("div.a"));

    pressEscape();
    expect(selectedSelector()).toBeNull();
    expect(provider.boardSelects).toEqual([]);

    pressEscape();
    expect(provider.boardSelects).toEqual([null]);
  });

  it("deselects the canvas's own node only on the press that clears the board", async () => {
    const provider = mountProvider("artifact-a");
    const clearNodeSelection = vi.fn();
    act(() =>
      provider.events().onCanvasView?.({
        tool: "select",
        play: false,
        playedBoard: null,
        commenting: false,
        setCommenting: () => undefined,
        outlinesSelection: true,
        order: [],
        page: null,
        drawn: { pages: [""], boards: [] },
        sourceForBoard: () => null,
        revealBoard: () => true,
        notePages: new Map(),
        placedBoards: new Map(),
        placedOn: () => ({ notes: new Map(), boards: new Map() }),
        revealCanvasPin: () => true,
        clearNodeSelection,
      }),
    );
    await answer(provider.pick(), element("div.a"));

    pressEscape();
    expect(clearNodeSelection).not.toHaveBeenCalled();

    pressEscape();
    expect(clearNodeSelection).toHaveBeenCalledOnce();
  });

  it("handles an Escape pressed on the focused shield once, without the node under it ever seeing it", async () => {
    const provider = mountProvider("artifact-a");
    const clearNodeSelection = vi.fn();
    act(() =>
      provider.events().onCanvasView?.({
        tool: "select",
        play: false,
        playedBoard: null,
        commenting: false,
        setCommenting: () => undefined,
        outlinesSelection: true,
        order: [],
        page: null,
        drawn: { pages: [""], boards: [] },
        sourceForBoard: () => null,
        revealBoard: () => true,
        notePages: new Map(),
        placedBoards: new Map(),
        placedOn: () => ({ notes: new Map(), boards: new Map() }),
        revealCanvasPin: () => true,
        clearNodeSelection,
      }),
    );
    await answer(provider.pick(), element("div.a"));
    const shield = provider.shield();
    act(() => shield.focus());
    expect(document.activeElement).toBe(shield);

    fireEvent.keyDown(shield, { key: "Escape", code: "Escape" });
    expect(selectedSelector()).toBeNull();
    expect(provider.boardSelects).toEqual([]);
    expect(clearNodeSelection).not.toHaveBeenCalled();

    fireEvent.keyDown(shield, { key: "Escape", code: "Escape" });
    expect(clearNodeSelection).toHaveBeenCalledOnce();
    expect(provider.boardSelects).toEqual([null]);
    expect(provider.nodeKeyDowns).not.toHaveBeenCalled();
  });

  it("cancels a pick still waiting on the page", async () => {
    const provider = mountProvider("artifact-a");
    const request = provider.pick();

    pressEscape();
    await answer(request, element("div.late"));

    expect(selectedSelector()).toBeNull();
  });
});

describe("CanvasSelectionProvider double click", () => {
  it.each(["html", "body"] as const)(
    "ignores a double click on <%s>, which is the board and has no text to retype",
    (tagName) => {
      const provider = mountProvider("artifact-a");

      act(() => provider.events().onDoubleClick?.(BOARD, rootElement(tagName)));

      expect(selectedSelector()).toBeNull();
    },
  );

  it("adopts the double-clicked block as the selection", () => {
    const provider = mountProvider("artifact-a");
    expect(selectedSelector()).toBeNull();

    act(() => provider.events().onDoubleClick?.(BOARD, element("p.block")));

    expect(selectedSelector()).toBe("p.block");
  });

  it("replaces a different selected element with the double-clicked block", async () => {
    const provider = mountProvider("artifact-a");
    await answer(provider.pick(), element("div.a"));

    act(() => provider.events().onDoubleClick?.(BOARD, element("p.block")));

    expect(selectedSelector()).toBe("p.block");
  });
});

describe("CanvasSelectionProvider tid adoption", () => {
  const insertion: AnchoredDraftTidInsertion = {
    boardPath: BOARD,
    marker: 1,
    tagName: "div",
    tid: "tid-1",
    sha256Before: SHA,
    sha256After: "sha-2",
    splices: [{ start: 10, end: 10, replacement: ' data-tid="tid-1"' }],
  };

  async function adopt(provider: MountedProvider): Promise<void> {
    render(
      <>{provider.events().renderCommentDraft?.(STILL_COMMENT_SURFACE)}</>,
    );
    const onTidInserted = popover.onTidInserted;
    if (onTidInserted === null) throw new Error("no popover rendered");
    await act(async () => {
      await onTidInserted(insertion);
    });
  }

  it("does not claim the revision when the live document lost a marker shift", async () => {
    const provider = mountProvider("artifact-a");
    vi.spyOn(provider.host, "stampTid").mockResolvedValue(true);
    vi.spyOn(provider.host, "shiftMarkers").mockResolvedValue(false);

    await adopt(provider);

    expect(provider.events().sourceAdopted?.(BOARD, SHA, "sha-2")).toBe(false);
  });

  it("stops claiming an adopted revision once a replacement document owns the board", async () => {
    const provider = mountProvider("artifact-a");
    vi.spyOn(provider.host, "stampTid").mockResolvedValue(true);
    vi.spyOn(provider.host, "shiftMarkers").mockResolvedValue(true);

    await adopt(provider);
    expect(provider.events().sourceAdopted?.(BOARD, SHA, "sha-2")).toBe(true);

    act(() => provider.events().onBridge(BOARD, bridge()));

    expect(provider.events().sourceAdopted?.(BOARD, SHA, "sha-2")).toBe(false);
  });

  it("forgets an adopted revision when the bridge is cleared, even if the same bridge returns", async () => {
    const provider = mountProvider("artifact-a");
    vi.spyOn(provider.host, "stampTid").mockResolvedValue(true);
    vi.spyOn(provider.host, "shiftMarkers").mockResolvedValue(true);

    await adopt(provider);
    expect(provider.events().sourceAdopted?.(BOARD, SHA, "sha-2")).toBe(true);

    // An html page reload reports the bridge gone and then the same bridge
    // again. The document it loads must not inherit the stamp.
    act(() => {
      provider.events().onBridge(BOARD, null);
      provider.events().onBridge(BOARD, provider.host);
    });

    expect(provider.events().sourceAdopted?.(BOARD, SHA, "sha-2")).toBe(false);
  });
});

describe("CanvasSelectionProvider while a comment is being posted", () => {
  afterEach(disposeBridges);

  /** A bridge whose frame can load one document after another. */
  const servedPages = () =>
    realBridgeWithPages({
      treePath: "site",
      onNavigate: () => undefined,
      onPageMissing: () => undefined,
      onPageUnreachable: () => undefined,
    });

  function frameCapture(provider: MountedProvider) {
    render(
      <>{provider.events().renderCommentDraft?.(STILL_COMMENT_SURFACE)}</>,
    );
    const capture = popover.captureFrameDocument;
    if (capture === null) throw new Error("no popover rendered");
    return capture;
  }

  it("still counts a page that was only taken off the list as the one commented on, and no longer once another frame replaced it", () => {
    const provider = mountProvider("artifact-a");
    const capture = frameCapture(provider);
    const isCurrent = capture(BOARD);

    // A card that now shows an older version files its page nowhere.
    act(() => provider.events().onBridge(BOARD, null));
    expect(isCurrent()).toBe(true);
    expect(capture(BOARD)()).toBe(true);

    act(() => provider.events().onBridge(BOARD, bridge()));
    expect(isCurrent()).toBe(false);
  });

  it("does not take the page the reader moved to for the one commented on, when the post starts after the move", () => {
    const provider = mountProvider("artifact-a");
    const capture = frameCapture(provider);
    const host = servedPages();
    host.frameLoaded();
    act(() => provider.events().onBridge(BOARD, host));
    expect(capture(BOARD)()).toBe(true);

    // The same frame and bridge load another page of the artifact. The page
    // commented on leaves the list a moment later.
    host.frameLoaded();
    const capturedBetween = capture(BOARD);
    act(() => {
      provider.events().onBridge(BOARD, null);
      provider.events().onBridge("boards/other.html", host);
    });
    expect(capturedBetween()).toBe(false);
    expect(capture(BOARD)()).toBe(false);
    expect(capture("boards/other.html")()).toBe(true);
  });

  it("takes a board that reloaded in place and stayed on the list", () => {
    const provider = mountProvider("artifact-a");
    const capture = frameCapture(provider);
    const host = servedPages();
    host.frameLoaded();
    act(() => provider.events().onBridge(BOARD, host));

    host.frameLoaded();
    expect(capture(BOARD)()).toBe(true);
  });
});

describe("CanvasSelectionProvider beside another view of the same artifact", () => {
  it("keeps the selection made in an unfocused pane when Escape is pressed in the focused one", async () => {
    const tile = mountProviderInPane("artifact-a", false);
    mountProviderInPane("artifact-a", true);
    await answer(tile.pick(), element("div.tile"));
    expect(selectedSelector()).toBe("div.tile");

    pressEscape();

    expect(selectedSelector()).toBe("div.tile");
  });

  it("clears the selection of the later view and consumes Escape, though an earlier view of the same pane hears it first", async () => {
    mountProviderInPane("artifact-a", true);
    const later = mountProviderInPane("artifact-a", true);
    await answer(later.pick(), element("div.later"));
    expect(selectedSelector()).toBe("div.later");
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      cancelable: true,
    });

    act(() => {
      window.dispatchEvent(escape);
    });

    expect(selectedSelector()).toBeNull();
    expect(escape.defaultPrevented).toBe(true);
  });

  it("takes Escape in the focused view once the view that holds the selection has lost its pane's focus, and keeps that selection", async () => {
    mountProviderInPane("artifact-a", true);
    const holder = mountProviderInPane("artifact-a", true);
    // Losing focus retires what the view had selected, so its next pick is
    // the selection a stale focused entry would defer to.
    holder.setPaneFocused(false);
    await answer(holder.pick(), element("div.holder"));
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      cancelable: true,
    });

    act(() => {
      window.dispatchEvent(escape);
    });

    expect(escape.defaultPrevented).toBe(true);
    expect(selectedSelector()).toBe("div.holder");
  });

  it("still clears a selection of the artifact that no view owns, such as a revealed comment's element", () => {
    mountProviderInPane("artifact-a", false);
    mountProviderInPane("artifact-a", true);
    act(() => {
      useCanvasSelectionStore.getState().select({
        artifactId: "artifact-a",
        boardPath: BOARD,
        page: null,
        servedSha256: SHA,
        element: element("div.revealed"),
        textRange: null,
      });
    });
    expect(selectedSelector()).toBe("div.revealed");

    pressEscape();

    expect(selectedSelector()).toBeNull();
  });
});

describe("CanvasSelectionProvider with one canvas in two panes", () => {
  const EPIC_ID = "epic-1";
  const ITEM = { noteId: "note-7", quote: "rectangle" };
  const WORDS = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "half a thought" }],
      },
    ],
  };

  function twoPanes(): {
    readonly first: MountedProvider;
    readonly second: MountedProvider;
  } {
    return {
      first: mountProviderInTile("tile-first"),
      second: mountProviderInTile("tile-second"),
    };
  }

  function pressCanvas(
    provider: MountedProvider,
    on: { readonly noteId: string; readonly quote: string } | null,
  ): void {
    act(() =>
      provider.events().onPaneComment?.({
        canvas: { x: 40, y: -12 },
        page: "flow",
        on,
      }),
    );
  }

  function openDraft() {
    const draft = useAnchoredDraftStore.getState().byEpicId[EPIC_ID];
    if (draft === undefined) throw new Error("no comment box is open");
    return draft;
  }

  function typeInOpenBox(): void {
    act(() =>
      useAnchoredDraftStore
        .getState()
        .updateDraft(EPIC_ID, openDraft().draftId, { content: WORDS }),
    );
  }

  /** The view shows the board in comment mode, so a pick there opens a box. */
  function readyToComment(provider: MountedProvider): void {
    vi.spyOn(provider.host, "describeElement").mockResolvedValue(null);
    act(() => {
      provider.events().onFrame?.(BOARD, document.createElement("iframe"));
    });
    reportCommentingView(provider, true, vi.fn<(enabled: boolean) => void>());
  }

  async function pickIn(
    provider: MountedProvider,
    picked: CanvasElement,
  ): Promise<void> {
    await answer(provider.pick(), picked);
    await settle();
  }

  it.each([
    { active: "tile-first", left: [true, false] },
    { active: "tile-second", left: [false, true] },
  ])(
    "ends comment mode on Escape only in the active pane, $active",
    ({ active, left }) => {
      const { first, second } = twoPanes();
      const firstSets = vi.fn<(enabled: boolean) => void>();
      const secondSets = vi.fn<(enabled: boolean) => void>();
      reportCommentingView(first, true, firstSets);
      reportCommentingView(second, true, secondSets);
      activateTile(active, "artifact-a");

      pressEscape();

      expect([
        firstSets.mock.calls.length > 0,
        secondSets.mock.calls.length > 0,
      ]).toEqual(left);
    },
  );

  describe("with a comment half written on a drawn item", () => {
    function writingInFirstPane(): {
      readonly first: MountedProvider;
      readonly second: MountedProvider;
      readonly draftId: string;
    } {
      commentsFlag.enabled = true;
      const { first, second } = twoPanes();
      pressCanvas(first, ITEM);
      typeInOpenBox();
      return { first, second, draftId: openDraft().draftId };
    }

    it("leaves nothing selected after Cancel to a pick of a board element", async () => {
      vi.useFakeTimers();
      const { first, draftId } = writingInFirstPane();
      readyToComment(first);
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

      await pickIn(first, element("div.b"));

      expect(confirm).toHaveBeenCalledOnce();
      expect(openDraft()).toMatchObject({ draftId, content: WORDS });
      expect(selectedSelector()).toBeNull();
    });

    it("moves it, with its words, to the other pane on a press on the same item, without asking", () => {
      const { second, draftId } = writingInFirstPane();
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

      pressCanvas(second, ITEM);

      expect(confirm).not.toHaveBeenCalled();
      expect(openDraft()).toMatchObject({
        draftId,
        tileId: "tile-second",
        content: WORDS,
      });
    });

    it.each([
      {
        press: "another item",
        on: { noteId: "note-8", quote: "ellipse" },
      },
      { press: "blank canvas", on: null },
    ])("asks before a press on $press in the other pane drops it", ({ on }) => {
      const { second, draftId } = writingInFirstPane();
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

      pressCanvas(second, on);

      expect(confirm).toHaveBeenCalledOnce();
      expect(openDraft()).toMatchObject({
        draftId,
        tileId: "tile-first",
        content: WORDS,
      });
    });
  });

  it("ends comment mode in the active pane, and keeps the element the other pane has picked", async () => {
    const { first, second } = twoPanes();
    const secondSets = vi.fn<(enabled: boolean) => void>();
    reportCommentingView(second, true, secondSets);
    await answer(first.pick(), element("div.a"));
    activateTile("tile-second", "artifact-a");

    pressEscape();

    expect(secondSets).toHaveBeenCalledWith(false);
    expect(selectedSelector()).toBe("div.a");
  });

  describe("with a comment half written on a board element", () => {
    /** A comment on an element, open in the first pane with words typed. */
    async function writingOnElement(commented: CanvasElement): Promise<{
      readonly first: MountedProvider;
      readonly second: MountedProvider;
      readonly draftId: string;
    }> {
      vi.useFakeTimers();
      commentsFlag.enabled = true;
      const { first, second } = twoPanes();
      for (const provider of [first, second]) readyToComment(provider);
      await pickIn(first, commented);
      typeInOpenBox();
      return { first, second, draftId: openDraft().draftId };
    }

    /** The view is shown the page as someone else's change left it. */
    function serveChangedPage(provider: MountedProvider): void {
      act(() => provider.events().onServedSource?.(BOARD, "sha-2"));
    }

    // The element has no id, so after a change its place may hold another.
    it("asks before a pick at its place in the other pane takes it, once something else changed the page", async () => {
      const { second, draftId } = await writingOnElement(element("div.a"));
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      serveChangedPage(second);

      await pickIn(second, element("div.a"));

      expect(confirm).toHaveBeenCalledOnce();
      expect(openDraft()).toMatchObject({
        draftId,
        tileId: "tile-first",
        content: WORDS,
      });
    });

    it("keeps its words, without asking, on a pick at its place in its own pane after such a change", async () => {
      const { first } = await writingOnElement(element("div.a"));
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      serveChangedPage(first);

      await pickIn(first, element("div.a"));

      expect(confirm).not.toHaveBeenCalled();
      expect(openDraft()).toMatchObject({
        tileId: "tile-first",
        content: WORDS,
        selection: { servedSha256: "sha-2" },
      });
    });

    it("moves it, with its words, to the other pane on a pick of the same element, without asking", async () => {
      const { second, draftId } = await writingOnElement(element("div.a"));
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

      await pickIn(second, element("div.a"));

      expect(confirm).not.toHaveBeenCalled();
      expect(openDraft()).toMatchObject({
        draftId,
        tileId: "tile-second",
        content: WORDS,
      });
    });

    it.each(["first", "second"] as const)(
      "asks before a pick of another element in the %s pane drops it, and Cancel selects the commented one again",
      async (pane) => {
        const panes = await writingOnElement(element("div.a"));
        const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

        await pickIn(panes[pane], { ...element("div.b"), marker: 2 });

        expect(confirm).toHaveBeenCalledOnce();
        expect(openDraft()).toMatchObject({
          draftId: panes.draftId,
          tileId: "tile-first",
          content: WORDS,
        });
        expect(selectedSelector()).toBe("div.a");
      },
    );

    // The canvas lets go of its selection as its task loses the focus.
    it.each([
      {
        commented: "without an id, on a page that is as it was",
        tid: null,
        changed: false,
        selected: "div.a",
      },
      {
        commented: "without an id, on a page changed meanwhile",
        tid: null,
        changed: true,
        selected: null,
      },
      {
        commented: "with its own id",
        tid: "t-a",
        changed: false,
        selected: "div.a",
      },
      {
        commented: "with its own id, on a page changed meanwhile",
        tid: "t-a",
        changed: true,
        selected: "div.a",
      },
    ])(
      "outlines $selected again as the task has the focus again, for an element $commented",
      async ({ tid, changed, selected }) => {
        const { first, second } = await writingOnElement({
          ...element("div.a"),
          tid,
        });
        for (const provider of [first, second]) provider.setPaneFocused(false);
        expect(selectedSelector()).toBeNull();
        if (changed) for (const view of [first, second]) serveChangedPage(view);

        for (const provider of [first, second]) provider.setPaneFocused(true);

        expect(selectedSelector()).toBe(selected);
      },
    );

    // Both views are of one canvas, and either could draw the outline. The one
    // the comment is in makes the selection, so the other leaving keeps it.
    it("outlines it once, from the view the comment is in, as the task has the focus again", async () => {
      const { first, second } = await writingOnElement(element("div.a"));
      for (const provider of [first, second]) provider.setPaneFocused(false);
      const picks = vi.spyOn(
        useCanvasSelectionStore.getState(),
        "selectCommented",
      );

      for (const provider of [first, second]) provider.setPaneFocused(true);

      expect(picks).toHaveBeenCalledOnce();
      second.setPaneFocused(false);
      expect(selectedSelector()).toBe("div.a");
      first.setPaneFocused(false);
      expect(selectedSelector()).toBeNull();
    });

    /** The commented page is loaded again, and says where the element is. */
    async function showPageAgain(
      provider: MountedProvider,
      place: CanvasElementPlace,
    ): Promise<void> {
      vi.spyOn(provider.host, "status", "get").mockReturnValue("ready");
      const measure = vi
        .spyOn(provider.host, "watchElementPlace")
        .mockResolvedValue(place);
      act(() => {
        provider.events().onBridge(BOARD, null);
        provider.events().onBridge(BOARD, provider.host);
      });
      await settle();
      expect(measure).toHaveBeenCalled();
    }

    // Only a page that draws the element says where its outline goes.
    it.each([
      {
        says: "has it",
        place: placeInView(element("div.a").box),
        outlined: "div.a",
      },
      { says: "has no such element", place: "not-there", outlined: null },
      { says: "draws nothing of it", place: "not-drawn", outlined: null },
    ] as const)(
      "outlines $outlined as a page that $says is shown",
      async ({ place, outlined }) => {
        const { first } = await writingOnElement({
          ...element("div.a"),
          tid: "t-a",
        });
        act(() => useCanvasSelectionStore.getState().clear());

        await showPageAgain(first, place);

        expect(selectedSelector()).toBe(outlined);
      },
    );

    // As when another comment has been opened, which outlines its element.
    it("leaves another element's outline as the commented page is shown again", async () => {
      const { first } = await writingOnElement({
        ...element("div.a"),
        tid: "t-a",
      });
      const other = { ...element("p.b"), tid: "t-b" };
      act(() =>
        useCanvasSelectionStore.getState().select({
          artifactId: openDraft().artifactId,
          boardPath: BOARD,
          page: null,
          servedSha256: SHA,
          element: other,
          textRange: null,
        }),
      );

      await showPageAgain(first, placeInView(element("div.a").box));

      expect(selectedSelector()).toBe("p.b");
    });

    // The other view of the canvas has no comment of its own to outline.
    it("outlines nothing as the pane beside the comment's has the focus again", async () => {
      const { first, second } = await writingOnElement(element("div.a"));
      for (const provider of [first, second]) provider.setPaneFocused(false);

      second.setPaneFocused(true);

      expect(selectedSelector()).toBeNull();
    });

    // Outlining is a pick of its own, which would drop the reader's.
    it("leaves a pick the reader is still making, as the commented page is shown again", async () => {
      const commented = { ...element("div.a"), tid: "t-a" };
      const { first } = await writingOnElement(commented);
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
      vi.spyOn(first.host, "status", "get").mockReturnValue("ready");
      const measure = vi
        .spyOn(first.host, "watchElementPlace")
        .mockResolvedValue(placeInView(commented.box));
      // No outline is on, as after Escape, as the reader picks.
      act(() => useCanvasSelectionStore.getState().clear());
      const request = first.pick();

      // The same page, loaded again.
      act(() => {
        first.events().onBridge(BOARD, null);
        first.events().onBridge(BOARD, first.host);
      });
      await settle();
      expect(measure).toHaveBeenCalled();
      await answer(request, element("p.b"));
      await settle();

      // The reader gave up the words for what they pressed, and it is that
      // which is outlined.
      expect(confirm).toHaveBeenCalledOnce();
      expect(selectedSelector()).toBe("p.b");
    });

    it("outlines nothing as the task has the focus again, once the comment is gone", async () => {
      const { first, second, draftId } = await writingOnElement(
        element("div.a"),
      );
      act(() => useAnchoredDraftStore.getState().clearDraft(EPIC_ID, draftId));
      for (const provider of [first, second]) provider.setPaneFocused(false);

      for (const provider of [first, second]) provider.setPaneFocused(true);

      expect(selectedSelector()).toBeNull();
    });

    // Only an element's own id says it is the same one after such a change.
    it("selects the commented element after Cancel once the page changed, for one with its own id", async () => {
      const { first } = await writingOnElement({
        ...element("div.a"),
        tid: "t-a",
      });
      vi.spyOn(window, "confirm").mockReturnValue(false);
      serveChangedPage(first);

      await pickIn(first, { ...element("div.b"), marker: 2 });

      expect(selectedSelector()).toBe("div.a");
    });

    // As after a save the page refused: the next pick takes the words.
    it("takes the words to another element picked once the page changed, without asking, for one without an id", async () => {
      const { first } = await writingOnElement(element("div.a"));
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      serveChangedPage(first);

      await pickIn(first, { ...element("div.b"), marker: 2 });

      expect(confirm).not.toHaveBeenCalled();
      expect(openDraft()).toMatchObject({
        content: WORDS,
        selection: { element: { selector: "div.b" } },
      });
      expect(selectedSelector()).toBe("div.b");
    });

    it("asks about another pick again once the page has its element again", async () => {
      const { first } = await writingOnElement(element("div.a"));
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      vi.spyOn(first.host, "status", "get").mockReturnValue("ready");
      vi.spyOn(first.host, "watchElementPlace").mockResolvedValue(
        placeInView(element("div.a").box),
      );
      serveChangedPage(first);
      expect(openDraft().elementLost).toBeDefined();

      // The page as it was.
      act(() => first.events().onServedSource?.(BOARD, SHA));
      await settle();
      await pickIn(first, { ...element("div.b"), marker: 2 });

      expect(confirm).toHaveBeenCalledOnce();
      expect(openDraft()).toMatchObject({
        content: WORDS,
        selection: { element: { selector: "div.a" } },
      });
    });

    // Nothing about where the reader is takes it back, or sets it.
    it("keeps the fact that the element is lost through a renewed view and another page", async () => {
      const { first, draftId } = await writingOnElement(element("div.a"));
      // What a refused save leaves on the draft.
      act(() =>
        useAnchoredDraftStore
          .getState()
          .updateDraft(EPIC_ID, draftId, { elementLost: "save" }),
      );
      const view = canvasCommentView(true, () => undefined, [
        BOARD,
        OTHER_BOARD,
      ]);

      act(() => {
        first.events().onCanvasView?.(null);
        first.events().onCanvasView?.(view);
      });
      act(() =>
        first.events().onCanvasView?.({ ...view, playedBoard: OTHER_BOARD }),
      );

      expect(openDraft().elementLost).toBe("save");
    });

    // A page takes back only what it said itself.
    it.each([
      { by: "save" as const, after: "save" },
      { by: "page" as const, after: undefined },
    ])(
      "leaves the fact $after once a page has lost the element and has it again, with it set by the $by",
      async ({ by, after }) => {
        const { first, draftId } = await writingOnElement(element("div.a"));
        vi.spyOn(first.host, "status", "get").mockReturnValue("ready");
        vi.spyOn(first.host, "watchElementPlace").mockResolvedValue(
          placeInView(element("div.a").box),
        );
        act(() =>
          useAnchoredDraftStore
            .getState()
            .updateDraft(EPIC_ID, draftId, { elementLost: by }),
        );
        serveChangedPage(first);

        // The page as it was.
        act(() => first.events().onServedSource?.(BOARD, SHA));
        await settle();

        expect(openDraft().elementLost).toBe(after);
      },
    );

    // A view mounted again has heard nothing of the element until its page
    // answers, and that first answer takes back what a page said before.
    it("takes back a page's word that the element is lost at the first answer to a view mounted again", async () => {
      const { first, draftId } = await writingOnElement(element("div.a"));
      act(() =>
        useAnchoredDraftStore
          .getState()
          .updateDraft(EPIC_ID, draftId, { elementLost: "page" }),
      );
      first.unmount();
      const again = mountProviderInTile("tile-first");
      vi.spyOn(again.host, "status", "get").mockReturnValue("ready");
      vi.spyOn(again.host, "watchElementPlace").mockResolvedValue(
        placeInView(element("div.a").box),
      );
      readyToComment(again);

      // Its page loads, and shows the element in place.
      act(() => {
        again.events().onServedSource?.(BOARD, null);
        again.events().onServedSource?.(BOARD, SHA);
      });
      await settle();

      expect(openDraft().elementLost).toBeUndefined();
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      await pickIn(again, { ...element("div.b"), marker: 2 });
      expect(confirm).toHaveBeenCalledOnce();
      expect(openDraft()).toMatchObject({
        draftId,
        content: WORDS,
        selection: { element: { selector: "div.a" } },
      });
    });

    // A page can answer while its view is hidden, and the app read that once
    // the view is back and has a size again.
    it("says nothing of a page's answer asked for while its view was hidden", async () => {
      vi.useFakeTimers();
      commentsFlag.enabled = true;
      const first = mountProviderInTile("tile-first");
      vi.spyOn(first.host, "describeElement").mockResolvedValue(null);
      const frame = document.createElement("iframe");
      document.body.appendChild(frame);
      onTestFinished(() => frame.remove());
      const width = vi.spyOn(frame, "clientWidth", "get").mockReturnValue(0);
      act(() => first.events().onFrame?.(BOARD, frame));
      act(() =>
        first
          .events()
          .onCanvasView?.(canvasCommentView(true, () => undefined, [BOARD])),
      );
      vi.spyOn(first.host, "status", "get").mockReturnValue("ready");
      const answers: ((place: CanvasElementPlace) => void)[] = [];
      vi.spyOn(first.host, "watchElementPlace").mockImplementation(
        () => new Promise((resolve) => answers.push(resolve)),
      );
      await pickIn(first, element("div.a"));
      expect(answers).toHaveLength(1);

      width.mockReturnValue(640);
      await act(async () => {
        answers[0]("not-drawn");
        await Promise.resolve();
      });

      render(<>{first.events().renderCommentDraft?.(null)}</>);
      expect(popover.surface?.locate(openDraft())).not.toBe("not-shown");
    });

    // Picked again, one that may be saved already would be saved twice.
    it("asks about another pick for a comment that may be saved already, though its page changed", async () => {
      const { first, draftId } = await writingOnElement(element("div.a"));
      act(() =>
        useAnchoredDraftStore.getState().updateDraft(EPIC_ID, draftId, {
          submissions: [
            {
              epicId: EPIC_ID,
              artifactId: openDraft().artifactId,
              artifactType: "canvas",
              content: openDraft().content ?? { type: "doc" },
              quotedText: "",
              anchor: { kind: "artifact" },
            },
          ],
        }),
      );

      serveChangedPage(first);

      expect(openDraft().elementLost).toBe("page");
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

      await pickIn(first, { ...element("div.b"), marker: 2 });

      expect(confirm).toHaveBeenCalledOnce();
      expect(openDraft()).toMatchObject({
        draftId,
        content: WORDS,
        selection: { element: { selector: "div.a" } },
      });
    });

    // Another artifact's view cannot tell whether someone changed the page the
    // comment is on, so only an id says which element it was. The commented
    // page is asked to target nothing it may no longer hold.
    it.each([
      { commented: "without an id", tid: null, selected: null, targets: [] },
      {
        commented: "with its own id",
        tid: "t-a",
        selected: "div.a",
        targets: [{ tid: "t-a" }],
      },
    ])(
      "selects $selected after Cancel to a pick in another artifact's view, for a comment on an element $commented",
      async ({ tid, selected, targets }) => {
        const { first, draftId } = await writingOnElement({
          ...element("div.a"),
          tid,
        });
        const otherArtifact = mountProvider("artifact-b");
        readyToComment(otherArtifact);
        const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
        serveChangedPage(first);
        const target = vi.spyOn(first.host, "setTextSelectionTarget");

        await pickIn(otherArtifact, { ...element("div.b"), marker: 2 });

        expect(confirm).toHaveBeenCalledOnce();
        // `null` lets go of the page's target.
        expect(
          target.mock.calls.flatMap(([asked]) =>
            asked === null ? [] : [asked],
          ),
        ).toEqual(targets);
        expect(selectedSelector()).toBe(selected);
        expect(openDraft()).toMatchObject({ draftId, content: WORDS });
      },
    );

    // A board out of view lets its page go, and with it what the view knows of
    // the page's revision.
    it.each([
      { known: "without an id", tid: null },
      { known: "by its id", tid: "kept" },
    ])(
      "selects nothing after Cancel to a pick on another board while the commented board has no page, its element known $known",
      async ({ tid }) => {
        const { first, draftId } = await writingOnElement({
          ...element("div.a"),
          tid,
        });
        const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
        act(() => {
          first.events().onServedSource?.(BOARD, null);
          first.events().onBridge(BOARD, null);
          first.events().onBridge(OTHER_BOARD, first.host);
          first.events().onServedSource?.(OTHER_BOARD, SHA);
          first
            .events()
            .onFrame?.(OTHER_BOARD, document.createElement("iframe"));
        });

        await answer(first.pickOn(OTHER_BOARD), {
          ...element("div.b"),
          marker: 2,
        });
        await settle();

        expect(confirm).toHaveBeenCalledOnce();
        expect(selectedSelector()).toBeNull();
        expect(openDraft()).toMatchObject({ draftId, content: WORDS });
      },
    );

    // None of these moves the selection or the keyboard, which alone would not
    // tell that the reader has moved on by the time the page answers.
    it.each([
      {
        since: "nothing",
        run: () => undefined,
        selected: "div.a",
        given: 1,
      },
      {
        since: "a thread opened in another tile",
        run: () =>
          requestCommentThreadAnchorReveal(
            {
              epicId: EPIC_ID,
              artifactId: "artifact-a",
              viewTabId: "tab-1",
              tileInstanceId: "tile-elsewhere",
            },
            "thread-a",
          ),
        selected: null,
        given: 0,
      },
      {
        since: "a turn of what is on show",
        run: countTurn,
        selected: null,
        given: 0,
      },
    ])(
      "gives the comment kept at the question its outline, and the keyboard $given times, with $since done before the page answered",
      async ({ run: readerDoes, selected, given }) => {
        const { first, draftId } = await writingOnElement(element("div.a"));
        // The box's own question, which the reader answers by keeping it.
        const discard = vi.fn(() => false);
        const focus = vi.fn<() => void>();
        onTestFinished(
          registerOpenDraftBox(EPIC_ID, { draftId, discard, focus }),
        );
        const picked = first.pickOn(BOARD);

        act(readerDoes);
        await answer(picked, { ...element("div.b"), marker: 2 });
        await settle();

        expect(discard).toHaveBeenCalledOnce();
        expect(selectedSelector()).toBe(selected);
        expect(focus).toHaveBeenCalledTimes(given);
        expect(openDraft()).toMatchObject({ draftId, content: WORDS });
      },
    );

    it("answers a request to select the element again with a pick in the other pane", async () => {
      const { second, draftId } = await writingOnElement(element("div.a"));
      // What a failed save leaves on the box.
      act(() =>
        useAnchoredDraftStore
          .getState()
          .updateDraft(EPIC_ID, draftId, { elementLost: "save" }),
      );
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

      await pickIn(second, { ...element("div.b"), marker: 2 });

      expect(confirm).not.toHaveBeenCalled();
      expect(openDraft()).toMatchObject({
        tileId: "tile-second",
        content: WORDS,
        selection: { element: { selector: "div.b" } },
      });
      expect(openDraft().elementLost).toBeUndefined();
    });

    // The element asked for is one of its own board's.
    it("asks before a pick on another board takes the words, though asked to select again", async () => {
      const { first, draftId } = await writingOnElement(element("div.a"));
      act(() =>
        useAnchoredDraftStore
          .getState()
          .updateDraft(EPIC_ID, draftId, { elementLost: "save" }),
      );
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      act(() => {
        first.events().onBridge(OTHER_BOARD, first.host);
        first.events().onServedSource?.(OTHER_BOARD, SHA);
        first.events().onFrame?.(OTHER_BOARD, document.createElement("iframe"));
      });

      await answer(first.pickOn(OTHER_BOARD), {
        ...element("div.b"),
        marker: 2,
      });
      await settle();

      expect(confirm).toHaveBeenCalledOnce();
      expect(openDraft()).toMatchObject({
        draftId,
        content: WORDS,
        selection: { boardPath: BOARD },
      });
    });
  });
});
