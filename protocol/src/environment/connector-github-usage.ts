import type { ConnectorUsageResponse } from "./connector-bindings";
import { GITHUB_BOT_COPY, githubRepositoryLabel } from "./connector-github-bot";
import type { GithubConnectorAccount } from "./connector-installs";
import { connectorMentionPrefix } from "./connector-mention-text";
import type { ConnectorUsageBot } from "./connector-usage";

type Github = NonNullable<ConnectorUsageBot["github"]>;
type Trigger = NonNullable<Github["triggers"]>[number];

export const GITHUB_USAGE_COPY = {
  expand: (count: number) => `${count} more bots answer when named`,
  search: "Search bots",
  alerts: "These alerts stop too:",
};

export function mergeGithubBot(
  first: ConnectorUsageBot,
  next: ConnectorUsageBot,
): ConnectorUsageBot {
  const a = first.github;
  const b = next.github;
  if (!a || !b) return next;
  const mentions = new Map<string | null, Github["mentions"][number]>();
  for (const mention of [...a.mentions, ...b.mentions]) {
    const { name, repositories, owners } = mention;
    const other = mentions.get(name);
    if (!other) {
      mentions.set(name, mention);
      continue;
    }
    const all = [...(other.owners ?? []), ...(owners ?? [])];
    mentions.set(name, {
      name,
      repositories: [...new Set([...other.repositories, ...repositories])],
      ...(all.length && { owners: [...new Set(all)] }),
    });
  }
  // Keep proven alerts from other accounts. An incomplete read can never
  // classify a bot as name-only, even when no triggers are known.
  const triggers = [
    ...new Map(
      [...(a.triggers ?? []), ...(b.triggers ?? [])].map((t) => [
        t.bindingId,
        t,
      ]),
    ).values(),
  ];
  return {
    ...first,
    ...next,
    lastEvent:
      first.lastEvent &&
      (!next.lastEvent || first.lastEvent.at > next.lastEvent.at)
        ? first.lastEvent
        : next.lastEvent,
    github: {
      mentions: [...mentions.values()],
      triggers: triggers.length || (a.triggers && b.triggers) ? triggers : null,
    },
  };
}

export function githubNameOnly(bot: ConnectorUsageBot): boolean {
  return (
    bot.github?.triggers?.length === 0 &&
    bot.github.mentions.length > 0 &&
    bot.github.mentions.every((m) => !m.repositories.length)
  );
}

export function githubGroups(
  bots: readonly ConnectorUsageBot[],
  search: string,
) {
  const named = bots.filter(githubNameOnly);
  const query = search.trim().toLowerCase();
  return {
    configured: bots.filter((bot) => !githubNameOnly(bot)),
    fold: named.length > 5 ? GITHUB_USAGE_COPY.expand(named.length) : null,
    named:
      named.length > 5 && query
        ? named.filter(
            (bot) =>
              bot.title.toLowerCase().includes(query) ||
              bot.github?.mentions.some(
                ({ name }) =>
                  name &&
                  connectorMentionPrefix(name)?.toLowerCase().includes(query),
              ),
          )
        : named,
  };
}

const words = new Intl.ListFormat("en-GB");
function place(repository: string | null, several: boolean): string {
  return repository === null
    ? GITHUB_BOT_COPY.allRepositories
    : githubRepositoryLabel(repository, several);
}

export function githubLines(github: Github, several: boolean) {
  return {
    addresses: github.mentions.flatMap(({ name, repositories, owners }) => {
      const address = name ? connectorMentionPrefix(name) : null;
      const selected = repositories.map((repo) => place(repo, several));
      if (address && owners && (github.mentions.length > 1 || selected.length))
        selected.push(...owners);
      const scope = selected.length
        ? GITHUB_BOT_COPY.onlyIn(words.format(selected))
        : null;
      if (!address && !scope) return [];
      return [{ address, line: [address, scope].filter(Boolean).join(" · ") }];
    }),
    triggers: github.triggers?.map(
      ({ bindingId, repository, events, paused, owner }) => ({
        bindingId,
        line: [
          owner ? GITHUB_BOT_COPY.allIn(owner) : place(repository, several),
          events.join(", "),
          ...(paused ? [GITHUB_BOT_COPY.triggerPaused] : []),
        ].join(" · "),
      }),
    ),
  };
}

function eventLabel(label: string): string {
  return /^[A-Z][a-z]/u.test(label)
    ? label.charAt(0).toLowerCase() + label.slice(1)
    : label;
}

function alerts(triggers: readonly Trigger[], several: boolean): string {
  const places = new Map<string, Set<string>>();
  for (const { repository, events, paused } of triggers) {
    if (paused) continue;
    for (const event of events) {
      const repos = places.get(event) ?? new Set<string>();
      repos.add(
        repository === null ? "all repositories" : place(repository, several),
      );
      places.set(event, repos);
    }
  }
  return words.format(
    Array.from(
      places,
      ([event, repos]) => eventLabel(event) + " in " + words.format(repos),
    ),
  );
}

export interface GithubLoss {
  readonly sentence: string;
  readonly alerts: readonly string[];
}

/** Only an exact account match can describe what disconnecting it costs. */
export function githubUsageLoss(
  usage: ConnectorUsageResponse | undefined,
  account: Pick<
    GithubConnectorAccount,
    "status" | "installKey" | "accountLogin"
  >,
): GithubLoss | null {
  if (!usage || account.status !== "connected") return null;
  const rows = usage.installs.filter((row) => row.provider === "github");
  const row = rows.find((r) => r.installKey === account.installKey);
  if (!row?.complete || row.moreBots || !row.githubNamedBots) return null;
  // The server lists only connected GitHub accounts, one row per owner.
  const several = rows.length > 1;
  if (several && !account.accountLogin) return null;
  const count = row.bots.length + row.githubNamedBots.length;
  if (!count) return null;
  const lines: string[] = [];
  for (const bot of row.bots) {
    if (!bot.github?.triggers) return null;
    const summary = alerts(bot.github.triggers, several);
    if (summary) lines.push(bot.title + ": " + summary);
  }
  return {
    sentence:
      (count === 1 ? "1 bot stops" : count + " bots stop") +
      " answering " +
      (several ? "in " + account.accountLogin : "on GitHub") +
      ".",
    alerts: lines,
  };
}
