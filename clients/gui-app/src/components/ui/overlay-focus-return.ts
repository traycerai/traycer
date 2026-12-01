import { useCallback, useRef, type RefCallback } from "react";
import { resolveHostedTileOwnership } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";
import { cssEscape } from "@/lib/dom/css-escape";
import { hasPrimaryFocusIntent } from "@/lib/focus/primary-focus-coordinator";

type Focusable = HTMLElement | SVGElement;

/**
 * Gives keyboard focus back to where it was when a modal overlay opened, when
 * closing the overlay would otherwise leave it on the body.
 *
 * A modal Radix Dialog (and every surface built on one: sheet, drawer,
 * command palette) cancels its focus scope's own restore on close and
 * focuses the dialog's trigger instead. An overlay opened without a trigger
 * (from a shortcut, a menu item or app code) therefore leaves focus on the
 * body, and the next key reaches neither the field the person was typing in
 * nor the page of a browser tile they were using.
 *
 * `ref` records, as the content mounts and before Radix moves focus into it,
 * the focused element and then the tile and pane that hold it, nearest first.
 * The close handler runs `onCloseAutoFocus` first: a handler that prevents
 * the default has placed focus itself, or kept it out on purpose, and is left
 * alone. Otherwise Radix focuses the trigger once the handler returns, and
 * only when that leaves focus on the body, with no primary-focus request
 * waiting to place it, does the first recorded place that can still take it
 * get it: the element, or the tile or pane it was in when the element has
 * gone or is hidden.
 */
export function useOverlayFocusReturn<T extends Element>(
  contentRef: RefCallback<T>,
  onCloseAutoFocus: ((event: Event) => void) | undefined,
): {
  readonly ref: RefCallback<T>;
  readonly onCloseAutoFocus: (event: Event) => void;
} {
  const returnTargetsRef = useRef<readonly Focusable[]>([]);
  const ref = useCallback(
    (node: T | null) => {
      if (node !== null) {
        const active = document.activeElement;
        // A re-attached ref of an open overlay finds focus inside it.
        if (!node.contains(active)) {
          returnTargetsRef.current = focusReturnTargets(active);
        }
      }
      return contentRef(node);
    },
    [contentRef],
  );
  const handleCloseAutoFocus = useCallback(
    (event: Event) => {
      const targets = returnTargetsRef.current;
      returnTargetsRef.current = [];
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented || targets.length === 0) return;
      queueMicrotask(() => {
        // A pending primary-focus request has somewhere to put focus, and a
        // focus moved here first would cancel it.
        if (!focusIsNowhere() || hasPrimaryFocusIntent(() => true)) return;
        for (const target of targets) {
          if (!canTakeFocus(target)) continue;
          target.focus({ preventScroll: true });
          if (document.activeElement === target) return;
        }
      });
    },
    [onCloseAutoFocus],
  );
  return { ref, onCloseAutoFocus: handleCloseAutoFocus };
}

/**
 * The focused element, then the containers that take focus themselves around
 * it: a tile's layer and its pane. A browser tile's page is a `<webview>` in
 * the window-level guest host, outside its pane's DOM, so its tile is found
 * by the hosted-tile identity its wrapper carries.
 */
function focusReturnTargets(active: Element | null): readonly Focusable[] {
  if (!isFocusable(active) || active === document.body) return [];
  const targets: Focusable[] = [active];
  const hosted = resolveHostedTileOwnership(active);
  const start =
    hosted === null
      ? active.parentElement
      : (document.querySelector(
          `[data-tab-instance-id="${cssEscape(hosted.instanceId)}"]`,
        ) ??
        document.querySelector(
          `[data-group-id="${cssEscape(hosted.paneId)}"][tabindex]`,
        ));
  for (
    let element: Element | null = start;
    element !== null && element !== document.body;
    element = element.parentElement
  ) {
    if (isFocusable(element) && element.hasAttribute("tabindex")) {
      targets.push(element);
    }
  }
  return targets;
}

function focusIsNowhere(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body;
}

/** Still in the document and not hidden from the person: a parked tile's page is neither seen nor typed into. */
function canTakeFocus(target: Focusable): boolean {
  return (
    target.isConnected &&
    target.closest('[aria-hidden="true"], [inert], [hidden]') === null
  );
}

function isFocusable(element: Element | null): element is Focusable {
  return element instanceof HTMLElement || element instanceof SVGElement;
}
