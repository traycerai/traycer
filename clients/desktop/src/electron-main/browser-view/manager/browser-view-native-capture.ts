import {
  CONNECTOR_GUEST_REFUSAL,
  guestVisibleUrl,
} from "@traycer/protocol/host/browser/connector-guest-policy";
import { config } from "../../../config";
import type {
  BrowserDialogAnsweredBy,
  NativeCaptureParams,
} from "@traycer/protocol/host/browser/contracts";
import type { BrowserViewNativeTabCapability } from "@traycer-clients/shared/platform/browser-view";
import {
  CdpScreencastSource,
  type NativeCaptureDrawSignal,
} from "../capture/cdp-screencast-source";
import {
  DesktopVideoHelperHost,
  type DesktopVideoHelperRuntime,
} from "../capture/desktop-video-helper-host";
import type {
  NativeCaptureNavigationEvent,
  NativeCaptureSource,
  NativeCaptureSourceSink,
  NativeCaptureTouchGestureSink,
} from "../capture/native-capture-source";
import {
  NativeDialogRelay,
  isDialogEventSource,
  type DialogAnswer,
  type RelayedDialog,
} from "../capture/native-dialog-relay";
import type { BrowserViewDebugSessions } from "./debug-session-for";
import type { BrowserViewEntry } from "./browser-view-entry";
import type { BrowserViewGuestDrawingHolds } from "./browser-view-guest-drawing";
import {
  BrowserFieldObserver,
  type BrowserFieldSubscription,
} from "./browser-field-observer";

/**
 * One report per gesture is enough, for the host's takeover and the tile's
 * claim alike; a burst of presses or keys is one gesture.
 */
const INTERACTION_MIN_INTERVAL_MS = 500;

// Remote viewers see the guest pixels, not the desktop's toast. This is
// presentation only: the page shares the DOM and can hide the notice.
// Keep both the lifetime and single-instance check in their own world.
const REFUSAL_WORLD_ID = 1_012;
const REFUSAL_INTERVAL_MS = 4_000;
const REFUSAL_SCRIPT = `(() => {
  const active = Symbol.for("traycer.connectorRefusal");
  if (globalThis[active] || !document.documentElement) return;
  const host = document.createElement("div");
  const shadow = host.attachShadow({mode:"closed"});
  host.style.cssText = "all:initial!important;pointer-events:none!important;position:fixed!important;inset:1em 0 auto!important;z-index:2147483647!important;display:flex!important;justify-content:center!important";
  const message = document.createElement("div");
  message.setAttribute("role","status");
  message.style.cssText = "max-width:90%;box-sizing:border-box;padding:.65em 1em;border-radius:.6em;background:#222;color:white;font:500 16px system-ui;text-align:center;pointer-events:none";
  shadow.append(message);
  document.documentElement.append(host);
  message.textContent = ${JSON.stringify(CONNECTOR_GUEST_REFUSAL)};
  globalThis[active] = true;
  setTimeout(() => {
    host.remove();
    globalThis[active] = false;
  }, 3500);
})()`;

export type BrowserViewTakeoverTrigger = "pointer" | "keyboard" | "wheel";

export type BrowserViewDesktopInput =
  | BrowserViewTakeoverTrigger
  | "press"
  | "release";

export interface BrowserViewNativeTakeover {
  readonly key: BrowserViewNativeTabCapability;
  readonly trigger: BrowserViewTakeoverTrigger;
}

export type BrowserViewNativeDialogEvent =
  | {
      readonly kind: "opened";
      readonly key: BrowserViewNativeTabCapability;
      readonly dialog: RelayedDialog;
    }
  | {
      readonly kind: "closed";
      readonly key: BrowserViewNativeTabCapability;
      readonly dialogId: string;
      readonly accepted: boolean;
      readonly answeredBy: BrowserDialogAnsweredBy;
    };

interface PhoneFitCapture {
  readonly probe: (expression: string) => (() => void) | null;
  readonly detach: () => void;
}

export interface BrowserViewNativeCaptureOptions {
  readonly attachPhoneFit?: (entry: BrowserViewEntry) => PhoneFitCapture;
  readonly debugSessions: BrowserViewDebugSessions;
  /** Keeps the guest producing frames for as long as a capture runs. */
  readonly drawing: BrowserViewGuestDrawingHolds;
  readonly drawSignal: NativeCaptureDrawSignal;
  /** The desktop's own box for a dialog, over the guest's window. */
  readonly presentDialog: (
    entry: BrowserViewEntry,
    dialog: RelayedDialog,
    signal: AbortSignal,
  ) => Promise<DialogAnswer>;
  /**
   * A remote dialog or its desktop prompt card keeps input in the app.
   * Chromium drops keys and scrolls at the guest while the dialog is open.
   */
  readonly dialogInputHeldChanged: (
    entry: BrowserViewEntry,
    held: boolean,
  ) => void;
  readonly devicePixelRatio: (entry: BrowserViewEntry) => number;
  readonly pageZoom?: (entry: BrowserViewEntry) => number;
  /** The page's own size while its box is not simply that size zoomed. */
  readonly landedSize: (entry: BrowserViewEntry) => {
    readonly width: number;
    readonly height: number;
  } | null;
  readonly isRescaling: (entry: BrowserViewEntry) => boolean;
  /**
   * `issuedAt` is the input reset count the hold's finger-down was issued
   * under. `refusal` is read as the press is sent.
   */
  readonly triggerLongPressContextMenu?: (
    entry: BrowserViewEntry,
    clientX: number,
    clientY: number,
    issuedAt: number,
    refusal: () => string | null,
  ) => Promise<void>;
  readonly videoHelperRuntime?: DesktopVideoHelperRuntime | null;
  readonly now: () => number;
}

interface NavigationState {
  /** Cross-document navigations started and neither committed nor stopped. */
  outstanding: number;
  /** Null while Chromium can already route a start to the incoming page. */
  touchDocument: symbol | null;
  /** When (monotonic) the latest document committed. */
  committedAtMs: number | null;
  readonly listeners: Set<(event: NativeCaptureNavigationEvent) => void>;
}

interface InputState {
  lastInteractionAt: number | null;
  /** The last takeover reported since the guest's captures began. */
  lastTakeoverAt: number | null;
}

/** Where a scroll or pinch gesture the guest received stands. */
export type BrowserViewGuestScrollPhase = "begin" | "update" | "end";

/**
 * What a remote capture of a native guest needs from the guest itself: the
 * pixels, the page's dialogs, and the desktop person's input.
 *
 * While at least one capture runs on a guest, its dialogs go through the
 * {@link NativeDialogRelay}, and a deliberate desktop gesture on it (a press,
 * a key, a wheel) is reported as a takeover. The guest seam decides which
 * gestures are the person's, from each event.
 */
export class BrowserViewNativeCapture {
  private readonly options: BrowserViewNativeCaptureOptions;
  private readonly videoHelpers: DesktopVideoHelperHost;
  private readonly fieldObservers = new WeakMap<
    BrowserViewEntry,
    BrowserFieldObserver
  >();
  // Per guest, held weakly: a guest's events can still arrive after `forget`.
  private readonly inputs = new WeakMap<BrowserViewEntry, InputState>();
  /** Each guest's captures that have started and not stopped. */
  private readonly captures = new WeakMap<
    BrowserViewEntry,
    Set<CdpScreencastSource>
  >();
  private readonly navigations = new WeakMap<
    BrowserViewEntry,
    NavigationState
  >();
  private readonly relays = new WeakMap<BrowserViewEntry, NativeDialogRelay>();
  private readonly nextRefusalAt = new WeakMap<BrowserViewEntry, number>();
  private readonly dialogListeners = new Set<
    (event: BrowserViewNativeDialogEvent) => void
  >();
  private readonly takeoverListeners = new Set<
    (takeover: BrowserViewNativeTakeover) => void
  >();
  private readonly interactionListeners = new Set<
    (entry: BrowserViewEntry) => void
  >();

  constructor(options: BrowserViewNativeCaptureOptions) {
    this.options = options;
    this.videoHelpers = new DesktopVideoHelperHost({
      holdDrawn: (entry) => this.options.drawing.hold(entry),
      runtime: options.videoHelperRuntime ?? null,
    });
  }

  onDialog(
    listener: (event: BrowserViewNativeDialogEvent) => void,
  ): () => void {
    this.dialogListeners.add(listener);
    return () => {
      this.dialogListeners.delete(listener);
    };
  }

  onTakeover(
    listener: (takeover: BrowserViewNativeTakeover) => void,
  ): () => void {
    this.takeoverListeners.add(listener);
    return () => {
      this.takeoverListeners.delete(listener);
    };
  }

  /** The person used the guest; fenced and paced like a takeover. */
  onInteraction(listener: (entry: BrowserViewEntry) => void): () => void {
    this.interactionListeners.add(listener);
    return () => {
      this.interactionListeners.delete(listener);
    };
  }

  createSource(entry: BrowserViewEntry): NativeCaptureSource {
    const source = new CdpScreencastSource({
      debugger: () =>
        entry.webContents.isDestroyed() ? null : entry.webContents.debugger,
      acquireDebugger: () =>
        this.options.debugSessions.ensure(entry).acquireBare(),
      holdDrawn: () => this.options.drawing.hold(entry),
      drawSignal: this.options.drawSignal,
      devicePixelRatio: () => this.options.devicePixelRatio(entry),
      invalidate: () => {
        if (!entry.webContents.isDestroyed()) entry.webContents.invalidate();
      },
      pageZoom: () =>
        entry.webContents.isDestroyed()
          ? 1
          : (this.options.pageZoom?.(entry) ??
            entry.webContents.getZoomFactor()),
      landedSize: () => this.options.landedSize(entry),
      isRescaling: () => this.options.isRescaling(entry),
      dialogsUnrelayed: () => {
        const relay = this.relays.get(entry);
        return relay?.isEngaged !== true || !relay.ownsOpenDialogs;
      },
      monotonicMs: () => performance.now(),
      renewals: {
        isRenewing: () =>
          entry.debugSession !== null && entry.debugSession.isRenewing(),
        onRenewed: (listener) =>
          this.options.debugSessions.ensure(entry).onRenewed(listener),
      },
      claimSession: (sessionId) => {
        this.options.debugSessions.ensure(entry).claimSession(sessionId);
      },
      navigations: {
        current: () => {
          const state = this.navigations.get(entry);
          return {
            outstanding: state?.outstanding ?? 0,
            committedAtMs: state?.committedAtMs ?? null,
          };
        },
        subscribe: (listener) => {
          const { listeners } = this.navigationFor(entry);
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      },
    });
    let started = false;
    let stopped = false;
    let fieldSubscription: BrowserFieldSubscription | null = null;
    let releaseTouchZoom: (() => void) | null = null;
    let releaseTouchGestures: (() => void) | null = null;
    const helperOwner = Symbol("native-capture-video-helper-owner");
    let fit: PhoneFitCapture | undefined;
    const viewportProbe = (expression: string): (() => void) | null => {
      const failed = fit?.probe(expression);
      if (!failed || this.isPageChanging(entry)) return null;
      const document = this.touchDocument(entry);
      return () => {
        if (
          !stopped &&
          document !== null &&
          document === this.touchDocument(entry) &&
          !this.isPageChanging(entry)
        )
          failed();
      };
    };
    return {
      videoHelper: {
        open: (helperId, url, callbacks) => {
          if (stopped)
            return Promise.reject(new Error("Capture source is stopped."));
          fit ??= this.options.attachPhoneFit?.(entry);
          return this.videoHelpers.openHelper({
            helperId,
            owner: helperOwner,
            entry,
            url,
            callbacks,
            viewportProbe,
          });
        },
        sendCdp: (helperId, method, params) =>
          this.videoHelpers.sendCdp(helperId, helperOwner, method, params),
        repaint: (helperId) => this.videoHelpers.repaint(helperId, helperOwner),
        close: (helperId) =>
          this.videoHelpers.closeForOwner(helperId, helperOwner),
      },
      enableTouchGestures: (sink: NativeCaptureTouchGestureSink) => {
        if (stopped || releaseTouchZoom !== null) return;
        const debugSession = this.options.debugSessions.ensure(entry);
        if (this.options.triggerLongPressContextMenu !== undefined) {
          const trigger = this.options.triggerLongPressContextMenu;
          debugSession.setLongPressContextMenuDispatcher(
            (clientX, clientY, issuedAt, refusal) =>
              trigger(entry, clientX, clientY, issuedAt, refusal),
          );
        }
        debugSession.setDrawnHold(() => this.options.drawing.hold(entry));
        releaseTouchZoom = debugSession.subscribeTouchZoom({
          pageScale: (pageScaleFactor, ended) => {
            this.observeGuestScroll(entry, ended ? "end" : "update");
            const navGen = source.documentGeneration();
            if (navGen !== null) sink.pageScale(navGen, pageScaleFactor);
          },
          tapSettled: () => {
            const navGen = source.documentGeneration();
            if (navGen !== null) sink.tapSettled(navGen);
          },
        });
        releaseTouchGestures = debugSession.subscribeTouchGestures({
          touchGesture: (report) => {
            const navGen = source.documentGeneration();
            if (navGen !== null) sink.touchGesture(navGen, report);
          },
          touchGlide: (active) => {
            const navGen = source.documentGeneration();
            if (navGen !== null) sink.touchGlide(navGen, active);
          },
        });
      },
      enableTextFocus: (report, ready) => source.enableTextFocus(report, ready),
      enableTextField: (report, ready) => {
        fieldSubscription ??= this.fieldObserverFor(entry).subscribe(
          report,
          ready,
        );
      },
      setTextFieldObservation: (enabled, observationGeneration) =>
        fieldSubscription?.setEnabled(enabled, observationGeneration),
      start: (params: NativeCaptureParams, sink: NativeCaptureSourceSink) => {
        if (started || stopped) return;
        started = true;
        // Engaged before the source starts: it reads whether dialogs relay.
        this.captureBegan(entry, source);
        source.start(params, sink);
      },
      configure: (params: NativeCaptureParams) => {
        source.configure(params);
      },
      stop: () => {
        if (stopped) return;
        stopped = true;
        releaseTouchZoom?.();
        releaseTouchZoom = null;
        releaseTouchGestures?.();
        releaseTouchGestures = null;
        fit?.detach();
        this.videoHelpers.closeAllForOwner(helperOwner);
        fieldSubscription?.release();
        fieldSubscription = null;
        source.stop();
        if (started) this.captureEnded(entry, source);
      },
      settledNavigationGeneration: () => source.settledNavigationGeneration(),
      documentGeneration: () => source.documentGeneration(),
      newestViewGeneration: () => source.newestViewGeneration(),
    };
  }

  showConnectorRefusal(entry: BrowserViewEntry): void {
    if (
      !this.captures.has(entry) ||
      this.relays.get(entry)?.hasOpenDialog === true
    )
      return;
    // The previous document can disappear without answering. Pace repeated
    // popup refusals independently of the renderer's promise.
    const now = performance.now();
    if (now < (this.nextRefusalAt.get(entry) ?? 0)) return;
    this.nextRefusalAt.set(entry, now + REFUSAL_INTERVAL_MS);
    try {
      void entry.webContents
        .executeJavaScriptInIsolatedWorld(
          REFUSAL_WORLD_ID,
          [{ code: REFUSAL_SCRIPT }],
          false,
        )
        .catch(() => {});
    } catch {
      // A renderer swap can invalidate the target synchronously.
    }
  }

  setDialogOwner(
    entry: BrowserViewEntry,
    dialogId: string,
    owner: "desktop" | "remote",
  ): void {
    this.relays.get(entry)?.setOwner(dialogId, owner);
  }

  answerDialog(
    entry: BrowserViewEntry,
    dialogId: string,
    accept: boolean,
    promptText: string | null,
  ): boolean {
    return (
      this.relays.get(entry)?.answer(dialogId, accept, promptText) ?? false
    );
  }

  /**
   * The guest received a scroll or pinch gesture event. Whoever made it, the
   * content moves under the newest frame. Takes nothing over: the gesture
   * does not say who made it, and the wheel that starts it does.
   */
  observeGuestScroll(
    entry: BrowserViewEntry,
    phase: BrowserViewGuestScrollPhase,
  ): void {
    for (const source of this.captures.get(entry) ?? []) {
      source.guestScrolled(phase === "end");
    }
  }

  /** The guest's box changed scale under an unchanged page layout. */
  observeRescaled(entry: BrowserViewEntry): void {
    for (const source of this.captures.get(entry) ?? []) source.rescaled();
  }

  /** The guest lost the layout its newest frames show. */
  observeLayoutLost(entry: BrowserViewEntry): void {
    for (const source of this.captures.get(entry) ?? []) source.layoutLost();
  }

  /** The person at this desktop gave the guest input. */
  observeDesktopInput(
    entry: BrowserViewEntry,
    trigger: BrowserViewDesktopInput,
  ): void {
    if (trigger !== "release" && trigger !== "wheel")
      entry.debugSession?.typedWord.touched();
    const state = this.inputFor(entry);
    const now = this.options.now();
    const paced = (at: number | null): boolean =>
      at !== null && now - at < INTERACTION_MIN_INTERVAL_MS;
    // Take control immediately, but resizing before release can move
    // the link the person pressed out from under the pointer.
    if (trigger !== "press" && !paced(state.lastInteractionAt)) {
      state.lastInteractionAt = now;
      for (const listener of Array.from(this.interactionListeners)) {
        listener(entry);
      }
    }
    // Paced on its own: input before any capture ran took nothing over.
    if (
      trigger === "release" ||
      !this.captures.has(entry) ||
      paced(state.lastTakeoverAt)
    ) {
      return;
    }
    state.lastTakeoverAt = now;
    const key = captureKey(entry);
    for (const listener of Array.from(this.takeoverListeners)) {
      listener({ key, trigger: trigger === "press" ? "pointer" : trigger });
    }
  }

  /** What the guest's top frame does on its way to another document. */
  observeNavigation(
    entry: BrowserViewEntry,
    event: NativeCaptureNavigationEvent,
  ): void {
    const field = this.fieldObservers.get(entry);
    const state = this.navigationFor(entry);
    const hadOutstanding = state.outstanding > 0;
    if (event === "start") {
      field?.navigationStarted();
      entry.debugSession?.notifyTouchNavigationStarted();
    }
    if (event === "start") state.outstanding += 1;
    if (event === "ready") {
      state.outstanding = Math.min(state.outstanding, 1);
      state.touchDocument = null;
    }
    // An abandoned commit leaves the same page, but must never revive a
    // press that was still waiting when the page began to retire.
    if (
      event === "commit" ||
      (event === "stop" && state.touchDocument === null)
    )
      state.touchDocument = Symbol();
    if (event === "commit") {
      field?.documentCommitted();
      state.outstanding = Math.max(0, state.outstanding - 1);
      state.committedAtMs = performance.now();
      entry.debugSession?.notifyTouchNavigationStarted();
      entry.debugSession?.notifyDocumentCommitted();
    }
    if (event === "stop") state.outstanding = 0;
    if (
      (event === "commit" && state.outstanding === 0) ||
      (event === "stop" && hadOutstanding)
    ) {
      field?.navigationSettled();
      entry.debugSession?.notifyTouchNavigationSettled();
    }
    for (const listener of Array.from(state.listeners)) listener(event);
  }

  /** A first or additional finger belongs to the page it arrived for. */
  touchDocument(entry: BrowserViewEntry): symbol | null {
    return this.navigationFor(entry).touchDocument;
  }

  /** A navigation of the guest's top frame has yet to commit, fail or stop. */
  isPageChanging(entry: BrowserViewEntry): boolean {
    return (this.navigations.get(entry)?.outstanding ?? 0) > 0;
  }

  /** A guest's dialogs are the relay's from its first document on. */
  adopt(entry: BrowserViewEntry): void {
    this.relayFor(entry)?.install();
  }

  /** The guest is gone. */
  forget(entry: BrowserViewEntry): void {
    this.videoHelpers.closeAllForEntry(entry);
    this.inputs.delete(entry);
    this.navigations.delete(entry);
    this.captures.delete(entry);
    this.relays.get(entry)?.dispose();
    this.relays.delete(entry);
  }

  private navigationFor(entry: BrowserViewEntry): NavigationState {
    const existing = this.navigations.get(entry);
    if (existing !== undefined) return existing;
    const state: NavigationState = {
      outstanding: 0,
      touchDocument: Symbol(),
      committedAtMs: null,
      listeners: new Set(),
    };
    this.navigations.set(entry, state);
    return state;
  }

  private inputFor(entry: BrowserViewEntry): InputState {
    const existing = this.inputs.get(entry);
    if (existing !== undefined) return existing;
    const state: InputState = {
      lastInteractionAt: null,
      lastTakeoverAt: null,
    };
    this.inputs.set(entry, state);
    return state;
  }

  private fieldObserverFor(entry: BrowserViewEntry): BrowserFieldObserver {
    const existing = this.fieldObservers.get(entry);
    if (existing !== undefined) return existing;
    const session = this.options.debugSessions.ensure(entry);
    const observer = new BrowserFieldObserver(session);
    if ((this.navigations.get(entry)?.outstanding ?? 0) > 0)
      observer.navigationStarted();
    session.setFieldEditHandler(observer.apply.bind(observer));
    this.fieldObservers.set(entry, observer);
    return observer;
  }

  private captureBegan(
    entry: BrowserViewEntry,
    source: CdpScreencastSource,
  ): void {
    const captures = this.captures.get(entry);
    if (captures !== undefined) {
      captures.add(source);
    } else {
      this.captures.set(entry, new Set([source]));
      this.inputFor(entry).lastTakeoverAt = null;
    }
    this.relayFor(entry)?.engage();
  }

  private captureEnded(
    entry: BrowserViewEntry,
    source: CdpScreencastSource,
  ): void {
    const captures = this.captures.get(entry);
    captures?.delete(source);
    if (captures !== undefined && captures.size > 0) return;
    this.captures.delete(entry);
    this.relays.get(entry)?.disengage();
  }

  private relayFor(entry: BrowserViewEntry): NativeDialogRelay | null {
    const existing = this.relays.get(entry);
    if (existing !== undefined) return existing;
    const source = entry.webContents;
    if (!isDialogEventSource(source)) return null;
    const key = captureKey(entry);
    const relay = new NativeDialogRelay(
      source,
      {
        opened: (dialog) => {
          this.emitDialog({ kind: "opened", key, dialog });
        },
        closed: (dialogId, accepted, answeredBy) => {
          this.emitDialog({
            kind: "closed",
            key,
            dialogId,
            accepted,
            answeredBy,
          });
        },
        present: (dialog, signal) =>
          this.options.presentDialog(entry, dialog, signal),
        inputHeldChanged: (held) => {
          this.options.dialogInputHeldChanged(entry, held);
        },
      },
      () => guestVisibleUrl(entry.currentUrl, config),
    );
    this.relays.set(entry, relay);
    return relay;
  }

  dispose(): void {
    this.videoHelpers.dispose();
  }

  private emitDialog(event: BrowserViewNativeDialogEvent): void {
    for (const listener of Array.from(this.dialogListeners)) listener(event);
  }
}

function captureKey(entry: BrowserViewEntry): BrowserViewNativeTabCapability {
  return {
    hostId: entry.identity.key.hostId,
    sessionId: entry.identity.key.sessionId,
    tabId: entry.identity.key.tabId,
    registrationId: entry.identity.registrationId,
  };
}
