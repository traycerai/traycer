import { createContext } from "react";

/**
 * The message box below takes text only: typing, editing, the caret and
 * queueing what it holds. Its other controls are drawn where they always are,
 * and none of them responds (`useTextOnlyAllowList`).
 */
export const TextOnlyBoxContext = createContext(false);
