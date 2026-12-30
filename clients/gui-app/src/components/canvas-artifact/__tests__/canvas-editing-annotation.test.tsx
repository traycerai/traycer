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
import { use, useState, type ReactNode } from "react";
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
import userEvent from "@testing-library/user-event";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  readNewConversationAnnotations,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import { attachGuestFramePressRelay } from "@/lib/guest-frame-press-relay";
import type {
  CanvasBox,
  CanvasElement,
  CanvasPageActivity,
} from "@/lib/sandbox/canvas-bridge";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { CanvasEditingOverlay } from "../canvas-editing-overlay";
import type { CanvasFrameEvents } from "../canvas-frame";
import { CanvasSelectionProvider } from "../canvas-selection-provider";
import { CanvasFrameEventsContext } from "../canvas-surface-context";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import { CanvasFrameRegistry } from "../canvas-frame-registry";
import { CanvasSelectionOverlay } from "../canvas-selection-overlay";
import { LiveBoardRevisions } from "../live-board-revisions";
import {
  subscribeToCanvasPicks,
  useCanvasSelectionStore,
  type CanvasSelection,
} from "../canvas-selection-store";
import {
  BOARD_PATH,
  disposeBridges,
  pendingSaves,
  canvasCommentView,
  canvasElement,
  quotedSelection,
  realBridge,
  registryServing,
} from "./canvas-edit-test-support";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { warmSendToTask } from "@/components/task-bots/__tests__/send-to-task";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useLastFocusedChatStore } from "@/stores/chat/last-focused-chat-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";

// The overlay, the annotation action and the Send to button run for real, over
// a real open task. What is mocked is what lies outside them: revealing a chat,
// the host's copy of the source and the window's screenshot bridge.

vi.mock("../use-artboard-edit", async () =>
  (await import("./canvas-edit-test-support")).artboardEditModule(),
);
vi.mock("@/components/ui/agent-spinning-dots", () => ({
  AgentSpinningDots: () => null,
}));
// Off, the bar holds Send to alone.
const comments = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => comments.enabled,
}));

interface AttachInput {
  readonly address: ChatDraftAddress;
  readonly record: CanvasAnnotationRecord;
  readonly crop: Uint8Array | null;
}
interface Outside {
  readonly attach: Mock<
    (input: AttachInput) => Promise<CanvasAnnotationRecord>
  >;
  readonly reveal: Mock<(chatId: string) => void>;
  readonly source: { current: { kind: "text"; text: string } | null };
  /** The desktop's window screenshot bridge, or `null` where there is none (web). */
  readonly capture: {
    current: {
      captureRegion: Mock<(rect: CanvasBox) => Promise<ArrayBuffer | null>>;
    } | null;
  };
}
const outside = vi.hoisted((): Outside => ({
  attach: vi.fn(),
  reveal: vi.fn(),
  source: { current: null },
  capture: { current: null },
}));

vi.mock("@/components/epic-canvas/renderers/use-reveal-chat-in-tab", () => ({
  useRevealChatInTab: () => outside.reveal,
}));
vi.mock("@/hooks/files/use-artifact-object-text-query", () => ({
  useArtifactObjectTextQuery: () => ({ data: outside.source.current }),
}));
vi.mock("../canvas-annotation-attach", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../canvas-annotation-attach")>()),
  canvasWindowCaptureBridge: () => outside.capture.current,
  attachCanvasAnnotation: outside.attach,
}));

const SHA = "sha-served";
const HTML = `<p data-tid="t">Hello big world</p>`;
const BYTES = new TextEncoder().encode(HTML);
const SCOPE = {
  epicId: "epic-1",
  artifactId: "canvas-1",
  artifactTitle: "Wiring",
  artifactType: "canvas" as const,
  hostId: "host-1",
  viewTabId: "tab-1",
};

const readSpan: ArtifactReadSpan = (_hash, offset, length, signal) => {
  signal.throwIfAborted();
  return Promise.resolve({
    bytes: BYTES.slice(offset, offset + length),
    totalBytes: BYTES.length,
    mediaType: "text/html",
  });
};

/** The stage the action bar portals into: the pane the frame sits in. */
let stage: HTMLElement | null = null;
/** What the mounted overlay reads its board and the canvas view from. */
let registry = new CanvasFrameRegistry();

/** The main part of the button, which names the one bot the task holds. */
const SEND_TO_CHAT_ONE = { name: /^Send to\s*Chat one$/ };
const CHOOSE_WHO = { name: "Choose who to send to" };

/** A task holding one bot, the recipient every pick below names. */
const CHAT_ONE: ChatProjection = chatProjection("chat-1", {
  chatKind: "bot",
  title: "Chat one",
  hostId: SCOPE.hostId,
});
const CHAT_TWO: ChatProjection = chatProjection("chat-2", {
  chatKind: "bot",
  title: "Chat two",
  hostId: SCOPE.hostId,
});

/** A canvas view on `page`, for a canvas that places the board on its first. */
function viewOfPage(page: string) {
  return {
    ...canvasCommentView(false, () => undefined, []),
    page,
    placedBoards: new Map([
      [BOARD_PATH, { page: "first", frame: { x: 0, y: 0, w: 1, h: 1 } }],
    ]),
  };
}

function mountOverlay() {
  return mountOverlayOver([CHAT_ONE]);
}

/** A board's page, as far as what is drawn over it asks. */
function pageBridge(): SandboxBridgeHost {
  const bridge = realBridge();
  vi.spyOn(bridge, "elementBox").mockResolvedValue({
    x: 40,
    y: 100,
    width: 200,
    height: 24,
  });
  vi.spyOn(bridge, "describeElement").mockResolvedValue(null);
  // An element with neither a tid nor a marker (one a script generated) is
  // found again by what is at its centre, so the page must answer that with
  // the element that is selected.
  vi.spyOn(bridge, "hitTest").mockImplementation(() =>
    Promise.resolve(
      useCanvasSelectionStore.getState().selection?.element ?? null,
    ),
  );
  return bridge;
}

/**
 * The frame of a board in its pane: the overlay measures the frame it sits over,
 * and the action bar portals into the pane around it.
 */
function frameInPane(): HTMLIFrameElement {
  const pane = document.createElement("div");
  pane.className = "react-flow";
  document.body.append(pane);
  // `afterEach` knows only the pane mounted last.
  onTestFinished(() => pane.remove());
  stage = pane;
  const frame = document.createElement("iframe");
  pane.append(frame);
  Object.defineProperty(frame, "clientWidth", { value: 640 });
  Object.defineProperty(frame, "clientHeight", { value: 360 });
  // jsdom lays nothing out; the capture rect is the frame's box on screen.
  frame.getBoundingClientRect = () => new DOMRect(0, 0, 640, 360);
  return frame;
}

function mountOverlayOver(chats: ReadonlyArray<ChatProjection>) {
  const task = warmSendToTask(SCOPE.epicId, chats);
  const bridge = pageBridge();
  registry = registryServing(bridge, SHA);
  registry.update(BOARD_PATH, {
    frame: frameInPane(),
    source: {
      kind: "artifact",
      canvas: true,
      artifactId: SCOPE.artifactId,
      treePath: "wiring",
      entryPath: BOARD_PATH,
      manifest: {
        files: {
          [BOARD_PATH]: {
            sha256: SHA,
            byteLength: BYTES.length,
            mediaType: "text/html",
          },
        },
      },
      readSpan,
      resolveOutsideReference: () => null,
    },
  });
  render(
    <EpicSessionContext.Provider value={task}>
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <CanvasEditingOverlay
          scope={SCOPE}
          tileId="canvas-tile-1"
          boardPath={BOARD_PATH}
          registry={registry}
          revisions={new LiveBoardRevisions(registry)}
          pointerInPage={false}
          onPick={() => undefined}
          onRetire={() => undefined}
          onEscape={() => undefined}
        />
      </QueryClientProvider>
    </EpicSessionContext.Provider>,
  );
  return bridge;
}

function select(selection: CanvasSelection): void {
  act(() => {
    useCanvasSelectionStore.getState().select(selection);
  });
}

beforeEach(() => {
  comments.enabled = false;
  useNewConversationModalStore.getState().resetForTests();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer", userName: "Viewer", email: "viewer@example.test" },
      { userId: "viewer", username: "viewer" },
      [],
    );
  pendingSaves.length = 0;
  outside.attach
    .mockReset()
    .mockImplementation((input) => Promise.resolve(input.record));
  outside.reveal.mockReset();
  outside.source.current = { kind: "text", text: HTML };
  outside.capture.current = null;
  useCanvasSelectionStore.getState().clear();
  resetNegotiatedManifests();
  useNewConversationModalOpenStore.setState({ request: null });
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useComposerDraftStore.setState({ drafts: {} });
  useLastFocusedChatStore.setState(
    useLastFocusedChatStore.getInitialState(),
    true,
  );
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  stage?.remove();
  stage = null;
  disposeBridges();
  vi.restoreAllMocks();
  useCanvasSelectionStore.getState().clear();
});

/**
 * The board as its view's own provider draws it, over the open task: a pick
 * there is that view's, which lets go of it as the board goes off show.
 */
function mountViewOver(chats: ReadonlyArray<ChatProjection>): {
  readonly events: CanvasFrameEvents;
  readonly bridge: SandboxBridgeHost;
  /** Draws the view's comment box too, as the canvas around its boards does. */
  readonly drawCommentBox: () => void;
} {
  const task = warmSendToTask(SCOPE.epicId, chats);
  const view: {
    events: CanvasFrameEvents | null;
    drawCommentBox: () => void;
  } = { events: null, drawCommentBox: () => undefined };
  function Board() {
    view.events = use(CanvasFrameEventsContext);
    const [hasBox, setHasBox] = useState(false);
    view.drawCommentBox = () => act(() => setHasBox(true));
    return (
      <>
        {view.events?.renderOverlay?.(BOARD_PATH, true)}
        {hasBox ? view.events?.renderCommentDraft?.(null) : null}
      </>
    );
  }
  render(
    <EpicSessionContext.Provider value={task}>
      <QueryClientProvider client={new QueryClient()}>
        <CanvasSelectionProvider {...SCOPE} draftOwner="canvas-tile-1">
          <Board />
        </CanvasSelectionProvider>
      </QueryClientProvider>
    </EpicSessionContext.Provider>,
  );
  const { events } = view;
  if (events === null) throw new Error("the view gave no events");
  const bridge = pageBridge();
  vi.spyOn(bridge, "clearTextSelection").mockResolvedValue(true);
  vi.spyOn(bridge, "setTextSelectionTarget").mockResolvedValue(true);
  act(() => {
    events.onFrame?.(BOARD_PATH, frameInPane());
    events.onBridge(BOARD_PATH, bridge);
    events.onServedSource?.(BOARD_PATH, SHA);
  });
  return { events, bridge, drawCommentBox: view.drawCommentBox };
}

/**
 * The same canvas in another pane: its provider, and its page of the board,
 * which it draws with its own shield where a case taps it.
 */
function mountAnotherView(draws: "nothing" | "its board"): {
  readonly events: CanvasFrameEvents;
  readonly bridge: SandboxBridgeHost;
  /** What this pane draws. */
  readonly pane: HTMLElement;
  /** The reader goes to another pane, and that view is no longer theirs. */
  readonly leavePane: () => void;
} {
  const view: { events: CanvasFrameEvents | null } = { events: null };
  function Stage(): ReactNode {
    view.events = use(CanvasFrameEventsContext);
    return draws === "nothing"
      ? null
      : view.events?.renderOverlay?.(BOARD_PATH, true);
  }
  // One client for both renders: a new one would itself end the view's pick.
  const client = new QueryClient();
  // The open task, which the action bar of a drawn board lists its bots from.
  const task = getOpenEpicRegistry().peek(SCOPE.epicId);
  const tree = (focused: boolean) => (
    <EpicSessionContext.Provider value={task}>
      <PaneSurfaceActivityContext value={{ visible: true, focused }}>
        <QueryClientProvider client={client}>
          <CanvasSelectionProvider {...SCOPE} draftOwner="canvas-tile-2">
            <Stage />
          </CanvasSelectionProvider>
        </QueryClientProvider>
      </PaneSurfaceActivityContext>
    </EpicSessionContext.Provider>
  );
  const { rerender, container } = render(tree(true));
  const { events } = view;
  if (events === null) throw new Error("the other view gave no events");
  const bridge = draws === "nothing" ? realBridge() : pageBridge();
  if (draws === "its board") {
    vi.spyOn(bridge, "clearTextSelection").mockResolvedValue(true);
    vi.spyOn(bridge, "selectTextRange").mockResolvedValue(true);
    vi.spyOn(bridge, "setTextSelectionTarget").mockResolvedValue(true);
  }
  act(() => {
    if (draws === "its board") events.onFrame?.(BOARD_PATH, frameInPane());
    events.onBridge(BOARD_PATH, bridge);
    events.onServedSource?.(BOARD_PATH, SHA);
  });
  return {
    events,
    bridge,
    pane: container,
    leavePane: () => rerender(tree(false)),
  };
}

/**
 * The board becomes ready there: its provider describes the selected element by
 * its id and selects it again, under the selector that this load of the page
 * gives it.
 */
async function boardGetsReadyInAnotherView(): Promise<void> {
  const { events, bridge } = mountAnotherView("nothing");
  vi.spyOn(bridge, "setTextSelectionTarget").mockResolvedValue(true);
  vi.spyOn(bridge, "describeElement").mockResolvedValue({
    ...RENDERED.element,
    selector: "#load-2 > p",
  });
  // The page's description of the element comes a turn after it is asked.
  await act(() => {
    events.onStatus(BOARD_PATH, "ready");
    return Promise.resolve();
  });
}

/**
 * A press on the board there, whose page has yet to say that it hit `element`:
 * `answer` lets it say so.
 */
function pressInAnotherView(element: CanvasElement): {
  readonly answer: () => Promise<void>;
  readonly leavePane: () => void;
} {
  const { events, bridge, leavePane } = mountAnotherView("nothing");
  const hit = Promise.withResolvers<CanvasElement | null>();
  vi.spyOn(bridge, "clearTextSelection").mockResolvedValue(true);
  vi.spyOn(bridge, "hitTest").mockReturnValue(hit.promise);
  act(() => events.onEditPointer(BOARD_PATH, { x: 5, y: 5 }));
  const answer = () =>
    act(async () => {
      hit.resolve(element);
      await hit.promise;
    });
  return { answer, leavePane };
}

/**
 * A tap on the board in another pane of the canvas, whose page has yet to say
 * that it hit `element`: `answer` lets it say so.
 */
function tapInAnotherView(element: CanvasElement): {
  readonly answer: () => Promise<void>;
  readonly leavePane: () => void;
} {
  const { bridge, pane, leavePane } = mountAnotherView("its board");
  const hit = Promise.withResolvers<CanvasElement | null>();
  vi.spyOn(bridge, "hitTest").mockReturnValue(hit.promise);
  pressBoard(pane);
  const answer = () =>
    act(async () => {
      hit.resolve(element);
      await hit.promise;
    });
  return { answer, leavePane };
}

/** The one page of the html artifact. */
const HTML_PAGE = "index.html";

/**
 * An html artifact in Comments, in another pane. Its page takes its own presses
 * and reports each as a pick, which it never gets an answer for here. The app
 * hears of a press only through the relay, as the frame takes the focus.
 */
function mountHtmlPane(): {
  readonly click: () => Promise<void>;
  /** Each press the app's own page has heard on the frame. */
  readonly heard: Mock<() => void>;
} {
  const view: { events: CanvasFrameEvents | null } = { events: null };
  function Page(): ReactNode {
    view.events = use(CanvasFrameEventsContext);
    return view.events?.renderOverlay?.(HTML_PAGE, true);
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CanvasSelectionProvider
        {...SCOPE}
        artifactId="page-1"
        artifactType="html"
        draftOwner="html-tile"
      >
        <Page />
      </CanvasSelectionProvider>
    </QueryClientProvider>,
  );
  const { events } = view;
  if (events === null) throw new Error("the html view gave no events");
  const frame = frameInPane();
  const bridge = pageBridge();
  vi.spyOn(bridge, "clearTextSelection").mockResolvedValue(true);
  vi.spyOn(bridge, "setTextSelectionTarget").mockResolvedValue(true);
  vi.spyOn(bridge, "hitTest").mockReturnValue(new Promise(() => undefined));
  const listeners = new Set<(activity: CanvasPageActivity) => void>();
  vi.spyOn(bridge, "onPageActivity").mockImplementation((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  act(() => {
    events.onCanvasView?.({
      ...canvasCommentView(true, () => undefined, [HTML_PAGE]),
      play: true,
      playedBoard: HTML_PAGE,
      outlinesSelection: false,
    });
    events.onFrame?.(HTML_PAGE, frame);
    events.onBridge(HTML_PAGE, bridge);
    events.onServedSource?.(HTML_PAGE, SHA);
  });
  onTestFinished(attachGuestFramePressRelay(() => frame, document));
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const heard = vi.fn<() => void>();
  frame.addEventListener("pointerdown", heard);
  const click = () =>
    act(() => {
      // As the browser does: the window blurs only as the focus moves in.
      if (document.activeElement !== frame) {
        frame.focus();
        window.dispatchEvent(new FocusEvent("blur"));
      }
      for (const listener of listeners) listener({ kind: "pick", x: 5, y: 6 });
      return Promise.resolve();
    });
  return { click, heard };
}

/** What can happen to the action bar while its element stays selected. */
const MEANWHILE: ReadonlyArray<{
  readonly meanwhile: string;
  readonly happens: () => void | Promise<void>;
}> = [
  {
    meanwhile:
      "the board goes off show and comes back under an element no view picked, as an attached comment's",
    happens: () => {
      act(() => registry.setView(viewOfPage("second")));
      act(() => registry.setView(viewOfPage("first")));
    },
  },
  {
    meanwhile: "a press lands outside the bar",
    happens: () => {
      fireEvent.pointerDown(document.body);
      fireEvent.pointerUp(document.body);
    },
  },
  {
    meanwhile:
      "another view's board gets ready and selects the element again by another selector",
    happens: boardGetsReadyInAnotherView,
  },
];

/**
 * jsdom runs no animations, and hands Radix a snapshot of the list's style, so
 * the list would leave the screen at the moment it closes. Report a CSS
 * animation on the closing list, which Radix then waits out until the
 * browser's `animationend`, as it does for the real exit.
 */
function holdListExitAnimation(): {
  readonly finish: (list: HTMLElement) => void;
} {
  const name = "list-exit";
  const styleOf = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    const style = styleOf(element, pseudo);
    // Read when Radix asks, not when it took the style: it holds the one
    // object from the list's mount through its close.
    const closing = (): boolean =>
      element.getAttribute("data-slot") === "dropdown-menu-content" &&
      element.getAttribute("data-state") === "closed";
    return new Proxy(style, {
      get: (target, property): unknown => {
        if (property === "animationName" && closing()) return name;
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  });
  return {
    finish: (list) => {
      const ended = new Event("animationend", { bubbles: true });
      Object.defineProperty(ended, "animationName", { value: name });
      act(() => {
        list.dispatchEvent(ended);
      });
    },
  };
}

/** What takes the reader's presses over the board drawn in `pane`. */
function shield(pane: ParentNode): HTMLElement {
  const overlay = pane.querySelector("[data-canvas-selection-overlay]");
  const element = overlay?.firstElementChild;
  if (!(element instanceof HTMLElement)) throw new Error("no shield");
  return element;
}

const ON_BOARD = { button: 0, isPrimary: true, clientX: 50, clientY: 110 };

/** A press on the board, down and up. Only then does the app ask its page. */
function pressBoard(pane: ParentNode): void {
  fireEvent.pointerDown(shield(pane), ON_BOARD);
  fireEvent.pointerUp(shield(pane), ON_BOARD);
}

/** The first pane's action bar: another pane of the canvas draws its own. */
function firstBar(): HTMLElement {
  const bar = document.querySelector("[data-canvas-selection-action]");
  if (!(bar instanceof HTMLElement)) throw new Error("no action bar");
  return bar;
}

const LITERAL = quotedSelection("Hello big world", 6, 9, {
  tid: "t",
  tagName: "p",
  marker: 0,
});
/**
 * An element with a Traycer id that the board's script renders: no marker in the
 * file, and a selector that can differ from one load of the page to the next. No
 * words of it are selected, as a view selects it again without any.
 */
const RENDERED: CanvasSelection = {
  ...LITERAL,
  element: {
    ...LITERAL.element,
    marker: null,
    generated: true,
    selector: "#load-1 > p",
  },
  textRange: null,
};
const GENERATED = quotedSelection("Hello big world", 6, 9, {
  generated: true,
  marker: null,
  tid: null,
  tagName: "b",
});

describe("a selected range's action bar", () => {
  const formatting = (): HTMLElement | null =>
    screen.queryByRole("toolbar", { name: "Text formatting" });
  const chatOne = (): HTMLElement | null =>
    screen.queryByRole("menuitem", { name: "Chat one" });

  it("offers Send to for a range of source text, with no formatting controls", async () => {
    mountOverlay();
    select(LITERAL);
    expect(await screen.findByRole("button", SEND_TO_CHAT_ONE)).toBeDefined();
    expect(formatting()).toBeNull();
    expect(screen.queryByRole("button", { name: "Bold" })).toBeNull();
  });

  it("offers Send to, and no formatting, for a range the page generated", async () => {
    mountOverlay();
    select(GENERATED);
    expect(await screen.findByRole("button", SEND_TO_CHAT_ONE)).toBeDefined();
    expect(formatting()).toBeNull();
  });

  it("sits in the pane around the frame", async () => {
    mountOverlay();
    select(LITERAL);
    const button = await screen.findByRole("button", SEND_TO_CHAT_ONE);
    expect(stage?.contains(button)).toBe(true);
  });

  it("lists the bots only in the list the arrow opens", async () => {
    mountOverlay();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    expect(chatOne()).toBeNull();

    await userEvent.click(screen.getByRole("button", CHOOSE_WHO));
    expect(chatOne()).not.toBeNull();

    await userEvent.click(screen.getByRole("button", CHOOSE_WHO));
    await waitFor(() => {
      expect(chatOne()).toBeNull();
    });
  });

  it("attaches nothing until a recipient is chosen", async () => {
    mountOverlay();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);

    await userEvent.click(screen.getByRole("button", CHOOSE_WHO));
    expect(
      await screen.findByRole("menuitem", { name: "Chat one" }),
    ).toBeDefined();

    expect(outside.attach).not.toHaveBeenCalled();
  });

  it("steps aside while a comment draft box is open for the selection, and returns when it closes", async () => {
    // The box carries Send to itself, so the bar beside it would show the
    // same action twice. The bar is painted invisible rather than unmounted:
    // its send remembers which chat it attached to, and the selection outlives
    // the box, so the bar comes back as it was.
    const bar = (): Element | null =>
      document.querySelector("[data-canvas-selection-action]");
    mountOverlay();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    expect(bar()?.classList.contains("invisible")).toBe(false);

    act(() => {
      useAnchoredDraftStore.getState().setDraft(SCOPE.epicId, {
        draftId: "draft-1",
        tileId: "canvas-tile-1",
        artifactId: SCOPE.artifactId,
        artifactType: "canvas",
        anchor: {
          kind: "element",
          artboard: BOARD_PATH,
          elementId: "t",
          label: "p",
        },
        quotedText: "",
        rect: { x: 40, y: 100, width: 200, height: 24 },
        selection: LITERAL,
        retargeted: false,
      });
    });
    expect(bar()?.classList.contains("invisible")).toBe(true);

    act(() => {
      useAnchoredDraftStore.getState().clearDraft(SCOPE.epicId, "draft-1");
    });
    expect(bar()?.classList.contains("invisible")).toBe(false);
    expect(screen.getByRole("button", SEND_TO_CHAT_ONE)).toBeDefined();
  });
});

describe("what the action bar says became of Comment", () => {
  const message = (): HTMLElement | null =>
    screen.queryByText("The page changed. Select the element again.");
  const comment = { name: "Comment" };

  /** The bar over a selected element, saying that Comment on it failed. */
  async function failToComment(): Promise<void> {
    comments.enabled = true;
    const bridge = mountOverlay();
    // What Comment asks a page first about what its script rendered.
    vi.spyOn(bridge, "literalAncestor").mockRejectedValueOnce(
      new Error("the page is gone"),
    );
    select(RENDERED);
    await userEvent.click(await screen.findByRole("button", comment));
    await waitFor(() => {
      expect(message()).not.toBeNull();
    });
  }

  it.each([
    // As Shift+Enter picks, with no press.
    {
      picked: "another element of the board",
      press: () => undefined,
      next: quotedSelection("Hello big world", 0, 5, {
        tid: "u",
        tagName: "p",
        marker: 1,
      }),
    },
    // What the message asks for.
    {
      picked: "the same element again",
      press: () => pressBoard(document),
      next: RENDERED,
    },
  ])("says it no longer once $picked is picked", async ({ press, next }) => {
    await failToComment();

    press();
    act(() => useCanvasSelectionStore.getState().pick(next));

    expect(screen.getByRole("button", comment)).toBeDefined();
    expect(message()).toBeNull();
  });

  it.each(MEANWHILE)(
    "still says it when, meanwhile, $meanwhile",
    async ({ happens }) => {
      await failToComment();

      await happens();

      expect(message()).not.toBeNull();
    },
  );
});

describe("a change that only the registry tells", () => {
  const sendTo = (): HTMLElement | null =>
    screen.queryByRole("button", SEND_TO_CHAT_ONE);

  it("takes the action bar away while comment mode is on", async () => {
    mountOverlay();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    const setCommenting = (commenting: boolean): void =>
      act(() =>
        registry.setView({
          tool: commenting ? "comment" : "select",
          play: false,
          playedBoard: null,
          commenting,
          setCommenting: () => undefined,
          outlinesSelection: true,
          order: [BOARD_PATH],
          drawn: { pages: [""], boards: [] },
          sourceForBoard: () => null,
          revealBoard: () => true,
          notePages: new Map(),
          placedBoards: new Map(),
          placedOn: () => ({ notes: new Map(), boards: new Map() }),
          revealCanvasPin: () => true,
          page: null,
          clearNodeSelection: () => undefined,
        }),
      );

    setCommenting(true);
    expect(sendTo()).toBeNull();

    setCommenting(false);
    expect(sendTo()).not.toBeNull();
  });

  it("takes the action bar away while the board's text is retyped", async () => {
    const bridge = mountOverlay();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);

    act(() =>
      registry.update(BOARD_PATH, {
        retype: {
          id: "retype-1",
          generation: useCanvasSelectionStore.getState().generation,
          sha256: SHA,
          bridge,
          element: LITERAL.element,
        },
      }),
    );
    expect(sendTo()).toBeNull();

    act(() => registry.update(BOARD_PATH, { retype: null }));
    expect(sendTo()).not.toBeNull();
  });

  it("outlines the selection once the board's frame is there", () => {
    registry = new CanvasFrameRegistry();
    select(LITERAL);
    // On its own: under the editing overlay, that one's draws would hide it.
    render(
      <CanvasSelectionOverlay
        scope={SCOPE}
        boardPath={BOARD_PATH}
        registry={registry}
        hideAction
        pointerInPage={false}
        onPick={() => undefined}
        onRetire={() => undefined}
        onEscape={() => undefined}
        onSelectParent={null}
      />,
    );
    const outline = (): Element | null =>
      document.querySelector("[data-canvas-selection-outline]");
    expect(outline()).toBeNull();

    const frame = document.createElement("iframe");
    Object.defineProperty(frame, "clientWidth", { value: 640 });
    Object.defineProperty(frame, "clientHeight", { value: 360 });
    act(() => registry.update(BOARD_PATH, { frame }));
    expect(outline()).not.toBeNull();
  });
});

describe("attaching a selected range to a chat", () => {
  async function chooseChatOneFromList(): Promise<void> {
    await userEvent.click(screen.getByRole("button", CHOOSE_WHO));
    await userEvent.click(screen.getByRole("menuitem", { name: "Chat one" }));
  }
  // A successful attach ends in onSuccess, which reveals the chat and closes
  // the list; wait for that outcome, not for elapsed time.
  async function addToChat(): Promise<void> {
    await chooseChatOneFromList();
    await waitFor(() => {
      expect(outside.reveal).toHaveBeenCalledWith("chat-1");
      expect(screen.queryByRole("menuitem", { name: "Chat one" })).toBeNull();
    });
  }
  function attachedRecord(): CanvasAnnotationRecord {
    expect(outside.attach).toHaveBeenCalledOnce();
    return outside.attach.mock.calls[0][0].record;
  }
  /** As the app attaches: into the chat's draft, where a later send looks. */
  function attachIntoDrafts(): void {
    outside.attach.mockImplementation((input) => {
      useComposerDraftStore
        .getState()
        .addBrowserAnnotation(input.address, input.record);
      return Promise.resolve(input.record);
    });
  }
  function cardsIn(chatId: string) {
    const key = chatDraftKey(epic1Chat(chatId));
    return (
      useComposerDraftStore.getState().drafts[key]?.browserAnnotations ?? []
    );
  }
  async function chooseChatTwo(): Promise<void> {
    await userEvent.click(within(firstBar()).getByRole("button", CHOOSE_WHO));
    await userEvent.click(screen.getByRole("menuitem", { name: "Chat two" }));
    await waitFor(() => {
      expect(outside.reveal).toHaveBeenCalledWith("chat-2");
    });
  }
  /**
   * A press on this view's board, and then its page's answer. The press is left
   * outside `act`, so that the bar is drawn between down and up, as it is for a
   * reader.
   */
  async function pickOnThisBoard(): Promise<void> {
    pressBoard(document);
    await act(() => Promise.resolve());
  }
  function openDraftId(): string {
    const draft = useAnchoredDraftStore.getState().byEpicId[SCOPE.epicId];
    if (draft === undefined) throw new Error("no comment box is open");
    return draft.draftId;
  }
  /** Comment, pressed in the bar, and the box it opens. */
  async function commentFromBar(): Promise<string> {
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));
    return waitFor(openDraftId);
  }
  function cancelComment(draftId: string): void {
    act(() =>
      useAnchoredDraftStore.getState().clearDraft(SCOPE.epicId, draftId),
    );
  }

  it("attaches a record carrying the range, its quote and where it sits in the source", async () => {
    mountOverlay();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    await addToChat();

    expect(outside.attach.mock.calls[0][0]).toMatchObject({
      address: epic1Chat("chat-1"),
      crop: null,
    });
    const record = attachedRecord();
    expect(record).toMatchObject({
      kind: "browser-annotation",
      source: {
        kind: "canvas",
        artifactId: SCOPE.artifactId,
        artifactTitle: SCOPE.artifactTitle,
        boardPath: BOARD_PATH,
        canvasPage: null,
      },
      counts: { elements: 1, regions: 0, strokes: 0 },
    });
    expect(record.elements).toHaveLength(1);
    expect(record.elements[0]).toMatchObject({
      tagName: "p",
      tid: "t",
      textRange: { start: 6, end: 9, quote: "big" },
      sourceRange: { start: 0, end: HTML.length, line: 1 },
    });
  });

  it("reveals the chat it attached to and closes the list", async () => {
    mountOverlay();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    await addToChat();
    expect(outside.reveal).toHaveBeenCalledWith("chat-1");
    expect(screen.queryByRole("menuitem", { name: "Chat one" })).toBeNull();
  });

  it("still knows where it sent the card after a comment draft is opened, used and cancelled", async () => {
    // The attached card lives in the chat's composer draft; the bar remembers
    // it so a second send moves the card instead of adding another. Working in
    // the draft box (a press outside the bar) must not make the bar forget.
    attachIntoDrafts();
    mountOverlay();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    await addToChat();
    expect(outside.attach).toHaveBeenCalledOnce();

    act(() => {
      useAnchoredDraftStore.getState().setDraft(SCOPE.epicId, {
        draftId: "draft-1",
        tileId: "canvas-tile-1",
        artifactId: SCOPE.artifactId,
        artifactType: "canvas",
        anchor: {
          kind: "element",
          artboard: BOARD_PATH,
          elementId: "t",
          label: "p",
        },
        quotedText: "",
        rect: { x: 40, y: 100, width: 200, height: 24 },
        selection: LITERAL,
        retargeted: false,
      });
    });
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    act(() => {
      useAnchoredDraftStore.getState().clearDraft(SCOPE.epicId, "draft-1");
    });

    await chooseChatOneFromList();
    await waitFor(() => {
      expect(outside.reveal).toHaveBeenCalledTimes(2);
    });
    expect(outside.attach).toHaveBeenCalledOnce();
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat("chat-1"))]
        ?.browserAnnotations,
    ).toHaveLength(1);
  });

  it.each(MEANWHILE)(
    "moves the unsent card to the next chat chosen when, meanwhile, $meanwhile",
    async ({ happens }) => {
      attachIntoDrafts();
      mountOverlayOver([CHAT_ONE, CHAT_TWO]);
      select(RENDERED);
      await screen.findByRole("button", CHOOSE_WHO);
      await addToChat();

      await happens();

      await chooseChatTwo();
      expect(cardsIn("chat-1")).toHaveLength(0);
      expect(cardsIn("chat-2")).toHaveLength(1);
    },
  );

  it("leaves a card of the words sent before, and makes one of the words the page has there now", async () => {
    attachIntoDrafts();
    mountOverlayOver([CHAT_ONE, CHAT_TWO]);
    select(LITERAL);
    await screen.findByRole("button", CHOOSE_WHO);
    await addToChat();

    // A script has rewritten the text and selected there again. The page reports
    // once a frame, so no report of no words need come between.
    const { events } = mountAnotherView("nothing");
    act(() =>
      events.onTextSelection?.(BOARD_PATH, {
        element: LITERAL.element,
        start: 6,
        end: 9,
        quote: "dog",
        rects: [{ x: 0, y: 0, width: 20, height: 10 }],
      }),
    );
    await chooseChatTwo();

    const cardOf = (quote: string) => [
      { elements: [{ textRange: { quote } }] },
    ];
    expect(cardsIn("chat-1")).toMatchObject(cardOf("big"));
    expect(cardsIn("chat-2")).toMatchObject(cardOf("dog"));
  });

  // A pick is its view's, and that view lets go of it as its board goes off
  // show: the bar that knew where the card went goes with it.
  it("leaves the sent card in its chat and makes another for the next, once a picked element's board has gone off show and come back", async () => {
    attachIntoDrafts();
    const { events, bridge } = mountViewOver([CHAT_ONE, CHAT_TWO]);
    vi.spyOn(bridge, "hitTest").mockResolvedValue(LITERAL.element);
    const pick = () =>
      act(async () => {
        events.onEditPointer(BOARD_PATH, { x: 40, y: 100 });
        await Promise.resolve();
      });
    await pick();
    await screen.findByRole("button", CHOOSE_WHO);
    await addToChat();

    act(() => events.onCanvasView?.(viewOfPage("second")));
    act(() => events.onCanvasView?.(viewOfPage("first")));

    expect(useCanvasSelectionStore.getState().selection).toBeNull();
    expect(screen.queryByRole("button", CHOOSE_WHO)).toBeNull();

    await pick();
    await screen.findByRole("button", CHOOSE_WHO);
    await chooseChatTwo();

    expect(cardsIn("chat-1")).toHaveLength(1);
    expect(cardsIn("chat-2")).toHaveLength(1);
  });

  // The list is opened over the old selection, shown until the page answers, and
  // what is chosen in it would go out as the new one.
  it("closes Send to's list as the page answers a press on an element with no id at the source offset that spells the selected one's id", async () => {
    mountOverlay();
    select({
      ...RENDERED,
      element: { ...LITERAL.element, tid: "0", marker: 5 },
    });
    await screen.findByRole("button", CHOOSE_WHO);
    const { answer } = pressInAnotherView({
      ...LITERAL.element,
      tid: null,
      marker: 0,
    });
    await userEvent.click(screen.getByRole("button", CHOOSE_WHO));
    expect(screen.getByRole("menuitem", { name: "Chat one" })).toBeDefined();

    await answer();

    expect(screen.queryByRole("menuitem", { name: "Chat one" })).toBeNull();
    expect(screen.getByRole("button", CHOOSE_WHO)).toBeDefined();
  });

  it("makes one card when the page answers a pick of the same element while Send to is under way", async () => {
    const prepared = Promise.withResolvers<void>();
    outside.attach.mockImplementation(async (input) => {
      await prepared.promise;
      useComposerDraftStore
        .getState()
        .addBrowserAnnotation(input.address, input.record);
      return input.record;
    });
    mountOverlay();
    select(RENDERED);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    const { answer } = pressInAnotherView(RENDERED.element);
    await userEvent.click(screen.getByRole("button", SEND_TO_CHAT_ONE));

    await answer();
    // Pressed again, which does nothing while the first send is under way.
    await userEvent.click(screen.getByRole("button", SEND_TO_CHAT_ONE));
    await act(async () => {
      prepared.resolve();
      await prepared.promise;
    });

    await waitFor(() => {
      expect(outside.reveal).toHaveBeenCalledWith("chat-1");
    });
    expect(cardsIn("chat-1")).toHaveLength(1);
  });

  it("moves the unsent card once a pick made before it was sent is let go unanswered", async () => {
    attachIntoDrafts();
    mountOverlayOver([CHAT_ONE, CHAT_TWO]);
    // No view's, as an attached comment's chip selects, so it stays when a view
    // lets go of the pick it made.
    select(RENDERED);
    await screen.findByRole("button", CHOOSE_WHO);
    const { leavePane } = pressInAnotherView({
      ...RENDERED.element,
      tid: "u",
    });
    await addToChat();

    leavePane();
    expect(useCanvasSelectionStore.getState().pendingPick).toBeNull();
    await chooseChatTwo();

    expect(cardsIn("chat-1")).toHaveLength(0);
    expect(cardsIn("chat-2")).toHaveLength(1);
  });

  // A script can change what an element shows with nothing to tell it by: the
  // same id on the same revision. Picked again, in either pane, its card is to
  // be of that, and the one sent before stays.
  const showing = (textPreview: string): CanvasElement => ({
    ...RENDERED.element,
    textPreview,
  });
  it.each([
    {
      where: "on this board",
      pickAgain: async (bridge: SandboxBridgeHost) => {
        vi.spyOn(bridge, "hitTest").mockResolvedValue(showing("Ready"));
        await pickOnThisBoard();
      },
    },
    {
      where: "in the other pane",
      pickAgain: () => tapInAnotherView(showing("Ready")).answer(),
    },
  ])(
    "makes a card of what the element shows by then, as it is picked again $where",
    async ({ pickAgain }) => {
      attachIntoDrafts();
      outside.capture.current = {
        captureRegion: vi
          .fn<(rect: CanvasBox) => Promise<ArrayBuffer | null>>()
          .mockResolvedValueOnce(Uint8Array.of(1).buffer)
          .mockResolvedValueOnce(Uint8Array.of(2).buffer),
      };
      const { bridge } = mountViewOver([CHAT_ONE, CHAT_TWO]);
      vi.spyOn(bridge, "hitTest").mockResolvedValue(showing("Queued"));
      await pickOnThisBoard();
      await screen.findByRole("button", CHOOSE_WHO);
      await addToChat();

      await pickAgain(bridge);
      await chooseChatTwo();

      expect(cardsIn("chat-1")).toMatchObject([
        { elements: [{ textPreview: "Queued" }] },
      ]);
      expect(cardsIn("chat-2")).toMatchObject([
        { elements: [{ textPreview: "Ready" }] },
      ]);
      expect(outside.attach.mock.lastCall?.[0].crop).toEqual(Uint8Array.of(2));
    },
  );

  it("moves the card after a pick in the other pane that was let go while a comment box stood in for the bar", async () => {
    comments.enabled = true;
    attachIntoDrafts();
    mountViewOver([CHAT_ONE, CHAT_TWO]);
    // No view's, as an attached comment's chip selects, so it stays when a view
    // lets go of the pick it made.
    select({ ...LITERAL, textRange: null });
    await screen.findByRole("button", CHOOSE_WHO);
    await addToChat();
    const draftId = await commentFromBar();

    tapInAnotherView({ ...LITERAL.element, tid: "u" }).leavePane();
    cancelComment(draftId);
    await chooseChatTwo();

    expect(cardsIn("chat-1")).toHaveLength(0);
    expect(cardsIn("chat-2")).toHaveLength(1);
  });

  it("makes one card when a pick in the other pane is let go while a comment box stands in for the bar, with Send to under way", async () => {
    comments.enabled = true;
    const picture = Promise.withResolvers<void>();
    outside.attach.mockImplementation(async (input) => {
      await picture.promise;
      useComposerDraftStore
        .getState()
        .addBrowserAnnotation(input.address, input.record);
      return input.record;
    });
    mountViewOver([CHAT_ONE]);
    // No view's, as an attached comment's chip selects, so it stays when a view
    // lets go of the pick it made.
    select({ ...LITERAL, textRange: null });
    await userEvent.click(await screen.findByRole("button", SEND_TO_CHAT_ONE));
    const draftId = await commentFromBar();

    tapInAnotherView({ ...LITERAL.element, tid: "u" }).leavePane();
    cancelComment(draftId);
    await act(async () => {
      picture.resolve();
      await picture.promise;
    });
    await waitFor(() => {
      expect(outside.reveal).toHaveBeenCalledOnce();
    });
    await userEvent.click(
      within(firstBar()).getByRole("button", SEND_TO_CHAT_ONE),
    );

    await waitFor(() => {
      expect(outside.reveal).toHaveBeenCalledTimes(2);
    });
    expect(cardsIn("chat-1")).toHaveLength(1);
  });

  // An html page reports its pick itself, so no press on it is a tap: the app
  // hears one relayed down and up as the frame takes the focus, and nothing of
  // a press after that.
  it.each([
    { after: "a press", presses: 1 },
    { after: "a second press, which the app hears nothing of", presses: 2 },
  ])(
    "moves the card after $after in an html artifact's page, with the page yet to answer",
    async ({ presses }) => {
      comments.enabled = true;
      attachIntoDrafts();
      mountViewOver([CHAT_ONE, CHAT_TWO]);
      // No view's, as an attached comment's chip selects.
      select({ ...LITERAL, textRange: null });
      await screen.findByRole("button", CHOOSE_WHO);
      await addToChat();
      const html = mountHtmlPane();

      for (let press = 0; press < presses; press += 1) await html.click();
      expect(html.heard).toHaveBeenCalledOnce();
      expect(useCanvasSelectionStore.getState().pendingPick?.boardPath).toBe(
        HTML_PAGE,
      );
      await chooseChatTwo();

      expect(cardsIn("chat-1")).toHaveLength(0);
      expect(cardsIn("chat-2")).toHaveLength(1);
    },
  );

  it("makes a fresh card after a tap during which the page's answer opened a comment box", async () => {
    comments.enabled = true;
    attachIntoDrafts();
    const { bridge } = mountViewOver([CHAT_ONE, CHAT_TWO]);
    const described = Promise.withResolvers<CanvasElement | null>();
    vi.spyOn(bridge, "describeElement").mockReturnValue(described.promise);
    vi.spyOn(bridge, "selectTextRange").mockResolvedValue(true);
    vi.spyOn(bridge, "hitTest").mockResolvedValue(LITERAL.element);
    select({ ...LITERAL, textRange: null });
    await screen.findByRole("button", CHOOSE_WHO);
    await addToChat();
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));
    expect(useAnchoredDraftStore.getState().byEpicId).toEqual({});

    fireEvent.pointerDown(shield(document), ON_BOARD);
    await act(async () => {
      described.resolve(null);
      await described.promise;
    });
    // The box is open before the pointer comes up.
    const draftId = openDraftId();
    fireEvent.pointerUp(shield(document), ON_BOARD);
    await act(() => Promise.resolve());
    cancelComment(draftId);
    await chooseChatTwo();

    expect(cardsIn("chat-1")).toHaveLength(1);
    expect(cardsIn("chat-2")).toHaveLength(1);
  });

  it("makes a fresh card after a tap that closed an empty comment box", async () => {
    comments.enabled = true;
    attachIntoDrafts();
    const { bridge, drawCommentBox } = mountViewOver([CHAT_ONE, CHAT_TWO]);
    vi.spyOn(bridge, "selectTextRange").mockResolvedValue(true);
    vi.spyOn(bridge, "hitTest").mockResolvedValue(LITERAL.element);
    select({ ...LITERAL, textRange: null });
    await screen.findByRole("button", CHOOSE_WHO);
    await addToChat();
    await commentFromBar();
    drawCommentBox();
    await screen.findByRole("dialog", { name: "New comment" });

    await pickOnThisBoard();
    expect(screen.queryByRole("dialog", { name: "New comment" })).toBeNull();
    await chooseChatTwo();

    expect(cardsIn("chat-1")).toHaveLength(1);
    expect(cardsIn("chat-2")).toHaveLength(1);
  });

  // The window losing focus ends the press for this bar with the pointer still
  // down, so a comment box that closes after it must leave the bar as it was.
  it("moves the card after a tap in the other pane during which the window lost focus and the comment box closed", async () => {
    comments.enabled = true;
    attachIntoDrafts();
    mountViewOver([CHAT_ONE, CHAT_TWO]);
    // No view's, as an attached comment's chip selects.
    select({ ...LITERAL, textRange: null });
    await screen.findByRole("button", CHOOSE_WHO);
    await addToChat();
    const draftId = await commentFromBar();
    // Being saved, its box stands in for the bar until the computer answers.
    act(() =>
      useAnchoredDraftStore
        .getState()
        .updateDraft(SCOPE.epicId, draftId, { submitting: true }),
    );
    const { bridge, pane } = mountAnotherView("its board");
    vi.spyOn(bridge, "hitTest").mockReturnValue(new Promise(() => undefined));

    fireEvent.pointerDown(shield(pane), ON_BOARD);
    fireEvent.blur(window);
    // The save is answered, and its box goes.
    cancelComment(draftId);
    fireEvent.pointerUp(shield(pane), ON_BOARD);
    // The other board was tapped, and its page has yet to say what is there.
    expect(useCanvasSelectionStore.getState().pendingPick).not.toBeNull();
    await chooseChatTwo();

    expect(cardsIn("chat-1")).toHaveLength(0);
    expect(cardsIn("chat-2")).toHaveLength(1);
  });

  it("makes a fresh card after a press on the board that becomes a drag", async () => {
    attachIntoDrafts();
    mountViewOver([CHAT_ONE, CHAT_TWO]);
    select({ ...LITERAL, textRange: null });
    await screen.findByRole("button", CHOOSE_WHO);
    await addToChat();

    // Away from the selected element, where a drag is not one over its words.
    const from = { ...ON_BOARD, clientX: 400, clientY: 300 };
    const to = { ...from, clientX: 460 };
    fireEvent.pointerDown(shield(document), from);
    fireEvent.pointerMove(shield(document), to);
    fireEvent.pointerUp(shield(document), to);
    expect(useCanvasSelectionStore.getState().pendingPick).toBeNull();
    await chooseChatTwo();

    expect(cardsIn("chat-1")).toHaveLength(1);
    expect(cardsIn("chat-2")).toHaveLength(1);
  });

  it("screenshots the window only once the list is gone and the selection chrome is hidden", async () => {
    // What the window looked like at the instant it was photographed. The
    // crop is cut from the app window as composited, so a list still fading
    // out or the outline around the element would be in the picture.
    const seen = {
      menu: true,
      outline: true,
      actionBarVisible: true,
    };
    const png = new Uint8Array([137, 80, 78, 71]);
    outside.capture.current = {
      captureRegion: vi.fn(() => {
        seen.menu = screen.queryByRole("menu") !== null;
        seen.outline =
          document.querySelector("[data-canvas-selection-outline]") !== null;
        seen.actionBarVisible =
          document
            .querySelector("[data-canvas-selection-action]")
            ?.classList.contains("invisible") === false;
        return Promise.resolve(png.buffer.slice(0));
      }),
    };
    // The list keeps painting through its exit animation after the pick;
    // nothing may be photographed until the browser reports the animation over.
    const exitAnimation = holdListExitAnimation();
    mountOverlay();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    expect(
      document.querySelector("[data-canvas-selection-outline]"),
    ).not.toBeNull();
    await chooseChatOneFromList();
    const fading = await screen.findByRole("menu");
    expect(fading.getAttribute("data-state")).toBe("closed");
    expect(outside.capture.current.captureRegion).not.toHaveBeenCalled();

    exitAnimation.finish(fading);
    await waitFor(() => {
      expect(outside.reveal).toHaveBeenCalledWith("chat-1");
      expect(screen.queryByRole("menuitem", { name: "Chat one" })).toBeNull();
    });

    expect(outside.capture.current.captureRegion).toHaveBeenCalledOnce();
    expect(seen).toEqual({
      menu: false,
      outline: false,
      actionBarVisible: false,
    });
    expect(outside.attach.mock.calls[0][0].crop).toEqual(png);
    // The chrome is back once the picture is taken: the selection is still
    // the user's, and the action bar is where the next send starts.
    expect(
      document.querySelector("[data-canvas-selection-outline]"),
    ).not.toBeNull();
    expect(
      document
        .querySelector("[data-canvas-selection-action]")
        ?.classList.contains("invisible"),
    ).toBe(false);
  });

  it("photographs at once when the main part sends, as no list is on screen", async () => {
    const png = new Uint8Array([137, 80, 78, 71]);
    outside.capture.current = {
      captureRegion: vi.fn(() => Promise.resolve(png.buffer.slice(0))),
    };
    mountOverlay();
    select(LITERAL);
    await userEvent.click(await screen.findByRole("button", SEND_TO_CHAT_ONE));

    await waitFor(() => {
      expect(outside.reveal).toHaveBeenCalledWith("chat-1");
    });
    expect(
      outside.capture.current.captureRegion,
    ).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ edges: "inside" }),
    );
    expect(outside.attach.mock.calls[0][0]).toMatchObject({
      address: epic1Chat("chat-1"),
      crop: png,
    });
  });

  it("sends the card without a picture when the element leaves the pane before the photograph", async () => {
    const captureRegion = vi.fn(() => Promise.resolve(new ArrayBuffer(1)));
    outside.capture.current = { captureRegion };
    // The closing list holds the photograph back after the press.
    const exitAnimation = holdListExitAnimation();
    mountOverlay();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    await chooseChatOneFromList();
    const fading = await screen.findByRole("menu");

    const frame = stage?.querySelector("iframe");
    if (!frame) throw new Error("no board is mounted");
    frame.getBoundingClientRect = () => new DOMRect(-2000, 0, 640, 360);
    exitAnimation.finish(fading);

    await waitFor(() => {
      expect(outside.reveal).toHaveBeenCalledWith("chat-1");
    });
    expect(captureRegion).not.toHaveBeenCalled();
    expect(outside.attach.mock.calls[0][0]).toMatchObject({ crop: null });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(useCanvasSelectionStore.getState().capturing).toBe(false);
  });

  it("sends the card without a picture when the window holds no whole pixel of it", async () => {
    outside.capture.current = {
      captureRegion: vi.fn(() => Promise.resolve(new ArrayBuffer(0))),
    };
    mountOverlay();
    select(LITERAL);
    await userEvent.click(await screen.findByRole("button", SEND_TO_CHAT_ONE));

    await waitFor(() => {
      expect(outside.reveal).toHaveBeenCalledWith("chat-1");
    });
    expect(outside.attach.mock.calls[0][0]).toMatchObject({ crop: null });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says the picture could not be taken, and sends no card, when the capture fails", async () => {
    outside.capture.current = {
      captureRegion: vi.fn(() => Promise.resolve(null)),
    };
    mountOverlay();
    select(LITERAL);
    await userEvent.click(await screen.findByRole("button", SEND_TO_CHAT_ONE));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "The selected region could not be captured. Try again.",
    );
    expect(outside.attach).not.toHaveBeenCalled();
  });

  it("does not wait on animation frames the window will never paint while hidden", async () => {
    // A hidden window stops requestAnimationFrame entirely (background
    // throttling), so a capture that waited for a frame would hang with the
    // chrome hidden until the window came back.
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 0);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    outside.capture.current = {
      captureRegion: vi.fn(() => Promise.resolve(new Uint8Array([1]).buffer)),
    };
    mountOverlay();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    await addToChat();

    expect(outside.capture.current.captureRegion).toHaveBeenCalledOnce();
    expect(useCanvasSelectionStore.getState().capturing).toBe(false);
  });

  it("waits for the source of a range in source text rather than attaching a guess", async () => {
    outside.source.current = null;
    mountOverlay();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    await chooseChatOneFromList();

    // The refusal never reveals or closes the list; its completion is the alert.
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The artboard source is still loading. Try again.",
    );
    expect(outside.attach).not.toHaveBeenCalled();
  });

  it("attaches a generated range without a tid or a source position, and without the source", async () => {
    outside.source.current = null;
    mountOverlay();
    select(GENERATED);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    await addToChat();

    const record = attachedRecord();
    expect(record.elements[0]).toMatchObject({
      tagName: "b",
      tid: null,
      sourceRange: null,
      textRange: { start: 6, end: 9, quote: "big" },
    });
  });

  it("attaches the quote the page reported, not one rebuilt from the source", async () => {
    mountOverlay();
    // The page selected "BIG" (a script upper-cased it); the source says "big".
    select(
      quotedSelection("Hello BIG world", 6, 9, {
        tid: "t",
        tagName: "p",
        marker: 0,
      }),
    );
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    await addToChat();
    expect(attachedRecord().elements[0]).toMatchObject({
      textRange: { quote: "BIG" },
    });
  });
});

describe("the selection bar and its keyboard", () => {
  const SECTION = canvasElement({
    tid: "section",
    tagName: "section",
    selector: "section",
    marker: 3,
  });

  it("offers Send to with no Element actions menu beside it", async () => {
    mountOverlay();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    expect(
      screen.queryByRole("button", { name: "Element actions" }),
    ).toBeNull();
  });

  it("selects the literal ancestor on Shift+Enter, as a person's pick, and ignores a plain Enter", async () => {
    const bridge = mountOverlay();
    const literalAncestor = vi
      .spyOn(bridge, "literalAncestor")
      .mockResolvedValue(SECTION);
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    const picked = vi.fn();
    onTestFinished(subscribeToCanvasPicks(picked));

    fireEvent.keyDown(shield(document), { key: "Enter" });
    expect(literalAncestor).not.toHaveBeenCalled();

    fireEvent.keyDown(shield(document), { key: "Enter", shiftKey: true });
    await waitFor(() => {
      expect(useCanvasSelectionStore.getState().selection?.element.tid).toBe(
        "section",
      );
    });
    expect(literalAncestor).toHaveBeenCalledOnce();
    expect(picked).toHaveBeenCalledOnce();
    expect(useCanvasSelectionStore.getState().selection?.textRange).toBeNull();
  });

  it("clears the selection when the ancestor is the page body", async () => {
    const bridge = mountOverlay();
    vi.spyOn(bridge, "literalAncestor").mockResolvedValue(
      canvasElement({ tagName: "body", selector: "body", tid: null }),
    );
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);

    fireEvent.keyDown(shield(document), { key: "Enter", shiftKey: true });
    await waitFor(() => {
      expect(useCanvasSelectionStore.getState().selection).toBeNull();
    });
  });
});

describe("sending a selected range to a new bot", () => {
  const newBot = (): HTMLElement | null =>
    screen.queryByRole("menuitem", { name: "New bot" });

  async function openList(): Promise<void> {
    mountOverlay();
    select(LITERAL);
    await userEvent.click(await screen.findByRole("button", CHOOSE_WHO));
  }

  const SUPPORTED = { "epic.createChat": { major: 1, minor: 5 } };

  async function expectCardInNewConversation(): Promise<void> {
    await waitFor(() => {
      expect(useNewConversationModalOpenStore.getState().request).toEqual({
        epicId: SCOPE.epicId,
        tabId: SCOPE.viewTabId,
        placement: null,
        parentId: null,
        hostId: null,
      });
    });
    const cards = readNewConversationAnnotations(SCOPE.epicId);
    expect(cards).toHaveLength(1);
    expect(cards[0].elements[0]).toMatchObject({
      tid: "t",
      textRange: { quote: "big" },
    });
    expect(outside.attach).not.toHaveBeenCalled();
  }

  it("puts the card in the new-conversation draft and opens the modal once the host takes it", async () => {
    recordNegotiatedHostManifest(SCOPE.hostId, SUPPORTED);
    await openList();

    await userEvent.click(screen.getByRole("menuitem", { name: "New bot" }));

    await expectCardInNewConversation();
  });

  it("does the same from the main part when the task has no bot", async () => {
    recordNegotiatedHostManifest(SCOPE.hostId, SUPPORTED);
    mountOverlayOver([]);
    select(LITERAL);

    await userEvent.click(
      await screen.findByRole("button", { name: "New bot" }),
    );

    await expectCardInNewConversation();
  });

  it.each([
    ["a host below the minor", { major: 1, minor: 4 }],
    ["a host that has not negotiated", null],
  ])("offers no New bot for %s", async (_name, version) => {
    if (version !== null)
      recordNegotiatedHostManifest(SCOPE.hostId, {
        "epic.createChat": version,
      });
    await openList();

    expect(screen.getByRole("menuitem", { name: "Chat one" })).toBeDefined();
    expect(newBot()).toBeNull();
  });

  it("asks the person to create a bot when none can receive and the host cannot start one", async () => {
    mountOverlayOver([]);
    select(LITERAL);

    expect(
      await screen.findByText("Create a bot to attach this selection."),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "New bot" }).hasAttribute("disabled"),
    ).toBe(true);
  });
});
