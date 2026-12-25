import { createContext } from "react";
import { closeBotSettings } from "@/components/task-bots/bot-settings-dialog-store";

/**
 * Closes the bot's settings, then runs `then`. The window puts its own way out
 * here, which asks first about unsaved changes and drops `then` with a Cancel.
 */
export const LeaveBotSettingsContext = createContext(
  (then: () => void, _opener: HTMLElement | null): void => {
    closeBotSettings();
    then();
  },
);
