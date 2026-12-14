import type {
  BrowserViewBridge,
  BrowserViewGuestFrameRequest,
} from "@traycer-clients/shared/platform/browser-view";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";

export type GuestFrameStatus = "waiting" | "painted" | "ready" | "failed";

export interface GuestFrameOpening {
  readonly request: BrowserViewGuestFrameRequest | null;
  readonly signal: AbortSignal;
  readonly permitted: () => boolean;
  readonly report: (status: GuestFrameStatus) => void;
}

// Chromium reports presentationTime for text and background images, but not
// for the embedded frame itself. A transparent background on the WEBVIEW
// dates its containing window's composite after the isolated guest fence.
// It reads no pixels and never enters the guest document.
const BACKGROUND = encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="transparent"/></svg>',
);

function presented(
  entry: PerformanceEntry,
  webview: HTMLElement,
  id: string,
): boolean {
  return (
    "element" in entry &&
    entry.element === webview &&
    "identifier" in entry &&
    entry.identifier === id &&
    "presentationTime" in entry &&
    typeof entry.presentationTime === "number" &&
    entry.presentationTime > 0 &&
    "intersectionRect" in entry &&
    entry.intersectionRect instanceof DOMRectReadOnly &&
    entry.intersectionRect.width > 0 &&
    entry.intersectionRect.height > 0
  );
}

// A webview can receive pointerup even if pointerdown went to the app
// while the guest was inert. Keep the app's current presses on its side of
// the boundary, including presses held across a change of task or attempt.
const pressed = new Set<number | string>();
const releases = new Set<() => void>();

export function trackGuestPresses(): () => void {
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  function release(id: string | number) {
    if (pressed.delete(id) && !pressed.size) {
      for (const resume of releases) resume();
    }
  }
  window.addEventListener(
    "pointerdown",
    (event) => pressed.add(event.pointerId),
    options,
  );
  window.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType === "mouse" && event.buttons === 0)
        release(event.pointerId);
    },
    options,
  );
  window.addEventListener(
    "pointerup",
    (event) => release(event.pointerId),
    options,
  );
  window.addEventListener(
    "pointercancel",
    (event) => release(event.pointerId),
    options,
  );
  window.addEventListener(
    "keydown",
    (event) => pressed.add(event.code),
    options,
  );
  window.addEventListener("keyup", (event) => release(event.code), options);
  return () => {
    listeners.abort();
    pressed.clear();
    releases.clear();
  };
}

/** A parked guest can keep a document for a long time. Neither its first
 * paint nor a compositor event for its old placement can unlock this one. */
export function watchGuestFrame(
  webview: HTMLElement,
  bridge: BrowserViewBridge,
  opening: GuestFrameOpening,
  change: (status: GuestFrameStatus) => void,
): () => void {
  let generation = 0;
  let observer: PerformanceObserver | null = null;
  let deadline: number | undefined;
  let navigating = false;
  let visible = false;
  const listeners = new AbortController();

  function ready() {
    releases.delete(ready);
    if (current(generation)) change("ready");
  }

  function reset() {
    releases.delete(ready);
    ++generation;
    observer?.disconnect();
    observer = null;
    window.clearTimeout(deadline);
    webview.removeAttribute("elementtiming");
    webview.style.removeProperty("background-image");
  }

  function hide(status: "waiting" | "failed") {
    reset();
    webview.style.filter = "opacity(0)";
    change(status);
  }

  function current(token: number) {
    return (
      token === generation &&
      !listeners.signal.aborted &&
      !opening.signal.aborted &&
      opening.permitted() &&
      visible &&
      isDocumentVisible() &&
      webview.isConnected
    );
  }

  function reveal(token: number) {
    const id = crypto.randomUUID();
    observer = new PerformanceObserver((list) => {
      if (
        !current(token) ||
        !list.getEntries().some((entry) => presented(entry, webview, id))
      )
        return;
      reset();
      webview.style.removeProperty("filter");
      if (!pressed.size) return ready();
      releases.add(ready);
      change("painted");
    });
    observer.observe({ type: "element" });
    webview.setAttribute("elementtiming", id);
    webview.style.backgroundImage = `url("data:image/svg+xml,${BACKGROUND}#${id}")`;
  }

  function start() {
    hide("waiting");
    const token = generation;
    if (!opening.request || navigating || !current(token)) return;
    // A deadline can only fail this attempt, never acknowledge it.
    deadline = window.setTimeout(() => hide("failed"), 15_000);
    if (typeof bridge.waitForGuestFrame !== "function") return hide("failed");
    void bridge
      .waitForGuestFrame(opening.request)
      .then((drawn) => {
        if (!current(token)) return;
        if (!drawn) return hide("failed");
        reveal(token);
      })
      .catch(() => {
        if (current(token)) hide("failed");
      });
  }

  const options = { signal: listeners.signal };
  webview.addEventListener(
    "did-start-navigation",
    (event) => {
      if (!("isMainFrame" in event) || !event.isMainFrame) return;
      navigating = true;
      hide("waiting");
    },
    options,
  );
  function committed() {
    if (!navigating) return;
    navigating = false;
    start();
  }
  webview.addEventListener("did-navigate", committed, options);
  webview.addEventListener("did-navigate-in-page", committed, options);
  webview.addEventListener("did-stop-loading", committed, options);
  opening.signal.addEventListener("abort", () => hide("waiting"), options);
  const stopVisibility = subscribeDocumentVisibility(start);
  const intersection = new IntersectionObserver(([entry]) => {
    visible =
      entry.isIntersecting &&
      entry.intersectionRect.width > 0 &&
      entry.intersectionRect.height > 0;
    start();
  });
  hide("waiting");
  intersection.observe(webview);
  return () => {
    listeners.abort();
    intersection.disconnect();
    stopVisibility();
    reset();
    webview.style.removeProperty("filter");
  };
}
