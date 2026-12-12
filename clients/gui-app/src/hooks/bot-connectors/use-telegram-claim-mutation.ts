import type { UseMutationResult } from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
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
import { useOpenLink } from "@/lib/links/open-link";
import { botConnectorMutationKeys } from "@/lib/query-keys";

interface PressedClaim {
  readonly client: BotConnectorSettingsClient;
  readonly origin: BotConnectorSignIn;
  readonly bot: ConnectorBotKey;
}

/**
 * Telegram's Connect: asks the server for the link that has Telegram make
 * this bot its own Telegram bot, and opens it; the person confirms in
 * Telegram. The press runs under the sign-in and bot it was pressed for.
 * Nothing here holds or shows a token; `onOpened` starts the channels
 * read's wait for Telegram to read connected.
 */
export function useTelegramClaimMutation(
  bot: ConnectorBotKey,
  onOpened: () => void,
): UseMutationResult<void, Error, void> {
  const viewer = useBotConnectorViewer();
  const openLink = useOpenLink();
  return usePressCapturedMutation<void, Error, void, PressedClaim>(
    () => {
      const origin = liveSignIn(viewer.client, viewer.signIn);
      if (origin === null) {
        throw new BotConnectorSettingsError({ kind: "unauthorized" });
      }
      return { client: viewer.client, origin, bot };
    },
    {
      mutationKey: botConnectorMutationKeys.claimTelegram(),
      mutationFn: async (_variables, pressed) => {
        const { url } = await sendBotConnectorCall(
          pressed.client,
          { op: "channels.claim", bot: pressed.bot },
          pressed.origin,
        );
        await openLink(url, "auth", null);
        onOpened();
      },
    },
  );
}
