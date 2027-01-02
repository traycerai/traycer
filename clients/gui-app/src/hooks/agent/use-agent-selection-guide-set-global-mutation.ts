import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type {
  AgentSelectionGuideGlobalGetResponse,
  AgentSelectionGuideGlobalOnboardingDraftGetResponse,
  AgentSelectionGuideGlobalSetRequest,
  AgentSelectionGuideGlobalSetResponse,
} from "@traycer/protocol/host/agent/shared";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  globalGuideWriteLifetime,
  isGlobalGuideReadOnly,
} from "@/hooks/agent/global-selection-guide-read-only";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { agentMutationKeys, hostQueryKeys } from "@/lib/query-keys";
import { toastFromHostError } from "@/lib/host-error-toast";

type SetGlobalContext = {
  readonly hostId: string | null;
};

/**
 * Writes the global agent selection guide for the active host. Backs both the
 * debounced auto-save and explicit user edits. The read query is updated
 * in-place instead of refetched so active editor drafts stay local.
 */
export function useAgentSelectionGuideSetGlobalMutation(): UseMutationResult<
  AgentSelectionGuideGlobalSetResponse,
  HostRpcError,
  AgentSelectionGuideGlobalSetRequest,
  SetGlobalContext
> {
  const client = useHostClient();
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    "agent.selectionGuide.setGlobal",
    SetGlobalContext
  >({
    client,
    method: "agent.selectionGuide.setGlobal",
    mapVariables: (variables) => variables,
    dispatchSignalFor: () =>
      globalGuideWriteLifetime(queryClient, client.getActiveHostId() ?? null),
    options: {
      mutationKey: agentMutationKeys.setGlobalSelectionGuide(),
      onMutate: () => ({ hostId: client.getActiveHostId() ?? null }),
      onSuccess: (data, _variables, ctx) => {
        if (ctx.hostId === null) return;
        // Stored over that read, this answer would bring the editor back.
        if (isGlobalGuideReadOnly(queryClient, ctx.hostId)) return;
        queryClient.setQueriesData<AgentSelectionGuideGlobalGetResponse>(
          {
            queryKey: hostQueryKeys.methodScope(
              ctx.hostId,
              "agent.selectionGuide.getGlobal",
            ),
          },
          data,
        );
        queryClient.setQueriesData<AgentSelectionGuideGlobalOnboardingDraftGetResponse>(
          {
            queryKey: hostQueryKeys.methodScope(
              ctx.hostId,
              "agent.selectionGuide.getGlobalOnboardingDraft",
            ),
          },
          {
            ...data,
            providersSettled: true,
          },
        );
      },
      onError: (error, _variables, ctx) => {
        if (isGlobalGuideReadOnly(queryClient, ctx?.hostId ?? null)) return;
        toastFromHostError(error, "Couldn't save agent instructions.");
      },
    },
  });
}
