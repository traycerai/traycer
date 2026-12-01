/**
 * A browser guest's preload asks main, when its page calls `prompt()`, whether
 * the prompt has somewhere to show. The answer is `true` or `false`. It is the
 * only channel a guest page's process sends on.
 */
export const GUEST_PROMPT_RELAYED_CHANNEL = "traycer:guest:prompt:relayed";
