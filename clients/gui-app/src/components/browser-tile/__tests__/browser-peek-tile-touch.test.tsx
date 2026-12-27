import "../../../../__tests__/test-browser-apis";
import {
  hostDirectoryEntryModule,
  hostStreamClientForModule,
  runnerOpenExternalLinkModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
} from "@/components/browser-tile/__tests__/browser-peek-tile-module-mocks";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  screen,
} from "@testing-library/react";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CURRENT_SCREENCAST_LINE,
  FakeStreamClient,
  PEEK_NODE,
  liveStream as fixtureLiveStream,
  type FakeStreamSession,
  ScreencastLineStreamClient,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import { BrowserPeekTile } from "@/components/browser-tile/browser-peek-tile";
import {
  BROWSER_SCREENCAST_CHANNEL_TOUCH_MINOR,
  BROWSER_SCREENCAST_NATIVE_INPUT_MINOR,
  browserScreencastClientFrameSchema,
  type BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import type { BrowserViewportState } from "@traycer/protocol/host/browser/viewport";
import { browserTabId } from "@/lib/browser-tab-identity";
import { getMobileAppPlatform, setMobileAppPlatform } from "@/lib/mobile-app";
import { setNativeKeyboardSnapshot } from "@/lib/native-keyboard";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";

const hookState = vi.hoisted(() => ({
  streamClient: null as FakeStreamClient | null,
  visible: true,
}));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => true,
  isCoarsePointer: () => true,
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

function liveStream(): FakeStreamSession {
  return fixtureLiveStream(hookState);
}

function overlayButton(): HTMLElement {
  return screen.getByRole("button", { name: "Browser screencast controls" });
}

function imeInput(): HTMLTextAreaElement {
  const input = screen.getByRole("textbox", { name: "Browser IME input" });
  if (!(input instanceof HTMLTextAreaElement))
    throw new Error("Expected the browser IME textarea");
  return input;
}

function viewportScrollAndFrame(): {
  readonly scroll: HTMLDivElement;
} {
  const image = screen.getByAltText<HTMLImageElement>("Browser screencast");
  const scroll = image.closest("div.overflow-auto");
  const frame = image.closest("div.shrink-0");
  if (!(scroll instanceof HTMLDivElement))
    throw new Error("expected the browser viewport scroller");
  if (!(frame instanceof HTMLDivElement))
    throw new Error("expected the painted browser frame");
  vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 400),
  );
  vi.spyOn(frame, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, -scroll.scrollTop, 800, 600),
  );
  return { scroll };
}

type BrowserTextFieldFrame = Extract<
  BrowserScreencastServerFrame,
  { kind: "textField" }
>;

function browserTextFieldFrame(
  rect: BrowserTextFieldFrame["rect"],
  caret: BrowserTextFieldFrame["caret"],
): BrowserTextFieldFrame {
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
    rect,
    caret,
    appliedSeq: 0,
    refusedSeq: null,
    sampleSeq: 1,
  };
}

function pointerFrames(
  stream: FakeStreamSession,
  type: string,
): Array<Record<string, unknown>> {
  return stream.sentFrames.filter(
    (frame) => frame.kind === "pointer" && frame.type === type,
  );
}

function touchInit(input: {
  readonly clientX: number;
  readonly clientY: number;
  readonly buttons: number;
}): Record<string, unknown> {
  return {
    pointerId: 3,
    pointerType: "touch",
    clientX: input.clientX,
    clientY: input.clientY,
    button: 0,
    buttons: input.buttons,
    detail: 0,
  };
}

/** A finger on the page while another one rests elsewhere in the app. */
function besideRestingFinger(input: {
  readonly pointerId: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly buttons: number;
}): Record<string, unknown> {
  return {
    ...touchInit(input),
    pointerId: input.pointerId,
    isPrimary: false,
  };
}

function mouseInit(input: {
  readonly clientX: number;
  readonly clientY: number;
  readonly buttons: number;
}): Record<string, unknown> {
  return {
    pointerId: 1,
    pointerType: "mouse",
    clientX: input.clientX,
    clientY: input.clientY,
    button: 0,
    buttons: input.buttons,
    detail: 0,
  };
}

function presentLiveFrame(stream: FakeStreamSession): void {
  act(() => {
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
    stream.emit(
      {
        kind: "frame",
        hasBinaryPayload: true,
        sequence: 7,
        metadata: {
          offsetTop: 0,
          pageScaleFactor: 1,
          deviceWidth: 800,
          deviceHeight: 600,
          scrollOffsetX: 0,
          scrollOffsetY: 0,
          timestamp: 1,
        },
      },
      JPEG_SEQ_7,
    );
  });
  const image = screen.getByAltText<HTMLImageElement>("Browser screencast");
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 600),
  );
  fireEvent.load(image);
}

function mountTile(): FakeStreamSession {
  renderPeekTile(
    <BrowserPeekTile
      scope={{ kind: "epic", epicId: "epic-1" }}
      visible={hookState.visible}
      onConvertToPip={() => {}}
      onRequestNewTab={null}
      onRequestCloseTab={null}
      node={PEEK_NODE}
      completeMeans="ended"
    />,
  );
  return liveStream();
}

function paintTile(stream: FakeStreamSession): void {
  presentLiveFrame(stream);
  const negotiatedLine = stream.negotiatedSchemaVersion;
  if (
    negotiatedLine?.major === 2 &&
    negotiatedLine.minor >= BROWSER_SCREENCAST_NATIVE_INPUT_MINOR
  ) {
    act(() => {
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: false },
        null,
      );
    });
  }
}

function renderTile(): FakeStreamSession {
  const stream = mountTile();
  paintTile(stream);
  return stream;
}

interface NativeTouchTileOptions {
  readonly fitOwnerId?: string | null;
  readonly openedBy?: "user" | "agent";
  readonly reportViewport?: BrowserSessionsState["reportViewport"];
  readonly setViewport?: BrowserSessionsState["setViewport"];
  readonly applied?: { readonly width: number; readonly height: number };
  readonly agentDriven?: boolean;
}

function appliedTouchSessions(
  options: NativeTouchTileOptions,
): BrowserSessionsState {
  const viewerId = JSON.stringify([browserTabId(), PEEK_NODE.instanceId]);
  const viewport: BrowserViewportState = {
    sessionId: PEEK_NODE.sessionId,
    tabId: PEEK_NODE.tabId,
    intent: { mode: "fit" },
    applied: {
      width: options.applied?.width ?? 800,
      height: options.applied?.height ?? 600,
      dpr: 1,
    },
    revision: options.applied === undefined ? 1 : 2,
    source: "user",
    fitOwnerId:
      options.fitOwnerId === undefined ? viewerId : options.fitOwnerId,
    touch: true,
  };
  return {
    supportsNativeBrowserShape: true,
    viewports: { [PEEK_NODE.tabId]: viewport },
    setViewport: options.setViewport ?? (() => Promise.resolve()),
    reportViewport: options.reportViewport ?? (() => undefined),
    hostId: PEEK_NODE.hostId,
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: false,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: () => {
      throw new Error("not used");
    },
    connectionGeneration: 1,
    items: [
      sessionInfo({
        sessionId: PEEK_NODE.sessionId,
        openedBy: options.openedBy ?? "agent",
        hostId: PEEK_NODE.hostId,
        tabs: [
          tabInfo({
            tabId: PEEK_NODE.tabId,
            agentDriven: options.agentDriven === true,
          }),
        ],
      }),
    ],
    errorMessage: null,
    retry: () => undefined,
    openTab: () => Promise.reject(new Error("unused")),
    prepareOpenTab: () => {
      throw new Error("unused");
    },
    closeTab: () => Promise.resolve(),
    attachTab: () => Promise.resolve(),
    moveTab: () => Promise.resolve(),
  };
}

function mountNativeTouchTile(
  line: { readonly major: number; readonly minor: number },
  sessions: BrowserSessionsState,
): FakeStreamSession {
  hookState.streamClient = new ScreencastLineStreamClient(true, line);
  renderPeekTile(
    <BrowserSessionsContext.Provider value={sessions}>
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={PEEK_NODE}
        completeMeans="ended"
      />
    </BrowserSessionsContext.Provider>,
  );
  return liveStream();
}

function renderNativeTouchTile(
  line: { readonly major: number; readonly minor: number },
  options: NativeTouchTileOptions,
): FakeStreamSession {
  const stream = mountNativeTouchTile(line, appliedTouchSessions(options));
  presentLiveFrame(stream);
  return stream;
}

/**
 * Paints a further frame of the page scrolled on, which advances the
 * presented sequence and moves what lies under any earlier press.
 */
function paintNextFrame(stream: FakeStreamSession, sequence: number): void {
  act(() => {
    stream.emit(
      {
        kind: "frame",
        hasBinaryPayload: true,
        sequence,
        metadata: {
          offsetTop: 0,
          pageScaleFactor: 1,
          deviceWidth: 800,
          deviceHeight: 600,
          scrollOffsetX: 0,
          scrollOffsetY: 40 * (sequence - 7),
          timestamp: 2,
        },
      },
      new Uint8Array([9, 9, 9]),
    );
  });
  fireEvent.load(screen.getByAltText<HTMLImageElement>("Browser screencast"));
}

function emitArmed(stream: FakeStreamSession): void {
  act(() => {
    stream.emit({ kind: "armed", hasBinaryPayload: false, armEpoch: 1 }, null);
  });
}

function insertTextEvent(data: string): InputEvent {
  return new InputEvent("input", {
    bubbles: true,
    cancelable: true,
    inputType: "insertText",
    data,
  });
}

function tapAt(button: HTMLElement, clientX: number, clientY: number): void {
  fireEvent.pointerDown(button, touchInit({ clientX, clientY, buttons: 1 }));
  fireEvent.pointerUp(button, touchInit({ clientX, clientY, buttons: 0 }));
}

// A lift within 50 ms of the move keeps the swipe's momentum. The next
// tap then stops the fling instead of pressing the page.
function queueSwipeThenTap(restMs: number): FakeStreamSession {
  vi.useFakeTimers({
    toFake: [
      "Date",
      "performance",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "setTimeout",
      "clearTimeout",
    ],
  });
  const stream = renderTile();
  const button = overlayButton();
  fireEvent.pointerDown(
    button,
    touchInit({ clientX: 400, clientY: 400, buttons: 1 }),
  );
  vi.advanceTimersByTime(16);
  fireEvent.pointerMove(
    button,
    touchInit({ clientX: 400, clientY: 340, buttons: 1 }),
  );
  vi.advanceTimersByTime(restMs);
  fireEvent.pointerUp(
    button,
    touchInit({ clientX: 400, clientY: 340, buttons: 0 }),
  );
  tapAt(button, 300, 300);
  return stream;
}

function mouseClickAt(
  button: HTMLElement,
  clientX: number,
  clientY: number,
): void {
  fireEvent.pointerDown(button, mouseInit({ clientX, clientY, buttons: 1 }));
  fireEvent.pointerUp(button, mouseInit({ clientX, clientY, buttons: 0 }));
}

/**
 * Clicks and committed text in the order the wire carried them. One pass over
 * `sentFrames`, so a text frame cannot hide between two per-kind lists.
 */
function clickAndTextOrder(stream: FakeStreamSession): string[] {
  const marks: string[] = [];
  for (const frame of stream.sentFrames) {
    if (
      frame.kind === "pointer" &&
      (frame.type === "down" || frame.type === "up")
    ) {
      marks.push(
        `${frame.type}:${String(frame.normalizedX)},${String(frame.normalizedY)}`,
      );
    } else if (frame.kind === "insertText") {
      marks.push(`text:${String(frame.text)}`);
    }
  }
  return marks;
}

/** The frames each press went out naming, in order. */
function pressStamps(stream: FakeStreamSession): unknown[] {
  return pointerFrames(stream, "down").map((frame) => frame.castSequence);
}

function keyboardFrames(
  stream: FakeStreamSession,
): Array<Record<string, unknown>> {
  return stream.sentFrames.filter((frame) => frame.kind === "keyboard");
}

function emitArmedAt(stream: FakeStreamSession, armEpoch: number): void {
  act(() => {
    stream.emit({ kind: "armed", hasBinaryPayload: false, armEpoch }, null);
  });
}

function emitRevoked(
  stream: FakeStreamSession,
  armEpoch: number,
  cause: "stolen" | "denied",
): void {
  act(() => {
    stream.emit(
      { kind: "revoked", hasBinaryPayload: false, armEpoch, cause },
      null,
    );
  });
}

function armEpochs(stream: FakeStreamSession): number[] {
  const epochs: number[] = [];
  for (const frame of stream.sentFrames) {
    if (frame.kind === "arm" && typeof frame.armEpoch === "number") {
      epochs.push(frame.armEpoch);
    }
  }
  return epochs;
}

/**
 * The IME keeps focus after another device takes control, and the tile is
 * unarmed. Epoch 1 has already been granted and stolen.
 */
function leaveImeFocusedAfterSteal(stream: FakeStreamSession): {
  readonly button: HTMLElement;
  readonly ime: HTMLElement;
} {
  const button = overlayButton();
  const ime = imeInput();
  act(() => button.focus());
  expect(document.activeElement).toBe(ime);
  expect(armEpochs(stream)).toEqual([1]);
  emitArmedAt(stream, 1);
  emitRevoked(stream, 1, "stolen");
  expect(document.activeElement).toBe(ime);
  return { button, ime };
}

function pastePlain(target: HTMLElement, text: string): void {
  fireEvent.paste(target, {
    clipboardData: {
      files: [],
      items: [],
      types: ["text/plain"],
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  });
}

/** Press and release with `between` while the finger is down. */
function tapWithGap(
  button: HTMLElement,
  clientX: number,
  clientY: number,
  between: () => void,
): void {
  fireEvent.pointerDown(button, touchInit({ clientX, clientY, buttons: 1 }));
  between();
  fireEvent.pointerUp(button, touchInit({ clientX, clientY, buttons: 0 }));
}

/**
 * The phone's own arm path: the press itself asks for control, and nothing has
 * touched the hidden IME input yet - which is what lets these tests observe
 * whether the gesture ends up focusing it.
 */
function armViaTouchDown(
  stream: FakeStreamSession,
  clientX: number,
  clientY: number,
): void {
  fireEvent.pointerDown(
    overlayButton(),
    touchInit({ clientX, clientY, buttons: 1 }),
  );
  emitArmed(stream);
}

describe("BrowserPeekTile touch translation", () => {
  const originalPlatform = getMobileAppPlatform();
  beforeEach(() => {
    hookState.visible = true;
    hookState.streamClient = new ScreencastLineStreamClient(
      true,
      CURRENT_SCREENCAST_LINE,
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    DeliverableResizeObserver.instances.clear();
    setMobileAppPlatform(originalPlatform);
    setNativeKeyboardSnapshot({ open: false, transitioning: false }, 0);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("never scrolls from a translated contact begun under the first-picture spinner", async () => {
    vi.useFakeTimers();
    const stream = mountTile();
    const button = overlayButton();
    const finger = (clientY: number, buttons: number) => ({
      ...touchInit({ clientX: 400, clientY, buttons }),
      isPrimary: true,
    });
    expect(screen.getByTestId("screencast-connecting")).toBeTruthy();
    fireEvent.pointerDown(button, finger(400, 1));
    // Grant any request the covered down made, so queued scrolls are observable.
    if (stream.sentFrames.some((frame) => frame.kind === "arm"))
      emitArmed(stream);
    paintTile(stream);
    expect(screen.queryByTestId("screencast-connecting")).toBeNull();
    fireEvent.pointerUp(button, finger(300, 0));
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "pointer"),
    ).toEqual([]);
    expect(stream.sentFrames.some((frame) => frame.kind === "arm")).toBe(false);

    fireEvent.pointerDown(button, finger(400, 1));
    emitArmed(stream);
    fireEvent.pointerUp(button, finger(300, 0));
    expect(pointerFrames(stream, "wheel")).toMatchObject([{ deltaY: 100 }]);
  });

  it("turns a finger drag into wheel frames instead of a mouse drag", () => {
    const stream = renderTile();
    armViaTouchDown(stream, 400, 400);
    const button = overlayButton();

    // Past the slop, then a second move that scrolls from there.
    fireEvent.pointerMove(
      button,
      touchInit({ clientX: 400, clientY: 380, buttons: 1 }),
    );
    fireEvent.pointerMove(
      button,
      touchInit({ clientX: 400, clientY: 350, buttons: 1 }),
    );
    fireEvent.pointerUp(
      button,
      touchInit({ clientX: 400, clientY: 350, buttons: 0 }),
    );

    const wheels = pointerFrames(stream, "wheel");
    expect(wheels).toHaveLength(2);
    // Dragging the finger UP scrolls the page DOWN, so the deltas are the
    // negated finger travel.
    expect(wheels[0].deltaY).toBe(20);
    expect(wheels[1].deltaY).toBe(30);
    expect(wheels.every((frame) => frame.deltaX === 0)).toBe(true);
    // The synthesized wheel must not claim a held button, which the page would
    // read as a selection drag.
    expect(wheels.every((frame) => frame.buttons === 0)).toBe(true);
    expect(pointerFrames(stream, "down")).toHaveLength(0);
    expect(pointerFrames(stream, "up")).toHaveLength(0);
    expect(pointerFrames(stream, "move")).toHaveLength(0);
  });

  it("turns a finger tap into a click", () => {
    const stream = renderTile();
    armViaTouchDown(stream, 400, 300);
    const button = overlayButton();

    // Inside the slop: a finger is never perfectly still.
    fireEvent.pointerMove(
      button,
      touchInit({ clientX: 403, clientY: 302, buttons: 1 }),
    );
    fireEvent.pointerUp(
      button,
      touchInit({ clientX: 403, clientY: 302, buttons: 0 }),
    );

    expect(pointerFrames(stream, "wheel")).toHaveLength(0);
    const downs = pointerFrames(stream, "down");
    const ups = pointerFrames(stream, "up");
    expect(downs).toHaveLength(1);
    expect(ups).toHaveLength(1);
    expect(downs[0].button).toBe("left");
    expect(ups[0].button).toBe("left");
    expect(document.activeElement).toBe(imeInput());
  });

  it("sends native touch frames only for applied touch on a negotiated minor", () => {
    const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {});
    const overlay = overlayButton();
    fireEvent.pointerDown(overlay, {
      ...touchInit({ clientX: 400, clientY: 300, buttons: 1 }),
      isPrimary: true,
    });
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });
    fireEvent.pointerUp(
      overlay,
      touchInit({ clientX: 400, clientY: 300, buttons: 0 }),
    );

    expect(pointerFrames(stream, "touchStart")).toHaveLength(1);
    expect(pointerFrames(stream, "touchEnd")).toHaveLength(1);
    expect(pointerFrames(stream, "down")).toHaveLength(0);
    expect(pointerFrames(stream, "up")).toHaveLength(0);
  });

  it("loses a native press sent behind its arm when another viewer takes control before the grant", () => {
    const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {});
    const overlay = overlayButton();
    const finger = {
      ...touchInit({ clientX: 400, clientY: 300, buttons: 1 }),
      isPrimary: true,
    };
    fireEvent.pointerDown(overlay, finger);

    expect(pointerFrames(stream, "touchStart")).toMatchObject([
      { armEpoch: 1, seq: 0 },
    ]);

    emitRevoked(stream, 1, "stolen");
    fireEvent.pointerMove(overlay, { ...finger, clientY: 360 });
    fireEvent.pointerUp(overlay, { ...finger, buttons: 0, clientY: 360 });
    fireEvent(imeInput(), insertTextEvent("typed after the lost press"));
    emitArmedAt(stream, 2);

    expect(
      stream.sentFrames.flatMap((frame) =>
        frame.kind === "pointer" ? [frame.type] : [],
      ),
    ).toEqual(["touchStart"]);
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "insertText"),
    ).toEqual([]);

    fireEvent.pointerDown(overlay, finger);

    expect(pointerFrames(stream, "touchStart")).toMatchObject([
      { armEpoch: 1, seq: 0 },
      { armEpoch: 2, seq: 0 },
    ]);
  });

  it("sends no move for a native lift that lands behind the finger's last move", () => {
    const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {});
    const overlay = overlayButton();
    fireEvent.pointerDown(overlay, {
      ...touchInit({ clientX: 400, clientY: 300, buttons: 1 }),
      isPrimary: true,
    });
    emitArmed(stream);
    for (const clientY of [340, 380, 420])
      fireEvent.pointerMove(overlay, {
        ...touchInit({ clientX: 400, clientY, buttons: 1 }),
        isPrimary: true,
      });
    fireEvent.pointerUp(overlay, {
      ...touchInit({ clientX: 400, clientY: 417, buttons: 0 }),
      isPrimary: true,
    });

    expect(
      stream.sentFrames.flatMap((frame) =>
        frame.kind === "pointer" ? [frame.type] : [],
      ),
    ).toEqual([
      "touchStart",
      "touchMove",
      "touchMove",
      "touchMove",
      "touchEnd",
    ]);
  });

  it("sends the lift's point as a move for a native press that sent no move", () => {
    const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {});
    const overlay = overlayButton();
    fireEvent.pointerDown(overlay, {
      ...touchInit({ clientX: 400, clientY: 300, buttons: 1 }),
      isPrimary: true,
    });
    emitArmed(stream);
    fireEvent.pointerUp(overlay, {
      ...touchInit({ clientX: 405, clientY: 300, buttons: 0 }),
      isPrimary: true,
    });

    const frames = stream.sentFrames.flatMap((frame) =>
      frame.kind === "pointer"
        ? [[frame.type, frame.normalizedX, frame.normalizedY] as const]
        : [],
    );
    expect(frames.map(([type]) => type)).toEqual([
      "touchStart",
      "touchMove",
      "touchEnd",
    ]);
    expect(frames[1]?.slice(1)).toEqual(frames[2]?.slice(1));
    expect(frames[1]?.slice(1)).not.toEqual(frames[0]?.slice(1));
  });

  it("sends a drag made while another finger rests elsewhere in the app", () => {
    const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {});
    const overlay = overlayButton();
    const finger = (clientY: number, buttons: number) =>
      besideRestingFinger({ pointerId: 4, clientX: 400, clientY, buttons });
    fireEvent.pointerDown(overlay, finger(300, 1));
    emitArmed(stream);
    fireEvent.pointerMove(overlay, finger(360, 1));
    fireEvent.pointerUp(overlay, finger(360, 0));

    expect(
      stream.sentFrames.flatMap((frame) =>
        frame.kind === "pointer" ? [frame.type] : [],
      ),
    ).toEqual(["touchStart", "touchMove", "touchEnd"]);
  });

  it("sends a tap made while another finger rests elsewhere in the app", () => {
    const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {});
    const overlay = overlayButton();
    const finger = (buttons: number) =>
      besideRestingFinger({
        pointerId: 4,
        clientX: 400,
        clientY: 300,
        buttons,
      });
    fireEvent.pointerDown(overlay, finger(1));
    emitArmed(stream);
    fireEvent.pointerUp(overlay, finger(0));

    expect(
      stream.sentFrames.flatMap((frame) =>
        frame.kind === "pointer" ? [frame.type] : [],
      ),
    ).toEqual(["touchStart", "touchEnd"]);
  });

  it("sends both fingers of a pinch made while another finger rests elsewhere in the app", () => {
    const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {});
    const overlay = overlayButton();
    const finger = (pointerId: number, clientX: number, buttons: number) =>
      besideRestingFinger({ pointerId, clientX, clientY: 300, buttons });
    fireEvent.pointerDown(overlay, finger(10, 300, 1));
    emitArmed(stream);
    fireEvent.pointerDown(overlay, finger(11, 500, 1));
    fireEvent.pointerMove(overlay, finger(10, 200, 1));
    fireEvent.pointerMove(overlay, finger(11, 600, 1));
    fireEvent.pointerUp(overlay, finger(10, 200, 0));
    fireEvent.pointerUp(overlay, finger(11, 600, 0));

    const [first, second] = pointerFrames(stream, "touchStart").map(
      (frame) => frame.touchId,
    );
    expect(second).not.toBe(first);
    for (const type of ["touchStart", "touchMove", "touchEnd"])
      expect(pointerFrames(stream, type).map((frame) => frame.touchId)).toEqual(
        [first, second],
      );
  });

  it.each(["pointerUp", "pointerCancel"] as const)(
    "sends the next finger beside a resting one after the one before it ended by %s",
    (ending) => {
      const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {});
      const overlay = overlayButton();
      const finger = (pointerId: number, buttons: number) =>
        besideRestingFinger({
          pointerId,
          clientX: 400,
          clientY: 300,
          buttons,
        });
      fireEvent.pointerDown(overlay, finger(4, 1));
      emitArmed(stream);
      fireEvent[ending](overlay, finger(4, 0));
      fireEvent.pointerDown(overlay, finger(5, 1));

      expect(pointerFrames(stream, "touchStart")).toHaveLength(2);
    },
  );

  it("takes its window listeners for lifts off when it unmounts with a finger still down", () => {
    renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {});
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    const liftListeners = (calls: typeof added.mock.calls) =>
      calls.filter(
        ([type]) => type === "pointerup" || type === "pointercancel",
      );
    fireEvent.pointerDown(
      overlayButton(),
      besideRestingFinger({
        pointerId: 4,
        clientX: 400,
        clientY: 300,
        buttons: 1,
      }),
    );
    const listening = liftListeners(added.mock.calls);
    expect(listening.map(([type]) => type)).toEqual([
      "pointerup",
      "pointercancel",
    ]);

    cleanup();

    expect(liftListeners(removed.mock.calls)).toEqual(
      expect.arrayContaining(listening),
    );
  });

  it("notes a tap beside a resting finger as lost while the page cannot take it", () => {
    const stream = mountNativeTouchTile(
      CURRENT_SCREENCAST_LINE,
      appliedTouchSessions({}),
    );
    const overlay = overlayButton();
    const finger = (pointerId: number, buttons: number) =>
      besideRestingFinger({
        pointerId,
        clientX: 400,
        clientY: 300,
        buttons,
      });
    expect(screen.getByTestId("screencast-connecting")).toBeTruthy();
    fireEvent.pointerDown(overlay, finger(4, 1));
    presentLiveFrame(stream);
    fireEvent.pointerUp(overlay, finger(4, 0));
    fireEvent(imeInput(), insertTextEvent("after the lost tap"));
    emitArmed(stream);

    expect(
      stream.sentFrames.filter((frame) => frame.kind === "insertText"),
    ).toEqual([]);
  });

  it("sends a tap beside a resting finger after a pinch zoomed only the picture", async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    // The agent holds the size, and this host lets a person use the page too.
    const stream = mountNativeTouchTile(CURRENT_SCREENCAST_LINE, {
      ...appliedTouchSessions({ fitOwnerId: null, agentDriven: true }),
      supportsSharedAgentInput: true,
    });
    presentLiveFrame(stream);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    const gate = overlayButton();
    const image = screen.getByAltText("Browser screencast");
    const frame = image.closest("div.shrink-0");
    // The pinch captures both fingers here, so their lifts arrive here too.
    const pinchCapture = image.closest("div.overflow-auto")?.parentElement;
    if (!(frame instanceof HTMLDivElement) || !pinchCapture)
      throw new Error("expected the painted native preview frame");
    const before = frame.style.width;
    const finger = (pointerId: number, clientX: number, buttons: number) =>
      besideRestingFinger({ pointerId, clientX, clientY: 100, buttons });

    fireEvent.pointerDown(gate, finger(10, 100, 1));
    emitArmed(stream);
    fireEvent.pointerDown(gate, finger(11, 200, 1));
    fireEvent.lostPointerCapture(gate, finger(10, 100, 1));
    fireEvent.pointerMove(pinchCapture, finger(11, 300, 1));
    fireEvent.pointerUp(pinchCapture, finger(10, 100, 0));
    fireEvent.pointerUp(pinchCapture, finger(11, 300, 0));
    expect(frame.style.width).not.toBe(before);
    fireEvent.pointerDown(gate, finger(12, 400, 1));
    fireEvent.pointerUp(gate, finger(12, 400, 0));

    expect(
      stream.sentFrames.flatMap((sent) =>
        sent.kind === "pointer" ? [sent.type] : [],
      ),
    ).toEqual(["touchStart", "touchCancel", "touchStart", "touchEnd"]);
  });

  it("keeps an agent-held preview pinch local to its painted frame", async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {
      fitOwnerId: null,
      agentDriven: true,
      reportViewport,
      setViewport,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    reportViewport.mockClear();
    const gate = overlayButton();
    const frame = screen
      .getByAltText("Browser screencast")
      .closest("div.shrink-0");
    if (!(frame instanceof HTMLDivElement))
      throw new Error("expected the painted native preview frame");
    const before = { width: frame.style.width, height: frame.style.height };

    fireEvent.pointerDown(gate, {
      ...touchInit({ clientX: 100, clientY: 100, buttons: 1 }),
      pointerId: 10,
      isPrimary: true,
    });
    fireEvent.pointerDown(gate, {
      ...touchInit({ clientX: 200, clientY: 100, buttons: 1 }),
      pointerId: 11,
      isPrimary: false,
    });
    fireEvent.pointerMove(gate, {
      ...touchInit({ clientX: 300, clientY: 100, buttons: 1 }),
      pointerId: 11,
      isPrimary: false,
    });
    fireEvent.pointerUp(gate, {
      ...touchInit({ clientX: 100, clientY: 100, buttons: 0 }),
      pointerId: 10,
      isPrimary: true,
    });
    fireEvent.pointerUp(gate, {
      ...touchInit({ clientX: 300, clientY: 100, buttons: 0 }),
      pointerId: 11,
      isPrimary: false,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    expect({
      width: frame.style.width,
      height: frame.style.height,
    }).not.toEqual(before);
    expect(setViewport).not.toHaveBeenCalled();
    expect(reportViewport.mock.calls.filter(([input]) => input.claim)).toEqual(
      [],
    );
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "pointer"),
    ).toEqual([]);
    expect(keyboardFrames(stream)).toEqual([]);
  });

  it("does not magnify the picture for an ordinary tab another viewer holds", async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    // Open without claiming Fit so the other viewer still holds an uncovered layout.
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {
      fitOwnerId: "other-viewer",
      openedBy: "user",
      setViewport,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    focus.mockRestore();
    expect(screen.queryByTestId("screencast-connecting")).toBeNull();
    expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
    const target = overlayButton();
    const frame = screen
      .getByAltText("Browser screencast")
      .closest("div.shrink-0");
    if (!(frame instanceof HTMLDivElement))
      throw new Error("expected the painted native preview frame");
    const before = { width: frame.style.width, height: frame.style.height };

    for (const [pointerId, clientX] of [
      [10, 100],
      [11, 200],
    ] as const) {
      fireEvent.pointerDown(target, {
        ...touchInit({ clientX, clientY: 100, buttons: 1 }),
        pointerId,
        isPrimary: pointerId === 10,
      });
    }
    emitArmed(stream);
    fireEvent.pointerMove(target, {
      ...touchInit({ clientX: 300, clientY: 100, buttons: 1 }),
      pointerId: 11,
      isPrimary: false,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    const starts = pointerFrames(stream, "touchStart");
    expect(starts).toHaveLength(2);
    expect(starts[0].touchId).not.toBe(starts[1].touchId);
    expect({
      width: frame.style.width,
      height: frame.style.height,
    }).toEqual(before);
    expect(setViewport).not.toHaveBeenCalled();
  });

  it("paints the next layout at its own size after a pinch while the agent held the size, as if no pinch had happened", async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    const nextLayout = { width: 500, height: 700 };
    const paintedSize = () => {
      const frame = screen
        .getByAltText("Browser screencast")
        .closest("div.shrink-0");
      if (!(frame instanceof HTMLDivElement))
        throw new Error("expected the painted native preview frame");
      return { width: frame.style.width, height: frame.style.height };
    };
    const tile = (options: NativeTouchTileOptions) => (
      <BrowserSessionsContext.Provider value={appliedTouchSessions(options)}>
        <BrowserPeekTile
          scope={{ kind: "epic", epicId: "epic-1" }}
          visible={hookState.visible}
          onConvertToPip={() => {}}
          onRequestNewTab={null}
          onRequestCloseTab={null}
          node={PEEK_NODE}
          completeMeans="ended"
        />
      </BrowserSessionsContext.Provider>
    );

    hookState.streamClient = new ScreencastLineStreamClient(
      true,
      CURRENT_SCREENCAST_LINE,
    );
    const fresh = renderPeekTile(
      tile({ fitOwnerId: null, agentDriven: true, applied: nextLayout }),
    );
    presentLiveFrame(liveStream());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    const expected = paintedSize();
    fresh.unmount();
    cleanup();

    hookState.streamClient = new ScreencastLineStreamClient(
      true,
      CURRENT_SCREENCAST_LINE,
    );
    const mounted = renderPeekTile(
      tile({ fitOwnerId: null, agentDriven: true }),
    );
    presentLiveFrame(liveStream());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    const initial = paintedSize();
    expect(initial).not.toEqual(expected);
    const gate = overlayButton();
    for (const [pointerId, clientX] of [
      [10, 100],
      [11, 200],
    ] as const) {
      fireEvent.pointerDown(gate, {
        ...touchInit({ clientX, clientY: 100, buttons: 1 }),
        pointerId,
        isPrimary: pointerId === 10,
      });
    }
    fireEvent.pointerMove(gate, {
      ...touchInit({ clientX: 300, clientY: 100, buttons: 1 }),
      pointerId: 11,
      isPrimary: false,
    });
    for (const [pointerId, clientX] of [
      [10, 100],
      [11, 300],
    ] as const) {
      fireEvent.pointerUp(gate, {
        ...touchInit({ clientX, clientY: 100, buttons: 0 }),
        pointerId,
        isPrimary: pointerId === 10,
      });
    }

    expect(paintedSize()).not.toEqual(initial);
    mounted.rerender(
      tile({ fitOwnerId: null, agentDriven: true, applied: nextLayout }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    expect(paintedSize()).toEqual(expected);
  });

  it.each([
    { label: "no field rect", rect: null, expectedPan: 116 },
    {
      label: "a retained field rect",
      rect: { x: 20, y: 500, width: 120, height: 32 },
      expectedPan: 148,
    },
  ])(
    "pans for $label during browser input, then clears the pan source on IME blur",
    ({ rect, expectedPan }) => {
      const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {});
      const { scroll } = viewportScrollAndFrame();
      const ime = imeInput();
      act(() => {
        stream.emit(
          { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
          null,
        );
      });

      const button = overlayButton();
      fireEvent.pointerDown(button, {
        ...touchInit({ clientX: 400, clientY: 500, buttons: 1 }),
        isPrimary: true,
      });
      expect(armEpochs(stream)).toEqual([1]);
      emitArmed(stream);
      fireEvent.pointerUp(
        button,
        touchInit({ clientX: 400, clientY: 500, buttons: 0 }),
      );
      expect(document.activeElement).toBe(ime);
      expect(pointerFrames(stream, "touchStart")).toHaveLength(1);
      expect(pointerFrames(stream, "touchEnd")).toHaveLength(1);
      act(() => stream.emit(browserTextFieldFrame(rect, null), null));

      act(() => {
        setNativeKeyboardSnapshot({ open: true, transitioning: false }, 280);
      });
      expect(scroll.scrollTop).toBe(expectedPan);

      const tile = screen.getByTestId(
        `browser-peek-tile-${PEEK_NODE.instanceId}`,
      );
      const editor = document.createElement("input");
      const tileContainer = tile.parentElement;
      if (tileContainer === null)
        throw new Error("expected the tile container");
      tileContainer.append(editor);
      act(() => {
        setNativeKeyboardSnapshot({ open: false, transitioning: false }, 0);
        editor.focus();
      });
      scroll.scrollTop = 0;
      act(() => {
        setNativeKeyboardSnapshot({ open: true, transitioning: false }, 280);
      });

      expect(document.activeElement).toBe(editor);
      expect(scroll.scrollTop).toBe(0);
      if (rect === null) {
        act(() => {
          setNativeKeyboardSnapshot({ open: false, transitioning: false }, 0);
          ime.focus();
        });
        act(() => {
          setNativeKeyboardSnapshot({ open: true, transitioning: false }, 280);
        });
        expect(document.activeElement).toBe(ime);
        expect(scroll.scrollTop).toBe(0);
      }
    },
  );

  it.each([
    { sample: "before", expectedPan: 136 },
    { sample: "after", expectedPan: 116 },
  ])(
    "pans as the iOS pane shrinks with the first field sample $sample the resize",
    ({ sample, expectedPan }) => {
      setMobileAppPlatform("ios");
      vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
        800,
      );
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
        600,
      );
      const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
      const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {
        reportViewport,
      });
      const { scroll } = viewportScrollAndFrame();
      let height = 600;
      vi.spyOn(scroll, "getBoundingClientRect").mockImplementation(
        () => new DOMRect(0, 0, 800, height),
      );
      act(() => {
        stream.emit(
          { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
          null,
        );
      });
      fireEvent.pointerDown(overlayButton(), {
        ...touchInit({ clientX: 400, clientY: 500, buttons: 1 }),
        isPrimary: true,
      });
      emitArmed(stream);
      fireEvent.pointerUp(
        overlayButton(),
        touchInit({ clientX: 400, clientY: 500, buttons: 0 }),
      );
      const field = { x: 360, y: 480, width: 120, height: 40 };
      if (sample === "before")
        act(() => stream.emit(browserTextFieldFrame(field, null), null));
      reportViewport.mockClear();
      act(() => {
        setNativeKeyboardSnapshot({ open: true, transitioning: true }, 200);
      });
      act(() => DeliverableResizeObserver.deliver());
      expect(scroll.scrollTop).toBe(0);
      height = 400;
      act(() => DeliverableResizeObserver.deliver());
      act(() => {
        setNativeKeyboardSnapshot({ open: true, transitioning: false }, 200);
      });
      expect(scroll.scrollTop).toBe(expectedPan);
      if (sample === "after")
        act(() => stream.emit(browserTextFieldFrame(field, null), null));
      expect(field.y + field.height - scroll.scrollTop).toBeLessThanOrEqual(
        height,
      );
      expect(document.activeElement).toBe(imeInput());
      expect(reportViewport).not.toHaveBeenCalled();
    },
  );

  it.each(["android", "ios"] as const)(
    "keeps the low field visible and focused through keyboard reveal on %s",
    (platform) => {
      setMobileAppPlatform(platform);
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
        800,
      );
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
        600,
      );
      const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
      const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {
        reportViewport,
      });
      const { scroll } = viewportScrollAndFrame();
      const ime = imeInput();
      act(() => {
        stream.emit(
          { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
          null,
        );
      });
      const field = { x: 360, y: 480, width: 120, height: 40 };
      fireEvent.pointerDown(overlayButton(), {
        ...touchInit({ clientX: 400, clientY: 500, buttons: 1 }),
        isPrimary: true,
      });
      emitArmed(stream);
      fireEvent.pointerUp(
        overlayButton(),
        touchInit({ clientX: 400, clientY: 500, buttons: 0 }),
      );
      act(() => stream.emit(browserTextFieldFrame(field, null), null));
      reportViewport.mockClear();
      act(() => {
        setNativeKeyboardSnapshot({ open: true, transitioning: false }, 280);
      });
      expect(document.activeElement).toBe(ime);
      const pan = scroll.scrollTop;
      expect(pan).toBeGreaterThan(0);
      if (platform === "ios") {
        ime.value = "x";
        fireEvent(ime, insertTextEvent("x"));
        expect(
          stream.sentFrames.filter((frame) => frame.kind === "textEdit"),
        ).toMatchObject([{ text: "x" }]);
      }
      // Only scroll ancestors move when the engine reveals the proxy at
      // their origin, after resize on Android or on insertion on iOS.
      if (scroll.contains(ime)) {
        scroll.scrollTop = 0;
        fireEvent.scroll(scroll);
      }
      expect(scroll.scrollTop).toBe(pan);
      expect(field.y + field.height - scroll.scrollTop).toBeLessThanOrEqual(
        scroll.getBoundingClientRect().height,
      );
      expect(document.activeElement).toBe(ime);
      expect(reportViewport).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      label:
        "a field taller than the visible area, with its caret below the keyboard",
      rect: { x: 20, y: 100, width: 120, height: 600 },
      caret: { x: 20, y: 550, width: 120, height: 20 },
      tapX: 400,
      expectedPan: 186,
    },
    {
      label:
        "a field taller than the visible area and no caret, from the tap inside it",
      rect: { x: 20, y: 100, width: 120, height: 600 },
      caret: null,
      tapX: 60,
      expectedPan: 116,
    },
    {
      label:
        "a field taller than the visible area and no caret, not at all for a tap beside it",
      rect: { x: 20, y: 100, width: 120, height: 600 },
      caret: null,
      tapX: 400,
      expectedPan: 0,
    },
    {
      label: "a field fully in view",
      rect: { x: 20, y: 100, width: 120, height: 32 },
      caret: { x: 20, y: 110, width: 120, height: 20 },
      tapX: 400,
      expectedPan: 0,
    },
  ])("pans to $label", ({ rect, caret, tapX, expectedPan }) => {
    const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {});
    const { scroll } = viewportScrollAndFrame();
    act(() => {
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
    });
    const button = overlayButton();
    fireEvent.pointerDown(button, {
      ...touchInit({ clientX: tapX, clientY: 500, buttons: 1 }),
      isPrimary: true,
    });
    emitArmed(stream);
    fireEvent.pointerUp(
      button,
      touchInit({ clientX: tapX, clientY: 500, buttons: 0 }),
    );
    act(() => stream.emit(browserTextFieldFrame(rect, caret), null));

    act(() => {
      setNativeKeyboardSnapshot({ open: true, transitioning: false }, 280);
    });

    expect(scroll.scrollTop).toBe(expectedPan);
  });

  it.each([
    "after the first finger is down",
    "after both fingers lift",
  ] as const)(
    "sends both fingers to the page for a native pinch and lifts each finger by itself when control is granted %s",
    (grant) => {
      const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {});
      const overlay = overlayButton();
      fireEvent.pointerDown(overlay, {
        ...touchInit({ clientX: 400, clientY: 300, buttons: 1 }),
        pointerId: 10,
        isPrimary: true,
      });
      if (grant === "after the first finger is down") emitArmed(stream);
      fireEvent.pointerDown(overlay, {
        ...touchInit({ clientX: 500, clientY: 300, buttons: 1 }),
        pointerId: 11,
        isPrimary: false,
      });
      fireEvent.pointerMove(overlay, {
        ...touchInit({ clientX: 600, clientY: 300, buttons: 1 }),
        pointerId: 11,
        isPrimary: false,
      });
      fireEvent.pointerUp(overlay, {
        ...touchInit({ clientX: 450, clientY: 325, buttons: 0 }),
        pointerId: 10,
        isPrimary: true,
      });
      fireEvent.pointerUp(overlay, {
        ...touchInit({ clientX: 600, clientY: 300, buttons: 0 }),
        pointerId: 11,
        isPrimary: false,
      });
      if (grant === "after both fingers lift") emitArmed(stream);

      const frames = stream.sentFrames.filter(
        (frame) => frame.kind === "pointer",
      );
      expect(frames.map((frame) => frame.type)).toEqual([
        "touchStart",
        "touchStart",
        "touchMove",
        "touchMove",
        "touchEnd",
        "touchEnd",
      ]);
      const [first, second] = frames.map((frame) => frame.touchId);
      expect(first).not.toBe(second);
      expect(frames.map((frame) => frame.touchId)).toEqual([
        first,
        second,
        second,
        first,
        first,
        second,
      ]);
      expect(pointerFrames(stream, "wheel")).toEqual([]);
    },
  );

  it.each([
    {
      host: "a current host, the first marked",
      line: CURRENT_SCREENCAST_LINE,
      marks: [true, undefined],
    },
    {
      host: "a 2.9 host, unmarked",
      line: { major: 2, minor: BROWSER_SCREENCAST_CHANNEL_TOUCH_MINOR },
      marks: [undefined, undefined],
    },
  ])(
    "sends two fingers' moves at the touchmove to $host",
    ({ line, marks }) => {
      const stream = renderNativeTouchTile(line, {});
      const overlay = overlayButton();
      const first = {
        ...touchInit({ clientX: 400, clientY: 300, buttons: 1 }),
        pointerId: 10,
        isPrimary: true,
      };
      const second = {
        ...touchInit({ clientX: 500, clientY: 300, buttons: 1 }),
        pointerId: 11,
        isPrimary: false,
      };
      fireEvent.pointerDown(overlay, first);
      emitArmed(stream);
      fireEvent.pointerDown(overlay, second);
      // One browser event: the `pointermove`s, then their `touchmove`.
      const sameEvent = (event: Event): Event => {
        Object.defineProperty(event, "timeStamp", { value: 500 });
        return event;
      };

      fireEvent(
        overlay,
        sameEvent(createEvent.pointerMove(overlay, { ...first, clientX: 320 })),
      );
      fireEvent(
        overlay,
        sameEvent(
          createEvent.pointerMove(overlay, { ...second, clientX: 600 }),
        ),
      );
      expect(pointerFrames(stream, "touchMove")).toEqual([]);
      fireEvent(overlay, sameEvent(createEvent.touchMove(overlay)));

      const moves = pointerFrames(stream, "touchMove");
      expect(moves.map((frame) => frame.normalizedX)).toEqual([0.4, 0.75]);
      expect(moves.map((frame) => frame.moreTouches)).toEqual(marks);
    },
  );

  it("maps negative iOS pointerIds to 0..31 wire touchIds across start, move, end and cancel", () => {
    const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {});
    const overlay = overlayButton();

    fireEvent.pointerDown(overlay, {
      ...touchInit({ clientX: 400, clientY: 300, buttons: 1 }),
      pointerId: -1073741824,
      isPrimary: true,
    });
    emitArmed(stream);
    fireEvent.pointerMove(overlay, {
      ...touchInit({ clientX: 400, clientY: 340, buttons: 1 }),
      pointerId: -1073741824,
      isPrimary: true,
    });
    fireEvent.pointerUp(overlay, {
      ...touchInit({ clientX: 400, clientY: 340, buttons: 0 }),
      pointerId: -1073741824,
      isPrimary: true,
    });

    fireEvent.pointerDown(overlay, {
      ...touchInit({ clientX: 420, clientY: 310, buttons: 1 }),
      pointerId: -42,
      isPrimary: true,
    });
    fireEvent.pointerCancel(overlay, {
      ...touchInit({ clientX: 420, clientY: 310, buttons: 0 }),
      pointerId: -42,
      isPrimary: true,
    });

    const frames = stream.sentFrames.filter(
      (frame) => frame.kind === "pointer",
    );
    expect(frames.map((frame) => frame.type)).toEqual([
      "touchStart",
      "touchMove",
      "touchEnd",
      "touchStart",
      "touchCancel",
    ]);
    for (const frame of frames) {
      expect(() =>
        browserScreencastClientFrameSchema.parse(frame),
      ).not.toThrow();
      expect(frame.touchId).toBeGreaterThanOrEqual(0);
      expect(frame.touchId).toBeLessThanOrEqual(31);
    }
    expect(frames[1]?.touchId).toBe(frames[0]?.touchId);
    expect(frames[2]?.touchId).toBe(frames[0]?.touchId);
    expect(frames[4]?.touchId).toBe(frames[3]?.touchId);
    expect(frames[3]?.touchId).not.toBe(frames[0]?.touchId);
  });

  it("wraps sequential Android pointerIds within 0..31 and skips a held finger's slot", () => {
    const stream = renderNativeTouchTile(CURRENT_SCREENCAST_LINE, {});
    const overlay = overlayButton();

    const sequentialIds: number[] = [];
    for (let i = 0; i < 36; i += 1) {
      const pointerId = 2 + i;
      fireEvent.pointerDown(overlay, {
        ...touchInit({ clientX: 400, clientY: 300, buttons: 1 }),
        pointerId,
        isPrimary: true,
      });
      if (i === 0) emitArmed(stream);
      fireEvent.pointerUp(overlay, {
        ...touchInit({ clientX: 400, clientY: 300, buttons: 0 }),
        pointerId,
        isPrimary: true,
      });
      const starts = pointerFrames(stream, "touchStart");
      const id = starts[starts.length - 1]?.touchId;
      if (typeof id !== "number")
        throw new Error("expected touchStart touchId");
      sequentialIds.push(id);
    }
    expect(sequentialIds).toHaveLength(36);
    for (let i = 0; i < sequentialIds.length; i += 1) {
      expect(sequentialIds[i]).toBeGreaterThanOrEqual(0);
      expect(sequentialIds[i]).toBeLessThanOrEqual(31);
      if (i > 0) expect(sequentialIds[i]).not.toBe(sequentialIds[i - 1]);
    }

    // Hold finger 1 while finger 2 taps 33 times: finger 1's slot must never be reused.
    fireEvent.pointerDown(overlay, {
      ...touchInit({ clientX: 300, clientY: 300, buttons: 1 }),
      pointerId: -500,
      isPrimary: true,
    });
    const heldId = pointerFrames(stream, "touchStart").at(-1)?.touchId;
    if (typeof heldId !== "number")
      throw new Error("expected held finger touchId");
    for (let i = 0; i < 33; i += 1) {
      const secondPointerId = 2147483000 + i;
      fireEvent.pointerDown(overlay, {
        ...touchInit({ clientX: 500, clientY: 300, buttons: 1 }),
        pointerId: secondPointerId,
        isPrimary: false,
      });
      const secondId = pointerFrames(stream, "touchStart").at(-1)?.touchId;
      expect(secondId).toBeGreaterThanOrEqual(0);
      expect(secondId).toBeLessThanOrEqual(31);
      expect(secondId).not.toBe(heldId);
      fireEvent.pointerUp(overlay, {
        ...touchInit({ clientX: 500, clientY: 300, buttons: 0 }),
        pointerId: secondPointerId,
        isPrimary: false,
      });
    }
    fireEvent.pointerUp(overlay, {
      ...touchInit({ clientX: 300, clientY: 300, buttons: 0 }),
      pointerId: -500,
      isPrimary: true,
    });
  });

  it("keeps the older fallback pinch from sending any input", () => {
    const stream = renderNativeTouchTile(
      {
        major: CURRENT_SCREENCAST_LINE.major,
        minor: BROWSER_SCREENCAST_NATIVE_INPUT_MINOR - 1,
      },
      {},
    );
    const overlay = overlayButton();
    fireEvent.pointerDown(overlay, {
      ...touchInit({ clientX: 400, clientY: 300, buttons: 1 }),
      pointerId: 10,
      isPrimary: true,
    });
    emitArmed(stream);
    fireEvent.pointerDown(overlay, {
      ...touchInit({ clientX: 500, clientY: 300, buttons: 1 }),
      pointerId: 11,
      isPrimary: false,
    });
    fireEvent.pointerMove(overlay, {
      ...touchInit({ clientX: 600, clientY: 300, buttons: 1 }),
      pointerId: 11,
      isPrimary: false,
    });
    fireEvent.pointerUp(overlay, {
      ...touchInit({ clientX: 450, clientY: 325, buttons: 0 }),
      pointerId: 10,
      isPrimary: true,
    });
    fireEvent.pointerUp(overlay, {
      ...touchInit({ clientX: 600, clientY: 300, buttons: 0 }),
      pointerId: 11,
      isPrimary: false,
    });

    expect(
      stream.sentFrames.filter((frame) => frame.kind === "pointer"),
    ).toEqual([]);
  });

  it("retires the pre-arm pinch without replaying its input under the older screencast fallback", () => {
    const line = {
      major: CURRENT_SCREENCAST_LINE.major,
      minor: BROWSER_SCREENCAST_NATIVE_INPUT_MINOR - 1,
    };

    const stream = renderNativeTouchTile(line, {});
    const overlay = overlayButton();
    fireEvent.pointerDown(overlay, {
      ...touchInit({ clientX: 400, clientY: 300, buttons: 1 }),
      pointerId: 10,
      isPrimary: true,
    });
    fireEvent.pointerMove(overlay, {
      ...touchInit({ clientX: 400, clientY: 260, buttons: 1 }),
      pointerId: 10,
      isPrimary: true,
    });
    fireEvent.wheel(overlay, {
      deltaX: 0,
      deltaY: 77,
      deltaMode: 0,
      clientX: 400,
      clientY: 300,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
    });
    fireEvent.pointerDown(overlay, {
      ...touchInit({ clientX: 500, clientY: 300, buttons: 1 }),
      pointerId: 11,
      isPrimary: false,
    });
    fireEvent.pointerMove(overlay, {
      ...touchInit({ clientX: 600, clientY: 300, buttons: 1 }),
      pointerId: 11,
      isPrimary: false,
    });
    fireEvent.pointerUp(overlay, {
      ...touchInit({ clientX: 400, clientY: 260, buttons: 0 }),
      pointerId: 10,
      isPrimary: true,
    });
    fireEvent.pointerUp(overlay, {
      ...touchInit({ clientX: 600, clientY: 300, buttons: 0 }),
      pointerId: 11,
      isPrimary: false,
    });

    emitArmed(stream);

    const orderedPointerFrames = stream.sentFrames.filter(
      (frame) => frame.kind === "pointer",
    );
    expect(orderedPointerFrames.map((frame) => frame.type)).toEqual(["wheel"]);
    expect(orderedPointerFrames[0]).toMatchObject({ deltaX: 0, deltaY: 77 });
  });

  it("keeps the wheel fallback when native touch was not negotiated", () => {
    const stream = renderNativeTouchTile(
      {
        major: CURRENT_SCREENCAST_LINE.major,
        minor: BROWSER_SCREENCAST_NATIVE_INPUT_MINOR - 1,
      },
      {},
    );
    const overlay = overlayButton();
    fireEvent.pointerDown(overlay, {
      ...touchInit({ clientX: 400, clientY: 400, buttons: 1 }),
      isPrimary: true,
    });
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });
    fireEvent.pointerMove(
      overlay,
      touchInit({ clientX: 400, clientY: 370, buttons: 1 }),
    );
    fireEvent.pointerUp(
      overlay,
      touchInit({ clientX: 400, clientY: 370, buttons: 0 }),
    );

    expect(pointerFrames(stream, "touchStart")).toHaveLength(0);
    expect(pointerFrames(stream, "touchEnd")).toHaveLength(0);
    expect(pointerFrames(stream, "wheel")).toHaveLength(1);
  });

  it("leaves the keyboard alone while a finger is scrolling", () => {
    const stream = renderTile();
    armViaTouchDown(stream, 400, 400);
    const button = overlayButton();

    fireEvent.pointerMove(
      button,
      touchInit({ clientX: 400, clientY: 300, buttons: 1 }),
    );
    fireEvent.pointerUp(
      button,
      touchInit({ clientX: 400, clientY: 300, buttons: 0 }),
    );

    // Focusing the hidden IME input is what raises a phone's keyboard, so a
    // scroll must not end in it.
    expect(document.activeElement).not.toBe(imeInput());
  });

  it("delivers a swipe that started before the host armed the tile", () => {
    const stream = renderTile();
    const button = overlayButton();

    // The whole gesture happens inside the arm round trip - the ordinary case
    // for a first swipe on a freshly-opened tile over a relay.
    fireEvent.pointerDown(
      button,
      touchInit({ clientX: 400, clientY: 400, buttons: 1 }),
    );
    fireEvent.pointerMove(
      button,
      touchInit({ clientX: 400, clientY: 370, buttons: 1 }),
    );
    fireEvent.pointerMove(
      button,
      touchInit({ clientX: 400, clientY: 340, buttons: 1 }),
    );
    fireEvent.pointerUp(
      button,
      touchInit({ clientX: 400, clientY: 340, buttons: 0 }),
    );
    expect(pointerFrames(stream, "wheel")).toHaveLength(0);

    emitArmed(stream);

    const wheels = pointerFrames(stream, "wheel");
    expect(wheels).toHaveLength(1);
    expect(wheels[0].deltaY).toBe(60);
    // A scroll is not a tap: no click may be synthesized from it.
    expect(pointerFrames(stream, "down")).toHaveLength(0);
  });

  it("replays a buffered swipe before the tap that followed it", () => {
    const stream = queueSwipeThenTap(51);
    emitArmed(stream);

    const ordered = stream.sentFrames
      .filter((frame) => frame.kind === "pointer")
      .map((frame) => frame.type);
    expect(ordered).toEqual(["wheel", "down", "up"]);
  });

  it("replays a buffered tap before the swipe that followed it", () => {
    const stream = renderTile();
    const button = overlayButton();

    // The mirror of the test above: tap FIRST, then swipe, both pre-arm.
    fireEvent.pointerDown(
      button,
      touchInit({ clientX: 300, clientY: 300, buttons: 1 }),
    );
    fireEvent.pointerUp(
      button,
      touchInit({ clientX: 300, clientY: 300, buttons: 0 }),
    );
    fireEvent.pointerDown(
      button,
      touchInit({ clientX: 400, clientY: 400, buttons: 1 }),
    );
    fireEvent.pointerMove(
      button,
      touchInit({ clientX: 400, clientY: 340, buttons: 1 }),
    );
    fireEvent.pointerUp(
      button,
      touchInit({ clientX: 400, clientY: 340, buttons: 0 }),
    );

    emitArmed(stream);

    const ordered = stream.sentFrames
      .filter((frame) => frame.kind === "pointer")
      .map((frame) => frame.type);
    expect(ordered).toEqual(["down", "up", "wheel"]);
  });

  it("keeps both pre-arm taps rather than dropping them as one gesture", () => {
    const stream = renderTile();
    const button = overlayButton();

    for (const [x, y] of [
      [300, 300],
      [100, 100],
    ]) {
      fireEvent.pointerDown(
        button,
        touchInit({ clientX: x, clientY: y, buttons: 1 }),
      );
      fireEvent.pointerUp(
        button,
        touchInit({ clientX: x, clientY: y, buttons: 0 }),
      );
    }

    emitArmed(stream);

    // Two taps far apart are two gestures. Neither may cancel the other.
    expect(pointerFrames(stream, "down")).toHaveLength(2);
    expect(pointerFrames(stream, "up")).toHaveLength(2);
  });

  it("sends a queued tap whose page scrolled under it on its own frame, after the scroll", () => {
    const stream = queueSwipeThenTap(51);

    // A new frame paints before the host answers the arm. The tap's
    // coordinates were normalized against the OLD frame, so it still names
    // that frame, for the host to refuse rather than click whatever moved
    // into that spot; a scroll delta is right whatever repainted underneath.
    paintNextFrame(stream, 8);
    emitArmed(stream);

    expect(pointerFrames(stream, "wheel")).toHaveLength(1);
    expect(pointerFrames(stream, "up")).toHaveLength(1);
    expect(pressStamps(stream)).toEqual([7]);
  });

  it("uses the tap after a queued fling to stop it without clicking", () => {
    const stream = queueSwipeThenTap(50);
    paintNextFrame(stream, 8);
    emitArmed(stream);

    expect(
      stream.sentFrames
        .filter((frame) => frame.kind === "pointer")
        .map((frame) => frame.type),
    ).toEqual(["wheel"]);
  });

  it("does not let a tap the page moved under inflate the next tap's click count", () => {
    const stream = renderTile();
    const button = overlayButton();

    // Tap 1 is queued against frame 7, then frame 8 paints, so tap 1 is stale:
    // it goes naming frame 7, which the host refuses. Tap 2, nearby and inside
    // the multi-click window, must therefore land as a FIRST click - the page
    // saw no first click to continue.
    const tapAt = (x: number, y: number): void => {
      fireEvent.pointerDown(
        button,
        touchInit({ clientX: x, clientY: y, buttons: 1 }),
      );
      fireEvent.pointerUp(
        button,
        touchInit({ clientX: x, clientY: y, buttons: 0 }),
      );
    };

    tapAt(400, 300);
    paintNextFrame(stream, 8);
    tapAt(401, 301);
    emitArmed(stream);

    expect(
      pointerFrames(stream, "down").map(({ castSequence, clickCount }) => [
        castSequence,
        clickCount,
      ]),
    ).toEqual([
      [7, 1],
      [8, 1],
    ]);

    // And the lost tap must not leave the counter primed either: a further
    // tap after arming is still a first click, not a third.
    tapAt(402, 302);
    expect(pointerFrames(stream, "down").at(-1)?.clickCount).toBe(1);
  });

  it("sends an armed tap whose page scrolled between press and release on its own frame, raising no keyboard", () => {
    const stream = renderTile();
    armViaTouchDown(stream, 400, 300);
    const button = overlayButton();
    // The press already happened above, against frame 7. Scroll the page
    // underneath the finger, then lift.
    paintNextFrame(stream, 8);
    fireEvent.pointerUp(
      button,
      touchInit({ clientX: 400, clientY: 300, buttons: 0 }),
    );

    // It goes naming frame 7, for the host to refuse, as the queued path
    // sends the identical situation: the answer must not depend on whether
    // the host had answered the arm yet.
    expect(pointerFrames(stream, "up")).toHaveLength(1);
    expect(pressStamps(stream)).toEqual([7]);
    // And no keyboard: focusing the hidden input for it would leave the
    // phone's keyboard covering the screen for a click the page never
    // receives.
    expect(document.activeElement).not.toBe(imeInput());
  });

  it("carries the frame under the press when nothing repainted", () => {
    const stream = renderTile();
    armViaTouchDown(stream, 400, 300);
    fireEvent.pointerUp(
      overlayButton(),
      touchInit({ clientX: 400, clientY: 300, buttons: 0 }),
    );

    const downs = pointerFrames(stream, "down");
    expect(downs).toHaveLength(1);
    expect(downs[0].castSequence).toBe(7);
  });

  it("sends a queued tap whose page scrolled between press and release on its own frame", () => {
    const stream = renderTile();
    const button = overlayButton();

    // Whole gesture inside the arm window, with the page scrolled mid-gesture.
    fireEvent.pointerDown(
      button,
      touchInit({ clientX: 400, clientY: 300, buttons: 1 }),
    );
    paintNextFrame(stream, 8);
    fireEvent.pointerUp(
      button,
      touchInit({ clientX: 400, clientY: 300, buttons: 0 }),
    );
    emitArmed(stream);

    // The press was aimed at frame 7, which is no longer presented: it still
    // names frame 7, so the host refuses it rather than clicking whatever
    // moved into that spot.
    expect(pointerFrames(stream, "up")).toHaveLength(1);
    expect(pressStamps(stream)).toEqual([7]);
  });

  it("drops a queued tap whose page scrolled under it on a host serving @2.1, which v1.5.4 does", () => {
    hookState.streamClient = new ScreencastLineStreamClient(true, {
      major: 2,
      minor: 1,
    });
    const stream = renderTile();

    tapAt(overlayButton(), 200, 300);
    paintNextFrame(stream, 8);
    emitArmed(stream);

    expect(pressStamps(stream)).toEqual([]);
    expect(pointerFrames(stream, "up")).toEqual([]);
  });

  it("treats a flick reported only on release as a scroll, not a tap", () => {
    const stream = renderTile();
    armViaTouchDown(stream, 400, 400);

    // No `pointermove` at all - browsers coalesce them, and a fast flick can
    // report none before the release. The travel is only visible on the up.
    fireEvent.pointerUp(
      overlayButton(),
      touchInit({ clientX: 400, clientY: 300, buttons: 0 }),
    );

    const wheels = pointerFrames(stream, "wheel");
    expect(wheels).toHaveLength(1);
    expect(wheels[0].deltaY).toBe(100);
    // Judging on the move handler alone would have made this a click at the
    // touch-down point, and raised the keyboard over a scroll.
    expect(pointerFrames(stream, "down")).toHaveLength(0);
    expect(document.activeElement).not.toBe(imeInput());
  });

  it("delivers the last segment of a scroll that ends on release", () => {
    const stream = renderTile();
    armViaTouchDown(stream, 400, 400);
    const button = overlayButton();

    fireEvent.pointerMove(
      button,
      touchInit({ clientX: 400, clientY: 370, buttons: 1 }),
    );
    // The remaining travel is reported only by the release.
    fireEvent.pointerUp(
      button,
      touchInit({ clientX: 400, clientY: 340, buttons: 0 }),
    );

    const wheels = pointerFrames(stream, "wheel");
    expect(wheels).toHaveLength(2);
    expect(wheels[0].deltaY).toBe(30);
    // The tail is scroll the user performed; dropping it stops the page short.
    expect(wheels[1].deltaY).toBe(30);
  });

  it("keeps the primary finger scrolling when a second one is cancelled", () => {
    const stream = renderTile();
    armViaTouchDown(stream, 400, 400);
    const button = overlayButton();

    fireEvent.pointerDown(button, {
      ...touchInit({ clientX: 200, clientY: 200, buttons: 1 }),
      pointerId: 4,
    });
    fireEvent.pointerCancel(button, {
      ...touchInit({ clientX: 200, clientY: 200, buttons: 0 }),
      pointerId: 4,
    });
    fireEvent.pointerMove(
      button,
      touchInit({ clientX: 400, clientY: 350, buttons: 1 }),
    );

    const wheels = pointerFrames(stream, "wheel");
    expect(wheels).toHaveLength(1);
    expect(wheels[0].deltaY).toBe(50);
  });

  it("ends the gesture when the finger that owns it is cancelled", () => {
    const stream = renderTile();
    armViaTouchDown(stream, 400, 400);
    const button = overlayButton();

    fireEvent.pointerCancel(
      button,
      touchInit({ clientX: 400, clientY: 400, buttons: 0 }),
    );
    fireEvent.pointerMove(
      button,
      touchInit({ clientX: 400, clientY: 350, buttons: 1 }),
    );

    expect(pointerFrames(stream, "wheel")).toHaveLength(0);
  });

  it("ignores a second finger rather than tearing the gesture between two origins", () => {
    const stream = renderTile();
    armViaTouchDown(stream, 400, 400);
    const button = overlayButton();

    fireEvent.pointerDown(button, {
      ...touchInit({ clientX: 200, clientY: 200, buttons: 1 }),
      pointerId: 4,
    });
    fireEvent.pointerMove(button, {
      ...touchInit({ clientX: 200, clientY: 100, buttons: 1 }),
      pointerId: 4,
    });
    fireEvent.pointerMove(
      button,
      touchInit({ clientX: 400, clientY: 350, buttons: 1 }),
    );

    const wheels = pointerFrames(stream, "wheel");
    expect(wheels).toHaveLength(1);
    expect(wheels[0].deltaY).toBe(50);
  });

  it("still sends a mouse drag as pointer moves", () => {
    const stream = renderTile();
    // The desktop arm path, untouched: focus asks for control.
    act(() => overlayButton().focus());
    emitArmed(stream);
    const button = overlayButton();

    fireEvent.pointerDown(
      button,
      mouseInit({ clientX: 400, clientY: 400, buttons: 1 }),
    );
    fireEvent.pointerMove(
      button,
      mouseInit({ clientX: 400, clientY: 300, buttons: 1 }),
    );
    fireEvent.pointerUp(
      button,
      mouseInit({ clientX: 400, clientY: 300, buttons: 0 }),
    );

    expect(pointerFrames(stream, "wheel")).toHaveLength(0);
    expect(pointerFrames(stream, "down")).toHaveLength(1);
  });

  it("replays two taps and the text between them in the order they were made", () => {
    const stream = renderTile();
    const button = overlayButton();

    tapAt(button, 200, 300);
    fireEvent(imeInput(), insertTextEvent("x"));
    tapAt(button, 400, 150);
    fireEvent(imeInput(), insertTextEvent("y"));
    expect(clickAndTextOrder(stream)).toEqual([]);

    emitArmed(stream);

    expect(clickAndTextOrder(stream)).toEqual([
      "down:0.25,0.5",
      "up:0.25,0.5",
      "text:x",
      "down:0.5,0.25",
      "up:0.5,0.25",
      "text:y",
    ]);
  });

  it("sends a buffered mouse click and typed text in the order they happened", () => {
    const first = renderTile();
    const button = overlayButton();
    mouseClickAt(button, 200, 300);
    fireEvent(imeInput(), insertTextEvent("x"));
    emitArmed(first);
    expect(clickAndTextOrder(first)).toEqual([
      "down:0.25,0.5",
      "up:0.25,0.5",
      "text:x",
    ]);

    cleanup();
    const second = renderTile();
    const ime = imeInput();
    act(() => ime.focus());
    fireEvent(ime, insertTextEvent("x"));
    mouseClickAt(overlayButton(), 400, 150);
    emitArmed(second);
    expect(clickAndTextOrder(second)).toEqual([
      "text:x",
      "down:0.5,0.25",
      "up:0.5,0.25",
    ]);
  });

  describe("text and keys held for the grant when the picture is retired", () => {
    function emitViewportEpoch(stream: FakeStreamSession, epoch: number): void {
      act(() => {
        stream.emit(
          { kind: "viewportEpoch", hasBinaryPayload: false, epoch },
          null,
        );
      });
    }

    it.each(["grant first", "repaint first"] as const)(
      "never sends typing held before the grant, whichever of the grant and the repaint comes %s",
      (order) => {
        const stream = renderTile();
        emitViewportEpoch(stream, 1);
        const ime = imeInput();
        act(() => ime.focus());
        fireEvent(ime, insertTextEvent("x"));
        fireEvent.keyDown(ime, { key: "Enter", code: "Enter" });
        fireEvent.keyUp(ime, { key: "Enter", code: "Enter" });

        emitViewportEpoch(stream, 2);
        if (order === "grant first") {
          emitArmed(stream);
          paintNextFrame(stream, 8);
        } else {
          paintNextFrame(stream, 8);
          emitArmed(stream);
        }

        expect(clickAndTextOrder(stream)).toEqual([]);
        expect(keyboardFrames(stream)).toEqual([]);
        expect(
          screen.getByText("The field changed. Some typing wasn’t sent."),
        ).toBeTruthy();
      },
    );
  });

  it("drops text that followed a tap the page moved under and keeps the next tap's text", () => {
    const stream = renderTile();
    const button = overlayButton();

    tapAt(button, 200, 300);
    paintNextFrame(stream, 8);
    fireEvent(imeInput(), insertTextEvent("x"));
    tapAt(button, 400, 150);
    fireEvent(imeInput(), insertTextEvent("y"));
    emitArmed(stream);

    expect(clickAndTextOrder(stream)).toEqual([
      "down:0.25,0.5",
      "up:0.25,0.5",
      "down:0.5,0.25",
      "up:0.5,0.25",
      "text:y",
    ]);
    expect(pressStamps(stream)).toEqual([7, 8]);
  });

  it("drops text after a tap refused at release, then a later tap types again", () => {
    const stream = renderTile();
    const { button, ime } = leaveImeFocusedAfterSteal(stream);

    tapWithGap(button, 200, 300, () => {
      paintNextFrame(stream, 8);
    });
    fireEvent(ime, insertTextEvent("x"));
    emitArmedAt(stream, 2);

    expect(clickAndTextOrder(stream)).toEqual(["down:0.25,0.5", "up:0.25,0.5"]);
    expect(pressStamps(stream)).toEqual([7]);

    tapAt(button, 400, 150);
    fireEvent(ime, insertTextEvent("y"));
    expect(clickAndTextOrder(stream)).toEqual([
      "down:0.25,0.5",
      "up:0.25,0.5",
      "down:0.5,0.25",
      "up:0.5,0.25",
      "text:y",
    ]);
  });

  it("drops live text after a queued tap went stale before the grant", () => {
    const stream = renderTile();
    const button = overlayButton();
    const ime = imeInput();

    tapAt(button, 200, 300);
    paintNextFrame(stream, 8);
    emitArmed(stream);

    const lostTap = ["down:0.25,0.5", "up:0.25,0.5"];
    expect(clickAndTextOrder(stream)).toEqual(lostTap);
    expect(pressStamps(stream)).toEqual([7]);
    fireEvent(ime, insertTextEvent("z"));
    expect(clickAndTextOrder(stream)).toEqual(lostTap);
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });
    expect(keyboardFrames(stream)).toEqual([]);

    tapAt(button, 400, 150);
    expect(clickAndTextOrder(stream)).toEqual([
      ...lostTap,
      "down:0.5,0.25",
      "up:0.5,0.25",
    ]);
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    fireEvent(ime, insertTextEvent("a"));
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });
    expect(keyboardFrames(stream)).toEqual([
      expect.objectContaining({ type: "rawKeyDown", key: "a", code: "KeyA" }),
      expect.objectContaining({ type: "char", key: "a", code: "KeyA" }),
      expect.objectContaining({ type: "keyUp", key: "a", code: "KeyA" }),
    ]);
  });

  it("drops keys and a paste after an armed tap the page moved under", () => {
    const stream = renderTile();
    const button = overlayButton();
    const ime = imeInput();
    act(() => ime.focus());
    emitArmed(stream);

    tapWithGap(button, 200, 300, () => {
      paintNextFrame(stream, 8);
    });
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });
    pastePlain(ime, "z");

    expect(keyboardFrames(stream)).toEqual([]);
    expect(clickAndTextOrder(stream)).toEqual(["down:0.25,0.5", "up:0.25,0.5"]);
    expect(pressStamps(stream)).toEqual([7]);

    tapAt(button, 400, 150);
    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    fireEvent(ime, insertTextEvent("a"));
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });
    expect(keyboardFrames(stream)).toEqual([
      expect.objectContaining({ type: "rawKeyDown", key: "a", code: "KeyA" }),
      expect.objectContaining({ type: "char", key: "a", code: "KeyA" }),
      expect.objectContaining({ type: "keyUp", key: "a", code: "KeyA" }),
    ]);
  });

  it("drops a held key when an armed tap is lost", () => {
    const stream = renderTile();
    const button = overlayButton();
    const ime = imeInput();
    act(() => ime.focus());
    emitArmed(stream);

    fireEvent.keyDown(ime, { key: "a", code: "KeyA" });
    tapWithGap(button, 200, 300, () => {
      paintNextFrame(stream, 8);
    });
    fireEvent.keyUp(ime, { key: "a", code: "KeyA" });

    expect(keyboardFrames(stream)).toEqual([]);
    expect(pressStamps(stream)).toEqual([7]);
    expect(pointerFrames(stream, "wheel")).toEqual([]);
  });

  it("drops text typed after a denied arm discarded its tap, then a later tap types again", () => {
    const stream = renderTile();
    const { button, ime } = leaveImeFocusedAfterSteal(stream);

    // The tap asks for control and waits in the queue. The host denies that
    // epoch before the replay, so the page never receives the press.
    tapAt(button, 200, 300);
    emitRevoked(stream, 2, "denied");
    fireEvent(ime, insertTextEvent("x"));
    emitArmedAt(stream, 3);

    expect(armEpochs(stream)).toEqual([1, 2, 3]);
    expect(clickAndTextOrder(stream)).toEqual([]);

    tapAt(button, 400, 150);
    fireEvent(ime, insertTextEvent("y"));
    expect(clickAndTextOrder(stream)).toEqual([
      "down:0.5,0.25",
      "up:0.5,0.25",
      "text:y",
    ]);
  });

  it("drops text typed after a denied arm discarded a tap refused at release", () => {
    const stream = renderTile();
    const { button, ime } = leaveImeFocusedAfterSteal(stream);

    tapWithGap(button, 200, 300, () => {
      paintNextFrame(stream, 8);
    });
    emitRevoked(stream, 2, "denied");
    fireEvent(ime, insertTextEvent("x"));
    emitArmedAt(stream, 3);

    expect(armEpochs(stream)).toEqual([1, 2, 3]);
    expect(clickAndTextOrder(stream)).toEqual([]);

    tapAt(button, 400, 150);
    fireEvent(ime, insertTextEvent("y"));
    expect(clickAndTextOrder(stream)).toEqual([
      "down:0.5,0.25",
      "up:0.5,0.25",
      "text:y",
    ]);
  });

  it("drops text held with the tap when the arm is denied", () => {
    const stream = renderTile();
    const { button, ime } = leaveImeFocusedAfterSteal(stream);

    tapAt(button, 200, 300);
    fireEvent(ime, insertTextEvent("x"));
    emitRevoked(stream, 2, "denied");
    // A key that types nothing asks for the next arm. The only text that
    // could arrive with that grant is the x the denial already discarded.
    fireEvent.keyDown(ime, { key: "Enter", code: "Enter" });
    emitArmedAt(stream, 3);

    expect(armEpochs(stream)).toEqual([1, 2, 3]);
    expect(clickAndTextOrder(stream)).toEqual([]);
  });

  it("drops text after a denial while the finger is still down, then a later tap types again", () => {
    const stream = renderTile();
    const { button, ime } = leaveImeFocusedAfterSteal(stream);

    // The press has asked for control and the finger has not come up. The
    // denial tears that touch down, so the release that follows finds nothing
    // to record.
    tapWithGap(button, 200, 300, () => {
      emitRevoked(stream, 2, "denied");
    });
    fireEvent(ime, insertTextEvent("x"));
    emitArmedAt(stream, 3);

    expect(armEpochs(stream)).toEqual([1, 2, 3]);
    expect(clickAndTextOrder(stream)).toEqual([]);

    tapAt(button, 400, 150);
    fireEvent(ime, insertTextEvent("y"));
    expect(clickAndTextOrder(stream)).toEqual([
      "down:0.5,0.25",
      "up:0.5,0.25",
      "text:y",
    ]);
  });

  it("sends text after a denial that interrupted a scroll", () => {
    const stream = renderTile();
    const { button, ime } = leaveImeFocusedAfterSteal(stream);

    // Past the 8px slop the finger is scrolling, and a scroll chooses no
    // field. The denial must not treat it as a lost tap.
    tapWithGap(button, 200, 300, () => {
      fireEvent.pointerMove(
        button,
        touchInit({ clientX: 200, clientY: 340, buttons: 1 }),
      );
      emitRevoked(stream, 2, "denied");
    });
    fireEvent(ime, insertTextEvent("x"));
    emitArmedAt(stream, 3);

    expect(armEpochs(stream)).toEqual([1, 2, 3]);
    expect(clickAndTextOrder(stream)).toEqual(["text:x"]);
  });
});
