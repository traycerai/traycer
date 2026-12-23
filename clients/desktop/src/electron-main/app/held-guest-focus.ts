import type { Input } from "electron";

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

/**
 * App pages (`WebContents`) whose person's keys agent-focus may take, to send
 * on through the debugger once focus is handed back, with its test for one
 * key. Another listener on the page acts on such a key when it is sent on,
 * not when it arrives, so it acts once and after the keys typed before it.
 */
const appKeyHolders = new WeakMap<object, (input: Input) => boolean>();

export function noteAppKeyHolder(
  app: object,
  holds: ((input: Input) => boolean) | null,
): void {
  if (holds === null) appKeyHolders.delete(app);
  else appKeyHolders.set(app, holds);
}

export function holdsAppKey(app: object, input: Input): boolean {
  return appKeyHolders.get(app)?.(input) ?? false;
}
