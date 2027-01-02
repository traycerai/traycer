import { BrowserKeyUnavailableError } from "@traycer-clients/shared/auth/web-session/browser-key";
import { readTaskAddress } from "@traycer-clients/shared/task-address";
import { connectEarly } from "./early-start";
import { signInInsteadOfApp } from "./signed-out-start";

// Imports nothing of the app, nor the crash library: it is all that a signed-out
// person downloads, and it can still say something when the app's own files do
// not arrive.
// Where the browser blocks this site's data, the app's saved stores cannot even
// be made as their files load, so none of it is loaded.
const blocked = siteDataBlocked();
if (blocked !== null) {
  showBlockedSiteData(blocked);
} else {
  const signIn = signInInsteadOfApp(__TRAYCER_WEB_CONFIG__.webAppOrigin);
  if (signIn === null) {
    // zod asks whether it may use `eval` as it builds a schema, which the page
    // rules refuse and report. Its jitless mode does not ask. Written where zod
    // reads it, ahead of the app's files, to keep zod out of this one.
    Reflect.set(globalThis, "__zod_globalConfig", { jitless: true });
    connectEarly(__TRAYCER_WEB_CONFIG__);
    import("./app")
      .then(({ startApp }) => startApp())
      .catch((error: unknown) => {
        showLoadFailure();
        // Prints it, and reaches the crash reports when they have started.
        reportError(error);
      });
    if (readTaskAddress(location.pathname) !== null) fetchTaskPageFiles();
  } else {
    location.replace(signIn);
  }
}

/**
 * Fetches and compiles them, and runs none: that waits for the app's settings.
 * A development page lists no files.
 */
function fetchTaskPageFiles(): void {
  const list = document.getElementById("task-page-files")?.textContent ?? "";
  for (const name of list.split(" ").filter(Boolean)) {
    const link = document.createElement("link");
    link.rel = "modulepreload";
    link.href = `/app-assets/${name}`;
    document.head.append(link);
  }
}

/** Why the browser lets this site keep nothing, or `null`. */
function siteDataBlocked(): BrowserKeyUnavailableError | null {
  try {
    void localStorage.length;
    return null;
  } catch (error) {
    return new BrowserKeyUnavailableError(error);
  }
}

/** Nothing to press: only the person can allow site data, in the browser. */
function showBlockedSiteData(error: BrowserKeyUnavailableError): void {
  const message = document.createElement("p");
  message.textContent = error.message;
  document.getElementById("loading-wait")?.replaceChildren(message);
}

/** In place of the moving line on the page's loading screen (`index.html`). */
function showLoadFailure(): void {
  const message = document.createElement("p");
  message.textContent =
    "Traycer could not load. Check your connection and reload.";
  const reload = document.createElement("button");
  reload.type = "button";
  reload.textContent = "Reload";
  reload.addEventListener("click", () => {
    location.reload();
  });
  document.getElementById("loading-wait")?.replaceChildren(message, reload);
}
