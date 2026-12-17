import { useCallback, useSyncExternalStore } from "react";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";

/** Read only a listing already admitted for this task and source identity. */
export function useCloneSourceListing(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly sourceHostId: string;
  readonly sourceOwnerUserId: string | null;
  readonly published: CloudChatSummary | null;
}): string | null {
  const { epicId, chatId, sourceHostId, sourceOwnerUserId, published } = input;
  const handle = useMaybeOpenEpicHandle();
  const store = handle?.epicId === epicId ? handle.store : null;
  const key = sourceOwnerUserId
    ? chatRecordKey(sourceOwnerUserId, chatId)
    : null;
  const subscribe = useCallback(
    (onChange: () => void) => store?.subscribe(onChange) ?? (() => undefined),
    [store],
  );
  const getSnapshot = useCallback((): string | null => {
    if (store === null || key === null) return null;
    const refs = store.getState().chatRecordRefs.byKey;
    const ref = Object.hasOwn(refs, key) ? refs[key] : undefined;
    return ref?.hostId === sourceHostId && !ref.pendingMove
      ? ref.runSettingsSummary
      : null;
  }, [store, key, sourceHostId]);
  const listed = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  if (listed !== null) return listed;
  return sourceOwnerUserId &&
    published?.identity.taskId === epicId &&
    published.identity.chatId === chatId &&
    published.ownerHostId === sourceHostId &&
    published.identity.ownerUserId === sourceOwnerUserId
    ? published.runSettingsSummary
    : null;
}
