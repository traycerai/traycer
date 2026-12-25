import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  readDiscordAccount,
  unlinkDiscordAccount,
} from "@traycer-clients/shared/environment/configuration-connectors";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { DiscordAccount } from "@traycer/protocol/environment/connector-discord-pages";
import { useReadOnFocus } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { openCloud } from "@/hooks/environment/use-github-person-link";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  environmentMutationKeys,
  environmentQueryKeys,
} from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * The person's own Discord account in an environment, asked for while `shown`.
 * People link it in Discord and in the browser, so every return to the window
 * reads again.
 */
export function useDiscordAccountQuery(
  environmentId: string | null,
  shown: boolean,
): UseQueryResult<DiscordAccount> {
  const source = useEnvironmentCloud();
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const enabled =
    shown &&
    environmentId !== null &&
    source !== null &&
    viewerId.length > 0 &&
    authorized;
  const query = useQuery(
    // `source` is the sign-in of the viewer the key already names; adding it
    // would refetch on its identity alone.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions<DiscordAccount>({
      queryKey: environmentQueryKeys.discordAccount(viewerId, environmentId),
      meta: signInReadMeta(viewerId, null),
      queryFn: ({ signal }) =>
        environmentId === null
          ? { linked: false, name: null }
          : readDiscordAccount(openCloud(source), environmentId, signal),
      enabled,
      staleTime: 0,
      refetchOnWindowFocus: "always",
    }),
  );
  useReadOnFocus(query, enabled);
  return query;
}

/** Unlinks the person's own Discord account, on the sign-in that pressed. */
export function useDiscordAccountUnlink(): UseMutationResult<
  DiscordAccount,
  Error,
  string
> {
  const source = useEnvironmentCloud();
  const viewerId = useCloudChatViewerId();
  const queries = useQueryClient();
  const keyOf = (environmentId: string) =>
    environmentQueryKeys.discordAccount(viewerId, environmentId);
  return usePressCapturedMutation<
    DiscordAccount,
    Error,
    string,
    EnvironmentCloud
  >(() => openCloud(source), {
    mutationKey: environmentMutationKeys.discordAccountUnlink(),
    mutationFn: (environmentId, cloud) =>
      unlinkDiscordAccount(cloud, environmentId),
    onSuccess: async (account, environmentId) => {
      const queryKey = keyOf(environmentId);
      // A read that began before the unlink would put the account back.
      await queries.cancelQueries({ queryKey });
      queries.setQueryData<DiscordAccount>(queryKey, account);
    },
    onError: (_error, environmentId) =>
      queries.invalidateQueries({ queryKey: keyOf(environmentId) }),
  });
}
