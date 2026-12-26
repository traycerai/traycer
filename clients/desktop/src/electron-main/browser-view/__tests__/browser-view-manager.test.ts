import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { InputEvent, WebContents, MouseInputEvent } from "electron";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { READ_TAP_TEXT_FOCUS } from "@traycer/protocol/host/browser/document-observer";
import type { Mock } from "vitest";
import { isHeldGuestFocused } from "../../app/held-guest-focus";
import { log } from "../../app/logger";
import { isSiteJustUsed, PERSON_USE_MS } from "../storage/site-use";
import { RunnerHostEvent } from "../../../ipc-contracts/ipc-channels";
import { CONNECTOR_GUEST_REFUSAL } from "@traycer/protocol/host/browser/connector-guest-policy";
import {
  BROWSER_DIALOG_MESSAGE_MAX_CHARS,
  NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
} from "@traycer/protocol/host/browser/contracts";
import {
  BROWSER_FIELD_READER_OBSERVE,
  BROWSER_FIELD_READER_START,
} from "@traycer/protocol/host/browser/field-reader";
import type { BrowserFieldReaderSample } from "@traycer/protocol/host/browser/field-reader";
import type {
  BrowserCdpCommand,
  BrowserCdpResult,
} from "@traycer/protocol/host/browser/cdp-contracts";
import type { MainConfirmation } from "../../app/confirm-destructive";
import {
  BrowserViewDownloads,
  type BrowserDownloadItem,
} from "../browser-download";
import * as pictures from "../manager/native-picture";
import { BrowserViewManager } from "../browser-view-manager";
import { BrowserDebugSession } from "../debug/browser-debug-session";
import { observeNativeTabClosed } from "../native-tab-close-observer";
import type { BrowserViewNativeDialogEvent } from "../manager/browser-view-native-capture";
import { BrowserSessionsRegistry } from "../../browser-sessions/browser-sessions-owner";
import { createRegistryHarness } from "../../browser-sessions/__tests__/browser-sessions-stream-fixture";
import { MAX_BROWSER_VIEW_POPUPS } from "../manager/browser-view-popups";
import { BROWSER_VIEW_POPUP_GESTURE_WINDOW_MS } from "../manager/browser-view-popup-gesture";
import { pickGuestReset } from "../manager/browser-view-guest-rest";
import type {
  BrowserViewCapturedImage,
  BrowserViewCaptureOptions,
  BrowserViewCropRect,
  BrowserViewDebugger,
  BrowserViewElectronTabCdpDispatch,
  BrowserViewEnsureTab,
  BrowserViewFocusedFrame,
  BrowserViewGuestAttachRequest,
  BrowserViewGuestAttachResult,
  BrowserViewNativeTabTransfer,
  BrowserViewPopupWebContents,
  BrowserViewWebContents,
  BrowserViewWindow,
} from "../browser-view-port";
import type {
  BrowserViewCertificateErrorChange,
  BrowserViewDownloadChange,
  BrowserViewFindChange,
  BrowserViewGuestDrawHoldRequested,
  BrowserViewGuestFrameRehideRequested,
  BrowserViewElectronViewport,
  BrowserViewGuestHeldInputReport,
  BrowserViewGuestHeldKey,
  BrowserViewGuestInputHeld,
  BrowserViewPagePromptChange,
  BrowserViewPasskeyPickerChange,
  BrowserViewNativeTabCapability,
  BrowserViewOpenTileRequest,
  BrowserViewNativeTabStatusChange,
  BrowserViewTileKey,
} from "@traycer-clients/shared/platform/browser-view";
import { BROWSER_VIEW_CERTIFICATE_ERROR_REASON } from "@traycer-clients/shared/platform/browser-view";
import type { PipCaptureIpcPayload } from "../../../ipc-contracts/pip-capture-types";
import type {
  BrowserAnnotationAttachedIpcEvent,
  BrowserAnnotationSessionIpcEvent,
  BrowserAnnotationTheme,
} from "../../../ipc-contracts/browser-annotation-types";
import { ANNOTATION_BINDING_NAME } from "../annotation/browser-annotation-overlay-script";
import {
  partitionForProfile,
  type BrowserSessionCertificateErrorChange,
  type BrowserSessionDownloadChange,
  type BrowserSessionPasskeyRequest,
  type BrowserSessionProfileRequest,
} from "../browser-session";
import {
  FROM_DEBUGGER,
  personKey,
} from "../manager/__tests__/input-event-fixtures";
import { BrowserViewViewport } from "../manager/browser-view-viewport";

// The popup path hands non-http(s) targets to the OS through the app's
// scheme allowlist; mocking the seam keeps the assertion on "we delegated"
// rather than on Electron's `shell`.
const safelyOpenExternalMock = vi.hoisted(() =>
  vi.fn((_url: string) => Promise.resolve(true)),
);
const launchExternalFromGuestMock = vi.hoisted(() =>
  vi.fn((_url: string) => Promise.resolve(true)),
);
const confirmAndLaunchExternalSchemeMock = vi.hoisted(() =>
  vi.fn((_url: string) => Promise.resolve(true)),
);
/**
 * The clear of an isolated partition that is still running, as provisioning
 * sees it.
 *
 * Only `pendingBrowserViewPartitionRelease` is stubbed; `partitionForProfile`
 * and the rest of the module stay real, so the partition NAMES these tests
 * assert on are the production ones. A gate here stands for a
 * `clearStorageData()` that has started and not finished - the state the real
 * module publishes for exactly as long as the jar is being emptied, and which
 * Electron otherwise hides behind a `fromPartition` that happily returns the
 * partition being cleared.
 */
const remoteSessions = vi.hoisted(() => new Set<object>());
/** Per via-home partition, the refused certificate its machine may have signed. */
const signedByMachine = vi.hoisted(() => new Map<object, string>());
vi.mock("../remote-network/remote-networks", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../remote-network/remote-networks")>();
  return {
    ...actual,
    isRemotePartitionSession: (candidate: object): boolean =>
      remoteSessions.has(candidate) ||
      actual.isRemotePartitionSession(candidate),
    mayBeSignedByPartitionsMachine: (
      candidate: object,
      certificatePem: string,
    ): boolean => signedByMachine.get(candidate) === certificatePem,
  };
});
const partitionReleaseGates = vi.hoisted(
  () => new Map<string, Promise<void>>(),
);
const partitionReleaseCheckWaiters = vi.hoisted(
  () => new Map<string, Array<() => void>>(),
);
vi.mock("../browser-session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../browser-session")>();
  return {
    ...actual,
    pendingBrowserViewPartitionRelease: (
      partition: string,
    ): Promise<void> | null => {
      const pending = partitionReleaseGates.get(partition) ?? null;
      if (pending !== null) {
        const waiters = partitionReleaseCheckWaiters.get(partition) ?? [];
        partitionReleaseCheckWaiters.delete(partition);
        for (const resolve of waiters) resolve();
      }
      return pending;
    },
  };
});

function waitForPartitionReleaseCheck(partition: string): Promise<void> {
  return new Promise((resolve) => {
    const waiters = partitionReleaseCheckWaiters.get(partition) ?? [];
    waiters.push(resolve);
    partitionReleaseCheckWaiters.set(partition, waiters);
  });
}
vi.mock("../../app/security", () => ({
  safelyOpenExternal: safelyOpenExternalMock,
  launchExternalFromGuest: launchExternalFromGuestMock,
  confirmAndLaunchExternalScheme: confirmAndLaunchExternalSchemeMock,
  // The real module imports electron (cannot load here), so the whole module
  // is stubbed; these mirror the real scheme sets in `app/security.ts`.
  SAFE_EXTERNAL_SCHEMES: new Set([
    "mailto:",
    "tel:",
    "sms:",
    "facetime:",
    "facetime-audio:",
  ]),
  DANGEROUS_EXTERNAL_SCHEMES: new Set([
    "javascript:",
    "data:",
    "blob:",
    "file:",
    "filesystem:",
    "chrome:",
    "chrome-extension:",
    "devtools:",
    "vbscript:",
    "ws:",
    "wss:",
  ]),
}));

type BrowserViewManagerOptions = ConstructorParameters<
  typeof BrowserViewManager
>[0];

const TEST_ANNOTATION_THEME: BrowserAnnotationTheme = {
  appearance: "dark",
  background: "#111111",
  foreground: "#eeeeee",
  popover: "#222222",
  popoverForeground: "#eeeeee",
  mutedForeground: "#aaaaaa",
  border: "#444444",
  input: "#333333",
  ring: "#888888",
  primary: "#ffffff",
  primaryForeground: "#000000",
  accent: "#555555",
  accentForeground: "#ffffff",
  destructive: "#ff0000",
  warning: "#ffaa00",
  warningForeground: "#000000",
  fontFamily: "Inter",
};

const BASE_TILE_KEY: BrowserViewTileKey = {
  viewTabId: "view-tab-1",
  paneId: "pane-1",
  tileInstanceId: "tile-1",
  pageSessionId: "page-1",
};

const BASE_KEY = {
  ...BASE_TILE_KEY,
  theme: TEST_ANNOTATION_THEME,
};

const HELD_KEY: BrowserViewGuestHeldKey = {
  key: "a",
  code: "KeyA",
  control: false,
  meta: false,
  shift: false,
  alt: false,
  isAutoRepeat: false,
};

const REMOTE_POINTER_PRESS = {
  kind: "cdpDispatchPointerEvent",
  type: "mousePressed",
  x: 1,
  y: 2,
  button: "left",
  buttons: 1,
  modifiers: 0,
  clickCount: 1,
  deltaX: null,
  deltaY: null,
  frameDocument: null,
} as const;

/** Moves no focus, so it goes to a window whose page runs no guard. */
const REMOTE_POINTER_MOVE = {
  ...REMOTE_POINTER_PRESS,
  type: "mouseMoved",
} as const;

/** A dispatch the sending side lets through whatever the page does. */
const noRefusal = (): string | null => null;

type PopupWindowOpenHandler = NonNullable<FakeWebContents["windowOpenHandler"]>;

// Stands in for the popup contents Chromium pre-creates for a scripted
// window.open. WebContents extends EventEmitter, so a bare emitter satisfies
// the structural cast the adoption path only ever passes through, never
// inspects.
function fakeAdoptedContents(): WebContents {
  return new EventEmitter() as WebContents;
}

// Drives a native popup the way Electron does: a fresh gesture on the opener,
// the window-open handler, then the `createWindow` callback that adopts the
// pre-created contents. Returns the popup window the manager tracked.
function openPopupThroughHandler(
  harness: Harness,
  handler: PopupWindowOpenHandler,
  gestureTarget: EventEmitter,
  details: {
    readonly url: string;
    readonly frameName: string;
    readonly features: string;
    readonly disposition: string;
  },
): FakePopupWindow {
  gestureTarget.emit("input-event", {}, { type: "mouseDown" });
  const result = handler(details);
  if (result.action !== "allow") {
    throw new Error(`expected a popup allow, received ${result.action}`);
  }
  result.createWindow({ webContents: fakeAdoptedContents() });
  const created = harness.createdPopupWindows.at(-1);
  if (created === undefined) throw new Error("expected a created popup window");
  return created.window;
}

class FakeDebugger implements BrowserViewDebugger {
  attached = false;
  detached = false;
  deferCommands = false;
  readonly commandResolvers: Array<(value: unknown) => void> = [];
  private deferredMethod: string | null = null;
  private failedMethod: string | null = null;
  private readonly deferredMethodResolvers: Array<(value: unknown) => void> =
    [];
  readonly commands: Array<{
    readonly method: string;
    readonly params: Record<string, unknown>;
    readonly sessionId: string | undefined;
  }> = [];
  private readonly commandWaiters: Array<() => void> = [];
  readonly passwordSelectors = new Set<string>();
  private readonly events = new EventEmitter();

  constructor(
    private readonly lifecycle: string[],
    private readonly requireLoadedTargetForPageCommands: boolean,
  ) {}

  isAttached(): boolean {
    return this.attached;
  }

  attach(_protocolVersion: string): void {
    this.attached = true;
    this.changed();
  }

  detach(): void {
    // Electron's `Debugger::Detach()` emits `detach` ("target closed") for the
    // detaches we ask for too. The fake must, or nothing here can see that the
    // session stops listening BEFORE it detaches itself.
    this.detached = true;
    this.attached = false;
    this.events.emit("detach", {}, "target closed");
    this.changed();
  }

  sendCommand(
    method: string,
    commandParams: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    this.lifecycle.push(method);
    this.commands.push({ method, params: commandParams, sessionId });
    this.changed();
    if (this.failedMethod === method) {
      return Promise.reject(new Error(`${method} failed`));
    }
    if (this.deferCommands || this.deferredMethod === method) {
      return new Promise((resolve) => {
        if (this.deferCommands) this.commandResolvers.push(resolve);
        else this.deferredMethodResolvers.push(resolve);
      });
    }
    if (
      this.requireLoadedTargetForPageCommands &&
      method === "Page.addScriptToEvaluateOnNewDocument" &&
      !this.lifecycle.includes("loadURL")
    ) {
      return Promise.reject(new Error("Page target is not ready"));
    }
    if (method === "Runtime.evaluate") {
      return Promise.resolve(this.evaluateRuntime(commandParams));
    }
    // A remote capture's own session on the guest.
    if (method === "Target.getTargetInfo") {
      return Promise.resolve({ targetInfo: { targetId: "guest" } });
    }
    if (method === "Target.attachToTarget") {
      return Promise.resolve({ sessionId: "capture" });
    }
    if (method === "Page.addScriptToEvaluateOnNewDocument") {
      return Promise.resolve({ identifier: "seed-script-1" });
    }
    if (method === "Page.getFrameTree") {
      return Promise.resolve({
        frameTree: {
          frame: { id: "FRAME-1", url: "https://example.com/" },
        },
      });
    }
    if (method === "Page.createIsolatedWorld") {
      return Promise.resolve({ executionContextId: 77 });
    }
    if (
      method === "Page.enable" ||
      method === "Runtime.enable" ||
      method === "Runtime.addBinding" ||
      method === "Runtime.removeBinding"
    ) {
      return Promise.resolve({});
    }
    return Promise.resolve(null);
  }

  deferMethod(method: string): void {
    this.deferredMethod = method;
  }

  failMethod(method: string): void {
    this.failedMethod = method;
  }

  resolveDeferredMethod(method: string, value: unknown): void {
    if (this.deferredMethod !== method) {
      throw new Error(`no deferred debugger method: ${method}`);
    }
    this.deferredMethod = null;
    for (const resolve of this.deferredMethodResolvers.splice(0))
      resolve(value);
  }

  private evaluateRuntime(commandParams: Record<string, unknown>): {
    readonly result: { readonly value: unknown };
  } {
    const expression =
      typeof commandParams.expression === "string"
        ? commandParams.expression
        : "";
    if (expression.includes("sensitiveAutocomplete")) {
      const selectorSensitive = [...this.passwordSelectors].some((selector) =>
        expression.includes(JSON.stringify(selector)),
      );
      const creditCardAutocompleteSensitive =
        expression.includes('startsWith("cc-")') &&
        expression.includes("cc-number");
      return {
        result: {
          value: {
            focused: true,
            sensitive: selectorSensitive || creditCardAutocompleteSensitive,
          },
        },
      };
    }
    if (
      expression.includes("getBoundingClientRect") &&
      !expression.includes("__traycerAnnotation")
    ) {
      return { result: { value: { x: 10, y: 10 } } };
    }
    if (expression.includes("traycerAnnotationViewport")) {
      return { result: { value: { width: 320, height: 180 } } };
    }
    return { result: { value: true } };
  }

  on(event: string, listener: (...args: unknown[]) => void): void {
    this.events.on(event, listener);
  }

  off(event: string, listener: (...args: unknown[]) => void): void {
    this.events.off(event, listener);
  }

  emitMessage(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): void {
    this.events.emit("message", {}, method, params, sessionId);
  }

  async until(predicate: () => boolean): Promise<void> {
    while (!predicate()) {
      await new Promise<void>((resolve) => this.commandWaiters.push(resolve));
    }
  }

  private changed(): void {
    for (const resolve of this.commandWaiters.splice(0)) resolve();
  }

  emitDetach(reason: string): void {
    this.attached = false;
    this.events.emit("detach", {}, reason);
    this.changed();
  }
}

class FakeWebContents extends EventEmitter implements BrowserViewWebContents {
  /** Each `setIgnoreMenuShortcuts` value, in order. */
  readonly menuShortcutsIgnored: boolean[] = [];
  setIgnoreMenuShortcuts(ignore: boolean): void {
    this.menuShortcutsIgnored.push(ignore);
  }
  readonly lifecycle: string[] = [];
  private readonly lifecycleWaiters: Array<() => void> = [];
  readonly focusedFrame = null;
  private readonly debuggerImpl: FakeDebugger;
  /** Electron's native getter throws once the WebContents is destroyed. */
  get debugger(): FakeDebugger {
    if (this.destroyed) throw new Error("Object has been destroyed");
    return this.debuggerImpl;
  }
  readonly session = {
    cookies: {
      get: () => Promise.resolve([]),
      set: () => Promise.resolve(),
      flushStore: () => Promise.resolve(),
    },
  };
  readonly navigationHistory = {
    canGoBack: () => this.canGoBackValue,
    canGoForward: () => this.canGoForwardValue,
    clear: () => {},
    goBack: () => {
      this.goBackCalls += 1;
      if (this.goBackThrows) throw new Error("goBack failed");
    },
    goForward: () => {
      this.goForwardCalls += 1;
    },
  };
  readonly loadUrls: string[] = [];
  readonly executedJavaScript: string[] = [];
  readonly findInPageCalls: Array<{
    readonly requestId: number;
    readonly text: string;
    readonly options: {
      readonly forward: boolean;
      readonly findNext: boolean;
      readonly matchCase: boolean;
    };
  }> = [];
  closeCalls = 0;
  reloadCalls = 0;
  stopCalls = 0;
  goBackCalls = 0;
  goForwardCalls = 0;
  readonly backgroundThrottlingStates: boolean[] = [];
  canGoBackValue = false;
  canGoForwardValue = false;
  goBackThrows = false;
  throwDeprecatedNavigation = false;
  destroyed = false;
  /**
   * When set, the next `loadURL` call resolves/rejects through this deferred
   * settlement instead of the default immediate resolve - lets a test control
   * exactly when an in-flight `loadURL` settles relative to a later
   * navigation, to prove an OLDER attempt's rejection cannot settle a NEWER
   * one.
   */
  nextLoadURLDeferred: PromiseWithResolvers<void> | null = null;
  zoomFactor = 1;
  title = "";
  emptyCapture = false;
  failCaptures = false;
  deferCaptures = false;
  deferFrameFences = false;
  /** A non-empty image whose encoders answer an empty buffer, as Electron's do on failure. */
  failEncodes = false;
  readonly jpegCaptureQualities: number[] = [];
  pngCaptures = 0;
  readonly crops: BrowserViewCropRect[] = [];
  readonly captureOptions: BrowserViewCaptureOptions[] = [];
  readonly resetCopyOptions: BrowserViewCaptureOptions[] = [];
  operationTimeline: string[] = [];
  private readonly captureResolvers: Array<
    (image: BrowserViewCapturedImage) => void
  > = [];
  private readonly frameFenceResolvers: Array<() => void> = [];
  devToolsWebContentsId: number | null = null;
  openDevToolsCalls: unknown[] = [];
  windowOpenHandler:
    | Parameters<BrowserViewWebContents["setWindowOpenHandler"]>[0]
    | null = null;
  private url = "about:blank";

  constructor(
    readonly id: number,
    requireLoadedTargetForPageCommands: boolean,
  ) {
    super();
    // Electron's own presenter, which every WebContents is born with.
    this.on("-run-dialog", () => undefined);
    this.debuggerImpl = new FakeDebugger(
      this.lifecycle,
      requireLoadedTargetForPageCommands,
    );
  }

  loadURL(url: string): Promise<unknown> {
    this.recordLifecycle("loadURL");
    this.url = url;
    this.loadUrls.push(url);
    if (this.nextLoadURLDeferred !== null) {
      const deferred = this.nextLoadURLDeferred;
      this.nextLoadURLDeferred = null;
      return deferred.promise;
    }
    if (url === "http://127.0.0.1:65535/") {
      return Promise.reject(new Error("ERR_CONNECTION_REFUSED"));
    }
    return Promise.resolve(null);
  }

  executeJavaScript(script: string): Promise<unknown> {
    this.executedJavaScript.push(script);
    return Promise.resolve([]);
  }

  executeJavaScriptInIsolatedWorld(): Promise<unknown> {
    this.lifecycle.push("frameFence");
    if (!this.deferFrameFences) return Promise.resolve(true);
    return new Promise((resolve) => {
      this.frameFenceResolvers.push(() => resolve(true));
    });
  }

  resolveNextFrameFence(): void {
    const resolve = this.frameFenceResolvers.shift();
    if (resolve === undefined) throw new Error("No frame fence is pending");
    resolve();
  }

  resolveNextCapture(): void {
    const resolve = this.captureResolvers.shift();
    if (resolve === undefined) throw new Error("No capture is pending");
    resolve(this.buildCaptureImage());
  }

  capturePage(
    rect: BrowserViewCropRect | undefined,
    options: BrowserViewCaptureOptions,
  ): Promise<BrowserViewCapturedImage> {
    // The copy that puts a guest back to sleep, not a read: it keeps the
    // guest hidden, and comes once its throttling is handed back.
    if (
      rect === undefined &&
      options.stayHidden &&
      this.backgroundThrottlingStates.at(-1) === true
    ) {
      this.recordLifecycle("resetCopy");
      this.operationTimeline.push("resetCopy");
      this.resetCopyOptions.push(options);
      return Promise.resolve(this.buildCaptureImage());
    }
    this.captureOptions.push(options);
    this.recordLifecycle("capturePage");
    this.operationTimeline.push("capturePage");
    if (this.failCaptures) return Promise.reject(new Error("capture failed"));
    if (this.deferCaptures) {
      return new Promise((resolve) => {
        this.captureResolvers.push(resolve);
      });
    }
    if (this.emptyCapture) {
      const emptyBytes = new Uint8Array();
      const empty: BrowserViewCapturedImage = {
        getSize: () => ({ width: 0, height: 0 }),
        toJPEG: (quality) => {
          this.jpegCaptureQualities.push(quality);
          return emptyBytes;
        },
        toDataURL: () => "",
        isEmpty: () => true,
        crop: () => empty,
        toPNG: () => {
          this.pngCaptures += 1;
          return emptyBytes;
        },
      };
      return Promise.resolve(empty);
    }
    return Promise.resolve(this.buildCaptureImage());
  }

  async untilLifecycle(
    predicate: (steps: readonly string[]) => boolean,
  ): Promise<void> {
    while (!predicate(this.lifecycle)) {
      await new Promise<void>((resolve) => this.lifecycleWaiters.push(resolve));
    }
  }

  recordLifecycle(step: string): void {
    this.lifecycle.push(step);
    for (const resolve of this.lifecycleWaiters.splice(0)) resolve();
  }

  private buildCaptureImage(): BrowserViewCapturedImage {
    const bytes: Buffer = this.failEncodes
      ? Buffer.alloc(0)
      : Buffer.from([1, 2, 3]);
    const image: BrowserViewCapturedImage = {
      getSize: () => ({ width: 320, height: 180 }),
      toJPEG: (quality) => {
        this.jpegCaptureQualities.push(quality);
        return bytes;
      },
      toDataURL: () => `data:image/png;base64,${this.id}`,
      isEmpty: () => false,
      crop: (rect) => {
        this.crops.push(rect);
        return {
          ...image,
          getSize: () => ({ width: rect.width, height: rect.height }),
        };
      },
      toPNG: () => {
        this.pngCaptures += 1;
        return bytes;
      },
    };
    return image;
  }

  getURL(): string {
    return this.url;
  }

  getTitle(): string {
    return this.title;
  }

  canGoBack(): boolean {
    if (this.destroyed || this.throwDeprecatedNavigation) {
      throw new Error("deprecated canGoBack should not be used");
    }
    return this.canGoBackValue;
  }

  canGoForward(): boolean {
    if (this.destroyed || this.throwDeprecatedNavigation) {
      throw new Error("deprecated canGoForward should not be used");
    }
    return this.canGoForwardValue;
  }

  goBack(): void {
    this.goBackCalls += 1;
  }

  goForward(): void {
    this.goForwardCalls += 1;
  }

  close(): void {
    this.closeCalls += 1;
    this.destroyed = true;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  reload(): void {
    this.reloadCalls += 1;
    this.recordLifecycle("reload");
  }

  reloadIgnoringCache(): void {
    this.recordLifecycle("reloadIgnoringCache");
  }

  stop(): void {
    this.stopCalls += 1;
  }

  invalidate(): void {}
  sendInputEvent(_mouse: MouseInputEvent): void {}

  findInPage(
    text: string,
    options: {
      readonly forward: boolean;
      readonly findNext: boolean;
      readonly matchCase: boolean;
    },
  ): number {
    const requestId = this.findInPageCalls.length + 1;
    this.findInPageCalls.push({ requestId, text, options });
    return requestId;
  }

  stopFindInPage(_action: "clearSelection"): void {}

  getZoomFactor(): number {
    return this.zoomFactor;
  }

  setZoomFactor(factor: number): void {
    this.zoomFactor = factor;
  }

  setVisualZoomLevelLimits(
    _minimumLevel: number,
    _maximumLevel: number,
  ): Promise<void> {
    return Promise.resolve();
  }

  setBackgroundThrottling(allowed: boolean): void {
    this.backgroundThrottlingStates.push(allowed);
  }

  setDevToolsWebContents(webContents: { readonly id: number }): void {
    this.devToolsWebContentsId = webContents.id;
  }

  openDevTools(options: unknown): void {
    this.openDevToolsCalls.push(options);
  }

  setWindowOpenHandler(
    handler: Parameters<BrowserViewWebContents["setWindowOpenHandler"]>[0],
  ): void {
    this.windowOpenHandler = handler;
  }
}

class FakeHostWebContents extends EventEmitter {
  readonly debugger = new FakeDebugger([], false);
  readonly focusedFrame = null;
  private destroyed = false;
  readonly menuShortcutsIgnored: boolean[] = [];
  readonly sentInputEvents: Array<{
    readonly type: "keyDown";
    readonly keyCode: string;
    readonly modifiers: readonly string[];
  }> = [];

  focus(): void {}

  isDestroyed(): boolean {
    return this.destroyed;
  }

  setVisualZoomLevelLimits(): Promise<void> {
    return Promise.resolve();
  }

  setIgnoreMenuShortcuts(ignore: boolean): void {
    this.menuShortcutsIgnored.push(ignore);
  }

  sendInputEvent(event: {
    readonly type: "keyDown";
    readonly keyCode: string;
    readonly modifiers?: readonly string[];
  }): void {
    this.sentInputEvents.push({
      type: event.type,
      keyCode: event.keyCode,
      modifiers: event.modifiers ?? [],
    });
  }
}

class FakeWindow extends EventEmitter implements BrowserViewWindow {
  readonly webContents = new FakeHostWebContents();
  destroyed = false;

  isFocused(): boolean {
    return true;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }
}

class FakePopupWebContents extends EventEmitter {
  windowOpenHandler:
    | Parameters<BrowserViewPopupWebContents["setWindowOpenHandler"]>[0]
    | null = null;

  constructor(readonly id: number) {
    super();
  }

  once(event: "destroyed", listener: () => void): this {
    return super.once(event, listener);
  }

  setWindowOpenHandler(
    handler: Parameters<BrowserViewPopupWebContents["setWindowOpenHandler"]>[0],
  ): void {
    this.windowOpenHandler = handler;
  }
}

class FakePopupWindow extends EventEmitter {
  readonly webContents: FakePopupWebContents;
  destroyed = false;
  visible = true;
  minimized = false;
  closeCalls = 0;

  constructor(webContentsId: number) {
    super();
    this.webContents = new FakePopupWebContents(webContentsId);
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  isVisible(): boolean {
    return this.visible;
  }

  isMinimized(): boolean {
    return this.minimized;
  }

  close(): void {
    this.closeCalls += 1;
    this.destroyed = true;
  }
}

interface CreatedPopupWindow {
  readonly window: FakePopupWindow;
  readonly adopted: WebContents | undefined;
}

class FakeDownloadItem implements BrowserDownloadItem {
  savePath = "";
  cancelCalls = 0;

  constructor(readonly filename: string) {}

  getURL(): string {
    return `https://opener.example/${this.filename}`;
  }

  getFilename(): string {
    return this.filename;
  }

  getMimeType(): string {
    return "application/octet-stream";
  }

  getTotalBytes(): number {
    return 10;
  }

  getReceivedBytes(): number {
    return 0;
  }

  getSavePath(): string {
    return this.savePath;
  }

  setSavePath(path: string): void {
    this.savePath = path;
  }

  cancel(): void {
    this.cancelCalls += 1;
  }

  on(
    _event: "updated" | "done",
    _listener: (downloadEvent: unknown, state: string) => void,
  ): void {}
}

class FakeDevToolsWindow {
  readonly webContents: { readonly id: number };
  destroyed = false;

  constructor(webContentsId: number) {
    this.webContents = { id: webContentsId };
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  destroy(): void {
    this.destroyed = true;
  }
}

interface GuestAttachMint {
  readonly windowId: string;
  readonly registrationId: string;
  readonly partition: string;
  readonly requestKeys: readonly string[];
}

interface Harness {
  /**
   * Withholds the renderer's acknowledgement of every hold request from now
   * on; the returned function delivers the ones withheld and resumes
   * acknowledging at once.
   */
  withholdDrawHoldAcknowledgements(): () => void;
  /** The page answers every later re-hide as declined (window on screen again). */
  declineRehides(): void;
  waitForDrawHoldRequest(): Promise<void>;
  readonly manager: BrowserViewManager;
  /** Each crashed guest the manager asked its home to place again. */
  readonly replacedGuests: BrowserViewNativeTabCapability[];
  until(predicate: () => boolean): Promise<void>;
  readonly windows: Map<string, FakeWindow>;
  readonly guests: FakeWebContents[];
  readonly attachMints: GuestAttachMint[];
  readonly releasedRendererGuests: string[];
  readonly seededWebContents: BrowserViewWebContents[];
  /** For each seed, whether its page is still the one the person waits for. */
  readonly seedsWanted: (() => boolean)[];
  readonly nativeTabStatuses: BrowserViewNativeTabStatusChange[];
  readonly nativeTabStatusWindowIds: string[];
  readonly focusedTiles: BrowserViewTileKey[];
  readonly interactedTiles: BrowserViewTileKey[];
  readonly interactionWindowIds: string[];
  readonly pagePrompts: Array<
    BrowserViewPagePromptChange & { readonly windowId: string }
  >;
  readonly guestInputHeld: Array<
    BrowserViewGuestInputHeld & { readonly windowId: string }
  >;
  /** The window each native capture asked to keep drawing, in order. */
  readonly heldDrawingWindowIds: string[];
  readonly windowDrawingReleases: string[];
  readonly drawingOperations: string[];
  readonly finds: BrowserViewFindChange[];
  readonly downloads: BrowserViewDownloadChange[];
  /** The window each entry of `downloads` was sent to, in order. */
  readonly downloadWindowIds: string[];
  readonly certificateErrors: BrowserViewCertificateErrorChange[];
  readonly openTileRequests: BrowserViewOpenTileRequest[];
  readonly annotationEvents: BrowserAnnotationSessionIpcEvent[];
  readonly annotationAttached: BrowserAnnotationAttachedIpcEvent[];
  readonly rendererResetWindowIds: string[];
  readonly primaryProfileObservedUrls: string[];
  readonly releasedIsolatedSessions: BrowserSessionProfileRequest[];
  readonly registeredPopupWebContents: BrowserViewPopupWebContents[];
  readonly createdPopupWindows: CreatedPopupWindow[];
  emitDownload(change: BrowserSessionDownloadChange): void;
  emitCertificateError(change: BrowserSessionCertificateErrorChange): void;
  readonly passkeyPickers: BrowserViewPasskeyPickerChange[];
  /** Whether a listener took the request, as the session policy asks. */
  emitPasskeyRequest(request: BrowserSessionPasskeyRequest): boolean;
  emitWindowChange(): void;
  /** Shows or hides a host window and fires the shown-change listeners. */
  setWindowShown(windowId: string, shown: boolean): void;
  /** Hold `onAttached` until the test resolves the latch. */
  holdNextGuestAttach(): PromiseWithResolvers<void>;
  /** Hold `seedStorageState` until the test resolves the latch. */
  holdNextGuestSeed(): PromiseWithResolvers<void>;
  /** Throw from `attachRendererGuest` before minting a guest. */
  throwNextGuestAttach(error: Error): void;
  /** Reject `ready` without invoking `onAttached`. */
  rejectNextGuestReady(error: Error): void;
  /** Reject the in-flight mint `ready` while `onAttached` may still be pending. */
  rejectPendingGuestReady(error: Error): void;
}

type HarnessOptions = {
  readonly focusGuardWindow?: boolean;
  readonly onRendererReset?: (windowId: string) => void;
  readonly hostPlatform?: "darwin" | "other";
  readonly requireLoadedTargetForPageCommands?: boolean;
  /** Whether the run has a DevTools port or pipe open, from its start. */
  readonly remoteDebuggingOn?: boolean;
  /** This desktop's local host id; tabs default to owner "host-1" (co-located). */
  readonly localHostId?: string | null;
  /** The app window's own zoom, which its tabs get too. */
  readonly windowZoom?: number;
  readonly resolvePartition?: (
    input: BrowserViewEnsureTab,
  ) => string | Promise<string>;
  readonly onPartitionLastTabClosed?: (partition: string) => Promise<void>;
  readonly isCurrentPrimaryPartition?: (partition: string) => boolean;
  /** Whether a removal of the seed's site came after the seed. */
  readonly seedIsStale?: (input: BrowserViewEnsureTab) => boolean;
  /** Subscribes to every removal of a site this desktop makes. */
  readonly subscribeSiteRemovals?: (listener: () => void) => () => void;
};

/**
 * `send` is channel-keyed and payload-agnostic by design, so the harness
 * re-narrows once per channel to keep assertions concretely typed.
 */
function asPayload<T>(payload: unknown): T {
  return payload as T;
}

function record<T>(sink: T[], payload: unknown): void {
  sink.push(asPayload<T>(payload));
}

function createHarness(): Harness {
  return createHarnessWithOptions(undefined);
}

/**
 * Every manager this file creates, so cleanup does not depend on any single
 * test reaching its own last line.
 *
 * A live PiP capture re-arms a real 200ms timer forever
 * (`BrowserPipCapture.captureFrame`); one left running outlives its test,
 * and once a LATER test installs fake timers the chain migrates into the
 * fake queue and spins `runAllTimersAsync` into vitest's 10000-timer abort.
 * An assertion failure between `startPipCapture` and an in-test stop would
 * resurrect exactly that leak - one failed test manufacturing a second,
 * flaky one - so the stop lives in an `afterEach` that covers every
 * PiP-starting path, current and future. `pip.stop()` is idempotent, so
 * stopping managers that never captured is a no-op.
 */
const createdManagers: BrowserViewManager[] = [];

afterEach(() => {
  for (const manager of createdManagers) manager.pip.stop();
  createdManagers.length = 0;
  partitionReleaseGates.clear();
});

function createHarnessWithOptions(
  harnessOptions: HarnessOptions | undefined,
): Harness {
  const windows = new Map<string, FakeWindow>([
    ["window-1", new FakeWindow()],
    ["window-2", new FakeWindow()],
  ]);
  const guests: FakeWebContents[] = [];
  const attachMints: GuestAttachMint[] = [];
  const releasedRendererGuests: string[] = [];
  const seededWebContents: BrowserViewWebContents[] = [];
  const seedsWanted: (() => boolean)[] = [];
  const nativeTabStatuses: BrowserViewNativeTabStatusChange[] = [];
  const nativeTabStatusWindowIds: string[] = [];
  const focusedTiles: BrowserViewTileKey[] = [];
  const interactedTiles: BrowserViewTileKey[] = [];
  const interactionWindowIds: string[] = [];
  const guestInputHeld: Harness["guestInputHeld"] = [];
  const remoteDebuggingOn = harnessOptions?.remoteDebuggingOn ?? false;
  const pagePrompts: Harness["pagePrompts"] = [];
  const heldDrawingWindowIds: string[] = [];
  const windowDrawingReleases: string[] = [];
  const drawingOperations: string[] = [];
  const finds: BrowserViewFindChange[] = [];
  const downloads: BrowserViewDownloadChange[] = [];
  const downloadWindowIds: string[] = [];
  const certificateErrors: BrowserViewCertificateErrorChange[] = [];
  const openTileRequests: BrowserViewOpenTileRequest[] = [];
  const annotationEvents: BrowserAnnotationSessionIpcEvent[] = [];
  const annotationAttached: BrowserAnnotationAttachedIpcEvent[] = [];
  const rendererResetWindowIds: string[] = [];
  const primaryProfileObservedUrls: string[] = [];
  const releasedIsolatedSessions: BrowserSessionProfileRequest[] = [];
  const registeredPopupWebContents: BrowserViewPopupWebContents[] = [];
  const createdPopupWindows: CreatedPopupWindow[] = [];
  const stateWaiters: Array<() => void> = [];
  const changed = (): void => {
    for (const resolve of stateWaiters.splice(0)) resolve();
  };
  const until = async (predicate: () => boolean): Promise<void> => {
    while (!predicate()) {
      await new Promise<void>((resolve) => stateWaiters.push(resolve));
    }
  };
  let manager: BrowserViewManager | null = null;
  const drawHoldRequestObserved = Promise.withResolvers<void>();
  let withheldAcknowledgements: Array<() => void> | null = null;
  let rehideAnswer = true;
  const windowListeners = new Set<() => void>();
  const hiddenWindowIds = new Set<string>();
  const windowShownListeners = new Set<() => void>();
  const downloadListeners = new Set<
    (change: BrowserSessionDownloadChange) => void
  >();
  const certificateListeners = new Set<
    (change: BrowserSessionCertificateErrorChange) => void
  >();
  const passkeyListeners = new Set<
    (request: BrowserSessionPasskeyRequest) => boolean
  >();
  const passkeyPickers: BrowserViewPasskeyPickerChange[] = [];
  let nextWebContentsId = 1;
  const guestByRegistrationId = new Map<string, FakeWebContents>();
  let pendingAttachHold: Promise<void> | null = null;
  let pendingSeedHold: Promise<void> | null = null;
  let pendingAttachThrow: Error | null = null;
  let pendingReadyReject: Error | null = null;
  let currentReadySettlement: PromiseWithResolvers<void> | null = null;
  const attachRendererGuest = (
    windowId: string,
    request: BrowserViewGuestAttachRequest,
  ): BrowserViewGuestAttachResult => {
    if (pendingAttachThrow !== null) {
      const error = pendingAttachThrow;
      pendingAttachThrow = null;
      throw error;
    }
    const registrationId = randomUUID();
    attachMints.push({
      windowId,
      registrationId,
      partition: request.partition,
      requestKeys: Object.keys(request).sort(),
    });
    changed();
    if (pendingReadyReject !== null) {
      const error = pendingReadyReject;
      pendingReadyReject = null;
      const ready = Promise.reject(error);
      void ready.catch(() => undefined);
      return { registrationId, ready };
    }
    const guest = new FakeWebContents(
      nextWebContentsId,
      harnessOptions?.requireLoadedTargetForPageCommands ?? false,
    );
    guest.operationTimeline = drawingOperations;
    nextWebContentsId += 1;
    guests.push(guest);
    guestByRegistrationId.set(registrationId, guest);
    const readySettlement = Promise.withResolvers<void>();
    currentReadySettlement = readySettlement;
    void readySettlement.promise.catch(() => undefined);
    // Production `onAttached` reads `mount.registrationId` after mint
    // returns. A synchronous callback would throw on the TDZ.
    // `ready` is an independent settlement: TTL/drop can reject it while
    // `onAttached` is still pending (`attached.then()` cannot).
    queueMicrotask(() => {
      void (async () => {
        const hold = pendingAttachHold;
        pendingAttachHold = null;
        if (hold !== null) await hold;
        await request.onAttached(guest);
      })().then(
        () => {
          readySettlement.resolve();
        },
        (error: unknown) => {
          readySettlement.reject(error);
        },
      );
    });
    return { registrationId, ready: readySettlement.promise };
  };
  const releaseRendererGuest = (
    registrationId: string,
    _windowId: string,
  ): void => {
    releasedRendererGuests.push(registrationId);
    changed();
    const guest = guestByRegistrationId.get(registrationId);
    if (guest !== undefined && !guest.isDestroyed()) {
      guest.close();
    }
  };
  const replacedGuests: BrowserViewNativeTabCapability[] = [];
  const options: BrowserViewManagerOptions = {
    attachRendererGuest,
    releaseRendererGuest,
    getWindow: (windowId) => windows.get(windowId) ?? null,
    getFocusWindow: (windowId) =>
      harnessOptions?.focusGuardWindow ? (windows.get(windowId) ?? null) : null,
    isRemoteDebuggingOn: () => remoteDebuggingOn,
    isWindowShown: (windowId) => !hiddenWindowIds.has(windowId),
    isScreenLocked: () => false,
    isWindowHeldDrawing: () => false,
    guestReset: (windowId) =>
      pickGuestReset("linux", !hiddenWindowIds.has(windowId)),
    holdWindowDrawing: (windowId) => {
      heldDrawingWindowIds.push(windowId);
      drawingOperations.push(`windowDrawingHeld:${windowId}`);
      return {
        release: () => {
          windowDrawingReleases.push(windowId);
          drawingOperations.push(`windowDrawingReleased:${windowId}`);
        },
      };
    },
    nativeCaptureDrawSignal: {
      current: () => "drawing",
      subscribe: () => () => undefined,
    },
    presentNativeDialog: () => Promise.resolve(false),
    displayScaleFactor: () => 1,
    windowZoom: () => harnessOptions?.windowZoom ?? 1,
    isWindowFocused: () => true,
    pointerScreenPoint: () => ({ x: 0, y: 0 }),
    windowScreenPoint: (_windowId, point) => point,
    onWindowShownChange: (listener) => {
      windowShownListeners.add(listener);
      return () => {
        windowShownListeners.delete(listener);
      };
    },
    localHostId: () =>
      harnessOptions?.localHostId === undefined
        ? "host-1"
        : harnessOptions.localHostId,
    onWindowChange: (listener) => {
      windowListeners.add(listener);
      return () => {
        windowListeners.delete(listener);
      };
    },
    notifyHostWindowRendererReset: (windowId) => {
      rendererResetWindowIds.push(windowId);
      harnessOptions?.onRendererReset?.(windowId);
    },
    createPopupWindowOptions: () => ({ width: 900 }),
    createPopupWindow: (input) => {
      const window = new FakePopupWindow(nextWebContentsId);
      nextWebContentsId += 1;
      createdPopupWindows.push({
        window,
        adopted: input.createWindowOptions.webContents,
      });
      return window;
    },
    createDevToolsWindow: () => {
      const window = new FakeDevToolsWindow(nextWebContentsId);
      nextWebContentsId += 1;
      return window;
    },
    registerPopupWebContents: (webContents) => {
      registeredPopupWebContents.push(webContents);
    },
    onDownloadChange: (listener) => {
      downloadListeners.add(listener);
      return () => {
        downloadListeners.delete(listener);
      };
    },
    onCertificateError: (listener) => {
      certificateListeners.add(listener);
      return () => {
        certificateListeners.delete(listener);
      };
    },
    onPasskeyRequest: (listener) => {
      passkeyListeners.add(listener);
      return () => {
        passkeyListeners.delete(listener);
      };
    },
    send: (windowId, channel, payload) => {
      switch (channel) {
        case RunnerHostEvent.browserViewNativeTabStatusChange:
          nativeTabStatusWindowIds.push(windowId);
          record(nativeTabStatuses, payload);
          return true;
        case RunnerHostEvent.browserViewFindChange:
          record(finds, payload);
          return true;
        case RunnerHostEvent.browserViewDownloadChange:
          downloadWindowIds.push(windowId);
          record(downloads, payload);
          return true;
        case RunnerHostEvent.browserViewCertificateError:
          record(certificateErrors, payload);
          return true;
        case RunnerHostEvent.browserViewOpenTileRequest:
          record(openTileRequests, payload);
          return true;
        case RunnerHostEvent.browserViewTileFocused:
          record(focusedTiles, payload);
          return true;
        case RunnerHostEvent.browserViewTileInteracted:
          interactionWindowIds.push(windowId);
          record(interactedTiles, payload);
          return true;
        case RunnerHostEvent.browserViewAnnotationEvent:
          record(annotationEvents, payload);
          return true;
        case RunnerHostEvent.browserViewAnnotationAttached:
          record(annotationAttached, payload);
          return true;
        case RunnerHostEvent.browserViewGuestDrawHoldRequested: {
          drawHoldRequestObserved.resolve();
          const hold = asPayload<BrowserViewGuestDrawHoldRequested>(payload);
          // The renderer draws the guest and acknowledges.
          for (const guest of guests)
            guest.recordLifecycle("drawHoldRequested");
          const acknowledge = (): void => {
            manager?.drawHolds.reportApplied(windowId, {
              ...hold,
              applied: true,
            });
          };
          if (withheldAcknowledgements !== null) {
            withheldAcknowledgements.push(acknowledge);
          } else {
            queueMicrotask(acknowledge);
          }
          return true;
        }
        case RunnerHostEvent.browserViewPagePromptChange:
          pagePrompts.push({
            windowId,
            ...asPayload<BrowserViewPagePromptChange>(payload),
          });
          return true;
        case RunnerHostEvent.browserViewPasskeyPickerChange:
          passkeyPickers.push(
            asPayload<BrowserViewPasskeyPickerChange>(payload),
          );
          return true;
        case RunnerHostEvent.browserViewGuestInputHeld:
          guestInputHeld.push({
            windowId,
            ...asPayload<BrowserViewGuestInputHeld>(payload),
          });
          return true;
        case RunnerHostEvent.browserViewAgentFocusSignal:
          return true;
        case RunnerHostEvent.browserViewGuestDrawHoldReleased:
          for (const guest of guests) guest.recordLifecycle("drawHoldReleased");
          return true;
        case RunnerHostEvent.browserViewGuestFrameRehideRequested: {
          const request =
            asPayload<BrowserViewGuestFrameRehideRequested>(payload);
          for (const guest of guests) {
            guest.lifecycle.push("frameRehideRequested");
          }
          queueMicrotask(() => {
            manager?.drawHolds.reportRehide(windowId, {
              ...request,
              rehidden: rehideAnswer,
            });
          });
          return true;
        }
        case RunnerHostEvent.browserViewGuestViewportRequested: {
          if (
            typeof payload !== "object" ||
            payload === null ||
            !("requestId" in payload) ||
            typeof payload.requestId !== "string" ||
            !("registrationId" in payload) ||
            typeof payload.registrationId !== "string" ||
            !("revision" in payload) ||
            typeof payload.revision !== "number"
          )
            return false;
          const { requestId, registrationId, revision } = payload;
          queueMicrotask(() => {
            manager?.viewport.reportPresentation(windowId, {
              requestId,
              registrationId,
              revision,
              applied: true,
              squeeze: 1,
              corner: { x: 0, y: 0 },
            });
          });
          return true;
        }
        default:
          throw new Error(`unexpected browser-view channel: ${channel}`);
      }
    },
    resolvePartition: (input) =>
      harnessOptions?.resolvePartition !== undefined
        ? harnessOptions.resolvePartition(input)
        : partitionForProfile(input.profile, input.sessionId),
    // The real one validates and narrows; this harness is about the manager,
    // so it returns the seed's storage unnarrowed - the narrowing has its own
    // suite. Like the real one, it returns storage alone: the seed's gates
    // are not storage, and the seed script's strict parse rejects them.
    seedStorageState: async (input, webContents, isWanted) => {
      seededWebContents.push(webContents);
      seedsWanted.push(isWanted);
      changed();
      const hold = pendingSeedHold;
      pendingSeedHold = null;
      if (hold !== null) await hold;
      const seed = input.seedStorageState;
      return seed === null
        ? null
        : { cookies: seed.cookies, origins: seed.origins };
    },
    observePrimaryProfileOrigin: (url, _webContents, profile) => {
      if (profile !== "primary") return;
      primaryProfileObservedUrls.push(url);
    },
    releaseSessionStorage: (request) => {
      releasedIsolatedSessions.push({
        profile: request.profile,
        sessionId: request.sessionId,
      });
      changed();
    },
    onPartitionLastTabClosed:
      harnessOptions?.onPartitionLastTabClosed ?? (async () => undefined),
    isCurrentPrimaryPartition:
      harnessOptions?.isCurrentPrimaryPartition ?? (() => true),
    seedIsStale: (input) => harnessOptions?.seedIsStale?.(input) ?? false,
    subscribeSiteRemovals:
      harnessOptions?.subscribeSiteRemovals ?? (() => () => undefined),
    hostPlatform: harnessOptions?.hostPlatform ?? "darwin",
    onCrashedGuestReplaced: (capability) => {
      replacedGuests.push(capability);
    },
  };
  manager = new BrowserViewManager(options);
  createdManagers.push(manager);
  return {
    replacedGuests,
    manager,
    until,
    windows,
    guests,
    attachMints,
    releasedRendererGuests,
    seededWebContents,
    seedsWanted,
    nativeTabStatuses,
    nativeTabStatusWindowIds,
    focusedTiles,
    interactedTiles,
    interactionWindowIds,
    guestInputHeld,
    pagePrompts,
    heldDrawingWindowIds,
    windowDrawingReleases,
    drawingOperations,
    finds,
    downloads,
    downloadWindowIds,
    certificateErrors,
    openTileRequests,
    annotationEvents,
    annotationAttached,
    rendererResetWindowIds,
    primaryProfileObservedUrls,
    releasedIsolatedSessions,
    registeredPopupWebContents,
    createdPopupWindows,
    passkeyPickers,
    emitPasskeyRequest: (request) =>
      [...passkeyListeners].some((listener) => listener(request)),
    emitDownload: (change) => {
      for (const listener of downloadListeners) listener(change);
    },
    emitCertificateError: (change) => {
      for (const listener of certificateListeners) listener(change);
    },
    emitWindowChange: () => {
      for (const listener of windowListeners) listener();
    },
    setWindowShown: (windowId, shown) => {
      if (shown) hiddenWindowIds.delete(windowId);
      else hiddenWindowIds.add(windowId);
      for (const listener of windowShownListeners) listener();
    },
    declineRehides: () => {
      rehideAnswer = false;
    },
    withholdDrawHoldAcknowledgements: () => {
      const withheld: Array<() => void> = [];
      withheldAcknowledgements = withheld;
      return () => {
        withheldAcknowledgements = null;
        for (const acknowledge of withheld) acknowledge();
      };
    },
    waitForDrawHoldRequest: () => drawHoldRequestObserved.promise,
    holdNextGuestAttach: () => {
      const latch = Promise.withResolvers<void>();
      pendingAttachHold = latch.promise;
      return latch;
    },
    holdNextGuestSeed: () => {
      const latch = Promise.withResolvers<void>();
      pendingSeedHold = latch.promise;
      return latch;
    },
    throwNextGuestAttach: (error) => {
      pendingAttachThrow = error;
    },
    rejectNextGuestReady: (error) => {
      pendingReadyReject = error;
    },
    rejectPendingGuestReady: (error) => {
      if (currentReadySettlement === null) {
        throw new Error("no in-flight guest ready settlement");
      }
      currentReadySettlement.reject(error);
    },
  };
}

function hostWebContents(
  harness: Harness,
  windowId: string,
): FakeHostWebContents {
  const webContents = harness.windows.get(windowId)?.webContents;
  if (webContents === undefined) {
    throw new Error(`expected host window ${windowId}`);
  }
  return webContents;
}

function hostResetListenerCount(harness: Harness, windowId: string): number {
  const webContents = hostWebContents(harness, windowId);
  return (
    webContents.listenerCount("did-start-navigation") +
    webContents.listenerCount("render-process-gone")
  );
}

function emitHostWindowNavigation(harness: Harness, windowId: string): void {
  hostWebContents(harness, windowId).emit(
    "did-start-navigation",
    {},
    "http://localhost:31873/",
    false,
    true,
    1,
    1,
  );
}

interface AttachedNativeTab {
  readonly bindingId: string;
  readonly capability: BrowserViewNativeTabCapability;
  readonly view: FakeWebContents;
}

async function attachNativeTab(
  harness: Harness,
  windowId: string,
  key: BrowserViewTileKey,
  requestedUrl: string,
): Promise<AttachedNativeTab> {
  const capability = await harness.manager.ensureTab(windowId, {
    hostId: "host-1",
    sessionId: "session-1",
    tabId: key.pageSessionId,
    requestedUrl,
    profile: "primary",
    remoteRoute: false,
    seedStorageState: null,
    connectionId: null,
  });
  await harness.manager.acceptTab(capability);
  const bindingId = `binding-${key.tileInstanceId}`;
  if (
    !harness.manager.attachSurface(windowId, {
      ...capability,
      bindingId,
      surface: key,
    })
  ) {
    throw new Error("expected native surface attachment");
  }
  const view = harness.guests.at(-1);
  if (view === undefined) throw new Error("expected renderer guest");
  view.emit("did-navigate", {}, requestedUrl, 200, "OK");
  return { bindingId, capability, view };
}

/** The guest's reads and the draw-hold traffic around them, in order. */
function drawHoldSteps(view: FakeWebContents): string[] {
  return view.lifecycle.filter(
    (step) =>
      step === "drawHoldRequested" ||
      step === "drawHoldReleased" ||
      step === "capturePage" ||
      step === "Page.captureScreenshot" ||
      step === "Input.dispatchMouseEvent",
  );
}

describe("BrowserViewManager passkey requests", () => {
  it("takes a request only for a guest a tile is showing", async () => {
    const harness = createHarness();
    const { bindingId, capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const choose = vi.fn<(credentialId: string | undefined) => void>();
    const request = {
      webContentsId: view.id,
      relyingPartyId: "example.com",
      accounts: [{ credentialId: "cred-a", name: null, displayName: null }],
      choose,
    };

    expect(harness.emitPasskeyRequest(request)).toBe(true);
    expect(harness.passkeyPickers).toMatchObject([
      { kind: "opened", registrationId: capability.registrationId },
    ]);

    harness.passkeyPickers.length = 0;
    harness.manager.detachSurface("window-1", { ...capability, bindingId });

    expect(harness.emitPasskeyRequest(request)).toBe(false);
    expect(harness.passkeyPickers).toEqual([]);
    expect(choose).not.toHaveBeenCalled();
  });
});

describe("BrowserViewManager primary profile observation", () => {
  it("observes each committed main-frame URL, and nothing a mere load emits", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://first.example/",
    );

    // `did-navigate` is the event the entry factory actually registers for a
    // committed main-frame navigation - the only path into the observation
    // plane.
    view.emit("did-navigate", {}, "https://second.example/", 200, "OK");
    // A load finishing is not a commit and adds nothing.
    view.emit("did-finish-load");

    expect(harness.primaryProfileObservedUrls).toEqual([
      "https://first.example/",
      "https://second.example/",
    ]);
  });
});

describe("BrowserViewManager isolated sessions", () => {
  const ISOLATED_SESSION = "session-private";

  function ensureIsolated(
    harness: Harness,
    tabId: string,
  ): Promise<BrowserViewNativeTabCapability> {
    return harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: ISOLATED_SESSION,
      tabId,
      requestedUrl: `https://example.com/${tabId}`,
      profile: "isolated",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
  }

  it("opens isolated guests on their own jar and releases it with the last tab", async () => {
    const harness = createHarness();
    const first = await ensureIsolated(harness, "tab-1");
    const second = await ensureIsolated(harness, "tab-2");
    await harness.manager.acceptTab(first);
    await harness.manager.acceptTab(second);

    // Both tabs of one isolated session share the one per-session partition.
    expect(harness.attachMints.map((mint) => mint.partition)).toEqual([
      `traycer-isolated-${ISOLATED_SESSION}`,
      `traycer-isolated-${ISOLATED_SESSION}`,
    ]);

    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    // A real committed navigation, through the event the factory registers -
    // so what this pins is the profile filter, not a listener that was never
    // there.
    view.emit("did-navigate", {}, "https://private.example/", 200, "OK");
    // The private jar is invisible to the primary-profile capture plane.
    expect(harness.primaryProfileObservedUrls).toEqual([]);

    await harness.manager.releaseTab(first);
    expect(harness.releasedIsolatedSessions).toEqual([]);

    await harness.manager.releaseTab(second);
    expect(harness.releasedIsolatedSessions).toEqual([
      { profile: "isolated", sessionId: ISOLATED_SESSION },
    ]);
  });

  it("keeps a primary session's shared jar when its last tab closes", async () => {
    const harness = createHarness();
    const capability = await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-shared",
      tabId: "tab-1",
      requestedUrl: "https://example.com/shared",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(capability);

    await harness.manager.releaseTab(capability);

    expect(harness.releasedIsolatedSessions).toEqual([]);
  });
});

const STALE_TYPING_DOCUMENT = {
  captureGeneration: 1,
  navigationGeneration: 2,
  viewGeneration: null,
};

/** A native tab whose confirm dialog a remote device has taken over. */
async function openRemoteOwnedDialog(harness: Harness) {
  const { capability, view } = await attachNativeTab(
    harness,
    "window-1",
    BASE_KEY,
    "https://example.com/",
  );
  const takeovers: unknown[] = [];
  const dialogs: BrowserViewNativeDialogEvent[] = [];
  harness.manager.onNativeTabTakeover((takeover) => takeovers.push(takeover));
  harness.manager.onNativeTabDialog((event) => dialogs.push(event));
  const source = harness.manager.createNativeCaptureSource(capability);
  if (source === null) throw new Error("expected native capture source");
  source.start(
    { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
    {
      frame: () => undefined,
      drawState: () => undefined,
      failed: () => undefined,
    },
  );
  view.emit(
    "-run-dialog",
    { dialogType: "confirm", messageText: "Continue?" },
    () => undefined,
  );
  const opened = dialogs[0];
  if (opened?.kind !== "opened") throw new Error("expected a dialog");
  harness.manager.setNativeTabDialogOwner(
    capability,
    opened.dialog.dialogId,
    "remote",
  );
  return { capability, view, takeovers, opened, source };
}

describe("BrowserViewManager native tab lifecycle", () => {
  it("reports private popup returns locally and paces the active capture notice", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/",
    );
    const handler = view.windowOpenHandler;
    if (handler === null) throw new Error("expected a popup handler");
    const execute = vi.fn(() => new Promise<unknown>(() => undefined));
    Object.assign(view, { executeJavaScriptInIsolatedWorld: execute });
    const denied = {
      url: "https://authn.traycer.ai/api/connector-returns/launch?state=synthetic-value",
      frameName: "_blank",
      features: "",
      disposition: "foreground-tab",
    };

    expect(handler(denied)).toEqual({ action: "deny" });
    expect(execute).not.toHaveBeenCalled();
    expect(harness.nativeTabStatuses.at(-1)?.reason).toBe(
      "Return to the app and try again.",
    );

    const source = harness.manager.createNativeCaptureSource(capability);
    if (source === null) throw new Error("expected native capture source");
    source.start(
      { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
      {
        frame: () => undefined,
        drawState: () => undefined,
        failed: () => undefined,
      },
    );
    let now = 1_000;
    const restoreMonotonic = vi
      .spyOn(performance, "now")
      .mockImplementation(() => now);
    let managerDisposed = false;
    try {
      handler(denied);
      now = 4_999;
      handler(denied);
      expect(execute).toHaveBeenCalledTimes(1);
      now = 5_000;
      handler(denied);
      expect(execute).toHaveBeenCalledTimes(2);
      expect(execute).toHaveBeenNthCalledWith(
        1,
        1_012,
        [
          {
            code: expect.stringContaining(
              'message.setAttribute("role","status")',
            ),
          },
        ],
        false,
      );
      expect(JSON.stringify(execute.mock.calls)).not.toContain(
        "synthetic-value",
      );

      view.emit(
        "-run-dialog",
        { dialogType: "alert", messageText: "Synthetic dialog" },
        () => undefined,
      );
      now = 9_000;
      handler(denied);
      expect(execute).toHaveBeenCalledTimes(2);

      source.stop();
      harness.manager.dispose();
      managerDisposed = true;
      handler(denied);
      expect(execute).toHaveBeenCalledTimes(2);
    } finally {
      source.stop();
      if (!managerDisposed) harness.manager.dispose();
      restoreMonotonic.mockRestore();
    }
  });

  describe("private connector URLs on the native tab", () => {
    const callbackUrl =
      "https://authn.dev.traycer.ai/api/connector-returns/callback/jira?code=synthetic-test#synthetic-fragment";
    const callbackRoute =
      "https://authn.dev.traycer.ai/api/connector-returns/callback/jira";
    const launchUrl =
      "https://authn.dev.traycer.ai/api/connector-returns/launch?state=synthetic-test";

    function dispatchFor(
      harness: Harness,
      capability: { readonly registrationId: string },
      command: BrowserCdpCommand,
    ): Promise<BrowserCdpResult> {
      return harness.manager.dispatchElectronTabCdp({
        refusal: noRefusal,
        hostId: "host-1",
        sessionId: "session-1",
        tabId: BASE_TILE_KEY.pageSessionId,
        registrationId: capability.registrationId,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command,
      });
    }

    it("publishes a private page to the renderer and the host stream as its route, with no title", async () => {
      const harness = createHarness();
      const hostStream: BrowserViewNativeTabStatusChange[] = [];
      harness.manager.onNativeTabStatusChange((change) => {
        hostStream.push(change);
      });
      const { view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_TILE_KEY,
        "https://example.com/",
      );

      // Chromium titles an untitled document with its URL.
      view.title = callbackUrl;
      view.emit("did-navigate", {}, callbackUrl, 200, "OK");
      view.emit("page-title-updated", {}, callbackUrl);

      for (const status of [
        harness.nativeTabStatuses.at(-1),
        hostStream.at(-1),
      ]) {
        expect(status).toMatchObject({ url: callbackRoute, title: null });
      }
      expect(
        JSON.stringify([harness.nativeTabStatuses, hostStream]),
      ).not.toContain("synthetic-test");

      view.title = "Ordinary page";
      view.emit("did-navigate", {}, "https://example.com/next", 200, "OK");
      view.emit("page-title-updated", {}, "Ordinary page");
      expect(hostStream.at(-1)).toMatchObject({
        url: "https://example.com/next",
        title: "Ordinary page",
      });
    });

    it("tells the tile about a refused connector link without reporting a tab state change to the host", async () => {
      const harness = createHarness();
      const hostStream: BrowserViewNativeTabStatusChange[] = [];
      harness.manager.onNativeTabStatusChange((change) => {
        hostStream.push(change);
      });
      const { view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_TILE_KEY,
        "https://example.com/",
      );
      const handler = view.windowOpenHandler;
      if (handler === null) throw new Error("expected a popup handler");
      const hostStatusesBefore = hostStream.length;
      const rendererStatusesBefore = harness.nativeTabStatuses.length;

      expect(
        handler({
          url: launchUrl,
          frameName: "_blank",
          features: "",
          disposition: "foreground-tab",
        }),
      ).toEqual({ action: "deny" });

      expect(harness.nativeTabStatuses).toHaveLength(
        rendererStatusesBefore + 1,
      );
      expect(harness.nativeTabStatuses.at(-1)?.reason).toBe(
        CONNECTOR_GUEST_REFUSAL,
      );
      expect(hostStream).toHaveLength(hostStatusesBefore);
    });

    it("refuses an agent navigation to a connector launcher before the page is asked to load it", async () => {
      const harness = createHarness();
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_TILE_KEY,
        "https://example.com/",
      );
      const navigations = (): number =>
        view.lifecycle.filter(
          (step) => step === "loadURL" || step === "Page.navigate",
        ).length;
      const before = navigations();

      const result = await dispatchFor(harness, capability, {
        kind: "cdpNavigate",
        url: launchUrl,
      });

      expect(result).toEqual({
        kind: "cdpNavigate",
        ok: false,
        error: {
          kind: "cdp_error",
          message: CONNECTOR_GUEST_REFUSAL,
          code: null,
        },
      });
      expect(navigations()).toBe(before);
    });

    it("returns a frame tree whose private URL is reduced to its route", async () => {
      const harness = createHarness();
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_TILE_KEY,
        "https://example.com/",
      );
      const sendCommand = view.debugger.sendCommand.bind(view.debugger);
      vi.spyOn(view.debugger, "sendCommand").mockImplementation(
        (method, commandParams, sessionId) =>
          method === "Page.getFrameTree"
            ? Promise.resolve({
                frameTree: { frame: { id: "FRAME-1", url: callbackUrl } },
              })
            : sendCommand(method, commandParams, sessionId),
      );

      const result = await dispatchFor(harness, capability, {
        kind: "cdpGetFrameTree",
      });

      expect(result).toMatchObject({
        ok: true,
        frames: [{ frameId: "FRAME-1", url: callbackRoute }],
      });
      expect(JSON.stringify(result)).not.toContain("synthetic-test");
    });
  });

  describe("a person's press on the guest as an interaction", () => {
    function emitMouse(
      view: FakeWebContents,
      type: "mouseDown" | "mouseUp",
      button: "left" | "right",
    ): void {
      view.emit(
        "before-mouse-event",
        { preventDefault: () => undefined },
        { type, button, x: 1, y: 2 },
      );
    }

    function emitTouch(
      view: FakeWebContents,
      type: "touchStart" | "touchEnd" | "touchCancel",
      fromDebugger: boolean,
    ): void {
      const input: InputEvent = { type, modifiers: [] };
      if (fromDebugger) Reflect.set(input, "_modifiers", FROM_DEBUGGER);
      view.emit("input-event", {}, input);
    }

    async function nativeTabWithTakeovers() {
      const harness = createHarnessWithOptions({ focusGuardWindow: true });
      const window = harness.windows.get("window-1");
      if (window === undefined) throw new Error("expected the surface window");
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_KEY,
        "https://example.com/",
      );
      const takeovers: unknown[] = [];
      harness.manager.onNativeTabTakeover((takeover) =>
        takeovers.push(takeover),
      );
      const source = harness.manager.createNativeCaptureSource(capability);
      if (source === null) throw new Error("expected native capture source");
      source.start(
        { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
        {
          frame: () => undefined,
          drawState: () => undefined,
          failed: () => undefined,
        },
      );
      return { harness, capability, view, takeovers, source, window };
    }

    it("refuses a matched touch when a child swaps documents before dispatch", async () => {
      const { harness, capability, view, source } =
        await nativeTabWithTakeovers();
      const comparison = vi
        .spyOn(pictures, "compareNativePicture")
        .mockResolvedValueOnce(true);
      try {
        Object.defineProperty(view, "mainFrame", {
          value: { detached: false },
        });
        view.emit(
          "did-frame-navigate",
          {},
          "https://example.com/first",
          200,
          "OK",
          false,
          1,
          2,
        );
        const current = await harness.manager.checkNativePicture(
          capability,
          {
            kind: "touch",
            bytes: "AAAA",
            stripBytes: 1,
            displayHeight: 647,
            x: 0.5,
            y: 0.5,
            seq: 1,
          },
          new AbortController().signal,
        );
        if (!current) throw new Error("expected a matching first child");
        expect(current()).toBe(true);
        view.emit(
          "did-frame-navigate",
          {},
          "https://example.com/second",
          200,
          "OK",
          false,
          1,
          2,
        );
        await expect(
          harness.manager.dispatchElectronTabCdp({
            ...capability,
            target: { kind: "root" },
            sendsFingerPairs: false,
            command: {
              kind: "cdpDispatchTouchEvent",
              type: "touchStart",
              touchPoints: [{ x: 12, y: 34, id: 1 }],
              modifiers: null,
              timestamp: null,
              frameDocument: null,
            },
            refusal: () =>
              current() ? null : NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
          }),
        ).resolves.toMatchObject({
          ok: false,
          error: { message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE },
        });
        expect(view.debugger.commands).not.toContainEqual(
          expect.objectContaining({ method: "Input.dispatchTouchEvent" }),
        );
      } finally {
        comparison.mockRestore();
        source.stop();
      }
    });

    it("takes the tab over, and reports the interaction, for a press the viewport drops", async () => {
      const configure = vi.spyOn(
        BrowserViewViewport.prototype,
        "configurePhoneDensity",
      );
      const { harness, capability, view, takeovers, source } =
        await nativeTabWithTakeovers();
      const taken = vi.spyOn(harness.manager.viewport, "takeGuestMouse");
      // A move takes nothing over; it only shows which tab the page's is.
      view.emit(
        "before-mouse-event",
        { preventDefault: () => undefined },
        { type: "mouseMove", x: 1, y: 2 },
      );
      const entry = taken.mock.calls[0]?.[0];
      const phoneDensity = configure.mock.calls[0]?.[0];
      configure.mockRestore();
      if (entry === undefined || phoneDensity === undefined)
        throw new Error("expected the tab and the viewport's callbacks");

      phoneDensity.onPressDropped(entry);

      expect(takeovers).toEqual([{ key: capability, trigger: "pointer" }]);
      expect(harness.interactedTiles).toEqual([BASE_TILE_KEY]);
      source.stop();
    });

    const NEXT_URL = "https://example.com/next";

    it.each([
      {
        what: "the main frame commits another document",
        isDropped: true,
        navigate: (view: FakeWebContents): void => {
          view.emit("did-frame-navigate", {}, NEXT_URL, 200, "OK", true, 1, 1);
        },
      },
      {
        what: "the page navigates in place",
        isDropped: false,
        navigate: (view: FakeWebContents): void => {
          view.emit("did-navigate-in-page", {}, NEXT_URL, true, 1, 1);
        },
      },
      {
        what: "a subframe commits",
        isDropped: false,
        navigate: (view: FakeWebContents): void => {
          view.emit("did-frame-navigate", {}, NEXT_URL, 200, "OK", false, 1, 2);
        },
      },
    ])(
      "drops or keeps a press held for a size change when $what",
      async ({ navigate, isDropped }) => {
        const { harness, capability, view, takeovers, source } =
          await nativeTabWithTakeovers();
        let size = { width: 375, height: 667, dpr: 2 };
        vi.spyOn(view, "executeJavaScript").mockImplementation(() =>
          Promise.resolve(size),
        );
        const resize = (revision: number) =>
          harness.manager.applyElectronTabViewport({
            ...capability,
            connectionId: "connection-1",
            revision,
            intent: { mode: "fit" },
            geometry: size,
            touch: false,
            remoteHolder: true,
          });
        await resize(1);
        const { viewport } = harness.manager;
        const report = viewport.reportPresentation.bind(viewport);
        const asked = Promise.withResolvers<() => void>();
        vi.spyOn(viewport, "reportPresentation").mockImplementationOnce(
          (windowId, result) => {
            asked.resolve(() => report(windowId, result));
          },
        );
        size = { width: 390, height: 800, dpr: 2 };
        const resized = resize(2);
        const answer = await asked.promise;
        const sent = vi.spyOn(view, "sendInputEvent");
        const held = vi.fn();
        // The person's press: at the system's pointer.
        view.emit(
          "before-mouse-event",
          { preventDefault: held },
          {
            type: "mouseDown",
            button: "left",
            x: 1,
            y: 2,
            globalX: 0,
            globalY: 0,
          },
        );
        expect(held).toHaveBeenCalledTimes(1);

        navigate(view);
        answer();
        await resized;
        // What is held goes to the page on promises, done by the next task.
        await new Promise((resolve) => setImmediate(resolve));

        expect(sent.mock.calls.map(([mouse]) => mouse.type)).toEqual(
          isDropped ? [] : ["mouseDown"],
        );
        expect(takeovers).toEqual(
          isDropped ? [{ key: capability, trigger: "pointer" }] : [],
        );
        source.stop();
      },
    );

    it("takes the tab over at the press and reports the interaction to its surface window only at the release", async () => {
      const { harness, capability, view, takeovers, source } =
        await nativeTabWithTakeovers();

      emitMouse(view, "mouseDown", "left");

      expect(takeovers).toEqual([{ key: capability, trigger: "pointer" }]);
      expect(harness.interactionWindowIds).toEqual([]);
      expect(harness.interactedTiles).toEqual([]);

      emitMouse(view, "mouseUp", "left");

      expect(harness.interactionWindowIds).toEqual(["window-1"]);
      expect(harness.interactedTiles).toEqual([BASE_TILE_KEY]);
      expect(takeovers).toEqual([{ key: capability, trigger: "pointer" }]);
      source.stop();
    });

    /** The person's other input to the guest: a key, or a wheel with no DevTools mark. */
    const OTHER_INPUT = {
      key: {
        trigger: "keyboard",
        emit: (view: FakeWebContents): void => {
          view.emit(
            "before-input-event",
            { preventDefault: () => undefined },
            { type: "keyDown", key: "a" },
          );
        },
      },
      wheel: {
        trigger: "wheel",
        emit: (view: FakeWebContents): void => {
          view.emit("input-event", {}, { type: "mouseWheel", modifiers: [] });
        },
      },
    } as const;

    describe("while the press is still down", () => {
      // The takeover pacing reads Date.now, which the manager holds from its
      // construction: the fake clock is installed before the harness.
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date"] });
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it.each(["key", "wheel"] as const)(
        "reports one interaction, at the release, for a %s during a held mouse press",
        async (kind) => {
          const { harness, capability, view, takeovers, source } =
            await nativeTabWithTakeovers();

          emitMouse(view, "mouseDown", "left");
          expect(takeovers).toEqual([{ key: capability, trigger: "pointer" }]);
          OTHER_INPUT[kind].emit(view);

          expect(harness.interactedTiles).toEqual([]);
          expect(harness.interactionWindowIds).toEqual([]);
          expect(takeovers).toEqual([{ key: capability, trigger: "pointer" }]);

          emitMouse(view, "mouseUp", "left");

          expect(harness.interactedTiles).toEqual([BASE_TILE_KEY]);
          expect(harness.interactionWindowIds).toEqual(["window-1"]);
          expect(takeovers).toEqual([{ key: capability, trigger: "pointer" }]);
          source.stop();
        },
      );

      it("reports one interaction, at the touchEnd, for a key during a held touch", async () => {
        const { harness, capability, view, takeovers, source } =
          await nativeTabWithTakeovers();

        emitTouch(view, "touchStart", false);
        OTHER_INPUT.key.emit(view);

        expect(harness.interactedTiles).toEqual([]);
        expect(takeovers).toEqual([{ key: capability, trigger: "pointer" }]);

        emitTouch(view, "touchEnd", false);

        expect(harness.interactedTiles).toEqual([BASE_TILE_KEY]);
        expect(takeovers).toEqual([{ key: capability, trigger: "pointer" }]);
        source.stop();
      });

      it.each([
        {
          cause: "the window loses focus",
          input: "key",
          cancel: (_view: FakeWebContents, window: FakeWindow) =>
            window.emit("blur"),
        },
        {
          cause: "the guest loses focus",
          input: "wheel",
          cancel: (view: FakeWebContents) => view.emit("blur"),
        },
      ] as const)(
        "does not hold back the next $input after a press cancelled because $cause",
        async ({ input, cancel }) => {
          const { harness, capability, view, takeovers, source, window } =
            await nativeTabWithTakeovers();
          const listenersBefore = window.listenerCount("blur");

          emitMouse(view, "mouseDown", "left");
          OTHER_INPUT[input].emit(view);
          expect(harness.interactedTiles).toEqual([]);
          cancel(view, window);
          expect(window.listenerCount("blur")).toBe(listenersBefore);
          emitMouse(view, "mouseUp", "left");
          expect(harness.interactedTiles).toEqual([]);

          // Past the pacing window of the press's own takeover.
          vi.advanceTimersByTime(1_000);
          OTHER_INPUT[input].emit(view);

          expect(harness.interactedTiles).toEqual([BASE_TILE_KEY]);
          expect(takeovers).toEqual([
            { key: capability, trigger: "pointer" },
            { key: capability, trigger: OTHER_INPUT[input].trigger },
          ]);
          source.stop();
        },
      );
    });

    it.each([
      {
        cancel: "the window loses focus",
        run: (_harness: Harness, _view: FakeWebContents, window: FakeWindow) =>
          window.emit("blur"),
      },
      {
        cancel: "the guest loses focus",
        run: (_harness: Harness, view: FakeWebContents) => view.emit("blur"),
      },
      {
        cancel: "the guest starts a cross-document navigation",
        run: (_harness: Harness, view: FakeWebContents) =>
          view.emit(
            "did-start-navigation",
            {},
            "https://example.com/next",
            false,
            true,
            1,
            2,
          ),
      },
      {
        cancel: "an injected press replaces it",
        run: (harness: Harness, view: FakeWebContents) => {
          vi.spyOn(harness.manager.agentFocus, "takePress").mockReturnValueOnce(
            { injected: true, sender: "other" },
          );
          emitMouse(view, "mouseDown", "left");
        },
      },
    ])(
      "reports nothing for a release after $cancel, and leaves no blur listener behind",
      async ({ run }) => {
        const { harness, view, source, window } =
          await nativeTabWithTakeovers();
        const listenersBefore = window.listenerCount("blur");

        emitMouse(view, "mouseDown", "left");
        expect(window.listenerCount("blur")).toBe(listenersBefore + 1);
        run(harness, view, window);
        expect(window.listenerCount("blur")).toBe(listenersBefore);
        emitMouse(view, "mouseUp", "left");

        expect(harness.interactedTiles).toEqual([]);
        source.stop();
      },
    );

    it("takes over at touchStart and fits only at the matching touchEnd", async () => {
      const { harness, capability, view, takeovers, source } =
        await nativeTabWithTakeovers();

      emitTouch(view, "touchStart", false);
      expect(takeovers).toEqual([{ key: capability, trigger: "pointer" }]);
      emitMouse(view, "mouseUp", "left");
      expect(harness.interactedTiles).toEqual([]);

      emitTouch(view, "touchEnd", false);
      expect(harness.interactedTiles).toEqual([BASE_TILE_KEY]);
      expect(takeovers).toEqual([{ key: capability, trigger: "pointer" }]);
      source.stop();
    });

    it.each(["touchCancel", "window blur"] as const)(
      "discards a touch after %s",
      async (cause) => {
        const { harness, view, source, window } =
          await nativeTabWithTakeovers();
        const listenersBefore = window.listenerCount("blur");
        emitTouch(view, "touchStart", false);
        if (cause === "touchCancel") emitTouch(view, "touchCancel", false);
        else window.emit("blur");
        expect(window.listenerCount("blur")).toBe(listenersBefore);
        emitTouch(view, "touchEnd", false);
        expect(harness.interactedTiles).toEqual([]);
        source.stop();
      },
    );

    it("ignores a touchEnd without a touchStart, and a touch a DevTools client sent", async () => {
      const { harness, view, takeovers, source } =
        await nativeTabWithTakeovers();

      emitTouch(view, "touchEnd", false);
      emitTouch(view, "touchStart", true);
      emitTouch(view, "touchEnd", true);
      emitTouch(view, "touchEnd", false);

      expect(harness.interactedTiles).toEqual([]);
      expect(takeovers).toEqual([]);
      source.stop();
    });

    it("keeps the press across a same-document navigation", async () => {
      const { harness, view, source } = await nativeTabWithTakeovers();

      emitMouse(view, "mouseDown", "left");
      view.emit(
        "did-start-navigation",
        {},
        "https://example.com/#anchor",
        true,
        true,
        1,
        2,
      );
      emitMouse(view, "mouseUp", "left");

      expect(harness.interactedTiles).toEqual([BASE_TILE_KEY]);
      source.stop();
    });

    it("keeps the press when another button is released", async () => {
      const { harness, view, source, window } = await nativeTabWithTakeovers();
      const listenersBefore = window.listenerCount("blur");

      emitMouse(view, "mouseDown", "left");
      emitMouse(view, "mouseUp", "right");

      expect(harness.interactedTiles).toEqual([]);
      expect(window.listenerCount("blur")).toBe(listenersBefore + 1);

      emitMouse(view, "mouseUp", "left");

      expect(harness.interactedTiles).toEqual([BASE_TILE_KEY]);
      expect(window.listenerCount("blur")).toBe(listenersBefore);
      source.stop();
    });

    it("pairs a release with the latest accepted button", async () => {
      const { harness, view, source, window } = await nativeTabWithTakeovers();
      const listenersBefore = window.listenerCount("blur");

      emitMouse(view, "mouseDown", "left");
      emitMouse(view, "mouseDown", "right");
      expect(window.listenerCount("blur")).toBe(listenersBefore + 1);
      emitMouse(view, "mouseUp", "left");

      expect(harness.interactedTiles).toEqual([]);

      emitMouse(view, "mouseUp", "right");

      expect(harness.interactedTiles).toEqual([BASE_TILE_KEY]);
      expect(window.listenerCount("blur")).toBe(listenersBefore);
      source.stop();
    });

    it("removes the window blur listener when the tab closes during a click", async () => {
      const { harness, view, window, capability, source } =
        await nativeTabWithTakeovers();
      const listenersBefore = window.listenerCount("blur");

      emitMouse(view, "mouseDown", "left");
      expect(window.listenerCount("blur")).toBe(listenersBefore + 1);
      source.stop();
      await harness.manager.releaseTab(capability);

      expect(window.listenerCount("blur")).toBe(listenersBefore);
      expect(harness.interactedTiles).toEqual([]);
    });

    it("ignores a release without a press", async () => {
      const { harness, view, takeovers, source } =
        await nativeTabWithTakeovers();

      emitMouse(view, "mouseUp", "left");

      expect(harness.interactedTiles).toEqual([]);
      expect(takeovers).toEqual([]);
      source.stop();
    });

    it("ignores a click injected into the guest, press and release alike", async () => {
      const { harness, view, takeovers, source } =
        await nativeTabWithTakeovers();
      vi.spyOn(harness.manager.agentFocus, "takePress").mockReturnValueOnce({
        injected: true,
        sender: "other",
      });

      emitMouse(view, "mouseDown", "left");
      emitMouse(view, "mouseUp", "left");

      expect(harness.interactedTiles).toEqual([]);
      expect(harness.interactionWindowIds).toEqual([]);
      expect(takeovers).toEqual([]);
      source.stop();
    });

    it("reports a press and release only to the surface the tab is attached to", async () => {
      const harness = createHarness();
      const capability = await harness.manager.ensureTab("window-1", {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: BASE_TILE_KEY.pageSessionId,
        requestedUrl: "https://example.com/",
        profile: "primary",
        remoteRoute: false,
        seedStorageState: null,
        connectionId: null,
      });
      await harness.manager.acceptTab(capability);
      const view = harness.guests[0];
      if (view === undefined) throw new Error("expected native guest");

      emitMouse(view, "mouseDown", "left");
      emitMouse(view, "mouseUp", "left");

      expect(harness.interactionWindowIds).toEqual([]);
      expect(harness.interactedTiles).toEqual([]);
    });
  });

  it("routes a remote pointer move through the agent focus guard to the guest", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );

    await expect(
      harness.manager.dispatchElectronTabCdp({
        refusal: noRefusal,
        ...capability,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: REMOTE_POINTER_MOVE,
      }),
    ).resolves.toMatchObject({ kind: "cdpDispatchPointerEvent", ok: true });

    expect(view.debugger.commands).toContainEqual(
      expect.objectContaining({
        method: "Input.dispatchMouseEvent",
        params: expect.objectContaining({
          type: "mouseMoved",
          button: "left",
        }),
      }),
    );
  });

  it("sends nothing for a remote pointer event its sender refuses at the send", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );

    await expect(
      harness.manager.dispatchElectronTabCdp({
        ...capability,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: {
          ...REMOTE_POINTER_MOVE,
          frameDocument: {
            captureGeneration: 1,
            navigationGeneration: 2,
            viewGeneration: null,
          },
        },
        refusal: () => NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
      }),
    ).resolves.toEqual({
      kind: "cdpDispatchPointerEvent",
      ok: false,
      error: {
        kind: "cdp_error",
        message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
        code: null,
      },
    });
    expect(
      view.debugger.commands.some(
        (command) =>
          command.method === "Input.dispatchMouseEvent" &&
          command.params.button === "left",
      ),
    ).toBe(false);
  });

  it.each([
    { state: "loads another page", isLoading: true },
    { state: "is at rest", isLoading: false },
  ])(
    "answers the host's read of the focused field as due while the tab $state",
    async ({ isLoading }) => {
      const harness = createHarness();
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_KEY,
        "https://example.com/",
      );
      const evaluate = (expression: string) =>
        harness.manager.dispatchElectronTabCdp({
          ...capability,
          target: { kind: "root" },
          sendsFingerPairs: false,
          command: {
            kind: "cdpEvaluate",
            expression,
            awaitPromise: true,
            returnByValue: true,
            contextId: null,
          },
          refusal: () => null,
        });
      const evaluated = () =>
        view.debugger.commands
          .filter((command) => command.method === "Runtime.evaluate")
          .map((command) => command.params["expression"]);
      // The tab's debug session starts with its first command.
      await evaluate("1");
      if (isLoading)
        view.emit(
          "did-start-navigation",
          {},
          "https://example.com/next",
          false,
          true,
        );

      const focus = await evaluate(READ_TAP_TEXT_FOCUS);
      await expect(evaluate("2")).resolves.toMatchObject({ ok: true });

      expect(focus.ok).toBe(!isLoading);
      expect(evaluated()).toEqual(
        isLoading ? ["1", "2"] : ["1", READ_TAP_TEXT_FOCUS, "2"],
      );
    },
  );

  it("dispatches touchMove when the input guard permits it", async () => {
    const harness = createHarnessWithOptions({ focusGuardWindow: true });
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    let refusalChecks = 0;
    const command = {
      kind: "cdpDispatchTouchEvent",
      type: "touchMove",
      touchPoints: [{ x: 12, y: 34, id: 1 }],
      modifiers: null,
      timestamp: null,
      frameDocument: {
        captureGeneration: 1,
        navigationGeneration: 2,
        viewGeneration: 3,
      },
    } as const satisfies BrowserViewElectronTabCdpDispatch["command"];

    // A move means nothing without a finger down.
    await harness.manager.dispatchElectronTabCdp({
      ...capability,
      target: { kind: "root" },
      sendsFingerPairs: false,
      command: { ...command, type: "touchStart", frameDocument: null },
      refusal: () => null,
    });

    await expect(
      harness.manager.dispatchElectronTabCdp({
        ...capability,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command,
        refusal: () => {
          refusalChecks += 1;
          return null;
        },
      }),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });
    expect(refusalChecks).toBeGreaterThan(0);
    expect(view.debugger.commands).toContainEqual(
      expect.objectContaining({
        method: "Input.dispatchTouchEvent",
        params: expect.objectContaining({ type: "touchMove" }),
      }),
    );
  });

  it("forwards sendsFingerPairs to touchArrived on root touch dispatch", async () => {
    const harness = createHarnessWithOptions({ focusGuardWindow: true });
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const touchArrived = vi.spyOn(
      BrowserDebugSession.prototype,
      "touchArrived",
    );
    onTestFinished(() => {
      touchArrived.mockRestore();
    });
    const sendTouch = (
      type: "touchStart" | "touchMove" | "touchEnd",
      y: number,
      sendsFingerPairs: boolean,
    ) =>
      harness.manager.dispatchElectronTabCdp({
        ...capability,
        target: { kind: "root" },
        sendsFingerPairs,
        command: {
          kind: "cdpDispatchTouchEvent",
          type,
          touchPoints:
            type === "touchEnd"
              ? []
              : [
                  { id: 1, x: 100, y },
                  { id: 2, x: 180, y },
                ],
          modifiers: null,
          timestamp: null,
          frameDocument: null,
        },
        refusal: noRefusal,
      });

    await sendTouch("touchStart", 200, true);
    await sendTouch("touchMove", 140, true);
    await sendTouch("touchEnd", 140, true);
    const pairedMoves = view.debugger.commands.filter(
      (cmd) =>
        cmd.method === "Input.dispatchTouchEvent" &&
        cmd.params["type"] === "touchMove",
    ).length;

    await sendTouch("touchStart", 200, false);
    await sendTouch("touchMove", 140, false);
    await sendTouch("touchEnd", 140, false);
    const unpairedMoves =
      view.debugger.commands.filter(
        (cmd) =>
          cmd.method === "Input.dispatchTouchEvent" &&
          cmd.params["type"] === "touchMove",
      ).length - pairedMoves;

    expect(touchArrived.mock.calls.map(([, paired]) => paired)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
    expect([pairedMoves, unpairedMoves]).toEqual([3, 1]);
  });

  it("refuses touchStart after its document changes", async () => {
    const harness = createHarnessWithOptions({ focusGuardWindow: true });
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    await expect(
      harness.manager.dispatchElectronTabCdp({
        ...capability,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: {
          kind: "cdpDispatchTouchEvent",
          type: "touchStart",
          touchPoints: [{ x: 12, y: 34, id: 1 }],
          modifiers: null,
          timestamp: null,
          frameDocument: null,
        },
        refusal: () => NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
      }),
    ).resolves.toMatchObject({
      kind: "cdpDispatchTouchEvent",
      ok: false,
      error: {
        kind: "cdp_error",
        message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
      },
    });
    expect(view.debugger.commands).not.toContainEqual(
      expect.objectContaining({ method: "Input.dispatchTouchEvent" }),
    );
  });

  async function openReadyTouchHarness() {
    const harness = createHarnessWithOptions({ focusGuardWindow: true });
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const frame = {
      processId: 1,
      frameToken: "main",
      isDestroyed: () => false,
      executeJavaScript: () => Promise.resolve(0),
    };
    Object.assign(view, { mainFrame: { ...frame, framesInSubtree: [frame] } });
    const sendTouch = (
      type: "touchStart" | "touchMove" | "touchEnd",
      touchPoints: {
        readonly id: number;
        readonly x: number;
        readonly y: number;
      }[],
    ) =>
      harness.manager.dispatchElectronTabCdp({
        ...capability,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: {
          kind: "cdpDispatchTouchEvent",
          type,
          touchPoints,
          modifiers: null,
          timestamp: performance.now() / 1_000,
          frameDocument: null,
        },
        refusal: noRefusal,
      });
    const sentTypes = (): unknown[] =>
      view.debugger.commands
        .filter(({ method }) => method === "Input.dispatchTouchEvent")
        .map(({ params }) => params["type"]);
    const start = (url: string): void => {
      view.emit("did-start-navigation", {}, url, false, true, 1, 2);
    };
    const ready = (
      url: string,
      isSameDocument: boolean,
      isMainFrame: boolean,
    ): void => {
      view.emit(
        "-ready-to-commit-navigation",
        {},
        url,
        isSameDocument,
        isMainFrame,
        1,
        2,
      );
    };
    const commit = (url: string): void => {
      view.emit("did-frame-navigate", {}, url, 200, "OK", true, 1, 2);
    };
    return { harness, view, sendTouch, sentTypes, start, ready, commit };
  }

  it("guards top-frame contacts from ready to commit and settles only the current navigation", async () => {
    const h = await openReadyTouchHarness();
    const first = { id: 1, x: 12, y: 34 };
    const second = { id: 2, x: 56, y: 78 };

    h.ready("https://example.com/child", false, false);
    await h.sendTouch("touchStart", [first]);
    await h.sendTouch("touchEnd", []);
    h.ready("https://example.com/next#section", true, true);
    await h.sendTouch("touchStart", [first]);
    await h.sendTouch("touchEnd", []);
    expect(h.sentTypes()).toEqual([
      "touchStart",
      "touchEnd",
      "touchStart",
      "touchEnd",
    ]);

    h.start("https://example.com/slow");
    await expect(h.sendTouch("touchStart", [first])).resolves.toEqual({
      kind: "cdpDispatchTouchEvent",
      ok: true,
    });
    await h.sendTouch("touchMove", [{ ...first, x: 13 }]);
    expect(h.sentTypes()).toEqual([
      "touchStart",
      "touchEnd",
      "touchStart",
      "touchEnd",
      "touchStart",
      "touchMove",
    ]);
    h.ready("https://example.com/slow", false, true);
    const sentBeforeReady = h.sentTypes();
    await expect(
      h.sendTouch("touchStart", [first, second]),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE },
    });
    await h.sendTouch("touchEnd", []);
    await expect(h.sendTouch("touchStart", [first])).resolves.toMatchObject({
      ok: false,
      error: { message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE },
    });
    h.commit("https://example.com/slow");
    await h.sendTouch("touchStart", [first]);
    await h.sendTouch("touchEnd", []);

    h.start("https://example.com/a");
    h.ready("https://example.com/a", false, true);
    h.start("https://example.com/b");
    h.ready("https://example.com/b", false, true);
    h.view.emit(
      "did-fail-load",
      {},
      -3,
      "aborted",
      "https://example.com/a",
      true,
    );
    await expect(h.sendTouch("touchStart", [first])).resolves.toMatchObject({
      ok: false,
      error: { message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE },
    });
    expect(h.sentTypes()).toEqual([
      ...sentBeforeReady,
      "touchEnd",
      "touchStart",
      "touchEnd",
    ]);

    h.view.emit(
      "did-fail-provisional-load",
      {},
      -105,
      "name not resolved",
      "https://example.com/b",
      true,
      1,
      2,
    );
    await h.sendTouch("touchStart", [first]);
    await h.sendTouch("touchEnd", []);

    h.start("https://example.com/download");
    h.harness.emitDownload({
      webContentsId: h.view.id,
      downloadId: "download-1",
      url: "https://example.com/file",
      filename: "file",
      mimeType: "application/octet-stream",
      totalBytes: 1,
      receivedBytes: 0,
      state: "progressing",
      savePath: null,
      dangerType: null,
      canCancel: true,
    });
    await h.sendTouch("touchStart", [first]);
    await h.sendTouch("touchEnd", []);

    h.start("https://example.com/stopped");
    h.ready("https://example.com/stopped", false, true);
    h.view.emit("did-stop-loading");
    await h.sendTouch("touchStart", [first]);
    await h.sendTouch("touchEnd", []);
    expect(h.sentTypes()).toEqual([
      ...sentBeforeReady,
      "touchEnd",
      "touchStart",
      "touchEnd",
      "touchStart",
      "touchEnd",
      "touchStart",
      "touchEnd",
      "touchStart",
      "touchEnd",
    ]);
  });

  it("keeps the retiring-document stamp through ready and stop while debugger readiness is pending", async () => {
    const h = await openReadyTouchHarness();
    h.view.debugger.deferMethod("Page.enable");
    const dispatch = h.sendTouch("touchStart", [{ id: 1, x: 12, y: 34 }]);
    await h.view.debugger.until(() =>
      h.view.debugger.commands.some(({ method }) => method === "Page.enable"),
    );

    h.start("https://example.com/next");
    h.ready("https://example.com/next", false, true);
    h.view.emit("did-stop-loading");
    h.view.debugger.resolveDeferredMethod("Page.enable", {});

    await expect(dispatch).resolves.toMatchObject({
      ok: false,
      error: { message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE },
    });
    expect(h.sentTypes()).toEqual([]);
  });

  describe("a finger on a page that answers late", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    const FINGER = { id: 1, x: 40, y: 55 };

    /** A phone's tab whose page can stop answering, as a busy one does. */
    async function phoneTab() {
      const harness = createHarnessWithOptions({ focusGuardWindow: true });
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_KEY,
        "https://example.com/",
      );
      // The tab's debug session starts with its first command.
      await harness.manager.dispatchElectronTabCdp({
        ...capability,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: REMOTE_POINTER_MOVE,
        refusal: noRefusal,
      });
      // Any mouse event names the page's tab.
      const taken = vi.spyOn(harness.manager.viewport, "takeGuestMouse");
      view.emit(
        "before-mouse-event",
        { preventDefault: () => undefined },
        { type: "mouseMove", x: 1, y: 2 },
      );
      const session = taken.mock.calls[0]?.[0].debugSession;
      if (session === undefined || session === null)
        throw new Error("expected the tab's debug session");

      let free = Promise.resolve();
      let answer = (): void => undefined;
      let scale = 1;
      const preparedPresses: string[] = [];
      const prepared = Promise.withResolvers<void>();
      let areTouchesSilent = false;
      const sendCommand = view.debugger.sendCommand.bind(view.debugger);
      vi.spyOn(view.debugger, "sendCommand").mockImplementation(
        async (method, params, sessionId) => {
          const sent = sendCommand(method, params, sessionId);
          if (areTouchesSilent && method === "Input.dispatchTouchEvent")
            await new Promise(() => undefined);
          await free;
          if (params["type"] === "touchStart")
            view.debugger.emitMessage(
              "Runtime.bindingCalled",
              {
                name: "traycerTouchGestureReport",
                payload: JSON.stringify({ type: "contact" }),
                executionContextId: 1,
              },
              undefined,
            );
          const expression = String(params["expression"]);
          if (method === "Emulation.setPageScaleFactor") {
            scale = Number(params["pageScaleFactor"]);
          }
          if (method === "Page.getLayoutMetrics") {
            const size = {
              clientWidth: 390 / scale,
              clientHeight: 844 / scale,
            };
            return {
              cssVisualViewport: { ...size, scale },
              cssLayoutViewport: { clientWidth: 390, clientHeight: 844 },
              cssContentSize: { width: 390, height: 844 },
            };
          }
          if (expression.includes("?.prepareLongPress(")) {
            preparedPresses.push(expression);
            prepared.resolve();
            return {
              result: {
                value: {
                  allowed: true,
                  clientX: 40,
                  clientY: 55,
                  hadFocus: false,
                },
              },
            };
          }
          if (expression.includes("?.pinchPolicy(")) {
            return {
              result: {
                value: {
                  allowed: true,
                  isKept: false,
                  minScale: 1,
                  maxScale: 5,
                },
              },
            };
          }
          if (expression.includes("?.doubleTapPolicy(")) {
            return { result: { value: { allowed: true, nextScale: 2 } } };
          }
          return sent;
        },
      );
      await session.setTouchEmulation(true);
      const source = harness.manager.createNativeCaptureSource(capability);
      if (source?.enableTouchGestures === undefined)
        throw new Error("expected a capture source with touch gestures");
      source.enableTouchGestures({
        pageScale: () => undefined,
        tapSettled: () => undefined,
        touchGesture: () => undefined,
        touchGlide: () => undefined,
      });
      vi.useFakeTimers();

      const sentOf = (method: string) =>
        view.debugger.commands.filter((command) => command.method === method);
      const nextUrl = "https://example.com/next";
      return {
        preparedPresses,
        /** Resolves once the page was asked about a press. */
        pressPrepared: prepared.promise,
        /** The guest starts loading another page, the old one still up. */
        startNavigation: (): void => {
          view.emit("did-start-navigation", {}, nextUrl, false, true);
        },
        commitNavigation: (): void => {
          view.emit("did-frame-navigate", {}, nextUrl, 200, "OK", true, 1, 1);
        },
        navigateInPage: (): void => {
          view.emit("did-navigate-in-page", {}, nextUrl, true, 1, 1);
        },
        blockPage: (): void => {
          const answered = Promise.withResolvers<void>();
          free = answered.promise;
          answer = answered.resolve;
        },
        freePage: (): void => answer(),
        /** Chromium answers no touch from now on; the page answers the rest. */
        silenceTouches: (): void => {
          areTouchesSilent = true;
        },
        touch: (
          type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
          touchPoints: ReadonlyArray<typeof FINGER>,
          timestamp: number,
        ) =>
          harness.manager.dispatchElectronTabCdp({
            ...capability,
            target: { kind: "root" },
            sendsFingerPairs: false,
            command: {
              kind: "cdpDispatchTouchEvent",
              type,
              touchPoints: [...touchPoints],
              modifiers: null,
              timestamp,
              frameDocument: null,
            },
            refusal: noRefusal,
          }),
        rightClicks: () =>
          sentOf("Input.dispatchMouseEvent")
            .filter((command) => command.params["button"] === "right")
            .map((command) => command.params["type"]),
        touchesSent: () =>
          sentOf("Input.dispatchTouchEvent").map(
            (command) => command.params["type"],
          ),
        scalesSet: () =>
          sentOf("Emulation.setPageScaleFactor").map(
            (command) => command.params["pageScaleFactor"],
          ),
      };
    }

    it("ends a move the page never answers when it commits, and not for a navigation start or an in-page one", async () => {
      const tab = await phoneTab();
      await tab.touch("touchStart", [FINGER], 10);
      tab.silenceTouches();
      let isAnswered = false;
      const move = tab
        .touch("touchMove", [{ ...FINGER, y: 80 }], 10.02)
        .finally(() => {
          isAnswered = true;
        });
      await vi.advanceTimersByTimeAsync(0);

      tab.startNavigation();
      tab.navigateInPage();
      await vi.advanceTimersByTimeAsync(0);
      expect(tab.touchesSent()).toEqual(["touchStart", "touchMove"]);
      expect(isAnswered).toBe(false);
      tab.commitNavigation();

      await expect(move).resolves.toMatchObject({
        ok: false,
        error: { message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE },
      });
    });

    it.each([
      { name: "lifts", type: "touchEnd", points: [] },
      { name: "is cancelled", type: "touchCancel", points: [] },
      {
        name: "is joined by a second one",
        type: "touchStart",
        points: [FINGER, { id: 2, x: 140, y: 55 }],
      },
      {
        name: "moves past the slop",
        type: "touchMove",
        points: [{ ...FINGER, y: 80 }],
      },
    ] as const)(
      "is no long press when it $name early, whenever the page answers",
      async ({ type, points }) => {
        for (const busyFrom of ["the start", "after the start"]) {
          const tab = await phoneTab();
          if (busyFrom === "the start") tab.blockPage();
          const start = tab.touch("touchStart", [FINGER], 10);
          if (busyFrom === "after the start") {
            await start;
            tab.blockPage();
          }
          await vi.advanceTimersByTimeAsync(80);
          const step = tab.touch(type, points, 10.08);
          await vi.advanceTimersByTimeAsync(1_420);
          tab.freePage();
          await Promise.all([start, step]);
          await vi.advanceTimersByTimeAsync(600);

          expect(tab.preparedPresses).toEqual([]);
          expect(tab.rightClicks()).toEqual([]);
          vi.useRealTimers();
        }
      },
    );

    it("sends no context click for a press the old page allowed once the new one commits", async () => {
      const tab = await phoneTab();
      await tab.touch("touchStart", [FINGER], 10);
      tab.blockPage();
      await vi.advanceTimersByTimeAsync(500);
      // The page was asked before the next one started to load.
      tab.startNavigation();

      tab.commitNavigation();
      tab.freePage();
      await vi.advanceTimersByTimeAsync(0);

      expect(tab.preparedPresses).toHaveLength(1);
      expect(tab.rightClicks()).toEqual([]);
    });

    it("leaves the new page's scale alone for a pinch begun on the old one", async () => {
      const tab = await phoneTab();
      const second = { id: 2, x: 140, y: 55 };
      await tab.touch("touchStart", [FINGER], 10);
      await tab.touch("touchStart", [FINGER, second], 10.02);
      await tab.touch("touchMove", [FINGER, { ...second, x: 240 }], 10.04);
      await vi.advanceTimersByTimeAsync(100);
      const onOldPage = tab.scalesSet();
      expect(onOldPage).not.toEqual([]);

      tab.startNavigation();
      tab.commitNavigation();
      await tab.touch("touchMove", [FINGER, { ...second, x: 340 }], 10.2);
      await vi.advanceTimersByTimeAsync(100);

      expect(tab.scalesSet()).toEqual(onOldPage);
    });

    it("opens the menu for a real long press whose lift waits on a busy page", async () => {
      const tab = await phoneTab();
      await tab.touch("touchStart", [FINGER], 10);
      tab.blockPage();
      await vi.advanceTimersByTimeAsync(800);
      const lift = tab.touch("touchEnd", [], 10.8);
      await vi.advanceTimersByTimeAsync(700);
      tab.freePage();
      await lift;
      await vi.advanceTimersByTimeAsync(0);

      expect(tab.preparedPresses).toHaveLength(1);
      expect(tab.rightClicks()).toEqual(["mousePressed", "mouseReleased"]);
      expect(tab.touchesSent()).toEqual(["touchStart", "touchCancel"]);
    });

    it("waits the whole delay when the page answers the start late", async () => {
      const tab = await phoneTab();
      tab.blockPage();
      const start = tab.touch("touchStart", [FINGER], 10);
      await vi.advanceTimersByTimeAsync(700);
      tab.freePage();
      await start;
      await vi.advanceTimersByTimeAsync(499);
      expect(tab.preparedPresses).toEqual([]);

      await vi.advanceTimersByTimeAsync(1);

      expect(tab.preparedPresses).toHaveLength(1);
    });

    it.each(["the page is asked about the press", "the click waits its turn"])(
      "sends a tap and no click when its lift arrives while %s",
      async (waiting) => {
        const tab = await phoneTab();
        await tab.touch("touchStart", [FINGER], 10);
        if (waiting === "the page is asked about the press") {
          tab.blockPage();
          await vi.advanceTimersByTimeAsync(500);
        } else {
          // The page answers about the press, then stops.
          vi.advanceTimersByTime(500);
          await tab.pressPrepared;
          tab.blockPage();
          await vi.advanceTimersByTimeAsync(0);
        }
        const lift = tab.touch("touchEnd", [], 10.08);
        await vi.advanceTimersByTimeAsync(1_000);
        tab.freePage();
        await lift;
        await vi.advanceTimersByTimeAsync(0);

        expect(tab.rightClicks()).toEqual([]);
        expect(tab.touchesSent()).toEqual(["touchStart", "touchEnd"]);
      },
    );

    it.each([
      { taps: "quick", secondAt: 10.12, scales: [2] },
      { taps: "slow", secondAt: 10.6, scales: [] },
    ])(
      "two $taps taps set the scales $scales when every answer is late",
      async ({ secondAt, scales }) => {
        const tab = await phoneTab();
        for (const downAt of [10, secondAt]) {
          for (const [type, points, at] of [
            ["touchStart", [FINGER], downAt],
            ["touchEnd", [], downAt + 0.04],
          ] as const) {
            tab.blockPage();
            const step = tab.touch(type, points, at);
            await vi.advanceTimersByTimeAsync(400);
            tab.freePage();
            await step;
          }
        }

        expect(tab.scalesSet()).toEqual(scales);
      },
    );
  });

  describe("a finger that another tab keeps out of the window's touch", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      {
        name: "clicks a tap where it landed, before its lift is answered",
        liftedAt: 10.08,
        isReset: false,
        clicks: [
          { type: "mousePressed", x: 40, y: 55, buttons: 1, clickCount: 1 },
          { type: "mouseReleased", x: 40, y: 55, buttons: 0, clickCount: 1 },
        ],
      },
      {
        name: "clicks nothing for a long hold",
        liftedAt: 10.6,
        isReset: false,
        clicks: [],
      },
      {
        name: "clicks nothing for a tap whose tab's input was reset before its lift",
        liftedAt: 10.08,
        isReset: true,
        clicks: [],
      },
    ])("$name", async ({ liftedAt, isReset, clicks }) => {
      const harness = createHarnessWithOptions({ focusGuardWindow: true });
      const openTab = async (key: BrowserViewTileKey) => {
        const { capability, view } = await attachNativeTab(
          harness,
          "window-1",
          key,
          "https://example.com/",
        );
        Object.defineProperty(view, "hostWebContents", {
          value: hostWebContents(harness, "window-1"),
        });
        const touch = (type: "touchStart" | "touchEnd", timestamp: number) =>
          harness.manager.dispatchElectronTabCdp({
            ...capability,
            target: { kind: "root" },
            sendsFingerPairs: false,
            command: {
              kind: "cdpDispatchTouchEvent",
              type,
              touchPoints: type === "touchEnd" ? [] : [{ id: 1, x: 40, y: 55 }],
              modifiers: null,
              timestamp,
              frameDocument: null,
            },
            refusal: noRefusal,
          });
        return { capability, view, touch };
      };
      const holder = await openTab(BASE_KEY);
      const tab = await openTab({
        ...BASE_KEY,
        paneId: "pane-2",
        tileInstanceId: "tile-2",
        pageSessionId: "page-2",
      });
      await holder.touch("touchStart", 9);
      vi.useFakeTimers();
      const start = tab.touch("touchStart", 10);
      await vi.advanceTimersByTimeAsync(1_500);
      await expect(start).resolves.toMatchObject({ ok: true });

      const sent = (method: string) =>
        tab.view.debugger.commands
          .filter((command) => command.method === method)
          .map((command) => command.params);
      if (isReset) harness.manager.resetNativeTabInput(tab.capability);
      const lift = tab.touch("touchEnd", liftedAt).then((answer) => ({
        answer,
        clicks: sent("Input.dispatchMouseEvent").filter(
          (params) => params["button"] === "left",
        ),
      }));
      await vi.advanceTimersByTimeAsync(0);

      await expect(lift).resolves.toEqual({
        answer: { kind: "cdpDispatchTouchEvent", ok: true },
        clicks: clicks.map((click) => expect.objectContaining(click)),
      });
      expect(sent("Input.dispatchTouchEvent")).toEqual([]);
    });
  });

  it("dispatches a field read without focus handling or clearing a person's activation", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const fieldSample: BrowserFieldReaderSample = {
      documentToken: "document-1",
      sampleSeq: 2,
      targetToken: "target-1",
      mode: "mirrored",
      inputType: "text",
      inputMode: null,
      enterKeyHint: null,
      autocapitalize: null,
      autocorrect: null,
      spellcheck: null,
      multiline: false,
      text: "unchanged field value",
      windowStart: 0,
      selectionStart: 4,
      selectionEnd: 4,
      composingStart: null,
      composingEnd: null,
      rect: null,
      caret: null,
    };
    const sendCommand = view.debugger.sendCommand.bind(view.debugger);
    const sendCommandSpy = vi
      .spyOn(view.debugger, "sendCommand")
      .mockImplementation((method, commandParams, sessionId) => {
        if (
          method === "Runtime.evaluate" &&
          commandParams.expression === BROWSER_FIELD_READER_OBSERVE
        )
          return Promise.resolve({ result: { value: fieldSample } });
        return sendCommand(method, commandParams, sessionId);
      });
    const source = harness.manager.createNativeCaptureSource(capability);
    if (source === null) throw new Error("expected native capture source");
    if (
      source.enableTextField === undefined ||
      source.setTextFieldObservation === undefined
    )
      throw new Error("expected field reader support");
    let resolveReady!: (supported: boolean) => void;
    const ready = new Promise<boolean>((resolve) => {
      resolveReady = resolve;
    });
    const samples: BrowserFieldReaderSample[] = [];
    source.enableTextField((sample) => samples.push(sample), resolveReady);
    source.setTextFieldObservation(true, 7);
    try {
      await expect(ready).resolves.toBe(true);
      await vi.waitFor(() => expect(samples).toHaveLength(1));
      expect(
        view.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.expression === BROWSER_FIELD_READER_START,
        ),
      ).toBe(true);

      vi.spyOn(harness.manager.agentFocus, "takePress").mockReturnValueOnce({
        injected: false,
        sender: "person",
      });
      view.emit(
        "before-mouse-event",
        { preventDefault: () => undefined },
        { type: "mouseDown", x: 1, y: 2, button: "left" },
      );
      const focusDispatch = vi.spyOn(
        harness.manager.agentFocus,
        "dispatchInput",
      );
      const result = await harness.manager.dispatchElectronTabCdp({
        ...capability,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: {
          kind: "cdpApplyTextEdit",
          operation: {
            kind: "read",
            documentToken: fieldSample.documentToken,
            targetToken: fieldSample.targetToken ?? "",
          },
        },
        refusal: noRefusal,
      });
      expect(result).toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "applied",
        sample: fieldSample,
      });
      expect(focusDispatch).not.toHaveBeenCalled();

      const evaluationsBeforeRefusal = sendCommandSpy.mock.calls.filter(
        ([method]) => method === "Runtime.evaluate",
      );
      await expect(
        harness.manager.dispatchElectronTabCdp({
          ...capability,
          target: { kind: "root" },
          sendsFingerPairs: false,
          command: {
            kind: "cdpApplyTextEdit",
            operation: {
              kind: "read",
              documentToken: fieldSample.documentToken,
              targetToken: fieldSample.targetToken ?? "",
            },
          },
          refusal: () => NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
        }),
      ).resolves.toMatchObject({
        kind: "cdpApplyTextEdit",
        ok: false,
        error: {
          kind: "cdp_error",
          message: "The field edit could not be applied.",
        },
      });
      expect(
        sendCommandSpy.mock.calls.filter(
          ([method]) => method === "Runtime.evaluate",
        ),
      ).toEqual(evaluationsBeforeRefusal);

      view.emit(
        "did-start-navigation",
        {},
        "https://example.com/next",
        false,
        true,
        1,
        2,
      );
      view.emit("did-navigate", {}, "https://example.com/next", 200, "OK");
      expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
        url: "https://example.com/next",
        userActivated: true,
      });

      source.stop();
      await view.debugger.until(() => !view.debugger.attached);
      expect(view.debugger.attached).toBe(false);
    } finally {
      source.stop();
    }
  });

  it("fences a field read issued before native input reset while debugger readiness is pending", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    view.debugger.deferMethod("Page.enable");
    const pageEnableCount = view.debugger.commands.filter(
      (command) => command.method === "Page.enable",
    ).length;
    const dispatch = harness.manager.dispatchElectronTabCdp({
      ...capability,
      target: { kind: "root" },
      sendsFingerPairs: false,
      command: {
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "read",
          documentToken: "document-1",
          targetToken: "target-1",
        },
      },
      refusal: noRefusal,
    });
    await view.debugger.until(
      () =>
        view.debugger.commands.filter(
          (command) => command.method === "Page.enable",
        ).length > pageEnableCount,
    );

    harness.manager.resetNativeTabInput(capability);
    view.debugger.resolveDeferredMethod("Page.enable", {});

    await expect(dispatch).resolves.toMatchObject({
      kind: "cdpApplyTextEdit",
      ok: false,
      error: { kind: "not_attached" },
    });
    expect(
      view.debugger.commands.some(
        (command) =>
          command.method === "Runtime.evaluate" &&
          (String(command.params.expression).includes("matches(") ||
            command.params.expression === BROWSER_FIELD_READER_OBSERVE),
      ),
    ).toBe(false);
  });

  it.each([
    {
      command: {
        kind: "cdpDispatchNativeKeyEvent",
        type: "keyDown",
        key: "a",
        code: "KeyA",
        text: "a",
        modifiers: 0,
        unmodifiedText: "a",
        windowsVirtualKeyCode: 65,
        location: 0,
        isKeypad: false,
        autoRepeat: false,
        commands: null,
        frameDocument: STALE_TYPING_DOCUMENT,
      },
      method: "Input.dispatchKeyEvent",
    },
    {
      command: {
        kind: "cdpInsertNativeText",
        text: "a",
        frameDocument: STALE_TYPING_DOCUMENT,
      },
      method: "Input.insertText",
    },
  ] as const)(
    "refuses $command.kind aimed at a superseded document and sends nothing",
    async ({ command, method }) => {
      const harness = createHarness();
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_KEY,
        "https://example.com/",
      );

      await expect(
        harness.manager.dispatchElectronTabCdp({
          ...capability,
          target: { kind: "root" },
          sendsFingerPairs: false,
          command,
          refusal: () => NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
        }),
      ).resolves.toEqual({
        kind: command.kind,
        ok: false,
        error: {
          kind: "cdp_error",
          message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
          code: null,
        },
      });
      expect(
        view.debugger.commands.some((sent) => sent.method === method),
      ).toBe(false);
    },
  );

  it("rechecks a pointer refusal after Page.enable finishes", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const pageEnableCount = view.debugger.commands.filter(
      ({ method }) => method === "Page.enable",
    ).length;
    view.debugger.deferMethod("Page.enable");
    let refusal: string | null = null;
    const dispatch = harness.manager.dispatchElectronTabCdp({
      ...capability,
      target: { kind: "root" },
      sendsFingerPairs: false,
      command: {
        ...REMOTE_POINTER_MOVE,
        frameDocument: {
          captureGeneration: 1,
          navigationGeneration: 2,
          viewGeneration: null,
        },
      },
      refusal: () => refusal,
    });
    await vi.waitFor(() =>
      expect(
        view.debugger.commands.filter(({ method }) => method === "Page.enable"),
      ).toHaveLength(pageEnableCount + 1),
    );
    refusal = NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE;
    view.debugger.resolveDeferredMethod("Page.enable", {});

    await expect(dispatch).resolves.toMatchObject({
      kind: "cdpDispatchPointerEvent",
      ok: false,
      error: {
        kind: "cdp_error",
        message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
        code: null,
      },
    });
    expect(
      view.debugger.commands.some(
        (command) =>
          command.method === "Input.dispatchMouseEvent" &&
          command.params.button === "left",
      ),
    ).toBe(false);
  });

  it("refuses a remote press in a window that runs no guard, and takes the person's press there over", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const takeovers: unknown[] = [];
    harness.manager.onNativeTabTakeover((takeover) => takeovers.push(takeover));
    const source = harness.manager.createNativeCaptureSource(capability);
    if (source === null) throw new Error("expected native capture source");
    source.start(
      { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
      {
        frame: () => undefined,
        drawState: () => undefined,
        failed: () => undefined,
      },
    );

    await expect(
      harness.manager.dispatchElectronTabCdp({
        refusal: noRefusal,
        ...capability,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: REMOTE_POINTER_PRESS,
      }),
    ).resolves.toMatchObject({ kind: "cdpDispatchPointerEvent", ok: false });
    expect(
      view.debugger.commands.some(
        (command) => command.method === "Input.dispatchMouseEvent",
      ),
    ).toBe(false);
    expect(takeovers).toEqual([]);

    view.emit(
      "before-mouse-event",
      { preventDefault: () => undefined },
      { type: "mouseDown", x: 1, y: 2, button: "left" },
    );

    expect(takeovers).toEqual([{ key: capability, trigger: "pointer" }]);
    source.stop();
  });

  it("takes the person's scroll over while an injected move is pending, and no injected wheel", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const takeovers: unknown[] = [];
    harness.manager.onNativeTabTakeover((takeover) => takeovers.push(takeover));
    const source = harness.manager.createNativeCaptureSource(capability);
    if (source === null) throw new Error("expected native capture source");
    source.start(
      { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
      {
        frame: () => undefined,
        drawState: () => undefined,
        failed: () => undefined,
      },
    );
    view.debugger.deferMethod("Input.dispatchMouseEvent");
    const move = harness.manager.dispatchElectronTabCdp({
      refusal: noRefusal,
      ...capability,
      target: { kind: "root" },
      sendsFingerPairs: false,
      command: REMOTE_POINTER_MOVE,
    });
    await view.debugger.until(() =>
      view.debugger.commands.some(
        (command) => command.method === "Input.dispatchMouseEvent",
      ),
    );
    const scroll = (modifiers: number): void => {
      const wheel = { type: "mouseWheel" };
      Reflect.set(wheel, "_modifiers", modifiers);
      view.emit("input-event", {}, wheel);
      // Chromium drops the debugger's mark on the gesture a wheel starts.
      view.emit("input-event", {}, { type: "gestureScrollBegin" });
    };

    scroll(FROM_DEBUGGER);
    expect(takeovers).toEqual([]);

    scroll(0);
    expect(takeovers).toEqual([{ key: capability, trigger: "wheel" }]);

    view.debugger.resolveDeferredMethod("Input.dispatchMouseEvent", {});
    await move;
    source.stop();
  });

  it("reports a local press during overlapping injected moves as one takeover", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const takeovers: unknown[] = [];
    harness.manager.onNativeTabTakeover((takeover) => takeovers.push(takeover));
    const source = harness.manager.createNativeCaptureSource(capability);
    if (source === null) throw new Error("expected native capture source");
    source.start(
      { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
      {
        frame: () => undefined,
        drawState: () => undefined,
        failed: () => undefined,
      },
    );
    await view.debugger.until(() =>
      view.debugger.commands.some(
        (command) => command.method === "Page.startScreencast",
      ),
    );
    view.debugger.deferMethod("Input.dispatchMouseEvent");
    const move = {
      ...REMOTE_POINTER_PRESS,
      type: "mouseMoved",
      button: "none",
      buttons: 0,
      clickCount: 0,
    } as const;
    const dispatchMove = () =>
      harness.manager.dispatchElectronTabCdp({
        refusal: noRefusal,
        ...capability,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: move,
      });
    const firstMove = dispatchMove();
    await view.debugger.until(
      () =>
        view.debugger.commands.filter(
          (command) =>
            command.method === "Input.dispatchMouseEvent" &&
            command.params.type === "mouseMoved",
        ).length === 1,
    );
    const secondMove = dispatchMove();
    await view.debugger.until(
      () =>
        view.debugger.commands.filter(
          (command) =>
            command.method === "Input.dispatchMouseEvent" &&
            command.params.type === "mouseMoved",
        ).length === 2,
    );

    view.emit(
      "before-mouse-event",
      { preventDefault: () => undefined },
      { type: "mouseDown", x: 4, y: 5, button: "left" },
    );

    expect(takeovers).toEqual([{ key: capability, trigger: "pointer" }]);
    expect(
      view.debugger.commands.some(
        (command) =>
          command.method === "Input.dispatchMouseEvent" &&
          command.params.type === "mouseMoved",
      ),
    ).toBe(true);

    view.debugger.resolveDeferredMethod("Input.dispatchMouseEvent", {});
    await expect(firstMove).resolves.toMatchObject({ ok: true });
    await expect(secondMove).resolves.toMatchObject({ ok: true });
    source.stop();
  });

  it("invalidates a frame under guest scroll until a post-scroll frame arrives", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const timeMs = 1_000_000;
    vi.setSystemTime(new Date(timeMs));
    try {
      const harness = createHarness();
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_KEY,
        "https://example.com/",
      );
      const source = harness.manager.createNativeCaptureSource(capability);
      if (source === null) throw new Error("expected native capture source");
      let attachedCastCount = 0;
      const sendCommand = view.debugger.sendCommand.bind(view.debugger);
      vi.spyOn(view.debugger, "sendCommand").mockImplementation(
        (method, params, sessionId) => {
          if (method === "Target.attachToTarget") {
            attachedCastCount += 1;
            return Promise.resolve({
              sessionId: `capture-${attachedCastCount}`,
            });
          }
          return sendCommand(method, params, sessionId);
        },
      );
      source.start(
        { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
        {
          frame: () => undefined,
          drawState: () => undefined,
          failed: () => undefined,
        },
      );
      await view.debugger.until(
        () =>
          view.debugger.commands.filter(
            (command) => command.method === "Page.startScreencast",
          ).length === 1,
      );
      const initialCast = view.debugger.commands.findLast(
        (command) => command.method === "Page.startScreencast",
      )?.sessionId;
      if (initialCast === undefined) throw new Error("expected cast session");
      const frame = (
        sessionId: string,
        timestamp: number | undefined,
      ): void => {
        view.debugger.emitMessage(
          "Page.screencastFrame",
          {
            sessionId: 1,
            data: "AQI=",
            metadata: {
              offsetTop: 0,
              pageScaleFactor: 1,
              deviceWidth: 800,
              deviceHeight: 500,
              scrollOffsetX: 0,
              scrollOffsetY: 0,
              ...(timestamp === undefined ? {} : { timestamp }),
            },
          },
          sessionId,
        );
      };

      // The first frame waits for the guest's layout; a fresh cast session
      // then takes the pictures that follow.
      frame(initialCast, timeMs / 1_000);
      await view.debugger.until(
        () =>
          view.debugger.commands.filter(
            (command) => command.method === "Page.startScreencast",
          ).length === 2,
      );
      const warmCast = view.debugger.commands.findLast(
        (command) => command.method === "Page.startScreencast",
      )?.sessionId;
      if (warmCast === undefined)
        throw new Error("expected the fresh cast session");
      expect(warmCast).not.toBe(initialCast);
      frame(warmCast, timeMs / 1_000);
      expect(source.newestViewGeneration()).toBe(0);
      view.emit("input-event", {}, { type: "gestureScrollBegin" });
      expect(source.newestViewGeneration()).toBeNull();
      view.emit("input-event", {}, { type: "gestureScrollUpdate" });
      expect(source.newestViewGeneration()).toBeNull();
      frame(warmCast, timeMs / 1_000);
      expect(source.newestViewGeneration()).toBeNull();
      vi.setSystemTime(new Date(timeMs + 20));
      frame(warmCast, (timeMs + 20) / 1_000);
      const afterScroll = source.newestViewGeneration();
      expect(afterScroll).not.toBeNull();
      expect(afterScroll).not.toBe(0);
      view.emit("input-event", {}, { type: "gesturePinchUpdate" });
      expect(source.newestViewGeneration()).toBeNull();
      const attachCountBeforeEnd = attachedCastCount;
      const commandCountBeforeEnd = view.debugger.commands.length;
      view.emit("input-event", {}, { type: "gestureScrollEnd" });
      expect(source.newestViewGeneration()).toBeNull();
      await view.debugger.until(
        () =>
          view.debugger.commands.filter(
            (command) => command.method === "Page.startScreencast",
          ).length === 3,
      );
      const newCast = view.debugger.commands.findLast(
        (command) => command.method === "Page.startScreencast",
      )?.sessionId;
      if (newCast === undefined)
        throw new Error("expected restarted cast session");
      expect(attachedCastCount).toBe(attachCountBeforeEnd + 1);
      expect(newCast).not.toBe(warmCast);
      expect(
        view.debugger.commands
          .slice(commandCountBeforeEnd)
          .some(
            (command) =>
              command.method === "Target.detachFromTarget" &&
              command.params.sessionId === warmCast,
          ),
      ).toBe(true);
      expect(
        view.debugger.commands
          .slice(commandCountBeforeEnd)
          .some((command) => command.method === "Page.stopScreencast"),
      ).toBe(false);
      frame(warmCast, (timeMs + 20) / 1_000);
      expect(source.newestViewGeneration()).toBeNull();
      // The fresh session's frame shows the page where the gesture left it.
      frame(newCast, (timeMs + 20) / 1_000);
      expect(source.newestViewGeneration()).not.toBeNull();
      source.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("retires a capture's view when the viewport reports the layout lost", async () => {
    const configure = vi.spyOn(
      BrowserViewViewport.prototype,
      "configurePhoneDensity",
    );
    const harness = createHarness();
    const phoneDensity = configure.mock.calls[0]?.[0];
    configure.mockRestore();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const source = harness.manager.createNativeCaptureSource(capability);
    if (source === null) throw new Error("expected native capture source");
    source.start(
      { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
      {
        frame: () => undefined,
        drawState: () => undefined,
        failed: () => undefined,
      },
    );
    const starts = () =>
      view.debugger.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ).length;
    const emitFrame = (): void =>
      view.debugger.emitMessage(
        "Page.screencastFrame",
        {
          sessionId: 1,
          data: "AQI=",
          metadata: {
            offsetTop: 0,
            pageScaleFactor: 1,
            deviceWidth: 800,
            deviceHeight: 500,
            scrollOffsetX: 0,
            scrollOffsetY: 0,
            timestamp: Date.now() / 1_000,
          },
        },
        "capture",
      );
    await view.debugger.until(() => starts() === 1);
    // The first frame waits for the guest's layout.
    emitFrame();
    await view.debugger.until(() => starts() === 2);
    emitFrame();
    expect(source.newestViewGeneration()).toBe(0);
    // Any mouse event names the page's tab.
    const taken = vi.spyOn(harness.manager.viewport, "takeGuestMouse");
    view.emit(
      "before-mouse-event",
      { preventDefault: () => undefined },
      { type: "mouseMove", x: 1, y: 2 },
    );
    const entry = taken.mock.calls[0]?.[0];
    if (entry === undefined || phoneDensity === undefined)
      throw new Error("expected the tab and the viewport's callbacks");

    phoneDensity.onLayoutLost(entry);

    expect(source.newestViewGeneration()).toBeNull();
    source.stop();
  });

  it("reports only the newest embed resize after child width settles", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const childWidthSettles = [
      Promise.withResolvers<unknown>(),
      Promise.withResolvers<unknown>(),
    ];
    let geometry = { width: 600, height: 400, dpr: 1 };
    let childRuns = 0;
    const child = {
      processId: 2,
      detached: false,
      isDestroyed: () => false,
      executeJavaScript: vi.fn(() => {
        const pending = childWidthSettles[childRuns];
        if (pending === undefined) throw new Error("unexpected child wait");
        childRuns += 1;
        return pending.promise;
      }),
    };
    Object.assign(view, {
      mainFrame: {
        processId: 1,
        detached: false,
        frames: [child],
        executeJavaScript: () => Promise.resolve(geometry),
      },
    });
    const boxes = [100, 120, 120, 160].map((width) => [
      {
        index: 0,
        width,
        height: 60,
        left: 0,
        right: 0.5,
        top: 0,
        bottom: 0.5,
      },
    ]);
    Object.assign(view, {
      executeJavaScriptInIsolatedWorld: (
        _world: number,
        scripts: { code: string }[],
      ) =>
        Promise.resolve(
          scripts[0].code.includes("getBoundingClientRect")
            ? (boxes.shift() ?? [])
            : true,
        ),
    });
    const notices: Array<{
      readonly revision: number;
      readonly regions: readonly { readonly ready: boolean }[];
    }> = [];
    const noticeStates = () =>
      notices.map(({ revision, regions }) => ({
        revision,
        ready: regions.map(({ ready }) => ready),
      }));
    const resize = (revision: number, width: number) => {
      geometry = { width, height: 400, dpr: 1 };
      return harness.manager.applyElectronTabViewport({
        ...capability,
        connectionId: "connection-1",
        revision,
        intent: { mode: "fit" },
        geometry,
        touch: false,
        remoteHolder: true,
        reportResize: (notice) => notices.push(notice),
      });
    };

    await resize(1, 600);
    expect(noticeStates()).toEqual([{ revision: 1, ready: [false] }]);
    expect(child.executeJavaScript).toHaveBeenCalledTimes(1);
    await resize(2, 700);
    expect(noticeStates()).toEqual([
      { revision: 1, ready: [false] },
      { revision: 2, ready: [false] },
    ]);

    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      childWidthSettles[0].resolve(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(notices).toHaveLength(2);
      expect(child.executeJavaScript).toHaveBeenCalledTimes(2);
      childWidthSettles[1].resolve(true);
      await vi.advanceTimersByTimeAsync(100);
      expect(noticeStates()).toEqual([
        { revision: 1, ready: [false] },
        { revision: 2, ready: [false] },
        { revision: 2, ready: [true] },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  // 375 px at a zoom of 0.9 is 337.5: the box is 338 whole pixels.
  it.each([
    {
      label: "338 px wide reports the page's 375",
      deviceWidth: 338,
      reported: 375,
    },
    {
      label: "339 px wide, over 1 px off, reports what it measured",
      deviceWidth: 339,
      reported: 377,
    },
  ])(
    "a frame of a remote page with no density $label",
    async ({ deviceWidth, reported }) => {
      const harness = createHarness();
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_KEY,
        "https://example.com/",
      );
      view.zoomFactor = 0.9;
      vi.spyOn(view, "executeJavaScript").mockResolvedValue({
        width: 375,
        height: 667,
        dpr: 2,
      });
      await harness.manager.applyElectronTabViewport({
        ...capability,
        connectionId: "connection-1",
        revision: 1,
        intent: { mode: "fit" },
        geometry: { width: 375, height: 667, dpr: 2 },
        touch: false,
        remoteHolder: true,
      });
      const source = harness.manager.createNativeCaptureSource(capability);
      if (source === null) throw new Error("expected native capture source");
      const widths: number[] = [];
      source.start(
        { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 800 },
        {
          frame: (frame) => {
            widths.push(frame.logicalViewport.width);
          },
          drawState: () => undefined,
          failed: () => undefined,
        },
      );
      const starts = () =>
        view.debugger.commands.filter(
          (command) => command.method === "Page.startScreencast",
        ).length;
      const emitFrame = (): void =>
        view.debugger.emitMessage(
          "Page.screencastFrame",
          {
            sessionId: 1,
            data: "AQI=",
            metadata: {
              offsetTop: 0,
              pageScaleFactor: 1,
              deviceWidth,
              deviceHeight: 600,
              scrollOffsetX: 0,
              scrollOffsetY: 0,
              timestamp: Date.now() / 1_000,
            },
          },
          "capture",
        );
      await view.debugger.until(() => starts() === 1);
      // The first frame waits for the guest's layout.
      emitFrame();
      await view.debugger.until(() => starts() === 2);

      emitFrame();

      expect(widths).toEqual([reported]);
      source.stop();
    },
  );

  it("keeps the view generation for frames without a scroll gesture", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const source = harness.manager.createNativeCaptureSource(capability);
    if (source === null) throw new Error("expected native capture source");
    source.start(
      { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
      {
        frame: () => undefined,
        drawState: () => undefined,
        failed: () => undefined,
      },
    );
    await vi.waitFor(() =>
      expect(
        view.debugger.commands.filter(
          (command) => command.method === "Page.startScreencast",
        ),
      ).toHaveLength(1),
    );
    const emitFrame = (): void =>
      view.debugger.emitMessage(
        "Page.screencastFrame",
        {
          sessionId: 1,
          data: "AQI=",
          metadata: {
            offsetTop: 0,
            pageScaleFactor: 1,
            deviceWidth: 800,
            deviceHeight: 500,
            scrollOffsetX: 0,
            scrollOffsetY: 0,
            timestamp: Date.now() / 1_000,
          },
        },
        "capture",
      );
    // The first frame waits for the guest's layout; a fresh cast session then
    // takes the pictures that follow.
    emitFrame();
    await vi.waitFor(() =>
      expect(
        view.debugger.commands.filter(
          (command) => command.method === "Page.startScreencast",
        ),
      ).toHaveLength(2),
    );
    emitFrame();
    emitFrame();
    expect(source.newestViewGeneration()).toBe(0);
    source.stop();
  });

  it("tells the guest's window its input is held while a remote device owns the dialog, and reads input taken there as a takeover", async () => {
    let elapsed = 0;
    const started = Date.now();
    const clock = vi
      .spyOn(Date, "now")
      .mockImplementation(() => started + elapsed);
    const harness = createHarness();
    const { capability, view, takeovers, opened, source } =
      await openRemoteOwnedDialog(harness);
    const { registrationId } = capability;
    expect(harness.guestInputHeld).toEqual([
      { windowId: "window-1", registrationId, held: true },
    ]);

    for (const kind of ["pointer", "wheel"] as const) {
      harness.manager.reportHeldGuestInput("window-2", {
        kind,
        registrationId,
      });
    }
    expect(takeovers).toEqual([]);
    for (const kind of ["focused", "blurred"] as const) {
      harness.manager.reportHeldGuestInput("window-1", {
        kind,
        registrationId,
      });
      expect(isHeldGuestFocused(view)).toBe(kind === "focused");
    }
    expect(takeovers).toEqual([]);
    const reports: BrowserViewGuestHeldInputReport[] = [
      { kind: "pointer", registrationId },
      { kind: "wheel", registrationId },
      { kind: "key", registrationId, input: HELD_KEY },
    ];
    for (const report of reports) {
      harness.manager.reportHeldGuestInput("window-1", report);
      elapsed += 500;
    }
    expect(takeovers).toEqual(
      ["pointer", "wheel", "keyboard"].map((trigger) => ({
        key: capability,
        trigger,
      })),
    );
    for (const input of [
      { ...HELD_KEY, isAutoRepeat: true },
      { ...HELD_KEY, key: "Control", code: "ControlLeft", control: true },
    ]) {
      harness.manager.reportHeldGuestInput("window-1", {
        kind: "key",
        registrationId,
        input,
      });
      elapsed += 500;
    }
    expect(takeovers).toHaveLength(3);

    harness.manager.setNativeTabDialogOwner(
      capability,
      opened.dialog.dialogId,
      "desktop",
    );
    expect(harness.guestInputHeld.at(-1)).toEqual({
      windowId: "window-1",
      registrationId,
      held: false,
    });
    expect(takeovers).toHaveLength(3);
    source.stop();
    clock.mockRestore();
  });

  it("reads no input on a held guest as a takeover while the run has a DevTools port open, and still follows its focus", async () => {
    const harness = createHarnessWithOptions({ remoteDebuggingOn: true });
    const { capability, view, takeovers, source } =
      await openRemoteOwnedDialog(harness);
    const { registrationId } = capability;

    for (const kind of ["pointer", "wheel"] as const) {
      harness.manager.reportHeldGuestInput("window-1", {
        kind,
        registrationId,
      });
    }
    harness.manager.reportHeldGuestInput("window-1", {
      kind: "key",
      registrationId,
      input: HELD_KEY,
    });
    expect(takeovers).toEqual([]);
    harness.manager.reportHeldGuestInput("window-1", {
      kind: "focused",
      registrationId,
    });
    expect(isHeldGuestFocused(view)).toBe(true);
    source.stop();
  });

  it.each(["desktop", "remote"] as const)(
    "lets the %s controller answer a native iframe prompt",
    async (owner) => {
      const harness = createHarness();
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_KEY,
        "https://example.com/",
      );
      const dialogs: BrowserViewNativeDialogEvent[] = [];
      const unsubscribe = harness.manager.onNativeTabDialog((event) =>
        dialogs.push(event),
      );
      const source = harness.manager.createNativeCaptureSource(capability);
      if (source === null) throw new Error("expected native capture source");
      source.start(
        { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
        {
          frame: () => undefined,
          drawState: () => undefined,
          failed: () => undefined,
        },
      );

      try {
        const answer = vi.fn();
        view.emit(
          "-run-dialog",
          {
            dialogType: "prompt",
            messageText: "Name?",
            defaultPromptText: "Ada",
            frame: {
              url: "https://example.com/iframe",
              parent: { url: "https://example.com/" },
            },
          },
          answer,
        );
        const opened = dialogs[0];
        if (opened?.kind !== "opened") throw new Error("expected a dialog");
        expect(opened.dialog).toMatchObject({
          type: "prompt",
          message: "Name?",
          defaultPrompt: "Ada",
        });
        const { dialogId } = opened.dialog;
        harness.manager.setNativeTabDialogOwner(capability, dialogId, owner);

        if (owner === "desktop") {
          const prompt = harness.pagePrompts[0];
          if (prompt?.kind !== "opened") throw new Error("expected a prompt");
          expect(prompt).toMatchObject({
            windowId: "window-1",
            registrationId: capability.registrationId,
            message: "Name?",
            defaultValue: "Ada",
          });
          harness.manager.answerPagePrompt("window-1", {
            promptId: prompt.promptId,
            accepted: true,
            text: "Grace",
          });
        } else {
          expect(
            harness.manager.answerNativeTabDialog(
              capability,
              dialogId,
              true,
              "Grace",
            ),
          ).toBe(true);
        }

        await vi.waitFor(() =>
          expect(answer.mock.calls).toEqual([[true, "Grace"]]),
        );
      } finally {
        source.stop();
        unsubscribe();
      }
    },
  );

  it("shows a page's prompt in its window until answered there, or closed", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const { registrationId } = capability;
    const LONG_DEFAULT = "d".repeat(BROWSER_DIALOG_MESSAGE_MAX_CHARS + 1);
    const ask = (): unknown[][] => {
      const answers: unknown[][] = [];
      view.emit(
        "-run-dialog",
        {
          dialogType: "prompt",
          messageText: "m".repeat(BROWSER_DIALOG_MESSAGE_MAX_CHARS + 1),
          defaultPromptText: LONG_DEFAULT,
        },
        (...answer: unknown[]) => answers.push(answer),
      );
      return answers;
    };
    const answers = ask();
    const opened = harness.pagePrompts[0];
    expect(opened).toMatchObject({
      windowId: "window-1",
      kind: "opened",
      registrationId,
      message: "m".repeat(BROWSER_DIALOG_MESSAGE_MAX_CHARS),
      defaultValue: LONG_DEFAULT,
    });
    const { promptId } = opened;

    for (const windowId of ["window-2", "window-1", "window-1"]) {
      harness.manager.answerPagePrompt(windowId, {
        promptId,
        accepted: true,
        text: windowId,
      });
    }
    await vi.waitFor(() => expect(answers).toEqual([[true, "window-1"]]));
    expect(harness.pagePrompts.at(-1)).toEqual({
      windowId: "window-1",
      kind: "closed",
      registrationId,
      promptId,
    });

    const cancelled = ask();
    harness.manager.answerPagePrompt("window-1", {
      promptId: harness.pagePrompts.at(-1)?.promptId ?? "",
      accepted: false,
      text: "typed",
    });
    await vi.waitFor(() => expect(cancelled).toEqual([[false, ""]]));

    ask();
    view.emit("-cancel-dialogs");
    expect(harness.pagePrompts.at(-1)?.kind).toBe("closed");
  });

  it("renews input only for the current native tab registration", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const source = harness.manager.createNativeCaptureSource(capability);
    if (source === null) throw new Error("expected native capture source");
    const failures: string[] = [];
    source.start(
      { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
      {
        frame: () => undefined,
        drawState: () => undefined,
        failed: (reason) => failures.push(reason),
      },
    );
    await vi.waitFor(() =>
      expect(
        view.debugger.commands.filter(
          (command) => command.method === "Page.startScreencast",
        ),
      ).toHaveLength(1),
    );

    harness.manager.resetNativeTabInput({
      ...capability,
      registrationId: "stale-native-tab-registration",
    });
    expect(
      view.debugger.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ),
    ).toHaveLength(1);

    harness.manager.resetNativeTabInput(capability);
    await vi.waitFor(() =>
      expect(
        view.debugger.commands.filter(
          (command) => command.method === "Page.startScreencast",
        ),
      ).toHaveLength(2),
    );
    expect(failures).toEqual([]);
    source.stop();
  });

  it("waits for the renewed full-lease enable before dispatching the next input", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const dispatch = (command: typeof REMOTE_POINTER_MOVE) =>
      harness.manager.dispatchElectronTabCdp({
        refusal: noRefusal,
        ...capability,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command,
      });
    await expect(dispatch(REMOTE_POINTER_MOVE)).resolves.toMatchObject({
      kind: "cdpDispatchPointerEvent",
      ok: true,
    });
    const enableCount = (): number =>
      view.debugger.commands.filter(({ method }) => method === "Page.enable")
        .length;
    expect(enableCount()).toBe(1);
    view.debugger.deferMethod("Page.enable");

    harness.manager.resetNativeTabInput(capability);
    expect(enableCount()).toBe(2);
    const focusDispatch = vi.spyOn(harness.manager.agentFocus, "dispatchInput");
    const nextDispatch = dispatch(REMOTE_POINTER_MOVE);
    // `dispatchElectronTabCdp` runs synchronously to its first await. Since
    // the renewed Page.enable is still deferred, it must not enter focus
    // preparation or send the second move yet.
    expect(focusDispatch).not.toHaveBeenCalled();
    expect(
      view.debugger.commands.filter(
        ({ method, params }) =>
          method === "Input.dispatchMouseEvent" && params.type === "mouseMoved",
      ),
    ).toHaveLength(1);

    view.debugger.resolveDeferredMethod("Page.enable", {});
    await expect(nextDispatch).resolves.toMatchObject({
      kind: "cdpDispatchPointerEvent",
      ok: true,
    });
    expect(
      view.debugger.commands.filter(
        ({ method, params }) =>
          method === "Input.dispatchMouseEvent" && params.type === "mouseMoved",
      ),
    ).toHaveLength(2);
    expect(enableCount()).toBe(2);
  });

  it("notifies the owning renderer when an attached native guest receives focus", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );

    view.emit("focus");

    expect(harness.focusedTiles).toEqual([BASE_TILE_KEY]);
  });

  it("provisions CDP before acceptance and starts navigation only after acceptance", async () => {
    const harness = createHarnessWithOptions({
      requireLoadedTargetForPageCommands: true,
    });
    const provisioned = await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      requestedUrl: "https://example.com/target",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: {
        cookies: [],
        origins: [
          {
            origin: "https://example.com",
            localStorage: [{ name: "token", value: "carried" }],
          },
        ],
        forgetLedgerAcked: 0,
        primaryJar: {
          userId: null,
          unansweredRemovalSites: null,
          unsentRemovalSites: [],
          removalGeneration: 0,
        },
        homePartition: null,
      },
      connectionId: null,
    });

    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    expect(view.loadUrls).toEqual(["about:blank"]);
    expect(view.lifecycle).toEqual([
      "loadURL",
      "Page.enable",
      "Runtime.enable",
      "Network.enable",
      "DOM.enable",
      "Page.setInterceptFileChooserDialog",
      "Page.addScriptToEvaluateOnNewDocument",
    ]);

    await harness.manager.acceptTab(provisioned);
    await view.debugger.until(() =>
      view.lifecycle.includes("Page.removeScriptToEvaluateOnNewDocument"),
    );

    expect(view.loadUrls).toEqual([
      "about:blank",
      "https://example.com/target",
    ]);
    expect(view.lifecycle).toEqual([
      "loadURL",
      "Page.enable",
      "Runtime.enable",
      "Network.enable",
      "DOM.enable",
      "Page.setInterceptFileChooserDialog",
      "Page.addScriptToEvaluateOnNewDocument",
      "loadURL",
      "Page.removeScriptToEvaluateOnNewDocument",
    ]);
    // The seed script was the only reason this tab had a debugger, so the
    // lease that installed it goes when the script does - once the removal
    // the assertion above only saw SENT has come back.
    await view.debugger.until(() => view.debugger.detached);
    expect(view.debugger.attached).toBe(false);
    expect(view.debugger.detached).toBe(true);

    // That detach reset the attachment, so an agent driving the tab later
    // enables the domains again instead of dispatching against a stale one.
    await harness.manager.dispatchElectronTabCdp({
      refusal: noRefusal,
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: provisioned.registrationId,
      target: { kind: "root" },
      sendsFingerPairs: false,
      command: { kind: "cdpGetFrameTree" },
    });

    expect(view.debugger.attached).toBe(true);
    expect(
      view.lifecycle.filter((step) => step === "Page.enable"),
    ).toHaveLength(2);
  });

  /** A tab whose home seeds its site's localStorage. */
  const SEEDED_TAB: BrowserViewEnsureTab = {
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    requestedUrl: "https://example.com/target",
    profile: "primary",
    remoteRoute: false,
    seedStorageState: {
      cookies: [],
      origins: [
        {
          origin: "https://example.com",
          localStorage: [{ name: "token", value: "carried" }],
        },
      ],
      forgetLedgerAcked: 0,
      primaryJar: {
        userId: null,
        unansweredRemovalSites: null,
        unsentRemovalSites: [],
        removalGeneration: 0,
      },
      homePartition: null,
    },
    connectionId: null,
  };

  it("drops a seed's localStorage script before the first navigation when its site was removed after the seed", async () => {
    let siteRemoved = false;
    const harness = createHarnessWithOptions({
      requireLoadedTargetForPageCommands: true,
      seedIsStale: () => siteRemoved,
    });
    const provisioned = await harness.manager.ensureTab("window-1", SEEDED_TAB);
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    expect(view.lifecycle.at(-1)).toBe("Page.addScriptToEvaluateOnNewDocument");

    // The person clears the site before its home accepts the tab.
    siteRemoved = true;
    await harness.manager.acceptTab(provisioned);
    await view.debugger.until(() =>
      view.loadUrls.includes("https://example.com/target"),
    );

    // Gone before the page loads, so it never writes the cleared storage.
    expect(view.lifecycle.slice(-2)).toEqual([
      "Page.removeScriptToEvaluateOnNewDocument",
      "loadURL",
    ]);
  });

  it("drops a seed's localStorage script while its page is still loading once its site is removed", async () => {
    let siteRemoved = false;
    const removalListeners = new Set<() => void>();
    const harness = createHarnessWithOptions({
      requireLoadedTargetForPageCommands: true,
      seedIsStale: () => siteRemoved,
      subscribeSiteRemovals: (listener) => {
        removalListeners.add(listener);
        return () => {
          removalListeners.delete(listener);
        };
      },
    });
    const provisioned = await harness.manager.ensureTab("window-1", SEEDED_TAB);
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    const loading = Promise.withResolvers<void>();
    view.nextLoadURLDeferred = loading;
    await harness.manager.acceptTab(provisioned);
    await view.debugger.until(() =>
      view.loadUrls.includes("https://example.com/target"),
    );

    // The person clears the site while the first response is in flight.
    siteRemoved = true;
    for (const listener of removalListeners) listener();

    // Gone before the page has loaded, so its document never runs it.
    await vi.waitFor(() =>
      expect(view.lifecycle.slice(-2)).toEqual([
        "loadURL",
        "Page.removeScriptToEvaluateOnNewDocument",
      ]),
    );
    loading.resolve();
    await vi.waitFor(() => expect(removalListeners.size).toBe(0));
  });

  it("keeps a tab off its page when its stale seed's script cannot be removed", async () => {
    const harness = createHarnessWithOptions({
      requireLoadedTargetForPageCommands: true,
      seedIsStale: () => true,
    });
    const provisioned = await harness.manager.ensureTab("window-1", SEEDED_TAB);
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    view.debugger.failMethod("Page.removeScriptToEvaluateOnNewDocument");
    const warned = vi.spyOn(log, "warn");
    onTestFinished(() => {
      warned.mockRestore();
    });
    const keptOff = (): boolean =>
      warned.mock.calls.some(
        ([message]) =>
          message ===
          "[browser-view] kept a seeded tab off its page: its stale seed's script could not be removed",
      );

    await harness.manager.acceptTab(provisioned);
    await vi.waitFor(() =>
      expect(
        keptOff() || view.loadUrls.includes("https://example.com/target"),
      ).toBe(true),
    );

    expect(view.loadUrls).not.toContain("https://example.com/target");
  });

  it("attaches on the first agent dispatch and keeps that attachment for the incarnation", async () => {
    const harness = createHarness();
    const nativeKey = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    } as const;
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    await harness.manager.acceptTab(ready);
    const dispatch = () =>
      harness.manager.dispatchElectronTabCdp({
        refusal: noRefusal,
        ...nativeKey,
        registrationId: ready.registrationId,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: { kind: "cdpGetFrameTree" },
      });
    const enableCount = () =>
      view.debugger.commands.filter(({ method }) => method === "Page.enable")
        .length;
    expect(view.debugger.attached).toBe(false);

    await expect(dispatch()).resolves.toMatchObject({ ok: true });

    expect(view.debugger.attached).toBe(true);
    expect(enableCount()).toBe(1);

    // There is no "agent is done" signal on the wire, so the lease the first
    // command took is held for the rest of the incarnation: a second command
    // re-enables nothing, and the attachment survives both the command
    // settling and a navigation that commits under it.
    await expect(dispatch()).resolves.toMatchObject({ ok: true });
    view.emit("did-navigate", {}, "https://example.com/next", 200, "OK");

    expect(view.debugger.attached).toBe(true);
    expect(view.debugger.detached).toBe(false);
    expect(enableCount()).toBe(1);
  });

  it("intercepts the file chooser on a leased tab only while no tile shows it", async () => {
    const harness = createHarness();
    const nativeKey = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    } as const;
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    await harness.manager.acceptTab(ready);
    const interceptions = () =>
      view.debugger.commands
        .filter(({ method }) => method === "Page.setInterceptFileChooserDialog")
        .map(({ params }) => params);

    await harness.manager.dispatchElectronTabCdp({
      refusal: noRefusal,
      ...nativeKey,
      registrationId: ready.registrationId,
      target: { kind: "root" },
      sendsFingerPairs: false,
      command: { kind: "cdpGetFrameTree" },
    });
    expect(interceptions()).toEqual([{ enabled: true }]);
    expect(harness.manager.isWebContentsOnScreen(view.id)).toBe(false);

    expect(
      harness.manager.attachSurface("window-1", {
        ...nativeKey,
        registrationId: ready.registrationId,
        bindingId: "binding-1",
        surface: { ...BASE_KEY, tileInstanceId: "native-tile" },
      }),
    ).toBe(true);
    await view.debugger.until(() => interceptions().length === 2);
    expect(interceptions()).toEqual([{ enabled: true }, { enabled: false }]);
    expect(harness.manager.isWebContentsOnScreen(view.id)).toBe(true);

    expect(
      harness.manager.detachSurface("window-1", {
        ...nativeKey,
        registrationId: ready.registrationId,
        bindingId: "binding-1",
      }),
    ).toBe(true);
    await view.debugger.until(() => interceptions().length === 3);
    expect(interceptions()).toEqual([
      { enabled: true },
      { enabled: false },
      { enabled: true },
    ]);
    expect(harness.manager.isWebContentsOnScreen(view.id)).toBe(false);
    expect(harness.manager.isWebContentsOnScreen(view.id + 9999)).toBe(false);
  });

  it("treats a viewed tile in a window that is not shown as off screen", async () => {
    const harness = createHarness();
    const nativeKey = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    } as const;
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    await harness.manager.acceptTab(ready);
    const interceptions = () =>
      view.debugger.commands
        .filter(({ method }) => method === "Page.setInterceptFileChooserDialog")
        .map(({ params }) => params);

    harness.setWindowShown("window-1", false);
    expect(
      harness.manager.attachSurface("window-1", {
        ...nativeKey,
        registrationId: ready.registrationId,
        bindingId: "binding-1",
        surface: { ...BASE_KEY, tileInstanceId: "native-tile" },
      }),
    ).toBe(true);
    await harness.manager.dispatchElectronTabCdp({
      refusal: noRefusal,
      ...nativeKey,
      registrationId: ready.registrationId,
      target: { kind: "root" },
      sendsFingerPairs: false,
      command: { kind: "cdpGetFrameTree" },
    });

    // The tile holds the tab, so the host-facing report says viewed; the
    // window around it is hidden, so nobody can see it.
    expect(harness.nativeTabStatuses.at(-1)?.viewed).toBe(true);
    expect(harness.manager.isWebContentsOnScreen(view.id)).toBe(false);
    expect(interceptions()).toEqual([{ enabled: true }]);

    harness.setWindowShown("window-1", true);
    await view.debugger.until(() => interceptions().length === 2);
    expect(harness.manager.isWebContentsOnScreen(view.id)).toBe(true);
    expect(interceptions()).toEqual([{ enabled: true }, { enabled: false }]);

    harness.setWindowShown("window-1", false);
    await view.debugger.until(() => interceptions().length === 3);
    expect(harness.manager.isWebContentsOnScreen(view.id)).toBe(false);
    expect(interceptions()).toEqual([
      { enabled: true },
      { enabled: false },
      { enabled: true },
    ]);
    expect(harness.nativeTabStatuses.at(-1)?.viewed).toBe(true);
  });

  async function openOnePopup(harness: Harness): Promise<FakePopupWindow> {
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://opener.example/",
    );
    const handler = view.windowOpenHandler;
    if (handler === null) throw new Error("expected a window-open handler");
    return openPopupThroughHandler(harness, handler, view, {
      url: "https://opener.example/popup",
      frameName: "popup",
      features: "width=400,height=300",
      disposition: "new-window",
    });
  }

  it("reads a visible, restored popup as on screen", async () => {
    const harness = createHarness();
    const popup = await openOnePopup(harness);

    expect(harness.manager.isWebContentsOnScreen(popup.webContents.id)).toBe(
      true,
    );
  });

  it("does not read a minimized popup as on screen", async () => {
    const harness = createHarness();
    const popup = await openOnePopup(harness);

    popup.minimized = true;

    expect(harness.manager.isWebContentsOnScreen(popup.webContents.id)).toBe(
      false,
    );
  });

  it("does not read a hidden popup as on screen", async () => {
    const harness = createHarness();
    const popup = await openOnePopup(harness);

    popup.visible = false;

    expect(harness.manager.isWebContentsOnScreen(popup.webContents.id)).toBe(
      false,
    );
  });

  it("reads a popup as on screen again once it is restored", async () => {
    const harness = createHarness();
    const popup = await openOnePopup(harness);
    popup.minimized = true;
    popup.visible = false;
    expect(harness.manager.isWebContentsOnScreen(popup.webContents.id)).toBe(
      false,
    );

    popup.minimized = false;
    popup.visible = true;

    expect(harness.manager.isWebContentsOnScreen(popup.webContents.id)).toBe(
      true,
    );
  });

  it("does not read a destroyed popup or an unknown WebContents as on screen", async () => {
    const harness = createHarness();
    const popup = await openOnePopup(harness);
    const popupId = popup.webContents.id;
    expect(harness.manager.isWebContentsOnScreen(popupId)).toBe(true);

    popup.destroyed = true;

    expect(harness.manager.isWebContentsOnScreen(popupId)).toBe(false);
    expect(harness.manager.isWebContentsOnScreen(987654)).toBe(false);
  });

  it("refuses a dangerous download from a minimized popup and holds it once restored", async () => {
    const harness = createHarness();
    const popup = await openOnePopup(harness);
    const confirmCalls: MainConfirmation[] = [];
    const changes: BrowserSessionDownloadChange[] = [];
    const downloads = new BrowserViewDownloads({
      downloadsDirectory: () => "downloads-root",
      files: {
        publish: async () => "published",
        remove: async () => undefined,
        removeSync: () => undefined,
      },
      confirm: (confirmation) => {
        confirmCalls.push(confirmation);
        return new Promise<boolean>(() => undefined);
      },
      isOnScreen: (webContentsId) =>
        harness.manager.isWebContentsOnScreen(webContentsId),
      emit: (change) => {
        changes.push(change);
      },
    });
    const downloadContents = {
      id: popup.webContents.id,
      getURL: () => "https://opener.example/popup",
      once: (event: "destroyed", listener: () => void) => {
        popup.webContents.once(event, listener);
      },
      removeListener: (event: "destroyed", listener: () => void) => {
        popup.webContents.removeListener(event, listener);
      },
    };
    const startSetup = (): FakeDownloadItem => {
      const item = new FakeDownloadItem("setup.exe");
      downloads.handle(item, downloadContents);
      return item;
    };

    popup.minimized = true;
    const refused = startSetup();
    expect(refused.cancelCalls).toBe(1);
    expect(refused.savePath).toBe("");
    expect(confirmCalls).toHaveLength(0);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      state: "cancelled",
      dangerType: ".exe",
    });

    popup.minimized = false;
    const held = startSetup();
    expect(held.cancelCalls).toBe(0);
    expect(held.savePath).not.toBe("");
    expect(confirmCalls).toHaveLength(1);
    expect(changes.at(-1)).toMatchObject({
      state: "prompting",
      dangerType: ".exe",
    });
  });

  function downloadChangeFor(
    webContentsId: number,
  ): BrowserSessionDownloadChange {
    return {
      webContentsId,
      downloadId: `download-${webContentsId}`,
      url: "https://opener.example/file.txt",
      filename: "file.txt",
      mimeType: "text/plain",
      totalBytes: 100,
      receivedBytes: 40,
      state: "progressing",
      savePath: null,
      dangerType: null,
      canCancel: true,
    };
  }

  it("sends a normal guest's download change to its own tile", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://opener.example/",
    );

    harness.emitDownload(downloadChangeFor(view.id));

    expect(harness.downloadWindowIds).toEqual(["window-1"]);
    expect(harness.downloads).toEqual([
      expect.objectContaining({
        ...BASE_TILE_KEY,
        downloadId: `download-${view.id}`,
        state: "progressing",
        receivedBytes: 40,
        canCancel: true,
      }),
    ]);
  });

  it("routes a popup's download change to the tile it was opened from", async () => {
    const harness = createHarness();
    const popup = await openOnePopup(harness);

    harness.emitDownload(downloadChangeFor(popup.webContents.id));

    expect(harness.downloadWindowIds).toEqual(["window-1"]);
    expect(harness.downloads).toEqual([
      expect.objectContaining({
        ...BASE_TILE_KEY,
        downloadId: `download-${popup.webContents.id}`,
        url: "https://opener.example/file.txt",
        filename: "file.txt",
        state: "progressing",
        totalBytes: 100,
        receivedBytes: 40,
        canCancel: true,
      }),
    ]);
  });

  it("drops a download change for a popup that has closed", async () => {
    const harness = createHarness();
    const popup = await openOnePopup(harness);
    const popupId = popup.webContents.id;
    harness.emitDownload(downloadChangeFor(popupId));
    expect(harness.downloads).toHaveLength(1);

    popup.emit("closed");
    // A download that never reported while the popup was open has no tile.
    harness.emitDownload({
      ...downloadChangeFor(popupId),
      downloadId: "download-started-after-close",
    });

    expect(harness.downloads).toHaveLength(1);
  });

  it("keeps routing a popup download to its opener's tile after the popup closes, until the download settles", async () => {
    const harness = createHarness();
    const popup = await openOnePopup(harness);
    const popupId = popup.webContents.id;
    const base = downloadChangeFor(popupId);

    harness.emitDownload(base);
    popup.emit("closed");
    harness.emitDownload({ ...base, receivedBytes: 70 });
    harness.emitDownload({
      ...base,
      state: "completed",
      receivedBytes: 100,
      canCancel: false,
    });

    expect(harness.downloadWindowIds).toEqual([
      "window-1",
      "window-1",
      "window-1",
    ]);
    expect(harness.downloads).toEqual([
      expect.objectContaining({
        ...BASE_TILE_KEY,
        downloadId: base.downloadId,
        state: "progressing",
        canCancel: true,
      }),
      expect.objectContaining({
        ...BASE_TILE_KEY,
        downloadId: base.downloadId,
        state: "progressing",
        receivedBytes: 70,
      }),
      expect.objectContaining({
        ...BASE_TILE_KEY,
        downloadId: base.downloadId,
        state: "completed",
        receivedBytes: 100,
        canCancel: false,
      }),
    ]);

    // Settled: the association is gone.
    harness.emitDownload({ ...base, receivedBytes: 90 });
    expect(harness.downloads).toHaveLength(3);
  });

  it("keeps routing an interrupted popup download until its final report", async () => {
    const harness = createHarness();
    const popup = await openOnePopup(harness);
    const base = downloadChangeFor(popup.webContents.id);

    harness.emitDownload(base);
    popup.emit("closed");
    // Interrupted but still cancellable (it can resume): not the last report.
    harness.emitDownload({ ...base, state: "interrupted", canCancel: true });
    harness.emitDownload({ ...base, state: "interrupted", canCancel: false });

    expect(harness.downloads.map((change) => change.state)).toEqual([
      "progressing",
      "interrupted",
      "interrupted",
    ]);
    expect(harness.downloads.map((change) => change.canCancel)).toEqual([
      true,
      true,
      false,
    ]);
    expect(harness.downloadWindowIds).toEqual([
      "window-1",
      "window-1",
      "window-1",
    ]);

    harness.emitDownload({ ...base, receivedBytes: 90 });
    expect(harness.downloads).toHaveLength(3);
  });

  it("drops a download change for an unknown WebContents", () => {
    const harness = createHarness();

    harness.emitDownload(downloadChangeFor(987654));

    expect(harness.downloads).toEqual([]);
  });

  it("sends nothing on an unleased tab's navigation, and recovers a leased one", async () => {
    const harness = createHarness();
    const nativeKey = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    } as const;
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    await harness.manager.acceptTab(ready);

    view.emit("did-navigate", {}, "https://example.com/one", 200, "OK");

    // Navigation recovery is for a tab something is driving - never an attach
    // of its own.
    expect(view.debugger.attached).toBe(false);
    expect(view.debugger.commands).toEqual([]);

    await harness.manager.dispatchElectronTabCdp({
      refusal: noRefusal,
      ...nativeKey,
      registrationId: ready.registrationId,
      target: { kind: "root" },
      sendsFingerPairs: false,
      command: { kind: "cdpGetFrameTree" },
    });
    view.debugger.emitDetach("target closed");
    expect(view.debugger.attached).toBe(false);

    view.emit("did-navigate", {}, "https://example.com/two", 200, "OK");
    await view.debugger.until(
      () =>
        view.debugger.commands.filter(({ method }) => method === "Page.enable")
          .length === 2,
    );

    expect(view.debugger.attached).toBe(true);
    expect(
      view.debugger.commands.filter(({ method }) => method === "Page.enable"),
    ).toHaveLength(2);
  });

  it("re-ensures an unleased tab without attaching a debugger or closing its guest", async () => {
    const harness = createHarness();
    const input = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    } as const;
    const ready = await harness.manager.ensureTab("window-1", input);
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    await harness.manager.acceptTab(ready);

    // `restoreExistingNativeTab` recovers the domains for a lease holder; with
    // no holder it must neither attach nor read the recovery as a failure and
    // re-mint the guest.
    await expect(harness.manager.ensureTab("window-1", input)).resolves.toEqual(
      ready,
    );

    expect(harness.guests).toHaveLength(1);
    expect(harness.releasedRendererGuests).toEqual([]);
    expect(view.debugger.attached).toBe(false);
    expect(view.debugger.commands).toEqual([]);
  });

  it("keeps the host's intended URL when the guest's birth about:blank commits before acceptance", async () => {
    const harness = createHarness();
    const provisioned = await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      requestedUrl: "https://example.com/target",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");

    // The renderer-owned guest is born at about:blank; that birth navigation
    // commits on the entry's own did-navigate listener before the host accepts
    // the tab. It must NOT overwrite the intended initial URL, or the accepted
    // navigation would load about:blank and the tile would hang forever.
    view.emit("did-navigate", {}, "about:blank", 200, "OK");

    await harness.manager.acceptTab(provisioned);

    expect(view.loadUrls).toEqual([
      "about:blank",
      "https://example.com/target",
    ]);
  });

  it("provisions a tab with nothing to seed without attaching a debugger", async () => {
    const harness = createHarness();
    const ensure = harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");

    await expect(ensure).resolves.toMatchObject({
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    });
    expect(view.debugger.attached).toBe(false);
    expect(view.debugger.commands).toEqual([]);
  });

  it("reattaches an existing native guest after its debugger detaches", async () => {
    const harness = createHarness();
    const input = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    } as const;
    const ready = await harness.manager.ensureTab("window-1", input);
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    await harness.manager.acceptTab(ready);
    // An agent command is what attaches this tab's debugger, and its lease is
    // what makes a later detach worth recovering from.
    await harness.manager.dispatchElectronTabCdp({
      refusal: noRefusal,
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: ready.registrationId,
      target: { kind: "root" },
      sendsFingerPairs: false,
      command: { kind: "cdpGetFrameTree" },
    });

    view.emit("did-navigate", {}, "https://example.com/next", 200, "OK");
    view.debugger.emitDetach("target closed");

    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: ready.registrationId,
    });
    await expect(harness.manager.ensureTab("window-1", input)).resolves.toEqual(
      ready,
    );
    expect(harness.guests).toHaveLength(1);
    expect(view.debugger.isAttached()).toBe(true);
    expect(
      view.debugger.commands.filter(
        ({ method, sessionId }) =>
          method === "Page.enable" && sessionId === undefined,
      ),
    ).toHaveLength(2);
  });

  it("reattaches before the next CDP command after debugger detach", async () => {
    const harness = createHarness();
    const nativeKey = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    } as const;
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    const dispatch = () =>
      harness.manager.dispatchElectronTabCdp({
        refusal: noRefusal,
        ...nativeKey,
        registrationId: ready.registrationId,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: { kind: "cdpGetFrameTree" },
      });
    await expect(dispatch()).resolves.toMatchObject({
      kind: "cdpGetFrameTree",
      ok: true,
    });
    view.debugger.emitDetach("target closed");

    await expect(dispatch()).resolves.toMatchObject({
      kind: "cdpGetFrameTree",
      ok: true,
    });
    expect(
      view.debugger.commands.filter(
        ({ method, sessionId }) =>
          method === "Page.enable" && sessionId === undefined,
      ),
    ).toHaveLength(2);
  });

  // Root cause C: guests had no navigation policy at all - `installNavigationGuard`
  // covers the app shell only, so `file:`, `javascript:`, `data:` and the
  // `traycer:` app scheme were reachable from a tile. Both doors are pinned:
  // what this process is ASKED to navigate to, and what the page tries itself.
  it.each([
    ["javascript", "javascript:fetch('https://attacker.test')"],
    ["data", "data:text/html,<script>1</script>"],
    ["custom scheme", "traycer://internal/settings"],
    ["malformed", "https://["],
  ])(
    "refuses a %s control-action navigation without touching the guest",
    async (_label, url) => {
      const harness = createHarness();
      const nativeKey = {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "tab-1",
      } as const;
      const ready = await harness.manager.ensureTab("window-1", {
        ...nativeKey,
        requestedUrl: "https://example.com/",
        profile: "primary",
        remoteRoute: false,
        seedStorageState: null,
        connectionId: null,
      });
      await harness.manager.acceptTab(ready);
      const view = harness.guests[0];
      if (view === undefined) throw new Error("expected native guest");
      const loadedBefore = [...view.loadUrls];
      const statusesBefore = harness.nativeTabStatuses.length;

      await expect(
        harness.manager.controlElectronTab("window-1", {
          ...nativeKey,
          registrationId: ready.registrationId,
          action: { kind: "navigate", url },
          origin: "app",
        }),
      ).rejects.toThrow("http, https or about:blank");

      expect(view.loadUrls).toEqual(loadedBefore);
      // A refusal is not a load: the tab emits no status for it.
      expect(harness.nativeTabStatuses).toHaveLength(statusesBefore);
    },
  );

  it("loads a file:// URL the host asks for - the local-HTML preview flow", async () => {
    const harness = createHarness();
    const nativeKey = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    } as const;
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(ready);
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");

    await harness.manager.controlElectronTab("window-1", {
      ...nativeKey,
      registrationId: ready.registrationId,
      action: { kind: "navigate", url: "file:///tmp/modal.html" },
      origin: "app",
    });

    expect(view.loadUrls).toContain("file:///tmp/modal.html");
  });

  it.each([
    ["tileChrome", { kind: "navigate", url: "https://example.com/next" }, true],
    ["tileChrome", { kind: "reload" }, true],
    ["tileChrome", { kind: "goBack" }, true],
    ["tileChrome", { kind: "goForward" }, true],
    ["app", { kind: "navigate", url: "https://example.com/next" }, false],
  ] as const)(
    "reports a %s %o commit's userActivated as %s",
    async (origin, action, userActivated) => {
      const harness = createHarness();
      const nativeKey = {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "tab-1",
      } as const;
      const ready = await harness.manager.ensureTab("window-1", {
        ...nativeKey,
        requestedUrl: "https://example.com/",
        profile: "primary",
        remoteRoute: false,
        seedStorageState: null,
        connectionId: null,
      });
      await harness.manager.acceptTab(ready);
      const view = harness.guests[0];
      if (view === undefined) throw new Error("expected native guest");
      view.emit("did-navigate", {}, "https://example.com/", 200, "OK");

      await harness.manager.controlElectronTab("window-1", {
        ...nativeKey,
        registrationId: ready.registrationId,
        action,
        origin,
      });
      view.emit(
        "did-start-navigation",
        {},
        "https://example.com/next",
        false,
        true,
        1,
        2,
      );
      view.emit("did-navigate", {}, "https://example.com/next", 200, "OK");

      expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
        url: "https://example.com/next",
        userActivated,
      });
      expect(
        harness.nativeTabStatuses.filter((status) => status.userActivated),
      ).toHaveLength(userActivated ? 1 : 0);
    },
  );

  it.each(["the menu's reload", "a typed address"])(
    "settles on the page that keeps the person on it against %s",
    async (how) => {
      const harness = createHarness();
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_KEY,
        "https://example.com/form",
      );
      if (how === "the menu's reload") {
        harness.manager.reloadBrowserTab(view.id, false);
      } else {
        await harness.manager.controlElectronTab("window-1", {
          ...capability,
          action: { kind: "navigate", url: "https://next.example/" },
          origin: "tileChrome",
        });
      }
      expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
        status: "loading",
      });

      view.emit("will-prevent-unload", {});

      expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
        status: "ready",
        url: "https://example.com/form",
      });
    },
  );

  describe("an address typed in a tab whose home holds saved logins", () => {
    const TYPED = "https://typed.example/inbox";

    async function typeAddress(url: string, origin: "tileChrome" | "app") {
      const harness = createHarness();
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_KEY,
        "https://example.com/",
      );
      const answer = Promise.withResolvers<BrowserViewEnsureTab | null>();
      const later = Promise.withResolvers<BrowserViewEnsureTab | null>();
      const asked: unknown[] = [];
      harness.manager.onTypedAddress((tab, address) => {
        asked.push({ tab, address });
        return asked.length === 1 ? answer.promise : later.promise;
      });
      const seededBefore = harness.seededWebContents.length;
      await harness.manager.controlElectronTab("window-1", {
        ...capability,
        action: { kind: "navigate", url },
        origin,
      });
      return {
        harness,
        capability,
        view,
        asked,
        answer,
        later,
        seeded: () => harness.seededWebContents.length - seededBefore,
      };
    }

    function loginsFor(url: string): BrowserViewEnsureTab {
      return {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "tab-1",
        requestedUrl: url,
        profile: "primary",
        remoteRoute: true,
        seedStorageState: null,
        connectionId: "connection-1",
      };
    }

    it("loads once its logins are in the jar, still as the person's own navigation", async () => {
      const tab = await typeAddress(TYPED, "tileChrome");
      expect(tab.asked).toEqual([{ tab: tab.capability, address: TYPED }]);
      expect(tab.harness.nativeTabStatuses.at(-1)).toMatchObject({
        status: "loading",
      });
      const landed = tab.harness.holdNextGuestSeed();
      tab.answer.resolve(loginsFor(TYPED));
      await tab.harness.until(() => tab.seeded() === 1);
      expect(tab.view.loadUrls).not.toContain(TYPED);

      // Longer than the person's own input counts for by itself.
      const clock = vi
        .spyOn(performance, "now")
        .mockReturnValue(
          performance.now() + 2 * BROWSER_VIEW_POPUP_GESTURE_WINDOW_MS,
        );
      try {
        landed.resolve();
        await vi.waitFor(() => expect(tab.view.loadUrls).toContain(TYPED));
        tab.view.emit("did-start-navigation", {}, TYPED, false, true, 1, 2);
        tab.view.emit("did-navigate", {}, TYPED, 200, "OK");
      } finally {
        clock.mockRestore();
      }
      expect(tab.harness.nativeTabStatuses.at(-1)).toMatchObject({
        url: TYPED,
        userActivated: true,
        status: "ready",
      });
    });

    it("loads without a login when none came", async () => {
      const tab = await typeAddress(TYPED, "tileChrome");
      tab.answer.resolve(null);
      await vi.waitFor(() => expect(tab.view.loadUrls).toContain(TYPED));
      expect(tab.seeded()).toBe(0);
    });

    it.each(["stopped", "replaced", "reloaded over"])(
      "never loads an address the person %s while it waited, nor writes its login",
      async (how) => {
        const tab = await typeAddress(TYPED, "tileChrome");
        if (how === "reloaded over") {
          const typed = tab.harness.nativeTabStatuses.at(-1);
          tab.harness.manager.reloadBrowserTab(tab.view.id, false);
          expect(
            tab.harness.nativeTabStatuses.at(-1)?.navigationAttempt,
          ).toBeGreaterThan(typed?.navigationAttempt ?? Infinity);
        }
        if (how === "stopped") {
          await tab.harness.manager.controlElectronTab("window-1", {
            ...tab.capability,
            action: { kind: "stop" },
            origin: "tileChrome",
          });
          expect(tab.harness.nativeTabStatuses.at(-1)).toMatchObject({
            status: "ready",
            url: "https://example.com/",
          });
        }
        const next = "https://next.example/";
        await tab.harness.manager.controlElectronTab("window-1", {
          ...tab.capability,
          action: { kind: "navigate", url: next },
          origin: "tileChrome",
        });

        // In the order asked, so the first address's turn is over by the
        // time the second one loads.
        tab.answer.resolve(loginsFor(TYPED));
        tab.later.resolve(null);
        await vi.waitFor(() => expect(tab.view.loadUrls).toContain(next));

        expect(tab.view.loadUrls).not.toContain(TYPED);
        expect(tab.seeded()).toBe(0);
      },
    );

    it("no longer wants a login that is still queued for the jar once the person stops the load", async () => {
      const tab = await typeAddress(TYPED, "tileChrome");
      const landed = tab.harness.holdNextGuestSeed();
      tab.answer.resolve(loginsFor(TYPED));
      await tab.harness.until(() => tab.seeded() === 1);
      const isWanted = tab.harness.seedsWanted.at(-1);
      expect(isWanted?.()).toBe(true);

      await tab.harness.manager.controlElectronTab("window-1", {
        ...tab.capability,
        action: { kind: "stop" },
        origin: "tileChrome",
      });

      expect(isWanted?.()).toBe(false);
      landed.resolve();
    });

    it.each([
      ["the person's own, though the page still shown moved on", false],
      ["no longer the person's once a relayed command drove the page", true],
    ])("loads as %s while it waited", async (_label, isDriven) => {
      const tab = await typeAddress(TYPED, "tileChrome");
      const commit = (url: string): boolean | undefined => {
        tab.view.emit("did-start-navigation", {}, url, false, true, 1, 2);
        tab.view.emit("did-navigate", {}, url, 200, "OK");
        return tab.harness.nativeTabStatuses.at(-1)?.userActivated;
      };
      if (isDriven) {
        await tab.harness.manager.dispatchElectronTabCdp({
          refusal: noRefusal,
          ...tab.capability,
          target: { kind: "root" },
          sendsFingerPairs: false,
          command: REMOTE_POINTER_PRESS,
        });
      }
      expect(commit("https://example.com/moved")).toBe(false);

      tab.answer.resolve(null);
      await vi.waitFor(() => expect(tab.view.loadUrls).toContain(TYPED));

      expect(commit(TYPED)).toBe(!isDriven);
    });

    it("goes on loading while it waits, though the page still shown moves on", async () => {
      const tab = await typeAddress(TYPED, "tileChrome");
      const moved = "https://example.com/moved";
      tab.view.emit("did-start-navigation", {}, moved, false, true, 1, 2);
      tab.view.emit("did-navigate", {}, moved, 200, "OK");
      tab.view.emit("did-stop-loading");
      expect(tab.harness.nativeTabStatuses.at(-1)).toMatchObject({
        status: "loading",
      });

      await tab.harness.manager.controlElectronTab("window-1", {
        ...tab.capability,
        action: { kind: "stop" },
        origin: "tileChrome",
      });

      expect(tab.harness.nativeTabStatuses.at(-1)).toMatchObject({
        status: "ready",
        url: moved,
      });
    });

    it.each([
      ["the site the tab is on", "https://www.example.com/next", "tileChrome"],
      ["a page with no site", "about:blank", "tileChrome"],
      ["an address the app asks for", TYPED, "app"],
    ] as const)("does not ask for %s", async (_label, url, origin) => {
      const tab = await typeAddress(url, origin);
      expect(tab.asked).toEqual([]);
      expect(tab.view.loadUrls).toContain(url);
    });
  });

  it("reports a tileChrome navigate unmarked while remote debugging is on", async () => {
    const harness = createHarnessWithOptions({ remoteDebuggingOn: true });
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );

    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "navigate", url: "https://example.com/next" },
      origin: "tileChrome",
    });
    view.emit(
      "did-start-navigation",
      {},
      "https://example.com/next",
      false,
      true,
      1,
      2,
    );
    view.emit("did-navigate", {}, "https://example.com/next", 200, "OK");

    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      url: "https://example.com/next",
      userActivated: false,
    });
  });

  describe("a command from anywhere but the person after their press", () => {
    async function pressThenRelay(
      command: BrowserCdpCommand | "appNavigate" | null,
    ) {
      const harness = createHarness();
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_KEY,
        "https://example.com/",
      );
      // The press is read exactly as the person's: the reading itself is
      // the agent focus guard's (`takePress`), tested with it.
      vi.spyOn(harness.manager.agentFocus, "takePress").mockReturnValueOnce({
        injected: false,
        sender: "person",
      });
      view.emit(
        "before-mouse-event",
        { preventDefault: () => undefined },
        { type: "mouseDown", x: 1, y: 2, button: "left" },
      );
      if (command === "appNavigate") {
        await harness.manager.controlElectronTab("window-1", {
          ...capability,
          action: { kind: "navigate", url: "https://example.com/next" },
          origin: "app",
        });
      } else if (command !== null) {
        await harness.manager.dispatchElectronTabCdp({
          refusal: noRefusal,
          ...capability,
          target: { kind: "root" },
          sendsFingerPairs: false,
          command,
        });
      }
      view.emit(
        "did-start-navigation",
        {},
        "https://example.com/next",
        false,
        true,
        1,
        2,
      );
      view.emit("did-navigate", {}, "https://example.com/next", 200, "OK");
      return harness.nativeTabStatuses.at(-1)?.userActivated;
    }

    it("marks the commit when nothing was relayed", async () => {
      await expect(pressThenRelay(null)).resolves.toBe(true);
    });

    it("leaves the commit unmarked after a relayed click", async () => {
      await expect(pressThenRelay(REMOTE_POINTER_PRESS)).resolves.toBe(false);
    });

    it("leaves the commit unmarked after a relayed navigation", async () => {
      await expect(
        pressThenRelay({ kind: "cdpNavigate", url: "https://example.com/x" }),
      ).resolves.toBe(false);
    });

    it("leaves the commit unmarked after an app-origin navigate", async () => {
      await expect(pressThenRelay("appNavigate")).resolves.toBe(false);
    });

    it("keeps the mark across a command that only reads", async () => {
      await expect(pressThenRelay({ kind: "cdpGetFrameTree" })).resolves.toBe(
        true,
      );
    });
  });

  it("refuses file:// for a tab owned by a NON-co-located host, but still allows http", async () => {
    // This desktop is "local-desktop"; the tab is owned by "host-1" (remote).
    const harness = createHarnessWithOptions({ localHostId: "local-desktop" });
    const nativeKey = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    } as const;
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(ready);
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    const loadedBefore = [...view.loadUrls];
    const statusesBefore = harness.nativeTabStatuses.length;

    await expect(
      harness.manager.controlElectronTab("window-1", {
        ...nativeKey,
        registrationId: ready.registrationId,
        action: { kind: "navigate", url: "file:///etc/passwd" },
        origin: "app",
      }),
    ).rejects.toThrow("http, https or about:blank");
    expect(view.loadUrls).toEqual(loadedBefore);
    expect(harness.nativeTabStatuses).toHaveLength(statusesBefore);

    // http stays reachable for a remote-owned tab; only file:// is gated.
    await harness.manager.controlElectronTab("window-1", {
      ...nativeKey,
      registrationId: ready.registrationId,
      action: { kind: "navigate", url: "https://example.com/next" },
      origin: "app",
    });
    expect(view.loadUrls).toContain("https://example.com/next");
  });

  it.each([
    ["file", "file:///etc/passwd"],
    ["javascript", "javascript:fetch('https://attacker.test')"],
  ])("prevents a page-initiated %s navigation", async (_label, url) => {
    const harness = createHarness();
    const ready = await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(ready);
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    let prevented = 0;
    const event = {
      preventDefault: (): void => {
        prevented += 1;
      },
    };

    view.emit("will-navigate", event, url);
    expect(prevented).toBe(1);

    view.emit("will-navigate", event, "https://example.com/next");
    expect(prevented).toBe(1);
  });

  it("refuses a cdpNavigate to a scheme a guest may not navigate to", async () => {
    const harness = createHarness();
    const nativeKey = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    } as const;
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(ready);
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");

    // The quietest door: `cdpNavigate` reaches `Page.navigate` directly, so it
    // sees neither `navigate()` nor `will-navigate`.
    await expect(
      harness.manager.dispatchElectronTabCdp({
        refusal: noRefusal,
        ...nativeKey,
        registrationId: ready.registrationId,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: { kind: "cdpNavigate", url: "file:///etc/passwd" },
      }),
    ).resolves.toMatchObject({
      kind: "cdpNavigate",
      ok: false,
      error: { kind: "cdp_error" },
    });
    expect(
      view.debugger.commands.filter(({ method }) => method === "Page.navigate"),
    ).toEqual([]);

    // And an allowed one still reaches CDP, so the gate is a scheme check and
    // not a disabled command.
    await harness.manager.dispatchElectronTabCdp({
      refusal: noRefusal,
      ...nativeKey,
      registrationId: ready.registrationId,
      target: { kind: "root" },
      sendsFingerPairs: false,
      command: { kind: "cdpNavigate", url: "https://example.com/next" },
    });
    expect(
      view.debugger.commands.filter(({ method }) => method === "Page.navigate"),
    ).toMatchObject([{ params: { url: "https://example.com/next" } }]);
  });

  it("denies a window.open to a scheme a guest may not navigate to", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/",
    );
    const open = view.windowOpenHandler;
    if (open === undefined || open === null) {
      throw new Error("expected a window-open handler");
    }

    expect(
      open({
        url: "file:///etc/passwd",
        frameName: "_blank",
        features: "",
        disposition: "foreground-tab",
      }),
    ).toEqual({ action: "deny" });
    // Denied, and it did not become a tile either: both outcomes of this
    // handler carry the target onward, so the gate has to sit ahead of both.
    expect(harness.openTileRequests).toEqual([]);

    // A relative open still resolves against the opener and is allowed.
    open({
      url: "/next",
      frameName: "_blank",
      features: "",
      disposition: "foreground-tab",
    });
    expect(harness.openTileRequests).toEqual([
      {
        ...BASE_TILE_KEY,
        url: "https://example.com/next",
        disposition: "foreground",
        openerHadUserGesture: false,
      },
    ]);
  });
  it("guards a popup's own navigation and window.open", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/",
    );
    const handler = view.windowOpenHandler;
    if (handler === null) throw new Error("expected a window-open handler");
    const popup = openPopupThroughHandler(harness, handler, view, {
      url: "https://example.com/popup",
      frameName: "popup",
      features: "width=400,height=300",
      disposition: "new-window",
    });

    // A popup shares the opener's jar, so `window.open()` then
    // `location = "file:///..."` would otherwise walk around every gate.
    let prevented = 0;
    popup.webContents.emit(
      "will-navigate",
      {
        preventDefault: (): void => {
          prevented += 1;
        },
      },
      "file:///etc/passwd",
    );
    expect(prevented).toBe(1);
    expect(
      popup.webContents.windowOpenHandler?.({
        url: "file:///etc/passwd",
        frameName: "_blank",
        features: "",
        disposition: "foreground-tab",
      }),
    ).toEqual({ action: "deny" });
    expect(harness.openTileRequests).toEqual([]);
  });

  it("controls an unbound tab through its native identity", async () => {
    const harness = createHarness();
    const nativeKey = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    } as const;
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    await harness.manager.acceptTab(ready);
    view.canGoBackValue = true;
    view.canGoForwardValue = true;

    await expect(
      harness.manager.controlElectronTab("window-1", {
        ...nativeKey,
        registrationId: ready.registrationId,
        action: { kind: "navigate", url: "https://example.com/next" },
        origin: "app",
      }),
    ).resolves.toBe(true);
    await expect(
      harness.manager.controlElectronTab("window-1", {
        ...nativeKey,
        registrationId: ready.registrationId,
        action: { kind: "reload" },
        origin: "app",
      }),
    ).resolves.toBe(true);
    await harness.manager.controlElectronTab("window-1", {
      ...nativeKey,
      registrationId: ready.registrationId,
      action: { kind: "goBack" },
      origin: "app",
    });
    await harness.manager.controlElectronTab("window-1", {
      ...nativeKey,
      registrationId: ready.registrationId,
      action: { kind: "goForward" },
      origin: "app",
    });
    await harness.manager.controlElectronTab("window-1", {
      ...nativeKey,
      registrationId: ready.registrationId,
      action: { kind: "zoomIn" },
      origin: "app",
    });
    await harness.manager.controlElectronTab("window-1", {
      ...nativeKey,
      registrationId: ready.registrationId,
      action: { kind: "zoomOut" },
      origin: "app",
    });
    await harness.manager.controlElectronTab("window-1", {
      ...nativeKey,
      registrationId: ready.registrationId,
      action: { kind: "resetZoom" },
      origin: "app",
    });
    await harness.manager.controlElectronTab("window-1", {
      ...nativeKey,
      registrationId: ready.registrationId,
      action: { kind: "openDevTools" },
      origin: "app",
    });
    expect(view.loadUrls).toEqual([
      "about:blank",
      "https://example.com/",
      "https://example.com/next",
    ]);
    expect(view.reloadCalls).toBe(1);
    expect(view.goBackCalls).toBe(1);
    expect(view.goForwardCalls).toBe(1);
    expect(view.zoomFactor).toBe(1);
    expect(view.openDevToolsCalls).toHaveLength(1);

    await expect(
      harness.manager.controlElectronTab("window-1", {
        ...nativeKey,
        tabId: "missing-tab",
        registrationId: ready.registrationId,
        action: { kind: "reload" },
        origin: "app",
      }),
    ).resolves.toBe(false);
  });

  it("rejects stale native capabilities before any post-ready mutation", async () => {
    const harness = createHarness();
    const nativeKey = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    } as const;
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    const surface = {
      ...BASE_KEY,
      tileInstanceId: "native-tile",
    };

    expect(
      harness.manager.attachSurface("window-1", {
        ...nativeKey,
        registrationId: "stale-registration",
        bindingId: "binding-1",
        surface,
      }),
    ).toBe(false);

    await expect(
      harness.manager.controlElectronTab("window-1", {
        ...nativeKey,
        registrationId: "stale-registration",
        action: { kind: "reload" },
        origin: "app",
      }),
    ).resolves.toBe(false);
    expect(view.reloadCalls).toBe(0);

    await expect(
      harness.manager.startPipCapture(
        "window-1",
        {
          ...nativeKey,
          registrationId: "stale-registration",
          maxWidth: 640,
          maxHeight: 360,
          quality: 75,
        },
        () => undefined,
      ),
    ).resolves.toBe(false);
    expect(view.lifecycle).not.toContain("capturePage");

    expect(
      harness.manager.attachSurface("window-1", {
        ...nativeKey,
        registrationId: ready.registrationId,
        bindingId: "binding-1",
        surface,
      }),
    ).toBe(true);
    expect(
      harness.manager.detachSurface("window-1", {
        ...nativeKey,
        registrationId: "stale-registration",
        bindingId: "binding-1",
      }),
    ).toBe(false);
    expect(
      harness.manager.detachSurface("window-1", {
        ...nativeKey,
        registrationId: ready.registrationId,
        bindingId: "binding-1",
      }),
    ).toBe(true);
  });

  // The cross-window ensure (OSS ticket 11, "Show here") RE-HOMES the tab: a
  // renderer-owned guest cannot leave the window whose DOM mounted it, so the
  // old window's guest is closed and a fresh one is born in the new window
  // under a new registrationId. The status emission names window-2 from then
  // on, and the replacement guest is the one `dispose()` closes.
  it("re-homes the lifecycle notification lease on authoritative ensure by replacing the guest", async () => {
    const harness = createHarness();
    const nativeKey = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    } as const;
    const ensureInput = {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    } as const;
    const ready = await harness.manager.ensureTab("window-1", ensureInput);
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    await harness.manager.acceptTab(ready);

    const transferred = await harness.manager.ensureTab(
      "window-2",
      ensureInput,
    );
    expect(transferred.registrationId).not.toBe(ready.registrationId);
    expect(view.closeCalls).toBe(1);
    const replacement = harness.guests[1];
    if (replacement === undefined) throw new Error("expected replacement");
    expect(replacement.closeCalls).toBe(0);
    harness.nativeTabStatusWindowIds.length = 0;

    expect(
      harness.manager.attachSurface("window-2", {
        ...nativeKey,
        registrationId: transferred.registrationId,
        bindingId: "binding-2",
        surface: {
          ...BASE_KEY,
          tileInstanceId: "native-tile-window-2",
        },
      }),
    ).toBe(true);
    expect(harness.nativeTabStatusWindowIds.at(-1)).toBe("window-2");

    harness.manager.dispose();
    expect(view.closeCalls).toBe(1);
    expect(replacement.closeCalls).toBe(1);
  });

  // A cross-window ensure that lands while the first window's guest is still
  // provisioning (attached, entry created, CDP commands outstanding) is the
  // same supersede a competing window's ensure performs on a cold mint: the
  // first window's ensure settles with the supersede error rather than waiting
  // on a guest that is being closed, and the second window gets its own birth.
  it("supersedes a provisioning tab's birth from another window once its entry exists", async () => {
    const harness = createHarness();
    // Seeded, because the storage seed script is the one thing that attaches a
    // debugger at birth - and so the only birth with CDP left to stall.
    const ensureInput = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: {
        cookies: [],
        origins: [
          {
            origin: "https://example.com",
            localStorage: [{ name: "token", value: "carried" }],
          },
        ],
        forgetLedgerAcked: 0,
        primaryJar: {
          userId: null,
          unansweredRemovalSites: null,
          unsentRemovalSites: [],
          removalGeneration: 0,
        },
        homePartition: null,
      },
      connectionId: null,
    } satisfies BrowserViewEnsureTab;
    const firstEnsure = harness.manager.ensureTab("window-1", ensureInput);
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    // Captured before the supersede closes the guest: Electron's `debugger`
    // getter throws once the WebContents is destroyed, so a reference taken
    // beforehand is what lets the still-outstanding commands be resolved.
    const debug = view.debugger;
    debug.deferCommands = true;
    await debug.until(() => debug.commands.length > 0);
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(true);

    const reclaimedEnsure = harness.manager.ensureTab("window-2", ensureInput);

    await expect(firstEnsure).rejects.toThrow(
      "native tab ensure superseded by another window",
    );
    expect(view.closeCalls).toBe(1);
    for (const resolve of debug.commandResolvers.splice(0)) {
      resolve(null);
    }
    const reclaimedReady = await reclaimedEnsure;

    expect(harness.guests).toHaveLength(2);
    expect(harness.attachMints.map((mint) => mint.windowId)).toEqual([
      "window-1",
      "window-2",
    ]);
    expect(reclaimedReady.registrationId).toBe(
      harness.attachMints[1]?.registrationId,
    );
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(false);
    expect(harness.manager.hasNativeTabsForWindow("window-2")).toBe(true);
  });

  it("supersedes a pending in-flight mint from another window before the entry exists", async () => {
    const harness = createHarness();
    const ensureInput = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    } as const;
    harness.holdNextGuestAttach();
    const firstEnsure = harness.manager.ensureTab("window-1", ensureInput);

    expect(harness.attachMints).toHaveLength(1);
    expect(harness.attachMints[0]?.windowId).toBe("window-1");
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(false);
    expect(hostResetListenerCount(harness, "window-1")).toBe(0);

    const sameWindowEnsure = harness.manager.ensureTab("window-1", ensureInput);
    expect(harness.attachMints).toHaveLength(1);

    const window2Ensure = harness.manager.ensureTab("window-2", ensureInput);
    const supersededMint = harness.attachMints[0];
    if (supersededMint === undefined) throw new Error("expected first mint");

    await expect(firstEnsure).rejects.toThrow(
      "native tab ensure superseded by another window",
    );
    await expect(sameWindowEnsure).rejects.toThrow(
      "native tab ensure superseded by another window",
    );
    expect(harness.releasedRendererGuests).toEqual([
      supersededMint.registrationId,
    ]);

    const window2Ready = await window2Ensure;
    expect(harness.attachMints).toHaveLength(2);
    expect(harness.attachMints[1]?.windowId).toBe("window-2");
    expect(harness.attachMints[1]?.registrationId).toBe(
      window2Ready.registrationId,
    );
    expect(window2Ready.registrationId).not.toBe(supersededMint.registrationId);
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(false);
    expect(harness.manager.hasNativeTabsForWindow("window-2")).toBe(true);
    expect(hostResetListenerCount(harness, "window-1")).toBe(0);
    expect(hostResetListenerCount(harness, "window-2")).toBeGreaterThan(0);

    await harness.manager.acceptTab(window2Ready);
    harness.rendererResetWindowIds.length = 0;
    emitHostWindowNavigation(harness, "window-1");
    expect(harness.rendererResetWindowIds).toEqual([]);
    emitHostWindowNavigation(harness, "window-2");
    expect(harness.rendererResetWindowIds).toEqual(["window-2"]);

    const window2Guest = harness.guests.at(-1);
    if (window2Guest === undefined) throw new Error("expected window-2 guest");
    await expect(harness.manager.releaseTab(window2Ready)).resolves.toBe(true);
    expect(window2Guest.closeCalls).toBe(1);
    expect(harness.releasedRendererGuests.at(-1)).toBe(
      window2Ready.registrationId,
    );
    expect(hostResetListenerCount(harness, "window-2")).toBe(2);
  });

  it("joins a same-window duplicate mint into one in-flight incarnation", async () => {
    const harness = createHarness();
    const ensureInput = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    } as const;
    const latch = harness.holdNextGuestAttach();
    const firstEnsure = harness.manager.ensureTab("window-1", ensureInput);
    const replayedEnsure = harness.manager.ensureTab("window-1", ensureInput);

    expect(harness.attachMints).toHaveLength(1);
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(false);

    latch.resolve();
    const [firstReady, replayedReady] = await Promise.all([
      firstEnsure,
      replayedEnsure,
    ]);
    expect(replayedReady).toEqual(firstReady);
    expect(harness.attachMints).toHaveLength(1);
    expect(harness.guests).toHaveLength(1);
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(true);
  });
  it("echoes an existing native tab's current status when a renderer ensures it again", async () => {
    const harness = createHarness();
    const input = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    } as const;
    const provisioned = await harness.manager.ensureTab("window-1", input);
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    await harness.manager.acceptTab(provisioned);
    view.emit("did-navigate", {}, "https://example.com/", 200, "OK");
    view.title = "Example Domain";
    view.emit("page-title-updated", {}, "Example Domain");
    harness.nativeTabStatuses.length = 0;

    await harness.manager.ensureTab("window-1", input);

    expect(harness.nativeTabStatuses).toEqual([
      expect.objectContaining({
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "tab-1",
        registrationId: provisioned.registrationId,
        url: "https://example.com/",
        title: "Example Domain",
        status: "ready",
      }),
    ]);
  });

  it("holds the window the guest is embedded in drawing, even after its surface moves", async () => {
    const harness = createHarness();
    const nativeKey = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    } as const;
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(ready);
    expect(
      harness.manager.attachSurface("window-1", {
        ...nativeKey,
        registrationId: ready.registrationId,
        bindingId: "binding-1",
        surface: BASE_KEY,
      }),
    ).toBe(true);
    expect(
      harness.manager.detachSurface("window-1", {
        ...nativeKey,
        registrationId: ready.registrationId,
        bindingId: "binding-1",
      }),
    ).toBe(true);
    // The tile moves to another window; the <webview> stays mounted, and
    // drawn, in the window it was created in.
    expect(
      harness.manager.attachSurface("window-2", {
        ...nativeKey,
        registrationId: ready.registrationId,
        bindingId: "binding-2",
        surface: { ...BASE_KEY, tileInstanceId: "tile-2" },
      }),
    ).toBe(true);

    const source = harness.manager.createNativeCaptureSource(ready);
    if (source === null) throw new Error("expected native capture source");
    source.start(
      { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
      {
        frame: () => undefined,
        drawState: () => undefined,
        failed: () => undefined,
      },
    );

    expect(harness.heldDrawingWindowIds).toEqual(["window-1"]);
    source.stop();
  });

  it("transfers one native guest only after its exact surface binding detaches", async () => {
    const harness = createHarness();
    const nativeKey = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    } as const;
    const ensureInput = {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary" as const,
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    };

    const firstEnsure = harness.manager.ensureTab("window-1", ensureInput);
    const replayedEnsure = harness.manager.ensureTab("window-1", ensureInput);

    expect(harness.guests).toHaveLength(1);
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    view.title = "Example Domain";
    view.emit("did-navigate", {}, "https://example.com/", 200, "OK");

    const [firstReady, replayedReady] = await Promise.all([
      firstEnsure,
      replayedEnsure,
    ]);
    expect(replayedReady).toEqual(firstReady);
    expect(firstReady).toMatchObject({
      ...nativeKey,
    });
    expect(firstReady.registrationId).toEqual(expect.any(String));
    expect(firstReady.registrationId).not.toBe("");
    await harness.manager.acceptTab(firstReady);

    expect(
      harness.manager.attachSurface("window-1", {
        ...nativeKey,
        registrationId: firstReady.registrationId,
        bindingId: "binding-1",
        surface: BASE_KEY,
      }),
    ).toBe(true);

    const movedSurface = {
      ...BASE_KEY,
      tileInstanceId: "tile-2",
    };
    expect(
      harness.manager.attachSurface("window-2", {
        ...nativeKey,
        registrationId: firstReady.registrationId,
        bindingId: "binding-2",
        surface: movedSurface,
      }),
    ).toBe(false);
    expect(harness.guests).toHaveLength(1);

    expect(
      harness.manager.detachSurface("window-2", {
        ...nativeKey,
        registrationId: firstReady.registrationId,
        bindingId: "binding-1",
      }),
    ).toBe(false);
    expect(
      harness.manager.detachSurface("window-1", {
        ...nativeKey,
        registrationId: firstReady.registrationId,
        bindingId: "binding-2",
      }),
    ).toBe(false);
    expect(
      harness.manager.detachSurface("window-1", {
        ...nativeKey,
        registrationId: firstReady.registrationId,
        bindingId: "binding-1",
      }),
    ).toBe(true);

    expect(
      harness.manager.attachSurface("window-2", {
        ...nativeKey,
        registrationId: firstReady.registrationId,
        bindingId: "binding-2",
        surface: movedSurface,
      }),
    ).toBe(true);
    expect(harness.guests).toHaveLength(1);

    expect(
      harness.manager.detachSurface("window-2", {
        ...nativeKey,
        registrationId: firstReady.registrationId,
        bindingId: "binding-2",
      }),
    ).toBe(true);
    expect(view.closeCalls).toBe(0);

    await expect(
      harness.manager.dispatchElectronTabCdp({
        refusal: noRefusal,
        ...nativeKey,
        registrationId: "stale-registration",
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: { kind: "cdpGetFrameTree" },
      }),
    ).resolves.toMatchObject({
      kind: "cdpGetFrameTree",
      ok: false,
      error: { kind: "tab_not_found" },
    });
    await expect(
      harness.manager.dispatchElectronTabCdp({
        refusal: noRefusal,
        ...nativeKey,
        registrationId: firstReady.registrationId,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: { kind: "cdpGetFrameTree" },
      }),
    ).resolves.toMatchObject({ kind: "cdpGetFrameTree", ok: true });

    await expect(
      harness.manager.releaseTab({
        ...nativeKey,
        registrationId: "stale-registration",
      }),
    ).resolves.toBe(false);
    expect(view.closeCalls).toBe(0);

    await expect(
      harness.manager.releaseTab({
        ...nativeKey,
        registrationId: firstReady.registrationId,
      }),
    ).resolves.toBe(true);
    expect(view.closeCalls).toBe(1);
    expect(
      harness.windows
        .get("window-1")
        ?.webContents.listenerCount("did-start-navigation"),
    ).toBe(1);
    expect(
      harness.windows
        .get("window-2")
        ?.webContents.listenerCount("did-start-navigation"),
    ).toBe(1);
  });

  it("gives a re-ensure of a released identity a fresh incarnation, never the destroyed guest", async () => {
    const harness = createHarness();
    const input = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      requestedUrl: "https://example.com/",
      profile: "primary" as const,
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    };
    const ready = await harness.manager.ensureTab("window-1", input);
    await harness.manager.acceptTab(ready);
    const firstView = harness.guests[0];
    if (firstView === undefined) throw new Error("expected native guest");

    const firstRelease = harness.manager.releaseTab({
      hostId: input.hostId,
      sessionId: input.sessionId,
      tabId: input.tabId,
      registrationId: ready.registrationId,
    });
    const duplicateRelease = harness.manager.releaseTab({
      hostId: input.hostId,
      sessionId: input.sessionId,
      tabId: input.tabId,
      registrationId: ready.registrationId,
    });
    const replacement = harness.manager.ensureTab("window-1", input);

    // Destroying a guest is ATOMIC: the incarnation leaves the registry in the
    // same turn the first release claims it, so only the first release finds
    // one and the duplicate reports `false`.
    await expect(
      Promise.all([firstRelease, duplicateRelease]),
    ).resolves.toEqual([true, false]);
    const replaced = await replacement;
    expect(replaced).toMatchObject({
      hostId: input.hostId,
      sessionId: input.sessionId,
      tabId: input.tabId,
    });
    // The durable identity is reused; the native incarnation behind it is not.
    // A re-ensure that restored the destroyed guest is the failure this
    // guards - the entry must be gone from the registry, not merely marked.
    expect(replaced.registrationId).not.toBe(ready.registrationId);
    expect(firstView.closeCalls).toBe(1);
    expect(harness.guests).toHaveLength(2);
  });

  it("closes only the native sessions owned by the closing window", async () => {
    const harness = createHarness();
    const closing = await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-closing",
      tabId: "tab-closing",
      requestedUrl: "https://example.com/closing",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    const remaining = await harness.manager.ensureTab("window-2", {
      hostId: "host-1",
      sessionId: "session-remaining",
      tabId: "tab-remaining",
      requestedUrl: "https://example.com/remaining",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    // One SHARED session with a tab bound to each window - the regression
    // this method exists to fix. The old code widened from one matching guest
    // to that guest's whole session across every window, so closing window-1
    // would have destroyed window-2's live tab of the same session too.
    const sharedInWindow1 = await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-shared",
      tabId: "tab-shared-window-1",
      requestedUrl: "https://example.com/shared-1",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    const sharedInWindow2 = await harness.manager.ensureTab("window-2", {
      hostId: "host-1",
      sessionId: "session-shared",
      tabId: "tab-shared-window-2",
      requestedUrl: "https://example.com/shared-2",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(closing);
    await harness.manager.acceptTab(remaining);
    await harness.manager.acceptTab(sharedInWindow1);
    await harness.manager.acceptTab(sharedInWindow2);

    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(true);
    expect(harness.manager.hasNativeTabsForWindow("window-2")).toBe(true);

    await harness.manager.closeNativeSessionsForWindow("window-1");
    expect(harness.guests[0]?.closeCalls).toBe(1);
    expect(harness.guests[1]?.closeCalls).toBe(0);
    // The shared session's window-1 guest closes with the rest of window-1's
    // guests; its window-2 sibling - same sessionId, different tabId and
    // window - must survive untouched.
    expect(harness.guests[2]?.closeCalls).toBe(1);
    expect(harness.guests[3]?.closeCalls).toBe(0);
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(false);
    expect(harness.manager.hasNativeTabsForWindow("window-2")).toBe(true);
    harness.manager.dispose();
  });

  it("recreates only accepted primary guests when the saved-logins jar changes", async () => {
    // The teardown answers the guests it destroyed, which the caller reports
    // to their homes (`electronTabGuestClosed`) so each places its tab again
    // on whichever jar the pref now names. An isolated guest's jar is
    // throwaway and never reaches the persistent partition, and an unaccepted
    // guest has no durable route to be revived through - tearing either down
    // would only destroy a session nothing brings back.
    const harness = createHarness();
    const accepted = await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "primary-tab",
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(accepted);
    const isolated = await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-2",
      tabId: "isolated-tab",
      requestedUrl: "https://example.com/private",
      profile: "isolated",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(isolated);
    await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "provisional-tab",
      requestedUrl: "https://example.com/provisional",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });

    const migrated =
      await harness.manager.recreateNativeTabsOnCurrentPartition();

    expect(migrated).toEqual([accepted]);
    expect(harness.guests.map((view) => view.closeCalls)).toEqual([1, 0, 0]);
    harness.manager.dispose();
  });

  it("closes a primary guest born on a jar saving no longer names when its home accepts it, instead of starting it there", async () => {
    // Saving was turned on or off after the guest was born and before its
    // home accepted it, so the toggle's recreate left it alone. Started, it
    // would browse on the other jar - signed in with saving off. Closed and
    // answered `replaced`, its home places it again on the current one.
    let current = true;
    const harness = createHarnessWithOptions({
      isCurrentPrimaryPartition: () => current,
    });
    const ensure = (
      tabId: string,
      profile: "primary" | "isolated",
    ): Promise<BrowserViewNativeTabCapability> =>
      harness.manager.ensureTab("window-1", {
        hostId: "host-1",
        sessionId: `session-${profile}`,
        tabId,
        requestedUrl: `https://example.com/${tabId}`,
        profile,
        remoteRoute: false,
        seedStorageState: null,
        connectionId: null,
      });
    const stale = await ensure("stale-tab", "primary");
    const isolated = await ensure("isolated-tab", "isolated");
    current = false;

    expect(await harness.manager.acceptTab(stale)).toBe("replaced");
    expect(await harness.manager.acceptTab(isolated)).toBe("activated");
    current = true;
    const fresh = await ensure("fresh-tab", "primary");
    expect(await harness.manager.acceptTab(fresh)).toBe("activated");

    const [staleGuest, isolatedGuest, freshGuest] = harness.guests;
    if (
      staleGuest === undefined ||
      isolatedGuest === undefined ||
      freshGuest === undefined
    ) {
      throw new Error("expected three native guests");
    }
    await vi.waitFor(() => expect(freshGuest.loadUrls).toHaveLength(2));
    expect(harness.guests.map((view) => view.closeCalls)).toEqual([1, 0, 0]);
    expect(staleGuest.loadUrls).toEqual(["about:blank"]);
    expect(freshGuest.loadUrls).toEqual([
      "about:blank",
      "https://example.com/fresh-tab",
    ]);
    harness.manager.dispose();
  });

  it("answers the guests closeGuestsInSession closed, and none another close already owns", async () => {
    const harness = createHarness();
    const ensure = (tabId: string) =>
      harness.manager.ensureTab("window-1", {
        hostId: "host-1",
        sessionId: "session-1",
        tabId,
        requestedUrl: `https://example.com/${tabId}`,
        profile: "primary",
        remoteRoute: false,
        seedStorageState: null,
        connectionId: null,
      });
    const removed = await ensure("removed-tab");
    await harness.manager.acceptTab(removed);
    const releasing = await ensure("releasing-tab");
    await harness.manager.acceptTab(releasing);
    const [removedGuest, releasingGuest] = harness.guests;
    if (removedGuest === undefined || releasingGuest === undefined) {
      throw new Error("expected two guests");
    }

    expect(
      await harness.manager.closeGuestsInSession(removedGuest.session),
    ).toEqual([removed]);
    // A guest the host is already releasing is that release's to answer for.
    const release = harness.manager.releaseTab(releasing);
    expect(
      await harness.manager.closeGuestsInSession(releasingGuest.session),
    ).toEqual([]);
    await release;
    expect(harness.guests.map((view) => view.closeCalls)).toEqual([1, 1]);
    harness.manager.dispose();
  });

  it("destroys every guest on dispose, accepted or still provisional", async () => {
    const harness = createHarness();
    const accepted = await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "accepted-tab",
      requestedUrl: "https://example.com/accepted",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(accepted);
    await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "provisional-tab",
      requestedUrl: "https://example.com/provisional",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });

    harness.manager.dispose();

    // Native teardown only: the host suspends the session to dormant when the
    // route goes away, so nothing here reports a durable tab as closed.
    expect(harness.guests.map((view) => view.closeCalls)).toEqual([1, 1]);
  });

  it("closes provisional guests but retains accepted guests when their renderer crashes", async () => {
    const harness = createHarness();
    await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "provisional-tab",
      requestedUrl: "https://example.com/provisional",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    const accepted = await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "accepted-tab",
      requestedUrl: "https://example.com/accepted",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(accepted);

    harness.windows
      .get("window-1")
      ?.webContents.emit("render-process-gone", {}, { reason: "crashed" });

    expect(harness.guests.map((view) => view.closeCalls)).toEqual([1, 0]);
  });

  describe("a tab whose page crashed", () => {
    const PAGE = "https://example.com/page";

    /** A tile's tab, accepted and shown, whose page then crashes. */
    async function crashedTab(
      harness: Harness,
    ): Promise<BrowserViewNativeTabCapability> {
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_KEY,
        PAGE,
      );
      view.emit("render-process-gone", {}, { reason: "crashed" });
      return capability;
    }

    function placeAgain(
      harness: Harness,
      crashed: BrowserViewNativeTabCapability,
    ): Promise<BrowserViewNativeTabCapability> {
      return harness.manager.ensureTab("window-1", {
        hostId: crashed.hostId,
        sessionId: crashed.sessionId,
        tabId: crashed.tabId,
        requestedUrl: PAGE,
        profile: "primary",
        remoteRoute: false,
        seedStorageState: null,
        connectionId: null,
      });
    }

    it("names the address that was still loading when its page crashed", async () => {
      const harness = createHarness();
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_KEY,
        PAGE,
      );
      view.nextLoadURLDeferred = Promise.withResolvers<void>();
      await harness.manager.controlElectronTab("window-1", {
        ...capability,
        action: { kind: "navigate", url: "https://typed.example/" },
        origin: "tileChrome",
      });

      view.emit("render-process-gone", {}, { reason: "crashed" });

      // As Chrome's address bar does. The home records this url, so its
      // Reload places the tab again at the address the person asked for.
      expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
        status: "dead",
        url: "https://typed.example/",
        title: null,
      });
    });

    it.each(["tile", "menu"])(
      "names the page a %s Reload left it on, not an address the Reload discarded",
      async (door) => {
        const harness = createHarness();
        const { capability, view } = await attachNativeTab(
          harness,
          "window-1",
          BASE_KEY,
          PAGE,
        );
        view.nextLoadURLDeferred = Promise.withResolvers<void>();
        await harness.manager.controlElectronTab("window-1", {
          ...capability,
          action: { kind: "navigate", url: "https://typed.example/" },
          origin: "tileChrome",
        });
        if (door === "menu") {
          expect(harness.manager.reloadBrowserTab(view.id, false)).toBe(true);
        } else {
          await harness.manager.controlElectronTab("window-1", {
            ...capability,
            action: { kind: "reload" },
            origin: "tileChrome",
          });
        }

        view.emit("render-process-gone", {}, { reason: "crashed" });

        expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
          status: "dead",
          url: PAGE,
        });
      },
    );

    it("stays dead: the crash alone does not tell its home", async () => {
      const harness = createHarness();
      await crashedTab(harness);

      expect(harness.replacedGuests).toEqual([]);
    });

    it("is placed again by its home when Reload reaches it, once", async () => {
      const harness = createHarness();
      const crashed = await crashedTab(harness);

      await expect(
        harness.manager.controlElectronTab("window-1", {
          ...crashed,
          action: { kind: "reload" },
          origin: "tileChrome",
        }),
      ).resolves.toBe(true);
      expect(harness.replacedGuests).toEqual([crashed]);

      // A second Reload before the new guest has nothing more to bring back.
      await expect(
        harness.manager.controlElectronTab("window-1", {
          ...crashed,
          action: { kind: "reload" },
          origin: "tileChrome",
        }),
      ).resolves.toBe(false);
      expect(harness.replacedGuests).toEqual([crashed]);
    });

    it("opens a submitted address in the guest its home places again", async () => {
      const harness = createHarness();
      const crashed = await crashedTab(harness);

      await expect(
        harness.manager.controlElectronTab("window-1", {
          ...crashed,
          action: { kind: "navigate", url: "https://typed.example/" },
          origin: "tileChrome",
        }),
      ).resolves.toBe(true);
      expect(harness.replacedGuests).toEqual([crashed]);

      const placed = await placeAgain(harness, crashed);
      await harness.manager.acceptTab(placed);
      const guest = harness.guests.at(-1);
      if (guest === undefined) throw new Error("expected the new guest");
      // Born at about:blank, the new guest then opens the address, not the page.
      await harness.until(() =>
        guest.loadUrls.includes("https://typed.example/"),
      );
      expect(guest.loadUrls).not.toContain(PAGE);
    });

    it("refuses an address the tab may not open, and stays revivable", async () => {
      const harness = createHarness();
      const crashed = await crashedTab(harness);

      await expect(
        harness.manager.controlElectronTab("window-1", {
          ...crashed,
          action: { kind: "navigate", url: "javascript:alert(1)" },
          origin: "tileChrome",
        }),
      ).rejects.toThrow();
      expect(harness.replacedGuests).toEqual([]);

      await expect(
        harness.manager.controlElectronTab("window-1", {
          ...crashed,
          action: { kind: "reload" },
          origin: "tileChrome",
        }),
      ).resolves.toBe(true);
      expect(harness.replacedGuests).toEqual([crashed]);
    });

    it("is placed again when a tile shows it again, as on reopening its task", async () => {
      const harness = createHarness();
      const crashed = await crashedTab(harness);

      expect(
        harness.manager.attachSurface("window-1", {
          ...crashed,
          bindingId: "binding-reopened",
          surface: BASE_KEY,
        }),
      ).toBe(false);
      expect(harness.replacedGuests).toEqual([crashed]);
    });

    it("is not brought back by the first attach of a tile it crashed before", async () => {
      const harness = createHarness();
      const crashed = await harness.manager.ensureTab("window-1", {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: BASE_KEY.pageSessionId,
        requestedUrl: PAGE,
        profile: "primary",
        remoteRoute: false,
        seedStorageState: null,
        connectionId: null,
      });
      await harness.manager.acceptTab(crashed);
      const guest = harness.guests.at(-1);
      if (guest === undefined) throw new Error("expected native guest");
      guest.emit("render-process-gone", {}, { reason: "crashed" });

      expect(
        harness.manager.attachSurface("window-1", {
          ...crashed,
          bindingId: "binding-first",
          surface: BASE_KEY,
        }),
      ).toBe(false);
      expect(harness.replacedGuests).toEqual([]);

      // A person's Reload still brings it back.
      await expect(
        harness.manager.controlElectronTab("window-1", {
          ...crashed,
          action: { kind: "reload" },
          origin: "tileChrome",
        }),
      ).resolves.toBe(true);
      expect(harness.replacedGuests).toEqual([crashed]);
    });

    it("forgets a crashed tab its home closes", async () => {
      const harness = createHarness();
      const crashed = await crashedTab(harness);

      await expect(harness.manager.releaseTab(crashed)).resolves.toBe(false);

      await expect(
        harness.manager.controlElectronTab("window-1", {
          ...crashed,
          action: { kind: "reload" },
          origin: "tileChrome",
        }),
      ).resolves.toBe(false);
      expect(harness.replacedGuests).toEqual([]);
    });

    it("drops an address saved for a crashed tab its home closes", async () => {
      const harness = createHarness();
      const crashed = await crashedTab(harness);
      await harness.manager.controlElectronTab("window-1", {
        ...crashed,
        action: { kind: "navigate", url: "https://typed.example/" },
        origin: "tileChrome",
      });

      await harness.manager.releaseTab(crashed);
      const placed = await placeAgain(harness, crashed);
      await harness.manager.acceptTab(placed);
      const guest = harness.guests.at(-1);
      if (guest === undefined) throw new Error("expected the new guest");
      const opened = (): string[] =>
        guest.loadUrls.filter((url) => url !== "about:blank");
      await harness.until(() => opened().length > 0);
      expect(opened()).toEqual([PAGE]);
    });

    it("forgets the crash once its home places a new guest", async () => {
      const harness = createHarness();
      const crashed = await crashedTab(harness);
      const placed = await placeAgain(harness, crashed);
      await harness.manager.acceptTab(placed);

      await expect(
        harness.manager.controlElectronTab("window-1", {
          ...crashed,
          action: { kind: "reload" },
          origin: "tileChrome",
        }),
      ).resolves.toBe(false);
      expect(harness.replacedGuests).toEqual([]);
    });
  });

  it("keeps a typed address's certificate error up, naming that address, when its load then fails", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const load = Promise.withResolvers<void>();
    view.nextLoadURLDeferred = load;
    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "navigate", url: "https://self-signed.example/" },
      origin: "tileChrome",
    });

    // Electron reports the certificate first, then commits the error page for
    // it, then rejects `loadURL`.
    harness.emitCertificateError({
      webContentsId: view.id,
      certificateErrorId: "certificate-1",
      url: "https://self-signed.example/",
      hostname: "self-signed.example",
      error: "net::ERR_CERT_AUTHORITY_INVALID",
      fingerprint: "fingerprint",
      subject: "subject",
      issuer: "issuer",
      certificatePem: "refused",
    });
    view.emit(
      "did-fail-provisional-load",
      {},
      -202,
      "ERR_CERT_AUTHORITY_INVALID",
      "https://self-signed.example/",
      true,
    );
    load.reject(new Error("ERR_CERT_AUTHORITY_INVALID"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const last = harness.nativeTabStatuses.at(-1);
    expect(last?.status).toBe("dead");
    expect(last?.reason).toBe(BROWSER_VIEW_CERTIFICATE_ERROR_REASON);
    // As Chrome's address bar does, the tab names the site whose certificate
    // was refused, not the page it left.
    expect(last?.url).toBe("https://self-signed.example/");
    expect(
      harness.manager.canTrustCertificateError("window-1", {
        ...BASE_TILE_KEY,
        certificateErrorId: "certificate-1",
      }),
    ).toBe(true);
  });

  it.each<[string, boolean, string, boolean]>([
    [
      "an unknown authority that may be the partition's machine",
      true,
      "net::ERR_CERT_AUTHORITY_INVALID",
      false,
    ],
    [
      "another certificate error in that partition",
      true,
      "net::ERR_CERT_DATE_INVALID",
      true,
    ],
    [
      "an unknown authority that is not the partition's machine",
      false,
      "net::ERR_CERT_AUTHORITY_INVALID",
      true,
    ],
  ])(
    "offers to trust a certificate, or not, for %s",
    async (_label, isMachines, error, offered) => {
      const harness = createHarness();
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_KEY,
        "https://example.com/",
      );
      signedByMachine.set(view.session, isMachines ? "refused" : "another");
      const load = Promise.withResolvers<void>();
      view.nextLoadURLDeferred = load;
      await harness.manager.controlElectronTab("window-1", {
        ...capability,
        action: { kind: "navigate", url: "https://covered.example/" },
        origin: "tileChrome",
      });

      harness.emitCertificateError({
        webContentsId: view.id,
        certificateErrorId: "certificate-1",
        url: "https://covered.example/",
        hostname: "covered.example",
        error,
        fingerprint: "fingerprint",
        subject: "subject",
        issuer: "issuer",
        certificatePem: "refused",
      });
      view.emit(
        "did-fail-provisional-load",
        {},
        -202,
        "ERR_CERT_AUTHORITY_INVALID",
        "https://covered.example/",
        true,
      );
      load.reject(new Error("ERR_CERT_AUTHORITY_INVALID"));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(harness.certificateErrors).toHaveLength(offered ? 1 : 0);
      expect(
        harness.manager.canTrustCertificateError("window-1", {
          ...BASE_TILE_KEY,
          certificateErrorId: "certificate-1",
        }),
      ).toBe(offered);
      const last = harness.nativeTabStatuses.at(-1);
      if (offered) {
        expect(last).toMatchObject({
          status: "dead",
          reason: BROWSER_VIEW_CERTIFICATE_ERROR_REASON,
        });
      } else {
        expect(last).toMatchObject({
          status: "ready",
          reason: "This page did not load (ERR_CERT_AUTHORITY_INVALID)",
        });
      }
    },
  );

  it("starts PiP on an unbound guest without a compositor window", async () => {
    const harness = createHarness();
    const nativeKey = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    } as const;
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected renderer guest");

    await expect(
      harness.manager.startPipCapture(
        "missing-window",
        {
          ...nativeKey,
          registrationId: ready.registrationId,
          maxWidth: 640,
          maxHeight: 360,
          quality: 75,
        },
        () => undefined,
      ),
    ).resolves.toBe(true);
    expect(view.backgroundThrottlingStates).toEqual([false]);
    // PiP reads the window's own pixels through `capturePage`. It is not a CDP
    // consumer, so it takes no lease and the guest keeps its bare debugger.
    expect(view.debugger.attached).toBe(false);
    expect(view.debugger.commands).toEqual([]);

    harness.manager.pip.stop();
    expect(view.backgroundThrottlingStates).toEqual([false, true]);
    expect(view.debugger.attached).toBe(false);
    expect(view.debugger.commands).toEqual([]);
  });

  it("starts PiP on a bound guest and restores throttling on stop", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );

    await expect(
      harness.manager.startPipCapture(
        "window-1",
        {
          ...capability,
          maxWidth: 640,
          maxHeight: 360,
          quality: 75,
        },
        () => undefined,
      ),
    ).resolves.toBe(true);
    expect(view.backgroundThrottlingStates).toEqual([false]);

    // A page that arrives meanwhile is told the same as the page before it.
    const nextUrl = "https://example.com/next";
    view.emit("did-frame-navigate", {}, nextUrl, 200, "OK", true, 1, 1);
    expect(view.backgroundThrottlingStates).toEqual([false, false]);

    harness.manager.pip.stop();
    expect(view.backgroundThrottlingStates).toEqual([false, false, true]);
  });
});

describe("BrowserViewManager navigation that bypasses navigate()", () => {
  // An agent or CDP client can commit a navigation on its own, so the entry
  // is already `ready` and no `loading` episode precedes the commit. The
  // status dedupe then swallows the settle, and an untitled destination
  // never fires `page-title-updated` either - so the commit itself has to
  // publish the new url and drop the title of the page that was left.
  it("publishes the new url and no title when a ready tab commits to an untitled page", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/titled",
    );
    view.title = "Titled Page";
    view.emit("page-title-updated", {}, "Titled Page");
    harness.nativeTabStatuses.length = 0;

    view.title = "";
    view.emit("did-navigate", {}, "https://other.example/untitled", 200, "OK");

    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      url: "https://other.example/untitled",
      title: null,
      status: "ready",
      reason: null,
    });
  });

  it("publishes a cleared title on a same-document navigation while already ready", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/titled",
    );
    view.title = "Titled Page";
    view.emit("page-title-updated", {}, "Titled Page");
    harness.nativeTabStatuses.length = 0;

    view.title = "";
    view.emit(
      "did-navigate-in-page",
      {},
      "https://example.com/titled#untitled",
      true,
      1,
      2,
    );

    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      url: "https://example.com/titled#untitled",
      title: null,
      status: "ready",
    });
  });
});

describe("BrowserViewManager in-page navigation settle", () => {
  it("settles a history move back to ready on the trailing did-navigate-in-page", async () => {
    const harness = createHarness();
    // `attachNativeTab` already drives a committed `did-navigate` to settle
    // the tile to `ready`, so `capability` is a live, accepted native tab.
    const { view, capability } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/first",
    );
    // The fake history must report a back destination for
    // `moveEntryInHistory` to actually drive `goBack()` rather than no-op.
    view.canGoBackValue = true;
    harness.nativeTabStatuses.length = 0;

    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "goBack" },
      origin: "app",
    });

    // Back/forward between two pushState history entries (GitHub etc.) sets
    // `loading` here and fires only `did-navigate-in-page`, never
    // `did-navigate` - so this is the only way the tile ever leaves `loading`
    // for such a move.
    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "loading",
      reason: null,
    });

    view.emit(
      "did-navigate-in-page",
      {},
      "https://example.com/second",
      true,
      1,
      2,
    );

    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "ready",
      reason: null,
      url: "https://example.com/second",
    });
  });

  it("still publishes url/title on an in-page navigation while already ready", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/first",
    );
    harness.nativeTabStatuses.length = 0;

    // An ordinary pushState/hash change with no preceding history move: the
    // entry is already `ready`, so `setStatus` would dedupe and emit nothing
    // on its own - the bare `emitStatus` fallback is what still has to
    // publish the new url.
    view.emit(
      "did-navigate-in-page",
      {},
      "https://example.com/first#section",
      true,
      1,
      2,
    );

    expect(harness.nativeTabStatuses).toHaveLength(1);
    expect(harness.nativeTabStatuses[0]).toMatchObject({
      status: "ready",
      url: "https://example.com/first#section",
    });
  });

  it("emits nothing for a subframe did-navigate-in-page", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/first",
    );
    harness.nativeTabStatuses.length = 0;

    view.emit(
      "did-navigate-in-page",
      {},
      "https://example.com/first/iframe",
      false,
      1,
      2,
    );

    expect(harness.nativeTabStatuses).toEqual([]);
  });
});

describe("BrowserViewManager host window renderer reset", () => {
  function emitHostReset(harness: Harness): void {
    emitHostWindowNavigation(harness, "window-1");
  }

  it("notifies host reset and keeps an accepted guest alive", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com",
    );
    expect(view.closeCalls).toBe(0);

    emitHostReset(harness);

    expect(harness.rendererResetWindowIds).toEqual(["window-1"]);
    expect(view.closeCalls).toBe(0);
    expect(harness.releasedRendererGuests).toEqual([]);
    expect(
      harness.manager.attachSurface("window-1", {
        ...capability,
        bindingId: "binding-after-reset",
        surface: BASE_KEY,
      }),
    ).toBe(true);
    expect(harness.nativeTabStatuses.at(-1)?.viewed).toBe(true);
  });

  it("closes an unaccepted guest on host renderer reset", async () => {
    const harness = createHarness();
    const ready = await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected renderer guest");

    emitHostReset(harness);

    expect(harness.rendererResetWindowIds).toEqual(["window-1"]);
    expect(view.closeCalls).toBe(1);
    expect(harness.releasedRendererGuests).toEqual([ready.registrationId]);
  });

  it("ignores same-document and non-main-frame navigations on the host window", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com",
    );
    const hostWebContents = harness.windows.get("window-1")?.webContents;
    if (hostWebContents === undefined) throw new Error("expected host window");
    hostWebContents.emit(
      "did-start-navigation",
      {},
      "http://localhost:31873/#hash",
      true,
      true,
      1,
      1,
    );
    hostWebContents.emit(
      "did-start-navigation",
      {},
      "http://localhost:31873/iframe",
      false,
      false,
      1,
      2,
    );
    expect(harness.rendererResetWindowIds).toEqual([]);
    expect(view.closeCalls).toBe(0);
  });

  it("notifies on host renderer crash and keeps an accepted guest", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com",
    );
    const hostWebContents = harness.windows.get("window-1")?.webContents;
    if (hostWebContents === undefined) throw new Error("expected host window");
    hostWebContents.emit("render-process-gone", {}, { reason: "crashed" });
    expect(harness.rendererResetWindowIds).toEqual(["window-1"]);
    expect(view.closeCalls).toBe(0);
  });

  it("reattaching after a renderer reset echoes the entry's current status", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com",
    );
    view.emit("did-navigate", {}, "https://example.com", 200, "OK");
    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      ...capability,
      status: "ready",
    });
    const statusesAfterReloadStart = harness.nativeTabStatuses.length;
    emitHostReset(harness);
    expect(
      harness.manager.attachSurface("window-1", {
        ...capability,
        bindingId: "binding-after-reset",
        surface: BASE_KEY,
      }),
    ).toBe(true);
    const echoes = harness.nativeTabStatuses.slice(statusesAfterReloadStart);
    expect(
      echoes.some(
        (change) =>
          change.hostId === capability.hostId &&
          change.sessionId === capability.sessionId &&
          change.tabId === capability.tabId &&
          change.registrationId === capability.registrationId &&
          change.status === "ready" &&
          change.url === "https://example.com",
      ),
    ).toBe(true);
  });

  it("window reconcile after reset does not release the guest", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com",
    );
    emitHostReset(harness);
    harness.emitWindowChange();
    expect(view.closeCalls).toBe(0);
    expect(harness.releasedRendererGuests).toEqual([]);
  });

  it("closes streams on reload after the window's last tile closes", async () => {
    const streamHarness = createRegistryHarness();
    const registry = new BrowserSessionsRegistry(streamHarness.deps);
    const harness = createHarnessWithOptions({
      onRendererReset: (windowId) => registry.closeWindow(windowId),
    });
    const key = {
      scope: { kind: "epic", epicId: "epic-1" } as const,
      hostId: "host-1",
      identityKey: "identity-1",
    };
    try {
      registry.open("window-1", key);
      await streamHarness.nextClient();
      const { capability, view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_KEY,
        "https://example.com",
      );
      expect(streamHarness.clients).toHaveLength(1);
      await expect(harness.manager.releaseTab(capability)).resolves.toBe(true);
      expect(view.closeCalls).toBe(1);
      expect(streamHarness.closedTransports).toEqual([]);

      emitHostReset(harness);
      expect(streamHarness.closedTransports).toEqual([0]);
      registry.open("window-1", key);
      await streamHarness.nextClient();
      expect(streamHarness.clients).toHaveLength(2);
    } finally {
      registry.dispose();
    }
  });

  it("disposes the reset listener when the window itself goes away", async () => {
    const harness = createHarness();
    await attachNativeTab(harness, "window-1", BASE_KEY, "https://example.com");
    const webContents = harness.windows.get("window-1")?.webContents;
    if (webContents === undefined) throw new Error("expected host window");
    expect(
      webContents.listenerCount("did-start-navigation") +
        webContents.listenerCount("render-process-gone"),
    ).toBeGreaterThan(0);

    harness.windows.delete("window-1");
    harness.emitWindowChange();

    expect(
      webContents.listenerCount("did-start-navigation") +
        webContents.listenerCount("render-process-gone"),
    ).toBe(0);
  });
});

describe("BrowserViewManager annotation session", () => {
  function attachAnnotationTab(harness: Harness): Promise<AttachedNativeTab> {
    return attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "http://localhost:3000",
    );
  }

  async function controlAnnotationZoom(
    harness: Harness,
    capability: BrowserViewNativeTabCapability,
    kind: "resetZoom" | "zoomIn",
  ): Promise<void> {
    await expect(
      harness.manager.controlElectronTab("window-1", {
        ...capability,
        action: { kind },
        origin: "app",
      }),
    ).resolves.toBe(true);
  }

  function annotationBindingCommands(view: FakeWebContents): string[] {
    return view.debugger.commands
      .filter(
        (command) =>
          (command.method === "Runtime.addBinding" ||
            command.method === "Runtime.removeBinding") &&
          command.params.name === "__traycerAnnotation",
      )
      .map((command) => command.method);
  }

  function annotationEventTypes(
    harness: Harness,
  ): BrowserAnnotationSessionIpcEvent["event"][] {
    return harness.annotationEvents.map((change) => change.event);
  }

  it("starts an annotation session after a committed navigation", async () => {
    const harness = createHarness();
    const { view } = await attachAnnotationTab(harness);
    expect(view.debugger.attached).toBe(false);

    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });
    expect(view.debugger.attached).toBe(true);
    expect(
      harness.guests[0]?.debugger.commands.some(
        (command) =>
          command.method === "Runtime.evaluate" &&
          String(command.params.expression).includes(
            TEST_ANNOTATION_THEME.background,
          ),
      ),
    ).toBe(true);
    expect(annotationBindingCommands(view)).toEqual(["Runtime.addBinding"]);
    expect(annotationEventTypes(harness)).toEqual([]);
  });

  it("keeps the agent's attachment when the overlay ends, and drops it with the tab", async () => {
    const harness = createHarness();
    const { capability, view } = await attachAnnotationTab(harness);
    // Captured before `releaseTab` destroys the guest: Electron's `debugger`
    // getter throws once the WebContents is gone, so the final assertion
    // reads through this reference instead of the live getter.
    const debug = view.debugger;
    await expect(
      harness.manager.dispatchElectronTabCdp({
        refusal: noRefusal,
        hostId: "host-1",
        sessionId: "session-1",
        tabId: BASE_TILE_KEY.pageSessionId,
        registrationId: capability.registrationId,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: { kind: "cdpGetFrameTree" },
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(debug.attached).toBe(true);

    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });
    harness.manager.annotations.cancel("window-1", BASE_KEY);

    // Two holders, and the overlay's is the one that ended. The agent's lease
    // is still out, so its frame routes must survive the overlay's release.
    expect(debug.attached).toBe(true);
    expect(debug.detached).toBe(false);

    await expect(harness.manager.releaseTab(capability)).resolves.toBe(true);

    expect(debug.attached).toBe(false);
  });

  it("replaces an active session on a second startAnnotation", async () => {
    const harness = createHarness();
    const { view } = await attachAnnotationTab(harness);

    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });
    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });

    expect(annotationBindingCommands(view)).toEqual([
      "Runtime.addBinding",
      "Runtime.removeBinding",
      "Runtime.addBinding",
    ]);
    expect(annotationEventTypes(harness)).toEqual([
      { type: "ended", reason: "replaced" },
    ]);
    expect(harness.annotationEvents[0]).toMatchObject(BASE_TILE_KEY);
  });

  it("tears down on reload, navigation, crash, debugger detach, release, and cancel", async () => {
    const reloadHarness = createHarness();
    const { capability: reloadCapability, view: reloadView } =
      await attachAnnotationTab(reloadHarness);
    await reloadHarness.manager.annotations.start("window-1", BASE_KEY);
    await reloadHarness.manager.controlElectronTab("window-1", {
      ...reloadCapability,
      action: { kind: "reload" },
      origin: "app",
    });
    expect(annotationBindingCommands(reloadView)).toEqual([
      "Runtime.addBinding",
      "Runtime.removeBinding",
    ]);
    expect(annotationEventTypes(reloadHarness)).toEqual([
      { type: "ended", reason: "reload" },
    ]);

    const navHarness = createHarness();
    const { view: navView } = await attachAnnotationTab(navHarness);
    await navHarness.manager.annotations.start("window-1", BASE_KEY);
    navView.emit(
      "did-navigate-in-page",
      {},
      "http://localhost:3000/#step",
      true,
      1,
      2,
    );
    expect(annotationBindingCommands(navView)).toEqual([
      "Runtime.addBinding",
      "Runtime.removeBinding",
    ]);
    expect(annotationEventTypes(navHarness)).toEqual([
      { type: "ended", reason: "navigation" },
    ]);

    const crashHarness = createHarness();
    const { view: crashView } = await attachAnnotationTab(crashHarness);
    await crashHarness.manager.annotations.start("window-1", BASE_KEY);
    // Captured before the emit: a crash closes the entry (and the guest)
    // synchronously, and Electron's `debugger` getter throws once the
    // WebContents is destroyed.
    const crashDebug = crashView.debugger;
    crashView.emit("render-process-gone", {}, { reason: "crashed" });
    expect(
      crashDebug.commands
        .filter(
          (command) =>
            (command.method === "Runtime.addBinding" ||
              command.method === "Runtime.removeBinding") &&
            command.params.name === "__traycerAnnotation",
        )
        .map((command) => command.method),
    ).toEqual(["Runtime.addBinding", "Runtime.removeBinding"]);
    expect(annotationEventTypes(crashHarness)).toEqual([
      { type: "ended", reason: "crash" },
    ]);

    const detachHarness = createHarness();
    const { view: detachView } = await attachAnnotationTab(detachHarness);
    await detachHarness.manager.annotations.start("window-1", BASE_KEY);
    detachView.debugger.emitDetach("target closed");
    expect(annotationBindingCommands(detachView)).toEqual([
      "Runtime.addBinding",
    ]);
    expect(annotationEventTypes(detachHarness)).toEqual([
      { type: "ended", reason: "crash" },
    ]);

    const releaseHarness = createHarness();
    const {
      bindingId: releaseBindingId,
      capability: releaseCapability,
      view: releaseView,
    } = await attachAnnotationTab(releaseHarness);
    await releaseHarness.manager.annotations.start("window-1", BASE_KEY);
    expect(
      releaseHarness.manager.detachSurface("window-1", {
        ...releaseCapability,
        bindingId: releaseBindingId,
      }),
    ).toBe(true);
    expect(annotationBindingCommands(releaseView)).toEqual([
      "Runtime.addBinding",
      "Runtime.removeBinding",
    ]);
    expect(annotationEventTypes(releaseHarness)).toEqual([
      { type: "ended", reason: "tile-close" },
    ]);

    const cancelHarness = createHarness();
    const { view: cancelView } = await attachAnnotationTab(cancelHarness);
    await cancelHarness.manager.annotations.start("window-1", BASE_KEY);
    cancelHarness.manager.annotations.cancel("window-1", BASE_KEY);
    expect(annotationBindingCommands(cancelView)).toEqual([
      "Runtime.addBinding",
      "Runtime.removeBinding",
    ]);
    expect(annotationEventTypes(cancelHarness)).toEqual([
      { type: "cancelled" },
    ]);
  });

  const VALID_UNION = { x: 1, y: 2, width: 10, height: 20 };

  const TARGET_CHAT_ID = "chat-target-1";

  const VALID_ATTACH_PAYLOAD = {
    targetChatId: TARGET_CHAT_ID,
    marks: [
      {
        id: "m1",
        kind: "element" as const,
        bounds: VALID_UNION,
        selector: "button#go",
      },
    ],
    elements: [
      {
        selector: "button#go",
        tagName: "BUTTON",
        elementId: "go",
        classNames: ["primary"],
        textPreview: "Go",
        ariaRole: "button",
        accessibleName: "Go",
        boundingBox: {
          x: 1,
          y: 2,
          width: 10,
          height: 20,
          top: 2,
          right: 11,
          bottom: 22,
          left: 1,
        },
      },
    ],
    comment: "look here",
    unionRect: VALID_UNION,
  };

  function flush(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function emitAnnotationBinding(
    view: FakeWebContents,
    payload: unknown,
    executionContextId: number | undefined,
  ): void {
    const params: Record<string, unknown> = {
      name: ANNOTATION_BINDING_NAME,
      payload: typeof payload === "string" ? payload : JSON.stringify(payload),
    };
    if (executionContextId !== undefined) {
      params.executionContextId = executionContextId;
    }
    view.debugger.emitMessage("Runtime.bindingCalled", params, undefined);
  }

  it("forwards a successful attachRequested capture as annotationAttached and does not emit the guest event", async () => {
    const harness = createHarness();
    const { view } = await attachAnnotationTab(harness);
    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });

    emitAnnotationBinding(
      view,
      { type: "attachRequested", payload: VALID_ATTACH_PAYLOAD },
      77,
    );
    await flush();

    expect(harness.annotationAttached).toHaveLength(1);
    const attached = harness.annotationAttached[0];
    expect(attached?.targetChatId).toBe(TARGET_CHAT_ID);
    expect(attached?.payload.annotationId.startsWith("ann-")).toBe(true);
    expect(attached?.pngBytes.byteLength).toBeGreaterThan(0);
    expect(attached).toMatchObject(BASE_TILE_KEY);
  });

  it("holds the guest drawn around the annotation capture", async () => {
    const harness = createHarness();
    const { view } = await attachAnnotationTab(harness);
    await harness.manager.annotations.start("window-1", BASE_KEY);

    emitAnnotationBinding(
      view,
      { type: "attachRequested", payload: VALID_ATTACH_PAYLOAD },
      77,
    );
    await flush();

    expect(harness.annotationAttached).toHaveLength(1);
    expect(drawHoldSteps(view)).toEqual([
      "drawHoldRequested",
      "capturePage",
      "drawHoldReleased",
    ]);
  });

  it("emits no annotationAttached on empty capture and leaves the session cancellable", async () => {
    const harness = createHarness();
    const { view } = await attachAnnotationTab(harness);
    view.emptyCapture = true;
    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });

    emitAnnotationBinding(
      view,
      { type: "attachRequested", payload: VALID_ATTACH_PAYLOAD },
      77,
    );
    await flush();

    expect(harness.annotationAttached).toEqual([]);

    harness.manager.annotations.cancel("window-1", BASE_KEY);
    expect(annotationEventTypes(harness)).toEqual([{ type: "cancelled" }]);
  });

  it("ends the annotation session on page-initiated main-frame navigation", async () => {
    const harness = createHarness();
    const { view } = await attachAnnotationTab(harness);
    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });

    view.emit(
      "did-start-navigation",
      {},
      "http://localhost:3000/next",
      false,
      true,
      1,
      2,
    );

    expect(annotationBindingCommands(view)).toEqual([
      "Runtime.addBinding",
      "Runtime.removeBinding",
    ]);
    expect(annotationEventTypes(harness)).toEqual([
      { type: "ended", reason: "navigation" },
    ]);

    view.emit("did-navigate", {}, "http://localhost:3000/next", 200, "OK");
    expect(annotationEventTypes(harness)).toEqual([
      { type: "ended", reason: "navigation" },
    ]);
  });

  it("does not emit annotationAttached when navigation starts during capturePage", async () => {
    const harness = createHarness();
    const { view } = await attachAnnotationTab(harness);
    view.deferCaptures = true;
    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });

    emitAnnotationBinding(
      view,
      { type: "attachRequested", payload: VALID_ATTACH_PAYLOAD },
      77,
    );
    await flush();
    expect(
      view.lifecycle.filter((item) => item === "capturePage"),
    ).toHaveLength(1);

    view.emit(
      "did-start-navigation",
      {},
      "http://localhost:3000/away",
      false,
      true,
      1,
      2,
    );
    view.resolveNextCapture();
    await flush();

    expect(harness.annotationAttached).toEqual([]);
    expect(annotationEventTypes(harness)).toEqual([
      { type: "ended", reason: "navigation" },
    ]);
  });

  it("refuses keyboard and toolbar zoom while marks exist, and unlocks after erase or attach reset", async () => {
    const harness = createHarness();
    const { capability, view } = await attachAnnotationTab(harness);
    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });

    emitAnnotationBinding(
      view,
      { type: "stateChanged", mode: "select", markCount: 1 },
      77,
    );
    const preventDefault = vi.fn();
    await controlAnnotationZoom(harness, capability, "zoomIn");
    view.emit(
      "before-input-event",
      { preventDefault },
      { type: "keyDown", key: "+", meta: true },
    );
    expect(view.zoomFactor).toBe(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);

    emitAnnotationBinding(
      view,
      { type: "stateChanged", mode: "erase", markCount: 0 },
      77,
    );
    await controlAnnotationZoom(harness, capability, "zoomIn");
    expect(view.zoomFactor).toBe(1.1);

    emitAnnotationBinding(
      view,
      { type: "stateChanged", mode: "select", markCount: 2 },
      77,
    );
    await controlAnnotationZoom(harness, capability, "resetZoom");
    expect(view.zoomFactor).toBe(1.1);

    emitAnnotationBinding(
      view,
      { type: "attachRequested", payload: VALID_ATTACH_PAYLOAD },
      77,
    );
    await flush();
    expect(harness.annotationAttached).toHaveLength(1);
    reportAttachResult(harness, "window-1", "attached");
    await flush();
    await controlAnnotationZoom(harness, capability, "resetZoom");
    expect(view.zoomFactor).toBe(1);
  });

  it("counts a tab's zoom from its window's, for the status, a step and a reset", async () => {
    const harness = createHarnessWithOptions({ windowZoom: 1.25 });
    const { capability, view } = await attachAnnotationTab(harness);
    // Electron opens a tab at its window's zoom.
    view.zoomFactor = 1.25;
    const shownZoom = () => harness.nativeTabStatuses.at(-1)?.zoomPercent;

    // 100% to 110%, 125% and 150%.
    await controlAnnotationZoom(harness, capability, "zoomIn");
    await controlAnnotationZoom(harness, capability, "zoomIn");
    await controlAnnotationZoom(harness, capability, "zoomIn");
    expect(view.zoomFactor).toBeCloseTo(1.875, 6);
    expect(shownZoom()).toBe(150);

    view.emit(
      "before-input-event",
      { preventDefault: () => undefined },
      { type: "keyDown", key: "+", meta: true },
    );
    await flush();
    expect(view.zoomFactor).toBeCloseTo(2.1875, 6);
    expect(shownZoom()).toBe(175);

    await controlAnnotationZoom(harness, capability, "resetZoom");
    expect(view.zoomFactor).toBeCloseTo(1.25, 6);
    expect(shownZoom()).toBe(100);
  });

  it("keeps the bundle when attachResult reports failed", async () => {
    const harness = createHarness();
    const { capability, view } = await attachAnnotationTab(harness);
    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });
    emitAnnotationBinding(
      view,
      { type: "stateChanged", mode: "select", markCount: 1 },
      77,
    );
    emitAnnotationBinding(
      view,
      { type: "attachRequested", payload: VALID_ATTACH_PAYLOAD },
      77,
    );
    await flush();
    expect(harness.annotationAttached).toHaveLength(1);
    reportAttachResult(harness, "window-1", "failed");
    await flush();
    await controlAnnotationZoom(harness, capability, "zoomIn");
    expect(view.zoomFactor).toBe(1);
  });

  it("resets the overlay when attachResult reports attached", async () => {
    const harness = createHarness();
    const { capability, view } = await attachAnnotationTab(harness);
    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });
    emitAnnotationBinding(
      view,
      { type: "stateChanged", mode: "select", markCount: 1 },
      77,
    );
    emitAnnotationBinding(
      view,
      { type: "attachRequested", payload: VALID_ATTACH_PAYLOAD },
      77,
    );
    await flush();
    expect(harness.annotationAttached).toHaveLength(1);
    reportAttachResult(harness, "window-1", "attached");
    await flush();
    await controlAnnotationZoom(harness, capability, "zoomIn");
    expect(view.zoomFactor).toBe(1.1);
  });

  it("keeps the bundle when the attach ack times out", async () => {
    vi.useFakeTimers();
    try {
      const harness = createHarness();
      const { capability, view } = await attachAnnotationTab(harness);
      await expect(
        harness.manager.annotations.start("window-1", BASE_KEY),
      ).resolves.toEqual({ ok: true });
      emitAnnotationBinding(
        view,
        { type: "stateChanged", mode: "select", markCount: 1 },
        77,
      );
      emitAnnotationBinding(
        view,
        { type: "attachRequested", payload: VALID_ATTACH_PAYLOAD },
        77,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.annotationAttached).toHaveLength(1);
      await controlAnnotationZoom(harness, capability, "zoomIn");
      expect(view.zoomFactor).toBe(1);
      await vi.runAllTimersAsync();
      await controlAnnotationZoom(harness, capability, "zoomIn");
      expect(view.zoomFactor).toBe(1);
      reportAttachResult(harness, "window-1", "attached");
      await vi.advanceTimersByTimeAsync(0);
      await controlAnnotationZoom(harness, capability, "zoomIn");
      expect(view.zoomFactor).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a late or unknown attachResult and a wrong-window ack", async () => {
    const harness = createHarness();
    const { capability, view } = await attachAnnotationTab(harness);
    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });
    emitAnnotationBinding(
      view,
      { type: "stateChanged", mode: "select", markCount: 1 },
      77,
    );
    emitAnnotationBinding(
      view,
      { type: "attachRequested", payload: VALID_ATTACH_PAYLOAD },
      77,
    );
    await flush();
    const annotationId = harness.annotationAttached[0]?.payload.annotationId;
    if (annotationId === undefined) {
      throw new Error("expected attached annotation id");
    }
    harness.manager.annotations.reportAttachResult("window-1", {
      annotationId: "ann-unknown",
      status: "attached",
    });
    harness.manager.annotations.reportAttachResult("window-2", {
      annotationId,
      status: "attached",
    });
    await flush();
    await controlAnnotationZoom(harness, capability, "zoomIn");
    expect(view.zoomFactor).toBe(1);
    reportAttachResult(harness, "window-1", "failed");
    await flush();
    harness.manager.annotations.reportAttachResult("window-1", {
      annotationId,
      status: "attached",
    });
    await flush();
    await controlAnnotationZoom(harness, capability, "zoomIn");
    expect(view.zoomFactor).toBe(1);
  });

  it("fails a pending attach ack when the session ends", async () => {
    const harness = createHarness();
    const { capability, view } = await attachAnnotationTab(harness);
    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });
    emitAnnotationBinding(
      view,
      { type: "attachRequested", payload: VALID_ATTACH_PAYLOAD },
      77,
    );
    await flush();
    const annotationId = harness.annotationAttached[0]?.payload.annotationId;
    if (annotationId === undefined) {
      throw new Error("expected attached annotation id");
    }
    harness.manager.annotations.cancel("window-1", BASE_KEY);
    await flush();
    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });
    emitAnnotationBinding(
      view,
      { type: "stateChanged", mode: "select", markCount: 1 },
      77,
    );
    harness.manager.annotations.reportAttachResult("window-1", {
      annotationId,
      status: "attached",
    });
    await flush();
    await controlAnnotationZoom(harness, capability, "zoomIn");
    expect(view.zoomFactor).toBe(1);
  });

  it("ends an annotation session when its native guest moves to another surface", async () => {
    const harness = createHarness();
    const { bindingId, capability, view } = await attachAnnotationTab(harness);
    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });
    emitAnnotationBinding(
      view,
      { type: "attachRequested", payload: VALID_ATTACH_PAYLOAD },
      77,
    );
    await flush();
    const movedKey = { ...BASE_KEY, paneId: "pane-2" };

    expect(
      harness.manager.attachSurface("window-1", {
        ...capability,
        bindingId,
        surface: movedKey,
      }),
    ).toBe(true);
    await flush();

    expect(annotationEventTypes(harness)).toContainEqual({
      type: "ended",
      reason: "tile-close",
    });
    await expect(
      harness.manager.annotations.start("window-1", movedKey),
    ).resolves.toEqual({ ok: true });
  });

  it("ends an annotation session when the host renderer reloads", async () => {
    const harness = createHarness();
    await attachAnnotationTab(harness);
    await expect(
      harness.manager.annotations.start("window-1", BASE_KEY),
    ).resolves.toEqual({ ok: true });
    const hostWebContents = harness.windows.get("window-1")?.webContents;
    if (hostWebContents === undefined) throw new Error("expected host window");

    hostWebContents.emit(
      "did-start-navigation",
      {},
      "http://localhost:31873/",
      false,
      true,
      1,
      1,
    );

    expect(annotationEventTypes(harness)).toContainEqual({
      type: "ended",
      reason: "reload",
    });
  });
});

describe("BrowserViewManager visibility reconcile on window loss", () => {
  it("reports viewed:false the moment a visible tab's window disappears, and stays silent on the next reconcile", async () => {
    const harness = createHarness();
    await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const statusesBeforeLoss = harness.nativeTabStatuses.length;
    expect(harness.nativeTabStatuses.at(-1)?.viewed).toBe(true);

    // The window this tile was parented to is gone (closed/destroyed) -
    // reconcileBoundWindows must notice on the very next window-change pass.
    harness.windows.delete("window-1");
    harness.emitWindowChange();

    const statusesAfterFirstReconcile = harness.nativeTabStatuses.length;
    expect(statusesAfterFirstReconcile).toBe(statusesBeforeLoss + 1);
    expect(harness.nativeTabStatuses.at(-1)?.viewed).toBe(false);

    // A reconcile over an entry that is ALREADY hidden must not re-emit -
    // this runs on every window-change, and a status per pass would flood
    // the renderer with no new information.
    harness.emitWindowChange();
    expect(harness.nativeTabStatuses.length).toBe(statusesAfterFirstReconcile);
  });
});

function reportAttachResult(
  harness: Harness,
  windowId: string,
  status: "attached" | "failed",
): void {
  const annotationId = harness.annotationAttached[0]?.payload.annotationId;
  if (annotationId === undefined) {
    throw new Error("expected attached annotation id");
  }
  harness.manager.annotations.reportAttachResult(windowId, {
    annotationId,
    status,
  });
}

describe("BrowserViewManager in-page window.open (Decision #22)", () => {
  interface OpenedWindow {
    readonly result: { readonly action: string };
    readonly openTileRequests: readonly BrowserViewOpenTileRequest[];
  }

  function beginLinkPress(
    harness: Harness,
    view: FakeWebContents,
    injected: boolean,
  ): void {
    vi.spyOn(harness.manager.agentFocus, "takePress").mockReturnValueOnce({
      injected,
      sender: injected ? "other" : "person",
    });
    view.emit(
      "before-mouse-event",
      { preventDefault: () => undefined },
      { type: "mouseDown", x: 1, y: 2, button: "left" },
    );
    view.emit("input-event", {}, { type: "mouseDown" });
  }

  function releaseLinkPress(view: FakeWebContents): void {
    view.emit(
      "before-mouse-event",
      { preventDefault: () => undefined },
      { type: "mouseUp", x: 1, y: 2, button: "left" },
    );
  }

  it("keeps a long click through a viewport write but cannot spend it on both down and up", async () => {
    const harness = createHarness();
    const { view, capability } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://opener.example/",
    );
    const handler = view.windowOpenHandler;
    if (handler === null) throw new Error("expected a window-open handler");
    const link = {
      url: "https://target.example/",
      frameName: "_blank",
      features: "",
      disposition: "foreground-tab",
    };
    const time = vi.spyOn(performance, "now").mockReturnValue(100);
    try {
      beginLinkPress(harness, view, false);
      time.mockReturnValue(1300);
      releaseLinkPress(view);
      handler(link);
      beginLinkPress(harness, view, false);
      handler(link);
      releaseLinkPress(view);
      handler(link);
      beginLinkPress(harness, view, false);
      releaseLinkPress(view);
      const geometry = { width: 320, height: 180, dpr: 1 };
      const viewport: BrowserViewElectronViewport = {
        ...capability,
        connectionId: "connection-1",
        revision: 1,
        intent: { mode: "fixed", width: 320, height: 180 },
        geometry,
        touch: false,
        remoteHolder: false,
      };
      const read = vi
        .spyOn(view, "executeJavaScript")
        .mockResolvedValue(geometry);
      await harness.manager.applyElectronTabViewport(viewport);
      handler(link);

      const started = Promise.withResolvers<void>();
      const readback = Promise.withResolvers<unknown>();
      read.mockImplementationOnce(() => {
        started.resolve();
        return readback.promise;
      });
      const resizing = harness.manager.applyElectronTabViewport({
        ...viewport,
        revision: 2,
      });
      await started.promise;
      beginLinkPress(harness, view, false);
      readback.resolve(geometry);
      await resizing;
      releaseLinkPress(view);
      handler(link);
      expect(
        harness.openTileRequests.map((request) => request.openerHadUserGesture),
      ).toEqual([true, true, false, true, true]);
    } finally {
      time.mockRestore();
    }
  });

  it("attributes a link after a wheel once, and never gives an injected press a previous click", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://opener.example/",
    );
    const handler = view.windowOpenHandler;
    if (handler === null) throw new Error("expected a window-open handler");
    const link = {
      url: "https://target.example/",
      frameName: "_blank",
      features: "",
      disposition: "foreground-tab",
    };
    view.emit("input-event", {}, { type: "mouseWheel", modifiers: [] });
    handler(link);
    beginLinkPress(harness, view, false);
    releaseLinkPress(view);
    handler(link);
    handler(link);
    beginLinkPress(harness, view, false);
    releaseLinkPress(view);
    beginLinkPress(harness, view, true);
    releaseLinkPress(view);
    handler(link);
    expect(
      harness.openTileRequests.map((request) => request.openerHadUserGesture),
    ).toEqual([false, true, false, false]);
  });

  async function openWindow(
    disposition: string,
    url: string,
    features: string,
  ): Promise<OpenedWindow> {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://opener.example/",
    );
    const handler = view.windowOpenHandler;
    if (handler === null) throw new Error("expected a window-open handler");
    beginLinkPress(harness, view, false);
    releaseLinkPress(view);
    const result = handler({
      url,
      frameName: features.length > 0 ? "popup" : "_blank",
      features,
      disposition,
    });
    return { result, openTileRequests: harness.openTileRequests };
  }

  beforeEach(() => {
    safelyOpenExternalMock.mockClear();
    launchExternalFromGuestMock.mockClear();
    confirmAndLaunchExternalSchemeMock.mockClear();
  });

  it("maps Chromium's background-tab disposition onto the tile request", async () => {
    const opened = await openWindow(
      "background-tab",
      "https://target.example/a",
      "",
    );
    expect(opened.result.action).toBe("deny");
    expect(opened.openTileRequests).toEqual([
      {
        ...BASE_TILE_KEY,
        url: "https://target.example/a",
        disposition: "background",
        openerHadUserGesture: true,
      },
    ]);
  });

  it("treats every other disposition as foreground", async () => {
    const opened = await openWindow(
      "foreground-tab",
      "https://target.example/b",
      "",
    );
    expect(opened.openTileRequests[0]?.disposition).toBe("foreground");
  });

  it("denies a non-http(s) target as a tile but hands a safe scheme to the OS", async () => {
    const opened = await openWindow("foreground-tab", "mailto:a@b.example", "");
    // Chromium never opens it and it never becomes a tile; the OS gets it.
    expect(opened.result.action).toBe("deny");
    expect(opened.openTileRequests).toEqual([]);
    expect(launchExternalFromGuestMock).toHaveBeenCalledWith(
      "mailto:a@b.example",
    );
    expect(safelyOpenExternalMock).not.toHaveBeenCalled();
  });

  it("denies an app deep link as a tile and routes it through the confirm hand-off", async () => {
    const opened = await openWindow("foreground-tab", "zoommtg://join", "");
    expect(opened.result.action).toBe("deny");
    expect(opened.openTileRequests).toEqual([]);
    expect(confirmAndLaunchExternalSchemeMock).toHaveBeenCalledWith(
      "zoommtg://join",
    );
    expect(launchExternalFromGuestMock).not.toHaveBeenCalled();
  });

  it("keeps an about:blank open in the session as a tile", async () => {
    // A page can mint a blank tab and navigate it itself.
    const opened = await openWindow("foreground-tab", "", "");
    expect(opened.result.action).toBe("deny");
    expect(opened.openTileRequests).toEqual([
      {
        ...BASE_TILE_KEY,
        url: "about:blank",
        disposition: "foreground",
        openerHadUserGesture: true,
      },
    ]);
    expect(safelyOpenExternalMock).not.toHaveBeenCalled();
  });

  it("leaves a real popup (non-empty features) as a native window", async () => {
    const opened = await openWindow(
      "new-window",
      "https://target.example/popup",
      "width=400,height=300",
    );
    expect(opened.result).toMatchObject({
      action: "allow",
      outlivesOpener: false,
    });
    expect(opened.openTileRequests).toEqual([]);
    expect(safelyOpenExternalMock).not.toHaveBeenCalled();
  });

  describe("when the account main was signed in as leaves", () => {
    it("closes a guest no stream holds a birth for", async () => {
      const harness = createHarness();
      // Accepted and never released: nothing but this call reaches it.
      const orphan = await harness.manager.ensureTab("window-1", {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "orphan-tab",
        requestedUrl: "https://example.com/",
        profile: "primary",
        remoteRoute: false,
        seedStorageState: null,
        connectionId: null,
      });
      await harness.manager.acceptTab(orphan);
      const guest = harness.guests.at(-1);
      if (guest === undefined) throw new Error("expected native guest");

      await harness.manager.closeDepartedAccountGuests();

      expect(guest.closeCalls).toBe(1);
    });

    it("closes a popup window a guest opened", async () => {
      const harness = createHarness();
      const { view } = await attachNativeTab(
        harness,
        "window-1",
        BASE_KEY,
        "https://opener.example/",
      );
      const handler = view.windowOpenHandler;
      if (handler === null) throw new Error("expected a window-open handler");
      const popup = openPopupThroughHandler(harness, handler, view, {
        url: "https://accounts.example/sign-in",
        frameName: "sign-in",
        features: "width=400,height=300",
        disposition: "new-window",
      });

      await harness.manager.closeDepartedAccountGuests();

      expect(popup.closeCalls).toBe(1);
    });
  });

  it("denies a real popup opened without a recent user gesture", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://opener.example/",
    );
    const handler = view.windowOpenHandler;
    if (handler === null) throw new Error("expected a window-open handler");
    const result = handler({
      url: "https://target.example/popup",
      frameName: "popup",
      features: "width=400,height=300",
      disposition: "new-window",
    });
    expect(result).toEqual({ action: "deny" });
    expect(harness.openTileRequests).toEqual([]);
  });

  it("denies a real popup once the concurrent-popup cap is filled", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://opener.example/",
    );
    const handler = view.windowOpenHandler;
    if (handler === null) throw new Error("expected a window-open handler");
    for (let i = 0; i < MAX_BROWSER_VIEW_POPUPS; i += 1) {
      openPopupThroughHandler(harness, handler, view, {
        url: "https://target.example/popup",
        frameName: "popup",
        features: "width=400,height=300",
        disposition: "new-window",
      });
    }
    view.emit("input-event", {}, { type: "mouseDown" });
    const result = handler({
      url: "https://target.example/popup",
      frameName: "popup",
      features: "width=400,height=300",
      disposition: "new-window",
    });
    expect(result).toEqual({ action: "deny" });
  });

  it("installs the popup policy recursively so a popup-of-popup is governed", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://opener.example/",
    );
    const handler = view.windowOpenHandler;
    if (handler === null) throw new Error("expected a window-open handler");
    const popup = openPopupThroughHandler(harness, handler, view, {
      url: "https://opener.example/popup",
      frameName: "popup",
      features: "width=400,height=300",
      disposition: "new-window",
    });

    const popupHandler = popup.webContents.windowOpenHandler;
    expect(popupHandler).toEqual(expect.any(Function));
    if (popupHandler === null || popupHandler === undefined) {
      throw new Error("expected a popup window-open handler");
    }
    // The policy is installed exactly once - one navigation tracker per popup.
    expect(popup.webContents.listenerCount("did-navigate")).toBe(1);

    // The popup can open a tile of its own, routed onto the opener's surface.
    popup.webContents.emit("input-event", {}, { type: "mouseDown" });
    expect(
      popupHandler({
        url: "https://target.example/tile",
        frameName: "_blank",
        features: "",
        disposition: "foreground-tab",
      }),
    ).toEqual({ action: "deny" });
    expect(harness.openTileRequests).toContainEqual({
      ...BASE_TILE_KEY,
      url: "https://target.example/tile",
      disposition: "foreground",
      openerHadUserGesture: true,
    });

    // And a native popup-of-popup gets its OWN governed contents.
    const nestedPopup = openPopupThroughHandler(
      harness,
      popupHandler,
      popup.webContents,
      {
        url: "https://target.example/nested",
        frameName: "popup",
        features: "width=400,height=300",
        disposition: "new-window",
      },
    );
    expect(nestedPopup.webContents.windowOpenHandler).toEqual(
      expect.any(Function),
    );
    expect(nestedPopup.webContents.listenerCount("did-navigate")).toBe(1);
  });

  it("adopts the contents Electron pre-created and keeps options chrome-only", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://opener.example/",
    );
    const handler = view.windowOpenHandler;
    if (handler === null) throw new Error("expected a window-open handler");
    view.emit("input-event", {}, { type: "mouseDown" });
    const result = handler({
      url: "https://target.example/popup",
      frameName: "popup",
      features: "width=400,height=300",
      disposition: "new-window",
    });
    if (result.action !== "allow") throw new Error("expected a popup allow");
    // No webPreferences may travel with an adopted contents - the adopted
    // contents already carry the opener's hardened prefs and session.
    expect(result.overrideBrowserWindowOptions).not.toHaveProperty(
      "webPreferences",
    );
    const adopted = fakeAdoptedContents();
    const returned = result.createWindow({ webContents: adopted });
    // Electron's contract: createWindow returns the adopted contents.
    expect(returned).toBe(adopted);
    const created = harness.createdPopupWindows.at(-1);
    if (created === undefined)
      throw new Error("expected a created popup window");
    expect(created.adopted).toBe(adopted);
    expect(harness.registeredPopupWebContents).toContain(
      created.window.webContents,
    );
    expect(created.window.webContents.windowOpenHandler).toEqual(
      expect.any(Function),
    );
  });

  it("resolves a popup's own window.open against the popup, not the tile", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://tile.example/home",
    );
    const handler = view.windowOpenHandler;
    if (handler === null) throw new Error("expected a window-open handler");
    const popup = openPopupThroughHandler(harness, handler, view, {
      url: "https://accounts.example/oauth",
      frameName: "popup",
      features: "width=400,height=300",
      disposition: "new-window",
    });
    // The popup navigates within its own origin...
    popup.webContents.emit("did-navigate", {}, "https://accounts.example/pick");
    const popupHandler = popup.webContents.windowOpenHandler;
    if (popupHandler === null || popupHandler === undefined) {
      throw new Error("expected a popup window-open handler");
    }
    // ...then opens a RELATIVE target. It must resolve against the popup's
    // current location, never the original tile's - the popup-of-popup fix.
    popupHandler({
      url: "/add-account",
      frameName: "_blank",
      features: "",
      disposition: "foreground-tab",
    });
    expect(harness.openTileRequests).toContainEqual({
      ...BASE_TILE_KEY,
      url: "https://accounts.example/add-account",
      disposition: "foreground",
      openerHadUserGesture: false,
    });
  });
});

function requireGuest(harness: Harness): FakeWebContents {
  const guest = harness.guests.at(-1);
  if (guest === undefined) throw new Error("expected renderer guest");
  return guest;
}

function expectRendererGuestMint(harness: Harness): void {
  expect(harness.attachMints.length).toBeGreaterThan(0);
  expect(harness.guests).toHaveLength(harness.attachMints.length);
}

describe("BrowserViewManager renderer guest capability", () => {
  const nativeKey = {
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
  } as const;

  it("provisions, accepts, and navigates a guest without allocating a view", async () => {
    const harness = createHarnessWithOptions({
      requireLoadedTargetForPageCommands: true,
    });
    const provisioned = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/target",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: {
        cookies: [],
        origins: [
          {
            origin: "https://example.com",
            localStorage: [{ name: "token", value: "carried" }],
          },
        ],
        forgetLedgerAcked: 0,
        primaryJar: {
          userId: null,
          unansweredRemovalSites: null,
          unsentRemovalSites: [],
          removalGeneration: 0,
        },
        homePartition: null,
      },
      connectionId: null,
    });

    expectRendererGuestMint(harness);
    expect(harness.attachMints).toEqual([
      {
        windowId: "window-1",
        registrationId: provisioned.registrationId,
        partition: expect.any(String),
        requestKeys: ["onAttached", "partition"],
      },
    ]);
    const guest = requireGuest(harness);
    expect(harness.seededWebContents).toEqual([guest]);
    expect(guest.loadUrls).toEqual(["about:blank"]);
    expect(guest.lifecycle).toEqual([
      "loadURL",
      "Page.enable",
      "Runtime.enable",
      "Network.enable",
      "DOM.enable",
      "Page.setInterceptFileChooserDialog",
      "Page.addScriptToEvaluateOnNewDocument",
    ]);

    await harness.manager.acceptTab(provisioned);
    await guest.debugger.until(() =>
      guest.lifecycle.includes("Page.removeScriptToEvaluateOnNewDocument"),
    );

    expect(guest.loadUrls).toEqual([
      "about:blank",
      "https://example.com/target",
    ]);
    expect(guest.lifecycle).toEqual([
      "loadURL",
      "Page.enable",
      "Runtime.enable",
      "Network.enable",
      "DOM.enable",
      "Page.setInterceptFileChooserDialog",
      "Page.addScriptToEvaluateOnNewDocument",
      "loadURL",
      "Page.removeScriptToEvaluateOnNewDocument",
    ]);
    expectRendererGuestMint(harness);
  });

  it("reports guest status and tears the guest down on crash", async () => {
    const harness = createHarness();
    const statuses: BrowserViewNativeTabStatusChange[] = [];
    harness.manager.onNativeTabStatusChange((change) => {
      statuses.push(change);
    });
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(ready);
    const guest = requireGuest(harness);
    guest.title = "Example Domain";
    guest.emit("did-navigate", {}, "https://example.com/", 200, "OK");

    expect(statuses.at(-1)).toMatchObject({
      ...nativeKey,
      registrationId: ready.registrationId,
      url: "https://example.com/",
      title: "Example Domain",
      status: "ready",
    });

    guest.emit("render-process-gone", {}, { reason: "crashed" });

    expect(statuses.at(-1)).toMatchObject({
      ...nativeKey,
      registrationId: ready.registrationId,
      status: "dead",
      reason: "crashed",
    });
    expect(harness.releasedRendererGuests).toEqual([ready.registrationId]);
    expect(guest.closeCalls).toBe(1);
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(false);
    expectRendererGuestMint(harness);
  });

  it("dispatches CDP against the guest capability", async () => {
    const harness = createHarness();
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    const guest = requireGuest(harness);

    await expect(
      harness.manager.dispatchElectronTabCdp({
        refusal: noRefusal,
        ...nativeKey,
        registrationId: ready.registrationId,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: { kind: "cdpGetFrameTree" },
      }),
    ).resolves.toMatchObject({ kind: "cdpGetFrameTree", ok: true });
    expect(
      guest.debugger.commands.some(
        ({ method }) => method === "Page.getFrameTree",
      ),
    ).toBe(true);
  });

  it("captures a page from the guest webContents without a native view", async () => {
    const harness = createHarness();
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(ready);
    expect(
      harness.manager.attachSurface("window-1", {
        ...nativeKey,
        registrationId: ready.registrationId,
        bindingId: "binding-1",
        surface: BASE_KEY,
      }),
    ).toBe(true);
    const guest = requireGuest(harness);
    guest.emit("did-navigate", {}, "https://example.com/", 200, "OK");

    const capture = await harness.manager.capturePage("window-1", BASE_KEY);
    expect(capture.mediaType).toBe("image/png");
    expect(capture.byteLength).toBe(3);
    expect(guest.lifecycle).toContain("capturePage");
    expectRendererGuestMint(harness);
  });

  it("rejects a stale registration against a newer incarnation of the same tab", async () => {
    const harness = createHarness();
    const input = {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary" as const,
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    };
    const first = await harness.manager.ensureTab("window-1", input);
    await harness.manager.acceptTab(first);
    await expect(harness.manager.releaseTab(first)).resolves.toBe(true);

    const second = await harness.manager.ensureTab("window-1", input);
    expect(second.registrationId).not.toBe(first.registrationId);
    const live = requireGuest(harness);
    expect(live.loadUrls).toEqual(["about:blank"]);

    await expect(harness.manager.acceptTab(first)).rejects.toThrow(
      "Electron browser tab is not provisioned.",
    );
    expect(live.loadUrls).toEqual(["about:blank"]);
    await expect(
      harness.manager.controlElectronTab("window-1", {
        ...nativeKey,
        registrationId: first.registrationId,
        action: { kind: "reload" },
        origin: "app",
      }),
    ).resolves.toBe(false);
    expect(live.reloadCalls).toBe(0);
    await expect(
      harness.manager.dispatchElectronTabCdp({
        refusal: noRefusal,
        ...nativeKey,
        registrationId: first.registrationId,
        target: { kind: "root" },
        sendsFingerPairs: false,
        command: { kind: "cdpGetFrameTree" },
      }),
    ).resolves.toMatchObject({
      kind: "cdpGetFrameTree",
      ok: false,
      error: { kind: "tab_not_found" },
    });
    await expect(harness.manager.releaseTab(first)).resolves.toBe(false);
    expect(live.closeCalls).toBe(0);
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(true);

    await harness.manager.acceptTab(second);
    expect(live.loadUrls).toEqual(["about:blank", "https://example.com/"]);
  });

  it("releaseTab of a live guest calls releaseRendererGuest and does not leak the entry", async () => {
    const harness = createHarness();
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(ready);
    const guest = requireGuest(harness);

    await expect(harness.manager.releaseTab(ready)).resolves.toBe(true);

    expect(harness.releasedRendererGuests).toEqual([ready.registrationId]);
    expect(guest.closeCalls).toBe(1);
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(false);
    expect(harness.guests).toHaveLength(1);
    expectRendererGuestMint(harness);
  });

  it("releases isolated-profile storage when the last guest tab of that session closes", async () => {
    const harness = createHarness();
    const isolatedSession = "session-private";
    const ensureIsolated = (
      tabId: string,
    ): Promise<BrowserViewNativeTabCapability> =>
      harness.manager.ensureTab("window-1", {
        hostId: "host-1",
        sessionId: isolatedSession,
        tabId,
        requestedUrl: `https://example.com/${tabId}`,
        profile: "isolated",
        remoteRoute: false,
        seedStorageState: null,
        connectionId: null,
      });

    const first = await ensureIsolated("tab-1");
    const second = await ensureIsolated("tab-2");
    await harness.manager.acceptTab(first);
    await harness.manager.acceptTab(second);

    expect(harness.attachMints.map((mint) => mint.partition)).toEqual([
      `traycer-isolated-${isolatedSession}`,
      `traycer-isolated-${isolatedSession}`,
    ]);
    expectRendererGuestMint(harness);

    await harness.manager.releaseTab(first);
    expect(harness.releasedIsolatedSessions).toEqual([]);
    expect(harness.releasedRendererGuests).toEqual([first.registrationId]);

    await harness.manager.releaseTab(second);
    expect(harness.releasedIsolatedSessions).toEqual([
      { profile: "isolated", sessionId: isolatedSession },
    ]);
    expect(harness.releasedRendererGuests).toEqual([
      first.registrationId,
      second.registrationId,
    ]);
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(false);
  });

  // "Show here" replaces the guest: the old window's is closed before the new
  // window's exists. For an isolated session that close used to be the last
  // guest, so it cleared the partition the replacement was then born into -
  // a move signed the tab out. The partition has to outlive the handover.
  it("keeps an isolated session's partition when its only guest is re-homed to another window", async () => {
    const harness = createHarness();
    const isolatedSession = "session-private";
    const ensureInput = {
      hostId: "host-1",
      sessionId: isolatedSession,
      tabId: "tab-1",
      requestedUrl: "https://example.com/private",
      profile: "isolated",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    } as const;
    const ready = await harness.manager.ensureTab("window-1", ensureInput);
    await harness.manager.acceptTab(ready);

    const transferred = await harness.manager.ensureTab(
      "window-2",
      ensureInput,
    );
    expect(transferred.registrationId).not.toBe(ready.registrationId);
    expect(harness.attachMints.map((mint) => mint.partition)).toEqual([
      `traycer-isolated-${isolatedSession}`,
      `traycer-isolated-${isolatedSession}`,
    ]);
    // The old guest is gone, the partition is not.
    expect(harness.releasedRendererGuests).toEqual([ready.registrationId]);
    expect(harness.releasedIsolatedSessions).toEqual([]);

    // The replacement is the session's last guest now; its close releases.
    await harness.manager.releaseTab(transferred);
    expect(harness.releasedIsolatedSessions).toEqual([
      { profile: "isolated", sessionId: isolatedSession },
    ]);
  });

  // The other side of the same rule: a partition kept for a successor that
  // never arrives is released after all - exactly once, although both the
  // failed birth's own cleanup and the replacement it was meant to complete
  // reach the decision.
  it("releases an isolated session's partition once when the re-homed guest's birth fails", async () => {
    const harness = createHarness();
    const isolatedSession = "session-private";
    const ensureInput = {
      hostId: "host-1",
      sessionId: isolatedSession,
      tabId: "tab-1",
      requestedUrl: "https://example.com/private",
      profile: "isolated",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    } as const;
    const ready = await harness.manager.ensureTab("window-1", ensureInput);
    await harness.manager.acceptTab(ready);

    const seedHold = harness.holdNextGuestSeed();
    const seededBeforeMove = harness.seededWebContents.length;
    const move = harness.manager.ensureTab("window-2", ensureInput);
    await harness.until(
      () => harness.seededWebContents.length === seededBeforeMove + 1,
    );
    expect(harness.releasedIsolatedSessions).toEqual([]);

    harness.rejectPendingGuestReady(new Error("webview guest birth failed"));
    await expect(move).rejects.toThrow("webview guest birth failed");
    seedHold.resolve();
    await harness.until(() => harness.releasedIsolatedSessions.length === 1);
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(false);
    expect(harness.manager.hasNativeTabsForWindow("window-2")).toBe(false);
    expect(harness.releasedIsolatedSessions).toEqual([
      { profile: "isolated", sessionId: isolatedSession },
    ]);
  });

  // The same failure, and then what the host actually does next: it retries
  // the tab. The release that failure triggered has only STARTED - the IPC
  // fires `releaseBrowserViewSession` and forgets it, and `clearStorageData()`
  // is async - while Electron hands the retry the very same in-memory
  // partition for the same name. A guest minted now is born into the jar that
  // clear is emptying and loses its cookies and localStorage seconds after it
  // loads, which reads as "the private session signed itself out".
  it("holds a retry of a failed re-home until the isolated clear has finished", async () => {
    const harness = createHarness();
    const isolatedSession = "session-private";
    const partition = `traycer-isolated-${isolatedSession}`;
    const ensureInput = {
      hostId: "host-1",
      sessionId: isolatedSession,
      tabId: "tab-1",
      requestedUrl: "https://example.com/private",
      profile: "isolated",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    } as const;
    const ready = await harness.manager.ensureTab("window-1", ensureInput);
    await harness.manager.acceptTab(ready);

    const seedHold = harness.holdNextGuestSeed();
    const seededBeforeMove = harness.seededWebContents.length;
    const move = harness.manager.ensureTab("window-2", ensureInput);
    await harness.until(
      () => harness.seededWebContents.length === seededBeforeMove + 1,
    );
    harness.rejectPendingGuestReady(new Error("webview guest birth failed"));
    await expect(move).rejects.toThrow("webview guest birth failed");
    seedHold.resolve();
    await harness.until(() => harness.releasedIsolatedSessions.length === 1);
    expect(harness.releasedIsolatedSessions).toEqual([
      { profile: "isolated", sessionId: isolatedSession },
    ]);

    // That release is in flight: the jar is being emptied right now.
    const clearing = Promise.withResolvers<void>();
    partitionReleaseGates.set(partition, clearing.promise);
    const mintsBeforeRetry = harness.attachMints.length;

    const releaseCheck = waitForPartitionReleaseCheck(partition);
    const retry = harness.manager.ensureTab("window-2", ensureInput);
    await releaseCheck;
    // Reddens without the barrier: `ensureTab` mints the guest on the spot, so
    // this has already grown by one and the new guest is holding the partition
    // the clear is about to empty.
    expect(harness.attachMints).toHaveLength(mintsBeforeRetry);

    // The gate is deliberately left in the map after it settles: the real
    // release lifts its own barrier, and a birth must not spin waiting for
    // that to happen.
    clearing.resolve();
    const retried = await retry;
    await harness.manager.acceptTab(retried);
    expect(harness.attachMints).toHaveLength(mintsBeforeRetry + 1);
    expect(harness.attachMints.at(-1)?.partition).toBe(partition);
    expect(retried.registrationId).not.toBe(ready.registrationId);
    // One release, not two: the retry is a fresh birth into a jar that has
    // finished being cleared, and owes nothing of its own.
    expect(harness.releasedIsolatedSessions).toHaveLength(1);
  });

  // A sibling tab reaches the same jar by another door: its ensure is an
  // ordinary cold mint with no knowledge of the close that started the clear.
  // The barrier is per PARTITION for that reason - a guard on the retry path
  // alone would leave this one exactly as broken as it was.
  it("holds a sibling tab's cold ensure while the session's jar is being cleared", async () => {
    const harness = createHarness();
    const isolatedSession = "session-private";
    const partition = `traycer-isolated-${isolatedSession}`;
    const clearing = Promise.withResolvers<void>();
    partitionReleaseGates.set(partition, clearing.promise);
    const releaseCheck = waitForPartitionReleaseCheck(partition);

    const sibling = harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: isolatedSession,
      tabId: "tab-2",
      requestedUrl: "https://example.com/private/second",
      profile: "isolated",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await releaseCheck;
    expect(harness.attachMints).toEqual([]);

    clearing.resolve();
    const born = await sibling;
    await harness.manager.acceptTab(born);
    expect(harness.attachMints.map((mint) => mint.partition)).toEqual([
      partition,
    ]);
  });

  // The mirror of the two above, and the half a barrier cannot answer: here the
  // BIRTH is already under way and the CLEAR has not started. A sibling tab
  // whose `<webview>` is minted but whose `onAttached` has not run has no
  // registry entry, so the closing tab's release scan reads it as the
  // session's last guest and empties the jar the minted guest already lives in.
  it("keeps an isolated session's partition while a sibling tab is minted but unattached", async () => {
    const harness = createHarness();
    const isolatedSession = "session-private";
    const base = {
      hostId: "host-1",
      sessionId: isolatedSession,
      requestedUrl: "https://example.com/private",
      profile: "isolated",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    } as const;
    const first = await harness.manager.ensureTab("window-1", {
      ...base,
      tabId: "tab-1",
    });
    await harness.manager.acceptTab(first);

    const attachHold = harness.holdNextGuestAttach();
    const sibling = harness.manager.ensureTab("window-1", {
      ...base,
      tabId: "tab-2",
    });
    await harness.until(() => harness.attachMints.length === 2);
    expect(harness.attachMints).toHaveLength(2);

    await harness.manager.releaseTab(first);
    // Reddens without the deferral: the scan finds no surviving sibling and
    // releases the partition the second guest is being born into.
    expect(harness.releasedIsolatedSessions).toEqual([]);

    attachHold.resolve();
    const born = await sibling;
    await harness.manager.acceptTab(born);
    // The debt is re-asked when that birth ends, and the now-registered
    // sibling answers it: still no release.
    expect(harness.releasedIsolatedSessions).toEqual([]);

    await harness.manager.releaseTab(born);
    expect(harness.releasedIsolatedSessions).toEqual([
      { profile: "isolated", sessionId: isolatedSession },
    ]);
  });

  // A third window takes the move over while the replacement is still being
  // born. The replacement rejects with the supersede error, and the third
  // window's ensure is an ordinary COLD mint that carries no reference to the
  // entry whose close skipped the partition release - so if it fails before it
  // has an entry of its own, nothing is left to carry the partition out and an
  // isolated session's cookies outlive every guest that ever held them.
  it("releases an isolated session's partition when a third window takes the move over and then fails", async () => {
    const harness = createHarness();
    const isolatedSession = "session-private";
    const ensureInput = {
      hostId: "host-1",
      sessionId: isolatedSession,
      tabId: "tab-1",
      requestedUrl: "https://example.com/private",
      profile: "isolated",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    } as const;
    const ready = await harness.manager.ensureTab("window-1", ensureInput);
    await harness.manager.acceptTab(ready);

    // The replacement's guest never attaches, so it holds no entry when it is
    // superseded - the shape in which the supersede has nothing to close.
    harness.holdNextGuestAttach();
    const move = harness.manager.ensureTab("window-2", ensureInput);
    await harness.until(() => harness.attachMints.length === 2);
    expect(harness.releasedIsolatedSessions).toEqual([]);

    harness.rejectNextGuestReady(new Error("third window guest birth failed"));
    const third = harness.manager.ensureTab("window-1", ensureInput);

    await expect(move).rejects.toThrow(
      "native tab ensure superseded by another window",
    );
    await expect(third).rejects.toThrow("third window guest birth failed");
    await harness.until(() => harness.releasedIsolatedSessions.length === 1);

    // Redden: with the obligation living in the replacement's own rejection
    // handler, the third window's in-flight record made it return, and the
    // partition was never released.
    expect(harness.releasedIsolatedSessions).toEqual([
      { profile: "isolated", sessionId: isolatedSession },
    ]);
  });

  // Two tabs of ONE isolated session re-homed together, which is how the host
  // restores or rebinds a session: both replacements are in flight, and the
  // first one's failure must not clear the partition the second is on its way
  // into. Neither tab has a registry entry while its guest is held before
  // `onAttached`, so `releaseIsolatedSessionStorage`'s own sibling check -
  // which reads REGISTERED guests - cannot see the one still coming. The debt
  // has to be owed per session and settled by the LAST birth to end.
  it("keeps an isolated session's partition while a sibling tab's re-home is still in flight", async () => {
    const harness = createHarness();
    const isolatedSession = "session-private";
    const tabInput = (tabId: string) =>
      ({
        hostId: "host-1",
        sessionId: isolatedSession,
        tabId,
        requestedUrl: `https://example.com/private/${tabId}`,
        profile: "isolated",
        remoteRoute: false,
        seedStorageState: null,
        connectionId: null,
      }) as const;
    const firstTab = await harness.manager.ensureTab(
      "window-1",
      tabInput("tab-1"),
    );
    await harness.manager.acceptTab(firstTab);
    const secondTab = await harness.manager.ensureTab(
      "window-1",
      tabInput("tab-2"),
    );
    await harness.manager.acceptTab(secondTab);

    // Both siblings move to window-2, and both replacements are held before
    // their guests attach - so neither is registered.
    harness.holdNextGuestAttach();
    const moveFirst = harness.manager.ensureTab("window-2", tabInput("tab-1"));
    await harness.until(() => harness.attachMints.length === 3);
    const secondHold = harness.holdNextGuestAttach();
    const moveSecond = harness.manager.ensureTab("window-2", tabInput("tab-2"));
    await harness.until(() => harness.attachMints.length === 4);
    expect(harness.releasedIsolatedSessions).toEqual([]);

    // Tab 1's replacement is taken over by a third window whose own cold mint
    // then fails: tab 1 has nothing coming any more, but tab 2 still does.
    harness.rejectNextGuestReady(new Error("third window guest birth failed"));
    const thirdForFirst = harness.manager.ensureTab(
      "window-1",
      tabInput("tab-1"),
    );
    await expect(moveFirst).rejects.toThrow(
      "native tab ensure superseded by another window",
    );
    await expect(thirdForFirst).rejects.toThrow(
      "third window guest birth failed",
    );

    // Redden: a debt owed per GUEST KEY asks only whether anything is still
    // coming for tab 1, answers no, and clears the jar tab 2 is about to be
    // born into - signing the session out mid-move.
    expect(harness.releasedIsolatedSessions).toEqual([]);

    // Tab 2 arrives into the partition its predecessors held, and the session
    // is released only when that last survivor goes.
    secondHold.resolve();
    const movedSecond = await moveSecond;
    expect(harness.releasedIsolatedSessions).toEqual([]);
    expect(harness.attachMints.map((mint) => mint.partition)).toEqual(
      new Array(5).fill(`traycer-isolated-${isolatedSession}`),
    );

    await harness.manager.releaseTab(movedSecond);
    expect(harness.releasedIsolatedSessions).toEqual([
      { profile: "isolated", sessionId: isolatedSession },
    ]);
  });

  // The same ownership question one step earlier, and a PIN rather than a
  // regression: a replacement that got as far as an entry and is then taken
  // over by a third window keeps the partition today, because an entry exists
  // under the guest key and the third ensure therefore re-homes it rather than
  // superseding a cold mint. That is a property of `ensureTab`'s routing, not
  // of the close, so it is worth holding still - the whole point of the move
  // is that the session survives the handover however many windows join it.
  it("keeps an isolated session's partition when a replacement is taken over mid-birth", async () => {
    const harness = createHarness();
    const isolatedSession = "session-private";
    const ensureInput = {
      hostId: "host-1",
      sessionId: isolatedSession,
      tabId: "tab-1",
      requestedUrl: "https://example.com/private",
      profile: "isolated",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    } as const;
    const ready = await harness.manager.ensureTab("window-1", ensureInput);
    await harness.manager.acceptTab(ready);

    // Held at the SEED, which is after the entry exists - so this superseded
    // record has one to close.
    const seedHold = harness.holdNextGuestSeed();
    const seededBeforeMove = harness.seededWebContents.length;
    const move = harness.manager.ensureTab("window-2", ensureInput);
    await harness.until(
      () => harness.seededWebContents.length === seededBeforeMove + 1,
    );

    const third = harness.manager.ensureTab("window-1", ensureInput);
    await expect(move).rejects.toThrow(
      "native tab ensure superseded by another window",
    );
    seedHold.resolve();
    const provisioned = await third;
    await harness.manager.acceptTab(provisioned);

    // Neither close was the session's last guest, so the partition the third
    // window's guest was born into is the one the first two held.
    expect(harness.releasedIsolatedSessions).toEqual([]);
    expect(harness.attachMints.map((mint) => mint.partition)).toEqual([
      `traycer-isolated-${isolatedSession}`,
      `traycer-isolated-${isolatedSession}`,
      `traycer-isolated-${isolatedSession}`,
    ]);

    // And the survivor still owns the release when it is the last one.
    await harness.manager.releaseTab(provisioned);
    expect(harness.releasedIsolatedSessions).toEqual([
      { profile: "isolated", sessionId: isolatedSession },
    ]);
  });

  it("buffers accept until post-gate ready, and does not navigate while onAttached is held", async () => {
    const harness = createHarness();
    const latch = harness.holdNextGuestAttach();
    const requestedUrl = "https://example.com/held";
    const ensure = harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl,
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    let settled = false;
    void ensure.finally(() => {
      settled = true;
    });
    await harness.until(() => harness.attachMints.length === 1);

    expect(settled).toBe(false);
    const mint = harness.attachMints[0];
    if (mint === undefined) throw new Error("expected guest mint");
    await expect(
      harness.manager.acceptTab({
        ...nativeKey,
        registrationId: mint.registrationId,
      }),
    ).rejects.toThrow("Electron browser tab is not provisioned.");
    const guest = requireGuest(harness);
    expect(guest.loadUrls).toEqual([]);
    expect(guest.loadUrls).not.toContain(requestedUrl);

    latch.resolve();
    const provisioned = await ensure;
    expect(provisioned.registrationId).toBe(mint.registrationId);
    expect(guest.loadUrls).toEqual(["about:blank"]);

    await harness.manager.acceptTab(provisioned);
    expect(guest.loadUrls).toEqual(["about:blank", requestedUrl]);
    expectRendererGuestMint(harness);
  });

  it("rejects ensureTab when ready rejects without onAttached", async () => {
    const harness = createHarness();
    harness.rejectNextGuestReady(new Error("webview guest birth failed"));

    await expect(
      harness.manager.ensureTab("window-1", {
        ...nativeKey,
        requestedUrl: "https://example.com/failed",
        profile: "primary",
        remoteRoute: false,
        seedStorageState: null,
        connectionId: null,
      }),
    ).rejects.toThrow("webview guest birth failed");

    expect(harness.guests).toEqual([]);
    expect(harness.attachMints).toHaveLength(1);
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(false);
    expect(hostResetListenerCount(harness, "window-1")).toBe(0);
    emitHostWindowNavigation(harness, "window-1");
    expect(harness.rendererResetWindowIds).toEqual([]);
  });

  it("leaves no host reset listeners when attachRendererGuest throws before minting", async () => {
    const harness = createHarness();
    harness.throwNextGuestAttach(new Error("renderer guest attach failed"));

    await expect(
      harness.manager.ensureTab("window-1", {
        ...nativeKey,
        requestedUrl: "https://example.com/sync-throw",
        profile: "primary",
        remoteRoute: false,
        seedStorageState: null,
        connectionId: null,
      }),
    ).rejects.toThrow("renderer guest attach failed");

    expect(harness.attachMints).toEqual([]);
    expect(harness.guests).toEqual([]);
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(false);
    expect(hostResetListenerCount(harness, "window-1")).toBe(0);
    emitHostWindowNavigation(harness, "window-1");
    expect(harness.rendererResetWindowIds).toEqual([]);
    expect(harness.releasedRendererGuests).toEqual([]);
  });

  it("cleans up an isolated guest when ready rejects after the entry exists", async () => {
    const harness = createHarness();
    const seedHold = harness.holdNextGuestSeed();
    const isolatedSession = "session-private";
    const ensure = harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: isolatedSession,
      tabId: "tab-1",
      requestedUrl: "https://example.com/isolated",
      profile: "isolated",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    let settled = false;
    void ensure.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await harness.until(() => harness.seededWebContents.length === 1);

    expect(settled).toBe(false);
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(true);
    const mint = harness.attachMints[0];
    if (mint === undefined) throw new Error("expected guest mint");

    harness.rejectPendingGuestReady(new Error("webview guest birth failed"));
    await expect(ensure).rejects.toThrow("webview guest birth failed");
    expect(settled).toBe(true);
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(false);
    expect(harness.releasedRendererGuests).toEqual([mint.registrationId]);
    expect(harness.releasedIsolatedSessions).toEqual([
      { profile: "isolated", sessionId: isolatedSession },
    ]);
    seedHold.resolve();
    expectRendererGuestMint(harness);
  });

  it("tears down an accepted guest when its webContents is destroyed", async () => {
    const harness = createHarness();
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(ready);
    const guest = requireGuest(harness);

    guest.emit("destroyed");

    expect(harness.releasedRendererGuests).toEqual([ready.registrationId]);
    expect(guest.closeCalls).toBe(1);
    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(false);
    expectRendererGuestMint(harness);
  });

  it("unregisters a guest that was already destroyed when its destroyed event fires, and lets the same tab be ensured again", async () => {
    const harness = createHarness();
    const ready = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(ready);
    const guest = requireGuest(harness);

    // Give the tab a debugger attachment so the destroyed-WebContents teardown
    // actually has a native getter to trip over: `dispatchElectronTabCdp`
    // acquires the agent's CDP lease for the rest of the incarnation (see
    // "attaches on the first agent dispatch and keeps that attachment for the
    // incarnation" above), which is exactly the kind of live debug session
    // `destroyEntry` has to dispose of.
    await harness.manager.dispatchElectronTabCdp({
      refusal: noRefusal,
      ...nativeKey,
      registrationId: ready.registrationId,
      target: { kind: "root" },
      sendsFingerPairs: false,
      command: { kind: "cdpGetFrameTree" },
    });
    expect(guest.debugger.isAttached()).toBe(true);

    // Electron's `destroyed` event fires AFTER the WebContents is destroyed,
    // so `guest.debugger` already throws by the time the handler runs.
    guest.destroyed = true;
    guest.emit("destroyed");

    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(false);
    expect(harness.releasedRendererGuests).toEqual([ready.registrationId]);
    // The guest was already gone, so releaseRendererGuest must not try to
    // close() an object that no longer exists.
    expect(guest.closeCalls).toBe(0);

    const again = await harness.manager.ensureTab("window-1", {
      ...nativeKey,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    });

    expect(again.registrationId).not.toBe(ready.registrationId);
    expect(harness.attachMints).toHaveLength(2);
    expect(harness.guests).toHaveLength(2);
    expectRendererGuestMint(harness);
  });
});

/**
 * The desktop half of "Show here" (OSS ticket 11). A renderer-owned guest is a
 * `<webview>` in ONE window's DOM, so a move cannot hand the WebContents over;
 * it closes the old window's guest and births a replacement in the new window
 * at the same tab identity, which the host's `"move"` create then navigates to
 * the tab's current URL. What these pin is the identity contract around that:
 * a fresh registration, the old id inert everywhere, the old window told, and
 * ownership (who closes the guest) following the tab.
 */
describe("BrowserViewManager cross-window tab move (re-homed by replacement)", () => {
  const NATIVE_KEY = {
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
  } as const;

  function ensureInput(): {
    readonly hostId: string;
    readonly sessionId: string;
    readonly tabId: string;
    readonly requestedUrl: string;
    readonly profile: "primary";
    readonly remoteRoute: false;
    readonly seedStorageState: null;
    readonly connectionId: null;
  } {
    return {
      ...NATIVE_KEY,
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: null,
    };
  }

  async function moved(harness: Harness): Promise<{
    readonly original: BrowserViewNativeTabCapability;
    readonly moved: BrowserViewNativeTabCapability;
    readonly oldGuest: FakeWebContents;
    readonly newGuest: FakeWebContents;
  }> {
    const input = ensureInput();
    const original = await harness.manager.ensureTab("window-1", input);
    await harness.manager.acceptTab(original);
    const oldGuest = harness.guests[0];
    if (oldGuest === undefined) throw new Error("expected renderer guest");
    const movedTab = await harness.manager.ensureTab("window-2", input);
    const newGuest = harness.guests[1];
    if (newGuest === undefined) throw new Error("expected replacement guest");
    return { original, moved: movedTab, oldGuest, newGuest };
  }

  it("mints a new registration for a replacement guest in the new window, closing the old window's guest", async () => {
    const harness = createHarness();
    const {
      original,
      moved: movedTab,
      oldGuest,
      newGuest,
    } = await moved(harness);

    expect(movedTab.registrationId).not.toBe(original.registrationId);
    expect(movedTab).toMatchObject(NATIVE_KEY);
    expect(harness.attachMints.map((mint) => mint.windowId)).toEqual([
      "window-1",
      "window-2",
    ]);
    expect(movedTab.registrationId).toBe(
      harness.attachMints[1]?.registrationId,
    );
    // The old window is asked to unmount ITS guest, under the id it mounted.
    expect(harness.releasedRendererGuests).toEqual([original.registrationId]);
    expect(oldGuest.closeCalls).toBe(1);
    expect(newGuest.closeCalls).toBe(0);
    expect(harness.guests).toHaveLength(2);
  });

  it("makes every old-id call inert without touching the replacement", async () => {
    const harness = createHarness();
    const input = ensureInput();
    const original = await harness.manager.ensureTab("window-1", input);
    await harness.manager.acceptTab(original);
    // Attached first, so the detach below is a call that WOULD have worked a
    // moment earlier - the scenario the inertness is for.
    expect(
      harness.manager.attachSurface("window-1", {
        ...original,
        bindingId: "binding-1",
        surface: BASE_KEY,
      }),
    ).toBe(true);

    await harness.manager.ensureTab("window-2", input);
    const newGuest = harness.guests[1];
    if (newGuest === undefined) throw new Error("expected replacement guest");

    await expect(harness.manager.releaseTab(original)).resolves.toBe(false);
    expect(
      harness.manager.detachSurface("window-1", {
        ...original,
        bindingId: "binding-1",
      }),
    ).toBe(false);
    await expect(
      harness.manager.controlElectronTab("window-1", {
        ...original,
        action: { kind: "reload" },
        origin: "app",
      }),
    ).resolves.toBe(false);
    await expect(
      harness.manager.startPipCapture(
        "window-1",
        {
          ...original,
          maxWidth: 640,
          maxHeight: 360,
          quality: 75,
        },
        () => undefined,
      ),
    ).resolves.toBe(false);

    expect(newGuest.closeCalls).toBe(0);
    // The old window's release under the old id was the ONE close of the old
    // guest; the inert calls above added nothing.
    expect(harness.releasedRendererGuests).toEqual([original.registrationId]);
  });

  it("fires the transferred listener exactly once with the old id, and stops once its disposer runs", async () => {
    const harness = createHarness();
    const input = ensureInput();
    const original = await harness.manager.ensureTab("window-1", input);
    await harness.manager.acceptTab(original);

    const transfers: BrowserViewNativeTabTransfer[] = [];
    const unsubscribe = harness.manager.onNativeTabTransferred((transfer) => {
      transfers.push(transfer);
    });

    await harness.manager.ensureTab("window-2", input);

    expect(transfers).toEqual([
      {
        key: NATIVE_KEY,
        previousRegistrationId: original.registrationId,
        toWindowId: "window-2",
      },
    ]);

    unsubscribe();
    await harness.manager.ensureTab("window-1", input);
    expect(transfers).toHaveLength(1);
  });

  it("frees the old surface so the new window's attachSurface succeeds, where an un-moved attach is refused", async () => {
    const harness = createHarness();
    const input = ensureInput();
    const original = await harness.manager.ensureTab("window-1", input);
    await harness.manager.acceptTab(original);
    expect(
      harness.manager.attachSurface("window-1", {
        ...original,
        bindingId: "binding-1",
        surface: BASE_KEY,
      }),
    ).toBe(true);

    const movedTab = await harness.manager.ensureTab("window-2", input);

    // Counter-proof, pinned elsewhere too: the OLD id is refused everywhere,
    // including a same-window attach that never moved.
    expect(
      harness.manager.attachSurface("window-1", {
        ...original,
        bindingId: "binding-1b",
        surface: { ...BASE_KEY, tileInstanceId: "native-tile-retry" },
      }),
    ).toBe(false);

    expect(
      harness.manager.attachSurface("window-2", {
        ...movedTab,
        bindingId: "binding-2",
        surface: { ...BASE_KEY, tileInstanceId: "native-tile-window-2" },
      }),
    ).toBe(true);
  });

  it("ends a PiP lease with the guest it was on, without a manual pip.stop()", async () => {
    const harness = createHarness();
    const input = ensureInput();
    const original = await harness.manager.ensureTab("window-1", input);
    await harness.manager.acceptTab(original);
    const oldGuest = harness.guests[0];
    if (oldGuest === undefined) throw new Error("expected renderer guest");

    await expect(
      harness.manager.startPipCapture(
        "window-1",
        {
          ...original,
          maxWidth: 640,
          maxHeight: 360,
          quality: 75,
        },
        () => undefined,
      ),
    ).resolves.toBe(true);
    expect(oldGuest.backgroundThrottlingStates.at(-1)).toBe(false);

    await harness.manager.ensureTab("window-2", input);

    // The lease went with the guest it was on; nothing is left to stop, and
    // stopping anyway must not reach the replacement.
    expect(oldGuest.closeCalls).toBe(1);
    harness.manager.pip.stop();
    expect(harness.guests[1]?.backgroundThrottlingStates).toEqual([]);
  });

  it("leaves the replacement alive when the old window closes, and closes it when the new window closes", async () => {
    const harness = createHarness();
    const { newGuest } = await moved(harness);

    expect(harness.manager.hasNativeTabsForWindow("window-1")).toBe(false);
    expect(harness.manager.hasNativeTabsForWindow("window-2")).toBe(true);

    await harness.manager.closeNativeSessionsForWindow("window-1");
    expect(newGuest.closeCalls).toBe(0);

    await harness.manager.closeNativeSessionsForWindow("window-2");
    expect(newGuest.closeCalls).toBe(1);
  });

  it("survives a renderer reset of either window after the move", async () => {
    const harness = createHarness();
    const { moved: movedTab, newGuest } = await moved(harness);
    await harness.manager.acceptTab(movedTab);

    for (const windowId of ["window-1", "window-2"]) {
      const hostWebContents = harness.windows.get(windowId)?.webContents;
      if (hostWebContents === undefined) throw new Error("expected window");
      hostWebContents.emit(
        "did-start-navigation",
        {},
        "http://localhost:31873/",
        false,
        true,
        1,
        1,
      );
    }

    expect(newGuest.closeCalls).toBe(0);
    expect(
      harness.manager.attachSurface("window-2", {
        ...movedTab,
        bindingId: "binding-2",
        surface: BASE_KEY,
      }),
    ).toBe(true);
  });
});

/**
 * The seam that decides which window's policy a guest is measured against.
 *
 * `BrowserViewChords` keys its tables by window, but only because this seam
 * hands it the guest's OWN window id - and that wiring is invisible to the
 * chords suite, which calls `match` directly. A seam that named a fixed window,
 * or read some other entry's, would leave every chord-table unit test green and
 * still send one window's shortcuts to another window's page.
 *
 * TWO guests, in two windows, against ONE registered table, because that is
 * what makes a fixed window id detectable at all: a test whose only guest sits
 * in the window a mutation happens to hardcode cannot tell the two apart. Every
 * constant fails one of these two assertions.
 */
describe("reserved chords are matched against the guest's own window", () => {
  // Every modifier stated, as the guest seam receives them - an input missing
  // them is not the shape `chordFromKeyEvent` reads, and a test built on one
  // asserts nothing about matching.
  const CHORD = {
    type: "keyDown",
    key: "j",
    code: "KeyJ",
    meta: true,
    control: false,
    shift: false,
    alt: false,
    isAutoRepeat: false,
  } as const;

  it("claims only for the window whose table names the chord", async () => {
    const harness = createHarness();
    const inWindow1 = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://one.example/",
    );
    const inWindow2 = await attachNativeTab(
      harness,
      "window-2",
      { ...BASE_KEY, tileInstanceId: "tile-2", pageSessionId: "page-2" },
      "https://two.example/",
    );

    // Registered by ONE window only.
    harness.manager.chords.setReservedChords("window-2", [
      { token: "mod+j", command: null },
    ]);

    const first = vi.fn();
    inWindow1.view.emit("before-input-event", { preventDefault: first }, CHORD);
    const second = vi.fn();
    inWindow2.view.emit(
      "before-input-event",
      { preventDefault: second },
      CHORD,
    );

    // Redden: one shared table claims both; a seam naming a fixed window claims
    // the wrong one of them.
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("runs the browser's own chords for a key taken from a guest whose input is held, and leaves the app's to the app", async () => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://one.example/",
    );
    harness.manager.chords.setReservedChords("window-1", [
      { token: "mod+t", command: "newTab" },
      { token: "mod+j", command: null },
    ]);
    const dispatch = vi
      .spyOn(harness.manager.chords, "dispatch")
      .mockImplementation(() => undefined);
    const type = (input: Partial<BrowserViewGuestHeldKey>): void => {
      harness.manager.reportHeldGuestInput("window-1", {
        kind: "key",
        registrationId: capability.registrationId,
        input: { ...HELD_KEY, meta: true, ...input },
      });
    };

    type({ key: "j", code: "KeyJ" });
    type({ key: "t", code: "KeyT", isAutoRepeat: true });
    expect(dispatch).not.toHaveBeenCalled();

    type({ key: "t", code: "KeyT" });
    expect(dispatch.mock.calls.map(([, chord]) => chord.command)).toEqual([
      "newTab",
    ]);

    type({ key: "=", code: "Equal" });
    expect(view.zoomFactor).toBe(1.1);
  });
});

describe("BrowserViewManager navigation attempts and failure settles", () => {
  async function reloadingTab(harness: Harness) {
    const attached = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/first",
    );
    await harness.manager.controlElectronTab("window-1", {
      ...attached.capability,
      action: { kind: "reload" },
      origin: "app",
    });
    attached.view.emit(
      "did-start-navigation",
      {},
      "https://example.com/first",
      false,
      true,
    );
    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "loading",
    });
    harness.nativeTabStatuses.length = 0;
    return attached;
  }

  // Electron 42.11.1 emits `did-fail-provisional-load` only for a navigation
  // that COMMITTED an error page (a never-committed one emits nothing), so
  // it is a settle for the current navigation exactly as `did-navigate` is.
  it("settles a reload that ended on an error page, with a bounded reason", async () => {
    const harness = createHarness();
    const { view } = await reloadingTab(harness);
    view.emit(
      "did-fail-provisional-load",
      {},
      -105,
      "ERR_NAME_NOT_RESOLVED",
      "https://example.com/first",
      true,
    );
    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "ready",
      reason: "This page did not load (ERR_NAME_NOT_RESOLVED)",
    });
  });

  it("follows the failed navigation's url when it ends on an error page", async () => {
    const harness = createHarness();
    const { view, capability } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/first",
    );
    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "navigate", url: "https://nowhere.invalid/" },
      origin: "app",
    });
    harness.nativeTabStatuses.length = 0;
    // The guest is showing Chromium's error page for the NEW url; the entry
    // must say so, as it would for a successful commit, or the toolbar and
    // the host keep naming the page that was left.
    view.emit(
      "did-fail-provisional-load",
      {},
      -105,
      "ERR_NAME_NOT_RESOLVED",
      "https://nowhere.invalid/",
      true,
    );
    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "ready",
      url: "https://nowhere.invalid/",
    });
  });

  it("does not settle twice on the paired did-fail-load that follows the provisional event", async () => {
    const harness = createHarness();
    const { view } = await reloadingTab(harness);
    view.emit(
      "did-fail-provisional-load",
      {},
      -105,
      "ERR_NAME_NOT_RESOLVED",
      "https://example.com/first",
      true,
    );
    const settled = harness.nativeTabStatuses.length;
    view.emit(
      "did-fail-load",
      {},
      -105,
      "ERR_NAME_NOT_RESOLVED",
      "https://example.com/first",
      true,
    );
    expect(harness.nativeTabStatuses).toHaveLength(settled);
  });

  it("does not treat a bare did-fail-load as a settle", async () => {
    // `WebContents::DidFailLoad` emits it for a COMMITTED document whose
    // load was interrupted - the page being left while still loading - so
    // it says nothing about the navigation that interrupted it.
    const harness = createHarness();
    const { view } = await reloadingTab(harness);
    // A non-abort code, so the test bites if a did-fail-load listener is
    // ever re-registered (ERR_ABORTED is ignored by the settle anyway).
    view.emit(
      "did-fail-load",
      {},
      -105,
      "ERR_NAME_NOT_RESOLVED",
      "https://example.com/first",
      true,
    );
    expect(harness.nativeTabStatuses).toEqual([]);
  });

  it("ignores ERR_ABORTED on the provisional event rather than settling", async () => {
    const harness = createHarness();
    const { view } = await reloadingTab(harness);
    view.emit(
      "did-fail-provisional-load",
      {},
      -3,
      "ERR_ABORTED",
      "https://example.com/first",
      true,
    );
    expect(harness.nativeTabStatuses).toEqual([]);
  });

  it("ignores a subframe provisional failure", async () => {
    const harness = createHarness();
    const { view } = await reloadingTab(harness);
    view.emit(
      "did-fail-provisional-load",
      {},
      -105,
      "ERR_NAME_NOT_RESOLVED",
      "https://example.com/frame",
      false,
    );
    expect(harness.nativeTabStatuses).toEqual([]);
  });

  it("ignores a provisional failure while the entry is already ready", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/first",
    );
    harness.nativeTabStatuses.length = 0;
    view.emit(
      "did-fail-provisional-load",
      {},
      -105,
      "ERR_NAME_NOT_RESOLVED",
      "https://example.com/first",
      true,
    );
    expect(harness.nativeTabStatuses).toEqual([]);
  });

  it("settles a reload that interrupted the same url mid-load on whichever outcome the newest navigation reaches", async () => {
    const harness = createHarness();
    const { view, capability } = await reloadingTab(harness);
    // Second reload while the first is in flight. The first is cancelled
    // silently (a never-committed navigation emits nothing), so the only
    // terminal event heard belongs to the second, whichever it is.
    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "reload" },
      origin: "app",
    });
    view.emit(
      "did-start-navigation",
      {},
      "https://example.com/first",
      false,
      true,
    );
    expect(
      harness.nativeTabStatuses.filter((s) => s.status === "ready"),
    ).toEqual([]);
    view.emit(
      "did-fail-provisional-load",
      {},
      -106,
      "ERR_INTERNET_DISCONNECTED",
      "https://example.com/first",
      true,
    );
    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "ready",
      reason: "This page did not load (ERR_INTERNET_DISCONNECTED)",
    });
  });

  it("reports a new attempt for a reload issued while already loading", async () => {
    const harness = createHarness();
    const { capability } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/first",
    );
    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "reload" },
      origin: "app",
    });
    const first = harness.nativeTabStatuses.at(-1);
    expect(first).toMatchObject({ status: "loading", reason: null });
    harness.nativeTabStatuses.length = 0;

    // Still loading: `setStatus` would dedupe on (status, reason) and emit
    // nothing, leaving the renderer's stall clock on the previous episode.
    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "reload" },
      origin: "app",
    });
    const second = harness.nativeTabStatuses.at(-1);
    expect(second).toMatchObject({ status: "loading", reason: null });
    expect(second?.navigationAttempt).toBe(
      (first?.navigationAttempt as number) + 1,
    );
  });

  it("bumps navigationAttempt for every host-initiated navigation", async () => {
    const harness = createHarness();
    const { view, capability } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/first",
    );
    const readyAttempt = harness.nativeTabStatuses.at(-1)?.navigationAttempt;
    expect(typeof readyAttempt).toBe("number");
    harness.nativeTabStatuses.length = 0;

    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "reload" },
      origin: "app",
    });
    const afterReload = harness.nativeTabStatuses.at(-1);
    expect(afterReload).toMatchObject({ status: "loading" });
    expect(afterReload?.navigationAttempt).toBeGreaterThan(
      readyAttempt as number,
    );
    // Settle the reload back to ready before the next action - a real caller
    // never drives goBack while a reload is still in flight, and `setStatus`
    // dedupes on (status, reason) alone, so a second `loading` set while
    // still `loading` would otherwise emit nothing to assert on.
    view.emit("did-navigate", {}, "https://example.com/first", 200, "OK");

    view.canGoBackValue = true;
    harness.nativeTabStatuses.length = 0;
    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "goBack" },
      origin: "app",
    });
    const afterGoBack = harness.nativeTabStatuses.at(-1);
    expect(afterGoBack).toMatchObject({ status: "loading" });
    expect(afterGoBack?.navigationAttempt).toBeGreaterThan(
      afterReload?.navigationAttempt as number,
    );
    view.emit(
      "did-navigate-in-page",
      {},
      "https://example.com/first",
      true,
      1,
      2,
    );

    harness.nativeTabStatuses.length = 0;
    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "navigate", url: "https://example.com/second" },
      origin: "app",
    });
    const afterNavigate = harness.nativeTabStatuses.at(-1);
    expect(afterNavigate).toMatchObject({ status: "loading" });
    expect(afterNavigate?.navigationAttempt).toBeGreaterThan(
      afterGoBack?.navigationAttempt as number,
    );
  });

  it("answers an accepted navigate before loadURL settles", async () => {
    const harness = createHarness();
    const { view, capability } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/first",
    );
    const deferred = Promise.withResolvers<void>();
    view.nextLoadURLDeferred = deferred;
    let loadSettled = false;
    void deferred.promise.then(
      () => {
        loadSettled = true;
      },
      () => {
        loadSettled = true;
      },
    );
    harness.nativeTabStatuses.length = 0;

    await expect(
      harness.manager.controlElectronTab("window-1", {
        ...capability,
        action: { kind: "navigate", url: "https://example.com/next" },
        origin: "app",
      }),
    ).resolves.toBe(true);

    expect(loadSettled).toBe(false);
    expect(view.loadUrls).toContain("https://example.com/next");
    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "loading",
    });

    deferred.resolve();
    await deferred.promise;
  });

  it("does not reject an accepted navigate when loadURL fails later, and settles the tab ready", async () => {
    const harness = createHarness();
    const { view, capability } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/first",
    );
    const deferred = Promise.withResolvers<void>();
    view.nextLoadURLDeferred = deferred;
    harness.nativeTabStatuses.length = 0;

    const accepted = harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "navigate", url: "https://example.com/missing" },
      origin: "app",
    });
    await expect(accepted).resolves.toBe(true);
    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "loading",
    });

    deferred.reject(new Error("ERR_CONNECTION_REFUSED"));
    await deferred.promise.catch(() => undefined);

    await expect(accepted).resolves.toBe(true);
    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "ready",
      reason: "Navigation failed",
    });
  });

  it("does not let an older attempt's loadURL rejection settle a newer one", async () => {
    const harness = createHarness();
    const { view, capability } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/start",
    );
    harness.nativeTabStatuses.length = 0;

    const deferredFirst = Promise.withResolvers<void>();
    view.nextLoadURLDeferred = deferredFirst;
    // The control answers once the address is accepted. The load stays in
    // flight until this deferred settles.
    const firstNavigate = harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "navigate", url: "https://example.com/a" },
      origin: "app",
    });
    await expect(firstNavigate).resolves.toBe(true);

    // A second navigation supersedes it before the first load settles.
    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "navigate", url: "https://example.com/b" },
      origin: "app",
    });
    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "loading",
    });
    harness.nativeTabStatuses.length = 0;

    // Now the first (superseded) attempt's loadURL rejects. It must not
    // settle the tile to "ready" out from under the second, still-loading
    // attempt. The control call already resolved, so the rejection is the
    // load's, not a refusal of the address.
    deferredFirst.reject(new Error("ERR_ABORTED"));
    await deferredFirst.promise.catch(() => undefined);
    expect(harness.nativeTabStatuses).toEqual([]);

    // The second attempt commits normally afterwards.
    view.emit("did-navigate", {}, "https://example.com/b", 200, "OK");
    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "ready",
      url: "https://example.com/b",
    });
  });

  it("settles a history move to ready when the native goBack throws synchronously", async () => {
    const harness = createHarness();
    const { view, capability } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/first",
    );
    view.canGoBackValue = true;
    view.goBackThrows = true;
    harness.nativeTabStatuses.length = 0;

    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "goBack" },
      origin: "app",
    });

    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "ready",
      reason: "Navigation failed",
    });
  });
});

describe("BrowserViewManager stop", () => {
  it("settles an in-flight navigation on the page still shown, and the aborted loadURL does not re-settle it", async () => {
    const harness = createHarness();
    const { view, capability } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/first",
    );
    const deferred = Promise.withResolvers<void>();
    view.nextLoadURLDeferred = deferred;
    harness.nativeTabStatuses.length = 0;

    const navigatePromise = harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "navigate", url: "https://example.com/slow" },
      origin: "app",
    });
    await expect(navigatePromise).resolves.toBe(true);
    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "loading",
    });
    harness.nativeTabStatuses.length = 0;

    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "stop" },
      origin: "app",
    });
    expect(view.stopCalls).toBe(1);
    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "ready",
      reason: null,
      url: "https://example.com/first",
    });
    harness.nativeTabStatuses.length = 0;

    deferred.reject(new Error("ERR_ABORTED"));
    await deferred.promise.catch(() => undefined);
    expect(harness.nativeTabStatuses).toEqual([]);
  });

  it("is a no-op on a tab that is not loading", async () => {
    const harness = createHarness();
    const { view, capability } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/first",
    );
    harness.nativeTabStatuses.length = 0;

    const stopped = await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "stop" },
      origin: "app",
    });
    expect(view.stopCalls).toBe(0);
    expect(harness.nativeTabStatuses).toEqual([]);
    expect(stopped).toBe(true);
  });

  it("settles a reload in flight", async () => {
    const harness = createHarness();
    const { view, capability } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/first",
    );
    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "reload" },
      origin: "app",
    });
    view.emit(
      "did-start-navigation",
      {},
      "https://example.com/first",
      false,
      true,
    );
    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "loading",
    });
    harness.nativeTabStatuses.length = 0;

    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "stop" },
      origin: "app",
    });
    expect(view.stopCalls).toBe(1);
    expect(harness.nativeTabStatuses.at(-1)).toMatchObject({
      status: "ready",
      reason: null,
    });
  });

  it("opens a fresh attempt for a navigation issued after a stop", async () => {
    const harness = createHarness();
    const { view, capability } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://example.com/first",
    );
    const deferred = Promise.withResolvers<void>();
    view.nextLoadURLDeferred = deferred;
    const firstNavigate = harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "navigate", url: "https://example.com/slow" },
      origin: "app",
    });
    await expect(firstNavigate).resolves.toBe(true);

    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "stop" },
      origin: "app",
    });
    const stoppedAttempt = harness.nativeTabStatuses.at(-1)?.navigationAttempt;
    if (stoppedAttempt === undefined) throw new Error("stop emitted nothing");
    harness.nativeTabStatuses.length = 0;
    deferred.reject(new Error("ERR_ABORTED"));
    await deferred.promise.catch(() => undefined);
    expect(harness.nativeTabStatuses).toEqual([]);

    await harness.manager.controlElectronTab("window-1", {
      ...capability,
      action: { kind: "navigate", url: "https://example.com/slow" },
      origin: "app",
    });
    expect(view.loadUrls.slice(-2)).toEqual([
      "https://example.com/slow",
      "https://example.com/slow",
    ]);
    const afterStopAttempt =
      harness.nativeTabStatuses.at(-1)?.navigationAttempt;
    if (afterStopAttempt === undefined) {
      throw new Error("navigate emitted nothing");
    }
    expect(afterStopAttempt).toBeGreaterThan(stoppedAttempt);
  });
});

describe("BrowserViewManager draw holds around pixel reads", () => {
  const PIP_INPUT = { maxWidth: 640, maxHeight: 360, quality: 75 } as const;

  function screenshotDispatch(
    capability: BrowserViewNativeTabCapability,
    command: BrowserViewElectronTabCdpDispatch["command"],
  ): BrowserViewElectronTabCdpDispatch {
    return {
      ...capability,
      target: { kind: "root" },
      sendsFingerPairs: false,
      command,
      refusal: noRefusal,
    };
  }

  async function guestDrawingDeadlineMs(): Promise<number> {
    const guestDrawing = await vi.importActual<{
      readonly GUEST_DRAWING_DEADLINE_MS: number;
    }>("../manager/browser-view-guest-drawing");
    return guestDrawing.GUEST_DRAWING_DEADLINE_MS;
  }

  function mouseInputCommand(
    kind: "cdpDispatchMouseEvent" | "cdpDispatchPointerEvent",
    type: "mouseMoved" | "mouseWheel" | "mousePressed" | "mouseReleased",
  ): BrowserViewElectronTabCdpDispatch["command"] {
    if (kind === "cdpDispatchPointerEvent") {
      return {
        kind,
        type,
        x: 12,
        y: 34,
        button: "none",
        buttons: 0,
        modifiers: 0,
        clickCount: 0,
        deltaX: 0,
        deltaY: 0,
        frameDocument: null,
      };
    }
    return {
      kind,
      type,
      x: 12,
      y: 34,
      button: "none",
      clickCount: 0,
      deltaX: 0,
      deltaY: 0,
    };
  }

  /** A press or release that carries a button, as a click sends it. */
  function buttonInputCommand(
    kind: "cdpDispatchMouseEvent" | "cdpDispatchPointerEvent",
    type: "mousePressed" | "mouseReleased",
  ): BrowserViewElectronTabCdpDispatch["command"] {
    if (kind === "cdpDispatchPointerEvent") {
      return { ...REMOTE_POINTER_PRESS, type };
    }
    return {
      kind,
      type,
      x: 12,
      y: 34,
      button: "left",
      clickCount: 1,
      deltaX: 0,
      deltaY: 0,
    };
  }

  function setFocusedFrames(harness: Harness, view: FakeWebContents): void {
    const hostWindow = harness.windows.get("window-1");
    if (hostWindow === undefined) throw new Error("host window was not found");
    const guestFrame: BrowserViewFocusedFrame = {
      processId: 7,
      routingId: 9,
      isDestroyed: () => false,
    };
    Object.defineProperty(hostWindow.webContents, "focusedFrame", {
      configurable: true,
      value: guestFrame,
    });
    Object.defineProperty(view, "focusedFrame", {
      configurable: true,
      value: guestFrame,
    });
  }

  async function attach(harness: Harness): Promise<{
    capability: BrowserViewNativeTabCapability;
    view: FakeWebContents;
  }> {
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    return { capability, view };
  }

  it("holds the guest drawn around capturePage", async () => {
    const harness = createHarness();
    const { view } = await attach(harness);

    await harness.manager.capturePage("window-1", BASE_KEY);

    expect(drawHoldSteps(view)).toEqual([
      "drawHoldRequested",
      "capturePage",
      "drawHoldReleased",
    ]);
  });

  it("releases the hold when capturePage fails", async () => {
    const harness = createHarness();
    const { view } = await attach(harness);
    view.failCaptures = true;

    await expect(
      harness.manager.capturePage("window-1", BASE_KEY),
    ).rejects.toThrow("capture failed");

    expect(drawHoldSteps(view)).toEqual([
      "drawHoldRequested",
      "capturePage",
      "drawHoldReleased",
    ]);
  });

  it("holds the guest drawn around a CDP screenshot", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const sentBefore = view.debugger.commands.length;

    const result = await harness.manager.dispatchElectronTabCdp(
      screenshotDispatch(capability, {
        kind: "cdpCaptureScreenshot",
        format: "png",
        quality: null,
      }),
    );

    expect(result).toEqual({
      kind: "cdpCaptureScreenshot",
      ok: true,
      dataBase64: Buffer.from([1, 2, 3]).toString("base64"),
    });
    await vi.waitFor(() =>
      expect(harness.windowDrawingReleases).toEqual(["window-1"]),
    );
    expect(drawHoldSteps(view)).toEqual([
      "drawHoldRequested",
      "capturePage",
      "drawHoldReleased",
    ]);
    // A whole-tab screenshot of an undrawn tab sends its debugger nothing,
    // and its copy is not cropped.
    expect(view.debugger.commands.slice(sentBefore)).toEqual([]);
    expect(view.crops).toEqual([]);
    expect(view.pngCaptures).toBe(1);
    // A copy that never gets a frame must not keep a hidden guest awake.
    expect(view.captureOptions).toEqual([{ stayHidden: true }]);
    expect(harness.heldDrawingWindowIds).toEqual(["window-1"]);
    // A shown window's guest is put back to sleep with a copy that keeps it
    // hidden, once every hold is back.
    expect(harness.drawingOperations).toEqual([
      "windowDrawingHeld:window-1",
      "capturePage",
      "windowDrawingReleased:window-1",
      "resetCopy",
    ]);
    expect(view.resetCopyOptions).toEqual([{ stayHidden: true }]);
    expect(view.lifecycle).not.toContain("frameRehideRequested");
    expect(view.backgroundThrottlingStates).toEqual([false, true]);
  });

  it("refuses a CDP screenshot of a live frame before attaching or copying", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const sendCommand = view.debugger.sendCommand.bind(view.debugger);
    const debuggerCommand = vi.spyOn(view.debugger, "sendCommand");
    debuggerCommand.mockImplementation((method, params, sessionId) => {
      if (method === "Page.enable") {
        view.debugger.emitMessage(
          "Page.frameNavigated",
          { frame: { id: "FRAME-1" } },
          sessionId,
        );
        view.debugger.emitMessage(
          "Page.frameAttached",
          { frameId: "FRAME-2", parentFrameId: "FRAME-1" },
          sessionId,
        );
      }
      return sendCommand(method, params, sessionId);
    });
    const attachDebugger = vi.spyOn(view.debugger, "attach");
    const capturePage = vi.spyOn(view, "capturePage");

    const result = await harness.manager.dispatchElectronTabCdp({
      ...screenshotDispatch(capability, {
        kind: "cdpCaptureScreenshot",
        format: "png",
        quality: null,
      }),
      target: { kind: "frame", frameId: "FRAME-2", parentFrameId: "FRAME-1" },
    });

    expect.soft(result).toEqual({
      kind: "cdpCaptureScreenshot",
      ok: false,
      error: {
        kind: "cdp_error",
        message:
          "Capturing a single frame is not supported. Capture the whole tab instead.",
        code: null,
      },
    });
    expect.soft(attachDebugger).not.toHaveBeenCalled();
    expect.soft(debuggerCommand).not.toHaveBeenCalled();
    expect(capturePage).not.toHaveBeenCalled();
  });

  it("asks the page to re-hide a guest whose window is hidden, and copies nothing to do it", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    harness.setWindowShown("window-1", false);

    await harness.manager.dispatchElectronTabCdp(
      screenshotDispatch(capability, {
        kind: "cdpCaptureScreenshot",
        format: "png",
        quality: null,
      }),
    );

    await vi.waitFor(() =>
      expect(view.lifecycle).toContain("frameRehideRequested"),
    );
    expect(view.lifecycle.indexOf("drawHoldReleased")).toBeLessThan(
      view.lifecycle.indexOf("frameRehideRequested"),
    );
    expect(view.lifecycle).not.toContain("resetCopy");
  });

  it("copies the guest instead once the page declines its re-hide", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    harness.setWindowShown("window-1", false);
    harness.declineRehides();

    await harness.manager.dispatchElectronTabCdp(
      screenshotDispatch(capability, {
        kind: "cdpCaptureScreenshot",
        format: "png",
        quality: null,
      }),
    );

    await vi.waitFor(() => expect(view.lifecycle).toContain("resetCopy"));
    expect(view.lifecycle.indexOf("frameRehideRequested")).toBeLessThan(
      view.lifecycle.indexOf("resetCopy"),
    );
  });

  it("copies a CDP screenshot only once the guest has drawn past the command", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    view.deferFrameFences = true;

    const dispatch = harness.manager.dispatchElectronTabCdp(
      screenshotDispatch(capability, {
        kind: "cdpCaptureScreenshot",
        format: "png",
        quality: null,
      }),
    );
    await vi.waitFor(() => expect(view.lifecycle).toContain("frameFence"));
    expect(view.lifecycle).not.toContain("capturePage");

    view.resolveNextFrameFence();

    await expect(dispatch).resolves.toMatchObject({ ok: true });
    expect(view.lifecycle.indexOf("frameFence")).toBeLessThan(
      view.lifecycle.indexOf("capturePage"),
    );
  });

  it("copies nothing once a CDP screenshot's frame fence settles past the drawing deadline", async () => {
    const deadlineMs = await guestDrawingDeadlineMs();
    vi.useFakeTimers();
    try {
      const harness = createHarness();
      const { capability, view } = await attach(harness);
      view.deferFrameFences = true;

      const dispatch = harness.manager.dispatchElectronTabCdp(
        screenshotDispatch(capability, {
          kind: "cdpCaptureScreenshot",
          format: "png",
          quality: null,
        }),
      );
      let answered = false;
      void dispatch.then(() => {
        answered = true;
      });
      await vi.advanceTimersByTimeAsync(deadlineMs + 1_000);
      expect(harness.windowDrawingReleases).toEqual(["window-1"]);

      view.resolveNextFrameFence();
      // Up to the abandon time, the late fence's continuation has run.
      await vi.advanceTimersByTimeAsync(3_999);
      expect(view.lifecycle).not.toContain("capturePage");
      expect(answered).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await expect(dispatch).resolves.toMatchObject({
        ok: false,
        error: { kind: "cdp_error", message: "The tab produced no frame." },
      });
      expect(view.lifecycle).not.toContain("capturePage");
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes no drawing hold for input whose tab closed while its debugger attached", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const debug = view.debugger;
    debug.deferCommands = true;

    const dispatch = harness.manager.dispatchElectronTabCdp(
      screenshotDispatch(
        capability,
        mouseInputCommand("cdpDispatchMouseEvent", "mouseMoved"),
      ),
    );
    await debug.until(() => debug.commandResolvers.length > 0);
    await harness.manager.closeNativeSessionsForWindow("window-1");
    for (const resolve of debug.commandResolvers.splice(0)) resolve(null);

    await expect(dispatch).resolves.toMatchObject({
      ok: false,
      error: { kind: "tab_not_found" },
    });
    expect(view.lifecycle).not.toContain("drawHoldRequested");
    expect(harness.heldDrawingWindowIds).toEqual([]);
  });

  it("refuses a CDP screenshot whose encoder answered no bytes", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    view.failEncodes = true;

    const result = await harness.manager.dispatchElectronTabCdp(
      screenshotDispatch(capability, {
        kind: "cdpCaptureScreenshot",
        format: "jpeg",
        quality: null,
      }),
    );

    expect(result).toEqual({
      kind: "cdpCaptureScreenshot",
      ok: false,
      error: {
        kind: "cdp_error",
        message: "The tab's frame could not be encoded.",
        code: null,
      },
    });
  });

  it("releases the hold when a CDP screenshot fails", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    view.failCaptures = true;

    const result = await harness.manager.dispatchElectronTabCdp(
      screenshotDispatch(capability, {
        kind: "cdpCaptureScreenshot",
        format: "png",
        quality: null,
      }),
    );

    expect(result).toMatchObject({
      kind: "cdpCaptureScreenshot",
      ok: false,
      error: { kind: "cdp_error" },
    });
    await vi.waitFor(() =>
      expect(harness.windowDrawingReleases).toEqual(["window-1"]),
    );
    expect(drawHoldSteps(view)).toEqual([
      "drawHoldRequested",
      "capturePage",
      "drawHoldReleased",
    ]);
    expect(view.backgroundThrottlingStates).toEqual([false, true]);
  });

  it.each([
    { format: "jpeg" as const, quality: 62, expectedQuality: 62 },
    { format: "jpeg" as const, quality: null, expectedQuality: 80 },
  ])(
    "encodes a CDP JPEG screenshot at quality $expectedQuality",
    async ({ format, quality, expectedQuality }) => {
      const harness = createHarness();
      const { capability, view } = await attach(harness);

      const result = await harness.manager.dispatchElectronTabCdp(
        screenshotDispatch(capability, {
          kind: "cdpCaptureScreenshot",
          format,
          quality,
        }),
      );

      expect(result).toEqual({
        kind: "cdpCaptureScreenshot",
        ok: true,
        dataBase64: Buffer.from([1, 2, 3]).toString("base64"),
      });
      expect(view.jpegCaptureQualities).toEqual([expectedQuality]);
    },
  );

  it("answers a CDP screenshot after the draw-hold acknowledgement", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const deliverAcknowledgements = harness.withholdDrawHoldAcknowledgements();

    const dispatch = harness.manager.dispatchElectronTabCdp(
      screenshotDispatch(capability, {
        kind: "cdpCaptureScreenshot",
        format: "png",
        quality: null,
      }),
    );
    await harness.waitForDrawHoldRequest();

    expect(view.lifecycle).toContain("drawHoldRequested");
    expect(view.lifecycle).not.toContain("capturePage");
    deliverAcknowledgements();

    await expect(dispatch).resolves.toMatchObject({ ok: true });
    expect(view.lifecycle).toContain("capturePage");
  });

  it("releases every hold when capturePage returns an empty image", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    view.emptyCapture = true;

    const result = await harness.manager.dispatchElectronTabCdp(
      screenshotDispatch(capability, {
        kind: "cdpCaptureScreenshot",
        format: "png",
        quality: null,
      }),
    );

    expect(result).toMatchObject({
      kind: "cdpCaptureScreenshot",
      ok: false,
      error: { kind: "cdp_error" },
    });
    await vi.waitFor(() =>
      expect(harness.windowDrawingReleases).toEqual(["window-1"]),
    );
    expect(view.backgroundThrottlingStates).toEqual([false, true]);
  });

  it("releases a CDP screenshot's holds at the guest drawing deadline and leaves the answer to the host's", async () => {
    const deadlineMs = await guestDrawingDeadlineMs();
    vi.useFakeTimers();
    try {
      const harness = createHarness();
      const { capability, view } = await attach(harness);
      view.deferCaptures = true;

      const dispatch = harness.manager.dispatchElectronTabCdp(
        screenshotDispatch(capability, {
          kind: "cdpCaptureScreenshot",
          format: "png",
          quality: null,
        }),
      );
      let answered = false;
      void dispatch.then(() => {
        answered = true;
      });
      await vi.advanceTimersByTimeAsync(deadlineMs);

      expect(harness.windowDrawingReleases).toEqual(["window-1"]);
      expect(view.backgroundThrottlingStates).toEqual([false, true]);
      // The host's own deadline (as long, started earlier) answers the agent
      // with a typed timeout; a desktop error now would arrive as a
      // disconnected tab instead.
      expect(answered).toBe(false);

      await vi.advanceTimersByTimeAsync(5_000);
      await expect(dispatch).resolves.toEqual({
        kind: "cdpCaptureScreenshot",
        ok: false,
        error: {
          kind: "cdp_error",
          message: "The tab produced no frame.",
          code: null,
        },
      });

      view.resolveNextCapture();
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.windowDrawingReleases).toEqual(["window-1"]);
      expect(
        view.lifecycle.filter((step) => step === "drawHoldReleased"),
      ).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds window drawing through a native viewport presentation", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    vi.spyOn(view, "executeJavaScript").mockResolvedValue({
      width: 320,
      height: 180,
      dpr: 1,
    });
    const viewport: BrowserViewElectronViewport = {
      ...capability,
      connectionId: "connection-1",
      revision: 1,
      intent: { mode: "fixed", width: 320, height: 180 },
      geometry: { width: 320, height: 180, dpr: 1 },
      touch: false,
      remoteHolder: false,
    };

    await harness.manager.applyElectronTabViewport(viewport);

    expect(harness.heldDrawingWindowIds).toEqual(["window-1"]);
    expect(harness.windowDrawingReleases).toEqual(["window-1"]);
  });

  it.each([
    { kind: "cdpDispatchMouseEvent" as const, type: "mouseMoved" as const },
    { kind: "cdpDispatchMouseEvent" as const, type: "mouseWheel" as const },
    { kind: "cdpDispatchPointerEvent" as const, type: "mouseMoved" as const },
    { kind: "cdpDispatchPointerEvent" as const, type: "mouseWheel" as const },
  ])(
    "holds an undrawn guest for $kind $type until the input answers",
    async ({ kind, type }) => {
      const harness = createHarness();
      const { capability, view } = await attach(harness);
      const deliverAcknowledgements =
        harness.withholdDrawHoldAcknowledgements();
      view.debugger.deferMethod("Input.dispatchMouseEvent");
      const commandReached = Promise.withResolvers<void>();
      const sendCommand = view.debugger.sendCommand.bind(view.debugger);
      vi.spyOn(view.debugger, "sendCommand").mockImplementation(
        (method, params, sessionId) => {
          const result = sendCommand(method, params, sessionId);
          if (method === "Input.dispatchMouseEvent") commandReached.resolve();
          return result;
        },
      );

      const dispatch = harness.manager.dispatchElectronTabCdp(
        screenshotDispatch(capability, mouseInputCommand(kind, type)),
      );
      await commandReached.promise;

      expect(view.lifecycle).toContain("drawHoldRequested");
      expect(view.debugger.commands.at(-1)?.method).toBe(
        "Input.dispatchMouseEvent",
      );
      expect(harness.heldDrawingWindowIds).toEqual(["window-1"]);
      expect(harness.windowDrawingReleases).toEqual([]);
      expect(view.backgroundThrottlingStates).toEqual([false]);
      deliverAcknowledgements();
      view.debugger.resolveDeferredMethod("Input.dispatchMouseEvent", {});

      await expect(dispatch).resolves.toMatchObject({ ok: true });
      expect(view.lifecycle.slice(-2)).toEqual([
        "drawHoldReleased",
        "resetCopy",
      ]);
      expect(harness.heldDrawingWindowIds).toEqual(["window-1"]);
      expect(harness.windowDrawingReleases).toEqual(["window-1"]);
      expect(view.backgroundThrottlingStates).toEqual([false, true]);
    },
  );

  it.each([
    { kind: "cdpDispatchMouseEvent" as const },
    { kind: "cdpDispatchPointerEvent" as const },
  ])(
    "refuses a $kind press in a window that runs no guard, and takes no drawing hold",
    async ({ kind }) => {
      const harness = createHarness();
      const { capability, view } = await attach(harness);

      await expect(
        harness.manager.dispatchElectronTabCdp(
          screenshotDispatch(
            capability,
            buttonInputCommand(kind, "mousePressed"),
          ),
        ),
      ).resolves.toMatchObject({ kind, ok: false });

      expect(
        view.debugger.commands.some(
          (command) => command.method === "Input.dispatchMouseEvent",
        ),
      ).toBe(false);
      expect(view.lifecycle).not.toContain("drawHoldRequested");
      expect(view.backgroundThrottlingStates).toEqual([]);
      expect(harness.heldDrawingWindowIds).toEqual([]);
    },
  );

  it.each([
    { kind: "cdpDispatchMouseEvent" as const, type: "mouseReleased" as const },
    {
      kind: "cdpDispatchPointerEvent" as const,
      type: "mouseReleased" as const,
    },
  ])("takes no drawing hold for $kind $type", async ({ kind, type }) => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);

    await expect(
      harness.manager.dispatchElectronTabCdp(
        screenshotDispatch(capability, buttonInputCommand(kind, type)),
      ),
    ).resolves.toMatchObject({ ok: true });

    expect(view.debugger.commands).toContainEqual(
      expect.objectContaining({
        method: "Input.dispatchMouseEvent",
        params: expect.objectContaining({ type, button: "left" }),
      }),
    );
    expect(view.lifecycle).not.toContain("drawHoldRequested");
    expect(view.backgroundThrottlingStates).toEqual([]);
    expect(harness.heldDrawingWindowIds).toEqual([]);
  });

  const agentKeyA: BrowserViewElectronTabCdpDispatch["command"] = {
    kind: "cdpDispatchKeyEvent",
    type: "keyDown",
    key: "a",
    code: "KeyA",
    text: "a",
    modifiers: 0,
    unmodifiedText: null,
    windowsVirtualKeyCode: null,
    location: null,
    isKeypad: null,
    autoRepeat: null,
    commands: null,
  };
  /** Runs `pageKeys` as Chromium sends a dispatched key-down: before it answers. */
  const onDispatchedKeyDown = (
    view: FakeWebContents,
    pageKeys: () => void,
  ): void => {
    const sendCommand = view.debugger.sendCommand.bind(view.debugger);
    vi.spyOn(view.debugger, "sendCommand").mockImplementation(
      (method, params, sessionId) => {
        if (method === "Input.dispatchKeyEvent" && params.type === "keyDown") {
          pageKeys();
        }
        return sendCommand(method, params, sessionId);
      },
    );
  };

  it.each<{
    readonly kind: string;
    readonly command: BrowserViewElectronTabCdpDispatch["command"];
  }>([
    {
      kind: "cdpDispatchKeyEvent",
      command: agentKeyA,
    },
    {
      kind: "cdpInsertText",
      command: { kind: "cdpInsertText", text: "hello" },
    },
  ])("takes no drawing hold for $kind", async ({ command }) => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);

    await harness.manager.dispatchElectronTabCdp(
      screenshotDispatch(capability, command),
    );

    expect(view.lifecycle).not.toContain("drawHoldRequested");
    expect(view.backgroundThrottlingStates).toEqual([]);
    expect(harness.heldDrawingWindowIds).toEqual([]);
  });

  it("sends an agent's Ctrl+R to its page as the agent sent it, and lets it through", async () => {
    const harness = createHarnessWithOptions({ focusGuardWindow: true });
    const { capability, view } = await attach(harness);
    setFocusedFrames(harness, view);
    for (const type of ["keyDown", "keyUp"] as const) {
      await expect(
        harness.manager.dispatchElectronTabCdp(
          screenshotDispatch(capability, {
            kind: "cdpDispatchKeyEvent",
            type,
            key: "r",
            code: "KeyR",
            text: null,
            modifiers: 2,
            unmodifiedText: null,
            windowsVirtualKeyCode: null,
            location: null,
            isKeypad: null,
            autoRepeat: null,
            commands: null,
          }),
        ),
      ).resolves.toMatchObject({ ok: true });
    }

    expect(view.debugger.commands).toContainEqual({
      method: "Input.dispatchKeyEvent",
      params: expect.objectContaining({
        type: "keyDown",
        key: "r",
        code: "KeyR",
        modifiers: 2,
      }),
      sessionId: undefined,
    });
    expect(view.debugger.commands).toContainEqual({
      method: "Input.dispatchKeyEvent",
      params: expect.objectContaining({
        type: "keyUp",
        key: "r",
        code: "KeyR",
        modifiers: 2,
      }),
      sessionId: undefined,
    });
    expect(view.reloadCalls).toBe(0);
  });

  it("leaves the person's key to the menu while an agent's key command is out", async () => {
    const harness = createHarnessWithOptions({ focusGuardWindow: true });
    const { capability, view } = await attach(harness);
    setFocusedFrames(harness, view);
    // The agent's key carries no native key code, so Chromium hands it to no
    // `before-input-event` nor the menu; the person's reaches the page meanwhile.
    onDispatchedKeyDown(view, () => {
      view.emit(
        "before-input-event",
        { preventDefault: vi.fn() },
        { ...personKey("r", "KeyR"), control: true },
      );
    });

    await harness.manager.dispatchElectronTabCdp(
      screenshotDispatch(capability, agentKeyA),
    );

    expect(view.debugger.commands).toContainEqual(
      expect.objectContaining({
        method: "Input.dispatchKeyEvent",
        params: expect.not.objectContaining({
          nativeVirtualKeyCode: expect.anything(),
        }),
      }),
    );
    expect(view.menuShortcutsIgnored).toEqual([false]);
  });

  it("releases drawing holds when frame-aligned input reaches its deadline", async () => {
    const deadlineMs = await guestDrawingDeadlineMs();
    vi.useFakeTimers();
    try {
      const harness = createHarness();
      const { capability, view } = await attach(harness);
      view.debugger.deferMethod("Input.dispatchMouseEvent");
      const commandReached = Promise.withResolvers<void>();
      const sendCommand = view.debugger.sendCommand.bind(view.debugger);
      vi.spyOn(view.debugger, "sendCommand").mockImplementation(
        (method, params, sessionId) => {
          const result = sendCommand(method, params, sessionId);
          if (method === "Input.dispatchMouseEvent") commandReached.resolve();
          return result;
        },
      );
      const dispatch = harness.manager.dispatchElectronTabCdp(
        screenshotDispatch(
          capability,
          mouseInputCommand("cdpDispatchMouseEvent", "mouseMoved"),
        ),
      );
      await commandReached.promise;

      await vi.advanceTimersByTimeAsync(deadlineMs);

      expect(harness.windowDrawingReleases).toEqual(["window-1"]);
      expect(view.backgroundThrottlingStates).toEqual([false, true]);
      view.debugger.resolveDeferredMethod("Input.dispatchMouseEvent", {});
      await expect(dispatch).resolves.toMatchObject({ ok: true });
      expect(harness.windowDrawingReleases).toEqual(["window-1"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not send frame-aligned input whose preparation outlasted its drawing deadline", async () => {
    const deadlineMs = await guestDrawingDeadlineMs();
    vi.useFakeTimers();
    try {
      const harness = createHarness();
      const { capability, view } = await attach(harness);
      // Stands for focus preparation that resumes only after the deadline.
      const prepared = Promise.withResolvers<void>();
      const preparing = Promise.withResolvers<void>();
      const dispatchInput = harness.manager.agentFocus.dispatchInput.bind(
        harness.manager.agentFocus,
      );
      vi.spyOn(harness.manager.agentFocus, "dispatchInput").mockImplementation(
        async (...args) => {
          preparing.resolve();
          await prepared.promise;
          return dispatchInput(...args);
        },
      );
      const dispatch = harness.manager.dispatchElectronTabCdp(
        screenshotDispatch(
          capability,
          mouseInputCommand("cdpDispatchMouseEvent", "mouseMoved"),
        ),
      );
      await preparing.promise;

      await vi.advanceTimersByTimeAsync(deadlineMs);
      expect(harness.windowDrawingReleases).toEqual(["window-1"]);
      prepared.resolve();

      await expect(dispatch).resolves.toMatchObject({
        ok: false,
        error: { kind: "cdp_error" },
      });
      expect(view.debugger.commands.map(({ method }) => method)).not.toContain(
        "Input.dispatchMouseEvent",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes no hold for other CDP commands", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);

    await harness.manager.dispatchElectronTabCdp(
      screenshotDispatch(capability, { kind: "cdpGetFrameTree" }),
    );

    expect(view.lifecycle).not.toContain("drawHoldRequested");
    expect(view.lifecycle).not.toContain("drawHoldReleased");
  });

  it("holds the guest drawn for as long as PiP streams", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);

    await harness.manager.startPipCapture(
      "window-1",
      { ...capability, ...PIP_INPUT },
      () => undefined,
    );
    await view.untilLifecycle((steps) => steps.includes("capturePage"));
    expect(view.lifecycle).toContain("drawHoldRequested");
    expect(view.lifecycle).toContain("capturePage");
    expect(view.lifecycle).not.toContain("drawHoldReleased");

    harness.manager.pip.stop();
    // PiP was the guest's last reader, so it puts the guest back to sleep.
    await view.untilLifecycle((steps) => steps.includes("resetCopy"));
    expect(view.lifecycle.slice(-2)).toEqual(["drawHoldReleased", "resetCopy"]);
  });

  it("releases the PiP hold when the tab is released", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const firstFrame = Promise.withResolvers<void>();
    await harness.manager.startPipCapture(
      "window-1",
      { ...capability, ...PIP_INPUT },
      ({ frame }) => {
        if (frame.kind === "frame") firstFrame.resolve();
      },
    );
    await firstFrame.promise;

    // The first frame has been read, so only the stream's own hold is left.
    expect(view.lifecycle).not.toContain("drawHoldReleased");

    await harness.manager.releaseTab(capability);
    await view.untilLifecycle((steps) => steps.includes("drawHoldReleased"));

    expect(
      view.lifecycle.filter((step) => step === "drawHoldReleased"),
    ).toHaveLength(1);
  });

  it("releases the PiP hold when starting fails", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);

    await expect(
      harness.manager.startPipCapture(
        "window-1",
        { ...capability, ...PIP_INPUT },
        () => {
          throw new Error("frame sink failed");
        },
      ),
    ).rejects.toThrow("frame sink failed");

    expect(view.lifecycle).toContain("drawHoldRequested");
    expect(view.lifecycle.slice(-2)).toEqual(["drawHoldReleased", "resetCopy"]);
  });

  it("never reads for a PiP stopped before the guest was drawn, and sends one release", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const deliver = harness.withholdDrawHoldAcknowledgements();

    await harness.manager.startPipCapture(
      "window-1",
      { ...capability, ...PIP_INPUT },
      () => undefined,
    );
    await view.untilLifecycle((steps) => steps.includes("drawHoldRequested"));
    harness.manager.pip.stop();
    deliver();
    await view.untilLifecycle((steps) => steps.includes("drawHoldReleased"));

    expect(drawHoldSteps(view)).toEqual([
      "drawHoldRequested",
      "drawHoldReleased",
    ]);
  });

  it("keeps the guest held until a PiP read in flight completes after a stop", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    view.deferCaptures = true;

    await harness.manager.startPipCapture(
      "window-1",
      { ...capability, ...PIP_INPUT },
      () => undefined,
    );
    await view.untilLifecycle((steps) => steps.includes("capturePage"));
    expect(drawHoldSteps(view)).toEqual(["drawHoldRequested", "capturePage"]);

    harness.manager.pip.stop();
    expect(drawHoldSteps(view)).toEqual(["drawHoldRequested", "capturePage"]);

    view.resolveNextCapture();
    await view.untilLifecycle((steps) => steps.includes("drawHoldReleased"));
    expect(drawHoldSteps(view)).toEqual([
      "drawHoldRequested",
      "capturePage",
      "drawHoldReleased",
    ]);
  });
});

describe("BrowserViewManager orphan release", () => {
  const ensureInput = (connectionId: string | null) => ({
    hostId: "host-1",
    sessionId: "session-1",
    tabId: BASE_TILE_KEY.pageSessionId,
    requestedUrl: "https://example.com/",
    profile: "primary" as const,
    remoteRoute: false,
    seedStorageState: null,
    connectionId,
  });

  async function ensureOn(connectionId: string | null) {
    const harness = createHarness();
    const capability = await harness.manager.ensureTab(
      "window-1",
      ensureInput(connectionId),
    );
    await harness.manager.acceptTab(capability);
    const key = {
      hostId: capability.hostId,
      sessionId: capability.sessionId,
      tabId: capability.tabId,
    };
    return { harness, capability, key };
  }

  it("spares a guest ensured on the releasing connection when released by key", async () => {
    const { harness, key } = await ensureOn("connection-1");

    await expect(
      harness.manager.releaseOrphanTab("window-1", {
        ...key,
        registrationId: null,
        connectionId: "connection-1",
      }),
    ).resolves.toBeNull();
  });

  it("closes a guest ensured on another connection when released by key", async () => {
    const { harness, capability, key } = await ensureOn("connection-1");

    await expect(
      harness.manager.releaseOrphanTab("window-1", {
        ...key,
        registrationId: null,
        connectionId: "connection-2",
      }),
    ).resolves.toBe(capability.registrationId);
    await expect(
      harness.manager.releaseOrphanTab("window-1", {
        ...key,
        registrationId: null,
        connectionId: "connection-2",
      }),
    ).resolves.toBeNull();
  });

  it("spares a guest a later connection restored", async () => {
    const { harness, capability, key } = await ensureOn("connection-1");
    const restored = await harness.manager.ensureTab(
      "window-1",
      ensureInput("connection-2"),
    );
    expect(restored.registrationId).toBe(capability.registrationId);

    await expect(
      harness.manager.releaseOrphanTab("window-1", {
        ...key,
        registrationId: null,
        connectionId: "connection-2",
      }),
    ).resolves.toBeNull();
  });

  it("keeps the relocated guest when a key-scoped release races the relocation", async () => {
    const { harness, key } = await ensureOn("connection-1");
    const relocated = harness.manager.ensureTab(
      "window-2",
      ensureInput("connection-3"),
    );

    await expect(
      harness.manager.releaseOrphanTab("window-1", {
        ...key,
        registrationId: null,
        connectionId: "connection-2",
      }),
    ).resolves.toBeNull();
    const moved = await relocated;
    await expect(
      harness.manager.releaseOrphanTab("window-2", {
        ...key,
        registrationId: moved.registrationId,
        connectionId: "connection-3",
      }),
    ).resolves.toBe(moved.registrationId);
  });

  it("starts the close before returning, so an ensure behind it births a fresh guest", async () => {
    const { harness, capability, key } = await ensureOn("connection-1");
    const release = {
      ...key,
      registrationId: null,
      connectionId: "connection-2",
    };
    const released = harness.manager.releaseOrphanTab("window-1", release);
    const repeated = harness.manager.releaseOrphanTab("window-1", release);
    const fresh = await harness.manager.ensureTab(
      "window-1",
      ensureInput("connection-2"),
    );

    await expect(released).resolves.toBe(capability.registrationId);
    await expect(repeated).resolves.toBeNull();
    expect(fresh.registrationId).not.toBe(capability.registrationId);
  });

  it("spares a guest still being born when released by key from a later connection", async () => {
    const harness = createHarness();
    // Seeded, so the birth attaches a debugger and its CDP can be held open.
    const birth = harness.manager.ensureTab("window-1", {
      ...ensureInput("connection-1"),
      seedStorageState: {
        cookies: [],
        origins: [
          {
            origin: "https://example.com",
            localStorage: [{ name: "token", value: "carried" }],
          },
        ],
        forgetLedgerAcked: 0,
        primaryJar: {
          userId: null,
          unansweredRemovalSites: null,
          unsentRemovalSites: [],
          removalGeneration: 0,
        },
        homePartition: null,
      },
    });
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");
    const debug = view.debugger;
    debug.deferCommands = true;
    await debug.until(() => debug.commands.length > 0);

    await expect(
      harness.manager.releaseOrphanTab("window-1", {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: BASE_TILE_KEY.pageSessionId,
        registrationId: null,
        connectionId: "connection-2",
      }),
    ).resolves.toBeNull();
    expect(view.closeCalls).toBe(0);

    debug.deferCommands = false;
    for (const resolve of debug.commandResolvers.splice(0)) resolve(null);
    await birth;
  });

  it("starts an exact release's close before returning, so an ensure behind it births a fresh guest", async () => {
    const { harness, capability } = await ensureOn("connection-1");
    const released = harness.manager.releaseTab(capability);
    const fresh = await harness.manager.ensureTab(
      "window-1",
      ensureInput("connection-1"),
    );

    await expect(released).resolves.toBe(true);
    expect(fresh.registrationId).not.toBe(capability.registrationId);
  });

  it("leaves another window's guest alone", async () => {
    const { harness, key } = await ensureOn("connection-1");

    await expect(
      harness.manager.releaseOrphanTab("window-2", {
        ...key,
        registrationId: null,
        connectionId: "connection-2",
      }),
    ).resolves.toBeNull();
  });
});

describe("BrowserViewManager real tabs", () => {
  afterEach(() => {
    remoteSessions.clear();
  });

  it("closes only real tabs in the target window via closeRealTabs and scopes readRealTabClearSiteTarget to real tabs", async () => {
    const harness = createHarness();
    const keyRealWin1: BrowserViewTileKey = {
      viewTabId: "vt-r1",
      paneId: "pane-r1",
      tileInstanceId: "tile-r1",
      pageSessionId: "page-r1",
    };
    const keyLocalWin1: BrowserViewTileKey = {
      viewTabId: "vt-l1",
      paneId: "pane-l1",
      tileInstanceId: "tile-l1",
      pageSessionId: "page-l1",
    };
    const keyRealWin2: BrowserViewTileKey = {
      viewTabId: "vt-r2",
      paneId: "pane-r2",
      tileInstanceId: "tile-r2",
      pageSessionId: "page-r2",
    };

    const realWin1 = await attachNativeTab(
      harness,
      "window-1",
      keyRealWin1,
      "https://app.example/a",
    );
    const localWin1 = await attachNativeTab(
      harness,
      "window-1",
      keyLocalWin1,
      "https://app.example/b",
    );
    const realWin2 = await attachNativeTab(
      harness,
      "window-2",
      keyRealWin2,
      "https://app.example/c",
    );
    remoteSessions.add(realWin1.view.session);
    remoteSessions.add(realWin2.view.session);

    expect(
      harness.manager.readClearSiteTarget("window-1", keyRealWin1),
    ).toBeNull();
    expect(
      harness.manager.readRealTabClearSiteTarget("window-1", keyRealWin1),
    ).toEqual({
      domain: "app.example",
      guestSession: realWin1.view.session,
    });
    expect(
      harness.manager.readRealTabClearSiteTarget("window-1", keyLocalWin1),
    ).toBeNull();

    // It answers the tab it closed, which the caller reports as closed here.
    expect(
      await harness.manager.closeRealTabs("window-1", [
        realWin1.capability,
        localWin1.capability,
        realWin2.capability,
      ]),
    ).toEqual([realWin1.capability]);

    expect(realWin1.view.closeCalls).toBe(1);
    expect(localWin1.view.closeCalls).toBe(0);
    expect(realWin2.view.closeCalls).toBe(0);
  });
});

describe("BrowserViewManager remote partition resolution before navigation", () => {
  it("awaits remote resolvePartition (proxy in place) before attaching the guest or navigating", async () => {
    const partitionDeferred = Promise.withResolvers<string>();
    const harness = createHarnessWithOptions({
      resolvePartition: () => partitionDeferred.promise,
    });

    const ensuring = harness.manager.ensureTab("window-1", {
      hostId: "remote-host-1",
      sessionId: "sess-1",
      tabId: "tab-1",
      requestedUrl: "http://localhost:5173/app",
      profile: "primary",
      remoteRoute: true,
      seedStorageState: null,
      connectionId: null,
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(harness.attachMints).toEqual([]);
    expect(harness.guests).toEqual([]);

    partitionDeferred.resolve("persist:traycer-remote-abc123");
    const capability = await ensuring;

    expect(harness.attachMints).toHaveLength(1);
    expect(harness.attachMints[0]?.partition).toBe(
      "persist:traycer-remote-abc123",
    );
    await harness.manager.acceptTab(capability);
    const guest = harness.guests[0];
    if (guest === undefined) throw new Error("expected guest");
    await vi.waitFor(() =>
      expect(guest.loadUrls).toEqual([
        "about:blank",
        "http://localhost:5173/app",
      ]),
    );
    expect(capability).toMatchObject({
      hostId: "remote-host-1",
      sessionId: "sess-1",
      tabId: "tab-1",
    });
  });

  it("never attaches a guest or navigates when remote resolvePartition fails", async () => {
    const harness = createHarnessWithOptions({
      resolvePartition: () =>
        Promise.reject(new Error("The remote browser network is not ready.")),
    });

    await expect(
      harness.manager.ensureTab("window-1", {
        hostId: "remote-host-1",
        sessionId: "sess-1",
        tabId: "tab-1",
        requestedUrl: "http://localhost:5173/app",
        profile: "primary",
        remoteRoute: true,
        seedStorageState: null,
        connectionId: null,
      }),
    ).rejects.toThrow("The remote browser network is not ready.");

    expect(harness.attachMints).toEqual([]);
    expect(harness.guests).toEqual([]);
  });

  it("never returns a real-tab clear-site target for an isolated session on a remote partition", async () => {
    const harness = createHarnessWithOptions({
      resolvePartition: () => "traycer-remote-mem-isolated-deadbeef",
    });
    const key: BrowserViewTileKey = {
      viewTabId: "vt-iso",
      paneId: "pane-iso",
      tileInstanceId: "tile-iso",
      pageSessionId: "tab-iso",
    };

    const capability = await harness.manager.ensureTab("window-1", {
      hostId: "remote-host-1",
      sessionId: "sess-iso",
      tabId: key.pageSessionId,
      requestedUrl: "https://app.example/private",
      profile: "isolated",
      remoteRoute: true,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(capability);
    const guest = harness.guests[0];
    if (guest === undefined) throw new Error("expected guest");
    remoteSessions.add(guest.session);
    expect(
      harness.manager.attachSurface("window-1", {
        ...capability,
        bindingId: "binding-iso",
        surface: key,
      }),
    ).toBe(true);
    guest.emit("did-navigate", {}, "https://app.example/private", 200, "OK");

    expect(
      harness.manager.readRealTabClearSiteTarget("window-1", key),
    ).toBeNull();
  });
});

describe("BrowserViewManager reload", () => {
  const FORM_URL = "https://example.com/result";

  /** Puts the guest on a form's entry, and records each script run in it. */
  function onFormEntry(view: FakeWebContents): readonly unknown[] {
    const visits: unknown[] = [];
    const send = view.debugger.sendCommand.bind(view.debugger);
    vi.spyOn(view.debugger, "sendCommand").mockImplementation(
      (method, params, sessionId) => {
        if (method === "Page.getNavigationHistory") {
          return Promise.resolve({
            currentIndex: 0,
            entries: [{ url: FORM_URL, transitionType: "form_submit" }],
          });
        }
        if (method === "Runtime.evaluate") {
          visits.push(params.expression);
          view.recordLifecycle("freshVisit");
        }
        return send(method, params, sessionId);
      },
    );
    return visits;
  }

  it.each<
    [
      string,
      (
        harness: Harness,
        capability: BrowserViewNativeTabCapability,
        view: FakeWebContents,
      ) => Promise<void>,
    ]
  >([
    [
      "the tile's reload",
      async (harness, capability) => {
        await harness.manager.controlElectronTab("window-1", {
          ...capability,
          action: { kind: "reload" },
          origin: "app",
        });
      },
    ],
    [
      "a certificate retry",
      (harness, _capability, view) => {
        harness.emitCertificateError({
          webContentsId: view.id,
          certificateErrorId: "certificate-1",
          url: FORM_URL,
          hostname: "example.com",
          error: "net::ERR_CERT_AUTHORITY_INVALID",
          fingerprint: "fingerprint",
          subject: "subject",
          issuer: "issuer",
          certificatePem: "refused",
        });
        harness.manager.clearCertificateError("window-1", {
          ...BASE_TILE_KEY,
          certificateErrorId: "certificate-1",
        });
        return Promise.resolve();
      },
    ],
    [
      "the menu",
      (harness, _capability, view) => {
        expect(harness.manager.reloadBrowserTab(view.id, false)).toBe(true);
        return Promise.resolve();
      },
    ],
  ])("opens a form page fresh on %s", async (_trigger, reload) => {
    const harness = createHarness();
    const { capability, view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );
    const visits = onFormEntry(view);
    const stepsBefore = view.lifecycle.length;

    await reload(harness, capability, view);
    await view.untilLifecycle((steps) =>
      steps
        .slice(stepsBefore)
        .some((step) => step === "freshVisit" || step === "reload"),
    );

    expect(visits).toEqual([`location.replace("${FORM_URL}")`]);
    expect(view.reloadCalls).toBe(0);
  });

  it("ignores a menu reload for a foreign tab id", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );

    expect(harness.manager.reloadBrowserTab(view.id + 1000, true)).toBe(false);
    expect(view.lifecycle.filter((step) => step.startsWith("reload"))).toEqual(
      [],
    );
  });
});

describe("BrowserViewManager last-tab cookie observer flush (RT-5B)", () => {
  it("awaits onPartitionLastTabClosed only when the last non-replaced guest for a partition closes, flushing a sign-in inside the coalescing window", async () => {
    const { BrowserCookieChangeObserver, BROWSER_COOKIE_DELTA_WINDOW_MS } =
      await import("../storage/browser-cookie-change-observer");
    const { matchesDomainFilter } =
      await import("../storage/__tests__/cookie-jar-fixture");
    const { makeSessionCookie } =
      await import("../storage/__tests__/cookie-jar-fixture");

    const jarCookies: import("electron").Cookie[] = [];
    const cookieListenerRef: {
      current:
        | ((
            event: unknown,
            cookie: import("electron").Cookie,
            cause: string,
            removed: boolean,
          ) => void)
        | null;
    } = { current: null };
    const deltas: import("@traycer/protocol/host/browser/contracts").BrowserPrimaryProfileDelta[] =
      [];
    const observer = new BrowserCookieChangeObserver({
      isJustUsed: () => false,
      cookies: {
        get: async (filter) => {
          const domain = filter.domain;
          return domain === undefined
            ? [...jarCookies]
            : jarCookies.filter((cookie) =>
                matchesDomainFilter(cookie.domain ?? "", domain),
              );
        },
        on: (_event, listener) => {
          cookieListenerRef.current = listener;
        },
        off: (_event, listener) => {
          if (cookieListenerRef.current === listener) {
            cookieListenerRef.current = null;
          }
        },
      },
      emit: (delta) => deltas.push(delta),
      onSiteRemoval: () => undefined,
      onLocalCookieWrite: () => undefined,
      now: () => Date.now(),
      removalGraceClock: null,
      coalesceWindowMs: BROWSER_COOKIE_DELTA_WINDOW_MS,
      singleHome: true,
    });
    observer.attach();

    const remotePartition = "persist:traycer-remote-last-tab";
    const flushCalls: string[] = [];
    const flushStarted = Promise.withResolvers<void>();
    const releaseFlush = Promise.withResolvers<void>();

    const harness = createHarnessWithOptions({
      resolvePartition: () => remotePartition,
      onPartitionLastTabClosed: async (partition) => {
        flushCalls.push(partition);
        if (partition === remotePartition) {
          flushStarted.resolve();
          await releaseFlush.promise;
          await observer.flush();
        }
      },
    });

    const first = await harness.manager.ensureTab("window-1", {
      hostId: "remote-host-1",
      sessionId: "sess-1",
      tabId: "tab-1",
      requestedUrl: "https://login.example.test/",
      profile: "primary",
      remoteRoute: true,
      seedStorageState: null,
      connectionId: null,
    });
    const second = await harness.manager.ensureTab("window-1", {
      hostId: "remote-host-1",
      sessionId: "sess-2",
      tabId: "tab-2",
      requestedUrl: "https://login.example.test/settings",
      profile: "primary",
      remoteRoute: true,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(first);
    await harness.manager.acceptTab(second);

    // Sign-in happens inside the 2s coalescing window; no delta has flushed yet.
    const signInCookie = makeSessionCookie({
      name: "session_tok",
      domain: "login.example.test",
    });
    jarCookies.push(signInCookie);
    cookieListenerRef.current?.({}, signInCookie, "explicit", false);
    expect(deltas).toEqual([]);

    // Closing the first tab leaves tab-2 open on the same partition: must NOT flush.
    await harness.manager.releaseTab(first);
    expect(flushCalls).toEqual([]);
    expect(deltas).toEqual([]);

    // Closing the last tab triggers onPartitionLastTabClosed BEFORE notifyNativeTabClosedObserver fires.
    const nativeClosedCapabilities: BrowserViewNativeTabCapability[] = [];
    const stopNativeClose = observeNativeTabClosed(harness.manager, (cap) => {
      nativeClosedCapabilities.push(cap);
    });
    let releaseSettled = false;
    const releasingLast = harness.manager.releaseTab(second).then((res) => {
      releaseSettled = true;
      return res;
    });
    await flushStarted.promise;
    expect(flushCalls).toEqual([remotePartition]);
    expect(releaseSettled).toBe(false);
    expect(nativeClosedCapabilities).toEqual([]);

    releaseFlush.resolve();
    expect(await releasingLast).toBe(true);
    expect(releaseSettled).toBe(true);
    expect(nativeClosedCapabilities).toEqual([second]);
    stopNativeClose();
    expect(deltas).toHaveLength(1);
    const flushedDelta = deltas[0];
    if (flushedDelta === undefined) throw new Error("expected flushed delta");
    expect(flushedDelta.domain).toBe("example.test");
    expect(flushedDelta.cookies.map((c) => c.name)).toEqual(["session_tok"]);

    observer.dispose();
  });

  it("does not treat a tab replacement transfer as last-tab close for onPartitionLastTabClosed", async () => {
    const remotePartition = "persist:traycer-remote-transfer";
    const flushCalls: string[] = [];
    const harness = createHarnessWithOptions({
      resolvePartition: () => remotePartition,
      onPartitionLastTabClosed: async (partition) => {
        flushCalls.push(partition);
      },
    });

    const first = await harness.manager.ensureTab("window-1", {
      hostId: "remote-host-1",
      sessionId: "sess-1",
      tabId: "tab-move",
      requestedUrl: "https://move.example.test/",
      profile: "primary",
      remoteRoute: true,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(first);

    const moved = await harness.manager.ensureTab("window-2", {
      hostId: "remote-host-1",
      sessionId: "sess-1",
      tabId: "tab-move",
      requestedUrl: "https://move.example.test/",
      profile: "primary",
      remoteRoute: true,
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(moved);
    expect(flushCalls).toEqual([]);

    await harness.manager.releaseTab(moved);
    expect(flushCalls).toEqual([remotePartition]);
  });
});

describe("BrowserViewManager the person's use of a page", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is reported and marks the page's site for a minute after the person's input, and not for an agent's or a scrolling page", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const harness = createHarness();
    const readings: boolean[] = [];
    harness.manager.onNativeTabStatusChange((reading) => {
      readings.push(reading.inUse);
    });
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_TILE_KEY,
      "https://www.used-by-person.test/page",
    );
    const partition = partitionForProfile("primary", "session-1");
    const justUsed = (): boolean =>
      isSiteJustUsed(partition, "used-by-person.test");

    const agentKey = { type: "keyDown", key: "a" };
    Reflect.set(agentKey, "_modifiers", FROM_DEBUGGER);
    view.emit(
      "before-input-event",
      { preventDefault: () => undefined },
      agentKey,
    );
    const agentTouch: InputEvent = { type: "touchStart", modifiers: [] };
    Reflect.set(agentTouch, "_modifiers", FROM_DEBUGGER);
    view.emit("input-event", {}, agentTouch);
    view.emit("input-event", {}, { type: "gestureScrollBegin" });
    view.emit("input-event", {}, { type: "gestureScrollUpdate" });
    view.emit("input-event", {}, { type: "gestureScrollEnd" });
    expect(justUsed()).toBe(false);
    expect(readings).not.toContain(true);

    view.emit(
      "before-input-event",
      { preventDefault: () => undefined },
      { type: "keyDown", key: "a" },
    );
    expect(justUsed()).toBe(true);
    expect(readings.at(-1)).toBe(true);

    const readingsInUse = readings.length;
    await vi.advanceTimersByTimeAsync(PERSON_USE_MS - 1);
    expect(justUsed()).toBe(true);
    expect(readings).toHaveLength(readingsInUse);

    // No other event of the tab: the end of the minute reports itself.
    await vi.advanceTimersByTimeAsync(1);
    expect(justUsed()).toBe(false);
    expect(readings).toHaveLength(readingsInUse + 1);
    expect(readings.at(-1)).toBe(false);
  });
});
