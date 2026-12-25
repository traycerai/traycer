import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { EnvironmentHostSummaries } from "@traycer-clients/shared/environment/configuration-hosts";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { hostListKeyIdentity } from "@/hooks/environment/environment-host-list-key";
import {
  environmentCloudQuery,
  useEnvironmentCloud,
  useEnvironmentCloudAnswers,
} from "@/hooks/environment/use-environment-cloud";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const METHOD = "environment.host.list";

/** An environment's hosts for its Settings pages, as authn answers them on the viewer's session. */
export function useConfigurationHostListQuery(args: {
  readonly environmentId: string;
  readonly enabled: boolean;
  readonly poll: boolean;
  readonly gcTime?: number | undefined;
}): UseQueryResult<EnvironmentHostSummaries, HostRpcError> {
  const { environmentId } = args;
  const cloud = useEnvironmentCloud();
  const answers = useEnvironmentCloudAnswers();
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const queryClient = useQueryClient();
  const tablePolling = getConditionPollEpisodeCoordinator(
    queryClient,
  ).pollOptionsFor(METHOD, args.poll);
  return useQuery(
    queryOptions<EnvironmentHostSummaries, HostRpcError>({
      ...tablePolling,
      ...environmentCloudQuery(
        METHOD,
        { environmentId },
        viewerId,
        hostListKeyIdentity("left-out"),
      ),
      queryFn: () => answers().hostList(environmentId, "left-out"),
      ...(args.gcTime === undefined ? {} : { gcTime: args.gcTime }),
      enabled:
        args.enabled && cloud !== null && viewerId.length > 0 && authorized,
    }),
  );
}
