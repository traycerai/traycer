import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  GitlabBotReason,
  GitlabBotResponse,
} from "@traycer/protocol/environment/gitlab-bots";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import type { ServiceRowStatus } from "../service-row";
import { isGitlabAdding } from "@/hooks/bot-connectors/use-bot-gitlab";

export type GitlabConnection = NonNullable<GitlabBotResponse["connection"]>;
export type GitlabBot = NonNullable<GitlabBotResponse["bot"]>;
type GitlabFailure = NonNullable<GitlabBot["failure"]>;

export const ALL_PROJECTS = "All projects";
/** Beside a project the bot is set to and Connectors no longer lists. */
export const PROJECT_OFF_NOTE = "Not connected";
/** Shown when the bot's computer is too old for GitLab conversations. */
export const HOST_TOO_OLD_LINE = "Update Traycer on this computer first.";

function counted(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? "" : "s"}`;
}

/** "acme/infra", and "acme/infra +2" for the first of several. */
export function firstOf(labels: readonly string[]): string {
  const [first, ...rest] = labels;
  return rest.length === 0 ? first : `${first} +${rest.length}`;
}

/** The name people type, as GitLab knows it. Null while it has none. */
export function gitlabHandle({ names }: GitlabBot): string | null {
  const first = names.at(0);
  return first === undefined ? null : `@${first.username}`;
}

/** Where the bot has names of its own, once that is more than one place. */
function namedPlaces({ names }: GitlabBot): string | null {
  if (names.length < 2) return null;
  const groups = names.filter((name) => name.scope === "group").length;
  const projects = names.length - groups;
  return [
    groups === 0 ? null : counted(groups, "group"),
    projects === 0 ? null : counted(projects, "project"),
  ]
    .filter((part) => part !== null)
    .join(", ");
}

function onlyIn({ mentions }: GitlabBot): string | null {
  return mentions === "all"
    ? null
    : `only in ${firstOf(mentions.map(({ label }) => label))}`;
}

function triggerCount(
  triggers: readonly Pick<ConnectorBindingDetails, "paused">[],
): string | null {
  const paused = triggers.filter((trigger) => trigger.paused).length;
  const active = triggers.length - paused;
  const parts = [
    active === 0 ? null : counted(active, "trigger"),
    paused === 0 ? null : `${paused} paused`,
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(", ");
}

/** The kept projects that are off GitLab's list in Connectors. */
export function unconnectedMentions({ mentions }: GitlabBot): string[] {
  return mentions === "all"
    ? []
    : mentions.flatMap(({ connected, label }) => (connected ? [] : [label]));
}

/** How a bot on GitLab stands. What needs somebody comes before the rest. */
export function gitlabBotLine(
  connection: GitlabConnection | null,
  bot: GitlabBot,
  triggers: readonly Pick<ConnectorBindingDetails, "paused">[],
  hostTooOld: boolean,
): ServiceRowStatus {
  if (connection?.state === "ended")
    return { tone: "attention", text: "GitLab ended the access" };
  if (hostTooOld) return { tone: "attention", text: HOST_TOO_OLD_LINE };
  const off = unconnectedMentions(bot);
  if (off.length > 0)
    return {
      tone: "attention",
      text: `${firstOf(off)} ${off.length === 1 ? "isn't" : "aren't"} connected`,
    };
  const handle = gitlabHandle(bot);
  const join = (parts: readonly (string | null)[]) =>
    parts.filter((part) => part !== null).join(" · ");
  if (bot.missing.length > 0)
    return {
      tone: "attention",
      text: join([
        handle,
        `not in ${firstOf(bot.missing.map(({ label }) => label))}`,
      ]),
    };
  return {
    tone: "plain",
    text: join([handle, namedPlaces(bot), onlyIn(bot), triggerCount(triggers)]),
  };
}

const REFUSED = "GitLab wouldn't add it";

/** Why the bot is on GitLab nowhere. */
export function gitlabFailureLine(failure: GitlabFailure): string {
  const { reason, groupLabel } = failure;
  switch (reason) {
    case "down":
      return "GitLab isn't responding";
    case "limit":
      return `${groupLabel ?? "GitLab"} has no room for another bot name`;
    case "role":
      return groupLabel === null
        ? "Only an Owner can add bots"
        : `Only an Owner of ${groupLabel} can add bots`;
    case "refused":
      return REFUSED;
  }
}

/** Why the bot is missing from one project it should hear. */
export function gitlabMissingLine(reason: GitlabBotReason): string {
  switch (reason) {
    case "down":
      return "GitLab isn't responding";
    case "limit":
      return "No room for another bot name";
    case "role":
      return "Only an Owner can add bots";
    case "refused":
      return REFUSED;
  }
}

function endedTriggers(count: number): string | null {
  if (count === 0) return null;
  return count === 1 ? "Its trigger stops." : `Its ${count} triggers stop.`;
}

function keptNames({ names }: GitlabBot): string | null {
  const first = names.at(0);
  if (first === undefined) return null;
  return names.length === 1
    ? `@${first.username} stays in ${first.scopeLabel} on GitLab, so old answers keep its name.`
    : `Its ${names.length} names stay on GitLab, so old answers keep them.`;
}

/** What Remove ends, and what stays on GitLab. Null when it is neither. */
export function gitlabRemovalLine(
  bot: GitlabBot,
  triggers: number,
): string | null {
  const parts = [endedTriggers(triggers), keptNames(bot)].filter(
    (part) => part !== null,
  );
  return parts.length === 0 ? null : parts.join(" ");
}

/** A project's name, from the scope key a trigger is stored under. */
export function gitlabPlaceLabel(
  connection: GitlabConnection | null,
  scopeKey: string,
): string | null {
  return (
    connection?.projects.connected.find(
      ({ id }) => scopeKey === `project:${id}`,
    )?.label ?? null
  );
}

/**
 * Whether a place is off GitLab's list in Connectors. Unknown reads as on: the
 * answer names at most some of the connected projects.
 */
export function isGitlabPlaceOff(
  connection: GitlabConnection | null,
  scopeKey: string,
): boolean {
  if (connection === null || !scopeKey.startsWith("project:")) return false;
  const { connected, count } = connection.projects;
  return (
    connected.length >= count && gitlabPlaceLabel(connection, scopeKey) === null
  );
}

/** Where a new trigger starts: the one project the bot answers in. */
export function gitlabStartScope(bot: GitlabBot | null): string | null {
  if (bot === null || bot.mentions === "all" || bot.mentions.length !== 1)
    return null;
  const [{ projectId, connected }] = bot.mentions;
  return connected ? `project:${projectId}` : null;
}

export type GitlabView =
  /** Not offered here. */
  | { readonly kind: "none" }
  | { readonly kind: "loading" }
  | { readonly kind: "unread" }
  /** The server is from before a bot had a name of its own on GitLab. */
  | { readonly kind: "old" }
  | { readonly kind: "tile" }
  /** A Connect this bot was pressed for, open or failed. */
  | { readonly kind: "attempt"; readonly attempt: ReturnView }
  | { readonly kind: "refused"; readonly line: string }
  | { readonly kind: "adding" }
  | { readonly kind: "failed"; readonly failure: GitlabFailure }
  /** On GitLab, or kept off it only while GitLab has ended the access. */
  | {
      readonly kind: "on";
      readonly connection: GitlabConnection | null;
      readonly bot: GitlabBot;
    };

const NO_REASON: GitlabFailure = {
  reason: "refused",
  groupLabel: null,
  url: null,
};

function unreadView(read: {
  readonly notFound: boolean;
  readonly failed: boolean;
}): GitlabView {
  if (read.notFound) return { kind: "old" };
  return { kind: read.failed ? "unread" : "loading" };
}

/** What a bot's Channels show for GitLab. */
export function gitlabView(input: {
  readonly offered: boolean;
  readonly answer: GitlabBotResponse | undefined;
  readonly notFound: boolean;
  readonly failed: boolean;
  /** An add of this editor's own is on its way. */
  readonly adding: boolean;
  readonly attempt: ReturnView | null;
  readonly refusal: string | null;
}): GitlabView {
  const { answer, adding, attempt, refusal } = input;
  if (!input.offered) return { kind: "none" };
  if (answer === undefined) return unreadView(input);
  const { bot, connection } = answer;
  if (bot !== null && (bot.state === "on" || connection?.state === "ended"))
    return { kind: "on", connection, bot };
  if (attempt !== null) return { kind: "attempt", attempt };
  if (adding || isGitlabAdding(bot)) return { kind: "adding" };
  if (bot !== null)
    return { kind: "failed", failure: bot.failure ?? NO_REASON };
  return refusal === null
    ? { kind: "tile" }
    : { kind: "refused", line: refusal };
}

export function hasGitlabRow({ kind }: GitlabView): boolean {
  return kind !== "none" && kind !== "loading" && kind !== "tile";
}

/** Nothing else is added while GitLab's row is still being settled. */
export function isGitlabUnsettled({ kind }: GitlabView): boolean {
  return (
    kind === "attempt" ||
    kind === "refused" ||
    kind === "adding" ||
    kind === "failed"
  );
}
