import { use } from "react";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { CourierChatIdContext } from "@/components/courier/courier-thread-context";
import { useCourierChatSkin } from "@/components/courier/use-courier-chat";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * The bot whose empty conversation is drawn below: a task's top-level bot
 * drawn as a conversation. `null` for every other empty transcript.
 */
export function useEmptyBotChatId(): string | null {
  const skin = useCourierSkin();
  const chatId = use(CourierChatIdContext);
  const topLevel = useMaybeEpicStore(
    (state: OpenEpicState) => isTopLevelBot(state, chatId),
    false,
  );
  return skin && chatId !== null && topLevel ? chatId : null;
}

/** What a chat's session holds of its conversation. */
export interface NewBotTranscript {
  readonly snapshotLoaded: boolean;
  /** No message and no windowed row yet. */
  readonly empty: boolean;
}

/**
 * Whether bot `chatId` is drawn as a conversation and loaded with nothing in
 * it yet. Until its first message it keeps the task's computer and folders,
 * so its box shows them locked.
 */
export function useNewBotUnwritten(
  chatId: string,
  transcript: NewBotTranscript,
): boolean {
  const skin = useCourierChatSkin(chatId);
  const topLevel = useMaybeEpicStore(
    (state: OpenEpicState) => isTopLevelBot(state, chatId),
    false,
  );
  if (!skin || !topLevel || !transcript.snapshotLoaded) return false;
  return transcript.empty;
}

function isTopLevelBot(state: OpenEpicState, chatId: string | null): boolean {
  if (chatId === null || !Object.hasOwn(state.chats.byId, chatId)) {
    return false;
  }
  const chat = state.chats.byId[chatId];
  if (chat.parentId !== null) return false;
  return chat.threadOf === undefined || chat.threadOf.length === 0;
}
