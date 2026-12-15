/**
 * The words of Settings ▸ Personal ▸ Secrets. Four words carry Personal pages:
 * Personal, secret, variable and host; nothing here names the mechanism a value
 * travels by.
 */

import type { SandboxSecretAccessConflict } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import {
  formatSettingsDate,
  onSettingsDate,
} from "@/lib/settings/settings-date";

export const SECRETS_EMPTY_TEXT =
  "Values and logins your agents use on sandboxes.";

/** A team's Secrets text, as its subtitle and as its empty state. */
export function teamSecretsDescription(name: string): string {
  return `Values and logins ${name}'s agents use, on its sandboxes without being seen.`;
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

export const SECRET_REVOKED_LABEL = "Revoked";

/**
 * Beside Replace value, Undo and Destroy, and under the recovery order: what
 * one change reaches.
 */
export const SECRET_SCOPE_LINE =
  "This changes the copy stored here. If the same credential is stored anywhere else, that copy needs its own replacement.";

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

export function secretCustodySentence(personal: boolean, name: string): string {
  return personal ? SECRET_CUSTODY_SENTENCE : teamCustodySentence(name);
}

export const SECRET_REPLACE_STALE =
  "Changed somewhere else just now. Look again before you replace it.";

/** If a secret leaked: the order that closes it fastest. */
export const SECRET_RECOVERY_TITLE = "If this secret leaked";

export const SECRET_RECOVERY_STEPS: readonly string[] = [
  "Remove it first: every sandbox stops using the old value.",
  "Rotate the credential at the service it belongs to.",
  "Replace the value here.",
  "Grant it again.",
];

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
 * Remove's first line for a secret MCP servers use, around its "Connectors"
 * link to that page; `null` when no server uses it.
 */
export function secretUsedByLine(servers: readonly string[]): {
  readonly before: string;
  readonly link: string;
  readonly after: string;
} | null {
  const first = servers.at(0);
  if (first === undefined) return null;
  if (servers.length === 1) {
    return {
      before: `Used by ${first}. Removing it leaves ${first} without a credential; if the server needs one, it stops working until you pick another secret on `,
      link: "Connectors",
      after: ".",
    };
  }
  const second = servers.at(1) ?? "";
  const names =
    servers.length === 2
      ? `${first} and ${second}`
      : `${first}, ${second} and ${servers.length - 2} more`;
  return {
    before: `Used by ${names}. Removing it leaves them without a credential; any that need one stop working until you pick another secret on `,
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

/** Which domains can receive a key: any its environment allows, or its limit's. */
export function secretDomainReachLine(
  limited: boolean,
  environment: string,
): string {
  return limited
    ? "Only matching domains can receive this key."
    : `Any domain ${environment} allows can receive this key.`;
}

/**
 * Under the environment's allowed domains: what its sandboxes can reach, said
 * once. A warn list only names examples; an enforced list is the whole of it.
 */
export function environmentNetworkPolicyReachLine(
  environment: string,
  mode: "warn" | "enforce",
  listed: boolean,
): string {
  if (mode === "warn") {
    const reach = `Sandboxes in ${environment} can reach any public domain.`;
    return listed ? `${reach} Some examples:` : reach;
  }
  return listed
    ? `Sandboxes in ${environment} can reach only these domains:`
    : `Sandboxes in ${environment} can't reach any domain.`;
}

function domainPhrase(pattern: string): string {
  return pattern.startsWith("*.")
    ? `${pattern.slice(2)} and its subdomains`
    : pattern;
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

export function secretSavedNotice(name: string, environment: string): string {
  return `${name} saved for all ${environment} sandboxes.`;
}

export function secretReplacedNotice(
  name: string,
  environment: string,
): string {
  return `${name} updated for all ${environment} sandboxes.`;
}

export function secretLimitsSavedNotice(
  environment: string,
  patterns: readonly string[],
): string {
  return patterns.length > 0
    ? `Domain limits updated for all ${environment} sandboxes.`
    : `Domain limits removed. ${secretDomainReachLine(false, environment)}`;
}

export function secretReplaceImpactLine(environment: string): string {
  return `All ${environment} sandboxes will use the new value. Domain limits stay the same.`;
}

export function secretRemoveImpactLine(environment: string): string {
  return `All sandboxes in ${environment} will lose access. This can’t be undone here.`;
}

/** Remove found a newer value than the one the person confirmed. */
export const SECRET_REMOVE_VERSION_CHANGED =
  "This key's value changed while you were confirming. Remove it again to remove the current value.";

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

/** The push reached some running sandboxes, not all; Retry pushes again. */
export const SECRET_DELIVERY_FAILED_LINE =
  "Some running sandboxes didn't get this change yet.";

export function removedSecretsSummary(count: number): string {
  const keys = count === 1 ? "1 removed key" : `${count} removed keys`;
  return `${keys} · Cleanup in progress`;
}

export const REMOVED_SECRETS_NOTE =
  "Removed keys can’t be restored here. Retrying cleanup only deletes the remaining copies.";

export function formatSecretUpdatedDate(updatedAtMs: number): string {
  if (!Number.isFinite(updatedAtMs) || updatedAtMs <= 0) return "Recently";
  if (Math.abs(Date.now() - updatedAtMs) < 60_000) return "Just now";
  return formatSettingsDate(updatedAtMs, false);
}
