import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { isHeldGuestFocused } from "../../app/held-guest-focus";
import { log } from "../../app/logger";
import { RunnerHostEvent } from "../../../ipc-contracts/ipc-channels";
import {
  BROWSER_DIALOG_MESSAGE_MAX_CHARS,
  NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
} from "@traycer/protocol/host/browser/contracts";
import type {
  BrowserCdpCommand,
  BrowserCdpResult,
} from "@traycer/protocol/host/browser/cdp-contracts";
import type { MainConfirmation } from "../../app/confirm-destructive";
import {
  BrowserViewDownloads,
  type BrowserDownloadItem,
} from "../browser-download";
import {
  BrowserViewManager,
  FRAME_READ_DEADLINE_MS,
} from "../browser-view-manager";
import { WATCH_LIMIT_MS, type CssRect } from "../debug/browser-frame-geometry";
import { FRAME_ATTACH_LOG_SIZE } from "../debug/browser-frame-routes";
import {
  ELECTRON_ISOLATED_WORLD_NAME,
  GUEST_FRAME_WATCH_GLOBAL,
} from "../../../ipc-contracts/guest-frame-watch";
import type { BrowserViewNativeDialogEvent } from "../manager/browser-view-native-capture";
import { BrowserSessionsRegistry } from "../../browser-sessions/browser-sessions-owner";
import { createRegistryHarness } from "../../browser-sessions/__tests__/browser-sessions-stream-fixture";
import { MAX_BROWSER_VIEW_POPUPS } from "../manager/browser-view-popups";
import { pickGuestReset } from "../manager/browser-view-guest-rest";
import type {
  BrowserViewCapturedImage,
  BrowserViewCaptureOptions,
  BrowserViewCropRect,
  BrowserViewDebugger,
  BrowserViewElectronTabCdpDispatch,
  BrowserViewEnsureTab,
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
  BrowserViewNativeTabCapability,
  BrowserViewOpenTileRequest,
  BrowserViewNativeTabStatusChange,
  BrowserViewTileKey,
} from "@traycer-clients/shared/platform/browser-view";
import type { PipCaptureIpcPayload } from "../../../ipc-contracts/pip-capture-types";
import type {
  BrowserAnnotationAttachedIpcEvent,
  BrowserAnnotationSessionIpcEvent,
  BrowserAnnotationTheme,
} from "../../../ipc-contracts/browser-annotation-types";
import { ANNOTATION_BINDING_NAME } from "../annotation/browser-annotation-overlay-script";
import type {
  BrowserSessionCertificateErrorChange,
  BrowserSessionDownloadChange,
  BrowserSessionProfileRequest,
} from "../browser-session";
import {
  debuggerKey,
  FROM_DEBUGGER,
  personKey,
} from "../manager/__tests__/input-event-fixtures";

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

/** What a cropped copy encodes to; a whole copy encodes to `[1, 2, 3]`. */
const CROPPED_BYTES = Buffer.from([7, 8, 9]);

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
  /** Each crop of a copy; the cropped image encodes to `CROPPED_BYTES`. */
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
          toJPEG: () => CROPPED_BYTES,
          toPNG: () => CROPPED_BYTES,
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
  }

  stop(): void {
    this.stopCalls += 1;
  }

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
  readonly sentInputEvents: Array<{
    readonly type: "keyDown";
    readonly keyCode: string;
    readonly modifiers: readonly string[];
  }> = [];

  focus(): void {}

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

class FakeWindow implements BrowserViewWindow {
  readonly webContents = new FakeHostWebContents();
  destroyed = false;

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
  until(predicate: () => boolean): Promise<void>;
  readonly windows: Map<string, FakeWindow>;
  readonly guests: FakeWebContents[];
  readonly attachMints: GuestAttachMint[];
  readonly releasedRendererGuests: string[];
  readonly seededWebContents: BrowserViewWebContents[];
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
  readonly onRendererReset?: (windowId: string) => void;
  readonly hostPlatform?: "darwin" | "other";
  readonly requireLoadedTargetForPageCommands?: boolean;
  /** Whether the run has a DevTools port or pipe open, from its start. */
  readonly remoteDebuggingOn?: boolean;
  /** This desktop's local host id; tabs default to owner "host-1" (co-located). */
  readonly localHostId?: string | null;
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
  const options: BrowserViewManagerOptions = {
    attachRendererGuest,
    releaseRendererGuest,
    getWindow: (windowId) => windows.get(windowId) ?? null,
    getFocusWindow: () => null,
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
        case RunnerHostEvent.browserViewGuestInputHeld:
          guestInputHeld.push({
            windowId,
            ...asPayload<BrowserViewGuestInputHeld>(payload),
          });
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
            });
          });
          return true;
        }
        default:
          throw new Error(`unexpected browser-view channel: ${channel}`);
      }
    },
    // The real one validates and narrows; this harness is about the manager,
    // so it echoes what it was handed - the narrowing has its own suite.
    seedStorageState: async (input, webContents) => {
      seededWebContents.push(webContents);
      changed();
      const hold = pendingSeedHold;
      pendingSeedHold = null;
      if (hold !== null) await hold;
      return input.seedStorageState;
    },
    observePrimaryProfileOrigin: (url, _webContents, profile) => {
      if (profile !== "primary") return;
      primaryProfileObservedUrls.push(url);
    },
    releaseSessionStorage: (request) => {
      releasedIsolatedSessions.push(request);
      changed();
    },
    hostPlatform: harnessOptions?.hostPlatform ?? "darwin",
  };
  manager = new BrowserViewManager(options);
  createdManagers.push(manager);
  return {
    manager,
    until,
    windows,
    guests,
    attachMints,
    releasedRendererGuests,
    seededWebContents,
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
  it("reports a deliberate guest press as an interaction to its surface window", async () => {
    const harness = createHarness();
    const { view } = await attachNativeTab(
      harness,
      "window-1",
      BASE_KEY,
      "https://example.com/",
    );

    view.emit(
      "before-mouse-event",
      { preventDefault: () => undefined },
      { type: "mouseDown", x: 1, y: 2, button: "left" },
    );

    expect(harness.interactionWindowIds).toEqual(["window-1"]);
    expect(harness.interactedTiles).toEqual([BASE_TILE_KEY]);
  });

  it("does not report an interaction when the native tab has no surface", async () => {
    const harness = createHarness();
    const capability = await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: BASE_TILE_KEY.pageSessionId,
      requestedUrl: "https://example.com/",
      profile: "primary",
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(capability);
    const view = harness.guests[0];
    if (view === undefined) throw new Error("expected native guest");

    view.emit(
      "before-mouse-event",
      { preventDefault: () => undefined },
      { type: "mouseDown", x: 1, y: 2, button: "left" },
    );

    expect(harness.interactionWindowIds).toEqual([]);
    expect(harness.interactedTiles).toEqual([]);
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

      frame(initialCast, timeMs / 1_000);
      expect(source.newestViewGeneration()).toBe(0);
      view.emit("input-event", {}, { type: "gestureScrollBegin" });
      expect(source.newestViewGeneration()).toBeNull();
      view.emit("input-event", {}, { type: "gestureScrollUpdate" });
      expect(source.newestViewGeneration()).toBeNull();
      frame(initialCast, timeMs / 1_000);
      expect(source.newestViewGeneration()).toBeNull();
      vi.setSystemTime(new Date(timeMs + 20));
      frame(initialCast, (timeMs + 20) / 1_000);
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
          ).length === 2,
      );
      const newCast = view.debugger.commands.findLast(
        (command) => command.method === "Page.startScreencast",
      )?.sessionId;
      if (newCast === undefined)
        throw new Error("expected restarted cast session");
      expect(attachedCastCount).toBe(attachCountBeforeEnd + 1);
      expect(newCast).not.toBe(initialCast);
      expect(
        view.debugger.commands
          .slice(commandCountBeforeEnd)
          .some(
            (command) =>
              command.method === "Target.detachFromTarget" &&
              command.params.sessionId === initialCast,
          ),
      ).toBe(true);
      expect(
        view.debugger.commands
          .slice(commandCountBeforeEnd)
          .some((command) => command.method === "Page.stopScreencast"),
      ).toBe(false);
      frame(initialCast, (timeMs + 20) / 1_000);
      expect(source.newestViewGeneration()).toBeNull();
      // The fresh session's frame shows the page where the gesture left it.
      frame(newCast, (timeMs + 20) / 1_000);
      expect(source.newestViewGeneration()).not.toBeNull();
      source.stop();
    } finally {
      vi.useRealTimers();
    }
  });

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
      seedStorageState: {
        cookies: [],
        origins: [
          {
            origin: "https://example.com",
            localStorage: [{ name: "token", value: "carried" }],
          },
        ],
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
      command: { kind: "cdpGetFrameTree" },
    });

    expect(view.debugger.attached).toBe(true);
    expect(
      view.lifecycle.filter((step) => step === "Page.enable"),
    ).toHaveLength(2);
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
        person: true,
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
      seedStorageState: {
        cookies: [],
        origins: [
          {
            origin: "https://example.com",
            localStorage: [{ name: "token", value: "carried" }],
          },
        ],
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
      seedStorageState: null,
      connectionId: null,
    });
    const remaining = await harness.manager.ensureTab("window-2", {
      hostId: "host-1",
      sessionId: "session-remaining",
      tabId: "tab-remaining",
      requestedUrl: "https://example.com/remaining",
      profile: "primary",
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
      seedStorageState: null,
      connectionId: null,
    });
    const sharedInWindow2 = await harness.manager.ensureTab("window-2", {
      hostId: "host-1",
      sessionId: "session-shared",
      tabId: "tab-shared-window-2",
      requestedUrl: "https://example.com/shared-2",
      profile: "primary",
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
    // The re-placement mechanism is the teardown itself: the host suspends the
    // session to dormant and re-materializes the same durable tab on whichever
    // jar the pref now names. An isolated guest's jar is throwaway and never
    // reaches the persistent partition, and an unaccepted guest has no durable
    // route to be revived through - tearing either down would only destroy a
    // session nothing brings back.
    const harness = createHarness();
    const accepted = await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "primary-tab",
      requestedUrl: "https://example.com/",
      profile: "primary",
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
      seedStorageState: null,
      connectionId: null,
    });

    const migrated =
      await harness.manager.recreateNativeTabsOnCurrentPartition();

    expect(migrated).toHaveLength(1);
    expect(harness.guests.map((view) => view.closeCalls)).toEqual([1, 0, 0]);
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
      seedStorageState: null,
      connectionId: null,
    });
    const accepted = await harness.manager.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "accepted-tab",
      requestedUrl: "https://example.com/accepted",
      profile: "primary",
      seedStorageState: null,
      connectionId: null,
    });
    await harness.manager.acceptTab(accepted);

    harness.windows
      .get("window-1")
      ?.webContents.emit("render-process-gone", {}, { reason: "crashed" });

    expect(harness.guests.map((view) => view.closeCalls)).toEqual([1, 0]);
  });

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
    expect(view.backgroundThrottlingStates.at(-1)).toBe(false);

    harness.manager.pip.stop();
    expect(view.backgroundThrottlingStates.at(-1)).toBe(true);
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
    // A real popup allow needs a recent user gesture on the opener; tile and
    // scheme denials return before the gate, so this is inert for them.
    view.emit("input-event", {}, { type: "mouseDown" });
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
      seedStorageState: {
        cookies: [],
        origins: [
          {
            origin: "https://example.com",
            localStorage: [{ name: "token", value: "carried" }],
          },
        ],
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
    readonly seedStorageState: null;
    readonly connectionId: null;
  } {
    return {
      ...NATIVE_KEY,
      requestedUrl: "https://example.com/",
      profile: "primary",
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

  const ROOT_TARGET = { kind: "root" } as const;

  const PNG_SCREENSHOT = {
    kind: "cdpCaptureScreenshot",
    format: "png",
    quality: null,
  } as const;

  interface FrameFixture {
    /** The root `FRAME-1`'s child frames. */
    children: string[];
    /** Frames that are their own target, attached as session `oopif:<id>`. */
    outOfProcess: string[];
    /** A frame's own child frames, from the tree of the session holding it. */
    subframes: Record<string, string[]>;
    /**
     * Each frame owner's content box before any transform, as the session
     * holding its parent frame reports it, in the parent frame's own CSS px:
     * keyed `<session or "root">:<frame id>`. The owner has no border or
     * padding.
     */
    ownerBoxes: Record<string, CssRect>;
    /** An owner's CSS zoom, which the frame it holds is drawn at too. */
    ownerZooms: Record<string, number>;
    /** A `box-sizing: border-box` owner's padding on each side, as laid out. */
    ownerPaddings: Record<string, number>;
    /**
     * A CSS transform on an owner in `ownerBoxes`, about the box's top-left
     * corner, as `matrix(a, b, c, d, e, f)`.
     */
    ownerTransforms: Record<string, readonly number[]>;
    /** When set, `DOM.getFrameOwner` rejects with it. */
    ownerFailure: string | null;
    /**
     * An owner's own computed style beyond the defaults, and the ancestors
     * between it and its document's body, nearest first.
     */
    ownerStyles: Record<string, Record<string, string>>;
    ownerAncestors: Record<string, FakeAncestor[]>;
    /** The body of an owner's document, when it has a box of its own. */
    bodies: Record<string, FakeAncestor>;
    /** The root element's computed style beyond the defaults. */
    rootStyles: Record<string, Record<string, string>>;
    /** Owners `checkVisibility` reads as not shown. */
    hiddenOwners: string[];
    /**
     * Where Chromium's `IntersectionObserver` says an owner's border box
     * shows in its document, in client px, null for nowhere; whole without
     * one.
     */
    shownByChromium: Record<string, CssRect | null>;
    /**
     * Where an owner's document's client px are in its reported px:
     * `reported = (x, y) + scale * client`. Its client px are its reported px
     * without one.
     */
    clientMaps: Record<string, { x: number; y: number; scale: number }>;
    /** An owner's document's scrollport; unbounded without one. */
    documentBounds: Record<string, CssRect>;
    /** The tab's copy's width in device px; its CSS width is 160. */
    viewportDeviceWidth: number;
    /** Run once, at the first command sent after the copy. */
    afterCopy: (() => void) | null;
    /**
     * Each measure, fence (by session) and the copy, in the order the
     * debugger sees them.
     */
    steps: string[];
    /** A fence the page's script throws in. */
    fenceThrows: boolean;
    /**
     * A read that never answers, before the copy or after it: a measure, whose
     * first command is `Page.getLayoutMetrics`, a fence, or a watch's start
     * (before) or end (after). `stalled` is set once it is sent.
     */
    stall: { read: FrameRead; afterCopy: boolean } | null;
    stalled: boolean;
    /** The animations an owner's `getAnimations` answers. */
    ownerAnimations: Record<string, FakeAnimation[]>;
    /** Callbacks waiting for their documents' next frame, given its time. */
    frameCallbacks: ((time: number) => void)[];
    /** The observers reads made, in the order they were made. */
    observers: FakeObserver[];
    /**
     * Where a view transition is running: an owner's key for its document's,
     * or `<key>><localName>` for one scoped to an element holding it.
     */
    viewTransitions: string[];
    /** What `performance.now()` answers in the owners' documents. */
    clock: number;
    /**
     * Run at each fence, once its two frames are drawn, with a way to draw
     * another.
     */
    onFence: ((drawFrame: (page: PageInFrame) => void) => void) | null;
    /** Draws another frame of every document. */
    drawFrame: (page: PageInFrame) => void;
    /** The input listeners in each document, by `session:frameId`. */
    inputListeners: Map<string, Map<string, () => void>>;
    /**
     * The desktop's own scroll and scroll-end listeners in an owner's
     * document, by `<owner> <type>`. A target is the document, the nearest of
     * `ownerAncestors`, or an element the owner is not in.
     */
    scrolls: Map<string, (target: ScrollTarget) => void>;
    /**
     * The owner whose document had each scroll or scroll-end event, in order,
     * as the guest's frame-watch preload counts them.
     */
    scrollEvents: string[];
    /** Input each document's frame-watch preload counted, by `session:frameId`. */
    inputCounts: Map<string, number>;
    /** Documents, by `session:frameId`, the guests' preloads did not run in. */
    unpreloaded: string[];
    /** Documents, by `session:frameId`, whose `document.open()` dropped the preload's listeners. */
    preloadDropped: string[];
    /**
     * Documents, by `session:frameId`, with the preloads' world but not this
     * preload, as a subframe's initial empty document has.
     */
    preloadMissing: string[];
    /**
     * Raises a scroll or scroll-end event in an owner's document. The page's
     * own capture listener, added first, may stop it before the desktop's.
     */
    scroll: (
      key: string,
      target: ScrollTarget,
      type: "scroll" | "scrollend",
      stoppedByPage: boolean,
    ) => void;
    /**
     * Raises input on a document's window, by `session:frameId`. The page's
     * own capture listener, added first, may stop it before the desktop's.
     */
    input: (world: string, type: string, stoppedByPage: boolean) => void;
    /** Input a renderer holds back until the first frame at or after `at`. */
    heldInput: { world: string; type: string; at: number } | null;
    /** Documents, by `session:frameId`, that navigated away from their reads. */
    navigated: string[];
    /**
     * The page's own listeners on a document's window, by `session:frameId`,
     * as `DOMDebugger.getEventListeners` lists them.
     */
    pageListeners: Record<string, { type: string; useCapture: boolean }[]>;
    /** Run when a session's frame tree is read, before it answers. */
    onFrameTree: ((sessionId: string | undefined) => void) | null;
    /** Reports a document's main world, as `Runtime.enable` does. */
    announceMainWorld: (
      frameId: string,
      sessionId: string | undefined,
    ) => number;
    /** Sends the desktop a CDP event, from a session or the tab's own. */
    emit: (
      method: string,
      params: Record<string, unknown>,
      sessionId: string | undefined,
    ) => void;
  }

  /**
   * What the page's own script does in a frame: after the frame callbacks
   * before it, and after the resize observers made before it.
   */
  interface PageInFrame {
    readonly afterCallbacks: () => void;
    readonly afterResizeObservers: () => void;
    /** The task after the frame delivers its intersection entries. */
    readonly delivers: boolean;
  }

  const QUIET_PAGE: PageInFrame = {
    afterCallbacks: () => undefined,
    afterResizeObservers: () => undefined,
    delivers: true,
  };

  /**
   * A `ResizeObserver` or `IntersectionObserver`: a target observed since its
   * last report is reported in the next frame.
   */
  class FakeObserver {
    readonly fresh = new Set<FakeNode>();
    readonly records: unknown[] = [];

    constructor(
      readonly kind: "resize" | "intersection",
      private readonly report: (entries: unknown[]) => void,
    ) {}

    observe(target: FakeNode): void {
      this.fresh.add(target);
    }

    unobserve(target: FakeNode): void {
      this.fresh.delete(target);
    }

    disconnect(): void {
      this.fresh.clear();
      this.records.length = 0;
    }

    takeRecords(): unknown[] {
      return this.records.splice(0);
    }

    /** Reports each fresh target, now or with its records. */
    notice(): void {
      const targets = [...this.fresh];
      this.fresh.clear();
      if (targets.length === 0) return;
      if (this.kind === "resize") {
        this.report(targets.map((target) => ({ target })));
        return;
      }
      this.records.push(
        ...targets.map((target) => {
          const box = { ...target.getBoundingClientRect() };
          return {
            isIntersecting: true,
            boundingClientRect: box,
            intersectionRect: box,
            rootBounds: { x: 0, y: 0, width: 160, height: 90 },
          };
        }),
      );
    }

    /** Delivers its records, as the task after a frame does. */
    deliver(): void {
      const records = this.takeRecords();
      if (records.length > 0) this.report(records);
    }
  }

  type FrameRead = "measure" | "fence" | "watch";

  interface FakeAnimation {
    readonly playState: "running" | "paused" | "finished" | "idle";
    readonly pending: boolean;
    readonly effect: { getKeyframes(): Record<string, unknown>[] };
  }

  function fakeAnimation(
    playState: FakeAnimation["playState"],
    pending: boolean,
    keyframes: Record<string, unknown>[],
  ): FakeAnimation {
    return { playState, pending, effect: { getKeyframes: () => keyframes } };
  }

  /** An element above a frame owner in its document's flat tree. */
  interface FakeAncestor {
    localName: string;
    /** Its computed style beyond the defaults. */
    style: Record<string, string>;
    /** A details element's `::details-content` style beyond the defaults. */
    detailsContent: Record<string, string>;
    /** It is a modal dialog, an open popover or full screen. */
    topLayer: boolean;
    /** Its content box less any scrollbar, in its document's reported px. */
    content: CssRect;
    /** Its padding on each side, in its own px. */
    padding: number;
    /** The thickness of a classic scrollbar on its right and bottom, drawn. */
    scrollbar: number;
    /** How large it is drawn against its own px. */
    scale: number;
    /** Its scroll offset, in its own px. */
    scrolled: { x: number; y: number };
    /** The node below it is in the shadow tree it hosts, not slotted. */
    hostsShadowOfChild: boolean;
    /** The node below it is held by a slot in a closed shadow tree. */
    closedSlotsChild: boolean;
    animations: FakeAnimation[];
  }

  const ANCESTOR: FakeAncestor = {
    localName: "div",
    style: {},
    detailsContent: {},
    topLayer: false,
    content: { x: 0, y: 0, width: 160, height: 90 },
    padding: 0,
    scrollbar: 0,
    scale: 1,
    scrolled: { x: 0, y: 0 },
    hostsShadowOfChild: false,
    closedSlotsChild: false,
    animations: [],
  };

  /** Computed style as Chromium serialises it for an element with none set. */
  const DEFAULT_STYLE: Record<string, string> = {
    position: "static",
    display: "block",
    direction: "ltr",
    overflowX: "visible",
    overflowY: "visible",
    overflowClipMargin: "0px",
    contain: "none",
    contentVisibility: "visible",
    containerType: "normal",
    transform: "none",
    translate: "none",
    rotate: "none",
    scale: "none",
    perspective: "none",
    filter: "none",
    backdropFilter: "none",
    transformStyle: "flat",
    willChange: "auto",
    offsetPath: "none",
    transformOrigin: "0px 0px",
    clipPath: "none",
    clip: "auto",
    maskImage: "none",
    webkitMaskBoxImageSource: "none",
    borderTopLeftRadius: "0px",
    borderTopRightRadius: "0px",
    borderBottomRightRadius: "0px",
    borderBottomLeftRadius: "0px",
    boxSizing: "content-box",
    paddingTop: "0px",
    paddingRight: "0px",
    paddingBottom: "0px",
    paddingLeft: "0px",
    backfaceVisibility: "visible",
    scrollbarGutter: "auto",
  };

  interface FakeNode {
    readonly nodeType: number;
    readonly namespaceURI: string;
    readonly localName: string;
    parentNode: FakeNode | { nodeType: 11; host: FakeNode } | null;
    readonly assignedSlot: null;
    readonly shadowRoot: null;
    readonly style: Record<string, string>;
    readonly ancestor: FakeAncestor | null;
    readonly currentCSSZoom: number;
    scrollLeft: number;
    scrollTop: number;
    closedSlotted: boolean;
    checkVisibility(): boolean;
    matches: (selector: string) => boolean;
    getBoundingClientRect(): CssRect;
    getAnimations(): FakeAnimation[];
  }

  function fakeNode(
    localName: string,
    style: Record<string, string>,
    ancestor: FakeAncestor | null,
    shown: boolean,
    drawn: {
      readonly box: () => CssRect;
      readonly animations: () => FakeAnimation[];
    },
  ): FakeNode {
    const topLayer = ancestor?.topLayer ?? false;
    return {
      getBoundingClientRect: drawn.box,
      getAnimations: drawn.animations,
      nodeType: 1,
      namespaceURI: "http://www.w3.org/1999/xhtml",
      localName,
      parentNode: null,
      assignedSlot: null,
      shadowRoot: null,
      style,
      ancestor,
      currentCSSZoom: 1,
      scrollLeft: ancestor?.scrolled.x ?? 0,
      scrollTop: ancestor?.scrolled.y ?? 0,
      closedSlotted: false,
      checkVisibility: () => shown,
      matches: () => topLayer,
    };
  }

  /** An ancestor's computed size and padding, from its fake box. */
  function ancestorStyle(ancestor: FakeAncestor): Record<string, string> {
    const own = (drawn: number): string =>
      `${String(drawn / ancestor.scale)}px`;
    const padding = `${String(ancestor.padding)}px`;
    return {
      width: own(ancestor.content.width),
      height: own(ancestor.content.height),
      paddingTop: padding,
      paddingRight: padding,
      paddingBottom: padding,
      paddingLeft: padding,
      ...ancestor.style,
    };
  }

  function ancestorBoxModel(ancestor: FakeAncestor): unknown {
    const { content, scale, scrollbar } = ancestor;
    const padding = ancestor.padding * scale;
    const paddingBox = {
      x: content.x - padding,
      y: content.y - padding,
      width: content.width + 2 * padding + scrollbar,
      height: content.height + 2 * padding + scrollbar,
    };
    return {
      model: {
        content: transformedQuad(content, IDENTITY),
        padding: transformedQuad(paddingBox, IDENTITY),
        border: transformedQuad(paddingBox, IDENTITY),
        margin: transformedQuad(paddingBox, IDENTITY),
      },
    };
  }

  /**
   * Runs a desktop read on an owner the way Chromium would: against a fake of
   * its document's flat tree. `READ_CLIPS` answers by reference, so its answer
   * is kept for `Runtime.getProperties` and its elements for the box model
   * and node reads that follow.
   */
  type ScrollTarget = "document" | "holder" | "elsewhere";

  /** `preloadedIn` is the document whose preload global the read sees, if any. */
  function runOwnerRead(
    frames: FrameFixture,
    key: string,
    functionDeclaration: string,
    args: readonly unknown[],
    preloadedIn: string | null,
    objects: Map<string, unknown>,
  ): unknown {
    const still = {
      box: () => ({ x: 0, y: 0, width: 0, height: 0 }),
      animations: (): FakeAnimation[] => [],
    };
    // Each read sees the fixture as it is when the read runs.
    const drawnAs = (ancestor: FakeAncestor): typeof still => ({
      box: () => ancestor.content,
      animations: () => ancestor.animations,
    });
    const html = fakeNode(
      "html",
      frames.rootStyles[key] ?? {},
      null,
      true,
      still,
    );
    html.matches = (selector) =>
      selector === ":active-view-transition" &&
      frames.viewTransitions.includes(key);
    const bodyBox = frames.bodies[key];
    const body =
      bodyBox === undefined
        ? fakeNode("body", {}, null, true, still)
        : fakeNode(
            "body",
            ancestorStyle(bodyBox),
            bodyBox,
            true,
            drawnAs(bodyBox),
          );
    body.parentNode = html;
    const transform = frames.ownerTransforms[key];
    const owner = fakeNode(
      "iframe",
      {
        ...(transform === undefined
          ? {}
          : { transform: `matrix(${transform.join(", ")})` }),
        ...frames.ownerStyles[key],
      },
      null,
      !frames.hiddenOwners.includes(key),
      {
        box: () => frames.ownerBoxes[key] ?? still.box(),
        animations: () => frames.ownerAnimations[key] ?? [],
      },
    );
    let below = owner;
    let holder: FakeNode | null = null;
    for (const ancestor of frames.ownerAncestors[key] ?? []) {
      const node = fakeNode(
        ancestor.localName,
        ancestorStyle(ancestor),
        ancestor,
        true,
        drawnAs(ancestor),
      );
      const { matches } = node;
      node.matches = (selector) =>
        selector === ":active-view-transition"
          ? frames.viewTransitions.includes(`${key}>${ancestor.localName}`)
          : matches(selector);
      holder ??= node;
      below.parentNode = ancestor.hostsShadowOfChild
        ? { nodeType: 11, host: node }
        : node;
      below.closedSlotted = ancestor.closedSlotsChild;
      below = node;
    }
    below.parentNode = body;
    const document = { documentElement: html, body, scrollingElement: html };
    const read: unknown = new Function(
      "getComputedStyle",
      "document",
      "requestAnimationFrame",
      "visualViewport",
      "innerWidth",
      "innerHeight",
      "devicePixelRatio",
      "ResizeObserver",
      "IntersectionObserver",
      "performance",
      "addEventListener",
      "removeEventListener",
      "globalThis",
      `return ${functionDeclaration};`,
    )(
      (node: FakeNode, pseudo: string | undefined) => ({
        ...DEFAULT_STYLE,
        ...(pseudo === "::details-content"
          ? node.ancestor?.detailsContent
          : node.style),
      }),
      document,
      (callback: (time: number) => void) =>
        frames.frameCallbacks.push(callback),
      { offsetLeft: 0, offsetTop: 0, scale: 1, width: 160, height: 90 },
      160,
      90,
      frames.viewportDeviceWidth / 160,
      observerOf(frames, "resize"),
      observerOf(frames, "intersection"),
      { now: () => frames.clock },
      (type: string, listener: (event: { target: unknown }) => void) => {
        if (type !== "scroll" && type !== "scrollend") return;
        frames.scrolls.set(`${key} ${type}`, (target) => {
          listener({
            target:
              target === "document"
                ? document
                : target === "holder"
                  ? holder
                  : {},
          });
        });
      },
      (type: string) => {
        frames.scrolls.delete(`${key} ${type}`);
      },
      {
        ...(preloadedIn !== null
          ? {
              [GUEST_FRAME_WATCH_GLOBAL]: {
                scrolls: () =>
                  frames.scrollEvents.filter((owner) => owner === key).length,
                inputs: () => frames.inputCounts.get(preloadedIn) ?? 0,
                alive: () => !frames.preloadDropped.includes(preloadedIn),
              },
            }
          : {}),
      },
    );
    if (typeof read !== "function") throw new Error("Not a function.");
    const answer: unknown = Reflect.apply(read, owner, args);
    const id = `answer:${String(objects.size)}`;
    objects.set(id, answer);
    return { result: { type: "object", objectId: id } };
  }

  /**
   * Runs a desktop read on a document's window, keeping its listeners; in the
   * preloads' world when `preloaded`.
   */
  function runDocumentRead(
    frames: FrameFixture,
    world: string,
    expression: string,
    preloaded: boolean,
    objects: Map<string, unknown>,
  ): { result: { type: "object"; objectId: string } } {
    const listeners = new Map<string, () => void>();
    frames.inputListeners.set(world, listeners);
    const answer: unknown = new Function(
      "addEventListener",
      "removeEventListener",
      "dispatchEvent",
      "Event",
      "setTimeout",
      "clearTimeout",
      "requestAnimationFrame",
      "performance",
      "globalThis",
      `return ${expression};`,
    )(
      (type: string, listener: () => void) => listeners.set(type, listener),
      (type: string) => listeners.delete(type),
      (event: { type: string }) => {
        listeners.get(event.type)?.();
        return true;
      },
      class {
        constructor(readonly type: string) {}
      },
      setTimeout,
      clearTimeout,
      (callback: (time: number) => void) =>
        frames.frameCallbacks.push(callback),
      { now: () => frames.clock },
      preloaded
        ? {
            [GUEST_FRAME_WATCH_GLOBAL]: {
              inputs: () => frames.inputCounts.get(world) ?? 0,
              alive: () => !frames.preloadDropped.includes(world),
            },
          }
        : {},
    );
    const id = `answer:${String(objects.size)}`;
    objects.set(id, answer);
    return { result: { type: "object", objectId: id } };
  }

  /** A fake observer class whose observers the fixture keeps. */
  function observerOf(
    frames: FrameFixture,
    kind: FakeObserver["kind"],
  ): new (report: (entries: unknown[]) => void) => FakeObserver {
    return class extends FakeObserver {
      constructor(report: (entries: unknown[]) => void) {
        super(kind, report);
        frames.observers.push(this);
      }
    };
  }

  const IDENTITY = [1, 0, 0, 1, 0, 0];

  function isFakeNode(value: unknown): value is FakeNode {
    return typeof value === "object" && value !== null && "ancestor" in value;
  }

  /** The rectangle a quad's points span. */
  function bounds(quad: readonly number[]): CssRect {
    const xs = quad.filter((_, index) => index % 2 === 0);
    const ys = quad.filter((_, index) => index % 2 === 1);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
  }

  /** The box's quad as Chromium reports it: drawn, so transformed. */
  function transformedQuad(
    box: CssRect,
    [a, b, c, d, e, f]: readonly number[],
  ): number[] {
    return [
      [0, 0],
      [box.width, 0],
      [box.width, box.height],
      [0, box.height],
    ].flatMap(([u, v]) => [
      box.x + a * u + c * v + e,
      box.y + b * u + d * v + f,
    ]);
  }

  /**
   * Serves the tab's frames, read when a tree is asked for: the root
   * `FRAME-1` with `children` under it. The viewport is 160x90 CSS px drawn
   * at twice that, which is the fake's 320x180 copy.
   */
  function serveFrameTree(view: FakeWebContents): FrameFixture {
    // Each document's main world, by its execution context.
    const mainWorlds = new Map<number, string>();
    const frames: FrameFixture = {
      children: ["FRAME-2"],
      outOfProcess: [],
      subframes: {},
      ownerBoxes: {},
      ownerZooms: {},
      ownerPaddings: {},
      ownerTransforms: {},
      ownerFailure: null,
      ownerStyles: {},
      ownerAncestors: {},
      bodies: {},
      rootStyles: {},
      hiddenOwners: [],
      shownByChromium: {},
      clientMaps: {},
      documentBounds: {},
      viewportDeviceWidth: 320,
      afterCopy: null,
      steps: [],
      fenceThrows: false,
      stall: null,
      stalled: false,
      ownerAnimations: {},
      frameCallbacks: [],
      observers: [],
      viewTransitions: [],
      clock: 0,
      onFence: null,
      drawFrame: (page) => {
        drawFrame(page);
      },
      inputListeners: new Map(),
      scrolls: new Map(),
      scrollEvents: [],
      inputCounts: new Map(),
      unpreloaded: [],
      preloadDropped: [],
      preloadMissing: [],
      scroll: (key, target, type, stoppedByPage) => {
        frames.scrollEvents.push(key);
        if (!stoppedByPage) frames.scrolls.get(`${key} ${type}`)?.(target);
      },
      input: (world, type, stoppedByPage) => {
        frames.inputCounts.set(world, (frames.inputCounts.get(world) ?? 0) + 1);
        if (!stoppedByPage) frames.inputListeners.get(world)?.get(type)?.();
      },
      heldInput: null,
      navigated: [],
      pageListeners: {},
      onFrameTree: null,
      emit: (method, params, sessionId) => {
        view.debugger.emitMessage(method, params, sessionId);
      },
      announceMainWorld: (frameId, sessionId) => {
        const id = 500 + mainWorlds.size;
        mainWorlds.set(id, `${sessionId ?? "root"}:${frameId}`);
        view.debugger.emitMessage(
          "Runtime.executionContextCreated",
          { context: { id, auxData: { frameId, isDefault: true } } },
          sessionId,
        );
        return id;
      },
    };
    // Each document's isolated world, by its execution context.
    const worlds = new Map<number, string>();
    // Each document's world the guests' preloads ran in, likewise.
    const preloadWorlds = new Map<number, string>();
    // Frame callbacks, then layout and resize observers, then where each
    // intersection observer's targets show, then the tasks after the frame.
    const drawFrame = (page: PageInFrame): void => {
      const held = frames.heldInput;
      if (held !== null && frames.clock >= held.at) {
        frames.heldInput = null;
        frames.input(held.world, held.type, false);
      }
      for (const callback of frames.frameCallbacks.splice(0)) {
        callback(frames.clock);
      }
      page.afterCallbacks();
      const observers = [...frames.observers];
      const of = (kind: FakeObserver["kind"]): FakeObserver[] =>
        observers.filter((observer) => observer.kind === kind);
      for (const observer of of("resize")) observer.notice();
      page.afterResizeObservers();
      for (const observer of of("intersection")) observer.notice();
      if (!page.delivers) return;
      for (const observer of of("intersection")) observer.deliver();
    };
    const objects = new Map<string, unknown>();
    // A session's documents: its own and the in-process ones under it.
    const sessionDocuments = (rootId: string): string[] => [
      rootId,
      ...(rootId === "FRAME-1"
        ? frames.children
        : (frames.subframes[rootId] ?? [])
      )
        .filter((child) => !frames.outOfProcess.includes(child))
        .flatMap((child) => sessionDocuments(child)),
    ];
    // The document each read answered in, by the object it answered.
    const objectWorlds = new Map<string, string>();
    const owners: string[] = [];
    const ownerAt = (
      backendNodeId: number,
    ): { key: string; box: CssRect } | null => {
      const key = owners[backendNodeId - 1];
      const box = key === undefined ? undefined : frames.ownerBoxes[key];
      return key === undefined || box === undefined ? null : { key, box };
    };
    const ownerBoxModel = (owner: {
      key: string;
      box: CssRect;
    }): { content: number[]; border: number[] } => {
      const transform = frames.ownerTransforms[owner.key] ?? IDENTITY;
      const padding = frames.ownerPaddings[owner.key] ?? 0;
      return {
        content: transformedQuad(owner.box, transform),
        border: transformedQuad(
          {
            x: owner.box.x - padding,
            y: owner.box.y - padding,
            width: owner.box.width + 2 * padding,
            height: owner.box.height + 2 * padding,
          },
          transform,
        ),
      };
    };
    // The document whose preload a read in its preloads' world sees, if any.
    const preloadedDocument = (document: string | undefined): string | null =>
      document === undefined || frames.preloadMissing.includes(document)
        ? null
        : document;
    const sendCommand = view.debugger.sendCommand.bind(view.debugger);
    vi.spyOn(view.debugger, "sendCommand").mockImplementation(
      (method, params, sessionId) => {
        const sent = sendCommand(method, params, sessionId);
        const session = sessionId ?? "root";
        const copied = view.lifecycle.includes("capturePage");
        if (copied && !frames.steps.includes("copy")) frames.steps.push("copy");
        if (frames.afterCopy !== null && copied) {
          frames.afterCopy();
          frames.afterCopy = null;
        }
        const object = objects.get(String(params.objectId));
        const stalls = (read: FrameRead): boolean => {
          const { stall } = frames;
          if (stall?.read !== read || stall.afterCopy !== copied) return false;
          frames.stalled = true;
          return true;
        };
        switch (method) {
          case "Runtime.enable": {
            const rootId =
              sessionId === undefined
                ? "FRAME-1"
                : sessionId.slice("oopif:".length);
            for (const frameId of sessionDocuments(rootId)) {
              frames.announceMainWorld(frameId, sessionId);
              const document = `${session}:${frameId}`;
              if (frames.unpreloaded.includes(document)) continue;
              const id = 700 + preloadWorlds.size;
              preloadWorlds.set(id, document);
              frames.emit(
                "Runtime.executionContextCreated",
                {
                  context: {
                    id,
                    name: ELECTRON_ISOLATED_WORLD_NAME,
                    auxData: { frameId, isDefault: false, type: "isolated" },
                  },
                },
                sessionId,
              );
            }
            return sent;
          }
          case "DOMDebugger.getEventListeners": {
            // A window lists the listeners of its own world only.
            const objectId = String(params.objectId);
            const listeners = objectId.startsWith("isolated:")
              ? [
                  ...(frames.inputListeners
                    .get(objectId.slice("isolated:".length))
                    ?.keys() ?? []),
                ].map((type) => ({ type, useCapture: true }))
              : (frames.pageListeners[objectId.slice("window:".length)] ?? []);
            return Promise.resolve({
              listeners: listeners.map((listener) => ({
                ...listener,
                passive: true,
                once: false,
              })),
            });
          }
          case "Target.getTargets":
            return Promise.resolve({
              targetInfos: frames.outOfProcess.map((targetId) => ({
                targetId,
                type: "iframe",
                parentFrameId: frames.children.includes(targetId)
                  ? "FRAME-1"
                  : Object.keys(frames.subframes).find((id) =>
                      frames.subframes[id]?.includes(targetId),
                    ),
              })),
            });
          case "Target.attachToTarget":
            return Promise.resolve({
              sessionId: `oopif:${String(params.targetId)}`,
            });
          case "Page.createIsolatedWorld": {
            const contextId = 100 + worlds.size;
            worlds.set(contextId, `${session}:${String(params.frameId)}`);
            // Chromium reports every world it makes, not only main ones.
            frames.emit(
              "Runtime.executionContextCreated",
              {
                context: {
                  id: contextId,
                  name: params.worldName,
                  auxData: {
                    frameId: params.frameId,
                    isDefault: false,
                    type: "isolated",
                  },
                },
              },
              sessionId,
            );
            return Promise.resolve({ executionContextId: contextId });
          }
          case "Runtime.evaluate": {
            if (params.contextId === undefined) return sent;
            const expression = String(params.expression);
            const mainWorld = mainWorlds.get(Number(params.contextId));
            const isolated = worlds.get(Number(params.contextId));
            if (expression === "window") {
              return Promise.resolve({
                result: {
                  type: "object",
                  objectId:
                    mainWorld === undefined
                      ? `isolated:${String(isolated)}`
                      : `window:${mainWorld}`,
                },
              });
            }
            const probed = preloadWorlds.get(Number(params.contextId));
            // A read of the preload's watch, where the preload ran.
            if (
              probed !== undefined &&
              expression.includes(GUEST_FRAME_WATCH_GLOBAL) &&
              !expression.includes("addEventListener")
            ) {
              const value: unknown = new Function(
                "globalThis",
                `return ${expression};`,
              )(
                preloadedDocument(probed) === null
                  ? {}
                  : {
                      [GUEST_FRAME_WATCH_GLOBAL]: {
                        alive: () => !frames.preloadDropped.includes(probed),
                      },
                    },
              );
              return Promise.resolve({ result: { type: typeof value, value } });
            }
            if (expression.includes("addEventListener")) {
              const contextId = Number(params.contextId);
              const preloadWorld = preloadWorlds.get(contextId);
              const world = worlds.get(contextId) ?? preloadWorld ?? "";
              frames.steps.push(`input:${world}`);
              const answered = runDocumentRead(
                frames,
                world,
                expression,
                preloadedDocument(preloadWorld) !== null,
                objects,
              );
              objectWorlds.set(answered.result.objectId, world);
              return Promise.resolve(answered);
            }
            frames.steps.push(`fence:${session}`);
            if (stalls("fence")) return new Promise<never>(() => undefined);
            drawFrame(QUIET_PAGE);
            drawFrame(QUIET_PAGE);
            frames.onFence?.(drawFrame);
            return Promise.resolve(
              frames.fenceThrows
                ? { exceptionDetails: { text: "Uncaught" } }
                : { result: { type: "boolean", value: true } },
            );
          }
          case "Page.getLayoutMetrics":
            frames.steps.push("measure");
            if (stalls("measure")) return new Promise<never>(() => undefined);
            return Promise.resolve({
              visualViewport: {
                clientWidth: frames.viewportDeviceWidth,
                clientHeight: 180,
              },
              cssVisualViewport: { clientWidth: 160, clientHeight: 90 },
            });
          case "DOM.getFrameOwner": {
            if (frames.ownerFailure !== null) {
              return Promise.reject(new Error(frames.ownerFailure));
            }
            owners.push(`${session}:${String(params.frameId)}`);
            return Promise.resolve({ backendNodeId: owners.length });
          }
          case "DOM.getBoxModel": {
            if (isFakeNode(object) && object.ancestor !== null) {
              return Promise.resolve(ancestorBoxModel(object.ancestor));
            }
            const owner = ownerAt(Number(params.backendNodeId));
            if (owner === null) {
              return Promise.reject(new Error("Could not compute box model."));
            }
            return Promise.resolve({ model: ownerBoxModel(owner) });
          }
          case "DOM.resolveNode":
            // A node is wrapped in the world it is resolved in.
            return Promise.resolve({
              object: {
                objectId: `node:${String(params.backendNodeId)}:${String(params.executionContextId)}`,
              },
            });
          case "Runtime.getProperties": {
            if (!Array.isArray(object)) {
              return Promise.reject(new Error("Could not find object."));
            }
            return Promise.resolve({
              result: object.map((item: unknown, index) => {
                const name = String(index);
                if (typeof item === "string") {
                  return { name, value: { type: "string", value: item } };
                }
                const objectId = `${String(params.objectId)}:${name}`;
                objects.set(objectId, item);
                return { name, value: { type: "object", objectId } };
              }),
            });
          }
          case "DOM.describeNode":
            return Promise.resolve({
              node:
                isFakeNode(object) && object.closedSlotted
                  ? { assignedSlot: { backendNodeId: 900 } }
                  : {},
            });
          case "Runtime.releaseObjectGroup":
            return Promise.resolve({});
          case "Runtime.callFunctionOn": {
            const declaration = String(params.functionDeclaration);
            if (typeof object === "object" && object !== null) {
              // A read on what an earlier read answered by reference.
              frames.steps.push("watched");
              if (stalls("watch")) return new Promise<never>(() => undefined);
              const world = objectWorlds.get(String(params.objectId));
              if (world !== undefined && frames.navigated.includes(world)) {
                return Promise.reject(
                  new Error("Cannot find context with specified id"),
                );
              }
              const read: unknown = new Function(`return ${declaration};`)();
              if (typeof read !== "function") {
                return Promise.reject(new Error("Not a function."));
              }
              const args: unknown[] = Array.isArray(params.arguments)
                ? params.arguments.map((argument: unknown) =>
                    Reflect.get(Object(argument), "value"),
                  )
                : [];
              const value: unknown = Reflect.apply(read, object, args);
              if (!(value instanceof Promise)) {
                return Promise.resolve({ result: { value } });
              }
              // The page draws on, a frame every 16 ms, until it answers.
              return (async () => {
                let answer: { value: unknown } | null = null;
                void value.then((settled: unknown) => {
                  answer = { value: settled };
                });
                for (
                  let drawn = 0;
                  answer === null && drawn < 100;
                  drawn += 1
                ) {
                  frames.clock += 16;
                  drawFrame(QUIET_PAGE);
                  await Promise.resolve();
                }
                return { result: answer ?? { value: null } };
              })();
            }
            const [, backendNode, nodeWorld] = String(params.objectId).split(
              ":",
            );
            const backendNodeId = Number(backendNode);
            const key = owners[backendNodeId - 1];
            if (key === undefined) {
              return Promise.reject(new Error("Could not find node."));
            }
            if (params.returnByValue !== true) {
              if (declaration.includes("requestAnimationFrame")) {
                frames.steps.push("watch");
                if (stalls("watch")) return new Promise<never>(() => undefined);
              }
              const args: unknown[] = Array.isArray(params.arguments)
                ? params.arguments.map((argument: unknown) =>
                    Reflect.get(Object(argument), "value"),
                  )
                : [];
              return Promise.resolve(
                runOwnerRead(
                  frames,
                  key,
                  declaration,
                  args,
                  preloadedDocument(preloadWorlds.get(Number(nodeWorld))),
                  objects,
                ),
              );
            }
            const owner = ownerAt(backendNodeId);
            if (owner === null) {
              return Promise.reject(new Error("Could not find node."));
            }
            if (declaration.includes("IntersectionObserver")) {
              // The border box as drawn, bounded, which is the client rect.
              const map = frames.clientMaps[owner.key] ?? {
                x: 0,
                y: 0,
                scale: 1,
              };
              const drawn = bounds(ownerBoxModel(owner).border);
              const border = {
                x: (drawn.x - map.x) / map.scale,
                y: (drawn.y - map.y) / map.scale,
                width: drawn.width / map.scale,
                height: drawn.height / map.scale,
              };
              const shown = frames.shownByChromium[owner.key];
              const intersection = shown === undefined ? border : shown;
              const root = frames.documentBounds[owner.key] ?? {
                x: -1e6,
                y: -1e6,
                width: 2e6,
                height: 2e6,
              };
              const rect = ({ x, y, width, height }: CssRect): number[] => [
                x,
                y,
                width,
                height,
              ];
              return Promise.resolve({
                result: {
                  value: [
                    intersection !== null,
                    rect(intersection ?? { x: 0, y: 0, width: 0, height: 0 }),
                    rect(root),
                    rect(border),
                  ],
                },
              });
            }
            // Runs the desktop's own read against the owner's computed style,
            // in its own CSS px.
            const zoom = frames.ownerZooms[owner.key] ?? 1;
            const padding = frames.ownerPaddings[owner.key];
            const grow = 2 * (padding ?? 0);
            const style = {
              boxSizing: padding === undefined ? "content-box" : "border-box",
              getPropertyValue: (name: string): string => {
                if (name === "width") {
                  return `${String((owner.box.width + grow) / zoom)}px`;
                }
                if (name === "height") {
                  return `${String((owner.box.height + grow) / zoom)}px`;
                }
                throw new Error(`Unexpected computed style read: ${name}`);
              },
            };
            const read: unknown = new Function(
              "getComputedStyle",
              `return ${String(params.functionDeclaration)};`,
            )(() => style);
            if (typeof read !== "function") {
              return Promise.reject(new Error("Not a function."));
            }
            return Promise.resolve({
              result: {
                value: Reflect.apply(read, { currentCSSZoom: zoom }, []),
              },
            });
          }
          case "Page.getFrameTree": {
            frames.onFrameTree?.(sessionId);
            const rootId =
              sessionId === undefined
                ? "FRAME-1"
                : sessionId.slice("oopif:".length);
            // An in-process frame's children are in its session's tree, and
            // a session's tree leaves out the out-of-process frames under it.
            const childTree = (id: string, parentId: string): unknown => ({
              frame: { id, parentId, url: `https://example.com/${id}` },
              childFrames: frames.outOfProcess.includes(id)
                ? []
                : (frames.subframes[id] ?? [])
                    .filter((child) => !frames.outOfProcess.includes(child))
                    .map((child) => childTree(child, id)),
            });
            const children =
              sessionId === undefined
                ? frames.children
                : (frames.subframes[rootId] ?? []);
            return Promise.resolve({
              frameTree: {
                frame: { id: rootId, url: "https://example.com/" },
                childFrames: children.map((id) => childTree(id, rootId)),
              },
            });
          }
          default:
            return sent;
        }
      },
    );
    return frames;
  }

  async function readFrameTree(
    harness: Harness,
    capability: BrowserViewNativeTabCapability,
    target: BrowserViewElectronTabCdpDispatch["target"],
  ): Promise<void> {
    await expect(
      harness.manager.dispatchElectronTabCdp({
        ...screenshotDispatch(capability, { kind: "cdpGetFrameTree" }),
        target,
      }),
    ).resolves.toMatchObject({ ok: true });
  }

  function frameScreenshotDispatch(
    capability: BrowserViewNativeTabCapability,
    frameId: string,
    parentFrameId: string,
  ): BrowserViewElectronTabCdpDispatch {
    return {
      ...screenshotDispatch(capability, PNG_SCREENSHOT),
      target: { kind: "frame", frameId, parentFrameId },
    };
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

  /** Successful screenshot whose bytes are the cropped copy's. */
  const CROPPED_SCREENSHOT = {
    kind: "cdpCaptureScreenshot",
    ok: true,
    dataBase64: CROPPED_BYTES.toString("base64"),
  } as const;

  function sentMethods(view: FakeWebContents): string[] {
    return view.debugger.commands.map(({ method }) => method);
  }

  it("answers a CDP screenshot of an in-process frame with the copy cropped to the frame", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const frames = serveFrameTree(view);
    frames.ownerBoxes["root:FRAME-2"] = { x: 10, y: 20, width: 50, height: 30 };
    await readFrameTree(harness, capability, ROOT_TARGET);

    await expect(
      harness.manager.dispatchElectronTabCdp(
        frameScreenshotDispatch(capability, "FRAME-2", "FRAME-1"),
      ),
    ).resolves.toEqual(CROPPED_SCREENSHOT);
    // The viewport is drawn at twice its CSS size.
    expect(view.crops).toEqual([{ x: 20, y: 40, width: 100, height: 60 }]);
    expect(sentMethods(view)).not.toContain("Page.captureScreenshot");
  });

  it("answers a CDP screenshot of an out-of-process frame with the copy cropped to the part the viewport shows", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const frames = serveFrameTree(view);
    frames.outOfProcess = ["FRAME-2"];
    // Runs past the 160x90 viewport's right and bottom edges.
    frames.ownerBoxes["root:FRAME-2"] = {
      x: 100,
      y: 50,
      width: 80,
      height: 60,
    };
    await readFrameTree(harness, capability, ROOT_TARGET);

    await expect(
      harness.manager.dispatchElectronTabCdp(
        frameScreenshotDispatch(capability, "FRAME-2", "FRAME-1"),
      ),
    ).resolves.toEqual(CROPPED_SCREENSHOT);
    expect(view.crops).toEqual([{ x: 200, y: 100, width: 120, height: 80 }]);
    expect(sentMethods(view)).not.toContain("Page.captureScreenshot");
  });

  /**
   * FRAME-3, at `box` in out-of-process FRAME-2's own coordinates, with
   * FRAME-2's owner at (20, 10) and `size`, drawn at `zoom` and under
   * `transform`.
   */
  async function screenshotInsideOutOfProcessFrame(
    box: CssRect,
    owner: {
      size: { width: number; height: number };
      zoom: number;
      transform: readonly number[];
      padding: number | null;
    },
    setup: ((frames: FrameFixture) => void) | null,
  ): Promise<{ result: BrowserCdpResult; view: FakeWebContents }> {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const frames = serveFrameTree(view);
    frames.outOfProcess = ["FRAME-2"];
    frames.subframes["FRAME-2"] = ["FRAME-3"];
    frames.ownerBoxes["root:FRAME-2"] = { x: 20, y: 10, ...owner.size };
    frames.ownerZooms["root:FRAME-2"] = owner.zoom;
    if (owner.padding !== null) {
      frames.ownerPaddings["root:FRAME-2"] = owner.padding;
    }
    frames.ownerTransforms["root:FRAME-2"] = owner.transform;
    frames.ownerBoxes["oopif:FRAME-2:FRAME-3"] = box;
    setup?.(frames);
    await readFrameTree(harness, capability, ROOT_TARGET);
    await readFrameTree(harness, capability, {
      kind: "frame",
      frameId: "FRAME-2",
      parentFrameId: "FRAME-1",
    });
    const result = await harness.manager.dispatchElectronTabCdp(
      frameScreenshotDispatch(capability, "FRAME-3", "FRAME-2"),
    );
    return { result, view };
  }

  const PLAIN_OWNER = {
    size: { width: 100, height: 50 },
    zoom: 1,
    transform: IDENTITY,
    padding: null,
  };

  it("crops a CDP screenshot of a frame inside an out-of-process frame to the part both show", async () => {
    // Runs past FRAME-2's right and bottom edges.
    const { result, view } = await screenshotInsideOutOfProcessFrame(
      { x: 60, y: 30, width: 80, height: 40 },
      PLAIN_OWNER,
      null,
    );

    expect(result).toEqual(CROPPED_SCREENSHOT);
    // FRAME-3 shows at CSS (80, 40) to FRAME-2's edge at (120, 60).
    expect(view.crops).toEqual([{ x: 160, y: 80, width: 80, height: 40 }]);
  });

  it("crops a CDP screenshot of a frame inside a zoomed out-of-process frame to exactly where it shows", async () => {
    const { result, view } = await screenshotInsideOutOfProcessFrame(
      { x: 10, y: 5, width: 30, height: 20 },
      { ...PLAIN_OWNER, zoom: 2 },
      null,
    );

    expect(result).toEqual(CROPPED_SCREENSHOT);
    // FRAME-2 draws its own px at twice their size, so FRAME-3 shows at CSS
    // (40, 20) to FRAME-2's edge at (100, 60).
    expect(view.crops).toEqual([{ x: 80, y: 40, width: 120, height: 80 }]);
  });

  it("crops a CDP screenshot of a frame inside a padded border-box out-of-process frame", async () => {
    // Computed width and height size the border box, padding included.
    const { result, view } = await screenshotInsideOutOfProcessFrame(
      { x: 10, y: 5, width: 30, height: 20 },
      { ...PLAIN_OWNER, padding: 3.984375 },
      null,
    );

    expect(result).toEqual(CROPPED_SCREENSHOT);
    expect(view.crops).toEqual([{ x: 60, y: 30, width: 60, height: 40 }]);
  });

  const NOT_VISIBLE_FRAME = {
    kind: "cdpCaptureScreenshot",
    ok: false,
    error: {
      kind: "cdp_error",
      message: "The frame is not visible in the tab.",
      code: null,
    },
  } as const;

  const INEXACT_FRAME = {
    kind: "cdpCaptureScreenshot",
    ok: false,
    error: {
      kind: "cdp_error",
      message: "The frame cannot be measured exactly in the tab.",
      code: null,
    },
  } as const;

  it.each([
    {
      name: "scaled",
      transform: [2, 0, 0, 1.5, 0, 0],
      expected: CROPPED_SCREENSHOT,
      crops: [{ x: 80, y: 40, width: 200, height: 90 }],
    },
    // Still an upright rectangle, so its bounds are where it shows.
    {
      name: "turned a quarter",
      transform: [0, 1, -1, 0, 0, 0],
      expected: CROPPED_SCREENSHOT,
      crops: [{ x: 20, y: 40, width: 60, height: 100 }],
    },
    ...[
      {
        name: "rotated",
        transform: [
          Math.cos(Math.PI / 6),
          Math.sin(Math.PI / 6),
          -Math.sin(Math.PI / 6),
          Math.cos(Math.PI / 6),
          0,
          0,
        ],
      },
      { name: "skewed", transform: [1, 0, Math.tan(Math.PI / 18), 1, 0, 0] },
    ].map((turn) => ({ ...turn, expected: INEXACT_FRAME, crops: [] })),
  ])(
    "answers a CDP screenshot of a $name out-of-process frame only where a rectangle places it exactly",
    async ({ transform, expected, crops }) => {
      const harness = createHarness();
      const { capability, view } = await attach(harness);
      const frames = serveFrameTree(view);
      frames.outOfProcess = ["FRAME-2"];
      frames.ownerBoxes["root:FRAME-2"] = {
        x: 40,
        y: 20,
        width: 50,
        height: 30,
      };
      frames.ownerTransforms["root:FRAME-2"] = transform;
      await readFrameTree(harness, capability, ROOT_TARGET);

      await expect(
        harness.manager.dispatchElectronTabCdp(
          frameScreenshotDispatch(capability, "FRAME-2", "FRAME-1"),
        ),
      ).resolves.toEqual(expected);
      expect(view.crops).toEqual(crops);
      if (expected === INEXACT_FRAME) {
        expect(view.lifecycle).not.toContain("capturePage");
      }
    },
  );

  it.each([
    { ...PLAIN_OWNER, name: "scaled", transform: [2, 0, 0, 2, 0, 0] },
    // Drawn under a px wider than laid out, which a whole-px size hides.
    {
      ...PLAIN_OWNER,
      name: "scaled by under a px",
      size: { width: 100.5, height: 50.5 },
      transform: [1.004, 0, 0, 1.004, 0, 0],
    },
    {
      ...PLAIN_OWNER,
      name: "zoomed and scaled",
      zoom: 2,
      transform: [1.5, 0, 0, 1.5, 0, 0],
    },
    { ...PLAIN_OWNER, name: "mirrored", transform: [-1, 0, 0, 1, 100, 0] },
    {
      ...PLAIN_OWNER,
      name: "turned a quarter",
      transform: [0, 1, -1, 0, 50, 0],
    },
  ])(
    "refuses a CDP screenshot of a frame inside a $name out-of-process frame, and copies nothing",
    async (owner) => {
      const { result, view } = await screenshotInsideOutOfProcessFrame(
        { x: 10, y: 5, width: 30, height: 20 },
        owner,
        null,
      );

      expect(result).toEqual(INEXACT_FRAME);
      expect(view.lifecycle).not.toContain("capturePage");
    },
  );

  it("crops a CDP screenshot of a frame inside a scaled in-process frame to exactly where it shows", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const frames = serveFrameTree(view);
    frames.subframes["FRAME-2"] = ["FRAME-3"];
    const scale = [2, 0, 0, 2, 0, 0];
    frames.ownerBoxes["root:FRAME-2"] = { x: 10, y: 20, width: 50, height: 30 };
    frames.ownerTransforms["root:FRAME-2"] = scale;
    // Chromium reports FRAME-3's owner, at (5, 5) and 20x10 in FRAME-2, as
    // drawn under FRAME-2's scale, in the tab's own coordinates.
    frames.ownerBoxes["root:FRAME-3"] = { x: 20, y: 30, width: 20, height: 10 };
    frames.ownerTransforms["root:FRAME-3"] = scale;
    await readFrameTree(harness, capability, ROOT_TARGET);

    await expect(
      harness.manager.dispatchElectronTabCdp(
        frameScreenshotDispatch(capability, "FRAME-3", "FRAME-2"),
      ),
    ).resolves.toEqual(CROPPED_SCREENSHOT);
    // FRAME-3 shows at CSS (20, 30) to (60, 50).
    expect(view.crops).toEqual([{ x: 40, y: 60, width: 80, height: 40 }]);
  });

  it("refuses a CDP screenshot of an upright frame inside a rotated in-process frame, and copies nothing", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const frames = serveFrameTree(view);
    frames.subframes["FRAME-2"] = ["FRAME-3"];
    frames.ownerBoxes["root:FRAME-2"] = { x: 40, y: 20, width: 50, height: 30 };
    frames.ownerTransforms["root:FRAME-2"] = [0.8, 0.6, -0.6, 0.8, 0, 0];
    frames.ownerBoxes["root:FRAME-3"] = { x: 45, y: 30, width: 10, height: 5 };
    await readFrameTree(harness, capability, ROOT_TARGET);

    await expect(
      harness.manager.dispatchElectronTabCdp(
        frameScreenshotDispatch(capability, "FRAME-3", "FRAME-2"),
      ),
    ).resolves.toEqual(INEXACT_FRAME);
    expect(view.lifecycle).not.toContain("capturePage");
  });

  it.each([
    {
      name: "zoomed",
      transform: IDENTITY,
      // FRAME-3's owner at (5, 5) and 10x5 in FRAME-2 is drawn at (20, 30)
      // and 20x10, which Chromium reports in FRAME-2's zoomed px.
      reported: { x: 10, y: 15, width: 10, height: 5 },
      crop: { x: 40, y: 60, width: 40, height: 20 },
    },
    {
      name: "zoomed and scaled",
      transform: [1.5, 0, 0, 1.5, 0, 0],
      // Drawn at (25, 35) and 30x15, under the scale and the zoom.
      reported: { x: 12.5, y: 17.5, width: 15, height: 7.5 },
      crop: { x: 50, y: 70, width: 60, height: 30 },
    },
  ])(
    "crops a CDP screenshot of a frame inside a $name in-process frame to exactly where it shows",
    async ({ transform, reported, crop }) => {
      const harness = createHarness();
      const { capability, view } = await attach(harness);
      const frames = serveFrameTree(view);
      frames.subframes["FRAME-2"] = ["FRAME-3"];
      frames.ownerBoxes["root:FRAME-2"] = {
        x: 10,
        y: 20,
        width: 60,
        height: 40,
      };
      frames.ownerZooms["root:FRAME-2"] = 2;
      frames.ownerTransforms["root:FRAME-2"] = transform;
      frames.ownerBoxes["root:FRAME-3"] = reported;
      await readFrameTree(harness, capability, ROOT_TARGET);

      await expect(
        harness.manager.dispatchElectronTabCdp(
          frameScreenshotDispatch(capability, "FRAME-3", "FRAME-2"),
        ),
      ).resolves.toEqual(CROPPED_SCREENSHOT);
      expect(view.crops).toEqual([crop]);
    },
  );

  it.each([
    {
      name: "scrolled out of view",
      box: { x: 0, y: 200, width: 50, height: 30 },
    },
    // Chromium answers "Could not compute box model." for a `display: none` owner.
    { name: "whose owner has no box", box: null },
  ])(
    "refuses a CDP screenshot of a frame $name, and copies nothing",
    async ({ box }) => {
      const harness = createHarness();
      const { capability, view } = await attach(harness);
      const frames = serveFrameTree(view);
      if (box !== null) frames.ownerBoxes["root:FRAME-2"] = box;
      await readFrameTree(harness, capability, ROOT_TARGET);

      await expect(
        harness.manager.dispatchElectronTabCdp(
          frameScreenshotDispatch(capability, "FRAME-2", "FRAME-1"),
        ),
      ).resolves.toEqual(NOT_VISIBLE_FRAME);
      expect(view.lifecycle).not.toContain("capturePage");
    },
  );

  it("fails a CDP screenshot whose frame could not be read, and copies nothing", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const frames = serveFrameTree(view);
    frames.ownerFailure = "Frame with the given id was not found.";
    await readFrameTree(harness, capability, ROOT_TARGET);

    await expect(
      harness.manager.dispatchElectronTabCdp(
        frameScreenshotDispatch(capability, "FRAME-2", "FRAME-1"),
      ),
    ).resolves.toEqual({
      kind: "cdpCaptureScreenshot",
      ok: false,
      error: {
        kind: "cdp_error",
        message: "Frame with the given id was not found.",
        code: null,
      },
    });
    expect(view.lifecycle).not.toContain("capturePage");
  });

  it("crops a CDP screenshot of a frame to where it shows once the guest has drawn past the command", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const frames = serveFrameTree(view);
    frames.ownerBoxes["root:FRAME-2"] = { x: 10, y: 20, width: 50, height: 30 };
    await readFrameTree(harness, capability, ROOT_TARGET);
    view.deferFrameFences = true;

    const dispatch = harness.manager.dispatchElectronTabCdp(
      frameScreenshotDispatch(capability, "FRAME-2", "FRAME-1"),
    );
    await vi.waitFor(() => expect(view.lifecycle).toContain("frameFence"));
    // The frames the fence waits on move the frame down.
    frames.ownerBoxes["root:FRAME-2"] = { x: 10, y: 40, width: 50, height: 30 };
    view.resolveNextFrameFence();

    await expect(dispatch).resolves.toEqual(CROPPED_SCREENSHOT);
    expect(view.crops).toEqual([{ x: 20, y: 80, width: 100, height: 60 }]);
  });

  it("crops a CDP screenshot of a frame at fractional device pixels to the nearest pixel edges", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const frames = serveFrameTree(view);
    frames.ownerBoxes["root:FRAME-2"] = {
      x: 10.3,
      y: 20.2,
      width: 50,
      height: 30,
    };
    await readFrameTree(harness, capability, ROOT_TARGET);

    await expect(
      harness.manager.dispatchElectronTabCdp(
        frameScreenshotDispatch(capability, "FRAME-2", "FRAME-1"),
      ),
    ).resolves.toEqual(CROPPED_SCREENSHOT);
    // Edges at device px 20.6, 40.4, 120.6 and 100.4: rounding outward would
    // take a column and a row of the frame's border.
    expect(view.crops).toEqual([{ x: 21, y: 40, width: 100, height: 60 }]);
  });

  /** In-process FRAME-2's screenshot, its owner at `box`, after `setup`. */
  async function screenshotCutFrame(
    box: CssRect,
    setup: (frames: FrameFixture, view: FakeWebContents) => void,
  ): Promise<{ result: BrowserCdpResult; view: FakeWebContents }> {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const frames = serveFrameTree(view);
    frames.ownerBoxes["root:FRAME-2"] = box;
    setup(frames, view);
    await readFrameTree(harness, capability, ROOT_TARGET);
    const result = await harness.manager.dispatchElectronTabCdp(
      frameScreenshotDispatch(capability, "FRAME-2", "FRAME-1"),
    );
    return { result, view };
  }

  const WIDE_FRAME = { x: 10, y: 20, width: 100, height: 30 };

  /** WIDE_FRAME as the 60 px wide HIDING_BOX leaves it. */
  const HIDDEN_PAST_60 = { x: 10, y: 20, width: 50, height: 30 };

  /** A crop of the tab's copy, drawn at twice its CSS px, back in CSS px. */
  function inCssPx(crop: CssRect): CssRect {
    return {
      x: crop.x / 2,
      y: crop.y / 2,
      width: crop.width / 2,
      height: crop.height / 2,
    };
  }

  const HIDING_BOX = {
    ...ANCESTOR,
    style: { overflowX: "hidden", overflowY: "hidden" },
    content: { x: 0, y: 0, width: 60, height: 90 },
  };

  it.each([
    {
      name: "an overflow: hidden box cuts",
      ancestors: [HIDING_BOX],
      // CSS x 10 to 60, y 20 to 50.
      crop: { x: 20, y: 40, width: 100, height: 60 },
    },
    {
      name: "an overflow-x: hidden box cuts across only",
      ancestors: [
        {
          ...ANCESTOR,
          style: { overflowX: "hidden", overflowY: "auto" },
          content: { x: 0, y: 30, width: 60, height: 10 },
        },
      ],
      crop: { x: 20, y: 60, width: 100, height: 20 },
    },
    {
      name: "an overflow: clip box cuts down only",
      ancestors: [
        {
          ...ANCESTOR,
          style: { overflowX: "visible", overflowY: "clip" },
          content: { x: 0, y: 30, width: 60, height: 10 },
        },
      ],
      crop: { x: 20, y: 60, width: 200, height: 20 },
    },
    {
      name: "a contain: paint box cuts",
      ancestors: [
        {
          ...ANCESTOR,
          style: { contain: "paint" },
          content: { x: 0, y: 0, width: 60, height: 90 },
        },
      ],
      crop: { x: 20, y: 40, width: 100, height: 60 },
    },
    {
      name: "a scrolled overflow: scroll box cuts to its padding box less its scrollbars",
      ancestors: [
        {
          ...ANCESTOR,
          style: { overflowX: "scroll", overflowY: "scroll" },
          // Scrollport x 0 to 95, y 25 to 45; scrollbars past both.
          content: { x: 5, y: 30, width: 85, height: 10 },
          padding: 5,
          scrollbar: 15,
        },
      ],
      crop: { x: 20, y: 50, width: 170, height: 40 },
    },
    {
      name: "a scaled overflow: scroll box cuts in drawn px",
      ancestors: [
        {
          ...ANCESTOR,
          style: { overflowX: "scroll", overflowY: "scroll" },
          // Padding 5 drawn 10: scrollport x 0 to 70, y 20 to 50.
          content: { x: 10, y: 30, width: 50, height: 10 },
          padding: 5,
          scrollbar: 15,
          scale: 2,
        },
      ],
      crop: { x: 20, y: 40, width: 120, height: 60 },
    },
    {
      name: "an inset() clip-path cuts",
      ancestors: [
        {
          ...ANCESTOR,
          // Inset 10 px down and 25% of 100 across: x 25 to 75, y 10 to 70.
          style: { clipPath: "inset(10px 25%)" },
          content: { x: 0, y: 0, width: 100, height: 80 },
        },
      ],
      crop: { x: 50, y: 40, width: 100, height: 60 },
    },
    {
      name: "a scaled box's inset() clip-path cuts in drawn px",
      ancestors: [
        {
          ...ANCESTOR,
          // 15 and 30 own px are 30 and 60 drawn: x 30 to 140.
          style: { clipPath: "inset(0px 30px 0px 15px)" },
          content: { x: 0, y: 0, width: 200, height: 90 },
          scale: 2,
        },
      ],
      crop: { x: 60, y: 40, width: 160, height: 60 },
    },
    {
      name: "a box around the shadow root it is in cuts",
      ancestors: [{ ...ANCESTOR, hostsShadowOfChild: true }, HIDING_BOX],
      crop: { x: 20, y: 40, width: 100, height: 60 },
    },
  ])(
    "crops a CDP screenshot of a frame $name it to the part that shows",
    async ({ ancestors, crop }) => {
      const { result, view } = await screenshotCutFrame(
        WIDE_FRAME,
        (frames) => {
          frames.ownerAncestors["root:FRAME-2"] = ancestors;
          frames.shownByChromium["root:FRAME-2"] = inCssPx(crop);
        },
      );

      expect(result).toEqual(CROPPED_SCREENSHOT);
      expect(view.crops).toEqual([crop]);
    },
  );

  it.each<{
    name: string;
    owner: Record<string, string>;
    ancestors: FakeAncestor[];
    body: FakeAncestor;
  }>([
    {
      name: "an absolutely positioned frame the box does not contain",
      owner: { position: "absolute" },
      ancestors: [HIDING_BOX],
      body: ANCESTOR,
    },
    {
      name: "a fixed frame",
      owner: { position: "fixed" },
      ancestors: [
        { ...HIDING_BOX, style: { ...HIDING_BOX.style, position: "relative" } },
      ],
      body: ANCESTOR,
    },
    {
      name: "a fixed frame in a modal dialog, which the box lays out",
      owner: { position: "fixed" },
      ancestors: [
        { ...ANCESTOR, topLayer: true },
        {
          ...HIDING_BOX,
          style: { ...HIDING_BOX.style, transform: "matrix(1, 0, 0, 1, 0, 0)" },
        },
      ],
      body: ANCESTOR,
    },
    {
      name: "a frame in a body whose overflow is the viewport's",
      owner: {},
      ancestors: [],
      body: { ...HIDING_BOX, localName: "body" },
    },
    {
      name: "a frame in an inline box, which overflow does not apply to",
      owner: {},
      ancestors: [
        { ...HIDING_BOX, style: { ...HIDING_BOX.style, display: "inline" } },
      ],
      body: ANCESTOR,
    },
    {
      name: "a frame in an inline box, which paint containment does not apply to",
      owner: {},
      ancestors: [
        {
          ...HIDING_BOX,
          style: { contain: "paint", display: "inline" },
        },
      ],
      body: ANCESTOR,
    },
  ])(
    "leaves a CDP screenshot of $name uncut by the box that would cut it",
    async ({ owner, ancestors, body }) => {
      const { result, view } = await screenshotCutFrame(
        WIDE_FRAME,
        (frames) => {
          frames.ownerStyles["root:FRAME-2"] = owner;
          frames.ownerAncestors["root:FRAME-2"] = ancestors;
          frames.bodies["root:FRAME-2"] = body;
        },
      );

      expect(result).toEqual(CROPPED_SCREENSHOT);
      expect(view.crops).toEqual([{ x: 20, y: 40, width: 200, height: 60 }]);
    },
  );

  it("crops a CDP screenshot of an absolutely positioned frame to the positioned box that contains it", async () => {
    const { result, view } = await screenshotCutFrame(WIDE_FRAME, (frames) => {
      frames.ownerStyles["root:FRAME-2"] = { position: "absolute" };
      frames.ownerAncestors["root:FRAME-2"] = [
        ANCESTOR,
        { ...HIDING_BOX, style: { ...HIDING_BOX.style, position: "relative" } },
      ];
      frames.shownByChromium["root:FRAME-2"] = HIDDEN_PAST_60;
    });

    expect(result).toEqual(CROPPED_SCREENSHOT);
    expect(view.crops).toEqual([{ x: 20, y: 40, width: 100, height: 60 }]);
  });

  it.each<{
    name: string;
    root: Record<string, string>;
    body: Record<string, string>;
  }>([
    {
      name: "the body is a size container",
      root: {},
      body: { containerType: "inline-size" },
    },
    {
      name: "the body applies layout containment",
      root: {},
      body: { contain: "layout" },
    },
    {
      name: "the root applies layout containment",
      root: { contain: "layout" },
      body: {},
    },
  ])(
    "crops a CDP screenshot of a frame to its body's overflow where $name",
    async ({ root, body }) => {
      const { result, view } = await screenshotCutFrame(
        WIDE_FRAME,
        (frames) => {
          frames.rootStyles["root:FRAME-2"] = root;
          frames.bodies["root:FRAME-2"] = {
            ...HIDING_BOX,
            localName: "body",
            style: { ...HIDING_BOX.style, ...body },
          };
          frames.shownByChromium["root:FRAME-2"] = HIDDEN_PAST_60;
        },
      );

      expect(result).toEqual(CROPPED_SCREENSHOT);
      expect(view.crops).toEqual([{ x: 20, y: 40, width: 100, height: 60 }]);
    },
  );

  it("refuses a CDP screenshot of a frame Chromium shows less of than the walk reads, and copies nothing", async () => {
    // As a fieldset's legend or a details element's content slot cut it.
    const { result, view } = await screenshotCutFrame(WIDE_FRAME, (frames) => {
      frames.shownByChromium["root:FRAME-2"] = HIDDEN_PAST_60;
    });

    expect(result).toEqual(INEXACT_FRAME);
    expect(view.lifecycle).not.toContain("capturePage");
  });

  it.each<{
    name: string;
    owner: Record<string, string>;
    ancestors: FakeAncestor[];
  }>([
    {
      name: "in a box with a circle() clip-path",
      owner: {},
      ancestors: [{ ...ANCESTOR, style: { clipPath: "circle(50%)" } }],
    },
    {
      name: "in a box with a rounded inset() clip-path",
      owner: {},
      ancestors: [{ ...ANCESTOR, style: { clipPath: "inset(5px round 4px)" } }],
    },
    {
      name: "in a box with a mask",
      owner: {},
      ancestors: [
        { ...ANCESTOR, style: { maskImage: "linear-gradient(red, blue)" } },
      ],
    },
    {
      name: "in a box with rounded overflow: hidden",
      owner: {},
      ancestors: [
        {
          ...ANCESTOR,
          style: {
            overflowX: "hidden",
            overflowY: "hidden",
            borderTopLeftRadius: "4px",
          },
        },
      ],
    },
    {
      name: "in a box with an overflow-clip-margin",
      owner: {},
      ancestors: [
        {
          ...ANCESTOR,
          style: {
            overflowX: "clip",
            overflowY: "clip",
            overflowClipMargin: "4px",
          },
        },
      ],
    },
    {
      name: "in a box with a clip-path, that an absolutely positioned frame may escape",
      owner: { position: "absolute" },
      ancestors: [{ ...ANCESTOR, style: { clipPath: "inset(5px)" } }],
    },
    {
      name: "in a box that may contain an absolutely positioned frame, under overflow: hidden",
      owner: { position: "absolute" },
      ancestors: [
        {
          ...ANCESTOR,
          style: {
            containerType: "size",
            overflowX: "hidden",
            overflowY: "hidden",
          },
        },
      ],
    },
    {
      name: "that is rounded",
      owner: { borderBottomRightRadius: "8px" },
      ancestors: [],
    },
    {
      name: "clipped by legacy clip",
      owner: { position: "absolute", clip: "rect(0px, 4px, 4px, 0px)" },
      ancestors: [],
    },
    {
      name: "a closed shadow tree's slot holds",
      owner: {},
      ancestors: [{ ...ANCESTOR, closedSlotsChild: true }],
    },
    {
      name: "whose back face may be hidden",
      owner: { backfaceVisibility: "hidden" },
      ancestors: [],
    },
    {
      name: "in a box whose back face may be hidden",
      owner: {},
      ancestors: [{ ...ANCESTOR, style: { backfaceVisibility: "hidden" } }],
    },
    {
      name: "in a box with a reserved scrollbar gutter",
      owner: {},
      ancestors: [
        {
          ...HIDING_BOX,
          style: { ...HIDING_BOX.style, scrollbarGutter: "stable" },
        },
      ],
    },
    {
      name: "in a details element whose content slot cuts",
      owner: {},
      ancestors: [
        {
          ...ANCESTOR,
          localName: "details",
          detailsContent: { overflowY: "hidden" },
        },
      ],
    },
  ])(
    "refuses a CDP screenshot of a frame $name, and copies nothing",
    async ({ owner, ancestors }) => {
      const { result, view } = await screenshotCutFrame(
        WIDE_FRAME,
        (frames) => {
          frames.ownerStyles["root:FRAME-2"] = owner;
          frames.ownerAncestors["root:FRAME-2"] = ancestors;
        },
      );

      expect(result).toEqual(INEXACT_FRAME);
      expect(view.lifecycle).not.toContain("capturePage");
    },
  );

  it.each([
    {
      name: "its document does not show",
      setup: (frames: FrameFixture) => {
        frames.hiddenOwners = ["root:FRAME-2"];
      },
    },
    {
      name: "a box cuts away whole",
      setup: (frames: FrameFixture) => {
        frames.ownerAncestors["root:FRAME-2"] = [
          { ...HIDING_BOX, content: { x: 120, y: 0, width: 30, height: 90 } },
        ];
        frames.shownByChromium["root:FRAME-2"] = null;
      },
    },
  ])(
    "refuses a CDP screenshot of a frame $name, and copies nothing",
    async ({ setup }) => {
      const { result, view } = await screenshotCutFrame(WIDE_FRAME, setup);

      expect(result).toEqual(NOT_VISIBLE_FRAME);
      expect(view.lifecycle).not.toContain("capturePage");
    },
  );

  it("cuts a CDP screenshot of a frame by boxes in both frames above it", async () => {
    const { result, view } = await screenshotInsideOutOfProcessFrame(
      { x: 0, y: 0, width: 100, height: 50 },
      {
        ...PLAIN_OWNER,
        size: { width: 100, height: 50 },
      },
      (frames) => {
        // FRAME-2 shows at CSS x 20 to 70.
        frames.ownerAncestors["root:FRAME-2"] = [
          { ...HIDING_BOX, content: { x: 0, y: 0, width: 70, height: 90 } },
        ];
        // FRAME-3 shows in FRAME-2 at y 0 to 20: CSS y 10 to 30.
        frames.ownerAncestors["oopif:FRAME-2:FRAME-3"] = [
          { ...HIDING_BOX, content: { x: 0, y: 0, width: 100, height: 20 } },
        ];
        frames.shownByChromium["root:FRAME-2"] = {
          x: 20,
          y: 10,
          width: 50,
          height: 50,
        };
        frames.shownByChromium["oopif:FRAME-2:FRAME-3"] = {
          x: 0,
          y: 0,
          width: 100,
          height: 20,
        };
      },
    );

    expect(result).toEqual(CROPPED_SCREENSHOT);
    expect(view.crops).toEqual([{ x: 40, y: 20, width: 100, height: 40 }]);
  });

  it("crops a CDP screenshot of a frame to its document's scrollport, less its scrollbars", async () => {
    const { result, view } = await screenshotInsideOutOfProcessFrame(
      { x: 40, y: 0, width: 60, height: 20 },
      PLAIN_OWNER,
      (frames) => {
        frames.documentBounds["oopif:FRAME-2:FRAME-3"] = {
          x: 0,
          y: 0,
          width: 85,
          height: 35,
        };
        frames.shownByChromium["oopif:FRAME-2:FRAME-3"] = {
          x: 40,
          y: 0,
          width: 45,
          height: 20,
        };
      },
    );

    expect(result).toEqual(CROPPED_SCREENSHOT);
    // FRAME-3 shows in FRAME-2 from x 40 to its scrollbar at 85: CSS x 60
    // to 105.
    expect(view.crops).toEqual([{ x: 120, y: 20, width: 90, height: 40 }]);
  });

  it.each([
    {
      name: "moved",
      change: (frames: FrameFixture) => {
        frames.ownerBoxes["root:FRAME-2"] = { ...WIDE_FRAME, y: 21 };
      },
    },
    {
      name: "was cut",
      change: (frames: FrameFixture) => {
        frames.ownerAncestors["root:FRAME-2"] = [HIDING_BOX];
        frames.shownByChromium["root:FRAME-2"] = HIDDEN_PAST_60;
      },
    },
    {
      name: "was zoomed",
      change: (frames: FrameFixture) => {
        frames.viewportDeviceWidth = 352;
      },
    },
  ])(
    "refuses a CDP screenshot of a frame that $name while it was copied",
    async ({ change }) => {
      const { result, view } = await screenshotCutFrame(
        WIDE_FRAME,
        (frames) => {
          frames.afterCopy = () => change(frames);
        },
      );

      expect(result).toEqual({
        kind: "cdpCaptureScreenshot",
        ok: false,
        error: {
          kind: "cdp_error",
          message: "The frame moved while the tab was captured.",
          code: null,
        },
      });
      expect(view.crops).toEqual([]);
    },
  );

  const MOVED = {
    kind: "cdpCaptureScreenshot",
    ok: false,
    error: {
      kind: "cdp_error",
      message: "The frame moved while the tab was captured.",
      code: null,
    },
  } as const;

  /** A box that holds WIDE_FRAME and cuts nothing of it. */
  const WIDE_HIDING_BOX = {
    ...HIDING_BOX,
    content: { x: 0, y: 0, width: 160, height: 90 },
  };

  /** Moves WIDE_FRAME down a px; answers how to put it back. */
  function moveWideFrame(frames: FrameFixture): () => void {
    frames.ownerBoxes["root:FRAME-2"] = { ...WIDE_FRAME, y: 21 };
    return () => {
      frames.ownerBoxes["root:FRAME-2"] = WIDE_FRAME;
    };
  }

  it.each([
    {
      name: "moved",
      setup: () => moveWideFrame,
    },
    {
      name: "was cut",
      setup: (frames: FrameFixture) => {
        const box = { ...WIDE_HIDING_BOX };
        frames.ownerAncestors["root:FRAME-2"] = [box];
        return (): (() => void) => {
          box.content = HIDING_BOX.content;
          return () => {
            box.content = WIDE_HIDING_BOX.content;
          };
        };
      },
    },
  ])(
    "refuses a CDP screenshot of a frame that $name and came back between the measures",
    async ({ setup }) => {
      const { result, view } = await screenshotCutFrame(
        WIDE_FRAME,
        (frames) => {
          const change = setup(frames);
          // Drawn one frame out of place, after the first fence.
          frames.onFence = (drawFrame) => {
            frames.onFence = null;
            const restore = change(frames);
            drawFrame(QUIET_PAGE);
            restore();
          };
        },
      );

      expect(result).toEqual(MOVED);
      expect(view.crops).toEqual([]);
    },
  );

  it.each([
    {
      name: "the frame callbacks after the watch's",
      page: (move: () => void): PageInFrame => ({
        ...QUIET_PAGE,
        afterCallbacks: move,
      }),
    },
    {
      name: "a resize observer made after the watch's",
      page: (move: () => void): PageInFrame => ({
        ...QUIET_PAGE,
        afterResizeObservers: move,
      }),
    },
  ])(
    "refuses a CDP screenshot of a frame its document moves in $name, and puts back before its next frame",
    async ({ page }) => {
      const { result, view } = await screenshotCutFrame(
        WIDE_FRAME,
        (frames) => {
          frames.onFence = (drawFrame) => {
            frames.onFence = null;
            let restore = (): void => undefined;
            drawFrame(
              page(() => {
                restore = moveWideFrame(frames);
              }),
            );
            restore();
          };
        },
      );

      expect(result).toEqual(MOVED);
      expect(view.crops).toEqual([]);
    },
  );

  it("refuses a CDP screenshot of a frame its document moves in the last frame before the watch ends, before that frame's intersection entries are delivered", async () => {
    const { result, view } = await screenshotCutFrame(WIDE_FRAME, (frames) => {
      frames.onFence = (drawFrame) => {
        if (!frames.steps.includes("copy")) return;
        frames.onFence = null;
        let restore = (): void => undefined;
        drawFrame({
          ...QUIET_PAGE,
          afterResizeObservers: () => {
            restore = moveWideFrame(frames);
          },
          delivers: false,
        });
        restore();
      };
    });

    expect(result).toEqual(MOVED);
    expect(view.crops).toEqual([]);
  });

  // A scroll anywhere in the document may move the frame: anchor positioning
  // places it by a scroller outside its own chain.
  it.each(
    (["document", "holder", "elsewhere"] as const).flatMap((target) =>
      (["scroll", "scrollend"] as const).flatMap((type) =>
        [true, false].map((preloaded) => ({ target, type, preloaded })),
      ),
    ),
  )(
    "refuses a CDP screenshot of a frame whose document gets a $type event on the $target while it is copied (the preload counts it: $preloaded)",
    async ({ target, type, preloaded }) => {
      const { result } = await screenshotCutFrame(WIDE_FRAME, (frames) => {
        frames.ownerAncestors["root:FRAME-2"] = [ANCESTOR];
        if (!preloaded) frames.unpreloaded = ["root:FRAME-1"];
        frames.onFence = () => {
          frames.onFence = null;
          frames.scroll("root:FRAME-2", target, type, false);
        };
      });

      expect(result).toEqual(MOVED);
    },
  );

  it.each([
    { target: "document", type: "scroll", result: MOVED },
    { target: "holder", type: "scroll", result: MOVED },
    { target: "document", type: "scrollend", result: MOVED },
    { target: "elsewhere", type: "scroll", result: MOVED },
  ] as const)(
    "answers a CDP screenshot of a frame whose page stops a $type event on the $target before the desktop's listener while it is copied",
    async ({ target, type, result }) => {
      const { result: answered } = await screenshotCutFrame(
        WIDE_FRAME,
        (frames) => {
          frames.ownerAncestors["root:FRAME-2"] = [ANCESTOR];
          frames.onFence = () => {
            frames.onFence = null;
            frames.scroll("root:FRAME-2", target, type, true);
          };
        },
      );

      expect(answered).toEqual(result);
    },
  );

  it("refuses a CDP screenshot of a frame whose document is reopened while it is copied", async () => {
    const { result } = await screenshotCutFrame(WIDE_FRAME, (frames) => {
      frames.onFence = () => {
        frames.onFence = null;
        frames.preloadDropped = ["root:FRAME-1"];
      };
    });

    expect(result).toEqual(MOVED);
  });

  it.each([
    {
      name: "runs in its document when it is copied",
      setup: (frames: FrameFixture) => {
        frames.viewTransitions = ["root:FRAME-2"];
      },
    },
    {
      name: "starts and ends in its document while it is copied",
      setup: (frames: FrameFixture) => {
        frames.onFence = (drawFrame) => {
          frames.onFence = null;
          frames.viewTransitions = ["root:FRAME-2"];
          drawFrame(QUIET_PAGE);
          frames.viewTransitions = [];
        };
      },
    },
    {
      name: "scoped to an element holding it runs while it is copied",
      setup: (frames: FrameFixture) => {
        frames.ownerAncestors["root:FRAME-2"] = [ANCESTOR];
        frames.onFence = (drawFrame) => {
          frames.onFence = null;
          frames.viewTransitions = ["root:FRAME-2>div"];
          drawFrame(QUIET_PAGE);
          frames.viewTransitions = [];
        };
      },
    },
  ])(
    "refuses a CDP screenshot of a frame when a view transition $name",
    async ({ setup }) => {
      const { result, view } = await screenshotCutFrame(WIDE_FRAME, setup);

      expect(result).toEqual(MOVED);
      expect(view.crops).toEqual([]);
    },
  );

  const TRANSFORM_KEYFRAMES = [
    {
      offset: 0,
      computedOffset: 0,
      easing: "linear",
      composite: "auto",
      transform: "none",
    },
    {
      offset: 1,
      computedOffset: 1,
      easing: "linear",
      composite: "auto",
      transform: "translateX(10px)",
    },
  ];

  const OPACITY_KEYFRAMES = [
    {
      offset: 0,
      computedOffset: 0,
      easing: "linear",
      composite: "auto",
      opacity: "1",
    },
    {
      offset: 1,
      computedOffset: 1,
      easing: "linear",
      composite: "auto",
      opacity: "0.5",
    },
  ];

  it.each([
    {
      name: "its owner runs a transform animation",
      setup: (frames: FrameFixture) => {
        frames.ownerAnimations["root:FRAME-2"] = [
          fakeAnimation("running", false, TRANSFORM_KEYFRAMES),
        ];
      },
    },
    {
      name: "an element it is in has a transition of its position about to start",
      setup: (frames: FrameFixture) => {
        frames.ownerAncestors["root:FRAME-2"] = [
          {
            ...ANCESTOR,
            animations: [
              fakeAnimation("running", true, [
                {
                  offset: 0,
                  computedOffset: 0,
                  easing: "ease",
                  composite: "replace",
                  top: "0px",
                },
                {
                  offset: 1,
                  computedOffset: 1,
                  easing: "ease",
                  composite: "replace",
                  top: "10px",
                },
              ]),
            ],
          },
        ];
      },
    },
    {
      name: "its owner's transform animation is about to pause",
      setup: (frames: FrameFixture) => {
        frames.ownerAnimations["root:FRAME-2"] = [
          fakeAnimation("paused", true, TRANSFORM_KEYFRAMES),
        ];
      },
    },
    {
      name: "an element it is in starts a transform animation while it is copied",
      setup: (frames: FrameFixture) => {
        const ancestor = { ...ANCESTOR };
        frames.ownerAncestors["root:FRAME-2"] = [ancestor];
        frames.onFence = () => {
          frames.onFence = null;
          ancestor.animations = [
            fakeAnimation("running", false, TRANSFORM_KEYFRAMES),
          ];
        };
      },
    },
  ])("refuses a CDP screenshot of a frame when $name", async ({ setup }) => {
    const { result, view } = await screenshotCutFrame(WIDE_FRAME, setup);

    expect(result).toEqual(MOVED);
    expect(view.crops).toEqual([]);
  });

  it.each([
    {
      name: "an element it is in runs an opacity animation",
      setup: (frames: FrameFixture) => {
        frames.ownerAncestors["root:FRAME-2"] = [
          {
            ...ANCESTOR,
            animations: [fakeAnimation("running", false, OPACITY_KEYFRAMES)],
          },
        ];
      },
    },
    {
      name: "its owner's transform animation is paused",
      setup: (frames: FrameFixture) => {
        frames.ownerAnimations["root:FRAME-2"] = [
          fakeAnimation("paused", false, TRANSFORM_KEYFRAMES),
        ];
      },
    },
  ])("crops a CDP screenshot of a frame when $name", async ({ setup }) => {
    const { result, view } = await screenshotCutFrame(WIDE_FRAME, setup);

    expect(result).toEqual(CROPPED_SCREENSHOT);
    expect(view.crops).toEqual([{ x: 20, y: 40, width: 200, height: 60 }]);
  });

  it.each([
    { type: "mouseWheel" },
    { type: "gestureScrollUpdate" },
    { type: "gesturePinchUpdate" },
    { type: "gestureFlingStart" },
    { type: "touchMove" },
    { type: "rawKeyDown" },
    { type: "mouseDown" },
    { type: "mouseMove", modifiers: ["leftbuttondown"] },
  ])(
    "refuses a CDP screenshot of a frame when the tab gets a $type that can scroll it while it is copied",
    async (input) => {
      const { result, view } = await screenshotCutFrame(
        WIDE_FRAME,
        (frames, guest) => {
          frames.onFence = () => {
            frames.onFence = null;
            guest.emit("input-event", {}, input);
          };
        },
      );

      expect(result).toEqual(MOVED);
      expect(view.crops).toEqual([]);
    },
  );

  it.each([
    { type: "mouseMove", modifiers: [] },
    { type: "keyUp" },
    { type: "char" },
  ])(
    "crops a CDP screenshot of a frame when the tab gets a $type while it is copied",
    async (input) => {
      const { result } = await screenshotCutFrame(
        WIDE_FRAME,
        (frames, guest) => {
          frames.onFence = () => {
            frames.onFence = null;
            guest.emit("input-event", {}, input);
          };
        },
      );

      expect(result).toEqual(CROPPED_SCREENSHOT);
    },
  );

  it("watches a frame's documents draw from before its first measure until they draw past the copy", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const frames = serveFrameTree(view);
    frames.ownerBoxes["root:FRAME-2"] = WIDE_FRAME;
    await readFrameTree(harness, capability, ROOT_TARGET);

    await expect(
      harness.manager.dispatchElectronTabCdp(
        frameScreenshotDispatch(capability, "FRAME-2", "FRAME-1"),
      ),
    ).resolves.toEqual(CROPPED_SCREENSHOT);
    expect(frames.steps).toEqual([
      "watch",
      "measure",
      "fence:root",
      "copy",
      "fence:root",
      "watched",
      "measure",
    ]);
  });

  it("has each renderer a frame is measured in draw once, however many of its documents it holds", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const frames = serveFrameTree(view);
    // FRAME-4 in FRAME-3 in out-of-process FRAME-2: FRAME-3's document is
    // drawn by FRAME-2's renderer.
    frames.outOfProcess = ["FRAME-2"];
    frames.subframes["FRAME-2"] = ["FRAME-3"];
    frames.subframes["FRAME-3"] = ["FRAME-4"];
    frames.ownerBoxes["root:FRAME-2"] = {
      x: 20,
      y: 10,
      width: 100,
      height: 50,
    };
    frames.ownerBoxes["oopif:FRAME-2:FRAME-3"] = {
      x: 0,
      y: 0,
      width: 80,
      height: 40,
    };
    frames.ownerBoxes["oopif:FRAME-2:FRAME-4"] = {
      x: 0,
      y: 0,
      width: 40,
      height: 20,
    };
    await readFrameTree(harness, capability, ROOT_TARGET);
    await readFrameTree(harness, capability, {
      kind: "frame",
      frameId: "FRAME-2",
      parentFrameId: "FRAME-1",
    });

    await expect(
      harness.manager.dispatchElectronTabCdp(
        frameScreenshotDispatch(capability, "FRAME-4", "FRAME-3"),
      ),
    ).resolves.toEqual(CROPPED_SCREENSHOT);
    const fences = frames.steps.filter((step) => step.startsWith("fence:"));
    expect(fences.slice(0, 2).sort()).toEqual([
      "fence:oopif:FRAME-2",
      "fence:root",
    ]);
    expect(fences.slice(2).sort()).toEqual([
      "fence:oopif:FRAME-2",
      "fence:root",
    ]);
  });

  it("fails a CDP screenshot whose fence the page's script threw in, and copies nothing", async () => {
    const { result, view } = await screenshotCutFrame(WIDE_FRAME, (frames) => {
      frames.fenceThrows = true;
    });

    expect(result).toEqual({
      kind: "cdpCaptureScreenshot",
      ok: false,
      error: {
        kind: "cdp_error",
        message: "Malformed CDP response: Runtime.evaluate.result",
        code: null,
      },
    });
    expect(view.lifecycle).not.toContain("capturePage");
  });

  /** A tab at a page zoom of 125%: 1.25 device px per CSS px. */
  const ZOOMED_TAB = 200;

  /** FRAME-3's screenshot, in FRAME-2, after `setup`. */
  function screenshotNestedFrame(
    setup: (frames: FrameFixture) => void,
  ): Promise<{
    result: BrowserCdpResult;
    view: FakeWebContents;
    frames: FrameFixture;
  }> {
    return screenshotNestedFrameOnceRead(setup, () => undefined);
  }

  /** As {@link screenshotNestedFrame}, with `read` run once the agent read the frames. */
  async function screenshotNestedFrameOnceRead(
    setup: (frames: FrameFixture) => void,
    read: (frames: FrameFixture) => void,
  ): Promise<{
    result: BrowserCdpResult;
    view: FakeWebContents;
    frames: FrameFixture;
  }> {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const frames = serveFrameTree(view);
    frames.subframes["FRAME-2"] = ["FRAME-3"];
    setup(frames);
    await readFrameTree(harness, capability, ROOT_TARGET);
    if (frames.outOfProcess.includes("FRAME-2")) {
      await readFrameTree(harness, capability, {
        kind: "frame",
        frameId: "FRAME-2",
        parentFrameId: "FRAME-1",
      });
    }
    read(frames);
    const result = await harness.manager.dispatchElectronTabCdp(
      frameScreenshotDispatch(capability, "FRAME-3", "FRAME-2"),
    );
    return { result, view, frames };
  }

  it.each([
    {
      name: "the frame holding it moved and came back",
      during: (
        frames: FrameFixture,
        drawFrame: (page: PageInFrame) => void,
      ) => {
        frames.ownerBoxes["root:FRAME-2"] = { ...NESTED_PARENT, x: 21 };
        drawFrame(QUIET_PAGE);
        frames.ownerBoxes["root:FRAME-2"] = NESTED_PARENT;
      },
    },
    {
      name: "a view transition runs in the out-of-process frame holding it",
      during: (
        frames: FrameFixture,
        drawFrame: (page: PageInFrame) => void,
      ) => {
        frames.viewTransitions = ["oopif:FRAME-2:FRAME-3"];
        drawFrame(QUIET_PAGE);
        frames.viewTransitions = [];
      },
    },
    {
      name: "its owner in an out-of-process frame starts a transform animation",
      during: (frames: FrameFixture) => {
        frames.ownerAnimations["oopif:FRAME-2:FRAME-3"] = [
          fakeAnimation("running", false, TRANSFORM_KEYFRAMES),
        ];
      },
    },
  ])(
    "refuses a CDP screenshot of a nested frame when $name while it was copied",
    async ({ during }) => {
      const { result, view } = await screenshotNestedFrame((frames) => {
        nestInCrossSiteFrame(frames);
        frames.onFence = (drawFrame) => {
          frames.onFence = null;
          during(frames, drawFrame);
        };
      });

      expect(result).toEqual(MOVED);
      expect(view.crops).toEqual([]);
    },
  );

  const NESTED_PARENT = { x: 20, y: 10, width: 100, height: 50 };

  /** FRAME-3, in same-site FRAME-2, both in the tab's renderer, shown whole. */
  function nestInSameSiteFrame(frames: FrameFixture): void {
    frames.ownerBoxes["root:FRAME-2"] = NESTED_PARENT;
    frames.ownerBoxes["root:FRAME-3"] = { x: 0, y: 0, width: 40, height: 20 };
  }

  const HIDDEN_SCROLL = {
    kind: "cdpCaptureScreenshot",
    ok: false,
    error: {
      kind: "cdp_error",
      message:
        "The frame cannot be captured: a page holding it can keep its scrolls from the desktop.",
      code: null,
    },
  } as const;

  it.each([
    ...(["scroll", "scrollend"] as const).flatMap((type) => [
      {
        name: `a capture listener for ${type} on the window of the frame holding it`,
        world: "root:FRAME-2",
        listener: { type, useCapture: true },
        preloaded: true,
        result: CROPPED_SCREENSHOT,
      },
      {
        name: `a capture listener for ${type} on the window of the frame holding it, which the preloads missed`,
        world: "root:FRAME-2",
        listener: { type, useCapture: true },
        preloaded: false,
        result: HIDDEN_SCROLL,
      },
    ]),
    {
      name: "a bubbling listener for scroll on the window of the frame holding it, which the preloads missed",
      world: "root:FRAME-2",
      listener: { type: "scroll", useCapture: false },
      preloaded: false,
      result: CROPPED_SCREENSHOT,
    },
    {
      name: "a capture listener for scroll on the tab's own window",
      world: "root:FRAME-1",
      listener: { type: "scroll", useCapture: true },
      preloaded: true,
      result: CROPPED_SCREENSHOT,
    },
  ])(
    "answers a CDP screenshot of a frame in a same-site frame whose page has $name",
    async ({ world, listener, preloaded, result }) => {
      const { result: answered } = await screenshotNestedFrame((frames) => {
        nestInSameSiteFrame(frames);
        frames.pageListeners[world] = [listener];
        if (!preloaded) frames.unpreloaded = [world];
      });

      expect(answered).toEqual(result);
    },
  );

  it("crops a CDP screenshot of a frame in a same-site frame that has an isolated world the preloads did not make", async () => {
    const { result } = await screenshotNestedFrameOnceRead(
      nestInSameSiteFrame,
      (frames) => {
        frames.emit(
          "Runtime.executionContextCreated",
          {
            context: {
              id: 800,
              name: "An extension",
              auxData: {
                frameId: "FRAME-2",
                isDefault: false,
                type: "isolated",
              },
            },
          },
          undefined,
        );
      },
    );

    expect(result).toEqual(CROPPED_SCREENSHOT);
  });

  it.each([
    { type: "scroll", stoppedByPage: false },
    { type: "scrollend", stoppedByPage: false },
    { type: "scroll", stoppedByPage: true },
  ] as const)(
    "refuses a CDP screenshot of a frame in a same-site frame whose document gets a $type event while it is copied (the page stops it: $stoppedByPage)",
    async ({ type, stoppedByPage }) => {
      const { result } = await screenshotNestedFrame((frames) => {
        nestInSameSiteFrame(frames);
        frames.pageListeners["root:FRAME-2"] = [{ type, useCapture: true }];
        frames.onFence = () => {
          frames.onFence = null;
          frames.scroll("root:FRAME-3", "document", type, stoppedByPage);
        };
      });

      expect(result).toEqual(MOVED);
    },
  );

  /** FRAME-3, in-process in out-of-process FRAME-2, both shown whole. */
  function nestInCrossSiteFrame(frames: FrameFixture): void {
    frames.outOfProcess = ["FRAME-2"];
    frames.ownerBoxes["root:FRAME-2"] = NESTED_PARENT;
    frames.ownerBoxes["oopif:FRAME-2:FRAME-3"] = {
      x: 0,
      y: 0,
      width: 40,
      height: 20,
    };
  }

  it.each([
    ...["wheel", "touchstart", "touchmove", "pointerdown", "keydown"].map(
      (type) => ({
        document: "the frame holding it",
        world: "oopif:FRAME-2:FRAME-2",
        type,
        stoppedByPage: false,
      }),
    ),
    {
      document: "the frame itself",
      world: "oopif:FRAME-2:FRAME-3",
      type: "wheel",
      stoppedByPage: false,
    },
    {
      document: "the frame holding it",
      world: "oopif:FRAME-2:FRAME-2",
      type: "wheel",
      stoppedByPage: true,
    },
    {
      document: "the frame itself",
      world: "oopif:FRAME-2:FRAME-3",
      type: "touchmove",
      stoppedByPage: true,
    },
  ])(
    "refuses a CDP screenshot of a frame in a cross-site frame when $document gets a $type while it is copied (the page stops it: $stoppedByPage)",
    async ({ world, type, stoppedByPage }) => {
      const { result, view } = await screenshotNestedFrame((frames) => {
        nestInCrossSiteFrame(frames);
        frames.pageListeners[world] = [{ type, useCapture: true }];
        frames.onFence = () => {
          frames.onFence = null;
          frames.input(world, type, stoppedByPage);
        };
      });

      expect(result).toEqual(MOVED);
      expect(view.crops).toEqual([]);
    },
  );

  it("refuses a CDP screenshot of a frame in a cross-site frame whose renderer holds a touch move for it past the second fence", async () => {
    const { result, view } = await screenshotNestedFrame((frames) => {
      nestInCrossSiteFrame(frames);
      frames.onFence = () => {
        if (!frames.steps.includes("copy")) return;
        frames.onFence = null;
        frames.heldInput = {
          world: "oopif:FRAME-2:FRAME-2",
          type: "touchmove",
          at: frames.clock + 150,
        };
      };
    });

    expect(result).toEqual(MOVED);
    expect(view.crops).toEqual([]);
  });

  it("listens for input in a cross-site frame holding a frame, and in the frame, that the preloads missed only while it is copied", async () => {
    const { result, frames } = await screenshotNestedFrame((served) => {
      nestInCrossSiteFrame(served);
      served.unpreloaded = ["oopif:FRAME-2:FRAME-2", "oopif:FRAME-2:FRAME-3"];
    });

    expect(result).toEqual(CROPPED_SCREENSHOT);
    // Each document was listened to, and nothing is left listening.
    expect(
      Object.fromEntries(
        [...frames.inputListeners].map(([world, types]) => [world, types.size]),
      ),
    ).toEqual({ "oopif:FRAME-2:FRAME-2": 0, "oopif:FRAME-2:FRAME-3": 0 });
  });

  const UNWATCHED = {
    kind: "cdpCaptureScreenshot",
    ok: false,
    error: {
      kind: "cdp_error",
      message:
        "The frame cannot be captured: it is in a cross-site frame that holds another one.",
      code: null,
    },
  } as const;

  it.each<{ name: string; subframes: Record<string, string[]> }>([
    {
      name: "beside it",
      subframes: { "FRAME-2": ["FRAME-3", "FRAME-5"] },
    },
    {
      name: "inside it",
      subframes: { "FRAME-2": ["FRAME-3"], "FRAME-3": ["FRAME-5"] },
    },
  ])(
    "refuses a CDP screenshot of a frame in a cross-site frame that holds another cross-site frame $name, and copies nothing",
    async ({ subframes }) => {
      const { result, view } = await screenshotNestedFrame((frames) => {
        nestInCrossSiteFrame(frames);
        frames.outOfProcess = ["FRAME-2", "FRAME-5"];
        frames.subframes = subframes;
      });

      expect(result).toEqual(UNWATCHED);
      expect(view.lifecycle).not.toContain("capturePage");
    },
  );

  it("refuses a CDP screenshot of a frame in a cross-site frame that comes to hold another cross-site frame while it is copied", async () => {
    const { result, view } = await screenshotNestedFrame((frames) => {
      nestInCrossSiteFrame(frames);
      frames.onFence = () => {
        frames.onFence = null;
        frames.outOfProcess = ["FRAME-2", "FRAME-5"];
        frames.subframes = { "FRAME-2": ["FRAME-3", "FRAME-5"] };
      };
    });

    expect(result).toEqual(MOVED);
    expect(view.crops).toEqual([]);
  });

  it("refuses a CDP screenshot of a frame in a cross-site frame that comes to hold another document while it is copied", async () => {
    const { result, view } = await screenshotNestedFrame((frames) => {
      nestInCrossSiteFrame(frames);
      frames.onFence = () => {
        frames.onFence = null;
        frames.subframes = { "FRAME-2": ["FRAME-3", "FRAME-4"] };
      };
    });

    expect(result).toEqual(MOVED);
    expect(view.crops).toEqual([]);
  });

  it.each([
    {
      name: "a cross-site frame holding it",
      parentFrameId: "FRAME-2",
      sessionId: "oopif:FRAME-2",
      result: MOVED,
    },
    {
      name: "the tab's own document",
      parentFrameId: "FRAME-1",
      sessionId: undefined,
      result: CROPPED_SCREENSHOT,
    },
  ])(
    "answers a CDP screenshot of a frame in a cross-site frame when $name adds a frame and removes it while it is copied",
    async ({ parentFrameId, sessionId, result }) => {
      const { result: answered } = await screenshotNestedFrame((frames) => {
        nestInCrossSiteFrame(frames);
        frames.onFence = () => {
          frames.onFence = null;
          frames.emit(
            "Page.frameAttached",
            { frameId: "FRAME-4", parentFrameId },
            sessionId,
          );
          frames.emit("Page.frameDetached", { frameId: "FRAME-4" }, sessionId);
        };
      });

      expect(answered).toEqual(result);
    },
  );

  const HIDDEN = {
    kind: "cdpCaptureScreenshot",
    ok: false,
    error: {
      kind: "cdp_error",
      message:
        "The frame cannot be captured: a page in the cross-site frame that holds it can keep its input from the desktop.",
      code: null,
    },
  } as const;

  it.each([
    ...["wheel", "touchstart", "touchmove", "pointerdown"].flatMap((type) => [
      {
        name: `a capture listener for ${type} on the window of the frame holding it`,
        world: "oopif:FRAME-2:FRAME-2",
        listener: { type, useCapture: true },
        preloaded: true,
        result: CROPPED_SCREENSHOT,
      },
      {
        name: `a capture listener for ${type} on the window of the frame holding it, which the preloads missed`,
        world: "oopif:FRAME-2:FRAME-2",
        listener: { type, useCapture: true },
        preloaded: false,
        result: HIDDEN,
      },
    ]),
    {
      name: "a capture listener for wheel on the window of the frame itself, which the preloads missed",
      world: "oopif:FRAME-2:FRAME-3",
      listener: { type: "wheel", useCapture: true },
      preloaded: false,
      result: HIDDEN,
    },
    {
      name: "a bubbling listener for wheel on the window of the frame holding it, which the preloads missed",
      world: "oopif:FRAME-2:FRAME-2",
      listener: { type: "wheel", useCapture: false },
      preloaded: false,
      result: CROPPED_SCREENSHOT,
    },
    {
      name: "a capture listener for keydown on the window of the frame holding it, which the preloads missed",
      world: "oopif:FRAME-2:FRAME-2",
      listener: { type: "keydown", useCapture: true },
      preloaded: false,
      result: CROPPED_SCREENSHOT,
    },
  ])(
    "answers a CDP screenshot of a frame in a cross-site frame whose page has $name",
    async ({ world, listener, preloaded, result }) => {
      const { result: answered, frames } = await screenshotNestedFrame(
        (served) => {
          nestInCrossSiteFrame(served);
          served.pageListeners[world] = [listener];
          if (!preloaded) served.unpreloaded = [world];
        },
      );

      expect(answered).toEqual(result);
      // Nothing is left listening either way.
      expect(
        [...frames.inputListeners.values()].map((types) => types.size),
      ).toEqual([0, 0]);
    },
  );

  it.each([
    {
      name: "the same-site frame holding it, whose page has a capture listener for scroll",
      nest: "same-site",
      missed: { preloadMissing: ["root:FRAME-2"], preloadDropped: [] },
      listener: { world: "root:FRAME-2", type: "scroll" },
      result: HIDDEN_SCROLL,
    },
    {
      name: "the same-site frame holding it",
      nest: "same-site",
      missed: { preloadMissing: ["root:FRAME-2"], preloadDropped: [] },
      listener: null,
      result: CROPPED_SCREENSHOT,
    },
    {
      name: "the tab's own document",
      nest: "same-site",
      missed: { preloadMissing: ["root:FRAME-1"], preloadDropped: [] },
      listener: null,
      result: CROPPED_SCREENSHOT,
    },
    {
      name: "the same-site frame holding it, reopened before, whose page has a capture listener for scroll",
      nest: "same-site",
      missed: { preloadMissing: [], preloadDropped: ["root:FRAME-2"] },
      listener: { world: "root:FRAME-2", type: "scroll" },
      result: HIDDEN_SCROLL,
    },
    {
      name: "the frame itself, in a cross-site frame, whose page has a capture listener for wheel",
      nest: "cross-site",
      missed: { preloadMissing: ["oopif:FRAME-2:FRAME-3"], preloadDropped: [] },
      listener: { world: "oopif:FRAME-2:FRAME-3", type: "wheel" },
      result: HIDDEN,
    },
    {
      name: "the frame itself, in a cross-site frame",
      nest: "cross-site",
      missed: { preloadMissing: ["oopif:FRAME-2:FRAME-3"], preloadDropped: [] },
      listener: null,
      result: CROPPED_SCREENSHOT,
    },
  ])(
    "answers a CDP screenshot of a frame when the frame watch is not in $name, as the page's listeners allow (an about:blank subframe, which Electron runs no preload in, or a document reopened first)",
    async ({ nest, missed, listener, result }) => {
      const { result: answered } = await screenshotNestedFrame((frames) => {
        if (nest === "same-site") nestInSameSiteFrame(frames);
        else nestInCrossSiteFrame(frames);
        frames.preloadMissing = missed.preloadMissing;
        frames.preloadDropped = missed.preloadDropped;
        if (listener !== null) {
          frames.pageListeners[listener.world] = [
            { type: listener.type, useCapture: true },
          ];
        }
      });

      expect(answered).toEqual(result);
    },
  );

  it("refuses a CDP screenshot of a frame in a cross-site frame holding a document whose main world it has not seen", async () => {
    const { result } = await screenshotNestedFrameOnceRead(
      nestInCrossSiteFrame,
      (frames) => {
        frames.subframes = { "FRAME-2": ["FRAME-3", "FRAME-4"] };
      },
    );

    expect(result).toEqual(HIDDEN);
  });

  it.each([
    {
      name: "its contexts were cleared",
      unpreloaded: [],
      forget: (frames: FrameFixture) => {
        frames.emit("Runtime.executionContextsCleared", {}, "oopif:FRAME-2");
      },
    },
    {
      name: "the preloads missed it and its main world was destroyed",
      unpreloaded: ["oopif:FRAME-2:FRAME-2"],
      forget: (frames: FrameFixture) => {
        const id = frames.announceMainWorld("FRAME-2", "oopif:FRAME-2");
        frames.emit(
          "Runtime.executionContextDestroyed",
          { executionContextId: id },
          "oopif:FRAME-2",
        );
      },
    },
  ])(
    "refuses a CDP screenshot of a frame in a cross-site frame once $name",
    async ({ unpreloaded, forget }) => {
      const { result } = await screenshotNestedFrameOnceRead((frames) => {
        nestInCrossSiteFrame(frames);
        frames.unpreloaded = unpreloaded;
      }, forget);

      expect(result).toEqual(HIDDEN_SCROLL);
    },
  );

  it("refuses a CDP screenshot of a frame in a cross-site frame whose holder's main world was last reported in another session", async () => {
    const { result } = await screenshotNestedFrameOnceRead(
      nestInCrossSiteFrame,
      (frames) => {
        frames.emit("Runtime.executionContextsCleared", {}, "oopif:FRAME-2");
        frames.announceMainWorld("FRAME-3", "oopif:FRAME-2");
        frames.announceMainWorld("FRAME-2", undefined);
      },
    );

    expect(result).toEqual(HIDDEN_SCROLL);
  });

  it("refuses a CDP screenshot of a frame in a cross-site frame that adds a frame and removes it while its documents are being found", async () => {
    const { result } = await screenshotNestedFrameOnceRead(
      nestInCrossSiteFrame,
      (frames) => {
        frames.onFrameTree = (sessionId) => {
          if (sessionId !== "oopif:FRAME-2") return;
          frames.onFrameTree = null;
          frames.emit(
            "Page.frameAttached",
            { frameId: "FRAME-4", parentFrameId: "FRAME-2" },
            sessionId,
          );
          frames.emit("Page.frameDetached", { frameId: "FRAME-4" }, sessionId);
        };
      },
    );

    expect(result).toEqual(MOVED);
  });

  it("refuses a CDP screenshot of a frame in a cross-site frame when a document there no agent has read adds a frame and removes it while it is copied", async () => {
    const { result } = await screenshotNestedFrameOnceRead(
      nestInCrossSiteFrame,
      (frames) => {
        frames.subframes = { "FRAME-2": ["FRAME-3", "FRAME-4"] };
        frames.announceMainWorld("FRAME-4", "oopif:FRAME-2");
        frames.onFence = () => {
          frames.onFence = null;
          frames.emit(
            "Page.frameAttached",
            { frameId: "FRAME-5", parentFrameId: "FRAME-4" },
            "oopif:FRAME-2",
          );
          frames.emit(
            "Page.frameDetached",
            { frameId: "FRAME-5" },
            "oopif:FRAME-2",
          );
        };
      },
    );

    expect(result).toEqual(MOVED);
  });

  it("refuses a CDP screenshot of a frame in a cross-site frame when more frames come and go in the tab while it is copied than the desktop keeps", async () => {
    const { result } = await screenshotNestedFrame((frames) => {
      nestInCrossSiteFrame(frames);
      frames.onFence = () => {
        frames.onFence = null;
        for (let index = 0; index <= FRAME_ATTACH_LOG_SIZE; index += 1) {
          frames.emit(
            "Page.frameAttached",
            { frameId: `AD-${String(index)}`, parentFrameId: "FRAME-1" },
            undefined,
          );
          frames.emit(
            "Page.frameDetached",
            { frameId: `AD-${String(index)}` },
            undefined,
          );
        }
      };
    });

    expect(result).toEqual(MOVED);
  });

  it.each([
    { document: "the frame holding it", world: "oopif:FRAME-2:FRAME-2" },
    { document: "the frame itself", world: "oopif:FRAME-2:FRAME-3" },
  ])(
    "refuses a CDP screenshot of a frame in a cross-site frame when $document is reopened while it is copied",
    async ({ world }) => {
      const { result, view } = await screenshotNestedFrame((frames) => {
        nestInCrossSiteFrame(frames);
        frames.onFence = () => {
          frames.onFence = null;
          // `document.open()` drops every listener on the window.
          frames.preloadDropped = [world];
          frames.inputListeners.get(world)?.clear();
        };
      });

      expect(result).toEqual(MOVED);
      expect(view.crops).toEqual([]);
    },
  );

  it("refuses a CDP screenshot of a frame in a cross-site frame when a document listened to there navigates while it is copied", async () => {
    const { result, view } = await screenshotNestedFrame((frames) => {
      nestInCrossSiteFrame(frames);
      frames.subframes = { "FRAME-2": ["FRAME-3", "FRAME-4"] };
      frames.onFence = () => {
        frames.onFence = null;
        frames.navigated = ["oopif:FRAME-2:FRAME-4"];
      };
    });

    expect(result).toMatchObject({ ok: false });
    expect(view.crops).toEqual([]);
  });

  it("refuses a CDP screenshot of a frame in a cross-site frame when a document there not drawn gets input its renderer held past the second fence", async () => {
    const { result, view } = await screenshotNestedFrame((frames) => {
      nestInCrossSiteFrame(frames);
      frames.subframes = { "FRAME-2": ["FRAME-3", "FRAME-4"] };
      frames.onFence = () => {
        if (!frames.steps.includes("copy")) return;
        frames.onFence = null;
        frames.heldInput = {
          world: "oopif:FRAME-2:FRAME-4",
          type: "wheel",
          at: frames.clock + 150,
        };
      };
    });

    expect(result).toEqual(MOVED);
    expect(view.crops).toEqual([]);
  });

  it("stops listening in every document of a cross-site frame the preloads missed once one of them gets input", async () => {
    const { result, frames } = await screenshotNestedFrame((served) => {
      nestInCrossSiteFrame(served);
      served.subframes = { "FRAME-2": ["FRAME-3", "FRAME-4"] };
      served.unpreloaded = [
        "oopif:FRAME-2:FRAME-2",
        "oopif:FRAME-2:FRAME-3",
        "oopif:FRAME-2:FRAME-4",
      ];
      served.onFence = () => {
        served.onFence = null;
        served.input("oopif:FRAME-2:FRAME-2", "wheel", false);
      };
    });

    expect(result).toEqual(MOVED);
    expect(
      [...frames.inputListeners.values()].map((types) => types.size),
    ).toEqual([0, 0, 0]);
  });

  it("stops listening in a cross-site frame the preloads missed whose watch never ends once it is older than its limit", async () => {
    vi.useFakeTimers();
    try {
      const harness = createHarness();
      const { capability, view } = await attach(harness);
      const frames = serveFrameTree(view);
      frames.subframes["FRAME-2"] = ["FRAME-3"];
      nestInCrossSiteFrame(frames);
      frames.unpreloaded = ["oopif:FRAME-2:FRAME-2", "oopif:FRAME-2:FRAME-3"];
      await readFrameTree(harness, capability, ROOT_TARGET);
      await readFrameTree(harness, capability, {
        kind: "frame",
        frameId: "FRAME-2",
        parentFrameId: "FRAME-1",
      });
      frames.stall = { read: "watch", afterCopy: true };

      const dispatch = harness.manager.dispatchElectronTabCdp(
        frameScreenshotDispatch(capability, "FRAME-3", "FRAME-2"),
      );
      while (!frames.stalled) await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(FRAME_READ_DEADLINE_MS);
      await expect(dispatch).resolves.toMatchObject({ ok: false });
      expect(frames.inputListeners.get("oopif:FRAME-2:FRAME-2")?.size).toBe(6);

      await vi.advanceTimersByTimeAsync(WATCH_LIMIT_MS);
      expect(
        [...frames.inputListeners.values()].map((types) => types.size),
      ).toEqual([0, 0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("crops a CDP screenshot of a frame in a cross-site frame beside which the tab holds another cross-site frame", async () => {
    const { result } = await screenshotNestedFrame((frames) => {
      nestInCrossSiteFrame(frames);
      frames.children = ["FRAME-2", "FRAME-6"];
      frames.outOfProcess = ["FRAME-2", "FRAME-6"];
    });

    expect(result).toEqual(CROPPED_SCREENSHOT);
  });

  it("has an out-of-process frame's own renderer draw past the copy too", async () => {
    const { result, frames } = await screenshotNestedFrame((served) => {
      nestInCrossSiteFrame(served);
      served.outOfProcess = ["FRAME-2", "FRAME-3"];
    });

    expect(result).toEqual(CROPPED_SCREENSHOT);
    const { steps } = frames;
    expect(
      steps
        .slice(steps.indexOf("copy"))
        .filter((step) => step.startsWith("fence:"))
        .sort(),
    ).toEqual(["fence:oopif:FRAME-2", "fence:oopif:FRAME-3", "fence:root"]);
  });

  it("crops a CDP screenshot of a frame whose edges land on half device px from a whole device px, at its own size rounded", async () => {
    // Laid out at device x 12.5 to 100, y 37.5 to 100.
    const { result, view } = await screenshotCutFrame(
      { x: 10, y: 30, width: 70, height: 50 },
      (frames) => {
        frames.viewportDeviceWidth = ZOOMED_TAB;
      },
    );

    expect(result).toEqual(CROPPED_SCREENSHOT);
    expect(view.crops).toEqual([{ x: 13, y: 38, width: 88, height: 63 }]);
  });

  /** FRAME-2 at device (12.5, 12.5), drawn from (13, 13). */
  const HALF_PX_PARENT = { x: 10, y: 10, width: 100, height: 60 };

  it.each<{
    name: string;
    setup: (frames: FrameFixture) => void;
    crop: CssRect;
  }>([
    {
      name: "an in-process frame",
      setup: (frames) => {
        frames.ownerBoxes["root:FRAME-2"] = HALF_PX_PARENT;
        frames.ownerBoxes["root:FRAME-3"] = {
          x: 32,
          y: 32,
          width: 40,
          height: 24,
        };
      },
      // 27.5 device px into FRAME-2, drawn 28 from its drawn origin.
      crop: { x: 41, y: 41, width: 50, height: 30 },
    },
    {
      name: "an out-of-process frame",
      setup: (frames) => {
        frames.outOfProcess = ["FRAME-2"];
        frames.ownerBoxes["root:FRAME-2"] = HALF_PX_PARENT;
        frames.ownerBoxes["oopif:FRAME-2:FRAME-3"] = {
          x: 22,
          y: 22,
          width: 40,
          height: 24,
        };
      },
      crop: { x: 41, y: 41, width: 50, height: 30 },
    },
    {
      name: "a frame zoomed 1.5 times",
      setup: (frames) => {
        // Drawn from device 18.75, so 19; FRAME-3 37.5 into it, so 38.
        frames.ownerBoxes["root:FRAME-2"] = {
          x: 15,
          y: 15,
          width: 90,
          height: 60,
        };
        frames.ownerZooms["root:FRAME-2"] = 1.5;
        // In FRAME-2's own px, which it draws 1.5 times larger: CSS 45.
        frames.ownerBoxes["root:FRAME-3"] = {
          x: 30,
          y: 30,
          width: 40,
          height: 16,
        };
      },
      crop: { x: 57, y: 57, width: 75, height: 30 },
    },
  ])(
    "crops a CDP screenshot of a frame in $name from where Chromium draws each frame, a whole device px",
    async ({ setup, crop }) => {
      const { result, view } = await screenshotNestedFrame((frames) => {
        frames.viewportDeviceWidth = ZOOMED_TAB;
        setup(frames);
      });

      expect(result).toEqual(CROPPED_SCREENSHOT);
      expect(view.crops).toEqual([crop]);
    },
  );

  it("cuts a CDP screenshot of a frame in a frame by a box there, its edge snapped from that frame's drawn origin", async () => {
    const { result, view } = await screenshotNestedFrame((frames) => {
      frames.viewportDeviceWidth = ZOOMED_TAB;
      frames.ownerBoxes["root:FRAME-2"] = HALF_PX_PARENT;
      frames.ownerBoxes["root:FRAME-3"] = {
        x: 10,
        y: 10,
        width: 40,
        height: 24,
      };
      // Its right edge is laid out at device 40, 27.5 into FRAME-2: drawn at
      // 13 + 28, not at the 40 nearest the unsnapped edge.
      frames.ownerAncestors["root:FRAME-3"] = [
        {
          ...HIDING_BOX,
          content: { x: 10, y: 10, width: 22, height: 40 },
        },
      ];
      frames.shownByChromium["root:FRAME-3"] = {
        x: 10,
        y: 10,
        width: 22,
        height: 24,
      };
    });

    expect(result).toEqual(CROPPED_SCREENSHOT);
    expect(view.crops).toEqual([{ x: 13, y: 13, width: 28, height: 30 }]);
  });

  it.each([
    { localName: "tr", display: "table-row" },
    { localName: "tbody", display: "table-row-group" },
  ])(
    "leaves a CDP screenshot of a frame in a $display with overflow: hidden, which does not apply to it, at the frame's own drawn size",
    async ({ localName, display }) => {
      // The row's edges are the frame's, laid out at device x 12.5 to 100: a
      // cut there would end at 100, inside the frame drawn from 13, 88 wide.
      const box = { x: 10, y: 30, width: 70, height: 50 };
      const { result, view } = await screenshotCutFrame(box, (frames) => {
        frames.viewportDeviceWidth = ZOOMED_TAB;
        frames.ownerAncestors["root:FRAME-2"] = [
          {
            ...HIDING_BOX,
            localName,
            style: { ...HIDING_BOX.style, display },
            content: box,
          },
        ];
      });

      expect(result).toEqual(CROPPED_SCREENSHOT);
      expect(view.crops).toEqual([{ x: 13, y: 38, width: 88, height: 63 }]);
    },
  );

  /** A box at device (12.5, 12.5) in the zoomed tab. */
  const HALF_PX_BOX = {
    ...ANCESTOR,
    content: { x: 10, y: 10, width: 140, height: 80 },
  };

  it.each([
    { localName: "tr", display: "table-row", contain: "paint" },
    { localName: "tbody", display: "table-row-group", contain: "strict" },
  ])(
    "crops a CDP screenshot of a frame in a $display with contain: $contain, which does not apply to it, from where Chromium draws the frame",
    async ({ localName, display, contain }) => {
      // The row is laid out at device 12.5 and the frame 2.5 into it: drawn
      // from 15, not from a space of the row's own at 13 plus 3.
      const { result, view } = await screenshotCutFrame(
        { x: 12, y: 12, width: 40, height: 24 },
        (frames) => {
          frames.viewportDeviceWidth = ZOOMED_TAB;
          frames.ownerAncestors["root:FRAME-2"] = [
            {
              ...HALF_PX_BOX,
              localName,
              style: { display, contain },
            },
          ];
        },
      );

      expect(result).toEqual(CROPPED_SCREENSHOT);
      expect(view.crops).toEqual([{ x: 15, y: 15, width: 50, height: 30 }]);
    },
  );

  it.each<{
    name: string;
    ancestor: FakeAncestor;
    owner: CssRect;
    crop: CssRect;
  }>([
    {
      // The frame is laid out at device 40, and drawn less the scroll offset
      // of 2.5 rounded: 37.
      name: "a box scrolled to a half device px",
      ancestor: {
        ...HALF_PX_BOX,
        style: { overflowX: "auto", overflowY: "auto" },
        scrolled: { x: 2, y: 2 },
      },
      owner: { x: 30, y: 30, width: 40, height: 24 },
      crop: { x: 37, y: 37, width: 50, height: 30 },
    },
    {
      // Drawn from 13, and the frame 27.5 into it, so 28.
      name: "a will-change: transform box",
      ancestor: { ...HALF_PX_BOX, style: { willChange: "transform" } },
      owner: { x: 32, y: 32, width: 40, height: 24 },
      crop: { x: 41, y: 41, width: 50, height: 30 },
    },
    {
      name: "a contain: paint box",
      ancestor: { ...HALF_PX_BOX, style: { contain: "paint" } },
      owner: { x: 32, y: 32, width: 40, height: 24 },
      crop: { x: 41, y: 41, width: 50, height: 30 },
    },
    {
      // Drawn from 13, and the frame 27.5 of its own px into it, so 28,
      // drawn 56.
      name: "a box scaled to twice its size",
      ancestor: {
        ...HALF_PX_BOX,
        style: { transform: "matrix(2, 0, 0, 2, 0, 0)" },
        scale: 2,
      },
      owner: { x: 54, y: 54, width: 40, height: 24 },
      crop: { x: 69, y: 69, width: 50, height: 30 },
    },
  ])(
    "crops a CDP screenshot of a frame in $name from where Chromium draws it",
    async ({ ancestor, owner, crop }) => {
      const { result, view } = await screenshotCutFrame(owner, (frames) => {
        frames.viewportDeviceWidth = ZOOMED_TAB;
        frames.ownerAncestors["root:FRAME-2"] = [ancestor];
      });

      expect(result).toEqual(CROPPED_SCREENSHOT);
      expect(view.crops).toEqual([crop]);
    },
  );

  it("crops a CDP screenshot of a mirrored frame the viewport cuts to the part that shows", async () => {
    // Drawn mirrored, from CSS x 125 back to -25.
    const { result, view } = await screenshotCutFrame(
      { x: -25, y: 5, width: 150, height: 40 },
      (frames) => {
        frames.ownerTransforms["root:FRAME-2"] = [-1, 0, 0, 1, 150, 0];
        frames.documentBounds["root:FRAME-2"] = {
          x: 0,
          y: 0,
          width: 160,
          height: 90,
        };
        frames.shownByChromium["root:FRAME-2"] = {
          x: 0,
          y: 5,
          width: 125,
          height: 40,
        };
      },
    );

    expect(result).toEqual(CROPPED_SCREENSHOT);
    expect(view.crops).toEqual([{ x: 0, y: 10, width: 250, height: 80 }]);
  });

  it("refuses a CDP screenshot of a frame that only touches its document's scrollport as not visible, and copies nothing", async () => {
    // Its bottom edge meets the scrollport's top, but for the float error a
    // read in another unit carries.
    const { result, view } = await screenshotCutFrame(WIDE_FRAME, (frames) => {
      frames.documentBounds["root:FRAME-2"] = {
        x: 0,
        y: 50 - 1e-9,
        width: 160,
        height: 40,
      };
      frames.shownByChromium["root:FRAME-2"] = null;
    });

    expect(result).toEqual(NOT_VISIBLE_FRAME);
    expect(view.lifecycle).not.toContain("capturePage");
  });

  it("refuses a CDP screenshot of a frame with no size in a box that cuts as not visible, and copies nothing", async () => {
    const { result, view } = await screenshotCutFrame(
      { x: 10, y: 20, width: 0, height: 0 },
      (frames) => {
        frames.ownerAncestors["root:FRAME-2"] = [HIDING_BOX];
      },
    );

    expect(result).toEqual(NOT_VISIBLE_FRAME);
    expect(view.lifecycle).not.toContain("capturePage");
  });

  it.each<{ name: string; setup: (frames: FrameFixture) => void }>([
    {
      name: "a box cuts",
      setup: (frames) => {
        frames.ownerAncestors["root:FRAME-3"] = [
          {
            ...HIDING_BOX,
            content: { x: 30, y: 20, width: 20, height: 20 },
          },
        ];
      },
    },
    {
      name: "its document's scrollport cuts",
      setup: (frames) => {
        frames.documentBounds["root:FRAME-3"] = {
          x: 30,
          y: 0,
          width: 20,
          height: 90,
        };
      },
    },
  ])(
    "refuses a CDP screenshot of a frame in a mirrored frame that $name, and copies nothing",
    async ({ setup }) => {
      const { result, view } = await screenshotNestedFrame((frames) => {
        frames.ownerBoxes["root:FRAME-2"] = HALF_PX_PARENT;
        frames.ownerTransforms["root:FRAME-2"] = [-1, 0, 0, 1, 100, 0];
        // Mirrored with the document it is in, not by a transform of its own.
        frames.ownerBoxes["root:FRAME-3"] = {
          x: 30,
          y: 20,
          width: 40,
          height: 20,
        };
        frames.ownerTransforms["root:FRAME-3"] = [-1, 0, 0, 1, 40, 0];
        frames.ownerStyles["root:FRAME-3"] = { transform: "none" };
        // Chromium agrees with the cut: only the document's mirroring stops it.
        frames.shownByChromium["root:FRAME-3"] = {
          x: 30,
          y: 20,
          width: 20,
          height: 20,
        };
        setup(frames);
      });

      expect(result).toEqual(INEXACT_FRAME);
      expect(view.lifecycle).not.toContain("capturePage");
    },
  );

  it("cuts a CDP screenshot of a frame in a frame drawn at half size by its document's scrollport, read in that document's client px", async () => {
    const { result, view } = await screenshotNestedFrame((frames) => {
      frames.ownerBoxes["root:FRAME-2"] = {
        x: 10,
        y: 10,
        width: 200,
        height: 120,
      };
      frames.ownerTransforms["root:FRAME-2"] = [0.5, 0, 0, 0.5, 0, 0];
      frames.ownerBoxes["root:FRAME-3"] = {
        x: 20,
        y: 20,
        width: 60,
        height: 40,
      };
      frames.ownerTransforms["root:FRAME-3"] = [0.5, 0, 0, 0.5, 0, 0];
      frames.ownerStyles["root:FRAME-3"] = { transform: "none" };
      // FRAME-2's document draws its client px at half size from (10, 10).
      frames.clientMaps["root:FRAME-3"] = { x: 10, y: 10, scale: 0.5 };
      frames.documentBounds["root:FRAME-3"] = {
        x: 0,
        y: 0,
        width: 50,
        height: 30,
      };
      frames.shownByChromium["root:FRAME-3"] = {
        x: 20,
        y: 20,
        width: 30,
        height: 10,
      };
    });

    expect(result).toEqual(CROPPED_SCREENSHOT);
    // The scrollport ends at CSS (35, 25) in the tab.
    expect(view.crops).toEqual([{ x: 40, y: 40, width: 30, height: 10 }]);
  });

  it.each<{
    name: string;
    stall: { read: FrameRead; afterCopy: boolean };
  }>([
    {
      name: "a watch's start",
      stall: { read: "watch", afterCopy: false },
    },
    {
      name: "a measure before the copy (a page busy with a long task)",
      stall: { read: "measure", afterCopy: false },
    },
    {
      name: "a draw before the copy",
      stall: { read: "fence", afterCopy: false },
    },
    {
      name: "a draw after the copy",
      stall: { read: "fence", afterCopy: true },
    },
    {
      name: "a watch's end",
      stall: { read: "watch", afterCopy: true },
    },
    {
      name: "a measure after the copy",
      stall: { read: "measure", afterCopy: true },
    },
  ])(
    "refuses a CDP screenshot of a frame at the frame read deadline when $name does not come",
    async ({ stall }) => {
      vi.useFakeTimers();
      try {
        const harness = createHarness();
        const { capability, view } = await attach(harness);
        const frames = serveFrameTree(view);
        frames.ownerBoxes["root:FRAME-2"] = WIDE_FRAME;
        await readFrameTree(harness, capability, ROOT_TARGET);
        frames.stall = stall;

        const dispatch = harness.manager.dispatchElectronTabCdp(
          frameScreenshotDispatch(capability, "FRAME-2", "FRAME-1"),
        );
        let answered = false;
        void dispatch.then(() => {
          answered = true;
        });
        // Runs what is due now, without moving the clock that
        // `vi.waitFor` would move.
        while (!frames.stalled) await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(FRAME_READ_DEADLINE_MS - 1);
        expect(answered).toBe(false);

        await vi.advanceTimersByTimeAsync(1);
        await expect(dispatch).resolves.toEqual({
          kind: "cdpCaptureScreenshot",
          ok: false,
          error: {
            kind: "cdp_error",
            message: "The frame did not draw in time to be captured.",
            code: null,
          },
        });
        expect(view.lifecycle.includes("capturePage")).toBe(stall.afterCopy);
        // A watch that started is ended, whatever was late.
        expect(frames.steps.includes("watched")).toBe(
          stall.read !== "watch" || stall.afterCopy,
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("stops a watch whose end never comes once it is older than its limit", async () => {
    vi.useFakeTimers();
    try {
      const harness = createHarness();
      const { capability, view } = await attach(harness);
      const frames = serveFrameTree(view);
      frames.ownerBoxes["root:FRAME-2"] = WIDE_FRAME;
      await readFrameTree(harness, capability, ROOT_TARGET);
      frames.stall = { read: "watch", afterCopy: true };

      const dispatch = harness.manager.dispatchElectronTabCdp(
        frameScreenshotDispatch(capability, "FRAME-2", "FRAME-1"),
      );
      while (!frames.stalled) await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(FRAME_READ_DEADLINE_MS);
      await expect(dispatch).resolves.toMatchObject({ ok: false });
      // The page goes on drawing; the watch reads each frame until its limit.
      frames.drawFrame(QUIET_PAGE);
      expect(frames.frameCallbacks).toHaveLength(1);

      frames.clock = WATCH_LIMIT_MS + 1;
      frames.drawFrame(QUIET_PAGE);
      expect(frames.frameCallbacks).toEqual([]);
      expect(frames.observers.every(({ fresh }) => fresh.size === 0)).toBe(
        true,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    {
      name: "a frame that left the tab",
      parentFrameId: "FRAME-1",
      message:
        "Cannot resolve frame FRAME-2: frame is not present in the recorded tree.",
    },
    {
      name: "a frame named under another parent",
      parentFrameId: "FRAME-OTHER",
      message:
        "Cannot resolve frame FRAME-2: expected parent FRAME-1, received FRAME-OTHER.",
    },
  ])(
    "refuses a CDP screenshot of $name, and copies nothing",
    async ({ parentFrameId, message }) => {
      const harness = createHarness();
      const { capability, view } = await attach(harness);
      const frames = serveFrameTree(view);
      await readFrameTree(harness, capability, ROOT_TARGET);
      if (parentFrameId === "FRAME-1") {
        frames.children = [];
        await readFrameTree(harness, capability, ROOT_TARGET);
      }

      await expect(
        harness.manager.dispatchElectronTabCdp(
          frameScreenshotDispatch(capability, "FRAME-2", parentFrameId),
        ),
      ).resolves.toEqual({
        kind: "cdpCaptureScreenshot",
        ok: false,
        error: { kind: "cdp_error", message, code: null },
      });
      expect(view.lifecycle).not.toContain("drawHoldRequested");
      expect(view.lifecycle).not.toContain("capturePage");
      expect(harness.heldDrawingWindowIds).toEqual([]);
    },
  );

  it("refuses a CDP screenshot of a frame that left the tab while the guest drew, and copies nothing", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const frames = serveFrameTree(view);
    frames.ownerBoxes["root:FRAME-2"] = { x: 10, y: 20, width: 50, height: 30 };
    await readFrameTree(harness, capability, ROOT_TARGET);
    view.deferFrameFences = true;

    const dispatch = harness.manager.dispatchElectronTabCdp(
      frameScreenshotDispatch(capability, "FRAME-2", "FRAME-1"),
    );
    await vi.waitFor(() => expect(view.lifecycle).toContain("frameFence"));
    frames.children = [];
    await readFrameTree(harness, capability, ROOT_TARGET);
    view.resolveNextFrameFence();

    await expect(dispatch).resolves.toEqual({
      kind: "cdpCaptureScreenshot",
      ok: false,
      error: {
        kind: "cdp_error",
        message: "Browser target route changed before command dispatch.",
        code: null,
      },
    });
    expect(view.lifecycle).not.toContain("capturePage");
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
    const harness = createHarness();
    const { capability, view } = await attach(harness);
    const prevented = vi.fn();
    onDispatchedKeyDown(view, () => {
      view.emit(
        "before-input-event",
        { preventDefault: prevented },
        { ...debuggerKey("r", "KeyR"), control: true },
      );
    });

    await expect(
      harness.manager.dispatchElectronTabCdp(
        screenshotDispatch(capability, {
          kind: "cdpDispatchKeyEvent",
          type: "keyDown",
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

    expect(view.debugger.commands).toContainEqual(
      expect.objectContaining({
        method: "Input.dispatchKeyEvent",
        params: expect.objectContaining({
          type: "keyDown",
          key: "r",
          modifiers: 2,
        }),
      }),
    );
    expect(prevented).not.toHaveBeenCalled();
  });

  it("leaves the person's key to the menu while an agent's key command is out", async () => {
    const harness = createHarness();
    const { capability, view } = await attach(harness);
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
