import type { SavedBotLook } from "@/hooks/bot-connectors/bot-picture-upload";
import { chatMascot, savedChatAppearance } from "@/lib/task-bots/mascot-mark";

const BOT_CHAT_ID = "avatar-test-bot";

function savedOfColor(hex: string): SavedBotLook {
  const appearance = { ...savedChatAppearance(BOT_CHAT_ID, null), color: hex };
  return { appearance };
}

/** The look a bot is saved with: the host's appearance, and its drawing. */
export const BLUE_SAVED = savedOfColor("#6aa7f5");
export const BLUE_LOOK = chatMascot(BOT_CHAT_ID, BLUE_SAVED.appearance);
