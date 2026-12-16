import { createContext } from "react";

/**
 * The message box below takes text only: typing, editing, the caret and
 * Enter. Its other controls are drawn where they always are, and inert
 * (`TextOnlyBoxGate`).
 */
export const TextOnlyBoxContext = createContext(false);
