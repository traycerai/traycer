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

/**
 * The page the person is using in the window whose page is `host`: the guest
 * its app page holds focus for, the page holding focus, or, with an inspector
 * focused, the page it inspects.
 */
export function pageInUse(host: WebContents): WebContents {
  const devTools = host.isDevToolsFocused();
  const focused = focusedPageIn(host);
  const heldGuest =
    devTools || focused !== host ? undefined : heldGuestIn(host);
  const target = heldGuest ?? focused;
  return inspectedPage(target) ?? target;
}

/** A detached inspector's own page refers to the contents it inspects. */
export function inspectedPage(inspector: WebContents): WebContents | undefined {
  return webContents
    .getAllWebContents()
    .find((contents) => contents.devToolsWebContents === inspector);
}

/** Reload the page owning keyboard focus in this window, including a guest. */
export function reloadFocusedPage(
  window: BaseWindow | undefined,
  ignoreCache: boolean,
  requestWindowReload: RequestWindowReload | undefined,
): void {
  try {
    // Built-in detached DevTools has no BaseWindow; this lookup also recognizes
    // a BrowserWindow whose inspector owns focus.
    const owner = window ?? BrowserWindow.getFocusedWindow();
    if (!(owner instanceof BrowserWindow) || owner.isDestroyed()) return;
    const host = owner.webContents;
    if (host.isDestroyed()) return;
    reloadPage(owner, pageInUse(host), ignoreCache, requestWindowReload);
  } catch (error) {
    log.warn("[menu] reloadFocusedPage failed", error);
  }
}

type RequestWindowReload = (
  owner: BrowserWindow,
  ignoreCache: boolean,
) => boolean | void;

/**
 * Reload `page`: a tab's or an inspected page itself, a window's own page
 * through `requestWindowReload`. `owner` is the window the reload was asked
 * in, if any, whose own page `page` may be.
 */
export function reloadPage(
  owner: BrowserWindow | null,
  page: WebContents,
  ignoreCache: boolean,
  requestWindowReload: RequestWindowReload | undefined,
): void {
  if (page.isDestroyed()) return;
  if (requestWindowReload !== undefined) {
    // A detached DevTools window can own focus while inspecting a separate
    // app renderer. Guests have no BrowserWindow whose root is that page.
    const pageOwner =
      page === owner?.webContents ? owner : BrowserWindow.fromWebContents(page);
    if (
      pageOwner !== null &&
      pageOwner.webContents === page &&
      requestWindowReload(pageOwner, ignoreCache) !== false
    )
      return;
  }
  if (ignoreCache) page.reloadIgnoringCache();
  else page.reload();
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
