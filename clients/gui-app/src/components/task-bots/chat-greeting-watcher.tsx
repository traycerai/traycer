import { useEffect } from "react";
import { useSnapshotLoading } from "@/components/epic-canvas/snapshots/snapshot-loading-context-value";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useEpicChatRecordListAuthoritative } from "@/lib/epic-selectors";
import { pruneChatGreetings } from "@/stores/task-bots/chat-greeting-store";

/**
 * Forget greetings for chats the task no longer holds.
 */
export function ChatGreetingWatcher(props: { readonly epicId: string }): null {
  const { epicId } = props;
  const { snapshotLoaded } = useSnapshotLoading();
  const chatListAuthoritative = useEpicChatRecordListAuthoritative();
  const chatIds = useEpicStore((state) => state.chats.allIds);

  // A chat missing from the rows is gone only once the chat list has
  // answered: until then a reload's rows can lag its snapshot.
  useEffect(() => {
    if (!snapshotLoaded || !chatListAuthoritative) return;
    pruneChatGreetings(epicId, new Set(chatIds), Date.now());
  }, [chatIds, chatListAuthoritative, epicId, snapshotLoaded]);

  return null;
}
