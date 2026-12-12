import { create } from "zustand";

/** The bot whose settings are open, and the task it is in. */
export interface BotSettingsTarget {
  readonly taskId: string;
  readonly botChatId: string;
  /** One number per open. A Save closes only the opening it was pressed on. */
  readonly opening: number;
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

let nextSettingsOpening = 0;

export function openBotSettings(taskId: string, botChatId: string): void {
  nextSettingsOpening += 1;
  useBotSettingsDialogStore.setState({
    target: { taskId, botChatId, opening: nextSettingsOpening },
  });
}

export function closeBotSettings(): void {
  useBotSettingsDialogStore.setState({ target: null });
}
