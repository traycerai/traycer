import { createContext } from "react";

/**
 * Whether a queued message may be edited or steered now: `false` in a chat
 * that takes no person's message (one whose stated kind is `agent`). The
 * queue's operating controls (pause, resume, delete, reorder) stay.
 */
export const QueueMessageInputContext = createContext(true);
