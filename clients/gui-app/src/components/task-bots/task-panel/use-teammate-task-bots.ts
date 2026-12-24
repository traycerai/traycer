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
import { heldParentKindIn } from "./cloud-chat-roles";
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
  const held = useHeldParentKindChats();
  const recorded = useRecordedChatKeys(epicId);
  return useMemo(
    () =>
      rows === undefined
        ? []
        : teammateTaskBots(
            rows,
            { heldParentKind: heldParentKindIn(held) },
            recorded,
          ),
    [held, recorded, rows],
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

/** What {@link heldParentKindIn} reads of a chat's record. */
function sameHeldParentKind(
  left: ChatProjection,
  right: ChatProjection,
): boolean {
  return left.userId === right.userId && left.parentKind === right.parentKind;
}

/** Whether both hold the same chats, each alike by `same`. */
function sameChats(
  left: ChatsSlice,
  right: ChatsSlice,
  same: (left: ChatProjection, right: ChatProjection) => boolean,
): boolean {
  const changed = changedRows(left.byId, right.byId);
  const ids = changed ?? Object.keys(right.byId);
  return (
    (changed !== null || Object.keys(left.byId).length === ids.length) &&
    ids.every(
      (id) =>
        Object.hasOwn(left.byId, id) &&
        (left.byId[id] === right.byId[id] ||
          same(left.byId[id], right.byId[id])),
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
      read !== null && sameChats(read.chats, chats, sameRecordKeys)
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

/**
 * The task's chats as {@link heldParentKindIn} reads them: the same slice until
 * a chat is added or removed or one's owner or parent kind changes, so a new
 * title builds no new list.
 */
function makeHeldParentKindChatsReader(): (state: OpenEpicState) => ChatsSlice {
  let read: { readonly chats: ChatsSlice; readonly held: ChatsSlice } | null =
    null;
  return ({ chats }) => {
    if (read?.chats === chats) return read.held;
    const held =
      read !== null && sameChats(read.chats, chats, sameHeldParentKind)
        ? read.held
        : chats;
    read = { chats, held };
    return held;
  };
}

function useHeldParentKindChats(): ChatsSlice {
  const select = useMemo(() => makeHeldParentKindChatsReader(), []);
  return useMaybeEpicStore(select, EMPTY_PROJECTED_SLICES.chats);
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
 * The open task's teammates' bots, given by the panel to its Bots list.
 * Empty where no panel gives it.
 */
export const TeammateTaskBotsContext = createContext<
  ReadonlyArray<TeammateTaskBot>
>([]);

/** Given beside {@link TeammateTaskBotsContext}; empty where no panel gives it. */
export const TeammateThreadsOfOwnBotsContext =
  createContext<ThreadsOfOwnBots>(NO_THREADS);
