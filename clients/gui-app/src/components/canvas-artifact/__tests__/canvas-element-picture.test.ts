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

// The picture of a sent element, from the press to the card. The drawing and
// the photograph, the picture's preparation and the card run for real; the
// page's answers and the window's screenshot are what each test gives.

const ELEMENT = canvasElement({});
const PHOTOGRAPH = pngBytesWithHeader(20, 20, 64);
const ADDRESS = epic1Chat("chat-1");

/** The window's screenshot: the desktop's bridge. */
const captureRegion = vi.fn<() => Promise<ArrayBuffer | null>>();

interface Board {
  readonly frame: HTMLIFrameElement;
  readonly bridge: SandboxBridgeHost;
  readonly draw: MockInstance<SandboxBridgeHost["drawElement"]>;
  readonly elementBox: MockInstance<SandboxBridgeHost["elementBox"]>;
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
    elementBox: vi.spyOn(bridge, "elementBox").mockResolvedValue(ELEMENT.box),
  };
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

beforeEach(() => {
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
    const mounted = board();
    const drawing = pngBytesWithHeader(2000, 1500, 64);
    mounted.draw.mockResolvedValue(drawingOf(drawing));

    const picture = await takeElementPicture(
      press(() => mounted),
      "element.png",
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
      const mounted = board();
      mounted.draw.mockResolvedValue(drawingOf(drawing));
      const decode = vi.spyOn(globalThis, "createImageBitmap");
      if (decodes > 0) decode.mockRejectedValue(new Error("undecodable"));

      const picture = await takeElementPicture(
        press(() => mounted),
        "element.png",
      );

      expect(picture?.bytes).toEqual(PHOTOGRAPH);
      // A small file can say that it is a huge one: its header is read first.
      expect(decode).toHaveBeenCalledTimes(decodes);
    },
  );
});

describe("the photograph, where the page gives no drawing", () => {
  it("is of the element where its page has it now, not where it was at the press", async () => {
    const mounted = board();
    mounted.elementBox.mockResolvedValue({
      x: 300,
      y: 200,
      width: 100,
      height: 50,
    });

    await takeElementPicture(
      press(() => mounted),
      "element.png",
    );

    expect(captureRegion).toHaveBeenCalledExactlyOnceWith({
      x: 280,
      y: 180,
      width: 140,
      height: 90,
      edges: "inside",
    });
  });

  it.each(["another frame and bridge", "a new document in the same frame"])(
    "is not taken once %s took the page's place while its drawing was waited for",
    async (replaced) => {
      const first = board();
      const second = board();
      let mounted = first;
      const drawing = Promise.withResolvers<string | null>();
      first.draw.mockReturnValue(drawing.promise);
      const sending = send(press(() => mounted));

      if (replaced === "another frame and bridge") mounted = second;
      else
        vi.spyOn(first.bridge, "servedDocumentGeneration").mockReturnValue(7);
      drawing.resolve(null);
      await sending;

      expect(sentPictures()).toEqual([null]);
      expect(captureRegion).not.toHaveBeenCalled();
      expect(second.draw).not.toHaveBeenCalled();
      expect(second.elementBox).not.toHaveBeenCalled();
    },
  );
});

describe("a picture that is not done in a second", () => {
  it.each([
    {
      waitsFor: "a drawing that never comes",
      chromeHidden: false,
      arrange: (mounted: Board) => {
        mounted.draw.mockReturnValue(never());
      },
    },
    {
      // The drawing and the photograph share the one deadline.
      waitsFor: "a photograph that never settles, after a late refusal",
      chromeHidden: true,
      arrange: (mounted: Board) => {
        mounted.draw.mockImplementation(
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
