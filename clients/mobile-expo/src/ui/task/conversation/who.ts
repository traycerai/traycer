import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { courierPeerName } from "@/components/courier/courier-bot-exchanges";
import { chatRow, threadParentId } from "@/components/task-bots/chat-rows";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import type { TaskLive } from "../live";

/** A chat as the messages it wrote name it. */
export interface Who {
  readonly chatId: string;
  readonly name: string;
  /** With its bot in front, for a thread: "Changelog bot · Feed history". */
  readonly fullName: string;
  readonly role: "bot" | "thread" | "agent";
  readonly appearance: ChatAppearance | null;
}

export function whoIs(live: TaskLive, chatId: string): Who {
  const { byId } = live.census.chats;
  const chat = chatRow(byId, chatId);
  if (chat === null) {
    const shared = live.cloudChats.find(
      ({ identity }) => identity.chatId === chatId,
    );
    const thread = shared?.chatKind === "thread";
    const name = courierPeerName(
      chatId,
      shared?.title ?? "",
      thread ? "thread" : "bot",
    );
    return {
      chatId,
      name,
      fullName: name,
      role: thread ? "thread" : "bot",
      appearance: null,
    };
  }
  const kind = chatTitleKindIn(live.census, chatId);
  const thread = kind === "thread";
  const name = courierPeerName(chatId, chat.title, thread ? "thread" : "bot");
  const botId = threadParentId(chat);
  const bot = botId === null ? null : chatRow(byId, botId);
  return {
    chatId,
    name,
    fullName:
      bot === null
        ? name
        : `${courierPeerName(bot.id, bot.title, "bot")} · ${name}`,
    role: kind === "chat" ? "bot" : kind,
    appearance: chat.appearance ?? null,
  };
}
