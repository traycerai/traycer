import {
  useLayoutEffect,
  useRef,
  type FocusEvent,
  type RefObject,
} from "react";

interface FocusedControl {
  readonly control: HTMLElement;
  readonly service: string;
}

/** A row or tile names its service in `data-service`; "Add" is `data-add`. */
function nextControl(
  section: HTMLElement,
  service: string,
): HTMLButtonElement | null {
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
  useLayoutEffect(() => {
    const within = section.current;
    if (within === null || last.current === null) return;
    const { control, service } = last.current;
    if (control.isConnected) return;
    const focused = document.activeElement;
    // The window takes a focus that nothing in it has any more.
    if (focused !== null && !focused.contains(within)) {
      last.current = null;
      return;
    }
    nextControl(within, service)?.focus();
  });
  return {
    onFocusCapture: ({ target }) => {
      const service =
        target instanceof HTMLElement &&
        section.current?.contains(target) === true
          ? target.closest<HTMLElement>("[data-service]")?.dataset.service
          : undefined;
      // A menu or a question of the row's own is drawn elsewhere.
      if (service !== undefined) last.current = { control: target, service };
      else if (section.current?.contains(target) === true) last.current = null;
    },
  };
}
