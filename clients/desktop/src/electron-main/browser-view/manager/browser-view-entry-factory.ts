import { recordTabReloadKey } from "../../menu/tab-reload-key";
import type {
  Event,
  Input,
  InputEvent,
  IpcMainEvent,
  MouseInputEvent,
  RenderProcessGoneDetails,
  Result,
} from "electron";
import { z } from "zod";
import {
  browserZoomStepForKey,
  type BrowserViewStatus,
} from "@traycer-clients/shared/platform/browser-view";
import {
  GUEST_FRAME_PRESS_CHANNEL,
  type GuestFramePress,
} from "../../../ipc-contracts/guest-frame-press-channel";
import { log } from "../../app/logger";
import { guestNavigationGuards } from "../browser-guest-navigation";
import type { BrowserViewWebContents } from "../browser-view-port";
import type { BrowserSessionProfile } from "../browser-session";
import {
  type BrowserViewAgentFocus,
  type BrowserViewFocusWindow,
  isButtonless,
  isFromDebugger,
  READY_TO_COMMIT_EVENT,
} from "./browser-view-agent-focus";
import type { BrowserViewAnnotationHost } from "./browser-view-annotation-host";
import {
  isBareModifierKey,
  type BrowserViewChords,
  type BrowserViewKeyInput,
} from "./browser-view-chords";
import type {
  BrowserViewEntry,
  BrowserViewNativeIdentity,
} from "./browser-view-entry";
import {
  nativeBrowserViewGuestKey as nativeGuestKey,
  type BrowserViewEntryRegistry,
} from "./browser-view-entry-registry";
import type { NativeCaptureNavigationEvent } from "../capture/native-capture-source";
import type { BrowserViewFind } from "./browser-view-find";
import type { BrowserViewGuestThrottling } from "./browser-view-guest-throttling";
import type { MouseSender } from "./browser-view-mouse-aim";
import type {
  BrowserViewDesktopInput,
  BrowserViewGuestScrollPhase,
  BrowserViewTakeoverTrigger,
} from "./browser-view-native-capture";
import type { BrowserViewPopups } from "./browser-view-popups";
import {
  isActivationKey,
  type BrowserViewUserActivation,
} from "./browser-view-user-activation";

/** Chromium's `net::ERR_ABORTED`: the navigation was cancelled, not refused. */
const ERR_ABORTED = -3;

const guestFramePressSchema: z.ZodType<GuestFramePress> = z
  .object({
    button: z.enum(["left", "middle", "right"]),
    pressedAt: z.number(),
    x: z.number(),
    y: z.number(),
  })
  .strict();

/** Bounded, single-line copy for a load failure the tile shows the user. */
function failedLoadReason(errorDescription: string): string {
  const description = errorDescription.trim();
  if (description === "") return "This page did not load";
  return `This page did not load (${description.slice(0, 80)})`;
}

interface BrowserViewEntryFactoryOptions {
  readonly entries: BrowserViewEntryRegistry<BrowserViewEntry>;
  readonly throttling: BrowserViewGuestThrottling;
  readonly annotations: BrowserViewAnnotationHost;
  readonly find: BrowserViewFind;
  readonly popups: BrowserViewPopups;
  readonly chords: BrowserViewChords;
  readonly observePrimaryProfileOrigin: (
    url: string,
    webContents: BrowserViewWebContents,
    profile: BrowserSessionProfile,
  ) => void;
  readonly setStatus: (
    entry: BrowserViewEntry,
    status: BrowserViewStatus,
    reason: string | null,
  ) => void;
  readonly emitStatus: (entry: BrowserViewEntry) => void;
  readonly pageZoom: (entry: BrowserViewEntry) => number;
  readonly requestZoom: (entry: BrowserViewEntry, factor: number) => void;
  readonly refreshViewport: (entry: BrowserViewEntry) => void;
  readonly agentFocus: BrowserViewAgentFocus;
  readonly emitFocus: (entry: BrowserViewEntry) => void;
  readonly closeEntry: (entry: BrowserViewEntry) => void;
  /** Remembers a guest whose page crashed, for a later Reload to bring back. */
  readonly noteCrashedGuest: (entry: BrowserViewEntry) => void;
  readonly observeDesktopInput: (
    entry: BrowserViewEntry,
    trigger: BrowserViewDesktopInput,
  ) => void;
  readonly observeGuestTouch: (
    entry: BrowserViewEntry,
    type:
      | "touchStart"
      | "touchCancel"
      | "gestureScrollBegin"
      | "gestureScrollEnd",
  ) => void;
  /** The guest started to scroll, for the person or an injected command. */
  readonly observeGuestScroll: (
    entry: BrowserViewEntry,
    phase: BrowserViewGuestScrollPhase,
  ) => void;
  /** `isRemoteDebuggingOn` in `app/remote-debugging-port.ts`. */
  readonly isRemoteDebuggingOn: () => boolean;
  /**
   * A mouse event about to reach the guest, whoever sent it. Returns true for
   * a release by the person's mouse whose press never came.
   */
  readonly observeGuestMouse: (
    entry: BrowserViewEntry,
    mouse: MouseInputEvent,
    sender: MouseSender,
  ) => boolean;
  /**
   * Asked first: who sent the event, or "taken" for a press or release that
   * must not reach the guest. It was placed by another scale than the page
   * has, and is sent again.
   */
  readonly takeGuestMouse: (
    entry: BrowserViewEntry,
    mouse: MouseInputEvent,
    pressSender: MouseSender | null,
  ) => MouseSender | "taken";
  /** The guest's own page got a press that is an embedded page's. */
  readonly takeMisroutedPress: (
    entry: BrowserViewEntry,
    press: GuestFramePress,
  ) => void;
  /** A page embedded in the guest's may be new. */
  readonly findClosedFrames: (entry: BrowserViewEntry) => void;
  /** The guest's top frame changing documents, for its captures. */
  readonly observeNavigation: (
    entry: BrowserViewEntry,
    event: NativeCaptureNavigationEvent,
  ) => void;
  readonly userActivation: BrowserViewUserActivation;
}

/**
 * Route each guest's own `webContents` events here. The coordinator owns
 * caller requests.
 */
export class BrowserViewEntryFactory {
  private readonly entries: BrowserViewEntryRegistry<BrowserViewEntry>;
  private readonly throttling: BrowserViewGuestThrottling;
  private readonly annotations: BrowserViewAnnotationHost;
  private readonly find: BrowserViewFind;
  private readonly popups: BrowserViewPopups;
  private readonly chords: BrowserViewChords;
  private readonly observePrimaryProfileOrigin: (
    url: string,
    webContents: BrowserViewWebContents,
    profile: BrowserSessionProfile,
  ) => void;
  private readonly setStatus: (
    entry: BrowserViewEntry,
    status: BrowserViewStatus,
    reason: string | null,
  ) => void;
  private readonly emitStatus: (entry: BrowserViewEntry) => void;
  private readonly pageZoom: (entry: BrowserViewEntry) => number;
  private readonly requestZoom: (
    entry: BrowserViewEntry,
    factor: number,
  ) => void;
  private readonly refreshViewport: (entry: BrowserViewEntry) => void;
  private readonly agentFocus: BrowserViewAgentFocus;
  private readonly emitFocus: (entry: BrowserViewEntry) => void;
  private readonly closeEntry: (entry: BrowserViewEntry) => void;
  private readonly noteCrashedGuest: (entry: BrowserViewEntry) => void;
  private readonly observeDesktopInput: (
    entry: BrowserViewEntry,
    trigger: BrowserViewDesktopInput,
  ) => void;
  private readonly observeGuestTouch: BrowserViewEntryFactoryOptions["observeGuestTouch"];
  private readonly observeGuestScroll: (
    entry: BrowserViewEntry,
    phase: BrowserViewGuestScrollPhase,
  ) => void;
  private readonly observeGuestMouse: (
    entry: BrowserViewEntry,
    mouse: MouseInputEvent,
    sender: MouseSender,
  ) => boolean;
  private readonly takeGuestMouse: (
    entry: BrowserViewEntry,
    mouse: MouseInputEvent,
    pressSender: MouseSender | null,
  ) => MouseSender | "taken";
  private readonly takeMisroutedPress: (
    entry: BrowserViewEntry,
    press: GuestFramePress,
  ) => void;
  private readonly findClosedFrames: (entry: BrowserViewEntry) => void;
  private readonly isRemoteDebuggingOn: () => boolean;
  private readonly observeNavigation: (
    entry: BrowserViewEntry,
    event: NativeCaptureNavigationEvent,
  ) => void;
  private readonly userActivation: BrowserViewUserActivation;

  constructor(options: BrowserViewEntryFactoryOptions) {
    this.entries = options.entries;
    this.throttling = options.throttling;
    this.annotations = options.annotations;
    this.find = options.find;
    this.popups = options.popups;
    this.chords = options.chords;
    this.observePrimaryProfileOrigin = options.observePrimaryProfileOrigin;
    this.setStatus = options.setStatus;
    this.emitStatus = options.emitStatus;
    this.pageZoom = options.pageZoom;
    this.requestZoom = options.requestZoom;
    this.refreshViewport = options.refreshViewport;
    this.agentFocus = options.agentFocus;
    this.emitFocus = options.emitFocus;
    this.closeEntry = options.closeEntry;
    this.noteCrashedGuest = options.noteCrashedGuest;
    this.observeDesktopInput = options.observeDesktopInput;
    this.observeGuestTouch = options.observeGuestTouch;
    this.observeGuestScroll = options.observeGuestScroll;
    this.observeGuestMouse = options.observeGuestMouse;
    this.takeGuestMouse = options.takeGuestMouse;
    this.takeMisroutedPress = options.takeMisroutedPress;
    this.findClosedFrames = options.findClosedFrames;
    this.observeNavigation = options.observeNavigation;
    this.isRemoteDebuggingOn = options.isRemoteDebuggingOn;
    this.userActivation = options.userActivation;
  }

  createFromWebContents(
    requestedUrl: string,
    identity: BrowserViewNativeIdentity,
    profile: BrowserSessionProfile,
    partition: string,
    webContents: BrowserViewWebContents,
    ownerWindow: BrowserViewFocusWindow | null,
  ): BrowserViewEntry {
    // Electron identifies mouse releases by button, but reports touch
    // events without a contact ID. Pair only within the same input source.
    type Press = MouseInputEvent["button"] | "touch";
    // A key or wheel during a press still reaches the guest. Only the
    // matching release can resize the page under the pointer.
    let pressed: Press;
    const cancelPress = (): void => {
      if (pressed === undefined) return;
      this.userActivation.endTilePress(entry, false);
      pressed = undefined;
      ownerWindow?.off("blur", cancelPress);
    };
    const beginPress = (source: Press): void => {
      pressed = source;
      if (pressed !== undefined) ownerWindow?.on("blur", cancelPress);
      this.observeDesktopInput(entry, "press");
    };
    const releasePress = (source: Press): void => {
      if (pressed === undefined || pressed !== source) return;
      this.userActivation.endTilePress(entry, true);
      cancelPress();
      this.observeDesktopInput(entry, "release");
    };
    const entry: BrowserViewEntry = {
      surface: null,
      surfaceBindingId: null,
      guestKey: nativeGuestKey(identity.key),
      identity,
      profile,
      partition,
      webContents,
      listeners: {
        "before-input-event": (event: Event, input: Input): void => {
          this.handleBeforeInputEvent(
            entry,
            event,
            input,
            pressed !== undefined,
          );
        },
        "before-mouse-event": (event: Event, mouse: MouseInputEvent): void => {
          const press =
            mouse.type === "mouseDown" && !isButtonless(mouse)
              ? this.agentFocus.takePress(entry)
              : null;
          const sender = this.takeGuestMouse(
            entry,
            mouse,
            press?.sender ?? null,
          );
          if (sender === "taken") {
            event.preventDefault();
            return;
          }
          if (mouse.type === "mouseDown") cancelPress();
          if (this.agentFocus.handleGuestMouse(entry, mouse)) {
            event.preventDefault();
            return;
          }
          const lostPress = this.observeGuestMouse(entry, mouse, sender);
          if (lostPress && pressed === undefined) beginPress(mouse.button);
          if (mouse.type === "mouseUp") return releasePress(mouse.button);
          if (press === null) return;
          if (press.sender === "person") {
            this.userActivation.activated(entry);
            this.userActivation.tileInput(entry, "press");
          } else this.userActivation.driven(entry);
          if (!press.injected) beginPress(mouse.button);
        },
        "ipc-message": (
          event: IpcMainEvent,
          channel: string,
          payload: unknown,
        ): void => {
          // The preload runs in the main frame.
          if (
            channel !== GUEST_FRAME_PRESS_CHANNEL ||
            event.senderFrame?.parent !== null
          )
            return;
          const press = guestFramePressSchema.safeParse(payload);
          if (press.success) this.takeMisroutedPress(entry, press.data);
        },
        "input-event": (_event: Event, input: InputEvent): void => {
          this.agentFocus.handleGuestInput(entry, input);
          if (
            input.type === "touchStart" ||
            input.type === "touchCancel" ||
            input.type === "gestureScrollBegin" ||
            input.type === "gestureScrollEnd"
          )
            this.observeGuestTouch(entry, input.type);
          const phase = scrollPhase(input.type);
          if (phase !== null) this.observeGuestScroll(entry, phase);
          switch (input.type) {
            case "touchStart":
              cancelPress();
              if (!isFromDebugger(input) && !this.isRemoteDebuggingOn()) {
                this.userActivation.tileInput(entry, "press");
                beginPress("touch");
              } else {
                this.userActivation.clearTileGesture(entry);
              }
              break;
            case "touchEnd":
              if (!isFromDebugger(input)) releasePress("touch");
              break;
            // `touchScrollStarted` can stay away in a pinch, but this one also
            // comes for a scroll that a style then refuses.
            case "gestureScrollBegin":
              entry.debugSession?.notifyTouchScrollStarted();
              break;
            case "touchScrollStarted":
              entry.debugSession?.notifyTouchScrollStepped();
              break;
            case "touchCancel":
              if (pressed === "touch") cancelPress();
              break;
            case "mouseWheel":
              if (pressed === undefined && !isFromDebugger(input))
                this.observeUnmarkedInput(entry, "wheel");
              break;
          }
        },
        "did-navigate": (_event: Event, url: string): void => {
          this.handleCommittedNavigation(entry, url);
        },
        "did-frame-navigate": (
          _event: Event,
          _url: string,
          _httpResponseCode: number,
          _httpStatusText: string,
          isMainFrame: boolean,
          processId: number,
          routingId: number,
        ): void => {
          if (!isMainFrame) entry.pictureChildRevision = Symbol();
          this.throttling.pageArrived(entry);
          this.agentFocus.frameCommitted(
            entry,
            { processId, routingId },
            isMainFrame,
          );
          if (isMainFrame) this.observeNavigation(entry, "commit");
          this.findClosedFrames(entry);
        },
        // The page kept the person on it (`beforeunload`): the reload or load
        // that asked is over, and Electron reports no other end for it.
        "will-prevent-unload": (): void => {
          if (!entry.identity.lifecycle.accepted) return;
          if (entry.status !== "loading") return;
          entry.requestedUrl = entry.currentUrl;
          this.setStatus(entry, "ready", null);
        },
        "did-stop-loading": (): void => {
          this.agentFocus.loadingStopped(entry);
          this.observeNavigation(entry, "stop");
          // Until then a loading page answers no script of main's.
          this.findClosedFrames(entry);
        },
        [READY_TO_COMMIT_EVENT]: (
          _event: Event,
          _url: string,
          isSameDocument: boolean,
          isMainFrame: boolean,
          processId: number,
          routingId: number,
        ): void => {
          if (isSameDocument) return;
          if (!isMainFrame) entry.pictureChildRevision = Symbol();
          this.agentFocus.frameReadyToCommit(entry, { processId, routingId });
          if (isMainFrame) this.observeNavigation(entry, "ready");
        },
        // Check schemes on page-initiated navigations, including scripted
        // ones, redirects and subframes. Manager `navigate` checks its own URL.
        ...guestNavigationGuards(
          () => this.popups.hadRecentGuestGesture(webContents),
          () => this.popups.reportConnectorRefusal(entry),
        ),
        "did-start-navigation": (
          _event: Event,
          _url: string,
          isInPlace: boolean,
          isMainFrame: boolean,
        ): void => {
          if (!isMainFrame && !isInPlace) entry.pictureChildRevision = Symbol();
          if (isMainFrame && !isInPlace) {
            cancelPress();
            this.agentFocus.navigationStarted(entry);
            if (!entry.internalNavigation) {
              this.userActivation.navigationStarted(entry);
            }
          }
          this.handleViewStartNavigation(entry, isInPlace, isMainFrame);
          if (isMainFrame && !isInPlace) this.observeNavigation(entry, "start");
        },
        // Deliberately NOT `did-fail-load` - see `handleFailedLoad`. Electron
        // reports this only for an error page that committed.
        "did-fail-provisional-load": (
          _event: Event,
          errorCode: number,
          errorDescription: string,
          validatedUrl: string,
          isMainFrame: boolean,
          processId: number,
          routingId: number,
        ): void => {
          if (!isMainFrame) entry.pictureChildRevision = Symbol();
          this.throttling.pageArrived(entry);
          this.agentFocus.frameCommitted(
            entry,
            { processId, routingId },
            isMainFrame,
          );
          if (isMainFrame) this.observeNavigation(entry, "commit");
          this.handleFailedLoad(
            entry,
            errorCode,
            errorDescription,
            validatedUrl,
            isMainFrame,
          );
        },
        "did-navigate-in-page": (
          _event: Event,
          url: string,
          isMainFrame: boolean,
        ): void => {
          this.handleInPageNavigation(entry, url, isMainFrame);
        },
        "found-in-page": (_event: Event, result: Result): void => {
          this.find.handleFoundInPage(entry, result);
        },
        blur: cancelPress,
        focus: (): void => {
          this.emitFocus(entry);
        },
        "page-title-updated": (): void => {
          if (entry.internalNavigation) return;
          entry.currentTitle = entry.webContents.getTitle();
          this.emitStatus(entry);
        },
        "render-process-gone": (
          _event: Event,
          details: RenderProcessGoneDetails,
        ): void => {
          cancelPress();
          this.handleRenderProcessGone(entry, details.reason);
        },
        destroyed: (): void => {
          cancelPress();
          this.closeEntry(entry);
        },
      },
      desiredVisible: false,
      requestedUrl,
      currentUrl: requestedUrl,
      currentTitle: "",
      status: "loading",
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
      agentCdpLease: null,
      annotationSession: null,
      devToolsWindow: null,
      rendererResetPending: false,
      closePromise: null,
      internalNavigation: false,
      succeededByReplacement: false,
    };
    // The tile's opener context is a live view of the entry: read at open time,
    // so a `window.open` resolves against the tile's current location and
    // surface. A popup gets its own context installed by the popups module.
    const guest = new WeakRef(entry);
    webContents.setWindowOpenHandler((details) =>
      this.popups.handleWindowOpen(
        {
          guest,
          surface: entry.surface,
          currentUrl: entry.currentUrl,
          takeTileActivation: () =>
            this.userActivation.takeTileActivation(entry),
        },
        details,
        webContents,
      ),
    );
    for (const [event, handler] of Object.entries(entry.listeners)) {
      webContents.on(event, handler);
    }
    // Observe mouse presses after the input guards can prevent them.
    this.popups.installGuestGesture(webContents);
    this.entries.register(entry);
    log.info("[browser-view] view created", {
      guestKey: entry.guestKey,
    });
    return entry;
  }

  private handleViewStartNavigation(
    entry: BrowserViewEntry,
    isInPlace: boolean,
    isMainFrame: boolean,
  ): void {
    if (entry.internalNavigation) return;
    if (!isMainFrame || isInPlace) return;
    this.annotations.end(entry, "navigation");
  }

  /**
   * Failed reloads and history moves need a settle because `did-navigate`
   * requires success. In Electron 42.11.1, `WebContents::DidFinishNavigation`
   * (`shell/browser/api/electron_api_web_contents.cc`) returns silently for
   * stops, downloads and superseded navigations that never commit. Only the
   * newest navigation can commit an error page. It emits one
   * `did-fail-provisional-load`, followed by `did-fail-load` unless aborted.
   *
   * Ignore `did-fail-load` because it duplicates that event and can also
   * report an interrupted load of the previous committed document. Ignore
   * `ERR_ABORTED` defensively in case Electron starts reporting cancellations
   * here. A stall is safer than marking a newer navigation ready too soon.
   * A certificate refusal already set `dead`. Keep its card and update the
   * address to the failing site.
   */
  private handleFailedLoad(
    entry: BrowserViewEntry,
    errorCode: number,
    errorDescription: string,
    validatedUrl: string,
    isMainFrame: boolean,
  ): void {
    if (entry.internalNavigation) return;
    if (!isMainFrame) return;
    if (!entry.identity.lifecycle.accepted) return;
    const certificateRefused =
      entry.status === "dead" && entry.certificateError !== null;
    if (entry.status !== "loading" && !certificateRefused) return;
    if (errorCode === ERR_ABORTED) return;
    // The error page committed. Keep the toolbar and host tab on the failed
    // URL.
    entry.currentUrl = validatedUrl;
    entry.requestedUrl = validatedUrl;
    entry.currentTitle = entry.webContents.getTitle();
    if (certificateRefused) {
      this.emitStatus(entry);
      return;
    }
    this.setStatus(entry, "ready", failedLoadReason(errorDescription));
  }

  private handleCommittedNavigation(
    entry: BrowserViewEntry,
    url: string,
  ): void {
    if (entry.internalNavigation) return;
    // The renderer's initial about:blank can commit after the host sets
    // requestedUrl. Ignore guest navigations until acceptance or the host will
    // load that blank page and leave the tile hanging.
    if (!entry.identity.lifecycle.accepted) return;
    entry.currentUrl = url;
    entry.requestedUrl = url;
    entry.currentTitle = entry.webContents.getTitle();
    this.observePrimaryProfileOrigin(url, entry.webContents, entry.profile);
    entry.certificateError = null;
    // Agent/CDP navigation does not pass through navigate(), so the entry may
    // already be ready. Publish the committed URL even without a later title
    // event (an untitled page may never emit one).
    this.userActivation.reportCommit(entry, () => {
      if (entry.status === "ready" && entry.statusReason === null) {
        this.emitStatus(entry);
      } else {
        this.setStatus(entry, "ready", null);
      }
    });
    this.refreshViewport(entry);
    // Recovery for a tab something is driving - never an attach of its own.
    void entry.debugSession?.enableWhileLeased().catch(() => undefined);
  }

  private handleInPageNavigation(
    entry: BrowserViewEntry,
    url: string,
    isMainFrame: boolean,
  ): void {
    if (entry.internalNavigation) return;
    if (!isMainFrame) return;
    // Protect the host's initial URL until acceptance, as on a full commit.
    if (!entry.identity.lifecycle.accepted) return;
    entry.currentUrl = url;
    entry.requestedUrl = url;
    entry.currentTitle = entry.webContents.getTitle();
    this.observePrimaryProfileOrigin(url, entry.webContents, entry.profile);
    this.annotations.end(entry, "navigation");
    // History moves between pushState entries fire `did-start-navigation` and
    // `did-navigate-in-page` without `did-navigate`. Settle loading here.
    // `setStatus` skips an unchanged status and reason. If already ready with
    // no status reason, emit the new URL, title and history directly.
    if (entry.status !== "ready" || entry.statusReason !== null) {
      this.setStatus(entry, "ready", null);
      return;
    }
    this.emitStatus(entry);
  }

  private handleRenderProcessGone(
    entry: BrowserViewEntry,
    detail: string,
  ): void {
    this.annotations.end(entry, "crash");
    // Keep the pending address for Reload. During navigation, requestedUrl can
    // differ from the last committed URL.
    if (entry.status === "loading" && entry.requestedUrl !== entry.currentUrl) {
      entry.currentUrl = entry.requestedUrl;
      entry.currentTitle = "";
    }
    // A dead renderer has nothing to capture or hand off. Remember accepted
    // tabs for Reload or navigation instead of recreating them in a crash loop.
    this.setStatus(entry, "dead", detail);
    this.noteCrashedGuest(entry);
    this.closeEntry(entry);
  }

  private handleBeforeInputEvent(
    entry: BrowserViewEntry,
    event: Event,
    input: Input,
    pressHeld: boolean,
  ): void {
    // Ahead of the chords: a stray key is the person's, typed for the owner.
    if (this.agentFocus.redirectStrayKey(entry, input)) {
      event.preventDefault();
      return;
    }
    if (input.type !== "keyDown") return;
    if (!isFromDebugger(input)) {
      if (!pressHeld && !input.isAutoRepeat)
        this.observeDesktopInput(entry, "keyboard");
      if (isActivationKey(input)) {
        this.userActivation.activated(entry);
        this.userActivation.tileInput(entry, "key");
      }
    } else {
      this.userActivation.clearTileGesture(entry);
    }
    // Use the focused guest's window to select the renderer's reserved chords.
    // Prevent the default before the macOS menu can run the same key.
    const reserved = this.chords.match(entry.surface?.windowId ?? null, input);
    if (reserved !== null) {
      event.preventDefault();
      // Prevent repeats from reaching the menu even during a pending close,
      // but dispatch only once.
      if (!input.isAutoRepeat) this.chords.dispatch(entry.surface, reserved);
      return;
    }
    if (this.zoomForKey(entry, input)) {
      event.preventDefault();
      return;
    }
    // The person's own, or one a DevTools client sent (an agent's), which
    // runs no menu item.
    const persons = this.agentFocus.takePersonsKey(entry.webContents, input);
    entry.webContents.setIgnoreMenuShortcuts(!persons);
    if (persons)
      recordTabReloadKey(input, entry.webContents.id, process.platform);
  }

  /**
   * A key of the person's that the app page took for a guest that gets none.
   * The app runs its own chords there, so only the browser's are run here.
   * A modifier alone takes nothing over: the dialog box the desktop shows on a
   * takeover would get the rest of its chord.
   */
  handleHeldKey(entry: BrowserViewEntry, input: BrowserViewKeyInput): void {
    if (isBareModifierKey(input.key)) return;
    if (!input.isAutoRepeat) this.observeUnmarkedInput(entry, "keyboard");
    const reserved = this.chords.match(entry.surface?.windowId ?? null, input);
    if (reserved === null) {
      this.zoomForKey(entry, input);
      return;
    }
    if (reserved.command === null || input.isAutoRepeat) return;
    this.chords.dispatch(entry.surface, reserved);
  }

  /**
   * An open DevTools port or pipe can synthesize unmarked gestures and
   * drive the app page that reports input for a held guest.
   */
  observeUnmarkedInput(
    entry: BrowserViewEntry,
    trigger: BrowserViewTakeoverTrigger,
  ): void {
    if (!this.isRemoteDebuggingOn()) this.observeDesktopInput(entry, trigger);
  }

  /** Zooms the guest for its zoom keys; false for any other key. */
  private zoomForKey(
    entry: BrowserViewEntry,
    input: BrowserViewKeyInput,
  ): boolean {
    if (!(input.control || input.meta || input.shift || input.alt)) {
      return false;
    }
    const step = browserZoomStepForKey(input.key);
    if (step === null) return false;
    const factor = step === 0 ? 1 : steppedZoom(this.pageZoom(entry), step);
    this.requestZoom(entry, factor);
    return true;
  }
}

/**
 * Applies a zoom factor unless an annotation session has the page pinned
 * (its overlay geometry is computed in page pixels). Reports whether the guest
 * actually changed, so the caller knows whether to re-emit status.
 */
export function applyEntryZoom(
  entry: BrowserViewEntry,
  factor: number,
): boolean {
  if (entry.annotationSession?.zoomLocked() === true) return false;
  entry.webContents.setZoomFactor(factor);
  return true;
}

export function steppedZoom(current: number, direction: 1 | -1): number {
  if (direction === 1) {
    return (
      BROWSER_ZOOM_FACTORS.find((factor) => factor > current + 0.001) ??
      BROWSER_ZOOM_FACTORS[BROWSER_ZOOM_FACTORS.length - 1]
    );
  }
  const previous = BROWSER_ZOOM_FACTORS.slice()
    .reverse()
    .find((factor) => factor < current - 0.001);
  return previous ?? BROWSER_ZOOM_FACTORS[0];
}

const BROWSER_ZOOM_FACTORS: readonly number[] = [
  0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2,
];

/** A pinch moves the guest's content as a scroll does. */
function scrollPhase(
  type: InputEvent["type"],
): BrowserViewGuestScrollPhase | null {
  switch (type) {
    case "gestureScrollBegin":
      return "begin";
    case "gestureScrollUpdate":
    case "gesturePinchBegin":
    case "gesturePinchUpdate":
      return "update";
    case "gestureScrollEnd":
    case "gesturePinchEnd":
      return "end";
    default:
      return null;
  }
}
