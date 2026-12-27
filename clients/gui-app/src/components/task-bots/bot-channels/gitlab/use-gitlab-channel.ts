import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { GitlabBotResponse } from "@traycer/protocol/environment/gitlab-bots";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import type { BotConnectorSettingsFailure } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { useState } from "react";
import { botConnectorRefusal } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotGitlabQuery,
  useBotGitlabWrites,
  type BotGitlabWrites,
} from "@/hooks/bot-connectors/use-bot-gitlab";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { useBotTriggerDescriptorsQuery } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import { useNegotiatedStreamMethodVersion } from "@/hooks/host/use-host-supports-method";
import { gitlabView, type GitlabView } from "./gitlab-channel-model";
import { useGitlabConnect } from "./use-gitlab-connect";

export interface GitlabChannel {
  readonly bot: ConnectorBotKey;
  /** GitLab's last answer. */
  readonly answer: GitlabBotResponse | undefined;
  readonly view: GitlabView;
  readonly descriptorUnread: boolean;
  readonly writes: BotGitlabWrites;
  readonly editable: boolean;
  /** Removing outlives the bot's sandbox, which locks everything else. */
  readonly removable: boolean;
  /** The bot's computer is known to be older than outside conversations. */
  readonly hostTooOld: boolean;
  /**
   * Puts the bot on GitLab. Where there is no connection it connects first, in
   * Connectors when this person can't from here. Null while nothing here may
   * change, or it isn't known yet how to add the bot.
   */
  readonly add: (() => void) | null;
  readonly dismissRefusal: () => void;
  /** Opens GitLab's projects in Connectors. */
  readonly openConnectors: () => void;
  /** The connection's environment by name, once it is known. */
  readonly environment: string | null;
  readonly reading: boolean;
  readonly readFailed: boolean;
  readonly retryRead: () => void;
}

function isHostTooOld(chatLine: SchemaVersion | null): boolean {
  return (
    chatLine !== null &&
    (chatLine.major < 1 ||
      (chatLine.major === 1 &&
        chatLine.minor < CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR))
  );
}

/** What somebody may do here now, of the three things there are to do. */
function gitlabRights(args: {
  readonly writable: boolean;
  readonly mayChange: boolean;
  readonly sandboxRemoved: boolean;
}): {
  readonly removable: boolean;
  readonly editable: boolean;
  /** Connectors says who can connect GitLab to somebody who can't. */
  readonly askable: boolean;
} {
  const removable = args.writable && args.mayChange;
  return {
    removable,
    editable: removable && !args.sandboxRemoved,
    askable: args.writable && !args.sandboxRemoved,
  };
}

function useGitlabRead(bot: ConnectorBotKey) {
  const descriptors = useBotTriggerDescriptorsQuery(bot, true);
  const unread = serviceUnread(descriptors.data, "gitlab");
  const offered =
    unread ||
    descriptors.data?.providers.some(
      ({ provider }) => provider === "gitlab",
    ) === true;
  const query = useBotGitlabQuery(bot, offered);
  const { data } = query;
  const unconnected =
    data !== undefined &&
    (data.connection === null || data.connection.state === "ended");
  const retryRead = (): void => {
    if (unread) void descriptors.refetch();
    if (
      !unread ||
      (query.isError && botConnectorRefusal(query.error) !== "not_found")
    )
      void query.refetch();
  };
  return {
    query,
    data,
    offered,
    unconnected,
    unread,
    reading: query.isFetching || (unread && descriptors.isFetching),
    retryRead,
  };
}

/** GitLab in a bot's Channels. Each action applies at once, without Save. */
export function useGitlabChannel(args: {
  readonly bot: ConnectorBotKey;
  /** The bot's own computer. */
  readonly hostId: string;
  /** This window may write now. */
  readonly writable: boolean;
  /** False for a bot's owner who may not change what it is connected to. */
  readonly mayChange: boolean;
  readonly sandboxRemoved: boolean;
  /** Opens GitLab in Connectors, and calls back once it is connected. */
  readonly openConnectors: (connected: () => void) => void;
}): GitlabChannel {
  const { bot, openConnectors } = args;
  const { removable, editable, askable } = gitlabRights(args);
  const hostTooOld = isHostTooOld(
    useNegotiatedStreamMethodVersion(args.hostId, "chat.subscribe"),
  );
  const { query, data, offered, unconnected, unread, reading, retryRead } =
    useGitlabRead(bot);
  const writes = useBotGitlabWrites(bot, removable);
  /** Why the last press put the bot nowhere. */
  const [refusal, setRefusal] = useState<string | null>(null);
  // A bot in the answer settles that press: once removed, it is offered anew.
  if (refusal !== null && data !== undefined && data.bot !== null)
    setRefusal(null);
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
  // A Settings visit can return because a teammate connected. Show that
  // connection and let the person decide whether to add this bot to it.
  const visit = () => openConnectors(() => void query.refetch());
  const connect = useGitlabConnect({
    bot,
    hostId: args.hostId,
    enabled: offered && unconnected && askable,
    connected: (installKey) => settle(writes.addConnected(installKey)),
    refused: setRefusal,
  });
  const press = unconnected
    ? (connect.press ?? visit)
    : () => settle(writes.write({ op: "add" }));
  const view = gitlabView({
    offered,
    answer: data,
    notFound: botConnectorRefusal(query.error) === "not_found",
    failed: query.isError,
    adding: writes.holder === "add",
    attempt: connect.attempt,
    refusal,
  });
  return {
    bot,
    answer: data,
    descriptorUnread: unread,
    view:
      unread && (view.kind === "tile" || view.kind === "old")
        ? { kind: "unread" }
        : view,
    writes,
    editable,
    removable,
    hostTooOld,
    add:
      (unconnected ? askable && !connect.reading : editable) &&
      data !== undefined
        ? () => {
            setRefusal(null);
            press();
          }
        : null,
    dismissRefusal: () => setRefusal(null),
    openConnectors: visit,
    environment: connect.environment,
    reading,
    readFailed: query.isError,
    retryRead,
  };
}
