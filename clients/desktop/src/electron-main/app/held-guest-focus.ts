/**
 * Guests (`WebContents`) whose app page holds keyboard focus for them:
 * Chromium reads that focus as the app page's, and the person means the guest.
 */
const heldGuests = new WeakSet<object>();

export function noteHeldGuestFocus(guest: object, held: boolean): void {
  if (held) heldGuests.add(guest);
  else heldGuests.delete(guest);
}

export function isHeldGuestFocused(guest: object): boolean {
  return heldGuests.has(guest);
}
