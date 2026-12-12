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
import {
  writeSignIn,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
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

/** The viewer and client a write was sent under; its answer updates only their read. */
interface ChannelUpdateContext {
  readonly client: BotConnectorSettingsClient;
  readonly viewerUserId: string | null;
}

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
    onMutate: () => ({ client: viewer.client, viewerUserId: viewer.userId }),
    // Sent only under the sign-in the section was drawn for.
    mutationFn: async (update) => {
      const origin = writeSignIn(viewer.client, viewer.signIn);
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
        botConnectorQueryKeys.channels(
          context.client,
          context.viewerUserId,
          bot,
        ),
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
        queryKey: botConnectorQueryKeys.channels(
          context.client,
          context.viewerUserId,
          bot,
        ),
      });
    },
  });
}
