import { useEffect, useRef } from "react";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { taskRefusesAccess } from "@/lib/epic-selectors";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";

/**
 * Whether a chat's close says "no access" to a task that says otherwise. A
 * new task's computer can refuse its chat before the cloud has the task, so
 * only the task's own refusal makes that one final.
 */
export function useChatRefusalUnsettled(
  fatalClose: Pick<FatalErrorDetails, "code"> | null,
): boolean {
  const taskRefuses = useMaybeEpicStore(taskRefusesAccess, true);
  return fatalClose?.code === "EPIC_ACCESS_DENIED" && !taskRefuses;
}

/**
 * Opens a chat refused that way again once its computer reports the chat
 * working, which it can only do with the chat open. One attempt each time it
 * starts to work, so a computer that keeps refusing is not asked in a loop.
 */
export function useReopenRefusedChat(input: {
  readonly handle: ChatSessionStoreHandle | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly fatalClose: FatalErrorDetails | null;
}): void {
  const { handle, epicId, chatId, hostId } = input;
  const unsettled = useChatRefusalUnsettled(input.fatalClose);
  const working = useEpicAgentActivity(epicId).working.has(chatId);
  const reopened = useRef(false);
  useEffect(() => {
    if (!unsettled) return;
    useAppLocalNotificationsStore.getState().removeChatStreamFailures({
      epicId,
      chatId,
      originHostId: hostId,
      excludeHostId: null,
    });
  }, [unsettled, epicId, chatId, hostId]);
  useEffect(() => {
    if (!working) {
      reopened.current = false;
      return;
    }
    if (!unsettled || reopened.current) return;
    reopened.current = true;
    handle?.store.getState().retry();
  }, [working, unsettled, handle]);
}
