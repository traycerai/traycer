import type { WebContents } from "electron";

const readyWindows = new WeakSet<WebContents>();
const observedWindows = new WeakSet<WebContents>();

export function isWindowReloadGuardReady(contents: WebContents): boolean {
  return readyWindows.has(contents);
}

export function setWindowReloadGuardReady(
  contents: WebContents,
  ready: boolean,
): void {
  if (!ready) {
    readyWindows.delete(contents);
    return;
  }

  if (!observedWindows.has(contents)) {
    observedWindows.add(contents);
    const reset = (): void => {
      readyWindows.delete(contents);
    };
    contents.on("did-navigate", reset);
    contents.on(
      "did-fail-load",
      (_event, errorCode, _description, _url, isMainFrame) => {
        // A cancelled navigation leaves the same renderer and its listener alive.
        if (isMainFrame && errorCode !== -3) reset();
      },
    );
    contents.on("render-process-gone", reset);
  }
  readyWindows.add(contents);
}
