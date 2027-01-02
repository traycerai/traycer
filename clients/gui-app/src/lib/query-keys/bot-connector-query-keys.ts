import type {
  ConnectorBotKey,
  ConnectorBindingDetails,
} from "@traycer/protocol/environment/connector-bot-settings";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

/** Which choices an options read lists: one provider install's scope kind. */
export interface BotConnectorOptionsScope {
  readonly provider: string;
  readonly installKey: string;
  readonly scopeKind: string;
}

/** What a counts read asks: one number for some scopes of one install. */
export interface BotConnectorCountsScope {
  readonly provider: string;
  readonly installKey: string;
  readonly scopeKeys: readonly string[];
  readonly want: string;
  readonly levels?: readonly string[] | undefined;
  readonly serviceIds?: readonly string[] | undefined;
  readonly priorityIds?: readonly string[] | undefined;
}

/** What one connection sent a bot. */
export interface BotConnectorReceivedScope {
  readonly environmentId: string;
  readonly provider: string;
  readonly installKey: string;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/** The same filter in any order is one key. Null for none. */
function filterPart(values: readonly string[] | undefined) {
  return values === undefined || values.length === 0
    ? null
    : [...new Set(values)].sort(compareText);
}

/**
 * Whose reads a key holds: the client they went through (a session's client
 * is one class instance, which `hashAppQueryKey` keys by identity) and the
 * sign-in session they were read under. A refreshed token is the same
 * session; signing in again, even as the same person, is another.
 */
export interface BotConnectorReadScope {
  readonly client: object;
  readonly signIn: {
    readonly identity: string;
    readonly session: number;
  } | null;
}

function scopeParts(scope: BotConnectorReadScope): readonly unknown[] {
  return [
    scope.client,
    scope.signIn === null ? null : scope.signIn.identity,
    scope.signIn === null ? null : scope.signIn.session,
  ];
}

function botParts(bot: ConnectorBotKey): readonly string[] {
  return [bot.taskId, bot.botOwnerKey, bot.botChatId];
}

const bindingsPrefix = ["bot-connector-settings", "bindings"] as const;
const usagePrefix = ["bot-connector-settings", "usage"] as const;
const jiraAppBotsPrefix = ["bot-connector-settings", "jira-apps"] as const;
const discordPrefix = ["bot-connector-settings", "discord"] as const;
const discordServersPrefix = [
  "bot-connector-settings",
  "discord-servers",
] as const;
const taskChatServicesPrefix = [
  "bot-connector-settings",
  "task-chat-services",
] as const;
const telegramBotsPrefix = ["bot-connector-settings", "telegram-bots"] as const;

/**
 * Keys for a bot's connector settings on traycer-server. Every read is keyed
 * to the client and sign-in session it went through and the bot's full key,
 * so another session's, account's or bot's answer is never shown, and an
 * answer that lands after the session moved stays under the old key.
 */
export const botConnectorQueryKeys = {
  overlaps: (
    scope: BotConnectorReadScope,
    binding: ConnectorBindingDetails,
    version: string,
    environmentId: string,
  ) =>
    [
      "bot-connector-settings",
      "overlaps",
      ...scopeParts(scope),
      ...botParts(binding),
      version,
      environmentId,
      binding.id,
      binding.updatedAt,
    ] as const,
  bindingsPrefix,
  usagePrefix,
  usage: (scope: BotConnectorReadScope, environmentId: string | null) =>
    [...usagePrefix, ...scopeParts(scope), environmentId] as const,
  usagePart: (
    scope: BotConnectorReadScope,
    environmentId: string | null,
    part: "github" | "others",
  ) => [...botConnectorQueryKeys.usage(scope, environmentId), part] as const,
  jiraAppBotsPrefix,
  jiraAppBots: (scope: BotConnectorReadScope, environmentId: string | null) =>
    [...jiraAppBotsPrefix, ...scopeParts(scope), environmentId] as const,
  /** The bots of an environment this person may change. */
  editableBots: (
    scope: BotConnectorReadScope,
    environmentId: string,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "editable-bots",
    ...scopeParts(scope),
    environmentId,
  ],
  /** Which bots of an environment are in Telegram, or on their way there. */
  telegramBots: (
    scope: BotConnectorReadScope,
    environmentId: string | null,
  ): readonly unknown[] => [
    ...telegramBotsPrefix,
    ...scopeParts(scope),
    environmentId,
  ],
  /**
   * When the bots in Telegram were last active. A bot's own changes don't read
   * it again; `turn` goes up when a bot comes that the last read didn't cover.
   */
  telegramActivity: (
    scope: BotConnectorReadScope,
    environmentId: string,
    turn: number,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "telegram-activity",
    ...scopeParts(scope),
    environmentId,
    turn,
  ],
  proposal: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    blockId: string,
  ) =>
    [
      ...bindingsPrefix,
      ...scopeParts(scope),
      ...botParts(bot),
      "proposal",
      blockId,
    ] as const,
  bindings: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    ...bindingsPrefix,
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  /** That the bindings were read again for a trigger the list lacked. */
  bindingsReadFor: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    originRef: string | null,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "bindings-read-for",
    ...scopeParts(scope),
    ...botParts(bot),
    originRef,
  ],
  options: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    options: BotConnectorOptionsScope,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "options",
    ...scopeParts(scope),
    ...botParts(bot),
    options.provider,
    options.installKey,
    options.scopeKind,
  ],
  /** Every page of the same list, held as one read. */
  everyOption: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    options: BotConnectorOptionsScope,
    opening: string | undefined,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "options",
    ...scopeParts(scope),
    ...botParts(bot),
    "every-page",
    options.provider,
    options.installKey,
    options.scopeKind,
    ...(opening === undefined ? [] : [opening]),
  ],
  counts: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    asked: BotConnectorCountsScope,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "counts",
    ...scopeParts(scope),
    ...botParts(bot),
    asked.provider,
    asked.installKey,
    asked.want,
    asked.scopeKeys,
    filterPart(asked.levels),
    filterPart(asked.serviceIds),
    filterPart(asked.priorityIds),
  ],
  received: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    from: BotConnectorReceivedScope,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "received",
    ...scopeParts(scope),
    ...botParts(bot),
    from.environmentId,
    from.provider,
    from.installKey,
  ],
  mentions: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "mentions",
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  /** Under `mentions`, so a refresh of that read also drops this one. */
  renamedMentions: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    rename: { readonly title: string; readonly at: number } | null,
    naming: boolean,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "mentions",
    ...scopeParts(scope),
    ...botParts(bot),
    "renamed",
    rename,
    naming,
  ],
  serviceName: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    provider: string,
    installs: readonly string[],
  ): readonly unknown[] => [
    "bot-connector-settings",
    "service-name",
    ...scopeParts(scope),
    ...botParts(bot),
    provider,
    ...installs,
  ],
  mentionName: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    provider: string,
    workspaceKey: string,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "mention-name",
    ...scopeParts(scope),
    ...botParts(bot),
    provider,
    workspaceKey,
  ],
  channels: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "channels",
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  telegram: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "telegram",
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  /** What a claim link offers, before a bot is chosen for it. */
  telegramTicket: (
    scope: BotConnectorReadScope,
    ticket: string,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "telegram-ticket",
    ...scopeParts(scope),
    ticket,
  ],
  /** The chat services of every bot of a task. */
  taskChatServices: (
    scope: BotConnectorReadScope,
    taskId: string,
  ): readonly unknown[] => [
    ...taskChatServicesPrefix,
    ...scopeParts(scope),
    taskId,
  ],
  /** Under the key of the service whose admins they wait for. */
  waitingBots: (
    serviceKey: readonly unknown[],
    scope: BotConnectorReadScope,
  ): readonly unknown[] => [...serviceKey, "waiting", ...scopeParts(scope)],
  slackApp: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "slack-app",
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  gitlab: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "gitlab",
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  linearApp: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "linear-app",
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  jiraApp: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "jira-app",
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  teamsApp: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "teams-app",
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  /** The teams its picker offers, which moves with none of its writes. */
  teamsAppChoices: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "teams-app-choices",
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  chatServices: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "chat-services",
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  /** An environment's Discord servers, with every bot in them. */
  discordServers: (
    scope: BotConnectorReadScope,
    environmentId: string | null,
  ): readonly unknown[] => [
    ...discordServersPrefix,
    ...scopeParts(scope),
    environmentId,
  ],
  /** The Discord servers of the bot's environment, and the bot in them. */
  discord: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    ...discordPrefix,
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  servicePlaces: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    provider: string,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "places",
    ...scopeParts(scope),
    ...botParts(bot),
    provider,
  ],
  /**
   * `set`: what somebody set or asked for. `all`: every place and thread.
   * `installKey` names one of several connections, null all of the service.
   */
  places: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    source: { readonly provider: string; readonly installKey: string | null },
    view: "set" | "all",
  ): readonly unknown[] => [
    ...botConnectorQueryKeys.servicePlaces(scope, bot, source.provider),
    source.installKey,
    view,
  ],
  /** Every service's audience, which an older server answers as one. */
  audiences: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "audience",
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  audience: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    provider: string,
  ): readonly unknown[] => [
    ...botConnectorQueryKeys.audiences(scope, bot),
    provider,
  ],
  people: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    provider: string,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "people",
    ...scopeParts(scope),
    ...botParts(bot),
    provider,
  ],
  standing: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "standing",
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  descriptors: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "descriptors",
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  webhooks: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "webhooks",
    ...scopeParts(scope),
    ...botParts(bot),
  ],
  webhookRequests: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    bindingId: string,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "webhook-requests",
    ...scopeParts(scope),
    ...botParts(bot),
    bindingId,
  ],
  inUse: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
  ): readonly unknown[] => [
    "bot-connector-settings",
    "in-use",
    ...scopeParts(scope),
    ...botParts(bot),
  ],
};

/**
 * Whether `queryKey` is one of `bot`'s reads under `scope`, of any kind: the
 * reads one write, Connect or Disconnect can move together.
 */
export function isBotConnectorRead(
  queryKey: readonly unknown[],
  scope: BotConnectorReadScope,
  bot: ConnectorBotKey,
): boolean {
  return (
    queryKey[0] === "bot-connector-settings" &&
    readOwner(queryKey[1], scope, bot).every(
      (part, index) => queryKey[index + 2] === part,
    )
  );
}

/** The places and numbers a service itself has, which no trigger moves. */
export function isConnectorServiceRead(queryKey: readonly unknown[]): boolean {
  return (
    queryKey[0] === "bot-connector-settings" &&
    (queryKey[1] === "options" || queryKey[1] === "counts")
  );
}

/** Whether a bot connector read is of Discord's servers. */
export function isDiscordServersRead(queryKey: readonly unknown[]): boolean {
  return (
    queryKey[1] === discordPrefix[1] || queryKey[1] === discordServersPrefix[1]
  );
}

/** What a read of `kind` that shows `bot` names after its kind. */
function readOwner(
  kind: unknown,
  scope: BotConnectorReadScope,
  bot: ConnectorBotKey,
): readonly unknown[] {
  if (
    kind === usagePrefix[1] ||
    kind === telegramBotsPrefix[1] ||
    kind === discordServersPrefix[1]
  )
    return scopeParts(scope);
  if (kind === taskChatServicesPrefix[1]) {
    return [...scopeParts(scope), bot.taskId];
  }
  return [...scopeParts(scope), ...botParts(bot)];
}

/** The reads that show which GitLab projects reach a bot, for every bot. */
export function isGitlabProjectRead(queryKey: readonly unknown[]): boolean {
  const [area, kind] = queryKey;
  return (
    area === "bot-connector-settings" &&
    (kind === "gitlab" || (kind === "options" && queryKey.at(-3) === "gitlab"))
  );
}

/** How many GitLab projects are on, in any environment. */
export function isGitlabProjectCount(queryKey: readonly unknown[]): boolean {
  const [area, kind] = queryKey;
  return (
    area === "environment" &&
    kind === "connector-services" &&
    queryKey.at(-1) === "gitlab-projects"
  );
}

// Mutation keys use TanStack's structural comparison. Match the same client
// instance and session as the read without walking the live client.
function channelWrites(scope: BotConnectorReadScope, bot: ConnectorBotKey) {
  return [
    "bot-connector-settings.updateChannel",
    hashAppQueryKey(botConnectorQueryKeys.channels(scope, bot)),
  ] as const;
}

export const botConnectorMutationKeys = {
  proposal: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    blockId: string,
  ) =>
    [
      "bot-connector-settings.proposal",
      hashAppQueryKey(botConnectorQueryKeys.proposal(scope, bot, blockId)),
    ] as const,
  updateChannel: channelWrites,
  serviceName: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    provider: string,
    installs: readonly string[],
  ) =>
    [
      "bot-connector-settings.serviceName",
      hashAppQueryKey(
        botConnectorQueryKeys.serviceName(scope, bot, provider, installs),
      ),
    ] as const,
  /** Everything that is written about one bot on GitHub. */
  githubWrites: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.githubWrites",
      hashAppQueryKey(botConnectorQueryKeys.mentions(scope, bot)),
    ] as const,
  githubReach: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.githubReach",
      hashAppQueryKey(botConnectorQueryKeys.mentions(scope, bot)),
    ] as const,
  githubAdd: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.githubAdd",
      hashAppQueryKey(botConnectorQueryKeys.mentions(scope, bot)),
    ] as const,
  githubRename: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.githubRename",
      hashAppQueryKey(botConnectorQueryKeys.mentions(scope, bot)),
    ] as const,
  githubRemove: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.githubRemove",
      hashAppQueryKey(botConnectorQueryKeys.mentions(scope, bot)),
    ] as const,
  /** Every press on the bot's triggers. One adds the ids it changes. */
  changeTriggers: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.changeTriggers",
      hashAppQueryKey(botConnectorQueryKeys.bindings(scope, bot)),
    ] as const,
  editMentionName: () => ["bot-connector-settings.editMentionName"] as const,
  checkMentionName: () => ["bot-connector-settings.checkMentionName"] as const,
  addToGitlab: () => ["bot-connector-settings.addToGitlab"] as const,
  claimTelegram: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.claimTelegram",
      hashAppQueryKey(botConnectorQueryKeys.telegram(scope, bot)),
    ] as const,
  endTelegramClaim: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.endTelegramClaim",
      hashAppQueryKey(botConnectorQueryKeys.telegram(scope, bot)),
    ] as const,
  writeTelegram: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.writeTelegram",
      hashAppQueryKey(botConnectorQueryKeys.telegram(scope, bot)),
    ] as const,
  attachTelegram: (scope: BotConnectorReadScope, ticket: string) =>
    [
      "bot-connector-settings.attachTelegram",
      hashAppQueryKey(botConnectorQueryKeys.telegramTicket(scope, ticket)),
    ] as const,
  writeSlackApp: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.slackApp",
      hashAppQueryKey(botConnectorQueryKeys.slackApp(scope, bot)),
    ] as const,
  writeTeamsApp: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.teamsApp",
      hashAppQueryKey(botConnectorQueryKeys.teamsApp(scope, bot)),
    ] as const,
  writeChatService: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.writeChatService",
      hashAppQueryKey(botConnectorQueryKeys.chatServices(scope, bot)),
    ] as const,
  /** Any bot of an environment: the environment's servers are one list. */
  writeDiscord: (scope: BotConnectorReadScope, environmentId: string | null) =>
    [
      "bot-connector-settings.writeDiscord",
      hashAppQueryKey(
        botConnectorQueryKeys.discordServers(scope, environmentId),
      ),
    ] as const,
  endSlackWait: (scope: BotConnectorReadScope, environmentId: string) =>
    [
      "bot-connector-settings.endSlackWait",
      hashAppQueryKey([...scopeParts(scope), environmentId]),
    ] as const,
  saveAudience: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    provider: string,
  ) =>
    [
      "bot-connector-settings.saveAudience",
      hashAppQueryKey(botConnectorQueryKeys.audience(scope, bot, provider)),
    ] as const,
  removePerson: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    provider: string,
    person: string,
  ) =>
    [
      "bot-connector-settings.removePerson",
      hashAppQueryKey(botConnectorQueryKeys.people(scope, bot, provider)),
      person,
    ] as const,
  writeLinearApp: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.linearApp",
      hashAppQueryKey(botConnectorQueryKeys.linearApp(scope, bot)),
    ] as const,
  writeJiraAppPrefix: ["bot-connector-settings.jiraApp"] as const,
  writeJiraApp: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      ...botConnectorMutationKeys.writeJiraAppPrefix,
      hashAppQueryKey(botConnectorQueryKeys.jiraApp(scope, bot)),
    ] as const,
  pauseJiraTrigger: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    bindingId: string,
  ) =>
    [
      "bot-connector-settings.pauseJiraTrigger",
      hashAppQueryKey(botConnectorQueryKeys.bindings(scope, bot)),
      bindingId,
    ] as const,
  saveJiraWhere: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.saveJiraWhere",
      hashAppQueryKey(botConnectorQueryKeys.mentions(scope, bot)),
    ] as const,
  standingWrites: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.standing",
      hashAppQueryKey(botConnectorQueryKeys.standing(scope, bot)),
    ] as const,
  writeGitlab: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.gitlab",
      hashAppQueryKey(botConnectorQueryKeys.gitlab(scope, bot)),
    ] as const,
  writeWebhooks: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.webhooks",
      hashAppQueryKey(botConnectorQueryKeys.webhooks(scope, bot)),
    ] as const,
  sendWebhookRequest: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.sendWebhookRequest",
      hashAppQueryKey(botConnectorQueryKeys.webhooks(scope, bot)),
    ] as const,
  removeInUse: (scope: BotConnectorReadScope, bot: ConnectorBotKey) =>
    [
      "bot-connector-settings.removeInUse",
      hashAppQueryKey(botConnectorQueryKeys.inUse(scope, bot)),
    ] as const,
  pauseService: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    provider: string,
  ) =>
    [
      "bot-connector-settings.pauseService",
      hashAppQueryKey(
        botConnectorQueryKeys.servicePlaces(scope, bot, provider),
      ),
    ] as const,
  savePlaceLevel: (
    scope: BotConnectorReadScope,
    bot: ConnectorBotKey,
    provider: string,
    at: { readonly place: string; readonly thread: string | null },
  ) =>
    [
      "bot-connector-settings.savePlaceLevel",
      hashAppQueryKey(
        botConnectorQueryKeys.places(
          scope,
          bot,
          { provider, installKey: null },
          "all",
        ),
      ),
      at.place,
      at.thread,
    ] as const,
};
