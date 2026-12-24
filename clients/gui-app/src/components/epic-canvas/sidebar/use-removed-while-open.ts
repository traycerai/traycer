import { useState } from "react";

/**
 * What a menu shows of entries whose presence `offered` says, `null` while
 * that is not known (the entries shown, not pressable). Entries the open
 * menu has left out stay out until it closes, so none appears in a menu
 * already open; each opening starts from `offered` again. While the menu is
 * closed it keeps what it last showed open: Radix keeps a closing menu's
 * content mounted to animate it out.
 */
export function useRemovedWhileOpen(
  offered: boolean | null,
  open: boolean,
): boolean | null {
  const [wasOpen, setWasOpen] = useState(open);
  const [shown, setShown] = useState(offered);
  if (open !== wasOpen) setWasOpen(open);
  if (!open) return shown;
  const keptOut = shown === false && wasOpen;
  const next = offered === false || keptOut ? false : offered;
  if (next !== shown) setShown(next);
  return next;
}
