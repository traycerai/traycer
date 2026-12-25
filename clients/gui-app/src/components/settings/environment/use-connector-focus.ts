import { useEffect, type RefObject } from "react";
import { cssEscape } from "@/lib/dom/css-escape";

const OVERLAY = "[role=dialog], [role=alertdialog], [role=menu]";
const CONTROL = "button:not(:disabled), input:not(:disabled)";

/** The control last used in the list, and the rows around it, nearest first. */
interface HeldFocus {
  readonly element: HTMLElement;
  readonly connectors: readonly string[];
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

/** The first of the connectors that is in `root`, at its first usable control. */
function connectorControl(
  root: ParentNode,
  connectors: readonly string[],
): HTMLElement | null {
  for (const connector of connectors) {
    const row = root.querySelector<HTMLElement>(
      `[data-connector="${cssEscape(connector)}"]`,
    );
    if (row !== null) return row.querySelector<HTMLElement>(CONTROL) ?? row;
  }
  return null;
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
      connectorControl(document, connectors)?.focus();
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
 * gets its focus back once it can take it. The person ends this by pressing or
 * focusing anything else.
 */
export function useConnectorFocus(
  section: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const root = section.current;
    if (root === null) return;
    let held: HeldFocus | null = null;
    const follow = (event: Event): void => {
      const { target } = event;
      if (!(target instanceof Element) || target.closest(OVERLAY) !== null)
        return;
      const control = target.closest<HTMLElement>(
        "button, input, [data-connector]",
      );
      held =
        control !== null && root.contains(control) ? heldFocus(control) : null;
    };
    const recover = (): void => {
      if (held === null) return;
      const active = document.activeElement;
      // A row holds focus itself only while it has no control that could.
      const parked = active === held.element && active.matches("li");
      if (!parked && active !== null && active !== document.body) return;
      if (!parked && held.element.isConnected) {
        if (!held.element.matches(":disabled")) held.element.focus();
        return;
      }
      const next = connectorControl(root, held.connectors);
      if (next !== null) {
        if (next !== active) next.focus();
        return;
      }
      held = null;
      root.focus();
    };
    const changes = new MutationObserver(recover);
    changes.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled"],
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
