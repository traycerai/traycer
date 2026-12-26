import type { QueryClient } from "@tanstack/react-query";
import { isFoundTaskContext } from "@traycer/protocol/host/epic/unary-schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * Whether the signed-in person can open the task themselves, asked of Traycer
 * cloud now. A team computer serves only what its team can open, so its refusal
 * does not say. `false` when the cloud does not confirm it, unanswered included.
 * Each asker reads under its own key: an answer from before it proves nothing.
 */
export async function viewerCanOpenTask(
  queryClient: QueryClient | undefined,
  epicId: string,
  askId: string,
): Promise<boolean> {
  if (!authorizesCloudCapability(useAuthStore.getState().status)) return false;
  const cloud = resolveNamedHostClient(getHostBindingSnapshot(), POOL_HOST_ID);
  if (cloud === null || queryClient === undefined) return false;
  const params = { taskIds: [epicId] };
  const request = ({ signal }: { readonly signal: AbortSignal }) =>
    cloud.requestWithSignal("epic.getTaskContexts", params, signal);
  try {
    const { tasks } = await queryClient.fetchQuery({
      queryKey: [
        ...hostQueryKeys.scope(POOL_HOST_ID),
        "operation",
        "access-notice",
        askId,
        "epic.getTaskContexts",
        params,
      ],
      queryFn: request,
      networkMode: "always",
      retry: false,
      staleTime: 0,
      gcTime: 0,
    });
    return isFoundTaskContext(tasks[epicId]);
  } catch {
    return false;
  }
}
