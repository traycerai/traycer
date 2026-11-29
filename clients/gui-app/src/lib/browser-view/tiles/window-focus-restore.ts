/**
 * Tells a focus the browser restores apart from one a person makes.
 *
 * When a window loses focus (another app, a locked phone, another desktop
 * window) its focused element keeps that role, and when the window comes back
 * the browser fires `focus` on that element again. Nobody touched the tile:
 * the tab was already open and has only been watched since. So a browser tile
 * neither takes the page's width nor claims input on that event.
 *
 * The restore is not consumed by the first reader: the tile's focus capture
 * and the IME input's own focus handler both see the same event. It ends at
 * the next pointer press or key, which is the person interacting again.
 */
let focusedAtWindowBlur: EventTarget | null = null;

if (typeof window !== "undefined") {
  window.addEventListener("blur", (event) => {
    // A blur bubbling from an element is not the window losing focus.
    if (event.target !== event.currentTarget) return;
    focusedAtWindowBlur = document.activeElement;
  });
  const endRestoreWindow = (): void => {
    focusedAtWindowBlur = null;
  };
  window.addEventListener("pointerdown", endRestoreWindow, true);
  window.addEventListener("keydown", endRestoreWindow, true);
}

/**
 * Whether this focus event is the window handing focus back to the element
 * that held it when the window blurred, with no press or key since.
 */
export function isWindowFocusRestore(target: EventTarget | null): boolean {
  return target !== null && target === focusedAtWindowBlur;
}
