import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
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
  type CanvasAnnotationCapture,
} from "../canvas-annotation-send";
import { drawPickedElement } from "../canvas-element-drawing";
import {
  canvasSelectionCaptureRect,
  canvasSelectionShowsWell,
} from "../canvas-selection-geometry";
import { useCanvasSelectionStore } from "../canvas-selection-store";
import {
  SCRIPT_MADE,
  disposeBridges,
  drawingOf,
  mountedTestBoard,
  realBridge,
  realBridgePosting,
  type MountedTestBoard,
} from "./canvas-edit-test-support";

const { idb, idbStringKey, idbKeyvalMock } = await vi.hoisted(
  async () => import("@/lib/composer/__tests__/fake-idb-keyval"),
);
vi.mock("idb-keyval", () => idbKeyvalMock);

/** What a test makes the picture's preparation wait for, and hears it begin. */
const preparation = vi.hoisted(() => ({
  held: Promise.resolve(),
  began: vi.fn(),
}));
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
      preparation.began();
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

// The picture of a sent element, from the press to the card. The geometry, the
// drawing and the photograph, the picture's preparation, its storing and the
// card run for real; the page's answers and the window's screenshot are what
// each test gives, and the image database is in memory.

const PHOTOGRAPH = pngBytesWithHeader(20, 20, 64);
const ADDRESS = epic1Chat("chat-1");

/** The window's screenshot: the desktop's bridge. */
const captureRegion = vi.fn<() => Promise<ArrayBuffer | null>>();

/** What the window is asked to photograph of the element, as it was picked. */
const PICKED_RECT = {
  x: 20,
  y: 80,
  width: 240,
  height: 64,
  edges: "inside",
} as const;

const board = (): MountedTestBoard => mountedTestBoard(realBridge());

/** At half size a photograph does not show the element well: its page draws it. */
function zoomedOut(mounted: MountedTestBoard): MountedTestBoard {
  mounted.frame.getBoundingClientRect = () => new DOMRect(0, 0, 320, 180);
  return mounted;
}

/** Nothing of the element is in the window. */
function pannedAway(mounted: MountedTestBoard): MountedTestBoard {
  mounted.frame.getBoundingClientRect = () => new DOMRect(-2000, 0, 640, 360);
  return mounted;
}

/** What a press on Send to holds over this board, as the comment box builds it. */
function press(mounted: MountedTestBoard): CanvasAnnotationCapture {
  const { box } = SCRIPT_MADE.element;
  return {
    captureRect: () => canvasSelectionCaptureRect(mounted.frame, box),
    drawing: {
      showsWell: () => canvasSelectionShowsWell(mounted.frame, box),
      draw: () => drawPickedElement(() => mounted, SCRIPT_MADE),
    },
    awaitPickerClosed: () => Promise.resolve(),
  };
}

/** As on a phone: there is no window to photograph. */
function withoutWindow(): void {
  vi.stubGlobal("runnerHost", undefined);
}

function send(capture: CanvasAnnotationCapture): Promise<unknown> {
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
      SCRIPT_MADE,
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
  preparation.began.mockReset();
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

describe("a send with a window to photograph", () => {
  it("asks its page nothing where the element shows well", async () => {
    const posted: Mock<(message: unknown) => void> = vi.fn();
    const bridge = realBridgePosting(posted);
    bridge.receive({
      jsonrpc: "2.0",
      method: "traycer/notifications/document-ready",
      params: { nonce: "n", height: 360 },
    });
    // What the app says to every page as it proves itself is not of a send.
    posted.mockReset();
    const mounted = mountedTestBoard(bridge);
    // A drawing asked for would be posted too.
    mounted.draw.mockRestore();

    await send(press(mounted));

    expect(posted).not.toHaveBeenCalled();
    expect(captureRegion).toHaveBeenCalledExactlyOnceWith(PICKED_RECT);
  });

  it("asks for the picker's close as it is pressed, while the drawing is still pending", () => {
    const mounted = zoomedOut(board());
    mounted.draw.mockReturnValue(new Promise<string>(() => undefined));
    const awaitPickerClosed = vi.fn(() => Promise.resolve());

    void send({ ...press(mounted), awaitPickerClosed });

    // In the turn of the press: nothing has been waited for.
    expect(awaitPickerClosed).toHaveBeenCalledOnce();
    expect(mounted.draw).toHaveBeenCalledOnce();
  });

  it("has its page's drawing for the card, and no photograph, once the picker has closed", async () => {
    vi.useFakeTimers();
    const mounted = zoomedOut(board());
    const drawing = pngBytesWithHeader(18, 10, 64);
    mounted.draw.mockResolvedValue(drawingOf(drawing));
    const closed = Promise.withResolvers<void>();
    const sending = send({
      ...press(mounted),
      awaitPickerClosed: () => closed.promise,
    });

    // Long enough for a send that did not wait to be making its card.
    await vi.advanceTimersByTimeAsync(400);
    expect(preparation.began).not.toHaveBeenCalled();
    closed.resolve();
    await sending;

    expect([...idb.images().values()]).toEqual([drawing]);
    expect(sentPictures()).toEqual([...idb.images().keys()]);
    expect(captureRegion).not.toHaveBeenCalled();
  });

  it("does not ask for the picker where nothing of the element is on screen, and has the drawing", async () => {
    const mounted = pannedAway(board());
    const drawing = pngBytesWithHeader(19, 10, 64);
    mounted.draw.mockResolvedValue(drawingOf(drawing));
    const awaitPickerClosed = vi.fn(() => Promise.resolve());

    await send({ ...press(mounted), awaitPickerClosed });

    expect(awaitPickerClosed).not.toHaveBeenCalled();
    expect([...idb.images().values()]).toEqual([drawing]);
    expect(captureRegion).not.toHaveBeenCalled();
  });

  it("is photographed half a second on, where a drawing is still being decoded", async () => {
    vi.useFakeTimers();
    const mounted = zoomedOut(board());
    mounted.draw.mockResolvedValue(drawingOf(pngBytesWithHeader(16, 10, 64)));
    vi.spyOn(globalThis, "createImageBitmap").mockReturnValueOnce(never());
    const sending = send(press(mounted));

    await vi.advanceTimersByTimeAsync(499);
    expect(captureRegion).not.toHaveBeenCalled();
    // The half second's last millisecond, and the two frames.
    await vi.advanceTimersByTimeAsync(41);
    expect(captureRegion).toHaveBeenCalledOnce();
    await sending;

    expect([...idb.images().values()]).toEqual([PHOTOGRAPH]);
    expect(sentPictures()).toEqual([...idb.images().keys()]);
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
    const sending = send(press(mounted)).then(done);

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

      await expect(send(press(mounted))).rejects.toThrow(message);
      expect(sentPictures()).toBeUndefined();
    },
  );
});

describe("where no window can be photographed", () => {
  /**
   * A board whose page draws a picture `across` pixels wide. Each test draws
   * its own: a write still under way is joined by any write of the same bytes.
   */
  function drawingBoard(across: number): MountedTestBoard {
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
    void send(press(mounted)).then(done);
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
    void send(press(mounted)).then(done);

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
    void send(press(mounted)).then(done);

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

    await expect(send(press(mounted))).resolves.toMatchObject({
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
    const sending = send(press(mounted));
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
