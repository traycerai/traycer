import { use } from "react";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { CourierChatIdContext } from "@/components/courier/courier-thread-context";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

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
