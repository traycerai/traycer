import { useEffect } from "react";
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

/**
 * The ids a read by id answered `absent`, or `null` under `whole` coverage,
 * where only the held chats and the list's answer decide absence.
 */
function selectUnarchivedAbsentIds(
  state: OpenEpicState,
): ReadonlySet<string> | null {
  return state.chatListCoverage === "unarchived" ? state.absentIds : null;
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
  const unarchivedAbsentIds = useEpicStore(selectUnarchivedAbsentIds);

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
  // answer or the `unarchived` absent ids change, never on a rename.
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
    unarchivedAbsentIds,
  ]);

  return null;
}
