import { useEffect, type RefObject } from "react";
import { cssEscape } from "@/lib/dom/css-escape";

const OVERLAY = "[role=dialog], [role=alertdialog], [role=menu]";
const CONTROL = "button:not(:disabled), input:not(:disabled)";
const OPEN_TAB = "[role=tab][aria-selected=true]";
/** Where there is no switch: the first control of the list that is left. */
const FIRST_IN_LIST = `[data-slot=tabs-content]:not([hidden]) :is(${CONTROL})`;

/** The control last used in the list, and the rows around it, nearest first. */
interface HeldFocus {
  readonly element: HTMLElement;
  readonly connectors: readonly string[];
}

/** In the part of the list that is not open. */
function outOfSight(element: Element): boolean {
  return element.closest("[hidden]") !== null;
}

/**
 * Focus is on nothing, on something the person can no longer see, or on the
 * list itself, where a closing dialog puts it once its button is gone.
 */
function focusLost(root: HTMLElement, active: Element | null): boolean {
  if (active === null || active === document.body || active === root)
    return true;
  return root.contains(active) && outOfSight(active);
}

/** Where focus goes on in the nearest of these connectors still in sight. */
function nextInSight(
  root: HTMLElement,
  connectors: readonly string[],
): HTMLElement | null {
  for (const connector of connectors) {
    const row = [
      ...root.querySelectorAll<HTMLElement>(
        `[data-connector="${cssEscape(connector)}"]`,
      ),
    ].find((item) => !outOfSight(item));
    if (row !== undefined)
      return row.querySelector<HTMLElement>(CONTROL) ?? row;
  }
  return null;
}

function heldFocus(element: HTMLElement): HeldFocus | null {
  const connectors: string[] = [];
  let row = element.closest<HTMLElement>("[data-connector]");
  while (row !== null) {
    connectors.push(row.dataset.connector ?? "");
    row = row.parentElement?.closest<HTMLElement>("[data-connector]") ?? null;
  }
  return connectors.length === 0 ? null : { element, connectors };
}

/**
 * Keeps focus with the connector it was on while the connector moves between
 * its tile and its row and its buttons change. A control that is only disabled
 * gets its focus back once it can take it. Where the connector is gone from
 * sight once the list's reads have settled, focus goes to the open part's tab,
 * or with no switch to the first control left in the list, and returns to the
 * connector if it comes into sight. The person ends this by pressing or
 * focusing anything else.
 */
export function useConnectorFocus(
  section: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const root = section.current;
    if (root === null) return;
    let held: HeldFocus | null = null;
    /** Where focus waits, in case its connector comes back into sight. */
    let resting: Element | null = null;
    const recover = (): void => {
      if (held === null) return;
      const active = document.activeElement;
      // A row holds focus itself only while it has no control that could.
      const { element, connectors } = held;
      const parked =
        active === element &&
        (element === resting || element.matches("li")) &&
        !outOfSight(element);
      if (!parked && !focusLost(root, active)) return;
      if (!parked && element.isConnected && !outOfSight(element)) {
        if (!element.matches(":disabled")) element.focus();
        return;
      }
      const next = nextInSight(root, connectors);
      if (next !== null) {
        if (next !== active) next.focus();
        return;
      }
      if (!root.hasAttribute("data-settled")) return;
      const rest =
        root.querySelector<HTMLElement>(OPEN_TAB) ??
        root.querySelector<HTMLElement>(FIRST_IN_LIST) ??
        root;
      rest.focus();
      // A row can be read after the list looks settled.
      resting = rest;
      held = { element: rest, connectors };
    };
    const follow = (event: Event): void => {
      const { target } = event;
      if (!(target instanceof Element) || target.closest(OVERLAY) !== null)
        return;
      // No change to the list follows a dialog closing, so look now, once
      // the dialog is done placing focus.
      if (target === root && event.type === "focusin") {
        queueMicrotask(recover);
        return;
      }
      const control = target.closest<HTMLElement>(
        "button, input, [data-connector]",
      );
      held =
        control !== null && root.contains(control) ? heldFocus(control) : null;
    };
    const changes = new MutationObserver(recover);
    changes.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled", "hidden", "data-settled"],
    });
    document.addEventListener("focusin", follow);
    // WebKit doesn't focus a button that is pressed.
    document.addEventListener("pointerdown", follow);
    return () => {
      changes.disconnect();
      document.removeEventListener("focusin", follow);
      document.removeEventListener("pointerdown", follow);
    };
  }, [section]);
}
