import type { QueryClient } from "@tanstack/react-query";
import type {
  TaskMove,
  TaskMovePlace,
} from "@traycer/protocol/host/epic/task-move-cloud";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

/** Where the task's newest move left it, or `null` while that is not settled. */
export function placeAfterMove(move: TaskMove): TaskMovePlace | null {
  if (move.state === "done") return move.to;
  return move.state === "cancelled" || move.state === "requested"
    ? move.from
    : null;
}

/**
 * Whether the team computer `hostId` serves tasks that live in `place`, asked
 * of Traycer cloud. `null` when the cloud does not say.
 */
export async function teamComputerServesPlace(
  queryClient: QueryClient,
  viewerId: string,
  hostId: string,
  place: TaskMovePlace,
): Promise<boolean | null> {
  if (place.kind === "unknown") return null;
  if (place.kind === "personal") return false;
  const cloud = resolveNamedHostClient(getHostBindingSnapshot(), POOL_HOST_ID);
  if (cloud === null) return null;
  const params = { hostId };
  try {
    const { environment } = await queryClient.fetchQuery({
      queryKey: [
        ...hostQueryKeys.scope(POOL_HOST_ID),
        "operation",
        "task-move-place",
        viewerId,
        params,
      ],
      queryFn: ({ signal }) =>
        cloud.requestWithSignal("environment.binding.read", params, signal),
      networkMode: "always",
      retry: false,
      staleTime: 0,
      gcTime: 0,
    });
    return environment.environmentId === place.environmentId;
  } catch {
    return null;
  }
}
