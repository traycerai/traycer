import { groupInputFromTask } from "../../../gui-app/src/components/layout/tabs/side-strip/task-list-grouping";
import {
  CURRENT_EPIC_VERSION,
  CURRENT_PHASE_VERSION,
} from "@traycer-clients/shared/epic/epic-version";
import type { ChatRecordSummaryV110 } from "@traycer/protocol/host/epic/chat-records";
import type {
  ListTaskLight,
  ListTasksCompleteness,
  ListTasksFacets,
  ListTasksSort,
  TaskFilters,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { Chat, ComputerClient, Task } from "../client";

type Remote = NonNullable<ComputerClient["remote"]>;

export interface HistoryOptions {
  cursor?: string | null;
  sort?: ListTasksSort;
  filters?: TaskFilters | null;
}

export interface HistoryPage {
  tasks: readonly Task[];
  nextCursor: string | null;
  facets?: ListTasksFacets;
  completeness?: ListTasksCompleteness;
}

function checkConnection(remote: Remote): void {
  if (remote.signal.aborted) throw new Error("Reconnect to this computer.");
}

function taskTitleFromPrompt(prompt: string): string {
  const summary = prompt.trim().replace(/\s+/g, " ");
  if (!summary) return "Untitled task";
  return summary.length > 72 ? summary.slice(0, 69) + "..." : summary;
}

export function taskFromRow(row: ListTaskLight, hostId: string): Task | null {
  const light = row.epic?.light;
  const placement = groupInputFromTask(row);
  if (!light || !placement) return null;
  return {
    placement: placement.homeLocal
      ? { ...placement, localHostId: hostId }
      : placement,
    id: light.id,
    title: light.title.trim() || taskTitleFromPrompt(light.initialUserPrompt),
    kind: row.kind,
    pinned: row.pinned ?? false,
    createdAt: light.createdAt,
    updatedAt: light.updatedAt,
    recentAt: Math.max(light.updatedAt, row.recentAt ?? light.updatedAt),
  };
}

// History is account-wide. The shell owns the separate set of open tabs.
export async function listHistory(
  remote: Remote,
  { cursor, filters, sort }: HistoryOptions,
): Promise<HistoryPage> {
  checkConnection(remote);
  const { query: rawQuery, ...otherFilters } = filters ?? {};
  const query = rawQuery?.trim();
  const page = await remote.session.sendUnary(
    "epic.listTasks",
    {
      limit: 20,
      ...(cursor ? { cursor } : {}),
      filters: {
        ...otherFilters,
        taskType: "epic",
        ...(query ? { query } : {}),
      },
      sort: sort ?? (query ? "relevance" : "recent"),
      extensionEpicVersion: CURRENT_EPIC_VERSION,
      extensionPhaseVersion: CURRENT_PHASE_VERSION,
    },
    null,
    remote.signal,
    null,
    undefined,
    false,
    null,
  );
  checkConnection(remote);
  const seen = new Set<string>();
  const tasks: Task[] = [];
  for (const row of page.tasks) {
    const task = taskFromRow(row, remote.hostId);
    if (!task || seen.has(task.id)) continue;
    seen.add(task.id);
    tasks.push(task);
  }
  // Preserve the host's ranking within each pin group, including last-viewed
  // and relevance where the ordering keys are only available on the server.
  tasks.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  return {
    tasks,
    nextCursor:
      page.hasMore && page.nextCursor && page.nextCursor !== cursor
        ? page.nextCursor
        : null,
    facets: page.facets,
    completeness: page.completeness,
  };
}

function chatKind(
  row: ChatRecordSummaryV110,
  chatIds: ReadonlySet<string>,
): Chat["kind"] {
  if (row.chatKind === "agent") return "worker";
  if (row.chatKind) return row.chatKind;
  if (row.threadOf) return "thread";
  if (!row.parentChatId) return "bot";
  // An unknown parent can be an artifact. Only a known chat establishes a worker.
  return chatIds.has(row.parentChatId) ? "worker" : undefined;
}

const emptyTitle = {
  bot: "New bot",
  thread: "New thread",
  worker: "Untitled worker",
};

export async function listChats(
  remote: Remote,
  epicId: string,
): Promise<readonly Chat[]> {
  checkConnection(remote);
  const result = await remote.session.sendUnary(
    "epic.listChatRecords",
    { epicId, hasDocReplica: false, knownRevision: null },
    null,
    remote.signal,
    null,
    undefined,
    false,
    null,
  );
  checkConnection(remote);
  if (result.kind !== "snapshot") throw new Error("Refresh to load chats.");
  // A personal task includes chats on the account’s other computers. The
  // serving host is authoritative for its own rows even after a move.
  const own = result.chats.filter((row) => row.ownerUserId === remote.userId);
  const chatIds = new Set(own.map((row) => row.chatId));
  return own
    .filter(
      (row) =>
        !row.pendingMove &&
        (row.origin === "own" || row.originHostId !== remote.hostId),
    )
    .sort(
      (a, b) => b.updatedAt - a.updatedAt || a.chatId.localeCompare(b.chatId),
    )
    .map((row) => {
      const kind = chatKind(row, chatIds);
      return {
        id: row.chatId,
        ...(row.origin === "foreign" ? { remoteHostId: row.originHostId } : {}),
        appearance: row.appearance,
        title: row.title.trim() || (kind ? emptyTitle[kind] : "Untitled agent"),
        kind,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        archived: row.archived,
        parentId: row.parentChatId || null,
        threadOf: row.threadOf || null,
      };
    });
}

// Validate against the serving registry before using any of the owner's
// chat, attachment, workspace or settings endpoints.
export async function resolveChatOwner(
  computer: ComputerClient,
  hostId: string,
  taskId: string,
  chatId: string,
): Promise<ComputerClient> {
  const source = computer.remote;
  if (!source || !computer.peer) throw new Error("Computer unavailable.");
  checkConnection(source);
  const owner = await computer.peer(hostId);
  const target = owner.remote;
  if (!target || target.userId !== source.userId || target.hostId !== hostId)
    throw new Error("Computer unavailable.");
  const rows = await listChats(target, taskId);
  checkConnection(source);
  if (!rows.some((row) => row.id === chatId && !row.remoteHostId))
    throw new Error("Chat unavailable.");
  return owner;
}
