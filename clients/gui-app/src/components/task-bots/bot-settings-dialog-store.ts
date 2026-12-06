import { create } from "zustand";

/** The bot whose settings are open, and the task it is in. */
export interface BotSettingsTarget {
  readonly taskId: string;
  readonly botChatId: string;
}

interface BotSettingsDialogState {
  readonly target: BotSettingsTarget | null;
}

/**
 * Which bot's settings dialog is open. One per window: the task surface
 * showing `taskId` draws it.
 */
export const useBotSettingsDialogStore = create<BotSettingsDialogState>()(
  () => ({ target: null }),
);

export function openBotSettings(taskId: string, botChatId: string): void {
  useBotSettingsDialogStore.setState({ target: { taskId, botChatId } });
}

export function closeBotSettings(): void {
  useBotSettingsDialogStore.setState({ target: null });
}
