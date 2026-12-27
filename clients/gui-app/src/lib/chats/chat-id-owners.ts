import { useCallback, useSyncExternalStore } from "react";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { useEnvironmentArmChats } from "@/hooks/environment/use-environment-arms";
import { cloudChatViewerIdSnapshot } from "@/lib/chats/cloud-chat-list-cache";
import {
  matchesCloudChatTaskQueryKey,
  readCachedCloudChatsForTask,
} from "@/lib/chats/chat-tab-ownership";
import {
  ownersOfChatTab,
  subscribeKnownChatTileOwners,
} from "@/lib/chats/known-chat-tile-owner";
import { queryClient } from "@/lib/query-client";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  isPublishedChatTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/** A chat's id in its task, which says nothing of whose chat it is. */
interface ChatIdInTask {
  readonly epicId: string;
  readonly chatId: string;
}

/** What tells of the task's chats beside this window's tabs and cloud list. */
interface TaskChatSources {
  /** The task's store, `null` while it is not open. */
  readonly task: OpenEpicStoreHandle["store"] | null;
  /** The rows of its team environments. */
  readonly armChats: readonly CloudChatSummary[];
}

function ownersOfTile(
  tile: EpicCanvasTileRef | undefined,
  { epicId, chatId }: ChatIdInTask,
): readonly string[] {
  if (tile === undefined) return [];
  if (isPublishedChatTileRef(tile)) {
    return tile.taskId === epicId &&
      (tile.chatId === chatId || tile.firstChatId === chatId)
      ? [tile.ownerUserId]
      : [];
  }
  if (tile.type !== "chat" || tile.id !== chatId) return [];
  const { hostId, instanceId, ownerUserId } = tile;
  return ownersOfChatTab({ epicId, chatId, hostId, instanceId, ownerUserId });
}

function ownersInTabs(chat: ChatIdInTask): readonly string[] {
  const { tabsById, canvasByTabId } = useEpicCanvasStore.getState();
  return Object.values(tabsById).flatMap((tab) =>
    tab?.epicId === chat.epicId
      ? Object.values(
          canvasByTabId[tab.tabId]?.tilesByInstanceId ?? {},
        ).flatMap((tile) => ownersOfTile(tile, chat))
      : [],
  );
}

/**
 * Whether this window knows chats of several people under one id of a task, by
 * its tabs, open copies, cloud rows and records. What the server says of the id
 * alone can then be of any of them.
 */
export function severalOwnersKnown(
  chat: ChatIdInTask,
  { task, armChats }: TaskChatSources,
): boolean {
  const { epicId, chatId } = chat;
  const rows = [
    ...(readCachedCloudChatsForTask(queryClient, epicId, null) ?? []),
    ...armChats,
  ];
  const refs = Object.values(task?.getState().chatRecordRefs.byKey ?? {});
  const owners = new Set([
    ...ownersInTabs(chat),
    ...rows
      .filter(({ identity }) => identity.chatId === chatId)
      .map(({ identity }) => identity.ownerUserId),
    ...refs
      .filter((ref) => ref.chatId === chatId)
      .map((ref) => ref.ownerUserId),
  ]);
  return owners.size > 1;
}

function subscribeKnownOwners(
  epicId: string,
  task: OpenEpicStoreHandle["store"] | null,
  onChange: () => void,
): () => void {
  const cache = queryClient.getQueryCache();
  const stops = [
    subscribeKnownChatTileOwners(onChange),
    useEpicCanvasStore.subscribe((state, previous) => {
      if (state.canvasByTabId !== previous.canvasByTabId) onChange();
    }),
    cache.subscribe((event) => {
      if (event.type !== "updated") return;
      const query = cache.get(event.query.queryHash);
      if (
        query !== undefined &&
        matchesCloudChatTaskQueryKey(
          query.queryKey,
          epicId,
          cloudChatViewerIdSnapshot(),
        )
      )
        onChange();
    }),
    task?.subscribe((state, previous) => {
      if (state.chatRecordRefs !== previous.chatRecordRefs) onChange();
    }),
  ];
  return () => {
    for (const stop of stops) stop?.();
  };
}

/** {@link severalOwnersKnown}, re-read on every change while it is `asked`. */
export function useSeveralOwnersKnown(
  { epicId, chatId }: ChatIdInTask,
  task: OpenEpicStoreHandle["store"] | null,
  asked: boolean,
): boolean {
  const armChats = useEnvironmentArmChats(asked ? epicId : "");
  const subscribe = useCallback(
    (onChange: () => void): (() => void) =>
      asked ? subscribeKnownOwners(epicId, task, onChange) : () => undefined,
    [asked, epicId, task],
  );
  const read = () =>
    asked && severalOwnersKnown({ epicId, chatId }, { task, armChats });
  return useSyncExternalStore(subscribe, read, read);
}
