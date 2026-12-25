import { useEffect, useMemo } from "react";
import { create } from "zustand";

/**
 * The tasks a rendered strip lists the live agents of, registered while that
 * strip form is mounted. It asks their tabs' hosts, and each chat's own host,
 * what each chat shows, so a task's archived agent can show there only when
 * one of those hosts lights it.
 */
export interface ActivityDiscoveryDemand {
  /**
   * Each task the strip lists, with the hosts its tabs are on: the strip asks
   * each of them about every chat of the task.
   */
  readonly tabHostsByTask: ReadonlyMap<string, ReadonlySet<string>>;
}

/** What the mounted strips ask about one task's chats. */
export interface TaskDiscoveryDemand {
  /** The hosts the task's tabs are on, sorted. */
  readonly tabHostIds: ReadonlyArray<string>;
}

const useDemandStore = create<{
  readonly demands: ReadonlyArray<ActivityDiscoveryDemand>;
}>(() => ({ demands: [] }));

/**
 * Registers `demand` while the calling strip form is mounted and draws live
 * agents; `null` registers nothing. Keep `demand` the same object while its
 * content is the same, or each render registers it again.
 */
export function useActivityDiscoveryDemand(
  demand: ActivityDiscoveryDemand | null,
): void {
  useEffect(() => {
    if (demand === null) return;
    useDemandStore.setState((state) => ({
      demands: [...state.demands, demand],
    }));
    return () => {
      useDemandStore.setState((state) => ({
        demands: state.demands.filter((held) => held !== demand),
      }));
    };
  }, [demand]);
}

/**
 * What the mounted strips ask about `taskId`'s chats, or `null` when none
 * lists the task's live agents.
 */
export function useTaskDiscoveryDemand(
  taskId: string | null,
): TaskDiscoveryDemand | null {
  // A string, so a registration that changes nothing for this task
  // re-renders nothing.
  const signature = useDemandStore((state) =>
    taskId === null ? null : demandSignature(state.demands, taskId),
  );
  return useMemo(() => parseDemandSignature(signature), [signature]);
}

/** Each task a mounted strip lists the live agents of, once, sorted. */
export function useActivityDemandTaskIds(): ReadonlyArray<string> {
  // A string, for the same reason as `useTaskDiscoveryDemand`'s.
  const signature = useDemandStore((state) =>
    JSON.stringify(
      [
        ...new Set(
          state.demands.flatMap((demand) => [...demand.tabHostsByTask.keys()]),
        ),
      ].sort(),
    ),
  );
  return useMemo(() => {
    const decoded: unknown = JSON.parse(signature);
    const taskIds: readonly unknown[] = Array.isArray(decoded) ? decoded : [];
    return taskIds.filter(
      (taskId): taskId is string => typeof taskId === "string",
    );
  }, [signature]);
}

/** {@link useTaskDiscoveryDemand} as it stands now, outside a render. */
export function readTaskDiscoveryDemand(
  taskId: string,
): TaskDiscoveryDemand | null {
  return parseDemandSignature(
    demandSignature(useDemandStore.getState().demands, taskId),
  );
}

function demandSignature(
  demands: ReadonlyArray<ActivityDiscoveryDemand>,
  taskId: string,
): string | null {
  let listed = false;
  const tabHostIds = new Set<string>();
  for (const demand of demands) {
    const hostIds = demand.tabHostsByTask.get(taskId);
    if (hostIds === undefined) continue;
    listed = true;
    for (const hostId of hostIds) tabHostIds.add(hostId);
  }
  // JSON, so an id holding any character decodes back to that one id.
  return listed ? JSON.stringify([...tabHostIds].sort()) : null;
}

function parseDemandSignature(
  signature: string | null,
): TaskDiscoveryDemand | null {
  if (signature === null) return null;
  const decoded: unknown = JSON.parse(signature);
  const hostIds: readonly unknown[] = Array.isArray(decoded) ? decoded : [];
  return {
    tabHostIds: hostIds.filter(
      (hostId): hostId is string => typeof hostId === "string",
    ),
  };
}
