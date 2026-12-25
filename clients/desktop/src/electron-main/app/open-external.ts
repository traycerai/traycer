import { shell } from "electron";

/**
 * Hands a URL to the system's default handler through `shell.openExternal`.
 *
 * On Linux the handler starts without `CHROME_DESKTOP`. Electron sets it to
 * this app's desktop name, and a Chromium-family browser started with it takes
 * itself for this app: it answers yes when asked whether it handles this app's
 * scheme, so it keeps a return link instead of handing it back.
 *
 * Electron's Linux `openExternal` starts `xdg-open` before it returns, so the
 * variable is missing only for that launch. While it waits for the desktop's
 * activation token it can run a nested call, which finds the variable already
 * gone and leaves restoring it to the outer call.
 */
export function openWithSystemHandler(url: string): Promise<void> {
  if (process.platform !== "linux") return shell.openExternal(url);
  const desktopName = process.env.CHROME_DESKTOP;
  delete process.env.CHROME_DESKTOP;
  try {
    return shell.openExternal(url);
  } finally {
    if (desktopName !== undefined) process.env.CHROME_DESKTOP = desktopName;
  }
}
