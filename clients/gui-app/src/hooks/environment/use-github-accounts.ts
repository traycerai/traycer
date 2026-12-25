import {
  queryOptions,
  useQuery,
  type QueryFunctionContext,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  GithubAccountRefused,
  readGithubAccounts,
  readGithubRepositoryNames,
  readGithubUnlinkLoss,
} from "@traycer-clients/shared/environment/configuration-github-accounts";
import {
  EnvironmentCloudError,
  NEEDS_CONNECTION_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import type {
  GithubAccountList,
  GithubRepositoryNames,
  GithubUnlinkLoss,
} from "@traycer/protocol/environment/github-accounts";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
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
import {
  orReread,
  unlinkGithubUser,
  type GithubOperationScope,
} from "./github-account-operations";
import { connectorServicesScopeKey } from "./use-connector-services";

/** Whether GitHub is only reached again once the person signs in there. */
export function needsGithubSignIn(error: Error | null): boolean {
  return (
    error instanceof GithubAccountRefused &&
    error.code === "github_sign_in_required"
  );
}

/** Whether the sign-in is no longer the one the person was asked about. */
export function githubSignInChanged(error: Error): boolean {
  return (
    error instanceof GithubAccountRefused && error.code === "revision_conflict"
  );
}

/** One read with the viewer's own GitHub user. Nothing of it is kept. */
function useGithubRead<T>(
  environmentId: string,
  key: (environmentId: string, viewerId: string) => readonly string[],
  read: (cloud: EnvironmentCloud, signal: AbortSignal) => Promise<T>,
): UseQueryResult<T> {
  const source = useEnvironmentCloud();
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const queryFn = async ({
    client,
    signal,
  }: QueryFunctionContext): Promise<T> => {
    if (source === null)
      throw new EnvironmentCloudError(
        "no_response",
        NEEDS_CONNECTION_MESSAGE.settings,
      );
    try {
      return await read(source(), signal);
    } catch (error) {
      // GitHub's row says that the sign-in ended too, once it is read again.
      if (error instanceof Error && needsGithubSignIn(error))
        void client.invalidateQueries({
          queryKey: connectorServicesScopeKey(environmentId, viewerId),
        });
      throw error;
    }
  };
  return useQuery(
    queryOptions({
      queryKey: key(environmentId, viewerId),
      meta: signInReadMeta(viewerId, null),
      queryFn,
      enabled: source !== null && viewerId.length > 0 && authorized,
      staleTime: 0,
      gcTime: 0,
      retry: false,
    }),
  );
}

export function useGithubAccountListQuery(
  environmentId: string,
): UseQueryResult<GithubAccountList> {
  return useGithubRead(
    environmentId,
    environmentQueryKeys.githubAccountList,
    (cloud, signal) => readGithubAccounts(cloud, environmentId, signal),
  );
}

export function useGithubRepositoryNamesQuery(
  environmentId: string,
  installationId: string,
): UseQueryResult<GithubRepositoryNames> {
  return useGithubRead(
    environmentId,
    (environment, viewerId) =>
      environmentQueryKeys.githubRepositoryNames(
        environment,
        viewerId,
        installationId,
      ),
    (cloud, signal) =>
      readGithubRepositoryNames(cloud, environmentId, installationId, signal),
  );
}

/** What a GitHub user's Unlink costs, and the sign-in it was read for. */
export interface GithubUnlinkCost {
  readonly loss: GithubUnlinkLoss;
  readonly version: string;
}

/** Reads what unlinking the GitHub user the given version names would cost. */
export function useGithubUnlinkCostMutation(
  capture: () => GithubOperationScope,
): UseMutationResult<GithubUnlinkCost, Error, string> {
  return usePressCapturedMutation<
    GithubUnlinkCost,
    Error,
    string,
    GithubOperationScope
  >(capture, {
    mutationKey: environmentMutationKeys.githubUnlinkCost(),
    mutationFn: async (version, scope) => ({
      loss: await orReread(scope, () =>
        readGithubUnlinkLoss(scope.cloud, scope.environmentId),
      ),
      version,
    }),
  });
}

/** Ends the GitHub user the given version names, for the sign-in that pressed. */
export function useGithubUnlinkMutation(
  capture: () => GithubOperationScope,
): UseMutationResult<void, Error, string> {
  return usePressCapturedMutation<void, Error, string, GithubOperationScope>(
    capture,
    {
      mutationKey: environmentMutationKeys.githubUnlink(),
      mutationFn: (version, scope) => unlinkGithubUser(scope, version),
    },
  );
}
