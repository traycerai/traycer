import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { Server } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useTelegramChannel } from "@/components/task-bots/bot-channels/telegram-channel";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { RunnerHostContext } from "@/providers/runner-host-context";

/** Telegram's part of a bot's Channels: its row, or the tile that adds it. */
function Channel(props: {
  readonly bot: ConnectorBotKey;
  readonly canEdit: boolean;
  readonly locked: boolean;
  readonly removalsOnly: boolean;
}): ReactNode {
  const channel = useTelegramChannel({
    bot: props.bot,
    botName: "Triage Bot",
    canEdit: props.canEdit,
    locked: props.locked,
    removalsOnly: props.removalsOnly,
    takesConnectors: true,
    leave: (then) => then(),
  });
  return (
    <>
      {channel.row}
      {channel.tile === null ? null : (
        <button
          type="button"
          disabled={channel.tile.disabled}
          onClick={channel.tile.onPress}
        >
          Telegram
        </button>
      )}
    </>
  );
}

/** The row under a QueryClient and the fake server's client. */
export function TelegramTree(props: {
  readonly queryClient: QueryClient;
  readonly server: Server;
  readonly runnerHost: IRunnerHost;
  readonly bot: ConnectorBotKey;
  readonly canEdit: boolean;
  readonly locked: boolean;
  readonly removalsOnly: boolean;
}): ReactNode {
  return (
    <QueryClientProvider client={props.queryClient}>
      <RunnerHostContext value={props.runnerHost}>
        <BotConnectorSettingsClientContext value={props.server.client}>
          <Channel
            bot={props.bot}
            canEdit={props.canEdit}
            locked={props.locked}
            removalsOnly={props.removalsOnly}
          />
        </BotConnectorSettingsClientContext>
      </RunnerHostContext>
    </QueryClientProvider>
  );
}
