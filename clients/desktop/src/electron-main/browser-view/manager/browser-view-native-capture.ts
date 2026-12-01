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
  type RelayedDialog,
} from "../capture/native-dialog-relay";
import type { BrowserCdpInputCommand } from "./browser-view-agent-focus";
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
  ) => Promise<boolean>;
  /**
   * A remote device holds one of the guest's dialogs, or none is held any
   * more. While one is, Chromium drops every key sent to the guest.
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
  /**
   * Curated presses, in flight or in their grace, that have not reached the
   * guest's input listeners yet, oldest first.
   */
  readonly unseenPresses: BrowserCdpInputCommand[];
  lastInteractionAt: number | null;
}

/**
 * What a remote capture of a native guest needs from the guest itself: the
 * pixels, the page's dialogs, and the desktop person's input.
 *
 * While at least one capture runs on a guest, its dialogs go through the
 * {@link NativeDialogRelay}, and a deliberate desktop gesture on it (a press,
 * a key, a scroll) is reported as a takeover. Input the host itself injected
 * through a curated Input command is fenced out: Chromium reports CDP mouse
 * and wheel input to the same listeners as the person's.
 */
export class BrowserViewNativeCapture {
  private readonly options: BrowserViewNativeCaptureOptions;
  private readonly inputs = new Map<BrowserViewEntry, InputState>();
  private readonly captures = new Map<BrowserViewEntry, number>();
  private readonly navigations = new Map<BrowserViewEntry, NavigationState>();
  private readonly relays = new Map<BrowserViewEntry, NativeDialogRelay>();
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
      dialogsUnrelayed: () => this.relays.get(entry)?.isEngaged !== true,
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
   * Runs one curated Input command with its own events fenced out, whether a
   * remote device or an agent sent it: neither is the person at this tile.
   */
  async withInjectedInput<T>(
    entry: BrowserViewEntry,
    command: BrowserCdpInputCommand,
    run: () => Promise<T>,
  ): Promise<T> {
    const state = this.inputFor(entry);
    state.injecting += 1;
    if (isPress(command)) state.unseenPresses.push(command);
    try {
      return await run();
    } finally {
      setTimeout(() => {
        state.injecting -= 1;
        const unseen = state.unseenPresses.indexOf(command);
        if (unseen !== -1) state.unseenPresses.splice(unseen, 1);
      }, INJECTED_INPUT_GRACE_MS);
    }
  }

  /** A desktop input event reached the guest. */
  observeDesktopInput(
    entry: BrowserViewEntry,
    trigger: BrowserViewTakeoverTrigger,
  ): void {
    const state = this.inputFor(entry);
    // Chromium reports injected mouse and wheel input to the same listeners
    // as the person's; injected keys arrive marked and never get here, so a
    // key the person types during an injection still counts. Each injected
    // press arrives once: a command whose press opened a dialog or hung the
    // page goes unanswered long after, and the person's press then is theirs.
    if (trigger === "pointer" && state.unseenPresses.shift() !== undefined) {
      return;
    }
    if (trigger === "wheel" && state.injecting > 0) return;
    const now = this.options.now();
    if (
      state.lastInteractionAt !== null &&
      now - state.lastInteractionAt < INTERACTION_MIN_INTERVAL_MS
    ) {
      return;
    }
    state.lastInteractionAt = now;
    for (const listener of Array.from(this.interactionListeners)) {
      listener(entry);
    }
    if ((this.captures.get(entry) ?? 0) === 0) return;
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
      unseenPresses: [],
      lastInteractionAt: null,
    };
    this.inputs.set(entry, state);
    return state;
  }

  private captureBegan(entry: BrowserViewEntry): void {
    this.captures.set(entry, (this.captures.get(entry) ?? 0) + 1);
    this.relayFor(entry)?.engage();
  }

  private captureEnded(entry: BrowserViewEntry): void {
    const captures = (this.captures.get(entry) ?? 0) - 1;
    if (captures > 0) {
      this.captures.set(entry, captures);
      return;
    }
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

function isPress(command: BrowserCdpInputCommand): boolean {
  return (
    (command.kind === "cdpDispatchMouseEvent" ||
      command.kind === "cdpDispatchPointerEvent") &&
    command.type === "mousePressed"
  );
}

function captureKey(entry: BrowserViewEntry): BrowserViewNativeTabCapability {
  return {
    hostId: entry.identity.key.hostId,
    sessionId: entry.identity.key.sessionId,
    tabId: entry.identity.key.tabId,
    registrationId: entry.identity.registrationId,
  };
}
