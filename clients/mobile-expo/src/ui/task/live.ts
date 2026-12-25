import { useMemo, useSyncExternalStore } from "react";
import { hostListedOffline } from "@/components/settings/host-scope/host-scope-status";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { IDLE_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import { EMPTY_CHATS_SLICE } from "@/stores/epics/open-epic/types";
import type { Chat, ComputerClient } from "../../client";
import { hostDirectory, type HostsSnapshot } from "../../live/directory/hosts";
import { createPlane, type Readable } from "../../live/directory/plane";
import { openTask, type TaskLive } from "../../live/directory/task";
import { UNKNOWN_SYNC } from "../../live/directory/task-sync";
import { useScreenActive } from "../shell/stack";

export type { TaskLive };

interface TaskSource extends Readable<TaskLive> {
  refresh(): void;
}

const SAMPLE_HOST = "sample";
const LOADING: TaskLive = {
  status: "loading",
  error: null,
  sessionHostId: SAMPLE_HOST,
  role: null,
  deleted: false,
  migration: IDLE_MIGRATION_SLICE,
  rows: [],
  census: {
    chats: EMPTY_CHATS_SLICE,
    chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
  },
  uncheckedChatIds: [],
  activity: EMPTY_EPIC_AGENT_ACTIVITY,
  needsYou: new Map(),
  failures: new Map(),
  unreadReplies: new Map(),
  cloudChats: [],
  cloudStatus: "ready",
  botOrder: null,
  botOrderEdit: null,
  sync: UNKNOWN_SYNC,
  artifactSync: null,
  accessLost: false,
  deletedBy: null,
  refusal: null,
};
const DISCONNECTED_TASK: TaskLive = {
  ...LOADING,
  status: "failed",
  error: "Reconnect to this computer.",
};
const DISCONNECTED: TaskSource = {
  get: () => DISCONNECTED_TASK,
  subscribe: () => () => undefined,
  refresh: () => undefined,
};

function taskSource(computer: ComputerClient, taskId: string): TaskSource {
  if (computer.remote === null) return sampleTask(computer, taskId);
  if (computer.remote.signal.aborted) return DISCONNECTED;
  return openTask(computer, taskId);
}

/** What is known of the task now, without opening it. */
export function readTask(computer: ComputerClient, taskId: string): TaskLive {
  return taskSource(computer, taskId).get();
}

/** Reads the task again now, for a change its feed does not announce. */
export function refreshTask(computer: ComputerClient, taskId: string): void {
  taskSource(computer, taskId).refresh();
}

/**
 * The task while the calling screen is in front. A covered or backgrounded
 * screen keeps what it last drew and holds no subscription. Null is no task.
 */
export function useTaskLive(computer: ComputerClient, taskId: string | null) {
  const active = useScreenActive();
  const source = useMemo(() => {
    const task = taskId === null ? DISCONNECTED : taskSource(computer, taskId);
    return {
      ...task,
      subscribe: active ? task.subscribe : DISCONNECTED.subscribe,
    };
  }, [active, computer, taskId]);
  return {
    live: useSyncExternalStore(source.subscribe, source.get),
    retry: source.refresh,
  };
}

export interface HeldTask {
  current(): TaskLive;
  /** Resolves once `test` holds, or after `within` milliseconds. */
  until(test: (live: TaskLive) => boolean, within: number): Promise<void>;
}

/** Keeps the task current for as long as `run` takes, whatever is on screen. */
export async function withTask<Result>(
  computer: ComputerClient,
  taskId: string,
  run: (task: HeldTask) => Promise<Result>,
): Promise<Result> {
  const source = taskSource(computer, taskId);
  const release = source.subscribe(() => undefined);
  try {
    return await run({
      current: source.get,
      until: (test, within) =>
        new Promise((resolve) => {
          if (test(source.get())) {
            resolve();
            return;
          }
          const end = () => {
            clearTimeout(timer);
            stop();
            resolve();
          };
          const timer = setTimeout(end, within);
          const stop = source.subscribe(() => {
            if (test(source.get())) end();
          });
        }),
    });
  } finally {
    release();
  }
}

/** A computer as a chat's row names it. */
export interface Place {
  readonly name: string;
  /** Why nothing there can answer now, or null. */
  readonly away: "Offline" | "Asleep" | null;
}
export type Places = ReadonlyMap<string, Place>;

const NO_PLACES: Places = new Map();
const NO_HOSTS: readonly HostScopeOption[] = [];

const NO_LIST: HostsSnapshot = {
  hosts: NO_HOSTS,
  status: "ready",
  sandboxes: "read",
  servingHostId: null,
  viewerId: null,
};

/** The computers the account can see, and whether they have been read. */
export function useHostList(computer: ComputerClient): HostsSnapshot {
  const active = useScreenActive();
  const directory = useMemo(
    () =>
      computer.remote === null || computer.remote.signal.aborted
        ? null
        : hostDirectory(computer),
    [computer],
  );
  return useSyncExternalStore(
    directory !== null && active ? directory.subscribe : DISCONNECTED.subscribe,
    () => directory?.getSnapshot() ?? NO_LIST,
  );
}
export function useHosts(computer: ComputerClient): readonly HostScopeOption[] {
  return useHostList(computer).hosts;
}

export function usePlaces(computer: ComputerClient): Places {
  const hosts = useHosts(computer);
  return useMemo(
    () =>
      hosts.length
        ? new Map(hosts.map((host) => [host.hostId, placeOf(host)]))
        : NO_PLACES,
    [hosts],
  );
}

/** By the sandbox id that charges carry. */
export function useSandboxNames(
  computer: ComputerClient,
): ReadonlyMap<string, string> {
  const hosts = useHosts(computer);
  return useMemo(
    () =>
      new Map(
        hosts.flatMap(({ name, sandbox }) =>
          sandbox?.summary ? [[sandbox.summary.id, name] as const] : [],
        ),
      ),
    [hosts],
  );
}

function placeOf(host: HostScopeOption): Place {
  const state = host.sandbox?.state;
  return {
    name: host.name,
    away:
      state === "suspended" || state === "stopped"
        ? "Asleep"
        : hostListedOffline(host)
          ? "Offline"
          : null,
  };
}

const samples = new WeakMap<ComputerClient, Map<string, TaskSource>>();

function sampleTask(computer: ComputerClient, taskId: string): TaskSource {
  const tasks = samples.get(computer) ?? new Map<string, TaskSource>();
  samples.set(computer, tasks);
  const held = tasks.get(taskId);
  if (held !== undefined) return held;
  const refresh = () =>
    void computer.chats(taskId).then((chats) =>
      plane.set({
        ...LOADING,
        status: "ready",
        role: "owner",
        rows: chats.map(sampleRow),
      }),
    );
  const plane = createPlane<TaskLive>(LOADING, () => {
    refresh();
    return () => undefined;
  });
  const source: TaskSource = {
    get: plane.get,
    subscribe: plane.subscribe,
    refresh,
  };
  tasks.set(taskId, source);
  return source;
}

function sampleRow(chat: Chat): TaskChatRow {
  const updatedAt = chat.updatedAt ?? chat.createdAt ?? 0;
  return {
    id: chat.id,
    title: chat.title,
    parentId: chat.parentId ?? null,
    threadOf: chat.threadOf ?? null,
    chatKind: chat.kind === "worker" ? "agent" : (chat.kind ?? null),
    parentKind: chat.parentId ? "chat" : "none",
    appearance: chat.appearance,
    createdAt: chat.createdAt ?? updatedAt,
    updatedAt,
    archivedAt: chat.archived ? updatedAt : null,
    ownedByViewer: true,
    hostId: SAMPLE_HOST,
    userId: null,
    starterUserId: null,
    pendingMove: false,
  };
}
