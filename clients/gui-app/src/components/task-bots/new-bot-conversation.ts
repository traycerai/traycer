import { use } from "react";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { CourierChatIdContext } from "@/components/courier/courier-thread-context";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { isFreshBot } from "@/lib/bots-in-tasks/start-thread";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { useChatGreeting } from "@/stores/task-bots/chat-greeting-store";

/** A new bot's greeting: the composer its choices answer through, and when it greeted. */
export interface NewBotGreeting {
  readonly composerKey: string;
  readonly at: number;
}

/**
 * The empty chat below, when it greets: a task's top-level bot drawn as a
 * conversation. `null` for every other empty transcript.
 */
export function useNewBotGreeting(): NewBotGreeting | null {
  const skin = useCourierSkin();
  const chatId = use(CourierChatIdContext);
  const createdAt = useMaybeEpicStore(
    (state: OpenEpicState) => botCreatedAt(state, chatId),
    null,
  );
  if (!skin || chatId === null || createdAt === null) return null;
  return { composerKey: chatId, at: createdAt };
}

/**
 * The greeting of the bot `chatId` while its conversation loads, when this
 * window just added it: its chat is known to be empty, so the greeting its
 * empty chat will draw can be drawn at once. `null` for every other chat.
 */
export function useLoadingNewBotGreeting(
  chatId: string,
): NewBotGreeting | null {
  const skin = useCourierSkin();
  const createdAt = useMaybeEpicStore(
    (state: OpenEpicState) => botCreatedAt(state, chatId),
    null,
  );
  const greeting = useChatGreeting(chatId);
  if (!skin || createdAt === null || greeting?.script !== "bot") return null;
  if (!isFreshBot(chatId)) return null;
  return { composerKey: chatId, at: createdAt };
}

function botCreatedAt(
  state: OpenEpicState,
  chatId: string | null,
): number | null {
  if (chatId === null || !Object.hasOwn(state.chats.byId, chatId)) return null;
  const chat = state.chats.byId[chatId];
  if (chat.parentId !== null) return null;
  if (chat.threadOf !== undefined && chat.threadOf.length > 0) return null;
  return chat.createdAt;
}
