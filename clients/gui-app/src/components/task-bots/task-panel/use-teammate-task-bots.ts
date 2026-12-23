import { createContext, useMemo } from "react";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { EMPTY_PROJECTED_SLICES } from "@/stores/epics/open-epic/types";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";
import { changedRows } from "@/stores/epics/open-epic/runtime/changed-rows";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import {
  chatOnHostKey,
  teammateTaskBots,
  teammateThreadsOfOwnBots,
  type TeammateTaskBot,
} from "./teammate-task-chats";

/**
 * The open task's teammates' bots, from the same cloud chat list the side
 * list shows them from (one cached read, no request of its own). Empty while
 * the list has not answered and when the session's host cannot serve it.
 */
export function useTeammateTaskBots(
  epicId: string,
): ReadonlyArray<TeammateTaskBot> {
  const rows = useTaskCloudChats(epicId);
  const artifactIds = useTaskArtifactIds();
  const recorded = useRecordedChatKeys(epicId);
  return useMemo(
    () =>
      rows === undefined
        ? []
        : teammateTaskBots(rows, { artifactIds }, recorded),
    [artifactIds, recorded, rows],
  );
}

/** Teammates' threads of the person's own bots, by the bot's chat id. */
export type ThreadsOfOwnBots = ReadonlyMap<
  string,
  ReadonlyArray<CloudChatSummaryV14>
>;

const NO_THREADS: ThreadsOfOwnBots = new Map();

/** The teammates' threads that go under the person's own bots, from the same list. */
export function useTeammateThreadsOfOwnBots(epicId: string): ThreadsOfOwnBots {
  const rows = useTaskCloudChats(epicId);
  const recorded = useRecordedChatKeys(epicId);
  return useMemo(
    () =>
      rows === undefined
        ? NO_THREADS
        : teammateThreadsOfOwnBots(rows, recorded),
    [recorded, rows],
  );
}

const NO_KEYS: ReadonlySet<string> = new Set();

/** What the keys of a chat's record are made of. */
function sameRecordKeys(left: ChatProjection, right: ChatProjection): boolean {
  return left.userId === right.userId && left.hostId === right.hostId;
}

/** Whether both hold the same chats, with the same keys. */
function sameRecordedChats(left: ChatsSlice, right: ChatsSlice): boolean {
  const changed = changedRows(left.byId, right.byId);
  const ids = changed ?? Object.keys(right.byId);
  return (
    (changed !== null || Object.keys(left.byId).length === ids.length) &&
    ids.every(
      (id) =>
        Object.hasOwn(left.byId, id) &&
        (left.byId[id] === right.byId[id] ||
          sameRecordKeys(left.byId[id], right.byId[id])),
    )
  );
}

function recordedChatKeys(
  taskId: string,
  chats: ChatsSlice,
): ReadonlySet<string> {
  return new Set(
    Object.values(chats.byId).flatMap(({ id, userId, hostId }) => [
      ...(userId === null
        ? []
        : [cloudChatRowKey({ taskId, ownerUserId: userId, chatId: id })]),
      ...(hostId === null ? [] : [chatOnHostKey(hostId, id)]),
    ]),
  );
}

/**
 * Reads both keys of each of a task's records. The chats move many times a
 * minute and their keys hardly ever, so the chats are compared, not the keys.
 */
function makeRecordedChatKeysReader(
  taskId: string,
): (state: OpenEpicState) => ReadonlySet<string> {
  let read: {
    readonly chats: ChatsSlice;
    readonly keys: ReadonlySet<string>;
  } | null = null;
  return ({ chats }) => {
    if (read?.chats === chats) return read.keys;
    const keys =
      read !== null && sameRecordedChats(read.chats, chats)
        ? read.keys
        : recordedChatKeys(taskId, chats);
    read = { chats, keys };
    return keys;
  };
}

/** The same set until a chat is added or removed: a new title makes no new one. */
function useRecordedChatKeys(taskId: string): ReadonlySet<string> {
  const select = useMemo(() => makeRecordedChatKeysReader(taskId), [taskId]);
  return useMaybeEpicStore(select, NO_KEYS);
}

function useTaskCloudChats(
  epicId: string,
): ReadonlyArray<CloudChatSummaryV14> | undefined {
  const client = useEpicSessionHostClient();
  return useCloudChatList({
    client,
    taskId: epicId,
    enabled: epicId.length > 0,
  }).data?.chats;
}

/**
 * The open task's artifact ids, deleted ones included, changing only as
 * artifacts are added or removed; `null` until the task's snapshot has
 * loaded, while an empty list would say the task has none.
 */
export function useTaskArtifactIds(): ReadonlyArray<string> | null {
  const loaded = useMaybeEpicStore((state) => state.snapshotLoaded, false);
  const live = useMaybeEpicStore(
    (state) => state.artifacts.allIds,
    EMPTY_PROJECTED_SLICES.artifacts.allIds,
  );
  const deleted = useMaybeEpicStore(
    (state) => state.deletedArtifacts.allIds,
    EMPTY_PROJECTED_SLICES.deletedArtifacts.allIds,
  );
  return useMemo(
    () => (loaded ? [...live, ...deleted] : null),
    [deleted, live, loaded],
  );
}

/**
 * The open task's teammates' bots, given by the panel to its Bots list.
 * Empty where no panel gives it.
 */
export const TeammateTaskBotsContext = createContext<
  ReadonlyArray<TeammateTaskBot>
>([]);

/** Given beside {@link TeammateTaskBotsContext}; empty where no panel gives it. */
export const TeammateThreadsOfOwnBotsContext =
  createContext<ThreadsOfOwnBots>(NO_THREADS);
