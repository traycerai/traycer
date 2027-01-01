import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { useTaskRecordRequester } from "@/hooks/epic/use-task-record-requester";
import { useLocalHomedOpenEpicHostIds } from "@/lib/registries/epic-session-registry";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import {
  resolveCloudEnvironmentPlacement,
  taskListEnvironments,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useEnvironmentHostLists } from "@/hooks/environment/use-environment-host-lists-query";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  type EpicTaskContexts,
  useEpicGetTaskContextsForClient,
} from "@/hooks/epic/use-epic-get-task-contexts-query";
import {
  authorizesCloudCapability,
  signedInUserId,
  useAuthStore,
} from "@/stores/auth/auth-store";

export interface SweepHostScope {
  readonly hostIds: ReadonlySet<string>;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly retry: () => void;
}

function selectedEnvironments(
  epicIds: readonly string[],
  contexts: EpicTaskContexts,
  directory: readonly EnvironmentDescriptorV11[] | undefined,
  viewer: string | null,
): { ids: Set<string>; hostIds: Set<string>; missing: boolean } {
  const environments = taskListEnvironments(directory ?? [], []);
  const ids = new Set<string>();
  const hostIds = new Set<string>();
  let missing = false;
  for (const id of epicIds) {
    const task = contexts.tasksById.get(id);
    if (!task) {
      missing = true;
      continue;
    }
    if (task.home === "local" || contexts.localHomedTaskIds.has(id)) {
      hostIds.add(task.listedByPeerId);
      continue;
    }
    const permission = task.epic?.permission ?? task.phase?.permission;
    const environmentId =
      task.ownerEnvironmentId ??
      resolveCloudEnvironmentPlacement(
        {
          ownerEnvironmentId: task.ownerEnvironmentId,
          accessType: permission?.accessType,
          permissionRole: permission?.role,
          permissionUserId: permission?.userId,
          organizationId: permission?.organizationId,
        },
        environments,
        viewer,
        directory !== undefined,
      ).directoryId;
    if (environmentId === null) missing = true;
    else ids.add(environmentId);
  }
  return { ids, hostIds, missing };
}

/** A personal computer may be bound to a team. Membership comes from
 * environment.host.list, independently of who owns the computer. */
export function useSweepHostScope(
  epicIds: readonly string[],
  surfaceHostClient: HostClient<HostRpcRegistry> | null,
  historyLocalHomes: ReadonlyMap<string, string> | undefined,
): SweepHostScope {
  const liveHomes = useLocalHomedOpenEpicHostIds(epicIds);
  const localHosts = new Set<string>();
  const remaining = epicIds.filter((id) => {
    const host = liveHomes.get(id) ?? historyLocalHomes?.get(id);
    if (host === undefined) return true;
    localHosts.add(host);
    return false;
  });
  const viewer = useAuthStore(signedInUserId);
  const enabled =
    useAuthStore((s) => authorizesCloudCapability(s.status)) &&
    viewer !== null &&
    remaining.length > 0;
  const requester = useTaskRecordRequester(surfaceHostClient);
  const contexts = useEpicGetTaskContextsForClient(
    requester,
    remaining,
    viewer,
    { enabled },
  );
  const directory = useEnvironmentListQuery(enabled);
  const { ids, hostIds, missing } = selectedEnvironments(
    remaining,
    contexts,
    directory.data?.environments,
    viewer,
  );
  for (const host of localHosts) hostIds.add(host);
  const lists = useEnvironmentHostLists([...ids], enabled, "listed");
  for (const id of ids) {
    for (const host of lists.hostsByEnvironmentId.get(id) ?? [])
      hostIds.add(host.hostId);
  }
  const loading =
    enabled &&
    ((missing && (contexts.isFetching || directory.isFetching)) ||
      lists.hostsByEnvironmentId.size + lists.failedEnvironmentIds.size <
        ids.size);
  return {
    hostIds,
    loading,
    failed: !loading && (missing || lists.failedEnvironmentIds.size > 0),
    retry: () => {
      if (missing && enabled) {
        void contexts.refetch();
        void directory.refetch();
      }
      lists.retryFailed();
    },
  };
}
