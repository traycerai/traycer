import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  ConnectorBotPeopleQuery,
  ConnectorBotPeopleResponse,
} from "@traycer/protocol/environment/connector-bot-people";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  isBotConnectorStale,
  refreshBotConnectorReads,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";

type Provider = ConnectorBotPeopleQuery["provider"];
type BotPeople = ConnectorBotPeopleResponse["people"];
export type BotPerson = BotPeople[number];

/** `GET /api/connector-bindings/people`: whom the bot's team answered about in `provider`. */
export function useBotPeopleQuery(
  bot: ConnectorBotKey,
  provider: Provider,
): UseQueryResult<BotPeople> {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<BotPeople>({
      queryKey: botConnectorQueryKeys.people(viewer, bot, provider),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async () =>
        (
          await sendBotConnectorRead(viewer, {
            op: "people.list",
            query: { ...bot, provider },
          })
        ).people,
      enabled: viewer.ready,
      retry: retryBotConnectorRead,
      // Answers are given in chats, so no write of the app's tells of one.
      staleTime: 0,
    }),
  );
}

/**
 * `DELETE /api/connector-bindings/people`: back to nobody having said. It takes
 * back only the answer that was shown: one given since stays, and the list is
 * read again to show it.
 */
export function useBotPersonRemove(
  bot: ConnectorBotKey,
  provider: Provider,
  { person, version }: Pick<BotPerson, "person" | "version">,
): UseMutationResult<void, Error, void> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    void,
    Error,
    void,
    { readonly remove: () => Promise<void> }
  >(
    () => ({
      remove: async () => {
        const queryKey = botConnectorQueryKeys.people(viewer, bot, provider);
        const refresh = () =>
          refreshBotConnectorReads(queryClient, { queryKey });
        try {
          await sendBotConnectorRead(viewer, {
            op: "people.remove",
            query: { ...bot, provider, person, version },
          });
        } catch (error: unknown) {
          if (isBotConnectorStale(error)) return refresh();
          void refresh();
          throw error;
        }
        queryClient.setQueryData<BotPeople>(queryKey, (people) =>
          people?.filter((entry) => entry.person !== person),
        );
        void refresh();
      },
    }),
    {
      mutationKey: botConnectorMutationKeys.removePerson(
        viewer,
        bot,
        provider,
        person,
      ),
      mutationFn: (_variables, pressed) => pressed.remove(),
    },
  );
}
