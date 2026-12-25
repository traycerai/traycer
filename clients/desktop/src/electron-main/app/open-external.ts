import { spawn } from "node:child_process";
import { shell } from "electron";

/**
 * Hands a URL to the system's default handler.
 *
 * On Linux the handler starts without `CHROME_DESKTOP`. Electron sets it to
 * this app's desktop name, and a Chromium-family browser started with it takes
 * itself for this app: it answers yes when asked whether it handles this app's
 * scheme, so it keeps a return link instead of handing it back. Only the child
 * loses the variable; this process keeps it for `app.isDefaultProtocolClient`.
 *
 * Like `shell.openExternal`, it settles once the handler has started, not when
 * the browser or mail client closes.
 */
export function openWithSystemHandler(url: string): Promise<void> {
  if (process.platform !== "linux") return shell.openExternal(url);
  const env = { ...process.env };
  delete env.CHROME_DESKTOP;
  return new Promise((resolve, reject) => {
    const child = spawn("xdg-open", [url], {
      env,
      detached: true,
      stdio: "ignore",
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
