import { useEffect } from "react";
import { useEpicRenameChat } from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicSetChatAppearance } from "@/hooks/epic/use-epic-set-chat-appearance-mutation";
import { useEpicStore } from "@/hooks/use-epic-store";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  isWhatsNewBotTask,
  takeWhatsNewBotTask,
  useWhatsNewProgressStore,
} from "@/stores/onboarding/whats-new-progress-store";

/**
 * Gives a task's first chat the name and look of the bot its person made in
 * the What's new tour, once the task holds that chat.
 */
export function WhatsNewBotWatcher(props: { readonly epicId: string }): null {
  const { epicId } = props;
  const userId = useAuthStore(accountUserId);
  const chatId = useWhatsNewProgressStore(({ botTask }) =>
    isWhatsNewBotTask(botTask, epicId, userId) ? botTask.chatId : null,
  );
  const held = useEpicStore(
    (state) => chatId !== null && Object.hasOwn(state.chats.byId, chatId),
  );
  const { mutate: rename } = useEpicRenameChat();
  const { mutate: setAppearance } = useEpicSetChatAppearance();
  useEffect(() => {
    if (!held) return;
    const task = takeWhatsNewBotTask(epicId, userId);
    if (task === null) return;
    const { chatId: chat, hostId } = task;
    setAppearance({ epicId, chatId: chat, hostId, appearance: task.look });
    rename({ epicId, chatId: chat, hostId, title: task.name });
  }, [epicId, held, rename, setAppearance, userId]);
  return null;
}
