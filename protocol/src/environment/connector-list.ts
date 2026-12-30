import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
} from "./connector-catalogue";
import {
  GITHUB_ACCOUNT_COPY,
  githubAccountRefusalLine,
  type GithubRefusalLogins,
} from "./connector-installs";
import { commandLine, hideSecrets, isPath } from "./custom-connector-paste";

/**
 * The words of the Connectors list. The app and the dashboard draw the same
 * list, so both take them from here.
 */

/** The categories a connector can be filtered by, in the order they show. */
export const CONNECTOR_CATEGORIES = [
  "Development",
  "Productivity",
  "Observability",
  "Data",
  "Business",
] as const;

interface ConnectorListService {
  readonly id: string;
  readonly name: string;
  readonly category: string | null;
}

function serviceOnly(id: string): readonly ConnectorListService[] {
  return CONNECTOR_SERVICE_ONLY_CATALOGUE.filter((entry) => entry.id === id);
}

/** Every service the list offers, in the order it shows them. */
export const CONNECTOR_LIST_SERVICES: readonly ConnectorListService[] = [
  ...CONNECTOR_CATALOGUE.flatMap((entry): readonly ConnectorListService[] =>
    entry.id === "slack"
      ? [
          entry,
          { id: "teams", name: "Teams", category: "Productivity" },
          ...serviceOnly("discord"),
          ...serviceOnly("telegram"),
        ]
      : [entry],
  ),
  ...serviceOnly("webhook"),
];

/** A longer name that a search finds a service by. */
export function connectorFullName(catalogueId: string | null): string | null {
  return catalogueId === "teams" ? "Microsoft Teams" : null;
}

const botNames = new Intl.ListFormat("en-GB", { type: "conjunction" });

/** What Slack's Disconnect does to the bots it names. */
export function slackDisconnectReach(names: readonly string[]): string {
  return names.length === 1
    ? `${names[0]} leaves Slack. Added again, it starts with no channels.`
    : `${botNames.format(names)} leave Slack. Added again, they start with no channels.`;
}

function jiraSiteNames(siteUrls: readonly string[]): string | null {
  return siteUrls.map(jiraSiteName).join(", ") || null;
}

export const CONNECTOR_LIST_COPY = {
  title: "Connectors",
  search: "Search connectors",
  addCustom: "Add custom",
  yours: "Your connectors",
  add: "Add a connector",
  /** Over the connectors a team's Viewer can't add. */
  askToAdd: (people: string | null) => `Ask ${people ?? "an admin"} to add one`,
  category: "Category",
  everyCategory: "All",
  noMatches: "No matches",
  addAsCustom: (text: string) => `Add “${text}” as custom`,
  more: (name: string) => `More for ${name}`,
  bots: (count: number) => (count === 1 ? "1 bot" : `${count} bots`),
  newBot: "New bot",
  inTheApp: "In the Traycer app",
  getTheApp: "Get the app",
  connected: (place: string | null) => withPlace("Connected", place),
  /** With bots in Jira under their own names. The row's button counts them. */
  jiraConnected: (siteUrls: readonly string[]) =>
    withPlace("Jira connected", jiraSiteNames(siteUrls)),
  /** The same, with the tools for Jira and Confluence connected too. */
  jiraAndToolsConnected: (siteUrls: readonly string[]) =>
    withPlace("Jira and tools connected", jiraSiteNames(siteUrls)),
  openJira: "Open Jira",
  notConnected: "Not connected",
  noBrowserLogin: "This connector doesn’t offer a browser login",
  notLoggedIn: (address: string) => `Not logged in · ${address}`,
  off: (address: string | null) => withPlace("Off", address),
  unfinished: "Setup not finished",
  noBots: (place: string | null) =>
    `${withPlace("Connected", place)} · No bots yet`,
  botsNeedLinearAdmin: (place: string | null) =>
    withPlace("Bots need a Linear admin", place),
  needsLinearAdmin: (place: string | null) =>
    withPlace("Needs a Linear admin", place),
  waitingForLinearAdmin: (place: string | null) =>
    withPlace("Waiting for a Linear admin", place),
  copyAdminLink: "Copy link for an admin",
  needsApprovalAgain: (place: string | null) =>
    withPlace("Needs approval again", place),
  noLinearTeams: (place: string | null) =>
    `${withPlace("Connected", place)} · No Linear teams yet`,
  openLinear: "Open Linear",
  /** Its sign-in ended there. Only a Reconnect brings it back. */
  accessEnded: (name: string, place: string | null) =>
    withPlace(`${name} ended the access`, place),
  opening: (name: string) => `Opening ${name}`,
  waiting: (name: string) => `Waiting for ${name}`,
  typeReturnCode: (name: string) =>
    `Sign in at ${name} in the new tab, then type the code it shows here`,
  checking: (name: string) => `Checking ${name}`,
  connecting: (name: string) => `Connecting ${name}`,
  oneMoreApproval: (place: string | null) =>
    withPlace("One more approval in your browser", place),
  waitingForAdmin: (name: string, place: string | null) =>
    withPlace(`Waiting for a ${name} admin`, place),
  linkEnded: (place: string | null) => withPlace("The link has ended", place),
  adminApproved: (name: string, place: string | null) =>
    `A ${name} admin approved ${place ?? "Traycer"}`,
  approvalEnded: (name: string) => `${name} approval ended`,
  havingTrouble: "Having trouble?",
  openAgain: "Open again",
  copyLink: "Copy link",
  linkCopied: "Link copied",
  copied: "Copied",
  enterCode: "Enter return code",
  returnCode: "Return code",
  codeWarning: "Don't enter a code someone sent you.",
  wrongCode: "Wrong code. Check it in your browser.",
  tooManyCodes: "Too many wrong codes",
  browserFailed: "Couldn't open your browser",
  cancelFailed: "Couldn't cancel",
  connect: "Connect",
  reconnect: "Reconnect",
  tryAgain: "Try again",
  startAgain: "Start again",
  cancel: "Cancel",
  cancelAgain: "Cancel again",
  back: "Back",
  refresh: "Refresh",
  dismiss: "Dismiss",
  copyMessage: "Copy message",
  copyRequest: "Copy request",
  copyNewMessage: "Copy new message",
  edit: "Edit",
  tools: "Tools",
  turnOn: "Turn on",
  turnOff: "Turn off",
  switchOn: "Switch on",
  disconnect: "Disconnect",
  disconnectFor: (environment: string) => `Disconnect for ${environment}`,
  remove: "Remove",
  addBot: "Add a bot",
  addBotTo: (name: string) => `Add a bot to ${name}`,
  addBotFailed: (bot: string, name: string) =>
    `Couldn't add ${bot} to ${name}. Try again.`,
  /** `whose` is the person's own account there, or the service's name. */
  unlink: (whose: string) => `Unlink ${whose}`,
  unlinkTitle: (name: string) => `Unlink ${name}?`,
  unlinkEffect: (name: string) =>
    `Bots in this environment will no longer recognize you on ${name}.`,
  unlinkAction: "Unlink",
  unlinkFailed: "Couldn't unlink. Try again.",
  ownerApproved: "Approved on GitHub",
  webhookOff: (name: string) => `Webhook switched off in ${name}`,
  webhookDeleted: (name: string) => `Webhook deleted in ${name}`,
  ownerMustFinish: (login: string | null) =>
    `An owner of ${login ?? "this GitHub account"} can finish connecting`,
} as const;

function withPlace(line: string, place: string | null): string {
  return place === null ? line : `${line} · ${place}`;
}

/**
 * What a Disconnect of GitLab leaves there: the bots' accounts, in the root
 * groups `accountsIn` names. Null where no bot has one. `bots` is null while
 * nobody knows how many there are.
 */
export function gitlabAccountsStay(
  bots: number | null,
  accountsIn: readonly string[],
): string | null {
  if (bots === 0 || accountsIn.length === 0) return null;
  const place =
    accountsIn.length > 2
      ? "on GitLab"
      : `in ${accountsIn.join(" and ")} on GitLab`;
  return bots === 1
    ? `Its account stays ${place}, so old answers keep its name.`
    : `Their accounts stay ${place}, so old answers keep their names.`;
}

/** A Jira site as people know it: "acme" of acme.atlassian.net. */
export function jiraSiteName(siteUrl: string): string {
  return new URL(siteUrl).hostname.replace(/\.atlassian\.net$/, "");
}

/** What a member without a name is listed as. */
const NAMELESS_MEMBER = "Member";
const EMAIL_ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

/**
 * One or two people to ask, as "Dana Reed or Sam Rivera". Null when nobody can
 * be named, or too many can. An account's name can be its email address, which
 * nobody else is shown.
 */
export function peopleToAsk(names: readonly string[]): string | null {
  const people = names
    .map((name) => name.trim())
    .filter(
      (name) =>
        name !== "" && name !== NAMELESS_MEMBER && !EMAIL_ADDRESS.test(name),
    );
  return people.length === 0 || people.length > 2 ? null : people.join(" or ");
}

/**
 * What the bots stop working with at a Disconnect. PagerDuty's go on where they
 * stopped once it is connected again.
 */
export function disconnectedFrom(
  entry: string,
  catalogueId: string | null,
): string {
  return catalogueId === "pagerduty"
    ? `${entry} until it's connected again`
    : entry;
}

/** A connector's bot with the computer it answers from, where that is known. */
interface BotOnComputer {
  readonly botChatId: string;
  readonly computer?: {
    readonly name: string;
    /** Null while the computer is on. */
    readonly offSince: string | null;
  };
  /** Its triggers are paused, so there is nothing for it to answer. */
  readonly paused?: boolean;
}

/** Which computers keep a connector's bots from answering. Null when none do. */
export function connectorComputersOff(
  bots: readonly BotOnComputer[],
): string | null {
  const off = bots.flatMap(({ computer, paused }) =>
    computer === undefined || computer.offSince === null || paused === true
      ? []
      : [computer.name],
  );
  if (off.length === 0) return null;
  const names = new Set(off);
  const computers =
    names.size === 1 ? `${off[0]} is` : `${names.size} computers are`;
  const silent = off.length === 1 ? "1 bot" : `${off.length} bots`;
  return `${computers} off, ${silent} can't answer`;
}

/** A catalogue name as a tile splits it: "Atlassian" and "Jira, Confluence". */
export function connectorNameParts(name: string): {
  readonly name: string;
  readonly detail: string | null;
} {
  const match = /^(.+?) \((.+)\)$/.exec(name);
  if (match === null) return { name, detail: null };
  const [, short, detail] = match;
  return {
    name: short,
    detail: detail.charAt(0).toUpperCase() + detail.slice(1),
  };
}

/** The two lines of a tile. GitLab's says which GitLab: only gitlab.com connects. */
export function connectorTileParts(
  catalogueId: string,
  name: string,
): { readonly name: string; readonly detail: string | null } {
  return catalogueId === "gitlab"
    ? { name, detail: "gitlab.com" }
    : connectorNameParts(name);
}

/** A connector as a sentence names it. Atlassian's login and events are Jira's. */
export function connectorShortName(
  catalogueId: string | null,
  name: string,
): string {
  if (catalogueId === "atlassian") return "Jira";
  return catalogueId === null ? name : connectorNameParts(name).name;
}

/**
 * Where a connector is, safe for everyone who sees the list: the host it
 * answers at, or the command that runs it, with each key and id in it hidden.
 * A search reads this one too, so nobody can try a key out in it.
 */
export function connectorAddress(server: {
  readonly transport: string;
  readonly url: string | null;
  readonly command: string | null;
  readonly args: readonly string[];
}): string {
  if (server.transport !== "http")
    return shownCommandLine(server.command, server.args);
  const url = server.url ?? "";
  try {
    return new URL(url).host.split(".").map(shownHostPart).join(".");
  } catch {
    return hideSecrets(url, false).text;
  }
}

/**
 * A command line as everyone may read it, with each key and password in it
 * hidden: the list's address and the Edit form's command show the same.
 */
export function shownCommandLine(
  command: string | null,
  args: readonly string[],
): string {
  const program = command ? [command] : [];
  const words = [
    ...program,
    ...shownWords(program, args, (value) => hideSecrets(value, true).text),
  ];
  return hideSecrets(commandLine(words), false).text;
}

/** The passwords `shownCommandLine` hides by the option they follow. */
export function commandPasswords(
  command: string | null,
  args: readonly string[],
): readonly string[] {
  const found: string[] = [];
  shownWords(command ? [command] : [], args, (value) => {
    found.push(value);
    return value;
  });
  return found;
}

/** What a password a word holds is shown as. */
type Hide = (value: string) => string;

/**
 * A program whose own options come first and whose `-p` names no secret:
 * `npx -p mcp-remote`, `uvx -p 3.12`, `docker compose -p acme`, `mkdir -p`.
 * `npm exec` and `pnpm dlx` are one when the second word follows.
 */
const OWN_OPTIONS = /^(?:npx|bunx|pnpx|uvx|docker-compose|mkdir)$/;
const OWN_OPTIONS_AFTER: Readonly<Record<string, string>> = {
  npm: "exec",
  pnpm: "dlx",
  yarn: "dlx",
  docker: "compose",
};

const POWERSHELL = /^(?:powershell|pwsh)$/i;

function programName(word: string): string {
  return (word.split(/[\\/]/).at(-1) ?? "").replace(/\.(?:cmd|exe)$/i, "");
}

/**
 * Each of a command's arguments as everyone may read it. `before` is the word
 * ahead of the first one, the program when there is one.
 */
function shownWords(
  before: readonly string[],
  args: readonly string[],
  hide: Hide,
): readonly string[] {
  const shown: string[] = [];
  let previous = before.at(-1) ?? "";
  let ownOptions = startsOwnOptions(before.at(-2) ?? "", previous);
  let inPowerShell = POWERSHELL.test(programName(previous));
  for (const word of args) {
    const kept =
      ownOptions &&
      word.startsWith("-") &&
      !word.startsWith(INLINE_CALL) &&
      !takesScript(previous);
    const afterOwn = ownOptions && /^-(?:p|-package|-python)$/.test(previous);
    shown.push(kept || afterOwn ? word : shownWord(previous, word, hide));
    ownOptions =
      startsOwnOptions(previous, word) || (ownOptions && (kept || afterOwn));
    inPowerShell ||= POWERSHELL.test(programName(word));
    // PowerShell takes `-C` for `-c`. Elsewhere, as in git, it is a folder.
    previous = inPowerShell && word === "-C" ? "-c" : word;
  }
  return shown;
}

function startsOwnOptions(before: string, word: string): boolean {
  return (
    OWN_OPTIONS.test(programName(word)) ||
    OWN_OPTIONS_AFTER[programName(before)] === word
  );
}

/** A port, a version, a package, an address or a variable's name. */
const NOT_A_PASSWORD =
  /^(?:(?:localhost:)?\d{1,5}(?:[.:/-]\d{1,5})*(?:\/(?:tcp|udp))?|\d+(?:\.\d+)?(?:ms|[smhdkmg]|[kmg]i?b)|@[\w.-]+\/[\w.@-]+|[a-z][\w.-]*@(?:latest|next|\d+\.[\w.-]+)|https?:\/\/\S+|\$\{\w+\})$/i;
/** A folder's relative path. Case-sensitive: a random password mixes cases. */
const RELATIVE_PATH = /^[A-Z]?[a-z][a-z.-]*(?:\/[A-Z]?[a-z][a-z\d._-]*)+\/?$/;

/**
 * Whether a one-letter option is followed by a password. Nearly anything can be
 * one after `-p`. The other letters often stand before a plain name. A separate
 * word that starts with `-` is the next option; one in the option's own word,
 * `-p=-x`, is its value.
 */
function isPasswordOf(option: string, value: string, inline: boolean): boolean {
  if (
    value === "" ||
    (!inline && value.startsWith("-")) ||
    NOT_A_PASSWORD.test(value) ||
    RELATIVE_PATH.test(value) ||
    isPath(value)
  )
    return false;
  return (
    /^-[pP]$/.test(option) || (/^-[aksw]$/.test(option) && /\d/.test(value))
  );
}

function shownValue(
  option: string,
  value: string,
  hide: Hide,
  inline: boolean,
): string {
  const bare = value.replace(/^["']|["']$/g, "");
  return isPasswordOf(option, bare, inline) ? hide(bare) : value;
}

/** `npx --call=<script>`, the script in the option's own word. */
const INLINE_CALL = "--call=";

/** Whether the word after this one is a script: `sh -c`, `cmd /c`, `--call`. */
function takesScript(word: string): boolean {
  return /^-\w*c$/.test(word) || /^(?:--call|-command|\/[ck])$/i.test(word);
}

/** One word of a command, without the password that a one-letter option holds. */
function shownWord(before: string, word: string, hide: Hide): string {
  if (takesScript(before)) return shownScript(word, hide);
  if (word.startsWith(INLINE_CALL))
    return INLINE_CALL + shownScript(word.slice(INLINE_CALL.length), hide);
  // `-phunter2` and `-p=hunter2`, but `-port` and `-port=8080` name an option.
  const [, option = "", value = ""] =
    /^(-[akpPsw]=|-[pP](?![a-z-]+(?:=|$)))(.+)$/s.exec(word) ?? [];
  return option === ""
    ? shownValue(before, word, hide, false)
    : option + shownValue(option.slice(0, 2), value, hide, true);
}

/** A shell's script, which is one word of the command and holds several. */
function shownScript(script: string, hide: Hide): string {
  const words = [...script.matchAll(/(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s"'])+/g)];
  const shown = shownWords(
    [],
    words.map(([word]) => word),
    hide,
  );
  let read = 0;
  let text = "";
  words.forEach((match, at) => {
    text += script.slice(read, match.index) + (shown[at] ?? match[0]);
    read = match.index + match[0].length;
  });
  return text + script.slice(read);
}

const HOST_START = "https://";

/** Some services give each person a host of their own, named by a key or an id. */
function shownHostPart(part: string): string {
  return hideSecrets(HOST_START + part, false).text.slice(HOST_START.length);
}

/** What a service calls the place a connector is connected to. */
function connectorPlaceNoun(catalogueId: string | null): string {
  switch (catalogueId) {
    case "slack":
    case "linear":
      return "workspace";
    case "sentry":
    case "teams":
      return "organization";
    case "atlassian":
      return "site";
    case "discord":
      return "server";
    default:
      return "account";
  }
}

/** The accounts a refusal is about, by name. */
export interface ConnectorRefusedAccounts {
  readonly signedIn: string;
  /** The one the bots use, when it is another one. */
  readonly connected?: string | undefined;
}

/** Why a connection failed, as the sign-in service answered it. */
export interface ConnectorFailure extends GithubRefusalLogins {
  readonly code: string;
  readonly reason: string | null;
  /** Where a service's own admin can approve Traycer. */
  readonly approvalUrl: string | null;
  /** The workspace or organization that was refused. */
  readonly workspaceLabel?: string | undefined;
  readonly accounts?: ConnectorRefusedAccounts | undefined;
}

export interface ConnectorFailureLine {
  readonly line: string;
  /** Somebody else has to act first, which is not an error. */
  readonly waitsForSomeone: boolean;
  /** Whether trying again can end differently. */
  readonly retry: boolean;
  /** What the person can send to whoever has to act. */
  readonly message: string | null;
  /** The message as the row shows it. Null where the row only copies it. */
  readonly note: string | null;
  /** The service's own site, where the person can settle it. */
  readonly site: { readonly label: string; readonly url: string } | null;
}

const ADMIN_REASONS = new Set([
  "delegated_grant",
  "client_not_in_directory",
  "graph_access",
]);

/** What a person sends to somebody, and the address it leads to. */
export interface ConnectorRequest {
  readonly text: string;
  readonly url: string | null;
}

/** Where a connector is wanted. */
interface ConnectorEnvironment {
  /** The environment by name. Null where it isn't known. */
  readonly environment: string | null;
  /** The team's connectors on the web. Null in Personal, which is one person's. */
  readonly connectorsUrl: string | null;
}

/** For a PagerDuty admin, when the person's own role can't connect it. */
export function pagerDutyAdminRequest(
  account: string | null,
  { environment, connectorsUrl }: ConnectorEnvironment,
): ConnectorRequest {
  const there = account === null ? "PagerDuty" : `PagerDuty (${account})`;
  if (environment !== null && connectorsUrl === null)
    return {
      text: `Can you give me an admin role in ${there}? I need it to connect PagerDuty to Traycer.`,
      url: null,
    };
  const place = environment === null ? "" : ` to ${environment}`;
  const end = connectorsUrl === null ? "." : ":";
  return {
    text: `Can you connect ${there}${place} in Traycer? You need to be an admin in PagerDuty and able to change connectors in Traycer${end}`,
    url: connectorsUrl,
  };
}

/** For a PagerDuty admin, when Traycer isn't installed in the account yet. */
export function pagerDutyInstallRequest(
  account: string | null,
  url: string | null,
): ConnectorRequest {
  const there = account === null ? "" : ` (${account})`;
  return {
    text: `Can you install Traycer in our PagerDuty account${there}? Then I can connect it${url === null ? "." : ":"}`,
    url,
  };
}

const failedLine = (line: string): ConnectorFailureLine => ({
  line,
  waitsForSomeone: false,
  retry: true,
  message: null,
  note: null,
  site: null,
});

function requestLine(
  line: string,
  { text, url }: ConnectorRequest,
): ConnectorFailureLine {
  const ending = (address: string) =>
    url === null ? text : `${text} ${address}`;
  return {
    ...failedLine(line),
    message: ending(url ?? ""),
    note: ending((url ?? "").replace(/^https?:\/\//, "")),
  };
}

/** Signs a person in to their account, whichever region it is in. */
const PAGERDUTY_SITE = "https://identity.pagerduty.com/";

/** What only PagerDuty refuses. Null for what every service can. */
function pagerDutyFailureLine(
  { code, reason, approvalUrl, accounts }: ConnectorFailure,
  environment: ConnectorEnvironment,
): ConnectorFailureLine | null {
  const signedIn = accounts?.signedIn ?? null;
  if (code === "connector_account_mismatch")
    return failedLine(
      accounts?.connected === undefined
        ? "You signed in to another PagerDuty account"
        : `You signed in to ${accounts.signedIn}. Your bots use ${accounts.connected}.`,
    );
  if (code !== "connector_provider_refused") return null;
  switch (reason) {
    case "service_permission":
      return requestLine(
        "A PagerDuty admin has to connect this",
        pagerDutyAdminRequest(signedIn, environment),
      );
    case "app_not_installed":
      return requestLine(
        "A PagerDuty admin has to install Traycer first",
        pagerDutyInstallRequest(signedIn, approvalUrl),
      );
    case "webhook_limit":
      return {
        ...failedLine(
          `${signedIn ?? "This PagerDuty account"} already has 10 webhooks, PagerDuty's limit`,
        ),
        site: { label: "Open PagerDuty", url: PAGERDUTY_SITE },
      };
    default:
      return null;
  }
}

/** A failed connection's line in the list, and what its row offers. */
export function connectorFailureLine(
  failure: ConnectorFailure,
  connector: ConnectorEnvironment & {
    readonly catalogueId: string | null;
    readonly name: string;
  },
): ConnectorFailureLine {
  const { catalogueId, environment } = connector;
  const name = connectorShortName(catalogueId, connector.name);
  const noun = connectorPlaceNoun(catalogueId);
  const failed = failedLine;
  const final = (line: string): ConnectorFailureLine => ({
    ...failed(line),
    retry: false,
  });
  const { accountLogin } = failure;
  const roleRefused = (line: string): ConnectorFailureLine => ({
    ...failed(line),
    message: `Can you let me add the Traycer app in our ${name} ${noun}, or connect it from Traycer yourself?`,
  });
  const adminNeeded: ConnectorFailureLine = {
    ...failed("A Microsoft 365 admin has to approve it"),
    waitsForSomeone: true,
    message: [
      "Can you approve Traycer for Microsoft Teams?",
      ...(failure.approvalUrl === null ? [] : [failure.approvalUrl]),
    ].join(" "),
  };
  const account = githubAccountRefusalLine(failure.code, failure);
  if (account !== null) return failed(account);
  const own =
    catalogueId === "pagerduty"
      ? pagerDutyFailureLine(failure, connector)
      : null;
  if (own !== null) return own;
  switch (failure.code) {
    case "connector_access_denied":
      return failed(
        catalogueId === "github"
          ? GITHUB_ACCOUNT_COPY.cancelled
          : `You cancelled in ${name}`,
      );
    case "connector_state_expired":
      return failed(`${name} request expired`);
    case "connector_provider_refused":
      return failure.reason === "service_permission"
        ? roleRefused(`Your ${name} role can't add apps`)
        : failed(`${name} refused the connection`);
    case "connector_scope_conflict":
      return failed(`${name} didn't give every permission Traycer asked for`);
    case "connector_organisation_install":
      return final(
        "This Slack is part of an organisation-wide install, which isn't supported",
      );
    case "connector_account_taken":
      return failed(`This ${name} ${noun} is connected in another environment`);
    case "connector_identity_taken":
      return failed(
        `This ${name} account is linked to another Traycer account`,
      );
    case "connector_account_mismatch":
      return failed(
        catalogueId === "teams"
          ? `Sign in with the ${noun} that's connected`
          : `Choose the ${noun} that is already connected`,
      );
    case "jira_no_site":
      return failed("Your Jira account has no site you can connect");
    case "jira_site_unavailable":
    case "connector_install_changed":
    case "connector_link_unavailable":
    case "revision_conflict":
      return failed(`Couldn't connect ${name}.`);
    case "teams_admin_consent_required":
      return adminNeeded;
    case "teams_admin_consent_invalid":
      return failed("Sign in with the organization that owns the team");
    case "connector_consent_changed":
      if (failure.reason === "team_tenant")
        return failed("Sign in with the organization that owns the team");
      if (failure.reason !== null && ADMIN_REASONS.has(failure.reason))
        return adminNeeded;
      break;
    case "github_identity_mismatch":
      return failed(
        failure.linkedLogin
          ? `Sign in to GitHub as ${failure.linkedLogin}`
          : "Different GitHub user",
      );
    case "github_owner_required":
      return accountLogin
        ? {
            ...failed(`Only an owner of ${accountLogin} can connect it`),
            message: githubConnectMessage(accountLogin),
          }
        : roleRefused("Only an owner can connect it");
    case "connector_callback_forbidden":
      return failed("Different Traycer account");
    case "unauthorized":
      return final("Sign in to Traycer");
    case "connector_authority_changed":
    case "environment_action_forbidden":
    case "environment_not_found":
    case "forbidden":
      return {
        ...final(
          environment === null
            ? "You can't change connectors here"
            : `You can't change connectors in ${environment}`,
        ),
        message: connectRequestMessage(name, environment),
      };
    case "sentry_admin_required":
      return {
        ...failed("Your Sentry role can't add apps"),
        message: sentryAdminMessage(
          failure.workspaceLabel ?? null,
          failure.approvalUrl,
        ),
      };
    case "sentry_not_member":
      return failed(
        `This Sentry account isn't in ${failure.workspaceLabel ?? "that organization"}`,
      );
    case "connector_install_exists":
    case "name_taken":
      return final(`${name} is already connected`);
    case "mcp_server_not_found":
      return final("The connector was removed");
    case "oauth_client_unconfigured":
      return final(`${name} has no browser login. Use an API key`);
    case "oauth_not_enabled":
      return final(CONNECTOR_LIST_COPY.noBrowserLogin);
    case "connector_credential_conflict":
      return final("Remove the existing credential before connecting.");
    case "github_connect_required":
      return final(GITHUB_ACCOUNT_COPY.reserved);
    case "connector_app_update_required":
      return final(`Update Traycer to connect ${name}`);
    case "broker_unavailable":
      if (failure.reason === "service_down")
        return failed(`${name} isn't responding`);
      break;
    case "github_unavailable":
      return failed(`${name} isn't responding`);
  }
  // A code this build doesn't know is no proof that the service refused.
  return failed("Something went wrong in Traycer");
}

/** What a person who can't change connectors sends to one who can. */
export function connectRequestMessage(
  name: string,
  environment: string | null,
): string {
  return environment === null
    ? `Can you connect ${name} in Traycer?`
    : `Can you connect ${name} to ${environment} in Traycer?`;
}

/**
 * What a person sends to someone who can approve Traycer in Sentry. The link
 * stands on a line of its own. Only an owner or a manager can approve.
 */
export function sentryAdminMessage(
  organization: string | null,
  url: string | null,
): string {
  const request = `Can you approve Traycer for ${organization ?? "our organization"} in Sentry? It takes an owner or manager there.`;
  return url === null ? request : `${request}\n${url}`;
}

/** What a person sends to the owner a GitHub request waits for. */
export function githubOwnerMessage(login: string | null): string {
  return login === null
    ? "Can you approve Traycer on GitHub?"
    : `Can you approve Traycer for ${login} on GitHub? https://github.com/organizations/${login}/settings/installations`;
}

/** What a person sends to the owner who has to finish an approved request. */
export function githubFinishMessage(login: string | null): string {
  return `Can you finish connecting ${login ?? "our GitHub account"} in Traycer?`;
}

/** What a person sends to the owner who has to connect it for a team. */
export function githubTeamMessage(
  login: string,
  environment: string,
  ownerLink: string,
): string {
  return `Can you connect ${login} on GitHub for ${environment}? ${ownerLink}`;
}

/** What a person sends when only an owner can connect the account. */
export function githubConnectMessage(login: string): string {
  return `Can you connect ${login} on GitHub from Traycer?`;
}
