import "../../../../__tests__/test-browser-apis";
import {
  hostDirectoryEntryModule,
  hostStreamClientForModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
  runnerOpenExternalLinkModule,
} from "@/components/browser-tile/__tests__/browser-peek-tile-module-mocks";
import {
  getMobileAppPlatform,
  setMobileApp,
  setMobileAppPlatform,
} from "@/lib/mobile-app";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CURRENT_SCREENCAST_LINE,
  FakeStreamClient,
  PEEK_NODE,
  liveStream as fixtureLiveStream,
  makeFreshPeekNode,
  type FakeStreamSession,
  ScreencastLineStreamClient,
  pointerAim,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import { UNAIMED_CLICK } from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import { BrowserPeekTile } from "@/components/browser-tile/browser-peek-tile";
import { TapToDismissKeyboard } from "@/components/browser-tile/__tests__/tap-to-dismiss-keyboard";
import { setNativeClipboardTextRead } from "@/lib/native-clipboard";
import {
  boxAround,
  touchEndOn,
  touchStartOn,
} from "@/components/browser-tile/__tests__/touch-press";
import { toast } from "sonner";
import type {
  BrowserScreencastMetadata,
  BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";

type TextFieldFrame = Extract<
  BrowserScreencastServerFrame,
  { kind: "textField" }
>;

const hookState = vi.hoisted(() => ({
  streamClient: null as FakeStreamClient | null,
  visible: true,
}));

vi.mock("@/hooks/runner/use-open-external-link-mutation", () =>
  runnerOpenExternalLinkModule(),
);

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () =>
  tabHostIdModule(),
);

vi.mock("@/hooks/host/use-host-directory-entry", () =>
  hostDirectoryEntryModule(),
);

vi.mock("@/hooks/host/use-host-stream-client-for", () =>
  hostStreamClientForModule(hookState),
);

vi.mock("@/lib/host/stream-auth-revalidator", () =>
  streamAuthRevalidatorModule(),
);

const JPEG_SEQ_7 = new Uint8Array([1, 2, 3]);
const JPEG_SEQ_8 = new Uint8Array([4, 5, 6]);

/** A press and its release, both naming frame 7. */
const PRESSED_ON_FRAME_7: readonly unknown[] = [
  expect.objectContaining({ type: "down", castSequence: 7 }),
  expect.objectContaining({ type: "up", castSequence: 7 }),
];
const nextInputCaptureNode = makeFreshPeekNode("input-capture");
let inputCaptureNode = PEEK_NODE;

const JPEG_METADATA: BrowserScreencastMetadata = {
  offsetTop: 0,
  pageScaleFactor: 1,
  deviceWidth: 800,
  deviceHeight: 600,
  scrollOffsetX: 0,
  scrollOffsetY: 0,
  timestamp: 1,
};

function liveStream(): FakeStreamSession {
  return fixtureLiveStream(hookState);
}

function renderInputTile(): FakeStreamSession {
  renderPeekTile(
    <BrowserPeekTile
      scope={{ kind: "epic", epicId: "epic-1" }}
      visible={hookState.visible}
      onConvertToPip={() => {}}
      onRequestNewTab={null}
      onRequestCloseTab={null}
      node={inputCaptureNode}
      completeMeans="ended"
    />,
  );
  return liveStream();
}

function overlayButton(): HTMLElement {
  return screen.getByRole("button", { name: "Browser screencast controls" });
}

function imeInput(): HTMLTextAreaElement {
  const input = screen.getByRole("textbox", { name: "Browser IME input" });
  if (!(input instanceof HTMLTextAreaElement)) {
    throw new Error("Browser IME input is not a textarea");
  }
  return input;
}

function peekTile(): HTMLElement {
  return screen.getByTestId(`browser-peek-tile-${PEEK_NODE.instanceId}`);
}

function framesOfKind(
  stream: FakeStreamSession,
  kind: string,
): Array<Record<string, unknown>> {
  return stream.sentFrames.filter((frame) => frame.kind === kind);
}

function textFieldFrame(
  overrides: Partial<TextFieldFrame> | undefined,
): TextFieldFrame {
  return {
    kind: "textField",
    hasBinaryPayload: false,
    documentToken: "document-1",
    targetToken: "field-1",
    mode: "mirrored",
    inputType: "textarea",
    inputMode: null,
    enterKeyHint: null,
    autocapitalize: null,
    autocorrect: null,
    spellcheck: null,
    multiline: true,
    text: "",
    windowStart: 0,
    selectionStart: 0,
    selectionEnd: 0,
    composingStart: null,
    composingEnd: null,
    rect: { x: 10, y: 20, width: 120, height: 32 },
    caret: null,
    appliedSeq: 0,
    refusedSeq: null,
    sampleSeq: 0,
    ...overrides,
  };
}

function emitMirroredField(stream: FakeStreamSession): void {
  act(() => {
    stream.emit(
      { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
      null,
    );
    stream.emit(textFieldFrame(undefined), null);
  });
}

/** jsdom's InputEvent honors inputType and data. fireEvent.input does not. */
function insertTextEvent(data: string): InputEvent {
  return new InputEvent("input", {
    bubbles: true,
    cancelable: true,
    inputType: "insertText",
    data,
  });
}

function pointerEventInit(input: {
  readonly clientX: number;
  readonly clientY: number;
  readonly button: number;
  readonly buttons: number;
  readonly detail: number;
}): {
  readonly pointerId: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly button: number;
  readonly buttons: number;
  readonly detail: number;
} {
  return {
    pointerId: 1,
    clientX: input.clientX,
    clientY: input.clientY,
    button: input.button,
    buttons: input.buttons,
    detail: input.detail,
  };
}

function touchPointerEvent(input: {
  readonly clientX: number;
  readonly clientY: number;
  readonly buttons: number;
}): {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly clientX: number;
  readonly clientY: number;
  readonly button: number;
  readonly buttons: number;
  readonly detail: number;
} {
  return {
    pointerId: 7,
    pointerType: "touch",
    clientX: input.clientX,
    clientY: input.clientY,
    button: 0,
    buttons: input.buttons,
    detail: 0,
  };
}

function sendPointerClick(
  button: HTMLElement,
  clientX: number,
  clientY: number,
): void {
  fireEvent.pointerDown(
    button,
    pointerEventInit({
      clientX,
      clientY,
      button: 0,
      buttons: 1,
      detail: 0,
    }),
  );
  fireEvent.pointerUp(
    button,
    pointerEventInit({
      clientX,
      clientY,
      button: 0,
      buttons: 0,
      detail: 0,
    }),
  );
}

function emitStarted(stream: FakeStreamSession): void {
  stream.emit(
    {
      kind: "started",
      hasBinaryPayload: false,
      frameWidth: 800,
      frameHeight: 600,
      deviceScaleFactor: 1,
    },
    null,
  );
}

function emitJpegFrame(
  stream: FakeStreamSession,
  sequence: number,
  bytes: Uint8Array,
  metadata: BrowserScreencastMetadata,
): void {
  stream.emit(
    {
      kind: "frame",
      hasBinaryPayload: true,
      sequence,
      metadata,
    },
    bytes,
  );
}

function loadScreencastImage(): HTMLImageElement {
  const image = screen.getByAltText<HTMLImageElement>("Browser screencast");
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 600),
  );
  Object.defineProperties(image, {
    complete: { configurable: true, value: true },
    currentSrc: { configurable: true, value: image.src },
    naturalWidth: { configurable: true, value: 800 },
  });
  fireEvent.load(image);
  return image;
}

function presentLiveFrame(
  stream: FakeStreamSession,
  sequence: number,
  bytes: Uint8Array,
  metadata: BrowserScreencastMetadata,
): HTMLImageElement {
  act(() => {
    emitStarted(stream);
    emitJpegFrame(stream, sequence, bytes, metadata);
  });
  return loadScreencastImage();
}

function presentNextFrame(
  stream: FakeStreamSession,
  sequence: number,
  bytes: Uint8Array,
  metadata: BrowserScreencastMetadata,
): HTMLImageElement {
  act(() => {
    emitJpegFrame(stream, sequence, bytes, metadata);
  });
  return loadScreencastImage();
}

function armPeekTile(stream: FakeStreamSession): void {
  fireEvent.focus(overlayButton());
  act(() => {
    stream.emit({ kind: "armed", hasBinaryPayload: false, armEpoch: 1 }, null);
  });
}

function emitArmed(stream: FakeStreamSession, armEpoch: number): void {
  act(() => {
    stream.emit({ kind: "armed", hasBinaryPayload: false, armEpoch }, null);
  });
}

function installAnimationFrameQueue(): {
  readonly runNextFrame: () => void;
  readonly pendingCount: () => number;
} {
  let nextHandle = 1;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    const handle = nextHandle;
    nextHandle += 1;
    callbacks.set(handle, callback);
    return handle;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((handle) => {
    callbacks.delete(handle);
  });
  return {
    runNextFrame: () => {
      const entry = Array.from(callbacks.entries()).at(0);
      if (entry === undefined) {
        throw new Error("Expected a pending animation frame.");
      }
      const [handle, callback] = entry;
      callbacks.delete(handle);
      callback(0);
    },
    pendingCount: () => callbacks.size,
  };
}

describe("BrowserPeekTile input capture", () => {
  const originalPlatform = getMobileAppPlatform();
  beforeEach(() => {
    hookState.visible = true;
    inputCaptureNode = nextInputCaptureNode();
    hookState.streamClient = new ScreencastLineStreamClient(
      true,
      CURRENT_SCREENCAST_LINE,
    );
  });

  afterEach(() => {
    cleanup();
    setMobileAppPlatform(originalPlatform);
    setMobileApp(false);
    Reflect.deleteProperty(navigator, "clipboard");
    vi.restoreAllMocks();
  });

  it("uses one viewer identity and one paste action through the textarea tile", async () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    const readText = vi.fn(() => Promise.resolve("pasted once"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText },
    });

    renderInputTile();
    const stream = liveStream();
    const openParams = hookState.streamClient?.subscribes.find(
      (subscription) => subscription.method === "browser.screencast",
    )?.params;
    if (
      typeof openParams !== "object" ||
      openParams === null ||
      !("viewerId" in openParams) ||
      typeof openParams.viewerId !== "string"
    ) {
      throw new Error("screencast open omitted its viewer identity");
    }
    expect(openParams.viewerId).toContain(PEEK_NODE.instanceId);

    expect(imeInput().tagName).toBe("TEXTAREA");
    armPeekTile(stream);
    emitMirroredField(stream);
    fireEvent.focus(imeInput());

    let signalTextEdit: () => void = () => {};
    const textEditSent = new Promise<void>((resolve) => {
      signalTextEdit = resolve;
    });
    const deliver = stream.sendClientFrame.bind(stream);
    vi.spyOn(stream, "sendClientFrame").mockImplementation((frame, payload) => {
      deliver(frame, payload);
      if (frame.kind === "textEdit") signalTextEdit();
    });
    fireEvent.click(screen.getByRole("button", { name: "Paste" }));
    await textEditSent;
    expect(framesOfKind(stream, "textEdit")).toHaveLength(1);
    expect(framesOfKind(stream, "textEdit")).toMatchObject([
      { kind: "textEdit", editSeq: 1, text: "pasted once" },
    ]);
    expect(readText).toHaveBeenCalledTimes(1);
  });

  it.each(["android", "ios"] as const)(
    "keeps the keyboard's field focused and pastes once when a finger presses Paste on %s",
    async (platform) => {
      setMobileApp(true);
      setMobileAppPlatform(platform);
      const matchMedia = window.matchMedia.bind(window);
      vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
        ...matchMedia(query),
        matches: query === "(pointer: coarse)",
      }));
      const readText = vi.fn(() => Promise.resolve("pasted once"));
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { readText },
      });
      render(<TapToDismissKeyboard />);
      renderInputTile();
      const stream = liveStream();
      armPeekTile(stream);
      emitMirroredField(stream);
      imeInput().focus();
      const paste = screen.getByRole("button", { name: "Paste" });
      const point = boxAround(paste);
      let signalTextEdit: () => void = () => {};
      const textEditSent = new Promise<void>((resolve) => {
        signalTextEdit = resolve;
      });
      const deliver = stream.sendClientFrame.bind(stream);
      vi.spyOn(stream, "sendClientFrame").mockImplementation(
        (frame, payload) => {
          deliver(frame, payload);
          if (frame.kind === "textEdit") signalTextEdit();
        },
      );

      expect(touchStartOn(paste, point)).toBe(false);
      touchEndOn(paste, point);

      await textEditSent;
      expect(document.activeElement).toBe(imeInput());
      expect(framesOfKind(stream, "textEdit")).toMatchObject([
        { kind: "textEdit", text: "pasted once" },
      ]);
      expect(readText).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("button", { name: "Paste" })).not.toBeNull();
    },
  );

  it("tells the person when the clipboard cannot be read, sends nothing, and reads again on the next press", async () => {
    setMobileApp(true);
    setMobileAppPlatform("android");
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    const readText = vi.fn(() => Promise.reject(new Error("refused")));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText },
    });
    let signalTold: () => void = () => {};
    const told = (): Promise<void> =>
      new Promise<void>((resolve) => {
        signalTold = resolve;
      });
    vi.spyOn(toast, "error").mockImplementation(() => {
      signalTold();
      return 1;
    });
    renderInputTile();
    const stream = liveStream();
    armPeekTile(stream);
    emitMirroredField(stream);
    imeInput().focus();
    const firstTold = told();

    fireEvent.click(screen.getByRole("button", { name: "Paste" }));
    await firstTold;

    expect(toast.error).toHaveBeenCalledWith("Could not read the clipboard.");
    expect(framesOfKind(stream, "textEdit")).toEqual([]);
    expect(screen.queryByRole("button", { name: "Paste" })).not.toBeNull();
    const secondTold = told();
    fireEvent.click(screen.getByRole("button", { name: "Paste" }));
    await secondTold;
    expect(readText).toHaveBeenCalledTimes(2);
    expect(toast.error).toHaveBeenCalledTimes(2);
  });

  it.each(["caret move", "typing"] as const)(
    "pastes a delayed same-target paste where the caret is after %s",
    async (interveningInput) => {
      const matchMedia = window.matchMedia.bind(window);
      vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
        ...matchMedia(query),
        matches: query === "(pointer: coarse)",
      }));
      let resolveClipboard: (text: string) => void = () => {};
      let signalReadStarted: () => void = () => {};
      const readStarted = new Promise<void>((resolve) => {
        signalReadStarted = resolve;
      });
      const clipboardResult = new Promise<string>((resolve) => {
        resolveClipboard = resolve;
      });
      const readText = vi.fn(() => {
        signalReadStarted();
        return clipboardResult;
      });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { readText },
      });

      const stream = renderInputTile();
      armPeekTile(stream);
      emitMirroredField(stream);
      act(() => {
        stream.emit(
          textFieldFrame({
            text: "abcd",
            selectionStart: 1,
            selectionEnd: 1,
          }),
          null,
        );
      });
      const input = imeInput();
      fireEvent.focus(input);
      fireEvent.click(screen.getByRole("button", { name: "Paste" }));
      await act(async () => {
        await readStarted;
      });
      expect(readText).toHaveBeenCalledTimes(1);

      if (interveningInput === "caret move") {
        input.setSelectionRange(3, 3);
        fireEvent.select(input);
      } else {
        input.value = "aebcd";
        input.setSelectionRange(2, 2);
        fireEvent(input, insertTextEvent("e"));
      }

      await act(async () => {
        resolveClipboard("late paste");
        await clipboardResult;
      });

      if (interveningInput === "caret move") {
        expect(framesOfKind(stream, "textEdit")).toMatchObject([
          { kind: "textEdit", editSeq: 2, text: "late paste", deleteBefore: 0 },
        ]);
        expect(input.value).toBe("abclate pasted");
      } else {
        expect(framesOfKind(stream, "textEdit")).toMatchObject([
          { kind: "textEdit", editSeq: 1, text: "e" },
          { kind: "textEdit", editSeq: 2, text: "late paste" },
        ]);
        expect(input.value).toBe("aelate pastebcd");
      }
    },
  );

  it("applies delayed Paste after an acknowledgement that preserves the local edit and caret", async () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    let resolveClipboard: (text: string) => void = () => {};
    let signalReadStarted: () => void = () => {};
    const readStarted = new Promise<void>((resolve) => {
      signalReadStarted = resolve;
    });
    const clipboardResult = new Promise<string>((resolve) => {
      resolveClipboard = resolve;
    });
    const readText = vi.fn(() => {
      signalReadStarted();
      return clipboardResult;
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText },
    });

    const stream = renderInputTile();
    armPeekTile(stream);
    emitMirroredField(stream);
    act(() => {
      stream.emit(
        textFieldFrame({
          text: "abcd",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    fireEvent.focus(input);
    input.value = "aebcd";
    input.setSelectionRange(2, 2);
    fireEvent(input, insertTextEvent("e"));
    expect(framesOfKind(stream, "textEdit")).toMatchObject([
      { kind: "textEdit", editSeq: 1, text: "e" },
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Paste" }));
    await act(async () => {
      await readStarted;
    });

    act(() => {
      stream.emit(
        textFieldFrame({
          text: "aebcd",
          selectionStart: 2,
          selectionEnd: 2,
          appliedSeq: 1,
          refusedSeq: null,
          sampleSeq: 2,
        }),
        null,
      );
    });
    expect(input.value).toBe("aebcd");
    expect(input.selectionStart).toBe(2);

    await act(async () => {
      resolveClipboard("late paste");
      await clipboardResult;
    });

    expect(framesOfKind(stream, "textEdit")).toMatchObject([
      { kind: "textEdit", editSeq: 1, text: "e" },
      { kind: "textEdit", editSeq: 2, text: "late paste" },
    ]);
    expect(input.value).toBe("aelate pastebcd");
    expect(input.selectionStart).toBe(12);
    expect(readText).toHaveBeenCalledTimes(1);
  });

  it("keeps native paste and hides toolbar Paste for keys-only and unsupported fields", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    const stream = renderInputTile();
    armPeekTile(stream);
    emitMirroredField(stream);
    act(() => {
      stream.emit(
        textFieldFrame({
          targetToken: "opaque-shadow-or-frame-target",
          mode: "keys",
          inputType: "password",
          multiline: false,
        }),
        null,
      );
    });
    expect(screen.queryByRole("button", { name: "Paste" })).toBeNull();
    fireEvent.paste(imeInput(), {
      clipboardData: { getData: () => "keys paste" },
    });
    imeInput().value = "k";
    imeInput().setSelectionRange(1, 1);
    fireEvent.keyDown(imeInput(), { key: "k", code: "KeyK" });
    fireEvent(imeInput(), insertTextEvent("k"));
    fireEvent.keyUp(imeInput(), { key: "k", code: "KeyK" });
    expect(framesOfKind(stream, "insertText")).toMatchObject([
      { kind: "insertText", text: "keys paste" },
    ]);
    expect(framesOfKind(stream, "keyboard")).toMatchObject([
      { kind: "keyboard", type: "rawKeyDown", code: "KeyK", key: "k" },
      { kind: "keyboard", type: "char", code: "KeyK", key: "k" },
      { kind: "keyboard", type: "keyUp", code: "KeyK", key: "k" },
    ]);

    act(() => {
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: false },
        null,
      );
    });
    expect(screen.queryByRole("button", { name: "Paste" })).toBeNull();
    fireEvent.paste(imeInput(), {
      clipboardData: { getData: () => "legacy paste" },
    });
    expect(framesOfKind(stream, "insertText")).toMatchObject([
      { kind: "insertText", text: "keys paste" },
      { kind: "insertText", text: "legacy paste" },
    ]);
  });

  it("captures pointerId 1 on the overlay button at pointerdown", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    const button = overlayButton();
    const setPointerCapture = vi.spyOn(button, "setPointerCapture");

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );

    expect(setPointerCapture).toHaveBeenCalledWith(1);
  });

  it("releases pointer capture on pointerup", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    const button = overlayButton();
    const releasePointerCapture = vi.spyOn(button, "releasePointerCapture");

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerUp(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 0,
        detail: 0,
      }),
    );

    expect(releasePointerCapture).toHaveBeenCalledWith(1);
  });

  it("releases pointer capture on pointercancel", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    const button = overlayButton();
    const releasePointerCapture = vi.spyOn(button, "releasePointerCapture");

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerCancel(button, { pointerId: 1 });

    expect(releasePointerCapture).toHaveBeenCalledWith(1);
    expect(framesOfKind(stream, "pointer")).toEqual([]);
  });

  it("sends matching ups for every accepted button on pointercancel", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const button = overlayButton();
    const releasePointerCapture = vi.spyOn(button, "releasePointerCapture");

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 2,
        buttons: 3,
        detail: 0,
      }),
    );
    fireEvent.pointerCancel(button, { pointerId: 1 });

    expect(framesOfKind(stream, "pointer")).toEqual([
      expect.objectContaining({
        type: "down",
        button: "left",
        buttons: 1,
        clickCount: 1,
        normalizedX: 0.5,
        normalizedY: 0.5,
        seq: 0,
      }),
      expect.objectContaining({
        type: "down",
        button: "right",
        buttons: 3,
        clickCount: 1,
        seq: 1,
      }),
      expect.objectContaining({
        type: "up",
        button: "left",
        buttons: 0,
        clickCount: 1,
        normalizedX: 0.5,
        normalizedY: 0.5,
        seq: 2,
      }),
      expect.objectContaining({
        type: "up",
        button: "right",
        buttons: 0,
        clickCount: 1,
        seq: 3,
      }),
    ]);
    expect(releasePointerCapture).toHaveBeenCalledWith(1);
  });

  it("sends both releases for a multi-button chord", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const button = overlayButton();

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 2,
        buttons: 3,
        detail: 0,
      }),
    );
    fireEvent.pointerUp(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 2,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerUp(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 0,
        detail: 0,
      }),
    );

    expect(
      framesOfKind(stream, "pointer").map((frame) => [
        frame.type,
        frame.button,
      ]),
    ).toEqual([
      ["down", "left"],
      ["down", "right"],
      ["up", "right"],
      ["up", "left"],
    ]);
  });

  it("releases pointer capture when the server revokes the arm", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const button = overlayButton();
    const releasePointerCapture = vi.spyOn(button, "releasePointerCapture");

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    act(() => {
      stream.emit(
        {
          kind: "revoked",
          hasBinaryPayload: false,
          armEpoch: 1,
          cause: "stolen",
        },
        null,
      );
    });

    expect(releasePointerCapture).toHaveBeenCalledWith(1);
  });

  it("releases pointer capture when the stream leaves open", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const button = overlayButton();
    const releasePointerCapture = vi.spyOn(button, "releasePointerCapture");

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    act(() => {
      stream.emitStatus("reconnecting");
    });

    expect(releasePointerCapture).toHaveBeenCalledWith(1);
  });

  it("keeps the same screencast image mounted across sequence changes", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    const first = presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);

    act(() => {
      emitJpegFrame(stream, 8, JPEG_SEQ_8, JPEG_METADATA);
    });
    const second = screen.getByAltText("Browser screencast");

    expect(second).toBe(first);
    expect(second.getAttribute("src")).toBe("data:image/jpeg;base64,BAUG");
  });

  it("latches the presented sequence only at paint, not at frame arrival", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    act(() => {
      emitStarted(stream);
      emitJpegFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    });
    armPeekTile(stream);
    const button = overlayButton();

    // The frame has arrived (and been acked) but not yet painted, so the
    // presented sequence has not latched - a pointer send has nothing to
    // carry as `castSequence` and names no frame.
    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerUp(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 0,
        detail: 0,
      }),
    );
    expect(framesOfKind(stream, "pointer").map(pointerAim)).toEqual(
      UNAIMED_CLICK,
    );

    loadScreencastImage();

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );

    expect(framesOfKind(stream, "pointer").map(pointerAim)).toEqual([
      ...UNAIMED_CLICK,
      ["down", 7, null],
    ]);
  });

  it("sends clickCount 1 on armed down/up and 0 on move/wheel", async () => {
    const frames = installAnimationFrameQueue();
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const button = overlayButton();

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerUp(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 0,
        detail: 0,
      }),
    );
    fireEvent.pointerMove(
      button,
      pointerEventInit({
        clientX: 200,
        clientY: 150,
        button: -1,
        buttons: 0,
        detail: 0,
      }),
    );
    frames.runNextFrame();
    await Promise.resolve();
    button.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: 0,
        deltaY: 16,
        deltaMode: 0,
        clientX: 400,
        clientY: 300,
        bubbles: true,
        cancelable: true,
      }),
    );
    // Wheel coalesces per animation frame; flush it like the move above.
    frames.runNextFrame();
    await Promise.resolve();

    expect(framesOfKind(stream, "pointer")).toEqual([
      expect.objectContaining({
        type: "down",
        clickCount: 1,
        seq: 0,
      }),
      expect.objectContaining({
        type: "up",
        clickCount: 1,
        seq: 1,
      }),
      expect.objectContaining({
        type: "move",
        clickCount: 0,
        seq: 2,
      }),
      expect.objectContaining({
        type: "wheel",
        clickCount: 0,
        seq: 3,
      }),
    ]);
  });

  it("increments nearby clicks and resets beyond the slop or time window", () => {
    let now = 100;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const button = overlayButton();

    sendPointerClick(button, 400, 300);
    now = 500;
    sendPointerClick(button, 404, 304);
    now = 600;
    sendPointerClick(button, 409, 304);
    now = 1_101;
    sendPointerClick(button, 409, 304);

    expect(
      framesOfKind(stream, "pointer").map((frame) => frame.clickCount),
    ).toEqual([1, 1, 2, 2, 1, 1, 1, 1]);
  });

  it("clamps the tracked click count at 8", () => {
    let now = 100;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const button = overlayButton();

    for (let index = 0; index < 9; index += 1) {
      sendPointerClick(button, 400, 300);
      now += 10;
    }

    expect(
      framesOfKind(stream, "pointer")
        .filter((frame) => frame.type === "down")
        .map((frame) => frame.clickCount),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 8]);
    expect(
      framesOfKind(stream, "pointer")
        .filter((frame) => frame.type === "up")
        .map((frame) => frame.clickCount),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 8]);
  });

  it("emits at most one move per animation frame and keeps the latest sample", async () => {
    const frames = installAnimationFrameQueue();
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const button = overlayButton();

    fireEvent.pointerMove(
      button,
      pointerEventInit({
        clientX: 100,
        clientY: 100,
        button: -1,
        buttons: 0,
        detail: 0,
      }),
    );
    fireEvent.pointerMove(
      button,
      pointerEventInit({
        clientX: 200,
        clientY: 150,
        button: -1,
        buttons: 0,
        detail: 0,
      }),
    );
    fireEvent.pointerMove(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: -1,
        buttons: 0,
        detail: 0,
      }),
    );
    expect(framesOfKind(stream, "pointer")).toEqual([]);
    expect(frames.pendingCount()).toBe(1);

    // React 19 act() can collapse rAF; flush the queued callback directly.
    frames.runNextFrame();
    await Promise.resolve();

    expect(framesOfKind(stream, "pointer")).toEqual([
      expect.objectContaining({
        type: "move",
        normalizedX: 0.5,
        normalizedY: 0.5,
        clickCount: 0,
        seq: 0,
      }),
    ]);
  });

  it("flushes a pending move before down, up, and wheel", async () => {
    const frames = installAnimationFrameQueue();
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const button = overlayButton();

    fireEvent.pointerMove(
      button,
      pointerEventInit({
        clientX: 200,
        clientY: 150,
        button: -1,
        buttons: 0,
        detail: 0,
      }),
    );
    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    expect(framesOfKind(stream, "pointer").map((frame) => frame.type)).toEqual([
      "move",
      "down",
    ]);

    fireEvent.pointerMove(
      button,
      pointerEventInit({
        clientX: 480,
        clientY: 360,
        button: -1,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerUp(
      button,
      pointerEventInit({
        clientX: 480,
        clientY: 360,
        button: 0,
        buttons: 0,
        detail: 0,
      }),
    );
    expect(framesOfKind(stream, "pointer").map((frame) => frame.type)).toEqual([
      "move",
      "down",
      "move",
      "up",
    ]);

    fireEvent.pointerMove(
      button,
      pointerEventInit({
        clientX: 100,
        clientY: 100,
        button: -1,
        buttons: 0,
        detail: 0,
      }),
    );
    button.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: 0,
        deltaY: 8,
        deltaMode: 0,
        clientX: 400,
        clientY: 300,
        bubbles: true,
        cancelable: true,
      }),
    );
    await Promise.resolve();
    // Neither the pending move nor the coalesced wheel has flushed yet - the
    // wheel schedules its own animation frame rather than sending inline.
    expect(framesOfKind(stream, "pointer").map((frame) => frame.type)).toEqual([
      "move",
      "down",
      "move",
      "up",
    ]);
    expect(frames.pendingCount()).toBe(2);

    frames.runNextFrame();
    await Promise.resolve();
    frames.runNextFrame();
    await Promise.resolve();

    expect(framesOfKind(stream, "pointer").map((frame) => frame.type)).toEqual([
      "move",
      "down",
      "move",
      "up",
      "move",
      "wheel",
    ]);
    expect(frames.pendingCount()).toBe(0);
  });

  it("normalizes armed wheel deltas and scrolls nothing by a wheel outside the image", () => {
    const frames = installAnimationFrameQueue();
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const button = overlayButton();
    Object.defineProperty(button, "clientWidth", {
      configurable: true,
      value: 800,
    });
    Object.defineProperty(button, "clientHeight", {
      configurable: true,
      value: 600,
    });

    button.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: 0,
        deltaY: 2,
        deltaMode: 1,
        clientX: 400,
        clientY: 300,
        bubbles: true,
        cancelable: true,
      }),
    );
    // Coalesces to one send per animation frame - flush before the next
    // wheel tick so each normalized delta lands in its own frame.
    frames.runNextFrame();
    button.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: 1,
        deltaY: 1,
        deltaMode: 2,
        clientX: 400,
        clientY: 300,
        bubbles: true,
        cancelable: true,
      }),
    );
    frames.runNextFrame();
    button.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: 0,
        deltaY: 4,
        deltaMode: 1,
        clientX: -20,
        clientY: 300,
        bubbles: true,
        cancelable: true,
      }),
    );
    frames.runNextFrame();

    expect(framesOfKind(stream, "pointer")).toEqual([
      expect.objectContaining({
        type: "wheel",
        deltaX: 0,
        deltaY: 32,
        clickCount: 0,
        seq: 0,
      }),
      expect.objectContaining({
        type: "wheel",
        deltaX: 800,
        deltaY: 600,
        clickCount: 0,
        seq: 1,
      }),
      // It names no surface: it only takes control.
      expect.objectContaining({
        type: "wheel",
        castSequence: null,
        viewportEpoch: null,
        deltaX: 0,
        deltaY: 0,
        seq: 2,
      }),
    ]);
    expect(frames.pendingCount()).toBe(0);
  });

  it("coalesces same-direction wheel deltas within an animation frame", () => {
    const frames = installAnimationFrameQueue();
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const button = overlayButton();

    const dispatchWheel = (deltaY: number): void => {
      button.dispatchEvent(
        new WheelEvent("wheel", {
          deltaX: 0,
          deltaY,
          deltaMode: 0,
          clientX: 400,
          clientY: 300,
          bubbles: true,
          cancelable: true,
        }),
      );
    };

    dispatchWheel(10);
    dispatchWheel(6);
    dispatchWheel(4);
    expect(framesOfKind(stream, "pointer")).toEqual([]);
    expect(frames.pendingCount()).toBe(1);

    frames.runNextFrame();

    expect(framesOfKind(stream, "pointer")).toEqual([
      expect.objectContaining({ type: "wheel", deltaX: 0, deltaY: 20 }),
    ]);
  });

  it("sums a direction reversal into the same frame's single wheel", () => {
    const frames = installAnimationFrameQueue();
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const button = overlayButton();

    const dispatchWheel = (deltaY: number): void => {
      button.dispatchEvent(
        new WheelEvent("wheel", {
          deltaX: 0,
          deltaY,
          deltaMode: 0,
          clientX: 400,
          clientY: 300,
          bubbles: true,
          cancelable: true,
        }),
      );
    };

    dispatchWheel(10);
    dispatchWheel(6);
    // A reversal inside one animation frame is summed like any other tick -
    // it does not buy its own send out of the host's shared control budget.
    dispatchWheel(-8);
    expect(framesOfKind(stream, "pointer")).toEqual([]);

    frames.runNextFrame();

    expect(framesOfKind(stream, "pointer")).toEqual([
      expect.objectContaining({ type: "wheel", deltaX: 0, deltaY: 8 }),
    ]);
  });

  it("flushes a pending wheel before a pointerdown in the same frame, in order", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const button = overlayButton();

    // Wheel is coalesced (still pending in its rAF) when the click lands -
    // it must go out first, so the click isn't read against a stale scroll
    // position on the wire.
    button.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: 0,
        deltaY: 10,
        deltaMode: 0,
        clientX: 400,
        clientY: 300,
        bubbles: true,
        cancelable: true,
      }),
    );
    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );

    expect(framesOfKind(stream, "pointer").map((frame) => frame.type)).toEqual([
      "wheel",
      "down",
    ]);
  });

  it("does not listen for wheel while unarmed", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    const button = overlayButton();

    button.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: 0,
        deltaY: 16,
        deltaMode: 0,
        clientX: 400,
        clientY: 300,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(framesOfKind(stream, "pointer")).toEqual([]);
  });

  it("forwards Escape as a repeating rawKeyDown without disarming", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);

    fireEvent.keyDown(imeInput(), {
      key: "Escape",
      code: "Escape",
      repeat: true,
    });

    expect(framesOfKind(stream, "keyboard")).toEqual([
      expect.objectContaining({
        kind: "keyboard",
        type: "rawKeyDown",
        key: "Escape",
        code: "Escape",
        autoRepeat: true,
        seq: 0,
      }),
    ]);
    expect(framesOfKind(stream, "disarm")).toEqual([]);
    expect(peekTile().querySelector(".ring-primary")).not.toBeNull();
  });

  it("forwards autoRepeat on a held letter", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);

    const ime = imeInput();
    fireEvent.keyDown(ime, { key: "a", code: "KeyA", repeat: true });
    fireEvent(ime, insertTextEvent("a"));
    fireEvent.keyUp(ime, { key: "a", code: "KeyA", repeat: true });

    expect(framesOfKind(stream, "keyboard")).toEqual([
      expect.objectContaining({
        type: "rawKeyDown",
        key: "a",
        code: "KeyA",
        autoRepeat: true,
        seq: 0,
      }),
      expect.objectContaining({
        type: "char",
        key: "a",
        code: "KeyA",
        autoRepeat: true,
        seq: 1,
      }),
      expect.objectContaining({
        type: "keyUp",
        key: "a",
        code: "KeyA",
        autoRepeat: true,
        seq: 2,
      }),
    ]);
  });

  it("drops a held key when a pointer down is sent", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const ime = imeInput();
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    const mark = stream.sentFrames.length;

    fireEvent.pointerDown(
      overlayButton(),
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });

    expect(stream.sentFrames.slice(mark)).toEqual([
      expect.objectContaining({ kind: "pointer", type: "down" }),
    ]);
    expect(framesOfKind(stream, "keyboard")).toEqual([]);
  });

  it("closes the stream and releases capture when the tile is hidden", () => {
    const view = renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const button = overlayButton();
    const releasePointerCapture = vi.spyOn(button, "releasePointerCapture");

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    hookState.visible = false;
    view.rerender(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );

    expect(stream.closed).toBe(true);
    expect(releasePointerCapture).toHaveBeenCalledWith(1);
    expect(peekTile().querySelector(".ring-primary")).toBeNull();
  });

  it("delivers a buffered cold click after arm confirmation", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    const button = overlayButton();

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerUp(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 0,
        detail: 0,
      }),
    );
    expect(framesOfKind(stream, "arm")).toContainEqual({
      kind: "arm",
      hasBinaryPayload: false,
      armEpoch: 1,
    });
    expect(framesOfKind(stream, "pointer")).toEqual([]);

    emitArmed(stream, 1);

    expect(framesOfKind(stream, "pointer")).toEqual([
      expect.objectContaining({
        type: "down",
        castSequence: 7,
        clickCount: 1,
        normalizedX: 0.5,
        normalizedY: 0.5,
        seq: 0,
      }),
      expect.objectContaining({
        type: "up",
        castSequence: 7,
        clickCount: 1,
        normalizedX: 0.5,
        normalizedY: 0.5,
        seq: 1,
      }),
    ]);
    expect(peekTile().querySelector(".ring-primary")).not.toBeNull();
  });

  it("keeps an armed touch tap within the same view run and names its press frame", () => {
    const stream = renderInputTile();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, { ...JPEG_METADATA, timestamp: 7 });
    armPeekTile(stream);
    const button = overlayButton();

    fireEvent.pointerDown(button, {
      ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 1 }),
    });
    presentNextFrame(stream, 8, JPEG_SEQ_8, {
      ...JPEG_METADATA,
      timestamp: 8,
    });
    fireEvent.pointerUp(button, {
      ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 0 }),
    });

    expect(framesOfKind(stream, "pointer")).toEqual([
      expect.objectContaining({
        type: "down",
        castSequence: 7,
        normalizedX: 0.25,
        normalizedY: 0.5,
      }),
      expect.objectContaining({
        type: "up",
        castSequence: 7,
        normalizedX: 0.25,
        normalizedY: 0.5,
      }),
    ]);
  });

  it("sends a tap on its press frame, raising no keyboard and dropping text behind it, when an unpainted scrolled frame arrived between same-view paints", () => {
    const stream = renderInputTile();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, { ...JPEG_METADATA, timestamp: 7 });
    const button = overlayButton();
    fireEvent.pointerDown(button, {
      ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 1 }),
    });
    act(() => {
      emitJpegFrame(stream, 8, JPEG_SEQ_8, {
        ...JPEG_METADATA,
        scrollOffsetY: 40,
        timestamp: 8,
      });
    });
    presentNextFrame(stream, 9, JPEG_SEQ_7, {
      ...JPEG_METADATA,
      timestamp: 9,
    });
    fireEvent.pointerUp(button, {
      ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 0 }),
    });
    fireEvent(imeInput(), insertTextEvent("typed after the lost press"));
    emitArmed(stream, 1);

    expect(framesOfKind(stream, "pointer")).toEqual(PRESSED_ON_FRAME_7);
    expect(framesOfKind(stream, "insertText")).toEqual([]);
    expect(document.activeElement).not.toBe(imeInput());
  });

  it.each([
    ["scroll offset", { ...JPEG_METADATA, scrollOffsetY: 40, timestamp: 8 }],
    ["page scale", { ...JPEG_METADATA, pageScaleFactor: 1.25, timestamp: 8 }],
    ["device width", { ...JPEG_METADATA, deviceWidth: 1024, timestamp: 8 }],
  ] as const)(
    "sends an armed touch tap on its press frame when the %s changes",
    (_label, nextMetadata) => {
      const stream = renderInputTile();
      presentLiveFrame(stream, 7, JPEG_SEQ_7, {
        ...JPEG_METADATA,
        timestamp: 7,
      });
      armPeekTile(stream);
      const button = overlayButton();
      fireEvent.pointerDown(button, {
        ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 1 }),
      });
      presentNextFrame(stream, 8, JPEG_SEQ_8, nextMetadata);
      fireEvent.pointerUp(button, {
        ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 0 }),
      });

      expect(framesOfKind(stream, "pointer")).toEqual(PRESSED_ON_FRAME_7);
    },
  );

  it("replays a queued touch tap with its press-frame sequence", () => {
    const stream = renderInputTile();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, { ...JPEG_METADATA, timestamp: 7 });
    const button = overlayButton();
    fireEvent.pointerDown(button, {
      ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 1 }),
    });
    presentNextFrame(stream, 8, JPEG_SEQ_8, {
      ...JPEG_METADATA,
      timestamp: 8,
    });
    fireEvent.pointerUp(button, {
      ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 0 }),
    });
    presentNextFrame(stream, 9, JPEG_SEQ_7, {
      ...JPEG_METADATA,
      timestamp: 9,
    });
    emitArmed(stream, 1);

    expect(framesOfKind(stream, "pointer")).toEqual(PRESSED_ON_FRAME_7);
  });

  it("sends a stale queued touch tap on its press frame and drops text typed behind it", () => {
    const stream = renderInputTile();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, { ...JPEG_METADATA, timestamp: 7 });
    const button = overlayButton();
    fireEvent.pointerDown(button, {
      ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 1 }),
    });
    presentNextFrame(stream, 8, JPEG_SEQ_8, {
      ...JPEG_METADATA,
      timestamp: 8,
    });
    fireEvent.pointerUp(button, {
      ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 0 }),
    });
    presentNextFrame(stream, 9, JPEG_SEQ_7, {
      ...JPEG_METADATA,
      scrollOffsetY: 40,
      timestamp: 9,
    });
    fireEvent(imeInput(), insertTextEvent("typed after the tap"));
    emitArmed(stream, 1);

    expect(framesOfKind(stream, "pointer")).toEqual(PRESSED_ON_FRAME_7);
    expect(framesOfKind(stream, "insertText")).toEqual([]);
  });

  it("replays a buffered mouse click with the press-frame sequence", () => {
    const stream = renderInputTile();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, { ...JPEG_METADATA, timestamp: 7 });
    sendPointerClick(overlayButton(), 200, 300);
    presentNextFrame(stream, 8, JPEG_SEQ_8, {
      ...JPEG_METADATA,
      timestamp: 8,
    });
    emitArmed(stream, 1);

    expect(framesOfKind(stream, "pointer")).toEqual(PRESSED_ON_FRAME_7);
  });

  it("sends a buffered mouse click on its press frame when the page scrolled before arm", () => {
    const stream = renderInputTile();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, { ...JPEG_METADATA, timestamp: 7 });
    sendPointerClick(overlayButton(), 200, 300);
    presentNextFrame(stream, 8, JPEG_SEQ_8, {
      ...JPEG_METADATA,
      scrollOffsetY: 40,
      timestamp: 8,
    });
    emitArmed(stream, 1);

    expect(framesOfKind(stream, "pointer")).toEqual(PRESSED_ON_FRAME_7);
  });

  it("sends a press on its own frame when the page moved away and returned before release", () => {
    const stream = renderInputTile();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, { ...JPEG_METADATA, timestamp: 7 });
    armPeekTile(stream);
    const button = overlayButton();
    fireEvent.pointerDown(button, {
      ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 1 }),
    });
    presentNextFrame(stream, 8, JPEG_SEQ_8, {
      ...JPEG_METADATA,
      scrollOffsetY: 40,
      timestamp: 8,
    });
    presentNextFrame(stream, 9, JPEG_SEQ_7, {
      ...JPEG_METADATA,
      timestamp: 9,
    });
    fireEvent.pointerUp(button, {
      ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 0 }),
    });

    expect(framesOfKind(stream, "pointer")).toEqual(PRESSED_ON_FRAME_7);
  });

  it("never targets the retired JPEG sequence after a fallback without a viewport epoch", () => {
    const stream = renderInputTile();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, { ...JPEG_METADATA, timestamp: 7 });
    armPeekTile(stream);
    act(() => {
      stream.emit(
        { kind: "captureMode", hasBinaryPayload: false, mode: "video" },
        null,
      );
      stream.emit(
        { kind: "captureMode", hasBinaryPayload: false, mode: "jpeg" },
        null,
      );
    });
    const button = overlayButton();
    fireEvent.pointerDown(button, {
      ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 1 }),
    });
    fireEvent.pointerUp(button, {
      ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 0 }),
    });

    expect(framesOfKind(stream, "pointer")).toEqual([]);
  });

  it("ignores a late image load after the presentation was retired", () => {
    const stream = renderInputTile();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, { ...JPEG_METADATA, timestamp: 7 });
    armPeekTile(stream);
    act(() => {
      emitJpegFrame(stream, 8, JPEG_SEQ_8, {
        ...JPEG_METADATA,
        timestamp: 8,
      });
    });
    act(() => emitStarted(stream));
    loadScreencastImage();
    const button = overlayButton();
    fireEvent.pointerDown(button, {
      ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 1 }),
    });
    fireEvent.pointerUp(button, {
      ...touchPointerEvent({ clientX: 200, clientY: 300, buttons: 0 }),
    });

    expect(framesOfKind(stream, "pointer")).toEqual([]);
  });

  it("resets click counting when a buffered click is lost", () => {
    let now = 100;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    const button = overlayButton();

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerUp(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 0,
        detail: 0,
      }),
    );
    act(() => {
      emitJpegFrame(stream, 8, JPEG_SEQ_8, {
        ...JPEG_METADATA,
        scrollOffsetY: 40,
        timestamp: 8,
      });
    });
    loadScreencastImage();
    emitArmed(stream, 1);

    expect(framesOfKind(stream, "pointer")).toEqual(PRESSED_ON_FRAME_7);
    now = 200;
    sendPointerClick(button, 400, 300);
    expect(
      framesOfKind(stream, "pointer").map((frame) => frame.clickCount),
    ).toEqual([1, 1, 1, 1]);
    expect(peekTile().querySelector(".ring-primary")).not.toBeNull();
  });

  it("sends a press still held at the grant live on its press frame, then its release", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    const button = overlayButton();

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    emitArmed(stream, 1);
    fireEvent.pointerUp(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 0,
        detail: 0,
      }),
    );

    expect(framesOfKind(stream, "pointer")).toEqual(PRESSED_ON_FRAME_7);
    expect(peekTile().querySelector(".ring-primary")).not.toBeNull();
  });

  it("replays a drag made before the grant whole, on its press frame", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    const button = overlayButton();

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerMove(
      button,
      pointerEventInit({
        clientX: 410,
        clientY: 300,
        button: -1,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerUp(
      button,
      pointerEventInit({
        clientX: 410,
        clientY: 300,
        button: 0,
        buttons: 0,
        detail: 0,
      }),
    );
    emitArmed(stream, 1);

    expect(framesOfKind(stream, "pointer")).toEqual([
      expect.objectContaining({ type: "down", castSequence: 7 }),
      expect.objectContaining({ type: "move", castSequence: 7 }),
      expect.objectContaining({ type: "up", castSequence: 7 }),
    ]);
    expect(peekTile().querySelector(".ring-primary")).not.toBeNull();
  });

  it("does not deliver a buffered gesture after a stream reset", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    const button = overlayButton();

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerUp(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 0,
        detail: 0,
      }),
    );
    act(() => {
      stream.emitStatus("reconnecting");
    });
    emitArmed(stream, 1);

    expect(framesOfKind(stream, "pointer")).toEqual([]);
  });

  it("sends an armed down that starts in the letterbox naming no surface, and its release with it", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    const image = presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    vi.spyOn(image, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 800, 800),
    );
    armPeekTile(stream);
    const button = overlayButton();

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 50,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerUp(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 400,
        button: 0,
        buttons: 0,
        detail: 0,
      }),
    );

    expect(framesOfKind(stream, "pointer").map(pointerAim)).toEqual(
      UNAIMED_CLICK,
    );
  });

  it("sends an armed down outside the image naming no surface, and clamps a captured move/up to the edge", async () => {
    const frames = installAnimationFrameQueue();
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    const button = overlayButton();

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: -20,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerUp(
      button,
      pointerEventInit({
        clientX: -20,
        clientY: 300,
        button: 0,
        buttons: 0,
        detail: 0,
      }),
    );
    expect(framesOfKind(stream, "pointer").map(pointerAim)).toEqual(
      UNAIMED_CLICK,
    );

    fireEvent.pointerDown(
      button,
      pointerEventInit({
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 1,
        detail: 0,
      }),
    );
    fireEvent.pointerMove(
      button,
      pointerEventInit({
        clientX: -20,
        clientY: 300,
        button: -1,
        buttons: 1,
        detail: 0,
      }),
    );
    frames.runNextFrame();
    await Promise.resolve();
    fireEvent.pointerUp(
      button,
      pointerEventInit({
        clientX: -20,
        clientY: 300,
        button: 0,
        buttons: 0,
        detail: 0,
      }),
    );

    expect(framesOfKind(stream, "pointer").slice(2)).toEqual([
      expect.objectContaining({
        type: "down",
        normalizedX: 0.5,
        normalizedY: 0.5,
        seq: 2,
      }),
      expect.objectContaining({
        type: "move",
        normalizedX: 0,
        normalizedY: 0.5,
        seq: 3,
      }),
      expect.objectContaining({
        type: "up",
        normalizedX: 0,
        normalizedY: 0.5,
        seq: 4,
      }),
    ]);
  });
  it("drops the video plane when the transport dies", () => {
    // The epoch and the mode were both established by a transport that is
    // gone; the next one starts on JPEG until the host says otherwise.
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={inputCaptureNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    presentLiveFrame(stream, 7, JPEG_SEQ_7, JPEG_METADATA);
    armPeekTile(stream);
    act(() => {
      stream.emit(
        { kind: "captureMode", hasBinaryPayload: false, mode: "video" },
        null,
      );
      stream.emit(
        { kind: "viewportEpoch", hasBinaryPayload: false, epoch: 9 },
        null,
      );
      stream.emitStatus("closed");
      stream.emitStatus("open");
    });
    presentLiveFrame(stream, 8, JPEG_SEQ_8, JPEG_METADATA);
    emitArmed(stream, 2);

    sendPointerClick(overlayButton(), 400, 300);

    expect(framesOfKind(stream, "pointer")).toEqual([
      expect.objectContaining({
        type: "down",
        castSequence: 8,
        viewportEpoch: null,
      }),
      expect.objectContaining({
        type: "up",
        castSequence: 8,
        viewportEpoch: null,
      }),
    ]);
  });

  // Last in the file: the native read, once installed, stays for the file.
  it("pastes the text the native read returns and never reads through the web clipboard", async () => {
    const nativeRead = vi.fn(() => Promise.resolve("from the app"));
    setNativeClipboardTextRead(nativeRead);
    const webRead = vi.fn(() => Promise.resolve("from the web"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: webRead },
    });
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    renderInputTile();
    const stream = liveStream();
    armPeekTile(stream);
    emitMirroredField(stream);
    imeInput().focus();
    let signalTextEdit: () => void = () => {};
    const textEditSent = new Promise<void>((resolve) => {
      signalTextEdit = resolve;
    });
    const deliver = stream.sendClientFrame.bind(stream);
    vi.spyOn(stream, "sendClientFrame").mockImplementation((frame, payload) => {
      deliver(frame, payload);
      if (frame.kind === "textEdit") signalTextEdit();
    });

    fireEvent.click(screen.getByRole("button", { name: "Paste" }));

    await textEditSent;
    expect(framesOfKind(stream, "textEdit")).toMatchObject([
      { kind: "textEdit", text: "from the app" },
    ]);
    expect(nativeRead).toHaveBeenCalledTimes(1);
    expect(webRead).not.toHaveBeenCalled();
  });
});
