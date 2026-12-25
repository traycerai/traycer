import { useEffect, type RefObject } from "react";

const FOCUSABLE =
  "button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex='-1'])";

function takesFocus(element: Element | null): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    element.isConnected &&
    !element.matches(":disabled")
  );
}

/** A panel's own focus control, else its first control that takes focus. */
function panelFocus(panel: Element): HTMLElement | null {
  const marked = panel.querySelector("[data-row-panel-focus]");
  if (takesFocus(marked)) return marked;
  const first = panel.querySelector(FOCUSABLE);
  return takesFocus(first) ? first : null;
}

/**
 * A form or panel where focus waits while a control inside is disabled for
 * its write, marked only then. It stays focusable by script while mounted:
 * a focused element that stops being focusable drops focus to the document.
 */
export function pendingFocusProps(pending: boolean): {
  readonly tabIndex: number;
  readonly "data-pending-focus": "" | undefined;
} {
  return { tabIndex: -1, "data-pending-focus": pending ? "" : undefined };
}

/**
 * Where a control waits out its own pending write: the form it sits in, else
 * its row's marked place (a removed key's opener).
 */
function pendingSpot(held: HeldFocus): HTMLElement | null {
  const spot =
    held.control.closest("[data-pending-focus]") ??
    held.row?.querySelector("[data-pending-focus]") ??
    null;
  return takesFocus(spot) ? spot : null;
}

/** Focus parked while `from` is disabled for its write. */
interface ParkedFocus {
  readonly from: Element & HTMLOrSVGElement;
  readonly at: HTMLElement;
}

/** The control last focused in the page, with the panel and row it sits in. */
interface HeldFocus {
  readonly control: Element;
  readonly panel: Element | null;
  readonly row: Element | null;
}

/** The open panel's focus, else the row's "⋯", else Add secret, else the page. */
function focusTarget(
  held: HeldFocus,
  add: HTMLElement | null,
  region: HTMLElement,
): HTMLElement {
  const menu = held.row?.isConnected
    ? held.row.querySelector("[data-row-menu]")
    : null;
  return (
    (held.panel?.isConnected ? panelFocus(held.panel) : null) ??
    (takesFocus(menu) ? menu : null) ??
    (takesFocus(add) ? add : null) ??
    region
  );
}

/**
 * Focus has one rule on the Secrets page. When the control holding it goes
 * away or stops taking it (a form closes, a row leaves, the list's error
 * gives way to its rows, a button is replaced or disabled), it moves to the
 * panel it was in while that panel is still open, else to its row's "⋯"
 * while the row is still there, else to "Add secret", else to the page
 * itself. It watches the page and the header's "Add secret", from whatever
 * among them already has focus when it starts. Only focus the page lost is
 * moved: focus the person put elsewhere, another tile included, or dropped
 * on nothing while the control still took it, stays there.
 *
 * A control disabled for its own pending write parks the focus on its form,
 * or its row's marked place, and gets it back once enabled again, unless the
 * person has moved it since.
 * `region` takes focus last, so it has `tabIndex={-1}` while this runs.
 */
export function useSecretsFocusKeeper(
  region: RefObject<HTMLElement | null>,
  addSecret: RefObject<HTMLElement | null>,
  enabled: boolean,
): void {
  useEffect(() => {
    const root = region.current;
    if (!enabled || root === null) return;
    let held: HeldFocus | null = null;
    let parked: ParkedFocus | null = null;
    const heldAt = (control: Element): HeldFocus => {
      const row = control.closest("li");
      return {
        control,
        panel: control.closest("[data-row-panel]"),
        row: row !== null && root.contains(row) ? row : null,
      };
    };
    // Focus still parked goes back to its control once the control is
    // enabled. A write that ends without it (the control gone, or kept
    // disabled with only Close or Cancel left) moves focus off a form or
    // panel only script can focus, to that panel's own focus; a parked opener
    // is a control and keeps it.
    const unpark = (): boolean => {
      if (parked === null) return false;
      const { from, at } = parked;
      if (!at.isConnected || document.activeElement !== at) {
        parked = null;
        return false;
      }
      if (takesFocus(from)) {
        parked = null;
        from.focus({ preventScroll: true });
        return true;
      }
      if (from.isConnected && at.hasAttribute("data-pending-focus")) {
        return true;
      }
      parked = null;
      if (at.tabIndex < 0) {
        focusTarget(heldAt(at), addSecret.current, root).focus({
          preventScroll: true,
        });
      }
      return true;
    };
    const restore = (): void => {
      if (unpark() || held === null) return;
      const active = document.activeElement;
      const left = active !== null && active !== document.body;
      if (left && active !== held.control) return;
      if (takesFocus(held.control)) {
        // The person put focus nowhere; a later change is not theirs to undo.
        if (!left) held = null;
        return;
      }
      const spot = held.control.isConnected ? pendingSpot(held) : null;
      if (spot !== null && held.control instanceof HTMLElement) {
        parked = { from: held.control, at: spot };
        spot.focus({ preventScroll: true });
        return;
      }
      focusTarget(held, addSecret.current, root).focus({
        preventScroll: true,
      });
    };
    const observer = new MutationObserver(restore);
    const hold = (control: Element | null): void => {
      const add = addSecret.current;
      if (control === null || (control !== add && !root.contains(control))) {
        held = null;
        return;
      }
      held = heldAt(control);
      // The header holds "Add secret" outside the page.
      if (control === add && add.parentElement !== null) {
        observer.observe(add.parentElement, { childList: true });
      }
    };
    const onFocusIn = (event: FocusEvent): void => {
      if (parked !== null && event.target !== parked.at) parked = null;
      hold(event.target instanceof Element ? event.target : null);
    };
    // A control removed or disabled while focused may also report focus
    // leaving it; once that settles, only a control that still takes focus
    // was left by the person.
    const onFocusOut = (event: FocusEvent): void => {
      const left = held;
      if (
        left === null ||
        event.target !== left.control ||
        event.relatedTarget !== null
      ) {
        return;
      }
      queueMicrotask(() => {
        const active = document.activeElement;
        const nowhere = active === null || active === document.body;
        if (held === left && nowhere && takesFocus(left.control)) held = null;
      });
    };
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled", "data-pending-focus"],
    });
    hold(document.activeElement);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      observer.disconnect();
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, [region, addSecret, enabled]);
}
