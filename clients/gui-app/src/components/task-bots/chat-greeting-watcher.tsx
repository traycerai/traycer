import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { useSnapshotLoading } from "@/components/epic-canvas/snapshots/snapshot-loading-context-value";
import { useEpicStore } from "@/hooks/use-epic-store";
import { openAskedNewBot } from "@/lib/bots-in-tasks/start-thread";
import {
  chatAbsenceFact,
  chatRemovalStateOf,
  NO_CLOUD_EVIDENCE,
} from "@/lib/chats/chat-removal-fact";
import { useEpicChatRecordListAuthoritative } from "@/lib/epic-selectors";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  pruneChatGreetings,
  readChatGreeting,
} from "@/stores/task-bots/chat-greeting-store";

type UnarchivedRemovalFacts = Pick<
  OpenEpicState,
  "chatRetractions" | "absentIds" | "confirmedChatDeletions"
> | null;

/**
 * The facts that can remove a chat the task still lists, or `null` under
 * `whole` coverage, where only the held chats and the list's answer can.
 */
function selectUnarchivedRemovalFacts(
  state: OpenEpicState,
): UnarchivedRemovalFacts {
  if (state.chatListCoverage !== "unarchived") return null;
  return {
    chatRetractions: state.chatRetractions,
    absentIds: state.absentIds,
    confirmedChatDeletions: state.confirmedChatDeletions,
  };
}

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
  const unarchivedRemovalFacts = useEpicStore(
    useShallow(selectUnarchivedRemovalFacts),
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

  // A greeting goes once no chat of its id is visible: until the chat list
  // has answered, a reload's rows can lag its snapshot. It names a bare chat
  // id, so a retraction or an own delete, which could be another host's chat,
  // does not remove it. The prune re-runs when the held chats, the list's
  // answer or an `unarchived` fact changes, never on a rename.
  useEffect(() => {
    if (!snapshotLoaded) return;
    const state = chatRemovalStateOf(handle.store.getState());
    pruneChatGreetings(
      epicId,
      (chatId) => chatAbsenceFact(state, chatId, NO_CLOUD_EVIDENCE) !== null,
      Date.now(),
    );
  }, [
    chatIds,
    chatRecordListAuthoritative,
    epicId,
    handle,
    snapshotLoaded,
    unarchivedRemovalFacts,
  ]);

  return null;
}
