import { useState, type FocusEvent, type KeyboardEvent } from "react";

const LAYER = '[role="menu"], [role="dialog"], [role="alertdialog"]';

/**
 * Whether focus is on its way into the row's menu or a dialog it opened, or
 * back out. The drawer the row itself sits in is a dialog too, and not one.
 */
function isLayerOverRow(target: EventTarget | null, trigger: Element): boolean {
  if (!(target instanceof Element)) return false;
  const layer = target.closest(LAYER);
  return layer !== null && layer !== trigger.closest(LAYER);
}

/**
 * What an `UndrawnRowMenuTrigger` adds to its menu's first-use handlers
 * (`useSidebarRowDropdownMount`). Called above the menu root, whose first mount
 * replaces the trigger.
 *
 * A menu a finger opened gives focus back to the trigger, as does a dialog
 * opened from it, and a browser may call that focus visible: `openedByTouch`
 * keeps the row's ring off until focus moves on elsewhere, arrives from
 * elsewhere or a key is pressed.
 */
export function useUndrawnRowMenuTrigger(menu: {
  readonly open: boolean;
  readonly openMenu: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const { open, openMenu, onKeyDown } = menu;
  const [ring, setRing] = useState(true);
  return {
    openedByTouch: (byTouch: boolean): void => {
      setRing(!byTouch);
    },
    undrawnProps: {
      ring,
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>): void => {
        setRing(true);
        onKeyDown(event);
      },
      // Radix's trigger opens on a pointerdown, which such a click may lack.
      onClick: openMenu,
      onFocus: (event: FocusEvent<HTMLButtonElement>): void => {
        const { relatedTarget, currentTarget } = event;
        if (
          relatedTarget !== null &&
          !isLayerOverRow(relatedTarget, currentTarget)
        ) {
          setRing(true);
        }
      },
      onBlur: (event: FocusEvent<HTMLButtonElement>): void => {
        const { relatedTarget, currentTarget } = event;
        if (!open && !isLayerOverRow(relatedTarget, currentTarget)) {
          setRing(true);
        }
      },
    },
  };
}
