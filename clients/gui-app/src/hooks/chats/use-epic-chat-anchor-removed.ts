import {
  use,
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import type { StoreApi } from "zustand";
import {
  LIST_CLOUD_CHATS_ANCHOR_REMOVED_MINOR,
  type CloudChatSummaryV14,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  getNegotiatedHostMethodVersion,
  subscribeNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  useCloudChatList,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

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
 * `lost` when the references held it for this viewer and dropped it, `absent`
 * when they never held it, `none` with no session for the task.
 */
type ReferenceState = "stated" | "listed" | "lost" | "absent" | "none";

/** What the cloud chat list's current answer says of one owner's chat. */
type CloudRowState = "stated" | "listed" | "unlisted" | "unanswered";

function cloudRowState(
  rows: ReadonlyArray<CloudChatSummaryV14> | undefined,
  identity: {
    readonly taskId: string;
    readonly ownerUserId: string;
    readonly chatId: string;
  },
): CloudRowState {
  if (rows === undefined) return "unanswered";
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
 * The removed starts a session's cloud list has stated, per viewer and chat
 * record key: kept while the chat stays listed, since a row that does not
 * state the field (an older host's list) says nothing, and dropped once a
 * list answer no longer lists the chat.
 */
const cloudStatedBySession = new WeakMap<
  StoreApi<OpenEpicState>,
  Set<string>
>();

function cloudStated(store: StoreApi<OpenEpicState>): Set<string> {
  const held = cloudStatedBySession.get(store);
  if (held !== undefined) return held;
  const created = new Set<string>();
  cloudStatedBySession.set(store, created);
  return created;
}

/**
 * Whether the thread `chatId` of `ownerUserId` started from a message since
 * removed from its bot's chat, read by owner and chat for the epic session of
 * `epicId`: for a chat the task's chat table does not hold as the viewer's
 * thread. `false` without that session and for an owner nobody knows.
 *
 * The task's chat references decide for every chat they hold, and for every
 * chat they held for this viewer and dropped (removed, or out of sight): no
 * cloud answer speaks for those. The task's cloud chat list decides only for
 * a chat no list here has served, and only by the answer it holds now; a
 * removed start it stated stays while the chat stays listed there.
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
    const refs = store.getState().chatRecordRefs;
    if (Object.hasOwn(refs.byKey, key)) {
      return refs.byKey[key].anchorRemovedAt === undefined
        ? "listed"
        : "stated";
    }
    return Object.hasOwn(refs.lost, key) ? "lost" : "absent";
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
  const viewerUserId = useCloudChatViewerId();
  const client = useEpicSessionHostClient();
  // The same cached read the side list and the task panel make.
  const list = useCloudChatList({
    client,
    taskId: epicId,
    enabled: store !== null && epicId.length > 0 && ownerUserId !== null,
  });
  const { refetch } = list;
  // A list the session's host has just begun to state the field on is read
  // again, so rows fetched before it did are not taken as its answer.
  const previousListStates = useRef(listStates);
  useEffect(() => {
    const previous = previousListStates.current;
    previousListStates.current = listStates;
    if (listStates && !previous) void refetch({ cancelRefetch: false });
  }, [listStates, refetch]);

  const cloud =
    ownerUserId === null
      ? "unanswered"
      : cloudRowState(list.data?.chats, {
          taskId: epicId,
          ownerUserId,
          chatId,
        });
  const cloudKey = key === null ? null : `${viewerUserId}\u0000${key}`;
  const cloudSpeaks = references === "absent";
  // Kept for this session and viewer, outside any one tile.
  useEffect(() => {
    if (store === null || cloudKey === null || !cloudSpeaks) return;
    if (cloud === "stated") cloudStated(store).add(cloudKey);
    if (cloud === "unlisted") cloudStated(store).delete(cloudKey);
  }, [cloud, cloudKey, cloudSpeaks, store]);

  if (store === null || cloudKey === null) return false;
  if (references === "stated") return true;
  if (!cloudSpeaks) return false;
  if (cloud === "stated") return true;
  if (cloud === "unlisted") return false;
  return cloudStated(store).has(cloudKey);
}
