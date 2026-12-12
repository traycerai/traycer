import { useEffectEvent, useLayoutEffect } from "react";
import { focusCanvasPageBox, listenForKeys } from "@/lib/canvas-page";
import { isCanvasTextInput } from "./canvas-model";

/**
 * Fullscreen is scoped to the canvas tile: the existing canvas DOM is promoted
 * in place (moving an iframe into a dialog reloads it), the rest of the window
 * stays usable, Escape inside the tile leaves fullscreen, and the left and
 * right arrows step through the boards. A key pressed inside the board's
 * frame arrives here too, replayed on the frame element by the sandbox bridge.
 */
export function useCanvasFullscreenSurface(
  surface: HTMLDivElement | null,
  fullscreenBoard: string | null,
  onClose: () => void,
  onStep: (direction: -1 | 1) => void,
): void {
  const active = fullscreenBoard !== null;
  // The callbacks change with the board shown, and the effect must not follow
  // them: re-running it would move focus back to the exit button on every
  // step, out from under a reader stepping with the header buttons.
  const onKey = useEffectEvent((element: HTMLElement, event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (event.code === "Escape") {
      // The draft owns Escape and its dirty-text confirmation.
      if (element.querySelector("[data-slot=anchored-draft-popover]")) return;
      event.preventDefault();
      onClose();
      return;
    }
    let direction: -1 | 1 | null = null;
    if (event.code === "ArrowLeft") direction = -1;
    else if (event.code === "ArrowRight") direction = 1;
    if (
      direction === null ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      // A field, menu or dialog inside the surface keeps its own arrows. A
      // key on the body has nothing focused, so it is the surface's own.
      (event.target !== document.body &&
        isCanvasTextInput(event.target, element))
    )
      return;
    event.preventDefault();
    onStep(direction);
  });
  useLayoutEffect(() => {
    const element = surface;
    if (!active || element === null) return;
    const previous = document.activeElement;
    element.querySelector<HTMLButtonElement>("[data-canvas-exit]")?.focus();
    const stopListening = listenForKeys(element, (event) =>
      onKey(element, event),
    );
    // A key that lands on the body has nothing focused: the board's frame
    // that held the keyboard was replaced under it (its file rewritten while
    // shown), and no focus event says so. Full view hears it as its own, so
    // the arrows and Escape keep working without a click.
    const onUnfocusedKey = (event: KeyboardEvent): void => {
      if (event.target === document.body) onKey(element, event);
    };
    document.addEventListener("keydown", onUnfocusedKey);
    return () => {
      stopListening();
      document.removeEventListener("keydown", onUnfocusedKey);
      if (
        previous instanceof HTMLElement &&
        previous.isConnected &&
        (document.activeElement === document.body ||
          element.contains(document.activeElement))
      )
        previous.focus({ preventScroll: true });
    };
  }, [active, surface]);
  // Only the board shown can take the keyboard, so a frame that still holds
  // it once another board is shown is the board just hidden. That board is
  // back in edit, where its page forwards no arrows, and every key would go
  // to it unheard. The surface takes the keyboard instead, so the next arrow
  // steps again; a press into the new board hands the keyboard to it.
  // Drawn in a canvas page, the boards keep the keyboard in that page, which
  // focus here does not reach. There it can be on the board just hidden, on
  // a box of the canvas hidden with it, which drops it to that page's body,
  // or, on opening, on whatever was pressed to open. Its box takes it.
  useLayoutEffect(() => {
    if (surface === null || fullscreenBoard === null) return;
    const focused = document.activeElement;
    if (focused instanceof HTMLIFrameElement && surface.contains(focused))
      surface.focus({ preventScroll: true });
    focusCanvasPageBox(surface);
  }, [fullscreenBoard, surface]);
}
