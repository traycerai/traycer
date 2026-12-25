/**
 * The words of Settings ▸ Personal ▸ Secrets. Four words carry Personal pages:
 * Personal, secret, variable and host; nothing here names the mechanism a value
 * travels by.
 */

import type {
  SandboxSecretAccessConflict,
  SandboxSecretComputerRelease,
  SandboxSecretComputers,
} from "@traycer/protocol/host/sandbox-secrets-human-routes";
import type { ComputerSecretMissingCode } from "@traycer-clients/shared/environment/configuration-hosts";
import {
  formatSettingsDate,
  onSettingsDate,
} from "@/lib/settings/settings-date";
import { plural } from "@/lib/task-move/task-move-dependencies";

export const SECRETS_EMPTY_TEXT =
  "Values and logins your agents use on sandboxes.";

/** {@link SECRETS_EMPTY_TEXT}; `computers`: the server gives secrets to computers. */
export function secretsEmptyText(computers: boolean): string {
  return computers
    ? "Values and logins your agents use on sandboxes and computers."
    : SECRETS_EMPTY_TEXT;
}

/**
 * A team's Secrets text, as its subtitle and as its empty state. `computers`:
 * the server gives secrets to computers.
 */
export function teamSecretsDescription(
  name: string,
  computers: boolean,
): string {
  return computers
    ? `Values and logins ${name}'s agents use on its sandboxes and computers.`
    : `Values and logins ${name}'s agents use, on its sandboxes without being seen.`;
}

export const SECRETS_ADD_LABEL = "Add a secret";

/** In place of the list when Personal's secrets could not be read. */
export const PERSONAL_SECRETS_READ_FAILED = "Couldn't read Personal's secrets.";

/** In place of the kinds Add a secret does not offer: a provider's key. */
export const PROVIDER_KEYS_LINE = {
  before: "Provider keys are set on each provider's page, under ",
  link: "Providers",
  after: ".",
} as const;

/**
 * Who made a secret's current value and when: "added by you 24 Oct" for its
 * first, "replaced by you 24 Oct" after. Personal's values are all the
 * person's own; a team's author is not on the wire, so it is left out.
 */
export function secretValueOrigin(
  version: { readonly ordinal: number; readonly createdAt: number },
  byYou: boolean,
): string {
  const verb = version.ordinal === 1 ? "added" : "replaced";
  return `${verb}${byYou ? " by you" : ""} ${formatSettingsDate(version.createdAt, false)}`;
}

/**
 * What a secret's row says after its name: "Set · sent to api.stripe.com ·
 * added by you 24 Oct", each clause only when it is known. Several addresses
 * are joined with commas and the row wraps them.
 */
export function secretRowDetail(input: {
  readonly destinations: readonly string[];
  readonly origin: string | null;
}): string {
  const parts = ["Set"];
  if (input.destinations.length > 0) {
    parts.push(`sent to ${input.destinations.join(", ")}`);
  }
  if (input.origin !== null) parts.push(input.origin);
  return parts.join(" · ");
}

/** On a team's host, in place of the list's actions. */
export const TEAM_SECRETS_LINE =
  "Team secrets are used on the team's sandboxes.";

/** {@link TEAM_SECRETS_LINE}; `computers`: the server gives secrets to computers. */
export function teamSecretsLine(computers: boolean): string {
  return computers
    ? "Team secrets are used on the team's sandboxes and computers."
    : TEAM_SECRETS_LINE;
}

/** On the page once the server gives secrets to computers. */
export const SECRETS_CURSOR_LINE =
  "On a computer, a Cursor agent can use a secret only in commands it runs with Traycer's shell.";

export const SECRET_REVOKED_LABEL = "Revoked";

/**
 * Beside Replace value, Undo and Destroy, and under the recovery order: what
 * one change reaches.
 */
export const SECRET_SCOPE_LINE =
  "This changes the copy stored here. If the same credential is stored anywhere else, that copy needs its own replacement.";

/**
 * Who a secret's value reaches, for its custody sentence: `computers` when the
 * environment's computers get it, `computers_by_name` for one not saved yet,
 * whose name can still keep it from them, `sandboxes` when they don't (also
 * unless the server is known to give secrets to computers), `unknown` while the
 * list hasn't said it of a saved one.
 */
export type SecretAudience =
  | "computers"
  | "computers_by_name"
  | "sandboxes"
  | "unknown";

/** The names the server keeps from computers. */
export const RESERVED_NAME_CLAUSE =
  "changes how programs run or where they send requests";

/** Ends a custody sentence of a secret computers get. */
function readByLine(who: string, audience: SecretAudience): string {
  return audience === "computers_by_name"
    ? `${who} can read it, unless its name ${RESERVED_NAME_CLAUSE}.`
    : `${who} can read it.`;
}

/** Whether a custody sentence says that computers get the secret. */
export function reachesComputers(audience: SecretAudience): boolean {
  return audience === "computers" || audience === "computers_by_name";
}

/**
 * On a secret's Add and Replace: where Personal's value is stored and who
 * uses it. An MCP token and a provider key each have their own sentence.
 */
export const SECRET_CUSTODY_SENTENCE =
  "Stored encrypted in Traycer's cloud. Sandboxes use it without seeing it.";

/** No computer receives it. */
export function teamCustodySentence(name: string): string {
  return `Stored encrypted in Traycer's cloud. ${name}'s sandboxes and connected services use it without seeing it; no computer receives the value.`;
}

function teamAudienceCustodySentence(
  name: string,
  audience: SecretAudience,
): string {
  const stored = `Stored encrypted in Traycer's cloud. ${name}'s sandboxes and connected services use it without seeing it.`;
  if (reachesComputers(audience)) {
    return `${stored} ${readByLine("Anyone who can run work on one of its computers", audience)}`;
  }
  return audience === "unknown" ? stored : teamCustodySentence(name);
}

export function secretCustodySentence(
  personal: boolean,
  name: string,
  audience: SecretAudience,
): string {
  if (!personal) return teamAudienceCustodySentence(name, audience);
  return reachesComputers(audience)
    ? `${SECRET_CUSTODY_SENTENCE} ${readByLine("Programs on your computers", audience)}`
    : SECRET_CUSTODY_SENTENCE;
}

export const SECRET_REPLACE_STALE =
  "Changed somewhere else just now. Look again before you replace it.";

/** Save's label once a replacement came back stale: it replaces the newer value. */
export const SECRET_REPLACE_ANYWAY_LABEL = "Replace anyway";

/** If a secret leaked: the order that closes it fastest. */
export const SECRET_RECOVERY_TITLE = "If this secret leaked";

const SECRET_RECOVERY_STEPS: readonly string[] = [
  "Remove it first: every sandbox stops using the old value.",
  "Rotate the credential at the service it belongs to.",
  "Replace the value here.",
  "Grant it again.",
];

const SECRET_RECOVERY_COMPUTERS_STEPS: readonly string[] = [
  "Remove it first: sandboxes stop using the old value and computers stop getting it.",
  ...SECRET_RECOVERY_STEPS.slice(1),
];

/** {@link SECRET_RECOVERY_TITLE}'s steps; `computers`: the environment's computers get this secret. */
export function secretRecoverySteps(computers: boolean): readonly string[] {
  return computers ? SECRET_RECOVERY_COMPUTERS_STEPS : SECRET_RECOVERY_STEPS;
}

/** A computer that received a value saved under a secret's name. */
export type SecretComputerReceipt = NonNullable<
  SandboxSecretComputers["receivedByComputers"]
>[number];

/**
 * What the environment's computers get of one secret, as the list's
 * `include=computers` read gives it: only while the server gives secrets to
 * computers, and never for a kind with its own path, such as a provider key.
 */
export interface SecretComputersFields {
  readonly release: SandboxSecretComputerRelease;
  /**
   * The computers that received a value of it; `null` for a person who can't
   * change the secret, or an answer this build can't read.
   */
  readonly receivedBy: readonly SecretComputerReceipt[] | null;
}

/** "studio, build-box and 1 other": a computer without a name is counted. */
function computerNames(computers: readonly SecretComputerReceipt[]): string {
  const names = computers.flatMap(({ name }) => (name === null ? [] : [name]));
  const unnamed = computers.length - names.length;
  if (names.length === 0) return ".";
  const parts =
    unnamed === 0 ? names : [...names, plural(unnamed, "other", "others")];
  const last = parts.slice(-1).join("");
  const rest = parts.slice(0, -1).join(", ");
  return rest === "" ? `: ${last}.` : `: ${rest} and ${last}.`;
}

function computersHave(count: number): string {
  return plural(count, "computer has", "computers have");
}

/**
 * The computers that received a secret's value, where a leak is handled:
 * "2 computers have received this value: studio and build-box." One that got
 * only an earlier value has its own line.
 */
export function secretReceivedLines(
  receipts: readonly SecretComputerReceipt[],
): readonly string[] {
  const current = receipts.filter((receipt) => receipt.current);
  const earlier = receipts.filter((receipt) => !receipt.current);
  return [
    ...(current.length === 0
      ? []
      : [
          `${computersHave(current.length)} received this value${computerNames(current)}`,
        ]),
    ...(earlier.length === 0
      ? []
      : [
          `${computersHave(earlier.length)} received only an earlier value${computerNames(earlier)}`,
        ]),
  ];
}

/**
 * What Remove adds for a secret the environment's computers get, as removal
 * can't reach what a program on a computer already has, and the computers that
 * received it.
 */
export function secretRemoveComputersLines(
  computers: SecretComputersFields | null,
): readonly string[] {
  if (computers === null) return [];
  return [
    ...(computers.release === "released"
      ? [
          "Computers stop getting it. A program already running may still have it, so also replace it at the service it belongs to.",
        ]
      : []),
    ...secretReceivedLines(computers.receivedBy ?? []),
  ];
}

/** {@link secretRemoveComputersLines} for the secrets removed at once. */
export function secretsRemoveComputersLines(
  secrets: readonly (SecretComputersFields | null)[],
): readonly string[] {
  const only = secrets.length === 1 ? secrets.at(0) : undefined;
  if (only !== undefined) return secretRemoveComputersLines(only);
  const received = new Map(
    secrets
      .flatMap((computers) => computers?.receivedBy ?? [])
      .map((receipt) => [receipt.hostId, receipt]),
  );
  return [
    ...(secrets.some((computers) => computers?.release === "released")
      ? [
          "Computers stop getting them. A program already running may still have one, so also replace each at the service it belongs to.",
        ]
      : []),
    ...(received.size === 0
      ? []
      : [
          `${computersHave(received.size)} received a value of at least one of these${computerNames([...received.values()])}`,
        ]),
  ];
}

/**
 * Why the environment's computers don't get a secret, by the list's reason:
 * "Sandboxes only: …"; `null` for one they get. A reason this build doesn't
 * know (`withheld`) is stated without one.
 */
export function secretSandboxesOnlyLine(
  release: SandboxSecretComputerRelease,
): string | null {
  switch (release) {
    case "released":
      return null;
    case "login_in_parts":
      return "Sandboxes only: a login saved in parts. Save it again as one address to use it on computers.";
    case "not_a_variable":
      return "Sandboxes only: this kind isn't one value a program can read.";
    case "reserved_name":
      return `Sandboxes only: this name ${RESERVED_NAME_CLAUSE}.`;
    case "withheld":
      return "Sandboxes only.";
  }
}

const NOT_ON_COMPUTER_REASONS: Readonly<
  Record<ComputerSecretMissingCode, string>
> = {
  too_large: "too long",
  not_text: "not plain text",
  unreadable: "couldn't be read",
};

/**
 * On a computer's own list, for a secret it says it lacks; `code` is null for
 * a reason this build doesn't know.
 */
export function secretNotOnComputerLine(
  code: ComputerSecretMissingCode | null,
): string {
  return code === null
    ? "Not on this computer."
    : `Not on this computer: ${NOT_ON_COMPUTER_REASONS[code]}.`;
}

/**
 * Remove's confirmation: "Added by you on 24 Oct. Version 1." Each clause
 * only when it is known; nothing is ever "unknown".
 */
export function secretRemovePreview(input: {
  readonly added: string | null;
  readonly version: number | null;
}): string {
  const clauses: string[] = [];
  if (input.added !== null) clauses.push(`${input.added}.`);
  if (input.version !== null) clauses.push(`Version ${input.version}.`);
  return clauses.join(" ");
}

/**
 * The MCP servers that use a secret: "Used by Linear", "Used by Linear and
 * Sentry"; `null` when none does.
 */
export function secretUsedByPhrase(servers: readonly string[]): string | null {
  const first = servers.at(0);
  if (first === undefined) return null;
  if (servers.length === 1) return `Used by ${first}`;
  const second = servers.at(1) ?? "";
  return servers.length === 2
    ? `Used by ${first} and ${second}`
    : `Used by ${first}, ${second} and ${servers.length - 2} more`;
}

export interface SecretUsedByLine {
  readonly before: string;
  readonly link: string;
  readonly after: string;
}

/**
 * Remove's first line for a secret MCP servers use, around its "Connectors"
 * link to that page; `null` when no server uses it.
 */
export function secretUsedByLine(
  servers: readonly string[],
): SecretUsedByLine | null {
  const usedBy = secretUsedByPhrase(servers);
  if (usedBy === null) return null;
  const only = servers.length === 1 ? servers.at(0) : undefined;
  const consequence =
    only === undefined
      ? "Removing it leaves them without a credential; any that need one stop working until you pick another secret on "
      : `Removing it leaves ${only} without a credential; if the server needs one, it stops working until you pick another secret on `;
  return {
    before: `${usedBy}. ${consequence}`,
    link: "Connectors",
    after: ".",
  };
}

/**
 * Remove's one line, inside a key's row, for a key connectors use: "Hugging
 * Face will lose this key. Pick another on Connectors." It states only the
 * use the lookup found. Past one connector it names the first and counts the
 * rest, so the line stays one line; `null` when none uses the key.
 */
export function secretRemoveConnectorsLine(
  servers: readonly string[],
): SecretUsedByLine | null {
  const first = servers.at(0);
  if (first === undefined) return null;
  const others = servers.length - 1;
  const subject =
    others === 0
      ? first
      : `${first} and ${others} more ${others === 1 ? "connector" : "connectors"}`;
  return {
    before: `${subject} will lose this key. Pick another on `,
    link: "Connectors",
    after: ".",
  };
}

/**
 * {@link secretRemoveConnectorsLine} for the connectors that use any of `keys`
 * secrets removed at once.
 */
export function secretsRemoveConnectorsLine(
  servers: readonly string[],
  keys: number,
): SecretUsedByLine | null {
  const first = servers.at(0);
  if (keys === 1 || first === undefined) {
    return secretRemoveConnectorsLine(servers);
  }
  const others = servers.length - 1;
  return {
    before:
      others === 0
        ? `${first} will lose its key. Pick another on `
        : `${first} and ${plural(others, "more connector", "more connectors")} will lose their keys. Pick others on `,
    link: "Connectors",
    after: ".",
  };
}

/** The add clause of Remove's preview: "Added by you on 24 Oct". */
export function secretAddedClause(createdAt: number, byYou: boolean): string {
  return `Added${byYou ? " by you" : ""} ${onSettingsDate(createdAt)}`;
}

export const SECRET_RECOVERY_FALLBACK =
  "If Traycer can't be reached, finish or stop running agent turns and shells before stopping the sandbox to end its sessions.";

export const SECRETS_INLINE_ADD_LABEL = "Add secret";

/** A create whose answer never arrived may still have been saved. */
export function secretCreateUnconfirmedMessage(name: string): string {
  return `Couldn't confirm ${name} was saved. Try again.`;
}

/** A replacement whose answer never arrived may still have been saved. */
export const SECRET_REPLACE_UNCONFIRMED =
  "Couldn't confirm the new value was saved. Try again.";

/** A name the page already shows as a fixed key's row. */
export function secretNameTakenByRowMessage(name: string): string {
  return `${name} is already saved here. Use its row to replace or remove it.`;
}

/** A name in use by a key this page doesn't list. */
export function secretNameTakenMessage(name: string): string {
  return `${name} is already in use. Choose another name.`;
}

function domainPhrase(pattern: string): string {
  return pattern.startsWith("*.")
    ? `${pattern.slice(2)} and its subdomains`
    : pattern;
}

/** A fixed key's own addresses: "Sent to router.huggingface.co". */
export function secretSentToLine(destinations: readonly string[]): string {
  return `Sent to ${destinations.join(", ")}`;
}

/** A row's audience and limit: "All sandboxes in Personal · Only api.stripe.com". */
export function secretRowUsageLine(
  environment: string,
  patterns: readonly string[],
): string {
  const limit =
    patterns.length === 0
      ? `Any domain allowed by ${environment}`
      : `Only ${patterns.map(domainPhrase).join(", ")}`;
  return `All sandboxes in ${environment} · ${limit}`;
}

/**
 * What Remove costs. An environment key reaches every sandbox in the
 * environment; a fixed key only the sandboxes it was sent to.
 */
export function secretRemoveImpactLine(
  environment: string,
  mode: "environment" | "fixed",
): string {
  return mode === "environment"
    ? `All sandboxes in ${environment} will lose access, and this can’t be undone.`
    : "Sandboxes using this key will lose access, and this can’t be undone.";
}

/** {@link secretRemoveImpactLine} for `keys` secrets of one type removed at once. */
export function secretsRemoveImpactLine(
  environment: string,
  mode: "environment" | "fixed",
  keys: number,
): string {
  return mode === "fixed" && keys > 1
    ? "Sandboxes using these keys will lose access, and this can’t be undone."
    : secretRemoveImpactLine(environment, mode);
}

/** The button that removes the selected secrets: "Remove 3 secrets". */
export function secretsRemoveLabel(count: number): string {
  return `Remove ${plural(count, "secret", "secrets")}`;
}

/** The question that confirms it: "Remove 3 secrets?", or one by its name. */
export function secretsRemoveTitle(names: readonly string[]): string {
  const only = names.length === 1 ? names.at(0) : undefined;
  return `${only === undefined ? secretsRemoveLabel(names.length) : `Remove ${only}`}?`;
}

/** Under a row Remove left: its value was no longer the one confirmed. */
export const SECRET_REMOVE_STALE = "Not removed: its value changed.";

/** A Remove whose answer never arrived, for a key the list still names. */
export function secretRemoveUnconfirmedMessage(name: string): string {
  return `Couldn't confirm ${name} was removed. Try again.`;
}

/** Remove reached an older value, not the current one; the key stays. */
export const SECRET_REMOVE_NOT_CURRENT =
  "Only an older value was deleted. This key is still saved; remove it again.";

/** A limits save answered by a newer state of the key, by its code. */
export const SECRET_ACCESS_CONFLICT_MESSAGE: Readonly<
  Record<SandboxSecretAccessConflict["code"], string>
> = {
  secret_access_stale:
    "These limits changed somewhere else. Review them and save again.",
  access_mode_fixed: "Domain limits don't apply to this key.",
};

/** A save or a limits edit while its push to running sandboxes is in flight. */
export const SECRET_APPLYING_LABEL = "Applying";

/** A key being removed with the others selected, until its removal settles. */
export const SECRET_REMOVING_LABEL = "Removing";

/** Some running sandboxes could not be handed the save; Retry hands it over again. */
export const SECRET_DELIVERY_FAILED_LINE = "Some sandboxes not reached";

/** A replace this row made was accepted. */
export const SECRET_REPLACED_LABEL = "Replaced";

/** Where Add secret sits for a viewer who cannot change the list. */
export const SECRETS_READ_ONLY_LABEL = "Read only";

export function formatSecretUpdatedDate(updatedAtMs: number): string {
  if (!Number.isFinite(updatedAtMs) || updatedAtMs <= 0) return "Recently";
  if (Math.abs(Date.now() - updatedAtMs) < 60_000) return "Just now";
  return formatSettingsDate(updatedAtMs, false);
}
