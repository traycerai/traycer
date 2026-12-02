import { useCallback } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  ConfigurationHostAnswer,
  ShownConfigurationHostList,
} from "@traycer-clients/shared/environment/configuration-hosts";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  environmentCloudQueryKey,
  useEnvironmentCloud,
  useEnvironmentCloudAnswers,
} from "@/hooks/environment/use-environment-cloud";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { stampHostRpcMethod } from "@/lib/host-rpc-policy/host-method-policy-table";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const METHOD = "environment.host.list";

/**
 * An environment's hosts as this app may show them. The cache keeps authn's
 * whole answer, read through its `shown` with this app's computer as it is
 * now, so an answer given before that id was known corrects itself once it is.
 */
export function useConfigurationHostListQuery(args: {
  readonly environmentId: string;
  readonly enabled: boolean;
  readonly poll: boolean;
}): UseQueryResult<ShownConfigurationHostList, HostRpcError> {
  const { environmentId } = args;
  const cloud = useEnvironmentCloud();
  const answers = useEnvironmentCloudAnswers();
  const viewerId = useCloudChatViewerId();
  const ownHostId = useReactiveLocalHostId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const queryClient = useQueryClient();
  const tablePolling = getConditionPollEpisodeCoordinator(
    queryClient,
  ).pollOptionsFor(METHOD, args.poll);
  const select = useCallback(
    (answer: ConfigurationHostAnswer) => answer.shown(ownHostId),
    [ownHostId],
  );
  return useQuery(
    queryOptions<
      ConfigurationHostAnswer,
      HostRpcError,
      ShownConfigurationHostList
    >({
      ...tablePolling,
      queryKey: environmentCloudQueryKey(
        METHOD,
        { environmentId },
        viewerId,
        [],
      ),
      queryFn: () => answers().hostList(environmentId),
      select,
      meta: stampHostRpcMethod(undefined, METHOD),
      enabled:
        args.enabled && cloud !== null && viewerId.length > 0 && authorized,
    }),
  );
}
