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
import { toast } from "sonner";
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
  disposeBridges,
  pendingSaves,
  canvasCommentView,
  canvasElement,
  quotedSelection,
  realBridge,
  registryServing,
  LOSSES_OF_THE_RIGHT_TO_WRITE,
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
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => false,
}));

interface AttachInput {
  readonly address: ChatDraftAddress;
  readonly record: CanvasAnnotationRecord;
  readonly crop: Uint8Array | null;
}
interface Outside {
  readonly attach: Mock<
    (input: AttachInput) => Promise<CanvasAnnotationRecord | null>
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

const SEND_TO_CHAT_ONE = { name: /^Send to\s*Chat one$/ };
const CHOOSE_WHO = { name: "Choose who to send to" };

const CHAT_ONE: ChatProjection = chatProjection("chat-1", {
  chatKind: "bot",
  title: "Chat one",
  hostId: SCOPE.hostId,
});

/** The app's client for the mounted overlay. */
let queryClient = new QueryClient();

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
  registry = registryServing(bridge, SHA);
  // The overlay measures the frame it sits over, and the action bar portals
  // into the pane around it, so the frame must live in one.
  stage = document.createElement("div");
  stage.className = "react-flow";
  document.body.append(stage);
  const frame = document.createElement("iframe");
  stage.append(frame);
  Object.defineProperty(frame, "clientWidth", { value: 640 });
  Object.defineProperty(frame, "clientHeight", { value: 360 });
  // jsdom lays nothing out; the capture rect is the frame's box on screen.
  frame.getBoundingClientRect = () => new DOMRect(0, 0, 640, 360);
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
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <EpicSessionContext.Provider value={task}>
      <QueryClientProvider client={queryClient}>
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
        revisions={new LiveBoardRevisions(registry)}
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

describe("giving the attached element an id", () => {
  const WITHOUT_ID = quotedSelection("Hello big world", 6, 9, {
    tid: null,
    tagName: "p",
    marker: 0,
  });
  const ASKED = {
    selection: WITHOUT_ID,
    edit: { kind: "insert-tid-only" },
  };
  const CHAT_TWO = chatProjection("chat-2", {
    chatKind: "bot",
    title: "Chat two",
    hostId: SCOPE.hostId,
  });
  const variablesAsked = () => pendingSaves.map((save) => save.variables);

  /** The overlay with the element picked, for a person who may edit it. */
  function mountForEditor(chats: ReadonlyArray<ChatProjection>): void {
    mountOverlayOver(chats);
    const task = getOpenEpicRegistry().peek(SCOPE.epicId);
    if (task === null) throw new Error("the task is not open");
    act(() => task.store.setState({ permissionRole: "editor" }));
    select(WITHOUT_ID);
  }

  const attachEnded = () =>
    waitFor(() => {
      expect(queryClient.isMutating()).toBe(0);
    });

  async function sendToChatOne(): Promise<void> {
    await userEvent.click(await screen.findByRole("button", SEND_TO_CHAT_ONE));
  }

  async function sendToNewBot(): Promise<void> {
    recordNegotiatedHostManifest(SCOPE.hostId, {
      "epic.createChat": { major: 1, minor: 5 },
    });
    await userEvent.click(await screen.findByRole("button", CHOOSE_WHO));
    await userEvent.click(screen.getByRole("menuitem", { name: "New bot" }));
  }

  it("asks for it once the comment is in the chat's input", async () => {
    mountForEditor([CHAT_ONE]);

    await sendToChatOne();
    await attachEnded();

    expect(variablesAsked()).toEqual([ASKED]);
  });

  it("asks for it once the comment is in the new bot's draft", async () => {
    mountForEditor([CHAT_ONE]);

    await sendToNewBot();
    await attachEnded();

    expect(readNewConversationAnnotations(SCOPE.epicId)).toHaveLength(1);
    expect(variablesAsked()).toEqual([ASKED]);
  });

  it.each([
    {
      reason: "the account changed before the comment reached the chat",
      attach: () => Promise.resolve(null),
    },
    {
      reason: "the picture was refused",
      attach: () =>
        Promise.reject(new Error("The selected region could not be attached.")),
    },
  ])("asks for none when $reason", async ({ attach }) => {
    outside.attach.mockImplementation(attach);
    mountForEditor([CHAT_ONE]);

    await sendToChatOne();
    await attachEnded();

    expect(outside.attach).toHaveBeenCalledOnce();
    expect(variablesAsked()).toEqual([]);
  });

  it.each(LOSSES_OF_THE_RIGHT_TO_WRITE)(
    "asks for none when $loss while the comment is on its way",
    async ({ lose }) => {
      const toasts = [vi.spyOn(toast, "error"), vi.spyOn(toast, "warning")];
      mountForEditor([CHAT_ONE]);
      const task = getOpenEpicRegistry().peek(SCOPE.epicId);
      if (task === null) throw new Error("the task is not open");
      outside.attach.mockImplementation((input) => {
        lose(task);
        return Promise.resolve(input.record);
      });

      await sendToChatOne();
      await attachEnded();

      expect(outside.attach).toHaveBeenCalledOnce();
      expect(variablesAsked()).toEqual([]);
      for (const shown of toasts) expect(shown).not.toHaveBeenCalled();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("asks for none when the account changed before the comment reached the new bot's draft", async () => {
    const captureRegion = vi.fn(() => {
      useAuthStore.getState().setSignedOut();
      return Promise.resolve(new ArrayBuffer(1));
    });
    outside.capture.current = { captureRegion };
    mountForEditor([CHAT_ONE]);

    await sendToNewBot();
    await waitFor(() => {
      expect(captureRegion).toHaveBeenCalledOnce();
    });
    await attachEnded();

    expect(readNewConversationAnnotations(SCOPE.epicId)).toEqual([]);
    expect(variablesAsked()).toEqual([]);
  });

  it("still moves the same comment to another chat once the element has its id", async () => {
    outside.attach.mockImplementation((input) => {
      useComposerDraftStore
        .getState()
        .addBrowserAnnotation(input.address, input.record);
      return Promise.resolve(input.record);
    });
    mountForEditor([CHAT_ONE, CHAT_TWO]);
    await sendToChatOne();
    await attachEnded();
    const commentsIn = (chatId: string) =>
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))]
        ?.browserAnnotations ?? [];
    const attached = commentsIn("chat-1");
    expect(attached).toHaveLength(1);

    // What the edit hook does as the id reaches the file and the page.
    const store = useCanvasSelectionStore.getState();
    act(() => {
      store.updateTid(SCOPE.artifactId, BOARD_PATH, 0, "tid-given");
      const picked = useCanvasSelectionStore.getState().selection;
      if (picked === null) throw new Error("nothing is picked");
      registry.update(BOARD_PATH, { sha256: "sha-with-id" });
      store.replace(picked, { ...picked, servedSha256: "sha-with-id" });
    });
    await userEvent.click(screen.getByRole("button", CHOOSE_WHO));
    await userEvent.click(screen.getByRole("menuitem", { name: "Chat two" }));

    await waitFor(() => {
      expect(outside.reveal).toHaveBeenLastCalledWith("chat-2");
    });
    expect(commentsIn("chat-1")).toEqual([]);
    expect(commentsIn("chat-2")).toEqual(attached);
    expect(outside.attach).toHaveBeenCalledOnce();
  });
});
