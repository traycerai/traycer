import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import { useEpicGetTaskContexts } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import {
  useOrganization,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import {
  findCachedTaskContext,
  subscribeToTaskContextsCaches,
} from "@/lib/cloud-epic-tasks-query/cache";
import { isEditableRole } from "@/lib/epic-permissions";

/**
 * Whether the person may change a task tab's task, as its menu decides it,
 * and whether that is unknown because the task's lookup failed.
 */
export function useTabTaskRights(epicId: string): {
  readonly canEdit: boolean;
  readonly rightsUnknown: boolean;
  readonly isFetching: boolean;
} {
  const organization = useOrganization();
  const context = useTabTaskContext(epicId, organization);
  const task = context.task;
  // A lookup that FAILED is worth a retry; one that has not answered yet, or
  // answered local-homed, is not an error and must not displace the menu.
  // Failed, the menu stays, read-only until the person's rights are known.
  const failed =
    task === undefined && context.error !== null && !context.localHomed;
  return {
    canEdit:
      // A task still on this machine was created by this account here, so
      // it is this account's to label. Anything the cloud knows about is
      // the cloud's call.
      organization !== null &&
      !failed &&
      (context.localHomed ||
        task?.epic?.light?.createdBy === organization.userId ||
        isEditableRole(grantedRole(task?.epic?.permission?.role ?? null))),
    rightsUnknown: failed,
    isFetching: context.isFetching,
  };
}

/**
 * The tab's task context, which decides whether the person may change the
 * task.
 *
 * The tab strip already resolved every open tab's context when it mounted.
 * Standing in with that answer until this tab's own lookup first answers puts
 * the organization items in the menu the moment it opens, instead of after a
 * round trip to the cloud. From then on only the own answer is read, even
 * while it refreshes, so a task deleted since the strip's batch stays without
 * its items.
 */
function useTabTaskContext(
  epicId: string,
  organization: OrganizationContextValue | null,
) {
  const userId = organization?.userId ?? null;
  const queryClient = useQueryClient();
  const contexts = useEpicGetTaskContexts([epicId], userId, {
    enabled: organization?.supported ?? false,
  });
  // Only the host this tab's own lookup asks, as the retry item below keys it:
  // another host's batch can disagree about whether the task is local-homed.
  const hostId = useRequesterHostId(organization?.client ?? null);
  // The strip's batch is another cache entry that can land at any time while
  // the own lookup is pending, so the stand-in is read through the change
  // channel of the batches it scans, one stable value per store.
  const readStandIn = () =>
    userId === null || hostId === null || !contexts.isPending
      ? null
      : findCachedTaskContext(queryClient, { hostId, userId }, epicId);
  const subscribeToBatches = useCallback(
    (onStoreChange: () => void) =>
      userId === null || hostId === null
        ? () => undefined
        : subscribeToTaskContextsCaches(
            queryClient,
            { hostId, userId },
            onStoreChange,
          ),
    [queryClient, hostId, userId],
  );
  const standInTask = useSyncExternalStore(
    subscribeToBatches,
    () => readStandIn()?.task,
  );
  const standInLocalHomed = useSyncExternalStore(
    subscribeToBatches,
    () => readStandIn()?.localHomed === true,
  );
  const answered = contexts.tasksById.get(epicId);
  return {
    task: answered ?? standInTask,
    localHomed:
      contexts.localHomedTaskIds.has(epicId) ||
      (answered === undefined && standInLocalHomed),
    error: contexts.error,
    isFetching: contexts.isFetching,
  };
}
