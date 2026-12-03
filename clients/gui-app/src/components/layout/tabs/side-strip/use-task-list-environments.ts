import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { subscribeHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostBinding } from "@/lib/host";
import {
  hostLabelAtSentenceStart,
  hostNameFromLabel,
} from "@/lib/host/host-name";
import { useHostLocalTasksStore } from "@/stores/layout/host-local-tasks-store";
import {
  taskListEnvironments,
  type TaskListEnvironmentOption,
  type TaskListLocalHost,
} from "./task-list-grouping";

/** Stable while the directory has not answered, so the memo below holds. */
const EMPTY_DIRECTORY: readonly EnvironmentDescriptorV11[] = [];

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
  return useMemo(
    () => taskListEnvironments(directory, localHosts),
    [directory, localHosts],
  );
}

/**
 * Each of `hostIds` with its name from the host directory, which is held
 * offline too: the rows `useHostDirectoryEntry` reads, watched as it watches
 * them.
 */
function useHostNames(
  hostIds: ReadonlyArray<string>,
): readonly TaskListLocalHost[] {
  const directory = useHostBinding()?.directory ?? null;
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
  // The names, one per line in `hostIds`' order, so an unchanged directory
  // reads as the same snapshot.
  const names = useSyncExternalStore(subscribe, () =>
    hostIds
      .map((hostId) =>
        hostLabelAtSentenceStart(
          hostNameFromLabel(directory?.findById(hostId)?.label ?? null, hostId),
        ),
      )
      .join("\n"),
  );
  return useMemo(() => {
    const labels = names.split("\n");
    return hostIds.map((hostId, index) => ({
      hostId,
      label: labels.at(index) ?? hostId,
    }));
  }, [hostIds, names]);
}
