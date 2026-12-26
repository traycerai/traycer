import type { FrozenTouch } from "./displayed-picture";
import type {
  ClipboardEvent as ReactClipboardEvent,
  CompositionEvent as ReactCompositionEvent,
  FocusEvent as ReactFocusEvent,
  InputEvent as ReactInputEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  SyntheticEvent as ReactSyntheticEvent,
  RefObject,
} from "react";
import {
  BROWSER_CLIPBOARD_TEXT_MAX_LENGTH,
  type BrowserScreencastCaptureMode,
  type BrowserScreencastClientFrame,
  type BrowserScreencastMetadata,
  type BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import { BROWSER_TEXT_INPUT_TYPES } from "@traycer/protocol/host/browser/cdp-dispatch";
import type { BrowserFieldHints } from "@traycer/protocol/host/browser/field-reader";
import {
  BROWSER_COMPOSITION_TEXT_LIMIT,
  type BrowserCompositionOperation,
} from "@traycer/protocol/host/browser/composition";
import { appLogger } from "@/lib/logger";
import { isWindowFocusRestore } from "@/lib/browser-view/tiles/window-focus-restore";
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
  POINTER_CLICK_SLOP_PX,
  pointerButton,
  type PointerClickCount,
  type PointerLike,
  type ScreencastCompositionInput,
  type MappedPointerFrame,
  type ScreencastFrameSize,
  type ScreencastInputFrame,
  type ScreencastKeyboardInput,
  type ScreencastNavInput,
  type ScreencastPointerInput,
  type ScreencastTouchGestureInput,
  normalizedPointerPosition,
} from "@/lib/browser-view/sessions/screencast-input-encoding";
import {
  readClipboardText,
  writeClipboardTextWhenReady,
} from "@/lib/native-clipboard";
import type { BrowserInputChannelLabel } from "@/lib/browser-view/tiles/webrtc-media-registry";
import { wheelDeltaToPixels } from "@/lib/wheel-delta-to-pixels";
import { isTextHistoryShortcut } from "@traycer-clients/shared/keybindings/text-history-shortcut";
import { isMac } from "@/lib/keybindings/platform";
import { endNativeComposition } from "@/lib/native-composition";
import { getMobileAppPlatform, isMobileApp } from "@/lib/mobile-app";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { toast } from "sonner";
import {
  applyTextFieldEdit,
  insertedAtCaret,
  singleLineValue,
  TextFieldMirror,
  type FieldCarry,
  type FieldReconciliation,
  type TextFieldOperation,
  type TextFieldRead,
  type TextFieldValue,
} from "@/lib/browser-view/sessions/text-field-mirror";

type ScreencastTextControl = HTMLTextAreaElement;

function focusedLocalElement(document: Document): Element | null {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement)
    element = element.shadowRoot.activeElement;
  return element;
}

function takesLocalTextInput(element: HTMLElement): boolean {
  if (element instanceof HTMLInputElement)
    return (
      !element.readOnly &&
      !element.matches(":disabled") &&
      BROWSER_TEXT_INPUT_TYPES.includes(element.type)
    );
  if (element instanceof HTMLTextAreaElement)
    return !element.readOnly && !element.matches(":disabled");
  return element.isContentEditable;
}

/**
 * Whether a sample's focus is in a field the page itself can see. A frame of
 * another site, a canvas and a custom element name their tag instead.
 */
function namesPageField(field: BrowserFieldHints): boolean {
  return (
    field.inputType === "textarea" ||
    field.inputType === "contenteditable" ||
    BROWSER_TEXT_INPUT_TYPES.includes(field.inputType)
  );
}

const WHEEL_LINE_HEIGHT_PX = 16;

/**
 * How long after a tap that the host could not answer the page's own report
 * of a focused field still opens the keyboard for it.
 */
const UNANSWERED_TAP_LIMIT_MS = 10_000;

/** A page that answers a tap later than this was busy when it was tapped. */
const BUSY_ANSWER_MS = 800;

/**
 * The same after a busy page answered that no field has focus. It can answer
 * before it has handled the tap's click: its report of the field then follows
 * at once.
 */
const EARLY_ANSWER_LIMIT_MS = 100;

/** How long the notice of lost typing can be read, whatever comes meanwhile. */
const FIELD_NOTICE_MS = 2_000;

const MOUSE_BUTTON_BITS = {
  left: 1,
  right: 2,
  middle: 4,
  back: 8,
  forward: 16,
} as const;

/**
 * Finger travel that commits a touch press to a scroll instead of a tap. Wider
 * than the arm buffer's click slop, which measures a mouse holding still: a
 * finger never does, so a threshold tight enough for a cursor would turn every
 * tap into a one-pixel scroll.
 */
const TOUCH_SCROLL_SLOP_PX = 8;
/** How far beside the text it marked a held finger may have landed. */
const HELD_TEXT_ROOM_PX = 8;
/**
 * No page makes a long press this soon after the landing (it takes 500 ms). A
 * menu that is up by then is an earlier finger's and came late.
 */
const HELD_TEXT_REST_MS = 400;
/** Chromium caps CDP touch point ids at MAX_POINTER_ID = 31 (0..31). */
const NATIVE_TOUCH_ID_SLOTS = 32;
/** Reserve most of the host's 32-move run for the delivered events. */
const EXTRA_MOVES_PER_CONTACT = 8;
/** Repeated access changes can outpace delivery of a single move. */
const MAX_PENDING_TOUCH_HOLDS = 8;
/** Android's own smallest pinch distance, 12 mm. */
const ANDROID_PINCH_MIN_SPAN_PX = 75.6;
/**
 * On iOS Safari follows the fingers to any distance; 44 pt is about as near as
 * two fingertips get.
 */
const IOS_PINCH_MIN_SPAN_PX = 44;

interface TouchHold {
  from: number;
  until: number | null;
}

function sameTouchMapping(
  a: MappedPointerFrame,
  b: MappedPointerFrame,
): boolean {
  return (
    a.frame.castSequence === b.frame.castSequence &&
    a.frame.viewportEpoch === b.frame.viewportEpoch &&
    a.logical.width === b.logical.width &&
    a.logical.height === b.logical.height &&
    a.painted.left === b.painted.left &&
    a.painted.top === b.painted.top &&
    a.painted.width === b.painted.width &&
    a.painted.height === b.painted.height
  );
}

/** The delivered event owns the endpoint, even when history includes it. */
function* touchHistory(
  event: ReactPointerEvent<HTMLButtonElement>,
  after: number | undefined,
): Iterable<PointerEvent> {
  if (
    after === undefined ||
    typeof event.nativeEvent.getCoalescedEvents !== "function"
  )
    return;
  let last = after;
  for (const point of event.nativeEvent.getCoalescedEvents()) {
    if (
      point.pointerId !== event.pointerId ||
      point.pointerType !== "touch" ||
      !(point.timeStamp > last && point.timeStamp < event.timeStamp) ||
      !Number.isFinite(point.clientX) ||
      !Number.isFinite(point.clientY)
    )
      continue;
    last = point.timeStamp;
    yield point;
  }
}

/**
 * A lifted swipe keeps moving the page as a phone's own scroller does. Its
 * speed decays at UIScrollView's normal deceleration rate, 0.998 per ms.
 */
const FLING_DECAY_MS = -1 / Math.log(0.998);
/** It ends once it would move the page less than a pixel per 60 Hz frame. */
const FLING_FRAME_MS = 1000 / 60;
/** At most one send per 60 Hz frame, with room for frame jitter. */
const FLING_MIN_GAP_MS = 14;
/**
 * A lift slower than this, in CSS px per ms, ends a drag rather than a flick:
 * a slow drag that places the page leaves it there.
 */
const FLING_LAUNCH_PX_PER_MS = 0.3;
/**
 * A finger that rested this long keeps none of its speed: its next sample,
 * a pixel of jitter included, starts from rest, and a lift where it rested
 * keeps no momentum.
 */
const FLING_STALE_MS = 50;
/** How far back a finger's velocity looks, as a time constant. */
const TOUCH_VELOCITY_SMOOTHING_MS = 30;
/**
 * Samples closer together than this are folded into the next one: over so
 * short a step, a pixel of jitter would read as a fling.
 */
const TOUCH_SAMPLE_MIN_MS = 4;

/** Text held while control is requested; a grant that never comes drops it. */
const PENDING_TEXT_LIMIT = 4096;

// A soft keyboard may not emit a deletion for an empty control.
const KEY_INPUT_SENTINEL = "\u200b";

/** How much of an unsent draft the field status shows, before the caret. */
const DRAFT_PREVIEW_UNITS = 48;

const FIELD_CHANGED_PASTE = "The field changed, so nothing was pasted.";

/** Field types whose keyboard never corrects or capitalizes unless the page asks. */
const PLAIN_INPUT_TYPES: ReadonlySet<string> = new Set([
  "email",
  "url",
  "password",
  "number",
]);

/** What a phone keyboard starts its input with; `null` leaves its default. */
interface KeyboardHints {
  readonly autocapitalize: string | null;
  readonly autocorrect: boolean | null;
  readonly spellcheck: boolean | null;
}

/** Keys relayed with no field to follow are neither capitalized nor corrected. */
const KEY_INPUT_HINTS: KeyboardHints = {
  autocapitalize: "none",
  autocorrect: false,
  spellcheck: false,
};

/**
 * A sample naming no field has no hints of its own: a keyboard raised before
 * the field's sample or answer lands starts as the key relay does, never with
 * the platform's capitals.
 */
const NO_FIELD_HINTS: BrowserFieldHints = {
  inputType: "",
  inputMode: null,
  enterKeyHint: null,
  ...KEY_INPUT_HINTS,
};

const keyboardHintsOf = (input: ScreencastTextControl): string =>
  JSON.stringify(
    ["autocapitalize", "autocorrect", "spellcheck"].map((name) =>
      input.getAttribute(name),
    ),
  );

/**
 * Writes the hints a phone keyboard starts its input with. Answers whether
 * they changed under a keyboard already typing into `input`.
 */
function writeKeyboardHints(
  input: ScreencastTextControl,
  hints: KeyboardHints,
): boolean {
  const before = keyboardHintsOf(input);
  if (hints.autocapitalize === null) input.removeAttribute("autocapitalize");
  else input.setAttribute("autocapitalize", hints.autocapitalize);
  if (hints.autocorrect === null) input.removeAttribute("autocorrect");
  else input.setAttribute("autocorrect", hints.autocorrect ? "on" : "off");
  if (hints.spellcheck === null) input.removeAttribute("spellcheck");
  else input.spellcheck = hints.spellcheck;
  return (
    input.ownerDocument.activeElement === input &&
    keyboardHintsOf(input) !== before
  );
}

/**
 * The input modes the browser knows, in any case. Any other value, or none,
 * is the default mode.
 */
const INPUT_MODES: ReadonlySet<string> = new Set([
  "none",
  "text",
  "decimal",
  "numeric",
  "tel",
  "search",
  "email",
  "url",
]);

/** Whether `inputmode` reads as plain text: the default mode or "text". */
function isPlainTextMode(mode: string | null): boolean {
  const parsed = mode?.toLowerCase() ?? "";
  return parsed === "text" || !INPUT_MODES.has(parsed);
}

/**
 * Android reads the hints only when its keyboard input starts, and starts it
 * again in place, keyboard up, when the input mode changes. Plain text has
 * two modes it takes alike, the default and "text": writing the other one
 * restarts the input with the hints as they are now. A proxy in any other
 * mode is left as it is, and keeps the hints it started with.
 */
function restartKeyboardInput(input: ScreencastTextControl): void {
  const mode = input.getAttribute("inputmode");
  if (!isPlainTextMode(mode)) return;
  if (mode?.toLowerCase() === "text") input.removeAttribute("inputmode");
  else input.setAttribute("inputmode", "text");
}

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

/** Keys that change a field's text without typing a character. */
const EDITING_KEYS: ReadonlySet<string> = new Set([
  "Backspace",
  "Delete",
  "Enter",
]);

function keyChangesText(key: string): boolean {
  return key.length === 1 || EDITING_KEYS.has(key);
}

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

// A code-less repeat or release can report a different glyph after Shift
// changes. Keep the matched press identity local, outside the wire frame.
interface ResolvedKey {
  readonly kind: "key";
  readonly identity: string;
  readonly frame: ScreencastKeyboardInput;
}

/** A native touch frame, with the gesture it belongs to. */
interface NativeTouchInput {
  readonly kind: "touch";
  readonly contact: NativeContact;
  readonly frame: ScreencastPointerInput;
  /**
   * The other finger's move of the same browser event. It leaves right behind
   * `frame` or not at all, so `frame` never says a move follows that does not.
   */
  readonly partner: ScreencastPointerInput | null;
}

type ControllerInput =
  | ResolvedKey
  | NativeTouchInput
  | Exclude<ScreencastInputFrame, ScreencastKeyboardInput>;

function wireFrame(input: ControllerInput): ScreencastInputFrame {
  return input.kind === "key" || input.kind === "touch" ? input.frame : input;
}

export type ScreencastDialog = Extract<
  BrowserScreencastServerFrame,
  { readonly kind: "dialogOpened" }
> & { readonly armEpoch: number };

type TouchGestureFrame = Extract<
  BrowserScreencastServerFrame,
  {
    readonly kind:
      | "touchContextMenu"
      | "touchSelection"
      | "touchDrag"
      | "clipboardText";
  }
>;

/** What a touch frame names besides its content: the view it was measured in. */
type TouchFrameEnvelope =
  | "kind"
  | "hasBinaryPayload"
  | "viewportEpoch"
  | "documentRevision";

/**
 * A long press's menu (2.8): what was pressed, its `href`, `linkText` or
 * `src`, and its box. Every rect and point of the touch state is viewport
 * DIP, the space `frameSize` spans, measured in the view the tile shows.
 */
export type ScreencastTouchMenu = NonNullable<
  Extract<TouchGestureFrame, { readonly kind: "touchContextMenu" }>["menu"]
>;

/** The page's selection as its handles are drawn: each end's caret box. */
export type ScreencastTouchSelection = NonNullable<
  Extract<TouchGestureFrame, { readonly kind: "touchSelection" }>["selection"]
>;

/** A link or image being dragged, and the finger (`x`, `y`) under it. */
export type ScreencastTouchDrag = Omit<
  Extract<TouchGestureFrame, { readonly kind: "touchDrag" }>,
  TouchFrameEnvelope | "phase"
>;

export type ScreencastTouchMenuAction = Extract<
  ScreencastTouchGestureInput,
  { readonly kind: "touchMenuAction" }
>["action"];

export type ScreencastSelectionHandle = Extract<
  ScreencastTouchGestureInput,
  { readonly kind: "touchSelectionHandle" }
>["which"];

/** What the tile draws over the page for a phone's long press. */
export interface ScreencastTouchGestures {
  /** Open until a choice, a dismissal, the next touch, or the drag it turns into. */
  readonly menu: ScreencastTouchMenu | null;
  /** Shown until the page clears it or the next touch. */
  readonly selection: ScreencastTouchSelection | null;
  readonly drag: ScreencastTouchDrag | null;
  /** The finger that was held on the text now drags the selection's end. */
  readonly heldText: boolean;
  /**
   * How many page `touchStart`s the tile has made, whether or not the page
   * got them (held for the arm, refused by the host, a second finger). A menu
   * or selection that appears carries the press that made it, so its haptic
   * tick plays once per press however often the host resends it. Only ever
   * grows, from 0.
   */
  readonly gesture: number;
}

export const NO_TOUCH_GESTURES: ScreencastTouchGestures = {
  menu: null,
  selection: null,
  drag: null,
  heldText: false,
  gesture: 0,
};

/** A client point: a finger on the tile's own touch UI. */
export interface ScreencastClientPoint {
  readonly clientX: number;
  readonly clientY: number;
}

export interface ScreencastSessionRefs {
  readonly tileRef: RefObject<HTMLDivElement | null>;
  readonly viewportRef: RefObject<HTMLDivElement | null>;
  readonly overlayButtonRef: RefObject<HTMLButtonElement | null>;
  readonly imageRef: RefObject<HTMLImageElement | null>;
  /** The video plane's paint surface; null on a tile that never negotiated. */
  readonly videoRef: RefObject<HTMLVideoElement | null>;
  readonly imeInputRef: RefObject<ScreencastTextControl | null>;
  /** Set by the tile's frame, which owns the box a phone keyboard covers. */
  readonly keyboardPanRef: RefObject<KeyboardBandPan | null>;
}

/**
 * Pans the tile's box by `deltaY` over the band a phone keyboard covers
 * (positive shows more of what is below) and answers the part it could not
 * take, which the page scrolls instead.
 */
export type KeyboardBandPan = (deltaY: number) => number;

export interface ScreencastOverlayHandlers {
  readonly onFocus: (event: ReactFocusEvent<HTMLButtonElement>) => void;
  readonly onMouseDown: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  /** Hover pre-arms, so the click that follows costs no arm round trip. */
  readonly onPointerEnter: (
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => void;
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
  readonly onLostPointerCapture: (
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => void;
  readonly onContextMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}

export interface ScreencastImeHandlers {
  readonly onFocus: (event: ReactFocusEvent<ScreencastTextControl>) => void;
  readonly onBlur: (event: ReactFocusEvent<ScreencastTextControl>) => void;
  readonly onKeyDown: (
    event: ReactKeyboardEvent<ScreencastTextControl>,
  ) => void;
  readonly onKeyUp: (event: ReactKeyboardEvent<ScreencastTextControl>) => void;
  readonly onPaste: (event: ReactClipboardEvent<ScreencastTextControl>) => void;
  readonly onCompositionStart: (
    event: ReactCompositionEvent<ScreencastTextControl>,
  ) => void;
  readonly onCompositionEnd: (
    event: ReactCompositionEvent<ScreencastTextControl>,
  ) => void;
  readonly onInput: (event: ReactInputEvent<ScreencastTextControl>) => void;
  readonly onSelect: (
    event: ReactSyntheticEvent<ScreencastTextControl>,
  ) => void;
}

export type ScreencastInputAccess = "all" | "navigation" | "none";

/**
 * The moments the controller has to tell React about. Everything else it
 * owns outright - the epochs, the queues, the pointer bookkeeping - is state no
 * render ever reads, which is why it does not live in the hook.
 */
export interface ScreencastControllerListeners {
  /** `editConflict`: typing that could not reach the page, told once. */
  readonly onTextFieldChange: (
    field: Pick<TextField, "rect" | "caret" | "mode" | "targetToken"> | null,
    editConflict: boolean,
  ) => void;
  readonly onFieldInputChange: (state: ScreencastFieldInput) => void;
  /** A hover grant can send input, but only a gesture publishes control. */
  readonly onGrant: (
    grant: number | "preArm",
    transport: "peer" | "mux",
  ) => void;
  /** Local arm torn down: React must drop armed / dialog / composing state. */
  readonly onLocalArmCleared: () => void;
  readonly onComposingChange: (composing: boolean) => void;
  readonly onDialogSettled: () => void;
  readonly onTouchGesturesChange: (state: ScreencastTouchGestures) => void;
}

/** What the tab's keyboard input offers the person right now. */
export interface ScreencastFieldInput {
  /**
   * Typing the stream could not carry yet, as the field's text before the
   * caret: empty when there is none to show (a deletion), `null` when
   * everything typed has been sent.
   */
  readonly draft: string | null;
  /** Whether Paste would reach the focused field now. */
  readonly canPaste: boolean;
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
  readonly setInputEnabled: (enabled: boolean) => void;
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
  /** The focused stream's plain claim has actually left on the ordered mux. */
  readonly noteOpeningArmSent: (
    epoch: number,
    stillOpen: () => boolean,
  ) => void;
  /**
   * The stream is not open and its host holds nothing of it: lost, replaced,
   * or a dial that failed. Input waiting for a stream that never opened is
   * kept for the one that does, while another will be tried (`redials`);
   * A focused touch field and its pending edits survive a redial.
   */
  readonly noteStreamLost: (redials: boolean) => void;
  /** A deliberate subscription replacement must not resume field ownership. */
  readonly noteStreamDetached: () => void;
  /** A cold opening can take early typing, but has no surface for a finger. */
  readonly setOpening: (opening: boolean) => void;
  readonly setVideoGeometryBlocked: (blocked: boolean) => void;
  readonly setInputAccess: (access: ScreencastInputAccess) => void;
  readonly noteCompositionCapability: (frame: CompositionCapability) => void;
  readonly noteTextFocus: (frame: TextFocus) => void;
  readonly noteTextFocusReady: (supported: boolean) => void;
  readonly noteNativeInputSupport: (supported: boolean) => void;
  readonly noteTextFieldReady: (supported: boolean) => void;
  readonly noteTextField: (frame: TextField) => void;
  /** Pastes the text read next into the field focused now, or says it changed. */
  readonly preparePaste: () => (text: string) => void;
  readonly hasTextFocusSupport: () => boolean;
  readonly noteLocalFocusChange: () => void;
  readonly noteCompositionEnded: (frame: CompositionEnded) => void;
  readonly noteArmed: (armEpoch: number) => void;
  /**
   * The host revoked the arm this tile holds or waits for, granted or not,
   * whatever the cause. Everything held for that claim is dropped, and typing
   * that held text is told once. Nothing asks for another claim: the next
   * thing the person does starts one.
   */
  readonly noteArmDisplaced: () => void;
  /**
   * The host refused a pre-arm (another viewer is driving). Latches hover
   * pre-arm off for the rest of this transport's life so a pointer crossing a
   * contested tile cannot storm the mux; an explicit click still arms, which
   * steals, exactly as it did before pre-arm existed.
   */
  readonly notePreArmDenied: () => void;
  readonly noteTypingRefused: (armEpoch: number, seq: number) => void;
  /**
   * How far the host has consumed this epoch's input sequence. Once it covers
   * the last frame this client put on the mux, a pending DataChannel transport
   * is promoted immediately - the mux cannot reorder against it any more.
   */
  readonly noteInputAck: (armEpoch: number, lastSeq: number) => void;
  /**
   * Fit must not overtake page input on the separate sessions stream.
   * Wait for the gesture to finish and the host to acknowledge its last
   * input frame. Losing the arm releases the wait.
   */
  readonly afterPressReachesHost: (run: () => void) => void;
  /** Only a single-finger mouse or wheel translation needs cancelling. */
  readonly cancelTouchForPinch: (pointerId: number) => boolean;
  readonly clearLocalArm: (notifyHost: boolean) => void;
  /** For a tile that is gone: a lift that never came would keep it alive. */
  readonly stopHearingLifts: () => void;
  /** The host ended this viewer: it answers nothing more. */
  readonly noteViewerEnded: () => void;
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
  /** Answers whether the report ends a navigation. */
  readonly noteNavState: (url: string, loading: boolean) => boolean;
  readonly abandonKeystrokes: () => void;
  readonly abandonPointers: () => void;
  readonly handleWheel: (event: WheelEvent, surface: HTMLElement) => void;
  /**
   * The native `touchmove`, which closes a browser event's `pointermove`s:
   * two fingers' moves, kept until now, leave together.
   */
  readonly handleTouchMove: () => void;
  readonly noteTouchGestureFrame: (frame: TouchGestureFrame) => void;
  /**
   * A finger took a selection handle: `start` at its press, from which the
   * host keeps the finger's offset from the caret and the selection's fixed
   * end. While one finger holds a handle, another's begin is ignored.
   */
  readonly beginTouchSelectionHandle: (
    which: ScreencastSelectionHandle,
    pointerId: number,
    point: ScreencastClientPoint,
  ) => void;
  /**
   * The holding finger's move, at most one `touchSelectionHandle` per
   * animation frame, the latest. Any other pointer's is ignored.
   */
  readonly moveTouchSelectionHandle: (
    pointerId: number,
    point: ScreencastClientPoint,
  ) => void;
  /**
   * The holding finger let go: one `end`, at its last move, as a lift gives
   * no sample. The controller ends it itself on that finger's window
   * `pointerup` or `pointercancel`, so this is a no-op after either.
   */
  readonly endTouchSelectionHandle: (pointerId: number) => void;
  /**
   * A press on the menu or the selection bar. Call it from the press's own
   * handler: a copy starts its clipboard write, and a paste its clipboard
   * read, under the press's user activation.
   */
  readonly chooseTouchMenuAction: (action: ScreencastTouchMenuAction) => void;
  /** The menu closed with no action: a press outside it, Back, or an `Open`. */
  readonly dismissTouchMenu: () => void;
  /**
   * Back with a selection up: it goes at once here, and the page collapses
   * it (`clearSelection`). Selections the host made before the clear are
   * dropped until its answer, the `touchSelection: null` for each clear.
   */
  readonly dismissTouchSelection: () => void;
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

/** Whether held wheels name the same point on the same frame, or both lack aim. */
function sameAim(
  a: ScreencastPointerInput | null,
  b: ScreencastPointerInput | null,
): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.castSequence === b.castSequence &&
    a.viewportEpoch === b.viewportEpoch &&
    a.normalizedX === b.normalizedX &&
    a.normalizedY === b.normalizedY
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

/**
 * How many field operations may be unanswered while a letter still leaves.
 * Older hosts hold 32 pending steps for a viewer, and a letter takes four: its
 * down, its character, its read and its release.
 */
const MAX_UNANSWERED_FIELD_OPERATIONS = 6;
/** The same for a host that queues long typing (`readLongTyping`). */
const MAX_UNANSWERED_LONG_TYPING = 24;

/**
 * Held typing leaves only while, with its next letter, no more than this many
 * frames went within `FRAME_WINDOW_MS`. The host drops what is over 120 in a
 * second, and a tap, a scroll or a letter typed now needs room beside it.
 */
const MAX_FRAMES_FOR_HELD_TYPING = 90;
const FRAMES_PER_LETTER = 4;
/**
 * Longer than the host's second, which counts frames as they arrive: of two
 * bursts sent a second apart, the later may travel faster than the first.
 */
const FRAME_WINDOW_MS = 1_250;
// The host charges at most 120 non-motion, non-field frames per second.
// Account once per wire sequence, even when two transports carry it.
const LIVE_FRAME_LIMIT = 120;
const LIVE_WINDOW_MS = 1_000;

type PointerPress = Omit<PointerClickCount, "count">;

type TextFocus = Extract<BrowserScreencastServerFrame, { kind: "textFocus" }>;
type TextField = Extract<BrowserScreencastServerFrame, { kind: "textField" }>;
type ArmReset = "disarm" | "displaced" | "reconnect";
type HeldFieldAction =
  | { readonly kind: "edit"; readonly seq: number }
  | { readonly kind: "wait"; readonly seq: number }
  | { readonly kind: "input"; readonly input: ControllerInput };

/** A desktop word, by the arm, generation and target its operations name. */
interface WordScope {
  readonly armEpoch: number;
  readonly compositionId: number;
  readonly targetToken: string;
}

/** Why held typing is retired (`TypingPlace.retire`). */
type TypingRetirement =
  /** The page stopped taking text. */
  | { readonly kind: "access" }
  /**
   * The text target can change: a load began or the URL changed under one
   * (`navigated`), the URL changed in place with no load (`urlUpdated`), the
   * focused field's mode or tokens changed, its first sample included
   * (`field`), or a press leaves ahead of the typing held before it
   * (`press`). Typing that carries no identity goes: raw keys (a predicted
   * key's read turns into its checked edit), text and keys held for the
   * grant (at a URL change a claim takes their place, so they still take
   * control), the undecided key, and an unbound word. Typing that
   * carries one stays until its own check fails: the numbered draft by its
   * field's tokens, a desktop word's operations by its target. A word for a
   * field with no mirror is committed ahead of a press, so the rest of it
   * is typed after the press and stays.
   */
  | {
      readonly kind: "retarget";
      readonly why: "navigated" | "urlUpdated" | "field" | "press";
    }
  /**
   * A paste, a navigation or a press refused before the page goes ahead of
   * the undecided key, which no queue holds. They join the field's queue
   * behind any other typing.
   */
  | { readonly kind: "overtaken" }
  /**
   * The arm it was typed under is gone. `keepsField`: a mirrored field's own
   * typing waits for the resumed stream to check it. `keepsWord`: the
   * keyboard keeps composing across a reconnect, so a word's own end decides
   * what it tells.
   */
  | {
      readonly kind: "arm";
      readonly keepsField: boolean;
      readonly keepsWord: boolean;
    }
  /**
   * Words lost their way to the page: their target went with the stream or
   * the host withdrew it (`withdrawn`), a page dialog opened (`dialog`), the
   * host ended one (`ended`), one outgrew what may be sent or held
   * (`overflow`), or the field was let go of (`discarded`): the keyboard
   * closed or its input lost focus. `scope` names one desktop word, or `null`
   * for every word.
   */
  | {
      readonly kind: "word";
      readonly why: "withdrawn" | "dialog" | "ended" | "overflow" | "discarded";
      readonly scope: WordScope | null;
    };

/** From where held typing is cut (`TypingPlace.cut`). */
type TypingCut =
  /** A prediction or a fit failed at the field's operation `seq`. */
  | { readonly kind: "from"; readonly seq: number }
  /** The page is left: nothing waits for its answer. */
  | { readonly kind: "departure" }
  /** All of the field's unsent typing. */
  | { readonly kind: "unsent" }
  /**
   * The field's held typing from its action `at` on: what a field carried
   * onto the page's own text could not take (`plainHeldRun`).
   */
  | { readonly kind: "held"; readonly at: number };

/**
 * How held typing leaves the place that holds it (`settleTyping`): it goes
 * to the page in the order it was made, as far as the page can take it
 * (`release`), it is retired (`retire`), or it is cut (`cut`).
 */
type TypingExit =
  | { readonly kind: "release" }
  | { readonly kind: "retire"; readonly why: TypingRetirement }
  | { readonly kind: "cut"; readonly from: TypingCut };

/**
 * A place where the controller keeps input that changes the page's text
 * after the person typed it. Every such place is one of the controller's
 * `typingPlaces`, and held typing leaves a place only through
 * `settleTyping`.
 */
interface TypingPlace {
  /** Drops what can no longer reach the page. Answers whether typing went. */
  readonly retire: (why: TypingRetirement) => boolean;
  /** Drops what depended on work that failed. Answers whether typing went. */
  readonly cut: (from: TypingCut) => boolean;
  /** Whether it holds input that would change the text if it went now. */
  readonly holdsText: () => boolean;
}

type PressImeFocus = "current" | (() => void) | null;

/** Whether held `action` is a press of Shift. */
function pressesShift(action: HeldFieldAction): boolean {
  return (
    action.kind === "input" &&
    action.input.kind === "key" &&
    action.input.frame.type === "rawKeyDown" &&
    action.input.frame.key === "Shift"
  );
}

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

type LocalTouchFocus = {
  readonly holder: Element | null;
  readonly version: number;
};

type PendingTextFocusTap = {
  readonly id: number;
  readonly at: number;
  readonly focus: LocalTouchFocus;
  readonly rollback: {
    readonly restore: Element | null;
    readonly version: number;
  } | null;
  /** The page's own report since the tap says that a field has focus. */
  readonly pageFocused: boolean;
  /** The target the field sample named when the finger lifted. */
  readonly fieldBefore: string | null;
};

/**
 * One touch gesture, from its first finger down until it ends: native,
 * translated, or refused at the access gate. Its held frames carry it, so
 * input held for the grant judges the gesture as a whole
 * (`nativeContactIsPress`).
 */
interface NativeContact {
  picture?: FrozenTouch;
  sentStart?: { armEpoch: number; seq: number };
  secondFinger: boolean;
  /** A finger travelled past the tap slop. */
  travelled: boolean;
  /** Cancelled by the platform or here, or it left the painted frame. */
  cancelled: boolean;
  /** Signed vertical pixels absorbed by the local keyboard band. */
  keyboardPanY: number;
  /** A finger moved past slop relative to the remote page. */
  movedOnPage: boolean;
}

/**
 * Whether a touch contact did, or still could, act as a tap, which is what
 * can move the page's focus: the one definition of a touch press. The live
 * gesture asks it, native or translated, and so do the access gate, dropping
 * held input, sending it, and admitting typing behind it. A second finger,
 * travel past the slop or a cancel rules the tap out for good.
 */
function nativeContactIsPress(contact: NativeContact): boolean {
  return !contact.secondFinger && !contact.travelled && !contact.cancelled;
}

/**
 * Whether the translated finger could still tap: one that stopped a fling
 * never does.
 */
function touchMayTap(touch: ActiveTouch | null): boolean {
  return (
    touch !== null && !touch.stopsFling && nativeContactIsPress(touch.contact)
  );
}

/** A gesture's first finger, which could still tap. */
function landedContact(): NativeContact {
  return {
    secondFinger: false,
    travelled: false,
    cancelled: false,
    keyboardPanY: 0,
    movedOnPage: false,
  };
}

/**
 * Whether input leaving for the page may move its focus: a pointer down, or
 * the start of a native contact that could still tap.
 */
function mayMoveFocus(input: ControllerInput): boolean {
  if (input.kind === "touch")
    return (
      input.frame.type === "touchStart" && nativeContactIsPress(input.contact)
    );
  return input.kind === "pointer" && input.type === "down";
}

/**
 * Whether input leaving for the page is a press that reaches it: a pointer
 * down, or the lift of a native contact that was a tap. A native start goes
 * before the contact's outcome is known, so it does not.
 */
function landsPress(input: ControllerInput): boolean {
  if (input.kind === "touch")
    return (
      input.frame.type === "touchEnd" && nativeContactIsPress(input.contact)
    );
  return input.kind === "pointer" && input.type === "down";
}

/** A Tab or Shift+Tab held for the grant. */
function isHeldTab(entry: PendingInput): boolean {
  return entry.kind === "key" && entry.down.key === "Tab";
}

function isTabDown(input: ControllerInput): boolean {
  return (
    input.kind === "key" &&
    input.frame.type === "rawKeyDown" &&
    input.frame.key === "Tab"
  );
}

/**
 * While the page's focus may have moved since the mirrored field's last
 * sample (K13): `open` until the input that may have moved it has gone to
 * the page whole, `owed` until its probe can go, then `probing` until the
 * page answers the read `seq`.
 */
type FocusWindow =
  | { readonly kind: "open" }
  | { readonly kind: "owed" }
  | { readonly kind: "probing"; readonly seq: number };

interface NativeFinger {
  readonly capture: CapturedPointer | null;
  readonly touchId: number;
  readonly contact: NativeContact;
  readonly downSurface: PressSurface;
  readonly startX: number;
  readonly startY: number;
  readonly landedAt: number;
  /** Whether a field of the page had focus by then, or null if not known. */
  readonly landedWithFieldFocus: boolean | null;
  readonly localFocus: LocalTouchFocus;
  readonly imeFocus: PressImeFocus;
  lastX: number;
  lastY: number;
  readonly startFrame: ScreencastPointerInput;
  last: MappedPointerFrame;
  extraMovesLeft: number;
  readonly holds: TouchHold[];
}

/** The one finger a touch gesture is being translated from. */
interface ActiveTouch {
  readonly pointerId: number;
  /** Travelled once it scrolls; a tap while `nativeContactIsPress`. */
  readonly contact: NativeContact;
  readonly startX: number;
  readonly startY: number;
  /**
   * What was on screen when the finger LANDED. A click means "this point of
   * what I was looking at", and that point is still the same one after a
   * repaint only while the page has not moved under it.
   */
  readonly downSurface: PressSurface;
  readonly downFrame: ScreencastPointerInput | null;
  readonly localFocus: LocalTouchFocus;
  lastX: number;
  lastY: number;
  /** For the momentum its lift may keep (`startFling`). */
  readonly velocity: TouchVelocity;
  /** It landed on a fling, so lifting it where it landed clicks nothing. */
  readonly stopsFling: boolean;
}

/** A finger's smoothed velocity in CSS px per ms, as of its last sample. */
interface TouchVelocity {
  /**
   * Where the average starts from rest: the press, or where the finger's
   * momentum last ended (`restartVelocity`).
   */
  since: number;
  x: number;
  y: number;
  at: number;
  perMsX: number;
  perMsY: number;
}

/**
 * A lifted swipe's momentum, scrolling from where the swipe began: waiting
 * for its drag held for the grant to replay, then running.
 */
interface Fling {
  readonly contact: NativeContact;
  readonly pointer: PointerLike;
  readonly perMsX: number;
  readonly perMsY: number;
  /** `null` until it runs. */
  startedAt: number | null;
  sentAt: number;
  sentX: number;
  sentY: number;
  frame: number | null;
}

/**
 * A finger the access gate refused, kept off the wire until it lifts. Every
 * finger of its gesture shares one contact, so its lift is judged as a live
 * one would be (`nativeContactIsPress`).
 */
interface RefusedTouch {
  readonly claimOnLift: boolean;
  readonly contact: NativeContact;
  readonly startX: number;
  readonly startY: number;
}

/**
 * A primary click of a non-touch pointer on a viewer that follows page
 * focus, from its press until it lifts or travels into a drag. Its release
 * carries a tap id, as a finger's does; the cursor keeps its own semantics
 * for everything else.
 */
interface FocusPress {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly localFocus: LocalTouchFocus;
}

/** The cursor left the click slop: the press is a drag. */
function pressTravelled(
  press: FocusPress,
  clientX: number,
  clientY: number,
): boolean {
  return (
    Math.abs(clientX - press.startX) > POINTER_CLICK_SLOP_PX ||
    Math.abs(clientY - press.startY) > POINTER_CLICK_SLOP_PX
  );
}

interface HeldPointer extends PressPointer {
  readonly kind: "held";
  readonly frame: ScreencastPointerInput;
  readonly surface: PressSurface;
  readonly press: PointerPress;
  moveCount: number;
}

interface LivePointer extends PressPointer {
  readonly kind: "live";
  readonly frame: ScreencastPointerInput;
  readonly surface: PressSurface;
  /** A stale or unaimed press keeps its own stamp for its remaining steps. */
  readonly pinned: boolean;
}

const MAX_HELD_POINTER_MOVES = 120;
const MAX_HELD_COMPOSITION_FRAMES = 128;

type CompositionCapability = Extract<
  BrowserScreencastServerFrame,
  { kind: "compositionCapability" }
>;
type CompositionEnded = Extract<
  BrowserScreencastServerFrame,
  { kind: "compositionEnded" }
>;

interface MirroredComposition {
  readonly armEpoch: number;
  readonly compositionId: number;
  readonly target: NonNullable<CompositionCapability["target"]>;
  /**
   * `marked`: a mark was sent, or held for the grant; `retired`: the word is
   * not taken, and nothing more of it is sent.
   */
  phase: "empty" | "marked" | "retired";
}

interface LocalComposition {
  readonly input: ScreencastTextControl;
  readonly heldBefore: string;
  readonly mirror: MirroredComposition | null;
  nativeEndRequested: boolean;
}

function localCompositionValue({ input, heldBefore }: LocalComposition): {
  readonly text: string;
  readonly prefixLength: number;
} {
  const value = input.value;
  if (!value.startsWith(heldBefore)) return { text: value, prefixLength: 0 };
  return {
    text: value.slice(heldBefore.length),
    prefixLength: heldBefore.length,
  };
}

/** Steps keep their place in the queue even when a gesture spans other input. */
type PendingInput =
  | {
      readonly kind: "wheel";
      readonly contact: NativeContact | null;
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
  | {
      readonly kind: "pointer";
      readonly gesture: HeldPointer;
      readonly frame: ScreencastPointerInput;
    }
  | NativeTouchInput
  | { readonly kind: "lostPress" }
  | { readonly kind: "claim" }
  | { readonly kind: "text"; readonly text: string; readonly stamp: TypedStamp }
  | {
      readonly kind: "composition";
      readonly armEpoch: number;
      readonly frame: ScreencastCompositionInput;
    }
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
  /** `null` for Enter, whose keydown types its line break on the page. */
  readonly char: ScreencastKeyboardInput | null;
  /** The stamp its frames carry. */
  readonly stamp: TypedStamp;
}

/** One press of a printable key, as the frames the page is given. */
interface LetterKey {
  readonly identity: string;
  readonly down: ScreencastKeyboardInput;
  readonly char: ScreencastKeyboardInput;
}

/**
 * A plain press awaiting its read. The character always carries the read's
 * number so the viewer can tell when the host refused it.
 */
interface LetterAhead {
  readonly key: LetterKey;
  readonly editSeq: number;
  /** Its key's release, once sent. */
  release: ResolvedKey | null;
}

interface LetterAgain {
  readonly letter: LetterAhead;
  readonly text: string;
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
  readonly resizeAt?: (
    x: number,
    y: number,
  ) => ScreencastPointerInput["resize"];
  readonly freezeTyping?: (
    armEpoch: number,
  ) => { segment: number; negotiationId: number } | null;
  readonly clearTyping?: () => void;
  readonly clearPictures?: () => void;
  readonly freezeStart?: (
    touchId: number,
    y: number,
    displayHeight: number,
    valid: (arm: number) => boolean,
  ) => FrozenTouch | null;
  readonly freezeResize?: (
    touchId: number,
    start: MappedPointerFrame,
    revision: number,
    valid: (arm: number) => boolean,
  ) => FrozenTouch | null;
  readonly changingVideoEpoch?: () => number | null;
  readonly listeners: ScreencastControllerListeners;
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
  readonly readNativeTouch?: () => boolean;
  /**
   * Whether the host reads a native contact's frames off `input-reliable` as
   * it reads them off the mux. An older host drops them there, and cancels
   * the gesture of a move that arrives there first.
   */
  readonly readChannelTouch: () => boolean;
  /**
   * Whether the host gives the page two fingers' moves as one when the first
   * says the other follows (`moreTouches`). An older host's strict frame
   * rejects the key, on the mux and on a channel alike.
   */
  readonly readGroupedTouch: () => boolean;
  /**
   * Whether the host drops a key whose `editSeq` is not the next operation it
   * expects. An older host's strict frame rejects the key.
   */
  readonly readNumberedKeys: () => boolean;
  /**
   * Whether the host queues long typing for every tab. An older host drops
   * what is over 32 waiting steps, and tells nobody.
   */
  readonly readLongTyping: () => boolean;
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
  /** Whether the stream serves the 2.8 touch menu, selection and drag. */
  readonly readTouchGestures: () => boolean;
}): ScreencastController {
  const {
    listeners,
    readChannelTouch,
    readGroupedTouch,
    readLongTyping,
    readNumberedKeys,
    readRequestCloseTab,
    readHostJudgesStalePress,
    readNativeTouch,
    readRequestNewTab,
    readTouchGestures,
    readVideoPainting,
    refs,
    sendFrame,
  } = options;

  let visible = false;
  let inputEnabled = true;
  /** Whether what is sent now reaches the host, or waits for it on a resume. */
  let streamOpen = false;
  let inputAccess: ScreencastInputAccess = "all";
  let opening = false;
  let armEpochCounter = 0;
  let desiredArmEpoch: number | null = null;
  let activeArmEpoch: number | null = null;
  let inputSequence = 0;
  // The dispatch queue and its stream deliver refusals in input order.
  // A new field can issue many presses before an old refusal reaches us.
  let refusedArm = 0;
  let refusedThrough = -1;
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
   * The newest tap, key, text or wheel frame sent on the reliable channel
   * that no `inputAck` has yet covered. Moves ride the reliable channel until
   * one does. Bounded by the ack itself: only these frames set it, so it stays
   * open while a scroll goes on and closes at the first ack after it.
   */
  let unconsumedReliableSeq: number | null = null;
  /** Whether the arm request in flight is a speculative (hover) one. */
  let pendingArmIsPreArm = false;
  /**
   * The epoch of the deliberate arm this tile put on the open mux and the host
   * has not answered yet, or `null`. A native contact made meanwhile goes
   * straight behind the request, on the mux, naming this epoch: the host
   * handles the mux in order, so it decides the arm first, and dispatches the
   * contact only if it granted that arm. A refused arm refuses its input
   * before the page.
   */
  let armRequestOnWire: {
    readonly epoch: number;
    readonly mayStart: (() => boolean) | null;
  } | null = null;
  /**
   * The contacts whose start went behind `armRequestOnWire`. If that arm is
   * lost unanswered, one that is still a press (`nativeContactIsPress`) is a
   * lost press, as a start held for the arm would be.
   */
  const contactsBehindArmRequest = new Set<NativeContact>();
  // A local lift removes its pointer immediately. We still owe the host
  // a release if that lift is queued behind another finger and then dropped.
  const sentTouches = new Map<number, NativeTouchInput>();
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
  const fieldMirror = new TextFieldMirror();
  let textField: TextField | null = null;
  let fieldEditConflict = false;
  /** Runs from the last loss for `FIELD_NOTICE_MS`: its notice stays up. */
  let fieldNoticeTimer: number | null = null;
  let textFieldSupported = false;
  let mirrorValue: TextFieldValue | null = null;
  let mirrorWindowStart = 0;
  let beforeMirrorInput: TextFieldValue | null = null;
  let pendingSelection: {
    readonly start: number;
    readonly end: number;
  } | null = null;
  let selectionFrame: number | null = null;
  let mirrorComposing = false;
  let rejectedMark: "oversize" | "displaced" | null = null;
  /** Whether the open word has told what it lost: one notice per word. */
  let wordLossTold = false;
  /** The open word's text as its keyboard last reported it. */
  let wordText = "";
  /**
   * What the open word held when the rest of it was refused: its updates and
   * its end reach nothing from then on. `null` while no word is refused.
   */
  let wordRefusedAt: string | null = null;
  let mirrorReadyToSend = false;
  let lastSentEditSeq = 0;
  // A refusal rewinds the mirror, but does not confirm the later physical keys.
  let highestPhysicalEdit = 0;
  // Unanswered on this stream, in the order sent.
  let lettersAhead: LetterAhead[] = [];
  let preserveFieldOnLoss = false;
  let resumeField: {
    readonly documentToken: string;
    readonly targetToken: string;
    readonly input: ScreencastTextControl;
    readonly focusVersion: number;
  } | null = null;
  let heldFieldActions: HeldFieldAction[] = [];
  // A short wait for live typing shares the field queue, but does not
  // turn the live run into a backlog from a stalled connection.
  const pacedDowns = new WeakSet<ScreencastKeyboardInput>();
  const chargedFrames: number[] = [];
  let liveTypingTimer: number | null = null;
  /** The conservative budget for replaying held input includes reads. */
  let countedFrames: number[] = [];
  let heldTypingTimer: number | null = null;
  let restampResumedKeys = false;
  /**
   * What took the keyboard's composition target away, so that its text is not
   * sent when it commits: a page dialog, the toolbar, or a navigation of the
   * page, after which the commit still takes control (`claimControl`).
   * `composing` is left alone: the input still has to hold the text until the
   * keyboard ends the composition.
   */
  let compositionVoidedBy: CompositionVoid | null = null;
  /**
   * The prefix already committed by presses, or `null` until a press.
   * If the keyboard shortens this prefix while composing, later additions
   * go to the field the press chose.
   */
  let compositionCommitted: string | null = null;
  /**
   * The keyboard's open composition, whoever it was typed for, or `null` when
   * none is open: the hidden input it is in, and what that input held when it
   * started, which is not part of it. Unlike `composing`, a lost arm does not
   * clear it: nothing here ended the keyboard's composition.
   */
  let openComposition: LocalComposition | null = null;
  /** The old proxy can still deliver terminal events during its focus handoff. */
  let spentMirroredInput: ScreencastTextControl | null = null;
  let mirroredImeHandoffFrom: ScreencastTextControl | null = null;
  /** The controller blurs a key input only to refocus it (`restartImeFocus`). */
  let restartingImeFocus = false;
  let compositionCapability: CompositionCapability | null = null;
  let textFocusSupported: boolean | null = null;
  let textFocusDocument: number | null = null;
  let localFocusVersion = 0;
  let nextFocusTap = 0;
  let pendingFocusTap: PendingTextFocusTap | null = null;
  /**
   * The last tap, when its answer may not be the last word: the page was
   * loading or busy. Up to `until` the page's own next report of a field
   * opens the keyboard for it.
   */
  let lateFocusTap: (PendingTextFocusTap & { readonly until: number }) | null =
    null;
  let textFocusEditable: boolean | null = null;
  let nextCompositionId = 0;
  let frameSize: ScreencastFrameSize | null = null;
  let capturedPointer: CapturedPointer | null = null;
  let activeTouch: ActiveTouch | null = null;
  let fling: Fling | null = null;
  let nextNativeTouchId = 0;
  const nativeTouches = new Map<number, NativeFinger>();
  /**
   * With two fingers down, each one's move waits here from its `pointermove`
   * for the `touchmove` that closes the browser event, so both leave as one
   * (`sendKeptTouchMoves`). Any other native pointer event sends them first.
   */
  const keptTouchMoves: {
    readonly touch: NativeFinger;
    readonly frame: ScreencastPointerInput;
  }[] = [];
  /**
   * Kept across a lost arm and a reset of input in flight: whatever happens
   * meanwhile, only the finger's lift says whether the page lost a tap.
   */
  const refusedTouches = new Map<number, RefusedTouch>();
  /**
   * The fingers down on the page, also those it never gets. `isPrimary` can't
   * tell which is the first: it counts one that rests elsewhere in the app too.
   */
  const fingersOnPage = new Set<number>();
  let focusPress: FocusPress | null = null;
  let pendingInput: PendingInput[] = [];
  let pressWaiters: (() => void)[] = [];
  /**
   * The last press the person made never reached the page, so its focus is
   * still on whatever field was chosen before that. Typing goes nowhere until
   * input that can move focus reaches the page (`movesFocusOnPage`): it was
   * meant for the field the lost press would have chosen. Survives the grant
   * and a lost arm, because neither moves the page's focus.
   */
  let textTargetLost = false;
  /** Read only through `focusMayHaveMoved`. */
  let focusWindow: FocusWindow | null = null;
  /**
   * A printable key's frames, or a multiline field's Enter, held from its
   * keydown until the rest of its keystroke says what it did. A keyboard that
   * is not yet composing can start a composition with this very key (iOS
   * WebKit marks neither `isComposing` nor `keyCode` 229 on it), and a key
   * that became part of a composition must not also reach the page as a typed
   * key. Its `input` of `insertText` of its own character, or of a line break
   * for Enter, says it typed; `compositionstart`, or a
   * `beforeinput` or `input` of `insertCompositionText`, says it composed; a
   * keyup before either says it typed nothing here, which is still a key the
   * page should see. Only its own keystroke in this field decides it, while
   * the page takes text: an edge (`typingPlaces`), a lost text target, a
   * press, a paste or a nav drops it unsent and tells, so the page never
   * holds a key it was not told was released.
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
  // A reload can start and finish at the same URL during a clipboard read.
  let navigationGeneration = 0;
  const suppressedPointers = new Set<number>();
  const retiredTouches = new Set<number>();
  let pointerClickCount: PointerClickCount | null = null;
  const pointerDowns = new Map<
    ScreencastPointerInput["button"],
    HeldPointer | LivePointer
  >();
  const forwardedKeyDowns = new Map<string, ForwardedKeyDown>();
  // forwardedKeyDowns also includes local presses waiting for a field read.
  // Only a down dispatched in this arm creates a release owed by that arm.
  const sentKeyDowns = new Set<string>();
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

  // The JPEG cover and the incoming video share the host viewport. Once
  // JPEG capture stops, the host maps that visible layout by epoch.
  const correlationToken = (): number | null => {
    if (captureMode === "video") {
      return readVideoPainting() || presentedFrame !== null
        ? viewportEpoch
        : null;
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

  const publishGrant = (): void => {
    if (activeArmEpoch !== null)
      listeners.onGrant(
        gestureArmed ? activeArmEpoch : "preArm",
        inputTransport === null ? "mux" : "peer",
      );
  };

  const setActiveTransport = (next: ScreencastInputTransport | null): void => {
    const changed = (inputTransport === null) !== (next === null);
    inputTransport = next;
    if (changed) publishGrant();
  };

  /**
   * The one access check at the last place input leaves, so what was queued
   * under full access (a wheel's animation frame, a swipe's last delta) is
   * asked again when it goes. While access is limited only what ends input
   * the page already has goes (`maySendWhileHeld`). When access is limited
   * to navigation, navigation goes too, and so does a wheel that names no
   * surface: it scrolls nothing and only takes control, as navigation does.
   */
  const clearPictures = options.clearPictures ?? (() => {});
  const changingEpoch = (): number | null =>
    captureMode === "video" && !geometryBlocked && inputAccess !== "none"
      ? (options.changingVideoEpoch?.() ?? null)
      : null;
  const canStartPointer = (pointerType: string) =>
    inputAccess === "all" ||
    (pointerType === "touch" && readNativeTouch?.() === true && canAimTouch());
  const canAimTouch = (): boolean =>
    inputAccess === "all" || changingEpoch() !== null;
  const accessAdmits = (input: ControllerInput): boolean =>
    inputAccess === "all" ||
    (input.kind === "touch" && changingEpoch() !== null) ||
    maySendWhileHeld(wireFrame(input)) ||
    (inputAccess === "navigation" &&
      (isNavigationFrame(input) ||
        (input.kind === "pointer" &&
          input.type === "wheel" &&
          namesNoSurface(input))));

  /**
   * A menu choice leaving waits for its answer once sent: a copy under the
   * identity it carries, a clear for its `touchSelection: null`. One that
   * cannot leave (`null`) has no answer coming.
   */
  const noteTouchMenuActionLeaving = (
    input: ControllerInput,
    identity: { readonly armEpoch: number; readonly seq: number } | null,
  ): void => {
    if (input.kind !== "touchMenuAction") return;
    if (unsentClears.delete(input) && identity !== null) pendingClears += 1;
    const copy = takeUnsentCopy(input);
    if (copy === undefined) return;
    if (identity === null) copy.fail();
    else sentCopies.set(copyKey(identity.armEpoch, identity.seq), copy);
  };

  /** The copy waiting on `input`, taken from those whose frame has not left. */
  const takeUnsentCopy = (
    input: TouchMenuActionInput,
  ): PendingCopy | undefined => {
    const copy = unsentCopies.get(input);
    unsentCopies.delete(input);
    return copy;
  };

  const sendWireInput = (
    input: ControllerInput,
    channel: BrowserInputChannelLabel | null,
  ): void => {
    if (!accessAdmits(input)) {
      noteTouchMenuActionLeaving(input, null);
      return;
    }
    sendAllowedWireInput(input, channel);
    if (endsFocusInput(input) && focusWindow?.kind === "open") {
      focusWindow = { kind: "owed" };
      probeFocus();
    }
  };

  const trackSentTouch = (input: NativeTouchInput): void => {
    const { type, touchId } = input.frame;
    if (type === "touchCancel") sentTouches.clear();
    else if (touchId !== undefined) {
      if (type === "touchStart") sentTouches.set(touchId, input);
      else if (type === "touchEnd") sentTouches.delete(touchId);
    }
  };

  const trackSentKey = (input: ControllerInput): void => {
    if (input.kind !== "key") return;
    const { frame, identity } = input;
    if (frame.type === "rawKeyDown") sentKeyDowns.add(identity);
    else if (frame.type === "keyUp") {
      sentKeyDowns.delete(identity);
      const letter = lettersAhead.findLast(
        ({ key, release }) => key.identity === identity && release === null,
      );
      if (letter !== undefined) letter.release = input;
    }
  };

  /**
   * A press can move the page's focus, and leaves only once nothing made
   * before it is held (`inputIsHeld`, `flushPendingInput`). Typing still
   * waiting ahead of it, the undecided key, is settled for the field it was
   * typed in first. Owed releases and what is typed after it are untouched.
   * Input that can move the page's focus, once the page has it, makes the
   * text target known again, and from then the focus may have moved
   * (`focusMayHaveMoved`).
   */
  const notePressLeaving = (input: ControllerInput): void => {
    if (
      mayMoveFocus(input) &&
      settleTyping({
        kind: "retire",
        why: { kind: "retarget", why: "press" },
      })
    )
      tellTypingDropped();
    if (!movesFocusOnPage(input)) return;
    textTargetLost = false;
    openFocusWindow();
  };

  /**
   * K14, the one list of input that can move the page's focus: a press, a
   * Tab, a navigation command. Each decision about such input asks it: once
   * the page has it, the text target is known again and the window opens
   * (`notePressLeaving`); held and dropped unsent, it is a lost press
   * (`startsPress`).
   */
  const movesFocusOnPage = (input: ControllerInput): boolean =>
    landsPress(input) || isTabDown(input) || isNavigationFrame(input);

  /**
   * The frame that completes such input, so the probe behind it sees what
   * it did: a pointer's release, a native tap's lift, the Tab, the
   * navigation.
   */
  const endsFocusInput = (input: ControllerInput): boolean =>
    (input.kind === "pointer" && input.type === "up") ||
    (input.kind === "touch" && landsPress(input)) ||
    isTabDown(input) ||
    isNavigationFrame(input);

  /**
   * The epoch input leaves under: the grant, or, for a native contact made
   * before it, the arm request it goes behind (`goesBehindArmRequest`), whose
   * presses then count its start.
   */
  const leavingEpoch = (input: ControllerInput): number | null => {
    if (activeArmEpoch !== null || input.kind !== "touch")
      return activeArmEpoch;
    if (armRequestOnWire !== null && input.frame.type === "touchStart")
      contactsBehindArmRequest.add(input.contact);
    return armRequestOnWire?.epoch ?? null;
  };

  /**
   * The channel a frame may take now, or `null` for the mux alone. Input sent
   * behind its arm request stays behind it, on the mux: a channel could carry
   * it past the arm. A still picture's touch frame takes the channel too: the
   * host reads it there in the shape that keeps its stamp.
   */
  const usableChannel = (
    channel: BrowserInputChannelLabel | null,
    frame: ScreencastInputFrame,
  ): BrowserInputChannelLabel | null =>
    inputTransport === null ||
    activeArmEpoch === null ||
    (captureMode !== "video" && !isTouchFrame(frame))
      ? null
      : channel;

  const sendAllowedWireInput = (
    input: ControllerInput,
    channel: BrowserInputChannelLabel | null,
  ): void => {
    const armEpoch = inputEnabled ? leavingEpoch(input) : null;
    // A touch choice can wait in the field's queue across a reconnect to a
    // host without the touch contract, whose stream drops the frame unsent.
    const unserved =
      (input.kind === "touchMenuAction" ||
        input.kind === "touchSelectionHandle") &&
      !readTouchGestures();
    if (armEpoch === null || unserved) {
      noteTouchMenuActionLeaving(input, null);
      return;
    }
    trackSentKey(input);
    if (input.kind === "touch") trackSentTouch(input);
    const frame = wireFrame(input);
    notePressLeaving(input);
    if (frame.kind === "insertText") engageControl();
    noteTouchMenuActionLeaving(input, { armEpoch, seq: inputSequence });
    if (input.kind !== "touch" || input.partner === null) {
      const seq = inputSequence;
      sendWireFrame(frame, armEpoch, channel);
      if (
        input.kind === "touch" &&
        input.frame.type === "touchStart" &&
        !input.contact.secondFinger &&
        options.freezeStart
      ) {
        if (input.contact.picture) {
          input.contact.picture.admit(armEpoch, seq);
        } else input.contact.sentStart = { armEpoch, seq };
      }
      return;
    }
    sendWireFrame(
      readGroupedTouch() ? { ...input.frame, moreTouches: true } : input.frame,
      armEpoch,
      channel,
    );
    sendWireFrame(input.partner, armEpoch, channel);
  };

  /** The host counts moves apart from everything else. */
  const noteCountedFrame = (frame: ScreencastInputFrame): void => {
    if (
      frame.kind === "pointer" &&
      (frame.type === "move" || frame.type === "touchMove")
    )
      return;
    const now = performance.now();
    countedFrames = countedFrames.filter((at) => now - at < FRAME_WINDOW_MS);
    countedFrames.push(now);
    if (
      frame.kind !== "textRead" &&
      frame.kind !== "textEdit" &&
      frame.kind !== "textSelect"
    ) {
      if (chargedFrames.length === LIVE_FRAME_LIMIT) chargedFrames.shift();
      chargedFrames.push(now);
    }
  };

  /**
   * Whether a held letter has to wait for the frames that went just before.
   * The held typing then goes on by itself once there is room.
   */
  const heldLetterWaits = (): boolean => {
    const now = performance.now();
    const recent = countedFrames.filter((at) => now - at < FRAME_WINDOW_MS);
    const makesRoom = recent.at(
      recent.length + FRAMES_PER_LETTER - MAX_FRAMES_FOR_HELD_TYPING - 1,
    );
    if (
      recent.length + FRAMES_PER_LETTER <= MAX_FRAMES_FOR_HELD_TYPING ||
      makesRoom === undefined
    )
      return false;
    heldTypingTimer ??= window.setTimeout(
      () => {
        heldTypingTimer = null;
        settleTyping({ kind: "release" });
      },
      Math.ceil(makesRoom + FRAME_WINDOW_MS - now),
    );
    return true;
  };

  // Leave room for the down and character together and one release per
  // distinct key still down. A repeat owes no second release.
  const liveLetterWaits = (identity: string): boolean => {
    // sendUnheld flushes this wheel ahead of the down. Charge it first.
    wheelInput.flush();
    const releases = sentKeyDowns.size + (sentKeyDowns.has(identity) ? 0 : 1);
    const excess = chargedFrames.length + 2 + releases - LIVE_FRAME_LIMIT;
    if (excess <= 0) return false;
    const oldest = chargedFrames.at(excess - 1);
    if (oldest === undefined) return false;
    const delay = oldest + LIVE_WINDOW_MS - performance.now();
    if (delay <= 0) return false;
    liveTypingTimer ??= window.setTimeout(() => {
      liveTypingTimer = null;
      settleTyping({ kind: "release" });
    }, Math.ceil(delay));
    return true;
  };

  const sendWireFrame = (
    frame: ScreencastInputFrame,
    armEpoch: number,
    channel: BrowserInputChannelLabel | null,
  ): void => {
    // One encoder, two sinks: the DataChannels carry the SAME wire frame the
    // mux would have carried, so the host has a single parse path.
    const wire: BrowserScreencastClientFrame = {
      ...frame,
      hasBinaryPayload: false,
      armEpoch,
      seq: inputSequence,
    };
    inputSequence += 1;
    noteCountedFrame(frame);
    const transport = inputTransport;
    const preferred = usableChannel(channel, frame);
    // A move sent on the lossy channel while a reliable frame is still
    // unconsumed can overtake it, and the host's one sequence would then
    // reject the tap, key or wheel as stale. Behind it, on the ordered
    // reliable channel, it cannot.
    const label =
      preferred === "input-lossy" && unconsumedReliableSeq !== null
        ? "input-reliable"
        : preferred;
    if (
      label !== null &&
      transport !== null &&
      transport(label, JSON.stringify(wire))
    ) {
      if (label === "input-reliable") {
        // The host acks only what arrives on the mux, so the same frame goes
        // there too, under the same sequence. The host's watermark keeps
        // exactly one copy, in order: whichever arrives first, everything
        // after it in either stream carries a higher sequence. The ack that
        // copy earns is what says this frame has been consumed.
        // A promoted motion follows the fence but never extends it.
        if (preferred === "input-reliable") unconsumedReliableSeq = wire.seq;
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
    if (transport !== null) setActiveTransport(null);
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
    setActiveTransport(pendingInputTransport);
  };

  const releaseCapture = (captured: CapturedPointer | null): void => {
    if (captured === null) return;
    try {
      captured.element.releasePointerCapture(captured.pointerId);
    } catch {
      // Already released or the node is gone.
    }
  };

  const releaseCapturedPointer = (): void => {
    const captured = capturedPointer;
    capturedPointer = null;
    releaseCapture(captured);
  };

  const releaseNativeTouches = (): void => {
    for (const [id, touch] of nativeTouches) {
      nativeTouches.delete(id);
      releaseCapture(touch.capture);
    }
  };

  // Budget: keys + wheel + clicks share the host's 120/s control window
  // (`BROWSER_CONTROL_MAX_FRAMES_PER_WINDOW`, browser-screencast-control.ts).
  // Coalescing every tick into at most one send per animation frame caps each
  // continuous stream at ~60/s, leaving headroom for keyboard bursts and
  // clicks sharing the same budget.
  const moveInput = rafCoalescer<ScreencastPointerInput>(
    (_pending, next) => next,
    (frame) => {
      sendWireInput(frame, "input-lossy");
    },
  );
  /**
   * A wheel is a step from the one before it, so one the lossy channel drops
   * or reorders is distance the page never scrolls: every wheel takes the
   * ordered reliable channel. A move carries its whole position and may drop.
   * A swipe that takes Fit also needs the mux copy for its acknowledgement.
   */
  const sendWheel = (frame: ScreencastPointerInput): void => {
    moveInput.flush();
    sendWireInput(frame, "input-reliable");
  };
  const wheelInput = rafCoalescer<ScreencastPointerInput>(
    // An unaimed wheel only takes control, which the aimed one does too.
    (pending, next) =>
      namesNoSurface(next)
        ? pending
        : {
            ...next,
            deltaX: pending.deltaX + next.deltaX,
            deltaY: pending.deltaY + next.deltaY,
          },
    sendWheel,
  );

  let touchGestures = NO_TOUCH_GESTURES;
  let touchGesture = 0;
  /** Clears sent that the host's `touchSelection: null` has not answered yet. */
  let pendingClears = 0;
  /**
   * The newest document revision a touch frame has named. A touch frame of an
   * older document is stale; a newer one retires what the older document
   * showed. Staleness against the view is the viewport epoch's to judge.
   */
  let touchDocument: number | null = null;
  /**
   * The handle a finger holds, and that end's offset from the finger, as a
   * share of the frame.
   */
  let heldSelectionHandle: {
    readonly which: ScreencastSelectionHandle;
    readonly pointerId: number;
    /** The finger's last point, where the hold ends: a lift gives none. */
    last: ScreencastClientPoint;
  } | null = null;
  /**
   * Copies whose clipboard write has started, waiting for the one
   * `clipboardText` the host answers each with: by their frame until it
   * leaves, then by the arm epoch and sequence it left under.
   */
  const unsentClears = new Set<TouchMenuActionInput>();
  const unsentCopies = new Map<TouchMenuActionInput, PendingCopy>();
  const sentCopies = new Map<string, PendingCopy>();
  const selectionHandleInput = rafCoalescer<ScreencastTouchGestureInput>(
    (_pending, next) => next,
    (frame) => {
      sendInput(frame);
    },
  );

  /**
   * Ends the hold on a handle: with its last move sent (`send`), or dropped
   * with the selection it moved. The overlay takes contacts again.
   */
  const releaseSelectionHandle = (send: boolean): void => {
    const held = heldSelectionHandle;
    if (held === null) return;
    heldSelectionHandle = null;
    window.removeEventListener("pointerup", onHandleFingerLifted, true);
    window.removeEventListener("pointercancel", onHandleFingerLifted, true);
    // A hold dropped with its selection, view or arm sends no `end`: the host
    // drops its handle state on those itself.
    if (send) {
      selectionHandleInput.flush();
      const end = selectionHandleFrame(held.which, "end", held.last);
      if (end !== null) sendInput(end);
    } else {
      selectionHandleInput.cancel();
    }
    publishTouchGestures({ ...touchGestures, heldText: false });
    settlePressWaiters();
  };

  /**
   * The handle's finger lifting anywhere ends its hold, though the handle that
   * took it lost capture or unmounted; the last move given is where it ends.
   */
  function onHandleFingerLifted(event: PointerEvent): void {
    if (heldSelectionHandle?.pointerId === event.pointerId)
      releaseSelectionHandle(true);
  }

  /** A new press alone renders nothing: its count rides the next state shown. */
  const publishTouchGestures = (next: ScreencastTouchGestures): void => {
    if (
      next.menu === touchGestures.menu &&
      next.selection === touchGestures.selection &&
      next.drag === touchGestures.drag &&
      next.heldText === touchGestures.heldText
    )
      return;
    touchGestures = { ...next, gesture: touchGesture };
    listeners.onTouchGesturesChange(touchGestures);
  };

  /**
   * The host can no longer answer what it was sent: each copy waiting for an
   * answer failed. One still queued waits on, to leave or be dropped with its
   * queue (a reconnect that keeps the field sends it). `keepCuts` is for an arm
   * lost on a live stream: the page may have deleted what it cut, and the host
   * still answers with that text.
   */
  const failSentCopies = (keepCuts: boolean): void => {
    const failed = [...sentCopies].filter(
      ([, copy]) => !keepCuts || !copy.cuts,
    );
    for (const [key] of failed) sentCopies.delete(key);
    for (const [, copy] of failed) copy.fail();
  };

  /** The next touch the page gets closes the menu and the selection's UI. */
  const notePageTouchStart = (): void => {
    touchGesture += 1;
    releaseSelectionHandle(false);
    publishTouchGestures({ ...touchGestures, menu: null, selection: null });
  };

  /** The view the touch state was measured in is gone: nothing of it stays up. */
  const clearTouchGestures = (): void => {
    releaseSelectionHandle(false);
    pendingClears = 0;
    publishTouchGestures(NO_TOUCH_GESTURES);
  };

  /** Whether `revision` is the document the tile shows, now that it was named. */
  const noteTouchDocument = (revision: number): boolean => {
    if (touchDocument !== null && revision < touchDocument) return false;
    if (touchDocument !== null && revision > touchDocument)
      clearTouchGestures();
    touchDocument = revision;
    return true;
  };

  const noteTouchSelection = (
    selection: ScreencastTouchGestures["selection"],
  ): void => {
    // On the stream's order, every selection the host made before a
    // clear arrives ahead of the null that answers it.
    if (pendingClears > 0 || unsentClears.size > 0) {
      if (selection !== null) return;
      if (pendingClears > 0) pendingClears -= 1;
    }
    if (selection === null) releaseSelectionHandle(false);
    publishTouchGestures({ ...touchGestures, selection });
  };

  const noteTouchGestureFrame = (frame: TouchGestureFrame): void => {
    // A rect or point measured in a view the tile no longer shows would land
    // in the wrong place: such a frame is dropped.
    if (
      frame.kind !== "clipboardText" &&
      (frame.viewportEpoch !== viewportEpoch ||
        !noteTouchDocument(frame.documentRevision))
    )
      return;
    switch (frame.kind) {
      case "touchContextMenu":
        // A menu answers a long press made after every clear sent before it,
        // so no selection still on its way predates a clear. `null` is the
        // host taking the menu away, which needs no answer from here.
        if (frame.menu !== null) pendingClears = 0;
        publishTouchGestures({ ...touchGestures, menu: frame.menu });
        return;
      case "touchSelection":
        noteTouchSelection(frame.selection);
        return;
      case "touchDrag": {
        const {
          kind: _kind,
          hasBinaryPayload: _payload,
          viewportEpoch: _epoch,
          documentRevision: _document,
          phase,
          ...drag
        } = frame;
        // Dragging what was long-pressed closes its menu, as on Android.
        publishTouchGestures({
          ...touchGestures,
          menu: null,
          drag: phase === "end" ? null : drag,
        });
        return;
      }
      case "clipboardText": {
        // Only the copy this viewer asked for reaches its clipboard.
        const key = copyKey(frame.armEpoch, frame.seq);
        const copy = sentCopies.get(key);
        if (copy === undefined) return;
        sentCopies.delete(key);
        if (frame.text !== null) {
          copy.resolve(frame.text);
          return;
        }
        // Nothing was copied, or the host refused the frame.
        copy.fail();
        return;
      }
    }
  };

  const fingerOnFrame = (
    point: ScreencastClientPoint,
  ): { readonly normalizedX: number; readonly normalizedY: number } | null =>
    normalizedPointerPosition({
      clientX: point.clientX,
      clientY: point.clientY,
      surface: paintSurface(),
      frameSize,
      clampToEdge: true,
    })?.aim ?? null;

  /** Aimed as a pointer frame is: at the frame or epoch painted now. */
  const selectionHandleFrame = (
    which: ScreencastSelectionHandle,
    phase: TouchSelectionHandleInput["phase"],
    point: ScreencastClientPoint,
  ): TouchSelectionHandleInput | null => {
    const finger = fingerOnFrame(point);
    const token = correlationToken();
    if (finger === null || token === null) return null;
    const onVideo = captureMode === "video";
    return {
      kind: "touchSelectionHandle",
      phase,
      which,
      castSequence: onVideo ? null : token,
      viewportEpoch: onVideo ? token : null,
      normalizedX: finger.normalizedX,
      normalizedY: finger.normalizedY,
    };
  };

  /** What begins a hold on a handle at `point`, or null while none can begin. */
  const selectionHandleStart = (
    which: ScreencastSelectionHandle,
    point: ScreencastClientPoint,
  ): TouchSelectionHandleInput | null =>
    // One finger holds one handle: another's press on a handle is ignored.
    !readTouchGestures() ||
    activeArmEpoch === null ||
    inputAccess !== "all" ||
    heldSelectionHandle !== null ||
    touchGestures.selection === null
      ? null
      : selectionHandleFrame(which, "start", point);

  const beginTouchSelectionHandle = (
    which: ScreencastSelectionHandle,
    pointerId: number,
    point: ScreencastClientPoint,
  ): void => {
    const start = selectionHandleStart(which, point);
    if (start === null) return;
    window.addEventListener("pointerup", onHandleFingerLifted, true);
    window.addEventListener("pointercancel", onHandleFingerLifted, true);
    heldSelectionHandle = { which, pointerId, last: point };
    sendInput(start);
  };

  const moveTouchSelectionHandle = (
    pointerId: number,
    point: ScreencastClientPoint,
  ): void => {
    const held = heldSelectionHandle;
    if (held?.pointerId !== pointerId) return;
    held.last = point;
    const move = selectionHandleFrame(held.which, "move", point);
    if (move !== null) selectionHandleInput.schedule(move);
  };

  const endTouchSelectionHandle = (pointerId: number): void => {
    if (heldSelectionHandle?.pointerId === pointerId)
      releaseSelectionHandle(true);
  };

  /** Starts the clipboard write now, for the text the host answers `frame` with. */
  const startCopy = (frame: TouchMenuActionInput): void => {
    let withdrawn = false;
    const text = new Promise<string>((resolve, reject) => {
      unsentCopies.set(frame, {
        cuts: frame.action === "cut",
        resolve,
        fail: () => {
          reject(new Error("Nothing was copied."));
        },
        withdraw: () => {
          withdrawn = true;
          reject(new Error("The copy was withdrawn."));
        },
      });
    });
    // Once per copy: its write fails once, whatever ended it.
    writeClipboardTextWhenReady(text).catch((error: unknown) => {
      if (withdrawn) return;
      appLogger.warn("[screencast] touch menu copy failed", {
        error: error instanceof Error ? error.message : typeof error,
      });
      toast.error("Could not copy text");
    });
  };

  /**
   * A choice acts on the field as typed: behind typing still queued for it,
   * it waits in the field's queue and leaves after that typing, as a native
   * paste lands after the keys typed before it.
   */
  const sendTouchMenuAction = (frame: TouchMenuActionInput): void => {
    if (fieldQueueHolds())
      heldFieldActions.push({ kind: "input", input: frame });
    else sendInput(frame);
  };

  const chooseTouchMenuAction = (action: ScreencastTouchMenuAction): void => {
    if (!readTouchGestures()) return;
    publishTouchGestures({ ...touchGestures, menu: null });
    // A choice the page cannot take now neither reads nor writes the clipboard.
    if (activeArmEpoch === null || inputAccess !== "all") return;
    if (action === "paste") {
      // The host pastes into the current editable. A clipboard prompt can
      // outlive the press. Compare tokens when available so a fresh sample
      // of the same field, or a menu without a field sample, still works.
      const gesture = touchGesture;
      const armEpoch = activeArmEpoch;
      const navigation = navigationGeneration;
      const revision = touchDocument;
      const documentToken = textField?.documentToken;
      const targetToken = textField?.targetToken;
      const stillTargeted = (): boolean =>
        touchGesture === gesture &&
        activeArmEpoch === armEpoch &&
        navigationGeneration === navigation &&
        touchDocument === revision &&
        (revision === null ||
          textFocusDocument === null ||
          textFocusDocument <= revision) &&
        textField?.documentToken === documentToken &&
        textField?.targetToken === targetToken &&
        !typingNamesNoField();
      readClipboardText().then(
        (text) => {
          // Native Paste offers nothing to paste from an empty clipboard.
          if (text === "") return;
          if (
            !stillTargeted() ||
            inputAccess !== "all" ||
            activeDialog !== null ||
            !readTouchGestures()
          )
            return;
          if (text.length > BROWSER_CLIPBOARD_TEXT_MAX_LENGTH) {
            toast.error("Text is too long to insert at once.");
            return;
          }
          sendTouchMenuAction({ kind: "touchMenuAction", action, text });
        },
        () => toast.error("Could not read the clipboard."),
      );
      return;
    }
    const frame: TouchMenuActionInput = {
      kind: "touchMenuAction",
      action,
      text: null,
    };
    if (TOUCH_MENU_COPIES.has(action)) startCopy(frame);
    sendTouchMenuAction(frame);
  };

  const dismissTouchSelection = (): void => {
    if (!readTouchGestures() || touchGestures.selection === null) return;
    releaseSelectionHandle(false);
    publishTouchGestures({ ...touchGestures, selection: null });
    if (activeArmEpoch === null || inputAccess !== "all") return;
    const frame: TouchMenuActionInput = {
      kind: "touchMenuAction",
      action: "clearSelection",
      text: null,
    };
    unsentClears.add(frame);
    sendTouchMenuAction(frame);
  };

  /**
   * Menu choices the field's queue dropped never reach the host: a copy's
   * write gets no answer, and a clear no `touchSelection: null`.
   */
  const noteDroppedTouchMenuActions = (
    dropped: readonly TouchMenuActionInput[],
  ): void => {
    // A dropped Cut is typing the field lost, and is told as that.
    for (const frame of dropped) {
      unsentClears.delete(frame);
      const copy = takeUnsentCopy(frame);
      if (frame.action === "cut") copy?.withdraw();
      else copy?.fail();
    }
  };

  const releaseWaitsForDown = (input: ControllerInput): boolean => {
    if (input.kind !== "key" || input.frame.type !== "keyUp") return false;
    if (isMirroring() && transportHeld()) return true;
    return heldFieldActions.some(
      (action) =>
        action.kind === "input" &&
        action.input.kind === "key" &&
        action.input.frame.type === "rawKeyDown" &&
        action.input.identity === input.identity,
    );
  };

  // A wheel still waiting for its animation frame goes ahead of the discrete
  // input that follows it, on the same ordered paths.
  const sendInput = (input: ControllerInput): void => {
    if (!inputEnabled) {
      noteTouchMenuActionLeaving(input, null);
      return;
    }
    // A keyup can arrive outside the textarea after focus moved.
    const waitForDown = releaseWaitsForDown(input);
    if (
      waitForDown ||
      ((input.kind === "key" || input.kind === "insertText") &&
        fieldIsFocused() &&
        shouldBufferFieldAction())
    ) {
      if (!waitForDown && isOwedRelease(input))
        sendWireInput(input, inputChannel(input));
      else if (!dropsUnmirroredTyping(input)) {
        heldFieldActions.push({ kind: "input", input });
        publishFieldInput();
      }
      return;
    }
    sendUnheld(input);
  };

  /** Sends input now, after a wheel still waiting for its frame. */
  const sendUnheld = (input: ControllerInput): void => {
    moveInput.flush();
    const wheel = wheelInput.take();
    if (wheel !== null) sendWireInput(wheel, "input-reliable");
    sendWireInput(input, inputChannel(input));
  };

  /** Field edits and a mirrored field's keys keep the mux's order together. */
  const inputChannel = (
    input: ControllerInput,
  ): BrowserInputChannelLabel | null =>
    input.kind === "textEdit" ||
    (input.kind === "key" &&
      textField?.mode === "mirrored" &&
      isCoarsePointer())
      ? null
      : inputTransportLabel(wireFrame(input), readChannelTouch());

  const isMirroring = (): boolean =>
    isCoarsePointer() &&
    textFieldSupported &&
    textField?.mode === "mirrored" &&
    textField.targetToken !== null;

  const fieldIsFocused = (): boolean =>
    isCoarsePointer() && isKeyInput(document.activeElement);

  const transportHeld = (): boolean => !streamOpen || inputAccess === "none";

  /** Typed text waits, as during a drop, whenever the page cannot take it. */
  const textHeld = (): boolean => transportHeld() || inputAccess !== "all";

  const fieldTransportBlocked = (): boolean =>
    textHeld() || activeArmEpoch === null || !mirrorReadyToSend;

  const fieldReadPending = (): boolean =>
    fieldMirror
      .unacknowledged()
      .some(
        (operation) =>
          operation.kind === "textRead" && operation.editSeq <= lastSentEditSeq,
      );

  const fieldOutputBlocked = (): boolean =>
    fieldTransportBlocked() || fieldReadPending();

  // Before a normal grant, legacy typing belongs in pendingInput beside the
  // press that chose its target. A lost press must also discard its text.
  const shouldHoldFieldInput = (): boolean =>
    fieldIsFocused() && (isMirroring() ? fieldOutputBlocked() : textHeld());

  /**
   * A release the page is owed goes as soon as the connection can carry it:
   * neither a caret read nor text held back keeps a key down on the page.
   */
  const isOwedRelease = (input: ControllerInput): boolean =>
    input.kind === "key" &&
    input.frame.type === "keyUp" &&
    sentKeyDowns.has(input.identity) &&
    !transportHeld() &&
    activeArmEpoch !== null &&
    mirrorReadyToSend &&
    (fieldOutputBlocked() || liveTypingTimer !== null);

  const resumedStampOwed = (): boolean =>
    restampResumedKeys &&
    captureMode === "jpeg" &&
    presentedCastSequence() === null;

  const shouldBufferFieldAction = (): boolean =>
    fieldOutputBlocked() || heldFieldActions.length !== 0 || resumedStampOwed();

  /**
   * Whether the grant queue holds input the page must see in the order it
   * was made: anything but a scroll or a claim. A press or a navigation made
   * now waits behind it there (`inputIsHeld`).
   */
  const grantHoldsOrder = (): boolean =>
    pendingInput.some(
      (entry) => entry.kind !== "wheel" && entry.kind !== "claim",
    );

  /**
   * Whether typing made now waits behind input the grant queue holds, naming
   * no field, since a press there can move the page's focus. A scroll, a
   * claim and a native contact that can no longer tap
   * (`nativeContactIsPress`) cannot, and typing keeps no order with them: it
   * keeps its field and is admitted as if they were not there.
   */
  const typingWaitsForGrant = (): boolean =>
    pendingInput.some(
      (entry) =>
        entry.kind !== "wheel" &&
        entry.kind !== "claim" &&
        (entry.kind !== "touch" || nativeContactIsPress(entry.contact)),
    );

  /**
   * The one admission check for new typing. After a press that never reached
   * the page (`textTargetLost`), the person's target is unknown until input
   * that can move focus does (`movesFocusOnPage`). Every way typing enters
   * asks this before taking anything, a kept mirror included, and refuses
   * what is made and tells once. Typing made behind input the grant queue
   * holds is not refused here: it waits there, since input in it may be what
   * ends the loss, and is asked in its turn (`replayHeldInput`). Typing made
   * before the lost press is never asked: whether it still goes is its own
   * field's check.
   */
  const typingTargetLost = (): boolean =>
    textTargetLost && !typingWaitsForGrant();

  /**
   * K13, the one answer to whether the page's focus may have moved since the
   * mirrored field's last sample. It opens when a press lands, or a Tab or a
   * navigation command goes to the page, and closes on the answer to the
   * probe read of that field sent behind it (`probeFocus`), made again when
   * a refusal, a reset of the arm or a new stream may leave it unanswered.
   * The tab's one input path applies the read after the input, so its answer
   * and every sample after it postdate the input. A lost press opens
   * nothing: the target is unknown until input that can move focus reaches
   * the page (`typingTargetLost`).
   * While it is open and the stream is down, typing names no field and
   * cannot be sent, so it is told (`refusesUnchecked`): the input that
   * opened it went under an arm since lost, so a draft bound to the old
   * field could land in one the person left.
   */
  const focusMayHaveMoved = (): boolean => focusWindow !== null;

  /**
   * Whether typing made now names no field: behind a press held for the
   * grant, or while focus may have moved. It leaves in the grant queue's
   * order, behind what was made before it, and reaches whatever is focused
   * when it lands.
   */
  const typingNamesNoField = (): boolean =>
    typingWaitsForGrant() || focusMayHaveMoved();

  /** A window only while a field is mirrored: with none, typing names none. */
  const openFocusWindow = (): void => {
    focusWindow = isMirroring() ? { kind: "open" } : null;
  };

  /**
   * The one read of a window whose input has gone whole: it names the
   * mirrored field, predicts nothing, and is only ever a read. It is made
   * only when it can go at once, behind all of the field's earlier work, so
   * it never waits unsent where a retirement could draft it, a cut could
   * drop it or a redial could replay it. Until then the window stays owed,
   * and every release asks again (`settleTyping`). Whether the page applies
   * it or refuses it, its answer says which field is focused now; a refusal
   * tells nothing.
   */
  const probeFocus = (): void => {
    if (
      focusWindow?.kind !== "owed" ||
      !isMirroring() ||
      mirrorValue === null ||
      fieldTransportBlocked() ||
      fieldQueueHolds()
    )
      return;
    const probe = fieldMirror.read(mirrorValue, mirrorValue, mirrorWindowStart);
    if (probe === null) return;
    focusWindow = { kind: "probing", seq: probe.editSeq };
    lastSentEditSeq = probe.editSeq;
    sendWireInput(probe, inputChannel(probe));
  };

  /**
   * An answer settles only the probe that was on the wire when it arrived
   * (`outstanding`, taken on entry to the sample's handling): a window opened
   * or probed while handling it waits for a later answer, since a declined
   * resume or a refusal restarts the numbering the new probe takes. The
   * answer closes the window; a probe the page dropped behind an earlier
   * refusal is owed again.
   */
  const settleFocusWindow = (
    frame: TextField,
    outstanding: FocusWindow | null,
  ): void => {
    if (outstanding?.kind !== "probing" || focusWindow !== outstanding) return;
    const { seq } = outstanding;
    if (frame.appliedSeq >= seq || frame.refusedSeq === seq) {
      focusWindow = null;
      return;
    }
    if (frame.refusedSeq === null) return;
    focusWindow = { kind: "owed" };
    probeFocus();
  };

  /** Whether the field's queue holds input, or an operation not yet sent. */
  const fieldQueueHolds = (): boolean =>
    heldFieldActions.length !== 0 ||
    fieldMirror
      .unacknowledged()
      .some((operation) => operation.editSeq > lastSentEditSeq);

  /**
   * Whether a press or a navigation made now waits behind input made before
   * it, in the grant queue, rather than leaving at once.
   */
  const inputIsHeld = (): boolean => fieldQueueHolds() || grantHoldsOrder();

  /*
   * Typing that has not reached the page waits only in `typingPlaces`. It
   * leaves only through `settleTyping`, and `unsentDraft` reads it. Each drop
   * counts what it removes before removing it and tells once. Navigation and
   * the release of a key the page was told is down always stay.
   */

  /**
   * Input that can change the page's text, a paste or a cut included: an
   * arrow or a modifier cannot.
   */
  const typesText = (input: ControllerInput): boolean =>
    input.kind === "insertText" ||
    (input.kind === "touchMenuAction" &&
      (input.text !== null || input.action === "cut")) ||
    (input.kind === "key" &&
      input.frame.type !== "keyUp" &&
      keyChangesText(input.frame.key));

  /** Typing that could not reach the page is told until the next input. */
  const tellTypingDropped = (): void => publishField(true, false);

  /**
   * The one admission decision for typing that nothing will check when input
   * returns: while an open stream cannot take text (held, limited to
   * navigation, or lost and redialling) or a page dialog is open, it is not
   * taken where it is made. Only a mirrored field's typing, checked by its
   * field identity, is held instead, as its draft and never as a key
   * (`refuseFieldKey`); a page dialog refuses the draft too. Typing made
   * before the first stream opens goes once it does.
   */
  const refusesUnchecked = (): boolean =>
    activeDialog !== null ||
    (textHeld() &&
      (streamOpen ||
        inputAccess !== "all" ||
        fieldMirror.awaitsNewSubscription()));

  /**
   * Text with no field to wait for that cannot go even while the page takes
   * text: before the grant, a same-URL reload that can report loading both
   * before and after committing the new document could carry it across that
   * boundary on a peer that cannot check the presented frame.
   */
  const losesTextTarget = (): boolean => activeArmEpoch === null && navLoading;

  /** Whether typing the page did not take still asks for a claim. */
  const droppedTypingClaims = (): boolean =>
    inputAccess === "all" && activeArmEpoch === null && activeDialog === null;

  /**
   * Refuses such typing for a focused field with no mirror. A key that
   * changes no text keeps its place, and the release of a key the page saw
   * pressed, or will, still goes.
   */
  const dropsUnmirroredTyping = (input: ControllerInput): boolean => {
    if (isMirroring() || !refusesUnchecked()) return false;
    if (input.kind === "key" && input.frame.type === "keyUp")
      return !sentKeyDowns.has(input.identity) && !releaseWaitsForDown(input);
    if (!typesText(input)) return false;
    tellTypingDropped();
    return true;
  };

  const isNavigationFrame = (
    frame: ControllerInput,
  ): frame is ScreencastNavInput =>
    frame.kind === "navigate" ||
    frame.kind === "goBack" ||
    frame.kind === "goForward" ||
    frame.kind === "reload";

  const fieldHoldsFocusChange = (): boolean =>
    heldFieldActions.some(
      (action) => action.kind === "input" && movesFocusOnPage(action.input),
    );

  const hasQueuedNavigation = (): boolean =>
    heldFieldActions.some(
      (action) => action.kind === "input" && isNavigationFrame(action.input),
    );

  /** Whether a navigation made here has yet to be sent. */
  const navigationWaits = (): boolean =>
    hasQueuedNavigation() || pendingInput.some((entry) => entry.kind === "nav");

  /**
   * An edge: the page stops taking text (access, a lost arm, a page dialog),
   * the field is let go of (`discarded`), or the text target can change
   * (`retarget`, which keeps typing that carries its own identity). Every
   * place is retired there, whatever is open, except a mirrored field's
   * numbered draft, which stays while its field does. The other word reasons
   * name a word's own target (withdrawn, ended, overflow) and retire that
   * word alone, and `overtaken` passes the undecided key alone.
   */
  const isEdge = (why: TypingRetirement): boolean =>
    why.kind === "word"
      ? why.why === "dialog" || why.why === "discarded"
      : why.kind !== "overtaken";

  /**
   * The held presses whose own read `named` takes. A press is its character,
   * whose read follows it, and the last down of that key before it; another
   * press of the same key is not one of them. Enter has no character: its
   * read follows its down.
   */
  const heldPresses = (
    named: (seq: number) => boolean,
  ): ReadonlySet<HeldFieldAction> => {
    const kept = new Set<HeldFieldAction>();
    for (const [index, action] of heldFieldActions.entries()) {
      const read = heldFieldActions.at(index + 1);
      if (
        action.kind !== "input" ||
        action.input.kind !== "key" ||
        read?.kind !== "edit" ||
        !named(read.seq)
      )
        continue;
      const { identity, frame } = action.input;
      if (frame.type === "rawKeyDown" && frame.key === "Enter") {
        kept.add(action);
        continue;
      }
      if (frame.type !== "char") continue;
      const down = heldFieldActions
        .slice(0, index)
        .findLast(
          (earlier) =>
            earlier.kind === "input" &&
            earlier.input.kind === "key" &&
            earlier.input.frame.type === "rawKeyDown" &&
            earlier.input.identity === identity,
        );
      kept.add(action);
      if (down !== undefined) kept.add(down);
    }
    return kept;
  };

  /**
   * Drops the field's held typing from `from` on: text, keys (only those
   * that change text when `textOnly`) and, unless `textOnly`, the places of
   * numbered operations. Answers whether text-changing input went, other
   * than presses whose text the draft keeps (`applied`).
   */
  const dropHeldTyping = (
    from: number,
    textOnly: boolean,
    applied: ReadonlySet<HeldFieldAction>,
  ): boolean => {
    // A different field on the same arm still owes releases for sent keys.
    const owed = new Set(sentKeyDowns);
    const losesText = (action: HeldFieldAction): boolean =>
      action.kind === "input" &&
      typesText(action.input) &&
      !applied.has(action);
    let lost = false;
    const held = heldFieldActions;
    heldFieldActions = held.filter((action, index) => {
      if (action.kind !== "input") return textOnly || index < from;
      const { input } = action;
      if (input.kind === "key" && input.frame.type === "keyUp")
        return owed.delete(input.identity) || index < from;
      const keeps =
        index < from ||
        isNavigationFrame(input) ||
        (textOnly && !typesText(input));
      if (!keeps && losesText(action)) lost = true;
      if (input.kind !== "key") return keeps;
      if (keeps && input.frame.type === "rawKeyDown") owed.add(input.identity);
      if (!keeps && !owed.has(input.identity))
        forwardedKeyDowns.delete(input.identity);
      return keeps;
    });
    if (from === 0 && !textOnly) restampResumedKeys = false;
    noteDroppedTouchMenuActions(
      held.flatMap((action) =>
        action.kind === "input" &&
        action.input.kind === "touchMenuAction" &&
        !heldFieldActions.includes(action)
          ? [action.input]
          : [],
      ),
    );
    return lost;
  };

  /**
   * Where the held typing made from field operation `seq` on starts. Every
   * held input was made after the work already sent, and an operation not
   * yet sent holds its own place.
   */
  const heldPlaceOf = (seq: number): number =>
    Math.max(
      0,
      heldFieldActions.findIndex(
        (action) => action.kind === "edit" && action.seq === seq,
      ),
    );

  /** Where nothing waits for the page any more: its first read or wait. */
  const heldDeparture = (): number => {
    const read = fieldMirror.firstReadSeq();
    const waitAt = heldFieldActions.findIndex(
      (action) => action.kind === "wait",
    );
    const readAt = read === null ? heldFieldActions.length : heldPlaceOf(read);
    return waitAt < 0 ? readAt : Math.min(waitAt, readAt);
  };

  const cutHeldTyping = (from: TypingCut): boolean => {
    let at = 0;
    if (from.kind === "from") at = heldPlaceOf(from.seq);
    else if (from.kind === "departure") at = heldDeparture();
    else if (from.kind === "held") at = from.at;
    return at < heldFieldActions.length && dropHeldTyping(at, false, new Set());
  };

  /**
   * How far the held typing runs as plain letters the page can take at its
   * own caret (`TextFieldMirror.plainInsertion`), with what waits for them,
   * the Shift pressed for them, and their releases: the place of the first
   * other key or operation, and the first numbered operation held from there
   * (`carry.before`). Only a field still focused on the live arm carries
   * typing on: elsewhere nothing carries, from the start.
   */
  const plainHeldRun = (): {
    readonly at: number;
    readonly carry: FieldCarry | null;
  } => {
    if (!fieldIsFocused() || activeArmEpoch === null)
      return { at: 0, carry: null };
    const plain = (seq: number): boolean => fieldMirror.plainInsertion(seq);
    const presses = heldPresses(plain);
    // A Shift goes with the plain letter it was pressed for, and with
    // nothing else.
    const shiftsLetter = (index: number): boolean => {
      const next = heldFieldActions
        .slice(index + 1)
        .find((action) => action.kind !== "wait" && !pressesShift(action));
      return next !== undefined && presses.has(next);
    };
    const at = heldFieldActions.findIndex(
      (action, index) =>
        action.kind !== "wait" &&
        !presses.has(action) &&
        !(action.kind === "edit" && plain(action.seq)) &&
        !(pressesShift(action) && shiftsLetter(index)) &&
        !(
          action.kind === "input" &&
          action.input.kind === "key" &&
          action.input.frame.type === "keyUp"
        ),
    );
    if (at < 0) return { at: heldFieldActions.length, carry: { before: null } };
    const slot = heldFieldActions
      .slice(at)
      .find((action) => action.kind === "edit");
    return {
      at,
      carry: { before: slot?.kind === "edit" ? slot.seq : null },
    };
  };

  /**
   * No key waits as itself across an edge, a mirrored field's included: what
   * the field applied stays in its draft, and the rest is dropped. Releases
   * owed for sent downs, and keys that change no text, keep their place.
   */
  const retireHeldTyping = (why: TypingRetirement): boolean => {
    if (!isEdge(why)) return false;
    // Before any sample names a field, a key that changes no text names none
    // either: the edge retires it with the text, or the first sample would
    // send it to the field it names (`takeKeptInput`).
    if ((why.kind === "arm" && !why.keepsField) || textField === null)
      return dropHeldTyping(0, false, new Set());
    const drafted = isMirroring()
      ? fieldMirror.draftReads(lastSentEditSeq)
      : new Set<number>();
    // The draft keeps the text of presses whose read became a text edit.
    return dropHeldTyping(
      0,
      true,
      heldPresses((seq) => drafted.has(seq)),
    );
  };

  const cutFieldOperations = (from: TypingCut): boolean => {
    // A failed check has already cut the mirror's own chain.
    if (from.kind === "from" || from.kind === "held") return false;
    return from.kind === "departure"
      ? fieldMirror.abandonReads(lastSentEditSeq)
      : fieldMirror.dropUnsent(lastSentEditSeq);
  };

  const retireFieldOperations = (why: TypingRetirement): boolean =>
    why.kind === "arm" &&
    !why.keepsField &&
    fieldMirror.dropUnsent(lastSentEditSeq);

  /** Text and text-changing keys held for the grant: nothing names their target. */
  const isGrantTyping = (entry: PendingInput): boolean =>
    entry.kind === "text" ||
    (entry.kind === "key" && keyChangesText(entry.down.key));

  /**
   * Whether any of these held words would leave text on the page if it went
   * now: a word's last held operation decides, so a word the person erased
   * or cancelled leaves none.
   */
  const wordsLeaveText = (entries: readonly PendingInput[]): boolean => {
    const leaves = new Map<string, boolean>();
    for (const entry of entries) {
      if (entry.kind !== "composition") continue;
      const { operation, compositionId } = entry.frame;
      leaves.set(
        `${entry.armEpoch}:${compositionId}`,
        operation.kind !== "cancel" && operation.text !== "",
      );
    }
    return [...leaves.values()].some(Boolean);
  };

  /** Whether `word` is the one `scope` names; `null` names every word. */
  const inScope = (word: WordScope, scope: WordScope | null): boolean =>
    scope === null ||
    (word.armEpoch === scope.armEpoch &&
      word.compositionId === scope.compositionId &&
      word.targetToken === scope.targetToken);

  const wordOf = (mirror: MirroredComposition): WordScope => ({
    armEpoch: mirror.armEpoch,
    compositionId: mirror.compositionId,
    targetToken: mirror.target.targetToken,
  });

  /**
   * Whether `why` retires this entry of the grant queue: the desktop words'
   * operations at every edge but another word's and a change of target,
   * which they survive until the host withdraws theirs. Text and
   * text-changing keys there name no field (`typingNamesNoField`) when they
   * are behind a press held for the grant (`startsPress`), or while focus may
   * have moved, so only an edge that can change the document, lose the
   * press they follow, or let the keyboard go drops them: not a change of
   * field, nor a URL changed in place. They share the fate of that press:
   * one dropped unsent is a lost press, and what is behind it is refused in
   * its turn (`typingTargetLost`). Typing held with no press ahead of it was
   * typed for the field focused then, and is retired at every edge.
   */
  const retiresFromGrant = (
    entry: PendingInput,
    why: TypingRetirement,
    followsPress: boolean,
  ): boolean => {
    if (entry.kind !== "composition")
      return (
        isEdge(why) &&
        isGrantTyping(entry) &&
        !(
          why.kind === "retarget" &&
          (why.why === "field" || why.why === "urlUpdated") &&
          (followsPress || focusMayHaveMoved())
        )
      );
    if (sparesDesktopWords(why)) return false;
    if (why.kind !== "word") return true;
    const { compositionId, targetToken } = entry.frame;
    const word = { armEpoch: entry.armEpoch, compositionId, targetToken };
    return inScope(word, why.scope);
  };

  /**
   * Drops from the grant queue what can no longer reach the page, with the
   * releases of dropped keys: a release there is only ever for a key held
   * with it. The open word tells for itself (`retireDesktopWord`).
   */
  const retireGrantTyping = (why: TypingRetirement): boolean => {
    const released = new Set<string>();
    const dropped: PendingInput[] = [];
    const openWord = openComposition?.mirror?.compositionId;
    let followsPress = false;
    pendingInput = pendingInput.flatMap((entry): PendingInput[] => {
      if (entry.kind === "keyUp")
        return released.delete(entry.identity) ? [] : [entry];
      const retires = retiresFromGrant(entry, why, followsPress);
      followsPress ||= startsPress(entry);
      if (!retires) return [entry];
      if (entry.kind === "key") released.add(entry.identity);
      if (
        entry.kind !== "composition" ||
        entry.frame.compositionId !== openWord
      )
        dropped.push(entry);
      return why.kind === "retarget" &&
        (why.why === "navigated" || why.why === "urlUpdated")
        ? [{ kind: "claim" }]
        : [];
    });
    return dropped.some(isGrantTyping) || wordsLeaveText(dropped);
  };

  const dropPendingKey = (): boolean => {
    if (pendingKey === null) return false;
    setPendingKey(null);
    return true;
  };

  /**
   * A paste, a navigation or a refused press comes before the waiting key's
   * own input: the key is left unsent, and told.
   */
  const leaveWaitingKey = (): void => {
    if (settleTyping({ kind: "retire", why: { kind: "overtaken" } }))
      tellTypingDropped();
  };

  /**
   * A word for a field with no mirror is voided, so its end types nothing
   * and tells, when the page stops taking text, the arm goes, a page dialog
   * opens, the page's field lets go of it or the field changes. One dropped
   * before its end tells here, when it has text past what a press already
   * committed of it. A press commits it ahead of itself instead.
   */
  const retireLegacyWord = (why: TypingRetirement): boolean => {
    if (
      isMirroring() ||
      !composing ||
      mirrorComposing ||
      openComposition?.mirror ||
      !isEdge(why) ||
      (why.kind === "retarget" && why.why === "press")
    )
      return false;
    if (compositionVoidedBy === null) invalidateLegacyTextTarget("displaced");
    const lost =
      dropsLegacyWordNow(why) &&
      openComposition !== null &&
      addedToComposition(localCompositionValue(openComposition).text) !== "";
    // The caller tells; what the rest of this word types tells nothing more.
    if (lost) wordLossTold = true;
    return lost;
  };

  /**
   * Whether `why` drops such a word before its end: the field was let go of
   * or changed, or the arm went with no keyboard composing on.
   */
  const dropsLegacyWordNow = (why: TypingRetirement): boolean =>
    (why.kind === "word" && why.why === "discarded") ||
    (why.kind === "arm" && !why.keepsWord) ||
    (why.kind === "retarget" && why.why === "field");

  /**
   * Whether `why` leaves a desktop word and its held operations to their own
   * target: a change of target, which they survive until the host withdraws
   * theirs, and the undecided key being passed.
   */
  const sparesDesktopWords = (why: TypingRetirement): boolean =>
    why.kind === "retarget" || why.kind === "overtaken";

  /**
   * A mark of this word on the page is cancelled at once on an open stream,
   * whatever the access, held included: the cancel types nothing and ends
   * only this word, and is never kept for later. A page dialog, a lost stream
   * and a replaced arm have the host cancel it.
   */
  const cancelMarkOnPage = (mirror: MirroredComposition): void => {
    if (
      mirror.phase !== "marked" ||
      activeArmEpoch !== mirror.armEpoch ||
      !streamOpen ||
      activeDialog !== null
    )
      return;
    sendInput({
      kind: "composition",
      ...mirror.target,
      compositionId: mirror.compositionId,
      operation: { kind: "cancel" },
    });
  };

  /**
   * A desktop word whose way to the page goes is not taken from then on, and
   * a mark it left is cancelled. On the access edge or across a reconnect it
   * lives to its own end, which tells; otherwise it is dropped now and tells
   * here when it has text, unless the host ended it. A change of target
   * leaves it to its own target, which the host withdraws.
   */
  const retireDesktopWord = (why: TypingRetirement): boolean => {
    const open = openComposition;
    const mirror = open?.mirror ?? null;
    if (
      open === null ||
      mirror === null ||
      sparesDesktopWords(why) ||
      (why.kind === "word" && !inScope(wordOf(mirror), why.scope))
    )
      return false;
    if (
      why.kind === "access" ||
      (why.kind === "word" &&
        (why.why === "withdrawn" ||
          why.why === "overflow" ||
          why.why === "discarded"))
    )
      cancelMarkOnPage(mirror);
    mirror.phase = "retired";
    const droppedNow =
      why.kind === "word"
        ? why.why !== "ended"
        : why.kind === "arm" && !why.keepsWord;
    return droppedNow && localCompositionValue(open).text !== "";
  };

  const noTyping = (): boolean => false;

  // In this order: the field's held keys find their places before the
  // operations they follow are cut.
  const typingPlaces: readonly TypingPlace[] = [
    // Keys and text held for the focused field, in order with the places of
    // the numbered operations. A field with no mirror cannot check them.
    {
      retire: retireHeldTyping,
      cut: cutHeldTyping,
      holdsText: () =>
        heldFieldActions.some(
          (action) => action.kind === "input" && typesText(action.input),
        ),
    },
    // The field's numbered operations: its draft, checked by field identity.
    {
      retire: retireFieldOperations,
      cut: cutFieldOperations,
      holdsText: () =>
        isMirroring() && fieldMirror.hasUnsentTyping(lastSentEditSeq),
    },
    // Text, keys and desktop word operations held for the grant.
    {
      retire: retireGrantTyping,
      cut: noTyping,
      holdsText: () =>
        pendingInput.some(isGrantTyping) || wordsLeaveText(pendingInput),
    },
    // A printable key waiting for what its keystroke did; never sent, so the
    // page is owed no release.
    {
      retire: (why) =>
        (isEdge(why) || why.kind === "overtaken") && dropPendingKey(),
      cut: dropPendingKey,
      holdsText: () => pendingKey !== null,
    },
    // A word for a field with no mirror, typed with `commitText` at its end.
    { retire: retireLegacyWord, cut: noTyping, holdsText: noTyping },
    // An open desktop word; its held operations are the grant queue's.
    { retire: retireDesktopWord, cut: noTyping, holdsText: noTyping },
  ];

  /**
   * The one exit for held typing: nothing leaves a typing place, sent,
   * turned into a checked edit or dropped, except through here. What it does
   * with what is still unsent depends on where that would now go:
   * - `release`: to the target it was typed for, in the order it was made:
   *   the field's queue first, then an owed probe (`probeFocus`), then the
   *   grant queue, which goes only while the field's queue is empty
   *   (`flushPendingInput`). What is typed after input the grant queue holds
   *   joins it there (`typingWaitsForGrant`), so that is the order it was
   *   made in; a key's release follows its key.
   * - `retire`: nowhere it was meant for. The page stopped taking text, or
   *   its target can change (K6): what carries no identity goes, told once
   *   if it held text, and a predicted key's read turns into its checked
   *   edit; what carries one stays until its own check fails.
   * - `cut`: after work the page did not confirm.
   * Answers whether retiring or cutting dropped typing, which the caller
   * tells; a release tells its own drops.
   */
  const settleTyping = (exit: TypingExit): boolean => {
    switch (exit.kind) {
      case "release":
        sendFieldEdits();
        sendHeldLettersAhead();
        probeFocus();
        flushPendingInput();
        publishFieldInput();
        return false;
      case "retire":
        return typingPlaces.reduce(
          (lost, place) => place.retire(exit.why) || lost,
          false,
        );
      case "cut":
        return typingPlaces.reduce(
          (lost, place) => place.cut(exit.from) || lost,
          false,
        );
    }
  };

  const needsResumedStamp = (input: ControllerInput): input is ResolvedKey =>
    restampResumedKeys && input.kind === "key" && input.frame.type !== "keyUp";

  /** Whether the held action at `index` is the press of a key with a text. */
  const startsLetter = (
    held: readonly HeldFieldAction[],
    index: number,
  ): boolean => {
    const press = held.at(index);
    const char = held.at(index + 1);
    return (
      press?.kind === "input" &&
      press.input.kind === "key" &&
      press.input.frame.type === "rawKeyDown" &&
      char?.kind === "input" &&
      char.input.kind === "key" &&
      char.input.frame.type === "char"
    );
  };

  /**
   * Whether the held action at `index` stays: a wait for an answer still out,
   * or a letter the host has no room for in this second.
   */
  const heldActionStays = (
    held: readonly HeldFieldAction[],
    index: number,
    pendingBySequence: ReadonlyMap<number, TextFieldOperation>,
  ): boolean => {
    const action = held.at(index);
    if (action?.kind === "wait") return pendingBySequence.has(action.seq);
    if (!startsLetter(held, index)) return false;
    if (
      action?.kind === "input" &&
      action.input.kind === "key" &&
      pacedDowns.has(action.input.frame)
    )
      return liveLetterWaits(action.input.identity);
    return heldLetterWaits();
  };

  const numberHeldCharacter = (
    input: ResolvedKey,
    held: readonly HeldFieldAction[],
    index: number,
    pendingBySequence: ReadonlyMap<number, TextFieldOperation>,
  ): ResolvedKey => {
    const down = held.at(index - 1);
    const edit = held.at(index + 1);
    if (
      index > 0 &&
      down?.kind === "input" &&
      down.input.kind === "key" &&
      down.input.frame.type === "rawKeyDown" &&
      down.input.identity === input.identity &&
      edit?.kind === "edit" &&
      edit.seq === lastSentEditSeq + 1 &&
      pendingBySequence.get(edit.seq)?.kind === "textRead" &&
      fieldMirror.plainInsertion(edit.seq)
    ) {
      const key = {
        identity: input.identity,
        down: down.input.frame,
        char: input.frame,
      };
      lettersAhead.push({ key, editSeq: edit.seq, release: null });
      return { ...input, frame: { ...input.frame, editSeq: edit.seq } };
    }

    return input;
  };

  const heldInputToSend = (
    original: ControllerInput,
    held: readonly HeldFieldAction[],
    index: number,
    pendingBySequence: ReadonlyMap<number, TextFieldOperation>,
  ): ControllerInput | null => {
    let input = original;
    if (needsResumedStamp(input)) {
      const sequence = presentedCastSequence();
      if (captureMode === "jpeg" && sequence === null) {
        return null;
      }
      const { typing: _typing, ...resumed } = input.frame;
      input = {
        ...input,
        frame: {
          ...resumed,
          castSequence: captureMode === "video" ? undefined : sequence,
        },
      };
    }
    if (
      input.kind === "key" &&
      input.frame.type === "char" &&
      readNumberedKeys() &&
      isMirroring()
    ) {
      return numberHeldCharacter(input, held, index, pendingBySequence);
    }
    return input;
  };

  const flushHeldFieldActions = (
    pendingBySequence: ReadonlyMap<number, TextFieldOperation>,
    sendEdit: (edit: TextFieldOperation) => void,
  ): boolean => {
    const held = heldFieldActions;
    heldFieldActions = [];
    for (const [index, action] of held.entries()) {
      if (fieldOutputBlocked()) {
        if (action.kind === "input" && isOwedRelease(action.input)) {
          sendWireInput(action.input, inputChannel(action.input));
          continue;
        }
        heldFieldActions.push(...held.slice(index));
        return false;
      }
      if (heldActionStays(held, index, pendingBySequence)) {
        heldFieldActions.push(...held.slice(index));
        return false;
      }
      if (action.kind === "input") {
        const input = heldInputToSend(
          action.input,
          held,
          index,
          pendingBySequence,
        );
        if (input === null) {
          heldFieldActions.push(...held.slice(index));
          return false;
        }
        if (action.input.kind === "key") pacedDowns.delete(action.input.frame);
        sendInput(input);
      } else if (action.kind === "edit") {
        const edit = pendingBySequence.get(action.seq);
        if (edit !== undefined) sendEdit(edit);
      }
    }
    if (captureMode !== "jpeg" || presentedCastSequence() !== null)
      restampResumedKeys = false;
    return true;
  };

  const sendFieldEdits = (): void => {
    if (fieldOutputBlocked()) return;
    if (textField !== null) validateHeldEdits(textField);
    const pending = fieldMirror.unacknowledged();
    const pendingBySequence = new Map(
      pending.map((edit) => [edit.editSeq, edit]),
    );
    const firstHeldEdit = heldFieldActions.find(
      (action) => action.kind === "edit",
    );
    const sendEdit = (edit: TextFieldOperation): void => {
      if (edit.editSeq <= lastSentEditSeq) return;
      sendInput(edit);
      lastSentEditSeq = edit.editSeq;
    };
    for (const edit of pending) {
      if (firstHeldEdit?.kind === "edit" && edit.editSeq >= firstHeldEdit.seq)
        break;
      if (fieldOutputBlocked()) return;
      sendEdit(edit);
    }
    if (!flushHeldFieldActions(pendingBySequence, sendEdit)) return;
    for (const edit of pending) {
      if (fieldOutputBlocked()) return;
      sendEdit(edit);
    }
  };

  const canNumberLetter = (): boolean =>
    readNumberedKeys() &&
    isMirroring() &&
    !fieldTransportBlocked() &&
    !resumedStampOwed();

  /**
   * Whether a plain letter may leave while operations before it are
   * unanswered: all of those are plain insertions, after which the page's
   * caret stands behind the text the person saw, and the host drops the
   * letter should one of them be refused. Anything else waits for every
   * answer, since it was made against a caret the page has not confirmed.
   */
  const letterMayGoAhead = (): boolean => {
    if (!canNumberLetter()) return false;
    const unanswered = fieldMirror
      .unacknowledged()
      .filter((operation) => operation.editSeq <= lastSentEditSeq);
    return (
      unanswered.length !== 0 &&
      unanswered.length <
        (readLongTyping()
          ? MAX_UNANSWERED_LONG_TYPING
          : MAX_UNANSWERED_FIELD_OPERATIONS) &&
      unanswered.every(({ editSeq }) => fieldMirror.plainInsertion(editSeq))
    );
  };

  const sendLetter = (
    key: LetterKey,
    read: TextFieldRead,
    ahead: boolean,
  ): void => {
    const { identity } = key;
    const { editSeq } = read;
    // A first down may be refused just before the charge window rolls
    // over. Its character can still arrive. Only a dependent down needs
    // the number that prevents it passing an earlier refusal.
    sendUnheld({
      kind: "key",
      identity,
      frame: ahead ? { ...key.down, editSeq } : key.down,
    });
    sendUnheld({ kind: "key", identity, frame: { ...key.char, editSeq } });
    sendWireInput(read, inputChannel(read));
    lastSentEditSeq = editSeq;
    highestPhysicalEdit = Math.max(highestPhysicalEdit, editSeq);
    lettersAhead.push({ key, editSeq, release: null });
  };

  /**
   * The letter first in the held typing, behind nothing but waits for
   * operations already sent, and how many held actions it is.
   */
  const firstHeldLetter = (): {
    readonly key: LetterKey;
    readonly read: TextFieldRead;
    readonly actions: number;
  } | null => {
    const at = heldFieldActions.findIndex(
      (action) => action.kind !== "wait" || action.seq > lastSentEditSeq,
    );
    if (at < 0) return null;
    const down = heldFieldActions.at(at);
    const char = heldFieldActions.at(at + 1);
    const edit = heldFieldActions.at(at + 2);
    if (
      down?.kind !== "input" ||
      down.input.kind !== "key" ||
      down.input.frame.type !== "rawKeyDown" ||
      char?.kind !== "input" ||
      char.input.kind !== "key" ||
      char.input.frame.type !== "char" ||
      edit?.kind !== "edit" ||
      edit.seq !== lastSentEditSeq + 1 ||
      !fieldMirror.plainInsertion(edit.seq)
    )
      return null;
    const read = fieldMirror
      .unacknowledged()
      .find((operation) => operation.editSeq === edit.seq);
    if (read?.kind !== "textRead") return null;
    return {
      key: {
        identity: down.input.identity,
        down: down.input.frame,
        char: char.input.frame,
      },
      read,
      actions: at + 3,
    };
  };

  /**
   * Held letters go ahead as new ones do: one late answer in a fast run
   * would otherwise leave the rest of it to go one letter per answer. They go
   * no faster than the host takes them (`heldLetterWaits`).
   */
  const sendHeldLettersAhead = (): void => {
    while (letterMayGoAhead()) {
      const letter = firstHeldLetter();
      if (letter === null) return;
      if (
        pacedDowns.has(letter.key.down)
          ? liveLetterWaits(letter.key.identity)
          : heldLetterWaits()
      )
        return;
      heldFieldActions = heldFieldActions.slice(letter.actions);
      // A later recovery of this key uses the held budget.
      pacedDowns.delete(letter.key.down);
      sendLetter(letter.key, letter.read, true);
      const release = heldFieldActions.at(0);
      if (release?.kind === "input" && isOwedRelease(release.input)) {
        heldFieldActions = heldFieldActions.slice(1);
        sendWireInput(release.input, inputChannel(release.input));
      }
    }
  };

  const readMirrorControl = (input: ScreencastTextControl): TextFieldValue => ({
    text: input.value,
    selectionStart: input.selectionStart,
    selectionEnd: input.selectionEnd,
    composingStart: mirrorValue?.composingStart ?? null,
    composingEnd: mirrorValue?.composingEnd ?? null,
  });

  const cancelFieldSelection = (): void => {
    if (selectionFrame !== null) cancelAnimationFrame(selectionFrame);
    selectionFrame = null;
    pendingSelection = null;
  };

  const flushFieldSelection = (): void => {
    const selection = pendingSelection;
    cancelFieldSelection();
    if (
      selection === null ||
      textField === null ||
      mirrorValue === null ||
      mirrorComposing
    )
      return;
    // A caret moved while typing names no field, or after a lost press, is
    // not this field's.
    if (typingNamesNoField() || typingTargetLost()) {
      keyInput()?.setSelectionRange(
        mirrorValue.selectionStart,
        mirrorValue.selectionEnd,
      );
      return;
    }
    const operation = fieldMirror.select(
      mirrorWindowStart + selection.start,
      mirrorWindowStart + selection.end,
      mirrorValue,
      mirrorWindowStart,
    );
    if (operation === null) return;
    mirrorValue = {
      ...mirrorValue,
      selectionStart: selection.start,
      selectionEnd: selection.end,
    };
    if (shouldBufferFieldAction())
      heldFieldActions.push({ kind: "edit", seq: operation.editSeq });
    settleTyping({ kind: "release" });
  };

  const queueFieldSelection = (input: ScreencastTextControl): void => {
    if (
      !inputEnabled ||
      !isMirroring() ||
      mirrorComposing ||
      mirrorValue === null ||
      input.value !== mirrorValue.text
    )
      return;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    if (
      start === mirrorValue.selectionStart &&
      end === mirrorValue.selectionEnd
    ) {
      cancelFieldSelection();
      return;
    }
    pendingSelection = { start, end };
    if (selectionFrame === null)
      selectionFrame = requestAnimationFrame(flushFieldSelection);
  };

  /** The one test for both offering Paste and performing it. */
  const canPasteNow = (): boolean => {
    const input = keyInput();
    return (
      inputEnabled &&
      activeDialog === null &&
      !composing &&
      isMirroring() &&
      input !== null &&
      document.activeElement === input
    );
  };

  /**
   * Anything held that will change the text when the page takes it again:
   * the mirrored field's text before the caret when its own operations wait,
   * otherwise `""` for the plain pending status.
   */
  const unsentDraft = (): string | null => {
    const waiting = isMirroring() ? fieldTransportBlocked() : textHeld();
    if (!waiting || !typingPlaces.some((place) => place.holdsText()))
      return null;
    if (
      mirrorValue === null ||
      !isMirroring() ||
      !fieldMirror.hasUnsentTyping(lastSentEditSeq)
    )
      return "";
    const caret = mirrorValue.selectionEnd;
    let from = Math.max(0, caret - DRAFT_PREVIEW_UNITS);
    const code = mirrorValue.text.charCodeAt(from);
    if (from > 0 && code >= 0xdc00 && code <= 0xdfff) from += 1;
    const text = mirrorValue.text.slice(from, caret).replace(/\s+/g, " ");
    if (text.trim() === "") return "";
    return from > 0 ? `…${text}` : text;
  };

  let fieldInput: ScreencastFieldInput = { draft: null, canPaste: false };
  const publishFieldInput = (): void => {
    const draft = unsentDraft();
    const canPaste = canPasteNow();
    if (draft === fieldInput.draft && canPaste === fieldInput.canPaste) return;
    fieldInput = { draft, canPaste };
    listeners.onFieldInputChange(fieldInput);
  };

  /** Composing decides whether Paste can work, so both are reported together. */
  const reportComposing = (value: boolean): void => {
    listeners.onComposingChange(value);
    publishFieldInput();
  };

  const endFieldNotice = (): void => {
    if (fieldNoticeTimer !== null) window.clearTimeout(fieldNoticeTimer);
    fieldNoticeTimer = null;
  };

  const startFieldNotice = (): void => {
    endFieldNotice();
    fieldNoticeTimer = window.setTimeout(() => {
      fieldNoticeTimer = null;
      if (!fieldEditConflict) publishField(false, false);
    }, FIELD_NOTICE_MS);
  };

  /** `lost`: typing was lost just now. `told`: the notice of an earlier loss stays. */
  const publishField = (lost: boolean, told: boolean): void => {
    if (lost) startFieldNotice();
    fieldEditConflict = lost || told;
    listeners.onTextFieldChange(
      textField === null || textField.targetToken === null
        ? null
        : {
            rect: textField.rect,
            caret: textField.caret,
            mode: textField.mode,
            targetToken: textField.targetToken,
          },
      fieldEditConflict || fieldNoticeTimer !== null,
    );
    publishFieldInput();
  };

  const acceptFieldEdit = (seq: number): void => {
    if (fieldEditConflict) publishField(false, false);
    if (shouldBufferFieldAction()) heldFieldActions.push({ kind: "edit", seq });
  };

  /** Puts back what the field held; answers whether that took text away. */
  const restoreMirrorControl = (input: ScreencastTextControl): boolean => {
    const before = beforeMirrorInput ?? mirrorValue;
    beforeMirrorInput = null;
    if (before === null) return false;
    const removed = input.value !== before.text;
    input.value = before.text;
    input.setSelectionRange(before.selectionStart, before.selectionEnd);
    return removed;
  };

  const tellWordLoss = (): void => {
    if (wordLossTold) return;
    wordLossTold = true;
    tellTypingDropped();
  };

  /**
   * A word no longer taken loses what it types from then on. The first input
   * that changes its text tells, once, then and there: a field change or a
   * retired mirror discards the word's end, so the end cannot be relied on to
   * tell.
   */
  const tellDisplacedWord = (
    input: ScreencastTextControl,
    before: TextFieldValue | null,
  ): void => {
    if (before !== null && input.value !== before.text) tellWordLoss();
  };

  const beginWord = (): void => {
    wordRefusedAt = null;
    wordText = "";
    wordLossTold = false;
  };

  /**
   * Input to a refused word that carries text other than what the word held
   * when it was refused tells, once per word. The keyboard's own data
   * decides: a new field's sample rewrites the proxy under it.
   */
  const tellRefusedWordInput = (data: string | null): void => {
    if (
      wordRefusedAt !== null &&
      data !== null &&
      data !== "" &&
      data !== wordRefusedAt
    )
      tellWordLoss();
  };

  /**
   * What is typed or pasted while a page dialog is open, while typing names
   * no field (`typingNamesNoField`), or after a lost press
   * (`typingTargetLost`), never becomes an edit of this field, now or later:
   * the field shows what it held. Text typed at the caret while typing names
   * no field goes as typed text (`commitText`); anything else is dropped and
   * told. A word under way is not taken from here on (`tellDisplacedWord`).
   * Answers whether it refused.
   */
  const refusesMirrorInput = (input: ScreencastTextControl): boolean => {
    const namesNoField = typingNamesNoField();
    if (activeDialog === null && !namesNoField && !typingTargetLost())
      return false;
    const before = beforeMirrorInput ?? mirrorValue;
    if (mirrorComposing) {
      beforeMirrorInput = null;
      rejectedMark = "displaced";
      tellDisplacedWord(input, before);
      return true;
    }
    const inserted =
      namesNoField && activeDialog === null && before !== null
        ? insertedAtCaret(before, readMirrorControl(input))
        : null;
    const removed = restoreMirrorControl(input);
    if (inserted !== null) commitText(inserted, typedStamp());
    else if (removed) tellTypingDropped();
    return true;
  };

  /**
   * The proxy is a textarea. A single-line field keeps no line break, by
   * whichever way one arrives (paste, typed or dropped text), so the proxy is
   * given what the page will hold and the prediction agrees with it. A word's
   * marked text is left to the keyboard, which owns it until the word ends.
   */
  const readFieldControl = (
    input: ScreencastTextControl,
    before: TextFieldValue,
  ): TextFieldValue => {
    const after = readMirrorControl(input);
    if (
      textField?.multiline !== false ||
      mirrorComposing ||
      !/[\r\n]/.test(after.text)
    )
      return after;
    const fitted = singleLineValue(before, after);
    input.value = fitted.text;
    input.setSelectionRange(fitted.selectionStart, fitted.selectionEnd);
    return fitted;
  };

  const recordMirrorInput = (input: ScreencastTextControl): void => {
    if (!inputEnabled || refusesMirrorInput(input)) return;
    if (rejectedMark === "displaced") {
      tellDisplacedWord(input, beforeMirrorInput ?? mirrorValue);
      beforeMirrorInput = null;
      return;
    }
    // The IME can still be displaying an update that exceeded the wire limit.
    // Diff its next attempt against the last accepted mark.
    const before =
      rejectedMark === "oversize"
        ? mirrorValue
        : (beforeMirrorInput ?? mirrorValue);
    beforeMirrorInput = null;
    rejectedMark = null;
    if (before === null) return;
    const after = readFieldControl(input, before);
    const edits = fieldMirror.edit(
      before,
      after,
      mirrorComposing,
      mirrorWindowStart,
    );
    if (edits !== null && edits.length !== 0) {
      for (const edit of edits) acceptFieldEdit(edit.editSeq);
      // Only a single edit can carry a mark.
      const applied = applyTextFieldEdit(before, mirrorWindowStart, edits[0]);
      mirrorValue = {
        ...after,
        composingStart: edits.length === 1 ? applied.composingStart : null,
        composingEnd: edits.length === 1 ? applied.composingEnd : null,
      };
      settleTyping({ kind: "release" });
    } else if (edits === null) {
      if (mirrorComposing) {
        mirrorValue = before;
        rejectedMark = "oversize";
      } else {
        input.value = before.text;
        input.setSelectionRange(before.selectionStart, before.selectionEnd);
      }
      toast.error("Text is too long to insert at once.");
    } else mirrorValue = after;
  };

  /**
   * The one place the proxy takes a field's keyboard, whether from its
   * sample or from the answer to the tap that focused it: both carry the
   * same reading of the field, so the later of the two changes nothing.
   */
  const applyFieldAttributes = (
    input: ScreencastTextControl,
    field: BrowserFieldHints,
  ): void => {
    const fallbackMode =
      field.inputType === "number" ? "numeric" : field.inputType;
    const mode =
      field.inputMode ??
      (["email", "numeric", "tel", "url", "search"].includes(fallbackMode)
        ? fallbackMode
        : "text");
    if (field.enterKeyHint === null) input.removeAttribute("enterkeyhint");
    else input.setAttribute("enterkeyhint", field.enterKeyHint);
    // The page's own hints, on every field; the reader turns them off for a
    // field that may hold a secret.
    const plain = PLAIN_INPUT_TYPES.has(field.inputType);
    const hintsMoved = writeKeyboardHints(input, {
      autocapitalize: field.autocapitalize ?? (plain ? "none" : null),
      autocorrect: field.autocorrect ?? (plain ? false : null),
      spellcheck: field.spellcheck ?? (plain ? false : null),
    });
    // On Android a plain-text field keeps the plain-text mode its keyboard
    // started with, unless the hints moved under it.
    if (
      getMobileAppPlatform() !== "android" ||
      !isPlainTextMode(mode) ||
      !isPlainTextMode(input.getAttribute("inputmode"))
    )
      input.setAttribute("inputmode", mode);
    else if (hintsMoved) restartKeyboardInput(input);
  };

  const fieldTargetChanged = (frame: TextField): boolean =>
    textField === null ||
    textField.documentToken !== frame.documentToken ||
    textField.targetToken !== frame.targetToken ||
    textField.mode !== frame.mode;

  const namesNoField = (): boolean =>
    textField === null || textField.targetToken === null;

  const resumeStillFocused = (): boolean =>
    resumeField !== null &&
    keyInput() === resumeField.input &&
    document.activeElement === resumeField.input &&
    localFocusVersion === resumeField.focusVersion;

  /** Answers whether retiring the resumed field dropped typing. */
  const settleResumeFocus = (): boolean => {
    if (resumeField === null) return false;
    const lost = !resumeStillFocused() && retireFieldMirror();
    resumeField = null;
    return lost;
  };

  const applyFieldValue = (
    input: ScreencastTextControl,
    frame: TextField,
    value: TextFieldValue,
    changed: boolean,
  ): void => {
    if ((mirrorComposing || composing) && !changed) {
      if (rejectedMark === "displaced") {
        mirrorValue = value;
        mirrorWindowStart = frame.windowStart;
      }
      return;
    }
    if (frame.mode === "mirrored" && frame.targetToken !== null) {
      if (input.value !== value.text) input.value = value.text;
      mirrorValue = value;
      mirrorWindowStart = frame.windowStart;
      if (
        input.selectionStart !== value.selectionStart ||
        input.selectionEnd !== value.selectionEnd
      )
        input.setSelectionRange(value.selectionStart, value.selectionEnd);
    } else if (frame.mode === "keys") {
      if (input.value !== KEY_INPUT_SENTINEL) input.value = KEY_INPUT_SENTINEL;
      input.setSelectionRange(1, 1);
      mirrorValue = null;
    }
  };

  const applyFieldSnapshot = (
    input: ScreencastTextControl,
    frame: TextField,
    value: TextFieldValue,
    changed: boolean,
  ): void => {
    applyFieldAttributes(
      input,
      frame.targetToken === null ? NO_FIELD_HINTS : frame,
    );
    applyFieldValue(input, frame, value, changed);
  };

  const validateHeldEdits = (frame: TextField): void => {
    const result = fieldMirror.validatePending(frame, lastSentEditSeq);
    if (result === null) return;
    const lost = resumeFieldActions(false, result, heldFieldActions.length);
    if (result.editConflict || lost) tellTypingDropped();
    const input = refs.imeInputRef.current;
    if (input !== null && isCoarsePointer())
      applyFieldValue(input, frame, result.value, false);
  };

  /**
   * A local composition can end just after the reconnect sample. If the page
   * has already finished the word, its old mark can no longer be committed.
   * Leave the native editor alone until compositionend.
   */
  const noteResumedMark = ({
    displacedMark,
    value,
  }: FieldReconciliation): void => {
    if (!mirrorComposing || mirrorValue === null) return;
    if (
      displacedMark ||
      (mirrorValue.composingStart !== null && value.composingStart === null)
    )
      rejectedMark = "displaced";
    beforeMirrorInput = null;
  };

  /**
   * The held typing that still follows the chain the page confirmed, on a
   * sample and on a resume alike. Answers whether text-changing input was
   * dropped.
   */
  const resumeFieldActions = (
    resumingField: boolean,
    reconciliation: FieldReconciliation,
    carriedTo: number,
  ): boolean => {
    const { renumbered, matchedTail } = reconciliation;
    if (!matchedTail)
      return settleTyping({ kind: "cut", from: { kind: "unsent" } });
    if (renumbered !== null) {
      // Queued keys named the retired presentation. Only a confirmed resume
      // of the same field may name a fresh frame when those unsent keys go.
      if (resumingField) restampResumedKeys = true;
      noteResumedMark(reconciliation);
    }
    const from = dependentTyping(reconciliation, carriedTo);
    const lost = from !== null && settleTyping({ kind: "cut", from });
    if (renumbered === null) return lost;
    heldFieldActions = heldFieldActions.flatMap<HeldFieldAction>((action) => {
      if (action.kind === "input") return [action];
      const seq = renumbered.get(action.seq);
      return seq === undefined ? [] : [{ ...action, seq }];
    });
    return lost;
  };

  /**
   * Typing after an operation that no longer fits, or whose predicted effect
   * the page does not show, depended on it: a Backspace typed after an
   * insertion the page refused or prevented must not reach it alone. Where
   * plain letters go on from the page's own text, the cut starts at the
   * first press their run could not carry (`carriedTo`), or at the operation
   * the mirror could not keep, whichever comes first. `null` cuts nothing.
   */
  const dependentTyping = (
    { cutSeq, rebased }: FieldReconciliation,
    carriedTo: number,
  ): TypingCut | null => {
    if (!rebased) return cutSeq === null ? null : { kind: "from", seq: cutSeq };
    const at =
      cutSeq === null ? carriedTo : Math.min(carriedTo, heldPlaceOf(cutSeq));
    return at < heldFieldActions.length ? { kind: "held", at } : null;
  };

  /**
   * Nothing typed against the field as it was carries into `frame`, its
   * first sample included, beyond the input `takeKeptInput` took: unsent
   * typing is cut, held typing with no identity retired, and an unbound word
   * refused through its own end.
   * Typing that names no field waits on for wherever focus is
   * (`retiresFromGrant`), and a desktop word keeps to its own target.
   * Answers whether typing was dropped.
   */
  const leaveFieldState = (frame: TextField): boolean => {
    cancelFieldSelection();
    let lost = settleTyping({ kind: "cut", from: { kind: "unsent" } });
    if (textField !== null && textField.mode !== frame.mode) {
      lost = fieldMirror.dropsTyping(frame, lastSentEditSeq) || lost;
      fieldMirror.reset(lastSentEditSeq);
    }
    lost =
      settleTyping({
        kind: "retire",
        why: { kind: "retarget", why: "field" },
      }) || lost;
    if (openComposition?.mirror === null) endLocalWord();
    if (mirrorComposing) {
      wordRefusedAt = wordText;
      composing = false;
      reportComposing(false);
      endNativeComposition();
    }
    mirrorComposing = false;
    rejectedMark = null;
    beforeMirrorInput = null;
    return lost;
  };

  /**
   * A refusal on this stream that takes back no edit, only reads, takes back
   * no text: the key before each read reached the page as itself. The keys
   * and navigation held behind them go there too, as themselves, naming no
   * field, and their reads are dropped. Across a reconnect they were made
   * against a field the page never confirmed, and go with it, as they do
   * when the refusal names another document, target or mode.
   */
  const keepsInputPastRefusal = (frame: TextField): boolean =>
    frame.refusedSeq !== null &&
    !fieldTargetChanged(frame) &&
    !fieldMirror.awaitsNewSubscription() &&
    !fieldMirror.dropsTyping(frame, lastSentEditSeq);

  /**
   * The letters sent ahead that `frame` answers. Behind a refusal the host
   * pressed none numbered above it. They go again (`again`) only where the
   * page shows exactly what the typing through the refused operation was to
   * leave, in the same field, with nothing sent since that can have moved
   * its focus: elsewhere a key the host dropped with its number would leave
   * a hole, and one still on its way would land twice. What does not go
   * again is `lost`, as is a refused letter that the same field does not
   * show, or that was typed on another document: the page may have gone
   * before it was pressed.
   */
  const answerLettersAhead = (
    frame: TextField,
  ): { readonly again: readonly LetterAgain[]; readonly lost: boolean } => {
    const { refusedSeq } = frame;
    const ahead = lettersAhead;
    lettersAhead = [];
    if (refusedSeq === null) {
      lettersAhead = ahead.filter(({ editSeq }) => editSeq > frame.appliedSeq);
      return { again: [], lost: false };
    }
    const unpressed = ahead.filter(({ editSeq }) => editSeq > refusedSeq);
    if (fieldTargetChanged(frame)) {
      const leftDocument =
        textField !== null && textField.documentToken !== frame.documentToken;
      return {
        again: [],
        lost:
          unpressed.length !== 0 ||
          (leftDocument && ahead.some(({ editSeq }) => editSeq === refusedSeq)),
      };
    }
    if (!fieldMirror.showsThrough(refusedSeq, frame))
      return {
        again: [],
        lost: ahead.some(({ editSeq }) => editSeq >= refusedSeq),
      };
    const again = unpressed.flatMap((letter): LetterAgain[] => {
      const text = fieldMirror.insertedText(letter.editSeq);
      return text === null ? [] : [{ letter, text }];
    });
    const goes =
      again.length === unpressed.length &&
      !textHeld() &&
      activeArmEpoch !== null &&
      !typingNamesNoField();
    return goes
      ? { again, lost: false }
      : { again: [], lost: unpressed.length !== 0 };
  };

  /**
   * Answers the field's value with the letters typed again at its caret. Those
   * the host has no room for now wait, ahead of what is held already.
   */
  const typeLettersAgain = (
    letters: readonly LetterAgain[],
    initial: TextFieldValue,
    windowStart: number,
  ): TextFieldValue => {
    let value = initial;
    const waiting: HeldFieldAction[] = [];
    for (const { letter, text } of letters) {
      const caret = value.selectionStart + text.length;
      const after: TextFieldValue = {
        ...value,
        text:
          value.text.slice(0, value.selectionStart) +
          text +
          value.text.slice(value.selectionEnd),
        selectionStart: caret,
        selectionEnd: caret,
      };
      const read = fieldMirror.read(value, after, windowStart);
      if (read === null) break;
      const { key, release } = letter;
      if (waiting.length === 0 && !heldLetterWaits()) {
        sendLetter(key, read, true);
        if (release !== null) sendUnheld(release);
      } else {
        const { identity } = key;
        waiting.push(
          { kind: "wait", seq: lastSentEditSeq },
          {
            kind: "input",
            input: { kind: "key", identity, frame: key.down },
          },
          {
            kind: "input",
            input: { kind: "key", identity, frame: key.char },
          },
          { kind: "edit", seq: read.editSeq },
        );
        if (release !== null) waiting.push({ kind: "input", input: release });
      }
      value = after;
    }
    heldFieldActions = [...waiting, ...heldFieldActions];
    return value;
  };

  /**
   * What was typed into the focused field before the stream's first sample
   * waits for it (`mirrorReadyToSend`), keys and committed words alike. A
   * first sample that names a target, with that field still focused under a
   * live arm on a stream that did not redial, names the field it was typed
   * for: a navigation, a URL change, a loss of access, a dialog or a lost arm
   * in between retired it at its own edge, and a press made since waits
   * behind it in the grant queue. It goes there, in order, as itself, naming
   * no field. Input held for any other reason is not this.
   */
  const keepsInputBeforeFirstSample = (frame: TextField): boolean =>
    textField === null &&
    !mirrorReadyToSend &&
    frame.targetToken !== null &&
    fieldIsFocused() &&
    activeArmEpoch !== null &&
    !typingWaitsForGrant() &&
    !fieldMirror.awaitsNewSubscription();

  /** Answers the held input that still goes, taken out of the field's queue. */
  const takeKeptInput = (
    frame: TextField,
    letterLost: boolean,
  ): HeldFieldAction[] => {
    // Typing held behind a lost letter was made against its text.
    if (letterLost) return [];
    if (!keepsInputPastRefusal(frame) && !keepsInputBeforeFirstSample(frame))
      return [];
    const held = heldFieldActions.filter((action) => action.kind === "input");
    heldFieldActions = [];
    fieldMirror.dropUnsent(lastSentEditSeq);
    return held;
  };

  const clearConfirmedTyping = (frame: TextField, moved: boolean): void => {
    if (
      !moved &&
      frame.refusedSeq === null &&
      frame.appliedSeq >= lastSentEditSeq &&
      frame.appliedSeq >= highestPhysicalEdit &&
      pendingKey === null &&
      fieldMirror.unacknowledged().length === 0
    ) {
      highestPhysicalEdit = 0;
      options.clearTyping?.();
    }
  };

  const noteTextField = (frame: TextField): void => {
    if (!streamOpen) return;
    const outstanding = focusWindow;
    const resumingField = resumeStillFocused();
    let lost = settleResumeFocus();
    const moved = fieldTargetChanged(frame);
    // A refusal leaves the field as the page holds it, like a new target.
    const changed = moved || frame.refusedSeq !== null;
    const ahead = answerLettersAhead(frame);
    lost = ahead.lost || lost;
    const keptInput = takeKeptInput(frame, ahead.lost);
    if (changed) lost = leaveFieldState(frame) || lost;
    else flushFieldSelection();
    // A notice outlives its field only into the first sample after a reset,
    // or after one that names no field.
    const keepsNotice = fieldEditConflict && (!moved || namesNoField());
    textField = frame;
    // Read before the sample's acknowledgement retires what it confirmed.
    const carried = plainHeldRun();
    const reconciliation = fieldMirror.reconcile(
      frame,
      lastSentEditSeq,
      carried.carry,
    );
    if (frame.refusedSeq !== null) lastSentEditSeq = frame.appliedSeq;
    clearConfirmedTyping(frame, moved);
    lost =
      resumeFieldActions(
        resumingField && !changed,
        reconciliation,
        carried.at,
      ) || lost;
    heldFieldActions = [...keptInput, ...heldFieldActions];
    publishField(lost || reconciliation.editConflict, keepsNotice);
    mirrorReadyToSend = true;
    const value = typeLettersAgain(
      ahead.again,
      reconciliation.value,
      frame.windowStart,
    );
    const input = refs.imeInputRef.current;
    if (input !== null && isCoarsePointer())
      applyFieldSnapshot(input, frame, value, changed);
    // A window guards a mirrored field; with none, typing names none.
    if (!isMirroring()) focusWindow = null;
    settleFocusWindow(frame, outstanding);
    settleTyping({ kind: "release" });
    openForLateTap();
  };

  /**
   * Answers whether unsent typing was dropped, which it also tells. A notice
   * already shown stays until the person types again.
   */
  const retireFieldMirror = (): boolean => {
    resumeField = null;
    const hadFieldMirror = textField?.mode === "mirrored";
    const lost =
      hadFieldMirror && settleTyping({ kind: "cut", from: { kind: "unsent" } });
    const hadComposition = mirrorComposing;
    if (hadComposition) {
      wordRefusedAt = wordText;
      composing = false;
      mirrorComposing = false;
      reportComposing(false);
    }
    textField = null;
    fieldMirror.reset(lastSentEditSeq);
    focusWindow = null;
    rejectedMark = null;
    mirrorValue = null;
    mirrorReadyToSend = true;
    cancelFieldSelection();
    const input = keyInput();
    if (input !== null && isCoarsePointer()) {
      if (
        writeKeyboardHints(input, KEY_INPUT_HINTS) &&
        getMobileAppPlatform() === "android"
      )
        restartKeyboardInput(input);
      if (!hadComposition && !composing) {
        input.value = KEY_INPUT_SENTINEL;
        input.setSelectionRange(1, 1);
      }
    }
    publishField(lost, fieldEditConflict);
    if (hadComposition) endNativeComposition();
    settleTyping({ kind: "release" });
    return lost;
  };

  const disableFieldMirror = (): void => {
    textFieldSupported = false;
    retireFieldMirror();
  };

  const pasteText = (text: string): void => {
    if (!inputEnabled || text === "") return;
    if (!isMirroring()) {
      commitText(text, typedStamp());
      return;
    }
    const input = refs.imeInputRef.current;
    if (input === null) return;
    if (activeDialog !== null) {
      tellTypingDropped();
      return;
    }
    queueFieldSelection(input);
    flushFieldSelection();
    beforeMirrorInput = readMirrorControl(input);
    input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
    recordMirrorInput(input);
  };

  const preparePaste = (): ((text: string) => void) => {
    const field = canPasteNow() ? textField : null;
    const documentToken = field?.documentToken ?? null;
    const targetToken = field?.targetToken ?? null;
    // The text goes where the caret is when it arrives, in the same field
    // only, and only while that field is known to have focus: input made
    // while the clipboard was read may have moved it (`typingNamesNoField`).
    return (text) => {
      if (text === "") {
        toast.error("The clipboard is empty.");
        return;
      }
      if (
        targetToken === null ||
        !canPasteNow() ||
        typingNamesNoField() ||
        textField?.documentToken !== documentToken ||
        textField.targetToken !== targetToken
      ) {
        toast.error(FIELD_CHANGED_PASTE);
        return;
      }
      pasteText(text);
    };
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

  /**
   * The words' way to the page went (their target went, or a page dialog
   * opened): what they would still have typed is dropped and told.
   */
  const retireMirroredComposition = (why: "withdrawn" | "dialog"): void => {
    const open = openComposition;
    const lost = settleTyping({
      kind: "retire",
      why: { kind: "word", why, scope: null },
    });
    if (open !== null) resetMirroredComposition(open);
    if (lost) tellTypingDropped();
  };

  const invalidateLegacyTextTarget = (by: CompositionVoid): void => {
    // A composition already displaced is cancelled for good: a navigation
    // after it must not have its commit take control.
    if (
      composing &&
      !openComposition?.mirror &&
      compositionVoidedBy !== "displaced"
    ) {
      compositionVoidedBy = by;
    }
  };

  const resetTransientInput = (): void => {
    abandonTouches(performance.now());
    dropHeldInput(() => true);
    focusPress = null;
    // The input behind a window has gone as far as it will, and its probe
    // may never be answered on this arm or stream: the window stays, owed a
    // probe on the next grant.
    if (focusWindow !== null) focusWindow = { kind: "owed" };
    setPendingKey(null);
    forwardedKeyDowns.clear();
    sentKeyDowns.clear();
    if (liveTypingTimer !== null) window.clearTimeout(liveTypingTimer);
    liveTypingTimer = null;
    claimedLocalCodes.clear();
    suppressedPointers.clear();
    retiredTouches.clear();
    pointerDowns.clear();
    pointerClickCount = null;
    moveInput.cancel();
    wheelInput.cancel();
    releaseCapturedPointer();
  };

  // Held input goes out only with an arm, so with none in flight it is not
  // on its way to the host. A press sent under an arm that has since gone is
  // never acked, and never reaches the page either.
  const pressOutstanding = (): boolean =>
    heldSelectionHandle !== null ||
    activeTouch !== null ||
    flingOutstanding() ||
    nativeTouches.size > 0 ||
    pointerDowns.size > 0 ||
    (activeArmEpoch === null && desiredArmEpoch !== null) ||
    (activeArmEpoch !== null &&
      pendingInput.some(
        (entry) =>
          entry.kind === "touch" ||
          entry.kind === "tap" ||
          entry.kind === "pointer",
      )) ||
    lastMuxInputSeq !== null;

  const settlePressWaiters = (): void => {
    if (pressWaiters.length === 0 || pressOutstanding()) return;
    const waiting = pressWaiters;
    pressWaiters = [];
    for (const run of waiting) run();
  };

  const resetFieldAfterArmLoss = (
    reason: ArmReset,
    typingRetired: boolean,
  ): void => {
    if (preserveFieldOnLoss) {
      if (typingRetired) tellTypingDropped();
      return;
    }
    resumeField = null;
    cancelFieldSelection();
    // A legacy keyboard can request a new arm with the next keystroke.
    // resetTextFocus already closes keyboards following page focus.
    const keepLegacyFocus = reason === "displaced" && !textFieldSupported;
    if (reason !== "reconnect" && !keepLegacyFocus && isCoarsePointer())
      closeTextKeyboard(null);
    const legacyReady = !textFieldSupported || textField?.mode === "keys";
    const input = keyInput();
    // The field is forgotten here. Left in the input, its text would still be
    // read out by a screen reader.
    if (input !== null && textField?.mode === "mirrored" && isCoarsePointer())
      input.value = KEY_INPUT_SENTINEL;
    textField = null;
    fieldMirror.reset(lastSentEditSeq);
    heldFieldActions = [];
    mirrorValue = null;
    mirrorComposing = false;
    rejectedMark = null;
    mirrorReadyToSend = legacyReady;
    // A reconnect keeps a notice already shown; the next typing clears it.
    if (reason !== "reconnect") endFieldNotice();
    publishField(typingRetired, reason === "reconnect" && fieldEditConflict);
  };

  const resetLocalArmRefs = (reason: ArmReset): number | null => {
    // First, so the cancel `abandonTouches` makes is held and dropped with
    // the rest: nothing more goes under an arm that was never answered.
    const lostBehindArmRequest =
      armRequestOnWire !== null &&
      [...contactsBehindArmRequest].some(nativeContactIsPress);
    armRequestOnWire = null;
    contactsBehindArmRequest.clear();
    const preserveKeyboard = reason === "reconnect";
    const typingRetired = settleTyping({
      kind: "retire",
      why: {
        kind: "arm",
        keepsField: preserveFieldOnLoss,
        keepsWord: preserveKeyboard,
      },
    });
    abandonTouches(performance.now());
    if (lostBehindArmRequest) noteLostPress();
    const armEpoch = activeArmEpoch ?? desiredArmEpoch;
    const composition = openComposition;
    const endsMirroredWord = composition?.mirror?.armEpoch === armEpoch;
    // A new arm owes an up only for a preceding down in the retained queue.
    // Repeats share one release, even if the first down went to the old arm.
    const queuedKeys = new Set<string>();
    heldFieldActions = heldFieldActions.filter((action) => {
      if (action.kind !== "input" || action.input.kind !== "key") return true;
      const { frame, identity } = action.input;
      if (frame.type === "keyUp") return queuedKeys.delete(identity);
      if (frame.type === "rawKeyDown") queuedKeys.add(identity);
      return true;
    });
    const heldKeys = preserveFieldOnLoss
      ? [...forwardedKeyDowns].filter(([identity]) => queuedKeys.has(identity))
      : [];
    clearPictures();
    desiredArmEpoch = null;
    activeArmEpoch = null;
    sentTouches.clear();
    lastMuxInputSeq = null;
    unconsumedReliableSeq = null;
    gestureArmed = false;
    failSentCopies(streamOpen && reason !== "reconnect");
    clearTouchGestures();
    // The card answers only the current dialog, so dropping it takes the card
    // down: left up, it could never be answered, and the host's settle for it
    // would find nothing here to match.
    if (activeDialog !== null) {
      activeDialog = null;
      listeners.onDialogSettled();
    }
    if (!preserveKeyboard && !endsMirroredWord && !preserveFieldOnLoss)
      composing = false;
    resetTransientInput();
    for (const [identity, down] of heldKeys)
      forwardedKeyDowns.set(identity, down);
    if (!preserveKeyboard && endsMirroredWord)
      resetMirroredComposition(composition);
    if (preserveKeyboard) {
      forgetFocusTaps();
      textFocusEditable = null;
    } else {
      resetTextFocus();
    }
    resetFieldAfterArmLoss(reason, typingRetired);
    settlePressWaiters();
    return armEpoch;
  };

  const newArmRequest = (kind: "arm" | "preArm"): ScreencastArmRequest => {
    armEpochCounter += 1;
    desiredArmEpoch = armEpochCounter;
    sentTouches.clear();
    // The host starts each claimed epoch's sequence afresh, before any of its
    // input, so this epoch starts with an empty mux.
    inputSequence = 0;
    lastMuxInputSeq = null;
    unconsumedReliableSeq = null;
    pendingArmIsPreArm = kind === "preArm";
    gestureArmed = kind === "arm";
    const platform = getMobileAppPlatform();
    if (kind === "preArm" || platform === null)
      return { kind, hasBinaryPayload: false, armEpoch: armEpochCounter };
    return {
      kind,
      hasBinaryPayload: false,
      armEpoch: armEpochCounter,
      pinchMinSpan:
        platform === "android"
          ? ANDROID_PINCH_MIN_SPAN_PX
          : IOS_PINCH_MIN_SPAN_PX,
    };
  };

  const makeResumeArm = (focused: boolean): ScreencastArmRequest | null => {
    const resume = resumeField;
    const canResume =
      focused &&
      resume !== null &&
      isMirroring() &&
      resumeStillFocused() &&
      textField?.documentToken === resume.documentToken &&
      textField.targetToken === resume.targetToken;
    if (!canResume) {
      if (textField !== null && !mirrorReadyToSend) retireFieldMirror();
      return null;
    }
    return {
      ...newArmRequest("arm"),
      kind: "arm",
      resumeField: {
        documentToken: resume.documentToken,
        targetToken: resume.targetToken,
      },
    };
  };

  const rememberResumeField = (
    redials: boolean,
    wasStreamOpen: boolean,
  ): void => {
    if (resumeField !== null) return;
    const input = keyInput();
    const field = textField;
    if (
      redials &&
      wasStreamOpen &&
      activeArmEpoch !== null &&
      gestureArmed &&
      isMirroring() &&
      field !== null &&
      field.documentToken !== "" &&
      field.documentToken.length <= 256 &&
      field.targetToken !== null &&
      field.targetToken !== "" &&
      field.targetToken.length <= 256 &&
      input !== null &&
      document.activeElement === input
    ) {
      resumeField = {
        documentToken: field.documentToken,
        targetToken: field.targetToken,
        input,
        focusVersion: localFocusVersion,
      };
    }
  };

  const sendArmRequest = (kind: "arm" | "preArm"): void => {
    const request = newArmRequest(kind);
    sendFrame(request);
    armRequestOnWire =
      kind === "arm" && streamOpen
        ? { epoch: request.armEpoch, mayStart: null }
        : null;
  };

  /**
   * Promote the claim this tile already holds into control. A pre-armed tile
   * is already armed at the host, so there is no frame to send and nothing to
   * wait for - only the render (and the move forwarding) to catch up.
   */
  const engageControl = (): void => {
    if (gestureArmed) return;
    gestureArmed = true;
    publishGrant();
  };

  const preArm = (): void => {
    if (!inputEnabled || inputAccess !== "all") return;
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
    if (!inputEnabled || inputAccess === "none") return;
    // The proxy move can run even after its arm was revoked.
    if (mirroredImeHandoffFrom !== null) return;
    if (activeArmEpoch !== null) {
      engageControl();
      return;
    }
    if (desiredArmEpoch === null || pendingArmIsPreArm) sendArmRequest("arm");
    else gestureArmed = true;
  };

  const clearLocalArm = (notifyHost: boolean): void => {
    const armEpoch = resetLocalArmRefs("disarm");
    listeners.onLocalArmCleared();
    if (!notifyHost || armEpoch === null) return;
    sendFrame({ kind: "disarm", hasBinaryPayload: false, armEpoch });
  };

  const detachLocalArm = (): void => {
    const armEpoch = resetLocalArmRefs("disarm");
    if (armEpoch === null) return;
    sendFrame({ kind: "disarm", hasBinaryPayload: false, armEpoch });
  };

  const replayHeldPointer = (
    entry: Extract<PendingInput, { kind: "pointer" }>,
  ): boolean => {
    const { gesture, frame } = entry;
    if (frame.type === "down") {
      const aimed = pressStillAimed(gesture.surface);
      if (dropsStalePress(aimed)) return false;
      const down = sendPointerDown(frame, gesture.press);
      pointerDowns.set(down.button, {
        kind: "live",
        pointerId: gesture.pointerId,
        pointerType: gesture.pointerType,
        frame: down,
        surface: gesture.surface,
        pinned: !aimed,
      });
      return aimed;
    }
    const accepted = pointerDowns.get(gesture.frame.button);
    if (accepted?.kind !== "live" || accepted.pointerId !== gesture.pointerId) {
      if (frame.type === "up") endUnsentFocusTap(frame.focusTapId);
      return true;
    }
    if (frame.type === "up") pointerDowns.delete(gesture.frame.button);
    sendInput({
      ...frame,
      clickCount: frame.type === "up" ? accepted.frame.clickCount : 0,
    });
    return true;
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
   * never received goes nowhere, as a live key does (`typingTargetLost`),
   * and a release goes only where its key went; a Tab goes as a press does
   * (`refuseUntargetedKey`). Held here, it names no field and waits for
   * nothing more.
   */
  const replayHeldKey = (
    entry: Extract<PendingInput, { kind: "key" | "keyUp" }>,
  ): void => {
    if (entry.kind === "key") {
      const { identity, down } = entry;
      if (isHeldTab(entry) || !typingTargetLost()) {
        forwardedKeyDowns.set(identity, down);
        sendUnheld({ kind: "key", identity, frame: down.frame });
      } else if (keyChangesText(down.key)) tellTypingDropped();
      return;
    }
    if (forwardedKeyDowns.delete(entry.identity))
      sendUnheld({ kind: "key", identity: entry.identity, frame: entry.frame });
  };

  /** Sends a queued tap, and says whether it still pointed where it was aimed. */
  const replayHeldTap = (
    entry: Extract<PendingInput, { kind: "tap" }>,
  ): boolean => {
    const aimed = pressStillAimed(entry.surface);
    logTap(aimed ? "sent-on-arm" : "stale-on-arm", entry.surface.token);
    if (dropsStalePress(aimed)) {
      endUnsentFocusTap(entry.up.focusTapId);
      return false;
    }
    sendPointerClick(entry.down, entry.up, entry.press);
    return aimed;
  };

  /**
   * A held operation of a desktop word goes under the arm and target it was
   * made for; otherwise it joins `refused`, told by what the word would have
   * left on the page.
   */
  const replayHeldComposition = (
    entry: Extract<PendingInput, { kind: "composition" }>,
    refused: PendingInput[],
  ): void => {
    if (
      activeArmEpoch !== entry.armEpoch ||
      typingTargetLost() ||
      compositionCapability?.target?.targetToken !== entry.frame.targetToken
    ) {
      refused.push(entry);
      return;
    }
    sendInput(entry.frame);
  };

  /**
   * A held scroll, and the fling that waited for its drag: it runs once the
   * drag has scrolled what is painting now. A part of the drag sent only to
   * take control (unaimed, or as made for a page since navigated), or not
   * sent, scrolled nothing to keep momentum from, and ends the swipe's. The
   * flush settles what waited for the fling.
   */
  const replayHeldWheel = (
    entry: Extract<PendingInput, { kind: "wheel" }>,
  ): void => {
    const wheel = mapReplayWheel(entry);
    if (wheel !== null) sendWheel(wheel);
    const current = fling?.contact === entry.contact ? fling : null;
    if (wheel !== null && !entry.navigated && !namesNoSurface(wheel)) {
      if (current !== null && current.startedAt === null) runFling(current);
      return;
    }
    if (current !== null) cancelFling();
    const touch = activeTouch;
    if (touch?.contact === entry.contact) {
      const { velocity } = touch;
      restartVelocity(velocity, velocity.x, velocity.y, velocity.at);
    }
  };

  const replayHeldInput = (
    entry: PendingInput,
    refused: PendingInput[],
  ): boolean => {
    switch (entry.kind) {
      case "wheel":
        replayHeldWheel(entry);
        break;
      case "tap":
        return replayHeldTap(entry);
      case "pointer":
        return replayHeldPointer(entry);
      case "touch":
        sendInput(entry);
        break;
      case "lostPress":
        noteLostPress();
        break;
      case "claim":
        if (readHostJudgesStalePress()) sendWheel(UNAIMED_WHEEL);
        break;
      case "text":
        if (typingTargetLost()) tellTypingDropped();
        else
          sendUnheld({ kind: "insertText", text: entry.text, ...entry.stamp });
        break;
      case "composition":
        replayHeldComposition(entry, refused);
        break;
      case "key":
      case "keyUp":
        replayHeldKey(entry);
        break;
      case "nav":
        sendInput(entry.frame);
        break;
    }
    return true;
  };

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
   * the page never received is dropped (`typingTargetLost`).
   *
   * A held wheel goes reliably, unlike a live one: it asked for control, and
   * may be all there is to take it. For what it names see `mapReplayWheel`.
   *
   * This is the one place that keeps the two queues in the order their input
   * was made: the field's queue holds only input made before what this one
   * holds (`typingWaitsForGrant`), so this one goes only once the field's
   * queue is empty. A native contact that can no longer tap keeps no order
   * with typing, so typing made after it may go first. What this one sends
   * names no field, and waits for nothing more.
   */
  const flushPendingInput = (): void => {
    if (
      inputAccess === "none" ||
      activeArmEpoch === null ||
      pendingInput.length === 0 ||
      (isMirroring() && !mirrorReadyToSend)
    )
      return;
    if (inputAccess === "navigation") {
      // A toolbar claim can be granted before the replacement picture.
      const held = pendingInput;
      pendingInput = [];
      for (const entry of held) {
        if (entry.kind === "nav") sendInput(entry.frame);
        else pendingInput.push(entry);
      }
      return;
    }
    if (fieldQueueHolds()) return;
    const queued = pendingInput;
    pendingInput = [];
    const pressed: HeldPointer[] = [];
    let discardedOnReplay = false;
    const refused: PendingInput[] = [];
    for (const entry of queued) {
      if (entry.kind === "pointer" && entry.frame.type === "down")
        pressed.push(entry.gesture);
      if (!replayHeldInput(entry, refused)) {
        discardedOnReplay = true;
        noteLostPress();
      }
    }
    if (wordsLeaveText(refused)) tellTypingDropped();
    settleReplayedGestures(pressed);
    // After a stale replay, the first live press starts its own chain.
    if (discardedOnReplay) pointerClickCount = null;
    // A stale tap dropped locally earns no acknowledgement.
    settlePressWaiters();
  };

  /**
   * Held gestures whose press was replayed: one whose press was refused goes
   * no further, nor does one that ended, and its pointer is ignored until it
   * presses again.
   */
  const settleReplayedGestures = (pressed: readonly HeldPointer[]): void => {
    for (const gesture of pressed) {
      const { button } = gesture.frame;
      if (pointerDowns.get(button) === gesture) pointerDowns.delete(button);
      if (
        ![...pointerDowns.values()].some(
          ({ pointerId }) => pointerId === gesture.pointerId,
        )
      )
        suppressedPointers.add(gesture.pointerId);
    }
  };

  const noteArmed = (armEpoch: number): void => {
    // The mux holds this epoch's input sent behind its request, if any, and a
    // channel waits until the host acknowledges it (`noteInputAck`).
    armRequestOnWire = null;
    contactsBehindArmRequest.clear();
    preArmDenied = false;
    adoptPendingTransport();
    // A re-grant to this viewer comes with no revocation, and the host refuses
    // what was sent under the epoch it replaced: a clear may get no answer.
    if (armEpoch !== activeArmEpoch) pendingClears = 0;
    activeArmEpoch = armEpoch;
    publishGrant();
    settleTyping({ kind: "release" });
    settlePressWaiters();
  };

  /**
   * Typing held across a navigation and a canceled held press still take
   * control. An unaimed wheel takes it without forwarding either input.
   * A claim held before open is gated at replay, once the version is known.
   */
  const claimControl = (): void => {
    if (streamOpen && !readHostJudgesStalePress()) return;
    if (activeArmEpoch !== null) {
      sendWheel(UNAIMED_WHEEL);
      return;
    }
    if (pendingInput.some((entry) => entry.kind === "claim")) return;
    pendingInput.push({ kind: "claim" });
  };

  // A join can wait behind typing after the first finger has left on
  // the mux. Cancel only the sent part, outside the queue being retired.
  // The host treats that cancel as a lost press until the next press.
  const cancelSplitTouch = (entry: PendingInput): boolean => {
    if (entry.kind !== "touch" || entry.frame.type !== "touchStart")
      return false;
    for (const sent of sentTouches.values()) {
      if (sent.contact !== entry.contact) continue;
      sent.contact.cancelled = true;
      sent.contact.picture?.cancel();
      sendInput({
        ...sent,
        frame: {
          ...sent.frame,
          type: "touchCancel",
          clientTimeMs: performance.now(),
        },
      });
      return true;
    }
    return false;
  };

  const retireHeldNativeTouch = (held: readonly PendingInput[]): void => {
    for (const [id, touch] of nativeTouches) {
      if (
        !held.some(
          (entry) =>
            entry.kind === "touch" &&
            entry.frame.type === "touchStart" &&
            entry.contact === touch.contact,
        )
      )
        continue;
      retiredTouches.add(id);
      nativeTouches.delete(id);
      releaseCapture(touch.capture);
    }
  };

  /**
   * A held entry whose leaving unsent loses a press the person made: a loss
   * already recorded, or input that would move the page's focus once the
   * page had it (`movesFocusOnPage`). A native contact goes in pieces, so it
   * counts at its start, while it is a press as a whole: its lift may not be
   * held yet.
   */
  const startsPress = (entry: PendingInput): boolean => {
    switch (entry.kind) {
      case "lostPress":
        return true;
      case "tap":
        return movesFocusOnPage(entry.down);
      case "pointer":
      case "nav":
        return movesFocusOnPage(entry.frame);
      case "key":
        return movesFocusOnPage({
          kind: "key",
          identity: entry.identity,
          frame: entry.down.frame,
        });
      case "touch":
        return (
          entry.frame.type === "touchStart" &&
          nativeContactIsPress(entry.contact)
        );
      case "wheel":
      case "claim":
      case "text":
      case "composition":
      case "keyUp":
        return false;
    }
  };

  /**
   * The one way input held for the grant leaves it unsent: `drops` names what
   * leaves, and what stays keeps its order. What leaves that could have moved
   * the page's focus (`startsPress`) is a lost press. It stays as a
   * `lostPress` in its place, which the replay notes in its turn
   * (`noteLostPress`), so typing made before it still goes and typing made
   * after it does not (`typingTargetLost`). With nothing else left to order
   * it against, it closes new typing at once. A native contact whose start
   * leaves is retired: its later frames go nowhere.
   */
  const dropHeldInput = (drops: (entry: PendingInput) => boolean): void => {
    const kept: PendingInput[] = [];
    const left: PendingInput[] = [];
    for (const entry of pendingInput) {
      if (!drops(entry)) {
        kept.push(entry);
        continue;
      }
      left.push(entry);
      if (cancelSplitTouch(entry) || startsPress(entry))
        kept.push({ kind: "lostPress" });
    }
    retireHeldNativeTouch(left);
    if (
      kept.some((entry) => entry.kind !== "lostPress") ||
      fieldHoldsFocusChange()
    ) {
      pendingInput = kept;
      return;
    }
    pendingInput = [];
    if (kept.length === 0) return;
    pointerClickCount = null;
    textTargetLost = true;
  };

  const retainInputAcrossNavigation = (
    entry: PendingInput,
    judged: boolean,
    keptKeys: Set<string>,
  ): void => {
    switch (entry.kind) {
      case "text":
        pendingInput.push(entry);
        break;
      case "key":
        if (keyChangesText(entry.down.key)) {
          keptKeys.add(entry.identity);
          pendingInput.push(entry);
        } else claimControl();
        break;
      case "keyUp":
        if (keptKeys.delete(entry.identity)) pendingInput.push(entry);
        else claimControl();
        break;
      case "claim":
        claimControl();
        break;
      case "wheel":
        if (judged) pendingInput.push({ ...entry, navigated: true });
        break;
      case "composition":
      case "pointer":
      case "touch":
      case "lostPress":
      case "nav":
      case "tap":
        pendingInput.push(entry);
        break;
    }
  };

  /**
   * The page navigated under the input held for the grant, after its typing
   * was retired and left a claim in its place. Typing the retirement spared
   * (`retiresFromGrant`) names no field and stays, with its keys' releases.
   * A held Tab leaves as a lost press, since it could have moved focus. A
   * claim, and any other key left there that changes no text, go no further
   * than taking control (`claimControl`). A click, a tap and a scroll name the
   * frame they were made on, so they go as they were made and the host
   * refuses them if that page is gone; an older host would land some of
   * them, so there only a tap is kept, judged on its frame when it is
   * replayed (`pressStillAimed`). A native touch is dropped, a lost press
   * only if it could tap. A nav is a request about no page at all. A mirrored
   * word stays in order with those requests until the host withdraws its
   * target.
   */
  const carryHeldInputAcrossNavigation = (): void => {
    const judged = readHostJudgesStalePress();
    dropHeldInput(
      (entry) =>
        entry.kind === "touch" ||
        isHeldTab(entry) ||
        (!judged && entry.kind === "pointer"),
    );
    if (!judged) {
      for (const [button, pointer] of pointerDowns) {
        if (pointer.kind !== "held") continue;
        pointerDowns.delete(button);
        suppressedPointers.add(pointer.pointerId);
      }
    }
    const held = pendingInput;
    pendingInput = [];
    const keptKeys = new Set<string>();
    for (const entry of held)
      retainInputAcrossNavigation(entry, judged, keptKeys);
    settlePressWaiters();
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
    // After a lost press it still asks for a claim, but has nothing to take
    // control for: the next press does.
    if (typingTargetLost()) {
      tellTypingDropped();
      if (droppedTypingClaims()) armForGesture();
      return;
    }
    const followsGrantQueue = typingNamesNoField();
    const holds = shouldHoldFieldInput() && !followsGrantQueue;
    const drops = refusesUnchecked() || (!holds && losesTextTarget());
    // Typing that is about to be dropped keeps the notice up.
    if (fieldEditConflict && !drops) publishField(false, false);
    if (holds) {
      sendInput({ kind: "insertText", text, ...stamp });
      return;
    }
    if (drops) {
      tellTypingDropped();
      // Typing during a load still reaches for control.
      if (droppedTypingClaims()) {
        armForGesture();
        claimControl();
      }
      return;
    }
    if (activeArmEpoch !== null && !followsGrantQueue) {
      sendInput({ kind: "insertText", text, ...stamp });
      return;
    }
    armForGesture();
    holdTextForGrant(text, stamp);
    settleTyping({ kind: "release" });
  };

  /** Text held for the grant, up to what may be held; the rest is told. */
  const holdTextForGrant = (text: string, stamp: TypedStamp): void => {
    let held = 0;
    for (const entry of pendingInput) {
      if (entry.kind === "text") held += entry.text.length;
    }
    const kept = text.slice(0, Math.max(0, PENDING_TEXT_LIMIT - held));
    if (kept !== text) tellTypingDropped();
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
    } else {
      pendingInput.push({ kind: "text", text: kept, stamp });
    }
    publishFieldInput();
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

  const updateCommittedCompositionPrefix = (
    input: ScreencastTextControl,
    event: Event,
  ): void => {
    if (
      compositionVoidedBy === null &&
      input === openComposition?.input &&
      event instanceof InputEvent &&
      event.inputType === "insertCompositionText" &&
      event.data !== null &&
      compositionCommitted?.startsWith(event.data)
    ) {
      compositionCommitted = event.data;
    }
  };

  const keyInput = (): ScreencastTextControl | null => refs.imeInputRef.current;

  const isKeyInput = (target: EventTarget | null): boolean =>
    target !== null && target === refs.imeInputRef.current;

  const followsPageTextFocus = (): boolean =>
    textFocusSupported === true && isCoarsePointer();

  // DOM focus is synchronous. Authorize only the target of this call, for
  // the duration of the call, so a focus event from any other path is refused.
  let ruleFocusTarget: ScreencastTextControl | null = null;
  const focusTextKeyboard = (input: ScreencastTextControl): void => {
    const previous = ruleFocusTarget;
    ruleFocusTarget = input;
    try {
      input.focus();
    } finally {
      ruleFocusTarget = previous;
    }
  };

  /**
   * The keyboard let go of the page's field: an edge, which retires held
   * typing whatever is open. An uncommitted word has nowhere to go either:
   * it is dropped before the blur, which would otherwise end it into the
   * page. Answers whether typing went; the caller tells.
   */
  const letGoOfPageField = (): boolean => {
    const lost = settleTyping({
      kind: "retire",
      why: { kind: "word", why: "discarded", scope: null },
    });
    if (openComposition !== null || composing) endLocalWord();
    return lost;
  };

  /**
   * Ends the open word here. An unbound word, one for a field with no mirror
   * or begun before the field's first sample, belongs to no field: the rest
   * of it, its updates and its end, is refused through its own end, since the
   * native end request does nothing on web and Android.
   */
  const endLocalWord = (): void => {
    const open = openComposition;
    if (open?.mirror === null) wordRefusedAt = wordText;
    openComposition = null;
    composing = false;
    compositionCommitted = null;
    compositionVoidedBy = null;
    if (open !== null) open.input.value = "";
    reportComposing(false);
    endNativeComposition();
  };

  const closeTextKeyboard = (restore: Element | null): void => {
    if (letGoOfPageField()) tellTypingDropped();
    const focused = keyInput()?.ownerDocument.activeElement;
    if (!(focused instanceof HTMLElement) || !isKeyInput(focused)) return;
    if (
      restore instanceof HTMLElement &&
      restore.isConnected &&
      visible &&
      activeDialog === null &&
      !isKeyInput(restore)
    )
      restore.focus();
    if (focused === focused.ownerDocument.activeElement) focused.blur();
  };

  const tapStillOwnsLocalFocus = (focus: LocalTouchFocus): boolean => {
    const input = keyInput();
    return (
      input !== null &&
      visible &&
      activeDialog === null &&
      focus.version === localFocusVersion &&
      focus.holder === focusedLocalElement(input.ownerDocument)
    );
  };

  /** Answers the focus as the tap has left it. */
  const releaseLocalTextFocus = (focus: LocalTouchFocus): LocalTouchFocus => {
    const holder = focus.holder;
    if (
      !(holder instanceof HTMLElement) ||
      isKeyInput(holder) ||
      !takesLocalTextInput(holder) ||
      !tapStillOwnsLocalFocus(focus)
    )
      return focus;
    holder.blur();
    return {
      holder: focusedLocalElement(holder.ownerDocument),
      version: localFocusVersion,
    };
  };

  const undoGestureFocus = (tap: PendingTextFocusTap): void => {
    const rollback = tap.rollback;
    if (
      rollback === null ||
      rollback.version !== localFocusVersion ||
      !isKeyInput(document.activeElement)
    )
      return;
    closeTextKeyboard(rollback.restore);
  };

  const forgetFocusTaps = (): void => {
    pendingFocusTap = null;
    lateFocusTap = null;
  };

  const hasPendingTextFocusTap = (): boolean =>
    pendingFocusTap !== null || focusPress !== null || touchMayTap(activeTouch);

  const enforceTextFocus = (): void => {
    if (
      !followsPageTextFocus() ||
      hasPendingTextFocusTap() ||
      textFocusEditable !== false
    )
      return;
    closeTextKeyboard(null);
  };

  /** A tagged release that never reaches the host ends its tap here. */
  const endUnsentFocusTap = (focusTapId: number | undefined): void => {
    const tap = pendingFocusTap;
    if (tap === null || tap.id !== focusTapId) return;
    pendingFocusTap = null;
    undoGestureFocus(tap);
    enforceTextFocus();
  };

  const resetTextFocus = (): void => {
    forgetFocusTaps();
    textFocusEditable = null;
    if (followsPageTextFocus()) closeTextKeyboard(null);
  };

  /** On still pictures the host refuses what is typed while a page loads. */
  const pageTakesTyping = (): boolean => !navLoading || captureMode === "video";

  const settleTextFocusTap = (
    tap: PendingTextFocusTap,
    frame: TextFocus,
  ): void => {
    forgetFocusTaps();
    if (frame.editable === null) {
      lateFocusTap = { ...tap, until: tap.at + UNANSWERED_TAP_LIMIT_MS };
      if (!openForLateTap()) undoGestureFocus(tap);
      return;
    }
    if (!frame.editable) {
      const focus = releaseLocalTextFocus(tap.focus);
      const now = performance.now();
      if (now - tap.at > BUSY_ANSWER_MS)
        lateFocusTap = {
          ...tap,
          focus,
          pageFocused: false,
          until: now + EARLY_ANSWER_LIMIT_MS,
        };
      return;
    }
    openTextKeyboard(tap, frame.field);
  };

  const openTextKeyboard = (
    tap: PendingTextFocusTap,
    field: BrowserFieldHints | null,
  ): void => {
    const input = keyInput();
    if (input === null || !visible || activeDialog !== null) return;
    const focused = focusedLocalElement(input.ownerDocument);
    if (
      focused instanceof HTMLElement &&
      !isKeyInput(focused) &&
      takesLocalTextInput(focused) &&
      !tapStillOwnsLocalFocus(tap.focus)
    )
      return;
    // A keyboard takes its hints as it rises, and iOS keeps them while it
    // stays up: the answer names the field's own, which may beat its sample.
    if (field !== null) applyFieldAttributes(input, field);
    focusTextKeyboard(input);
  };

  /**
   * Opens the keyboard for `lateFocusTap` once the page's own report and its
   * field sample, in either order, say that a field took focus since the tap.
   * The report alone also counts a frame of another site, whatever has focus
   * inside it.
   */
  const openForLateTap = (): boolean => {
    const tap = lateFocusTap;
    if (
      tap === null ||
      !tap.pageFocused ||
      !pageTakesTyping() ||
      textField === null ||
      textField.targetToken === tap.fieldBefore ||
      !namesPageField(textField) ||
      performance.now() > tap.until ||
      !tapStillOwnsLocalFocus(tap.focus)
    )
      return false;
    lateFocusTap = null;
    openTextKeyboard(tap, textField);
    return true;
  };

  /**
   * The page's own report, which no tap asked for. One that names no arm is a
   * new subscription's first, and tells of a focus from before the tap.
   */
  const notePageFocusReport = (frame: TextFocus): void => {
    if (frame.armEpoch === null) return;
    const pageFocused = frame.editable === true;
    if (pendingFocusTap !== null)
      pendingFocusTap = { ...pendingFocusTap, pageFocused };
    else if (lateFocusTap !== null) {
      lateFocusTap = { ...lateFocusTap, pageFocused };
      openForLateTap();
    }
  };

  const noteTextFocus = (frame: TextFocus): void => {
    if (!textFieldSupported && frame.editable === true) {
      mirrorReadyToSend = true;
      settleTyping({ kind: "release" });
    }
    if (!followsPageTextFocus()) return;
    if (frame.armEpoch !== null && frame.armEpoch !== activeArmEpoch) return;
    if (textFocusDocument !== frame.documentRevision) {
      if (textFocusDocument !== null) {
        if (frame.documentRevision < textFocusDocument) return;
        resetTextFocus();
      }
      textFocusDocument = frame.documentRevision;
    }
    if (frame.editable !== null) textFocusEditable = frame.editable;
    const tap = pendingFocusTap;
    if (frame.settledTapId === null) notePageFocusReport(frame);
    else if (tap !== null && frame.settledTapId === tap.id)
      settleTextFocusTap(tap, frame);
    enforceTextFocus();
  };

  const restartImeFocus = (input: ScreencastTextControl): void => {
    restartingImeFocus = true;
    try {
      input.blur();
    } finally {
      restartingImeFocus = false;
    }
    // The input held the keyboard until the blur just above.
    focusTextKeyboard(input);
  };

  const handoffRetiredMirroredInput = (
    input: ScreencastTextControl,
  ): boolean => {
    const hasSuccessor = openComposition !== null;
    const shouldHandOff = !hasSuccessor && document.activeElement === input;
    if (shouldHandOff) {
      const previousHandoff = mirroredImeHandoffFrom;
      mirroredImeHandoffFrom = input;
      try {
        restartImeFocus(input);
      } finally {
        mirroredImeHandoffFrom = previousHandoff;
      }
    }
    if (spentMirroredInput === input) input.value = "";
    return !hasSuccessor && !shouldHandOff;
  };

  const resetMirroredComposition = (composition: LocalComposition): boolean => {
    if (openComposition !== composition || composition.mirror === null)
      return false;
    composition.mirror.phase = "retired";
    if (!composing) return false;

    // Restarting focus can synchronously end this word or begin another.
    const input = composition.input;
    spentMirroredInput = input;
    composing = false;
    openComposition = null;
    reportComposing(false);
    return handoffRetiredMirroredInput(input);
  };

  const startMirroredComposition = (): MirroredComposition | null => {
    // The host's advertised editable stays valid across capture-only switches.
    const target = compositionCapability?.target;
    const armEpoch = activeArmEpoch ?? desiredArmEpoch;
    if (
      target === null ||
      target === undefined ||
      armEpoch === null ||
      !gestureArmed ||
      textTargetLost ||
      activeDialog !== null
    )
      return null;
    nextCompositionId += 1;
    return {
      armEpoch,
      compositionId: nextCompositionId,
      target,
      phase: "empty",
    };
  };

  /**
   * Sends the word's operation under its arm, or holds it in order with the
   * input held for the grant (`replayHeldComposition`). Nothing of a word is
   * kept while the page takes no text.
   */
  const sendCompositionOperation = (
    mirror: MirroredComposition,
    operation: BrowserCompositionOperation,
  ): boolean => {
    if (
      inputAccess !== "all" ||
      mirror.phase === "retired" ||
      compositionCapability?.target?.targetToken !==
        mirror.target.targetToken ||
      textTargetLost ||
      activeDialog !== null
    )
      return false;
    const frame: ScreencastCompositionInput = {
      kind: "composition",
      ...mirror.target,
      compositionId: mirror.compositionId,
      operation,
    };
    if (activeArmEpoch === mirror.armEpoch) {
      sendInput(frame);
      return true;
    }
    if (
      activeArmEpoch !== null ||
      desiredArmEpoch !== mirror.armEpoch ||
      !gestureArmed
    )
      return false;
    return holdCompositionOperation(mirror, frame);
  };

  const holdCompositionOperation = (
    mirror: MirroredComposition,
    frame: ScreencastCompositionInput,
  ): boolean => {
    const { operation } = frame;
    const previous = pendingInput.at(-1);
    if (
      operation.kind === "update" &&
      previous?.kind === "composition" &&
      previous.frame.compositionId === mirror.compositionId &&
      previous.frame.operation.kind === "update" &&
      previous.frame.operation.text === operation.text &&
      previous.frame.operation.selectionStart === operation.selectionStart &&
      previous.frame.operation.selectionEnd === operation.selectionEnd
    )
      return true;
    let heldFrames = 0;
    let heldText = operation.kind === "cancel" ? 0 : operation.text.length;
    for (const entry of pendingInput) {
      if (entry.kind !== "composition") continue;
      heldFrames += 1;
      const pending = entry.frame.operation;
      if (pending.kind !== "cancel") heldText += pending.text.length;
    }
    if (
      heldFrames >= MAX_HELD_COMPOSITION_FRAMES ||
      heldText > PENDING_TEXT_LIMIT
    ) {
      discardOverLimitComposition(mirror);
      return false;
    }
    pendingInput.push({
      kind: "composition",
      armEpoch: mirror.armEpoch,
      frame,
    });
    publishFieldInput();
    return true;
  };

  /**
   * The word outgrew what may be held or sent: its held operations are
   * discarded whole, so a later grant cannot replay only a prefix or its
   * terminal, and a mark that reached the page gets its one cancel.
   */
  const discardOverLimitComposition = (mirror: MirroredComposition): void => {
    const open = openComposition;
    const lost = settleTyping({
      kind: "retire",
      why: { kind: "word", why: "overflow", scope: wordOf(mirror) },
    });
    mirror.phase = "retired";
    if (open?.mirror === mirror) resetMirroredComposition(open);
    if (lost) tellTypingDropped();
  };

  const updateMirroredComposition = (composition: LocalComposition): void => {
    const mirror = composition.mirror;
    if (mirror === null || mirror.phase === "retired") return;
    const { text, prefixLength } = localCompositionValue(composition);
    if (text.length > BROWSER_COMPOSITION_TEXT_LIMIT) {
      discardOverLimitComposition(mirror);
      return;
    }
    if (mirror.phase === "empty" && text.length === 0) return;
    const start = composition.input.selectionStart - prefixLength;
    const end = composition.input.selectionEnd - prefixLength;
    const selectionStart = Math.max(0, Math.min(start, text.length));
    const selectionEnd = Math.max(selectionStart, Math.min(end, text.length));
    if (
      sendCompositionOperation(mirror, {
        kind: "update",
        text,
        selectionStart,
        selectionEnd,
      })
    )
      mirror.phase = "marked";
  };

  const onImeComposingInput = (
    event: ReactInputEvent<ScreencastTextControl>,
  ): void => {
    const open = openComposition;
    if (open?.mirror) {
      const native = event.nativeEvent;
      if (
        event.currentTarget === open.input &&
        native instanceof InputEvent &&
        native.isComposing &&
        native.inputType === "insertCompositionText"
      )
        updateMirroredComposition(open);
      return;
    }
    updateCommittedCompositionPrefix(event.currentTarget, event.nativeEvent);
  };

  /**
   * Ends the word with its final text. A word that is not taken, or whose
   * text cannot go, is told when that text is not empty; a mark it left gets
   * its cancel.
   */
  const finishMirroredComposition = (
    mirror: MirroredComposition,
    text: string,
  ): void => {
    if (mirror.phase === "retired") {
      if (text !== "") tellTypingDropped();
      return;
    }
    if (text.length === 0 || text.length > BROWSER_COMPOSITION_TEXT_LIMIT) {
      if (text !== "") tellTypingDropped();
      if (mirror.phase === "marked")
        sendCompositionOperation(mirror, { kind: "cancel" });
    } else if (
      mirror.phase === "empty" &&
      !sendCompositionOperation(mirror, {
        kind: "update",
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      })
    ) {
      tellTypingDropped();
    } else {
      sendCompositionOperation(mirror, { kind: "commit", text });
    }
    mirror.phase = "retired";
  };

  /** Commit ahead of the press and carry any deferred IME focus move. */
  const commitCompositionForPress = (): PressImeFocus => {
    if (mirrorComposing) {
      const input = keyInput();
      if (input !== null) endFieldComposition(input);
      wordRefusedAt = wordText;
      endNativeComposition();
      return "current";
    }
    const open = openComposition;
    if (open !== null && open.mirror !== null) {
      if (!composing) return null;
      const focusAtPress = document.activeElement;
      setPendingKey(null);
      finishMirroredComposition(open.mirror, localCompositionValue(open).text);
      if (!resetMirroredComposition(open)) return null;
      return () => {
        if (openComposition === null && document.activeElement === focusAtPress)
          restartImeFocus(open.input);
      };
    }
    if (composing && compositionVoidedBy === null) {
      setPendingKey(null);
      const value = openComposition?.input.value ?? "";
      const heldBefore = openComposition?.heldBefore ?? "";
      const composed = value.startsWith(heldBefore)
        ? value.slice(heldBefore.length)
        : value;
      const added = addedToComposition(composed);
      if (added !== "") commitText(added, typedStamp());
      compositionCommitted = composed;
    } else {
      invalidateLegacyTextTarget("displaced");
      leaveWaitingKey();
    }
    endLegacyCompositionForPress();
    return "current";
  };

  const focusImeAfterPress = (focus: PressImeFocus, aimed: boolean): void => {
    if (focus === "current") keyInput()?.focus();
    else if (aimed) focus?.();
  };

  const endLegacyCompositionForPress = (): void => {
    const composition = openComposition;
    // A lost tap must not reopen the keyboard after focus leaves the IME.
    if (composition === null || !isKeyInput(document.activeElement)) return;
    restartImeFocus(composition.input);
    // `onCompositionEnd` clears it when the engine ended it during the move.
    if (openComposition !== composition) return;
    composition.input.focus();
    if (openComposition !== composition || composition.nativeEndRequested) {
      return;
    }
    composition.nativeEndRequested = true;
    endNativeComposition();
  };

  /**
   * A press refused before it reached the page, in the order it was made:
   * behind input the grant queue holds that typing waits for
   * (`typingWaitsForGrant`), which the replay notes in its turn, or at once.
   */
  const noteLostPress = (): void => {
    // A press the page never received breaks its multi-click chain.
    pointerClickCount = null;
    // A Go or Tab waiting in the mirror can restore a target when sent.
    // The loss must follow it, even with an otherwise empty grant queue.
    if (
      fieldHoldsFocusChange() ||
      (activeArmEpoch === null && pendingInput.length > 0) ||
      typingWaitsForGrant()
    ) {
      pendingInput.push({ kind: "lostPress" });
      return;
    }
    textTargetLost = true;
    leaveWaitingKey();
  };

  /**
   * A scroll made before the grant - a mouse wheel, or a finger translated
   * into one. Scrolling the tab is reaching for it, as a press is, so it asks
   * for control and is held for `noteArmed` to replay. A pinch can cancel
   * one contact, so its segments must stay separate from other scrolls.
   * A wheel made during a load keeps its original aim just as a wheel
   * crossed by a navigation does.
   */
  const holdWheel = (
    travel: WheelTravel,
    contact: NativeContact | null,
  ): void => {
    armForGesture();
    if (navLoading && !readHostJudgesStalePress()) return;
    const aimed = buildWheelFrame(travel, true);
    const last = pendingInput.at(-1);
    if (
      last?.kind === "wheel" &&
      last.contact === contact &&
      last.navigated === navLoading &&
      sameAim(last.aimed, aimed) &&
      inputModifiers(last.travel.pointer) === inputModifiers(travel.pointer)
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
      contact,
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
    if (keyChangesText(event.key) && refusesUnchecked()) {
      tellTypingDropped();
      return;
    }
    if (navLoading) {
      claimControl();
      if (keyChangesText(event.key)) tellTypingDropped();
      return;
    }
    const { identity, down } = prepareKeyDown(event, typedStamp());
    pendingInput.push({ kind: "key", identity, down });
    publishFieldInput();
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

  /**
   * Leaving the page needs no answer from it, so nothing waits for a sample.
   * Typing made against what the page confirmed goes ahead of the
   * navigation. A caret read, a key waiting for the edit before it to be
   * confirmed, and everything typed after either were made against an
   * outcome the page never confirmed: they are dropped and told, never sent
   * against the real caret.
   */
  const departField = (): void => {
    if (settleTyping({ kind: "cut", from: { kind: "departure" } }))
      tellTypingDropped();
    settleTyping({ kind: "release" });
  };

  /**
   * Under navigation-only access a navigation leaves now and no text can go
   * ahead of it, so the field's unsent typing is dropped and told. A
   * navigation held before it and the releases the page is owed go first.
   */
  const leaveTypingBehind = (): void => {
    if (settleTyping({ kind: "cut", from: { kind: "unsent" } }))
      tellTypingDropped();
    const rest = heldFieldActions;
    heldFieldActions = [];
    // A navigation can enter the mirror only before the grant queue holds
    // ordered work. Keep that order if the grant is still outstanding,
    // including across a later refused tap and multiple navigations.
    let position = 0;
    for (const action of rest) {
      if (action.kind !== "input") continue;
      if (isNavigationFrame(action.input))
        sendNavigation(action.input, position++);
      else sendWireInput(action.input, inputChannel(action.input));
    }
    publishFieldInput();
  };

  const sendNavigation = (
    frame: ScreencastNavInput,
    position: number,
  ): void => {
    invalidateLegacyTextTarget("displaced");
    leaveWaitingKey();
    // Under navigation-only access a navigation goes ahead of what is held.
    if (
      activeArmEpoch !== null &&
      (inputAccess === "navigation" || !inputIsHeld())
    ) {
      sendInput(frame);
      return;
    }
    pendingInput.splice(position, 0, { kind: "nav", frame });
    armForGesture();
  };

  const requestNav = (frame: ScreencastNavInput): void => {
    if (!inputEnabled) return;
    endMomentum();
    if (isMirroring()) departField();
    if (inputAccess === "navigation") leaveTypingBehind();
    // Only a stream that cannot carry anything yet keeps the typing ahead.
    else if (
      isMirroring() &&
      !grantHoldsOrder() &&
      (heldFieldActions.length !== 0 ||
        (fieldOutputBlocked() && fieldMirror.unacknowledged().length !== 0))
    ) {
      navigationGeneration += 1;
      invalidateLegacyTextTarget("displaced");
      heldFieldActions.push({ kind: "input", input: frame });
      return;
    }
    if (inputAccess === "none") return;
    // A paste can resolve before the host reports the requested navigation.
    navigationGeneration += 1;
    sendNavigation(frame, pendingInput.length);
  };

  const releaseForwardedKeys = (codeLessOnly: boolean): void => {
    for (const [identity, { frame }] of keysHeldForGrant()) {
      pendingInput.push({ kind: "keyUp", identity, frame: releaseOf(frame) });
    }
    if (activeArmEpoch === null) abandonPointers();
    for (const [identity, { frame }] of forwardedKeyDowns) {
      if (codeLessOnly && frame.code !== "") continue;
      forwardedKeyDowns.delete(identity);
      sendInput({ kind: "key", identity, frame: releaseOf(frame) });
    }
  };

  const releaseForwardedPageKeys = (): void => {
    forgetFocusTaps();
    releaseForwardedKeys(false);
  };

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
    releaseForwardedPageKeys();
  };

  const endLostPresses = (
    lost: (pointer: PressPointer) => boolean,
    modifiers: number,
  ): void => {
    dropHeldInput(
      (entry) =>
        entry.kind === "pointer" &&
        pointerDowns.get(entry.gesture.frame.button) === entry.gesture &&
        lost(entry.gesture),
    );
    for (const [button, pointer] of pointerDowns) {
      if (!lost(pointer)) continue;
      pointerDowns.delete(button);
      if (pointer.kind === "live") {
        // With neither aim token the host releases a held button off-page.
        // Reusing the original down's aim would turn this cleanup into a click.
        sendInput({
          ...pointer.frame,
          ...(geometryBlocked
            ? { castSequence: null, viewportEpoch: null }
            : {}),
          type: "up",
          buttons: 0,
          modifiers,
        });
      }
    }
  };

  const endPresses = (pointerId: number | null, modifiers: number): void => {
    const ends = (id: number): boolean =>
      pointerId === null || id === pointerId;
    endLostPresses((pointer) => ends(pointer.pointerId), modifiers);
    if (focusPress !== null && ends(focusPress.pointerId)) {
      focusPress = null;
      enforceTextFocus();
    }
    if (pointerId === null) suppressedPointers.clear();
    else suppressedPointers.delete(pointerId);
    if (capturedPointer !== null && ends(capturedPointer.pointerId))
      releaseCapturedPointer();
  };

  const abandonPointers = (): void => {
    abandonTouches(performance.now());
    focusPress = null;
    enforceTextFocus();
    if (activeArmEpoch === null) {
      // Focus can leave before the physical button lifts. Keep that tail
      // suppressed until the browser reports a release or a new press.
      for (const { pointerId } of pointerDowns.values()) {
        suppressedPointers.add(pointerId);
      }
      endLostPresses(() => true, 0);
      releaseCapturedPointer();
      settlePressWaiters();
      return;
    }
    endPresses(null, 0);
    settlePressWaiters();
  };

  type PointerRequest = {
    readonly event: PointerLike;
    readonly type: ScreencastPointerInput["type"];
    readonly clampToEdge: boolean;
    readonly deltaX: number;
    readonly deltaY: number;
  };
  const mapPointerFrame = (
    request: PointerRequest,
  ): MappedPointerFrame | null => {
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

  const buildPointerFrame = (
    request: PointerRequest,
  ): ScreencastPointerInput | null => mapPointerFrame(request)?.frame ?? null;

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
  ): CapturedPointer | null => {
    const element = refs.overlayButtonRef.current;
    if (element === null) return null;
    try {
      element.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort; local teardown still needs the id.
    }
    return { element, pointerId: event.pointerId };
  };

  const captureAcceptedPointer = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    // Navigation can hide a retired touch's up. A reused ID may now
    // belong to a different pointer mode.
    retiredTouches.delete(event.pointerId);
    capturedPointer = capturePointer(event);
  };

  const suppressMousePress = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    // Keep a rejected press's release local without taking capture away
    // from another pointer whose press is still in flight.
    capturedPointer ??= capturePointer(event);
    suppressedPointers.add(event.pointerId);
  };

  const queueHeldPointer = (
    gesture: HeldPointer,
    frame: ScreencastPointerInput,
  ): void => {
    const entry = { kind: "pointer", gesture, frame } as const;
    if (frame.type === "move") {
      if (gesture.moveCount >= MAX_HELD_POINTER_MOVES) {
        const last = pendingInput.at(-1);
        if (
          last?.kind === "pointer" &&
          last.frame.type === "move" &&
          last.gesture === gesture
        ) {
          pendingInput[pendingInput.length - 1] = entry;
        }
        return;
      }
      gesture.moveCount += 1;
    }
    pendingInput.push(entry);
  };

  /** A primary click where the page follows focus is judged from its press. */
  const beginFocusPress = (
    event: ReactPointerEvent<HTMLButtonElement>,
    button: ScreencastPointerInput["button"],
  ): void => {
    if (button !== "left" || !followsPageTextFocus()) return;
    focusPress = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      localFocus: {
        holder: focusedLocalElement(event.currentTarget.ownerDocument),
        version: localFocusVersion,
      },
    };
  };

  /** A click whose cursor leaves the slop is a drag: it asks the page nothing. */
  const notePressTravel = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    const press = focusPress;
    if (
      press?.pointerId !== event.pointerId ||
      !pressTravelled(press, event.clientX, event.clientY)
    )
      return;
    focusPress = null;
    enforceTextFocus();
  };

  /**
   * Where the page follows focus, the click's answer decides it, a word's
   * deferred hand-off between the key inputs included.
   */
  const focusAtPress = (focus: PressImeFocus, aimed: boolean): void => {
    if (!followsPageTextFocus()) focusImeAfterPress(focus, aimed);
    enforceTextFocus();
  };

  const onPointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
    chorded: boolean,
  ): void => {
    let focusIme: PressImeFocus = null;
    let surface: PressSurface | null = null;
    if (!chorded) {
      forgetFocusTaps();
      event.preventDefault();
      focusIme = commitCompositionForPress();
      // A new primary pointer proves that the previous one of this type lifted.
      if (event.isPrimary) {
        endLostPresses(
          ({ pointerType }) => pointerType === event.pointerType,
          inputModifiers(event),
        );
      }
      suppressedPointers.delete(event.pointerId);
      if (activeArmEpoch === null) armForGesture();
      else engageControl();
    }
    const frame = pressFrame(event, "down", chorded);
    const button = pointerButton(event.button);
    const owner = pointerDowns.get(button);
    if (frame === null || owner !== undefined) {
      if (!chorded) {
        if (owner?.pointerId !== event.pointerId) suppressMousePress(event);
        noteLostPress();
      }
    } else {
      if (!chorded) {
        captureAcceptedPointer(event);
        beginFocusPress(event, button);
      }
      const press = pointerPress(event);
      const unaimed = namesNoSurface(frame);
      surface = unaimed ? unaimedSurface() : currentSurface();
      if (activeArmEpoch === null || inputIsHeld()) {
        const gesture: HeldPointer = {
          kind: "held",
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          frame,
          surface,
          press,
          moveCount: 0,
        };
        pointerDowns.set(button, gesture);
        queueHeldPointer(gesture, frame);
      } else {
        const down = sendPointerDown(frame, press);
        pointerDowns.set(button, {
          kind: "live",
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          frame: down,
          surface,
          pinned: unaimed,
        });
        if (unaimed) noteLostPress();
      }
    }
    focusAtPress(focusIme, surface !== null && pressStillAimed(surface));
  };

  // A mouse reports button changes inside a chord as pointer moves. Send
  // those transitions reliably and keep capture until the last button lifts.
  const handleChordedMouseButton = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): boolean => {
    const button = pointerButton(event.button);
    if (
      event.pointerType !== "mouse" ||
      event.buttons === 0 ||
      button === "none"
    ) {
      return false;
    }
    if ((event.buttons & MOUSE_BUTTON_BITS[button]) === 0) {
      return releasePointerButton(event, button);
    }
    if (
      pointerDowns.has(button) ||
      capturedPointer?.pointerId !== event.pointerId
    ) {
      return false;
    }
    onPointerDown(event, true);
    return true;
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (event.buttons === 0) endPresses(event.pointerId, inputModifiers(event));
    notePressTravel(event);
    if (suppressedPointers.has(event.pointerId) || !gestureArmed) return;
    if (handleChordedMouseButton(event)) return;
    let owner: HeldPointer | LivePointer | undefined;
    for (const pointer of pointerDowns.values()) {
      if (
        pointer.pointerId === event.pointerId &&
        (pointer.kind === "held" || pointer.pinned)
      ) {
        owner = pointer;
        break;
      }
    }
    if (activeArmEpoch === null && owner === undefined) return;
    const frame = buildPointerFrame({
      event,
      type: "move",
      clampToEdge: event.buttons !== 0,
      deltaX: 0,
      deltaY: 0,
    });
    if (frame === null) return;
    if (owner?.kind === "held") {
      queueHeldPointer(owner, onFrameOf(owner.frame, frame));
    } else {
      moveInput.schedule(
        owner === undefined ? frame : onFrameOf(owner.frame, frame),
      );
    }
  };

  const releaseSuppressedPointer = (pointerId: number): boolean => {
    if (!suppressedPointers.delete(pointerId)) return false;
    if (capturedPointer?.pointerId === pointerId) {
      releaseCapturedPointer();
    }
    return true;
  };

  const pointerRelease = (
    event: ReactPointerEvent<HTMLButtonElement>,
    down: ScreencastPointerInput,
    pinned: boolean,
  ): ScreencastPointerInput => {
    const frame = buildPointerFrame({
      event,
      type: "up",
      clampToEdge: true,
      deltaX: 0,
      deltaY: 0,
    });
    if (frame === null) {
      return {
        ...down,
        type: "up",
        buttons: event.buttons,
        modifiers: inputModifiers(event),
      };
    }
    return {
      ...(pinned ? onFrameOf(down, frame) : frame),
      clickCount: down.clickCount,
    };
  };

  const releasePointerButton = (
    event: ReactPointerEvent<HTMLButtonElement>,
    button: ScreencastPointerInput["button"],
  ): boolean => {
    const owner = pointerDowns.get(button);
    if (owner?.pointerId !== event.pointerId) return false;
    pointerDowns.delete(button);
    const press =
      button === "left" && focusPress?.pointerId === event.pointerId
        ? focusPress
        : null;
    if (press !== null) focusPress = null;
    const aimed = pressStillAimed(owner.surface);
    const tap =
      press !== null && !pressTravelled(press, event.clientX, event.clientY)
        ? focusTapFor(null, aimed, press.localFocus)
        : {};
    if (owner.kind === "held") {
      queueHeldPointer(owner, {
        ...pointerRelease(event, owner.frame, true),
        ...tap,
      });
    } else {
      sendInput({
        ...pointerRelease(event, owner.frame, owner.pinned),
        ...tap,
      });
    }
    enforceTextFocus();
    return true;
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (releaseSuppressedPointer(event.pointerId)) return;
    releasePointerButton(event, pointerButton(event.button));
    if (capturedPointer?.pointerId === event.pointerId)
      releaseCapturedPointer();
  };

  const onPointerCancel = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    if (releaseSuppressedPointer(event.pointerId)) return;
    const wasHeld = [...pointerDowns.values()].some(
      (pointer) =>
        pointer.kind === "held" && pointer.pointerId === event.pointerId,
    );
    endPresses(event.pointerId, inputModifiers(event));
    if (wasHeld) claimControl();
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
    if (activeTouch !== null && !event.isPrimary) return;
    forgetFocusTaps();
    captureAcceptedPointer(event);
    const downFrame = pressFrame(touchPointerLike(event, 1), "down", true);
    activeTouch = {
      pointerId: event.pointerId,
      contact: landedContact(),
      startX: event.clientX,
      startY: event.clientY,
      downSurface:
        downFrame !== null && namesNoSurface(downFrame)
          ? unaimedSurface()
          : currentSurface(),
      downFrame,
      localFocus: {
        holder: focusedLocalElement(event.currentTarget.ownerDocument),
        version: localFocusVersion,
      },
      lastX: event.clientX,
      lastY: event.clientY,
      velocity: {
        since: event.timeStamp,
        x: event.clientX,
        y: event.clientY,
        at: event.timeStamp,
        perMsX: 0,
        perMsY: 0,
      },
      stopsFling: fling !== null,
    };
    // Only once this finger is a press in flight, so Fit cannot land between.
    cancelFling();
    // Arming on press, not on the tap that may follow, so the round trip
    // overlaps the gesture and a scroll can start delivering on the first move.
    armForGesture();
  };

  /** A finger's average starts again from rest at this point. */
  const restartVelocity = (
    velocity: TouchVelocity,
    x: number,
    y: number,
    at: number,
  ): void => {
    velocity.since = at;
    velocity.x = x;
    velocity.y = y;
    velocity.at = at;
    velocity.perMsX = 0;
    velocity.perMsY = 0;
  };

  /**
   * Folds a finger's sample into its velocity, weighting it by the time it
   * covers. One that comes after a rest keeps none of the speed before it.
   */
  const sampleVelocity = (
    velocity: TouchVelocity,
    x: number,
    y: number,
    at: number,
  ): void => {
    const elapsed = at - velocity.at;
    if (elapsed < TOUCH_SAMPLE_MIN_MS) return;
    if (elapsed > FLING_STALE_MS)
      restartVelocity(velocity, velocity.x, velocity.y, velocity.at);
    const weight = 1 - Math.exp(-elapsed / TOUCH_VELOCITY_SMOOTHING_MS);
    velocity.perMsX += ((x - velocity.x) / elapsed - velocity.perMsX) * weight;
    velocity.perMsY += ((y - velocity.y) / elapsed - velocity.perMsY) * weight;
    velocity.x = x;
    velocity.y = y;
    velocity.at = at;
  };

  /** Whether a swipe's drag is still held for the grant. */
  const holdsDragOf = (contact: NativeContact): boolean =>
    pendingInput.some(
      (entry) => entry.kind === "wheel" && entry.contact === contact,
    );

  /** A fling counts while it runs, or while the drag it waits for is held. */
  const flingOutstanding = (): boolean =>
    fling !== null && (fling.startedAt !== null || holdsDragOf(fling.contact));

  /** Stops a fling; the caller settles what waited for it. */
  const cancelFling = (): void => {
    const frame = fling?.frame ?? null;
    if (frame !== null) cancelAnimationFrame(frame);
    fling = null;
  };

  /**
   * Ends a fling, and the momentum a finger still on the glass has built, which
   * must not carry onto the next page or layout: its average starts again from
   * rest.
   */
  const endMomentum = (): void => {
    const velocity = activeTouch?.velocity;
    if (velocity !== undefined)
      restartVelocity(velocity, velocity.x, velocity.y, velocity.at);
    if (fling === null) return;
    cancelFling();
    settlePressWaiters();
  };

  const runFling = (current: Fling): void => {
    current.startedAt = performance.now();
    current.sentAt = current.startedAt;
    current.frame = requestAnimationFrame(flingTick);
  };

  /**
   * One step of a fling: the distance its decayed speed covered since the
   * last send, sent as a reliable wheel. It ends when the page cannot take it,
   * when it has no point on the frame to aim at, or when it slows below a
   * pixel per frame.
   */
  const flingTick = (now: number): void => {
    const current = fling;
    if (current === null || current.startedAt === null) return;
    current.frame = null;
    if (
      !inputEnabled ||
      !streamOpen ||
      inputAccess !== "all" ||
      activeArmEpoch === null
    ) {
      endMomentum();
      return;
    }
    if (now - current.sentAt < FLING_MIN_GAP_MS) {
      current.frame = requestAnimationFrame(flingTick);
      return;
    }
    const decay = Math.exp(-(now - current.startedAt) / FLING_DECAY_MS);
    const reachX = current.perMsX * FLING_DECAY_MS * (1 - decay);
    const reachY = current.perMsY * FLING_DECAY_MS * (1 - decay);
    // The page follows the finger, so it moves against the wheel, after the
    // tile has panned what it can over a keyboard's band, as a drag does.
    const deltaX = current.sentX - reachX;
    const wheelY = current.sentY - reachY;
    const deltaY = refs.keyboardPanRef.current?.(wheelY) ?? wheelY;
    if (deltaX !== 0 || deltaY !== 0) {
      const frame = buildWheelFrame(
        { pointer: current.pointer, deltaX, deltaY },
        true,
      );
      if (frame === null) {
        endMomentum();
        return;
      }
      sendWheel(frame);
    }
    current.sentAt = now;
    current.sentX = reachX;
    current.sentY = reachY;
    const speed = Math.hypot(current.perMsX, current.perMsY) * decay;
    if (speed * FLING_FRAME_MS < 1) endMomentum();
    else current.frame = requestAnimationFrame(flingTick);
  };

  /**
   * Keeps a swipe's momentum after a lift that was still moving fast. A swipe
   * whose drag is held for the grant flings once that drag has replayed.
   */
  const startFling = (
    touch: ActiveTouch,
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    const { velocity } = touch;
    // Once a move has set the speed, the lift's point does not change it, as
    // in Chromium's and Android's velocity trackers: a phone can report the
    // lift a few pixels behind its last move, and a flick must not lose its
    // speed to that. The lift carries the speed only when the average holds
    // no move, and a lift where the last move was reports no motion of its own.
    if (
      velocity.at === velocity.since &&
      (event.clientX !== velocity.x || event.clientY !== velocity.y)
    )
      sampleVelocity(velocity, event.clientX, event.clientY, event.timeStamp);
    // The average began from rest; weigh that start back out.
    const covered =
      1 -
      Math.exp(-(velocity.at - velocity.since) / TOUCH_VELOCITY_SMOOTHING_MS);
    if (covered === 0 || event.timeStamp - velocity.at > FLING_STALE_MS) return;
    const perMsX = velocity.perMsX / covered;
    const perMsY = velocity.perMsY / covered;
    if (Math.hypot(perMsX, perMsY) < FLING_LAUNCH_PX_PER_MS) return;
    const held = activeArmEpoch === null;
    if (held && !holdsDragOf(touch.contact)) return;
    fling = {
      contact: touch.contact,
      pointer: {
        ...touchPointerLike(event, 0),
        clientX: touch.startX,
        clientY: touch.startY,
      },
      perMsX,
      perMsY,
      startedAt: null,
      sentAt: 0,
      sentX: 0,
      sentY: 0,
      frame: null,
    };
    if (!held) runFling(fling);
  };

  /**
   * One finger-travel segment, as the page should receive it: inverted, because
   * the page follows the finger, and in client pixels - the same unit
   * `handleWheel` converts its own into. Shared by the move handler and the
   * release, which has its own final segment to account for.
   */
  const translateTouchScroll = (
    event: ReactPointerEvent<HTMLButtonElement>,
    touch: ActiveTouch,
    deltaX: number,
    deltaY: number,
  ): void => {
    if (deltaX === 0 && deltaY === 0) return;
    // Not `-deltaY` (nor `-deltaX` below), whose negative zero a JSON frame
    // turns into zero.
    const wheelY = 0 - deltaY;
    // While a keyboard covers part of the tile, the drag first pans the tile
    // over that band, as a phone's browser pans over the page under its
    // keyboard; only what is left scrolls the page.
    const pageY = refs.keyboardPanRef.current?.(wheelY) ?? wheelY;
    if (deltaX === 0 && pageY === 0) return;
    const travel: WheelTravel = {
      pointer: {
        ...touchPointerLike(event, 0),
        // Keep a swipe on the scroller where it began as the finger travels.
        clientX: touch.startX,
        clientY: touch.startY,
      },
      deltaX: 0 - deltaX,
      deltaY: pageY,
    };
    if (activeArmEpoch === null) {
      holdWheel(travel, touch.contact);
      return;
    }
    const frame = liveWheelFrame(travel, true);
    // Sent only to take control, or not at all, it scrolled nothing to keep
    // momentum from.
    if (frame === null || namesNoSurface(frame))
      restartVelocity(
        touch.velocity,
        event.clientX,
        event.clientY,
        event.timeStamp,
      );
    if (frame === null) return;
    wheelInput.flush();
    sendWheel(frame);
  };

  /** Whether the finger has travelled far enough to mean a scroll. */
  const travelExceedsSlop = (
    touch: Pick<ActiveTouch, "startX" | "startY">,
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
    sampleVelocity(
      touch.velocity,
      event.clientX,
      event.clientY,
      event.timeStamp,
    );
    const deltaX = event.clientX - touch.lastX;
    const deltaY = event.clientY - touch.lastY;
    if (!touch.contact.travelled) {
      if (!travelExceedsSlop(touch, event.clientX, event.clientY)) return;
      touch.contact.travelled = true;
      enforceTextFocus();
    }
    touch.lastX = event.clientX;
    touch.lastY = event.clientY;
    translateTouchScroll(event, touch, deltaX, deltaY);
  };

  /** Why a released tap goes nowhere, or `null` when it is sent. */
  const lostTapOutcome = (
    aimed: boolean,
    pressed: ScreencastPointerInput | null,
  ): string | null => {
    if (dropsStalePress(aimed)) return "stale-frame";
    if (pressed === null) return aimed ? "unmapped" : "stale-frame";
    if (!pointerDowns.has(pressed.button)) return null;
    return aimed ? "button-held" : "stale-frame";
  };

  /**
   * A released click's tap id, for a finger or a cursor alike: the rule
   * engine decides focus from its answer. On touch web it also focuses the
   * key input inside the gesture, keeping what that move displaced.
   */
  const focusTapFor = (
    focus: PressImeFocus,
    aimed: boolean,
    localFocus: LocalTouchFocus,
  ): Pick<ScreencastPointerInput, "focusTapId"> => {
    if (!aimed) return {};
    if (!followsPageTextFocus()) {
      focusImeAfterPress(focus, true);
      return {};
    }
    const focusTapId = ++nextFocusTap;
    const before = document.activeElement;
    const input = keyInput();
    if (!isMobileApp() && input !== null && tapStillOwnsLocalFocus(localFocus))
      focusTextKeyboard(input);
    lateFocusTap = null;
    pendingFocusTap = {
      id: focusTapId,
      at: performance.now(),
      focus: localFocus,
      rollback:
        !isKeyInput(before) && isKeyInput(document.activeElement)
          ? { restore: before, version: localFocusVersion }
          : null,
      pageFocused: false,
      fieldBefore: textField?.targetToken ?? null,
    };
    return { focusTapId };
  };

  /**
   * Whether a native contact's frame made before the grant goes now, behind
   * its arm request (`armRequestOnWire`), instead of waiting for the grant to
   * replay it. A start goes only when nothing made before it is held and the
   * grant would send it at once; the rest of a contact whose start went
   * follows it, as it would under the grant.
   */
  const goesBehindArmRequest = (
    contact: NativeContact,
    frame: ScreencastPointerInput,
  ): boolean => {
    if (armRequestOnWire === null) return false;
    if (frame.type !== "touchStart")
      return contactsBehindArmRequest.has(contact);
    // A join or release stays with the finger already on this path.
    if (
      !contactsBehindArmRequest.has(contact) &&
      armRequestOnWire.mayStart !== null &&
      !armRequestOnWire.mayStart()
    )
      return false;
    return pendingInput.length === 0 && !(isMirroring() && !mirrorReadyToSend);
  };

  const sendNativeTouch = (
    contact: NativeContact,
    frame: ScreencastPointerInput,
    partner: ScreencastPointerInput | null,
  ): void => {
    const input: NativeTouchInput = { kind: "touch", contact, frame, partner };
    if (frame.type === "touchStart") notePageTouchStart();
    // The arm grant can precede the field snapshot. Both fingers must
    // follow the first start, including every sample of a buffered flick.
    if (
      (activeArmEpoch === null && !goesBehindArmRequest(contact, frame)) ||
      (frame.type === "touchStart" && inputIsHeld()) ||
      pendingInput.some(
        (entry) => entry.kind === "touch" && entry.contact === contact,
      )
    )
      pendingInput.push(input);
    else sendInput(input);
  };

  /**
   * Sends the moves kept for the browser event that is ending, as one input:
   * every filter between here and the wire then takes or leaves both, and the
   * first is marked only where its partner follows it (`sendAllowedWireInput`).
   * A finger no longer down has no move left to send.
   */
  const sendKeptTouchMoves = (): void => {
    const down = new Set(nativeTouches.values());
    const moves = keptTouchMoves
      .splice(0)
      .filter(({ touch }) => down.has(touch));
    const first = moves.at(0);
    if (first === undefined) return;
    sendNativeTouch(
      first.touch.contact,
      first.frame,
      moves.at(1)?.frame ?? null,
    );
  };

  const cancelNativeTouch = (at: number): void => {
    sendKeptTouchMoves();
    const first = nativeTouches.values().next().value;
    if (first === undefined) return;
    first.contact.cancelled = true;
    first.contact.picture?.cancel();
    sendNativeTouch(
      first.contact,
      { ...first.last.frame, type: "touchCancel", clientTimeMs: at },
      null,
    );
    releaseNativeTouches();
  };

  /**
   * Ends, for the person, what they are still pressing. A translated or
   * native contact that could still tap is a press that never reaches the
   * page (`noteLostPress`): its release, with nothing left to end, records
   * nothing. A native contact gets its cancel.
   */
  const abandonTouches = (at: number): void => {
    cancelFling();
    if (
      touchMayTap(activeTouch) ||
      [...nativeTouches.values()].some((touch) =>
        nativeContactIsPress(touch.contact),
      )
    )
      noteLostPress();
    cancelNativeTouch(at);
    activeTouch = null;
  };

  /** A pinch takes over the finger's scroll; it was never a press. */
  const cancelTouchForPinch = (pointerId: number): boolean => {
    if (activeTouch?.pointerId !== pointerId) return false;
    const { contact } = activeTouch;
    dropHeldInput(
      (entry) => entry.kind === "wheel" && entry.contact === contact,
    );
    activeTouch = null;
    if (capturedPointer?.pointerId === pointerId) releaseCapturedPointer();
    enforceTextFocus();
    settlePressWaiters();
    return true;
  };

  const stopHearingLifts = (): void => {
    window.removeEventListener("pointerup", onPageFingerLifted, true);
    window.removeEventListener("pointercancel", onPageFingerLifted, true);
  };

  /** On the window: a finger the page has lost can lift anywhere in the app. */
  function onPageFingerLifted(event: PointerEvent): void {
    fingersOnPage.delete(event.pointerId);
    if (fingersOnPage.size === 0) stopHearingLifts();
  }

  const noteFingerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    if (event.pointerType !== "touch") return;
    // A primary finger is alone on the screen: any other's lift was missed.
    if (event.isPrimary) fingersOnPage.clear();
    fingersOnPage.add(event.pointerId);
    window.addEventListener("pointerup", onPageFingerLifted, true);
    window.addEventListener("pointercancel", onPageFingerLifted, true);
  };

  /**
   * A finger that joins others on the page never begins a gesture, though the
   * page may have lost theirs.
   */
  const joinsFingersOnPage = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): boolean =>
    event.pointerType === "touch" ? fingersOnPage.size > 1 : !event.isPrimary;

  const isPageContact = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): boolean =>
    event.pointerType === "touch" ||
    (event.pointerType === "pen" &&
      event.button === 0 &&
      followsPageTextFocus());

  /**
   * Keeps a finger the page will not get off the wire, or a pen press the
   * live path would take as one, as a contact its lift judges
   * (`endRefusedTouch`). A finger joining a refused gesture is its
   * second finger. One joining a live gesture is not part of what the page
   * sees, which goes on as it was, and records nothing.
   */
  const refuseTouch = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const joined = refusedTouches.values().next().value;
    const claimOnLift =
      opening &&
      inputAccess === "all" &&
      event.pointerType === "touch" &&
      readNativeTouch?.() !== true;
    if (joined !== undefined) joined.contact.secondFinger = true;
    else if (
      (joinsFingersOnPage(event) && !claimOnLift) ||
      nativeTouches.size > 0 ||
      activeTouch !== null
    )
      return;
    refusedTouches.set(event.pointerId, {
      claimOnLift,
      contact: joined?.contact ?? landedContact(),
      startX: event.clientX,
      startY: event.clientY,
    });
  };

  // A late event can cover only part of a hold, or precede it altogether.
  // A hold starting before our consumed boundary indicates incompatible
  // clocks. In that case err against a tap. Never forward held positions.
  const travelledWhileHeld = (
    touch: NativeFinger,
    event: ReactPointerEvent<HTMLButtonElement>,
  ): boolean => {
    const after = touch.last.frame.clientTimeMs;
    if (after === undefined || touch.contact.secondFinger) return false;
    for (const point of touchHistory(event, after)) {
      if (!travelExceedsSlop(touch, point.clientX, point.clientY)) continue;
      if (
        touch.holds.some(
          ({ from, until }) =>
            after > from ||
            (until !== null && until < from) ||
            (point.timeStamp >= from &&
              (until === null || point.timeStamp <= until)),
        )
      )
        return true;
    }
    return false;
  };

  const consumeTouchHolds = (
    touch: NativeFinger,
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    if (touch.holds.length === 0) return;
    touch.contact.travelled ||= travelledWhileHeld(touch, event);
    // Expire in sample time. The next event can still contain points
    // sampled before reopening even if this handler ran after reopening.
    for (let i = touch.holds.length - 1; i >= 0; i--) {
      const hold = touch.holds[i];
      if (hold.until !== null && hold.until <= event.timeStamp)
        touch.holds.splice(i, 1);
      else hold.from = Math.max(hold.from, event.timeStamp);
    }
  };

  /**
   * A finger's move that is not sent, a refused finger's or a live one's the
   * gate holds back, still says whether its gesture can tap, so the
   * gesture's end, an abandon included, judges what the finger did.
   */
  const noteUnsentTravel = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    const native = nativeTouches.get(event.pointerId);
    const touch =
      refusedTouches.get(event.pointerId) ??
      (activeTouch?.pointerId === event.pointerId ? activeTouch : native);
    if (touch === undefined) return;
    touch.contact.travelled ||= travelExceedsSlop(
      touch,
      event.clientX,
      event.clientY,
    );
    if (native !== undefined && native === touch)
      consumeTouchHolds(native, event);
  };

  /**
   * Whether the lift or cancel ended a refused finger. One that ends as a
   * tap's lift is a press the page lost (`noteLostPress`); a swipe, a cancel
   * or a second finger is not.
   */
  const endRefusedTouch = (
    event: ReactPointerEvent<HTMLButtonElement>,
    cancelled: boolean,
  ): boolean => {
    const touch = refusedTouches.get(event.pointerId);
    if (touch === undefined) return false;
    if (cancelled) touch.contact.cancelled = true;
    else noteUnsentTravel(event);
    refusedTouches.delete(event.pointerId);
    if (nativeContactIsPress(touch.contact)) noteLostPress();
    // A translated tap or swipe completed entirely on the blank opening
    // takes control without aiming at any page. A tap still lost its target.
    if (
      touch.claimOnLift &&
      inputEnabled &&
      readNativeTouch?.() !== true &&
      opening &&
      inputAccess === "all" &&
      !touch.contact.cancelled &&
      !touch.contact.secondFinger
    ) {
      armForGesture();
      claimControl();
    }
    return true;
  };

  /**
   * A new primary contact or the document hiding ends a refused gesture
   * whose lift we may never see. Judge it at its last known position.
   */
  const endRefusedGesture = (): void => {
    const gesture = refusedTouches.values().next().value;
    if (gesture === undefined) return;
    refusedTouches.clear();
    if (nativeContactIsPress(gesture.contact)) noteLostPress();
  };

  const allocateNativeTouchId = (): number => {
    for (let step = 0; step < NATIVE_TOUCH_ID_SLOTS; step += 1) {
      const candidate = (nextNativeTouchId + step) % NATIVE_TOUCH_ID_SLOTS;
      let inUse = false;
      for (const active of nativeTouches.values()) {
        if (active.touchId === candidate) {
          inUse = true;
          break;
        }
      }
      if (!inUse) return candidate;
    }
    return nextNativeTouchId;
  };

  const nativeTouchFrame = (
    event: PointerLike & { readonly timeStamp: number },
    type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
    touchId: number,
  ): MappedPointerFrame | null => {
    const mapped = mapPointerFrame({
      event,
      type,
      // Dropping a joining finger can turn a pinch into a tap.
      clampToEdge: type !== "touchStart" || nativeTouches.size > 0,
      deltaX: 0,
      deltaY: 0,
    });
    const resize =
      type === "touchStart" && !nativeTouches.size && mapped
        ? options.resizeAt?.(mapped.frame.normalizedX, mapped.frame.normalizedY)
        : undefined;
    return mapped === null
      ? null
      : {
          ...mapped,
          frame: {
            ...mapped.frame,
            ...(resize ? { resize } : {}),
            viewportEpoch: changingEpoch() ?? mapped.frame.viewportEpoch,
            touchId,
            clientTimeMs: event.timeStamp,
          },
        };
  };

  // A clamped move must clear slop on the same axis in both viewer CSS
  // pixels and host DIP. The smaller span sets the stricter threshold.
  // Allow for rounding at exactly eight pixels after normalization.
  const movedBeyondSlop = (
    { startFrame }: NativeFinger,
    { beyondSlop }: { readonly beyondSlop: boolean },
    { frame, painted, logical }: MappedPointerFrame,
  ): boolean =>
    beyondSlop &&
    (Math.abs(frame.normalizedX - startFrame.normalizedX) >
      TOUCH_SCROLL_SLOP_PX / Math.min(painted.width, logical.width) +
        Number.EPSILON ||
      Math.abs(frame.normalizedY - startFrame.normalizedY) >
        TOUCH_SCROLL_SLOP_PX / Math.min(painted.height, logical.height) +
          Number.EPSILON);

  /**
   * What the menu of a long press that marked `selection` is for, or null where
   * its finger marks no more: in a field that had focus before, a phone moves
   * the caret instead.
   */
  const heldTextTarget = (
    touch: NativeFinger,
    selection: ScreencastTouchSelection,
  ): "text" | "editable" | null => {
    if (!selection.editable) return "text";
    return touch.landedWithFieldFocus === false ? "editable" : null;
  };

  /**
   * The end of the selection that a finger drags on from the text it was held
   * on. A page keeps an older selection and reports it with every scroll, so
   * only one this finger's own long press made counts: its menu's box is then
   * the text under the landing, or the field.
   */
  const heldTextHandle = (
    touch: NativeFinger,
    { frame, painted, logical }: MappedPointerFrame,
  ): ScreencastSelectionHandle | null => {
    const { menu, selection } = touchGestures;
    if (
      touch.contact.secondFinger ||
      touch.contact.movedOnPage ||
      selection === null ||
      menu?.target !== heldTextTarget(touch, selection)
    )
      return null;
    const { rect } = menu;
    // The menu's box is in the page's own pixels, not in the tile's.
    const x = touch.startFrame.normalizedX * logical.width;
    const y = touch.startFrame.normalizedY * logical.height;
    const room = HELD_TEXT_ROOM_PX * Math.max(1, logical.width / painted.width);
    if (
      x < rect.x - room ||
      x > rect.x + rect.width + room ||
      y < rect.y - room ||
      y > rect.y + rect.height + room
    )
      return null;
    const right = frame.normalizedX * logical.width - x;
    const down = frame.normalizedY * logical.height - y;
    if (Math.abs(down) > Math.abs(right)) return down > 0 ? "end" : "start";
    // Right-to-left text ends on its left. So can a word broken over two rows,
    // but only right-to-left text starts at its box's right edge.
    const { start, end } = selection;
    const isBroken = end.y >= start.y + start.height / 2;
    const endsRight =
      end.x >= start.x || (isBroken && start.x < rect.x + rect.width - 1);
    return right > 0 === endsRight ? "end" : "start";
  };

  /**
   * As in a phone's own browser, a finger held on text marks more of it as it
   * moves, and the page stands still. Returns whether the finger is that one.
   */
  const dragHeldText = (
    touch: NativeFinger,
    event: ReactPointerEvent<HTMLButtonElement>,
    mapped: MappedPointerFrame,
  ): boolean => {
    if (event.timeStamp - touch.landedAt < HELD_TEXT_REST_MS) return false;
    const which = heldTextHandle(touch, mapped);
    const landed = { clientX: touch.startX, clientY: touch.startY };
    // The page keeps the finger while no handle can begin.
    if (which === null || selectionHandleStart(which, landed) === null)
      return false;
    cancelNativeTouch(event.timeStamp);
    // The cancel let go of the finger, and the handle that comes under it
    // doesn't take one it didn't feel land.
    capturePointer(event);
    beginTouchSelectionHandle(which, event.pointerId, landed);
    moveTouchSelectionHandle(event.pointerId, event);
    publishTouchGestures({ ...touchGestures, heldText: true });
    return true;
  };

  /** The lift can be the first to tell that a held finger moved. */
  const liftHeldText = (
    touch: NativeFinger,
    event: ReactPointerEvent<HTMLButtonElement>,
    mapped: MappedPointerFrame,
    drag: boolean,
  ): boolean => {
    if (!drag || !dragHeldText(touch, event, mapped)) return false;
    endTouchSelectionHandle(event.pointerId);
    return true;
  };

  /**
   * While a phone keyboard covers part of the tile, a single-finger native
   * drag pans the local keyboard band first. Measure the remaining travel
   * separately from whether a move will carry it to the page.
   */
  const panNativeKeyboardBand = (
    touch: {
      readonly contact: NativeContact;
      readonly startX: number;
      readonly startY: number;
      readonly lastY: number;
    },
    event: ReactPointerEvent<HTMLButtonElement>,
  ): { readonly absorbed: boolean; readonly beyondSlop: boolean } => {
    const deltaY = event.clientY - touch.lastY;
    const pan =
      touch.contact.travelled &&
      !touch.contact.secondFinger &&
      nativeTouches.size === 1
        ? refs.keyboardPanRef.current
        : null;
    let absorbedY = false;
    if (pan !== null && deltaY !== 0) {
      const wheelY = 0 - deltaY;
      const remainder = pan(wheelY);
      if (remainder !== wheelY) {
        touch.contact.keyboardPanY += wheelY - remainder;
        absorbedY = remainder === 0;
      }
    }
    const beyondSlop = travelExceedsSlop(
      touch,
      event.clientX,
      event.clientY + touch.contact.keyboardPanY,
    );
    return {
      absorbed: absorbedY && !touch.contact.movedOnPage && !beyondSlop,
      beyondSlop,
    };
  };

  const onNativeTouchDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    event.preventDefault();
    lateFocusTap = null;
    sendKeptTouchMoves();
    const first = nativeTouches.values().next().value;
    if (
      (first === undefined && joinsFingersOnPage(event)) ||
      nativeTouches.has(event.pointerId) ||
      nativeTouches.size >= 2
    )
      return;
    const touchId = allocateNativeTouchId();
    const start = nativeTouchFrame(event, "touchStart", touchId);
    if (start === null) {
      // A first finger off the painted frame is a gesture the page never
      // gets, lost if it lifts as a tap.
      if (first === undefined) refuseTouch(event);
      return;
    }
    nextNativeTouchId = (touchId + 1) % NATIVE_TOUCH_ID_SLOTS;
    retiredTouches.delete(event.pointerId);
    if (first !== undefined) {
      first.contact.secondFinger = true;
      first.contact.picture?.cancel();
    }
    const contact = first?.contact ?? landedContact();
    nativeTouches.set(event.pointerId, {
      capture: capturePointer(event),
      touchId,
      contact,
      downSurface: currentSurface(),
      startX: event.clientX,
      startY: event.clientY,
      landedAt: event.timeStamp,
      landedWithFieldFocus: textFocusEditable,
      lastX: event.clientX,
      lastY: event.clientY,
      localFocus: {
        holder: focusedLocalElement(event.currentTarget.ownerDocument),
        version: localFocusVersion,
      },
      imeFocus: composing ? commitCompositionForPress() : null,
      startFrame: start.frame,
      last: start,
      extraMovesLeft: refs.keyboardPanRef.current ? 0 : EXTRA_MOVES_PER_CONTACT,
      holds: [],
    });
    armForGesture();
    sendNativeTouch(contact, start.frame, null);
    // An armed press has already left. For a locally held press freeze in
    // this event too, then attach the original sequence at admission.
    if (first === undefined) freezeContact(contact, touchId, start);
  };
  const freezeContact = (
    contact: NativeContact,
    touchId: number,
    start: MappedPointerFrame,
  ): void => {
    if (!contact.cancelled && options.freezeStart) {
      const valid = (arm: number) =>
        !contact.cancelled &&
        !contact.secondFinger &&
        (activeArmEpoch ?? desiredArmEpoch) === arm;
      const frozen = start.frame.resize
        ? options.freezeResize?.(
            touchId,
            start,
            start.frame.resize.revision,
            valid,
          )
        : options.freezeStart(
            touchId,
            start.frame.normalizedY,
            start.painted.height,
            valid,
          );
      if (frozen) {
        contact.picture = frozen;
        if (contact.sentStart)
          frozen.admit(contact.sentStart.armEpoch, contact.sentStart.seq);
      }
    }
  };

  // Only refine an independently established drag. A pinch shares a
  // timeline across fingers and a keyboard pan can move the image locally.
  const forwardNativeHistory = (
    touch: NativeFinger,
    event: ReactPointerEvent<HTMLButtonElement>,
    mapped: MappedPointerFrame,
  ): boolean => {
    if (
      touch.extraMovesLeft === 0 ||
      touch.contact.secondFinger ||
      !sameTouchMapping(touch.last, mapped)
    )
      return true;
    const points: PointerEvent[] = [];
    for (const point of touchHistory(event, touch.last.frame.clientTimeMs)) {
      if (points.length === touch.extraMovesLeft) points.shift();
      points.push(point);
    }
    for (const point of points) {
      const earlier = nativeTouchFrame(point, "touchMove", touch.touchId);
      if (earlier === null || !sameTouchMapping(earlier, mapped)) break;
      touch.extraMovesLeft -= 1;
      touch.last = earlier;
      sendNativeTouch(touch.contact, earlier.frame, null);
      if (
        nativeTouches.get(event.pointerId) !== touch ||
        !inputEnabled ||
        !canAimTouch()
      )
        return false;
    }
    return true;
  };

  const onNativeTouchMove = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    const touch = nativeTouches.get(event.pointerId);
    if (touch === undefined) {
      moveTouchSelectionHandle(event.pointerId, event);
      return;
    }
    // A finger moves once in a browser event, so its second move begins the
    // next one, whose `touchmove` never came for the first.
    if (keptTouchMoves.some((kept) => kept.touch === touch))
      sendKeptTouchMoves();
    touch.contact.travelled ||= travelExceedsSlop(
      touch,
      event.clientX,
      event.clientY,
    );
    consumeTouchHolds(touch, event);
    const motion = panNativeKeyboardBand(touch, event);
    if (refs.keyboardPanRef.current !== null) touch.extraMovesLeft = 0;
    touch.lastX = event.clientX;
    touch.lastY = event.clientY;
    if (motion.absorbed) return;
    const mapped = nativeTouchFrame(event, "touchMove", touch.touchId);
    if (mapped === null) {
      cancelNativeTouch(event.timeStamp);
      settlePressWaiters();
      return;
    }
    const drag = movedBeyondSlop(touch, motion, mapped);
    if (drag && dragHeldText(touch, event, mapped)) return;
    if (drag && !forwardNativeHistory(touch, event, mapped)) return;
    touch.last = mapped;
    touch.contact.movedOnPage ||= drag;
    if (nativeTouches.size < 2) {
      sendNativeTouch(touch.contact, mapped.frame, null);
      return;
    }
    keptTouchMoves.push({ touch, frame: mapped.frame });
  };

  const needsLiftMove = (
    touch: {
      readonly last: MappedPointerFrame;
      readonly lastX: number;
      readonly lastY: number;
    },
    event: PointerLike,
    absorbed: boolean,
  ): boolean => {
    // The host ignores lift coordinates. Only a finger with no move yet
    // supplies a final sample, so a flick never steps back over its last move.
    return (
      canAimTouch() &&
      !absorbed &&
      touch.last.frame.type === "touchStart" &&
      (event.clientX !== touch.lastX || event.clientY !== touch.lastY)
    );
  };

  const onNativeTouchEnd = (
    event: ReactPointerEvent<HTMLButtonElement>,
    cancelled: boolean,
  ): void => {
    sendKeptTouchMoves();
    const touch = nativeTouches.get(event.pointerId);
    if (touch === undefined) return;
    if (cancelled) {
      cancelNativeTouch(event.timeStamp);
      return;
    }
    touch.contact.travelled ||= travelExceedsSlop(
      touch,
      event.clientX,
      event.clientY,
    );
    // Decide at lift, before a queued gesture can outlive the restriction.
    // A cancel ends both fingers, so keep independent lifts for a pinch.
    const singleDrag = touch.contact.travelled && !touch.contact.secondFinger;
    if (singleDrag && !canAimTouch()) {
      cancelNativeTouch(event.timeStamp);
      return;
    }
    const motion = panNativeKeyboardBand(touch, event);
    const mapped = nativeTouchFrame(event, "touchEnd", touch.touchId);
    if (mapped === null) {
      cancelNativeTouch(event.timeStamp);
      return;
    }
    const drag = movedBeyondSlop(touch, motion, mapped);
    if (liftHeldText(touch, event, mapped, drag)) return;
    const sendLiftMove = needsLiftMove(touch, event, motion.absorbed);
    if (singleDrag && !touch.contact.movedOnPage && !(sendLiftMove && drag)) {
      cancelNativeTouch(event.timeStamp);
      return;
    }
    const { frame } = mapped;
    if (sendLiftMove) {
      sendNativeTouch(
        touch.contact,
        {
          ...frame,
          type: "touchMove",
          button: touch.last.frame.button,
          buttons: touch.last.frame.buttons,
        },
        null,
      );
    }
    const focus = nativeContactIsPress(touch.contact)
      ? focusTapFor(
          touch.imeFocus ?? commitCompositionForPress(),
          pressStillAimed(touch.downSurface),
          touch.localFocus,
        )
      : {};
    sendNativeTouch(touch.contact, { ...frame, ...focus }, null);
    nativeTouches.delete(event.pointerId);
    releaseCapture(touch.capture);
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
    // its moves alone would call that a tap, click where the finger LANDED,
    // and raise the keyboard over what the user meant as a scroll.
    touch.contact.travelled ||= travelExceedsSlop(
      touch,
      event.clientX,
      event.clientY,
    );
    if (!nativeContactIsPress(touch.contact)) {
      enforceTextFocus();
      logTap("scroll", touch.downSurface.token);
      // And the final segment is part of the scroll, whether it is what tipped
      // the gesture over the slop or the tail of one already under way.
      translateTouchScroll(
        event,
        touch,
        event.clientX - touch.lastX,
        event.clientY - touch.lastY,
      );
      startFling(touch, event);
      return;
    }
    // The tap that stopped a fling only stopped it.
    if (touch.stopsFling) {
      logTap("fling-stop", touch.downSurface.token);
      enforceTextFocus();
      return;
    }
    const focusIme = commitCompositionForPress();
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
      enforceTextFocus();
      return;
    }
    const released: ScreencastPointerInput = {
      ...pressed,
      type: "up",
      buttons: 0,
      modifiers: inputModifiers(event),
      ...focusTapFor(focusIme, aimed, touch.localFocus),
    };
    enforceTextFocus();
    const press = pointerPress({
      button: 0,
      clientX: touch.startX,
      clientY: touch.startY,
    });
    if (activeArmEpoch !== null && inputAccess === "all" && !inputIsHeld()) {
      logTap(aimed ? "sent" : "stale-frame", downSequence);
      sendPointerClick(pressed, released, press);
      if (!aimed) noteLostPress();
      return;
    }
    // A stale tap is judged again, and lost, when it is replayed.
    logTap(aimed ? "queued" : "stale-frame", downSequence);
    // Keep the pair together until both the grant and route are usable, and
    // nothing made before it is held.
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
    enforceTextFocus();
  };

  /**
   * A key that names no field, and a Tab, which can move the page's focus,
   * leave as presses do: once nothing made before them is held, naming no
   * field (`flushPendingInput`).
   */
  const forwardKeyDown = (identity: string, down: ForwardedKeyDown): void => {
    if (typingNamesNoField() || (down.key === "Tab" && isMirroring())) {
      pendingInput.push({ kind: "key", identity, down });
      settleTyping({ kind: "release" });
      return;
    }
    forwardedKeyDowns.set(identity, down);
    sendInput({ kind: "key", identity, frame: down.frame });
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

  /**
   * Naming no field, a mirrored field shows what it held. The key goes as
   * itself when nothing made before it waits; behind what does, its text
   * waits there. Enter has no text to hold and goes as a key.
   */
  const flushKeyNamingNoField = (key: PendingKey): void => {
    const input = keyInput();
    if (input !== null) restoreMirrorControl(input);
    if (key.char === null) {
      forwardKeyDown(key.identity, key.down);
      return;
    }
    if (activeArmEpoch === null || inputIsHeld()) {
      holdTextForGrant(key.down.key, key.stamp);
      return;
    }
    forwardedKeyDowns.set(key.identity, key.down);
    sendUnheld({
      kind: "key",
      identity: key.identity,
      frame: key.down.frame,
    });
    sendUnheld({ kind: "key", identity: key.identity, frame: key.char });
  };

  const plainLetterPlace = (): "paced" | "ahead" | "head" | null => {
    if (!canNumberLetter()) return null;
    const head = heldFieldActions.at(0);
    if (head !== undefined)
      return head.kind === "input" &&
        head.input.kind === "key" &&
        pacedDowns.has(head.input.frame)
        ? "paced"
        : null;
    if (fieldMirror.unacknowledged().length === 0) return "head";
    return letterMayGoAhead() ? "ahead" : null;
  };

  /**
   * Takes plain presses with a matching read, including the first in a run.
   * A key that did more than insert its text waits in `flushPendingKey`.
   */
  const typePlainLetter = (key: PendingKey): boolean => {
    const input = keyInput();
    const before = beforeMirrorInput ?? mirrorValue;
    if (
      key.char === null ||
      input === null ||
      before === null ||
      before.composingStart !== null
    )
      return false;
    const place = plainLetterPlace();
    if (place === null) return false;
    const after = readMirrorControl(input);
    if (insertedAtCaret(before, after) === null) return false;
    const read = fieldMirror.read(before, after, mirrorWindowStart);
    if (read === null) return false;
    beforeMirrorInput = null;
    if (fieldEditConflict) publishField(false, false);
    forwardedKeyDowns.set(key.identity, key.down);
    const letter = {
      identity: key.identity,
      down: key.down.frame,
      char: key.char,
    };
    if (place === "paced" || liveLetterWaits(key.identity)) {
      pacedDowns.add(letter.down);
      heldFieldActions.push(
        {
          kind: "input",
          input: { kind: "key", identity: key.identity, frame: letter.down },
        },
        {
          kind: "input",
          input: { kind: "key", identity: key.identity, frame: letter.char },
        },
        { kind: "edit", seq: read.editSeq },
      );
    } else sendLetter(letter, read, place === "ahead");
    mirrorValue = after;
    settleTyping({ kind: "release" });
    return true;
  };

  const flushPendingKey = (): void => {
    const key = pendingKey;
    setPendingKey(null);
    if (key === null) return;
    if (typingNamesNoField()) {
      flushKeyNamingNoField(key);
      return;
    }
    if (typePlainLetter(key)) return;
    if (
      isMirroring() &&
      fieldMirror
        .unacknowledged()
        .some((operation) => operation.editSeq <= lastSentEditSeq)
    )
      heldFieldActions.push({ kind: "wait", seq: lastSentEditSeq });
    forwardKeyDown(key.identity, key.down);
    if (key.char !== null)
      sendInput({ kind: "key", identity: key.identity, frame: key.char });
    const input = keyInput();
    const before = beforeMirrorInput ?? mirrorValue;
    if (isMirroring() && input !== null && before !== null) {
      const after = readMirrorControl(input);
      beforeMirrorInput = null;
      const read = fieldMirror.read(before, after, mirrorWindowStart);
      if (read !== null) {
        if (fieldEditConflict && before.text !== after.text)
          publishField(false, false);
        if (shouldBufferFieldAction())
          heldFieldActions.push({ kind: "edit", seq: read.editSeq });
        mirrorValue = after;
        settleTyping({ kind: "release" });
      }
    }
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

  const mirrorAcceptsKey = (
    event: ReactKeyboardEvent<ScreencastTextControl>,
  ): boolean => {
    if (!isMirroring()) return false;
    const key = event.key;
    if (key.length === 1 && !event.ctrlKey && !event.metaKey) return true;
    const { selectionStart, selectionEnd, value } = event.currentTarget;
    // Only a collapsed caret at the start or end leaves nothing to delete.
    if (key === "Backspace" && selectionEnd !== 0) return true;
    if (
      key === "Delete" &&
      (selectionStart !== selectionEnd || selectionEnd !== value.length)
    )
      return true;
    return key === "Enter" && textField?.multiline === true;
  };

  /**
   * A key refused by the one admission check (`typingTargetLost`) is never
   * forwarded, so neither is its release, and it tells if it changes text.
   * A Tab is not typing: it goes as a press does, and can end the loss
   * (`movesFocusOnPage`).
   */
  const refuseUntargetedKey = (
    event: ReactKeyboardEvent<ScreencastTextControl>,
  ): boolean => {
    if (event.key === "Tab" || !typingTargetLost()) return false;
    event.preventDefault();
    if (keyChangesText(event.key)) tellTypingDropped();
    return true;
  };

  const holdFieldKey = (
    event: ReactKeyboardEvent<ScreencastTextControl>,
  ): boolean => {
    if (
      !shouldHoldFieldInput() ||
      MODIFIER_KEYS.has(event.key) ||
      (!isMirroring() && event.key.length === 1)
    )
      return false;
    if (refuseUntargetedKey(event)) return true;
    event.preventDefault();
    const { identity, down } = prepareKeyDown(event, typedStamp());
    forwardKeyDown(identity, down);
    return true;
  };

  const handledFieldKey = (
    event: ReactKeyboardEvent<ScreencastTextControl>,
  ): boolean => {
    if (isMirroring() && !mirrorComposing) flushFieldSelection();
    return (
      composing ||
      (isMirroring() && event.key === "Unidentified") ||
      isInputMethodKey(event.nativeEvent, event.key) ||
      mirrorAcceptsKey(event) ||
      holdFieldKey(event)
    );
  };

  /**
   * A mirrored field's text key while unchecked typing is refused, a page
   * dialog included, is never held as a key. One the field can apply is left
   * to it, so its edit joins the draft or is refused with it
   * (`recordMirrorInput`); one that cannot change the field is dropped and
   * told.
   */
  const refuseFieldKey = (
    event: ReactKeyboardEvent<ScreencastTextControl>,
  ): boolean => {
    const key = event.key;
    if (
      !isMirroring() ||
      composing ||
      !keyChangesText(key) ||
      isInputMethodKey(event.nativeEvent, key) ||
      !refusesUnchecked()
    )
      return false;
    if (key.length !== 1 && !mirrorAcceptsKey(event)) {
      event.preventDefault();
      tellTypingDropped();
    }
    return true;
  };

  const stampPhysicalKey = (
    event: ReactKeyboardEvent<ScreencastTextControl>,
    stamp: TypedStamp,
  ): Pick<ScreencastKeyboardInput, "castSequence" | "typing"> => {
    const frozen =
      activeArmEpoch !== null &&
      captureMode === "video" &&
      textField?.targetToken &&
      textField.mode === "mirrored" &&
      (event.key.length === 1 || event.key === "Enter") &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !textHeld()
        ? options.freezeTyping?.(activeArmEpoch)
        : null;
    return frozen && textField?.targetToken
      ? {
          ...stamp,
          typing: {
            ...frozen,
            documentToken: textField.documentToken,
            targetToken: textField.targetToken,
          },
        }
      : stamp;
  };

  /**
   * A multiline field's Enter also types its line break in this field, so the
   * keyboard knows a new line starts. With Alt, Ctrl or Cmd it types nothing
   * on the page, and is cancelled here too.
   */
  const typesLineBreak = (
    event: ReactKeyboardEvent<ScreencastTextControl>,
  ): boolean =>
    event.key === "Enter" &&
    textField?.multiline === true &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey;

  const handlePhysicalFieldKey = (
    event: ReactKeyboardEvent<ScreencastTextControl>,
  ): boolean => {
    const key = event.key;
    if (
      !isMirroring() ||
      composing ||
      key === "Unidentified" ||
      isInputMethodKey(event.nativeEvent, key) ||
      MODIFIER_KEYS.has(key) ||
      isScreencastPasteChord(event.nativeEvent)
    )
      return false;
    flushFieldSelection();
    const isText =
      key.length === 1 &&
      ((!event.ctrlKey && !event.metaKey) ||
        event.getModifierState("AltGraph"));
    if (activeArmEpoch === null) armForGesture();
    if (refuseUntargetedKey(event)) return true;
    const stamp = typedStamp();
    const pressStamp = stampPhysicalKey(event, stamp);
    const { identity, down } = prepareKeyDown(event, pressStamp);
    flushPendingKey();
    if (isText) {
      // iOS can report a printable key before starting an IME composition.
      setPendingKey({
        identity,
        down,
        stamp,
        char: {
          kind: "keyboard",
          type: "char",
          ...pressStamp,
          code: down.frame.code,
          key,
          modifiers: inputModifiers(event),
          autoRepeat: event.repeat,
        },
      });
      return true;
    }
    if (typesLineBreak(event)) {
      setPendingKey({ identity, down, stamp, char: null });
      return true;
    }
    event.preventDefault();
    forwardKeyDown(identity, down);
    return true;
  };

  /**
   * A key pressed before the grant. A bare modifier, or a Ctrl or Cmd chord,
   * is the start of an app shortcut rather than typing, and claims nothing.
   * Any other key asks for control (see `commitText`). A printable key is not
   * cancelled, so its text arrives as `input` and is held until the grant; a
   * key that types nothing, such as Enter, is held as itself.
   */
  const holdKeyForGrant = (
    event: ReactKeyboardEvent<ScreencastTextControl>,
  ): void => {
    const key = event.key;
    if (MODIFIER_KEYS.has(key)) return;
    if ((event.ctrlKey || event.metaKey) && !event.getModifierState("AltGraph"))
      return;
    armForGesture();
    if (refuseUntargetedKey(event) || key.length === 1) return;
    event.preventDefault();
    holdKey(event);
  };

  const onImeKeyDown = (
    event: ReactKeyboardEvent<ScreencastTextControl>,
  ): void => {
    // A new keystroke: the text of the one before it has come or never will.
    abandonedKey = null;
    if (refuseFieldKey(event) || activeDialog !== null) return;
    const key = event.key;
    if (handlePhysicalFieldKey(event)) return;
    if (handledFieldKey(event)) return;
    if (activeArmEpoch === null) {
      holdKeyForGrant(event);
      return;
    }
    if (isScreencastPasteChord(event.nativeEvent)) {
      claimedLocalCodes.add(event.code);
      return;
    }
    if (refuseUntargetedKey(event)) return;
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
    // Not taken while it could not be checked: whatever it types is refused
    // where it arrives (`commitText`).
    if (refusesUnchecked()) return;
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
    // The grant and a usable route may return in either order. Match a
    // release to the down still waiting in the queue before checking the arm.
    if (pendingInput.length > 0 && holdKeyUp(event)) return true;
    if (
      activeArmEpoch === null &&
      (source !== "ime" || !shouldHoldFieldInput())
    )
      return false;
    const code = screencastKeyCode(event);
    const identity =
      source === "outside"
        ? keyReleaseIdentity(code, event.key)
        : heldKeyIdentity(code, event, source === "ime");
    if (source === "ime" && pendingKey?.identity === identity) {
      flushPendingKey();
      // Its flush can queue an Enter for the grant (`flushKeyNamingNoField`).
      if (pendingInput.length > 0 && holdKeyUp(event)) return true;
    }
    const held = forwardedKeyDowns.get(identity);
    if (held === undefined) return false;
    forwardedKeyDowns.delete(identity);
    sendInput({
      kind: "key",
      identity,
      frame: {
        kind: "keyboard",
        type: "keyUp",
        code,
        // Keep the original platform and the release event's current modifiers.
        ...screencastHistoryKey(event, isMac(), held.hostIsMac),
        autoRepeat: event.repeat,
      },
    });
    return true;
  };

  const onImeKeyUp = (
    event: ReactKeyboardEvent<ScreencastTextControl>,
  ): void => {
    if (shouldHoldFieldInput()) {
      if (sendOwedKeyUp(event, "ime")) event.preventDefault();
      return;
    }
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

  const sendSyntheticKey = (name: "Enter" | "Backspace"): void => {
    const key: KeyReleaseEvent = {
      key: name,
      code: name,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
    };
    // It stands for an edit the field did not make, so nothing keeps it.
    if (refusesUnchecked() || typingTargetLost()) {
      tellTypingDropped();
      return;
    }
    const followsGrantQueue = typingNamesNoField();
    if (shouldHoldFieldInput() && !followsGrantQueue) {
      const { identity, down } = prepareKeyDown(key, typedStamp());
      sendInput({ kind: "key", identity, frame: down.frame });
      sendInput({ kind: "key", identity, frame: releaseOf(down.frame) });
      return;
    }
    if (activeArmEpoch === null || followsGrantQueue) {
      armForGesture();
      holdKey(key);
      holdKeyUp(key);
      settleTyping({ kind: "release" });
    } else {
      const { identity, down } = prepareKeyDown(key, typedStamp());
      forwardKeyDown(identity, down);
      sendOwedKeyUp(key, "ime");
    }
  };

  /** The open word's text, as its keyboard reports each update of it. */
  const noteWordText = (event: Event): void => {
    if (
      event instanceof InputEvent &&
      event.inputType === "insertCompositionText"
    )
      wordText = event.data ?? "";
  };

  /**
   * Input of a word whose rest is refused through its end: it reaches
   * nothing, and tells if it carries text (`tellRefusedWordInput`).
   */
  const refusedWordInput = (event: Event): boolean => {
    if (
      wordRefusedAt === null ||
      !(event instanceof InputEvent) ||
      !(
        event.isComposing ||
        event.inputType === "insertCompositionText" ||
        event.inputType === "insertFromComposition"
      )
    )
      return false;
    tellRefusedWordInput(event.data);
    return true;
  };

  const handleMirroredBeforeInput = (event: InputEvent): void => {
    const input = keyInput();
    if (input === null) return;
    if (event.inputType === "insertCompositionText") setPendingKey(null);
    queueFieldSelection(input);
    flushFieldSelection();
    beforeMirrorInput = readMirrorControl(input);
    if (
      !textField?.multiline &&
      (event.inputType === "insertLineBreak" ||
        event.inputType === "insertParagraph")
    ) {
      event.preventDefault();
      sendSyntheticKey("Enter");
    } else if (
      event.inputType === "deleteContentBackward" &&
      input.selectionStart === 0 &&
      input.selectionEnd === 0
    ) {
      event.preventDefault();
      sendSyntheticKey("Backspace");
    }
  };

  const handleFieldBeforeInput = (event: InputEvent): boolean => {
    if (!isKeyInput(event.target)) return false;
    noteWordText(event);
    if (refusedWordInput(event)) return true;
    if (isMirroring()) {
      handleMirroredBeforeInput(event);
      return true;
    }
    if (
      isCoarsePointer() &&
      event.inputType === "deleteContentBackward" &&
      !composing
    ) {
      // A non-cancelable deletion is handled by its input event instead.
      if (event.cancelable) {
        event.preventDefault();
        sendLegacyBackspace();
      }
      return true;
    }
    return false;
  };

  const resetLegacyInput = (input: ScreencastTextControl): void => {
    const sentinel = isCoarsePointer();
    input.value = sentinel ? KEY_INPUT_SENTINEL : "";
    if (sentinel) input.setSelectionRange(1, 1);
  };

  const sendLegacyBackspace = (): void => {
    const identity = keyReleaseIdentity("Backspace", "Backspace");
    if (forwardedKeyDowns.has(identity) || keysHeldForGrant().has(identity))
      return;
    sendSyntheticKey("Backspace");
  };

  /**
   * A word in the mirrored field. One started under a page dialog is not
   * taken, to its end.
   */
  const startFieldComposition = (input: ScreencastTextControl): void => {
    setPendingKey(null);
    beginWord();
    rejectedMark = activeDialog === null ? null : "displaced";
    if (rejectedMark === null) {
      queueFieldSelection(input);
      flushFieldSelection();
    }
    mirrorComposing = true;
    composing = true;
    beforeMirrorInput = readMirrorControl(input);
    reportComposing(true);
  };

  const endFieldComposition = (input: ScreencastTextControl): boolean => {
    if (wordRefusedAt !== null) {
      wordRefusedAt = null;
      const value = mirrorValue?.text ?? KEY_INPUT_SENTINEL;
      if (input.value !== value) input.value = value;
      return true;
    }
    if (!isMirroring()) return false;
    if (beforeMirrorInput !== null || activeDialog !== null)
      recordMirrorInput(input);
    mirrorComposing = false;
    composing = false;
    if (mirrorValue !== null) {
      const displaced = rejectedMark === "displaced";
      if (rejectedMark !== null) {
        // A word not taken that ends with text the field never got tells,
        // unless its input already did.
        if (displaced) tellDisplacedWord(input, mirrorValue);
        rejectedMark = null;
        beforeMirrorInput = null;
        if (input.value !== mirrorValue.text) input.value = mirrorValue.text;
        input.setSelectionRange(
          mirrorValue.selectionStart,
          mirrorValue.selectionEnd,
        );
      }
      const edit = displaced
        ? null
        : fieldMirror.commitComposition(mirrorValue, mirrorWindowStart);
      if (edit !== null) acceptFieldEdit(edit.editSeq);
      mirrorValue = {
        ...mirrorValue,
        composingStart: null,
        composingEnd: null,
      };
      settleTyping({ kind: "release" });
    }
    reportComposing(false);
    return true;
  };

  const handleFieldInput = (
    event: ReactInputEvent<ScreencastTextControl>,
  ): boolean => {
    if (!inputEnabled) return true;
    const native = event.nativeEvent;
    noteWordText(native);
    if (refusedWordInput(native)) return true;
    if (!isMirroring()) return false;
    if (pendingKey !== null && native instanceof InputEvent) {
      const typedItself =
        pendingKey.char === null
          ? native.inputType === "insertLineBreak" ||
            native.inputType === "insertParagraph"
          : native.inputType === "insertText" &&
            native.data === pendingKey.down.key;
      if (!native.isComposing && typedItself) {
        flushPendingKey();
        beforeMirrorInput = null;
        mirrorValue = readMirrorControl(event.currentTarget);
        return true;
      }
      setPendingKey(null);
    }
    recordMirrorInput(event.currentTarget);
    return true;
  };

  // A media event can invalidate the surface before React commits its hold.
  // Keep that veto independent of the latest presentation and transport.
  let geometryBlocked = false;
  let requestedAccess: ScreencastInputAccess = "all";
  const noteTouchAccess = (access: ScreencastInputAccess): void => {
    if (nativeTouches.size === 0) return;
    const now = performance.now();
    for (const touch of nativeTouches.values()) {
      const hold = touch.holds.at(-1);
      if (access === "all") {
        if (hold !== undefined) hold.until = now;
      } else if (inputAccess === "all") {
        touch.extraMovesLeft = 0;
        // At capacity, extend the newest hold through the gap. This can
        // veto a tap but can never expose motion from a discarded hold.
        if (hold && touch.holds.length >= MAX_PENDING_TOUCH_HOLDS)
          hold.until = null;
        else touch.holds.push({ from: now, until: null });
      }
    }
  };

  const syncAccess = (): void => {
    const access =
      geometryBlocked && requestedAccess === "all"
        ? "navigation"
        : requestedAccess;
    if (inputAccess === access) return;
    noteTouchAccess(
      access === "navigation" && changingEpoch() !== null ? "all" : access,
    );
    inputAccess = access;
    if (access !== "all") endMomentum();
    if (
      access !== "all" &&
      settleTyping({ kind: "retire", why: { kind: "access" } })
    )
      tellTypingDropped();
    if (access === "none") {
      publishFieldInput();
      return;
    }
    if (access === "navigation" && hasQueuedNavigation()) leaveTypingBehind();
    settleTyping({ kind: "release" });
  };

  return {
    activeArmEpoch: () => activeArmEpoch,
    desiredArmEpoch: () => desiredArmEpoch,
    activeDialog: () => activeDialog,
    setVisible: (next) => {
      visible = next;
    },
    setInputEnabled: (enabled) => {
      if (inputEnabled === enabled) return;
      // A native finger still down gets its cancel while input is still on,
      // under the arm that started it. After the disarm the cancel could only
      // be held, and held input is dropped when input returns.
      if (!enabled) abandonTouches(performance.now());
      inputEnabled = enabled;
      if (!enabled) clearLocalArm(true);
      else resetTransientInput();
      publishFieldInput();
    },
    setFrameSize: (next) => {
      frameSize = next;
    },
    setActiveDialog: (dialog) => {
      // A page dialog refuses presses from here on: a key not yet forwarded
      // and a composition under way are dropped. A key already forwarded is
      // still owed its up, which the host holds until the dialog closes.
      activeDialog = dialog;
      if (dialog !== null) {
        endMomentum();
        retireMirroredComposition("dialog");
        invalidateLegacyTextTarget("displaced");
      }
      publishFieldInput();
    },
    notePresentedFrame: (frame) => {
      if (frame.run < retiredBefore) return false;
      presentedFrame = frame;
      if (restampResumedKeys) settleTyping({ kind: "release" });
      return true;
    },
    retirePresentedFrame: retirePresentation,
    noteViewportEpoch: (epoch) => {
      // A new layout moves what the fling was scrolling, and every rect the
      // touch state holds; the host resends what is still up in the new one.
      if (epoch !== viewportEpoch) {
        endMomentum();
        clearTouchGestures();
      }
      viewportEpoch = epoch;
    },
    viewportEpoch: () => viewportEpoch,
    captureMode: () => captureMode,
    setCaptureMode: (mode) => {
      if (mode === captureMode) return;
      captureMode = mode;
      // Keep the painted cover while video decodes. A fallback starts a
      // different JPEG cast and cannot reuse the old sequence.
      if (mode === "jpeg") retirePresentation();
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
      if (transport === null) setActiveTransport(null);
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
    noteOpeningArmSent: (epoch, stillOpen) => {
      if (
        !streamOpen ||
        activeArmEpoch !== null ||
        desiredArmEpoch !== epoch ||
        pendingArmIsPreArm ||
        pendingInput.length !== 0 ||
        fieldQueueHolds() ||
        isMirroring() ||
        nativeTouches.size !== 0
      )
        return;
      // Require a JPEG received and painted after this subscription's claim.
      // A cover left by the previous stream cannot authorize a contact.
      const priorRun = receivedRun;
      armRequestOnWire = {
        epoch,
        mayStart: () =>
          stillOpen() &&
          captureMode === "jpeg" &&
          presentedFrame !== null &&
          presentedFrame.run > priorRun &&
          presentedFrame.run === receivedRun &&
          !isMirroring(),
      };
    },
    noteStreamOpened: (focused) => {
      // A replacement subscription starts with a new arm.
      refusedArm = armEpochCounter;
      refusedThrough = Number.MAX_SAFE_INTEGER;
      if (streamOpen) {
        failSentCopies(false);
        preserveFieldOnLoss = fieldIsFocused();
        rememberResumeField(true, true);
        resetLocalArmRefs(preserveFieldOnLoss ? "reconnect" : "disarm");
        listeners.onLocalArmCleared();
        preserveFieldOnLoss = false;
        fieldMirror.expectNewSubscription(lastSentEditSeq);
        mirrorReadyToSend = false;
        lastSentEditSeq = 0;
        highestPhysicalEdit = 0;
        lettersAhead = [];
      }
      // Both document revisions belong to one subscription, even when
      // the keyboard and its field survive a reconnect.
      textFocusDocument = null;
      touchDocument = null;
      streamOpen = true;
      if (!inputEnabled) return null;
      const resumeArm = makeResumeArm(focused);
      if (resumeArm !== null) return resumeArm;
      if (focused || hasQueuedNavigation()) return newArmRequest("arm");
      if (desiredArmEpoch === null) return null;
      return newArmRequest(pendingArmIsPreArm ? "preArm" : "arm");
    },
    noteCompositionCapability: (frame) => {
      const targetChanged =
        compositionCapability?.target?.targetToken !==
        frame.target?.targetToken;
      compositionCapability = frame;
      if (targetChanged) retireMirroredComposition("withdrawn");
    },
    noteTextFocus,
    noteTextField,
    preparePaste,
    noteNativeInputSupport: (supported) => {
      if (!supported) disableFieldMirror();
    },
    noteTextFieldReady: (supported) => {
      if (supported) textFieldSupported = true;
      else disableFieldMirror();
    },
    noteTextFocusReady: (supported) => {
      if (textFocusSupported !== null) return;
      textFocusSupported = supported;
      // A key input focused before support was known (a legacy hand-off) did
      // not get its focus from a tap's answer.
      if (
        followsPageTextFocus() &&
        !hasPendingTextFocusTap() &&
        !resumeStillFocused()
      )
        closeTextKeyboard(null);
    },
    hasTextFocusSupport: () => textFocusSupported === true,
    noteLocalFocusChange: () => {
      const sameResumeFocus = resumeStillFocused();
      localFocusVersion += 1;
      if (sameResumeFocus && resumeField !== null)
        resumeField = { ...resumeField, focusVersion: localFocusVersion };
      publishFieldInput();
    },
    noteCompositionEnded: (frame) => {
      const composition = openComposition;
      const { armEpoch, compositionId, targetToken } = frame;
      const scope = { armEpoch, compositionId, targetToken };
      if (
        settleTyping({
          kind: "retire",
          why: { kind: "word", why: "ended", scope },
        })
      )
        tellTypingDropped();
      if (composition === null) return;
      const mirror = composition.mirror;
      if (
        (activeArmEpoch ?? desiredArmEpoch) === frame.armEpoch &&
        mirror?.armEpoch === frame.armEpoch &&
        mirror.compositionId === frame.compositionId &&
        mirror.target.targetToken === frame.targetToken
      )
        resetMirroredComposition(composition);
    },
    setOpening: (value) => {
      opening = value;
    },
    setInputAccess: (access) => {
      requestedAccess = access;
      syncAccess();
    },
    setVideoGeometryBlocked: (blocked) => {
      if (geometryBlocked === blocked) return;
      geometryBlocked = blocked;
      if (blocked) {
        clearPictures();
        moveInput.cancel();
        wheelInput.cancel();
        // Do not replay a press from a picture we can no longer trust.
        // Retire unsent starts before cancelling contacts already on the wire.
        const dropped = pendingInput;
        dropHeldInput(
          (entry) =>
            entry.kind === "touch" ||
            entry.kind === "tap" ||
            entry.kind === "pointer" ||
            entry.kind === "wheel",
        );
        // No host settlement can arrive for a tagged release we retired.
        // The ID check preserves a different tap already on the wire.
        for (const entry of dropped) {
          if (entry.kind === "tap") endUnsentFocusTap(entry.up.focusTapId);
          else if (entry.kind === "pointer" || entry.kind === "touch")
            endUnsentFocusTap(entry.frame.focusTapId);
        }
        abandonPointers();
        clearTouchGestures();
      }
      syncAccess();
    },
    noteStreamLost: (redials) => {
      const wasStreamOpen = streamOpen;
      // Closed first, so retiring a word sends nothing on the lost stream.
      streamOpen = false;
      compositionCapability = null;
      rememberResumeField(redials, wasStreamOpen);
      preserveFieldOnLoss =
        redials &&
        isCoarsePointer() &&
        (isKeyInput(document.activeElement) || hasQueuedNavigation());
      if (!preserveFieldOnLoss) retireMirroredComposition("withdrawn");
      navUrl = null;
      navLoading = false;
      mirrorReadyToSend = false;
      if (redials && wasStreamOpen)
        fieldMirror.expectNewSubscription(lastSentEditSeq);
      lastSentEditSeq = 0;
      highestPhysicalEdit = 0;
      lettersAhead = [];
      // Typing under way on the stream that was lost is retired with its arm.
      // Input made while no stream was open goes once one opens, as if made
      // then.
      if (wasStreamOpen || !redials) {
        if (redials) {
          resetLocalArmRefs("reconnect");
          listeners.onLocalArmCleared();
        } else {
          clearLocalArm(false);
        }
      }
      if (!preserveFieldOnLoss) {
        textFocusSupported = null;
        textFocusEditable = null;
      }
      preserveFieldOnLoss = false;
      publishFieldInput();
    },
    noteStreamDetached: () => {
      if (resumeField !== null || textField?.mode === "mirrored")
        retireFieldMirror();
      resumeField = null;
    },
    noteArmed,
    noteTouchGestureFrame,
    beginTouchSelectionHandle,
    moveTouchSelectionHandle,
    endTouchSelectionHandle,
    chooseTouchMenuAction,
    dismissTouchMenu: () => {
      publishTouchGestures({ ...touchGestures, menu: null });
    },
    dismissTouchSelection,
    noteArmDisplaced: () => {
      resetLocalArmRefs("displaced");
      listeners.onLocalArmCleared();
    },
    cancelTouchForPinch,
    afterPressReachesHost: (run) => {
      // A first wheel must leave against the pictured layout before Fit.
      const wheel = wheelInput.take();
      if (wheel !== null) sendWheel(wheel);
      pressWaiters.push(run);
      settlePressWaiters();
    },
    notePreArmDenied: () => {
      preArmDenied = true;
    },
    noteTypingRefused: (armEpoch, seq) => {
      if (
        !streamOpen ||
        armEpoch > armEpochCounter ||
        (armEpoch === armEpochCounter && seq >= inputSequence) ||
        armEpoch < refusedArm ||
        (armEpoch === refusedArm && seq <= refusedThrough)
      )
        return;
      refusedArm = armEpoch;
      refusedThrough = seq;
      if (fieldNoticeTimer === null) publishField(true, false);
      else startFieldNotice();
    },
    noteInputAck: (armEpoch, lastSeq) => {
      if (armEpoch !== activeArmEpoch) return;
      if (unconsumedReliableSeq !== null && lastSeq >= unconsumedReliableSeq) {
        unconsumedReliableSeq = null;
      }
      if (lastMuxInputSeq === null || lastSeq < lastMuxInputSeq) return;
      lastMuxInputSeq = null;
      adoptPendingTransport();
      settlePressWaiters();
    },
    clearLocalArm,
    stopHearingLifts,
    noteViewerEnded: () => {
      failSentCopies(false);
      clearLocalArm(false);
    },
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
      if (!followsPageTextFocus()) keyInput()?.focus();
    },
    handleTileKeyDown: (event) => {
      const tile = refs.tileRef.current;
      if (tile === null) return;
      // Editing conventions win over physical browser chords. The IME input
      // forwards the event to the page; an address field keeps its own undo.
      if (isTextHistoryShortcut(event, isMac())) return;
      if (inputAccess !== "none" && isScreencastModChord(event, "l")) {
        event.preventDefault();
        event.stopPropagation();
        claimedLocalCodes.add(event.code);
        if (isKeyInput(document.activeElement)) {
          releaseForwardedPageKeys();
        }
        focusScreencastAddressBar(tile);
        return;
      }
      if (inputAccess !== "none" && isScreencastModChord(event, "r")) {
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
        if (isKeyInput(document.activeElement)) {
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
        if (isKeyInput(document.activeElement)) {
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
      if (isKeyInput(event.target)) return;
      sendOwedKeyUp(event, "outside");
    },
    handleBeforeInput: (event) => {
      if (!inputEnabled && isKeyInput(event.target)) {
        event.preventDefault();
        return;
      }
      if (handleFieldBeforeInput(event)) return;
      // The held key is about to become composed text, which reaches the page
      // when the composition ends.
      if (
        isKeyInput(event.target) &&
        event.inputType === "insertCompositionText"
      ) {
        setPendingKey(null);
      }
    },
    noteNavState: (url, loading) => {
      // A load can end while no stream is open to say so. A navigation still
      // waiting here has not begun.
      const ended =
        !loading && (navUrl === null ? !navigationWaits() : navLoading);
      // URL and loading changes invalidate ordinary typing. A mirrored word
      // uses the host's editable offer, which it withdraws on document commit.
      // The first URL report says where the page already was.
      const navigated = navUrl !== null && url !== navUrl;
      // Input made while a page loads is not for the page that will be there
      // (`holdKey`, `holdWheel`), so neither is what is held when a load is
      // heard of, whether it began since or was under way at the first report.
      const foundLoading = loading && !navLoading;
      if (navigated || foundLoading) {
        navigationGeneration += 1;
        for (const touch of nativeTouches.values()) touch.extraMovesLeft = 0;
        endMomentum();
        invalidateLegacyTextTarget("navigated");
        if (
          settleTyping({
            kind: "retire",
            why: {
              kind: "retarget",
              why: loading || navLoading ? "navigated" : "urlUpdated",
            },
          })
        )
          tellTypingDropped();
        carryHeldInputAcrossNavigation();
      }
      navUrl = url;
      navLoading = loading;
      return ended;
    },
    abandonKeystrokes,
    abandonPointers: () => {
      // Only browser abandonment ends refused contacts here. Releasing
      // page input during a temporary gate can leave fingers still down.
      endRefusedGesture();
      abandonPointers();
    },
    handleTouchMove: sendKeptTouchMoves,
    handleWheel: (event, surface) => {
      if (!inputEnabled || inputAccess !== "all") return;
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
        holdWheel(travel, null);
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
        if (!inputEnabled || inputAccess !== "all") return;
        if (followsPageTextFocus() || isWindowFocusRestore(event.target))
          return;
        keyInput()?.focus();
      },
      // iOS WebKit still sends a compatibility mousedown after we cancel
      // touch pointerdown. Its default takes focus from the key input. The
      // controller sets focus itself on an aimed press.
      onMouseDown: (event) => {
        event.preventDefault();
      },
      // A finger enters only as it presses, and its press arms at once: a
      // pre-arm then would be one more claim, replaced a moment later.
      onPointerEnter: (event) => {
        if (event.pointerType !== "touch") preArm();
      },
      // A speculative claim the pointer merely raised is released the moment
      // it leaves; a deliberate gesture arm is not, so control survives the
      // pointer wandering off the tile.
      onPointerLeave: () => {
        if (!gestureArmed) clearLocalArm(true);
      },
      // A finger is translated before it reaches the pointer path: forwarded
      // verbatim it becomes a mouse drag, which on the remote page selects
      // text rather than scrolling. A pen's primary press follows the same tap
      // settlement when the touch viewer can read page focus; its other
      // buttons keep the pointer path and their button.
      onPointerDown: (event) => {
        noteFingerDown(event);
        if (!inputEnabled) return;
        // A finger on a selection handle owns the gesture: the page gets no
        // contact until it lets go, so the selection is not dismissed.
        if (heldSelectionHandle !== null) {
          event.preventDefault();
          return;
        }
        const contact = isPageContact(event);
        if (contact && event.isPrimary) endRefusedGesture();
        // A press the page cannot take now never reaches it (K11): a mouse or
        // pen button is lost at its down, a contact only if it lifts as a tap.
        // A contact joining a refused gesture is refused with it, whatever
        // the gate says by then.
        if (
          !canStartPointer(event.pointerType) ||
          (contact && (opening || refusedTouches.size > 0))
        ) {
          if (contact) refuseTouch(event);
          else noteLostPress();
          return;
        }
        if (event.pointerType === "touch" && readNativeTouch?.() === true) {
          onNativeTouchDown(event);
          return;
        }
        if (contact) {
          onTouchPointerDown(event);
          return;
        }
        onPointerDown(event, false);
      },
      onPointerMove: (event) => {
        if (
          refusedTouches.has(event.pointerId) ||
          !inputEnabled ||
          (inputAccess !== "all" &&
            !(nativeTouches.has(event.pointerId) && canAimTouch()))
        ) {
          noteUnsentTravel(event);
          return;
        }
        if (
          event.pointerType === "touch" &&
          (nativeTouches.size > 0 || readNativeTouch?.() === true)
        ) {
          onNativeTouchMove(event);
          return;
        }
        if (
          event.pointerType === "touch" ||
          activeTouch?.pointerId === event.pointerId
        ) {
          onTouchPointerMove(event);
          return;
        }
        onPointerMove(event);
      },
      onPointerUp: (event) => {
        if (retiredTouches.delete(event.pointerId)) return;
        if (endRefusedTouch(event, false)) return;
        if (!inputEnabled) return;
        if (
          event.pointerType === "touch" &&
          (nativeTouches.size > 0 || readNativeTouch?.() === true)
        ) {
          onNativeTouchEnd(event, false);
          settlePressWaiters();
          return;
        }
        if (
          event.pointerType === "touch" ||
          activeTouch?.pointerId === event.pointerId
        ) {
          onTouchPointerUp(event);
        } else {
          onPointerUp(event);
        }
        settlePressWaiters();
      },
      onPointerCancel: (event) => {
        if (retiredTouches.delete(event.pointerId)) return;
        if (endRefusedTouch(event, true)) return;
        if (!inputEnabled) return;
        if (
          event.pointerType === "touch" &&
          (nativeTouches.size > 0 || readNativeTouch?.() === true)
        ) {
          onNativeTouchEnd(event, true);
          settlePressWaiters();
          return;
        }
        if (
          event.pointerType === "touch" ||
          activeTouch?.pointerId === event.pointerId
        ) {
          onTouchPointerCancel(event);
        } else {
          onPointerCancel(event);
        }
        settlePressWaiters();
      },
      onLostPointerCapture: (event) => {
        if (!nativeTouches.has(event.pointerId)) return;
        onNativeTouchEnd(event, true);
        settlePressWaiters();
      },
      onContextMenu: (event) => {
        if (
          activeArmEpoch !== null ||
          pendingInput.some(
            (entry) =>
              entry.kind === "pointer" &&
              entry.frame.type === "down" &&
              entry.frame.button === "right",
          )
        ) {
          event.preventDefault();
        }
      },
    },
    imeHandlers: {
      onFocus: (event) => {
        if (!inputEnabled) return;
        if (
          isCoarsePointer() &&
          !isMirroring() &&
          event.currentTarget.value === ""
        ) {
          event.currentTarget.value = KEY_INPUT_SENTINEL;
          event.currentTarget.setSelectionRange(1, 1);
        }
        if (event.currentTarget === spentMirroredInput)
          spentMirroredInput = null;
        // I-open: on a touch viewer that follows page focus, the key inputs
        // gain focus only from the rule engine's own call.
        const restored = isWindowFocusRestore(event.target);
        if (
          followsPageTextFocus() &&
          event.currentTarget !== ruleFocusTarget &&
          !isKeyInput(event.relatedTarget) &&
          (!restored || textFocusEditable !== true)
        ) {
          closeTextKeyboard(null);
          return;
        }
        // Returning to the window does not claim the page again.
        if (restored) return;
        armForGesture();
      },
      onBlur: (event) => {
        // Focus leaving the key input within the window lets go of the
        // page's field. A window that leaves keeps its focused element and
        // hands it back (`abandonKeystrokes`), and the controller's own
        // restart refocuses at once.
        if (
          !restartingImeFocus &&
          event.currentTarget.ownerDocument.hasFocus() &&
          settleTyping({
            kind: "retire",
            why: { kind: "word", why: "discarded", scope: null },
          })
        )
          tellTypingDropped();
        // A pending arm keeps its held input during the paired move.
        if (
          activeArmEpoch === null &&
          event.currentTarget === mirroredImeHandoffFrom
        )
          return;
        // The document can still identify physical keys by code after focus
        // leaves. An empty code cannot identify a glyph changed by Shift
        // outside the IME, so release it from the frame we actually sent.
        releaseForwardedKeys(true);
      },
      onKeyDown: (event) => {
        if (inputEnabled && (fieldIsFocused() || inputAccess === "all"))
          onImeKeyDown(event);
      },
      onKeyUp: onImeKeyUp,
      onPaste: (event) => {
        if (!inputEnabled) return;
        leaveWaitingKey();
        if (!visible) return;
        event.preventDefault();
        pasteText(event.clipboardData.getData("text/plain"));
      },
      onCompositionStart: (event) => {
        if (!inputEnabled) return;
        if (isMirroring()) {
          startFieldComposition(event.currentTarget);
          return;
        }
        if (event.currentTarget === spentMirroredInput) return;
        // The key that started it is part of the composition, not a key.
        setPendingKey(null);
        beginWord();
        composing = true;
        // A word for a field with no mirror that starts while the page cannot
        // take it, or after a lost press, is not taken: its end types nothing,
        // and tells only if it has text.
        const refused = refusesUnchecked() || typingTargetLost();
        const mirror =
          refused || isCoarsePointer() ? null : startMirroredComposition();
        openComposition = {
          input: event.currentTarget,
          heldBefore: event.currentTarget.value,
          mirror,
          nativeEndRequested: false,
        };
        compositionCommitted = null;
        compositionVoidedBy = null;
        if (refused) compositionVoidedBy = "displaced";
        else if (mirror === null && activeArmEpoch === null && navLoading) {
          // An unarmed legacy composition can outlive an ambiguous same-URL load.
          compositionVoidedBy = "navigated";
        }
        reportComposing(true);
        // A route that supports marking must already have a deliberate arm.
        if (mirror !== null || refused) return;
        // Composing is typing into the tab: ask for control now, so the grant
        // is usually back before the text is committed.
        if (activeArmEpoch === null) armForGesture();
        else if (compositionVoidedBy === null) engageControl();
      },
      onCompositionEnd: (event) => {
        if (!inputEnabled) return;
        tellRefusedWordInput(event.data);
        if (endFieldComposition(event.currentTarget)) return;
        if (event.currentTarget === spentMirroredInput) return;
        // `composing` is cleared by a lost or refused arm, which cannot end
        // the keyboard's own composition. Its eventual end, however the
        // keyboard finalizes it, belongs to the control that is gone, and
        // must neither be typed nor ask the new owner for control.
        const open = openComposition;
        if (open?.mirror && event.currentTarget !== open.input) return;
        const ownComposition = composing;
        composing = false;
        reportComposing(false);
        // One legacy composition is open at a time. Clear its proxy once it
        // has ended so later key-mode input starts from the sentinel.
        if (openComposition !== null) openComposition.input.value = "";
        openComposition = null;
        resetLegacyInput(event.currentTarget);
        if (!ownComposition) return;
        if (open?.mirror) {
          finishMirroredComposition(open.mirror, event.data);
          return;
        }
        const added = addedToComposition(event.data);
        if (added === "") return;
        // A word that was not taken tells at its end.
        if (compositionVoidedBy === null) commitText(added, typedStamp());
        else tellTypingDropped();
        if (compositionVoidedBy === "navigated") claimControl();
      },
      onInput: (event) => {
        if (handleFieldInput(event)) return;
        if (event.currentTarget === spentMirroredInput) {
          event.currentTarget.value = "";
          return;
        }
        if (composing) {
          onImeComposingInput(event);
          return;
        }
        resetLegacyInput(event.currentTarget);
        const native = event.nativeEvent;
        if (!(native instanceof InputEvent)) return;
        if (isCoarsePointer() && native.inputType === "deleteContentBackward") {
          sendLegacyBackspace();
          return;
        }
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
      onSelect: (event) => {
        queueFieldSelection(event.currentTarget);
      },
    },
  };
}

type TouchMenuActionInput = Extract<
  ScreencastTouchGestureInput,
  { readonly kind: "touchMenuAction" }
>;

interface PendingCopy {
  readonly cuts: boolean;
  readonly resolve: (text: string) => void;
  /** Nothing reached the clipboard: the person is told once. */
  readonly fail: () => void;
  /** Ended where another notice already tells what was lost. */
  readonly withdraw: () => void;
}

type TouchSelectionHandleInput = Extract<
  ScreencastTouchGestureInput,
  { readonly kind: "touchSelectionHandle" }
>;

/** A sent frame's control identity, as the host names it back. */
function copyKey(armEpoch: number, seq: number): string {
  return `${armEpoch}:${seq}`;
}

/** The menu actions the host answers with `clipboardText`. */
const TOUCH_MENU_COPIES: ReadonlySet<ScreencastTouchMenuAction> = new Set([
  "copy",
  "cut",
  "copyLinkAddress",
  "copyLinkText",
  "copyImageAddress",
]);

function maySendWhileHeld(frame: ScreencastInputFrame): boolean {
  return (
    (frame.kind === "keyboard" && frame.type === "keyUp") ||
    (frame.kind === "composition" && frame.operation.kind === "cancel") ||
    (frame.kind === "pointer" &&
      (frame.type === "up" ||
        frame.type === "touchEnd" ||
        frame.type === "touchCancel"))
  );
}

interface RafCoalescer<F> {
  readonly schedule: (frame: F) => void;
  /** Emits whatever is pending right now (a discrete frame needs it ordered ahead). */
  readonly flush: () => void;
  /** Takes pending input before a caller chooses how to send it. */
  readonly take: () => F | null;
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
function rafCoalescer<F>(
  merge: (pending: F, next: F) => F,
  emit: (frame: F) => void,
): RafCoalescer<F> {
  let pending: F | null = null;
  let raf: number | null = null;

  const cancelRaf = (): void => {
    if (raf === null) return;
    window.cancelAnimationFrame(raf);
    raf = null;
  };
  const take = (): F | null => {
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
 * Which channel a frame belongs on, or `null` for the mux. A move carries its
 * whole position, so it is droppable and takes the unordered lossy channel;
 * everything a page would mis-handle out of order or missing takes the
 * reliable one, a wheel included, which is a step from the one before it. Nav
 * frames ride `sendInput` too and are control - they stay on the mux.
 * The host follows each finger by its sequence, so a native contact's frames
 * are never dropped: they take the reliable channel, on a host that reads
 * them there (`channelTouch`), and the mux otherwise.
 */
function inputTransportLabel(
  frame: ScreencastInputFrame,
  channelTouch: boolean,
): BrowserInputChannelLabel | null {
  // The host reads the channels in the 2.1 shape, which has no stamp. Input
  // typed on a JPEG keeps its stamp, so it goes on the mux even when the
  // plane has turned to video since.
  if (frame.kind === "keyboard" || frame.kind === "insertText") {
    return frame.castSequence === undefined ? "input-reliable" : null;
  }
  if (frame.kind !== "pointer") return null;
  if (isTouchFrame(frame)) return channelTouch ? "input-reliable" : null;
  return frame.type === "move" ? "input-lossy" : "input-reliable";
}

function isTouchFrame(frame: ScreencastInputFrame): boolean {
  return frame.kind === "pointer" && frame.type.startsWith("touch");
}

function focusScreencastAddressBar(tile: HTMLElement): void {
  const input = tile.querySelector('input[aria-label="Browser address"]');
  if (!(input instanceof HTMLInputElement)) return;
  input.focus();
  input.select();
}
