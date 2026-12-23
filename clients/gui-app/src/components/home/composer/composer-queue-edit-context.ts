import { createContext } from "react";

/** Whether the composer below holds a queued message, so its send button saves it. */
export const ComposerQueueEditContext = createContext(false);
