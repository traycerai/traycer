import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type {
  AgentSelectionGuideGlobalGetResponse,
  AgentSelectionGuideGlobalOnboardingDraftGetResponse,
  AgentSelectionGuideGlobalResetRequest,
  AgentSelectionGuideGlobalResetResponse,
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

type ResetGlobalContext = {
  readonly hostId: string | null;
};

export function useAgentSelectionGuideResetGlobalMutation(): UseMutationResult<
  AgentSelectionGuideGlobalResetResponse,
  HostRpcError,
  AgentSelectionGuideGlobalResetRequest,
  ResetGlobalContext
> {
  const client = useHostClient();
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    "agent.selectionGuide.resetGlobalToDefault",
    ResetGlobalContext
  >({
    client,
    method: "agent.selectionGuide.resetGlobalToDefault",
    mapVariables: (variables) => variables,
    dispatchSignalFor: () =>
      globalGuideWriteLifetime(queryClient, client.getActiveHostId() ?? null),
    options: {
      mutationKey: agentMutationKeys.resetGlobalSelectionGuide(),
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
        toastFromHostError(error, "Couldn't reset agent instructions.");
      },
    },
  });
}
