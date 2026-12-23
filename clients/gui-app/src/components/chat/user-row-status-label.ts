import { useCourierChatScope } from "@/components/courier/courier-chat-scope";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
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

/**
 * What a user row's status reads: on the Detailed view's sender line, where
 * its time would be, and in the row's hidden live region. A bot's
 * conversation draws a thin bar on the bubble while the message is on its
 * way, and "Waiting" in its corner while it is `waiting`. `waitingFor` names
 * the bot a waiting row waits for in a bot's or a thread's conversation;
 * `null` elsewhere, where a waiting row still reads "Sending".
 */
export function userRowStatusLabel(
  message: ChatMessageModel,
  actions: ChatMessageUserActions | null,
  waitingFor: string | null,
): string | null {
  const status = userRowStatus(message, actions);
  switch (status) {
    case "sending":
      return "Sending";
    case "waiting":
      return waitingFor === null
        ? "Sending"
        : `Sent · waiting for ${waitingFor}`;
    case "setting-up":
      return "Setting up";
    case null:
      return null;
  }
}

/**
 * Whom a waiting row waits for: in a bot's or a thread's conversation its
 * bot, by the bot's own title where the task has loaded it, else "the bot";
 * `null` in any other chat and in the Detailed view.
 */
export function useStatusWaitingFor(): string | null {
  const courierSkin = useCourierSkin();
  const scope = useCourierChatScope();
  if (!courierSkin) return null;
  return scope?.botTitle ?? "the bot";
}
