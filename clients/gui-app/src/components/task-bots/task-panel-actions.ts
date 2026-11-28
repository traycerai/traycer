/**
 * What the panel's and the hover card's bot controls do. A `null` action
 * hides its control everywhere it would appear.
 */

/** The plus on a bot row and in the hover card: a fresh thread with that bot. */
export const startFreshThreadAction:
  | ((taskId: string, botChatId: string) => void)
  | null = null;

/** The gear on a bot row: that bot's settings. */
export const openBotSettingsAction:
  | ((taskId: string, botChatId: string) => void)
  | null = null;

/** The plus beside "Bots" and in the hover card's header: a new bot. */
export const addBotAction: ((taskId: string) => void) | null = null;
