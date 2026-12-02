import type { BrowserViewGuestHeldKey } from "@traycer-clients/shared/platform/browser-view";

/**
 * The only channels a browser guest page's process sends on: its preload's,
 * which runs in each of the page's frames.
 */

/**
 * The preload asks main, when its page calls `prompt()`, whether the prompt
 * has somewhere to show. The answer is `true` or `false`.
 */
export const GUEST_PROMPT_RELAYED_CHANNEL = "traycer:guest:prompt:relayed";

/**
 * The preload tells main about a key its page was given, held with Ctrl or
 * Cmd, once the page's whole dispatch has run: the key, and whether the page
 * called `preventDefault`. Main reads whether the key is a View menu reload
 * item.
 */
export const GUEST_PAGE_KEY_CHANNEL = "traycer:guest:page-key";

/**
 * The global symbol key the preload's check marks each document it covers
 * with, which main's probe reads in the page's own world.
 */
export const GUEST_PAGE_COVERED_MARK = "traycer.guestPageKeyCheck.covers";

/** A message on `GUEST_PAGE_KEY_CHANNEL`. */
export interface GuestPageKeyReport {
  readonly key: BrowserViewGuestHeldKey;
  readonly prevented: boolean;
}
