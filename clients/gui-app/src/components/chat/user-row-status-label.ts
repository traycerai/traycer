import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import type { ChatMessageUserActions } from "./chat-message";

/**
 * A user row's one status until the model has it, drawn where its time would
 * be. The host's delivery phase wins when it names this row; otherwise the
 * row's own label, which a local copy the host has not stored yet carries.
 * `null` once the row is an ordinary message.
 */
export function userRowStatusLabel(
  message: ChatMessageModel,
  actions: ChatMessageUserActions | null,
): string | null {
  switch (actions?.deliveryPhase ?? null) {
    case "pending":
      return "Sending";
    case "preparing":
      return "Setting up";
    case null:
      return message.statusLabel;
  }
}

/**
 * Whether this row is the local copy of a person's send the host has not
 * stored yet: the one user row with a label of its own. Its time is this
 * device's clock, not the host's.
 */
export function isUnstoredLocalSend(message: ChatMessageModel): boolean {
  return message.role === "user" && message.statusLabel !== null;
}
