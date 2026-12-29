import type {
  BrowserWindowConstructorOptions,
  KeyboardInputEvent,
  NativeImage,
  MouseInputEvent,
  WebContents,
  WebFrameMain,
} from "electron";
import type {
  BrowserCdpCommand,
  BrowserCdpTarget,
  BrowserSessionProfileKind,
  BrowserStorageState,
} from "@traycer/protocol/host/browser/contracts";
import type {
  BrowserViewNativeTabCapability,
  BrowserViewNativeTabKey,
  BrowserViewNativeTabStatusChange,
} from "@traycer-clients/shared/platform/browser-view";
import type { BrowserStorageSession } from "./storage/browser-storage-state";

/** A tab's status as main's own streams hear it. */
export interface BrowserViewNativeTabReading extends BrowserViewNativeTabStatusChange {
  /** The person gave the page input in the last minute (`electronTabState`). */
  readonly inUse: boolean;
}

/**
 * One `createElectronTab` frame on its way into the native manager.
 *
 * MAIN-side only, and that is the point (H10): the frame is consumed by the
 * process that owns the jar, so the seed never crosses an IPC boundary and no
 * renderer can inject one. Every check the seed goes through - domain
 * re-derivation against the tab's own origin, expiry, the bound, the ledger
 * gate, the serializer - is unchanged (H05 item 1).
 */
export interface BrowserViewEnsureTab extends BrowserViewNativeTabKey {
  readonly requestedUrl: string;
  /**
   * Which jar the guest is born into. It travels from the host's
   * `createElectronTab` frame; `isolated` selects the session's own in-memory
   * partition and never carries a seed.
   */
  readonly profile: BrowserSessionProfileKind;
  /**
   * True only when the `createElectronTab` frame arrived on a stream to a
   * remote home computer. Decided by main from its own directory resolution,
   * never from a host-sent field, and determines whether the guest lands in
   * `rt-1`'s remote partition rather than local `primary`/`isolated`.
   */
  readonly remoteRoute: boolean;
  readonly seedStorageState: BrowserViewSeed | null;
  /**
   * The live stream incarnation the `createElectronTab` frame arrived on - the
   * SAME provenance `primaryProfileObserved` carries, and for the same reason:
   * the seed is a host->jar write, so it is priced against the connection that
   * sent it (the forget ledger's per-connection ack watermark and the observed
   * rate budget both key on this). Null off-connection, which fails the ledger
   * gate closed.
   */
  readonly connectionId: string | null;
}

/**
 * Asks the stream that holds `tab` for the saved logins of an address the
 * person typed in it. `null` when it is not that stream's tab, or its home
 * gives none this way; the promise answers `null` when nothing came.
 */
export type BrowserViewTypedAddressLogins = (
  tab: BrowserViewNativeTabCapability,
  url: string,
) => Promise<BrowserViewEnsureTab | null> | null;

/**
 * A home's sign-ins for one tab, and the forget-ledger revision the
 * connection it came on had acked when the `createElectronTab` frame
 * arrived. The home built the seed before it pruned anything above that, so
 * the seed lands nothing for a site forgotten above it, whatever that
 * connection acks while the tab is being placed.
 */
export interface BrowserViewSeed extends BrowserStorageState {
  readonly forgetLedgerAcked: number;
  /** Held to when the seed is bound for this desktop's own jar. */
  readonly primaryJar: BrowserViewPrimaryJarGate;
  /** `null` for a seed bound anywhere but a personal home's partition. */
  readonly homePartition: BrowserViewHomePartitionGate | null;
}

/**
 * What this desktop had removed from its own jar as a home's write to it
 * arrived: a tab's seed, or an observed sign-in. The home built the write
 * from its copy of the jar, so it lands nothing for a site removed above
 * this.
 */
export interface BrowserViewPrimaryJarGate {
  /**
   * The account the home's stream was opened for: the write lands only while
   * this jar is that account's.
   */
  readonly userId: string | null;
  /**
   * The sites with a removal the home had not answered on this connection.
   * `null` from a home below `browser.sessions@2.7`, which answers none.
   */
  readonly unansweredRemovalSites: readonly string[] | null;
  /**
   * The sites with a removal the jar had performed but not yet sent the
   * home, which therefore cannot have heard it: held like an unanswered one.
   */
  readonly unsentRemovalSites: readonly string[];
  /** The count of removals the jar had performed, so a later one is seen. */
  readonly removalGeneration: number;
}

/**
 * What this desktop had removed from a home's partition, as the create for a
 * tab drawn in it arrived. The seed is what the home's slice held when it
 * built the create, so it lands nothing for a site removed above this.
 */
export interface BrowserViewHomePartitionGate {
  readonly userId: string;
  /** A Remove all the home had not answered. */
  readonly forgetUnanswered: boolean;
  readonly forgetEpoch: number;
  /**
   * The sites with a removal the home had not answered on this connection.
   * `null` from a home below `browser.sessions@2.7`, which answers none.
   */
  readonly unansweredRemovalSites: readonly string[] | null;
  /**
   * The sites with a removal from the partition not yet sent the home,
   * which therefore cannot have heard it: held like an unanswered one.
   */
  readonly unsentRemovalSites: readonly string[];
  /** The count of one-site removals, so a later one is seen. */
  readonly removalGeneration: number;
}

/**
 * A release for a guest this stream holds no birth for: one a stream restart
 * forgot, or one a restarted host cannot name. `registrationId` is the exact
 * incarnation, or `null` for whichever guest holds the key, which spares a
 * guest born or restored on `connectionId`.
 */
export interface BrowserSessionReleaseRequest {
  readonly profile: BrowserSessionProfileKind;
  readonly sessionId: string;
  readonly partition: string;
}

export interface BrowserViewOrphanTabRelease extends BrowserViewNativeTabKey {
  readonly registrationId: string | null;
  readonly connectionId: string | null;
}

export interface BrowserViewElectronTabCdpDispatch extends BrowserViewNativeTabCapability {
  readonly target: BrowserCdpTarget;
  readonly command: BrowserCdpCommand;
  /** Whether its host sends two fingers that move together in one step. */
  readonly sendsFingerPairs: boolean;
  /**
   * For an input command: why it may no longer be sent, or `null`. Read in
   * the same step that sends it, after every wait before that.
   */
  readonly refusal: () => string | null;
}

/**
 * A live guest whose lifecycle just moved from the window that held it to the
 * window that ensured it - the desktop half of "Show here".
 *
 * MAIN-side only, deliberately: the window that LOST the tab still holds an
 * accepted birth for it, and nothing else retires one (the move sends no
 * `releaseElectronTab`, and the rollback path returns early for an accepted
 * birth). That window's `ElectronTabs` is a main-process object, so this
 * reaches it directly rather than through a renderer event - and its
 * `retireBirth` already emits `tabReleased`, which is how the renderer's
 * binding directory hears about it.
 *
 * `previousRegistrationId` is the incarnation the OLD window knows the guest
 * by; the transfer minted a new one, so it is also the id every stale
 * capability in that window now quotes.
 */
export interface BrowserViewNativeTabTransfer {
  readonly key: BrowserViewNativeTabKey;
  readonly previousRegistrationId: string;
  readonly toWindowId: string;
}

export interface BrowserViewDebugger {
  isAttached(): boolean;
  attach(protocolVersion: string): void;
  detach(): void;
  sendCommand(
    method: string,
    commandParams: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown>;
  on(event: string, listener: (...args: unknown[]) => void): void;
  off(event: string, listener: (...args: unknown[]) => void): void;
}

export interface BrowserViewNavigationHistory {
  canGoBack(): boolean;
  canGoForward(): boolean;
  clear(): void;
  goBack(): void;
  goForward(): void;
}

interface BrowserViewOpenDevToolsOptions {
  readonly mode: "detach";
  readonly activate: boolean;
  readonly title: string;
}

interface BrowserViewFindInPageOptions {
  readonly forward: boolean;
  readonly findNext: boolean;
  readonly matchCase: boolean;
}

export interface BrowserViewWindowOpenDetails {
  readonly url: string;
  readonly frameName: string;
  readonly features: string;
  readonly disposition: string;
}

/**
 * The window-open options Electron hands to a {@link WindowOpenHandlerResponse}
 * `createWindow` callback. `webContents` is the popup contents Chromium has
 * already created for a scripted `window.open`; it is present at runtime but
 * absent from the published `electron.d.ts`, so it is re-declared here. It is
 * optional because Chromium omits it for the dispositions that never reach the
 * allow path (Cmd/Ctrl-click), and keeping it optional is what lets this stay
 * assignable to Electron's own `createWindow(options)` parameter.
 */
export interface BrowserViewPopupCreateWindowOptions extends BrowserWindowConstructorOptions {
  readonly webContents?: WebContents;
}

export type BrowserViewWindowOpenResult =
  | { readonly action: "deny" }
  | {
      readonly action: "allow";
      readonly overrideBrowserWindowOptions: BrowserWindowConstructorOptions;
      readonly outlivesOpener: boolean;
      /**
       * Called instead of `new BrowserWindow` so the popup ADOPTS the contents
       * Chromium pre-created (`options.webContents`). Adopting them - rather
       * than constructing fresh contents - is what preserves `window.opener`
       * and the inherited session that OAuth/SSO popups relay their params
       * through, and it is why `did-create-window` is not emitted for these
       * windows. Returns the adopted contents, as Electron's contract requires.
       */
      readonly createWindow: (
        options: BrowserViewPopupCreateWindowOptions,
      ) => WebContents;
    };

export interface BrowserViewCropRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface BrowserViewWebSource {
  readonly code: string;
}

export interface BrowserViewCaptureOptions {
  /**
   * Copies a hidden page without making it visible for the copy. A visible
   * copy counts the page as captured until it completes, and keeps it awake
   * for as long as a copy that never gets a frame is pending.
   */
  readonly stayHidden: boolean;
}

export interface BrowserViewCapturedImage {
  resize?: NativeImage["resize"];
  getSize(): { readonly width: number; readonly height: number };
  toJPEG(quality: number): Uint8Array;
  toDataURL(): string;
  isEmpty(): boolean;
  crop(rect: BrowserViewCropRect): BrowserViewCapturedImage;
  toPNG(): Uint8Array;
}

interface BrowserViewDevToolsWebContents {
  readonly id: number;
}

export interface BrowserViewDevToolsWindow {
  readonly webContents: BrowserViewDevToolsWebContents;
  isDestroyed(): boolean;
  destroy(): void;
}

export interface BrowserViewPopupWebContents {
  readonly id: number;
  once(event: "destroyed", listener: () => void): void;
  setWindowOpenHandler(
    handler: (
      details: BrowserViewWindowOpenDetails,
    ) => BrowserViewWindowOpenResult,
  ): void;
  on: NodeJS.EventEmitter["on"];
  off: NodeJS.EventEmitter["off"];
}

export interface BrowserViewPopupWindow {
  readonly webContents: BrowserViewPopupWebContents;
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  close(): void;
  on(event: "closed", listener: () => void): void;
  off(event: "closed", listener: () => void): void;
}

/**
 * A frame as Chromium names the document host it has now: the ids its
 * navigation events report.
 */
export interface BrowserViewFrame {
  readonly processId: number;
  readonly routingId: number;
}

/** The frame holding focus, as Electron's `WebFrameMain` reads it. */
export interface BrowserViewFocusedFrame extends BrowserViewFrame {
  /** True once its renderer is gone; its ids then throw. */
  isDestroyed(): boolean;
}

export interface BrowserViewZoomLockTarget {
  setVisualZoomLevelLimits(
    minimumLevel: number,
    maximumLevel: number,
  ): Promise<void>;
}

export interface BrowserViewWebContents {
  readonly id: number;
  readonly session: BrowserStorageSession;
  readonly debugger: BrowserViewDebugger;
  /** Set only while this guest holds its window's keyboard focus. */
  readonly focusedFrame: BrowserViewFocusedFrame | null;
  readonly mainFrame?: WebFrameMain | null;
  /** The page of the window that shows this guest. */
  readonly hostWebContents?: object | null;
  readonly navigationHistory: BrowserViewNavigationHistory | undefined;
  /** Whether a key the page leaves runs the window's menu items: Electron's. */
  setIgnoreMenuShortcuts(ignore: boolean): void;
  loadURL(url: string): Promise<unknown>;
  executeJavaScript(script: string, userGesture: boolean): Promise<unknown>;
  /** Sends an event to the page itself, never to a page embedded in it. */
  sendInputEvent(input: MouseInputEvent | KeyboardInputEvent): void;
  /** Runs in a world of its own: page scripts cannot see or replace its globals. */
  executeJavaScriptInIsolatedWorld(
    worldId: number,
    scripts: readonly BrowserViewWebSource[],
    userGesture: boolean,
  ): Promise<unknown>;
  /** `undefined` copies the whole view. */
  capturePage(
    rect: BrowserViewCropRect | undefined,
    options: BrowserViewCaptureOptions,
  ): Promise<BrowserViewCapturedImage>;
  getURL(): string;
  getTitle(): string;
  isDestroyed(): boolean;
  close(): void;
  reload(): void;
  reloadIgnoringCache(): void;
  /** Cancels any pending navigation, without touching the committed page. */
  stop(): void;
  findInPage(text: string, options: BrowserViewFindInPageOptions): number;
  stopFindInPage(action: "clearSelection"): void;
  getZoomFactor(): number;
  setZoomFactor(factor: number): void;
  setVisualZoomLevelLimits(
    minimumLevel: number,
    maximumLevel: number,
  ): Promise<void>;
  invalidate(): void;
  setBackgroundThrottling(allowed: boolean): void;
  setDevToolsWebContents(webContents: BrowserViewDevToolsWebContents): void;
  openDevTools(options: BrowserViewOpenDevToolsOptions): void;
  setWindowOpenHandler(
    handler: (
      details: BrowserViewWindowOpenDetails,
    ) => BrowserViewWindowOpenResult,
  ): void;
  on: NodeJS.EventEmitter["on"];
  off: NodeJS.EventEmitter["off"];
}

/**
 * Main-owned mint of a renderer `<webview>` guest.
 * `onAttached` runs seed/CDP while the request gate is still up.
 * The mint's `ready` Promise settles after that gate is disposed, or
 * rejects on timeout/terminal drop. It is not a renderer payload.
 */
export interface BrowserViewGuestAttachRequest {
  readonly partition: string;
  readonly onAttached: (guest: BrowserViewWebContents) => Promise<void>;
}

export interface BrowserViewGuestAttachResult {
  readonly registrationId: string;
  readonly ready: Promise<void>;
}

export type BrowserViewInputModifier = "meta" | "control" | "shift" | "alt";

export interface BrowserViewHostWebContents {
  on: NodeJS.EventEmitter["on"];
  off: NodeJS.EventEmitter["off"];
  /**
   * Move OS keyboard focus off a focused guest and onto the host renderer.
   * Focusing a host DOM element is not enough by itself - the caret would
   * render while keystrokes still went to the guest `webContents`.
   */
  focus(): void;
  sendInputEvent(event: {
    readonly type: "keyDown";
    readonly keyCode: string;
    readonly modifiers?: BrowserViewInputModifier[];
  }): void;
}

export interface BrowserViewWindow {
  readonly webContents: BrowserViewHostWebContents | null;
  isDestroyed(): boolean;
}
