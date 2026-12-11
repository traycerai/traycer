import { useCourierChatScope } from "@/components/courier/courier-chat-scope";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { chatMascotColor } from "@/lib/task-bots/mascot-mark";

/** {@link useCourierQuoteColor} for the conversation a bubble is drawn in. */
export function useCourierBubbleQuoteColor(): string {
  return useCourierQuoteColor(useCourierChatScope()?.chatId ?? null);
}

/**
 * The colour of a quote's bar in `chatId`'s conversation, for its `--qc`: its
 * bot's colour, the thread's bot's for a thread, moved toward the text. The
 * accent colour outside a bot's conversation, or for a chat the task does not
 * hold. The author's name is in the text colour: no share of a mascot colour
 * keeps a name 4.5:1 on its ground in every preset.
 */
export function useCourierQuoteColor(chatId: string | null): string {
  const color = useMaybeEpicStore((s) => {
    if (chatId === null || !Object.hasOwn(s.chats.byId, chatId)) return null;
    const chat = s.chats.byId[chatId];
    const botId = chat.threadOf ?? chatId;
    const bot = Object.hasOwn(s.chats.byId, botId) ? s.chats.byId[botId] : chat;
    return chatMascotColor(bot.id, bot.appearance ?? null);
  }, null);
  return color === null
    ? "var(--primary)"
    : `color-mix(in oklab, ${color} 60%, var(--foreground))`;
}
