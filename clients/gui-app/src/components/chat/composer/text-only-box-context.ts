import { createContext } from "react";

/**
 * The message box below takes text only. Its editor, Send and an existing
 * call's controls respond as allowed by `useTextOnlyAllowList`.
 */
export const TextOnlyBoxContext = createContext(false);
