import {
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type {
  BotChannel,
  BotChannelWrite,
  ConnectedBotChannel,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import type { BotChannelsRead } from "@/hooks/bot-connectors/use-bot-channels-query";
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

type WithoutBot<T> = T extends unknown ? Omit<T, keyof ConnectorBotKey> : never;

/**
 * Turning the bot on or off for a platform's install. For Slack, enabling
 * or renaming names the handle and disabling retires it with null; enabling
 * Discord or Teams names the channel the bot answers in.
 */
export type BotChannelUpdate = WithoutBot<BotChannelWrite>;

/** The list with `channel` in its platform's place; other platforms keep theirs. */
export function withChannel(
  channels: ReadonlyArray<BotChannel>,
  channel: ConnectedBotChannel,
): ReadonlyArray<BotChannel> {
  return channels.map((current) =>
    current.provider === channel.provider ? channel : current,
  );
}

/** Everything a press runs under, taken when it is pressed. */
interface PressedChannelUpdate {
  readonly queryClient: QueryClient;
  readonly client: BotConnectorSettingsClient;
  readonly drawn: BotConnectorSignIn;
  readonly bot: ConnectorBotKey;
  /** What a Slack Connect runs before Slack holds the handle; null for none. */
  readonly picture: (() => Promise<void>) | null;
}

/**
 * `PUT /api/connector-bindings/channels`: answers only once the platform
 * holds the bot (for Slack, the handle), or has dropped it. A refusal leaves
 * the channel as it was. A press
 * runs wholly under the client, sign-in and bot it was pressed for: its call
 * and its answer's place in the read come from that press, whatever the
 * section shows by the time it answers. A Slack Connect first sends the bot's
 * picture, and goes on whether or not that lands.
 */
export function useBotChannelUpdateMutation(
  bot: ConnectorBotKey,
  /** What a Slack Connect runs before Slack holds the handle. */
  connectPicture: () => Promise<void>,
): UseMutationResult<ConnectedBotChannel, Error, BotChannelUpdate> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    ConnectedBotChannel,
    Error,
    BotChannelUpdate,
    PressedChannelUpdate
  >(
    (update) => {
      const drawn = viewer.signIn;
      if (drawn === null || liveSignIn(viewer.client, drawn) === null) {
        throw new BotConnectorSettingsError({ kind: "unauthorized" });
      }
      return {
        queryClient,
        client: viewer.client,
        drawn,
        bot,
        picture:
          update.enabled && update.provider === "slack" ? connectPicture : null,
      };
    },
    {
      mutationKey: botConnectorMutationKeys.updateChannel(viewer, bot),
      mutationFn: (update, pressed) => sendChannelUpdate(update, pressed),
    },
  );
}

async function sendChannelUpdate(
  update: BotChannelUpdate,
  pressed: PressedChannelUpdate,
): Promise<ConnectedBotChannel> {
  const { queryClient, client, bot } = pressed;
  const scope = { client, signIn: pressed.drawn };
  const key = botConnectorQueryKeys.channels(scope, bot);
  // Connecting or disconnecting moves what every other read of the bot
  // lists (its bindings and triggers, its audience, the channels offered),
  // and so may a call that did not answer.
  const refreshEveryRead = (): Promise<void> =>
    refreshBotConnectorReads(queryClient, botConnectorReadsOf(scope, bot));
  const before = queryClient.getQueryData<BotChannelsRead>(key);
  if (serviceUnread(before, update.provider))
    throw new BotConnectorSettingsError({ kind: "unavailable" });
  await pressed.picture?.();
  const current = queryClient.getQueryData<BotChannelsRead>(key);
  if (
    serviceUnread(current, update.provider) ||
    (before !== undefined &&
      !current?.channels.some(
        (entry) =>
          entry.provider === update.provider &&
          entry.state === "connected" &&
          entry.installKey === update.installKey,
      ))
  )
    throw new BotConnectorSettingsError({ kind: "unavailable" });
  // The same sign-in's token may have been replaced while the picture was sent.
  const origin = liveSignIn(client, pressed.drawn);
  if (origin === null) {
    throw new BotConnectorSettingsError({ kind: "unauthorized" });
  }
  try {
    const { channel } = await sendBotConnectorCall(
      client,
      { op: "channels.update", write: channelWriteOf(bot, update) },
      origin,
    );
    queryClient.setQueryData<BotChannelsRead>(key, (current) =>
      current === undefined
        ? { channels: [channel], mayChange: true }
        : { ...current, channels: withChannel(current.channels, channel) },
    );
    await refreshEveryRead();
    return channel;
  } catch (error: unknown) {
    // A known refusal changed nothing; anything else may have moved the
    // install or the handle.
    if (
      !(error instanceof BotConnectorSettingsError) ||
      error.failure.kind !== "channel_refused"
    ) {
      await refreshEveryRead();
    }
    throw error;
  }
}

function channelWriteOf(
  bot: ConnectorBotKey,
  update: BotChannelUpdate,
): BotChannelWrite {
  return { ...bot, ...update };
}
