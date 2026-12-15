import { createContext, use } from "react";

/**
 * Opens the dialog that says why a person's message waits for the running
 * turn (`ChatMessage.waitingForTurn`), by the message's queue item, and offers
 * to end the turn and send it. `null` outside a chat that can answer it, where
 * a waiting message reads no "Waiting".
 */
export const WaitingSendContext = createContext<
  ((queueItemId: string) => void) | null
>(null);

export function useExplainWaitingSend():
  | ((queueItemId: string) => void)
  | null {
  return use(WaitingSendContext);
}
