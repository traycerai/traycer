import type { UseMutationResult } from "@tanstack/react-query";
import type {
  EnvironmentConfigurationSkillDecideProposalRequest,
  EnvironmentConfigurationSkillDecideProposalResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useHostScopedMutationForClient,
  type HostScopedMutationContext,
} from "@/hooks/host/use-host-scoped-mutation";
import { environmentMutationKeys } from "@/lib/query-keys";

/**
 * A person's Accept or Refuse of a skill proposal, sent to the host that
 * raised its row: that host serves the environment and applies the change.
 * The row is rewritten by the host with the outcome, so nothing is
 * invalidated here.
 */
export function useSkillProposalDecideMutation(
  client: HostClient<HostRpcRegistry> | null,
): UseMutationResult<
  EnvironmentConfigurationSkillDecideProposalResponse,
  HostRpcError,
  EnvironmentConfigurationSkillDecideProposalRequest,
  HostScopedMutationContext<undefined>
> {
  return useHostScopedMutationForClient(client, {
    method: "environment.configuration.skills.decideProposal",
    mutationKey: environmentMutationKeys.configurationSkillsDecideProposal(),
    errorMessage: "Couldn't record your decision on this skill change.",
    invalidateMethods: [],
  });
}
