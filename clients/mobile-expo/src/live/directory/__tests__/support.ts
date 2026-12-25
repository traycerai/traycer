import { DEFAULT_HISTORY_SEARCH } from "@/lib/history-search";
import {
  FakeStreamClient,
  type FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import { hostNotificationsCloudFeedRowSchemaV114 } from "@traycer/protocol/host/notifications/contracts";
import { vi } from "vitest";
import type { ComputerClient, ConnectionState } from "../../../client";
import type { Answer, HostMethod, Remote } from "../rpc";

/** The phone's `localStorage`, which the shared stores read as they load. */
export const storage = new Map<string, string>();

const localStorage = {
  get length() {
    return storage.size;
  },
  key: (index: number) => [...storage.keys()][index] ?? null,
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
  clear: () => storage.clear(),
};

vi.stubGlobal("__DEV__", false);
vi.stubGlobal("localStorage", localStorage);
vi.stubGlobal(
  "window",
  Object.assign(globalThis, {
    localStorage,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }),
);

export const reactNative = {
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => undefined }),
  },
  Platform: {
    OS: "ios",
    select: <T>(options: { readonly ios: T }) => options.ios,
  },
};

export const search = DEFAULT_HISTORY_SEARCH;

type Link = ConnectionState;

let hosts = 0;

/** A computer that answers what a test tells it to and nothing else. */
export function fakeComputer(): FakeComputer {
  hosts += 1;
  const hostId = `host-${hosts}`;
  const ended = new AbortController();
  const streamClient = new FakeStreamClient(false);
  const answers = new Map<string, (params: unknown) => unknown>();
  const sendUnary = vi
    .fn()
    .mockImplementation((method: string, params: unknown) => {
      const answer = answers.get(method);
      return answer === undefined
        ? Promise.reject(new Error(`No answer for ${method}.`))
        : new Promise((resolve) => resolve(answer(params)));
    });
  const links = new Set<() => void>();
  let link: Link = {
    state: "connected",
    since: 0,
    refusal: null,
  };
  const remote: Remote = {
    session: { sendUnary },
    streamClient,
    hostId,
    userId: "me",
    signal: ended.signal,
    unaryVersion: () => ({ major: 1, minor: 9 }),
    connection: {
      get: () => link,
      subscribe: (listener) => {
        const entry = () => listener();
        links.add(entry);
        return () => {
          links.delete(entry);
        };
      },
      retry: () => undefined,
    },
  };
  const computer: ComputerClient = {
    account: null,
    pool: () => null,
    copies: () => null,
    name: hostId,
    remote,
    tasks: () => Promise.resolve([]),
    chats: () => Promise.resolve([]),
    open: () => {
      throw new Error("No chat is opened here.");
    },
    dispose: () => undefined,
  };
  return {
    computer,
    remote,
    hostId,
    ended,
    streamClient,
    answer<M extends HostMethod>(
      method: M,
      reply: (params: unknown) => Answer<M> | Promise<Answer<M>>,
    ): void {
      answers.set(method, reply);
    },
    fail(method: HostMethod, message: string): void {
      answers.set(method, () => {
        throw new Error(message);
      });
    },
    asked(method: HostMethod): unknown[] {
      return sendUnary.mock.calls
        .filter(([name]) => name === method)
        .map(([, params]) => params);
    },
    connect(state: Link["state"]): void {
      link = { ...link, state };
      for (const listener of Array.from(links)) listener();
    },
    open(method: string) {
      return streamClient.subscribes.flatMap((subscribe, index) => {
        const session = streamClient.sessions[index];
        return subscribe.method === method && !session.closed ? [session] : [];
      });
    },
  };
}

export interface FakeComputer {
  readonly computer: ComputerClient;
  readonly remote: Remote;
  readonly hostId: string;
  readonly ended: AbortController;
  readonly streamClient: FakeStreamClient;
  answer<M extends HostMethod>(
    method: M,
    reply: (params: unknown) => Answer<M> | Promise<Answer<M>>,
  ): void;
  fail(method: HostMethod, message: string): void;
  /** The params of each request for `method`, oldest first. */
  asked(method: HostMethod): unknown[];
  connect(state: Link["state"]): void;
  /** The open streams of `method`, oldest first. */
  open(method: string): FakeStreamSession[];
}

export function listTask(
  id: string,
  at: number,
  over: Partial<ListTaskLight>,
): ListTaskLight {
  return {
    epic: {
      light: {
        id,
        title: `Task ${id}`,
        initialUserPrompt: "",
        status: "active",
        createdAt: 1,
        updatedAt: at,
        createdBy: "me",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        version: "1",
      },
      permission: {
        role: "owner",
        accessType: "direct",
        userId: "me",
        grantedBy: "me",
        grantedAt: 1,
      },
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
    recentAt: at,
    home: "cloud",
    kind: "task",
    ...over,
  };
}

export function taskPage(
  tasks: ListTaskLight[],
  over: Partial<Answer<"epic.listTasks">>,
): Answer<"epic.listTasks"> {
  return {
    tasks,
    hasMore: false,
    facets: { repos: [], workspaces: [], ownershipScopes: [] },
    ...over,
  };
}

export type Worktree = Answer<"worktree.listAllForHost">["worktrees"][number];

export function worktree(path: string, over: Partial<Worktree>): Worktree {
  return {
    worktreePath: path,
    repoLabel: "app",
    repoIdentifier: null,
    branch: null,
    inUse: false,
    uncommittedCount: 0,
    gitRemovable: true,
    scripts: null,
    lastActivityAt: null,
    owners: [],
    branchStatus: null,
    createdAt: null,
    prState: null,
    prNumber: null,
    prUrl: null,
    mergedHeadShaMatches: false,
    submodules: [],
    atBaseCommit: true,
    resolvedAt: 1,
    presence: "present",
    gitUnreadable: false,
    ...over,
  };
}

/** A chat record change, as `host.chatRecords.subscribe` sends it. */
export function chatUpsert(
  epicId: string,
  updatedAt: number,
  over: {
    readonly chatId: string;
    readonly ownerUserId: string;
    readonly origin: "own" | "shared";
  },
) {
  return {
    kind: "upsert" as const,
    hasBinaryPayload: false,
    epicId,
    chatId: over.chatId,
    revision: 1,
    listRevision: { epoch: "e", revision: 1 },
    record: {
      chatId: over.chatId,
      title: "Chat",
      ownerUserId: over.ownerUserId,
      originHostId: "host",
      origin: over.origin,
      parentChatId: "",
      chatKind: "bot",
      harnessId: "claude",
      createdAt: 1,
      updatedAt,
      archived: false,
      archivedAt: null,
      pendingMove: false,
      isTitleEditedByUser: false,
      runSettingsSummary: "",
      visibility: "task",
      publicId: "p",
      ownerEpoch: 1,
      parentKind: "none",
      revision: 1,
    },
  };
}

/** The open record stream, at the version this app reads. */
export function recordFeed({ open }: FakeComputer) {
  const [stream] = open("host.chatRecords.subscribe");
  stream.negotiatedSchemaVersion = { major: 1, minor: 15 };
  stream.emitStatus("open");
  return stream;
}

/** The task ids a request named. */
export function taskIdsIn(params: unknown): readonly string[] {
  if (
    typeof params !== "object" ||
    params === null ||
    !("taskIds" in params) ||
    !Array.isArray(params.taskIds)
  )
    throw new Error("The request names no tasks.");
  return params.taskIds.map(String);
}

/** An answer of `epic.getTaskContexts` that finds every task asked about. */
export function foundContexts(
  params: unknown,
  localHomedTaskIds: string[],
): Answer<"epic.getTaskContexts"> {
  const taskIds = taskIdsIn(params);
  return {
    tasks: Object.fromEntries(
      taskIds.map((id) => [
        id,
        { status: "found" as const, task: listTask(id, 7, {}) },
      ]),
    ),
    syncPendingTaskIds: [],
    ownerEnvironmentIdByTaskId: {},
    localHomedTaskIds,
  };
}

/** A row of the account's notification feed: an agent's approval prompt. */
export function noticeRow(
  id: string,
  over: {
    readonly kind?: "approval.requested" | "agent.stopped";
    readonly updatedAt?: number;
    readonly readAt?: number | null;
    readonly automaticRecovery?: boolean;
  },
) {
  const stopped = over.kind === "agent.stopped";
  const chat = {
    epicId: "task",
    chatId: "chat",
    chatTitle: "Chat",
    taskTitle: "Task",
  };
  const updatedAt = over.updatedAt ?? 10;
  return hostNotificationsCloudFeedRowSchemaV114.parse({
    entryId: id,
    originHostId: "elsewhere",
    coalesceKey: id,
    entry: {
      id,
      updatedAt,
      createdAt: updatedAt,
      readAt: over.readAt ?? null,
      kind: over.kind ?? "approval.requested",
      sourceRef: id,
      severity: stopped ? "done" : "needs_action",
      outcome: stopped ? "completed" : null,
      resolvedAt: null,
      epicId: chat.epicId,
      chatId: chat.chatId,
      payload: stopped
        ? {
            ...chat,
            kind: "chat",
            outcome: "completed",
            automaticRecovery: over.automaticRecovery,
          }
        : { ...chat, kind: "approval", approvalId: id },
    },
    presentation: { epicTitle: "Task", chatTitle: "Chat" },
  });
}
