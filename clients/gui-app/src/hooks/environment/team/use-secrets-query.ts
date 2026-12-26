import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SecretsList } from "@traycer-clients/shared/environment/configuration-secrets";
import type { SecretHolding } from "@traycer-clients/shared/environment/configuration-secrets-broker";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  secretSavedSince,
  type NamedSecret,
} from "@/components/settings/secrets/listed-secrets";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { secretHoldingsKey } from "@/hooks/environment/team/use-secret-holdings-query";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import {
  useSecretsEnvironment,
  useSecretsRead,
} from "@/hooks/environment/use-environment-secrets-calls";
import { liveSecretsKey } from "@/hooks/environment/use-live-secrets-query";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import {
  anotherDraftInDoubt,
  createsInDoubt,
  sendInDoubt,
  settleCreates,
  type SentSecretCreate,
} from "@/lib/environment/secret-creates-in-doubt";
import {
  askedAfter,
  secretsListAsks,
} from "@/lib/environment/secrets-list-asks";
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
   * The live secrets the app has read last, from the page's list or, where no
   * page is open, from a chat's secret request card; null when neither has.
   */
  readonly lastNamed: (
    environmentId: string | null,
  ) => readonly NamedSecret[] | null;
  /**
   * Asks once through `read`, shows the answer on the page and gives the
   * newest list the page then has: a read asked for later, a poll or another
   * write's, may have answered first. It cancels no read, and the page keeps
   * the later ask whichever answers last (`keepLaterAsked`).
   *
   * Null when no read since has answered. A write whose answer was lost then
   * goes by what was read last, which a poll may have moved since the press.
   */
  readonly readNow: (
    environmentId: string | null,
    read: () => Promise<SecretsList>,
  ) => Promise<SecretsList | null>;
  /** Sends a create, remembered while its answer is unknown. */
  readonly sendCreate: <T>(
    environmentId: string | null,
    sent: SentSecretCreate,
    send: () => Promise<T>,
  ) => Promise<T>;
  /**
   * The key `sent` saved although its answer was lost, from the secrets its
   * press was made on and the newest since; its name is then no longer in doubt.
   * Null when they don't say, or when an earlier press of the name sent
   * something else and may be what landed.
   */
  readonly savedBy: <Listed extends NamedSecret>(
    environmentId: string | null,
    sent: SentSecretCreate,
    before: readonly NamedSecret[] | null,
    now: readonly Listed[],
  ) => Listed | null;
}

export function useSecretsListNow(): SecretsListNow {
  const queryClient = useQueryClient();
  const viewerId = useCloudChatViewerId();
  return useMemo(() => {
    const keyOf = (environmentId: string | null) =>
      environmentCloudQuery(
        "environment.secrets.list",
        { environmentId },
        viewerId,
        [],
      ).queryKey;
    const entryOf = (environmentId: string | null) =>
      queryClient
        .getQueryCache()
        .find({ queryKey: keyOf(environmentId), exact: true });
    const lastRead = (environmentId: string | null) =>
      queryClient.getQueryData<SecretsList>(keyOf(environmentId)) ?? null;
    const inDoubtIn = (environmentId: string | null) =>
      createsInDoubt(queryClient.getQueryCache(), viewerId, environmentId);
    return {
      lastRead,
      lastNamed: (environmentId) => {
        const listed = lastRead(environmentId)?.secrets;
        const held = queryClient.getQueryData<readonly SecretHolding[]>(
          secretHoldingsKey(environmentId, viewerId),
        );
        if (listed === undefined && held === undefined) return null;
        return [
          ...(listed ?? []),
          ...(held ?? []).map(({ id, name }) => ({ secretId: id, name })),
        ];
      },
      readNow: async (environmentId, read) => {
        const asksBefore = secretsListAsks();
        const answer = await read().catch(() => null);
        if (answer !== null) {
          // Only while the entry is there: a sign-out takes it away.
          if (entryOf(environmentId) !== undefined) {
            queryClient.setQueryData<SecretsList>(keyOf(environmentId), answer);
          }
          // This answer is the whole list's: the shorter ones ask for theirs.
          void queryClient
            .invalidateQueries({
              queryKey: liveSecretsKey(environmentId, viewerId),
            })
            .catch(ignoreError);
        }
        const held = lastRead(environmentId);
        return held !== null && askedAfter(held, asksBefore) ? held : answer;
      },
      sendCreate: (environmentId, sent, send) =>
        sendInDoubt(inDoubtIn(environmentId), sent, send),
      savedBy: (environmentId, sent, before, now) => {
        const creates = inDoubtIn(environmentId);
        if (anotherDraftInDoubt(creates, sent)) return null;
        const saved = secretSavedSince(before, now, sent.name);
        if (saved !== null) settleCreates(creates, sent.name);
        return saved;
      },
    };
  }, [queryClient, viewerId]);
}
