import { createElement, use, useCallback, useMemo, useState } from "react";
import { CHAT_SEARCH_MAX_QUERY_CHARS } from "@traycer/protocol/host/chat-search/schemas";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import {
  CHAT_SEARCH_BODY_MIN_QUERY_CHARS,
  CHAT_SEARCH_DEBOUNCE_MS,
} from "@/lib/chat-search/chat-search-results";
import { useQueryClient } from "@tanstack/react-query";
import { invalidateCloudChatList } from "@/lib/chats/cloud-chat-list-cache";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import type { TaskBotSummary } from "./task-bots-model";
import {
  taskSearchIndex,
  taskSearchResults,
  type TaskSearchMessageHit,
} from "./task-bots-search-model";
import {
  WorkerStatusContext,
  WorkerInventoryContext,
} from "./panel-worker-context";
import { useTaskChatRowsWhen, useTaskCensusWhen } from "./use-task-bots";
import {
  TaskSearchCloudChatsContext,
  TeammateTaskBotsContext,
  TeammateThreadsOfOwnBotsContext,
} from "./use-teammate-task-bots";
import { BotListStatusContext } from "./task-rail-context";
import { TaskMessageReader, type SourceAnswer } from "./task-message-reader";

export interface TaskBotsMessageSearch {
  readonly loading: boolean;
  readonly more: (() => void) | null;
  readonly retry: (() => void) | null;
  readonly complete: boolean;
  readonly answered: boolean;
  readonly unsupported: boolean;
}

function interleave(answers: ReadonlyMap<string, SourceAnswer>) {
  const hits: TaskSearchMessageHit[] = [];
  const ranked = [...answers].sort(([a], [b]) => a.localeCompare(b));
  for (let rank = 0; ; rank++) {
    const before = hits.length;
    for (const [hostId, answer] of ranked) {
      const match = answer.page?.matches[rank];
      if (match) hits.push({ hostId, match, source: "own-words" });
    }
    if (before === hits.length) return hits;
  }
}

function useTitleBots(bots: readonly TaskBotSummary[]) {
  // A bot's activity summary can change while its title and role are identical.
  const [prior, setPrior] = useState(bots);
  const titleBots =
    prior.length === bots.length &&
    bots.every(
      (bot, i) =>
        bot.chat === prior[i].chat &&
        bot.ordinaryTeamChat === prior[i].ordinaryTeamChat,
    )
      ? prior
      : bots;
  if (titleBots !== prior) setPrior(titleBots);
  return titleBots;
}

function useSearchRows(showArchived: boolean) {
  const input = use(WorkerInventoryContext);
  const status = use(WorkerStatusContext);
  const liveRows = useTaskChatRowsWhen(status === null);
  const liveCensus = useTaskCensusWhen(status === null);
  const chats = status?.chats ?? liveRows;
  const census = status?.census ?? liveCensus;
  const workerOrder = status?.order ?? null;
  const workers = workerOrder === null ? null : workerOrder.index;
  // With workers enabled an activity change can reveal an archived title.
  const includeArchivedTitles = workers !== null || showArchived;
  return {
    chats,
    census,
    workers,
    workerOrder,
    includeArchivedTitles,
    awaitingWorkers: input === "pending",
    isCurrent: status?.isCurrent,
  };
}

/** Title matches are local. Each recorded computer owns its answer and paging. */
export function useTaskBotsSearch(input: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly query: string;
  readonly rawQuery: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly showArchived: boolean;
}) {
  const { epicId, sessionHostId, query, rawQuery, bots, showArchived } = input;
  const cache = useQueryClient();
  const viewer = useAuthStore(signedInUserId) ?? "";
  const {
    chats,
    census,
    workers,
    workerOrder,
    includeArchivedTitles,
    awaitingWorkers,
    isCurrent,
  } = useSearchRows(showArchived);
  const cloudChats = use(TaskSearchCloudChatsContext);
  const teammates = use(TeammateTaskBotsContext);
  const threadsOfOwnBots = use(TeammateThreadsOfOwnBotsContext);
  const discovery = use(BotListStatusContext);
  const titleBots = useTitleBots(bots);
  const index = useMemo(
    () =>
      taskSearchIndex({
        chats,
        census,
        bots: titleBots,
        teammates,
        cloudChats,
        threadsOfOwnBots,
        workers,
        includeArchivedTitles,
        viewer,
        epicId,
        sessionHostId,
      }),
    [
      chats,
      census,
      titleBots,
      teammates,
      cloudChats,
      threadsOfOwnBots,
      workers,
      includeArchivedTitles,
      viewer,
      epicId,
      sessionHostId,
    ],
  );
  const normalized = rawQuery.trim().slice(0, CHAT_SEARCH_MAX_QUERY_CHARS);
  const asked = useDebouncedValue(normalized, CHAT_SEARCH_DEBOUNCE_MS);
  const active =
    normalized.length >= CHAT_SEARCH_BODY_MIN_QUERY_CHARS && viewer !== "";
  const ready = active && asked === normalized;
  const key = JSON.stringify([epicId, sessionHostId, viewer, normalized]);
  const [entries, setEntries] = useState<ReadonlyMap<string, SourceAnswer>>(
    new Map(),
  );
  const publish = useCallback((hostId: string, value: SourceAnswer | null) => {
    setEntries((previous) => {
      const next = new Map(previous);
      if (value === null) next.delete(hostId);
      else next.set(hostId, value);
      return next;
    });
  }, []);
  const readers = ready
    ? [...index.hosts].map(([hostId, owners]) =>
        createElement(TaskMessageReader, {
          key: JSON.stringify([key, hostId]),
          epicId,
          hostId,
          personal: owners.includes(viewer),
          team: owners.some((id) => id.startsWith("env_")),
          viewer,
          query: asked,
          publish,
        }),
      )
    : [];
  const answers = ready ? entries : new Map<string, SourceAnswer>();
  const results = taskSearchResults(index, {
    workerOrder,
    showArchived,
    query,
    ownWords: interleave(answers),
  });
  const values = [...answers.values()];
  const loading =
    active &&
    (!ready ||
      answers.size < index.hosts.size ||
      values.some((x) => x.waiting));
  const answered = values.some((x) => x.page !== null);
  const messages = messageStatus({
    answers,
    discovery,
    loading,
    ready,
    answered,
    missing: results.missing,
    incompleteIndex: index.incomplete,
    refreshList: () =>
      invalidateCloudChatList(cache, {
        taskId: epicId,
        hostId: sessionHostId,
        viewerUserId: viewer,
      }),
  });
  const requestKey = JSON.stringify([
    key,
    [...index.hosts],
    [...answers].map(([id, x]) => [id, x.peer?.key]),
  ]);
  return {
    readers,
    chats,
    isCurrent,
    results,
    messages,
    answers,
    awaitingWorkers,
    messageRequestKey: requestKey,
    messageRequestQuery: asked,
    messageResultsRequestKey:
      !active || answered || !loading ? requestKey : null,
  };
}

function messageStatus(input: {
  answers: ReadonlyMap<string, SourceAnswer>;
  discovery: import("./task-rail-context").BotListStatus;
  loading: boolean;
  ready: boolean;
  answered: boolean;
  missing: ReadonlySet<string>;
  incompleteIndex: boolean;
  refreshList: () => void;
}): TaskBotsMessageSearch {
  const {
    answers,
    discovery,
    loading,
    ready,
    answered,
    missing,
    incompleteIndex,
    refreshList,
  } = input;
  const values = [...answers.values()];
  const more = values.filter((x) => x.more !== null);
  const failed = [...answers].filter(
    ([id, x]) => x.failed || x.page?.partial || missing.has(id),
  );
  const incomplete =
    ready && (failed.length > 0 || incompleteIndex || discovery === "failed");

  return {
    loading,
    answered,
    more: more.length ? () => more.forEach((x) => x.more?.()) : null,
    unsupported: values.some((x) => x.unsupported),
    complete:
      ready &&
      !loading &&
      !incomplete &&
      discovery === "complete" &&
      more.length === 0 &&
      values.every((x) => x.page?.base.roleFilter === "person"),
    retry: incomplete
      ? () => {
          if (incompleteIndex || discovery === "failed" || missing.size > 0)
            refreshList();
          failed.forEach(([, x]) => x.retry());
        }
      : null,
  };
}
