import { holdPlaceScript } from "@traycer/protocol/host/browser/viewport";
import { randomUUID } from "node:crypto";
import type { MouseInputEvent, Point, Rectangle, WebFrameMain } from "electron";
import {
  browserViewportGeometrySchema,
  type BrowserViewportGeometry,
} from "@traycer/protocol/host/browser/contracts";
import type {
  BrowserViewElectronViewport,
  BrowserViewGuestViewportResult,
  BrowserViewGuestViewportRequested,
} from "@traycer-clients/shared/platform/browser-view";
import {
  GUEST_FRAMES_KEY,
  GUEST_READING_PLACE_KEY,
  PRELOAD_WORLD_ID,
} from "../../../ipc-contracts/guest-frames";
import type { GuestFramePress } from "../../../ipc-contracts/guest-frame-press-channel";
import type { BrowserGuestPressReport } from "../../../ipc-contracts/browser-guest-press-types";
import { RunnerHostEvent } from "../../../ipc-contracts/ipc-channels";
import { describeLogError, log } from "../../app/logger";
import type { BrowserViewZoomLockTarget } from "../browser-view-port";
import type {
  BrowserDebugLease,
  BrowserDebugSession,
} from "../debug/browser-debug-session";
import {
  isEntryViewed,
  type BrowserViewEntry,
  type BrowserViewSend,
} from "./browser-view-entry";
import type { BrowserViewEntryRegistry } from "./browser-view-entry-registry";
import {
  isButtonless,
  type BrowserViewFocusHostWebContents,
} from "./browser-view-agent-focus";
import type { BrowserViewAnnotationHost } from "./browser-view-annotation-host";
import type { BrowserViewDrawHolds } from "./browser-view-draw-holds";
import { applyEntryZoom } from "./browser-view-entry-factory";
import type { BrowserViewDebugSessions } from "./debug-session-for";
import {
  BrowserViewMouseAim,
  buttonOf,
  isNear,
  pressMadeAt,
  type AimedMouse,
  type MouseButton,
  type MouseSender,
} from "./browser-view-mouse-aim";

const VIEWPORT_TIMEOUT_MS = 4_000;
const DENSITY_EPSILON = 1e-6;
const DPR_READBACK_TOLERANCE = 1e-3;

/** How long the person's mouse may rest on a phone-held tab before its density returns. */
const MOUSE_IDLE_MS = 4_500;
/**
 * The same for a mouse that comes back within this time of such a rest. One
 * that moves every few seconds would switch the picture at every pause.
 */
const MOUSE_BACK_IDLE_MS = 10_000;
/**
 * How often to look whether that mouse is still over the tab. Longer than the
 * host's capture page takes to trust a size again, so a mouse going in and out
 * does not end live video.
 */
const MOUSE_CHECK_MS = 1_500;
/** How far, in DIPs, the pointer may be from an event of its own: a move lags behind it. */
const MOUSE_MOVE_LAG = 64;
const MOUSE_PRESS_LAG = 4;
/** Refusals in a row after which a density change waits for the next event. */
const MAX_REFUSED_CHANGES = 3;

interface PersonMouse {
  readonly buttonsDown: Set<MouseButton>;
  timer: NodeJS.Timeout | null;
  pointer: Point;
  movedAt: number;
  /** How long it may rest, fixed until this use ends. */
  readonly idleMs: number;
  /** The page is being asked what the resting pointer is on. */
  isAsking: boolean;
}

export interface BrowserViewPhoneDensityOptions {
  readonly ensureDebugSession: (entry: BrowserViewEntry) => BrowserDebugSession;
  readonly displayScaleFactor: (windowId: string) => number;
  readonly pointerScreenPoint: () => Point;
  readonly windowZoom: (windowId: string) => number;
  readonly isWindowFocused: (windowId: string) => boolean;
  /** The window's own page; null once the window is gone. */
  readonly windowPage: (
    windowId: string,
  ) => Pick<BrowserViewFocusHostWebContents, "on"> | null;
  /** Where a point of the window's own page is on the screen; null once the window is gone. */
  readonly windowScreenPoint: (windowId: string, point: Point) => Point | null;
  /** The guest's box changed scale under an unchanged page layout. */
  readonly onRescaled: (entry: BrowserViewEntry) => void;
  /** No layout landed: pictures and input points of the last one are void. */
  readonly onLayoutLost: (entry: BrowserViewEntry) => void;
  /** The person pressed during a scale change, and no page gets it. */
  readonly onPressDropped: (entry: BrowserViewEntry) => void;
}

interface LandedDensity {
  /** How much the guest's box is enlarged; 1 while the person uses the mouse. */
  readonly scale: number;
  /** How much the window enlarges the box, its own zoom left out. */
  readonly boxScale: number;
  readonly dpr: number;
  /** The dpr the phone gets once enlarged, which is the one the host is told. */
  readonly fullDpr: number;
  readonly width: number;
  readonly height: number;
}

interface ViewportEntry {
  latest: BrowserViewElectronViewport;
  confirmed: BrowserViewElectronViewport | null;
  unconfirmedAfterFailure: boolean;
  confirmedZoom: number | null;
  /**
   * The dpr `confirmed` was asked for. Its geometry holds the dpr that
   * landed, which is the monitor's own when that is the higher one.
   */
  requestedDpr: number | null;
  /** The phone density the page has landed; null while it has its own. */
  density: LandedDensity | null;
  densityLease: BrowserDebugLease | null;
  touchLease: BrowserDebugLease | null;
  /** Held while an embedded page has a press that was sent from here. */
  mouseLease: BrowserDebugLease | null;
  guestZoomLimitsUnlocked: boolean;
  /** Turning touch off, which a page that hangs takes once it runs again. */
  touchOff: Promise<void>;
  /** Set while the person uses the mouse on the tab. */
  personMouse: PersonMouse | null;
  /** When a mouse at rest last gave the enlargement back. */
  mouseRestedAt: number;
  readonly mouseAim: BrowserViewMouseAim;
  phoneFit: {
    readonly owner: BrowserViewElectronViewport;
    readonly requestId: string;
    readonly revision: number;
    clipped: boolean;
    blocked: boolean;
    held: boolean;
    scrolling: boolean;
    release: Promise<void> | null;
  } | null;
  /** Whether density lands without its enlargement, for the person's mouse. */
  unenlarged: boolean;
  /** Density changes the window refused in a row. */
  refusedChanges: number;
  /** What a density change waits for while the phone touches the page. */
  touchSettled: Promise<void> | null;
  /** The request a density change is queued for, until its turn comes. */
  queuedRefresh: BrowserViewElectronViewport | null;
  /** The box and the page's metrics are changing in turn: no frame shows either. */
  rescaling: boolean;
  /** The looks for embedded pages in closed roots, one after the other. */
  frameLook: Promise<void>;
  isFrameLookQueued: boolean;
  /** Asks the page for its size once more; set while an answer is awaited. */
  askSizeAgain: (() => void) | null;
  work: Promise<void>;
}

class UnrepresentableViewportError extends Error {}

/** The window drew no frame, so the guest has not laid out the new size. */
class ViewportNotDrawnError extends Error {}

interface PendingPresentation {
  readonly entry: BrowserViewEntry;
  readonly phoneFit: BrowserViewElectronViewport | null;
  readonly revision: number;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

/** Whether a phone or another desktop has the tab, or has not yet given it back. */
function isHeldElsewhere(state: ViewportEntry): boolean {
  return (
    state.touchLease !== null ||
    state.densityLease !== null ||
    state.latest.remoteHolder ||
    state.confirmed?.remoteHolder === true
  );
}

/** The buttons the window's page answers for: not back, forward or none. */
const WINDOW_BUTTONS: ReadonlySet<string> = new Set([
  "left",
  "middle",
  "right",
]);

/** A press the window's own page got, that may have been meant for `entry`. */
interface AskedPress {
  readonly entry: BrowserViewEntry;
  readonly mouse: MouseInputEvent;
  /** Where the window's page heard it, in that page's CSS pixels. */
  readonly point: Point;
  readonly heardAt: number;
  readonly answer: (isMeant: boolean) => void;
}

/** Orders native metrics with the persistent renderer guest's intrinsic size. */
export class BrowserViewViewport {
  private readonly reading = new WeakMap<BrowserViewEntry, string>();

  private async tellGuest(
    entry: BrowserViewEntry,
    call: string,
  ): Promise<void> {
    // A busy, navigating or destroyed guest must never delay the viewport.
    if (entry.webContents.isDestroyed()) return;
    try {
      await entry.webContents.executeJavaScriptInIsolatedWorld(
        PRELOAD_WORLD_ID,
        [{ code: `globalThis.${GUEST_READING_PLACE_KEY}?.${call}` }],
        false,
      );
    } catch {
      /* The frame can disappear with a pending viewport change. */
    }
  }

  abandonReadingPlace(entry: BrowserViewEntry): void {
    const id = this.reading.get(entry);
    if (id === undefined) return;
    this.reading.delete(entry);
    void this.tellGuest(entry, `cancel("${id}")`);
  }

  private readonly states = new Map<BrowserViewEntry, ViewportEntry>();
  private readonly captures = new WeakMap<
    BrowserViewEntry,
    { blocked: boolean }
  >();
  private readonly pending = new Map<string, PendingPresentation>();
  private phoneDensity: BrowserViewPhoneDensityOptions | null = null;
  private lastPointer: Point | null = null;
  /** The window pages whose mouse is read already. */
  private readonly readPages = new WeakSet<object>();
  private readonly askedPresses = new Set<AskedPress>();
  private debugSessions: BrowserViewDebugSessions | null = null;
  private embedderZoomLockTarget:
    | ((windowId: string) => BrowserViewZoomLockTarget | null)
    | null = null;

  constructor(
    private readonly entries: BrowserViewEntryRegistry<BrowserViewEntry>,
    private readonly annotations: BrowserViewAnnotationHost,
    private readonly drawHolds: BrowserViewDrawHolds,
    private readonly send: BrowserViewSend,
    private readonly isScreenLocked: () => boolean,
    private readonly isWindowHeldDrawing: (windowId: string) => boolean,
    private readonly holdWindowDrawing: (windowId: string) => {
      release(): void;
    },
  ) {}

  configurePhoneDensity(options: BrowserViewPhoneDensityOptions): void {
    this.phoneDensity = options;
  }

  attachDebugSessions(debugSessions: BrowserViewDebugSessions): void {
    this.debugSessions = debugSessions;
  }

  configureEmbedderZoomLock(
    resolveTarget: (windowId: string) => BrowserViewZoomLockTarget | null,
  ): void {
    this.embedderZoomLockTarget = resolveTarget;
  }

  /** The helper can reopen while one native capture still owns the drawing. */
  attachPhoneFit(entry: BrowserViewEntry) {
    const capture = { blocked: false };
    this.captures.set(entry, capture);
    const current = () =>
      this.captures.get(entry) === capture && this.entries.isCurrent(entry);
    const fit = this.states.get(entry)?.phoneFit;
    if (fit?.blocked) this.setFitBlocked(entry, fit, false);
    return {
      probe: (expression: string): (() => void) | null => {
        if (capture.blocked || !current()) return null;
        const state = this.states.get(entry);
        const drawing = state?.phoneFit;
        const viewport = state?.confirmed;
        if (
          !state ||
          !drawing?.clipped ||
          !viewport ||
          state.rescaling ||
          state.latest !== drawing.owner
        )
          return null;
        const { width, height } = viewport.geometry;
        if (
          expression !==
          `window.__traycerCaptureHelper.matchesViewport(${width}, ${height})`
        )
          return null;
        return () => {
          if (
            !current() ||
            capture.blocked ||
            state.phoneFit !== drawing ||
            state.latest !== drawing.owner ||
            state.confirmed !== viewport ||
            !drawing.clipped ||
            state.rescaling
          )
            return;
          capture.blocked = true;
          this.setFitBlocked(entry, drawing, true);
        };
      },
      detach: () => {
        if (current()) this.captures.delete(entry);
      },
    };
  }

  private setFitBlocked(
    entry: BrowserViewEntry,
    fit: NonNullable<ViewportEntry["phoneFit"]>,
    blocked: boolean,
  ): void {
    fit.blocked = blocked;
    this.send(
      entry.identity.lifecycleWindowId,
      RunnerHostEvent.browserViewGuestViewportRequested,
      {
        registrationId: entry.identity.registrationId,
        requestId: fit.requestId,
        revision: fit.revision,
        fitBlocked: blocked,
      },
    );
  }

  isTouchConfirmed(entry: BrowserViewEntry): boolean {
    const state = this.states.get(entry);
    return (
      state?.confirmed?.touch === true &&
      entry.debugSession?.isTouchApplied() === true
    );
  }

  private resolveDebugSession(
    entry: BrowserViewEntry,
    create: boolean,
  ): BrowserDebugSession | null {
    if (entry.debugSession !== null) return entry.debugSession;
    if (!create) return null;
    if (this.debugSessions !== null) return this.debugSessions.ensure(entry);
    if (this.phoneDensity !== null)
      return this.phoneDensity.ensureDebugSession(entry);
    return null;
  }

  private async relockEmbedderZoomLimits(
    entry: BrowserViewEntry,
  ): Promise<void> {
    try {
      const windowId =
        entry.surface?.windowId ?? entry.identity.lifecycleWindowId;
      const target = this.embedderZoomLockTarget?.(windowId) ?? null;
      if (target === null) return;
      await target.setVisualZoomLevelLimits(1, 1);
    } catch (error) {
      log.warn("[browser-view] failed to lock embedder visual zoom limits", {
        error: describeLogError(error),
      });
    }
  }

  private async syncGuestTouchZoomLimits(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    touchEnabled: boolean,
  ): Promise<void> {
    const densityActive = state.density !== null;
    if (touchEnabled) {
      if (densityActive) {
        // While phone density is held, mobile device-metrics emulation already enables 0.25..5
        // page scale in Chromium without unlocking the embedder window or
        // forcing SetInitialPageScaleOverride(1) on non-viewport pages.
        if (state.guestZoomLimitsUnlocked) {
          await this.relockEmbedderZoomLimits(entry);
        }
        return;
      }
      state.guestZoomLimitsUnlocked = true;
      if (!entry.webContents.isDestroyed()) {
        await entry.webContents
          .setVisualZoomLevelLimits(1, 5)
          .catch((error: unknown) => {
            log.warn(
              "[browser-view] failed to unlock guest visual zoom limits",
              { error: describeLogError(error) },
            );
          });
      }
      await this.relockEmbedderZoomLimits(entry);
      return;
    }
    if (!state.guestZoomLimitsUnlocked) return;
    state.guestZoomLimitsUnlocked = false;
    if (!entry.webContents.isDestroyed()) {
      await entry.webContents
        .setVisualZoomLevelLimits(1, 1)
        .catch((error: unknown) => {
          log.warn("[browser-view] failed to reset guest visual zoom limits", {
            error: describeLogError(error),
          });
        });
    }
    await this.relockEmbedderZoomLimits(entry);
  }

  /**
   * Whether touch is on after it. Turning it off is waited for no longer than a
   * layout: a page that hangs ends it once it runs again. Turning it on has no
   * limit: nothing would ask for the layout again, and the phone would keep the
   * computer's.
   */
  private async applyTouchMode(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    input: BrowserViewElectronViewport,
    enabled: boolean,
    checkCurrent: boolean,
  ): Promise<boolean> {
    if (enabled) {
      const debug = this.resolveDebugSession(entry, true);
      if (debug === null) return false;
      await state.touchOff;
      state.touchLease ??= debug.acquireBare();
      await state.touchLease.ready();
      if (checkCurrent) this.requireCurrent(entry, state, input);
      this.findClosedFrames(entry);
      await debug.setTouchEmulation(true);
      if (checkCurrent) this.requireCurrent(entry, state, input);
      await this.syncGuestTouchZoomLimits(entry, state, true);
      if (checkCurrent) this.requireCurrent(entry, state, input);
      return debug.isTouchApplied();
    }
    const off = state.touchOff.then(() =>
      this.turnTouchOff(entry, state, input, checkCurrent),
    );
    state.touchOff = off.catch(() => undefined);
    await withinViewportDeadline(
      () => off,
      () =>
        new ViewportNotDrawnError(
          "The browser did not turn touch off in time.",
        ),
    ).catch((error: unknown) => {
      if (!(error instanceof ViewportNotDrawnError)) throw error;
      log.warn("[browser-view] touch is turned off late", {
        error: describeLogError(error),
      });
      // The lease stays, so the next layout turns it off again.
      void off.catch((lateError: unknown) => {
        log.warn("[browser-view] touch may be on until the next layout", {
          error: describeLogError(lateError),
        });
      });
    });
    return false;
  }

  private async turnTouchOff(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    input: BrowserViewElectronViewport,
    checkCurrent: boolean,
  ): Promise<void> {
    const debug = this.resolveDebugSession(entry, false);
    if (debug !== null) {
      await debug.resetTouchViewport();
      if (checkCurrent) this.requireCurrent(entry, state, input);
    }
    await this.syncGuestTouchZoomLimits(entry, state, false);
    state.touchLease?.release();
    state.touchLease = null;
  }

  private windowZoom(entry: BrowserViewEntry): number {
    const zoom =
      this.phoneDensity?.windowZoom(entry.identity.lifecycleWindowId) ?? 1;
    return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  }

  /**
   * The page's zoom inside its window. Electron gives a tab its window's zoom,
   * so a page nobody zoomed is at 1 here whatever the window's zoom is.
   */
  pageZoom(entry: BrowserViewEntry): number {
    const zoom = entry.webContents.getZoomFactor() / this.windowZoom(entry);
    const nearest = Math.round(zoom * 100) / 100;
    return Math.abs(zoom - nearest) < 0.001 ? nearest : zoom;
  }

  /** The page's size as the host was told it while another device holds the tab. */
  landedSize(entry: BrowserViewEntry): {
    readonly width: number;
    readonly height: number;
  } | null {
    const state = this.states.get(entry);
    if (state === undefined) return null;
    return (
      state.density ??
      (state.confirmed?.remoteHolder === true ? state.confirmed.geometry : null)
    );
  }

  /** Effective guest surface scale: the landed density scale while phone-density held, else user zoom. */
  effectiveSurfaceScale(entry: BrowserViewEntry): number {
    const state = this.states.get(entry);
    if (state !== undefined && state.density !== null) {
      return state.density.scale;
    }
    return entry.webContents.isDestroyed()
      ? 1
      : entry.webContents.getZoomFactor();
  }

  /** Effective backing DPR: the phone's while phone-density held, else monitor * user zoom. */
  effectiveDevicePixelRatio(
    entry: BrowserViewEntry,
    embedderScaleFactor: number,
  ): number {
    const state = this.states.get(entry);
    if (state !== undefined && state.density !== null) {
      return state.density.fullDpr;
    }
    const zoom = entry.webContents.isDestroyed()
      ? 1
      : entry.webContents.getZoomFactor();
    return embedderScaleFactor * zoom;
  }

  /** Re-lands phone-density tabs whose monitor scale factor changed. */
  refreshDisplayScale(): void {
    for (const [entry, state] of this.states) {
      this.refreshDensity(entry, state);
    }
  }

  /**
   * A mouse event about to reach `entry`'s page. Returns who sent it, or
   * "taken" for one that must not reach the page: a press or release placed by
   * another scale than the page has, which is sent again at the right point.
   * `pressSender` for a press whose sender is certain: the person's, made on the
   * move, is away from the pointer, and an agent's can be right under it.
   */
  takeGuestMouse(
    entry: BrowserViewEntry,
    mouse: MouseInputEvent,
    pressSender: MouseSender | null,
  ): MouseSender | "taken" {
    if (mouse.type === "mouseDown") this.abandonReadingPlace(entry);
    const aim = this.states.get(entry)?.mouseAim;
    if (aim === undefined || this.phoneDensity === null) return "other";
    // The press that guards the agent's focus is nobody's, wherever it lands.
    if (isButtonEvent(mouse) && isButtonless(mouse)) return "other";
    if (aim.takeOwn(mouse)) return "person";
    const pointer = this.phoneDensity.pointerScreenPoint();
    const sender = aim.senderOf(
      mouse,
      pressSender,
      isPersonMouse(mouse, pointer, this.hasPointerMoved(pointer)),
    );
    if (sender === "other") return sender;
    if (mouse.type === "mouseMove" || aim.placement() === null)
      aim.locate(mouse);
    const isEnlarged =
      (this.states.get(entry)?.density?.scale ?? 1) > 1 + DENSITY_EPSILON;
    return isButtonEvent(mouse) && aim.takeButton(mouse, isEnlarged)
      ? "taken"
      : sender;
  }

  /** `entry`'s page let nobody act on a press that is an embedded page's. */
  takeMisroutedPress(entry: BrowserViewEntry, press: GuestFramePress): void {
    const aim = this.states.get(entry)?.mouseAim;
    if (aim?.takeMisrouted(press.button, press.pressedAt, press) !== true)
      log.debug("[browser-view] no press is known for an embedded page's");
  }

  /**
   * A mouse event Chromium sent to `entry`'s page. While phone density
   * enlarges the page, Chromium can pick the wrong frame for the person's
   * mouse: a lookup it makes inside the page leaves the enlargement out. So
   * the enlargement comes off while the person uses the mouse there, and the
   * page keeps the phone's layout.
   *
   * Returns true for a release whose press never came: Chromium drops a press
   * made while the enlargement changes.
   */
  noteGuestMouse(
    entry: BrowserViewEntry,
    mouse: MouseInputEvent,
    sender: MouseSender,
  ): boolean {
    if (this.phoneDensity === null) return false;
    // Read on every event, a leave and a tab no phone holds included: a move
    // handled late finds the pointer where it stopped, maybe where it last was.
    const pointer = this.phoneDensity.pointerScreenPoint();
    const hasMoved = this.hasPointerMoved(pointer);
    this.lastPointer = pointer;
    const state = this.states.get(entry);
    const isPersons = isButtonEvent(mouse)
      ? sender === "person"
      : isPersonMouse(mouse, pointer, hasMoved);
    if (state === undefined || !isPhoneHeld(state.confirmed) || !isPersons) {
      return false;
    }
    // Changing density on hover would fit the whole page again, moving
    // the target under the pointer. Enlarged presses already route by frame.
    if (state.phoneFit?.clipped && state.personMouse === null) return false;
    const use = (state.personMouse ??= {
      buttonsDown: new Set(),
      timer: null,
      pointer,
      movedAt: 0,
      idleMs:
        Date.now() - state.mouseRestedAt < MOUSE_BACK_IDLE_MS
          ? MOUSE_BACK_IDLE_MS
          : MOUSE_IDLE_MS,
      isAsking: false,
    });
    use.pointer = pointer;
    use.movedAt = Date.now();
    if (mouse.type === "mouseDown") use.buttonsDown.add(buttonOf(mouse));
    const lostPress =
      mouse.type === "mouseUp" && !use.buttonsDown.delete(buttonOf(mouse));
    this.watchPersonMouse(entry, state);
    // A press does not start a switch: it would be lost in the middle of one,
    // and it takes the tab from the phone, which ends the enlargement anyway.
    if (mouse.type === "mouseMove") this.refreshDensity(entry, state);
    return lostPress;
  }

  private hasPointerMoved(pointer: Point): boolean {
    return this.lastPointer !== null && !isSamePoint(this.lastPointer, pointer);
  }

  /**
   * Looks where the pointer is until it has left the tab or rested. No event
   * says so: over a page embedded in the tab the moves stop coming, and the
   * tab hears that the mouse left.
   */
  private watchPersonMouse(
    entry: BrowserViewEntry,
    state: ViewportEntry,
  ): void {
    const use = state.personMouse;
    if (use === null) return;
    if (use.timer !== null) clearTimeout(use.timer);
    use.timer = hasButtonDown(use)
      ? null
      : setTimeout(() => {
          const pointer =
            this.phoneDensity?.pointerScreenPoint() ?? use.pointer;
          if (!isSamePoint(pointer, use.pointer)) {
            use.pointer = pointer;
            use.movedAt = Date.now();
          }
          if (!this.isOnPage(state, pointer)) {
            this.endPersonMouse(entry, state);
            return;
          }
          this.watchPersonMouse(entry, state);
          if (Date.now() - use.movedAt >= use.idleMs && !use.isAsking)
            void this.endRestingMouse(entry, state, use);
        }, MOUSE_CHECK_MS);
  }

  private endPersonMouse(entry: BrowserViewEntry, state: ViewportEntry): void {
    forgetPersonMouse(state);
    this.refreshDensity(entry, state);
  }

  /**
   * Brings the enlargement back for a mouse at rest, but not over an embedded
   * page: a press that found it back would go to the page around that one.
   */
  private async endRestingMouse(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    use: PersonMouse,
  ): Promise<void> {
    const { pointer, movedAt } = use;
    use.isAsking = true;
    // On a tab that is not shown, or behind another program's window, the mouse
    // is not on the page.
    const isOnFrame =
      isEntryViewed(entry) &&
      this.phoneDensity?.isWindowFocused(entry.identity.lifecycleWindowId) ===
        true &&
      (await this.isFrameUnder(entry, state, pointer).catch(() => false));
    use.isAsking = false;
    const now = this.phoneDensity?.pointerScreenPoint() ?? pointer;
    if (
      state.personMouse !== use ||
      hasButtonDown(use) ||
      use.movedAt !== movedAt ||
      !isSamePoint(now, pointer)
    ) {
      return;
    }
    if (isOnFrame) use.movedAt = Date.now();
    else {
      state.mouseRestedAt = Date.now();
      this.endPersonMouse(entry, state);
    }
  }

  /** Reads the mouse of the window's own page, which can get a tab's press. */
  private readWindowMouse(windowId: string): void {
    const page = this.phoneDensity?.windowPage(windowId) ?? null;
    if (page === null || this.readPages.has(page)) return;
    this.readPages.add(page);
    page.on("before-mouse-event", (_event: Event, mouse: MouseInputEvent) => {
      if (!isButtonEvent(mouse) || !WINDOW_BUTTONS.has(buttonOf(mouse))) return;
      for (const [entry, { mouseAim }] of this.states) {
        if (entry.identity.lifecycleWindowId !== windowId) continue;
        if (mouse.type === "mouseDown") this.abandonReadingPlace(entry);
        if (mouse.type === "mouseUp") mouseAim.takeWindowRelease(mouse);
        else
          mouseAim.takeWindowPress(mouse, () => this.askWindow(entry, mouse));
      }
    });
  }

  /** Whether the window's page finds `entry`'s tab under the press it got. */
  private async askWindow(
    entry: BrowserViewEntry,
    mouse: MouseInputEvent,
  ): Promise<boolean> {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const zoom = this.windowZoom(entry);
    const asked: AskedPress = {
      entry,
      mouse,
      point: { x: mouse.x / zoom, y: mouse.y / zoom },
      heardAt: Date.now(),
      answer: resolve,
    };
    this.askedPresses.add(asked);
    try {
      return await withinViewportDeadline(
        () => promise,
        () => new Error("The window did not say whose press it got."),
      );
    } catch {
      return false;
    } finally {
      this.askedPresses.delete(asked);
    }
  }

  answerWindowPress(windowId: string, report: BrowserGuestPressReport): void {
    const about = Array.from(this.askedPresses).filter(
      ({ entry, mouse, point }) =>
        entry.identity.lifecycleWindowId === windowId &&
        buttonOf(mouse) === report.button &&
        isNear(point, report),
    );
    const mouse = pressMadeAt(about, report.pressedAt)?.mouse;
    for (const asked of about) {
      if (asked.mouse !== mouse) continue;
      this.askedPresses.delete(asked);
      asked.answer(
        asked.entry.identity.registrationId === report.registrationId,
      );
    }
  }

  /**
   * Sends the person's press or release the page has yet to get. Electron
   * takes one only to the tab's own page, so one for a page embedded in it
   * goes through the debugger.
   */
  private async sendPersonMouse(
    entry: BrowserViewEntry,
    aimed: AimedMouse,
  ): Promise<boolean> {
    const { mouse, press, isDue, onSend } = aimed;
    const isInFrame =
      press !== null &&
      (press.isInFrame ||
        (press.outcome !== "sent" &&
          press.point !== null &&
          (await this.isFrameAt(entry, press.point).catch(() => false))));
    if (isInFrame) {
      let hasGone = false;
      const onGone = (): void => {
        hasGone = true;
        onSend(true);
      };
      try {
        const outcome = await withinViewportDeadline(
          (signal) => this.sendToFrame(entry, aimed, signal, onGone),
          frameMouseTimeout,
        );
        if (outcome !== "outer") return outcome === "sent";
        // The tab's page has said that this one is not its own.
        if (press.outcome === "held" && press.isInFrame)
          throw new Error("No embedded page is at the press any more.");
      } catch (error) {
        // A page around it can hang while the one that has the press works on:
        // without its release, a drag there would never end.
        if (mouse.type !== "mouseUp" || hasGone) throw error;
        if (await this.endFramePress(entry, mouse, onGone)) return true;
      }
    }
    if (!isDue()) return false;
    if (!this.entries.isCurrent(entry))
      throw new Error("The browser tab is no longer available.");
    onSend(false);
    entry.webContents.sendInputEvent(mouse);
    return true;
  }

  /** False when no embedded page is known to have the press. */
  private async endFramePress(
    entry: BrowserViewEntry,
    mouse: MouseInputEvent,
    onSend: () => void,
  ): Promise<boolean> {
    const state = this.states.get(entry);
    const debug = this.phoneDensity?.ensureDebugSession(entry);
    if (state === undefined || debug === undefined) return false;
    const hasEnded = await withinViewportDeadline(
      () => debug.endPersonPress(mouse, onSend),
      frameMouseTimeout,
    );
    if (!debug.isPersonPressing()) {
      state.mouseLease?.release();
      state.mouseLease = null;
    }
    return hasEnded;
  }

  private async sendToFrame(
    entry: BrowserViewEntry,
    { mouse, point, press, isDue }: AimedMouse,
    signal: AbortSignal,
    onSend: () => void,
  ): Promise<"sent" | "late" | "outer"> {
    const state = this.states.get(entry);
    if (
      state === undefined ||
      this.phoneDensity === null ||
      press === null ||
      press.point === null
    )
      return "outer";
    const debug = this.phoneDensity.ensureDebugSession(entry);
    const lease = debug.acquire();
    try {
      await lease.ready();
      return await debug.sendPersonMouse(
        mouse,
        point ?? press.point,
        { point: press.point, isInFrame: press.isInFrame },
        () => !signal.aborted && isDue(),
        onSend,
      );
    } finally {
      // The embedded page's session lives only as long as the attachment.
      state.mouseLease?.release();
      state.mouseLease = null;
      if (debug.isPersonPressing() && this.states.get(entry) === state)
        state.mouseLease = lease;
      else lease.release();
    }
  }

  /** Whether the page has another page embedded at `pointer`, on the screen. */
  private async isFrameUnder(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    pointer: Point,
  ): Promise<boolean> {
    const placement = state.mouseAim.placement();
    if (placement === null) return false;
    const { corner, squeeze } = placement;
    return this.isFrameAt(entry, {
      x: (pointer.x - corner.x) / squeeze,
      y: (pointer.y - corner.y) / squeeze,
    });
  }

  /** Whether the page has another page embedded at `point`, in its own pixels. */
  private async isFrameAt(
    entry: BrowserViewEntry,
    point: Point,
  ): Promise<boolean> {
    return (
      (await this.askPreload(
        entry,
        `isFrameAt(${String(point.x)}, ${String(point.y)})`,
      )) === true
    );
  }

  /** Reads `member` of what the page's preload offers main. */
  private askPreload(
    entry: BrowserViewEntry,
    member: string,
  ): Promise<unknown> {
    return withinViewportDeadline(
      () =>
        entry.webContents.executeJavaScriptInIsolatedWorld(
          PRELOAD_WORLD_ID,
          [{ code: `${GUEST_FRAMES_KEY}.${member}` }],
          false,
        ),
      () => new Error("The page did not answer about its embedded pages."),
    );
  }

  /**
   * Looks for embedded pages in closed shadow roots, which the preload cannot
   * see by itself when a press on one reaches the page around it. That happens
   * after a size change, so it looks while another device has the tab, a phone
   * or another desktop. What it found stays known to the document after the
   * debugger is gone. Nothing waits for it.
   */
  findClosedFrames(entry: BrowserViewEntry): void {
    const state = this.states.get(entry);
    if (state === undefined || state.isFrameLookQueued) return;
    if (!isHeldElsewhere(state)) return;
    state.isFrameLookQueued = true;
    state.frameLook = state.frameLook.then(async () => {
      state.isFrameLookQueued = false;
      try {
        const question = await this.askPreload(entry, "question");
        if (typeof question !== "string" || !isHeldElsewhere(state)) return;
        const debug = this.resolveDebugSession(entry, true);
        if (debug === null) return;
        const lease = debug.acquireBare();
        try {
          await withinViewportDeadline(
            async () => {
              await lease.ready();
              await debug.registerClosedFrames(question);
            },
            () => new Error("The debugger did not answer in time."),
          );
        } finally {
          lease.release();
        }
      } catch (error) {
        log.debug("[browser-view] could not look for closed frames", {
          error: describeLogError(error),
        });
      }
    });
  }

  /** Whether `pointer`, on the screen, is over the page as the window draws it. */
  private isOnPage(state: ViewportEntry, pointer: Point): boolean {
    if (state.phoneFit?.clipped) return false;
    const placement = state.mouseAim.placement();
    if (placement === null || state.confirmed === null) return false;
    const { corner, squeeze } = placement;
    const { width, height } = state.confirmed.geometry;
    return isWithin(
      { ...corner, width: width * squeeze, height: height * squeeze },
      pointer,
    );
  }

  /** Whether the box and the page's metrics are between two densities. */
  isRescaling(entry: BrowserViewEntry): boolean {
    return this.states.get(entry)?.rescaling === true;
  }

  /** What to land for `confirmed`, when that is not what the page has. */
  private staleDensity(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    unenlarged: boolean,
  ): BrowserViewElectronViewport | null {
    const requested = this.asRequested(state);
    if (
      (state.personMouse !== null && hasButtonDown(state.personMouse)) ||
      requested === null ||
      requested.phoneDensity !== true ||
      !requested.remoteHolder ||
      !this.entries.isCurrent(entry) ||
      this.states.get(entry) !== state
    ) {
      return null;
    }
    const next = this.densityFor(entry, requested, unenlarged);
    const landed = state.density;
    const same =
      next === null || landed === null
        ? next === landed
        : Math.abs(next.scale - landed.scale) <= DENSITY_EPSILON &&
          Math.abs(next.boxScale - landed.boxScale) <= DENSITY_EPSILON &&
          Math.abs(next.dpr - landed.dpr) <= DENSITY_EPSILON;
    return same ? null : requested;
  }

  private refreshDensity(entry: BrowserViewEntry, state: ViewportEntry): void {
    const expectedLatest = state.latest;
    if (
      state.queuedRefresh === expectedLatest ||
      this.staleDensity(entry, state, state.personMouse !== null) === null
    ) {
      return;
    }
    state.queuedRefresh = expectedLatest;
    const refreshWork = state.work.then(async () => {
      // Cleared before the read: a change during it queues another look.
      if (state.queuedRefresh === expectedLatest) state.queuedRefresh = null;
      if (state.latest !== expectedLatest) return;
      // An answer from the page: it has handled the input sent before this.
      await this.readCurrentGeometry(entry, state).catch(() => undefined);
      const unenlarged = state.personMouse !== null;
      const requested = this.staleDensity(entry, state, unenlarged);
      if (state.latest !== expectedLatest || requested === null) return;
      // A finger's points are scaled by the enlargement: one that is down
      // would jump, and a tap still on its way would land elsewhere.
      const debug = entry.debugSession;
      if (debug?.isTouchBusy() === true) {
        const touchSettled = debug.whenTouchSettled();
        if (state.touchSettled === touchSettled) return;
        state.touchSettled = touchSettled;
        void touchSettled.then(() => {
          this.refreshDensity(entry, state);
        });
        return;
      }
      // Finger settlement can precede the end of a fling. The renderer
      // must keep the same request until both have finished.
      if (state.phoneFit?.held) return;
      const previous = state.unenlarged;
      state.unenlarged = unenlarged;
      state.rescaling = true;
      const landed = Promise.withResolvers<void>();
      debug?.holdTouchStart(landed.promise);
      // What the density is worked out from may have changed meanwhile.
      let shouldLookAgain = true;
      let isLayoutLost = false;
      try {
        await this.landDensity(entry, state, requested);
        state.refusedChanges = 0;
      } catch (error) {
        if (!this.entries.isCurrent(entry) || this.states.get(entry) !== state)
          return;
        log.warn("[browser-view] phone density refresh failed", {
          error: describeLogError(error),
        });
        state.refusedChanges += 1;
        state.unenlarged = previous;
        try {
          await this.landDensity(entry, state, requested);
          // The window draws again, so the change may land now.
          shouldLookAgain = state.refusedChanges < MAX_REFUSED_CHANGES;
        } catch {
          // No density, and the next request lands in full.
          await this.loseLayout(entry, state);
          isLayoutLost = true;
          shouldLookAgain = false;
        }
      } finally {
        state.rescaling = false;
        // Nothing else asks again for the size the phone holds.
        if (isLayoutLost && state.latest === expectedLatest) {
          void this.apply(entry, state.latest).catch((error: unknown) => {
            log.warn("[browser-view] phone density could not be restored", {
              error: describeLogError(error),
            });
          });
        }
        // A finger held for this change waits for the phone's layout to return.
        if (isLayoutLost) void state.work.then(() => landed.resolve());
        else landed.resolve();
        this.phoneDensity?.onRescaled(entry);
      }
      if (shouldLookAgain) this.refreshDensity(entry, state);
    });
    state.work = refreshWork.then(
      () => undefined,
      () => undefined,
    );
  }

  private async landDensity(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    requested: BrowserViewElectronViewport,
  ): Promise<void> {
    const geometry = await this.land(entry, state, {
      ...requested,
      revision: state.latest.revision,
    });
    if (requested.touch === true)
      await this.syncGuestTouchZoomLimits(entry, state, true);
    this.releaseUnusedDensityLease(state);
    state.confirmed = { ...requested, geometry };
  }

  apply(
    entry: BrowserViewEntry,
    input: BrowserViewElectronViewport,
  ): Promise<BrowserViewportGeometry> {
    const state = this.states.get(entry) ?? {
      latest: input,
      confirmed: null,
      unconfirmedAfterFailure: false,
      confirmedZoom: null,
      requestedDpr: null,
      density: null,
      densityLease: null,
      touchLease: null,
      guestZoomLimitsUnlocked: false,
      touchOff: Promise.resolve(),
      personMouse: null,
      mouseRestedAt: 0,
      mouseLease: null,
      phoneFit: null,
      mouseAim: new BrowserViewMouseAim(
        (aimed) => this.sendPersonMouse(entry, aimed),
        () => {
          if (this.entries.isCurrent(entry))
            this.phoneDensity?.onPressDropped(entry);
        },
      ),
      unenlarged: false,
      refusedChanges: 0,
      touchSettled: null,
      queuedRefresh: null,
      rescaling: false,
      frameLook: Promise.resolve(),
      isFrameLookQueued: false,
      askSizeAgain: null,
      work: Promise.resolve(),
    };
    if (
      input.connectionId === state.latest.connectionId &&
      input.revision < state.latest.revision
    ) {
      return Promise.reject(
        new Error("A newer viewport request already exists."),
      );
    }
    this.abandonReadingPlace(entry);
    state.latest = input;
    this.states.set(entry, state);
    this.readWindowMouse(entry.identity.lifecycleWindowId);
    const applied = state.work.then(async () => {
      this.requireCurrent(entry, state, input);
      const previous = state.confirmed;
      if (
        previous !== null &&
        previous.remoteHolder !== input.remoteHolder &&
        !state.unconfirmedAfterFailure &&
        !entry.debugSession?.isTouchBusy() &&
        !entry.debugSession?.isPageChanging()
      ) {
        const id = randomUUID();
        this.reading.set(entry, id);
        void this.tellGuest(
          entry,
          `begin("${id}", ${Date.now() + VIEWPORT_TIMEOUT_MS}, ${previous.geometry.width}, ${holdPlaceScript({ desktop: true })})`,
        );
      }
      if (
        isLocalFitResize(state.confirmed, state.unconfirmedAfterFailure, input)
      ) {
        await this.annotations.awaitInFlightCapture(entry);
      } else {
        await this.annotations.preserveBeforeViewportChange(entry);
      }
      this.requireCurrent(entry, state, input);
      // Since a phone last held the tab its mouse went unread: a button that
      // was down then may be up.
      if (!isPhoneHeld(state.confirmed)) forgetPersonMouse(state);
      state.unenlarged = state.personMouse !== null;
      const before = this.asRequested(state) ?? {
        ...input,
        intent: { mode: "fit" as const },
        geometry: await this.readCurrentGeometry(entry, state),
        touch: false,
        remoteHolder: false,
        phoneDensity: false,
      };
      try {
        const geometry = await this.land(entry, state, input);
        this.requireCurrent(entry, state, input);
        let appliedTouch = false;
        if (
          input.touch === true ||
          state.confirmed?.touch === true ||
          state.touchLease !== null
        ) {
          appliedTouch = await this.applyTouchMode(
            entry,
            state,
            input,
            input.touch === true,
            true,
          );
        }
        this.releaseUnusedDensityLease(state);
        this.requireCurrent(entry, state, input);
        const id = this.reading.get(entry);
        if (id !== undefined) {
          if (
            entry.debugSession?.isTouchBusy() ||
            entry.debugSession?.isPageChanging()
          )
            this.abandonReadingPlace(entry);
          else void this.tellGuest(entry, `finish("${id}", ${geometry.width})`);
        }
        state.confirmed = { ...input, geometry, touch: appliedTouch };
        state.requestedDpr = input.geometry.dpr;
        state.refusedChanges = 0;
        state.unconfirmedAfterFailure = false;
        state.confirmedZoom = entry.webContents.getZoomFactor();
        // A change of zoom or display during this found nothing confirmed.
        this.refreshDensity(entry, state);
        return geometry;
      } catch (error) {
        this.abandonReadingPlace(entry);
        if (
          input.intent.mode === "fit" &&
          !input.remoteHolder &&
          error instanceof ViewportNotDrawnError
        ) {
          await this.loseLayout(entry, state);
          throw error;
        }
        if (this.entries.isCurrent(entry) && this.states.get(entry) === state) {
          try {
            await this.land(entry, state, {
              ...before,
              revision: input.revision,
            });
            if (input.touch || before.touch || state.touchLease !== null) {
              await this.applyTouchMode(
                entry,
                state,
                input,
                before.touch,
                false,
              );
            }
            this.releaseUnusedDensityLease(state);
          } catch (rollbackError) {
            await this.loseLayout(entry, state);
            if (rollbackError instanceof ViewportNotDrawnError) throw error;
            throw new Error(
              "The previous viewport could not be restored. Reset to Fit to recover.",
            );
          }
          // The host reports nothing applied, and the window drops the
          // enlarged box for that: the page must not stay enlarged without it.
          // Until then a click held for the change still has its right point.
          if (state.density !== null && state.latest === input) {
            await state.mouseAim.deliver();
            await this.loseLayout(entry, state);
          }
        } else {
          await this.teardownDensityState(entry, state);
        }
        throw error;
      }
    });
    // The next change waits for a late end of turning touch off: a page that
    // still hangs would refuse its layout, and nothing would ask for it again.
    state.work = applied.then(
      () => state.touchOff,
      () => state.touchOff,
    );
    return applied;
  }

  setZoom(entry: BrowserViewEntry, factor: number): Promise<void> {
    const state = this.states.get(entry);
    if (state === undefined) {
      applyEntryZoom(entry, factor * this.windowZoom(entry));
      return Promise.resolve();
    }
    const work = state.work.then(async () => {
      if (!this.entries.isCurrent(entry) || this.states.get(entry) !== state) {
        throw new Error("The browser tab is no longer available.");
      }
      const previous = entry.webContents.getZoomFactor();
      if (!applyEntryZoom(entry, factor * this.windowZoom(entry))) return;
      try {
        await this.refreshConfirmed(entry, state, false);
      } catch (error) {
        applyEntryZoom(entry, previous);
        await this.refreshConfirmed(entry, state, true);
        throw error;
      }
    });
    state.work = work.catch(() => undefined);
    return work;
  }

  // Changing the guest transform between two touches changes Chromium's
  // mapping of the second point. Its scroll end includes the glide.
  observeGuestTouch(
    entry: BrowserViewEntry,
    type:
      | "touchStart"
      | "touchCancel"
      | "gestureScrollBegin"
      | "gestureScrollEnd",
  ): void {
    const fit = this.states.get(entry)?.phoneFit;
    if (!fit) return;
    if (type === "touchStart") {
      const debug = entry.debugSession;
      if (!debug?.isTouchBusy()) return;
      const release = debug.whenTouchSettled();
      if (fit.release === release) return;
      fit.release = release;
      void release.then(() => {
        if (this.states.get(entry)?.phoneFit !== fit || fit.release !== release)
          return;
        fit.release = null;
        this.syncFitHold(entry, fit);
      });
    } else {
      if (!fit.held) return;
      fit.scrolling = type === "gestureScrollBegin";
    }
    this.syncFitHold(entry, fit);
  }

  private syncFitHold(
    entry: BrowserViewEntry,
    fit: NonNullable<ViewportEntry["phoneFit"]>,
  ): void {
    const held = fit.scrolling || fit.release !== null;
    if (held === fit.held) return;
    fit.held = held;
    const state = this.states.get(entry);
    if (state && !held) this.refreshDensity(entry, state);
    this.send(
      entry.identity.lifecycleWindowId,
      RunnerHostEvent.browserViewGuestViewportRequested,
      {
        registrationId: entry.identity.registrationId,
        requestId: fit.requestId,
        holdScale: held,
      },
    );
  }

  /** The tab shows another document now. */
  noteDocumentReplaced(entry: BrowserViewEntry): void {
    const state = this.states.get(entry);
    state?.mouseAim.dropHeld();
    if (state?.phoneFit) {
      state.phoneFit.scrolling = false;
      state.phoneFit.release = null;
      this.syncFitHold(entry, state.phoneFit);
    }
    state?.askSizeAgain?.();
  }

  /** Whether recovery changed page zoom after navigation published status. */
  refreshAfterNavigation(entry: BrowserViewEntry): Promise<boolean> {
    const state = this.states.get(entry);
    if (state === undefined) return Promise.resolve(false);
    const work = state.work.then(async () => {
      const previousZoom = state.confirmedZoom;
      try {
        await this.refreshConfirmed(entry, state, false);
        return false;
      } catch (error) {
        if (
          !(error instanceof UnrepresentableViewportError) ||
          previousZoom === null ||
          state.confirmed?.phoneDensity === true
        ) {
          throw error;
        }
        const originZoom = entry.webContents.getZoomFactor();
        entry.webContents.setZoomFactor(previousZoom);
        await this.refreshConfirmed(entry, state, true);
        return entry.webContents.getZoomFactor() !== originZoom;
      }
    });
    state.work = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  /**
   * Lands the confirmed layout again if the page has another one now. Also if
   * not with `afterRefusal`: how the window draws the page is then not known.
   */
  private async refreshConfirmed(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    afterRefusal: boolean,
  ): Promise<void> {
    const confirmed = state.confirmed;
    if (
      confirmed === null ||
      !this.entries.isCurrent(entry) ||
      this.states.get(entry) !== state
    )
      return;
    const current = await this.readCurrentGeometry(entry, state);
    const { density } = state;
    const needsResize =
      confirmed.intent.mode === "fixed"
        ? afterRefusal ||
          current.width !== confirmed.intent.width ||
          current.height !== confirmed.intent.height
        : confirmed.remoteHolder &&
          (afterRefusal ||
            !withinNativePixel(
              current,
              confirmed.geometry,
              density?.scale ?? entry.webContents.getZoomFactor(),
            ) ||
            (density !== null &&
              Math.abs(current.dpr - density.dpr) > DPR_READBACK_TOLERANCE));
    const geometry = needsResize
      ? await this.land(entry, state, {
          ...(this.asRequested(state) ?? confirmed),
          revision: state.latest.revision,
        }).catch((error: unknown) => {
          state.mouseAim.endChange(false);
          throw error;
        })
      : current;
    if (confirmed.touch === true) {
      await this.syncGuestTouchZoomLimits(entry, state, true);
    }
    this.releaseUnusedDensityLease(state);
    state.confirmed = { ...confirmed, geometry };
    state.confirmedZoom = entry.webContents.getZoomFactor();
  }

  reportPresentation(
    windowId: string,
    result: BrowserViewGuestViewportResult,
  ): void | Promise<void> {
    const pending = this.pending.get(result.requestId);
    if (pending === undefined) {
      if (!result.applied || result.clipped === undefined) return;
      for (const [entry, state] of this.states) {
        if (
          state.phoneFit?.requestId === result.requestId &&
          state.phoneFit.revision === result.revision &&
          entry.identity.lifecycleWindowId === windowId &&
          entry.identity.registrationId === result.registrationId &&
          this.entries.isCurrent(entry)
        ) {
          if (result.beforeFitShrink) {
            if (state.phoneFit.clipped && state.phoneFit.owner === state.latest)
              return entry.debugSession?.cancelTouchForFitChange();
            return;
          }
          this.notePresentation(entry, state, result);
          return;
        }
      }
      return;
    }
    if (
      result.beforeFitShrink ||
      pending.entry.identity.lifecycleWindowId !== windowId ||
      pending.entry.identity.registrationId !== result.registrationId ||
      pending.revision !== result.revision
    )
      return;
    this.pending.delete(result.requestId);
    clearTimeout(pending.timer);
    const { entry } = pending;
    const state = this.states.get(entry);
    if (
      result.applied &&
      state !== undefined &&
      this.entries.isCurrent(entry)
    ) {
      if (pending.phoneFit)
        state.phoneFit = {
          owner: pending.phoneFit,
          requestId: result.requestId,
          revision: result.revision,
          clipped: false,
          blocked: this.captures.get(entry)?.blocked === true,
          held: false,
          scrolling: false,
          release: null,
        };
      this.notePresentation(entry, state, result);
      pending.resolve();
    } else {
      pending.reject(
        new Error("The browser guest could not apply its viewport."),
      );
    }
  }

  private notePresentation(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    result: BrowserViewGuestViewportResult,
  ): void {
    const windowId = entry.identity.lifecycleWindowId;
    const corner =
      result.corner === null
        ? null
        : (this.phoneDensity?.windowScreenPoint(windowId, result.corner) ??
          null);
    const pageScale =
      this.windowZoom(entry) *
      (state.density === null ? this.pageZoom(entry) : 1);
    state.mouseAim.noteDrawn(corner, result.squeeze * pageScale);
    if (state.phoneFit !== null) {
      state.phoneFit.clipped = result.clipped === true;
      if (
        state.phoneFit.clipped &&
        state.personMouse &&
        !hasButtonDown(state.personMouse)
      )
        this.endPersonMouse(entry, state);
    }
  }

  forget(entry: BrowserViewEntry): void {
    const state = this.states.get(entry);
    this.abandonReadingPlace(entry);
    this.states.delete(entry);
    this.captures.delete(entry);
    if (state !== undefined) {
      forgetPersonMouse(state);
      state.density = null;
      const lease = state.densityLease;
      state.densityLease = null;
      if (lease !== null) {
        void entry.debugSession
          ?.setViewportDensityOverride(null)
          .catch(() => undefined);
        lease.release();
      }
      if (state.guestZoomLimitsUnlocked) {
        state.guestZoomLimitsUnlocked = false;
        void this.relockEmbedderZoomLimits(entry);
      }
      state.touchLease?.release();
      state.touchLease = null;
      state.mouseLease?.release();
      state.mouseLease = null;
    }
    for (const [requestId, pending] of this.pending) {
      if (pending.entry !== entry) continue;
      this.pending.delete(requestId);
      clearTimeout(pending.timer);
      pending.reject(
        new Error("The browser guest closed during viewport resize."),
      );
    }
  }

  private releaseUnusedDensityLease(state: ViewportEntry): void {
    if (state.density !== null || state.densityLease === null) return;
    const lease = state.densityLease;
    state.densityLease = null;
    lease.release();
  }

  /** Nothing says any more which layout the page has. */
  private async loseLayout(
    entry: BrowserViewEntry,
    state: ViewportEntry,
  ): Promise<void> {
    // Not awaited: a page that answers nothing would hold up the caller.
    if (state.touchLease !== null && state.latest.touch !== true) {
      void entry.debugSession?.resetPageScale();
      void entry.debugSession?.setTouchEmulation(false).catch(() => undefined);
    }
    await this.teardownDensityState(entry, state);
    state.confirmed = null;
    state.unconfirmedAfterFailure = true;
  }

  private async teardownDensityState(
    entry: BrowserViewEntry,
    state: ViewportEntry,
  ): Promise<void> {
    state.phoneFit = null;
    const hadDensity = state.density !== null || state.densityLease !== null;
    state.density = null;
    const { webContents } = entry;
    const scale = webContents.isDestroyed() ? 1 : webContents.getZoomFactor();
    state.mouseAim.beginChange({ scale, width: 0, height: 0 }, hadDensity);
    if (hadDensity && entry.debugSession !== null) {
      await entry.debugSession
        .setViewportDensityOverride(null)
        .catch(() => undefined);
    }
    if (hadDensity) this.phoneDensity?.onLayoutLost(entry);
    state.mouseAim.endChange(false);
    const lease = state.densityLease;
    state.densityLease = null;
    lease?.release();
  }

  /** `confirmed` with the dpr it was asked for, not the one that landed. */
  private asRequested(
    state: ViewportEntry,
  ): BrowserViewElectronViewport | null {
    const confirmed = state.confirmed;
    if (confirmed === null || state.requestedDpr === null) return confirmed;
    return {
      ...confirmed,
      geometry: { ...confirmed.geometry, dpr: state.requestedDpr },
    };
  }

  private readDisplayScale(entry: BrowserViewEntry): number {
    if (this.phoneDensity === null) return 1;
    const raw = this.phoneDensity.displayScaleFactor(
      entry.surface?.windowId ?? entry.identity.lifecycleWindowId,
    );
    return Number.isFinite(raw) && raw > 0 ? Math.max(1, raw) : 1;
  }

  private phoneDensityScaleFor(
    entry: BrowserViewEntry,
    input: BrowserViewElectronViewport,
  ): number {
    if (
      input.phoneDensity !== true ||
      !input.remoteHolder ||
      input.intent.mode !== "fit" ||
      this.phoneDensity === null
    ) {
      return 1;
    }
    const embedderDpr = this.readDisplayScale(entry);
    const k = input.geometry.dpr / embedderDpr;
    return Number.isFinite(k) && k > 1 + DENSITY_EPSILON ? k : 1;
  }

  /** The density to land for `input`; null when the phone needs none here. */
  private densityFor(
    entry: BrowserViewEntry,
    input: BrowserViewElectronViewport,
    unenlarged: boolean,
  ): LandedDensity | null {
    const enlarged = this.phoneDensityScaleFor(entry, input);
    if (enlarged <= 1 + DENSITY_EPSILON) return null;
    const embedderDpr = this.readDisplayScale(entry);
    const scale = unenlarged ? 1 : enlarged;
    return {
      scale,
      boxScale: scale / this.windowZoom(entry),
      dpr: embedderDpr * scale,
      fullDpr: embedderDpr * enlarged,
      width: input.geometry.width,
      height: input.geometry.height,
    };
  }

  private requireCurrent(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    input: BrowserViewElectronViewport,
  ): void {
    if (!this.entries.isCurrent(entry) || this.states.get(entry) !== state) {
      throw new Error("The browser tab is no longer available.");
    }
    if (state.latest !== input) {
      throw new Error("A newer viewport request superseded this resize.");
    }
  }

  private async land(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    input: BrowserViewElectronViewport,
  ): Promise<BrowserViewportGeometry> {
    const geometry = await withinViewportDeadline(
      (signal) => this.applyNativeGeometry(entry, state, input, signal),
      () =>
        new ViewportNotDrawnError(
          "The browser did not apply its viewport in time.",
        ),
    );
    // After a failure the mouse waits for the caller, which lands the old
    // layout, tears down or ends the change.
    state.mouseAim.endChange(true);
    return geometry;
  }

  private async applyNativeGeometry(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    input: BrowserViewElectronViewport,
    signal: AbortSignal,
  ): Promise<BrowserViewportGeometry> {
    const zoom = this.pageZoom(entry);
    const windowZoom = this.windowZoom(entry);
    const target =
      input.intent.mode === "fixed" ? input.intent : input.geometry;
    // The density override can yield to a newer request before this box is drawn.
    const phoneFit = isPhoneHeld(input) && input.intent.mode === "fit";
    const owner =
      phoneFit && state.latest.revision === input.revision
        ? state.latest
        : null;
    const density = this.densityFor(entry, input, state.unenlarged);
    const isRemoteChange =
      state.confirmed?.remoteHolder === true || input.remoteHolder;
    if (density !== null && this.phoneDensity !== null) {
      const { scale: densityScale, boxScale, dpr: targetDpr } = density;
      const debug = this.phoneDensity.ensureDebugSession(entry);
      if (state.densityLease === null) {
        state.densityLease = debug.acquireBare();
      }
      await state.densityLease.ready();
      signal.throwIfAborted();
      if (!this.entries.isCurrent(entry))
        throw new Error("The browser tab closed during resize.");
      this.findClosedFrames(entry);
      state.density = density;
      state.mouseAim.beginChange(
        { scale: densityScale, width: target.width, height: target.height },
        isRemoteChange,
      );
      await debug.setViewportDensityOverride({
        width: target.width,
        height: target.height,
        deviceScaleFactor: targetDpr,
        scale: densityScale,
        boxScale,
      });
      signal.throwIfAborted();
      if (!this.entries.isCurrent(entry))
        throw new Error("The browser tab closed during resize.");
      // Held drawn like the plain path below: a phone can open a tab that the
      // desktop does not show.
      const guestDrawing = this.drawHolds.hold(entry);
      try {
        await this.present(
          entry,
          {
            revision: input.revision,
            intent: input.intent,
            zoom,
            width: Math.max(1, Math.round(target.width * boxScale)),
            height: Math.max(1, Math.round(target.height * boxScale)),
            remoteHolder: input.remoteHolder,
            ...(phoneFit && { phoneFit }),
            densityScale: boxScale,
          },
          owner,
          signal,
        );
        signal.throwIfAborted();
        const landed = await this.readLaidOutDensityGeometry(
          entry,
          target,
          densityScale,
          targetDpr,
          signal,
        );
        return state.unenlarged ? { ...landed, dpr: density.fullDpr } : landed;
      } finally {
        guestDrawing.release();
      }
    }

    state.phoneFit = null;
    const hadDensity = state.density !== null || state.densityLease !== null;
    state.density = null;
    state.mouseAim.beginChange(
      {
        scale: zoom * windowZoom,
        width: target.width,
        height: target.height,
      },
      isRemoteChange,
    );
    // For a touch holder, turning touch on looks.
    if (input.remoteHolder && input.touch !== true)
      this.findClosedFrames(entry);
    const debug = entry.debugSession;
    if (!hadDensity && debug !== null) {
      if (await debug.clearDeviceMetricsOverride()) signal.throwIfAborted();
    }
    if (!this.entries.isCurrent(entry))
      throw new Error("The browser tab closed during resize.");
    // The override pins the page's layout at the phone's width, so it goes
    // only once the box has shrunk: cleared first, the page would be laid out
    // across the enlarged box until the window next drew.
    let densityToClear = hadDensity ? debug : null;

    let width = Math.max(1, Math.round(target.width * zoom));
    let height = Math.max(1, Math.round(target.height * zoom));
    const windowId = entry.identity.lifecycleWindowId;
    // Local placement waits for a frame; a remote holder checks the guest's
    // own geometry after the renderer applies its intrinsic size instead.
    // An unshown guest is parked off-viewport where Chromium suppresses layout
    // synchronization to the guest process, so hold the guest drawn across
    // presentation and readback just as pixel reads do.
    const windowDrawing = input.remoteHolder
      ? null
      : this.holdWindowDrawing(windowId);
    const screenLockedWithoutHold =
      !input.remoteHolder &&
      this.isScreenLocked() &&
      !this.isWindowHeldDrawing(windowId);
    const guestDrawing = screenLockedWithoutHold
      ? null
      : this.drawHolds.hold(entry);
    try {
      // Chromium takes whole native pixels. Try the adjacent pixel if rounding
      // misses; below 100% some CSS widths have no exact native representation.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await this.present(
          entry,
          {
            revision: input.revision,
            intent: input.intent,
            zoom,
            width,
            height,
            remoteHolder: input.remoteHolder,
            ...(phoneFit && { phoneFit }),
          },
          owner,
          signal,
        );
        signal.throwIfAborted();
        if (densityToClear !== null) {
          const held = densityToClear;
          densityToClear = null;
          await held.setViewportDensityOverride(null);
          signal.throwIfAborted();
        }
        const applied = await this.readLaidOutGeometry(
          entry,
          target,
          zoom,
          signal,
        );
        signal.throwIfAborted();
        if (input.intent.mode === "fit") return applied;
        if (
          applied.width === input.intent.width &&
          applied.height === input.intent.height
        )
          return applied;
        width += Math.sign(input.intent.width - applied.width);
        height += Math.sign(input.intent.height - applied.height);
      }
      throw new UnrepresentableViewportError(
        "This viewport cannot be represented exactly at the current page zoom. Change page zoom and try again.",
      );
    } finally {
      guestDrawing?.release();
      windowDrawing?.release();
    }
  }

  private async readLaidOutGeometry(
    entry: BrowserViewEntry,
    target: Pick<BrowserViewportGeometry, "width" | "height">,
    zoom: number,
    signal: AbortSignal,
  ): Promise<BrowserViewportGeometry> {
    for (;;) {
      const geometry = await this.readGeometry(entry);
      signal.throwIfAborted();
      if (withinNativePixel(geometry, target, zoom)) return geometry;
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      signal.throwIfAborted();
    }
  }

  private async readLaidOutDensityGeometry(
    entry: BrowserViewEntry,
    target: Pick<BrowserViewportGeometry, "width" | "height">,
    densityScale: number,
    targetDpr: number,
    signal: AbortSignal,
  ): Promise<BrowserViewportGeometry> {
    for (;;) {
      const geometry = await this.readDensityGeometry(entry, targetDpr);
      signal.throwIfAborted();
      if (
        withinNativePixel(geometry, target, densityScale) &&
        Math.abs(geometry.dpr - targetDpr) <= DPR_READBACK_TOLERANCE
      ) {
        return geometry;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      signal.throwIfAborted();
    }
  }

  private readCurrentGeometry(
    entry: BrowserViewEntry,
    state: ViewportEntry,
  ): Promise<BrowserViewportGeometry> {
    return state.density !== null
      ? this.readDensityGeometry(entry, state.density.dpr)
      : this.readGeometry(entry);
  }

  private readGeometry(
    entry: BrowserViewEntry,
  ): Promise<BrowserViewportGeometry> {
    return this.evaluateGeometry(
      entry,
      "({width:innerWidth,height:innerHeight,dpr:Math.round(devicePixelRatio*1000000)/1000000})",
    );
  }

  /**
   * Under `mobile: true`, a page without `<meta name="viewport">` lays out at
   * ~980 CSS px while scaling its visual viewport down to fit the 390 px phone
   * surface, and pinch-zoom changes `visualViewport.width` inversely to
   * `visualViewport.scale`. `visualViewport.width * visualViewport.scale`
   * recovers the visual device geometry in both cases without conflating pinch.
   * The dpr is `targetDpr` where the page can't tell its own.
   */
  private async readDensityGeometry(
    entry: BrowserViewEntry,
    targetDpr: number,
  ): Promise<BrowserViewportGeometry> {
    const geometry = await this.evaluateGeometry(
      entry,
      "({width:Math.round(typeof visualViewport==='object'&&visualViewport!==null?visualViewport.width*visualViewport.scale:innerWidth),height:Math.round(typeof visualViewport==='object'&&visualViewport!==null?visualViewport.height*visualViewport.scale:innerHeight),dpr:Math.round(devicePixelRatio*1000000)/1000000})",
    );
    return Math.abs(geometry.dpr - targetDpr) > DPR_READBACK_TOLERANCE &&
      isDprOverwritten(entry.webContents.mainFrame)
      ? { ...geometry, dpr: targetDpr }
      : geometry;
  }

  /**
   * Asks the page's frame: `webContents.executeJavaScript` holds a script back
   * until the page has loaded. The frame's answer is lost when the tab changes
   * to another document, which is then asked instead.
   */
  private evaluateGeometry(
    entry: BrowserViewEntry,
    expression: string,
  ): Promise<BrowserViewportGeometry> {
    const state = this.states.get(entry);
    if (state === undefined)
      return Promise.reject(
        new Error("The browser tab is no longer available."),
      );
    const answer = Promise.withResolvers<unknown>();
    const ask = (): void => {
      const page = entry.webContents.mainFrame ?? entry.webContents;
      page
        .executeJavaScript(expression, false)
        .then(answer.resolve, answer.reject);
    };
    state.askSizeAgain = ask;
    return withinViewportDeadline(
      async (signal) => {
        ask();
        const value = await answer.promise;
        signal.throwIfAborted();
        const parsed = browserViewportGeometrySchema.safeParse(value);
        if (!parsed.success)
          throw new Error("The browser did not report a valid viewport.");
        return parsed.data;
      },
      () => new Error("The browser did not apply its viewport in time."),
    ).finally(() => {
      // A layout that gave up can leave its read waiting beside the next one's.
      if (state.askSizeAgain === ask) state.askSizeAgain = null;
    });
  }

  private present(
    entry: BrowserViewEntry,
    presentation: Omit<
      BrowserViewGuestViewportRequested,
      "requestId" | "registrationId"
    >,
    owner: BrowserViewElectronViewport | null,
    signal: AbortSignal,
  ): Promise<void> {
    const requestId = randomUUID();
    const { revision } = presentation;
    const state = this.states.get(entry);
    if (state !== undefined) state.phoneFit = null;
    const windowId = entry.identity.lifecycleWindowId;
    let onAbort: (() => void) | null = null;
    const acknowledged = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(
          new ViewportNotDrawnError(
            "The browser did not confirm its viewport in time.",
          ),
        );
      }, VIEWPORT_TIMEOUT_MS);
      onAbort = (): void => {
        if (!this.pending.delete(requestId)) return;
        clearTimeout(timer);
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new ViewportNotDrawnError(
                "The browser did not confirm its viewport in time.",
              ),
        );
      };
      if (signal.aborted) {
        clearTimeout(timer);
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new ViewportNotDrawnError(
                "The browser did not confirm its viewport in time.",
              ),
        );
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      this.pending.set(requestId, {
        entry,
        revision,
        phoneFit: owner,
        resolve,
        reject,
        timer,
      });
      const sent = this.send(
        windowId,
        RunnerHostEvent.browserViewGuestViewportRequested,
        {
          requestId,
          registrationId: entry.identity.registrationId,
          ...presentation,
          ...(presentation.phoneFit &&
            this.captures.get(entry)?.blocked && { fitBlocked: true }),
        },
      );
      if (
        !sent ||
        (!presentation.remoteHolder &&
          this.isScreenLocked() &&
          !this.isWindowHeldDrawing(windowId))
      ) {
        this.pending.delete(requestId);
        clearTimeout(timer);
        reject(
          sent
            ? new ViewportNotDrawnError(
                "The screen is locked, so the browser cannot show a new viewport until it is unlocked.",
              )
            : new Error(
                "The browser window is unavailable for viewport resize.",
              ),
        );
      }
    });
    return acknowledged.finally(() => {
      if (onAbort !== null) signal.removeEventListener("abort", onAbort);
    });
  }
}

function isSamePoint(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

/** Whether a phone holds the tab with a density of its own. */
function isPhoneHeld(
  confirmed: BrowserViewElectronViewport | null,
): confirmed is BrowserViewElectronViewport {
  return confirmed?.phoneDensity === true && confirmed.remoteHolder;
}

function hasButtonDown(use: PersonMouse): boolean {
  return use.buttonsDown.size > 0;
}

function forgetPersonMouse(state: ViewportEntry): void {
  if (state.personMouse?.timer) clearTimeout(state.personMouse.timer);
  state.personMouse = null;
}

function isWithin(box: Rectangle, point: Point): boolean {
  return (
    point.x >= box.x &&
    point.y >= box.y &&
    point.x < box.x + box.width &&
    point.y < box.y + box.height
  );
}

/**
 * An agent's or a remote viewer's mouse carries its own point and leaves the
 * system's pointer where it is.
 */
function isPersonMouse(
  mouse: MouseInputEvent,
  pointer: Point,
  hasMoved: boolean,
): boolean {
  if (mouse.type === "mouseLeave") return false;
  if (mouse.globalX === undefined || mouse.globalY === undefined) return false;
  const isMove = mouse.type === "mouseMove";
  if (isMove && !hasMoved) return false;
  const lag = isMove ? MOUSE_MOVE_LAG : MOUSE_PRESS_LAG;
  return (
    Math.abs(mouse.globalX - pointer.x) <= lag &&
    Math.abs(mouse.globalY - pointer.y) <= lag
  );
}

function isButtonEvent(mouse: MouseInputEvent): boolean {
  return mouse.type === "mouseDown" || mouse.type === "mouseUp";
}

function isLocalFitResize(
  confirmed: BrowserViewElectronViewport | null,
  unconfirmedAfterFailure: boolean,
  next: BrowserViewElectronViewport,
): boolean {
  if (next.intent.mode !== "fit" || next.remoteHolder) return false;
  if (unconfirmedAfterFailure) return false;
  if (confirmed === null) return !next.touch;
  return (
    confirmed.intent.mode === "fit" &&
    !confirmed.remoteHolder &&
    confirmed.touch === next.touch
  );
}

/**
 * A page of the tab's own site inside another site's embedded page shares the
 * tab's renderer page. The density override doesn't reach it, and its
 * `devicePixelRatio` replaces the tab's, though the tab is drawn enlarged.
 */
function isDprOverwritten(mainFrame: WebFrameMain | null | undefined): boolean {
  if (!mainFrame) return false;
  const { processId } = mainFrame;
  return mainFrame.framesInSubtree.some(
    (frame) =>
      frame.processId === processId &&
      frame.parent !== null &&
      frame.parent.processId !== processId,
  );
}

function withinNativePixel(
  geometry: BrowserViewportGeometry,
  target: Pick<BrowserViewportGeometry, "width" | "height">,
  zoom: number,
): boolean {
  const tolerance = Math.ceil(1 / zoom);
  return (
    Math.abs(geometry.width - target.width) <= tolerance &&
    Math.abs(geometry.height - target.height) <= tolerance
  );
}

function frameMouseTimeout(): Error {
  return new Error("The embedded page did not take the mouse in time.");
}

function withinViewportDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timedOut: () => Error,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = timedOut();
      controller.abort(error);
      reject(error);
    }, VIEWPORT_TIMEOUT_MS);
  });
  return Promise.race([work(controller.signal), timeout]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}
