import { create } from "zustand";
import { CREATE_RACE_WINDOW_MS } from "@/lib/epics/session-created-epics";
import {
  NO_HOST_TASK_READS,
  type HostTaskReads,
} from "@/lib/epics/host-task-reads";

/** Each host's word on the tasks it serves, by host id. */
export type HostTaskReadsByHost = Readonly<Record<string, HostTaskReads>>;

/** Task ids, as a set that is plain state. */
export type TaskIdSet = Readonly<Record<string, true>>;

export const NO_HOST_TASK_READS_BY_HOST: HostTaskReadsByHost = {};
export const NO_TASK_IDS: TaskIdSet = {};

export interface TaskSyncTarget {
  /** The team chosen at Send, or Personal. This says nothing about durability. */
  readonly teamId: string | null;
  /** The team directory id confirmed by the draft or the host binding. */
  readonly environmentId: string | null;
}

interface SyncingTask {
  readonly hostId: string;
  readonly teamId: string | null;
  readonly expiresAt: number;
}

interface HostLocalTasksState {
  /** The account everything below is for; anything said to another is dropped. */
  readonly accountId: string | null;
  /**
   * Each host's latest answer about the open tasks it serves, as its probe
   * shows it (`useHostTaskListRead`), replaced whole by the next one. A
   * host's goes when its last probe does; all of it goes when another
   * account's arrives.
   */
  readonly byHost: HostTaskReadsByHost;
  /**
   * Tasks kept in the cloud, by what may say so: a listing's
   * `home: "cloud"`, or the task's own serving host finding it and not
   * keeping it only on itself. For the window's life: a cloud home never goes
   * back to one computer (the host's home store is one-way, local to cloud:
   * traycer-host/src/persistence/local-room-store/owner/epic-homes-dispatcher.ts,
   * whose upsert keeps `home = 'cloud'` and whose only update sets it).
   */
  readonly cloudTaskIds: TaskIdSet;
  /** Where a new task should be displayed until its first cloud sync. */
  readonly syncingTasks: ReadonlyMap<string, SyncingTask>;
  /** A background tab can stay unbound even after its first sync settles. */
  readonly unboundTaskHosts: ReadonlyMap<string, string>;
  /** A cloud answer can precede the directory. Keep confirmed ids by team. */
  readonly teamEnvironmentIds: ReadonlyMap<string, string>;
  readonly beginTaskSync: (
    userId: string,
    taskId: string,
    hostId: string,
    target: TaskSyncTarget,
  ) => void;
  readonly endTaskSync: (userId: string, taskId: string) => void;
  /** What each mounted task list files computer-only tasks under, by list. */
  readonly localGroupHostIdsByList: Readonly<
    Record<string, ReadonlyArray<string>>
  >;
  /**
   * The hosts a mounted task list has a group of computer-only tasks for,
   * sorted: what the environment switcher lists beside Personal and the
   * teams. Empty once no list is mounted.
   */
  readonly localGroupHostIds: ReadonlyArray<string>;
  /** Host `hostId`'s latest answer to `userId`, as its probe shows it. */
  readonly report: (
    userId: string,
    hostId: string,
    reads: HostTaskReads,
  ) => void;
  /** Host `hostId`'s last probe is gone. */
  readonly forgetHost: (userId: string, hostId: string) => void;
  /** Something that may say so said `taskIds` are kept in the cloud. */
  readonly markCloud: (userId: string, taskIds: ReadonlyArray<string>) => void;
  /** List `listId` files computer-only tasks under `hostIds`. */
  readonly reportLocalGroupHosts: (
    listId: string,
    hostIds: ReadonlyArray<string>,
  ) => void;
  /** List `listId` is gone. */
  readonly forgetLocalGroupHosts: (listId: string) => void;
}

/** The state for `userId`: as held, or afresh when it is held for another. */
function forAccount(
  state: HostLocalTasksState,
  userId: string,
): Pick<
  HostLocalTasksState,
  | "accountId"
  | "byHost"
  | "cloudTaskIds"
  | "syncingTasks"
  | "unboundTaskHosts"
  | "teamEnvironmentIds"
> {
  if (state.accountId === userId) return state;
  return {
    accountId: userId,
    byHost: NO_HOST_TASK_READS_BY_HOST,
    cloudTaskIds: NO_TASK_IDS,
    syncingTasks: new Map(),
    unboundTaskHosts: new Map(),
    teamEnvironmentIds: new Map(),
  };
}

export const useHostLocalTasksStore = create<HostLocalTasksState>()((set) => ({
  accountId: null,
  byHost: NO_HOST_TASK_READS_BY_HOST,
  cloudTaskIds: NO_TASK_IDS,
  syncingTasks: new Map(),
  unboundTaskHosts: new Map(),
  teamEnvironmentIds: new Map(),
  beginTaskSync: (userId, taskId, hostId, target) => {
    set((state) => {
      const account = forAccount(state, userId);
      const { teamId, environmentId } = target;
      let teamEnvironmentIds = account.teamEnvironmentIds;
      if (
        teamId !== null &&
        environmentId !== null &&
        teamEnvironmentIds.get(teamId) !== environmentId
      ) {
        teamEnvironmentIds = new Map(teamEnvironmentIds).set(
          teamId,
          environmentId,
        );
      }
      const unboundTaskHosts = new Map(account.unboundTaskHosts).set(
        taskId,
        hostId,
      );
      if (Object.hasOwn(account.cloudTaskIds, taskId))
        return { teamEnvironmentIds, unboundTaskHosts };
      const syncingTasks = new Map(account.syncingTasks);
      syncingTasks.set(taskId, {
        hostId,
        teamId,
        expiresAt: Date.now() + CREATE_RACE_WINDOW_MS,
      });
      return { ...account, syncingTasks, teamEnvironmentIds, unboundTaskHosts };
    });
  },
  endTaskSync: (userId, taskId) => {
    set((state) => {
      if (state.accountId !== userId || !state.syncingTasks.has(taskId)) {
        return state;
      }
      const syncingTasks = new Map(state.syncingTasks);
      syncingTasks.delete(taskId);
      return { syncingTasks };
    });
  },
  localGroupHostIdsByList: {},
  localGroupHostIds: [],
  report: (userId, hostId, reads) => {
    set((state) => {
      const account = forAccount(state, userId);
      if (account === state && readsOfHost(state.byHost, hostId) === reads) {
        return state;
      }
      return { ...account, byHost: { ...account.byHost, [hostId]: reads } };
    });
  },
  forgetHost: (userId, hostId) => {
    set((state) => {
      if (state.accountId !== userId || !Object.hasOwn(state.byHost, hostId)) {
        return state;
      }
      return {
        byHost: Object.fromEntries(
          Object.entries(state.byHost).filter(([id]) => id !== hostId),
        ),
      };
    });
  },
  markCloud: (userId, taskIds) => {
    set((state) => {
      const account = forAccount(state, userId);
      const cloudTaskIds = withTaskIds(account.cloudTaskIds, taskIds);
      if (account === state && cloudTaskIds === state.cloudTaskIds) {
        return state;
      }
      const { syncingTasks } = account;
      if (
        syncingTasks.size === 0 ||
        !taskIds.some((id) => syncingTasks.has(id))
      ) {
        return { ...account, cloudTaskIds };
      }
      const remaining = new Map(syncingTasks);
      for (const id of taskIds) remaining.delete(id);
      return { ...account, cloudTaskIds, syncingTasks: remaining };
    });
  },
  reportLocalGroupHosts: (listId, hostIds) => {
    set((state) =>
      withLocalGroupHosts(state, {
        ...state.localGroupHostIdsByList,
        [listId]: [...hostIds],
      }),
    );
  },
  forgetLocalGroupHosts: (listId) => {
    set((state) =>
      Object.hasOwn(state.localGroupHostIdsByList, listId)
        ? withLocalGroupHosts(
            state,
            Object.fromEntries(
              Object.entries(state.localGroupHostIdsByList).filter(
                ([id]) => id !== listId,
              ),
            ),
          )
        : state,
    );
  },
}));

// A host can stop trying to upload without sending a terminal status.
// One deadline for the window, cancelled as soon as the last create settles.
let cancelExpiry: (() => void) | undefined;
useHostLocalTasksStore.subscribe(({ syncingTasks }, previous) => {
  if (syncingTasks === previous.syncingTasks) return;
  cancelExpiry?.();
  cancelExpiry = undefined;
  if (syncingTasks.size === 0) return;
  let next = Infinity;
  for (const task of syncingTasks.values())
    next = Math.min(next, task.expiresAt);
  const timer = setTimeout(
    () => {
      const now = Date.now();
      const remaining = new Map(syncingTasks);
      for (const [id, task] of syncingTasks) {
        if (task.expiresAt <= now) remaining.delete(id);
      }
      useHostLocalTasksStore.setState({ syncingTasks: remaining });
    },
    Math.max(0, next - Date.now()),
  );
  cancelExpiry = () => clearTimeout(timer);
});

/** What each host said to `userId`; nothing while the store is another account's. */
export function readsForAccount(
  state: Pick<HostLocalTasksState, "accountId" | "byHost">,
  userId: string | null,
): HostTaskReadsByHost {
  return userId !== null && state.accountId === userId
    ? state.byHost
    : NO_HOST_TASK_READS_BY_HOST;
}

/** The cloud tasks `userId` was told of; none while the store is another account's. */
export function cloudTaskIdsForAccount(
  state: Pick<HostLocalTasksState, "accountId" | "cloudTaskIds">,
  userId: string | null,
): TaskIdSet {
  return userId !== null && state.accountId === userId
    ? state.cloudTaskIds
    : NO_TASK_IDS;
}

export function readsOfHost(
  byHost: HostTaskReadsByHost,
  hostId: string | null,
): HostTaskReads {
  if (hostId === null || !Object.hasOwn(byHost, hostId)) {
    return NO_HOST_TASK_READS;
  }
  return byHost[hostId];
}

/** `held` with `taskIds` added; `held` itself when it has them all. */
function withTaskIds(
  held: TaskIdSet,
  taskIds: ReadonlyArray<string>,
): TaskIdSet {
  const added = taskIds.filter((taskId) => !Object.hasOwn(held, taskId));
  if (added.length === 0) return held;
  return {
    ...held,
    ...Object.fromEntries(added.map((taskId) => [taskId, true as const])),
  };
}

/**
 * `byList` as the new reports, and the union of its hosts, keeping the held
 * union while it is unchanged so its readers do not re-render.
 */
function withLocalGroupHosts(
  state: HostLocalTasksState,
  byList: Readonly<Record<string, ReadonlyArray<string>>>,
): Partial<HostLocalTasksState> {
  const union = [...new Set(Object.values(byList).flat())].sort();
  const held = state.localGroupHostIds;
  const same =
    held.length === union.length &&
    held.every((id, index) => union.at(index) === id);
  return {
    localGroupHostIdsByList: byList,
    localGroupHostIds: same ? held : union,
  };
}
