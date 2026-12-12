import {
  useMutation,
  useQueryClient,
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
import { liveSignIn } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
  type BotConnectorReadScope,
} from "@/lib/query-keys";

/** Enabling or renaming names the handle; disabling retires it with null. */
export interface BotChannelUpdate {
  readonly installKey: string;
  readonly enabled: boolean;
  readonly handle: string | null;
}

/** The client and session a write was pressed under; its answer updates only their read. */
type ChannelUpdateContext = BotConnectorReadScope;

/**
 * `PUT /api/connector-bindings/channels`: answers only once Slack holds the
 * handle, or has retired it. A refusal leaves the channel as it was.
 */
export function useBotChannelUpdateMutation(
  bot: ConnectorBotKey,
): UseMutationResult<
  SlackConnectedChannel,
  Error,
  BotChannelUpdate,
  ChannelUpdateContext
> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: botConnectorMutationKeys.updateChannel(),
    onMutate: () => ({ client: viewer.client, signIn: viewer.signIn }),
    // Sent only under the sign-in the section was drawn for.
    mutationFn: async (update) => {
      const origin = liveSignIn(viewer.client, viewer.signIn);
      if (origin === null) {
        throw new BotConnectorSettingsError({ kind: "unauthorized" });
      }
      return (
        await sendBotConnectorCall(
          viewer.client,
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
          origin,
        )
      ).channel;
    },
    onSuccess: (channel, _update, context) => {
      queryClient.setQueryData<ReadonlyArray<SlackBotChannel>>(
        botConnectorQueryKeys.channels(context, bot),
        [channel],
      );
    },
    onError: (error, _update, context) => {
      if (context === undefined) return;
      // A known refusal changed nothing; anything else may have moved the
      // install or the handle, so the list is read again.
      if (
        error instanceof BotConnectorSettingsError &&
        error.failure.kind === "channel_refused"
      ) {
        return;
      }
      void queryClient.invalidateQueries({
        queryKey: botConnectorQueryKeys.channels(context, bot),
      });
    },
  });
}
