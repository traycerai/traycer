import { createContext } from "react";
import { closeBotSettings } from "@/components/task-bots/bot-settings-dialog-store";

/**
 * Brings the bot's task to the front, for a chat of it that opens next. A window
 * over its own task has it there already; one over Settings puts its way here.
 */
export const ShowBotTaskContext = createContext((): void => undefined);

/**
 * Closes the bot's settings, brings its task to the front, then runs `then`.
 * The window puts its own way out here, which asks first about unsaved changes
 * and drops `then` with a Cancel.
 */
export const LeaveBotSettingsContext = createContext(
  (then: () => void, _opener: HTMLElement | null): void => {
    closeBotSettings();
    then();
  },
);
