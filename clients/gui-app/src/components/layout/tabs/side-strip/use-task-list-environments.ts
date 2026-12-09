import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { subscribeHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostBinding } from "@/lib/host";
import { hostLabelAtSentenceStart } from "@/lib/host/host-name";
import { useHostLocalTasksStore } from "@/stores/layout/host-local-tasks-store";
import {
  computerGroupName,
  taskListEnvironments,
  type TaskListEnvironmentOption,
  type TaskListLocalHost,
} from "./task-list-grouping";

/** Stable while the directory has not answered, so the memo below holds. */
const EMPTY_DIRECTORY: readonly EnvironmentDescriptorV11[] = [];

const NO_LOCAL_HOSTS: readonly TaskListLocalHost[] = [];

/**
 * The list's environments: Personal, each team, and a group for each computer
 * that keeps tasks only on itself. The app's host has its group always, so a
 * computer-only task can be started there with none open; any other computer
 * has one while the list files a task under it. Each computer's group goes by
 * that host's directory label, as the host pickers name it, and as a host's
 * heading does "The host" while it has none; two computers of one name are
 * still two groups.
 */
export function useTaskListEnvironments(): readonly TaskListEnvironmentOption[] {
  return useTaskListEnvironmentsRead().environments;
}

/** The list's environments, and how far the directory behind them has got. */
export interface TaskListEnvironmentsRead {
  readonly environments: readonly TaskListEnvironmentOption[];
  /** The directory has answered: Personal and the teams are the real ones. */
  readonly answered: boolean;
  /**
   * Nothing more is coming for now: the directory answered, failed, or is
   * not read at all (signed out, or no host to ask).
   */
  readonly settled: boolean;
}

/** {@link useTaskListEnvironments}, with where its directory read stands. */
export function useTaskListEnvironmentsRead(): TaskListEnvironmentsRead {
  const query = useEnvironmentListQuery(true);
  const directory = query.data?.environments ?? EMPTY_DIRECTORY;
  const appHostId = useEffectiveHostId();
  const filedHostIds = useHostLocalTasksStore(
    (state) => state.localGroupHostIds,
  );
  const hostIds = useMemo(
    () =>
      appHostId === null
        ? filedHostIds
        : [appHostId, ...filedHostIds.filter((id) => id !== appHostId)],
    [appHostId, filedHostIds],
  );
  const localHosts = useHostNames(hostIds);
  const environments = useMemo(
    () => taskListEnvironments(directory, localHosts),
    [directory, localHosts],
  );
  const answered = query.data !== undefined;
  // A query that is not running and has nothing is not going to run: it is
  // disabled until a sign-in or a host makes it possible.
  const settled = answered || query.isError || query.fetchStatus === "idle";
  return useMemo(
    () => ({ environments, answered, settled }),
    [environments, answered, settled],
  );
}

/**
 * Each of `hostIds` with its name from the host directory, which is held
 * offline too: the rows `useHostDirectoryEntry` reads, watched as it watches
 * them. Each name is its own entry, whatever it contains.
 */
function useHostNames(
  hostIds: ReadonlyArray<string>,
): readonly TaskListLocalHost[] {
  const directory = useHostBinding()?.directory ?? null;
  const held = useRef<readonly TaskListLocalHost[]>(NO_LOCAL_HOSTS);
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (directory === null) return () => undefined;
      const unsubscribeRows = hostIds.map((hostId) =>
        subscribeHostRowChanged(hostId, onChange),
      );
      const subscription = directory.onChange(() => {
        onChange();
      });
      return () => {
        subscription.dispose();
        for (const unsubscribe of unsubscribeRows) unsubscribe();
      };
    },
    [directory, hostIds],
  );
  // The same list while no name has changed, so an unchanged directory reads
  // as the same snapshot.
  const getSnapshot = useCallback(() => {
    const next = hostIds.map((hostId) => ({
      hostId,
      label: hostLabelAtSentenceStart(
        computerGroupName(directory?.findById(hostId)?.label ?? null, hostId),
      ),
    }));
    if (sameLocalHosts(held.current, next)) return held.current;
    held.current = next;
    return next;
  }, [directory, hostIds]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function sameLocalHosts(
  left: readonly TaskListLocalHost[],
  right: readonly TaskListLocalHost[],
): boolean {
  return (
    left.length === right.length &&
    left.every((host, index) => {
      const other = right.at(index);
      return host.hostId === other?.hostId && host.label === other.label;
    })
  );
}
