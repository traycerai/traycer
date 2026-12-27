import { mergeGithubBot } from "./connector-github-usage";
import type { ConnectorUsageResponse } from "./connector-bindings";
import { connectorCatalogueProvider } from "./connector-catalogue";
import {
  CONNECTOR_ACCESS_ENDED,
  type EnvironmentConnectorSummary,
} from "./connector-installs";
import { TEAMS_OWN_APPS_USAGE_KEY } from "./connector-teams-app";

type UsageBot = ConnectorUsageResponse["installs"][number]["bots"][number];
type Github = NonNullable<UsageBot["github"]>;

// After merging accounts, each unrestricted name and trigger still needs
// the owner that supplied it. The install row already identifies that owner.
export type ConnectorUsageBot = Omit<UsageBot, "github"> & {
  github?: {
    mentions: (Github["mentions"][number] & { owners?: string[] })[];
    triggers:
      | (NonNullable<Github["triggers"]>[number] & { owner?: string })[]
      | null;
  };
};

export function usageBotKey(
  bot: Pick<ConnectorUsageBot, "taskId" | "botOwnerKey" | "botChatId">,
): string {
  return JSON.stringify([bot.taskId, bot.botOwnerKey, bot.botChatId]);
}

/** The bots in Teams, through the shared app or one of their own. */
export interface TeamsUsage {
  readonly bots: readonly ConnectorUsageBot[];
  /** Bots that `bots` doesn't name. Null where the server doesn't count them. */
  readonly more: number | null;
  /** Of `more`, those that were too many to name. */
  readonly unnamed: number;
}

/** Null where they can't be read, or none can have an app of its own. */
export function teamsUsage(usage: ConnectorUsageResponse): TeamsUsage | null {
  const rows = usage.installs.filter(({ provider }) => provider === "teams");
  const own = rows.find(
    ({ installKey }) => installKey === TEAMS_OWN_APPS_USAGE_KEY,
  );
  if (!own?.complete || rows.some(({ complete }) => !complete)) return null;
  const unnamed = unnamedIn(rows.filter((row) => row !== own));
  return {
    bots: [
      ...new Map(
        rows.flatMap(({ bots }) => bots.map((bot) => [usageBotKey(bot), bot])),
      ).values(),
    ],
    more: own.more === undefined ? null : own.more + unnamed,
    unnamed,
  };
}

/** How many bots these rows only count. */
function unnamedIn(rows: ConnectorUsageResponse["installs"]): number {
  return rows.reduce(
    (count, row) => count + (row.complete ? (row.more ?? 0) : 0),
    0,
  );
}

/** Whether bots still hang on this service: connected, waiting or lost. */
function holdsBots(
  events: NonNullable<EnvironmentConnectorSummary["events"]>,
): boolean {
  const install = events.installs[0];
  if (install?.provider === "linear")
    return (
      events.status === "connected" ||
      (events.status === "disconnected" &&
        install.statusReason === "credential_revoked")
    );
  return (
    events.status !== "disconnected" ||
    install?.statusReason === CONNECTOR_ACCESS_ENDED
  );
}

/**
 * Managed GitHub accounts have no install IDs in the service list. The
 * server supplies the complete account set together or withholds it. For
 * direct installs a stale answer from before reconnect must never match. A
 * revoked Linear install retains its generation until Disconnect. Other
 * waiting or lost installs have no generation to compare.
 *
 * Null means that the bots are not known. The server answers for a waiting and
 * a lost install as it does for a connected one, so there too a missing row is
 * an answer that couldn't be read, never "no bots".
 */
export function connectorUsageBots(
  service: EnvironmentConnectorSummary,
  usage: ConnectorUsageResponse | undefined,
): readonly ConnectorUsageBot[] | null {
  const { events } = service;
  if (!events || !holdsBots(events) || !usage) return null;
  const provider = connectorCatalogueProvider(service.catalogueId);
  const current = events.installs[0];
  const snapshot = service.actionSnapshot.install;
  // Discord can retain its install key across a new guild authorization.
  if (
    provider !== "github" &&
    (current === undefined ||
      current.environmentId !== usage.environmentId ||
      current.provider !== provider ||
      current.id !== snapshot?.installKey)
  )
    return null;
  // No install that the list names counts the bots with apps of their own.
  const teams = provider === "teams" ? teamsUsage(usage) : null;
  if (teams !== null) return teams.bots;
  const rows = usage.installs.filter(
    (row) =>
      row.provider === provider &&
      (provider === "github" || row.installKey === current?.id),
  );
  if (!rows.length) return null;
  const bots = new Map<string, ConnectorUsageBot>();
  for (const row of rows) {
    if (!row.complete) return null;
    if (
      provider !== "github" &&
      (events.status === "connected" || provider === "linear") &&
      (snapshot === null ||
        row.ownershipGeneration !== snapshot.ownershipGeneration)
    )
      return null;
    const owner =
      rows.length > 1 && "github" in service
        ? service.github.accounts.find(
            (account) => account.installKey === row.installKey,
          )?.accountLogin
        : null;
    for (const raw of provider === "github"
      ? [...row.bots, ...(row.githubNamedBots ?? [])]
      : row.bots) {
      const bot =
        owner && raw.github
          ? {
              ...raw,
              github: {
                mentions: raw.github.mentions.map((m) =>
                  m.repositories.length ? m : { ...m, owners: [owner] },
                ),
                triggers:
                  raw.github.triggers?.map((t) =>
                    t.repository === null ? { ...t, owner } : t,
                  ) ?? null,
              },
            }
          : raw;
      const key = usageBotKey(bot);
      const previous = bots.get(key);
      bots.set(
        key,
        previous && provider === "github" ? mergeGithubBot(previous, bot) : bot,
      );
    }
  }
  return [...bots.values()];
}

/** How many bots work with a service beyond {@link connectorUsageBots}. */
export function connectorUnnamedBots(
  service: EnvironmentConnectorSummary,
  usage: ConnectorUsageResponse,
): number {
  const provider = connectorCatalogueProvider(service.catalogueId);
  const current = service.events?.installs[0]?.id;
  return unnamedIn(
    usage.installs.filter(
      (row) =>
        row.provider === provider &&
        (provider === "github" || row.installKey === current),
    ),
  );
}

/** The bots that have a webhook, or null where that couldn't be read. */
export function webhookUsageBots(
  usage: ConnectorUsageResponse | undefined,
): readonly ConnectorUsageBot[] | null {
  return usage?.webhooks?.complete === true ? usage.webhooks.bots : null;
}
