import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import type { CanvasBox, CanvasElement } from "@/lib/sandbox/canvas-bridge";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { CanvasEditingOverlay } from "../canvas-editing-overlay";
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
  besideTheSend,
  disposeBridges,
  pendingSaves,
  canvasCommentView,
  canvasElement,
  drawingOf,
  quotedSelection,
  realBridge,
  registryServing,
} from "./canvas-edit-test-support";
import { pageView } from "../test-support/page-view";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { pngBytesWithHeader } from "@/lib/composer/__tests__/composer-image-preparation-fixtures";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import { warmSendToTask } from "@/components/task-bots/__tests__/send-to-task";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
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
vi.mock("@/components/task-bots/use-send-to-menu-closed", async () =>
  (await import("./canvas-edit-test-support")).sendToMenuClosedModule(),
);
vi.mock("@/components/ui/agent-spinning-dots", () => ({
  AgentSpinningDots: () => null,
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => false,
}));

interface AttachInput {
  readonly address: ChatDraftAddress;
  readonly record: CanvasAnnotationRecord;
  readonly crop: ImageBytes | null;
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

/** How wide the board's frame is in the window, which a test can change. */
let frameWidth = 640;

/**
 * A frame that measures as a browser measures one, at nothing once it is out of
 * the window. jsdom lays nothing out; the capture rect is the frame's box.
 */
function boardFrame(): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  Object.defineProperty(frame, "clientWidth", {
    get: () => (frame.isConnected ? frameWidth : 0),
  });
  Object.defineProperty(frame, "clientHeight", {
    get: () => (frame.isConnected ? 360 : 0),
  });
  frame.getBoundingClientRect = () =>
    frame.isConnected ? new DOMRect(0, 0, frameWidth, 360) : new DOMRect();
  return frame;
}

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

function mountOverlayOver(chats: ReadonlyArray<ChatProjection>) {
  const task = warmSendToTask(SCOPE.epicId, chats);
  const bridge = realBridge();
  const place = { x: 40, y: 100, width: 200, height: 24 };
  vi.spyOn(bridge, "elementBox").mockResolvedValue(place);
  vi.spyOn(bridge, "describeElement").mockResolvedValue(null);
  // An element with neither a tid nor a marker (one a script generated) is
  // found again by what is at its centre, so the page must answer that with
  // the element that is selected.
  vi.spyOn(bridge, "hitTest").mockImplementation(() =>
    Promise.resolve(
      useCanvasSelectionStore.getState().selection?.element ?? null,
    ),
  );
  registry = registryServing(bridge, SHA);
  registry.setView(pageView({}));
  // The overlay measures the frame it sits over, and the action bar portals
  // into the pane around it, so the frame must live in one.
  stage = document.createElement("div");
  stage.className = "react-flow";
  document.body.append(stage);
  const frame = boardFrame();
  stage.append(frame);
  registry.update(BOARD_PATH, {
    frame,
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
  frameWidth = 640;
  besideTheSend.onPickerClosed = () => undefined;
  // The desktop's bridge, where a test gives the window one.
  vi.stubGlobal("runnerHost", {
    platform: {
      get window() {
        return outside.capture.current;
      },
    },
  });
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
  vi.unstubAllGlobals();
  useCanvasSelectionStore.getState().clear();
});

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

const LITERAL = quotedSelection("Hello big world", 6, 9, {
  tid: "t",
  tagName: "p",
  marker: 0,
});
const GENERATED = quotedSelection("Hello big world", 6, 9, {
  node: "1",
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
  /** Puts each card in its chat's draft, where the app looks for one unsent. */
  function attachIntoDrafts(): void {
    outside.attach.mockImplementation((input) => {
      useComposerDraftStore
        .getState()
        .addBrowserAnnotation(input.address, input.record);
      return Promise.resolve(input.record);
    });
  }
  function attachedRecord(): CanvasAnnotationRecord {
    expect(outside.attach).toHaveBeenCalledOnce();
    return outside.attach.mock.calls[0][0].record;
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

  /** At half size a photograph does not show the element well: its page draws it. */
  function zoomOut(): void {
    const frame = stage?.querySelector("iframe");
    if (!frame) throw new Error("no board is mounted");
    frame.getBoundingClientRect = () => new DOMRect(0, 0, 320, 180);
  }

  it("sends the page's drawing once the list is gone, with no photograph and the selection left as it is", async () => {
    const captureRegion = vi.fn(() => Promise.resolve(new ArrayBuffer(1)));
    outside.capture.current = { captureRegion };
    const selectionHidden = vi.fn();
    onTestFinished(
      useCanvasSelectionStore.subscribe((state) => {
        if (state.capturing) selectionHidden();
      }),
    );
    const exitAnimation = holdListExitAnimation();
    const bridge = mountOverlay();
    const drawing = pngBytesWithHeader(10, 10, 64);
    const draw = vi
      .spyOn(bridge, "drawElement")
      .mockResolvedValue(drawingOf(drawing));
    // What shows through a page with no background of its own.
    const frame = stage?.querySelector("iframe");
    if (!stage || !frame) throw new Error("no board is mounted");
    stage.style.backgroundColor = "rgb(1, 2, 3)";
    frame.style.colorScheme = "dark";
    zoomOut();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    await chooseChatOneFromList();
    const fading = await screen.findByRole("menu");
    // Asked for while the list is still on screen.
    expect(draw).toHaveBeenCalledOnce();
    expect(outside.attach).not.toHaveBeenCalled();
    exitAnimation.finish(fading);
    await waitFor(() => {
      expect(outside.reveal).toHaveBeenCalledWith("chat-1");
    });

    expect(outside.attach.mock.calls[0][0].crop).toEqual(drawing);
    expect(draw).toHaveBeenCalledExactlyOnceWith(
      { node: "1", tagName: "p", inFile: { tid: "t" } },
      { backdrop: "rgb(1, 2, 3)", colorScheme: "dark" },
    );
    expect(captureRegion).not.toHaveBeenCalled();
    expect(selectionHidden).not.toHaveBeenCalled();
  });

  // The bar is only hidden meanwhile: it alone knows where the card went.
  it("still knows where it sent the card once the board has gone off show and come back", async () => {
    attachIntoDrafts();
    mountOverlay();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    await addToChat();

    act(() => registry.setView(viewOfPage("second")));
    act(() => registry.setView(viewOfPage("first")));
    await chooseChatOneFromList();

    await waitFor(() => {
      expect(outside.reveal).toHaveBeenCalledTimes(2);
    });
    expect(outside.attach).toHaveBeenCalledOnce();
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
    const png = pngBytesWithHeader(10, 10, 64);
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

  it("photographs the element when its page gives no drawing, at once from the main part", async () => {
    const png = pngBytesWithHeader(10, 10, 64);
    outside.capture.current = {
      captureRegion: vi.fn(() => Promise.resolve(png.buffer.slice(0))),
    };
    const bridge = mountOverlay();
    zoomOut();
    const draw = vi.spyOn(bridge, "drawElement").mockResolvedValue(null);
    select(LITERAL);
    await userEvent.click(await screen.findByRole("button", SEND_TO_CHAT_ONE));

    await waitFor(() => {
      expect(outside.reveal).toHaveBeenCalledWith("chat-1");
    });
    expect(draw).toHaveBeenCalledOnce();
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

  it("sends the card without a picture when there is no drawing and the window holds no whole pixel of it", async () => {
    const captureRegion = vi.fn(() => Promise.resolve(new ArrayBuffer(0)));
    outside.capture.current = { captureRegion };
    mountOverlay();
    zoomOut();
    select(LITERAL);
    await userEvent.click(await screen.findByRole("button", SEND_TO_CHAT_ONE));

    await waitFor(() => {
      expect(outside.reveal).toHaveBeenCalledWith("chat-1");
    });
    expect(captureRegion).toHaveBeenCalledOnce();
    expect(outside.attach.mock.calls[0][0]).toMatchObject({ crop: null });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(useCanvasSelectionStore.getState().capturing).toBe(false);
  });

  it.each([
    [
      "fails",
      () => Promise.resolve(null),
      "The selected region could not be captured. Try again.",
    ],
    ["rejects", () => Promise.reject(new Error("no capture")), "no capture"],
  ])(
    "says why, and sends no card, when there is no drawing and the photograph %s",
    async (_name, photograph, message) => {
      outside.capture.current = { captureRegion: vi.fn(photograph) };
      mountOverlay();
      zoomOut();
      select(LITERAL);
      await userEvent.click(
        await screen.findByRole("button", SEND_TO_CHAT_ONE),
      );

      expect((await screen.findByRole("alert")).textContent).toBe(message);
      expect(outside.attach).not.toHaveBeenCalled();
      expect(useCanvasSelectionStore.getState().capturing).toBe(false);
    },
  );

  it.each([
    ["out of view", () => new DOMRect(-2000, 0, 640, 360)],
    ["in view", () => new DOMRect(0, 0, 320, 180)],
  ])(
    "sends the card without a picture at once, asking its page nothing, of an element %s where no window can be photographed",
    async (_name, place) => {
      const bridge = mountOverlay();
      const draw = vi.spyOn(bridge, "drawElement");
      const frame = stage?.querySelector("iframe");
      if (!frame) throw new Error("no board is mounted");
      frame.getBoundingClientRect = place;
      const sent = Promise.withResolvers<void>();
      outside.attach.mockImplementation((input) => {
        sent.resolve();
        return Promise.resolve(input.record);
      });
      select(LITERAL);
      const send = await screen.findByRole("button", SEND_TO_CHAT_ONE);
      // No time passes: a send that waited for anything would not arrive.
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });

      fireEvent.click(send);
      await act(() => sent.promise);

      expect(draw).not.toHaveBeenCalled();
      expect(outside.attach.mock.calls[0][0]).toMatchObject({ crop: null });
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  /** A window that can be photographed, and a list that stays until told. */
  function holdSendAtTheList() {
    const png = pngBytesWithHeader(10, 10, 64);
    const captureRegion = vi.fn(() => Promise.resolve(png.buffer.slice(0)));
    outside.capture.current = { captureRegion };
    const exitAnimation = holdListExitAnimation();
    const bridge = mountOverlay();
    return {
      captureRegion,
      draw: vi.spyOn(bridge, "drawElement"),
      /** Sends, does `change` while the list is closing, and lets it close. */
      sendWith: async (change: () => void): Promise<void> => {
        select(LITERAL);
        await screen.findByRole("button", SEND_TO_CHAT_ONE);
        await chooseChatOneFromList();
        const fading = await screen.findByRole("menu");
        change();
        exitAnimation.finish(fading);
        await waitFor(() => {
          expect(outside.reveal).toHaveBeenCalledWith("chat-1");
        });
      },
    };
  }

  it("sends the page's drawing, and photographs nothing, when a new frame takes the board's place while the list closes", async () => {
    const held = holdSendAtTheList();
    const drawing = pngBytesWithHeader(11, 10, 64);
    held.draw.mockResolvedValue(drawingOf(drawing));

    await held.sendWith(() => {
      const next = boardFrame();
      stage?.querySelector("iframe")?.replaceWith(next);
      act(() => registry.update(BOARD_PATH, { frame: next }));
    });

    expect(held.captureRegion).not.toHaveBeenCalled();
    expect(held.draw).toHaveBeenCalledOnce();
    expect(outside.attach.mock.calls[0][0].crop).toEqual(drawing);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("crops the box as it was clipped at the press, and no wider, when the frame grows while the list closes", async () => {
    // The frame's edge cuts the element, which is 200 wide from 40.
    frameWidth = 180;
    const held = holdSendAtTheList();

    await held.sendWith(() => {
      frameWidth = 640;
    });

    expect(held.captureRegion).toHaveBeenCalledExactlyOnceWith({
      x: 20,
      y: 80,
      width: 180,
      height: 64,
      edges: "inside",
    });
  });

  it("measures the board before what else waited for the list's close can move it", async () => {
    // The frame ends where the element does: a wider one takes in more round it.
    frameWidth = 240;
    const captureRegion = vi.fn(() => Promise.resolve(new ArrayBuffer(0)));
    outside.capture.current = { captureRegion };
    const exitAnimation = holdListExitAnimation();
    mountOverlay();
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    // Asked for its own two frames once the send has asked for its.
    besideTheSend.onPickerClosed = () => {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          frameWidth = 640;
        }),
      );
    };
    await chooseChatOneFromList();
    const fading = await screen.findByRole("menu");
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });

    exitAnimation.finish(fading);
    await act(() => vi.advanceTimersByTimeAsync(100));

    expect(captureRegion).toHaveBeenCalledExactlyOnceWith({
      x: 20,
      y: 80,
      width: 220,
      height: 64,
      edges: "inside",
    });
    // The other waiter did widen it.
    expect(frameWidth).toBe(640);
  });

  it("does not wait on animation frames the window will never paint while hidden", async () => {
    // A hidden window stops requestAnimationFrame entirely (background
    // throttling), so a capture that waited for a frame would hang with the
    // chrome hidden until the window came back.
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 0);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const png = pngBytesWithHeader(10, 10, 64);
    outside.capture.current = {
      captureRegion: vi.fn(() => Promise.resolve(png.buffer.slice(0))),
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
  const shield = (): HTMLElement => {
    const overlay = document.querySelector("[data-canvas-selection-overlay]");
    const element = overlay?.firstElementChild;
    if (!(element instanceof HTMLElement)) throw new Error("no shield");
    return element;
  };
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

    fireEvent.keyDown(shield(), { key: "Enter" });
    expect(literalAncestor).not.toHaveBeenCalled();

    fireEvent.keyDown(shield(), { key: "Enter", shiftKey: true });
    await waitFor(() => {
      expect(useCanvasSelectionStore.getState().selection?.element.tid).toBe(
        "section",
      );
    });
    expect(literalAncestor).toHaveBeenCalledOnce();
    expect(picked).toHaveBeenCalledOnce();
    expect(useCanvasSelectionStore.getState().selection?.textRange).toBeNull();
  });

  it("selects nothing where Shift+Enter is answered after the board has gone off show", async () => {
    const bridge = mountOverlay();
    let answer: (element: CanvasElement) => void = () => undefined;
    vi.spyOn(bridge, "literalAncestor").mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);
    fireEvent.keyDown(shield(), { key: "Enter", shiftKey: true });
    // As with the canvas turned to another of its pages.
    act(() => registry.setView(viewOfPage("second")));

    await act(() => {
      answer(SECTION);
      return Promise.resolve();
    });

    expect(useCanvasSelectionStore.getState().selection?.element.tid).toBe(
      LITERAL.element.tid,
    );
  });

  it("clears the selection when the ancestor is the page body", async () => {
    const bridge = mountOverlay();
    vi.spyOn(bridge, "literalAncestor").mockResolvedValue(
      canvasElement({ tagName: "body", selector: "body", tid: null }),
    );
    select(LITERAL);
    await screen.findByRole("button", SEND_TO_CHAT_ONE);

    fireEvent.keyDown(shield(), { key: "Enter", shiftKey: true });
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
