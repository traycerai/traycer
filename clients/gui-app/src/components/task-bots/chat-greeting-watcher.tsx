import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { useSnapshotLoading } from "@/components/epic-canvas/snapshots/snapshot-loading-context-value";
import { useEpicStore } from "@/hooks/use-epic-store";
import { openAskedNewBot } from "@/lib/bots-in-tasks/start-thread";
import {
  chatRemovalFact,
  NO_CLOUD_EVIDENCE,
  selectChatRemovalFacts,
} from "@/lib/chats/chat-removal-fact";
import { useEpicChatRecordListAuthoritative } from "@/lib/epic-selectors";
import {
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
  const chatRecordListAuthoritative = useEpicChatRecordListAuthoritative();
  const chatIds = useEpicStore((state) => state.chats.allIds);
  const chatRemovalFacts = useEpicStore(useShallow(selectChatRemovalFacts));

  // A bot this tab asked for whose create's answer a reload lost opens here
  // once its record arrives.
  useEffect(() => {
    for (const chatId of chatIds) {
      if (readChatGreeting(chatId)?.opensInTabId === tabId) {
        openAskedNewBot(epicId, chatId);
      }
    }
  }, [chatIds, epicId, tabId]);

  // A chat is gone only on a removal fact: until the chat list has answered,
  // a reload's rows can lag its snapshot.
  useEffect(() => {
    if (!snapshotLoaded) return;
    const removal = { ...chatRemovalFacts, chatRecordListAuthoritative };
    pruneChatGreetings(
      epicId,
      (chatId) =>
        chatRemovalFact(
          removal,
          { chatId, ownerUserId: null, hostId: null },
          NO_CLOUD_EVIDENCE,
        ) !== null,
      Date.now(),
    );
  }, [chatRemovalFacts, chatRecordListAuthoritative, epicId, snapshotLoaded]);

  return null;
}
