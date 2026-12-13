import {
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  LIST_CLOUD_CHATS_ANCHOR_REMOVED_MINOR,
  type CloudChatSummaryV14,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  getNegotiatedHostMethodVersion,
  subscribeNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";

/** Whether `hostId`'s cloud chat list can state a thread's removed start. */
function cloudChatListStatesAnchorRemoved(hostId: string | null): boolean {
  if (hostId === null) return false;
  const version = getNegotiatedHostMethodVersion(hostId, "epic.listCloudChats");
  if (version === null) return false;
  return (
    version.major > 1 ||
    (version.major === 1 &&
      version.minor >= LIST_CLOUD_CHATS_ANCHOR_REMOVED_MINOR)
  );
}

/**
 * What the task's chat references say of one owner's chat: `stated` when the
 * entry carries the removed start, `listed` when it is there without it,
 * `absent` when the references hold no entry, `none` with no session for the
 * task.
 */
type ReferenceState = "stated" | "listed" | "absent" | "none";

/** What the cloud chat list's current answer says of one owner's chat. */
type CloudRowState = "stated" | "listed" | "unlisted" | "unanswered";

function cloudRowState(
  rows: ReadonlyArray<CloudChatSummaryV14> | undefined,
  identity: {
    readonly taskId: string;
    readonly ownerUserId: string | null;
    readonly chatId: string;
  },
): CloudRowState {
  if (rows === undefined || identity.ownerUserId === null) return "unanswered";
  const row = rows.find(
    (candidate) =>
      candidate.identity.taskId === identity.taskId &&
      candidate.identity.chatId === identity.chatId &&
      candidate.identity.ownerUserId === identity.ownerUserId,
  );
  if (row === undefined) return "unlisted";
  return row.anchorRemovedAt === undefined ? "listed" : "stated";
}

/**
 * Whether the thread `chatId` of `ownerUserId` started from a message since
 * removed from its bot's chat, read by owner and chat: for a chat the task's
 * chat table does not hold as the viewer's thread.
 *
 * Two sources, both read only under the epic session for `epicId`:
 *
 * - the task's chat references, which every list answer restates and which
 *   drop the chat when it is removed, leaves the viewer's sight or the account
 *   changes;
 * - the task's cloud chat list, the only source for a chat no list here
 *   serves. That list is not polled, so once the references lose this chat
 *   the answer held then stops counting, and the list is asked again. A positive answer stands until a newer
 *   answer no longer lists the chat: a row without the field (an older host's
 *   list) says nothing.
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
  const readReferences = useCallback((): ReferenceState => {
    if (store === null || key === null) return "none";
    const refs = store.getState().chatRecordRefs.byKey;
    if (!Object.hasOwn(refs, key)) return "absent";
    return refs[key].anchorRemovedAt === undefined ? "listed" : "stated";
  }, [store, key]);
  const references = useSyncExternalStore(
    subscribe,
    readReferences,
    readReferences,
  );

  const sessionHostId = useEpicSessionHostId();
  const readListStates = useCallback(
    () => cloudChatListStatesAnchorRemoved(sessionHostId),
    [sessionHostId],
  );
  const listStates = useSyncExternalStore(
    subscribeNegotiatedManifests,
    readListStates,
    readListStates,
  );
  const client = useEpicSessionHostClient();
  // The same cached read the side list and the task panel make.
  const list = useCloudChatList({
    client,
    taskId: epicId,
    enabled: store !== null && epicId.length > 0 && ownerUserId !== null,
  });
  const { refetch, dataUpdatedAt } = list;
  const cloud = cloudRowState(list.data?.chats, {
    taskId: epicId,
    ownerUserId,
    chatId,
  });

  // The cloud answer held when the references last lost this chat: it, and
  // any answer no newer, may describe a chat since removed or hidden.
  const [fencedAt, setFencedAt] = useState<number | null>(null);
  const heldAnswerAt = useRef(dataUpdatedAt);
  const previousReferences = useRef(references);
  useEffect(() => {
    const previous = previousReferences.current;
    previousReferences.current = references;
    if (
      (previous === "stated" || previous === "listed") &&
      references === "absent"
    ) {
      setFencedAt(heldAnswerAt.current);
      void refetch({ cancelRefetch: false });
    }
  }, [references, refetch]);
  // After the fence above, so a loss and a new answer in one commit fence the
  // answer held before it.
  useEffect(() => {
    heldAnswerAt.current = dataUpdatedAt;
  }, [dataUpdatedAt]);
  // A list the session's host has just begun to state the field on is read
  // again, so rows fetched before it did are not taken as its answer.
  const previousListStates = useRef(listStates);
  useEffect(() => {
    const previous = previousListStates.current;
    previousListStates.current = listStates;
    if (listStates && !previous) void refetch({ cancelRefetch: false });
  }, [listStates, refetch]);

  const viewerUserId = useAuthStore((state) => state.profile?.userId ?? null);
  const fresh = fencedAt === null || dataUpdatedAt > fencedAt;
  const [cloudStated, setCloudStated] = useState(false);
  // Another viewer or chat starts from nothing.
  useEffect(() => {
    setCloudStated(false);
    setFencedAt(null);
  }, [viewerUserId, epicId, ownerUserId, chatId]);
  useEffect(() => {
    if (!fresh) {
      setCloudStated(false);
      return;
    }
    if (cloud === "stated") setCloudStated(true);
    if (cloud === "unlisted") setCloudStated(false);
  }, [cloud, fresh]);

  if (store === null) return false;
  if (references === "stated") return true;
  return fresh && (cloudStated || cloud === "stated");
}
