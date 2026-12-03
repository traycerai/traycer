import { create } from "zustand";
import {
  hostTaskReadOf,
  laterHostTaskRead,
  NO_HOST_TASK_READS,
  type HostTaskRead,
  type HostTaskReads,
} from "@/lib/epics/host-task-reads";

/** Each host's word on the tasks it serves, by host id. */
export type HostTaskReadsByHost = Readonly<Record<string, HostTaskReads>>;

/** Task ids, as a set that is plain state. */
export type TaskIdSet = Readonly<Record<string, true>>;

export const NO_HOST_TASK_READS_BY_HOST: HostTaskReadsByHost = {};
export const NO_TASK_IDS: TaskIdSet = {};

interface HostLocalTasksState {
  /** The account everything below is for; anything said to another is dropped. */
  readonly accountId: string | null;
  /**
   * What each host last said about each task it serves, as its probe
   * reported it: kept while the answer that said it may have left the query
   * cache, so an older answer the cache still holds cannot replace it.
   *
   * What clears an entry: a report from that host that has the task in
   * neither an open tab of it nor the query cache; that host's probe
   * unmounting (no open tab is read on that host any more, as when the host
   * is removed); and any report for another account, which starts afresh.
   */
  readonly byHost: HostTaskReadsByHost;
  /**
   * Tasks a trusted source has said are kept in the cloud: a listing's
   * `home: "cloud"`, or a host that found the task and said it does not keep
   * it only on itself. For the window's life: a cloud home never goes back
   * to one computer (the host's home store is one-way, local to cloud:
   * traycer-host/src/persistence/local-room-store/owner/epic-homes-dispatcher.ts,
   * whose upsert keeps `home = 'cloud'` and whose only update sets it).
   */
  readonly cloudTaskIds: TaskIdSet;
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
  /**
   * Host `hostId`'s probe read `reads` from the query cache for `userId`,
   * and reads the tasks `openTaskIds` for its open tabs.
   */
  readonly report: (
    userId: string,
    hostId: string,
    reads: HostTaskReads,
    openTaskIds: ReadonlyArray<string>,
  ) => void;
  /** Host `hostId`'s probe is gone. */
  readonly forgetHost: (userId: string, hostId: string) => void;
  /** A listing showed `taskIds` kept in the cloud, to `userId`. */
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
): Pick<HostLocalTasksState, "accountId" | "byHost" | "cloudTaskIds"> {
  if (state.accountId === userId) return state;
  return {
    accountId: userId,
    byHost: NO_HOST_TASK_READS_BY_HOST,
    cloudTaskIds: NO_TASK_IDS,
  };
}

export const useHostLocalTasksStore = create<HostLocalTasksState>()((set) => ({
  accountId: null,
  byHost: NO_HOST_TASK_READS_BY_HOST,
  cloudTaskIds: NO_TASK_IDS,
  localGroupHostIdsByList: {},
  localGroupHostIds: [],
  report: (userId, hostId, reads, openTaskIds) => {
    set((state) => {
      const account = forAccount(state, userId);
      const held = readsOfHost(account.byHost, hostId);
      const open = new Set(openTaskIds);
      const next: Record<string, HostTaskRead> = {};
      for (const taskId of new Set([
        ...Object.keys(held),
        ...Object.keys(reads),
      ])) {
        const cached = hostTaskReadOf(reads, taskId);
        if (cached === undefined && !open.has(taskId)) continue;
        const read = laterHostTaskRead(hostTaskReadOf(held, taskId), cached);
        if (read !== undefined) next[taskId] = read;
      }
      const cloud = Object.entries(next).flatMap(([taskId, read]) =>
        read.row !== null && read.local === false ? [taskId] : [],
      );
      const cloudTaskIds = withTaskIds(account.cloudTaskIds, cloud);
      if (
        account === state &&
        sameReads(held, next) &&
        cloudTaskIds === state.cloudTaskIds
      ) {
        return state;
      }
      return {
        ...account,
        byHost: { ...account.byHost, [hostId]: next },
        cloudTaskIds,
      };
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
      return { ...account, cloudTaskIds };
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

function sameReads(left: HostTaskReads, right: HostTaskReads): boolean {
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((taskId) => hostTaskReadOf(right, taskId) === left[taskId])
  );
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
