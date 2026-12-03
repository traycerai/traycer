import { create } from "zustand";
import {
  hostTaskReadOf,
  newerHostTaskRead,
  NO_HOST_TASK_READS,
  type HostTaskRead,
  type HostTaskReads,
} from "@/lib/epics/host-task-reads";

/** Each host's word on the tasks it serves, by host id. */
export type HostTaskReadsByHost = Readonly<Record<string, HostTaskReads>>;

export const NO_HOST_TASK_READS_BY_HOST: HostTaskReadsByHost = {};

interface HostLocalTasksState {
  /**
   * What each host said about the open tasks it serves, by account and then
   * by host: the newest word on each task the probes have seen, live or from
   * the query cache, kept for this window's life so an answer the cache has
   * since dropped still outranks an older one it holds. In memory only.
   */
  readonly byAccount: Readonly<Record<string, HostTaskReadsByHost>>;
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
  /** Host `hostId` gave account `userId` `reads`; only what is newer is kept. */
  readonly report: (
    userId: string,
    hostId: string,
    reads: HostTaskReads,
  ) => void;
  /** List `listId` files computer-only tasks under `hostIds`. */
  readonly reportLocalGroupHosts: (
    listId: string,
    hostIds: ReadonlyArray<string>,
  ) => void;
  /** List `listId` is gone. */
  readonly forgetLocalGroupHosts: (listId: string) => void;
}

export const useHostLocalTasksStore = create<HostLocalTasksState>()((set) => ({
  byAccount: {},
  localGroupHostIdsByList: {},
  localGroupHostIds: [],
  report: (userId, hostId, reads) => {
    set((state) => {
      const account = readsOfAccount(state.byAccount, userId);
      const held = readsOfHost(account, hostId);
      const merged = mergedReads(held, reads);
      if (merged === held) return state;
      return {
        byAccount: {
          ...state.byAccount,
          [userId]: { ...account, [hostId]: merged },
        },
      };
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

/** Account `userId`'s word from each host; none for no account. */
export function readsOfAccount(
  byAccount: Readonly<Record<string, HostTaskReadsByHost>>,
  userId: string | null,
): HostTaskReadsByHost {
  if (userId === null || !Object.hasOwn(byAccount, userId)) {
    return NO_HOST_TASK_READS_BY_HOST;
  }
  return byAccount[userId];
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

/** `held` with each of `next` merged in, newest first; `held` if none is newer. */
function mergedReads(held: HostTaskReads, next: HostTaskReads): HostTaskReads {
  let merged: Record<string, HostTaskRead> | null = null;
  for (const [taskId, read] of Object.entries(next)) {
    const before = hostTaskReadOf(held, taskId);
    const after = newerHostTaskRead(before, read);
    if (after === before) continue;
    merged ??= { ...held };
    merged[taskId] = after;
  }
  return merged ?? held;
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
