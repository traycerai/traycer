import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { WAITING_STATUS_LABEL } from "@/stores/composer/chat-store";

export const SETTING_UP_LABEL = "Setting up";

/**
 * What a chat's first message says until its bot has it. Under bubbles the
 * working line says that the bot is being set up.
 */
export function openingLabel(
  delivery: ChatSessionState["messageDelivery"],
  focused: boolean,
): string | null {
  switch (delivery?.state.phase) {
    case "pending":
      return WAITING_STATUS_LABEL;
    case "preparing":
      return focused ? null : SETTING_UP_LABEL;
    default:
      return null;
  }
}
