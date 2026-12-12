import {
  chatMascot,
  savedChatAppearance,
  type MascotLook,
} from "@/lib/task-bots/mascot-mark";

const BOT_CHAT_ID = "avatar-test-bot";

function lookOfColor(hex: string): MascotLook {
  return chatMascot(BOT_CHAT_ID, {
    ...savedChatAppearance(BOT_CHAT_ID, null),
    color: hex,
  });
}

/** The mascot a bot is saved with. */
export const BLUE_LOOK = lookOfColor("#6aa7f5");
