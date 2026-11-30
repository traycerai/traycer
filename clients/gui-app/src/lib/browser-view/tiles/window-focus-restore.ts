/**
 * Tells a focus the browser restores apart from one a person makes.
 *
 * When a window loses focus (another app, a locked phone, another desktop
 * window) its focused element keeps that role, and when the window comes back
 * the browser fires `focus` on that element again. Nobody touched the tile:
 * the tab was already open and has only been watched since. So a browser tile
 * neither takes the page's width nor claims input on that event, nor when its
 * stream reopens onto that same retained focus.
 *
 * The record is not consumed by the first reader: the tile's focus capture
 * and the IME input's own focus handler both see the same event. It ends at
 * the next pointer press or key, which is the person interacting again, and
 * at the next focus change: focus landing on another element, or the recorded
 * element losing it. The browser blurs the focused element before the window
 * itself, so that blur comes before the record and does not end it.
 *
 * A hidden document is the same hand-off. Android's WebView fires no window
 * blur or focus at all when the app is switched away or the phone locks, only
 * `visibilitychange`, so the record is also taken when the document hides.
 */
let focusedAtWindowBlur: EventTarget | null = null;

if (typeof window !== "undefined") {
  window.addEventListener("blur", (event) => {
    // A blur bubbling from an element is not the window losing focus.
    if (event.target !== event.currentTarget) return;
    focusedAtWindowBlur = document.activeElement;
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      focusedAtWindowBlur = document.activeElement;
    }
  });
  const endRestoreWindow = (): void => {
    focusedAtWindowBlur = null;
  };
  window.addEventListener("pointerdown", endRestoreWindow, true);
  window.addEventListener("keydown", endRestoreWindow, true);
  window.addEventListener("focusout", endRestoreWindow, true);
  window.addEventListener(
    "focusin",
    (event) => {
      if (event.target !== focusedAtWindowBlur) focusedAtWindowBlur = null;
    },
    true,
  );
}

/**
 * Whether focus on this element is still the one the window handed back: it
 * held focus when the window blurred, and nobody has pressed, typed or moved
 * focus since.
 */
export function isWindowFocusRestore(target: EventTarget | null): boolean {
  return target !== null && target === focusedAtWindowBlur;
}
