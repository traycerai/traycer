import { TaskEnvironmentContext } from "@/components/environments/task-environment-context";
import { environmentLabel } from "@/components/environments/environment-view";
import {
  useContext,
  useCallback,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { subscribeHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useHostBinding } from "@/lib/host";
import { hostLabelAtSentenceStart } from "@/lib/host/host-name";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostLocalTasksStore } from "@/stores/layout/host-local-tasks-store";
import {
  TASK_LIST_PERSONAL_ID,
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
 * that keeps tasks only on itself, while the list files a task under it (a
 * task whose upload has not gone through). Each computer's group goes by
 * that host's directory label, as the host pickers name it, and as a host's
 * heading does "The host" while it has none; two computers of one name are
 * still two groups.
 */
export interface TaskListEnvironmentsRead {
  readonly environments: readonly TaskListEnvironmentOption[];
  /** True once `environment.list` has returned a real directory payload. */
  readonly answered: boolean;
}

export function useTaskListEnvironmentsRead(): TaskListEnvironmentsRead {
  const query = useEnvironmentListQuery(true);
  const homes = useContext(TaskEnvironmentContext);
  const answered = homes !== null || query.data !== undefined;
  const directory = query.data?.environments ?? EMPTY_DIRECTORY;
  const hostIds = useHostLocalTasksStore((state) => state.localGroupHostIds);
  const localHosts = useHostNames(hostIds);
  const listed = useMemo(() => {
    const options = taskListEnvironments(directory, localHosts);
    if (!homes) return options;
    const joined = homes.joined.map((home): TaskListEnvironmentOption => ({
      id: home.personal && home.isDefault ? TASK_LIST_PERSONAL_ID : home.id,
      directoryId: home.id,
      label: environmentLabel(home),
      homeKind: home.isDefault ? "default" : "named",
      ownerId: home.ownerId,
      hostId: null,
      bucket: home.personal ? "personal" : "team",
    }));
    return [...joined, ...options.filter((row) => row.bucket === "local")];
  }, [directory, localHosts, homes]);
  const environments = useConfirmedTeamsWhileLoading(listed, answered);
  return useMemo(() => ({ environments, answered }), [answered, environments]);
}

/**
 * `environments`, with a team option for each team a task was sent to while
 * the directory has not answered: the send named the team's directory id
 * (`teamEnvironmentIds`), so its row has a heading before the directory
 * does. Only current memberships can supply an option.
 */
function useConfirmedTeamsWhileLoading(
  environments: readonly TaskListEnvironmentOption[],
  answered: boolean,
): readonly TaskListEnvironmentOption[] {
  const viewerId = useAuthStore((state) => state.profile?.userId ?? null);
  const teams = useAuthStore((state) => state.shareableTeams);
  const sent = useHostLocalTasksStore((state) =>
    !answered && viewerId !== null && state.accountId === viewerId
      ? state.teamEnvironmentIds
      : null,
  );
  return useMemo(() => {
    if (sent === null) return environments;
    const options: TaskListEnvironmentOption[] = [];
    for (const { teamId, slug } of teams) {
      const id = sent.get(teamId);
      if (id !== undefined) {
        options.push({
          id,
          directoryId: id,
          ownerId: teamId,
          bucket: "team",
          label: slug,
          hostId: null,
        });
      }
    }
    if (options.length === 0) return environments;
    return [...environments.slice(0, 1), ...options, ...environments.slice(1)];
  }, [environments, sent, teams]);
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
