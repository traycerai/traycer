import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";

/** Which choices an options read lists: one provider install's scope kind. */
export interface BotConnectorOptionsScope {
  readonly provider: string;
  readonly installKey: string;
  readonly scopeKind: string;
}

function botParts(bot: ConnectorBotKey): readonly string[] {
  return [bot.taskId, bot.botOwnerKey, bot.botChatId];
}

/**
 * Keys for a bot's connector settings on traycer-server. Every read is keyed
 * to the client it went through (a session's client is one class instance,
 * which `hashAppQueryKey` keys by identity), the signed-in viewer and the
 * bot's full key, so another session's, account's or bot's answer is never
 * shown.
 */
export const botConnectorQueryKeys = {
  bindings: (
    client: object,
    viewerUserId: string | null,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "bindings",
    client,
    viewerUserId,
    ...botParts(bot),
  ],
  options: (
    client: object,
    viewerUserId: string | null,
    bot: ConnectorBotKey,
    scope: BotConnectorOptionsScope,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "options",
    client,
    viewerUserId,
    ...botParts(bot),
    scope.provider,
    scope.installKey,
    scope.scopeKind,
  ],
  channels: (
    client: object,
    viewerUserId: string | null,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "channels",
    client,
    viewerUserId,
    ...botParts(bot),
  ],
  audience: (
    client: object,
    viewerUserId: string | null,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "audience",
    client,
    viewerUserId,
    ...botParts(bot),
  ],
};

export const botConnectorMutationKeys = {
  updateChannel: () => ["bot-connector-settings.updateChannel"] as const,
};
