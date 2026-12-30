import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { uniteTaskChats } from "@/lib/chats/compose-task-chat-list";
import { useEnvironmentArmChatState } from "@/hooks/environment/use-environment-arms";
import {
  filterDeletedCloudChats,
  useCloudChatDeletions,
} from "@/lib/chats/cloud-chat-deletions";
import type { BotListStatus } from "./task-rail-context";
import { createContext, useMemo } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
  useCloudChatList,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";
import { changedRows } from "@/stores/epics/open-epic/runtime/changed-rows";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  useMaybeEpicStore,
  useMaybeEpicStoreWhen,
} from "@/hooks/use-epic-store";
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
  const recorded = useRecordedChatKeys(epicId);
  return useMemo(
    () => (rows === undefined ? [] : teammateTaskBots(rows, recorded)),
    [recorded, rows],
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

function sameChatsByRecordKey(left: ChatsSlice, right: ChatsSlice): boolean {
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
      read !== null && sameChatsByRecordKey(read.chats, chats)
        ? read.keys
        : recordedChatKeys(taskId, chats);
    read = { chats, keys };
    return keys;
  };
}

/**
 * The same set until a chat is added or removed: a new title makes no new one.
 * With no task it follows no chats.
 */
function useRecordedChatKeys(taskId: string): ReadonlySet<string> {
  const select = useMemo(() => makeRecordedChatKeysReader(taskId), [taskId]);
  return useMaybeEpicStoreWhen(select, NO_KEYS, taskId.length > 0);
}

export function useTaskCloudChats(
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

/** Search sees the authorized records even when the list hides an archive. */
export const TaskSearchCloudChatsContext = createContext<
  ReadonlyArray<CloudChatSummaryV14>
>([]);

/**
 * What a reader that waits for one source of the list has of it. `settled`
 * includes a source nobody is asking, which brings no rows.
 */
type SourceAnswer = "settled" | "waiting" | "unreadable";

function sourceAnswer(source: {
  readonly awaited: boolean;
  readonly troubled: boolean;
}): SourceAnswer {
  if (source.troubled) return "unreadable";
  return source.awaited ? "waiting" : "settled";
}

/** A read that is not running, as with no computer to ask, is not awaited. */
function cloudListAnswer(
  query: Pick<UseQueryResult, "isLoading" | "isError" | "failureCount">,
  legacy: boolean,
): SourceAnswer {
  return sourceAnswer({
    awaited: query.isLoading,
    troubled: legacy
      ? false
      : query.isError || (query.isLoading && query.failureCount > 0),
  });
}

function teamStreamAnswer(team: {
  readonly settled: boolean;
  readonly interrupted?: boolean;
  readonly discoveryFailed: boolean;
}): SourceAnswer {
  return sourceAnswer({
    awaited: !team.settled,
    troubled:
      team.discoveryFailed || (!team.settled && team.interrupted === true),
  });
}

// A missing answer is different from an empty list. Read the rows and
// their status together, including the independently arriving team arm.
export function useRailTeammates(
  epicId: string,
  opening: { readonly hostId: string | null; readonly id: string } | undefined,
) {
  const client = useEpicSessionHostClient();
  const authorized = useCloudChatHasCloudAuthorization();
  // The pool serves listCloudChats only for drafts. For a task its
  // listChatRecords snapshot already includes the visible collaborators.
  const pool = useEpicSessionHostId() === POOL_HOST_ID;
  const viewer = useCloudChatViewerId();
  const poolRows = useMaybeEpicStore(
    (s) =>
      pool &&
      s.epicId === epicId &&
      viewer.length > 0 &&
      s.poolChatList?.viewerUserId === viewer &&
      !s.chatRecordListFailed
        ? s.poolChatList.chats
        : null,
    null,
  );
  const poolFailed = useMaybeEpicStore(
    (s) => pool && s.epicId === epicId && s.chatRecordListFailed,
    false,
  );
  const query = useCloudChatList({
    client,
    taskId: epicId,
    enabled: !pool && epicId.length > 0,
  });
  const team = useEnvironmentArmChatState(epicId);
  const deletions = useCloudChatDeletions();
  const keys = useRecordedChatKeys(epicId);
  // A team computer can publish the new task's bot before its own record.
  // Its threads belong under the opening row until the record takes over.
  const recorded = useMemo(() => {
    if (!opening?.hostId) return keys;
    return new Set(keys).add(chatOnHostKey(opening.hostId, opening.id));
  }, [keys, opening]);
  const legacy = query.error?.code === "E_HOST_UNSUPPORTED";
  const failed =
    !authorized || team.discoveryFailed || (!pool && query.isError && !legacy);
  let status: BotListStatus = "pending";
  if (failed) status = "failed";
  else if (
    team.settled &&
    (pool ? poolRows !== null : query.isSuccess || legacy)
  )
    status = "complete";
  const list = pool
    ? sourceAnswer({ awaited: poolRows === null, troubled: poolFailed })
    : cloudListAnswer(query, legacy);
  const teamStream = teamStreamAnswer(team);
  // A disabled query or a refused refresh can retain the previous data.
  // The team arm is separately authorized and can answer before the viewer.
  const rows = useMemo(() => {
    if (!authorized) return [];
    if (pool)
      return filterDeletedCloudChats(
        uniteTaskChats(poolRows ?? [], team.chats),
        deletions,
      );
    if (query.isSuccess) return query.data.chats;
    return filterDeletedCloudChats(team.chats, deletions);
  }, [
    authorized,
    pool,
    poolRows,
    query.isSuccess,
    query.data,
    team.chats,
    deletions,
  ]);
  const bots = useMemo(
    () => teammateTaskBots(rows, recorded),
    [rows, recorded],
  );
  const threads = useMemo(
    () => teammateThreadsOfOwnBots(rows, recorded),
    [rows, recorded],
  );
  return { bots, threads, status, rows, list, teamStream };
}
