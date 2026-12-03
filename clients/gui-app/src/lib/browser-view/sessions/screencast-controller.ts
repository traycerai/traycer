import type {
  ClipboardEvent as ReactClipboardEvent,
  CompositionEvent as ReactCompositionEvent,
  FocusEvent as ReactFocusEvent,
  InputEvent as ReactInputEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from "react";
import {
  type BrowserScreencastCaptureMode,
  type BrowserScreencastClientFrame,
  type BrowserScreencastMetadata,
  type BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import { appLogger } from "@/lib/logger";
import { isWindowFocusRestore } from "@/lib/browser-view/tiles/window-focus-restore";
import { createScreencastArmBuffer } from "@/components/epic-canvas/renderers/screencast-arm-buffer";
import { deriveSpecDeadlineMs } from "@traycer/protocol/host-transport/rtt-deadlines";
import { VIEWER_CONTROL_PLANE_DEADLINES } from "@/lib/browser-view/sessions/control-plane-deadlines";
import {
  buildScreencastPointerFrame,
  buildUnaimedPointerFrame,
  UNAIMED_WHEEL,
  inputModifiers,
  namesNoSurface,
  screencastHistoryKey,
  screencastKeyCode,
  isScreencastModChord,
  isScreencastPasteChord,
  nextPointerClickCount,
  pointerButton,
  type PointerClickCount,
  type PointerLike,
  type ScreencastFrameSize,
  type ScreencastInputFrame,
  type ScreencastKeyboardInput,
  type ScreencastNavInput,
  type ScreencastPointerInput,
} from "@/lib/browser-view/sessions/screencast-input-encoding";
import type { BrowserInputChannelLabel } from "@/lib/browser-view/tiles/webrtc-media-registry";
import { wheelDeltaToPixels } from "@/lib/wheel-delta-to-pixels";
import { isTextHistoryShortcut } from "@traycer-clients/shared/keybindings/text-history-shortcut";
import { isMac } from "@/lib/keybindings/platform";

const WHEEL_LINE_HEIGHT_PX = 16;

/**
 * Finger travel that commits a touch press to a scroll instead of a tap. Wider
 * than the arm buffer's click slop, which measures a mouse holding still: a
 * finger never does, so a threshold tight enough for a cursor would turn every
 * tap into a one-pixel scroll.
 */
const TOUCH_SCROLL_SLOP_PX = 8;

/** Text held while control is requested; a grant that never comes drops it. */
const PENDING_TEXT_LIMIT = 4096;

/** Keys that change another key's meaning and type nothing by themselves. */
const MODIFIER_KEYS: ReadonlySet<string> = new Set([
  "Alt",
  "AltGraph",
  "CapsLock",
  "Control",
  "Fn",
  "FnLock",
  "Hyper",
  "Meta",
  "Shift",
  "Super",
]);

type KeyReleaseEvent = Pick<
  KeyboardEvent,
  "code" | "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "repeat"
>;

interface ForwardedKeyDown {
  readonly frame: ScreencastKeyboardInput;
  readonly key: string;
  readonly shiftKey: boolean;
  readonly hostIsMac: boolean | null;
}

function keyReleaseIdentity(code: string, key: string): string {
  return code === "" ? `key:${key}` : `code:${code}`;
}

export type ScreencastDialog = Extract<
  BrowserScreencastServerFrame,
  { readonly kind: "dialogOpened" }
> & { readonly armEpoch: number };

export interface ScreencastSessionRefs {
  readonly tileRef: RefObject<HTMLDivElement | null>;
  readonly viewportRef: RefObject<HTMLDivElement | null>;
  readonly overlayButtonRef: RefObject<HTMLButtonElement | null>;
  readonly imageRef: RefObject<HTMLImageElement | null>;
  /** The video plane's paint surface; null on a tile that never negotiated. */
  readonly videoRef: RefObject<HTMLVideoElement | null>;
  readonly imeInputRef: RefObject<HTMLInputElement | null>;
}

export interface ScreencastOverlayHandlers {
  readonly onFocus: (event: ReactFocusEvent<HTMLButtonElement>) => void;
  /** Hover pre-arms, so the click that follows costs no arm round trip. */
  readonly onPointerEnter: () => void;
  /**
   * Releases a hover pre-arm's host-side claim. A deliberate gesture arm is
   * left alone: the pointer leaving the tile is not a release of control.
   */
  readonly onPointerLeave: () => void;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  readonly onPointerCancel: (
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => void;
  readonly onContextMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}

export interface ScreencastImeHandlers {
  readonly onFocus: (event: ReactFocusEvent<HTMLInputElement>) => void;
  readonly onBlur: () => void;
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  readonly onKeyUp: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  readonly onPaste: (event: ReactClipboardEvent<HTMLInputElement>) => void;
  readonly onCompositionStart: () => void;
  readonly onCompositionEnd: (
    event: ReactCompositionEvent<HTMLInputElement>,
  ) => void;
  readonly onInput: (event: ReactInputEvent<HTMLInputElement>) => void;
}

/**
 * The four moments the controller has to tell React about. Everything else it
 * owns outright - the epochs, the queues, the pointer bookkeeping - is state no
 * render ever reads, which is why it does not live in the hook.
 */
export interface ScreencastControllerListeners {
  /**
   * The viewer took CONTROL of this tab - a press, a nav, focus in the IME -
   * as opposed to merely holding the host-side claim a hover pre-arm raised.
   * Everything a render shows about being in control hangs off this, not off
   * the arm epoch, which a pre-arm also owns.
   */
  readonly onControlEngaged: (armEpoch: number) => void;
  /** Local arm torn down: React must drop armed / dialog / composing state. */
  readonly onLocalArmCleared: () => void;
  readonly onComposingChange: (composing: boolean) => void;
  readonly onDialogSettled: () => void;
}

/**
 * The input transport: the video plane's DataChannels, as one
 * function. `false` means the channel could not take the frame, and the
 * controller re-sends it on the mux - which is what keeps every discrete frame
 * on exactly one transport across a switchover.
 */
export type ScreencastInputTransport = (
  label: BrowserInputChannelLabel,
  payload: string,
) => boolean;

export interface ScreencastController {
  readonly activeArmEpoch: () => number | null;
  readonly desiredArmEpoch: () => number | null;
  readonly activeDialog: () => ScreencastDialog | null;
  readonly setVisible: (visible: boolean) => void;
  readonly setFrameSize: (frameSize: ScreencastFrameSize | null) => void;
  readonly setActiveDialog: (dialog: ScreencastDialog | null) => void;
  /**
   * Latches the frame the browser has actually painted (`<img onLoad>`);
   * JPEG-plane pointer frames carry its sequence for host-side hit-test
   * correlation. Answers whether it was taken: a frame that arrived before the
   * presentation was retired is not a surface.
   */
  readonly notePresentedFrame: (frame: ScreencastPresentedFrame) => boolean;
  /**
   * The JPEG presentation ended (a new or resized capture, a failure, a lost
   * transport): no painted frame is a surface until one that arrived after
   * this paints.
   */
  readonly retirePresentedFrame: () => void;
  /**
   * Latches the host's viewport epoch, the video plane's correlation token -
   * a video tile paints no `castSequence`, so this is what its pointer frames
   * carry. `null` while no epoch is confirmed, which withholds input exactly
   * as an unpainted JPEG tile does.
   */
  readonly noteViewportEpoch: (epoch: number | null) => void;
  /** The latched viewport epoch, for callers judging a frame against it. */
  readonly viewportEpoch: () => number | null;
  /**
   * Which plane's token the tile is correlating against. The host announces
   * it (`captureMode` frame); nothing else about the mode lives here.
   */
  readonly setCaptureMode: (mode: BrowserScreencastCaptureMode) => void;
  readonly captureMode: () => BrowserScreencastCaptureMode;
  /**
   * The DataChannel sink for human input, or `null` for mux-only. Only the
   * high-frequency input frames ever look at it; arm/disarm, nav, dialog,
   * viewport, ack and videoPlaneState stay on the mux unconditionally.
   *
   * A transport is adopted only once the mux holds nothing this arm epoch -
   * see the reordering hazard on `adoptPendingTransport`. `null` takes effect
   * immediately.
   */
  readonly setInputTransport: (
    transport: ScreencastInputTransport | null,
  ) => void;
  /**
   * Frame arrived over the wire: freshness clock + the ack the host gates the
   * next capture on. Fires before paint - a tile acks on arrival, same as
   * PiP, and nothing holds the ack back: the host sends only so many frames
   * ahead of it. Answers the frame's run, which the painted frame carries
   * back as `ScreencastPresentedFrame.run`.
   */
  readonly noteFrameArrived: (
    sequence: number,
    metadata: BrowserScreencastMetadata,
  ) => number;
  /**
   * The stream opened, as a fresh cycle. Answers the claim to send on it, if
   * any: the one made while nothing could reach the host, or a new one when
   * `focused`, the person being in the tab already. The caller sends it,
   * since a stream can open before anything else can be sent on it.
   */
  readonly noteStreamOpened: (focused: boolean) => ScreencastArmRequest | null;
  /**
   * The stream is not open and its host holds nothing of it: lost, replaced,
   * or a dial that failed. Input waiting for a stream that never opened is
   * kept for the one that does, while another will be tried (`redials`);
   * losing an open one drops everything local.
   */
  readonly noteStreamLost: (redials: boolean) => void;
  readonly noteArmed: (armEpoch: number) => void;
  /**
   * The host refused a pre-arm (another viewer is driving). Latches hover
   * pre-arm off for the rest of this transport's life so a pointer crossing a
   * contested tile cannot storm the mux; an explicit click still arms, which
   * steals, exactly as it did before pre-arm existed.
   */
  readonly notePreArmDenied: () => void;
  /**
   * How far the host has consumed this epoch's input sequence. Once it covers
   * the last frame this client put on the mux, a pending DataChannel transport
   * is promoted immediately - the mux cannot reorder against it any more.
   */
  readonly noteInputAck: (armEpoch: number, lastSeq: number) => void;
  readonly disarm: () => void;
  readonly clearLocalArm: (notifyHost: boolean) => void;
  /**
   * Refs-and-host half of a disarm, with no React notification: the visibility
   * teardown needs the host told immediately while the render that can no
   * longer route input commits afterwards.
   */
  readonly detachLocalArm: () => void;
  readonly requestNav: (input: ScreencastNavInput) => void;
  readonly releaseForwardedPageKeys: () => void;
  readonly respondToDialog: (
    generation: number,
    accept: boolean,
    promptText: string | null,
  ) => void;
  readonly handleTileKeyDown: (event: KeyboardEvent) => void;
  readonly handleTileKeyUp: (event: KeyboardEvent) => void;
  /**
   * A key-up anywhere in the document: the release of a forwarded key whose
   * up lands outside the tab's input, because focus moved (a dialog, the
   * address bar), is still the page's.
   */
  readonly handleDocumentKeyUp: (event: KeyboardEvent) => void;
  /** The native `beforeinput`, which React's `onBeforeInput` never sees. */
  readonly handleBeforeInput: (event: InputEvent) => void;
  /** The host's report of the tab's page, from every `navState` frame. */
  readonly noteNavState: (url: string, loading: boolean) => void;
  readonly abandonKeystrokes: () => void;
  readonly abandonPointers: () => void;
  readonly handleWheel: (event: WheelEvent, surface: HTMLElement) => void;
  readonly overlayHandlers: ScreencastOverlayHandlers;
  readonly imeHandlers: ScreencastImeHandlers;
}

export type ScreencastArmRequest = Extract<
  BrowserScreencastClientFrame,
  { readonly kind: "arm" | "preArm" }
>;

/** A painted JPEG frame. */
export interface ScreencastPresentedFrame {
  readonly sequence: number;
  /** What `noteFrameArrived` answered for it (see `receivedRun`). */
  readonly run: number;
}

/**
 * What a press was aimed at: the plane painting when it was made, the
 * correlation token on screen then, and on the JPEG plane the run of the frame
 * painted then. The two planes' tokens are different number spaces, so a press
 * is aimed only on its own plane: one made at `castSequence` 37 is not aimed
 * at epoch 37.
 */
interface PressSurface {
  readonly plane: BrowserScreencastCaptureMode;
  readonly token: number | null;
  readonly run: number | null;
}

/**
 * Whether two frames show the page at the same place: the same layout, scroll
 * and scale. Only the capture time may differ, so a repaint of content that
 * did not move keeps every point of it where it was.
 */
function sameFrameView(
  a: BrowserScreencastMetadata,
  b: BrowserScreencastMetadata,
): boolean {
  return (
    a.offsetTop === b.offsetTop &&
    a.pageScaleFactor === b.pageScaleFactor &&
    a.deviceWidth === b.deviceWidth &&
    a.deviceHeight === b.deviceHeight &&
    a.scrollOffsetX === b.scrollOffsetX &&
    a.scrollOffsetY === b.scrollOffsetY
  );
}

/** What took a composition's target: the person or a dialog, or a new page. */
type CompositionVoid = "displaced" | "navigated";

/** Whether two held wheels were made on the very same frame, or both on none. */
function sameAim(
  a: ScreencastPointerInput | null,
  b: ScreencastPointerInput | null,
): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.castSequence === b.castSequence && a.viewportEpoch === b.viewportEpoch
  );
}

/** A scroll as the person made it, in client pixels. */
interface WheelTravel {
  readonly pointer: PointerLike;
  readonly deltaX: number;
  readonly deltaY: number;
}

/** Two scrolls as one, ending where the later one did. */
function addTravel(held: WheelTravel, next: WheelTravel): WheelTravel {
  return {
    pointer: next.pointer,
    deltaX: held.deltaX + next.deltaX,
    deltaY: held.deltaY + next.deltaY,
  };
}

interface CapturedPointer {
  readonly element: HTMLElement;
  readonly pointerId: number;
}

type PointerPress = Omit<PointerClickCount, "count">;

/** `frame`, naming the frame `press` was made on instead of its own. */
function onFrameOf(
  press: ScreencastPointerInput,
  frame: ScreencastPointerInput,
): ScreencastPointerInput {
  return {
    ...frame,
    castSequence: press.castSequence,
    viewportEpoch: press.viewportEpoch,
  };
}

function pointerPress(
  event: Pick<PointerLike, "button" | "clientX" | "clientY">,
): PointerPress {
  return {
    button: event.button,
    clientX: event.clientX,
    clientY: event.clientY,
    at: performance.now(),
  };
}

/** The one finger a touch gesture is being translated from. */
interface ActiveTouch {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  /**
   * What was on screen when the finger LANDED. A click means "this point of
   * what I was looking at", and that point is still the same one after a
   * repaint only while the page has not moved under it.
   */
  readonly downSurface: PressSurface;
  readonly downFrame: ScreencastPointerInput | null;
  lastX: number;
  lastY: number;
  scrolling: boolean;
}

/**
 * Input made while the host had not yet answered the arm request. It is held
 * in ONE ordered queue rather than in per-kind slots, because the person's
 * order is the only order the page can be replayed in: a tap belongs before
 * the swipe that followed it and after the swipe that preceded it, and text
 * goes to whatever field the page has focused, so it must land after the tap
 * that chose that field and before the next one. No rule about kinds can
 * recover that.
 *
 * The queue is also why touch does not use the arm buffer. That buffer holds
 * exactly one mouse gesture, a click or a drag; two taps in the window are two
 * gestures and both must survive. The mouse gesture the buffer holds is still
 * placed here, as `click`, at the point it was pressed; `lostPress` is a tap
 * or click that will never reach the page, and `claim` is typing that never
 * will but takes control all the same (see `claimControl`).
 */
type PendingInput =
  | {
      readonly kind: "wheel";
      readonly travel: WheelTravel;
      /**
       * Where its last step was aimed, on the frame painted then; `null` with
       * none painted.
       */
      readonly aimed: ScreencastPointerInput | null;
      /** Whether the page navigated since it was made, or was doing so then. */
      readonly navigated: boolean;
    }
  | {
      readonly kind: "tap";
      readonly down: ScreencastPointerInput;
      readonly up: ScreencastPointerInput;
      readonly surface: PressSurface;
      readonly press: PointerPress;
    }
  | { readonly kind: "click"; readonly press: PointerPress }
  | { readonly kind: "lostPress" }
  | { readonly kind: "claim" }
  | { readonly kind: "text"; readonly text: string; readonly stamp: TypedStamp }
  | {
      readonly kind: "key";
      readonly identity: string;
      readonly down: ForwardedKeyDown;
    }
  | {
      readonly kind: "keyUp";
      readonly identity: string;
      readonly frame: ScreencastKeyboardInput;
    }
  | { readonly kind: "nav"; readonly frame: ScreencastNavInput };

/**
 * The held input as it is replayed: consecutive scrolls of a page that is still
 * there are one scroll of it, whatever frames they were made on. Those a
 * navigation crossed go as they were made, so they stay apart.
 */
function foldHeldWheels(held: readonly PendingInput[]): PendingInput[] {
  const folded: PendingInput[] = [];
  for (const entry of held) {
    const last = folded.at(-1);
    if (
      entry.kind === "wheel" &&
      last?.kind === "wheel" &&
      !entry.navigated &&
      !last.navigated &&
      entry.aimed !== null &&
      last.aimed !== null
    ) {
      folded[folded.length - 1] = {
        ...entry,
        travel: addTravel(last.travel, entry.travel),
      };
    } else {
      folded.push(entry);
    }
  }
  return folded;
}

/**
 * What typed input names, taken when it is typed: held text or a held key can
 * leave after the plane has changed. On JPEG it is the painted frame, or
 * `null` with none painted, which the host refuses. On video it names
 * nothing, as a live video key does, and the host takes it as typed there
 * however late it arrives.
 */
type TypedStamp = Pick<ScreencastKeyboardInput, "castSequence">;

/** The mouse or pen a press is made with. */
interface PressPointer {
  readonly pointerId: number;
  readonly pointerType: string;
}

interface PendingKey {
  readonly identity: string;
  readonly down: ForwardedKeyDown;
  readonly char: ScreencastKeyboardInput;
  /** The stamp its frames carry. */
  readonly stamp: TypedStamp;
}

/**
 * The non-React half of a screencast tile: the arm/disarm epoch protocol, the
 * input queues and their encoding dispatch, pointer capture, click counting,
 * rAF move coalescing and every `ScreencastInputFrame` emission. It reads the
 * tile's DOM refs directly and talks to the transport through `sendFrame`, so
 * the hook above it only has to own the handful of values a render actually
 * displays.
 */
export function createScreencastController(options: {
  readonly readHostIsMac: () => boolean | null;
  readonly refs: ScreencastSessionRefs;
  readonly sendFrame: (frame: BrowserScreencastClientFrame) => void;
  readonly listeners: ScreencastControllerListeners;
  /**
   * The host's measured control-plane RTT for this subscription, or `null`
   * before any `rttProbe` has landed. Only the arm buffer's timeout reads
   * it, and only when a press is buffered.
   */
  readonly readControlPlaneRttMs: () => number | null;
  /**
   * Whether the video plane has DECODED a frame - not merely attached a
   * track. The `<video>` is in the tree from `ontrack`, blank, while the tile
   * shows its connecting loader; a pointer normalized against that element
   * would be aimed at pixels nobody can see.
   */
  readonly readVideoPainting: () => boolean;
  /**
   * Whether the host refuses a press or scroll naming a frame or epoch it no
   * longer presents (`browser.screencast@2.2`), so one the page moved under can
   * be sent for it to judge. An older host (v1.5.4) lands some of them and
   * then strands the button their drag holds; there a bare arm already takes
   * a driven tab, so such a press is dropped here instead, as before. Known
   * only once the stream is open.
   */
  readonly readHostJudgesStalePress: () => boolean;
  /**
   * What the surface hosting this tile does with `mod+t`, or `null` where it
   * has no answer and the key belongs to the page.
   *
   * The streamed half of the `newTab` row in
   * `reserved-chords-registration.ts`. A native tile gets that chord from
   * main, which claims the keystroke and names the command back to the tile;
   * a streamed tile has no main in its path at all - the app's own keybinding
   * registry is out of the chain for a key pressed inside an armed tile
   * (`keybinding-provider.tsx` skips every app action then), and everything
   * this handler does not claim is forwarded to the remote page as input. So
   * the chord has to be claimed HERE or it is not claimed anywhere.
   *
   * Read rather than captured, for the reason every other changing value here
   * is: the controller outlives the renders that supply it.
   */
  readonly readRequestNewTab: () => (() => void) | null;
  /**
   * What the surface hosting this tile does with `mod+w`, or `null` where the
   * chord belongs to the page.
   *
   * The `closeTab` row's streamed half, and non-null for exactly the surface
   * that OWNS its row's close - the Start Page panel
   * (`browserTileHostOwnsClose`), whose close is tombstone-first. A canvas
   * viewer passes `null`: it never retires its own tile, which is the same
   * rule its native twin follows at `agent-browser-tile.tsx`'s `closeTab`.
   */
  readonly readRequestCloseTab: () => (() => void) | null;
}): ScreencastController {
  const {
    listeners,
    readControlPlaneRttMs,
    readRequestCloseTab,
    readHostJudgesStalePress,
    readRequestNewTab,
    readVideoPainting,
    refs,
    sendFrame,
  } = options;

  let visible = false;
  /** Whether what is sent now reaches the host, or waits for it on a resume. */
  let streamOpen = false;
  let armEpochCounter = 0;
  let desiredArmEpoch: number | null = null;
  let activeArmEpoch: number | null = null;
  let inputSequence = 0;
  let presentedFrame: ScreencastPresentedFrame | null = null;
  let viewportEpoch: number | null = null;
  /**
   * The run of the last JPEG frame received. A frame starts a new run when it
   * shows the page anywhere but exactly where the previous received frame did
   * (another layout, scroll or scale), or is the first after a retire. Runs
   * only grow, so content that moved away and back is two new runs.
   */
  let receivedRun = 0;
  /** The view the last received frame showed; `null` forces a new run. */
  let receivedView: BrowserScreencastMetadata | null = null;
  /** Frames of a run below this belong to a retired presentation. */
  let retiredBefore = 0;
  let captureMode: BrowserScreencastCaptureMode = "jpeg";
  let inputTransport: ScreencastInputTransport | null = null;
  let pendingInputTransport: ScreencastInputTransport | null = null;
  /**
   * The sequence of the last input frame this epoch put on the MUX, or `null`
   * when the mux is known to be drained. Promotion to the DataChannels is
   * gated on it: while a mux frame is unaccounted for, a channel frame could
   * overtake it and be stale-rejected ahead of it.
   */
  let lastMuxInputSeq: number | null = null;
  /**
   * The newest tap, key or text frame sent on the reliable channel that no
   * `inputAck` has yet covered. Moves and wheels ride the reliable channel
   * until one does. Bounded by the ack itself: only these frames set it, so
   * continuous scrolling behind a tap does not hold it open.
   */
  let unconsumedReliableSeq: number | null = null;
  /** Whether the arm request in flight is a speculative (hover) one. */
  let pendingArmIsPreArm = false;
  /**
   * Deliberate control, as opposed to the bare host-side claim a hover
   * pre-arm holds. A pre-armed tile owns the epoch (so the click that follows
   * costs no round trip) but drives nothing: no ring, no badge, no pointer
   * moves into the remote page against whatever agent is working there.
   */
  let gestureArmed = false;
  /**
   * Deliberate: once refused, hovering stops re-probing a contested tile for
   * the rest of this transport's life. A click still arms - and steals - so
   * the cost of being wrong (the owner released meanwhile) is one click.
   */
  let preArmDenied = false;
  let activeDialog: ScreencastDialog | null = null;
  let composing = false;
  /**
   * What took the keyboard's composition target away, so that its text is not
   * sent when it commits: a page dialog, the toolbar, or a navigation of the
   * page, after which the commit still takes control (`claimControl`).
   * `composing` is left alone: the input still has to hold the text until the
   * keyboard ends the composition.
   */
  let compositionVoidedBy: CompositionVoid | null = null;
  /**
   * What presses committed of the open composition, or `null` when none has;
   * reset when a composition starts and read only while one is open. The
   * keyboard keeps composing across a press, which lands outside its field,
   * so only what it adds past this is still to be sent.
   */
  let compositionCommitted: string | null = null;
  let frameSize: ScreencastFrameSize | null = null;
  let capturedPointer: CapturedPointer | null = null;
  let activeTouch: ActiveTouch | null = null;
  let pendingInput: PendingInput[] = [];
  /**
   * The last press the person made never reached the page, so its focus is
   * still on whatever field was chosen before that. Typing goes nowhere until
   * a press lands: it was meant for the field the lost press would have
   * chosen. Survives the grant and a lost arm, because neither moves the
   * page's focus.
   */
  let textTargetLost = false;
  /**
   * A printable key's frames, held from its keydown until the rest of its
   * keystroke says what it did. A keyboard that is not yet composing can
   * start a composition with this very key (iOS WebKit marks neither
   * `isComposing` nor `keyCode` 229 on it), and a key that became part of a
   * composition must not also reach the page as a typed key. Its `input` of
   * `insertText` of its own character says it typed; `compositionstart`, or a
   * `beforeinput` or `input` of `insertCompositionText`, says it composed; a
   * keyup before either says it typed nothing here, which is still a key the
   * page should see. Only its own keystroke in this field decides it: focus
   * leaving, a lost text target, a press, a paste or a nav drops it unsent, so
   * the page never holds a key it was not told was released.
   *
   * Written only through `setPendingKey`, and by `abandonKeystrokes`.
   */
  let pendingKey: PendingKey | null = null;
  /**
   * The held key dropped when the window left (`abandonKeystrokes`), until
   * its keyup or the next keystroke. Its input may keep focus, so its text can
   * still come, and goes as typed where the key was, not on what is painted by
   * then.
   */
  let abandonedKey: PendingKey | null = null;
  /**
   * The page the host last reported on this stream, to tell a new page from a
   * repeat; `null` before its first report.
   */
  let navUrl: string | null = null;
  let navLoading = false;
  let suppressPointerId: number | null = null;
  // Only the pointer whose down entered the buffer can finish that click.
  // Once the matching up arrives the buffered pair is complete.
  let bufferedMousePointer: PressPointer | null = null;
  let pointerClickCount: PointerClickCount | null = null;
  const acceptedPointerDowns = new Map<
    ScreencastPointerInput["button"],
    PressPointer & {
      readonly frame: ScreencastPointerInput;
      /**
       * A press the page moved under before the grant, or aimed at no
       * painted frame: the rest of its gesture goes on the press's own frame, so it
       * lands or is refused with the press, and a page is never handed a
       * drag's moves and release without the press that began it.
       */
      readonly pinned: boolean;
    }
  >();
  const forwardedKeyDowns = new Map<string, ForwardedKeyDown>();
  const claimedLocalCodes = new Set<string>();

  /**
   * The element a pointer's coordinates are normalized against: whichever
   * plane is PAINTING, since exactly one ever is, and both are
   * `object-contain` inside the same overlay button. `null` for the whole
   * loader window - a mounted-but-blank `<video>` is not a surface - and a
   * pointer frame built against nothing is dropped rather than misaimed.
   */
  const paintSurface = (): HTMLElement | null =>
    (readVideoPainting() ? refs.videoRef.current : null) ??
    refs.imageRef.current;

  const presentedCastSequence = (): number | null =>
    captureMode === "jpeg" ? (presentedFrame?.sequence ?? null) : null;

  const typedStamp = (): TypedStamp =>
    captureMode === "video" ? {} : { castSequence: presentedCastSequence() };

  const setPendingKey = (next: PendingKey | null): void => {
    pendingKey = next;
    abandonedKey = null;
  };

  /** An epoch can only address the decoded video that the viewer sees. */
  const correlationToken = (): number | null => {
    if (captureMode === "video") {
      return readVideoPainting() ? viewportEpoch : null;
    }
    return presentedCastSequence();
  };

  const currentSurface = (): PressSurface => ({
    plane: captureMode,
    token: correlationToken(),
    run: captureMode === "video" ? null : (presentedFrame?.run ?? null),
  });

  /** No painted frame is a surface until one received from here on paints. */
  const retirePresentation = (): void => {
    receivedView = null;
    receivedRun += 1;
    retiredBefore = receivedRun + 1;
    presentedFrame = null;
  };

  /**
   * Whether a press still points at what it was aimed at. On the JPEG plane
   * it does while every frame received since it shows the page where the
   * press's frame did, painted yet or not: a page repainting in place (a
   * caret, a ticking clock, an animation elsewhere) has not moved the point
   * under the finger, and refusing on every repaint loses most taps on a page
   * that repaints often. A video-plane epoch moves only with the layout, so
   * there a new token is always moved content.
   *
   * This decides only what the person sees here (the keyboard, the text that
   * follows). The tap names the frame it was pressed on, and the host, which
   * knows every frame it sent and its epoch, decides whether it lands - and
   * drops the typing after one it refuses.
   */
  const pressStillAimed = (surface: PressSurface): boolean => {
    const token = correlationToken();
    if (surface.plane !== captureMode) return false;
    if (surface.token === null || token === null) return false;
    if (captureMode === "video") return surface.token === token;
    return surface.run !== null && surface.run === receivedRun;
  };

  /**
   * Whether a press the page moved under stays here, unsent: on a host that
   * does not judge one (`readHostJudgesStalePress`), as before it could. Until
   * the stream opens nobody knows which host it is, so a press made then is
   * held, and judged when it is sent.
   */
  const dropsStalePress = (aimed: boolean): boolean =>
    !aimed && streamOpen && !readHostJudgesStalePress();

  /**
   * What became of one touch tap, at debug level: a tap the page never
   * receives is otherwise silent on both sides of the wire.
   */
  const logTap = (outcome: string, downSequence: number | null): void => {
    appLogger.debug("screencast tap", {
      outcome,
      downSequence,
      // Not named for a token: the log sanitizer redacts any such field.
      currentFrameStamp: correlationToken(),
      captureMode,
      armEpoch: activeArmEpoch,
      frameWidth: frameSize?.width ?? null,
      frameHeight: frameSize?.height ?? null,
      surface: paintSurface() !== null,
    });
  };

  const armBuffer = createScreencastArmBuffer<
    ScreencastPointerInput,
    PressSurface
  >(
    () => {
      pendingInput = pendingInput.map((entry) =>
        entry.kind === "click" ? { kind: "lostPress" } : entry,
      );
      if (bufferedMousePointer === null) return;
      suppressPointerId = bufferedMousePointer.pointerId;
      bufferedMousePointer = null;
    },
    () =>
      streamOpen
        ? deriveSpecDeadlineMs(
            VIEWER_CONTROL_PLANE_DEADLINES.armBuffer,
            readControlPlaneRttMs(),
          )
        : null,
  );

  const sendWireInput = (
    frame: ScreencastInputFrame,
    channel: BrowserInputChannelLabel | null,
  ): void => {
    if (activeArmEpoch === null) return;
    if (frame.kind === "pointer" && frame.type === "down") {
      textTargetLost = false;
      setPendingKey(null);
    }
    if (frame.kind === "insertText") engageControl();
    // One encoder, two sinks: the DataChannels carry the SAME wire frame the
    // mux would have carried, so the host has a single parse path.
    const wire: BrowserScreencastClientFrame = {
      ...frame,
      hasBinaryPayload: false,
      armEpoch: activeArmEpoch,
      seq: inputSequence,
    };
    inputSequence += 1;
    const transport = inputTransport;
    const preferred =
      transport === null || captureMode !== "video" ? null : channel;
    // A move or wheel sent on the lossy channel while a reliable frame is
    // still unconsumed can overtake it, and the host's one sequence would then
    // reject the tap or key as stale. Behind it, on the ordered reliable
    // channel, it cannot.
    const label =
      preferred === "input-lossy" && unconsumedReliableSeq !== null
        ? "input-reliable"
        : preferred;
    if (
      label !== null &&
      transport !== null &&
      transport(label, JSON.stringify(wire))
    ) {
      if (preferred === "input-reliable") {
        // The host acks only what arrives on the mux, so the same frame goes
        // there too, under the same sequence. The host's watermark keeps
        // exactly one copy, in order: whichever arrives first, everything
        // after it in either stream carries a higher sequence. The ack that
        // copy earns is what says this frame has been consumed.
        unconsumedReliableSeq = wire.seq;
        lastMuxInputSeq = wire.seq;
        sendFrame(wire);
      }
      return;
    }
    // The host keeps one sequence for the mux and the channels, and the mux
    // runs behind them: a later frame sent on a channel would arrive first and
    // have this one rejected as stale. So the frames after it follow it on the
    // mux until the host acks it, and promotion takes the channel back then -
    // in either capture mode, since the plane can return to video before the
    // ack does.
    if (transport !== null) inputTransport = null;
    lastMuxInputSeq = wire.seq;
    sendFrame(wire);
  };

  /**
   * Adopt a pending transport as soon as the mux holds nothing this epoch -
   * at the arm itself (the host resets its `lastSeq` there, so nothing can
   * reorder against the channel), or later, when a host `inputAck` says the
   * mux has drained. The two transports have no ordering between them and the
   * mux runs seconds behind the channel, so a frame still in flight there
   * would arrive after - and be stale-rejected against - the first channel
   * frame that overtook it: a press left on the mux turns a drag into a hover.
   */
  const adoptPendingTransport = (): void => {
    if (pendingInputTransport === null || lastMuxInputSeq !== null) return;
    inputTransport = pendingInputTransport;
  };

  const releaseCapturedPointer = (): void => {
    const captured = capturedPointer;
    capturedPointer = null;
    if (captured === null) return;
    try {
      captured.element.releasePointerCapture(captured.pointerId);
    } catch {
      // Already released or the node is gone.
    }
  };

  // Budget: keys + wheel + clicks share the host's 120/s control window
  // (`BROWSER_CONTROL_MAX_FRAMES_PER_WINDOW`, browser-screencast-control.ts).
  // Coalescing every tick into at most one send per animation frame caps each
  // continuous stream at ~60/s, leaving headroom for keyboard bursts and
  // clicks sharing the same budget.
  const moveInput = rafCoalescer(
    (_pending, next) => next,
    (frame) => {
      sendWireInput(frame, "input-lossy");
    },
  );
  const sendWheel = (
    frame: ScreencastPointerInput,
    channel: BrowserInputChannelLabel,
  ): void => {
    moveInput.flush();
    sendWireInput(frame, channel);
  };
  /**
   * A wheel of a viewer that holds the claim. One more tick of a scroll is
   * droppable; an unaimed wheel scrolls nothing and is sent only to take
   * control, so losing it would leave the tab with whoever was driving.
   */
  const sendLiveWheel = (frame: ScreencastPointerInput): void =>
    sendWheel(frame, namesNoSurface(frame) ? "input-reliable" : "input-lossy");
  const wheelInput = rafCoalescer(
    // An unaimed wheel only takes control, which the aimed one does too.
    (pending, next) =>
      namesNoSurface(next)
        ? pending
        : {
            ...next,
            deltaX: pending.deltaX + next.deltaX,
            deltaY: pending.deltaY + next.deltaY,
          },
    sendLiveWheel,
  );

  // A pending wheel and the discrete input that follows it have to take the
  // same ordered paths. Once a wheel's own animation frame sends it, that
  // continuous input remains droppable.
  const sendInput = (frame: ScreencastInputFrame): void => {
    moveInput.flush();
    const wheel = wheelInput.take();
    if (wheel !== null) sendWireInput(wheel, "input-reliable");
    sendWireInput(frame, inputTransportLabel(frame));
  };

  // The chain describes what the page received, using the original press
  // times even when several clicks reach the page together on arm.
  const sendPointerDown = (
    frame: ScreencastPointerInput,
    press: PointerPress,
  ): ScreencastPointerInput => {
    const counted = nextPointerClickCount(pointerClickCount, press, press.at);
    pointerClickCount = counted;
    const down = { ...frame, clickCount: counted.count };
    sendInput(down);
    return down;
  };

  const sendPointerClick = (
    down: ScreencastPointerInput,
    up: ScreencastPointerInput,
    press: PointerPress,
  ): void => {
    const { clickCount } = sendPointerDown(down, press);
    sendInput({ ...up, clickCount });
  };

  const invalidateTextTarget = (by: CompositionVoid): void => {
    setPendingKey(null);
    // A composition already displaced is cancelled for good: a navigation
    // after it must not have its commit take control.
    if (composing && compositionVoidedBy !== "displaced") {
      compositionVoidedBy = by;
    }
  };

  const resetTransientInput = (): void => {
    armBuffer.drop();
    // A press discarded here never reached the page, so the field it chose
    // never took focus: the text that follows must not reach the old one. A
    // finger still down and not yet scrolling is such a press too: its
    // release, with nothing left to end, records nothing.
    if (
      (activeTouch !== null && !activeTouch.scrolling) ||
      pendingInput.some(
        (entry) =>
          entry.kind === "tap" ||
          entry.kind === "click" ||
          entry.kind === "lostPress",
      )
    ) {
      textTargetLost = true;
    }
    activeTouch = null;
    pendingInput = [];
    setPendingKey(null);
    forwardedKeyDowns.clear();
    claimedLocalCodes.clear();
    suppressPointerId = null;
    acceptedPointerDowns.clear();
    pointerClickCount = null;
    moveInput.cancel();
    wheelInput.cancel();
    releaseCapturedPointer();
  };

  const resetLocalArmRefs = (): number | null => {
    const armEpoch = activeArmEpoch ?? desiredArmEpoch;
    desiredArmEpoch = null;
    activeArmEpoch = null;
    lastMuxInputSeq = null;
    unconsumedReliableSeq = null;
    gestureArmed = false;
    // The card answers only the current dialog, so dropping it takes the card
    // down: left up, it could never be answered, and the host's settle for it
    // would find nothing here to match.
    if (activeDialog !== null) {
      activeDialog = null;
      listeners.onDialogSettled();
    }
    composing = false;
    resetTransientInput();
    return armEpoch;
  };

  const newArmRequest = (kind: "arm" | "preArm"): ScreencastArmRequest => {
    armEpochCounter += 1;
    desiredArmEpoch = armEpochCounter;
    inputSequence = 0;
    pendingArmIsPreArm = kind === "preArm";
    gestureArmed = kind === "arm";
    return { kind, hasBinaryPayload: false, armEpoch: armEpochCounter };
  };

  const sendArmRequest = (kind: "arm" | "preArm"): void => {
    sendFrame(newArmRequest(kind));
  };

  /**
   * Promote the claim this tile already holds into control. A pre-armed tile
   * is already armed at the host, so there is no frame to send and nothing to
   * wait for - only the render (and the move forwarding) to catch up.
   */
  const engageControl = (): void => {
    if (gestureArmed) return;
    gestureArmed = true;
    if (activeArmEpoch !== null) listeners.onControlEngaged(activeArmEpoch);
  };

  const preArm = (): void => {
    if (desiredArmEpoch !== null || activeArmEpoch !== null || preArmDenied) {
      return;
    }
    sendArmRequest("preArm");
  };

  /**
   * The arm a deliberate gesture needs - a press, or a nav from the toolbar:
   * a real one. A speculative claim still in flight is REPLACED rather than
   * waited on, because it may be refused, and the gesture is itself the
   * authorization to take control from whoever holds it. The refusal for the
   * superseded epoch is ignored on arrival (neither the desired nor the active
   * epoch matches it any more).
   */
  const armForGesture = (): void => {
    if (activeArmEpoch !== null) {
      engageControl();
      return;
    }
    if (desiredArmEpoch === null || pendingArmIsPreArm) sendArmRequest("arm");
    else gestureArmed = true;
  };

  const clearLocalArm = (notifyHost: boolean): void => {
    const armEpoch = resetLocalArmRefs();
    listeners.onLocalArmCleared();
    if (!notifyHost || armEpoch === null) return;
    sendFrame({ kind: "disarm", hasBinaryPayload: false, armEpoch });
  };

  const detachLocalArm = (): void => {
    const armEpoch = resetLocalArmRefs();
    if (armEpoch === null) return;
    sendFrame({ kind: "disarm", hasBinaryPayload: false, armEpoch });
  };

  /**
   * Sends the buffered mouse gesture, and says whether it still pointed at
   * what it was aimed at. It goes whole - the press, the moves of a drag, the
   * release - and every frame of it names the frame it was pressed on (a JPEG
   * `castSequence`, or a video `viewportEpoch`), so the host lands it on the
   * picture the person saw or refuses all of it. It goes even when the page
   * has moved under it (`pressStillAimed`), to a host that judges it
   * (`dropsStalePress`): the host refuses it then, and its press takes
   * control all the same. A press still held goes on its own, and
   * the rest of the gesture follows it live. `false` with no gesture held.
   */
  const deliverArmBuffer = (press: PointerPress): boolean => {
    const pointer = bufferedMousePointer;
    const gesture = armBuffer.take();
    if (gesture === null) return false;
    const aimed = pressStillAimed(gesture.surface);
    if (dropsStalePress(aimed)) {
      // A press still held goes no further either. A gesture that already
      // ended holds no pointer, and a later press may own the suppression.
      if (pointer !== null) suppressPointerId = pointer.pointerId;
      bufferedMousePointer = null;
      return false;
    }
    const down = sendPointerDown(gesture.down, press);
    for (const move of gesture.moves) sendInput(onFrameOf(down, move));
    if (gesture.up === null) {
      bufferedMousePointer = null;
      if (pointer !== null) {
        acceptedPointerDowns.set(down.button, {
          ...pointer,
          frame: down,
          pinned: !aimed,
        });
      }
    } else {
      sendInput({
        ...onFrameOf(down, gesture.up),
        clickCount: down.clickCount,
      });
    }
    return aimed;
  };

  /**
   * A held wheel as it is sent: on what is painting now, since a repaint does
   * not change what scrolling by a delta means. One made on no painted frame,
   * or on a page that has navigated since, has no such claim on what is
   * painting now: a host that judges it gets it as it was made, for that host
   * to refuse and give control for.
   */
  const mapReplayWheel = (
    entry: Extract<PendingInput, { kind: "wheel" }>,
  ): ScreencastPointerInput | null => {
    const { aimed, navigated, travel } = entry;
    const asMade: ScreencastPointerInput =
      aimed === null
        ? UNAIMED_WHEEL
        : { ...aimed, deltaX: travel.deltaX, deltaY: travel.deltaY };
    const judged = readHostJudgesStalePress();
    if (judged && (navigated || aimed === null)) return asMade;
    return buildWheelFrame(travel, true) ?? (judged ? asMade : null);
  };

  /**
   * A key held for the grant, or its release. Typing after a press the page
   * never received goes nowhere, as a live key does (see `textTargetLost`),
   * and a release goes only where its key went.
   */
  const replayHeldKey = (
    entry: Extract<PendingInput, { kind: "key" | "keyUp" }>,
  ): void => {
    if (entry.kind === "key") {
      if (!textTargetLost) forwardKeyDown(entry.identity, entry.down);
      return;
    }
    if (forwardedKeyDowns.delete(entry.identity)) sendInput(entry.frame);
  };

  /** Sends a queued tap, and says whether it still pointed where it was aimed. */
  const replayHeldTap = (
    entry: Extract<PendingInput, { kind: "tap" }>,
  ): boolean => {
    const aimed = pressStillAimed(entry.surface);
    logTap(aimed ? "sent-on-arm" : "stale-on-arm", entry.surface.token);
    if (dropsStalePress(aimed)) return false;
    sendPointerClick(entry.down, entry.up, entry.press);
    return aimed;
  };

  const replayHeldPress = (
    entry: Extract<PendingInput, { kind: "tap" | "click" }>,
  ): boolean =>
    entry.kind === "tap" ? replayHeldTap(entry) : deliverArmBuffer(entry.press);

  /**
   * The input made while the arm request was in flight, replayed in the order
   * it was made now that there is an epoch to stamp it with. Without this the
   * whole first interaction with a freshly-opened tile is lost: arming is a
   * round trip, and on a relay it easily outlasts a swipe, a tap or a word.
   *
   * A stale TAP - one whose page has moved under it (`pressStillAimed`) - is
   * still sent to a host that judges it (`dropsStalePress`), naming the frame
   * the finger landed on, as a stale mouse gesture is: the host refuses it
   * rather than clicking whatever moved into that spot, and the tap takes
   * control all the same. Here it is a lost press. Text typed after a press
   * the page never received is dropped (see `textTargetLost`).
   *
   * A held wheel goes reliably, unlike a live one: it asked for control, and
   * may be all there is to take it. For what it names see `mapReplayWheel`.
   */
  const flushPendingInput = (): void => {
    const queued = pendingInput;
    pendingInput = [];
    if (activeArmEpoch === null) return;
    let discardedOnReplay = false;
    for (const entry of foldHeldWheels(queued)) {
      switch (entry.kind) {
        case "wheel": {
          const wheel = mapReplayWheel(entry);
          if (wheel !== null) sendWheel(wheel, "input-reliable");
          break;
        }
        case "tap":
        case "click":
          if (!replayHeldPress(entry)) {
            discardedOnReplay = true;
            noteLostPress();
          }
          break;
        case "lostPress":
          noteLostPress();
          break;
        case "claim":
          sendWheel(UNAIMED_WHEEL, "input-reliable");
          break;
        case "text":
          if (!textTargetLost) {
            sendInput({ kind: "insertText", text: entry.text, ...entry.stamp });
          }
          break;
        case "key":
        case "keyUp":
          replayHeldKey(entry);
          break;
        case "nav":
          sendInput(entry.frame);
          break;
      }
    }
    // After a stale replay, the first live press starts its own chain.
    if (discardedOnReplay) pointerClickCount = null;
  };

  const noteArmed = (armEpoch: number): void => {
    // The host resets its `lastSeq` on every arm, so this epoch starts with an
    // empty mux by definition.
    lastMuxInputSeq = null;
    unconsumedReliableSeq = null;
    preArmDenied = false;
    adoptPendingTransport();
    activeArmEpoch = armEpoch;
    if (gestureArmed) listeners.onControlEngaged(armEpoch);
    flushPendingInput();
  };

  /**
   * Typing that must not reach the page still takes control. It was made for
   * a page that has navigated since, and the host cannot always tell: it does
   * not judge typing on video, nor a navigation it has not heard of. So an
   * unaimed wheel goes in its place, once for however much was typed, and the
   * typing that follows lands. An older host is sent nothing, as before.
   */
  const claimControl = (): void => {
    if (!readHostJudgesStalePress()) return;
    if (activeArmEpoch !== null) {
      sendWheel(UNAIMED_WHEEL, "input-reliable");
      return;
    }
    if (pendingInput.some((entry) => entry.kind === "claim")) return;
    pendingInput.push({ kind: "claim" });
  };

  /**
   * The page navigated under the input held for the grant. Typing goes no
   * further (`claimControl`). A click, a tap and a scroll name the frame they
   * were made on, so they go as they were made and the host refuses them if
   * that page is gone; an older host would land some of them, so there only a
   * tap is kept, judged on its frame when it is replayed (`pressStillAimed`).
   * A nav is a request about no page at all.
   */
  const carryHeldInputAcrossNavigation = (): void => {
    const judged = readHostJudgesStalePress();
    if (!judged) armBuffer.drop();
    const held = pendingInput;
    pendingInput = [];
    for (const entry of held) {
      switch (entry.kind) {
        case "text":
        case "key":
        case "keyUp":
        case "claim":
          claimControl();
          break;
        case "wheel":
          if (judged) pendingInput.push({ ...entry, navigated: true });
          break;
        case "click":
        case "lostPress":
        case "nav":
        case "tap":
          pendingInput.push(entry);
          break;
      }
    }
  };

  /**
   * Text the person committed into the IME input. Typing into the tab is
   * reaching for it, as a press is, so a tile without control asks for it
   * and holds the text until the grant: focus left here by another device
   * taking control, or by the window handing it back, has nothing else to
   * re-arm it. A refused or lost arm drops the held text with the rest of
   * the transient input.
   */
  const commitText = (text: string, stamp: TypedStamp): void => {
    if (activeArmEpoch !== null) {
      if (!textTargetLost) sendInput({ kind: "insertText", text, ...stamp });
      return;
    }
    armForGesture();
    // A same-URL reload can report loading both before and after committing
    // the new document. Holding text now risks replaying it across that
    // boundary on a peer that cannot check the presented frame.
    if (navLoading) {
      claimControl();
      return;
    }
    let held = 0;
    for (const entry of pendingInput) {
      if (entry.kind === "text") held += entry.text.length;
    }
    const kept = text.slice(0, Math.max(0, PENDING_TEXT_LIMIT - held));
    if (kept === "") return;
    const last = pendingInput.at(-1);
    // A video stamp's `castSequence` is absent and a JPEG one's never is, so
    // text typed on the two planes never merges.
    if (
      last?.kind === "text" &&
      last.stamp.castSequence === stamp.castSequence
    ) {
      pendingInput[pendingInput.length - 1] = {
        kind: "text",
        text: last.text + kept,
        stamp,
      };
      return;
    }
    pendingInput.push({ kind: "text", text: kept, stamp });
  };

  /**
   * The open composition's text past what a press already committed of it. A
   * conversion that rewrote that part (kana to kanji) adds nothing.
   */
  const addedToComposition = (composed: string): string => {
    const committed = compositionCommitted ?? "";
    return composed.startsWith(committed)
      ? composed.slice(committed.length)
      : "";
  };

  /**
   * A press commits the open composition, as a tap elsewhere does in a
   * browser: what the input holds of it goes to the field it was typed for,
   * ahead of the press. The keyboard's own composition stays open, so what it
   * adds afterwards goes to the field the press chose.
   */
  const commitCompositionForPress = (): void => {
    if (!composing || compositionVoidedBy !== null) {
      invalidateTextTarget("displaced");
      return;
    }
    setPendingKey(null);
    const composed = refs.imeInputRef.current?.value ?? "";
    const added = addedToComposition(composed);
    if (added !== "") commitText(added, typedStamp());
    compositionCommitted = composed;
  };

  /** A press refused before it reached the page, in the order it was made. */
  const noteLostPress = (): void => {
    // A press the page never received breaks its multi-click chain.
    pointerClickCount = null;
    if (activeArmEpoch === null) {
      pendingInput.push({ kind: "lostPress" });
      return;
    }
    textTargetLost = true;
    setPendingKey(null);
  };

  /**
   * A scroll made before the grant - a mouse wheel, or a finger translated
   * into one. Scrolling the tab is reaching for it, as a press is, so it asks
   * for control and is held for `noteArmed` to replay; consecutive wheels
   * made on one frame fold into one entry, and anything in between ends the
   * run, so the scroll either side of it stays on its own side. Those made on
   * different frames stay apart until then, when it is known whether a
   * navigation came between (`foldHeldWheels`). It was meant for the page that
   * was showing, so one made during a load is one a navigation has crossed
   * (`carryHeldInputAcrossNavigation`).
   */
  const holdWheel = (travel: WheelTravel): void => {
    armForGesture();
    if (navLoading && !readHostJudgesStalePress()) return;
    const aimed = buildWheelFrame(travel, true);
    const last = pendingInput.at(-1);
    if (
      last?.kind === "wheel" &&
      last.navigated === navLoading &&
      sameAim(last.aimed, aimed)
    ) {
      pendingInput[pendingInput.length - 1] = {
        ...last,
        travel: addTravel(last.travel, travel),
        aimed,
      };
      return;
    }
    pendingInput.push({
      kind: "wheel",
      travel,
      aimed,
      navigated: navLoading,
    });
  };

  /**
   * A key that types nothing (Enter, Escape, Tab, an arrow), pressed before
   * the grant: held as itself, stamped when it was typed, for `noteArmed` to
   * forward. Held once - its auto-repeat while the arm is in flight adds
   * nothing the page needs - and, like held text, not across a navigation.
   */
  const holdKey = (event: KeyReleaseEvent): void => {
    if (event.repeat) return;
    if (navLoading) {
      claimControl();
      return;
    }
    const { identity, down } = prepareKeyDown(event, typedStamp());
    pendingInput.push({ kind: "key", identity, down });
  };

  /** The keys held for the grant whose release is not held with them. */
  const keysHeldForGrant = (): ReadonlyMap<string, ForwardedKeyDown> => {
    const held = new Map<string, ForwardedKeyDown>();
    for (const entry of pendingInput) {
      if (entry.kind === "key") held.set(entry.identity, entry.down);
      else if (entry.kind === "keyUp") held.delete(entry.identity);
    }
    return held;
  };

  /**
   * The release of a key still held for the grant goes with it, so the page
   * is never left holding a key it was not told was released. `false` when
   * no such key is held.
   */
  const holdKeyUp = (event: KeyReleaseEvent): boolean => {
    const code = screencastKeyCode(event);
    const identity = keyReleaseIdentity(code, event.key);
    const held = keysHeldForGrant().get(identity);
    if (held === undefined) return false;
    pendingInput.push({
      kind: "keyUp",
      identity,
      frame: {
        kind: "keyboard",
        type: "keyUp",
        code,
        ...screencastHistoryKey(event, isMac(), held.hostIsMac),
        autoRepeat: event.repeat,
      },
    });
    return true;
  };

  const requestNav = (frame: ScreencastNavInput): void => {
    invalidateTextTarget("displaced");
    if (activeArmEpoch !== null) {
      sendInput(frame);
      return;
    }
    pendingInput.push({ kind: "nav", frame });
    armForGesture();
  };

  const releaseForwardedKeys = (codeLessOnly: boolean): void => {
    for (const [identity, { frame }] of forwardedKeyDowns) {
      if (codeLessOnly && frame.code !== "") continue;
      forwardedKeyDowns.delete(identity);
      sendInput(releaseOf(frame));
    }
  };

  const releaseForwardedPageKeys = (): void => releaseForwardedKeys(false);

  /**
   * The window left, so the rest of a keystroke may never come: it blurred,
   * or its document hid, which is all Android's WebView reports of an app
   * switch, and which leaves focus where it was. A key the page has not been
   * sent is dropped. One it was told is down, or will be at the grant, gets
   * its release.
   */
  const abandonKeystrokes = (): void => {
    claimedLocalCodes.clear();
    abandonedKey = pendingKey ?? abandonedKey;
    pendingKey = null;
    for (const [identity, { frame }] of keysHeldForGrant()) {
      pendingInput.push({ kind: "keyUp", identity, frame: releaseOf(frame) });
    }
    releaseForwardedPageKeys();
  };

  /**
   * Ends each press whose own release will not come: drops one still held for
   * the grant, and lets go, on the page, of each button it was sent.
   */
  const endLostPresses = (
    lost: (pointer: PressPointer) => boolean,
    modifiers: number,
  ): void => {
    if (bufferedMousePointer !== null && lost(bufferedMousePointer)) {
      armBuffer.drop();
    }
    if (activeArmEpoch === null) return;
    for (const [button, accepted] of acceptedPointerDowns) {
      if (!lost(accepted)) continue;
      acceptedPointerDowns.delete(button);
      sendInput({ ...accepted.frame, type: "up", buttons: 0, modifiers });
    }
  };

  /** Ends every press of one mouse or pen, or of all of them for `null`. */
  const endPresses = (pointerId: number | null, modifiers: number): void => {
    const ends = (id: number): boolean =>
      pointerId === null || id === pointerId;
    endLostPresses((pointer) => ends(pointer.pointerId), modifiers);
    // Dropping a press suppresses the rest of it, which is not coming either.
    if (suppressPointerId !== null && ends(suppressPointerId)) {
      suppressPointerId = null;
    }
    if (capturedPointer !== null && ends(capturedPointer.pointerId)) {
      releaseCapturedPointer();
    }
  };

  /**
   * The document hid, so the release of a press under way may never come. A
   * window blur ends none: a captured pointer still reports its release.
   */
  const abandonPointers = (): void => {
    activeTouch = null;
    endPresses(null, 0);
  };

  const buildPointerFrame = (request: {
    readonly event: PointerLike;
    readonly type: ScreencastPointerInput["type"];
    readonly clampToEdge: boolean;
    readonly deltaX: number;
    readonly deltaY: number;
  }): ScreencastPointerInput | null => {
    return buildScreencastPointerFrame({
      event: request.event,
      type: request.type,
      clampToEdge: request.clampToEdge,
      deltaX: request.deltaX,
      deltaY: request.deltaY,
      clickCount: 0,
      correlationToken: correlationToken(),
      captureMode,
      surface: paintSurface(),
      frameSize,
    });
  };

  const buildWheelFrame = (
    travel: WheelTravel,
    clampToEdge: boolean,
  ): ScreencastPointerInput | null =>
    buildPointerFrame({
      event: travel.pointer,
      type: "wheel",
      clampToEdge,
      deltaX: travel.deltaX,
      deltaY: travel.deltaY,
    });

  /**
   * A wheel of a viewer that holds the claim. With no point on a painted frame
   * to aim at it goes unaimed, as a press does (`pressFrame`).
   */
  const liveWheelFrame = (
    travel: WheelTravel,
    clampToEdge: boolean,
  ): ScreencastPointerInput | null =>
    buildWheelFrame(travel, clampToEdge) ??
    (readHostJudgesStalePress() ? UNAIMED_WHEEL : null);

  /**
   * The frame for a press or its release. With no point on a painted frame
   * to aim at - nothing painted, or a press in the band beside the frame - it
   * names no surface, for a host that judges an unaimed press
   * (`dropsStalePress`): it takes control there and lands nothing. On an
   * older host such a press stays here, as before. A move never goes
   * unaimed: it takes no control.
   */
  const pressFrame = (
    event: PointerLike,
    type: "down" | "up",
    clampToEdge: boolean,
  ): ScreencastPointerInput | null =>
    buildPointerFrame({ event, type, clampToEdge, deltaX: 0, deltaY: 0 }) ??
    (dropsStalePress(false) ? null : buildUnaimedPointerFrame(event, type));

  /** What an unaimed press was aimed at: nothing, so it is never still aimed. */
  const unaimedSurface = (): PressSurface => ({
    plane: captureMode,
    token: null,
    run: null,
  });

  /**
   * The overlay button by ref, NOT `event.currentTarget`: a touch tap is
   * replayed out of the tile's gesture buffer at pointerup, by which time
   * React has nulled `currentTarget` on the stored down event - and it is the
   * same node either way, since the ref and these handlers sit on one button.
   */
  const capturePointer = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    const element = refs.overlayButtonRef.current;
    if (element === null) return;
    try {
      element.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort; local teardown still needs the id.
    }
    capturedPointer = { element, pointerId: event.pointerId };
  };

  const suppressMousePress = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    // Keep a rejected press's release local without taking capture away
    // from another pointer whose press is still in flight.
    if (capturedPointer === null) capturePointer(event);
    suppressPointerId = event.pointerId;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    event.preventDefault();
    commitCompositionForPress();
    // A primary press begins only with no other press of its pointer type
    // under way, so one still held here lost its release.
    if (event.isPrimary) {
      endLostPresses(
        ({ pointerType }) => pointerType === event.pointerType,
        inputModifiers(event),
      );
    }
    if (suppressPointerId === event.pointerId) suppressPointerId = null;
    if (activeArmEpoch === null) armForGesture();
    else engageControl();
    const frame = pressFrame(event, "down", false);
    const accepted = acceptedPointerDowns.get(pointerButton(event.button));
    // The wire carries one owner per button. A second local pointer cannot
    // press that button until the owner releases it.
    if (frame === null || accepted !== undefined) {
      if (accepted?.pointerId !== event.pointerId) {
        suppressMousePress(event);
      }
      noteLostPress();
    } else if (activeArmEpoch !== null) {
      capturePointer(event);
      const down = sendPointerDown(frame, pointerPress(event));
      const unaimed = namesNoSurface(frame);
      acceptedPointerDowns.set(frame.button, {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        frame: down,
        pinned: unaimed,
      });
      if (unaimed) noteLostPress();
    } else if (event.button !== 0 || armBuffer.hasPending()) {
      suppressMousePress(event);
      noteLostPress();
    } else {
      capturePointer(event);
      bufferedMousePointer = {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
      };
      armBuffer.storeDown({
        payload: frame,
        surface: namesNoSurface(frame) ? unaimedSurface() : currentSurface(),
        isPrimary: true,
      });
      pendingInput.push({ kind: "click", press: pointerPress(event) });
    }
    refs.imeInputRef.current?.focus();
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    // A pointer holding no button has let go of any it pressed.
    if (event.buttons === 0) {
      endPresses(event.pointerId, inputModifiers(event));
    }
    if (suppressPointerId === event.pointerId) return;
    if (bufferedMousePointer?.pointerId === event.pointerId) {
      const move = buildPointerFrame({
        event,
        type: "move",
        clampToEdge: true,
        deltaX: 0,
        deltaY: 0,
      });
      if (move !== null) armBuffer.noteMove(move);
      return;
    }
    // A hover-only claim forwards nothing: the pointer crossing a tile must
    // not drive the remote cursor.
    if (activeArmEpoch === null || !gestureArmed) return;
    const frame = buildPointerFrame({
      event,
      type: "move",
      clampToEdge: event.buttons !== 0,
      deltaX: 0,
      deltaY: 0,
    });
    if (frame === null) return;
    for (const accepted of acceptedPointerDowns.values()) {
      if (accepted.pinned && accepted.pointerId === event.pointerId) {
        moveInput.schedule(onFrameOf(accepted.frame, frame));
        return;
      }
    }
    moveInput.schedule(frame);
  };

  const releaseSuppressedPointer = (pointerId: number): boolean => {
    if (suppressPointerId !== pointerId) return false;
    suppressPointerId = null;
    if (capturedPointer?.pointerId === pointerId) {
      releaseCapturedPointer();
    }
    return true;
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (releaseSuppressedPointer(event.pointerId)) return;
    if (bufferedMousePointer?.pointerId === event.pointerId) {
      bufferedMousePointer = null;
      const frame = pressFrame(event, "up", true);
      if (capturedPointer?.pointerId === event.pointerId) {
        releaseCapturedPointer();
      }
      if (frame !== null) {
        armBuffer.storeMatchingUp({
          payload: frame,
          isPrimary: event.button === 0,
        });
      } else {
        armBuffer.drop();
      }
      return;
    }
    const accepted =
      activeArmEpoch === null
        ? undefined
        : acceptedPointerDowns.get(pointerButton(event.button));
    if (accepted?.pointerId === event.pointerId) {
      const down = accepted.frame;
      acceptedPointerDowns.delete(down.button);
      const frame = buildPointerFrame({
        event,
        type: "up",
        clampToEdge: true,
        deltaX: 0,
        deltaY: 0,
      });
      // The release of a press the page took is owed even with nothing on
      // screen to aim it at: it goes against the press's own frame, and the
      // host lets go where the press went, with the keys held now.
      sendInput(
        frame === null
          ? {
              ...down,
              type: "up",
              buttons: event.buttons,
              modifiers: inputModifiers(event),
            }
          : {
              ...(accepted.pinned ? onFrameOf(down, frame) : frame),
              clickCount: down.clickCount,
            },
      );
    }
    if (capturedPointer?.pointerId === event.pointerId) {
      releaseCapturedPointer();
    }
  };

  const onPointerCancel = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    if (releaseSuppressedPointer(event.pointerId)) return;
    endPresses(event.pointerId, inputModifiers(event));
    moveInput.cancel();
    wheelInput.cancel();
  };

  /**
   * A touch pointer as the encoder wants to see it. The DOM event reports a
   * finger as `button 0 / buttons 1` for its whole life, which is right for the
   * synthesized click and wrong for the synthesized wheel - a wheel carrying a
   * held left button reads on the page as a button-down drag, which is the
   * text selection this translation exists to avoid.
   */
  const touchPointerLike = (
    event: ReactPointerEvent<HTMLButtonElement>,
    buttons: number,
  ): PointerLike => ({
    clientX: event.clientX,
    clientY: event.clientY,
    button: 0,
    buttons,
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
  });

  const onTouchPointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    event.preventDefault();
    // A second finger is a pinch or a stray palm, neither of which this
    // translation represents; leaving the first one in charge keeps the
    // in-flight scroll coherent instead of tearing between two origins. A
    // primary touch is no second finger: it begins only with no other finger
    // down, so the one in charge lifted unreported.
    if (activeTouch !== null && !event.isPrimary) return;
    capturePointer(event);
    const downFrame = pressFrame(touchPointerLike(event, 1), "down", true);
    activeTouch = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      downSurface:
        downFrame !== null && namesNoSurface(downFrame)
          ? unaimedSurface()
          : currentSurface(),
      downFrame,
      lastX: event.clientX,
      lastY: event.clientY,
      scrolling: false,
    };
    // Arming on press, not on the tap that may follow, so the round trip
    // overlaps the gesture and a scroll can start delivering on the first move.
    armForGesture();
  };

  /**
   * One finger-travel segment, as the page should receive it: inverted, because
   * the page follows the finger, and in client pixels - the same unit
   * `handleWheel` converts its own into. Shared by the move handler and the
   * release, which has its own final segment to account for.
   */
  const translateTouchScroll = (
    event: ReactPointerEvent<HTMLButtonElement>,
    deltaX: number,
    deltaY: number,
  ): void => {
    if (deltaX === 0 && deltaY === 0) return;
    const travel: WheelTravel = {
      pointer: touchPointerLike(event, 0),
      // Not `-deltaX`, whose negative zero a JSON frame turns into zero.
      deltaX: 0 - deltaX,
      deltaY: 0 - deltaY,
    };
    if (activeArmEpoch === null) {
      holdWheel(travel);
      return;
    }
    const frame = liveWheelFrame(travel, true);
    if (frame === null) return;
    wheelInput.flush();
    sendLiveWheel(frame);
  };

  /** Whether the finger has travelled far enough to mean a scroll. */
  const travelExceedsSlop = (
    touch: ActiveTouch,
    clientX: number,
    clientY: number,
  ): boolean =>
    Math.abs(clientX - touch.startX) > TOUCH_SCROLL_SLOP_PX ||
    Math.abs(clientY - touch.startY) > TOUCH_SCROLL_SLOP_PX;

  const onTouchPointerMove = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    const touch = activeTouch;
    if (touch === null || touch.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - touch.lastX;
    const deltaY = event.clientY - touch.lastY;
    if (!touch.scrolling) {
      if (!travelExceedsSlop(touch, event.clientX, event.clientY)) return;
      touch.scrolling = true;
    }
    touch.lastX = event.clientX;
    touch.lastY = event.clientY;
    translateTouchScroll(event, deltaX, deltaY);
  };

  /** Why a released tap goes nowhere, or `null` when it is sent. */
  const lostTapOutcome = (
    aimed: boolean,
    pressed: ScreencastPointerInput | null,
  ): string | null => {
    if (dropsStalePress(aimed)) return "stale-frame";
    if (pressed === null) return aimed ? "unmapped" : "stale-frame";
    if (!acceptedPointerDowns.has(pressed.button)) return null;
    return aimed ? "button-held" : "stale-frame";
  };

  const onTouchPointerUp = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    const touch = activeTouch;
    if (touch === null || touch.pointerId !== event.pointerId) return;
    activeTouch = null;
    releaseCapturedPointer();
    // The release carries its own displacement. A flick can cross the slop
    // between the last `pointermove` and the `pointerup` - browsers coalesce
    // moves, and a fast one may report almost none - so judging the gesture on
    // `scrolling` alone would call that a tap, click where the finger LANDED,
    // and raise the keyboard over what the user meant as a scroll.
    const scrolled =
      touch.scrolling || travelExceedsSlop(touch, event.clientX, event.clientY);
    if (scrolled) {
      logTap("scroll", touch.downSurface.token);
      // And the final segment is part of the scroll, whether it is what tipped
      // the gesture over the slop or the tail of one already under way.
      translateTouchScroll(
        event,
        event.clientX - touch.lastX,
        event.clientY - touch.lastY,
      );
      return;
    }
    commitCompositionForPress();
    const downSequence = touch.downSurface.token;
    // A tap belongs to the page as it stood under the press. Once that has
    // moved (`pressStillAimed`), the coordinates describe content that has
    // been replaced: here it is a lost press, with no keyboard raised for it.
    // To a host that judges it (`dropsStalePress`) it still goes, naming the
    // frame it was pressed on, and BOTH delivery paths send it, so the answer
    // does not depend on how busy the host happened to be: the host refuses
    // it, and it takes control all the same.
    // A repaint that left the page where it was moves nothing, and the host
    // lands that tap.
    const aimed = pressStillAimed(touch.downSurface);
    const pressed = touch.downFrame;
    const lost = lostTapOutcome(aimed, pressed);
    if (pressed === null || lost !== null) {
      logTap(lost ?? "unmapped", downSequence);
      noteLostPress();
      return;
    }
    // A tap is a click, and a click is where typing goes - so the hidden IME
    // input takes focus, raising the phone's keyboard. It happens HERE, after
    // the checks above, and only for a tap still aimed: focusing for any other
    // raises the keyboard over a tap the page never receives, leaving it
    // covering the screen. Still inside the pointer-up handler, so it is still
    // the user gesture iOS requires. Nothing has to undo it: only a deliberate
    // release disarms, so focus leaving the IME input later costs the tile
    // nothing.
    const released: ScreencastPointerInput = {
      ...pressed,
      type: "up",
      buttons: 0,
      modifiers: inputModifiers(event),
    };
    const press = pointerPress({
      button: 0,
      clientX: touch.startX,
      clientY: touch.startY,
    });
    if (aimed) refs.imeInputRef.current?.focus();
    if (activeArmEpoch !== null) {
      logTap(aimed ? "sent" : "stale-frame", downSequence);
      sendPointerClick(pressed, released, press);
      if (!aimed) noteLostPress();
      return;
    }
    // A stale tap is judged again, and lost, when it is replayed.
    logTap(aimed ? "queued" : "stale-frame", downSequence);
    // Still waiting on the host's `armed`: queue the pair behind whatever the
    // finger did before it.
    pendingInput.push({
      kind: "tap",
      down: pressed,
      up: released,
      surface: touch.downSurface,
      press,
    });
  };

  const onTouchPointerCancel = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    // Only the finger that owns the gesture may end it. An ignored second
    // touch cancels routinely - the browser reclaims it - and tearing down on
    // that would strand the primary finger's scroll mid-drag.
    const touch = activeTouch;
    if (touch === null || touch.pointerId !== event.pointerId) return;
    activeTouch = null;
    // Only the gesture in flight is abandoned; gestures already completed into
    // the queue were the user's and still owed to the page.
    releaseCapturedPointer();
  };

  const forwardKeyDown = (identity: string, down: ForwardedKeyDown): void => {
    forwardedKeyDowns.set(identity, down);
    sendInput(down.frame);
  };

  const heldKeyIdentity = (
    code: string,
    event: KeyReleaseEvent,
    includePending: boolean,
  ): string => {
    const exact = keyReleaseIdentity(code, event.key);
    const pending = includePending ? pendingKey : null;
    if (
      code !== "" ||
      forwardedKeyDowns.has(exact) ||
      pending?.identity === exact
    ) {
      return exact;
    }
    if (event.key.length !== 1) return exact;
    // A unique case match is stronger than a change to an unrelated glyph.
    // For other glyphs, only a key whose Shift state changed can match.
    const candidates = Array.from(forwardedKeyDowns).filter(
      ([identity]) => identity !== pending?.identity,
    );
    if (pending !== null) candidates.push([pending.identity, pending.down]);
    const printable = candidates.filter(
      ([, down]) => down.frame.code === "" && down.key.length === 1,
    );
    const sameLetter = printable.filter(
      ([, down]) => down.key.toLowerCase() === event.key.toLowerCase(),
    );
    if (sameLetter.length !== 0) {
      return sameLetter.length === 1 ? sameLetter[0][0] : exact;
    }
    const changedShift = printable.filter(
      ([, down]) => down.shiftKey !== event.shiftKey,
    );
    return changedShift.length === 1 ? changedShift[0][0] : exact;
  };

  const flushPendingKey = (): void => {
    const key = pendingKey;
    setPendingKey(null);
    if (key === null) return;
    forwardKeyDown(key.identity, key.down);
    sendInput(key.char);
  };

  const prepareKeyDown = (
    event: KeyReleaseEvent,
    stamp: TypedStamp,
  ): Pick<PendingKey, "identity" | "down"> => {
    const code = screencastKeyCode(event);
    const identity = event.repeat
      ? heldKeyIdentity(code, event, false)
      : keyReleaseIdentity(code, event.key);
    const held = forwardedKeyDowns.get(identity);
    const hostIsMac =
      held === undefined ? options.readHostIsMac() : held.hostIsMac;
    const down: ForwardedKeyDown = {
      key: event.key,
      shiftKey: event.shiftKey,
      hostIsMac,
      frame: {
        kind: "keyboard",
        type: "rawKeyDown",
        ...stamp,
        code,
        ...screencastHistoryKey(event, isMac(), hostIsMac),
        autoRepeat: event.repeat,
      },
    };
    return { identity, down };
  };

  const onImeKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    // A new keystroke: the text of the one before it has come or never will.
    abandonedKey = null;
    if (activeDialog !== null) return;
    const key = event.key;
    if (composing || isInputMethodKey(event.nativeEvent, key)) return;
    if (activeArmEpoch === null) {
      // A bare modifier, or a Ctrl or Cmd chord, is the start of an app
      // shortcut rather than typing, and claims nothing. Any other key asks
      // for control (see `commitText`). A printable key is not cancelled, so
      // its text arrives as `input` and is held until the grant; a key that
      // types nothing, such as Enter, is held as itself.
      const altGraph = event.getModifierState("AltGraph");
      if (MODIFIER_KEYS.has(key)) return;
      if ((event.ctrlKey || event.metaKey) && !altGraph) return;
      armForGesture();
      if (key.length === 1) return;
      event.preventDefault();
      holdKey(event);
      return;
    }
    if (isScreencastPasteChord(event.nativeEvent)) {
      claimedLocalCodes.add(event.code);
      return;
    }
    // Its keyup is not forwarded either: only a forwarded keydown has one.
    if (textTargetLost) {
      event.preventDefault();
      return;
    }
    const stamp = typedStamp();
    if (!MODIFIER_KEYS.has(key)) engageControl();
    // A key still held from the keystroke before typed nothing that this
    // input saw; it is sent before the next one.
    flushPendingKey();
    const { identity, down } = prepareKeyDown(event, stamp);
    const { code } = down.frame;
    if (key.length !== 1 || event.ctrlKey || event.metaKey) {
      event.preventDefault();
      forwardKeyDown(identity, down);
      return;
    }
    // Not cancelled: whether it types or composes is told by what follows.
    setPendingKey({
      identity,
      down,
      stamp,
      char: {
        kind: "keyboard",
        type: "char",
        ...stamp,
        code,
        key,
        modifiers: inputModifiers(event),
        autoRepeat: event.repeat,
      },
    });
  };

  /**
   * Releases are owed, presses can be refused: a key the page was told is
   * down gets its up whatever came since - a page dialog (the host holds the
   * up behind it), a composition that began after it, or focus that left the
   * tab's input. `false` when the key was never forwarded.
   */
  const sendOwedKeyUp = (
    event: KeyReleaseEvent,
    source: "ime" | "ime-refused" | "outside",
  ): boolean => {
    if (activeArmEpoch === null) return holdKeyUp(event);
    const code = screencastKeyCode(event);
    const identity =
      source === "outside"
        ? keyReleaseIdentity(code, event.key)
        : heldKeyIdentity(code, event, source === "ime");
    if (source === "ime" && pendingKey?.identity === identity)
      flushPendingKey();
    const held = forwardedKeyDowns.get(identity);
    if (held === undefined) return false;
    forwardedKeyDowns.delete(identity);
    sendInput({
      kind: "keyboard",
      type: "keyUp",
      code,
      // Metadata can arrive mid-press. Keep that press's platform while still
      // reflecting modifiers released before this key.
      ...screencastHistoryKey(event, isMac(), held.hostIsMac),
      autoRepeat: event.repeat,
    });
    return true;
  };

  const onImeKeyUp = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    // A key's text comes before its keyup. One with no code is known by its
    // letter, whose case Shift may have changed since.
    const released = keyReleaseIdentity(screencastKeyCode(event), event.key);
    if (abandonedKey?.identity.toLowerCase() === released.toLowerCase()) {
      abandonedKey = null;
    }
    const claimed = claimedLocalCodes.delete(event.code);
    const pressesRefused =
      claimed ||
      activeDialog !== null ||
      event.nativeEvent.isComposing ||
      composing;
    if (
      sendOwedKeyUp(event, pressesRefused ? "ime-refused" : "ime") ||
      claimed
    ) {
      event.preventDefault();
    }
  };

  return {
    activeArmEpoch: () => activeArmEpoch,
    desiredArmEpoch: () => desiredArmEpoch,
    activeDialog: () => activeDialog,
    setVisible: (next) => {
      visible = next;
    },
    setFrameSize: (next) => {
      frameSize = next;
    },
    setActiveDialog: (dialog) => {
      // A page dialog refuses presses from here on: a key not yet forwarded
      // and a composition under way are dropped. A key already forwarded is
      // still owed its up, which the host holds until the dialog closes.
      if (dialog !== null) invalidateTextTarget("displaced");
      activeDialog = dialog;
    },
    notePresentedFrame: (frame) => {
      if (frame.run < retiredBefore) return false;
      presentedFrame = frame;
      return true;
    },
    retirePresentedFrame: retirePresentation,
    noteViewportEpoch: (epoch) => {
      viewportEpoch = epoch;
    },
    viewportEpoch: () => viewportEpoch,
    captureMode: () => captureMode,
    setCaptureMode: (mode) => {
      if (mode === captureMode) return;
      captureMode = mode;
      // The frame painted before the switch belongs to a cast that stopped or
      // has not restarted.
      retirePresentation();
      // A press made on the other plane is no longer aimed
      // (`pressStillAimed`), and still goes, naming the old plane's token: the
      // host refuses a JPEG frame once its cast stopped, and maps a video
      // epoch only while that epoch's layout holds. Either way it takes
      // control. For a held wheel see `mapReplayWheel`.
      pointerClickCount = null;
    },
    setInputTransport: (transport) => {
      pendingInputTransport = transport;
      // Demotion is immediate and safe (the fast frames were sent first, so
      // they arrive first); promotion waits for a drained mux.
      if (transport === null) inputTransport = null;
      else adoptPendingTransport();
    },
    noteFrameArrived: (sequence, metadata) => {
      sendFrame({ kind: "ack", hasBinaryPayload: false, sequence });
      if (receivedView === null || !sameFrameView(receivedView, metadata)) {
        receivedRun += 1;
      }
      receivedView = metadata;
      return receivedRun;
    },
    noteStreamOpened: (focused) => {
      streamOpen = true;
      armBuffer.startDeadline();
      if (focused) return newArmRequest("arm");
      if (desiredArmEpoch === null) return null;
      return newArmRequest(pendingArmIsPreArm ? "preArm" : "arm");
    },
    noteStreamLost: (redials) => {
      navUrl = null;
      navLoading = false;
      if (!streamOpen && redials) return;
      streamOpen = false;
      clearLocalArm(false);
    },
    noteArmed,
    notePreArmDenied: () => {
      preArmDenied = true;
    },
    noteInputAck: (armEpoch, lastSeq) => {
      if (armEpoch !== activeArmEpoch) return;
      if (unconsumedReliableSeq !== null && lastSeq >= unconsumedReliableSeq) {
        unconsumedReliableSeq = null;
      }
      if (lastMuxInputSeq === null || lastSeq < lastMuxInputSeq) return;
      lastMuxInputSeq = null;
      adoptPendingTransport();
    },
    disarm: () => {
      clearLocalArm(true);
    },
    clearLocalArm,
    detachLocalArm,
    requestNav,
    releaseForwardedPageKeys,
    respondToDialog: (generation, accept, promptText) => {
      const current = activeDialog;
      const armEpoch = activeArmEpoch;
      if (
        current === null ||
        current.generation !== generation ||
        armEpoch === null ||
        current.armEpoch !== armEpoch
      ) {
        return;
      }
      activeDialog = null;
      listeners.onDialogSettled();
      sendFrame({
        kind: "dialogResponse",
        hasBinaryPayload: false,
        armEpoch,
        generation,
        accept,
        promptText,
      });
      refs.imeInputRef.current?.focus();
    },
    handleTileKeyDown: (event) => {
      const tile = refs.tileRef.current;
      if (tile === null) return;
      // Editing conventions win over physical browser chords. The IME input
      // forwards the event to the page; an address field keeps its own undo.
      if (isTextHistoryShortcut(event, isMac())) return;
      if (isScreencastModChord(event, "l")) {
        event.preventDefault();
        event.stopPropagation();
        claimedLocalCodes.add(event.code);
        if (document.activeElement === refs.imeInputRef.current) {
          releaseForwardedPageKeys();
        }
        focusScreencastAddressBar(tile);
        return;
      }
      if (isScreencastModChord(event, "r")) {
        event.preventDefault();
        event.stopPropagation();
        claimedLocalCodes.add(event.code);
        requestNav({ kind: "reload" });
        return;
      }
      if (isScreencastModChord(event, "t")) {
        // Only when the hosting surface has an answer. A tile whose surface
        // does not open tabs (the canvas) leaves the chord to the page rather
        // than swallowing it into nothing - the same split
        // `agent-browser-tile.tsx` makes on the native side, where a null
        // handler falls through instead of claiming.
        const requestNewTab = readRequestNewTab();
        if (requestNewTab === null) return;
        event.preventDefault();
        event.stopPropagation();
        claimedLocalCodes.add(event.code);
        // Focus is about to leave for the surface's own chooser, exactly as it
        // does for the address bar above - so the page has to be told about
        // the keys it still believes are down, or the modifier this chord was
        // typed with stays stuck there.
        if (document.activeElement === refs.imeInputRef.current) {
          releaseForwardedPageKeys();
        }
        requestNewTab();
        return;
      }
      if (isScreencastModChord(event, "w")) {
        const requestCloseTab = readRequestCloseTab();
        if (requestCloseTab === null) return;
        event.preventDefault();
        event.stopPropagation();
        claimedLocalCodes.add(event.code);
        // Worth doing even though this tile is about to unmount, because the
        // TAB may not be. The surface that owns this close is tombstone-first:
        // it retires the row now and lets the host's `closeTab` settle later,
        // so a device that cannot be reached keeps a live tab whose page still
        // believes the modifier this chord was typed with is held. Releasing
        // costs one frame on a transport that is usually about to close, and
        // saves the one case where nothing else ever will.
        //
        // Before the callback, not after: the close retires the row
        // synchronously, and the frames have to go out while this stream is
        // still up.
        if (document.activeElement === refs.imeInputRef.current) {
          releaseForwardedPageKeys();
        }
        requestCloseTab();
      }
    },
    handleTileKeyUp: (event) => {
      if (!claimedLocalCodes.delete(event.code)) return;
      event.preventDefault();
      event.stopPropagation();
      // A paste chord can be claimed on the autorepeat of a key the page was
      // already told is down; that key's up is still the page's.
      sendOwedKeyUp(event, "outside");
    },
    handleDocumentKeyUp: (event) => {
      // The tab's own input forwards its key-ups itself.
      if (event.target === refs.imeInputRef.current) return;
      sendOwedKeyUp(event, "outside");
    },
    handleBeforeInput: (event) => {
      // The held key is about to become composed text, which reaches the page
      // when the composition ends.
      if (
        event.target === refs.imeInputRef.current &&
        event.inputType === "insertCompositionText"
      ) {
        setPendingKey(null);
      }
    },
    noteNavState: (url, loading) => {
      // A redirect or navigation takes the target away from held keys and
      // composition alike. A repeated report does not, and a stream's first
      // one is no navigation: its URL says where the page already was.
      const navigated = navUrl !== null && url !== navUrl;
      // Input made while a page loads is not for the page that will be there
      // (`holdKey`, `holdWheel`), so neither is what is held when a load is
      // heard of, whether it began since or was under way at the first report.
      const foundLoading = loading && !navLoading;
      if (navigated || foundLoading) {
        invalidateTextTarget("navigated");
        carryHeldInputAcrossNavigation();
      }
      navUrl = url;
      navLoading = loading;
    },
    abandonKeystrokes,
    abandonPointers,
    handleWheel: (event, surface) => {
      // A tile without control that is not showing asks for nothing.
      if (activeArmEpoch === null && !visible) return;
      event.preventDefault();
      const travel: WheelTravel = {
        pointer: event,
        deltaX: wheelDeltaToPixels(
          event.deltaX,
          event.deltaMode,
          surface.clientWidth,
          WHEEL_LINE_HEIGHT_PX,
        ),
        deltaY: wheelDeltaToPixels(
          event.deltaY,
          event.deltaMode,
          surface.clientHeight,
          WHEEL_LINE_HEIGHT_PX,
        ),
      };
      if (activeArmEpoch === null) {
        holdWheel(travel);
        return;
      }
      // Scrolling the tab takes control of it, as a press does.
      engageControl();
      const frame = liveWheelFrame(travel, false);
      if (frame === null) return;
      wheelInput.schedule(frame);
    },
    overlayHandlers: {
      onFocus: (event) => {
        if (isWindowFocusRestore(event.target)) return;
        refs.imeInputRef.current?.focus();
      },
      onPointerEnter: preArm,
      // A speculative claim the pointer merely raised is released the moment
      // it leaves; a deliberate gesture arm is not, so control survives the
      // pointer wandering off the tile.
      onPointerLeave: () => {
        if (!gestureArmed) detachLocalArm();
      },
      // A finger is translated before it reaches the pointer path: forwarded
      // verbatim it becomes a mouse drag, which on the remote page selects
      // text rather than scrolling. Every other pointer type - mouse, pen,
      // and the synthetic pointers a test drives - takes the branch below
      // unchanged.
      onPointerDown: (event) => {
        if (event.pointerType === "touch") {
          onTouchPointerDown(event);
          return;
        }
        onPointerDown(event);
      },
      onPointerMove: (event) => {
        if (event.pointerType === "touch") {
          onTouchPointerMove(event);
          return;
        }
        onPointerMove(event);
      },
      onPointerUp: (event) => {
        if (event.pointerType === "touch") {
          onTouchPointerUp(event);
          return;
        }
        onPointerUp(event);
      },
      onPointerCancel: (event) => {
        if (event.pointerType === "touch") {
          onTouchPointerCancel(event);
          return;
        }
        onPointerCancel(event);
      },
      onContextMenu: (event) => {
        if (activeArmEpoch === null) return;
        event.preventDefault();
      },
    },
    imeHandlers: {
      onFocus: (event) => {
        // The window handing focus back after an unlock or app switch is not
        // the person reaching for the tab again.
        if (isWindowFocusRestore(event.target)) return;
        armForGesture();
      },
      onBlur: () => {
        setPendingKey(null);
        // The document can still identify physical keys by code after focus
        // leaves. An empty code cannot identify a glyph changed by Shift
        // outside the IME, so release it from the frame we actually sent.
        releaseForwardedKeys(true);
      },
      onKeyDown: onImeKeyDown,
      onKeyUp: onImeKeyUp,
      onPaste: (event) => {
        setPendingKey(null);
        if (!visible) return;
        const text = event.clipboardData.getData("text/plain");
        event.preventDefault();
        if (text === "" || activeDialog !== null) return;
        // Typed text's path: sent when armed, otherwise it asks for control
        // and is held for the grant.
        commitText(text, typedStamp());
      },
      onCompositionStart: () => {
        // The key that started it is part of the composition, not a key.
        setPendingKey(null);
        composing = true;
        compositionCommitted = null;
        compositionVoidedBy = null;
        if (activeDialog !== null) compositionVoidedBy = "displaced";
        else if (activeArmEpoch === null && navLoading) {
          // An unarmed composition can outlive an ambiguous same-URL load.
          compositionVoidedBy = "navigated";
        }
        listeners.onComposingChange(true);
        // Composing is typing into the tab: ask for control now, so the grant
        // is usually back before the text is committed.
        if (activeArmEpoch === null) armForGesture();
        else if (compositionVoidedBy === null && !textTargetLost) {
          engageControl();
        }
      },
      onCompositionEnd: (event) => {
        // `composing` is cleared by a lost or refused arm, which cannot end
        // the keyboard's own composition. Its eventual end, however the
        // keyboard finalizes it, belongs to the control that is gone, and
        // must neither be typed nor ask the new owner for control.
        const ownComposition = composing;
        composing = false;
        listeners.onComposingChange(false);
        event.currentTarget.value = "";
        if (!ownComposition) return;
        const added = addedToComposition(event.data);
        if (added === "") return;
        if (compositionVoidedBy === null) commitText(added, typedStamp());
        else if (compositionVoidedBy === "navigated") claimControl();
      },
      onInput: (event) => {
        if (composing) return;
        event.currentTarget.value = "";
        // Its keys go nowhere while a page dialog is open, so neither does
        // what they type.
        if (activeDialog !== null) return;
        const native = event.nativeEvent;
        if (!(native instanceof InputEvent)) return;
        if (native.inputType === "insertCompositionText") {
          setPendingKey(null);
          return;
        }
        // A replacement (`insertReplacementText`) names text this input no
        // longer holds, since it empties after every commit, so there is
        // nothing on the page it could be said to replace.
        if (native.inputType !== "insertText") return;
        // The held key's own text: it typed, so it goes to the page as that
        // key, not as text. Other text is what was committed instead, and is
        // sent as it is.
        if (pendingKey?.down.key === native.data) {
          flushPendingKey();
          return;
        }
        const stamp =
          abandonedKey?.down.key === native.data
            ? abandonedKey.stamp
            : typedStamp();
        setPendingKey(null);
        // A soft keyboard commits some text outside any composition: a space
        // or punctuation after a word, an emoji. Its keydown is `keyCode` 229
        // or `Unidentified`, so no key is held for it.
        if (native.data === null || native.data === "") return;
        commitText(native.data, stamp);
      },
    },
  };
}

interface RafCoalescer {
  readonly schedule: (frame: ScreencastPointerInput) => void;
  /** Emits whatever is pending right now (a discrete frame needs it ordered ahead). */
  readonly flush: () => void;
  /** Takes pending input before a caller chooses how to send it. */
  readonly take: () => ScreencastPointerInput | null;
  /** Drops whatever is pending without emitting it (teardown, pointer cancel). */
  readonly cancel: () => void;
}

/** The release of a key the page was told is down, when its own never comes. */
function releaseOf(down: ScreencastKeyboardInput): ScreencastKeyboardInput {
  return {
    kind: "keyboard",
    type: "keyUp",
    code: down.code,
    key: down.key,
    modifiers: down.modifiers,
    autoRepeat: false,
  };
}

/**
 * A key whose text, if any, an input method or a dead key delivers later, as
 * `input` or at the composition's end, so it is neither sent nor cancelled.
 * `keyCode` 229 is a key an input method is processing: desktop IMEs in every
 * engine, and Gboard for most keys. A dead key starts a composition with the
 * key after it.
 */
function isInputMethodKey(event: KeyboardEvent, key: string): boolean {
  return (
    event.isComposing ||
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- an IME-processed key reports isComposing false in Chrome, Firefox and Safari; only keyCode 229 marks it, and there is no non-deprecated spelling
    event.keyCode === 229 ||
    key === "Dead"
  );
}

/**
 * At most one emission per animation frame, with `merge` deciding what several
 * ticks inside one frame add up to: the latest position for moves, the summed
 * deltas for wheels.
 */
function rafCoalescer(
  merge: (
    pending: ScreencastPointerInput,
    next: ScreencastPointerInput,
  ) => ScreencastPointerInput,
  emit: (frame: ScreencastPointerInput) => void,
): RafCoalescer {
  let pending: ScreencastPointerInput | null = null;
  let raf: number | null = null;

  const cancelRaf = (): void => {
    if (raf === null) return;
    window.cancelAnimationFrame(raf);
    raf = null;
  };
  const take = (): ScreencastPointerInput | null => {
    const frame = pending;
    pending = null;
    cancelRaf();
    return frame;
  };

  const flush = (): void => {
    const frame = take();
    if (frame !== null) emit(frame);
  };

  return {
    schedule: (frame) => {
      pending = pending === null ? frame : merge(pending, frame);
      if (raf !== null) return;
      raf = window.requestAnimationFrame(() => {
        raf = null;
        flush();
      });
    },
    flush,
    take,
    cancel: () => {
      pending = null;
      cancelRaf();
    },
  };
}

/**
 * Which channel a frame belongs on, or `null` for the mux. Moves and wheels
 * are droppable, so they take the unordered lossy channel; everything a page
 * would mis-handle out of order or missing takes the reliable one. Nav frames
 * ride `sendInput` too and are control - they stay on the mux.
 */
function inputTransportLabel(
  frame: ScreencastInputFrame,
): BrowserInputChannelLabel | null {
  // The host reads the channels in the 2.1 shape, which has no stamp. Input
  // typed on a JPEG keeps its stamp, so it goes on the mux even when the
  // plane has turned to video since.
  if (frame.kind === "keyboard" || frame.kind === "insertText") {
    return frame.castSequence === undefined ? "input-reliable" : null;
  }
  if (frame.kind !== "pointer") return null;
  return frame.type === "move" || frame.type === "wheel"
    ? "input-lossy"
    : "input-reliable";
}

function focusScreencastAddressBar(tile: HTMLElement): void {
  const input = tile.querySelector('input[aria-label="Browser address"]');
  if (!(input instanceof HTMLInputElement)) return;
  input.focus();
  input.select();
}
