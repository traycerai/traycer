import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorServiceName,
  ConnectorServiceNameQuery,
} from "@traycer/protocol/environment/connector-service-name";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";
import {
  BotConnectorSettingsError,
  botConnectorReadsOf,
  refreshBotConnectorReads,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "./bot-connector-settings-read";

export type NameProvider = ConnectorServiceNameQuery["provider"];
type Target = ConnectorServiceName & { readonly installKey: string };
export type ServiceNames = readonly [Target, ...Target[]];

interface NameEdit {
  readonly targets: ServiceNames;
  readonly name: string | null;
}

export interface BotServiceName {
  readonly query: UseQueryResult<ServiceNames | null>;
  readonly save: UseMutationResult<void, Error, NameEdit>;
  readonly key: string;
}

/** GitHub can share a single address across accounts. Never edit just the subset that answered. */
async function readNames(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  provider: NameProvider,
  installs: readonly string[],
): Promise<ServiceNames | null> {
  const answers = await Promise.all(
    installs.map(async (installKey) => {
      const { name } = await sendBotConnectorRead(viewer, {
        op: "service-name.get",
        query: { ...bot, provider, installKey },
      });
      return name === null ? null : { ...name, installKey };
    }),
  );
  const supported = answers.filter((answer) => answer !== null);
  const first = supported.at(0);
  if (first === undefined) return null;
  if (
    supported.length !== installs.length ||
    supported.some((other) => other.name !== first.name)
  )
    throw new BotConnectorSettingsError({ kind: "stale" });
  return [first, ...supported.slice(1)];
}

export function useBotServiceName(
  bot: ConnectorBotKey,
  provider: NameProvider,
  installs: readonly string[],
  disabled: boolean,
): BotServiceName {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  const maySave = useLiveFlag(viewer.ready && installs.length > 0 && !disabled);
  const query = useQuery(
    queryOptions({
      queryKey: botConnectorQueryKeys.serviceName(
        viewer,
        bot,
        provider,
        installs,
      ),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: () => readNames(viewer, bot, provider, installs),
      enabled: viewer.ready && installs.length > 0,
      retry: retryBotConnectorRead,
      staleTime: 0,
    }),
  );
  const mutationKey = botConnectorMutationKeys.serviceName(
    viewer,
    bot,
    provider,
    installs,
  );
  const save = usePressCapturedMutation<
    void,
    Error,
    NameEdit,
    BotConnectorViewer
  >(() => viewer, {
    mutationKey,
    scope:
      provider === "github"
        ? { id: botConnectorMutationKeys.githubWrites(viewer, bot).join(":") }
        : { id: mutationKey.join(":") },
    mutationFn: async (
      { targets, name }: NameEdit,
      pressed: BotConnectorViewer,
    ) => {
      if (!maySave())
        throw new BotConnectorSettingsError({ kind: "forbidden" });
      const { installKey, version } = targets[0];
      const write =
        provider === "github" && targets.length > 1
          ? {
              ...bot,
              provider: "github" as const,
              targets: targets.map(({ installKey, version }) => ({
                installKey,
                version,
              })),
              name,
            }
          : { ...bot, provider, installKey, version, name };
      try {
        await sendBotConnectorRead(pressed, {
          op: "service-name.update",
          write,
        });
      } catch (error) {
        // A later account can lose a race after an earlier one was saved.
        if ("targets" in write)
          void refreshBotConnectorReads(client, {
            queryKey: botConnectorQueryKeys.mentions(pressed, bot),
          });
        throw error;
      }
      void refreshBotConnectorReads(client, botConnectorReadsOf(pressed, bot));
      if (provider === "jira")
        void client.invalidateQueries({
          queryKey: botConnectorQueryKeys.jiraAppBotsPrefix,
        });
    },
  });
  return { query, save, key: mutationKey[1] };
}
