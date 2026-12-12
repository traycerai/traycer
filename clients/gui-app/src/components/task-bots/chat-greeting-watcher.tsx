import { useEffect } from "react";
import { useSnapshotLoading } from "@/components/epic-canvas/snapshots/snapshot-loading-context-value";
import { useEpicStore } from "@/hooks/use-epic-store";
import { openAskedNewBot } from "@/lib/bots-in-tasks/start-thread";
import { useEpicChatRecordListAuthoritative } from "@/lib/epic-selectors";
import {
  markChatGreetingSettled,
  pruneChatGreetings,
  readChatGreeting,
} from "@/stores/task-bots/chat-greeting-store";

/**
 * In a task's canvas, keeps the chat greetings in step with the task's chats:
 * a new bot this tab asked for opens here once its record arrives, and the
 * greetings of chats the task no longer holds are forgotten.
 */
export function ChatGreetingWatcher(props: {
  readonly epicId: string;
  readonly tabId: string;
}): null {
  const { epicId, tabId } = props;
  const { snapshotLoaded } = useSnapshotLoading();
  const chatListAuthoritative = useEpicChatRecordListAuthoritative();
  const chatIds = useEpicStore((state) => state.chats.allIds);

  // A bot this tab asked for whose create's answer a reload lost opens here
  // once its record arrives.
  useEffect(() => {
    for (const chatId of chatIds) {
      // Its create was made: no "+" sends it again.
      markChatGreetingSettled(chatId);
      if (readChatGreeting(chatId)?.opensInTabId === tabId) {
        openAskedNewBot(epicId, chatId);
      }
    }
  }, [chatIds, epicId, tabId]);

  // A chat missing from the rows is gone only once the chat list has
  // answered: until then a reload's rows can lag its snapshot.
  useEffect(() => {
    if (!snapshotLoaded || !chatListAuthoritative) return;
    pruneChatGreetings(epicId, new Set(chatIds), Date.now());
  }, [chatIds, chatListAuthoritative, epicId, snapshotLoaded]);

  return null;
}
