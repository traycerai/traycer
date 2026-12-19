import {
  memo,
  useCallback,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useStore, type StoreApi } from "zustand";
import { useTaskLookups } from "@/hooks/chats/use-task-chat-lookups";
import { useActivityDemandTaskIds } from "@/lib/chats/activity-discovery-demand";
import {
  getEpicSessionController,
  type EpicSessionController,
  type EpicSessionTabSnapshot,
} from "@/lib/registries/epic-session-controller";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { HeaderTab } from "@/stores/tabs/types";

interface TaskLookupCandidate {
  readonly epicId: string;
  /** The task's open and mounted tabs, each once. */
  readonly tabIds: ReadonlyArray<string>;
}

function TaskLookupOwnersImpl(props: {
  readonly openTabs: ReadonlyArray<HeaderTab>;
  readonly mountedTabs: ReadonlyArray<HeaderTab>;
}): ReactNode {
  const demanded = useActivityDemandTaskIds();
  // The same array while no task's tab ids change, so a change to a tab's
  // other fields, such as its host, scans no session again.
  const candidates = useStableCandidates(
    taskLookupCandidates(props.openTabs, props.mountedTabs, demanded),
  );
  return <PublishedTaskLookupOwners candidates={candidates} />;
}

/**
 * Runs each task's list reads (`useTaskLookups`) once, for as long as a
 * surface of the task is mounted or a strip lists its live agents, so a
 * surface the retention pool unmounts leaves them running while the task's
 * session stays warm and its strip row still shows. It reads the session the
 * task's tabs already hold, and acquires, claims and holds none: a task with
 * no claimed tab, a parked task and a task whose every chat is listed read
 * nothing.
 */
export const TaskLookupOwners = memo(TaskLookupOwnersImpl);

function taskLookupCandidates(
  openTabs: ReadonlyArray<HeaderTab>,
  mountedTabs: ReadonlyArray<HeaderTab>,
  demanded: ReadonlyArray<string>,
): TaskLookupCandidate[] {
  const tabIdsByTask = new Map<string, string[]>();
  for (const tab of [...openTabs, ...mountedTabs]) {
    if (tab.kind !== "epic") continue;
    const tabIds = tabIdsByTask.get(tab.epicId) ?? [];
    if (!tabIds.includes(tab.id)) tabIds.push(tab.id);
    tabIdsByTask.set(tab.epicId, tabIds);
  }
  const owned = new Set(demanded);
  for (const tab of mountedTabs) {
    if (tab.kind === "epic") owned.add(tab.epicId);
  }
  return [...owned].sort().flatMap((epicId) => {
    const tabIds = tabIdsByTask.get(epicId);
    return tabIds === undefined ? [] : [{ epicId, tabIds }];
  });
}

function useStableCandidates(
  candidates: ReadonlyArray<TaskLookupCandidate>,
): ReadonlyArray<TaskLookupCandidate> {
  const [stable, setStable] = useState(candidates);
  const unchanged =
    stable.length === candidates.length &&
    stable.every((held, index) => {
      const next = candidates[index];
      return (
        held.epicId === next.epicId &&
        held.tabIds.length === next.tabIds.length &&
        held.tabIds.every((tabId, at) => tabId === next.tabIds[at])
      );
    });
  // Taken up during render, as React documents for state that follows a value.
  if (!unchanged) setStable(candidates);
  return unchanged ? stable : candidates;
}

/**
 * An owner for each candidate a claimed tab publishes a session for. One scan
 * covers every candidate, so a task without one subscribes to nothing itself.
 */
const PublishedTaskLookupOwners = memo(
  function PublishedTaskLookupOwners(props: {
    readonly candidates: ReadonlyArray<TaskLookupCandidate>;
  }): ReactNode {
    const { candidates } = props;
    const controller = getEpicSessionController();
    const subscribe = useCallback(
      (listener: () => void) => controller.subscribe(listener),
      [controller],
    );
    // One character per candidate, in order: a string, so a session change that
    // publishes or withdraws none re-renders nothing.
    const published = useSyncExternalStore(subscribe, () =>
      candidates
        .map((candidate) =>
          publishedSnapshot(controller, candidate.epicId, candidate.tabIds) ===
          null
            ? "-"
            : "+",
        )
        .join(""),
    );
    return candidates.flatMap((candidate, index) =>
      published[index] === "+"
        ? [
            <TaskLookupOwner
              key={candidate.epicId}
              candidate={candidate}
              subscribe={subscribe}
            />,
          ]
        : [],
    );
  },
);

function TaskLookupOwner(props: {
  readonly candidate: TaskLookupCandidate;
  readonly subscribe: (listener: () => void) => () => void;
}): ReactNode {
  const { candidate, subscribe } = props;
  const controller = getEpicSessionController();
  // The handle alone, so a different claimed tab providing the same session
  // changes nothing below.
  const handle = useSyncExternalStore(
    subscribe,
    () =>
      publishedSnapshot(controller, candidate.epicId, candidate.tabIds)
        ?.handle ?? null,
  );
  return handle === null ? null : (
    <TaskLookupSession
      handle={handle}
      candidate={candidate}
      subscribe={subscribe}
    />
  );
}

/**
 * The owner's reads and its sender, once the task's list has answered and
 * while it leaves chats out. Before that answer only a mounted surface's list
 * is on its way, so only that surface sends: a read queued or out when the
 * surface goes waits, as it did before the owner, rather than going out with
 * no list behind it.
 */
const TaskLookupSession = memo(function TaskLookupSession(props: {
  readonly handle: OpenEpicStoreHandle;
  readonly candidate: TaskLookupCandidate;
  readonly subscribe: (listener: () => void) => () => void;
}): ReactNode {
  const { handle, candidate, subscribe } = props;
  const reading = useStore(
    handle.store,
    (state) =>
      state.chatListCoverage !== "whole" && state.chatRecordListAuthoritative,
  );
  return reading ? (
    <TaskLookupReads
      store={handle.store}
      candidate={candidate}
      subscribe={subscribe}
    />
  ) : null;
});

function TaskLookupReads(props: {
  readonly store: StoreApi<OpenEpicState>;
  readonly candidate: TaskLookupCandidate;
  readonly subscribe: (listener: () => void) => () => void;
}): ReactNode {
  const { store, candidate, subscribe } = props;
  const controller = getEpicSessionController();
  const client = useSyncExternalStore(
    subscribe,
    () =>
      publishedSnapshot(controller, candidate.epicId, candidate.tabIds)
        ?.sessionHostClient ?? null,
  );
  return (
    <EpicSessionHostClientContext.Provider value={client}>
      <TaskLookupEffects store={store} />
    </EpicSessionHostClientContext.Provider>
  );
}

/** Its own component, so the rows it watches re-render nothing else. */
function TaskLookupEffects(props: {
  readonly store: StoreApi<OpenEpicState>;
}): ReactNode {
  useTaskLookups(props.store);
  return null;
}

/**
 * The first of `tabIds` whose snapshot publishes the task's session: claimed
 * by this window or its browser, and not parked.
 */
function publishedSnapshot(
  controller: EpicSessionController,
  epicId: string,
  tabIds: ReadonlyArray<string>,
): EpicSessionTabSnapshot | null {
  for (const tabId of tabIds) {
    const snapshot = controller.readTabSnapshot(epicId, tabId);
    if (snapshot.handle !== null) return snapshot;
  }
  return null;
}
