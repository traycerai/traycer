import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";

/** Slack connected for a bot that is in one channel and wants nothing. */
export const SLACK_SERVICE: ChatService = {
  provider: "slack",
  account: "Acme",
  reconnect: false,
  whoCanConnect: null,
  organisationWide: false,
  waiting: null,
  permissions: null,
  pausedSince: null,
  removed: false,
  requestText: null,
  channels: 1,
  threads: 0,
  everything: [],
};
