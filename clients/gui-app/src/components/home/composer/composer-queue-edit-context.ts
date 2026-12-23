import { createContext } from "react";

/**
 * What the send button does while the composer holds a queued message: puts
 * the edit back in the queue, or, for a draft that leads with `/btw`, starts
 * a side conversation. `null` while no queued message is edited.
 */
export type ComposerQueueEditAction = "save" | "side-conversation";

export const ComposerQueueEditContext =
  createContext<ComposerQueueEditAction | null>(null);
