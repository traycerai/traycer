import { createContext } from "react";

/** What a bot's window is over, and, for Settings, whether that has closed since. */
export type BotWindowPlace =
  | { readonly over: "task" }
  | {
      readonly over: "settings";
      readonly closed: boolean;
      /** Settings is a tab with another in front, which hides the window. */
      readonly behind: boolean;
    };

export const BotWindowPlaceContext = createContext<BotWindowPlace>({
  over: "task",
});
