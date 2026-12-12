import type {
  BotChannelWrite,
  ConnectorBindingOptionsQuery,
  ConnectorBindingOptionsResponse,
  ConnectorBindingRead,
  ConnectorBindingRemoveQuery,
  ConnectorBindingWrite,
  ConnectorBotKey,
  SlackBotChannel,
  SlackChannelRefusal,
  SlackConnectedChannel,
} from "@traycer/protocol/environment/connector-bot-settings";

/**
 * Types for a bot's connector settings calls. The session transport that
 * performs them belongs to Channels; this module names the wire so a caller
 * can type a fake. No request here carries an environment id.
 */

export type BotConnectorAudience = {
  readonly audience: "bot_access" | "environment";
  readonly updatedAt: string | null;
};

export type BotConnectorAudienceWrite = ConnectorBotKey & BotConnectorAudience;

export type BotConnectorSettingsRequest =
  | {
      readonly op: "options.list";
      readonly query: ConnectorBindingOptionsQuery;
    }
  | { readonly op: "bindings.list"; readonly bot: ConnectorBotKey }
  | { readonly op: "bindings.create"; readonly binding: ConnectorBindingWrite }
  | { readonly op: "bindings.update"; readonly binding: ConnectorBindingWrite }
  | {
      readonly op: "bindings.remove";
      readonly query: ConnectorBindingRemoveQuery;
    }
  | { readonly op: "channels.list"; readonly bot: ConnectorBotKey }
  | { readonly op: "channels.update"; readonly write: BotChannelWrite }
  | { readonly op: "audience.get"; readonly bot: ConnectorBotKey }
  | {
      readonly op: "audience.update";
      readonly write: BotConnectorAudienceWrite;
    };

export type BotConnectorSettingsAnswer =
  | {
      readonly op: "options.list";
      readonly page: ConnectorBindingOptionsResponse;
    }
  | {
      readonly op: "bindings.list";
      readonly bindings: ReadonlyArray<ConnectorBindingRead>;
    }
  | { readonly op: "bindings.create"; readonly binding: ConnectorBindingRead }
  | { readonly op: "bindings.update"; readonly binding: ConnectorBindingRead }
  | { readonly op: "bindings.remove" }
  | {
      readonly op: "channels.list";
      readonly channels: ReadonlyArray<SlackBotChannel>;
    }
  | {
      readonly op: "channels.update";
      readonly channel: SlackConnectedChannel;
    }
  | { readonly op: "audience.get"; readonly audience: BotConnectorAudience }
  | { readonly op: "audience.update"; readonly audience: BotConnectorAudience };

export type BotConnectorSettingsFailure =
  | { readonly kind: "unauthorized" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "not_found" }
  | { readonly kind: "stale" }
  | { readonly kind: "channel_refused"; readonly code: SlackChannelRefusal }
  | { readonly kind: "not_connected" }
  | { readonly kind: "unavailable" };

export type BotConnectorSettingsResult =
  | { readonly kind: "ok"; readonly answer: BotConnectorSettingsAnswer }
  | BotConnectorSettingsFailure;

export type BotConnectorSettingsClient = {
  send: (
    request: BotConnectorSettingsRequest,
  ) => Promise<BotConnectorSettingsResult>;
};
