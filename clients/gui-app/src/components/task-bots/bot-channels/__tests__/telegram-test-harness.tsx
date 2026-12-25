import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  BOT,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useTelegramChannel } from "@/components/task-bots/bot-channels/telegram-channel";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { RunnerHostContext } from "@/providers/runner-host-context";

/** Telegram's part of a bot's Channels: its row, or the press that adds it. */
function Channel(props: {
  readonly canEdit: boolean;
  readonly removalsOnly: boolean;
}): ReactNode {
  const channel = useTelegramChannel({
    bot: BOT,
    botName: "Triage Bot",
    offered: true,
    canEdit: props.canEdit,
    locked: false,
    removalsOnly: props.removalsOnly,
    leave: (then) => then(),
  });
  return (
    <>
      {channel.row}
      {channel.add === null ? null : (
        <button type="button" onClick={channel.add}>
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
  readonly canEdit: boolean;
  readonly removalsOnly: boolean;
}): ReactNode {
  return (
    <QueryClientProvider client={props.queryClient}>
      <RunnerHostContext value={props.runnerHost}>
        <BotConnectorSettingsClientContext value={props.server.client}>
          <Channel canEdit={props.canEdit} removalsOnly={props.removalsOnly} />
        </BotConnectorSettingsClientContext>
      </RunnerHostContext>
    </QueryClientProvider>
  );
}
