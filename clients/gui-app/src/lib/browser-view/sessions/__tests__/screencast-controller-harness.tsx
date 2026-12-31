import { useRef } from "react";
import { fireEvent, render } from "@testing-library/react";
import type {
  BrowserScreencastClientFrame,
  BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import {
  createScreencastController,
  type ScreencastController,
  type KeyboardBandPan,
  type ScreencastDialog,
  type ScreencastFieldInput,
  type ScreencastPresentedFrame,
  type ScreencastTouchGestures,
} from "@/lib/browser-view/sessions/screencast-controller";

export const FRAME_SIZE = { width: 800, height: 600 } as const;

/** A received JPEG frame showing the page unscrolled at the frame's size. */
export const FRAME_METADATA = {
  offsetTop: 0,
  pageScaleFactor: 1,
  deviceWidth: FRAME_SIZE.width,
  deviceHeight: FRAME_SIZE.height,
  scrollOffsetX: 0,
  scrollOffsetY: 0,
  timestamp: 8,
} as const;

export type TextFocusFrame = Extract<
  BrowserScreencastServerFrame,
  { readonly kind: "textFocus" }
>;

/** A host's answer that names no field's hints, as one from before they were sent. */
export function textFocusFrame(
  answer: Pick<
    TextFocusFrame,
    "armEpoch" | "documentRevision" | "settledTapId" | "editable"
  >,
): TextFocusFrame {
  return { kind: "textFocus", hasBinaryPayload: false, field: null, ...answer };
}

/** A painted frame of the run the controller starts in (no frame received yet). */
export function presentedAt(sequence: number): ScreencastPresentedFrame {
  return { sequence, run: 0 };
}

/** An alert the page opened under `armEpoch`. */
export function pageDialog(armEpoch: number): ScreencastDialog {
  const frame: Extract<
    BrowserScreencastServerFrame,
    { readonly kind: "dialogOpened" }
  > = {
    kind: "dialogOpened",
    hasBinaryPayload: false,
    generation: 1,
    type: "alert",
    message: "Continue?",
    defaultValue: "",
  };
  return { ...frame, armEpoch };
}

export type PointerFrame = Extract<
  BrowserScreencastClientFrame,
  { readonly kind: "pointer" }
>;

/** What reached the page, in order: typed text and pointer presses. */
export function pageInput(
  sent: readonly BrowserScreencastClientFrame[],
): string[] {
  return sent.flatMap((frame) => {
    if (frame.kind === "insertText") return [`insertText ${frame.text}`];
    if (frame.kind === "pointer") return [frame.type];
    return [];
  });
}

export function pointerFrames(
  sent: readonly BrowserScreencastClientFrame[],
): PointerFrame[] {
  return sent.filter(
    (frame): frame is PointerFrame => frame.kind === "pointer",
  );
}

/** Each pointer frame sent, as its type and the frame and epoch it names. */
export function aimedAt(
  sent: readonly BrowserScreencastClientFrame[],
): Array<readonly [string, number | null, number | null]> {
  return pointerFrames(sent).map((frame) => [
    frame.type,
    frame.castSequence,
    frame.viewportEpoch,
  ]);
}

/**
 * A click made with nothing painted to aim it at: it names no surface, so the
 * host refuses it, and it takes control there.
 */
export const UNAIMED_CLICK = [
  ["down", null, null],
  ["up", null, null],
] as const;

export interface MountedController {
  readonly controller: ScreencastController;
  /** Frames that went out on the mux (`sendFrame`). */
  readonly sent: BrowserScreencastClientFrame[];
  /** Arm epochs the controller reported as CONTROL, not a bare pre-arm. */
  readonly engaged: number[];
  /** What the controller reported for "Composing text…", in order. */
  readonly composingReports: boolean[];
  /** The `editConflict` of each `onTextFieldChange`, in order. */
  readonly fieldConflicts: boolean[];
  /** Each `onFieldInputChange`, in order. */
  readonly fieldInputs: ScreencastFieldInput[];
  /** Each `onTouchGesturesChange`, in order. */
  readonly touchGestureReports: ScreencastTouchGestures[];
  readonly overlay: HTMLElement;
  /** What a tile's frame sets while a phone keyboard covers part of its box. */
  readonly keyboardPanRef: { current: KeyboardBandPan | null };
  readonly image: HTMLImageElement;
  readonly video: HTMLVideoElement;
  readonly imeInput: HTMLTextAreaElement;
  /**
   * What `readVideoPainting` answers: whether the video plane has DECODED a
   * frame. Both surfaces are mounted here, so this is what decides which one
   * the controller normalizes against - `false` (the default) is the JPEG
   * plane and the whole loader window.
   */
  readonly setVideoPainting: (value: boolean) => void;
  /**
   * What `readHostJudgesStalePress` answers: `true` (the default) is a host
   * serving `browser.screencast@2.2`, `false` an older one such as v1.5.4.
   */
  readonly setHostJudgesStalePress: (value: boolean) => void;
  /**
   * What `readRequestNewTab` answers: the hosting surface's `mod+t` action, or
   * `null` (the default) for a surface with none, where the chord belongs to
   * the remote page.
   */
  readonly setRequestNewTab: (value: (() => void) | null) => void;
  /**
   * What `readRequestCloseTab` answers: the hosting surface's `mod+w` action,
   * or `null` (the default) for a viewer that owns no row close.
   */
  readonly setRequestCloseTab: (value: (() => void) | null) => void;
  /**
   * What `readTouchGestures` answers: `true` (the default) is a host serving
   * `browser.screencast@2.8`, `false` an older one.
   */
  readonly setTouchGestures: (value: boolean) => void;
}

/** `mountController`'s tunable seams. */
export interface MountControllerOptions {
  /**
   * `null` is "host platform unknown" - passes keyboard events through
   * untranslated. A caller exercising `screencastHistoryKey` translation
   * passes its own closure, typically over a `let` the test mutates between
   * a keyDown and its matching keyUp.
   */
  readonly readHostIsMac: () => boolean | null;
  readonly readNativeTouch?: () => boolean;
  /** Whether the host reads touch frames off the input channel (2.9). */
  readonly readChannelTouch?: () => boolean;
  readonly readGroupedTouch?: () => boolean;
  readonly readNumberedKeys?: () => boolean;
  /** Whether the host queues long typing for every tab (2.14). */
  readonly readLongTyping?: () => boolean;
}

/**
 * The controller driven through real DOM events on a real overlay button, so
 * pointer capture, the arm buffer and the correlation seam all run as they do
 * in the tile. The image stands in for whatever surface the plane renders -
 * only its box matters to normalization.
 */
export function mountController(
  options: MountControllerOptions | undefined,
): MountedController {
  const sent: BrowserScreencastClientFrame[] = [];
  let videoPainting = false;
  let hostJudgesStalePress = true;
  let requestNewTab: (() => void) | null = null;
  let requestCloseTab: (() => void) | null = null;
  let touchGestures = true;
  const engaged: number[] = [];
  const composingReports: boolean[] = [];
  const fieldConflicts: boolean[] = [];
  const fieldInputs: ScreencastFieldInput[] = [];
  const touchGestureReports: ScreencastTouchGestures[] = [];
  const captured: { current: ScreencastController | null } = { current: null };
  const keyboardPanRef: { current: KeyboardBandPan | null } = { current: null };

  function Harness(): React.JSX.Element {
    const tileRef = useRef<HTMLDivElement | null>(null);
    const viewportRef = useRef<HTMLDivElement | null>(null);
    const overlayButtonRef = useRef<HTMLButtonElement | null>(null);
    const imageRef = useRef<HTMLImageElement | null>(null);
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const imeInputRef = useRef<HTMLTextAreaElement | null>(null);
    const controllerRef = useRef<ScreencastController | null>(null);
    controllerRef.current ??= createScreencastController({
      readHostIsMac: options?.readHostIsMac ?? (() => null),
      readRequestNewTab: () => requestNewTab,
      readRequestCloseTab: () => requestCloseTab,
      readVideoPainting: () => videoPainting,
      readHostJudgesStalePress: () => hostJudgesStalePress,
      readTouchGestures: () => touchGestures,
      readNativeTouch: options?.readNativeTouch,
      readChannelTouch: options?.readChannelTouch ?? (() => false),
      readGroupedTouch: options?.readGroupedTouch ?? (() => false),
      readNumberedKeys: options?.readNumberedKeys ?? (() => false),
      readLongTyping: options?.readLongTyping ?? (() => false),
      refs: {
        tileRef,
        viewportRef,
        overlayButtonRef,
        imageRef,
        videoRef,
        imeInputRef,
        keyboardPanRef,
      },
      sendFrame: (frame) => sent.push(frame),
      listeners: {
        onTextFieldChange: (_field, editConflict) =>
          fieldConflicts.push(editConflict),
        onFieldInputChange: (state) => fieldInputs.push(state),
        onGrant: (grant) => {
          if (grant !== "preArm") engaged.push(grant);
        },
        onLocalArmCleared: () => {},
        onComposingChange: (composing) => composingReports.push(composing),
        onDialogSettled: () => {},
        onTouchGesturesChange: (state) => touchGestureReports.push(state),
      },
    });
    captured.current = controllerRef.current;
    return (
      <div ref={tileRef}>
        <div ref={viewportRef}>
          <img ref={imageRef} alt="surface" />
          {/* eslint-disable-next-line jsx-a11y/media-has-caption -- the video plane's paint surface, not media content. */}
          <video ref={videoRef} />
          <button
            ref={overlayButtonRef}
            type="button"
            {...controllerRef.current.overlayHandlers}
          />
          <textarea
            ref={imeInputRef}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            {...controllerRef.current.imeHandlers}
          />
        </div>
      </div>
    );
  }

  const view = render(<Harness />);
  const image = view.container.querySelector("img");
  if (image === null) throw new Error("no surface element");
  image.getBoundingClientRect = () =>
    new DOMRect(0, 0, FRAME_SIZE.width, FRAME_SIZE.height);
  const overlay = view.container.querySelector("button");
  if (overlay === null) throw new Error("no overlay button");
  if (captured.current === null) throw new Error("controller not created");
  const controller: ScreencastController = captured.current;
  controller.noteStreamOpened(false);
  controller.setFrameSize({ ...FRAME_SIZE });
  const video = view.container.querySelector("video");
  if (video === null) throw new Error("no video surface");
  video.getBoundingClientRect = () =>
    new DOMRect(0, 0, FRAME_SIZE.width, FRAME_SIZE.height);
  const imeInput = view.container.querySelector("textarea");
  if (imeInput === null) throw new Error("no IME textarea");
  return {
    controller,
    sent,
    engaged,
    composingReports,
    fieldConflicts,
    fieldInputs,
    touchGestureReports,
    overlay,
    keyboardPanRef,
    image,
    video,
    imeInput,
    setVideoPainting: (value) => {
      videoPainting = value;
    },
    setHostJudgesStalePress: (value) => {
      hostJudgesStalePress = value;
    },
    setRequestNewTab: (value) => {
      requestNewTab = value;
    },
    setRequestCloseTab: (value) => {
      requestCloseTab = value;
    },
    setTouchGestures: (value) => {
      touchGestures = value;
    },
  };
}

/**
 * Arm the way a viewer does - a deliberate gesture, then the host's `armed` -
 * because a bare `noteArmed` is also how a hover PRE-arm lands, and a pre-arm
 * deliberately drives nothing. The arm frame itself is dropped from `sent`;
 * the arm path is pinned in `screencast-arm-path.test.tsx`.
 */
export function armViaGesture(
  mounted: MountedController,
  armEpoch: number,
): void {
  fireEvent.focus(mounted.imeInput);
  mounted.controller.noteArmed(armEpoch);
  const armIndex = mounted.sent.findIndex((frame) => frame.kind === "arm");
  if (armIndex < 0) {
    throw new Error("armViaGesture: focus emitted no `arm` frame");
  }
  mounted.sent.splice(armIndex, 1);
}

export interface PointerPoint {
  readonly clientX: number;
  readonly clientY: number;
}

/** pointerId every synthetic pointer gesture in these suites shares - no test varies it. */
const SYNTHETIC_POINTER_ID = 1;

export function firePointerDown(
  overlay: HTMLElement,
  point: PointerPoint,
): void {
  fireEvent.pointerDown(overlay, {
    pointerId: SYNTHETIC_POINTER_ID,
    clientX: point.clientX,
    clientY: point.clientY,
    button: 0,
    buttons: 1,
    detail: 1,
  });
}

export function firePointerUp(overlay: HTMLElement, point: PointerPoint): void {
  fireEvent.pointerUp(overlay, {
    pointerId: SYNTHETIC_POINTER_ID,
    clientX: point.clientX,
    clientY: point.clientY,
    button: 0,
    buttons: 0,
    detail: 1,
  });
}

export function firePointerMove(
  overlay: HTMLElement,
  point: PointerPoint,
): void {
  fireEvent.pointerMove(overlay, {
    pointerId: SYNTHETIC_POINTER_ID,
    clientX: point.clientX,
    clientY: point.clientY,
    button: 0,
    buttons: 0,
  });
}

/** A move of the primary button held down: a drag. */
export function fireDragMove(overlay: HTMLElement, point: PointerPoint): void {
  fireEvent.pointerMove(overlay, {
    pointerId: SYNTHETIC_POINTER_ID,
    clientX: point.clientX,
    clientY: point.clientY,
    button: 0,
    buttons: 1,
  });
}

/** The claims the controller asked the host for, in order. */
export function armRequests(
  sent: readonly BrowserScreencastClientFrame[],
): ReadonlyArray<{ readonly kind: string; readonly armEpoch: number }> {
  return sent.flatMap((frame) =>
    frame.kind === "arm" || frame.kind === "preArm"
      ? [{ kind: frame.kind, armEpoch: frame.armEpoch }]
      : [],
  );
}

/** A full click gesture - press then release at the same point. */
export function firePointerPress(
  overlay: HTMLElement,
  point: PointerPoint,
): void {
  firePointerDown(overlay, point);
  firePointerUp(overlay, point);
}

/** A finger’s tap translated into a click. */
export function fireTap(overlay: HTMLElement, point: PointerPoint): void {
  const finger = { pointerId: 2, pointerType: "touch", ...point };
  fireEvent.pointerDown(overlay, { ...finger, button: 0, buttons: 1 });
  fireEvent.pointerUp(overlay, { ...finger, button: 0, buttons: 0 });
}

export function typeText(mounted: MountedController, data: string): void {
  fireEvent(
    mounted.imeInput,
    new InputEvent("input", { bubbles: true, inputType: "insertText", data }),
  );
}
