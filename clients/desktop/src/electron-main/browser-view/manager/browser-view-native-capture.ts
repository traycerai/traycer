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
  NativeCaptureSource,
  NativeCaptureSourceSink,
} from "../capture/native-capture-source";
import {
  NativeDialogRelay,
  isDialogEventSource,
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
/** One takeover per gesture is enough for the host; a burst is one gesture. */
const TAKEOVER_MIN_INTERVAL_MS = 500;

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
  ) => Promise<boolean>;
  readonly devicePixelRatio: (entry: BrowserViewEntry) => number;
  readonly now: () => number;
}

interface CaptureState {
  captures: number;
  injecting: number;
  lastTakeoverAt: number | null;
}

/**
 * What a remote capture of a native guest needs from the guest itself: the
 * pixels, the page's dialogs, and the desktop person's input.
 *
 * While at least one capture runs on a guest, its dialogs go through the
 * {@link NativeDialogRelay}, and a deliberate desktop gesture on it (a press,
 * a key, a scroll) is reported as a takeover. Input the host itself injected
 * through a curated Input command is fenced out: Chromium reports CDP mouse,
 * wheel and touch input to the same listeners as the person's.
 */
export class BrowserViewNativeCapture {
  private readonly options: BrowserViewNativeCaptureOptions;
  private readonly states = new Map<BrowserViewEntry, CaptureState>();
  private readonly relays = new Map<BrowserViewEntry, NativeDialogRelay>();
  private readonly dialogListeners = new Set<
    (event: BrowserViewNativeDialogEvent) => void
  >();
  private readonly takeoverListeners = new Set<
    (takeover: BrowserViewNativeTakeover) => void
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

  createSource(entry: BrowserViewEntry): NativeCaptureSource {
    const source = new CdpScreencastSource({
      debugger: () =>
        entry.webContents.isDestroyed() ? null : entry.webContents.debugger,
      acquireDebugger: () =>
        this.options.debugSessions.ensure(entry).acquireBare(),
      holdDrawn: () => {
        const drawn = this.options.drawHolds.hold(entry);
        const unthrottled = this.options.throttling.hold(entry);
        return {
          release: () => {
            drawn.release();
            unthrottled.release();
          },
        };
      },
      drawSignal: this.options.drawSignal,
      devicePixelRatio: () => this.options.devicePixelRatio(entry),
      dialogsUnrelayed: () => this.relays.get(entry)?.isEngaged !== true,
    });
    let started = false;
    let stopped = false;
    return {
      start: (params: NativeCaptureParams, sink: NativeCaptureSourceSink) => {
        if (started || stopped) return;
        started = true;
        // Engaged before the source starts: it reads whether dialogs relay.
        this.captureBegan(entry);
        source.start(params, sink);
      },
      configure: (params: NativeCaptureParams) => {
        source.configure(params);
      },
      stop: () => {
        if (stopped) return;
        stopped = true;
        source.stop();
        if (started) this.captureEnded(entry);
      },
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

  /** Runs one curated Input command with its own events fenced out. */
  async withInjectedInput<T>(
    entry: BrowserViewEntry,
    run: () => Promise<T>,
  ): Promise<T> {
    const state = this.states.get(entry);
    if (state === undefined) return run();
    state.injecting += 1;
    try {
      return await run();
    } finally {
      setTimeout(() => {
        state.injecting -= 1;
      }, INJECTED_INPUT_GRACE_MS);
    }
  }

  /** A desktop input event reached the guest. */
  observeDesktopInput(
    entry: BrowserViewEntry,
    trigger: BrowserViewTakeoverTrigger,
  ): void {
    const state = this.states.get(entry);
    if (state === undefined || state.captures === 0 || state.injecting > 0) {
      return;
    }
    const now = this.options.now();
    if (
      state.lastTakeoverAt !== null &&
      now - state.lastTakeoverAt < TAKEOVER_MIN_INTERVAL_MS
    ) {
      return;
    }
    state.lastTakeoverAt = now;
    const key = captureKey(entry);
    for (const listener of Array.from(this.takeoverListeners)) {
      listener({ key, trigger });
    }
  }

  /** The guest is gone. */
  forget(entry: BrowserViewEntry): void {
    this.states.delete(entry);
    this.relays.get(entry)?.dispose();
    this.relays.delete(entry);
  }

  private captureBegan(entry: BrowserViewEntry): void {
    const state = this.states.get(entry) ?? {
      captures: 0,
      injecting: 0,
      lastTakeoverAt: null,
    };
    state.captures += 1;
    this.states.set(entry, state);
    this.relayFor(entry)?.engage();
  }

  private captureEnded(entry: BrowserViewEntry): void {
    const state = this.states.get(entry);
    if (state === undefined) return;
    state.captures -= 1;
    if (state.captures > 0) return;
    this.relays.get(entry)?.disengage();
    if (state.injecting === 0) this.states.delete(entry);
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
