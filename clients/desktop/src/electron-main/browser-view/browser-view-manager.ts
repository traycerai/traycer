import {
  connectorGuestAction,
  CONNECTOR_GUEST_REFUSAL,
  guestVisibleUrl,
} from "@traycer/protocol/host/browser/connector-guest-policy";
import {
  compareNativePicture,
  type NativePictureCheck,
} from "./manager/native-picture";
import { observeEmbedResize, resizeTarget } from "./manager/resized-embeds";
import { config } from "../../config";
import { createHash } from "node:crypto";
import { inheritInputDeadline } from "./manager/browser-input-turn";
import type { BrowserWindowConstructorOptions, Point } from "electron";
import type {
  BrowserResizedEmbeds,
  BrowserCdpCommand,
  BrowserCdpResult,
  BrowserStorageState,
  BrowserViewportGeometry,
} from "@traycer/protocol/host/browser/contracts";
import type { NativeCaptureDrawSignal } from "./capture/cdp-screencast-source";
import { dispatchPageClick } from "./manager/long-press-context-click";
import type { NativeCaptureSource } from "./capture/native-capture-source";
import type { RelayedDialog } from "./capture/native-dialog-relay";
import { RunnerHostEvent } from "../../ipc-contracts/ipc-channels";
import { BROWSER_VIEW_CERTIFICATE_ERROR_REASON } from "@traycer-clients/shared/platform/browser-view";
import type {
  BrowserViewAttachSurface,
  BrowserViewCapturePageResult,
  BrowserViewCertificateErrorChange,
  BrowserViewDetachSurface,
  BrowserViewNativeTabStatusChange,
  BrowserViewStatus,
  BrowserViewElectronTabControl,
  BrowserViewElectronTabControlOrigin,
  BrowserViewGuestHeldInputReport,
  BrowserViewPagePromptAnswer,
  BrowserViewPasskeyPickerAnswer,
  BrowserViewElectronViewport,
  BrowserViewNativeTabCapability,
  BrowserViewTileKey,
  PipCaptureStartInput,
} from "@traycer-clients/shared/platform/browser-view";
import type { PipCaptureIpcPayload } from "../../ipc-contracts/pip-capture-types";
import { NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE } from "@traycer/protocol/host/browser/cdp-contracts";
import { READ_TAP_TEXT_FOCUS } from "@traycer/protocol/host/browser/document-observer";
import { registrableDomainForUrl } from "@traycer/protocol/host/browser/registrable-domain";
import { noteHeldGuestFocus } from "../app/held-guest-focus";
import { notifyNativeTabClosedObserver } from "./native-tab-close-observer";
import { describeLogError, log } from "../app/logger";
import {
  isAllowedGuestNavigationUrl,
  isAllowedHostInitiatedNavigationUrl,
  traceRefusedGuestNavigation,
} from "./browser-guest-navigation";
import type {
  BrowserSessionCertificateErrorChange,
  BrowserSessionDownloadChange,
  BrowserSessionPasskeyRequest,
  BrowserSessionProfile,
} from "./browser-session";
import type {
  BrowserSessionReleaseRequest,
  BrowserViewCapturedImage,
  BrowserViewElectronTabCdpDispatch,
  BrowserViewEnsureTab,
  BrowserViewGuestAttachRequest,
  BrowserViewGuestAttachResult,
  BrowserViewDevToolsWindow,
  BrowserViewNativeTabReading,
  BrowserViewNativeTabTransfer,
  BrowserViewNavigationHistory,
  BrowserViewOrphanTabRelease,
  BrowserViewPopupCreateWindowOptions,
  BrowserViewPopupWebContents,
  BrowserViewPopupWindow,
  BrowserViewTypedAddressLogins,
  BrowserViewWebContents,
  BrowserViewWindow,
} from "./browser-view-port";
import {
  BrowserViewAgentFocus,
  isBrowserCdpInputCommand,
  type BrowserCdpInputCommand,
  type BrowserViewFocusWindow,
} from "./manager/browser-view-agent-focus";
import { BrowserViewAnnotationHost } from "./manager/browser-view-annotation-host";
import {
  BrowserViewChords,
  type HostPlatform,
} from "./manager/browser-view-chords";
import {
  isEntryViewed,
  requireSurface,
  toTileKey,
  type BrowserViewEntry,
  type BrowserViewSend,
} from "./manager/browser-view-entry";
import {
  BrowserViewEntryFactory,
  steppedZoom,
} from "./manager/browser-view-entry-factory";
import {
  BrowserViewUserActivation,
  cdpCommandDrivesGuest,
} from "./manager/browser-view-user-activation";
import { BrowserViewPageUse } from "./manager/browser-view-page-use";
import { noteSiteUsed } from "./storage/site-use";
import {
  BrowserViewEntryRegistry,
  browserViewSurfaceKey as entryKeyId,
  nativeBrowserSessionKey as nativeSessionKey,
  nativeBrowserViewGuestKey as nativeGuestKey,
  type BrowserViewEntryKey,
} from "./manager/browser-view-entry-registry";
import { BrowserViewFind } from "./manager/browser-view-find";
import { BrowserViewDrawHolds } from "./manager/browser-view-draw-holds";
import { BrowserViewPipCapture } from "./manager/browser-view-pip-capture";
import { BrowserViewGuestThrottling } from "./manager/browser-view-guest-throttling";
import { BrowserViewGuestDrawingHolds } from "./manager/browser-view-guest-drawing";
import {
  BrowserViewGuestRest,
  type BrowserViewGuestReset,
} from "./manager/browser-view-guest-rest";
import { BrowserViewPagePrompts } from "./manager/browser-view-page-prompts";
import { BrowserViewPasskeyPickers } from "./manager/browser-view-passkey-pickers";
import {
  isRemotePartitionSession,
  mayBeSignedByPartitionsMachine,
} from "./remote-network/remote-networks";
import {
  BrowserViewNativeCapture,
  type BrowserViewDesktopInput,
  type BrowserViewNativeDialogEvent,
  type BrowserViewNativeTakeover,
} from "./manager/browser-view-native-capture";
import { BrowserViewPopups } from "./manager/browser-view-popups";
import { BrowserViewProvisioning } from "./manager/browser-view-provisioning";
import { BrowserViewWindowAttachment } from "./manager/browser-view-window-attachment";
import type { BrowserDebugSession } from "./debug/browser-debug-session";
import { BrowserViewDebugSessions } from "./manager/debug-session-for";
import { BrowserViewViewport } from "./manager/browser-view-viewport";

const DEVTOOLS_TITLE = "Traycer Browser DevTools";
/** What `Page.captureScreenshot` encodes a JPEG at when no quality is given. */
const CDP_DEFAULT_JPEG_QUALITY = 80;

const GUEST_INPUT_EXPIRED_MESSAGE =
  "The input was not sent: the tab did not draw in time.";

/**
 * Chromium queues a pointer move or wheel for the guest's next frame and
 * answers the command only once that frame handles it; a press, a release, a
 * key and text are dispatched at once.
 */
function waitsForGuestFrame(command: BrowserCdpInputCommand): boolean {
  return (
    (command.kind === "cdpDispatchMouseEvent" ||
      command.kind === "cdpDispatchPointerEvent") &&
    (command.type === "mouseMoved" || command.type === "mouseWheel")
  );
}

type CaptureScreenshotCommand = Extract<
  BrowserCdpCommand,
  { kind: "cdpCaptureScreenshot" }
>;

function screenshotFailure(
  command: CaptureScreenshotCommand,
  message: string,
): BrowserCdpResult {
  return {
    kind: command.kind,
    ok: false,
    error: { kind: "cdp_error", message, code: null },
  };
}

function electronTabNotFound(
  input: BrowserViewElectronTabCdpDispatch,
): BrowserCdpResult {
  return {
    kind: input.command.kind,
    ok: false,
    error: {
      kind: "tab_not_found",
      message: `Electron browser tab ${input.tabId} incarnation is not available.`,
      code: null,
    },
  };
}

interface BrowserViewManagerOptions {
  readonly attachRendererGuest: (
    windowId: string,
    request: BrowserViewGuestAttachRequest,
  ) => BrowserViewGuestAttachResult;
  readonly releaseRendererGuest: (
    registrationId: string,
    windowId: string,
  ) => void;
  readonly getWindow: (windowId: string) => BrowserViewWindow | null;
  /** The same window, as the agent focus guard reads and drives it. */
  readonly getFocusWindow: (windowId: string) => BrowserViewFocusWindow | null;
  /** `isRemoteDebuggingOn` in `app/remote-debugging-port.ts`. */
  readonly isRemoteDebuggingOn: () => boolean;
  /**
   * Whether a host window is actually in front of a person: open, not hidden
   * to the tray and not minimized. A tile in a window that is not shown keeps
   * its surface and stays `viewed`, and nobody is looking at it.
   */
  readonly isWindowShown: (windowId: string) => boolean;
  /** Fires on every edge `isWindowShown` can change on. */
  readonly onWindowShownChange: (listener: () => void) => () => void;
  /**
   * Whether the screen is locked. A locked screen stops a window drawing, so
   * its guests cannot lay out a new viewport until it is unlocked, unless the
   * window is held drawing ({@link isWindowHeldDrawing}), which every viewport
   * change asks for.
   */
  readonly isScreenLocked: () => boolean;
  /** Whether something keeps the window drawing while unseen or locked. */
  readonly isWindowHeldDrawing: (windowId: string) => boolean;
  /** Keeps the window drawing while unseen or locked, until released. */
  readonly holdWindowDrawing: (windowId: string) => { release(): void };
  /** How a guest in this window is put back to sleep after a read. */
  readonly guestReset: (windowId: string) => BrowserViewGuestReset;
  /** Whether the machine can draw a captured guest at all right now. */
  readonly nativeCaptureDrawSignal: NativeCaptureDrawSignal;
  /** The desktop's own box for an alert or confirm, over the guest's window. */
  readonly presentNativeDialog: (
    windowId: string,
    dialog: RelayedDialog,
    signal: AbortSignal,
  ) => Promise<boolean>;
  /** Device pixels per CSS pixel of the display the window is on. */
  readonly displayScaleFactor: (windowId: string) => number;
  /** The zoom of the window's own page, which Electron gives its tabs too. */
  readonly windowZoom: (windowId: string) => number;
  readonly isWindowFocused: (windowId: string) => boolean;
  /** Where the system's mouse pointer is, in screen DIPs. */
  readonly pointerScreenPoint: () => Point;
  /** Where a point of a window's own page is on the screen; null once the window is gone. */
  readonly windowScreenPoint: (windowId: string, point: Point) => Point | null;
  readonly createPopupWindowOptions: () => BrowserWindowConstructorOptions;
  readonly createPopupWindow: (input: {
    readonly windowOptions: BrowserWindowConstructorOptions;
    readonly createWindowOptions: BrowserViewPopupCreateWindowOptions;
  }) => BrowserViewPopupWindow;
  readonly createDevToolsWindow: (
    windowId: string,
  ) => BrowserViewDevToolsWindow;
  readonly registerPopupWebContents: (
    webContents: BrowserViewPopupWebContents,
  ) => void;
  readonly onDownloadChange: (
    listener: (change: BrowserSessionDownloadChange) => void,
  ) => () => void;
  readonly onCertificateError: (
    listener: (change: BrowserSessionCertificateErrorChange) => void,
  ) => () => void;
  readonly onPasskeyRequest: (
    listener: (request: BrowserSessionPasskeyRequest) => boolean,
  ) => () => void;
  readonly onWindowChange: (listener: () => void) => () => void;
  /**
   * A tab whose page crashed is coming back: Reload or an address reached
   * it, or a tile showed it again. The crash closed its guest, so its home is
   * told (`replaced`) and places the tab again in a new guest.
   */
  readonly onCrashedGuestReplaced: (
    capability: BrowserViewNativeTabCapability,
  ) => void;
  /**
   * This desktop's local host id, read at navigate time. `file:` is only
   * honored for a tab whose owning host IS this desktop (co-located); a remote
   * host's tab is held to the narrower http/https/about:blank set, so a
   * non-co-located host can never make this machine read a local file.
   */
  readonly localHostId: () => string | null;
  readonly notifyHostWindowRendererReset: (windowId: string) => void;
  readonly send: BrowserViewSend;
  /**
   * Applies the host's storage seed for one guest. Takes the whole ensure-tab
   * input rather than just the state, because the write is validated against
   * the tab's OWN origin and attributed to the host that asked for it.
   *
   * Answers the part of the seed the JAR does not hold - the localStorage the
   * caller may install as a document script - narrowed to what survived that
   * validation, or `null` when nothing may be seeded at all.
   *
   * `isWanted` is asked as the write's turn in the jar comes: the person can
   * have left the page the seed is for while it queued.
   */
  readonly seedStorageState: (
    input: BrowserViewEnsureTab,
    webContents: BrowserViewWebContents,
    isWanted: () => boolean,
  ) => Promise<BrowserStorageState | null>;
  /**
   * Whether the seed's site was removed from the tab's jar after the seed was
   * taken: its localStorage script would then write back storage the person
   * cleared, so it is dropped before the tab's first navigation.
   */
  readonly seedIsStale: (
    input: BrowserViewEnsureTab,
    webContents: BrowserViewWebContents,
  ) => boolean;
  /**
   * Subscribes to every removal of a site this desktop makes, in its own jar
   * or a home's partition, a Remove all included: a seed's script still
   * installed while its page loads is asked `seedIsStale` again on each.
   */
  readonly subscribeSiteRemovals: (listener: () => void) => () => void;
  readonly observePrimaryProfileOrigin: (
    url: string,
    webContents: BrowserViewWebContents,
    profile: BrowserSessionProfile,
  ) => void;
  /**
   * Drops an isolated session's partition once its last native tab is gone.
   * Only ever called with `profile: "isolated"`; the shared jars outlive
   * every guest.
   *
   * `void` rather than a promise, and that is not an oversight: the clear only
   * STARTS here, and the step that must not run before it finishes is a later
   * guest birth into the same partition, which is nowhere near this call.
   * `browser-session.ts` publishes the in-flight clear per partition and
   * provisioning waits on it there - see `pendingBrowserViewPartitionRelease`.
   */
  readonly resolvePartition: (
    input: BrowserViewEnsureTab,
  ) => string | Promise<string>;
  readonly releaseSessionStorage: (
    request: BrowserSessionReleaseRequest,
  ) => void;
  /**
   * Flushes any pending remote-partition cookie observer window when the last
   * live guest tab using `partition` closes.
   */
  readonly onPartitionLastTabClosed: (partition: string) => Promise<void>;
  /**
   * Whether a `primary` guest's partition is still the one the saved-logins
   * pref names for it. A guest born just before saving was turned on or off
   * is on the other jar, and is closed when its home accepts it rather than
   * started there (see {@link BrowserViewManager.acceptTab}).
   */
  readonly isCurrentPrimaryPartition: (partition: string) => boolean;
  /** Platform used to resolve reserved chords (BT-301). */
  readonly hostPlatform: HostPlatform;
}

/**
 * Coordinates the browser-view modules: it owns surface binding, the control
 * dispatch the renderer drives, page/debug capture, status emission and
 * teardown. Guest birth lives in `manager/browser-view-provisioning`, host
 * window lifecycle in `manager/browser-view-window-attachment`, and guest
 * event wiring in `manager/browser-view-entry-factory`.
 */
export class BrowserViewManager {
  private readonly createDevToolsWindow: (
    windowId: string,
  ) => BrowserViewDevToolsWindow;
  private readonly send: BrowserViewSend;
  private readonly releaseRendererGuest: (
    registrationId: string,
    windowId: string,
  ) => void;
  private readonly releaseSessionStorage: (
    request: BrowserSessionReleaseRequest,
  ) => void;
  private readonly onPartitionLastTabClosed: (
    partition: string,
  ) => Promise<void>;
  private readonly isCurrentPrimaryPartition: (partition: string) => boolean;
  /**
   * Isolated sessions whose partition has been released and that have had no
   * guest born since. Two paths can decide "the last guest is gone" for one
   * session - a guest's own failed birth, and the replacement that guest was
   * meant to succeed - and the partition is released once, not once each.
   */
  private readonly releasedIsolatedSessionKeys = new Set<string>();
  private readonly localHostId: () => string | null;
  private readonly onCrashedGuestReplaced: (
    capability: BrowserViewNativeTabCapability,
  ) => void;
  /**
   * Accepted guests whose page crashed, by guest key, and whether a tile had
   * shown each before it crashed. Nothing brings one back on its own, so a
   * page that keeps crashing cannot loop; see `reviveCrashedGuest`.
   */
  private readonly crashedGuests = new Map<string, CrashedGuest>();
  /** Guests a tile has shown: a surface was bound to them at least once. */
  private readonly shownGuests = new WeakSet<BrowserViewEntry>();
  /** The address a revived tab's next guest opens instead of its home's. */
  private readonly revivalUrls = new Map<string, string>();
  private readonly offWindowChange: () => void;
  private readonly offWindowShownChange: () => void;
  /** The opener tile of each popup download still in flight, by download id. */
  private readonly popupDownloadSurfaces = new Map<
    string,
    BrowserViewEntryKey
  >();
  private readonly isWindowShown: (windowId: string) => boolean;
  private readonly offDownloadChange: () => void;
  private readonly offCertificateError: () => void;
  private readonly offPasskeyRequest: () => void;
  private readonly entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
  private readonly nativeTabStatusListeners = new Set<
    (reading: BrowserViewNativeTabReading) => void
  >();
  private readonly nativeTabTransferListeners = new Set<
    (transfer: BrowserViewNativeTabTransfer) => void
  >();
  /** The attempt of each tab whose typed address waits for its logins. */
  private readonly attemptsAwaitingLogins = new WeakMap<
    BrowserViewEntry,
    number
  >();
  private readonly typedAddressLoginSources =
    new Set<BrowserViewTypedAddressLogins>();
  private readonly seedStorageState: BrowserViewManagerOptions["seedStorageState"];
  private readonly popups: BrowserViewPopups;
  private readonly debugSessions: BrowserViewDebugSessions;
  private readonly entryFactory: BrowserViewEntryFactory;
  private readonly userActivation: BrowserViewUserActivation;
  private readonly pageUse: BrowserViewPageUse;
  private readonly provisioning: BrowserViewProvisioning;
  // Collaborators are part of the manager's public surface: the IPC layer
  // calls them directly (`manager.find.find(...)`) rather than through
  // pass-through methods that add no policy.
  readonly windows: BrowserViewWindowAttachment;
  readonly annotations: BrowserViewAnnotationHost;
  readonly find: BrowserViewFind;
  readonly chords: BrowserViewChords;
  readonly pip: BrowserViewPipCapture;
  readonly viewport: BrowserViewViewport;
  readonly drawHolds: BrowserViewDrawHolds;
  readonly agentFocus: BrowserViewAgentFocus;
  private readonly guestThrottling = new BrowserViewGuestThrottling();
  private readonly guestDrawing: BrowserViewGuestDrawingHolds;
  private readonly pagePrompts: BrowserViewPagePrompts;
  private readonly passkeyPickers: BrowserViewPasskeyPickers;
  private readonly nativeCapture: BrowserViewNativeCapture;

  constructor(options: BrowserViewManagerOptions) {
    this.userActivation = new BrowserViewUserActivation(
      () => performance.now(),
      options.isRemoteDebuggingOn,
    );
    this.pageUse = new BrowserViewPageUse((entry) => {
      this.emitStatus(entry);
    });
    this.createDevToolsWindow = options.createDevToolsWindow;
    this.send = options.send;
    this.releaseRendererGuest = options.releaseRendererGuest;
    this.releaseSessionStorage = options.releaseSessionStorage;
    this.onPartitionLastTabClosed = options.onPartitionLastTabClosed;
    this.isCurrentPrimaryPartition = options.isCurrentPrimaryPartition;
    this.localHostId = options.localHostId;
    this.onCrashedGuestReplaced = options.onCrashedGuestReplaced;
    this.isWindowShown = options.isWindowShown;
    this.debugSessions = new BrowserViewDebugSessions({
      onDetached: (entry, webContentsId, reason) => {
        this.handleDebugSessionDetached(entry, webContentsId, reason);
      },
      isOnScreen: (entry) => this.isEntryOnScreen(entry),
      isPageChanging: (entry) => this.nativeCapture.isPageChanging(entry),
    });
    this.drawHolds = new BrowserViewDrawHolds(options.send);
    // The window the <webview> is mounted in, which a surface move leaves in
    // place; its compositor is the one that has to keep drawing.
    const holdWindowDrawing = (entry: BrowserViewEntry): { release(): void } =>
      options.holdWindowDrawing(entry.identity.lifecycleWindowId);
    const guestRest = new BrowserViewGuestRest({
      drawHolds: this.drawHolds,
      throttling: this.guestThrottling,
      holdWindowDrawing,
      pickReset: (entry) =>
        options.guestReset(entry.identity.lifecycleWindowId),
    });
    this.guestDrawing = new BrowserViewGuestDrawingHolds({
      drawHolds: this.drawHolds,
      throttling: this.guestThrottling,
      holdWindowDrawing,
      now: () => performance.now(),
      rest: guestRest,
    });
    this.pagePrompts = new BrowserViewPagePrompts(options.send);
    this.passkeyPickers = new BrowserViewPasskeyPickers(options.send);
    this.nativeCapture = new BrowserViewNativeCapture({
      debugSessions: this.debugSessions,
      drawing: this.guestDrawing,
      drawSignal: options.nativeCaptureDrawSignal,
      dialogInputHeldChanged: (entry, held) => {
        this.send(
          entry.identity.lifecycleWindowId,
          RunnerHostEvent.browserViewGuestInputHeld,
          { registrationId: entry.identity.registrationId, held },
        );
      },
      presentDialog: async (entry, dialog, signal) =>
        dialog.type === "prompt"
          ? this.pagePrompts.present(entry, dialog, signal)
          : {
              accepted: await options.presentNativeDialog(
                entry.surface?.windowId ?? entry.identity.lifecycleWindowId,
                dialog,
                signal,
              ),
              userInput: "",
            },
      devicePixelRatio: (entry) =>
        this.viewport.effectiveDevicePixelRatio(
          entry,
          options.displayScaleFactor(
            entry.surface?.windowId ?? entry.identity.lifecycleWindowId,
          ),
        ),
      pageZoom: (entry) => this.viewport.effectiveSurfaceScale(entry),
      landedSize: (entry) => this.viewport.landedSize(entry),
      isRescaling: (entry) => this.viewport.isRescaling(entry),
      triggerLongPressContextMenu: async (
        entry,
        clientX,
        clientY,
        issuedAt,
        refusal,
      ) => {
        if (!this.entries.isCurrent(entry) || entry.webContents.isDestroyed()) {
          return;
        }
        const debugSession = this.debugSessions.ensure(entry);
        const suppressNativePopup = (event: unknown): void => {
          if (
            typeof event === "object" &&
            event !== null &&
            "preventDefault" in event &&
            typeof event.preventDefault === "function"
          ) {
            event.preventDefault();
          }
        };
        entry.webContents.on("context-menu", suppressNativePopup);
        try {
          await this.clickPage(
            entry,
            debugSession,
            "right",
            clientX,
            clientY,
            issuedAt,
            refusal,
          );
        } finally {
          if (!entry.webContents.isDestroyed()) {
            entry.webContents.off("context-menu", suppressNativePopup);
          }
        }
      },
      now: Date.now,
    });
    this.agentFocus = new BrowserViewAgentFocus({
      entries: this.entries,
      debugSessions: this.debugSessions,
      getWindow: options.getFocusWindow,
      isRemoteDebuggingOn: options.isRemoteDebuggingOn,
      send: options.send,
    });
    this.annotations = new BrowserViewAnnotationHost({
      entries: this.entries,
      send: options.send,
      debugSessions: this.debugSessions,
      drawHolds: this.drawHolds,
    });
    this.viewport = new BrowserViewViewport(
      this.entries,
      this.annotations,
      this.drawHolds,
      options.send,
      options.isScreenLocked,
      options.isWindowHeldDrawing,
      options.holdWindowDrawing,
    );
    this.viewport.configurePhoneDensity({
      ensureDebugSession: (entry) => this.debugSessions.ensure(entry),
      displayScaleFactor: options.displayScaleFactor,
      windowZoom: options.windowZoom,
      isWindowFocused: options.isWindowFocused,
      windowPage: (windowId) =>
        options.getFocusWindow(windowId)?.webContents ?? null,
      pointerScreenPoint: options.pointerScreenPoint,
      windowScreenPoint: options.windowScreenPoint,
      onRescaled: (entry) => {
        this.nativeCapture.observeRescaled(entry);
      },
      onLayoutLost: (entry) => {
        this.nativeCapture.observeLayoutLost(entry);
      },
      onPressDropped: (entry) => {
        this.observePersonInput(entry, "press");
        this.observePersonInput(entry, "release");
      },
    });
    this.viewport.attachDebugSessions(this.debugSessions);
    this.viewport.configureEmbedderZoomLock(
      (windowId) => options.getFocusWindow(windowId)?.webContents ?? null,
    );
    this.find = new BrowserViewFind({
      entries: this.entries,
      send: options.send,
    });
    this.chords = new BrowserViewChords({
      getWindow: options.getWindow,
      hostPlatform: options.hostPlatform,
      send: options.send,
    });
    this.windows = new BrowserViewWindowAttachment({
      entries: this.entries,
      getWindow: options.getWindow,
      annotations: this.annotations,
      notifyHostWindowRendererReset: options.notifyHostWindowRendererReset,
      emitStatus: (entry) => {
        this.emitStatus(entry);
      },
      closeEntry: (entry) => {
        void this.closeEntry(entry);
      },
    });
    this.pip = new BrowserViewPipCapture(
      this.drawHolds,
      this.guestThrottling,
      guestRest,
    );
    this.nativeCapture.onInteraction((entry) => {
      if (entry.surface === null) return;
      this.send(
        entry.surface.windowId,
        RunnerHostEvent.browserViewTileInteracted,
        toTileKey(entry.surface),
      );
    });
    this.popups = new BrowserViewPopups({
      reportConnectorRefusal: (entry) => {
        if (
          entry.internalNavigation ||
          entry.status === "dead" ||
          this.readLiveWebContents(entry) === null
        )
          return;
        this.nativeCapture.showConnectorRefusal(entry);
        if (entry.surface !== null)
          this.publishStatus(entry, "connector-refusal");
      },
      createPopupWindowOptions: options.createPopupWindowOptions,
      createPopupWindow: options.createPopupWindow,
      registerPopupWebContents: options.registerPopupWebContents,
      send: options.send,
    });
    this.entryFactory = new BrowserViewEntryFactory({
      entries: this.entries,
      throttling: this.guestThrottling,
      annotations: this.annotations,
      find: this.find,
      observeGuestMouse: (entry, mouse, sender) =>
        this.viewport.noteGuestMouse(entry, mouse, sender),
      takeGuestMouse: (entry, mouse, pressSender) =>
        this.viewport.takeGuestMouse(entry, mouse, pressSender),
      takeMisroutedPress: (entry, press) =>
        this.viewport.takeMisroutedPress(entry, press),
      findClosedFrames: (entry) => this.viewport.findClosedFrames(entry),
      popups: this.popups,
      chords: this.chords,
      observePrimaryProfileOrigin: options.observePrimaryProfileOrigin,
      setStatus: (entry, status, reason) => {
        this.setStatus(entry, status, reason);
      },
      emitStatus: (entry) => {
        this.emitStatus(entry);
      },
      requestZoom: (entry, factor) => {
        void this.trySetEntryZoom(entry, factor).catch((error: unknown) => {
          log.warn("[browser-view] page zoom failed", {
            error: describeLogError(error),
          });
        });
      },
      pageZoom: (entry) => this.viewport.pageZoom(entry),
      refreshViewport: (entry) => {
        void this.viewport
          .refreshAfterNavigation(entry)
          .then((zoomChanged) => {
            if (zoomChanged) this.emitStatus(entry);
          })
          .catch((error: unknown) => {
            log.warn(
              "[browser-view] viewport recovery after navigation failed",
              {
                error: describeLogError(error),
              },
            );
          });
      },
      agentFocus: this.agentFocus,
      emitFocus: (entry) => {
        if (entry.surface === null) return;
        if (this.agentFocus.suppressesTileFocus(entry)) return;
        this.send(
          entry.surface.windowId,
          RunnerHostEvent.browserViewTileFocused,
          toTileKey(entry.surface),
        );
      },
      closeEntry: (entry) => {
        void this.closeEntry(entry);
      },
      noteCrashedGuest: (entry) => {
        if (!entry.identity.lifecycle.accepted) return;
        this.crashedGuests.set(entry.guestKey, {
          capability: nativeCapabilityOf(entry),
          shown: this.shownGuests.has(entry),
        });
      },
      observeDesktopInput: (entry, trigger) => {
        this.observePersonInput(entry, trigger);
      },
      observeGuestTouch: (entry, type) =>
        this.viewport.observeGuestTouch(entry, type),
      observeGuestScroll: (entry, phase) => {
        this.nativeCapture.observeGuestScroll(entry, phase);
      },
      isRemoteDebuggingOn: options.isRemoteDebuggingOn,
      observeNavigation: (entry, event) => {
        this.viewport.abandonReadingPlace(entry);
        this.nativeCapture.observeNavigation(entry, event);
        if (event === "commit") this.viewport.noteDocumentReplaced(entry);
      },
      userActivation: this.userActivation,
    });
    this.seedStorageState = options.seedStorageState;
    this.provisioning = new BrowserViewProvisioning({
      entries: this.entries,
      windows: this.windows,
      debugSessions: this.debugSessions,
      resolvePartition: options.resolvePartition,
      createEntryFromWebContents: (
        requestedUrl,
        identity,
        profile,
        partition,
        webContents,
      ) => {
        // A new guest of a released isolated session starts that session's
        // partition over, so its own last close must release it again.
        this.releasedIsolatedSessionKeys.delete(nativeSessionKey(identity.key));
        const entry = this.entryFactory.createFromWebContents(
          requestedUrl,
          identity,
          profile,
          partition,
          webContents,
          options.getFocusWindow(identity.lifecycleWindowId),
        );
        this.nativeCapture.adopt(entry);
        return entry;
      },
      attachRendererGuest: options.attachRendererGuest,
      releaseRendererGuest: options.releaseRendererGuest,
      seedStorageState: options.seedStorageState,
      seedIsStale: options.seedIsStale,
      subscribeSiteRemovals: options.subscribeSiteRemovals,
      closeEntry: (entry) => this.closeEntry(entry),
      releaseIsolatedSessionStorage: (entry) => {
        this.releaseIsolatedSessionStorage(entry);
      },
      navigate: (entry, url) => this.navigate(entry, url, null),
      emitStatus: (entry) => {
        this.emitStatus(entry);
      },
      notifyNativeTabTransferred: (transfer) => {
        for (const listener of this.nativeTabTransferListeners) {
          listener(transfer);
        }
      },
    });
    this.offWindowChange = options.onWindowChange(() => {
      this.windows.reconcileBoundWindows();
    });
    // A window hidden to the tray or minimized changes no entry, so nothing
    // reaches `emitStatus`: the chooser interception follows the window here.
    this.offWindowShownChange = options.onWindowShownChange(() => {
      for (const entry of this.entries.guestValues()) {
        entry.debugSession?.syncFileChooserInterception();
      }
      this.viewport.refreshDisplayScale();
    });
    this.offDownloadChange = options.onDownloadChange((change) => {
      this.handleDownloadChange(change);
    });
    this.offCertificateError = options.onCertificateError((change) => {
      this.handleCertificateError(change);
    });
    this.offPasskeyRequest = options.onPasskeyRequest((request) => {
      const entry = this.findEntryByWebContentsId(request.webContentsId);
      // A popup, or a guest with no tile, has nowhere to show the card.
      if (entry === null || entry.surface === null) return false;
      return this.passkeyPickers.present(entry, request, request.choose);
    });
  }

  ensureTab(
    windowId: string,
    input: BrowserViewEnsureTab,
  ): Promise<BrowserViewNativeTabCapability> {
    // A new guest for the tab: a crash recorded for an older one is over.
    const key = nativeGuestKey(input);
    this.crashedGuests.delete(key);
    const revivalUrl = this.revivalUrls.get(key);
    if (revivalUrl === undefined) {
      return this.provisioning.ensureTab(windowId, input);
    }
    this.revivalUrls.delete(key);
    return this.provisioning.ensureTab(windowId, {
      ...input,
      requestedUrl: revivalUrl,
    });
  }

  /**
   * Brings back a tab whose page crashed, as Chrome's Reload does. The crash
   * closed its guest, so its home is told it was replaced and places the tab
   * again in a new guest, which opens `url` when one is given (an address
   * submitted on the crashed tab) and the tab's own page otherwise. False
   * when `input` names no crashed guest; throws, leaving the crash in place,
   * for an address this tab may not open.
   *
   * A tile attaching (`by: "attach"`) brings back only a guest a tile had
   * shown before it crashed - a task reopened on it. A page that crashes
   * before its tile's first attach is not brought back by that attach, which
   * no person asked for: its new guest could crash the same way, for good.
   */
  private reviveCrashedGuest(
    input: BrowserViewNativeTabCapability,
    url: string | null,
    by: "control" | "attach",
  ): boolean {
    const key = nativeGuestKey(input);
    const crashed = this.crashedGuests.get(key);
    if (crashed?.capability.registrationId !== input.registrationId) {
      return false;
    }
    if (by === "attach" && !crashed.shown) return false;
    if (url !== null) this.assertNavigableFor(crashed.capability.hostId, url);
    this.crashedGuests.delete(key);
    if (url !== null) this.revivalUrls.set(key, url);
    this.onCrashedGuestReplaced(crashed.capability);
    return true;
  }

  /** A tab closed or deleted is not coming back: its crash and saved address go. */
  private forgetCrashedTab(input: BrowserViewNativeTabCapability): void {
    const key = nativeGuestKey(input);
    const crashed = this.crashedGuests.get(key);
    if (crashed?.capability.registrationId === input.registrationId) {
      this.crashedGuests.delete(key);
    }
    this.revivalUrls.delete(key);
  }

  /**
   * Starts a guest its home has accepted, and answers `activated`. A `primary`
   * guest born on a jar the saved-logins pref no longer names - saving was
   * turned on or off before its home accepted it - is closed instead and
   * answered `replaced`: the caller tells its home, which places it again on
   * the current jar, as for the tabs the toggle recreated.
   */
  async acceptTab(
    input: BrowserViewNativeTabCapability,
  ): Promise<"activated" | "replaced"> {
    const entry = this.findExactNativeEntry(input);
    if (entry === null) {
      throw new Error("Electron browser tab is not provisioned.");
    }
    if (!entry.identity.lifecycle.accept()) return "activated";
    if (
      entry.profile === "primary" &&
      !this.isCurrentPrimaryPartition(entry.partition)
    ) {
      await this.closeEntry(entry).catch((error: unknown) => {
        log.warn("[browser-view] closing a tab accepted on an old jar failed", {
          error: describeLogError(error),
          guestKey: entry.guestKey,
        });
      });
      return "replaced";
    }
    void this.provisioning.navigateAccepted(entry).catch((error: unknown) => {
      log.warn("[browser-view] initial native navigation failed", {
        error: describeLogError(error),
        guestKey: entry.guestKey,
      });
    });
    return "activated";
  }

  attachSurface(windowId: string, input: BrowserViewAttachSurface): boolean {
    const entry = this.findExactNativeEntry(input);
    if (entry === null) {
      // A tile showing a crashed tab again (its task reopened) brings it back.
      this.reviveCrashedGuest(input, null, "attach");
      return false;
    }
    const surface = { ...input.surface, windowId };
    if (
      entry.surfaceBindingId !== null &&
      entry.surfaceBindingId !== input.bindingId &&
      entry.desiredVisible &&
      !entry.rendererResetPending
    ) {
      log.warn(
        "[browser-view] native surface attachment rejected: active binding",
        {
          guestKey: entry.guestKey,
          surfaceKeyId: entryKeyId(surface),
        },
      );
      return false;
    }
    const occupant = this.entries.getSurfaceByKey(entryKeyId(surface));
    if (occupant !== undefined && occupant !== entry) {
      log.warn("[browser-view] native surface attachment rejected: occupied", {
        guestKey: entry.guestKey,
        surfaceKeyId: entryKeyId(surface),
      });
      return false;
    }
    entry.surfaceBindingId = input.bindingId;
    this.shownGuests.add(entry);
    if (
      entry.surface === null ||
      entryKeyId(entry.surface) !== entryKeyId(surface)
    ) {
      this.rekeyEntry(entry, surface);
    }
    entry.desiredVisible = true;
    entry.rendererResetPending = false;
    this.windows.ensureResetListener(surface.windowId);
    this.emitStatus(entry);
    return true;
  }

  detachSurface(windowId: string, input: BrowserViewDetachSurface): boolean {
    const entry = this.findExactNativeEntry(input);
    if (
      entry === null ||
      entry.surface === null ||
      entry.surface.windowId !== windowId ||
      entry.surfaceBindingId !== input.bindingId
    ) {
      return false;
    }
    this.detachEntrySurface(entry);
    return true;
  }

  async releaseTab(input: BrowserViewNativeTabCapability): Promise<boolean> {
    this.forgetCrashedTab(input);
    const entry = this.entries.getGuest(nativeGuestKey(input));
    if (
      entry === undefined ||
      entry.identity.registrationId !== input.registrationId
    ) {
      return false;
    }
    await this.closeEntry(entry);
    return true;
  }

  /**
   * Closes the guest a stream holds no birth for, and answers its
   * registration, or `null` when it closed nothing. Only a guest in `windowId`
   * goes. A key-scoped release (no registration) also spares a guest born or
   * restored on `input.connectionId`, and every guest while an ensure for the
   * key is in flight, so a create racing it keeps its fresh guest.
   *
   * The close starts before this returns: an ensure for the key that follows
   * waits for it and births fresh instead of restoring the closing guest.
   */
  releaseOrphanTab(
    windowId: string,
    input: BrowserViewOrphanTabRelease,
  ): Promise<string | null> {
    const entry = this.entries.getGuest(nativeGuestKey(input));
    if (
      entry === undefined ||
      entry.closePromise !== null ||
      entry.identity.lifecycleWindowId !== windowId
    ) {
      return Promise.resolve(null);
    }
    if (input.registrationId === null) {
      if (
        (input.connectionId !== null &&
          entry.identity.ensuredOnConnectionId === input.connectionId) ||
        this.provisioning.hasEnsureInFlight(input)
      ) {
        return Promise.resolve(null);
      }
    } else if (entry.identity.registrationId !== input.registrationId) {
      return Promise.resolve(null);
    }
    const registrationId = entry.identity.registrationId;
    return this.closeEntry(entry).then(() => registrationId);
  }

  /**
   * A control that navigates `entry`'s guest. Only the tile's own address bar
   * and buttons are the person's; any other control drives the guest, as a
   * relayed command does.
   */
  private controlNavigates(
    entry: BrowserViewEntry,
    origin: BrowserViewElectronTabControlOrigin,
  ): void {
    if (origin === "tileChrome") {
      this.userActivation.activated(entry);
    } else {
      this.userActivation.driven(entry);
    }
  }

  async controlElectronTab(
    windowId: string,
    input: BrowserViewElectronTabControl,
  ): Promise<boolean> {
    const entry = this.findExactNativeEntry(input);
    if (entry === null) {
      if (input.action.kind === "reload") {
        return this.reviveCrashedGuest(input, null, "control");
      }
      if (input.action.kind === "navigate") {
        return this.reviveCrashedGuest(input, input.action.url, "control");
      }
      return false;
    }
    const action = input.action;
    switch (action.kind) {
      case "navigate":
        // Answers once the address is accepted, so the renderer can tell a
        // refusal from a load. How the load ends is the tab's status to
        // report: a reply with no page, a download or a failure is not a
        // refusal of the address.
        this.assertNavigable(entry, action.url);
        this.controlNavigates(entry, input.origin);
        this.navigate(
          entry,
          action.url,
          input.origin === "tileChrome"
            ? this.typedAddressLogins(entry, action.url)
            : null,
        ).catch(() => undefined);
        return true;
      case "reload":
        this.controlNavigates(entry, input.origin);
        this.reloadGuest(entry, false);
        return true;
      case "stop":
        this.stopEntry(entry);
        return true;
      case "goBack":
        this.controlNavigates(entry, input.origin);
        this.moveEntryInHistory(entry, "back");
        return true;
      case "goForward":
        this.controlNavigates(entry, input.origin);
        this.moveEntryInHistory(entry, "forward");
        return true;
      case "zoomIn":
        await this.applyZoomStep(entry, 1);
        return true;
      case "zoomOut":
        await this.applyZoomStep(entry, -1);
        return true;
      case "resetZoom":
        await this.trySetEntryZoom(entry, 1);
        return true;
      case "openDevTools":
        this.openEntryDevTools(entry, windowId);
        return true;
    }
  }

  refreshDisplayScale(): void {
    this.viewport.refreshDisplayScale();
  }

  applyElectronTabViewport(
    input: BrowserViewElectronViewport & {
      readonly reportResize?: (notice: BrowserResizedEmbeds) => void;
    },
  ): Promise<BrowserViewportGeometry> {
    const entry = this.findExactNativeEntry(input);
    if (entry === null)
      return Promise.reject(new Error("The browser tab is unavailable."));
    const landed = observeEmbedResize(
      entry,
      input.revision,
      input.reportResize,
    );
    return this.userActivation.whileDriven(entry, "viewport", () =>
      this.viewport.apply(entry, input).then(async (applied) => {
        if (landed) await landed().catch(() => {});
        this.emitStatus(entry);
        return applied;
      }),
    );
  }

  isElectronTabTouchConfirmed(input: BrowserViewNativeTabCapability): boolean {
    const entry = this.findExactNativeEntry(input);
    return entry !== null && this.viewport.isTouchConfirmed(entry);
  }

  canTrustCertificateError(
    windowId: string,
    input: BrowserViewTileKey & { readonly certificateErrorId: string },
  ): boolean {
    const entry = this.entries.getTile(windowId, input);
    if (entry === undefined || entry.certificateError === null) return false;
    return (
      entry.certificateError.certificateErrorId === input.certificateErrorId
    );
  }

  clearCertificateError(
    windowId: string,
    input: BrowserViewTileKey & { readonly certificateErrorId: string },
  ): void {
    const entry = this.entries.getTile(windowId, input);
    if (entry === undefined) return;
    if (
      entry.certificateError?.certificateErrorId !== input.certificateErrorId
    ) {
      return;
    }
    entry.certificateError = null;
    this.reloadGuest(entry, false);
  }

  async startPipCapture(
    _windowId: string,
    input: PipCaptureStartInput,
    onFrame: (payload: PipCaptureIpcPayload) => void,
  ): Promise<boolean> {
    const entry = this.findExactNativeEntry(input);
    if (entry === null) return false;
    return this.pip.start(entry, input, onFrame);
  }

  /**
   * A capture source for the exact incarnation, or `null` when it is gone.
   * The source holds the guest drawn and unthrottled while it runs.
   */
  createNativeCaptureSource(
    input: BrowserViewNativeTabCapability,
  ): NativeCaptureSource | null {
    const entry = this.findExactNativeEntry(input);
    if (entry === null || entry.webContents.isDestroyed()) return null;
    return this.nativeCapture.createSource(entry);
  }

  onNativeTabDialog(
    listener: (event: BrowserViewNativeDialogEvent) => void,
  ): () => void {
    return this.nativeCapture.onDialog(listener);
  }

  onNativeTabTakeover(
    listener: (takeover: BrowserViewNativeTakeover) => void,
  ): () => void {
    return this.nativeCapture.onTakeover(listener);
  }

  setNativeTabDialogOwner(
    input: BrowserViewNativeTabCapability,
    dialogId: string,
    owner: "desktop" | "remote",
  ): void {
    const entry = this.findExactNativeEntry(input);
    if (entry !== null)
      this.nativeCapture.setDialogOwner(entry, dialogId, owner);
  }

  answerNativeTabDialog(
    input: BrowserViewNativeTabCapability,
    dialogId: string,
    accept: boolean,
    promptText: string | null,
  ): boolean {
    const entry = this.findExactNativeEntry(input);
    if (entry === null) return false;
    this.userActivation.driven(entry);
    return this.nativeCapture.answerDialog(entry, dialogId, accept, promptText);
  }

  answerPasskeyPicker(
    windowId: string,
    answer: BrowserViewPasskeyPickerAnswer,
  ): void {
    this.passkeyPickers.answer(windowId, answer);
  }

  answerPagePrompt(
    windowId: string,
    answer: BrowserViewPagePromptAnswer,
  ): void {
    this.pagePrompts.answer(windowId, answer);
  }

  /** The app page's report on input it took for a guest that gets none. */
  reportHeldGuestInput(
    windowId: string,
    report: BrowserViewGuestHeldInputReport,
  ): void {
    for (const entry of this.entries.guestValues()) {
      if (
        entry.identity.lifecycleWindowId !== windowId ||
        entry.identity.registrationId !== report.registrationId
      ) {
        continue;
      }
      switch (report.kind) {
        case "key":
          this.entryFactory.handleHeldKey(entry, report.input);
          return;
        case "focused":
        case "blurred":
          noteHeldGuestFocus(entry.webContents, report.kind === "focused");
          return;
        case "pointer":
        case "wheel":
          this.entryFactory.observeUnmarkedInput(entry, report.kind);
          return;
      }
    }
  }

  /**
   * The host gave up on an input command to this tab: whatever of it
   * Chromium still holds must never land after the next viewer's input.
   */
  resetNativeTabInput(input: BrowserViewNativeTabCapability): void {
    this.findExactNativeEntry(input)?.debugSession?.renewAttachment();
  }

  async capturePage(
    windowId: string,
    input: BrowserViewTileKey,
  ): Promise<BrowserViewCapturePageResult> {
    const entry = this.entries.getTile(windowId, input);
    if (entry === undefined) {
      throw new Error("Browser view tile is not available for capture");
    }
    const surface = requireSurface(entry);
    if (entry.webContents.isDestroyed()) {
      throw new Error("Browser view tile is not available for capture");
    }
    const image = await this.drawHolds.withHold(entry, () =>
      entry.webContents.capturePage(undefined, { stayHidden: false }),
    );
    if (image.isEmpty()) {
      throw new Error("Browser view tile is not available for capture");
    }
    const bytes = Buffer.from(image.toPNG());
    return {
      ...toTileKey(surface),
      mediaType: "image/png",
      base64: bytes.toString("base64"),
      byteLength: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      capturedAt: Date.now(),
    };
  }

  /**
   * What "clear cookies for this site" would clear for one tile: the
   * registrable domain of the page it is on. `null` refuses the action, for
   * the three reasons it must be refused - the tile is gone, it is not on an
   * http(s) page (there is no site to name), or it is a private session, whose
   * partition dies with the session and is shared with nothing.
   *
   * The site is derived here, from the tile's own URL, and never taken from
   * the renderer: a domain on the wire would let any window name any site.
   */
  readClearSiteTarget(
    windowId: string,
    input: BrowserViewTileKey,
  ): string | null {
    const entry = this.entries.getTile(windowId, input);
    if (entry === undefined || entry.profile !== "primary") return null;
    if (isRemotePartitionSession(entry.webContents.session)) return null;
    if (!isHttpBrowserUrl(entry.currentUrl)) return null;
    return registrableDomainForUrl(entry.currentUrl);
  }

  /**
   * The same reading for a real tab, drawn in a remote partition: the site,
   * and the tab's own partition, which is the only jar its clear reaches.
   */
  readRealTabClearSiteTarget(
    windowId: string,
    input: BrowserViewTileKey,
  ): { readonly domain: string; readonly guestSession: object } | null {
    const entry = this.entries.getTile(windowId, input);
    if (entry === undefined || entry.profile !== "primary") return null;
    const guestSession = entry.webContents.session;
    if (!isRemotePartitionSession(guestSession)) return null;
    if (!isHttpBrowserUrl(entry.currentUrl)) return null;
    const domain = registrableDomainForUrl(entry.currentUrl);
    return domain === null ? null : { domain, guestSession };
  }

  /**
   * Closes the real tabs among `tabs` that `windowId` owns: a task that is no
   * longer editable in that window. A tab of any other partition, any other
   * window's tab and every socket are left alone. Answers the tabs it closed;
   * one already closing is that close's to report.
   */
  async closeRealTabs(
    windowId: string,
    tabs: readonly BrowserViewNativeTabCapability[],
  ): Promise<readonly BrowserViewNativeTabCapability[]> {
    const closing = tabs.flatMap((capability) => {
      const entry = this.findExactNativeEntry(capability);
      return entry !== null &&
        entry.identity.lifecycleWindowId === windowId &&
        isRemotePartitionSession(entry.webContents.session)
        ? [entry]
        : [];
    });
    await Promise.all(closing.map((entry) => this.closeEntry(entry)));
    return closing.map(nativeCapabilityOf);
  }

  /**
   * Closes every guest drawn in `partitionSession`, in every window, and
   * answers them. A guest whose close another caller already started is not
   * among them: `closeEntry` runs `destroyEntry` up to its registry removal
   * before returning, so that guest has left the registry by now.
   */
  async closeGuestsInSession(
    partitionSession: object,
  ): Promise<readonly BrowserViewNativeTabCapability[]> {
    const closing = Array.from(this.entries.guestValues()).filter(
      (entry) => entry.webContents.session === partitionSession,
    );
    await Promise.all(closing.map((entry) => this.closeEntry(entry)));
    return closing.map(nativeCapabilityOf);
  }

  private readonly comparingPictures = new WeakSet<BrowserViewEntry>();

  async checkNativePicture(
    input: BrowserViewNativeTabCapability,
    proof: NativePictureCheck["proof"],
    signal: AbortSignal,
  ): Promise<(() => boolean) | null> {
    const entry = this.findExactNativeEntry(input);
    if (!entry || this.comparingPictures.has(entry)) return null;
    const guest = entry.webContents;
    const root = guest.mainFrame;
    const scale = this.viewport.effectiveSurfaceScale(entry);
    const size = this.viewport.landedSize(entry);
    const debug = entry.debugSession;
    const reset = debug?.inputResetCount();
    const childRevision = entry.pictureChildRevision;
    const target =
      proof.kind === "touch" && proof.resizeRevision !== undefined
        ? resizeTarget(entry, proof.resizeRevision, proof.x, proof.y)
        : null;
    const documentToken = proof.kind === "typing" ? proof.documentToken : null;
    const targetToken = proof.kind === "typing" ? proof.targetToken : null;
    const current = (): boolean => {
      if (
        this.findExactNativeEntry(input) !== entry ||
        guest.isDestroyed() ||
        !root ||
        root.detached ||
        guest.mainFrame !== root ||
        entry.pictureChildRevision !== childRevision ||
        (target !== null && !target()) ||
        this.viewport.isRescaling(entry) ||
        this.viewport.effectiveSurfaceScale(entry) !== scale ||
        this.viewport.landedSize(entry) !== size ||
        entry.debugSession !== debug ||
        debug?.inputResetCount() !== reset
      )
        return false;
      if (targetToken === null) return true;
      const field = debug?.fieldReports.now();
      return (
        field?.mode === "mirrored" &&
        field.documentToken === documentToken &&
        field.targetToken === targetToken
      );
    };
    if (!current()) return null;
    this.comparingPictures.add(entry);
    try {
      return (await compareNativePicture(
        proof,
        () => guest.capturePage(undefined, { stayHidden: true }),
        signal,
      )) && current()
        ? current
        : null;
    } finally {
      this.comparingPictures.delete(entry);
    }
  }

  async dispatchElectronTabCdp(
    input: BrowserViewElectronTabCdpDispatch,
  ): Promise<BrowserCdpResult> {
    const entry = this.findExactNativeEntry(input);
    if (entry === null) return electronTabNotFound(input);
    const command = input.command;
    if (command.kind === "cdpCaptureScreenshot") {
      if (input.target.kind === "frame") {
        return screenshotFailure(
          command,
          "Capturing a single frame is not supported. Capture the whole tab instead.",
        );
      }
      // A whole-tab screenshot needs no debugger.
      return this.captureElectronTabScreenshot(entry, command);
    }
    if (!cdpCommandDrivesGuest(command)) {
      return this.dispatchCdpToEntry(entry, input);
    }
    return this.userActivation.whileDriven(entry, "command", () =>
      this.dispatchCdpToEntry(entry, input),
    );
  }

  private async dispatchCdpToEntry(
    entry: BrowserViewEntry,
    input: BrowserViewElectronTabCdpDispatch,
  ): Promise<BrowserCdpResult> {
    // The fourth navigation door, and the quietest: `cdpNavigate` reaches
    // `Page.navigate` directly, so it bypasses both `navigate()` and
    // `will-navigate`. The same predicate answers it - a curated command is
    // still a navigation, and a guest's scheme policy does not depend on who
    // asked.
    if (
      input.command.kind === "cdpNavigate" &&
      !isAllowedGuestNavigationUrl(input.command.url)
    ) {
      traceRefusedGuestNavigation(input.command.url, "cdp-navigate");
      return {
        kind: input.command.kind,
        ok: false,
        error: {
          kind: "cdp_error",
          message:
            connectorGuestAction(input.command.url, config) === "deny"
              ? CONNECTOR_GUEST_REFUSAL
              : "Browser tabs can only open http, https or about:blank.",
          code: null,
        },
      };
    }
    const command = input.command;
    if (isBrowserCdpInputCommand(command))
      this.viewport.abandonReadingPlace(entry);
    const debugSession = this.debugSessions.ensure(entry);
    // Read before the first wait: an input still waiting when the host resets
    // the tab's input is not sent after the reset.
    const issuedAt = debugSession.inputResetCount();
    let inputRefusal = input.refusal;
    // Also before it: a busy page holds a step back long after the finger moved.
    if (
      command.kind === "cdpDispatchTouchEvent" &&
      input.target.kind === "root"
    ) {
      if (command.type === "touchStart") {
        const touchDocument = this.nativeCapture.touchDocument(entry);
        inputRefusal = () =>
          touchDocument === null ||
          this.nativeCapture.touchDocument(entry) !== touchDocument
            ? NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE
            : input.refusal();
        inheritInputDeadline(input.refusal, inputRefusal);
      }
      debugSession.touchArrived(command, input.sendsFingerPairs);
    }
    if (
      command.kind === "cdpApplyTextEdit" &&
      command.operation.kind === "read"
    ) {
      const lease = debugSession.acquire();
      try {
        await lease.ready().catch(() => undefined);
        if (this.findExactNativeEntry(input) !== entry)
          return electronTabNotFound(input);
        return await debugSession.dispatchAround(
          input.target,
          command,
          issuedAt,
          (send) => send(1),
          input.refusal,
        );
      } finally {
        lease.release();
      }
    }
    // The first agent command attaches this tab's debugger for the rest of its
    // incarnation. There is no "agent is done with the tab" signal on the wire,
    // and a detach between two commands of one sequence would invalidate the
    // frame routes that sequence resolved.
    entry.agentCdpLease ??= debugSession.acquire();
    await entry.agentCdpLease.ready().catch(() => undefined);
    // The tab may have closed during that wait; nothing may be held on it now.
    if (this.findExactNativeEntry(input) !== entry) {
      return electronTabNotFound(input);
    }
    // The host holds the next touch until this read after a tap is answered,
    // and goes on without the answer. No page answers while it changes.
    if (
      command.kind === "cdpEvaluate" &&
      command.expression === READ_TAP_TEXT_FOCUS &&
      debugSession.isPageChanging()
    ) {
      return {
        kind: command.kind,
        ok: false,
        error: {
          kind: "cdp_error",
          message: "The page is changing.",
          code: null,
        },
      };
    }
    if (isBrowserCdpInputCommand(command)) {
      const dispatch = async (
        refusal: () => string | null,
      ): Promise<BrowserCdpResult> => {
        const result = await this.agentFocus.dispatchInput(
          entry,
          debugSession,
          input.target,
          command,
          issuedAt,
          refusal,
        );
        // Once that input's turn is over, and answered only after the click:
        // the host then reads which field the tap left focused.
        const tap =
          command.kind === "cdpDispatchTouchEvent"
            ? debugSession.takeRefusedTap()
            : null;
        if (tap !== null) {
          const clickRefusal = (): string | null => tap.refusal() ?? refusal();
          inheritInputDeadline(tap.refusal, clickRefusal);
          await this.clickPage(
            entry,
            debugSession,
            "left",
            tap.x,
            tap.y,
            tap.issuedAt,
            clickRefusal,
          );
        }
        return result;
      };
      if (!waitsForGuestFrame(command)) return dispatch(inputRefusal);
      // Input still unsent when its drawing ends would land on a parked guest
      // that may never draw the frame it waits on.
      return this.guestDrawing.drawWhile(entry, (drawing) => {
        const refusal = (): string | null =>
          input.refusal() ??
          (drawing.isHeld() ? null : GUEST_INPUT_EXPIRED_MESSAGE);
        inheritInputDeadline(input.refusal, refusal);
        return dispatch(refusal);
      });
    }
    return debugSession.dispatch(input.target, command);
  }

  private clickPage(
    entry: BrowserViewEntry,
    debugSession: BrowserDebugSession,
    button: "left" | "right",
    x: number,
    y: number,
    issuedAt: number,
    refusal: () => string | null,
  ): Promise<void> {
    return this.userActivation.whileDriven(entry, "command", () =>
      dispatchPageClick(
        (command, issuedAt, refusal) =>
          this.agentFocus.dispatchInput(
            entry,
            debugSession,
            { kind: "root" },
            command,
            issuedAt,
            refusal,
          ),
        issuedAt,
        refusal,
        x,
        y,
        button,
      ),
    );
  }

  /**
   * Answered here, not with `Page.captureScreenshot`: that command answers
   * only once the tab's frame reaches the screen, which never happens for a
   * tab no tile shows, one under the app's own UI, or one in a covered,
   * minimised or locked window. The guest's own surface is copied instead,
   * with the guest held drawing for the read.
   */
  private async captureElectronTabScreenshot(
    entry: BrowserViewEntry,
    command: CaptureScreenshotCommand,
  ): Promise<BrowserCdpResult> {
    let image: BrowserViewCapturedImage | null;
    try {
      image = await this.guestDrawing.readFrame(entry);
    } catch (error) {
      return screenshotFailure(
        command,
        `The tab could not be captured: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    }
    if (image === null)
      return screenshotFailure(command, "The tab produced no frame.");
    if (image.isEmpty())
      return screenshotFailure(command, "The tab produced an empty frame.");
    const bytes =
      command.format === "png"
        ? image.toPNG()
        : image.toJPEG(command.quality ?? CDP_DEFAULT_JPEG_QUALITY);
    // Electron's encoders answer an empty buffer when they fail.
    if (bytes.length === 0)
      return screenshotFailure(
        command,
        "The tab's frame could not be encoded.",
      );
    return {
      kind: command.kind,
      ok: true,
      dataBase64: Buffer.from(bytes).toString("base64"),
    };
  }

  dispose(): void {
    this.offWindowChange();
    this.offWindowShownChange();
    this.windows.dispose();
    this.offDownloadChange();
    this.popupDownloadSurfaces.clear();
    this.offCertificateError();
    this.offPasskeyRequest();
    for (const entry of Array.from(this.entries.guestValues())) {
      void this.closeEntry(entry);
    }
    this.nativeCapture.dispose();
    this.popups.dispose();
    this.annotations.dispose();
    this.agentFocus.dispose();
  }

  /**
   * Destroys every live `primary` guest so the host revives it on whichever
   * jar the saved-logins pref names now (it has already flipped before this
   * runs), and answers the guests it destroyed. The route stays up, so the
   * host learns of them only when the caller reports them
   * (`electronTabGuestClosed`), and it then places each tab again. Guests the
   * host has not accepted yet are left alone here - there is no durable route
   * to revive them with yet - and {@link acceptTab} closes each on the old jar
   * once its home does accept it, so it is placed again on the current one.
   */
  async recreateNativeTabsOnCurrentPartition(): Promise<
    readonly BrowserViewNativeTabCapability[]
  > {
    const migrating = Array.from(this.entries.guestValues()).filter(
      (entry) =>
        // Isolated guests have nothing to move: their jar is throwaway and
        // never reaches the persistent partition. Recreating them would only
        // destroy the private session the user is sitting in.
        entry.profile === "primary" &&
        entry.closePromise === null &&
        entry.identity.lifecycle.accepted,
    );
    await Promise.all(
      migrating.map((entry) =>
        this.closeEntry(entry).catch((error: unknown) => {
          log.warn("[browser-view] browser tile recreate failed", {
            error: describeLogError(error),
            guestKey: entry.guestKey,
          });
        }),
      ),
    );
    return migrating.map(nativeCapabilityOf);
  }

  /**
   * The account main's guests were opened for has left: another signed in,
   * or the person signed out. Every guest still here and every popup window
   * a guest opened closes, the way a closing window's guests do - one
   * account's work must never go on as the next's. Each stream has released
   * the guests it held by then; what remains, a guest no stream holds a
   * birth for or a popup, was that account's too. The host places the tabs
   * again when that account is back.
   */
  async closeDepartedAccountGuests(): Promise<void> {
    this.popups.closeAll();
    await Promise.all(
      Array.from(this.entries.guestValues(), (entry) =>
        this.closeEntry(entry).catch((error: unknown) => {
          log.warn("[browser-view] closing a departed account's guest failed", {
            error: describeLogError(error),
            guestKey: entry.guestKey,
          });
        }),
      ),
    );
  }

  hasNativeTabsForWindow(windowId: string): boolean {
    return Array.from(this.entries.guestValues()).some(
      (entry) =>
        entry.status !== "dead" &&
        entry.identity.lifecycleWindowId === windowId,
    );
  }

  /**
   * Closes the native guests the closing window OWNS, and only those.
   *
   * It used to widen: one guest in this window pulled in every guest of that
   * guest's whole session, in every window. That was safe while a session's
   * native tabs could only ever live in one window. They cannot now - the host
   * elects a native route per scope AND window, so one session's tabs are
   * split across windows by design - and the widened close would destroy the
   * other window's live tabs, while the host is rebinding onto them.
   *
   * Ownership is per guest, and `lifecycleWindowId` is precisely who owns one.
   */
  async closeNativeSessionsForWindow(windowId: string): Promise<void> {
    const owned = Array.from(this.entries.guestValues()).filter(
      (entry) => entry.identity.lifecycleWindowId === windowId,
    );
    if (owned.length === 0) return;
    await Promise.all(owned.map((entry) => this.closeEntry(entry)));
  }

  private findExactNativeEntry(
    capability: BrowserViewNativeTabCapability,
  ): BrowserViewEntry | null {
    const entry = this.entries.getGuest(nativeGuestKey(capability));
    if (entry === undefined) return null;
    if (entry.identity.registrationId !== capability.registrationId)
      return null;
    if (entry.closePromise !== null) return null;
    return entry;
  }

  private rekeyEntry(entry: BrowserViewEntry, key: BrowserViewEntryKey): void {
    const previousSurface = entry.surface;
    if (previousSurface !== null) {
      this.annotations.end(entry, "tile-close");
    }
    this.entries.bindSurface(entry, key);
  }

  private detachEntrySurface(entry: BrowserViewEntry): void {
    const surface = entry.surface;
    if (surface === null) return;
    this.annotations.end(entry, "tile-close");
    entry.desiredVisible = false;
    this.entries.detachSurface(entry);
    entry.surfaceBindingId = null;
    entry.rendererResetPending = false;
    // LAST, once every field the reading depends on has moved: `viewed` is
    // read off the entry now (H10), so a detach that emitted nothing would
    // leave the host believing a tile is still showing this guest. `attachSurface`
    // emits for the same reason on the way in.
    this.emitStatus(entry);
  }

  /**
   * The one funnel for every navigation this process asks a guest to perform -
   * the renderer's `navigate` control action and the initial navigation the
   * host's accepted tab starts with - so the scheme gate sits here rather than
   * at either caller. Both callers are host-initiated, so a CO-LOCATED tab (one
   * whose owning host is this desktop) uses the wider
   * {@link isAllowedHostInitiatedNavigationUrl} that also permits `file:`; a
   * page-driven navigation to `file:` still hits the narrower guest guards.
   *
   * A tab owned by a REMOTE host is held to {@link isAllowedGuestNavigationUrl}
   * (http/https/about:blank, no `file:`): remote hosts are headless-only by
   * protocol, but nothing else stops a remote `createElectronTab`/`navigate`
   * frame from asking THIS machine to read a local file, so the funnel enforces
   * it rather than trusting the convention.
   *
   * It refuses BEFORE any entry state moves: a blocked target must not leave
   * the tile reporting `loading` for a page that will never commit.
   */
  /** Throws when this tab may not open `url`. */
  private assertNavigable(entry: BrowserViewEntry, url: string): void {
    this.assertNavigableFor(entry.identity.key.hostId, url);
  }

  /** Throws when a tab owned by `hostId` may not open `url`. */
  private assertNavigableFor(hostId: string, url: string): void {
    const localHostId = this.localHostId();
    const coLocated = localHostId !== null && hostId === localHostId;
    const allowed = coLocated
      ? isAllowedHostInitiatedNavigationUrl(url)
      : isAllowedGuestNavigationUrl(url);
    if (allowed) return;
    if (connectorGuestAction(url, config) === "deny")
      throw new Error(CONNECTOR_GUEST_REFUSAL);
    traceRefusedGuestNavigation(url, "navigate");
    throw new Error(
      coLocated
        ? "Browser tabs can only open file, http, https or about:blank."
        : "Browser tabs can only open http, https or about:blank.",
    );
  }

  /**
   * The saved logins to wait for before `url` loads, asked of the stream
   * holding the tab. Not for the site the tab is on: that page has the cookies
   * it was opened with, or none when a link led there.
   */
  private typedAddressLogins(
    entry: BrowserViewEntry,
    url: string,
  ): Promise<BrowserViewEnsureTab | null> | null {
    const site = registrableDomainForUrl(url);
    if (site === null || site === registrableDomainForUrl(entry.currentUrl)) {
      return null;
    }
    const tab = nativeCapabilityOf(entry);
    for (const source of this.typedAddressLoginSources) {
      const logins = source(tab, url);
      if (logins !== null) return logins;
    }
    return null;
  }

  /** Never rejects: a page without its login still loads. */
  private async landLogins(
    entry: BrowserViewEntry,
    logins: Promise<BrowserViewEnsureTab | null>,
    attempt: number,
  ): Promise<void> {
    try {
      const input = await logins;
      if (input === null || !this.isLatestAttempt(entry, attempt)) return;
      await this.seedStorageState(input, entry.webContents, () =>
        this.isLatestAttempt(entry, attempt),
      );
    } catch (error) {
      log.warn("[browser-view] a typed address loads without its saved login", {
        error: describeLogError(error),
      });
    }
  }

  /** Whether neither a stop, a newer navigation nor a close ended `attempt`. */
  private isLatestAttempt(entry: BrowserViewEntry, attempt: number): boolean {
    return this.entries.isCurrent(entry) && entry.navigationAttempt === attempt;
  }

  private async navigate(
    entry: BrowserViewEntry,
    url: string,
    logins: Promise<BrowserViewEnsureTab | null> | null,
  ): Promise<void> {
    this.assertNavigable(entry, url);
    this.annotations.end(entry, "navigation");
    entry.requestedUrl = url;
    entry.navigationAttempt += 1;
    const attempt = entry.navigationAttempt;
    entry.status = "loading";
    entry.statusReason = null;
    entry.certificateError = null;
    this.emitStatus(entry);
    if (logins !== null) {
      this.attemptsAwaitingLogins.set(entry, attempt);
      this.userActivation.hold(entry);
      await this.landLogins(entry, logins, attempt);
      if (!this.isLatestAttempt(entry, attempt)) return;
      this.attemptsAwaitingLogins.delete(entry);
      // The page still shown can have committed a navigation of its own.
      entry.requestedUrl = url;
      this.setStatus(entry, "loading", null);
      this.userActivation.release(entry);
    }
    try {
      await entry.webContents.loadURL(url);
    } catch {
      // Electron errors can embed a redirect URL, including its callback query.
      log.warn("[browser-view] loadURL failed");
      // Settle only the attempt that failed. `loadURL` rejects for the OLDER
      // of two overlapping navigations (ERR_ABORTED) after the newer one has
      // already set `loading`; an entry-identity check alone would report
      // `ready` for a page still in flight. And settle it only while it is
      // still loading: a status this attempt already ended on - a certificate
      // error's `dead`, which its card is shown for, an error page's reason,
      // a crash - says more than "Navigation failed", which took the card
      // down, as `handleFailedLoad` already holds for a page's own loads.
      if (this.isLatestAttempt(entry, attempt) && entry.status === "loading") {
        this.setStatus(entry, "ready", "Navigation failed");
      }
      throw new Error("Navigation failed");
    }
  }

  /**
   * The menu's reload (Mod+R, Mod+Shift+R) of a page shown as one of this
   * manager's tabs. False for any other page, which the menu reloads itself.
   */
  reloadBrowserTab(webContentsId: number, ignoreCache: boolean): boolean {
    const entry = this.findEntryByWebContentsId(webContentsId);
    if (entry === null) return false;
    this.reloadGuest(entry, ignoreCache);
    return true;
  }

  /**
   * Every reload, the tile's and the menu's: it discards any address still
   * loading or waiting for its logins, as Stop does.
   */
  private reloadGuest(entry: BrowserViewEntry, ignoreCache: boolean): void {
    this.startNavigationAttempt(entry);
    entry.requestedUrl = entry.currentUrl;
    this.debugSessions
      .ensure(entry)
      .reloadGuest(ignoreCache)
      .catch((err: unknown) => {
        log.warn("[browser-view] reload failed", {
          error: describeLogError(err),
        });
      });
  }

  /**
   * The browser's Stop button. Cancels the pending navigation and settles
   * the tile on the page it still shows.
   *
   * The settle has to come from here: a navigation stopped before it commits
   * emits NOTHING in Electron (`WebContents::DidFinishNavigation` returns
   * early on `!HasCommitted()`), so nothing else would ever take the entry
   * out of `loading`. The attempt is retired as well, for the `loadURL`
   * rejection that follows a stop (`ERR_ABORTED`): `navigate()` settles only
   * the attempt that failed, and this one was settled by the stop - without
   * the bump it would re-settle with "Navigation failed" over a page that
   * loaded fine. `requestedUrl` follows the page the tab is left on, as it
   * does after every other settle - the stopped url is no longer the intent.
   *
   * A tab the host has not accepted yet is `loading` for its provisioning,
   * not for a navigation of its own, and its `requestedUrl` is the initial
   * navigation still to come - so there is nothing to stop and nothing here
   * may touch (see `handleCommittedNavigation` on the same guard).
   */
  private stopEntry(entry: BrowserViewEntry): void {
    if (!entry.identity.lifecycle.accepted) return;
    if (entry.status !== "loading") return;
    entry.webContents.stop();
    entry.navigationAttempt += 1;
    entry.requestedUrl = entry.currentUrl;
    this.setStatus(entry, "ready", null);
  }

  /**
   * Opens a new loading episode for a host-driven reload or history move.
   * `setStatus` dedupes on (status, reason), so a move issued while the entry
   * is ALREADY loading would bump the attempt and tell nobody - and the
   * renderer's stall clock, keyed on the attempt, would keep running down
   * for the old episode. Emit unconditionally instead.
   */
  private startNavigationAttempt(entry: BrowserViewEntry): void {
    entry.navigationAttempt += 1;
    if (entry.status !== "loading" || entry.statusReason !== null) {
      this.setStatus(entry, "loading", null);
      return;
    }
    this.emitStatus(entry);
  }

  private moveEntryInHistory(
    entry: BrowserViewEntry,
    direction: "back" | "forward",
  ): void {
    const navigationHistory = this.readNavigationHistory(entry);
    if (navigationHistory === null) {
      this.emitStatus(entry);
      return;
    }
    let canMove = false;
    try {
      canMove =
        direction === "back"
          ? navigationHistory.canGoBack()
          : navigationHistory.canGoForward();
    } catch {
      canMove = false;
    }
    if (!canMove) {
      this.emitStatus(entry);
      return;
    }
    this.startNavigationAttempt(entry);
    try {
      if (direction === "back") {
        navigationHistory.goBack();
      } else {
        navigationHistory.goForward();
      }
    } catch (err) {
      log.warn(`[browser-view] go ${direction} failed`, {
        error: describeLogError(err),
        webContentsId: entry.webContents.id,
      });
      // Nothing will commit for a move that threw synchronously; re-emitting
      // `loading` here left the tile spinning for good.
      this.setStatus(entry, "ready", "Navigation failed");
    }
  }

  private applyZoomStep(
    entry: BrowserViewEntry,
    direction: 1 | -1,
  ): Promise<void> {
    return this.trySetEntryZoom(
      entry,
      steppedZoom(this.viewport.pageZoom(entry), direction),
    );
  }

  private async trySetEntryZoom(
    entry: BrowserViewEntry,
    factor: number,
  ): Promise<void> {
    try {
      await this.viewport.setZoom(entry, factor);
    } finally {
      this.emitStatus(entry);
    }
  }

  private openEntryDevTools(entry: BrowserViewEntry, windowId: string): void {
    this.destroyDevToolsWindow(entry);
    const devToolsWindow = this.createDevToolsWindow(windowId);
    entry.devToolsWindow = devToolsWindow;
    entry.webContents.setDevToolsWebContents(devToolsWindow.webContents);
    entry.webContents.openDevTools({
      mode: "detach",
      activate: true,
      title: DEVTOOLS_TITLE,
    });
  }

  private handleDownloadChange(change: BrowserSessionDownloadChange): void {
    const ownSurface =
      this.findEntryByWebContentsId(change.webContentsId)?.surface ?? null;
    // A popup window has no tile of its own; its downloads are shown on the
    // tile it was opened from. Without that a file saved from a popup would
    // arrive in Downloads with nothing on screen saying so. The tile is
    // remembered per download, because a download outlives the popup that
    // started it and its last report must still close the tile's toast.
    const surface =
      ownSurface ??
      this.popupDownloadSurfaces.get(change.downloadId) ??
      this.popups.openerSurfaceFor(change.webContentsId);
    if (surface === null) return;
    if (ownSurface === null) {
      if (isSettledDownloadChange(change)) {
        this.popupDownloadSurfaces.delete(change.downloadId);
      } else {
        this.popupDownloadSurfaces.set(change.downloadId, surface);
      }
    }
    this.send(surface.windowId, RunnerHostEvent.browserViewDownloadChange, {
      ...toTileKey(surface),
      downloadId: change.downloadId,
      url: change.url,
      filename: change.filename,
      mimeType: change.mimeType,
      totalBytes: change.totalBytes,
      receivedBytes: change.receivedBytes,
      state: change.state,
      dangerType: change.dangerType,
      canCancel: change.canCancel,
    });
  }

  private handleCertificateError(
    change: BrowserSessionCertificateErrorChange,
  ): void {
    const entry = this.findEntryByWebContentsId(change.webContentsId);
    if (entry === null || entry.surface === null) return;
    // The page shows the plain error: trusting this certificate by hand would
    // trust it in every tab here, and in other apps, not for this machine only.
    if (
      change.error === "net::ERR_CERT_AUTHORITY_INVALID" &&
      mayBeSignedByPartitionsMachine(
        entry.webContents.session,
        change.certificatePem,
      )
    ) {
      return;
    }
    const tileChange: BrowserViewCertificateErrorChange = {
      ...toTileKey(entry.surface),
      certificateErrorId: change.certificateErrorId,
      url: change.url,
      hostname: change.hostname,
      error: change.error,
      fingerprint: change.fingerprint,
      subject: change.subject,
      issuer: change.issuer,
    };
    entry.certificateError = tileChange;
    this.send(
      entry.surface.windowId,
      RunnerHostEvent.browserViewCertificateError,
      tileChange,
    );
    this.setStatus(entry, "dead", BROWSER_VIEW_CERTIFICATE_ERROR_REASON);
  }

  /**
   * Whether a person can see the tab this WebContents belongs to: a guest a
   * tile is showing in a window that is itself shown, or a popup window that
   * is shown. Anything else - a guest kept with no tile, a tile in a window
   * hidden to the tray, a minimized popup, a WebContents this manager never
   * knew - is not on screen.
   */
  isWebContentsOnScreen(webContentsId: number): boolean {
    const entry = this.findEntryByWebContentsId(webContentsId);
    if (entry !== null) return this.isEntryOnScreen(entry);
    return this.popups.ownsShownWindow(webContentsId);
  }

  /**
   * The reading behind the file-chooser interception and the dangerous
   * download question: is a person in front of this tab right now. Narrower
   * than `viewed`, which is the host's record that a tile holds the tab and
   * says nothing about the window around it.
   */
  private isEntryOnScreen(entry: BrowserViewEntry): boolean {
    return (
      entry.surface !== null &&
      isEntryViewed(entry) &&
      this.isWindowShown(entry.surface.windowId)
    );
  }

  private findEntryByWebContentsId(
    webContentsId: number,
  ): BrowserViewEntry | null {
    for (const entry of this.entries.guestValues()) {
      if (entry.webContents.id === webContentsId) return entry;
    }
    return null;
  }

  /**
   * A tile's CDP debugger can detach for reasons outside our control - the
   * target being destroyed, a renderer crash, or an explicit
   * `Debugger.detach`. BrowserDebugSession synchronously drops its ready
   * state; a native ensure re-enables the domains only while a lease is still
   * out, and the next CDP dispatch takes one and reattaches. A tab nobody is
   * driving stays a plain Chromium tab.
   *
   * Verified 2026-07-28, live: opening DevTools does NOT trigger this path
   * on Electron 42.7.1/Chromium 148 - `webContents.debugger.attach()` and
   * `openDevTools()` coexist there (confirmed via a real `devtools://`
   * target plus 8s of post-open polling with no detach, twice, independent
   * tile keys). A user can therefore open DevTools while an agent drives.
   */
  private handleDebugSessionDetached(
    entry: BrowserViewEntry,
    webContentsId: number,
    reason: string,
  ): void {
    log.warn("[browser-view] debugger detached", {
      reason,
      webContentsId,
    });
    this.annotations.end(entry, "crash");
    if (this.pip.isCapturing(entry)) this.pip.stop();
  }

  private setStatus(
    entry: BrowserViewEntry,
    status: BrowserViewStatus,
    reason: string | null,
  ): void {
    if (!this.entries.isCurrent(entry)) return;
    // The page still shown settled a navigation of its own. The address that
    // waits is still to load, so the tab goes on loading and Stop still acts.
    if (
      status === "ready" &&
      this.attemptsAwaitingLogins.get(entry) === entry.navigationAttempt
    ) {
      this.emitStatus(entry);
      return;
    }
    if (entry.status === status && entry.statusReason === reason) return;
    // Any move out of "ready" (reload/back/forward, cert error, renderer gone)
    // invalidates the isolated world the overlay runs in.
    if (status !== "ready") {
      this.annotations.end(entry, status === "dead" ? "crash" : "reload");
    }
    entry.status = status;
    entry.statusReason = reason;
    this.emitStatus(entry);
  }

  private emitStatus(entry: BrowserViewEntry): void {
    this.publishStatus(entry, "reading");
  }

  private observePersonInput(
    entry: BrowserViewEntry,
    trigger: BrowserViewDesktopInput,
  ): void {
    noteSiteUsed(entry.partition, entry.currentUrl);
    this.pageUse.note(entry);
    this.nativeCapture.observeDesktopInput(entry, trigger);
  }

  private publishStatus(
    entry: BrowserViewEntry,
    kind: "reading" | "connector-refusal",
  ): void {
    // Every edge of `viewed` ends in this call, so the chooser interception
    // that reads it is brought in line here, ahead of the returns below:
    // those suppress a report, not the reading. The window's own edges arrive
    // through `onWindowShownChange`.
    entry.debugSession?.syncFileChooserInterception();
    if (entry.internalNavigation) return;
    const webContents = this.readLiveWebContents(entry);
    if (webContents === null) return;
    const readings = readNavigationReadings(webContents, () =>
      this.viewport.pageZoom(entry),
    );
    if (readings === null) return;
    const change: BrowserViewNativeTabStatusChange = {
      ...entry.identity.key,
      registrationId: entry.identity.registrationId,
      url: guestVisibleUrl(entry.currentUrl, config),
      title:
        entry.currentTitle === "" ||
        connectorGuestAction(entry.currentUrl, config) !== "allow"
          ? null
          : entry.currentTitle,
      status: entry.status,
      reason:
        kind === "connector-refusal"
          ? CONNECTOR_GUEST_REFUSAL
          : entry.statusReason,
      canGoBack: readings.canGoBack,
      canGoForward: readings.canGoForward,
      zoomPercent: readings.zoomPercent,
      navigationAttempt: entry.navigationAttempt,
      viewed: isEntryViewed(entry),
      userActivated: this.userActivation.isReportingActivatedCommit(entry),
    };
    this.send(
      entry.identity.lifecycleWindowId,
      RunnerHostEvent.browserViewNativeTabStatusChange,
      change,
    );
    // Refusing a link is a local notice. The tab did not change state.
    if (kind === "connector-refusal") return;
    // The same reading, to the process that owns the host stream. It becomes
    // `electronTabState` there (H10); the renderer's copy above is tile chrome.
    const reading = { ...change, inUse: this.pageUse.isInUse(entry) };
    for (const listener of this.nativeTabStatusListeners) listener(reading);
  }

  /**
   * Main-side subscription to the same status readings the renderer gets.
   * Returns its own disposer, so a stream that closes stops hearing without
   * touching another stream's subscription.
   */
  onNativeTabStatusChange(
    listener: (reading: BrowserViewNativeTabReading) => void,
  ): () => void {
    this.nativeTabStatusListeners.add(listener);
    return () => {
      this.nativeTabStatusListeners.delete(listener);
    };
  }

  /**
   * Main-side subscription to guests moving between windows. Every window's
   * lifecycle object hears every transfer and matches on
   * `previousRegistrationId`, because the window that LOST a guest is the one
   * with bookkeeping to drop and the manager does not know which one that is -
   * `lifecycleWindowId` has already been read by then, and a birth's id is the
   * only thing that identifies its holder.
   *
   * Its own disposer, for the reason `onNativeTabStatusChange` has one: a
   * stream that closes stops hearing without touching another stream's
   * subscription.
   */
  onNativeTabTransferred(
    listener: (transfer: BrowserViewNativeTabTransfer) => void,
  ): () => void {
    this.nativeTabTransferListeners.add(listener);
    return () => {
      this.nativeTabTransferListeners.delete(listener);
    };
  }

  /** Registers a stream that answers for the addresses typed in its tabs. */
  onTypedAddress(source: BrowserViewTypedAddressLogins): () => void {
    this.typedAddressLoginSources.add(source);
    return () => {
      this.typedAddressLoginSources.delete(source);
    };
  }

  private readLiveWebContents(
    entry: BrowserViewEntry,
  ): BrowserViewWebContents | null {
    if (!this.entries.isCurrent(entry)) return null;
    const webContents = entry.webContents;
    if (webContents.isDestroyed()) return null;
    return webContents;
  }

  private readNavigationHistory(
    entry: BrowserViewEntry,
  ): BrowserViewNavigationHistory | null {
    const webContents = this.readLiveWebContents(entry);
    if (webContents === null) return null;
    return webContents.navigationHistory ?? null;
  }

  /**
   * Destroys one native guest and nothing else. Closing a native tab is a
   * RUNTIME event, never a durable one, so this path must not report the tab
   * as closed: only an explicit user close sends `closeTab` on
   * `browser.sessions`. The host re-materializes the same durable tab ids
   * when its Electron route goes away, and while the route stays up, when the
   * caller reports a guest it destroyed (`electronTabGuestClosed`).
   */
  private closeEntry(entry: BrowserViewEntry): Promise<void> {
    if (entry.closePromise !== null) return entry.closePromise;
    // INVARIANT: `closePromise` is set before any teardown runs. `destroyEntry`
    // is synchronous through to its first await, so assigning afterwards would
    // leave `closePromise` null for the whole close - and it is exactly what
    // `closeEntry`'s idempotence guard, `findExactNativeEntry`'s "skip a
    // closing entry" check, and provisioning's "chain an ensure behind the
    // in-flight close" branch all read. None of them may depend on a teardown
    // step happening to await.
    const settled = Promise.withResolvers<void>();
    entry.closePromise = settled.promise;
    this.destroyEntry(entry).then(settled.resolve, settled.reject);
    return settled.promise;
  }

  /**
   * Every step runs, and the entry ALWAYS leaves the registry, whatever an
   * earlier step throws. This path is the `destroyed` handler of a guest that
   * may already be gone - a renderer restart takes its `<webview>` with it -
   * and a destroyed WebContents' native getters throw "Object has been
   * destroyed" instead of degrading. A throw that escaped here left the entry
   * registered behind a rejected `closePromise`, every later ensure of the
   * same tab chained behind that rejection (provisioning's "wait for the
   * in-flight close" branch), and the session was wedged until the app
   * relaunched. A failed step is a WARN line, never a reason to keep the
   * corpse: the close resolves because the guest is gone from the registry,
   * which is the fact the waiters read.
   */
  private async destroyEntry(entry: BrowserViewEntry): Promise<void> {
    const surface = entry.surface;
    const keyId = surface === null ? null : entryKeyId(surface);
    const step = (name: string, run: () => void): void => {
      try {
        run();
      } catch (error) {
        log.warn("[browser-view] view destroy step failed", {
          keyId,
          step: name,
          error: describeLogError(error),
        });
      }
    };
    step("viewport", () => this.viewport.forget(entry));
    log.info("[browser-view] view destroy started", {
      keyId,
      status: entry.status,
    });
    step("devtools", () => this.destroyDevToolsWindow(entry));
    step("annotations", () => this.annotations.failPendingForEntry(entry));
    this.entries.detachSurface(entry);
    const webContents = entry.webContents;
    // Explicit close removes the guest listeners before Chromium can blur it.
    step("blur", () => entry.listeners.blur?.());
    step("listeners", () => {
      for (const [event, handler] of Object.entries(entry.listeners)) {
        webContents.off(event, handler);
      }
    });
    step("annotation-session", () => {
      entry.annotationSession?.dispose("tile-close");
    });
    entry.annotationSession = null;
    step("pip", () => this.pip.forget(entry));
    step("draw-holds", () => this.drawHolds.forget(entry));
    step("native-capture", () => this.nativeCapture.forget(entry));
    step("passkey-pickers", () => this.passkeyPickers.forget(entry));
    step("guest-throttling", () => this.guestThrottling.forget(entry));
    step("agent-focus", () => this.agentFocus.forget(entry));
    step("page-use", () => this.pageUse.forget(entry));
    // Disposing the session ends every lease this guest handed out; the fields
    // go with it so nothing can release into the next incarnation's session.
    entry.seedLease = null;
    entry.agentCdpLease = null;
    step("debug-session", () => {
      entry.debugSession?.dispose();
    });
    entry.debugSession = null;
    step("renderer-guest", () =>
      this.releaseRendererGuest(
        entry.identity.registrationId,
        entry.identity.lifecycleWindowId,
      ),
    );
    this.entries.remove(entry);
    step("isolated-storage", () => this.releaseIsolatedSessionStorage(entry));
    log.info("[browser-view] view destroy requested", { keyId });
    if (
      !entry.succeededByReplacement &&
      ![...this.entries.guestValues()].some(
        (remaining) => remaining.partition === entry.partition,
      )
    ) {
      try {
        await this.onPartitionLastTabClosed(entry.partition);
      } catch (error) {
        log.warn("[browser-view] last-tab cookie observer flush failed", {
          keyId,
          error: describeLogError(error),
        });
      }
    }
    if (!entry.succeededByReplacement) {
      notifyNativeTabClosedObserver(this, {
        ...entry.identity.key,
        registrationId: entry.identity.registrationId,
      });
    }
  }

  /**
   * An isolated session's partition is throwaway by construction, so it dies
   * with the session's last native tab - not with each tab, because siblings
   * of the same session share the one partition. A guest closed to be re-born
   * in another window is not the last tab either, even though its successor
   * is not in the registry yet; see `succeededByReplacement`.
   */
  private releaseIsolatedSessionStorage(entry: BrowserViewEntry): void {
    if (entry.profile !== "isolated" || entry.succeededByReplacement) return;
    const sessionKey = nativeSessionKey(entry.identity.key);
    if (this.releasedIsolatedSessionKeys.has(sessionKey)) return;
    for (const remaining of this.entries.guestValues()) {
      if (nativeSessionKey(remaining.identity.key) === sessionKey) return;
    }
    // The scan above only sees REGISTERED guests, and a sibling tab whose
    // birth has minted its `<webview>` but not yet run `onAttached` has no
    // entry - so a close that is not the session's last still reads as one,
    // and the jar is emptied under a guest that is already living in it. The
    // debt is handed to provisioning, which re-asks when that birth ends.
    if (
      this.provisioning.deferIsolatedReleaseWhileEnsuring(entry, sessionKey)
    ) {
      return;
    }
    this.releasedIsolatedSessionKeys.add(sessionKey);
    this.releaseSessionStorage({
      profile: entry.profile,
      sessionId: entry.identity.key.sessionId,
      partition: entry.partition,
    });
    log.info("[browser-view] isolated session storage released", {
      sessionId: entry.identity.key.sessionId,
    });
  }

  private destroyDevToolsWindow(entry: BrowserViewEntry): void {
    const devToolsWindow = entry.devToolsWindow;
    entry.devToolsWindow = null;
    if (devToolsWindow === null || devToolsWindow.isDestroyed()) return;
    devToolsWindow.destroy();
  }
}

/**
 * The three status reads Electron can throw on once a target is going away.
 * One failure means the whole status frame is unreliable, so they share a
 * single guard rather than three nullable levels.
 */
function readNavigationReadings(
  webContents: BrowserViewWebContents,
  readPageZoom: () => number,
): {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly zoomPercent: number;
} | null {
  const navigationHistory = webContents.navigationHistory;
  if (navigationHistory === undefined) return null;
  try {
    return {
      canGoBack: navigationHistory.canGoBack(),
      canGoForward: navigationHistory.canGoForward(),
      zoomPercent: Math.round(readPageZoom() * 100),
    };
  } catch {
    return null;
  }
}

/**
 * A clear-site scope only means anything for a page: `about:blank`, a devtools
 * URL or a `file://` tile has no site whose logins could be cleared.
 */
function isHttpBrowserUrl(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Whether a download change is the last one for its download. `interrupted`
 * is also a state a running transfer passes through, where Cancel is still
 * offered; the final report of any kind offers none.
 */
function isSettledDownloadChange(
  change: BrowserSessionDownloadChange,
): boolean {
  return (
    change.state === "completed" ||
    change.state === "cancelled" ||
    (change.state === "interrupted" && !change.canCancel)
  );
}

/** A guest whose page crashed, and whether a tile had shown it before. */
interface CrashedGuest {
  readonly capability: BrowserViewNativeTabCapability;
  readonly shown: boolean;
}

/** The capability a host quotes for `entry`'s guest. */
function nativeCapabilityOf(
  entry: BrowserViewEntry,
): BrowserViewNativeTabCapability {
  return {
    ...entry.identity.key,
    registrationId: entry.identity.registrationId,
  };
}
