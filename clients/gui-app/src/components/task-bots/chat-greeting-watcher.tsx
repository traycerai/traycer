import { useEffect } from "react";
import { useSnapshotLoading } from "@/components/epic-canvas/snapshots/snapshot-loading-context-value";
import { useEpicStore } from "@/hooks/use-epic-store";
import { openAskedNewBot } from "@/lib/bots-in-tasks/start-thread";
import {
  chatRemovalFact,
  NO_CLOUD_EVIDENCE,
} from "@/lib/chats/chat-removal-fact";
import { useEpicChatRecordListAuthoritative } from "@/lib/epic-selectors";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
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
  const handle = useOpenEpicHandle();
  const chatIds = useEpicStore((state) => state.chats.allIds);
  const chatListCoverage = useEpicStore((state) => state.chatListCoverage);
  const chatRetractions = useEpicStore((state) => state.chatRetractions);
  const absentIds = useEpicStore((state) => state.absentIds);
  const confirmedChatDeletions = useEpicStore(
    (state) => state.confirmedChatDeletions,
  );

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
  // a reload's rows can lag its snapshot. The prune reads which chats are
  // held, not their rows, so a rename does not re-run it.
  useEffect(() => {
    if (!snapshotLoaded) return;
    const removal = {
      chatListCoverage,
      chats: handle.store.getState().chats,
      chatRetractions,
      absentIds,
      confirmedChatDeletions,
      chatRecordListAuthoritative,
    };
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
  }, [
    absentIds,
    chatIds,
    chatListCoverage,
    chatRecordListAuthoritative,
    chatRetractions,
    confirmedChatDeletions,
    epicId,
    handle,
    snapshotLoaded,
  ]);

  return null;
}
