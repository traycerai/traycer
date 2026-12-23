import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SecretsList } from "@traycer-clients/shared/environment/configuration-secrets";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import {
  useSecretsEnvironment,
  useSecretsRead,
} from "@/hooks/environment/use-environment-secrets-calls";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import type { HostRpcRegistry } from "@/lib/host";

/** Where the page names none (a Local pick), the environment its host runs. */
export function useEnvironmentSecretsQuery(
  client: HostClient<HostRpcRegistry>,
) {
  const { environmentId, resolved } = useSecretsEnvironment(
    usePoolTierHostClient(client),
  );
  return useSecretsRead({
    method: "environment.secrets.list",
    params: { environmentId },
    enabled: resolved,
    poll: true,
  });
}

/** The page's list, for a write that must know what the list says now. */
interface SecretsListNow {
  /** The list the page last read; null before its first answer. */
  readonly lastRead: (environmentId: string | null) => SecretsList | null;
  /**
   * Asks once through `read` and shows the answer on the page; null when it
   * failed. The page's own refetch cannot be waited on instead: a reload of
   * its query answers a waiting refetch with the list it had.
   */
  readonly readNow: (
    environmentId: string | null,
    read: () => Promise<SecretsList>,
  ) => Promise<SecretsList | null>;
}

export function useSecretsListNow(): SecretsListNow {
  const queryClient = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const keyOf = useCallback(
    (environmentId: string | null) =>
      environmentCloudQuery(
        "environment.secrets.list",
        { environmentId },
        viewerId,
        [],
      ).queryKey,
    [viewerId],
  );
  return useMemo(
    () => ({
      lastRead: (environmentId) =>
        queryClient.getQueryData<SecretsList>(keyOf(environmentId)) ?? null,
      readNow: async (environmentId, read) => {
        const list = await read().catch(() => null);
        if (list === null) return null;
        const queryKey = keyOf(environmentId);
        // A read already out was asked earlier: its answer is the older one.
        await queryClient.cancelQueries({ queryKey, exact: true });
        // Only while the entry is there: a sign-out takes it away.
        if (queryClient.getQueryState(queryKey) !== undefined) {
          queryClient.setQueryData<SecretsList>(queryKey, list);
        }
        return list;
      },
    }),
    [queryClient, keyOf],
  );
}
