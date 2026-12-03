import { create } from "zustand";

/**
 * What one host answered about where its open tasks live, by task id: `true`
 * kept only on that computer, `false` not. A task with no entry has no answer.
 */
export type HostHomeAnswers = Readonly<Record<string, boolean>>;

interface HostLocalTasksState {
  /**
   * Each host's answers about the open tasks it serves, as its probe last
   * read them, live or from the query cache. In memory only.
   */
  readonly byHost: Readonly<Record<string, HostHomeAnswers>>;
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
  readonly report: (hostId: string, answers: HostHomeAnswers) => void;
  readonly forget: (hostId: string) => void;
  /** List `listId` files computer-only tasks under `hostIds`. */
  readonly reportLocalGroupHosts: (
    listId: string,
    hostIds: ReadonlyArray<string>,
  ) => void;
  /** List `listId` is gone. */
  readonly forgetLocalGroupHosts: (listId: string) => void;
}

export const useHostLocalTasksStore = create<HostLocalTasksState>()((set) => ({
  byHost: {},
  localGroupHostIdsByList: {},
  localGroupHostIds: [],
  report: (hostId, answers) => {
    set((state) => {
      const held = Object.hasOwn(state.byHost, hostId)
        ? state.byHost[hostId]
        : undefined;
      if (held !== undefined && sameAnswers(held, answers)) return state;
      return { byHost: { ...state.byHost, [hostId]: answers } };
    });
  },
  forget: (hostId) => {
    set((state) => {
      if (!Object.hasOwn(state.byHost, hostId)) return state;
      return {
        byHost: Object.fromEntries(
          Object.entries(state.byHost).filter(([id]) => id !== hostId),
        ),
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

function sameAnswers(left: HostHomeAnswers, right: HostHomeAnswers): boolean {
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (taskId) =>
        Object.hasOwn(right, taskId) && right[taskId] === left[taskId],
    )
  );
}
