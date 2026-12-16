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
    const restore = (): void => {
      if (held === null) return;
      const active = document.activeElement;
      const left = active !== null && active !== document.body;
      if (left && active !== held.control) return;
      if (takesFocus(held.control)) {
        // The person put focus nowhere; a later change is not theirs to undo.
        if (!left) held = null;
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
      const row = control.closest("li");
      held = {
        control,
        panel: control.closest("[data-row-panel]"),
        row: row !== null && root.contains(row) ? row : null,
      };
      // The header holds "Add secret" outside the page.
      if (control === add && add.parentElement !== null) {
        observer.observe(add.parentElement, { childList: true });
      }
    };
    const onFocusIn = (event: FocusEvent): void => {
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
      attributeFilter: ["disabled"],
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
