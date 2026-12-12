import {
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type {
  ConnectorBotKey,
  SlackBotChannel,
  SlackConnectedChannel,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  BotConnectorSettingsError,
  sendBotConnectorCall,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  liveSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";

/** Enabling or renaming names the handle; disabling retires it with null. */
export interface BotChannelUpdate {
  readonly installKey: string;
  readonly enabled: boolean;
  readonly handle: string | null;
}

/** Everything a press runs under, taken when it is pressed. */
interface PressedChannelUpdate {
  readonly queryClient: QueryClient;
  readonly client: BotConnectorSettingsClient;
  readonly drawn: BotConnectorSignIn;
  readonly origin: BotConnectorSignIn;
  readonly bot: ConnectorBotKey;
  readonly onConnected: () => void;
}

/**
 * `PUT /api/connector-bindings/channels`: answers only once Slack holds the
 * handle, or has retired it. A refusal leaves the channel as it was. A press
 * runs wholly under the client, sign-in and bot it was pressed for: its call
 * and its answer's place in the read come from that press, whatever the
 * section shows by the time it answers.
 */
export function useBotChannelUpdateMutation(
  bot: ConnectorBotKey,
  /** Called once Slack holds the bot's handle after a Connect. */
  onConnected: () => void,
): UseMutationResult<SlackConnectedChannel, Error, BotChannelUpdate> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    SlackConnectedChannel,
    Error,
    BotChannelUpdate,
    PressedChannelUpdate
  >(
    () => {
      const drawn = viewer.signIn;
      const origin = liveSignIn(viewer.client, drawn);
      if (drawn === null || origin === null) {
        throw new BotConnectorSettingsError({ kind: "unauthorized" });
      }
      return {
        queryClient,
        client: viewer.client,
        drawn,
        origin,
        bot,
        onConnected,
      };
    },
    {
      mutationKey: botConnectorMutationKeys.updateChannel(),
      mutationFn: (update, pressed) => sendChannelUpdate(update, pressed),
    },
  );
}

async function sendChannelUpdate(
  update: BotChannelUpdate,
  pressed: PressedChannelUpdate,
): Promise<SlackConnectedChannel> {
  const { queryClient, client, bot } = pressed;
  const key = botConnectorQueryKeys.channels(
    { client, signIn: pressed.drawn },
    bot,
  );
  try {
    const { channel } = await sendBotConnectorCall(
      client,
      {
        op: "channels.update",
        write: {
          ...bot,
          provider: "slack",
          installKey: update.installKey,
          enabled: update.enabled,
          handle: update.handle,
        },
      },
      pressed.origin,
    );
    queryClient.setQueryData<ReadonlyArray<SlackBotChannel>>(key, [channel]);
    if (update.enabled && channel.enabled) pressed.onConnected();
    return channel;
  } catch (error: unknown) {
    // A known refusal changed nothing; anything else may have moved the
    // install or the handle, so the list is read again.
    if (
      !(error instanceof BotConnectorSettingsError) ||
      error.failure.kind !== "channel_refused"
    ) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
    throw error;
  }
}
