import type { QueryClient } from "@tanstack/react-query";
import { v4 as uuidv4 } from "uuid";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { hostRefusalOf } from "@traycer-clients/shared/host-transport/host-door-state";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { resolvePoolTierHostClient } from "@/lib/host/binding-host-client";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

const METHOD = "epic.listTaskHosts";

/**
 * The task's computer list checks the person's current grant even for an
 * empty task. Title/context lookups can answer from a recently cached row.
 * Leave connection failures and older hosts to normal task opening.
 */
export async function isTaskLinkRefused(
  queryClient: QueryClient,
  client: HostClient<HostRpcRegistry>,
  taskId: string,
  waitMs: number,
): Promise<boolean> {
  const cloud = resolvePoolTierHostClient(client);
  const params = { taskId };
  const queryKey = [
    ...hostQueryKeys.scope(cloud.getActiveHostId()),
    "operation",
    "task-link",
    uuidv4(),
    METHOD,
    params,
  ];
  const limit = setTimeout(
    () => void queryClient.cancelQueries({ queryKey }),
    waitMs,
  );
  try {
    await queryClient.fetchQuery({
      queryKey,
      queryFn: ({ signal }) => {
        cloudVerdictPreflight(METHOD)();
        return cloud.requestWithSignal(METHOD, params, signal);
      },
      networkMode: "always",
      retry: false,
      gcTime: 0,
    });
    return false;
  } catch (error) {
    return (
      error instanceof HostRpcError &&
      error.code === "FORBIDDEN" &&
      hostRefusalOf(error) === null
    );
  } finally {
    clearTimeout(limit);
  }
}
