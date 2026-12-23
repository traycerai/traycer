import { use, useMemo } from "react";
import type { TaskHostRow } from "@traycer/protocol/host/task-host-summary";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { SharedTaskHostsContext } from "@/hooks/epic/task-shared-reads-context";
import { useTaskHosts } from "@/hooks/epic/use-task-hosts-query";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

/** What the task's hosts read as: nothing, a retryable failure, or the hosts. */
export type TaskHostsView =
  | { readonly kind: "none"; readonly resolved?: true; readonly pending?: true }
  | { readonly kind: "error"; readonly retry: () => void }
  | {
      readonly kind: "hosts";
      readonly hosts: readonly TaskHostRow[];
      readonly stale?: true;
    };

const NO_TASK_HOSTS: TaskHostsView = { kind: "none" };
const PENDING_TASK_HOSTS: TaskHostsView = { kind: "none", pending: true };
const EMPTY_TASK_HOSTS: TaskHostsView = { kind: "none", resolved: true };

/**
 * The task's hosts as the Agents panel's reach marks and the composer's mirror
 * line read them; the query is shared. Without cloud authorization the hosts are withheld, not
 * served from the cache: they are a cloud projection. A failed refetch keeps
 * the list already shown; an older host without the method shows nothing.
 * Under a surface that holds this task's view, the view is read from it.
 */
export function useTaskHostsView(epicId: string): TaskHostsView {
  const shared = use(SharedTaskHostsContext);
  const held = shared !== null && shared.epicId === epicId ? shared.view : null;
  const client = useEpicSessionHostClient();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const viewerUserId = useCloudChatViewerId();
  // With a held view this observer gets no client, so it never asks.
  const hosts = useTaskHosts(held === null ? client : null, epicId);
  // No viewer, no grouping (Personal is the viewer's): no hosts.
  const withheld = !cloudAuthorized || viewerUserId.length === 0;
  const { data, refetch } = hosts;
  const failed = hosts.isError && !isUnservedMethodCode(hosts.error.code);
  const refused =
    hosts.isError &&
    (hosts.error.code === "FORBIDDEN" || hosts.error.code === "UNAUTHORIZED");
  // The same state gives the same object, so a context carrying the view
  // re-renders its readers only when the view changes.
  const own = useMemo<TaskHostsView>(() => {
    if (withheld) return NO_TASK_HOSTS;
    if (refused) return { kind: "error", retry: () => void refetch() };
    if (data !== undefined) {
      if (data.hosts.length === 0)
        return hosts.isError ? NO_TASK_HOSTS : EMPTY_TASK_HOSTS;
      return {
        kind: "hosts",
        hosts: data.hosts,
        ...(hosts.isError ? { stale: true } : {}),
      };
    }
    if (failed) return { kind: "error", retry: () => void refetch() };
    if (!hosts.isError && hosts.isEnabled && hosts.isFetching)
      return PENDING_TASK_HOSTS;
    return NO_TASK_HOSTS;
  }, [
    withheld,
    refused,
    data,
    failed,
    hosts.isError,
    hosts.isEnabled,
    hosts.isFetching,
    refetch,
  ]);
  return withheld ? NO_TASK_HOSTS : (held ?? own);
}
