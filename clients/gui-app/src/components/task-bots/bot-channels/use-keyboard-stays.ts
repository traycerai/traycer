import { useEffect, useRef, type FocusEvent, type RefObject } from "react";

interface FocusedControl {
  readonly control: HTMLElement;
  /** The row or tile it is in. A service may have several rows. */
  readonly row: HTMLElement;
  readonly service: string;
}

/** A row or tile names its service in `data-service`; "Add" is `data-add`. */
function nextControl(
  section: HTMLElement,
  { row, service }: FocusedControl,
): HTMLButtonElement | null {
  if (row.isConnected)
    return row.querySelector<HTMLButtonElement>("button:enabled");
  if (section.querySelector(`[data-service="${service}"]`) !== null) {
    return section.querySelector<HTMLButtonElement>(
      `button[data-service="${service}"]:enabled, [data-service="${service}"] button:enabled`,
    );
  }
  return section.querySelector<HTMLButtonElement>("button[data-add]:enabled");
}

/**
 * Keeps the keyboard with a service when a press takes away the control that
 * had it, as a tile becomes a row or a row a tile. It waits while the service
 * has nothing to press, unless the person goes elsewhere.
 */
export function useKeyboardStays(section: RefObject<HTMLElement | null>): {
  readonly onFocusCapture: (event: FocusEvent<HTMLElement>) => void;
} {
  const last = useRef<FocusedControl | null>(null);
  useEffect(() => {
    const within = section.current;
    if (within === null) return undefined;
    // A row can swap its controls without the section drawing again.
    const observer = new MutationObserver(() => {
      if (last.current === null || last.current.control.isConnected) return;
      const focused = document.activeElement;
      // The window takes a focus that nothing in it has any more.
      if (focused !== null && !focused.contains(within)) {
        last.current = null;
        return;
      }
      nextControl(within, last.current)?.focus();
    });
    observer.observe(within, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled"],
    });
    return () => observer.disconnect();
  }, [section]);
  return {
    onFocusCapture: ({ target }) => {
      // A menu or a question of the row's own is drawn elsewhere.
      if (
        !(target instanceof HTMLElement) ||
        section.current?.contains(target) !== true
      )
        return;
      const row = target.closest<HTMLElement>("[data-service]");
      const service = row?.dataset.service;
      last.current =
        row === null || service === undefined
          ? null
          : { control: target, row, service };
    },
  };
}
