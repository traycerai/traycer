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
  BotWebhook,
  IssuedBotWebhook,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  BotConnectorSettingsError,
  botConnectorReadsOf,
  refreshBotConnectorReads,
  retryBotConnectorRead,
  sendBotConnectorCall,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  liveSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";

/** `GET /api/connector-bindings/webhook`: the bot's webhook address, or null without one. */
export function useBotWebhookQuery(
  bot: ConnectorBotKey,
): UseQueryResult<BotWebhook | null> {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<BotWebhook | null>({
      queryKey: botConnectorQueryKeys.webhook(viewer, bot),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async () =>
        (await sendBotConnectorRead(viewer, { op: "webhook.get", bot }))
          .webhook,
      enabled: viewer.ready,
      retry: retryBotConnectorRead,
    }),
  );
}

interface PressedWebhook {
  readonly queryClient: QueryClient;
  readonly client: BotConnectorSettingsClient;
  readonly drawn: BotConnectorSignIn;
  readonly origin: BotConnectorSignIn;
  readonly bot: ConnectorBotKey;
}

function usePressedWebhook(
  bot: ConnectorBotKey,
  viewer: BotConnectorViewer,
): () => PressedWebhook {
  const queryClient = useQueryClient();
  return () => {
    const drawn = viewer.signIn;
    const origin = liveSignIn(viewer.client, drawn);
    if (drawn === null || origin === null) {
      throw new BotConnectorSettingsError({ kind: "unauthorized" });
    }
    return { queryClient, client: viewer.client, drawn, origin, bot };
  };
}

/**
 * Creating or removing a webhook also binds or unbinds it to the bot, and a
 * call that did not answer may have done either, so every read of the bot
 * is asked again whatever the answer.
 */
async function sendWebhookWrite<T>(
  pressed: PressedWebhook,
  write: () => Promise<T>,
  shown: (answer: T) => BotWebhook | null,
): Promise<T> {
  const scope = { client: pressed.client, signIn: pressed.drawn };
  try {
    const answer = await write();
    pressed.queryClient.setQueryData<BotWebhook | null>(
      botConnectorQueryKeys.webhook(scope, pressed.bot),
      shown(answer),
    );
    return answer;
  } finally {
    void refreshBotConnectorReads(
      pressed.queryClient,
      botConnectorReadsOf(scope, pressed.bot),
    );
  }
}

/** `POST /api/connector-bindings/webhook`: the only answer that carries the key. */
export function useBotWebhookCreateMutation(
  bot: ConnectorBotKey,
): UseMutationResult<IssuedBotWebhook, Error, void> {
  const viewer = useBotConnectorViewer();
  return usePressCapturedMutation<
    IssuedBotWebhook,
    Error,
    void,
    PressedWebhook
  >(usePressedWebhook(bot, viewer), {
    mutationKey: botConnectorMutationKeys.createWebhook(viewer, bot),
    mutationFn: (_variables, pressed) =>
      sendWebhookWrite(
        pressed,
        async () => {
          const { webhook } = await sendBotConnectorCall(
            pressed.client,
            { op: "webhook.create", bot: pressed.bot },
            pressed.origin,
          );
          return webhook;
        },
        ({ installKey, url }) => ({ installKey, url }),
      ),
  });
}

/** `DELETE /api/connector-bindings/webhook`: disconnects the webhook and unbinds it. */
export function useBotWebhookRemoveMutation(
  bot: ConnectorBotKey,
): UseMutationResult<void, Error, void> {
  const viewer = useBotConnectorViewer();
  return usePressCapturedMutation<void, Error, void, PressedWebhook>(
    usePressedWebhook(bot, viewer),
    {
      mutationKey: botConnectorMutationKeys.removeWebhook(viewer, bot),
      mutationFn: (_variables, pressed) =>
        sendWebhookWrite(
          pressed,
          async () => {
            await sendBotConnectorCall(
              pressed.client,
              { op: "webhook.remove", bot: pressed.bot },
              pressed.origin,
            );
          },
          () => null,
        ),
    },
  );
}
