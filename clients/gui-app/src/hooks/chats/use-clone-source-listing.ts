import { useCallback, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";

interface CloneSourceIdentity {
  readonly epicId: string;
  readonly chatId: string;
  readonly sourceHostId: string;
  readonly sourceOwnerUserId: string | null;
}

function ownedSourceRow(
  chats: ChatsSlice,
  source: CloneSourceIdentity,
): ChatProjection | null {
  if (!Object.hasOwn(chats.byId, source.chatId)) return null;
  const row = chats.byId[source.chatId];
  return row.id === source.chatId && row.userId === source.sourceOwnerUserId
    ? row
    : null;
}

/** The displayed projection can be a namesake of the opened source. */
export function useCloneSourceProjection(
  source: CloneSourceIdentity,
): ChatProjection | null {
  const handle = useMaybeOpenEpicHandle();
  return useMaybeEpicStore(
    useShallow((state) => {
      if (handle?.epicId !== source.epicId || !source.sourceOwnerUserId)
        return null;
      // The union can carry settings from a separate doc entry under this id.
      // Qualify the entry itself. A hostless one belongs to its serving replica.
      const doc = ownedSourceRow(state.docChats, source);
      const documentHostId = doc?.hostId ?? getEpicSessionHandleHostId(handle);
      const sourceDoc = documentHostId === source.sourceHostId ? doc : null;
      const record = ownedSourceRow(state.chats, source);
      if (record?.hostId !== source.sourceHostId) return sourceDoc;
      const settings = sourceDoc?.settings ?? null;
      return record.settings === settings ? record : { ...record, settings };
    }),
    null,
  );
}

export function verifiedPublishedCloneSource(
  source: CloneSourceIdentity,
  published: CloudChatSummary | null,
): CloudChatSummary | null {
  return source.sourceOwnerUserId &&
    published?.identity.taskId === source.epicId &&
    published.identity.chatId === source.chatId &&
    published.ownerHostId === source.sourceHostId &&
    published.identity.ownerUserId === source.sourceOwnerUserId
    ? published
    : null;
}

/** Read only a listing already admitted for this task and source identity. */
export function useCloneSourceListing(
  input: CloneSourceIdentity & {
    readonly published: CloudChatSummary | null;
  },
): { readonly harnessSummary: string; readonly published: boolean } | null {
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
  if (listed !== null) return { harnessSummary: listed, published: false };
  const publishedHarness = verifiedPublishedCloneSource(
    input,
    published,
  )?.runSettingsSummary;
  return publishedHarness
    ? { harnessSummary: publishedHarness, published: true }
    : null;
}
