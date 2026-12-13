import {
  WAITING_STATUS_LABEL,
  type ChatMessage as ChatMessageModel,
} from "@/stores/composer/chat-store";
import type { ChatMessageUserActions } from "./chat-message";

/**
 * Where a user row is on its way to the model, until the model has it:
 * - `sending`: this device's copy of a send the host has not acknowledged.
 * - `waiting`: the host has it and the bot has not taken it - a message in
 *   the host's queue, a send it has acknowledged, or an opening it has
 *   accepted and not prepared.
 * - `setting-up`: the host is preparing the opening's turn.
 *
 * Only forward: once the host has a row it never reads `sending` again. The
 * local copy is not drawn while the host's queue or transcript has its id,
 * and reads `waiting` from the host's acknowledgement.
 */
export type UserRowStatus = "sending" | "waiting" | "setting-up";

/**
 * A user row's status, `null` once it is an ordinary message. A row's own
 * label wins: such a row is a local copy or a queued message, which the host
 * has stored no message for, so no delivery phase names it.
 */
export function userRowStatus(
  message: ChatMessageModel,
  actions: ChatMessageUserActions | null,
): UserRowStatus | null {
  if (message.statusLabel !== null) {
    return message.statusLabel === WAITING_STATUS_LABEL ? "waiting" : "sending";
  }
  switch (actions?.deliveryPhase ?? null) {
    case "pending":
      return "waiting";
    case "preparing":
      return "setting-up";
    case null:
      return null;
  }
}

/** The Detailed view describes the turn. A bubble reports delivery only. */
export function userRowStatusLabel(
  message: ChatMessageModel,
  actions: ChatMessageUserActions | null,
  courierSkin: boolean,
): string | null {
  const status = userRowStatus(message, actions);
  switch (status) {
    case "sending":
      return "Sending";
    case "waiting":
      return courierSkin
        ? "Waiting for the bot to pick up your message"
        : "Sending";
    case "setting-up":
      return "Setting up";
    case null:
      return null;
  }
}
