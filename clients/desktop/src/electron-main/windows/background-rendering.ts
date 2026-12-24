import { RunnerHostInvoke } from "../../ipc-contracts/ipc-channels";

/**
 * Background throttling for GUI windows, and the one demand that turns it off.
 *
 * GUI windows keep Electron's default `backgroundThrottling: true`, so Chromium
 * treats a covered (macOS only), minimised or hidden window the way a
 * browser treats a background tab: `document.visibilityState` reports
 * `"hidden"`, rAF and CSS animations stop, and the window's compositor stops
 * drawing. Timers only align to one second: the two deeper timer throttles
 * are off (`BACKGROUND_TIMER_THROTTLES`, `app/lifecycle.ts`), so transport
 * keepalives keep their cadence.
 *
 * The exception is the browser tile's WebRTC video plane (#1613). A hidden
 * window presents no frames, so `requestVideoFrameCallback` stops and the
 * receiver's own reporting goes silent; the tile's sender reads that silence
 * as a path that cannot carry frames and ratchets its capture rate down for
 * the rest of the session. So a
 * renderer asks for throttling off while it holds a video-plane media entry
 * (`gui-app/src/lib/browser-view/tiles/desktop-background-rendering.ts`) and
 * hands it back when the last one is disposed.
 *
 * The other exception is a read of a guest in the window that needs one of its
 * frames: a remote device's capture for as long as it runs, and an agent's
 * screenshot, frame-aligned input or viewport change for that one command.
 * Chromium draws no guest frame in a window whose compositor stopped, so main
 * holds the window drawing itself ({@link holdBackgroundRendering}) for that
 * long, and the screen lock no longer stops it.
 *
 * The last is a window whose page is on its way: until the page arrives its
 * process would run as a background one (`loadOutOfBackground`,
 * `window-factory.ts`).
 *
 * Why not leave throttling off for the whole window, as it was: Electron
 * implements `backgroundThrottling: false` by making
 * `RenderWidgetHostImpl::WasHidden()` return early
 * (`patches/chromium/disable_hidden.patch`) and by keeping the window's
 * compositor drawing (`NativeWindow::UpdateBackgroundThrottlingState`). A
 * window that had been shown once therefore stayed `"visible"` through
 * occlusion, minimise and hide for the rest of its life, kept every animation
 * and timer running, and kept swapping frames to the WindowServer while nobody
 * could see it (traycer#2355).
 *
 * Two Electron facts shape the code below.
 *
 * - `setBackgroundThrottling(false)` re-shows a hidden widget. So a call that
 *   changes nothing is made only when a page, or a frame in it, arrives
 *   (below).
 * - Allowing throttling again hides the page of a window that is hidden or
 *   occluded by then. Either value reaches only the hosts of what the window
 *   shows now. A load's own host, an iframe's too, takes the value it is made
 *   with, starts hidden, and becomes a current one as its page arrives. So the
 *   value is said again then: otherwise a page would draw unseen after a hold
 *   that ended while it was on its way, and not draw under one that did not.
 *   An iframe that arrives in a hidden window under a hold still does not draw:
 *   `false` shows iframes only when the page itself was hidden.
 *   When the last reader of a guest (a screenshot, pointer move or wheel, its
 *   deadline included, a remote device's capture or PiP) hands its throttling
 *   back, the guest is put back to sleep the way Chromium holds the window:
 *   the page makes its frame not rendered for one pass in a window Chromium
 *   treats as hidden, and a copy that keeps it hidden recovers it in one it
 *   treats as occluded (`browser-view/manager/browser-view-guest-rest.ts`).
 *   Neither changes what a person sees. A copy still stuck half a second
 *   after the hand-back in a window that wants a copy holds the window
 *   drawing until it ends: at most once per hand-back, for at most two
 *   seconds, so after a command's own 15 s the window draws at most two more.
 *   A viewport change holds only the window, so it has no guest to put back.
 *
 * A document's demand belongs to the document that made it. Each new document
 * re-asserts its own demand when it installs (normally "not required"), and
 * main also clears it once a main-frame navigation has COMMITTED (a document,
 * or an error page via `did-fail-load`) or the renderer process is gone,
 * because none of these leaves anyone who would send the release. Not on
 * `did-start-navigation`: that also fires for a navigation the navigation
 * guard then cancels, and the live document would lose its demand. Electron
 * does not emit `did-fail-load` for such a cancel (`ERR_ABORTED`).
 */

/** The slice of `WebContents` this module drives; narrow so tests can fake it. */
export interface BackgroundRenderingTarget {
  isDestroyed(): boolean;
  getBackgroundThrottling(): boolean;
  setBackgroundThrottling(allowed: boolean): void;
}

/**
 * The slice of `RunnerIpcBridge.handleInvoke` the switch registers on: its
 * handler reads only the asking window's WebContents.
 */
export interface BackgroundRenderingIpc {
  handleInvoke(
    channel: string,
    handler: (
      event: { readonly sender: BackgroundRenderingTarget },
      ...args: unknown[]
    ) => unknown,
  ): void;
}

export interface BackgroundRenderingWindow extends BackgroundRenderingTarget {
  on(event: "did-navigate", listener: () => void): unknown;
  on(
    event: "did-frame-navigate",
    listener: (
      event: unknown,
      url: string,
      httpResponseCode: number,
      httpStatusText: string,
      isMainFrame: boolean,
    ) => void,
  ): unknown;
  on(
    event: "did-fail-load",
    listener: (
      event: unknown,
      errorCode: number,
      errorDescription: string,
      validatedURL: string,
      isMainFrame: boolean,
    ) => void,
  ): unknown;
  on(event: "render-process-gone", listener: () => void): unknown;
}

/**
 * What a window's throttling answers to: its document's own demand, and the
 * holds main itself takes. Throttling is off while either asks for it.
 */
interface BackgroundRenderingDemand {
  document: boolean;
  holds: number;
}

const demands = new WeakMap<
  BackgroundRenderingTarget,
  BackgroundRenderingDemand
>();

function demandFor(
  target: BackgroundRenderingTarget,
): BackgroundRenderingDemand {
  const existing = demands.get(target);
  if (existing !== undefined) return existing;
  const demand: BackgroundRenderingDemand = { document: false, holds: 0 };
  demands.set(target, demand);
  return demand;
}

/** A closing window's page is destroyed before the window: it needs nothing. */
function applyDemand(target: BackgroundRenderingTarget): void {
  if (target.isDestroyed()) return;
  const allowed = !isBackgroundRenderingRequired(target);
  if (target.getBackgroundThrottling() === allowed) return;
  target.setBackgroundThrottling(allowed);
}

function setDocumentDemand(
  target: BackgroundRenderingTarget,
  required: boolean,
): void {
  demandFor(target).document = required;
  applyDemand(target);
}

/** Whether anything currently keeps this window drawing while unseen. */
export function isBackgroundRenderingRequired(
  target: BackgroundRenderingTarget,
): boolean {
  const demand = demands.get(target);
  return demand !== undefined && (demand.document || demand.holds > 0);
}

/**
 * Keeps the window drawing until released, whatever its document asks for or
 * however it navigates. Every read that needs a frame of a guest in the window
 * takes one: Chromium draws no guest frame in a window whose compositor
 * stopped, and a locked screen, another Space or a window never shown since
 * launch all stop it.
 */
export function holdBackgroundRendering(target: BackgroundRenderingTarget): {
  release(): void;
} {
  const demand = demandFor(target);
  demand.holds += 1;
  applyDemand(target);
  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      demand.holds -= 1;
      applyDemand(target);
    },
  };
}

export function installBackgroundRenderingReset(
  target: BackgroundRenderingWindow,
): void {
  const sayAgain = (): void => {
    target.setBackgroundThrottling(!isBackgroundRenderingRequired(target));
  };
  const pageArrived = (): void => {
    demandFor(target).document = false;
    sayAgain();
  };
  target.on("did-navigate", pageArrived);
  target.on(
    "did-frame-navigate",
    (_event, _url, _httpResponseCode, _httpStatusText, isMainFrame) => {
      if (!isMainFrame) sayAgain();
    },
  );
  target.on(
    "did-fail-load",
    (_event, _errorCode, _errorDescription, _validatedURL, isMainFrame) => {
      if (isMainFrame) pageArrived();
    },
  );
  target.on("render-process-gone", () => setDocumentDemand(target, false));
}

/**
 * The renderer's own switch. `event.sender` is the asking window's
 * WebContents, already vetted as a registered top frame by `handleInvoke`, so
 * a window can only ever change itself.
 */
export function registerBackgroundRenderingIpc(
  bridge: BackgroundRenderingIpc,
): void {
  bridge.handleInvoke(
    RunnerHostInvoke.backgroundRenderingSet,
    (event, required) => {
      if (typeof required !== "boolean") {
        throw new Error("backgroundRendering.set expects a boolean");
      }
      setDocumentDemand(event.sender, required);
      return null;
    },
  );
}
