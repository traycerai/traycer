import { useEffect, type RefObject } from "react";
import { cssEscape } from "@/lib/dom/css-escape";

const OVERLAY = "[role=dialog], [role=alertdialog], [role=menu]";
const CONTROL = "button:not(:disabled), input:not(:disabled)";
const OPEN_TAB = "[role=tab][aria-selected=true]";
/** In a row whose first control comes once its bots are read. */
const AWAITS_BOTS = "[data-awaits-bots]";
/** Where there is no switch: the heading of the part that is left. */
const HEADING = "[data-slot=tabs-content]:not([hidden]) h2";
/** Where it has none either: the first control of the list. */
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

/** A dialog holds the page, so focus is its to place. */
function underDialog(root: HTMLElement): boolean {
  return [
    ...document.querySelectorAll("[role=dialog], [role=alertdialog]"),
  ].some((dialog) => !dialog.contains(root));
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

/** When a GitHub account disappears, return to its service menu even
 * when Add a bot now precedes that menu. */
function rowControl(row: HTMLElement): HTMLElement {
  const first = row.querySelector<HTMLElement>(CONTROL);
  if (
    row.dataset.connector === "github" &&
    first?.hasAttribute("data-connector-add")
  )
    return (
      first.parentElement?.querySelector<HTMLElement>(
        "[data-connector-menu]",
      ) ?? first
    );
  return first ?? row;
}

/** Where focus goes on in the nearest of these connectors still in sight. */
function nextInSight(
  root: ParentNode,
  connectors: readonly string[],
): HTMLElement | null {
  for (const connector of connectors) {
    const row = [
      ...root.querySelectorAll<HTMLElement>(
        `[data-connector="${cssEscape(connector)}"]`,
      ),
    ].find((item) => !outOfSight(item));
    if (row !== undefined)
      return row.querySelector(AWAITS_BOTS) !== null ? row : rowControl(row);
  }
  return null;
}

/** Where focus waits once its connector is gone from sight. */
function restingPlace(root: HTMLElement): HTMLElement {
  return (
    root.querySelector<HTMLElement>(OPEN_TAB) ??
    root.querySelector<HTMLElement>(HEADING) ??
    root.querySelector<HTMLElement>(FIRST_IN_LIST) ??
    root
  );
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
 * For a window over the list, once it has given focus back to `opener`: when
 * the list was drawn anew meanwhile, moves focus on to the same connector.
 */
export function returnToConnector(opener: HTMLElement): () => void {
  const row = opener.closest("[data-connector]");
  const connectors = heldFocus(opener)?.connectors ?? [];
  return () => {
    if (row?.isConnected !== true)
      nextInSight(document, connectors)?.focus({ preventScroll: true });
  };
}

/** Listens to what tells a press of the person's from their moving on. */
function listenForPresses(mark: (pressed: boolean) => void): () => void {
  const press = (): void => mark(true);
  const moveOn = (): void => mark(false);
  // Escape presses a dialog's Cancel. Any other key may scroll the page.
  const key = (event: KeyboardEvent): void => mark(event.key === "Escape");
  const options = { capture: true, passive: true };
  document.addEventListener("click", press, options);
  document.addEventListener("keydown", key, options);
  document.addEventListener("pointerdown", moveOn, options);
  document.addEventListener("wheel", moveOn, options);
  document.addEventListener("touchmove", moveOn, options);
  return () => {
    document.removeEventListener("click", press, options);
    document.removeEventListener("keydown", key, options);
    document.removeEventListener("pointerdown", moveOn, options);
    document.removeEventListener("wheel", moveOn, options);
    document.removeEventListener("touchmove", moveOn, options);
  };
}

/** Puts focus on the "⋯" of `control`'s connector, before `control` is gone. */
export function focusConnectorMenu(control: Element): void {
  control
    .closest("[data-connector]")
    ?.querySelector<HTMLElement>("[data-connector-menu]")
    ?.focus();
}

/**
 * Keeps focus with the connector it was on while the connector moves between
 * its tile and its row and its buttons change. A control that is only disabled
 * gets its focus back once it can take it. Where the connector is gone from
 * sight once the list's reads have settled, focus goes to the open part's tab,
 * or with no switch to the heading of the part left, and returns to the
 * connector if it comes into sight. The person ends this by pressing or
 * focusing anything else.
 *
 * A connector one of the page's forms saved (`data-saved`,
 * `data-saved-connector`) takes focus as soon as its row is there and the
 * form's dialog has closed, unless the person has pressed something else
 * since.
 *
 * Moving focus never scrolls by itself. What the list next focuses after a
 * press of the person's is brought into view, once; so is a saved row that is
 * read later, unless the person has done anything else since.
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
    /** A press whose focus has not yet been brought into view. */
    let pressed = false;
    /**
     * The person's last act was a press. Unlike `pressed` it outlives the focus
     * a closing dialog gives back, for a saved row that is read after that.
     */
    let asked = false;
    const stopListening = listenForPresses((next) => {
      pressed = next;
      asked = next;
    });
    /** The last save seen, and whether its row has yet to be focused. */
    let seen = root.dataset.saved;
    let awaited = false;
    const focusSaved = (): void => {
      const { saved, savedConnector } = root.dataset;
      if (saved !== seen) {
        seen = saved;
        awaited = true;
      }
      if (!awaited || savedConnector === undefined || underDialog(root)) return;
      // A tile takes no focus of its own, so this is its row or nothing.
      const row = root.querySelector<HTMLElement>(
        `li[data-connector="${cssEscape(savedConnector)}"][tabindex]`,
      );
      if (row === null || outOfSight(row)) return;
      awaited = false;
      if (!row.contains(document.activeElement))
        (row.querySelector<HTMLElement>(CONTROL) ?? row).focus({
          preventScroll: true,
        });
      if (asked) row.scrollIntoView({ block: "nearest" });
    };
    const recover = (): void => {
      focusSaved();
      if (held === null) return;
      const active = document.activeElement;
      // A row holds focus itself only until the control that should is there.
      const { element, connectors } = held;
      const parked =
        active === element &&
        (element === resting || element.matches("li")) &&
        !outOfSight(element);
      if (!parked && !focusLost(root, active)) return;
      if (!parked && element.isConnected && !outOfSight(element)) {
        if (!element.matches(":disabled"))
          element.focus({ preventScroll: true });
        return;
      }
      const next = nextInSight(root, connectors);
      if (next !== null) {
        if (next !== active) next.focus({ preventScroll: true });
        return;
      }
      if (!root.hasAttribute("data-settled")) return;
      const rest = restingPlace(root);
      rest.focus({ preventScroll: true });
      // A row can be read after the list looks settled.
      resting = rest;
      held = { element: rest, connectors };
    };
    const follow = (event: Event): void => {
      const { target } = event;
      if (!(target instanceof Element) || target.closest(OVERLAY) !== null)
        return;
      // The person moved on from what they saved.
      if (event.type === "pointerdown") awaited = false;
      // No change to the list follows a dialog closing, so look now, once
      // the dialog is done placing focus.
      if (event.type === "focusin" && (awaited || target === root))
        queueMicrotask(recover);
      if (event.type === "focusin" && target === root) return;
      if (event.type === "focusin" && pressed && root.contains(target)) {
        pressed = false;
        // The whole of the row it is on, not the one control.
        (target.closest("[data-connector]") ?? target).scrollIntoView({
          block: "nearest",
        });
      }
      const control = target.closest<HTMLElement>(
        "button, input, [data-connector]",
      );
      held =
        control !== null && root.contains(control) ? heldFocus(control) : null;
    };
    const leave = (event: KeyboardEvent): void => {
      const { target } = event;
      if (target instanceof Element && target.closest(OVERLAY) === null)
        awaited = false;
    };
    const changes = new MutationObserver(recover);
    changes.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "disabled",
        "hidden",
        "data-settled",
        "data-awaits-bots",
        "data-saved",
        "data-saved-connector",
      ],
    });
    document.addEventListener("focusin", follow);
    document.addEventListener("keydown", leave);
    // WebKit doesn't focus a button that is pressed.
    document.addEventListener("pointerdown", follow);
    return () => {
      changes.disconnect();
      stopListening();
      document.removeEventListener("focusin", follow);
      document.removeEventListener("keydown", leave);
      document.removeEventListener("pointerdown", follow);
    };
  }, [section]);
}
