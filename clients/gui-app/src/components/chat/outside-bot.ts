import { useCallback } from "react";
import { useShallow } from "zustand/react/shallow";
import { useChatTileSession } from "@/components/chat/chat-tile-session-context";
import { useMaybeChatTranscript } from "@/components/chat/chat-transcript-context";
import { owningBotId } from "@/components/chat/composer/picker/task-bot-mention-entries";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import { displayTitle } from "@/lib/display-title";
import { useMaybeOpenEpicId } from "@/lib/epic-selectors";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/** The bot a chat speaks for in a service: the chat itself, or the bot its thread or worker belongs to. */
export interface OutsideBot {
  readonly taskId: string;
  readonly botChatId: string;
  readonly name: string;
}

/** `null` while the task has not loaded the chat's bot. */
export function outsideBotOf(
  state: OpenEpicState,
  taskId: string,
  chatId: string,
): OutsideBot | null {
  const chats = state.chats.byId;
  const botChatId = owningBotId(chats, chatId, taskChatCensus(state));
  const bot = botChatId === null ? null : chatRow(chats, botChatId);
  return bot === null
    ? null
    : { taskId, botChatId: bot.id, name: displayTitle(bot.title, "bot") };
}

/** The bot of the chat a tile draws; `null` outside one, or while the task has not loaded the bot. */
export function useOutsideBot(): OutsideBot | null {
  const session = useChatTileSession();
  const address = session?.address ?? null;
  return useBotOfChat(
    session?.epicId ?? null,
    address === null || typeof address === "string" ? address : address.chatId,
  );
}

/** The same for a transcript, also where the person reads it without a session of the chat. */
export function useTranscriptBot(): OutsideBot | null {
  return useBotOfChat(
    useMaybeOpenEpicId(),
    useMaybeChatTranscript()?.chatId ?? null,
  );
}

function useBotOfChat(
  taskId: string | null,
  chatId: string | null,
): OutsideBot | null {
  return useMaybeEpicStore(
    useShallow(
      useCallback(
        (state: OpenEpicState): OutsideBot | null =>
          taskId === null || chatId === null
            ? null
            : outsideBotOf(state, taskId, chatId),
        [chatId, taskId],
      ),
    ),
    null,
  );
}

/** The bot as a sentence names it. */
export function outsideBotName(bot: OutsideBot | null): string {
  return bot?.name ?? "the bot";
}
