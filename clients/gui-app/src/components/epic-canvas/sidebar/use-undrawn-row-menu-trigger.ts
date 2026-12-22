import { useState, type FocusEvent, type KeyboardEvent } from "react";

/** Focus on its way into the row's menu or a dialog it opened, or back out. */
function isMenuOrDialog(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('[role="menu"], [role="dialog"], [role="alertdialog"]') !==
      null
  );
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
      onFocus: ({ relatedTarget }: FocusEvent<HTMLButtonElement>): void => {
        if (relatedTarget !== null && !isMenuOrDialog(relatedTarget)) {
          setRing(true);
        }
      },
      onBlur: ({ relatedTarget }: FocusEvent<HTMLButtonElement>): void => {
        if (!open && !isMenuOrDialog(relatedTarget)) setRing(true);
      },
    },
  };
}
