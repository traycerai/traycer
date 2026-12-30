import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
  type MockInstance,
} from "vitest";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import {
  IMAGE_MAX,
  pngBytesOfSize,
  pngBytesWithHeader,
} from "@/lib/composer/__tests__/composer-image-preparation-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import type { ImagePreparationSession } from "@/lib/composer/composer-image-preparation";
import {
  canvasSelectionAnnotationRecord,
  captureAndAttachCanvasAnnotation,
  takeElementPicture,
  type CanvasPictureCapture,
} from "../canvas-annotation-send";
import { canvasElementPicture } from "../canvas-element-picture";
import { useCanvasSelectionStore } from "../canvas-selection-store";
import {
  disposeBridges,
  drawingOf,
  quotedSelection,
  realBridge,
  realBridgePosting,
} from "./canvas-edit-test-support";

const { idb, idbStringKey, idbKeyvalMock } = await vi.hoisted(
  async () => import("@/lib/composer/__tests__/fake-idb-keyval"),
);
vi.mock("idb-keyval", () => idbKeyvalMock);

/** What a test makes the picture's preparation wait for. */
const preparation = vi.hoisted(() => ({ held: Promise.resolve() }));
vi.mock("@/lib/composer/composer-image-preparation", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/lib/composer/composer-image-preparation")
    >();
  return {
    ...original,
    prepareComposerImageBytesOrRefuse: async (
      session: ImagePreparationSession,
      bytes: ImageBytes,
      fileName: string,
      mimeType: string,
    ) => {
      await preparation.held;
      return original.prepareComposerImageBytesOrRefuse(
        session,
        bytes,
        fileName,
        mimeType,
      );
    },
  };
});

// The picture of a sent element, from the press to the card. The drawing and
// the photograph, the picture's preparation, its storing and the card run for
// real; the page's answers and the window's screenshot are what each test
// gives, and the image database is in memory.

// A script made it: nothing in the file names it.
const SELECTION = quotedSelection("Hello", 0, 5, {
  node: "1",
  generated: true,
  marker: null,
  tid: null,
});
const PHOTOGRAPH = pngBytesWithHeader(20, 20, 64);
const ADDRESS = epic1Chat("chat-1");

/** The window's screenshot: the desktop's bridge. */
const captureRegion = vi.fn<() => Promise<ArrayBuffer | null>>();

interface Board {
  readonly frame: HTMLIFrameElement;
  readonly bridge: SandboxBridgeHost;
  /** The version of the file it shows: the one the element was picked in. */
  readonly sha256: string;
  readonly draw: MockInstance<SandboxBridgeHost["drawElement"]>;
}

/** A mounted board, whose page answers as the test says. */
function board(): Board {
  return boardOver(realBridge());
}

function boardOver(bridge: SandboxBridgeHost): Board {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  Object.defineProperty(frame, "clientWidth", { value: 640 });
  Object.defineProperty(frame, "clientHeight", { value: 360 });
  frame.getBoundingClientRect = () => new DOMRect(0, 0, 640, 360);
  return {
    frame,
    bridge,
    sha256: SELECTION.servedSha256,
    draw: vi.spyOn(bridge, "drawElement").mockResolvedValue(null),
  };
}

/** What the window is asked to photograph of the element, as it was picked. */
const PICKED_RECT = {
  x: 20,
  y: 80,
  width: 240,
  height: 64,
  edges: "inside",
} as const;

/** A question of where an element is, whichever way the app words it. */
function asksWhere(message: unknown): message is { readonly id: string } {
  return (
    typeof message === "object" &&
    message !== null &&
    "method" in message &&
    (message.method === "traycer/canvas/element-box" ||
      message.method === "traycer/canvas/picked-place")
  );
}

/**
 * A board whose page has proven itself and hears what the app posts. Asked
 * where the element is, it says `where()`; with `null` it is silent.
 */
function boardWithPage(
  where: (() => CanvasBox) | null,
): Board & { readonly posted: Mock<(message: unknown) => void> } {
  const posted = vi.fn<(message: unknown) => void>();
  const bridge = realBridgePosting(posted);
  bridge.receive({
    jsonrpc: "2.0",
    method: "traycer/notifications/document-ready",
    params: { nonce: "n", height: 360 },
  });
  // What the app says to every page as it proves itself is not asked at a send.
  posted.mockReset().mockImplementation((message) => {
    if (where === null || !asksWhere(message)) return;
    queueMicrotask(() =>
      bridge.receive({
        jsonrpc: "2.0",
        id: message.id,
        result: { nonce: "n", box: where(), drawn: true },
      }),
    );
  });
  return { ...boardOver(bridge), posted };
}

/** Puts the frame's board on a canvas, with a later board over `rect`. */
function beforeLaterBoard(frame: HTMLIFrameElement, rect: DOMRect): void {
  const canvas = document.createElement("div");
  const [own, later] = [0, 1].map((order) => {
    const node = document.createElement("div");
    node.className = "react-flow__node-board";
    node.style.zIndex = String(order);
    canvas.append(node);
    return node;
  });
  later.getBoundingClientRect = () => rect;
  own.append(frame);
  document.body.append(canvas);
}

/** At half size a photograph does not show the element well: its page draws it. */
function zoomedOut(mounted: Board): Board {
  mounted.frame.getBoundingClientRect = () => new DOMRect(0, 0, 320, 180);
  return mounted;
}

/** What a press on Send to holds, over the board mounted then. */
function press(mounted: () => Board): CanvasPictureCapture {
  return {
    ...canvasElementPicture(mounted, SELECTION),
    awaitPickerClosed: () => Promise.resolve(),
  };
}

/** As on a phone: there is no window to photograph. */
function withoutWindow(): void {
  vi.stubGlobal("runnerHost", undefined);
}

function send(capture: CanvasPictureCapture): Promise<unknown> {
  return captureAndAttachCanvasAnnotation({
    ...capture,
    address: ADDRESS,
    record: canvasSelectionAnnotationRecord(
      {
        epicId: ADDRESS.epicId,
        artifactId: "canvas-1",
        artifactTitle: "Wiring",
        artifactType: "canvas",
        hostId: "host-1",
        viewTabId: "tab-1",
      },
      SELECTION,
      { source: undefined, authority: null },
      "",
    ),
  });
}

/** The pictures of the cards in the chat's message box: `null` for none. */
function sentPictures(): readonly (string | null)[] | undefined {
  return useComposerDraftStore
    .getState()
    .drafts[chatDraftKey(ADDRESS)]?.browserAnnotations.map(
      (card) => card.imageHash,
    );
}

const never = (): Promise<never> => new Promise<never>(() => undefined);

/** The ways another page takes the place of the pressed element's. */
const REPLACEMENTS = [
  "another frame and bridge",
  "a new document in the same frame",
  "a page asked for in the same frame",
] as const;

interface Pane {
  readonly first: Board;
  readonly second: Board;
  readonly mounted: () => Board;
  readonly replaceBy: (replacement: (typeof REPLACEMENTS)[number]) => void;
}

/** A pane that shows the first board until a test has its page replaced. */
function pane(): Pane {
  const first = board();
  const second = board();
  let mounted = first;
  return {
    first,
    second,
    mounted: () => mounted,
    replaceBy: (replacement) => {
      switch (replacement) {
        case "another frame and bridge":
          mounted = second;
          break;
        case "a new document in the same frame":
          vi.spyOn(first.bridge, "servedDocumentGeneration").mockReturnValue(7);
          break;
        case "a page asked for in the same frame":
          vi.spyOn(first.bridge, "isBeingReplaced").mockReturnValue(true);
          break;
      }
    },
  };
}

/** Has the next durable write do as `write` says; resolves once it is asked for. */
function nextDurableWrite(
  write: (key: IDBValidKey, value: unknown, store: unknown) => Promise<void>,
): Promise<void> {
  const asked = Promise.withResolvers<void>();
  idbKeyvalMock.set.mockImplementationOnce((key, value, store) => {
    asked.resolve();
    return write(key, value, store);
  });
  return asked.promise;
}

beforeEach(() => {
  idb.clear();
  idbKeyvalMock.set.mockReset();
  preparation.held = Promise.resolve();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer", userName: "Viewer", email: "viewer@example.test" },
      { userId: "viewer", username: "viewer" },
      [],
    );
  useComposerDraftStore.setState({ drafts: {} });
  useCanvasSelectionStore.getState().setCapturing(false);
  captureRegion
    .mockReset()
    .mockImplementation(() => Promise.resolve(PHOTOGRAPH.buffer.slice(0)));
  vi.stubGlobal("runnerHost", { platform: { window: { captureRegion } } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  disposeBridges();
  document.body.replaceChildren();
});

describe("a drawing its page gives", () => {
  it("is the card's picture, up to 2,000 pixels across, with no photograph", async () => {
    const mounted = zoomedOut(board());
    const drawing = pngBytesWithHeader(2000, 1500, 64);
    mounted.draw.mockResolvedValue(drawingOf(drawing));

    await expect(
      takeElementPicture(
        press(() => mounted),
        null,
      ),
    ).resolves.toEqual(drawing);
    expect(captureRegion).not.toHaveBeenCalled();
  });

  /** A header as a PNG has it, under another signature. */
  const notPng = pngBytesWithHeader(10, 10, 64);
  notPng[1] = 0x00;

  it.each([
    ["says it is a PNG and is none", notPng, 0],
    ["says it is 2,001 pixels across", pngBytesWithHeader(2001, 10, 64), 0],
    ["cannot be decoded", pngBytesWithHeader(10, 10, 64), 1],
  ])(
    "gives way to a photograph when it %s",
    async (_name, drawing, decodes) => {
      const mounted = zoomedOut(board());
      mounted.draw.mockResolvedValue(drawingOf(drawing));
      const decode = vi.spyOn(globalThis, "createImageBitmap");
      if (decodes > 0) decode.mockRejectedValue(new Error("undecodable"));

      await expect(
        takeElementPicture(
          press(() => mounted),
          null,
        ),
      ).resolves.toEqual(PHOTOGRAPH);
      // A small file can say that it is a huge one: its header is read first.
      expect(decode).toHaveBeenCalledTimes(decodes);
    },
  );
});

describe("the photograph", () => {
  it("asks its page nothing where the element shows well", async () => {
    const mounted = boardWithPage(() => SELECTION.element.box);
    // A drawing asked for would be posted too.
    mounted.draw.mockRestore();

    await send(press(() => mounted));

    expect(mounted.posted).not.toHaveBeenCalled();
    expect(captureRegion).toHaveBeenCalledExactlyOnceWith(PICKED_RECT);
  });

  it("is of the box of the pick, with none of the board in front, though the element moves under it as the picker closes", async () => {
    vi.useFakeTimers();
    let place = SELECTION.element.box;
    const mounted = boardWithPage(() => place);
    beforeLaterBoard(mounted.frame, new DOMRect(400, 0, 640, 360));
    const closed = Promise.withResolvers<void>();
    const sending = send({
      ...press(() => mounted),
      awaitPickerClosed: () => closed.promise,
    });
    await vi.advanceTimersByTimeAsync(0);

    place = { ...place, x: 300 };
    closed.resolve();
    // The two frames that the photograph waits for.
    await vi.advanceTimersByTimeAsync(40);
    await sending;

    expect(captureRegion).toHaveBeenCalledExactlyOnceWith(PICKED_RECT);
  });

  it("is the one of the press, with no drawing asked for, where the page is silent and the canvas moves soon after", async () => {
    vi.useFakeTimers();
    const mounted = boardWithPage(null);
    const sending = send(press(() => mounted));
    window.setTimeout(() => {
      mounted.frame.getBoundingClientRect = () => new DOMRect(200, 0, 640, 360);
    }, 97);

    await vi.advanceTimersByTimeAsync(200);
    await sending;

    expect(captureRegion).toHaveBeenCalledExactlyOnceWith(PICKED_RECT);
    expect(mounted.draw).not.toHaveBeenCalled();
  });

  it("is taken half a second on, where a drawing is still being decoded", async () => {
    vi.useFakeTimers();
    const mounted = boardWithPage(() => SELECTION.element.box);
    zoomedOut(mounted).draw.mockResolvedValue(
      drawingOf(pngBytesWithHeader(16, 10, 64)),
    );
    vi.spyOn(globalThis, "createImageBitmap").mockReturnValueOnce(never());
    const sending = send(press(() => mounted));

    await vi.advanceTimersByTimeAsync(499);
    expect(captureRegion).not.toHaveBeenCalled();
    // The half second's last millisecond, and the two frames.
    await vi.advanceTimersByTimeAsync(41);
    expect(captureRegion).toHaveBeenCalledOnce();
    await sending;

    expect([...idb.images().values()]).toEqual([PHOTOGRAPH]);
    expect(sentPictures()).toEqual([...idb.images().keys()]);
  });

  it("gives way to a drawing where nothing of the box of the pick is in the window", async () => {
    const mounted = board();
    // Panned out of the window.
    mounted.frame.getBoundingClientRect = () => new DOMRect(-2000, 0, 640, 360);
    const drawing = pngBytesWithHeader(10, 10, 64);
    mounted.draw.mockResolvedValue(drawingOf(drawing));

    await expect(
      takeElementPicture(
        press(() => mounted),
        null,
      ),
    ).resolves.toEqual(drawing);
    expect(captureRegion).not.toHaveBeenCalled();
  });

  it.each([
    ["its preparation", "preparation"],
    ["its write", "write"],
  ])("arrives though %s takes longer than a second", async (_name, slow) => {
    vi.useFakeTimers();
    const mounted = board();
    const released = Promise.withResolvers<void>();
    if (slow === "preparation") preparation.held = released.promise;
    else
      void nextDurableWrite(async (key, value, store) => {
        await released.promise;
        idb.dataFor(store).set(idbStringKey(key), value);
      });
    const done = vi.fn();
    const sending = send(press(() => mounted)).then(done);

    await vi.advanceTimersByTimeAsync(1_500);
    expect(done).not.toHaveBeenCalled();
    released.resolve();
    await sending;

    expect([...idb.images().values()]).toEqual([PHOTOGRAPH]);
    expect(sentPictures()).toEqual([...idb.images().keys()]);
  });

  it.each([
    {
      fails: "cannot be stored",
      message: "Full",
      arrange: () => {
        void nextDurableWrite(() =>
          Promise.reject(new DOMException("Full", "QuotaExceededError")),
        );
      },
    },
    {
      fails: "cannot be prepared",
      message: "The selected region could not be attached.",
      arrange: () => {
        // Too large to be kept as they are, and with no size in their header,
        // so preparation has to decode them.
        captureRegion.mockResolvedValue(pngBytesOfSize(IMAGE_MAX + 1).buffer);
        vi.spyOn(globalThis, "createImageBitmap").mockRejectedValue(
          new Error("undecodable"),
        );
      },
    },
  ])(
    "fails the send, with no card, where it $fails",
    async ({ arrange, message }) => {
      arrange();
      const mounted = board();

      await expect(send(press(() => mounted))).rejects.toThrow(message);
      expect(sentPictures()).toBeUndefined();
    },
  );
});

describe("a page replaced after its picture was asked for", () => {
  it("is not so while it stays: the card has the drawing", async () => {
    withoutWindow();
    const mounted = board();
    const drawing = pngBytesWithHeader(10, 10, 64);
    mounted.draw.mockResolvedValue(drawingOf(drawing));

    await send(press(() => mounted));

    expect([...idb.images().values()]).toEqual([drawing]);
    expect(sentPictures()).toEqual([...idb.images().keys()]);
  });

  it.each(REPLACEMENTS)(
    "drops a drawing that arrives after %s took the page's place",
    async (replacement) => {
      withoutWindow();
      const shown = pane();
      const drawing = Promise.withResolvers<string | null>();
      shown.first.draw.mockReturnValue(drawing.promise);
      const sending = send(press(shown.mounted));

      shown.replaceBy(replacement);
      drawing.resolve(drawingOf(pngBytesWithHeader(10, 10, 64)));
      await sending;

      expect(sentPictures()).toEqual([null]);
      expect(shown.second.draw).not.toHaveBeenCalled();
    },
  );

  it("photographs the window in place of a drawing that was still being decoded then", async () => {
    const shown = pane();
    zoomedOut(shown.first);
    shown.first.draw.mockResolvedValue(
      drawingOf(pngBytesWithHeader(10, 10, 64)),
    );
    const asked = Promise.withResolvers<void>();
    const decoded = Promise.withResolvers<ImageBitmap>();
    vi.spyOn(globalThis, "createImageBitmap").mockImplementationOnce(() => {
      asked.resolve();
      return decoded.promise;
    });
    const sending = send(press(shown.mounted));
    await asked.promise;

    shown.replaceBy("a new document in the same frame");
    decoded.resolve({ width: 10, height: 10, close: () => undefined });
    await sending;

    expect([...idb.images().values()]).toEqual([PHOTOGRAPH]);
  });
});

describe("where no window can be photographed", () => {
  /**
   * A board whose page draws a picture `across` pixels wide. Each test draws
   * its own: a write still under way is joined by any write of the same bytes.
   */
  function drawingBoard(across: number): Board {
    withoutWindow();
    const mounted = board();
    mounted.draw.mockResolvedValue(
      drawingOf(pngBytesWithHeader(across, 10, 64)),
    );
    return mounted;
  }

  it("does not hold the card past the second that began at the press", async () => {
    vi.useFakeTimers();
    const mounted = drawingBoard(11);
    mounted.draw.mockImplementation(
      () =>
        new Promise((resolve) => {
          window.setTimeout(
            () => resolve(drawingOf(pngBytesWithHeader(11, 10, 64))),
            400,
          );
        }),
    );
    const asked = nextDurableWrite(never);
    const done = vi.fn();
    void send(press(() => mounted)).then(done);
    await vi.advanceTimersByTimeAsync(400);
    await asked;

    // 999 ms from the press, of which the drawing took 400.
    await vi.advanceTimersByTimeAsync(599);
    expect(done).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledOnce();
    expect(sentPictures()).toEqual([null]);
  });

  it("places the card without a drawing still being decoded after its half second, and no other when it is", async () => {
    vi.useFakeTimers();
    const mounted = drawingBoard(15);
    const decoded = Promise.withResolvers<ImageBitmap>();
    vi.spyOn(globalThis, "createImageBitmap").mockReturnValueOnce(
      decoded.promise,
    );
    const done = vi.fn();
    void send(press(() => mounted)).then(done);

    await vi.advanceTimersByTimeAsync(499);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledOnce();
    expect(sentPictures()).toEqual([null]);

    decoded.resolve({ width: 15, height: 10, close: () => undefined });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sentPictures()).toEqual([null]);
    expect(idb.images().size).toBe(0);
  });

  it("leaves the card without the picture after a second whose preparation never ends", async () => {
    vi.useFakeTimers();
    const mounted = drawingBoard(14);
    preparation.held = never();
    const done = vi.fn();
    void send(press(() => mounted)).then(done);

    await vi.advanceTimersByTimeAsync(999);
    expect(done).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledOnce();
    expect(sentPictures()).toEqual([null]);
  });

  it("leaves the card without the picture, and the send goes on, when the disk is full", async () => {
    vi.useFakeTimers();
    const mounted = drawingBoard(12);
    const asked = nextDurableWrite(() =>
      Promise.reject(new DOMException("Full", "QuotaExceededError")),
    );

    await expect(send(press(() => mounted))).resolves.toMatchObject({
      imageHash: null,
      imageFileName: null,
    });

    await asked;
    expect(sentPictures()).toEqual([null]);
  });

  it("sweeps what was stored only after the card was placed without it", async () => {
    vi.useFakeTimers();
    const mounted = drawingBoard(13);
    const released = Promise.withResolvers<void>();
    const asked = nextDurableWrite(async (key, value, store) => {
      await released.promise;
      idb.dataFor(store).set(idbStringKey(key), value);
    });
    const sending = send(press(() => mounted));
    await asked;
    await vi.advanceTimersByTimeAsync(1_000);
    await sending;
    expect(sentPictures()).toEqual([null]);
    // Past any sweep the card's arrival asked for: the next is the write's.
    await vi.advanceTimersByTimeAsync(1_000);

    released.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(idb.images().size).toBe(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(idb.images().size).toBe(0);
  });
});
