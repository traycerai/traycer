import {
  BrowserWindow,
  webContents,
  type BaseWindow,
  type WebContents,
} from "electron";
import { isHeldGuestFocused } from "../app/held-guest-focus";
import { log } from "../app/logger";
import { windowReloadsRefused } from "./window-reload-controller";

type MenuModality = "mouse" | "keyboard";
type MenuTarget = {
  target: WebContents;
  phase: "candidate" | "open";
  onDestroyed: () => void;
};
const menuTargets = new WeakMap<WebContents, MenuTarget>();

function clearMenuTarget(host: WebContents): void {
  const current = menuTargets.get(host);
  menuTargets.delete(host);
  if (current !== undefined && !current.target.isDestroyed())
    current.target.off("destroyed", current.onDestroyed);
}

/** Capture before Chromium moves focus to the app for a menubar press. */
export function watchMenuReloadPress(host: WebContents): () => void {
  const onMouse = (
    _event: Electron.Event,
    input: Electron.MouseInputEvent,
  ): void => {
    if (input.type !== "mouseDown" || input.button !== "left") return;
    if (menuTargets.get(host)?.phase === "open") return;
    const focused = focusedPageIn(host);
    const target =
      focused === host && !host.isDevToolsFocused()
        ? (heldGuestIn(host) ?? focused)
        : focused;
    clearMenuTarget(host);
    const onDestroyed = (): void => clearMenuTarget(host);
    menuTargets.set(host, { target, phase: "candidate", onDestroyed });
    target.once("destroyed", onDestroyed);
  };
  host.on("before-mouse-event", onMouse);
  return () => {
    if (!host.isDestroyed()) host.off("before-mouse-event", onMouse);
    clearMenuTarget(host);
  };
}

export function reportMenuReloadSession(
  host: WebContents,
  phase: "open" | "close",
  modality: MenuModality,
): void {
  const current = menuTargets.get(host);
  if (
    phase === "open" &&
    modality === "mouse" &&
    current?.phase === "candidate"
  ) {
    current.phase = "open";
  } else {
    clearMenuTarget(host);
  }
}

export function takeMenuReloadTarget(
  host: WebContents,
): WebContents | undefined {
  const current = menuTargets.get(host);
  const target = current?.phase === "open" ? current.target : undefined;
  clearMenuTarget(host);
  return target;
}

/**
 * The page holding the keyboard focus of the window whose page is `host`: a
 * guest's, or `host` itself, as for its DevTools. Guest `isFocused()` reflects
 * the root view's focus, so Electron's global `getFocusedWebContents()` can
 * choose an unrelated, even retained, webview. Chromium's focused frame
 * identifies the actual keyboard recipient.
 */
export function focusedPageIn(host: WebContents): WebContents {
  const frame = host.focusedFrame;
  return host.isDevToolsFocused() || frame === null
    ? host
    : (webContents.fromFrame(frame) ?? host);
}

/**
 * Reloads a page shown as a browser tab, by its contents id; false for any
 * other page.
 */
export type ReloadBrowserTab = (
  webContentsId: number,
  ignoreCache: boolean,
) => boolean;

/** Reload the page owning keyboard focus in this window, including a guest. */
export function reloadFocusedPage(
  window: BaseWindow | undefined,
  ignoreCache: boolean,
  requestWindowReload:
    | ((owner: BrowserWindow, ignoreCache: boolean) => boolean | void)
    | undefined,
  reloadBrowserTab: ReloadBrowserTab,
): void {
  reloadMenuPage(
    window,
    ignoreCache,
    requestWindowReload,
    reloadBrowserTab,
    undefined,
  );
}

export function reloadMenuPage(
  window: BaseWindow | undefined,
  ignoreCache: boolean,
  requestWindowReload:
    | ((owner: BrowserWindow, ignoreCache: boolean) => boolean | void)
    | undefined,
  reloadBrowserTab: ReloadBrowserTab,
  savedTarget: WebContents | undefined,
): void {
  try {
    // Built-in detached DevTools has no BaseWindow; this lookup also recognizes
    // a BrowserWindow whose inspector owns focus.
    const owner = window ?? BrowserWindow.getFocusedWindow();
    if (!(owner instanceof BrowserWindow) || owner.isDestroyed()) return;
    const host = owner.webContents;
    if (host.isDestroyed()) return;
    const devTools = host.isDevToolsFocused();
    const focused = focusedPageIn(host);
    const heldGuest =
      devTools || focused !== host ? undefined : heldGuestIn(host);
    if (
      savedTarget !== undefined &&
      (savedTarget.isDestroyed() ||
        (savedTarget !== host && savedTarget.hostWebContents !== host))
    )
      return;
    const target = savedTarget ?? heldGuest ?? focused;
    if (target.isDestroyed()) return;
    // Preserve Electron's reload-role behavior when a detached inspector owns
    // the window: reload its inspected page, not the DevTools UI itself.
    const page =
      webContents
        .getAllWebContents()
        .find((contents) => contents.devToolsWebContents === target) ?? target;
    if (page.isDestroyed() || windowReloadsRefused()) return;
    if (requestWindowReload !== undefined) {
      // A detached DevTools window can own focus while inspecting a separate
      // app renderer. Guests have no BrowserWindow whose root is that page.
      const pageOwner =
        page === host ? owner : BrowserWindow.fromWebContents(page);
      if (
        pageOwner !== null &&
        pageOwner.webContents === page &&
        requestWindowReload(pageOwner, ignoreCache) !== false
      )
        return;
    }
    if (reloadBrowserTab(page.id, ignoreCache)) return;
    if (ignoreCache) page.reloadIgnoringCache();
    else page.reload();
  } catch (error) {
    log.warn("[menu] reloadFocusedPage failed", error);
  }
}

/** The guest whose keyboard focus `host`'s app page holds, if any. */
export function heldGuestIn(host: WebContents): WebContents | undefined {
  return webContents
    .getAllWebContents()
    .find(
      (contents) =>
        contents.hostWebContents === host && isHeldGuestFocused(contents),
    );
}
