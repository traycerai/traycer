import {
  recordTabReloadKey,
  tabForReloadKey,
} from "../../../menu/tab-reload-key";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import type { Input, InputEvent, MouseInputEvent } from "electron";
import type {
  BrowserCdpResult,
  BrowserCdpTarget,
} from "@traycer/protocol/host/browser/contracts";
import type { BrowserCdpTextEditOperation } from "@traycer/protocol/host/browser/cdp-contracts";
import {
  BROWSER_FIELD_READER_OBSERVE,
  type BrowserFieldReaderSample,
} from "@traycer/protocol/host/browser/field-reader";
import type { BrowserViewAgentFocusSignal } from "@traycer-clients/shared/platform/browser-view";
import type {
  BrowserDebugLease,
  BrowserFieldEditResult,
} from "../../debug/browser-debug-session";
import { BrowserDebugSession } from "../../debug/browser-debug-session";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";
import { BrowserFieldObserver } from "../browser-field-observer";
import { BrowserInputTurn } from "../browser-input-turn";
import type { MouseSender } from "../browser-view-mouse-aim";
import { FIELD_SAMPLE } from "./input-event-fixtures";
import {
  BrowserViewAgentFocus,
  READY_TO_COMMIT_EVENT,
  type BrowserCdpInputCommand,
} from "../browser-view-agent-focus";
import { BrowserViewDebugSessions } from "../debug-session-for";
import type { BrowserViewEntry } from "../browser-view-entry";
import { BrowserViewEntryRegistry } from "../browser-view-entry-registry";
import { NativeBrowserViewLifecycle } from "../native-browser-view-lifecycle";
import { debuggerKey, FROM_DEBUGGER, personKey } from "./input-event-fixtures";
import { holdsAppKey } from "../../../app/held-guest-focus";

const WINDOW_ID = "window-1";
const TARGET: BrowserCdpTarget = { kind: "root" };
const ENSURE_FOCUSED_FRAME = `(() => {
  const active = document.activeElement;
  if (active === null || active === document.body || active === document.documentElement) window.focus();
})()`;
const NOT_SENT =
  "Input not sent: the app window was reloading or not responding, or the tab closed";
const PRESS = {
  kind: "cdpDispatchMouseEvent",
  type: "mousePressed",
  x: 4,
  y: 5,
  button: "left",
  clickCount: 1,
  deltaX: null,
  deltaY: null,
} as const satisfies BrowserCdpInputCommand;
const POINTER_PRESS = {
  kind: "cdpDispatchPointerEvent",
  type: "mousePressed",
  x: 4,
  y: 5,
  button: "left",
  buttons: 1,
  modifiers: 0,
  clickCount: 1,
  deltaX: null,
  deltaY: null,
  frameDocument: null,
} as const satisfies BrowserCdpInputCommand;
const POINTER_WHEEL = {
  ...POINTER_PRESS,
  type: "mouseWheel",
  button: "none",
  buttons: 0,
  clickCount: 0,
  deltaX: 40,
  deltaY: -120,
} as const satisfies BrowserCdpInputCommand;
const MOUSE_WHEEL = {
  ...PRESS,
  type: "mouseWheel",
  button: "none",
  clickCount: 0,
  deltaX: 40,
  deltaY: -120,
} as const satisfies BrowserCdpInputCommand;
const POINTER_BUTTONLESS_PRESS = {
  ...POINTER_PRESS,
  button: "none",
  buttons: 0,
} as const satisfies BrowserCdpInputCommand;
const TOUCH_START = {
  kind: "cdpDispatchTouchEvent",
  type: "touchStart",
  touchPoints: [{ x: 4, y: 5, id: 1 }],
  modifiers: null,
  timestamp: null,
  frameDocument: null,
} as const satisfies BrowserCdpInputCommand;
const KEY = {
  kind: "cdpDispatchKeyEvent",
  type: "keyDown",
  key: "a",
  code: null,
  text: null,
  modifiers: null,
  unmodifiedText: null,
  windowsVirtualKeyCode: null,
  location: null,
  isKeypad: null,
  autoRepeat: null,
  commands: null,
} as const satisfies BrowserCdpInputCommand;
const KEY_UP = {
  ...KEY,
  type: "keyUp",
} as const satisfies BrowserCdpInputCommand;
const NATIVE_KEY = {
  ...KEY,
  kind: "cdpDispatchNativeKeyEvent",
  frameDocument: null,
} as const satisfies BrowserCdpInputCommand;
const INSERT_TEXT = {
  kind: "cdpInsertText",
  text: "insert text",
} as const satisfies BrowserCdpInputCommand;
const NATIVE_TEXT = {
  kind: "cdpInsertNativeText",
  text: "native text",
  frameDocument: null,
} as const satisfies BrowserCdpInputCommand;
/** Installs an edit whose whole body is work that needs the window's focus. */
function setFocusedFieldEdit(
  session: BrowserDebugSession,
  body: (
    operation: BrowserCdpTextEditOperation,
    ensureAllowed: () => void,
  ) => Promise<BrowserFieldEditResult>,
): void {
  session.setFieldEditHandler((operation, ensureAllowed, withFocus) =>
    withFocus(() => body(operation, ensureAllowed)),
  );
}

const FIELD_EDIT = {
  kind: "cdpApplyTextEdit",
  operation: {
    kind: "edit",
    documentToken: "document-1",
    targetToken: "target-1",
    deleteBefore: 0,
    deleteAfter: 0,
    replaceComposing: false,
    expectedSelection: null,
    text: "field text",
    composing: false,
  },
} as const satisfies BrowserCdpInputCommand;
const TOUCH_END = {
  ...TOUCH_START,
  type: "touchEnd",
  touchPoints: [],
} as const satisfies BrowserCdpInputCommand;
const TOUCH_MOVE = {
  ...TOUCH_START,
  type: "touchMove",
} as const satisfies BrowserCdpInputCommand;
const MOUSE_OK: BrowserCdpResult = { kind: "cdpDispatchMouseEvent", ok: true };
const POINTER_OK: BrowserCdpResult = {
  kind: "cdpDispatchPointerEvent",
  ok: true,
};
const KEY_OK: BrowserCdpResult = { kind: "cdpDispatchKeyEvent", ok: true };
const TOUCH_OK: BrowserCdpResult = {
  kind: "cdpDispatchTouchEvent",
  ok: true,
};
const NOT_SENT_KEY: BrowserCdpResult = {
  kind: "cdpDispatchKeyEvent",
  ok: false,
  error: { kind: "cdp_error", message: NOT_SENT, code: null },
};
const NOT_SENT_DETACHED: BrowserCdpResult = {
  kind: "cdpDispatchKeyEvent",
  ok: false,
  error: { kind: "not_attached", message: NOT_SENT, code: null },
};
const BUTTONLESS_NONE = {
  kind: "cdpDispatchMouseEvent",
  type: "mousePressed",
  x: 4,
  y: 5,
  button: "none",
  clickCount: 1,
  deltaX: null,
  deltaY: null,
} as const satisfies BrowserCdpInputCommand;
const BUTTONLESS_NULL: BrowserCdpInputCommand = {
  kind: "cdpDispatchMouseEvent",
  type: "mousePressed",
  x: 4,
  y: 5,
  button: null,
  clickCount: 1,
  deltaX: null,
  deltaY: null,
};

type PageName = "app" | "agent" | "owner";

interface FocusedFrame {
  readonly processId: number;
  readonly routingId: number;
  isDestroyed(): boolean;
}

function focusedFrame(processId: number, routingId: number): FocusedFrame {
  return {
    processId,
    routingId,
    isDestroyed: () => false,
  };
}

const APP_FRAME = focusedFrame(1, 1);
const TILE_FRAME = focusedFrame(2, 2);
const OTHER_FRAME = focusedFrame(9, 9);

interface RecordedCommand {
  readonly page: PageName;
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly at: number;
}

interface RecordedAttach {
  readonly page: PageName;
  readonly version: string;
  readonly at: number;
}

interface PlayedMouse {
  readonly page: PageName;
  readonly button: string;
  readonly dropped: boolean;
  readonly moved: boolean;
}

class FocusWindow extends FakeWebContents {
  focused = true;
  private frame: FocusedFrame | null = APP_FRAME;

  constructor() {
    super();
    Object.defineProperty(this, "focusedFrame", {
      configurable: true,
      get: () => {
        if (this.destroyed) throw new Error("Object has been destroyed");
        return this.frame;
      },
    });
  }

  setFocusedFrame(frame: FocusedFrame | null): void {
    this.frame = frame;
  }

  get webContents(): FocusWindow {
    return this;
  }

  isFocused(): boolean {
    return this.focused;
  }

  focus(): void {
    this.focused = true;
    this.emit("focus");
  }

  blur(): void {
    this.focused = false;
    this.emit("blur");
  }
}

function mouseDown(button: string): MouseInputEvent {
  const mouse: MouseInputEvent = { type: "mouseDown", x: 0, y: 0 };
  Reflect.set(mouse, "button", button);
  return mouse;
}

function mouseDownInput(button: string): InputEvent {
  const input: InputEvent = { type: "mouseDown" };
  Reflect.set(input, "button", button);
  return input;
}

function heldKey(
  type: "keyDown" | "keyUp",
  key: string,
  code: string,
  shift: boolean,
  control: boolean,
  alt: boolean,
  meta: boolean,
  location: number,
  isAutoRepeat: boolean,
): Input {
  return {
    type,
    key,
    code,
    isAutoRepeat,
    isComposing: false,
    shift,
    control,
    alt,
    meta,
    location,
    modifiers: [],
  };
}

function physicalKeyCode(code: string): number | null {
  const codes = PHYSICAL_KEY_CODES.get(code);
  if (codes === undefined) return null;
  const [linux, windows, mac] = codes;
  let native: number | null = linux;
  if (process.platform === "darwin") native = mac;
  else if (process.platform === "win32") native = windows;
  if (native === null || native === 0) return null;
  return native;
}

const PHYSICAL_KEY_CODES = new Map<
  string,
  readonly [number, number, number | null]
>([
  ["KeyA", [0x26, 0x1e, 0x00]],
  ["KeyB", [0x38, 0x30, 0x0b]],
  ["KeyC", [0x36, 0x2e, 0x08]],
  ["KeyD", [0x28, 0x20, 0x02]],
  ["KeyQ", [0x18, 0x10, 0x0c]],
  ["Digit5", [0x0e, 0x06, 0x17]],
  ["Numpad5", [0x54, 0x4c, 0x57]],
  ["Numpad7", [0x4f, 0x47, 0x59]],
  ["F5", [0x47, 0x3f, 0x60]],
  ["Period", [0x3c, 0x34, 0x2f]],
  ["Enter", [0x24, 0x1c, 0x24]],
  ["ArrowLeft", [0x71, 0xe04b, 0x7b]],
]);

function cdpKey(
  type: string,
  key: string,
  code: string,
  modifiers: number,
  autoRepeat: boolean,
  isKeypad: boolean,
  location: number,
  keyCode: number | null,
  text: string | null,
): Record<string, unknown> {
  const event: Record<string, unknown> = {
    type,
    key,
    code,
    modifiers,
    autoRepeat,
    isKeypad,
    location,
  };
  if (text !== null) {
    event.text = text;
    event.unmodifiedText = text;
  }
  if (keyCode !== null) event.windowsVirtualKeyCode = keyCode;
  const native = physicalKeyCode(code);
  if (native !== null) event.nativeVirtualKeyCode = native;
  const commands =
    type === "rawKeyDown" ? darwinEditCommands(key, modifiers) : null;
  if (commands !== null) event.commands = commands;
  return event;
}

function darwinEditCommands(
  key: string,
  modifiers: number,
): readonly string[] | null {
  if (process.platform !== "darwin") return null;
  const chord: string[] = [];
  if ((modifiers & 2) !== 0) chord.push("ctrl");
  if ((modifiers & 1) !== 0) chord.push("alt");
  if ((modifiers & 8) !== 0) chord.push("shift");
  if ((modifiers & 4) !== 0) chord.push("meta");
  chord.push(/^[a-z]$/i.test(key) ? key.toLowerCase() : key);
  const commands = DARWIN_EDIT_COMMANDS.get(chord.join("+"));
  if (commands === undefined) return null;
  return commands;
}

const DARWIN_EDIT_COMMANDS = new Map<string, readonly string[]>([
  ["F5", ["complete"]],
  ["Home", ["scrollToBeginningOfDocument"]],
  ["ctrl+a", ["moveToBeginningOfParagraph"]],
  ["meta+a", ["selectAll"]],
]);

function keyAEvents(
  modifiers: number,
  types: boolean,
): Record<string, unknown>[] {
  const down = cdpKey(
    "rawKeyDown",
    "a",
    "KeyA",
    modifiers,
    false,
    false,
    0,
    0x41,
    "a",
  );
  if (!types) return [down];
  return [
    down,
    cdpKey("char", "a", "KeyA", modifiers, false, false, 0, 0x41, "a"),
  ];
}

function chromiumHeldEvents(
  superTypes: boolean,
  altGrTypes: boolean,
): Record<string, unknown>[] {
  return [
    cdpKey("rawKeyDown", "a", "KeyA", 0, false, false, 0, 0x41, "a"),
    cdpKey("char", "a", "KeyA", 0, false, false, 0, 0x41, "a"),
    cdpKey("rawKeyDown", "Enter", "Enter", 0, false, false, 0, 0x0d, "\r"),
    cdpKey("char", "Enter", "Enter", 0, false, false, 0, 0x0d, "\r"),
    cdpKey(
      "rawKeyDown",
      "ArrowLeft",
      "ArrowLeft",
      0,
      false,
      false,
      0,
      0x25,
      null,
    ),
    cdpKey("rawKeyDown", "5", "Digit5", 0, false, false, 0, 0x35, "5"),
    cdpKey("char", "5", "Digit5", 0, false, false, 0, 0x35, "5"),
    cdpKey("rawKeyDown", "5", "Numpad5", 0, false, true, 0, 0x65, "5"),
    cdpKey("char", "5", "Numpad5", 0, false, true, 0, 0x65, "5"),
    cdpKey("rawKeyDown", "Home", "Numpad7", 0, false, true, 0, 0x24, null),
    cdpKey("rawKeyDown", "F5", "F5", 0, false, false, 0, 0x74, null),
    cdpKey("rawKeyDown", ".", "Period", 0, false, false, 0, 0xbe, "."),
    cdpKey("char", ".", "Period", 0, false, false, 0, 0xbe, "."),
    cdpKey(
      "rawKeyDown",
      "Unidentified",
      "KeyQ",
      0,
      false,
      false,
      0,
      0x51,
      null,
    ),
    ...keyAEvents(4, superTypes),
    cdpKey("rawKeyDown", "a", "KeyA", 2, false, false, 0, 0x41, "a"),
    ...keyAEvents(3, altGrTypes),
    cdpKey("keyUp", "a", "KeyA", 0, false, false, 0, 0x41, null),
    cdpKey("rawKeyDown", "b", "KeyB", 0, true, false, 0, 0x42, "b"),
    cdpKey("char", "b", "KeyB", 0, true, false, 0, 0x42, "b"),
    cdpKey("rawKeyDown", "c", "KeyC", 0, false, false, 1, 0x43, "c"),
    cdpKey("char", "c", "KeyC", 0, false, false, 1, 0x43, "c"),
    cdpKey("rawKeyDown", "d", "KeyD", 0, false, false, 2, 0x44, "d"),
    cdpKey("char", "d", "KeyD", 0, false, false, 2, 0x44, "d"),
    cdpKey(
      "rawKeyDown",
      "Unmapped",
      "Unmapped",
      0,
      false,
      false,
      0,
      null,
      null,
    ),
  ];
}

async function expectChromiumHeldKeys(
  superTypes: boolean,
  altGrTypes: boolean,
): Promise<void> {
  const h = new FocusHarness();
  h.holdDeliveries = true;
  h.holdMouseAnswers = true;
  const pending = h.dispatch(PRESS);
  await untilQueued(h, "app");
  const before = h.buttonlessCount();
  const keys = [
    heldKey("keyDown", "a", "KeyA", false, false, false, false, 0, false),
    heldKey("keyDown", "Enter", "Enter", false, false, false, false, 0, false),
    heldKey(
      "keyDown",
      "ArrowLeft",
      "ArrowLeft",
      false,
      false,
      false,
      false,
      0,
      false,
    ),
    heldKey("keyDown", "5", "Digit5", false, false, false, false, 0, false),
    heldKey("keyDown", "5", "Numpad5", false, false, false, false, 3, false),
    heldKey("keyDown", "Home", "Numpad7", false, false, false, false, 3, false),
    heldKey("keyDown", "F5", "F5", false, false, false, false, 0, false),
    heldKey("keyDown", ".", "Period", false, false, false, false, 0, false),
    heldKey(
      "keyDown",
      "Unidentified",
      "KeyQ",
      false,
      false,
      false,
      false,
      0,
      false,
    ),
    heldKey("keyDown", "a", "KeyA", false, false, false, true, 0, false),
    heldKey("keyDown", "a", "KeyA", false, true, false, false, 0, false),
    heldKey("keyDown", "a", "KeyA", false, true, true, false, 0, false),
    heldKey("keyUp", "a", "KeyA", false, false, false, false, 0, false),
    heldKey("keyDown", "b", "KeyB", false, false, false, false, 0, true),
    heldKey("keyDown", "c", "KeyC", false, false, false, false, 1, false),
    heldKey("keyDown", "d", "KeyD", false, false, false, false, 2, false),
    heldKey(
      "keyDown",
      "Unmapped",
      "Unmapped",
      false,
      false,
      false,
      false,
      0,
      false,
    ),
  ];
  for (const key of keys) {
    expect(h.focus.redirectStrayKey(h.entry, key)).toBe(true);
  }
  expect(h.buttonlessCount()).toBe(before);
  h.flush();
  expect(h.keyCommands("app")).toEqual(
    chromiumHeldEvents(superTypes, altGrTypes),
  );
  h.releaseMouseAnswers();
  await pending;
}

function strayKey(key: string, code: string): Record<string, unknown>[] {
  const keyCode = key.toUpperCase().charCodeAt(0);
  return [
    cdpKey("rawKeyDown", key, code, 0, false, false, 0, keyCode, key),
    cdpKey("char", key, code, 0, false, false, 0, keyCode, key),
  ];
}

let focusConstructor: typeof BrowserViewAgentFocus = BrowserViewAgentFocus;

function textField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isFocusSignal(
  payload: unknown,
): payload is BrowserViewAgentFocusSignal {
  if (typeof payload !== "object" || payload === null || !("kind" in payload)) {
    return false;
  }
  const kind: unknown = Reflect.get(payload, "kind");
  if (kind === "begin" || kind === "end") {
    return typeof Reflect.get(payload, "bracketId") === "string";
  }
  if (kind === "personPress") {
    return typeof Reflect.get(payload, "registrationId") === "string";
  }
  if (kind === "reclaim") {
    return typeof Reflect.get(payload, "reclaimId") === "string";
  }
  return false;
}

function createEntry(
  registrationId: string,
  agent: boolean,
): { readonly entry: BrowserViewEntry; readonly contents: FakeWebContents } {
  const contents = new FakeWebContents();
  contents.debugger.attached = agent;
  const tabKey = {
    hostId: "host-1",
    sessionId: "session-1",
    tabId: `tab-${registrationId}`,
  };
  const lifecycle = new NativeBrowserViewLifecycle();
  lifecycle.completeProvisioning({ ...tabKey, registrationId }, null);
  lifecycle.accept();
  const lease: BrowserDebugLease = {
    ready: () => Promise.resolve(),
    release: () => undefined,
  };
  const entry: BrowserViewEntry = {
    surface: {
      windowId: WINDOW_ID,
      viewTabId: tabKey.tabId,
      paneId: "pane",
      tileInstanceId: `tile-${registrationId}`,
      pageSessionId: "page",
    },
    surfaceBindingId: null,
    guestKey: `guest-${registrationId}`,
    identity: {
      key: tabKey,
      registrationId,
      lifecycleWindowId: WINDOW_ID,
      ensuredOnConnectionId: null,
      lifecycle,
    },
    profile: "primary",
    partition: "persist:traycer-browser",
    webContents: contents,
    listeners: {},
    desiredVisible: true,
    requestedUrl: "https://example.test",
    currentUrl: "https://example.test",
    currentTitle: "Example",
    status: "ready",
    statusReason: null,
    navigationAttempt: 0,
    findState: {
      appRequestId: 0,
      query: "",
      matchCase: false,
      sessionsByElectronRequestId: new Map(),
    },
    certificateError: null,
    debugSession: null,
    seedLease: null,
    agentCdpLease: agent ? lease : null,
    annotationSession: null,
    devToolsWindow: null,
    rendererResetPending: false,
    internalNavigation: false,
    succeededByReplacement: false,
    closePromise: null,
  };
  return { entry, contents };
}

class FocusHarness {
  readonly window = new FocusWindow();
  readonly signals: BrowserViewAgentFocusSignal[] = [];
  readonly commands: RecordedCommand[] = [];
  readonly attaches: RecordedAttach[] = [];
  readonly played: PlayedMouse[] = [];
  /** For each press with a button delivered to a tile, whether it read as injected. */
  readonly injected: boolean[] = [];
  /** For each such press, whether it read exactly as the person's. */
  readonly people: Array<MouseSender | null> = [];
  attachment = 1;
  windowAvailable = true;
  holdDeliveries = false;
  holdMouseAnswers = false;
  refuseMouse = false;
  moveOnDelivery = true;
  failEvaluates = 0;
  /** Answers each tab page's Runtime.evaluate while set. */
  answerEvaluate:
    | ((params: Record<string, unknown>) => Promise<unknown>)
    | null = null;
  /** While set, the tab's focus emulation answers only once it resolves. */
  focusEmulationGate: Promise<void> | null = null;
  holdBeginAcks = false;
  /** The scale the guard's next `bracketOpened` carries; absent while undefined. */
  guestScale: number | undefined = undefined;
  tileFrame: FocusedFrame = TILE_FRAME;
  beforeRealPress: (() => void) | null = null;
  isRemoteDebuggingOn = false;
  readonly focus: BrowserViewAgentFocus;
  readonly entry: BrowserViewEntry;
  readonly owner: BrowserViewEntry;
  readonly entryContents: FakeWebContents;
  readonly ownerContents: FakeWebContents;
  readonly session: BrowserDebugSession;
  private readonly detachSpy: MockInstance<() => void>;
  private readonly pendingMouse: Array<{
    readonly page: PageName;
    readonly resolve: (value: unknown) => void;
    readonly reject: (reason: Error) => void;
  }> = [];
  private readonly deliveryQueue: Array<() => void> = [];
  private readonly frameTreeGates = new Map<
    PageName,
    { readonly gate: Promise<void>; readonly started: () => void }
  >();
  private readonly commandGates = new Map<
    string,
    {
      readonly gate: Promise<void>;
      readonly started: () => void;
      readonly response: unknown;
    }
  >();
  private clock = 0;
  private nextContextId = 10;

  /** Whether the agent's tab is on its way to another document. */
  isPageChanging = false;

  constructor() {
    const registry = new BrowserViewEntryRegistry<BrowserViewEntry>();
    const agent = createEntry("agent", true);
    const owner = createEntry("owner", false);
    this.entry = agent.entry;
    this.owner = owner.entry;
    this.entryContents = agent.contents;
    this.ownerContents = owner.contents;
    registry.register(this.entry);
    registry.register(this.owner);
    this.watch("app", this.window);
    this.watch("agent", this.entryContents);
    this.watch("owner", this.ownerContents);
    this.detachSpy = vi.spyOn(this.window.debugger, "detach");
    this.session = new BrowserDebugSession({
      webContents: this.entryContents,
      onDetached: () => undefined,
      interceptFileChooser: () => false,
      isPageChanging: () => this.isPageChanging,
    });
    vi.spyOn(this.session, "isReady").mockReturnValue(true);
    vi.spyOn(this.session, "attachment").mockImplementation(
      () => this.attachment,
    );
    this.focus = new focusConstructor({
      entries: registry,
      debugSessions: new BrowserViewDebugSessions({
        onDetached: () => undefined,
        isOnScreen: () => false,
        isPageChanging: () => this.isPageChanging,
      }),
      getWindow: () => (this.windowAvailable ? this.window : null),
      isRemoteDebuggingOn: () => this.isRemoteDebuggingOn,
      send: (_windowId, _channel, payload) => {
        if (!isFocusSignal(payload)) return false;
        this.signals.push(payload);
        if (payload.kind === "begin") {
          const bracketId = payload.bracketId;
          const guestScale = this.guestScale;
          if (!this.holdBeginAcks) {
            queueMicrotask(() => {
              this.focus.report(WINDOW_ID, {
                kind: "bracketOpened",
                bracketId,
                ...(guestScale === undefined ? {} : { guestScale }),
              });
            });
          }
        }
        return true;
      },
    });
    this.focus.report(WINDOW_ID, { kind: "guardStarted" });
  }

  dispatch(command: BrowserCdpInputCommand): Promise<BrowserCdpResult> {
    return this.dispatchChecked(command, () => null);
  }

  /** `refusal` is read as the input is sent, after any preparation. */
  dispatchChecked(
    command: BrowserCdpInputCommand,
    refusal: () => string | null,
  ): Promise<BrowserCdpResult> {
    return this.focus.dispatchInput(
      this.entry,
      this.session,
      TARGET,
      command,
      this.session.inputResetCount(),
      refusal,
    );
  }

  dispatchOn(
    entry: BrowserViewEntry,
    contents: FakeWebContents,
    command: BrowserCdpInputCommand,
  ): Promise<BrowserCdpResult> {
    const session = new BrowserDebugSession({
      webContents: contents,
      onDetached: () => undefined,
      interceptFileChooser: () => false,
      isPageChanging: () => false,
    });
    vi.spyOn(session, "isReady").mockReturnValue(true);
    vi.spyOn(session, "attachment").mockImplementation(() => this.attachment);
    return this.focus.dispatchInput(
      entry,
      session,
      TARGET,
      command,
      session.inputResetCount(),
      () => null,
    );
  }

  deferNextFrameTree(page: PageName): {
    readonly started: Promise<void>;
    readonly release: () => void;
  } {
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.frameTreeGates.set(page, { gate, started: markStarted });
    return { started, release };
  }

  deferNextCommand(
    page: PageName,
    method: string,
    response: unknown,
  ): { readonly started: Promise<void>; readonly release: () => void } {
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.commandGates.set(`${page}:${method}`, {
      gate,
      started: markStarted,
      response,
    });
    return { started, release };
  }

  flush(): void {
    this.holdDeliveries = false;
    const queued = this.deliveryQueue.splice(0);
    for (const play of queued) play();
  }

  deliverNext(): void {
    const play = this.deliveryQueue.shift();
    if (play === undefined) throw new Error("no queued mouse delivery");
    play();
  }

  releaseMouseAnswers(): void {
    this.holdMouseAnswers = false;
    const pending = this.pendingMouse.splice(0);
    for (const answer of pending) answer.resolve({});
  }

  pendingMouseCount(): number {
    return this.pendingMouse.length;
  }

  detachCalls(): number {
    return this.detachSpy.mock.calls.length;
  }

  focusTile(page: "agent" | "owner"): void {
    this.setTileFrame(this.entryContents, page === "agent");
    this.setTileFrame(this.ownerContents, page === "owner");
  }

  clearTiles(): void {
    this.setTileFrame(this.entryContents, false);
    this.setTileFrame(this.ownerContents, false);
  }

  closeWindow(): void {
    this.window.emit("closed");
    this.windowAvailable = false;
  }

  stopGuard(): void {
    this.focus.report(WINDOW_ID, { kind: "guardStopped" });
  }

  refuseHostAttachment(): void {
    vi.spyOn(this.window.debugger, "attach").mockImplementation(() => {
      throw new Error("host debugger attach refused");
    });
  }

  /** Whether a press of the person's on the agent tile reads as injected. */
  personPressesAgentTile(): boolean {
    this.focus.handleGuestMouse(this.entry, mouseDown("left"));
    return this.focus.takeInjectedPress(this.entry);
  }

  /** How a press of the person's on the agent tile reads. */
  personTakesAgentTile(): {
    injected: boolean;
    sender: MouseSender | null;
  } {
    this.focus.handleGuestMouse(this.entry, mouseDown("left"));
    return this.focus.takePress(this.entry);
  }

  emitAppPress(button: string): boolean {
    let prevented = false;
    this.window.emit(
      "before-mouse-event",
      {
        preventDefault: (): void => {
          prevented = true;
        },
      },
      mouseDown(button),
    );
    return prevented;
  }

  emitAppKey(input: Input): boolean {
    let prevented = false;
    this.window.emit(
      "before-input-event",
      {
        preventDefault: (): void => {
          prevented = true;
        },
      },
      input,
    );
    return prevented;
  }

  answerReclaim(appFocused: boolean): void {
    this.focus.report(WINDOW_ID, {
      kind: "reclaimed",
      reclaimId: this.reclaimId(),
      appFocused,
    });
  }

  reclaimId(): string {
    const reclaim = this.signals.findLast(
      (signal) => signal.kind === "reclaim",
    );
    if (reclaim === undefined || reclaim.kind !== "reclaim") {
      throw new Error("reclaim was not signaled");
    }
    return reclaim.reclaimId;
  }

  reclaimCount(): number {
    return this.signals.filter((signal) => signal.kind === "reclaim").length;
  }

  inputTrace(): string[] {
    return this.commands
      .filter(
        (command) =>
          command.method === "Input.dispatchMouseEvent" ||
          command.method === "Input.dispatchKeyEvent",
      )
      .map((command) => {
        const type = textField(command.params.type);
        const button = textField(command.params.button);
        const key = textField(command.params.key);
        return `${command.page}:${type}:${button}:${key}`;
      });
  }

  matching(page: PageName, method: string): Record<string, unknown>[] {
    return this.commands
      .filter((command) => command.page === page && command.method === method)
      .map((command) => command.params);
  }

  keyCommands(page: PageName): Record<string, unknown>[] {
    return this.matching(page, "Input.dispatchKeyEvent");
  }

  buttonless(page: PageName): Record<string, unknown>[] {
    return this.matching(page, "Input.dispatchMouseEvent").filter(
      (params) => params.button === "none",
    );
  }

  buttonlessCount(): number {
    return this.commands.filter(
      (command) =>
        command.method === "Input.dispatchMouseEvent" &&
        command.params.button === "none",
    ).length;
  }

  mousePresses(page: PageName): number {
    return this.buttonless(page).filter(
      (params) => params.type === "mousePressed",
    ).length;
  }

  mouseTypes(page: PageName): string[] {
    return this.matching(page, "Input.dispatchMouseEvent").map((params) =>
      textField(params.type),
    );
  }

  agentPress(): Record<string, unknown> | null {
    const found = this.commands.find(
      (command) =>
        command.page === "agent" &&
        command.method === "Input.dispatchMouseEvent" &&
        command.params.button === "left",
    );
    return found === undefined ? null : found.params;
  }

  attachStamp(page: PageName): number | null {
    const found = this.attaches.find((attach) => attach.page === page);
    return found === undefined ? null : found.at;
  }

  commandStamp(page: PageName, method: string): number | null {
    const found = this.commands.find(
      (command) => command.page === page && command.method === method,
    );
    return found === undefined ? null : found.at;
  }

  private watch(page: PageName, contents: FakeWebContents): void {
    const attach = contents.debugger.attach.bind(contents.debugger);
    vi.spyOn(contents.debugger, "attach").mockImplementation(
      (version: string) => {
        this.attaches.push({ page, version, at: this.stamp() });
        attach(version);
      },
    );
    vi.spyOn(contents.debugger, "sendCommand").mockImplementation(
      (
        method: string,
        params: Record<string, unknown>,
        sessionId: string | undefined,
      ) => {
        void sessionId;
        this.commands.push({ page, method, params, at: this.stamp() });
        return this.answer(page, method, params);
      },
    );
    const detach = contents.debugger.detach.bind(contents.debugger);
    vi.spyOn(contents.debugger, "detach").mockImplementation(() => {
      detach();
      this.failPendingMouse(page);
    });
  }

  private failPendingMouse(page: PageName): void {
    const pending = this.pendingMouse.splice(0);
    const left = pending.filter((answer) => answer.page !== page);
    this.pendingMouse.push(...left);
    for (const answer of pending) {
      if (answer.page === page) answer.reject(new Error("debugger detached"));
    }
  }

  private answer(
    page: PageName,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const commandKey = `${page}:${method}`;
    const commandGate = this.commandGates.get(commandKey);
    if (commandGate !== undefined) {
      this.commandGates.delete(commandKey);
      commandGate.started();
      return commandGate.gate.then(() => commandGate.response);
    }
    if (method === "Page.getFrameTree") {
      const gate = this.frameTreeGates.get(page);
      if (gate !== undefined) {
        this.frameTreeGates.delete(page);
        gate.started();
        return gate.gate.then(() => ({
          frameTree: { frame: { id: "main-frame" } },
        }));
      }
      return Promise.resolve({ frameTree: { frame: { id: "main-frame" } } });
    }
    if (
      method === "Emulation.setFocusEmulationEnabled" &&
      this.focusEmulationGate !== null
    ) {
      return this.focusEmulationGate.then(() => ({}));
    }
    if (method === "Page.createIsolatedWorld") {
      this.nextContextId += 1;
      return Promise.resolve({ executionContextId: this.nextContextId });
    }
    if (method === "Runtime.evaluate") {
      if (this.failEvaluates > 0) {
        this.failEvaluates -= 1;
        return Promise.reject(new Error("evaluate failed"));
      }
      if (this.answerEvaluate !== null && page === "agent")
        return this.answerEvaluate(params);
      return Promise.resolve({});
    }
    if (method === "Input.dispatchMouseEvent") {
      if (this.refuseMouse) return Promise.reject(new Error("mouse refused"));
      this.noteMouse(page, params);
      if (this.holdMouseAnswers) {
        return new Promise((resolve, reject) => {
          this.pendingMouse.push({ page, resolve, reject });
        });
      }
      return Promise.resolve({});
    }
    return Promise.resolve({});
  }

  private noteMouse(page: PageName, params: Record<string, unknown>): void {
    if (params.type !== "mousePressed") return;
    const play = (): void => {
      this.playMouse(page, params);
    };
    if (this.holdDeliveries) this.deliveryQueue.push(play);
    else play();
  }

  private playMouse(page: PageName, params: Record<string, unknown>): void {
    const button = textField(params.button);
    if (
      button !== "none" &&
      page === "agent" &&
      this.beforeRealPress !== null
    ) {
      const hook = this.beforeRealPress;
      this.beforeRealPress = null;
      hook();
    }
    let dropped = false;
    if (page === "app") {
      this.window.emit(
        "before-mouse-event",
        {
          preventDefault: (): void => {
            dropped = true;
          },
        },
        mouseDown(button),
      );
    } else {
      dropped = this.focus.handleGuestMouse(this.tile(page), mouseDown(button));
      if (button !== "none") {
        const press = this.focus.takePress(this.tile(page));
        this.injected.push(press.injected);
        this.people.push(press.sender);
      }
    }
    let moved = false;
    if (!dropped && this.moveOnDelivery) {
      moved = true;
      if (page === "app") {
        this.window.setFocusedFrame(APP_FRAME);
        this.clearTiles();
        if (button === "none") {
          this.window.emit("input-event", {}, mouseDownInput("none"));
        }
      } else if (button === "none") {
        this.focusTile(page);
        this.focus.handleGuestInput(this.tile(page), mouseDownInput("none"));
      } else {
        this.focusTile(page);
      }
    }
    this.played.push({ page, button, dropped, moved });
  }

  private tile(page: "agent" | "owner"): BrowserViewEntry {
    return page === "agent" ? this.entry : this.owner;
  }

  private setTileFrame(contents: FakeWebContents, focused: boolean): void {
    Object.defineProperty(contents, "focusedFrame", {
      configurable: true,
      value: focused ? this.tileFrame : null,
    });
  }

  private stamp(): number {
    this.clock += 1;
    return this.clock;
  }
}

function nextTurn(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

async function untilQueued(h: FocusHarness, page: PageName): Promise<void> {
  await vi.waitFor(() => {
    expect(h.buttonless(page).length).toBeGreaterThan(0);
  });
  expect(h.played).toEqual([]);
}

function reportAppFocus(h: FocusHarness, reclaimId: string | null): void {
  h.focus.report(WINDOW_ID, { kind: "appFocused", reclaimId });
}

function reportReclaimStarting(h: FocusHarness): void {
  h.focus.report(WINDOW_ID, {
    kind: "reclaimStarting",
    reclaimId: h.reclaimId(),
  });
}

async function untilButtonless(
  h: FocusHarness,
  page: PageName,
  before: number,
): Promise<void> {
  await vi.waitFor(() => {
    expect(h.buttonless(page).length).toBeGreaterThan(before);
  });
}

interface QueuedHandOn {
  readonly h: FocusHarness;
  readonly pending: Promise<BrowserCdpResult>;
  readonly reclaimId: string;
}

async function queueStuckReclaim(): Promise<{
  readonly h: FocusHarness;
  readonly pending: Promise<BrowserCdpResult>;
}> {
  const h = new FocusHarness();
  h.holdDeliveries = true;
  h.holdMouseAnswers = true;
  const pending = h.dispatch(PRESS);
  await untilQueued(h, "app");
  h.window.setFocusedFrame(null);
  expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(true);
  h.flush();
  expect(h.reclaimCount()).toBe(1);
  return { h, pending };
}

async function queueHandOn(): Promise<QueuedHandOn> {
  const h = new FocusHarness();
  h.window.setFocusedFrame(null);
  h.holdDeliveries = true;
  h.holdMouseAnswers = true;
  const pending = h.dispatch(PRESS);
  await untilQueued(h, "app");
  expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
  h.flush();
  expect(h.reclaimCount()).toBe(1);
  h.holdDeliveries = true;
  h.window.setFocusedFrame(APP_FRAME);
  h.clearTiles();
  h.answerReclaim(false);
  return { h, pending, reclaimId: h.reclaimId() };
}

async function finishHandOn(handOn: QueuedHandOn): Promise<void> {
  handOn.h.releaseMouseAnswers();
  await handOn.pending;
}

async function queueTileKey(): Promise<{
  h: FocusHarness;
  pending: Promise<BrowserCdpResult>;
}> {
  const h = new FocusHarness();
  h.focusTile("owner");
  expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
  h.focus.handleGuestInput(h.owner, mouseDownInput("left"));
  h.holdDeliveries = true;
  h.holdMouseAnswers = true;
  const pending = h.dispatch(PRESS);
  await untilQueued(h, "app");
  expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(true);
  return { h, pending };
}

function ownerHandOn(h: FocusHarness): PlayedMouse | undefined {
  return h.played.findLast(
    (play) => play.page === "owner" && play.button === "none",
  );
}

async function withPlatform(
  platform: "linux" | "darwin",
  run: () => Promise<void>,
): Promise<void> {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  if (descriptor === undefined) {
    throw new Error("process.platform cannot be stubbed");
  }
  const previous = focusConstructor;
  vi.resetModules();
  Object.defineProperty(process, "platform", {
    configurable: true,
    enumerable: descriptor.enumerable,
    writable: true,
    value: platform,
  });
  try {
    const loaded = await import("../browser-view-agent-focus");
    focusConstructor = loaded.BrowserViewAgentFocus;
    await run();
  } finally {
    Object.defineProperty(process, "platform", descriptor);
    focusConstructor = previous;
    vi.resetModules();
  }
}

async function expectTriggeringCharacter(): Promise<void> {
  const h = new FocusHarness();
  h.holdDeliveries = true;
  h.holdMouseAnswers = true;
  const pending = h.dispatch(PRESS);
  await untilQueued(h, "app");
  expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(true);
  h.flush();
  expect(h.keyCommands("app")).toEqual(strayKey("a", "KeyA"));
  const before = h.keyCommands("app").length;
  expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(true);
  expect(h.keyCommands("app").slice(before)).toEqual([]);
  await nextTurn();
  expect(h.keyCommands("app").slice(before)).toEqual(strayKey("b", "KeyB"));
  h.releaseMouseAnswers();
  await pending;
}

function expectPressBracket(
  h: FocusHarness,
  expectedPress: Record<string, unknown>,
): void {
  expect(h.inputTrace()).toEqual([
    "app:mousePressed:none:",
    "app:mouseReleased:none:",
    "agent:mousePressed:left:",
    "app:mousePressed:none:",
    "app:mouseReleased:none:",
  ]);
  expect(h.agentPress()).toEqual(expectedPress);
  const offView = { x: -1, y: -1, button: "none" };
  expect(h.buttonless("app")).toEqual([
    { type: "mousePressed", ...offView },
    { type: "mouseReleased", ...offView },
    { type: "mousePressed", ...offView },
    { type: "mouseReleased", ...offView },
  ]);
  expect(h.played).toEqual([
    { page: "app", button: "none", dropped: true, moved: false },
    { page: "agent", button: "left", dropped: false, moved: true },
    { page: "app", button: "none", dropped: false, moved: true },
  ]);
}

describe("BrowserViewAgentFocus", () => {
  it("refuses input prepared before renewal and sends input issued after it", async () => {
    const h = new FocusHarness();
    const lease = h.session.acquire();
    await lease.ready();
    const frameTree = h.deferNextFrameTree("agent");
    const oldInput = h.dispatch({
      kind: "cdpInsertText",
      text: "old-input",
    });
    await frameTree.started;
    expect(
      h.commands.some(
        (command) =>
          command.page === "agent" && command.method === "Input.insertText",
      ),
    ).toBe(false);

    h.attachment += 1;
    h.session.renewAttachment();
    await lease.ready();
    await expect(
      h.dispatch({ kind: "cdpInsertText", text: "new-input" }),
    ).resolves.toEqual({ kind: "cdpInsertText", ok: true });
    frameTree.release();

    await expect(oldInput).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: {
        message: "The tab's input was reset before this was sent.",
      },
    });
    expect(
      h.commands
        .filter(
          (command) =>
            command.page === "agent" && command.method === "Input.insertText",
        )
        .map((command) => command.params),
    ).toEqual([{ text: "new-input" }]);
    lease.release();
  });

  const unavailableNativeInputs = [
    { name: "keyDown", command: KEY, method: "Input.dispatchKeyEvent" },
    { name: "keyUp", command: KEY_UP, method: "Input.dispatchKeyEvent" },
    {
      name: "native key",
      command: NATIVE_KEY,
      method: "Input.dispatchKeyEvent",
    },
    { name: "insert text", command: INSERT_TEXT, method: "Input.insertText" },
    {
      name: "native text",
      command: NATIVE_TEXT,
      method: "Input.insertText",
    },
    { name: "field edit", command: FIELD_EDIT, method: "Input.insertText" },
  ] as const;

  it.each(unavailableNativeInputs)(
    "refuses $name when no app window is available",
    async ({ command, method }) => {
      const h = new FocusHarness();
      h.closeWindow();

      await expect(h.dispatch(command)).resolves.toMatchObject({
        kind: command.kind,
        ok: false,
        error: { kind: "cdp_error", message: NOT_SENT, code: null },
      });
      expect(h.matching("agent", method)).toEqual([]);
    },
  );

  it.each(unavailableNativeInputs)(
    "refuses $name when the app debugger cannot provide a host",
    async ({ command, method }) => {
      const h = new FocusHarness();
      h.stopGuard();
      h.refuseHostAttachment();

      await expect(h.dispatch(command)).resolves.toMatchObject({
        kind: command.kind,
        ok: false,
        error: { kind: "cdp_error", message: NOT_SENT, code: null },
      });
      expect(h.window.debugger.attach).toHaveBeenCalledTimes(1);
      expect(h.window.debugger.isAttached()).toBe(false);
      expect(h.matching("agent", method)).toEqual([]);
    },
  );

  it("continues to send a touch move when no app host is available", async () => {
    const h = new FocusHarness();
    // A move means nothing without a finger down.
    await expect(h.dispatch(TOUCH_START)).resolves.toEqual(TOUCH_OK);
    h.stopGuard();
    h.refuseHostAttachment();

    await expect(h.dispatch(TOUCH_MOVE)).resolves.toEqual(TOUCH_OK);
    expect(h.matching("agent", "Input.dispatchTouchEvent")).toEqual([
      expect.objectContaining({ type: "touchStart" }),
      expect.objectContaining({ type: "touchMove" }),
    ]);
  });

  it.each([
    { what: "a touch", command: TOUCH_START },
    { what: "a native key", command: NATIVE_KEY },
    { what: "native text", command: NATIVE_TEXT },
    { what: "a text edit", command: FIELD_EDIT },
  ])(
    "asks the page nothing about its focus for $what while it loads, and does for a key",
    async ({ command }) => {
      const h = new FocusHarness();
      Object.defineProperty(h.entryContents, "mainFrame", {
        value: {
          processId: 1,
          isDestroyed: () => false,
          framesInSubtree: [{ processId: 1, isDestroyed: () => false }],
        },
      });
      setFocusedFieldEdit(h.session, () =>
        Promise.resolve({ outcome: "applied", sample: null }),
      );
      h.isPageChanging = true;

      await expect(h.dispatch(command)).resolves.toMatchObject({
        kind: command.kind,
        ok: true,
      });

      expect(h.matching("agent", "Runtime.evaluate")).toEqual([]);
      await expect(h.dispatch(KEY)).resolves.toEqual(KEY_OK);
      expect(h.matching("agent", "Runtime.evaluate")).not.toEqual([]);
    },
  );

  describe("a load that starts while input waits for the page", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Sends `command` and leaves it waiting on the page's answer to `question`. */
    async function waitingOnPage(
      question: "focused frame" | "frame tree",
      command: BrowserCdpInputCommand,
    ) {
      const h = new FocusHarness();
      // Only a page asked before has a world to put the question in.
      if (question === "focused frame") await h.dispatch(NATIVE_KEY);
      const asked =
        question === "focused frame"
          ? h.deferNextCommand("agent", "Runtime.evaluate", {})
          : h.deferNextFrameTree("agent");
      const sentBefore = h.keyCommands("agent").length;
      vi.useFakeTimers({
        toFake: [
          "Date",
          "setTimeout",
          "clearTimeout",
          "setInterval",
          "clearInterval",
          "setImmediate",
          "performance",
        ],
      });
      let settled = false;
      const pending = h.dispatch(command).then((result) => {
        settled = true;
        return result;
      });
      await asked.started;
      h.isPageChanging = true;
      return {
        asked,
        pending,
        isSettled: () => settled,
        keysSent: () => h.keyCommands("agent").length - sentBefore,
      };
    }

    it.each([
      { question: "focused frame" as const },
      { question: "frame tree" as const },
    ])(
      "sends a native key 50 ms later, without the $question",
      async ({ question }) => {
        const input = await waitingOnPage(question, NATIVE_KEY);

        await vi.advanceTimersByTimeAsync(49);
        expect(input.isSettled()).toBe(false);
        expect(input.keysSent()).toBe(0);
        await vi.advanceTimersByTimeAsync(1);

        expect(input.isSettled()).toBe(true);
        await expect(input.pending).resolves.toMatchObject({ ok: true });
        expect(input.keysSent()).toBe(1);
      },
    );

    it.each([
      { question: "focused frame" as const },
      { question: "frame tree" as const },
    ])(
      "keeps the agent's key waiting for the $question",
      async ({ question }) => {
        const input = await waitingOnPage(question, KEY);

        await vi.advanceTimersByTimeAsync(500);
        expect(input.isSettled()).toBe(false);
        expect(input.keysSent()).toBe(0);

        input.asked.release();
        await expect(input.pending).resolves.toEqual(KEY_OK);
        expect(input.keysSent()).toBe(1);
      },
    );
  });

  it.each([
    {
      whose: "a viewer's",
      command: {
        ...POINTER_WHEEL,
        frameDocument: {
          captureGeneration: 1,
          navigationGeneration: 1,
          viewGeneration: null,
        },
      },
      result: POINTER_OK,
      asks: false,
    },
    { whose: "an agent's", command: MOUSE_WHEEL, result: MOUSE_OK, asks: true },
  ])(
    "asks the page about its focus for $whose wheel turn while it loads: $asks",
    async ({ command, result, asks }) => {
      const h = new FocusHarness();
      Object.defineProperty(h.entryContents, "mainFrame", {
        value: {
          processId: 1,
          isDestroyed: () => false,
          framesInSubtree: [{ processId: 1, isDestroyed: () => false }],
        },
      });
      h.isPageChanging = true;

      await expect(h.dispatch(command)).resolves.toEqual(result);

      expect(h.matching("agent", "Runtime.evaluate").length > 0).toBe(asks);
    },
  );

  it("still delivers a key to the focused agent page", async () => {
    const h = new FocusHarness();
    h.focusTile("agent");

    await expect(h.dispatch(KEY)).resolves.toEqual(KEY_OK);
    expect(h.keyCommands("agent")).toEqual([
      expect.objectContaining({ type: "keyDown", key: "a" }),
    ]);
  });

  it.each([
    { name: "CDP key", command: KEY, method: "Input.dispatchKeyEvent" },
    {
      name: "native key",
      command: NATIVE_KEY,
      method: "Input.dispatchKeyEvent",
    },
    { name: "CDP text", command: INSERT_TEXT, method: "Input.insertText" },
    {
      name: "native text",
      command: NATIVE_TEXT,
      method: "Input.insertText",
    },
  ] as const)(
    "does not send $name after the person takes focus while target routing waits",
    async ({ command, method }) => {
      const h = new FocusHarness();
      h.clearTiles();
      const route = h.deferNextFrameTree("agent");
      const pending = h.dispatch(command);
      await route.started;

      expect(h.matching("agent", method)).toEqual([]);
      expect(h.mousePresses("agent")).toBe(0);
      expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
      h.focusTile("owner");
      route.release();

      await expect(pending).resolves.toMatchObject({
        kind: command.kind,
        ok: false,
        error: { kind: "cdp_error", message: NOT_SENT, code: null },
      });
      expect(h.matching("agent", method)).toEqual([]);
      expect(h.mousePresses("agent")).toBe(0);
    },
  );

  it.each([
    { name: "CDP key", command: KEY, method: "Input.dispatchKeyEvent" },
    { name: "CDP text", command: INSERT_TEXT, method: "Input.insertText" },
  ] as const)(
    "preserves $name callback refusal while target routing waits",
    async ({ command, method }) => {
      const h = new FocusHarness();
      let refusal: string | null = null;
      const route = h.deferNextFrameTree("agent");
      const pending = h.dispatchChecked(command, () => refusal);
      await route.started;
      refusal = "the caller refused this input";
      route.release();

      await expect(pending).resolves.toMatchObject({
        kind: command.kind,
        ok: false,
        error: {
          kind: "cdp_error",
          message: "the caller refused this input",
          code: null,
        },
      });
      expect(h.matching("agent", method)).toEqual([]);
    },
  );

  it("refuses a pointer event whose page changed while focus was being prepared, and sends the guest nothing", async () => {
    const h = new FocusHarness();
    let prepared!: () => void;
    h.focusEmulationGate = new Promise<void>((resolve) => {
      prepared = resolve;
    });
    let changed = false;
    const pending = h.dispatchChecked(POINTER_PRESS, () =>
      changed ? "the page changed" : null,
    );
    // Preparation is waiting on the tab's focus emulation.
    await vi.waitFor(() =>
      expect(
        h.matching("agent", "Emulation.setFocusEmulationEnabled"),
      ).toHaveLength(1),
    );
    expect(h.agentPress()).toBeNull();

    changed = true;
    prepared();

    await expect(pending).resolves.toEqual({
      kind: "cdpDispatchPointerEvent",
      ok: false,
      error: { kind: "cdp_error", message: "the page changed", code: null },
    });
    expect(h.agentPress()).toBeNull();
  });

  it.each([
    ["remote", POINTER_WHEEL],
    ["agent", MOUSE_WHEEL],
  ] as const)(
    "scales %s wheel deltas by each input's own guestScale",
    async (_name, wheel) => {
      const h = new FocusHarness();
      h.guestScale = 217 / 402;
      await h.dispatch(wheel);
      h.guestScale = 335 / 402;
      await h.dispatch(wheel);

      expect(h.matching("agent", "Input.dispatchMouseEvent")).toMatchObject([
        {
          type: "mouseWheel",
          deltaX: 40 * (217 / 402),
          deltaY: -120 * (217 / 402),
        },
        {
          type: "mouseWheel",
          deltaX: 40 * (335 / 402),
          deltaY: -120 * (335 / 402),
        },
      ]);
    },
  );

  it.each([
    ["absent", undefined],
    ["zero", 0],
    ["negative", -0.5],
    ["NaN", Number.NaN],
    ["infinite", Number.POSITIVE_INFINITY],
  ])(
    "sends a remote wheel unscaled when guestScale is %s",
    async (_name, scale) => {
      const h = new FocusHarness();
      h.guestScale = scale;
      await h.dispatch(POINTER_WHEEL);

      expect(h.matching("agent", "Input.dispatchMouseEvent")).toMatchObject([
        { type: "mouseWheel", deltaX: 40, deltaY: -120 },
      ]);
    },
  );

  it("leaves a remote click unscaled under a guestScale", async () => {
    const h = new FocusHarness();
    h.guestScale = 217 / 402;
    await h.dispatch(POINTER_PRESS);

    expect(h.matching("agent", "Input.dispatchMouseEvent")).toMatchObject([
      { type: "mousePressed", x: 4, y: 5, button: "left" },
    ]);
  });

  it.each([
    {
      path: "in a window that runs no guard",
      arrange: (h: FocusHarness): void => {
        h.stopGuard();
      },
    },
    {
      path: "with no app host to send it through",
      arrange: (h: FocusHarness): void => {
        h.stopGuard();
        h.refuseHostAttachment();
      },
    },
  ])(
    "scales a wheel's travel by the density's box, and leaves its point, $path",
    async ({ arrange }) => {
      const h = new FocusHarness();
      h.entry.debugSession = h.session;
      vi.spyOn(h.entryContents, "getZoomFactor").mockReturnValue(1.25);
      await h.session.setViewportDensityOverride({
        width: 390,
        height: 844,
        deviceScaleFactor: 2.5,
        scale: 1.25,
        boxScale: 1.25,
      });
      arrange(h);

      await h.dispatch(POINTER_WHEEL);

      expect(h.matching("agent", "Input.dispatchMouseEvent")).toMatchObject([
        { type: "mouseWheel", x: 4, y: 5, deltaX: 32, deltaY: -96 },
      ]);
    },
  );

  it("treats touchStart as a document-gated press", async () => {
    const h = new FocusHarness();
    await expect(
      h.dispatchChecked(TOUCH_START, () => "the page changed"),
    ).resolves.toEqual({
      kind: "cdpDispatchTouchEvent",
      ok: false,
      error: { kind: "cdp_error", message: "the page changed", code: null },
    });
    expect(h.matching("agent", "Input.dispatchTouchEvent")).toEqual([]);
  });

  it.each(["applied", "failed"] as const)(
    "keeps guest focus until a field edit %s and hands it back after it settles",
    async (outcome) => {
      const h = new FocusHarness();
      h.focusTile("owner");
      const operation: BrowserCdpTextEditOperation = {
        kind: "edit",
        documentToken: "document-1",
        targetToken: "target-1",
        deleteBefore: 0,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
        text: "private field text",
        composing: false,
      };
      let resolveEdit!: (result: {
        outcome: "applied" | "target-changed";
        sample: BrowserFieldReaderSample | null;
      }) => void;
      let rejectEdit!: (error: Error) => void;
      let markStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      const edit = new Promise<{
        outcome: "applied" | "target-changed";
        sample: BrowserFieldReaderSample | null;
      }>((resolve, reject) => {
        resolveEdit = resolve;
        rejectEdit = reject;
      });
      setFocusedFieldEdit(h.session, () => {
        markStarted();
        return edit;
      });

      const ownerHandBacksBefore = h.buttonless("owner").length;
      const pending = h.dispatch({ kind: "cdpApplyTextEdit", operation });
      await started;
      expect(h.signals[0]).toMatchObject({
        kind: "begin",
        holdsGuestFocus: true,
      });
      expect(h.buttonless("owner")).toHaveLength(ownerHandBacksBefore);

      if (outcome === "applied") resolveEdit({ outcome, sample: null });
      else rejectEdit(new Error("private field text"));
      const result = await pending;
      if (outcome === "applied") {
        expect(result).toEqual({
          kind: "cdpApplyTextEdit",
          ok: true,
          outcome,
          sample: null,
        });
      } else {
        expect(result).toMatchObject({
          kind: "cdpApplyTextEdit",
          ok: false,
          error: {
            kind: "cdp_error",
            message: "The field edit could not be applied.",
          },
        });
        expect(JSON.stringify(result)).not.toContain("private field text");
      }
      await h.window.debugger.until(
        () => h.buttonless("owner").length > ownerHandBacksBefore,
      );
      expect(h.buttonless("owner").length).toBeGreaterThan(
        ownerHandBacksBefore,
      );
    },
  );

  it("delivers a press in another tab while a field edit is stalled before it touches focus", async () => {
    const h = new FocusHarness();
    h.focusTile("owner");
    let resolveField!: (result: BrowserFieldEditResult) => void;
    let markFieldStarted!: () => void;
    const fieldStarted = new Promise<void>((resolve) => {
      markFieldStarted = resolve;
    });
    h.session.setFieldEditHandler(
      () =>
        new Promise<BrowserFieldEditResult>((resolve) => {
          resolveField = resolve;
          markFieldStarted();
        }),
    );
    const field = h.dispatch(FIELD_EDIT);
    try {
      await fieldStarted;

      await expect(
        h.dispatchOn(h.owner, h.ownerContents, PRESS),
      ).resolves.toEqual(MOUSE_OK);
      await expect(
        h.dispatchOn(h.owner, h.ownerContents, KEY),
      ).resolves.toEqual(KEY_OK);
      expect(h.matching("owner", "Input.dispatchMouseEvent")).toContainEqual(
        expect.objectContaining({ type: "mousePressed", button: "left" }),
      );
      expect(h.keyCommands("owner")).toHaveLength(1);
    } finally {
      resolveField({ outcome: "applied", sample: null });
      await field;
    }
  });

  it("delivers a key in another tab while the real observer reads back an applied edit", async () => {
    const h = new FocusHarness();
    h.focusTile("owner");
    const observer = new BrowserFieldObserver(h.session);
    const observationStarted = Promise.withResolvers<void>();
    const observationGate = Promise.withResolvers<void>();
    const supported = Promise.withResolvers<boolean>();
    const firstSample = Promise.withResolvers<void>();
    h.answerEvaluate = async (params) => {
      const expression = String(params.expression);
      if (
        expression === BROWSER_FIELD_READER_OBSERVE &&
        h.matching("agent", "Input.insertText").length > 0
      ) {
        observationStarted.resolve();
        await observationGate.promise;
      }
      const matched =
        expression.includes("prepareEdit(") || expression.includes("matches(");
      return { result: { value: matched ? true : FIELD_SAMPLE } };
    };
    const subscription = observer.subscribe(
      () => firstSample.resolve(),
      supported.resolve,
    );
    h.session.setFieldEditHandler(observer.apply.bind(observer));
    let field: Promise<BrowserCdpResult> | null = null;
    try {
      await expect(supported.promise).resolves.toBe(true);
      subscription.setEnabled(true, 1);
      await firstSample.promise;
      field = h.dispatch(FIELD_EDIT);
      await observationStarted.promise;
      expect(h.matching("agent", "Input.insertText")).toEqual([
        { text: FIELD_EDIT.operation.text },
      ]);

      await expect(
        h.dispatchOn(h.owner, h.ownerContents, KEY),
      ).resolves.toEqual(KEY_OK);
      expect(h.keyCommands("owner")).toHaveLength(1);
    } finally {
      observationGate.resolve();
      if (field !== null) {
        await expect(field).resolves.toMatchObject({
          kind: "cdpApplyTextEdit",
          ok: true,
          outcome: "applied",
        });
      }
      subscription.release();
    }
  });

  it("cancels a same-tab input waiting behind a field edit when the guarded page is retired", async () => {
    const h = new FocusHarness();
    h.focusTile("owner");
    let resolveField!: (result: BrowserFieldEditResult) => void;
    let markFieldStarted!: () => void;
    const fieldStarted = new Promise<void>((resolve) => {
      markFieldStarted = resolve;
    });
    setFocusedFieldEdit(
      h.session,
      () =>
        new Promise<BrowserFieldEditResult>((resolve) => {
          resolveField = resolve;
          markFieldStarted();
        }),
    );
    const field = h.dispatch(FIELD_EDIT);
    let waiting: Promise<BrowserCdpResult> | null = null;
    try {
      await fieldStarted;
      waiting = h.dispatch(PRESS);
      h.window.emit("render-process-gone");

      await expect(waiting).resolves.toEqual({
        kind: "cdpDispatchMouseEvent",
        ok: false,
        error: { kind: "cdp_error", message: NOT_SENT, code: null },
      });
      expect(h.agentPress()).toBeNull();
    } finally {
      h.window.emit("render-process-gone");
      resolveField?.({ outcome: "applied", sample: null });
      await field;
      if (waiting !== null) await waiting;
    }
  });

  it("respects a person's focus move into a tab waiting for the window turn", async () => {
    const h = new FocusHarness();
    h.focusTile("agent");
    h.ownerContents.debugger.attach("1.3");
    h.owner.agentCdpLease = h.entry.agentCdpLease;
    const nativeSend = h.deferNextCommand("agent", "Input.insertText", {});
    setFocusedFieldEdit(h.session, async () => {
      await h.entryContents.debugger.sendCommand(
        "Input.insertText",
        { text: FIELD_EDIT.operation.text },
        undefined,
      );
      return { outcome: "applied", sample: null };
    });
    const acquire = vi.spyOn(BrowserInputTurn.prototype, "acquire");
    const field = h.dispatch(FIELD_EDIT);
    let waiting: Promise<BrowserCdpResult> | null = null;
    try {
      await nativeSend.started;
      const held = new Set(acquire.mock.contexts);
      acquire.mockClear();
      waiting = h.dispatchOn(h.owner, h.ownerContents, KEY);
      // Only the window turn is shared by these two tabs.
      await vi.waitFor(() => {
        expect(acquire.mock.contexts.some((turn) => held.has(turn))).toBe(true);
      });

      h.focusTile("owner");
      expect(h.focus.suppressesTileFocus(h.owner)).toBe(false);
      expect(h.signals).not.toContainEqual(
        expect.objectContaining({ kind: "begin", registrationId: "owner" }),
      );
      expect(h.focus.redirectStrayKey(h.owner, personKey("b", "KeyB"))).toBe(
        false,
      );

      nativeSend.release();
      await expect(waiting).resolves.toEqual(NOT_SENT_KEY);
      expect(h.keyCommands("owner")).toEqual([]);
    } finally {
      acquire.mockRestore();
      nativeSend.release();
      await field;
      if (waiting !== null) await waiting;
    }
  });

  it("waits same-entry field work for an ordinary input while another entry proceeds", async () => {
    const h = new FocusHarness();
    h.focusTile("owner");
    h.holdMouseAnswers = true;
    const ordinary = h.dispatch(PRESS);
    await vi.waitFor(() => expect(h.agentPress()).not.toBeNull());

    let markFieldStarted!: () => void;
    let resolveField!: (result: BrowserFieldEditResult) => void;
    let fieldCalls = 0;
    const fieldStarted = new Promise<void>((resolve) => {
      markFieldStarted = resolve;
    });
    setFocusedFieldEdit(
      h.session,
      () =>
        new Promise<BrowserFieldEditResult>((resolve) => {
          fieldCalls += 1;
          resolveField = resolve;
          markFieldStarted();
        }),
    );
    const field = h.dispatch({
      kind: "cdpApplyTextEdit",
      operation: {
        kind: "edit",
        documentToken: "document-1",
        targetToken: "target-1",
        deleteBefore: 0,
        deleteAfter: 1,
        replaceComposing: false,
        expectedSelection: null,
        text: "following field",
        composing: false,
      },
    });
    const unrelated = h.dispatchOn(h.owner, h.ownerContents, KEY);
    await expect(unrelated).resolves.toEqual(KEY_OK);
    expect(h.keyCommands("owner")).toHaveLength(1);
    expect(fieldCalls).toBe(0);

    h.releaseMouseAnswers();
    await ordinary;
    await fieldStarted;
    expect(fieldCalls).toBe(1);
    resolveField({ outcome: "applied", sample: null });
    await field;
  });

  it.each([
    ["keyUp", KEY_UP, "Input.dispatchKeyEvent"],
    ["touchEnd", TOUCH_END, "Input.dispatchTouchEvent"],
  ] as const)(
    "expires queued %s with an explicit failure and never sends it later",
    async (_label, command, method) => {
      vi.useFakeTimers();
      const h = new FocusHarness();
      h.focusTile("owner");
      let resolveField!: (result: BrowserFieldEditResult) => void;
      let markFieldStarted!: () => void;
      const fieldStarted = new Promise<void>((resolve) => {
        markFieldStarted = resolve;
      });
      setFocusedFieldEdit(
        h.session,
        () =>
          new Promise<BrowserFieldEditResult>((resolve) => {
            resolveField = resolve;
            markFieldStarted();
          }),
      );
      const field = h.dispatch({
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "edit",
          documentToken: "document-1",
          targetToken: "target-1",
          deleteBefore: 1,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
          text: "active field",
          composing: false,
        },
      });
      try {
        await fieldStarted;
        const waiting = h.dispatch(command);
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(waiting).resolves.toMatchObject({
          kind: command.kind,
          ok: false,
          error: { kind: "cdp_error", message: NOT_SENT, code: null },
        });
        expect(h.matching("agent", method)).toEqual([]);

        resolveField({ outcome: "applied", sample: null });
        await field;
        expect(h.matching("agent", method)).toEqual([]);
      } finally {
        resolveField?.({ outcome: "target-changed", sample: null });
        vi.useRealTimers();
      }
    },
  );

  it.each([
    {
      method: "Page.getFrameTree",
      response: { frameTree: { frame: { id: "late-main-frame" } } },
      expectedWorldCount: 1,
    },
    {
      method: "Page.createIsolatedWorld",
      response: { executionContextId: 91 },
      expectedWorldCount: 2,
    },
  ] as const)(
    "expires a field stalled on $method, releases the window turn, and ignores its late response",
    async ({ method, response, expectedWorldCount }) => {
      vi.useFakeTimers();
      const h = new FocusHarness();
      h.focusTile("owner");
      const stalledRead = h.deferNextCommand("agent", method, response);
      let fieldHandlerCalls = 0;
      h.session.setFieldEditHandler(async () => {
        fieldHandlerCalls += 1;
        return { outcome: "applied", sample: null };
      });
      const field = h.dispatch(FIELD_EDIT);
      let sibling: Promise<BrowserCdpResult> | null = null;
      try {
        await stalledRead.started;
        expect(
          h.matching("agent", "Emulation.setFocusEmulationEnabled"),
        ).toEqual([{ enabled: true }]);

        await vi.advanceTimersByTimeAsync(5_000);
        sibling = h.dispatchOn(h.owner, h.ownerContents, KEY);
        await vi.advanceTimersByTimeAsync(5_000);

        await expect(field).resolves.toMatchObject({
          kind: "cdpApplyTextEdit",
          ok: false,
          error: { kind: "cdp_error", message: NOT_SENT, code: null },
        });
        await expect(sibling).resolves.toEqual(KEY_OK);
        expect(fieldHandlerCalls).toBe(0);
        expect(h.matching("agent", "Input.insertText")).toEqual([]);
        expect(h.mousePresses("agent")).toBe(0);
        expect(h.keyCommands("owner")).toHaveLength(1);

        stalledRead.release();
        await expect(h.dispatch(KEY)).resolves.toEqual(KEY_OK);

        expect(h.matching("agent", "Page.getFrameTree")).toHaveLength(2);
        expect(h.matching("agent", "Page.createIsolatedWorld")).toHaveLength(
          expectedWorldCount,
        );
        expect(h.matching("agent", "Page.createIsolatedWorld")).toEqual(
          Array.from({ length: expectedWorldCount }, () =>
            expect.objectContaining({ frameId: "main-frame" }),
          ),
        );
        const focusEvaluations = h.matching("agent", "Runtime.evaluate");
        expect(focusEvaluations).toHaveLength(1);
        expect(focusEvaluations[0]).toMatchObject({
          expression: ENSURE_FOCUSED_FRAME,
        });
        if (method === "Page.createIsolatedWorld") {
          expect(focusEvaluations[0]?.contextId).not.toBe(91);
        }
        expect(h.matching("agent", "Input.insertText")).toEqual([]);
        expect(h.keyCommands("agent")).toHaveLength(1);
      } finally {
        h.window.emit("render-process-gone");
        stalledRead.release();
        await field;
        if (sibling !== null) await sibling;
        vi.useRealTimers();
      }
    },
  );

  it("delivers another tab's key while a field's focus setup is pending", async () => {
    const h = new FocusHarness();
    h.focusTile("owner");
    const pendingFocus = h.deferNextCommand("agent", "Runtime.evaluate", {
      result: { type: "undefined" },
    });
    let fieldHandlerCalls = 0;
    h.session.setFieldEditHandler(async () => {
      fieldHandlerCalls += 1;
      return { outcome: "applied", sample: null };
    });
    const input = h.dispatch(FIELD_EDIT);
    try {
      await pendingFocus.started;

      await expect(
        h.dispatchOn(h.owner, h.ownerContents, KEY),
      ).resolves.toEqual(KEY_OK);
      expect(h.keyCommands("owner")).toHaveLength(1);
      expect(h.matching("agent", "Input.insertText")).toEqual([]);
      expect(fieldHandlerCalls).toBe(0);
    } finally {
      pendingFocus.release();
      await input;
    }
  });

  it("keeps a live native field send protected until its response settles", async () => {
    vi.useFakeTimers();
    const h = new FocusHarness();
    h.focusTile("owner");
    const nativeSend = h.deferNextCommand("agent", "Input.insertText", {});
    let nativeSendSettled = false;
    h.session.setFieldEditHandler(
      async (_operation, ensureAllowed, withFocus) => {
        ensureAllowed();
        await withFocus(() =>
          h.entryContents.debugger.sendCommand(
            "Input.insertText",
            { text: "field text" },
            undefined,
          ),
        );
        nativeSendSettled = true;
        return { outcome: "applied", sample: null };
      },
    );
    const field = h.dispatch(FIELD_EDIT);
    let sibling: Promise<BrowserCdpResult> | null = null;
    try {
      await nativeSend.started;
      expect(h.matching("agent", "Input.insertText")).toEqual([
        { text: "field text" },
      ]);
      sibling = h.dispatchOn(h.owner, h.ownerContents, KEY);
      await vi.advanceTimersByTimeAsync(10_000);

      await expect(sibling).resolves.toMatchObject({
        kind: "cdpDispatchKeyEvent",
        ok: false,
        error: { kind: "cdp_error", message: NOT_SENT, code: null },
      });
      expect(nativeSendSettled).toBe(false);
      expect(h.keyCommands("owner")).toEqual([]);

      nativeSend.release();
      await expect(field).resolves.toMatchObject({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "applied",
      });
      expect(nativeSendSettled).toBe(true);
      expect(h.keyCommands("owner")).toEqual([]);
    } finally {
      h.window.emit("render-process-gone");
      nativeSend.release();
      await field;
      if (sibling !== null) await sibling;
      vi.useRealTimers();
    }
  });

  it("refuses a field send when the person takes focus during deferred matching", async () => {
    const h = new FocusHarness();
    h.focusTile("owner");
    let releaseMatch!: () => void;
    let markMatchStarted!: () => void;
    let nativeInputSent = false;
    const matchGate = new Promise<void>((resolve) => {
      releaseMatch = resolve;
    });
    const matchStarted = new Promise<void>((resolve) => {
      markMatchStarted = resolve;
    });
    h.session.setFieldEditHandler(
      async (_operation, ensureAllowed, withFocus) => {
        markMatchStarted();
        await matchGate;
        ensureAllowed();
        await withFocus(async () => {
          nativeInputSent = true;
        });
        return { outcome: "applied", sample: null };
      },
    );
    const pending = h.dispatch({
      kind: "cdpApplyTextEdit",
      operation: {
        kind: "edit",
        documentToken: "document-1",
        targetToken: "target-1",
        deleteBefore: 1,
        deleteAfter: 1,
        replaceComposing: true,
        expectedSelection: null,
        text: "replacement",
        composing: true,
      },
    });
    await matchStarted;

    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focusTile("owner");
    releaseMatch();

    await expect(pending).resolves.toMatchObject({
      kind: "cdpApplyTextEdit",
      ok: false,
      error: { kind: "cdp_error" },
    });
    expect(nativeInputSent).toBe(false);
  });

  it("refuses a field before its move when focusedFrame changes during prepare", async () => {
    const h = new FocusHarness();
    h.clearTiles();
    let releasePreparation!: () => void;
    let nativeInputSent = false;
    h.focusEmulationGate = new Promise<void>((resolve) => {
      releasePreparation = resolve;
    });
    setFocusedFieldEdit(h.session, async () => {
      nativeInputSent = true;
      return { outcome: "applied", sample: null };
    });
    const pending = h.dispatch({
      kind: "cdpApplyTextEdit",
      operation: {
        kind: "edit",
        documentToken: "document-1",
        targetToken: "target-1",
        deleteBefore: 1,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
        text: "prepare target",
        composing: false,
      },
    });
    await vi.waitFor(() => {
      expect(
        h.matching("agent", "Emulation.setFocusEmulationEnabled"),
      ).toHaveLength(1);
    });

    h.focusTile("owner");
    releasePreparation();

    await expect(pending).resolves.toEqual({
      kind: "cdpApplyTextEdit",
      ok: false,
      error: { kind: "cdp_error", message: NOT_SENT, code: null },
    });
    expect(nativeInputSent).toBe(false);
    expect(h.mousePresses("agent")).toBe(0);
  });

  it("refuses a field before its move when focusedFrame changes during begin", async () => {
    const h = new FocusHarness();
    h.clearTiles();
    h.holdBeginAcks = true;
    let nativeInputSent = false;
    setFocusedFieldEdit(h.session, async () => {
      nativeInputSent = true;
      return { outcome: "applied", sample: null };
    });
    const pending = h.dispatch({
      kind: "cdpApplyTextEdit",
      operation: {
        kind: "edit",
        documentToken: "document-1",
        targetToken: "target-1",
        deleteBefore: 1,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
        text: "begin target",
        composing: false,
      },
    });
    await vi.waitFor(() => {
      expect(h.signals.some((signal) => signal.kind === "begin")).toBe(true);
    });
    const begin = h.signals.findLast((signal) => signal.kind === "begin");
    if (begin === undefined || begin.kind !== "begin") {
      throw new Error("field begin was not observed");
    }

    h.focusTile("owner");
    h.focus.report(WINDOW_ID, {
      kind: "bracketOpened",
      bracketId: begin.bracketId,
    });

    await expect(pending).resolves.toEqual({
      kind: "cdpApplyTextEdit",
      ok: false,
      error: {
        kind: "cdp_error",
        message: "The field edit could not be applied.",
        code: null,
      },
    });
    expect(nativeInputSent).toBe(false);
    expect(h.mousePresses("agent")).toBe(0);
  });

  it("does not retry a held move-in press after the person takes focus", async () => {
    const h = new FocusHarness();
    h.focusTile("owner");
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    h.moveOnDelivery = false;
    let nativeInputSent = false;
    setFocusedFieldEdit(h.session, async () => {
      nativeInputSent = true;
      return { outcome: "applied", sample: null };
    });
    const pending = h.dispatch({
      kind: "cdpApplyTextEdit",
      operation: {
        kind: "edit",
        documentToken: "document-1",
        targetToken: "target-1",
        deleteBefore: 1,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
        text: "move-in target",
        composing: false,
      },
    });
    await untilQueued(h, "agent");

    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focusTile("owner");
    h.flush();
    h.releaseMouseAnswers();

    await expect(pending).resolves.toEqual({
      kind: "cdpApplyTextEdit",
      ok: false,
      error: {
        kind: "cdp_error",
        message: "The field edit could not be applied.",
        code: null,
      },
    });
    expect(h.mousePresses("agent")).toBe(1);
    expect(nativeInputSent).toBe(false);
  });

  it("defers tile focus while two field sends are pending and hands back once", async () => {
    const h = new FocusHarness();
    h.focusTile("owner");
    const results: Array<(result: BrowserFieldEditResult) => void> = [];
    let resolveStarted!: () => void;
    const bothStarted = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    setFocusedFieldEdit(
      h.session,
      () =>
        new Promise<BrowserFieldEditResult>((resolve) => {
          results.push(resolve);
          if (results.length === 2) resolveStarted();
        }),
    );
    const operation: BrowserCdpTextEditOperation = {
      kind: "edit",
      documentToken: "document-1",
      targetToken: "target-1",
      deleteBefore: 0,
      deleteAfter: 0,
      replaceComposing: false,
      expectedSelection: null,
      text: "private field text",
      composing: false,
    };
    const ownerHandBacksBefore = h.mousePresses("owner");
    const first = h.dispatch({ kind: "cdpApplyTextEdit", operation });
    const second = h.dispatch({ kind: "cdpApplyTextEdit", operation });

    await bothStarted;
    h.focusTile("agent");
    h.focus.report(WINDOW_ID, {
      kind: "tileTookFocus",
      registrationId: "agent",
    });
    expect(h.mousePresses("owner")).toBe(ownerHandBacksBefore);

    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    results[0]?.({ outcome: "applied", sample: null });
    results[1]?.({ outcome: "applied", sample: null });
    await vi.waitFor(() => {
      expect(h.mousePresses("owner")).toBe(ownerHandBacksBefore + 1);
      expect(h.signals.filter((signal) => signal.kind === "end")).toHaveLength(
        1,
      );
    });
    h.flush();
    h.releaseMouseAnswers();
    await Promise.all([first, second]);
    expect(h.mousePresses("owner")).toBe(ownerHandBacksBefore + 1);
    expect(h.signals.filter((signal) => signal.kind === "end")).toHaveLength(2);
  });

  it("defers a queued hand-back delivered during a later field edit", async () => {
    const h = new FocusHarness();
    h.focusTile("owner");
    const resolvers = new Map<
      string,
      (result: BrowserFieldEditResult) => void
    >();
    let resolveFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      resolveFirstStarted = resolve;
    });
    let resolveBothStarted!: () => void;
    const bothStarted = new Promise<void>((resolve) => {
      resolveBothStarted = resolve;
    });
    setFocusedFieldEdit(h.session, (operation) => {
      if (operation.kind !== "edit") throw new Error("expected an edit");
      return new Promise<BrowserFieldEditResult>((resolve) => {
        resolvers.set(operation.text, resolve);
        if (resolvers.size === 1) resolveFirstStarted();
        if (resolvers.size === 2) resolveBothStarted();
      });
    });
    const firstOperation: BrowserCdpTextEditOperation = {
      kind: "edit",
      documentToken: "document-1",
      targetToken: "target-1",
      deleteBefore: 0,
      deleteAfter: 0,
      replaceComposing: false,
      expectedSelection: null,
      text: "first edit",
      composing: false,
    };
    const secondOperation: BrowserCdpTextEditOperation = {
      ...firstOperation,
      text: "later edit",
    };
    const ownerPressesBefore = h.mousePresses("owner");
    const ownerButtonlessBefore = h.buttonless("owner").length;
    const first = h.dispatch({
      kind: "cdpApplyTextEdit",
      operation: firstOperation,
    });
    await firstStarted;
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    resolvers.get(firstOperation.text)?.({ outcome: "applied", sample: null });
    await untilButtonless(h, "owner", ownerButtonlessBefore);

    const second = h.dispatch({
      kind: "cdpApplyTextEdit",
      operation: secondOperation,
    });
    await bothStarted;
    h.deliverNext();
    expect(h.played.at(-1)).toMatchObject({ page: "owner", moved: false });
    expect(h.pendingMouseCount()).toBe(2);

    resolvers.get(secondOperation.text)?.({ outcome: "applied", sample: null });
    await untilButtonless(h, "owner", ownerButtonlessBefore + 2);
    h.flush();
    h.releaseMouseAnswers();
    await Promise.all([first, second]);
    expect(h.mousePresses("owner")).toBe(ownerPressesBefore + 2);
    expect(
      h.played.filter((entry) => entry.page === "owner" && entry.moved),
    ).toHaveLength(1);
  });

  it.each([
    { takeover: "app", first: "first" },
    { takeover: "app", first: "second" },
    { takeover: "person", first: "first" },
    { takeover: "person", first: "second" },
  ] as const)(
    "leaves focus with the target after an app or person takeover and settles overlapping fields",
    async ({ takeover, first: firstToSettle }) => {
      const h = new FocusHarness();
      h.focusTile("owner");
      const resolvers = new Map<
        string,
        (result: BrowserFieldEditResult) => void
      >();
      let startedCount = 0;
      let resolveStarted!: () => void;
      const bothStarted = new Promise<void>((resolve) => {
        resolveStarted = resolve;
      });
      setFocusedFieldEdit(h.session, (operation) => {
        if (operation.kind !== "edit")
          throw new Error("expected a field edit operation");
        return new Promise<BrowserFieldEditResult>((resolve) => {
          resolvers.set(operation.text, resolve);
          startedCount += 1;
          if (startedCount === 2) resolveStarted();
        });
      });
      const firstOperation: BrowserCdpTextEditOperation = {
        kind: "edit",
        documentToken: "document-1",
        targetToken: "target-1",
        deleteBefore: 0,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
        text: "first field text",
        composing: false,
      };
      const secondOperation: BrowserCdpTextEditOperation = {
        ...firstOperation,
        text: "second field text",
      };
      const dispatches = {
        first: h.dispatch({
          kind: "cdpApplyTextEdit",
          operation: firstOperation,
        }),
        second: h.dispatch({
          kind: "cdpApplyTextEdit",
          operation: secondOperation,
        }),
      };
      await bothStarted;
      const secondToSettle = firstToSettle === "first" ? "second" : "first";
      const resolverFor = (which: "first" | "second") => {
        const operationText =
          which === "first" ? firstOperation.text : secondOperation.text;
        const resolver = resolvers.get(operationText);
        if (resolver === undefined)
          throw new Error(`${which} field send was not observed`);
        return resolver;
      };
      const handBacksBefore = h.buttonlessCount();

      if (takeover === "app") {
        h.focus.report(WINDOW_ID, {
          kind: "appFocusesTile",
          registrationId: "agent",
        });
      } else {
        h.focus.handleGuestMouse(h.entry, mouseDown("left"));
      }
      h.focusTile("agent");
      h.focus.report(WINDOW_ID, {
        kind: "tileTookFocus",
        registrationId: "agent",
      });
      expect(h.buttonlessCount()).toBe(handBacksBefore);
      expect(h.signals.filter((signal) => signal.kind === "end")).toHaveLength(
        0,
      );

      resolverFor(firstToSettle)({ outcome: "applied", sample: null });
      await dispatches[firstToSettle];
      expect(h.signals.filter((signal) => signal.kind === "end")).toHaveLength(
        1,
      );
      expect(h.buttonlessCount()).toBe(handBacksBefore);

      resolverFor(secondToSettle)({ outcome: "applied", sample: null });
      await dispatches[secondToSettle];
      expect(h.signals.filter((signal) => signal.kind === "end")).toHaveLength(
        2,
      );
      expect(h.buttonlessCount()).toBe(handBacksBefore);
    },
  );

  it("keeps the last field bracket open through a deferred hand-back after move-in fails", async () => {
    const h = new FocusHarness();
    h.focusTile("owner");
    let resolveFirst!: (result: BrowserFieldEditResult) => void;
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    let fieldCalls = 0;
    setFocusedFieldEdit(h.session, () => {
      fieldCalls += 1;
      return new Promise<BrowserFieldEditResult>((resolve) => {
        resolveFirst = resolve;
        markFirstStarted();
      });
    });
    const operation: BrowserCdpTextEditOperation = {
      kind: "edit",
      documentToken: "document-1",
      targetToken: "target-1",
      deleteBefore: 0,
      deleteAfter: 0,
      replaceComposing: false,
      expectedSelection: null,
      text: "private field text",
      composing: false,
    };
    const ownerHandBacksBefore = h.mousePresses("owner");
    const first = h.dispatch({ kind: "cdpApplyTextEdit", operation });
    await firstStarted;
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const agentPressesBefore = h.mousePresses("agent");
    const agentButtonlessBefore = h.buttonless("agent").length;
    h.focusTile("owner");
    const finalField = h.dispatch({ kind: "cdpApplyTextEdit", operation });
    await untilButtonless(h, "agent", agentButtonlessBefore);
    resolveFirst({ outcome: "applied", sample: null });
    const firstResult = await first;
    expect(h.signals.filter((signal) => signal.kind === "end")).toHaveLength(1);
    expect(h.mousePresses("agent")).toBeGreaterThan(agentPressesBefore);

    h.entry.closePromise = Promise.resolve();
    h.deliverNext();
    h.releaseMouseAnswers();
    h.holdMouseAnswers = true;

    await vi.waitFor(() => {
      expect(h.mousePresses("owner")).toBe(ownerHandBacksBefore + 1);
    });
    expect(h.signals.filter((signal) => signal.kind === "end")).toHaveLength(1);
    h.flush();
    h.releaseMouseAnswers();

    const finalResult = await finalField;
    expect(firstResult).toMatchObject({ kind: "cdpApplyTextEdit", ok: true });
    expect(finalResult).toMatchObject({ kind: "cdpApplyTextEdit", ok: false });
    expect(fieldCalls).toBe(1);
    expect(h.mousePresses("owner")).toBe(ownerHandBacksBefore + 1);
    expect(h.signals.filter((signal) => signal.kind === "end")).toHaveLength(2);
  });

  it("hands desktop focus back after a remote pointer press", async () => {
    const h = new FocusHarness();
    await expect(h.dispatch(POINTER_PRESS)).resolves.toEqual(POINTER_OK);
    expectPressBracket(h, {
      type: "mousePressed",
      x: 4,
      y: 5,
      button: "left",
      clickCount: 1,
      buttons: 1,
      modifiers: 0,
    });
  });

  it("answers a buttonless remote pointer press without sending input", async () => {
    const h = new FocusHarness();
    await expect(h.dispatch(POINTER_BUTTONLESS_PRESS)).resolves.toEqual(
      POINTER_OK,
    );
    expect(h.commands).toEqual([]);
    expect(h.signals).toEqual([]);
  });

  it("drops the marker and lets the hand-back move focus when delivery is inside the send", async () => {
    const h = new FocusHarness();
    await expect(h.dispatch(PRESS)).resolves.toEqual(MOUSE_OK);
    expectPressBracket(h, {
      type: "mousePressed",
      x: 4,
      y: 5,
      button: "left",
      clickCount: 1,
    });
  });

  it("plays the same own presses when delivery was held behind a lookup", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    expect(h.buttonless("app")).toHaveLength(4);
    h.flush();
    h.releaseMouseAnswers();
    await expect(pending).resolves.toEqual(MOUSE_OK);
    expectPressBracket(h, {
      type: "mousePressed",
      x: 4,
      y: 5,
      button: "left",
      clickCount: 1,
    });
  });

  it("reads the person's press on the tile as theirs while the injected one waits to be sent", async () => {
    const h = new FocusHarness();
    let prepared!: () => void;
    h.focusEmulationGate = new Promise<void>((resolve) => {
      prepared = resolve;
    });
    const pending = h.dispatch(POINTER_PRESS);
    await vi.waitFor(() =>
      expect(
        h.matching("agent", "Emulation.setFocusEmulationEnabled"),
      ).toHaveLength(1),
    );
    expect(h.personPressesAgentTile()).toBe(false);
    expect(h.agentPress()).toBeNull();

    prepared();
    await pending;

    expect(h.injected).toEqual([true]);
  });

  it("reads the person's press on the tile as theirs while the injected one is unanswered", async () => {
    const h = new FocusHarness();
    h.holdMouseAnswers = true;
    const pending = h.dispatch(POINTER_PRESS);
    await vi.waitFor(() => expect(h.injected).toEqual([true]));

    expect(h.personPressesAgentTile()).toBe(false);
    expect(h.signals).toContainEqual({
      kind: "personPress",
      registrationId: "agent",
    });

    h.releaseMouseAnswers();
    await pending;
  });

  it("leaves no press to be read as injected by one that was not sent", async () => {
    const h = new FocusHarness();
    await h.dispatchChecked(POINTER_PRESS, () => "the page changed");
    await h.dispatch(POINTER_BUTTONLESS_PRESS);

    expect(h.injected).toEqual([]);
    expect(h.personPressesAgentTile()).toBe(false);
  });

  it("refuses press and key input when no focus guard is available, leaving the person's press untouched", async () => {
    const h = new FocusHarness();
    h.focus.report(WINDOW_ID, { kind: "guardStopped" });
    h.window.destroyed = true;

    await expect(h.dispatch(POINTER_PRESS)).resolves.toEqual({
      ...NOT_SENT_KEY,
      kind: "cdpDispatchPointerEvent",
    });
    expect(h.personPressesAgentTile()).toBe(false);
    expect(h.matching("agent", "Input.dispatchMouseEvent")).toEqual([]);
    await expect(h.dispatch(KEY)).resolves.toEqual(NOT_SENT_KEY);
    expect(h.keyCommands("agent")).toEqual([]);
  });

  it("reads every press on a tile as injected while the run has a DevTools port open", () => {
    const h = new FocusHarness();
    h.isRemoteDebuggingOn = true;
    expect(h.personPressesAgentTile()).toBe(true);
  });

  it("keeps focus where an unmarked press lands while a DevTools port is open, so the person's next key goes there", async () => {
    const h = new FocusHarness();
    h.isRemoteDebuggingOn = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(POINTER_PRESS);
    await vi.waitFor(() => expect(h.injected).toEqual([true]));

    expect(h.focus.handleGuestMouse(h.entry, mouseDown("left"))).toBe(false);
    h.focusTile("agent");
    h.focus.handleGuestInput(h.entry, mouseDownInput("left"));

    expect(h.signals).toContainEqual({
      kind: "personPress",
      registrationId: "agent",
    });
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      false,
    );
    h.releaseMouseAnswers();
    await pending;
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      false,
    );
  });

  it("says a marked press is an agent's, and nobody's an unmarked one, while a DevTools port is open", async () => {
    const h = new FocusHarness();
    h.isRemoteDebuggingOn = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(POINTER_PRESS);
    // The agent's press, marked, as it lands.
    await vi.waitFor(() => expect(h.people).toEqual(["other"]));

    // The same window, still guarded, and a press with no mark.
    expect(h.personTakesAgentTile()).toEqual({
      injected: true,
      sender: null,
    });
    h.releaseMouseAnswers();
    await pending;
  });

  it("reads each press exactly in a guarded window, the person's between dispatched ones", async () => {
    const h = new FocusHarness();
    h.holdMouseAnswers = true;
    const pending = h.dispatch(POINTER_PRESS);
    await vi.waitFor(() => expect(h.people).toEqual(["other"]));

    expect(h.personTakesAgentTile()).toEqual({
      injected: false,
      sender: "person",
    });
    h.releaseMouseAnswers();
    await pending;
    await h.dispatch(POINTER_PRESS);

    expect(h.injected).toEqual([true, true]);
    expect(h.people).toEqual(["other", "other"]);
  });

  it("reads no press as the person's for certain in a window that runs no guard", () => {
    const h = new FocusHarness();
    h.focus.report(WINDOW_ID, { kind: "guardStopped" });

    expect(h.personTakesAgentTile()).toEqual({
      injected: false,
      sender: null,
    });
  });

  it("treats a press after the hand-back as the person's and hands the next press back there", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    h.focusTile("agent");
    const before = h.buttonlessCount();
    expect(h.focus.handleGuestMouse(h.entry, mouseDown("left"))).toBe(false);
    expect(h.buttonlessCount()).toBe(before);
    await expect(h.dispatch(PRESS)).resolves.toEqual(MOUSE_OK);
    expect(h.buttonless("app")).toHaveLength(6);
    expect(h.buttonless("agent")).toEqual([
      { type: "mousePressed", x: -1, y: -1, button: "none" },
      { type: "mouseReleased", x: -1, y: -1, button: "none" },
    ]);
    expect(h.played.slice(3)).toEqual([
      { page: "app", button: "none", dropped: true, moved: false },
      { page: "agent", button: "left", dropped: false, moved: true },
      { page: "agent", button: "none", dropped: true, moved: false },
    ]);
  });

  it("keeps a press that lands before the marker as the person's when focus is already on that tile", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    h.moveOnDelivery = false;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.flush();
    expect(h.played).toEqual([
      { page: "app", button: "none", dropped: true, moved: false },
      { page: "agent", button: "left", dropped: false, moved: false },
      { page: "app", button: "none", dropped: true, moved: false },
    ]);
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.buttonless("owner")).toEqual([]);
    await nextTurn();
    expect(h.buttonless("owner")).toEqual([]);
    h.releaseMouseAnswers();
    await pending;
  });

  it.each(["answered", "replaced", "crashed"] as const)(
    "keeps a key bracket open until the app renderer has answered or been replaced (%s)",
    async (outcome) => {
      const h = new FocusHarness();
      const renderer = h.deferNextFrameTree("app");
      const pending = h.dispatch(KEY);
      const first = await Promise.race([
        renderer.started.then(() => "renderer"),
        pending.then(() => "closed"),
      ]);
      expect(first).toBe("renderer");
      expect(h.signals.map((signal) => signal.kind)).toEqual(["begin"]);
      if (outcome === "replaced") {
        emitAppFrameCommit(h, APP_FRAME.processId, APP_FRAME.routingId);
      } else if (outcome === "crashed") {
        h.window.emit("render-process-gone");
      } else {
        renderer.release();
      }
      await expect(pending).resolves.toEqual(KEY_OK);
      expect(h.signals.map((signal) => signal.kind)).toEqual(["begin", "end"]);
      renderer.release();
    },
  );

  it("releases the debugger at the input deadline if the app stops answering after a key", async () => {
    vi.useFakeTimers();
    const h = new FocusHarness();
    const renderer = h.deferNextFrameTree("app");
    try {
      const pending = h.dispatch(KEY);
      await renderer.started;
      h.focus.forget(h.entry);
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(pending).resolves.toEqual(KEY_OK);
      expect(h.signals.map((signal) => signal.kind)).toEqual(["begin", "end"]);
      expect(h.detachCalls()).toBe(1);
    } finally {
      renderer.release();
      vi.useRealTimers();
    }
  });

  it("marks a touch menu action as holding guest focus", async () => {
    const h = new FocusHarness();
    vi.spyOn(h.session, "isTouchApplied").mockReturnValue(true);
    await h.dispatch({
      kind: "cdpTouchMenuAction",
      frameDocument: null,
      action: "copy",
      text: null,
    });
    expect(h.signals[0]).toMatchObject({
      kind: "begin",
      holdsGuestFocus: true,
    });
  });

  it("sends a key after the move-in press when that press is delivered inside the call", async () => {
    const h = new FocusHarness();
    await expect(h.dispatch(KEY)).resolves.toEqual(KEY_OK);
    expect(h.signals[0]).not.toHaveProperty("holdsGuestFocus");
    expect(h.inputTrace()).toEqual([
      "agent:mousePressed:none:",
      "agent:mouseReleased:none:",
      "agent:keyDown::a",
      "app:mousePressed:none:",
      "app:mouseReleased:none:",
    ]);
  });

  it("drops a move-in press delivered after the send and retries it after the lookup answers", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(KEY);
    await untilQueued(h, "agent");
    expect(h.inputTrace()).toEqual([
      "agent:mousePressed:none:",
      "agent:mouseReleased:none:",
    ]);
    h.flush();
    expect(h.played).toEqual([
      { page: "agent", button: "none", dropped: true, moved: false },
    ]);
    h.releaseMouseAnswers();
    await expect(pending).resolves.toEqual(KEY_OK);
    expect(h.played).toEqual([
      { page: "agent", button: "none", dropped: true, moved: false },
      { page: "agent", button: "none", dropped: false, moved: true },
      { page: "app", button: "none", dropped: false, moved: true },
    ]);
    expect(h.inputTrace()).toEqual([
      "agent:mousePressed:none:",
      "agent:mouseReleased:none:",
      "agent:mousePressed:none:",
      "agent:mouseReleased:none:",
      "agent:keyDown::a",
      "app:mousePressed:none:",
      "app:mouseReleased:none:",
    ]);
  });

  it("fails a key whose move-in press is delivered inside the call but never moves focus", async () => {
    const h = new FocusHarness();
    h.moveOnDelivery = false;
    await expect(h.dispatch(KEY)).resolves.toEqual(NOT_SENT_KEY);
    expect(h.played).toEqual([
      { page: "agent", button: "none", dropped: false, moved: false },
    ]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.buttonless("agent")).toEqual([
      { type: "mousePressed", x: -1, y: -1, button: "none" },
      { type: "mouseReleased", x: -1, y: -1, button: "none" },
    ]);
    expect(h.buttonless("app")).toEqual([]);
  });

  it("parks the hand-back and clears held keys while the window is behind", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    h.window.blur();
    h.flush();
    h.releaseMouseAnswers();
    await pending;
    expect(h.played).toEqual([
      { page: "app", button: "none", dropped: true, moved: false },
      { page: "agent", button: "left", dropped: false, moved: true },
      { page: "app", button: "none", dropped: true, moved: false },
    ]);
    expect(h.focus.suppressesTileFocus(h.entry)).toBe(true);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.detachCalls()).toBe(0);
    h.window.focus();
    await nextTurn();
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
  });

  it("reclaims through the app when it has no focused frame, then releases held keys", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    h.window.setFocusedFrame(null);
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    h.flush();
    expect(h.reclaimCount()).toBe(1);
    expect(h.keyCommands("app")).toEqual([]);
    h.window.setFocusedFrame(APP_FRAME);
    h.clearTiles();
    h.answerReclaim(false);
    await vi.waitFor(() => {
      expect(h.keyCommands("app")).toEqual(strayKey("a", "KeyA"));
    });
    h.releaseMouseAnswers();
    await pending;
  });

  it("sends a nested hand-back when the owner changed and focus is not there yet", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.flush();
    expect(h.played).toEqual([
      { page: "app", button: "none", dropped: true, moved: false },
      { page: "agent", button: "left", dropped: false, moved: true },
      { page: "owner", button: "none", dropped: false, moved: true },
      { page: "app", button: "none", dropped: true, moved: false },
    ]);
    h.releaseMouseAnswers();
    await pending;
  });

  it("releases held keys without moving when focus is already on the hand-back target", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    h.moveOnDelivery = false;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    h.flush();
    expect(
      h.played.filter((play) => play.page === "app" && play.button === "none"),
    ).toEqual([
      { page: "app", button: "none", dropped: true, moved: false },
      { page: "app", button: "none", dropped: true, moved: false },
    ]);
    expect(h.keyCommands("app")).toEqual(strayKey("a", "KeyA"));
    h.releaseMouseAnswers();
    await pending;
  });

  it("resends held person keys in order when the hand-back moves and lets debugger keys through", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    expect(h.emitAppKey(personKey("b", "KeyB"))).toBe(true);
    expect(h.focus.redirectStrayKey(h.entry, debuggerKey("c", "KeyC"))).toBe(
      false,
    );
    expect(h.emitAppKey(debuggerKey("d", "KeyD"))).toBe(false);
    h.flush();
    expect(h.keyCommands("app")).toEqual([
      ...strayKey("a", "KeyA"),
      ...strayKey("b", "KeyB"),
    ]);
    h.releaseMouseAnswers();
    await pending;
  });

  it("notes a key a DevTools client sent the app page as an agent's, and the person's own as theirs", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);

    expect(h.emitAppKey(debuggerKey("r", "KeyR"))).toBe(false);
    expect(h.emitAppKey(personKey("s", "KeyS"))).toBe(false);

    expect(h.window.menuShortcutsIgnored).toEqual([true, false]);
  });

  it("allows a held key replayed to the app page and clears the tab reload record", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    const reloadKey = { ...personKey("R", "KeyR"), control: true, shift: true };
    recordTabReloadKey(reloadKey, h.entry.webContents.id, process.platform);
    expect(h.focus.redirectStrayKey(h.entry, reloadKey)).toBe(true);
    expect(h.emitAppKey(personKey("b", "KeyB"))).toBe(true);
    const sendCommand = vi.mocked(h.window.debugger.sendCommand);
    const answer = sendCommand.getMockImplementation();
    if (answer === undefined) throw new Error("expected the harness's answer");
    // Chromium hands a dispatched key-down to the page's
    // `before-input-event` before it answers.
    sendCommand.mockImplementation((method, params, sessionId) => {
      if (method === "Input.dispatchKeyEvent" && params.type === "rawKeyDown") {
        h.emitAppKey({
          ...debuggerKey(String(params.key), String(params.code)),
          control: (Number(params.modifiers) & 2) !== 0,
          shift: (Number(params.modifiers) & 8) !== 0,
        });
      }
      return answer(method, params, sessionId);
    });

    const beforeSendOn = h.window.menuShortcutsIgnored.length;
    h.flush();

    expect(h.window.menuShortcutsIgnored.slice(beforeSendOn)).toEqual([
      false,
      false,
    ]);
    h.releaseMouseAnswers();
    await pending;
    expect(tabForReloadKey("view.forceReload")).toBeUndefined();
  });

  it("lets a re-park press through after a reclaim while the window is behind and the app has a frame", async () => {
    const h = new FocusHarness();
    h.window.setFocusedFrame(null);
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    h.flush();
    expect(h.reclaimCount()).toBe(1);
    h.window.blur();
    h.window.setFocusedFrame(APP_FRAME);
    h.clearTiles();
    h.answerReclaim(false);
    await vi.waitFor(() => {
      expect(h.played).toContainEqual({
        page: "agent",
        button: "none",
        dropped: false,
        moved: true,
      });
    });
    h.releaseMouseAnswers();
    await pending;
  });

  it("drops the re-park press after a reclaim while the app still has no focused frame", async () => {
    const h = new FocusHarness();
    h.window.setFocusedFrame(null);
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    h.flush();
    expect(h.reclaimCount()).toBe(1);
    h.window.blur();
    h.clearTiles();
    h.answerReclaim(false);
    await vi.waitFor(() => {
      expect(h.played).toContainEqual({
        page: "agent",
        button: "none",
        dropped: true,
        moved: false,
      });
    });
    h.releaseMouseAnswers();
    await pending;
  });

  it("takes a bare debugger lease on the owner tile before the post-reclaim hand-back", async () => {
    const h = new FocusHarness();
    h.window.setFocusedFrame(null);
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    h.flush();
    expect(h.reclaimCount()).toBe(1);
    expect(h.attachStamp("owner")).toBeNull();
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    const attachAt = h.attachStamp("owner");
    expect(attachAt).not.toBeNull();
    expect(h.commandStamp("owner", "Input.dispatchMouseEvent")).toBeNull();
    h.window.setFocusedFrame(APP_FRAME);
    h.clearTiles();
    h.answerReclaim(false);
    await vi.waitFor(() => {
      const mouseAt = h.commandStamp("owner", "Input.dispatchMouseEvent");
      expect(mouseAt).not.toBeNull();
      if (attachAt === null || mouseAt === null) {
        throw new Error("owner attach or hand-back press was not recorded");
      }
      expect(attachAt).toBeLessThan(mouseAt);
    });
    expect(
      h.attaches
        .filter((attach) => attach.page === "owner")
        .map((attach) => attach.version),
    ).toEqual(["1.3"]);
    expect(h.matching("owner", "Page.enable")).toEqual([]);
    await vi.waitFor(() => {
      const types = h.mouseTypes("app");
      const pressed = types.filter((type) => type === "mousePressed").length;
      const released = types.filter((type) => type === "mouseReleased").length;
      expect(released).toBe(pressed + 1);
    });
    h.releaseMouseAnswers();
    await pending;
  });

  it("enables focus emulation and creates the isolated world once per attachment", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    expect(h.matching("agent", "Emulation.setFocusEmulationEnabled")).toEqual([
      { enabled: true },
    ]);
    expect(h.matching("agent", "Page.getFrameTree")).toEqual([{}]);
    expect(h.matching("agent", "Page.createIsolatedWorld")).toEqual([
      { frameId: "main-frame", worldName: "traycer-agent-focus" },
    ]);
    expect(h.matching("agent", "Runtime.evaluate")).toEqual([
      { expression: ENSURE_FOCUSED_FRAME, contextId: 11 },
    ]);
    await h.dispatch(PRESS);
    expect(
      h.matching("agent", "Emulation.setFocusEmulationEnabled"),
    ).toHaveLength(1);
    expect(h.matching("agent", "Page.createIsolatedWorld")).toHaveLength(1);
    expect(h.matching("agent", "Runtime.evaluate")).toEqual([
      { expression: ENSURE_FOCUSED_FRAME, contextId: 11 },
      { expression: ENSURE_FOCUSED_FRAME, contextId: 11 },
    ]);
    h.attachment = 2;
    await h.dispatch(PRESS);
    expect(h.matching("agent", "Emulation.setFocusEmulationEnabled")).toEqual([
      { enabled: true },
      { enabled: true },
    ]);
    expect(h.matching("agent", "Page.createIsolatedWorld")).toEqual([
      { frameId: "main-frame", worldName: "traycer-agent-focus" },
      { frameId: "main-frame", worldName: "traycer-agent-focus" },
    ]);
    expect(
      h.matching("agent", "Runtime.evaluate").map((params) => params.contextId),
    ).toEqual([11, 11, 12]);
  });

  it("recreates the isolated world when evaluate fails and still sends the input", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    h.failEvaluates = 1;
    await expect(h.dispatch(PRESS)).resolves.toEqual(MOUSE_OK);
    expect(h.matching("agent", "Page.createIsolatedWorld")).toEqual([
      { frameId: "main-frame", worldName: "traycer-agent-focus" },
      { frameId: "main-frame", worldName: "traycer-agent-focus" },
    ]);
  });

  it("does not detach while one of its own presses is still queued", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(1);
    });
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    await nextTurn();
    const mark = h.commands.length;
    h.emitAppPress("left");
    await vi.waitFor(() => {
      expect(
        h.commands
          .slice(mark)
          .some(
            (command) =>
              command.method === "Emulation.setFocusEmulationEnabled" &&
              command.params.enabled === true,
          ),
      ).toBe(true);
    });
    expect(h.detachCalls()).toBe(1);
    h.releaseMouseAnswers();
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(2);
    });
  });

  it("lifts app focus emulation before a cross-document navigation and restores it at commit", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    await vi.waitFor(() => {
      expect(appEmulation(h)).toContainEqual({ enabled: true });
    });

    const start = appEmulation(h).length;
    emitAppFrameStart(h, false, 1, 1);
    expect(appEmulation(h).slice(start)).toEqual([{ enabled: false }]);

    const duringNavigation = appEmulation(h).length;
    h.emitAppPress("left");
    expect(appEmulation(h).slice(duringNavigation)).toEqual([]);
    emitAppFrameCommit(h, 2, 2);
    await vi.waitFor(() => {
      expect(appEmulation(h).slice(start)).toEqual([
        { enabled: false },
        { enabled: true },
      ]);
    });

    h.flush();
    h.releaseMouseAnswers();
    await pending;
  });

  it("restores app focus emulation when a navigation stops without committing", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    await vi.waitFor(() => {
      expect(appEmulation(h)).toContainEqual({ enabled: true });
    });

    const start = appEmulation(h).length;
    emitAppFrameStart(h, false, 1, 1);
    expect(appEmulation(h).slice(start)).toEqual([{ enabled: false }]);
    emitAppStopLoading(h);
    await vi.waitFor(() => {
      expect(appEmulation(h).slice(start)).toEqual([
        { enabled: false },
        { enabled: true },
      ]);
    });

    h.flush();
    h.releaseMouseAnswers();
    await pending;
  });

  it("does not lift app focus emulation for in-place or subframe starts", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    await vi.waitFor(() => {
      expect(appEmulation(h)).toContainEqual({ enabled: true });
    });
    const start = appEmulation(h).length;

    h.window.emit(
      "did-start-navigation",
      {},
      "https://example.test/next#hash",
      true,
      true,
      1,
      1,
    );
    h.window.emit(
      "did-start-navigation",
      {},
      "https://example.test/frame",
      false,
      false,
      2,
      2,
    );
    expect(appEmulation(h).slice(start)).toEqual([]);

    h.flush();
    h.releaseMouseAnswers();
    await pending;
  });

  it("lifts agent tab focus emulation during navigation and restores it only after the main frame commits", async () => {
    const h = new FocusHarness();
    h.entry.debugSession = h.session;
    await expect(h.dispatch(PRESS)).resolves.toEqual(MOUSE_OK);
    expect(h.matching("agent", "Emulation.setFocusEmulationEnabled")).toEqual([
      { enabled: true },
    ]);

    h.focus.navigationStarted(h.entry);
    expect(h.matching("agent", "Emulation.setFocusEmulationEnabled")).toEqual([
      { enabled: true },
      { enabled: false },
    ]);
    const inputStart = h.matching("agent", "Input.dispatchMouseEvent").length;
    await expect(h.dispatch(PRESS)).resolves.toEqual(MOUSE_OK);
    expect(h.matching("agent", "Emulation.setFocusEmulationEnabled")).toEqual([
      { enabled: true },
      { enabled: false },
    ]);
    expect(
      h.matching("agent", "Input.dispatchMouseEvent").length,
    ).toBeGreaterThan(inputStart);

    h.focus.frameCommitted(h.entry, TILE_FRAME, false);
    expect(h.matching("agent", "Emulation.setFocusEmulationEnabled")).toEqual([
      { enabled: true },
      { enabled: false },
    ]);
    h.focus.frameCommitted(h.entry, TILE_FRAME, true);
    await vi.waitFor(() => {
      expect(h.matching("agent", "Emulation.setFocusEmulationEnabled")).toEqual(
        [{ enabled: true }, { enabled: false }, { enabled: true }],
      );
    });
  });

  it("restores agent tab focus emulation when navigation stops without a commit", async () => {
    const h = new FocusHarness();
    h.entry.debugSession = h.session;
    await expect(h.dispatch(PRESS)).resolves.toEqual(MOUSE_OK);
    h.focus.navigationStarted(h.entry);
    expect(h.matching("agent", "Emulation.setFocusEmulationEnabled")).toEqual([
      { enabled: true },
      { enabled: false },
    ]);

    h.focus.loadingStopped(h.entry);
    await vi.waitFor(() => {
      expect(h.matching("agent", "Emulation.setFocusEmulationEnabled")).toEqual(
        [{ enabled: true }, { enabled: false }, { enabled: true }],
      );
    });
  });

  it("lifts owner emulation after its tile becomes agent-driven without another input", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    await vi.waitFor(() => {
      expect(
        h.matching("owner", "Emulation.setFocusEmulationEnabled"),
      ).toContainEqual({ enabled: true });
    });

    const ownerSession = h.owner.debugSession;
    if (ownerSession === null) {
      throw new Error("the owner hold did not create its debug session");
    }
    const agentLease = ownerSession.acquire();
    h.owner.agentCdpLease = agentLease;
    await agentLease.ready();

    h.flush();
    h.releaseMouseAnswers();
    await pending;

    const start = h.matching(
      "owner",
      "Emulation.setFocusEmulationEnabled",
    ).length;
    h.focus.navigationStarted(h.owner);
    expect(
      h.matching("owner", "Emulation.setFocusEmulationEnabled").slice(start),
    ).toEqual([{ enabled: false }]);
  });

  it("restores owner emulation after navigation commits once its bare hold releases", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    await vi.waitFor(() => {
      expect(
        h.matching("owner", "Emulation.setFocusEmulationEnabled"),
      ).toContainEqual({ enabled: true });
    });

    const ownerSession = h.owner.debugSession;
    if (ownerSession === null) {
      throw new Error("the owner hold did not create its debug session");
    }
    const agentLease = ownerSession.acquire();
    h.owner.agentCdpLease = agentLease;
    await agentLease.ready();

    const start = h.matching(
      "owner",
      "Emulation.setFocusEmulationEnabled",
    ).length;
    h.focus.navigationStarted(h.owner);
    expect(
      h.matching("owner", "Emulation.setFocusEmulationEnabled").slice(start),
    ).toEqual([{ enabled: false }]);

    h.flush();
    h.releaseMouseAnswers();
    await pending;
    expect(
      h.matching("owner", "Emulation.setFocusEmulationEnabled").slice(start),
    ).toEqual([{ enabled: false }]);

    h.focus.frameCommitted(h.owner, TILE_FRAME, true);
    await vi.waitFor(() => {
      expect(
        h.matching("owner", "Emulation.setFocusEmulationEnabled").slice(start),
      ).toEqual([{ enabled: false }, { enabled: true }]);
    });
  });

  it("keeps a newer agent emulation record when an earlier enable rejects", async () => {
    const h = new FocusHarness();
    h.entry.debugSession = h.session;
    let rejectFirstEnable!: (reason: Error) => void;
    h.focusEmulationGate = new Promise<void>((_resolve, reject) => {
      rejectFirstEnable = reject;
    });
    const pendingInput = h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.matching("agent", "Emulation.setFocusEmulationEnabled")).toEqual(
        [{ enabled: true }],
      );
    });

    h.focusEmulationGate = null;
    h.focus.navigationStarted(h.entry);
    h.focus.frameCommitted(h.entry, TILE_FRAME, true);
    await vi.waitFor(() => {
      expect(h.matching("agent", "Emulation.setFocusEmulationEnabled")).toEqual(
        [{ enabled: true }, { enabled: false }, { enabled: true }],
      );
    });

    rejectFirstEnable(new Error("the earlier enable failed"));
    await pendingInput;
    const start = h.matching(
      "agent",
      "Emulation.setFocusEmulationEnabled",
    ).length;
    h.focus.navigationStarted(h.entry);
    expect(
      h.matching("agent", "Emulation.setFocusEmulationEnabled").slice(start),
    ).toEqual([{ enabled: false }]);
  });

  it("restores agent emulation after a navigation that began before its first input", async () => {
    const h = new FocusHarness();
    h.entry.debugSession = h.session;
    h.focus.navigationStarted(h.entry);

    await expect(h.dispatch(PRESS)).resolves.toEqual(MOUSE_OK);
    expect(h.matching("agent", "Emulation.setFocusEmulationEnabled")).toEqual(
      [],
    );
    expect(h.agentPress()).not.toBeNull();

    h.focus.frameCommitted(h.entry, TILE_FRAME, true);
    await vi.waitFor(() => {
      expect(h.matching("agent", "Emulation.setFocusEmulationEnabled")).toEqual(
        [{ enabled: true }],
      );
    });
  });

  it("restores agent emulation at commit while its session is not ready", async () => {
    const h = new FocusHarness();
    h.entry.debugSession = h.session;
    await expect(h.dispatch(PRESS)).resolves.toEqual(MOUSE_OK);
    h.focus.navigationStarted(h.entry);
    expect(h.matching("agent", "Emulation.setFocusEmulationEnabled")).toEqual([
      { enabled: true },
      { enabled: false },
    ]);

    vi.spyOn(h.session, "isReady").mockReturnValue(false);
    expect(h.entryContents.debugger.isAttached()).toBe(true);
    h.focus.frameCommitted(h.entry, TILE_FRAME, true);
    await vi.waitFor(() => {
      expect(h.matching("agent", "Emulation.setFocusEmulationEnabled")).toEqual(
        [{ enabled: true }, { enabled: false }, { enabled: true }],
      );
    });
  });

  it("restores an agent tab's emulation on its new debugger attachment", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    await vi.waitFor(() => {
      expect(
        h.matching("owner", "Emulation.setFocusEmulationEnabled"),
      ).toContainEqual({ enabled: true });
    });

    const ownerSession = h.owner.debugSession;
    if (ownerSession === null) {
      throw new Error("the owner hold did not create its debug session");
    }
    const previousAttachment = ownerSession.attachment();
    const start = h.matching(
      "owner",
      "Emulation.setFocusEmulationEnabled",
    ).length;
    const agentLease = ownerSession.acquire();
    h.ownerContents.debugger.detach();
    expect(h.ownerContents.debugger.isAttached()).toBe(false);
    h.ownerContents.debugger.attach("1.3");
    await agentLease.ready();
    expect(ownerSession.attachment()).not.toBe(previousAttachment);
    h.owner.agentCdpLease = agentLease;

    h.flush();
    h.releaseMouseAnswers();
    await pending;
    expect(
      h.matching("owner", "Emulation.setFocusEmulationEnabled").slice(start),
    ).toEqual([]);

    await expect(
      h.focus.dispatchInput(
        h.owner,
        ownerSession,
        TARGET,
        KEY,
        ownerSession.inputResetCount(),
        () => null,
      ),
    ).resolves.toEqual(KEY_OK);
    await vi.waitFor(() => {
      expect(
        h.matching("owner", "Emulation.setFocusEmulationEnabled").slice(start),
      ).toContainEqual({ enabled: true });
    });
  });

  it("does not lift a stale focus emulation record on navigation", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    await vi.waitFor(() => {
      expect(
        h.matching("owner", "Emulation.setFocusEmulationEnabled"),
      ).toContainEqual({ enabled: true });
    });

    const ownerSession = h.owner.debugSession;
    if (ownerSession === null) {
      throw new Error("the owner hold did not create its debug session");
    }
    const previousAttachment = ownerSession.attachment();
    const start = h.matching(
      "owner",
      "Emulation.setFocusEmulationEnabled",
    ).length;
    h.ownerContents.debugger.detach();
    h.ownerContents.debugger.attach("1.3");
    expect(ownerSession.attachment()).not.toBe(previousAttachment);
    expect(h.matching("owner", "Emulation.setFocusEmulationEnabled")).toEqual([
      { enabled: true },
    ]);

    h.focus.navigationStarted(h.owner);
    expect(
      h.matching("owner", "Emulation.setFocusEmulationEnabled").slice(start),
    ).toEqual([]);

    h.flush();
    h.releaseMouseAnswers();
    await pending;
  });

  it("lifts owner tile focus emulation for navigation and restores it afterward", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    await vi.waitFor(() => {
      expect(
        h.matching("owner", "Emulation.setFocusEmulationEnabled"),
      ).toContainEqual({ enabled: true });
    });

    const start = h.matching(
      "owner",
      "Emulation.setFocusEmulationEnabled",
    ).length;
    h.focus.navigationStarted(h.owner);
    expect(
      h.matching("owner", "Emulation.setFocusEmulationEnabled").slice(start),
    ).toEqual([{ enabled: false }]);
    // Another tab's navigation ending syncs the window's emulation at once.
    h.focus.navigationStarted(h.entry);
    h.focus.loadingStopped(h.entry);
    expect(
      h.matching("owner", "Emulation.setFocusEmulationEnabled").slice(start),
    ).toEqual([{ enabled: false }]);
    h.focus.frameCommitted(h.owner, TILE_FRAME, true);
    await vi.waitFor(() => {
      expect(
        h.matching("owner", "Emulation.setFocusEmulationEnabled").slice(start),
      ).toEqual([{ enabled: false }, { enabled: true }]);
    });
    h.flush();
    h.releaseMouseAnswers();
    await pending;
  });

  it("does not disable focus emulation on an attached but un-emulated tab", () => {
    const h = new FocusHarness();
    h.ownerContents.debugger.attach("1.3");
    expect(h.ownerContents.debugger.isAttached()).toBe(true);
    h.focus.navigationStarted(h.owner);
    expect(h.matching("owner", "Emulation.setFocusEmulationEnabled")).toEqual(
      [],
    );
  });

  it("detaches when the window closes while an own press is still unanswered", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(KEY);
    await untilQueued(h, "agent");
    h.window.emit("closed");
    expect(h.detachCalls()).toBe(1);
    expect(h.pendingMouseCount()).toBeGreaterThan(0);
    expect(h.focus.handleGuestMouse(h.entry, mouseDown("none"))).toBe(false);
    h.releaseMouseAnswers();
    await expect(pending).resolves.toEqual(NOT_SENT_KEY);
  });

  it("settles a forgotten tab's queued press and detaches only after the input ends", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(KEY);
    await untilQueued(h, "agent");
    h.entry.closePromise = Promise.resolve();
    h.entryContents.destroyed = true;
    expect(h.detachCalls()).toBe(0);
    h.focus.forget(h.entry);
    expect(h.detachCalls()).toBe(0);
    expect(h.focus.handleGuestMouse(h.entry, mouseDown("none"))).toBe(false);
    h.releaseMouseAnswers();
    await expect(pending).resolves.toEqual(NOT_SENT_DETACHED);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(1);
    });
  });

  it("sends no app focus emulation for a person press while the debugger is attached outside the guard", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(1);
    });
    h.window.debugger.attach("1.3");
    expect(h.window.debugger.isAttached()).toBe(true);
    const mark = h.commands.length;
    h.emitAppPress("left");
    await nextTurn();
    expect(
      h.commands
        .slice(mark)
        .filter(
          (command) => command.method === "Emulation.setFocusEmulationEnabled",
        ),
    ).toEqual([]);
    expect(h.window.debugger.isAttached()).toBe(true);
    expect(h.detachCalls()).toBe(1);
  });

  it("turns app focus emulation off when the guard releases a debugger someone else holds", async () => {
    const h = new FocusHarness();
    h.window.debugger.attach("1.3");
    await h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.matching("app", "Emulation.setFocusEmulationEnabled")).toEqual([
        { enabled: true },
        { enabled: false },
      ]);
    });
    expect(h.window.debugger.isAttached()).toBe(true);
    expect(h.detachCalls()).toBe(0);
  });

  it("moves a key into the owner tile when another tile is focused", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    h.moveOnDelivery = false;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    h.flush();
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focusTile("agent");
    h.holdDeliveries = false;
    h.holdMouseAnswers = false;
    h.moveOnDelivery = true;
    await expect(h.dispatchOn(h.owner, h.ownerContents, KEY)).resolves.toEqual(
      KEY_OK,
    );
    const ownerTrace = h
      .inputTrace()
      .filter((line) => line.startsWith("owner:"));
    const keyAt = ownerTrace.indexOf("owner:keyDown::a");
    const presses = ownerTrace
      .map((line, index) => ({ line, index }))
      .filter((item) => item.line === "owner:mousePressed:none:");
    expect(presses).toHaveLength(2);
    const moveIn = presses[0];
    const handBack = presses[1];
    if (moveIn === undefined || handBack === undefined) {
      throw new Error("owner key was not bracketed by own presses");
    }
    expect(moveIn.index).toBeLessThan(keyAt);
    expect(handBack.index).toBeGreaterThan(keyAt);
    h.releaseMouseAnswers();
    await pending;
  });

  it("parks the stolen tile when a hand-back finds no focused frame and no guard", async () => {
    const h = new FocusHarness();
    h.window.setFocusedFrame(null);
    h.beforeRealPress = () => {
      expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
        true,
      );
      h.focus.report(WINDOW_ID, { kind: "guardStopped" });
    };
    await h.dispatch(PRESS);
    expect(h.focus.suppressesTileFocus(h.entry)).toBe(true);
    const buttonless = h.buttonlessCount();
    await nextTurn();
    expect(h.buttonlessCount()).toBe(buttonless);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
  });

  it("parks the stolen tile when the onward hand-back cannot be sent", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.ownerContents.destroyed = true;
    h.flush();
    expect(h.played).toEqual([
      { page: "app", button: "none", dropped: true, moved: false },
      { page: "agent", button: "left", dropped: false, moved: true },
      { page: "app", button: "none", dropped: true, moved: false },
    ]);
    expect(h.buttonless("owner")).toEqual([]);
    expect(h.focus.suppressesTileFocus(h.entry)).toBe(true);
    h.releaseMouseAnswers();
    await pending;
    await nextTurn();
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.focus.suppressesTileFocus(h.entry)).toBe(true);
  });

  it("parks the stolen tile when a hand-back settles without moving", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    h.focusTile("agent");
    h.releaseMouseAnswers();
    await pending;
    expect(h.played).toEqual([]);
    expect(h.focus.suppressesTileFocus(h.entry)).toBe(true);
    await nextTurn();
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
  });

  it("closes the bracket when the page ends during a reclaim", async () => {
    const h = new FocusHarness();
    h.window.setFocusedFrame(null);
    const pending = h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.reclaimCount()).toBe(1);
    });
    expect(h.signals.some((signal) => signal.kind === "end")).toBe(false);
    emitAppFrameCommit(h, APP_FRAME.processId, APP_FRAME.routingId);
    await vi.waitFor(() => {
      expect(h.signals.some((signal) => signal.kind === "end")).toBe(true);
    });
    await pending;
    expect(h.reclaimCount()).toBe(1);
  });

  it("accepts a buttonless press without sending it", async () => {
    const h = new FocusHarness();
    await expect(h.dispatch(BUTTONLESS_NONE)).resolves.toEqual(MOUSE_OK);
    await expect(h.dispatch(BUTTONLESS_NULL)).resolves.toEqual(MOUSE_OK);
    expect(h.commands).toEqual([]);
    expect(h.signals).toEqual([]);
  });

  it("signals reclaim once when one press finds no focused frame", async () => {
    const h = new FocusHarness();
    h.window.setFocusedFrame(null);
    const pending = h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.reclaimCount()).toBe(1);
    });
    await nextTurn();
    expect(h.reclaimCount()).toBe(1);
    h.answerReclaim(false);
    await pending;
    expect(h.reclaimCount()).toBe(1);
  });

  it("skips another hand-back while one is already queued", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    h.focusTile("agent");
    const before = h.buttonlessCount();
    h.focus.report(WINDOW_ID, {
      kind: "tileTookFocus",
      registrationId: "agent",
    });
    h.window.blur();
    h.window.focus();
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    expect(h.buttonlessCount()).toBe(before);
    h.flush();
    h.releaseMouseAnswers();
    await pending;
  });

  it("sends one hand-back for two keys in one event burst", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(1);
    });
    const before = h.buttonlessCount();
    const delivered = h.played.length;
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    expect(h.buttonlessCount()).toBe(before);
    expect(h.played).toHaveLength(delivered);
    expect(h.keyCommands("app")).toEqual([]);
    await nextTurn();
    expect(h.buttonlessCount()).toBe(before + 2);
    expect(h.keyCommands("app")).toEqual([
      ...strayKey("a", "KeyA"),
      ...strayKey("b", "KeyB"),
    ]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
  });

  it("drops a stray key inside the call when focus cannot be handed back", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(1);
    });
    const before = h.buttonlessCount();
    h.window.destroyed = true;
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    expect(h.buttonlessCount()).toBe(before);
    expect(h.keyCommands("app")).toEqual([]);
    await nextTurn();
    expect(h.buttonlessCount()).toBe(before);
    h.window.destroyed = false;
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    expect(h.buttonlessCount()).toBe(before);
    await nextTurn();
    expect(h.buttonlessCount()).toBe(before + 2);
  });

  it("drops held keys when the page is replaced or the window closes before the hand-back lands", async () => {
    const replaced = new FocusHarness();
    replaced.holdDeliveries = true;
    replaced.holdMouseAnswers = true;
    const pending = replaced.dispatch(PRESS);
    await untilQueued(replaced, "app");
    expect(
      replaced.focus.redirectStrayKey(replaced.entry, personKey("a", "KeyA")),
    ).toBe(true);
    emitAppFrameCommit(replaced, APP_FRAME.processId, APP_FRAME.routingId);
    replaced.flush();
    replaced.releaseMouseAnswers();
    await pending;
    expect(replaced.keyCommands("app")).toEqual([]);
    expect(replaced.keyCommands("agent")).toEqual([]);
    expect(replaced.keyCommands("owner")).toEqual([]);

    const closed = new FocusHarness();
    await closed.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(closed.detachCalls()).toBe(1);
    });
    const before = closed.buttonlessCount();
    closed.window.emit("closed");
    expect(
      closed.focus.redirectStrayKey(closed.entry, personKey("a", "KeyA")),
    ).toBe(false);
    await nextTurn();
    expect(closed.buttonlessCount()).toBe(before);
    expect(closed.keyCommands("app")).toEqual([]);
  });

  it("answers a reclaim and refuses the next input when a main-frame error page commits", async () => {
    const h = new FocusHarness();
    h.window.setFocusedFrame(null);
    const pending = h.dispatch(PRESS);
    await nextTurn();
    expect(h.reclaimCount()).toBe(1);
    expect(h.signals.some((signal) => signal.kind === "end")).toBe(false);
    emitAppMainFrameError(h);
    await pending;
    expect(h.signals.some((signal) => signal.kind === "end")).toBe(true);
    const keys = h.keyCommands("agent").length;
    await expect(h.dispatch(KEY)).resolves.toEqual(NOT_SENT_KEY);
    expect(h.keyCommands("agent")).toHaveLength(keys);
  });

  it("refuses input at once when a new main-frame document commits before any agent input", async () => {
    await expectReplacedBeforeInput((h) => {
      emitAppFrameCommit(h, APP_FRAME.processId, APP_FRAME.routingId);
    });
  });

  it("refuses input at once when the renderer goes before any agent input", async () => {
    await expectReplacedBeforeInput((h) => {
      h.window.emit("render-process-gone");
    });
  });

  it("forgets a never-used guard and refuses native key input after its window closes", async () => {
    const h = new FocusHarness();
    expect(appNavigationListeners(h)).toBe(1);
    h.window.emit("closed");
    expect(appNavigationListeners(h)).toBe(0);
    h.window.destroyed = true;
    await expect(h.dispatch(KEY)).resolves.toEqual(NOT_SENT_KEY);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.signals.some((signal) => signal.kind === "begin")).toBe(false);
  });

  it("returns not-sent once when the move-in press is refused", async () => {
    const h = new FocusHarness();
    h.refuseMouse = true;
    await expect(h.dispatch(KEY)).resolves.toEqual(NOT_SENT_KEY);
    expect(h.buttonless("agent")).toEqual([
      { type: "mousePressed", x: -1, y: -1, button: "none" },
      { type: "mouseReleased", x: -1, y: -1, button: "none" },
    ]);
    expect(h.played).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.entryContents.isDestroyed()).toBe(false);
    expect(h.entryContents.debugger.isAttached()).toBe(true);
  });

  it("sends the triggering key with its character when focus moved to another page", async () => {
    await withPlatform("linux", () => expectTriggeringCharacter());
    await withPlatform("darwin", () => expectTriggeringCharacter());
  });

  it("sends a key's character when it is replayed to the app page that received it", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    expect(h.emitAppKey(personKey("b", "KeyB"))).toBe(true);
    expect(h.keyCommands("app")).toEqual([]);
    h.flush();
    expect(h.keyCommands("app")).toEqual([
      ...strayKey("a", "KeyA"),
      ...strayKey("b", "KeyB"),
    ]);
    h.releaseMouseAnswers();
    await pending;
  });

  it("drops keys held for the app when a person's press moves focus to a plain tile", async () => {
    const h = new FocusHarness();
    h.window.setFocusedFrame(null);
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    h.flush();
    expect(h.reclaimCount()).toBe(1);
    h.window.setFocusedFrame(APP_FRAME);
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focus.handleGuestInput(h.owner, mouseDownInput("left"));
    expect(h.focus.redirectStrayKey(h.owner, personKey("b", "KeyB"))).toBe(
      false,
    );
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    h.answerReclaim(false);
    h.releaseMouseAnswers();
    await pending;
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
  });

  it("keeps the focused tile as owner when Enter hands it focus during another tab's agent input", async () => {
    const h = new FocusHarness();
    h.window.setFocusedFrame(null);
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const agentPending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    // This tile's own bracket is open, so the hand-off can tell its page the
    // coming focus move is the person's.
    const ownerPending = h.dispatchOn(h.owner, h.ownerContents, PRESS);
    await vi.waitFor(() => {
      expect(
        h.commands.some(
          (command) =>
            command.page === "owner" &&
            command.method === "Input.dispatchMouseEvent" &&
            command.params.button === "left",
        ),
      ).toBe(true);
    });
    const ownerKeys = h.keyCommands("owner").length;
    const appKeys = h.keyCommands("app").length;
    const agentKeys = h.keyCommands("agent").length;
    const hands = h.buttonlessCount();
    h.focus.report(WINDOW_ID, {
      kind: "appFocusesTile",
      registrationId: "owner",
    });

    expect(h.signals.some((signal) => signal.kind === "personPress")).toBe(
      false,
    );
    // Chromium has not moved focus yet. The tile is already the owner, so
    // the next key stays there instead of being held for the previous one.
    expect(h.focus.redirectStrayKey(h.owner, personKey("b", "KeyB"))).toBe(
      false,
    );
    await nextTurn();
    expect(h.keyCommands("owner")).toHaveLength(ownerKeys);
    expect(h.keyCommands("app")).toHaveLength(appKeys);
    expect(h.keyCommands("agent")).toHaveLength(agentKeys);

    h.focusTile("owner");
    h.focus.report(WINDOW_ID, {
      kind: "tileTookFocus",
      registrationId: "owner",
    });
    await nextTurn();
    expect(h.buttonlessCount()).toBe(hands);

    h.flush();
    if (h.reclaimCount() > 0) h.answerReclaim(false);
    h.releaseMouseAnswers();
    await agentPending;
    await ownerPending;
  });

  it("keeps app-restored focus on the agent tile during its in-flight press", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    const agentKeys = h.keyCommands("agent").length;
    const appKeys = h.keyCommands("app").length;
    const hands = h.buttonlessCount();

    h.focus.report(WINDOW_ID, {
      kind: "appFocusesTile",
      registrationId: "agent",
    });
    expect(h.signals.some((signal) => signal.kind === "personPress")).toBe(
      false,
    );
    h.focusTile("agent");
    h.focus.report(WINDOW_ID, {
      kind: "tileTookFocus",
      registrationId: "agent",
    });

    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      false,
    );
    h.flush();
    h.releaseMouseAnswers();
    await pending;
    expect(h.buttonlessCount()).toBe(hands);
    expect(h.keyCommands("agent")).toHaveLength(agentKeys);
    expect(h.keyCommands("app")).toHaveLength(appKeys);
  });

  it("sends app keys before the hand-on press and tile keys after it lands", async () => {
    const h = new FocusHarness();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    h.window.setFocusedFrame(null);
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    h.focus.handleGuestMouse(h.owner, mouseDown("left"));
    h.flush();
    expect(h.reclaimCount()).toBe(1);
    h.focusTile("owner");
    h.holdDeliveries = true;
    const beforeNote = h.buttonless("app").length;
    const noting = h.dispatch(PRESS);
    await untilButtonless(h, "app", beforeNote);
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    h.window.setFocusedFrame(null);
    h.flush();
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
    h.window.setFocusedFrame(APP_FRAME);
    h.clearTiles();
    h.holdDeliveries = true;
    const appKeysAt = h.commands.length;
    const appPresses = h.mousePresses("app");
    h.answerReclaim(false);
    expect(h.mousePresses("app")).toBe(appPresses);
    const sent = h.commands.slice(appKeysAt);
    const appKey = sent.findIndex(
      (command) =>
        command.page === "app" && command.method === "Input.dispatchKeyEvent",
    );
    const handOn = sent.findIndex(
      (command) =>
        command.page === "owner" &&
        command.method === "Input.dispatchMouseEvent" &&
        command.params.type === "mousePressed",
    );
    expect(appKey).toBeGreaterThanOrEqual(0);
    expect(handOn).toBeGreaterThan(appKey);
    expect(h.keyCommands("app")).toEqual(strayKey("a", "KeyA"));
    expect(h.keyCommands("owner")).toEqual([]);
    h.flush();
    expect(h.keyCommands("owner")).toEqual(strayKey("b", "KeyB"));
    expect(h.keyCommands("agent")).toEqual([]);
    h.releaseMouseAnswers();
    await pending;
    await noting;
  });

  it("signals reclaim again after the pending one is answered", async () => {
    const h = new FocusHarness();
    h.window.setFocusedFrame(null);
    const first = h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.reclaimCount()).toBe(1);
    });
    h.answerReclaim(false);
    await first;
    h.window.setFocusedFrame(null);
    const second = h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.reclaimCount()).toBe(2);
    });
    h.answerReclaim(false);
    await second;
  });

  it("sends held keys as the events Chromium would make", async () => {
    await withPlatform("darwin", () => expectChromiumHeldKeys(false, true));
    await withPlatform("linux", () => expectChromiumHeldKeys(true, false));
  });

  it("attaches a plain tile's bare debugger before sending the keys it is holding", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(1);
    });
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    expect(h.attachStamp("owner")).toBeNull();
    expect(h.matching("owner", "Page.enable")).toEqual([]);
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    await nextTurn();
    const attachAt = h.attachStamp("owner");
    const keyAt = h.commandStamp("owner", "Input.dispatchKeyEvent");
    if (attachAt === null || keyAt === null) {
      throw new Error("owner attach or held key was not recorded");
    }
    expect(attachAt).toBeLessThan(keyAt);
    expect(
      h.attaches
        .filter((attach) => attach.page === "owner")
        .map((attach) => attach.version),
    ).toEqual(["1.3"]);
    expect(h.matching("owner", "Page.enable")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual(strayKey("a", "KeyA"));
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
  });

  /**
   * Sends on the person's held Ctrl+R from the owner's focused tile, asking
   * `takePersonsKey` about `probe` as each key-down is dispatched: Chromium
   * hands a dispatched key-down to the page's `before-input-event` before it
   * answers.
   */
  async function personsKeyWhileSending(
    probe: Input,
  ): Promise<{ readonly h: FocusHarness; readonly during: boolean[] }> {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(1);
    });
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    const during: boolean[] = [];
    const sendCommand = vi.mocked(h.ownerContents.debugger.sendCommand);
    const answer = sendCommand.getMockImplementation();
    if (answer === undefined) throw new Error("expected the harness's answer");
    sendCommand.mockImplementation((method, params, sessionId) => {
      if (method === "Input.dispatchKeyEvent" && params.type !== "char") {
        during.push(h.focus.takePersonsKey(h.ownerContents, probe));
      }
      return answer(method, params, sessionId);
    });
    expect(
      h.focus.redirectStrayKey(h.entry, {
        ...personKey("r", "KeyR"),
        control: true,
      }),
    ).toBe(true);
    await nextTurn();
    return { h, during };
  }

  const arrivingCtrlR = { ...debuggerKey("r", "KeyR"), control: true };

  it("vouches for a held key of the person's while it sends it on, and no longer once its dispatch is answered", async () => {
    const { h, during } = await personsKeyWhileSending(arrivingCtrlR);

    expect(during).toEqual([true]);
    expect(h.focus.takePersonsKey(h.ownerContents, arrivingCtrlR)).toBe(false);
  });

  it("vouches only for the held key it sends on, and for none once its dispatch is answered untaken", async () => {
    // Without Ctrl: Chromium drops the send, and no `before-input-event`
    // takes the vouch.
    const { h, during } = await personsKeyWhileSending(
      debuggerKey("r", "KeyR"),
    );

    expect(during).toEqual([false]);
    expect(h.focus.takePersonsKey(h.ownerContents, arrivingCtrlR)).toBe(false);
  });

  it("lets a key through on the app page before a take-back starts, and the answer leaves the old tile", async () => {
    const h = new FocusHarness();
    h.window.setFocusedFrame(null);
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.flush();
    expect(h.reclaimCount()).toBe(1);
    h.window.setFocusedFrame(APP_FRAME);
    h.clearTiles();
    expect(h.emitAppKey(personKey("a", "KeyA"))).toBe(false);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    const towardTile = h.buttonless("owner").length;
    const opened = h.signals.find((signal) => signal.kind === "begin");
    if (opened === undefined || opened.kind !== "begin") {
      throw new Error("begin was not signaled");
    }
    expect(h.signals.some((signal) => signal.kind === "end")).toBe(false);
    h.releaseMouseAnswers();
    await pending;
    expect(h.signals).toContainEqual({
      kind: "end",
      bracketId: opened.bracketId,
    });
    h.answerReclaim(false);
    expect(h.buttonless("owner")).toHaveLength(towardTile);
  });

  it("drops a hand-back that finds the app page during an unanswered take-back", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(1);
    });
    const primed = h.buttonless("app").length;
    h.window.setFocusedFrame(null);
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilButtonless(h, "app", primed);
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.flush();
    expect(h.reclaimCount()).toBe(1);
    h.window.setFocusedFrame(APP_FRAME);
    h.clearTiles();
    const before = h.buttonlessCount();
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    expect(h.buttonlessCount()).toBe(before);
    await nextTurn();
    expect(h.buttonlessCount()).toBeGreaterThan(before);
    expect(h.played.at(-1)).toEqual({
      page: "app",
      button: "none",
      dropped: true,
      moved: false,
    });
    expect(h.reclaimCount()).toBe(1);
    expect(h.keyCommands("app")).toEqual(strayKey("a", "KeyA"));
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    h.answerReclaim(false);
    h.releaseMouseAnswers();
    await pending;
  });

  it("answers the agent command when focus lands before the page answers", async () => {
    const h = new FocusHarness();
    h.window.setFocusedFrame(null);
    const pending = h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.reclaimCount()).toBe(1);
    });
    const reclaimId = h.reclaimId();
    h.window.setFocusedFrame(APP_FRAME);
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focus.handleGuestInput(h.owner, mouseDownInput("left"));
    await pending;
    expect(h.signals).not.toContainEqual({ kind: "end", bracketId: reclaimId });
    const before = h.buttonlessCount();
    h.answerReclaim(false);
    await vi.waitFor(() => {
      expect(h.signals).toContainEqual({ kind: "end", bracketId: reclaimId });
    });
    expect(h.buttonlessCount()).toBe(before);
  });

  it("hands on after a late answer only when focus reads on the app page", async () => {
    const h = new FocusHarness();
    h.window.setFocusedFrame(null);
    const pending = h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.reclaimCount()).toBe(1);
    });
    const reclaimId = h.reclaimId();
    h.window.setFocusedFrame(APP_FRAME);
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focus.handleGuestInput(h.owner, mouseDownInput("left"));
    await pending;
    const before = h.buttonlessCount();
    h.window.setFocusedFrame(APP_FRAME);
    h.clearTiles();
    h.answerReclaim(false);
    await vi.waitFor(() => {
      expect(h.buttonlessCount()).toBeGreaterThan(before);
    });
    expect(h.buttonless("owner").length).toBeGreaterThan(0);
    await vi.waitFor(() => {
      expect(h.signals).toContainEqual({ kind: "end", bracketId: reclaimId });
    });
  });

  it("ignores an app focus report while a take-back is still unanswered", async () => {
    const pendingTakeBack = new FocusHarness();
    pendingTakeBack.window.setFocusedFrame(null);
    const pending = pendingTakeBack.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(pendingTakeBack.reclaimCount()).toBe(1);
    });
    const before = pendingTakeBack.buttonlessCount();
    reportAppFocus(pendingTakeBack, null);
    expect(pendingTakeBack.buttonlessCount()).toBe(before);
    pendingTakeBack.answerReclaim(false);
    await pending;
  });

  it("leaves focus on the app page when no take-back put it there", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    h.moveOnDelivery = false;
    const pending = h.dispatch(PRESS);
    await untilButtonless(h, "owner", 0);
    h.window.setFocusedFrame(APP_FRAME);
    h.clearTiles();
    h.flush();
    expect(ownerHandOn(h)).toEqual({
      page: "owner",
      button: "none",
      dropped: true,
      moved: false,
    });
    expect(h.emitAppKey(personKey("a", "KeyA"))).toBe(false);
    h.releaseMouseAnswers();
    await pending;
  });

  it("ignores an app focus report tagged for a different take-back while handing on", async () => {
    const handOn = await queueHandOn();
    const beforeApp = handOn.h.buttonless("app").length;
    reportAppFocus(handOn.h, null);
    reportAppFocus(handOn.h, "other-reclaim");
    expect(handOn.h.buttonless("app")).toHaveLength(beforeApp);
    handOn.h.flush();
    expect(ownerHandOn(handOn.h)).toEqual({
      page: "owner",
      button: "none",
      dropped: false,
      moved: true,
    });
    await finishHandOn(handOn);
  });

  it("drops the hand-on when app focus reports the take-back before it lands", async () => {
    const handOn = await queueHandOn();
    reportAppFocus(handOn.h, handOn.reclaimId);
    expect(handOn.h.emitAppKey(personKey("a", "KeyA"))).toBe(false);
    handOn.h.flush();
    expect(ownerHandOn(handOn.h)).toEqual({
      page: "owner",
      button: "none",
      dropped: true,
      moved: false,
    });
    await finishHandOn(handOn);
  });

  it("leaves focus on the tile when the take-back's report arrives after the hand-on", async () => {
    const handOn = await queueHandOn();
    handOn.h.flush();
    const beforeApp = handOn.h.buttonless("app").length;
    reportAppFocus(handOn.h, handOn.reclaimId);
    expect(handOn.h.buttonless("app")).toHaveLength(beforeApp);
    expect(
      handOn.h.focus.redirectStrayKey(handOn.h.owner, personKey("a", "KeyA")),
    ).toBe(false);
    await finishHandOn(handOn);
  });

  it("does not send a key typed before a take-back starts to the tile the person returns to", async () => {
    const h = new FocusHarness();
    h.window.setFocusedFrame(null);
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.flush();
    expect(h.reclaimCount()).toBe(1);
    h.window.setFocusedFrame(APP_FRAME);
    h.clearTiles();
    expect(h.emitAppKey(personKey("a", "KeyA"))).toBe(false);
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focus.handleGuestInput(h.owner, mouseDownInput("left"));
    h.answerReclaim(false);
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.focus.redirectStrayKey(h.owner, personKey("b", "KeyB"))).toBe(
      false,
    );
    h.releaseMouseAnswers();
    await pending;
  });

  it("holds an app key for the owner tile after a take-back starts and sends it when that tile lands", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focus.handleGuestInput(h.owner, mouseDownInput("left"));
    h.window.setFocusedFrame(null);
    h.clearTiles();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const before = h.buttonless("app").length;
    const pending = h.dispatch(PRESS);
    await untilButtonless(h, "app", before);
    h.flush();
    expect(h.reclaimCount()).toBe(1);
    h.window.setFocusedFrame(APP_FRAME);
    h.clearTiles();
    reportReclaimStarting(h);
    // What the app page's other key listeners read: a person's key is held
    // here, and its replay is not.
    const ctrlR = { ...personKey("r", "KeyR"), control: true };
    expect(holdsAppKey(h.window, ctrlR)).toBe(true);
    expect(
      holdsAppKey(h.window, { ...debuggerKey("r", "KeyR"), control: true }),
    ).toBe(false);
    expect(h.emitAppKey(personKey("a", "KeyA"))).toBe(true);
    expect(h.keyCommands("owner")).toEqual([]);
    h.holdDeliveries = true;
    h.answerReclaim(false);
    expect(h.keyCommands("owner")).toEqual([]);
    h.flush();
    expect(h.keyCommands("owner")).toEqual(strayKey("a", "KeyA"));
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    h.releaseMouseAnswers();
    await pending;
  });

  it("drops a held key when the owner tile's focused frame changed before the hand-back lands", async () => {
    const { h, pending } = await queueTileKey();
    h.tileFrame = OTHER_FRAME;
    h.flush();
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    h.releaseMouseAnswers();
    await pending;
  });

  it("sends a held key when the owner tile's focused frame is still the one it was bound to", async () => {
    const { h, pending } = await queueTileKey();
    h.flush();
    expect(h.keyCommands("owner")).toEqual(strayKey("a", "KeyA"));
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    h.releaseMouseAnswers();
    await pending;
  });

  it("drops a held key after its frame commits a new document", async () => {
    const { h, pending } = await queueTileKey();
    h.focus.frameCommitted(h.owner, TILE_FRAME, true);
    h.flush();
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    h.releaseMouseAnswers();
    await pending;
  });

  it("sends a held key when a different frame commits", async () => {
    const { h, pending } = await queueTileKey();
    h.focus.frameCommitted(h.owner, OTHER_FRAME, false);
    h.flush();
    expect(h.keyCommands("owner")).toEqual(strayKey("a", "KeyA"));
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    h.releaseMouseAnswers();
    await pending;
  });

  it("binds nothing to a tile frame that was ready to commit before any agent input", async () => {
    const h = new FocusHarness();
    h.focus.frameReadyToCommit(h.owner, TILE_FRAME);
    await h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(1);
    });
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focus.handleGuestInput(h.owner, mouseDownInput("left"));
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    await nextTurn();
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    h.focus.frameCommitted(h.owner, TILE_FRAME, true);
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    await nextTurn();
    expect(h.keyCommands("owner")).toEqual(strayKey("b", "KeyB"));
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
  });

  it("drops a held key when its frame is ready to commit", async () => {
    const { h, pending } = await queueTileKey();
    h.focus.frameReadyToCommit(h.owner, TILE_FRAME);
    h.flush();
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    h.releaseMouseAnswers();
    await pending;
  });

  it("drops the triggering key when the owner tile's focused frame differs", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focus.handleGuestInput(h.owner, mouseDownInput("left"));
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    h.tileFrame = OTHER_FRAME;
    h.focusTile("owner");
    expect(h.keyCommands("owner")).toEqual([]);
    await nextTurn();
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
  });

  it("sends the triggering key with its character when the owner tile's focused frame matches", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focus.handleGuestInput(h.owner, mouseDownInput("left"));
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    expect(h.keyCommands("owner")).toEqual([]);
    await nextTurn();
    expect(h.keyCommands("owner")).toEqual(strayKey("a", "KeyA"));
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
  });

  it("clears a hand-on whose press settles unmoved because the tile debugger detached", async () => {
    const h = new FocusHarness();
    h.window.setFocusedFrame(null);
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const pending = h.dispatch(PRESS);
    await untilQueued(h, "app");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.flush();
    expect(h.reclaimCount()).toBe(1);
    h.window.setFocusedFrame(APP_FRAME);
    h.focusTile("owner");
    h.focus.handleGuestInput(h.owner, mouseDownInput("left"));
    h.releaseMouseAnswers();
    await pending;
    await nextTurn();
    h.clearTiles();
    h.window.setFocusedFrame(APP_FRAME);
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const towardOwner = h.buttonless("owner").length;
    h.answerReclaim(false);
    expect(h.buttonless("owner").length).toBeGreaterThan(towardOwner);
    const detaches = h.detachCalls();
    h.ownerContents.debugger.detach();
    await nextTurn();
    expect(h.emitAppKey(personKey("a", "KeyA"))).toBe(false);
    h.releaseMouseAnswers();
    await nextTurn();
    expect(h.detachCalls()).toBeGreaterThan(detaches);
    expect(h.window.debugger.isAttached()).toBe(false);
  });

  it("holds a second stray key for the old owner during a pending take-back", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focus.handleGuestInput(h.owner, mouseDownInput("left"));
    h.window.setFocusedFrame(null);
    h.clearTiles();
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const before = h.buttonless("app").length;
    const pending = h.dispatch(PRESS);
    await untilButtonless(h, "app", before);
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    h.flush();
    expect(h.reclaimCount()).toBe(1);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
    h.focusTile("owner");
    h.focus.handleGuestInput(h.owner, mouseDownInput("left"));
    expect(h.keyCommands("owner")).toEqual([
      ...strayKey("a", "KeyA"),
      ...strayKey("b", "KeyB"),
    ]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
    h.answerReclaim(false);
    h.releaseMouseAnswers();
    await pending;
  });

  it("sends no hand-back when the window is disposed before it runs", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(1);
    });
    const before = h.buttonlessCount();
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    h.window.emit("closed");
    await nextTurn();
    expect(h.buttonlessCount()).toBe(before);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
  });

  it("sends held keys when a person press lands focus before the hand-back, and sends none", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(1);
    });
    const before = h.buttonlessCount();
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.emitAppPress("left")).toBe(false);
    h.window.emit("input-event", {}, mouseDownInput("left"));
    expect(h.keyCommands("app")).toEqual(strayKey("a", "KeyA"));
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
    await nextTurn();
    expect(h.buttonlessCount()).toBe(before);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(2);
    });
    expect(h.window.debugger.isAttached()).toBe(false);
  });

  it("drops a replay when the focused frame's renderer is gone", async () => {
    let destroyed = false;
    const dying: FocusedFrame = {
      get processId(): number {
        if (destroyed) throw new Error("frame destroyed");
        return TILE_FRAME.processId;
      },
      get routingId(): number {
        if (destroyed) throw new Error("frame destroyed");
        return TILE_FRAME.routingId;
      },
      isDestroyed(): boolean {
        return destroyed;
      },
    };
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    h.tileFrame = dying;
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focus.handleGuestInput(h.owner, mouseDownInput("left"));
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    destroyed = true;
    await nextTurn();
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    destroyed = false;
    await nextTurn();
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.focus.redirectStrayKey(h.entry, personKey("c", "KeyC"))).toBe(
      true,
    );
    await nextTurn();
    expect(h.keyCommands("owner")).toEqual(strayKey("c", "KeyC"));
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
  });

  it("leaves an app key bound when the page starts navigating and keeps loading", async () => {
    const h = await idleApp();
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    emitAppFrameStart(h, false, APP_FRAME.processId, APP_FRAME.routingId);
    await nextTurn();
    expect(h.keyCommands("app")).toEqual(strayKey("a", "KeyA"));
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    await nextTurn();
    expect(h.keyCommands("app")).toEqual([
      ...strayKey("a", "KeyA"),
      ...strayKey("b", "KeyB"),
    ]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
  });

  it("binds a key read after ready-to-commit once the page stops loading", async () => {
    const h = await idleApp();
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    emitAppReadyToCommit(h, false, APP_FRAME.processId, APP_FRAME.routingId);
    await nextTurn();
    expect(h.keyCommands("app")).toEqual([]);
    emitAppStopLoading(h);
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    await nextTurn();
    expect(h.keyCommands("app")).toEqual(strayKey("b", "KeyB"));
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
  });

  it("marks an app frame that is ready to commit before the window has focus state", async () => {
    const h = new FocusHarness();
    expect(appNavigationListeners(h)).toBe(1);
    emitAppReadyToCommit(h, false, APP_FRAME.processId, APP_FRAME.routingId);
    await h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(1);
    });
    expect(appNavigationListeners(h)).toBe(1);
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    await nextTurn();
    expect(h.keyCommands("app")).toEqual([]);
    emitAppFrameCommit(h, APP_FRAME.processId, APP_FRAME.routingId);
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    await nextTurn();
    expect(h.keyCommands("app")).toEqual(strayKey("b", "KeyB"));
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
  });

  it("drops the app page's navigation listeners when the window closes", () => {
    const h = new FocusHarness();
    expect(appNavigationListeners(h)).toBe(1);
    h.window.emit("closed");
    expect(appNavigationListeners(h)).toBe(0);
  });

  it("drops the app page's navigation listeners when the guard is disposed", async () => {
    const h = await idleApp();
    expect(appNavigationListeners(h)).toBe(1);
    h.focus.dispose();
    expect(appNavigationListeners(h)).toBe(0);
  });

  it("drops a key at ready-to-commit and binds again after the commit", async () => {
    const h = await idleApp();
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    emitAppReadyToCommit(h, false, APP_FRAME.processId, APP_FRAME.routingId);
    await nextTurn();
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    await nextTurn();
    expect(h.keyCommands("app")).toEqual([]);
    emitAppFrameCommit(h, APP_FRAME.processId, APP_FRAME.routingId);
    expect(h.focus.redirectStrayKey(h.entry, personKey("c", "KeyC"))).toBe(
      true,
    );
    await nextTurn();
    expect(h.keyCommands("app")).toEqual(strayKey("c", "KeyC"));
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
  });

  it("ignores a same-document ready-to-commit", async () => {
    const h = await idleApp();
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    emitAppReadyToCommit(h, true, APP_FRAME.processId, APP_FRAME.routingId);
    await nextTurn();
    expect(h.keyCommands("app")).toEqual(strayKey("a", "KeyA"));
    emitAppReadyToCommit(h, false, APP_FRAME.processId, APP_FRAME.routingId);
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    await nextTurn();
    expect(h.keyCommands("app")).toEqual(strayKey("a", "KeyA"));
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
  });

  it("drops a key held while focus could not be read, and lands with nothing held", async () => {
    const h = await pressOwnerWhileUnreadable();
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    const played = h.played.length;
    h.window.setFocusedFrame(APP_FRAME);
    h.focusTile("owner");
    await nextTurn();
    expect(h.played.slice(played)).toEqual([
      { page: "owner", button: "none", dropped: true, moved: false },
    ]);
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.focus.redirectStrayKey(h.owner, personKey("b", "KeyB"))).toBe(
      false,
    );
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
  });

  it("drops a key held after the owner's frame is ready to commit while focus cannot be read", async () => {
    const h = await idleApp();
    expect(h.emitAppKey(personKey("z", "KeyZ"))).toBe(false);
    h.window.setFocusedFrame(null);
    h.clearTiles();
    emitAppReadyToCommit(h, false, APP_FRAME.processId, APP_FRAME.routingId);
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    emitAppFrameCommit(h, APP_FRAME.processId, APP_FRAME.routingId);
    h.window.setFocusedFrame(APP_FRAME);
    h.clearTiles();
    await nextTurn();
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
  });

  it("sends an app key bound when focus moves to the app page with no press", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(1);
    });
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focus.handleGuestInput(h.owner, mouseDownInput("left"));
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    h.window.setFocusedFrame(APP_FRAME);
    h.clearTiles();
    expect(h.emitAppKey(personKey("b", "KeyB"))).toBe(true);
    await nextTurn();
    expect(h.keyCommands("app")).toEqual(strayKey("b", "KeyB"));
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
  });

  it("drops a hand-back aimed at the app when a plain tile holds focus with no press", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(1);
    });
    expect(h.focus.redirectStrayKey(h.entry, personKey("a", "KeyA"))).toBe(
      true,
    );
    h.focusTile("owner");
    await nextTurn();
    expect(h.played.at(-1)).toEqual({
      page: "app",
      button: "none",
      dropped: true,
      moved: false,
    });
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    await nextTurn();
    expect(h.keyCommands("owner")).toEqual(strayKey("b", "KeyB"));
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
  });

  it("moves a parked agent tab's hand-back to the person's tile", async () => {
    const h = new FocusHarness();
    await h.dispatch(PRESS);
    await vi.waitFor(() => {
      expect(h.detachCalls()).toBe(1);
    });
    h.focusTile("owner");
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focus.handleGuestInput(h.owner, mouseDownInput("left"));
    h.holdDeliveries = true;
    h.holdMouseAnswers = true;
    const primed = h.buttonless("app").length;
    const pending = h.dispatch(PRESS);
    await untilButtonless(h, "app", primed);
    h.window.blur();
    h.flush();
    h.releaseMouseAnswers();
    await pending;
    expect(h.focus.suppressesTileFocus(h.entry)).toBe(true);
    const played = h.played.length;
    h.window.focus();
    expect(h.played.slice(played)).toEqual([
      { page: "owner", button: "none", dropped: false, moved: true },
    ]);
    expect(h.focus.redirectStrayKey(h.owner, personKey("b", "KeyB"))).toBe(
      false,
    );
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.focus.redirectStrayKey(h.entry, personKey("c", "KeyC"))).toBe(
      true,
    );
    await nextTurn();
    expect(h.keyCommands("owner")).toEqual(strayKey("c", "KeyC"));
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
  });

  it("honors an app focus report once window focus clears the take-back", async () => {
    const handOn = await queueHandOn();
    await nextTurn();
    const blocked = appEmulation(handOn.h);
    reportAppFocus(handOn.h, null);
    await nextTurn();
    expect(appEmulation(handOn.h)).toEqual(blocked);
    handOn.h.focusTile("owner");
    handOn.h.window.blur();
    handOn.h.window.focus();
    handOn.h.window.setFocusedFrame(APP_FRAME);
    handOn.h.clearTiles();
    const cleared = appEmulation(handOn.h).length;
    reportAppFocus(handOn.h, null);
    await vi.waitFor(() => {
      expect(appEmulation(handOn.h).length).toBeGreaterThan(cleared);
    });
    expect(appEmulation(handOn.h).at(-1)).toEqual({ enabled: true });
    await finishHandOn(handOn);
  });

  it("honors an app focus report once the owner tile is forgotten", async () => {
    const handOn = await queueHandOn();
    await nextTurn();
    const blocked = appEmulation(handOn.h);
    reportAppFocus(handOn.h, null);
    await nextTurn();
    expect(appEmulation(handOn.h)).toEqual(blocked);
    handOn.h.focus.forget(handOn.h.owner);
    const cleared = appEmulation(handOn.h).length;
    reportAppFocus(handOn.h, null);
    await vi.waitFor(() => {
      expect(appEmulation(handOn.h).length).toBeGreaterThan(cleared);
    });
    expect(appEmulation(handOn.h).at(-1)).toEqual({ enabled: true });
    await finishHandOn(handOn);
  });

  it("sends keys held at the agent's tab to the app page once its press moves focus", async () => {
    const { h, pending } = await queueStuckReclaim();
    h.holdDeliveries = true;
    const appPresses = h.mousePresses("app");
    h.answerReclaim(false);
    expect(h.mousePresses("app")).toBe(appPresses + 1);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    h.flush();
    expect(h.played.at(-1)).toEqual({
      page: "app",
      button: "none",
      dropped: false,
      moved: true,
    });
    expect(h.keyCommands("app")).toEqual(strayKey("a", "KeyA"));
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.reclaimCount()).toBe(1);
    h.releaseMouseAnswers();
    await pending;
  });

  it("sends app keys before handing a stuck take-back on to the tile the person pressed", async () => {
    const { h, pending } = await queueStuckReclaim();
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focusTile("owner");
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    h.focusTile("agent");
    h.holdDeliveries = true;
    const at = h.commands.length;
    h.answerReclaim(false);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
    h.flush();
    const sent = h.commands.slice(at);
    const appKey = sent.findIndex(
      (command) =>
        command.page === "app" && command.method === "Input.dispatchKeyEvent",
    );
    const handOn = sent.findIndex(
      (command) =>
        command.page === "owner" &&
        command.method === "Input.dispatchMouseEvent" &&
        command.params.type === "mousePressed",
    );
    const ownerKey = sent.findIndex(
      (command) =>
        command.page === "owner" && command.method === "Input.dispatchKeyEvent",
    );
    expect(appKey).toBeGreaterThanOrEqual(0);
    expect(handOn).toBeGreaterThan(appKey);
    expect(ownerKey).toBeGreaterThan(handOn);
    expect(h.keyCommands("app")).toEqual(strayKey("a", "KeyA"));
    expect(h.keyCommands("owner")).toEqual(strayKey("b", "KeyB"));
    expect(h.keyCommands("agent")).toEqual([]);
    await nextTurn();
    expect(h.keyCommands("owner")).toEqual(strayKey("b", "KeyB"));
    expect(h.reclaimCount()).toBe(1);
    h.releaseMouseAnswers();
    await pending;
  });

  it("drops the app press when the person focuses the owner tile before it is delivered", async () => {
    const { h, pending } = await queueStuckReclaim();
    h.holdDeliveries = true;
    const appPresses = h.mousePresses("app");
    h.answerReclaim(false);
    expect(h.mousePresses("app")).toBe(appPresses + 1);
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focusTile("owner");
    h.window.setFocusedFrame(APP_FRAME);
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    h.flush();
    expect(h.played.at(-1)).toEqual({
      page: "app",
      button: "none",
      dropped: true,
      moved: false,
    });
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
    h.releaseMouseAnswers();
    await nextTurn();
    expect(h.keyCommands("owner")).toEqual(strayKey("b", "KeyB"));
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.reclaimCount()).toBe(1);
    await pending;
  });

  it("settles an answered take-back as app focus when the page reports it before the press lands", async () => {
    const { h, pending } = await queueStuckReclaim();
    h.window.setFocusedFrame(APP_FRAME);
    expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
    h.focusTile("agent");
    h.holdDeliveries = true;
    const appPresses = h.mousePresses("app");
    const ownerPresses = h.mousePresses("owner");
    const played = h.played.length;
    h.answerReclaim(false);
    expect(h.mousePresses("app")).toBe(appPresses + 1);
    expect(h.mousePresses("owner")).toBe(ownerPresses);
    h.clearTiles();
    reportAppFocus(h, null);
    expect(h.mousePresses("owner")).toBe(ownerPresses);
    expect(h.keyCommands("app")).toEqual(strayKey("a", "KeyA"));
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.emitAppKey(personKey("c", "KeyC"))).toBe(false);
    h.flush();
    expect(h.played).toHaveLength(played + 1);
    expect(h.played.at(-1)).toEqual({
      page: "app",
      button: "none",
      dropped: true,
      moved: false,
    });
    h.releaseMouseAnswers();
    await nextTurn();
    expect(h.mousePresses("owner")).toBe(ownerPresses);
    expect(h.keyCommands("agent")).toEqual([]);
    await pending;
  });

  it("keeps keys held when a take-back is answered with no focused frame", async () => {
    const { h, pending } = await queueStuckReclaim();
    const reclaimId = h.reclaimId();
    h.clearTiles();
    const appPresses = h.mousePresses("app");
    h.answerReclaim(false);
    expect(h.mousePresses("app")).toBe(appPresses);
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
    await nextTurn();
    expect(h.signals).toContainEqual({ kind: "end", bracketId: reclaimId });
    expect(h.reclaimCount()).toBe(1);
    h.window.setFocusedFrame(APP_FRAME);
    h.clearTiles();
    h.releaseMouseAnswers();
    await pending;
    expect(h.reclaimCount()).toBe(1);
    expect(h.focus.suppressesTileFocus(h.entry)).toBe(true);
    expect(h.keyCommands("app")).toEqual([]);
    h.focusTile("agent");
    const after = h.mousePresses("app");
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    await nextTurn();
    expect(h.mousePresses("app")).toBe(after + 1);
    expect(h.keyCommands("app")).toEqual([
      ...strayKey("a", "KeyA"),
      ...strayKey("b", "KeyB"),
    ]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.reclaimCount()).toBe(1);
  });

  it("keeps keys held when the app press is refused and the stray tab stays focused", async () => {
    const { h, pending } = await queueStuckReclaim();
    const reclaimId = h.reclaimId();
    h.window.setFocusedFrame(APP_FRAME);
    h.focusTile("agent");
    const attaches = h.attaches.filter(
      (attach) => attach.page === "app",
    ).length;
    h.window.debugger.detach();
    expect(h.window.debugger.isAttached()).toBe(false);
    h.refuseMouse = true;
    const appPresses = h.mousePresses("app");
    const played = h.played.length;
    h.answerReclaim(false);
    expect(h.window.debugger.isAttached()).toBe(true);
    expect(h.attaches.filter((attach) => attach.page === "app")).toHaveLength(
      attaches + 1,
    );
    expect(h.mousePresses("app")).toBe(appPresses + 1);
    expect(h.played).toHaveLength(played);
    await nextTurn();
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.signals).toContainEqual({ kind: "end", bracketId: reclaimId });
    expect(h.reclaimCount()).toBe(1);
    h.refuseMouse = false;
    h.releaseMouseAnswers();
    await pending;
    expect(h.focus.suppressesTileFocus(h.entry)).toBe(true);
    const after = h.mousePresses("app");
    expect(h.focus.redirectStrayKey(h.entry, personKey("b", "KeyB"))).toBe(
      true,
    );
    await nextTurn();
    expect(h.mousePresses("app")).toBe(after + 1);
    expect(h.keyCommands("app")).toEqual([
      ...strayKey("a", "KeyA"),
      ...strayKey("b", "KeyB"),
    ]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
  });

  it("drops app keys when app code focuses a plain tile before the press is delivered", async () => {
    const { h, pending } = await queueStuckReclaim();
    h.window.setFocusedFrame(APP_FRAME);
    h.focusTile("agent");
    h.holdDeliveries = true;
    const appPresses = h.mousePresses("app");
    h.answerReclaim(false);
    expect(h.mousePresses("app")).toBe(appPresses + 1);
    h.focusTile("owner");
    h.flush();
    expect(h.played.at(-1)).toEqual({
      page: "app",
      button: "none",
      dropped: true,
      moved: false,
    });
    h.releaseMouseAnswers();
    await nextTurn();
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.focus.suppressesTileFocus(h.owner)).toBe(false);
    expect(h.focus.redirectStrayKey(h.owner, personKey("b", "KeyB"))).toBe(
      false,
    );
    expect(h.keyCommands("app")).toEqual([]);
    expect(h.keyCommands("owner")).toEqual([]);
    expect(h.keyCommands("agent")).toEqual([]);
    expect(h.reclaimCount()).toBe(1);
    await pending;
  });

  it("holds the window focus turn and end signal on a retried OOPIF press until the retry's own hand-back settles", async () => {
    const h = new FocusHarness();
    const lease = h.session.acquire();
    await lease.ready();

    let oopifLive = true;
    let holdRetryAppHandBack = false;
    let releaseRetryAppHandBack: (() => void) | null = null;
    const retryHandBackHeld = Promise.withResolvers<void>();

    const agentSpy = vi.mocked(h.entryContents.debugger.sendCommand);
    const baseAgentSend = agentSpy.getMockImplementation();
    if (baseAgentSend === undefined) {
      throw new Error("expected agent debugger sendCommand mock");
    }
    agentSpy.mockImplementation(
      (
        method: string,
        params: Record<string, unknown>,
        sessionId: string | undefined,
      ) => {
        if (method === "Page.getFrameTree") {
          return Promise.resolve({
            frameTree: {
              frame: {
                id: "main-frame",
                url: "https://top.test/",
                name: "",
              },
            },
          });
        }
        if (method === "Page.getLayoutMetrics") {
          return Promise.resolve({
            cssVisualViewport: { pageX: 0, pageY: 0, scale: 1 },
          });
        }
        if (method === "DOM.getNodeForLocation") {
          if (!oopifLive) return Promise.reject(new Error("No node"));
          return Promise.resolve({ backendNodeId: 20, frameId: "main-frame" });
        }
        if (method === "DOM.describeNode") {
          return Promise.resolve({
            node: { nodeName: "IFRAME", frameId: "oopif-1" },
          });
        }
        if (method === "DOM.getBoxModel") {
          return Promise.resolve({
            model: {
              border: [0, 0, 100, 0, 100, 100, 0, 100],
              content: [0, 0, 100, 0, 100, 100, 0, 100],
              width: 100,
              height: 100,
            },
          });
        }
        if (method === "Target.getTargets") {
          return Promise.resolve({
            targetInfos: oopifLive
              ? [
                  {
                    targetId: "oopif-1",
                    type: "iframe",
                    url: "https://child.test/",
                  },
                ]
              : [],
          });
        }
        if (method === "Target.attachToTarget") {
          return Promise.resolve({ sessionId: "child-session-1" });
        }
        if (
          method === "Input.dispatchMouseEvent" &&
          sessionId === "child-session-1"
        ) {
          oopifLive = false;
          h.entryContents.debugger.emitMessage(
            "Target.detachedFromTarget",
            { sessionId: "child-session-1", targetId: "oopif-1" },
            undefined,
          );
          return Promise.reject(new Error("Target closed"));
        }
        if (
          method === "Input.dispatchMouseEvent" &&
          sessionId === undefined &&
          !oopifLive &&
          params.button === "left"
        ) {
          holdRetryAppHandBack = true;
        }
        return baseAgentSend(method, params, sessionId);
      },
    );

    const appSpy = vi.mocked(h.window.debugger.sendCommand);
    const baseAppSend = appSpy.getMockImplementation();
    if (baseAppSend === undefined) {
      throw new Error("expected app debugger sendCommand mock");
    }
    appSpy.mockImplementation(
      (
        method: string,
        params: Record<string, unknown>,
        sessionId: string | undefined,
      ) => {
        if (
          holdRetryAppHandBack &&
          method === "Input.dispatchMouseEvent" &&
          params.type === "mousePressed" &&
          params.button === "none"
        ) {
          holdRetryAppHandBack = false;
          return new Promise<unknown>((resolve) => {
            releaseRetryAppHandBack = (): void => {
              resolve(baseAppSend(method, params, sessionId));
            };
            retryHandBackHeld.resolve();
          });
        }
        return baseAppSend(method, params, sessionId);
      },
    );

    const retriedPress = h.dispatch(PRESS);
    await retryHandBackHeld.promise;

    // Queue a second agent tab's field edit behind the window focus turn (`this.ordinary > 0`)
    // while the retry's hand-back is still in flight.
    h.ownerContents.debugger.attach("1.3");
    h.owner.agentCdpLease = h.entry.agentCdpLease;
    const ownerSession = new BrowserDebugSession({
      webContents: h.ownerContents,
      onDetached: () => undefined,
      interceptFileChooser: () => false,
      isPageChanging: () => false,
    });
    vi.spyOn(ownerSession, "isReady").mockReturnValue(true);
    vi.spyOn(ownerSession, "attachment").mockImplementation(() => h.attachment);
    setFocusedFieldEdit(ownerSession, async () => ({
      outcome: "applied",
      sample: null,
    }));
    const queuedFieldOnOtherTab = h.focus.dispatchInput(
      h.owner,
      ownerSession,
      TARGET,
      FIELD_EDIT,
      ownerSession.inputResetCount(),
      () => null,
    );
    await nextTurn();
    await nextTurn();

    const beginsWhileHeld = h.signals.filter((s) => s.kind === "begin");
    const endsWhileHeld = h.signals.filter((s) => s.kind === "end");
    // Attempt 0 opened and closed; Attempt 1 opened (`beginsWhileHeld[1]`) and must NOT have closed
    // or released the window turn to `queuedFieldOnOtherTab` yet!
    expect(beginsWhileHeld).toHaveLength(2);
    expect(endsWhileHeld).toHaveLength(1);
    expect(endsWhileHeld[0]?.bracketId).toBe(beginsWhileHeld[0]?.bracketId);

    if (releaseRetryAppHandBack === null) {
      throw new Error("expected retry app hand-back to be held");
    }
    const releaseHandBack: () => void = releaseRetryAppHandBack;
    releaseHandBack();

    await expect(retriedPress).resolves.toEqual(MOUSE_OK);
    await expect(queuedFieldOnOtherTab).resolves.toMatchObject({
      kind: "cdpApplyTextEdit",
      ok: true,
    });

    const finalBegins = h.signals.filter((s) => s.kind === "begin");
    const finalEnds = h.signals.filter((s) => s.kind === "end");
    expect(finalBegins).toHaveLength(3);
    expect(finalEnds).toHaveLength(3);

    lease.release();
  });
});

function appEmulation(h: FocusHarness): Record<string, unknown>[] {
  return h.matching("app", "Emulation.setFocusEmulationEnabled");
}

async function expectReplacedBeforeInput(
  replace: (h: FocusHarness) => void,
): Promise<void> {
  const h = new FocusHarness();
  replace(h);
  await expect(h.dispatch(KEY)).resolves.toEqual(NOT_SENT_KEY);
  expect(h.keyCommands("agent")).toEqual([]);
  const begins = h.signals.filter((signal) => signal.kind === "begin").length;
  h.focus.report(WINDOW_ID, { kind: "guardStarted" });
  await expect(h.dispatch(KEY)).resolves.toEqual(KEY_OK);
  expect(h.signals.filter((signal) => signal.kind === "begin").length).toBe(
    begins + 1,
  );
  expect(h.keyCommands("agent").length).toBeGreaterThan(0);
}

async function idleApp(): Promise<FocusHarness> {
  const h = new FocusHarness();
  await h.dispatch(PRESS);
  await vi.waitFor(() => {
    expect(h.detachCalls()).toBe(1);
  });
  return h;
}

async function pressOwnerWhileUnreadable(): Promise<FocusHarness> {
  const h = await idleApp();
  h.window.setFocusedFrame(null);
  h.clearTiles();
  expect(h.focus.handleGuestMouse(h.owner, mouseDown("left"))).toBe(false);
  return h;
}

function appNavigationListeners(h: FocusHarness): number {
  const ready = h.window.listenerCount(READY_TO_COMMIT_EVENT);
  const commit = h.window.listenerCount("did-frame-navigate");
  const failed = h.window.listenerCount("did-fail-provisional-load");
  const stopped = h.window.listenerCount("did-stop-loading");
  const gone = h.window.listenerCount("render-process-gone");
  if (
    ready !== commit ||
    ready !== failed ||
    ready !== stopped ||
    ready !== gone
  ) {
    throw new Error("app navigation listeners are not attached together");
  }
  return ready;
}

function emitAppReadyToCommit(
  h: FocusHarness,
  sameDocument: boolean,
  processId: number,
  routingId: number,
): void {
  h.window.emit(
    READY_TO_COMMIT_EVENT,
    {},
    "https://example.test/next",
    sameDocument,
    true,
    processId,
    routingId,
  );
}

function emitAppFrameStart(
  h: FocusHarness,
  inPlace: boolean,
  processId: number,
  routingId: number,
): void {
  h.window.emit(
    "did-start-navigation",
    {},
    "https://example.test/next",
    inPlace,
    true,
    processId,
    routingId,
  );
}

function emitAppFrameCommit(
  h: FocusHarness,
  processId: number,
  routingId: number,
): void {
  h.window.emit(
    "did-frame-navigate",
    {},
    "https://example.test/next",
    200,
    "OK",
    true,
    processId,
    routingId,
  );
}

function emitAppStopLoading(h: FocusHarness): void {
  h.window.emit("did-stop-loading");
}

function emitAppMainFrameError(h: FocusHarness): void {
  h.window.emit(
    "did-fail-provisional-load",
    {},
    -105,
    "name not resolved",
    "https://example.test/error",
    true,
    APP_FRAME.processId,
    APP_FRAME.routingId,
  );
}
