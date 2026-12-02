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
 * The preload tells main its page left a key it was given, held with Ctrl or
 * Cmd, to the browser: the page's whole dispatch ran and nothing called
 * `preventDefault`. The message carries a `BrowserViewGuestHeldKey`; main
 * reads whether the key is a View menu reload item.
 */
export const GUEST_PAGE_KEY_CHANNEL = "traycer:guest:page-key";
