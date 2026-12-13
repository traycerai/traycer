import { use, useCallback, useSyncExternalStore } from "react";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";

/** Whether the cloud chat list's current answer states the chat's removed start. */
function cloudRowStates(
  rows: ReadonlyArray<CloudChatSummaryV14> | undefined,
  identity: {
    readonly taskId: string;
    readonly ownerUserId: string;
    readonly chatId: string;
  },
): boolean {
  return (
    rows?.some(
      (row) =>
        row.identity.taskId === identity.taskId &&
        row.identity.chatId === identity.chatId &&
        row.identity.ownerUserId === identity.ownerUserId &&
        row.anchorRemovedAt !== undefined,
    ) ?? false
  );
}

/**
 * Whether the thread `chatId` of `ownerUserId` started from a message since
 * removed from its bot's chat, read by owner and chat for the epic session of
 * `epicId`: for a chat the task's chat table does not hold as the viewer's
 * thread. `false` without that session and for an owner nobody knows.
 *
 * Read only from the current answers that describe that chat: the task's
 * chat references, or the task's cloud chat list, whose slot is keyed by the
 * viewer and the version it lists at. Nothing is remembered: a list version
 * that cannot state the field shows none until one that can answers, and a
 * chat the references drop follows the cloud list's answer until it is read
 * again.
 */
export function useEpicChatAnchorRemoved(
  epicId: string,
  ownerUserId: string | null,
  chatId: string,
): boolean {
  const handle = use(EpicSessionContext);
  const store =
    handle !== null && handle.epicId === epicId ? handle.store : null;
  const key =
    ownerUserId === null || ownerUserId.length === 0
      ? null
      : chatRecordKey(ownerUserId, chatId);
  const subscribe = useCallback(
    (onChange: () => void) =>
      store === null ? () => undefined : store.subscribe(onChange),
    [store],
  );
  const readReferences = useCallback((): boolean => {
    if (store === null || key === null) return false;
    const refs = store.getState().chatRecordRefs.byKey;
    return Object.hasOwn(refs, key) && refs[key].anchorRemovedAt !== undefined;
  }, [store, key]);
  const references = useSyncExternalStore(
    subscribe,
    readReferences,
    readReferences,
  );
  const client = useEpicSessionHostClient();
  // The same cached read the side list and the task panel make.
  const list = useCloudChatList({
    client,
    taskId: epicId,
    enabled: store !== null && epicId.length > 0 && ownerUserId !== null,
  });
  if (store === null || ownerUserId === null) return false;
  return (
    references ||
    cloudRowStates(list.data?.chats, { taskId: epicId, ownerUserId, chatId })
  );
}
