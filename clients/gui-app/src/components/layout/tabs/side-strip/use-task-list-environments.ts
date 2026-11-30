import { useMemo } from "react";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import {
  hostLabelAtSentenceStart,
  hostNameFromLabel,
  UNNAMED_HOST_LABEL,
} from "@/lib/host/host-name";
import {
  taskListEnvironments,
  type TaskListEnvironmentOption,
} from "./task-list-grouping";

/** Stable while the directory has not answered, so the memo below holds. */
const EMPTY_DIRECTORY: readonly EnvironmentDescriptorV11[] = [];

/**
 * The list's environments. The group of tasks kept only on the list's
 * computer, the app's host that the list is read from, goes by that host's
 * directory label, as the host pickers name it, and as a host's heading does
 * "The host" while it has none.
 */
export function useTaskListEnvironments(): readonly TaskListEnvironmentOption[] {
  const query = useEnvironmentListQuery(true);
  const directory = query.data?.environments ?? EMPTY_DIRECTORY;
  const hostId = useEffectiveHostId();
  const label = useHostDirectoryEntry(hostId)?.label ?? null;
  const computerName = hostLabelAtSentenceStart(
    hostId === null ? UNNAMED_HOST_LABEL : hostNameFromLabel(label, hostId),
  );
  return useMemo(
    () => taskListEnvironments(directory, computerName),
    [directory, computerName],
  );
}
