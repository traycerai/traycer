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
  botConnectorReadsOf,
  refreshBotConnectorReads,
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
  /** What a Connect runs before Slack holds the handle; null for none. */
  readonly picture: (() => Promise<boolean>) | null;
}

/**
 * `PUT /api/connector-bindings/channels`: answers only once Slack holds the
 * handle, or has retired it. A refusal leaves the channel as it was. A press
 * runs wholly under the client, sign-in and bot it was pressed for: its call
 * and its answer's place in the read come from that press, whatever the
 * section shows by the time it answers. A Connect first settles the bot's
 * picture, and fails, enabling nothing, if that does not land.
 */
export function useBotChannelUpdateMutation(
  bot: ConnectorBotKey,
  /** What a Connect runs before Slack holds the handle; null for none. */
  connectPicture: (() => Promise<boolean>) | null,
): UseMutationResult<SlackConnectedChannel, Error, BotChannelUpdate> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    SlackConnectedChannel,
    Error,
    BotChannelUpdate,
    PressedChannelUpdate
  >(
    (update) => {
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
        picture: update.enabled ? connectPicture : null,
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
  const scope = { client, signIn: pressed.drawn };
  const key = botConnectorQueryKeys.channels(scope, bot);
  // Connecting or disconnecting moves what every other read of the bot
  // lists (its bindings and triggers, its audience, the channels offered),
  // and so may a call that did not answer.
  const refreshEveryRead = (): Promise<void> =>
    refreshBotConnectorReads(queryClient, botConnectorReadsOf(scope, bot));
  const { picture } = pressed;
  if (picture !== null && !(await picture())) {
    throw new BotConnectorSettingsError({ kind: "unavailable" });
  }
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
    await refreshEveryRead();
    return channel;
  } catch (error: unknown) {
    // A known refusal changed nothing; anything else may have moved the
    // install or the handle.
    if (
      !(error instanceof BotConnectorSettingsError) ||
      error.failure.kind !== "channel_refused"
    ) {
      void refreshEveryRead();
    }
    throw error;
  }
}
