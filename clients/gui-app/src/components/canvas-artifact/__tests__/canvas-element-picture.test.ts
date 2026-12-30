import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { pngBytesWithHeader } from "@/lib/composer/__tests__/composer-image-preparation-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  canvasSelectionAnnotationRecord,
  captureAndAttachCanvasAnnotation,
} from "../canvas-annotation-send";
import {
  canvasElementPicture,
  pictureDeadline,
  takeElementPicture,
  type CanvasAnnotationCapture,
} from "../canvas-element-picture";
import { useCanvasSelectionStore } from "../canvas-selection-store";
import {
  canvasElement,
  disposeBridges,
  drawingOf,
  quotedSelection,
  realBridge,
} from "./canvas-edit-test-support";

const { idb, idbStringKey, idbKeyvalMock } = await vi.hoisted(
  async () => import("@/lib/composer/__tests__/fake-idb-keyval"),
);
vi.mock("idb-keyval", () => idbKeyvalMock);

// The picture of a sent element, from the press to the card. The drawing and
// the photograph, the picture's preparation, its storing and the card run for
// real; the page's answers and the window's screenshot are what each test
// gives, and the image database is in memory.

const ELEMENT = canvasElement({});
const PHOTOGRAPH = pngBytesWithHeader(20, 20, 64);
const ADDRESS = epic1Chat("chat-1");

/** The window's screenshot: the desktop's bridge. */
const captureRegion = vi.fn<() => Promise<ArrayBuffer | null>>();

interface Board {
  readonly frame: HTMLIFrameElement;
  readonly bridge: SandboxBridgeHost;
  readonly draw: MockInstance<SandboxBridgeHost["drawElement"]>;
  readonly elementPlace: MockInstance<SandboxBridgeHost["elementPlace"]>;
}

/** A mounted board, whose page answers as the test says. */
function board(): Board {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  Object.defineProperty(frame, "clientWidth", { value: 640 });
  Object.defineProperty(frame, "clientHeight", { value: 360 });
  frame.getBoundingClientRect = () => new DOMRect(0, 0, 640, 360);
  const bridge = realBridge();
  return {
    frame,
    bridge,
    draw: vi.spyOn(bridge, "drawElement").mockResolvedValue(null),
    elementPlace: vi
      .spyOn(bridge, "elementPlace")
      .mockResolvedValue(ELEMENT.box),
  };
}

/** At half size a photograph does not show the element well: its page draws it. */
function zoomedOut(mounted: Board): Board {
  mounted.frame.getBoundingClientRect = () => new DOMRect(0, 0, 320, 180);
  return mounted;
}

/** What a press on Send to holds, over the board mounted then. */
function press(mounted: () => Board): CanvasAnnotationCapture {
  return {
    ...canvasElementPicture(mounted, ELEMENT),
    awaitPickerClosed: () => Promise.resolve(),
  };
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
      quotedSelection("Hello", 0, 5, {
        generated: true,
        marker: null,
        tid: null,
      }),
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

    const picture = await takeElementPicture(
      press(() => mounted),
      "element.png",
      pictureDeadline(),
    );

    expect(picture?.bytes).toEqual(drawing);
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

      const picture = await takeElementPicture(
        press(() => mounted),
        "element.png",
        pictureDeadline(),
      );

      expect(picture?.bytes).toEqual(PHOTOGRAPH);
      // A small file can say that it is a huge one: its header is read first.
      expect(decode).toHaveBeenCalledTimes(decodes);
    },
  );
});

describe("the photograph", () => {
  it("is of the element where its page has it now, not where it was at the press", async () => {
    const mounted = board();
    mounted.elementPlace.mockResolvedValue({
      x: 300,
      y: 200,
      width: 100,
      height: 50,
    });

    await takeElementPicture(
      press(() => mounted),
      "element.png",
      pictureDeadline(),
    );

    expect(captureRegion).toHaveBeenCalledExactlyOnceWith({
      x: 280,
      y: 180,
      width: 140,
      height: 90,
      edges: "inside",
    });
  });

  it("is taken of an element that a script made, asked for by its selector, text and box, though a child of its own is at its middle", async () => {
    const mounted = board();
    const made = { tid: null, marker: null, generated: true };
    // What the page answers to a hit at the middle of the element.
    vi.spyOn(mounted.bridge, "hitTest").mockResolvedValue(
      canvasElement({ ...made, selector: "body > nav > div" }),
    );
    const element = canvasElement({ ...made, selector: "body > nav" });

    await takeElementPicture(
      {
        ...canvasElementPicture(() => mounted, element),
        awaitPickerClosed: () => Promise.resolve(),
      },
      "element.png",
      pictureDeadline(),
    );

    expect(captureRegion).toHaveBeenCalledOnce();
    expect(mounted.elementPlace).toHaveBeenCalledWith({
      selector: "body > nav",
      textPreview: "Hello",
      box: element.box,
    });
  });

  it.each(REPLACEMENTS)(
    "is not taken once %s took the page's place while its drawing was waited for",
    async (replacement) => {
      const shown = pane();
      zoomedOut(shown.first);
      const drawing = Promise.withResolvers<string | null>();
      shown.first.draw.mockReturnValue(drawing.promise);
      const sending = send(press(shown.mounted));

      shown.replaceBy(replacement);
      drawing.resolve(null);
      await sending;

      expect(sentPictures()).toEqual([null]);
      expect(captureRegion).not.toHaveBeenCalled();
      expect(shown.second.draw).not.toHaveBeenCalled();
      expect(shown.second.elementPlace).not.toHaveBeenCalled();
    },
  );
});

describe("a page replaced after its picture was asked for", () => {
  it("is not so while it stays: the card has the picture that was stored", async () => {
    vi.useFakeTimers();
    const mounted = board();
    const sending = send(press(() => mounted));

    // The photograph waits for two presented frames.
    await vi.advanceTimersByTimeAsync(100);
    await sending;

    expect([...idb.images().values()]).toEqual([PHOTOGRAPH]);
    expect(sentPictures()).toEqual([...idb.images().keys()]);
  });

  it.each(REPLACEMENTS)(
    "drops the photograph when %s took its place while it was taken",
    async (replacement) => {
      vi.useFakeTimers();
      const shown = pane();
      const asked = Promise.withResolvers<void>();
      const photograph = Promise.withResolvers<ArrayBuffer>();
      captureRegion.mockImplementation(() => {
        asked.resolve();
        return photograph.promise;
      });
      const sending = send(press(shown.mounted));
      await vi.advanceTimersByTimeAsync(100);
      await asked.promise;

      shown.replaceBy(replacement);
      photograph.resolve(PHOTOGRAPH.buffer.slice(0));
      await sending;

      expect(sentPictures()).toEqual([null]);
    },
  );

  it("drops a drawing that was still being decoded when the page was replaced", async () => {
    vi.useFakeTimers();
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

    expect(sentPictures()).toEqual([null]);
    expect(captureRegion).not.toHaveBeenCalled();
  });
});

describe("storing the picture", () => {
  /**
   * A board whose page draws a picture `across` pixels wide. Each test draws
   * its own: a write still under way is joined by any write of the same bytes.
   */
  function drawingBoard(across: number): Board {
    const mounted = zoomedOut(board());
    mounted.draw.mockResolvedValue(
      drawingOf(pngBytesWithHeader(across, 10, 64)),
    );
    return mounted;
  }

  it("does not hold the card past the second that began at the press", async () => {
    vi.useFakeTimers();
    const mounted = zoomedOut(board());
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

describe("a picture that is not done in a second", () => {
  it.each([
    {
      waitsFor: "a drawing that never comes",
      chromeHidden: false,
      arrange: (mounted: Board) => {
        zoomedOut(mounted).draw.mockReturnValue(never());
      },
    },
    {
      // The drawing and the photograph share the one deadline.
      waitsFor: "a photograph that never settles, after a late refusal",
      chromeHidden: true,
      arrange: (mounted: Board) => {
        zoomedOut(mounted).draw.mockImplementation(
          () =>
            new Promise((resolve) => {
              window.setTimeout(() => resolve(null), 400);
            }),
        );
        captureRegion.mockReturnValue(never());
      },
    },
    {
      waitsFor: "a preparation that never ends",
      chromeHidden: false,
      arrange: () => {
        // Too large to be sent as it is, so it has to be decoded.
        captureRegion.mockResolvedValue(
          pngBytesWithHeader(2001, 10, 64).buffer,
        );
        vi.spyOn(globalThis, "createImageBitmap").mockReturnValue(never());
      },
    },
  ])(
    "leaves the card without one, and the selection shown: $waitsFor",
    async ({ arrange, chromeHidden }) => {
      vi.useFakeTimers();
      const mounted = board();
      arrange(mounted);
      const done = vi.fn();
      void send(press(() => mounted)).then(done);

      await vi.advanceTimersByTimeAsync(999);
      expect(done).not.toHaveBeenCalled();
      expect(useCanvasSelectionStore.getState().capturing).toBe(chromeHidden);

      await vi.advanceTimersByTimeAsync(1);
      expect(done).toHaveBeenCalledOnce();
      expect(sentPictures()).toEqual([null]);
      expect(useCanvasSelectionStore.getState().capturing).toBe(false);
    },
  );
});
