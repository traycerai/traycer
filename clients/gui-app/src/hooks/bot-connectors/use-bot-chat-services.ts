import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ChatService,
  ChatServiceWrite,
} from "@traycer/protocol/environment/connector-chat-services";
import {
  botConnectorReadsOf,
  BotConnectorSettingsError,
  refreshBotConnectorReads,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  useReadOnFocus,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  mergeServices,
  serviceUnread,
} from "@/hooks/bot-connectors/service-unread";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";

const STALE_MS = 60_000;
/** Slack says once a minute that it holds messages back. */
export const PAUSED_POLL_MS = 60_000;
const ADMIN_POLL_MS = 15 * 60_000;

export type ChatServices = {
  readonly services: readonly ChatService[];
  readonly failed?: readonly string[] | undefined;
} | null;

function changesOutside(services: ChatServices | undefined): boolean {
  return (services?.services ?? []).some(
    (service) =>
      service.waiting !== null ||
      service.permissions !== null ||
      service.pausedSince !== null ||
      service.removed,
  );
}

/**
 * `GET /api/connector-bindings/chat-services`: what the bot's chat services say
 * beyond the channel list. Null from a server without the route.
 */
export function useBotChatServicesQuery(
  bot: ConnectorBotKey,
  enabled: boolean,
): UseQueryResult<ChatServices> {
  const viewer = useBotConnectorViewer();
  const query = useQuery(
    queryOptions<ChatServices>({
      queryKey: botConnectorQueryKeys.chatServices(viewer, bot),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async ({ client, queryKey }) => {
        const answer = await sendBotConnectorRead(viewer, {
          op: "chat-services.list",
          bot,
        });
        if (answer.services === null) return null;
        const previous = client.getQueryData<ChatServices>(queryKey);
        return {
          services: mergeServices(answer, answer.services, previous?.services),
          failed: answer.failed,
        };
      },
      enabled: viewer.ready && enabled,
      retry: retryBotConnectorRead,
      staleTime: STALE_MS,
      refetchOnWindowFocus: (query) =>
        changesOutside(query.state.data) ? "always" : false,
      refetchInterval: (query) => {
        const { data } = query.state;
        if (data?.services.some((service) => service.pausedSince !== null))
          return PAUSED_POLL_MS;
        return changesOutside(data) ? ADMIN_POLL_MS : false;
      },
    }),
  );
  useReadOnFocus(query, viewer.ready && enabled && changesOutside(query.data));
  return query;
}

export type ChatServicePress = Pick<ChatServiceWrite, "provider" | "action">;

interface PressedChatService {
  readonly queryClient: QueryClient;
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
}

export async function writeChatService(
  press: ChatServicePress,
  { queryClient, viewer, bot }: PressedChatService,
): Promise<string | null> {
  try {
    const { openUrl } = await sendBotConnectorRead(viewer, {
      op: "chat-services.update",
      write: { ...bot, ...press },
    });
    return openUrl;
  } finally {
    await refreshBotConnectorReads(
      queryClient,
      botConnectorReadsOf(viewer, bot),
    );
  }
}

/** `PUT` on the same route. Answers the service's page to open, if any. */
export function useChatServicePress(
  bot: ConnectorBotKey,
): UseMutationResult<string | null, Error, ChatServicePress> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    string | null,
    Error,
    ChatServicePress,
    PressedChatService
  >(() => ({ queryClient, viewer, bot }), {
    mutationKey: botConnectorMutationKeys.writeChatService(viewer, bot),
    mutationFn: async (press, pressed) => {
      const assertRead = () => {
        const status = pressed.queryClient.getQueryState<ChatServices>(
          botConnectorQueryKeys.chatServices(pressed.viewer, pressed.bot),
        );
        if (
          status?.status === "error" ||
          serviceUnread(status?.data, press.provider)
        )
          throw new BotConnectorSettingsError({ kind: "unavailable" });
      };
      assertRead();
      const url = await writeChatService(press, pressed);
      if (press.action === "dismiss") assertRead();
      return url;
    },
  });
}
