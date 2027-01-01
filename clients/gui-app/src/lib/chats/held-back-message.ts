import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
import {
  moveToUnsentMessages,
  type UnsentMessage,
} from "@/stores/chats/unsent-message-store";

/**
 * What becomes of a message held back because its computer changed owner,
 * wherever it was waiting:
 *
 * - `return`: it never left. It goes back to its message box, or stays in its
 *   chat as "Not sent" ({@link keepHeldBackMessage}) where the box can't take
 *   it.
 * - `unconfirmed`: it may have arrived, also because an earlier try did. It
 *   keeps its ids and is never called unsent.
 * - `end`: there is nothing to give back, as of a reaction.
 */
export function heldBackAnswer(message: {
  readonly hasWords: boolean;
  readonly mayHaveArrived: boolean;
}): "return" | "unconfirmed" | "end" {
  if (!message.hasWords) return "end";
  return message.mayHaveArrived ? "unconfirmed" : "return";
}

/**
 * Moves a message that never left into its chat as "Not sent". `false` where
 * that could not be saved: its source is then still the only copy.
 */
export function keepHeldBackMessage(
  message: Omit<UnsentMessage, "reason" | "unconfirmedActionId">,
): boolean {
  return moveToUnsentMessages({
    ...message,
    reason: HOST_OWNER_CHANGED_MESSAGE,
  });
}
