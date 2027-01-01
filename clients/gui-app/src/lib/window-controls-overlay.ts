/**
 * W3C Window Controls Overlay → `.wco` class on `<html>`.
 *
 * Subscribe at module load so the cascade updates before any render
 * reads `env(titlebar-area-*)`.
 *
 * Why a class toggle is required: CSS `env(name, fallback)` resolves
 * to `fallback` when the var is **unset** (browser shell) BUT also
 * when the OS hides the controls (mac fullscreen autohide → WCO
 * reports `visible: false` and clears the env vars). Without this
 * bridge, a frameless-desktop renderer keeps drawing the leading
 * inset in fullscreen because the fallback fires. The `.wco` class
 * lets components scope inset styles to `visible === true` cases.
 *
 * For the inset while controls are visible, use `WINDOW_LEADING_INSET_CLASS`
 * from `components/layout/header/title-bar-drag.ts`.
 */

const WCO_CLASS_NAME = "wco";

interface WindowControlsOverlayLike {
  readonly visible: boolean;
  addEventListener(type: "geometrychange", listener: EventListener): void;
}

interface NavigatorWithWindowControlsOverlay extends Navigator {
  readonly windowControlsOverlay?: WindowControlsOverlayLike;
}

function getWindowControlsOverlay(): WindowControlsOverlayLike | null {
  if (typeof navigator === "undefined") return null;
  return (
    (navigator as NavigatorWithWindowControlsOverlay).windowControlsOverlay ??
    null
  );
}

let installed = false;

function install(): void {
  if (installed) return;
  installed = true;
  if (typeof document === "undefined") return;
  const overlay = getWindowControlsOverlay();
  const update = (): void => {
    document.documentElement.classList.toggle(
      WCO_CLASS_NAME,
      overlay !== null && overlay.visible,
    );
  };
  update();
  if (overlay === null) return;
  overlay.addEventListener("geometrychange", update);
}

install();
