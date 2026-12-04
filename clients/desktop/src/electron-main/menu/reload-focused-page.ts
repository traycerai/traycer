import {
  BrowserWindow,
  webContents,
  type BaseWindow,
  type WebContents,
} from "electron";
import { isHeldGuestFocused } from "../app/held-guest-focus";
import { log } from "../app/logger";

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

/** Reload the page owning keyboard focus in this window, including a guest. */
export function reloadFocusedPage(
  window: BaseWindow | undefined,
  ignoreCache: boolean,
  requestWindowReload:
    | ((owner: BrowserWindow, ignoreCache: boolean) => boolean | void)
    | undefined,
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
    const target = heldGuest ?? focused;
    if (target.isDestroyed()) return;
    // Preserve Electron's reload-role behavior when a detached inspector owns
    // the window: reload its inspected page, not the DevTools UI itself.
    const page =
      webContents
        .getAllWebContents()
        .find((contents) => contents.devToolsWebContents === target) ?? target;
    if (page.isDestroyed()) return;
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
