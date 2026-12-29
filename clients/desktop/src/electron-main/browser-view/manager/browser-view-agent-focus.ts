import { randomUUID } from "node:crypto";
import type { Input, InputEvent, MouseInputEvent } from "electron";
import type {
  BrowserCdpCommand,
  BrowserCdpResult,
  BrowserCdpTarget,
} from "@traycer/protocol/host/browser/contracts";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import type {
  BrowserViewAgentFocusReport,
  BrowserViewAgentFocusSignal,
} from "@traycer-clients/shared/platform/browser-view";
import { RunnerHostEvent } from "../../../ipc-contracts/ipc-channels";
import { describeLogError, log } from "../../app/logger";
import {
  holdPageDebugger,
  type PageDebuggerHold,
} from "../../app/page-debugger-holds";
import type {
  BrowserDebugLease,
  BrowserDebugSession,
} from "../debug/browser-debug-session";
import { goesToPageBeingLeft } from "../debug/viewer-wheel";
import type {
  BrowserViewDebugger,
  BrowserViewFocusedFrame,
  BrowserViewFrame,
} from "../browser-view-port";
import type { BrowserViewEntry, BrowserViewSend } from "./browser-view-entry";
import type { BrowserViewEntryRegistry } from "./browser-view-entry-registry";
import type { BrowserViewDebugSessions } from "./debug-session-for";
import type { MouseSender } from "./browser-view-mouse-aim";
import { heldKeyEvents } from "./held-key-events";
import { cdpCommandDrivesGuest } from "./browser-view-user-activation";
import { noteAppKeyHolder } from "../../app/held-guest-focus";
import { recordTabReloadKey } from "../../menu/tab-reload-key";
import {
  BrowserInputTurn,
  inheritInputDeadline,
  remainingInputTime,
  waitForInputBudget,
} from "./browser-input-turn";

/**
 * The curated commands that inject input, and so can move keyboard focus.
 * A remote person's pointer, key and text (`cdpDispatchPointerEvent`,
 * `cdpDispatchNativeKeyEvent`, `cdpInsertNativeText`) are among them: a
 * computer's keyboard focus follows only its own input, so a tap from another
 * device reaches the page and leaves the desktop's focus where it was, as an
 * agent's input does.
 */
export type BrowserCdpInputCommand = Extract<
  BrowserCdpCommand,
  {
    readonly kind:
      | "cdpDispatchMouseEvent"
      | "cdpDispatchPointerEvent"
      | "cdpDispatchTouchEvent"
      | "cdpTouchMenuAction"
      | "cdpApplyTextEdit"
      | "cdpDispatchKeyEvent"
      | "cdpDispatchNativeKeyEvent"
      | "cdpInsertText"
      | "cdpInsertNativeText";
  }
>;

export function isBrowserCdpInputCommand(
  command: BrowserCdpCommand,
): command is BrowserCdpInputCommand {
  return (
    command.kind === "cdpDispatchMouseEvent" ||
    command.kind === "cdpDispatchPointerEvent" ||
    command.kind === "cdpDispatchTouchEvent" ||
    (command.kind === "cdpTouchMenuAction" && cdpCommandDrivesGuest(command)) ||
    command.kind === "cdpApplyTextEdit" ||
    command.kind === "cdpDispatchKeyEvent" ||
    command.kind === "cdpDispatchNativeKeyEvent" ||
    command.kind === "cdpInsertText" ||
    command.kind === "cdpInsertNativeText"
  );
}

/**
 * Electron's own event, missing from its typings but exercised by Electron's
 * own tests, emitted with `did-start-navigation`'s arguments when a navigation
 * is ready to commit, just before Chromium sends the commit to the renderer.
 * Its frame is the host the new document commits in.
 */
export const READY_TO_COMMIT_EVENT = "-ready-to-commit-navigation";

export interface BrowserViewFocusHostWebContents {
  readonly debugger: BrowserViewDebugger;
  /** The frame holding the window's keyboard focus, in this page or a tile. */
  readonly focusedFrame: BrowserViewFocusedFrame | null;
  isDestroyed(): boolean;
  /** Whether a key the page leaves runs the window's menu items: Electron's. */
  setIgnoreMenuShortcuts(ignore: boolean): void;
  setVisualZoomLevelLimits(
    minimumLevel: number,
    maximumLevel: number,
  ): Promise<void>;
  on: NodeJS.EventEmitter["on"];
  off: NodeJS.EventEmitter["off"];
}

/** A host window as the guard reads it; an Electron `BrowserWindow` is one. */
export interface BrowserViewFocusWindow {
  readonly webContents: BrowserViewFocusHostWebContents;
  isFocused(): boolean;
  isDestroyed(): boolean;
  on(event: "focus", listener: () => void): unknown;
  on(event: "blur", listener: () => void): unknown;
  on(event: "closed", listener: () => void): unknown;
  off(event: "focus", listener: () => void): unknown;
  off(event: "blur", listener: () => void): unknown;
  off(event: "closed", listener: () => void): unknown;
}

interface BrowserViewAgentFocusOptions {
  readonly entries: BrowserViewEntryRegistry<BrowserViewEntry>;
  readonly debugSessions: BrowserViewDebugSessions;
  readonly getWindow: (windowId: string) => BrowserViewFocusWindow | null;
  /**
   * Whether this run opened a DevTools port or pipe. A tool there sends
   * presses main never marks, and Electron reports a press with no sign of
   * who sent it.
   */
  readonly isRemoteDebuggingOn: () => boolean;
  readonly send: BrowserViewSend;
}

/** Where the person's keyboard focus belongs in one window. */
type FocusOwner = BrowserViewEntry | "app";

/** A page whose navigations the guard follows: a tile, or a window's own page. */
type NavigatingPage = BrowserViewEntry | BrowserViewFocusHostWebContents;

/** A press moves focus where Chromium delivers it; a key goes where focus is. */
type InputKind = "press" | "key" | "pointer" | "field";

/** What one of the guard's own presses does when Chromium delivers it. */
interface OwnPressHandlers {
  /** Before Chromium moves focus for it: true lets it move, false drops it. */
  readonly delivered: () => boolean;
  /** After the move it was let through for, in the same task. */
  readonly moved: () => void;
  /** Once, when it is answered or its page is gone; `moved` says whether it moved focus. */
  readonly settled: (moved: boolean) => void;
}

interface OwnPress {
  readonly target: FocusOwner;
  /** The page it was sent to: Chromium delivers it to that page's own widget. */
  readonly contents: object;
  readonly handlers: OwnPressHandlers;
  state: "pending" | "moved" | "settled";
}

/** A hand-back's two answers, as `WindowFocus.handedBack` and `appHandedBack` read them. */
interface HandBack {
  readonly app: Promise<void>;
  readonly all: Promise<void>;
}

const SETTLED: HandBack = { app: Promise.resolve(), all: Promise.resolve() };

/** A take-back the app page was asked for (`BrowserViewAgentFocus.reclaim`). */
interface Reclaim {
  readonly reclaimId: string;
  /**
   * The page said it is moving focus for it (`reclaimStarting`): focus on the
   * app page is the take-back's from then on. Before, the person's or app
   * code's.
   */
  takingBack: boolean;
  /**
   * The page answered it without moving focus, and main's own press is
   * moving it instead (`reclaimAnswered`).
   */
  answered: boolean;
  /**
   * The hand-backs waiting on it, while focus still has to be taken back:
   * none once focus has reached the owner some other way.
   */
  need: ReclaimNeed | null;
}

interface ReclaimNeed {
  /** The tab the last hand-back to join it came from. */
  from: BrowserViewEntry | null;
  readonly handBack: HandBack;
  /** Settles `handBack` with what follows; only the first call counts. */
  readonly settle: (next: HandBack) => void;
}

/** A key of the person's, held while focus is on its way to the page it was typed for. */
interface HeldKey {
  readonly input: Input;
  /** The owner when it arrived: it is sent there, or not at all. */
  readonly owner: FocusOwner;
  /**
   * The owner's frame it was typed for (`frameKey`), as `ownerFrame` last
   * read it there: it is sent only while focus is back in that frame, on
   * that document, with its renderer live. Null once a new document is about
   * to commit in that frame, or when focus was never read there: a key no
   * reading ties to a document goes nowhere.
   */
  frame: string | null;
}

/** The frame holding focus in the owner's page, the last time Chromium read focus there. */
interface OwnerFrame {
  readonly owner: FocusOwner;
  readonly frame: string;
}

interface WindowFocus {
  readonly windowId: string;
  readonly window: BrowserViewFocusWindow;
  readonly app: BrowserViewFocusHostWebContents;
  owner: FocusOwner;
  /** Changes whenever the person or app explicitly takes focus. */
  personRevision: number;
  /**
   * Read wherever Chromium reads focus at the owner: before each agent input,
   * after each press of the person's, for each key they type there, and when
   * focus lands back. The keys held for the owner are bound to it. Null from
   * when a new document is about to commit in its frame, or its renderer is
   * gone, until the next read.
   */
  ownerFrame: OwnerFrame | null;
  /** The tile the person last pressed into: focus there is theirs. */
  personTook: BrowserViewEntry | null;
  /**
   * An agent tab an input left holding focus that could not go back yet: the
   * window is behind, or the owner's page could not be reached. Set where the
   * input moved focus, from what the guard did rather than what Chromium
   * reports, so no other input reads that tab as the person's. App code can
   * move focus out of it unseen, so it decides only an extra hand-back, never
   * where an input is sent.
   */
  parkedIn: BrowserViewEntry | null;
  /**
   * The guard's hold on the host page's debugger, only while this window has
   * agent input to guard. Shared with the renderer heap measurement, so
   * neither refuses nor detaches under the other.
   */
  hostHold: PageDebuggerHold | null;
  /** Agent inputs from their preparation to their end; the guard stays attached while any is. */
  inputs: number;
  /**
   * Answered once the owner's page has applied the last hand-back: the
   * emulation that hid the move comes off only after it.
   */
  handedBack: Promise<void>;
  /**
   * The app hand-back press has been answered. Chromium sets page focus on
   * the page's input channel, which is not ordered with the one `end` takes.
   * The frame focus change can still be on its way to Blink (see waitForAppFocus).
   */
  appHandedBack: Promise<void>;
  /**
   * Aborted once the app page is replaced or its renderer is gone, and left
   * aborted until the next page commits: Chromium answers no input sent to a
   * page whose renderer is gone, so a hand-back to it is not waited on.
   */
  pageEnded: AbortController;
  appEmulated: boolean;
  readonly pendingBegins: Map<string, PendingBegin>;
  /**
   * The take-back the app page was asked for and has not answered: one at a
   * time. A hand-back that reads no focused frame meanwhile joins it rather
   * than asking again, and the guard stays attached. Once the page says it is
   * moving focus onto itself for it, focus on the app page is the take-back's
   * until the answer: nothing main sends moves focus off it, and keys that
   * reach it are held for the owner.
   */
  reclaim: Reclaim | null;
  /**
   * Focus a take-back put on the app page is on its way on to the owner tile.
   * App page focus is then the guard's, not the person's or app code's, as it
   * is while a take-back is unanswered.
   */
  handingOn: boolean;
  /**
   * The take-back whose focus on the app page the guard is moving on, from
   * its answer until focus reaches the owner, the person decides, or it can
   * go no further. Set whenever `handingOn` is. Other focus on the app page
   * is the person's or app code's.
   */
  takenBack: string | null;
  /**
   * The guard's own presses sent in this window and not delivered yet, oldest
   * first. Chromium finds the target of every mouse event in a window in one
   * queue, in the order they were sent, and moves focus for a press in the
   * task it delivers it in. A lookup in flight holds every one behind it.
   */
  readonly ownPresses: OwnPress[];
  /** The own press let through where it landed, until its move is seen. */
  moving: OwnPress | null;
  /**
   * The agent tab whose press lies between the guard's marker, delivered,
   * and its hand-back, not yet: a press there is that agent's. Sent in one
   * task, the three are delivered in order with nothing between them, so
   * any other press is the person's.
   */
  agentPressIn: BrowserViewEntry | null;
  /** Hand-backs sent and not yet delivered. */
  handBacksQueued: number;
  /**
   * The person's keys, oldest first, typed while focus waited outside the
   * owner's page for a hand-back, and any typed after them until it lands.
   * Each goes on, in order, once focus is at the owner it was typed for, and
   * nowhere else: one for a page the person or app code has since left is
   * dropped, and so is one whose frame has since left its document.
   */
  readonly heldKeys: HeldKey[];
  /** A held key's hand-back is to be sent once its own event is over. */
  handBackDue: boolean;
  readonly removeListeners: () => void;
}

/** Scale for this input (1 / densityScale without a guard), or no permission to send it. */
type BeginOutcome = number | "abandoned";

interface PendingBegin {
  readonly entry: BrowserViewEntry;
  /** The page holds the bracket for a composition: no deadline while it does. */
  readonly hold: () => void;
  readonly finish: (outcome: BeginOutcome) => void;
}

interface TabFocus {
  /** Agent inputs between `begin` and `end` on this tab. */
  inFlight: number;
  /** Field edits whose native calls have not settled. */
  fieldsInFlight: number;
  /** An overlapping field left focus to be handed back by the last one. */
  fieldHandBackDue: boolean;
  /** Agent presses on this tab until CDP answers them. */
  pressesInFlight: number;
  /**
   * The guard's focus emulation on the tab's page, for an agent or for the
   * owner alike, by the session and attachment it was sent on: from when it
   * is sent until it fails, the guard takes it off, or a navigation lifts it.
   * Each send has its own record, so only that send's failure clears it. One
   * on an earlier attachment went with that attachment.
   */
  emulation: TabEmulation | null;
  /** The isolated world the guard reads and sets the tab's focused frame in. */
  focusWorld: {
    readonly attachment: number;
    readonly contextId: number;
  } | null;
  /** Held while this tile, driven by no agent, is the owner a hand-back targets. */
  ownerLease: BrowserDebugLease | null;
  /**
   * A new document is on its way into the tab's main frame: from the start of
   * that navigation until it commits or the tab stops loading. The guard's
   * focus emulation stays off the page meanwhile (`liftFocusEmulation`).
   */
  navigating: boolean;
  /**
   * Emulation lifted for that navigation, or asked for during it, by the
   * session to send it on once the navigation ends.
   */
  emulationDue: BrowserDebugSession | null;
}

interface TabEmulation {
  readonly session: BrowserDebugSession;
  readonly attachment: number;
}

/** Outside every viewport: only a page's own root widget can be hit there. */
const OFF_VIEW_POINT = { x: -1, y: -1 } as const;
type ButtonlessMouseEvent = "mousePressed" | "mouseReleased";
/** Chromium moves focus into the page for the press. */
const PRESS: readonly ButtonlessMouseEvent[] = [
  "mousePressed",
  "mouseReleased",
];
/** Moves no focus: Chromium does that only for a press, a touch or a tap. */
const RELEASE: readonly ButtonlessMouseEvent[] = ["mouseReleased"];
/**
 * Chromium's `blink::WebInputEvent::kFromDebugger` (1 << 23, 8388608): its
 * mark on input a DevTools client dispatched (`Input.dispatch*`; the
 * `Input.synthesize*` gestures go unmarked). Electron passes it in
 * `_modifiers` on keys and on `input-event`'s `mouseWheel` and touch events,
 * not on a press, nor on the scroll gestures a wheel or touch starts.
 */
const FROM_DEBUGGER = 1 << 23;
/**
 * A page that runs the guard answers a `begin` at once, so this bounds only a
 * page whose main thread is stalled; its input is abandoned.
 */
const BEGIN_ACK_DEADLINE_MS = 10_000;
const FOCUS_WORLD_NAME = "traycer-agent-focus";
/** How often input that waits for the page looks whether a load has started. */
const PAGE_CHANGE_LOOK_MS = 50;
/**
 * Gives the tab's frame tree a focused frame when it has none (a new
 * document, or a focused iframe removed), and leaves one alone. A move into
 * a tab with none leaves Chromium reading no focused frame anywhere, so no
 * press can move focus out again. A tab's own frame focus never takes the
 * window's focus.
 */
const ENSURE_FOCUSED_FRAME = `(() => {
  const active = document.activeElement;
  if (active === null || active === document.body || active === document.documentElement) window.focus();
})()`;

/**
 * Keeps an agent's input in a browser tile from taking the person's keyboard
 * focus anywhere in the window.
 *
 * Chromium moves a window's keyboard focus into the page a press lands in,
 * injected or not, and an injected event first focuses its page. Main hands
 * focus back to the person's owner (the app, or the tile they last pressed
 * into) in the same task the agent's input moved it, with a press that has no
 * button: Chromium moves focus for it and Blink drops it, so no page sees a
 * click. The window's page brackets each agent input (`begin`/`end`), holds
 * back the focus events in between and restores the element that had focus.
 * Focus emulation keeps the owner's page, and every agent tab, reading as
 * focused while page focus passes through them.
 *
 * A press with no button is always the guard's: the person's has one. A press
 * with one is the agent's when Chromium delivers it between the guard's
 * marker and its hand-back, sent in the same task as it, and the person's
 * otherwise.
 */
export class BrowserViewAgentFocus {
  private readonly entries: BrowserViewEntryRegistry<BrowserViewEntry>;
  private readonly debugSessions: BrowserViewDebugSessions;
  private readonly getWindow: (
    windowId: string,
  ) => BrowserViewFocusWindow | null;
  private readonly send: BrowserViewSend;
  private readonly windows = new Map<string, WindowFocus>();
  private readonly inputTurns = new WeakMap<
    WindowFocus | BrowserViewEntry,
    BrowserInputTurn
  >();
  /**
   * Each tile page's keys of the person's that `sendHeldKeys` is sending on,
   * from just before each goes until its dispatch is answered: Chromium
   * hands it to the page's `before-input-event` in between.
   */
  private readonly sendingOn = new WeakMap<object, Input[]>();
  private readonly tabs = new Map<BrowserViewEntry, TabFocus>();
  /**
   * Windows whose page said it runs the guard. `replaced`: that page was
   * replaced or lost, and the next has not said so yet; nothing is sent there
   * meanwhile. A window not listed runs no guard, and is not waited on.
   */
  private readonly guards = new Map<string, "running" | "replaced">();
  /**
   * The frames of each page a new document is about to commit in, not seen
   * committed yet: no reading of one binds a key until then. Chromium names
   * the frame host the document commits in, so a frame that keeps its host
   * for the new document is here before that document can take a key, and
   * one whose navigation never commits (a 204, a download, a stop) never is.
   * Followed from a tile's creation and from its window's page saying it runs
   * the guard, whether or not an agent has acted in that window yet; until
   * the commit, or until the page stops loading for one that fails before it.
   */
  private readonly committing = new WeakMap<NavigatingPage, Set<string>>();
  private readonly isRemoteDebuggingOn: () => boolean;
  /** Takes each window page's navigation listeners off it, by window. */
  private readonly appNavigation = new Map<string, () => void>();
  /**
   * Windows whose page has a navigation to a new document in flight, from
   * its start until it commits or the page stops loading: the guard keeps
   * its focus emulation off that page meanwhile (`liftFocusEmulation`).
   */
  private readonly appNavigating = new Set<string>();

  constructor(options: BrowserViewAgentFocusOptions) {
    this.entries = options.entries;
    this.debugSessions = options.debugSessions;
    this.getWindow = options.getWindow;
    this.isRemoteDebuggingOn = options.isRemoteDebuggingOn;
    this.send = options.send;
  }

  /**
   * Runs one agent input on `entry` and leaves the person's focus where it
   * was. `refusal` is read as the input is sent, after preparation.
   */
  async dispatchInput(
    entry: BrowserViewEntry,
    session: BrowserDebugSession,
    target: BrowserCdpTarget,
    command: BrowserCdpInputCommand,
    issuedAt: number,
    sourceRefusal: () => string | null,
  ): Promise<BrowserCdpResult> {
    const refusal = (): string | null => sourceRefusal();
    inheritInputDeadline(sourceRefusal, refusal);
    // Blink drops a press with no button before any page sees it, so its only
    // effect would be Chromium's focus move; and Chromium then delivers no
    // buttonless press but the guard's own.
    if (isButtonlessPress(command)) {
      return command.kind === "cdpDispatchPointerEvent"
        ? { kind: "cdpDispatchPointerEvent", ok: true }
        : { kind: "cdpDispatchMouseEvent", ok: true };
    }
    const kind = inputKind(command);
    const needsFocusedGuest = kind === "key" || kind === "field";
    const window = this.windowFocus(entry.identity.lifecycleWindowId);
    if (window === null || !this.ensureHost(window)) {
      if (needsFocusedGuest) {
        const refused = refusal();
        return refused === null
          ? notSent(command)
          : inputRefused(command, refused);
      }
      // A window whose page runs the guard never gets an unguarded input. A
      // press needs the guard's marker to be read as injected: Electron
      // reports it with no sign of who sent it, so one sent without it would
      // read as the person's.
      if (
        this.guards.has(entry.identity.lifecycleWindowId) ||
        kind === "press"
      ) {
        return notSent(command);
      }
      return session.dispatchAround(
        target,
        command,
        issuedAt,
        (send) => send(session.currentGuestScale()),
        refusal,
      );
    }
    // Counted before the first wait: another tab's input ending while this one
    // is prepared would otherwise detach the hand-back's debugger under it.
    this.resolveOwner(window);
    window.inputs += 1;
    const personRevision = window.personRevision;
    const beforeMove = (): string | null => {
      if (!this.isLive(window, entry)) return NOT_SENT_MESSAGE;
      if (session.inputResetCount() !== issuedAt)
        return "The tab's input was reset before this was sent.";
      this.resolveOwner(window);
      return (
        refusal() ??
        (remainingInputTime(refusal) <= 0 ||
        (needsFocusedGuest && window.personRevision !== personRevision)
          ? NOT_SENT_MESSAGE
          : null)
      );
    };
    let releaseEntry: (() => void) | null = null;
    try {
      releaseEntry = await this.turnFor(entry).acquire(
        kind === "field" ? entry : null,
        remainingInputTime(refusal),
        window.pageEnded.signal,
      );
      if (releaseEntry === null || !this.isLive(window, entry))
        return notSent(command);
      const refusedBeforePrepare = beforeMove();
      if (refusedBeforePrepare !== null)
        return inputRefused(command, refusedBeforePrepare);
      const prepared = await this.prepare(
        window,
        entry,
        session,
        refusal,
        beforeMove,
        // The page would answer only once it is gone, and the input waits.
        () => goesToPageBeingLeft(command) && session.isPageChanging(),
      );
      const refusedAfterPrepare = beforeMove();
      if (refusedAfterPrepare !== null)
        return inputRefused(command, refusedAfterPrepare);
      if (!prepared) return notSent(command);
      return await this.bracketed(
        window,
        entry,
        session,
        target,
        command,
        issuedAt,
        refusal,
        beforeMove,
      );
    } finally {
      releaseEntry?.();
      window.inputs -= 1;
      // The emulation that hid the last hand-back's move comes off once that
      // move is applied, a tile's included.
      this.afterLastHandBack(window, () => {
        this.releaseIfIdle(window);
      });
    }
  }

  private turnFor(target: WindowFocus | BrowserViewEntry): BrowserInputTurn {
    let turn = this.inputTurns.get(target);
    if (turn === undefined) {
      turn = new BrowserInputTurn();
      this.inputTurns.set(target, turn);
    }
    return turn;
  }

  private async bracketed(
    window: WindowFocus,
    entry: BrowserViewEntry,
    session: BrowserDebugSession,
    target: BrowserCdpTarget,
    command: BrowserCdpInputCommand,
    issuedAt: number,
    refusal: () => string | null,
    beforeMove: () => string | null,
  ): Promise<BrowserCdpResult> {
    // Preparation waits: the tab or its window may have closed meanwhile.
    if (!this.isLive(window, entry)) return notSent(command);
    const tab = this.tabFor(entry);
    const kind = inputKind(command);
    let activeFieldsInFlight = 0;
    const checked = (): string | null =>
      beforeMove() ??
      ((kind === "key" || activeFieldsInFlight > 0) &&
      this.focusedTile(window) !== entry
        ? NOT_SENT_MESSAGE
        : null);
    inheritInputDeadline(refusal, checked);
    return session.dispatchAround(
      target,
      command,
      issuedAt,
      async (send) => {
        // Per-attempt completion: a retried send opens its own focus bracket so
        // an earlier attempt's close cannot release the window turn or signal
        // `end` before the retry's own hand-back settles.
        const moved = Promise.withResolvers<void>();
        let fieldInFlight = false;
        let handBackScheduled = false;
        const markHandBack = (): void => {
          handBackScheduled = true;
        };
        const releaseField = (): boolean => {
          if (!fieldInFlight) return false;
          fieldInFlight = false;
          activeFieldsInFlight -= 1;
          tab.fieldsInFlight -= 1;
          return true;
        };
        const bracketId = randomUUID();
        // A person's focus move into a waiting tab is theirs. Neither
        // guard should attribute it to this input before its turn.
        const release = await this.turnFor(window).acquire(
          kind === "field" ? entry : null,
          remainingInputTime(refusal),
          window.pageEnded.signal,
        );
        if (release === null) throw new Error(NOT_SENT_MESSAGE);
        let result: BeginOutcome;
        try {
          const blocked = beforeMove();
          if (blocked !== null) throw new Error(blocked);
          result = await this.begin(window, entry, bracketId, kind);
        } catch (error) {
          release();
          throw error;
        }
        const scale = result;
        const opened = scale !== "abandoned";
        void moved.promise.then(release);
        if (kind === "press") tab.pressesInFlight += 1;
        if (opened) tab.inFlight += 1;
        // Close a late bracket too, even if this input was abandoned.
        const page = window.pageEnded.signal;
        const closed = moved.promise
          .then(() => window.appHandedBack)
          .then(() => {
            if (handBackScheduled && window.owner === "app") {
              return this.waitForAppFocus(window, page, refusal);
            }
          })
          .then(() => {
            if (opened) tab.inFlight -= 1;
            this.signal(window, { kind: "end", bracketId });
          });
        try {
          if (!opened) throw new Error(NOT_SENT_MESSAGE);
          const refused = beforeMove();
          if (refused !== null) throw new Error(refused);
          if (kind === "field") {
            tab.fieldsInFlight += 1;
            activeFieldsInFlight += 1;
            fieldInFlight = true;
          }
          return await this.inject(
            window,
            entry,
            kind,
            moved.resolve,
            () => send(scale),
            releaseField,
            markHandBack,
            beforeMove,
          );
        } finally {
          const releasedField = releaseField();
          if (
            releasedField &&
            tab.fieldsInFlight === 0 &&
            tab.fieldHandBackDue
          ) {
            tab.fieldHandBackDue = false;
            if (window.owner !== entry) {
              markHandBack();
              this.handBackOrPark(window, entry, null, moved.resolve);
            }
          }
          if (kind === "press") {
            tab.pressesInFlight -= 1;
            // Answered after its hand-back is delivered; one lost with its page
            // leaves no press there the agent's.
            if (tab.pressesInFlight === 0 && window.agentPressIn === entry) {
              window.agentPressIn = null;
            }
            if (
              this.isActive(window) &&
              window.handBacksQueued === 0 &&
              this.mayHoldStray(window, entry)
            ) {
              this.handBack(window, entry, null, null);
            }
          }
          if (this.isStolen(window, entry)) window.parkedIn = entry;
          else if (window.parkedIn === entry) window.parkedIn = null;
          if (!handBackScheduled) moved.resolve();
          await closed;
        }
      },
      checked,
    );
  }

  report(windowId: string, report: BrowserViewAgentFocusReport): void {
    const window = this.windows.get(windowId);
    switch (report.kind) {
      case "guardStarted":
        // Forgotten when its window closes, which ends the following.
        if (this.followAppNavigation(windowId)) {
          this.guards.set(windowId, "running");
        }
        return;
      case "guardStopped":
        this.guards.delete(windowId);
        if (window !== undefined) {
          abandonBegins(window);
          this.answerReclaims(window);
        }
        return;
      // An answer for a bracket no longer pending, from a page since replaced
      // included, changes nothing.
      case "bracketHeld":
        window?.pendingBegins.get(report.bracketId)?.hold();
        return;
      case "bracketOpened":
        window?.pendingBegins
          .get(report.bracketId)
          ?.finish(report.guestScale ?? 1);
        return;
      case "tileTookFocus":
        if (window !== undefined) {
          this.handleTileTookFocus(window, report.registrationId);
        }
        return;
      case "reclaimStarting":
        if (window?.reclaim?.reclaimId === report.reclaimId) {
          window.reclaim.takingBack = true;
        }
        return;
      case "reclaimed":
        if (window !== undefined) {
          this.reclaimAnswered(window, report.reclaimId, report.appFocused);
        }
        return;
      case "appFocused":
        if (window !== undefined) {
          this.handleAppFocused(window, report.reclaimId);
        }
        return;
      case "appFocusesTile": {
        if (window === undefined) return;
        const entry = this.windowEntry(window, report.registrationId);
        if (entry !== undefined) this.takeForPerson(window, entry);
        return;
      }
    }
  }

  private windowEntry(
    window: WindowFocus,
    registrationId: string,
  ): BrowserViewEntry | undefined {
    return Array.from(this.windowEntries(window)).find(
      (candidate) => candidate.identity.registrationId === registrationId,
    );
  }

  /**
   * The window's page saw focus leave it for the tile of an agent input in
   * flight. That input's hand-back lands in the task of the move; focus still
   * there is one it could not take back, and it goes back now.
   */
  private handleTileTookFocus(
    window: WindowFocus,
    registrationId: string,
  ): void {
    const entry = this.windowEntry(window, registrationId);
    if (entry === undefined) return;
    const tab = this.tabs.get(entry);
    if (tab === undefined || tab.inFlight === 0 || tab.fieldsInFlight > 0)
      return;
    if (window.handBacksQueued > 0 || !this.mayHoldStray(window, entry)) return;
    this.handBackOrPark(window, entry, null, noop);
  }

  /**
   * `before-mouse-event` of a guest, before Chromium moves focus for a press.
   * True drops the press, which is only ever one of the guard's own.
   */
  handleGuestMouse(entry: BrowserViewEntry, mouse: MouseInputEvent): boolean {
    if (mouse.type !== "mouseDown") return false;
    const window = this.windows.get(entry.identity.lifecycleWindowId);
    if (window === undefined) return false;
    if (isButtonless(mouse)) {
      return this.deliverOwnPress(window, entry.webContents);
    }
    if (window.agentPressIn === entry) return false;
    // Sent ahead of the move it explains, on the channel the move uses.
    if ((this.tabs.get(entry)?.inFlight ?? 0) > 0) {
      this.signal(window, {
        kind: "personPress",
        registrationId: entry.identity.registrationId,
      });
    }
    // The person's for focus even with a DevTools port open, where
    // `takeInjectedPress` denies it a takeover: Chromium moves focus where it
    // lands, and taking that back would send their typing elsewhere.
    this.takeForPerson(window, entry);
    return false;
  }

  /**
   * {@link takeInjectedPress}, and who sent the press by an exact reading of
   * this one event, or null. A marked press is an agent's. Any other is the
   * person's only while the window runs the guard, where every press sent from
   * here is marked, and no DevTools port is open.
   */
  takePress(entry: BrowserViewEntry): {
    readonly injected: boolean;
    readonly sender: MouseSender | null;
  } {
    const guarded =
      this.guards.get(entry.identity.lifecycleWindowId) === "running";
    const injected = this.takeInjectedPress(entry);
    if (this.isAgentPress(entry)) return { injected, sender: "other" };
    return { injected, sender: guarded && !injected ? "person" : null };
  }

  /**
   * Whether the press a guest's `before-mouse-event` reports may have been
   * injected, whoever sent it. Main sends a press only behind the guard's
   * marker, so with no DevTools port or pipe open any other press is the
   * person's. With one open, a tool there can send a press with no marker, and
   * no press is the person's.
   */
  takeInjectedPress(entry: BrowserViewEntry): boolean {
    return this.isRemoteDebuggingOn() || this.isAgentPress(entry);
  }

  /** Whether the press now arriving in `entry` is one main sent for an agent. */
  private isAgentPress(entry: BrowserViewEntry): boolean {
    return (
      this.windows.get(entry.identity.lifecycleWindowId)?.agentPressIn === entry
    );
  }

  /**
   * The person's focus move into `entry`, about to happen: their press, or
   * app code's focus there, which an agent input in flight must not read as
   * stray and take back.
   */
  private takeForPerson(window: WindowFocus, entry: BrowserViewEntry): void {
    window.personRevision += 1;
    window.owner = entry;
    window.personTook = entry;
    window.parkedIn = null;
    window.handingOn = false;
    window.takenBack = null;
    // An agent input in flight may still take focus from here, as may the app
    // page for a take-back it has not answered; a hand-back needs this tile's
    // debugger, which taking the lease attaches at once, and the emulation
    // set on it hides the move.
    const held =
      (window.inputs > 0 || window.reclaim !== null) && !isAgentTab(entry)
        ? this.holdOwner(entry)
        : Promise.resolve();
    this.syncThenReleaseIfIdle(window, held);
  }

  /**
   * `input-event` of a guest: the move one of the guard's own presses made is
   * done, or the person's press has moved focus to their tile.
   */
  handleGuestInput(entry: BrowserViewEntry, input: InputEvent): void {
    if (input.type !== "mouseDown") return;
    const window = this.windows.get(entry.identity.lifecycleWindowId);
    if (window === undefined) return;
    if (isButtonless(input)) {
      this.ownPressMoved(window, entry.webContents);
      return;
    }
    if (window.owner !== entry) return;
    this.noteOwnerFrame(window);
    this.landedByPerson(window, entry);
  }

  /**
   * Whether `input`, a key that reached `contents`'s `before-input-event`,
   * is the person's own: unmarked, or one of theirs this guard is sending on
   * there, which this takes. Any other marked key is a DevTools client's, an
   * agent's.
   */
  takePersonsKey(contents: object, input: Input): boolean {
    if (!isFromDebugger(input)) return true;
    const sending = this.sendingOn.get(contents);
    if (sending === undefined) return false;
    const at = sending.findIndex(
      (key) =>
        key.key === input.key &&
        key.code === input.code &&
        key.control === input.control &&
        key.meta === input.meta &&
        key.shift === input.shift &&
        key.alt === input.alt,
    );
    if (at === -1) return false;
    sending.splice(at, 1);
    return true;
  }

  /**
   * `before-input-event` of a guest. A key of the person's that reached an
   * agent's tab holding focus they did not give it goes to the owner instead,
   * once focus is back there; so do the keys they type after it until then,
   * the owner's own included. True when the key was taken.
   */
  redirectStrayKey(entry: BrowserViewEntry, input: Input): boolean {
    if (input.type !== "keyDown" && input.type !== "keyUp") return false;
    // An agent's key, or one the guard sent on.
    if (isFromDebugger(input)) return false;
    const window = this.windows.get(entry.identity.lifecycleWindowId);
    if (window === undefined) return false;
    if (
      window.heldKeys.length === 0 &&
      (window.personTook === entry || this.resolveOwner(window) === entry)
    ) {
      this.noteOwnerFrame(window);
      return false;
    }
    // Meant for the owner, so never for the agent's page: held back, and
    // focus handed back once this event is over.
    this.holdKey(window, input, entry);
    return true;
  }

  /**
   * Holds a key of the person's that reached `receivedBy` for the owner it
   * was typed for, read afresh, behind any held before it. It is bound to the
   * owner's frame, read now when Chromium reads focus there, else as last read
   * there; to none when focus was never read there. With no
   * hand-back on its way, one is sent once the key's own event is over:
   * Chromium sends the key's character when that returns, to the page focus
   * is in then, and still in the page that took the key, the character goes
   * no further. The key is sent on whole, frame checked like any other.
   */
  private holdKey(
    window: WindowFocus,
    input: Input,
    receivedBy: FocusOwner,
  ): void {
    const owner = this.resolveOwner(window);
    this.noteOwnerFrame(window);
    const read = window.ownerFrame;
    window.heldKeys.push({
      input,
      owner,
      frame: read !== null && read.owner === owner ? read.frame : null,
    });
    if (window.handBacksQueued > 0 || window.handBackDue) return;
    window.handBackDue = true;
    const from = receivedBy === "app" ? null : receivedBy;
    setImmediate(() => {
      window.handBackDue = false;
      if (this.windows.get(window.windowId) !== window) return;
      // Sent on, or dropped, since; or a hand-back is on its way.
      if (window.heldKeys.length === 0 || window.handBacksQueued > 0) return;
      if (this.handBack(window, from, null, null) === null) {
        window.heldKeys.length = 0;
      }
    });
  }

  /** Whether a tile's `focus` came from an agent, so it must not activate its pane. */
  suppressesTileFocus(entry: BrowserViewEntry): boolean {
    const tab = this.tabs.get(entry);
    const window = this.windows.get(entry.identity.lifecycleWindowId);
    if (tab === undefined || window === undefined) return false;
    if (window.personTook === entry) return false;
    return (
      tab.inFlight > 0 ||
      window.parkedIn === entry ||
      this.holder(window) !== entry
    );
  }

  /** A frame of a guest is about to commit a new document (`noteReadyToCommit`). */
  frameReadyToCommit(entry: BrowserViewEntry, frame: BrowserViewFrame): void {
    const windowId = entry.identity.lifecycleWindowId;
    this.noteReadyToCommit(windowId, entry, entry, frame);
  }

  /**
   * A guest's main frame starts a navigation to a new document: the focus
   * emulation the guard put on the page comes off before it can commit
   * (`liftFocusEmulation`), and stays off until `navigationEnded`.
   */
  navigationStarted(entry: BrowserViewEntry): void {
    const tab = this.tabFor(entry);
    tab.navigating = true;
    const sent = tab.emulation;
    if (sent === null || !this.isEmulated(entry, tab, sent.session)) return;
    tab.emulationDue = sent.session;
    tab.emulation = null;
    liftFocusEmulation(entry.webContents);
  }

  /** A frame of a guest committed a new document, an error page included (`noteCommit`). */
  frameCommitted(
    entry: BrowserViewEntry,
    frame: BrowserViewFrame,
    isMainFrame: boolean,
  ): void {
    this.noteCommit(entry.identity.lifecycleWindowId, entry, entry, frame);
    if (isMainFrame) this.navigationEnded(entry);
  }

  /** A guest has stopped loading: no navigation of its frames is in flight. */
  loadingStopped(entry: BrowserViewEntry): void {
    this.committing.delete(entry);
    this.navigationEnded(entry);
  }

  /** The guest's new document committed, or its navigation went no further: emulation goes back. */
  private navigationEnded(entry: BrowserViewEntry): void {
    const tab = this.tabs.get(entry);
    if (tab === undefined || !tab.navigating) return;
    tab.navigating = false;
    const due = tab.emulationDue;
    tab.emulationDue = null;
    // Every agent tab keeps the guard's emulation; an owner tile's is the
    // window's to decide (`syncEmulation`).
    if (due !== null && isAgentTab(entry)) {
      this.emulateTab(entry, tab, due).catch(() => undefined);
    }
    const window = this.windows.get(entry.identity.lifecycleWindowId);
    if (window !== undefined) void this.syncEmulation(window);
  }

  forget(entry: BrowserViewEntry): void {
    const tab = this.tabs.get(entry);
    this.tabs.delete(entry);
    tab?.ownerLease?.release();
    this.committing.delete(entry);
    const window = this.windows.get(entry.identity.lifecycleWindowId);
    if (window === undefined) return;
    // A closed tab's page answers nothing sent to it.
    this.settleOwnPresses(window, entry.webContents);
    if (window.agentPressIn === entry) window.agentPressIn = null;
    for (const pending of Array.from(window.pendingBegins.values())) {
      if (pending.entry === entry) pending.finish("abandoned");
    }
    if (window.owner === entry) {
      // Focus the guard left on the app page for this tile is the app's now.
      window.owner = "app";
      window.handingOn = false;
      window.takenBack = null;
    }
    if (window.personTook === entry) window.personTook = null;
    if (window.parkedIn === entry) window.parkedIn = null;
    this.releaseIfIdle(window);
  }

  dispose(): void {
    for (const window of Array.from(this.windows.values())) {
      this.disposeWindow(window);
    }
    for (const remove of Array.from(this.appNavigation.values())) remove();
    for (const tab of this.tabs.values()) tab.ownerLease?.release();
    this.tabs.clear();
  }

  private async prepare(
    window: WindowFocus,
    entry: BrowserViewEntry,
    session: BrowserDebugSession,
    budget: object,
    beforeMove: () => string | null,
    skipsPage: () => boolean,
  ): Promise<boolean> {
    const tab = this.tabFor(entry);
    if (session.isReady()) {
      const results = await Promise.allSettled([
        this.emulateTab(entry, tab, session),
        ensureFocusedFrame(
          tab,
          session,
          budget,
          window.pageEnded.signal,
          beforeMove,
          skipsPage,
        ),
      ]);
      for (const result of results) {
        if (result.status !== "rejected") continue;
        log.warn("[browser-view] agent tab focus setup failed", {
          error: describeLogError(result.reason),
        });
      }
      const frame = results[1];
      if (frame?.status === "fulfilled" && frame.value === false) return false;
    }
    if (beforeMove() !== null) return false;
    await this.holdOwnerTile(this.resolveOwner(window), entry);
    if (beforeMove() !== null) return false;
    await this.syncEmulation(window);
    return beforeMove() === null;
  }

  /** The guard's emulation is on the tab's page, sent on `session`'s current attachment. */
  private isEmulated(
    entry: BrowserViewEntry,
    tab: TabFocus,
    session: BrowserDebugSession,
  ): boolean {
    const sent = tab.emulation;
    return (
      sent !== null &&
      sent.session === session &&
      sent.attachment === session.attachment() &&
      !entry.webContents.isDestroyed() &&
      entry.webContents.debugger.isAttached()
    );
  }

  /**
   * Focus emulation on the tab's page, once per attachment of `session`. Sent
   * on the bare attachment: no domain gates it. While the tab's main frame
   * navigates it is only noted, and sent once the navigation ends.
   */
  private emulateTab(
    entry: BrowserViewEntry,
    tab: TabFocus,
    session: BrowserDebugSession,
  ): Promise<void> {
    if (tab.navigating) {
      tab.emulationDue = session;
      return Promise.resolve();
    }
    if (
      this.isEmulated(entry, tab, session) ||
      entry.webContents.isDestroyed() ||
      !entry.webContents.debugger.isAttached()
    ) {
      return Promise.resolve();
    }
    // Recorded when sent, so a navigation starting before the answer lifts it.
    const sent: TabEmulation = { session, attachment: session.attachment() };
    tab.emulation = sent;
    return entry.webContents.debugger
      .sendCommand(
        "Emulation.setFocusEmulationEnabled",
        { enabled: true },
        undefined,
      )
      .then(
        () => undefined,
        (error: unknown) => {
          if (tab.emulation === sent) tab.emulation = null;
          throw error;
        },
      );
  }

  /** Takes the guard's emulation off the tab's page, and drops one due after a navigation. */
  private unemulateTab(entry: BrowserViewEntry, tab: TabFocus): Promise<void> {
    const sent = tab.emulation;
    const on = sent !== null && this.isEmulated(entry, tab, sent.session);
    tab.emulation = null;
    tab.emulationDue = null;
    if (!on) return Promise.resolve();
    return entry.webContents.debugger
      .sendCommand(
        "Emulation.setFocusEmulationEnabled",
        { enabled: false },
        undefined,
      )
      .then(
        () => undefined,
        () => undefined,
      );
  }

  /** The owner, when it is a tile other than `entry` that no agent drives, held as `holdOwner` does. */
  private holdOwnerTile(
    owner: FocusOwner,
    entry: BrowserViewEntry,
  ): Promise<void> {
    if (owner === "app" || owner === entry || isAgentTab(owner)) {
      return Promise.resolve();
    }
    return this.holdOwner(owner);
  }

  /**
   * Attaches the debugger of an owner tile no agent drives, so focus can be
   * handed back to it. Bare: it enables no domain, so the person's page sees
   * nothing an automation client would leave. Attached by the time it returns.
   */
  private holdOwner(owner: BrowserViewEntry): Promise<void> {
    const ownerTab = this.tabFor(owner);
    try {
      ownerTab.ownerLease ??= this.debugSessions.ensure(owner).acquireBare();
    } catch (error) {
      // A tile being closed: there is nothing to hand focus back to.
      log.warn("[browser-view] owner tile debugger unavailable", {
        error: describeLogError(error),
      });
      return Promise.resolve();
    }
    return ownerTab.ownerLease.ready().catch(() => undefined);
  }

  private inject<T>(
    window: WindowFocus,
    entry: BrowserViewEntry,
    kind: InputKind,
    moved: () => void,
    send: () => Promise<T>,
    releaseField: () => void,
    markFieldHandBack: () => void,
    beforeMove: () => string | null,
  ): Promise<T> {
    // The tab may have closed while its bracket opened.
    if (!this.isLive(window, entry)) throw new Error(NOT_SENT_MESSAGE);
    // Where the person's focus is now, not where it was when this was
    // prepared: a key of theirs may have moved it since.
    const owner = this.resolveOwner(window);
    this.noteOwnerFrame(window);
    void this.holdOwnerTile(owner, entry);
    // Into the owner's own tile: a pointer event moves no focus, and a key
    // goes straight in while Chromium has focus there. A press still goes
    // between the marker and the hand-back, so a press of the person's
    // waiting ahead of it in Chromium's queue stays theirs.
    if (
      owner === entry &&
      (kind === "pointer" ||
        ((kind === "key" || kind === "field") &&
          this.focusedTile(window) === entry))
    ) {
      const done = send();
      if (kind === "field") this.tabFor(entry).fieldHandBackDue = false;
      else moved();
      return done;
    }
    const active = this.isActive(window);
    // A key goes where focus is, and an event injected into a window that is
    // behind first focuses its page: both start with focus in the tab. Read
    // from Chromium only: a tab parked as holding focus may have lost it to
    // app code, and a key sent without moving in lands wherever it went.
    if (
      (kind === "key" || kind === "field" || !active) &&
      this.focusedTile(window) !== entry
    ) {
      return this.whileMovedIn(window, entry, beforeMove, () =>
        this.sendAndHandBack(
          window,
          entry,
          kind,
          true,
          moved,
          send,
          releaseField,
          markFieldHandBack,
        ),
      );
    }
    return this.sendAndHandBack(
      window,
      entry,
      kind,
      false,
      moved,
      send,
      releaseField,
      markFieldHandBack,
    );
  }

  /**
   * Sends the input and hands focus back. A press goes between two of the
   * guard's own: a marker before it and the hand-back after it, so Chromium
   * delivers the three in order with nothing between them, and the hand-back
   * lands in the task the press moved focus in, whenever that is.
   */
  private sendAndHandBack<T>(
    window: WindowFocus,
    entry: BrowserViewEntry,
    kind: InputKind,
    movedIn: boolean,
    moved: () => void,
    send: () => Promise<T>,
    releaseField: () => void,
    markFieldHandBack: () => void,
  ): Promise<T> {
    if (kind === "field") {
      // A field edit makes several ordered CDP calls. Keep focus in the guest
      // until the last one is sent, then hand it back even on failure.
      const tab = this.tabFor(entry);
      let sent: Promise<T>;
      try {
        sent = send();
      } catch (error) {
        sent = Promise.reject(error);
      }
      return sent.finally(() => {
        releaseField();
        if (window.owner === entry) {
          tab.fieldHandBackDue = false;
          moved();
          return;
        }
        if (tab.fieldsInFlight > 0) {
          tab.fieldHandBackDue ||= movedIn || this.mayHold(window, entry);
          moved();
          return;
        }
        const due = tab.fieldHandBackDue;
        tab.fieldHandBackDue = false;
        if (due || movedIn || this.mayHold(window, entry)) {
          markFieldHandBack();
          this.handBackOrPark(window, entry, null, moved);
        } else {
          moved();
        }
      });
    }
    if (kind !== "press") {
      const done = send();
      // The guard's own press is known to have moved it here, whatever
      // Chromium reads.
      if (movedIn || this.mayHold(window, entry)) {
        markFieldHandBack();
        this.handBackOrPark(window, entry, null, moved);
      } else {
        moved();
      }
      return done;
    }
    const marker = this.sendOwnPress(window, "app", {
      delivered: () => {
        window.agentPressIn = entry;
        return false;
      },
      moved: noop,
      settled: noop,
    });
    if (marker === null) throw new Error(NOT_SENT_MESSAGE);
    const done = send();
    markFieldHandBack();
    this.handBackOrPark(window, entry, entry, moved);
    return done;
  }

  /**
   * Moves focus into `entry`'s page with the guard's own press and runs
   * `then` in the same task, while focus is there. Chromium delivers that
   * press inside the call unless a lookup is in flight; one it holds is
   * dropped where it lands, and the move is tried again once it is answered.
   */
  private async whileMovedIn<T>(
    window: WindowFocus,
    entry: BrowserViewEntry,
    beforeMove: () => string | null,
    then: () => Promise<T>,
  ): Promise<T> {
    for (;;) {
      if (!this.isLive(window, entry)) throw new Error(NOT_SENT_MESSAGE);
      const refused = beforeMove();
      if (refused !== null) throw new Error(refused);
      let inCall = true;
      let deliveredInCall = false;
      let movedIn = false;
      const answered = this.sendOwnPress(window, entry, {
        delivered: () => {
          deliveredInCall = inCall;
          return inCall;
        },
        moved: () => {
          movedIn = true;
        },
        settled: noop,
      });
      inCall = false;
      // Not sent where it would land: a key would reach the person's owner.
      if (answered === null) throw new Error(NOT_SENT_MESSAGE);
      if (movedIn) return then();
      // Delivered in the call and moving nothing: the page takes no input now.
      if (deliveredInCall) throw new Error(NOT_SENT_MESSAGE);
      // Refused rather than held by a lookup: so would the next one be.
      if (!(await answered)) throw new Error(NOT_SENT_MESSAGE);
    }
  }

  /**
   * Focus an agent input moved into `entry` goes back, or waits there until
   * it can. `closing`: the agent tab whose press this follows, so Chromium
   * delivers it right after that press.
   */
  private handBackOrPark(
    window: WindowFocus,
    entry: BrowserViewEntry,
    closing: BrowserViewEntry | null,
    decided: () => void,
  ): void {
    if (
      this.isActive(window) &&
      this.handBack(window, entry, closing, decided) !== null
    ) {
      return;
    }
    window.parkedIn = entry;
    // Still sent after the press: past it, no press there is the agent's.
    if (closing !== null) {
      this.sendOwnPress(window, "app", {
        delivered: () => {
          if (window.agentPressIn === closing) window.agentPressIn = null;
          return false;
        },
        moved: noop,
        settled: noop,
      });
    }
    decided();
  }

  /**
   * Electron can answer the buttonless press before Blink sees the move into
   * the guest. Closing the bracket then makes that blur look like the person's.
   * Ask the app renderer for a reply after the press, without executing page
   * code. In Electron 45 the reply followed the focus change in our tests.
   * Chromium does not guarantee that order across channels.
   */
  private async waitForAppFocus(
    window: WindowFocus,
    page: AbortSignal,
    budget: object,
  ): Promise<void> {
    if (
      !this.isActive(window) ||
      this.appNavigating.has(window.windowId) ||
      this.guards.get(window.windowId) !== "running"
    )
      return;
    const client = this.debuggerFor(window, "app");
    if (client === null) return;
    await waitForInputBudget(budget, page, () =>
      client.sendCommand("Page.getFrameTree", {}, undefined),
    ).catch(noop);
  }

  private begin(
    window: WindowFocus,
    entry: BrowserViewEntry,
    bracketId: string,
    kind: InputKind,
  ): Promise<BeginOutcome> {
    const { promise, resolve } = Promise.withResolvers<BeginOutcome>();
    const finish = (outcome: BeginOutcome): void => {
      clearTimeout(timer);
      window.pendingBegins.delete(bracketId);
      resolve(outcome);
    };
    const timer = setTimeout(() => {
      finish("abandoned");
    }, BEGIN_ACK_DEADLINE_MS);
    window.pendingBegins.set(bracketId, {
      entry,
      hold: () => {
        clearTimeout(timer);
      },
      finish,
    });
    const sent = this.signal(window, {
      kind: "begin",
      bracketId,
      registrationId: entry.identity.registrationId,
      agentRegistrationIds: this.agentRegistrationIds(window),
      ...(kind === "field" ? { holdsGuestFocus: true } : {}),
    });
    const guard = this.guards.get(window.windowId);
    if (guard === undefined)
      finish(entry.debugSession?.currentGuestScale() ?? 1);
    else if (guard === "replaced" || !sent) finish("abandoned");
    return promise;
  }

  private signal(
    window: WindowFocus,
    signal: BrowserViewAgentFocusSignal,
  ): boolean {
    return this.send(
      window.windowId,
      RunnerHostEvent.browserViewAgentFocusSignal,
      signal,
    );
  }

  /** The tile Chromium reads as holding the window's keyboard focus. */
  private focusedTile(window: WindowFocus): BrowserViewEntry | null {
    for (const entry of this.windowEntries(window)) {
      if (entry.webContents.focusedFrame !== null) return entry;
    }
    return null;
  }

  /**
   * Chromium reads no focused frame in the window: focus is in a page whose
   * frame tree has none yet, such as a tab whose focused iframe was removed,
   * until that page reports one. Which page that is, it does not say.
   */
  private readsNoFocus(window: WindowFocus): boolean {
    // A closed window's page has nothing to read, and Electron throws on it.
    return !window.app.isDestroyed() && window.app.focusedFrame === null;
  }

  /** Focus may be in `entry`'s tab. A wrong yes costs only an extra hand-back. */
  private mayHold(window: WindowFocus, entry: BrowserViewEntry): boolean {
    return this.focusedTile(window) === entry || this.readsNoFocus(window);
  }

  /** Focus may be in `entry`'s tab, and is not the person's there. */
  private mayHoldStray(window: WindowFocus, entry: BrowserViewEntry): boolean {
    return window.owner !== entry && this.mayHold(window, entry);
  }

  /**
   * Where focus is: the tile Chromium reads as holding it, else the tab it was
   * parked in. Never for where an input goes: a wrong yes here costs only an
   * extra hand-back (`parkedIn`).
   */
  private holder(window: WindowFocus): FocusOwner {
    return this.focusedTile(window) ?? window.parkedIn ?? "app";
  }

  private resolveOwner(window: WindowFocus): FocusOwner {
    // With no focused frame to read, Chromium says nothing of whose focus it is.
    if (this.readsNoFocus(window)) return window.owner;
    // Chromium's reading: focus app code moved out of a parked tab is the app's.
    const holder = this.focusedTile(window) ?? "app";
    if (!this.isStray(window, holder)) {
      if (window.owner !== holder) window.personRevision += 1;
      window.owner = holder;
      window.parkedIn = null;
      // Focus seen elsewhere, moved there by the person's keyboard or app
      // code: their last press no longer says where it belongs.
      if (window.personTook !== holder) window.personTook = null;
    }
    return window.owner;
  }

  /**
   * Focus at `holder` is not where the person or app code put it, as far as
   * main can tell yet: an agent's input or the guard did. App page focus is
   * the guard's once the page says it is taking focus back, until that focus
   * has gone on to the owner tile.
   */
  private isStray(window: WindowFocus, holder: FocusOwner): boolean {
    if (holder === "app") {
      return (
        window.owner !== "app" && (isTakingBack(window) || window.handingOn)
      );
    }
    if (window.personTook === holder) return false;
    if (window.parkedIn === holder) return true;
    const tab = this.tabs.get(holder);
    return (
      isAgentTab(holder) &&
      ((tab?.inFlight ?? 0) > 0 || (tab?.pressesInFlight ?? 0) > 0)
    );
  }

  /** Chromium reads the window's focus at `at`. */
  private readsFocusAt(window: WindowFocus, at: FocusOwner): boolean {
    if (at !== "app") return this.focusedTile(window) === at;
    return !this.readsNoFocus(window) && this.focusedTile(window) === null;
  }

  private isStolen(window: WindowFocus, entry: BrowserViewEntry): boolean {
    return window.owner !== entry && this.holder(window) === entry;
  }

  /**
   * Sends focus back to the owner from `from`, the tab it may have gone to;
   * null when that could not be sent, and focus stays put. Decided where
   * Chromium delivers it, which a lookup in flight can make later than now:
   * focus goes to whoever owns it by then, waits in the tab while the window
   * is behind, and goes through the app page while Chromium reads no focused
   * frame. `decided` runs once that is settled; `closing` as in `handBackOrPark`.
   */
  private handBack(
    window: WindowFocus,
    from: BrowserViewEntry | null,
    closing: BrowserViewEntry | null,
    decided: (() => void) | null,
  ): HandBack | null {
    const target = window.owner;
    // Another user of the app page's debugger may have detached it mid-input;
    // a tile's lease attaches its own at once.
    const reachable =
      target === "app" ? this.ensureHost(window) : this.ensureOwner(target);
    if (!reachable) return this.cannotHandBack(window, target);
    const app = Promise.withResolvers<void>();
    const all = Promise.withResolvers<void>();
    let notify = decided;
    const decide = (): void => {
      const run = notify;
      notify = null;
      run?.();
    };
    let finished = false;
    const finish = (onward: HandBack | null): void => {
      if (finished) return;
      finished = true;
      app.resolve(onward?.app);
      all.resolve(onward?.all);
      decide();
    };
    // Counted before it is sent: Chromium usually delivers it inside the
    // send. The tab stays parked until then, so a key meanwhile is still
    // read as stray there; where it lands may park a tab again.
    let queued = true;
    window.handBacksQueued += 1;
    const press = this.sendOwnPress(window, target, {
      delivered: () => {
        queued = false;
        window.handBacksQueued -= 1;
        // Focus moved since by app code or the person's keyboard, which no
        // press reports, is theirs where it is now; a parked tab is not.
        this.resolveOwner(window);
        window.parkedIn = null;
        if (closing !== null && window.agentPressIn === closing) {
          window.agentPressIn = null;
        }
        const lands = this.handBackLands(window, from, target);
        if (lands === "move") return true;
        // Onward through the app page, a tile's reclaim included: brackets
        // close once the app page has applied it.
        if (lands !== null) {
          window.appHandedBack = untilPageEnds(lands.app, window);
        }
        finish(lands);
        return false;
      },
      moved: () => {
        this.landed(window, target);
        decide();
      },
      settled: (moved) => {
        if (queued) {
          window.handBacksQueued -= 1;
          if (closing !== null && window.agentPressIn === closing) {
            window.agentPressIn = null;
          }
        }
        // Its page is gone or took no input: focus stays where it is.
        if (!moved && !finished) {
          this.cannotHandBack(window, target);
          this.leaveStray(window, this.stolenFrom(window, from));
        }
        finish(null);
      },
    });
    if (press === null) {
      window.handBacksQueued -= 1;
      return this.cannotHandBack(window, target);
    }
    window.handedBack = untilPageEnds(all.promise, window);
    if (target === "app") {
      window.appHandedBack = untilPageEnds(app.promise, window);
    }
    return { app: app.promise, all: all.promise };
  }

  /**
   * Where a hand-back press is delivered: "move" lets it move focus to its
   * target now; otherwise what was done instead, if anything.
   */
  private handBackLands(
    window: WindowFocus,
    from: BrowserViewEntry | null,
    target: FocusOwner,
  ): "move" | HandBack | null {
    // Not while the window is behind: the owner's page would read as focused
    // there. Focus waits in the tab for the window's return.
    if (!this.isActive(window)) {
      return this.leaveStray(window, this.stolenFrom(window, from));
    }
    if (this.readsNoFocus(window)) {
      if (this.guards.get(window.windowId) === "running") {
        const reclaiming = this.reclaim(window, from);
        if (reclaiming !== null) {
          // Taken to be in the tab the hand-back came from, as below, until
          // the take-back moves it.
          if (from !== null && from !== window.owner) window.parkedIn = from;
          return reclaiming;
        }
      }
      // Nothing moves focus out now. Chromium names no page holding it, so
      // it is taken to be in the tab the hand-back came from.
      return this.leaveStray(window, from === window.owner ? null : from);
    }
    const holder = this.focusedTile(window) ?? "app";
    // Focus the page is taking back moves on once it has answered.
    if (holder === "app" && window.owner !== "app" && isTakingBack(window)) {
      return this.reclaim(window, from);
    }
    if (window.owner !== target) {
      // Moved while this waited, by the person's press or app code, which
      // left focus where they put it; or the owner tile closed. Onward from
      // here goes to another page's widget.
      if (holder === window.owner) {
        this.landed(window, holder);
        return null;
      }
      return (
        this.handBack(window, from, null, null) ??
        this.leaveStray(window, this.stolenFrom(window, from))
      );
    }
    if (holder === target) {
      this.landed(window, target);
      return null;
    }
    if (holder !== "app") {
      const tab = this.tabs.get(holder);
      if (tab !== undefined && tab.fieldsInFlight > 0) {
        tab.fieldHandBackDue = true;
        return null;
      }
    }
    return "move";
  }

  /**
   * Focus has reached the owner `at`: its held keys go on to it. A take-back
   * still unanswered is no longer needed, and what waits on it settles now.
   * The page may still move focus onto itself for it, so the owner stays
   * emulated until it answers, and that move is not seen there.
   */
  private landed(window: WindowFocus, at: FocusOwner): void {
    window.handingOn = false;
    window.takenBack = null;
    window.parkedIn = null;
    const { reclaim } = window;
    const need = reclaim === null ? null : reclaim.need;
    if (reclaim !== null && need !== null) {
      reclaim.need = null;
      need.settle(SETTLED);
      const held =
        at === "app" || isAgentTab(at) ? Promise.resolve() : this.holdOwner(at);
      void held.then(() => this.syncEmulation(window));
    }
    this.sendHeldKeys(window, at);
    this.noteOwnerFrame(window);
  }

  /** The person's own press, or a key they typed there, has focus at `at`, their owner. */
  private landedByPerson(window: WindowFocus, at: FocusOwner): void {
    const needed = window.reclaim !== null && window.reclaim.need !== null;
    if (window.heldKeys.length === 0 && !needed && !window.handingOn) return;
    if (this.readsFocusAt(window, at)) this.landed(window, at);
  }

  /**
   * A hand-back to `target` could not be sent, or its page took no input.
   * Focus the guard left on the app page for the owner is no longer on its
   * way there: the person's keys reach the app page as usual.
   */
  private cannotHandBack(window: WindowFocus, target: FocusOwner): null {
    if (target === window.owner) {
      window.handingOn = false;
      window.takenBack = null;
    }
    return null;
  }

  /** Reads the frame holding focus in the owner's page, while Chromium reads focus there. */
  private noteOwnerFrame(window: WindowFocus): void {
    const { owner } = window;
    if (window.app.isDestroyed() || !this.readsFocusAt(window, owner)) return;
    const frame = liveFrameKey(
      (owner === "app" ? window.app : owner.webContents).focusedFrame,
    );
    const page = owner === "app" ? window.app : owner;
    window.ownerFrame =
      frame === null || this.committing.get(page)?.has(frame) === true
        ? null
        : { owner, frame };
  }

  /**
   * A frame of `page` is about to commit a new document: Electron reports it
   * before Chromium sends the commit, naming the frame host it commits in.
   * Keys held for the document that frame shows never go into another.
   */
  private noteReadyToCommit(
    windowId: string,
    owner: FocusOwner,
    page: NavigatingPage,
    frame: BrowserViewFrame,
  ): void {
    const committing = frameKey(frame);
    const frames = this.committing.get(page) ?? new Set<string>();
    frames.add(committing);
    this.committing.set(page, frames);
    this.unbindFrame(windowId, owner, page, committing);
  }

  /**
   * A frame of `page` committed a new document, an error page included; keys
   * typed from now on are for it. Keys still bound to that frame were held
   * before the guard heard its ready-to-commit, and are for the old one.
   */
  private noteCommit(
    windowId: string,
    owner: FocusOwner,
    page: NavigatingPage,
    frame: BrowserViewFrame,
  ): void {
    const committed = frameKey(frame);
    this.committing.get(page)?.delete(committed);
    this.unbindFrame(windowId, owner, page, committed);
  }

  /**
   * Keys held for `frame` of `owner`, whose page is `page`, and its last
   * reading, bind nothing more.
   */
  private unbindFrame(
    windowId: string,
    owner: FocusOwner,
    page: NavigatingPage,
    frame: string,
  ): void {
    const window = this.windows.get(windowId);
    if (window === undefined) return;
    if (owner === "app" && page !== window.app) return;
    for (const key of window.heldKeys) {
      if (key.owner === owner && key.frame === frame) key.frame = null;
    }
    const read = window.ownerFrame;
    if (read !== null && read.owner === owner && read.frame === frame) {
      window.ownerFrame = null;
    }
  }

  /**
   * Follows the navigations of a window's own page, from when the guard
   * first knows the window: its page saying it runs the guard, or an agent's
   * first input there. False for a window already gone.
   */
  private followAppNavigation(windowId: string): boolean {
    if (this.appNavigation.has(windowId)) return true;
    const window = this.getWindow(windowId);
    if (window === null || window.isDestroyed()) return false;
    const app = window.webContents;
    if (app.isDestroyed()) return false;
    const onStart = (
      _event: unknown,
      _url: string,
      isInPlace: boolean,
      isMainFrame: boolean,
    ): void => {
      if (!isMainFrame || isInPlace) return;
      this.appNavigating.add(windowId);
      const state = this.windows.get(windowId);
      if (state !== undefined) void this.syncEmulation(state);
    };
    const onReadyToCommit = (
      _details: unknown,
      _url: string,
      isSameDocument: boolean,
      _isMainFrame: boolean,
      processId: number,
      routingId: number,
    ): void => {
      if (!isSameDocument) {
        this.noteReadyToCommit(windowId, "app", app, { processId, routingId });
      }
    };
    // `did-frame-navigate`, and `did-fail-provisional-load`, which Electron
    // reports only for an error page that committed: both say whether it is
    // the main frame, then name the frame, after three other arguments.
    const onCommit = (
      _event: unknown,
      _first: unknown,
      _second: unknown,
      _third: unknown,
      isMainFrame: boolean,
      processId: number,
      routingId: number,
    ): void => {
      this.noteCommit(windowId, "app", app, { processId, routingId });
      if (isMainFrame) {
        this.pageReplaced(windowId, true);
        this.appNavigationEnded(windowId);
      }
    };
    const onStopLoading = (): void => {
      this.committing.delete(app);
      this.appNavigationEnded(windowId);
    };
    const onGone = (): void => {
      this.pageReplaced(windowId, false);
    };
    const remove = (): void => {
      this.appNavigation.delete(windowId);
      this.appNavigating.delete(windowId);
      // Its page said it runs the guard, whether or not an agent acted here.
      this.guards.delete(windowId);
      window.off("closed", remove);
      if (app.isDestroyed()) return;
      app.off("did-start-navigation", onStart);
      app.off(READY_TO_COMMIT_EVENT, onReadyToCommit);
      app.off("did-frame-navigate", onCommit);
      app.off("did-fail-provisional-load", onCommit);
      app.off("did-stop-loading", onStopLoading);
      app.off("render-process-gone", onGone);
    };
    app.on("did-start-navigation", onStart);
    app.on(READY_TO_COMMIT_EVENT, onReadyToCommit);
    app.on("did-frame-navigate", onCommit);
    app.on("did-fail-provisional-load", onCommit);
    app.on("did-stop-loading", onStopLoading);
    app.on("render-process-gone", onGone);
    window.on("closed", remove);
    this.appNavigation.set(windowId, remove);
    return true;
  }

  /** The page's new document committed, or its navigation went no further: emulation goes back. */
  private appNavigationEnded(windowId: string): void {
    if (!this.appNavigating.delete(windowId)) return;
    const window = this.windows.get(windowId);
    if (window !== undefined) void this.syncEmulation(window);
  }

  /**
   * The window's page was replaced, by a new document `committed` in its main
   * frame, an error page included, or its renderer is gone: the page that ran
   * the guard is gone with it. At commit, not at the start: until then the
   * old page still runs, and can answer, and a navigation that does not
   * commit leaves it running. Whatever the old page sent is read by commit;
   * the new page's comes after.
   */
  private pageReplaced(windowId: string, committed: boolean): void {
    if (this.guards.has(windowId)) this.guards.set(windowId, "replaced");
    const window = this.windows.get(windowId);
    if (window === undefined) return;
    this.replacePage(window);
    if (committed) window.pageEnded = new AbortController();
  }

  /** `from`, when focus is in it and is not the person's there. */
  private stolenFrom(
    window: WindowFocus,
    from: BrowserViewEntry | null,
  ): BrowserViewEntry | null {
    return from !== null && this.isStolen(window, from) ? from : null;
  }

  /**
   * Focus stays where a hand-back found it. A tab holding it is parked, so
   * no later input takes that tab for the person's, and the keys held for
   * the owner go: they would hold every later one.
   */
  private leaveStray(
    window: WindowFocus,
    strayIn: BrowserViewEntry | null,
  ): null {
    if (strayIn !== null) window.parkedIn = strayIn;
    window.heldKeys.length = 0;
    return null;
  }

  /** An owner tile's lease attaches its debugger at once. */
  private ensureOwner(owner: BrowserViewEntry): boolean {
    if (!isAgentTab(owner)) void this.holdOwner(owner);
    return (
      !owner.webContents.isDestroyed() &&
      owner.webContents.debugger.isAttached()
    );
  }

  /**
   * Hands focus back by the app page's own report. While the window's focus is
   * in a page with no focused frame, Chromium takes a press into any page as
   * landing where focus already is and moves nothing, and that page keeps the
   * focus once it reports a frame. A frame the app page reports focused takes
   * it back whatever the other page holds, and a press into the owner then
   * moves it, to whoever owns it by then. `app` is answered once the app page
   * has applied the page focus these moves set, `all` once the owner's has.
   * The page holds back the focus events its take-back causes, as it does in
   * a bracket, until main ends it with the same id.
   */
  private reclaim(
    window: WindowFocus,
    from: BrowserViewEntry | null,
  ): HandBack | null {
    const outstanding = window.reclaim;
    if (outstanding !== null) {
      // The page acts on it whenever it gets to it, in the state it is in by
      // then; an answer that leaves focus where nothing reads it asks again.
      outstanding.need ??= reclaimNeed(from);
      outstanding.need.from = from;
      return outstanding.need.handBack;
    }
    const reclaimId = randomUUID();
    if (!this.signal(window, { kind: "reclaim", reclaimId })) return null;
    const need = reclaimNeed(from);
    window.reclaim = { reclaimId, takingBack: false, answered: false, need };
    return need.handBack;
  }

  /**
   * The app page answered its take-back. Its move can come to nothing: the
   * page's `window.focus()` moves nothing while it has yet to hear that focus
   * left it, which Chromium tells it on another channel than this take-back's.
   * Focus still in a tab that is not the owner's goes to the app page by a
   * press then, as the take-back would have moved it: Chromium reads a
   * focused frame there now. Decided again where Chromium delivers it: by
   * then the person may have moved focus, or main moved it back, or the
   * take-back ended. It goes on from where the press lands.
   */
  private reclaimAnswered(
    window: WindowFocus,
    reclaimId: string,
    appFocused: boolean,
  ): void {
    const { reclaim } = window;
    if (reclaim === null || reclaim.reclaimId !== reclaimId) return;
    const strayHeld = (): boolean => {
      if (window.reclaim !== reclaim || !this.isActive(window)) return false;
      const holder = this.focusedTile(window);
      return (
        holder !== null &&
        holder !== window.owner &&
        this.isStray(window, holder)
      );
    };
    if (appFocused || !strayHeld()) {
      this.answerReclaim(window, reclaimId, appFocused);
      return;
    }
    reclaim.answered = true;
    // A second answer, for a take-back already answered, does nothing.
    const answer = (): void => {
      this.answerReclaim(window, reclaimId, false);
    };
    const press = this.ensureHost(window)
      ? this.sendOwnPress(window, "app", {
          delivered: strayHeld,
          moved: answer,
          settled: answer,
        })
      : null;
    if (press === null) answer();
  }

  /**
   * The app page answered its take-back, or never will. The page's hold on
   * the focus events it caused ends once the move on from there is applied.
   */
  private answerReclaim(
    window: WindowFocus,
    reclaimId: string,
    appFocused: boolean,
  ): void {
    const { reclaim } = window;
    if (reclaim === null || reclaim.reclaimId !== reclaimId) return;
    window.reclaim = null;
    window.takenBack = appFocused ? null : reclaimId;
    // Focus left the tab it was taken to be in.
    if (this.readsFocusAt(window, "app")) window.parkedIn = null;
    const { need } = reclaim;
    let next: HandBack;
    if (appFocused) next = this.afterAppFocused(window);
    else if (need === null) next = this.afterUnneededReclaim(window);
    else next = this.afterReclaim(window, need.from);
    // Nothing of the take-back's left to move on.
    if (next === SETTLED && !window.handingOn) window.takenBack = null;
    // Where Chromium reads focus now: keys for a page the person has since
    // left go.
    if (!this.readsNoFocus(window)) {
      this.sendHeldKeys(window, this.focusedTile(window) ?? "app");
    }
    need?.settle(next);
    void next.app.then(() => {
      this.signal(window, { kind: "end", bracketId: reclaimId });
    });
    this.afterLastHandBack(window, () => {
      this.releaseIfIdle(window);
    });
  }

  /**
   * The app page took focus back: on to the owner, or back to the tab while
   * the window is behind.
   */
  private afterReclaim(
    window: WindowFocus,
    from: BrowserViewEntry | null,
  ): HandBack {
    if (!this.isActive(window)) {
      window.heldKeys.length = 0;
      return this.parkAway(window, from);
    }
    // Still no focused frame to read: the take-back moved nothing, and
    // asking again now would meet the same. Focus stays taken to be in the
    // tab it was parked in, with the keys held for the owner, until the
    // person's next key, press or return to the window hands it back again.
    if (this.readsNoFocus(window)) return SETTLED;
    if (window.owner === "app") {
      // Landed only where Chromium reads it. Read in a tab the guard left it
      // in, a press that moved nothing leaves it parked there with the keys;
      // in a tile app code focused, it is the app's choice, and stays.
      if (this.readsFocusAt(window, "app")) {
        this.landed(window, "app");
      } else if (this.resolveOwner(window) === "app") {
        window.parkedIn = this.focusedTile(window) ?? window.parkedIn;
      }
      return SETTLED;
    }
    return this.handOn(window, from);
  }

  /**
   * The person or app code put focus on the app page, or in a tile, while a
   * take-back was on its way, so the page took nothing back: the focus is
   * theirs, unless the person has pressed elsewhere since, which moved it on.
   */
  private afterAppFocused(window: WindowFocus): HandBack {
    if (!this.readsFocusAt(window, "app")) return SETTLED;
    this.takeAppFocus(window);
    this.landed(window, "app");
    void this.syncEmulation(window);
    return SETTLED;
  }

  /**
   * A take-back answered after focus reached the owner some other way. The
   * page may have moved focus onto itself for it all the same, from a tile
   * it still took for its own: that goes on to the owner.
   */
  private afterUnneededReclaim(window: WindowFocus): HandBack {
    if (window.owner === "app" || !this.readsFocusAt(window, "app")) {
      return SETTLED;
    }
    if (!this.isActive(window)) return this.parkAway(window, null);
    return this.handOn(window, null);
  }

  /**
   * The person or app code put focus on an element of the app page inside a
   * bracket: the focus is theirs while the app page still holds it. Read
   * elsewhere, a move has decided since, and is not undone here: a hand-back
   * leaves focus the person or app code put on the app page where it is, and
   * a take-back's hand-on goes to the tile the person last chose.
   * `reclaimId`: the take-back the page had last taken focus back for, when
   * the move came after it.
   */
  private handleAppFocused(
    window: WindowFocus,
    reclaimId: string | null,
  ): void {
    const { reclaim } = window;
    if (reclaim !== null) {
      // A take-back still unanswered says so itself. One answered while
      // main's press moves its focus: the page reports in order, so this
      // move came after the answer, whatever take-back the page names (a
      // blur since clears it), and is the app's; the press is not needed.
      if (reclaim.answered && this.readsFocusAt(window, "app")) {
        this.answerReclaim(window, reclaim.reclaimId, true);
      }
      return;
    }
    if (!this.readsFocusAt(window, "app")) return;
    // Focus a take-back left here is the guard's on its way to the owner:
    // only a move made after it is the app's.
    if (window.takenBack !== null && reclaimId !== window.takenBack) return;
    this.takeAppFocus(window);
    this.landed(window, "app");
    void this.syncEmulation(window);
  }

  /** Focus on the app page is the person's or app code's. */
  private takeAppFocus(window: WindowFocus): void {
    window.personRevision += 1;
    window.owner = "app";
    window.personTook = null;
    window.parkedIn = null;
    window.handingOn = false;
    window.takenBack = null;
  }

  /**
   * Focus a take-back put on the app page goes on to the owner tile, attached
   * first. Keys typed for the app page before the person left it go in
   * first, while focus is there. The owner's press takes page focus off the
   * app page again; a release moves no focus, and is answered after it.
   */
  private handOn(window: WindowFocus, from: BrowserViewEntry | null): HandBack {
    this.sendHeldKeys(window, "app");
    window.handingOn = this.readsFocusAt(window, "app");
    const toOwner = this.handBack(window, from, null, null);
    if (toOwner === null) {
      window.heldKeys.length = 0;
      return SETTLED;
    }
    const release =
      this.sendWithoutButton(window, "app", RELEASE) ?? Promise.resolve();
    return {
      app: Promise.all([toOwner.all, release]).then(noop),
      all: toOwner.all,
    };
  }

  /**
   * The app page took page focus for a take-back while its window is behind:
   * a press into the tab takes it off again, and focus waits there for the
   * window's return. With the tab gone it waits on the app page.
   */
  private parkAway(
    window: WindowFocus,
    from: BrowserViewEntry | null,
  ): HandBack {
    if (from === null || !this.isLive(window, from)) {
      window.handingOn =
        window.owner !== "app" && this.readsFocusAt(window, "app");
      return SETTLED;
    }
    window.parkedIn = from;
    const back = this.sendOwnPress(window, from, {
      delivered: () =>
        !this.isActive(window) && this.readsFocusAt(window, "app"),
      moved: noop,
      settled: noop,
    });
    if (back === null) return SETTLED;
    const answered = back.then(noop);
    return { app: answered, all: answered };
  }

  /** Answers the take-back the app page will not, so it falls through to its press. */
  private answerReclaims(window: WindowFocus): void {
    if (window.reclaim !== null) {
      this.answerReclaim(window, window.reclaim.reclaimId, false);
    }
  }

  /** Runs `then` once the last hand-back, and any made while it is awaited, is applied. */
  private afterLastHandBack(window: WindowFocus, then: () => void): void {
    const last = window.handedBack;
    void last.then(() => {
      if (window.handedBack === last) then();
      else this.afterLastHandBack(window, then);
    });
  }

  /** A closed window is not focused, and is not asked. */
  private isActive(window: WindowFocus): boolean {
    return !window.window.isDestroyed() && window.window.isFocused();
  }

  /**
   * Sends one of the guard's own presses to `target`'s page: buttonless, so
   * Blink drops it and no page sees it. Chromium moves focus into that page
   * where it delivers it, unless `delivered` drops it there. Answered once
   * that page has handled it, with whether Chromium took it rather than
   * refusing it; null when it could not be sent.
   */
  private sendOwnPress(
    window: WindowFocus,
    target: FocusOwner,
    handlers: OwnPressHandlers,
  ): Promise<boolean> | null {
    const press: OwnPress = {
      target,
      contents: target === "app" ? window.app : target.webContents,
      handlers,
      state: "pending",
    };
    window.ownPresses.push(press);
    const answered = this.sendWithoutButton(window, target, PRESS);
    if (answered === null) {
      this.dropQueued(window, press);
      return null;
    }
    return answered.then((taken) => {
      this.settleOwnPress(window, press);
      return taken;
    });
  }

  /** Where Chromium delivers a buttonless press: true drops it. */
  private deliverOwnPress(window: WindowFocus, contents: object): boolean {
    const at = window.ownPresses.findIndex(
      (press) => press.contents === contents,
    );
    // An agent's own buttonless press.
    if (at === -1) return false;
    const [press] = window.ownPresses.splice(at, 1);
    if (press === undefined) return false;
    if (!press.handlers.delivered()) return true;
    window.moving = press;
    return false;
  }

  /** After Chromium moved focus for the own press let through where it landed. */
  private ownPressMoved(window: WindowFocus, contents: object): void {
    const press = window.moving;
    if (press === null || press.contents !== contents) return;
    window.moving = null;
    press.state = "moved";
    press.handlers.moved();
  }

  private settleOwnPress(window: WindowFocus, press: OwnPress): void {
    if (press.state === "settled") return;
    this.dropQueued(window, press);
    if (window.moving === press) window.moving = null;
    const moved = press.state === "moved";
    press.state = "settled";
    press.handlers.settled(moved);
    // The last one to land was what kept an idle guard attached.
    if (window.ownPresses.length === 0) this.releaseIfIdle(window);
  }

  private dropQueued(window: WindowFocus, press: OwnPress): void {
    const at = window.ownPresses.indexOf(press);
    if (at !== -1) window.ownPresses.splice(at, 1);
  }

  /** Every own press sent to `contents`, or to any page when null, is settled unmoved. */
  private settleOwnPresses(window: WindowFocus, contents: object | null): void {
    const gone = window.ownPresses.filter(
      (press) => contents === null || press.contents === contents,
    );
    if (
      window.moving !== null &&
      (contents === null || window.moving.contents === contents)
    ) {
      gone.push(window.moving);
    }
    for (const press of gone) this.settleOwnPress(window, press);
  }

  /**
   * Focus is at `at`: the keys held for it go on, in order, and Chromium
   * sends an injected key to the frame holding focus. The owner's stay held
   * while focus only passes through `at`. Any other was typed for a page the
   * person or app code has since left, and is dropped rather than sent to
   * another. So is one for a page that has gone, and one whose frame is not
   * the one focus is back in, on the document it was typed for. A focused
   * frame whose renderer is gone takes none: Chromium would send them to the
   * page's root frame instead.
   */
  private sendHeldKeys(window: WindowFocus, at: FocusOwner): void {
    if (window.heldKeys.length === 0) return;
    const keys = window.heldKeys.splice(0);
    const { owner } = window;
    window.heldKeys.push(
      ...keys.filter((key) => at !== owner && key.owner === owner),
    );
    const sending = keys.filter((key) => key.owner === at);
    if (sending.length === 0 || !this.readsFocusAt(window, at)) return;
    // The guard lets go of the app page's debugger when idle, and a tile the
    // person took holds no attachment until a hand-back needs it.
    const guarded = window.hostHold !== null;
    const reachable =
      at === "app" ? this.ensureHost(window) : this.ensureOwner(at);
    const atDebugger = reachable ? this.debuggerFor(window, at) : null;
    if (atDebugger === null) return;
    // Attached for these keys alone: let go again once idle.
    if (at === "app" && !guarded) {
      this.syncThenReleaseIfIdle(window, Promise.resolve());
    }
    const page = at === "app" ? window.app : at.webContents;
    // The frame Chromium sends them to.
    const into = liveFrameKey(page.focusedFrame);
    if (into === null) return;
    const sentOn = this.sendingOnTo(page);
    for (const key of sending) {
      if (key.frame !== into) continue;
      // Before it goes: Chromium may hand it to the page while it is sent.
      const vouched = key.input.type === "keyDown" ? sentOn : null;
      vouched?.push(key.input);
      const answered = heldKeyEvents(key.input).map((params) =>
        atDebugger
          .sendCommand("Input.dispatchKeyEvent", params, undefined)
          .catch(() => undefined),
      );
      if (vouched === null) continue;
      void Promise.all(answered).then(() => {
        const left = vouched.indexOf(key.input);
        if (left !== -1) vouched.splice(left, 1);
      });
    }
  }

  private sendingOnTo(contents: object): Input[] {
    const sending = this.sendingOn.get(contents) ?? [];
    this.sendingOn.set(contents, sending);
    return sending;
  }

  /**
   * Sends buttonless mouse events to `target`'s page, which Blink drops;
   * answered once that page has handled them, with whether Chromium took
   * every one. Null when they could not be sent.
   */
  private sendWithoutButton(
    window: WindowFocus,
    target: FocusOwner,
    types: readonly ButtonlessMouseEvent[],
  ): Promise<boolean> | null {
    const browserDebugger = this.debuggerFor(window, target);
    if (browserDebugger === null) return null;
    try {
      const answers = types.map((type) =>
        browserDebugger
          .sendCommand(
            "Input.dispatchMouseEvent",
            { type, ...OFF_VIEW_POINT, button: "none" },
            undefined,
          )
          .then(
            () => true,
            () => false,
          ),
      );
      return Promise.all(answers).then((taken) => taken.every((took) => took));
    } catch (error) {
      log.warn("[browser-view] focus hand-back failed", {
        error: describeLogError(error),
      });
      return null;
    }
  }

  private debuggerFor(
    window: WindowFocus,
    target: FocusOwner,
  ): BrowserViewDebugger | null {
    const contents = target === "app" ? window.app : target.webContents;
    if (contents.isDestroyed() || !contents.debugger.isAttached()) return null;
    return contents.debugger;
  }

  /** Emulation on the owner while the window is focused; agent tabs keep theirs. */
  private async syncEmulation(window: WindowFocus): Promise<void> {
    const focused = this.isActive(window);
    const work: Promise<unknown>[] = [];
    // Only while the guard holds the page: an attachment another user made
    // outlives the guard's release, and would keep the emulation with it.
    // Never across a navigation of the page (`liftFocusEmulation`).
    const appWanted =
      focused &&
      window.owner === "app" &&
      window.hostHold !== null &&
      !this.appNavigating.has(window.windowId);
    if (
      window.appEmulated !== appWanted &&
      this.debuggerFor(window, "app") !== null
    ) {
      window.appEmulated = appWanted;
      work.push(
        window.app.debugger.sendCommand(
          "Emulation.setFocusEmulationEnabled",
          { enabled: appWanted },
          undefined,
        ),
      );
    }
    for (const entry of this.windowEntries(window)) {
      const tab = this.tabs.get(entry);
      // The session the owner lease came from.
      const session = entry.debugSession;
      if (tab === undefined || tab.ownerLease === null || session === null) {
        continue;
      }
      // An owner tile an agent has since started driving keeps the
      // emulation every agent tab has.
      if (isAgentTab(entry) || (focused && window.owner === entry)) {
        work.push(this.emulateTab(entry, tab, session));
      } else {
        work.push(this.unemulateTab(entry, tab));
      }
    }
    await Promise.allSettled(work);
  }

  private windowFocus(windowId: string): WindowFocus | null {
    const known = this.windows.get(windowId);
    if (known !== undefined) return known;
    const window = this.getWindow(windowId);
    if (window === null || window.isDestroyed()) return null;
    const app = window.webContents;
    if (app.isDestroyed()) return null;
    const onFocus = (): void => {
      this.handleWindowFocus(state);
    };
    const onBlur = (): void => {
      void this.syncEmulation(state);
    };
    const onClosed = (): void => {
      this.disposeWindow(state);
    };
    const onAppMouse = (
      event: { preventDefault: () => void },
      mouse: MouseInputEvent,
    ): void => {
      if (mouse.type !== "mouseDown") return;
      if (isButtonless(mouse)) {
        if (this.deliverOwnPress(state, app)) event.preventDefault();
        return;
      }
      this.takeAppFocus(state);
      this.syncThenReleaseIfIdle(state, Promise.resolve());
    };
    const onAppInput = (_event: unknown, input: InputEvent): void => {
      if (input.type !== "mouseDown") return;
      if (isButtonless(input)) {
        this.ownPressMoved(state, app);
      } else if (state.owner === "app") {
        this.noteOwnerFrame(state);
        this.landedByPerson(state, "app");
      }
    };
    const isHolding = (): boolean =>
      state.heldKeys.length > 0 || this.isStray(state, "app");
    // Whether `onAppKey` takes this key to send on later, for the page's
    // other key listeners (`noteAppKeyHolder`).
    const holdsKey = (input: Input): boolean =>
      (input.type === "keyDown" || input.type === "keyUp") &&
      !isFromDebugger(input) &&
      isHolding();
    // Keys the person types after ones held for a hand-back wait behind
    // them, and so do keys that reach the app page while the guard has focus
    // there for the owner tile.
    const onAppKey = (
      event: { preventDefault: () => void },
      input: Input,
    ): void => {
      if (input.type !== "keyDown" && input.type !== "keyUp") return;
      // An agent's key runs no menu item.
      const fromDebugger = isFromDebugger(input);
      if (input.type === "keyDown") {
        const persons = this.takePersonsKey(app, input);
        app.setIgnoreMenuShortcuts(!persons);
        if (persons && fromDebugger) {
          // The app's regular reload listener skips debugger input.
          recordTabReloadKey(input, undefined, process.platform);
        }
      }
      if (fromDebugger) return;
      if (!isHolding()) {
        // Typed where focus is the person's or app code's: a take-back
        // answered after it leaves focus there.
        const owner = this.resolveOwner(state);
        this.noteOwnerFrame(state);
        if (owner === "app") this.landedByPerson(state, "app");
        return;
      }
      event.preventDefault();
      this.holdKey(state, input, "app");
    };
    // Detached from outside the holds, DevTools opening included: what the
    // guard put on that attachment is gone with it.
    const onHostDetach = (): void => {
      state.appEmulated = false;
    };
    window.on("focus", onFocus);
    window.on("blur", onBlur);
    window.on("closed", onClosed);
    app.on("before-mouse-event", onAppMouse);
    app.on("input-event", onAppInput);
    app.on("before-input-event", onAppKey);
    noteAppKeyHolder(app, holdsKey);
    app.debugger.on("detach", onHostDetach);
    const state: WindowFocus = {
      windowId,
      window,
      app,
      owner: "app",
      personRevision: 0,
      ownerFrame: null,
      personTook: null,
      parkedIn: null,
      hostHold: null,
      inputs: 0,
      handedBack: Promise.resolve(),
      appHandedBack: Promise.resolve(),
      pageEnded: new AbortController(),
      appEmulated: false,
      pendingBegins: new Map(),
      reclaim: null,
      handingOn: false,
      takenBack: null,
      ownPresses: [],
      moving: null,
      agentPressIn: null,
      handBacksQueued: 0,
      heldKeys: [],
      handBackDue: false,
      removeListeners: () => {
        window.off("focus", onFocus);
        window.off("blur", onBlur);
        window.off("closed", onClosed);
        noteAppKeyHolder(app, null);
        if (app.isDestroyed()) return;
        app.off("before-mouse-event", onAppMouse);
        app.off("input-event", onAppInput);
        app.off("before-input-event", onAppKey);
        app.debugger.off("detach", onHostDetach);
      },
    };
    this.windows.set(windowId, state);
    this.followAppNavigation(windowId);
    return state;
  }

  /** Back from another app: focus goes to the owner before any key arrives. */
  private handleWindowFocus(window: WindowFocus): void {
    const stray = this.strayHolder(window);
    // Moved on from the app page while away, by app code: no longer the guard's.
    if (window.handingOn && !this.readsFocusAt(window, "app")) {
      window.handingOn = false;
      window.takenBack = null;
    }
    if (window.handBacksQueued === 0 && (stray !== null || window.handingOn)) {
      this.handBack(window, stray, null, null);
    }
    this.settleParked(window);
  }

  /**
   * After a hand-back that may not have been sent: a tab still holding focus
   * stays parked, and keeps the guard; otherwise an idle guard lets go once
   * the owner's page has the focus.
   */
  private settleParked(window: WindowFocus): void {
    window.parkedIn = this.strayHolder(window);
    this.afterLastHandBack(window, () => {
      void this.syncEmulation(window).then(() => {
        this.releaseIfIdle(window);
      });
    });
  }

  /** A tile holding focus an agent's input left there: parked, or an agent's read as holding it. */
  private strayHolder(window: WindowFocus): BrowserViewEntry | null {
    const holder = this.holder(window);
    if (holder === "app" || holder === window.owner) return null;
    if (window.personTook === holder) return null;
    return window.parkedIn === holder || isAgentTab(holder) ? holder : null;
  }

  /** After a person's own focus change: emulation follows it, and an idle guard lets go. */
  private syncThenReleaseIfIdle(
    window: WindowFocus,
    ownerReady: Promise<void>,
  ): void {
    void ownerReady
      .then(() => this.syncEmulation(window))
      .then(() => {
        this.releaseIfIdle(window);
      });
  }

  /** Attaches the host page's debugger; false leaves the window unguarded. */
  private ensureHost(window: WindowFocus): boolean {
    if (window.app.isDestroyed()) return false;
    if (window.hostHold !== null) return window.hostHold.ensureAttached();
    window.hostHold = holdPageDebugger(window.app.debugger);
    return window.hostHold !== null;
  }

  private releaseIfIdle(window: WindowFocus): void {
    if (this.windows.get(window.windowId) !== window) return;
    if (window.inputs > 0 || window.parkedIn !== null) return;
    // The guard's presses still to land need the debuggers they were sent on.
    if (window.ownPresses.length > 0) return;
    // The app page may still move focus onto itself for a take-back, or has,
    // on its way to the owner: hidden by emulation, and handed on.
    if (window.reclaim !== null || window.handingOn) return;
    this.release(window);
  }

  private release(window: WindowFocus): void {
    this.releaseOwnerLeases(window);
    const hold = window.hostHold;
    const emulated = window.appEmulated;
    window.hostHold = null;
    window.appEmulated = false;
    if (hold === null) return;
    // What the guard put on the page comes off with its hold: another holder
    // keeps the attachment.
    if (
      emulated &&
      !window.app.isDestroyed() &&
      window.app.debugger.isAttached()
    ) {
      void window.app.debugger
        .sendCommand(
          "Emulation.setFocusEmulationEnabled",
          { enabled: false },
          undefined,
        )
        .catch(() => undefined);
    }
    hold.release();
  }

  private releaseOwnerLeases(window: WindowFocus): void {
    for (const entry of this.windowEntries(window)) {
      const tab = this.tabs.get(entry);
      if (tab === undefined || tab.ownerLease === null) continue;
      // An agent now driving the tile keeps the emulation, and its record.
      if (!isAgentTab(entry)) void this.unemulateTab(entry, tab);
      tab.ownerLease.release();
      tab.ownerLease = null;
    }
  }

  /**
   * The app page was replaced or lost: nothing it held will answer, a bracket
   * it opened no longer holds, and until the next page says it runs the
   * guard no input is sent into this window.
   */
  private replacePage(window: WindowFocus): void {
    window.pageEnded.abort();
    // Typed for the page that went.
    window.heldKeys.length = 0;
    this.answerReclaims(window);
    abandonBegins(window);
  }

  private disposeWindow(window: WindowFocus): void {
    if (this.windows.get(window.windowId) !== window) return;
    this.windows.delete(window.windowId);
    window.removeListeners();
    this.guards.delete(window.windowId);
    window.pageEnded.abort();
    this.answerReclaims(window);
    abandonBegins(window);
    this.settleOwnPresses(window, null);
    window.heldKeys.length = 0;
    this.release(window);
  }

  /** The tab still open, in a window still guarded here. */
  private isLive(window: WindowFocus, entry: BrowserViewEntry): boolean {
    return (
      this.windows.get(window.windowId) === window &&
      entry.closePromise === null &&
      !entry.webContents.isDestroyed()
    );
  }

  private agentRegistrationIds(window: WindowFocus): string[] {
    const ids: string[] = [];
    for (const entry of this.windowEntries(window)) {
      if (isAgentTab(entry)) ids.push(entry.identity.registrationId);
    }
    return ids;
  }

  private *windowEntries(window: WindowFocus): Generator<BrowserViewEntry> {
    for (const entry of this.entries.guestValues()) {
      if (entry.identity.lifecycleWindowId !== window.windowId) continue;
      if (entry.closePromise !== null || entry.webContents.isDestroyed()) {
        continue;
      }
      yield entry;
    }
  }

  private tabFor(entry: BrowserViewEntry): TabFocus {
    const known = this.tabs.get(entry);
    if (known !== undefined) return known;
    const tab: TabFocus = {
      inFlight: 0,
      fieldsInFlight: 0,
      fieldHandBackDue: false,
      pressesInFlight: 0,
      emulation: null,
      focusWorld: null,
      ownerLease: null,
      navigating: false,
      emulationDue: null,
    };
    this.tabs.set(entry, tab);
    return tab;
  }
}

function inputKind(command: BrowserCdpInputCommand): InputKind {
  if (
    command.kind === "cdpApplyTextEdit" ||
    command.kind === "cdpTouchMenuAction"
  )
    return "field";
  if (command.kind === "cdpDispatchTouchEvent") {
    return command.type === "touchStart" ? "press" : "pointer";
  }
  if (
    command.kind !== "cdpDispatchMouseEvent" &&
    command.kind !== "cdpDispatchPointerEvent"
  ) {
    return "key";
  }
  return command.type === "mousePressed" ? "press" : "pointer";
}

function isAgentTab(entry: BrowserViewEntry): boolean {
  return entry.agentCdpLease !== null;
}

/** The person's presses always have a button; the guard's never do. */
export function isButtonless(event: MouseInputEvent | InputEvent): boolean {
  const button: unknown = Reflect.get(event, "button");
  return button === "none";
}

/** CDP's default button is none. */
function isButtonlessPress(command: BrowserCdpInputCommand): boolean {
  return (
    (command.kind === "cdpDispatchMouseEvent" ||
      command.kind === "cdpDispatchPointerEvent") &&
    command.type === "mousePressed" &&
    (command.button === null || command.button === "none")
  );
}

/** A key, wheel or touch a DevTools client dispatched (`FROM_DEBUGGER`). */
export function isFromDebugger(input: Input | InputEvent): boolean {
  const modifiers: unknown = Reflect.get(input, "_modifiers");
  return typeof modifiers === "number" && (modifiers & FROM_DEBUGGER) !== 0;
}

function noop(): void {}

const NOT_SENT_MESSAGE =
  "Input not sent: the app window was reloading or not responding, or the tab closed";

/** What an agent gets for an input that was not sent; it can retry it. */
function notSent(command: BrowserCdpInputCommand): BrowserCdpResult {
  return inputRefused(command, NOT_SENT_MESSAGE);
}

function inputRefused(
  command: BrowserCdpInputCommand,
  reason: string,
): BrowserCdpResult {
  return {
    kind: command.kind,
    ok: false,
    error: {
      kind: "cdp_error",
      message: command.kind === "cdpApplyTextEdit" ? NOT_SENT_MESSAGE : reason,
      code: null,
    },
  };
}

function abandonBegins(window: WindowFocus): void {
  for (const pending of Array.from(window.pendingBegins.values())) {
    pending.finish("abandoned");
  }
}

function isTakingBack(window: WindowFocus): boolean {
  return window.reclaim !== null && window.reclaim.takingBack;
}

/**
 * Settled once `applied` is, or once the window's page ends first. The page
 * outlives many hand-backs, and keeps nothing for one once it settles.
 */
function untilPageEnds(
  applied: Promise<void>,
  window: WindowFocus,
): Promise<void> {
  return untilAborted(applied, window.pageEnded.signal).catch(noop);
}

function frameKey(frame: BrowserViewFrame): string {
  return `${String(frame.processId)}:${String(frame.routingId)}`;
}

/** Null for no frame, or one whose renderer is gone. */
function liveFrameKey(frame: BrowserViewFocusedFrame | null): string | null {
  return frame === null || frame.isDestroyed() ? null : frameKey(frame);
}

function reclaimNeed(from: BrowserViewEntry | null): ReclaimNeed {
  const app = Promise.withResolvers<void>();
  const all = Promise.withResolvers<void>();
  return {
    from,
    handBack: { app: app.promise, all: all.promise },
    settle: (next) => {
      app.resolve(next.app);
      all.resolve(next.all);
    },
  };
}

/**
 * Takes the guard's focus emulation off a page whose main frame starts a
 * navigation to a new document. A frame swapped out at commit turns off the
 * emulation its debugger session still has after its document has shut
 * down, and on an unfocused page Blink then updates that frame's dead
 * selection and the renderer crashes. From a navigation's start until every
 * navigation of the page finishes, DevTools holds back commands to it. The
 * guard hears the start first, since Electron watches a page from its
 * creation and DevTools only from its first use, so this one goes out
 * before the commit; one sent while another navigation is outstanding is
 * held until after it. A restore sent at a commit is held the same way,
 * and so never reaches a document an outstanding navigation replaces.
 */
function liftFocusEmulation(page: {
  readonly debugger: BrowserViewDebugger;
  isDestroyed(): boolean;
}): void {
  if (page.isDestroyed() || !page.debugger.isAttached()) return;
  void page.debugger
    .sendCommand(
      "Emulation.setFocusEmulationEnabled",
      { enabled: false },
      undefined,
    )
    .catch(() => undefined);
}

/**
 * Runs `ENSURE_FOCUSED_FRAME` in the tab's main frame, in an isolated world
 * out of the page's reach, kept for the attachment until its document goes.
 */
async function ensureFocusedFrame(
  tab: TabFocus,
  session: BrowserDebugSession,
  budget: object,
  signal: AbortSignal,
  beforeMove: () => string | null,
  skipsPage: () => boolean,
): Promise<boolean> {
  if (skipsPage()) return beforeMove() === null;
  const attachment = session.attachment();
  const known =
    tab.focusWorld?.attachment === attachment ? tab.focusWorld.contextId : null;
  if (beforeMove() !== null) return false;
  if (known !== null && (await evaluateIn(session, known, skipsPage)))
    return beforeMove() === null;
  if (beforeMove() !== null || session.attachment() !== attachment)
    return false;
  if (skipsPage()) return true;
  const tree = await unlessPageChanges(
    waitForInputBudget(budget, signal, () =>
      session.sendCommand("Page.getFrameTree", {}, undefined),
    ),
    skipsPage,
  );
  if (tree === null) return beforeMove() === null;
  if (
    tree.kind === "expired" ||
    beforeMove() !== null ||
    session.attachment() !== attachment
  )
    return false;
  const frameId = readMainFrameId(tree.value);
  if (frameId === null || skipsPage()) return true;
  const world = await unlessPageChanges(
    waitForInputBudget(budget, signal, () =>
      session.sendCommand(
        "Page.createIsolatedWorld",
        { frameId, worldName: FOCUS_WORLD_NAME },
        undefined,
      ),
    ),
    skipsPage,
  );
  if (world === null) return beforeMove() === null;
  if (
    world.kind === "expired" ||
    beforeMove() !== null ||
    session.attachment() !== attachment
  )
    return false;
  const contextId = readNumberField(world.value, "executionContextId");
  if (contextId === null) return true;
  tab.focusWorld = { attachment, contextId };
  if (skipsPage()) return true;
  await evaluateIn(session, contextId, skipsPage);
  return beforeMove() === null;
}

/**
 * The page's answer, or `null` once a load that started meanwhile holds it
 * back. All that is asked here may still run late: it changes nothing in a
 * page where something has focus.
 */
async function unlessPageChanges<T>(
  answer: Promise<T>,
  skipsPage: () => boolean,
): Promise<T | null> {
  const heldBack = Promise.withResolvers<null>();
  const looking = setInterval(() => {
    if (skipsPage()) heldBack.resolve(null);
  }, PAGE_CHANGE_LOOK_MS);
  try {
    return await Promise.race([answer, heldBack.promise]);
  } finally {
    clearInterval(looking);
  }
}

/** False when the context is gone with its document. */
async function evaluateIn(
  session: BrowserDebugSession,
  contextId: number,
  skipsPage: () => boolean,
): Promise<boolean> {
  try {
    await unlessPageChanges(
      session.sendMutatingCommand(
        "Runtime.evaluate",
        { expression: ENSURE_FOCUSED_FRAME, contextId },
        undefined,
      ),
      skipsPage,
    );
    return true;
  } catch {
    return false;
  }
}

function readMainFrameId(tree: unknown): string | null {
  if (typeof tree !== "object" || tree === null) return null;
  if (!("frameTree" in tree)) return null;
  const frameTree = tree.frameTree;
  if (typeof frameTree !== "object" || frameTree === null) return null;
  if (!("frame" in frameTree)) return null;
  const frame = frameTree.frame;
  if (typeof frame !== "object" || frame === null || !("id" in frame)) {
    return null;
  }
  return typeof frame.id === "string" ? frame.id : null;
}

function readNumberField(value: unknown, field: string): number | null {
  if (typeof value !== "object" || value === null || !(field in value)) {
    return null;
  }
  const read: unknown = Reflect.get(value, field);
  return typeof read === "number" ? read : null;
}
