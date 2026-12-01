/**
 * Guests whose app page holds keyboard focus for them, by `webContents` id:
 * Chromium reads that focus as the app page's, and the person means the guest.
 */
const heldGuests = new Set<number>();

export function noteHeldGuestFocus(guestId: number, held: boolean): void {
  if (held) heldGuests.add(guestId);
  else heldGuests.delete(guestId);
}

export function isHeldGuestFocused(guestId: number): boolean {
  return heldGuests.has(guestId);
}
