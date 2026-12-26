import {
  GITHUB_ACCOUNT_COPY,
  type GithubConnectorAccount,
  type GithubSignIn,
} from "@traycer/protocol/environment/connector-installs";
import {
  GITHUB_BOT_COPY as COPY,
  githubBotTriggerCount,
} from "@traycer/protocol/environment/connector-github-bot";
import {
  githubAccountName,
  githubAccountView,
  githubHeadView,
  type GithubAccountAction,
  type GithubAccountView,
} from "@traycer/protocol/environment/github-account-view";
import type { ServiceRowStatus } from "../service-row";
import { mentionText } from "../mention-model";

/** The bot's name in one GitHub account. */
export interface GithubBotName {
  readonly installKey: string;
  readonly account: string;
  readonly name: string;
}

/** A repository the bot's name is limited to. */
export interface GithubBotRepository {
  readonly installKey: string;
  readonly scopeKey: string;
  readonly label: string;
  /** Whether GitHub still gives Traycer this repository. */
  readonly connected: boolean;
}

/** Where the bot's name works. */
export type GithubBotReach =
  | { readonly kind: "removed" }
  | { readonly kind: "everywhere" }
  | {
      readonly kind: "picked";
      readonly repositories: readonly GithubBotRepository[];
    };

export interface GithubBotTriggers {
  readonly on: number;
  readonly paused: number;
}

/** The environment's GitHub accounts, as Connect tells them. */
export interface GithubConnection {
  readonly signIn?: GithubSignIn | undefined;
  readonly accounts: readonly GithubConnectorAccount[];
}

export interface GithubBotStanding {
  /**
   * What Connect says. `failed` where asking again may help, `unknown` where
   * the person can't read it or the environment has no connectors.
   */
  readonly github: GithubConnection | "reading" | "failed" | "unknown";
  /** The bot's own settings name an account: true while one works. */
  readonly listed: boolean;
  /** The environment's name. Null when unknown. */
  readonly environment: string | null;
  /** The bot's own name, which it answers to until an account knows one. */
  readonly botName: string;
  readonly names: readonly GithubBotName[];
  readonly reach: GithubBotReach;
  /** Null while they aren't read. */
  readonly triggers: GithubBotTriggers | null;
}

/** An account the bot can't use, or is about to lose, in Connect's words. */
export interface GithubStoppedAccount {
  readonly linkId: string;
  readonly name: string;
  /** The line beside the account's name. */
  readonly line: string;
  /** Whether `line` says whom it is about, so the name isn't put before it. */
  readonly complete: boolean;
  readonly action: GithubAccountAction | null;
  readonly message: string | null;
  readonly giveUp: GithubAccountView["giveUp"];
}

export type GithubBotRowView =
  /** No row: GitHub is among the services to add. */
  | { readonly kind: "addable"; readonly connected: boolean }
  /** Neither a row nor a service to add: that is being read. */
  | { readonly kind: "reading" }
  | { readonly kind: "unread"; readonly status: ServiceRowStatus }
  | {
      readonly kind: "stopped";
      readonly status: ServiceRowStatus;
      readonly stopped: GithubStoppedAccount;
      /** Another account goes on, so the row still opens its panel. */
      readonly answers: boolean;
    }
  | {
      readonly kind: "gone";
      readonly status: ServiceRowStatus;
      /** The account whose repository is gone, and GitHub's page for it. */
      readonly manage: {
        readonly linkId: string;
        readonly url: string;
      } | null;
    }
  | { readonly kind: "on"; readonly status: ServiceRowStatus };

/** The views that draw a row for a bot that is on GitHub. */
export type GithubDrawnRow = Exclude<
  GithubBotRowView,
  { readonly kind: "addable" | "reading" }
>;

/** Whether an account works, so the row opens its panel. */
export function rowOpens(view: GithubDrawnRow): boolean {
  return view.kind !== "stopped" || view.answers;
}

function stoppedAccount(
  account: GithubConnectorAccount,
  github: GithubConnection,
  environment: string | null,
): GithubStoppedAccount {
  const view = githubAccountView(account, github, environment);
  const told: GithubStoppedAccount = {
    linkId: account.linkId,
    name: githubAccountName(account.accountLogin),
    line: view.line,
    complete: account.status === "awaiting_approval" && view.tone === "waiting",
    action: view.action,
    message: view.message,
    giveUp: view.giveUp,
  };
  if (account.status === "connected")
    return { ...told, line: GITHUB_ACCOUNT_COPY.newPermissions };
  const { signsInFor, line, tone } = githubHeadView(github);
  // Connect puts this line and its button on GitHub's own row.
  if (
    signsInFor === null ||
    view.action !== null ||
    (account.reason !== "sign_in_ended" && account.reason !== "unlinked")
  )
    return told;
  const action: GithubAccountAction = {
    kind: "sign-in",
    label: GITHUB_ACCOUNT_COPY.signIn,
    linkId: account.linkId,
  };
  return account.reason === "sign_in_ended" && tone === "failed"
    ? { ...told, line, complete: true, action }
    : { ...told, action };
}

/**
 * 0 for an account that stopped, 1 for one that works or is ready to finish,
 * 2 for a request nobody answered with a yes, null for one with nothing to say.
 * One that is only installed on GitHub has nothing to say here, as it isn't
 * connected and Connect offers it; a request an owner said yes to still counts.
 */
function trouble(
  account: GithubConnectorAccount,
  { tone }: GithubAccountView,
): 0 | 1 | 2 | null {
  const { status, reason } = account;
  if (status === "connected") return reason === "new_permissions" ? 1 : null;
  if (reason === "declined") return 2;
  if (status === "awaiting_approval") return tone === "waiting" ? 2 : 1;
  return reason === "installed_not_connected" ? null : 0;
}

/**
 * The accounts to tell about, those that stopped first. A request that waits
 * counts only while no account works: the bot was never in that one.
 */
export function githubStoppedAccounts(
  standing: Pick<GithubBotStanding, "github" | "environment">,
): readonly GithubStoppedAccount[] {
  const { github, environment } = standing;
  if (typeof github === "string") return [];
  const most = githubWorks(github) ? 1 : 2;
  return github.accounts
    .flatMap((account) => {
      const rank = trouble(
        account,
        githubAccountView(account, github, environment),
      );
      return rank === null || rank > most
        ? []
        : [{ rank, stopped: stoppedAccount(account, github, environment) }];
    })
    .toSorted((left, right) => left.rank - right.rank)
    .map(({ stopped }) => stopped);
}

/** Each address the bot answers to, once, in the accounts' order. */
export function githubBotAddresses({
  botName,
  names,
}: Pick<GithubBotStanding, "botName" | "names">): readonly string[] {
  const known = names.map(({ name }) => name);
  return [
    ...new Set(
      (known.length === 0 ? [botName] : known).flatMap(
        (name) => mentionText("github", name) ?? [],
      ),
    ),
  ];
}

/** How the menu's button and the row name the ticked repositories. */
export function githubPickedLabel(
  repositories: readonly GithubBotRepository[],
): string {
  return repositories.length === 1
    ? repositories[0].label
    : GITHUB_ACCOUNT_COPY.count(repositories.length);
}

/** The line for ticked repositories GitHub no longer gives, or null. */
export function githubGoneLine(reach: GithubBotReach): string | null {
  if (reach.kind !== "picked" || reach.repositories.length === 0) return null;
  const { repositories } = reach;
  if (repositories.some(({ connected }) => connected)) return null;
  return repositories.length === 1
    ? COPY.notConnected(repositories[0].label)
    : COPY.severalNotConnected(repositories.length);
}

function onStatus(standing: GithubBotStanding): ServiceRowStatus {
  const { reach, triggers } = standing;
  const addresses = githubBotAddresses(standing);
  const parts = [
    addresses.length > 1 ? COPY.nameCount(addresses.length) : addresses[0],
    reach.kind === "picked"
      ? COPY.onlyIn(githubPickedLabel(reach.repositories))
      : null,
    triggers === null ? null : githubBotTriggerCount(triggers),
  ];
  return { tone: "plain", text: parts.filter(Boolean).join(" · ") };
}

/** Whether Connect lists an account that works. */
export function githubWorks(github: GithubBotStanding["github"]): boolean {
  return (
    typeof github !== "string" &&
    github.accounts.some(({ status }) => status === "connected")
  );
}

/** How the row stands without a word from Connect. */
function untoldRowView(
  github: "reading" | "failed" | "unknown",
  standing: GithubBotStanding,
): GithubBotRowView {
  if (!standing.listed)
    return github === "reading"
      ? { kind: "reading" }
      : { kind: "addable", connected: false };
  return github === "failed"
    ? {
        kind: "unread",
        status: { tone: "plain", text: GITHUB_ACCOUNT_COPY.noAnswer },
      }
    : { kind: "on", status: onStatus(standing) };
}

/** GitHub's row in a bot's Channels while no connection is under way. */
export function githubBotRowView(
  standing: GithubBotStanding,
): GithubBotRowView {
  const { github, reach } = standing;
  if (typeof github === "string")
    return reach.kind === "removed" && standing.listed
      ? { kind: "addable", connected: true }
      : untoldRowView(github, standing);
  const connected = github.accounts.filter(
    (account) => account.status === "connected",
  );
  const answers = connected.length > 0;
  // The bot's settings can be older than Connect's answer.
  if (reach.kind === "removed") return { kind: "addable", connected: answers };
  const stopped = githubStoppedAccounts(standing).at(0);
  if (stopped !== undefined)
    return {
      kind: "stopped",
      status: {
        tone: "attention",
        text: stopped.complete
          ? stopped.line
          : `${stopped.name} · ${stopped.line}`,
      },
      stopped,
      answers,
    };
  if (!answers) return { kind: "addable", connected: false };
  const gone = githubGoneLine(reach);
  if (gone === null) return { kind: "on", status: onStatus(standing) };
  return {
    kind: "gone",
    status: { tone: "attention", text: gone },
    manage: goneManage(reach, connected),
  };
}

function goneManage(
  reach: GithubBotReach,
  connected: readonly GithubConnectorAccount[],
): Extract<GithubBotRowView, { readonly kind: "gone" }>["manage"] {
  const key =
    reach.kind === "picked" ? reach.repositories.at(0)?.installKey : undefined;
  const account = connected.find(({ installKey }) => installKey === key);
  return account === undefined || account.manageUrl === null
    ? null
    : { linkId: account.linkId, url: account.manageUrl };
}
