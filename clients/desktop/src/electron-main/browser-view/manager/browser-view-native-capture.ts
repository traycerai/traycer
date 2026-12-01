import type {
  BrowserDialogAnsweredBy,
  NativeCaptureParams,
} from "@traycer/protocol/host/browser/contracts";
import type { BrowserViewNativeTabCapability } from "@traycer-clients/shared/platform/browser-view";
import {
  CdpScreencastSource,
  type NativeCaptureDrawSignal,
} from "../capture/cdp-screencast-source";
import type {
  NativeCaptureNavigationEvent,
  NativeCaptureSource,
  NativeCaptureSourceSink,
} from "../capture/native-capture-source";
import {
  NativeDialogRelay,
  isDialogEventSource,
  type DialogAnswer,
  type RelayedDialog,
} from "../capture/native-dialog-relay";
import type { BrowserViewDebugSessions } from "./debug-session-for";
import type { BrowserViewDrawHolds } from "./browser-view-draw-holds";
import type { BrowserViewEntry } from "./browser-view-entry";
import type { BrowserViewGuestThrottling } from "./browser-view-guest-throttling";

/**
 * How long after a curated Input command settles its own events may still
 * reach the guest's input listeners. Chromium answers the command once the
 * renderer has the event, so the listeners have normally run by then; the
 * grace covers a coalesced follow-up (a wheel's scroll gesture).
 */
const INJECTED_INPUT_GRACE_MS = 150;
/**
 * One report per gesture is enough, for the host's takeover and the tile's
 * claim alike; a burst of presses or keys is one gesture.
 */
const INTERACTION_MIN_INTERVAL_MS = 500;

export type BrowserViewTakeoverTrigger = "pointer" | "keyboard" | "wheel";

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

export interface BrowserViewNativeCaptureOptions {
  readonly debugSessions: BrowserViewDebugSessions;
  readonly drawHolds: BrowserViewDrawHolds;
  readonly throttling: BrowserViewGuestThrottling;
  readonly drawSignal: NativeCaptureDrawSignal;
  /** The desktop's own box for a dialog, over the guest's window. */
  readonly presentDialog: (
    entry: BrowserViewEntry,
    dialog: RelayedDialog,
    signal: AbortSignal,
  ) => Promise<DialogAnswer>;
  /**
   * A remote device holds one of the guest's dialogs, or none is held any
   * more. While one is, Chromium drops every key and scroll at the guest.
   */
  readonly remoteDialogHeldChanged: (
    entry: BrowserViewEntry,
    held: boolean,
  ) => void;
  readonly devicePixelRatio: (entry: BrowserViewEntry) => number;
  /**
   * Keeps the guest's window drawing while unseen, locked or on another
   * Space, until released.
   */
  readonly holdWindowDrawing: (entry: BrowserViewEntry) => {
    release(): void;
  };
  readonly now: () => number;
}

interface NavigationState {
  /** Cross-document navigations started and neither committed nor stopped. */
  outstanding: number;
  /** When (monotonic) the latest document committed. */
  committedAtMs: number | null;
  readonly listeners: Set<(event: NativeCaptureNavigationEvent) => void>;
}

interface InputState {
  /** Curated Input commands in flight, plus their grace. */
  injecting: number;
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
 * a key, a scroll) is reported as a takeover. Scrolls the host itself injected
 * through a curated Input command are fenced out here: Chromium reports them
 * to the same listener as the person's.
 */
export class BrowserViewNativeCapture {
  private readonly options: BrowserViewNativeCaptureOptions;
  // Per guest, held weakly: a call that waited out the guest's end (an input
  // behind its debugger's first enable) may record state after `forget`.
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
      holdDrawn: () => {
        const drawn = this.options.drawHolds.hold(entry);
        const unthrottled = this.options.throttling.hold(entry);
        const window = this.options.holdWindowDrawing(entry);
        return {
          release: () => {
            drawn.release();
            unthrottled.release();
            window.release();
          },
        };
      },
      drawSignal: this.options.drawSignal,
      devicePixelRatio: () => this.options.devicePixelRatio(entry),
      pageZoom: () =>
        entry.webContents.isDestroyed() ? 1 : entry.webContents.getZoomFactor(),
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
    return {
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
        source.stop();
        if (started) this.captureEnded(entry, source);
      },
      settledNavigationGeneration: () => source.settledNavigationGeneration(),
      newestViewGeneration: () => source.newestViewGeneration(),
    };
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
   * Runs one curated Input command with its own scrolls fenced out, whether a
   * remote device or an agent sent it: neither is the person at this tile.
   */
  async withInjectedInput<T>(
    entry: BrowserViewEntry,
    run: () => Promise<T>,
  ): Promise<T> {
    const state = this.inputFor(entry);
    state.injecting += 1;
    try {
      return await run();
    } finally {
      setTimeout(() => {
        state.injecting -= 1;
      }, INJECTED_INPUT_GRACE_MS);
    }
  }

  /**
   * The guest received a scroll or pinch gesture event. Whoever made it, the
   * content moves under the newest frame. A scroll that begins is the
   * person's doing, unless an injected command is in flight.
   */
  observeGuestScroll(
    entry: BrowserViewEntry,
    phase: BrowserViewGuestScrollPhase,
  ): void {
    for (const source of this.captures.get(entry) ?? []) {
      source.guestScrolled(phase === "end");
    }
    if (phase !== "begin" || this.inputFor(entry).injecting > 0) return;
    this.observeDesktopInput(entry, "wheel");
  }

  /** The person at this desktop gave the guest input. */
  observeDesktopInput(
    entry: BrowserViewEntry,
    trigger: BrowserViewTakeoverTrigger,
  ): void {
    const state = this.inputFor(entry);
    const now = this.options.now();
    const paced = (at: number | null): boolean =>
      at !== null && now - at < INTERACTION_MIN_INTERVAL_MS;
    if (!paced(state.lastInteractionAt)) {
      state.lastInteractionAt = now;
      for (const listener of Array.from(this.interactionListeners)) {
        listener(entry);
      }
    }
    // Paced on its own: input before any capture ran took nothing over.
    if (
      !this.captures.has(entry) ||
      paced(state.lastTakeoverAt)
    ) {
      return;
    }
    state.lastTakeoverAt = now;
    const key = captureKey(entry);
    for (const listener of Array.from(this.takeoverListeners)) {
      listener({ key, trigger });
    }
  }

  /** The guest's top frame started, committed or stopped loading. */
  observeNavigation(
    entry: BrowserViewEntry,
    event: NativeCaptureNavigationEvent,
  ): void {
    const state = this.navigationFor(entry);
    if (event === "start") state.outstanding += 1;
    if (event === "commit") {
      state.outstanding = Math.max(0, state.outstanding - 1);
      state.committedAtMs = performance.now();
    }
    if (event === "stop") state.outstanding = 0;
    for (const listener of Array.from(state.listeners)) listener(event);
  }

  /** A guest's dialogs are the relay's from its first document on. */
  adopt(entry: BrowserViewEntry): void {
    this.relayFor(entry)?.install();
  }

  /** The guest is gone. */
  forget(entry: BrowserViewEntry): void {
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
      injecting: 0,
      lastInteractionAt: null,
      lastTakeoverAt: null,
    };
    this.inputs.set(entry, state);
    return state;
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
        remoteHeldChanged: (held) => {
          this.options.remoteDialogHeldChanged(entry, held);
        },
      },
      () => entry.currentUrl,
    );
    this.relays.set(entry, relay);
    return relay;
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
