import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { BotConnectorSettingsFailure } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { useState } from "react";
import { isBotConnectorNotFound } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotGitlabQuery,
  useBotGitlabWrites,
  type BotGitlabWrites,
} from "@/hooks/bot-connectors/use-bot-gitlab";
import { useBotTriggerDescriptorsQuery } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import { gitlabView, type GitlabView } from "./gitlab-channel-model";
import { useGitlabConnect } from "./use-gitlab-connect";

export interface GitlabChannel {
  readonly bot: ConnectorBotKey;
  readonly view: GitlabView;
  readonly writes: BotGitlabWrites;
  readonly editable: boolean;
  /** Removing outlives the bot's sandbox, which locks everything else. */
  readonly removable: boolean;
  /**
   * Puts the bot on GitLab, through a Connect where there is no connection.
   * Null while this person can't, or it isn't known yet.
   */
  readonly add: (() => void) | null;
  readonly dismissRefusal: () => void;
  /** The connection's environment by name, once it is known. */
  readonly environment: string | null;
  readonly reading: boolean;
  readonly retryRead: () => void;
}

/** GitLab in a bot's Channels. Each action applies at once, without Save. */
export function useGitlabChannel(args: {
  readonly bot: ConnectorBotKey;
  /** The bot's own computer. */
  readonly hostId: string;
  readonly removable: boolean;
  readonly sandboxRemoved: boolean;
}): GitlabChannel {
  const { bot, removable } = args;
  const editable = removable && !args.sandboxRemoved;
  const descriptors = useBotTriggerDescriptorsQuery(bot, true);
  const offered =
    descriptors.data?.providers.some(
      ({ provider }) => provider === "gitlab",
    ) === true;
  const query = useBotGitlabQuery(bot, offered);
  const { data } = query;
  const writes = useBotGitlabWrites(bot, removable);
  const unconnected =
    data !== undefined &&
    (data.connection === null || data.connection.state === "ended");
  const [refusal, setRefusal] = useState<string | null>(null);
  const settle = (added: Promise<BotConnectorSettingsFailure | null>): void => {
    void added.then((failure) => {
      if (failure === null) return;
      setRefusal(
        failure.kind === "gitlab_unavailable"
          ? "GitLab isn't responding"
          : "Couldn't add to GitLab",
      );
    });
  };
  const connect = useGitlabConnect({
    bot,
    hostId: args.hostId,
    enabled: offered && unconnected && editable,
    connected: () => settle(writes.addConnected()),
  });
  const press = unconnected
    ? connect.press
    : () => settle(writes.write({ op: "add" }));
  return {
    bot,
    view: gitlabView({
      offered,
      answer: data,
      notFound: isBotConnectorNotFound(query.error),
      failed: query.isError,
      adding: writes.holder === "add",
      attempt: connect.attempt,
      refusal: connect.refusal ?? refusal,
    }),
    writes,
    editable,
    removable,
    add:
      editable && data !== undefined && press !== null
        ? () => {
            setRefusal(null);
            press();
          }
        : null,
    dismissRefusal: () => {
      setRefusal(null);
      connect.dismissRefusal();
    },
    environment: connect.environment,
    reading: query.isFetching,
    retryRead: () => void query.refetch(),
  };
}
