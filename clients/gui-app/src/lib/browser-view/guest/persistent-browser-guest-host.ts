import { resolveMatchingChord } from "@/lib/keybindings/chord";
import { isMac } from "@/lib/keybindings/platform";
import { isTextHistoryShortcut } from "@traycer-clients/shared/keybindings/text-history-shortcut";
import {
  BROWSER_GUEST_REGISTRATION_ATTRIBUTE,
  browserZoomStepForKey,
} from "@traycer-clients/shared/platform/browser-view";
import {
  browserScopedCommandForChord,
  isAppForwardedChord,
} from "../reserved-chords-registration";
import type {
  BrowserViewBridge,
  BrowserViewGuestDrawHoldReleased,
  BrowserViewGuestDrawHoldRequested,
  BrowserViewGuestFrameRehideRequested,
  BrowserViewGuestHeldInputReport,
  BrowserViewGuestInputHeld,
  BrowserViewGuestMountRequested,
  BrowserViewGuestReleaseRequested,
  BrowserViewGuestViewportRequested,
  BrowserViewGuestViewportResult,
} from "@traycer-clients/shared/platform/browser-view";
import type { BrowserViewportState } from "@traycer/protocol/host/browser/viewport";
import { cssEscape } from "@/lib/dom/css-escape";
import { runPresentationLossBlur } from "@/components/epic-tabs/pane-visibility-context";
import { rehideGuestFrame } from "@/lib/browser-view/guest/guest-frame-rehide";
import { isWindowOnScreen } from "@/lib/dom/document-visibility";
import {
  attachGuestFramePressRelay,
  isRelayedGuestFramePress,
} from "@/lib/guest-frame-press-relay";
import {
  HOSTED_TILE_INSTANCE_ID_ATTRIBUTE,
  HOSTED_TILE_PANE_ID_ATTRIBUTE,
  HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE,
  HOSTED_TILE_VIEW_TAB_KIND_ATTRIBUTE,
  type HostedTileViewTabKind,
} from "@/components/epic-canvas/surface-host/hosted-tile-dom";

const PERSISTENT_BROWSER_GUEST_HOST_TEST_ID = "persistent-browser-guest-host";
const BROWSER_GUEST_STATE_ATTRIBUTE = "data-browser-guest-state";
/** On the app element a guest is drawn over: its tile's surface. */
const BROWSER_GUEST_TILE_ATTRIBUTE = "data-browser-guest-tile";

export interface BrowserGuestActivateEvent {
  readonly defaultPrevented: boolean;
  /**
   * The guest's element that names its tile's owners, also for a press on what
   * the app draws over the page, which names none.
   */
  readonly scope: Element;
  readonly target: EventTarget | null;
}

type BrowserGuestActivateHandler = (
  viewTabId: string,
  paneId: string,
  event: BrowserGuestActivateEvent,
) => void;

export interface BrowserGuestActivate {
  readonly pointerDown: BrowserGuestActivateHandler;
  readonly focus: BrowserGuestActivateHandler;
}

export interface BrowserGuestTilePlacement {
  readonly registrationId: string;
  readonly instanceId: string;
  readonly viewTabId: string;
  readonly viewTabKind: HostedTileViewTabKind;
  readonly paneId: string;
  readonly presented: boolean;
  readonly viewport: {
    readonly width: number;
    readonly height: number;
    readonly scale: number;
    readonly autoFit: boolean;
    readonly clipped?: boolean;
    readonly requestId: string | null;
  } | null;
}

/** The guest a `<webview>` of this host shows; null for any other element. */
export function browserGuestRegistrationOf(
  element: Element | null,
): string | null {
  if (element === null || element.tagName !== "WEBVIEW") return null;
  return (
    element.parentElement?.getAttribute(BROWSER_GUEST_REGISTRATION_ATTRIBUTE) ??
    null
  );
}

/** Marks `surface` as the tile the guest is drawn over. */
export function markBrowserGuestTile(
  surface: HTMLElement,
  registrationId: string,
): void {
  surface.setAttribute(BROWSER_GUEST_TILE_ATTRIBUTE, registrationId);
}

/** Clears the mark, unless another guest has since taken `surface`. */
export function unmarkBrowserGuestTile(
  surface: HTMLElement,
  registrationId: string,
): void {
  if (surface.getAttribute(BROWSER_GUEST_TILE_ATTRIBUTE) === registrationId) {
    surface.removeAttribute(BROWSER_GUEST_TILE_ATTRIBUTE);
  }
}

/**
 * The tile a presented guest is drawn over, for focus on its `<webview>` or on
 * the key catcher that stands in for the page while its input is held. Both
 * live in this window-level host, outside the DOM of the surface that shows
 * the guest, so this is how a surface finds a page it owns. Null for any other
 * element, and for a guest that is parked rather than shown.
 */
export function browserGuestTileOf(element: Element): HTMLElement | null {
  const registrationId = presentedGuestOf(element);
  if (registrationId === null) return null;
  return document.querySelector<HTMLElement>(
    `[${BROWSER_GUEST_TILE_ATTRIBUTE}="${cssEscape(registrationId)}"]`,
  );
}

/**
 * Hand the keyboard to a guest's page, as a click into it would. Focusing
 * the `<webview>` element is what moves keys into an embedded guest; a
 * `webContents.focus()` from main on the guest moves nothing. While its input
 * is held, the keys go to its catcher instead: focusing the `<webview>` raises
 * no focus event in the app page that would move them there. A page off
 * screen takes nothing: keys typed at it would go where the person cannot see.
 */
export function focusBrowserGuest(registrationId: string): void {
  const guest = guests.get(registrationId);
  if (guest === undefined || !isPresented(guest.wrapper)) return;
  if (guest.inputHeld) catchKeys(guest);
  else guest.webview.focus();
}

/**
 * Hand the keyboard from `from` to a guest's page once the page is on screen,
 * as Enter in its address does. It goes only if `from` keeps focus until
 * then: a person who puts focus elsewhere meanwhile keeps it there. Returns
 * what cancels the wait.
 */
export function focusBrowserGuestOnceShown(
  registrationId: string,
  from: Element,
): () => void {
  const deliver = (): void => {
    if (document.activeElement === from) focusBrowserGuest(registrationId);
  };
  const guest = guests.get(registrationId);
  if (guest !== undefined && isPresented(guest.wrapper)) {
    deliver();
    return () => undefined;
  }
  const cancel = (): void => {
    from.removeEventListener("blur", leave);
    handOffs.delete(handOff);
  };
  const leave = (): void => {
    // Deactivating the window blurs the field but leaves its caret in place.
    if (document.activeElement !== from) cancel();
  };
  const handOff: HandOff = {
    registrationId,
    run: () => {
      cancel();
      deliver();
    },
  };
  handOffs.add(handOff);
  from.addEventListener("blur", leave);
  return cancel;
}

/**
 * The layer over a guest's page, for what the app shows on the page itself.
 * The guests sit above the whole app, so an element in a tile is under its
 * guest whatever its z-index; one in this layer is over the page and clipped
 * with it. Null while the guest is not mounted.
 */
export function browserGuestOverlay(
  registrationId: string,
): HTMLElement | null {
  return guests.get(registrationId)?.overlay ?? null;
}

/** Called when a guest's overlay comes or goes. */
export function subscribeBrowserGuestOverlays(
  listener: () => void,
): () => void {
  overlayListeners.add(listener);
  return () => overlayListeners.delete(listener);
}

function notifyOverlayListeners(): void {
  for (const listener of overlayListeners) listener();
}

/** Whether keyboard focus is in a guest, or held for it. */
export function isBrowserGuestFocused(registrationId: string): boolean {
  return (
    guests.get(registrationId)?.wrapper.contains(document.activeElement) ??
    false
  );
}

export function browserGuestCssSheetAnchorName(viewTabId: string): string {
  return `--traycer-sheet-${viewTabId}`;
}

export function browserGuestCssAnchorName(registrationId: string): string {
  return `--traycer-bv-${registrationId}`;
}

export function browserGuestCssClipAnchorName(registrationId: string): string {
  return `--traycer-bv-clip-${registrationId}`;
}

export function browserGuestCssClipSizeAnchorName(
  registrationId: string,
): string {
  return `--traycer-bv-clip-size-${registrationId}`;
}

const BLANK_GUEST_SRC = "about:blank";
const PARKED_VIEWPORT_WIDTH_PX = 1280;
const PARKED_VIEWPORT_HEIGHT_PX = 720;
// An unshown guest with no read or resize in flight: outside the viewport and
// at zero opacity, so the compositor neither draws it nor runs its animation
// frames. A parked page with a spinner or an animation loop then costs no CPU;
// drawn, each one cost a few percent of a core for as long as it stayed open.
// Chromium suppresses layout synchronization to an off-viewport guest, so main
// holds a draw hold while resizing an unshown guest just as it does for reads.
const PARKED_OFFSET_PX = 10_000;
const PARKED_CSS_TEXT = [
  "position: fixed",
  `inset-inline-start: -${PARKED_OFFSET_PX}px`,
  "inset-block-start: 0",
  `width: ${PARKED_VIEWPORT_WIDTH_PX}px`,
  `height: ${PARKED_VIEWPORT_HEIGHT_PX}px`,
  "opacity: 0",
  "pointer-events: none",
  "display: block",
].join(";");
// An unshown guest main needs frames from (a screenshot, a PiP frame, an
// agent's pointer move): its surface is copied, and its frames run, only while
// it is in the compositor's drawn tree, and filter:opacity(0) keeps it there
// while showing nothing. It need not reach the screen: the app's own UI may
// cover it.
const DRAW_HELD_CSS_TEXT = [
  "position: fixed",
  "inset-inline-start: 0",
  "inset-block-start: 0",
  `width: ${PARKED_VIEWPORT_WIDTH_PX}px`,
  `height: ${PARKED_VIEWPORT_HEIGHT_PX}px`,
  "transform-origin: top left",
  "filter: opacity(0)",
  "pointer-events: none",
  "display: block",
].join(";");

interface PlacementRecord {
  readonly owner: symbol;
  /** As the tile published it. */
  readonly published: BrowserGuestTilePlacement;
  /** As applied: not presented while a cover hides the tile. */
  readonly placement: BrowserGuestTilePlacement;
}

export interface BrowserGuestViewportPresentation extends BrowserViewGuestViewportRequested {
  readonly fitDeferred?: boolean;
  readonly heldFit?: {
    readonly scale: number;
    readonly clipped: boolean;
  } | null;
  readonly confirmed: boolean;
}

interface UndrawnChange {
  readonly size: boolean;
  /** The guest came into view, from parked or held drawn. */
  readonly shown: boolean;
  readonly scale: boolean;
}

interface UndrawnGeometry extends UndrawnChange {
  readonly cancelWait: () => void;
}

interface GuestRecord {
  readonly registrationId: string;
  readonly sheetClipper: HTMLElement;
  readonly clipper: HTMLElement;
  readonly wrapper: HTMLElement;
  readonly webview: HTMLElement;
  /** Where the app draws over the page; it covers the page while it is shown. */
  readonly overlay: HTMLElement;
  viewportRequest: BrowserGuestViewportPresentation | null;
  viewportAcknowledged: boolean;
  reportedPhoneFit: string | null;
  pendingViewport: {
    readonly resolve: (applied: boolean) => void;
    observer: ResizeObserver | null;
  } | null;
  displayScale: number;
  /** As last asked for: the style itself can hold a rounded size or a near-scale. */
  styledWidth: string;
  styledHeight: string;
  styledScale: number;
  /** What changed in the frame the window has yet to draw; null at rest. */
  undrawnGeometry: UndrawnGeometry | null;
  /** Called once `undrawnGeometry` is at rest, or the guest is gone. */
  readonly drawnWaiters: Set<() => void>;
  retainedSize: { readonly width: number; readonly height: number } | null;
  /** Main's read in flight on this guest; while set, an unshown guest draws. */
  drawHoldId: string | null;
  /** Chromium drops this guest's keys and scrolls; they are taken here instead. */
  inputHeld: boolean;
  dialogInputHeld: boolean;
  /** Made at the first hold; keys are taken here only while one lasts. */
  keyCatcher: HTMLElement | null;
  /** The catcher's focus as main last heard it. */
  catcherFocused: boolean;
  /**
   * What the app draws over the page can go with the focus in it, which
   * raises no focus event; the page it hands focus back to may raise none.
   */
  readonly overlayObserver: MutationObserver;
  readonly sizeObserver: ResizeObserver;
  readonly detachPressRelay: () => void;
}

interface RunningHost {
  readonly hostElement: HTMLElement;
  readonly bridge: BrowserViewBridge;
}

/**
 * Works round stale input routing in Chromium: when a guest's new scale reaches
 * the screen in the same frame of the window as its new size, or as the guest
 * itself coming into view, clicks can stop reaching the page's cross-origin
 * frames until the guest's geometry changes again. So that frame is drawn with
 * the scale this factor short of exact (under a device pixel at the far edge of
 * any tile), and the exact scale only follows once it has been drawn.
 */
const NEAR_SCALE_FACTOR = 0.9999;

/**
 * How long a new density waits for the window to draw it. A locked or covered
 * window may draw nothing without being hidden, and a phone must still get the
 * tab then.
 */
const DRAWN_WAIT_LIMIT_MS = 300;

/** A real, laid-out box: Chromium keeps other animations off the compositor. */
const DRAWN_MARKER_CSS_TEXT =
  "position: fixed; top: 0; left: 0; width: 1px; height: 1px; pointer-events: none";
const DRAWN_MARKER_DURATION_MS = 1_000;

const guests = new Map<string, GuestRecord>();
const agentInputHolds = new Map<string, Set<string>>();

/**
 * Holds a guest's input while an agent acts on it and the host refuses the
 * person's input meanwhile (a host before `browser.sessions@2.10`). Each
 * tile showing the guest holds it under its own `owner`.
 */
export function setBrowserGuestAgentInputHeld(
  registrationId: string,
  owner: string,
  held: boolean,
): void {
  const owners = agentInputHolds.get(registrationId) ?? new Set<string>();
  if (held) owners.add(owner);
  else owners.delete(owner);
  if (owners.size === 0) agentInputHolds.delete(registrationId);
  else agentInputHolds.set(registrationId, owners);
  const guest = guests.get(registrationId);
  if (guest !== undefined) syncInputHeld(guest);
}
const placements = new Map<string, PlacementRecord>();
const viewportListeners = new Set<() => void>();
const overlayListeners = new Set<() => void>();
interface HandOff {
  readonly registrationId: string;
  readonly run: () => void;
}

/** Keyboard hand-offs waiting for their guest's page to come on screen. */
const handOffs = new Set<HandOff>();
let running: RunningHost | null = null;
let onActivate: BrowserGuestActivate | null = null;

export function subscribeBrowserGuestViewport(
  listener: () => void,
): () => void {
  viewportListeners.add(listener);
  return () => viewportListeners.delete(listener);
}

/** The transform actually applied, even while a new placement awaits layout. */
export function browserGuestScale(registrationId: string): number {
  const guest = guests.get(registrationId);
  if (guest === undefined) return 1;
  return guest.displayScale / (guest.viewportRequest?.densityScale ?? 1);
}

export function readBrowserGuestViewport(
  registrationId: string | null,
): BrowserGuestViewportPresentation | null {
  return registrationId === null
    ? null
    : (guests.get(registrationId)?.viewportRequest ?? null);
}

/** A React placement cannot retire a request before its host confirmation. */
function shouldRetireUnappliedViewport(
  request: BrowserGuestViewportPresentation,
  state: BrowserViewportState,
  acknowledged: boolean,
): boolean {
  return (
    state.applied === null &&
    (state.revision > request.revision ||
      (request.intent.mode === "fit" && acknowledged))
  );
}

/**
 * A remote holder's size stays until the next request, so that main hears of
 * the change before the page moves under the person's mouse.
 */
function retainConfirmedViewportRequest(
  request: BrowserGuestViewportPresentation,
): BrowserGuestViewportPresentation | null {
  return request.intent.mode === "fixed" ||
    request.densityScale !== undefined ||
    request.remoteHolder
    ? { ...request, confirmed: true }
    : null;
}

export function ownsPhoneFit(
  request: BrowserGuestViewportPresentation,
  state: BrowserViewportState,
): boolean {
  return (
    state.revision < request.revision ||
    (state.revision === request.revision &&
      state.touch &&
      state.fitOwnerId !== null &&
      state.intent.mode === "fit")
  );
}

export function confirmBrowserGuestViewport(input: {
  readonly registrationId: string | null;
  readonly state: BrowserViewportState | null;
  readonly zoom: number;
}): void {
  if (input.registrationId === null || input.state === null) return;
  const guest = guests.get(input.registrationId);
  const request = guest?.viewportRequest ?? null;
  if (guest === undefined || request === null) return;
  if (input.state.revision < request.revision) return;
  // No applied size means the host gave up confirming: a newer revision rolled
  // back, or this Fit was kept unconfirmed because the window drew no frame in
  // time. Once that Fit has laid out, it is done; the guest follows its tile.
  if (
    shouldRetireUnappliedViewport(
      request,
      input.state,
      guest.viewportAcknowledged,
    )
  ) {
    finishViewportLayout(guest, false);
    guest.viewportRequest = null;
    notifyViewportListeners();
    return;
  }
  if (request.phoneFit && !ownsPhoneFit(request, input.state)) {
    guest.viewportRequest = { ...request, phoneFit: false, heldFit: null };
    notifyViewportListeners();
    return;
  }
  if (request.confirmed || !guest.viewportAcknowledged) return;
  if (!matchesViewportConfirmation(request, input.state, input.zoom)) return;
  // Keep the exact intrinsic pixels chosen by native readback (and any active
  // phone density box). Reconstructing them from CSS dimensions × zoom can
  // undo adjacent-pixel correction or collapse the enlarged k× phone surface.
  guest.viewportRequest = retainConfirmedViewportRequest(request);
  notifyViewportListeners();
}

function matchesViewportConfirmation(
  request: BrowserGuestViewportPresentation,
  state: BrowserViewportState,
  zoom: number,
): boolean {
  const applied = state.applied;
  if (applied === null) return false;
  if (zoom !== request.zoom || state.intent.mode !== request.intent.mode)
    return false;
  if (request.intent.mode === "fixed")
    return (
      applied.width === request.intent.width &&
      applied.height === request.intent.height
    );
  const scale = request.densityScale ?? request.zoom;
  return (
    Math.abs(applied.width - request.width / scale) < 1 &&
    Math.abs(applied.height - request.height / scale) < 1
  );
}

function notifyViewportListeners(): void {
  for (const listener of viewportListeners) listener();
}

// Capture size is limited by the renderer's content area, independently of
// the tile's CSS clip. Compare the actual transform, before logical rounding.
function hasFitRoom(request: BrowserViewGuestViewportRequested): boolean {
  const density = request.densityScale ?? 1;
  return (
    request.width / density + 2 <= window.innerWidth &&
    request.height / density + 2 <= window.innerHeight
  );
}

function refreshFitRoom(settled: boolean): void {
  let changed = false;
  for (const guest of guests.values()) {
    const current = guest.viewportRequest;
    if (!current?.phoneFit || current.fitBlocked) continue;
    const room = hasFitRoom(current);
    if (room && (!settled || current.heldFit)) continue;
    if ((current.fitDeferred === true) === !room) continue;
    if (!room && waitForFitShrink(guest, current)) continue;
    guest.viewportRequest = { ...current, fitDeferred: !room };
    changed = true;
  }
  if (changed) notifyViewportListeners();
}

let resizingWindow = false;
interface PendingFitShrink {
  readonly requestId: string;
  blocked: boolean;
}

const shrinking = new WeakMap<GuestRecord, PendingFitShrink>();

// A move already queued at the old scale can reverse a drag if the transform
// changes before Chromium processes the cancellation.
function waitForFitShrink(
  guest: GuestRecord,
  request: BrowserGuestViewportPresentation,
): boolean {
  const { registrationId, requestId, revision } = request;
  if (shrinking.get(guest)?.requestId === requestId) return true;
  const result = viewportResult(guest, request, true);
  if (!running || !result.clipped || guest.reportedPhoneFit !== requestId)
    return false;
  const pending = { requestId, blocked: false };
  shrinking.set(guest, pending);
  void running.bridge
    .reportGuestViewportResult({ ...result, beforeFitShrink: true })
    .catch(() => undefined)
    .then(() => {
      if (shrinking.get(guest) !== pending) return;
      shrinking.delete(guest);
      const current = guest.viewportRequest;
      if (
        guests.get(registrationId) !== guest ||
        current?.requestId !== requestId ||
        current.revision !== revision ||
        !current.phoneFit
      )
        return;
      const fitDeferred =
        resizingWindow || !!current.heldFit || !hasFitRoom(current);
      guest.viewportRequest = {
        ...current,
        fitDeferred,
        fitBlocked: pending.blocked,
      };
      reapplyUnshownPresentation(guest);
      notifyViewportListeners();
    });
  return true;
}

function watchFitRoom(): () => void {
  let grow: number | undefined;
  const resize = () => {
    resizingWindow = true;
    refreshFitRoom(false);
    window.clearTimeout(grow);
    grow = window.setTimeout(() => {
      resizingWindow = false;
      refreshFitRoom(true);
    }, 150);
  };
  window.addEventListener("resize", resize);
  return () => {
    resizingWindow = false;
    window.removeEventListener("resize", resize);
    window.clearTimeout(grow);
  };
}

function setFitBlocked(
  registrationId: string,
  requestId: string,
  revision: number,
  fitBlocked: boolean,
): void {
  const guest = guests.get(registrationId);
  const current = guest?.viewportRequest;
  if (
    !guest ||
    !current?.phoneFit ||
    current.requestId !== requestId ||
    current.revision !== revision
  )
    return;
  if (fitBlocked) waitForFitShrink(guest, current);
  const pending = shrinking.get(guest);
  if (pending?.requestId === requestId) {
    pending.blocked = fitBlocked;
    return;
  }
  const fitDeferred =
    !hasFitRoom(current) || resizingWindow || !!current.heldFit;
  guest.viewportRequest = { ...current, fitBlocked, fitDeferred };
  reapplyUnshownPresentation(guest);
  notifyViewportListeners();
}

function deferAfterRelease(
  guest: GuestRecord,
  current: BrowserGuestViewportPresentation,
): boolean {
  if (shrinking.get(guest)?.requestId === current.requestId) return false;
  return (
    !hasFitRoom(current) || (resizingWindow && current.fitDeferred === true)
  );
}

function setFitHeld(
  registrationId: string,
  requestId: string,
  held: boolean,
): void {
  const guest = guests.get(registrationId);
  const current = guest?.viewportRequest;
  if (!guest || !current?.phoneFit || current.requestId !== requestId) return;
  if (held) {
    const placement = placements.get(registrationId)?.placement;
    let clipped = true;
    if (placement?.presented) {
      const view = placement.viewport;
      if (!view?.autoFit || view.requestId !== requestId) return;
      clipped = view.clipped === true;
    }
    guest.viewportRequest = {
      ...current,
      heldFit: { scale: guest.displayScale, clipped },
    };
  } else {
    if (!current.heldFit) return;
    guest.viewportRequest = {
      ...current,
      heldFit: null,
      fitDeferred: deferAfterRelease(guest, current),
    };
    reapplyUnshownPresentation(guest);
  }
  notifyViewportListeners();
}

/** Arm the window-level host; the returned disposer tears it down. */
export function startPersistentBrowserGuestHost(
  bridge: BrowserViewBridge,
  nextOnActivate: BrowserGuestActivate,
): () => void {
  onActivate = nextOnActivate;
  const hostElement = createHostElement();
  document.body.appendChild(hostElement);
  const mountSub = bridge.onGuestMountRequested(handleMount);
  const releaseSub = bridge.onGuestReleaseRequested(handleRelease);
  const drawHoldSub = bridge.onGuestDrawHoldRequested((request) => {
    void holdGuestDrawn(request)
      .then((applied) =>
        bridge.reportGuestDrawHoldApplied({
          holdId: request.holdId,
          registrationId: request.registrationId,
          applied,
        }),
      )
      .catch(() => undefined);
  });
  const drawReleaseSub = bridge.onGuestDrawHoldReleased(handleDrawHoldReleased);
  const rehideSub = bridge.onGuestFrameRehideRequested((request) => {
    void bridge
      .reportGuestFrameRehide({
        requestId: request.requestId,
        registrationId: request.registrationId,
        rehidden: rehideRequestedGuest(request),
      })
      .catch(() => undefined);
  });
  const inputHeldSub = bridge.onGuestInputHeld(handleInputHeld);
  const stopWatchingFitRoom = watchFitRoom();
  const viewportSub = bridge.onGuestViewportRequested((request) => {
    if ("holdScale" in request) {
      setFitHeld(request.registrationId, request.requestId, request.holdScale);
      return;
    }
    if (!("width" in request)) {
      setFitBlocked(
        request.registrationId,
        request.requestId,
        request.revision,
        request.fitBlocked,
      );
      return;
    }
    void applyDrawnViewportRequest(request)
      .then((applied) => {
        const guest = guests.get(request.registrationId);
        if (guest?.viewportRequest?.requestId === request.requestId)
          guest.reportedPhoneFit =
            request.phoneFit && applied ? request.requestId : null;
        return bridge.reportGuestViewportResult(
          viewportResult(guest, request, applied),
        );
      })
      .catch(() => undefined);
  });
  // Ahead of every app listener, this host being the first to start.
  window.addEventListener("keydown", handleCaughtKey, true);
  window.addEventListener("wheel", claimHeldPageWheel, {
    capture: true,
    passive: true,
  });
  window.addEventListener("auxclick", claimHeldPageClick, true);
  window.addEventListener("contextmenu", claimHeldPageClick, true);
  window.addEventListener("focus", reportCatchersFocus);
  // Focus moving into, or from, what the app draws over a page.
  document.addEventListener("focusin", reportCatchersFocus, true);
  const host: RunningHost = { hostElement, bridge };
  running = host;
  return () => {
    if (running !== host) return;
    running = null;
    onActivate = null;
    mountSub.dispose();
    releaseSub.dispose();
    drawHoldSub.dispose();
    drawReleaseSub.dispose();
    rehideSub.dispose();
    inputHeldSub.dispose();
    window.removeEventListener("keydown", handleCaughtKey, true);
    window.removeEventListener("wheel", claimHeldPageWheel, true);
    window.removeEventListener("auxclick", claimHeldPageClick, true);
    window.removeEventListener("contextmenu", claimHeldPageClick, true);
    window.removeEventListener("focus", reportCatchersFocus);
    document.removeEventListener("focusin", reportCatchersFocus, true);
    stopWatchingFitRoom();
    viewportSub.dispose();
    for (const registrationId of [...guests.keys()]) {
      removeGuest(registrationId);
    }
    hostElement.remove();
    // Live tile publishers still own `placements`; do not clear them here.
  };
}

export function setBrowserGuestTilePlacement(
  owner: symbol,
  placement: BrowserGuestTilePlacement,
): void {
  const applied = appliedPlacement(placement);
  placements.set(placement.registrationId, {
    owner,
    published: placement,
    placement: applied,
  });
  drawPlacement(applied);
}

function viewportResult(
  guest: GuestRecord | undefined,
  request: BrowserViewGuestViewportRequested,
  applied: boolean,
): BrowserViewGuestViewportResult {
  const drawn =
    guest !== undefined && isPresented(guest.wrapper)
      ? guest.webview.getBoundingClientRect()
      : null;
  const viewport = placements.get(request.registrationId)?.placement.viewport;
  return {
    requestId: request.requestId,
    registrationId: request.registrationId,
    revision: request.revision,
    applied,
    squeeze: guest?.displayScale ?? 1,
    corner: drawn === null ? null : { x: drawn.x, y: drawn.y },
    ...(request.phoneFit && {
      clipped:
        drawn !== null &&
        viewport?.requestId === request.requestId &&
        viewport.clipped === true,
    }),
  };
}

function canDrawFullFit(guest: GuestRecord): boolean {
  const current = guest.viewportRequest;
  if (!current?.phoneFit || current.fitBlocked || current.fitDeferred)
    return false;
  if (hasFitRoom(current)) return true;
  if (!waitForFitShrink(guest, current)) {
    guest.viewportRequest = { ...current, fitDeferred: true };
    notifyViewportListeners();
  }
  return false;
}

function drawPlacement(placement: BrowserGuestTilePlacement): void {
  const guest = guests.get(placement.registrationId);
  if (guest === undefined) return;
  // The request and its frame must enter layout together. An older publisher
  // cannot resize the guest while React is still rendering the new frame.
  if (
    placement.presented &&
    guest.pendingViewport !== null &&
    placement.viewport?.requestId !== guest.viewportRequest?.requestId
  )
    return;
  if (
    placement.presented &&
    placement.viewport?.clipped &&
    !canDrawFullFit(guest)
  )
    return;
  applyGuestPresentation(guest, placement);
  observeViewportLayout(guest);
  // A pane resize can move the phone page and change its scale without
  // resizing the guest. Keep native mouse targeting on the same drawing.
  const request = guest.viewportRequest;
  if (
    request !== null &&
    request.requestId === guest.reportedPhoneFit &&
    request.requestId === placement.viewport?.requestId
  ) {
    void running?.bridge
      .reportGuestViewportResult(viewportResult(guest, request, true))
      .catch(() => undefined);
  }
}

const tileCovers = new Set<Element>();

/**
 * Hides the pages of the tiles inside `container` until the returned function
 * is called, as if those tiles were not on screen. A page is drawn above the
 * whole app, so a cover the app draws inside its tile would be under it,
 * whatever its z-index, and the page would keep the pointer. The page stays
 * loaded, parked as a page whose tile is not shown.
 */
export function coverBrowserGuestTiles(container: Element): () => void {
  tileCovers.add(container);
  reapplyCoveredPlacements();
  return () => {
    tileCovers.delete(container);
    reapplyCoveredPlacements();
  };
}

function appliedPlacement(
  published: BrowserGuestTilePlacement,
): BrowserGuestTilePlacement {
  if (!published.presented || !isTileCovered(published.registrationId)) {
    return published;
  }
  return { ...published, presented: false };
}

function isTileCovered(registrationId: string): boolean {
  if (tileCovers.size === 0) return false;
  const surface = document.querySelector(
    `[${BROWSER_GUEST_TILE_ATTRIBUTE}="${cssEscape(registrationId)}"]`,
  );
  if (surface === null) return false;
  for (const cover of tileCovers) if (cover.contains(surface)) return true;
  return false;
}

function reapplyCoveredPlacements(): void {
  for (const [registrationId, record] of placements) {
    const placement = appliedPlacement(record.published);
    if (placement.presented === record.placement.presented) continue;
    placements.set(registrationId, { ...record, placement });
    drawPlacement(placement);
  }
}

export function clearBrowserGuestTilePlacement(
  owner: symbol,
  registrationId: string,
): void {
  const current = placements.get(registrationId);
  if (current === undefined || current.owner !== owner) return;
  placements.delete(registrationId);
  const guest = guests.get(registrationId);
  if (guest !== undefined) {
    applyGuestPresentation(guest, null);
    observeViewportLayout(guest);
  }
}

function handleMount(request: BrowserViewGuestMountRequested): void {
  if (running === null || guests.has(request.registrationId)) return;
  const wrapper = document.createElement("div");
  wrapper.setAttribute(
    BROWSER_GUEST_REGISTRATION_ATTRIBUTE,
    request.registrationId,
  );
  const webview = createGuestWebview(request.registrationId, request.partition);
  // Electron's own `focus()` moves keys into the guest even through an inert
  // wrapper. A page off screen takes none, whoever asks, a menu putting saved
  // focus back included.
  webview.focus = (options) => {
    if (!isPresented(wrapper)) return;
    const ownFocus: unknown = Reflect.get(
      Object.getPrototypeOf(webview),
      "focus",
    );
    if (typeof ownFocus === "function")
      Reflect.apply(ownFocus, webview, [options]);
  };
  wrapper.appendChild(webview);
  const clipper = createGuestClipper(request.registrationId);
  clipper.appendChild(wrapper);
  // After the page, so it paints over it.
  const overlay = document.createElement("div");
  clipper.appendChild(overlay);
  // Focus let go of to nothing; a move elsewhere is heard by the document.
  overlay.addEventListener("focusout", () => {
    reportCatcherFocus(guest);
  });
  const sheetClipper = document.createElement("div");
  sheetClipper.appendChild(clipper);
  running.hostElement.appendChild(sheetClipper);
  const guest: GuestRecord = {
    registrationId: request.registrationId,
    sheetClipper,
    clipper,
    wrapper,
    webview,
    overlay,
    viewportRequest: null,
    viewportAcknowledged: false,
    reportedPhoneFit: null,
    pendingViewport: null,
    displayScale: 1,
    styledWidth: "100%",
    styledHeight: "100%",
    styledScale: 1,
    undrawnGeometry: null,
    drawnWaiters: new Set(),
    retainedSize: null,
    drawHoldId: null,
    inputHeld: false,
    dialogInputHeld: false,
    keyCatcher: null,
    catcherFocused: false,
    overlayObserver: new MutationObserver(() => {
      reportCatcherFocus(guest);
    }),
    // The size a hidden guest keeps is read while it is laid out in its tile.
    // By the time a hide reaches this host the tile has already left layout,
    // so a read then finds no anchor and measures the bare 300x150 webview.
    sizeObserver: new ResizeObserver(() => {
      if (!isPresented(guest.wrapper)) return;
      const densityScale = guest.viewportRequest?.densityScale ?? 1;
      guest.retainedSize = {
        width: Math.max(1, Math.round(webview.offsetWidth / densityScale)),
        height: Math.max(1, Math.round(webview.offsetHeight / densityScale)),
      };
    }),
    // A press inside the guest reaches nothing in this document, so the
    // status-bar popovers (and every other outside-dismissed overlay) stayed
    // open over a browser tile until the next click elsewhere.
    detachPressRelay: attachGuestFramePressRelay(() => webview, document),
  };
  guest.overlayObserver.observe(overlay, { childList: true, subtree: true });
  guest.sizeObserver.observe(webview);
  guests.set(request.registrationId, guest);
  syncInputHeld(guest);
  wrapper.addEventListener(
    "pointerdown",
    (event) => {
      handleGuestPointerDown(guest, event);
    },
    true,
  );
  wrapper.addEventListener(
    "focus",
    (event) => {
      handleGuestFocus(guest, event);
      if (guest.inputHeld && event.target === webview) catchKeys(guest);
    },
    true,
  );
  // Outside every tile's own elements, so nothing else activates its pane.
  overlay.addEventListener(
    "pointerdown",
    (event) => {
      handleGuestPointerDown(guest, event);
    },
    true,
  );
  overlay.addEventListener(
    "focus",
    (event) => {
      handleGuestFocus(guest, event);
    },
    true,
  );
  wrapper.addEventListener("pointerdown", (event) => {
    handleHeldPointerDown(guest, event);
  });
  wrapper.addEventListener("mousedown", (event) => {
    // The catcher keeps the focus the press gave it.
    if (isOverHeldPage(guest, event)) event.preventDefault();
  });
  applyGuestPresentation(
    guest,
    placements.get(request.registrationId)?.placement ?? null,
  );
  notifyOverlayListeners();
}

function handleInputHeld(change: BrowserViewGuestInputHeld): void {
  const guest = guests.get(change.registrationId);
  if (guest === undefined) return;
  guest.dialogInputHeld = change.held;
  syncInputHeld(guest);
}

function syncInputHeld(guest: GuestRecord): void {
  const held =
    guest.dialogInputHeld || agentInputHolds.has(guest.registrationId);
  if (guest.inputHeld === held) return;
  guest.inputHeld = held;
  // Over a guest whose input is held, the wrapper gets the pointer.
  guest.webview.style.pointerEvents = held ? "none" : "";
  if (!held) {
    handKeysBack(guest);
    return;
  }
  if (guest.keyCatcher === null) {
    guest.keyCatcher = createKeyCatcher(guest);
    guest.wrapper.appendChild(guest.keyCatcher);
  }
  if (document.activeElement === guest.webview) catchKeys(guest);
}

/** A held guest's page cannot be typed into: keys meant for it go to the catcher. */
function catchKeys(guest: GuestRecord): void {
  guest.keyCatcher?.focus({ preventScroll: true });
}

/**
 * Takes the keys of a held guest. Whatever saved it as the focused element
 * and puts focus back after the hold reaches the guest instead.
 */
function createKeyCatcher(guest: GuestRecord): HTMLElement {
  const catcher = document.createElement("div");
  catcher.tabIndex = -1;
  catcher.style.cssText = [
    "position: absolute",
    "width: 0",
    "height: 0",
    "outline: none",
    "pointer-events: none",
  ].join(";");
  catcher.focus = (options) => {
    if (guest.inputHeld) HTMLElement.prototype.focus.call(catcher, options);
    else guest.webview.focus(options);
  };
  const report = (): void => {
    reportCatcherFocus(guest);
  };
  catcher.addEventListener("focus", report);
  catcher.addEventListener("blur", report);
  return catcher;
}

/**
 * Main reads focus in the catcher, or in what the app draws over the page, as
 * the guest's. The window losing focus leaves it there: the app's menus act on
 * it meanwhile.
 */
function reportCatcherFocus(guest: GuestRecord): void {
  const active = document.activeElement;
  const focused =
    (guest.keyCatcher !== null && active === guest.keyCatcher) ||
    (active !== null && guest.overlay.contains(active));
  if (focused === guest.catcherFocused) return;
  guest.catcherFocused = focused;
  reportHeldInput({
    kind: focused ? "focused" : "blurred",
    registrationId: guest.registrationId,
  });
}

function reportCatchersFocus(): void {
  for (const guest of guests.values()) reportCatcherFocus(guest);
}

function handKeysBack(guest: GuestRecord): void {
  if (guest.keyCatcher === null || document.activeElement !== guest.keyCatcher)
    return;
  guest.webview.focus();
}

function reportHeldInput(report: BrowserViewGuestHeldInputReport): void {
  if (
    agentInputHolds.has(report.registrationId) &&
    (report.kind === "key" ||
      report.kind === "pointer" ||
      report.kind === "wheel")
  )
    return;
  void running?.bridge.reportGuestHeldInput(report).catch(() => undefined);
}

/**
 * A key typed at a page that gets none. As with a focused guest, the app hears
 * only the chords main would replay to it, and main runs the browser's own.
 */
function handleCaughtKey(event: KeyboardEvent): void {
  const guest = [...guests.values()].find(
    ({ keyCatcher }) => keyCatcher !== null && keyCatcher === event.target,
  );
  if (guest === undefined) return;
  reportHeldInput({
    kind: "key",
    registrationId: guest.registrationId,
    input: {
      key: event.key,
      code: event.code,
      control: event.ctrlKey,
      meta: event.metaKey,
      shift: event.shiftKey,
      alt: event.altKey,
      isAutoRepeat: event.repeat,
    },
  });
  const chord = isTextHistoryShortcut(event, isMac())
    ? null
    : resolveMatchingChord(event);
  const forwarded = chord !== null && isAppForwardedChord(chord);
  // One-shot, as main replays it: held down, the rest is claimed.
  if (forwarded && !event.repeat) return;
  event.stopImmediatePropagation();
  // Other shortcuts stay the menus'.
  if (
    forwarded ||
    !(event.metaKey || event.ctrlKey || event.altKey) ||
    browserZoomStepForKey(event.key) !== null ||
    (chord !== null && browserScopedCommandForChord(chord) !== null)
  ) {
    event.preventDefault();
  }
}

function handleHeldPointerDown(guest: GuestRecord, event: PointerEvent): void {
  if (!isOverHeldPage(guest, event)) return;
  reportHeldInput({
    kind: "pointer",
    registrationId: guest.registrationId,
  });
  // As the press would have done in the page.
  catchKeys(guest);
}

/** A scroll at a held page: never the app's, its history swipe included. */
function claimHeldPageWheel(event: WheelEvent): void {
  const guest = heldPageUnder(event);
  if (guest === undefined) return;
  event.stopImmediatePropagation();
  reportHeldInput({ kind: "wheel", registrationId: guest.registrationId });
}

/** Mouse back and forward, or a menu, at a held page is not the app's. */
function claimHeldPageClick(event: MouseEvent): void {
  if (heldPageUnder(event) === undefined) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

function heldPageUnder(event: MouseEvent): GuestRecord | undefined {
  return [...guests.values()].find(
    (guest) => event.target === guest.wrapper && isOverHeldPage(guest, event),
  );
}

/** A fixed viewport can leave part of the wrapper outside the page. */
function isOverHeldPage(guest: GuestRecord, event: MouseEvent): boolean {
  if (!guest.inputHeld || isRelayedGuestFramePress(event)) return false;
  const page = guest.webview.getBoundingClientRect();
  return (
    event.clientX >= page.left &&
    event.clientX < page.right &&
    event.clientY >= page.top &&
    event.clientY < page.bottom
  );
}

function handleRelease(request: BrowserViewGuestReleaseRequested): void {
  removeGuest(request.registrationId);
}

/** Resolves once the held guest has been drawn; false for an unknown guest. */
function holdGuestDrawn(
  request: BrowserViewGuestDrawHoldRequested,
): Promise<boolean> {
  const guest = guests.get(request.registrationId);
  if (guest === undefined) return Promise.resolve(false);
  guest.drawHoldId = request.holdId;
  reapplyUnshownPresentation(guest);
  // The first frame commits the drawn posture; the second has drawn it.
  return new Promise<boolean>((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        resolve(guests.get(request.registrationId) === guest);
      });
    });
  });
}

function handleDrawHoldReleased(
  request: BrowserViewGuestDrawHoldReleased,
): void {
  const guest = guests.get(request.registrationId);
  if (guest === undefined || guest.drawHoldId !== request.holdId) return;
  guest.drawHoldId = null;
  reapplyUnshownPresentation(guest);
}

/**
 * False, re-hiding nothing, when the window is on screen again by the time
 * the request lands: main then resets the guest the way such a window needs.
 * A guest that is gone, or drawn for another read, has nothing to re-hide.
 */
function rehideRequestedGuest(
  request: BrowserViewGuestFrameRehideRequested,
): boolean {
  const guest = guests.get(request.registrationId);
  if (guest === undefined || guest.drawHoldId !== null) return true;
  if (isWindowOnScreen()) return false;
  rehideGuestFrame(guest.wrapper);
  return true;
}

/** A shown guest is drawn anyway, and its frame owns its own layout timing. */
function reapplyUnshownPresentation(guest: GuestRecord): void {
  const placement = placements.get(guest.registrationId)?.placement ?? null;
  if (placement !== null && placement.presented) return;
  applyGuestPresentation(guest, placement);
}

/**
 * Applies `request`, and when that changes the guest's density, waits until the
 * window has drawn it: until then Chromium places a tap or a click by the old
 * one.
 */
async function applyDrawnViewportRequest(
  request: BrowserViewGuestViewportRequested,
): Promise<boolean> {
  const guest = guests.get(request.registrationId);
  const previousScale = guest?.viewportRequest?.densityScale ?? 1;
  const applied = await applyViewportRequest(request);
  if (!applied || guest === undefined) return applied;
  const isChange = (request.densityScale ?? 1) !== previousScale;
  // A waiter: an earlier request's density is not drawn yet.
  if (isChange || guest.drawnWaiters.size > 0) await guestGeometryDrawn(guest);
  return true;
}

function applyViewportRequest(
  request: BrowserViewGuestViewportRequested,
): Promise<boolean> {
  const guest = guests.get(request.registrationId);
  if (guest === undefined) return Promise.resolve(false);
  finishViewportLayout(guest, false);
  guest.viewportRequest = {
    ...request,
    ...(request.phoneFit && !hasFitRoom(request) && { fitDeferred: true }),
    confirmed: false,
  };
  guest.viewportAcknowledged = false;
  const applied = new Promise<boolean>((resolve) => {
    guest.pendingViewport = { resolve, observer: null };
  });
  notifyViewportListeners();
  const placement = placements.get(request.registrationId)?.placement ?? null;
  if (request.remoteHolder) {
    if (placement === null || !placement.presented) {
      applyGuestPresentation(guest, placement);
    } else {
      applyGuestViewport(guest, placement, false);
    }
    const matches =
      guest.webview.offsetWidth === request.width &&
      guest.webview.offsetHeight === request.height;
    guest.viewportAcknowledged = matches;
    finishViewportLayout(guest, matches);
    notifyViewportListeners();
  } else if (placement === null || !placement.presented) {
    applyGuestPresentation(guest, placement);
    observeViewportLayout(guest);
  }
  return applied;
}

function observeViewportLayout(guest: GuestRecord): void {
  const pending = guest.pendingViewport;
  const request = guest.viewportRequest;
  if (pending === null || pending.observer !== null || request === null) return;
  pending.observer = new ResizeObserver(() => {
    if (guest.pendingViewport !== pending) return;
    if (
      guest.webview.offsetWidth !== request.width ||
      guest.webview.offsetHeight !== request.height
    )
      return;
    guest.viewportAcknowledged = true;
    // Notify the host-confirmation effect even for a reused revision/geometry.
    guest.viewportRequest = { ...request };
    finishViewportLayout(guest, true);
    notifyViewportListeners();
  });
  pending.observer.observe(guest.webview);
}

function finishViewportLayout(guest: GuestRecord, applied: boolean): void {
  const pending = guest.pendingViewport;
  guest.pendingViewport = null;
  pending?.observer?.disconnect();
  pending?.resolve(applied);
}

function removeGuest(registrationId: string): void {
  const guest = guests.get(registrationId);
  if (guest === undefined) return;
  guests.delete(registrationId);
  guest.overlayObserver.disconnect();
  guest.sizeObserver.disconnect();
  guest.detachPressRelay();
  guest.undrawnGeometry?.cancelWait();
  for (const settle of guest.drawnWaiters) settle();
  finishViewportLayout(guest, false);
  notifyViewportListeners();
  relinquishGuestFocus(guest);
  guest.sheetClipper.remove();
  notifyOverlayListeners();
}

function handleGuestPointerDown(guest: GuestRecord, event: Event): void {
  // The relayed press follows the guest's focus, which already activated.
  if (isRelayedGuestFramePress(event)) return;
  const placement = placements.get(guest.registrationId)?.placement;
  if (placement === undefined || !placement.presented) return;
  onActivate?.pointerDown(placement.viewTabId, placement.paneId, {
    defaultPrevented: event.defaultPrevented,
    scope: guest.wrapper,
    target: event.target,
  });
}

function handleGuestFocus(guest: GuestRecord, event: Event): void {
  const placement = placements.get(guest.registrationId)?.placement;
  if (placement === undefined || !placement.presented) return;
  onActivate?.focus(placement.viewTabId, placement.paneId, {
    defaultPrevented: event.defaultPrevented,
    scope: guest.wrapper,
    target: event.target,
  });
}

function createHostElement(): HTMLElement {
  const element = document.createElement("div");
  element.setAttribute("data-testid", PERSISTENT_BROWSER_GUEST_HOST_TEST_ID);
  element.style.position = "fixed";
  element.style.inset = "0px";
  element.style.pointerEvents = "none";
  element.style.zIndex = "0";
  return element;
}

function createGuestWebview(
  registrationId: string,
  partition: string,
): HTMLElement {
  const webview = document.createElement("webview");
  // The fragment is the grant correlation main actually receives
  // (`params.src`).
  webview.setAttribute("src", `${BLANK_GUEST_SRC}#${registrationId}`);
  webview.setAttribute("partition", partition);
  // GSI/OAuth open their sign-in window after async work, so Chromium only
  // creates it when the guest is allowed popups; main gesture-gates the open.
  webview.setAttribute("allowpopups", "");
  webview.style.display = "flex";
  webview.style.width = "100%";
  webview.style.height = "100%";
  webview.style.transform = "none";
  webview.style.border = "none";
  return webview;
}

function createGuestClipper(registrationId: string): HTMLElement {
  const clipper = document.createElement("div");
  const anchorName = browserGuestCssClipAnchorName(registrationId);
  const sizeAnchorName = browserGuestCssClipSizeAnchorName(registrationId);
  // clip-path clips fixed descendants without changing their containing block.
  // Paint containment or a transform would break the external surface anchor.
  clipper.style.cssText = [
    "position: fixed",
    `position-anchor: ${anchorName}`,
    `top: anchor(${anchorName} top, 0px)`,
    `left: anchor(${anchorName} left, 0px)`,
    `width: anchor-size(${sizeAnchorName} width, anchor-size(${anchorName} width, 100%))`,
    `height: anchor-size(${sizeAnchorName} height, anchor-size(${anchorName} height, 100%))`,
    "pointer-events: none",
  ].join(";");
  return clipper;
}

function applyGuestPresentation(
  guest: GuestRecord,
  placement: BrowserGuestTilePlacement | null,
): void {
  const nextPresented = placement !== null && placement.presented;
  // The sheet and stage clips intersect. Both follow CSS anchors, including
  // moves without a resize, while the fixed guest keeps its containing block.
  if (nextPresented) {
    const anchorName = browserGuestCssSheetAnchorName(placement.viewTabId);
    guest.sheetClipper.dataset.browserGuestSheet = placement.viewTabId;
    guest.sheetClipper.style.cssText = [
      "position: fixed",
      `position-anchor: ${anchorName}`,
      `top: anchor(${anchorName} top, 0px)`,
      `left: anchor(${anchorName} left, 0px)`,
      `width: anchor-size(${anchorName} width, 100%)`,
      `height: anchor-size(${anchorName} height, 100%)`,
      "pointer-events: none",
    ].join(";");
  } else {
    delete guest.sheetClipper.dataset.browserGuestSheet;
  }
  // A parked or draw-held guest sits outside any stage: no stage clip applies.
  guest.clipper.style.clipPath = nextPresented ? "inset(0)" : "none";
  guest.overlay.style.cssText = nextPresented
    ? OVERLAY_CSS_TEXT
    : "display: none";
  if (isPresented(guest.wrapper) && !nextPresented) relinquishGuestFocus(guest);
  if (placement !== null && placement.presented) {
    const comesIntoView = !isPresented(guest.wrapper);
    applyGuestPosture(
      guest.wrapper,
      "presented",
      presentedCssText(guest.registrationId),
      placement,
    );
    applyGuestViewport(guest, placement, comesIntoView);
    for (const handOff of handOffs) {
      if (handOff.registrationId === guest.registrationId) handOff.run();
    }
    return;
  }
  // A guest's surface is copied only while the compositor draws it.
  // Independently composited <webview> can leak under visibility:hidden, and
  // display:none stops it compositing altogether, so neither is used as a
  // posture (`rehideGuestFrame` pulses visibility only within one task). Parked
  // is not drawn; a read in flight holds it drawn. Retained and unbound share
  // each posture - only the state attribute differs.
  applyGuestPosture(
    guest.wrapper,
    placement === null ? "unbound" : "retained",
    guest.drawHoldId === null ? PARKED_CSS_TEXT : DRAW_HELD_CSS_TEXT,
    null,
  );
  applyGuestViewport(guest, null, false);
  if (guest.drawHoldId !== null) fitDrawHeldGuest(guest);
}

/**
 * Chromium takes the guest's paint scale from the transform at the origin.
 * This projection preserves unit scale there while fitting the whole guest:
 * it divides positions by 1 + x * horizontal + y * vertical. The one-pixel
 * inset allows for rounding. Viewport units track window resize and app zoom.
 */
function fitDrawHeldGuest(guest: GuestRecord): void {
  const width = guest.retainedSize?.width || PARKED_VIEWPORT_WIDTH_PX;
  const height = guest.retainedSize?.height || PARKED_VIEWPORT_HEIGHT_PX;
  const horizontal = `max(0, calc(1px / max(1px, 100vw - 1px) - 1 / ${width}))`;
  const vertical = `max(0, calc(1px / max(1px, 100vh - 1px) - 1 / ${height}))`;
  // Limit the invisible filter's surface to the guest's own painted area.
  const style = guest.wrapper.style;
  style.width = `${width}px`;
  style.height = `${height}px`;
  style.transform = `matrix3d(1, 0, 0, ${horizontal}, 0, 1, 0, ${vertical}, 0, 0, 1, 0, 0, 0, 0, 1)`;
}

function applyGuestViewport(
  guest: GuestRecord,
  placement: BrowserGuestTilePlacement | null,
  comesIntoView: boolean,
): void {
  const request = guest.viewportRequest;
  const dimensions =
    request ??
    placement?.viewport ??
    (placement === null ? guest.retainedSize : null);
  // A remote size can arrive while a hidden tile still has its old placement.
  guest.displayScale = placement?.presented
    ? (placement.viewport?.scale ?? 1)
    : (request?.heldFit?.scale ?? 1);
  if (dimensions === null) {
    styleGuestGeometry(
      guest,
      { width: "100%", height: "100%" },
      1,
      comesIntoView,
    );
    guest.retainedSize = {
      width: guest.wrapper.clientWidth,
      height: guest.wrapper.clientHeight,
    };
    return;
  }
  const densityScale = request?.densityScale ?? 1;
  guest.retainedSize = {
    width: Math.max(1, Math.round(dimensions.width / densityScale)),
    height: Math.max(1, Math.round(dimensions.height / densityScale)),
  };
  guest.webview.style.transformOrigin = "top left";
  styleGuestGeometry(
    guest,
    { width: `${dimensions.width}px`, height: `${dimensions.height}px` },
    guest.displayScale / densityScale,
    comesIntoView,
  );
}

function styleGuestGeometry(
  guest: GuestRecord,
  size: { readonly width: string; readonly height: string },
  scale: number,
  comesIntoView: boolean,
): void {
  const sizeChanged =
    guest.styledWidth !== size.width || guest.styledHeight !== size.height;
  const scaleChanged = guest.styledScale !== scale;
  const undrawn = guest.undrawnGeometry;
  const wasShown = undrawn?.shown === true;
  const shown = comesIntoView || (wasShown && isPresented(guest.wrapper));
  if (!sizeChanged && !scaleChanged && shown === wasShown) return;
  guest.webview.style.width = size.width;
  guest.webview.style.height = size.height;
  guest.styledWidth = size.width;
  guest.styledHeight = size.height;
  guest.styledScale = scale;
  styleGuestScale(guest, {
    size: sizeChanged || undrawn?.size === true,
    shown,
    scale: scaleChanged || undrawn?.scale === true,
  });
}

function styleGuestScale(guest: GuestRecord, undrawn: UndrawnChange): void {
  const near = undrawn.scale && (undrawn.size || undrawn.shown);
  const scale = guest.styledScale * (near ? NEAR_SCALE_FACTOR : 1);
  const style = guest.webview.style;
  style.transform =
    guest.styledWidth === "100%" && scale === 1 ? "none" : `scale(${scale})`;
  guest.undrawnGeometry?.cancelWait();
  guest.undrawnGeometry = {
    ...undrawn,
    cancelWait: onNextFrameDrawn(() => {
      guest.undrawnGeometry = null;
      // The last step is a scale change of its own, undrawn in its turn.
      if (near) {
        styleGuestScale(guest, { size: false, shown: false, scale: true });
      } else for (const settle of guest.drawnWaiters) settle();
    }),
  };
}

/**
 * Runs `drawn` once a frame holding the styles as they are now has been drawn.
 * Later animation frames do not show that: after a stall Chromium runs two in
 * a row and draws only the second. An animation the compositor runs is `ready`
 * only when its first frame has been drawn. In a hidden window it is ready
 * with nothing drawn, so it starts in an animation frame, which such a window
 * does not run, and starts again if the window was hidden meanwhile.
 */
function onNextFrameDrawn(drawn: () => void): () => void {
  let cancelled = false;
  const start = (): number =>
    requestAnimationFrame(() => {
      const marker = document.createElement("div");
      marker.style.cssText = DRAWN_MARKER_CSS_TEXT;
      document.body.appendChild(marker);
      const animation = marker.animate(
        [{ opacity: 0.01 }, { opacity: 0.02 }],
        DRAWN_MARKER_DURATION_MS,
      );
      void animation.ready.then(() => {
        marker.remove();
        if (cancelled) return;
        if (document.hidden) frame = start();
        else drawn();
      });
    });
  let frame = start();
  return () => {
    cancelled = true;
    cancelAnimationFrame(frame);
  };
}

/** Settles when the window has drawn `guest` as it is styled now, or draws nothing. */
function guestGeometryDrawn(guest: GuestRecord): Promise<void> {
  if (guest.undrawnGeometry === null || document.hidden)
    return Promise.resolve();
  return new Promise((resolve) => {
    const settle = (): void => {
      clearTimeout(limit);
      guest.drawnWaiters.delete(settle);
      resolve();
    };
    const limit = setTimeout(settle, DRAWN_WAIT_LIMIT_MS);
    guest.drawnWaiters.add(settle);
  });
}

function relinquishGuestFocus(guest: GuestRecord): void {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !guest.wrapper.contains(active)) {
    return;
  }
  runPresentationLossBlur(() => {
    active.blur();
  });
}

function presentedCssText(registrationId: string): string {
  const anchorName = browserGuestCssAnchorName(registrationId);
  return [
    "position: fixed",
    `position-anchor: ${anchorName}`,
    `top: anchor(${anchorName} top)`,
    `left: anchor(${anchorName} left)`,
    `width: anchor-size(${anchorName} width)`,
    `height: anchor-size(${anchorName} height)`,
    "opacity: 1",
    "pointer-events: auto",
    "display: block",
    "overflow: hidden",
  ].join(";");
}

/**
 * Fills the clip, the part of the presented page in view: a page painted
 * larger than its tile would put what is centered over all of it out of
 * sight. Only what is drawn in it takes the pointer.
 */
const OVERLAY_CSS_TEXT = [
  "position: absolute",
  "inset: 0",
  "pointer-events: none",
].join(";");

function applyGuestPosture(
  wrapper: HTMLElement,
  state: "presented" | "retained" | "unbound",
  cssText: string,
  ownership: BrowserGuestTilePlacement | null,
): void {
  wrapper.style.cssText = cssText;
  wrapper.inert = ownership === null;
  wrapper.setAttribute(BROWSER_GUEST_STATE_ATTRIBUTE, state);
  if (ownership === null) {
    wrapper.setAttribute("aria-hidden", "true");
    clearHostedTileOwnership(wrapper);
    return;
  }
  wrapper.removeAttribute("aria-hidden");
  wrapper.setAttribute(HOSTED_TILE_INSTANCE_ID_ATTRIBUTE, ownership.instanceId);
  wrapper.setAttribute(HOSTED_TILE_PANE_ID_ATTRIBUTE, ownership.paneId);
  wrapper.setAttribute(HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE, ownership.viewTabId);
  wrapper.setAttribute(
    HOSTED_TILE_VIEW_TAB_KIND_ATTRIBUTE,
    ownership.viewTabKind,
  );
}

function clearHostedTileOwnership(wrapper: HTMLElement): void {
  wrapper.removeAttribute(HOSTED_TILE_INSTANCE_ID_ATTRIBUTE);
  wrapper.removeAttribute(HOSTED_TILE_PANE_ID_ATTRIBUTE);
  wrapper.removeAttribute(HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE);
  wrapper.removeAttribute(HOSTED_TILE_VIEW_TAB_KIND_ATTRIBUTE);
}

/**
 * Whether focus on `a` and on `b` is focus in the same presented guest. A
 * guest moves focus between its `<webview>` and its key catcher as its input
 * is held and released, so focusing one can land on the other.
 */
export function sameBrowserGuest(a: Element, b: Element): boolean {
  const registrationId = presentedGuestOf(a);
  return registrationId !== null && presentedGuestOf(b) === registrationId;
}

function isPresented(wrapper: Element): boolean {
  return wrapper.getAttribute(BROWSER_GUEST_STATE_ATTRIBUTE) === "presented";
}

/** The registration of the presented guest `element` is inside, if any. */
export function presentedGuestOf(element: Element): string | null {
  const wrapper = element.closest(`[${BROWSER_GUEST_REGISTRATION_ATTRIBUTE}]`);
  if (wrapper === null || !isPresented(wrapper)) return null;
  return wrapper.getAttribute(BROWSER_GUEST_REGISTRATION_ATTRIBUTE);
}
