import { createContext } from "react";

/**
 * The message box below takes text only. Its editor, the button that queues
 * what the editor holds, a Send that says why it is off, and the controls of
 * an existing call respond as allowed by `useTextOnlyAllowList`.
 */
export const TextOnlyBoxContext = createContext(false);
