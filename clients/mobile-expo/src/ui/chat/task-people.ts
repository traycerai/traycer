import { useEffect, useMemo, useState } from "react";
import type { EpicCollaboratorView } from "@/hooks/epics/use-epic-collaborators-query";
import { projectCollaborators } from "@/hooks/epics/use-epic-collaborators-query";
import {
  NO_EXCHANGE_PEERS,
  type CourierExchangePeers,
} from "@/components/courier/courier-bot-exchanges";
import { workerActivity } from "@/components/courier/courier-worker-lists";
import { threadListedUnderBot } from "@/components/task-bots/chat-authority";
import { chatRow, threadParentId } from "@/components/task-bots/chat-rows";
import { chatWorkerRows } from "@/components/task-bots/task-panel/task-bots-model";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import {
  chatTitleKindIn,
  type TaskChatCensusState,
} from "@/lib/bots-in-tasks/task-chat-census";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import type { Chat, ComputerClient } from "../../client";
import type { Readable } from "../../live/directory/plane";
import { openTask, type TaskLive } from "../../live/directory/task";
import { useReadable } from "../../live/directory/use-readable";
import { read } from "../resources/read";

const NOBODY: readonly EpicCollaboratorView[] = [];
const NO_TASK: Readable<TaskLive | null> = {
  get: () => null,
  subscribe: () => () => undefined,
};

/** The people the task is shared with, read once somebody else has written. */
export function useCollaborators(
  computer: ComputerClient,
  taskId: string,
  wanted: boolean,
): readonly EpicCollaboratorView[] {
  const [people, setPeople] = useState(NOBODY);
  const { remote } = computer;
  useEffect(() => {
    if (!wanted || remote === null) return;
    let current = true;
    read(remote, "epic.listCollaborators", { epicId: taskId }).then(
      ({ collaborators }) => {
        if (current) setPeople(projectCollaborators(collaborators).flatRows);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [remote, taskId, wanted]);
  return people;
}

export interface TaskPeople {
  /** What each chat of the task is called, by chat id. */
  readonly names: ReadonlyMap<string, string>;
  readonly peers: CourierExchangePeers;
  readonly kindOf: (chatId: string) => ChatTitleKind;
  /** This chat's own record of the conversation from before bots in tasks. */
  readonly oldHistory: ChatOldHistory | null;
  /** Whether the task says this chat is a bot's, a thread or a worker's. */
  readonly labelled: boolean;
  /** When this chat last changed, `null` for a copy and before it is known. */
  readonly updatedAt: number | null;
}

/** The task's other chats, as the messages of one of them name them. */
export function useTaskPeople(
  computer: ComputerClient,
  taskId: string,
  own: string,
): TaskPeople {
  const task = useReadable<TaskLive | null>(
    computer.remote === null ? NO_TASK : openTask(computer, taskId),
  );
  const sample = useSampleChats(computer, taskId);
  const census = task?.census ?? null;
  const rows = task?.rows ?? sample;
  const named = JSON.stringify(rows.map(({ id, title }) => [id, title]));
  const names = useMemo(() => {
    const entries: [string, string][] = JSON.parse(named);
    return new Map(entries.filter(([, title]) => title.trim() !== ""));
  }, [named]);
  const lined = useMemo(
    () => (census === null ? "[]" : JSON.stringify(exchangePeers(census, own))),
    [census, own],
  );
  const peers = useMemo<CourierExchangePeers>(() => {
    const entries: [string, string][] = JSON.parse(lined);
    return entries.length === 0 ? NO_EXCHANGE_PEERS : new Map(entries);
  }, [lined]);
  const record = census === null ? null : chatRow(census.chats.byId, own);
  const updatedAt = record?.updatedAt ?? null;
  const shared = task?.cloudChats.find(
    ({ identity }) => identity.chatId === own,
  );
  const oldHistory = record?.oldHistory ?? shared?.oldHistory ?? null;
  const labelled = [record, shared].some(
    (chat) => chat?.chatKind !== undefined || chat?.threadOf !== undefined,
  );
  return useMemo(
    () => ({
      names,
      peers,
      updatedAt,
      oldHistory,
      labelled,
      kindOf: (chatId) =>
        census === null ? "chat" : chatTitleKindIn(census, chatId),
    }),
    [census, labelled, names, oldHistory, peers, updatedAt],
  );
}

const KINDS = {
  bot: "bot",
  thread: "thread",
  agent: "worker",
  chat: undefined,
} as const;

/** The task's chats that are not archived, live. */
export function useTaskChats(
  computer: ComputerClient,
  taskId: string,
): readonly Chat[] {
  const task = useReadable<TaskLive | null>(
    computer.remote === null ? NO_TASK : openTask(computer, taskId),
  );
  const sample = useSampleChats(computer, taskId);
  const rows = task?.rows;
  const census = task?.census;
  return useMemo(
    () =>
      rows === undefined || census === undefined
        ? sample
        : rows
            .filter(({ archivedAt }) => archivedAt === null)
            .map((row): Chat => ({
              id: row.id,
              title: row.title,
              kind: KINDS[chatTitleKindIn(census, row.id)],
              parentId: row.parentId,
              threadOf: row.threadOf,
              appearance: row.appearance,
              createdAt: row.createdAt,
              updatedAt: row.updatedAt,
            })),
    [census, rows, sample],
  );
}

/** How many of this chat's own workers are at work now. */
export function useWorkingWorkers(
  computer: ComputerClient,
  taskId: string,
  chatId: string,
): number {
  const task = useReadable<TaskLive | null>(
    computer.remote === null ? NO_TASK : openTask(computer, taskId),
  );
  const rows = task?.rows;
  const unchecked = task?.uncheckedChatIds;
  const workers = useMemo(
    () =>
      rows === undefined || unchecked === undefined
        ? []
        : chatWorkerRows({ chatId, chats: rows, uncheckedChatIds: unchecked }),
    [chatId, rows, unchecked],
  );
  return task === null
    ? 0
    : workers.filter(({ id }) => workerActivity(task.activity, id) !== null)
        .length;
}

const NO_CHATS: readonly Chat[] = [];

function useSampleChats(
  computer: ComputerClient,
  taskId: string,
): readonly Chat[] {
  const [chats, setChats] = useState(NO_CHATS);
  useEffect(() => {
    if (computer.remote !== null) return;
    let current = true;
    void computer.chats(taskId).then((next) => {
      if (current) setChats(next);
    });
    return () => {
      current = false;
    };
  }, [computer, taskId]);
  return chats;
}

/**
 * The bots and threads whose messages this conversation draws as lines, each
 * with the chat its line names: a thread of another bot reads as that bot.
 */
export function exchangePeers(
  census: TaskChatCensusState,
  own: string,
): readonly (readonly [string, string])[] {
  const ownBot = botOf(census, own);
  if (ownBot === null) return [];
  return census.chats.allIds.flatMap((id) => {
    const bot = id === own ? null : botOf(census, id);
    if (bot === null || chatTitleKindIn(census, bot) !== "bot") return [];
    return [[id, bot === ownBot ? id : bot] as const];
  });
}

/** A bot's own id, the bot a thread is listed under, or null for the rest. */
function botOf(census: TaskChatCensusState, id: string): string | null {
  const kind = chatTitleKindIn(census, id);
  if (kind === "bot") return id;
  if (kind !== "thread") return null;
  const thread = chatRow(census.chats.byId, id);
  const botId = threadParentId(thread);
  const bot = botId === null ? null : chatRow(census.chats.byId, botId);
  if (thread === null || bot === null) return null;
  const { hostId, userId } = thread;
  return threadListedUnderBot({ threadOf: botId, hostId, userId }, bot)
    ? bot.id
    : null;
}
