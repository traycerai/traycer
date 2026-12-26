import { use, useEffectEvent, useLayoutEffect } from "react";
import { useArtifactExpanded } from "@/components/artifacts/artifact-expanded-context";
import { isFindBox } from "@/components/epic-canvas/tile-find/is-find-box";
import { openDialogSurfaces } from "@/components/ui/dialog-surfaces";
import { focusCanvasPageBox, listenForKeys } from "@/lib/canvas-page";
import { CanvasCommentedSpotContext } from "./canvas-commented-spot-context";
import { isCanvasTextInput } from "./canvas-model";

/**
 * Layers that own Escape ahead of collapsed board full view: open menus,
 * popovers, selects, and dialogs. A tooltip (`tooltip-content`) is
 * deliberately absent: board full view takes Escape in the window capture
 * phase ahead of Radix's `DismissableLayer` so an open tooltip (such as the
 * Expand button's tooltip when focus returns to it after collapsing the modal)
 * never swallows the press meant to leave board full view. Comment drafts stay
 * mounted in hidden background panes with their Escape listener off, so drafts
 * are checked inside `element` below rather than across `document`.
 */
const FULLSCREEN_NESTED_ESCAPE_OWNER = [
  '[data-slot="dropdown-menu-content"]',
  '[data-slot="dropdown-menu-sub-content"]',
  '[data-slot="context-menu-content"]',
  '[data-slot="context-menu-sub-content"]',
  '[data-slot="popover-content"]',
  '[data-slot="select-content"]',
  '[data-slot="dialog-content"]',
]
  .map((slot) => `${slot}:not([data-state="closed"])`)
  .join(", ");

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
  const expanded = useArtifactExpanded();
  // A phone's comment box is outside the canvas, and owns Escape all the same.
  const commentInDock = use(CanvasCommentedSpotContext) !== null;
  // While the outer `ArtifactExpansion` modal is raised, its own window capture
  // listener owns Escape (and delegates to `useArtifactEscape`, which closes
  // board full view before lowering the modal). While collapsed, board full
  // view runs in the window capture phase itself so an open tooltip does not
  // cancel Escape before the bubble listener below sees it.
  const onCaptureEscape = useEffectEvent(
    (element: HTMLElement, event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        (event.code !== "Escape" && event.key !== "Escape") ||
        expanded ||
        isFindBox(event.target) ||
        commentInDock
      )
        return;
      const target = event.target;
      const insideSurface = target instanceof Node && element.contains(target);
      if (!insideSurface && target !== document.body) return;
      if (
        element.querySelector(
          'dialog[open], [data-slot="anchored-draft-popover"]',
        ) !== null ||
        // A dialog that holds the canvas is around it, not over it.
        [
          ...document.querySelectorAll(FULLSCREEN_NESTED_ESCAPE_OWNER),
          ...openDialogSurfaces(),
        ].some((layer) => !layer.contains(element))
      )
        return;
      event.preventDefault();
      onClose();
    },
  );
  // The callbacks change with the board shown, and the effect must not follow
  // them: re-running it would move focus back to the exit button on every
  // step, out from under a reader stepping with the header buttons.
  const onKey = useEffectEvent((element: HTMLElement, event: KeyboardEvent) => {
    // The bar lets by an Escape that cancels a text composition: its `key` is
    // "Process", and only its `code` says Escape.
    if (event.defaultPrevented || isFindBox(event.target)) return;
    if (event.code === "Escape") {
      // The draft owns Escape and its dirty-text confirmation.
      if (
        commentInDock ||
        element.querySelector("[data-slot=anchored-draft-popover]")
      )
        return;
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
    const onWindowCaptureKey = (event: KeyboardEvent): void => {
      onCaptureEscape(element, event);
    };
    window.addEventListener("keydown", onWindowCaptureKey, true);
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
      window.removeEventListener("keydown", onWindowCaptureKey, true);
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
