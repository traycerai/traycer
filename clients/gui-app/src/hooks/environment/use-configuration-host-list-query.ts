import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { EnvironmentHostListResponseV13 } from "@traycer/protocol/host/environment/contracts";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  noteHostListReadStarted,
  withAnsweredDesiredVersions,
} from "@/hooks/environment/answered-desired-versions";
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

/** An environment's hosts, as authn answers them on the viewer's session. */
export function useConfigurationHostListQuery(args: {
  readonly environmentId: string;
  readonly enabled: boolean;
  readonly poll: boolean;
  readonly gcTime?: number | undefined;
}): UseQueryResult<EnvironmentHostListResponseV13, HostRpcError> {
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
    queryOptions<EnvironmentHostListResponseV13, HostRpcError>({
      ...tablePolling,
      ...environmentCloudQuery(METHOD, { environmentId }, viewerId, []),
      queryFn: async () => {
        const readOrder = noteHostListReadStarted();
        const answer = await answers().hostList(environmentId);
        return withAnsweredDesiredVersions(answer, readOrder);
      },
      ...(args.gcTime === undefined ? {} : { gcTime: args.gcTime }),
      enabled:
        args.enabled && cloud !== null && viewerId.length > 0 && authorized,
    }),
  );
}
