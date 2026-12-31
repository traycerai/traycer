import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type {
  DiscordDisconnect,
  DiscordDisconnectResponse,
} from "@traycer/protocol/environment/connector-discord-bots";
import {
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { botConnectorMutationKeys } from "@/lib/query-keys";

/** `POST disconnect`: every bot of the environment leaves the servers named. */
export function useDiscordDisconnect(
  environmentId: string | null,
): UseMutationResult<
  DiscordDisconnectResponse["state"],
  Error,
  DiscordDisconnect
> {
  const viewer = useBotConnectorViewer();
  const queries = useQueryClient();
  return usePressCapturedMutation<
    DiscordDisconnectResponse["state"],
    Error,
    DiscordDisconnect,
    BotConnectorViewer
  >(() => viewer, {
    mutationKey: botConnectorMutationKeys.writeDiscord(viewer, environmentId),
    mutationFn: async (write, pressed) => {
      try {
        const { state } = await sendBotConnectorRead(pressed, {
          op: "discord.disconnect",
          write,
        });
        return state;
      } finally {
        // Reaches every bot's own row, too.
        await invalidateBotConnectorSettings(queries);
      }
    },
  });
}
